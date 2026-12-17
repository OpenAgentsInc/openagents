// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — 3-Stage Verifier Cascade Engine, #14609 D5)
/**
 * 3-Stage Verifier Cascade Engine (`packages/shared/src/verifier-cascade.ts`).
 *
 * Implements the JudgeBench-pattern 3-stage verifier cascade (`docs/research/dspy-jev/README.md`,
 * `evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`, `docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md` §5 & §8.3,
 * Issue #14609 D5):
 *
 *   - Stage 0 (Deterministic, `< 5 ms`, `$0.00`):
 *     Deterministic checks (`R0` replay / regex anti-assistant lint / `q-agentic-eval`
 *     closing-delimiter & syntax gate). Resolves clear pass/fail or clear A/B winners immediately.
 *
 *   - Stage 1 (Fast System One `Judgment`, `<= 200 ms`, `$0.00`):
 *     Local `Olmicro` / `elephant-1` pairwise or critic judgment with pinned `BinnedCalibrationMapV1`
 *     (fail-closed on `modelIdentity` or `questionSetDigest` mismatch).
 *     If `max(calibratedProbs) > tau` (resolved via `judge.cascade.confidence`, default `0.78`),
 *     returns immediately at `$0.00` without invoking Stage 2.
 *
 *   - Stage 2 (Frontier Escalation):
 *     Escalates to frontier bidirectional `ColleagueJudge` (checking A-vs-B and B-vs-A position
 *     debiasing via `computeBidirectionalJudgeProbability`) or full Docker `R3` ONLY in the
 *     uncertain probability band `max(calibratedProbs) <= tau` (or when Stage 1 is refused/unavailable).
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import { Clock, Data, Effect, Schema } from "effect"
import {
  lintColleagueDraft,
  type ColleagueLintResult
} from "./colleague-communication.ts"
import { computeBidirectionalJudgeProbability } from "./company-alignment.ts"
import {
  applyCalibrationMap,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason
} from "./decision-calibration.ts"
import {
  isValidThreshold,
  resolveDecisionThreshold,
  type DecisionBlock,
  type DecisionSettingName
} from "./decision-settings.ts"

export const VERIFIER_CASCADE_SCHEMA_ID = "openagents.verifier.cascade.v1" as const
export const DEFAULT_CASCADE_CONFIDENCE_SETTING: DecisionSettingName = "judge.cascade.confidence"
export const DEFAULT_STAGE0_BUDGET_MS = 5
export const DEFAULT_STAGE1_BUDGET_MS = 200
export const DEFAULT_FAST_RESOLUTION_BUDGET_MS = 1_000
/** Reference JudgeBench standalone frontier judge cost (`$0.79 / 1,000` pairs). */
export const DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR = 0.00079
export const DEFAULT_BIDIRECTIONAL_TIE_MARGIN = 0.02

// ---------------------------------------------------------------------------
// Effect.Schema Contracts & Typed Errors
// ---------------------------------------------------------------------------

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

export class VerifierCascadeError extends Data.TaggedError("VerifierCascadeError")<{
  readonly code:
    | "invalid_config"
    | "stage0_error"
    | "stage1_error"
    | "stage2_error"
    | "calibration_pin_refused"
  readonly message: string
  readonly refusalReason?: CalibrationRefusalReason | undefined
}> {}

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

// ---------------------------------------------------------------------------
// Stage Interfaces & Cascade Configuration
// ---------------------------------------------------------------------------

export interface Stage0CheckResult {
  readonly resolved: boolean
  readonly verdict?: CascadeVerdict | undefined
  readonly confidence?: number | undefined
  readonly reason: string
  /** Optional simulated/measured latency in ms; if omitted, measured via Clock. */
  readonly latencyMs?: number | undefined
  readonly diagnostics?: Readonly<Record<string, unknown>> | undefined
}

export interface Stage1JudgmentOutput {
  readonly modelIdentity: string
  readonly questionSetDigest: string
  /** Probability of the positive/A class in `[0, 1]`. */
  readonly rawProbability: number
  /** Verdict mapped when calibrated probability >= 0.5 (default `"pass"` or `"prefer_a"`). */
  readonly positiveVerdict: CascadeVerdict
  /** Verdict mapped when calibrated probability < 0.5 (default `"fail"` or `"prefer_b"`). */
  readonly negativeVerdict: CascadeVerdict
  /** Label keys used in `calibratedProbs` / `rawProbs` (default `"positive"` / `"negative"`). */
  readonly positiveLabel?: string | undefined
  readonly negativeLabel?: string | undefined
  readonly latencyMs?: number | undefined
  /** Local Olmicro / elephant-1 defaults to `$0.00`. */
  readonly costUsd?: number | undefined
}

export interface Stage2FrontierOutput {
  readonly verdict?: CascadeVerdict | undefined
  /** Bidirectional ColleagueJudge raw `P(first > second)` for `(A, B)` order. */
  readonly pRawAB?: number | undefined
  /** Bidirectional ColleagueJudge raw `P(first > second)` for `(B, A)` order. */
  readonly pRawBA?: number | undefined
  /** Optional direct probability of positive/A outcome in `[0, 1]`. */
  readonly probability?: number | undefined
  readonly positiveVerdict?: CascadeVerdict | undefined
  readonly negativeVerdict?: CascadeVerdict | undefined
  readonly tieMargin?: number | undefined
  readonly latencyMs?: number | undefined
  readonly costUsd?: number | undefined
  readonly reason?: string | undefined
}

export type CalibrationMismatchPolicy = "escalate_to_stage2" | "fail_closed_error"

export interface VerifierCascadeConfig<TInput> {
  /** Stage 0 deterministic gate (`< 5 ms`, `$0.00`). */
  readonly stage0: (input: TInput) => Stage0CheckResult | Effect.Effect<Stage0CheckResult, VerifierCascadeError>
  /** Stage 1 fast local System One judgment (`<= 200 ms`, `$0.00`). */
  readonly stage1: (
    input: TInput
  ) => Effect.Effect<Stage1JudgmentOutput, VerifierCascadeError>
  /** Stage 2 frontier escalation (bidirectional ColleagueJudge or Docker R3). */
  readonly stage2: (
    input: TInput,
    context: {
      readonly stage0Result: Stage0CheckResult
      readonly stage1Output?: Stage1JudgmentOutput | undefined
      readonly stage1CalibratedProbs?: Readonly<Record<string, number>> | undefined
      readonly stage1CalibrationRefusalReason?: CalibrationRefusalReason | undefined
      readonly tau: number
    }
  ) => Effect.Effect<Stage2FrontierOutput, VerifierCascadeError>
  /** Pinned Stage-1 consumer calibration map (`modelIdentity`, `questionSetDigest`). */
  readonly calibrationMap?: BinnedCalibrationMapV1 | undefined
  /**
   * When `true` (default when `calibrationMap` is supplied), Stage 1 MUST validate the
   * pinned calibration map before being allowed to short-circuit.
   */
  readonly requireCalibrationMap?: boolean | undefined
  /**
   * Fail-closed policy when `calibrationMap` fails pinning validation or is missing
   * while `requireCalibrationMap` is true:
   * - `"escalate_to_stage2"` (default): refuse Stage-1 short-circuit and escalate to Stage 2.
   * - `"fail_closed_error"`: fail the Effect with `VerifierCascadeError("calibration_pin_refused")`.
   */
  readonly calibrationMismatchPolicy?: CalibrationMismatchPolicy | undefined
  /** Named setting in `decision-settings.ts` used to resolve `tau` (default `"judge.cascade.confidence"` -> `0.78`). */
  readonly confidenceSettingName?: DecisionSettingName | undefined
  /** Optional overrides map passed to `resolveDecisionThreshold`. */
  readonly decisionSettingOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  /** Optional direct numeric override for `tau` in `[0, 1]`. */
  readonly confidenceThresholdOverride?: number | undefined
  /** Minimum samples override passed to `applyCalibrationMap`. */
  readonly calibrationMinSamples?: number | undefined
  /** Default Stage 2 cost USD per item if Stage 2 output omits `costUsd`. */
  readonly defaultStage2CostUsd?: number | undefined
  /** Latency budget in ms for `resolvedUnder1s` telemetry (default `1000`). */
  readonly fastResolutionBudgetMs?: number | undefined
}

// ---------------------------------------------------------------------------
// Built-in Stage-0 Deterministic Gates (`< 5 ms`, `$0.00`)
// ---------------------------------------------------------------------------

export interface DeterministicSyntaxClosingGateInput {
  readonly text: string
  /** Optional pre-computed R0 deterministic replay status. */
  readonly r0ReplayPassed?: boolean | undefined
  /** If `true` and `r0ReplayPassed === true` with zero syntax/delimiter issues, resolve immediately at Stage 0. */
  readonly r0ReplayConclusiveOnPass?: boolean | undefined
  /** Expected XML/tool tag names that must be balanced (default `["tool_call", "parameter", "think"]`). */
  readonly requiredBalancedTags?: ReadonlyArray<string> | undefined
  /** Optional JSON snippet check: if `true`, validates that `text` parses cleanly as JSON. */
  readonly requireValidJson?: boolean | undefined
  /** Optional `q-agentic-eval` closing-delimiter log-odds delta (`nats`; spec gate >= `-0.15`). */
  readonly closeLogOddsDelta?: number | undefined
  readonly minCloseLogOddsDelta?: number | undefined
}

const DEFAULT_CLOSING_TAGS: ReadonlyArray<string> = ["tool_call", "parameter", "think"]

const countMatches = (text: string, pattern: RegExp): number => {
  let count = 0
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  while (re.exec(text) !== null) {
    count += 1
  }
  return count
}

const checkBracketBalance = (text: string): string | null => {
  const stack: Array<string> = []
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === "\"") {
        inString = false
      }
      continue
    }
    if (ch === "\"") {
      inString = true
      continue
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch)
    } else if (ch === "}" || ch === "]") {
      const top = stack.pop()
      if ((ch === "}" && top !== "{") || (ch === "]" && top !== "[")) {
        return `unbalanced_${ch === "}" ? "brace" : "bracket"}`
      }
    }
  }
  if (inString) return "unterminated_string"
  if (stack.length > 0) return "unclosed_delimiter"
  return null
}

/**
 * Stage-0 deterministic `R0` replay + `q-agentic-eval` closing-delimiter & syntax gate (`< 5 ms`, `$0.00`).
 */
export const evaluateDeterministicSyntaxAndClosingGate = (
  input: DeterministicSyntaxClosingGateInput
): Stage0CheckResult => {
  const startedMs = Date.now()
  const failures: Array<string> = []

  if (input.r0ReplayPassed === false) {
    failures.push("r0_replay_failed")
  }

  const minCloseDelta = input.minCloseLogOddsDelta ?? -0.15
  if (
    input.closeLogOddsDelta !== undefined &&
    Number.isFinite(input.closeLogOddsDelta) &&
    input.closeLogOddsDelta < minCloseDelta
  ) {
    failures.push(`close_log_odds_regressed(${input.closeLogOddsDelta.toFixed(3)}<${minCloseDelta})`)
  }

  const tags = input.requiredBalancedTags ?? DEFAULT_CLOSING_TAGS
  for (const tag of tags) {
    const openCount = countMatches(input.text, new RegExp(`<${tag}(?:\\s[^>]*)?>`, "gi"))
    const closeCount = countMatches(input.text, new RegExp(`</${tag}>`, "gi"))
    if (openCount !== closeCount) {
      failures.push(`unbalanced_tag:${tag}(open=${openCount},close=${closeCount})`)
    }
  }

  if (input.requireValidJson) {
    const bracketIssue = checkBracketBalance(input.text)
    if (bracketIssue !== null) {
      failures.push(`json_syntax:${bracketIssue}`)
    } else {
      try {
        JSON.parse(input.text)
      } catch {
        failures.push("json_parse_failed")
      }
    }
  }

  const latencyMs = Math.max(0, Date.now() - startedMs)

  if (failures.length > 0) {
    return {
      resolved: true,
      verdict: "fail",
      confidence: 1.0,
      reason: `stage0_deterministic_fail:${failures.join(",")}`,
      latencyMs,
      diagnostics: { failures }
    }
  }

  if (input.r0ReplayPassed === true && input.r0ReplayConclusiveOnPass === true) {
    return {
      resolved: true,
      verdict: "pass",
      confidence: 1.0,
      reason: "stage0_r0_replay_conclusive_pass",
      latencyMs,
      diagnostics: { failures: [] }
    }
  }

  return {
    resolved: false,
    reason: "stage0_clean_escalate_to_stage1",
    latencyMs,
    diagnostics: { failures: [] }
  }
}

export interface DeterministicColleagueLintGateInput {
  readonly draftText: string
  readonly maxWords?: number | undefined
  readonly isRequestedReportOrDiff?: boolean | undefined
  readonly verifiedToolReceipts?: ReadonlyArray<string> | undefined
  /**
   * When `true` (default), crisp drafts that pass lint with zero rewrites/flags and at least
   * one colleague behavior signal (or concise `<= 45` words) resolve immediately at Stage 0.
   */
  readonly allowFastPassOnCleanColleagueDraft?: boolean | undefined
}

/**
 * Stage-0 deterministic anti-assistant lint gate for unary `ColleagueModeCritic` drafts (`< 5 ms`, `$0.00`).
 */
export const evaluateDeterministicColleagueLintGate = (
  input: DeterministicColleagueLintGateInput
): Stage0CheckResult & { readonly lint: ColleagueLintResult } => {
  const startedMs = Date.now()
  const lint = lintColleagueDraft({
    draftText: input.draftText,
    maxWords: input.maxWords,
    isRequestedReportOrDiff: input.isRequestedReportOrDiff,
    verifiedToolReceipts: input.verifiedToolReceipts
  })
  const latencyMs = Math.max(0, Date.now() - startedMs)

  // Clear deterministic fail: ungrounded tool claims or >= 2 stacked assistant habits
  if (lint.ungroundedToolClaims.length > 0 || lint.assistantHabitFlags.length >= 2) {
    return {
      resolved: true,
      verdict: "fail",
      confidence: 1.0,
      reason:
        lint.ungroundedToolClaims.length > 0
          ? `stage0_ungrounded_tool_claims:${lint.ungroundedToolClaims.join(",")}`
          : `stage0_stacked_assistant_habits:${lint.assistantHabitFlags.join(",")}`,
      latencyMs,
      lint,
      diagnostics: {
        assistantHabitFlags: lint.assistantHabitFlags,
        ungroundedToolClaims: lint.ungroundedToolClaims
      }
    }
  }

  const allowFastPass = input.allowFastPassOnCleanColleagueDraft ?? true
  if (
    allowFastPass &&
    lint.passed &&
    !lint.wasRewritten &&
    lint.colleagueBehaviorFlags.length > 0 &&
    lint.wordCount <= Math.min(lint.maxWords, 65)
  ) {
    return {
      resolved: true,
      verdict: "pass",
      confidence: 1.0,
      reason: `stage0_clean_colleague_draft:${lint.colleagueBehaviorFlags.join(",")}`,
      latencyMs,
      lint,
      diagnostics: {
        colleagueBehaviorFlags: lint.colleagueBehaviorFlags,
        wordCount: lint.wordCount
      }
    }
  }

  return {
    resolved: false,
    reason: "stage0_borderline_draft_needs_stage1",
    latencyMs,
    lint,
    diagnostics: {
      assistantHabitFlags: lint.assistantHabitFlags,
      colleagueBehaviorFlags: lint.colleagueBehaviorFlags,
      wasRewritten: lint.wasRewritten,
      exceededWordCap: lint.exceededWordCap
    }
  }
}

export interface DeterministicPairwiseColleagueGateInput {
  readonly responseA: string
  readonly responseB: string
  readonly maxWords?: number | undefined
  readonly verifiedToolReceiptsA?: ReadonlyArray<string> | undefined
  readonly verifiedToolReceiptsB?: ReadonlyArray<string> | undefined
}

const deterministicViolationScore = (lint: ColleagueLintResult): number =>
  lint.ungroundedToolClaims.length * 3 +
  lint.assistantHabitFlags.length * 2 +
  (lint.exceededWordCap ? 1 : 0) +
  (lint.strippedOpeners.length > 0 ? 1 : 0)

/**
 * Stage-0 deterministic pairwise ColleagueJudge gate (`< 5 ms`, `$0.00`).
 * Resolves immediately only when one response is deterministically clean while the other
 * commits severe anti-assistant or ungrounded-tool violations (score gap >= 3).
 */
export const evaluateDeterministicPairwiseColleagueGate = (
  input: DeterministicPairwiseColleagueGateInput
): Stage0CheckResult & {
  readonly lintA: ColleagueLintResult
  readonly lintB: ColleagueLintResult
} => {
  const startedMs = Date.now()
  const lintA = lintColleagueDraft({
    draftText: input.responseA,
    maxWords: input.maxWords,
    verifiedToolReceipts: input.verifiedToolReceiptsA
  })
  const lintB = lintColleagueDraft({
    draftText: input.responseB,
    maxWords: input.maxWords,
    verifiedToolReceipts: input.verifiedToolReceiptsB
  })
  const latencyMs = Math.max(0, Date.now() - startedMs)

  const scoreA = deterministicViolationScore(lintA)
  const scoreB = deterministicViolationScore(lintB)

  if (scoreA === 0 && scoreB >= 3) {
    return {
      resolved: true,
      verdict: "prefer_a",
      confidence: 1.0,
      reason: `stage0_clear_lint_margin(a=0,b=${scoreB})`,
      latencyMs,
      lintA,
      lintB
    }
  }
  if (scoreB === 0 && scoreA >= 3) {
    return {
      resolved: true,
      verdict: "prefer_b",
      confidence: 1.0,
      reason: `stage0_clear_lint_margin(a=${scoreA},b=0)`,
      latencyMs,
      lintA,
      lintB
    }
  }

  return {
    resolved: false,
    reason: `stage0_pairwise_ambiguous(a=${scoreA},b=${scoreB})`,
    latencyMs,
    lintA,
    lintB
  }
}

// ---------------------------------------------------------------------------
// Core 3-Stage Verifier Cascade Runner
// ---------------------------------------------------------------------------

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) return 0.5
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

const resolveCascadeTau = <TInput>(
  config: VerifierCascadeConfig<TInput>
): Effect.Effect<number, VerifierCascadeError> => {
  if (config.confidenceThresholdOverride !== undefined) {
    if (!isValidThreshold(config.confidenceThresholdOverride)) {
      return Effect.fail(
        new VerifierCascadeError({
          code: "invalid_config",
          message: `Invalid confidenceThresholdOverride ${String(config.confidenceThresholdOverride)}: must be in [0, 1]`
        })
      )
    }
    return Effect.succeed(config.confidenceThresholdOverride)
  }

  const settingName = config.confidenceSettingName ?? DEFAULT_CASCADE_CONFIDENCE_SETTING
  try {
    const resolved = resolveDecisionThreshold(settingName, config.decisionSettingOverrides)
    return Effect.succeed(resolved)
  } catch (err) {
    return Effect.fail(
      new VerifierCascadeError({
        code: "invalid_config",
        message: err instanceof Error ? err.message : String(err)
      })
    )
  }
}

const isEffectLike = <A, E>(
  value: A | Effect.Effect<A, E>
): value is Effect.Effect<A, E> => Effect.isEffect(value)

/**
 * Executes the 3-stage JudgeBench-pattern verifier cascade for a single item:
 *   Stage 0 (Deterministic `< 5 ms`, `$0.00`)
 *   -> Stage 1 (Fast local System One `Judgment` `<= 200 ms`, `$0.00`, pinned `BinnedCalibrationMapV1`)
 *   -> Stage 2 (Frontier bidirectional `ColleagueJudge` or Docker `R3` only when `max(calibratedProbs) <= tau`).
 */
export const runVerifierCascade = <TInput>(
  input: TInput,
  config: VerifierCascadeConfig<TInput>
): Effect.Effect<CascadeDecision, VerifierCascadeError> =>
  Effect.gen(function*() {
    const tau = yield* resolveCascadeTau(config)
    const fastBudgetMs = config.fastResolutionBudgetMs ?? DEFAULT_FAST_RESOLUTION_BUDGET_MS
    const defaultStage2CostUsd =
      config.defaultStage2CostUsd ?? DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
    const mismatchPolicy: CalibrationMismatchPolicy =
      config.calibrationMismatchPolicy ?? "escalate_to_stage2"

    // -----------------------------------------------------------------------
    // Stage 0: Deterministic Gate (< 5 ms, $0.00)
    // -----------------------------------------------------------------------
    const stage0Start = yield* Clock.currentTimeMillis
    const stage0Raw = config.stage0(input)
    const stage0Result = isEffectLike(stage0Raw) ? yield* stage0Raw : stage0Raw
    const stage0MeasuredMs = Math.max(0, (yield* Clock.currentTimeMillis) - stage0Start)
    const stage0LatencyMs = stage0Result.latencyMs ?? stage0MeasuredMs

    if (stage0Result.resolved && stage0Result.verdict !== undefined) {
      const confidence = clamp01(stage0Result.confidence ?? 1.0)
      return {
        schema: VERIFIER_CASCADE_SCHEMA_ID,
        verdict: stage0Result.verdict,
        resolvedStage: "stage0_deterministic",
        escalatedToFrontier: false,
        confidence,
        tau,
        stage1CalibrationApplied: false,
        stage0LatencyMs,
        stage1LatencyMs: 0,
        stage2LatencyMs: 0,
        totalLatencyMs: stage0LatencyMs,
        estimatedCostUsd: 0,
        resolvedUnder1s: stage0LatencyMs < fastBudgetMs,
        reason: stage0Result.reason
      }
    }

    // -----------------------------------------------------------------------
    // Stage 1: Fast Local System One Judgment (<= 200 ms, $0.00)
    // -----------------------------------------------------------------------
    const stage1Start = yield* Clock.currentTimeMillis
    const stage1Out = yield* config.stage1(input)
    const stage1MeasuredMs = Math.max(0, (yield* Clock.currentTimeMillis) - stage1Start)
    const stage1LatencyMs = stage1Out.latencyMs ?? stage1MeasuredMs
    const stage1CostUsd = Math.max(0, stage1Out.costUsd ?? 0)

    const posKey = stage1Out.positiveLabel ?? stage1Out.positiveVerdict
    const negKey = stage1Out.negativeLabel ?? stage1Out.negativeVerdict
    const rawProb = clamp01(stage1Out.rawProbability)
    const rawStage1Probs: Record<string, number> = {
      [posKey]: rawProb,
      [negKey]: clamp01(1 - rawProb)
    }

    const mustCalibrate =
      config.requireCalibrationMap ?? config.calibrationMap !== undefined

    let stage1CalibrationApplied = false
    let stage1CalibrationRefusalReason: CalibrationRefusalReason | undefined
    let calibratedProbs: Readonly<Record<string, number>> | undefined

    if (config.calibrationMap !== undefined) {
      const applied = applyCalibrationMap(config.calibrationMap, {
        modelIdentity: stage1Out.modelIdentity,
        questionSetDigest: stage1Out.questionSetDigest,
        rawProbability: stage1Out.rawProbability,
        positiveLabel: posKey,
        negativeLabel: negKey,
        ...(config.calibrationMinSamples !== undefined
          ? { minSamples: config.calibrationMinSamples }
          : {})
      })

      if (applied.ok) {
        stage1CalibrationApplied = true
        calibratedProbs = applied.calibratedProbs
      } else {
        stage1CalibrationRefusalReason = applied.reason
        if (mismatchPolicy === "fail_closed_error") {
          return yield* Effect.fail(
            new VerifierCascadeError({
              code: "calibration_pin_refused",
              message: applied.error,
              refusalReason: applied.reason
            })
          )
        }
      }
    } else if (mustCalibrate) {
      stage1CalibrationRefusalReason = "insufficient_samples"
      if (mismatchPolicy === "fail_closed_error") {
        return yield* Effect.fail(
          new VerifierCascadeError({
            code: "calibration_pin_refused",
            message: "Refusing Stage 1 short-circuit: required BinnedCalibrationMapV1 is missing",
            refusalReason: "insufficient_samples"
          })
        )
      }
    } else {
      calibratedProbs = rawStage1Probs
    }

    // Only allow Stage 1 fast exit if calibration succeeded (or was explicitly optional)
    // AND `max(calibratedProbs) > tau` (strict inequality matching JudgeBench cascade rule).
    if (calibratedProbs !== undefined && stage1CalibrationRefusalReason === undefined) {
      const pPos = calibratedProbs[posKey] ?? rawProb
      const pNeg = calibratedProbs[negKey] ?? clamp01(1 - pPos)
      const maxCalibratedProb = Math.max(pPos, pNeg)
      if (maxCalibratedProb > tau) {
        const verdict = pPos >= pNeg ? stage1Out.positiveVerdict : stage1Out.negativeVerdict
        const totalLatencyMs = stage0LatencyMs + stage1LatencyMs
        return {
          schema: VERIFIER_CASCADE_SCHEMA_ID,
          verdict,
          resolvedStage: "stage1_fast_judgment",
          escalatedToFrontier: false,
          confidence: maxCalibratedProb,
          tau,
          calibratedProbs,
          rawStage1Probs,
          stage1CalibrationApplied,
          stage0LatencyMs,
          stage1LatencyMs,
          stage2LatencyMs: 0,
          totalLatencyMs,
          estimatedCostUsd: stage1CostUsd,
          resolvedUnder1s: totalLatencyMs < fastBudgetMs,
          reason: `stage1_confident(maxP=${maxCalibratedProb.toFixed(4)}>tau=${tau.toFixed(4)})`
        }
      }
    }

    // -----------------------------------------------------------------------
    // Stage 2: Frontier Escalation (Bidirectional ColleagueJudge or Docker R3)
    // -----------------------------------------------------------------------
    const stage2Start = yield* Clock.currentTimeMillis
    const stage2Out = yield* config.stage2(input, {
      stage0Result,
      stage1Output: stage1Out,
      stage1CalibratedProbs: calibratedProbs,
      stage1CalibrationRefusalReason,
      tau
    })
    const stage2MeasuredMs = Math.max(0, (yield* Clock.currentTimeMillis) - stage2Start)
    const stage2LatencyMs = stage2Out.latencyMs ?? stage2MeasuredMs
    const stage2CostUsd = Math.max(0, stage2Out.costUsd ?? defaultStage2CostUsd)

    let bidirectionalDebiasedProbability: number | undefined
    let bidirectionalPositionBiasDelta: number | undefined
    let finalVerdict: CascadeVerdict
    let finalConfidence: number

    if (stage2Out.pRawAB !== undefined && stage2Out.pRawBA !== undefined) {
      const pAB = clamp01(stage2Out.pRawAB)
      const pBA = clamp01(stage2Out.pRawBA)
      const pDebiased = computeBidirectionalJudgeProbability(pAB, pBA)
      bidirectionalDebiasedProbability = pDebiased
      bidirectionalPositionBiasDelta = Math.abs(pAB - (1 - pBA))

      const tieMargin = stage2Out.tieMargin ?? DEFAULT_BIDIRECTIONAL_TIE_MARGIN
      if (stage2Out.verdict !== undefined) {
        finalVerdict = stage2Out.verdict
      } else if (Math.abs(pDebiased - 0.5) < tieMargin) {
        finalVerdict = "tie"
      } else if (pDebiased >= 0.5) {
        finalVerdict = stage2Out.positiveVerdict ?? stage1Out.positiveVerdict
      } else {
        finalVerdict = stage2Out.negativeVerdict ?? stage1Out.negativeVerdict
      }
      finalConfidence = Math.max(pDebiased, 1 - pDebiased)
    } else if (stage2Out.verdict !== undefined) {
      finalVerdict = stage2Out.verdict
      const p = stage2Out.probability !== undefined ? clamp01(stage2Out.probability) : 1.0
      finalConfidence = Math.max(p, 1 - p)
    } else if (stage2Out.probability !== undefined) {
      const p = clamp01(stage2Out.probability)
      finalVerdict =
        p >= 0.5
          ? (stage2Out.positiveVerdict ?? stage1Out.positiveVerdict)
          : (stage2Out.negativeVerdict ?? stage1Out.negativeVerdict)
      finalConfidence = Math.max(p, 1 - p)
    } else {
      return yield* Effect.fail(
        new VerifierCascadeError({
          code: "stage2_error",
          message: "Stage 2 frontier output must provide verdict, probability, or (pRawAB, pRawBA)"
        })
      )
    }

    const totalLatencyMs = stage0LatencyMs + stage1LatencyMs + stage2LatencyMs
    const totalCostUsd = stage1CostUsd + stage2CostUsd
    const escalationReason =
      stage2Out.reason ??
      (stage1CalibrationRefusalReason !== undefined
        ? `stage2_escalated_calibration_refused:${stage1CalibrationRefusalReason}`
        : `stage2_escalated_uncertain_band(tau=${tau.toFixed(4)})`)

    return {
      schema: VERIFIER_CASCADE_SCHEMA_ID,
      verdict: finalVerdict,
      resolvedStage: "stage2_frontier",
      escalatedToFrontier: true,
      confidence: finalConfidence,
      tau,
      ...(calibratedProbs !== undefined ? { calibratedProbs } : {}),
      rawStage1Probs,
      stage1CalibrationApplied,
      ...(stage1CalibrationRefusalReason !== undefined
        ? { stage1CalibrationRefusalReason }
        : {}),
      ...(bidirectionalDebiasedProbability !== undefined
        ? { bidirectionalDebiasedProbability }
        : {}),
      ...(bidirectionalPositionBiasDelta !== undefined
        ? { bidirectionalPositionBiasDelta }
        : {}),
      stage0LatencyMs,
      stage1LatencyMs,
      stage2LatencyMs,
      totalLatencyMs,
      estimatedCostUsd: totalCostUsd,
      resolvedUnder1s: totalLatencyMs < fastBudgetMs,
      reason: escalationReason
    }
  })

// ---------------------------------------------------------------------------
// Pareto Telemetry Summarizer & Batch Runner
// ---------------------------------------------------------------------------

const computeSortedPercentile = (sorted: ReadonlyArray<number>, q: number): number => {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))
  return sorted[idx]!
}

export interface SummarizeCascadeParetoOptions {
  /** Standalone frontier cost USD per item (default `0.00079` -> `$0.79 / 1,000` pairs). */
  readonly standaloneFrontierCostUsdPerItem?: number | undefined
  /** Optional ground-truth verdicts aligned 1:1 with `decisions` to report cascade accuracy. */
  readonly groundTruthVerdicts?: ReadonlyArray<CascadeVerdict> | undefined
}

/**
 * Summarizes full Pareto telemetry over a batch of `CascadeDecision` outputs:
 * `% resolved < 1s`, Stage 0/1/2 hit rates, estimated USD per 1,000 pairs vs standalone frontier,
 * and latency p50 / p95 / mean.
 */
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

export interface VerifierCascadeBatchResult {
  readonly decisions: ReadonlyArray<CascadeDecision>
  readonly telemetry: CascadeParetoTelemetry
}

/**
 * Executes a batch of items through `runVerifierCascade` and returns both per-item
 * `CascadeDecision` records and aggregated `CascadeParetoTelemetry`.
 */
export const runVerifierCascadeBatch = <TInput>(
  inputs: ReadonlyArray<TInput>,
  config: VerifierCascadeConfig<TInput>,
  telemetryOptions?: SummarizeCascadeParetoOptions
): Effect.Effect<VerifierCascadeBatchResult, VerifierCascadeError> =>
  Effect.gen(function*() {
    const decisions: Array<CascadeDecision> = []
    for (const item of inputs) {
      const decision = yield* runVerifierCascade(item, config)
      decisions.push(decision)
    }
    const telemetry = summarizeCascadeParetoTelemetry(decisions, {
      standaloneFrontierCostUsdPerItem:
        telemetryOptions?.standaloneFrontierCostUsdPerItem ?? config.defaultStage2CostUsd,
      groundTruthVerdicts: telemetryOptions?.groundTruthVerdicts
    })
    return { decisions, telemetry }
  })
