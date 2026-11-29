// Firm reason: 6 (Vitest integration tests for the Effect v4 TypeScript MCP 2026-07-28 CLI example app)
import http from "node:http";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCliArgs } from "./cli.ts";
import { EffectMcpHttpClient, MCP_PROTOCOL_2026, probeOpenAgentsEndpoint } from "./client.ts";

describe("Effect v4 MCP CLI example", () => {
  let server: http.Server;
  let baseUrl = "";
  let resourceReadCount = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: `${baseUrl}/mcp`,
            authorization_servers: [baseUrl],
            scopes_supported: ["mcp:read", "mcp:write"],
          }),
        );
        return;
      }
      if (url.pathname === "/.well-known/oauth-client.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            client_id: "https://openagents.com/.well-known/oauth-client.json",
            client_name: "OpenAgents",
            grant_types: ["authorization_code", "refresh_token"],
          }),
        );
        return;
      }
      if (req.method === "GET" || req.method === "DELETE") {
        res.writeHead(405, { Allow: "POST, OPTIONS" });
        res.end();
        return;
      }
      if (req.headers.origin === "https://evil.example") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Origin not allowed" }));
        return;
      }
      const auth = String(req.headers.authorization ?? "");
      if (auth.startsWith("DPoP ")) {
        res.writeHead(401, {
          "Content-Type": "application/json",
          "WWW-Authenticate": 'DPoP error="invalid_dpop_proof"',
        });
        res.end(JSON.stringify({ error: "invalid_dpop_proof" }));
        return;
      }
      if (auth !== "Bearer cli-secret") {
        res.writeHead(401, {
          "Content-Type": "application/json",
          "WWW-Authenticate": `Bearer realm="openagents-mcp", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"`,
        });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: number; method: string };
        const send = (result: unknown) => {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "MCP-Protocol-Version": MCP_PROTOCOL_2026,
          });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        };
        if (body.method === "server/discover") {
          send({
            resultType: "complete",
            supportedVersions: [MCP_PROTOCOL_2026],
            capabilities: { tools: {}, resources: {}, prompts: {} },
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "openagents-mcp-test", version: "2.0.0" } },
          });
        } else if (body.method === "tools/list") {
          send({ tools: [{ name: "list_conversations", description: "List conversations" }] });
        } else if (body.method === "tools/call") {
          send({ content: [{ type: "text", text: "conv-42" }] });
        } else if (body.method === "resources/read") {
          resourceReadCount += 1;
          send({
            ttlMs: 30000,
            contents: [{ uri: "skill://openagents/control-plane/SKILL.md", text: `# Skill ${resourceReadCount}` }],
          });
        } else {
          send({});
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("parses flags, positional args, and stdio separator cleanly", () => {
    const p = parseCliArgs(
      ["stdio", "call", "echo", '{"message":"hi"}', "--legacy-2025", "--", "node", "openagents-mcp.mjs"],
      {},
    );
    expect(p.command).toBe("stdio");
    expect(p.args).toEqual(["call", "echo", '{"message":"hi"}']);
    expect(p.legacy2025).toBe(true);
    expect(p.stdioCmd).toEqual(["node", "openagents-mcp.mjs"]);
  });

  it("verifies PRM, CIMD, 405, Origin 403, 401 Bearer, and DPoP probes", async () => {
    const summary = await Effect.runPromise(
      probeOpenAgentsEndpoint({
        url: `${baseUrl}/mcp`,
        requireCimd: true,
        requireDpop: true,
      }),
    );
    expect(summary.checks).toHaveLength(6);
    expect(summary.checks.every((c) => c.ok)).toBe(true);
  });

  it("runs discover, tools/list, tools/call, and SEP-2549 cached resources/read", async () => {
    const client = new EffectMcpHttpClient(`${baseUrl}/mcp`, "cli-secret");
    const info = await Effect.runPromise(client.discover());
    expect(info.mode).toBe(MCP_PROTOCOL_2026);
    expect(info.serverName).toBe("openagents-mcp-test");

    const callRes = await Effect.runPromise(
      client.rpc<{ content: { text: string }[] }>("tools/call", { name: "list_conversations", arguments: {} }),
    );
    expect(callRes.content[0]?.text).toBe("conv-42");

    const r1 = await Effect.runPromise(client.readResourceCached("skill://openagents/control-plane/SKILL.md"));
    expect(r1.cacheHit).toBe(false);
    expect(r1.text).toBe("# Skill 1");

    const r2 = await Effect.runPromise(client.readResourceCached("skill://openagents/control-plane/SKILL.md"));
    expect(r2.cacheHit).toBe(true);
    expect(r2.text).toBe("# Skill 1");
    expect(client.cacheSize()).toBe(1);
  });
});
