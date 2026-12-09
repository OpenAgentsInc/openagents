/**
 * OpenAgents Company-Aligned Operators Two-Stage Ambient Triage Service (#14564, Spec §4 & §12).
 *
 * 100% Effect v4.2.0 (`Context.Service` + `Layer.effect`, `Effect.fn`, `Data.TaggedError`,
 * `Config.*` + `Config.Redacted`, `ApiHttpClient`, `Schema.fromJsonString`, `FiberMap`,
 * `Cache.make`, `Ref`, `Clock.currentTimeMillis`, `Effect.timeoutOption`, `Effect.log*`).
 *
 * Pipeline:
 *   Stage 0 (#authority policy): ambientActive, budgetOk, cooldownOk, ownBot/suppressed,
 *           rolling channel caps (3/hour, 12/24h; explicit @mention bypasses ambient caps).
 *   Stage 1 (0-token decision gate): `gemini-decision-1` via `ApiHttpClient` (or pluggable
 *           `AmbientDecisionGate` layer), returning `pMissionImpact`, `pInterjectNow`,
 *           `recommendedMode`, and `matchedGoalOrPromiseId`.
 *   Stage 2 (#authority routing): combines effective threshold (default 0.78 clamped [0.60, 0.95],
 *           +0.15 90s human-deference boost capped 0.98, ignoredAmbientStreak +0.05/+0.10/24h
 *           SILENT_ACT_INTERNAL-only auto-downgrade) into `SILENT_ABSORB | SILENT_ACT_INTERNAL |
 *           PROPOSE_IN_THREAD | ESCALATE_INTERACTION`, records a `triage_decision_v1` audit
 *           receipt, and schedules a 30-minute `FiberMap` + `Effect.sleep` engagement post-check.
 */
import {
  Cache,
  Clock,
  Config,
  Context,
  Data,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema
} from "effect"
import { ApiHttpClient } from "@openagentsinc/shared/effect-http-client.ts"
import { applyCalibrationMap } from "@openagentsinc/shared/decision-calibration.ts"
import { resolveDecisionThreshold } from "@openagentsinc/shared/decision-settings.ts"
import {
  GEMINI_DECISIONS_MODEL,
  GEMINI_DECISIONS_URL
} from "@openagentsinc/shared/memory-distillation.ts"
import {
  AmbientTriageMode,
  clampInterjectThreshold,
  computeEffectiveInterjectThreshold,
  computeNextBackoffUntilMs,
  evaluateTriageBackoffState,
  evaluateTriageStage0,
  evaluateTriageStage2Route,
  OPERATOR_TRIAGE_DAY_WINDOW_MS,
  OPERATOR_TRIAGE_HOUR_WINDOW_MS,
  OPERATOR_TRIAGE_HUMAN_DEFERENCE_WINDOW_MS,
  OPERATOR_TRIAGE_IGNORED_CHECK_WINDOW_MS,
  type TriageBackoffState,
  type TriageDecisionLogReceipt,
  type TriageDecisionSource,
  type TriageStage0DenialReason
} from "@openagentsinc/shared/operator-triage-policy.ts"
import {
  resolveSlackTriageThresholds,
  SLACK_TRIAGE_QUESTION_SET_DIGEST,
  type SlackTriageCalibrationBundle,
  type SlackTriageSettingsSource
} from "./SlackTriageCalibration.ts"
export {
  calibrateSlackTriageAndGuardianFromFeedback,
  resolveSlackTriageThresholds,
  SLACK_TRIAGE_DECISION_QUESTIONS,
  SLACK_TRIAGE_QUESTION_SET_DIGEST,
  type CalibrateSlackAndGuardianOptions,
  type CalibrateSlackAndGuardianResult,
  type GuardianCheckpointFeedback,
  type ResolvedSlackTriageThresholds,
  type SlackCalibrationMetrics,
  type SlackTriageCalibrationBundle,
  type SlackTriageFeedbackLog,
  type SlackTriageSettingsSource
} from "./SlackTriageCalibration.ts"

const DEFAULT_DECISION_GATE_TIMEOUT_MS = 1_500
const MAX_AUDIT_LOG_RECEIPTS = 500
const MAX_STAGE1_RECENT_MESSAGES = 12
const MAX_STAGE1_OPEN_PROMISES = 10

export class AmbientTriageError extends Data.TaggedError("AmbientTriageError")<{
  readonly code:
    | "decision_gate_timeout"
    | "decision_gate_http_error"
    | "decision_gate_malformed"
    | "decision_gate_unconfigured"
    | "rate_limited"
    | "channel_backoff_active"
  readonly message: string
}> {}

const optTrimmedString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const trimmed = v.trim()
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none()
      })
    )
  )

const optTrimmedRedacted = (
  name: string
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const trimmed = Redacted.value(r).trim()
        return trimmed.length > 0 ? Option.some(Redacted.make(trimmed)) : Option.none()
      })
    )
  )

export const AmbientTriageConfig = Config.all({
  primaryGeminiKey: optTrimmedRedacted("OA_GEMINI_DECISIONS_KEY"),
  fallbackGeminiKey: optTrimmedRedacted("GEMINI_API_KEY"),
  geminiDecisionsUrl: optTrimmedString("OA_GEMINI_DECISIONS_URL").pipe(
    Config.map((opt) => Option.getOrElse(opt, () => GEMINI_DECISIONS_URL))
  ),
  defaultInterjectThreshold: Config.Number("OA_OPERATOR_AMBIENT_THRESHOLD").pipe(
    Config.orElse(() => Config.succeed(resolveDecisionThreshold("slack.triage.silence_bias"))),
    Config.map((v) => clampInterjectThreshold(v))
  ),
  decisionGateTimeoutMs: Config.Int("OA_OPERATOR_DECISION_GATE_TIMEOUT_MS").pipe(
    Config.orElse(() => Config.succeed(DEFAULT_DECISION_GATE_TIMEOUT_MS)),
    Config.map((v) =>
      Number.isFinite(v) && v > 0 ? Math.floor(v) : DEFAULT_DECISION_GATE_TIMEOUT_MS
    )
  )
}).pipe(
  Config.map((raw) => ({
    geminiDecisionsApiKey: Option.isSome(raw.primaryGeminiKey)
      ? raw.primaryGeminiKey
      : raw.fallbackGeminiKey,
    geminiDecisionsUrl: raw.geminiDecisionsUrl,
    defaultInterjectThreshold: raw.defaultInterjectThreshold,
    decisionGateTimeoutMs: raw.decisionGateTimeoutMs
  }))
)
export type AmbientTriageConfigValues = Config.Success<typeof AmbientTriageConfig>

export interface AmbientGoalSummary {
  readonly goalId: string
  readonly title: string
  readonly status?: string | undefined
}

export interface AmbientPromiseSummary {
  readonly promiseId: string
  readonly title: string
  readonly status?: string | undefined
}

export interface AmbientRecentMessage {
  readonly authorSlackUserId: string
  readonly authorLabel: string
  readonly text: string
  readonly timestampMs: number
  readonly mentionedOperator?: boolean | undefined
}

export interface AmbientDecisionGateInput {
  readonly operatorId: string
  readonly roleTitle: string
  readonly mission: string
  readonly activeGoals: ReadonlyArray<AmbientGoalSummary>
  readonly openPromises: ReadonlyArray<AmbientPromiseSummary>
  readonly channelId: string
  readonly threadTs: string
  readonly senderLabel: string
  readonly senderRoleNote?: string | undefined
  readonly incomingText: string
  readonly recentMessages: ReadonlyArray<AmbientRecentMessage>
}

export interface AmbientDecisionGateOutput {
  readonly pMissionImpact: number
  readonly pInterjectNow: number
  readonly recommendedMode: AmbientTriageMode
  readonly internalActionUseful: boolean
  readonly matchedGoalOrPromiseId: string | null
  readonly source: TriageDecisionSource
  readonly inputTokens: number
  readonly latencyMs: number
}

export interface AmbientDecisionGateApi {
  readonly scoreEvent: (
    input: AmbientDecisionGateInput
  ) => Effect.Effect<AmbientDecisionGateOutput, AmbientTriageError>
}

const GeminiDecisionNoulAnswerSchema = Schema.Struct({
  noul: Schema.Number,
  confidence: Schema.optional(Schema.Number)
})

const GeminiDecisionChoiceAnswerSchema = Schema.Struct({
  choice: AmbientTriageMode,
  confidence: Schema.optional(Schema.Number)
})

const GeminiDecisionOptionalStringChoiceSchema = Schema.Struct({
  choice: Schema.String,
  confidence: Schema.optional(Schema.Number)
})

const GeminiAmbientDecisionResponseSchema = Schema.Struct({
  answers: Schema.Struct({
    mission_impact: GeminiDecisionNoulAnswerSchema,
    interject_now: GeminiDecisionNoulAnswerSchema,
    recommended_mode: GeminiDecisionChoiceAnswerSchema,
    internal_action_useful: Schema.optional(GeminiDecisionNoulAnswerSchema),
    matched_goal_or_promise: Schema.optional(GeminiDecisionOptionalStringChoiceSchema)
  }),
  usage: Schema.optional(
    Schema.Struct({
      total_input_tokens: Schema.optional(Schema.Number)
    })
  )
})

const truncate = (value: string, maxChars: number): string => {
  const trimmed = value.trim()
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars - 1)}…`
}

const clampUnit = (v: number): number => {
  if (!Number.isFinite(v)) return 0
  if (v < 0) return 0
  if (v > 1) return 1
  return v
}

export const buildGeminiAmbientTriageRequest = (
  input: AmbientDecisionGateInput
): Record<string, unknown> => {
  const activeGoals = input.activeGoals
    .filter((g) => g.status !== "achieved" && g.status !== "superseded")
    .slice(0, 6)
    .map((g) => ({ id: g.goalId, title: truncate(g.title, 120) }))
  const openPromises = input.openPromises
    .filter((p) => p.status !== "verified_done" && p.status !== "cancelled")
    .slice(0, MAX_STAGE1_OPEN_PROMISES)
    .map((p) => ({ id: p.promiseId, title: truncate(p.title, 120) }))
  const recentMessages = input.recentMessages
    .slice(-MAX_STAGE1_RECENT_MESSAGES)
    .map((m) => ({
      author: truncate(m.authorLabel, 48),
      text: truncate(m.text, 240)
    }))

  const compactContext = {
    role_title: truncate(input.roleTitle, 100),
    mission: truncate(input.mission, 240),
    active_goals: activeGoals,
    open_promises: openPromises,
    sender: truncate(input.senderLabel, 60),
    ...(input.senderRoleNote ? { sender_role_note: truncate(input.senderRoleNote, 120) } : {}),
    recent_messages: recentMessages,
    incoming_event: truncate(input.incomingText, 600)
  }

  const candidateIds: Record<string, string> = {
    none: "No active goal or open promise matched"
  }
  for (const g of activeGoals) {
    candidateIds[g.id] = `Goal: ${g.title}`
  }
  for (const p of openPromises) {
    candidateIds[p.id] = `Promise: ${p.title}`
  }

  return {
    model: GEMINI_DECISIONS_MODEL,
    input: [{ type: "text", text: JSON.stringify(compactContext) }],
    questions: {
      mission_impact: {
        type: "noul",
        instructions:
          "Probability that this event materially affects the Operator's mission, active first-month goals, or open promises.",
        criteria: {
          true_description: "Materially impacts an active goal, open promise, or core mission",
          false_description: "Casual chatter, unrelated discussion, or already resolved status"
        }
      },
      interject_now: {
        type: "noul",
        instructions:
          "Probability that posting a message right now adds net value teammates do not already have (penalize active human back-and-forth where humans are already answering).",
        criteria: {
          true_description: "Posting now unblocks a teammate or surfaces critical missing context",
          false_description: "Stay silent or act internally without adding channel noise"
        }
      },
      internal_action_useful: {
        type: "noul",
        instructions:
          "Whether silent internal verification, metric checking, or promise updating is useful without posting to the channel.",
        criteria: {
          true_description: "Useful silent internal work exists (verify metrics, update promise, draft item)",
          false_description: "No internal action needed"
        }
      },
      recommended_mode: {
        type: "choice",
        instructions: "Select the single best routing mode for this event.",
        criteria: {
          SILENT_ABSORB: "Absorb into rolling context with zero chat output",
          SILENT_ACT_INTERNAL: "Verify metrics, update promise ledger, or prepare draft internally with zero chat output",
          PROPOSE_IN_THREAD: "Post a concise, colleague-toned reply in thread",
          ESCALATE_INTERACTION: "Escalate via human approval/attention interaction (ixn_)"
        }
      },
      matched_goal_or_promise: {
        type: "choice",
        instructions: "Cite the specific active goal or open promise ID that triggered relevance, or 'none'.",
        criteria: candidateIds
      }
    }
  }
}

export class AmbientDecisionGate extends Context.Service<
  AmbientDecisionGate,
  AmbientDecisionGateApi
>()("openagents/AmbientDecisionGate") {
  static readonly fromHandler = (
    handler: (
      input: AmbientDecisionGateInput
    ) => Effect.Effect<AmbientDecisionGateOutput, AmbientTriageError>
  ): Layer.Layer<AmbientDecisionGate> =>
    Layer.succeed(AmbientDecisionGate, {
      scoreEvent: handler
    })

  static readonly GeminiLive: Layer.Layer<AmbientDecisionGate, never, ApiHttpClient> =
    Layer.effect(
      AmbientDecisionGate,
      Effect.gen(function*() {
        const http = yield* ApiHttpClient
        const cfg = yield* AmbientTriageConfig.pipe(
          Effect.orElseSucceed(
            (): AmbientTriageConfigValues => ({
              geminiDecisionsApiKey: Option.none(),
              geminiDecisionsUrl: GEMINI_DECISIONS_URL,
              defaultInterjectThreshold: resolveDecisionThreshold("slack.triage.silence_bias"),
              decisionGateTimeoutMs: DEFAULT_DECISION_GATE_TIMEOUT_MS
            })
          )
        )

        const decodeResponse = Schema.decodeUnknownEffect(
          Schema.fromJsonString(GeminiAmbientDecisionResponseSchema)
        )

        const scoreEvent = Effect.fn("AmbientDecisionGate.scoreEvent")(function*(
          input: AmbientDecisionGateInput
        ) {
          const startedMs = yield* Clock.currentTimeMillis
          if (Option.isNone(cfg.geminiDecisionsApiKey)) {
            return yield* Effect.fail(
              new AmbientTriageError({
                code: "decision_gate_unconfigured",
                message: "OA_GEMINI_DECISIONS_KEY / GEMINI_API_KEY is not configured"
              })
            )
          }

          const apiKey = Redacted.value(cfg.geminiDecisionsApiKey.value)
          const resOpt = yield* http
            .request({
              method: "POST",
              url: cfg.geminiDecisionsUrl,
              headers: {
                "content-type": "application/json",
                "x-goog-api-key": apiKey
              },
              jsonBody: buildGeminiAmbientTriageRequest(input),
              timeoutMs: cfg.decisionGateTimeoutMs,
              retries: 0
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new AmbientTriageError({
                    code: err.message.toLowerCase().includes("timed out")
                      ? "decision_gate_timeout"
                      : "decision_gate_http_error",
                    message: err.message
                  })
              ),
              Effect.timeoutOption(Duration.millis(cfg.decisionGateTimeoutMs))
            )

          if (Option.isNone(resOpt)) {
            return yield* Effect.fail(
              new AmbientTriageError({
                code: "decision_gate_timeout",
                message: `gemini-decision-1 timed out after ${cfg.decisionGateTimeoutMs}ms`
              })
            )
          }

          const res = resOpt.value
          if (!res.ok) {
            return yield* Effect.fail(
              new AmbientTriageError({
                code: "decision_gate_http_error",
                message: `gemini-decision-1 HTTP ${res.status}`
              })
            )
          }

          const decoded = yield* decodeResponse(res.text).pipe(
            Effect.mapError(
              (err) =>
                new AmbientTriageError({
                  code: "decision_gate_malformed",
                  message: `Malformed gemini-decision-1 response: ${String(err)}`
                })
            )
          )

          const finishedMs = yield* Clock.currentTimeMillis
          const matchedRaw = decoded.answers.matched_goal_or_promise?.choice ?? "none"
          const matchedGoalOrPromiseId =
            matchedRaw && matchedRaw !== "none" ? matchedRaw : null

          return {
            pMissionImpact: clampUnit(decoded.answers.mission_impact.noul),
            pInterjectNow: clampUnit(decoded.answers.interject_now.noul),
            recommendedMode: decoded.answers.recommended_mode.choice,
            internalActionUseful:
              (decoded.answers.internal_action_useful?.noul ?? 0) >= 0.5,
            matchedGoalOrPromiseId,
            source: "gemini-decision-1" as const,
            inputTokens: decoded.usage?.total_input_tokens ?? 0,
            latencyMs: Math.max(0, finishedMs - startedMs)
          }
        })

        return { scoreEvent }
      })
    )
}

export interface ChannelTriageState {
  readonly operatorId: string
  readonly channelId: string
  readonly ambientPostTimestampsMs: ReadonlyArray<number>
  readonly ignoredAmbientStreak: number
  readonly backoffUntilMs: number
  readonly calibrationFlagged: boolean
  readonly lastAmbientPostMs: number | null
}

interface PendingAmbientPost {
  readonly key: string
  readonly operatorId: string
  readonly channelId: string
  readonly postTs: string
  readonly postedAtMs: number
  readonly acknowledged: boolean
}

interface HumanActivityRecord {
  readonly slackUserId: string
  readonly timestampMs: number
  readonly mentionedOperator: boolean
}

export interface SlackAmbientTriageInput {
  readonly operatorId: string
  readonly teamId: string
  readonly channelId: string
  readonly threadTs: string
  readonly messageTs: string
  readonly roleTitle: string
  readonly mission: string
  readonly activeGoals?: ReadonlyArray<AmbientGoalSummary> | undefined
  readonly openPromises?: ReadonlyArray<AmbientPromiseSummary> | undefined
  readonly baseInterjectThreshold?: number | undefined
  readonly decisionOverrides?: SlackTriageSettingsSource | null | undefined
  readonly calibrationBundle?: SlackTriageCalibrationBundle | null | undefined
  readonly isExplicitMention: boolean
  readonly ambientActive: boolean
  readonly isOwnBot: boolean
  readonly isSuppressed?: boolean | undefined
  readonly budgetOk: boolean
  readonly cooldownOk?: boolean | undefined
  readonly senderSlackUserId: string
  readonly senderLabel: string
  readonly senderRoleNote?: string | undefined
  readonly text: string
  readonly recentMessages?: ReadonlyArray<AmbientRecentMessage> | undefined
  readonly recordPostIfRoutedPublic?: boolean | undefined
}

export interface SlackAmbientTriageOutcome {
  readonly finalMode: AmbientTriageMode
  readonly stage0Admitted: boolean
  readonly stage0DenialReason: TriageStage0DenialReason | null
  readonly effectiveThreshold: number
  readonly humanDeferenceApplied: boolean
  readonly ignoredAmbientStreak: number
  readonly backoffState: TriageBackoffState
  readonly calibrationFlagged: boolean
  readonly downgradedByBackoff: boolean
  readonly downgradedByRateCap: boolean
  readonly matchedGoalOrPromiseId: string | null
  readonly receipt: TriageDecisionLogReceipt
}

export interface SlackAmbientTriageApi {
  readonly triageEvent: (
    input: SlackAmbientTriageInput
  ) => Effect.Effect<SlackAmbientTriageOutcome>
  readonly recordHumanThreadActivity: (input: {
    readonly operatorId: string
    readonly channelId: string
    readonly threadTs: string
    readonly slackUserId: string
    readonly mentionedOperator: boolean
  }) => Effect.Effect<void>
  readonly recordAmbientPost: (input: {
    readonly operatorId: string
    readonly channelId: string
    readonly postTs: string
  }) => Effect.Effect<void>
  readonly recordHumanEngagement: (input: {
    readonly operatorId: string
    readonly channelId: string
    readonly postTs?: string | undefined
  }) => Effect.Effect<void>
  readonly getChannelState: (
    operatorId: string,
    channelId: string
  ) => Effect.Effect<ChannelTriageState>
  readonly listAuditLogs: (opts?: {
    readonly operatorId?: string | undefined
    readonly channelId?: string | undefined
    readonly limit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<TriageDecisionLogReceipt>>
  readonly setCalibrationBundle: (
    bundle: SlackTriageCalibrationBundle | null
  ) => Effect.Effect<void>
}

const channelKeyOf = (operatorId: string, channelId: string): string =>
  `${operatorId}:${channelId}`

const threadKeyOf = (operatorId: string, channelId: string, threadTs: string): string =>
  `${operatorId}:${channelId}:${threadTs}`

const postKeyOf = (operatorId: string, channelId: string, postTs: string): string =>
  `${operatorId}:${channelId}:${postTs}`

const emptyChannelState = (operatorId: string, channelId: string): ChannelTriageState => ({
  operatorId,
  channelId,
  ambientPostTimestampsMs: [],
  ignoredAmbientStreak: 0,
  backoffUntilMs: 0,
  calibrationFlagged: false,
  lastAmbientPostMs: null
})

const pruneChannelTimestamps = (
  timestamps: ReadonlyArray<number>,
  nowMs: number
): {
  readonly retained24h: ReadonlyArray<number>
  readonly postsLastHour: number
  readonly postsLast24h: number
} => {
  const dayCutoff = nowMs - OPERATOR_TRIAGE_DAY_WINDOW_MS
  const hourCutoff = nowMs - OPERATOR_TRIAGE_HOUR_WINDOW_MS
  const retained24h = timestamps.filter((ts) => ts > dayCutoff && ts <= nowMs)
  let postsLastHour = 0
  for (const ts of retained24h) {
    if (ts > hourCutoff) postsLastHour += 1
  }
  return {
    retained24h,
    postsLastHour,
    postsLast24h: retained24h.length
  }
}

export class SlackAmbientTriageService extends Context.Service<
  SlackAmbientTriageService,
  SlackAmbientTriageApi
>()("openagents/SlackAmbientTriageService") {
  static readonly Live: Layer.Layer<SlackAmbientTriageService, never, AmbientDecisionGate> =
    Layer.effect(
      SlackAmbientTriageService,
      Effect.gen(function*() {
        const decisionGate = yield* AmbientDecisionGate
        const cfg = yield* AmbientTriageConfig.pipe(
          Effect.orElseSucceed(
            (): AmbientTriageConfigValues => ({
              geminiDecisionsApiKey: Option.none(),
              geminiDecisionsUrl: GEMINI_DECISIONS_URL,
              defaultInterjectThreshold: resolveDecisionThreshold("slack.triage.silence_bias"),
              decisionGateTimeoutMs: DEFAULT_DECISION_GATE_TIMEOUT_MS
            })
          )
        )

        const channelStatesRef = yield* Ref.make<ReadonlyMap<string, ChannelTriageState>>(new Map())
        const threadActivityRef = yield* Ref.make<
          ReadonlyMap<string, ReadonlyArray<HumanActivityRecord>>
        >(new Map())
        const pendingPostsRef = yield* Ref.make<ReadonlyMap<string, PendingAmbientPost>>(new Map())
        const auditLogsRef = yield* Ref.make<ReadonlyArray<TriageDecisionLogReceipt>>([])
        const receiptSeqRef = yield* Ref.make<number>(0)
        const calibrationBundleRef = yield* Ref.make<SlackTriageCalibrationBundle | null>(null)

        // Scoped FiberMap auto-interrupts all 30-minute post-check fibers when Layer Scope closes
        const postCheckFibers = yield* FiberMap.make<string>()

        // Rolling 24h deduplication cache for processed triage receipts / post checks
        const postDedupCache = yield* Cache.make({
          capacity: 4096,
          timeToLive: Duration.hours(24),
          lookup: (_key: string) => Effect.succeed(true)
        })

        const getNormalizedChannelState = (
          operatorId: string,
          channelId: string,
          nowMs: number
        ): Effect.Effect<{
          readonly state: ChannelTriageState
          readonly postsLastHour: number
          readonly postsLast24h: number
          readonly recoveredFromBackoff: boolean
        }> =>
          Effect.gen(function*() {
            let recoveredFromBackoff = false
            let outState = emptyChannelState(operatorId, channelId)
            let postsLastHour = 0
            let postsLast24h = 0

            yield* Ref.update(channelStatesRef, (map) => {
              const key = channelKeyOf(operatorId, channelId)
              const existing = map.get(key) ?? emptyChannelState(operatorId, channelId)
              const pruned = pruneChannelTimestamps(existing.ambientPostTimestampsMs, nowMs)
              postsLastHour = pruned.postsLastHour
              postsLast24h = pruned.postsLast24h

              let ignoredAmbientStreak = existing.ignoredAmbientStreak
              let backoffUntilMs = existing.backoffUntilMs
              let calibrationFlagged = existing.calibrationFlagged

              // Automatic 24h backoff recovery once window expires
              if (backoffUntilMs > 0 && nowMs >= backoffUntilMs) {
                ignoredAmbientStreak = 0
                backoffUntilMs = 0
                calibrationFlagged = false
                recoveredFromBackoff = true
              }

              const next: ChannelTriageState = {
                ...existing,
                ambientPostTimestampsMs: pruned.retained24h,
                ignoredAmbientStreak,
                backoffUntilMs,
                calibrationFlagged
              }
              outState = next
              const copy = new Map(map)
              copy.set(key, next)
              return copy
            })

            if (recoveredFromBackoff) {
              yield* Effect.logInfo(
                "Channel 24h ambient backoff expired; recovered to silence-calibrated ambient mode"
              ).pipe(Effect.annotateLogs({ operatorId, channelId }))
            }

            return { state: outState, postsLastHour, postsLast24h, recoveredFromBackoff }
          })

        const appendAuditReceipt = (receipt: TriageDecisionLogReceipt): Effect.Effect<void> =>
          Ref.update(auditLogsRef, (prev) => {
            const next = [...prev, receipt]
            return next.length > MAX_AUDIT_LOG_RECEIPTS
              ? next.slice(next.length - MAX_AUDIT_LOG_RECEIPTS)
              : next
          })

        const recordAmbientPost = Effect.fn("SlackAmbientTriageService.recordAmbientPost")(
          function*(input: {
            readonly operatorId: string
            readonly channelId: string
            readonly postTs: string
          }) {
            const nowMs = yield* Clock.currentTimeMillis
            const pKey = postKeyOf(input.operatorId, input.channelId, input.postTs)

            const alreadyTracked = yield* Cache.has(postDedupCache, pKey)
            if (alreadyTracked) return
            yield* Cache.set(postDedupCache, pKey, true)

            yield* Ref.update(channelStatesRef, (map) => {
              const cKey = channelKeyOf(input.operatorId, input.channelId)
              const existing =
                map.get(cKey) ?? emptyChannelState(input.operatorId, input.channelId)
              const pruned = pruneChannelTimestamps(existing.ambientPostTimestampsMs, nowMs)
              const next: ChannelTriageState = {
                ...existing,
                ambientPostTimestampsMs: [...pruned.retained24h, nowMs],
                lastAmbientPostMs: nowMs
              }
              const copy = new Map(map)
              copy.set(cKey, next)
              return copy
            })

            yield* Ref.update(pendingPostsRef, (map) => {
              const copy = new Map(map)
              copy.set(pKey, {
                key: pKey,
                operatorId: input.operatorId,
                channelId: input.channelId,
                postTs: input.postTs,
                postedAtMs: nowMs,
                acknowledged: false
              })
              return copy
            })

            // Schedule 30-minute post-check fiber (deterministic under TestClock)
            yield* FiberMap.run(
              postCheckFibers,
              pKey,
              Effect.gen(function*() {
                yield* Effect.sleep(Duration.millis(OPERATOR_TRIAGE_IGNORED_CHECK_WINDOW_MS))
                const pendingMap = yield* Ref.get(pendingPostsRef)
                const pending = pendingMap.get(pKey)
                if (!pending || pending.acknowledged) return

                const checkNowMs = yield* Clock.currentTimeMillis
                let downgraded = false
                let nextStreak = 0

                yield* Ref.update(pendingPostsRef, (map) => {
                  const copy = new Map(map)
                  copy.delete(pKey)
                  return copy
                })

                yield* Ref.update(channelStatesRef, (map) => {
                  const cKey = channelKeyOf(input.operatorId, input.channelId)
                  const existing =
                    map.get(cKey) ?? emptyChannelState(input.operatorId, input.channelId)
                  nextStreak = existing.ignoredAmbientStreak + 1
                  const nextBackoffUntil = computeNextBackoffUntilMs(nextStreak, checkNowMs)
                  const backoffUntilMs =
                    nextBackoffUntil > 0
                      ? Math.max(existing.backoffUntilMs, nextBackoffUntil)
                      : existing.backoffUntilMs
                  const calibrationFlagged = existing.calibrationFlagged || nextBackoffUntil > 0
                  downgraded = nextBackoffUntil > 0

                  const copy = new Map(map)
                  copy.set(cKey, {
                    ...existing,
                    ignoredAmbientStreak: nextStreak,
                    backoffUntilMs,
                    calibrationFlagged
                  })
                  return copy
                })

                if (downgraded) {
                  yield* Effect.logWarning(
                    "Ambient channel auto-downgraded to SILENT_ACT_INTERNAL for 24h after 3 ignored posts"
                  ).pipe(
                    Effect.annotateLogs({
                      operatorId: input.operatorId,
                      channelId: input.channelId,
                      postTs: input.postTs,
                      ignoredAmbientStreak: nextStreak
                    })
                  )
                } else {
                  yield* Effect.logInfo(
                    "Ambient post unacknowledged after 30m; incremented ignoredAmbientStreak"
                  ).pipe(
                    Effect.annotateLogs({
                      operatorId: input.operatorId,
                      channelId: input.channelId,
                      postTs: input.postTs,
                      ignoredAmbientStreak: nextStreak
                    })
                  )
                }
              })
            )
          }
        )

        const recordHumanEngagement = Effect.fn("SlackAmbientTriageService.recordHumanEngagement")(
          function*(input: {
            readonly operatorId: string
            readonly channelId: string
            readonly postTs?: string | undefined
          }) {
            const keysToCancel: Array<string> = []
            yield* Ref.update(pendingPostsRef, (map) => {
              const copy = new Map(map)
              if (input.postTs) {
                const target = postKeyOf(input.operatorId, input.channelId, input.postTs)
                if (copy.has(target)) {
                  copy.delete(target)
                  keysToCancel.push(target)
                }
              } else {
                for (const [k, pending] of copy.entries()) {
                  if (
                    pending.operatorId === input.operatorId &&
                    pending.channelId === input.channelId
                  ) {
                    copy.delete(k)
                    keysToCancel.push(k)
                  }
                }
              }
              return copy
            })

            for (const key of keysToCancel) {
              yield* FiberMap.remove(postCheckFibers, key)
            }

            yield* Ref.update(channelStatesRef, (map) => {
              const cKey = channelKeyOf(input.operatorId, input.channelId)
              const existing =
                map.get(cKey) ?? emptyChannelState(input.operatorId, input.channelId)
              const copy = new Map(map)
              copy.set(cKey, {
                ...existing,
                ignoredAmbientStreak: 0,
                backoffUntilMs: 0,
                calibrationFlagged: false
              })
              return copy
            })
          }
        )

        const recordHumanThreadActivity = Effect.fn(
          "SlackAmbientTriageService.recordHumanThreadActivity"
        )(function*(input: {
          readonly operatorId: string
          readonly channelId: string
          readonly threadTs: string
          readonly slackUserId: string
          readonly mentionedOperator: boolean
        }) {
          const nowMs = yield* Clock.currentTimeMillis
          const cutoffMs = nowMs - OPERATOR_TRIAGE_HUMAN_DEFERENCE_WINDOW_MS
          const tKey = threadKeyOf(input.operatorId, input.channelId, input.threadTs)
          yield* Ref.update(threadActivityRef, (map) => {
            const existing = (map.get(tKey) ?? []).filter((r) => r.timestampMs >= cutoffMs)
            const next: ReadonlyArray<HumanActivityRecord> = [
              ...existing,
              {
                slackUserId: input.slackUserId,
                timestampMs: nowMs,
                mentionedOperator: input.mentionedOperator
              }
            ]
            const copy = new Map(map)
            copy.set(tKey, next.slice(-24))
            return copy
          })
        })

        const computeHumanDeferenceStats = (
          input: SlackAmbientTriageInput,
          nowMs: number
        ): Effect.Effect<{
          readonly distinctHumansRecent: number
          readonly latestHumanAgeSec: number
          readonly mentionedOperator: boolean
        }> =>
          Effect.gen(function*() {
            const cutoffMs = nowMs - OPERATOR_TRIAGE_HUMAN_DEFERENCE_WINDOW_MS
            const tKey = threadKeyOf(input.operatorId, input.channelId, input.threadTs)
            const stored = (yield* Ref.get(threadActivityRef)).get(tKey) ?? []

            const combined: Array<HumanActivityRecord> = [
              ...stored.filter((r) => r.timestampMs >= cutoffMs && r.timestampMs <= nowMs)
            ]
            for (const msg of input.recentMessages ?? []) {
              if (msg.timestampMs >= cutoffMs && msg.timestampMs <= nowMs) {
                combined.push({
                  slackUserId: msg.authorSlackUserId,
                  timestampMs: msg.timestampMs,
                  mentionedOperator: Boolean(msg.mentionedOperator)
                })
              }
            }
            if (!input.isOwnBot && input.senderSlackUserId.trim().length > 0) {
              combined.push({
                slackUserId: input.senderSlackUserId,
                timestampMs: nowMs,
                mentionedOperator: input.isExplicitMention
              })
            }

            const distinctHumans = new Set<string>()
            let latestTsMs = -1
            let anyMentioned = input.isExplicitMention

            for (const rec of combined) {
              distinctHumans.add(rec.slackUserId)
              if (rec.timestampMs > latestTsMs) latestTsMs = rec.timestampMs
              if (rec.mentionedOperator) anyMentioned = true
            }

            const latestHumanAgeSec =
              latestTsMs >= 0 ? Math.max(0, Math.floor((nowMs - latestTsMs) / 1000)) : 999

            return {
              distinctHumansRecent: distinctHumans.size,
              latestHumanAgeSec,
              mentionedOperator: anyMentioned
            }
          })

        const triageEvent = Effect.fn("SlackAmbientTriageService.triageEvent")(function*(
          input: SlackAmbientTriageInput
        ) {
          const startedMs = yield* Clock.currentTimeMillis
          const seq = yield* Ref.updateAndGet(receiptSeqRef, (n) => n + 1)
          const receiptId = `trg_${startedMs}_${seq}`

          const { state, postsLastHour, postsLast24h } = yield* getNormalizedChannelState(
            input.operatorId,
            input.channelId,
            startedMs
          )

          const backoffEval = evaluateTriageBackoffState({
            ignoredAmbientStreak: state.ignoredAmbientStreak,
            backoffUntilMs: state.backoffUntilMs,
            nowMs: startedMs
          })

          const deferenceStats = yield* computeHumanDeferenceStats(input, startedMs)

          // Record human activity for future 90s deference checks when message is from a human
          if (!input.isOwnBot && input.senderSlackUserId.trim().length > 0) {
            yield* recordHumanThreadActivity({
              operatorId: input.operatorId,
              channelId: input.channelId,
              threadTs: input.threadTs,
              slackUserId: input.senderSlackUserId,
              mentionedOperator: input.isExplicitMention
            })
          }

          const activeBundle = input.calibrationBundle ?? (yield* Ref.get(calibrationBundleRef))
          const activeModelIdentity = activeBundle?.modelIdentity ?? GEMINI_DECISIONS_MODEL
          const activeQuestionDigest =
            activeBundle?.questionSetDigest ?? SLACK_TRIAGE_QUESTION_SET_DIGEST

          const resolvedSettings = resolveSlackTriageThresholds(
            input.decisionOverrides ?? activeBundle?.settings ?? null,
            {
              modelIdentity: activeModelIdentity,
              questionSetDigest: activeQuestionDigest
            }
          )

          const defaultSilenceBias = resolveDecisionThreshold("slack.triage.silence_bias")
          const cfgSilenceOverride =
            cfg.defaultInterjectThreshold !== defaultSilenceBias
              ? cfg.defaultInterjectThreshold
              : undefined
          const baseThreshold = clampInterjectThreshold(
            input.baseInterjectThreshold ??
              (resolvedSettings.usedArtifact
                ? resolvedSettings.silenceBias
                : cfgSilenceOverride ?? resolvedSettings.silenceBias)
          )
          const thresholdEval = computeEffectiveInterjectThreshold({
            baseThreshold,
            distinctHumansRecent: deferenceStats.distinctHumansRecent,
            latestHumanAgeSec: deferenceStats.latestHumanAgeSec,
            mentionedOperator: deferenceStats.mentionedOperator,
            ignoredAmbientStreak: state.ignoredAmbientStreak
          })

          // Stage 0: deterministic #authority hard gate (0 LLM tokens on denial)
          const stage0 = evaluateTriageStage0({
            isExplicitMention: input.isExplicitMention,
            ambientActive: input.ambientActive,
            isOwnBot: input.isOwnBot,
            isSuppressed: Boolean(input.isSuppressed),
            budgetOk: input.budgetOk,
            cooldownOk: input.cooldownOk ?? true,
            postsLastHour,
            postsLast24h
          })

          if (!stage0.admitted) {
            const receipt: TriageDecisionLogReceipt = {
              schemaVersion: "triage_decision_v1",
              receiptId,
              operatorId: input.operatorId,
              teamId: input.teamId,
              channelId: input.channelId,
              threadTs: input.threadTs,
              messageTs: input.messageTs,
              isExplicitMention: input.isExplicitMention,
              stage0Admitted: false,
              stage0DenialReason: stage0.denialReason,
              pMissionImpact: 0,
              pInterjectNow: 0,
              baseThreshold: thresholdEval.baseThreshold,
              effectiveThreshold: thresholdEval.effectiveThreshold,
              humanDeferenceApplied: thresholdEval.humanDeferenceApplied,
              ignoredAmbientStreak: state.ignoredAmbientStreak,
              backoffState: backoffEval.state,
              calibrationFlagged: backoffEval.calibrationFlagged,
              recommendedMode: "SILENT_ABSORB",
              finalMode: "SILENT_ABSORB",
              matchedGoalOrPromiseId: null,
              decisionSource: "stage0_denied",
              latencyMs: 0,
              createdMs: startedMs
            }
            yield* appendAuditReceipt(receipt)
            return {
              finalMode: "SILENT_ABSORB" as const,
              stage0Admitted: false,
              stage0DenialReason: stage0.denialReason,
              effectiveThreshold: thresholdEval.effectiveThreshold,
              humanDeferenceApplied: thresholdEval.humanDeferenceApplied,
              ignoredAmbientStreak: state.ignoredAmbientStreak,
              backoffState: backoffEval.state,
              calibrationFlagged: backoffEval.calibrationFlagged,
              downgradedByBackoff: false,
              downgradedByRateCap:
                stage0.denialReason === "hourly_cap_reached" ||
                stage0.denialReason === "daily_cap_reached",
              matchedGoalOrPromiseId: null,
              receipt
            }
          }

          // Explicit @mention bypasses ambient Stage-1 gate and ambient rate caps
          if (stage0.explicitBypass) {
            const receipt: TriageDecisionLogReceipt = {
              schemaVersion: "triage_decision_v1",
              receiptId,
              operatorId: input.operatorId,
              teamId: input.teamId,
              channelId: input.channelId,
              threadTs: input.threadTs,
              messageTs: input.messageTs,
              isExplicitMention: true,
              stage0Admitted: true,
              stage0DenialReason: null,
              pMissionImpact: 1,
              pInterjectNow: 1,
              baseThreshold: thresholdEval.baseThreshold,
              effectiveThreshold: thresholdEval.effectiveThreshold,
              humanDeferenceApplied: false,
              ignoredAmbientStreak: state.ignoredAmbientStreak,
              backoffState: backoffEval.state,
              calibrationFlagged: backoffEval.calibrationFlagged,
              recommendedMode: "PROPOSE_IN_THREAD",
              finalMode: "PROPOSE_IN_THREAD",
              matchedGoalOrPromiseId: null,
              decisionSource: "explicit_mention",
              latencyMs: 0,
              createdMs: startedMs
            }
            yield* appendAuditReceipt(receipt)
            return {
              finalMode: "PROPOSE_IN_THREAD" as const,
              stage0Admitted: true,
              stage0DenialReason: null,
              effectiveThreshold: thresholdEval.effectiveThreshold,
              humanDeferenceApplied: false,
              ignoredAmbientStreak: state.ignoredAmbientStreak,
              backoffState: backoffEval.state,
              calibrationFlagged: backoffEval.calibrationFlagged,
              downgradedByBackoff: false,
              downgradedByRateCap: false,
              matchedGoalOrPromiseId: null,
              receipt
            }
          }

          // Stage 1: 0-token decision gate (degrades fail-closed to SILENT_ABSORB on error/timeout)
          const stage1Score = yield* decisionGate
            .scoreEvent({
              operatorId: input.operatorId,
              roleTitle: input.roleTitle,
              mission: input.mission,
              activeGoals: input.activeGoals ?? [],
              openPromises: input.openPromises ?? [],
              channelId: input.channelId,
              threadTs: input.threadTs,
              senderLabel: input.senderLabel,
              senderRoleNote: input.senderRoleNote,
              incomingText: input.text,
              recentMessages: input.recentMessages ?? []
            })
            .pipe(
              Effect.catchTag("AmbientTriageError", (err) =>
                Effect.logWarning(
                  `Ambient Stage-1 decision gate failed (${err.code}); degrading fail-closed to SILENT_ABSORB: ${err.message}`
                ).pipe(
                  Effect.annotateLogs({
                    operatorId: input.operatorId,
                    channelId: input.channelId,
                    errorCode: err.code
                  }),
                  Effect.as<AmbientDecisionGateOutput>({
                    pMissionImpact: 0,
                    pInterjectNow: 0,
                    recommendedMode: "SILENT_ABSORB",
                    internalActionUseful: false,
                    matchedGoalOrPromiseId: null,
                    source: "fallback_silence",
                    inputTokens: 0,
                    latencyMs: 0
                  })
                )
              )
            )

          // Apply pinned BinnedCalibrationMapV1 fail-closed on (modelIdentity, questionSetDigest)
          let effectiveImpactProb = stage1Score.pMissionImpact
          let effectiveInterjectProb = stage1Score.pInterjectNow
          let calibrationDriftRefused = false

          if (activeBundle?.impactCalibrationMap) {
            const calImpact = applyCalibrationMap(activeBundle.impactCalibrationMap, {
              modelIdentity: activeModelIdentity,
              questionSetDigest: activeQuestionDigest,
              rawProbability: stage1Score.pMissionImpact
            })
            if (calImpact.ok) {
              effectiveImpactProb = calImpact.calibratedProbability
            } else {
              calibrationDriftRefused = true
            }
          }

          if (activeBundle?.interjectCalibrationMap) {
            const calInterject = applyCalibrationMap(activeBundle.interjectCalibrationMap, {
              modelIdentity: activeModelIdentity,
              questionSetDigest: activeQuestionDigest,
              rawProbability: stage1Score.pInterjectNow
            })
            if (calInterject.ok) {
              effectiveInterjectProb = calInterject.calibratedProbability
            } else {
              calibrationDriftRefused = true
            }
          }

          if (calibrationDriftRefused) {
            yield* Effect.logWarning(
              "Refusing drifted Slack ambient calibration map (modelIdentity or questionSetDigest mismatch); failing closed to silence-biased routing"
            ).pipe(
              Effect.annotateLogs({
                operatorId: input.operatorId,
                channelId: input.channelId,
                modelIdentity: activeModelIdentity
              })
            )
            // Fail closed on pinned calibration drift: prevent unverified ambient interjections
            effectiveInterjectProb = 0
          }

          // Stage 2: #authority routing (using resolved & clamped impact_min / silence_bias / urgent_override)
          const stage2 = evaluateTriageStage2Route({
            pMissionImpact: effectiveImpactProb,
            pInterjectNow: effectiveInterjectProb,
            effectiveThreshold: thresholdEval.effectiveThreshold,
            impactMinThreshold: resolvedSettings.impactMin,
            urgentOverrideThreshold: resolvedSettings.urgentOverride,
            recommendedMode: stage1Score.recommendedMode,
            internalActionUseful: stage1Score.internalActionUseful,
            backoffInternalOnly: backoffEval.internalOnly,
            postsLastHour,
            postsLast24h,
            isExplicitMention: false
          })

          const finishedMs = yield* Clock.currentTimeMillis
          const receipt: TriageDecisionLogReceipt = {
            schemaVersion: "triage_decision_v1",
            receiptId,
            operatorId: input.operatorId,
            teamId: input.teamId,
            channelId: input.channelId,
            threadTs: input.threadTs,
            messageTs: input.messageTs,
            isExplicitMention: false,
            stage0Admitted: true,
            stage0DenialReason: null,
            pMissionImpact: stage1Score.pMissionImpact,
            pInterjectNow: stage1Score.pInterjectNow,
            baseThreshold: thresholdEval.baseThreshold,
            effectiveThreshold: thresholdEval.effectiveThreshold,
            humanDeferenceApplied: thresholdEval.humanDeferenceApplied,
            ignoredAmbientStreak: state.ignoredAmbientStreak,
            backoffState: backoffEval.state,
            calibrationFlagged: backoffEval.calibrationFlagged,
            recommendedMode: stage1Score.recommendedMode,
            finalMode: stage2.finalMode,
            matchedGoalOrPromiseId: stage1Score.matchedGoalOrPromiseId,
            decisionSource: stage1Score.source,
            latencyMs: Math.max(stage1Score.latencyMs, finishedMs - startedMs),
            createdMs: finishedMs
          }

          yield* appendAuditReceipt(receipt)

          const isPublicAmbientRoute =
            stage2.finalMode === "PROPOSE_IN_THREAD" ||
            stage2.finalMode === "ESCALATE_INTERACTION"

          if (isPublicAmbientRoute && input.recordPostIfRoutedPublic !== false) {
            yield* recordAmbientPost({
              operatorId: input.operatorId,
              channelId: input.channelId,
              postTs: input.messageTs
            })
          }

          return {
            finalMode: stage2.finalMode,
            stage0Admitted: true,
            stage0DenialReason: null,
            effectiveThreshold: thresholdEval.effectiveThreshold,
            humanDeferenceApplied: thresholdEval.humanDeferenceApplied,
            ignoredAmbientStreak: state.ignoredAmbientStreak,
            backoffState: backoffEval.state,
            calibrationFlagged: backoffEval.calibrationFlagged,
            downgradedByBackoff: stage2.downgradedByBackoff,
            downgradedByRateCap: stage2.downgradedByRateCap,
            matchedGoalOrPromiseId: stage1Score.matchedGoalOrPromiseId,
            receipt
          }
        })

        const getChannelState = Effect.fn("SlackAmbientTriageService.getChannelState")(function*(
          operatorId: string,
          channelId: string
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          const { state } = yield* getNormalizedChannelState(operatorId, channelId, nowMs)
          return state
        })

        const listAuditLogs = Effect.fn("SlackAmbientTriageService.listAuditLogs")(function*(opts?: {
          readonly operatorId?: string | undefined
          readonly channelId?: string | undefined
          readonly limit?: number | undefined
        }) {
          const all = yield* Ref.get(auditLogsRef)
          const filtered = all.filter((entry) => {
            if (opts?.operatorId && entry.operatorId !== opts.operatorId) return false
            if (opts?.channelId && entry.channelId !== opts.channelId) return false
            return true
          })
          const limit = Math.max(1, Math.floor(opts?.limit ?? 100))
          return filtered.length > limit ? filtered.slice(filtered.length - limit) : filtered
        })

        const setCalibrationBundle = Effect.fn("SlackAmbientTriageService.setCalibrationBundle")(
          function*(bundle: SlackTriageCalibrationBundle | null) {
            yield* Ref.set(calibrationBundleRef, bundle)
          }
        )

        return {
          triageEvent,
          recordHumanThreadActivity,
          recordAmbientPost,
          recordHumanEngagement,
          getChannelState,
          listAuditLogs,
          setCalibrationBundle
        }
      })
    )

  static readonly GeminiLive: Layer.Layer<SlackAmbientTriageService, never, ApiHttpClient> =
    SlackAmbientTriageService.Live.pipe(Layer.provide(AmbientDecisionGate.GeminiLive))
}

