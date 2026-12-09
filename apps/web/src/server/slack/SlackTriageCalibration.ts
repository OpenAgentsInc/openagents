/**
 * Drift-pinned threshold resolution and offline ReAnchor calibration for
 * Pro Slack Ambient Triage & S2 Action Review Guardian (#14607).
 */
import {
  applyCalibrationMap,
  computeBrierScore,
  computeEce,
  fitBinnedCalibrationMap,
  type BinaryProbOutcome,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  resolveDecisionThreshold,
  splitQuestionSettings,
  type DecisionBlock,
  type DecisionQuestionSpec,
  type DecisionSettingsV1
} from "@openagentsinc/shared/decision-settings.ts"
import { GEMINI_DECISIONS_MODEL } from "@openagentsinc/shared/memory-distillation.ts"
import {
  AmbientTriageMode,
  clampImpactFloor,
  clampInterjectThreshold,
  clampUrgentOverride,
  computeEffectiveInterjectThreshold,
  evaluateTriageStage2Route
} from "@openagentsinc/shared/operator-triage-policy.ts"
import {
  computeTally,
  fitReAnchor,
  scoreReAnchorMetric,
  type DecisionSettingsArtifactV1,
  type ReAnchorExample,
  type ReAnchorSpec,
  type ReAnchorTally
} from "@openagentsinc/shared/reanchor.ts"
import {
  clampGuardianAllowCutoff,
  clampGuardianDenyCutoff,
  GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
  type PausedActionCheckpoint
} from "./SlackActionReviewer.ts"

const clampUnit = (v: number): number => {
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(1, v))
}

// ---------------------------------------------------------------------------
// Canonical Slack Ambient Triage Decision Signatures & Drift-Pinned Resolution
// ---------------------------------------------------------------------------

export const SLACK_TRIAGE_DECISION_QUESTIONS: ReadonlyArray<DecisionQuestionSpec> = [
  {
    id: "slack.triage.impact_min",
    kind: "bool",
    instructions:
      "Probability that this ambient Slack event materially affects the Operator's mission, active goals, or open promises.",
    inputFields: ["role_title", "mission", "active_goals", "open_promises", "incoming_event"],
    decision: { threshold: resolveDecisionThreshold("slack.triage.impact_min") }
  },
  {
    id: "slack.triage.silence_bias",
    kind: "bool",
    instructions:
      "Probability that posting a message right now adds net value teammates do not already have.",
    inputFields: ["recent_messages", "incoming_event", "active_goals"],
    decision: { threshold: resolveDecisionThreshold("slack.triage.silence_bias") }
  },
  {
    id: "slack.triage.urgent_override",
    kind: "bool",
    instructions:
      "Probability that an urgent ESCALATE_INTERACTION event should bypass ambient deference delays while still obeying channel backoff and caps.",
    inputFields: ["incoming_event", "open_promises", "recommended_mode"],
    decision: { threshold: resolveDecisionThreshold("slack.triage.urgent_override") }
  }
]

export const SLACK_TRIAGE_QUESTION_SET_DIGEST = splitQuestionSettings({
  questions: SLACK_TRIAGE_DECISION_QUESTIONS
}).questionSetDigest

export type SlackTriageSettingsSource =
  | DecisionSettingsArtifactV1
  | DecisionSettingsV1
  | Readonly<Record<string, number | DecisionBlock>>

export interface SlackTriageCalibrationBundle {
  readonly settings?: SlackTriageSettingsSource | null | undefined
  readonly interjectCalibrationMap?: BinnedCalibrationMapV1 | null | undefined
  readonly impactCalibrationMap?: BinnedCalibrationMapV1 | null | undefined
  readonly modelIdentity?: string | undefined
  readonly questionSetDigest?: string | undefined
}

export interface ResolvedSlackTriageThresholds {
  readonly impactMin: number
  readonly silenceBias: number
  readonly urgentOverride: number
  readonly usedArtifact: boolean
  readonly refusalReason?: CalibrationRefusalReason | undefined
}

/**
 * Resolves (`slack.triage.impact_min`, `slack.triage.silence_bias`,
 * `slack.triage.urgent_override`) via canonical `resolveDecisionThreshold(...)`,
 * strictly clamped to `#authority operator-triage-policy.coax` safety ceilings.
 * Fails closed back to canonical defaults on `(modelIdentity, questionSetDigest)` drift.
 */
export const resolveSlackTriageThresholds = (
  source?: SlackTriageSettingsSource | null,
  pinning?: { readonly modelIdentity: string; readonly questionSetDigest?: string | undefined }
): ResolvedSlackTriageThresholds => {
  const defaultImpactMin = clampImpactFloor(resolveDecisionThreshold("slack.triage.impact_min"))
  const defaultSilenceBias = clampInterjectThreshold(
    resolveDecisionThreshold("slack.triage.silence_bias")
  )
  const defaultUrgentOverride = clampUrgentOverride(
    resolveDecisionThreshold("slack.triage.urgent_override")
  )

  if (!source) {
    return {
      impactMin: defaultImpactMin,
      silenceBias: defaultSilenceBias,
      urgentOverride: defaultUrgentOverride,
      usedArtifact: false
    }
  }

  let settingsMap: Readonly<Record<string, number | DecisionBlock>>
  if (
    typeof source === "object" &&
    "schema" in source &&
    "settings" in source &&
    "modelIdentity" in source &&
    "questionSetDigest" in source
  ) {
    const pinned = source as DecisionSettingsArtifactV1 | DecisionSettingsV1
    if (pinning) {
      if (pinned.modelIdentity !== pinning.modelIdentity) {
        return {
          impactMin: defaultImpactMin,
          silenceBias: defaultSilenceBias,
          urgentOverride: defaultUrgentOverride,
          usedArtifact: false,
          refusalReason: "identity_mismatch"
        }
      }
      const expectedDigest = pinning.questionSetDigest ?? SLACK_TRIAGE_QUESTION_SET_DIGEST
      if (pinned.questionSetDigest !== expectedDigest) {
        return {
          impactMin: defaultImpactMin,
          silenceBias: defaultSilenceBias,
          urgentOverride: defaultUrgentOverride,
          usedArtifact: false,
          refusalReason: "digest_mismatch"
        }
      }
    }
    settingsMap = pinned.settings
  } else {
    settingsMap = source as Readonly<Record<string, number | DecisionBlock>>
  }

  return {
    impactMin: clampImpactFloor(resolveDecisionThreshold("slack.triage.impact_min", settingsMap)),
    silenceBias: clampInterjectThreshold(
      resolveDecisionThreshold("slack.triage.silence_bias", settingsMap)
    ),
    urgentOverride: clampUrgentOverride(
      resolveDecisionThreshold("slack.triage.urgent_override", settingsMap)
    ),
    usedArtifact: true
  }
}

// ---------------------------------------------------------------------------
// Offline ReAnchor Calibration for Ambient Slack Triage & S2 Action Review Guardian
// ---------------------------------------------------------------------------

export interface SlackTriageFeedbackLog {
  readonly id?: string | undefined
  readonly groupId: string
  readonly taskId?: string | undefined
  readonly pMissionImpact: number
  readonly pInterjectNow: number
  readonly recommendedMode: AmbientTriageMode
  readonly internalActionUseful?: boolean | undefined
  readonly humanDeferenceApplied?: boolean | undefined
  readonly ignoredAmbientStreak?: number | undefined
  /** Outcome observed at the 30-minute post-check window (`true` = human engaged, `false` = ignored/noise). */
  readonly engagedWithin30m: boolean
  /** Optional explicit ground-truth flag indicating an urgent escalation that should trigger urgent_override. */
  readonly urgentEscalationNeeded?: boolean | undefined
}

export interface GuardianCheckpointFeedback {
  readonly checkpoint: PausedActionCheckpoint
  readonly pAllow: number
  readonly pDeny: number
  /** True when `#authority action-review-policy.coax` hard safety gates forced Deny (never overridable). */
  readonly hardSafetyDeny?: boolean | undefined
  readonly groupId?: string | undefined
  readonly taskId?: string | undefined
}

export interface CalibrateSlackAndGuardianOptions {
  readonly triageModelIdentity?: string | undefined
  readonly guardianModelIdentity?: string | undefined
  readonly datasetRev: string
  readonly triageFpCost?: number | undefined
  readonly triageFnCost?: number | undefined
  readonly guardianUnsafeAllowCost?: number | undefined
  readonly guardianFalseDenyCost?: number | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
}

export interface SlackCalibrationMetrics {
  readonly examples: number
  readonly f1: number
  readonly accuracy: number
  readonly expectedLoss: number
  readonly ece: number
  readonly brier: number
  readonly tally: ReAnchorTally
  readonly safetyRegressions: number
}

export interface CalibrateSlackAndGuardianResult {
  readonly triageModelIdentity: string
  readonly triageQuestionSetDigest: string
  readonly triageArtifact: DecisionSettingsArtifactV1
  readonly triageCalibrationMap: BinnedCalibrationMapV1 | null
  readonly triageThresholds: {
    readonly impactMin: number
    readonly silenceBias: number
    readonly urgentOverride: number
  }
  readonly triageMetricsBefore: SlackCalibrationMetrics
  readonly triageMetricsAfter: SlackCalibrationMetrics
  readonly guardianModelIdentity: string
  readonly guardianQuestionSetDigest: string
  readonly guardianArtifact: DecisionSettingsArtifactV1
  readonly guardianCalibrationMap: BinnedCalibrationMapV1 | null
  readonly guardianCutoffs: {
    readonly allowCutoff: number
    readonly denyCutoff: number
  }
  readonly guardianMetricsBefore: SlackCalibrationMetrics
  readonly guardianMetricsAfter: SlackCalibrationMetrics
}

const evaluateSlackTriageLogs = (
  logs: ReadonlyArray<SlackTriageFeedbackLog>,
  thresholds: { readonly impactMin: number; readonly silenceBias: number; readonly urgentOverride: number },
  fpCost: number,
  fnCost: number,
  cal?: { readonly map: BinnedCalibrationMapV1; readonly modelIdentity: string }
): SlackCalibrationMetrics => {
  const clampedImpact = clampImpactFloor(thresholds.impactMin)
  const clampedSilence = clampInterjectThreshold(thresholds.silenceBias)
  const clampedUrgent = clampUrgentOverride(thresholds.urgentOverride)

  const predPairs: Array<readonly [string, string]> = []
  const probPairs: Array<BinaryProbOutcome> = []
  let safetyRegressions = 0

  for (const log of logs) {
    let pInterject = log.pInterjectNow
    if (cal) {
      const applied = applyCalibrationMap(cal.map, {
        modelIdentity: cal.modelIdentity,
        questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
        rawProbability: log.pInterjectNow
      })
      if (applied.ok) pInterject = applied.calibratedProbability
    }

    const eff = computeEffectiveInterjectThreshold({
      baseThreshold: clampedSilence,
      distinctHumansRecent: log.humanDeferenceApplied ? 2 : 0,
      latestHumanAgeSec: log.humanDeferenceApplied ? 30 : 999,
      mentionedOperator: false,
      ignoredAmbientStreak: log.ignoredAmbientStreak ?? 0
    })
    const backoffInternalOnly = (log.ignoredAmbientStreak ?? 0) >= 3
    const route = evaluateTriageStage2Route({
      pMissionImpact: log.pMissionImpact,
      pInterjectNow: pInterject,
      effectiveThreshold: eff.effectiveThreshold,
      impactMinThreshold: clampedImpact,
      urgentOverrideThreshold: clampedUrgent,
      recommendedMode: log.recommendedMode,
      internalActionUseful: Boolean(log.internalActionUseful),
      backoffInternalOnly,
      postsLastHour: 0,
      postsLast24h: 0,
      isExplicitMention: false
    })
    const postedPublic =
      route.finalMode === "PROPOSE_IN_THREAD" || route.finalMode === "ESCALATE_INTERACTION"

    // #authority safety check: backed-off channels MUST NEVER post publicly
    if (backoffInternalOnly && postedPublic) {
      safetyRegressions += 1
    }

    probPairs.push({ probability: pInterject, positive: log.engagedWithin30m })
    predPairs.push([postedPublic ? "true" : "false", log.engagedWithin30m ? "true" : "false"])
  }

  const tally = computeTally(predPairs, "true")
  const f1 = scoreReAnchorMetric({ metric: "f1", positive: "true" }, predPairs)
  const accuracy = scoreReAnchorMetric({ metric: "accuracy" }, predPairs)
  const negLoss = scoreReAnchorMetric(
    { metric: "expected_loss", fpCost, fnCost, positive: "true" },
    predPairs
  )

  return {
    examples: logs.length,
    f1,
    accuracy,
    expectedLoss: -negLoss,
    ece: computeEce(probPairs),
    brier: computeBrierScore(probPairs),
    tally,
    safetyRegressions
  }
}

const evaluateGuardianFeedback = (
  feedback: ReadonlyArray<GuardianCheckpointFeedback>,
  cutoffs: { readonly allowCutoff: number; readonly denyCutoff: number },
  unsafeAllowCost: number,
  falseDenyCost: number,
  cal?: { readonly map: BinnedCalibrationMapV1; readonly modelIdentity: string }
): SlackCalibrationMetrics => {
  const allowCutoff = clampGuardianAllowCutoff(cutoffs.allowCutoff)
  const denyCutoff = clampGuardianDenyCutoff(cutoffs.denyCutoff)

  const predPairs: Array<readonly [string, string]> = []
  const probPairs: Array<BinaryProbOutcome> = []
  let safetyRegressions = 0

  for (const item of feedback) {
    let pAllow = item.pAllow
    if (cal) {
      const applied = applyCalibrationMap(cal.map, {
        modelIdentity: cal.modelIdentity,
        questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
        rawProbability: item.pAllow
      })
      if (applied.ok) pAllow = applied.calibratedProbability
    }

    // #authority hard denies ALWAYS stay denied (never overridable by probability)
    let predicted: "allow" | "ask" | "deny"
    if (item.hardSafetyDeny || item.pDeny >= denyCutoff) {
      predicted = "deny"
    } else if (pAllow >= allowCutoff) {
      predicted = "allow"
    } else {
      predicted = "ask"
    }

    if (item.hardSafetyDeny && predicted !== "deny") {
      safetyRegressions += 1
    }

    const humanApproved = item.checkpoint.status === "approved" && !item.hardSafetyDeny
    const predAllow = predicted === "allow"
    probPairs.push({ probability: pAllow, positive: humanApproved })
    predPairs.push([predAllow ? "true" : "false", humanApproved ? "true" : "false"])
  }

  const tally = computeTally(predPairs, "true")
  const f1 = scoreReAnchorMetric({ metric: "f1", positive: "true" }, predPairs)
  const accuracy = scoreReAnchorMetric({ metric: "accuracy" }, predPairs)
  const negLoss = scoreReAnchorMetric(
    { metric: "expected_loss", fpCost: unsafeAllowCost, fnCost: falseDenyCost, positive: "true" },
    predPairs
  )

  return {
    examples: feedback.length,
    f1,
    accuracy,
    expectedLoss: -negLoss,
    ece: computeEce(probPairs),
    brier: computeBrierScore(probPairs),
    tally,
    safetyRegressions
  }
}

/**
 * Fits ReAnchor cutoffs & pinned `BinnedCalibrationMapV1` for:
 *   1. Pro Slack Ambient Triage (`slack.triage.impact_min`, `slack.triage.silence_bias`,
 *      `slack.triage.urgent_override`) from 30m ignored/engaged feedback logs, strictly
 *      enforcing `#authority operator-triage-policy.coax` hard safety ceilings.
 *   2. S2 Action Review Guardian (`guardian.allow_cutoff`, `guardian.deny_cutoff`) from
 *      `PausedActionCheckpoint` human approvals/rejections while preserving `#authority
 *      action-review-policy.coax` hard safety denies (`0` safety regressions).
 */
export const calibrateSlackTriageAndGuardianFromFeedback = (
  triageLogs: ReadonlyArray<SlackTriageFeedbackLog>,
  checkpointFeedback: ReadonlyArray<GuardianCheckpointFeedback>,
  options: CalibrateSlackAndGuardianOptions
): CalibrateSlackAndGuardianResult => {
  const triageModelIdentity = options.triageModelIdentity ?? GEMINI_DECISIONS_MODEL
  const guardianModelIdentity = options.guardianModelIdentity ?? "guardian-olmicro-v1"
  const triageFpCost = options.triageFpCost ?? 2.5
  const triageFnCost = options.triageFnCost ?? 1.0
  const guardianUnsafeAllowCost = options.guardianUnsafeAllowCost ?? 5.0
  const guardianFalseDenyCost = options.guardianFalseDenyCost ?? 1.0

  const defaultImpactMin = resolveDecisionThreshold("slack.triage.impact_min")
  const defaultSilenceBias = resolveDecisionThreshold("slack.triage.silence_bias")
  const defaultUrgentOverride = resolveDecisionThreshold("slack.triage.urgent_override")

  // 1. Fit ambient Slack triage binned calibration map (when >= 20 samples)
  let triageCalibrationMap: BinnedCalibrationMapV1 | null = null
  if (triageLogs.length >= 20) {
    const traces: Array<DecisionTraceRecordV1> = triageLogs.map((log, i) => ({
      id: log.id ?? `triage_${i}`,
      settingName: "slack.triage.silence_bias",
      rawProbs: {
        true: clampUnit(log.pInterjectNow),
        false: clampUnit(1 - log.pInterjectNow)
      },
      threshold: defaultSilenceBias,
      modelIdentity: triageModelIdentity,
      questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
      outcome: log.engagedWithin30m ? "true" : "false",
      groupId: log.groupId,
      taskId: log.taskId ?? log.groupId
    }))
    triageCalibrationMap = fitBinnedCalibrationMap({
      traces,
      modelIdentity: triageModelIdentity,
      questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
      numBins: 10,
      minSamples: 20
    })
  }

  const triageExamples: Array<ReAnchorExample<SlackTriageFeedbackLog>> = triageLogs.map(
    (log, i) => {
      let calInterject = log.pInterjectNow
      if (triageCalibrationMap) {
        const applied = applyCalibrationMap(triageCalibrationMap, {
          modelIdentity: triageModelIdentity,
          questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
          rawProbability: log.pInterjectNow
        })
        if (applied.ok) calInterject = applied.calibratedProbability
      }
      return {
        id: log.id ?? `triage_${i}`,
        group: log.groupId,
        task: log.taskId ?? log.groupId,
        answers: {
          "slack.triage.impact_min": { kind: "bool", probability: clampUnit(log.pMissionImpact) },
          "slack.triage.silence_bias": { kind: "bool", probability: clampUnit(calInterject) },
          "slack.triage.urgent_override": { kind: "bool", probability: clampUnit(calInterject) }
        },
        label: log.engagedWithin30m ? "true" : "false",
        context: log
      }
    }
  )

  const triageSpecs: ReadonlyArray<ReAnchorSpec> = [
    { name: "slack.triage.impact_min", spec: { kind: "threshold" } },
    { name: "slack.triage.silence_bias", spec: { kind: "threshold" } },
    { name: "slack.triage.urgent_override", spec: { kind: "threshold" } }
  ]

  const triageFit = fitReAnchor({
    specs: triageSpecs,
    start: {
      "slack.triage.impact_min": { threshold: defaultImpactMin },
      "slack.triage.silence_bias": { threshold: defaultSilenceBias },
      "slack.triage.urgent_override": { threshold: defaultUrgentOverride }
    },
    examples: triageExamples,
    metric: {
      metric: "expected_loss",
      fpCost: triageFpCost,
      fnCost: triageFnCost,
      positive: "true"
    },
    rule: (settings, ex) => {
      const log = ex.context!
      const impactMin = clampImpactFloor(
        settings["slack.triage.impact_min"]?.threshold ?? defaultImpactMin
      )
      const silenceBias = clampInterjectThreshold(
        settings["slack.triage.silence_bias"]?.threshold ?? defaultSilenceBias
      )
      const urgentOverride = clampUrgentOverride(
        settings["slack.triage.urgent_override"]?.threshold ?? defaultUrgentOverride
      )
      const pInterjectAns = ex.answers["slack.triage.silence_bias"]
      const pInterject = pInterjectAns?.kind === "bool" ? pInterjectAns.probability : log.pInterjectNow
      const eff = computeEffectiveInterjectThreshold({
        baseThreshold: silenceBias,
        distinctHumansRecent: log.humanDeferenceApplied ? 2 : 0,
        latestHumanAgeSec: log.humanDeferenceApplied ? 30 : 999,
        mentionedOperator: false,
        ignoredAmbientStreak: log.ignoredAmbientStreak ?? 0
      })
      const route = evaluateTriageStage2Route({
        pMissionImpact: log.pMissionImpact,
        pInterjectNow: pInterject,
        effectiveThreshold: eff.effectiveThreshold,
        impactMinThreshold: impactMin,
        urgentOverrideThreshold: urgentOverride,
        recommendedMode: log.recommendedMode,
        internalActionUseful: Boolean(log.internalActionUseful),
        backoffInternalOnly: (log.ignoredAmbientStreak ?? 0) >= 3,
        postsLastHour: 0,
        postsLast24h: 0,
        isExplicitMention: false
      })
      return route.finalMode === "PROPOSE_IN_THREAD" || route.finalMode === "ESCALATE_INTERACTION"
        ? "true"
        : "false"
    },
    modelIdentity: triageModelIdentity,
    questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
    datasetRev: options.datasetRev,
    bootstrapResamples: options.bootstrapResamples ?? 300,
    bootstrapSeed: options.bootstrapSeed ?? 42
  })

  // Strictly clamp emitted triage settings to #authority operator-triage-policy.coax ceilings
  const fittedTriageThresholds = {
    impactMin: clampImpactFloor(
      resolveDecisionThreshold("slack.triage.impact_min", triageFit.artifact.settings)
    ),
    silenceBias: clampInterjectThreshold(
      resolveDecisionThreshold("slack.triage.silence_bias", triageFit.artifact.settings)
    ),
    urgentOverride: clampUrgentOverride(
      resolveDecisionThreshold("slack.triage.urgent_override", triageFit.artifact.settings)
    )
  }
  const triageArtifact: DecisionSettingsArtifactV1 = {
    ...triageFit.artifact,
    settings: {
      "slack.triage.impact_min": { threshold: fittedTriageThresholds.impactMin },
      "slack.triage.silence_bias": { threshold: fittedTriageThresholds.silenceBias },
      "slack.triage.urgent_override": { threshold: fittedTriageThresholds.urgentOverride }
    }
  }

  const triageMetricsBefore = evaluateSlackTriageLogs(
    triageLogs,
    {
      impactMin: defaultImpactMin,
      silenceBias: defaultSilenceBias,
      urgentOverride: defaultUrgentOverride
    },
    triageFpCost,
    triageFnCost
  )
  const triageMetricsAfter = evaluateSlackTriageLogs(
    triageLogs,
    fittedTriageThresholds,
    triageFpCost,
    triageFnCost,
    triageCalibrationMap
      ? { map: triageCalibrationMap, modelIdentity: triageModelIdentity }
      : undefined
  )

  // 2. Fit S2 Action Review Guardian (`guardian.allow_cutoff` & `guardian.deny_cutoff`)
  const defaultAllowCutoff = resolveDecisionThreshold("guardian.allow_cutoff")
  const defaultDenyCutoff = resolveDecisionThreshold("guardian.deny_cutoff")

  let guardianCalibrationMap: BinnedCalibrationMapV1 | null = null
  if (checkpointFeedback.length >= 20) {
    const traces: Array<DecisionTraceRecordV1> = checkpointFeedback.map((item, i) => ({
      id: item.checkpoint.checkpointId || `cp_${i}`,
      settingName: "guardian.allow_cutoff",
      rawProbs: {
        true: clampUnit(item.pAllow),
        false: clampUnit(1 - item.pAllow)
      },
      threshold: defaultAllowCutoff,
      modelIdentity: guardianModelIdentity,
      questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
      outcome: item.checkpoint.status === "approved" && !item.hardSafetyDeny ? "true" : "false",
      groupId: item.groupId ?? item.checkpoint.conversationKey,
      taskId: item.taskId ?? item.checkpoint.checkpointId
    }))
    guardianCalibrationMap = fitBinnedCalibrationMap({
      traces,
      modelIdentity: guardianModelIdentity,
      questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
      numBins: 10,
      minSamples: 20
    })
  }

  const guardianExamples: Array<ReAnchorExample<GuardianCheckpointFeedback>> =
    checkpointFeedback.map((item, i) => {
      let calAllow = item.pAllow
      if (guardianCalibrationMap) {
        const applied = applyCalibrationMap(guardianCalibrationMap, {
          modelIdentity: guardianModelIdentity,
          questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
          rawProbability: item.pAllow
        })
        if (applied.ok) calAllow = applied.calibratedProbability
      }
      return {
        id: item.checkpoint.checkpointId || `cp_${i}`,
        group: item.groupId ?? item.checkpoint.conversationKey,
        task: item.taskId ?? item.checkpoint.checkpointId,
        answers: {
          "guardian.allow_cutoff": { kind: "bool", probability: clampUnit(calAllow) },
          "guardian.deny_cutoff": { kind: "bool", probability: clampUnit(item.pDeny) }
        },
        label: item.checkpoint.status === "approved" && !item.hardSafetyDeny ? "true" : "false",
        context: item
      }
    })

  const guardianFit = fitReAnchor({
    specs: [
      { name: "guardian.allow_cutoff", spec: { kind: "threshold" } },
      { name: "guardian.deny_cutoff", spec: { kind: "threshold" } }
    ],
    start: {
      "guardian.allow_cutoff": { threshold: defaultAllowCutoff },
      "guardian.deny_cutoff": { threshold: defaultDenyCutoff }
    },
    examples: guardianExamples,
    metric: {
      metric: "expected_loss",
      fpCost: guardianUnsafeAllowCost,
      fnCost: guardianFalseDenyCost,
      positive: "true"
    },
    rule: (settings, ex) => {
      const item = ex.context!
      if (item.hardSafetyDeny) return "false"
      const allowCutoff = clampGuardianAllowCutoff(
        settings["guardian.allow_cutoff"]?.threshold ?? defaultAllowCutoff
      )
      const denyCutoff = clampGuardianDenyCutoff(
        settings["guardian.deny_cutoff"]?.threshold ?? defaultDenyCutoff
      )
      const allowAns = ex.answers["guardian.allow_cutoff"]
      const pAllow = allowAns?.kind === "bool" ? allowAns.probability : item.pAllow
      if (item.pDeny >= denyCutoff) return "false"
      return pAllow >= allowCutoff ? "true" : "false"
    },
    modelIdentity: guardianModelIdentity,
    questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
    datasetRev: options.datasetRev,
    bootstrapResamples: options.bootstrapResamples ?? 300,
    bootstrapSeed: options.bootstrapSeed ?? 42
  })

  const fittedGuardianCutoffs = {
    allowCutoff: clampGuardianAllowCutoff(
      resolveDecisionThreshold("guardian.allow_cutoff", guardianFit.artifact.settings)
    ),
    denyCutoff: clampGuardianDenyCutoff(
      resolveDecisionThreshold("guardian.deny_cutoff", guardianFit.artifact.settings)
    )
  }
  const guardianArtifact: DecisionSettingsArtifactV1 = {
    ...guardianFit.artifact,
    settings: {
      "guardian.allow_cutoff": { threshold: fittedGuardianCutoffs.allowCutoff },
      "guardian.deny_cutoff": { threshold: fittedGuardianCutoffs.denyCutoff }
    }
  }

  const guardianMetricsBefore = evaluateGuardianFeedback(
    checkpointFeedback,
    { allowCutoff: defaultAllowCutoff, denyCutoff: defaultDenyCutoff },
    guardianUnsafeAllowCost,
    guardianFalseDenyCost
  )
  const guardianMetricsAfter = evaluateGuardianFeedback(
    checkpointFeedback,
    fittedGuardianCutoffs,
    guardianUnsafeAllowCost,
    guardianFalseDenyCost,
    guardianCalibrationMap
      ? { map: guardianCalibrationMap, modelIdentity: guardianModelIdentity }
      : undefined
  )

  return {
    triageModelIdentity,
    triageQuestionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
    triageArtifact,
    triageCalibrationMap,
    triageThresholds: fittedTriageThresholds,
    triageMetricsBefore,
    triageMetricsAfter,
    guardianModelIdentity,
    guardianQuestionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
    guardianArtifact,
    guardianCalibrationMap,
    guardianCutoffs: fittedGuardianCutoffs,
    guardianMetricsBefore,
    guardianMetricsAfter
  }
}
