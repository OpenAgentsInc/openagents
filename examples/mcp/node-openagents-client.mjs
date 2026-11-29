#!/usr/bin/env node
/**
 * Example App #4: Zero-Dependency Node 24+ OpenAgents MCP 2026-07-28 Consumer.
 *
 * Consumes OpenAgents MCP endpoints over BOTH:
 *   1. Streamable HTTP (`https://openagents.com/mcp` by default, or `--url <url>`)
 *      - `probe`   : Live unauthenticated verification of RFC 9728 PRM, CIMD, strict HTTP 405
 *                    on GET/DELETE, HTTP 401 WWW-Authenticate Bearer challenge, Origin 403 guard,
 *                    and RFC 9449 DPoP challenge.
 *      - `inspect` : Full 2026-07-28 `server/discover` (with 2025-11-25 `initialize` fallback),
 *                    `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list`,
 *                    SEP-2640 skill read, plus SEP-414 W3C `traceparent` & SEP-2243 `Mcp-Method`/`Mcp-Name`.
 *      - `call <tool> [jsonArgs]` : Invokes an MCP tool over POST /mcp.
 *      - `read <uri>`             : Reads an MCP resource (e.g. `skill://openagents/control-plane/SKILL.md`).
 *      - `prompt <name> [jsonArgs]`: Fetches an MCP prompt template.
 *   2. Stdio (`--stdio -- <cmd> [args...]`)
 *      - Spawns any stdio MCP server (e.g. `node openagents-mcp.mjs` or Coax `stdio-server`),
 *        performs dual-era discovery, enumerates tools/resources/prompts, and runs optional calls.
 */
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import readline from "node:readline";

const DEFAULT_URL = "https://openagents.com/mcp";
const PROTOCOL_2026 = "2026-07-28";
const PROTOCOL_2025 = "2025-11-25";

function makeTraceparent() {
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  return `00-${traceId}-${spanId}-01`;
}

function makeRequestMeta(protocolVersion) {
  return {
    "io.modelcontextprotocol/protocolVersion": protocolVersion,
    "io.modelcontextprotocol/clientInfo": {
      name: "openagents-node-example",
      version: "0.1.0",
    },
    "io.modelcontextprotocol/clientCapabilities": {
      elicitation: { form: {}, url: {} },
    },
    traceparent: makeTraceparent(),
  };
}

function parseArgs(argv) {
  const opts = {
    url: DEFAULT_URL,
    token: process.env.OPENAGENTS_API_TOKEN || "",
    requireCimd: false,
    requireDpop: false,
    stdio: false,
    legacy2025: false,
    positional: [],
    stdioCmd: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      opts.stdioCmd = argv.slice(i + 1);
      break;
    } else if (a === "--url" && i + 1 < argv.length) {
      opts.url = argv[++i];
    } else if (a === "--token" && i + 1 < argv.length) {
      opts.token = argv[++i];
    } else if (a === "--require-cimd") {
      opts.requireCimd = true;
    } else if (a === "--require-dpop") {
      opts.requireDpop = true;
    } else if (a === "--stdio") {
      opts.stdio = true;
    } else if (a === "--legacy-2025") {
      opts.legacy2025 = true;
    } else if (a === "--help" || a === "-h") {
      opts.help = true;
    } else {
      opts.positional.push(a);
    }
  }
  return opts;
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

async function httpRpc(url, token, method, params, id, nameHeader = "") {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_2026,
    "Mcp-Method": method,
  };
  if (nameHeader) headers["Mcp-Name"] = nameHeader;
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...(params || {}),
      _meta: makeRequestMeta(PROTOCOL_2026),
    },
  });

  const resp = await fetch(url, { method: "POST", headers, body });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} for ${method}: ${text.slice(0, 300)}`);
  }
  // Support direct application/json or SSE text/event-stream responses
  const ct = resp.headers.get("content-type") || "";
  if (ct.includes("text/event-stream")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        const msg = JSON.parse(dataLines[i]);
        if (msg.id === id) return msg;
      } catch {
        // skip non-JSON SSE event
      }
    }
    throw new Error(`No matching JSON-RPC response in SSE stream for ${method}`);
  }
  return JSON.parse(text);
}

async function runHttpProbe(opts) {
  const parsed = new URL(opts.url);
  const origin = parsed.origin;
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const prmUrl = `${origin}/.well-known/oauth-protected-resource${cleanPath}`;
  const cimdUrl = `${origin}/.well-known/oauth-client.json`;

  console.log(`TARGET url=${opts.url}`);

  // 1. RFC 9728 Protected Resource Metadata
  const prmRes = await fetch(prmUrl, { headers: { Accept: "application/json" } });
  assert(prmRes.status === 200, `Expected PRM HTTP 200 at ${prmUrl}, got ${prmRes.status}`);
  const prm = await prmRes.json();
  assert(
    typeof prm.resource === "string" && prm.resource.toLowerCase().startsWith(origin.toLowerCase()),
    `PRM resource mismatch: ${prm.resource}`,
  );
  assert(
    Array.isArray(prm.authorization_servers) && prm.authorization_servers.length > 0,
    "PRM missing authorization_servers",
  );
  console.log(
    `PRM ok=true resource=${prm.resource} as=${prm.authorization_servers[0]} scopes=${(prm.scopes_supported || []).join(" ")}`,
  );

  // 2. Client ID Metadata Document (CIMD)
  const cimdRes = await fetch(cimdUrl, { headers: { Accept: "application/json" } });
  if (cimdRes.status === 200) {
    const cimd = await cimdRes.json();
    assert(
      typeof cimd.client_id === "string" && cimd.client_id.startsWith("https://"),
      `Invalid CIMD client_id: ${cimd.client_id}`,
    );
    console.log(`CIMD ok=true client_id=${cimd.client_id} grants=${(cimd.grant_types || []).join(",")}`);
  } else if (opts.requireCimd) {
    throw new Error(`Expected CIMD HTTP 200 at ${cimdUrl}, got ${cimdRes.status}`);
  } else {
    console.log(`CIMD skipped=true status=${cimdRes.status}`);
  }

  // 3. Strict 2026-07-28 stateless GET & DELETE -> HTTP 405
  const getRes = await fetch(opts.url, { method: "GET", headers: { Accept: "text/event-stream" } });
  assert(getRes.status === 405, `Expected GET /mcp 405, got ${getRes.status}`);
  const delRes = await fetch(opts.url, { method: "DELETE" });
  assert(delRes.status === 405, `Expected DELETE /mcp 405, got ${delRes.status}`);
  console.log(`STATELESS_HTTP ok=true get_status=405 delete_status=405 allow=${getRes.headers.get("allow") || ""}`);

  // 4. DNS-rebinding Origin guard -> HTTP 403
  const evilRes = await fetch(opts.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://evil.example",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert(evilRes.status === 403, `Expected evil Origin 403, got ${evilRes.status}`);
  console.log("ORIGIN_GUARD ok=true evil_origin_status=403");

  // 5. Unauthenticated POST /mcp -> HTTP 401 + WWW-Authenticate Bearer
  const unauthRes = await fetch(opts.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "MCP-Protocol-Version": PROTOCOL_2026,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
  });
  assert(unauthRes.status === 401, `Expected unauthenticated POST /mcp 401, got ${unauthRes.status}`);
  const wwwAuth = unauthRes.headers.get("www-authenticate") || "";
  assert(wwwAuth.toLowerCase().startsWith("bearer"), `Expected Bearer WWW-Authenticate, got: ${wwwAuth}`);
  console.log(`AUTH_CHALLENGE ok=true status=401 www_authenticate=${wwwAuth}`);

  // 6. Optional RFC 9449 DPoP proof enforcement check (live on https://openagents.com/mcp)
  const dpopRes = await fetch(opts.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: "DPoP bogus",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  const dpopWa = dpopRes.headers.get("www-authenticate") || "";
  if (dpopRes.status === 401 && dpopWa.toLowerCase().includes("invalid_dpop_proof")) {
    console.log(`DPOP_GUARD ok=true status=401 www_authenticate=${dpopWa}`);
  } else if (opts.requireDpop) {
    throw new Error(`Expected DPoP 401 invalid_dpop_proof, got status=${dpopRes.status} hdr=${dpopWa}`);
  } else {
    console.log(`DPOP_GUARD skipped=true status=${dpopRes.status}`);
  }

  console.log("NODE_PROBE_OK");
}

async function runHttpCommand(opts) {
  const cmd = opts.positional[0] || "probe";
  if (cmd === "probe") {
    return runHttpProbe(opts);
  }

  // Handshake via 2026-07-28 server/discover
  const disc = await httpRpc(opts.url, opts.token, "server/discover", {}, 1);
  assert(!disc.error, `server/discover error: ${JSON.stringify(disc.error)}`);
  const serverInfo = disc.result?._meta?.["io.modelcontextprotocol/serverInfo"] || {};
  console.log(
    `CONNECTED mode=2026-07-28 server=${serverInfo.name || "unknown"}/${serverInfo.version || "0"} versions=${(disc.result?.supportedVersions || []).join(",")}`,
  );

  if (cmd === "inspect") {
    const tools = await httpRpc(opts.url, opts.token, "tools/list", {}, 2);
    const resources = await httpRpc(opts.url, opts.token, "resources/list", {}, 3);
    const prompts = await httpRpc(opts.url, opts.token, "prompts/list", {}, 4);
    console.log(`TOOLS count=${tools.result?.tools?.length ?? 0}`);
    for (const t of tools.result?.tools || []) console.log(`  - ${t.name}: ${t.description || ""}`);
    console.log(`RESOURCES count=${resources.result?.resources?.length ?? 0}`);
    for (const r of resources.result?.resources || []) console.log(`  - ${r.name} (${r.uri})`);
    console.log(`PROMPTS count=${prompts.result?.prompts?.length ?? 0}`);
    for (const p of prompts.result?.prompts || []) console.log(`  - ${p.name}`);
    console.log("NODE_INSPECT_OK");
    return;
  }

  if (cmd === "call") {
    const toolName = opts.positional[1];
    assert(toolName, "usage: node-openagents-client.mjs call <tool> [jsonArgs]");
    const argsObj = opts.positional[2] ? JSON.parse(opts.positional[2]) : {};
    const res = await httpRpc(opts.url, opts.token, "tools/call", { name: toolName, arguments: argsObj }, 2, toolName);
    assert(!res.error, `tools/call error: ${JSON.stringify(res.error)}`);
    const text = res.result?.content?.[0]?.text ?? JSON.stringify(res.result);
    console.log(`TOOL_CALL name=${toolName} isError=${Boolean(res.result?.isError)} text=${text}`);
    return;
  }

  if (cmd === "read") {
    const uri = opts.positional[1];
    assert(uri, "usage: node-openagents-client.mjs read <uri>");
    const res = await httpRpc(opts.url, opts.token, "resources/read", { uri }, 2, uri);
    assert(!res.error, `resources/read error: ${JSON.stringify(res.error)}`);
    const text = res.result?.contents?.[0]?.text ?? "";
    console.log(`RESOURCE_READ uri=${uri} bytes=${text.length} ttlMs=${res.result?.ttlMs ?? 0}`);
    console.log(text);
    return;
  }

  if (cmd === "prompt") {
    const name = opts.positional[1];
    assert(name, "usage: node-openagents-client.mjs prompt <name> [jsonArgs]");
    const argsObj = opts.positional[2] ? JSON.parse(opts.positional[2]) : {};
    const res = await httpRpc(opts.url, opts.token, "prompts/get", { name, arguments: argsObj }, 2, name);
    assert(!res.error, `prompts/get error: ${JSON.stringify(res.error)}`);
    console.log(`PROMPT_GET name=${name} messages=${res.result?.messages?.length ?? 0}`);
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

async function runStdio(opts) {
  assert(opts.stdioCmd.length > 0, "usage: node-openagents-client.mjs --stdio [inspect|call ...] -- <cmd> [args...]");
  const child = spawn(opts.stdioCmd[0], opts.stdioCmd.slice(1), {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map();
  let nextId = 1;
  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  function sendRpc(method, params) {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for stdio response to ${method}`));
      }, 15000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(payload);
    });
  }

  try {
    let mode = PROTOCOL_2026;
    let serverInfo = {};
    if (!opts.legacy2025) {
      const d = await sendRpc("server/discover", { _meta: makeRequestMeta(PROTOCOL_2026) });
      if (!d.error && d.result) {
        serverInfo = d.result._meta?.["io.modelcontextprotocol/serverInfo"] || {};
      } else {
        mode = PROTOCOL_2025;
      }
    } else {
      mode = PROTOCOL_2025;
    }

    if (mode === PROTOCOL_2025) {
      const init = await sendRpc("initialize", {
        protocolVersion: PROTOCOL_2025,
        capabilities: { elicitation: { form: {}, url: {} } },
        clientInfo: { name: "openagents-node-example", version: "0.1.0" },
      });
      assert(!init.error, `initialize error: ${JSON.stringify(init.error)}`);
      serverInfo = init.result?.serverInfo || {};
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    }

    console.log(`CONNECTED mode=${mode} server=${serverInfo.name || "unknown"}/${serverInfo.version || "0"}`);
    const meta = mode === PROTOCOL_2026 ? { _meta: makeRequestMeta(PROTOCOL_2026) } : {};

    const tools = await sendRpc("tools/list", meta);
    console.log(`TOOLS count=${tools.result?.tools?.length ?? 0}`);

    const cmd = opts.positional[0] || "inspect";
    if (cmd === "call") {
      const toolName = opts.positional[1];
      const argsObj = opts.positional[2] ? JSON.parse(opts.positional[2]) : {};
      const res = await sendRpc("tools/call", { ...meta, name: toolName, arguments: argsObj });
      assert(!res.error, `tools/call error: ${JSON.stringify(res.error)}`);
      const text = res.result?.content?.[0]?.text ?? JSON.stringify(res.result);
      console.log(`TOOL_CALL name=${toolName} isError=${Boolean(res.result?.isError)} text=${text}`);
    } else if (cmd === "read") {
      const uri = opts.positional[1];
      const res = await sendRpc("resources/read", { ...meta, uri });
      assert(!res.error, `resources/read error: ${JSON.stringify(res.error)}`);
      const text = res.result?.contents?.[0]?.text ?? "";
      console.log(`RESOURCE_READ uri=${uri} bytes=${text.length}`);
    }
    console.log("NODE_STDIO_OK");
  } finally {
    child.stdin.end();
    child.kill("SIGTERM");
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "usage:\n" +
        "  node examples/mcp/node-openagents-client.mjs probe [--url URL] [--require-cimd] [--require-dpop]\n" +
        "  node examples/mcp/node-openagents-client.mjs inspect|call|read|prompt [...] [--url URL] [--token TOK]\n" +
        "  node examples/mcp/node-openagents-client.mjs --stdio [inspect|call|read ...] -- <cmd> [args...]",
    );
    return;
  }
  if (opts.stdio) {
    await runStdio(opts);
  } else {
    await runHttpCommand(opts);
  }
}

main().catch((err) => {
  console.error(`FAIL ${err?.message || err}`);
  process.exit(1);
});
