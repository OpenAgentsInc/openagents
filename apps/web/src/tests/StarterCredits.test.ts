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
    // 100k * $2.50/M = $0.25 (250k micros) + 10k * $10/M = $0.10 (100k micros) = 350_000 micros
    expect(cost).toBe(350_000)
  })

  it.effect("enforces 30-day GitHub age, 1x per GitHub ID across accounts, deduction, and 3-day expiry", () =>
    Effect.gen(function*() {
      const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const now = 1_800_000_000_000

      // 1. Rejects GitHub account < 30 days old (29 days old)
      const youngRes = yield* ledger.claimGitHubStarter({
        accountId: "wos_user_young",
        githubUserId: "99001",
        githubLogin: "brandnewdev",
        githubCreatedAtMs: now - 29 * 86_400_000,
        nowMs: now
      })
      expect(youngRes.ok).toBe(false)
      expect(youngRes.code).toBe("github_account_too_new")
      expect(youngRes.status.balanceUsdMicros).toBe(0)
      expect(youngRes.status.starterClaimed).toBe(false)

      // 2. Grants $100.00 expiring in exact 3 days for >= 30-day-old GitHub account
      const claimRes = yield* ledger.claimGitHubStarter({
        accountId: "wos_user_1",
        githubUserId: "42001",
        githubLogin: "veterandev",
        githubCreatedAtMs: now - 400 * 86_400_000,
        nowMs: now
      })
      expect(claimRes.ok).toBe(true)
      expect(claimRes.alreadyClaimedBySelf).toBe(false)
      expect(claimRes.status.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)
      expect(claimRes.status.starterClaimed).toBe(true)
      expect(claimRes.status.starterClaimsUsed).toBe(1)
      expect(claimRes.status.starterClaimsCap).toBe(STARTER_MAX_CLAIMS)
      expect(claimRes.status.starterCapReached).toBe(false)
      expect(claimRes.status.nearestExpiryMs).toBe(now + STARTER_CREDIT_EXPIRY_MS)

      // 3. Same account claiming again is idempotent (still $100.00, never $200.00)
      const dupSelf = yield* ledger.claimGitHubStarter({
        accountId: "wos_user_1",
        githubUserId: "42001",
        githubLogin: "veterandev",
        githubCreatedAtMs: now - 400 * 86_400_000,
        nowMs: now + 1000
      })
      expect(dupSelf.ok).toBe(true)
      expect(dupSelf.alreadyClaimedBySelf).toBe(true)
      expect(dupSelf.status.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)

      // 4. Different OpenAgents account with the SAME GitHub ID is rejected
      const dupOther = yield* ledger.claimGitHubStarter({
        accountId: "wos_user_2",
        githubUserId: "42001",
        githubLogin: "veterandev_renamed",
        githubCreatedAtMs: now - 400 * 86_400_000,
        nowMs: now + 2000
      })
      expect(dupOther.ok).toBe(false)
      expect(dupOther.code).toBe("github_already_claimed")
      expect(dupOther.status.balanceUsdMicros).toBe(0)

      // 5. Deducts usage accurately before expiry
      const deductRes = yield* ledger.deduct({
        accountId: "wos_user_1",
        amountMicros: 1_250_000, // $1.25
        reason: "inference:google/gemini-4-neon",
        nowMs: now + 60_000
      })
      expect(deductRes.ok).toBe(true)
      expect(deductRes.deductedMicros).toBe(1_250_000)
      expect(deductRes.balanceUsdMicros).toBe(98_750_000)

      // 6. Immediately expires to $0.00 at exact 3-day boundary
      const afterExpiry = yield* ledger.getAccountSummary(
        "wos_user_1",
        now + STARTER_CREDIT_EXPIRY_MS
      )
      expect(afterExpiry.balanceUsdMicros).toBe(0)
      expect(afterExpiry.starterClaimed).toBe(true)
      expect(afterExpiry.starterGrant?.expired).toBe(true)
    })
  )

  it("wires GET /api/credits/status, POST /api/credits/claim, 402 inference gate, and usage deduction end-to-end", async () => {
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
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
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

      // 1. Before claiming, inference returns 402 credits_claim_required
      const blockedInf = await handler(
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
      expect(blockedInf.status).toBe(402)
      const blockedBody = (await blockedInf.json()) as Record<string, unknown>
      expect(blockedBody["code"]).toBe("credits_claim_required")

      // 1b. Before claiming, POST /api/sessions/:id/turn with MANAGED_PROVIDER_ACCOUNT_ID also returns 402
      const blockedTurn = await handler(
        new Request("https://openagents.test/api/sessions/sess-credits-1/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser1}`,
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
      expect(blockedTurnBody["code"]).toBe("credits_claim_required")

      // 2. Claiming without GitHub connected returns 400 github_required
      const noGhRes = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenUser1}` }
        })
      )
      expect(noGhRes.status).toBe(400)
      expect(((await noGhRes.json()) as Record<string, unknown>)["code"]).toBe("github_required")

      // 3. Connect a 5-day-old GitHub account -> claim rejected with 403 github_account_too_new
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
      expect(youngClaim.status).toBe(403)
      expect(((await youngClaim.json()) as Record<string, unknown>)["code"]).toBe(
        "github_account_too_new"
      )

      // 4. Connect a 90-day-old GitHub account -> claim $100 succeeds!
      await Effect.runPromise(
        ghStore.save("wos_u1", {
          token: "gh_token_old",
          login: "olddev",
          name: "Old Dev",
          email: "old@openagents.test",
          scopes: ["read:user"]
        })
      )
      const okClaim = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenUser1}` }
        })
      )
      expect(okClaim.status).toBe(200)
      const okBody = (await okClaim.json()) as {
        ok: boolean
        status: {
          balanceUsdMicros: number
          starterClaimed: boolean
          starterClaimsUsed: number
          starterClaimsCap: number
          starterClaimsRemaining: number
          starterCapReached: boolean
        }
      }
      expect(okBody.ok).toBe(true)
      expect(okBody.status.balanceUsdMicros).toBe(100_000_000)
      expect(okBody.status.starterClaimed).toBe(true)
      expect(okBody.status.starterClaimsUsed).toBe(1)
      expect(okBody.status.starterClaimsCap).toBe(50)
      expect(okBody.status.starterClaimsRemaining).toBe(49)
      expect(okBody.status.starterCapReached).toBe(false)

      // 5. Same GitHub account connected to wos_u2 -> rejected with 409 github_already_claimed
      await Effect.runPromise(
        ghStore.save("wos_u2", {
          token: "gh_token_old",
          login: "olddev",
          name: "Old Dev",
          email: "old@openagents.test",
          scopes: ["read:user"]
        })
      )
      const dupClaim = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenUser2}` }
        })
      )
      expect(dupClaim.status).toBe(409)
      expect(((await dupClaim.json()) as Record<string, unknown>)["code"]).toBe(
        "github_already_claimed"
      )

      // 6. Now inference succeeds for wos_u1 AND deducts real USD micros ($1.00 = 1_000_000 micros)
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
      expect(afterStatus.balanceUsdMicros).toBe(99_000_000)
      expect(afterStatus.balanceFormatted).toBe("$99.00")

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

        // 100k * $2.50/M = 250_000 + 10k * $10/M = 100_000 => 350_000 micros deducted ($99.00 -> $98.65)
        const afterSandboxRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterSandbox = (await afterSandboxRes.json()) as { balanceUsdMicros: number }
        expect(afterSandbox.balanceUsdMicros).toBe(98_650_000)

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
        expect(afterReplay.balanceUsdMicros).toBe(98_650_000)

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
        expect(afterByo.balanceUsdMicros).toBe(98_650_000)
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
    // estInput = max(128, 100 + 20_000) = 20_100 => 20_100 * 2.5 + 10_000 * 10 = 50_250 + 100_000 = 150_250 micros
    expect(outOnlyCost).toBe(150_250)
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

        // 1. Claim $100 starter credits in Convex
        const claimed = yield* testConfect.mutation(
          refs.internal.accounts.claimGitHubStarterCreditsInternal,
          {
            accountId: aliceIdentity.subject,
            githubUserId: "55512345",
            githubLogin: "alice-dev",
            githubCreatedAtMs: now - 120 * 86_400_000,
            nowMs: now
          }
        )
        expect(claimed.ok).toBe(true)
        expect(claimed.status.balanceUsdMicros).toBe(100_000_000)
        expect(claimed.status.starterClaimsUsed).toBe(1)
        expect(claimed.status.starterClaimsCap).toBe(50)
        expect(claimed.status.starterCapReached).toBe(false)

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
        expect(afterDirect.balanceUsdMicros).toBe(99_000_000)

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
        expect(afterDupDirect.balanceUsdMicros).toBe(99_000_000)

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
        expect(afterLocal.balanceUsdMicros).toBe(99_000_000)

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
        expect(afterByo.balanceUsdMicros).toBe(99_000_000)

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
        // 100k * $2.50/M + 10k * $10/M = 350_000 micros ($99.00 -> $98.65)
        const afterSync = yield* testConfect.query(refs.internal.accounts.getCreditStatusInternal, {
          accountId: aliceIdentity.subject,
          nowMs: now + 5000
        })
        expect(afterSync.balanceUsdMicros).toBe(98_650_000)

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
        expect(afterReplaySync.balanceUsdMicros).toBe(98_650_000)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("redirects already-onboarded users past /claim straight to /chat/<uuid> while letting unclaimed users view /claim", async () => {
    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "dev_local"
    })
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    await Effect.runPromise(
      creditLedger.claimGitHubStarter({
        accountId: "wos_onboarded",
        githubUserId: "gh_onboarded_1",
        githubLogin: "onboarded_dev",
        githubCreatedAtMs: Date.now() - 400 * 24 * 60 * 60 * 1000
      })
    )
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
      expect(newRes.status).toBe(200)
      expect(await newRes.text()).toBe("claim-page")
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

        // Legacy grants are recognized as starter grants and count toward the cap (2 used).
        const beforeBumpFull = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: "acct_legacy_full", nowMs: now, maxClaims: 3 }
        )
        expect(beforeBumpFull.starterClaimed).toBe(true)
        expect(beforeBumpFull.balanceUsdMicros).toBe(50_000_000)
        expect(beforeBumpFull.starterClaimsUsed).toBe(2)
        expect(beforeBumpFull.starterClaimsCap).toBe(3)
        expect(beforeBumpFull.starterCapReached).toBe(false)

        // Legacy holder cannot double-claim.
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
        expect(legacyReclaim.ok).toBe(true)
        expect(legacyReclaim.alreadyClaimedBySelf).toBe(true)
        expect(legacyReclaim.status.balanceUsdMicros).toBe(50_000_000)

        // 2. Dry-run bump previews both upgrades without mutating balances.
        const dryRun = yield* testConfect.mutation(
          refs.internal.accounts.bumpStarterCreditsTo100Internal,
          { dryRun: true, nowMs: now + 100 }
        )
        expect(dryRun.dryRun).toBe(true)
        expect(dryRun.totalStarterGrants).toBe(2)
        expect(dryRun.upgradedCount).toBe(2)
        expect(dryRun.alreadyAtTargetCount).toBe(0)
        expect(dryRun.totalDeltaMicros).toBe(100_000_000)
        const afterDryFull = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: "acct_legacy_full", nowMs: now + 150 }
        )
        expect(afterDryFull.balanceUsdMicros).toBe(50_000_000)

        // 3. Real bump adds +$50 to both holders ($50 -> $100, $37.50 -> $87.50) and syncs accountBalances.
        const realBump = yield* testConfect.mutation(
          refs.internal.accounts.bumpStarterCreditsTo100Internal,
          { dryRun: false, nowMs: now + 200 }
        )
        expect(realBump.dryRun).toBe(false)
        expect(realBump.totalStarterGrants).toBe(2)
        expect(realBump.upgradedCount).toBe(2)
        expect(realBump.alreadyAtTargetCount).toBe(0)
        expect(realBump.totalDeltaMicros).toBe(100_000_000)

        const afterBumpFull = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: "acct_legacy_full", nowMs: now + 250 }
        )
        const afterBumpSpent = yield* testConfect.query(
          refs.internal.accounts.getCreditStatusInternal,
          { accountId: "acct_legacy_spent", nowMs: now + 250 }
        )
        expect(afterBumpFull.balanceUsdMicros).toBe(100_000_000)
        expect(afterBumpFull.starterGrant?.initialMicros).toBe(100_000_000)
        expect(afterBumpSpent.balanceUsdMicros).toBe(87_500_000)
        expect(afterBumpSpent.starterGrant?.initialMicros).toBe(100_000_000)

        // 4. Second run is strictly idempotent (zero changes).
        const secondBump = yield* testConfect.mutation(
          refs.internal.accounts.bumpStarterCreditsTo100Internal,
          { dryRun: false, nowMs: now + 300 }
        )
        expect(secondBump.upgradedCount).toBe(0)
        expect(secondBump.alreadyAtTargetCount).toBe(2)
        expect(secondBump.totalDeltaMicros).toBe(0)

        // 5. Tester #3 takes the last slot (maxClaims=3 -> succeeds with $100), Tester #4 hits starter_cap_reached!
        const third = yield* testConfect.mutation(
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
        expect(third.ok).toBe(true)
        expect(third.status.balanceUsdMicros).toBe(100_000_000)
        expect(third.status.starterClaimsUsed).toBe(3)
        expect(third.status.starterCapReached).toBe(true)

        const fourth = yield* testConfect.mutation(
          refs.internal.accounts.claimGitHubStarterCreditsInternal,
          {
            accountId: "acct_fourth",
            githubUserId: "1004",
            githubLogin: "tester-four",
            githubCreatedAtMs: oldCreatedAt,
            nowMs: now + 500,
            maxClaims: 3
          }
        )
        expect(fourth.ok).toBe(false)
        expect(fourth.code).toBe("starter_cap_reached")
        expect(fourth.status.balanceUsdMicros).toBe(0)
        expect(fourth.status.starterClaimsUsed).toBe(3)
        expect(fourth.status.starterCapReached).toBe(true)

        // Existing holder re-claiming even when cap is reached remains idempotently ok.
        const thirdReclaim = yield* testConfect.mutation(
          refs.internal.accounts.claimGitHubStarterCreditsInternal,
          {
            accountId: "acct_third",
            githubUserId: "1003",
            githubLogin: "tester-three",
            githubCreatedAtMs: oldCreatedAt,
            nowMs: now + 600,
            maxClaims: 3
          }
        )
        expect(thirdReclaim.ok).toBe(true)
        expect(thirdReclaim.alreadyClaimedBySelf).toBe(true)

        // 6. Default 50-tester cap in CreditLedgerService.makeMemory enforces exact cap at 50 (50th ok, 51st rejected).
        const memLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
        for (let i = 1; i <= STARTER_MAX_CLAIMS; i += 1) {
          const res = yield* memLedger.claimGitHubStarter({
            accountId: `beta_${i}`,
            githubUserId: String(90_000 + i),
            githubLogin: `beta_user_${i}`,
            githubCreatedAtMs: oldCreatedAt,
            nowMs: now + i
          })
          expect(res.ok).toBe(true)
          expect(res.status.balanceUsdMicros).toBe(100_000_000)
          expect(res.status.starterClaimsUsed).toBe(i)
        }
        const fiftyFirst = yield* memLedger.claimGitHubStarter({
          accountId: "beta_51",
          githubUserId: "90051",
          githubLogin: "beta_user_51",
          githubCreatedAtMs: oldCreatedAt,
          nowMs: now + 100
        })
        expect(fiftyFirst.ok).toBe(false)
        expect(fiftyFirst.code).toBe("starter_cap_reached")
        expect(fiftyFirst.status.starterClaimsUsed).toBe(50)
        expect(fiftyFirst.status.starterClaimsCap).toBe(50)
        expect(fiftyFirst.status.starterCapReached).toBe(true)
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
        const bal = yield* authed.query(refs.public.accounts.getBalance)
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
      expect(html).toContain("openagents://github/callback?connected=1&amp;claimed=1&amp;login=ios_beta_tester")

      // 4. Starter $100 credits were auto-claimed for the native account!
      const creditSummary = await Effect.runPromise(
        creditLedger.getAccountSummary("wos_ios_user")
      )
      expect(creditSummary.starterClaimed).toBe(true)
      expect(creditSummary.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)
    } finally {
      await dispose()
    }
  })
})
