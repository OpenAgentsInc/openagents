// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — TB 4.1 R1 Canary-8 SPRT & ReAnchor Calibration, #14609 D5)
/**
 * TB 4.1 `R1` `Canary-8` Wald SPRT Early-Futility Calibration & Stage-1 Fast-Judge ReAnchor Fitter
 * (`packages/shared/src/tb-sprt-calibration.ts`).
 *
 * Implements (`evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §4 & §4.1, Issue #14609 D5):
 *   1. Exact Wald Sequential Probability Ratio Test (SPRT) log-likelihood ratio tracking over
 *      paired `(Champion, Candidate)` discordant outcomes (`n01` rescues vs `n10` regressions):
 *        LLR_k = n01 * ln(theta1 / theta0) + n10 * ln((1 - theta1) / (1 - theta0))
 *        Futility boundary B = ln(alpha / (1 - beta))  -> guarantees P(false reject | H1) <= alpha (<= 0.05)
 *        Advance boundary  A = ln((1 - alpha) / beta)
 *      Note: for canonical symmetric `(theta0 = 0.25, theta1 = 0.75, alpha = 0.05, beta = 0.10)`,
 *      `LLR_k <= B` reduces mathematically to `n10 - n01 >= 3`, matching Spec §4's Canary-8 rule
 *      while generalizing cleanly to arbitrary asymmetric hypotheses and budgets.
 *   2. ReAnchor + pinned `BinnedCalibrationMapV1` calibration of the TB 4.1 Stage-1 fast-judge
 *      escalation cutoff (`judge.cascade.confidence` = `tau`) on a group-grouped 80/20 split.
 *   3. Deterministic SplitMix64 Monte Carlo simulator + paired replay evaluator proving that
 *      SPRT early futility + calibrated Stage-1 cascade cuts wasted Docker rollouts while keeping
 *      false-rejection power strictly below `alpha <= 0.05` on true champion wins.
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import { Schema } from "effect"
import {
  CALIBRATION_DEFAULT_ECE_BINS,
  CALIBRATION_MIN_SAMPLES_FLOOR,
  applyCalibrationMap,
  computeBrierScore,
  computeEce,
  fitBinnedCalibrationMap,
  type BinaryProbOutcome,
  type BinnedCalibrationMapV1,
  type DecisionTraceRecordV1
} from "./decision-calibration.ts"
import { resolveDecisionThreshold } from "./decision-settings.ts"
import {
  fitReAnchor,
  type FitReAnchorResult,
  type ReAnchorExample
} from "./reanchor.ts"
import { sha256Hex, utf8Compare } from "./sha256.ts"

export const VERIFIER_CASCADE_SCHEMA_ID = "openagents.verifier.cascade.v1" as const
export const DEFAULT_FAST_RESOLUTION_BUDGET_MS = 1_000
const DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR = 0.00079

export const CascadeStage = Schema.Literals([
  "stage0_deterministic",
  "stage1_fast_judgment",
  "stage2_frontier"
])
export type CascadeStage = typeof CascadeStage.Type

export const CascadeVerdict = Schema.Literals([
  "pass",
  "fail",
  "prefer_a",
  "prefer_b",
  "tie"
])
export type CascadeVerdict = typeof CascadeVerdict.Type

export const CascadeDecision = Schema.Struct({
  schema: Schema.Literal(VERIFIER_CASCADE_SCHEMA_ID),
  verdict: CascadeVerdict,
  resolvedStage: CascadeStage,
  escalatedToFrontier: Schema.Boolean,
  confidence: Schema.Number,
  tau: Schema.Number,
  calibratedProbs: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  rawStage1Probs: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  stage1CalibrationApplied: Schema.Boolean,
  stage1CalibrationRefusalReason: Schema.optional(
    Schema.Literals([
      "identity_mismatch",
      "digest_mismatch",
      "insufficient_samples",
      "invalid_bins",
      "invalid_probability"
    ])
  ),
  bidirectionalDebiasedProbability: Schema.optional(Schema.Number),
  bidirectionalPositionBiasDelta: Schema.optional(Schema.Number),
  stage0LatencyMs: Schema.Number,
  stage1LatencyMs: Schema.Number,
  stage2LatencyMs: Schema.Number,
  totalLatencyMs: Schema.Number,
  estimatedCostUsd: Schema.Number,
  resolvedUnder1s: Schema.Boolean,
  reason: Schema.String
})
export type CascadeDecision = typeof CascadeDecision.Type

export const CascadeParetoTelemetry = Schema.Struct({
  totalItems: Schema.Number,
  stage0Count: Schema.Number,
  stage0HitRate: Schema.Number,
  stage1Count: Schema.Number,
  stage1HitRate: Schema.Number,
  stage2Count: Schema.Number,
  stage2HitRate: Schema.Number,
  resolvedUnder1sCount: Schema.Number,
  resolvedUnder1sRate: Schema.Number,
  zeroCostCount: Schema.Number,
  zeroCostRate: Schema.Number,
  cascadeCostUsdPer1000: Schema.Number,
  standaloneFrontierCostUsdPer1000: Schema.Number,
  costSavingsUsdPer1000: Schema.Number,
  costSavingsPct: Schema.Number,
  latencyP50Ms: Schema.Number,
  latencyP95Ms: Schema.Number,
  latencyMeanMs: Schema.Number,
  calibrationRefusalCount: Schema.Number,
  accuracy: Schema.optional(Schema.Number)
})
export type CascadeParetoTelemetry = typeof CascadeParetoTelemetry.Type

const computeSortedPercentile = (sorted: ReadonlyArray<number>, q: number): number => {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))
  return sorted[idx]!
}

export interface SummarizeCascadeParetoOptions {
  readonly standaloneFrontierCostUsdPerItem?: number | undefined
  readonly groundTruthVerdicts?: ReadonlyArray<CascadeVerdict> | undefined
}

export const summarizeCascadeParetoTelemetry = (
  decisions: ReadonlyArray<CascadeDecision>,
  options?: SummarizeCascadeParetoOptions
): CascadeParetoTelemetry => {
  const totalItems = decisions.length
  const standalonePerItem =
    options?.standaloneFrontierCostUsdPerItem ?? DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
  const standaloneFrontierCostUsdPer1000 = standalonePerItem * 1_000

  if (totalItems === 0) {
    return {
      totalItems: 0,
      stage0Count: 0,
      stage0HitRate: 0,
      stage1Count: 0,
      stage1HitRate: 0,
      stage2Count: 0,
      stage2HitRate: 0,
      resolvedUnder1sCount: 0,
      resolvedUnder1sRate: 0,
      zeroCostCount: 0,
      zeroCostRate: 0,
      cascadeCostUsdPer1000: 0,
      standaloneFrontierCostUsdPer1000,
      costSavingsUsdPer1000: standaloneFrontierCostUsdPer1000,
      costSavingsPct: 0,
      latencyP50Ms: 0,
      latencyP95Ms: 0,
      latencyMeanMs: 0,
      calibrationRefusalCount: 0
    }
  }

  let stage0Count = 0
  let stage1Count = 0
  let stage2Count = 0
  let resolvedUnder1sCount = 0
  let zeroCostCount = 0
  let totalCostUsd = 0
  let totalLatencyMs = 0
  let calibrationRefusalCount = 0
  const latencies: Array<number> = []

  for (const d of decisions) {
    if (d.resolvedStage === "stage0_deterministic") stage0Count += 1
    else if (d.resolvedStage === "stage1_fast_judgment") stage1Count += 1
    else stage2Count += 1

    if (d.resolvedUnder1s) resolvedUnder1sCount += 1
    if (d.estimatedCostUsd === 0) zeroCostCount += 1
    if (d.stage1CalibrationRefusalReason !== undefined) calibrationRefusalCount += 1

    totalCostUsd += d.estimatedCostUsd
    totalLatencyMs += d.totalLatencyMs
    latencies.push(d.totalLatencyMs)
  }

  latencies.sort((a, b) => a - b)
  const cascadeCostUsdPer1000 = (totalCostUsd / totalItems) * 1_000
  const costSavingsUsdPer1000 = standaloneFrontierCostUsdPer1000 - cascadeCostUsdPer1000
  const costSavingsPct =
    standaloneFrontierCostUsdPer1000 > 0
      ? (costSavingsUsdPer1000 / standaloneFrontierCostUsdPer1000) * 100
      : 0

  let accuracy: number | undefined
  if (
    options?.groundTruthVerdicts !== undefined &&
    options.groundTruthVerdicts.length === totalItems
  ) {
    let correct = 0
    for (let i = 0; i < totalItems; i++) {
      if (decisions[i]!.verdict === options.groundTruthVerdicts[i]!) {
        correct += 1
      }
    }
    accuracy = correct / totalItems
  }

  return {
    totalItems,
    stage0Count,
    stage0HitRate: stage0Count / totalItems,
    stage1Count,
    stage1HitRate: stage1Count / totalItems,
    stage2Count,
    stage2HitRate: stage2Count / totalItems,
    resolvedUnder1sCount,
    resolvedUnder1sRate: resolvedUnder1sCount / totalItems,
    zeroCostCount,
    zeroCostRate: zeroCostCount / totalItems,
    cascadeCostUsdPer1000,
    standaloneFrontierCostUsdPer1000,
    costSavingsUsdPer1000,
    costSavingsPct,
    latencyP50Ms: computeSortedPercentile(latencies, 0.5),
    latencyP95Ms: computeSortedPercentile(latencies, 0.95),
    latencyMeanMs: totalLatencyMs / totalItems,
    calibrationRefusalCount,
    ...(accuracy !== undefined ? { accuracy } : {})
  }
}

export const TB_SPRT_SCHEMA_ID = "openagents.tb41.sprt.calibration.v1" as const
export const DEFAULT_TB_CANARY8_TASKS = 8
export const DEFAULT_TB_DOCKER_ROLLOUT_MS = 18_000
export const DEFAULT_TB_DOCKER_ROLLOUT_COST_USD = 0.005

// ---------------------------------------------------------------------------
// Effect.Schema Contracts
// ---------------------------------------------------------------------------

export const PairedOutcomeKind = Schema.Literals([
  "rescue",
  "regression",
  "concordant_pass",
  "concordant_fail"
])
export type PairedOutcomeKind = typeof PairedOutcomeKind.Type

export const WaldSprtStepDecision = Schema.Literals([
  "continue",
  "stop_futility",
  "stop_advance",
  "completed"
])
export type WaldSprtStepDecision = typeof WaldSprtStepDecision.Type

export const WaldSprtFinalDecision = Schema.Literals([
  "futility_bailout",
  "early_advance",
  "completed_pass_screen",
  "completed_fail_screen"
])
export type WaldSprtFinalDecision = typeof WaldSprtFinalDecision.Type

export const WaldSprtConfig = Schema.Struct({
  /** Discordant rescue rate under futile/regressing hypothesis H0 (default 0.25). */
  theta0: Schema.Number,
  /** Discordant rescue rate under true champion win hypothesis H1 (default 0.75). */
  theta1: Schema.Number,
  /** Upper bound on false-rejection probability of a true H1 champion win (default 0.05). */
  alpha: Schema.Number,
  /** Upper bound on false-continuation probability of an H0 futile candidate (default 0.10). */
  beta: Schema.Number,
  /** Minimum completed paired tasks before futility bailout may fire (default 3 on Canary-8). */
  minTasksBeforeFutilityStop: Schema.Number,
  /** Total planned tasks in the rung (default 8 for Canary-8). */
  maxTasks: Schema.Number,
  /** Whether hitting the upper advance boundary stops early as an advance win (default false). */
  enableEarlyAdvance: Schema.Boolean,
  /** Net (rescues - regressions) floor required at completion to pass the R1 screen (default 0). */
  minNetGainToPassScreen: Schema.Number
})
export type WaldSprtConfig = typeof WaldSprtConfig.Type

export const DEFAULT_TB_CANARY8_SPRT_CONFIG: WaldSprtConfig = {
  theta0: 0.25,
  theta1: 0.75,
  alpha: 0.05,
  beta: 0.1,
  minTasksBeforeFutilityStop: 3,
  maxTasks: DEFAULT_TB_CANARY8_TASKS,
  enableEarlyAdvance: false,
  minNetGainToPassScreen: 0
}

export const TbPairedTaskOutcome = Schema.Struct({
  taskSlug: Schema.String,
  championPassed: Schema.Boolean,
  candidatePassed: Schema.Boolean
})
export type TbPairedTaskOutcome = typeof TbPairedTaskOutcome.Type

export const WaldSprtBoundaries = Schema.Struct({
  futilityBoundary: Schema.Number,
  advanceBoundary: Schema.Number,
  rescueLlrDelta: Schema.Number,
  regressionLlrDelta: Schema.Number,
  equivalentNetRegressionsForFutility: Schema.Number
})
export type WaldSprtBoundaries = typeof WaldSprtBoundaries.Type

export const WaldSprtStepState = Schema.Struct({
  taskIndex: Schema.Number,
  taskSlug: Schema.String,
  outcomeKind: PairedOutcomeKind,
  rescues: Schema.Number,
  regressions: Schema.Number,
  concordantPasses: Schema.Number,
  concordantFails: Schema.Number,
  llr: Schema.Number,
  futilityBoundary: Schema.Number,
  advanceBoundary: Schema.Number,
  decision: WaldSprtStepDecision
})
export type WaldSprtStepState = typeof WaldSprtStepState.Type

export const WaldSprtRunResult = Schema.Struct({
  schema: Schema.Literal(TB_SPRT_SCHEMA_ID),
  decision: WaldSprtFinalDecision,
  stoppedEarly: Schema.Boolean,
  tasksEvaluated: Schema.Number,
  totalTasksPlanned: Schema.Number,
  dockerRolloutsSaved: Schema.Number,
  dockerRolloutSavingsRate: Schema.Number,
  rescues: Schema.Number,
  regressions: Schema.Number,
  netGain: Schema.Number,
  finalLlr: Schema.Number,
  futilityBoundary: Schema.Number,
  advanceBoundary: Schema.Number,
  exactMcNemarOneSidedP: Schema.Number,
  steps: Schema.Array(WaldSprtStepState)
})
export type WaldSprtRunResult = typeof WaldSprtRunResult.Type

// ---------------------------------------------------------------------------
// Wald SPRT Mathematics & Exact McNemar One-Sided Test
// ---------------------------------------------------------------------------

export const validateWaldSprtConfig = (config: WaldSprtConfig): void => {
  if (!Number.isFinite(config.theta0) || config.theta0 <= 0 || config.theta0 >= 1) {
    throw new Error(`Invalid SPRT theta0 ${String(config.theta0)}: must be in (0, 1)`)
  }
  if (!Number.isFinite(config.theta1) || config.theta1 <= 0 || config.theta1 >= 1) {
    throw new Error(`Invalid SPRT theta1 ${String(config.theta1)}: must be in (0, 1)`)
  }
  if (!(config.theta0 < config.theta1)) {
    throw new Error(
      `Invalid SPRT hypotheses: theta0 (${config.theta0}) must be strictly less than theta1 (${config.theta1})`
    )
  }
  if (!Number.isFinite(config.alpha) || config.alpha <= 0 || config.alpha >= 0.5) {
    throw new Error(`Invalid SPRT alpha ${String(config.alpha)}: must be in (0, 0.5)`)
  }
  if (!Number.isFinite(config.beta) || config.beta <= 0 || config.beta >= 0.5) {
    throw new Error(`Invalid SPRT beta ${String(config.beta)}: must be in (0, 0.5)`)
  }
  if (!Number.isInteger(config.maxTasks) || config.maxTasks < 1) {
    throw new Error(`Invalid SPRT maxTasks ${String(config.maxTasks)}: must be integer >= 1`)
  }
  if (!Number.isInteger(config.minTasksBeforeFutilityStop) || config.minTasksBeforeFutilityStop < 1) {
    throw new Error(
      `Invalid SPRT minTasksBeforeFutilityStop ${String(config.minTasksBeforeFutilityStop)}: must be integer >= 1`
    )
  }
}

/**
 * Computes exact Wald SPRT boundaries and per-discordant-pair LLR increments.
 *
 * Lower futility boundary `B = ln(alpha / (1 - beta))` guarantees by Wald's fundamental
 * inequality that `P(stop for futility | H1) <= alpha` (e.g., `<= 0.05` false rejection
 * of a true champion win).
 */
export const computeWaldSprtBoundaries = (
  config: WaldSprtConfig = DEFAULT_TB_CANARY8_SPRT_CONFIG
): WaldSprtBoundaries => {
  validateWaldSprtConfig(config)
  const futilityBoundary = Math.log(config.alpha / (1 - config.beta))
  const advanceBoundary = Math.log((1 - config.alpha) / config.beta)
  const rescueLlrDelta = Math.log(config.theta1 / config.theta0)
  const regressionLlrDelta = Math.log((1 - config.theta1) / (1 - config.theta0))
  const equivalentNetRegressionsForFutility = Math.ceil(
    Math.abs(futilityBoundary / regressionLlrDelta)
  )
  return {
    futilityBoundary,
    advanceBoundary,
    rescueLlrDelta,
    regressionLlrDelta,
    equivalentNetRegressionsForFutility
  }
}

const logFactorial = (n: number): number => {
  let sum = 0
  for (let i = 2; i <= n; i++) {
    sum += Math.log(i)
  }
  return sum
}

/**
 * One-sided exact McNemar p-value testing `H0: P(rescue | discordant) = 0.5`
 * against `H1: P(rescue | discordant) > 0.5` (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §4.1).
 */
export const computeExactMcNemarOneSidedP = (
  rescues: number,
  regressions: number
): number => {
  const n01 = Math.max(0, Math.floor(rescues))
  const n10 = Math.max(0, Math.floor(regressions))
  const n = n01 + n10
  if (n === 0) return 1.0
  const logN = logFactorial(n)
  const logHalfN = n * Math.log(0.5)
  let p = 0
  for (let k = n01; k <= n; k++) {
    const logTerm = logN - logFactorial(k) - logFactorial(n - k) + logHalfN
    p += Math.exp(logTerm)
  }
  return Math.max(0, Math.min(1, p))
}

export const classifyPairedOutcome = (
  championPassed: boolean,
  candidatePassed: boolean
): PairedOutcomeKind => {
  if (!championPassed && candidatePassed) return "rescue"
  if (championPassed && !candidatePassed) return "regression"
  if (championPassed && candidatePassed) return "concordant_pass"
  return "concordant_fail"
}

export interface WaldSprtTrackerState {
  readonly tasksEvaluated: number
  readonly rescues: number
  readonly regressions: number
  readonly concordantPasses: number
  readonly concordantFails: number
  readonly llr: number
  readonly stopped: boolean
  readonly stopReason?: "futility_bailout" | "early_advance" | undefined
  readonly boundaries: WaldSprtBoundaries
}

export const createWaldSprtTracker = (
  config: WaldSprtConfig = DEFAULT_TB_CANARY8_SPRT_CONFIG
): WaldSprtTrackerState => ({
  tasksEvaluated: 0,
  rescues: 0,
  regressions: 0,
  concordantPasses: 0,
  concordantFails: 0,
  llr: 0,
  stopped: false,
  boundaries: computeWaldSprtBoundaries(config)
})

/**
 * Advances a Wald SPRT tracker by one paired `(Champion, Candidate)` task outcome.
 */
export const stepWaldSprt = (
  state: WaldSprtTrackerState,
  outcome: TbPairedTaskOutcome,
  config: WaldSprtConfig = DEFAULT_TB_CANARY8_SPRT_CONFIG
): { readonly nextState: WaldSprtTrackerState; readonly step: WaldSprtStepState } => {
  const outcomeKind = classifyPairedOutcome(outcome.championPassed, outcome.candidatePassed)
  const tasksEvaluated = state.tasksEvaluated + 1
  const rescues = state.rescues + (outcomeKind === "rescue" ? 1 : 0)
  const regressions = state.regressions + (outcomeKind === "regression" ? 1 : 0)
  const concordantPasses =
    state.concordantPasses + (outcomeKind === "concordant_pass" ? 1 : 0)
  const concordantFails =
    state.concordantFails + (outcomeKind === "concordant_fail" ? 1 : 0)

  const delta =
    outcomeKind === "rescue"
      ? state.boundaries.rescueLlrDelta
      : outcomeKind === "regression"
        ? state.boundaries.regressionLlrDelta
        : 0
  const llr = state.llr + delta

  let decision: WaldSprtStepDecision = "continue"
  let stopped = state.stopped
  let stopReason = state.stopReason

  if (
    !stopped &&
    tasksEvaluated >= config.minTasksBeforeFutilityStop &&
    llr <= state.boundaries.futilityBoundary
  ) {
    decision = "stop_futility"
    stopped = true
    stopReason = "futility_bailout"
  } else if (
    !stopped &&
    config.enableEarlyAdvance &&
    llr >= state.boundaries.advanceBoundary
  ) {
    decision = "stop_advance"
    stopped = true
    stopReason = "early_advance"
  } else if (tasksEvaluated >= config.maxTasks) {
    decision = "completed"
  }

  const nextState: WaldSprtTrackerState = {
    tasksEvaluated,
    rescues,
    regressions,
    concordantPasses,
    concordantFails,
    llr,
    stopped,
    stopReason,
    boundaries: state.boundaries
  }

  const step: WaldSprtStepState = {
    taskIndex: tasksEvaluated - 1,
    taskSlug: outcome.taskSlug,
    outcomeKind,
    rescues,
    regressions,
    concordantPasses,
    concordantFails,
    llr,
    futilityBoundary: state.boundaries.futilityBoundary,
    advanceBoundary: state.boundaries.advanceBoundary,
    decision
  }

  return { nextState, step }
}

/**
 * Evaluates a sequence of paired `R1` `Canary-8` (or `R2` `Dev-24`) task outcomes
 * with Wald SPRT early-futility stopping, stopping immediately once `LLR <= B`.
 */
export const evaluatePairedSweepWithSprt = (
  outcomes: ReadonlyArray<TbPairedTaskOutcome>,
  config: WaldSprtConfig = DEFAULT_TB_CANARY8_SPRT_CONFIG
): WaldSprtRunResult => {
  validateWaldSprtConfig(config)
  const totalTasksPlanned = Math.min(config.maxTasks, outcomes.length)
  let tracker = createWaldSprtTracker(config)
  const steps: Array<WaldSprtStepState> = []

  for (let i = 0; i < totalTasksPlanned; i++) {
    const { nextState, step } = stepWaldSprt(tracker, outcomes[i]!, config)
    tracker = nextState
    steps.push(step)
    if (tracker.stopped) {
      break
    }
  }

  const netGain = tracker.rescues - tracker.regressions
  const decision: WaldSprtFinalDecision =
    tracker.stopReason === "futility_bailout"
      ? "futility_bailout"
      : tracker.stopReason === "early_advance"
        ? "early_advance"
        : netGain >= config.minNetGainToPassScreen
          ? "completed_pass_screen"
          : "completed_fail_screen"

  const dockerRolloutsSaved = Math.max(0, totalTasksPlanned - tracker.tasksEvaluated)
  const dockerRolloutSavingsRate =
    totalTasksPlanned > 0 ? dockerRolloutsSaved / totalTasksPlanned : 0

  return {
    schema: TB_SPRT_SCHEMA_ID,
    decision,
    stoppedEarly: tracker.stopped,
    tasksEvaluated: tracker.tasksEvaluated,
    totalTasksPlanned,
    dockerRolloutsSaved,
    dockerRolloutSavingsRate,
    rescues: tracker.rescues,
    regressions: tracker.regressions,
    netGain,
    finalLlr: tracker.llr,
    futilityBoundary: tracker.boundaries.futilityBoundary,
    advanceBoundary: tracker.boundaries.advanceBoundary,
    exactMcNemarOneSidedP: computeExactMcNemarOneSidedP(tracker.rescues, tracker.regressions),
    steps
  }
}

// ---------------------------------------------------------------------------
// ReAnchor + Binned Calibration for TB 4.1 Stage-1 Fast-Judge Cutoff (`tau`)
// ---------------------------------------------------------------------------

export interface TbFastJudgeTrace {
  readonly taskSlug: string
  readonly groupId: string
  readonly modelIdentity: string
  readonly questionSetDigest: string
  /** Optional Stage-0 deterministic `R0` / closing-delimiter check resolution. */
  readonly stage0Resolved?: boolean | undefined
  readonly stage0Passed?: boolean | undefined
  readonly stage0LatencyMs?: number | undefined
  /** Stage-1 local System One (`Olmicro` / `elephant-1`) raw `P(pass)` in `[0, 1]`. */
  readonly stage1RawPassProb: number
  readonly stage1LatencyMs?: number | undefined
  /** Ground-truth full Docker `R3` verifier outcome. */
  readonly actualDockerPassed: boolean
  readonly dockerRolloutMs?: number | undefined
  readonly dockerCostUsd?: number | undefined
}

export interface CalibrateTbFastJudgeOptions {
  readonly datasetRev?: string | undefined
  readonly holdoutFraction?: number | undefined
  readonly numCalibrationBins?: number | undefined
  readonly eceBins?: number | undefined
  readonly defaultTau?: number | undefined
  /** Wrong Stage-1 fast-exit penalty (`FP`) vs unnecessary Docker rollout cost (`FN`). */
  readonly fpCost?: number | undefined
  readonly fnCost?: number | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
}

export interface TbFastJudgeCalibrationResult {
  readonly trainCount: number
  readonly holdoutCount: number
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly defaultTau: number
  readonly fittedTau: number
  readonly calibrationMap: BinnedCalibrationMapV1
  readonly reanchorResult: FitReAnchorResult
  readonly holdoutEceBefore: number
  readonly holdoutEceAfter: number
  readonly holdoutBrierBefore: number
  readonly holdoutBrierAfter: number
  readonly holdoutCascadeAccuracy: number
  readonly holdoutDockerRolloutSavingsRate: number
  readonly holdoutParetoTelemetry: CascadeParetoTelemetry
}

const TB_SPLIT_SALT = "openagents.tb41.fast-judge.holdout-split:"

const clamp01 = (x: number): number => {
  if (!Number.isFinite(x)) return 0.5
  if (x <= 0) return 0
  if (x >= 1) return 1
  return x
}

/**
 * Calibrates the TB 4.1 Stage-1 fast-judge probability map (`BinnedCalibrationMapV1`)
 * and escalation cutoff `tau` (`judge.cascade.confidence`) via `fitReAnchor` on a
 * deterministic group-grouped 80/20 split, then evaluates Pareto Docker savings and
 * calibration quality on the untouched 20% holdout split.
 */
export const calibrateTbFastJudgeTauWithReAnchor = (
  traces: ReadonlyArray<TbFastJudgeTrace>,
  options?: CalibrateTbFastJudgeOptions
): TbFastJudgeCalibrationResult => {
  if (traces.length < CALIBRATION_MIN_SAMPLES_FLOOR + 5) {
    throw new Error(
      `calibrateTbFastJudgeTauWithReAnchor requires at least ${CALIBRATION_MIN_SAMPLES_FLOOR + 5} traces; got ${traces.length}`
    )
  }

  const holdoutFraction = options?.holdoutFraction ?? 0.2
  if (!Number.isFinite(holdoutFraction) || holdoutFraction <= 0 || holdoutFraction >= 0.5) {
    throw new Error(`Invalid holdoutFraction ${String(holdoutFraction)}: must be in (0, 0.5)`)
  }
  const numCalibrationBins = options?.numCalibrationBins ?? 10
  const eceBins = options?.eceBins ?? CALIBRATION_DEFAULT_ECE_BINS
  const defaultTau = options?.defaultTau ?? resolveDecisionThreshold("judge.cascade.confidence")
  const fpCost = options?.fpCost ?? 4.0
  const fnCost = options?.fnCost ?? 1.0
  const datasetRev = options?.datasetRev ?? "tb41-stage1-fast-judge-v1"

  const modelIdentity = traces[0]!.modelIdentity
  const questionSetDigest = traces[0]!.questionSetDigest
  for (const t of traces) {
    if (t.modelIdentity !== modelIdentity) {
      throw new Error(`Mixed modelIdentity "${t.modelIdentity}" !== "${modelIdentity}"`)
    }
    if (t.questionSetDigest !== questionSetDigest) {
      throw new Error(`Mixed questionSetDigest "${t.questionSetDigest}" !== "${questionSetDigest}"`)
    }
  }

  // Group-grouped deterministic 80/20 split
  const distinctGroups = Array.from(new Set(traces.map((t) => t.groupId)))
    .map((groupId) => ({
      groupId,
      digest: sha256Hex(`${TB_SPLIT_SALT}${groupId}`)
    }))
    .sort((a, b) => utf8Compare(a.digest, b.digest) || utf8Compare(a.groupId, b.groupId))

  const holdoutGroupCount = Math.max(
    1,
    Math.min(distinctGroups.length - 1, Math.round(distinctGroups.length * holdoutFraction))
  )
  const holdoutSet = new Set(distinctGroups.slice(0, holdoutGroupCount).map((g) => g.groupId))

  const trainTraces: Array<TbFastJudgeTrace> = []
  const holdoutTraces: Array<TbFastJudgeTrace> = []
  for (const t of traces) {
    if (holdoutSet.has(t.groupId)) holdoutTraces.push(t)
    else trainTraces.push(t)
  }

  if (trainTraces.length < CALIBRATION_MIN_SAMPLES_FLOOR || holdoutTraces.length === 0) {
    throw new Error(
      `80/20 split produced insufficient traces (train=${trainTraces.length}, holdout=${holdoutTraces.length})`
    )
  }

  // 1. Fit BinnedCalibrationMapV1 strictly on 80% train
  const decisionTraces: Array<DecisionTraceRecordV1> = trainTraces.map((t, i) => {
    const p = clamp01(t.stage1RawPassProb)
    return {
      id: `${t.taskSlug}-${i}`,
      settingName: "judge.cascade.confidence",
      rawProbs: { pass: p, fail: clamp01(1 - p) },
      threshold: defaultTau,
      modelIdentity,
      questionSetDigest,
      outcome: t.actualDockerPassed ? "pass" : "fail",
      groupId: t.groupId,
      taskId: t.taskSlug
    }
  })

  const calibrationMap = fitBinnedCalibrationMap({
    traces: decisionTraces,
    modelIdentity,
    questionSetDigest,
    positiveLabel: "pass",
    numBins: numCalibrationBins,
    eceBins
  })

  // 2. Fit Stage-1 escalation threshold `tau` strictly on 80% train via ReAnchor 5-fold CV
  const reanchorExamples: Array<ReAnchorExample> = trainTraces.map((t, i) => {
    const rawP = clamp01(t.stage1RawPassProb)
    const cal = applyCalibrationMap(calibrationMap, {
      modelIdentity,
      questionSetDigest,
      rawProbability: rawP,
      positiveLabel: "pass",
      negativeLabel: "fail"
    })
    const calP = cal.ok ? cal.calibratedProbability : rawP
    const maxCalProb = Math.max(calP, clamp01(1 - calP))
    const stage1PredictedPass = calP >= 0.5
    return {
      id: `${t.taskSlug}-${i}`,
      group: t.groupId,
      task: t.taskSlug,
      answers: {
        "judge.cascade.confidence": {
          kind: "bool",
          probability: maxCalProb
        }
      },
      label: stage1PredictedPass === t.actualDockerPassed ? "true" : "false"
    }
  })

  const reanchorResult = fitReAnchor({
    specs: [{ name: "judge.cascade.confidence", spec: { kind: "threshold" } }],
    start: { "judge.cascade.confidence": { threshold: defaultTau } },
    examples: reanchorExamples,
    metric: { metric: "expected_loss", fpCost, fnCost, positive: "true" },
    modelIdentity,
    questionSetDigest,
    datasetRev,
    bootstrapResamples: options?.bootstrapResamples ?? 500,
    bootstrapSeed: options?.bootstrapSeed ?? 42
  })

  const fittedTau =
    reanchorResult.after["judge.cascade.confidence"]?.threshold ?? defaultTau

  // 3. Evaluate on untouched 20% holdout
  const rawBinary: Array<BinaryProbOutcome> = []
  const calBinary: Array<BinaryProbOutcome> = []
  const decisions: Array<CascadeDecision> = []
  const truths: Array<"pass" | "fail"> = []

  for (const t of holdoutTraces) {
    const rawP = clamp01(t.stage1RawPassProb)
    rawBinary.push({ probability: rawP, positive: t.actualDockerPassed })
    const cal = applyCalibrationMap(calibrationMap, {
      modelIdentity,
      questionSetDigest,
      rawProbability: rawP,
      positiveLabel: "pass",
      negativeLabel: "fail"
    })
    const calP = cal.ok ? cal.calibratedProbability : rawP
    calBinary.push({ probability: calP, positive: t.actualDockerPassed })
    truths.push(t.actualDockerPassed ? "pass" : "fail")

    const s0Ms = t.stage0LatencyMs ?? 3
    const s1Ms = t.stage1LatencyMs ?? 150
    const s2Ms = t.dockerRolloutMs ?? DEFAULT_TB_DOCKER_ROLLOUT_MS
    const s2Cost = t.dockerCostUsd ?? DEFAULT_TB_DOCKER_ROLLOUT_COST_USD

    if (t.stage0Resolved && t.stage0Passed !== undefined) {
      decisions.push({
        schema: VERIFIER_CASCADE_SCHEMA_ID,
        verdict: t.stage0Passed ? "pass" : "fail",
        resolvedStage: "stage0_deterministic",
        escalatedToFrontier: false,
        confidence: 1.0,
        tau: fittedTau,
        stage1CalibrationApplied: false,
        stage0LatencyMs: s0Ms,
        stage1LatencyMs: 0,
        stage2LatencyMs: 0,
        totalLatencyMs: s0Ms,
        estimatedCostUsd: 0,
        resolvedUnder1s: s0Ms < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
        reason: "tb_stage0_deterministic"
      })
      continue
    }

    const maxCalProb = Math.max(calP, clamp01(1 - calP))
    if (cal.ok && maxCalProb > fittedTau) {
      const totalMs = s0Ms + s1Ms
      decisions.push({
        schema: VERIFIER_CASCADE_SCHEMA_ID,
        verdict: calP >= 0.5 ? "pass" : "fail",
        resolvedStage: "stage1_fast_judgment",
        escalatedToFrontier: false,
        confidence: maxCalProb,
        tau: fittedTau,
        calibratedProbs: { pass: calP, fail: clamp01(1 - calP) },
        rawStage1Probs: { pass: rawP, fail: clamp01(1 - rawP) },
        stage1CalibrationApplied: true,
        stage0LatencyMs: s0Ms,
        stage1LatencyMs: s1Ms,
        stage2LatencyMs: 0,
        totalLatencyMs: totalMs,
        estimatedCostUsd: 0,
        resolvedUnder1s: totalMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
        reason: `tb_stage1_confident(maxP=${maxCalProb.toFixed(4)}>tau=${fittedTau.toFixed(4)})`
      })
      continue
    }

    const totalMs = s0Ms + s1Ms + s2Ms
    decisions.push({
      schema: VERIFIER_CASCADE_SCHEMA_ID,
      verdict: t.actualDockerPassed ? "pass" : "fail",
      resolvedStage: "stage2_frontier",
      escalatedToFrontier: true,
      confidence: 1.0,
      tau: fittedTau,
      calibratedProbs: { pass: calP, fail: clamp01(1 - calP) },
      rawStage1Probs: { pass: rawP, fail: clamp01(1 - rawP) },
      stage1CalibrationApplied: cal.ok,
      stage0LatencyMs: s0Ms,
      stage1LatencyMs: s1Ms,
      stage2LatencyMs: s2Ms,
      totalLatencyMs: totalMs,
      estimatedCostUsd: s2Cost,
      resolvedUnder1s: totalMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
      reason: `tb_stage2_docker_r3(tau=${fittedTau.toFixed(4)})`
    })
  }

  const holdoutParetoTelemetry = summarizeCascadeParetoTelemetry(decisions, {
    standaloneFrontierCostUsdPerItem: DEFAULT_TB_DOCKER_ROLLOUT_COST_USD,
    groundTruthVerdicts: truths
  })

  return {
    trainCount: trainTraces.length,
    holdoutCount: holdoutTraces.length,
    modelIdentity,
    questionSetDigest,
    defaultTau,
    fittedTau,
    calibrationMap,
    reanchorResult,
    holdoutEceBefore: computeEce(rawBinary, eceBins),
    holdoutEceAfter: computeEce(calBinary, eceBins),
    holdoutBrierBefore: computeBrierScore(rawBinary),
    holdoutBrierAfter: computeBrierScore(calBinary),
    holdoutCascadeAccuracy: holdoutParetoTelemetry.accuracy ?? 0,
    holdoutDockerRolloutSavingsRate:
      holdoutParetoTelemetry.stage0HitRate + holdoutParetoTelemetry.stage1HitRate,
    holdoutParetoTelemetry
  }
}

// ---------------------------------------------------------------------------
// Deterministic Seeded Monte Carlo + Paired Replay Simulator
// ---------------------------------------------------------------------------

/** Deterministic 64-bit SplitMix64 PRNG (zero Math.random, bit-exact across platforms). */
class SplitMix64 {
  private state: bigint

  constructor(seed: number | bigint) {
    const raw = typeof seed === "bigint" ? seed : BigInt(Math.trunc(seed))
    this.state = BigInt.asUintN(64, raw === 0n ? 0x9e3779b97f4a7c15n : raw)
  }

  nextUint64(): bigint {
    this.state = BigInt.asUintN(64, this.state + 0x9e3779b97f4a7c15n)
    let z = this.state
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn)
    return BigInt.asUintN(64, z ^ (z >> 31n))
  }

  nextFloat01(): number {
    // Top 53 bits divided by 2^53 for uniform double in [0, 1)
    return Number(this.nextUint64() >> 11n) / 9007199254740992
  }
}

export interface SprtRegimeSpec {
  readonly pRescue: number
  readonly pRegress: number
  readonly pConcordantPass?: number | undefined
}

export interface SprtRegimeSimulationSummary {
  readonly numTrials: number
  readonly tasksPerSweep: number
  readonly futilityStopCount: number
  readonly futilityStopRate: number
  readonly passScreenRate: number
  readonly meanTasksEvaluated: number
  readonly meanDockerRolloutsSaved: number
  readonly dockerRolloutSavingsRate: number
  readonly meanFinalLlr: number
}

export interface SimulateTbSprtMonteCarloOptions {
  readonly config?: WaldSprtConfig | undefined
  readonly numTrials?: number | undefined
  readonly seed?: number | undefined
  /** True champion win regime (H1): defaults to discordant theta = 0.75 (`pRescue=0.30, pRegress=0.10`). */
  readonly trueChampionWinRegime?: SprtRegimeSpec | undefined
  /** Futile/regressing regime (H0): defaults to strong regression (`pRescue=0.05, pRegress=0.55`). */
  readonly futileRegressionRegime?: SprtRegimeSpec | undefined
  /** Neutral parity regime: defaults to symmetric (`pRescue=0.15, pRegress=0.15`). */
  readonly neutralParityRegime?: SprtRegimeSpec | undefined
}

export interface TbSprtMonteCarloReport {
  readonly config: WaldSprtConfig
  readonly boundaries: WaldSprtBoundaries
  readonly seed: number
  readonly trueChampionWin: SprtRegimeSimulationSummary
  readonly futileRegression: SprtRegimeSimulationSummary
  readonly neutralParity: SprtRegimeSimulationSummary
  /** Empirical false-rejection rate on true champion wins (must satisfy `<= config.alpha`). */
  readonly falseRejectionRateOnTrueWins: number
  readonly passesAlphaPowerGate: boolean
}

const simulateSingleRegime = (
  rng: SplitMix64,
  config: WaldSprtConfig,
  regime: SprtRegimeSpec,
  numTrials: number
): SprtRegimeSimulationSummary => {
  const pConcPass = regime.pConcordantPass ?? Math.max(0, 0.35 * (1 - regime.pRescue - regime.pRegress))
  if (regime.pRescue < 0 || regime.pRegress < 0 || regime.pRescue + regime.pRegress > 1) {
    throw new Error(
      `Invalid regime probabilities: pRescue=${regime.pRescue}, pRegress=${regime.pRegress}`
    )
  }

  let futilityStopCount = 0
  let passScreenCount = 0
  let sumTasksEvaluated = 0
  let sumRolloutsSaved = 0
  let sumFinalLlr = 0

  for (let trial = 0; trial < numTrials; trial++) {
    const outcomes: Array<TbPairedTaskOutcome> = []
    for (let t = 0; t < config.maxTasks; t++) {
      const u = rng.nextFloat01()
      let championPassed: boolean
      let candidatePassed: boolean
      if (u < regime.pRescue) {
        championPassed = false
        candidatePassed = true
      } else if (u < regime.pRescue + regime.pRegress) {
        championPassed = true
        candidatePassed = false
      } else if (u < regime.pRescue + regime.pRegress + pConcPass) {
        championPassed = true
        candidatePassed = true
      } else {
        championPassed = false
        candidatePassed = false
      }
      outcomes.push({
        taskSlug: `canary8-task-${t}`,
        championPassed,
        candidatePassed
      })
    }

    const res = evaluatePairedSweepWithSprt(outcomes, config)
    if (res.decision === "futility_bailout") futilityStopCount += 1
    if (res.decision === "completed_pass_screen" || res.decision === "early_advance") {
      passScreenCount += 1
    }
    sumTasksEvaluated += res.tasksEvaluated
    sumRolloutsSaved += res.dockerRolloutsSaved
    sumFinalLlr += res.finalLlr
  }

  const totalPlanned = numTrials * config.maxTasks
  return {
    numTrials,
    tasksPerSweep: config.maxTasks,
    futilityStopCount,
    futilityStopRate: numTrials > 0 ? futilityStopCount / numTrials : 0,
    passScreenRate: numTrials > 0 ? passScreenCount / numTrials : 0,
    meanTasksEvaluated: numTrials > 0 ? sumTasksEvaluated / numTrials : 0,
    meanDockerRolloutsSaved: numTrials > 0 ? sumRolloutsSaved / numTrials : 0,
    dockerRolloutSavingsRate: totalPlanned > 0 ? sumRolloutsSaved / totalPlanned : 0,
    meanFinalLlr: numTrials > 0 ? sumFinalLlr / numTrials : 0
  }
}

/**
 * Runs a deterministic seeded Monte Carlo validation of Wald SPRT early-futility bounds
 * across True Champion Win (`H1`), Futile Regression (`H0`), and Neutral Parity regimes.
 */
export const simulateTbSprtMonteCarlo = (
  options?: SimulateTbSprtMonteCarloOptions
): TbSprtMonteCarloReport => {
  const config = options?.config ?? DEFAULT_TB_CANARY8_SPRT_CONFIG
  const boundaries = computeWaldSprtBoundaries(config)
  const numTrials = Math.max(100, Math.floor(options?.numTrials ?? 4_000))
  const seed = options?.seed ?? 20261209
  const rng = new SplitMix64(seed)

  const trueChampionWin = simulateSingleRegime(
    rng,
    config,
    options?.trueChampionWinRegime ?? { pRescue: 0.3, pRegress: 0.1 },
    numTrials
  )
  const futileRegression = simulateSingleRegime(
    rng,
    config,
    options?.futileRegressionRegime ?? { pRescue: 0.05, pRegress: 0.55 },
    numTrials
  )
  const neutralParity = simulateSingleRegime(
    rng,
    config,
    options?.neutralParityRegime ?? { pRescue: 0.15, pRegress: 0.15 },
    numTrials
  )

  return {
    config,
    boundaries,
    seed,
    trueChampionWin,
    futileRegression,
    neutralParity,
    falseRejectionRateOnTrueWins: trueChampionWin.futilityStopRate,
    passesAlphaPowerGate: trueChampionWin.futilityStopRate <= config.alpha
  }
}

// ---------------------------------------------------------------------------
// Paired Replay Simulator Combining 3-Stage Verifier Cascade + Wald SPRT
// ---------------------------------------------------------------------------

export interface TbPairedReplayTask {
  readonly taskSlug: string
  readonly championPassed: boolean
  readonly candidatePassed: boolean
  readonly stage0Resolved?: boolean | undefined
  readonly stage0CandidatePassed?: boolean | undefined
  readonly stage0LatencyMs?: number | undefined
  readonly stage1RawCandidatePassProb: number
  readonly stage1LatencyMs?: number | undefined
  readonly dockerRolloutMs?: number | undefined
  readonly dockerCostUsd?: number | undefined
}

export interface TbPairedSweepReplay {
  readonly candidateId: string
  /** Ground-truth label: `true` if this candidate is a genuine champion win, `false` if futile/regressing. */
  readonly isTrueChampionWin: boolean
  readonly tasks: ReadonlyArray<TbPairedReplayTask>
}

export interface ReplayTbPairedCascadeOptions {
  readonly sprtConfig?: WaldSprtConfig | undefined
  readonly calibrationMap: BinnedCalibrationMapV1
  readonly modelIdentity: string
  readonly questionSetDigest: string
  /** ReAnchor-calibrated Stage-1 escalation threshold `tau`. */
  readonly tau: number
}

export interface TbPairedReplaySummary {
  readonly totalSweeps: number
  readonly trueWinSweeps: number
  readonly futileSweeps: number
  readonly falseRejectionsOnTrueWins: number
  readonly falseRejectionRateOnTrueWins: number
  readonly passesAlphaPowerGate: boolean
  readonly futileSweepsStoppedEarly: number
  readonly futileCatchRate: number
  readonly totalPlannedDockerRollouts: number
  readonly rolloutsSavedBySprtFutility: number
  readonly rolloutsSavedByFastJudgeCascade: number
  readonly totalRolloutsExecuted: number
  readonly combinedDockerRolloutSavingsRate: number
  readonly paretoTelemetry: CascadeParetoTelemetry
}

/**
 * Replays paired TB 4.1 `Canary-8` candidate sweeps through BOTH:
 *   1. The calibrated 3-stage Verifier Cascade (`Stage 0` deterministic -> `Stage 1` pinned
 *      calibrated fast judge at ReAnchor-fitted `tau` -> `Stage 2` Docker `R3`), AND
 *   2. Wald SPRT early-futility stopping on the resulting paired `(Champion, Candidate)` stream.
 *
 * Quantifies combined Docker rollout savings while auditing false-rejection power (`<= alpha`).
 */
export const replayTbPairedCascadeWithSprt = (
  sweeps: ReadonlyArray<TbPairedSweepReplay>,
  options: ReplayTbPairedCascadeOptions
): TbPairedReplaySummary => {
  const sprtConfig = options.sprtConfig ?? DEFAULT_TB_CANARY8_SPRT_CONFIG
  validateWaldSprtConfig(sprtConfig)

  let trueWinSweeps = 0
  let futileSweeps = 0
  let falseRejectionsOnTrueWins = 0
  let futileSweepsStoppedEarly = 0
  let totalPlannedDockerRollouts = 0
  let rolloutsSavedBySprtFutility = 0
  let rolloutsSavedByFastJudgeCascade = 0
  let totalRolloutsExecuted = 0

  const allCascadeDecisions: Array<CascadeDecision> = []
  const allGroundTruths: Array<"pass" | "fail"> = []

  for (const sweep of sweeps) {
    if (sweep.isTrueChampionWin) trueWinSweeps += 1
    else futileSweeps += 1

    const plannedTasks = Math.min(sprtConfig.maxTasks, sweep.tasks.length)
    totalPlannedDockerRollouts += plannedTasks

    let tracker = createWaldSprtTracker(sprtConfig)
    let tasksEvaluated = 0

    for (let i = 0; i < plannedTasks; i++) {
      const task = sweep.tasks[i]!
      tasksEvaluated += 1

      const s0Ms = task.stage0LatencyMs ?? 3
      const s1Ms = task.stage1LatencyMs ?? 150
      const s2Ms = task.dockerRolloutMs ?? DEFAULT_TB_DOCKER_ROLLOUT_MS
      const s2Cost = task.dockerCostUsd ?? DEFAULT_TB_DOCKER_ROLLOUT_COST_USD
      const rawP = clamp01(task.stage1RawCandidatePassProb)

      let judgedCandidatePass: boolean

      if (task.stage0Resolved && task.stage0CandidatePassed !== undefined) {
        judgedCandidatePass = task.stage0CandidatePassed
        rolloutsSavedByFastJudgeCascade += 1
        allCascadeDecisions.push({
          schema: VERIFIER_CASCADE_SCHEMA_ID,
          verdict: judgedCandidatePass ? "pass" : "fail",
          resolvedStage: "stage0_deterministic",
          escalatedToFrontier: false,
          confidence: 1.0,
          tau: options.tau,
          stage1CalibrationApplied: false,
          stage0LatencyMs: s0Ms,
          stage1LatencyMs: 0,
          stage2LatencyMs: 0,
          totalLatencyMs: s0Ms,
          estimatedCostUsd: 0,
          resolvedUnder1s: s0Ms < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
          reason: "replay_stage0_deterministic"
        })
      } else {
        const cal = applyCalibrationMap(options.calibrationMap, {
          modelIdentity: options.modelIdentity,
          questionSetDigest: options.questionSetDigest,
          rawProbability: rawP,
          positiveLabel: "pass",
          negativeLabel: "fail"
        })
        const calP = cal.ok ? cal.calibratedProbability : rawP
        const maxCalProb = Math.max(calP, clamp01(1 - calP))

        if (cal.ok && maxCalProb > options.tau) {
          judgedCandidatePass = calP >= 0.5
          rolloutsSavedByFastJudgeCascade += 1
          const totalMs = s0Ms + s1Ms
          allCascadeDecisions.push({
            schema: VERIFIER_CASCADE_SCHEMA_ID,
            verdict: judgedCandidatePass ? "pass" : "fail",
            resolvedStage: "stage1_fast_judgment",
            escalatedToFrontier: false,
            confidence: maxCalProb,
            tau: options.tau,
            calibratedProbs: { pass: calP, fail: clamp01(1 - calP) },
            rawStage1Probs: { pass: rawP, fail: clamp01(1 - rawP) },
            stage1CalibrationApplied: true,
            stage0LatencyMs: s0Ms,
            stage1LatencyMs: s1Ms,
            stage2LatencyMs: 0,
            totalLatencyMs: totalMs,
            estimatedCostUsd: 0,
            resolvedUnder1s: totalMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
            reason: `replay_stage1_confident(maxP=${maxCalProb.toFixed(4)}>tau=${options.tau.toFixed(4)})`
          })
        } else {
          judgedCandidatePass = task.candidatePassed
          totalRolloutsExecuted += 1
          const totalMs = s0Ms + s1Ms + s2Ms
          allCascadeDecisions.push({
            schema: VERIFIER_CASCADE_SCHEMA_ID,
            verdict: judgedCandidatePass ? "pass" : "fail",
            resolvedStage: "stage2_frontier",
            escalatedToFrontier: true,
            confidence: 1.0,
            tau: options.tau,
            calibratedProbs: { pass: calP, fail: clamp01(1 - calP) },
            rawStage1Probs: { pass: rawP, fail: clamp01(1 - rawP) },
            stage1CalibrationApplied: cal.ok,
            stage0LatencyMs: s0Ms,
            stage1LatencyMs: s1Ms,
            stage2LatencyMs: s2Ms,
            totalLatencyMs: totalMs,
            estimatedCostUsd: s2Cost,
            resolvedUnder1s: totalMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
            reason: `replay_stage2_docker_r3(tau=${options.tau.toFixed(4)})`
          })
        }
      }

      allGroundTruths.push(task.candidatePassed ? "pass" : "fail")

      const { nextState } = stepWaldSprt(
        tracker,
        {
          taskSlug: task.taskSlug,
          championPassed: task.championPassed,
          candidatePassed: judgedCandidatePass
        },
        sprtConfig
      )
      tracker = nextState

      if (tracker.stopped) {
        break
      }
    }

    const sprtSaved = Math.max(0, plannedTasks - tasksEvaluated)
    rolloutsSavedBySprtFutility += sprtSaved

    if (tracker.stopReason === "futility_bailout") {
      if (sweep.isTrueChampionWin) {
        falseRejectionsOnTrueWins += 1
      } else {
        futileSweepsStoppedEarly += 1
      }
    }
  }

  const falseRejectionRateOnTrueWins =
    trueWinSweeps > 0 ? falseRejectionsOnTrueWins / trueWinSweeps : 0
  const futileCatchRate =
    futileSweeps > 0 ? futileSweepsStoppedEarly / futileSweeps : 0
  const combinedSaved = rolloutsSavedBySprtFutility + rolloutsSavedByFastJudgeCascade
  const combinedDockerRolloutSavingsRate =
    totalPlannedDockerRollouts > 0 ? combinedSaved / totalPlannedDockerRollouts : 0

  const paretoTelemetry = summarizeCascadeParetoTelemetry(allCascadeDecisions, {
    standaloneFrontierCostUsdPerItem: DEFAULT_TB_DOCKER_ROLLOUT_COST_USD,
    groundTruthVerdicts: allGroundTruths
  })

  return {
    totalSweeps: sweeps.length,
    trueWinSweeps,
    futileSweeps,
    falseRejectionsOnTrueWins,
    falseRejectionRateOnTrueWins,
    passesAlphaPowerGate: falseRejectionRateOnTrueWins <= sprtConfig.alpha,
    futileSweepsStoppedEarly,
    futileCatchRate,
    totalPlannedDockerRollouts,
    rolloutsSavedBySprtFutility,
    rolloutsSavedByFastJudgeCascade,
    totalRolloutsExecuted,
    combinedDockerRolloutSavingsRate,
    paretoTelemetry
  }
}
