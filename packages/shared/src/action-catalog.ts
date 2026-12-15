/**
 * Unified OpenAgents Versioned Action Catalog, `/api/v1/invoke` Wire Envelopes,
 * 7-Tier Effect Lattice, `view`-vs-`read` Redaction, and Cross-Resource System Tags (#14467).
 *
 * Pure TypeScript + Effect v4 Schema (browser, mobile, and Node safe).
 * Policy helpers mirror `#authority` `runtime/cloud/workspace-action-policy.coax` (`56/56` mutants killed).
 */
import { Schema } from "effect"

export const ACTION_EFFECT_KINDS = [
  "view",
  "read",
  "use",
  "write",
  "create",
  "manage",
  "grant"
] as const

export const ActionEffectKindSchema = Schema.Literals(ACTION_EFFECT_KINDS)
export type ActionEffectKind = typeof ActionEffectKindSchema.Type

export const ACTION_EFFECT_RANK: Readonly<Record<ActionEffectKind, number>> = {
  view: 0,
  read: 1,
  use: 2,
  write: 3,
  create: 4,
  manage: 5,
  grant: 6
}

export const ACTION_IDEMPOTENCY_KINDS = [
  "no_side_effects",
  "idempotency_key",
  "non_idempotent"
] as const

export const ActionIdempotencyKindSchema = Schema.Literals(ACTION_IDEMPOTENCY_KINDS)
export type ActionIdempotencyKind = typeof ActionIdempotencyKindSchema.Type

export const ACTION_OUTCOME_STATES = ["not_started", "unknown"] as const
export const ActionOutcomeStateSchema = Schema.Literals(ACTION_OUTCOME_STATES)
export type ActionOutcomeState = typeof ActionOutcomeStateSchema.Type

export const ROW_ACCESS_MODES = ["view", "read"] as const
export const RowAccessModeSchema = Schema.Literals(ROW_ACCESS_MODES)
export type RowAccessMode = typeof RowAccessModeSchema.Type

export const ACTION_SCOPE_KINDS = ["account", "team", "project"] as const
export const ActionScopeKindSchema = Schema.Literals(ACTION_SCOPE_KINDS)
export type ActionScopeKind = typeof ActionScopeKindSchema.Type

export const WA_MAX_GET_URL_BYTES = 8192
export const WA_MAX_TAG_BATCH = 200
export const WA_MAX_TAG_NAME_LENGTH = 128

/**
 * Mirrors `runtime/cloud/workspace-action-policy.coax` `wa_effect_satisfies`.
 */
export const effectSatisfies = (
  heldMaxEffect: ActionEffectKind,
  requiredEffect: ActionEffectKind
): boolean => {
  const held = ACTION_EFFECT_RANK[heldMaxEffect]
  const req = ACTION_EFFECT_RANK[requiredEffect]
  if (held === undefined || req === undefined) return false
  return held >= req
}

/**
 * Mirrors `runtime/cloud/workspace-action-policy.coax` `wa_row_access_mode`.
 */
export const resolveRowAccessMode = (
  canView: boolean,
  canRead: boolean
): "hidden" | RowAccessMode => {
  if (!canView) return "hidden"
  if (canRead) return "read"
  return "view"
}

export type GetInvokeAdmissionResult =
  | "admit"
  | "invalid_version"
  | "url_too_long"
  | "side_effect_forbidden"

/**
 * Mirrors `runtime/cloud/workspace-action-policy.coax` `wa_get_invoke_admit`.
 */
export const admitGetInvoke = (
  idempotency: ActionIdempotencyKind,
  urlBytes: number,
  version: number
): GetInvokeAdmissionResult => {
  if (!Number.isInteger(version) || version <= 0) return "invalid_version"
  if (!Number.isInteger(urlBytes) || urlBytes <= 0 || urlBytes > WA_MAX_GET_URL_BYTES) {
    return "url_too_long"
  }
  if (idempotency !== "no_side_effects") return "side_effect_forbidden"
  return "admit"
}

export type CasRevisionAdmissionResult = "ok" | "missing" | "conflict"

/**
 * Mirrors `runtime/cloud/workspace-action-policy.coax` `wa_cas_revision_admit`.
 */
export const admitCasRevision = (
  requiresCas: boolean,
  expectedRevision: number | undefined | null,
  currentRevision: number
): CasRevisionAdmissionResult => {
  if (!requiresCas) return "ok"
  if (
    expectedRevision === undefined ||
    expectedRevision === null ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision <= 0
  ) {
    return "missing"
  }
  if (expectedRevision !== currentRevision) return "conflict"
  return "ok"
}

/**
 * Mirrors `runtime/cloud/workspace-action-policy.coax` `wa_should_emit_policy_hints`.
 */
export const shouldEmitPolicyHints = (params: {
  readonly isDenied: boolean
  readonly hasForbidMatch: boolean
  readonly violatesBoundary: boolean
  readonly violatesProtected: boolean
  readonly candidatePolicyIds: ReadonlyArray<string>
}): boolean =>
  params.isDenied &&
  !params.hasForbidMatch &&
  !params.violatesBoundary &&
  !params.violatesProtected &&
  params.candidatePolicyIds.length > 0

/**
 * Mirrors `runtime/cloud/workspace-action-policy.coax` `wa_tag_batch_admit`.
 */
export const admitTagBatch = (targetCount: number, tagName: string): boolean => {
  const byteLen = new TextEncoder().encode(tagName).byteLength
  return (
    Number.isInteger(targetCount) &&
    targetCount >= 1 &&
    targetCount <= WA_MAX_TAG_BATCH &&
    byteLen >= 1 &&
    byteLen <= WA_MAX_TAG_NAME_LENGTH
  )
}

/**
 * Projects dotted action names (`openagents.tag.assign`) to MCP `--` tool names
 * (`openagents--tag--assign`) and back.
 */
export const toMcpActionToolName = (actionName: string): string =>
  actionName.trim().replace(/\./g, "--")

export const fromMcpActionToolName = (mcpToolName: string): string =>
  mcpToolName.trim().replace(/--/g, ".")

/**
 * Infers canonical 7-tier `ActionEffectKind` from an action name and MCP tool annotations.
 */
export const inferActionEffect = (
  actionName: string,
  annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
  }
): ActionEffectKind => {
  const leaf = actionName.split(".").pop()?.toLowerCase() ?? ""
  if (
    leaf.includes("grant") ||
    leaf.includes("policy") ||
    leaf.includes("admit") ||
    leaf.includes("approval_profile")
  ) {
    return annotations.readOnlyHint ? "read" : "grant"
  }
  if (annotations.readOnlyHint) {
    if (
      leaf === "list" ||
      leaf.startsWith("list_") ||
      leaf.endsWith("_list") ||
      leaf === "search" ||
      leaf.startsWith("search_")
    ) {
      return "view"
    }
    return "read"
  }
  if (
    annotations.destructiveHint ||
    leaf === "delete" ||
    leaf.startsWith("delete_") ||
    leaf === "revoke" ||
    leaf.startsWith("revoke_") ||
    leaf === "update" ||
    leaf.startsWith("update_") ||
    leaf === "rename" ||
    leaf === "rotate" ||
    leaf === "activate"
  ) {
    return "manage"
  }
  if (
    leaf === "create" ||
    leaf.startsWith("create_") ||
    leaf === "draft" ||
    leaf === "register" ||
    leaf === "publish"
  ) {
    return "create"
  }
  if (
    leaf === "assign" ||
    leaf === "unassign" ||
    leaf === "edit" ||
    leaf === "upsert" ||
    leaf.startsWith("upsert_") ||
    leaf === "append" ||
    leaf === "add"
  ) {
    return "write"
  }
  return "use"
}

export const inferActionIdempotency = (annotations: {
  readonly readOnlyHint: boolean
  readonly idempotentHint: boolean
}): ActionIdempotencyKind => {
  if (annotations.readOnlyHint) return "no_side_effects"
  if (annotations.idempotentHint) return "idempotency_key"
  return "idempotency_key"
}

export const canonicalJsonStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonStringify).join(",")}]`
  }
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(rec[k])}`).join(",")}}`
}

// ---- Wire Schemas for `/api/v1/invoke` & `/api/v1/catalog/export` ----

export const ActionQueryOptionsSchema = Schema.Struct({
  limit: Schema.optional(Schema.Number),
  cursor: Schema.optional(Schema.String),
  sort: Schema.optional(Schema.String),
  filter: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})
export type ActionQueryOptions = typeof ActionQueryOptionsSchema.Type

export const ActionInvokeOptionsSchema = Schema.Struct({
  version: Schema.optional(Schema.Number),
  idempotency_key: Schema.optional(Schema.String),
  query: Schema.optional(ActionQueryOptionsSchema)
})
export type ActionInvokeOptions = typeof ActionInvokeOptionsSchema.Type

export const ActionInvokeRequestSchema = Schema.Struct({
  action: Schema.String,
  input: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  options: Schema.optional(ActionInvokeOptionsSchema),
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String)
})
export type ActionInvokeRequest = typeof ActionInvokeRequestSchema.Type

export const ActionErrorDetailsSchema = Schema.Struct({
  outcome: ActionOutcomeStateSchema,
  reason: Schema.optional(Schema.String),
  policy_ids: Schema.optional(Schema.Array(Schema.String)),
  reference: Schema.optional(Schema.String),
  current_revision: Schema.optional(Schema.Number),
  available_versions: Schema.optional(Schema.Array(Schema.Number))
})
export type ActionErrorDetails = typeof ActionErrorDetailsSchema.Type

export const ActionInvokeErrorEnvelopeSchema = Schema.Struct({
  request_id: Schema.String,
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    details: ActionErrorDetailsSchema
  })
})
export type ActionInvokeErrorEnvelope = typeof ActionInvokeErrorEnvelopeSchema.Type

export const ActionInvokeSuccessEnvelopeSchema = Schema.Struct({
  request_id: Schema.String,
  action: Schema.String,
  options: Schema.Struct({
    version: Schema.Number,
    query: Schema.optional(ActionQueryOptionsSchema),
    replayed: Schema.optional(Schema.Boolean)
  }),
  result: Schema.Unknown
})
export type ActionInvokeSuccessEnvelope = typeof ActionInvokeSuccessEnvelopeSchema.Type

export interface ActionCatalogEntry {
  readonly name: string
  readonly mcpName: string
  readonly namespace: string
  readonly version: number
  readonly publisher: "openagents"
  readonly description: string
  readonly effect: ActionEffectKind
  readonly idempotency: ActionIdempotencyKind
  readonly inputSchema: unknown
  readonly outputSchema?: unknown | undefined
  readonly digest: string
}

export interface ActionCatalogExportResponse {
  readonly catalogMode: "scoped" | "all"
  readonly revision: number
  readonly count: number
  readonly actions: ReadonlyArray<ActionCatalogEntry>
}

// ---- Cross-Resource Workspace Tags (`openagents.tag.*`) ----

export const TaggedResourceRefSchema = Schema.Struct({
  resource_type: Schema.String,
  resource_id: Schema.String
})
export type TaggedResourceRef = typeof TaggedResourceRefSchema.Type

export const ResourceTagRecordSchema = Schema.Struct({
  tag_id: Schema.String,
  scope: ActionScopeKindSchema,
  scope_id: Schema.String,
  name: Schema.String,
  revision: Schema.Number,
  target_count: Schema.Number,
  created_at_ms: Schema.Number,
  updated_at_ms: Schema.Number
})
export type ResourceTagRecord = typeof ResourceTagRecordSchema.Type

export const TagAssignInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  tag: Schema.String,
  targets: Schema.Array(TaggedResourceRefSchema)
})
export type TagAssignInput = typeof TagAssignInputSchema.Type

export const TagRenameInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  tag_id: Schema.String,
  new_name: Schema.String,
  expected_revision: Schema.Number
})
export type TagRenameInput = typeof TagRenameInputSchema.Type

export const TagDeleteInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  tag_id: Schema.String,
  expected_revision: Schema.Number
})
export type TagDeleteInput = typeof TagDeleteInputSchema.Type

export const TagItemsInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  tag: Schema.String,
  resource_type: Schema.optional(Schema.String)
})
export type TagItemsInput = typeof TagItemsInputSchema.Type

export const TagOfInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  resource_type: Schema.String,
  resource_id: Schema.String
})
export type TagOfInput = typeof TagOfInputSchema.Type

export const TagListInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String)
})
export type TagListInput = typeof TagListInputSchema.Type

export const CatalogDocsReadInputSchema = Schema.Struct({
  uri: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number)
})
export type CatalogDocsReadInput = typeof CatalogDocsReadInputSchema.Type

// ---- OpenAgents RSI-as-a-Service (`openagents.rsi.*@v1`) ----

export const RSI_RUN_SHIFT_ACTION = "openagents.rsi.run_shift" as const
export const RSI_CONFIGURE_MUTATOR_ACTION = "openagents.rsi.configure_mutator" as const
export const RSI_MINE_BENCHMARK_ACTION = "openagents.rsi.mine_benchmark" as const

export const OPENAGENTS_RSI_ACTION_NAMES = [
  "openagents.rsi.bootstrap_dogfood",
  "openagents.rsi.calibrate",
  "openagents.rsi.claim_experiment",
  RSI_CONFIGURE_MUTATOR_ACTION,
  "openagents.rsi.create_loop",
  "openagents.rsi.evaluate_rung",
  "openagents.rsi.ledger",
  RSI_MINE_BENCHMARK_ACTION,
  "openagents.rsi.pause",
  "openagents.rsi.promote_or_rollback",
  "openagents.rsi.resume",
  RSI_RUN_SHIFT_ACTION,
  "openagents.rsi.start",
  "openagents.rsi.status",
  "openagents.rsi.synthesize_benchmark"
] as const

export type OpenAgentsRsiActionName = (typeof OPENAGENTS_RSI_ACTION_NAMES)[number]

export const RsiRunShiftInputSchema = Schema.Struct({
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  loop_id: Schema.String,
  fencing_epoch: Schema.optional(Schema.Number),
  conversation_id: Schema.optional(Schema.String),
  workspace_dir: Schema.optional(Schema.String),
  timeout_ms: Schema.optional(Schema.Number)
})
export type RsiRunShiftInput = typeof RsiRunShiftInputSchema.Type

// ---- Open Behavioral Surgery Marketplace (`openagents.surgery.*@v1`, #14548 / #14597) ----

export const SURGERY_POST_ORDER_ACTION = "openagents.surgery.post_order" as const
export const SURGERY_DELIVER_ADAPTER_ACTION = "openagents.surgery.deliver_adapter" as const
export const SURGERY_VERIFY_GATES_ACTION = "openagents.surgery.verify_gates" as const
export const SURGERY_SETTLE_AND_PUBLISH_ACTION = "openagents.surgery.settle_and_publish" as const
export const SURGERY_REVOKE_ADAPTER_ACTION = "openagents.surgery.revoke_adapter" as const
export const SURGERY_GET_JOB_ACTION = "openagents.surgery.get_job" as const
export const SURGERY_LIST_CATALOG_ACTION = "openagents.surgery.list_catalog" as const

export const OPENAGENTS_SURGERY_ACTION_NAMES = [
  SURGERY_DELIVER_ADAPTER_ACTION,
  SURGERY_GET_JOB_ACTION,
  SURGERY_LIST_CATALOG_ACTION,
  SURGERY_POST_ORDER_ACTION,
  SURGERY_REVOKE_ADAPTER_ACTION,
  SURGERY_SETTLE_AND_PUBLISH_ACTION,
  SURGERY_VERIFY_GATES_ACTION
] as const

export type OpenAgentsSurgeryActionName = (typeof OPENAGENTS_SURGERY_ACTION_NAMES)[number]
