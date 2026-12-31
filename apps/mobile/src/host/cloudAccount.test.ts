import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createMemoryPlatformBridge,
  registerPlatformBridge,
  registerPlatformFetch,
} from "@openagentsinc/app-contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const secureStore = new Map<string, string>();
const mockBridge = {
  ...createMemoryPlatformBridge("iPhone Test"),
  getSecureItem: vi.fn((key: string): string | undefined => secureStore.get(key)),
  setSecureItem: vi.fn((key: string, value: string): void => {
    secureStore.set(key, value);
  }),
  deleteSecureItem: vi.fn((key: string): void => {
    secureStore.delete(key);
  }),
  openUrl: vi.fn(),
  haptic: vi.fn(),
  deviceName: vi.fn(() => "iPhone Test"),
};
const mockFetch = vi.fn<typeof globalThis.fetch>();

registerPlatformBridge(mockBridge);
registerPlatformFetch((...args) => mockFetch(...args));

import {
  buildOpenAgentsApiUrl,
  buildSsoAuthorizeUrl,
  CLOUD_ACCOUNT_STORAGE_KEY,
  exchangeSsoCallback,
  fetchAccountProfileAndCredits,
  formatUsdCents,
  getOnboardingRoleMeta,
  loadCloudAccount,
  loadOnboardingState,
  markOnboardingCompleted,
  ONBOARDING_ROLE_METADATA,
  OPENAGENTS_BILLING_URL,
  parseSsoCallbackUrl,
  PLAN_TIER_METADATA,
  pollBrowserDeviceAuth,
  refreshSavedCloudAccount,
  resolveOpenAgentsOrigin,
  saveCloudAccount,
  saveOnboardingRole,
  setCloudLocalOnlyMode,
  signOutCloudAccount,
  skipCloudForLocalMode,
  startBrowserDeviceAuth,
  startMagicEmailAuth,
  usdMicrosToCents,
  verifyMagicEmailAuth,
  type CloudAccountSession,
} from "./cloudAccount.ts";
import {
  canOfferContinueInCloud,
  continueSessionInCloud,
  createCloudAgentSession,
  createCloudAgentTarget,
  fetchCloudAgentTranscript,
  isCloudAgentTarget,
  isOfflineHostError,
  isPairedHostTarget,
  listCloudAgentSessions,
  sendCloudAgentPrompt,
  type CloudAgentExecutionTarget,
  type ExecutionTarget,
} from "./executionTarget.ts";
import type { PairedHostRecord, RemoteSessionSummary } from "./hostClient.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(body: string, status = 200, contentType = "text/event-stream"): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": contentType },
  });
}

const SAMPLE_SESSION: CloudAccountSession = {
  accessToken: "oa_tok_live_12345",
  refreshToken: "oa_ref_live_67890",
  expiresAt: "2027-01-01T00:00:00.000Z",
  profile: {
    userId: "usr_01",
    email: "dev@openagents.com",
    displayName: "Ada Lovelace",
    handle: "ada",
    avatarUrl: null,
    planTier: "plus",
    provider: "apple",
  },
  credits: {
    balanceUsdCents: 2450,
    currency: "USD",
    monthlyIncludedUsdCents: 2000,
    updatedAt: "2026-12-30T00:00:00.000Z",
  },
  localOnlyMode: false,
  savedAt: "2026-12-30T00:00:00.000Z",
};

const SAMPLE_PAIRED_HOST: PairedHostRecord = {
  serverId: "srv_mac_01",
  hostName: "MacBook Pro",
  version: "0.9.0",
  activeUrl: "http://192.168.1.42:49375",
  activeKind: "lan",
  sessionToken: "host_tok_abc",
  deviceId: "dev_ios_1",
  expiresAt: "2027-01-01T00:00:00.000Z",
  candidateUrls: [{ kind: "lan", url: "http://192.168.1.42:49375" }],
};

const SAMPLE_LOCAL_SESSION: RemoteSessionSummary = {
  id: "sess_local_42",
  title: "Fix mobile auth flow",
  status: "idle",
  cwd: "/Users/dev/work/app",
  model: "psionic/zeratul",
  turns: 4,
  updatedAt: "2026-12-30T05:00:00.000Z",
};

beforeEach(() => {
  secureStore.clear();
  vi.clearAllMocks();
});

describe("cloudAccount — Keychain persistence & USD formatting", () => {
  it("persists, updates, and signs out account state under openagents.cloud_account.v1", () => {
    expect(loadCloudAccount()).toBeNull();

    saveCloudAccount(SAMPLE_SESSION);
    expect(mockBridge.setSecureItem).toHaveBeenCalledWith(
      CLOUD_ACCOUNT_STORAGE_KEY,
      expect.any(String),
    );

    const loaded = loadCloudAccount();
    expect(loaded).not.toBeNull();
    expect(loaded?.accessToken).toBe("oa_tok_live_12345");
    expect(loaded?.profile.displayName).toBe("Ada Lovelace");
    expect(loaded?.profile.planTier).toBe("plus");
    expect(loaded?.credits.balanceUsdCents).toBe(2450);
    expect(loaded?.localOnlyMode).toBe(false);

    const localMode = setCloudLocalOnlyMode(true);
    expect(localMode?.localOnlyMode).toBe(true);
    expect(loadCloudAccount()?.localOnlyMode).toBe(true);

    signOutCloudAccount();
    expect(mockBridge.deleteSecureItem).toHaveBeenCalledWith(CLOUD_ACCOUNT_STORAGE_KEY);
    expect(loadCloudAccount()).toBeNull();
  });

  it("handles corrupted Keychain JSON safely without throwing", () => {
    secureStore.set(CLOUD_ACCOUNT_STORAGE_KEY, "{not-valid-json");
    expect(loadCloudAccount()).toBeNull();
  });

  it("formats USD cents cleanly and matches v1.0 USD-only plan badges", () => {
    expect(formatUsdCents(0)).toBe("$0.00");
    expect(formatUsdCents(500)).toBe("$5.00");
    expect(formatUsdCents(2450)).toBe("$24.50");
    expect(formatUsdCents(125000)).toBe("$1,250.00");
    expect(formatUsdCents(-350)).toBe("-$3.50");
    expect(formatUsdCents(Number.NaN)).toBe("$0.00");
    expect(usdMicrosToCents(24_500_000)).toBe(2450);

    expect(PLAN_TIER_METADATA.free.badgeLabel).toBe("Free $0 + $5");
    expect(PLAN_TIER_METADATA.plus.badgeLabel).toBe("Plus $20");
    expect(PLAN_TIER_METADATA.super.badgeLabel).toBe("Super $100");
    expect(PLAN_TIER_METADATA.ultra.badgeLabel).toBe("Ultra $200");
    expect(OPENAGENTS_BILLING_URL).toBe("https://openagents.com/billing");
  });

  it("contains zero forbidden crypto jargon or 'Sign in' wording across UI screens and metadata", () => {
    const forbidden = /\b(sats|bitcoin|lightning|wallet|sign in)\b/i;

    for (const meta of Object.values(PLAN_TIER_METADATA)) {
      expect(forbidden.test(`${meta.name} ${meta.badgeLabel} ${meta.summary}`)).toBe(false);
    }
    for (const role of ONBOARDING_ROLE_METADATA) {
      expect(
        forbidden.test(
          `${role.label} ${role.starterGreeting} ${role.recommendedConnectors.join(" ")}`,
        ),
      ).toBe(false);
    }

    const welcomeSource = [
      readFileSync(resolve(process.cwd(), "src/screens/WelcomeOnboardingScreen.tsx"), "utf8"),
      readFileSync(resolve(process.cwd(), "src/components/onboarding/OnboardingWelcomeStep.tsx"), "utf8"),
      readFileSync(resolve(process.cwd(), "src/components/onboarding/OnboardingSlidesStep.tsx"), "utf8"),
      readFileSync(resolve(process.cwd(), "src/components/onboarding/OnboardingRoleStep.tsx"), "utf8"),
    ].join("\n");
    const sheetSource = readFileSync(
      resolve(process.cwd(), "src/screens/AccountCreditsSheet.tsx"),
      "utf8",
    );
    expect(forbidden.test(welcomeSource)).toBe(false);
    expect(forbidden.test(sheetSource)).toBe(false);
    expect(welcomeSource).toContain("Log in with OpenAgents");
    expect(welcomeSource).toContain("Pair Local Computer");
    expect(sheetSource).toContain("OPENAGENTS_BILLING_URL");
  });
});

describe("cloudAccount — SSO URL, callback parsing, account fetch & onboarding", () => {
  it("builds live WorkOS OAuth / login URLs targeting https://openagents.com/api/auth/*", () => {
    const googleUrl = new URL(buildSsoAuthorizeUrl("google", "openagents://auth/callback"));
    expect(googleUrl.origin).toBe("https://openagents.com");
    expect(googleUrl.pathname).toBe("/api/auth/workos/oauth/start");
    expect(googleUrl.searchParams.get("provider")).toBe("GoogleOAuth");

    const githubUrl = new URL(buildSsoAuthorizeUrl("github", "openagents://auth/callback"));
    expect(githubUrl.pathname).toBe("/api/auth/workos/oauth/start");
    expect(githubUrl.searchParams.get("provider")).toBe("GitHubOAuth");

    const loginUrl = new URL(buildSsoAuthorizeUrl("openagents", "openagents://auth/callback"));
    expect(loginUrl.pathname).toBe("/api/auth/login");
  });

  it("parses SSO callback URLs for query codes, hash tokens, and OAuth errors", () => {
    const codeParsed = parseSsoCallbackUrl(
      "openagents://auth/callback?code=auth_code_1&state=st_1&provider=github",
    );
    expect(codeParsed.ok).toBe(true);
    if (codeParsed.ok) {
      expect(codeParsed.code).toBe("auth_code_1");
      expect(codeParsed.state).toBe("st_1");
      expect(codeParsed.provider).toBe("github");
    }

    const hashParsed = parseSsoCallbackUrl(
      "openagents://auth/callback#access_token=oa_tok_direct&provider=google",
    );
    expect(hashParsed.ok).toBe(true);
    if (hashParsed.ok) {
      expect(hashParsed.accessToken).toBe("oa_tok_direct");
      expect(hashParsed.provider).toBe("google");
    }

    const errParsed = parseSsoCallbackUrl(
      "openagents://auth/callback?error=access_denied&error_description=User+cancelled",
    );
    expect(errParsed.ok).toBe(false);
    if (!errParsed.ok) {
      expect(errParsed.error).toBe("User cancelled");
    }
  });

  it("exchanges authorization code via /api/auth/workos/exchange and hydrates /api/auth/me", async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: "oa_tok_exchanged",
          refreshToken: "oa_ref_exchanged",
          provider: "github",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: true,
          signedIn: true,
          principal: {
            accountId: "wos_usr_42",
            email: "builder@openagents.com",
            label: "Grace Hopper",
            authProvider: "github",
          },
          user: {
            planTier: "super",
          },
          credits: {
            balanceUsdCents: 8750,
            updatedAt: "2026-12-30T06:00:00.000Z",
          },
        }),
      );

    const res = await exchangeSsoCallback(
      "openagents://auth/callback?code=code_abc&state=st_ok&provider=github",
      { expectedState: "st_ok", codeVerifier: "verifier_1" },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.session.accessToken).toBe("oa_tok_exchanged");
      expect(res.session.profile.planTier).toBe("super");
      expect(res.session.credits.balanceUsdCents).toBe(8750);
      expect(formatUsdCents(res.session.credits.balanceUsdCents)).toBe("$87.50");
    }

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0]?.[0]).toBe("https://openagents.com/api/auth/workos/exchange");
    expect(mockFetch.mock.calls[1]?.[0]).toBe("https://openagents.com/api/auth/me");
    expect(loadCloudAccount()?.profile.email).toBe("builder@openagents.com");
  });

  it("supports native Magic Auth (/api/auth/workos/magic/start + verify) and Browser Device Auth (/api/auth/device/start + poll)", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ ok: true, state: "sent", expires_in: 600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          account: "wos_u1",
          access_token: "oa_at_magic",
          refresh_token: "oa_rt_magic",
          expires_in: 3600,
          usd_credits_micros: 12_500_000,
          user: { id: "u1", email: "chris@openagents.com", label: "Chris" },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: true,
          signedIn: true,
          principal: { accountId: "wos_u1", email: "chris@openagents.com", label: "Chris" },
          credits: { balanceUsdMicros: 12_500_000 },
        }),
      );

    const startRes = await startMagicEmailAuth("chris@openagents.com");
    expect(startRes.ok).toBe(true);
    expect(mockFetch.mock.calls[0]?.[0]).toBe("https://openagents.com/api/auth/workos/magic/start");
    const verifyRes = await verifyMagicEmailAuth("chris@openagents.com", "123456");
    expect(verifyRes.ok).toBe(true);
    expect(mockFetch.mock.calls[1]?.[0]).toBe("https://openagents.com/api/auth/workos/magic/verify");
    expect(mockFetch.mock.calls[2]?.[0]).toBe("https://openagents.com/api/auth/me");
    if (verifyRes.ok) {
      expect(verifyRes.session.accessToken).toBe("oa_at_magic");
      expect(verifyRes.session.credits.balanceUsdCents).toBe(1250);
    }

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          device_code: "oadc_123",
          user_code: "ABCD-EFGH",
          verification_uri: "https://openagents.com/activate",
          verification_uri_complete: "https://openagents.com/activate?code=ABCD-EFGH",
          interval: 3,
          expires_in: 900,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "authorization_pending" }, 400))
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: "oa_mcp1_tok",
          account_id: "wos_u2",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: true,
          signedIn: true,
          principal: { accountId: "wos_u2", email: "dev@openagents.com", label: "Dev" },
          credits: { balanceUsdMicros: 5_000_000 },
        }),
      );

    const devStart = await startBrowserDeviceAuth();
    expect(devStart.ok).toBe(true);
    const pending = await pollBrowserDeviceAuth("oadc_123");
    expect(pending.status).toBe("pending");
    const approved = await pollBrowserDeviceAuth("oadc_123");
    expect(approved.status).toBe("approved");
    if (approved.status === "approved") {
      expect(approved.session.accessToken).toBe("oa_mcp1_tok");
      expect(approved.session.credits.balanceUsdCents).toBe(500);
    }
  });

  it("rejects mismatched OAuth state without calling network", async () => {
    const res = await exchangeSsoCallback(
      "openagents://auth/callback?code=code_abc&state=wrong_state",
      { expectedState: "expected_state" },
    );
    expect(res.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("normalizes balanceUsdMicros in fetchAccountProfileAndCredits and refreshes saved session", async () => {
    saveCloudAccount(SAMPLE_SESSION);
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        userId: "usr_01",
        email: "dev@openagents.com",
        displayName: "Ada Lovelace",
        plan: "ultra",
        balanceUsdMicros: 199_500_000,
      }),
    );

    const refreshed = await refreshSavedCloudAccount();
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.session.profile.planTier).toBe("ultra");
      expect(refreshed.session.credits.balanceUsdCents).toBe(19950);
      expect(formatUsdCents(refreshed.session.credits.balanceUsdCents)).toBe("$199.50");
    }

    const direct = await fetchAccountProfileAndCredits("");
    expect(direct.ok).toBe(false);
  });

  it("persists onboarding role, completion, and local-only mode skip", () => {
    expect(loadOnboardingState()).toEqual({
      completed: false,
      skippedCloudForLocal: false,
      role: null,
      updatedAt: "",
    });

    const withRole = saveOnboardingRole("engineering");
    expect(withRole.role).toBe("engineering");
    expect(withRole.completed).toBe(false);
    expect(getOnboardingRoleMeta("engineering").recommendedConnectors).toContain("GitHub");

    const skipped = skipCloudForLocalMode();
    expect(skipped.completed).toBe(true);
    expect(skipped.skippedCloudForLocal).toBe(true);
    expect(loadOnboardingState().skippedCloudForLocal).toBe(true);

    const completed = markOnboardingCompleted("research");
    expect(completed.completed).toBe(true);
    expect(completed.skippedCloudForLocal).toBe(false);
    expect(completed.role).toBe("research");
  });
});

describe("executionTarget — Cloud Agents CRUD, Continue in Cloud & strict origin routing", () => {
  const cloudTarget: CloudAgentExecutionTarget = createCloudAgentTarget("oa_tok_cloud_99");

  it("discriminates paired_host vs cloud_agent execution targets cleanly", () => {
    const localTarget: ExecutionTarget = { kind: "paired_host", host: SAMPLE_PAIRED_HOST };
    expect(isPairedHostTarget(localTarget)).toBe(true);
    expect(isCloudAgentTarget(localTarget)).toBe(false);
    expect(isCloudAgentTarget(cloudTarget)).toBe(true);
    expect(isPairedHostTarget(cloudTarget)).toBe(false);
  });

  it("lists, creates, prompts, and reads transcripts on https://openagents.com/api/v1/cloud-agents", async () => {
    // 1. List with background=true (no-wake header)
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        sessions: [
          {
            id: "ca_1",
            title: "Morning Briefing",
            status: "sleeping",
            model: "psionic/zeratul",
            turns: 3,
            updatedAt: "2026-12-30T04:00:00.000Z",
          },
          {
            id: "ca_2",
            title: "Repo Watcher",
            status: "running",
            model: "psionic/zeratul",
            turns: 7,
            updatedAt: "2026-12-30T05:30:00.000Z",
          },
        ],
      }),
    );

    const listed = await listCloudAgentSessions(cloudTarget, { background: true, limit: 20 });
    expect(listed.ok).toBe(true);
    expect(listed.sessions.map((s) => s.id)).toEqual(["ca_2", "ca_1"]);
    const [listUrl, listInit] = mockFetch.mock.calls[0]!;
    expect(listUrl).toBe("https://openagents.com/api/v1/cloud-agents?limit=20");
    expect((listInit?.headers as Record<string, string>)["x-psionic-background"]).toBe("1");
    expect((listInit?.headers as Record<string, string>).Authorization).toBe(
      "Bearer oa_tok_cloud_99",
    );

    // 2. Create
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        session: {
          id: "ca_new",
          title: "PR Triage",
          status: "starting",
          model: "psionic/zeratul",
          turns: 0,
          updatedAt: "2026-12-30T06:00:00.000Z",
        },
      }),
    );
    const created = await createCloudAgentSession(cloudTarget, {
      title: "PR Triage",
      role: "engineering",
      connectorIds: ["github"],
    });
    expect(created.ok).toBe(true);
    expect(created.session?.id).toBe("ca_new");
    expect(mockFetch.mock.calls[1]?.[0]).toBe("https://openagents.com/api/v1/cloud-agents");

    // 3. Send prompt with image
    mockFetch.mockResolvedValueOnce(jsonResponse({ turnNumber: 1, startSeq: 2 }));
    const sent = await sendCloudAgentPrompt(cloudTarget, "ca_new", "Check failing CI", [
      { name: "shot.png", mimeType: "image/png", dataBase64: "iVBORw0KGgo=" },
    ]);
    expect(sent.ok).toBe(true);
    expect(sent.turnNumber).toBe(1);
    expect(mockFetch.mock.calls[2]?.[0]).toBe(
      "https://openagents.com/api/v1/cloud-agents/ca_new/prompt",
    );

    // 4. Fetch SSE transcript with afterSeq
    mockFetch.mockResolvedValueOnce(
      textResponse(
        [
          'data: {"type":"turn_start","turnNumber":1,"prompt":"Check failing CI","seq":2}',
          'data: {"type":"turn_event","turnNumber":1,"seq":3,"event":{"_tag":"Done","text":"All green."}}',
          'data: {"type":"turn_complete","turnNumber":1,"seq":4}',
        ].join("\n"),
      ),
    );
    const transcript = await fetchCloudAgentTranscript(cloudTarget, "ca_new", 1);
    expect(transcript.ok).toBe(true);
    expect(transcript.events.length).toBe(3);
    expect(transcript.events[2]?.type).toBe("turn_complete");
    expect(mockFetch.mock.calls[3]?.[0]).toBe(
      "https://openagents.com/api/v1/cloud-agents/ca_new/log?after=1",
    );
  });

  it("supports 1-tap Continue in Cloud when paired Mac returns 503/offline (strictly opt-in)", async () => {
    expect(isOfflineHostError(503)).toBe(true);
    expect(isOfflineHostError("Could not reach host")).toBe(true);
    expect(isOfflineHostError(400)).toBe(false);

    expect(canOfferContinueInCloud(null)).toBe(false);
    expect(canOfferContinueInCloud({ ...SAMPLE_SESSION, localOnlyMode: true })).toBe(false);
    expect(canOfferContinueInCloud(SAMPLE_SESSION)).toBe(true);

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          session: {
            id: "ca_handoff_1",
            title: "Fix mobile auth flow (Cloud)",
            status: "running",
            model: "psionic/zeratul",
            turns: 0,
            updatedAt: "2026-12-30T06:10:00.000Z",
            handedOffFromHostId: "srv_mac_01",
            handedOffFromSessionId: "sess_local_42",
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ turnNumber: 1, startSeq: 1 }));

    const result = await continueSessionInCloud(cloudTarget, SAMPLE_LOCAL_SESSION, {
      hostId: "srv_mac_01",
      hostName: "MacBook Pro",
      failureStatus: 503,
      recentMessages: [
        { role: "user", text: "Wire mobile SSO callback" },
        { role: "assistant", text: "Added buildSsoAuthorizeUrl and Keychain storage." },
      ],
      pendingPrompt: "Now finish the Vitest suite",
    });

    expect(result.ok).toBe(true);
    expect(result.session?.id).toBe("ca_handoff_1");
    expect(result.handoffPromptSent).toBe(true);

    const createCallBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body));
    expect(createCallBody.handoff.sourceHostId).toBe("srv_mac_01");
    expect(createCallBody.handoff.sourceSessionId).toBe("sess_local_42");
    expect(createCallBody.handoff.recentMessages).toHaveLength(2);
    expect(mockFetch.mock.calls[1]?.[0]).toBe(
      "https://openagents.com/api/v1/cloud-agents/ca_handoff_1/prompt",
    );

    // Refuses when unauthenticated
    const unauth = await continueSessionInCloud(
      { kind: "cloud_agent", accessToken: "" },
      SAMPLE_LOCAL_SESSION,
      { recentMessages: [] },
    );
    expect(unauth.ok).toBe(false);
  });

  it("enforces strict https://openagents.com/api/v1 origin routing and blocks direct vendor APIs", async () => {
    expect(resolveOpenAgentsOrigin()).toBe("https://openagents.com");
    expect(resolveOpenAgentsOrigin("https://staging.openagents.com/")).toBe(
      "https://staging.openagents.com",
    );
    expect(buildOpenAgentsApiUrl("/api/v1/cloud-agents")).toBe(
      "https://openagents.com/api/v1/cloud-agents",
    );

    const blockedOrigins = [
      "https://generativelanguage.googleapis.com",
      "https://us-central1-aiplatform.googleapis.com",
      "https://api.openai.com",
      "https://api.anthropic.com",
      "http://openagents.com",
      "https://evil.example.com",
    ];

    for (const badOrigin of blockedOrigins) {
      expect(() => resolveOpenAgentsOrigin(badOrigin)).toThrow(/Blocked non-OpenAgents/);
      expect(() => createCloudAgentTarget("oa_tok_1", badOrigin)).toThrow(/Blocked non-OpenAgents/);
      expect(() =>
        buildSsoAuthorizeUrl("google", "openagents://auth/callback", { apiOrigin: badOrigin }),
      ).toThrow(/Blocked non-OpenAgents/);
      await expect(
        listCloudAgentSessions({ kind: "cloud_agent", accessToken: "oa_tok_1", apiOrigin: badOrigin }),
      ).rejects.toThrow(/Blocked non-OpenAgents/);
    }

    expect(mockFetch).not.toHaveBeenCalled();
  });
});
