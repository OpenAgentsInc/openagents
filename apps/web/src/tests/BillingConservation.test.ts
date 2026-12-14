import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { createStepUsageTracker } from "../sandbox/opencode-worker-cli.ts"
import {
  computeCloudTurnCostBreakdown,
  computeInferenceCostMicros,
  STARTER_CREDIT_MICROS,
  usdMicrosToCostMsat
} from "@openagentsinc/shared/credits.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "test-billing-conservation-secret-0123456789"
const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on("error", reject)
  })

const waitForBridgeReady = async (url: string, headers: Record<string, string>, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox bridge subprocess startup readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.status === 200) return
    } catch {
      // retry while booting
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for bridge at ${url}`)
}

const waitUntil = async (pred: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox bridge subprocess event assertion poll
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error("Timed out waiting for condition")
}

const MODEL_PRICE_TABLE: Readonly<
  Record<string, { readonly input: number; readonly output: number; readonly cached: number }>
> = {
  "google/gemini-4-neon": { input: 2_500_000, output: 10_000_000, cached: 625_000 },
  "google/gemini-4-carbon": { input: 3_000_000, output: 12_000_000, cached: 750_000 },
  "google/gemini-4-hydrogen": { input: 1_000_000, output: 4_000_000, cached: 250_000 },
  "google/gemini-4-argon": { input: 1_500_000, output: 6_000_000, cached: 375_000 },
  "google/gemini-3.8-flash": { input: 500_000, output: 2_000_000, cached: 125_000 },
  "unknown/model": { input: 2_000_000, output: 8_000_000, cached: 500_000 }
}

describe("Issue #14229 — Billing & Accounting Conservation", () => {
  it("property: charge <= price * provider tokens across all models, cache ratios, and multi-step turns", () => {
    const models = Object.keys(MODEL_PRICE_TABLE)
    let seed = 0x1337c0de
    const nextInt = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % (max + 1)
    }

    for (let trial = 0; trial < 200; trial += 1) {
      const model = models[trial % models.length]!
      const rate = MODEL_PRICE_TABLE[model]!
      const stepCount = 1 + nextInt(5)
      const steps: Array<{
        readonly input: number
        readonly output: number
        readonly cacheRead: number
        readonly reasoning: number
      }> = []

      let exactTotalRaw = 0
      let sumStepCharges = 0

      for (let s = 0; s < stepCount; s += 1) {
        const input = 1 + nextInt(50_000)
        const cacheRead = nextInt(input)
        const output = nextInt(4_000)
        const reasoning = nextInt(2_000)
        steps.push({ input, output, cacheRead, reasoning })

        const uncached = input - cacheRead
        const exactRaw =
          (uncached * rate.input + cacheRead * rate.cached + (output + reasoning) * rate.output) /
          1_000_000
        exactTotalRaw += exactRaw

        const stepCharge = computeInferenceCostMicros({
          model,
          inputTokens: input,
          outputTokens: output + reasoning,
          cachedInputTokens: cacheRead
        })
        expect(Number.isInteger(stepCharge)).toBe(true)
        expect(stepCharge).toBeGreaterThanOrEqual(0)
        expect(stepCharge).toBeLessThanOrEqual(exactRaw)

        // Cached tokens strictly never increase cost over uncached input
        const uncachedCharge = computeInferenceCostMicros({
          model,
          inputTokens: input,
          outputTokens: output + reasoning,
          cachedInputTokens: 0
        })
        expect(stepCharge).toBeLessThanOrEqual(uncachedCharge)
        sumStepCharges += stepCharge
      }

      const breakdown = computeCloudTurnCostBreakdown({
        model,
        usageEvents: steps,
        // Even if streamed text chars exceed reported output*4, real provider tokens are never inflated
        streamedTextChars: 500_000,
        completionText: "x".repeat(500_000)
      })
      expect(breakdown.hadUsageEvents).toBe(true)
      expect(breakdown.costMicros).toBe(sumStepCharges)
      expect(breakdown.costMicros).toBeLessThanOrEqual(exactTotalRaw)
    }
  })

  it("emits exact per-step usage deltas from cumulative OpenAgentsEngine snapshots (zero multi-step overbilling)", () => {
    const track = createStepUsageTracker()
    const model = "google/gemini-4-neon"

    // Turn 1, step 1: 7329 non-cached input, 5 output, 0 cached
    const s1 = track({
      sessionId: "sess_1",
      model,
      inputTokens: 7329,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0
    })
    expect(s1).not.toBeNull()
    expect(s1!.input_tokens).toBe(7329)
    expect(s1!.output_tokens).toBe(5)
    expect(s1!.cache_read_tokens).toBe(0)
    expect(s1!.cached_tokens).toBe(0)
    expect(s1!.cost_usd_micros).toBe(Math.floor((7329 * 1.35) + (5 * 6.75)))

    // Duplicate cumulative snapshot emits nothing (zero double-counting)
    expect(
      track({
        sessionId: "sess_1",
        model,
        inputTokens: 7329,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costUsd: 0
      })
    ).toBeNull()

    // Turn 2, step 1: +7370 uncached input, +26 output
    const s2 = track({
      sessionId: "sess_1",
      model,
      inputTokens: 14699,
      outputTokens: 31,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0
    })
    expect(s2!.input_tokens).toBe(7370)
    expect(s2!.output_tokens).toBe(26)

    // Turn 2, step 2: +2206 uncached input + 5500 cached read = 7706 total prompt tokens, +20 output
    const s3 = track({
      sessionId: "sess_1",
      model,
      inputTokens: 16905,
      outputTokens: 51,
      cacheReadTokens: 5500,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0
    })
    expect(s3!.input_tokens).toBe(7706)
    expect(s3!.cache_read_tokens).toBe(5500)
    expect(s3!.cached_tokens).toBe(5500)
    expect(s3!.output_tokens).toBe(20)
    // Cost reflects cache discount: 2206 * 1.35 + 5500 * 0.0675 + 20 * 6.75 = 3484.35 -> 3484 micros
    expect(s3!.cost_usd_micros).toBe(3484)

    // Turn 2, step 3: +2101 uncached + 5600 cached = 7701 total prompt tokens, +21 output
    const s4 = track({
      sessionId: "sess_1",
      model,
      inputTokens: 19006,
      outputTokens: 72,
      cacheReadTokens: 11100,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0
    })
    expect(s4!.input_tokens).toBe(7701)
    expect(s4!.cache_read_tokens).toBe(5600)
    expect(s4!.output_tokens).toBe(21)
    // Total Turn 2 cost across 3 steps is ~37k micros instead of the old 132k cumulative overcharge!
    const turn2Cost = s2!.cost_usd_micros + s3!.cost_usd_micros + s4!.cost_usd_micros
    expect(turn2Cost).toBeLessThan(40_000)
  })

  it.effect(
    "enforces exact Convex ACID conservation (Δcredit == Σ usage/ledger debits), auditable cancelled turns, and real usage summary",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = Date.now() - 60_000
        const identity = {
          subject: "wos_conserve_alice",
          issuer: "https://openagents.com",
          email: "alice@openagents.test",
          sid: "sid_conserve_1",
          trust: "L2"
        }

        // 1. Seed $100 manual credit grant
        const grant = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId: identity.subject,
            grantId: "manual:alice_conserve",
            grantType: "manual_grant",
            amountMicros: STARTER_CREDIT_MICROS,
            expiresAtMs: now + 30 * 86_400_000,
            reason: "test_conservation_seed",
            nowMs: now
          }
        )
        expect(grant.ok).toBe(true)
        expect(grant.status.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)

        const asAlice = testConfect.withIdentity(identity)
        yield* asAlice.mutation(refs.public.conversations.ensure, {
          externalId: "conv_conserve_1",
          title: "Conservation Audit",
          sourceDevice: "web",
          workspace: "/workspace"
        })

        // 2. Normal 1-step turn via events:appendEvent (caller passes costMsat: 0 -> Convex auto-populates real costMsat!)
        const u1 = yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_conserve_1",
          turnId: "trn_normal_1",
          kind: "usage",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          costMsat: 0,
          usage: { input: 10_000, output: 1_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
          createdMs: now + 1_000
        })
        // 10k * 1.35 + 1k * 6.75 = 20_250 micros == 20_250 msat at $100k/BTC
        expect(u1.costMsat).toBe(20_250)
        expect(u1.usage?.costUsdMicros).toBe(20_250)

        const c1 = yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_conserve_1",
          turnId: "trn_normal_1",
          kind: "completed",
          text: "Done.",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          stopReason: "finished",
          createdMs: now + 2_000
        })
        expect(c1.costMsat).toBe(20_250)

        // 3. Multi-tool 2-step turn with prompt cache hits via snapshots:applySyncInternal
        const syncMulti = yield* testConfect.mutation(
          refs.internal.snapshots.applySyncInternal,
          {
            accountId: identity.subject,
            operation: "op_multi_tool_1",
            conversation: "conv_conserve_1",
            turn: "trn_multi_2",
            compute: "sandbox",
            costMsat: 0,
            model: "google/gemini-4-neon",
            events: [
              {
                kind: "usage",
                usage: { input: 8_000, output: 200, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
                createdMs: now + 3_000
              },
              {
                kind: "tool_result",
                toolName: "Bash",
                toolArgs: "echo hi > proof.txt",
                text: "",
                createdMs: now + 3_500
              },
              {
                kind: "usage",
                usage: { input: 8_400, output: 400, cacheRead: 6_000, cacheWrite: 0, reasoning: 0 },
                createdMs: now + 4_000
              },
              {
                kind: "completed",
                text: "Wrote and verified proof.txt",
                stopReason: "finished",
                createdMs: now + 4_500
              }
            ]
          }
        )
        expect(syncMulti.ok).toBe(true)
        // Step 1: 8000*1.35 + 200*6.75 = 12_150; Step 2: 2400*1.35 + 6000*0.0675 + 400*6.75 = 3240 + 405 + 2700 = 6_345; Total = 18_495
        const multiUsageEvents = syncMulti.events.filter((e) => e.kind === "usage")
        expect(multiUsageEvents).toHaveLength(2)
        expect(multiUsageEvents[0]!.costMsat).toBe(12_150)
        expect(multiUsageEvents[1]!.costMsat).toBe(6_345)

        // 4. Cancelled mid-stream turn with streamed text_delta and ZERO caller usage events ->
        //    Convex MUST synthesize an auditable `usage` event before `cancelled`!
        yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_conserve_1",
          turnId: "trn_cancel_3",
          kind: "text_delta",
          text: "A".repeat(4_000), // 1,000 estimated output tokens -> 2,000 est input tokens
          compute: "sandbox",
          model: "google/gemini-4-neon",
          createdMs: now + 5_000
        })
        const cancelEv = yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_conserve_1",
          turnId: "trn_cancel_3",
          kind: "cancelled",
          text: "",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          stopReason: "stopped",
          createdMs: now + 5_500
        })
        // estOut = 1000, estIn = max(128, 0 + 2000) = 2000 => 2000*1.35 + 1000*6.75 = 9_450 micros
        expect(cancelEv.costMsat).toBe(9_450)

        const allEvents = yield* asAlice.query(refs.public.events.listEvents, {
          conversationId: "conv_conserve_1",
          limit: 100
        })
        const cancelTurnEvents = allEvents.filter((e) => e.turnId === "trn_cancel_3")
        const cancelUsage = cancelTurnEvents.find((e) => e.kind === "usage")
        const cancelTerminal = cancelTurnEvents.find((e) => e.kind === "cancelled")
        expect(cancelUsage).toBeDefined()
        expect(cancelTerminal).toBeDefined()
        expect(cancelUsage!.sequence).toBeLessThan(cancelTerminal!.sequence)
        expect(cancelUsage!.costMsat).toBe(9_450)
        expect(cancelUsage!.usage?.costUsdMicros).toBe(9_450)
        expect(cancelUsage!.stopReason).toBe("stopped")

        // 5. Cancelled immediately with zero tokens and zero streamed text -> $0 charge, zero usage event
        const zeroCancel = yield* asAlice.mutation(refs.public.events.appendEvent, {
          conversationId: "conv_conserve_1",
          turnId: "trn_cancel_zero_4",
          kind: "cancelled",
          text: "",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          stopReason: "stopped",
          createdMs: now + 6_000
        })
        expect(zeroCancel.costMsat).toBe(0)

        // 6. Verify EXACT credit conservation across the entire account window:
        //    Δcredit == Σ recorded ledger debits == Σ recorded usage event costs == usageSummary.todayUsdMicros
        const status = yield* testConfect.query(refs.internal.accounts.getCreditStatusInternal, {
          accountId: identity.subject,
          nowMs: now + 7_000
        })
        const ledgerPage = yield* testConfect.query(
          refs.internal.accounts.listCreditLedgerInternal,
          {
            accountId: identity.subject,
            limit: 50
          }
        )
        const usageSummary = yield* testConfect.query(
          refs.internal.accounts.getUsageSummaryInternal,
          {
            accountId: identity.subject,
            nowMs: now + 7_000
          }
        )

        const expectedTotalDebit = 20_250 + 18_495 + 9_450 // 48_195 micros
        expect(STARTER_CREDIT_MICROS - status.balanceUsdMicros).toBe(expectedTotalDebit)

        const ledgerGrants = ledgerPage.entries.filter((e) => e.kind === "grant")
        const ledgerDebits = ledgerPage.entries.filter((e) => e.kind === "debit")
        expect(ledgerGrants).toHaveLength(1)
        expect(ledgerDebits).toHaveLength(3)

        const sumLedgerDeltas = ledgerPage.entries.reduce((acc, e) => acc + e.deltaMicros, 0)
        const sumLedgerDebits = ledgerDebits.reduce((acc, e) => acc + e.amountMicros, 0)
        const sumUsageEventCosts = allEvents
          .filter((e) => e.kind === "usage")
          .reduce((acc, e) => acc + (e.usage?.costUsdMicros ?? 0), 0)
        const sumUsageEventMsat = allEvents
          .filter((e) => e.kind === "usage")
          .reduce((acc, e) => acc + e.costMsat, 0)

        expect(sumLedgerDeltas).toBe(status.balanceUsdMicros)
        expect(sumLedgerDebits).toBe(expectedTotalDebit)
        expect(sumUsageEventCosts).toBe(expectedTotalDebit)
        expect(sumUsageEventMsat).toBe(usdMicrosToCostMsat(expectedTotalDebit))

        // Real aggregated usage summary (zero hardcoded zeros!)
        expect(usageSummary.todayUsdMicros).toBe(expectedTotalDebit)
        expect(usageSummary.monthUsdMicros).toBe(expectedTotalDebit)
        expect(usageSummary.todayInputTokens).toBe(10_000 + 8_000 + 8_400 + 2_000)
        expect(usageSummary.todayOutputTokens).toBe(1_000 + 200 + 400 + 1_000)
        expect(usageSummary.todayCachedTokens).toBe(6_000)
        expect(usageSummary.todayReasoningTokens).toBe(0)
        expect(usageSummary.todayTokens).toBe(
          usageSummary.todayInputTokens + usageSummary.todayOutputTokens
        )
        expect(usageSummary.lifetimeUsdMicros).toBe(expectedTotalDebit)
        expect(usageSummary.lifetimeInputTokens).toBe(usageSummary.todayInputTokens)
        expect(usageSummary.lifetimeOutputTokens).toBe(usageSummary.todayOutputTokens)
        expect(usageSummary.lifetimeCachedTokens).toBe(6_000)
        expect(usageSummary.lifetimeReasoningTokens).toBe(0)
        expect(usageSummary.lifetimeTokens).toBe(usageSummary.todayTokens)
        expect(usageSummary.lifetimeRequests).toBe(3)

        // Pagination check on listCreditLedgerInternal
        const page1 = yield* testConfect.query(refs.internal.accounts.listCreditLedgerInternal, {
          accountId: identity.subject,
          limit: 2
        })
        expect(page1.entries).toHaveLength(2)
        expect(page1.hasMore).toBe(true)
        expect(page1.nextBeforeMs).not.toBeNull()
        const page2 = yield* testConfect.query(refs.internal.accounts.listCreditLedgerInternal, {
          accountId: identity.subject,
          limit: 2,
          beforeMs: page1.nextBeforeMs!
        })
        expect(page2.entries).toHaveLength(2)
        expect(page2.hasMore).toBe(false)

        // Direct inference debit with thinking/reasoning tokens (Psionic Qwen4 TEE)
        yield* testConfect.mutation(refs.internal.accounts.deductCreditsInternal, {
          accountId: identity.subject,
          amountMicros: 822,
          reason: "inference:confidential/psionic-qwen4",
          model: "confidential/psionic-qwen4",
          inputTokens: 1_381,
          outputTokens: 46,
          cachedTokens: 0,
          reasoningTokens: 20,
          nowMs: now + 8_000
        })
        const afterThinking = yield* testConfect.query(
          refs.internal.accounts.getUsageSummaryInternal,
          {
            accountId: identity.subject,
            nowMs: now + 9_000
          }
        )
        expect(afterThinking.todayReasoningTokens).toBe(20)
        expect(afterThinking.lifetimeReasoningTokens).toBe(20)
        expect(afterThinking.lifetimeInputTokens).toBe(usageSummary.lifetimeInputTokens + 1_381)
        expect(afterThinking.lifetimeOutputTokens).toBe(usageSummary.lifetimeOutputTokens + 46 + 20)
        expect(afterThinking.lifetimeRequests).toBe(4)
        expect(afterThinking.lifetimeUsdMicros).toBe(expectedTotalDebit + 822)
        expect(afterThinking.hourlySeries).toHaveLength(24)
        expect(afterThinking.dailySeries).toHaveLength(90)
        const latestHourBucket = afterThinking.hourlySeries[23]!
        const latestDayBucket = afterThinking.dailySeries[89]!
        expect(latestHourBucket.totalTokens).toBe(afterThinking.todayTokens)
        expect(latestHourBucket.reasoningTokens).toBe(20)
        expect(latestHourBucket.requests).toBe(4)
        expect(latestDayBucket.totalTokens).toBe(afterThinking.todayTokens)
        expect(latestDayBucket.usdMicros).toBe(expectedTotalDebit + 822)
        expect(latestDayBucket.requests).toBe(4)

        // Lifetime totals persist even when queried in a future month (and dailySeries shifts 45 days forward)
        const futureMonthUsage = yield* testConfect.query(
          refs.internal.accounts.getUsageSummaryInternal,
          {
            accountId: identity.subject,
            nowMs: now + 45 * 86_400_000
          }
        )
        expect(futureMonthUsage.todayTokens).toBe(0)
        expect(futureMonthUsage.todayReasoningTokens).toBe(0)
        expect(futureMonthUsage.monthUsdMicros).toBe(0)
        expect(futureMonthUsage.lifetimeTokens).toBe(afterThinking.lifetimeTokens)
        expect(futureMonthUsage.lifetimeReasoningTokens).toBe(20)
        expect(futureMonthUsage.lifetimeRequests).toBe(4)
        expect(futureMonthUsage.lifetimeUsdMicros).toBe(expectedTotalDebit + 822)
        expect(futureMonthUsage.dailySeries).toHaveLength(90)
        expect(futureMonthUsage.dailySeries[89]!.totalTokens).toBe(0)
        expect(futureMonthUsage.dailySeries[89 - 45]!.totalTokens).toBe(afterThinking.lifetimeTokens)

        // Timezone rollover check: 7:01 PM ET on Dec 13 (= 00:01 UTC Dec 14) must stay on Dec 13 in America/New_York & America/Chicago!
        const dec13AfternoonUtc = Date.UTC(2026, 11, 13, 18, 0, 0) // 1:00 PM ET / 12:00 PM CT
        const dec13EveningEtUtc = Date.UTC(2026, 11, 14, 0, 1, 0) // 7:01 PM ET / 6:01 PM CT
        const tzAcct = "wos_tz_test_user"
        yield* testConfect.mutation(refs.internal.accounts.grantCreditsInternal, {
          accountId: tzAcct,
          grantId: "tz_test_grant",
          amountMicros: 10_000_000,
          expiresAtMs: dec13EveningEtUtc + 86_400_000,
          nowMs: dec13AfternoonUtc - 1_000
        })
        yield* testConfect.mutation(refs.internal.accounts.deductCreditsInternal, {
          accountId: tzAcct,
          amountMicros: 500,
          reason: "inference:confidential/psionic-qwen4",
          inputTokens: 1_000,
          outputTokens: 100,
          nowMs: dec13AfternoonUtc
        })
        yield* testConfect.mutation(refs.internal.accounts.deductCreditsInternal, {
          accountId: tzAcct,
          amountMicros: 500,
          reason: "inference:confidential/psionic-qwen4",
          inputTokens: 400,
          outputTokens: 50,
          nowMs: dec13EveningEtUtc
        })
        const etSummary = yield* testConfect.query(refs.internal.accounts.getUsageSummaryInternal, {
          accountId: tzAcct,
          nowMs: dec13EveningEtUtc,
          timeZone: "America/New_York"
        })
        const utcSummary = yield* testConfect.query(refs.internal.accounts.getUsageSummaryInternal, {
          accountId: tzAcct,
          nowMs: dec13EveningEtUtc,
          timeZone: "UTC"
        })
        expect(etSummary.todayTokens).toBe(1_550)
        expect(etSummary.dailySeries[89]!.totalTokens).toBe(1_550)
        expect(utcSummary.todayTokens).toBe(450)

        // Network-wide usage aggregates across ALL accounts (identity.subject + tzAcct)
        const netSummary = yield* testConfect.query(
          refs.internal.accounts.getNetworkUsageSummaryInternal,
          {
            nowMs: dec13EveningEtUtc,
            timeZone: "America/Chicago"
          }
        )
        expect(netSummary.activeAccounts).toBe(2)
        expect(netSummary.lifetimeTokens).toBe(afterThinking.lifetimeTokens + 1_550)
        expect(netSummary.lifetimeRequests).toBe(6)
        expect(netSummary.hourlySeries).toHaveLength(24)
        expect(netSummary.dailySeries).toHaveLength(90)
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("wires GET /api/v1/usage/summary and GET /api/v1/credits/ledger with real non-zero figures matching balance delta", async () => {
    const now = Date.now()
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes("/chat/completions")) {
        return new Response(
          JSON.stringify({
            id: "chatcmpl-billing-1",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 12_000,
              completion_tokens: 500,
              prompt_tokens_details: { cached_tokens: 4_000 }
            }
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
      clientId: "gh_client",
      clientSecret: "gh_secret",
      encryptionKey: TEST_SECRET,
      fetchImpl: mockFetch
    })
    const creditLedger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "manual:http_billing",
          grantType: "manual_grant",
          accountId: "wos_http_billing",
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

    const prevBridgeTok = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = "sbx-billing-token"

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
          token: "sbx-billing-token",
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
      // Unauthenticated /api/v1/credits/ledger is strictly rejected (401)
      const unauthRes = await handler(
        new Request("https://openagents.test/api/v1/credits/ledger", { method: "GET" })
      )
      expect(unauthRes.status).toBe(401)

      const bearer = signNativeAccessToken(
        {
          accountId: "wos_http_billing",
          kind: "person",
          label: "HTTP Billing User",
          workosUserId: "u_http_billing",
          email: "billing@openagents.test"
        },
        TEST_SECRET
      )

      // 1. Hosted /api/v1/inference call (12k prompt with 4k cached + 500 completion on gemini-4-neon):
      //    8000*2.5 + 4000*0.625 + 500*10 = 20_000 + 2_500 + 5_000 = 27_500 micros
      const infRes = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hello" }],
            stream: false
          })
        })
      )
      expect(infRes.status).toBe(200)

      // 2. Cancelled sandbox turn via POST /api/internal/sandbox/events (streamed text, zero usage events)
      const cancelCbRes = await handler(
        new Request("https://openagents.test/api/internal/sandbox/events", {
          method: "POST",
          headers: {
            "x-oa-sandbox-token": "sbx-billing-token",
            "content-type": "application/json"
          },
          body: JSON.stringify({
            accountId: "wos_http_billing",
            conversation: "conv_http_cancel",
            turn: "trn_http_cancel_1",
            operation: "op_http_cancel_1",
            model: "google/gemini-4-neon",
            events: [
              { kind: "text_delta", text: "B".repeat(800), createdAtMs: now },
              { kind: "cancelled", text: "", stopReason: "stopped", createdAtMs: now + 100 }
            ]
          })
        })
      )
      expect(cancelCbRes.status).toBe(200)
      // estOut = 200, estIn = 400 => 400*1.35 + 200*6.75 = 1_890 micros

      // 3. GET /api/v1/usage/summary returns exact non-zero tokens & spend matching balance delta!
      const summaryRes = await handler(
        new Request("https://openagents.test/api/v1/usage/summary", {
          method: "GET",
          headers: { authorization: `Bearer ${bearer}` }
        })
      )
      expect(summaryRes.status).toBe(200)
      const summary = (await summaryRes.json()) as {
        readonly todayTokens: number
        readonly todayInputTokens: number
        readonly todayOutputTokens: number
        readonly todayCachedTokens: number
        readonly todayUsdMicros: number
        readonly monthUsdMicros: number
        readonly usdCreditsMicros: number
      }
      const expectedSpend = 14_445 + 1_890 // 16_335 micros
      expect(summary.todayUsdMicros).toBe(expectedSpend)
      expect(summary.monthUsdMicros).toBe(expectedSpend)
      expect(summary.usdCreditsMicros).toBe(STARTER_CREDIT_MICROS - expectedSpend)
      expect(summary.todayInputTokens).toBe(12_000 + 400)
      expect(summary.todayOutputTokens).toBe(500 + 200)
      expect(summary.todayCachedTokens).toBe(4_000)
      expect(summary.todayTokens).toBe(12_400 + 700)

      // 4. GET /api/v1/credits/ledger lists grant + both debits with exact conservation & pagination
      const ledgerRes = await handler(
        new Request("https://openagents.test/api/v1/credits/ledger?limit=10", {
          method: "GET",
          headers: { authorization: `Bearer ${bearer}` }
        })
      )
      expect(ledgerRes.status).toBe(200)
      const ledgerJson = (await ledgerRes.json()) as {
        readonly accountId: string
        readonly balanceUsdMicros: number
        readonly entries: ReadonlyArray<{
          readonly kind: "grant" | "debit"
          readonly deltaMicros: number
          readonly amountMicros: number
          readonly balanceAfterMicros: number
          readonly conversationId: string | null
          readonly turnId: string | null
          readonly stopReason: string | null
        }>
        readonly hasMore: boolean
      }
      expect(ledgerJson.accountId).toBe("wos_http_billing")
      expect(ledgerJson.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS - expectedSpend)
      expect(ledgerJson.entries).toHaveLength(3)
      const netDelta = ledgerJson.entries.reduce((acc, e) => acc + e.deltaMicros, 0)
      expect(netDelta).toBe(ledgerJson.balanceUsdMicros)
      const cancelLedger = ledgerJson.entries.find((e) => e.turnId === "trn_http_cancel_1")
      expect(cancelLedger).toBeDefined()
      expect(cancelLedger!.amountMicros).toBe(1_890)
      expect(cancelLedger!.conversationId).toBe("conv_http_cancel")
      expect(cancelLedger!.stopReason).toBe("stopped")

      // Verify auditable usage event was persisted on the cancelled conversation!
      const evRes = await handler(
        new Request("https://openagents.test/api/v1/conversations/conv_http_cancel/events", {
          method: "GET",
          headers: { authorization: `Bearer ${bearer}` }
        })
      )
      expect(evRes.status).toBe(200)
      const evJson = (await evRes.json()) as {
        readonly events: ReadonlyArray<{
          readonly kind: string
          readonly costMsat: number
          readonly stopReason: string
          readonly usage: { readonly costUsdMicros?: number } | null
        }>
      }
      const usageRow = evJson.events.find((e) => e.kind === "usage")
      expect(usageRow).toBeDefined()
      expect(usageRow!.costMsat).toBe(1_890)
      expect(usageRow!.usage?.costUsdMicros).toBe(1_890)
      expect(usageRow!.stopReason).toBe("stopped")
    } finally {
      if (prevBridgeTok === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeTok
      await dispose()
    }
  })

  it("sandbox bridge populates real costMsat on usage events and emits an auditable usage event before cancelled", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-bridge-billing-"))
    const mockWorkerPath = path.join(tmpDir, "mock-worker.mjs")
    const wsDir = path.join(tmpDir, "ws")
    await fs.mkdir(wsDir, { recursive: true })

    await fs.writeFile(
      mockWorkerPath,
      `#!/usr/bin/env node
import readline from "node:readline"
process.stdout.write(JSON.stringify({ kind: "ready", model: "google/gemini-4-neon" }) + "\\n")
const rl = readline.createInterface({ input: process.stdin })
rl.on("line", (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (typeof msg.task === "string") {
    if (msg.task.includes("CANCEL_ME")) {
      process.stdout.write(JSON.stringify({ kind: "reply", text: "Z".repeat(400) }) + "\\n")
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ kind: "ended", ending: "stopped", text: "" }) + "\\n")
      }, 30)
    } else {
      process.stdout.write(JSON.stringify({ kind: "reply", text: "Completed!" }) + "\\n")
      process.stdout.write(JSON.stringify({
        kind: "stats",
        input_tokens: 10000,
        output_tokens: 200,
        cached_tokens: 4000
      }) + "\\n")
      process.stdout.write(JSON.stringify({ kind: "ended", ending: "finished", text: "Completed!" }) + "\\n")
    }
  }
})
`,
      { mode: 0o755 }
    )

    const recordedCallbacks: Array<{
      readonly turn: string
      readonly events: ReadonlyArray<Record<string, unknown>>
    }> = []
    const cbPort = await getFreePort()
    let eventCounter = 0
    const cbServer = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const rawText = Buffer.concat(chunks).toString("utf8")
      let parsed: Record<string, unknown> = {}
      if (rawText.trim().length > 0) {
        try {
          parsed = JSON.parse(rawText) as Record<string, unknown>
        } catch {
          parsed = {}
        }
      }
      if (req.url === "/api/internal/sandbox/events" && Array.isArray(parsed["events"])) {
        const events = parsed["events"] as ReadonlyArray<Record<string, unknown>>
        recordedCallbacks.push({
          turn: typeof parsed["turn"] === "string" ? parsed["turn"] : "",
          events
        })
        eventCounter += events.length
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, lastEventId: eventCounter }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((r) => cbServer.listen(cbPort, "127.0.0.1", r))

    const bridgePort = await getFreePort()
    const bridgeToken = "billing-bridge-test-token"
    const bridgePath = path.resolve(process.cwd(), "src/sandbox/bridge-server.ts")
    let bridge: ChildProcess | null = null
    try {
      bridge = spawn(process.execPath, ["--experimental-strip-types", bridgePath], {
        env: {
          ...process.env,
          PORT: String(bridgePort),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
          OA_LEGACY_OA_WORKER: "1",
          OA_WORKER_BIN: mockWorkerPath,
          OA_SANDBOX_WORKSPACE: wsDir,
          OA_CONTROL_PLANE_EVENTS_URL: `http://127.0.0.1:${cbPort}/api/internal/sandbox/events`,
          CONVEX_URL: "",
          OA_CONVEX_URL: "",
          CONVEX_DEPLOY_KEY: ""
        },
        stdio: ["ignore", "pipe", "pipe"]
      })

      await waitForBridgeReady(`http://127.0.0.1:${bridgePort}/health`, {
        "x-oa-sandbox-token": bridgeToken
      })

      // Turn 1: completed turn with stats (10k input, 4k cached, 200 output -> 6k*2.5 + 4k*0.625 + 200*10 = 19_500 micros)
      const t1 = await fetch(`http://127.0.0.1:${bridgePort}/sessions/sess_bill_1/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          accountId: "wos_bridge_bill",
          turnId: "trn_bridge_1",
          task: "Do work",
          model: "google/gemini-4-neon",
          repos: []
        })
      })
      expect(t1.status).toBe(202)
      await waitUntil(() =>
        recordedCallbacks.some((c) => c.turn === "trn_bridge_1" && c.events.some((e) => e["kind"] === "completed"))
      )

      const t1Events = recordedCallbacks
        .filter((c) => c.turn === "trn_bridge_1")
        .flatMap((c) => c.events)
      const t1Usage = t1Events.find((e) => e["kind"] === "usage")
      expect(t1Usage).toBeDefined()
      expect(t1Usage!["costMsat"]).toBe(19_500)
      const t1UsageInner = t1Usage!["usage"] as Record<string, unknown>
      expect(t1UsageInner["cacheRead"]).toBe(4_000)
      expect(t1UsageInner["costUsdMicros"]).toBe(19_500)

      // Turn 2: cancelled mid-stream with 400 chars streamed and ZERO worker stats -> bridge emits auditable usage BEFORE cancelled
      const t2 = await fetch(`http://127.0.0.1:${bridgePort}/sessions/sess_bill_1/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          accountId: "wos_bridge_bill",
          turnId: "trn_bridge_cancel_2",
          task: "CANCEL_ME",
          model: "google/gemini-4-neon",
          repos: []
        })
      })
      expect(t2.status).toBe(202)
      await waitUntil(() =>
        recordedCallbacks.some(
          (c) => c.turn === "trn_bridge_cancel_2" && c.events.some((e) => e["kind"] === "cancelled")
        )
      )

      const t2Events = recordedCallbacks
        .filter((c) => c.turn === "trn_bridge_cancel_2")
        .flatMap((c) => c.events)
      const usageIdx = t2Events.findIndex((e) => e["kind"] === "usage")
      const cancelIdx = t2Events.findIndex((e) => e["kind"] === "cancelled")
      expect(usageIdx).toBeGreaterThanOrEqual(0)
      expect(cancelIdx).toBeGreaterThan(usageIdx)
      const cancelUsageEv = t2Events[usageIdx]!
      expect(Number(cancelUsageEv["costMsat"])).toBeGreaterThan(0)
      expect(cancelUsageEv["stopReason"]).toBe("stopped")
      expect(t2Events[cancelIdx]!["costMsat"]).toBe(cancelUsageEv["costMsat"])
    } finally {
      if (bridge && bridge.exitCode === null) bridge.kill("SIGKILL")
      await new Promise<void>((r) => cbServer.close(() => r()))
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)
})
