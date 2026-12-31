import { describe, expect, it, vi } from "vitest";
import {
  authorizeExecutorServer,
  buildExecutorAuthorizeUrl,
  computePkceChallengeS256,
  createExecutorAuthCoordinator,
  createInMemoryExecutorGrantStorage,
  discoverExecutorOAuth,
  EXECUTOR_GRANTS_STORAGE_KEY,
  EXECUTOR_OAUTH_CALLBACK_SCHEME,
  EXECUTOR_OAUTH_REDIRECT_URI,
  generatePkceVerifier,
  getExecutorGrant,
  loadExecutorGrants,
  makeExecutorGrantKey,
  parseExecutorOAuthCallbackUrl,
  refreshExecutorTokenEffect,
  registerExecutorDcrClient,
  removeExecutorGrant,
  saveExecutorGrant,
  type ExecutorGrantRecord,
  type ExecutorOAuthSessionBridge,
} from "./executorAuth.ts";
import { Effect } from "effect";

function makeFakeJwt(claims: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}.sig`;
}

function makeGrant(overrides: Partial<ExecutorGrantRecord> = {}): ExecutorGrantRecord {
  const serverOrigin = overrides.serverOrigin ?? "https://api.executor.sh";
  const userId = overrides.userId ?? "usr_1";
  const orgId = overrides.orgId ?? "org_alpha";
  return {
    key: makeExecutorGrantKey({ serverOrigin, userId, orgId }),
    serverOrigin,
    resource: overrides.resource ?? `${serverOrigin}/api`,
    userId,
    orgId,
    orgName: overrides.orgName ?? "Alpha Corp",
    clientId: overrides.clientId ?? "client_oa_1",
    authorizationEndpoint: overrides.authorizationEndpoint ?? `${serverOrigin}/oauth/authorize`,
    tokenEndpoint: overrides.tokenEndpoint ?? `${serverOrigin}/oauth/token`,
    accessToken: overrides.accessToken ?? "tok_initial",
    refreshToken: overrides.refreshToken ?? "ref_initial",
    tokenType: overrides.tokenType ?? "Bearer",
    scope: overrides.scope ?? "openid profile offline_access",
    expiresAtMs: overrides.expiresAtMs ?? 1_700_000_000_000,
    updatedAtMs: overrides.updatedAtMs ?? 1_700_000_000_000,
  };
}

describe("executorAuth — PKCE, RFC 9728/8414/DCR/8707, multi-grant isolation & Semaphore refresh", () => {
  it("computes the exact RFC 7636 Appendix B S256 PKCE challenge vector in pure TS", () => {
    // Official RFC 7636 Appendix B vector:
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(computePkceChallengeS256(verifier)).toBe(expectedChallenge);

    const generated = generatePkceVerifier();
    expect(generated.length).toBeGreaterThanOrEqual(43);
    expect(generated.length).toBeLessThanOrEqual(128);
    expect(/^[A-Za-z0-9_-]+$/.test(generated)).toBe(true);
    expect(generated.includes("=")).toBe(false);
  });

  it("discovers RFC 9728 + RFC 8414 metadata, runs DCR, and sets RFC 8707 resource on authorize & token exchange", async () => {
    const seenTokenBodies: Array<URLSearchParams> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(init?.redirect).toBe("manual");

      if (url === "https://api.executor.sh/.well-known/oauth-protected-resource/api") {
        return new Response(
          JSON.stringify({
            resource: "https://api.executor.sh/api",
            authorization_servers: ["https://auth.executor.sh"],
            scopes_supported: ["openid", "offline_access", "executor:read"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://auth.executor.sh/.well-known/oauth-authorization-server") {
        return new Response(
          JSON.stringify({
            issuer: "https://auth.executor.sh",
            authorization_endpoint: "https://auth.executor.sh/authorize",
            token_endpoint: "https://auth.executor.sh/oauth/token",
            registration_endpoint: "https://auth.executor.sh/oauth/register",
            code_challenge_methods_supported: ["S256"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://auth.executor.sh/oauth/register") {
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.redirect_uris).toEqual([EXECUTOR_OAUTH_REDIRECT_URI]);
        expect(body.token_endpoint_auth_method).toBe("none");
        return new Response(JSON.stringify({ client_id: "dcr_client_42" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://auth.executor.sh/oauth/token") {
        const params = new URLSearchParams(String(init?.body));
        seenTokenBodies.push(params);
        return new Response(
          JSON.stringify({
            access_token: makeFakeJwt({ sub: "usr_alice", org_id: "org_acme", org_name: "Acme" }),
            refresh_token: "rt_first_1",
            token_type: "Bearer",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof globalThis.fetch;

    const discovery = await discoverExecutorOAuth("https://api.executor.sh", { fetchImpl: fetchMock });
    expect(discovery.resource).toBe("https://api.executor.sh/api");
    expect(discovery.authorizationEndpoint).toBe("https://auth.executor.sh/authorize");
    expect(discovery.tokenEndpoint).toBe("https://auth.executor.sh/oauth/token");
    expect(discovery.registrationEndpoint).toBe("https://auth.executor.sh/oauth/register");

    const dcr = await registerExecutorDcrClient(discovery, { fetchImpl: fetchMock });
    expect(dcr.clientId).toBe("dcr_client_42");

    const authUrl = buildExecutorAuthorizeUrl({
      discovery,
      clientId: dcr.clientId,
      codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      state: "st_123",
    });
    const parsedAuth = new URL(authUrl);
    expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsedAuth.searchParams.get("resource")).toBe("https://api.executor.sh/api");
    expect(parsedAuth.searchParams.get("redirect_uri")).toBe(EXECUTOR_OAUTH_REDIRECT_URI);

    // Full end-to-end authorizeExecutorServer flow
    const storage = createInMemoryExecutorGrantStorage();
    const bridge: ExecutorOAuthSessionBridge = {
      startOAuthSession: vi.fn(async (url: string, scheme: string) => {
        expect(scheme).toBe(EXECUTOR_OAUTH_CALLBACK_SCHEME);
        const u = new URL(url);
        expect(u.searchParams.get("resource")).toBe("https://api.executor.sh/api");
        expect(u.searchParams.get("code_challenge_method")).toBe("S256");
        const state = u.searchParams.get("state")!;
        return `${EXECUTOR_OAUTH_REDIRECT_URI}?code=auth_code_999&state=${encodeURIComponent(state)}`;
      }),
    };

    const grant = await authorizeExecutorServer("https://api.executor.sh", {
      bridge,
      storage,
      fetchImpl: fetchMock,
      nowMs: () => 1_700_000_000_000,
    });

    expect(grant.userId).toBe("usr_alice");
    expect(grant.orgId).toBe("org_acme");
    expect(grant.orgName).toBe("Acme");
    expect(grant.resource).toBe("https://api.executor.sh/api");
    expect(grant.refreshToken).toBe("rt_first_1");
    expect(storage.map.has(EXECUTOR_GRANTS_STORAGE_KEY)).toBe(true);

    // Token exchange MUST include PKCE code_verifier AND RFC 8707 resource!
    expect(seenTokenBodies.length).toBe(1);
    expect(seenTokenBodies[0]!.get("grant_type")).toBe("authorization_code");
    expect(seenTokenBodies[0]!.get("resource")).toBe("https://api.executor.sh/api");
    expect((seenTokenBodies[0]!.get("code_verifier") ?? "").length).toBeGreaterThanOrEqual(43);
  });

  it("isolates multi-account grants strictly by (serverOrigin, userId, orgId) tuple", () => {
    const storage = createInMemoryExecutorGrantStorage();

    const g1 = saveExecutorGrant(
      makeGrant({
        serverOrigin: "https://api.executor.sh",
        userId: "user_1",
        orgId: "org_a",
        accessToken: "tok_cloud_u1_orga",
      }),
      storage,
    );
    const g2 = saveExecutorGrant(
      makeGrant({
        serverOrigin: "https://api.executor.sh",
        userId: "user_1",
        orgId: "org_b",
        accessToken: "tok_cloud_u1_orgb",
      }),
      storage,
    );
    const g3 = saveExecutorGrant(
      makeGrant({
        serverOrigin: "https://api.executor.sh",
        userId: "user_2",
        orgId: "org_a",
        accessToken: "tok_cloud_u2_orga",
      }),
      storage,
    );
    const g4 = saveExecutorGrant(
      makeGrant({
        serverOrigin: "https://executor.corp.example",
        userId: "user_1",
        orgId: "org_a",
        accessToken: "tok_selfhost_u1_orga",
      }),
      storage,
    );

    expect(new Set([g1.key, g2.key, g3.key, g4.key]).size).toBe(4);
    expect(loadExecutorGrants(storage).length).toBe(4);

    // Updating (cloud, user_1, org_a) MUST NOT affect org_b, user_2, or selfhost.
    saveExecutorGrant({ ...g1, accessToken: "tok_cloud_u1_orga_v2" }, storage);
    expect(getExecutorGrant(g1, storage)?.accessToken).toBe("tok_cloud_u1_orga_v2");
    expect(getExecutorGrant(g2, storage)?.accessToken).toBe("tok_cloud_u1_orgb");
    expect(getExecutorGrant(g3, storage)?.accessToken).toBe("tok_cloud_u2_orga");
    expect(getExecutorGrant(g4, storage)?.accessToken).toBe("tok_selfhost_u1_orga");

    // Removing one tuple leaves the other 3 untouched.
    expect(removeExecutorGrant(g2, storage)).toBe(true);
    expect(getExecutorGrant(g2, storage)).toBeNull();
    expect(loadExecutorGrants(storage).length).toBe(3);
    expect(getExecutorGrant(g1, storage)?.accessToken).toBe("tok_cloud_u1_orga_v2");
  });

  it("deduplicates concurrent token refreshes via 1-permit Semaphore and sends RFC 8707 resource on refresh (EXE-D07 fix)", async () => {
    const storage = createInMemoryExecutorGrantStorage();
    let now = 2_000_000_000_000;

    // Expired grant (expiresAtMs in the past)
    const expired = saveExecutorGrant(
      makeGrant({
        serverOrigin: "https://api.executor.sh",
        resource: "https://api.executor.sh/api",
        userId: "usr_race",
        orgId: "org_race",
        accessToken: "tok_expired",
        refreshToken: "rt_single_use_v1",
        expiresAtMs: now - 10_000,
      }),
      storage,
    );

    let refreshCallCount = 0;
    const seenRefreshParams: Array<URLSearchParams> = [];

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      refreshCallCount += 1;
      const params = new URLSearchParams(String(init?.body));
      seenRefreshParams.push(params);

      // Simulate network latency so all 6 concurrent callers pile up on the 1-permit Semaphore.
      await new Promise((resolve) => setTimeout(resolve, 25));

      // Single-use rotating refresh token check: if called twice with v1, fail like real OAuth 2.1!
      if (params.get("refresh_token") !== "rt_single_use_v1") {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }

      return new Response(
        JSON.stringify({
          access_token: "tok_rotated_v2",
          refresh_token: "rt_single_use_v2",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof globalThis.fetch;

    const coordinator = createExecutorAuthCoordinator({
      storage,
      fetchImpl: fetchMock,
      nowMs: () => now,
    });

    // Fire 6 concurrent callers at the exact same tick!
    const results = await Promise.all([
      coordinator.getValidGrant(expired),
      coordinator.getValidGrant(expired),
      coordinator.getValidGrant(expired),
      coordinator.getValidGrant(expired),
      coordinator.getValidGrant(expired),
      coordinator.getValidGrant(expired),
    ]);

    // Single-flight Semaphore MUST have deduplicated all 6 to exactly 1 network refresh.
    expect(refreshCallCount).toBe(1);
    for (const r of results) {
      expect(r.accessToken).toBe("tok_rotated_v2");
      expect(r.refreshToken).toBe("rt_single_use_v2");
    }

    // Critical EXE-D07 fix: RFC 8707 `resource` MUST be included in refresh request!
    expect(seenRefreshParams.length).toBe(1);
    expect(seenRefreshParams[0]!.get("grant_type")).toBe("refresh_token");
    expect(seenRefreshParams[0]!.get("refresh_token")).toBe("rt_single_use_v1");
    expect(seenRefreshParams[0]!.get("resource")).toBe("https://api.executor.sh/api");

    // Direct refreshExecutorTokenEffect also enforces RFC 8707 resource & rejects invalid endpoints.
    const badEndpointGrant = makeGrant({
      tokenEndpoint: "http://evil.example.com/oauth/token",
    });
    const exit = await Effect.runPromiseExit(
      refreshExecutorTokenEffect(badEndpointGrant, { fetchImpl: fetchMock }),
    );
    expect(exit._tag).toBe("Failure");
  });

  it("rejects cleartext public URLs, raw tokens in OAuth callback, and state mismatches", async () => {
    await expect(discoverExecutorOAuth("http://api.executor.sh")).rejects.toThrow(/cleartext/i);

    const rawTokenExit = await Effect.runPromiseExit(
      parseExecutorOAuthCallbackUrl(
        `${EXECUTOR_OAUTH_REDIRECT_URI}?access_token=leak&state=s1`,
        "s1",
      ),
    );
    expect(rawTokenExit._tag).toBe("Failure");

    const mismatchExit = await Effect.runPromiseExit(
      parseExecutorOAuthCallbackUrl(`${EXECUTOR_OAUTH_REDIRECT_URI}?code=c1&state=wrong`, "s1"),
    );
    expect(mismatchExit._tag).toBe("Failure");
  });
});
