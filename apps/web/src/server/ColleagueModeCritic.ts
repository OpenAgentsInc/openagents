/**
 * OpenAgents Colleague-Mode Pre-Send Critic & 4-Slot Context-Bank Service (#14564, Spec §5 & §12).
 *
 * 100% Effect v4.2.0 (`Context.Service` + `Layer.effect`, `Effect.fn`, `Data.TaggedError`,
 * `Config.*` + `Config.Redacted`, `ApiHttpClient`, `Schema.fromJsonString`, `Ref`,
 * `Clock.currentTimeMillis`, `Effect.timeoutOption`, `Effect.log*`).
 *
 * Bounded by `Effect.timeoutOption(Duration.millis(1500))` (configurable via
 * `OA_OPERATOR_CRITIC_TIMEOUT_MS`); fails open to deterministic anti-assistant lint
 * with structured `Effect.logWarning` + ATIF-compatible telemetry flags.
 */
import {
  Clock,
  Config,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema
} from "effect"
import {
  buildColleagueContextEnvelope,
  lintColleagueDraft,
  type AssistantHabitFlag,
  type ColleagueBehaviorFlag,
  type ColleagueContextEnvelope,
  type ColleagueContextEnvelopeInput,
  type ColleagueLintResult
} from "@openagentsinc/shared/colleague-communication.ts"
import { SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE } from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  computeBidirectionalJudgeProbability,
  type BlindVoteChoice,
  type JudgeCalibrationReport
} from "@openagentsinc/shared/company-alignment.ts"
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
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  resolveDecisionThreshold,
  type DecisionBlock
} from "@openagentsinc/shared/decision-settings.ts"
import { ApiHttpClient } from "@openagentsinc/shared/effect-http-client.ts"
import {
  fitReAnchor,
  type FitReAnchorResult,
  type ReAnchorExample
} from "@openagentsinc/shared/reanchor.ts"
import { sha256Hex, utf8Compare } from "@openagentsinc/shared/sha256.ts"
import {
  DEFAULT_BIDIRECTIONAL_TIE_MARGIN,
  DEFAULT_FAST_RESOLUTION_BUDGET_MS,
  DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR,
  VERIFIER_CASCADE_SCHEMA_ID,
  evaluateDeterministicColleagueLintGate,
  evaluateDeterministicPairwiseColleagueGate,
  runVerifierCascade,
  summarizeCascadeParetoTelemetry,
  type CalibrationMismatchPolicy,
  type CascadeDecision,
  type CascadeParetoTelemetry,
  type CascadeStage,
  type Stage1JudgmentOutput,
  type Stage2FrontierOutput,
  type VerifierCascadeError
} from "@openagentsinc/shared/verifier-cascade.ts"

export const DEFAULT_COLLEAGUE_CRITIC_TIMEOUT_MS = 1_500
const MAX_TELEMETRY_LOG_ENTRIES = 500

export class ColleagueCriticError extends Data.TaggedError("ColleagueCriticError")<{
  readonly code: "lint_timeout" | "critic_unavailable" | "invalid_critic_response"
  readonly message: string
}> {}

export const ColleagueCriticConfig = Config.all({
  timeoutMs: Config.Int("OA_OPERATOR_CRITIC_TIMEOUT_MS").pipe(
    Config.orElse(() => Config.succeed(DEFAULT_COLLEAGUE_CRITIC_TIMEOUT_MS)),
    Config.map((n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_COLLEAGUE_CRITIC_TIMEOUT_MS))
  ),
  criticEndpointUrl: Config.option(Config.String("OA_OPERATOR_CRITIC_URL")).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (raw) => {
        const trimmed = raw.trim()
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none()
      })
    )
  ),
  criticApiKey: Config.option(Config.Redacted("OA_OPERATOR_CRITIC_API_KEY")).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const trimmed = Redacted.value(r).trim()
        return trimmed.length > 0 ? Option.some(Redacted.make(trimmed)) : Option.none()
      })
    )
  )
})
export type ColleagueCriticConfigValues = Config.Success<typeof ColleagueCriticConfig>

const RemoteCriticResponseSchema = Schema.Struct({
  rewrittenText: Schema.optional(Schema.String),
  assistantHabitFlags: Schema.optional(
    Schema.Array(Schema.Literals(["recap", "group_decision", "reflexive_holdoff"]))
  ),
  colleagueBehaviorFlags: Schema.optional(
    Schema.Array(Schema.Literals(["floats_possibility", "states_uncertainty", "new_idea"]))
  ),
  notes: Schema.optional(Schema.String)
})

export interface ColleagueModelCriticInput {
  readonly operatorId: string
  readonly channelId: string
  readonly draftText: string
  readonly deterministicLint: ColleagueLintResult
  readonly audienceLabel?: string | undefined
  readonly maxWords?: number | undefined
}

export interface ColleagueModelCriticPatch {
  readonly rewrittenText?: string | undefined
  readonly assistantHabitFlags?: ReadonlyArray<AssistantHabitFlag> | undefined
  readonly colleagueBehaviorFlags?: ReadonlyArray<ColleagueBehaviorFlag> | undefined
  readonly notes?: string | undefined
}

export interface ColleagueModelCriticBackendApi {
  readonly enabled: boolean
  readonly refineDraft: (
    input: ColleagueModelCriticInput
  ) => Effect.Effect<ColleagueModelCriticPatch | null, ColleagueCriticError>
}

export class ColleagueModelCriticBackend extends Context.Service<
  ColleagueModelCriticBackend,
  ColleagueModelCriticBackendApi
>()("openagents/ColleagueModelCriticBackend") {
  static readonly DeterministicOnly: Layer.Layer<ColleagueModelCriticBackend> = Layer.succeed(
    ColleagueModelCriticBackend,
    {
      enabled: false,
      refineDraft: () => Effect.succeed(null)
    }
  )

  static readonly fromHandler = (
    handler: (
      input: ColleagueModelCriticInput
    ) => Effect.Effect<ColleagueModelCriticPatch | null, ColleagueCriticError>
  ): Layer.Layer<ColleagueModelCriticBackend> =>
    Layer.succeed(ColleagueModelCriticBackend, {
      enabled: true,
      refineDraft: handler
    })

  static readonly HttpLive: Layer.Layer<ColleagueModelCriticBackend, never, ApiHttpClient> =
    Layer.effect(
      ColleagueModelCriticBackend,
      Effect.gen(function*() {
        const http = yield* ApiHttpClient
        const cfg = yield* ColleagueCriticConfig.pipe(
          Effect.orElseSucceed(
            (): ColleagueCriticConfigValues => ({
              timeoutMs: DEFAULT_COLLEAGUE_CRITIC_TIMEOUT_MS,
              criticEndpointUrl: Option.none(),
              criticApiKey: Option.none()
            })
          )
        )

        const decodeResponse = Schema.decodeUnknownEffect(
          Schema.fromJsonString(RemoteCriticResponseSchema)
        )

        const refineDraft = Effect.fn("ColleagueModelCriticBackend.refineDraft")(function*(
          input: ColleagueModelCriticInput
        ) {
          if (Option.isNone(cfg.criticEndpointUrl)) {
            return null
          }
          const url = cfg.criticEndpointUrl.value
          const headers: Record<string, string> = {
            "content-type": "application/json"
          }
          if (Option.isSome(cfg.criticApiKey)) {
            headers["authorization"] = `Bearer ${Redacted.value(cfg.criticApiKey.value)}`
          }

          const res = yield* http
            .request({
              method: "POST",
              url,
              headers,
              jsonBody: {
                operatorId: input.operatorId,
                channelId: input.channelId,
                draftText: input.draftText,
                audienceLabel: input.audienceLabel,
                maxWords: input.maxWords,
                deterministicFlags: input.deterministicLint.assistantHabitFlags
              },
              timeoutMs: cfg.timeoutMs,
              retries: 0
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new ColleagueCriticError({
                    code: "critic_unavailable",
                    message: err.message
                  })
              )
            )

          if (!res.ok) {
            return yield* Effect.fail(
              new ColleagueCriticError({
                code: "critic_unavailable",
                message: `Colleague critic HTTP ${res.status}`
              })
            )
          }

          const decoded = yield* decodeResponse(res.text).pipe(
            Effect.mapError(
              (err) =>
                new ColleagueCriticError({
                  code: "invalid_critic_response",
                  message: `Invalid colleague critic JSON response: ${String(err)}`
                })
            )
          )

          return {
            ...(decoded.rewrittenText !== undefined ? { rewrittenText: decoded.rewrittenText } : {}),
            ...(decoded.assistantHabitFlags !== undefined
              ? { assistantHabitFlags: decoded.assistantHabitFlags }
              : {}),
            ...(decoded.colleagueBehaviorFlags !== undefined
              ? { colleagueBehaviorFlags: decoded.colleagueBehaviorFlags }
              : {}),
            ...(decoded.notes !== undefined ? { notes: decoded.notes } : {})
          }
        })

        return {
          enabled: Option.isSome(cfg.criticEndpointUrl),
          refineDraft
        }
      })
    )
}

export type ColleagueCriticSource =
  | "deterministic_only"
  | "model_critic_plus_deterministic"
  | "deterministic_timeout_fallback"
  | "deterministic_error_fallback"
  | "cascade_stage0_deterministic"
  | "cascade_stage1_fast_judgment"
  | "cascade_stage2_frontier"

export interface ColleagueOutboundCascadeOptions {
  /** Stage-1 fast local System One judgment (`Olmicro` / `elephant-1`, `<= 200 ms`, `$0.00`). */
  readonly fastJudge: (
    input: ColleagueModelCriticInput
  ) => Effect.Effect<Stage1JudgmentOutput, VerifierCascadeError>
  /** Pinned Stage-1 consumer calibration map (`modelIdentity`, `questionSetDigest`). */
  readonly calibrationMap?: BinnedCalibrationMapV1 | undefined
  readonly requireCalibrationMap?: boolean | undefined
  readonly calibrationMismatchPolicy?: CalibrationMismatchPolicy | undefined
  readonly decisionSettingOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly confidenceThresholdOverride?: number | undefined
  readonly allowStage0FastPass?: boolean | undefined
  readonly stage2CostUsd?: number | undefined
}

export interface ColleagueOutboundLintInput {
  readonly operatorId: string
  readonly channelId: string
  readonly draftText: string
  readonly audienceLabel?: string | undefined
  readonly maxWords?: number | undefined
  readonly isRequestedReportOrDiff?: boolean | undefined
  readonly verifiedToolReceipts?: ReadonlyArray<string> | undefined
  readonly enableModelRefinement?: boolean | undefined
  readonly timeoutMsOverride?: number | undefined
  /** Optional 3-stage verifier cascade (Stage 0 lint -> Stage 1 fast judgment -> Stage 2 frontier). */
  readonly cascade?: ColleagueOutboundCascadeOptions | undefined
}

export interface ColleagueOutboundLintOutcome {
  readonly finalText: string
  readonly lint: ColleagueLintResult
  readonly source: ColleagueCriticSource
  readonly timedOut: boolean
  readonly latencyMs: number
  readonly assistantHabitFlags: ReadonlyArray<AssistantHabitFlag>
  readonly colleagueBehaviorFlags: ReadonlyArray<ColleagueBehaviorFlag>
  readonly notes?: string | undefined
  readonly cascadeDecision?: CascadeDecision | undefined
}

export interface ColleagueCriticTelemetryEvent {
  readonly operatorId: string
  readonly channelId: string
  readonly source: ColleagueCriticSource
  readonly cascadeStage?: CascadeStage | undefined
  readonly timedOut: boolean
  readonly wasRewritten: boolean
  readonly passed: boolean
  readonly assistantHabitFlags: ReadonlyArray<AssistantHabitFlag>
  readonly colleagueBehaviorFlags: ReadonlyArray<ColleagueBehaviorFlag>
  readonly ungroundedToolClaims: ReadonlyArray<string>
  readonly wordCount: number
  readonly maxWords: number
  readonly latencyMs: number
  readonly recordedMs: number
}

export interface ColleaguePairwiseJudgeInput {
  readonly pairId: string
  readonly responseA: string
  readonly responseB: string
  readonly maxWords?: number | undefined
  readonly verifiedToolReceiptsA?: ReadonlyArray<string> | undefined
  readonly verifiedToolReceiptsB?: ReadonlyArray<string> | undefined
  readonly stage1Judge: (
    input: { readonly pairId: string; readonly responseA: string; readonly responseB: string }
  ) => Effect.Effect<Stage1JudgmentOutput, VerifierCascadeError>
  readonly stage2FrontierJudge: (
    input: { readonly pairId: string; readonly responseA: string; readonly responseB: string }
  ) => Effect.Effect<Stage2FrontierOutput, VerifierCascadeError>
  readonly calibrationMap?: BinnedCalibrationMapV1 | undefined
  readonly requireCalibrationMap?: boolean | undefined
  readonly calibrationMismatchPolicy?: CalibrationMismatchPolicy | undefined
  readonly decisionSettingOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly confidenceThresholdOverride?: number | undefined
  readonly defaultStage2CostUsd?: number | undefined
}

export interface ColleagueModeCriticApi {
  readonly buildContextEnvelope: (
    input: ColleagueContextEnvelopeInput
  ) => Effect.Effect<ColleagueContextEnvelope>
  readonly lintOutboundDraft: (
    input: ColleagueOutboundLintInput
  ) => Effect.Effect<ColleagueOutboundLintOutcome>
  readonly judgePairwiseCascade: (
    input: ColleaguePairwiseJudgeInput
  ) => Effect.Effect<CascadeDecision, VerifierCascadeError>
  readonly getRecentTelemetry: (
    limit?: number
  ) => Effect.Effect<ReadonlyArray<ColleagueCriticTelemetryEvent>>
}

const dedupeFlags = <T extends string>(
  first: ReadonlyArray<T>,
  second?: ReadonlyArray<T>
): ReadonlyArray<T> => {
  const out: Array<T> = []
  for (const item of [...first, ...(second ?? [])]) {
    if (!out.includes(item)) out.push(item)
  }
  return out
}

/**
 * Evaluates a pairwise `ColleagueJudge` comparison through the 3-stage JudgeBench cascade:
 *   Stage 0: deterministic pairwise anti-assistant & ungrounded-tool lint (`< 5 ms`, `$0.00`)
 *   Stage 1: local `Olmicro` / `elephant-1` judgment with pinned `BinnedCalibrationMapV1` (`<= 200 ms`, `$0.00`)
 *   Stage 2: bidirectional frontier `ColleagueJudge` (`P_judge(A>B) = 0.5*(p(A,B) + (1 - p(B,A)))`)
 *            invoked ONLY when `max(calibratedProbs) <= tau` (or Stage 1 calibration refuses).
 */
export const evaluateColleaguePairCascade = (
  input: ColleaguePairwiseJudgeInput
): Effect.Effect<CascadeDecision, VerifierCascadeError> =>
  runVerifierCascade(input, {
    calibrationMap: input.calibrationMap,
    requireCalibrationMap: input.requireCalibrationMap,
    calibrationMismatchPolicy: input.calibrationMismatchPolicy,
    decisionSettingOverrides: input.decisionSettingOverrides,
    confidenceThresholdOverride: input.confidenceThresholdOverride,
    defaultStage2CostUsd:
      input.defaultStage2CostUsd ?? DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR,
    stage0: (req) =>
      evaluateDeterministicPairwiseColleagueGate({
        responseA: req.responseA,
        responseB: req.responseB,
        maxWords: req.maxWords,
        verifiedToolReceiptsA: req.verifiedToolReceiptsA,
        verifiedToolReceiptsB: req.verifiedToolReceiptsB
      }),
    stage1: (req) =>
      req.stage1Judge({
        pairId: req.pairId,
        responseA: req.responseA,
        responseB: req.responseB
      }),
    stage2: (req) =>
      req.stage2FrontierJudge({
        pairId: req.pairId,
        responseA: req.responseA,
        responseB: req.responseB
      })
  })

export class ColleagueModeCriticService extends Context.Service<
  ColleagueModeCriticService,
  ColleagueModeCriticApi
>()("openagents/ColleagueModeCriticService") {
  static readonly Live: Layer.Layer<
    ColleagueModeCriticService,
    never,
    ColleagueModelCriticBackend
  > = Layer.effect(
    ColleagueModeCriticService,
    Effect.gen(function*() {
      const backend = yield* ColleagueModelCriticBackend
      const cfg = yield* ColleagueCriticConfig.pipe(
        Effect.orElseSucceed(
          (): ColleagueCriticConfigValues => ({
            timeoutMs: DEFAULT_COLLEAGUE_CRITIC_TIMEOUT_MS,
            criticEndpointUrl: Option.none(),
            criticApiKey: Option.none()
          })
        )
      )
      const telemetryRef = yield* Ref.make<ReadonlyArray<ColleagueCriticTelemetryEvent>>([])

      const buildContextEnvelope = Effect.fn("ColleagueModeCriticService.buildContextEnvelope")(
        function*(input: ColleagueContextEnvelopeInput) {
          return buildColleagueContextEnvelope(input)
        }
      )

      const judgePairwiseCascade = Effect.fn("ColleagueModeCriticService.judgePairwiseCascade")(
        function*(input: ColleaguePairwiseJudgeInput) {
          return yield* evaluateColleaguePairCascade(input)
        }
      )

      const lintOutboundDraft = Effect.fn("ColleagueModeCriticService.lintOutboundDraft")(
        function*(input: ColleagueOutboundLintInput) {
          const startedMs = yield* Clock.currentTimeMillis
          const baseLint = lintColleagueDraft({
            draftText: input.draftText,
            maxWords: input.maxWords,
            isRequestedReportOrDiff: input.isRequestedReportOrDiff,
            verifiedToolReceipts: input.verifiedToolReceipts
          })

          let finalLint = baseLint
          let source: ColleagueCriticSource = "deterministic_only"
          let timedOut = false
          let assistantHabitFlags: ReadonlyArray<AssistantHabitFlag> = baseLint.assistantHabitFlags
          let colleagueBehaviorFlags: ReadonlyArray<ColleagueBehaviorFlag> =
            baseLint.colleagueBehaviorFlags
          let notes: string | undefined
          let cascadeDecision: CascadeDecision | undefined

          const timeoutMs =
            input.timeoutMsOverride !== undefined &&
            Number.isFinite(input.timeoutMsOverride) &&
            input.timeoutMsOverride > 0
              ? Math.floor(input.timeoutMsOverride)
              : cfg.timeoutMs

          const runFrontierModelRefinement = (
            onSuccessSource: ColleagueCriticSource
          ) =>
            Effect.gen(function*() {
              const modelResult = yield* backend
                .refineDraft({
                  operatorId: input.operatorId,
                  channelId: input.channelId,
                  draftText: baseLint.rewrittenText,
                  deterministicLint: baseLint,
                  audienceLabel: input.audienceLabel,
                  maxWords: input.maxWords
                })
                .pipe(
                  Effect.timeoutOption(Duration.millis(timeoutMs)),
                  Effect.map((opt) =>
                    Option.isSome(opt)
                      ? ({ kind: "ok", patch: opt.value } as const)
                      : ({ kind: "timeout" } as const)
                  ),
                  Effect.catchTag("ColleagueCriticError", (err) =>
                    Effect.succeed({ kind: "error", error: err } as const)
                  )
                )

              if (modelResult.kind === "timeout") {
                timedOut = true
                source = "deterministic_timeout_fallback"
                yield* Effect.logWarning(
                  "ColleagueModeCritic timed out; failing open to deterministic anti-assistant lint"
                ).pipe(
                  Effect.annotateLogs({
                    operatorId: input.operatorId,
                    channelId: input.channelId,
                    timeoutMs
                  })
                )
              } else if (modelResult.kind === "error") {
                source = "deterministic_error_fallback"
                yield* Effect.logWarning(
                  `ColleagueModeCritic degraded to deterministic lint (${modelResult.error.code}): ${modelResult.error.message}`
                ).pipe(
                  Effect.annotateLogs({
                    operatorId: input.operatorId,
                    channelId: input.channelId,
                    errorCode: modelResult.error.code
                  })
                )
              } else if (modelResult.patch !== null) {
                const patch = modelResult.patch
                const candidateText =
                  patch.rewrittenText && patch.rewrittenText.trim().length > 0
                    ? patch.rewrittenText.trim()
                    : baseLint.rewrittenText

                const postLint = lintColleagueDraft({
                  draftText: candidateText,
                  maxWords: input.maxWords,
                  isRequestedReportOrDiff: input.isRequestedReportOrDiff,
                  verifiedToolReceipts: input.verifiedToolReceipts
                })

                finalLint = {
                  ...postLint,
                  originalText: baseLint.originalText,
                  wasRewritten: postLint.rewrittenText !== baseLint.originalText,
                  strippedOpeners: dedupeFlags(baseLint.strippedOpeners, postLint.strippedOpeners)
                }
                assistantHabitFlags = dedupeFlags(
                  dedupeFlags(baseLint.assistantHabitFlags, postLint.assistantHabitFlags),
                  patch.assistantHabitFlags
                )
                colleagueBehaviorFlags = dedupeFlags(
                  dedupeFlags(baseLint.colleagueBehaviorFlags, postLint.colleagueBehaviorFlags),
                  patch.colleagueBehaviorFlags
                )
                notes = patch.notes
                source = onSuccessSource
              }
            })

          if (input.cascade !== undefined && input.enableModelRefinement !== false) {
            const cascadeCfg = input.cascade
            const cascadeOutcome = yield* runVerifierCascade(input, {
              calibrationMap: cascadeCfg.calibrationMap,
              requireCalibrationMap: cascadeCfg.requireCalibrationMap,
              calibrationMismatchPolicy: cascadeCfg.calibrationMismatchPolicy ?? "escalate_to_stage2",
              decisionSettingOverrides: cascadeCfg.decisionSettingOverrides,
              confidenceThresholdOverride: cascadeCfg.confidenceThresholdOverride,
              defaultStage2CostUsd:
                cascadeCfg.stage2CostUsd ?? DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR,
              stage0: (req) =>
                evaluateDeterministicColleagueLintGate({
                  draftText: req.draftText,
                  maxWords: req.maxWords,
                  isRequestedReportOrDiff: req.isRequestedReportOrDiff,
                  verifiedToolReceipts: req.verifiedToolReceipts,
                  allowFastPassOnCleanColleagueDraft: cascadeCfg.allowStage0FastPass ?? true
                }),
              stage1: (req) =>
                cascadeCfg.fastJudge({
                  operatorId: req.operatorId,
                  channelId: req.channelId,
                  draftText: baseLint.rewrittenText,
                  deterministicLint: baseLint,
                  audienceLabel: req.audienceLabel,
                  maxWords: req.maxWords
                }),
              stage2: () =>
                Effect.gen(function*() {
                  if (backend.enabled) {
                    yield* runFrontierModelRefinement("cascade_stage2_frontier")
                  }
                  return {
                    verdict: finalLint.passed ? ("pass" as const) : ("fail" as const),
                    costUsd: backend.enabled
                      ? (cascadeCfg.stage2CostUsd ?? DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR)
                      : 0,
                    reason: timedOut
                      ? "stage2_frontier_timeout_fallback"
                      : backend.enabled
                        ? "stage2_frontier_refined"
                        : "stage2_backend_disabled_deterministic"
                  }
                })
            }).pipe(
              Effect.catchTag("VerifierCascadeError", (err) =>
                Effect.logWarning(
                  `ColleagueModeCritic cascade error (${err.code}); failing open to deterministic lint: ${err.message}`
                ).pipe(Effect.as(null))
              )
            )

            if (cascadeOutcome !== null) {
              cascadeDecision = cascadeOutcome
              if (cascadeOutcome.resolvedStage === "stage0_deterministic") {
                source = "cascade_stage0_deterministic"
              } else if (cascadeOutcome.resolvedStage === "stage1_fast_judgment") {
                source = "cascade_stage1_fast_judgment"
              } else if (source === "deterministic_only") {
                source = "cascade_stage2_frontier"
              }
            } else {
              source = "deterministic_error_fallback"
            }
          } else if (backend.enabled && input.enableModelRefinement !== false) {
            yield* runFrontierModelRefinement("model_critic_plus_deterministic")
          }

          const finishedMs = yield* Clock.currentTimeMillis
          const latencyMs = Math.max(0, finishedMs - startedMs)

          const telemetryEntry: ColleagueCriticTelemetryEvent = {
            operatorId: input.operatorId,
            channelId: input.channelId,
            source,
            ...(cascadeDecision !== undefined ? { cascadeStage: cascadeDecision.resolvedStage } : {}),
            timedOut,
            wasRewritten: finalLint.wasRewritten,
            passed: finalLint.passed,
            assistantHabitFlags,
            colleagueBehaviorFlags,
            ungroundedToolClaims: finalLint.ungroundedToolClaims,
            wordCount: finalLint.wordCount,
            maxWords: finalLint.maxWords,
            latencyMs,
            recordedMs: finishedMs
          }

          yield* Ref.update(telemetryRef, (prev) => {
            const next = [...prev, telemetryEntry]
            return next.length > MAX_TELEMETRY_LOG_ENTRIES
              ? next.slice(next.length - MAX_TELEMETRY_LOG_ENTRIES)
              : next
          })

          return {
            finalText: finalLint.rewrittenText,
            lint: finalLint,
            source,
            timedOut,
            latencyMs,
            assistantHabitFlags,
            colleagueBehaviorFlags,
            ...(notes !== undefined ? { notes } : {}),
            ...(cascadeDecision !== undefined ? { cascadeDecision } : {})
          }
        }
      )

      const getRecentTelemetry = Effect.fn("ColleagueModeCriticService.getRecentTelemetry")(
        function*(limit = 50) {
          const all = yield* Ref.get(telemetryRef)
          const safeLimit = Math.max(1, Math.floor(limit))
          return all.length > safeLimit ? all.slice(all.length - safeLimit) : all
        }
      )

      return {
        buildContextEnvelope,
        lintOutboundDraft,
        judgePairwiseCascade,
        getRecentTelemetry
      }
    })
  )

  static readonly DeterministicLive: Layer.Layer<ColleagueModeCriticService> =
    ColleagueModeCriticService.Live.pipe(
      Layer.provide(ColleagueModelCriticBackend.DeterministicOnly)
    )

  static readonly HttpLive: Layer.Layer<ColleagueModeCriticService, never, ApiHttpClient> =
    ColleagueModeCriticService.Live.pipe(
      Layer.provide(ColleagueModelCriticBackend.HttpLive)
    )
}

// ---------------------------------------------------------------------------
// ColleagueJudge Offline Calibration Against Blind Human Votes (Spec §8.3, #14609 D5)
// ---------------------------------------------------------------------------

export interface ColleagueJudgeTrace {
  readonly pairId: string
  readonly snapshotId?: string | undefined
  readonly modelIdentity: string
  readonly questionSetDigest: string
  /** Optional Stage-0 deterministic pre-check outcome (`< 5 ms`, `$0.00`). */
  readonly stage0Resolved?: boolean | undefined
  readonly stage0Verdict?: "prefer_a" | "prefer_b" | undefined
  readonly stage0LatencyMs?: number | undefined
  /** Stage-1 fast local System One judge raw probability `P(A > B)` in `[0, 1]`. */
  readonly stage1RawProbA: number
  readonly stage1LatencyMs?: number | undefined
  /** Stage-2 frontier judge raw `P(first > second)` in `(A, B)` order. */
  readonly frontierPRawAB: number
  /** Stage-2 frontier judge raw `P(first > second)` in `(B, A)` order. */
  readonly frontierPRawBA: number
  readonly frontierLatencyMs?: number | undefined
  readonly frontierCostUsd?: number | undefined
}

export interface ColleagueBlindHumanVote {
  readonly pairId: string
  readonly choice: BlindVoteChoice
  readonly voterAccountId?: string | undefined
}

export interface CalibrateColleagueJudgeOptions {
  readonly datasetRev?: string | undefined
  /** Held-out fraction for blind agreement & Pareto evaluation (default `0.20` -> 80/20 split). */
  readonly holdoutFraction?: number | undefined
  /** Minimum held-out blind human agreement gate (default `0.70`, Spec §8.3). */
  readonly minRequiredAgreementRate?: number | undefined
  readonly numCalibrationBins?: number | undefined
  readonly eceBins?: number | undefined
  /** Starting Stage-1 escalation threshold `tau` (default resolved via `"judge.cascade.confidence"` = `0.78`). */
  readonly defaultTau?: number | undefined
  /** Cost weight for a wrong Stage-1 fast-exit (`FP`) in ReAnchor expected-loss (default `3.0`). */
  readonly fpCost?: number | undefined
  /** Cost weight for an unnecessary Stage-2 escalation (`FN`) in ReAnchor expected-loss (default `1.0`). */
  readonly fnCost?: number | undefined
  readonly standaloneFrontierCostUsdPerPair?: number | undefined
  readonly judgeModelLabel?: string | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
  readonly calibratedAtMs?: number | undefined
}

export interface ColleagueJudgeCalibrationResult {
  readonly totalMatchedPairs: number
  readonly decisivePairs: number
  readonly skippedOrTiedPairs: number
  readonly trainPairCount: number
  readonly holdoutPairCount: number
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly defaultTau: number
  readonly fittedTau: number
  readonly calibrationMap: BinnedCalibrationMapV1
  readonly reanchorResult: FitReAnchorResult
  readonly holdoutAgreementRate: number
  readonly holdoutAgreedPairs: number
  readonly holdoutEvaluatedPairs: number
  readonly minRequiredAgreementRate: number
  readonly passedAgreementGate: boolean
  readonly holdoutStage1EceBefore: number
  readonly holdoutStage1EceAfter: number
  readonly holdoutStage1BrierBefore: number
  readonly holdoutStage1BrierAfter: number
  readonly holdoutResolvedUnder1sRate: number
  readonly holdoutCostSavingsUsdPer1000: number
  readonly holdoutCostSavingsPct: number
  readonly paretoTelemetry: CascadeParetoTelemetry
  readonly judgeCalibrationReport: JudgeCalibrationReport
}

const COLLEAGUE_SPLIT_SALT = "openagents.colleague-judge.holdout-split:"

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) return 0.5
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/**
 * Calibrates the 3-stage `ColleagueJudge` verifier cascade against blind human votes
 * on a deterministic group-grouped 80/20 split (`COMPANY_ALIGNED_OPERATORS_SPEC.md` §8.3, #14609 D5):
 *
 *   1. Joins traces with blind human majority votes (excluding skips and ties from decisive labels).
 *   2. Splits strictly 80% train / 20% holdout by `snapshotId ?? pairId` (zero snapshot leakage).
 *   3. Fits pinned `BinnedCalibrationMapV1` strictly on the 80% train split via `fitBinnedCalibrationMap`.
 *   4. Fits Stage-1 cascade cutoff `tau` (`judge.cascade.confidence`) strictly on the 80% train split
 *      via `fitReAnchor` (5-fold SHA-256 group CV + task-cluster bootstrap CI).
 *   5. Evaluates the full 3-stage cascade on the untouched 20% holdout slice, verifying the
 *      `>= 70%` blind human agreement gate and reporting held-out ECE, Brier, `% < 1s`, and cost savings.
 */
export const calibrateColleagueJudgeAgainstBlindVotes = (
  judgeTraces: ReadonlyArray<ColleagueJudgeTrace>,
  blindHumanVotes: ReadonlyArray<ColleagueBlindHumanVote>,
  options?: CalibrateColleagueJudgeOptions
): ColleagueJudgeCalibrationResult => {
  const holdoutFraction = options?.holdoutFraction ?? 0.2
  if (!Number.isFinite(holdoutFraction) || holdoutFraction <= 0 || holdoutFraction >= 0.5) {
    throw new Error(`Invalid holdoutFraction ${String(holdoutFraction)}: must be in (0, 0.5)`)
  }
  const minRequiredAgreementRate =
    options?.minRequiredAgreementRate ?? SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE
  const numCalibrationBins = options?.numCalibrationBins ?? 10
  const eceBins = options?.eceBins ?? CALIBRATION_DEFAULT_ECE_BINS
  const defaultTau = options?.defaultTau ?? resolveDecisionThreshold("judge.cascade.confidence")
  const fpCost = options?.fpCost ?? 3.0
  const fnCost = options?.fnCost ?? 1.0
  const standaloneFrontierCostUsdPerPair =
    options?.standaloneFrontierCostUsdPerPair ?? DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
  const datasetRev = options?.datasetRev ?? "colleague-blind-votes-v1"
  const calibratedAtMs = options?.calibratedAtMs ?? Date.now()

  // 1. Aggregate blind human votes per pairId
  const voteCounts = new Map<string, { preferA: number; preferB: number; ties: number; skips: number }>()
  for (const vote of blindHumanVotes) {
    let bucket = voteCounts.get(vote.pairId)
    if (!bucket) {
      bucket = { preferA: 0, preferB: 0, ties: 0, skips: 0 }
      voteCounts.set(vote.pairId, bucket)
    }
    if (vote.choice === "prefer_a") bucket.preferA += 1
    else if (vote.choice === "prefer_b") bucket.preferB += 1
    else if (vote.choice === "tie") bucket.ties += 1
    else bucket.skips += 1
  }

  interface MatchedPair {
    readonly trace: ColleagueJudgeTrace
    readonly groupId: string
    readonly humanChoice: "prefer_a" | "prefer_b"
  }

  const matched: Array<MatchedPair> = []
  let totalMatchedPairs = 0
  let skippedOrTiedPairs = 0

  for (const trace of judgeTraces) {
    const counts = voteCounts.get(trace.pairId)
    if (!counts) continue
    totalMatchedPairs += 1
    if (counts.preferA === counts.preferB) {
      skippedOrTiedPairs += 1
      continue
    }
    matched.push({
      trace,
      groupId: trace.snapshotId ?? trace.pairId,
      humanChoice: counts.preferA > counts.preferB ? "prefer_a" : "prefer_b"
    })
  }

  if (matched.length < CALIBRATION_MIN_SAMPLES_FLOOR + 5) {
    throw new Error(
      `calibrateColleagueJudgeAgainstBlindVotes requires at least ${CALIBRATION_MIN_SAMPLES_FLOOR + 5} decisive matched pairs for an 80/20 split; got ${matched.length}`
    )
  }

  const modelIdentity = matched[0]!.trace.modelIdentity
  const questionSetDigest = matched[0]!.trace.questionSetDigest
  for (const item of matched) {
    if (item.trace.modelIdentity !== modelIdentity) {
      throw new Error(
        `Mixed modelIdentity in judgeTraces: "${item.trace.modelIdentity}" !== "${modelIdentity}"`
      )
    }
    if (item.trace.questionSetDigest !== questionSetDigest) {
      throw new Error(
        `Mixed questionSetDigest in judgeTraces: "${item.trace.questionSetDigest}" !== "${questionSetDigest}"`
      )
    }
  }

  // 2. Deterministic group-grouped 80/20 split (whole snapshots never leak across train/holdout)
  const distinctGroups = Array.from(new Set(matched.map((m) => m.groupId)))
    .map((groupId) => ({
      groupId,
      digest: sha256Hex(`${COLLEAGUE_SPLIT_SALT}${groupId}`)
    }))
    .sort((a, b) => utf8Compare(a.digest, b.digest) || utf8Compare(a.groupId, b.groupId))

  const targetHoldoutGroups = Math.max(
    1,
    Math.min(distinctGroups.length - 1, Math.round(distinctGroups.length * holdoutFraction))
  )
  const holdoutGroupSet = new Set<string>(
    distinctGroups.slice(0, targetHoldoutGroups).map((g) => g.groupId)
  )

  const trainPairs: Array<MatchedPair> = []
  const holdoutPairs: Array<MatchedPair> = []
  for (const item of matched) {
    if (holdoutGroupSet.has(item.groupId)) holdoutPairs.push(item)
    else trainPairs.push(item)
  }

  if (trainPairs.length < CALIBRATION_MIN_SAMPLES_FLOOR || holdoutPairs.length === 0) {
    throw new Error(
      `80/20 split produced insufficient pairs (train=${trainPairs.length}, holdout=${holdoutPairs.length})`
    )
  }

  // 3. Fit pinned BinnedCalibrationMapV1 strictly on the 80% training split
  const trainDecisionTraces: Array<DecisionTraceRecordV1> = trainPairs.map((item) => {
    const rawP = clamp01(item.trace.stage1RawProbA)
    return {
      id: item.trace.pairId,
      settingName: "judge.cascade.confidence",
      rawProbs: { prefer_a: rawP, prefer_b: clamp01(1 - rawP) },
      threshold: defaultTau,
      modelIdentity,
      questionSetDigest,
      outcome: item.humanChoice,
      groupId: item.groupId,
      taskId: item.groupId
    }
  })

  const calibrationMap = fitBinnedCalibrationMap({
    traces: trainDecisionTraces,
    modelIdentity,
    questionSetDigest,
    positiveLabel: "prefer_a",
    numBins: numCalibrationBins,
    eceBins
  })

  // 4. Fit Stage-1 cascade cutoff `tau` (`judge.cascade.confidence`) strictly on the 80% train split
  // Positive label "true" means Stage-1's calibrated call matches the blind human vote (safe fast-exit);
  // "false" means Stage-1 disagrees with the blind human vote (should escalate to Stage 2!).
  const reanchorExamples: Array<ReAnchorExample> = trainPairs.map((item) => {
    const rawP = clamp01(item.trace.stage1RawProbA)
    const cal = applyCalibrationMap(calibrationMap, {
      modelIdentity,
      questionSetDigest,
      rawProbability: rawP,
      positiveLabel: "prefer_a",
      negativeLabel: "prefer_b"
    })
    const calP = cal.ok ? cal.calibratedProbability : rawP
    const maxCalProb = Math.max(calP, clamp01(1 - calP))
    const stage1Predicted: "prefer_a" | "prefer_b" = calP >= 0.5 ? "prefer_a" : "prefer_b"
    return {
      id: item.trace.pairId,
      group: item.groupId,
      task: item.groupId,
      answers: {
        "judge.cascade.confidence": {
          kind: "bool",
          probability: maxCalProb
        }
      },
      label: stage1Predicted === item.humanChoice ? "true" : "false"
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

  // 5. Evaluate on the untouched 20% held-out slice (ECE, Brier, agreement gate, Pareto telemetry)
  const holdoutRawBinary: Array<BinaryProbOutcome> = []
  const holdoutCalBinary: Array<BinaryProbOutcome> = []
  const holdoutDecisions: Array<CascadeDecision> = []
  const holdoutTruths: Array<"prefer_a" | "prefer_b"> = []

  for (const item of holdoutPairs) {
    const rawP = clamp01(item.trace.stage1RawProbA)
    const positive = item.humanChoice === "prefer_a"
    holdoutRawBinary.push({ probability: rawP, positive })

    const cal = applyCalibrationMap(calibrationMap, {
      modelIdentity,
      questionSetDigest,
      rawProbability: rawP,
      positiveLabel: "prefer_a",
      negativeLabel: "prefer_b"
    })
    const calP = cal.ok ? cal.calibratedProbability : rawP
    holdoutCalBinary.push({ probability: calP, positive })
    holdoutTruths.push(item.humanChoice)

    const stage0LatencyMs = item.trace.stage0LatencyMs ?? 2
    const stage1LatencyMs = item.trace.stage1LatencyMs ?? 140
    const frontierLatencyMs = item.trace.frontierLatencyMs ?? 2_350
    const frontierCostUsd = item.trace.frontierCostUsd ?? standaloneFrontierCostUsdPerPair

    if (item.trace.stage0Resolved && item.trace.stage0Verdict !== undefined) {
      holdoutDecisions.push({
        schema: VERIFIER_CASCADE_SCHEMA_ID,
        verdict: item.trace.stage0Verdict,
        resolvedStage: "stage0_deterministic",
        escalatedToFrontier: false,
        confidence: 1.0,
        tau: fittedTau,
        stage1CalibrationApplied: false,
        stage0LatencyMs,
        stage1LatencyMs: 0,
        stage2LatencyMs: 0,
        totalLatencyMs: stage0LatencyMs,
        estimatedCostUsd: 0,
        resolvedUnder1s: stage0LatencyMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
        reason: "stage0_deterministic_holdout"
      })
      continue
    }

    const calibratedProbs: Record<string, number> = {
      prefer_a: calP,
      prefer_b: clamp01(1 - calP)
    }
    const maxCalProb = Math.max(calP, clamp01(1 - calP))

    if (cal.ok && maxCalProb > fittedTau) {
      const totalLatencyMs = stage0LatencyMs + stage1LatencyMs
      holdoutDecisions.push({
        schema: VERIFIER_CASCADE_SCHEMA_ID,
        verdict: calP >= 0.5 ? "prefer_a" : "prefer_b",
        resolvedStage: "stage1_fast_judgment",
        escalatedToFrontier: false,
        confidence: maxCalProb,
        tau: fittedTau,
        calibratedProbs,
        rawStage1Probs: { prefer_a: rawP, prefer_b: clamp01(1 - rawP) },
        stage1CalibrationApplied: true,
        stage0LatencyMs,
        stage1LatencyMs,
        stage2LatencyMs: 0,
        totalLatencyMs,
        estimatedCostUsd: 0,
        resolvedUnder1s: totalLatencyMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
        reason: `stage1_confident(maxP=${maxCalProb.toFixed(4)}>tau=${fittedTau.toFixed(4)})`
      })
      continue
    }

    // Stage 2 bidirectional frontier ColleagueJudge
    const pAB = clamp01(item.trace.frontierPRawAB)
    const pBA = clamp01(item.trace.frontierPRawBA)
    const pDebiased = computeBidirectionalJudgeProbability(pAB, pBA)
    const biasDelta = Math.abs(pAB - (1 - pBA))
    const verdict =
      Math.abs(pDebiased - 0.5) < DEFAULT_BIDIRECTIONAL_TIE_MARGIN
        ? ("tie" as const)
        : pDebiased >= 0.5
          ? ("prefer_a" as const)
          : ("prefer_b" as const)
    const totalLatencyMs = stage0LatencyMs + stage1LatencyMs + frontierLatencyMs

    holdoutDecisions.push({
      schema: VERIFIER_CASCADE_SCHEMA_ID,
      verdict,
      resolvedStage: "stage2_frontier",
      escalatedToFrontier: true,
      confidence: Math.max(pDebiased, clamp01(1 - pDebiased)),
      tau: fittedTau,
      calibratedProbs,
      rawStage1Probs: { prefer_a: rawP, prefer_b: clamp01(1 - rawP) },
      stage1CalibrationApplied: cal.ok,
      ...(!cal.ok ? { stage1CalibrationRefusalReason: cal.reason } : {}),
      bidirectionalDebiasedProbability: pDebiased,
      bidirectionalPositionBiasDelta: biasDelta,
      stage0LatencyMs,
      stage1LatencyMs,
      stage2LatencyMs: frontierLatencyMs,
      totalLatencyMs,
      estimatedCostUsd: frontierCostUsd,
      resolvedUnder1s: totalLatencyMs < DEFAULT_FAST_RESOLUTION_BUDGET_MS,
      reason: `stage2_bidirectional_frontier(tau=${fittedTau.toFixed(4)})`
    })
  }

  let holdoutAgreedPairs = 0
  for (let i = 0; i < holdoutDecisions.length; i++) {
    if (holdoutDecisions[i]!.verdict === holdoutTruths[i]!) {
      holdoutAgreedPairs += 1
    }
  }
  const holdoutEvaluatedPairs = holdoutDecisions.length
  const holdoutAgreementRate =
    holdoutEvaluatedPairs > 0 ? holdoutAgreedPairs / holdoutEvaluatedPairs : 0
  const passedAgreementGate =
    holdoutEvaluatedPairs > 0 && holdoutAgreementRate >= minRequiredAgreementRate

  const paretoTelemetry = summarizeCascadeParetoTelemetry(holdoutDecisions, {
    standaloneFrontierCostUsdPerItem: standaloneFrontierCostUsdPerPair,
    groundTruthVerdicts: holdoutTruths
  })

  const holdoutStage1EceBefore = computeEce(holdoutRawBinary, eceBins)
  const holdoutStage1EceAfter = computeEce(holdoutCalBinary, eceBins)
  const holdoutStage1BrierBefore = computeBrierScore(holdoutRawBinary)
  const holdoutStage1BrierAfter = computeBrierScore(holdoutCalBinary)

  const judgeCalibrationReport: JudgeCalibrationReport = {
    judgeModel: options?.judgeModelLabel ?? `${modelIdentity}->frontier-bidirectional-cascade`,
    evaluatedPairs: holdoutEvaluatedPairs,
    agreedPairs: holdoutAgreedPairs,
    agreementRate: holdoutAgreementRate,
    minRequiredAgreementRate,
    passed: passedAgreementGate,
    calibratedAtMs
  }

  return {
    totalMatchedPairs,
    decisivePairs: matched.length,
    skippedOrTiedPairs,
    trainPairCount: trainPairs.length,
    holdoutPairCount: holdoutPairs.length,
    modelIdentity,
    questionSetDigest,
    defaultTau,
    fittedTau,
    calibrationMap,
    reanchorResult,
    holdoutAgreementRate,
    holdoutAgreedPairs,
    holdoutEvaluatedPairs,
    minRequiredAgreementRate,
    passedAgreementGate,
    holdoutStage1EceBefore,
    holdoutStage1EceAfter,
    holdoutStage1BrierBefore,
    holdoutStage1BrierAfter,
    holdoutResolvedUnder1sRate: paretoTelemetry.resolvedUnder1sRate,
    holdoutCostSavingsUsdPer1000: paretoTelemetry.costSavingsUsdPer1000,
    holdoutCostSavingsPct: paretoTelemetry.costSavingsPct,
    paretoTelemetry,
    judgeCalibrationReport
  }
}
