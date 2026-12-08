import { Effect, Layer, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  ActionInvokeRequestSchema,
  CatalogDocsReadInputSchema,
  ResourceTagRecordSchema,
  TagAssignInputSchema,
  TagDeleteInputSchema,
  TaggedResourceRefSchema,
  TagItemsInputSchema,
  TagListInputSchema,
  TagOfInputSchema,
  TagRenameInputSchema
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type ActionCallerContext,
  ActionInvokeService,
  type ActionInvokeServiceApi
} from "../server/ActionInvokeService.ts"
import type { ActionInvokeError } from "../server/actionInvokeTypes.ts"
import {
  ACTION_BUS_MCP_WRITE_TOOLS,
  McpCurrentAccount,
  type McpAccountContext
} from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { ACTION_BUS_MCP_WRITE_TOOLS }

export const ACTION_BUS_MCP_TOOL_NAMES = [
  "tag_assign",
  "tag_unassign",
  "tag_items",
  "tag_of",
  "tag_list",
  "tag_rename",
  "tag_delete",
  "read_openagents_docs",
  "invoke_workspace_action"
] as const

export const mcpAccountToCaller = (acc: McpAccountContext): ActionCallerContext => ({
  accountId: acc.accountId,
  kind: acc.credentialId ? "service_account" : acc.kind,
  label: acc.label,
  ...(acc.email ? { email: acc.email } : {}),
  sessionId: acc.sessionId,
  scopes: acc.scopes,
  origin: acc.origin,
  ...(acc.credentialId ? { credentialId: acc.credentialId } : {}),
  ...(acc.maxEffect ? { maxEffect: acc.maxEffect } : {}),
  ...(acc.allowedActions ? { allowedActions: acc.allowedActions } : {}),
  ...(acc.allowedTags ? { allowedTags: acc.allowedTags } : {}),
  ...(acc.pinnedScope ? { pinnedScope: acc.pinnedScope } : {})
})

export const callerToMcpAccount = (caller: ActionCallerContext): McpAccountContext => ({
  accountId: caller.accountId,
  kind: caller.kind === "dev" ? "dev" : "person",
  label: caller.label,
  ...(caller.email ? { email: caller.email } : {}),
  sessionId: caller.sessionId,
  scopes: caller.scopes,
  origin: caller.origin,
  ...(caller.credentialId ? { credentialId: caller.credentialId } : {}),
  ...(caller.maxEffect ? { maxEffect: caller.maxEffect } : {}),
  ...(caller.allowedActions ? { allowedActions: caller.allowedActions } : {}),
  ...(caller.allowedTags ? { allowedTags: caller.allowedTags } : {}),
  ...(caller.pinnedScope ? { pinnedScope: caller.pinnedScope } : {})
})

const mkTool = <Name extends string, P extends Schema.Top, S extends Schema.Top>(
  name: Name,
  description: string,
  parameters: P,
  success: S,
  ro: boolean,
  destr = false
) =>
  Tool.make(name, {
    description,
    parameters,
    success,
    failure: Schema.String,
    dependencies: [McpCurrentAccount]
  })
    .annotate(Tool.Readonly, ro)
    .annotate(Tool.Destructive, destr)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)

const TagAssignTool = mkTool(
  "tag_assign",
  "Atomically assign a workspace tag across 1..200 resources.",
  TagAssignInputSchema,
  Schema.Struct({ tag: ResourceTagRecordSchema, added_count: Schema.Number }),
  false
)
const TagUnassignTool = mkTool(
  "tag_unassign",
  "Atomically remove a workspace tag from 1..200 resources.",
  TagAssignInputSchema,
  Schema.Struct({ tag: ResourceTagRecordSchema, removed_count: Schema.Number }),
  false
)
const TagItemsTool = mkTool(
  "tag_items",
  "List resources carrying a workspace tag.",
  TagItemsInputSchema,
  Schema.Struct({
    tag: Schema.NullOr(ResourceTagRecordSchema),
    items: Schema.Array(TaggedResourceRefSchema),
    count: Schema.Number
  }),
  true
)
const TagOfTool = mkTool(
  "tag_of",
  "List workspace tags assigned to a resource.",
  TagOfInputSchema,
  Schema.Struct({ tags: Schema.Array(ResourceTagRecordSchema), count: Schema.Number }),
  true
)
const TagListTool = mkTool(
  "tag_list",
  "List workspace tags in a scope.",
  TagListInputSchema,
  Schema.Struct({ tags: Schema.Array(ResourceTagRecordSchema), count: Schema.Number }),
  true
)
const TagRenameTool = mkTool(
  "tag_rename",
  "Rename a workspace tag with CAS expected_revision.",
  TagRenameInputSchema,
  Schema.Struct({ tag: ResourceTagRecordSchema }),
  false,
  true
)
const TagDeleteTool = mkTool(
  "tag_delete",
  "Delete a workspace tag with CAS expected_revision.",
  TagDeleteInputSchema,
  Schema.Struct({ deleted: Schema.Boolean, tag_id: Schema.String }),
  false,
  true
)
const ReadOpenAgentsDocsTool = mkTool(
  "read_openagents_docs",
  "Read `openagents-docs:///index.md` or search guides and action contracts (`query`).",
  CatalogDocsReadInputSchema,
  Schema.Unknown,
  true
)
const InvokeWorkspaceActionTool = mkTool(
  "invoke_workspace_action",
  "Invoke any versioned `openagents.<domain>.<verb>` workspace action (governance, credentials, approvals, events, workflows, cutoffs, tags) under the caller's live boundaries.",
  ActionInvokeRequestSchema,
  Schema.Unknown,
  false
)

export const ActionBusMcpToolkit = Toolkit.make(
  TagAssignTool,
  TagUnassignTool,
  TagItemsTool,
  TagOfTool,
  TagListTool,
  TagRenameTool,
  TagDeleteTool,
  ReadOpenAgentsDocsTool,
  InvokeWorkspaceActionTool
)

const formatActionBusError = (err: ActionInvokeError): string =>
  err.reference ? `${err.code} (${err.reference}): ${err.message}` : `${err.code}: ${err.message}`

const callBus = <T>(
  actionInvoke: ActionInvokeServiceApi,
  action: string,
  input: Readonly<Record<string, unknown>>,
  target: string
): Effect.Effect<T, ActionInvokeError, McpCurrentAccount> =>
  Effect.gen(function*() {
    const account = yield* McpCurrentAccount
    const env = yield* actionInvoke.invoke({
      caller: mcpAccountToCaller(account),
      request: { action, input, options: { version: 1 } }
    })
    return env.result as T
  }).pipe(withMcpSpan({ method: "tools/call", target }))

const callBusTool = <T>(
  actionInvoke: ActionInvokeServiceApi,
  action: string,
  input: Readonly<Record<string, unknown>>,
  target: string
) => callBus<T>(actionInvoke, action, input, target).pipe(Effect.mapError(formatActionBusError))

export const makeActionBusToolkitHandlers = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
}) =>
  ActionBusMcpToolkit.toLayer({
    tag_assign: (a) => callBusTool(deps.actionInvoke, "openagents.tag.assign", a as Record<string, unknown>, "tag_assign"),
    tag_unassign: (a) => callBusTool(deps.actionInvoke, "openagents.tag.unassign", a as Record<string, unknown>, "tag_unassign"),
    tag_items: (a) => callBusTool(deps.actionInvoke, "openagents.tag.items", a as Record<string, unknown>, "tag_items"),
    tag_of: (a) => callBusTool(deps.actionInvoke, "openagents.tag.of", a as Record<string, unknown>, "tag_of"),
    tag_list: (a) => callBusTool(deps.actionInvoke, "openagents.tag.list", a as Record<string, unknown>, "tag_list"),
    tag_rename: (a) => callBusTool(deps.actionInvoke, "openagents.tag.rename", a as Record<string, unknown>, "tag_rename"),
    tag_delete: (a) => callBusTool(deps.actionInvoke, "openagents.tag.delete", a as Record<string, unknown>, "tag_delete"),
    read_openagents_docs: (a) =>
      callBusTool(deps.actionInvoke, "openagents.docs.catalog_read", a as Record<string, unknown>, "read_openagents_docs"),
    invoke_workspace_action: (req) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.actionInvoke
          .invoke({ caller: mcpAccountToCaller(account), request: req })
          .pipe(Effect.mapError(formatActionBusError))
      }).pipe(withMcpSpan({ method: "tools/call", target: "invoke_workspace_action" }))
  })

export const makeActionBusControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const svcOpt = yield* Effect.serviceOption(ActionInvokeService)
      const actionInvoke =
        svcOpt._tag === "Some" ? svcOpt.value : ActionInvokeService.makeMemory()
      return McpServer.toolkit(ActionBusMcpToolkit).pipe(
        Layer.provide(makeActionBusToolkitHandlers({ actionInvoke }))
      )
    })
  )
