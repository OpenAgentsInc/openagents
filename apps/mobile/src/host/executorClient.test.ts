import { describe, expect, it, vi } from "vitest";
import { makeExecutorGrantKey, type ExecutorGrantRecord } from "./executorAuth.ts";
import {
  createInMemoryCustomMcpStorage,
  CUSTOM_MCP_SERVERS_STORAGE_KEY,
  fetchExecutorAppUiUrl,
  fetchExecutorInventory,
  fetchExecutorPendingApprovals,
  loadCustomMcpServers,
  probeCustomMcpServer,
  removeCustomMcpServer,
  saveCustomMcpServer,
  validateExactOriginLaunchUrl,
} from "./executorClient.ts";

function makeGrant(overrides: Partial<ExecutorGrantRecord> = {}): ExecutorGrantRecord {
  const serverOrigin = overrides.serverOrigin ?? "https://api.executor.sh";
  const userId = overrides.userId ?? "usr_1";
  const orgId = overrides.orgId ?? "org_acme";
  return {
    key: makeExecutorGrantKey({ serverOrigin, userId, orgId }),
    serverOrigin,
    resource: `${serverOrigin}/api`,
    userId,
    orgId,
    orgName: "Acme",
    clientId: "client_1",
    authorizationEndpoint: `${serverOrigin}/oauth/authorize`,
    tokenEndpoint: `${serverOrigin}/oauth/token`,
    accessToken: "bearer_tok_123",
    refreshToken: "ref_123",
    tokenType: "Bearer",
    expiresAtMs: Date.now() + 3_600_000,
    updatedAtMs: Date.now(),
    ...overrides,
  };
}

describe("executorClient — inventory, lazy exact-origin UI, pending approvals & SSRF-safe MCP probe", () => {
  it("hydrates org inventory from /inventory with ZERO N+1 /ui fan-out", async () => {
    const requestedUrls: Array<string> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      expect(init?.redirect).toBe("manual");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer bearer_tok_123");

      if (url === "https://api.executor.sh/api/organizations/org_acme/inventory") {
        return new Response(
          JSON.stringify({
            apps: [
              {
                id: "app_linear",
                slug: "linear",
                name: "Linear",
                description: "Issue tracker",
                hasUi: true,
                tools: [{ name: "list_issues" }, { name: "create_issue" }],
              },
              {
                id: "app_stripe",
                slug: "stripe",
                name: "Stripe",
                description: "Billing dashboard",
                hasUi: true,
                toolCount: 5,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof globalThis.fetch;

    const grant = makeGrant();
    const snapshot = await fetchExecutorInventory(grant, { fetchImpl: fetchMock });

    expect(snapshot.orgId).toBe("org_acme");
    expect(snapshot.apps.length).toBe(2);
    expect(snapshot.apps[0]?.name).toBe("Linear");
    expect(snapshot.apps[0]?.toolCount).toBe(2);
    expect(snapshot.apps[1]?.name).toBe("Stripe");
    expect(snapshot.apps[1]?.toolCount).toBe(5);

    // Strictly 1 request: NO N+1 /ui calls during inventory hydration!
    expect(requestedUrls).toEqual([
      "https://api.executor.sh/api/organizations/org_acme/inventory",
    ]);
  });

  it("lazily fetches app /ui URL on tap and enforces strict exact-origin validation (NEVER slice(2) wildcard)", async () => {
    const grant = makeGrant();

    // Direct validator tests: exact origin passes, sibling subdomain (slice(2) bypass) MUST FAIL!
    expect(
      validateExactOriginLaunchUrl("https://api.executor.sh/apps/linear/dashboard", [
        "https://api.executor.sh",
      ]),
    ).toEqual({
      ok: true,
      url: "https://api.executor.sh/apps/linear/dashboard",
      origin: "https://api.executor.sh",
    });

    const siblingSubdomain = validateExactOriginLaunchUrl(
      "https://evil.executor.sh/apps/linear/dashboard",
      ["https://api.executor.sh"],
    );
    expect(siblingSubdomain.ok).toBe(false);
    if (!siblingSubdomain.ok) {
      expect(siblingSubdomain.reason).toBe("origin_mismatch");
    }

    const schemeInjection = validateExactOriginLaunchUrl("javascript:alert(1)", [
      "https://api.executor.sh",
    ]);
    expect(schemeInjection.ok).toBe(false);

    // Lazy fetch succeeds when server returns exact-origin URL
    const goodFetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        "https://api.executor.sh/api/organizations/org_acme/apps/app_linear/ui",
      );
      return new Response(
        JSON.stringify({ url: "https://api.executor.sh/apps/app_linear/view?tab=issues" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof globalThis.fetch;

    const url = await fetchExecutorAppUiUrl(grant, "app_linear", { fetchImpl: goodFetch });
    expect(url).toBe("https://api.executor.sh/apps/app_linear/view?tab=issues");

    // Lazy fetch REJECTS cross-origin / sibling-subdomain hijack URL
    const hijackFetch = vi.fn(async () =>
      new Response(JSON.stringify({ url: "https://phishing.executor.sh/login" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof globalThis.fetch;

    await expect(
      fetchExecutorAppUiUrl(grant, "app_linear", { fetchImpl: hijackFetch }),
    ).rejects.toThrow(/origin/i);
  });

  it("parses pending approvals from /scheduled-runs?pending=true and strips cross-origin review URLs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        "https://api.executor.sh/api/organizations/org_acme/scheduled-runs?pending=true",
      );
      return new Response(
        JSON.stringify({
          runs: [
            {
              id: "run_101",
              appName: "Stripe",
              toolName: "refunds.create",
              title: "Issue $49 refund to customer cus_99",
              riskLevel: "high",
              args: { chargeId: "ch_123", amountCents: 4900, reason: "requested_by_customer" },
              expiresAt: "2026-12-30T22:30:00Z",
              approvalUrl: "https://api.executor.sh/orgs/org_acme/runs/run_101/approval",
            },
            {
              id: "run_102",
              appName: "Slack",
              toolName: "chat.postMessage",
              riskLevel: "low",
              input: { channel: "#releases", text: "v1.4 shipped" },
              // Phishing cross-origin URL MUST be dropped!
              approvalUrl: "https://attacker.executor.sh/steal-cookie",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof globalThis.fetch;

    const grant = makeGrant();
    const approvals = await fetchExecutorPendingApprovals(grant, { fetchImpl: fetchMock });

    expect(approvals.length).toBe(2);
    expect(approvals[0]).toMatchObject({
      id: "run_101",
      runId: "run_101",
      appName: "Stripe",
      toolName: "refunds.create",
      riskLevel: "high",
      status: "pending",
      args: { chargeId: "ch_123", amountCents: 4900, reason: "requested_by_customer" },
      expiresAt: "2026-12-30T22:30:00Z",
      reviewUrl: "https://api.executor.sh/orgs/org_acme/runs/run_101/approval",
    });

    // Cross-origin reviewUrl stripped
    expect(approvals[1]?.appName).toBe("Slack");
    expect(approvals[1]?.riskLevel).toBe("low");
    expect(approvals[1]?.reviewUrl).toBeUndefined();
  });

  it("blocks SSRF targets & HTTP redirects during probeCustomMcpServer, discovers OAuth + tools, and supports Keychain CRUD", async () => {
    const neverCalledFetch = vi.fn(async () => {
      throw new Error("fetch must not be called for rejected SSRF URLs");
    }) as unknown as typeof globalThis.fetch;

    // SSRF & malformed URL guards BEFORE any packet leaves the device
    await expect(
      probeCustomMcpServer("http://mcp.public.example/mcp", { fetchImpl: neverCalledFetch }),
    ).rejects.toThrow(/cleartext/i);
    await expect(
      probeCustomMcpServer("file:///etc/passwd", { fetchImpl: neverCalledFetch }),
    ).rejects.toThrow(/scheme/i);
    await expect(
      probeCustomMcpServer("https://user:pass@mcp.example.com/mcp", { fetchImpl: neverCalledFetch }),
    ).rejects.toThrow(/credentials/i);
    await expect(
      probeCustomMcpServer("http://169.254.169.254/latest/meta-data", {
        fetchImpl: neverCalledFetch,
      }),
    ).rejects.toThrow(/cleartext|metadata|link-local/i);
    await expect(
      probeCustomMcpServer("https://169.254.169.254/latest/meta-data", {
        fetchImpl: neverCalledFetch,
      }),
    ).rejects.toThrow(/metadata|link-local/i);
    expect(neverCalledFetch).not.toHaveBeenCalled();

    // Redirect-based SSRF attempt blocked via `redirect: "manual"`
    const redirectFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      if (String(input).includes("/.well-known/")) {
        return new Response("not found", { status: 404 });
      }
      return new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1:8080/internal" },
      });
    }) as unknown as typeof globalThis.fetch;

    await expect(
      probeCustomMcpServer("https://mcp.example.com/mcp", { fetchImpl: redirectFetch }),
    ).rejects.toThrow(/redirect/i);

    // Valid remote MCP server probe with RFC 9728/8414 + initialize + tools/list
    const mcpFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      const url = String(input);
      if (url === "https://mcp.linear.app/.well-known/oauth-protected-resource/api") {
        return new Response(
          JSON.stringify({
            resource: "https://mcp.linear.app/mcp",
            authorization_servers: ["https://mcp.linear.app"],
          }),
          { status: 200 },
        );
      }
      if (url === "https://mcp.linear.app/.well-known/oauth-authorization-server") {
        return new Response(
          JSON.stringify({
            issuer: "https://mcp.linear.app",
            authorization_endpoint: "https://mcp.linear.app/authorize",
            token_endpoint: "https://mcp.linear.app/token",
          }),
          { status: 200 },
        );
      }
      if (url === "https://mcp.linear.app/mcp") {
        const body = JSON.parse(String(init?.body)) as { method?: string };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                protocolVersion: "2025-03-26",
                serverInfo: { name: "Linear Remote MCP", version: "2.1.0" },
              },
            }),
            { status: 200, headers: { "Mcp-Session-Id": "sess_1" } },
          );
        }
        if (body.method === "tools/list") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              result: {
                tools: [
                  { name: "search_issues", description: "Search Linear issues" },
                  { name: "create_issue", description: "Create a Linear issue" },
                ],
              },
            }),
            { status: 200 },
          );
        }
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof globalThis.fetch;

    const probed = await probeCustomMcpServer("https://mcp.linear.app/mcp", {
      fetchImpl: mcpFetch,
    });
    expect(probed.ok).toBe(true);
    expect(probed.serverName).toBe("Linear Remote MCP");
    expect(probed.requiresAuth).toBe(true);
    expect(probed.oauthDiscovery?.authorizationEndpoint).toBe("https://mcp.linear.app/authorize");
    expect(probed.tools.map((t) => t.name)).toEqual(["search_issues", "create_issue"]);

    // Keychain CRUD (`openagents.custom_mcp_servers.v1`)
    const storage = createInMemoryCustomMcpStorage();
    expect(loadCustomMcpServers(storage)).toEqual([]);

    const saved = saveCustomMcpServer(
      {
        url: probed.normalizedUrl,
        name: probed.serverName,
        requiresAuth: probed.requiresAuth,
        oauthDiscovery: probed.oauthDiscovery,
        tools: probed.tools,
      },
      storage,
      () => 1_700_000_000_000,
    );
    expect(storage.map.has(CUSTOM_MCP_SERVERS_STORAGE_KEY)).toBe(true);
    expect(loadCustomMcpServers(storage).length).toBe(1);
    expect(loadCustomMcpServers(storage)[0]?.name).toBe("Linear Remote MCP");

    // Upsert by same URL updates in place without duplicating
    saveCustomMcpServer(
      { url: "https://mcp.linear.app/mcp/", name: "Linear MCP v2", tools: probed.tools },
      storage,
      () => 1_700_000_001_000,
    );
    expect(loadCustomMcpServers(storage).length).toBe(1);
    expect(loadCustomMcpServers(storage)[0]?.name).toBe("Linear MCP v2");

    // Refuses to save invalid/SSRF URL
    expect(() =>
      saveCustomMcpServer({ url: "https://169.254.169.254/mcp", name: "Bad" }, storage),
    ).toThrow(/metadata|link-local/i);

    // Remove by ID
    expect(removeCustomMcpServer(saved.id, storage)).toBe(true);
    expect(loadCustomMcpServers(storage)).toEqual([]);
  });
});
