// Firm reason: 1 (Unit and component tests for the React MCP 2026-07-28 example app)
import { describe, expect, it } from "vitest";
import {
  type FetchLike,
  MCP_PROTOCOL_2025,
  MCP_PROTOCOL_2026,
  McpHttpSession,
  deriveWellKnownUrls,
  probeEndpoint,
} from "./mcpClient.ts";

function makeMockFetch(): FetchLike {
  let resourceReads = 0;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);

    if (url.endsWith("/.well-known/oauth-protected-resource/mcp")) {
      return new Response(
        JSON.stringify({
          resource: "https://openagents.com/mcp",
          authorization_servers: ["https://openagents.com"],
          scopes_supported: ["mcp:read", "mcp:write"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/.well-known/oauth-client.json")) {
      return new Response(
        JSON.stringify({
          client_id: "https://openagents.com/.well-known/oauth-client.json",
          client_name: "OpenAgents",
          grant_types: ["authorization_code", "refresh_token"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (method === "GET" || method === "DELETE") {
      return new Response(null, { status: 405, headers: { Allow: "POST, OPTIONS" } });
    }

    const auth = headers.get("authorization") ?? "";
    if (auth.startsWith("DPoP ")) {
      return new Response(JSON.stringify({ error: "invalid_dpop_proof" }), {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "WWW-Authenticate": 'DPoP error="invalid_dpop_proof"',
        },
      });
    }
    if (auth !== "Bearer test-tok") {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "WWW-Authenticate":
            'Bearer realm="openagents-mcp", resource_metadata="https://openagents.com/.well-known/oauth-protected-resource/mcp", scope="mcp:read"',
        },
      });
    }

    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };

    if (body.method === "server/discover") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            resultType: "complete",
            supportedVersions: [MCP_PROTOCOL_2026, MCP_PROTOCOL_2025],
            capabilities: { tools: {}, resources: {}, prompts: {} },
            _meta: {
              "io.modelcontextprotocol/serverInfo": { name: "openagents-mcp", version: "2.0.0" },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (body.method === "tools/list") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [{ name: "list_conversations", description: "List cloud conversations" }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (body.method === "tools/call") {
      // Return SSE stream to verify SSE parsing path
      const sse = `event: message\ndata: ${JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [{ type: "text", text: "conv-1: MCP 2026-07-28" }],
          structuredContent: { conversations: [{ id: "conv-1" }] },
        },
      })}\n\n`;
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }

    if (body.method === "resources/list") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            resources: [
              {
                uri: "skill://openagents/control-plane/SKILL.md",
                name: "control-plane",
                description: "SEP-2640 control plane skill",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (body.method === "resources/read") {
      resourceReads += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            ttlMs: 30000,
            cacheScope: "private",
            contents: [
              {
                uri: "skill://openagents/control-plane/SKILL.md",
                mimeType: "text/markdown",
                text: `# Skill read #${resourceReads}`,
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (body.method === "prompts/list") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { prompts: [{ name: "delegate_task", description: "Delegate a task" }] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (body.method === "prompts/get") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            messages: [{ role: "user", content: { type: "text", text: "Goal received" } }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Not found" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as FetchLike;
}

describe("react-app mcpClient", () => {
  it("derives well-known PRM and CIMD URLs", () => {
    const urls = deriveWellKnownUrls("https://openagents.com/mcp");
    expect(urls.prmUrl).toBe("https://openagents.com/.well-known/oauth-protected-resource/mcp");
    expect(urls.cimdUrl).toBe("https://openagents.com/.well-known/oauth-client.json");
  });

  it("verifies PRM, CIMD, 405, 401 Bearer, and DPoP probes", async () => {
    const report = await probeEndpoint("https://openagents.com/mcp", makeMockFetch());
    expect(report.checks).toHaveLength(5);
    expect(report.checks.every((c) => c.ok)).toBe(true);
    expect(report.prm?.authorization_servers[0]).toBe("https://openagents.com");
    expect(report.cimd?.client_id).toBe("https://openagents.com/.well-known/oauth-client.json");
  });

  it("handles 2026-07-28 discover, SSE tool calls, and SEP-2549 resource caching", async () => {
    const session = new McpHttpSession({
      url: "https://openagents.com/mcp",
      token: "test-tok",
      fetchImpl: makeMockFetch(),
    });
    const info = await session.discover();
    expect(info.mode).toBe(MCP_PROTOCOL_2026);
    expect(info.serverName).toBe("openagents-mcp");

    const tools = await session.listTools();
    expect(tools[0]?.name).toBe("list_conversations");

    const callRes = await session.callTool("list_conversations", { limit: 5 });
    expect(callRes.isError).toBe(false);
    expect(callRes.text).toContain("conv-1");

    const r1 = await session.readResource("skill://openagents/control-plane/SKILL.md");
    expect(r1.cacheHit).toBe(false);
    expect(r1.text).toBe("# Skill read #1");

    const r2 = await session.readResource("skill://openagents/control-plane/SKILL.md");
    expect(r2.cacheHit).toBe(true);
    expect(r2.text).toBe("# Skill read #1");
  });
});
