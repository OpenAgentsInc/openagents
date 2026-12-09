/**
 * TypeScript 1:1 mirror of `runtime/cloud/operator-triage-policy.coax` (#authority, #14564).
 *
 * Pure deterministic silence-calibration, 90s human-conversation deference,
 * rolling channel rate-cap (3/hour, 12/24h), explicit `@mention` bypass, and
 * `ignoredAmbientStreak` backoff evaluator using exact integer basis-point math.
 */
import { Schema } from "effect"
import { resolveDecisionThreshold } from "./decision-settings.ts"

export const OPERATOR_TRIAGE_DEFAULT_THRESHOLD_BPS = 7800
export const OPERATOR_TRIAGE_MIN_THRESHOLD_BPS = 6000
export const OPERATOR_TRIAGE_MAX_THRESHOLD_BPS = 9500
export const OPERATOR_TRIAGE_HARD_CEILING_BPS = 9800
export const OPERATOR_TRIAGE_IMPACT_FLOOR_BPS = 4500
export const OPERATOR_TRIAGE_MIN_IMPACT_FLOOR_BPS = 3000
export const OPERATOR_TRIAGE_MAX_IMPACT_FLOOR_BPS = 8500
export const OPERATOR_TRIAGE_DEFAULT_URGENT_OVERRIDE_BPS = 9200
export const OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE_BPS = 8500
export const OPERATOR_TRIAGE_MAX_URGENT_OVERRIDE_BPS = 9900

export const OPERATOR_TRIAGE_DEFAULT_THRESHOLD = resolveDecisionThreshold("slack.triage.silence_bias")
export const OPERATOR_TRIAGE_MIN_THRESHOLD = 0.6
export const OPERATOR_TRIAGE_MAX_THRESHOLD = 0.95
export const OPERATOR_TRIAGE_HARD_CEILING = 0.98
export const OPERATOR_TRIAGE_IMPACT_FLOOR = resolveDecisionThreshold("slack.triage.impact_min")
export const OPERATOR_TRIAGE_MIN_IMPACT_FLOOR = 0.3
export const OPERATOR_TRIAGE_MAX_IMPACT_FLOOR = 0.85
export const OPERATOR_TRIAGE_DEFAULT_URGENT_OVERRIDE = resolveDecisionThreshold(
  "slack.triage.urgent_override"
)
export const OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE = 0.85
export const OPERATOR_TRIAGE_MAX_URGENT_OVERRIDE = 0.99

export const OPERATOR_TRIAGE_HUMAN_DEFERENCE_BOOST_BPS = 1500
export const OPERATOR_TRIAGE_HUMAN_DEFERENCE_BOOST = 0.15
export const OPERATOR_TRIAGE_HUMAN_DEFERENCE_MIN_HUMANS = 2
export const OPERATOR_TRIAGE_HUMAN_DEFERENCE_WINDOW_SEC = 90
export const OPERATOR_TRIAGE_HUMAN_DEFERENCE_WINDOW_MS = 90_000

export const OPERATOR_TRIAGE_MAX_POSTS_PER_HOUR = 3
export const OPERATOR_TRIAGE_MAX_POSTS_PER_24H = 12
export const OPERATOR_TRIAGE_HOUR_WINDOW_MS = 3_600_000
export const OPERATOR_TRIAGE_DAY_WINDOW_MS = 86_400_000

export const OPERATOR_TRIAGE_STREAK_1_BOOST_BPS = 500
export const OPERATOR_TRIAGE_STREAK_2_BOOST_BPS = 1000
export const OPERATOR_TRIAGE_STREAK_DOWNGRADE_AT = 3
export const OPERATOR_TRIAGE_BACKOFF_WINDOW_MS = 86_400_000
export const OPERATOR_TRIAGE_IGNORED_CHECK_WINDOW_MS = 1_800_000

export const AmbientTriageMode = Schema.Literals([
  "SILENT_ABSORB",
  "SILENT_ACT_INTERNAL",
  "PROPOSE_IN_THREAD",
  "ESCALATE_INTERACTION"
])
export type AmbientTriageMode = typeof AmbientTriageMode.Type

export const TriageStage0DenialReason = Schema.Literals([
  "own_bot",
  "suppressed",
  "budget_exceeded",
  "ambient_inactive",
  "cooldown_active",
  "hourly_cap_reached",
  "daily_cap_reached"
])
export type TriageStage0DenialReason = typeof TriageStage0DenialReason.Type

export const TriageBackoffState = Schema.Literals([
  "none",
  "threshold_boost",
  "internal_only_24h"
])
export type TriageBackoffState = typeof TriageBackoffState.Type

export const TriageDecisionSource = Schema.Literals([
  "stage0_denied",
  "explicit_mention",
  "gemini-decision-1",
  "custom_decision_gate",
  "fallback_silence"
])
export type TriageDecisionSource = typeof TriageDecisionSource.Type

export const TriageDecisionLogReceipt = Schema.Struct({
  schemaVersion: Schema.Literal("triage_decision_v1"),
  receiptId: Schema.String,
  operatorId: Schema.String,
  teamId: Schema.String,
  channelId: Schema.String,
  threadTs: Schema.String,
  messageTs: Schema.String,
  isExplicitMention: Schema.Boolean,
  stage0Admitted: Schema.Boolean,
  stage0DenialReason: Schema.NullOr(TriageStage0DenialReason),
  pMissionImpact: Schema.Number,
  pInterjectNow: Schema.Number,
  baseThreshold: Schema.Number,
  effectiveThreshold: Schema.Number,
  humanDeferenceApplied: Schema.Boolean,
  ignoredAmbientStreak: Schema.Number,
  backoffState: TriageBackoffState,
  calibrationFlagged: Schema.Boolean,
  recommendedMode: AmbientTriageMode,
  finalMode: AmbientTriageMode,
  matchedGoalOrPromiseId: Schema.NullOr(Schema.String),
  decisionSource: TriageDecisionSource,
  latencyMs: Schema.Number,
  createdMs: Schema.Number
})
export type TriageDecisionLogReceipt = typeof TriageDecisionLogReceipt.Type

export const probabilityToBps = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 10_000)
}

export const bpsToProbability = (bps: number): number => bps / 10_000

export const clampInterjectThresholdBps = (rawBps: number): number => {
  const safe = Number.isFinite(rawBps) ? Math.round(rawBps) : OPERATOR_TRIAGE_DEFAULT_THRESHOLD_BPS
  if (safe < OPERATOR_TRIAGE_MIN_THRESHOLD_BPS) return OPERATOR_TRIAGE_MIN_THRESHOLD_BPS
  if (safe > OPERATOR_TRIAGE_MAX_THRESHOLD_BPS) return OPERATOR_TRIAGE_MAX_THRESHOLD_BPS
  return safe
}

export const clampInterjectThreshold = (threshold: number): number =>
  bpsToProbability(
    clampInterjectThresholdBps(
      Number.isFinite(threshold)
        ? probabilityToBps(threshold)
        : OPERATOR_TRIAGE_DEFAULT_THRESHOLD_BPS
    )
  )

export const clampImpactFloorBps = (rawBps: number): number => {
  const safe = Number.isFinite(rawBps) ? Math.round(rawBps) : OPERATOR_TRIAGE_IMPACT_FLOOR_BPS
  if (safe < OPERATOR_TRIAGE_MIN_IMPACT_FLOOR_BPS) return OPERATOR_TRIAGE_MIN_IMPACT_FLOOR_BPS
  if (safe > OPERATOR_TRIAGE_MAX_IMPACT_FLOOR_BPS) return OPERATOR_TRIAGE_MAX_IMPACT_FLOOR_BPS
  return safe
}

export const clampImpactFloor = (threshold: number): number =>
  bpsToProbability(
    clampImpactFloorBps(
      Number.isFinite(threshold) ? probabilityToBps(threshold) : OPERATOR_TRIAGE_IMPACT_FLOOR_BPS
    )
  )

export const clampUrgentOverrideBps = (rawBps: number): number => {
  const safe = Number.isFinite(rawBps)
    ? Math.round(rawBps)
    : OPERATOR_TRIAGE_DEFAULT_URGENT_OVERRIDE_BPS
  if (safe < OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE_BPS) return OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE_BPS
  if (safe > OPERATOR_TRIAGE_MAX_URGENT_OVERRIDE_BPS) return OPERATOR_TRIAGE_MAX_URGENT_OVERRIDE_BPS
  return safe
}

export const clampUrgentOverride = (threshold: number): number =>
  bpsToProbability(
    clampUrgentOverrideBps(
      Number.isFinite(threshold)
        ? probabilityToBps(threshold)
        : OPERATOR_TRIAGE_DEFAULT_URGENT_OVERRIDE_BPS
    )
  )

export interface EffectiveThresholdInput {
  readonly baseThreshold?: number | undefined
  readonly distinctHumansRecent: number
  readonly latestHumanAgeSec: number
  readonly mentionedOperator: boolean
  readonly ignoredAmbientStreak: number
}

export interface EffectiveThresholdResult {
  readonly baseThresholdBps: number
  readonly effectiveThresholdBps: number
  readonly baseThreshold: number
  readonly effectiveThreshold: number
  readonly humanDeferenceApplied: boolean
  readonly streakBoostBps: number
  readonly cappedAtCeiling: boolean
}

export const computeEffectiveInterjectThreshold = (
  input: EffectiveThresholdInput
): EffectiveThresholdResult => {
  const rawBaseBps =
    input.baseThreshold !== undefined && Number.isFinite(input.baseThreshold)
      ? probabilityToBps(input.baseThreshold)
      : OPERATOR_TRIAGE_DEFAULT_THRESHOLD_BPS
  const baseThresholdBps = clampInterjectThresholdBps(rawBaseBps)

  const humanDeferenceApplied =
    input.distinctHumansRecent >= OPERATOR_TRIAGE_HUMAN_DEFERENCE_MIN_HUMANS &&
    input.latestHumanAgeSec >= 0 &&
    input.latestHumanAgeSec <= OPERATOR_TRIAGE_HUMAN_DEFERENCE_WINDOW_SEC &&
    !input.mentionedOperator

  let eff = baseThresholdBps
  if (humanDeferenceApplied) {
    eff += OPERATOR_TRIAGE_HUMAN_DEFERENCE_BOOST_BPS
  }

  let streakBoostBps = 0
  if (input.ignoredAmbientStreak === 1) {
    streakBoostBps = OPERATOR_TRIAGE_STREAK_1_BOOST_BPS
  } else if (input.ignoredAmbientStreak >= 2) {
    streakBoostBps = OPERATOR_TRIAGE_STREAK_2_BOOST_BPS
  }
  eff += streakBoostBps

  const cappedAtCeiling = eff > OPERATOR_TRIAGE_HARD_CEILING_BPS
  const effectiveThresholdBps = cappedAtCeiling ? OPERATOR_TRIAGE_HARD_CEILING_BPS : eff

  return {
    baseThresholdBps,
    effectiveThresholdBps,
    baseThreshold: bpsToProbability(baseThresholdBps),
    effectiveThreshold: bpsToProbability(effectiveThresholdBps),
    humanDeferenceApplied,
    streakBoostBps,
    cappedAtCeiling
  }
}

export interface TriageBackoffEvaluation {
  readonly state: TriageBackoffState
  readonly internalOnly: boolean
  readonly calibrationFlagged: boolean
  readonly backoffUntilMs: number
}

export const evaluateTriageBackoffState = (input: {
  readonly ignoredAmbientStreak: number
  readonly backoffUntilMs: number
  readonly nowMs: number
}): TriageBackoffEvaluation => {
  const activeWindow = input.backoffUntilMs > 0 && input.nowMs < input.backoffUntilMs
  if (input.ignoredAmbientStreak >= OPERATOR_TRIAGE_STREAK_DOWNGRADE_AT || activeWindow) {
    return {
      state: "internal_only_24h",
      internalOnly: true,
      calibrationFlagged: true,
      backoffUntilMs: input.backoffUntilMs
    }
  }
  if (input.ignoredAmbientStreak >= 1) {
    return {
      state: "threshold_boost",
      internalOnly: false,
      calibrationFlagged: false,
      backoffUntilMs: 0
    }
  }
  return {
    state: "none",
    internalOnly: false,
    calibrationFlagged: false,
    backoffUntilMs: 0
  }
}

export const computeNextBackoffUntilMs = (
  nextIgnoredStreak: number,
  nowMs: number
): number => {
  if (nextIgnoredStreak >= OPERATOR_TRIAGE_STREAK_DOWNGRADE_AT && nowMs >= 0) {
    return nowMs + OPERATOR_TRIAGE_BACKOFF_WINDOW_MS
  }
  return 0
}

export interface TriageStage0Input {
  readonly isExplicitMention: boolean
  readonly ambientActive: boolean
  readonly isOwnBot: boolean
  readonly isSuppressed: boolean
  readonly budgetOk: boolean
  readonly cooldownOk: boolean
  readonly postsLastHour: number
  readonly postsLast24h: number
}

export interface TriageStage0Result {
  readonly admitted: boolean
  readonly explicitBypass: boolean
  readonly denialReason: TriageStage0DenialReason | null
}

export const evaluateTriageStage0 = (input: TriageStage0Input): TriageStage0Result => {
  if (input.isOwnBot) {
    return { admitted: false, explicitBypass: false, denialReason: "own_bot" }
  }
  if (input.isSuppressed) {
    return { admitted: false, explicitBypass: false, denialReason: "suppressed" }
  }
  if (!input.budgetOk) {
    return { admitted: false, explicitBypass: false, denialReason: "budget_exceeded" }
  }
  if (input.isExplicitMention) {
    return { admitted: true, explicitBypass: true, denialReason: null }
  }
  if (!input.ambientActive) {
    return { admitted: false, explicitBypass: false, denialReason: "ambient_inactive" }
  }
  if (!input.cooldownOk) {
    return { admitted: false, explicitBypass: false, denialReason: "cooldown_active" }
  }
  if (input.postsLastHour >= OPERATOR_TRIAGE_MAX_POSTS_PER_HOUR) {
    return { admitted: false, explicitBypass: false, denialReason: "hourly_cap_reached" }
  }
  if (input.postsLast24h >= OPERATOR_TRIAGE_MAX_POSTS_PER_24H) {
    return { admitted: false, explicitBypass: false, denialReason: "daily_cap_reached" }
  }
  return { admitted: true, explicitBypass: false, denialReason: null }
}

export interface TriageStage2Input {
  readonly pMissionImpact: number
  readonly pInterjectNow: number
  readonly effectiveThreshold: number
  readonly impactMinThreshold?: number | undefined
  readonly urgentOverrideThreshold?: number | undefined
  readonly recommendedMode: AmbientTriageMode
  readonly internalActionUseful: boolean
  readonly backoffInternalOnly: boolean
  readonly postsLastHour: number
  readonly postsLast24h: number
  readonly isExplicitMention: boolean
}

export interface TriageStage2Result {
  readonly finalMode: AmbientTriageMode
  readonly downgradedByBackoff: boolean
  readonly downgradedByRateCap: boolean
}

export const evaluateTriageStage2Route = (input: TriageStage2Input): TriageStage2Result => {
  if (input.isExplicitMention) {
    return {
      finalMode:
        input.recommendedMode === "ESCALATE_INTERACTION"
          ? "ESCALATE_INTERACTION"
          : "PROPOSE_IN_THREAD",
      downgradedByBackoff: false,
      downgradedByRateCap: false
    }
  }

  const pImpactBps = probabilityToBps(input.pMissionImpact)
  const pInterjectBps = probabilityToBps(input.pInterjectNow)
  const effThresholdBps = probabilityToBps(input.effectiveThreshold)
  const impactFloorBps =
    input.impactMinThreshold !== undefined
      ? clampImpactFloorBps(probabilityToBps(input.impactMinThreshold))
      : OPERATOR_TRIAGE_IMPACT_FLOOR_BPS
  const urgentOverrideBps =
    input.urgentOverrideThreshold !== undefined
      ? clampUrgentOverrideBps(probabilityToBps(input.urgentOverrideThreshold))
      : OPERATOR_TRIAGE_DEFAULT_URGENT_OVERRIDE_BPS

  if (pImpactBps < impactFloorBps) {
    return {
      finalMode: "SILENT_ABSORB",
      downgradedByBackoff: false,
      downgradedByRateCap: false
    }
  }

  const rateCapReached =
    input.postsLastHour >= OPERATOR_TRIAGE_MAX_POSTS_PER_HOUR ||
    input.postsLast24h >= OPERATOR_TRIAGE_MAX_POSTS_PER_24H
  const wantsPublic =
    input.recommendedMode === "PROPOSE_IN_THREAD" ||
    input.recommendedMode === "ESCALATE_INTERACTION"

  const capsOk = !input.backoffInternalOnly && !rateCapReached
  if (
    capsOk &&
    input.recommendedMode === "ESCALATE_INTERACTION" &&
    pInterjectBps >= urgentOverrideBps
  ) {
    return {
      finalMode: "ESCALATE_INTERACTION",
      downgradedByBackoff: false,
      downgradedByRateCap: false
    }
  }

  const canPost = capsOk && pInterjectBps >= effThresholdBps

  if (canPost) {
    return {
      finalMode: input.recommendedMode,
      downgradedByBackoff: false,
      downgradedByRateCap: false
    }
  }

  if (input.backoffInternalOnly) {
    const mode: AmbientTriageMode =
      input.internalActionUseful || input.recommendedMode !== "SILENT_ABSORB"
        ? "SILENT_ACT_INTERNAL"
        : "SILENT_ABSORB"
    return {
      finalMode: mode,
      downgradedByBackoff: wantsPublic,
      downgradedByRateCap: false
    }
  }

  if (input.internalActionUseful || input.recommendedMode === "SILENT_ACT_INTERNAL") {
    return {
      finalMode: "SILENT_ACT_INTERNAL",
      downgradedByBackoff: false,
      downgradedByRateCap: rateCapReached && wantsPublic
    }
  }

  return {
    finalMode: "SILENT_ABSORB",
    downgradedByBackoff: false,
    downgradedByRateCap: rateCapReached && wantsPublic
  }
}
