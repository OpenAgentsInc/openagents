import { describe, expect, it } from "@effect/vitest"
import { Clock, Effect } from "effect"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import {
  computeSwarmUsdSplitPlan,
  makeSwarmDualLedgerSettler,
  SWARM_USD_MAX_AUTHOR_ROYALTY_BPS,
  SWARM_USD_SPLIT_SCHEMA,
  verifySwarmUsdPlanConservation,
  type SwarmTurnSettlementInput
} from "./swarmDualLedgerSettlement.ts"

const assertStrictUsdOnly = (value: unknown): void => {
  const text = JSON.stringify(value).toLowerCase()
  expect(text).not.toContain("sats")
  expect(text).not.toContain("msat")
  expect(text).not.toContain("bitcoin")
  expect(text).not.toContain("lightning")
  expect(text).not.toContain("wallet")
}

describe("swarmDualLedgerSettlement (v1.0 USD-Only N-Leg Conservation, OO-17 / #14663)", () => {
  it.effect(
    "conserves exact integer USD micros across 1..8 weighted stages (weight + kv) with deterministic dust to stage_0",
    () =>
      Effect.gen(function*() {
        // Non-divisible worker pool across 3 equal stages -> dust deterministically lands on stage_0
        const plan = yield* computeSwarmUsdSplitPlan({
          receiptId: "rcpt_dust_001",
          buyerAccountId: "acct_buyer",
          stages: [
            { stageIdx: 0, operatorAccountId: "acct_w0", weightBytes: 100, kvBytes: 0 },
            { stageIdx: 1, operatorAccountId: "acct_w1", weightBytes: 50, kvBytes: 50 },
            { stageIdx: 2, operatorAccountId: "acct_w2", weightBytes: 0, kvBytes: 100 }
          ],
          validatorAccountId: "acct_val",
          validatorBps: 500,
          loraAuthorAccountId: "acct_author",
          loraRoyaltyBps: 500,
          platformFeeBps: 0,
          promptTokens: 1_000,
          cachedTokens: 0,
          completionTokens: 200,
          totalBuyerDebitMicros: 1_000,
          verdict: "pass"
        })

        expect(plan.schema).toBe(SWARM_USD_SPLIT_SCHEMA)
        expect(plan.conserved).toBe(true)
        expect(verifySwarmUsdPlanConservation(plan)).toBe(true)
        // validator = 50, author = 50, workerPool = 900 -> 300 each, 0 dust
        expect(plan.validatorMicros).toBe(50)
        expect(plan.loraAuthorMicros).toBe(50)
        expect(plan.stageWorkerMicros).toEqual([300, 300, 300])

        // Odd worker pool: total = 1001, platform = 0 -> workerPool = 1001, 3 equal stages -> 333 each + 2 dust to stage_0!
        const oddPlan = yield* computeSwarmUsdSplitPlan({
          receiptId: "rcpt_dust_002",
          buyerAccountId: "acct_buyer",
          stages: [
            { stageIdx: 0, operatorAccountId: "acct_w0", weightBytes: 1, kvBytes: 0 },
            { stageIdx: 1, operatorAccountId: "acct_w1", weightBytes: 1, kvBytes: 0 },
            { stageIdx: 2, operatorAccountId: "acct_w2", weightBytes: 1, kvBytes: 0 }
          ],
          loraRoyaltyBps: 0,
          platformFeeBps: 0,
          promptTokens: 500,
          cachedTokens: 100,
          completionTokens: 50,
          totalBuyerDebitMicros: 1_001,
          verdict: "skipped"
        })
        expect(oddPlan.conserved).toBe(true)
        expect(oddPlan.remainderDustMicros).toBe(2)
        expect(oddPlan.stageWorkerMicros).toEqual([335, 333, 333])
        expect(verifySwarmUsdPlanConservation(oddPlan)).toBe(true)

        // Exhaustive 1..8 stages conservation check
        for (let nStages = 1; nStages <= 8; nStages++) {
          const stages = Array.from({ length: nStages }, (_, idx) => ({
            stageIdx: idx,
            operatorAccountId: `acct_stage_${idx}`,
            weightBytes: (idx + 1) * 1_024,
            kvBytes: (nStages - idx) * 513
          }))
          const p = yield* computeSwarmUsdSplitPlan({
            receiptId: `rcpt_stages_${nStages}`,
            buyerAccountId: "acct_buyer",
            stages,
            coordinatorAccountId: "acct_coord",
            coordinatorBps: 400,
            validatorAccountId: "acct_val",
            validatorBps: 500,
            loraAuthorAccountId: "acct_author",
            loraRoyaltyBps: 1_000,
            platformFeeBps: 1_000,
            promptTokens: 4_000,
            cachedTokens: 500,
            completionTokens: 1_000,
            totalBuyerDebitMicros: 123_457,
            verdict: "pass"
          })
          expect(p.conserved).toBe(true)
          expect(verifySwarmUsdPlanConservation(p)).toBe(true)
          expect(p.remainderDustMicros).toBeGreaterThanOrEqual(0)
          expect(p.remainderDustMicros).toBeLessThan(nStages)
        }
      })
  )

  it.effect(
    "settles a 4-leg job (stage_0 + stage_1 + validator + lora_author) atomically, enforces idempotent replay, and emits strictly USD-only summaries",
    () =>
      Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const settler = yield* makeSwarmDualLedgerSettler(ledger)

        // Fund buyer with $10.00 USD credits
        yield* ledger.grantCredits!({
          accountId: "acct_buyer_4leg",
          grantId: "seed_buyer_4leg",
          amountMicros: 10_000_000,
          expiresAtMs: nowMs + 86_400_000 * 30,
          reason: "test_funding",
          nowMs
        })

        // 4-leg job: total $1.00 (1_000_000 micros), 0 platform fee so 4 recipient legs sum to 100%
        // validator = 500 bps (50_000), author = 1500 bps (150_000), worker pool = 800_000
        // stage_0 load = 600 + 200 = 800 -> 500_000; stage_1 load = 300 + 180 = 480 -> 300_000
        const input: SwarmTurnSettlementInput = {
          receiptId: "rcpt_4leg_pass_001",
          buyerAccountId: "acct_buyer_4leg",
          model: "psionic-qwen4",
          stages: [
            {
              stageIdx: 0,
              operatorAccountId: "acct_op_stage0",
              pylonId: "pylon-s0",
              weightBytes: 600,
              kvBytes: 200
            },
            {
              stageIdx: 1,
              operatorAccountId: "acct_op_stage1",
              pylonId: "pylon-s1",
              weightBytes: 300,
              kvBytes: 180
            }
          ],
          validatorAccountId: "acct_validator_01",
          validatorBps: 500,
          loraAuthorAccountId: "acct_lora_author_01",
          loraRoyaltyBps: 1_500,
          platformFeeBps: 0,
          promptTokens: 8_000,
          cachedTokens: 2_000,
          completionTokens: 2_000,
          totalBuyerDebitMicros: 1_000_000,
          verdict: "pass"
        }

        const settled = yield* settler.settleTurn(input)
        expect(settled.ok).toBe(true)
        expect(settled.idempotentReplay).toBe(false)
        expect(settled.buyerDebitedMicros).toBe(1_000_000)
        expect(settled.buyerBalanceAfterMicros).toBe(9_000_000)
        expect(settled.buyerBalanceFormatted).toBe("$9.00")
        expect(settled.totalCreditedMicros).toBe(1_000_000)
        expect(settled.totalWithheldMicros).toBe(0)
        expect(settled.plan.stageWorkerMicros).toEqual([500_000, 300_000])
        expect(settled.plan.validatorMicros).toBe(50_000)
        expect(settled.plan.loraAuthorMicros).toBe(150_000)
        assertStrictUsdOnly(settled)

        // Verify live recipient USD balances in CreditLedgerService
        const op0Bal = yield* ledger.getAccountSummary("acct_op_stage0", nowMs)
        const op1Bal = yield* ledger.getAccountSummary("acct_op_stage1", nowMs)
        const valBal = yield* ledger.getAccountSummary("acct_validator_01", nowMs)
        const autBal = yield* ledger.getAccountSummary("acct_lora_author_01", nowMs)
        expect(op0Bal.balanceUsdMicros).toBe(500_000)
        expect(op1Bal.balanceUsdMicros).toBe(300_000)
        expect(valBal.balanceUsdMicros).toBe(50_000)
        expect(autBal.balanceUsdMicros).toBe(150_000)
        expect(
          op0Bal.balanceUsdMicros +
            op1Bal.balanceUsdMicros +
            valBal.balanceUsdMicros +
            autBal.balanceUsdMicros
        ).toBe(1_000_000)

        // Idempotent replay with the same receiptId MUST NOT double-debit or double-credit!
        const replay = yield* settler.settleTurn(input)
        expect(replay.ok).toBe(true)
        expect(replay.idempotentReplay).toBe(true)
        const buyerAfterReplay = yield* ledger.getAccountSummary("acct_buyer_4leg", nowMs)
        const op0AfterReplay = yield* ledger.getAccountSummary("acct_op_stage0", nowMs)
        expect(buyerAfterReplay.balanceUsdMicros).toBe(9_000_000)
        expect(op0AfterReplay.balanceUsdMicros).toBe(500_000)

        // Verify clean USD-only earnings summaries
        const op0Summary = yield* settler.getAccountEarningsSummary("acct_op_stage0")
        expect(op0Summary.workerEarnedMicros).toBe(500_000)
        expect(op0Summary.workerEarnedFormatted).toBe("$0.50")
        expect(op0Summary.totalEarnedFormatted).toBe("$0.50")
        assertStrictUsdOnly(op0Summary)

        const autSummary = yield* settler.getAccountEarningsSummary("acct_lora_author_01")
        expect(autSummary.loraAuthorEarnedMicros).toBe(150_000)
        expect(autSummary.loraAuthorEarnedFormatted).toBe("$0.15")
        assertStrictUsdOnly(autSummary)
      })
  )

  it.effect(
    "withholds worker stages & LoRA author on verdict='strike' while still paying the honest validator and refunding the buyer",
    () =>
      Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const settler = yield* makeSwarmDualLedgerSettler(ledger)

        yield* ledger.grantCredits!({
          accountId: "acct_buyer_strike",
          grantId: "seed_buyer_strike",
          amountMicros: 5_000_000,
          expiresAtMs: nowMs + 86_400_000 * 30,
          reason: "test_funding",
          nowMs
        })

        const strikeRes = yield* settler.settleTurn({
          receiptId: "rcpt_strike_001",
          buyerAccountId: "acct_buyer_strike",
          stages: [
            { stageIdx: 0, operatorAccountId: "acct_bad_s0", weightBytes: 500, kvBytes: 100 },
            { stageIdx: 1, operatorAccountId: "acct_bad_s1", weightBytes: 400, kvBytes: 0 }
          ],
          validatorAccountId: "acct_honest_val",
          validatorBps: 500,
          loraAuthorAccountId: "acct_bad_author",
          loraRoyaltyBps: 1_000,
          platformFeeBps: 1_000,
          promptTokens: 10_000,
          cachedTokens: 0,
          completionTokens: 2_000,
          totalBuyerDebitMicros: 2_000_000, // $2.00 nominal bill
          verdict: "strike"
        })

        // Validator gets 5% ($0.10 = 100_000 micros), remaining $1.90 (1_900_000 micros) withheld/refunded!
        expect(strikeRes.ok).toBe(true)
        expect(strikeRes.plan.validatorMicros).toBe(100_000)
        expect(strikeRes.plan.effectiveBuyerDebitMicros).toBe(100_000)
        expect(strikeRes.plan.buyerRefundMicros).toBe(1_900_000)
        expect(strikeRes.buyerDebitedMicros).toBe(100_000)
        expect(strikeRes.buyerBalanceAfterMicros).toBe(4_900_000)
        expect(strikeRes.totalCreditedMicros).toBe(100_000)
        expect(strikeRes.totalWithheldMicros).toBe(1_900_000)
        expect(strikeRes.totalCreditedMicros + strikeRes.totalWithheldMicros).toBe(2_000_000)
        assertStrictUsdOnly(strikeRes)

        expect((yield* ledger.getAccountSummary("acct_bad_s0", nowMs)).balanceUsdMicros).toBe(0)
        expect((yield* ledger.getAccountSummary("acct_bad_s1", nowMs)).balanceUsdMicros).toBe(0)
        expect((yield* ledger.getAccountSummary("acct_bad_author", nowMs)).balanceUsdMicros).toBe(0)
        expect((yield* ledger.getAccountSummary("acct_honest_val", nowMs)).balanceUsdMicros).toBe(
          100_000
        )

        const badOpSummary = yield* settler.getAccountEarningsSummary("acct_bad_s0")
        expect(badOpSummary.strikeWithheldCount).toBe(1)
        expect(badOpSummary.totalEarnedMicros).toBe(0)
      })
  )

  it.effect("refuses royalty > 2500 bps and insufficient buyer credits cleanly", () =>
    Effect.gen(function*() {
      const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const settler = yield* makeSwarmDualLedgerSettler(ledger)

      const royaltyErr = yield* settler
        .settleTurn({
          receiptId: "rcpt_bad_royalty",
          buyerAccountId: "acct_poor",
          stages: [{ stageIdx: 0, operatorAccountId: "acct_op", weightBytes: 100 }],
          loraAuthorAccountId: "acct_author",
          loraRoyaltyBps: SWARM_USD_MAX_AUTHOR_ROYALTY_BPS + 1,
          promptTokens: 1_000,
          cachedTokens: 0,
          completionTokens: 200,
          totalBuyerDebitMicros: 10_000,
          verdict: "pass"
        })
        .pipe(Effect.flip)
      expect(royaltyErr.code).toBe("royalty_cap_exceeded")

      const poorErr = yield* settler
        .settleTurn({
          receiptId: "rcpt_poor",
          buyerAccountId: "acct_poor",
          stages: [{ stageIdx: 0, operatorAccountId: "acct_op", weightBytes: 100 }],
          loraRoyaltyBps: 0,
          promptTokens: 1_000,
          cachedTokens: 0,
          completionTokens: 200,
          totalBuyerDebitMicros: 10_000,
          verdict: "pass"
        })
        .pipe(Effect.flip)
      expect(poorErr.code).toBe("insufficient_credits")
    })
  )
})
