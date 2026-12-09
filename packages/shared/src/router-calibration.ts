// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — One Router coder.route.v3 ReAnchor & Binned Calibration, #14607 D3)
/**
 * One Router (`coder.route.v3`) ReAnchor Threshold & Probability Calibration
 * (`packages/shared/src/router-calibration.ts`, Issue #14607 D3).
 *
 * Replaces One Router's static `0.5` (`AGR_SURE`) fallback guess with:
 *   1. Typed `coder.route.v3` JSONL record parser & user-override correction normalizer
 *      (e.g. `"use Codex"`, `"switch to claude"`, `"think harder"`, structured `user_override`).
 *   2. Canonical One Router decision question specifications & immutable `questionSetDigest`
 *      via `splitQuestionSettings` (stripping `decision` blocks so offline refits cost $0.00).
 *   3. Native ReAnchor 5-fold group-CV threshold fitting (`fitReAnchor`) for `router.fallback`
 *      plus optional per-question `router.engine` / `router.effort` choice-weight fitting.
 *   4. Per-model binned probability calibration (`fitBinnedCalibrationMap`) pinned to
 *      `(modelIdentity, questionSetDigest)` with fail-closed drift refusal (`applyCalibrationMap`).
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import { Schema } from "effect"
import {
  applyCalibrationMap,
  computeBrierScore,
  computeEce,
  fitBinnedCalibrationMap,
  type BinaryProbOutcome,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason,
  type DecisionTraceRecordV1
} from "./decision-calibration.ts"
import {
  DECISION_THRESHOLD_MIDPOINT,
  DecisionBlock,
  DecisionQuestionSpec,
  evaluateBoolThreshold,
  resolveDecisionThreshold,
  splitQuestionSettings
} from "./decision-settings.ts"
import {
  computeTally,
  fitReAnchor,
  scoreReAnchorMetric,
  type DecisionSettingsArtifactV1,
  type ReAnchorExample,
  type ReAnchorMetric,
  type ReAnchorSpec,
  type ReAnchorTally
} from "./reanchor.ts"

export const CODER_ROUTE_V3_SCHEMA_ID = "coder.route.v3" as const
export const CODER_ROUTE_V2_SCHEMA_ID = "coder.route.v2" as const

export const OneRouterEngineId = Schema.Literals(["claude", "codex", "micro", "psionic"])
export type OneRouterEngineId = typeof OneRouterEngineId.Type

export const OneRouterEffortId = Schema.Literals(["low", "medium", "high"])
export type OneRouterEffortId = typeof OneRouterEffortId.Type

export const RouterUserOverrideKind = Schema.Literals([
  "none",
  "engine",
  "effort",
  "difficulty",
  "station"
])
export type RouterUserOverrideKind = typeof RouterUserOverrideKind.Type

export const RouterUserOverride = Schema.Struct({
  kind: RouterUserOverrideKind,
  requestedEngine: Schema.optional(OneRouterEngineId),
  requestedEffort: Schema.optional(OneRouterEffortId),
  requestedDifficulty: Schema.optional(Schema.Number),
  requestedStation: Schema.optional(Schema.String),
  phrase: Schema.optional(Schema.String)
})
export type RouterUserOverride = typeof RouterUserOverride.Type

export const CoderRouteV3Outcome = Schema.Literals([
  "accepted",
  "overridden",
  "failed",
  "fallback_better"
])
export type CoderRouteV3Outcome = typeof CoderRouteV3Outcome.Type

export const CoderRouteV3Record = Schema.Struct({
  kind: Schema.optional(Schema.Literal("route")),
  schema: Schema.Literals([CODER_ROUTE_V3_SCHEMA_ID, CODER_ROUTE_V2_SCHEMA_ID]),
  ok: Schema.Boolean,
  source: Schema.String,
  modelIdentity: Schema.String,
  model: Schema.optional(Schema.String),
  engine: OneRouterEngineId,
  defaultEngine: Schema.optional(OneRouterEngineId),
  probability: Schema.Number,
  difficulty: Schema.Number,
  effort: OneRouterEffortId,
  eligibleMask: Schema.Number,
  blockedMask: Schema.Number,
  allowedMask: Schema.Number,
  ran: Schema.optional(Schema.String),
  why: Schema.optional(Schema.String),
  station: Schema.optional(Schema.String),
  namedEngine: Schema.optional(Schema.Boolean),
  namedStation: Schema.optional(Schema.Boolean),
  namedDepth: Schema.optional(Schema.Boolean),
  engineProbs: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  effortProbs: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  userOverride: Schema.optional(RouterUserOverride),
  outcome: Schema.optional(CoderRouteV3Outcome),
  groundTruthAccept: Schema.optional(Schema.Boolean),
  groundTruthEngine: Schema.optional(OneRouterEngineId),
  groundTruthEffort: Schema.optional(OneRouterEffortId),
  questionSetDigest: Schema.optional(Schema.String),
  groupId: Schema.String,
  taskId: Schema.String,
  timestampMs: Schema.optional(Schema.Number)
})
export type CoderRouteV3Record = typeof CoderRouteV3Record.Type

// ---------------------------------------------------------------------------
// Canonical One Router Question Specifications & Immutable Digest
// ---------------------------------------------------------------------------

export const ONE_ROUTER_DECISION_QUESTIONS: ReadonlyArray<DecisionQuestionSpec> = [
  {
    id: "router.fallback",
    kind: "bool",
    instructions:
      "Probability that the primary One Router engine pick should execute directly instead of falling back to the user's eligible default engine.",
    inputFields: ["task_summary", "eligible_engines", "station_report", "engine_probabilities"],
    decision: { threshold: DECISION_THRESHOLD_MIDPOINT }
  },
  {
    id: "router.engine",
    kind: "choice",
    instructions: "Choose the eligible coding or assistant engine best suited to the task.",
    inputFields: ["task_summary", "eligible_engines", "station_report"],
    options: ["claude", "codex", "micro", "psionic"]
  },
  {
    id: "router.effort",
    kind: "choice",
    instructions: "Choose the reasoning effort level required by the task.",
    inputFields: ["task_summary", "difficulty"],
    options: ["low", "medium", "high"]
  }
]

const SPLIT_ONE_ROUTER = splitQuestionSettings({
  questions: ONE_ROUTER_DECISION_QUESTIONS
})

/**
 * Immutable SHA-256 digest of `ONE_ROUTER_DECISION_QUESTIONS` with all `decision`
 * settings stripped. Modifying `router.fallback` threshold NEVER changes this digest.
 */
export const ONE_ROUTER_QUESTION_SET_DIGEST = SPLIT_ONE_ROUTER.questionSetDigest

// ---------------------------------------------------------------------------
// User Override Normalization & `coder.route.v3` Record Parsing
// ---------------------------------------------------------------------------

const isEffortId = (value: unknown): value is OneRouterEffortId =>
  value === "low" || value === "medium" || value === "high"

const normalizeEngineToken = (raw: string): OneRouterEngineId | undefined => {
  const lower = raw.trim().toLowerCase()
  if (lower === "claude" || lower === "claude code" || lower === "claude-code") return "claude"
  if (lower === "codex" || lower === "openai codex") return "codex"
  if (lower === "micro" || lower === "microcoder") return "micro"
  if (lower === "psionic" || lower === "local" || lower === "agent q") return "psionic"
  return undefined
}

/**
 * Normalizes a short user correction phrase (e.g. `"use Codex"`, `"think harder"`,
 * `"switch to Claude"`, `"run locally"`) into a structured `RouterUserOverride`.
 */
export const parseRouterUserOverridePhrase = (phrase: string): RouterUserOverride => {
  const trimmed = phrase.trim()
  const lower = trimmed.toLowerCase()
  if (!lower) {
    return { kind: "none" }
  }

  // Explicit engine overrides
  if (/\b(?:use|switch\s+to|try|run\s+with|route\s+to|pick)\s+codex\b/.test(lower) || lower === "codex") {
    return { kind: "engine", requestedEngine: "codex", phrase: trimmed }
  }
  if (
    /\b(?:use|switch\s+to|try|run\s+with|route\s+to|pick)\s+claude(?:\s+code)?\b/.test(lower) ||
    lower === "claude"
  ) {
    return { kind: "engine", requestedEngine: "claude", phrase: trimmed }
  }
  if (
    /\b(?:use|switch\s+to|try|run\s+with|route\s+to|pick)\s+(?:micro|microcoder)\b/.test(lower)
  ) {
    return { kind: "engine", requestedEngine: "micro", phrase: trimmed }
  }
  if (
    /\b(?:use|switch\s+to|try|run)\s+(?:psionic|local|locally|agent\s*q)\b/.test(lower) ||
    /\bkeep\s+(?:this|it)\s+local\b/.test(lower)
  ) {
    return { kind: "engine", requestedEngine: "psionic", phrase: trimmed }
  }

  // Explicit effort / depth overrides ("think harder", "more reasoning", "high effort")
  if (
    /\b(?:think\s+harder|try\s+harder|more\s+reasoning|deeper\s+reasoning|high\s+effort|use\s+opus|max\s+effort)\b/.test(
      lower
    )
  ) {
    return { kind: "effort", requestedEffort: "high", requestedDifficulty: 4, phrase: trimmed }
  }
  if (/\b(?:quick\s+answer|low\s+effort|faster|dont\s+overthink|don't\s+overthink)\b/.test(lower)) {
    return { kind: "effort", requestedEffort: "low", requestedDifficulty: 0, phrase: trimmed }
  }

  return { kind: "none", phrase: trimmed }
}

const parseRawUserOverride = (raw: unknown): RouterUserOverride | undefined => {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === "string") {
    const parsed = parseRouterUserOverridePhrase(raw)
    return parsed.kind === "none" && !parsed.phrase ? undefined : parsed
  }
  if (typeof raw !== "object") return undefined
  const obj = raw as Record<string, unknown>

  const phrase = typeof obj.phrase === "string" ? obj.phrase.trim() : undefined
  const requestedEngine =
    typeof obj.requestedEngine === "string"
      ? normalizeEngineToken(obj.requestedEngine)
      : typeof obj.requested_engine === "string"
        ? normalizeEngineToken(obj.requested_engine)
        : typeof obj.engine === "string"
          ? normalizeEngineToken(obj.engine)
          : undefined

  const rawEffort = obj.requestedEffort ?? obj.requested_effort ?? obj.effort
  const requestedEffort = isEffortId(rawEffort) ? rawEffort : undefined

  const rawDiff = obj.requestedDifficulty ?? obj.requested_difficulty ?? obj.difficulty
  const requestedDifficulty =
    typeof rawDiff === "number" && Number.isFinite(rawDiff) ? Math.round(rawDiff) : undefined

  const rawStation = obj.requestedStation ?? obj.requested_station ?? obj.station
  const requestedStation =
    typeof rawStation === "string" && rawStation.trim().length > 0 ? rawStation.trim() : undefined

  if (phrase && !requestedEngine && !requestedEffort && !requestedStation) {
    const fromPhrase = parseRouterUserOverridePhrase(phrase)
    if (fromPhrase.kind !== "none") {
      return {
        ...fromPhrase,
        ...(requestedDifficulty !== undefined ? { requestedDifficulty } : {})
      }
    }
  }

  const explicitKind = obj.kind
  const kind: RouterUserOverrideKind =
    explicitKind === "engine" ||
    explicitKind === "effort" ||
    explicitKind === "difficulty" ||
    explicitKind === "station" ||
    explicitKind === "none"
      ? explicitKind
      : requestedEngine
        ? "engine"
        : requestedEffort
          ? "effort"
          : requestedDifficulty !== undefined
            ? "difficulty"
            : requestedStation
              ? "station"
              : "none"

  return {
    kind,
    ...(requestedEngine !== undefined ? { requestedEngine } : {}),
    ...(requestedEffort !== undefined ? { requestedEffort } : {}),
    ...(requestedDifficulty !== undefined ? { requestedDifficulty } : {}),
    ...(requestedStation !== undefined ? { requestedStation } : {}),
    ...(phrase !== undefined ? { phrase } : {})
  }
}

const parseProbMap = (raw: unknown): Record<string, number> | undefined => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const out: Record<string, number> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) {
      out[k] = v
      count += 1
    }
  }
  return count > 0 ? out : undefined
}

const clampUnit = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * Parses a single `coder.route.v3` (or legacy `coder.route.v2`) JSON record line.
 * Returns `null` for non-route lines or malformed/incomplete records.
 */
export const parseCoderRouteV3Line = (
  line: string,
  index = 0
): CoderRouteV3Record | null => {
  const trimmed = line.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>

  if (obj.kind !== undefined && obj.kind !== "route") return null
  if (typeof obj.ok !== "boolean") return null

  const rawSchema = obj.schema
  const schema =
    rawSchema === CODER_ROUTE_V3_SCHEMA_ID || rawSchema === CODER_ROUTE_V2_SCHEMA_ID
      ? rawSchema
      : CODER_ROUTE_V3_SCHEMA_ID

  const engine =
    typeof obj.engine === "string" ? normalizeEngineToken(obj.engine) : undefined
  if (!engine) return null

  const probability =
    typeof obj.probability === "number" && Number.isFinite(obj.probability)
      ? clampUnit(obj.probability)
      : null
  if (probability === null) return null

  const source =
    typeof obj.source === "string" && obj.source.trim().length > 0
      ? obj.source.trim()
      : typeof obj.door === "string" && obj.door.trim().length > 0
        ? obj.door.trim()
        : "gemini-decision-1"

  const modelIdentity =
    typeof obj.modelIdentity === "string" && obj.modelIdentity.trim().length > 0
      ? obj.modelIdentity.trim()
      : typeof obj.model_identity === "string" && obj.model_identity.trim().length > 0
        ? obj.model_identity.trim()
        : source

  const difficulty =
    typeof obj.difficulty === "number" && Number.isFinite(obj.difficulty)
      ? Math.max(0, Math.min(4, Math.round(obj.difficulty)))
      : 2

  const effort: OneRouterEffortId = isEffortId(obj.effort) ? obj.effort : "medium"

  const eligibleMask =
    typeof obj.eligible_mask === "number"
      ? obj.eligible_mask
      : typeof obj.eligibleMask === "number"
        ? obj.eligibleMask
        : 15
  const blockedMask =
    typeof obj.blocked_mask === "number"
      ? obj.blocked_mask
      : typeof obj.blockedMask === "number"
        ? obj.blockedMask
        : 0
  const allowedMask =
    typeof obj.allowed_mask === "number"
      ? obj.allowed_mask
      : typeof obj.allowedMask === "number"
        ? obj.allowedMask
        : 15

  const defaultEngine =
    typeof obj.default_engine === "string"
      ? normalizeEngineToken(obj.default_engine)
      : typeof obj.defaultEngine === "string"
        ? normalizeEngineToken(obj.defaultEngine)
        : undefined

  const userOverride = parseRawUserOverride(obj.user_override ?? obj.userOverride)

  const probabilitiesObj =
    obj.probabilities && typeof obj.probabilities === "object" && !Array.isArray(obj.probabilities)
      ? (obj.probabilities as Record<string, unknown>)
      : undefined
  const engineProbs =
    parseProbMap(obj.engine_probs ?? obj.engineProbs ?? probabilitiesObj?.engine) ?? undefined
  const effortProbs =
    parseProbMap(obj.effort_probs ?? obj.effortProbs ?? probabilitiesObj?.effort) ?? undefined

  const rawOutcome = obj.outcome
  const outcome: CoderRouteV3Outcome | undefined =
    rawOutcome === "accepted" ||
    rawOutcome === "overridden" ||
    rawOutcome === "failed" ||
    rawOutcome === "fallback_better"
      ? rawOutcome
      : undefined

  const rawGtAccept = obj.ground_truth_accept ?? obj.groundTruthAccept
  const groundTruthAccept = typeof rawGtAccept === "boolean" ? rawGtAccept : undefined

  const rawGtEngine = obj.ground_truth_engine ?? obj.groundTruthEngine
  const groundTruthEngine =
    typeof rawGtEngine === "string" ? normalizeEngineToken(rawGtEngine) : undefined

  const rawGtEffort = obj.ground_truth_effort ?? obj.groundTruthEffort
  const groundTruthEffort = isEffortId(rawGtEffort) ? rawGtEffort : undefined

  const groupId =
    typeof obj.group_id === "string" && obj.group_id.trim().length > 0
      ? obj.group_id.trim()
      : typeof obj.groupId === "string" && obj.groupId.trim().length > 0
        ? obj.groupId.trim()
        : typeof obj.session_id === "string" && obj.session_id.trim().length > 0
          ? obj.session_id.trim()
          : `route_group_${index}`

  const taskId =
    typeof obj.task_id === "string" && obj.task_id.trim().length > 0
      ? obj.task_id.trim()
      : typeof obj.taskId === "string" && obj.taskId.trim().length > 0
        ? obj.taskId.trim()
        : groupId

  const qDigest =
    typeof obj.question_set_digest === "string" && obj.question_set_digest.trim().length > 0
      ? obj.question_set_digest.trim()
      : typeof obj.questionSetDigest === "string" && obj.questionSetDigest.trim().length > 0
        ? obj.questionSetDigest.trim()
        : undefined

  const ts =
    typeof obj.timestamp_ms === "number"
      ? obj.timestamp_ms
      : typeof obj.timestampMs === "number"
        ? obj.timestampMs
        : undefined

  return {
    kind: "route",
    schema,
    ok: obj.ok,
    source,
    modelIdentity,
    ...(typeof obj.model === "string" ? { model: obj.model } : {}),
    engine,
    ...(defaultEngine !== undefined ? { defaultEngine } : {}),
    probability,
    difficulty,
    effort,
    eligibleMask,
    blockedMask,
    allowedMask,
    ...(typeof obj.ran === "string" ? { ran: obj.ran } : {}),
    ...(typeof obj.why === "string"
      ? { why: obj.why }
      : typeof obj.text === "string"
        ? { why: obj.text }
        : {}),
    ...(typeof obj.station === "string" ? { station: obj.station } : {}),
    ...(typeof (obj.named_engine ?? obj.namedEngine) === "boolean"
      ? { namedEngine: Boolean(obj.named_engine ?? obj.namedEngine) }
      : {}),
    ...(typeof (obj.named_station ?? obj.namedStation) === "boolean"
      ? { namedStation: Boolean(obj.named_station ?? obj.namedStation) }
      : {}),
    ...(typeof (obj.named_depth ?? obj.namedDepth) === "boolean"
      ? { namedDepth: Boolean(obj.named_depth ?? obj.namedDepth) }
      : {}),
    ...(engineProbs !== undefined ? { engineProbs } : {}),
    ...(effortProbs !== undefined ? { effortProbs } : {}),
    ...(userOverride !== undefined ? { userOverride } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(groundTruthAccept !== undefined ? { groundTruthAccept } : {}),
    ...(groundTruthEngine !== undefined ? { groundTruthEngine } : {}),
    ...(groundTruthEffort !== undefined ? { groundTruthEffort } : {}),
    ...(qDigest !== undefined ? { questionSetDigest: qDigest } : {}),
    groupId,
    taskId,
    ...(ts !== undefined ? { timestampMs: ts } : {})
  }
}

/**
 * Parses a multi-line JSONL stream of `coder.route.v3` decision records.
 */
export const parseCoderRouteV3Jsonl = (jsonl: string): ReadonlyArray<CoderRouteV3Record> => {
  const records: Array<CoderRouteV3Record> = []
  const lines = jsonl.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const rec = parseCoderRouteV3Line(lines[i]!, i)
    if (rec !== null) {
      records.push(rec)
    }
  }
  return records
}

/**
 * Derives the binary ground-truth label for `router.fallback` ("true" = primary router pick
 * should be accepted; "false" = router should have fallen back to default / escalated):
 *   - Explicit `groundTruthAccept` wins when provided.
 *   - `userOverride` contradicting the picked engine (e.g. `"use Codex"` when router picked
 *     `claude`) or demanding deeper reasoning (`"think harder"` when effort was not `"high"`)
 *     marks the router pick as wrong (`false`).
 *   - `outcome === "overridden" | "failed" | "fallback_better"` marks `false`; `"accepted"` marks `true`.
 */
export const deriveRouterFallbackLabel = (record: CoderRouteV3Record): boolean => {
  if (record.groundTruthAccept !== undefined) {
    return record.groundTruthAccept
  }
  if (record.groundTruthEngine !== undefined && record.groundTruthEngine !== record.engine) {
    return false
  }
  if (record.userOverride && record.userOverride.kind !== "none") {
    if (
      record.userOverride.kind === "engine" &&
      record.userOverride.requestedEngine !== undefined &&
      record.userOverride.requestedEngine !== record.engine
    ) {
      return false
    }
    if (
      record.userOverride.kind === "effort" &&
      record.userOverride.requestedEffort !== undefined &&
      record.userOverride.requestedEffort !== record.effort
    ) {
      return false
    }
    if (
      record.userOverride.kind === "difficulty" &&
      record.userOverride.requestedDifficulty !== undefined &&
      record.userOverride.requestedDifficulty > record.difficulty
    ) {
      return false
    }
    if (
      record.userOverride.kind === "station" &&
      record.userOverride.requestedStation !== undefined &&
      record.userOverride.requestedStation !== record.station
    ) {
      return false
    }
  }
  if (
    record.outcome === "overridden" ||
    record.outcome === "failed" ||
    record.outcome === "fallback_better"
  ) {
    return false
  }
  return record.ok
}

// ---------------------------------------------------------------------------
// ReAnchor + Binned Calibration Fitter for One Router
// ---------------------------------------------------------------------------

export interface OneRouterEvalMetrics {
  readonly examples: number
  readonly ece: number
  readonly brier: number
  readonly f1: number
  readonly accuracy: number
  readonly expectedLoss: number
  readonly tally: ReAnchorTally
}

export interface CalibrateOneRouterOptions {
  readonly fitRecords: ReadonlyArray<CoderRouteV3Record>
  readonly holdoutRecords?: ReadonlyArray<CoderRouteV3Record> | undefined
  readonly modelIdentity: string
  readonly questionSetDigest?: string | undefined
  readonly datasetRev: string
  readonly metric?: ReAnchorMetric | undefined
  readonly fpCost?: number | undefined
  readonly fnCost?: number | undefined
  readonly numCalibrationBins?: number | undefined
  readonly minCalibrationSamples?: number | undefined
  readonly fitEngineWeights?: boolean | undefined
  readonly fitEffortWeights?: boolean | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
}

export interface OneRouterCalibrationResult {
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly baselineThreshold: number
  readonly fittedThreshold: number
  readonly settingsArtifact: DecisionSettingsArtifactV1
  readonly calibrationMap: BinnedCalibrationMapV1
  readonly engineWeightsArtifact?: DecisionSettingsArtifactV1 | undefined
  readonly effortWeightsArtifact?: DecisionSettingsArtifactV1 | undefined
  readonly fitMetricsBefore: OneRouterEvalMetrics
  readonly fitMetricsAfter: OneRouterEvalMetrics
  readonly holdoutMetricsBefore?: OneRouterEvalMetrics | undefined
  readonly holdoutMetricsAfter?: OneRouterEvalMetrics | undefined
}

const evaluateRouterRecords = (
  records: ReadonlyArray<CoderRouteV3Record>,
  threshold: number,
  fpCost: number,
  fnCost: number,
  calibration?: {
    readonly map: BinnedCalibrationMapV1
    readonly modelIdentity: string
    readonly questionSetDigest: string
  }
): OneRouterEvalMetrics => {
  const probPairs: Array<BinaryProbOutcome> = []
  const predPairs: Array<readonly [string, string]> = []

  for (const rec of records) {
    const positive = deriveRouterFallbackLabel(rec)
    let prob = rec.probability
    if (calibration) {
      const applied = applyCalibrationMap(calibration.map, {
        modelIdentity: calibration.modelIdentity,
        questionSetDigest: calibration.questionSetDigest,
        rawProbability: rec.probability
      })
      if (applied.ok) {
        prob = applied.calibratedProbability
      }
    }
    probPairs.push({ probability: prob, positive })
    const pred = evaluateBoolThreshold(prob, threshold) ? "true" : "false"
    predPairs.push([pred, positive ? "true" : "false"])
  }

  const tally = computeTally(predPairs, "true")
  const f1 = scoreReAnchorMetric({ metric: "f1", positive: "true" }, predPairs)
  const accuracy = scoreReAnchorMetric({ metric: "accuracy" }, predPairs)
  const negLoss = scoreReAnchorMetric(
    { metric: "expected_loss", fpCost, fnCost, positive: "true" },
    predPairs
  )

  return {
    examples: records.length,
    ece: computeEce(probPairs),
    brier: computeBrierScore(probPairs),
    f1,
    accuracy,
    expectedLoss: -negLoss,
    tally
  }
}

/**
 * Fits a pinned `DecisionSettingsArtifactV1` (`router.fallback`, replacing the static `0.5`
 * guess) and a pinned `BinnedCalibrationMapV1` from recorded `coder.route.v3` traces.
 * Evaluates raw vs calibrated ECE, Brier, F1, accuracy, and cost-weighted expected loss
 * on both the fit partition and an optional held-out partition.
 */
export const calibrateOneRouterFromRouteRecords = (
  options: CalibrateOneRouterOptions
): OneRouterCalibrationResult => {
  const questionSetDigest = options.questionSetDigest ?? ONE_ROUTER_QUESTION_SET_DIGEST
  const fpCost = options.fpCost ?? 2.0
  const fnCost = options.fnCost ?? 1.0
  const metric: ReAnchorMetric = options.metric ?? {
    metric: "expected_loss",
    fpCost,
    fnCost,
    positive: "true"
  }

  const baselineThreshold = resolveDecisionThreshold("router.fallback")

  const traces: Array<DecisionTraceRecordV1> = []
  const fallbackExamples: Array<ReAnchorExample> = []

  for (let i = 0; i < options.fitRecords.length; i += 1) {
    const rec = options.fitRecords[i]!
    const positive = deriveRouterFallbackLabel(rec)
    const label = positive ? "true" : "false"
    traces.push({
      id: `route_${i}`,
      settingName: "router.fallback",
      rawProbs: {
        true: rec.probability,
        false: Math.max(0, Math.min(1, 1 - rec.probability))
      },
      threshold: baselineThreshold,
      modelIdentity: options.modelIdentity,
      questionSetDigest,
      outcome: label,
      groupId: rec.groupId,
      taskId: rec.taskId,
      ...(rec.timestampMs !== undefined ? { timestampMs: rec.timestampMs } : {})
    })
  }

  // 1. Fit per-model binned probability calibration map pinned to (modelIdentity, questionSetDigest)
  const calibrationMap = fitBinnedCalibrationMap({
    traces,
    modelIdentity: options.modelIdentity,
    questionSetDigest,
    positiveLabel: "true",
    numBins: options.numCalibrationBins ?? 10,
    minSamples: options.minCalibrationSamples ?? 20
  })

  // 2. Build ReAnchor examples using calibrated probabilities so threshold & calibration compose cleanly
  for (let i = 0; i < options.fitRecords.length; i += 1) {
    const rec = options.fitRecords[i]!
    const positive = deriveRouterFallbackLabel(rec)
    const applied = applyCalibrationMap(calibrationMap, {
      modelIdentity: options.modelIdentity,
      questionSetDigest,
      rawProbability: rec.probability
    })
    const prob = applied.ok ? applied.calibratedProbability : rec.probability
    fallbackExamples.push({
      id: `route_${i}`,
      group: rec.groupId,
      task: rec.taskId,
      answers: {
        "router.fallback": {
          kind: "bool",
          probability: prob
        }
      },
      label: positive ? "true" : "false"
    })
  }

  const specs: ReadonlyArray<ReAnchorSpec> = [
    { name: "router.fallback", spec: { kind: "threshold" } }
  ]

  const fit = fitReAnchor({
    specs,
    start: { "router.fallback": { threshold: baselineThreshold } },
    examples: fallbackExamples,
    metric,
    modelIdentity: options.modelIdentity,
    questionSetDigest,
    datasetRev: options.datasetRev,
    bootstrapResamples: options.bootstrapResamples ?? 400,
    bootstrapSeed: options.bootstrapSeed ?? 42
  })

  const fittedThreshold = resolveDecisionThreshold("router.fallback", fit.artifact.settings)

  // 3. Optional choice-weight ReAnchor fits for `router.engine` and `router.effort`
  let engineWeightsArtifact: DecisionSettingsArtifactV1 | undefined = undefined
  if (options.fitEngineWeights) {
    const engineExamples: Array<ReAnchorExample> = []
    for (let i = 0; i < options.fitRecords.length; i += 1) {
      const rec = options.fitRecords[i]!
      if (!rec.engineProbs) continue
      const targetEngine =
        rec.groundTruthEngine ??
        (rec.userOverride?.kind === "engine" ? rec.userOverride.requestedEngine : undefined) ??
        rec.engine
      engineExamples.push({
        id: `engine_${i}`,
        group: rec.groupId,
        task: rec.taskId,
        answers: {
          "router.engine": {
            kind: "choice",
            choice: rec.engine,
            probabilities: rec.engineProbs
          }
        },
        label: targetEngine
      })
    }
    if (engineExamples.length >= 10) {
      engineWeightsArtifact = fitReAnchor({
        specs: [
          {
            name: "router.engine",
            spec: { kind: "weights", options: ["claude", "codex", "micro", "psionic"] }
          }
        ],
        examples: engineExamples,
        metric: { metric: "accuracy" },
        modelIdentity: options.modelIdentity,
        questionSetDigest,
        datasetRev: options.datasetRev,
        bootstrapResamples: options.bootstrapResamples ?? 200,
        bootstrapSeed: options.bootstrapSeed ?? 42
      }).artifact
    }
  }

  let effortWeightsArtifact: DecisionSettingsArtifactV1 | undefined = undefined
  if (options.fitEffortWeights) {
    const effortExamples: Array<ReAnchorExample> = []
    for (let i = 0; i < options.fitRecords.length; i += 1) {
      const rec = options.fitRecords[i]!
      if (!rec.effortProbs) continue
      const targetEffort =
        rec.groundTruthEffort ??
        (rec.userOverride?.kind === "effort" ? rec.userOverride.requestedEffort : undefined) ??
        rec.effort
      effortExamples.push({
        id: `effort_${i}`,
        group: rec.groupId,
        task: rec.taskId,
        answers: {
          "router.effort": {
            kind: "choice",
            choice: rec.effort,
            probabilities: rec.effortProbs
          }
        },
        label: targetEffort
      })
    }
    if (effortExamples.length >= 10) {
      effortWeightsArtifact = fitReAnchor({
        specs: [
          {
            name: "router.effort",
            spec: { kind: "weights", options: ["low", "medium", "high"] }
          }
        ],
        examples: effortExamples,
        metric: { metric: "accuracy" },
        modelIdentity: options.modelIdentity,
        questionSetDigest,
        datasetRev: options.datasetRev,
        bootstrapResamples: options.bootstrapResamples ?? 200,
        bootstrapSeed: options.bootstrapSeed ?? 42
      }).artifact
    }
  }

  const fitMetricsBefore = evaluateRouterRecords(
    options.fitRecords,
    baselineThreshold,
    fpCost,
    fnCost
  )
  const fitMetricsAfter = evaluateRouterRecords(
    options.fitRecords,
    fittedThreshold,
    fpCost,
    fnCost,
    {
      map: calibrationMap,
      modelIdentity: options.modelIdentity,
      questionSetDigest
    }
  )

  const holdoutMetricsBefore =
    options.holdoutRecords && options.holdoutRecords.length > 0
      ? evaluateRouterRecords(options.holdoutRecords, baselineThreshold, fpCost, fnCost)
      : undefined
  const holdoutMetricsAfter =
    options.holdoutRecords && options.holdoutRecords.length > 0
      ? evaluateRouterRecords(options.holdoutRecords, fittedThreshold, fpCost, fnCost, {
          map: calibrationMap,
          modelIdentity: options.modelIdentity,
          questionSetDigest
        })
      : undefined

  return {
    modelIdentity: options.modelIdentity,
    questionSetDigest,
    baselineThreshold,
    fittedThreshold,
    settingsArtifact: fit.artifact,
    calibrationMap,
    ...(engineWeightsArtifact !== undefined ? { engineWeightsArtifact } : {}),
    ...(effortWeightsArtifact !== undefined ? { effortWeightsArtifact } : {}),
    fitMetricsBefore,
    fitMetricsAfter,
    ...(holdoutMetricsBefore !== undefined ? { holdoutMetricsBefore } : {}),
    ...(holdoutMetricsAfter !== undefined ? { holdoutMetricsAfter } : {})
  }
}

// ---------------------------------------------------------------------------
// Live Consumer Helpers (Fail-Closed Drift Pinning for route.coax / CloudRouter)
// ---------------------------------------------------------------------------

/**
 * Resolves `router.fallback` threshold from a `DecisionSettingsArtifactV1` or raw settings
 * override map. Fails closed back to the canonical default (`0.5`) if the artifact's
 * `(modelIdentity, questionSetDigest)` does not match the live pinning context.
 */
export const resolveRouterFallbackThreshold = (
  source?: DecisionSettingsArtifactV1 | Readonly<Record<string, number | DecisionBlock>> | null,
  pinning?: {
    readonly modelIdentity: string
    readonly questionSetDigest?: string | undefined
  }
): { readonly threshold: number; readonly usedArtifact: boolean; readonly refusalReason?: CalibrationRefusalReason } => {
  const defaultThreshold = resolveDecisionThreshold("router.fallback")
  if (!source) {
    return { threshold: defaultThreshold, usedArtifact: false }
  }

  const isArtifact =
    typeof source === "object" &&
    "schema" in source &&
    "settings" in source &&
    "modelIdentity" in source &&
    "questionSetDigest" in source

  if (isArtifact) {
    const artifact = source as DecisionSettingsArtifactV1
    if (pinning) {
      if (artifact.modelIdentity !== pinning.modelIdentity) {
        return {
          threshold: defaultThreshold,
          usedArtifact: false,
          refusalReason: "identity_mismatch"
        }
      }
      const expectedDigest = pinning.questionSetDigest ?? ONE_ROUTER_QUESTION_SET_DIGEST
      if (artifact.questionSetDigest !== expectedDigest) {
        return {
          threshold: defaultThreshold,
          usedArtifact: false,
          refusalReason: "digest_mismatch"
        }
      }
    }
    return {
      threshold: resolveDecisionThreshold("router.fallback", artifact.settings),
      usedArtifact: true
    }
  }

  return {
    threshold: resolveDecisionThreshold(
      "router.fallback",
      source as Readonly<Record<string, number | DecisionBlock>>
    ),
    usedArtifact: true
  }
}

export interface EvaluateOneRouterDecisionInput {
  readonly rawProbability: number
  readonly modelIdentity: string
  readonly questionSetDigest?: string | undefined
  readonly settingsArtifact?: DecisionSettingsArtifactV1 | null | undefined
  readonly calibrationMap?: BinnedCalibrationMapV1 | null | undefined
}

export interface EvaluateOneRouterDecisionResult {
  readonly decision: "accept" | "fallback"
  readonly rawProbability: number
  readonly effectiveProbability: number
  readonly threshold: number
  readonly calibrationApplied: boolean
  readonly settingsApplied: boolean
  readonly refusalReason?: CalibrationRefusalReason | undefined
}

/**
 * Consumer-side One Router fallback gate (`accept` primary pick vs `fallback` to user default).
 * Fails closed on calibration or settings artifact drift (`identity_mismatch` / `digest_mismatch`).
 */
export const evaluateOneRouterDecision = (
  input: EvaluateOneRouterDecisionInput
): EvaluateOneRouterDecisionResult => {
  const digest = input.questionSetDigest ?? ONE_ROUTER_QUESTION_SET_DIGEST
  let effectiveProbability = input.rawProbability
  let calibrationApplied = false
  let refusalReason: CalibrationRefusalReason | undefined = undefined

  if (input.calibrationMap) {
    const applied = applyCalibrationMap(input.calibrationMap, {
      modelIdentity: input.modelIdentity,
      questionSetDigest: digest,
      rawProbability: input.rawProbability
    })
    if (applied.ok) {
      effectiveProbability = applied.calibratedProbability
      calibrationApplied = true
    } else {
      refusalReason = applied.reason
    }
  }

  const resolved = resolveRouterFallbackThreshold(input.settingsArtifact, {
    modelIdentity: input.modelIdentity,
    questionSetDigest: digest
  })
  if (!resolved.usedArtifact && resolved.refusalReason && !refusalReason) {
    refusalReason = resolved.refusalReason
  }

  // Fail closed to fallback if a pinned calibration map was supplied and refused due to drift
  if (input.calibrationMap && !calibrationApplied) {
    return {
      decision: "fallback",
      rawProbability: input.rawProbability,
      effectiveProbability: input.rawProbability,
      threshold: resolved.threshold,
      calibrationApplied: false,
      settingsApplied: resolved.usedArtifact,
      refusalReason
    }
  }

  const accept = evaluateBoolThreshold(effectiveProbability, resolved.threshold)
  return {
    decision: accept ? "accept" : "fallback",
    rawProbability: input.rawProbability,
    effectiveProbability,
    threshold: resolved.threshold,
    calibrationApplied,
    settingsApplied: resolved.usedArtifact,
    ...(refusalReason !== undefined ? { refusalReason } : {})
  }
}
