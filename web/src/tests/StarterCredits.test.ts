import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  computeInferenceCostMicros,
  evaluateGitHubAccountAge,
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_EXPIRY_MS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_MS
} from "../shared/credits.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "test-starter-credits-secret-0123456789abcdef"

describe("$50 GitHub starter credits (30-day age gate, 1x per GitHub account, 3-day expiry)", () => {
  it("formats USD credits strictly in USD and computes expiry & 30-day GitHub age cleanly", () => {
    expect(formatUsdCredits(0)).toBe("$0.00")
    expect(formatUsdCredits(50_000_000)).toBe("$50.00")
    expect(formatUsdCredits(49_820_000)).toBe("$49.82")
    expect(formatUsdCredits(500)).toBe("<$0.01")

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

      // 2. Grants $50.00 expiring in exact 3 days for >= 30-day-old GitHub account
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
      expect(claimRes.status.nearestExpiryMs).toBe(now + STARTER_CREDIT_EXPIRY_MS)

      // 3. Same account claiming again is idempotent (still $50.00, never $100.00)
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
      expect(deductRes.balanceUsdMicros).toBe(48_750_000)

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

      // 4. Connect a 90-day-old GitHub account -> claim $50 succeeds!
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
        status: { balanceUsdMicros: number; starterClaimed: boolean }
      }
      expect(okBody.ok).toBe(true)
      expect(okBody.status.balanceUsdMicros).toBe(50_000_000)
      expect(okBody.status.starterClaimed).toBe(true)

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
      // 200k input * $2.50/M = $0.50 + 50k output * $10/M = $0.50 -> $1.00 deducted -> $49.00 left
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
      expect(afterStatus.balanceUsdMicros).toBe(49_000_000)
      expect(afterStatus.balanceFormatted).toBe("$49.00")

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
    } finally {
      await dispose()
    }
  })
})
