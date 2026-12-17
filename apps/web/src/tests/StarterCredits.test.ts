import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { DatabaseWriter } from "../../confect/_generated/services"
import {
  computeCloudTurnCostMicros,
  computeInferenceCostMicros,
  evaluateGitHubAccountAge,
  formatCreditExpiryRemaining,
  formatUsdCredits,
  isManagedProviderAccountId,
  LEGACY_STARTER_GRANT_TYPE,
  STARTER_CREDIT_EXPIRY_MS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_MS,
  STARTER_MAX_CLAIMS
} from "@openagentsinc/shared/credits.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { Auth, signNativeAccessToken, signSessionToken } from "../server/Auth.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { ChatAuthGuard } from "../server/chatAuthGuard.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { WorkOSService, type WorkOSServiceApi } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "test-starter-credits-secret-0123456789abcdef"

describe("$100 GitHub starter credits (first 50 testers cap, 30-day age gate, 1x per GitHub account, 3-day expiry)", () => {
  it("formats USD credits strictly in USD and computes expiry & 30-day GitHub age cleanly", () => {
    expect(formatUsdCredits(0)).toBe("$0.00")
    expect(formatUsdCredits(100_000_000)).toBe("$100.00")
    expect(formatUsdCredits(50_000_000)).toBe("$50.00")
    expect(formatUsdCredits(49_820_000)).toBe("$49.82")
    expect(formatUsdCredits(500)).toBe("<$0.01")
    expect(STARTER_CREDIT_MICROS).toBe(100_000_000)
    expect(STARTER_MAX_CLAIMS).toBe(50)

    const now = 1_800_000_000_000
    expect(formatCreditExpiryRemaining(now + 3 * 86_400_000, now)).toBe("3d left")
    expect(formatCreditExpiryRemaining(now + 12 * 3_600_000, now)).toBe("12h left")
    expect(formatCreditExpiryRemaining(now - 1, now)).toBe("Expired")

    const tooNew = evaluateGitHubAccountAge(now - 29 * 86_400_000, now)
    expect(tooNew.eligible).toBe(false)
    expect(tooNew.ageDays).toBe(29)

    const exact30 = evaluateGitHubAccountAge(now - STARTER_GITHUB_MIN_AGE_MS, now)
    expect(exact30.eligible).toBe(true)
    expect(exact30.ageDays).toBe(30)

    const cost = computeInferenceCostMicros({
      model: "google/gemini-4-neon",
      inputTokens: 100_000,
      outputTokens: 10_000
    })
    // 100k * $1.35/M = 135k micros + 10k * $6.75/M = 67.5k micros = 202_500 micros
    expect(cost).toBe(202_500)
  })

  it.effect("disables free $100 starter claims while still deducting and expiring existing grants", () =>
    Effect.gen(function*() {
      const now = 1_800_000_000_000
      const ledger = CreditLedgerService.makeMemory({
        enforceBalance: true,
        initialGrants: [
          {
            grantId: "github_starter_100:42001",
            grantType: "github_starter_100",
            accountId: "wos_user_existing",
            githubUserId: "42001",
            githubLogin: "veterandev",
            initialMicros: STARTER_CREDIT_MICROS,
            remainingMicros: STARTER_CREDIT_MICROS,
            grantedAtMs: now,
            expiresAtMs: now + STARTER_CREDIT_EXPIRY_MS,
            updatedMs: now
          }
        ]
      })

      // 1. Free starter claim is disabled for every account (even eligible GitHub accounts)
      const disabledRes = yield* ledger.claimGitHubStarter({
        accountId: "wos_user_new",
        githubUserId: "99001",
        githubLogin: "veterannew",
        githubCreatedAtMs: now - 400 * 86_400_000,
        nowMs: now
      })
      expect(disabledRes.ok).toBe(false)
      expect(disabledRes.code).toBe("starter_credits_disabled")
      expect(disabledRes.status.balanceUsdMicros).toBe(0)
      expect(disabledRes.status.starterClaimed).toBe(false)
      expect(disabledRes.status.starterCapReached).toBe(true)

      // 2. Existing already-granted balance still deducts accurately before expiry
      const deductRes = yield* ledger.deduct({
        accountId: "wos_user_existing",
        amountMicros: 1_250_000, // $1.25
        reason: "inference:google/gemini-4-neon",
        nowMs: now + 60_000
      })
      expect(deductRes.ok).toBe(true)
      expect(deductRes.deductedMicros).toBe(1_250_000)
      expect(deductRes.balanceUsdMicros).toBe(98_750_000)

      // 3. Existing grant still expires cleanly at exact 3-day boundary
      const afterExpiry = yield* ledger.getAccountSummary(
        "wos_user_existing",
        now + STARTER_CREDIT_EXPIRY_MS
      )
      expect(afterExpiry.balanceUsdMicros).toBe(0)
      expect(afterExpiry.starterClaimed).toBe(true)
      expect(afterExpiry.starterGrant?.expired).toBe(true)
    })
  )

  it("wires GET /api/credits/status, disabled 410 POST /api/credits/claim, 402 inference gate, and usage deduction end-to-end", async () => {
    const now = Date.now()
    const profilesByToken: Record<
      string,
      { readonly id: number; readonly login: string; readonly name: string; readonly email: string; readonly created_at: string }
    > = {
      gh_token_old: {
        id: 777001,
        login: "olddev",
        name: "Old Dev",
        email: "old@openagents.test",
        created_at: new Date(now - 90 * 86_400_000).toISOString()
      },
      gh_token_new: {
        id: 777002,
        login: "newdev",
        name: "New Dev",
        email: "new@openagents.test",
        created_at: new Date(now - 5 * 86_400_000).toISOString()
      }
    }

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://api.github.com/user") {
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        const authHdr = hdrs["authorization"] ?? hdrs["Authorization"] ?? ""
        const tok = authHdr.replace(/^Bearer\s+/i, "").trim()
        const prof = profilesByToken[tok]
        if (!prof) return new Response("unauthorized", { status: 401 })
        return new Response(JSON.stringify(prof), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/chat/completions")) {
        return new Response(
          JSON.stringify({
            id: "chatcmpl-test",
            choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 200_000, completion_tokens: 50_000 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "gh_client_id",
      clientSecret: "gh_client_secret",
      encryptionKey: TEST_SECRET,
      fetchImpl: mockFetch
    })
    const creditLedger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "manual:wos_u1",
          grantType: "manual_grant",
          accountId: "wos_u1",
          githubUserId: "",
          githubLogin: "",
          initialMicros: STARTER_CREDIT_MICROS,
          remainingMicros: STARTER_CREDIT_MICROS,
          grantedAtMs: now - 10_000,
          expiresAtMs: now + 30 * 86_400_000,
          updatedMs: now - 10_000
        }
      ]
    })
    const baseLayer = Layer.mergeAll(
      Layer.succeed(Auth, authSvc),
      SessionEventStore.layerMemory,
      Layer.succeed(GitHubConnectionStore, ghStore),
      Layer.succeed(CreditLedgerService, creditLedger),
      WorkOSService.layerDisabled,
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "https://sandbox.test",
          token: "tok",
          fetchImpl: mockFetch
        })
      ),
      WorkspaceService.layerFromEnv
    )
    const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const routes = Layer.mergeAll(
      ApiRoutes,
      makeInferenceRoutes({
        env: {
          OA_INFERENCE_URL: "https://vertex.test/v1/chat/completions",
          OA_INFERENCE_TOKEN: "vertex-test-token"
        },
        fetchImpl: mockFetch
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(fullLayer))

    const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })
    try {
      const tokenUser1 = signNativeAccessToken(
        {
          accountId: "wos_u1",
          kind: "person",
          label: "User 1",
          workosUserId: "u1",
          email: "u1@openagents.test"
        },
        TEST_SECRET
      )
      const tokenUser2 = signNativeAccessToken(
        {
          accountId: "wos_u2",
          kind: "person",
          label: "User 2",
          workosUserId: "u2",
          email: "u2@openagents.test"
        },
        TEST_SECRET
      )
      const tokenYoung = signNativeAccessToken(
        {
          accountId: "wos_young",
          kind: "person",
          label: "Young User",
          workosUserId: "young",
          email: "young@openagents.test"
        },
        TEST_SECRET
      )

      // 1. Account with zero balance (wos_u2) returns 402 credits_exhausted_or_expired with no claimUrl
      const blockedInf = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser2}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hello" }]
          })
        })
      )
      expect(blockedInf.status).toBe(402)
      const blockedBody = (await blockedInf.json()) as Record<string, unknown>
      expect(blockedBody["code"]).toBe("credits_exhausted_or_expired")
      expect(blockedBody["claimUrl"]).toBeUndefined()

      // 1b. Zero-balance POST /api/sessions/:id/turn with MANAGED_PROVIDER_ACCOUNT_ID also returns 402
      const blockedTurn = await handler(
        new Request("https://openagents.test/api/sessions/sess-credits-1/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser2}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            task: "say hi",
            model: "google/gemini-4-neon",
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID
          })
        })
      )
      expect(blockedTurn.status).toBe(402)
      const blockedTurnBody = (await blockedTurn.json()) as Record<string, unknown>
      expect(blockedTurnBody["code"]).toBe("credits_exhausted_or_expired")
      expect(blockedTurnBody["claimUrl"]).toBeUndefined()

      // 2. POST /api/credits/claim returns 410 Gone for everyone (with or without GitHub connected)
      const noGhRes = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenUser2}` }
        })
      )
      expect(noGhRes.status).toBe(410)
      expect(((await noGhRes.json()) as Record<string, unknown>)["code"]).toBe(
        "starter_credits_disabled"
      )

      await Effect.runPromise(
        ghStore.save("wos_young", {
          token: "gh_token_new",
          login: "newdev",
          name: "New Dev",
          email: "new@openagents.test",
          scopes: ["read:user"]
        })
      )
      const youngClaim = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenYoung}` }
        })
      )
      expect(youngClaim.status).toBe(410)
      expect(((await youngClaim.json()) as Record<string, unknown>)["code"]).toBe(
        "starter_credits_disabled"
      )

      await Effect.runPromise(
        ghStore.save("wos_u2", {
          token: "gh_token_old",
          login: "olddev",
          name: "Old Dev",
          email: "old@openagents.test",
          scopes: ["read:user"]
        })
      )
      const disabledClaim = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenUser2}` }
        })
      )
      expect(disabledClaim.status).toBe(410)
      const disabledBody = (await disabledClaim.json()) as {
        ok: boolean
        code: string
        status: {
          balanceUsdMicros: number
          eligibleToClaim: boolean
          starterCapReached: boolean
          starterClaimsRemaining: number
        }
      }
      expect(disabledBody.ok).toBe(false)
      expect(disabledBody.code).toBe("starter_credits_disabled")
      expect(disabledBody.status.balanceUsdMicros).toBe(0)
      expect(disabledBody.status.eligibleToClaim).toBe(false)
      expect(disabledBody.status.starterCapReached).toBe(true)
      expect(disabledBody.status.starterClaimsRemaining).toBe(0)

      // 3. Account with funded balance (wos_u1) succeeds AND deducts real USD micros ($1.00 = 1_000_000 micros)
      // 200k input * $2.50/M = $0.50 + 50k output * $10/M = $0.50 -> $1.00 deducted -> $99.00 left
      const okInf = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser1}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hello" }]
          })
        })
      )
      expect(okInf.status).toBe(200)

      const afterStatusRes = await handler(
        new Request("https://openagents.test/api/credits/status", {
          method: "GET",
          headers: { authorization: `Bearer ${tokenUser1}` }
        })
      )
      expect(afterStatusRes.status).toBe(200)
      const afterStatus = (await afterStatusRes.json()) as {
        balanceUsdMicros: number
        balanceFormatted: string
      }
      expect(afterStatus.balanceUsdMicros).toBe(99_392_500)
      expect(afterStatus.balanceFormatted).toBe("$99.39")

      // 7. POST /api/auth/github/connect returns signed authorize URL for native apps
      const ghConnectRes = await handler(
        new Request("https://openagents.test/api/auth/github/connect", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser1}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            returnTo: "/claim?auto_claim=1",
            nativeRedirectUri: "openagents://github/callback"
          })
        })
      )
      expect(ghConnectRes.status).toBe(200)
      const ghConnectBody = (await ghConnectRes.json()) as { ok: boolean; authorizeUrl: string }
      expect(ghConnectBody.ok).toBe(true)
      expect(ghConnectBody.authorizeUrl).toContain("https://github.com/login/oauth/authorize")

      // 8. POST /api/internal/sandbox/events deducts exact USD micros on completed turn (once, idempotent on replay)
      const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      process.env["OA_SANDBOX_BRIDGE_TOKEN"] = "sandbox-credits-test-token"
      try {
        const sandboxEventsPayload = {
          accountId: "wos_u1",
          conversation: "sess-sandbox-1",
          turn: "turn-sandbox-1",
          operation: "op-sandbox-complete-1",
          model: "google/gemini-4-neon",
          providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
          events: [
            {
              kind: "usage",
              usage: {
                input: 100_000,
                output: 10_000,
                cacheRead: 0,
                cacheWrite: 0,
                reasoning: 0
              }
            },
            {
              kind: "completed",
              text: "Done implementing the feature.",
              stopReason: "finished"
            }
          ]
        }
        const ingestRes = await handler(
          new Request("https://openagents.test/api/internal/sandbox/events", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "sandbox-credits-test-token"
            },
            body: JSON.stringify(sandboxEventsPayload)
          })
        )
        expect(ingestRes.status).toBe(200)

        // 100k * $1.35/M = 135_000 + 10k * $6.75/M = 67_500 => 202_500 micros deducted (99_392_500 -> 99_190_000)
        const afterSandboxRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterSandbox = (await afterSandboxRes.json()) as { balanceUsdMicros: number }
        expect(afterSandbox.balanceUsdMicros).toBe(99_190_000)

        // Replaying exact same operation must NOT double-deduct
        const replayRes = await handler(
          new Request("https://openagents.test/api/internal/sandbox/events", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "sandbox-credits-test-token"
            },
            body: JSON.stringify(sandboxEventsPayload)
          })
        )
        expect(replayRes.status).toBe(200)
        const afterReplayRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterReplay = (await afterReplayRes.json()) as { balanceUsdMicros: number }
        expect(afterReplay.balanceUsdMicros).toBe(99_190_000)

        // BYO provider sandbox turn must deduct $0
        const byoRes = await handler(
          new Request("https://openagents.test/api/internal/sandbox/events", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "sandbox-credits-test-token"
            },
            body: JSON.stringify({
              ...sandboxEventsPayload,
              turn: "turn-sandbox-byo-1",
              operation: "op-sandbox-byo-1",
              providerAccountId: "pa_claude_byo"
            })
          })
        )
        expect(byoRes.status).toBe(200)
        const afterByoRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterByo = (await afterByoRes.json()) as { balanceUsdMicros: number }
        expect(afterByo.balanceUsdMicros).toBe(99_190_000)
      } finally {
        if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      }
    } finally {
      await dispose()
    }
  })
})

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

describe("Convex atomic cloud sandbox credit deduction (events:appendEvent & snapshots:applySyncInternal)", () => {
  it("recognizes managed provider IDs and computes turn costs accurately", () => {
    expect(isManagedProviderAccountId(undefined)).toBe(true)
    expect(isManagedProviderAccountId("")).toBe(true)
    expect(isManagedProviderAccountId(MANAGED_PROVIDER_ACCOUNT_ID)).toBe(true)
    expect(isManagedProviderAccountId("managed_credits")).toBe(true)
    expect(isManagedProviderAccountId("pa_claude_personal")).toBe(false)

    // Output-only stats (input: 0) conservatively estimates input context
    const outOnlyCost = computeCloudTurnCostMicros({
      model: "google/gemini-4-neon",
      usageEvents: [{ input: 0, output: 10_000 }],
      userPromptChars: 400
    })
    // estInput = max(128, 100 + 20_000) = 20_100 => 20_100 * 1.35 + 10_000 * 6.75 = 27_135 + 67_500 = 94_635 micros
    expect(outOnlyCost).toBe(94_635)
  })

  it.effect(
    "deducts credits atomically in Convex on events:appendEvent and snapshots:applySyncInternal without double-charging",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = 1_800_000_000_000
        const aliceIdentity = {
          subject: "wos_convex_alice",
          issuer: "https://openagents.com",
          email: "alice@openagents.test",
          sid: "sid_alice_credits",
          trust: "L2"
        }

        // 1. Seed $100 manual credits in Convex (free starter claims are disabled)
        const granted = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId: aliceIdentity.subject,
            grantId: "manual:alice-dev",
            grantType: "manual_grant",
            amountMicros: 100_000_000,
            expiresAtMs: now + 30 * 86_400_000,
            reason: "test_seed",
            nowMs: now
          }
        )
        expect(granted.ok).toBe(true)
        expect(granted.status.balanceUsdMicros).toBe(100_000_000)
        expect(granted.status.starterCapReached).toBe(true)

        // 2. Create a managed cloud conversation and run direct oa-sandbox-bridge events:appendEvent flow
        const asAlice = testConfect.withIdentity(aliceIdentity)
        yield* asAlice.mutation(refs.public.conversations.ensure, {
          externalId: "conv_sandbox_managed",
          title: "Managed Cloud Chat",
          sourceDevice: "web",
          workspace: "/workspace"
        })

        // Append usage event (200k input + 50k output on gemini-4-neon = $1.00 = 1_000_000 micros)
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_sandbox_managed",
          turnId: "turn_direct_1",
          kind: "usage",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          usage: {
            input: 200_000,
            output: 50_000,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0
          },
          createdMs: now + 1000
        })

        // Balance not deducted yet until terminal event
        const beforeEnd = yield* testConfect.query(refs.internal.accounts.getCreditStatusInternal, {
          accountId: aliceIdentity.subject,
          nowMs: now + 1500
        })
        expect(beforeEnd.balanceUsdMicros).toBe(100_000_000)

        // Append completed event -> atomically deducts $1.00 (1_000_000 micros)
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_sandbox_managed",
          turnId: "turn_direct_1",
          kind: "completed",
          text: "Finished the cloud sandbox task.",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          stopReason: "finished",
          createdMs: now + 2000
        })

        const afterDirect = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          {
            accountId: aliceIdentity.subject,
            nowMs: now + 2500
          }
        )
        expect(afterDirect.balanceUsdMicros).toBe(99_392_500)

        // Duplicate completed event for the SAME turnId must NOT double-deduct
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_sandbox_managed",
          turnId: "turn_direct_1",
          kind: "completed",
          text: "Finished the cloud sandbox task.",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          stopReason: "finished",
          createdMs: now + 2600
        })
        const afterDupDirect = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: aliceIdentity.subject, nowMs: now + 2700 }
        )
        expect(afterDupDirect.balanceUsdMicros).toBe(99_392_500)

        // 3. Local compute turn via events:appendEvent must NOT deduct in Convex (Desktop meters via /api/v1/inference)
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_sandbox_managed",
          turnId: "turn_local_1",
          kind: "usage",
          compute: "local",
          model: "google/gemini-4-neon",
          usage: { input: 200_000, output: 50_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
          createdMs: now + 3000
        })
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_sandbox_managed",
          turnId: "turn_local_1",
          kind: "completed",
          text: "Local turn completed.",
          compute: "local",
          model: "google/gemini-4-neon",
          createdMs: now + 3100
        })
        const afterLocal = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          {
            accountId: aliceIdentity.subject,
            nowMs: now + 3200
          }
        )
        expect(afterLocal.balanceUsdMicros).toBe(99_392_500)

        // 4. BYO provider conversation must NOT deduct managed credits
        yield* asAlice.mutation(refs.public.conversations.ensure, {
          externalId: "conv_byo_claude",
          title: "BYO Claude Chat",
          sourceDevice: "web",
          workspace: "/workspace",
          providerAccountId: "pa_anthropic_personal"
        })
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_byo_claude",
          turnId: "turn_byo_1",
          kind: "usage",
          compute: "sandbox",
          model: "claude-opus-5-5",
          usage: { input: 200_000, output: 50_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
          createdMs: now + 4000
        })
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_byo_claude",
          turnId: "turn_byo_1",
          kind: "completed",
          text: "BYO response.",
          compute: "sandbox",
          model: "claude-opus-5-5",
          createdMs: now + 4100
        })
        const afterByo = yield* testConfect.query(refs.internal.accounts.getCreditStatusInternal, {
          accountId: aliceIdentity.subject,
          nowMs: now + 4200
        })
        expect(afterByo.balanceUsdMicros).toBe(99_392_500)

        // 5. Fallback snapshots:applySyncInternal path deducts once and is idempotent on replay
        const syncRes = yield* testConfect.mutation(refs.internal.snapshots.applySyncInternal, {
          accountId: aliceIdentity.subject,
          operation: "op_sync_credits_1",
          conversation: "conv_sandbox_managed",
          turn: "turn_sync_2",
          compute: "sandbox",
          costMsat: 0,
          model: "google/gemini-4-neon",
          events: [
            {
              kind: "usage",
              usage: {
                input: 100_000,
                output: 10_000,
                cacheRead: 0,
                cacheWrite: 0,
                reasoning: 0
              }
            },
            {
              kind: "completed",
              text: "Synced turn finished.",
              stopReason: "finished"
            }
          ]
        })
        expect(syncRes.ok).toBe(true)
        // 100k * $1.35/M + 10k * $6.75/M = 202_500 micros (99_392_500 -> 99_190_000)
        const afterSync = yield* testConfect.query(refs.internal.accounts.getCreditStatusInternal, {
          accountId: aliceIdentity.subject,
          nowMs: now + 5000
        })
        expect(afterSync.balanceUsdMicros).toBe(99_190_000)

        // Replaying exact same operation does NOT double-deduct
        const replaySync = yield* testConfect.mutation(refs.internal.snapshots.applySyncInternal, {
          accountId: aliceIdentity.subject,
          operation: "op_sync_credits_1",
          conversation: "conv_sandbox_managed",
          turn: "turn_sync_2",
          compute: "sandbox",
          costMsat: 0,
          model: "google/gemini-4-neon",
          events: [
            {
              kind: "usage",
              usage: {
                input: 100_000,
                output: 10_000,
                cacheRead: 0,
                cacheWrite: 0,
                reasoning: 0
              }
            },
            {
              kind: "completed",
              text: "Synced turn finished.",
              stopReason: "finished"
            }
          ]
        })
        expect(replaySync.ok).toBe(true)
        expect(replaySync.reply?.replayed).toBe(true)
        const afterReplaySync = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: aliceIdentity.subject, nowMs: now + 5100 }
        )
        expect(afterReplaySync.balanceUsdMicros).toBe(99_190_000)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("unconditionally redirects all signed-in users past /claim straight to /chat/<uuid>", async () => {
    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "dev_local"
    })
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    const claimDummyRoute = HttpRouter.add(
      "GET",
      "/claim",
      Effect.succeed(HttpServerResponse.text("claim-page", { status: 200 }))
    )
    const routes = Layer.mergeAll(
      ChatAuthGuard,
      claimDummyRoute,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Auth, authSvc),
          Layer.succeed(CreditLedgerService, creditLedger),
          SessionEventStore.layerMemory
        )
      )
    )
    const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })
    try {
      const onboardedCookie = `oa_session=${signSessionToken(
        {
          accountId: "wos_onboarded",
          kind: "person",
          label: "Onboarded",
          workosUserId: "onboarded",
          email: "onboarded@openagents.test"
        },
        TEST_SECRET
      )}`
      const newCookie = `oa_session=${signSessionToken(
        {
          accountId: "wos_new",
          kind: "person",
          label: "New User",
          workosUserId: "new",
          email: "new@openagents.test"
        },
        TEST_SECRET
      )}`

      const onboardedRes = await handler(
        new Request("https://openagents.test/claim", {
          method: "GET",
          headers: { cookie: onboardedCookie }
        })
      )
      expect(onboardedRes.status).toBe(302)
      expect(onboardedRes.headers.get("location")).toMatch(/^\/chat\/[0-9a-f-]{36}$/i)

      const newRes = await handler(
        new Request("https://openagents.test/claim", {
          method: "GET",
          headers: { cookie: newCookie }
        })
      )
      expect(newRes.status).toBe(302)
      expect(newRes.headers.get("location")).toMatch(/^\/chat\/[0-9a-f-]{36}$/i)

      const autoClaimRes = await handler(
        new Request("https://openagents.test/claim?auto_claim=1", {
          method: "GET",
          headers: { cookie: newCookie }
        })
      )
      expect(autoClaimRes.status).toBe(302)
      expect(autoClaimRes.headers.get("location")).toMatch(/^\/chat\/[0-9a-f-]{36}$/i)
    } finally {
      await dispose()
    }
  })

  it("requests GitHub user:email scope and resolves primary verified private email from /user/emails", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://api.github.com/user") {
        return new Response(
          JSON.stringify({
            id: 424242,
            login: "private_email_dev",
            name: "Private Email Dev",
            email: null,
            created_at: "2020-01-01T00:00:00Z"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://api.github.com/user/emails") {
        return new Response(
          JSON.stringify([
            { email: "secondary@example.com", primary: false, verified: true },
            { email: "founder@openagents.com", primary: true, verified: true }
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }
    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "gh_client",
      clientSecret: "gh_secret",
      encryptionKey: TEST_SECRET,
      fetchImpl: mockFetch
    })
    const authUrl = await Effect.runPromise(
      ghStore.buildAuthorizeUrl({
        state: "st_123"
      })
    )
    expect(new URL(authUrl).searchParams.get("scope")).toContain("user:email")
    const profile = await Effect.runPromise(
      ghStore.fetchProfile({ accessToken: "gho_test" })
    )
    expect(profile.email).toBe("founder@openagents.com")
    expect(profile.login).toBe("private_email_dev")
  })

  it.effect(
    "enforces the 50-tester cap in Convex (and memory), counts legacy $50 grants, and idempotently bumps existing $50 holders to $100",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = 1_800_000_000_000
        const oldCreatedAt = now - 200 * 86_400_000

        // 1. Seed 2 legacy $50 (`github_starter_50`) grants directly in Convex:
        //    - acct_legacy_full: untouched $50.00 (50_000_000)
        //    - acct_legacy_spent: spent $12.50 -> $37.50 remaining (37_500_000)
        yield* testConfect.run(
          Effect.gen(function*() {
            const writer = yield* DatabaseWriter
            yield* writer
              .table("creditGrants")
              .insert({
                grantId: `${LEGACY_STARTER_GRANT_TYPE}:1001`,
                grantType: LEGACY_STARTER_GRANT_TYPE,
                accountId: "acct_legacy_full",
                githubUserId: "1001",
                githubLogin: "legacy-full",
                initialMicros: 50_000_000,
                remainingMicros: 50_000_000,
                grantedAtMs: now - 3_600_000,
                expiresAtMs: now - 3_600_000 + STARTER_CREDIT_EXPIRY_MS,
                updatedMs: now - 3_600_000
              })
              .pipe(Effect.orDie)
            yield* writer
              .table("accountBalances")
              .insert({
                accountId: "acct_legacy_full",
                paidMsat: 0,
                promoMicros: 50_000_000,
                promoNearestExpiryMs: now - 3_600_000 + STARTER_CREDIT_EXPIRY_MS,
                updatedMs: now - 3_600_000
              })
              .pipe(Effect.orDie)
            yield* writer
              .table("creditGrants")
              .insert({
                grantId: `${LEGACY_STARTER_GRANT_TYPE}:1002`,
                grantType: LEGACY_STARTER_GRANT_TYPE,
                accountId: "acct_legacy_spent",
                githubUserId: "1002",
                githubLogin: "legacy-spent",
                initialMicros: 50_000_000,
                remainingMicros: 37_500_000,
                grantedAtMs: now - 7_200_000,
                expiresAtMs: now - 7_200_000 + STARTER_CREDIT_EXPIRY_MS,
                updatedMs: now - 1_800_000
              })
              .pipe(Effect.orDie)
            yield* writer
              .table("accountBalances")
              .insert({
                accountId: "acct_legacy_spent",
                paidMsat: 0,
                promoMicros: 37_500_000,
                promoNearestExpiryMs: now - 7_200_000 + STARTER_CREDIT_EXPIRY_MS,
                updatedMs: now - 1_800_000
              })
              .pipe(Effect.orDie)
          })
        )

        // Legacy grants remain readable while the starter program is closed (starterCapReached = true).
        const beforeBumpFull = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: "acct_legacy_full", nowMs: now, maxClaims: 3 }
        )
        expect(beforeBumpFull.starterClaimed).toBe(true)
        expect(beforeBumpFull.balanceUsdMicros).toBe(50_000_000)
        expect(beforeBumpFull.starterClaimsUsed).toBe(2)
        expect(beforeBumpFull.starterClaimsCap).toBe(3)
        expect(beforeBumpFull.starterCapReached).toBe(true)

        // 2. claimGitHubStarterCreditsInternal is disabled for both existing and new accounts.
        const legacyReclaim = yield* testConfect.mutation(
          refs.internal.accounts.claimGitHubStarterCreditsInternal,
          {
            accountId: "acct_legacy_full",
            githubUserId: "1001",
            githubLogin: "legacy-full",
            githubCreatedAtMs: oldCreatedAt,
            nowMs: now,
            maxClaims: 3
          }
        )
        expect(legacyReclaim.ok).toBe(false)
        expect(legacyReclaim.code).toBe("starter_credits_disabled")
        expect(legacyReclaim.status.balanceUsdMicros).toBe(50_000_000)

        const newAttempt = yield* testConfect.mutation(
          refs.internal.accounts.claimGitHubStarterCreditsInternal,
          {
            accountId: "acct_third",
            githubUserId: "1003",
            githubLogin: "tester-three",
            githubCreatedAtMs: oldCreatedAt,
            nowMs: now + 400,
            maxClaims: 3
          }
        )
        expect(newAttempt.ok).toBe(false)
        expect(newAttempt.code).toBe("starter_credits_disabled")
        expect(newAttempt.status.balanceUsdMicros).toBe(0)
        expect(newAttempt.status.starterCapReached).toBe(true)

        // 3. bumpStarterCreditsTo100Internal is a no-op and never adds free credits.
        const realBump = yield* testConfect.mutation(
          refs.internal.accounts.bumpStarterCreditsTo100Internal,
          { dryRun: false, nowMs: now + 200 }
        )
        expect(realBump.upgradedCount).toBe(0)
        expect(realBump.totalDeltaMicros).toBe(0)

        const afterBumpFull = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: "acct_legacy_full", nowMs: now + 250 }
        )
        expect(afterBumpFull.balanceUsdMicros).toBe(50_000_000)

        // 4. CreditLedgerService.makeMemory also refuses all new starter credit claims.
        const memLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const memAttempt = yield* memLedger.claimGitHubStarter({
          accountId: "beta_1",
          githubUserId: "90001",
          githubLogin: "beta_user_1",
          githubCreatedAtMs: oldCreatedAt,
          nowMs: now + 1
        })
        expect(memAttempt.ok).toBe(false)
        expect(memAttempt.code).toBe("starter_credits_disabled")
        expect(memAttempt.status.balanceUsdMicros).toBe(0)
        expect(memAttempt.status.starterCapReached).toBe(true)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it.effect(
    "grants custom expiring credits idempotently via grantCreditsInternal without consuming starter cap",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = 1_800_000_000_000
        const thirtyDaysMs = 30 * 86_400_000
        const expiresAtMs = now + thirtyDaysMs
        const accountId = "npub_a7b8d9fcd5d2173a"

        // Seed an expired legacy signup_trial_2 grant on the account (mirrors production state).
        yield* testConfect.run(
          Effect.gen(function*() {
            const writer = yield* DatabaseWriter
            yield* writer
              .table("creditGrants")
              .insert({
                grantId: `signup_trial_2:${accountId}`,
                grantType: "signup_trial_2",
                accountId,
                githubUserId: "",
                githubLogin: "",
                initialMicros: 2_000_000,
                remainingMicros: 1_755_789,
                grantedAtMs: now - 3_600_000,
                expiresAtMs: 0,
                updatedMs: now - 1_800_000
              })
              .pipe(Effect.orDie)
          })
        )

        const before = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId, nowMs: now }
        )
        expect(before.balanceUsdMicros).toBe(0)

        // Reject invalid/non-expiring and reserved starter grantType.
        const badExpiry = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId,
            grantId: "manual_grant:bad_expiry",
            amountMicros: 150_000_000,
            expiresAtMs: now,
            nowMs: now
          }
        )
        expect(badExpiry.ok).toBe(false)
        expect(badExpiry.code).toBe("invalid_grant")

        const badType = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId,
            grantId: "manual_grant:bad_type",
            grantType: "github_starter_100",
            amountMicros: 150_000_000,
            expiresAtMs,
            nowMs: now
          }
        )
        expect(badType.ok).toBe(false)
        expect(badType.code).toBe("reserved_grant_type")

        // Grant $150 expiring in 30 days.
        const granted = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId,
            grantId: "manual_grant:offgrid:150usd",
            amountMicros: 150_000_000,
            expiresAtMs,
            reason: "manual_grant_sn_offgrid",
            nowMs: now
          }
        )
        expect(granted.ok).toBe(true)
        expect(granted.alreadyGranted).toBe(false)
        expect(granted.amountMicros).toBe(150_000_000)
        expect(granted.expiresAtMs).toBe(expiresAtMs)
        expect(granted.status.balanceUsdMicros).toBe(150_000_000)
        expect(granted.status.nearestExpiryMs).toBe(expiresAtMs)
        expect(granted.status.starterClaimed).toBe(false)
        expect(granted.status.starterClaimsUsed).toBe(0)

        // Idempotent retry does not double-grant.
        const retry = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId,
            grantId: "manual_grant:offgrid:150usd",
            amountMicros: 150_000_000,
            expiresAtMs,
            nowMs: now + 100
          }
        )
        expect(retry.ok).toBe(true)
        expect(retry.alreadyGranted).toBe(true)
        expect(retry.status.balanceUsdMicros).toBe(150_000_000)

        // Conflicting account for same grantId is rejected.
        const conflict = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId: "acct_other",
            grantId: "manual_grant:offgrid:150usd",
            amountMicros: 150_000_000,
            expiresAtMs,
            nowMs: now + 200
          }
        )
        expect(conflict.ok).toBe(false)
        expect(conflict.code).toBe("grant_id_conflict")

        // Ledger entry recorded and deduction works cleanly.
        const deduct = yield* testConfect.mutation(
          refs.internal.accounts.deductCreditsInternal,
          {
            accountId,
            amountMicros: 1_250_000,
            reason: "sandbox_turn:test",
            nowMs: now + 500
          }
        )
        expect(deduct.ok).toBe(true)
        expect(deduct.deductedMicros).toBe(1_250_000)
        expect(deduct.balanceUsdMicros).toBe(148_750_000)
        expect(deduct.nearestExpiryMs).toBe(expiresAtMs)

        const ledger = yield* testConfect.query(
          refs.internal.accounts.listCreditLedgerInternal,
          { accountId, limit: 10 }
        )
        const grantEntry = ledger.entries.find(
          (e) => e.entryId === "grant:manual_grant:offgrid:150usd"
        )
        expect(grantEntry?.kind).toBe("grant")
        expect(grantEntry?.amountMicros).toBe(150_000_000)
        expect(grantEntry?.balanceAfterMicros).toBe(150_000_000)
        expect(grantEntry?.reason).toBe("manual_grant_sn_offgrid")

        // Expires cleanly at 30 days.
        const afterExpiry = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId, nowMs: expiresAtMs }
        )
        expect(afterExpiry.balanceUsdMicros).toBe(0)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it.effect(
    "getBalance recomputes live active balance from creditGrants when an earlier grant expired",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = Date.now()
        const accountId = "acct_multigrant_live"
        const expiredMs = now - 60_000
        const futureMs = now + 30 * 86_400_000

        // Seed stale accountBalances pointing at Grant 1's expired timestamp + both grants in creditGrants.
        yield* testConfect.run(
          Effect.gen(function*() {
            const writer = yield* DatabaseWriter
            yield* writer
              .table("accountBalances")
              .insert({
                accountId,
                paidMsat: 0,
                promoMicros: 102_000_000,
                promoNearestExpiryMs: expiredMs,
                updatedMs: now - 120_000
              })
              .pipe(Effect.orDie)
            yield* writer
              .table("creditGrants")
              .insert({
                grantId: `expired_grant:${accountId}`,
                grantType: "github_starter_100",
                accountId,
                githubUserId: "777",
                githubLogin: "multigrant",
                initialMicros: 100_000_000,
                remainingMicros: 2_000_000,
                grantedAtMs: now - 3 * 86_400_000,
                expiresAtMs: expiredMs,
                updatedMs: now - 120_000
              })
              .pipe(Effect.orDie)
            yield* writer
              .table("creditGrants")
              .insert({
                grantId: `active_grant:${accountId}`,
                grantType: "manual_grant",
                accountId,
                githubUserId: "",
                githubLogin: "",
                initialMicros: 100_000_000,
                remainingMicros: 100_000_000,
                grantedAtMs: now - 3_600_000,
                expiresAtMs: futureMs,
                updatedMs: now - 3_600_000
              })
              .pipe(Effect.orDie)
          })
        )

        const authed = testConfect.withIdentity({
          subject: accountId,
          issuer: "https://openagents.com",
          email: "multigrant@openagents.com",
          sid: "sid_multigrant",
          trust: "L2",
          orgId: "org_openagents"
        })
        const bal = yield* authed.query(refs.public.accounts.getBalance, {})
        expect(bal?.promoMicros).toBe(100_000_000)
        expect(bal?.promoNearestExpiryMs).toBe(futureMs)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("routes native POST /api/auth/github/connect through WorkOS Pipes PKCE when WorkOS is enabled (never direct github.com csrf_check_failed)", async () => {
    const now = Date.now()
    let pipesConnected = false
    const authCalls: Array<{
      readonly userId: string
      readonly returnTo: string
      readonly codeChallenge?: string | undefined
      readonly codeChallengeMethod?: "S256" | undefined
    }> = []
    const finishCalls: Array<{
      readonly connectCode: string
      readonly codeVerifier: string
      readonly state?: string | undefined
      readonly userId?: string | undefined
    }> = []

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://api.github.com/user") {
        return new Response(
          JSON.stringify({
            id: 888901,
            login: "ios_beta_tester",
            name: "iOS Beta Tester",
            email: "ios@openagents.test",
            created_at: new Date(now - 365 * 86_400_000).toISOString()
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    // Both WorkOS AND ghStore.oauthConfigured are enabled — identical to production Vercel!
    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "Ov23lirHI1DWTzZ1zT1u",
      clientSecret: "gh_client_secret",
      encryptionKey: TEST_SECRET,
      fetchImpl: mockFetch
    })
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    const workosStub: WorkOSServiceApi = {
      enabled: true,
      clientId: "client_test_prod",
      actionSecretConfigured: false,
      webhookSecretConfigured: false,
      getAuthKitUrl: () => Effect.succeed("https://auth.workos.test/authorize"),
      authenticateWithCode: () => Effect.die("unused"),
      startMagicAuth: () => Effect.die("unused"),
      verifyMagicAuth: () => Effect.die("unused"),
      handleAction: () => Effect.die("unused"),
      verifyWebhook: () => Effect.die("unused"),
      getGitHubAuthorizeUrl: (opts) => {
        authCalls.push({
          userId: opts.userId,
          returnTo: opts.returnTo,
          codeChallenge: opts.codeChallenge,
          codeChallengeMethod: opts.codeChallengeMethod
        })
        return Effect.succeed("https://api.workos.com/data-integrations/github/authorize-redirect?token=wos_pipes_tok")
      },
      finishGitHubConnection: (opts) => {
        finishCalls.push(opts)
        pipesConnected = true
        return Effect.void
      },
      getGitHubStatus: () =>
        Effect.succeed({
          connected: pipesConnected,
          needsReauth: false,
          scopes: pipesConnected ? ["read:user", "user:email"] : [],
          missingScopes: [],
          login: pipesConnected ? "ios_beta_tester" : null,
          accountIdentifier: pipesConnected ? "ios_beta_tester" : null
        }),
      getGitHubCredentials: () =>
        Effect.succeed(
          pipesConnected
            ? {
                token: Redacted.make("gho_pipes_live_token"),
                login: "ios_beta_tester",
                name: "iOS Beta Tester",
                email: "ios@openagents.test",
                scopes: ["read:user", "user:email"],
                missingScopes: []
              }
            : null
        ),
      disconnectGitHub: () => {
        pipesConnected = false
        return Effect.void
      },
      saveGitHubConnection: () => Effect.void
    }

    const baseLayer = Layer.mergeAll(
      Layer.succeed(Auth, authSvc),
      SessionEventStore.layerMemory,
      Layer.succeed(GitHubConnectionStore, ghStore),
      Layer.succeed(CreditLedgerService, creditLedger),
      Layer.succeed(WorkOSService, workosStub),
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "https://sandbox.test",
          token: "tok",
          fetchImpl: mockFetch
        })
      ),
      WorkspaceService.layerFromEnv
    )
    const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const routes = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(Layer.provide(fullLayer))
    const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })
    try {
      const nativeBearer = signNativeAccessToken(
        {
          accountId: "wos_ios_user",
          kind: "person",
          label: "iOS User",
          workosUserId: "user_01IOS_TESTER",
          email: "ios@openagents.test"
        },
        TEST_SECRET
      )

      // 1. Native app calls POST /api/auth/github/connect with Bearer token.
      // Must return first-party /api/auth/github/native-start?token=... (NEVER direct github.com/login/oauth/authorize).
      const connectRes = await handler(
        new Request("https://openagents.com/api/auth/github/connect", {
          method: "POST",
          headers: {
            host: "openagents.com",
            "x-forwarded-proto": "https",
            authorization: `Bearer ${nativeBearer}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            returnTo: "/claim?auto_claim=1",
            nativeRedirectUri: "openagents://github/callback"
          })
        })
      )
      expect(connectRes.status).toBe(200)
      const connectJson = (await connectRes.json()) as {
        readonly ok: boolean
        readonly authorizeUrl: string
      }
      expect(connectJson.ok).toBe(true)
      expect(connectJson.authorizeUrl).toMatch(
        /^https:\/\/openagents\.com\/api\/auth\/github\/native-start\?token=/
      )
      expect(connectJson.authorizeUrl).not.toContain("github.com/login/oauth/authorize")

      // 2. iOS Safari opens authorizeUrl (NO oa_session cookie!).
      // Must start WorkOS Pipes PKCE with HTTPS callback (NEVER openagents://) and set oa_gh_pkce cookie.
      const startRes = await handler(
        new Request(connectJson.authorizeUrl, {
          method: "GET",
          headers: {
            host: "openagents.com",
            "x-forwarded-proto": "https"
          }
        })
      )
      expect(startRes.status).toBe(302)
      expect(startRes.headers.get("location")).toBe(
        "https://api.workos.com/data-integrations/github/authorize-redirect?token=wos_pipes_tok"
      )
      expect(authCalls).toHaveLength(1)
      expect(authCalls[0]?.userId).toBe("user_01IOS_TESTER")
      expect(authCalls[0]?.returnTo).toBe("https://openagents.com/api/auth/workos/callback")
      expect(authCalls[0]?.codeChallengeMethod).toBe("S256")
      expect((authCalls[0]?.codeChallenge ?? "").length).toBeGreaterThan(20)

      const setCookie = startRes.headers.get("set-cookie") ?? ""
      const pkceMatch = setCookie.match(/oa_gh_pkce=([^;]+)/)
      expect(pkceMatch).not.toBeNull()
      const pkceCookieHeader = `oa_gh_pkce=${pkceMatch![1]}`

      // 3. WorkOS Pipes redirects Safari back to /api/auth/workos/callback?connect_code=...&state=...
      // Still NO oa_session cookie in Safari — only oa_gh_pkce!
      const callbackRes = await handler(
        new Request(
          "https://openagents.com/api/auth/workos/callback?connect_code=cc_ios_123&state=wos_st_456",
          {
            method: "GET",
            headers: {
              host: "openagents.com",
              "x-forwarded-proto": "https",
              cookie: pkceCookieHeader
            }
          }
        )
      )
      expect(callbackRes.status).toBe(200)
      const html = await callbackRes.text()
      expect(finishCalls).toHaveLength(1)
      expect(finishCalls[0]?.connectCode).toBe("cc_ios_123")
      expect(finishCalls[0]?.state).toBe("wos_st_456")
      expect(finishCalls[0]?.userId).toBe("user_01IOS_TESTER")
      expect(finishCalls[0]?.codeVerifier.length).toBeGreaterThan(20)
      expect(html).toContain("openagents://github/callback?connected=1&amp;login=ios_beta_tester")
      expect(html).not.toContain("claimed=1")

      // 4. Starter $100 credits are disabled and NOT auto-claimed for the native account!
      const creditSummary = await Effect.runPromise(
        creditLedger.getAccountSummary("wos_ios_user")
      )
      expect(creditSummary.starterClaimed).toBe(false)
      expect(creditSummary.balanceUsdMicros).toBe(0)
    } finally {
      await dispose()
    }
  })
})
