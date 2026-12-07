import * as Schema from "effect/Schema";

/**
 * Shared Effect Schemas for OpenAgents Protocol (`openagents.*.v1`) primitives
 * and `/v1` Messages & Managed Agents Platform API (`2026-10-21` + Beta) parity.
 */

export const MetadataRecordSchema = Schema.Record(Schema.String, Schema.String);
export type MetadataRecord = typeof MetadataRecordSchema.Type;

export const ResourceOwnerScopeSchema = Schema.Literals([
  "account",
  "team",
  "project",
]);
export type ResourceOwnerScope = typeof ResourceOwnerScopeSchema.Type;

export const SkillOwnerScopeSchema = Schema.Literals([
  "openagents",
  "account",
  "team",
  "project",
]);
export type SkillOwnerScope = typeof SkillOwnerScopeSchema.Type;

export const ContextScopeSchema = Schema.Literals([
  "session",
  "user",
  "project",
  "team",
  "public",
]);
export type ContextScope = typeof ContextScopeSchema.Type;

export const ResourceVisibilitySchema = Schema.Literals([
  "private",
  "team",
  "public",
]);
export type ResourceVisibility = typeof ResourceVisibilitySchema.Type;

// ---- 1. Interactions (`openagents.session.v1.Interaction` + Workflow `ask()`) ----

export const InteractionTargetKindSchema = Schema.Literals([
  "conversation",
  "managed_session",
  "workflow_run",
  "work_item",
  "capability_call",
  "acp_delegation",
]);
export type InteractionTargetKind = typeof InteractionTargetKindSchema.Type;

export const InteractionKindSchema = Schema.Literals([
  "question",
  "approval",
  "tool_approval",
  "custom_tool",
  "disclosure_signoff",
  "action_approval",
  "elicitation",
  "secret_request",
  "review",
]);
export type InteractionKind = typeof InteractionKindSchema.Type;

export const InteractionStateSchema = Schema.Literals([
  "open",
  "delivered",
  "viewed",
  "resolved",
  "withdrawn",
  "expired",
]);
export type InteractionState = typeof InteractionStateSchema.Type;

export const InteractionResumeModeSchema = Schema.Literals(["auto", "confirm"]);
export type InteractionResumeMode = typeof InteractionResumeModeSchema.Type;

export const InteractionChannelSchema = Schema.Literals([
  "in_app",
  "email",
  "slack",
  "sms",
  "push",
  "webhook",
  "mcp_app",
]);
export type InteractionChannel = typeof InteractionChannelSchema.Type;

export const InteractionChoiceSchema = Schema.Struct({
  choiceId: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String),
  recommended: Schema.optional(Schema.Boolean),
  requireReason: Schema.optional(Schema.Boolean),
});
export type InteractionChoice = typeof InteractionChoiceSchema.Type;

export const InteractionContextLinkSchema = Schema.Struct({
  label: Schema.String,
  url: Schema.String,
});
export type InteractionContextLink = typeof InteractionContextLinkSchema.Type;

export const InteractionExternalBindingSchema = Schema.Struct({
  channel: InteractionChannelSchema,
  recipient: Schema.String,
  externalMessageId: Schema.optional(Schema.String),
  externalThreadId: Schema.optional(Schema.String),
  replyTokenDigest: Schema.String,
  dispatchedAtMs: Schema.Number,
});
export type InteractionExternalBinding =
  typeof InteractionExternalBindingSchema.Type;

// ---- 2. Work Graph (`openagents.work.v1.Item`) ----

export const WorkItemKindSchema = Schema.Literals([
  "work",
  "initiative",
  "project",
  "milestone",
  "cycle",
  "decision",
]);
export type WorkItemKind = typeof WorkItemKindSchema.Type;

export const WorkItemStateSchema = Schema.Literals([
  "open",
  "in_progress",
  "blocked",
  "resolved",
  "cancelled",
  "superseded",
  "archived",
]);
export type WorkItemState = typeof WorkItemStateSchema.Type;

export const WorkItemDispositionSchema = Schema.Literals([
  "keep_full",
  "keep_reduced",
  "defer",
  "cut",
  "accepted",
  "rejected",
]);
export type WorkItemDisposition = typeof WorkItemDispositionSchema.Type;

export const WorkRelationTypeSchema = Schema.Literals([
  "parent",
  "blocks",
  "related",
  "duplicate",
  "supersedes",
]);
export type WorkRelationType = typeof WorkRelationTypeSchema.Type;

export const WorkRelationSchema = Schema.Struct({
  type: WorkRelationTypeSchema,
  targetWorkItemId: Schema.String,
  evidenceRefs: Schema.optional(Schema.Array(Schema.String)),
});
export type WorkRelation = typeof WorkRelationSchema.Type;

export const WorkExternalSourceSchema = Schema.Struct({
  system: Schema.Literals(["github", "linear", "nostr_nip34", "spec_import"]),
  externalId: Schema.String,
  url: Schema.optional(Schema.String),
  revision: Schema.optional(Schema.String),
});
export type WorkExternalSource = typeof WorkExternalSourceSchema.Type;

// ---- 3. Context, Memory Stores & Hybrid RAG (`openagents.context.v1` + `/v1/memory_stores`) ----

export const ContextSourceKindSchema = Schema.Literals([
  "memory_fact",
  "memory_store",
  "library_item",
  "connector_file",
  "repo_doc",
  "conversation_digest",
  "work_item",
]);
export type ContextSourceKind = typeof ContextSourceKindSchema.Type;

export const ContextAuthorityTierSchema = Schema.Literals([
  "approved_spec",
  "policy",
  "memory",
  "document",
  "digest",
]);
export type ContextAuthorityTier = typeof ContextAuthorityTierSchema.Type;

export const MemoryStoreStatusSchema = Schema.Literals(["active", "archived"]);
export type MemoryStoreStatus = typeof MemoryStoreStatusSchema.Type;

export const MemoryVersionOperationSchema = Schema.Literals([
  "created",
  "modified",
  "deleted",
]);
export type MemoryVersionOperation = typeof MemoryVersionOperationSchema.Type;

export const MemoryActorTypeSchema = Schema.Literals([
  "session_actor",
  "api_actor",
  "user_actor",
]);
export type MemoryActorType = typeof MemoryActorTypeSchema.Type;

// ---- 4. Capabilities, Grants, Policy & Vaults (`openagents.capability.v1`, `policy.v1`, `/v1/vaults`) ----

export const CapabilityProfileSchema = Schema.Literals([
  "native",
  "executor",
  "plugin",
  "adapter",
  "service",
]);
export type CapabilityProfile = typeof CapabilityProfileSchema.Type;

export const CapabilityTransportSchema = Schema.Literals([
  "subprocess",
  "acp",
  "http",
  "nostr_cj",
  "mcp",
]);
export type CapabilityTransport = typeof CapabilityTransportSchema.Type;

export const CapabilityEffectsDocSchema = Schema.Struct({
  reads: Schema.Boolean,
  writes: Schema.Boolean,
  network: Schema.Boolean,
  process: Schema.Boolean,
  delegates: Schema.Boolean,
  allowedPaths: Schema.optional(Schema.Array(Schema.String)),
  allowedHosts: Schema.optional(Schema.Array(Schema.String)),
  maxCallsPerRun: Schema.optional(Schema.Number),
  maxRows: Schema.optional(Schema.Number),
});
export type CapabilityEffectsDoc = typeof CapabilityEffectsDocSchema.Type;

export const CapabilityWriteApprovalPolicySchema = Schema.Literals([
  "never",
  "conditional",
  "always",
]);
export type CapabilityWriteApprovalPolicy =
  typeof CapabilityWriteApprovalPolicySchema.Type;

export const CapabilityImplKindSchema = Schema.Literals([
  "declarative_pipeline",
  "sandbox_script",
  "mcp_proxy",
  "acp_delegate",
]);
export type CapabilityImplKind = typeof CapabilityImplKindSchema.Type;

export const CapabilityLifecycleStatusSchema = Schema.Literals([
  "draft",
  "evaluated",
  "admitted",
  "revoked",
]);
export type CapabilityLifecycleStatus =
  typeof CapabilityLifecycleStatusSchema.Type;

export const GrantPrincipalKindSchema = Schema.Literals([
  "account",
  "team_role",
  "agent",
  "runtime",
]);
export type GrantPrincipalKind = typeof GrantPrincipalKindSchema.Type;

export const GrantPurposeSchema = Schema.Literals([
  "evaluation",
  "operational",
]);
export type GrantPurpose = typeof GrantPurposeSchema.Type;

export const VaultStatusSchema = Schema.Literals(["active", "archived"]);
export type VaultStatus = typeof VaultStatusSchema.Type;

export const VaultAuthTypeSchema = Schema.Literals([
  "mcp_oauth",
  "static_bearer",
  "environment_variable",
]);
export type VaultAuthType = typeof VaultAuthTypeSchema.Type;

export const VaultTokenEndpointAuthSchema = Schema.Literals([
  "none",
  "client_secret_basic",
  "client_secret_post",
]);
export type VaultTokenEndpointAuth = typeof VaultTokenEndpointAuthSchema.Type;

export const EnvironmentNetworkingTypeSchema = Schema.Literals([
  "limited",
  "unrestricted",
]);
export type EnvironmentNetworkingType =
  typeof EnvironmentNetworkingTypeSchema.Type;

// ---- 5. Managed Agents, Sessions, Threads, Events & Platform `/v1` Resources ----

export const ManagedAgentStatusSchema = Schema.Literals(["active", "archived"]);
export type ManagedAgentStatus = typeof ManagedAgentStatusSchema.Type;

export const ManagedSessionStatusSchema = Schema.Literals([
  "idle",
  "running",
  "rescheduled",
  "requires_action",
  "terminated",
]);
export type ManagedSessionStatus = typeof ManagedSessionStatusSchema.Type;

export const ManagedThreadStatusSchema = Schema.Literals([
  "running",
  "idle",
  "rescheduling",
  "terminated",
]);
export type ManagedThreadStatus = typeof ManagedThreadStatusSchema.Type;

export const ManagedThreadRoleSchema = Schema.Literals([
  "primary",
  "subagent",
  "advisor",
  "workflow",
]);
export type ManagedThreadRole = typeof ManagedThreadRoleSchema.Type;

export const ManagedStopReasonTypeSchema = Schema.Literals([
  "end_turn",
  "requires_action",
  "retries_exhausted",
  "budget_reached",
]);
export type ManagedStopReasonType = typeof ManagedStopReasonTypeSchema.Type;

export const EvaluatedPermissionSchema = Schema.Literals([
  "allow",
  "ask",
  "deny",
]);
export type EvaluatedPermission = typeof EvaluatedPermissionSchema.Type;

export const ManagedUsageSchema = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheCreationInputTokens: Schema.Number,
  cacheReadInputTokens: Schema.Number,
  activeDurationMs: Schema.Number,
  costUsdMicros: Schema.Number,
});
export type ManagedUsage = typeof ManagedUsageSchema.Type;

export const ManagedSessionResourceKindSchema = Schema.Literals([
  "file",
  "github_repository",
  "memory_store",
  "connector_mount",
]);
export type ManagedSessionResourceKind =
  typeof ManagedSessionResourceKindSchema.Type;

export const SessionResourceAccessModeSchema = Schema.Literals([
  "read_only",
  "read_write",
]);
export type SessionResourceAccessMode =
  typeof SessionResourceAccessModeSchema.Type;

export const WorkspaceFileKindSchema = Schema.Literals([
  "upload",
  "generated",
  "export",
]);
export type WorkspaceFileKind = typeof WorkspaceFileKindSchema.Type;

export const InferenceBatchWireFormatSchema = Schema.Literals([
  "messages",
  "responses",
]);
export type InferenceBatchWireFormat =
  typeof InferenceBatchWireFormatSchema.Type;

export const InferenceBatchStatusSchema = Schema.Literals([
  "in_progress",
  "canceling",
  "ended",
  "canceled",
]);
export type InferenceBatchStatus = typeof InferenceBatchStatusSchema.Type;

export const InferenceBatchItemStatusSchema = Schema.Literals([
  "processing",
  "succeeded",
  "errored",
  "canceled",
  "expired",
]);
export type InferenceBatchItemStatus =
  typeof InferenceBatchItemStatusSchema.Type;

export const DeploymentTriggerKindSchema = Schema.Literals([
  "schedule",
  "webhook",
  "manual",
]);
export type DeploymentTriggerKind = typeof DeploymentTriggerKindSchema.Type;

export const DeploymentStatusSchema = Schema.Literals([
  "active",
  "paused",
  "archived",
]);
export type DeploymentStatus = typeof DeploymentStatusSchema.Type;

export const DeploymentRunPoolPositionSchema = Schema.Literals([
  "running",
  "queued",
]);
export type DeploymentRunPoolPosition =
  typeof DeploymentRunPoolPositionSchema.Type;

export const DeploymentRunErrorTypeSchema = Schema.Literals([
  "environment_archived",
  "agent_archived",
  "vault_not_found",
  "computer_not_granted",
  "session_rate_limited",
  "insufficient_balance",
  "service_unavailable",
]);
export type DeploymentRunErrorType = typeof DeploymentRunErrorTypeSchema.Type;

export const WebhookEndpointStatusSchema = Schema.Literals([
  "active",
  "disabled",
]);
export type WebhookEndpointStatus = typeof WebhookEndpointStatusSchema.Type;

export const EnvironmentKindSchema = Schema.Literals(["cloud", "self_hosted"]);
export type EnvironmentKind = typeof EnvironmentKindSchema.Type;
