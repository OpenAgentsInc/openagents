// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Native ReAnchor 5-fold Group-CV Fitter, #14606 D2)
/**
 * Native ReAnchor Coordinate-Wise 5-Fold Group-CV Fitter (`packages/shared/src/reanchor.ts`).
 *
 * Faithful TypeScript/Effect port of pre-Nuke `e7c9a1f3b3:crates/coder-one/src/study/reanchor.rs`,
 * inspired by DSPy's ReAnchor algorithm:
 *   1. Coordinate-wise midpoint candidate search (<= 40 rank-spaced candidates per coordinate):
 *      - `bool` / Noul: midpoints between neighboring observed probabilities + [0, 1]
 *      - `score` Cuts: midpoints between neighboring probability-weighted means within [lower, upper]
 *      - `choice` Weights: log-scale flip points in [1/16, 16] with midpoints taken in log space
 *   2. Deterministic tie-breaking: highest metric score, then widest midpoint gap, then lowest value.
 *   3. SHA-256 5-fold group-grouped cross-validation (`openagents.decision-fit.fold:<groupId>`),
 *      requiring strict improvement on BOTH training and pooled held-out CV predictions.
 *   4. Seeded deterministic task-cluster bootstrap 95% confidence intervals + Wilson intervals.
 *   5. Metrics: `f1`, `accuracy`, `expected_loss` (cost-weighted `fpCost` / `fnCost`), and
 *      `recall_at_precision` (with precision floor).
 *   6. Emits immutable `DecisionSettingsArtifactV1` pinned to `(modelIdentity, questionSetDigest,
 *      datasetRev, optimizer: "reanchor_coord_cv.v1", cvSummary, bootstrapCi)`.
 *
 * Strictly browser + Node safe (zero `node:*` imports; uses isomorphic `./sha256.ts`).
 */
import { Schema } from "effect"
import {
  DECISION_SETTINGS_SCHEMA_ID,
  DECISION_THRESHOLD_MIDPOINT,
  DecisionBlock,
  applyDecisionBlock,
  canonicalJsonStringify,
  computeScoreWeightedMean,
  validateCuts,
  type DecisionAnswer,
  type ScoreDecisionAnswer
} from "./decision-settings.ts"
import { sha256Hex, utf8Compare } from "./sha256.ts"

export const REANCHOR_CANDIDATE_CAP = 40
export const REANCHOR_FOLDS = 5
export const REANCHOR_WEIGHT_SPAN = 16.0
export const REANCHOR_FOLD_SALT = "openagents.decision-fit.fold:"
export const REANCHOR_OPTIMIZER_ID = "reanchor_coord_cv.v1" as const

// ---------------------------------------------------------------------------
// Core Types & Effect.Schema Contracts
// ---------------------------------------------------------------------------

export const ReAnchorKind = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("threshold")
  }),
  Schema.Struct({
    kind: Schema.Literal("cuts"),
    levels: Schema.Array(Schema.Number)
  }),
  Schema.Struct({
    kind: Schema.Literal("weights"),
    options: Schema.Array(Schema.String)
  })
])
export type ReAnchorKind = typeof ReAnchorKind.Type

export const ReAnchorSpec = Schema.Struct({
  name: Schema.String,
  spec: ReAnchorKind
})
export type ReAnchorSpec = typeof ReAnchorSpec.Type

export type ReAnchorCoordinate =
  | { readonly coordinate: "threshold" }
  | { readonly coordinate: "cut"; readonly index: number }
  | { readonly coordinate: "weight"; readonly option: string }

export const ReAnchorMetric = Schema.Union([
  Schema.Struct({
    metric: Schema.Literal("accuracy")
  }),
  Schema.Struct({
    metric: Schema.Literal("f1"),
    positive: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    metric: Schema.Literal("expected_loss"),
    fpCost: Schema.Number,
    fnCost: Schema.Number,
    positive: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    metric: Schema.Literal("recall_at_precision"),
    precisionFloor: Schema.Number,
    positive: Schema.optional(Schema.String)
  })
])
export type ReAnchorMetric = typeof ReAnchorMetric.Type

export const ReAnchorTally = Schema.Struct({
  examples: Schema.Number,
  correct: Schema.Number,
  truePositive: Schema.Number,
  falsePositive: Schema.Number,
  falseNegative: Schema.Number,
  trueNegative: Schema.Number
})
export type ReAnchorTally = typeof ReAnchorTally.Type

export const ReAnchorFoldResult = Schema.Struct({
  fold: Schema.Number,
  examples: Schema.Number,
  chosen: Schema.NullOr(Schema.Number),
  before: Schema.Number,
  after: Schema.Number
})
export type ReAnchorFoldResult = typeof ReAnchorFoldResult.Type

export const ReAnchorHeldOut = Schema.Struct({
  folds: Schema.Number,
  before: Schema.Number,
  after: Schema.Number,
  passed: Schema.Boolean,
  perFold: Schema.Array(ReAnchorFoldResult)
})
export type ReAnchorHeldOut = typeof ReAnchorHeldOut.Type

export const ReAnchorStep = Schema.Struct({
  setting: Schema.String,
  coordinate: Schema.String,
  before: DecisionBlock,
  proposed: Schema.NullOr(DecisionBlock),
  candidates: Schema.Number,
  trainBefore: Schema.Number,
  trainAfter: Schema.NullOr(Schema.Number),
  heldOut: Schema.NullOr(ReAnchorHeldOut),
  accepted: Schema.Boolean,
  why: Schema.String
})
export type ReAnchorStep = typeof ReAnchorStep.Type

export const ReAnchorCvSummary = Schema.Struct({
  folds: Schema.Number,
  groups: Schema.Number,
  examples: Schema.Number,
  trainBefore: Schema.Number,
  trainAfter: Schema.Number,
  cvBefore: Schema.Number,
  cvAfter: Schema.Number,
  acceptedSteps: Schema.Number,
  totalSteps: Schema.Number,
  steps: Schema.Array(ReAnchorStep)
})
export type ReAnchorCvSummary = typeof ReAnchorCvSummary.Type

export const ReAnchorIntervalSummary = Schema.Struct({
  score: Schema.Number,
  interval: Schema.Tuple([Schema.Number, Schema.Number]),
  tally: ReAnchorTally,
  precision: Schema.NullOr(Schema.Number),
  precisionWilson: Schema.NullOr(Schema.Tuple([Schema.Number, Schema.Number])),
  recall: Schema.NullOr(Schema.Number),
  recallWilson: Schema.NullOr(Schema.Tuple([Schema.Number, Schema.Number]))
})
export type ReAnchorIntervalSummary = typeof ReAnchorIntervalSummary.Type

export const ReAnchorBootstrapCi = Schema.Struct({
  examples: Schema.Number,
  tasks: Schema.Number,
  resamples: Schema.Number,
  seed: Schema.Number,
  before: ReAnchorIntervalSummary,
  after: ReAnchorIntervalSummary,
  difference: Schema.Number,
  differenceInterval: Schema.Tuple([Schema.Number, Schema.Number])
})
export type ReAnchorBootstrapCi = typeof ReAnchorBootstrapCi.Type

export const DecisionSettingsArtifactV1 = Schema.Struct({
  schema: Schema.Literal(DECISION_SETTINGS_SCHEMA_ID),
  version: Schema.Literal(1),
  modelIdentity: Schema.String,
  questionSetDigest: Schema.String,
  datasetRev: Schema.String,
  optimizer: Schema.Literal(REANCHOR_OPTIMIZER_ID),
  metric: Schema.String,
  settings: Schema.Record(Schema.String, DecisionBlock),
  cvSummary: ReAnchorCvSummary,
  bootstrapCi: ReAnchorBootstrapCi,
  artifactDigest: Schema.String
})
export type DecisionSettingsArtifactV1 = typeof DecisionSettingsArtifactV1.Type

export interface ReAnchorExample<TContext = undefined> {
  readonly id: string
  /** Unit kept whole inside a single CV fold (e.g. trial or session id). */
  readonly group: string
  /** Unit resampled with replacement in task-cluster bootstrap (e.g. task id). */
  readonly task: string
  /** Recorded System One answers keyed by setting name. */
  readonly answers: Readonly<Record<string, DecisionAnswer>>
  /** Ground-truth label in the rule's label space (e.g. "true"/"false", level, option). */
  readonly label: string
  readonly context?: TContext
}

export type ReAnchorSettingsMap = Record<string, DecisionBlock>

export type ReAnchorRule<TContext = undefined> = (
  settings: Readonly<ReAnchorSettingsMap>,
  example: ReAnchorExample<TContext>
) => string

export interface ReAnchorCandidate {
  readonly decision: DecisionBlock
  readonly value: number
  readonly gap: number
}

// ---------------------------------------------------------------------------
// Metrics & Tally
// ---------------------------------------------------------------------------

export const getMetricPositiveLabel = (metric: ReAnchorMetric): string => {
  switch (metric.metric) {
    case "accuracy":
      return "true"
    case "f1":
    case "expected_loss":
    case "recall_at_precision":
      return metric.positive ?? "true"
  }
}

export const formatReAnchorMetricName = (metric: ReAnchorMetric): string => {
  switch (metric.metric) {
    case "accuracy":
      return "accuracy"
    case "f1":
      return "f1"
    case "expected_loss":
      return `expected_loss:fp=${metric.fpCost},fn=${metric.fnCost}`
    case "recall_at_precision":
      return `recall_at_precision:${metric.precisionFloor}`
  }
}

export const parseReAnchorMetric = (
  text: string,
  options?: { readonly positive?: string; readonly fpCost?: number; readonly fnCost?: number }
): ReAnchorMetric => {
  const trimmed = text.trim()
  const positive = options?.positive ?? "true"
  if (trimmed === "accuracy") {
    return { metric: "accuracy" }
  }
  if (trimmed === "f1") {
    return { metric: "f1", positive }
  }
  if (trimmed === "expected_loss" || trimmed === "expected-loss") {
    const fpCost = options?.fpCost ?? 1
    const fnCost = options?.fnCost ?? 1
    if (!Number.isFinite(fpCost) || fpCost < 0 || !Number.isFinite(fnCost) || fnCost < 0) {
      throw new Error(`Invalid expected_loss costs: fpCost=${fpCost}, fnCost=${fnCost}`)
    }
    return { metric: "expected_loss", fpCost, fnCost, positive }
  }
  if (trimmed.startsWith("recall_at_precision:") || trimmed.startsWith("recall-at-precision:")) {
    const rawFloor = trimmed.slice(trimmed.indexOf(":") + 1)
    const floor = Number(rawFloor)
    if (!Number.isFinite(floor) || floor < 0 || floor > 1) {
      throw new Error(`Invalid recall_at_precision floor "${rawFloor}": must be in [0, 1]`)
    }
    return { metric: "recall_at_precision", precisionFloor: floor, positive }
  }
  throw new Error(
    `Unknown ReAnchor metric "${text}": expected f1, accuracy, expected_loss, or recall_at_precision:FLOOR`
  )
}

export const computeTally = (
  pairs: ReadonlyArray<readonly [string, string]>,
  positive = "true"
): ReAnchorTally => {
  let examples = 0
  let correct = 0
  let truePositive = 0
  let falsePositive = 0
  let falseNegative = 0
  let trueNegative = 0
  for (const [prediction, label] of pairs) {
    examples += 1
    if (prediction === label) {
      correct += 1
    }
    const predPos = prediction === positive
    const labelPos = label === positive
    if (predPos && labelPos) truePositive += 1
    else if (predPos && !labelPos) falsePositive += 1
    else if (!predPos && labelPos) falseNegative += 1
    else trueNegative += 1
  }
  return { examples, correct, truePositive, falsePositive, falseNegative, trueNegative }
}

export const tallyPrecision = (tally: ReAnchorTally): number | null => {
  const calls = tally.truePositive + tally.falsePositive
  return calls > 0 ? tally.truePositive / calls : null
}

export const tallyRecall = (tally: ReAnchorTally): number | null => {
  const positives = tally.truePositive + tally.falseNegative
  return positives > 0 ? tally.truePositive / positives : null
}

/**
 * Scores `(prediction, label)` pairs under `metric`.
 * Higher is always better: for `expected_loss`, returns negative expected loss
 * `-((fpCost * FP + fnCost * FN) / N)` so maximizing score minimizes expected loss.
 */
export const scoreReAnchorMetric = (
  metric: ReAnchorMetric,
  pairs: ReadonlyArray<readonly [string, string]>
): number => {
  const tally = computeTally(pairs, getMetricPositiveLabel(metric))
  switch (metric.metric) {
    case "accuracy":
      return tally.examples === 0 ? 0 : tally.correct / tally.examples
    case "f1": {
      const denom = 2 * tally.truePositive + tally.falsePositive + tally.falseNegative
      return denom === 0 ? 0 : (2 * tally.truePositive) / denom
    }
    case "expected_loss": {
      if (tally.examples === 0) return 0
      const loss = (metric.fpCost * tally.falsePositive + metric.fnCost * tally.falseNegative) / tally.examples
      return -loss
    }
    case "recall_at_precision": {
      const precision = tallyPrecision(tally)
      if (precision === null) return -1.0
      if (precision >= metric.precisionFloor) {
        return tallyRecall(tally) ?? 0.0
      }
      return precision - 1.0
    }
  }
}

// ---------------------------------------------------------------------------
// Candidate Generation (<= 40 rank-spaced midpoints per coordinate)
// ---------------------------------------------------------------------------

export const getSpecCoordinates = (spec: ReAnchorSpec): Array<ReAnchorCoordinate> => {
  switch (spec.spec.kind) {
    case "threshold":
      return [{ coordinate: "threshold" }]
    case "cuts": {
      const count = Math.max(0, spec.spec.levels.length - 1)
      return Array.from({ length: count }, (_, index) => ({ coordinate: "cut" as const, index }))
    }
    case "weights":
      return spec.spec.options.map((option) => ({ coordinate: "weight" as const, option }))
  }
}

const coordinateLabel = (coord: ReAnchorCoordinate): string => {
  switch (coord.coordinate) {
    case "threshold":
      return "threshold"
    case "cut":
      return `cuts[${coord.index}]`
    case "weight":
      return `weights.${coord.option}`
  }
}

/**
 * Computes midpoints and gaps between neighboring distinct sorted finite points.
 * Caps at `cap` (default 40) evenly spaced by rank while preserving ascending order.
 */
export const computeMidpoints = (
  points: ReadonlyArray<number>,
  cap = REANCHOR_CANDIDATE_CAP
): Array<{ readonly value: number; readonly gap: number }> => {
  const sorted = points.filter((p) => Number.isFinite(p)).sort((a, b) => a - b)
  const deduped: Array<number> = []
  for (const p of sorted) {
    if (deduped.length === 0 || Math.abs(p - deduped[deduped.length - 1]!) >= 1e-12) {
      deduped.push(p)
    }
  }
  const all: Array<{ readonly value: number; readonly gap: number }> = []
  for (let i = 0; i + 1 < deduped.length; i++) {
    const lo = deduped[i]!
    const hi = deduped[i + 1]!
    all.push({ value: lo + (hi - lo) / 2, gap: hi - lo })
  }
  if (all.length <= cap) {
    return all
  }
  const last = all.length - 1
  const pickedIndices = new Set<number>()
  const picked: Array<{ readonly value: number; readonly gap: number }> = []
  for (let k = 0; k < cap; k++) {
    const idx = Math.round((k * last) / (cap - 1))
    if (!pickedIndices.has(idx)) {
      pickedIndices.add(idx)
      picked.push(all[idx]!)
    }
  }
  return picked
}

export const startScoreCuts = (levels: ReadonlyArray<number>): Array<number> => {
  const sorted = [...levels].sort((a, b) => a - b)
  const cuts: Array<number> = []
  for (let i = 0; i + 1 < sorted.length; i++) {
    cuts.push((sorted[i]! + sorted[i + 1]!) / 2)
  }
  return cuts
}

export const generateCandidates = <TContext>(
  spec: ReAnchorSpec,
  coordinate: ReAnchorCoordinate,
  current: DecisionBlock,
  examples: ReadonlyArray<ReAnchorExample<TContext>>
): Array<ReAnchorCandidate> => {
  if (coordinate.coordinate === "threshold" && spec.spec.kind === "threshold") {
    const points: Array<number> = [0.0, 1.0]
    for (const ex of examples) {
      const answer = ex.answers[spec.name]
      if (answer && answer.kind === "bool" && Number.isFinite(answer.probability)) {
        points.push(Math.max(0, Math.min(1, answer.probability)))
      }
    }
    return computeMidpoints(points).map(({ value, gap }) => ({
      decision: { ...current, threshold: value },
      value,
      gap
    }))
  }

  if (coordinate.coordinate === "cut" && spec.spec.kind === "cuts") {
    const levels = [...spec.spec.levels].sort((a, b) => a - b)
    if (levels.length < 2) return []
    const base = current.cuts ? [...current.cuts] : startScoreCuts(levels)
    const index = coordinate.index
    if (index < 0 || index >= base.length) return []
    const lower = index === 0 ? levels[0]! : base[index - 1]!
    const upper = index + 1 < base.length ? base[index + 1]! : levels[levels.length - 1]!
    if (!(lower < upper)) return []

    const points: Array<number> = [lower, upper]
    for (const ex of examples) {
      const answer = ex.answers[spec.name]
      if (answer && answer.kind === "score") {
        const mean = computeScoreWeightedMean(answer as ScoreDecisionAnswer)
        if (mean > lower && mean < upper) {
          points.push(mean)
        }
      }
    }

    const candidates: Array<ReAnchorCandidate> = []
    for (const { value, gap } of computeMidpoints(points)) {
      const nextCuts = [...base]
      nextCuts[index] = value
      if (validateCuts(nextCuts) === null) {
        candidates.push({
          decision: { ...current, cuts: nextCuts },
          value,
          gap
        })
      }
    }
    return candidates
  }

  if (coordinate.coordinate === "weight" && spec.spec.kind === "weights") {
    const option = coordinate.option
    const base: Record<string, number> = { ...(current.weights ?? {}) }
    const weightOf = (name: string): number => base[name] ?? 1.0
    const logSpan = Math.log(REANCHOR_WEIGHT_SPAN)
    const points: Array<number> = [-logSpan, logSpan]

    for (const ex of examples) {
      const answer = ex.answers[spec.name]
      if (answer && answer.kind === "choice") {
        const own = answer.probabilities[option]
        if (own === undefined || !(own > 0)) continue
        let maxOther = 0
        for (const [otherName, prob] of Object.entries(answer.probabilities)) {
          if (otherName === option) continue
          const weighted = prob * weightOf(otherName)
          if (weighted > maxOther) {
            maxOther = weighted
          }
        }
        if (maxOther > 0) {
          const logFlip = Math.log(maxOther / own)
          if (Math.abs(logFlip) < logSpan) {
            points.push(logFlip)
          }
        }
      }
    }

    return computeMidpoints(points).map(({ value: logMid, gap }) => {
      const value = Math.exp(logMid)
      return {
        decision: {
          ...current,
          weights: { ...base, [option]: value }
        },
        value,
        gap
      }
    })
  }

  return []
}

// ---------------------------------------------------------------------------
// SHA-256 Group-Grouped 5-Fold CV Assignment
// ---------------------------------------------------------------------------

/**
 * Stateless SHA-256 bucket assignment for a single group:
 * `sha256("openagents.decision-fit.fold:" + groupId) % k`.
 */
export const hashGroupFoldBucket = (groupId: string, folds = REANCHOR_FOLDS): number => {
  const k = Math.max(1, Math.floor(folds))
  const digestHex = sha256Hex(`${REANCHOR_FOLD_SALT}${groupId}`)
  const head = BigInt(`0x${digestHex.slice(0, 16)}`)
  return Number(head % BigInt(k))
}

/**
 * Deterministic balanced group-grouped fold assignment matching `e7c9a1f3b3`:
 * distinct group IDs are ordered by `sha256("openagents.decision-fit.fold:" + groupId)`
 * and dealt round-robin into `min(maxFolds, distinctGroups)` folds so whole groups
 * never split across train/test and fold sizes stay balanced.
 */
export const assignGroupFolds = (
  groups: Iterable<string>,
  maxFolds = REANCHOR_FOLDS
): Map<string, number> => {
  const distinct = Array.from(new Set(groups))
  const keyed = distinct
    .map((group) => ({
      group,
      digest: sha256Hex(`${REANCHOR_FOLD_SALT}${group}`)
    }))
    .sort((a, b) => utf8Compare(a.digest, b.digest) || utf8Compare(a.group, b.group))

  const k = Math.max(1, Math.min(maxFolds, keyed.length))
  const assignment = new Map<string, number>()
  for (let rank = 0; rank < keyed.length; rank++) {
    assignment.set(keyed[rank]!.group, rank % k)
  }
  return assignment
}

// ---------------------------------------------------------------------------
// Selection, Held-Out CV, and Coordinate-Wise Fitting
// ---------------------------------------------------------------------------

const predictPairs = <TContext>(
  rule: ReAnchorRule<TContext>,
  settings: Readonly<ReAnchorSettingsMap>,
  examples: ReadonlyArray<ReAnchorExample<TContext>>
): Array<readonly [string, string]> => examples.map((ex) => [rule(settings, ex), ex.label] as const)

const scoreOnExamples = <TContext>(
  metric: ReAnchorMetric,
  rule: ReAnchorRule<TContext>,
  settings: Readonly<ReAnchorSettingsMap>,
  examples: ReadonlyArray<ReAnchorExample<TContext>>
): number => scoreReAnchorMetric(metric, predictPairs(rule, settings, examples))

/**
 * Default single-setting rule for direct evaluation of one named setting.
 */
export const singleSettingRule =
  (settingName: string): ReAnchorRule<unknown> =>
  (settings, example) => {
    const answer = example.answers[settingName]
    if (!answer) return ""
    return applyDecisionBlock(answer, settings[settingName]) ?? ""
  }

/**
 * Selects the best candidate for one coordinate on `examples`.
 * Deterministic tie-breaking: highest score -> widest gap -> lowest candidate value.
 */
export const selectBestCandidate = <TContext>(
  spec: ReAnchorSpec,
  coordinate: ReAnchorCoordinate,
  settings: Readonly<ReAnchorSettingsMap>,
  examples: ReadonlyArray<ReAnchorExample<TContext>>,
  metric: ReAnchorMetric,
  rule: ReAnchorRule<TContext>
): { readonly candidate: ReAnchorCandidate; readonly score: number; readonly count: number } | null => {
  const current = settings[spec.name] ?? {}
  const found = generateCandidates(spec, coordinate, current, examples)
  if (found.length === 0) return null

  let best: ReAnchorCandidate | null = null
  let bestScore = -Infinity

  // Candidates come in strictly ascending value order, so strictly ">" on score
  // or (equal score && strictly ">" on gap) automatically keeps the lowest value on full ties.
  for (const candidate of found) {
    const trial: ReAnchorSettingsMap = { ...settings, [spec.name]: candidate.decision }
    const score = scoreOnExamples(metric, rule, trial, examples)
    const isBetter =
      best === null ||
      score > bestScore ||
      (score === bestScore && candidate.gap > best.gap)
    if (isBetter) {
      best = candidate
      bestScore = score
    }
  }

  return best === null ? null : { candidate: best, score: bestScore, count: found.length }
}

const evaluateHeldOutCv = <TContext>(
  spec: ReAnchorSpec,
  coordinate: ReAnchorCoordinate,
  settings: Readonly<ReAnchorSettingsMap>,
  examples: ReadonlyArray<ReAnchorExample<TContext>>,
  metric: ReAnchorMetric,
  rule: ReAnchorRule<TContext>,
  maxFolds = REANCHOR_FOLDS
): ReAnchorHeldOut => {
  const assignment = assignGroupFolds(
    examples.map((e) => e.group),
    maxFolds
  )
  let maxFoldIdx = -1
  for (const fold of assignment.values()) {
    if (fold > maxFoldIdx) maxFoldIdx = fold
  }
  const k = maxFoldIdx + 1
  if (k < 2) {
    return {
      folds: k,
      before: 0,
      after: 0,
      passed: false,
      perFold: []
    }
  }

  const pooledBefore: Array<readonly [string, string]> = []
  const pooledAfter: Array<readonly [string, string]> = []
  const perFold: Array<ReAnchorFoldResult> = []

  for (let fold = 0; fold < k; fold++) {
    const test: Array<ReAnchorExample<TContext>> = []
    const train: Array<ReAnchorExample<TContext>> = []
    for (const ex of examples) {
      if (assignment.get(ex.group) === fold) test.push(ex)
      else train.push(ex)
    }

    const currentTrain = scoreOnExamples(metric, rule, settings, train)
    let chosenSettings: ReAnchorSettingsMap = { ...settings }
    let chosen: number | null = null

    const picked = selectBestCandidate(spec, coordinate, settings, train, metric, rule)
    if (picked !== null && picked.score > currentTrain) {
      chosen = picked.candidate.value
      chosenSettings = { ...settings, [spec.name]: picked.candidate.decision }
    }

    const beforePairs = predictPairs(rule, settings, test)
    const afterPairs = predictPairs(rule, chosenSettings, test)
    perFold.push({
      fold,
      examples: test.length,
      chosen,
      before: scoreReAnchorMetric(metric, beforePairs),
      after: scoreReAnchorMetric(metric, afterPairs)
    })
    pooledBefore.push(...beforePairs)
    pooledAfter.push(...afterPairs)
  }

  const before = scoreReAnchorMetric(metric, pooledBefore)
  const after = scoreReAnchorMetric(metric, pooledAfter)
  return {
    folds: k,
    before,
    after,
    passed: after > before,
    perFold
  }
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG, Wilson Interval & Task-Cluster Bootstrap CI
// ---------------------------------------------------------------------------

/**
 * Deterministic 64-bit SplitMix64 PRNG (zero Math.random, bit-exact across platforms).
 */
class SeededRng {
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

  below(bound: number): number {
    if (bound <= 1) return 0
    return Number(this.nextUint64() % BigInt(bound))
  }
}

export const wilsonInterval95 = (
  successes: number,
  trials: number
): readonly [number, number] | null => {
  if (trials <= 0) return null
  const z = 1.959963984540054
  const z2 = z * z
  const p = successes / trials
  const denom = 1 + z2 / trials
  const center = (p + z2 / (2 * trials)) / denom
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials)) / denom
  return [Math.max(0, center - half), Math.min(1, center + half)] as const
}

const computePercentile = (sorted: ReadonlyArray<number>, q: number): number => {
  if (sorted.length === 0) return 0
  const idx = Math.round((sorted.length - 1) * q)
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))]!
}

const computeCi95 = (values: ReadonlyArray<number>): readonly [number, number] => {
  if (values.length === 0) return [0, 0] as const
  const sorted = [...values].sort((a, b) => a - b)
  return [computePercentile(sorted, 0.025), computePercentile(sorted, 0.975)] as const
}

const buildIntervalSummary = (
  metric: ReAnchorMetric,
  pairs: ReadonlyArray<readonly [string, string]>,
  resampledScores: ReadonlyArray<number>
): ReAnchorIntervalSummary => {
  const tally = computeTally(pairs, getMetricPositiveLabel(metric))
  const calls = tally.truePositive + tally.falsePositive
  const positives = tally.truePositive + tally.falseNegative
  return {
    score: scoreReAnchorMetric(metric, pairs),
    interval: computeCi95(resampledScores),
    tally,
    precision: tallyPrecision(tally),
    precisionWilson: wilsonInterval95(tally.truePositive, calls),
    recall: tallyRecall(tally),
    recallWilson: wilsonInterval95(tally.truePositive, positives)
  }
}

/**
 * Compares `before` and `after` settings using a seeded task-cluster bootstrap
 * (resampling whole tasks with replacement to respect within-task correlation).
 */
export const compareReAnchorBootstrap = <TContext>(
  metric: ReAnchorMetric,
  rule: ReAnchorRule<TContext>,
  before: Readonly<ReAnchorSettingsMap>,
  after: Readonly<ReAnchorSettingsMap>,
  examples: ReadonlyArray<ReAnchorExample<TContext>>,
  resamples = 1000,
  seed = 42
): ReAnchorBootstrapCi => {
  const byTask = new Map<
    string,
    {
      readonly before: Array<readonly [string, string]>
      readonly after: Array<readonly [string, string]>
    }
  >()
  for (const ex of examples) {
    let bucket = byTask.get(ex.task)
    if (!bucket) {
      bucket = { before: [], after: [] }
      byTask.set(ex.task, bucket)
    }
    bucket.before.push([rule(before, ex), ex.label])
    bucket.after.push([rule(after, ex), ex.label])
  }

  const taskKeys = Array.from(byTask.keys()).sort(utf8Compare)
  const tasks = taskKeys.map((key) => byTask.get(key)!)

  const allBefore: Array<readonly [string, string]> = []
  const allAfter: Array<readonly [string, string]> = []
  for (const t of tasks) {
    allBefore.push(...t.before)
    allAfter.push(...t.after)
  }

  const rng = new SeededRng(seed)
  const scoresBefore: Array<number> = []
  const scoresAfter: Array<number> = []
  const differences: Array<number> = []

  if (tasks.length > 0 && resamples > 0) {
    for (let r = 0; r < resamples; r++) {
      const sampleBefore: Array<readonly [string, string]> = []
      const sampleAfter: Array<readonly [string, string]> = []
      for (let i = 0; i < tasks.length; i++) {
        const picked = tasks[rng.below(tasks.length)]!
        sampleBefore.push(...picked.before)
        sampleAfter.push(...picked.after)
      }
      const b = scoreReAnchorMetric(metric, sampleBefore)
      const a = scoreReAnchorMetric(metric, sampleAfter)
      scoresBefore.push(b)
      scoresAfter.push(a)
      differences.push(a - b)
    }
  }

  const beforeSummary = buildIntervalSummary(metric, allBefore, scoresBefore)
  const afterSummary = buildIntervalSummary(metric, allAfter, scoresAfter)

  return {
    examples: allBefore.length,
    tasks: tasks.length,
    resamples,
    seed,
    before: beforeSummary,
    after: afterSummary,
    difference: afterSummary.score - beforeSummary.score,
    differenceInterval: computeCi95(differences)
  }
}

// ---------------------------------------------------------------------------
// Public Fit Entrypoint & Artifact Emission
// ---------------------------------------------------------------------------

export interface FitReAnchorOptions<TContext = undefined> {
  readonly specs: ReadonlyArray<ReAnchorSpec>
  readonly start?: Readonly<ReAnchorSettingsMap>
  readonly examples: ReadonlyArray<ReAnchorExample<TContext>>
  readonly metric: ReAnchorMetric
  readonly rule?: ReAnchorRule<TContext>
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly datasetRev: string
  readonly folds?: number
  readonly bootstrapResamples?: number
  readonly bootstrapSeed?: number
}

export interface FitReAnchorResult {
  readonly before: Readonly<ReAnchorSettingsMap>
  readonly after: Readonly<ReAnchorSettingsMap>
  readonly changed: Readonly<ReAnchorSettingsMap>
  readonly artifact: DecisionSettingsArtifactV1
}

const cloneBlock = (block?: DecisionBlock): DecisionBlock => ({
  ...(block?.threshold !== undefined ? { threshold: block.threshold } : {}),
  ...(block?.cuts !== undefined ? { cuts: [...block.cuts] } : {}),
  ...(block?.weights !== undefined ? { weights: { ...block.weights } } : {})
})

/**
 * Runs a full ReAnchor coordinate-wise 5-fold group-CV fit and emits an immutable
 * `DecisionSettingsArtifactV1` pinned to `(modelIdentity, questionSetDigest, datasetRev)`.
 */
export const fitReAnchor = <TContext = undefined>(
  options: FitReAnchorOptions<TContext>
): FitReAnchorResult => {
  if (!options.modelIdentity.trim()) {
    throw new Error("fitReAnchor requires a non-empty modelIdentity")
  }
  if (!options.questionSetDigest.trim()) {
    throw new Error("fitReAnchor requires a non-empty questionSetDigest")
  }
  if (!options.datasetRev.trim()) {
    throw new Error("fitReAnchor requires a non-empty datasetRev")
  }

  const maxFolds = options.folds ?? REANCHOR_FOLDS
  const resamples = options.bootstrapResamples ?? 500
  const seed = options.bootstrapSeed ?? 42

  const rule: ReAnchorRule<TContext> =
    options.rule ??
    (options.specs.length === 1
      ? (singleSettingRule(options.specs[0]!.name) as ReAnchorRule<TContext>)
      : (() => {
          throw new Error("fitReAnchor requires an explicit `rule` when fitting multiple specs")
        }))

  const settings: ReAnchorSettingsMap = {}
  if (options.start) {
    for (const [k, v] of Object.entries(options.start)) {
      settings[k] = cloneBlock(v)
    }
  }
  for (const spec of options.specs) {
    if (!settings[spec.name]) {
      settings[spec.name] =
        spec.spec.kind === "threshold" ? { threshold: DECISION_THRESHOLD_MIDPOINT } : {}
    }
  }

  const before: ReAnchorSettingsMap = {}
  for (const [k, v] of Object.entries(settings)) {
    before[k] = cloneBlock(v)
  }

  const trainBefore = scoreOnExamples(options.metric, rule, settings, options.examples)
  const steps: Array<ReAnchorStep> = []
  let acceptedSteps = 0

  for (const spec of options.specs) {
    for (const coordinate of getSpecCoordinates(spec)) {
      const current = cloneBlock(settings[spec.name])
      const currentScore = scoreOnExamples(options.metric, rule, settings, options.examples)
      const picked = selectBestCandidate(
        spec,
        coordinate,
        settings,
        options.examples,
        options.metric,
        rule
      )

      if (picked === null) {
        steps.push({
          setting: spec.name,
          coordinate: coordinateLabel(coordinate),
          before: current,
          proposed: null,
          candidates: 0,
          trainBefore: currentScore,
          trainAfter: null,
          heldOut: null,
          accepted: false,
          why: "no candidate: the answers give no value to try"
        })
        continue
      }

      if (picked.score <= currentScore) {
        steps.push({
          setting: spec.name,
          coordinate: coordinateLabel(coordinate),
          before: current,
          proposed: cloneBlock(picked.candidate.decision),
          candidates: picked.count,
          trainBefore: currentScore,
          trainAfter: picked.score,
          heldOut: null,
          accepted: false,
          why: "kept: no candidate scores strictly better on training"
        })
        continue
      }

      const check = evaluateHeldOutCv(
        spec,
        coordinate,
        settings,
        options.examples,
        options.metric,
        rule,
        maxFolds
      )

      let accepted = false
      let why: string
      if (check.passed) {
        accepted = true
        acceptedSteps += 1
        why = "accepted: better on training and on the held-out check"
        settings[spec.name] = cloneBlock(picked.candidate.decision)
      } else if (check.folds < 2) {
        why = "kept: fewer than two groups, so no held-out check can run"
      } else {
        why = "kept: better on training, but not on the held-out check"
      }

      steps.push({
        setting: spec.name,
        coordinate: coordinateLabel(coordinate),
        before: current,
        proposed: cloneBlock(picked.candidate.decision),
        candidates: picked.count,
        trainBefore: currentScore,
        trainAfter: picked.score,
        heldOut: check,
        accepted,
        why
      })
    }
  }

  const trainAfter = scoreOnExamples(options.metric, rule, settings, options.examples)
  const groups = new Set(options.examples.map((e) => e.group)).size
  const actualFolds = Math.min(maxFolds, groups)

  // Compute aggregate CV before/after across accepted steps (or initial baseline if none accepted)
  const firstHeldOut = steps.find((s) => s.heldOut !== null)?.heldOut ?? null
  const lastAcceptedHeldOut = [...steps].reverse().find((s) => s.accepted && s.heldOut !== null)?.heldOut ?? null
  const cvBefore = firstHeldOut ? firstHeldOut.before : trainBefore
  const cvAfter = lastAcceptedHeldOut ? lastAcceptedHeldOut.after : cvBefore

  const cvSummary: ReAnchorCvSummary = {
    folds: actualFolds,
    groups,
    examples: options.examples.length,
    trainBefore,
    trainAfter,
    cvBefore,
    cvAfter,
    acceptedSteps,
    totalSteps: steps.length,
    steps
  }

  const bootstrapCi = compareReAnchorBootstrap(
    options.metric,
    rule,
    before,
    settings,
    options.examples,
    resamples,
    seed
  )

  const changed: ReAnchorSettingsMap = {}
  for (const [name, decision] of Object.entries(settings)) {
    if (canonicalJsonStringify(before[name] ?? {}) !== canonicalJsonStringify(decision)) {
      changed[name] = cloneBlock(decision)
    }
  }

  const unsignedArtifact = {
    schema: DECISION_SETTINGS_SCHEMA_ID,
    version: 1 as const,
    modelIdentity: options.modelIdentity,
    questionSetDigest: options.questionSetDigest,
    datasetRev: options.datasetRev,
    optimizer: REANCHOR_OPTIMIZER_ID,
    metric: formatReAnchorMetricName(options.metric),
    settings,
    cvSummary,
    bootstrapCi
  }

  const artifactDigest = sha256Hex(canonicalJsonStringify(unsignedArtifact))
  const artifact: DecisionSettingsArtifactV1 = {
    ...unsignedArtifact,
    artifactDigest
  }

  return {
    before,
    after: settings,
    changed,
    artifact
  }
}
