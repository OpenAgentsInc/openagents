import { randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  type ActionEffectKind,
  type ActionScopeKind,
  admitCasRevision
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type AccessRequestRecord,
  admitAccessRequestResume,
  COLLAB_CREDENTIAL_PREFIX,
  evaluateReviewVoteTransition,
  type ForbidPolicyRule,
  isApprovalProfileValid,
  isWorkloadTokenTtlValid,
  type ServiceAccountRecord
} from "@openagentsinc/shared/workload-governance.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { InteractionService, type InteractionServiceApi } from "./InteractionService.ts"
import type { SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"
import {
  callerCredentialKeyOf,
  makeWorkloadGovernanceStore,
  parseEffectKind,
  parseStringArray,
  sha256Hex,
  type StoredAccessRequestDoc,
  type StoredApprovalProfileDoc,
  type StoredCredentialDoc,
  toPublicAccessRequest,
  toPublicCredential,
  toPublicProfile
} from "./workloadGovernanceState.ts"

export interface WorkloadGovernanceServiceApi {
  readonly resolveCollaboratorToken: (
    rawBearerToken: string,
    nowMs: number,
    origin: string
  ) => Effect.Effect<ActionCallerContext | null>
  readonly mintRunScopedWorkloadToken: (params: {
    readonly ownerAccountId: string
    readonly principalId: string
    readonly label: string
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly maxEffect: ActionEffectKind
    readonly allowedActions: ReadonlyArray<string>
    readonly allowedTags?: ReadonlyArray<string> | undefined
    readonly ttlSeconds: number
  }) => { readonly token: string; readonly credentialId: string; readonly expiresAtMs: number }
}

export const makeWorkloadGovernanceServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly interactionService?: InteractionServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkloadGovernanceServiceApi => {
  const { actionInvoke, interactionService, persistence } = deps
  const st = makeWorkloadGovernanceStore(actionInvoke, persistence)

  const mintRunScopedWorkloadToken: WorkloadGovernanceServiceApi["mintRunScopedWorkloadToken"] = (
    params
  ) => {
    if (!isWorkloadTokenTtlValid(params.ttlSeconds)) {
      throw new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: "Run-scoped workload token TTL must be 1..300 seconds."
      })
    }
    const nowMs = Date.now()
    const credentialId = `cred_${randomBytes(8).toString("hex")}`
    const secretPart = randomBytes(24).toString("base64url")
    const expiresAtMs = nowMs + params.ttlSeconds * 1000
    st.credentials.set(credentialId, {
      credentialId,
      secretSha256Hex: sha256Hex(secretPart),
      principalKind: "workload",
      principalId: params.principalId,
      ownerAccountId: params.ownerAccountId,
      label: params.label,
      scope: params.scope,
      scopeId: params.scopeId,
      maxEffect: params.maxEffect,
      allowedActions: params.allowedActions.length > 0 ? [...params.allowedActions] : ["openagents.docs.catalog_read"],
      allowedTags: params.allowedTags ? [...params.allowedTags] : [],
      rotationRevision: 1,
      expiresAtMs,
      revokedAtMs: null,
      createdAtMs: nowMs
    })
    return {
      token: `${COLLAB_CREDENTIAL_PREFIX}.${credentialId}.${secretPart}`,
      credentialId,
      expiresAtMs
    }
  }

  const resolveCollaboratorToken: WorkloadGovernanceServiceApi["resolveCollaboratorToken"] = (
    rawBearerToken,
    nowMs,
    origin
  ) => Effect.sync(() => st.resolveCollaboratorSync(rawBearerToken, nowMs, origin))

  actionInvoke.setAuthorizationHook({
    resolveBearerCredential: resolveCollaboratorToken,
    authorizeInvocation: ({
      caller,
      action,
      input,
      options,
      scope,
      scopeId,
      bypassApprovalCheck
    }) =>
      Effect.sync(() => {
        const isMetaApprovalAction = action.name.startsWith("openagents.access_request.")
        const { decisionKind, matchedProfileIds } = st.evaluateCallConditions({
          caller,
          actionName: action.name,
          actionEffect: action.effect,
          input,
          scope,
          scopeId,
          bypassApprovalOnResume: bypassApprovalCheck === true || isMetaApprovalAction
        })
        if (decisionKind === "allow") return { decision: "allow" }
        if (decisionKind === "approval_required") {
          const evaluationId = `eval_${randomBytes(10).toString("hex")}`
          st.savedEvaluations.set(evaluationId, {
            evaluationId,
            callerCredentialKey: callerCredentialKeyOf(caller),
            callerAccountId: caller.accountId,
            scope,
            scopeId,
            request: {
              action: action.name,
              input: { ...input },
              scope,
              scope_id: scopeId,
              options: {
                version: options.version,
                ...(options.idempotencyKey !== undefined
                  ? { idempotency_key: options.idempotencyKey }
                  : {}),
                ...(options.query !== undefined ? { query: options.query } : {})
              }
            },
            profileIds: matchedProfileIds,
            requestsCreated: false,
            createdAtMs: Date.now()
          })
          return {
            decision: "approval_required",
            evaluationId,
            message: `Action '${action.name}' requires approval (${matchedProfileIds.length} profile(s)). Pass '${evaluationId}' to openagents.access_request.create.`
          }
        }
        if (decisionKind === "deny_forbid") {
          return {
            decision: "deny",
            code: "permission_denied",
            reason: "forbid_policy",
            message: `Action '${action.name}' is blocked by an explicit forbid policy in ${scope}:${scopeId}.`,
            hasForbidMatch: true
          }
        }
        if (decisionKind === "deny_protected_visibility") {
          return {
            decision: "deny",
            code: "permission_denied",
            reason: "protected_resource",
            message:
              "Target resource is owner-protected; even workspace owners require an explicit grant from its personal owner.",
            violatesProtected: true
          }
        }
        if (
          decisionKind === "deny_principal_boundary" ||
          decisionKind === "deny_credential_boundary"
        ) {
          return {
            decision: "deny",
            code: "permission_denied",
            reason: "boundary_exceeded",
            message: `Caller principal or credential boundary forbids '${action.name}'.`,
            violatesBoundary: true
          }
        }
        return {
          decision: "deny",
          code: "permission_denied",
          reason: "grant_required",
          message: `Caller lacks required permit for '${action.name}'.`
        }
      }),
    isActionVisibleInScopedCatalog: ({ caller, action, scope, scopeId }) =>
      Effect.sync(() => {
        const { decisionKind } = st.evaluateCallConditions({
          caller,
          actionName: action.name,
          actionEffect: action.effect,
          input: {},
          scope,
          scopeId,
          bypassApprovalOnResume: true
        })
        return decisionKind === "allow"
      })
  })

  const objSchema = (required: ReadonlyArray<string> = []) => ({
    type: "object",
    ...(required.length > 0 ? { required } : {})
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.service_account.create",
      version: 1,
      description: "Create a non-transitive workload/service-account principal.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["display_name"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const displayName =
            typeof input["display_name"] === "string" ? input["display_name"].trim() : ""
          if (displayName.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'display_name' is required."
            })
          }
          const record: ServiceAccountRecord & { status: "active" | "revoked" } = {
            id: `sa_${randomBytes(8).toString("hex")}`,
            scope,
            scope_id: scopeId,
            display_name: displayName,
            description: typeof input["description"] === "string" ? input["description"] : "",
            max_effect: parseEffectKind(input["max_effect"], "use"),
            allowed_actions: [
              ...parseStringArray(input["allowed_actions"], ["openagents.docs.catalog_read"])
            ],
            allowed_tags: [...parseStringArray(input["allowed_tags"])],
            status: "active",
            created_by: caller.accountId,
            created_at_ms: Date.now()
          }
          st.serviceAccounts.set(record.id, record)
          return { service_account: record }
        })
    },
    {
      name: "openagents.service_account.list",
      version: 1,
      description: "List service accounts in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(st.serviceAccounts.values()).filter(
            (sa) => sa.scope === scope && sa.scope_id === scopeId
          )
          return { service_accounts: items, count: items.length }
        })
    },
    {
      name: "openagents.service_account.revoke",
      version: 1,
      description: "Revoke a service account and invalidate its credentials.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["service_account_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id =
            typeof input["service_account_id"] === "string"
              ? input["service_account_id"].trim()
              : ""
          const sa = st.serviceAccounts.get(id)
          if (!sa || sa.scope !== scope || sa.scope_id !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Service account '${id}' not found.`
            })
          }
          sa.status = "revoked"
          const nowMs = Date.now()
          for (const cred of st.credentials.values()) {
            if (cred.principalId === id && cred.revokedAtMs === null) cred.revokedAtMs = nowMs
          }
          return { service_account: sa }
        })
    },
    {
      name: "openagents.credential.create",
      version: 1,
      description:
        "Mint an accountless boundary-scoped collaborator key or <=300s workload credential (`oa_collab1.<id>.<secret>`, stored as SHA-256 hash only).",
      effect: "grant",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["label", "allowed_actions"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          if (caller.credentialId !== undefined) {
            throw new ActionInvokeError({
              status: 403,
              code: "permission_denied",
              message: "Scoped collaborator/workload keys cannot mint child credentials.",
              reason: "boundary_exceeded"
            })
          }
          const label = typeof input["label"] === "string" ? input["label"].trim() : ""
          const allowedActions = parseStringArray(input["allowed_actions"])
          if (label.length === 0 || allowedActions.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'label' and non-empty 'allowed_actions' are required."
            })
          }
          const principalKind: "collaborator" | "service_account" | "workload" =
            input["principal_kind"] === "service_account" || input["principal_kind"] === "workload"
              ? input["principal_kind"]
              : "collaborator"
          const ttlSeconds =
            typeof input["ttl_seconds"] === "number"
              ? Math.floor(input["ttl_seconds"])
              : principalKind === "workload"
                ? 300
                : 86_400

          if (principalKind === "workload" && !isWorkloadTokenTtlValid(ttlSeconds)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Workload run credentials must expire in 1..300 seconds."
            })
          }
          if (ttlSeconds < 1 || ttlSeconds > 30 * 86_400) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Credential ttl_seconds must be within 1..2,592,000 seconds."
            })
          }

          let principalId = `collab_${randomBytes(6).toString("hex")}`
          if (principalKind === "service_account") {
            const saId =
              typeof input["service_account_id"] === "string"
                ? input["service_account_id"].trim()
                : ""
            const sa = st.serviceAccounts.get(saId)
            if (!sa || sa.scope !== scope || sa.scope_id !== scopeId || sa.status !== "active") {
              throw new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Active service account '${saId}' not found.`
              })
            }
            principalId = sa.id
          } else if (principalKind === "workload") {
            principalId = `wkld_${randomBytes(6).toString("hex")}`
          }

          const credentialId = `cred_${randomBytes(8).toString("hex")}`
          const rawSecret = randomBytes(24).toString("base64url")
          const nowMs = Date.now()
          const doc: StoredCredentialDoc = {
            credentialId,
            secretSha256Hex: sha256Hex(rawSecret),
            principalKind,
            principalId,
            ownerAccountId: caller.accountId,
            label,
            scope,
            scopeId,
            maxEffect: parseEffectKind(input["max_effect"], "use"),
            allowedActions,
            allowedTags: parseStringArray(input["allowed_tags"]),
            rotationRevision: 1,
            expiresAtMs: nowMs + ttlSeconds * 1000,
            revokedAtMs: null,
            createdAtMs: nowMs
          }
          st.credentials.set(credentialId, doc)
          return {
            credential: toPublicCredential(doc),
            token: `${COLLAB_CREDENTIAL_PREFIX}.${credentialId}.${rawSecret}`
          }
        })
    },
    {
      name: "openagents.credential.rotate",
      version: 1,
      description: "Rotate a scoped credential's secret in place (CAS expected_revision).",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["credential_id", "expected_revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const credId =
            typeof input["credential_id"] === "string" ? input["credential_id"].trim() : ""
          const expectedRev =
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined
          const doc = st.credentials.get(credId)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Credential '${credId}' not found.`
            })
          }
          if (doc.revokedAtMs !== null) {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: "Revoked credentials cannot be rotated."
            })
          }
          const cas = admitCasRevision(true, expectedRev, doc.rotationRevision)
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message: `Credential rotation revision mismatch (current: ${doc.rotationRevision}).`,
              currentRevision: doc.rotationRevision
            })
          }
          const rawSecret = randomBytes(24).toString("base64url")
          doc.secretSha256Hex = sha256Hex(rawSecret)
          doc.rotationRevision += 1
          return {
            credential: toPublicCredential(doc),
            token: `${COLLAB_CREDENTIAL_PREFIX}.${doc.credentialId}.${rawSecret}`
          }
        })
    },
    {
      name: "openagents.credential.revoke",
      version: 1,
      description: "Revoke a scoped credential immediately.",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["credential_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const credId =
            typeof input["credential_id"] === "string" ? input["credential_id"].trim() : ""
          const doc = st.credentials.get(credId)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Credential '${credId}' not found.`
            })
          }
          if (doc.revokedAtMs === null) doc.revokedAtMs = Date.now()
          return { credential: toPublicCredential(doc) }
        })
    },
    {
      name: "openagents.credential.list",
      version: 1,
      description: "List non-secret metadata for scoped credentials in a workspace.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(st.credentials.values())
            .filter((c) => c.scope === scope && c.scopeId === scopeId)
            .map(toPublicCredential)
          return { credentials: items, count: items.length }
        })
    },
    {
      name: "openagents.policy.create_forbid",
      version: 1,
      description: "Create an explicit runtime `forbid` policy rule overriding permits.",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name", "actions"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const name = typeof input["name"] === "string" ? input["name"].trim() : ""
          const actions = parseStringArray(input["actions"])
          if (name.length === 0 || actions.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'name' and non-empty 'actions' are required."
            })
          }
          const rule: ForbidPolicyRule = {
            policy_id: `pol_forbid_${randomBytes(8).toString("hex")}`,
            scope,
            scope_id: scopeId,
            name,
            actions: [...actions],
            target_resource_types: [...parseStringArray(input["target_resource_types"])],
            target_tags: [...parseStringArray(input["target_tags"])],
            unless_principal_ids: [...parseStringArray(input["unless_principal_ids"])],
            created_by: caller.accountId,
            created_at_ms: Date.now()
          }
          st.forbidPolicies.set(rule.policy_id, rule)
          return { policy: rule }
        })
    },
    {
      name: "openagents.policy.list",
      version: 1,
      description: "List runtime forbid policy rules.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const policies = Array.from(st.forbidPolicies.values()).filter(
            (p) => p.scope === scope && p.scope_id === scopeId
          )
          return { policies, count: policies.length }
        })
    },
    {
      name: "openagents.policy.delete",
      version: 1,
      description: "Delete a runtime forbid policy rule.",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["policy_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["policy_id"] === "string" ? input["policy_id"].trim() : ""
          const existing = st.forbidPolicies.get(id)
          if (!existing || existing.scope !== scope || existing.scope_id !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Policy '${id}' not found.`
            })
          }
          st.forbidPolicies.delete(id)
          return { deleted: true, policy_id: id }
        })
    },
    {
      name: "openagents.policy.grant_protected",
      version: 1,
      description:
        "Share an owner-opaque `protected` holdout resource with a principal (personal owner only).",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["resource_type", "resource_id", "assignee_principal_id"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const rt = typeof input["resource_type"] === "string" ? input["resource_type"].trim() : ""
          const rid = typeof input["resource_id"] === "string" ? input["resource_id"].trim() : ""
          const assignee =
            typeof input["assignee_principal_id"] === "string"
              ? input["assignee_principal_id"].trim()
              : ""
          const meta = actionInvoke.getProtectedResourceMeta(scope, scopeId, rt, rid)
          if (!meta || meta.visibility !== "protected") {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Protected resource ${rt}:${rid} not found.`
            })
          }
          if (meta.ownerAccountId !== caller.accountId) {
            throw new ActionInvokeError({
              status: 403,
              code: "permission_denied",
              message: "Only the personal owner of a protected resource can grant access to it.",
              reason: "protected_resource"
            })
          }
          st.protectedOwnerGrants.add(`${scope}:${scopeId}:${rt}:${rid}:${assignee}`)
          return {
            granted: true,
            resource_type: rt,
            resource_id: rid,
            assignee_principal_id: assignee
          }
        })
    },
    {
      name: "openagents.policy.probe_boundaries",
      version: 1,
      description: "Zero-LLM negative-probe 403 boundary audit (`EXT 03` pattern).",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["probes"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rawProbes = Array.isArray(input["probes"]) ? input["probes"] : []
          if (rawProbes.length === 0 || rawProbes.length > 50) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'probes' must contain 1..50 assertions."
            })
          }
          const results = rawProbes.map((raw) => {
            const p = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
            const principalId =
              typeof p["principal_id"] === "string" ? p["principal_id"].trim() : "probe_anon"
            const action = typeof p["action"] === "string" ? p["action"].trim() : ""
            const expectDenied = p["expect_denied"] !== false
            const evalRes = st.evaluateCallConditions({
              caller: {
                accountId: principalId,
                kind: st.serviceAccounts.has(principalId) ? "service_account" : "person",
                label: principalId,
                sessionId: `probe_${principalId}`,
                scopes: ["mcp:read", "mcp:write"],
                origin: "http://probe.local"
              },
              actionName: action,
              actionEffect: parseEffectKind(p["effect"], "use"),
              input: {
                ...(typeof p["resource_type"] === "string"
                  ? { resource_type: p["resource_type"] }
                  : {}),
                ...(typeof p["resource_id"] === "string" ? { resource_id: p["resource_id"] } : {})
              },
              scope,
              scopeId,
              bypassApprovalOnResume: false
            })
            const actuallyDenied = evalRes.decisionKind !== "allow"
            return {
              principal_id: principalId,
              action,
              decision: evalRes.decisionKind,
              status_equivalent: evalRes.decisionKind === "allow" ? 200 : 403,
              passed: actuallyDenied === expectDenied
            }
          })
          return { all_passed: results.every((r) => r.passed), results }
        })
    },
    {
      name: "openagents.approval_profile.create",
      version: 1,
      description: "Create a k-of-n reviewer approval profile gating matching actions.",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name", "reviewers", "approvals_required", "gated_actions"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const name = typeof input["name"] === "string" ? input["name"].trim() : ""
          const reviewers = Array.from(new Set(parseStringArray(input["reviewers"])))
          const approvalsRequired =
            typeof input["approvals_required"] === "number"
              ? Math.floor(input["approvals_required"])
              : 1
          const ttlSeconds =
            typeof input["ttl_seconds"] === "number" ? Math.floor(input["ttl_seconds"]) : 3600
          const gatedActions = parseStringArray(input["gated_actions"])
          if (
            name.length === 0 ||
            gatedActions.length === 0 ||
            !isApprovalProfileValid({
              reviewerCount: reviewers.length,
              approvalsRequired,
              ttlSeconds
            })
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Invalid approval profile parameters."
            })
          }
          const nowMs = Date.now()
          const doc: StoredApprovalProfileDoc = {
            profileId: `aprf_${randomBytes(8).toString("hex")}`,
            scope,
            scopeId,
            name,
            reviewers,
            approvalsRequired,
            rejectOnAnyDeny: input["reject_on_any_deny"] !== false,
            allowSelfReview: input["allow_self_review"] === true,
            ttlSeconds,
            gatedActions,
            revision: 1,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          st.approvalProfiles.set(doc.profileId, doc)
          return { approval_profile: toPublicProfile(doc) }
        })
    },
    {
      name: "openagents.approval_profile.list",
      version: 1,
      description: "List approval profiles in a workspace scope.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(st.approvalProfiles.values())
            .filter((p) => p.scope === scope && p.scopeId === scopeId)
            .map(toPublicProfile)
          return { approval_profiles: items, count: items.length }
        })
    },
    {
      name: "openagents.approval_profile.delete",
      version: 1,
      description: "Delete an approval profile with CAS expected_revision.",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["profile_id", "expected_revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id = typeof input["profile_id"] === "string" ? input["profile_id"].trim() : ""
          const expectedRev =
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined
          const doc = st.approvalProfiles.get(id)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Approval profile '${id}' not found.`
            })
          }
          const cas = admitCasRevision(true, expectedRev, doc.revision)
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message: `Approval profile revision mismatch (current: ${doc.revision}).`,
              currentRevision: doc.revision
            })
          }
          st.approvalProfiles.delete(id)
          return { deleted: true, profile_id: id }
        })
    },
    {
      name: "openagents.access_request.create",
      version: 1,
      description:
        "Create pending access requests for an `evaluation_id` from 403 approval_required.",
      effect: "use",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["evaluation_id"]),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const evalId =
            typeof input["evaluation_id"] === "string" ? input["evaluation_id"].trim() : ""
          const saved = st.savedEvaluations.get(evalId)
          if (!saved) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Saved evaluation '${evalId}' not found.`
              })
            )
          }
          if (saved.callerCredentialKey !== callerCredentialKeyOf(caller)) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 403,
                code: "permission_denied",
                message:
                  "Only the exact credential that received approval_required may create its access requests.",
                reason: "credential_mismatch"
              })
            )
          }
          if (saved.requestsCreated) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "conflict",
                message: `Access requests were already created for '${evalId}'.`
              })
            )
          }
          saved.requestsCreated = true
          const nowMs = Date.now()
          const requestIds: Array<string> = []
          const records: Array<AccessRequestRecord> = []

          for (const profileId of saved.profileIds) {
            const prof = st.approvalProfiles.get(profileId)
            if (!prof) continue
            const reqId = `areq_${randomBytes(8).toString("hex")}`
            let interactionId: string | null = null
            if (interactionService && saved.scope === "project") {
              const created = yield* interactionService
                .createInteraction(caller.accountId, saved.scopeId, {
                  kind: "approval",
                  title: `Approve ${saved.request.action}`,
                  prompt: `${caller.label} requested approval under profile '${prof.name}' to execute '${saved.request.action}'.`,
                  choices: [
                    { id: "approve", label: "Approve" },
                    { id: "deny", label: "Deny" }
                  ]
                })
                .pipe(Effect.orElseSucceed(() => null))
              interactionId = created?.interaction.interactionId ?? null
            }
            const doc: StoredAccessRequestDoc = {
              requestId: reqId,
              evaluationId: evalId,
              profileSnapshot: {
                ...prof,
                reviewers: [...prof.reviewers],
                gatedActions: [...prof.gatedActions]
              },
              callerCredentialKey: saved.callerCredentialKey,
              callerAccountId: saved.callerAccountId,
              scope: saved.scope,
              scopeId: saved.scopeId,
              action: saved.request.action,
              state: "pending",
              votes: new Map(),
              expiresAtMs: nowMs + prof.ttlSeconds * 1000,
              interactionId,
              createdAtMs: nowMs,
              updatedAtMs: nowMs
            }
            st.accessRequests.set(reqId, doc)
            requestIds.push(reqId)
            records.push(toPublicAccessRequest(doc))
          }
          return { request_ids: requestIds, requests: records }
        })
    },
    {
      name: "openagents.access_request.get",
      version: 1,
      description: "Read the state of an access request.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["request_id"]),
      invoke: ({ caller, input }) =>
        Effect.sync(() => {
          const reqId = typeof input["request_id"] === "string" ? input["request_id"].trim() : ""
          const doc = st.accessRequests.get(reqId)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Access request '${reqId}' not found.`
            })
          }
          const isRequester = doc.callerCredentialKey === callerCredentialKeyOf(caller)
          const isReviewer = doc.profileSnapshot.reviewers.includes(caller.accountId)
          if (!isRequester && !isReviewer) {
            throw new ActionInvokeError({
              status: 403,
              code: "permission_denied",
              message: "Only the requesting credential or an eligible reviewer may inspect this request."
            })
          }
          if (doc.state === "pending" && Date.now() >= doc.expiresAtMs) {
            doc.state = "expired"
            doc.updatedAtMs = Date.now()
          }
          return { request: toPublicAccessRequest(doc), state: doc.state }
        })
    },
    {
      name: "openagents.access_request.list",
      version: 1,
      description:
        "List k-of-n access requests visible to the caller (as requester or eligible reviewer) with review/resume eligibility.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: Effect.fn("WorkloadGovernanceService.listAccessRequests")(function*({
        caller,
        input,
        scope,
        scopeId
      }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
        const nowMs = Date.now()
        const stateFilter =
          typeof input["state"] === "string" && input["state"].trim().length > 0
            ? input["state"].trim()
            : null
        const callerCredKey = callerCredentialKeyOf(caller)
        const requests: Array<Record<string, unknown>> = []
        for (const doc of st.accessRequests.values()) {
          if (doc.scope !== scope || doc.scopeId !== scopeId) continue
          if (doc.state === "pending" && nowMs >= doc.expiresAtMs) {
            doc.state = "expired"
            doc.updatedAtMs = nowMs
          }
          const isRequesterCred = doc.callerCredentialKey === callerCredKey
          const isRequesterAccount = doc.callerAccountId === caller.accountId
          const isReviewer = doc.profileSnapshot.reviewers.includes(caller.accountId)
          if (!isRequesterCred && !isRequesterAccount && !isReviewer) continue
          if (stateFilter && doc.state !== stateFilter) continue
          const canReview =
            doc.state === "pending" &&
            isReviewer &&
            !doc.votes.has(caller.accountId) &&
            (doc.profileSnapshot.allowSelfReview || caller.accountId !== doc.callerAccountId)
          const canResume = doc.state === "approved" && (isRequesterCred || isRequesterAccount)
          requests.push({
            ...toPublicAccessRequest(doc),
            can_review: canReview,
            can_resume: canResume
          })
        }
        requests.sort((a, b) => Number(b["created_at_ms"] ?? 0) - Number(a["created_at_ms"] ?? 0))
        return { requests, count: requests.length }
      })
    },
    {
      name: "openagents.access_request.cancel",
      version: 1,
      description: "Cancel an unconsumed access request made by this credential.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["request_id"]),
      invoke: ({ caller, input }) =>
        Effect.sync(() => {
          const reqId = typeof input["request_id"] === "string" ? input["request_id"].trim() : ""
          const doc = st.accessRequests.get(reqId)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Access request '${reqId}' not found.`
            })
          }
          if (doc.callerCredentialKey !== callerCredentialKeyOf(caller)) {
            throw new ActionInvokeError({
              status: 403,
              code: "permission_denied",
              message: "Only the exact requesting credential may cancel this access request."
            })
          }
          if (doc.state === "consumed") {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: "Cannot cancel a consumed access request."
            })
          }
          if (doc.state === "pending" || doc.state === "approved") {
            doc.state = "cancelled"
            doc.updatedAtMs = Date.now()
          }
          return { state: doc.state }
        })
    },
    {
      name: "openagents.access_request.review",
      version: 1,
      description: "Cast an immutable approve or deny vote on a pending access request.",
      effect: "use",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["request_id", "decision"]),
      invoke: Effect.fn("WorkloadGovernanceService.reviewAccessRequest")(function*({
        caller,
        input
      }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
        const reqId = typeof input["request_id"] === "string" ? input["request_id"].trim() : ""
        const decision = input["decision"]
        if (decision !== "approve" && decision !== "deny") {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'decision' must be 'approve' or 'deny'."
            })
          )
        }
        const doc = st.accessRequests.get(reqId)
        if (!doc) {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Access request '${reqId}' not found.`
            })
          )
        }
        const nowMs = Date.now()
        let priorApproves = 0
        for (const v of doc.votes.values()) {
          if (v === "approve") priorApproves += 1
        }
        const eligibleSet = new Set(doc.profileSnapshot.reviewers)
        const remainingAfter = doc.profileSnapshot.reviewers.filter(
          (r) => r !== caller.accountId && !doc.votes.has(r)
        ).length

        const transition = evaluateReviewVoteTransition({
          currentState: doc.state,
          nowMs,
          expiresAtMs: doc.expiresAtMs,
          reviewerEligible: eligibleSet.has(caller.accountId),
          isSelfReview: caller.accountId === doc.callerAccountId,
          allowSelfReview: doc.profileSnapshot.allowSelfReview,
          alreadyVoted: doc.votes.has(caller.accountId),
          isApproveVote: decision === "approve",
          rejectOnAnyDeny: doc.profileSnapshot.rejectOnAnyDeny,
          priorApproveVotes: priorApproves,
          approvalsRequired: doc.profileSnapshot.approvalsRequired,
          remainingUnvotedReviewersAfter: remainingAfter
        })

        if (!transition.ok) {
          if (transition.reason === "expired") {
            doc.state = "expired"
            doc.updatedAtMs = nowMs
          }
          const isForbidden =
            transition.reason === "ineligible" || transition.reason === "self_review_forbidden"
          return yield* Effect.fail(
            new ActionInvokeError({
              status: isForbidden ? 403 : 409,
              code: isForbidden ? "permission_denied" : "conflict",
              message: `Review vote rejected: ${transition.reason}.`,
              reason: transition.reason
            })
          )
        }

        doc.votes.set(caller.accountId, decision)
        doc.state = transition.nextState
        doc.updatedAtMs = nowMs
        return { state: doc.state, request: toPublicAccessRequest(doc) }
      })
    },
    {
      name: "openagents.access_request.decide",
      version: 1,
      description:
        "Approve or deny a pending k-of-n access request (canonical alias of openagents.access_request.review).",
      effect: "use",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["request_id", "decision"]),
      invoke: Effect.fn("WorkloadGovernanceService.decideAccessRequest")(function*({
        caller,
        input,
        scope,
        scopeId
      }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
        const res = yield* actionInvoke.invoke({
          caller,
          request: {
            action: "openagents.access_request.review",
            scope,
            scope_id: scopeId,
            input,
            options: { version: 1 }
          }
        })
        return res.result
      })
    },
    {
      name: "openagents.access_request.resume",
      version: 1,
      description:
        "Consume all approved access requests for a saved evaluation once and execute the original operation with fresh live authorization.",
      effect: "use",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["request_ids"]),
      invoke: ({ caller, input }) =>
        Effect.gen(function*() {
          const reqIds = Array.from(new Set(parseStringArray(input["request_ids"])))
          if (reqIds.length < 1 || reqIds.length > 8) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "'request_ids' must contain 1..8 distinct request IDs."
              })
            )
          }
          const docs: Array<StoredAccessRequestDoc> = []
          for (const id of reqIds) {
            const d = st.accessRequests.get(id)
            if (!d) {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 404,
                  code: "resource_not_found",
                  message: `Access request '${id}' not found.`
                })
              )
            }
            docs.push(d)
          }
          const evalId = docs[0]!.evaluationId
          if (docs.some((d) => d.evaluationId !== evalId)) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "All request_ids must belong to the same saved evaluation."
              })
            )
          }
          const saved = st.savedEvaluations.get(evalId)
          if (!saved) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Saved evaluation '${evalId}' not found.`
              })
            )
          }

          const nowMs = Date.now()
          const anyExpired = docs.some((d) => nowMs >= d.expiresAtMs)
          const allApproved = docs.every((d) => d.state === "approved")
          const sameCred = saved.callerCredentialKey === callerCredentialKeyOf(caller)

          const exported = yield* actionInvoke.exportCatalog({
            caller,
            catalogMode: "all",
            scope: saved.scope,
            scopeId: saved.scopeId
          })
          const targetAction = exported.actions.find((a) => a.name === saved.request.action)
          const freshEval = targetAction
            ? st.evaluateCallConditions({
                caller,
                actionName: targetAction.name,
                actionEffect: targetAction.effect,
                input: saved.request.input ?? {},
                scope: saved.scope,
                scopeId: saved.scopeId,
                bypassApprovalOnResume: true
              }).decisionKind
            : ("deny_no_permit" as const)

          const canResume = admitAccessRequestResume({
            requestCount: docs.length,
            requiredProfileCount: saved.profileIds.length,
            allApproved,
            anyExpired,
            sameRequestingCredential: sameCred,
            freshPolicyDecision: freshEval
          })

          if (!canResume) {
            if (!sameCred) {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 403,
                  code: "permission_denied",
                  message: "Only the requesting credential may resume this approved operation.",
                  reason: "credential_mismatch"
                })
              )
            }
            if (freshEval !== "allow") {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 403,
                  code: "permission_denied",
                  message: `Fresh authorization check rejected resumption (${freshEval}); approval never overrides live forbid or revoked permits.`,
                  reason: freshEval
                })
              )
            }
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "conflict",
                message: anyExpired
                  ? "One or more approval requests expired before resumption."
                  : "All required approval requests must be in state 'approved' and unconsumed."
              })
            )
          }

          for (const d of docs) {
            d.state = "consumed"
            d.updatedAtMs = nowMs
          }

          return yield* actionInvoke.invoke({
            caller,
            request: saved.request,
            bypassApprovalCheck: true
          })
        })
    }
  ]

  actionInvoke.registerActions(specs)

  return { resolveCollaboratorToken, mintRunScopedWorkloadToken }
}

export class WorkloadGovernanceService extends Context.Service<
  WorkloadGovernanceService,
  WorkloadGovernanceServiceApi
>()("openagents/server/WorkloadGovernanceService") {
  static readonly makeMemory = makeWorkloadGovernanceServiceImpl

  static readonly layerMemory = Layer.effect(
    WorkloadGovernanceService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const interactionOpt = yield* Effect.serviceOption(InteractionService)
      return makeWorkloadGovernanceServiceImpl({
        actionInvoke,
        interactionService: interactionOpt._tag === "Some" ? interactionOpt.value : undefined
      })
    })
  )

  static readonly layerFromEnv = WorkloadGovernanceService.layerMemory
}
