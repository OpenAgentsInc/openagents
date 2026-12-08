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
