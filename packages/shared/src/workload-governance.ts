/**
 * Workload Governance, Runtime `forbid` Policies, Accountless Scoped Collaborator Keys
 * (`oa_collab1`), `protected` Holdout Visibility, and `k-of-n` Stored-Operation Approval
 * Replay Schemas & Pure Policy Helpers (#14468).
 *
 * Mirrors `#authority` `runtime/cloud/workload-boundary-policy.coax` (`91/91` mutants killed).
 */
import { Schema } from "effect"
import { ActionEffectKindSchema, ActionScopeKindSchema } from "./action-catalog.ts"

export const WB_MAX_WORKLOAD_TTL_SECONDS = 300
export const WB_MIN_APPROVAL_TTL_SECONDS = 60
export const WB_MAX_APPROVAL_TTL_SECONDS = 604_800
export const WB_MAX_REVIEWERS = 100
export const WB_MAX_RESUME_REQUESTS = 8
export const COLLAB_CREDENTIAL_PREFIX = "oa_collab1"

export const RESOURCE_VISIBILITY_MODES = ["workspace", "protected"] as const
export const ResourceVisibilitySchema = Schema.Literals(RESOURCE_VISIBILITY_MODES)
export type ResourceVisibility = typeof ResourceVisibilitySchema.Type

export const ACCESS_REQUEST_STATES = [
  "pending",
  "approved",
  "denied",
  "cancelled",
  "expired",
  "consumed"
] as const
export const AccessRequestStateSchema = Schema.Literals(ACCESS_REQUEST_STATES)
export type AccessRequestState = typeof AccessRequestStateSchema.Type

export type WorkloadAuthDecisionKind =
  | "allow"
  | "deny_forbid"
  | "deny_principal_boundary"
  | "deny_credential_boundary"
  | "deny_protected_visibility"
  | "deny_no_permit"
  | "approval_required"

/**
 * Mirrors `runtime/cloud/workload-boundary-policy.coax` `wb_authorize_action`.
 */
export const evaluateWorkloadAuthorization = (params: {
  readonly hasPermit: boolean
  readonly hasForbidMatch: boolean
  readonly satisfiesPrincipalBoundary: boolean
  readonly satisfiesCredentialBoundary: boolean
  readonly isProtectedResource: boolean
  readonly isResourceOwner: boolean
  readonly hasOwnerExplicitGrant: boolean
  readonly requiresApproval: boolean
  readonly bypassApprovalOnResume: boolean
}): WorkloadAuthDecisionKind => {
  if (params.hasForbidMatch) return "deny_forbid"
  if (!params.satisfiesPrincipalBoundary) return "deny_principal_boundary"
  if (!params.satisfiesCredentialBoundary) return "deny_credential_boundary"
  if (
    params.isProtectedResource &&
    !params.isResourceOwner &&
    !params.hasOwnerExplicitGrant
  ) {
    return "deny_protected_visibility"
  }
  if (!params.hasPermit) return "deny_no_permit"
  if (params.requiresApproval && !params.bypassApprovalOnResume) {
    return "approval_required"
  }
  return "allow"
}

/**
 * Mirrors `runtime/cloud/workload-boundary-policy.coax` `wb_workload_token_ttl_valid`.
 */
export const isWorkloadTokenTtlValid = (ttlSeconds: number): boolean =>
  Number.isInteger(ttlSeconds) &&
  ttlSeconds >= 1 &&
  ttlSeconds <= WB_MAX_WORKLOAD_TTL_SECONDS

/**
 * Mirrors `runtime/cloud/workload-boundary-policy.coax` `wb_collab_credential_admit`.
 */
export const admitCollaboratorCredential = (params: {
  readonly revoked: boolean
  readonly nowMs: number
  readonly expiresAtMs: number
  readonly hasScopeBinding: boolean
  readonly allowedActionCount: number
}): boolean =>
  !params.revoked &&
  params.nowMs > 0 &&
  params.expiresAtMs > params.nowMs &&
  params.hasScopeBinding &&
  params.allowedActionCount >= 1

/**
 * Mirrors `runtime/cloud/workload-boundary-policy.coax` `wb_approval_profile_valid`.
 */
export const isApprovalProfileValid = (params: {
  readonly reviewerCount: number
  readonly approvalsRequired: number
  readonly ttlSeconds: number
}): boolean =>
  Number.isInteger(params.reviewerCount) &&
  params.reviewerCount >= 1 &&
  params.reviewerCount <= WB_MAX_REVIEWERS &&
  Number.isInteger(params.approvalsRequired) &&
  params.approvalsRequired >= 1 &&
  params.approvalsRequired <= params.reviewerCount &&
  Number.isInteger(params.ttlSeconds) &&
  params.ttlSeconds >= WB_MIN_APPROVAL_TTL_SECONDS &&
  params.ttlSeconds <= WB_MAX_APPROVAL_TTL_SECONDS

export type ReviewVoteTransitionResult =
  | { readonly ok: true; readonly nextState: "pending" | "approved" | "denied" }
  | {
      readonly ok: false
      readonly reason:
        | "invalid_state"
        | "expired"
        | "ineligible"
        | "self_review_forbidden"
        | "duplicate"
    }

/**
 * Mirrors `runtime/cloud/workload-boundary-policy.coax` `wb_review_vote_transition`.
 */
export const evaluateReviewVoteTransition = (params: {
  readonly currentState: AccessRequestState
  readonly nowMs: number
  readonly expiresAtMs: number
  readonly reviewerEligible: boolean
  readonly isSelfReview: boolean
  readonly allowSelfReview: boolean
  readonly alreadyVoted: boolean
  readonly isApproveVote: boolean
  readonly rejectOnAnyDeny: boolean
  readonly priorApproveVotes: number
  readonly approvalsRequired: number
  readonly remainingUnvotedReviewersAfter: number
}): ReviewVoteTransitionResult => {
  if (params.currentState !== "pending") return { ok: false, reason: "invalid_state" }
  if (params.nowMs >= params.expiresAtMs) return { ok: false, reason: "expired" }
  if (!params.reviewerEligible) return { ok: false, reason: "ineligible" }
  if (params.isSelfReview && !params.allowSelfReview) {
    return { ok: false, reason: "self_review_forbidden" }
  }
  if (params.alreadyVoted) return { ok: false, reason: "duplicate" }

  if (params.isApproveVote) {
    return {
      ok: true,
      nextState:
        params.priorApproveVotes + 1 >= params.approvalsRequired ? "approved" : "pending"
    }
  }
  if (params.rejectOnAnyDeny) {
    return { ok: true, nextState: "denied" }
  }
  if (
    params.priorApproveVotes + params.remainingUnvotedReviewersAfter <
    params.approvalsRequired
  ) {
    return { ok: true, nextState: "denied" }
  }
  return { ok: true, nextState: "pending" }
}

/**
 * Mirrors `runtime/cloud/workload-boundary-policy.coax` `wb_resume_admit`.
 */
export const admitAccessRequestResume = (params: {
  readonly requestCount: number
  readonly requiredProfileCount: number
  readonly allApproved: boolean
  readonly anyExpired: boolean
  readonly sameRequestingCredential: boolean
  readonly freshPolicyDecision: WorkloadAuthDecisionKind
}): boolean =>
  Number.isInteger(params.requestCount) &&
  params.requestCount >= 1 &&
  params.requestCount <= WB_MAX_RESUME_REQUESTS &&
  params.requestCount === params.requiredProfileCount &&
  params.allApproved &&
  !params.anyExpired &&
  params.sameRequestingCredential &&
  params.freshPolicyDecision === "allow"

// ---- Wire Schemas ----

export const ServiceAccountRecordSchema = Schema.Struct({
  id: Schema.String,
  scope: ActionScopeKindSchema,
  scope_id: Schema.String,
  display_name: Schema.String,
  description: Schema.String,
  max_effect: ActionEffectKindSchema,
  allowed_actions: Schema.Array(Schema.String),
  allowed_tags: Schema.Array(Schema.String),
  status: Schema.Literals(["active", "revoked"]),
  created_by: Schema.String,
  created_at_ms: Schema.Number
})
export type ServiceAccountRecord = typeof ServiceAccountRecordSchema.Type

export const ScopedCredentialPublicRecordSchema = Schema.Struct({
  credential_id: Schema.String,
  prefix: Schema.String,
  principal_kind: Schema.Literals(["collaborator", "service_account", "workload"]),
  principal_id: Schema.String,
  owner_account_id: Schema.String,
  label: Schema.String,
  scope: ActionScopeKindSchema,
  scope_id: Schema.String,
  max_effect: ActionEffectKindSchema,
  allowed_actions: Schema.Array(Schema.String),
  allowed_tags: Schema.Array(Schema.String),
  rotation_revision: Schema.Number,
  expires_at_ms: Schema.Number,
  revoked_at_ms: Schema.NullOr(Schema.Number),
  created_at_ms: Schema.Number
})
export type ScopedCredentialPublicRecord = typeof ScopedCredentialPublicRecordSchema.Type

export const ForbidPolicyRuleSchema = Schema.Struct({
  policy_id: Schema.String,
  scope: ActionScopeKindSchema,
  scope_id: Schema.String,
  name: Schema.String,
  actions: Schema.Array(Schema.String),
  target_resource_types: Schema.Array(Schema.String),
  target_tags: Schema.Array(Schema.String),
  unless_principal_ids: Schema.Array(Schema.String),
  created_by: Schema.String,
  created_at_ms: Schema.Number
})
export type ForbidPolicyRule = typeof ForbidPolicyRuleSchema.Type

export const ApprovalProfileRecordSchema = Schema.Struct({
  profile_id: Schema.String,
  scope: ActionScopeKindSchema,
  scope_id: Schema.String,
  name: Schema.String,
  reviewers: Schema.Array(Schema.String),
  approvals_required: Schema.Number,
  reject_on_any_deny: Schema.Boolean,
  allow_self_review: Schema.Boolean,
  ttl_seconds: Schema.Number,
  gated_actions: Schema.Array(Schema.String),
  revision: Schema.Number,
  created_at_ms: Schema.Number,
  updated_at_ms: Schema.Number
})
export type ApprovalProfileRecord = typeof ApprovalProfileRecordSchema.Type

export const AccessRequestRecordSchema = Schema.Struct({
  request_id: Schema.String,
  evaluation_id: Schema.String,
  profile_id: Schema.String,
  scope: ActionScopeKindSchema,
  scope_id: Schema.String,
  action: Schema.String,
  state: AccessRequestStateSchema,
  approvals_required: Schema.Number,
  approve_count: Schema.Number,
  deny_count: Schema.Number,
  expires_at_ms: Schema.Number,
  interaction_id: Schema.NullOr(Schema.String),
  created_at_ms: Schema.Number,
  updated_at_ms: Schema.Number
})
export type AccessRequestRecord = typeof AccessRequestRecordSchema.Type
