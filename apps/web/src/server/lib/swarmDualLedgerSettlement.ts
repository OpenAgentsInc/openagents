/**
 * Live v1.0 USD-Only Swarm Dual-Ledger Settlement (`OO-17` / `#14663`).
 *
 * Enforces exact integer USD-micro N-leg conservation mirroring the `#authority`
 * Coax policy in `runtime/pay/usd-credit-policy.coax` (`openagents.pay.usd-credit.v1`):
 *   - `totalBuyerDebitMicros === sum(stageWorkerMicros[0..k-1]) + coordinatorMicros + validatorMicros + loraAuthorMicros + platformFeeMicros`
 *   - Deterministic integer remainder dust assigned to `stage_0`
 *   - Surgical LoRA author royalty strictly capped at `<= 2500 bps` (25%)
 *   - At-most-once idempotency per `(receiptId, role, stageIdx)` and buyer debit key
 *   - Verdict gating: `"pass"` / `"skipped"` settle all legs; `"strike"` withholds
 *     worker, coordinator, author, and platform legs back to the buyer while still
 *     paying the honest validator leg that caught the fraud.
 *
 * Strictly USD-only v1 contract.
 * Strict Effect v4 (zero `console.*`, zero `Date.now()`, zero `*Unsafe`, zero `new Promise`).
 */
import { Clock, Data, Effect, Ref, Semaphore } from "effect"
import * as Schema from "effect/Schema"
import {
  computeInferenceCostMicros,
  formatUsdCredits,
  type CreditLedgerEntrySnapshot
} from "@openagentsinc/shared/credits.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type { CreditLedgerServiceApi } from "../CreditLedgerService.ts"

export const SWARM_USD_SPLIT_SCHEMA = "openagents.pay.usd-credit.v1" as const
export const SWARM_USD_MAX_STAGES = 8 as const
export const SWARM_USD_MAX_MICROS = 2_100_000_000_000_000 as const
export const SWARM_USD_MAX_AUTHOR_ROYALTY_BPS = 2500 as const
export const SWARM_USD_BPS_DENOM = 10_000 as const
export const SWARM_USD_DEFAULT_VALIDATOR_BPS = 500 as const
export const SWARM_USD_DEFAULT_COORDINATOR_BPS = 500 as const
export const SWARM_USD_DEFAULT_PLATFORM_BPS = 1000 as const
export const SWARM_EARNING_GRANT_TTL_MS = 365 * 24 * 60 * 60 * 1000

export const SWARM_SETTLEMENT_VERDICTS = ["pass", "skipped", "strike"] as const
export const SwarmSettlementVerdictSchema = Schema.Literals(SWARM_SETTLEMENT_VERDICTS)
export type SwarmSettlementVerdict = typeof SwarmSettlementVerdictSchema.Type

export const SWARM_SETTLEMENT_ROLES = [
  "worker",
  "coordinator",
  "validator",
  "lora_author",
  "platform"
] as const
export const SwarmSettlementRoleSchema = Schema.Literals(SWARM_SETTLEMENT_ROLES)
export type SwarmSettlementRole = typeof SwarmSettlementRoleSchema.Type

export const SwarmStageSettlementShareSchema = Schema.Struct({
  stageIdx: Schema.Number,
  operatorAccountId: Schema.String,
  pylonId: Schema.optional(Schema.String),
  weightBytes: Schema.Number,
  kvBytes: Schema.optional(Schema.Number)
})
export interface SwarmStageSettlementShare {
  readonly stageIdx: number
  readonly operatorAccountId: string
  readonly pylonId?: string | undefined
  readonly weightBytes: number
  readonly kvBytes?: number | undefined
}

export const SwarmTurnSettlementInputSchema = Schema.Struct({
  receiptId: Schema.String,
  buyerAccountId: Schema.String,
  buyerTeamId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  stages: Schema.Array(SwarmStageSettlementShareSchema),
  coordinatorAccountId: Schema.optional(Schema.String),
  coordinatorBps: Schema.optional(Schema.Number),
  validatorAccountId: Schema.optional(Schema.String),
  validatorBps: Schema.optional(Schema.Number),
  loraAuthorAccountId: Schema.optional(Schema.String),
  loraRoyaltyBps: Schema.Number,
  platformFeeBps: Schema.optional(Schema.Number),
  promptTokens: Schema.Number,
  cachedTokens: Schema.Number,
  completionTokens: Schema.Number,
  totalBuyerDebitMicros: Schema.optional(Schema.Number),
  verdict: SwarmSettlementVerdictSchema,
  conversationId: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String)
})
export interface SwarmTurnSettlementInput {
  readonly receiptId: string
  readonly buyerAccountId: string
  readonly buyerTeamId?: string | undefined
  readonly model?: string | undefined
  readonly stages: ReadonlyArray<SwarmStageSettlementShare>
  readonly coordinatorAccountId?: string | undefined
  readonly coordinatorBps?: number | undefined
  readonly validatorAccountId?: string | undefined
  readonly validatorBps?: number | undefined
  readonly loraAuthorAccountId?: string | undefined
  readonly loraRoyaltyBps: number
  readonly platformFeeBps?: number | undefined
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly completionTokens: number
  readonly totalBuyerDebitMicros?: number | undefined
  readonly verdict: SwarmSettlementVerdict
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
}

export interface SwarmUsdSplitPlan {
  readonly schema: typeof SWARM_USD_SPLIT_SCHEMA
  readonly totalBuyerDebitMicros: number
  readonly effectiveBuyerDebitMicros: number
  readonly buyerRefundMicros: number
  readonly remainderDustMicros: number
  readonly stageWorkerMicros: ReadonlyArray<number>
  readonly coordinatorMicros: number
  readonly validatorMicros: number
  readonly loraAuthorMicros: number
  readonly platformFeeMicros: number
  readonly conserved: boolean
}

export type SwarmSettlementLegStatus =
  | "credited"
  | "already_credited"
  | "withheld"
  | "retained_platform"

export interface SwarmSettlementLeg {
  readonly legKey: string
  readonly role: SwarmSettlementRole
  readonly stageIdx: number
  readonly recipientAccountId: string | null
  readonly allocatedMicros: number
  readonly paidMicros: number
  readonly withheldMicros: number
  readonly status: SwarmSettlementLegStatus
}

export interface SwarmTurnSettlementResult {
  readonly ok: boolean
  readonly idempotentReplay: boolean
  readonly receiptId: string
  readonly verdict: SwarmSettlementVerdict
  readonly buyerAccountId: string
  readonly buyerDebitedMicros: number
  readonly buyerBalanceAfterMicros: number
  readonly buyerBalanceFormatted: string
  readonly plan: SwarmUsdSplitPlan
  readonly legs: ReadonlyArray<SwarmSettlementLeg>
  readonly totalCreditedMicros: number
  readonly totalWithheldMicros: number
  readonly settledAtMs: number
}

export interface SwarmAccountEarningsSummary {
  readonly accountId: string
  readonly totalEarnedMicros: number
  readonly totalEarnedFormatted: string
  readonly workerEarnedMicros: number
  readonly workerEarnedFormatted: string
  readonly validatorEarnedMicros: number
  readonly validatorEarnedFormatted: string
  readonly loraAuthorEarnedMicros: number
  readonly loraAuthorEarnedFormatted: string
  readonly coordinatorEarnedMicros: number
  readonly coordinatorEarnedFormatted: string
  readonly settledLegsCount: number
  readonly strikeWithheldCount: number
}

export type SwarmSettlementErrorCode =
  | "invalid_input"
  | "royalty_cap_exceeded"
  | "conservation_error"
  | "insufficient_credits"
  | "ledger_unavailable"

export class SwarmDualLedgerSettlementError extends Data.TaggedError(
  "SwarmDualLedgerSettlementError"
)<{
  readonly code: SwarmSettlementErrorCode
  readonly status: number
  readonly message: string
}> {}

const isSafeNonNegInt = (n: number): boolean =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0

const mulDivFloor = (a: number, b: number, d: number): number =>
  Number((BigInt(a) * BigInt(b)) / BigInt(d))

export const swarmLegGrantId = (
  receiptId: string,
  role: SwarmSettlementRole,
  stageIdx: number
): string => `swarm:${receiptId}:${role}:${stageIdx}`

export const swarmBuyerDebitKey = (receiptId: string): string => `swarm_debit:${receiptId}`

export const swarmRoleGrantType = (role: SwarmSettlementRole): string => `swarm_payout_${role}`

export const swarmRoleLedgerReason = (
  role: SwarmSettlementRole,
  receiptId: string,
  stageIdx: number
): string =>
  role === "worker"
    ? `swarm_worker_stage_${stageIdx}:${receiptId}`
    : `swarm_${role}_payout:${receiptId}`

/**
 * Pure exact integer USD-micro N-leg split computation matching
 * `runtime/pay/usd-credit-policy.coax` (`usd_compute_swarm_split` + `usd_settle_swarm_verdict`).
 */
export const computeSwarmUsdSplitPlan = (
  input: SwarmTurnSettlementInput
): Effect.Effect<SwarmUsdSplitPlan, SwarmDualLedgerSettlementError> =>
  Effect.gen(function*() {
    const receiptId = input.receiptId.trim()
    const buyerAccountId = input.buyerAccountId.trim()
    if (receiptId.length === 0 || receiptId.length > 128) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "receiptId must be 1–128 non-empty characters."
        })
      )
    }
    if (buyerAccountId.length === 0) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "buyerAccountId is required."
        })
      )
    }
    if (input.stages.length < 1 || input.stages.length > SWARM_USD_MAX_STAGES) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: `stages must contain between 1 and ${SWARM_USD_MAX_STAGES} stage entries.`
        })
      )
    }
    if (
      !isSafeNonNegInt(input.promptTokens) ||
      !isSafeNonNegInt(input.cachedTokens) ||
      !isSafeNonNegInt(input.completionTokens) ||
      input.cachedTokens > input.promptTokens
    ) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "Token counts must be non-negative safe integers with cachedTokens <= promptTokens."
        })
      )
    }

    const loraRoyaltyBps = input.loraRoyaltyBps
    if (
      !isSafeNonNegInt(loraRoyaltyBps) ||
      loraRoyaltyBps > SWARM_USD_MAX_AUTHOR_ROYALTY_BPS
    ) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "royalty_cap_exceeded",
          status: 400,
          message: `loraRoyaltyBps must be an integer between 0 and ${SWARM_USD_MAX_AUTHOR_ROYALTY_BPS}.`
        })
      )
    }

    const loraAuthorId = (input.loraAuthorAccountId ?? "").trim()
    if (loraRoyaltyBps > 0 && loraAuthorId.length === 0) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "loraAuthorAccountId is required when loraRoyaltyBps > 0."
        })
      )
    }

    const validatorId = (input.validatorAccountId ?? "").trim()
    const validatorBps =
      validatorId.length > 0
        ? (input.validatorBps ?? SWARM_USD_DEFAULT_VALIDATOR_BPS)
        : (input.validatorBps ?? 0)
    if (!isSafeNonNegInt(validatorBps) || validatorBps >= SWARM_USD_BPS_DENOM) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "validatorBps must be a non-negative integer below 10000."
        })
      )
    }
    if (validatorBps > 0 && validatorId.length === 0) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "validatorAccountId is required when validatorBps > 0."
        })
      )
    }

    const coordinatorId = (input.coordinatorAccountId ?? "").trim()
    const coordinatorBps =
      coordinatorId.length > 0
        ? (input.coordinatorBps ?? SWARM_USD_DEFAULT_COORDINATOR_BPS)
        : (input.coordinatorBps ?? 0)
    if (!isSafeNonNegInt(coordinatorBps) || coordinatorBps >= SWARM_USD_BPS_DENOM) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "coordinatorBps must be a non-negative integer below 10000."
        })
      )
    }
    if (coordinatorBps > 0 && coordinatorId.length === 0) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "coordinatorAccountId is required when coordinatorBps > 0."
        })
      )
    }

    const platformFeeBps = input.platformFeeBps ?? SWARM_USD_DEFAULT_PLATFORM_BPS
    if (!isSafeNonNegInt(platformFeeBps) || platformFeeBps >= SWARM_USD_BPS_DENOM) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "platformFeeBps must be a non-negative integer below 10000."
        })
      )
    }

    if (coordinatorBps + validatorBps + loraRoyaltyBps + platformFeeBps >= SWARM_USD_BPS_DENOM) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "Fixed split basis points must leave a positive worker pool (< 10000 bps total)."
        })
      )
    }

    const computedTotal =
      input.totalBuyerDebitMicros !== undefined
        ? input.totalBuyerDebitMicros
        : computeInferenceCostMicros({
            model: input.model ?? "openagents/pq4a",
            inputTokens: input.promptTokens,
            outputTokens: input.completionTokens,
            cachedInputTokens: input.cachedTokens
          })

    if (
      !isSafeNonNegInt(computedTotal) ||
      computedTotal <= 0 ||
      computedTotal > SWARM_USD_MAX_MICROS
    ) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "totalBuyerDebitMicros must be a positive integer within USD credit bounds."
        })
      )
    }

    const seenStageIdx = new Set<number>()
    const loads: Array<number> = []
    let totalLoad = 0n
    for (const stage of input.stages) {
      if (
        !isSafeNonNegInt(stage.stageIdx) ||
        stage.stageIdx >= SWARM_USD_MAX_STAGES ||
        seenStageIdx.has(stage.stageIdx)
      ) {
        return yield* Effect.fail(
          new SwarmDualLedgerSettlementError({
            code: "invalid_input",
            status: 400,
            message: `Invalid or duplicate stageIdx ${String(stage.stageIdx)}.`
          })
        )
      }
      seenStageIdx.add(stage.stageIdx)
      if (stage.operatorAccountId.trim().length === 0) {
        return yield* Effect.fail(
          new SwarmDualLedgerSettlementError({
            code: "invalid_input",
            status: 400,
            message: `Stage ${String(stage.stageIdx)} requires non-empty operatorAccountId.`
          })
        )
      }
      const w = stage.weightBytes
      const kv = stage.kvBytes ?? 0
      if (!isSafeNonNegInt(w) || !isSafeNonNegInt(kv) || w + kv <= 0) {
        return yield* Effect.fail(
          new SwarmDualLedgerSettlementError({
            code: "invalid_input",
            status: 400,
            message: `Stage ${String(stage.stageIdx)} must have non-negative weightBytes/kvBytes with positive sum.`
          })
        )
      }
      const load = w + kv
      loads.push(load)
      totalLoad += BigInt(load)
    }

    const coordinatorMicros = mulDivFloor(computedTotal, coordinatorBps, SWARM_USD_BPS_DENOM)
    const validatorMicros = mulDivFloor(computedTotal, validatorBps, SWARM_USD_BPS_DENOM)
    const loraAuthorMicros = mulDivFloor(computedTotal, loraRoyaltyBps, SWARM_USD_BPS_DENOM)
    const platformFeeMicros = mulDivFloor(computedTotal, platformFeeBps, SWARM_USD_BPS_DENOM)
    const fixedTotal = coordinatorMicros + validatorMicros + loraAuthorMicros + platformFeeMicros
    const workerPool = computedTotal - fixedTotal
    if (workerPool <= 0) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "invalid_input",
          status: 400,
          message: "Fixed allocations leave zero USD micros for stage workers."
        })
      )
    }

    const stageWorkerMicros: Array<number> = []
    let allocatedWorkers = 0
    for (const load of loads) {
      const share = Number((BigInt(workerPool) * BigInt(load)) / totalLoad)
      stageWorkerMicros.push(share)
      allocatedWorkers += share
    }
    const remainderDustMicros = workerPool - allocatedWorkers
    const stage0Base = stageWorkerMicros[0] ?? 0
    stageWorkerMicros[0] = stage0Base + remainderDustMicros

    const sumStages = stageWorkerMicros.reduce((acc, v) => acc + v, 0)
    const conserved =
      remainderDustMicros >= 0 &&
      sumStages + coordinatorMicros + validatorMicros + loraAuthorMicros + platformFeeMicros ===
        computedTotal

    if (!conserved) {
      return yield* Effect.fail(
        new SwarmDualLedgerSettlementError({
          code: "conservation_error",
          status: 500,
          message: "USD-micro swarm split failed exact integer conservation check."
        })
      )
    }

    const effectiveBuyerDebitMicros =
      input.verdict === "strike" ? validatorMicros : computedTotal
    const buyerRefundMicros = computedTotal - effectiveBuyerDebitMicros

    return {
      schema: SWARM_USD_SPLIT_SCHEMA,
      totalBuyerDebitMicros: computedTotal,
      effectiveBuyerDebitMicros,
      buyerRefundMicros,
      remainderDustMicros,
      stageWorkerMicros,
      coordinatorMicros,
      validatorMicros,
      loraAuthorMicros,
      platformFeeMicros,
      conserved
    }
  })

export const verifySwarmUsdPlanConservation = (plan: SwarmUsdSplitPlan): boolean => {
  if (plan.totalBuyerDebitMicros <= 0 || plan.remainderDustMicros < 0) return false
  if (
    plan.coordinatorMicros < 0 ||
    plan.validatorMicros < 0 ||
    plan.loraAuthorMicros < 0 ||
    plan.platformFeeMicros < 0
  ) {
    return false
  }
  let sum =
    plan.coordinatorMicros +
    plan.validatorMicros +
    plan.loraAuthorMicros +
    plan.platformFeeMicros
  for (const w of plan.stageWorkerMicros) {
    if (w < 0) return false
    sum += w
  }
  return (
    sum === plan.totalBuyerDebitMicros &&
    plan.effectiveBuyerDebitMicros + plan.buyerRefundMicros === plan.totalBuyerDebitMicros
  )
}

interface SwarmDualLedgerState {
  readonly settledByReceiptId: ReadonlyMap<string, SwarmTurnSettlementResult>
  readonly strikeWithheldByAccount: ReadonlyMap<string, number>
}

export interface SwarmDualLedgerSettler {
  readonly settleTurn: (
    input: SwarmTurnSettlementInput
  ) => Effect.Effect<SwarmTurnSettlementResult, SwarmDualLedgerSettlementError>
  readonly getAccountEarningsSummary: (
    accountId: string
  ) => Effect.Effect<SwarmAccountEarningsSummary>
}

const classifySwarmGrantRole = (entry: CreditLedgerEntrySnapshot): SwarmSettlementRole | null => {
  if (entry.kind !== "grant") return null
  const grantId = entry.grantId ?? ""
  if (!grantId.startsWith("swarm:")) return null
  const reason = entry.reason
  if (reason.startsWith("swarm_worker_")) return "worker"
  if (reason.startsWith("swarm_validator_")) return "validator"
  if (reason.startsWith("swarm_lora_author_")) return "lora_author"
  if (reason.startsWith("swarm_coordinator_")) return "coordinator"
  return null
}

export interface SwarmDualLedgerSettlerOptions {
  readonly convexAdmin?: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
}

interface ConvexAtomicSettlementDoc {
  readonly receiptId: string
  readonly verdict: SwarmSettlementVerdict
  readonly buyerAccountId: string
  readonly buyerDebitedMicros: number
  readonly buyerBalanceAfterMicros: number
  readonly plan: SwarmUsdSplitPlan
  readonly legs: ReadonlyArray<SwarmSettlementLeg>
  readonly totalCreditedMicros: number
  readonly totalWithheldMicros: number
  readonly settledAtMs: number
}

interface ConvexAtomicSettlementOutcome {
  readonly ok: boolean
  readonly idempotentReplay: boolean
  readonly code?: string | undefined
  readonly message?: string | undefined
  readonly settlement: ConvexAtomicSettlementDoc | null
}

/**
 * Creates a live Effect v4 USD-only dual-ledger swarm settler backed by
 * `mesh:settleSwarmTurnAtomicInternal` when `convexAdmin` is provided, with
 * deterministic in-memory fallback for isolated unit tests.
 */
export const makeSwarmDualLedgerSettler = (
  creditLedger: CreditLedgerServiceApi,
  opts?: SwarmDualLedgerSettlerOptions
): Effect.Effect<SwarmDualLedgerSettler> =>
  Effect.gen(function*() {
    const convexAdmin = opts?.convexAdmin
    const lock = yield* Semaphore.make(1)
    const stateRef = yield* Ref.make<SwarmDualLedgerState>({
      settledByReceiptId: new Map(),
      strikeWithheldByAccount: new Map()
    })

    const settleTurn = Effect.fn("SwarmDualLedgerSettlement.settleTurn")(function*(
      input: SwarmTurnSettlementInput
    ) {
      const plan = yield* computeSwarmUsdSplitPlan(input)
      const receiptId = input.receiptId.trim()
      const buyerAccountId = input.buyerAccountId.trim()

      if (convexAdmin) {
        const nowMs = yield* Clock.currentTimeMillis
        const debitKey = swarmBuyerDebitKey(receiptId)
        const expiresAtMs = nowMs + SWARM_EARNING_GRANT_TTL_MS
        const grantLegs: Array<{
          readonly legKey: string
          readonly role: SwarmSettlementRole
          readonly stageIdx: number
          readonly recipientAccountId: string | null
          readonly allocatedMicros: number
          readonly isWithheld: boolean
          readonly grantType: string
          readonly reason: string
          readonly expiresAtMs: number
        }> = []

        const pushLeg = (
          role: SwarmSettlementRole,
          stageIdx: number,
          recipientAccountId: string | null,
          allocatedMicros: number
        ) => {
          if (allocatedMicros <= 0) return
          const legKey = swarmLegGrantId(receiptId, role, stageIdx)
          const isWithheld = input.verdict === "strike" && role !== "validator"
          grantLegs.push({
            legKey,
            role,
            stageIdx,
            recipientAccountId,
            allocatedMicros,
            isWithheld,
            grantType: swarmRoleGrantType(role),
            reason: swarmRoleLedgerReason(role, receiptId, stageIdx),
            expiresAtMs
          })
        }

        for (const [i, stage] of input.stages.entries()) {
          pushLeg("worker", stage.stageIdx, stage.operatorAccountId.trim(), plan.stageWorkerMicros[i] ?? 0)
        }
        if (plan.coordinatorMicros > 0) {
          pushLeg("coordinator", 0, (input.coordinatorAccountId ?? "").trim() || null, plan.coordinatorMicros)
        }
        if (plan.validatorMicros > 0) {
          pushLeg("validator", 0, (input.validatorAccountId ?? "").trim() || null, plan.validatorMicros)
        }
        if (plan.loraAuthorMicros > 0) {
          pushLeg("lora_author", 0, (input.loraAuthorAccountId ?? "").trim() || null, plan.loraAuthorMicros)
        }
        if (plan.platformFeeMicros > 0) {
          pushLeg("platform", 0, null, plan.platformFeeMicros)
        }

        const atomicRes = yield* convexAdmin
          .mutation<ConvexAtomicSettlementOutcome>("mesh:settleSwarmTurnAtomicInternal", {
            receiptId,
            verdict: input.verdict,
            buyerAccountId,
            ...(input.buyerTeamId !== undefined ? { buyerTeamId: input.buyerTeamId } : {}),
            enforceBalance: creditLedger.enforceBalance,
            totalBuyerDebitMicros: plan.effectiveBuyerDebitMicros,
            debitReason:
              input.verdict === "strike"
                ? `swarm_strike_validator_fee:${receiptId}`
                : `swarm_inference_turn:${receiptId}`,
            model: input.model ?? "openagents/pq4a",
            ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
            turnId: input.turnId ?? debitKey,
            stopReason: input.verdict === "strike" ? "strike_refunded" : "stop",
            inputTokens: input.promptTokens,
            outputTokens: input.completionTokens,
            cachedTokens: input.cachedTokens,
            plan: {
              ...plan,
              stageWorkerMicros: [...plan.stageWorkerMicros]
            },
            grantLegs,
            nowMs
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new SwarmDualLedgerSettlementError({
                  code: "ledger_unavailable",
                  status: 503,
                  message: `Atomic swarm settlement mutation failed: ${String(err)}`
                })
            )
          )

        if (!atomicRes.ok || atomicRes.settlement === null) {
          const isInsufficient = atomicRes.code === "insufficient_credits"
          return yield* Effect.fail(
            new SwarmDualLedgerSettlementError({
              code: isInsufficient ? "insufficient_credits" : "ledger_unavailable",
              status: isInsufficient ? 402 : 503,
              message:
                atomicRes.message ??
                (isInsufficient
                  ? "Insufficient USD credit balance for swarm turn settlement."
                  : "Failed to persist atomic swarm turn settlement.")
            })
          )
        }

        const doc = atomicRes.settlement
        return {
          ok: true,
          idempotentReplay: atomicRes.idempotentReplay,
          receiptId: doc.receiptId,
          verdict: doc.verdict,
          buyerAccountId: doc.buyerAccountId,
          buyerDebitedMicros: doc.buyerDebitedMicros,
          buyerBalanceAfterMicros: doc.buyerBalanceAfterMicros,
          buyerBalanceFormatted: formatUsdCredits(doc.buyerBalanceAfterMicros),
          plan: doc.plan,
          legs: doc.legs,
          totalCreditedMicros: doc.totalCreditedMicros,
          totalWithheldMicros: doc.totalWithheldMicros,
          settledAtMs: doc.settledAtMs
        } satisfies SwarmTurnSettlementResult
      }

      return yield* lock.withPermits(1)(
        Effect.gen(function*() {
          const cur = yield* Ref.get(stateRef)
          const prior = cur.settledByReceiptId.get(receiptId)
          if (prior !== undefined) {
            return { ...prior, idempotentReplay: true }
          }

          const grantCredits = creditLedger.grantCredits
          if (!grantCredits) {
            return yield* Effect.fail(
              new SwarmDualLedgerSettlementError({
                code: "ledger_unavailable",
                status: 503,
                message: "CreditLedgerService.grantCredits is unavailable."
              })
            )
          }

          const nowMs = yield* Clock.currentTimeMillis
          const debitKey = swarmBuyerDebitKey(receiptId)

          // Verify buyer has sufficient USD credit balance before debiting when enforced
          const buyerBefore = yield* creditLedger.getAccountSummary(buyerAccountId, nowMs)
          if (
            creditLedger.enforceBalance &&
            plan.effectiveBuyerDebitMicros > 0 &&
            buyerBefore.balanceUsdMicros < plan.effectiveBuyerDebitMicros
          ) {
            return yield* Effect.fail(
              new SwarmDualLedgerSettlementError({
                code: "insufficient_credits",
                status: 402,
                message: `Insufficient USD credit balance (${formatUsdCredits(buyerBefore.balanceUsdMicros)}) for swarm turn settlement (${formatUsdCredits(plan.effectiveBuyerDebitMicros)}).`
              })
            )
          }

          let buyerDebitedMicros = 0
          let buyerBalanceAfterMicros = buyerBefore.balanceUsdMicros
          if (plan.effectiveBuyerDebitMicros > 0) {
            const debitRes = yield* creditLedger.deduct({
              accountId: buyerAccountId,
              teamId: input.buyerTeamId,
              amountMicros: plan.effectiveBuyerDebitMicros,
              reason:
                input.verdict === "strike"
                  ? `swarm_strike_validator_fee:${receiptId}`
                  : `swarm_inference_turn:${receiptId}`,
              nowMs,
              model: input.model ?? "openagents/pq4a",
              conversationId: input.conversationId,
              turnId: input.turnId ?? debitKey,
              idempotencyKey: debitKey,
              stopReason: input.verdict === "strike" ? "strike_refunded" : "stop",
              inputTokens: input.promptTokens,
              outputTokens: input.completionTokens,
              cachedTokens: input.cachedTokens
            })
            if (!debitRes.ok) {
              return yield* Effect.fail(
                new SwarmDualLedgerSettlementError({
                  code: "ledger_unavailable",
                  status: 503,
                  message: "Failed to debit buyer USD credits for swarm settlement."
                })
              )
            }
            if (
              !debitRes.alreadyDeducted &&
              creditLedger.enforceBalance &&
              debitRes.deductedMicros < plan.effectiveBuyerDebitMicros
            ) {
              return yield* Effect.fail(
                new SwarmDualLedgerSettlementError({
                  code: "insufficient_credits",
                  status: 402,
                  message: "Buyer USD credits could not cover full swarm settlement debit."
                })
              )
            }
            buyerDebitedMicros = debitRes.deductedMicros
            buyerBalanceAfterMicros = debitRes.balanceUsdMicros
          }

          const legs: Array<SwarmSettlementLeg> = []
          const nextWithheldCounts = new Map(cur.strikeWithheldByAccount)
          let totalCreditedMicros = 0
          let totalWithheldMicros = 0
          const expiresAtMs = nowMs + SWARM_EARNING_GRANT_TTL_MS

          const settleRecipientLeg = (
            role: SwarmSettlementRole,
            stageIdx: number,
            recipientAccountId: string | null,
            allocatedMicros: number
          ) =>
            Effect.gen(function*() {
              if (allocatedMicros <= 0) return
              const legKey = swarmLegGrantId(receiptId, role, stageIdx)
              const isStrikeWithheld = input.verdict === "strike" && role !== "validator"

              if (isStrikeWithheld) {
                totalWithheldMicros += allocatedMicros
                if (recipientAccountId !== null) {
                  nextWithheldCounts.set(
                    recipientAccountId,
                    (nextWithheldCounts.get(recipientAccountId) ?? 0) + 1
                  )
                }
                legs.push({
                  legKey,
                  role,
                  stageIdx,
                  recipientAccountId,
                  allocatedMicros,
                  paidMicros: 0,
                  withheldMicros: allocatedMicros,
                  status: "withheld"
                })
                return
              }

              if (role === "platform" || recipientAccountId === null) {
                legs.push({
                  legKey,
                  role: "platform",
                  stageIdx: 0,
                  recipientAccountId: null,
                  allocatedMicros,
                  paidMicros: allocatedMicros,
                  withheldMicros: 0,
                  status: "retained_platform"
                })
                return
              }

              const granted = yield* grantCredits({
                accountId: recipientAccountId,
                grantId: legKey,
                amountMicros: allocatedMicros,
                expiresAtMs,
                grantType: swarmRoleGrantType(role),
                reason: swarmRoleLedgerReason(role, receiptId, stageIdx),
                nowMs
              })
              if (!granted.ok) {
                return yield* Effect.fail(
                  new SwarmDualLedgerSettlementError({
                    code: "ledger_unavailable",
                    status: 503,
                    message: `Failed to credit ${role} leg (${legKey}) for ${recipientAccountId}.`
                  })
                )
              }
              totalCreditedMicros += allocatedMicros
              legs.push({
                legKey,
                role,
                stageIdx,
                recipientAccountId,
                allocatedMicros,
                paidMicros: allocatedMicros,
                withheldMicros: 0,
                status: granted.alreadyGranted ? "already_credited" : "credited"
              })
            })

          for (const [i, stage] of input.stages.entries()) {
            const stageMicros = plan.stageWorkerMicros[i] ?? 0
            yield* settleRecipientLeg(
              "worker",
              stage.stageIdx,
              stage.operatorAccountId.trim(),
              stageMicros
            )
          }

          if (plan.coordinatorMicros > 0) {
            yield* settleRecipientLeg(
              "coordinator",
              0,
              (input.coordinatorAccountId ?? "").trim() || null,
              plan.coordinatorMicros
            )
          }
          if (plan.validatorMicros > 0) {
            yield* settleRecipientLeg(
              "validator",
              0,
              (input.validatorAccountId ?? "").trim() || null,
              plan.validatorMicros
            )
          }
          if (plan.loraAuthorMicros > 0) {
            yield* settleRecipientLeg(
              "lora_author",
              0,
              (input.loraAuthorAccountId ?? "").trim() || null,
              plan.loraAuthorMicros
            )
          }
          if (plan.platformFeeMicros > 0) {
            yield* settleRecipientLeg("platform", 0, null, plan.platformFeeMicros)
          }

          const result: SwarmTurnSettlementResult = {
            ok: true,
            idempotentReplay: false,
            receiptId,
            verdict: input.verdict,
            buyerAccountId,
            buyerDebitedMicros,
            buyerBalanceAfterMicros,
            buyerBalanceFormatted: formatUsdCredits(buyerBalanceAfterMicros),
            plan,
            legs,
            totalCreditedMicros,
            totalWithheldMicros,
            settledAtMs: nowMs
          }

          const nextMap = new Map(cur.settledByReceiptId)
          nextMap.set(receiptId, result)
          yield* Ref.set(stateRef, {
            settledByReceiptId: nextMap,
            strikeWithheldByAccount: nextWithheldCounts
          })
          return result
        })
      )
    })

    const getAccountEarningsSummary = Effect.fn(
      "SwarmDualLedgerSettlement.getAccountEarningsSummary"
    )(function*(accountId: string) {
      const cleanAccount = accountId.trim()
      const [page, state, convexWithheld] = yield* Effect.all([
        creditLedger.listLedgerEntries(cleanAccount, { limit: 200 }),
        Ref.get(stateRef),
        convexAdmin
          ? convexAdmin
              .query<{ readonly accountId: string; readonly withheldCount: number }>(
                "mesh:getSwarmWithheldCountInternal",
                { accountId: cleanAccount }
              )
              .pipe(
                Effect.map((r) => r.withheldCount),
                Effect.orElseSucceed(() => 0)
              )
          : Effect.succeed<number | null>(null)
      ])
      let workerEarnedMicros = 0
      let validatorEarnedMicros = 0
      let loraAuthorEarnedMicros = 0
      let coordinatorEarnedMicros = 0
      let settledLegsCount = 0

      for (const entry of page.entries) {
        const role = classifySwarmGrantRole(entry)
        if (role === null) continue
        settledLegsCount += 1
        if (role === "worker") workerEarnedMicros += entry.amountMicros
        else if (role === "validator") validatorEarnedMicros += entry.amountMicros
        else if (role === "lora_author") loraAuthorEarnedMicros += entry.amountMicros
        else if (role === "coordinator") coordinatorEarnedMicros += entry.amountMicros
      }

      const totalEarnedMicros =
        workerEarnedMicros + validatorEarnedMicros + loraAuthorEarnedMicros + coordinatorEarnedMicros

      return {
        accountId: cleanAccount,
        totalEarnedMicros,
        totalEarnedFormatted: formatUsdCredits(totalEarnedMicros),
        workerEarnedMicros,
        workerEarnedFormatted: formatUsdCredits(workerEarnedMicros),
        validatorEarnedMicros,
        validatorEarnedFormatted: formatUsdCredits(validatorEarnedMicros),
        loraAuthorEarnedMicros,
        loraAuthorEarnedFormatted: formatUsdCredits(loraAuthorEarnedMicros),
        coordinatorEarnedMicros,
        coordinatorEarnedFormatted: formatUsdCredits(coordinatorEarnedMicros),
        settledLegsCount,
        strikeWithheldCount:
          convexWithheld !== null
            ? convexWithheld
            : (state.strikeWithheldByAccount.get(cleanAccount) ?? 0)
      } satisfies SwarmAccountEarningsSummary
    })

    return {
      settleTurn,
      getAccountEarningsSummary
    } satisfies SwarmDualLedgerSettler
  })
