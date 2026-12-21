// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14979)
/**
 * `@anomaly/tear/pbt` Property-Based Verification Suite for Psionic Code Earn Mode (`#14979`):
 *
 * 1. `validateEarnConciergeGatewayRequest` strictly admits `google/gemini-helium` bounded
 *    requests and fails closed on any other model, `max_tokens > 2048`, missing concierge
 *    system prompt marker, or any non-`earn_*` tool name.
 * 2. `formatEarnRailPill` strictly emits `""` whenever plugin, Earn Mode, or rail hints are disabled.
 * 3. `EarnApprovalTokenVault` enforces single-use, TTL-bounded, quote-parameter-bound human approval.
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect } from "vitest"
import {
  EARN_CONCIERGE_ALLOWED_TOOLS,
  EARN_CONCIERGE_MAX_TOKENS,
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SYSTEM_PROMPT_V1,
  EarnApprovalTokenVault,
  formatEarnRailPill,
  mergeEarnAndTraceSellerReceipts,
  validateEarnConciergeGatewayRequest
} from "../src/earn-concierge.ts"

const allowedToolGen = gen.constantFrom(...EARN_CONCIERGE_ALLOWED_TOOLS)
const forbiddenToolGen = gen.constantFrom(
  "bash",
  "read",
  "write",
  "edit",
  "wallet_send",
  "trace_seller_sell",
  "dave_sell",
  "webfetch",
  "earn_exec_shell"
)
const nonHeliumModelGen = gen.constantFrom(
  "google/gemini-4-neon",
  "google/gemini-4-carbon",
  "google/gemini-4-hydrogen",
  "google/gemini-3.8-flash",
  "local/pq4a"
)
const visibilityGen = gen.constantFrom("private" as const, "public" as const)
const boolGen = gen.constantFrom(true, false)

describe("Earn Mode Concierge Contracts & Approval Vault PBT (#14979)", () => {
  propTest(
    "admits every valid bounded Gemini Helium Earn Concierge request",
    property(
      gen.int({ min: 1, max: EARN_CONCIERGE_MAX_TOKENS }),
      gen.array(allowedToolGen, { minLength: 0, maxLength: 8 }),
      (maxTokens, toolNames) => {
        const res = validateEarnConciergeGatewayRequest(
          {
            model: EARN_CONCIERGE_MODEL_ID,
            max_tokens: maxTokens,
            messages: [
              { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
              { role: "user", content: "What can I sell right now?" }
            ],
            tools: toolNames.map((name) => ({ type: "function", function: { name } }))
          },
          EARN_CONCIERGE_MODEL_ID
        )
        expect(res).toEqual({ ok: true })
      }
    )
  )

  propTest(
    "fails closed on any non-Helium model, excessive max_tokens, or non-earn_* tool",
    property(
      nonHeliumModelGen,
      gen.int({ min: EARN_CONCIERGE_MAX_TOKENS + 1, max: 65_536 }),
      forbiddenToolGen,
      (badModel, overMaxTokens, badTool) => {
        const baseMessages = [
          { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
          { role: "user", content: "hi" }
        ]
        const modelCheck = validateEarnConciergeGatewayRequest(
          { model: badModel, max_tokens: 512, messages: baseMessages },
          badModel
        )
        expect(modelCheck.ok).toBe(false)
        if (!modelCheck.ok) expect(modelCheck.code).toBe("invalid_model")

        const tokenCheck = validateEarnConciergeGatewayRequest(
          { model: EARN_CONCIERGE_MODEL_ID, max_tokens: overMaxTokens, messages: baseMessages },
          EARN_CONCIERGE_MODEL_ID
        )
        expect(tokenCheck.ok).toBe(false)
        if (!tokenCheck.ok) expect(tokenCheck.code).toBe("max_tokens_exceeded")

        const toolCheck = validateEarnConciergeGatewayRequest(
          {
            model: EARN_CONCIERGE_MODEL_ID,
            max_tokens: 512,
            messages: baseMessages,
            tools: [{ type: "function", function: { name: badTool } }]
          },
          EARN_CONCIERGE_MODEL_ID
        )
        expect(toolCheck.ok).toBe(false)
        if (!toolCheck.ok) expect(toolCheck.code).toBe("disallowed_tool_schema")
      }
    )
  )

  propTest(
    "formatEarnRailPill is empty whenever plugin, Earn Mode, or rail hints are off",
    property(
      boolGen,
      boolGen,
      boolGen,
      gen.int({ min: 0, max: 50 }),
      gen.int({ min: 0, max: 100_000 }),
      (pluginEnabled, earnModeEnabled, showRailHints, unsoldEligibleCount, estimatedMinSats) => {
        const pill = formatEarnRailPill({
          pluginEnabled,
          earnModeEnabled,
          showRailHints,
          unsoldEligibleCount,
          estimatedMinSats
        })
        if (!pluginEnabled || !earnModeEnabled || !showRailHints) {
          expect(pill).toBe("")
        } else {
          expect(pill).toBe("⚡ /earn")
          expect(pill).not.toContain("sats")
        }
      }
    )
  )

  propTest(
    "EarnApprovalTokenVault enforces single-use, TTL, and exact quote binding",
    property(
      gen.int({ min: 1, max: 999_999 }),
      gen.int({ min: 10, max: 50_000 }),
      visibilityGen,
      gen.int({ min: 5_000, max: 120_000 }),
      (quoteNum, sats, visibility, ttlMs) => {
        const vault = new EarnApprovalTokenVault(`salt-${quoteNum}`)
        const nowMs = 1_766_000_000_000
        const binding = {
          quoteId: `q_${quoteNum}`,
          totalPayoutSats: sats,
          visibility,
          termsSha256: "deadbeef".repeat(8)
        }
        const token = vault.mintApprovalToken(binding, nowMs, ttlMs)

        // Mutated payout fails without consuming valid token
        const badPayout = vault.consumeApprovalToken(
          token,
          { ...binding, totalPayoutSats: sats + 1 },
          nowMs + 100
        )
        expect(badPayout).toEqual({
          ok: false,
          code: "binding_mismatch",
          message: expect.any(String)
        })

        // Exact binding succeeds once
        const firstUse = vault.consumeApprovalToken(token, binding, nowMs + 200)
        expect(firstUse).toEqual({ ok: true })

        // Replay fails closed
        const replayUse = vault.consumeApprovalToken(token, binding, nowMs + 300)
        expect(replayUse.ok).toBe(false)
        if (!replayUse.ok) expect(replayUse.code).toBe("already_consumed")

        // Expired token fails closed
        const token2 = vault.mintApprovalToken(binding, nowMs, ttlMs)
        const expiredUse = vault.consumeApprovalToken(token2, binding, nowMs + ttlMs + 1)
        expect(expiredUse.ok).toBe(false)
        if (!expiredUse.ok) expect(expiredUse.code).toBe("expired_token")
      }
    )
  )

  propTest(
    "mergeEarnAndTraceSellerReceipts deduplicates cleanly, is idempotent, and conserves total sats (#14982)",
    property(
      gen.int({ min: 1, max: 500 }),
      gen.int({ min: 1, max: 500 }),
      gen.int({ min: 1, max: 5 }),
      visibilityGen,
      (satsA, satsB, trajCount, vis) => {
        const sharedSparkId = "5f8747d9-769b-5aab-b442-1cb41c7793e3"
        const earnEntry = {
          purchaseId: "purch_a",
          quoteId: "quote_a",
          lane: "traces" as const,
          visibility: vis,
          acceptedCount: 1,
          settledSats: satsA,
          agreementEventId: "ev_a",
          sparkTransferId: sharedSparkId,
          buyerLabel: "Dave (Sovereign Agent #4)",
          settledAtMs: 1_797_850_000_000
        }
        const duplicateLedger = {
          purchaseId: "purch_a_dup",
          quoteId: "quote_a_dup",
          soldAtMs: 1_797_850_000_000,
          visibility: vis,
          totalPayoutSats: satsA,
          paymentHash: sharedSparkId,
          agreementEventId: "ev_a",
          trajectoryIds: ["traj_1"]
        }
        const distinctLedger = {
          purchaseId: "purch_b",
          quoteId: "quote_b",
          soldAtMs: 1_797_840_000_000,
          visibility: vis,
          totalPayoutSats: satsB,
          paymentHash: "tx_distinct_b",
          agreementEventId: "ev_b",
          trajectoryIds: Array.from({ length: trajCount }, (_, i) => `traj_b_${i}`)
        }

        const merged = mergeEarnAndTraceSellerReceipts(
          [earnEntry],
          [duplicateLedger, distinctLedger]
        )
        expect(merged.receipts).toHaveLength(2)
        expect(merged.stats.totalEarnedSats).toBe(satsA + satsB)
        expect(merged.stats.settledTraceCount).toBe(1 + trajCount)
        const mergedAgain = mergeEarnAndTraceSellerReceipts(
          merged.receipts,
          [duplicateLedger, distinctLedger]
        )
        expect(mergedAgain.stats).toEqual(merged.stats)
        expect(mergedAgain.receipts).toHaveLength(2)
      }
    )
  )
})
