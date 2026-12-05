// @vitest-environment happy-dom
import { TestConfect as TestConfect_ } from "@confect/test"
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, expectTypeOf, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Result, Schema, Stream } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import * as browserSessionsConvex from "../../convex/browserSessions"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { BrowserSessionForbiddenError } from "../../confect/browserSessions.spec"
import { UnauthenticatedError } from "../../confect/middleware/RequireAccount.spec"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import {
  BrowserSessionsQuery,
  WipeBrowserSessionAck,
  WipeBrowserSessionCommand
} from "../client/queries/BrowserSessionQueries.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimesQuery } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import {
  BROWSER_MCP_TOOL_NAMES,
  BROWSER_MCP_WRITE_TOOLS,
  BrowserMcpToolkit,
  makeBrowserToolkitHandlers
} from "../mcp/BrowserControlPlane.ts"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { OPENAGENTS_NAMESPACES, OPENAGENTS_TOOL_PATHS } from "../mcp/ProgressiveGateway.ts"
import {
  applyEncryptedCookiesToCdpSession,
  createExternalAuthBrowserPolicy,
  exportCdpSessionCookies,
  guardExternalAuthBrowserAction,
  SandboxPreviewError,
  validateExternalAuthBrowserNavigation,
  type CdpCommandSender
} from "../sandbox/preview-manager.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import {
  BrowserSessionVault,
  BrowserSessionVaultError,
  buildBrowserSessionAad,
  decryptBrowserSessionSnapshot,
  encryptBrowserSessionSnapshot
} from "../server/BrowserSessionVault.ts"
import { buildManagedPolicyApi, loadManagedPolicyFromEnv } from "../server/ManagedPolicy.ts"
import {
  BROWSER_SESSION_ROUTE_SPECS,
  BrowserSessionRoutes
} from "../server/routes/browserSessionRoutes.ts"
import { isValidRouteAuthScope, REGISTERED_ROUTE_MODULES } from "../server/routes/routeAuth.ts"
import {
  classifyBrowserActionRisk,
  normalizeExternalBrowserOrigin,
  validateExternalBrowserUrl,
  type BrowserSessionRecord,
  type BrowserSessionStorageSnapshot
} from "@openagentsinc/shared/browser-policy.ts"
import { BrowserSessionStatusSchema } from "@openagentsinc/shared/browser-policy-schema.ts"
import { validatePreviewTargetUrl } from "@openagentsinc/shared/preview.ts"
import { makeManagedProviderAccount } from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { BrowserSignInCard } from "@openagentsinc/ui/ai"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectLayer = () => TestConfect_.layer(confectSchema, convexSchema, confectModules)

const aliceIdentity = {
  subject: "acct_alice_bv_01",
  issuer: "https://openagents.com",
  email: "alice-browser@openagents.com",
  sid: "sid_alice_bv_1",
  trust: "L2"
}

const bobIdentity = {
  subject: "acct_bob_bv_02",
  issuer: "https://openagents.com",
  email: "bob-browser@openagents.com",
  sid: "sid_bob_bv_2",
  trust: "L1"
}

const makeAuth = () =>
  Auth.make({
    mode: "required",
    sessionSecret: "browser-vault-test-session-secret-0123456789!",
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })

const makeAccountCtx = (
  accountId: string,
  scopes: ReadonlyArray<string>
): McpAccountContext => ({
  accountId,
  kind: "person",
  label: accountId,
  email: `${accountId}@openagents.com`,
  sessionId: `mcp_${accountId}`,
  scopes,
  origin: "https://openagents.com"
})

// ---- 1. Security Policy & Isolation Tests ----

describe("ADE-2 Security Policy: Loopback Isolation, SSRF Guards, AES-256-GCM AAD & Action Risk (#50)", () => {
  it("keeps loopback dev-server preview 100% loopback-locked while isolating external authenticated mode", () => {
    // Existing loopback preview MUST allow localhost/127.0.0.1 and reject external SaaS + metadata
    const localOk = validatePreviewTargetUrl("http://127.0.0.1:5173/app")
    expect(localOk.ok).toBe(true)

    const externalInLoopback = validatePreviewTargetUrl("https://notion.so/workspace")
    expect(externalInLoopback.ok).toBe(false)
    if (!externalInLoopback.ok) {
      expect(externalInLoopback.code).toBe("ssrf_blocked")
    }

    const metadataInLoopback = validatePreviewTargetUrl("http://169.254.169.254/latest/meta-data/")
    expect(metadataInLoopback.ok).toBe(false)

    // External authenticated mode strictly blocks loopback, RFC1918, ULA, metadata, non-HTTPS, creds, and ungranted origins
    const blockedUrls = [
      "https://127.0.0.1/admin",
      "http://127.0.0.1:5173/",
      "https://localhost/secret",
      "https://[::1]/internal",
      "https://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://10.0.0.1/internal",
      "https://172.16.0.5/private",
      "https://192.168.1.10/router",
      "https://[fc00::1]/ula",
      "https://[fd12:3456::1]/ula",
      "https://[::ffff:127.0.0.1]/mapped",
      "https://2130706433/numeric-loopback",
      "https://0x7f000001/hex-loopback",
      "file:///etc/passwd",
      "chrome://settings",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://notion.so/login",
      "https://user:secret@notion.so/private"
    ]

    for (const bad of blockedUrls) {
      const norm = normalizeExternalBrowserOrigin(bad)
      expect(norm.ok, `Expected "${bad}" to be rejected`).toBe(false)
      const val = validateExternalBrowserUrl(bad, ["https://notion.so"])
      expect(val.ok, `Expected validateExternalBrowserUrl("${bad}") to fail`).toBe(false)
    }

    // Explicitly granted public https:// origin succeeds; ungranted public origin fails!
    const grantedOk = validateExternalBrowserUrl("https://notion.so/docs/roadmap?tab=1", [
      "https://notion.so"
    ])
    expect(grantedOk.ok).toBe(true)
    if (grantedOk.ok) {
      expect(grantedOk.origin).toBe("https://notion.so")
    }

    const ungranted = validateExternalBrowserUrl("https://evil.example/phish", [
      "https://notion.so"
    ])
    expect(ungranted.ok).toBe(false)
    if (!ungranted.ok) {
      expect(ungranted.code).toBe("origin_not_granted")
    }
  })

  it("enforces ManagedPolicy allowExternalBrowserSessions & allowedBrowserOrigins", () => {
    const disabledPol = buildManagedPolicyApi("org-policy", {
      organization: "Acme Corp",
      allowExternalBrowserSessions: false
    })
    expect(disabledPol.isExternalBrowserSessionsAllowed()).toBe(false)
    expect(disabledPol.isExternalBrowserOriginAllowed("https://notion.so")).toBe(false)
    const blockedDisabled = validateExternalBrowserUrl(
      "https://notion.so/page",
      ["https://notion.so"],
      disabledPol.summary
    )
    expect(blockedDisabled.ok).toBe(false)
    if (!blockedDisabled.ok) expect(blockedDisabled.code).toBe("policy_blocked")

    const restrictedPol = buildManagedPolicyApi("org-policy", {
      organization: "Acme Corp",
      allowExternalBrowserSessions: true,
      allowedBrowserOrigins: ["https://notion.so", "*.linear.app"]
    })
    expect(restrictedPol.isExternalBrowserOriginAllowed("https://notion.so")).toBe(true)
    expect(restrictedPol.isExternalBrowserOriginAllowed("https://team.linear.app")).toBe(true)
    expect(restrictedPol.isExternalBrowserOriginAllowed("https://github.com")).toBe(false)
  })

  it.effect("loads browser ManagedPolicy settings from environment variables cleanly", () =>
    Effect.gen(function*() {
      const pol = yield* loadManagedPolicyFromEnv({
        OA_POLICY_ORGANIZATION: "Security Corp",
        OA_POLICY_ALLOW_EXTERNAL_BROWSER_SESSIONS: "true",
        OA_POLICY_ALLOWED_BROWSER_ORIGINS: "https://notion.so,https://linear.app"
      })
      expect(pol.summary.managed).toBe(true)
      expect(pol.summary.allowExternalBrowserSessions).toBe(true)
      expect(pol.summary.allowedBrowserOrigins).toEqual([
        "https://linear.app",
        "https://notion.so"
      ])
      expect(pol.isExternalBrowserOriginAllowed("https://notion.so")).toBe(true)
      expect(pol.isExternalBrowserOriginAllowed("https://evil.example")).toBe(false)
    })
  )

  it("enforces AES-256-GCM AAD binding to oa-browser-session:v1:${accountId}:${sessionId}:${origin} so cross-account/session/origin decrypt MUST fail", () => {
    const ring = BrowserSessionVault.makeKeyRingForTests("super-strong-browser-vault-key-999")
    const aad = {
      accountId: "acct_alice",
      sessionId: "bsess_notion_01",
      origin: "https://notion.so"
    }
    expect(buildBrowserSessionAad(aad).toString("utf8")).toBe(
      "oa-browser-session:v1:acct_alice:bsess_notion_01:https://notion.so"
    )

    const snapshot: BrowserSessionStorageSnapshot = {
      version: 1,
      origin: "https://notion.so",
      cookies: [
        {
          name: "token_v2",
          value: "secret_notion_cookie_value",
          domain: ".notion.so",
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "Lax"
        }
      ],
      localStorage: { theme: "dark" },
      capturedAtMs: 1_800_000_000_000
    }

    const encrypted = encryptBrowserSessionSnapshot(ring, aad, snapshot)
    expect(encrypted.ciphertextEnc).not.toContain("secret_notion_cookie_value")
    expect(encrypted.ciphertextEnc).not.toContain("token_v2")

    // Exact AAD succeeds
    const decrypted = decryptBrowserSessionSnapshot(ring, aad, encrypted.ciphertextEnc)
    expect(decrypted.cookies[0]?.value).toBe("secret_notion_cookie_value")

    // Cross-account decrypt MUST fail!
    expect(() =>
      decryptBrowserSessionSnapshot(
        ring,
        { ...aad, accountId: "acct_bob" },
        encrypted.ciphertextEnc
      )
    ).toThrow(BrowserSessionVaultError)

    // Cross-session decrypt MUST fail!
    expect(() =>
      decryptBrowserSessionSnapshot(
        ring,
        { ...aad, sessionId: "bsess_other" },
        encrypted.ciphertextEnc
      )
    ).toThrow(BrowserSessionVaultError)

    // Cross-origin decrypt MUST fail!
    expect(() =>
      decryptBrowserSessionSnapshot(
        ring,
        { ...aad, origin: "https://evil.example" },
        encrypted.ciphertextEnc
      )
    ).toThrow(BrowserSessionVaultError)

    // Tampered ciphertext MUST fail!
    const parts = encrypted.ciphertextEnc.split(":")
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA${parts[3]?.slice(4) ?? ""}`
    expect(() => decryptBrowserSessionSnapshot(ring, aad, tampered)).toThrow(
      BrowserSessionVaultError
    )
  })

  it("classifies read vs write browser actions strictly (fail-closed) and enforces isolated preview-manager external auth helpers", async () => {
    for (const readKind of ["navigate_granted", "scroll", "screenshot", "extract_dom"]) {
      const c = classifyBrowserActionRisk({
        kind: readKind,
        sessionOrigin: "https://notion.so",
        targetUrl: "https://notion.so/page"
      })
      expect(c.risk, `Expected ${readKind} to be read`).toBe("read")
      expect(c.requiresApproval).toBe(false)
    }

    for (const writeKind of [
      "click_submit",
      "type_sensitive",
      "fill_form",
      "form_submit",
      "submit",
      "http_mutation",
      "mutate",
      "send",
      "delete",
      "purchase",
      "download",
      "cross_origin_nav",
      "unknown_custom_verb"
    ]) {
      const c = classifyBrowserActionRisk({
        kind: writeKind,
        sessionOrigin: "https://notion.so"
      })
      expect(c.risk, `Expected ${writeKind} to be write`).toBe("write")
      expect(c.requiresApproval).toBe(true)
    }

    // Isolated external auth browser mode in preview-manager.ts
    expect(() =>
      createExternalAuthBrowserPolicy({
        accountId: "acct_alice",
        sessionId: "bsess_bad",
        origin: "http://127.0.0.1:5173"
      })
    ).toThrow(SandboxPreviewError)

    expect(() =>
      createExternalAuthBrowserPolicy({
        accountId: "acct_alice",
        sessionId: "bsess_meta",
        origin: "https://169.254.169.254"
      })
    ).toThrow(SandboxPreviewError)

    const policy = createExternalAuthBrowserPolicy({
      accountId: "acct_alice",
      sessionId: "bsess_notion_pm",
      origin: "https://notion.so"
    })
    expect(policy.mode).toBe("authenticated_external")
    expect(validateExternalAuthBrowserNavigation(policy, "https://notion.so/docs").ok).toBe(true)
    expect(validateExternalAuthBrowserNavigation(policy, "https://127.0.0.1/").ok).toBe(false)
    expect(validateExternalAuthBrowserNavigation(policy, "https://evil.example/").ok).toBe(false)

    // Write guard pauses without approval, allows with approval
    const blockedWrite = guardExternalAuthBrowserAction(policy, {
      kind: "click_submit",
      summary: "Publish Notion page"
    })
    expect(blockedWrite.status).toBe("approval_required")

    const approvedWrite = guardExternalAuthBrowserAction(
      policy,
      { kind: "click_submit", summary: "Publish Notion page" },
      { approved: true }
    )
    expect(approvedWrite.status).toBe("allowed")

    // CDP cookie apply & export strictly confine cookies to granted origins
    const cdpCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const fakeCdp: CdpCommandSender = {
      send: async <T = Record<string, unknown>>(
        method: string,
        params: Record<string, unknown> = {}
      ): Promise<T> => {
        cdpCalls.push({ method, params })
        if (method === "Network.getCookies") {
          return {
            cookies: [
              { name: "notion_sid", value: "abc", domain: ".notion.so", path: "/", secure: true, httpOnly: true },
              { name: "other_sid", value: "leak", domain: ".evil.example", path: "/", secure: true }
            ]
          } as T
        }
        return {} as T
      }
    }

    const applied = await applyEncryptedCookiesToCdpSession(fakeCdp, "cdp_1", policy, {
      version: 1,
      origin: "https://notion.so",
      cookies: [
        { name: "notion_sid", value: "abc", domain: ".notion.so", path: "/", secure: true, httpOnly: true },
        { name: "bad_cookie", value: "nope", domain: "127.0.0.1", path: "/" }
      ],
      capturedAtMs: Date.now()
    })
    expect(applied.appliedCookies).toBe(1)
    expect(applied.skippedCookies).toBe(1)
    const setCookiesCall = cdpCalls.find((c) => c.method === "Network.setCookies")
    expect(setCookiesCall).toBeDefined()
    expect((setCookiesCall?.params["cookies"] as Array<{ name: string }>).map((c) => c.name)).toEqual([
      "notion_sid"
    ])

    const exported = await exportCdpSessionCookies(fakeCdp, "cdp_1", policy)
    expect(exported.origin).toBe("https://notion.so")
    expect(exported.cookies.map((c) => c.name)).toEqual(["notion_sid"])
  })
})

// ---- 2. Confect `browserSessions` Account-Isolated CRUD Tests ----

describe("ADE-2 Confect browserSessions Table & Zero-Ciphertext Public Isolation (#50)", () => {
  it("exposes strictly non-secret public functions and server-internal encrypted functions", () => {
    expectTypeOf<keyof typeof refs.public.browserSessions>().toEqualTypeOf<
      "listByAccount" | "getById" | "touchLastUsed" | "revoke" | "wipeAll"
    >()
    expect(browserSessionsConvex.listByAccount.isPublic).toBe(true)
    expect(browserSessionsConvex.getById.isPublic).toBe(true)
    expect(browserSessionsConvex.touchLastUsed.isPublic).toBe(true)
    expect(browserSessionsConvex.revoke.isPublic).toBe(true)
    expect(browserSessionsConvex.wipeAll.isPublic).toBe(true)

    expect(browserSessionsConvex.listByAccountInternal.isInternal).toBe(true)
    expect(browserSessionsConvex.getByIdInternal.isInternal).toBe(true)
    expect(browserSessionsConvex.upsertEncrypted.isInternal).toBe(true)
    expect(browserSessionsConvex.touchLastUsedInternal.isInternal).toBe(true)
    expect(browserSessionsConvex.revokeInternal.isInternal).toBe(true)
    expect(browserSessionsConvex.wipeAllInternal.isInternal).toBe(true)
  })

  it.layer(makeConfectLayer(), { buildPerTest: true })(
    "enforces RequireAccount, cross-account isolation, zero ciphertext in public queries, and permanent wipe on revoke",
    (test) => {
      test.effect("rejects unauthenticated callers on public endpoints", () =>
        Effect.gen(function*() {
          const c = yield* TestConfect
          const res = yield* Effect.result(c.query(refs.public.browserSessions.listByAccount, {}))
          assert(Result.isFailure(res))
          expect(res.failure).toBeInstanceOf(UnauthenticatedError)
        })
      )

      test.effect("supports full CRUD, strips ciphertext from public reads, blocks cross-account writes, and wipes ciphertext on revoke", () =>
        Effect.gen(function*() {
          const c = yield* TestConfect

          // Server-internal encrypted save for Alice
          const saved = yield* c.mutation(refs.internal.browserSessions.upsertEncrypted, {
            accountId: aliceIdentity.subject,
            sessionId: "bsess_confect_notion",
            origin: "https://notion.so",
            label: "notion.so",
            status: "active",
            storageMode: "encrypted_vault",
            hostKind: "cloud_cdp",
            grantedOrigins: ["https://notion.so"],
            cookieCount: 3,
            ciphertextEnc: "v1:iv_enc:tag_enc:ct_secret_cookies_blob",
            keyVersion: "v1",
            lastUsedAtMs: 1_800_000_000_000,
            createdAtMs: 1_800_000_000_000,
            expiresAtMs: 1_800_600_000_000,
            nowMs: 1_800_000_000_000
          })
          expect(saved.sessionId).toBe("bsess_confect_notion")
          expect("ciphertextEnc" in saved).toBe(false)

          // Public query returns metadata ONLY — zero ciphertext!
          const aliceList = yield* c
            .withIdentity(aliceIdentity)
            .query(refs.public.browserSessions.listByAccount, {})
          expect(aliceList).toHaveLength(1)
          expect("ciphertextEnc" in aliceList[0]!).toBe(false)
          expect(JSON.stringify(aliceList)).not.toContain("ct_secret_cookies_blob")

          const aliceOne = yield* c
            .withIdentity(aliceIdentity)
            .query(refs.public.browserSessions.getById, { sessionId: "bsess_confect_notion" })
          expect(aliceOne?.origin).toBe("https://notion.so")
          expect(aliceOne && "ciphertextEnc" in aliceOne).toBe(false)

          // Server-internal query sees ciphertext for Alice, returns null for Bob
          const internalAlice = yield* c.query(refs.internal.browserSessions.getByIdInternal, {
            accountId: aliceIdentity.subject,
            sessionId: "bsess_confect_notion"
          })
          expect(internalAlice?.ciphertextEnc).toBe("v1:iv_enc:tag_enc:ct_secret_cookies_blob")

          const internalBob = yield* c.query(refs.internal.browserSessions.getByIdInternal, {
            accountId: bobIdentity.subject,
            sessionId: "bsess_confect_notion"
          })
          expect(internalBob).toBeNull()

          // Bob cannot see, touch, or revoke Alice's session
          const bobList = yield* c
            .withIdentity(bobIdentity)
            .query(refs.public.browserSessions.listByAccount, {})
          expect(bobList).toHaveLength(0)

          const bobRevoke = yield* Effect.result(
            c
              .withIdentity(bobIdentity)
              .mutation(refs.public.browserSessions.revoke, { sessionId: "bsess_confect_notion" })
          )
          assert(Result.isFailure(bobRevoke))
          expect(bobRevoke.failure).toBeInstanceOf(BrowserSessionForbiddenError)

          // Alice touches lastUsedAtMs
          const touched = yield* c
            .withIdentity(aliceIdentity)
            .mutation(refs.public.browserSessions.touchLastUsed, {
              sessionId: "bsess_confect_notion",
              nowMs: 1_800_000_555_000
            })
          expect(touched?.lastUsedAtMs).toBe(1_800_000_555_000)

          // Alice revokes -> ciphertextEnc & keyVersion permanently wiped!
          const rev = yield* c
            .withIdentity(aliceIdentity)
            .mutation(refs.public.browserSessions.revoke, {
              sessionId: "bsess_confect_notion",
              nowMs: 1_800_000_999_000
            })
          expect(rev.revoked).toBe(true)

          const afterRevokeRaw = yield* c.query(refs.internal.browserSessions.getByIdInternal, {
            accountId: aliceIdentity.subject,
            sessionId: "bsess_confect_notion"
          })
          expect(afterRevokeRaw?.status).toBe("revoked")
          expect(afterRevokeRaw?.cookieCount).toBe(0)
          expect(afterRevokeRaw?.ciphertextEnc).toBeUndefined()
          expect(afterRevokeRaw?.keyVersion).toBeUndefined()

          // wipeAll removes all Alice rows without touching Bob
          yield* c.mutation(refs.internal.browserSessions.upsertEncrypted, {
            accountId: bobIdentity.subject,
            sessionId: "bsess_bob_linear",
            origin: "https://linear.app",
            label: "linear.app",
            status: "active",
            storageMode: "encrypted_vault",
            hostKind: "cloud_cdp",
            grantedOrigins: ["https://linear.app"],
            cookieCount: 1,
            ciphertextEnc: "v1:iv_b:tag_b:ct_b",
            keyVersion: "v1",
            nowMs: 1_800_001_000_000
          })

          const wiped = yield* c
            .withIdentity(aliceIdentity)
            .mutation(refs.public.browserSessions.wipeAll, {})
          expect(wiped.wipedCount).toBe(1)

          const bobStillThere = yield* c
            .withIdentity(bobIdentity)
            .query(refs.public.browserSessions.listByAccount, {})
          expect(bobStillThere).toHaveLength(1)
        })
      )
    }
  )
})

// ---- 3. Full Vault + HTTP Routes + MCP Integration Tests ----

describe("ADE-2 Vault, Authenticated HTTP Routes & 5 MCP Tools (OutputSchemaValidator) (#50)", () => {
  it.effect(
    "completes full sign-in -> encrypted save -> restore -> read/write approval gate -> revoke lifecycle and enforces HTTP auth & zero password capture",
    () =>
      Effect.gen(function*() {
        expect(REGISTERED_ROUTE_MODULES).toContain("browserSessionRoutes")
        for (const spec of BROWSER_SESSION_ROUTE_SPECS) {
          expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
          expect(spec.authScope).toBe("authenticated")
        }

        const vault = BrowserSessionVault.makeMemory({
          keyRing: BrowserSessionVault.makeKeyRingForTests("integration-vault-secret-012345")
        })

        // 1. Start sign-in
        const started = yield* vault.startSignIn("acct_alice", {
          url: "https://notion.so/login"
        })
        expect(started.session.status).toBe("awaiting_signin")
        expect(started.session.origin).toBe("https://notion.so")
        expect(started.card.prompt).toContain("notion.so")

        // 2. Complete sign-in -> encrypted save (strips password-like localStorage & foreign-domain cookies!)
        const completed = yield* vault.completeSignIn("acct_alice", started.session.sessionId, {
          cookies: [
            {
              name: "token_v2",
              value: "super_secret_cookie_123",
              domain: ".notion.so",
              path: "/",
              secure: true,
              httpOnly: true
            },
            {
              name: "evil_cookie",
              value: "should_be_dropped",
              domain: ".evil.example",
              path: "/"
            }
          ],
          localStorage: {
            workspace_id: "ws_123",
            user_password: "must-never-be-stored"
          }
        })
        expect(completed.status).toBe("active")
        expect(completed.cookieCount).toBe(1)
        expect(JSON.stringify(completed)).not.toContain("super_secret_cookie_123")

        // 3. Restore snapshot for exact account + origin succeeds; wrong account/origin fails
        const restored = yield* vault.restoreSnapshotForOrigin(
          "acct_alice",
          completed.sessionId,
          "https://notion.so"
        )
        expect(restored.snapshot.cookies).toHaveLength(1)
        expect(restored.snapshot.cookies[0]?.value).toBe("super_secret_cookie_123")
        expect(restored.snapshot.localStorage).toEqual({ workspace_id: "ws_123" })

        const crossAcctRestore = yield* Effect.result(
          vault.restoreSnapshotForOrigin("acct_bob", completed.sessionId, "https://notion.so")
        )
        assert(Result.isFailure(crossAcctRestore))
        expect(crossAcctRestore.failure.code).toBe("not_found")

        const wrongOriginRestore = yield* Effect.result(
          vault.restoreSnapshotForOrigin("acct_alice", completed.sessionId, "https://evil.example")
        )
        assert(Result.isFailure(wrongOriginRestore))
        expect(wrongOriginRestore.failure.code).toBe("origin_not_granted")

        // 4. Evaluate actions: read succeeds immediately; write pauses for ApprovalCard
        const readRes = yield* vault.evaluateAction("acct_alice", completed.sessionId, {
          kind: "extract_dom",
          targetUrl: "https://notion.so/docs/q4"
        })
        expect(readRes.status).toBe("allowed")
        expect(readRes.executed).toBe(true)
        expect(readRes.risk).toBe("read")

        const writePaused = yield* vault.evaluateAction("acct_alice", completed.sessionId, {
          kind: "click_submit",
          summary: "Publish page to Notion workspace",
          selector: "button[type='submit']",
          screenshotDataUrl: "data:image/png;base64,iVBORw0KGgo="
        })
        expect(writePaused.status).toBe("approval_required")
        expect(writePaused.executed).toBe(false)
        assert(writePaused.status === "approval_required")
        expect(writePaused.approvalCard.origin).toBe("https://notion.so")
        expect(writePaused.approvalCard.summary).toBe("Publish page to Notion workspace")
        expect(writePaused.approvalCard.screenshotDataUrl).toBe("data:image/png;base64,iVBORw0KGgo=")

        // Bob cannot approve Alice's pending action
        const bobApprove = yield* Effect.result(
          vault.approvePendingAction("acct_bob", completed.sessionId, writePaused.approvalId)
        )
        assert(Result.isFailure(bobApprove))
        expect(bobApprove.failure.code).toBe("forbidden")

        // Forged token fails
        const forgedWrite = yield* Effect.result(
          vault.evaluateAction("acct_alice", completed.sessionId, {
            kind: "click_submit",
            approvalToken: "oa_bap1.fake.nonce.mac"
          })
        )
        assert(Result.isFailure(forgedWrite))
        expect(forgedWrite.failure.code).toBe("approval_invalid")

        // Alice approves -> write with valid token succeeds once, replay fails!
        const approved = yield* vault.approvePendingAction(
          "acct_alice",
          completed.sessionId,
          writePaused.approvalId
        )
        const writeExecuted = yield* vault.evaluateAction("acct_alice", completed.sessionId, {
          kind: "click_submit",
          summary: "Publish page to Notion workspace",
          approvalToken: approved.approvalToken
        })
        expect(writeExecuted.status).toBe("allowed")
        expect(writeExecuted.executed).toBe(true)
        expect(writeExecuted.approved).toBe(true)

        const replayWrite = yield* Effect.result(
          vault.evaluateAction("acct_alice", completed.sessionId, {
            kind: "click_submit",
            approvalToken: approved.approvalToken
          })
        )
        assert(Result.isFailure(replayWrite))
        expect(replayWrite.failure.code).toBe("approval_invalid")

        // 5. Revoke permanently wipes ciphertext -> restore & act fail
        const revoked = yield* vault.revokeSession("acct_alice", completed.sessionId)
        expect(revoked.revoked).toBe(true)

        const restoreAfterRevoke = yield* Effect.result(
          vault.restoreSnapshotForOrigin("acct_alice", completed.sessionId, "https://notion.so")
        )
        assert(Result.isFailure(restoreAfterRevoke))
        expect(restoreAfterRevoke.failure.code).toBe("session_revoked")

        // 6. HTTP routes check via HttpRouter.toWebHandler
        const auth = makeAuth()
        const httpLayer = Layer.mergeAll(BrowserSessionRoutes, HttpServer.layerServices).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Auth, auth),
              Layer.succeed(BrowserSessionVault, vault)
            )
          ),
          Layer.provide(HttpServer.layerServices)
        )
        const web = HttpRouter.toWebHandler(httpLayer)
        try {
          // Unauthenticated fails with 401
          const unauthRes = yield* Effect.promise(() =>
            web.handler(new Request("http://localhost/api/browser-sessions", { method: "GET" }))
          )
          expect(unauthRes.status).toBe(401)

          const aliceToken = signSessionToken(
            { accountId: "acct_http_alice", kind: "person", label: "Alice" },
            auth.sessionSecret
          )
          const headers = {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          }

          // Rejects raw password payload
          const badPwdRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/browser-sessions/signin", {
                method: "POST",
                headers,
                body: JSON.stringify({ url: "https://linear.app", password: "nope" })
              })
            )
          )
          expect(badPwdRes.status).toBe(400)

          // Rejects SSRF target
          const ssrfRes = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/browser-sessions/signin", {
                method: "POST",
                headers,
                body: JSON.stringify({ url: "https://169.254.169.254/latest/meta-data/" })
              })
            )
          )
          expect(ssrfRes.status).toBe(403)

          // Full HTTP sign-in -> complete -> act -> approve -> act -> DELETE wipe
          const startHttp = yield* Effect.promise(() =>
            web.handler(
              new Request("http://localhost/api/browser-sessions/signin", {
                method: "POST",
                headers,
                body: JSON.stringify({ url: "https://linear.app" })
              })
            )
          )
          expect(startHttp.status).toBe(201)
          const startJson = (yield* Effect.promise(() => startHttp.json())) as {
            session: BrowserSessionRecord
          }
          const sid = startJson.session.sessionId

          const completeHttp = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/browser-sessions/${encodeURIComponent(sid)}/complete`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  cookies: [
                    { name: "lin_sess", value: "tok_lin_999", domain: ".linear.app", path: "/", secure: true }
                  ]
                })
              })
            )
          )
          expect(completeHttp.status).toBe(200)
          const completeText = yield* Effect.promise(() => completeHttp.text())
          expect(completeText).not.toContain("tok_lin_999")

          const writeHttp = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/browser-sessions/${encodeURIComponent(sid)}/act`, {
                method: "POST",
                headers,
                body: JSON.stringify({ kind: "send", summary: "Post comment on Linear issue" })
              })
            )
          )
          expect(writeHttp.status).toBe(202)
          const writeJson = (yield* Effect.promise(() => writeHttp.json())) as {
            status: string
            approvalId: string
          }
          expect(writeJson.status).toBe("approval_required")

          const approveHttp = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/browser-sessions/${encodeURIComponent(sid)}/approve`, {
                method: "POST",
                headers,
                body: JSON.stringify({ approvalId: writeJson.approvalId })
              })
            )
          )
          expect(approveHttp.status).toBe(200)
          const approveJson = (yield* Effect.promise(() => approveHttp.json())) as {
            approvalToken: string
          }

          const writeRetryHttp = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/browser-sessions/${encodeURIComponent(sid)}/act`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  kind: "send",
                  summary: "Post comment on Linear issue",
                  approvalToken: approveJson.approvalToken
                })
              })
            )
          )
          expect(writeRetryHttp.status).toBe(200)

          const delHttp = yield* Effect.promise(() =>
            web.handler(
              new Request(`http://localhost/api/browser-sessions/${encodeURIComponent(sid)}`, {
                method: "DELETE",
                headers
              })
            )
          )
          expect(delHttp.status).toBe(200)
        } finally {
          yield* Effect.promise(() => web.dispose())
        }
      })
  )

  it.effect(
    "validates all 5 openagents.browser.* MCP tools against OutputSchemaValidator, OAuth scopes, and ProgressiveGateway paths",
    () =>
      Effect.gen(function*() {
        expect(OPENAGENTS_NAMESPACES).toContain("openagents.browser")
        for (const name of BROWSER_MCP_TOOL_NAMES) {
          expect(OPENAGENTS_TOOL_PATHS[name]).toBeDefined()
        }

        const auth = makeAuth()
        const vault = BrowserSessionVault.makeMemory({
          keyRing: BrowserSessionVault.makeKeyRingForTests("mcp-browser-vault-key-01234567")
        })
        const handlers = makeBrowserToolkitHandlers({ vault })

        // A. Full-scope MCP client validates ALL 5 tools + OutputSchemaValidator
        const fullMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_browser", ALL_MCP_SCOPES)
        })
        const fullReg = McpServer.toolkit(BrowserMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(fullMw.layer)
        )
        const fullClient = yield* McpTest.makeClient(fullReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-browser-test",
          version: "1.0.0"
        })

        const listedTools = yield* fullClient.listTools()
        const toolByName = new Map(listedTools.tools.map((t) => [t.name, t]))
        expect(toolByName.size).toBe(BROWSER_MCP_TOOL_NAMES.length)
        for (const name of BROWSER_MCP_TOOL_NAMES) {
          const t = toolByName.get(name)
          expect(t).toBeDefined()
          expect(t?.outputSchema).toBeDefined()
        }
        expect(toolByName.get("browser_sessions_list")?.annotations?.readOnlyHint).toBe(true)
        expect(toolByName.get("browser_revoke_session")?.annotations?.destructiveHint).toBe(true)

        const callAndValidate = (name: string, args: Record<string, unknown>) =>
          Effect.gen(function*() {
            const res = yield* fullClient.callTool({ name, arguments: args })
            expect(res.isError).not.toBe(true)
            const schema = toolByName.get(name)?.outputSchema
            const errors = validateOutputAgainstSchema(res.structuredContent, schema)
            expect(errors).toEqual([])
            return res.structuredContent as Record<string, unknown>
          })

        // 1. browser_open_signin
        const openOut = yield* callAndValidate("browser_open_signin", {
          url: "https://notion.so/workspace"
        })
        const sessionObj = openOut["session"] as { sessionId: string; status: string }
        expect(sessionObj.status).toBe("awaiting_signin")

        // Human completes sign-in via Take Control
        yield* vault.completeSignIn("acct_mcp_browser", sessionObj.sessionId, {
          cookies: [
            { name: "token_v2", value: "mcp_cookie_val", domain: ".notion.so", path: "/", secure: true }
          ]
        })

        // 2. browser_sessions_list
        const listOut = yield* callAndValidate("browser_sessions_list", {})
        expect(listOut["count"]).toBe(1)
        expect(JSON.stringify(listOut)).not.toContain("mcp_cookie_val")

        // 3. browser_navigate within granted origin succeeds
        const navOut = yield* callAndValidate("browser_navigate", {
          session_id: sessionObj.sessionId,
          url: "https://notion.so/roadmap"
        })
        expect(navOut["status"]).toBe("allowed")
        expect(navOut["executed"]).toBe(true)

        // SSRF navigate via MCP tool is strictly blocked
        const ssrfNav = yield* fullClient.callTool({
          name: "browser_navigate",
          arguments: { session_id: sessionObj.sessionId, url: "https://127.0.0.1/admin" }
        })
        expect(ssrfNav.isError).toBe(true)

        // 4. browser_act: read executes, write pauses for ApprovalCard, approved write executes
        const readActOut = yield* callAndValidate("browser_act", {
          session_id: sessionObj.sessionId,
          kind: "screenshot"
        })
        expect(readActOut["status"]).toBe("allowed")
        expect(readActOut["risk"]).toBe("read")

        const writeActPaused = yield* callAndValidate("browser_act", {
          session_id: sessionObj.sessionId,
          kind: "submit",
          summary: "Submit Notion comment"
        })
        expect(writeActPaused["status"]).toBe("approval_required")
        expect(writeActPaused["executed"]).toBe(false)
        const approvalId = String(writeActPaused["approvalId"])
        const issued = yield* vault.approvePendingAction(
          "acct_mcp_browser",
          sessionObj.sessionId,
          approvalId
        )

        const writeActApproved = yield* callAndValidate("browser_act", {
          session_id: sessionObj.sessionId,
          kind: "submit",
          summary: "Submit Notion comment",
          approval_token: issued.approvalToken
        })
        expect(writeActApproved["status"]).toBe("allowed")
        expect(writeActApproved["approved"]).toBe(true)

        // 5. browser_revoke_session
        const revokeOut = yield* callAndValidate("browser_revoke_session", {
          session_id: sessionObj.sessionId
        })
        expect(revokeOut["revoked"]).toBe(true)

        // B. Read-only OAuth client (`mcp:read` only) can list sessions but CANNOT call any write tool!
        const readOnlyMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_mcp_browser", ["mcp:read"])
        })
        const readOnlyReg = McpServer.toolkit(BrowserMcpToolkit).pipe(
          Layer.provide(handlers),
          Layer.provide(readOnlyMw.layer)
        )
        const readOnlyClient = yield* McpTest.makeClient(readOnlyReg, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-browser-readonly",
          version: "1.0.0"
        })

        const readOk = yield* readOnlyClient.callTool({
          name: "browser_sessions_list",
          arguments: {}
        })
        expect(readOk.isError).not.toBe(true)

        for (const writeName of BROWSER_MCP_WRITE_TOOLS) {
          const blocked = yield* Effect.result(
            readOnlyClient.callTool({
              name: writeName,
              arguments:
                writeName === "browser_open_signin"
                  ? { url: "https://notion.so" }
                  : writeName === "browser_revoke_session"
                    ? { session_id: sessionObj.sessionId }
                    : writeName === "browser_navigate"
                      ? { session_id: sessionObj.sessionId, url: "https://notion.so" }
                      : { session_id: sessionObj.sessionId, kind: "screenshot" }
            })
          )
          assert(Result.isFailure(blocked), `Expected ${writeName} to fail for mcp:read scope`)
        }
      })
  )
})

// ---- 4. @effect/ui HtmlPlay UI Tests (BrowserSignInCard & /settings/accounts) ----

describe("ADE-2 Minimal Monochrome UI: BrowserSignInCard & /settings/accounts Rows (#50)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "drives BrowserSignInCard Take control -> Done — Hand back to agent flow with ZERO password inputs",
    () =>
      Effect.gen(function*() {
        const emittedEvents: Array<string> = []

        const CardHarnessModel = Schema.Struct({
          status: BrowserSessionStatusSchema
        })
        const CardHarnessMessage = UiSchema.TaggedEnum({
          HandledTakeControl: { sessionId: Schema.String },
          HandledHandBack: { sessionId: Schema.String },
          HandledCancel: { sessionId: Schema.String }
        })

        const CardHarness = Html.component({
          name: "BrowserSignInCardHarness",
          model: CardHarnessModel,
          message: CardHarnessMessage
        }).make({
          init: () => ({ status: "awaiting_signin" as const }),
          update: {
            HandledTakeControl: ($, { sessionId }) => {
              emittedEvents.push(`take_control:${sessionId}`)
              return $.model
            },
            HandledHandBack: ($, { sessionId }) => {
              emittedEvents.push(`hand_back:${sessionId}`)
              return $.evolve({ status: "active" as const })
            },
            HandledCancel: ($, { sessionId }) => {
              emittedEvents.push(`cancel:${sessionId}`)
              return $.evolve({ status: "revoked" as const })
            }
          },
          view: (h, model) =>
            BrowserSignInCard(h, {
              key: "notion-signin",
              props: {
                sessionId: "bsess_ui_notion",
                origin: "https://notion.so",
                status: model.status,
                testId: "notion-signin-card"
              },
              onEmit: {
                RequestedTakeControl: ({ sessionId }) =>
                  CardHarnessMessage.HandledTakeControl({ sessionId }),
                RequestedHandBack: ({ sessionId }) =>
                  CardHarnessMessage.HandledHandBack({ sessionId }),
                RequestedCancel: ({ sessionId }) =>
                  CardHarnessMessage.HandledCancel({ sessionId })
              }
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(CardHarness, {})
          yield* TestClock.adjust("20 millis")

          // Inline prompt renders with ZERO <input> / password elements in TestHost tree
          yield* play.expect(Locator.testId("notion-signin-card")).toExist()
          yield* play
            .expect(Locator.testId("browser-signin-heading"))
            .toHaveText("Sign in to notion.so in a secure browser tab")
          yield* play.expect(Locator.tag("input")).toBeAbsent()

          // Click "Take control" -> switches to active human-control state with "Done — Hand back to agent"
          yield* play.click(Locator.testId("browser-signin-take-control-btn"))
          yield* TestClock.adjust("20 millis")
          expect(emittedEvents).toEqual(["take_control:bsess_ui_notion"])
          yield* play.expect(Locator.testId("browser-signin-handback-btn")).toExist()
          yield* play
            .expect(Locator.testId("browser-signin-handback-btn"))
            .toHaveText("Done — Hand back to agent")
          yield* play.expect(Locator.tag("input")).toBeAbsent()

          // Click "Done — Hand back to agent" -> completes sign-in & resolves to single-line summary
          yield* play.click(Locator.testId("browser-signin-handback-btn"))
          yield* TestClock.adjust("20 millis")
          expect(emittedEvents).toEqual([
            "take_control:bsess_ui_notion",
            "hand_back:bsess_ui_notion"
          ])
          yield* play
            .expect(Locator.testId("notion-signin-card"))
            .toHaveAttribute("data-browser-signin-status", "active")
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "renders whisper-quiet Authenticated Browser Sessions inside existing /settings/accounts with 1-click Wipe session and ZERO extra settings tabs",
    () =>
      Effect.gen(function*() {
        let sessions: Array<BrowserSessionRecord> = [
          {
            sessionId: "bsess_settings_notion",
            accountId: "acct_ui_ade2",
            origin: "https://notion.so",
            label: "notion.so",
            status: "active",
            storageMode: "encrypted_vault",
            hostKind: "cloud_cdp",
            lastUsedAtMs: 1_800_000_000_000,
            createdAtMs: 1_799_900_000_000,
            expiresAtMs: 1_800_600_000_000,
            cookieCount: 3,
            grantedOrigins: ["https://notion.so"]
          }
        ]
        const wipedIds: Array<string> = []

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/accounts" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Alice Dev",
              email: "alice@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "alice-dev",
              githubScopes: ["repo"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "acct_ui_ade2",
                paidMsat: 0,
                promoMicros: 10_000_000,
                promoNearestExpiryMs: null,
                updatedAtMs: 1_800_000_000_000
              }
            })
          ),
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({
              accounts: [makeManagedProviderAccount("acct_ui_ade2", 1_800_000_000_000)],
              checkedAtMs: 1_800_000_000_000
            })
          ),
          RuntimesQuery.toLayer(() =>
            Effect.succeed({
              runtimes: [],
              policy: {
                managed: false,
                allowedRuntimes: null,
                allowCustomLocalAcp: true
              },
              checkedAtMs: 1_800_000_000_000
            })
          ),
          BrowserSessionsQuery.toLayer(() =>
            Effect.succeed({
              sessions: [...sessions],
              policy: {
                managed: false,
                allowExternalBrowserSessions: true,
                allowedBrowserOrigins: null
              },
              checkedAtMs: 1_800_000_000_500
            })
          ),
          WipeBrowserSessionCommand.toLayer(({ sessionId }) => {
            wipedIds.push(sessionId)
            sessions = sessions.filter((s) => s.sessionId !== sessionId)
            return Effect.succeed(WipeBrowserSessionAck.Wiped({ sessionId }))
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Zero extra settings tabs! Strictly the exact same 7 sections.
          for (const section of [
            "general",
            "keybindings",
            "accounts",
            "notifications",
            "voice",
            "usage",
            "diagnostics"
          ]) {
            yield* play.expect(Locator.testId(`settings-nav-${section}`)).toExist()
          }
          yield* play.expect(Locator.testId("settings-nav-browser")).toBeAbsent()
          yield* play.expect(Locator.testId("settings-nav-browser-sessions")).toBeAbsent()

          // Zero password or text inputs anywhere inside ConnectedBrowserSessionsSection
          yield* play.expect(Locator.testId("connected-browser-sessions-section")).toExist()
          yield* play
            .expect(
              Locator.inside(
                Locator.testId("connected-browser-sessions-section"),
                Locator.tag("input")
              )
            )
            .toBeAbsent()

          // Renders single-line monochrome row with origin, status, cookies, and Wipe session
          yield* play.expect(Locator.testId("browser-session-row-bsess_settings_notion")).toExist()
          yield* play.expect(Locator.text("notion.so")).toExist()
          yield* play.expect(Locator.text("3 cookies")).toExist()

          // Click "Wipe session" -> calls DELETE command, removes row, shows notice & empty state
          yield* play.click(Locator.testId("browser-session-wipe-btn-bsess_settings_notion"))
          yield* TestClock.adjust("50 millis")

          expect(wipedIds).toEqual(["bsess_settings_notion"])
          yield* play.expect(Locator.testId("connected-browser-sessions-notice")).toExist()
          yield* play.expect(Locator.testId("connected-browser-sessions-empty")).toExist()
        }).pipe(Effect.provide(testLayer))
      })
  )
})
