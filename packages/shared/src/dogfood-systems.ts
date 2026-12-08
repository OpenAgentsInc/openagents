/**
 * Shared `#authority` mirror (`runtime/cloud/dogfood-refinery-policy.coax`) and types
 * for Dogfood Wave P2 (#14498):
 *   - System A: Two-Hop Cloud Change & Release Refinery (`openagents.dogfood.refinery_*`)
 *   - System B: Deploy-Triggered Repository Books & Docs Maintainer (`openagents.dogfood.docs_*`)
 */

export type RefineryMergeDecision =
  | "admit"
  | "refuse_cutoff"
  | "refuse_spec_drift"
  | "refuse_hop1_privileged"
  | "refuse_unverified"
  | "refuse_self_review"

export type PostDeployVerdict = "healthy" | "degraded_warn" | "rollback_required"

export type DocsMaintainerDecision =
  | "noop_zero_tokens"
  | "auto_propose_patch"
  | "ask_maintainer_interaction"

export const admitRefineryMergeHop = (params: {
  readonly cutoffTripped: boolean
  readonly specHashesMatch: boolean
  readonly hop1HadPushSecret: boolean
  readonly hop1VerifyPassed: boolean
  readonly independentReviewPassed: boolean
  readonly reviewerSameAsAuthor: boolean
}): RefineryMergeDecision => {
  if (params.cutoffTripped) return "refuse_cutoff"
  if (!params.specHashesMatch) return "refuse_spec_drift"
  if (params.hop1HadPushSecret) return "refuse_hop1_privileged"
  if (!params.hop1VerifyPassed) return "refuse_unverified"
  if (!params.independentReviewPassed || params.reviewerSameAsAuthor) {
    return "refuse_self_review"
  }
  return "admit"
}

export const evaluatePostDeployVerdict = (params: {
  readonly p95Ms: number
  readonly baselineP95Ms: number
  readonly rate5xxBps: number
}): PostDeployVerdict => {
  if (
    params.rate5xxBps >= 500 ||
    (params.baselineP95Ms > 0 && params.p95Ms > params.baselineP95Ms * 3)
  ) {
    return "rollback_required"
  }
  if (
    params.rate5xxBps >= 100 ||
    (params.baselineP95Ms > 0 && params.p95Ms > params.baselineP95Ms * 2)
  ) {
    return "degraded_warn"
  }
  return "healthy"
}

export const evaluateDocsMaintainerPreflight = (params: {
  readonly treeHashesEqual: boolean
  readonly touchedWatchedFiles: number
  readonly bookCheckFailed: boolean
  readonly ambiguityBps: number
}): DocsMaintainerDecision => {
  if (!params.bookCheckFailed && (params.treeHashesEqual || params.touchedWatchedFiles <= 0)) {
    return "noop_zero_tokens"
  }
  if (params.bookCheckFailed || params.ambiguityBps >= 5_000) {
    return "ask_maintainer_interaction"
  }
  return "auto_propose_patch"
}

/**
 * Mirrors `#authority` `runtime/cloud/dogfood-reliability-policy.coax` (#14531).
 */
export type FleetNodeHealthClassification =
  | "healthy"
  | "degraded"
  | "quarantine_node"
  | "escalate_incident"

export type IncidentPageDecision = "suppress" | "escalate"

export type AtifFrictionVerdict = "pass" | "warn" | "regression_alert"

export const ATIF_BREACH_REWORK = 1
export const ATIF_BREACH_TOOL_FAIL = 2
export const ATIF_BREACH_EMPTY_REPLY = 4
export const ATIF_BREACH_POLLING = 8
export const ATIF_BREACH_COST = 16

export const classifyFleetNodeHealth = (params: {
  readonly heartbeatAgeSeconds: number
  readonly consecutiveProbeFailures: number
  readonly diskFreeMib: number
  readonly errorRateBps: number
}): FleetNodeHealthClassification => {
  if (
    params.heartbeatAgeSeconds >= 1_800 ||
    params.consecutiveProbeFailures >= 5 ||
    params.diskFreeMib < 512 ||
    params.errorRateBps >= 2_500
  ) {
    return "escalate_incident"
  }
  if (
    params.heartbeatAgeSeconds >= 900 ||
    params.consecutiveProbeFailures >= 3 ||
    params.diskFreeMib < 2_048 ||
    params.errorRateBps >= 1_000
  ) {
    return "quarantine_node"
  }
  if (
    params.heartbeatAgeSeconds >= 300 ||
    params.consecutiveProbeFailures >= 1 ||
    params.diskFreeMib < 4_096 ||
    params.errorRateBps >= 250
  ) {
    return "degraded"
  }
  return "healthy"
}

export const shouldPageReliabilityIncident = (params: {
  readonly hasPriorIncident: boolean
  readonly lastIncidentEpochSeconds: number
  readonly nowEpochSeconds: number
  readonly cooldownSeconds: number
  readonly severityUpgraded: boolean
}): IncidentPageDecision => {
  if (
    !params.hasPriorIncident ||
    params.severityUpgraded ||
    params.cooldownSeconds <= 0
  ) {
    return "escalate"
  }
  if (params.nowEpochSeconds - params.lastIncidentEpochSeconds >= params.cooldownSeconds) {
    return "escalate"
  }
  return "suppress"
}

export const computeAtifBreachMask = (params: {
  readonly reworkRateBps: number
  readonly baselineReworkBps: number
  readonly toolFailureRateBps: number
  readonly baselineToolFailureBps: number
  readonly emptyReplyCount: number
  readonly pollingLoopCount: number
  readonly medianUsdMicros: number
  readonly baselineUsdMicros: number
}): number => {
  let mask = 0
  if (
    params.reworkRateBps >= 2_500 ||
    (params.baselineReworkBps > 0 && params.reworkRateBps > params.baselineReworkBps + 500)
  ) {
    mask |= ATIF_BREACH_REWORK
  }
  if (
    params.toolFailureRateBps >= 1_500 ||
    (params.baselineToolFailureBps > 0 &&
      params.toolFailureRateBps > params.baselineToolFailureBps + 400)
  ) {
    mask |= ATIF_BREACH_TOOL_FAIL
  }
  if (params.emptyReplyCount > 0) {
    mask |= ATIF_BREACH_EMPTY_REPLY
  }
  if (params.pollingLoopCount > 0) {
    mask |= ATIF_BREACH_POLLING
  }
  if (params.baselineUsdMicros > 0 && params.medianUsdMicros > params.baselineUsdMicros * 2) {
    mask |= ATIF_BREACH_COST
  }
  return mask
}

export const evaluateAtifFrictionVerdict = (breachMask: number): AtifFrictionVerdict => {
  if (breachMask === 0) return "pass"
  if ((breachMask & (ATIF_BREACH_EMPTY_REPLY | ATIF_BREACH_POLLING)) !== 0) {
    return "regression_alert"
  }
  if (
    (breachMask & ATIF_BREACH_REWORK) !== 0 &&
    (breachMask & ATIF_BREACH_TOOL_FAIL) !== 0
  ) {
    return "regression_alert"
  }
  return "warn"
}

export const decodeAtifBreachReasons = (breachMask: number): ReadonlyArray<string> => {
  const reasons: Array<string> = []
  if ((breachMask & ATIF_BREACH_REWORK) !== 0) reasons.push("rework_rate_exceeded")
  if ((breachMask & ATIF_BREACH_TOOL_FAIL) !== 0) reasons.push("tool_failure_rate_exceeded")
  if ((breachMask & ATIF_BREACH_EMPTY_REPLY) !== 0) reasons.push("empty_reply_detected")
  if ((breachMask & ATIF_BREACH_POLLING) !== 0) reasons.push("polling_loop_detected")
  if ((breachMask & ATIF_BREACH_COST) !== 0) reasons.push("median_usd_cost_doubled")
  return reasons
}

/**
 * Mirrors `#authority` `runtime/cloud/dogfood-support-policy.coax` (#14532).
 */
export const SUPPORT_MAX_BODY_BYTES = 65_536
export const SUPPORT_MAX_CONSECUTIVE_AUTO_REPLIES = 6
export const SUPPORT_MIN_AUTO_CONFIDENCE_BPS = 8_000

export type SupportInboundAdmission =
  | "admit"
  | "dedupe_cached"
  | "reject_bot_self"
  | "reject_empty_or_oversize"
  | "loop_cap_escalate"

export type SupportResponseRoute = "auto_reply" | "escalate_human"

export type SupportPlaybookDistillDecision =
  | "admit"
  | "noop_none_resolved"
  | "conflict_revision"

export const admitSupportInboundDelivery = (params: {
  readonly isDuplicateReceipt: boolean
  readonly isBotSelf: boolean
  readonly bodyBytes: number
  readonly consecutiveAutoReplies: number
}): SupportInboundAdmission => {
  if (params.isDuplicateReceipt) return "dedupe_cached"
  if (params.isBotSelf) return "reject_bot_self"
  if (params.bodyBytes < 1 || params.bodyBytes > SUPPORT_MAX_BODY_BYTES) {
    return "reject_empty_or_oversize"
  }
  if (params.consecutiveAutoReplies >= SUPPORT_MAX_CONSECUTIVE_AUTO_REPLIES) {
    return "loop_cap_escalate"
  }
  return "admit"
}

export const routeSupportResponseDecision = (params: {
  readonly confidenceBps: number
  readonly billingOrAccountMutation: boolean
  readonly securitySensitive: boolean
  readonly cutoffAllow: boolean
}): SupportResponseRoute => {
  if (
    params.confidenceBps >= SUPPORT_MIN_AUTO_CONFIDENCE_BPS &&
    !params.billingOrAccountMutation &&
    !params.securitySensitive &&
    params.cutoffAllow
  ) {
    return "auto_reply"
  }
  return "escalate_human"
}

export const admitSupportPlaybookDistill = (params: {
  readonly resolvedVerifiedSinceLast: number
  readonly expectedRevision?: number | null | undefined
  readonly currentRevision: number
}): SupportPlaybookDistillDecision => {
  const expected =
    typeof params.expectedRevision === "number" && Number.isInteger(params.expectedRevision)
      ? params.expectedRevision
      : -1
  if (expected >= 0 && expected !== params.currentRevision) {
    return "conflict_revision"
  }
  if (params.resolvedVerifiedSinceLast < 1) {
    return "noop_none_resolved"
  }
  return "admit"
}
