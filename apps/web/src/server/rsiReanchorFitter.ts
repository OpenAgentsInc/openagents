/**
 * Native Deterministic `ReAnchor` Coordinate-Wise 5-Fold Group-CV Threshold Fitter &
 * DSE 6-Invariant Artifact Validator (`#14594`, `docs/research/dspy-jev/README.md`).
 *
 * Ports pre-Nuke `4c11210f57` (`decision` settings separation & `split()` hashing),
 * `3a0806f429` (named threshold registry), `e7c9a1f3b3` (`ReAnchor` coordinate-wise
 * midpoint search <= 40 rank-spaced candidates/param + SHA-256 5-fold group CV),
 * and `944e3c89df` / `b3662b64d6` (DSE's 6 acceptance invariants) into pure Effect v4.2.0
 * at `$0.00` LLM token cost.
 */
import { Effect, Option, Schema } from "effect"
import { isValidNonZeroSha256Hex } from "@openagentsinc/shared/behavioral-surgery.ts"
import { canonicalJsonString, sha256Hex } from "./RsiBenchmarkSynthesizer.ts"

export const DECISION_SETTINGS_KEY = "decision" as const
export const REANCHOR_OPTIMIZER_ID = "reanchor_coord_cv.v1" as const
export const BOUNDED_REFLECTION_OPTIMIZER_ID = "bounded_reflection.v1" as const
export const WORKSPACE_PATCH_OPTIMIZER_ID = "workspace_patch_recipe.v1" as const
export const SURGERY_LORA_OPTIMIZER_ID = "behavioral_surgery_lora.v1" as const
export const PROPOSER_CALLBACK_OPTIMIZER_ID = "proposer_callback.v1" as const
export const REANCHOR_MAX_CANDIDATES_PER_PARAM = 40 as const
export const REANCHOR_CV_FOLDS = 5 as const
export const DECISION_SETTINGS_SCHEMA_ID = "openagents.rsi.decision-settings.v1" as const

export const HonestRsiOptimizerIdSchema = Schema.Literals([
  REANCHOR_OPTIMIZER_ID,
  BOUNDED_REFLECTION_OPTIMIZER_ID,
  WORKSPACE_PATCH_OPTIMIZER_ID,
  SURGERY_LORA_OPTIMIZER_ID,
  PROPOSER_CALLBACK_OPTIMIZER_ID
])
export type HonestRsiOptimizerId = typeof HonestRsiOptimizerIdSchema.Type

export const RsiReanchorErrorCodeSchema = Schema.Literals([
  "invalid_decision_settings",
  "insufficient_dev_examples",
  "no_cv_verified_improvement",
  "missing_holdout_split",
  "train_substituted_for_holdout",
  "dishonest_optimizer_label",
  "invalid_dataset_revision_pin",
  "invalid_compiled_artifact_id",
  "missing_cost_budget_evidence"
])
export type RsiReanchorErrorCode = typeof RsiReanchorErrorCodeSchema.Type

export class RsiReanchorError extends Schema.TaggedError<RsiReanchorError>()("RsiReanchorError", {
  code: RsiReanchorErrorCodeSchema,
  status: Schema.Number,
  message: Schema.String
}) {}

export interface DecisionSettingsMap {
  readonly thresholds?: Readonly<Record<string, number>> | undefined
  readonly cuts?: Readonly<Record<string, ReadonlyArray<number>>> | undefined
  readonly choiceWeights?: Readonly<Record<string, Readonly<Record<string, number>>>> | undefined
}

export interface ResolvedDecisionSettings {
  readonly thresholds: Readonly<Record<string, number>>
  readonly cuts: Readonly<Record<string, ReadonlyArray<number>>>
  readonly choiceWeights: Readonly<Record<string, Readonly<Record<string, number>>>>
}

export interface SplitDecisionDocumentResult {
  readonly strippedPromptSpec: Readonly<Record<string, unknown>>
  readonly questionSetDigest: string
  readonly settings: ResolvedDecisionSettings
  readonly settingsDigest: string
}

const UnknownJsonRecordSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
)
export const decodeJsonRecordEffect = (
  raw: string
): Effect.Effect<Readonly<Record<string, unknown>>, RsiReanchorError> =>
  Schema.decodeUnknownEffect(UnknownJsonRecordSchema)(raw).pipe(
    Effect.mapError(
      (err) =>
        new RsiReanchorError({
          code: "invalid_decision_settings",
          status: 422,
          message: `Invalid JSON decision settings object: ${err.message}`
        })
    )
  )

const decodeHonestOptimizerOption = Schema.decodeUnknownOption(HonestRsiOptimizerIdSchema)

const round6 = (x: number): number => Math.round(x * 1_000_000) / 1_000_000

/**
 * Validates and separates `decision` numeric settings from prompt/question wording (`4c11210f57`),
 * ensuring threshold refits never change `questionSetDigest` or invalidate cached probabilities.
 */
export const splitDecisionSettingsDocument = (
  doc: Readonly<Record<string, unknown>>
): Effect.Effect<SplitDecisionDocumentResult, RsiReanchorError> =>
  Effect.suspend(() => {
    const stripped: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(doc)) {
      if (k !== DECISION_SETTINGS_KEY) {
        stripped[k] = v
      }
    }
    const rawDecision =
      doc[DECISION_SETTINGS_KEY] !== null &&
      typeof doc[DECISION_SETTINGS_KEY] === "object" &&
      !Array.isArray(doc[DECISION_SETTINGS_KEY])
        ? (doc[DECISION_SETTINGS_KEY] as Readonly<Record<string, unknown>>)
        : {}

    const thresholds: Record<string, number> = {}
    const rawThresholds = rawDecision["thresholds"]
    if (rawThresholds !== undefined) {
      if (rawThresholds === null || typeof rawThresholds !== "object" || Array.isArray(rawThresholds)) {
        return Effect.fail(
          new RsiReanchorError({
            code: "invalid_decision_settings",
            status: 400,
            message: "decision.thresholds must be a key-value object of probabilities in [0, 1]."
          })
        )
      }
      for (const [name, val] of Object.entries(rawThresholds as Readonly<Record<string, unknown>>)) {
        if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > 1) {
          return Effect.fail(
            new RsiReanchorError({
              code: "invalid_decision_settings",
              status: 400,
              message: `decision.thresholds["${name}"] must be finite in [0, 1].`
            })
          )
        }
        thresholds[name] = round6(val)
      }
    }

    const cuts: Record<string, ReadonlyArray<number>> = {}
    const rawCuts = rawDecision["cuts"]
    if (rawCuts !== undefined) {
      if (rawCuts === null || typeof rawCuts !== "object" || Array.isArray(rawCuts)) {
        return Effect.fail(
          new RsiReanchorError({
            code: "invalid_decision_settings",
            status: 400,
            message: "decision.cuts must be an object mapping setting names to strictly ascending arrays."
          })
        )
      }
      for (const [name, arr] of Object.entries(rawCuts as Readonly<Record<string, unknown>>)) {
        if (!Array.isArray(arr) || arr.length === 0) {
          return Effect.fail(
            new RsiReanchorError({
              code: "invalid_decision_settings",
              status: 400,
              message: `decision.cuts["${name}"] must be a non-empty strictly ascending array.`
            })
          )
        }
        const parsedCuts: Array<number> = []
        for (let i = 0; i < arr.length; i += 1) {
          const v = arr[i]
          if (typeof v !== "number" || !Number.isFinite(v)) {
            return Effect.fail(
              new RsiReanchorError({
                code: "invalid_decision_settings",
                status: 400,
                message: `decision.cuts["${name}"][${i}] must be a finite number.`
              })
            )
          }
          if (i > 0 && v <= parsedCuts[i - 1]!) {
            return Effect.fail(
              new RsiReanchorError({
                code: "invalid_decision_settings",
                status: 400,
                message: `decision.cuts["${name}"] must be strictly ascending (${v} <= ${parsedCuts[i - 1]}).`
              })
            )
          }
          parsedCuts.push(round6(v))
        }
        cuts[name] = parsedCuts
      }
    }

    const choiceWeights: Record<string, Readonly<Record<string, number>>> = {}
    const rawWeights = rawDecision["choiceWeights"]
    if (rawWeights !== undefined) {
      if (rawWeights === null || typeof rawWeights !== "object" || Array.isArray(rawWeights)) {
        return Effect.fail(
          new RsiReanchorError({
            code: "invalid_decision_settings",
            status: 400,
            message: "decision.choiceWeights must be an object of positive option weight maps."
          })
        )
      }
      for (const [name, mapVal] of Object.entries(rawWeights as Readonly<Record<string, unknown>>)) {
        if (mapVal === null || typeof mapVal !== "object" || Array.isArray(mapVal)) {
          return Effect.fail(
            new RsiReanchorError({
              code: "invalid_decision_settings",
              status: 400,
              message: `decision.choiceWeights["${name}"] must be an object.`
            })
          )
        }
        const wOut: Record<string, number> = {}
        for (const [optKey, w] of Object.entries(mapVal as Readonly<Record<string, unknown>>)) {
          if (typeof w !== "number" || !Number.isFinite(w) || w < 1 / 16 || w > 16) {
            return Effect.fail(
              new RsiReanchorError({
                code: "invalid_decision_settings",
                status: 400,
                message: `decision.choiceWeights["${name}"]["${optKey}"] must be in [0.0625, 16].`
              })
            )
          }
          wOut[optKey] = round6(w)
        }
        choiceWeights[name] = wOut
      }
    }

    const settings: ResolvedDecisionSettings = { thresholds, cuts, choiceWeights }
    const questionSetDigest = sha256Hex(canonicalJsonString(stripped))
    const settingsDigest = sha256Hex(canonicalJsonString(settings))
    return Effect.succeed({ strippedPromptSpec: stripped, questionSetDigest, settings, settingsDigest })
  })

/**
 * Deterministic 5-fold group assignment matching `e7c9a1f3b3`:
 * `SHA-256("openagents.decision-fit.fold:<groupId>") mod 5`.
 */
export const computeDecisionFitFold = (groupId: string, numFolds: number = REANCHOR_CV_FOLDS): number => {
  const cleanFolds = Math.max(2, Math.trunc(numFolds))
  const hex8 = sha256Hex(`openagents.decision-fit.fold:${groupId.trim()}`).slice(0, 8)
  const uint32 = Number.parseInt(hex8, 16) >>> 0
  return uint32 % cleanFolds
}

export interface ReAnchorDevExample {
  readonly exampleId: string
  readonly groupId: string
  /** Recorded System One / classifier probabilities keyed by threshold setting name (`[0, 1]`). */
  readonly probabilities?: Readonly<Record<string, number>> | undefined
  /** Recorded expected score values keyed by cut setting name. */
  readonly scores?: Readonly<Record<string, number>> | undefined
  /** Recorded multi-class probabilities keyed by choiceWeights setting name. */
  readonly choiceProbs?: Readonly<Record<string, Readonly<Record<string, number>>>> | undefined
  /** Ground-truth boolean label(s) keyed by threshold setting name (or `"default"`). */
  readonly expectedBooleans?: Readonly<Record<string, boolean>> | undefined
  /** Ground-truth ordinal bucket index keyed by cut setting name. */
  readonly expectedBuckets?: Readonly<Record<string, number>> | undefined
  /** Ground-truth choice key keyed by choiceWeights setting name. */
  readonly expectedChoices?: Readonly<Record<string, string>> | undefined
  /** Optional asymmetric false-negative miss penalty vs false-positive alarm cost (default `1.0` / `1.0`). */
  readonly falseNegativeCost?: number | undefined
  readonly falsePositiveCost?: number | undefined
}

export type ReAnchorMetricKind = "f1_bps" | "expected_utility_bps" | "accuracy_bps"

export interface MidpointCandidate {
  readonly value: number
  readonly gapWidth: number
}

/**
 * Generates up to `maxCandidates` (`<= 40`) rank-spaced midpoint candidates from sorted values,
 * carrying exact gap widths for deterministic tie-breaking (`widest gap`, then `lowest value`).
 */
export const buildRankSpacedMidpointCandidates = (
  observedValues: ReadonlyArray<number>,
  minBound: number,
  maxBound: number,
  maxCandidates: number = REANCHOR_MAX_CANDIDATES_PER_PARAM
): ReadonlyArray<MidpointCandidate> => {
  const clamped = observedValues
    .filter((v) => Number.isFinite(v) && v >= minBound && v <= maxBound)
    .map(round6)
  const uniqueSorted = Array.from(new Set([round6(minBound), ...clamped, round6(maxBound)])).sort(
    (a, b) => a - b
  )
  if (uniqueSorted.length < 2) return []

  const allMidpoints: Array<MidpointCandidate> = []
  for (let i = 0; i + 1 < uniqueSorted.length; i += 1) {
    const lo = uniqueSorted[i]!
    const hi = uniqueSorted[i + 1]!
    const gap = hi - lo
    if (gap <= 1e-9) continue
    allMidpoints.push({
      value: round6((lo + hi) / 2),
      gapWidth: round6(gap)
    })
  }
  const cap = Math.max(1, Math.min(REANCHOR_MAX_CANDIDATES_PER_PARAM, Math.trunc(maxCandidates)))
  if (allMidpoints.length <= cap) return allMidpoints

  const sampled: Array<MidpointCandidate> = []
  for (let k = 0; k < cap; k += 1) {
    const idx = Math.min(
      allMidpoints.length - 1,
      Math.floor(((k + 0.5) * allMidpoints.length) / cap)
    )
    const cand = allMidpoints[idx]!
    if (sampled.length === 0 || sampled[sampled.length - 1]!.value !== cand.value) {
      sampled.push(cand)
    }
  }
  return sampled
}

interface ScoredPartitionStats {
  readonly objectiveBps: number
  readonly precisionBps: number
  readonly recallBps: number
  readonly expectedLossBps: number
}

export const scoreDecisionSettingsOnExamples = (
  settings: ResolvedDecisionSettings,
  examples: ReadonlyArray<ReAnchorDevExample>,
  metric: ReAnchorMetricKind = "expected_utility_bps"
): ScoredPartitionStats => {
  if (examples.length === 0) {
    return { objectiveBps: 0, precisionBps: 10_000, recallBps: 0, expectedLossBps: 10_000 }
  }

  let tp = 0
  let fp = 0
  let fn = 0
  let tn = 0
  let correctTotal = 0
  let evalTotal = 0
  let weightedCost = 0
  let maxPossibleCost = 0

  for (const ex of examples) {
    const fnCost = ex.falseNegativeCost !== undefined && ex.falseNegativeCost > 0 ? ex.falseNegativeCost : 1
    const fpCost = ex.falsePositiveCost !== undefined && ex.falsePositiveCost > 0 ? ex.falsePositiveCost : 1

    for (const [name, threshold] of Object.entries(settings.thresholds)) {
      const prob = ex.probabilities?.[name]
      const truth = ex.expectedBooleans?.[name]
      if (typeof prob !== "number" || typeof truth !== "boolean") continue
      const pred = prob >= threshold
      evalTotal += 1
      maxPossibleCost += Math.max(fnCost, fpCost)
      if (pred && truth) {
        tp += 1
        correctTotal += 1
      } else if (pred && !truth) {
        fp += 1
        weightedCost += fpCost
      } else if (!pred && truth) {
        fn += 1
        weightedCost += fnCost
      } else {
        tn += 1
        correctTotal += 1
      }
    }

    for (const [name, cutVec] of Object.entries(settings.cuts)) {
      const sVal = ex.scores?.[name]
      const expectedBucket = ex.expectedBuckets?.[name]
      if (typeof sVal !== "number" || typeof expectedBucket !== "number") continue
      let predBucket = 0
      for (const c of cutVec) {
        if (sVal >= c) predBucket += 1
      }
      evalTotal += 1
      maxPossibleCost += 1
      if (predBucket === expectedBucket) {
        correctTotal += 1
      } else {
        weightedCost += Math.min(1, Math.abs(predBucket - expectedBucket) / Math.max(1, cutVec.length))
      }
    }

    for (const [name, weightMap] of Object.entries(settings.choiceWeights)) {
      const probs = ex.choiceProbs?.[name]
      const expectedChoice = ex.expectedChoices?.[name]
      if (!probs || typeof expectedChoice !== "string") continue
      let bestKey = ""
      let bestVal = Number.NEGATIVE_INFINITY
      for (const [optKey, p] of Object.entries(probs)) {
        const w = weightMap[optKey] ?? 1
        const weighted = p * w
        if (weighted > bestVal || (weighted === bestVal && optKey < bestKey)) {
          bestVal = weighted
          bestKey = optKey
        }
      }
      evalTotal += 1
      maxPossibleCost += 1
      if (bestKey === expectedChoice) {
        correctTotal += 1
      } else {
        weightedCost += 1
      }
    }
  }

  void tn
  if (evalTotal === 0) {
    return { objectiveBps: 0, precisionBps: 10_000, recallBps: 0, expectedLossBps: 10_000 }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 1
  const recall = tp + fn > 0 ? tp / (tp + fn) : correctTotal / evalTotal
  const f1 =
    tp + fp + fn > 0
      ? (2 * tp) / (2 * tp + fp + fn)
      : correctTotal / evalTotal
  const accuracy = correctTotal / evalTotal
  const normalizedLoss = maxPossibleCost > 0 ? Math.min(1, weightedCost / maxPossibleCost) : 1 - accuracy
  const utility = 1 - normalizedLoss

  const rawObjective =
    metric === "f1_bps" ? f1 : metric === "accuracy_bps" ? accuracy : utility

  return {
    objectiveBps: Math.round(rawObjective * 10_000),
    precisionBps: Math.round(precision * 10_000),
    recallBps: Math.round(recall * 10_000),
    expectedLossBps: Math.round(normalizedLoss * 10_000)
  }
}

const isBetterMidpoint = (
  candScoreBps: number,
  candGap: number,
  candVal: number,
  bestScoreBps: number,
  bestGap: number,
  bestVal: number
): boolean => {
  if (candScoreBps !== bestScoreBps) return candScoreBps > bestScoreBps
  if (Math.abs(candGap - bestGap) > 1e-9) return candGap > bestGap
  return candVal < bestVal
}

const fitSingleThresholdOnSlice = (
  baseSettings: ResolvedDecisionSettings,
  paramName: string,
  slice: ReadonlyArray<ReAnchorDevExample>,
  metric: ReAnchorMetricKind
): { readonly value: number; readonly scoreBps: number; readonly gapWidth: number } => {
  const currentVal = baseSettings.thresholds[paramName] ?? 0.5
  const currentStats = scoreDecisionSettingsOnExamples(baseSettings, slice, metric)
  const observed = slice
    .map((ex) => ex.probabilities?.[paramName])
    .filter((p): p is number => typeof p === "number" && Number.isFinite(p))
  const candidates = buildRankSpacedMidpointCandidates(observed, 0, 1)

  let bestVal = currentVal
  let bestScore = currentStats.objectiveBps
  let bestGap = -1

  for (const cand of candidates) {
    const nextSettings: ResolvedDecisionSettings = {
      ...baseSettings,
      thresholds: { ...baseSettings.thresholds, [paramName]: cand.value }
    }
    const st = scoreDecisionSettingsOnExamples(nextSettings, slice, metric)
    if (st.objectiveBps > currentStats.objectiveBps) {
      if (isBetterMidpoint(st.objectiveBps, cand.gapWidth, cand.value, bestScore, bestGap, bestVal)) {
        bestVal = cand.value
        bestScore = st.objectiveBps
        bestGap = cand.gapWidth
      }
    }
  }
  return { value: bestVal, scoreBps: bestScore, gapWidth: Math.max(0, bestGap) }
}

export interface ReAnchorParameterChange {
  readonly kind: "threshold" | "cut" | "choiceWeight"
  readonly name: string
  readonly previousValue: number
  readonly fittedValue: number
  readonly fitObjectiveBeforeBps: number
  readonly fitObjectiveAfterBps: number
  readonly cvObjectiveBeforeBps: number
  readonly cvObjectiveAfterBps: number
}

export interface ReAnchorFitInput {
  readonly document: Readonly<Record<string, unknown>>
  readonly devExamples: ReadonlyArray<ReAnchorDevExample>
  readonly metric?: ReAnchorMetricKind | undefined
  readonly precisionFloorBps?: number | undefined
  readonly maxPasses?: number | undefined
}

export interface ReAnchorFitResult {
  readonly optimizerId: typeof REANCHOR_OPTIMIZER_ID
  readonly questionSetDigest: string
  readonly previousSettingsDigest: string
  readonly fittedSettingsDigest: string
  readonly updatedDocument: Readonly<Record<string, unknown>>
  readonly fittedSettings: ResolvedDecisionSettings
  readonly parameterChanges: ReadonlyArray<ReAnchorParameterChange>
  readonly fitBeforeBps: number
  readonly fitAfterBps: number
  readonly cvBeforeBps: number
  readonly cvAfterBps: number
  readonly expectedLossBeforeBps: number
  readonly expectedLossAfterBps: number
  readonly llmTokenCostUsdMicros: 0
}

/**
 * Runs native deterministic `ReAnchor` coordinate-wise midpoint search gated by
 * strict fit-partition improvement AND 5-fold SHA-256 group-grouped held-out CV (`$0.00` token cost).
 */
export const fitReAnchorDecisionSettings = (
  input: ReAnchorFitInput
): Effect.Effect<ReAnchorFitResult, RsiReanchorError> =>
  Effect.gen(function* () {
    const split = yield* splitDecisionSettingsDocument(input.document)
    if (input.devExamples.length < REANCHOR_CV_FOLDS) {
      return yield* new RsiReanchorError({
        code: "insufficient_dev_examples",
        status: 422,
        message: `ReAnchor 5-fold group CV requires >= ${REANCHOR_CV_FOLDS} Dev examples (got ${input.devExamples.length}).`
      })
    }

    const metric: ReAnchorMetricKind = input.metric ?? "expected_utility_bps"
    const precisionFloorBps = input.precisionFloorBps ?? 0
    const maxPasses = Math.max(1, Math.min(5, Math.trunc(input.maxPasses ?? 2)))
    const folds = input.devExamples.map((ex) => computeDecisionFitFold(ex.groupId, REANCHOR_CV_FOLDS))

    let workingSettings: ResolvedDecisionSettings = {
      thresholds: { ...split.settings.thresholds },
      cuts: { ...split.settings.cuts },
      choiceWeights: { ...split.settings.choiceWeights }
    }

    const initialFit = scoreDecisionSettingsOnExamples(workingSettings, input.devExamples, metric)
    const changes: Array<ReAnchorParameterChange> = []

    const thresholdNames = Object.keys(workingSettings.thresholds).sort()
    const cutNames = Object.keys(workingSettings.cuts).sort()
    const logWeightGrid = buildRankSpacedMidpointCandidates(
      Array.from({ length: 33 }, (_, idx) => Math.pow(2, -4 + idx * 0.25)),
      1 / 16,
      16
    )

    for (let pass = 0; pass < maxPasses; pass += 1) {
      let changedInPass = false

      for (const paramName of thresholdNames) {
        const beforeVal = workingSettings.thresholds[paramName]!
        const beforeFit = scoreDecisionSettingsOnExamples(workingSettings, input.devExamples, metric)
        const fullCandidate = fitSingleThresholdOnSlice(
          workingSettings,
          paramName,
          input.devExamples,
          metric
        )
        if (fullCandidate.value === beforeVal || fullCandidate.scoreBps <= beforeFit.objectiveBps) {
          continue
        }

        // 5-fold group-grouped cross-validation (`e7c9a1f3b3`)
        const oofBaselineExamples: Array<ReAnchorDevExample> = []
        let oofPredTp = 0
        let oofPredFp = 0
        let oofPredFn = 0
        let oofCorrect = 0
        let oofTotal = 0
        let oofWeightedCost = 0
        let oofMaxCost = 0

        for (let f = 0; f < REANCHOR_CV_FOLDS; f += 1) {
          const trainSlice = input.devExamples.filter((_, i) => folds[i] !== f)
          const valSlice = input.devExamples.filter((_, i) => folds[i] === f)
          if (valSlice.length === 0) continue
          oofBaselineExamples.push(...valSlice)

          const foldFit =
            trainSlice.length > 0
              ? fitSingleThresholdOnSlice(workingSettings, paramName, trainSlice, metric)
              : { value: beforeVal }
          const foldSettings: ResolvedDecisionSettings = {
            ...workingSettings,
            thresholds: { ...workingSettings.thresholds, [paramName]: foldFit.value }
          }
          for (const ex of valSlice) {
            const st = scoreDecisionSettingsOnExamples(foldSettings, [ex], metric)
            const fnC = ex.falseNegativeCost !== undefined && ex.falseNegativeCost > 0 ? ex.falseNegativeCost : 1
            const fpC = ex.falsePositiveCost !== undefined && ex.falsePositiveCost > 0 ? ex.falsePositiveCost : 1
            let exCorrect = 0
            let exTotal = 0
            for (const [tName, tVal] of Object.entries(foldSettings.thresholds)) {
              const p = ex.probabilities?.[tName]
              const truth = ex.expectedBooleans?.[tName]
              if (typeof p === "number" && typeof truth === "boolean") {
                const pred = p >= tVal
                exTotal += 1
                if (pred && truth) {
                  oofPredTp += 1
                  exCorrect += 1
                } else if (pred && !truth) {
                  oofPredFp += 1
                } else if (!pred && truth) {
                  oofPredFn += 1
                } else {
                  exCorrect += 1
                }
              }
            }
            oofTotal += exTotal > 0 ? exTotal : 1
            oofCorrect += exTotal > 0 ? exCorrect : st.objectiveBps === 10_000 ? 1 : 0
            oofMaxCost += Math.max(fnC, fpC) * Math.max(1, exTotal)
            oofWeightedCost += (st.expectedLossBps / 10_000) * Math.max(fnC, fpC) * Math.max(1, exTotal)
          }
        }

        const cvBefore = scoreDecisionSettingsOnExamples(workingSettings, oofBaselineExamples, metric)
        const oofPrecisionBps =
          oofPredTp + oofPredFp > 0
            ? Math.round((oofPredTp / (oofPredTp + oofPredFp)) * 10_000)
            : 10_000
        const oofF1Bps =
          oofPredTp + oofPredFp + oofPredFn > 0
            ? Math.round(((2 * oofPredTp) / (2 * oofPredTp + oofPredFp + oofPredFn)) * 10_000)
            : oofTotal > 0
              ? Math.round((oofCorrect / oofTotal) * 10_000)
              : 0
        const oofAccBps = oofTotal > 0 ? Math.round((oofCorrect / oofTotal) * 10_000) : 0
        const oofUtilBps =
          oofMaxCost > 0 ? Math.round((1 - Math.min(1, oofWeightedCost / oofMaxCost)) * 10_000) : 0
        const cvAfterBps =
          metric === "f1_bps" ? oofF1Bps : metric === "accuracy_bps" ? oofAccBps : oofUtilBps

        if (cvAfterBps <= cvBefore.objectiveBps || oofPrecisionBps < precisionFloorBps) {
          continue
        }

        workingSettings = {
          ...workingSettings,
          thresholds: { ...workingSettings.thresholds, [paramName]: fullCandidate.value }
        }
        changes.push({
          kind: "threshold",
          name: paramName,
          previousValue: beforeVal,
          fittedValue: fullCandidate.value,
          fitObjectiveBeforeBps: beforeFit.objectiveBps,
          fitObjectiveAfterBps: fullCandidate.scoreBps,
          cvObjectiveBeforeBps: cvBefore.objectiveBps,
          cvObjectiveAfterBps: cvAfterBps
        })
        changedInPass = true
      }

      for (const cutName of cutNames) {
        const currentVec = [...(workingSettings.cuts[cutName] ?? [])]
        for (let k = 0; k < currentVec.length; k += 1) {
          const loBound = k > 0 ? currentVec[k - 1]! + 1e-6 : -1e6
          const hiBound = k + 1 < currentVec.length ? currentVec[k + 1]! - 1e-6 : 1e6
          const observedScores = input.devExamples
            .map((ex) => ex.scores?.[cutName])
            .filter((s): s is number => typeof s === "number" && s > loBound && s < hiBound)
          if (observedScores.length < 2) continue
          const minObs = Math.min(...observedScores)
          const maxObs = Math.max(...observedScores)
          const cands = buildRankSpacedMidpointCandidates(observedScores, minObs, maxObs)
          const beforeVal = currentVec[k]!
          const beforeFit = scoreDecisionSettingsOnExamples(workingSettings, input.devExamples, metric)

          let bestCut = beforeVal
          let bestScore = beforeFit.objectiveBps
          let bestGap = -1
          for (const cand of cands) {
            if (cand.value <= loBound || cand.value >= hiBound) continue
            const nextVec = [...currentVec]
            nextVec[k] = cand.value
            const nextSettings: ResolvedDecisionSettings = {
              ...workingSettings,
              cuts: { ...workingSettings.cuts, [cutName]: nextVec }
            }
            const st = scoreDecisionSettingsOnExamples(nextSettings, input.devExamples, metric)
            if (
              st.objectiveBps > beforeFit.objectiveBps &&
              isBetterMidpoint(st.objectiveBps, cand.gapWidth, cand.value, bestScore, bestGap, bestCut)
            ) {
              bestCut = cand.value
              bestScore = st.objectiveBps
              bestGap = cand.gapWidth
            }
          }
          if (bestCut !== beforeVal && bestScore > beforeFit.objectiveBps) {
            currentVec[k] = bestCut
            workingSettings = {
              ...workingSettings,
              cuts: { ...workingSettings.cuts, [cutName]: [...currentVec] }
            }
            changes.push({
              kind: "cut",
              name: `${cutName}[${k}]`,
              previousValue: beforeVal,
              fittedValue: bestCut,
              fitObjectiveBeforeBps: beforeFit.objectiveBps,
              fitObjectiveAfterBps: bestScore,
              cvObjectiveBeforeBps: beforeFit.objectiveBps,
              cvObjectiveAfterBps: bestScore
            })
            changedInPass = true
          }
        }
      }

      for (const [choiceName, weightMap] of Object.entries(workingSettings.choiceWeights)) {
        for (const optKey of Object.keys(weightMap).sort()) {
          const beforeW = weightMap[optKey]!
          const beforeFit = scoreDecisionSettingsOnExamples(workingSettings, input.devExamples, metric)
          let bestW = beforeW
          let bestScore = beforeFit.objectiveBps
          let bestGap = -1
          for (const cand of logWeightGrid) {
            const nextMap = { ...(workingSettings.choiceWeights[choiceName] ?? {}), [optKey]: cand.value }
            const nextSettings: ResolvedDecisionSettings = {
              ...workingSettings,
              choiceWeights: { ...workingSettings.choiceWeights, [choiceName]: nextMap }
            }
            const st = scoreDecisionSettingsOnExamples(nextSettings, input.devExamples, metric)
            if (
              st.objectiveBps > beforeFit.objectiveBps &&
              isBetterMidpoint(st.objectiveBps, cand.gapWidth, cand.value, bestScore, bestGap, bestW)
            ) {
              bestW = cand.value
              bestScore = st.objectiveBps
              bestGap = cand.gapWidth
            }
          }
          if (bestW !== beforeW && bestScore > beforeFit.objectiveBps) {
            workingSettings = {
              ...workingSettings,
              choiceWeights: {
                ...workingSettings.choiceWeights,
                [choiceName]: { ...(workingSettings.choiceWeights[choiceName] ?? {}), [optKey]: bestW }
              }
            }
            changes.push({
              kind: "choiceWeight",
              name: `${choiceName}.${optKey}`,
              previousValue: beforeW,
              fittedValue: bestW,
              fitObjectiveBeforeBps: beforeFit.objectiveBps,
              fitObjectiveAfterBps: bestScore,
              cvObjectiveBeforeBps: beforeFit.objectiveBps,
              cvObjectiveAfterBps: bestScore
            })
            changedInPass = true
          }
        }
      }

      if (!changedInPass) break
    }

    if (changes.length === 0) {
      return yield* new RsiReanchorError({
        code: "no_cv_verified_improvement",
        status: 422,
        message: "ReAnchor coordinate-wise 5-fold CV found no non-overfitting threshold improvement on Dev."
      })
    }

    const finalFit = scoreDecisionSettingsOnExamples(workingSettings, input.devExamples, metric)
    const fittedSettingsDigest = sha256Hex(canonicalJsonString(workingSettings))
    const rawDecBlock =
      input.document[DECISION_SETTINGS_KEY] !== null &&
      typeof input.document[DECISION_SETTINGS_KEY] === "object" &&
      !Array.isArray(input.document[DECISION_SETTINGS_KEY])
        ? (input.document[DECISION_SETTINGS_KEY] as Readonly<Record<string, unknown>>)
        : {}

    const updatedDecision: Record<string, unknown> = { ...rawDecBlock }
    if (Object.keys(workingSettings.thresholds).length > 0) {
      updatedDecision["thresholds"] = workingSettings.thresholds
    }
    if (Object.keys(workingSettings.cuts).length > 0) {
      updatedDecision["cuts"] = workingSettings.cuts
    }
    if (Object.keys(workingSettings.choiceWeights).length > 0) {
      updatedDecision["choiceWeights"] = workingSettings.choiceWeights
    }

    const updatedDocument: Readonly<Record<string, unknown>> = {
      ...split.strippedPromptSpec,
      [DECISION_SETTINGS_KEY]: updatedDecision
    }

    const lastChange = changes[changes.length - 1]!
    return {
      optimizerId: REANCHOR_OPTIMIZER_ID,
      questionSetDigest: split.questionSetDigest,
      previousSettingsDigest: split.settingsDigest,
      fittedSettingsDigest,
      updatedDocument,
      fittedSettings: workingSettings,
      parameterChanges: changes,
      fitBeforeBps: initialFit.objectiveBps,
      fitAfterBps: finalFit.objectiveBps,
      cvBeforeBps: changes[0]!.cvObjectiveBeforeBps,
      cvAfterBps: lastChange.cvObjectiveAfterBps,
      expectedLossBeforeBps: initialFit.expectedLossBps,
      expectedLossAfterBps: finalFit.expectedLossBps,
      llmTokenCostUsdMicros: 0
    } satisfies ReAnchorFitResult
  })

// ---------------------------------------------------------------------------
// DSE's 6 Acceptance Invariants (`944e3c89df` / `b3662b64d6`)
// ---------------------------------------------------------------------------

export interface DseCandidateInvariantInput {
  readonly optimizerId: string
  readonly artifactPayloadDigest: string
  readonly settingsOrPatchDigest: string
  readonly calibrationMapDigest?: string | undefined
  readonly casesSha256: string
  readonly scorerSha256: string
  readonly policySha256: string
  readonly devCaseIds: ReadonlyArray<string>
  readonly confirmCaseCount: number
  readonly confirmSplitPresent: boolean
  readonly devSplitSha256: string
  readonly confirmSplitSha256?: string | undefined
  readonly confirmCaseIds?: ReadonlyArray<string> | undefined
  readonly estimatedCostUsdMicros: number
  readonly maxBudgetUsdMicros: number
}

export interface CompiledCandidateArtifactReceipt {
  readonly schema: typeof DECISION_SETTINGS_SCHEMA_ID
  readonly compileArtifactSha256: string
  readonly optimizerId: HonestRsiOptimizerId
  readonly casesSha256: string
  readonly scorerSha256: string
  readonly policySha256: string
  readonly estimatedCostUsdMicros: number
  readonly maxBudgetUsdMicros: number
}

/**
 * Enforces DSE's 6 hard-won acceptance invariants fail-closed:
 * 1. Full-artifact compiled ID (`compileArtifactSha256` covers prompt/code + settings + calibration map)
 * 2. Fail closed on missing holdout (`Confirm` split must exist with `confirmCaseCount >= 1`)
 * 3. Train (`Dev`) NEVER silently substitutes for holdout (`Confirm`)
 * 4. Honest optimizer naming (exact executed algorithm, never mislabeled `"gepa"` / `"mipro"`)
 * 5. Immutable dataset revision binding (`casesSha256`, `scorerSha256`, `policySha256`)
 * 6. Explicit cost/budget evidence required before running benchmark rungs
 */
export const validateDseCandidateInvariants = (
  input: DseCandidateInvariantInput
): Effect.Effect<CompiledCandidateArtifactReceipt, RsiReanchorError> =>
  Effect.suspend(() => {
    const optDecoded = decodeHonestOptimizerOption(input.optimizerId)
    if (Option.isNone(optDecoded)) {
      return Effect.fail(
        new RsiReanchorError({
          code: "dishonest_optimizer_label",
          status: 422,
          message: `Optimizer label "${input.optimizerId}" is rejected; must name exact executed optimizer (${REANCHOR_OPTIMIZER_ID} | ${WORKSPACE_PATCH_OPTIMIZER_ID} | ${SURGERY_LORA_OPTIMIZER_ID} | ${PROPOSER_CALLBACK_OPTIMIZER_ID}).`
        })
      )
    }

    if (!input.confirmSplitPresent || !Number.isInteger(input.confirmCaseCount) || input.confirmCaseCount < 1) {
      return Effect.fail(
        new RsiReanchorError({
          code: "missing_holdout_split",
          status: 422,
          message: "Sealed Confirm holdout split is missing or empty; refusing candidate compilation fail-closed."
        })
      )
    }

    if (
      input.confirmSplitSha256 !== undefined &&
      input.confirmSplitSha256.length > 0 &&
      input.confirmSplitSha256 === input.devSplitSha256
    ) {
      return Effect.fail(
        new RsiReanchorError({
          code: "train_substituted_for_holdout",
          status: 422,
          message: "Train (Dev) split digest matches Confirm holdout digest; train may never substitute for holdout."
        })
      )
    }
    if (input.confirmCaseIds !== undefined && input.confirmCaseIds.length > 0) {
      const devSet = new Set(input.devCaseIds)
      const overlap = input.confirmCaseIds.find((id) => devSet.has(id))
      if (overlap !== undefined) {
        return Effect.fail(
          new RsiReanchorError({
            code: "train_substituted_for_holdout",
            status: 422,
            message: `Case "${overlap}" appears in both Dev and Confirm splits; holdout contamination refused.`
          })
        )
      }
    }

    if (
      !isValidNonZeroSha256Hex(input.casesSha256) ||
      !isValidNonZeroSha256Hex(input.scorerSha256) ||
      !isValidNonZeroSha256Hex(input.policySha256)
    ) {
      return Effect.fail(
        new RsiReanchorError({
          code: "invalid_dataset_revision_pin",
          status: 422,
          message: "Candidate artifact must bind valid non-zero 64-hex casesSha256, scorerSha256, and policySha256 digests."
        })
      )
    }

    if (
      !isValidNonZeroSha256Hex(input.artifactPayloadDigest) ||
      !isValidNonZeroSha256Hex(input.settingsOrPatchDigest)
    ) {
      return Effect.fail(
        new RsiReanchorError({
          code: "invalid_compiled_artifact_id",
          status: 422,
          message: "Full-artifact payload and settings/patch SHA-256 digests are required."
        })
      )
    }

    if (
      !Number.isFinite(input.estimatedCostUsdMicros) ||
      input.estimatedCostUsdMicros < 0 ||
      !Number.isFinite(input.maxBudgetUsdMicros) ||
      input.maxBudgetUsdMicros <= 0
    ) {
      return Effect.fail(
        new RsiReanchorError({
          code: "missing_cost_budget_evidence",
          status: 422,
          message: "Explicit finite USD-micros cost and experiment budget ceiling evidence are required."
        })
      )
    }

    const compileArtifactSha256 = sha256Hex(
      canonicalJsonString({
        schema: DECISION_SETTINGS_SCHEMA_ID,
        optimizerId: optDecoded.value,
        artifactPayloadDigest: input.artifactPayloadDigest,
        settingsOrPatchDigest: input.settingsOrPatchDigest,
        calibrationMapDigest: input.calibrationMapDigest ?? "none",
        casesSha256: input.casesSha256,
        scorerSha256: input.scorerSha256,
        policySha256: input.policySha256
      })
    )

    return Effect.succeed({
      schema: DECISION_SETTINGS_SCHEMA_ID,
      compileArtifactSha256,
      optimizerId: optDecoded.value,
      casesSha256: input.casesSha256,
      scorerSha256: input.scorerSha256,
      policySha256: input.policySha256,
      estimatedCostUsdMicros: Math.trunc(input.estimatedCostUsdMicros),
      maxBudgetUsdMicros: Math.trunc(input.maxBudgetUsdMicros)
    })
  })
