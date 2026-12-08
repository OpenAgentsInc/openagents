import { createHash, timingSafeEqual } from "node:crypto"
import {
  type ActionEffectKind,
  type ActionInvokeRequest,
  type ActionScopeKind,
  effectSatisfies
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type AccessRequestRecord,
  type AccessRequestState,
  admitCollaboratorCredential,
  type ApprovalProfileRecord,
  COLLAB_CREDENTIAL_PREFIX,
  evaluateWorkloadAuthorization,
  type ForbidPolicyRule,
  type ScopedCredentialPublicRecord,
  type ServiceAccountRecord
} from "@openagentsinc/shared/workload-governance.ts"
import type { ActionCallerContext } from "./actionInvokeTypes.ts"
import type { ActionInvokeServiceApi } from "./ActionInvokeService.ts"
import {
  PersistedMap,
  PersistedSet,
  type SubstratePersistenceAdapter
} from "./substrateSqliteStore.ts"

export interface StoredCredentialDoc {
  readonly credentialId: string
  secretSha256Hex: string
  readonly principalKind: "collaborator" | "service_account" | "workload"
  readonly principalId: string
  readonly ownerAccountId: string
  readonly label: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly maxEffect: ActionEffectKind
  readonly allowedActions: ReadonlyArray<string>
  readonly allowedTags: ReadonlyArray<string>
  rotationRevision: number
  readonly expiresAtMs: number
  revokedAtMs: number | null
  readonly createdAtMs: number
}

export interface StoredApprovalProfileDoc {
  readonly profileId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  name: string
  reviewers: ReadonlyArray<string>
  approvalsRequired: number
  rejectOnAnyDeny: boolean
  allowSelfReview: boolean
  ttlSeconds: number
  gatedActions: ReadonlyArray<string>
  revision: number
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface StoredEvaluationDoc {
  readonly evaluationId: string
  readonly callerCredentialKey: string
  readonly callerAccountId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly request: ActionInvokeRequest
  readonly profileIds: ReadonlyArray<string>
  requestsCreated: boolean
  readonly createdAtMs: number
}

export interface StoredAccessRequestDoc {
  readonly requestId: string
  readonly evaluationId: string
  readonly profileSnapshot: StoredApprovalProfileDoc
  readonly callerCredentialKey: string
  readonly callerAccountId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly action: string
  state: AccessRequestState
  readonly votes: Map<string, "approve" | "deny">
  readonly expiresAtMs: number
  interactionId: string | null
  readonly createdAtMs: number
  updatedAtMs: number
}

export const sha256Hex = (raw: string): string =>
  createHash("sha256").update(raw, "utf8").digest("hex")

export const safeCompareHex = (aHex: string, bHex: string): boolean => {
  if (aHex.length !== bHex.length) return false
  return timingSafeEqual(Buffer.from(aHex, "hex"), Buffer.from(bHex, "hex"))
}

export const callerCredentialKeyOf = (caller: ActionCallerContext): string =>
  caller.credentialId ? `cred:${caller.credentialId}` : `acct:${caller.accountId}`

export const matchesActionPattern = (
  patterns: ReadonlyArray<string>,
  actionName: string
): boolean =>
  patterns.some((pat) =>
    pat === "*" ||
    (pat.endsWith(".*") ? actionName.startsWith(pat.slice(0, -1)) : pat === actionName)
  )

export const parseStringArray = (
  raw: unknown,
  fallback: ReadonlyArray<string> = []
): ReadonlyArray<string> =>
  Array.isArray(raw)
    ? raw
        .filter((x): x is string => typeof x === "string")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : fallback

export const parseEffectKind = (
  raw: unknown,
  fallback: ActionEffectKind = "use"
): ActionEffectKind =>
  raw === "view" ||
  raw === "read" ||
  raw === "use" ||
  raw === "write" ||
  raw === "create" ||
  raw === "manage" ||
  raw === "grant"
    ? raw
    : fallback

export const toPublicCredential = (doc: StoredCredentialDoc): ScopedCredentialPublicRecord => ({
  credential_id: doc.credentialId,
  prefix: COLLAB_CREDENTIAL_PREFIX,
  principal_kind: doc.principalKind,
  principal_id: doc.principalId,
  owner_account_id: doc.ownerAccountId,
  label: doc.label,
  scope: doc.scope,
  scope_id: doc.scopeId,
  max_effect: doc.maxEffect,
  allowed_actions: [...doc.allowedActions],
  allowed_tags: [...doc.allowedTags],
  rotation_revision: doc.rotationRevision,
  expires_at_ms: doc.expiresAtMs,
  revoked_at_ms: doc.revokedAtMs,
  created_at_ms: doc.createdAtMs
})

export const toPublicProfile = (doc: StoredApprovalProfileDoc): ApprovalProfileRecord => ({
  profile_id: doc.profileId,
  scope: doc.scope,
  scope_id: doc.scopeId,
  name: doc.name,
  reviewers: [...doc.reviewers],
  approvals_required: doc.approvalsRequired,
  reject_on_any_deny: doc.rejectOnAnyDeny,
  allow_self_review: doc.allowSelfReview,
  ttl_seconds: doc.ttlSeconds,
  gated_actions: [...doc.gatedActions],
  revision: doc.revision,
  created_at_ms: doc.createdAtMs,
  updated_at_ms: doc.updatedAtMs
})

export const toPublicAccessRequest = (doc: StoredAccessRequestDoc): AccessRequestRecord => {
  let approveCount = 0
  let denyCount = 0
  for (const v of doc.votes.values()) {
    if (v === "approve") approveCount += 1
    else denyCount += 1
  }
  return {
    request_id: doc.requestId,
    evaluation_id: doc.evaluationId,
    profile_id: doc.profileSnapshot.profileId,
    scope: doc.scope,
    scope_id: doc.scopeId,
    action: doc.action,
    state: doc.state,
    approvals_required: doc.profileSnapshot.approvalsRequired,
    approve_count: approveCount,
    deny_count: denyCount,
    expires_at_ms: doc.expiresAtMs,
    interaction_id: doc.interactionId,
    created_at_ms: doc.createdAtMs,
    updated_at_ms: doc.updatedAtMs
  }
}

export const makeWorkloadGovernanceStore = (
  actionInvoke: ActionInvokeServiceApi,
  persistence?: SubstratePersistenceAdapter | undefined
) => {
  const persist = persistence ?? actionInvoke.persistence
  const serviceAccounts = new PersistedMap<ServiceAccountRecord & { status: "active" | "revoked" }>(
    persist,
    "workload.service_accounts"
  )
  const credentials = new PersistedMap<StoredCredentialDoc>(persist, "workload.credentials")
  const forbidPolicies = new PersistedMap<ForbidPolicyRule>(persist, "workload.forbid_policies")
  const protectedOwnerGrants = new PersistedSet(persist, "workload.protected_grants")
  const approvalProfiles = new PersistedMap<StoredApprovalProfileDoc>(
    persist,
    "workload.approval_profiles"
  )
  const savedEvaluations = new PersistedMap<StoredEvaluationDoc>(persist, "workload.evaluations")
  const accessRequests = new PersistedMap<StoredAccessRequestDoc>(
    persist,
    "workload.access_requests",
    {
      serialize: (doc) => ({
        ...doc,
        votes: Object.fromEntries(doc.votes.entries())
      }),
      deserialize: (raw: any): StoredAccessRequestDoc => ({
        ...raw,
        votes: new Map(
          raw?.votes && typeof raw.votes === "object" ? Object.entries(raw.votes) : []
        )
      })
    }
  )

  const resolveCollaboratorSync = (
    rawBearerToken: string,
    nowMs: number,
    origin: string
  ): ActionCallerContext | null => {
    const trimmed = rawBearerToken.trim()
    if (!trimmed.startsWith(`${COLLAB_CREDENTIAL_PREFIX}.`)) return null
    const parts = trimmed.split(".")
    if (parts.length !== 3) return null
    const credId = parts[1] ?? ""
    const secretPart = parts[2] ?? ""
    if (credId.length === 0 || secretPart.length === 0) return null
    const stored = credentials.get(credId)
    if (!stored) return null
    if (!safeCompareHex(sha256Hex(secretPart), stored.secretSha256Hex)) return null

    if (stored.principalKind === "service_account") {
      const sa = serviceAccounts.get(stored.principalId)
      if (!sa || sa.status !== "active") return null
    }

    if (
      !admitCollaboratorCredential({
        revoked: stored.revokedAtMs !== null,
        nowMs,
        expiresAtMs: stored.expiresAtMs,
        hasScopeBinding: stored.scopeId.length > 0,
        allowedActionCount: stored.allowedActions.length
      })
    ) {
      return null
    }

    const canWrite = effectSatisfies(stored.maxEffect, "use")
    return {
      accountId: stored.principalId,
      kind: stored.principalKind === "workload" ? "workload" : "service_account",
      label: stored.label,
      sessionId: `ses_cred_${stored.credentialId}`,
      scopes: canWrite ? ["mcp:read", "mcp:write"] : ["mcp:read"],
      origin,
      credentialId: stored.credentialId,
      maxEffect: stored.maxEffect,
      allowedActions: stored.allowedActions,
      ...(stored.allowedTags.length > 0 ? { allowedTags: stored.allowedTags } : {}),
      pinnedScope: { scope: stored.scope, scopeId: stored.scopeId }
    }
  }

  const evaluateCallConditions = (params: {
    readonly caller: ActionCallerContext
    readonly actionName: string
    readonly actionEffect: ActionEffectKind
    readonly input: Readonly<Record<string, unknown>>
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly bypassApprovalOnResume: boolean
  }) => {
    const { caller, actionName, actionEffect, input, scope, scopeId, bypassApprovalOnResume } =
      params
    const targetType =
      typeof input["resource_type"] === "string" ? input["resource_type"].trim() : undefined
    const targetId =
      typeof input["resource_id"] === "string"
        ? input["resource_id"].trim()
        : typeof input["id"] === "string"
          ? input["id"].trim()
          : undefined
    const targetTags =
      targetType && targetId
        ? actionInvoke.getResourceTags(scope, scopeId, targetType, targetId)
        : []

    let hasForbidMatch = false
    for (const rule of forbidPolicies.values()) {
      if (rule.scope !== scope || rule.scope_id !== scopeId) continue
      if (rule.unless_principal_ids.includes(caller.accountId)) continue
      if (!matchesActionPattern(rule.actions, actionName)) continue
      if (
        rule.target_resource_types.length > 0 &&
        (!targetType || !rule.target_resource_types.includes(targetType))
      ) {
        continue
      }
      if (rule.target_tags.length > 0 && !rule.target_tags.some((t) => targetTags.includes(t))) {
        continue
      }
      hasForbidMatch = true
      break
    }

    let satisfiesPrincipalBoundary = true
    const sa = serviceAccounts.get(caller.accountId)
    if (sa) {
      if (
        sa.status !== "active" ||
        !effectSatisfies(sa.max_effect, actionEffect) ||
        !matchesActionPattern(sa.allowed_actions, actionName)
      ) {
        satisfiesPrincipalBoundary = false
      }
      if (sa.allowed_tags.length > 0 && targetType && targetId) {
        if (!targetTags.some((t) => sa.allowed_tags.includes(t))) {
          satisfiesPrincipalBoundary = false
        }
      }
    }

    const satisfiesCredentialBoundary =
      (caller.maxEffect === undefined || effectSatisfies(caller.maxEffect, actionEffect)) &&
      (caller.allowedActions === undefined ||
        caller.allowedActions.length === 0 ||
        matchesActionPattern(caller.allowedActions, actionName))

    let isProtectedResource = false
    let isResourceOwner = false
    let hasOwnerExplicitGrant = false
    if (targetType && targetId) {
      const meta = actionInvoke.getProtectedResourceMeta(scope, scopeId, targetType, targetId)
      if (meta && meta.visibility === "protected") {
        isProtectedResource = true
        isResourceOwner = meta.ownerAccountId === caller.accountId
        hasOwnerExplicitGrant = protectedOwnerGrants.has(
          `${scope}:${scopeId}:${targetType}:${targetId}:${caller.accountId}`
        )
      }
    }

    const matchedProfileIds: Array<string> = []
    for (const prof of approvalProfiles.values()) {
      if (prof.scope !== scope || prof.scopeId !== scopeId) continue
      if (matchesActionPattern(prof.gatedActions, actionName)) {
        matchedProfileIds.push(prof.profileId)
      }
    }

    const hasPermit =
      actionEffect === "view" ||
      actionEffect === "read" ||
      caller.scopes.length === 0 ||
      caller.scopes.includes("mcp:write")

    const decisionKind = evaluateWorkloadAuthorization({
      hasPermit,
      hasForbidMatch,
      satisfiesPrincipalBoundary,
      satisfiesCredentialBoundary,
      isProtectedResource,
      isResourceOwner,
      hasOwnerExplicitGrant,
      requiresApproval: matchedProfileIds.length > 0,
      bypassApprovalOnResume
    })

    return { decisionKind, matchedProfileIds }
  }

  return {
    serviceAccounts,
    credentials,
    forbidPolicies,
    protectedOwnerGrants,
    approvalProfiles,
    savedEvaluations,
    accessRequests,
    resolveCollaboratorSync,
    evaluateCallConditions
  }
}
