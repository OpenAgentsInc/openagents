// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Consumer Decision Calibration & Drift Pinning, #14606 D2)
/**
 * Consumer-Side Decision Trace Recording, Binned Probability Calibration,
 * and Fail-Closed Drift Pinning (`packages/shared/src/decision-calibration.ts`).
 *
 * Canonical TypeScript `Effect.Schema` mirror of `runtime/agent/reanchor_policy.coax`
 * (`docs/research/dspy-jev/README.md`, Issue #14606 D2).
 *
 * Core invariant:
 *   Every calibration map is pinned to `(modelIdentity, questionSetDigest)`.
 *   `applyCalibrationMap` fails closed and REFUSES any map whose `modelIdentity` or
 *   `questionSetDigest` mismatches the live request, has fewer than `minSamples`, or
 *   contains non-monotonic bin boundaries.
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import { Data, Effect, Schema } from "effect"
import { DECISION_CALIBRATION_SCHEMA_ID, DecisionAnswer } from "./decision-settings.ts"

export const CALIBRATION_MIN_SAMPLES_FLOOR = 20
export const CALIBRATION_DEFAULT_ECE_BINS = 15

// ---------------------------------------------------------------------------
// Effect.Schema Contracts
// ---------------------------------------------------------------------------

export const DecisionTraceRecordV1 = Schema.Struct({
  id: Schema.optional(Schema.String),
  settingName: Schema.optional(Schema.String),
  rawProbs: Schema.Record(Schema.String, Schema.Number),
  calibratedProbs: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  threshold: Schema.Number,
  modelIdentity: Schema.String,
  questionSetDigest: Schema.String,
  outcome: Schema.String,
  groupId: Schema.String,
  taskId: Schema.optional(Schema.String),
  answer: Schema.optional(DecisionAnswer),
  timestampMs: Schema.optional(Schema.Number)
})
export type DecisionTraceRecordV1 = typeof DecisionTraceRecordV1.Type

export const BinnedCalibrationMapV1 = Schema.Struct({
  schema: Schema.Literal(DECISION_CALIBRATION_SCHEMA_ID),
  version: Schema.Literal(1),
  modelIdentity: Schema.String,
  questionSetDigest: Schema.String,
  binEdges: Schema.Array(Schema.Number),
  binValues: Schema.Array(Schema.Number),
  binCounts: Schema.optional(Schema.Array(Schema.Number)),
  sampleCount: Schema.Number,
  eceBefore: Schema.Number,
  eceAfter: Schema.Number,
  brierBefore: Schema.Number,
  brierAfter: Schema.Number
})
export type BinnedCalibrationMapV1 = typeof BinnedCalibrationMapV1.Type

export type CalibrationRefusalReason =
  | "identity_mismatch"
  | "digest_mismatch"
  | "insufficient_samples"
  | "invalid_bins"
  | "invalid_probability"

export class CalibrationPinningError extends Data.TaggedError("CalibrationPinningError")<{
  readonly reason: CalibrationRefusalReason
  readonly message: string
}> {
  constructor(
    reasonOrProps:
      | CalibrationRefusalReason
      | { readonly reason: CalibrationRefusalReason; readonly message: string },
    message?: string
  ) {
    if (typeof reasonOrProps === "string") {
      super({ reason: reasonOrProps, message: message ?? reasonOrProps })
    } else {
      super(reasonOrProps)
    }
  }
}

export type ApplyCalibrationResult =
  | {
      readonly ok: true
      readonly rawProbability: number
      readonly calibratedProbability: number
      readonly calibratedProbs: Readonly<Record<string, number>>
      readonly binIndex: number
    }
  | {
      readonly ok: false
      readonly reason: CalibrationRefusalReason
      readonly error: string
    }

// ---------------------------------------------------------------------------
// Probability Metrics: Brier Score & Expected Calibration Error (ECE)
// ---------------------------------------------------------------------------

export interface BinaryProbOutcome {
  readonly probability: number
  readonly positive: boolean
}

/**
 * Mean squared error between predicted probability and binary outcome (0 or 1).
 */
export const computeBrierScore = (pairs: ReadonlyArray<BinaryProbOutcome>): number => {
  if (pairs.length === 0) return 0
  let sum = 0
  for (const { probability, positive } of pairs) {
    const y = positive ? 1 : 0
    const diff = probability - y
    sum += diff * diff
  }
  return sum / pairs.length
}

/**
 * Standard uniform-bin Expected Calibration Error (default 15 bins, matching Psionic Ch 12).
 */
export const computeEce = (
  pairs: ReadonlyArray<BinaryProbOutcome>,
  numBins = CALIBRATION_DEFAULT_ECE_BINS
): number => {
  if (pairs.length === 0 || numBins < 1) return 0
  const counts = new Array<number>(numBins).fill(0)
  const sumProb = new Array<number>(numBins).fill(0)
  const sumPos = new Array<number>(numBins).fill(0)

  for (const { probability, positive } of pairs) {
    const clamped = Math.max(0, Math.min(1, probability))
    const idx = Math.min(numBins - 1, Math.floor(clamped * numBins))
    counts[idx]! += 1
    sumProb[idx]! += clamped
    sumPos[idx]! += positive ? 1 : 0
  }

  let ece = 0
  const n = pairs.length
  for (let i = 0; i < numBins; i++) {
    const c = counts[i]!
    if (c === 0) continue
    const avgConf = sumProb[i]! / c
    const avgAcc = sumPos[i]! / c
    ece += (c / n) * Math.abs(avgAcc - avgConf)
  }
  return ece
}

// ---------------------------------------------------------------------------
// Monotonic Bin Validation & Lookup
// ---------------------------------------------------------------------------

export const validateCalibrationBins = (
  binEdges: ReadonlyArray<number>,
  binValues: ReadonlyArray<number>
): string | null => {
  if (binEdges.length < 2) {
    return "binEdges must contain at least 2 boundary points"
  }
  if (binEdges[0] !== 0 || binEdges[binEdges.length - 1] !== 1) {
    return "binEdges must start at 0 and end at 1"
  }
  for (let i = 0; i < binEdges.length; i++) {
    const edge = binEdges[i]!
    if (!Number.isFinite(edge) || edge < 0 || edge > 1) {
      return `binEdges[${i}] (${edge}) must be finite in [0, 1]`
    }
    if (i > 0 && binEdges[i - 1]! >= edge) {
      return `binEdges must be strictly ascending (index ${i - 1} >= index ${i})`
    }
  }
  if (binValues.length !== binEdges.length - 1) {
    return `binValues length (${binValues.length}) must equal binEdges.length - 1 (${binEdges.length - 1})`
  }
  for (let i = 0; i < binValues.length; i++) {
    const val = binValues[i]!
    if (!Number.isFinite(val) || val < 0 || val > 1) {
      return `binValues[${i}] (${val}) must be finite in [0, 1]`
    }
  }
  return null
}

const findBinIndex = (prob: number, binEdges: ReadonlyArray<number>): number => {
  const numBins = binEdges.length - 1
  for (let i = 0; i < numBins; i++) {
    const lo = binEdges[i]!
    const hi = binEdges[i + 1]!
    if (i === numBins - 1) {
      if (prob >= lo && prob <= hi) return i
    } else if (prob >= lo && prob < hi) {
      return i
    }
  }
  return numBins - 1
}

// ---------------------------------------------------------------------------
// Offline Binned Calibration Fitter
// ---------------------------------------------------------------------------

export interface FitBinnedCalibrationOptions {
  readonly traces: ReadonlyArray<DecisionTraceRecordV1>
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly positiveLabel?: string
  readonly numBins?: number
  readonly minSamples?: number
  readonly eceBins?: number
}

/**
 * Fits an offline consumer-side binned probability calibration map from recorded
 * decision traces. Refuses mixed-model or mixed-digest traces and insufficient sample counts.
 */
export const fitBinnedCalibrationMap = (
  options: FitBinnedCalibrationOptions
): BinnedCalibrationMapV1 => {
  const positiveLabel = options.positiveLabel ?? "true"
  const numBins = Math.max(1, Math.floor(options.numBins ?? 10))
  const minSamples = Math.max(CALIBRATION_MIN_SAMPLES_FLOOR, Math.floor(options.minSamples ?? CALIBRATION_MIN_SAMPLES_FLOOR))
  const eceBins = options.eceBins ?? CALIBRATION_DEFAULT_ECE_BINS

  if (!options.modelIdentity.trim()) {
    throw new CalibrationPinningError("identity_mismatch", "modelIdentity must be non-empty")
  }
  if (!options.questionSetDigest.trim()) {
    throw new CalibrationPinningError("digest_mismatch", "questionSetDigest must be non-empty")
  }
  if (options.traces.length < minSamples) {
    throw new CalibrationPinningError(
      "insufficient_samples",
      `calibration requires at least ${minSamples} traces; got ${options.traces.length}`
    )
  }

  const rawPairs: Array<BinaryProbOutcome> = []
  for (const trace of options.traces) {
    if (trace.modelIdentity !== options.modelIdentity) {
      throw new CalibrationPinningError(
        "identity_mismatch",
        `trace modelIdentity "${trace.modelIdentity}" does not match target "${options.modelIdentity}"`
      )
    }
    if (trace.questionSetDigest !== options.questionSetDigest) {
      throw new CalibrationPinningError(
        "digest_mismatch",
        `trace questionSetDigest "${trace.questionSetDigest}" does not match target "${options.questionSetDigest}"`
      )
    }
    const prob = trace.rawProbs[positiveLabel]
    if (prob === undefined || !Number.isFinite(prob) || prob < 0 || prob > 1) {
      throw new CalibrationPinningError(
        "invalid_probability",
        `trace missing valid rawProbs["${positiveLabel}"] in [0, 1]`
      )
    }
    rawPairs.push({ probability: prob, positive: trace.outcome === positiveLabel })
  }

  const binEdges: Array<number> = Array.from({ length: numBins + 1 }, (_, i) =>
    i === 0 ? 0 : i === numBins ? 1 : i / numBins
  )
  const binCounts = new Array<number>(numBins).fill(0)
  const binPositives = new Array<number>(numBins).fill(0)

  for (const pair of rawPairs) {
    const idx = findBinIndex(pair.probability, binEdges)
    binCounts[idx]! += 1
    if (pair.positive) {
      binPositives[idx]! += 1
    }
  }

  const binValues: Array<number> = binCounts.map((count, i) => {
    if (count === 0) {
      return (binEdges[i]! + binEdges[i + 1]!) / 2
    }
    return binPositives[i]! / count
  })

  const calibratedPairs: Array<BinaryProbOutcome> = rawPairs.map((pair) => {
    const idx = findBinIndex(pair.probability, binEdges)
    return { probability: binValues[idx]!, positive: pair.positive }
  })

  return {
    schema: DECISION_CALIBRATION_SCHEMA_ID,
    version: 1,
    modelIdentity: options.modelIdentity,
    questionSetDigest: options.questionSetDigest,
    binEdges,
    binValues,
    binCounts,
    sampleCount: rawPairs.length,
    eceBefore: computeEce(rawPairs, eceBins),
    eceAfter: computeEce(calibratedPairs, eceBins),
    brierBefore: computeBrierScore(rawPairs),
    brierAfter: computeBrierScore(calibratedPairs)
  }
}

// ---------------------------------------------------------------------------
// Fail-Closed Calibration Application
// ---------------------------------------------------------------------------

export interface ApplyCalibrationRequest {
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly rawProbability: number
  readonly positiveLabel?: string
  readonly negativeLabel?: string
  readonly minSamples?: number
}

/**
 * Fail-closed consumer calibration application.
 * Refuses any map where `modelIdentity` or `questionSetDigest` is empty or mismatches
 * the live request, `sampleCount` is below floor, or bin boundaries/values are invalid.
 */
export const applyCalibrationMap = (
  map: BinnedCalibrationMapV1,
  request: ApplyCalibrationRequest
): ApplyCalibrationResult => {
  if (!map.modelIdentity.trim() || map.modelIdentity !== request.modelIdentity) {
    return {
      ok: false,
      reason: "identity_mismatch",
      error: `Refusing calibration map: pinned modelIdentity "${map.modelIdentity}" !== live "${request.modelIdentity}"`
    }
  }
  if (!map.questionSetDigest.trim() || map.questionSetDigest !== request.questionSetDigest) {
    return {
      ok: false,
      reason: "digest_mismatch",
      error: `Refusing calibration map: pinned questionSetDigest "${map.questionSetDigest}" !== live "${request.questionSetDigest}"`
    }
  }
  const effectiveFloor = Math.max(
    CALIBRATION_MIN_SAMPLES_FLOOR,
    Math.floor(request.minSamples ?? CALIBRATION_MIN_SAMPLES_FLOOR)
  )
  if (!Number.isInteger(map.sampleCount) || map.sampleCount < effectiveFloor) {
    return {
      ok: false,
      reason: "insufficient_samples",
      error: `Refusing calibration map: sampleCount ${map.sampleCount} < floor ${effectiveFloor}`
    }
  }
  const binErr = validateCalibrationBins(map.binEdges, map.binValues)
  if (binErr !== null) {
    return {
      ok: false,
      reason: "invalid_bins",
      error: `Refusing calibration map: ${binErr}`
    }
  }
  if (!Number.isFinite(request.rawProbability) || request.rawProbability < 0 || request.rawProbability > 1) {
    return {
      ok: false,
      reason: "invalid_probability",
      error: `Invalid rawProbability ${String(request.rawProbability)}: must be finite in [0, 1]`
    }
  }

  const binIndex = findBinIndex(request.rawProbability, map.binEdges)
  const calibratedProbability = map.binValues[binIndex]!
  const posKey = request.positiveLabel ?? "true"
  const negKey = request.negativeLabel ?? "false"

  return {
    ok: true,
    rawProbability: request.rawProbability,
    calibratedProbability,
    calibratedProbs: {
      [posKey]: calibratedProbability,
      [negKey]: Math.max(0, Math.min(1, 1 - calibratedProbability))
    },
    binIndex
  }
}

export const applyCalibrationMapEffect = (
  map: BinnedCalibrationMapV1,
  request: ApplyCalibrationRequest
): Effect.Effect<
  Extract<ApplyCalibrationResult, { readonly ok: true }>,
  CalibrationPinningError
> => {
  const result = applyCalibrationMap(map, request)
  if (!result.ok) {
    return Effect.fail(new CalibrationPinningError(result.reason, result.error))
  }
  return Effect.succeed(result)
}
