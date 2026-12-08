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
import { ApiHttpClient } from "@openagentsinc/shared/effect-http-client.ts"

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
}

export interface ColleagueCriticTelemetryEvent {
  readonly operatorId: string
  readonly channelId: string
  readonly source: ColleagueCriticSource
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

export interface ColleagueModeCriticApi {
  readonly buildContextEnvelope: (
    input: ColleagueContextEnvelopeInput
  ) => Effect.Effect<ColleagueContextEnvelope>
  readonly lintOutboundDraft: (
    input: ColleagueOutboundLintInput
  ) => Effect.Effect<ColleagueOutboundLintOutcome>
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

          const shouldInvokeModel = backend.enabled && input.enableModelRefinement !== false
          if (shouldInvokeModel) {
            const timeoutMs =
              input.timeoutMsOverride !== undefined &&
              Number.isFinite(input.timeoutMsOverride) &&
              input.timeoutMsOverride > 0
                ? Math.floor(input.timeoutMsOverride)
                : cfg.timeoutMs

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
              source = "model_critic_plus_deterministic"
            }
          }

          const finishedMs = yield* Clock.currentTimeMillis
          const latencyMs = Math.max(0, finishedMs - startedMs)

          const telemetryEntry: ColleagueCriticTelemetryEvent = {
            operatorId: input.operatorId,
            channelId: input.channelId,
            source,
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
            ...(notes !== undefined ? { notes } : {})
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
