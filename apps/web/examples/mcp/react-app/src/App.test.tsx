import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App.tsx";
import { type FetchLike, MCP_PROTOCOL_2026 } from "./mcpClient.ts";

function makeUiFetch(): FetchLike {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/.well-known/oauth-protected-resource/mcp")) {
      return new Response(
        JSON.stringify({
          resource: "https://openagents.com/mcp",
          authorization_servers: ["https://openagents.com"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/.well-known/oauth-client.json")) {
      return new Response(
        JSON.stringify({ client_id: "https://openagents.com/.well-known/oauth-client.json" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (method === "GET" || method === "DELETE") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization") ?? "";
    if (auth.startsWith("DPoP ")) {
      return new Response("{}", {
        status: 401,
        headers: { "WWW-Authenticate": 'DPoP error="invalid_dpop_proof"' },
      });
    }
    if (auth !== "Bearer ui-tok") {
      return new Response("{}", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="openagents-mcp"' },
      });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method: string };
    const reply = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    switch (body.method) {
      case "server/discover":
        return reply({
          supportedVersions: [MCP_PROTOCOL_2026],
          capabilities: { tools: {}, resources: {}, prompts: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "openagents-mcp", version: "2.0.0" } },
        });
      case "tools/list":
        return reply({ tools: [{ name: "list_desktop_hosts", description: "List hosts" }] });
      case "tools/call":
        return reply({ content: [{ type: "text", text: "host=mac-studio-1 online=true" }] });
      case "resources/list":
        return reply({
          resources: [{ uri: "skill://openagents/control-plane/SKILL.md", name: "skill" }],
        });
      case "resources/read":
        return reply({
          ttlMs: 30000,
          contents: [{ uri: "skill://openagents/control-plane/SKILL.md", text: "# Control Plane Skill" }],
        });
      case "prompts/list":
        return reply({ prompts: [{ name: "delegate_task", description: "Delegate" }] });
      case "prompts/get":
        return reply({ messages: [{ role: "user", content: { type: "text", text: "Delegated!" } }] });
      default:
        return reply({});
    }
  }) as FetchLike;
}

describe("React MCP Workbench App", () => {
  it("probes endpoint, discovers server, invokes tool, and reads cached skill", async () => {
    render(<App fetchImpl={makeUiFetch()} />);

    fireEvent.click(screen.getByRole("button", { name: "Probe Endpoint" }));
    await waitFor(() => expect(screen.getByTestId("probe-panel")).toBeTruthy());
    expect(screen.getAllByText("PASS")).toHaveLength(5);

    fireEvent.change(screen.getByLabelText("Bearer Token"), { target: { value: "ui-tok" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect & Discover" }));
    await waitFor(() => expect(screen.getByTestId("server-banner").textContent).toContain("openagents-mcp/2.0.0"));

    fireEvent.click(screen.getByRole("button", { name: "Invoke Tool" }));
    await waitFor(() =>
      expect(screen.getByTestId("tool-output").textContent).toContain("host=mac-studio-1"),
    );

    fireEvent.click(screen.getByRole("tab", { name: /Resources/ }));
    fireEvent.click(screen.getByRole("button", { name: /skill:\/\/openagents\/control-plane\/SKILL\.md/ }));
    await waitFor(() =>
      expect(screen.getByTestId("resource-output").textContent).toContain("# Control Plane Skill"),
    );
    expect(screen.getByTestId("resource-cache-meta").textContent).toContain("MISS");

    // Second click hits SEP-2549 client cache
    fireEvent.click(screen.getByRole("button", { name: /skill:\/\/openagents\/control-plane\/SKILL\.md/ }));
    await waitFor(() =>
      expect(screen.getByTestId("resource-cache-meta").textContent).toContain("HIT"),
    );
  });
});
