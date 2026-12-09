import {
  CALIBRATION_MIN_SAMPLES_FLOOR,
  fitBinnedCalibrationMap,
  type BinnedCalibrationMapV1,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  computeQuestionSetDigest,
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
    const prob = Math.max(
      0,
      Math.min(1, Number.isFinite(event.rawActionableScore) ? event.rawActionableScore : 0)
    )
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
