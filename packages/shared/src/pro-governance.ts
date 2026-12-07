// Firm reason: 1 (Shared Effect Schemas, DisclosurePolicy PII redaction, write-approval policy gates, /v1/vaults metadata wire schemas, and @teammate ACP consultation contracts for Wave 3).
import * as Schema from "effect/Schema"
import { ProResourceOwnerScopeSchema } from "./pro-context.ts"

export const CapabilityProfileSchema = Schema.Literals([
  "native",
  "executor",
  "plugin",
  "adapter",
  "service"
])
export type CapabilityProfile = typeof CapabilityProfileSchema.Type

export const CapabilityTransportSchema = Schema.Literals([
  "subprocess",
  "acp",
  "http",
  "nostr_cj",
  "mcp"
])
export type CapabilityTransport = typeof CapabilityTransportSchema.Type

export const CapabilityEffectsDocSchema = Schema.Struct({
  reads: Schema.Boolean,
  writes: Schema.Boolean,
  network: Schema.Boolean,
  process: Schema.Boolean,
  delegates: Schema.Boolean,
  allowedPaths: Schema.optional(Schema.Array(Schema.String)),
  allowedHosts: Schema.optional(Schema.Array(Schema.String)),
  maxCallsPerRun: Schema.optional(Schema.Number),
  maxRows: Schema.optional(Schema.Number)
})
export type CapabilityEffectsDoc = typeof CapabilityEffectsDocSchema.Type

export const CapabilityWriteApprovalPolicySchema = Schema.Literals([
  "never",
  "conditional",
  "always"
])
export type CapabilityWriteApprovalPolicy = typeof CapabilityWriteApprovalPolicySchema.Type

export const CapabilityImplKindSchema = Schema.Literals([
  "declarative_pipeline",
  "sandbox_script",
  "mcp_proxy",
  "acp_delegate"
])
export type CapabilityImplKind = typeof CapabilityImplKindSchema.Type

export const CapabilityLifecycleStatusSchema = Schema.Literals([
  "draft",
  "evaluated",
  "admitted",
  "revoked"
])
export type CapabilityLifecycleStatus = typeof CapabilityLifecycleStatusSchema.Type

export const ScopedCapabilityRecordSchema = Schema.Struct({
  capabilityId: Schema.String,
  ownerScope: ProResourceOwnerScopeSchema,
  ownerId: Schema.String,
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  name: Schema.String,
  version: Schema.String,
  profile: CapabilityProfileSchema,
  transport: CapabilityTransportSchema,
  endpoint: Schema.optional(Schema.String),
  connectionId: Schema.optional(Schema.String),
  vaultId: Schema.optional(Schema.String),
  summary: Schema.String,
  inputSchemaJson: Schema.String,
  outputSchemaJson: Schema.optional(Schema.String),
  declaredEffects: CapabilityEffectsDocSchema,
  redactedFields: Schema.Array(Schema.String),
  writeApprovalPolicy: CapabilityWriteApprovalPolicySchema,
  implementationKind: CapabilityImplKindSchema,
  implementationSource: Schema.String,
  status: CapabilityLifecycleStatusSchema,
  activeGrantId: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type ScopedCapabilityRecord = typeof ScopedCapabilityRecordSchema.Type

export const UpsertScopedCapabilityRequestSchema = Schema.Struct({
  capabilityId: Schema.optional(Schema.String),
  name: Schema.String,
  version: Schema.optional(Schema.String),
  profile: Schema.optional(CapabilityProfileSchema),
  transport: Schema.optional(CapabilityTransportSchema),
  endpoint: Schema.optional(Schema.String),
  connectionId: Schema.optional(Schema.String),
  vaultId: Schema.optional(Schema.String),
  summary: Schema.String,
  inputSchemaJson: Schema.optional(Schema.String),
  outputSchemaJson: Schema.optional(Schema.String),
  declaredEffects: CapabilityEffectsDocSchema,
  redactedFields: Schema.optional(Schema.Array(Schema.String)),
  writeApprovalPolicy: Schema.optional(CapabilityWriteApprovalPolicySchema),
  implementationKind: Schema.optional(CapabilityImplKindSchema),
  implementationSource: Schema.optional(Schema.String),
  status: Schema.optional(CapabilityLifecycleStatusSchema)
})
export type UpsertScopedCapabilityRequest = typeof UpsertScopedCapabilityRequestSchema.Type

export const GrantPrincipalKindSchema = Schema.Literals([
  "account",
  "team",
  "project",
  "agent",
  "role"
])
export type GrantPrincipalKind = typeof GrantPrincipalKindSchema.Type

export const GrantPurposeSchema = Schema.Literals(["evaluation", "operational"])
export type GrantPurpose = typeof GrantPurposeSchema.Type

export const ScopedCapabilityGrantRecordSchema = Schema.Struct({
  grantId: Schema.String,
  issuerAccountId: Schema.String,
  scope: ProResourceOwnerScopeSchema,
  scopeId: Schema.String,
  principalKind: GrantPrincipalKindSchema,
  principalId: Schema.String,
  capabilityId: Schema.String,
  capabilityRevision: Schema.optional(Schema.Number),
  purpose: GrantPurposeSchema,
  effects: CapabilityEffectsDocSchema,
  basisEvalRunId: Schema.optional(Schema.String),
  expiresAtMs: Schema.Number,
  revokedAtMs: Schema.optional(Schema.Number),
  createdMs: Schema.Number
})
export type ScopedCapabilityGrantRecord = typeof ScopedCapabilityGrantRecordSchema.Type

export const IssueScopedGrantRequestSchema = Schema.Struct({
  principalKind: GrantPrincipalKindSchema,
  principalId: Schema.String,
  capabilityId: Schema.String,
  purpose: Schema.optional(GrantPurposeSchema),
  effects: CapabilityEffectsDocSchema,
  ttlMs: Schema.optional(Schema.Number)
})
export type IssueScopedGrantRequest = typeof IssueScopedGrantRequestSchema.Type

// ---- DisclosurePolicy (`dpol_`) ----

export const DisclosureScopeKindSchema = Schema.Literals([
  "user",
  "project",
  "team",
  "desktop"
])
export type DisclosureScopeKind = typeof DisclosureScopeKindSchema.Type

export const ObserverGrantRuleSchema = Schema.Struct({
  observerPrincipalId: Schema.String,
  allowedScopes: Schema.optional(Schema.Array(DisclosureScopeKindSchema)),
  allowedTopics: Schema.optional(Schema.Array(Schema.String)),
  allowAutoConsult: Schema.Boolean
})
export type ObserverGrantRule = typeof ObserverGrantRuleSchema.Type

export const DisclosurePolicyRecordSchema = Schema.Struct({
  policyId: Schema.String,
  scope: ProResourceOwnerScopeSchema,
  scopeId: Schema.String,
  issuerAccountId: Schema.String,
  allowedScopes: Schema.optional(Schema.Array(DisclosureScopeKindSchema)),
  redactedFields: Schema.Array(Schema.String),
  maxRows: Schema.optional(Schema.Number),
  requireSignoffScopes: Schema.optional(Schema.Array(DisclosureScopeKindSchema)),
  observerGrants: Schema.Array(ObserverGrantRuleSchema),
  requireSignoffForExternal: Schema.Boolean,
  updatedMs: Schema.Number
})
export type DisclosurePolicyRecord = typeof DisclosurePolicyRecordSchema.Type

export const PutDisclosurePolicyRequestSchema = Schema.Struct({
  allowedScopes: Schema.optional(Schema.Array(DisclosureScopeKindSchema)),
  redactedFields: Schema.Array(Schema.String),
  maxRows: Schema.optional(Schema.Number),
  requireSignoffScopes: Schema.optional(Schema.Array(DisclosureScopeKindSchema)),
  observerGrants: Schema.optional(Schema.Array(ObserverGrantRuleSchema)),
  requireSignoffForExternal: Schema.Boolean
})
export type PutDisclosurePolicyRequest = typeof PutDisclosurePolicyRequestSchema.Type

// ---- Capability Invocation & Action Approval ----

export const InvokeScopedCapabilityRequestSchema = Schema.Struct({
  args: Schema.Record(Schema.String, Schema.Unknown),
  isMutation: Schema.optional(Schema.Boolean),
  approvedInteractionId: Schema.optional(Schema.String),
  targetConversationId: Schema.optional(Schema.String)
})
export type InvokeScopedCapabilityRequest = typeof InvokeScopedCapabilityRequestSchema.Type

export const InvokeScopedCapabilityResponseSchema = Schema.Struct({
  status: Schema.Literals(["executed", "pending_approval"]),
  capabilityId: Schema.String,
  grantId: Schema.optional(Schema.String),
  redactedFieldCount: Schema.Number,
  rowCount: Schema.optional(Schema.Number),
  output: Schema.optional(Schema.Unknown),
  approvalInteractionId: Schema.optional(Schema.String)
})
export type InvokeScopedCapabilityResponse = typeof InvokeScopedCapabilityResponseSchema.Type

// ---- Cross-Teammate ACP Consultation (`POST /api/projects/:id/acp` & `/consult @teammate`) ----

export const AcpConsultRequestSchema = Schema.Struct({
  targetAccountId: Schema.String,
  question: Schema.String,
  callerConversationId: Schema.optional(Schema.String),
  approvedInteractionId: Schema.optional(Schema.String)
})
export type AcpConsultRequest = typeof AcpConsultRequestSchema.Type

export const AcpConsultCitationSchema = Schema.Struct({
  sourceId: Schema.String,
  sourceKind: Schema.String,
  title: Schema.String,
  snippet: Schema.String
})
export type AcpConsultCitation = typeof AcpConsultCitationSchema.Type

export const AcpConsultResponseSchema = Schema.Struct({
  status: Schema.Literals(["answered", "pending_signoff"]),
  targetAccountId: Schema.String,
  desktopHostId: Schema.optional(Schema.String),
  answer: Schema.optional(Schema.String),
  citations: Schema.Array(AcpConsultCitationSchema),
  signoffInteractionId: Schema.optional(Schema.String),
  redactedFieldCount: Schema.Number
})
export type AcpConsultResponse = typeof AcpConsultResponseSchema.Type

// ---- `/v1/vaults` & Write-Only Credentials (`vlt_`, `vcrd_`) ----

export const VaultAuthTypeSchema = Schema.Literals([
  "static_bearer",
  "mcp_oauth",
  "api_key",
  "basic",
  "custom_headers"
])
export type VaultAuthType = typeof VaultAuthTypeSchema.Type

export const VaultNetworkingTypeSchema = Schema.Literals([
  "unrestricted",
  "limited",
  "none"
])
export type VaultNetworkingType = typeof VaultNetworkingTypeSchema.Type

export const VaultWireSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Literal("vault"),
  owner_scope: ProResourceOwnerScopeSchema,
  owner_id: Schema.String,
  project_id: Schema.NullOr(Schema.String),
  team_id: Schema.NullOr(Schema.String),
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  status: Schema.Literals(["active", "archived"]),
  metadata: Schema.Record(Schema.String, Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  archived_at: Schema.NullOr(Schema.String)
})
export type VaultWire = typeof VaultWireSchema.Type

export const VaultCredentialWireSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Literal("vault_credential"),
  vault_id: Schema.String,
  display_name: Schema.String,
  auth_type: VaultAuthTypeSchema,
  mcp_server_url: Schema.NullOr(Schema.String),
  secret_name: Schema.NullOr(Schema.String),
  networking_type: VaultNetworkingTypeSchema,
  allowed_hosts: Schema.Array(Schema.String),
  inject_header: Schema.Boolean,
  inject_body: Schema.Boolean,
  key_version: Schema.String,
  status: Schema.Literals(["active", "archived"]),
  expires_at: Schema.NullOr(Schema.String),
  last_validated_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String
})
export type VaultCredentialWire = typeof VaultCredentialWireSchema.Type

export const CreateVaultRequestSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type CreateVaultRequest = typeof CreateVaultRequestSchema.Type

export const UpsertVaultCredentialRequestSchema = Schema.Struct({
  display_name: Schema.String,
  auth_type: VaultAuthTypeSchema,
  secret_value: Schema.optional(Schema.String),
  mcp_server_url: Schema.optional(Schema.String),
  secret_name: Schema.optional(Schema.String),
  networking_type: Schema.optional(VaultNetworkingTypeSchema),
  allowed_hosts: Schema.optional(Schema.Array(Schema.String)),
  inject_header: Schema.optional(Schema.Boolean),
  inject_body: Schema.optional(Schema.Boolean),
  expires_at_ms: Schema.optional(Schema.Number)
})
export type UpsertVaultCredentialRequest = typeof UpsertVaultCredentialRequestSchema.Type

// ---- Pure Redaction, Policy Evaluation & `/consult` Parser ----

export interface ParsedConsultSlashCommand {
  readonly targetAccountId: string
  readonly question: string
}

export const parseConsultSlashCommand = (rawText: string): ParsedConsultSlashCommand | null => {
  const trimmed = rawText.trim()
  const match = /^\/consult\s+@?([A-Za-z0-9._-]+)\s+([\s\S]+)$/i.exec(trimmed)
  if (!match?.[1] || !match[2]) return null
  const targetAccountId = match[1].trim()
  const question = match[2].trim()
  if (!targetAccountId || !question) return null
  return { targetAccountId, question }
}

const normalizeFieldName = (name: string): string =>
  name.trim().toLowerCase().replace(/[^a-z0-9]/g, "")

export const applyDisclosureRedaction = (
  payload: unknown,
  redactedFields: ReadonlyArray<string>,
  maxRows?: number | undefined
): { readonly redacted: unknown; readonly redactedFieldCount: number; readonly rowCount?: number | undefined } => {
  const blocked = new Set(
    redactedFields
      .map(normalizeFieldName)
      .filter((f) => f.length > 0)
  )
  let redactedFieldCount = 0
  let rowCount: number | undefined

  const visit = (val: unknown, isRootArray = false): unknown => {
    if (Array.isArray(val)) {
      const sliced =
        isRootArray && maxRows !== undefined && maxRows > 0
          ? val.slice(0, maxRows)
          : val
      if (isRootArray) {
        rowCount = sliced.length
      }
      return sliced.map((item) => visit(item, false))
    }
    if (val !== null && typeof val === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (blocked.has(normalizeFieldName(k))) {
          out[k] = "[REDACTED]"
          redactedFieldCount += 1
        } else {
          out[k] = visit(v, false)
        }
      }
      return out
    }
    return val
  }

  if (
    payload !== null &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    Array.isArray((payload as Record<string, unknown>)["rows"])
  ) {
    const rec = payload as Record<string, unknown>
    const cleanRows = visit(rec["rows"], true)
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      if (k === "rows") {
        rest["rows"] = cleanRows
      } else if (blocked.has(normalizeFieldName(k))) {
        rest[k] = "[REDACTED]"
        redactedFieldCount += 1
      } else {
        rest[k] = visit(v, false)
      }
    }
    return { redacted: rest, redactedFieldCount, rowCount }
  }

  const redacted = visit(payload, Array.isArray(payload))
  return { redacted, redactedFieldCount, ...(rowCount !== undefined ? { rowCount } : {}) }
}

export const evaluateCapabilityInvocationPolicy = (params: {
  readonly capability: ScopedCapabilityRecord
  readonly grants: ReadonlyArray<ScopedCapabilityGrantRecord>
  readonly callerAccountId: string
  readonly callerTeamIds: ReadonlySet<string>
  readonly callerProjectIds: ReadonlySet<string>
  readonly isMutation: boolean
  readonly hasApprovedInteraction: boolean
  readonly nowMs: number
}):
  | { readonly decision: "allow"; readonly grant: ScopedCapabilityGrantRecord }
  | { readonly decision: "suspend_for_approval"; readonly grant: ScopedCapabilityGrantRecord; readonly reason: string }
  | { readonly decision: "deny"; readonly reason: string } => {
  const {
    capability,
    grants,
    callerAccountId,
    callerTeamIds,
    callerProjectIds,
    isMutation,
    hasApprovedInteraction,
    nowMs
  } = params

  if (capability.status === "revoked") {
    return { decision: "deny", reason: `Capability "${capability.name}" has been revoked.` }
  }

  const activeGrants = grants.filter((g) => {
    if (g.capabilityId !== capability.capabilityId) return false
    if (g.revokedAtMs !== undefined) return false
    if (g.expiresAtMs <= nowMs) return false
    const matchesPrincipal =
      (g.principalKind === "account" && g.principalId === callerAccountId) ||
      (g.principalKind === "team" && callerTeamIds.has(g.principalId)) ||
      (g.principalKind === "project" && callerProjectIds.has(g.principalId)) ||
      g.principalId === "*"
    if (!matchesPrincipal) return false
    if (isMutation) return g.effects.writes
    return g.effects.reads || g.effects.writes
  })

  const grant = activeGrants[0]
  if (!grant) {
    return {
      decision: "deny",
      reason: isMutation
        ? `No active operational write grant for capability "${capability.name}".`
        : `No active read grant for capability "${capability.name}".`
    }
  }

  if (isMutation && !capability.declaredEffects.writes) {
    return {
      decision: "deny",
      reason: `Capability "${capability.name}" does not declare write effects.`
    }
  }

  if (
    isMutation &&
    (capability.writeApprovalPolicy === "always" || capability.writeApprovalPolicy === "conditional") &&
    !hasApprovedInteraction
  ) {
    return {
      decision: "suspend_for_approval",
      grant,
      reason: `Capability "${capability.name}" requires ${capability.writeApprovalPolicy} write approval.`
    }
  }

  return { decision: "allow", grant }
}
