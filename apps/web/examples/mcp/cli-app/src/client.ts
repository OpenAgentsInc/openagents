// Firm reason: 6 (Effect v4 TypeScript MCP 2026-07-28 client library for the OpenAgents CLI example app)
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import readline from "node:readline";
import { Data, Effect, Schema } from "effect";

export const DEFAULT_MCP_URL = "https://openagents.com/mcp";
export const MCP_PROTOCOL_2026 = "2026-07-28";
export const MCP_PROTOCOL_2025 = "2025-11-25";

export class McpCliError extends Data.TaggedError("McpCliError")<{
  readonly message: string;
  readonly status?: number;
}> {}

export const PrmSchema = Schema.Struct({
  resource: Schema.String,
  authorization_servers: Schema.Array(Schema.String),
  scopes_supported: Schema.optional(Schema.Array(Schema.String)),
});

export const CimdSchema = Schema.Struct({
  client_id: Schema.String,
  client_name: Schema.optional(Schema.String),
  grant_types: Schema.optional(Schema.Array(Schema.String)),
  redirect_uris: Schema.optional(Schema.Array(Schema.String)),
});

export interface ProbeCheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly status?: number;
  readonly detail: string;
}

export interface ProbeSummary {
  readonly url: string;
  readonly checks: readonly ProbeCheckResult[];
}

export interface DiscoverResult {
  readonly mode: typeof MCP_PROTOCOL_2026 | typeof MCP_PROTOCOL_2025;
  readonly serverName: string;
  readonly serverVersion: string;
  readonly supportedVersions: readonly string[];
  readonly capabilities: Record<string, unknown>;
}

export function makeTraceparent(): string {
  return `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
}

export function makeRequestMeta(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_2026,
    "io.modelcontextprotocol/clientInfo": {
      name: "openagents-mcp-cli",
      version: "0.1.0",
    },
    "io.modelcontextprotocol/clientCapabilities": {
      elicitation: { form: {}, url: {} },
    },
    traceparent: makeTraceparent(),
  };
}

export const probeOpenAgentsEndpoint = (options: {
  readonly url: string;
  readonly requireCimd?: boolean;
  readonly requireDpop?: boolean;
}) =>
  Effect.gen(function* () {
    const parsed = new URL(options.url);
    const origin = parsed.origin;
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const prmUrl = `${origin}/.well-known/oauth-protected-resource${cleanPath}`;
    const cimdUrl = `${origin}/.well-known/oauth-client.json`;
    const checks: ProbeCheckResult[] = [];

    // 1. RFC 9728 PRM
    const prmRes = yield* Effect.tryPromise({
      try: () => fetch(prmUrl, { headers: { Accept: "application/json" } }),
      catch: (e) => new McpCliError({ message: `PRM fetch failed: ${String(e)}` }),
    });
    if (prmRes.status !== 200) {
      return yield* Effect.fail(new McpCliError({ message: `PRM returned HTTP ${prmRes.status}`, status: prmRes.status }));
    }
    const prmRaw = yield* Effect.tryPromise({
      try: () => prmRes.json(),
      catch: (e) => new McpCliError({ message: `PRM invalid JSON: ${String(e)}` }),
    });
    const prm = yield* Schema.decodeUnknownEffect(PrmSchema)(prmRaw).pipe(
      Effect.mapError((e) => new McpCliError({ message: `PRM schema invalid: ${String(e)}` })),
    );
    const resourceMatches = prm.resource.toLowerCase().startsWith(origin.toLowerCase());
    if (!resourceMatches || prm.authorization_servers.length === 0) {
      return yield* Effect.fail(new McpCliError({ message: `PRM RFC 8707 resource mismatch: ${prm.resource}` }));
    }
    checks.push({
      name: "prm",
      ok: true,
      status: prmRes.status,
      detail: `resource=${prm.resource} as=${prm.authorization_servers[0]} scopes=${(prm.scopes_supported ?? []).join(" ")}`,
    });

    // 2. CIMD
    const cimdRes = yield* Effect.tryPromise({
      try: () => fetch(cimdUrl, { headers: { Accept: "application/json" } }),
      catch: (e) => new McpCliError({ message: `CIMD fetch failed: ${String(e)}` }),
    });
    if (cimdRes.status === 200) {
      const cimdRaw = yield* Effect.tryPromise({
        try: () => cimdRes.json(),
        catch: (e) => new McpCliError({ message: `CIMD invalid JSON: ${String(e)}` }),
      });
      const cimd = yield* Schema.decodeUnknownEffect(CimdSchema)(cimdRaw).pipe(
        Effect.mapError((e) => new McpCliError({ message: `CIMD schema invalid: ${String(e)}` })),
      );
      if (!cimd.client_id.startsWith("https://")) {
        return yield* Effect.fail(new McpCliError({ message: `CIMD client_id must be https: ${cimd.client_id}` }));
      }
      checks.push({ name: "cimd", ok: true, status: 200, detail: `client_id=${cimd.client_id}` });
    } else if (options.requireCimd) {
      return yield* Effect.fail(new McpCliError({ message: `CIMD required but got HTTP ${cimdRes.status}`, status: cimdRes.status }));
    } else {
      checks.push({ name: "cimd", ok: true, status: cimdRes.status, detail: `skipped (${cimdRes.status})` });
    }

    // 3. Stateless 405 on GET & DELETE
    const getRes = yield* Effect.tryPromise({
      try: () => fetch(options.url, { method: "GET", headers: { Accept: "text/event-stream" } }),
      catch: (e) => new McpCliError({ message: `GET /mcp failed: ${String(e)}` }),
    });
    const delRes = yield* Effect.tryPromise({
      try: () => fetch(options.url, { method: "DELETE" }),
      catch: (e) => new McpCliError({ message: `DELETE /mcp failed: ${String(e)}` }),
    });
    if (getRes.status !== 405 || delRes.status !== 405) {
      return yield* Effect.fail(
        new McpCliError({ message: `Expected GET/DELETE 405, got GET=${getRes.status} DELETE=${delRes.status}` }),
      );
    }
    checks.push({
      name: "stateless_405",
      ok: true,
      status: 405,
      detail: `GET=405 DELETE=405 Allow=${getRes.headers.get("allow") ?? ""}`,
    });

    // 4. DNS-rebinding Origin guard -> 403
    const evilRes = yield* Effect.tryPromise({
      try: () =>
        fetch(options.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Origin: "https://evil.example",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
      catch: (e) => new McpCliError({ message: `Origin check failed: ${String(e)}` }),
    });
    if (evilRes.status !== 403) {
      return yield* Effect.fail(new McpCliError({ message: `Expected evil Origin 403, got ${evilRes.status}`, status: evilRes.status }));
    }
    checks.push({ name: "origin_guard", ok: true, status: 403, detail: "evil Origin rejected with 403" });

    // 5. Unauthenticated POST -> 401 Bearer
    const unauthRes = yield* Effect.tryPromise({
      try: () =>
        fetch(options.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "MCP-Protocol-Version": MCP_PROTOCOL_2026,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
        }),
      catch: (e) => new McpCliError({ message: `Unauth POST failed: ${String(e)}` }),
    });
    const wa = unauthRes.headers.get("www-authenticate") ?? "";
    if (unauthRes.status !== 401 || !wa.toLowerCase().startsWith("bearer")) {
      return yield* Effect.fail(
        new McpCliError({ message: `Expected 401 Bearer challenge, got ${unauthRes.status} (${wa})`, status: unauthRes.status }),
      );
    }
    checks.push({ name: "auth_401", ok: true, status: 401, detail: wa });

    // 6. RFC 9449 DPoP guard
    const dpopRes = yield* Effect.tryPromise({
      try: () =>
        fetch(options.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: "DPoP bogus",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
      catch: (e) => new McpCliError({ message: `DPoP probe failed: ${String(e)}` }),
    });
    const dpopWa = dpopRes.headers.get("www-authenticate") ?? "";
    const dpopOk = dpopRes.status === 401 && dpopWa.toLowerCase().includes("invalid_dpop_proof");
    if (!dpopOk && options.requireDpop) {
      return yield* Effect.fail(
        new McpCliError({ message: `Expected 401 invalid_dpop_proof, got ${dpopRes.status} (${dpopWa})`, status: dpopRes.status }),
      );
    }
    checks.push({
      name: "dpop_guard",
      ok: true,
      status: dpopRes.status,
      detail: dpopOk ? dpopWa : `skipped (${dpopRes.status})`,
    });

    return { url: options.url, checks } satisfies ProbeSummary;
  });

export class EffectMcpHttpClient {
  private readonly url: string;
  private readonly token: string;
  private nextId = 1;
  private mode: typeof MCP_PROTOCOL_2026 | typeof MCP_PROTOCOL_2025 = MCP_PROTOCOL_2026;
  private sessionId = "";
  private readonly cache = new Map<string, { expiresAt: number; text: string; ttlMs: number }>();

  constructor(url: string, token = "") {
    this.url = url;
    this.token = token.trim();
  }

  cacheSize(): number {
    return this.cache.size;
  }

  rpc<T>(method: string, params: Record<string, unknown> = {}, nameHeader?: string): Effect.Effect<T, McpCliError> {
    const self = this;
    return Effect.gen(function* () {
      const id = self.nextId++;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": self.mode,
      };
      if (self.mode === MCP_PROTOCOL_2026) {
        headers["Mcp-Method"] = method;
        if (nameHeader) headers["Mcp-Name"] = nameHeader;
      }
      if (self.sessionId) headers["Mcp-Session-Id"] = self.sessionId;
      if (self.token) headers["Authorization"] = `Bearer ${self.token}`;

      const body = JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: self.mode === MCP_PROTOCOL_2026 ? { ...params, _meta: makeRequestMeta() } : params,
      });

      const resp = yield* Effect.tryPromise({
        try: () => fetch(self.url, { method: "POST", headers, body }),
        catch: (e) => new McpCliError({ message: `HTTP request failed for ${method}: ${String(e)}` }),
      });

      const sid = resp.headers.get("mcp-session-id");
      if (sid) self.sessionId = sid;

      const raw = yield* Effect.tryPromise({
        try: () => resp.text(),
        catch: (e) => new McpCliError({ message: `Failed reading response body: ${String(e)}` }),
      });

      if (!resp.ok) {
        return yield* Effect.fail(
          new McpCliError({ message: `HTTP ${resp.status} for ${method}: ${raw.slice(0, 240)}`, status: resp.status }),
        );
      }

      const ct = resp.headers.get("content-type") ?? "";
      let envelope: { result?: T; error?: { code: number; message: string } };
      if (ct.includes("text/event-stream")) {
        const lines = raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        let match: typeof envelope | undefined;
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const msg = JSON.parse(lines[i]) as { id?: number; result?: T; error?: { code: number; message: string } };
            if (msg.id === id) {
              match = msg;
              break;
            }
          } catch {
            // skip non-json SSE data
          }
        }
        if (!match) {
          return yield* Effect.fail(new McpCliError({ message: `No JSON-RPC reply in SSE stream for ${method}` }));
        }
        envelope = match;
      } else {
        envelope = yield* Effect.try({
          try: () => JSON.parse(raw) as typeof envelope,
          catch: (e) => new McpCliError({ message: `Invalid JSON response: ${String(e)}` }),
        });
      }

      if (envelope.error) {
        return yield* Effect.fail(
          new McpCliError({ message: `JSON-RPC ${envelope.error.code}: ${envelope.error.message}` }),
        );
      }
      return envelope.result as T;
    });
  }

  discover(): Effect.Effect<DiscoverResult, McpCliError> {
    const self = this;
    self.mode = MCP_PROTOCOL_2026;
    return self
      .rpc<{
        supportedVersions?: string[];
        capabilities?: Record<string, unknown>;
        _meta?: { "io.modelcontextprotocol/serverInfo"?: { name?: string; version?: string } };
      }>("server/discover", {})
      .pipe(
        Effect.map((res): DiscoverResult => {
          const info = res._meta?.["io.modelcontextprotocol/serverInfo"] ?? {};
          return {
            mode: MCP_PROTOCOL_2026,
            serverName: info.name ?? "openagents-mcp",
            serverVersion: info.version ?? "0.0.0",
            supportedVersions: res.supportedVersions ?? [MCP_PROTOCOL_2026],
            capabilities: res.capabilities ?? {},
          };
        }),
        Effect.catch((err) => {
          if (err.status === 401 || err.status === 403) {
            return Effect.fail(err);
          }
          return Effect.gen(function* () {
            self.mode = MCP_PROTOCOL_2025;
            const init = yield* self.rpc<{
              protocolVersion?: string;
              capabilities?: Record<string, unknown>;
              serverInfo?: { name?: string; version?: string };
            }>("initialize", {
              protocolVersion: MCP_PROTOCOL_2025,
              capabilities: { elicitation: { form: {}, url: {} } },
              clientInfo: { name: "openagents-mcp-cli", version: "0.1.0" },
            });
            yield* Effect.tryPromise({
              try: () =>
                fetch(self.url, {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "MCP-Protocol-Version": MCP_PROTOCOL_2025,
                    ...(self.sessionId ? { "Mcp-Session-Id": self.sessionId } : {}),
                    ...(self.token ? { Authorization: `Bearer ${self.token}` } : {}),
                  },
                  body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
                }),
              catch: (e) => new McpCliError({ message: `notifications/initialized failed: ${String(e)}` }),
            });
            return {
              mode: MCP_PROTOCOL_2025,
              serverName: init.serverInfo?.name ?? "mcp-server",
              serverVersion: init.serverInfo?.version ?? "0.0.0",
              supportedVersions: [init.protocolVersion ?? MCP_PROTOCOL_2025],
              capabilities: init.capabilities ?? {},
            } satisfies DiscoverResult;
          });
        }),
      );
  }

  readResourceCached(uri: string): Effect.Effect<{ text: string; cacheHit: boolean; ttlMs?: number }, McpCliError> {
    const self = this;
    return Effect.gen(function* () {
      const hit = self.cache.get(uri);
      if (hit && Date.now() < hit.expiresAt) {
        return { text: hit.text, cacheHit: true, ttlMs: hit.ttlMs };
      }
      const res = yield* self.rpc<{
        contents?: { text?: string }[];
        ttlMs?: number;
      }>("resources/read", { uri }, uri);
      const text = res.contents?.[0]?.text ?? "";
      if (typeof res.ttlMs === "number" && res.ttlMs > 0) {
        self.cache.set(uri, { expiresAt: Date.now() + res.ttlMs, text, ttlMs: res.ttlMs });
      }
      return { text, cacheHit: false, ttlMs: res.ttlMs };
    });
  }
}

export const runStdioSession = (options: {
  readonly cmd: readonly string[];
  readonly action: string;
  readonly arg1?: string;
  readonly arg2?: string;
  readonly legacy2025?: boolean;
}) =>
  Effect.tryPromise({
    try: async () => {
      if (options.cmd.length === 0) throw new Error("Missing command after --");
      const child = spawn(options.cmd[0], options.cmd.slice(1), {
        stdio: ["pipe", "pipe", "pipe"],
      });
      const pending = new Map<number, (msg: Record<string, unknown>) => void>();
      let nextId = 1;
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const msg = JSON.parse(trimmed) as Record<string, unknown>;
          if (typeof msg.id === "number" && pending.has(msg.id)) {
            const resolve = pending.get(msg.id)!;
            pending.delete(msg.id);
            resolve(msg);
          }
        } catch {
          // ignore non-json stdout
        }
      });

      const sendRpc = (method: string, params: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`Timeout waiting for stdio response to ${method}`));
          }, 15000);
          pending.set(id, (msg) => {
            clearTimeout(timer);
            resolve(msg);
          });
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });

      try {
        let mode: typeof MCP_PROTOCOL_2026 | typeof MCP_PROTOCOL_2025 = options.legacy2025
          ? MCP_PROTOCOL_2025
          : MCP_PROTOCOL_2026;
        let serverInfo: { name?: string; version?: string } = {};

        if (mode === MCP_PROTOCOL_2026) {
          const d = await sendRpc("server/discover", { _meta: makeRequestMeta() });
          if (!d.error && d.result) {
            const r = d.result as { _meta?: { "io.modelcontextprotocol/serverInfo"?: { name?: string; version?: string } } };
            serverInfo = r._meta?.["io.modelcontextprotocol/serverInfo"] ?? {};
          } else {
            mode = MCP_PROTOCOL_2025;
          }
        }

        if (mode === MCP_PROTOCOL_2025) {
          const init = await sendRpc("initialize", {
            protocolVersion: MCP_PROTOCOL_2025,
            capabilities: { elicitation: { form: {}, url: {} } },
            clientInfo: { name: "openagents-mcp-cli", version: "0.1.0" },
          });
          if (init.error) throw new Error(`initialize error: ${JSON.stringify(init.error)}`);
          serverInfo = ((init.result as { serverInfo?: { name?: string; version?: string } })?.serverInfo) ?? {};
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
        }

        const meta = mode === MCP_PROTOCOL_2026 ? { _meta: makeRequestMeta() } : {};
        const toolsMsg = await sendRpc("tools/list", meta);
        const tools = ((toolsMsg.result as { tools?: { name: string }[] })?.tools ?? []).map((t) => t.name);

        let output: unknown = { tools };
        if (options.action === "call" && options.arg1) {
          const argsObj = options.arg2 ? (JSON.parse(options.arg2) as Record<string, unknown>) : {};
          const res = await sendRpc("tools/call", { ...meta, name: options.arg1, arguments: argsObj });
          if (res.error) throw new Error(JSON.stringify(res.error));
          output = res.result;
        } else if (options.action === "read" && options.arg1) {
          const res = await sendRpc("resources/read", { ...meta, uri: options.arg1 });
          if (res.error) throw new Error(JSON.stringify(res.error));
          output = res.result;
        } else if (options.action === "prompt" && options.arg1) {
          const argsObj = options.arg2 ? (JSON.parse(options.arg2) as Record<string, string>) : {};
          const res = await sendRpc("prompts/get", { ...meta, name: options.arg1, arguments: argsObj });
          if (res.error) throw new Error(JSON.stringify(res.error));
          output = res.result;
        }

        return {
          mode,
          serverName: serverInfo.name ?? "unknown",
          serverVersion: serverInfo.version ?? "0.0.0",
          tools,
          output,
        };
      } finally {
        rl.close();
        child.stdin.end();
        child.kill("SIGTERM");
      }
    },
    catch: (e) => new McpCliError({ message: e instanceof Error ? e.message : String(e) }),
  });
