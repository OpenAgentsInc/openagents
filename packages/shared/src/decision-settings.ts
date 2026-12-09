// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Separated Decision Settings & Named Threshold Registry, #14605 D1)
/**
 * Separated Decision Settings, Named Threshold Registry, and Typed DSPy-style Signatures
 * (`packages/shared/src/decision-settings.ts`).
 *
 * Canonical TypeScript `Effect.Schema` mirror of `runtime/agent/decision_settings.coax`
 * (`docs/research/dspy-jev/README.md`, Issue #14605 D1).
 *
 * Core invariant:
 *   A question's wording decides what the decision model is asked. A `decision` block
 *   decides what code does with the probabilities that come back (`threshold`, `cuts`,
 *   `weights`). `splitQuestionSettings` strips `decision` before sending or digesting,
 *   so changing any threshold/cut/weight leaves `questionSetDigest` byte-identical and
 *   allows offline refits at $0.00 API cost.
 *
 * Strictly browser + Node safe (zero `node:*` imports; uses isomorphic `./sha256.ts`).
 */
import { Data, Effect, Schema } from "effect"
import { sha256Hex, utf8Compare } from "./sha256.ts"

export const DECISION_SETTINGS_SCHEMA_ID = "openagents.decision.settings.v1" as const
export const DECISION_CALIBRATION_SCHEMA_ID = "openagents.decision.calibration.v1" as const
export const DECISION_KEY = "decision" as const

export const DECISION_BPS_MIN = 0
export const DECISION_BPS_MIDPOINT = 5000
export const DECISION_BPS_MAX = 10000
export const DECISION_THRESHOLD_MIDPOINT = 0.5

export const DECISION_WEIGHT_MIN_BPS = 625 // 1/16x
export const DECISION_WEIGHT_ONE_BPS = 10000 // 1.0x
export const DECISION_WEIGHT_MAX_BPS = 160000 // 16x
export const DECISION_WEIGHT_MIN = 1 / 16
export const DECISION_WEIGHT_MAX = 16

// ---------------------------------------------------------------------------
// Effect.Schema Contracts
// ---------------------------------------------------------------------------

export const DecisionPrimitiveKind = Schema.Literals(["bool", "choice", "score"])
export type DecisionPrimitiveKind = typeof DecisionPrimitiveKind.Type

export const DecisionBlock = Schema.Struct({
  threshold: Schema.optional(Schema.Number),
  cuts: Schema.optional(Schema.Array(Schema.Number)),
  weights: Schema.optional(Schema.Record(Schema.String, Schema.Number))
})
export type DecisionBlock = typeof DecisionBlock.Type

export const DecisionQuestionSpec = Schema.Struct({
  id: Schema.String,
  kind: DecisionPrimitiveKind,
  instructions: Schema.String,
  inputFields: Schema.optional(Schema.Array(Schema.String)),
  options: Schema.optional(Schema.Array(Schema.String)),
  levels: Schema.optional(Schema.Array(Schema.Number)),
  criteria: Schema.optional(Schema.Array(Schema.String)),
  decision: Schema.optional(DecisionBlock)
})
export type DecisionQuestionSpec = typeof DecisionQuestionSpec.Type

export type StrippedDecisionQuestionSpec = Omit<DecisionQuestionSpec, "decision">

export const NamedDecisionSetting = Schema.Struct({
  name: Schema.String,
  kind: DecisionPrimitiveKind,
  defaultBps: Schema.Number,
  defaultThreshold: Schema.Number,
  description: Schema.String
})
export type NamedDecisionSetting = typeof NamedDecisionSetting.Type

export const DecisionSettingsV1 = Schema.Struct({
  schema: Schema.Literal(DECISION_SETTINGS_SCHEMA_ID),
  version: Schema.Literal(1),
  modelIdentity: Schema.String,
  questionSetDigest: Schema.String,
  settings: Schema.Record(Schema.String, DecisionBlock)
})
export type DecisionSettingsV1 = typeof DecisionSettingsV1.Type

export const DecisionBundleV1 = Schema.Struct({
  schema: Schema.Literal(DECISION_SETTINGS_SCHEMA_ID),
  version: Schema.Literal(1),
  questions: Schema.Array(DecisionQuestionSpec),
  settings: Schema.optional(Schema.Record(Schema.String, DecisionBlock))
})
export type DecisionBundleV1 = typeof DecisionBundleV1.Type

// ---------------------------------------------------------------------------
// Typed System One Answers (`bool` / `score` / `choice`)
// ---------------------------------------------------------------------------

export const BoolDecisionAnswer = Schema.Struct({
  kind: Schema.Literal("bool"),
  probability: Schema.Number,
  selected: Schema.optional(Schema.Boolean)
})
export type BoolDecisionAnswer = typeof BoolDecisionAnswer.Type

export const ScoreDecisionAnswer = Schema.Struct({
  kind: Schema.Literal("score"),
  score: Schema.Number,
  selected: Schema.optional(Schema.Number),
  levels: Schema.optional(Schema.Array(Schema.Number)),
  probabilities: Schema.Record(Schema.String, Schema.Number)
})
export type ScoreDecisionAnswer = typeof ScoreDecisionAnswer.Type

export const ChoiceDecisionAnswer = Schema.Struct({
  kind: Schema.Literal("choice"),
  choice: Schema.String,
  probabilities: Schema.Record(Schema.String, Schema.Number)
})
export type ChoiceDecisionAnswer = typeof ChoiceDecisionAnswer.Type

export const DecisionAnswer = Schema.Union([
  BoolDecisionAnswer,
  ScoreDecisionAnswer,
  ChoiceDecisionAnswer
])
export type DecisionAnswer = typeof DecisionAnswer.Type

// ---------------------------------------------------------------------------
// Named Threshold Registry (1:1 mirror of runtime/agent/decision_settings.coax)
// ---------------------------------------------------------------------------

export const DECISION_SETTING_NAMES = [
  "router.fallback",
  "fastpath.r2.min_confidence",
  "slack.triage.impact_min",
  "slack.triage.silence_bias",
  "slack.triage.urgent_override",
  "guardian.allow_cutoff",
  "guardian.deny_cutoff",
  "voice.ambient.wake",
  "memory.predicate.generalize",
  "delegate.escalate.confidence",
  "judge.cascade.confidence"
] as const

export type DecisionSettingName = (typeof DECISION_SETTING_NAMES)[number]

export const DEFAULT_DECISION_SETTINGS: Readonly<Record<DecisionSettingName, NamedDecisionSetting>> = {
  "router.fallback": {
    name: "router.fallback",
    kind: "bool",
    defaultBps: 5000,
    defaultThreshold: 0.5,
    description: "One Router fallback decision threshold when no calibrated override is present."
  },
  "fastpath.r2.min_confidence": {
    name: "fastpath.r2.min_confidence",
    kind: "bool",
    defaultBps: 9200,
    defaultThreshold: 0.92,
    description: "Agent Q Fast-Path R2 micro-classifier minimum calibrated confidence floor."
  },
  "slack.triage.impact_min": {
    name: "slack.triage.impact_min",
    kind: "bool",
    defaultBps: 4500,
    defaultThreshold: 0.45,
    description: "Ambient Slack triage minimum mission impact probability floor."
  },
  "slack.triage.silence_bias": {
    name: "slack.triage.silence_bias",
    kind: "bool",
    defaultBps: 7800,
    defaultThreshold: 0.78,
    description: "Ambient Slack triage silence bias threshold required to interject in thread."
  },
  "slack.triage.urgent_override": {
    name: "slack.triage.urgent_override",
    kind: "bool",
    defaultBps: 9200,
    defaultThreshold: 0.92,
    description: "Ambient Slack triage urgent override probability threshold."
  },
  "guardian.allow_cutoff": {
    name: "guardian.allow_cutoff",
    kind: "bool",
    defaultBps: 8500,
    defaultThreshold: 0.85,
    description: "Pre-execution Action Review Guardian allow confidence cutoff."
  },
  "guardian.deny_cutoff": {
    name: "guardian.deny_cutoff",
    kind: "bool",
    defaultBps: 8000,
    defaultThreshold: 0.8,
    description: "Pre-execution Action Review Guardian deny confidence cutoff."
  },
  "voice.ambient.wake": {
    name: "voice.ambient.wake",
    kind: "bool",
    defaultBps: 8500,
    defaultThreshold: 0.85,
    description: "Two-tier ambient room voice wake gate probability threshold."
  },
  "memory.predicate.generalize": {
    name: "memory.predicate.generalize",
    kind: "bool",
    defaultBps: 7000,
    defaultThreshold: 0.7,
    description: "Memory applicability predicate confidence gate for scope generalization."
  },
  "delegate.escalate.confidence": {
    name: "delegate.escalate.confidence",
    kind: "bool",
    defaultBps: 7800,
    defaultThreshold: 0.78,
    description: "Confidence threshold for sovereign local-to-cloud delegation cascade."
  },
  "judge.cascade.confidence": {
    name: "judge.cascade.confidence",
    kind: "bool",
    defaultBps: 7800,
    defaultThreshold: 0.78,
    description: "Confidence threshold for fast System One judge to frontier judge cascade."
  }
}

export const isDecisionSettingName = (name: string): name is DecisionSettingName =>
  Object.prototype.hasOwnProperty.call(DEFAULT_DECISION_SETTINGS, name)

// ---------------------------------------------------------------------------
// Validation & Decision Evaluation Helpers
// ---------------------------------------------------------------------------

export const isValidThreshold = (threshold: number): boolean =>
  Number.isFinite(threshold) && threshold >= 0 && threshold <= 1

export const isValidThresholdBps = (thresholdBps: number): boolean =>
  Number.isInteger(thresholdBps) &&
  thresholdBps >= DECISION_BPS_MIN &&
  thresholdBps <= DECISION_BPS_MAX

export const validateCuts = (cuts: ReadonlyArray<number>): string | null => {
  if (cuts.length === 0) {
    return "cuts name no boundary; leave them out instead"
  }
  for (let i = 0; i < cuts.length; i++) {
    const cut = cuts[i]!
    if (!Number.isFinite(cut)) {
      return "every cut must be a finite number"
    }
    if (i > 0 && cuts[i - 1]! >= cut) {
      return "cuts must be strictly ascending"
    }
  }
  return null
}

export const validateChoiceWeights = (
  weights: Readonly<Record<string, number>>
): string | null => {
  const entries = Object.entries(weights)
  if (entries.length === 0) {
    return "weights name no option; leave them out instead"
  }
  for (const [option, weight] of entries) {
    if (!Number.isFinite(weight) || weight < DECISION_WEIGHT_MIN || weight > DECISION_WEIGHT_MAX) {
      return `the weight for ${option} is ${weight}; a weight must be finite in [${DECISION_WEIGHT_MIN}, ${DECISION_WEIGHT_MAX}]`
    }
  }
  return null
}

export const validateDecisionBlock = (
  block: DecisionBlock,
  question?: Pick<DecisionQuestionSpec, "kind" | "options" | "levels" | "criteria">
): string | null => {
  if (block.threshold !== undefined) {
    if (question && question.kind !== "bool") {
      return "a threshold applies only to a bool question"
    }
    if (!isValidThreshold(block.threshold)) {
      return `the threshold is ${block.threshold}, outside 0 to 1`
    }
  }
  if (block.cuts !== undefined) {
    if (question && question.kind !== "score") {
      return "cuts apply only to a score question"
    }
    const cutsErr = validateCuts(block.cuts)
    if (cutsErr !== null) return cutsErr
    const expectedLevels = question?.levels?.length ?? question?.criteria?.length
    if (expectedLevels !== undefined && expectedLevels !== block.cuts.length + 1) {
      return `cuts count (${block.cuts.length}) does not match score levels (${expectedLevels})`
    }
  }
  if (block.weights !== undefined) {
    if (question && question.kind !== "choice") {
      return "weights apply only to a choice question"
    }
    const weightsErr = validateChoiceWeights(block.weights)
    if (weightsErr !== null) return weightsErr
    if (question?.options) {
      const allowed = new Set(question.options)
      for (const option of Object.keys(block.weights)) {
        if (!allowed.has(option)) {
          return `weight references unknown choice option "${option}"`
        }
      }
    }
  }
  return null
}

export const isDecisionBlockEmpty = (block: DecisionBlock): boolean =>
  block.threshold === undefined && block.cuts === undefined && block.weights === undefined

export const resolveDecisionThreshold = (
  name: string,
  overrides?: Readonly<Record<string, number | DecisionBlock>>
): number => {
  if (!isDecisionSettingName(name)) {
    throw new Error(`Unknown decision setting "${name}"`)
  }
  const base = DEFAULT_DECISION_SETTINGS[name]
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, name)) {
    return base.defaultThreshold
  }
  const raw = overrides[name]
  const value = typeof raw === "number" ? raw : raw?.threshold
  if (value === undefined) {
    return base.defaultThreshold
  }
  if (!isValidThreshold(value)) {
    throw new Error(`Invalid override threshold ${String(value)} for "${name}": must be in [0, 1]`)
  }
  return value
}

export const resolveDecisionThresholdBps = (
  name: string,
  overridesBps?: Readonly<Record<string, number>>
): number => {
  if (!isDecisionSettingName(name)) {
    throw new Error(`Unknown decision setting "${name}"`)
  }
  const base = DEFAULT_DECISION_SETTINGS[name]
  if (!overridesBps || !Object.prototype.hasOwnProperty.call(overridesBps, name)) {
    return base.defaultBps
  }
  const override = overridesBps[name]!
  if (!isValidThresholdBps(override)) {
    throw new Error(
      `Invalid override threshold bps ${String(override)} for "${name}": must be integer in [0, 10000]`
    )
  }
  return override
}

export const evaluateBoolThreshold = (
  probability: number,
  threshold: number = DECISION_THRESHOLD_MIDPOINT
): boolean => {
  if (!isValidThreshold(probability) || !isValidThreshold(threshold)) {
    return false
  }
  return probability >= threshold
}

export const getScoreLevels = (answer: ScoreDecisionAnswer): Array<number> => {
  if (answer.levels && answer.levels.length > 0) {
    return [...answer.levels].sort((a, b) => a - b)
  }
  return Object.keys(answer.probabilities)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
}

export const computeScoreWeightedMean = (answer: ScoreDecisionAnswer): number => {
  let mass = 0
  let weighted = 0
  for (const [k, p] of Object.entries(answer.probabilities)) {
    const level = Number(k)
    if (Number.isFinite(level) && Number.isFinite(p) && p >= 0) {
      mass += p
      weighted += level * p
    }
  }
  return mass > 0 ? weighted / mass : answer.score
}

export const evaluateScoreSelectedLevel = (answer: ScoreDecisionAnswer): number | undefined => {
  if (answer.selected !== undefined && Number.isFinite(answer.selected)) {
    return answer.selected
  }
  const levels = getScoreLevels(answer)
  let bestLevel: number | undefined = undefined
  let bestProb = -Infinity
  for (const level of levels) {
    const p = answer.probabilities[String(level)] ?? -Infinity
    // Levels are ascending, so >= keeps the highest tied level (matching 4c11210f57).
    if (p >= bestProb) {
      bestProb = p
      bestLevel = level
    }
  }
  return bestLevel
}

export const evaluateScoreCuts = (
  answer: ScoreDecisionAnswer,
  cuts?: ReadonlyArray<number>
): number | undefined => {
  if (!cuts) {
    return evaluateScoreSelectedLevel(answer)
  }
  if (validateCuts(cuts) !== null) {
    return undefined
  }
  const levels = getScoreLevels(answer)
  if (levels.length !== cuts.length + 1) {
    return undefined
  }
  const mean = computeScoreWeightedMean(answer)
  let reached = 0
  for (const cut of cuts) {
    if (mean >= cut) {
      reached += 1
    }
  }
  return levels[reached]
}

export const evaluateChoiceWeights = (
  answer: ChoiceDecisionAnswer,
  weights?: Readonly<Record<string, number>>
): string => {
  if (!weights) {
    return answer.choice
  }
  const entries = Object.entries(answer.probabilities)
  if (entries.length === 0) {
    return answer.choice
  }
  let bestOption: string | undefined = undefined
  let bestScore = -Infinity
  for (const [option, p] of entries) {
    const w = weights[option] ?? 1.0
    const score = p * w
    if (bestOption === undefined || score > bestScore || (score === bestScore && option === answer.choice)) {
      bestOption = option
      bestScore = score
    }
  }
  return bestOption ?? answer.choice
}

export const applyDecisionBlock = (
  answer: DecisionAnswer,
  block?: DecisionBlock
): string | undefined => {
  switch (answer.kind) {
    case "bool":
      return evaluateBoolThreshold(answer.probability, block?.threshold ?? DECISION_THRESHOLD_MIDPOINT)
        ? "true"
        : "false"
    case "score": {
      const level = evaluateScoreCuts(answer, block?.cuts)
      return level === undefined ? undefined : String(level)
    }
    case "choice":
      return evaluateChoiceWeights(answer, block?.weights)
  }
}

// ---------------------------------------------------------------------------
// Canonical JSON Digesting & `splitQuestionSettings`
// ---------------------------------------------------------------------------

export const canonicalJsonStringify = (value: unknown): string => {
  if (value === null) return "null"
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort(utf8Compare)
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(record[k])}`)
    return `{${parts.join(",")}}`
  }
  return "null"
}

export const stripDecisionFromQuestion = (
  question: DecisionQuestionSpec
): StrippedDecisionQuestionSpec => {
  const { decision: _removed, ...rest } = question
  return {
    ...rest,
    ...(rest.inputFields ? { inputFields: [...rest.inputFields] } : {}),
    ...(rest.options ? { options: [...rest.options] } : {}),
    ...(rest.levels ? { levels: [...rest.levels] } : {}),
    ...(rest.criteria ? { criteria: [...rest.criteria] } : {})
  }
}

/**
 * Computes the deterministic SHA-256 hex digest of a question set with all `decision`
 * settings stripped. Modifying thresholds, cuts, or choice weights NEVER alters this digest.
 */
export const computeQuestionSetDigest = (
  questions: ReadonlyArray<DecisionQuestionSpec | StrippedDecisionQuestionSpec>
): string => {
  const stripped = questions.map((q) => stripDecisionFromQuestion(q as DecisionQuestionSpec))
  return sha256Hex(canonicalJsonStringify(stripped))
}

export interface SplitQuestionSettingsResult {
  readonly questions: ReadonlyArray<StrippedDecisionQuestionSpec>
  readonly settings: Readonly<Record<string, DecisionBlock>>
  readonly questionSetDigest: string
}

/**
 * Separates inline `question.decision` blocks and bundle-level `settings` from
 * question wordings, validates every setting block against its question contract,
 * and computes the immutable `questionSetDigest` over the stripped questions.
 */
export const splitQuestionSettings = (
  bundle: Pick<DecisionBundleV1, "questions" | "settings">
): SplitQuestionSettingsResult => {
  const questions: Array<StrippedDecisionQuestionSpec> = []
  const settings: Record<string, DecisionBlock> = {}
  const byId = new Map<string, DecisionQuestionSpec>()

  for (const question of bundle.questions) {
    if (byId.has(question.id)) {
      throw new Error(`Duplicate question id "${question.id}" in decision bundle`)
    }
    byId.set(question.id, question)
    questions.push(stripDecisionFromQuestion(question))

    const inlineBlock = question.decision
    const bundleBlock = bundle.settings?.[question.id]
    const merged: DecisionBlock = {
      ...(inlineBlock ?? {}),
      ...(bundleBlock ?? {})
    }
    if (!isDecisionBlockEmpty(merged)) {
      const error = validateDecisionBlock(merged, question)
      if (error !== null) {
        throw new Error(`Invalid decision settings for question "${question.id}": ${error}`)
      }
      settings[question.id] = merged
    }
  }

  if (bundle.settings) {
    for (const [id, block] of Object.entries(bundle.settings)) {
      if (!byId.has(id) && !isDecisionBlockEmpty(block)) {
        const error = validateDecisionBlock(block)
        if (error !== null) {
          throw new Error(`Invalid standalone decision settings for "${id}": ${error}`)
        }
        settings[id] = block
      }
    }
  }

  const questionSetDigest = sha256Hex(canonicalJsonStringify(questions))
  return {
    questions,
    settings,
    questionSetDigest
  }
}

// ---------------------------------------------------------------------------
// Unified `JudgmentAdapter` (1-line backend swapping over typed DSPy Signatures)
// ---------------------------------------------------------------------------

export const WELL_KNOWN_JUDGMENT_BACKENDS = [
  "local:olmicro",
  "local:elephant-1",
  "cloud:gemini-decision-1",
  "cloud:mammoth-1"
] as const

export type WellKnownJudgmentBackend = (typeof WELL_KNOWN_JUDGMENT_BACKENDS)[number]
export type JudgmentBackendId = WellKnownJudgmentBackend | `local:${string}` | `cloud:${string}`

export interface DecisionSignature<
  TInput extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> {
  readonly question: DecisionQuestionSpec
  readonly settingName?: DecisionSettingName
  readonly validateInput?: (input: TInput) => boolean
}

export type JudgmentAdapterErrorCode =
  | "UNKNOWN_BACKEND"
  | "INVALID_INPUT"
  | "INVALID_SETTINGS"
  | "ANSWER_KIND_MISMATCH"
  | "BACKEND_FAILURE"

export class JudgmentAdapterError extends Data.TaggedError("JudgmentAdapterError")<{
  readonly code: JudgmentAdapterErrorCode
  readonly message: string
  readonly cause?: unknown
}> {
  constructor(
    codeOrProps:
      | JudgmentAdapterErrorCode
      | {
          readonly code: JudgmentAdapterErrorCode
          readonly message: string
          readonly cause?: unknown
        },
    message?: string,
    cause?: unknown
  ) {
    if (typeof codeOrProps === "string") {
      super({ code: codeOrProps, message: message ?? codeOrProps, cause })
    } else {
      super(codeOrProps)
    }
  }
}

export interface JudgmentEvaluationResult {
  readonly backend: JudgmentBackendId
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly answer: DecisionAnswer
  readonly rawProbs: Readonly<Record<string, number>>
  readonly decision: string
  readonly appliedSettings: DecisionBlock
  readonly latencyMs: number
}

export interface JudgmentBackendProvider {
  readonly id: JudgmentBackendId
  readonly modelIdentity: string
  evaluateRaw(
    question: StrippedDecisionQuestionSpec,
    input: Readonly<Record<string, unknown>>
  ): Effect.Effect<DecisionAnswer, JudgmentAdapterError>
}

export interface JudgmentAdapter {
  evaluate<TInput extends Readonly<Record<string, unknown>>>(
    signature: DecisionSignature<TInput>,
    input: TInput,
    backend: JudgmentBackendId,
    settingsOverride?: DecisionBlock
  ): Effect.Effect<JudgmentEvaluationResult, JudgmentAdapterError>
}

const extractRawProbs = (answer: DecisionAnswer): Readonly<Record<string, number>> => {
  switch (answer.kind) {
    case "bool":
      return {
        true: answer.probability,
        false: Math.max(0, Math.min(1, 1 - answer.probability))
      }
    case "score":
      return { ...answer.probabilities }
    case "choice":
      return { ...answer.probabilities }
  }
}

export const createJudgmentAdapter = (
  providers: ReadonlyArray<JudgmentBackendProvider>
): JudgmentAdapter => {
  const byId = new Map<JudgmentBackendId, JudgmentBackendProvider>()
  for (const provider of providers) {
    byId.set(provider.id, provider)
  }

  return {
    evaluate<TInput extends Readonly<Record<string, unknown>>>(
      signature: DecisionSignature<TInput>,
      input: TInput,
      backend: JudgmentBackendId,
      settingsOverride?: DecisionBlock
    ): Effect.Effect<JudgmentEvaluationResult, JudgmentAdapterError> {
      return Effect.gen(function* () {
        const provider = byId.get(backend)
        if (!provider) {
          return yield* Effect.fail(
            new JudgmentAdapterError("UNKNOWN_BACKEND", `Judgment backend "${backend}" is not registered`)
          )
        }

        if (signature.validateInput && !signature.validateInput(input)) {
          return yield* Effect.fail(
            new JudgmentAdapterError(
              "INVALID_INPUT",
              `Input failed signature validation for "${signature.question.id}"`
            )
          )
        }

        const defaultBlock: DecisionBlock =
          signature.settingName !== undefined
            ? { threshold: resolveDecisionThreshold(signature.settingName) }
            : {}

        const effectiveSettings: DecisionBlock = {
          ...defaultBlock,
          ...(signature.question.decision ?? {}),
          ...(settingsOverride ?? {})
        }

        if (!isDecisionBlockEmpty(effectiveSettings)) {
          const settingsErr = validateDecisionBlock(effectiveSettings, signature.question)
          if (settingsErr !== null) {
            return yield* Effect.fail(new JudgmentAdapterError("INVALID_SETTINGS", settingsErr))
          }
        }

        // Always strip `decision` before sending to the backend or computing the digest.
        const strippedQuestion = stripDecisionFromQuestion(signature.question)
        const questionSetDigest = computeQuestionSetDigest([strippedQuestion])

        const startedMs = Date.now()
        const answer = yield* provider.evaluateRaw(strippedQuestion, input)
        const latencyMs = Math.max(0, Date.now() - startedMs)

        if (answer.kind !== signature.question.kind) {
          return yield* Effect.fail(
            new JudgmentAdapterError(
              "ANSWER_KIND_MISMATCH",
              `Backend "${backend}" returned "${answer.kind}" for "${signature.question.kind}" signature "${signature.question.id}"`
            )
          )
        }

        const decision = applyDecisionBlock(answer, effectiveSettings)
        if (decision === undefined) {
          return yield* Effect.fail(
            new JudgmentAdapterError(
              "INVALID_SETTINGS",
              `Could not derive decision for "${signature.question.id}" with supplied settings`
            )
          )
        }

        return {
          backend,
          modelIdentity: provider.modelIdentity,
          questionSetDigest,
          answer,
          rawProbs: extractRawProbs(answer),
          decision,
          appliedSettings: effectiveSettings,
          latencyMs
        }
      })
    }
  }
}
