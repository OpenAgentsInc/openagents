// Firm reason: 1 (Shared Effect Schemas and version-header helpers for Wave 5 /v1 Messages, Responses, Batches, Files, Skills, Profiles, Managed Agents, Sessions, Environments, Deployments, and Webhooks parity).
import * as Schema from "effect/Schema"
import { estimateContextTokens, ProResourceOwnerScopeSchema } from "./pro-context.ts"

export const CANONICAL_PLATFORM_API_VERSION = "2026-10-21" as const

export const SUPPORTED_PLATFORM_API_VERSIONS: ReadonlySet<string> = new Set([
  "2026-10-21",
  "2026-07-28",
  "2025-04-15",
  "2024-10-22",
  "2023-06-01"
])

export const validatePlatformVersionHeader = (
  rawVersion: string | undefined
): { readonly ok: true; readonly effectiveVersion: string } | { readonly ok: false; readonly reason: string } => {
  const trimmed = (rawVersion ?? "").trim()
  if (trimmed.length === 0) {
    return { ok: true, effectiveVersion: CANONICAL_PLATFORM_API_VERSION }
  }
  if (!SUPPORTED_PLATFORM_API_VERSIONS.has(trimmed)) {
    return {
      ok: false,
      reason: `Unsupported API version "${trimmed}". Supported versions include ${CANONICAL_PLATFORM_API_VERSIONS}.`
    }
  }
  return { ok: true, effectiveVersion: trimmed }
}

const CANONICAL_PLATFORM_API_VERSIONS = Array.from(SUPPORTED_PLATFORM_API_VERSIONS).join(", ")

export const estimatePayloadTokens = (payload: unknown): number => {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload ?? "")
  return Math.max(1, estimateContextTokens(serialized))
}

// ---- `/v1/messages`, `/v1/responses`, & `/v1/*/batches` ----

export const V1MessageItemSchema = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "system"]),
  content: Schema.Unknown
})

export const V1MessagesRequestSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  max_tokens: Schema.optional(Schema.Number),
  system: Schema.optional(Schema.Unknown),
  messages: Schema.Array(V1MessageItemSchema),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  temperature: Schema.optional(Schema.Number),
  stream: Schema.optional(Schema.Boolean),
  user_override: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String)
})
export type V1MessagesRequest = typeof V1MessagesRequestSchema.Type

export const V1ChatCompletionsRequestSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  messages: Schema.Array(V1MessageItemSchema),
  max_tokens: Schema.optional(Schema.Number),
  max_completion_tokens: Schema.optional(Schema.Number),
  temperature: Schema.optional(Schema.Number),
  stream: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  user_override: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String)
})
export type V1ChatCompletionsRequest = typeof V1ChatCompletionsRequestSchema.Type

export const V1CountTokensRequestSchema = Schema.Struct({
  model: Schema.String,
  system: Schema.optional(Schema.Unknown),
  messages: Schema.optional(Schema.Array(V1MessageItemSchema)),
  input: Schema.optional(Schema.Unknown),
  tools: Schema.optional(Schema.Array(Schema.Unknown))
})
export type V1CountTokensRequest = typeof V1CountTokensRequestSchema.Type

export const V1ResponsesRequestSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  input: Schema.Unknown,
  instructions: Schema.optional(Schema.String),
  max_output_tokens: Schema.optional(Schema.Number),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  stream: Schema.optional(Schema.Boolean),
  store: Schema.optional(Schema.Boolean),
  user_override: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String)
})
export type V1ResponsesRequest = typeof V1ResponsesRequestSchema.Type

export const V1BatchRequestItemSchema = Schema.Struct({
  custom_id: Schema.String,
  params: Schema.Record(Schema.String, Schema.Unknown)
})

export const V1CreateBatchRequestSchema = Schema.Struct({
  requests: Schema.Array(V1BatchRequestItemSchema)
})
export type V1CreateBatchRequest = typeof V1CreateBatchRequestSchema.Type

// ---- `/v1/files`, `/v1/skills`, `/v1/user_profiles`, `/v1/webhook_endpoints` ----

export const V1CreateFileRequestSchema = Schema.Struct({
  filename: Schema.String,
  mime_type: Schema.optional(Schema.String),
  content: Schema.String,
  encoding: Schema.optional(Schema.Literals(["utf8", "base64"])),
  scope_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["upload", "generated_output", "skill_bundle", "session_mount"]))
})
export type V1CreateFileRequest = typeof V1CreateFileRequestSchema.Type

export const V1UpsertSkillRequestSchema = Schema.Struct({
  name: Schema.String,
  display_title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  skill_md: Schema.String,
  allowed_operations: Schema.optional(Schema.Array(Schema.String)),
  owner_scope: Schema.optional(Schema.Literals(["openagents", "account", "team", "project"])),
  owner_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type V1UpsertSkillRequest = typeof V1UpsertSkillRequestSchema.Type

export const V1CreateSkillVersionRequestSchema = Schema.Struct({
  version: Schema.String,
  skill_md: Schema.String,
  description: Schema.optional(Schema.String),
  allowed_operations: Schema.optional(Schema.Array(Schema.String))
})
export type V1CreateSkillVersionRequest = typeof V1CreateSkillVersionRequestSchema.Type

export const V1UpsertUserProfileRequestSchema = Schema.Struct({
  external_user_id: Schema.optional(Schema.String),
  display_name: Schema.optional(Schema.String),
  traits: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  preferences: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  memory_store_id: Schema.optional(Schema.String),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type V1UpsertUserProfileRequest = typeof V1UpsertUserProfileRequestSchema.Type

export const V1UpsertWebhookEndpointRequestSchema = Schema.Struct({
  url: Schema.String,
  event_types: Schema.Array(Schema.String),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  disabled_reason: Schema.optional(Schema.String)
})
export type V1UpsertWebhookEndpointRequest = typeof V1UpsertWebhookEndpointRequestSchema.Type

// ---- Managed Agents (`/v1/agents`), Sessions (`/v1/sessions`), Environments (`/v1/environments`), Deployments (`/v1/deployments`) ----

export const V1UpsertAgentRequestSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  model: Schema.String,
  effort: Schema.optional(Schema.String),
  inference_geo: Schema.optional(Schema.String),
  system: Schema.optional(Schema.String),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
  skills: Schema.optional(Schema.Array(Schema.Unknown)),
  mcp_servers: Schema.optional(Schema.Array(Schema.Unknown)),
  multiagent: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  autonomy: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  expected_version: Schema.optional(Schema.Number),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type V1UpsertAgentRequest = typeof V1UpsertAgentRequestSchema.Type

export const V1CreateManagedSessionRequestSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  agent_id: Schema.optional(Schema.String),
  agent_version: Schema.optional(Schema.Number),
  agent_overrides: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  environment_id: Schema.optional(Schema.String),
  desktop_host_id: Schema.optional(Schema.String),
  vault_ids: Schema.optional(Schema.Array(Schema.String)),
  memory_store_ids: Schema.optional(Schema.Array(Schema.String)),
  budget_usd_micros: Schema.optional(Schema.Number),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type V1CreateManagedSessionRequest = typeof V1CreateManagedSessionRequestSchema.Type

export const V1UpdateManagedSessionRequestSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  budget_usd_micros: Schema.optional(Schema.Number)
})
export type V1UpdateManagedSessionRequest = typeof V1UpdateManagedSessionRequestSchema.Type

export const V1ManagedEventItemInputSchema = Schema.Struct({
  type: Schema.String,
  thread_id: Schema.optional(Schema.String),
  data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  content: Schema.optional(Schema.Unknown)
})

export const V1AppendManagedEventsRequestSchema = Schema.Struct({
  events: Schema.Array(V1ManagedEventItemInputSchema)
})
export type V1AppendManagedEventsRequest = typeof V1AppendManagedEventsRequestSchema.Type

export const V1UpsertSessionResourceRequestSchema = Schema.Struct({
  kind: Schema.Literals(["file", "github_repository", "git_repo", "connector_mount", "memory_store"]),
  source_ref_id: Schema.String,
  mount_path: Schema.String,
  access_mode: Schema.optional(Schema.Literals(["read_only", "read_write"])),
  repo_ref: Schema.optional(Schema.String)
})
export type V1UpsertSessionResourceRequest = typeof V1UpsertSessionResourceRequestSchema.Type

export const V1UpsertEnvironmentRequestSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["cloud", "self_hosted"])),
  networking_type: Schema.optional(Schema.Literals(["unrestricted", "limited", "none"])),
  allowed_hosts: Schema.optional(Schema.Array(Schema.String)),
  packages: Schema.optional(Schema.Array(Schema.String)),
  desktop_host_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type V1UpsertEnvironmentRequest = typeof V1UpsertEnvironmentRequestSchema.Type

export const V1UpsertDeploymentRequestSchema = Schema.Struct({
  name: Schema.String,
  agent_id: Schema.String,
  agent_version: Schema.optional(Schema.Number),
  environment_id: Schema.String,
  vault_ids: Schema.optional(Schema.Array(Schema.String)),
  memory_store_ids: Schema.optional(Schema.Array(Schema.String)),
  trigger_kind: Schema.optional(Schema.Literals(["cron", "webhook", "manual"])),
  cron_expression: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  budget_usd_micros: Schema.optional(Schema.Number),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type V1UpsertDeploymentRequest = typeof V1UpsertDeploymentRequestSchema.Type
