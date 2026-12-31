import { describe, expect, it, vi } from "vitest";
import { computePkceChallengeS256 } from "./executorAuth.ts";
import {
  authorizeConnector,
  buildConnectorAuthorizeUrl,
  CONNECTOR_CATEGORIES,
  countConnectedConnectors,
  DEFAULT_CONNECTOR_CATALOG,
  derivePkceChallengeS256,
  encodeBase64Url,
  fetchCloudConnectors,
  filterConnectors,
  generatePkceVerifier,
  getRecommendedConnectorsForRole,
  hydrateConnectorCatalog,
  loadPhoneConnectorToggles,
  makeConnectorRefreshKey,
  normalizePhoneConnectorQuery,
  parseOAuthCallbackUrl,
  PendingPkceStore,
  PHONE_CONNECTOR_PRIVACY_SUBTITLE,
  PHONE_CONNECTOR_STORAGE_KEY,
  queryPhoneConnectorOnDemand,
  refreshCloudConnectorToken,
  savePhoneConnectorToggles,
  SingleFlightKeyedLock,
  togglePhoneConnector,
  type ConnectorKeyValueStorage,
  type OAConnectorsNativeBridge,
} from "./connectors.ts";

function makeMemoryStorage(): ConnectorKeyValueStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key),
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("connectors catalog, filtering, recommendations, OAuth, and phone bounds", () => {
  it("exposes all 9 categories and 36+ connectors and filters cleanly by category", () => {
    expect(CONNECTOR_CATEGORIES).toEqual([
      "All",
      "On this phone",
      "Developer",
      "Productivity",
      "Communication",
      "Finance & Ops",
      "Password managers",
      "Executor & MCP",
      "Team plugins",
    ]);

    expect(DEFAULT_CONNECTOR_CATALOG.length).toBeGreaterThanOrEqual(36);
    expect(filterConnectors(DEFAULT_CONNECTOR_CATALOG, { category: "All" }).length).toBe(
      DEFAULT_CONNECTOR_CATALOG.length,
    );

    const onPhone = filterConnectors(DEFAULT_CONNECTOR_CATALOG, { category: "On this phone" });
    expect(onPhone.map((c) => c.id)).toEqual([
      "phone_calendar",
      "phone_reminders",
      "phone_contacts",
    ]);
    for (const item of onPhone) {
      expect(item.privacyNote).toBe(PHONE_CONNECTOR_PRIVACY_SUBTITLE);
    }

    const developer = filterConnectors(DEFAULT_CONNECTOR_CATALOG, { category: "Developer" });
    expect(developer.map((c) => c.id)).toEqual([
      "github",
      "linear",
      "gitlab",
      "jira",
      "vercel",
      "cloudflare",
      "sentry",
      "datadog",
      "pagerduty",
      "figma",
      "supabase",
      "neon",
    ]);

    const communication = filterConnectors(DEFAULT_CONNECTOR_CATALOG, {
      category: "Communication",
    });
    expect(communication.map((c) => c.id)).toEqual([
      "gmail",
      "slack",
      "outlook",
      "microsoft_teams",
      "discord",
      "x_twitter",
      "whatsapp",
      "telegram",
    ]);

    const productivity = filterConnectors(DEFAULT_CONNECTOR_CATALOG, {
      category: "Productivity",
    });
    expect(productivity.map((c) => c.id)).toEqual([
      "google_calendar",
      "google_drive",
      "google_docs_sheets",
      "notion",
      "airtable",
      "todoist",
      "obsidian",
      "dropbox",
    ]);

    const passwordManagers = filterConnectors(DEFAULT_CONNECTOR_CATALOG, {
      category: "Password managers",
    });
    expect(passwordManagers.map((c) => c.id)).toEqual(["onepassword", "bitwarden"]);

    const finance = filterConnectors(DEFAULT_CONNECTOR_CATALOG, { category: "Finance & Ops" });
    expect(finance.map((c) => c.id)).toEqual([
      "stripe",
      "quickbooks",
      "mercury",
      "brex",
      "hubspot",
      "salesforce",
      "zendesk",
    ]);

    const teamPlugins = filterConnectors(DEFAULT_CONNECTOR_CATALOG, { category: "Team plugins" });
    expect(teamPlugins.length).toBeGreaterThanOrEqual(2);
  });

  it("filters by connectedOnly toggle and counts connected connectors across cloud, phone, and daemon plugins", () => {
    const hydrated = hydrateConnectorCatalog({
      cloudConnectors: [
        {
          connectorId: "conn_gh_1",
          provider: "github",
          label: "GitHub",
          scopes: ["repo:read"],
          allowedHosts: ["api.github.com"],
          enabled: true,
          hasAccessToken: true,
          needsAuth: false,
          lastHopHandle: "lh_gh_1",
        },
        {
          connectorId: "conn_sl_2",
          provider: "slack",
          label: "Slack",
          scopes: ["channels:history"],
          allowedHosts: ["slack.com"],
          enabled: true,
          hasAccessToken: true,
          needsAuth: true, // Needs re-auth, so NOT currently connected
        },
      ],
      phoneToggles: { calendar: true, reminders: true, contacts: false },
      phonePermissions: { calendar: "granted", reminders: "denied", contacts: "not_determined" },
      daemonPlugins: {
        bareModelMode: false,
        enabledPluginIds: ["typesafe"],
        plugins: [
          {
            pluginId: "typesafe",
            name: "typesafe",
            title: "Typesafe",
            category: "installed",
            description: "Strict TypeScript workspace skill",
            trustTier: "verified",
            defaultEnabled: true,
            enabled: true,
            startupEstimatedTokens: 250,
          },
        ],
      },
      executorApps: [
        {
          id: "app_linear",
          slug: "linear",
          name: "Linear (Executor)",
          description: "Org Executor app",
          iconName: "sourcecontrol.tracker-linear",
          hasUi: true,
          connected: true,
          toolCount: 4,
          orgId: "org_1",
          serverOrigin: "https://api.executor.sh",
          grantKey: "gk_1",
        },
      ],
      customMcpServers: [
        {
          id: "mcp_custom_1",
          url: "https://mcp.example.com/mcp",
          origin: "https://mcp.example.com",
          name: "Custom MCP",
          requiresAuth: false,
          tools: [{ name: "ping" }],
          addedAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    });

    // Connected: GitHub (cloud) + Calendar (phone) + Typesafe (daemon) + Linear (Executor) + Custom MCP.
    // Reminders is toggled on but denied, Slack needsAuth -> both excluded from connected.
    expect(countConnectedConnectors(hydrated)).toBe(5);

    const onlyConnected = filterConnectors(hydrated, { connectedOnly: true });
    expect(onlyConnected.map((c) => c.id)).toEqual([
      "github",
      "phone_calendar",
      "daemon_plugin_typesafe",
      "executor_app_org_1_app_linear",
      "custom_mcp_mcp_custom_1",
    ]);

    const executorCategory = filterConnectors(hydrated, { category: "Executor & MCP" });
    expect(executorCategory.map((c) => c.id)).toEqual([
      "executor_app_org_1_app_linear",
      "custom_mcp_mcp_custom_1",
    ]);

    const connectedPhoneOnly = filterConnectors(hydrated, {
      category: "On this phone",
      connectedOnly: true,
    });
    expect(connectedPhoneOnly.map((c) => c.id)).toEqual(["phone_calendar"]);
  });

  it("personalizes For you recommendations by role and complementary connected apps", () => {
    const engRecs = getRecommendedConnectorsForRole("Engineering");
    expect(engRecs[0]?.id).toBe("github");
    expect(engRecs[1]?.id).toBe("linear");
    expect(engRecs[0]?.reason).toBe("Recommended for Engineering");

    const opsRecs = getRecommendedConnectorsForRole("Ops & finance");
    expect(opsRecs[0]?.id).toBe("stripe");
    expect(opsRecs[0]?.reason).toBe("Recommended for Ops & finance");

    const designRecs = getRecommendedConnectorsForRole("Design");
    expect(designRecs[0]?.id).toBe("figma");

    // When GitHub is already connected, Linear rises ahead with a complementary reason.
    const withGitHubConnected = DEFAULT_CONNECTOR_CATALOG.map((c) =>
      c.id === "github" ? { ...c, connected: true } : c,
    );
    const engWithGh = getRecommendedConnectorsForRole("Engineering", withGitHubConnected);
    expect(engWithGh[0]?.id).toBe("linear");
    expect(engWithGh[0]?.reason).toBe("Because you use GitHub");
    expect(engWithGh[engWithGh.length - 1]?.id).toBe("github");
  });

  it("searches across name, category, description, and tags case-insensitively", () => {
    // Match by name
    expect(filterConnectors(DEFAULT_CONNECTOR_CATALOG, { query: "stripe" }).map((c) => c.id)).toEqual([
      "stripe",
    ]);
    // Match by category
    expect(
      filterConnectors(DEFAULT_CONNECTOR_CATALOG, { query: "password managers" }).map((c) => c.id),
    ).toEqual(["onepassword", "bitwarden"]);
    // Match by description words (multi-term)
    expect(
      filterConnectors(DEFAULT_CONNECTOR_CATALOG, { query: "pull requests repos" }).map((c) => c.id),
    ).toEqual(["github"]);
    // Match by privacy note / tag on native phone connectors
    expect(
      filterConnectors(DEFAULT_CONNECTOR_CATALOG, { query: "bulk-synced" }).map((c) => c.id),
    ).toEqual(["phone_contacts"]);
    // Combine search + category
    expect(
      filterConnectors(DEFAULT_CONNECTOR_CATALOG, {
        category: "Productivity",
        query: "calendar",
      }).map((c) => c.id),
    ).toEqual(["google_calendar"]);
  });

  it("parses OAuth callback URLs strictly and rejects state mismatches, wrong schemes, and raw tokens", () => {
    const ok = parseOAuthCallbackUrl(
      "openagents://oauth/callback?code=oa_code_123&state=st_abc&connector_id=conn_1",
      "st_abc",
    );
    expect(ok).toEqual({
      ok: true,
      cancelled: false,
      code: "oa_code_123",
      state: "st_abc",
      connectorId: "conn_1",
      status: "authorized",
    });

    // User cancellation (empty string from ASWebAuthenticationSession / Custom Tabs)
    expect(parseOAuthCallbackUrl("", "st_abc")).toEqual({
      ok: false,
      cancelled: true,
      error: "cancelled",
    });

    // CSRF state mismatch
    const mismatch = parseOAuthCallbackUrl(
      "openagents://oauth/callback?code=oa_code_123&state=wrong_state",
      "st_abc",
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.error).toBe("state_mismatch");

    // Wrong scheme
    const badScheme = parseOAuthCallbackUrl(
      "https://evil.example/oauth/callback?code=oa_code_123&state=st_abc",
      "st_abc",
    );
    expect(badScheme.ok).toBe(false);
    expect(badScheme.error).toBe("unexpected_callback_scheme");

    // OAuth error from provider
    const denied = parseOAuthCallbackUrl(
      "openagents://oauth/callback?error=access_denied&error_description=User+cancelled",
      "st_abc",
    );
    expect(denied.ok).toBe(false);
    expect(denied.cancelled).toBe(true);
    expect(denied.error).toBe("access_denied");
    expect(denied.errorDescription).toBe("User cancelled");

    // Security invariant: raw access_token in callback query or hash MUST be rejected
    const rawTokenLeak = parseOAuthCallbackUrl(
      "openagents://oauth/callback?access_token=secret_tok&state=st_abc",
      "st_abc",
    );
    expect(rawTokenLeak.ok).toBe(false);
    expect(rawTokenLeak.error).toBe("raw_token_forbidden_in_client_callback");

    const rawHashLeak = parseOAuthCallbackUrl(
      "openagents://oauth/callback?state=st_abc#access_token=secret_tok",
      "st_abc",
    );
    expect(rawHashLeak.ok).toBe(false);
    expect(rawHashLeak.error).toBe("raw_token_forbidden_in_client_callback");
  });

  it("authorizes a connector via OAConnectors.startOAuthSession with PKCE S256 and exchanges code server-side in OpenAgents vault", async () => {
    const github = DEFAULT_CONNECTOR_CATALOG.find((c) => c.id === "github")!;
    const fixedVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const expectedChallenge = computePkceChallengeS256(fixedVerifier);
    const expectedUrl = buildConnectorAuthorizeUrl(github, {
      state: "fixed_state_99",
      codeVerifier: fixedVerifier,
    });
    expect(expectedUrl).toContain("https://openagents.com/api/v1/connectors/oauth/start");
    expect(expectedUrl).toContain("provider=github");
    expect(expectedUrl).toContain("state=fixed_state_99");
    expect(expectedUrl).toContain(`code_challenge=${expectedChallenge}`);
    expect(expectedUrl).toContain("code_challenge_method=S256");

    // Calling without codeVerifier still emits PKCE S256 params.
    const defaultPkceUrl = new URL(buildConnectorAuthorizeUrl(github, { state: "st_default" }));
    expect(defaultPkceUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect((defaultPkceUrl.searchParams.get("code_challenge") ?? "").length).toBeGreaterThan(20);

    const bridge: OAConnectorsNativeBridge = {
      startOAuthSession: vi.fn(async (url: string, scheme: string) => {
        expect(url).toBe(expectedUrl);
        expect(scheme).toBe("openagents");
        return "openagents://oauth/callback?code=one_time_code_77&state=fixed_state_99";
      }),
      getPhoneConnectorPermission: vi.fn(async () => "not_determined"),
      requestPhoneConnectorPermission: vi.fn(async () => "granted"),
      queryPhoneConnectorOnDemand: vi.fn(async () => "{}"),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://openagents.com/api/v1/connectors");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer oa_user_token");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.provider).toBe("github");
      expect(body.oauthCode).toBe("one_time_code_77");
      expect(body.oauthState).toBe("fixed_state_99");
      expect(body.codeVerifier).toBe(fixedVerifier);
      // Never sends or receives raw access tokens on the device.
      expect(body.accessToken).toBeUndefined();
      return new Response(
        JSON.stringify({
          connector: {
            connectorId: "conn_gh_vault_1",
            lastHopHandle: "lh_handle_99",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof globalThis.fetch;

    const result = await authorizeConnector(github, "oa_user_token", {
      state: "fixed_state_99",
      codeVerifier: fixedVerifier,
      bridge,
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      ok: true,
      cancelled: false,
      connectorId: "conn_gh_vault_1",
      lastHopHandle: "lh_handle_99",
    });
  });

  it("fetches cloud connectors with ETag/304 support", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      if (headers["If-None-Match"] === '"etag-1"') {
        return new Response(null, { status: 304, headers: { etag: '"etag-1"' } });
      }
      return new Response(
        JSON.stringify({
          connectors: [
            {
              connectorId: "c1",
              provider: "gmail",
              label: "Gmail",
              scopes: ["gmail.readonly"],
              allowedHosts: ["gmail.googleapis.com"],
              enabled: true,
              hasAccessToken: true,
              needsAuth: false,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json", etag: '"etag-1"' } },
      );
    }) as unknown as typeof globalThis.fetch;

    const first = await fetchCloudConnectors({ accessToken: "tok", fetchImpl: fetchMock });
    expect(first.ok).toBe(true);
    expect(first.notModified).toBe(false);
    expect(first.etag).toBe('"etag-1"');
    expect(first.connectors.length).toBe(1);

    const second = await fetchCloudConnectors({
      accessToken: "tok",
      etag: first.etag,
      fetchImpl: fetchMock,
    });
    expect(second.ok).toBe(true);
    expect(second.notModified).toBe(true);
  });

  it("persists local phone-connector toggles and enforces strict on-demand query bounds", async () => {
    const storage = makeMemoryStorage();
    expect(loadPhoneConnectorToggles(storage)).toEqual({
      calendar: false,
      reminders: false,
      contacts: false,
    });

    savePhoneConnectorToggles({ calendar: true, reminders: false, contacts: true }, storage);
    expect(storage.map.has(PHONE_CONNECTOR_STORAGE_KEY)).toBe(true);
    expect(loadPhoneConnectorToggles(storage)).toEqual({
      calendar: true,
      reminders: false,
      contacts: true,
    });

    // Strict bounds: Calendar clamps daysAhead to [1, 30] (default 7) and limit to [1, 25] (default 10)
    expect(normalizePhoneConnectorQuery("calendar", {})).toEqual({
      ok: true,
      kind: "calendar",
      daysAhead: 7,
      limit: 10,
    });
    expect(normalizePhoneConnectorQuery("calendar", { daysAhead: 365, limit: 5000 })).toEqual({
      ok: true,
      kind: "calendar",
      daysAhead: 30,
      limit: 25,
    });
    expect(normalizePhoneConnectorQuery("calendar", { daysAhead: 0, limit: -4 })).toEqual({
      ok: true,
      kind: "calendar",
      daysAhead: 1,
      limit: 1,
    });

    // Strict bounds: Reminders clamps limit to [1, 25] and defaults includeCompleted=false
    expect(normalizePhoneConnectorQuery("reminders", { limit: 999 })).toEqual({
      ok: true,
      kind: "reminders",
      limit: 25,
      includeCompleted: false,
    });

    // Privacy invariant: Contacts REJECTS empty or 1-char queries to forbid bulk address-book dumps
    expect(normalizePhoneConnectorQuery("contacts", {})).toEqual({
      ok: false,
      kind: "contacts",
      error: "contacts_query_requires_min_2_chars",
    });
    expect(normalizePhoneConnectorQuery("contacts", { query: "J" })).toEqual({
      ok: false,
      kind: "contacts",
      error: "contacts_query_requires_min_2_chars",
    });
    expect(normalizePhoneConnectorQuery("contacts", { query: "Jordan", limit: 100 })).toEqual({
      ok: true,
      kind: "contacts",
      query: "Jordan",
      limit: 10,
    });

    // Native bridge never even gets called for unbounded/rejected contacts query
    const bridge: OAConnectorsNativeBridge = {
      startOAuthSession: vi.fn(async () => ""),
      getPhoneConnectorPermission: vi.fn(async () => "not_determined"),
      requestPhoneConnectorPermission: vi.fn(async () => "granted"),
      queryPhoneConnectorOnDemand: vi.fn(async (_kind: string, queryJson: string) => {
        const q = JSON.parse(queryJson) as { limit: number; query: string };
        expect(q.query).toBe("Jordan");
        expect(q.limit).toBe(5);
        return JSON.stringify({
          ok: true,
          kind: "contacts",
          count: 1,
          truncated: false,
          items: [{ id: "c1", name: "Jordan Lee", email: "jordan@example.com" }],
        });
      }),
    };

    const rejected = await queryPhoneConnectorOnDemand("contacts", { query: "" }, bridge);
    expect(rejected.ok).toBe(false);
    expect(bridge.queryPhoneConnectorOnDemand).not.toHaveBeenCalled();

    const okContacts = await queryPhoneConnectorOnDemand("contacts", { query: "Jordan" }, bridge);
    expect(okContacts.ok).toBe(true);
    expect(okContacts.count).toBe(1);
    expect(bridge.queryPhoneConnectorOnDemand).toHaveBeenCalledTimes(1);

    // Toggle phone connector requests permission and persists state
    const toggled = await togglePhoneConnector("calendar", true, { bridge, storage });
    expect(toggled.enabled).toBe(true);
    expect(toggled.permission).toBe("granted");
    expect(loadPhoneConnectorToggles(storage).calendar).toBe(true);
  });
});

describe("RFC 7636 PKCE (S256) and PendingPkceStore", () => {
  const RFC_7636_APPENDIX_B_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const RFC_7636_APPENDIX_B_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

  it("matches RFC 7636 Appendix B test vector with Web Crypto and with pure-TS Hermes fallback", async () => {
    // 1. Default runtime path (Web Crypto crypto.subtle.digest when available)
    const challengeWithSubtle = await derivePkceChallengeS256(RFC_7636_APPENDIX_B_VERIFIER);
    expect(challengeWithSubtle).toBe(RFC_7636_APPENDIX_B_CHALLENGE);
    expect(challengeWithSubtle).not.toMatch(/[+/=]/);

    // 2. Hermes fallback path (crypto.subtle absent)
    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: {
        getRandomValues: originalCrypto?.getRandomValues?.bind(originalCrypto),
        subtle: undefined,
      },
      configurable: true,
      writable: true,
    });
    try {
      const challengeFallback = await derivePkceChallengeS256(RFC_7636_APPENDIX_B_VERIFIER);
      expect(challengeFallback).toBe(RFC_7636_APPENDIX_B_CHALLENGE);
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
        writable: true,
      });
    }
  });

  it("generates RFC 7636 compliant PKCE verifiers (43-128 chars, [A-Za-z0-9._~-]) and unpadded base64url", () => {
    const charsetRe = /^[A-Za-z0-9._~-]+$/;

    const defaultVerifier = generatePkceVerifier();
    expect(defaultVerifier.length).toBeGreaterThanOrEqual(43);
    expect(defaultVerifier.length).toBeLessThanOrEqual(128);
    expect(charsetRe.test(defaultVerifier)).toBe(true);
    expect(defaultVerifier).not.toMatch(/[+/=]/);

    // Clamps below minimum (32 bytes -> 43 chars) and above maximum (96 bytes -> 128 chars)
    const minVerifier = generatePkceVerifier(8);
    expect(minVerifier.length).toBe(43);
    expect(charsetRe.test(minVerifier)).toBe(true);

    const maxVerifier = generatePkceVerifier(256);
    expect(maxVerifier.length).toBe(128);
    expect(charsetRe.test(maxVerifier)).toBe(true);

    // Base64url encoding never emits +, /, or =
    const encoded = encodeBase64Url(new Uint8Array([0xfb, 0xff, 0xfe, 0x00, 0x01]));
    expect(encoded).not.toMatch(/[+/=]/);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("binds pending PKCE verifiers to OAuth state with single-use consumption and TTL expiry", () => {
    let nowMs = 1_700_000_000_000;
    const store = new PendingPkceStore({ ttlMs: 60_000, now: () => nowMs });

    store.register({
      state: "st_1",
      codeVerifier: RFC_7636_APPENDIX_B_VERIFIER,
      provider: "github",
      redirectUri: "openagents://oauth/callback",
    });
    expect(store.size).toBe(1);

    // Unknown or missing state is rejected
    expect(store.consume("")).toEqual({ ok: false, error: "state_missing" });
    expect(store.consume("st_wrong")).toEqual({ ok: false, error: "state_unknown" });

    // First valid consumption succeeds and removes entry (single-use)
    const first = store.consume("st_1");
    expect(first).toEqual({
      ok: true,
      codeVerifier: RFC_7636_APPENDIX_B_VERIFIER,
      provider: "github",
      redirectUri: "openagents://oauth/callback",
    });
    expect(store.size).toBe(0);

    // Replay of same state fails
    expect(store.consume("st_1")).toEqual({ ok: false, error: "state_unknown" });

    // Expiry rejection
    store.register({
      state: "st_expiring",
      codeVerifier: "verifier_expiring_123456789012345678901234567890123",
      provider: "linear",
      redirectUri: "openagents://oauth/callback",
    });
    nowMs += 60_001;
    expect(store.consume("st_expiring")).toEqual({ ok: false, error: "state_expired" });
    expect(store.size).toBe(0);
  });

  it("rejects expired PKCE state in authorizeConnector and cleans up on cancellation", async () => {
    const github = DEFAULT_CONNECTOR_CATALOG.find((c) => c.id === "github")!;
    let nowMs = 1_700_000_000_000;
    const pkceStore = new PendingPkceStore({ ttlMs: 5_000, now: () => nowMs });

    // 1. Expired PKCE state during slow OAuth session -> rejected before vault POST
    const fetchSpy = vi.fn();
    const slowBridge: OAConnectorsNativeBridge = {
      startOAuthSession: vi.fn(async () => {
        nowMs += 10_000;
        return "openagents://oauth/callback?code=late_code&state=st_slow";
      }),
      getPhoneConnectorPermission: vi.fn(async () => "not_determined"),
      requestPhoneConnectorPermission: vi.fn(async () => "granted"),
      queryPhoneConnectorOnDemand: vi.fn(async () => "{}"),
    };

    const expiredRes = await authorizeConnector(github, "tok", {
      state: "st_slow",
      codeVerifier: RFC_7636_APPENDIX_B_VERIFIER,
      pkceStore,
      bridge: slowBridge,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch,
    });
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.error).toBe("pkce_state_expired");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pkceStore.size).toBe(0);

    // 2. Cancelled OAuth session cleans up pending verifier immediately
    const cancelBridge: OAConnectorsNativeBridge = {
      startOAuthSession: vi.fn(async () => ""),
      getPhoneConnectorPermission: vi.fn(async () => "not_determined"),
      requestPhoneConnectorPermission: vi.fn(async () => "granted"),
      queryPhoneConnectorOnDemand: vi.fn(async () => "{}"),
    };
    const cancelRes = await authorizeConnector(github, "tok", {
      state: "st_cancel",
      codeVerifier: RFC_7636_APPENDIX_B_VERIFIER,
      pkceStore,
      bridge: cancelBridge,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch,
    });
    expect(cancelRes.ok).toBe(false);
    expect(cancelRes.cancelled).toBe(true);
    expect(pkceStore.size).toBe(0);
  });
});

describe("SingleFlightKeyedLock and refreshCloudConnectorToken", () => {
  it("coalesces 5 concurrent refresh calls for the same key into 1 execution and allows clean retry after failure", async () => {
    const lock = new SingleFlightKeyedLock();
    const key = makeConnectorRefreshKey("host_1", "conn_github");

    let executions = 0;
    let releaseFirst!: (val: string) => void;

    const firstBatch = Array.from({ length: 5 }, () =>
      lock.run(key, () => {
        executions += 1;
        return new Promise<string>((resolve) => {
          releaseFirst = resolve;
        });
      }),
    );

    expect(executions).toBe(1);
    expect(lock.hasInFlight(key)).toBe(true);
    expect(lock.inFlightCount).toBe(1);

    // Distinct key runs independently without blocking on host_1::conn_github
    const otherKey = makeConnectorRefreshKey("host_1", "conn_linear");
    const otherResult = await lock.run(otherKey, async () => "linear_ok");
    expect(otherResult).toBe("linear_ok");

    releaseFirst("refreshed_token_v2");
    const results = await Promise.all(firstBatch);
    expect(results).toEqual([
      "refreshed_token_v2",
      "refreshed_token_v2",
      "refreshed_token_v2",
      "refreshed_token_v2",
      "refreshed_token_v2",
    ]);
    expect(executions).toBe(1);
    expect(lock.hasInFlight(key)).toBe(false);

    // Failure releases the lock so the next attempt retries cleanly
    let failAttempts = 0;
    const failingBatch = Array.from({ length: 3 }, () =>
      lock.run(key, async () => {
        failAttempts += 1;
        throw new Error("transient_refresh_error");
      }),
    );
    const settled = await Promise.allSettled(failingBatch);
    expect(failAttempts).toBe(1);
    for (const item of settled) {
      expect(item.status).toBe("rejected");
    }
    expect(lock.hasInFlight(key)).toBe(false);

    // Subsequent retry succeeds cleanly
    const retryResult = await lock.run(key, async () => {
      failAttempts += 1;
      return "recovered_token_v3";
    });
    expect(retryResult).toBe("recovered_token_v3");
    expect(failAttempts).toBe(2);
  });

  it("coalesces concurrent refreshCloudConnectorToken calls per (hostId, connectorId)", async () => {
    const refreshLock = new SingleFlightKeyedLock();
    let fetchCalls = 0;
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls += 1;
      expect(String(input)).toBe("https://openagents.com/api/v1/connectors/conn_gh_1/refresh");
      expect(init?.method).toBe("POST");
      await gate;
      return new Response(
        JSON.stringify({
          connector: {
            connectorId: "conn_gh_1",
            refreshed: true,
            needsAuth: false,
            lastHopHandle: "lh_gh_v2",
            updatedAtMs: 1_700_000_000_500,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof globalThis.fetch;

    const pending = Array.from({ length: 5 }, () =>
      refreshCloudConnectorToken("conn_gh_1", {
        hostId: "host_alpha",
        accessToken: "oa_tok",
        fetchImpl: fetchMock,
        refreshLock,
      }),
    );

    releaseFetch();
    const outcomes = await Promise.all(pending);

    expect(fetchCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const outcome of outcomes) {
      expect(outcome).toEqual({
        ok: true,
        connectorId: "conn_gh_1",
        refreshed: true,
        needsAuth: false,
        lastHopHandle: "lh_gh_v2",
        updatedAtMs: 1_700_000_000_500,
      });
    }
  });
});
