import { Schema } from "effect"
import { MAX_OPERATOR_HANDOFF_DEPTH } from "./operator-roles.ts"

export const OperatorTriggerKind = Schema.Literals([
  "explicit_user_request",
  "ambient_channel",
  "scheduled_cron",
  "inbound_email",
  "operator_handoff"
])
export type OperatorTriggerKind = typeof OperatorTriggerKind.Type

export const OperatorExecutionPrincipal = Schema.Literals([
  "service_account",
  "requester_personal_oauth"
])
export type OperatorExecutionPrincipal = typeof OperatorExecutionPrincipal.Type

export const OperatorActionBlastRadius = Schema.Literals([
  "read_only",
  "internal_write",
  "external_world_write",
  "high_stakes_people_or_infra"
])
export type OperatorActionBlastRadius = typeof OperatorActionBlastRadius.Type

export const OperatorPolicyVerdictKind = Schema.Literals([
  "admit",
  "require_approval",
  "deny"
])
export type OperatorPolicyVerdictKind = typeof OperatorPolicyVerdictKind.Type

export const OperatorPolicyReasonCode = Schema.Literals([
  "admitted",
  "personal_oauth_forbidden_for_trigger_or_taint",
  "first_use_tool_consent",
  "tainted_session_requires_internal_human_signoff",
  "mandatory_authorized_human_review"
])
export type OperatorPolicyReasonCode = typeof OperatorPolicyReasonCode.Type

export const OperatorHandoffReasonCode = Schema.Literals([
  "admitted",
  "handoff_invalid_depth",
  "handoff_depth_exceeded",
  "handoff_self_loop",
  "handoff_cycle_detected",
  "handoff_empty_operator_id"
])
export type OperatorHandoffReasonCode = typeof OperatorHandoffReasonCode.Type

export class OperatorIdentityPolicyError extends Schema.TaggedError<OperatorIdentityPolicyError>()(
  "OperatorIdentityPolicyError",
  {
    code: Schema.Literals([
      "personal_oauth_forbidden_for_trigger_or_taint",
      "first_use_tool_consent",
      "tainted_session_requires_internal_human_signoff",
      "mandatory_authorized_human_review",
      "handoff_invalid_depth",
      "handoff_depth_exceeded",
      "handoff_self_loop",
      "handoff_cycle_detected",
      "handoff_empty_operator_id"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

export const OperatorIdentityPolicyInput = Schema.Struct({
  triggerKind: OperatorTriggerKind,
  requesterAccountId: Schema.NullOr(Schema.String),
  tokenOwnerAccountId: Schema.NullOr(Schema.String),
  requestedPrincipal: OperatorExecutionPrincipal,
  sessionTainted: Schema.Boolean,
  allowPersonalConn: Schema.Boolean,
  toolPreviouslyApprovedForOperator: Schema.Boolean,
  actionBlastRadius: OperatorActionBlastRadius
})
export type OperatorIdentityPolicyInput = typeof OperatorIdentityPolicyInput.Type

export const OperatorIdentityPolicyVerdict = Schema.Struct({
  decision: OperatorPolicyVerdictKind,
  reason: OperatorPolicyReasonCode,
  effectivePrincipal: OperatorExecutionPrincipal
})
export type OperatorIdentityPolicyVerdict = typeof OperatorIdentityPolicyVerdict.Type

export const OperatorHandoffPolicyInput = Schema.Struct({
  fromOperatorId: Schema.String,
  toOperatorId: Schema.String,
  depth: Schema.Number,
  ancestryIds: Schema.Array(Schema.String),
  senderTainted: Schema.Boolean,
  externalInput: Schema.Boolean
})
export type OperatorHandoffPolicyInput = typeof OperatorHandoffPolicyInput.Type

export const OperatorHandoffPolicyVerdict = Schema.Struct({
  admitted: Schema.Boolean,
  reason: OperatorHandoffReasonCode,
  propagatedTainted: Schema.Boolean
})
export type OperatorHandoffPolicyVerdict = typeof OperatorHandoffPolicyVerdict.Type

const nonEmptyTrimmed = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Pure deterministic principal resolver mirroring `operator_resolve_principal`
 * in `runtime/cloud/operator-identity-policy.coax` (#authority).
 *
 * I1 + I5: Non-explicit triggers (ambient, cron, email, handoff) ALWAYS resolve
 * to `service_account`. Explicit user requests may escalate to
 * `requester_personal_oauth` only when untainted, allowed, and requester === token owner.
 */
export const resolveOperatorPrincipal = (opts: {
  readonly triggerKind: OperatorTriggerKind
  readonly requesterAccountId: string | null
  readonly tokenOwnerAccountId: string | null
  readonly requestedPrincipal: OperatorExecutionPrincipal
  readonly sessionTainted: boolean
  readonly allowPersonalConn: boolean
}): OperatorExecutionPrincipal => {
  if (opts.requestedPrincipal !== "requester_personal_oauth") {
    return "service_account"
  }
  const requester = nonEmptyTrimmed(opts.requesterAccountId)
  const owner = nonEmptyTrimmed(opts.tokenOwnerAccountId)
  if (
    opts.triggerKind === "explicit_user_request" &&
    !opts.sessionTainted &&
    opts.allowPersonalConn &&
    requester !== null &&
    owner !== null &&
    requester === owner
  ) {
    return "requester_personal_oauth"
  }
  return "service_account"
}

/**
 * Pure deterministic dual-identity authorization evaluator mirroring
 * `operator_identity_admit` in `runtime/cloud/operator-identity-policy.coax` (#authority).
 *
 * Enforces fail-closed invariants I1–I5:
 *   I1 Hard Personal-OAuth Isolation
 *   I2 First-Use Tool Consent
 *   I3 Tainted Session Write Strip
 *   I4 High-Stakes People & Destructive Infra Gate
 *   I5 Default Own Identity (SERVICE_ACCOUNT on all non-explicit triggers)
 */
export const evaluateOperatorIdentityPolicy = (
  input: OperatorIdentityPolicyInput
): OperatorIdentityPolicyVerdict => {
  const requester = nonEmptyTrimmed(input.requesterAccountId)
  const owner = nonEmptyTrimmed(input.tokenOwnerAccountId)
  const personalOAuthPermitted =
    input.triggerKind === "explicit_user_request" &&
    !input.sessionTainted &&
    input.allowPersonalConn &&
    requester !== null &&
    owner !== null &&
    requester === owner

  // I1: Hard Personal-OAuth Isolation (DENY takes highest precedence)
  if (input.requestedPrincipal === "requester_personal_oauth" && !personalOAuthPermitted) {
    return {
      decision: "deny",
      reason: "personal_oauth_forbidden_for_trigger_or_taint",
      effectivePrincipal: "service_account"
    }
  }

  const effectivePrincipal: OperatorExecutionPrincipal =
    input.requestedPrincipal === "requester_personal_oauth"
      ? "requester_personal_oauth"
      : "service_account"

  // I4: High-Stakes People & Destructive Infra Gate (AUP Compliance)
  if (input.actionBlastRadius === "high_stakes_people_or_infra") {
    return {
      decision: "require_approval",
      reason: "mandatory_authorized_human_review",
      effectivePrincipal
    }
  }

  // I3: Tainted Session Write Strip
  if (input.sessionTainted && input.actionBlastRadius !== "read_only") {
    return {
      decision: "require_approval",
      reason: "tainted_session_requires_internal_human_signoff",
      effectivePrincipal: "service_account"
    }
  }

  // I2: First-Use Tool Consent
  if (!input.toolPreviouslyApprovedForOperator && input.actionBlastRadius !== "read_only") {
    return {
      decision: "require_approval",
      reason: "first_use_tool_consent",
      effectivePrincipal
    }
  }

  return {
    decision: "admit",
    reason: "admitted",
    effectivePrincipal
  }
}

/**
 * Monotonic taint propagation mirroring `operator_handoff_next_taint` in
 * `runtime/cloud/operator-identity-policy.coax`. Once tainted, always tainted.
 */
export const propagateOperatorHandoffTaint = (
  senderTainted: boolean,
  externalInput: boolean
): boolean => senderTainted || externalInput

/**
 * Pure deterministic multi-Operator handoff evaluator mirroring
 * `operator_handoff_admit` in `runtime/cloud/operator-identity-policy.coax` (#authority).
 *
 * Enforces I5: depth in [1, MAX_OPERATOR_HANDOFF_DEPTH (3)], no self-loop,
 * acyclic ancestry, and monotonic taint propagation.
 */
export const evaluateOperatorHandoffPolicy = (
  input: OperatorHandoffPolicyInput
): OperatorHandoffPolicyVerdict => {
  const propagatedTainted = propagateOperatorHandoffTaint(
    input.senderTainted,
    input.externalInput
  )
  const fromId = input.fromOperatorId.trim()
  const toId = input.toOperatorId.trim()

  if (fromId.length === 0 || toId.length === 0) {
    return {
      admitted: false,
      reason: "handoff_empty_operator_id",
      propagatedTainted
    }
  }
  if (!Number.isInteger(input.depth) || input.depth < 1) {
    return {
      admitted: false,
      reason: "handoff_invalid_depth",
      propagatedTainted
    }
  }
  if (input.depth > MAX_OPERATOR_HANDOFF_DEPTH) {
    return {
      admitted: false,
      reason: "handoff_depth_exceeded",
      propagatedTainted
    }
  }
  if (fromId === toId) {
    return {
      admitted: false,
      reason: "handoff_self_loop",
      propagatedTainted
    }
  }
  const seen = new Set<string>()
  for (const rawAncestor of input.ancestryIds) {
    const ancestor = rawAncestor.trim()
    if (ancestor.length === 0) continue
    if (ancestor === toId || seen.has(ancestor)) {
      return {
        admitted: false,
        reason: "handoff_cycle_detected",
        propagatedTainted
      }
    }
    seen.add(ancestor)
  }

  return {
    admitted: true,
    reason: "admitted",
    propagatedTainted
  }
}
