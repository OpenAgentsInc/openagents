import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import {
  computeInferenceCostMicros,
  HELIUM_DAILY_NETWORK_CAP_DOLLARS,
  HELIUM_DAILY_NETWORK_CAP_MICROS,
  HELIUM_FREE_MODEL_ID,
  utcDayStartMs
} from "@openagentsinc/shared/credits.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { extractUsageFromJsonBody } from "../server/lib/inferenceUpstreamVertexAndUsage.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"

const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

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

describe("Free logged-in Gemini Helium + $1,000/day network-wide cap", () => {
  it("exports default $1,000/day Helium network cap", () => {
    expect(HELIUM_FREE_MODEL_ID).toBe("google/gemini-helium")
    expect(HELIUM_DAILY_NETWORK_CAP_DOLLARS).toBe(1000)
    expect(HELIUM_DAILY_NETWORK_CAP_MICROS).toBe(1_000_000_000)
  })

  it("admits logged-in $0 users on google/gemini-helium for free, enforces network-wide daily cap, requires credits on all other models, and falls back to paid credits for funded users", async () => {
    const prevCap = process.env["OA_HELIUM_DAILY_NETWORK_CAP_USD"]
    const prevUrl = process.env["OA_INFERENCE_URL"]
    const prevToken = process.env["OA_VERTEX_ACCESS_TOKEN"]
    process.env["OA_HELIUM_DAILY_NETWORK_CAP_USD"] = "1"
    process.env["OA_INFERENCE_URL"] = "https://vertex.test/v1/chat/completions"
    process.env["OA_VERTEX_ACCESS_TOKEN"] = "test-vertex-token"

    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId: "wos_funded",
        grantId: "seed_funded_5",
        amountMicros: 5_000_000,
        expiresAtMs: Date.now() + 86_400_000
      })
    )

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: "chatcmpl-helium-test",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "google/gemini-helium",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "HELIUM_FREE_OK" },
              finish_reason: "stop"
            }
          ],
          // 1,000,000 input ($1.35) + 400,000 output ($2.70) = $4.05 (> $1.00 cap after 1 turn!)
          usage: {
            prompt_tokens: 1_000_000,
            completion_tokens: 400_000,
            total_tokens: 1_400_000
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const routes = Layer.mergeAll(
      makeInferenceRoutes({
        env: {
          OA_INFERENCE_URL: "https://vertex.test/v1/chat/completions",
          OA_INFERENCE_TOKEN: "test-vertex-token",
          OA_HELIUM_DAILY_NETWORK_CAP_USD: "1"
        },
        fetchImpl: mockFetch
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(Auth, authSvc), Layer.succeed(CreditLedgerService, ledger))))
    const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })

    try {
      const tokenFree1 = signNativeAccessToken(
        { accountId: "wos_free_1", kind: "person", label: "Free 1", email: "free1@openagents.test" },
        TEST_SECRET
      )
      const tokenFree2 = signNativeAccessToken(
        { accountId: "wos_free_2", kind: "person", label: "Free 2", email: "free2@openagents.test" },
        TEST_SECRET
      )
      const tokenFunded = signNativeAccessToken(
        { accountId: "wos_funded", kind: "person", label: "Funded", email: "funded@openagents.test" },
        TEST_SECRET
      )

      // 1. Non-Helium models (Neon, Inkling, etc.) strictly require credits (402) for a $0 user
      for (const paidModel of ["google/gemini-4-neon", "openagents/inkling-2-mini-64k"]) {
        const blocked = await handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${tokenFree1}`,
              "content-type": "application/json"
            },
            body: JSON.stringify({
              model: paidModel,
              messages: [{ role: "user", content: "hi" }]
            })
          })
        )
        expect(blocked.status).toBe(402)
      }

      // 2. Logged-in $0 user gets FREE google/gemini-helium turn (HTTP 200, $0 deducted)
      const freeTurn = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFree1}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-helium",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(freeTurn.status).toBe(200)
      const freeSummary = await Effect.runPromise(ledger.getAccountSummary("wos_free_1"))
      expect(freeSummary.balanceUsdMicros).toBe(0)

      // Daily network Helium spend is now > $1.00 ($1.17 recorded from tokens)
      const dailySnap = await Effect.runPromise(
        ledger.getModelDailyNetworkSpend!(HELIUM_FREE_MODEL_ID)
      )
      expect(dailySnap.requests).toBe(1)
      expect(dailySnap.spendUsdMicros).toBeGreaterThan(1_000_000)

      // 3. Another $0 user hits 429 helium_daily_cap_reached once the network-wide cap is hit
      const capBlocked = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFree2}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-helium",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(capBlocked.status).toBe(429)
      const capBody = (await capBlocked.json()) as { code: string }
      expect(capBody.code).toBe("helium_daily_cap_reached")

      // 4. Funded user still succeeds after cap by falling back to their paid USD credits
      const fundedTurn = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFunded}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-helium",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(fundedTurn.status).toBe(200)
      const fundedAfter = await Effect.runPromise(ledger.getAccountSummary("wos_funded"))
      expect(fundedAfter.balanceUsdMicros).toBeLessThan(5_000_000)
    } finally {
      await dispose()
      if (prevCap === undefined) delete process.env["OA_HELIUM_DAILY_NETWORK_CAP_USD"]
      else process.env["OA_HELIUM_DAILY_NETWORK_CAP_USD"] = prevCap
      if (prevUrl === undefined) delete process.env["OA_INFERENCE_URL"]
      else process.env["OA_INFERENCE_URL"] = prevUrl
      if (prevToken === undefined) delete process.env["OA_VERTEX_ACCESS_TOKEN"]
      else process.env["OA_VERTEX_ACCESS_TOKEN"] = prevToken
    }
  })

  it.effect("Convex getModelDailyNetworkSpendInternal tracks free Helium token spend per UTC day", () =>
    Effect.gen(function*() {
      const testConfect = yield* TestConfect
      const day1 = Date.UTC(2026, 11, 18, 12, 0, 0)
      const day2 = Date.UTC(2026, 11, 19, 1, 0, 0)

      yield* testConfect.mutation(refs.internal.accounts.deductCreditsInternal, {
        accountId: "wos_free_convex",
        amountMicros: 0,
        reason: "inference:google/gemini-helium",
        model: "google/gemini-helium",
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cachedTokens: 0,
        reasoningTokens: 0,
        nowMs: day1
      })

      const spendDay1 = yield* testConfect.query(
        refs.internal.accounts.getModelDailyNetworkSpendInternal,
        { model: "google/gemini-helium", nowMs: day1 + 60_000 }
      )
      expect(spendDay1.dayStartMs).toBe(utcDayStartMs(day1))
      expect(spendDay1.requests).toBe(1)
      expect(spendDay1.spendUsdMicros).toBeGreaterThanOrEqual(1_350_000)

      const spendDay2 = yield* testConfect.query(
        refs.internal.accounts.getModelDailyNetworkSpendInternal,
        { model: "google/gemini-helium", nowMs: day2 }
      )
      expect(spendDay2.requests).toBe(0)
      expect(spendDay2.spendUsdMicros).toBe(0)
    }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("meters Vertex excluded reasoning_tokens in outputTokens without double-counting OpenAI included reasoning_tokens", () => {
    // 1. Vertex OpenAPI format: completion_tokens excludes reasoning_tokens (total = 49 + 5 + 127 = 181)
    const vertexUsage = extractUsageFromJsonBody(
      JSON.stringify({
        usage: {
          prompt_tokens: 49,
          completion_tokens: 5,
          completion_tokens_details: { reasoning_tokens: 127 },
          total_tokens: 181
        }
      })
    )
    expect(vertexUsage).toEqual({
      inputTokens: 49,
      outputTokens: 132,
      cachedInputTokens: 0,
      reasoningTokens: 127
    })

    // 2. Vertex OpenAPI when max_tokens is exhausted by thinking and completion_tokens is omitted
    const vertexThinkingOnly = extractUsageFromJsonBody(
      JSON.stringify({
        usage: {
          prompt_tokens: 1138,
          completion_tokens_details: { reasoning_tokens: 32 },
          total_tokens: 1170
        }
      })
    )
    expect(vertexThinkingOnly).toEqual({
      inputTokens: 1138,
      outputTokens: 32,
      cachedInputTokens: 0,
      reasoningTokens: 32
    })

    // 3. OpenAI format: completion_tokens already includes reasoning_tokens (total = 100 + 150 = 250)
    const openAiUsage = extractUsageFromJsonBody(
      JSON.stringify({
        usage: {
          prompt_tokens: 100,
          completion_tokens: 150,
          completion_tokens_details: { reasoning_tokens: 120 },
          total_tokens: 250
        }
      })
    )
    expect(openAiUsage).toEqual({
      inputTokens: 100,
      outputTokens: 150,
      cachedInputTokens: 0,
      reasoningTokens: 120
    })

    // 4. OpenAI format without total_tokens field -> never double-counts
    const openAiNoTotal = extractUsageFromJsonBody(
      JSON.stringify({
        usage: {
          prompt_tokens: 100,
          completion_tokens: 150,
          completion_tokens_details: { reasoning_tokens: 120 }
        }
      })
    )
    expect(openAiNoTotal).toEqual({
      inputTokens: 100,
      outputTokens: 150,
      cachedInputTokens: 0,
      reasoningTokens: 120
    })

    // 5. Verify Helium Google GA Standard Paid Tier rate lock ($1.50 input / $7.50 output / $0.075 cached)
    expect(
      computeInferenceCostMicros({
        model: "google/gemini-helium",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cachedInputTokens: 0
      })
    ).toBe(9_000_000)
    expect(
      computeInferenceCostMicros({
        model: "google/gemini-helium",
        inputTokens: 1_000_000,
        outputTokens: 0,
        cachedInputTokens: 1_000_000
      })
    ).toBe(75_000)
  })
})
