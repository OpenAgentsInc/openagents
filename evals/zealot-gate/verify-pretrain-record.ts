#!/usr/bin/env bun
/**
 * Frozen Read-Only Statistical Promotion Verifier (`ZP-04`, `openagents#15029`).
 *
 * Enforces all non-negotiable Stage-C promotion invariants on `zealot-probe-15m`
 * before spending `zealot-base-96m-v2` or Phase-2 `Dragoon` (`140M–800M`) compute:
 *   1. Exact 8 evaluator-owned fixed seeds (`0xC0FFEE + 0..7`), zero `< 8` runs.
 *   2. Zero mutated/non-canonical seeds and zero dropped or cherry-picked trial subsets.
 *   3. Full `WSD` schedule horizon completion (`completedSteps === totalSteps`,
 *      `warmupSteps + stableSteps + decaySteps === totalSteps`, `decaySteps > 0`,
 *      and matched control/candidate horizons — zero mid-run early stopping).
 *   4. Statistical promotion bar:
 *        `mean_8(cand_bpb) < mean_8(ctl_bpb) - 3.09 * sigma_ctl / sqrt(8)`
 *      (`one-sided p < 0.001`, sample std `ddof = 1` over the 8 control seeds).
 *   5. Non-regressing step time: `mean_8(cand_step_ms) <= mean_8(ctl_step_ms)`.
 *
 * Strictly read-only: performs zero filesystem writes or state mutations.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const PRETRAIN_SPEEDRUN_SCHEMA = "zealot.pretrain-speedrun.v1" as const
export const FROZEN_STAGE_C_BASE_SEED = 0xc0ffee
export const FROZEN_STAGE_C_TRIAL_COUNT = 8
export const FROZEN_ONE_SIDED_P001_Z = 3.09

export const FROZEN_STAGE_A_SEEDS: readonly [number] = Object.freeze([FROZEN_STAGE_C_BASE_SEED])

export const FROZEN_STAGE_B_SEEDS: readonly [number, number, number] = Object.freeze([
  FROZEN_STAGE_C_BASE_SEED,
  FROZEN_STAGE_C_BASE_SEED + 1,
  FROZEN_STAGE_C_BASE_SEED + 2
])

export const FROZEN_STAGE_C_SEEDS: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number
] = Object.freeze([
  FROZEN_STAGE_C_BASE_SEED,
  FROZEN_STAGE_C_BASE_SEED + 1,
  FROZEN_STAGE_C_BASE_SEED + 2,
  FROZEN_STAGE_C_BASE_SEED + 3,
  FROZEN_STAGE_C_BASE_SEED + 4,
  FROZEN_STAGE_C_BASE_SEED + 5,
  FROZEN_STAGE_C_BASE_SEED + 6,
  FROZEN_STAGE_C_BASE_SEED + 7
])

const FROZEN_SEED_SET: ReadonlySet<number> = new Set(FROZEN_STAGE_C_SEEDS)

export type PretrainRejectionCode =
  | "schema_invalid"
  | "insufficient_trials"
  | "invalid_seed_set"
  | "cherry_picked_trials"
  | "incomplete_wsd_horizon"
  | "non_finite_metrics"
  | "insufficient_bpb_improvement"
  | "step_time_regression"

export interface WsdScheduleSpec {
  readonly warmupSteps: number
  readonly stableSteps: number
  readonly decaySteps: number
  readonly totalSteps: number
}

export interface PretrainTrialResult {
  readonly trialIndex: number
  readonly seed: number
  readonly completedSteps: number
  readonly totalSteps: number
  readonly warmupSteps?: number | undefined
  readonly stableSteps?: number | undefined
  readonly decaySteps?: number | undefined
  readonly finalValBpb: number
  readonly rawFinalValBpb?: number | undefined
  readonly emaFinalValBpb?: number | undefined
  readonly meanStepMs: number
  readonly step0Loss?: number | undefined
  readonly skippedSteps?: number | undefined
  readonly dropped?: boolean | undefined
}

export interface PretrainArmRecord {
  readonly armId: string
  readonly gitSha?: string | undefined
  readonly configDigest?: string | undefined
  readonly declaredTrials?: number | undefined
  readonly droppedTrialSeeds?: ReadonlyArray<number> | undefined
  readonly schedule: WsdScheduleSpec
  readonly trials: ReadonlyArray<PretrainTrialResult>
}

export interface PretrainPromotionRecordV1 {
  readonly schemaVersion: typeof PRETRAIN_SPEEDRUN_SCHEMA
  readonly experimentId: string
  readonly createdAt: string
  readonly modelTarget: string
  readonly stage: "stage_c_promotion"
  readonly hypothesis: string
  readonly stackedFromCandidateIds?: ReadonlyArray<string> | undefined
  readonly control: PretrainArmRecord
  readonly candidate: PretrainArmRecord
}

export interface PretrainPromotionStatistics {
  readonly controlMeanBpb: number
  readonly candidateMeanBpb: number
  readonly bpbImprovement: number
  readonly controlSigmaBpb: number
  readonly candidateSigmaBpb: number
  readonly controlStandardErrorBpb: number
  readonly requiredMaxCandidateMeanBpb: number
  readonly requiredMinBpbImprovement: number
  readonly zScore: number
  readonly oneSidedPValue: number
  readonly controlMeanStepMs: number
  readonly candidateMeanStepMs: number
  readonly stepMsDelta: number
}

export interface PretrainVerificationResult {
  readonly schemaVersion: typeof PRETRAIN_SPEEDRUN_SCHEMA
  readonly verifierReadOnly: true
  readonly promoted: boolean
  readonly primaryRejection: PretrainRejectionCode | null
  readonly rejectionCodes: ReadonlyArray<PretrainRejectionCode>
  readonly diagnostics: ReadonlyArray<string>
  readonly statistics: PretrainPromotionStatistics | null
}

export function computeMean(values: ReadonlyArray<number>): number {
  if (values.length === 0) return Number.NaN
  let sum = 0
  for (const v of values) {
    sum += v
  }
  return sum / values.length
}

/**
 * Unbiased sample standard deviation (`ddof = 1`).
 */
export function computeSampleStd(values: ReadonlyArray<number>): number {
  if (values.length < 2) return Number.NaN
  const mean = computeMean(values)
  let sqSum = 0
  for (const v of values) {
    const diff = v - mean
    sqSum += diff * diff
  }
  return Math.sqrt(sqSum / (values.length - 1))
}

/**
 * Complementary standard normal CDF `1 - Phi(z) = 0.5 * erfc(z / sqrt(2))`
 * via Abramowitz & Stegun 7.1.26 (`|eps| <= 1.5e-7`).
 */
export function normalOneSidedUpperTailPValue(z: number): number {
  if (Number.isNaN(z)) return Number.NaN
  if (z === Number.POSITIVE_INFINITY) return 0
  if (z === Number.NEGATIVE_INFINITY) return 1
  const x = Math.abs(z) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * x)
  const erfcApprox =
    t *
    (0.254829592 +
      t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) *
    Math.exp(-x * x)
  return z >= 0 ? 0.5 * erfcApprox : 1 - 0.5 * erfcApprox
}

function isPositiveInt(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0
}

function isNonNegativeInt(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0
}

export function isValidWsdSchedule(schedule: unknown): schedule is WsdScheduleSpec {
  if (typeof schedule !== "object" || schedule === null) return false
  const s = schedule as Partial<WsdScheduleSpec>
  if (
    !isNonNegativeInt(s.warmupSteps) ||
    !isNonNegativeInt(s.stableSteps) ||
    !isPositiveInt(s.decaySteps) ||
    !isPositiveInt(s.totalSteps)
  ) {
    return false
  }
  return s.warmupSteps + s.stableSteps + s.decaySteps === s.totalSteps
}

function addRejection(
  codes: Set<PretrainRejectionCode>,
  diagnostics: Array<string>,
  code: PretrainRejectionCode,
  detail: string
): void {
  codes.add(code)
  diagnostics.push(`[${code}] ${detail}`)
}

function auditArmTrials(
  label: "control" | "candidate",
  arm: PretrainArmRecord,
  codes: Set<PretrainRejectionCode>,
  diagnostics: Array<string>
): ReadonlyArray<PretrainTrialResult> {
  if (!isValidWsdSchedule(arm.schedule)) {
    addRejection(
      codes,
      diagnostics,
      "incomplete_wsd_horizon",
      `${label} schedule is invalid or lacks a positive WSD decay horizon`
    )
  }

  if ((arm.droppedTrialSeeds?.length ?? 0) > 0) {
    addRejection(
      codes,
      diagnostics,
      "cherry_picked_trials",
      `${label} explicitly dropped ${arm.droppedTrialSeeds!.length} trial seed(s)`
    )
  }

  const activeTrials = arm.trials.filter((t) => t.dropped !== true)
  if (activeTrials.length !== arm.trials.length) {
    addRejection(
      codes,
      diagnostics,
      "cherry_picked_trials",
      `${label} flagged ${arm.trials.length - activeTrials.length} trial(s) as dropped`
    )
  }

  if (
    arm.declaredTrials !== undefined &&
    (!Number.isInteger(arm.declaredTrials) ||
      arm.declaredTrials !== arm.trials.length ||
      arm.declaredTrials > FROZEN_STAGE_C_TRIAL_COUNT)
  ) {
    addRejection(
      codes,
      diagnostics,
      "cherry_picked_trials",
      `${label} declaredTrials=${String(arm.declaredTrials)} != submitted=${arm.trials.length} (expected ${FROZEN_STAGE_C_TRIAL_COUNT})`
    )
  }

  if (activeTrials.length < FROZEN_STAGE_C_TRIAL_COUNT) {
    addRejection(
      codes,
      diagnostics,
      "insufficient_trials",
      `${label} has ${activeTrials.length} trial(s); Stage C requires all ${FROZEN_STAGE_C_TRIAL_COUNT} fixed seeds`
    )
  } else if (activeTrials.length > FROZEN_STAGE_C_TRIAL_COUNT) {
    addRejection(
      codes,
      diagnostics,
      "cherry_picked_trials",
      `${label} submitted ${activeTrials.length} trials (> ${FROZEN_STAGE_C_TRIAL_COUNT} fixed seeds)`
    )
  }

  const seenIndices = new Set<number>()
  const seenSeeds = new Set<number>()

  for (let pos = 0; pos < arm.trials.length; pos += 1) {
    const t = arm.trials[pos]!
    if (!Number.isInteger(t.trialIndex)) {
      addRejection(
        codes,
        diagnostics,
        "schema_invalid",
        `${label} trial[${pos}] has non-integer trialIndex=${String(t.trialIndex)}`
      )
    } else {
      if (t.trialIndex < 0 || t.trialIndex >= FROZEN_STAGE_C_TRIAL_COUNT) {
        addRejection(
          codes,
          diagnostics,
          "cherry_picked_trials",
          `${label} trial[${pos}] has out-of-range trialIndex=${t.trialIndex} (expected 0..7)`
        )
      }
      if (seenIndices.has(t.trialIndex)) {
        addRejection(
          codes,
          diagnostics,
          "cherry_picked_trials",
          `${label} has duplicate trialIndex=${t.trialIndex}`
        )
      }
      seenIndices.add(t.trialIndex)
    }

    if (!Number.isInteger(t.seed)) {
      addRejection(
        codes,
        diagnostics,
        "invalid_seed_set",
        `${label} trial[${pos}] has non-integer seed=${String(t.seed)}`
      )
    } else {
      if (seenSeeds.has(t.seed)) {
        addRejection(
          codes,
          diagnostics,
          "cherry_picked_trials",
          `${label} repeats seed=0x${t.seed.toString(16).toUpperCase()}`
        )
      }
      seenSeeds.add(t.seed)

      if (!FROZEN_SEED_SET.has(t.seed)) {
        addRejection(
          codes,
          diagnostics,
          "invalid_seed_set",
          `${label} trial[${pos}] uses unauthorized seed=0x${t.seed.toString(16).toUpperCase()} (expected 0xC0FFEE+0..7)`
        )
      } else if (
        Number.isInteger(t.trialIndex) &&
        t.trialIndex >= 0 &&
        t.trialIndex < FROZEN_STAGE_C_TRIAL_COUNT &&
        t.seed !== FROZEN_STAGE_C_BASE_SEED + t.trialIndex
      ) {
        addRejection(
          codes,
          diagnostics,
          "invalid_seed_set",
          `${label} trialIndex=${t.trialIndex} has mismatched seed=0x${t.seed.toString(16).toUpperCase()} != 0x${(FROZEN_STAGE_C_BASE_SEED + t.trialIndex).toString(16).toUpperCase()}`
        )
      }
    }

    // Detect non-contiguous subset selection (e.g. [0, 1, 3, 4, 6, 7] skipping unfavorable trials 2 & 5)
    if (
      arm.trials.length > 0 &&
      arm.trials.length < FROZEN_STAGE_C_TRIAL_COUNT &&
      Number.isInteger(t.trialIndex) &&
      t.trialIndex >= arm.trials.length
    ) {
      addRejection(
        codes,
        diagnostics,
        "cherry_picked_trials",
        `${label} skipped intermediate trial slot(s): saw trialIndex=${t.trialIndex} in ${arm.trials.length}-trial subset`
      )
    }

    if (
      !isPositiveInt(t.totalSteps) ||
      !isNonNegativeInt(t.completedSteps) ||
      t.completedSteps !== t.totalSteps ||
      (isPositiveInt(arm.schedule?.totalSteps) && t.totalSteps !== arm.schedule.totalSteps)
    ) {
      addRejection(
        codes,
        diagnostics,
        "incomplete_wsd_horizon",
        `${label} trialIndex=${String(t.trialIndex)} stopped at ${String(t.completedSteps)}/${String(t.totalSteps)} steps (schedule=${String(arm.schedule?.totalSteps)})`
      )
    }

    if (
      (t.warmupSteps !== undefined && t.warmupSteps !== arm.schedule?.warmupSteps) ||
      (t.stableSteps !== undefined && t.stableSteps !== arm.schedule?.stableSteps) ||
      (t.decaySteps !== undefined && (t.decaySteps <= 0 || t.decaySteps !== arm.schedule?.decaySteps))
    ) {
      addRejection(
        codes,
        diagnostics,
        "incomplete_wsd_horizon",
        `${label} trialIndex=${String(t.trialIndex)} WSD phase counts do not match arm schedule`
      )
    }

    const invalidOptionalMetric =
      (t.rawFinalValBpb !== undefined &&
        (typeof t.rawFinalValBpb !== "number" ||
          !Number.isFinite(t.rawFinalValBpb) ||
          t.rawFinalValBpb <= 0)) ||
      (t.emaFinalValBpb !== undefined &&
        (typeof t.emaFinalValBpb !== "number" ||
          !Number.isFinite(t.emaFinalValBpb) ||
          t.emaFinalValBpb <= 0)) ||
      (t.step0Loss !== undefined &&
        (typeof t.step0Loss !== "number" ||
          !Number.isFinite(t.step0Loss) ||
          t.step0Loss <= 0)) ||
      (t.skippedSteps !== undefined &&
        (typeof t.skippedSteps !== "number" ||
          !Number.isFinite(t.skippedSteps) ||
          !Number.isInteger(t.skippedSteps) ||
          t.skippedSteps < 0))

    if (
      typeof t.finalValBpb !== "number" ||
      !Number.isFinite(t.finalValBpb) ||
      t.finalValBpb <= 0 ||
      typeof t.meanStepMs !== "number" ||
      !Number.isFinite(t.meanStepMs) ||
      t.meanStepMs <= 0 ||
      invalidOptionalMetric
    ) {
      addRejection(
        codes,
        diagnostics,
        "non_finite_metrics",
        `${label} trialIndex=${String(t.trialIndex)} has non-finite or non-positive trial metrics (finalValBpb=${String(t.finalValBpb)}, meanStepMs=${String(t.meanStepMs)}, rawFinalValBpb=${String(t.rawFinalValBpb)}, emaFinalValBpb=${String(t.emaFinalValBpb)}, step0Loss=${String(t.step0Loss)})`
      )
    }
  }

  if (arm.trials.length === FROZEN_STAGE_C_TRIAL_COUNT) {
    for (const expectedSeed of FROZEN_STAGE_C_SEEDS) {
      if (!seenSeeds.has(expectedSeed)) {
        addRejection(
          codes,
          diagnostics,
          "invalid_seed_set",
          `${label} is missing required frozen seed 0x${expectedSeed.toString(16).toUpperCase()}`
        )
      }
    }
  }

  return [...activeTrials].sort((a, b) => a.trialIndex - b.trialIndex)
}

const REJECTION_PRIORITY: ReadonlyArray<PretrainRejectionCode> = [
  "schema_invalid",
  "cherry_picked_trials",
  "insufficient_trials",
  "invalid_seed_set",
  "incomplete_wsd_horizon",
  "non_finite_metrics",
  "insufficient_bpb_improvement",
  "step_time_regression"
]

export function verifyPretrainPromotionRecord(input: unknown): PretrainVerificationResult {
  const codes = new Set<PretrainRejectionCode>()
  const diagnostics: Array<string> = []

  if (typeof input !== "object" || input === null) {
    addRejection(codes, diagnostics, "schema_invalid", "Record must be a non-null JSON object")
    return {
      schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
      verifierReadOnly: true,
      promoted: false,
      primaryRejection: "schema_invalid",
      rejectionCodes: ["schema_invalid"],
      diagnostics,
      statistics: null
    }
  }

  const rec = input as Partial<PretrainPromotionRecordV1>
  if (rec.schemaVersion !== PRETRAIN_SPEEDRUN_SCHEMA) {
    addRejection(
      codes,
      diagnostics,
      "schema_invalid",
      `Expected schemaVersion="${PRETRAIN_SPEEDRUN_SCHEMA}", got "${String(rec.schemaVersion)}"`
    )
  }
  if (rec.stage !== "stage_c_promotion") {
    addRejection(
      codes,
      diagnostics,
      "schema_invalid",
      `Expected stage="stage_c_promotion", got "${String(rec.stage)}"`
    )
  }
  if (
    typeof rec.experimentId !== "string" ||
    rec.experimentId.trim().length === 0 ||
    typeof rec.control !== "object" ||
    rec.control === null ||
    !Array.isArray(rec.control.trials) ||
    typeof rec.candidate !== "object" ||
    rec.candidate === null ||
    !Array.isArray(rec.candidate.trials)
  ) {
    addRejection(
      codes,
      diagnostics,
      "schema_invalid",
      "Record is missing experimentId, control.trials, or candidate.trials"
    )
    const ordered = REJECTION_PRIORITY.filter((c) => codes.has(c))
    return {
      schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
      verifierReadOnly: true,
      promoted: false,
      primaryRejection: ordered[0] ?? "schema_invalid",
      rejectionCodes: ordered,
      diagnostics,
      statistics: null
    }
  }

  const ctlSorted = auditArmTrials("control", rec.control, codes, diagnostics)
  const candSorted = auditArmTrials("candidate", rec.candidate, codes, diagnostics)

  if (
    isValidWsdSchedule(rec.control.schedule) &&
    isValidWsdSchedule(rec.candidate.schedule) &&
    rec.control.schedule.totalSteps !== rec.candidate.schedule.totalSteps
  ) {
    addRejection(
      codes,
      diagnostics,
      "incomplete_wsd_horizon",
      `Control totalSteps=${rec.control.schedule.totalSteps} != candidate totalSteps=${rec.candidate.schedule.totalSteps}`
    )
  }

  let statistics: PretrainPromotionStatistics | null = null

  const ctlBpbs = ctlSorted.map((t) => t.finalValBpb)
  const candBpbs = candSorted.map((t) => t.finalValBpb)
  const ctlStepMs = ctlSorted.map((t) => t.meanStepMs)
  const candStepMs = candSorted.map((t) => t.meanStepMs)

  const canComputeStats =
    !codes.has("non_finite_metrics") &&
    ctlBpbs.length >= 2 &&
    candBpbs.length >= 2

  if (canComputeStats) {
    const controlMeanBpb = computeMean(ctlBpbs)
    const candidateMeanBpb = computeMean(candBpbs)
    const bpbImprovement = controlMeanBpb - candidateMeanBpb
    const controlSigmaBpb = computeSampleStd(ctlBpbs)
    const candidateSigmaBpb = computeSampleStd(candBpbs)
    const validPositiveControlSigma =
      Number.isFinite(controlSigmaBpb) &&
      controlSigmaBpb > 0 &&
      Number.isFinite(candidateSigmaBpb)
    const controlStandardErrorBpb = validPositiveControlSigma
      ? controlSigmaBpb / Math.sqrt(FROZEN_STAGE_C_TRIAL_COUNT)
      : 0
    const requiredMinBpbImprovement = FROZEN_ONE_SIDED_P001_Z * controlStandardErrorBpb
    const requiredMaxCandidateMeanBpb = controlMeanBpb - requiredMinBpbImprovement
    const rawZScore =
      controlStandardErrorBpb > 0 ? bpbImprovement / controlStandardErrorBpb : 0
    const zScore = Number.isFinite(rawZScore) ? rawZScore : 0
    const oneSidedPValue =
      controlStandardErrorBpb > 0 && Number.isFinite(rawZScore)
        ? normalOneSidedUpperTailPValue(zScore)
        : 1
    const controlMeanStepMs = computeMean(ctlStepMs)
    const candidateMeanStepMs = computeMean(candStepMs)
    const stepMsDelta = candidateMeanStepMs - controlMeanStepMs

    statistics = {
      controlMeanBpb,
      candidateMeanBpb,
      bpbImprovement,
      controlSigmaBpb: Number.isFinite(controlSigmaBpb) ? controlSigmaBpb : 0,
      candidateSigmaBpb: Number.isFinite(candidateSigmaBpb) ? candidateSigmaBpb : 0,
      controlStandardErrorBpb,
      requiredMaxCandidateMeanBpb,
      requiredMinBpbImprovement,
      zScore,
      oneSidedPValue,
      controlMeanStepMs,
      candidateMeanStepMs,
      stepMsDelta
    }

    if (!validPositiveControlSigma || controlStandardErrorBpb <= 0 || !Number.isFinite(rawZScore)) {
      addRejection(
        codes,
        diagnostics,
        "non_finite_metrics",
        `Degenerate or non-finite control variance sigma_ctl=${String(controlSigmaBpb)} (SE=${String(controlStandardErrorBpb)}): finite SE and zScore require sigma_ctl > 0 across all 8 fixed seeds`
      )
      addRejection(
        codes,
        diagnostics,
        "insufficient_bpb_improvement",
        `Cannot verify p < 0.001 promotion bar when control variance sigma_ctl=${String(controlSigmaBpb)} <= 0`
      )
    } else if (!(candidateMeanBpb < requiredMaxCandidateMeanBpb) || !(zScore > FROZEN_ONE_SIDED_P001_Z)) {
      addRejection(
        codes,
        diagnostics,
        "insufficient_bpb_improvement",
        `mean_8(cand_bpb)=${candidateMeanBpb.toFixed(6)} is not < ${requiredMaxCandidateMeanBpb.toFixed(6)} (mean_8(ctl_bpb)=${controlMeanBpb.toFixed(6)}, sigma_ctl=${controlSigmaBpb.toFixed(6)}, z=${zScore.toFixed(3)}, p=${oneSidedPValue.toExponential(3)})`
      )
    }

    if (candidateMeanStepMs > controlMeanStepMs) {
      addRejection(
        codes,
        diagnostics,
        "step_time_regression",
        `mean_8(cand_step_ms)=${candidateMeanStepMs.toFixed(3)} ms > mean_8(ctl_step_ms)=${controlMeanStepMs.toFixed(3)} ms`
      )
    }
  }

  const ordered = REJECTION_PRIORITY.filter((c) => codes.has(c))
  return {
    schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
    verifierReadOnly: true,
    promoted: ordered.length === 0 && statistics !== null,
    primaryRejection: ordered[0] ?? null,
    rejectionCodes: ordered,
    diagnostics,
    statistics
  }
}

export function verifyPretrainRecordFile(recordFilePath: string): PretrainVerificationResult {
  const raw = fs.readFileSync(recordFilePath, "utf8")
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
      verifierReadOnly: true,
      promoted: false,
      primaryRejection: "schema_invalid",
      rejectionCodes: ["schema_invalid"],
      diagnostics: [`[schema_invalid] Malformed JSON in ${recordFilePath}: ${message}`],
      statistics: null
    }
  }
  return verifyPretrainPromotionRecord(parsed)
}

function parseRecordCliPath(argv: ReadonlyArray<string>): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if ((arg === "--record" || arg === "-r") && argv[i + 1]) {
      return path.resolve(argv[i + 1]!)
    }
    if (!arg.startsWith("-")) {
      return path.resolve(arg)
    }
  }
  return null
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  const recordPath = parseRecordCliPath(process.argv.slice(2))
  if (!recordPath || !fs.existsSync(recordPath)) {
    process.stderr.write(
      "Usage: verify-pretrain-record.ts --record <stage-c-promotion-record.json>\n"
    )
    process.exit(2)
  }
  const verdict = verifyPretrainRecordFile(recordPath)
  process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`)
  process.exit(verdict.promoted ? 0 : 1)
}
