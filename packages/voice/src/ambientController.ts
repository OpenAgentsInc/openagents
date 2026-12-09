import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  FiberMap,
  Layer,
  Option,
  Ref,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef
} from "effect"
import {
  CALIBRATION_MIN_SAMPLES_FLOOR,
  applyCalibrationMap,
  fitBinnedCalibrationMap,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  computeQuestionSetDigest,
  evaluateBoolThreshold,
  resolveDecisionThreshold,
  type DecisionBlock,
  type DecisionQuestionSpec
} from "@openagentsinc/shared/decision-settings.ts"
import {
  fitReAnchor,
  type DecisionSettingsArtifactV1,
  type ReAnchorExample,
  type ReAnchorMetric
} from "@openagentsinc/shared/reanchor.ts"
import {
  AMBIENT_COMPACT_SUMMARY_MAX_TOKENS,
  AMBIENT_DUPLEX_IDLE_TIMEOUT_MS,
  AMBIENT_RING_BUFFER_MAX_TTL_MS,
  AmbientVoiceError,
  INITIAL_AMBIENT_VOICE_SNAPSHOT,
  type AmbientToolReceipt,
  type AmbientTranscriptWindowChunk,
  type AmbientVoiceSnapshot,
  type AmbientVoiceTriggerReason,
  type VoiceActionRecord,
  type VoiceActionStatus
} from "./contracts.ts"

const DEFAULT_WAKE_WORDS: ReadonlyArray<string> = [
  "hey nova",
  "hey sarah",
  "hey openagents",
  "openagents"
]
const DEFAULT_MAX_RING_BUFFER_CHUNKS = 500
const DEFAULT_DUPLEX_CONNECT_TIMEOUT_MS = 5_000
const DEFAULT_VERBAL_ACK_TEXT = "On it — checking that now."

const FIBER_KEY_DUPLEX_IDLE = "duplex-idle-timeout"
const FIBER_KEY_RING_TTL = "ring-buffer-ttl"

export interface LocalAsrHandle {
  readonly id: string
  readonly release: Effect.Effect<void>
}

export interface LocalAsrBridge {
  readonly acquire: Effect.Effect<LocalAsrHandle, AmbientVoiceError>
}

export interface DuplexConnectInput {
  readonly seededContextSummary: string
  readonly estimatedSummaryTokens: number
  readonly triggerReason: AmbientVoiceTriggerReason
  readonly triggerText: string
  readonly recentChunks: ReadonlyArray<AmbientTranscriptWindowChunk>
}

export interface DuplexSessionHandle {
  readonly sessionId: string
  readonly speakAck: (text: string) => Effect.Effect<void, AmbientVoiceError>
  readonly deliverToolReceipt: (
    receipt: AmbientToolReceipt
  ) => Effect.Effect<void, AmbientVoiceError>
  readonly sendAudioBytes: (byteLength: number) => Effect.Effect<void, AmbientVoiceError>
  readonly close: Effect.Effect<void>
}

export interface DuplexTransportBridge {
  readonly connect: (
    input: DuplexConnectInput
  ) => Effect.Effect<DuplexSessionHandle, AmbientVoiceError>
}

export interface ToolHandoffRequest {
  readonly actionId: string
  readonly toolName: string
  readonly title: string
  readonly args: Readonly<Record<string, unknown>>
  readonly operatorId?: string | undefined
  readonly contextSummary: string
}

export interface ToolHandoffResult {
  readonly summary: string
  readonly status?: Exclude<VoiceActionStatus, "running"> | undefined
  readonly targetView?: string | null | undefined
  readonly targetProjectId?: string | null | undefined
  readonly targetConversationId?: string | null | undefined
}

export interface ToolHandoffExecutor {
  readonly execute: (
    request: ToolHandoffRequest
  ) => Effect.Effect<ToolHandoffResult, AmbientVoiceError>
}

export interface VerbalAckEvent {
  readonly text: string
  readonly triggerReason: AmbientVoiceTriggerReason
  readonly latencyMs: number
}

export const AMBIENT_VOICE_WAKE_SETTING_NAME = "voice.ambient.wake" as const

export const AMBIENT_VOICE_WAKE_QUESTION: DecisionQuestionSpec = {
  id: AMBIENT_VOICE_WAKE_SETTING_NAME,
  kind: "bool",
  instructions:
    "Return true if the ambient room transcript window contains an actionable user request that should wake Tier-2 duplex voice."
}

export const AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST: string = computeQuestionSetDigest([
  AMBIENT_VOICE_WAKE_QUESTION
])

export interface AmbientVoiceWakeCalibrationSpec {
  readonly map: BinnedCalibrationMapV1
  readonly modelIdentity: string
  readonly questionSetDigest?: string | undefined
  readonly minSamples?: number | undefined
}

export type AmbientVoiceWakeFeedbackOutcome =
  | "engaged_voice_turn"
  | "user_muted"
  | "user_dismissed"
  | "silent_ignored"

export interface AmbientVoiceWakeFeedbackEvent {
  readonly id: string
  readonly groupId: string
  readonly taskId?: string | undefined
  readonly rawActionableScore: number
  readonly outcome: AmbientVoiceWakeFeedbackOutcome
  readonly timestampMs?: number | undefined
}

export interface CalibrateAmbientVoiceWakeOptions {
  readonly modelIdentity?: string | undefined
  readonly datasetRev?: string | undefined
  readonly initialThreshold?: number | undefined
  readonly metric?: ReAnchorMetric | undefined
  readonly falseWakeFpCost?: number | undefined
  readonly missedWakeFnCost?: number | undefined
  readonly folds?: number | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
  readonly calibrationBins?: number | undefined
}

export interface CalibrateAmbientVoiceWakeResult {
  readonly settingName: typeof AMBIENT_VOICE_WAKE_SETTING_NAME
  readonly initialThreshold: number
  readonly fittedThreshold: number
  readonly decisionOverrides: Readonly<Record<string, DecisionBlock>>
  readonly artifact: DecisionSettingsArtifactV1
  readonly calibrationMap: BinnedCalibrationMapV1 | null
  readonly engagedCount: number
  readonly dismissedOrMutedCount: number
}

export interface AmbientVoiceControllerOptions {
  readonly operatorName?: string | undefined
  readonly wakeWords?: ReadonlyArray<string> | undefined
  readonly actionableScoreThreshold?: number | undefined
  readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly wakeCalibration?: AmbientVoiceWakeCalibrationSpec | undefined
  readonly duplexIdleTimeoutMs?: number | undefined
  readonly duplexConnectTimeoutMs?: number | undefined
  readonly maxRingBufferTtlMs?: number | undefined
  readonly maxRingBufferChunks?: number | undefined
  readonly maxCompactSummaryTokens?: number | undefined
  readonly defaultVerbalAckText?: string | undefined
  readonly localAsr?: LocalAsrBridge | undefined
  readonly duplexTransport?: DuplexTransportBridge | undefined
  readonly toolExecutor?: ToolHandoffExecutor | undefined
  readonly onVerbalAck?: ((event: VerbalAckEvent) => Effect.Effect<void>) | undefined
}

export interface EnableAmbientModeInput {
  readonly roomConsentGranted: boolean
}

export interface EscalateToDuplexInput {
  readonly reason?: AmbientVoiceTriggerReason | undefined
  readonly triggerText?: string | undefined
  readonly ackText?: string | undefined
}

export interface IngestChunkResult {
  readonly accepted: boolean
  readonly evictedCount: number
  readonly triggered: boolean
  readonly triggerReason: AmbientVoiceTriggerReason | null
  readonly ringBufferChunkCount: number
}

export interface DispatchToolHandoffInput {
  readonly actionId?: string | undefined
  readonly toolName: string
  readonly title: string
  readonly args?: Readonly<Record<string, unknown>> | undefined
  readonly operatorId?: string | undefined
}

export interface AmbientTriggerEvaluation {
  readonly triggered: boolean
  readonly reason: AmbientVoiceTriggerReason | null
  readonly matchedPhrase: string | null
}

export interface AmbientTriggerDetailedEvaluation extends AmbientTriggerEvaluation {
  readonly resolvedThreshold: number
  readonly rawActionableScore: number
  readonly calibratedActionableScore: number | null
  readonly calibrationApplied: boolean
  readonly calibrationRefusalReason: CalibrationRefusalReason | null
}

/**
 * Pure conservative token estimator (`~4 chars / token` + word floor) for bounding
 * Tier-2 compact ring-buffer summaries strictly under `<= 2,000` tokens.
 */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 0
  const byChars = Math.ceil(trimmed.length / 4)
  const words = trimmed.split(/\s+/).length
  const byWords = Math.ceil(words * 1.3)
  return Math.max(byChars, byWords)
}

/**
 * Pure compact context-summary builder for seeding Tier-2 `gemini-4-live` duplex sessions.
 * Keeps the most recent chunks first within `maxTokens` (default `<= 2,000` tokens) in
 * chronological order.
 */
export function buildCompactContextSummary(
  chunks: ReadonlyArray<AmbientTranscriptWindowChunk>,
  maxTokens: number = AMBIENT_COMPACT_SUMMARY_MAX_TOKENS
): { readonly summary: string; readonly estimatedTokens: number; readonly includedChunks: number } {
  const tokenCap = Math.max(1, Math.min(maxTokens, AMBIENT_COMPACT_SUMMARY_MAX_TOKENS))
  if (chunks.length === 0) {
    return { summary: "", estimatedTokens: 0, includedChunks: 0 }
  }

  const selectedReversed: Array<string> = []
  let prevLine = ""

  for (let i = chunks.length - 1; i >= 0; i--) {
    const chunk = chunks[i]
    if (!chunk) continue
    const cleanText = chunk.text.trim().replace(/\s+/g, " ")
    if (cleanText.length === 0) continue
    const line = `[${chunk.speakerClusterTag}] ${cleanText}`
    if (line === prevLine) continue
    prevLine = line

    const candidateLines = [...selectedReversed, line].reverse()
    const candidate = candidateLines.join("\n")
    if (estimateTokenCount(candidate) <= tokenCap) {
      selectedReversed.push(line)
      continue
    }

    if (selectedReversed.length === 0) {
      // Even a single very long chunk must fit within the strict token cap.
      const maxChars = Math.max(16, tokenCap * 3)
      const truncated = line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line
      const bounded = trimToTokenCap(truncated, tokenCap)
      return {
        summary: bounded,
        estimatedTokens: estimateTokenCount(bounded),
        includedChunks: 1
      }
    }
    break
  }

  const summary = selectedReversed.reverse().join("\n")
  return {
    summary,
    estimatedTokens: estimateTokenCount(summary),
    includedChunks: selectedReversed.length
  }
}

function trimToTokenCap(text: string, tokenCap: number): string {
  let current = text
  while (current.length > 0 && estimateTokenCount(current) > tokenCap) {
    const nextLen = Math.max(0, Math.floor(current.length * 0.8) - 1)
    current = nextLen > 1 ? `${current.slice(0, nextLen)}…` : ""
  }
  return current
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Detailed wake-word / explicit operator address / calibrated `voice.ambient.wake` gate
 * (`resolveDecisionThreshold("voice.ambient.wake", overrides)` + fail-closed `applyCalibrationMap`),
 * returning calibration diagnostics alongside the trigger decision.
 */
export function evaluateAmbientTriggerDetailed(
  chunk: AmbientTranscriptWindowChunk,
  options?: {
    readonly operatorName?: string | undefined
    readonly wakeWords?: ReadonlyArray<string> | undefined
    readonly actionableScoreThreshold?: number | undefined
    readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
    readonly calibration?: AmbientVoiceWakeCalibrationSpec | undefined
  }
): AmbientTriggerDetailedEvaluation {
  const normalized = chunk.text.trim().toLowerCase()
  const wakeWords = options?.wakeWords ?? DEFAULT_WAKE_WORDS

  const mergedOverrides: Record<string, number | DecisionBlock> = {
    ...(options?.actionableScoreThreshold !== undefined
      ? { [AMBIENT_VOICE_WAKE_SETTING_NAME]: options.actionableScoreThreshold }
      : {}),
    ...(options?.decisionOverrides ?? {})
  }
  const threshold = resolveDecisionThreshold(
    AMBIENT_VOICE_WAKE_SETTING_NAME,
    Object.keys(mergedOverrides).length > 0 ? mergedOverrides : undefined
  )

  for (const phrase of wakeWords) {
    const cleanPhrase = phrase.trim().toLowerCase()
    if (cleanPhrase.length === 0) continue
    const re = new RegExp(`(?:^|\\b)${escapeRegExp(cleanPhrase)}(?:\\b|$)`, "i")
    if (re.test(normalized)) {
      return {
        triggered: true,
        reason: "wake_word",
        matchedPhrase: phrase,
        resolvedThreshold: threshold,
        rawActionableScore: chunk.actionableScore,
        calibratedActionableScore: null,
        calibrationApplied: false,
        calibrationRefusalReason: null
      }
    }
  }

  const opName = options?.operatorName?.trim().toLowerCase()
  if (opName && opName.length > 0) {
    const escapedOp = escapeRegExp(opName)
    const explicitAddressRe = new RegExp(
      `(?:^|\\b)(?:(?:hey|ok|okay|yo|hi|@)\\s*${escapedOp}\\b|${escapedOp}\\s*[,:?]|${escapedOp}\\s+(?:can|could|please|check|look|pull|find|run|help)\\b)`,
      "i"
    )
    if (explicitAddressRe.test(normalized)) {
      return {
        triggered: true,
        reason: "explicit_address",
        matchedPhrase: opName,
        resolvedThreshold: threshold,
        rawActionableScore: chunk.actionableScore,
        calibratedActionableScore: null,
        calibrationApplied: false,
        calibrationRefusalReason: null
      }
    }
  }

  if (
    !Number.isFinite(chunk.actionableScore) ||
    chunk.actionableScore < 0 ||
    chunk.actionableScore > 1
  ) {
    return {
      triggered: false,
      reason: null,
      matchedPhrase: null,
      resolvedThreshold: threshold,
      rawActionableScore: chunk.actionableScore,
      calibratedActionableScore: null,
      calibrationApplied: false,
      calibrationRefusalReason: "invalid_probability"
    }
  }

  let effectiveScore = chunk.actionableScore
  let calibrationApplied = false
  if (options?.calibration) {
    const cal = applyCalibrationMap(options.calibration.map, {
      modelIdentity: options.calibration.modelIdentity,
      questionSetDigest:
        options.calibration.questionSetDigest ?? AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
      rawProbability: chunk.actionableScore,
      ...(options.calibration.minSamples !== undefined
        ? { minSamples: options.calibration.minSamples }
        : {})
    })
    if (!cal.ok) {
      // Fail closed on identity drift, digest drift, insufficient samples, or invalid bins.
      return {
        triggered: false,
        reason: null,
        matchedPhrase: null,
        resolvedThreshold: threshold,
        rawActionableScore: chunk.actionableScore,
        calibratedActionableScore: null,
        calibrationApplied: false,
        calibrationRefusalReason: cal.reason
      }
    }
    effectiveScore = cal.calibratedProbability
    calibrationApplied = true
  }

  if (evaluateBoolThreshold(effectiveScore, threshold)) {
    return {
      triggered: true,
      reason: "high_confidence_score",
      matchedPhrase: null,
      resolvedThreshold: threshold,
      rawActionableScore: chunk.actionableScore,
      calibratedActionableScore: calibrationApplied ? effectiveScore : null,
      calibrationApplied,
      calibrationRefusalReason: null
    }
  }

  return {
    triggered: false,
    reason: null,
    matchedPhrase: null,
    resolvedThreshold: threshold,
    rawActionableScore: chunk.actionableScore,
    calibratedActionableScore: calibrationApplied ? effectiveScore : null,
    calibrationApplied,
    calibrationRefusalReason: null
  }
}

/**
 * Pure wake-word / explicit operator address / calibrated `voice.ambient.wake` classifier.
 * Routes the actionable-score wake decision through `resolveDecisionThreshold("voice.ambient.wake", overrides)`
 * + fail-closed `applyCalibrationMap`.
 */
export function evaluateAmbientTrigger(
  chunk: AmbientTranscriptWindowChunk,
  options?: {
    readonly operatorName?: string | undefined
    readonly wakeWords?: ReadonlyArray<string> | undefined
    readonly actionableScoreThreshold?: number | undefined
    readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
    readonly calibration?: AmbientVoiceWakeCalibrationSpec | undefined
  }
): AmbientTriggerEvaluation {
  const detail = evaluateAmbientTriggerDetailed(chunk, options)
  return {
    triggered: detail.triggered,
    reason: detail.reason,
    matchedPhrase: detail.matchedPhrase
  }
}

/**
 * Offline ReAnchor 5-fold group-CV fitter for the `voice.ambient.wake` gate (#14608 D4).
 *
 * Fits the wake threshold on historical room feedback comparing `engaged_voice_turn`
 * (true positive) against `user_muted` / `user_dismissed` / `silent_ignored` (false positive),
 * and also emits a pinned `BinnedCalibrationMapV1` whenever `events.length >= 20`.
 */
export function calibrateAmbientVoiceWakeFromFeedback(
  events: ReadonlyArray<AmbientVoiceWakeFeedbackEvent>,
  options?: CalibrateAmbientVoiceWakeOptions
): CalibrateAmbientVoiceWakeResult {
  const modelIdentity = options?.modelIdentity ?? "local:ambient-voice-wake-v1"
  const datasetRev = options?.datasetRev ?? `ambient-voice-feedback-${events.length}`
  const initialThreshold =
    options?.initialThreshold ?? resolveDecisionThreshold(AMBIENT_VOICE_WAKE_SETTING_NAME)
  const metric: ReAnchorMetric = options?.metric ?? {
    metric: "expected_loss",
    fpCost: options?.falseWakeFpCost ?? 3.0,
    fnCost: options?.missedWakeFnCost ?? 1.0,
    positive: "true"
  }

  let engagedCount = 0
  let dismissedOrMutedCount = 0
  const examples: Array<ReAnchorExample<undefined>> = []
  const traces: Array<DecisionTraceRecordV1> = []

  for (const event of events) {
    const prob = Math.max(0, Math.min(1, Number.isFinite(event.rawActionableScore) ? event.rawActionableScore : 0))
    const positive = event.outcome === "engaged_voice_turn"
    if (positive) engagedCount += 1
    else dismissedOrMutedCount += 1

    const label = positive ? "true" : "false"
    examples.push({
      id: event.id,
      group: event.groupId,
      task: event.taskId ?? event.groupId,
      answers: {
        [AMBIENT_VOICE_WAKE_SETTING_NAME]: {
          kind: "bool",
          probability: prob
        }
      },
      label
    })
    traces.push({
      id: event.id,
      settingName: AMBIENT_VOICE_WAKE_SETTING_NAME,
      rawProbs: { true: prob, false: Math.max(0, Math.min(1, 1 - prob)) },
      threshold: initialThreshold,
      modelIdentity,
      questionSetDigest: AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
      outcome: label,
      groupId: event.groupId,
      taskId: event.taskId ?? event.groupId,
      ...(event.timestampMs !== undefined ? { timestampMs: event.timestampMs } : {})
    })
  }

  const fit = fitReAnchor({
    specs: [{ name: AMBIENT_VOICE_WAKE_SETTING_NAME, spec: { kind: "threshold" } }],
    start: { [AMBIENT_VOICE_WAKE_SETTING_NAME]: { threshold: initialThreshold } },
    examples,
    metric,
    modelIdentity,
    questionSetDigest: AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
    datasetRev,
    ...(options?.folds !== undefined ? { folds: options.folds } : {}),
    ...(options?.bootstrapResamples !== undefined
      ? { bootstrapResamples: options.bootstrapResamples }
      : { bootstrapResamples: 200 }),
    ...(options?.bootstrapSeed !== undefined ? { bootstrapSeed: options.bootstrapSeed } : {})
  })

  const fittedThreshold =
    fit.after[AMBIENT_VOICE_WAKE_SETTING_NAME]?.threshold ?? initialThreshold

  const calibrationMap =
    traces.length >= CALIBRATION_MIN_SAMPLES_FLOOR
      ? fitBinnedCalibrationMap({
          traces,
          modelIdentity,
          questionSetDigest: AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
          ...(options?.calibrationBins !== undefined ? { numBins: options.calibrationBins } : {})
        })
      : null

  return {
    settingName: AMBIENT_VOICE_WAKE_SETTING_NAME,
    initialThreshold,
    fittedThreshold,
    decisionOverrides: {
      [AMBIENT_VOICE_WAKE_SETTING_NAME]: { threshold: fittedThreshold }
    },
    artifact: fit.artifact,
    calibrationMap,
    engagedCount,
    dismissedOrMutedCount
  }
}

export const makeDefaultLocalAsrBridge = (): LocalAsrBridge => ({
  acquire: Effect.succeed({
    id: "local-asr-in-memory",
    release: Effect.void
  })
})

export const makeNoopDuplexTransportBridge = (): DuplexTransportBridge => ({
  connect: () =>
    Effect.succeed({
      sessionId: "duplex-noop",
      speakAck: () => Effect.void,
      deliverToolReceipt: () => Effect.void,
      sendAudioBytes: () => Effect.void,
      close: Effect.void
    })
})

export const makeNoopToolHandoffExecutor = (): ToolHandoffExecutor => ({
  execute: (request) =>
    Effect.succeed({
      summary: `Completed ${request.title}.`,
      status: "done"
    })
})

interface ActiveDuplexState {
  readonly scope: Scope.Closeable
  readonly session: DuplexSessionHandle
  readonly generation: number
}

interface ActiveLocalAsrState {
  readonly scope: Scope.Closeable
  readonly handle: LocalAsrHandle
}

interface InternalControllerState {
  readonly sessionGeneration: number
  readonly duplexGeneration: number
  readonly localAsr: Option.Option<ActiveLocalAsrState>
  readonly duplex: Option.Option<ActiveDuplexState>
  readonly ringBuffer: ReadonlyArray<AmbientTranscriptWindowChunk>
  readonly roomSpeaking: boolean
  readonly readyReceipts: ReadonlyArray<AmbientToolReceipt>
  readonly actionSeq: number
}

const INITIAL_INTERNAL_STATE: InternalControllerState = {
  sessionGeneration: 0,
  duplexGeneration: 0,
  localAsr: Option.none(),
  duplex: Option.none(),
  ringBuffer: [],
  roomSpeaking: false,
  readyReceipts: [],
  actionSeq: 0
}

export interface AmbientVoiceControllerApi {
  readonly snapshotRef: SubscriptionRef.SubscriptionRef<AmbientVoiceSnapshot>
  readonly snapshot: Effect.Effect<AmbientVoiceSnapshot>
  readonly changes: Stream.Stream<AmbientVoiceSnapshot>
  readonly getRingBuffer: Effect.Effect<ReadonlyArray<AmbientTranscriptWindowChunk>>
  readonly buildContextSummary: Effect.Effect<{
    readonly summary: string
    readonly estimatedTokens: number
    readonly includedChunks: number
  }>
  readonly enableAmbientMode: (
    input: EnableAmbientModeInput
  ) => Effect.Effect<AmbientVoiceSnapshot, AmbientVoiceError>
  readonly ingestLocalAsrChunk: (
    chunk: AmbientTranscriptWindowChunk
  ) => Effect.Effect<IngestChunkResult, AmbientVoiceError>
  readonly evictExpiredChunks: () => Effect.Effect<number>
  readonly escalateToDuplex: (
    input?: EscalateToDuplexInput
  ) => Effect.Effect<AmbientVoiceSnapshot, AmbientVoiceError>
  readonly recordDuplexActivity: () => Effect.Effect<void, AmbientVoiceError>
  readonly sendDuplexAudio: (
    byteLength: number
  ) => Effect.Effect<void, AmbientVoiceError>
  readonly dispatchToolHandoff: (
    input: DispatchToolHandoffInput
  ) => Effect.Effect<VoiceActionRecord, AmbientVoiceError>
  readonly setRoomSpeaking: (speaking: boolean) => Effect.Effect<void>
  readonly notifyNaturalPause: () => Effect.Effect<ReadonlyArray<AmbientToolReceipt>>
  readonly muteOrEnd: () => Effect.Effect<AmbientVoiceSnapshot>
}

export class AmbientVoiceControllerService extends Context.Service<
  AmbientVoiceControllerService,
  AmbientVoiceControllerApi
>()("@openagentsinc/voice/AmbientVoiceControllerService") {}

/**
 * Effect v4.2.0 two-tier `AmbientVoiceControllerService` layer (`DORMANT` ->
 * `AMBIENT_LOCAL_BUFFER` -> `DUPLEX_ACTIVE` <-> `ASYNC_TOOL_HANDOFF`).
 *
 * Guarantees:
 * - Hard room-consent gate before enabling Tier-1 local ASR.
 * - Zero cloud audio bytes transmitted during Tier-1 `AMBIENT_LOCAL_BUFFER`.
 * - In-memory rolling ring buffer with strict TTL <= 30m and instant purge on mute.
 * - `Effect.acquireRelease` + forked `Scope` cleanup for mic/ASR and `gemini-4-live` WebSocket.
 * - `FiberMap` + `Effect.sleep` for deterministic `20s` duplex idle teardown and TTL eviction.
 */
export const makeAmbientVoiceControllerLayer = (
  options?: AmbientVoiceControllerOptions
): Layer.Layer<AmbientVoiceControllerService> =>
  Layer.effect(
    AmbientVoiceControllerService,
    Effect.gen(function* () {
      const serviceScope = yield* Effect.scope
      const snapshotRef = yield* SubscriptionRef.make<AmbientVoiceSnapshot>(
        INITIAL_AMBIENT_VOICE_SNAPSHOT
      )
      const internalRef = yield* Ref.make<InternalControllerState>(INITIAL_INTERNAL_STATE)
      const fibers = yield* FiberMap.make<string, void, never>()
      const transitionLock = yield* Semaphore.make(1)

      const localAsrBridge = options?.localAsr ?? makeDefaultLocalAsrBridge()
      const duplexBridge = options?.duplexTransport ?? makeNoopDuplexTransportBridge()
      const toolExecutor = options?.toolExecutor ?? makeNoopToolHandoffExecutor()
      const duplexIdleTimeoutMs = Math.max(
        1,
        options?.duplexIdleTimeoutMs ?? AMBIENT_DUPLEX_IDLE_TIMEOUT_MS
      )
      const duplexConnectTimeoutMs = Math.max(
        1,
        options?.duplexConnectTimeoutMs ?? DEFAULT_DUPLEX_CONNECT_TIMEOUT_MS
      )
      const maxRingBufferTtlMs = Math.min(
        AMBIENT_RING_BUFFER_MAX_TTL_MS,
        Math.max(1, options?.maxRingBufferTtlMs ?? AMBIENT_RING_BUFFER_MAX_TTL_MS)
      )
      const maxRingBufferChunks = Math.max(
        1,
        options?.maxRingBufferChunks ?? DEFAULT_MAX_RING_BUFFER_CHUNKS
      )
      const maxCompactSummaryTokens = Math.min(
        AMBIENT_COMPACT_SUMMARY_MAX_TOKENS,
        Math.max(1, options?.maxCompactSummaryTokens ?? AMBIENT_COMPACT_SUMMARY_MAX_TOKENS)
      )
      const defaultVerbalAckText = options?.defaultVerbalAckText ?? DEFAULT_VERBAL_ACK_TEXT
      const triggerOptions = {
        operatorName: options?.operatorName,
        wakeWords: options?.wakeWords,
        actionableScoreThreshold: options?.actionableScoreThreshold,
        decisionOverrides: options?.decisionOverrides,
        calibration: options?.wakeCalibration
      }

      const closeActiveDuplexLocked = Effect.fn(
        "AmbientVoiceControllerService.closeActiveDuplexLocked"
      )(function* (interruptIdleFiber = true) {
        const internal = yield* Ref.get(internalRef)
        if (Option.isNone(internal.duplex)) {
          return false
        }
        const active = internal.duplex.value
        yield* Ref.update(internalRef, (prev) => ({
          ...prev,
          duplex: Option.none(),
          duplexGeneration: prev.duplexGeneration + 1
        }))
        if (interruptIdleFiber) {
          yield* FiberMap.remove(fibers, FIBER_KEY_DUPLEX_IDLE)
        }
        yield* Scope.close(active.scope, Exit.void)
        return true
      })

      const closeActiveLocalAsrLocked = Effect.fn(
        "AmbientVoiceControllerService.closeActiveLocalAsrLocked"
      )(function* () {
        const internal = yield* Ref.get(internalRef)
        if (Option.isNone(internal.localAsr)) {
          return false
        }
        const active = internal.localAsr.value
        yield* Ref.update(internalRef, (prev) => ({
          ...prev,
          localAsr: Option.none()
        }))
        yield* Scope.close(active.scope, Exit.void)
        return true
      })

      const scheduleNextTtlEvictionLocked: () => Effect.Effect<void> = Effect.fn(
        "AmbientVoiceControllerService.scheduleNextTtlEvictionLocked"
      )(function* () {
        const internal = yield* Ref.get(internalRef)
        if (internal.ringBuffer.length === 0) {
          yield* FiberMap.remove(fibers, FIBER_KEY_RING_TTL)
          return
        }
        const nowMs = yield* Clock.currentTimeMillis
        let earliestExpiresAtMs = internal.ringBuffer[0]!.expiresAtMs
        for (let i = 1; i < internal.ringBuffer.length; i++) {
          const item = internal.ringBuffer[i]
          if (item && item.expiresAtMs < earliestExpiresAtMs) {
            earliestExpiresAtMs = item.expiresAtMs
          }
        }
        const delayMs = Math.max(0, earliestExpiresAtMs - nowMs)
        yield* FiberMap.run(
          fibers,
          FIBER_KEY_RING_TTL,
          Effect.sleep(Duration.millis(delayMs)).pipe(
            Effect.andThen(evictExpiredChunks()),
            Effect.asVoid
          )
        )
      })

      const scheduleDuplexIdleTimeoutLocked = Effect.fn(
        "AmbientVoiceControllerService.scheduleDuplexIdleTimeoutLocked"
      )(function* (expectedDuplexGen: number) {
        yield* FiberMap.run(
          fibers,
          FIBER_KEY_DUPLEX_IDLE,
          Effect.sleep(Duration.millis(duplexIdleTimeoutMs)).pipe(
            Effect.andThen(
              transitionLock.withPermits(1)(
                Effect.gen(function* () {
                  const internal = yield* Ref.get(internalRef)
                  const snap = yield* SubscriptionRef.get(snapshotRef)
                  if (
                    snap.state !== "duplex_active" ||
                    Option.isNone(internal.duplex) ||
                    internal.duplex.value.generation !== expectedDuplexGen
                  ) {
                    return
                  }
                  yield* Effect.logInfo("Duplex silence timeout reached; closing Tier-2 socket")
                  yield* closeActiveDuplexLocked(false)
                  yield* SubscriptionRef.update(
                    snapshotRef,
                    (prev): AmbientVoiceSnapshot => ({
                      ...prev,
                      state: "ambient_local_buffer",
                      mode: "ambient_local_buffer",
                      activeDuplexSinceMs: null
                    })
                  )
                })
              )
            )
          )
        )
      })

      const evictExpiredChunksLocked = Effect.fn(
        "AmbientVoiceControllerService.evictExpiredChunksLocked"
      )(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        const internal = yield* Ref.get(internalRef)
        const kept = internal.ringBuffer.filter((c) => c.expiresAtMs > nowMs)
        const evictedCount = internal.ringBuffer.length - kept.length
        if (evictedCount > 0) {
          yield* Ref.update(internalRef, (prev) => ({
            ...prev,
            ringBuffer: kept
          }))
          yield* SubscriptionRef.update(snapshotRef, (prev) => ({
            ...prev,
            ringBufferChunkCount: kept.length
          }))
          yield* Effect.logDebug("Evicted expired ambient ring-buffer chunks").pipe(
            Effect.annotateLogs({ evictedCount, remainingCount: kept.length })
          )
        }
        yield* scheduleNextTtlEvictionLocked()
        return evictedCount
      })

      const evictExpiredChunks: () => Effect.Effect<number> = Effect.fn(
        "AmbientVoiceControllerService.evictExpiredChunks"
      )(function* () {
        return yield* transitionLock.withPermits(1)(evictExpiredChunksLocked())
      })

      const deliverReadyReceiptsLocked = Effect.fn(
        "AmbientVoiceControllerService.deliverReadyReceiptsLocked"
      )(function* () {
        const internal = yield* Ref.get(internalRef)
        if (internal.readyReceipts.length === 0) {
          return [] as ReadonlyArray<AmbientToolReceipt>
        }
        const receiptsToDeliver = internal.readyReceipts
        yield* Ref.update(internalRef, (prev) => ({
          ...prev,
          readyReceipts: []
        }))
        const nowMs = yield* Clock.currentTimeMillis
        const delivered: Array<AmbientToolReceipt> = []

        for (const receipt of receiptsToDeliver) {
          const stamped: AmbientToolReceipt = {
            ...receipt,
            deliveredAtMs: nowMs
          }
          if (Option.isSome(internal.duplex)) {
            yield* internal.duplex.value.session.deliverToolReceipt(stamped).pipe(
              Effect.catchTag("AmbientVoiceError", (err) =>
                Effect.logWarning("Failed to deliver voice tool receipt to duplex session").pipe(
                  Effect.annotateLogs({
                    actionId: stamped.actionId,
                    errorCode: err.code,
                    errorMessage: err.message
                  })
                )
              )
            )
          }
          delivered.push(stamped)
        }

        const snapAfterReceipts = yield* SubscriptionRef.updateAndGet(
          snapshotRef,
          (prev): AmbientVoiceSnapshot => {
            const hasRunningActions = prev.pendingToolActions.some((a) => a.status === "running")
            const nextState: AmbientVoiceSnapshot["state"] =
              prev.state === "async_tool_handoff" && !hasRunningActions
                ? Option.isSome(internal.duplex)
                  ? "duplex_active"
                  : "ambient_local_buffer"
                : prev.state
            const nextMode: AmbientVoiceSnapshot["mode"] =
              nextState === "duplex_active"
                ? "duplex_active"
                : nextState === "ambient_local_buffer"
                  ? "ambient_local_buffer"
                  : prev.mode
            return {
              ...prev,
              state: nextState,
              mode: nextMode,
              deliveredReceipts: [...prev.deliveredReceipts, ...delivered]
            }
          }
        )

        if (
          snapAfterReceipts.state === "duplex_active" &&
          Option.isSome(internal.duplex)
        ) {
          yield* scheduleDuplexIdleTimeoutLocked(internal.duplex.value.generation)
        }

        return delivered
      })

      const escalateToDuplexLocked = Effect.fn(
        "AmbientVoiceControllerService.escalateToDuplexLocked"
      )(function* (input?: EscalateToDuplexInput) {
        const snap = yield* SubscriptionRef.get(snapshotRef)
        if (snap.state === "dormant" || !snap.roomConsentGranted) {
          return yield* Effect.fail(
            new AmbientVoiceError({
              code: "invalid_transition",
              message:
                "Cannot escalate to Tier-2 duplex from dormant state without room consent."
            })
          )
        }

        yield* evictExpiredChunksLocked()
        const internal = yield* Ref.get(internalRef)

        if (
          (snap.state === "duplex_active" || snap.state === "async_tool_handoff") &&
          Option.isSome(internal.duplex)
        ) {
          if (snap.state === "duplex_active") {
            yield* scheduleDuplexIdleTimeoutLocked(internal.duplex.value.generation)
          }
          return snap
        }

        const triggerReason: AmbientVoiceTriggerReason = input?.reason ?? "manual_escalate"
        const triggerText = input?.triggerText ?? ""
        const ackText = input?.ackText ?? defaultVerbalAckText
        const startedAtMs = yield* Clock.currentTimeMillis
        const { summary, estimatedTokens } = buildCompactContextSummary(
          internal.ringBuffer,
          maxCompactSummaryTokens
        )

        const duplexScope = yield* Scope.fork(serviceScope)
        const sessionEither = yield* Effect.acquireRelease(
          duplexBridge
            .connect({
              seededContextSummary: summary,
              estimatedSummaryTokens: estimatedTokens,
              triggerReason,
              triggerText,
              recentChunks: internal.ringBuffer
            })
            .pipe(
              Effect.timeoutOption(Duration.millis(duplexConnectTimeoutMs)),
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    Effect.fail(
                      new AmbientVoiceError({
                        code: "duplex_connect_timeout",
                        message: `Tier-2 gemini-4-live duplex connection timed out after ${duplexConnectTimeoutMs}ms.`
                      })
                    ),
                  onSome: Effect.succeed
                })
              )
            ),
          (session) => session.close
        ).pipe(Scope.provide(duplexScope), Effect.result)

        if (sessionEither._tag === "Failure") {
          yield* Scope.close(duplexScope, Exit.void)
          return yield* Effect.fail(sessionEither.failure)
        }

        const session = sessionEither.success
        const nextGen = internal.duplexGeneration + 1
        yield* Ref.update(internalRef, (prev) => ({
          ...prev,
          duplexGeneration: nextGen,
          duplex: Option.some({
            scope: duplexScope,
            session,
            generation: nextGen
          })
        }))

        const connectedAtMs = yield* Clock.currentTimeMillis

        // Emit fast verbal ack hook (< 2s target).
        yield* session.speakAck(ackText).pipe(
          Effect.catchTag("AmbientVoiceError", (err) =>
            Effect.logWarning("Duplex verbal acknowledgement failed").pipe(
              Effect.annotateLogs({ errorCode: err.code, errorMessage: err.message })
            )
          )
        )
        const ackDoneAtMs = yield* Clock.currentTimeMillis
        const ackLatencyMs = Math.max(0, ackDoneAtMs - startedAtMs)

        if (options?.onVerbalAck) {
          yield* options.onVerbalAck({
            text: ackText,
            triggerReason,
            latencyMs: ackLatencyMs
          })
        }

        const nextSnap = yield* SubscriptionRef.updateAndGet(
          snapshotRef,
          (prev): AmbientVoiceSnapshot => ({
            ...prev,
            state: "duplex_active",
            mode: "duplex_active",
            activeDuplexSinceMs: connectedAtMs,
            lastVerbalAckText: ackText,
            lastVerbalAckLatencyMs: ackLatencyMs,
            lastTriggerReason: triggerReason
          })
        )

        yield* Effect.logInfo("Escalated ambient voice controller to Tier-2 duplex").pipe(
          Effect.annotateLogs({
            triggerReason,
            estimatedSummaryTokens: estimatedTokens,
            ackLatencyMs,
            sessionId: session.sessionId
          })
        )

        yield* scheduleDuplexIdleTimeoutLocked(nextGen)
        return nextSnap
      })

      const enableAmbientMode = Effect.fn("AmbientVoiceControllerService.enableAmbientMode")(
        function* (input: EnableAmbientModeInput) {
          if (input.roomConsentGranted !== true) {
            return yield* Effect.fail(
              new AmbientVoiceError({
                code: "room_consent_required",
                message:
                  "Explicit room consent (roomConsentGranted === true) is required before enabling Tier-1 ambient listening."
              })
            )
          }

          return yield* transitionLock.withPermits(1)(
            Effect.gen(function* () {
              const snap = yield* SubscriptionRef.get(snapshotRef)
              if (snap.state !== "dormant") {
                return yield* Effect.fail(
                  new AmbientVoiceError({
                    code: "invalid_transition",
                    message: `Cannot enable ambient mode from state "${snap.state}".`
                  })
                )
              }

              const micScope = yield* Scope.fork(serviceScope)
              const asrResult = yield* Effect.acquireRelease(
                localAsrBridge.acquire,
                (handle) => handle.release
              ).pipe(Scope.provide(micScope), Effect.result)

              if (asrResult._tag === "Failure") {
                yield* Scope.close(micScope, Exit.void)
                return yield* Effect.fail(asrResult.failure)
              }

              yield* Ref.update(internalRef, (prev) => ({
                ...prev,
                sessionGeneration: prev.sessionGeneration + 1,
                localAsr: Option.some({
                  scope: micScope,
                  handle: asrResult.success
                }),
                ringBuffer: [],
                readyReceipts: [],
                roomSpeaking: false
              }))

              const nextSnap = yield* SubscriptionRef.updateAndGet(
                snapshotRef,
                (prev): AmbientVoiceSnapshot => ({
                  ...prev,
                  state: "ambient_local_buffer",
                  mode: "ambient_local_buffer",
                  roomConsentGranted: true,
                  ringBufferChunkCount: 0,
                  cloudAudioBytesSentInTier1: 0,
                  activeDuplexSinceMs: null,
                  pendingToolActions: []
                })
              )

              yield* Effect.logInfo("Entered Tier-1 ambient_local_buffer mode").pipe(
                Effect.annotateLogs({
                  asrHandleId: asrResult.success.id,
                  maxRingBufferTtlMs
                })
              )

              return nextSnap
            })
          )
        }
      )

      const ingestLocalAsrChunk = Effect.fn("AmbientVoiceControllerService.ingestLocalAsrChunk")(
        function* (chunk: AmbientTranscriptWindowChunk) {
          return yield* transitionLock.withPermits(1)(
            Effect.gen(function* () {
              const snap = yield* SubscriptionRef.get(snapshotRef)
              if (snap.state === "dormant") {
                return yield* Effect.fail(
                  new AmbientVoiceError({
                    code: "invalid_transition",
                    message: "Cannot ingest local ASR chunk while controller is dormant."
                  })
                )
              }

              const nowMs = yield* Clock.currentTimeMillis
              const clampedChunk: AmbientTranscriptWindowChunk = {
                ...chunk,
                expiresAtMs: Math.min(chunk.expiresAtMs, nowMs + maxRingBufferTtlMs)
              }

              const internal = yield* Ref.get(internalRef)
              const nonExpired = internal.ringBuffer.filter((c) => c.expiresAtMs > nowMs)
              const evictedCount = internal.ringBuffer.length - nonExpired.length

              const accepted = clampedChunk.expiresAtMs > nowMs
              const combined = accepted ? [...nonExpired, clampedChunk] : nonExpired
              const bounded =
                combined.length > maxRingBufferChunks
                  ? combined.slice(combined.length - maxRingBufferChunks)
                  : combined

              yield* Ref.update(internalRef, (prev) => ({
                ...prev,
                ringBuffer: bounded
              }))
              yield* SubscriptionRef.update(snapshotRef, (prev) => ({
                ...prev,
                ringBufferChunkCount: bounded.length
              }))
              yield* scheduleNextTtlEvictionLocked()

              if (snap.state === "duplex_active" && Option.isSome(internal.duplex)) {
                yield* scheduleDuplexIdleTimeoutLocked(internal.duplex.value.generation)
                return {
                  accepted,
                  evictedCount,
                  triggered: false,
                  triggerReason: null,
                  ringBufferChunkCount: bounded.length
                }
              }

              if (snap.state === "ambient_local_buffer" && accepted) {
                const evaluation = evaluateAmbientTrigger(clampedChunk, triggerOptions)
                if (evaluation.triggered && evaluation.reason !== null) {
                  yield* escalateToDuplexLocked({
                    reason: evaluation.reason,
                    triggerText: clampedChunk.text
                  })
                  return {
                    accepted,
                    evictedCount,
                    triggered: true,
                    triggerReason: evaluation.reason,
                    ringBufferChunkCount: bounded.length
                  }
                }
              }

              return {
                accepted,
                evictedCount,
                triggered: false,
                triggerReason: null,
                ringBufferChunkCount: bounded.length
              }
            })
          )
        }
      )

      const escalateToDuplex = Effect.fn("AmbientVoiceControllerService.escalateToDuplex")(
        function* (input?: EscalateToDuplexInput) {
          return yield* transitionLock.withPermits(1)(escalateToDuplexLocked(input))
        }
      )

      const recordDuplexActivity = Effect.fn(
        "AmbientVoiceControllerService.recordDuplexActivity"
      )(function* () {
        return yield* transitionLock.withPermits(1)(
          Effect.gen(function* () {
            const snap = yield* SubscriptionRef.get(snapshotRef)
            const internal = yield* Ref.get(internalRef)
            if (
              (snap.state !== "duplex_active" && snap.state !== "async_tool_handoff") ||
              Option.isNone(internal.duplex)
            ) {
              return yield* Effect.fail(
                new AmbientVoiceError({
                  code: "invalid_transition",
                  message: `Cannot record duplex activity in state "${snap.state}".`
                })
              )
            }
            if (snap.state === "duplex_active") {
              yield* scheduleDuplexIdleTimeoutLocked(internal.duplex.value.generation)
            }
          })
        )
      })

      const sendDuplexAudio = Effect.fn("AmbientVoiceControllerService.sendDuplexAudio")(
        function* (byteLength: number) {
          return yield* transitionLock.withPermits(1)(
            Effect.gen(function* () {
              const snap = yield* SubscriptionRef.get(snapshotRef)
              const internal = yield* Ref.get(internalRef)
              if (
                (snap.state !== "duplex_active" && snap.state !== "async_tool_handoff") ||
                Option.isNone(internal.duplex)
              ) {
                return yield* Effect.fail(
                  new AmbientVoiceError({
                    code: "invalid_transition",
                    message:
                      "Cloud audio upload is strictly forbidden outside Tier-2 duplex_active / async_tool_handoff."
                  })
                )
              }
              yield* internal.duplex.value.session.sendAudioBytes(byteLength)
              if (snap.state === "duplex_active") {
                yield* scheduleDuplexIdleTimeoutLocked(internal.duplex.value.generation)
              }
            })
          )
        }
      )

      const dispatchToolHandoff = Effect.fn(
        "AmbientVoiceControllerService.dispatchToolHandoff"
      )(function* (input: DispatchToolHandoffInput) {
        const prepared = yield* transitionLock.withPermits(1)(
          Effect.gen(function* () {
            const snap = yield* SubscriptionRef.get(snapshotRef)
            const internal = yield* Ref.get(internalRef)
            if (snap.state !== "duplex_active" && snap.state !== "async_tool_handoff") {
              return yield* Effect.fail(
                new AmbientVoiceError({
                  code: "invalid_transition",
                  message: `Cannot dispatch async tool handoff from state "${snap.state}".`
                })
              )
            }

            const nowMs = yield* Clock.currentTimeMillis
            const nextSeq = internal.actionSeq + 1
            const actionId = input.actionId ?? `voice_act_${nextSeq}`
            const { summary } = buildCompactContextSummary(
              internal.ringBuffer,
              maxCompactSummaryTokens
            )

            const record: VoiceActionRecord = {
              id: actionId,
              toolName: input.toolName,
              title: input.title,
              summary: "Running…",
              status: "running",
              startedAtMs: nowMs,
              endedAtMs: null,
              targetView: null,
              targetProjectId: null,
              targetConversationId: null
            }

            yield* Ref.update(internalRef, (prev) => ({
              ...prev,
              actionSeq: nextSeq
            }))
            // Pause duplex idle teardown while async tool jobs are running.
            yield* FiberMap.remove(fibers, FIBER_KEY_DUPLEX_IDLE)

            yield* SubscriptionRef.update(
              snapshotRef,
              (prev): AmbientVoiceSnapshot => ({
                ...prev,
                state: "async_tool_handoff",
                pendingToolActions: [...prev.pendingToolActions, record]
              })
            )

            return {
              record,
              sessionGeneration: internal.sessionGeneration,
              request: {
                actionId,
                toolName: input.toolName,
                title: input.title,
                args: input.args ?? {},
                operatorId: input.operatorId,
                contextSummary: summary
              } satisfies ToolHandoffRequest
            }
          })
        )

        yield* FiberMap.run(
          fibers,
          `tool:${prepared.record.id}`,
          toolExecutor.execute(prepared.request).pipe(
            Effect.result,
            Effect.flatMap((result) =>
              transitionLock.withPermits(1)(
                Effect.gen(function* () {
                  const internal = yield* Ref.get(internalRef)
                  if (internal.sessionGeneration !== prepared.sessionGeneration) {
                    return
                  }
                  const finishedAtMs = yield* Clock.currentTimeMillis
                  const finalStatus: VoiceActionStatus =
                    result._tag === "Success" ? (result.success.status ?? "done") : "error"
                  const finalSummary =
                    result._tag === "Success" ? result.success.summary : result.failure.message
                  const targetView =
                    result._tag === "Success" ? (result.success.targetView ?? null) : null
                  const targetProjectId =
                    result._tag === "Success" ? (result.success.targetProjectId ?? null) : null
                  const targetConversationId =
                    result._tag === "Success"
                      ? (result.success.targetConversationId ?? null)
                      : null

                  yield* SubscriptionRef.update(snapshotRef, (prev) => ({
                    ...prev,
                    pendingToolActions: prev.pendingToolActions.map((a) =>
                      a.id === prepared.record.id
                        ? {
                            ...a,
                            status: finalStatus,
                            summary: finalSummary,
                            endedAtMs: finishedAtMs,
                            targetView,
                            targetProjectId,
                            targetConversationId
                          }
                        : a
                    )
                  }))

                  const receipt: AmbientToolReceipt = {
                    actionId: prepared.record.id,
                    toolName: prepared.record.toolName,
                    title: prepared.record.title,
                    summary: finalSummary,
                    status: finalStatus,
                    deliveredAtMs: finishedAtMs
                  }

                  yield* Ref.update(internalRef, (prev) => ({
                    ...prev,
                    readyReceipts: [...prev.readyReceipts, receipt]
                  }))

                  const latest = yield* Ref.get(internalRef)
                  if (!latest.roomSpeaking) {
                    yield* deliverReadyReceiptsLocked()
                  }
                })
              )
            )
          )
        )

        return prepared.record
      })

      const setRoomSpeaking = Effect.fn("AmbientVoiceControllerService.setRoomSpeaking")(
        function* (speaking: boolean) {
          yield* transitionLock.withPermits(1)(
            Effect.gen(function* () {
              yield* Ref.update(internalRef, (prev) => ({
                ...prev,
                roomSpeaking: speaking
              }))
              if (!speaking) {
                yield* deliverReadyReceiptsLocked()
              }
            })
          )
        }
      )

      const notifyNaturalPause = Effect.fn(
        "AmbientVoiceControllerService.notifyNaturalPause"
      )(function* () {
        return yield* transitionLock.withPermits(1)(
          Effect.gen(function* () {
            yield* Ref.update(internalRef, (prev) => ({
              ...prev,
              roomSpeaking: false
            }))
            return yield* deliverReadyReceiptsLocked()
          })
        )
      })

      const muteOrEnd = Effect.fn("AmbientVoiceControllerService.muteOrEnd")(function* () {
        return yield* transitionLock.withPermits(1)(
          Effect.gen(function* () {
            yield* Ref.update(internalRef, (prev) => ({
              ...prev,
              sessionGeneration: prev.sessionGeneration + 1,
              ringBuffer: [],
              readyReceipts: [],
              roomSpeaking: false
            }))
            yield* FiberMap.clear(fibers)
            yield* closeActiveDuplexLocked()
            yield* closeActiveLocalAsrLocked()

            const nextSnap = yield* SubscriptionRef.updateAndGet(snapshotRef, (prev) => ({
              ...INITIAL_AMBIENT_VOICE_SNAPSHOT,
              cloudAudioBytesSentInTier1: prev.cloudAudioBytesSentInTier1
            }))

            yield* Effect.logInfo("Ambient voice muted/ended and ring buffer purged")
            return nextSnap
          })
        )
      })

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* FiberMap.clear(fibers)
          yield* Ref.update(internalRef, (prev) => ({
            ...prev,
            ringBuffer: [],
            readyReceipts: []
          }))
          yield* closeActiveDuplexLocked()
          yield* closeActiveLocalAsrLocked()
        })
      )

      return {
        snapshotRef,
        snapshot: SubscriptionRef.get(snapshotRef),
        changes: SubscriptionRef.changes(snapshotRef),
        getRingBuffer: Ref.get(internalRef).pipe(Effect.map((s) => s.ringBuffer)),
        buildContextSummary: Ref.get(internalRef).pipe(
          Effect.map((s) => buildCompactContextSummary(s.ringBuffer, maxCompactSummaryTokens))
        ),
        enableAmbientMode,
        ingestLocalAsrChunk,
        evictExpiredChunks,
        escalateToDuplex,
        recordDuplexActivity,
        sendDuplexAudio,
        dispatchToolHandoff,
        setRoomSpeaking,
        notifyNaturalPause,
        muteOrEnd
      } satisfies AmbientVoiceControllerApi
    })
  )
