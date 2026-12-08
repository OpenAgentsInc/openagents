// Firm reason: 1 (Effect v4 MCP 2026-07-28 control-plane toolkit for Waves 2–4 Scoped Memory, Hybrid Context RAG, Work Graph, Live MCP App Surfaces, and ACP Consultation).
import { Effect, Layer, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import { MemoryOpSchema, MemoryScopeSchema } from "@openagentsinc/shared/memory-ledger.ts"
import {
  ContextScopeSchema,
  ContextSelectResponseSchema,
  ContextSourceKindSchema
} from "@openagentsinc/shared/pro-context.ts"
import { AcpConsultResponseSchema } from "@openagentsinc/shared/pro-governance.ts"
import {
  LibraryRevisionRecordSchema,
  ProjectWorkGraphResponseSchema,
  renderInteractiveDecisionSurfaceHtml,
  WorkItemDispositionSchema,
  WorkItemKindSchema,
  WorkItemRecordSchema,
  WorkItemStateSchema
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { InteractionService, makeInteractionServiceImpl } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import {
  makeProContextServiceImpl,
  ProContextService,
  type ProContextServiceApi
} from "../server/ProContextService.ts"
import {
  makeProGovernanceServiceImpl,
  ProGovernanceService,
  type ProGovernanceServiceApi
} from "../server/ProGovernanceService.ts"
import {
  makeProWorkAndSurfaceServiceImpl,
  ProWorkAndSurfaceService,
  type ProWorkAndSurfaceServiceApi
} from "../server/ProWorkAndSurfaceService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { McpCurrentAccount, PRO_PRIMITIVES_MCP_WRITE_TOOLS } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { PRO_PRIMITIVES_MCP_WRITE_TOOLS }

export const PRO_PRIMITIVES_MCP_TOOL_NAMES = [
  "pro_context_select",
  "pro_memory_mutate",
  "pro_work_list",
  "pro_work_upsert",
  "pro_surface_publish",
  "pro_acp_consult"
] as const

const ProContextSelectTool = Tool.make("pro_context_select", {
  description:
    "Run ACL-before-rank hybrid BM25 + vector context selection across personal user memory, project specs/library, and team knowledge, returning ranked chunks and an EvidenceGraph (supersedes / contradicts).",
  parameters: Schema.Struct({
    project_id: Schema.String,
    query: Schema.String,
    scopes: Schema.optional(Schema.Array(ContextScopeSchema)),
    source_kinds: Schema.optional(Schema.Array(ContextSourceKindSchema)),
    max_chunks: Schema.optional(Schema.Number),
    max_tokens: Schema.optional(Schema.Number),
    include_superseded: Schema.optional(Schema.Boolean)
  }),
  success: ContextSelectResponseSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProMemoryMutateTool = Tool.make("pro_memory_mutate", {
  description:
    "Remember, revise, or forget a hash-chained standing instruction across user, project, team, or session memory with secret scanning.",
  parameters: Schema.Struct({
    scope: MemoryScopeSchema,
    scope_id: Schema.String,
    op: MemoryOpSchema,
    key: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String)
  }),
  success: Schema.Record(Schema.String, Schema.Unknown),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProWorkListTool = Tool.make("pro_work_list", {
  description:
    "List openagents.work.v1 work items, milestones, and decisions for a project alongside its risk-buffered engineer-day capacity rollup.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    kind: Schema.optional(WorkItemKindSchema),
    state: Schema.optional(WorkItemStateSchema),
    disposition: Schema.optional(WorkItemDispositionSchema)
  }),
  success: ProjectWorkGraphResponseSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProWorkUpsertTool = Tool.make("pro_work_upsert", {
  description:
    "Create or update a project Work Graph item (keep_full | keep_reduced | defer | cut) with optimistic expectedRevision and capacity rollup.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    work_item_id: Schema.optional(Schema.String),
    expected_revision: Schema.optional(Schema.Number),
    kind: Schema.optional(WorkItemKindSchema),
    title: Schema.String,
    body: Schema.optional(Schema.String),
    state: Schema.optional(WorkItemStateSchema),
    disposition: Schema.optional(WorkItemDispositionSchema),
    timebox_estimate_days: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    item: WorkItemRecordSchema,
    graph: ProjectWorkGraphResponseSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProSurfacePublishTool = Tool.make("pro_surface_publish", {
  description:
    "Publish or update an interactive MCP App live decision surface (text/html;profile=mcp-app) in the Project Library with immutable artv_ revision tracking. Pass optional `html` for custom agent-authored Darklit HTML/SVG/interactive UIs, or omit `html` to synthesize a quick decision card from `options`.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    item_id: Schema.optional(Schema.String),
    expected_revision: Schema.optional(Schema.Number),
    title: Schema.String,
    prompt: Schema.String,
    options: Schema.optional(Schema.Array(Schema.String)),
    html: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    itemId: Schema.String,
    revision: LibraryRevisionRecordSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const ProAcpConsultTool = Tool.make("pro_acp_consult", {
  description:
    "Consult a teammate's authorized agent context under DisclosurePolicy, returning grounded citations immediately or creating a 1-click disclosure_signoff Interaction.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    target_account_id: Schema.String,
    question: Schema.String,
    approved_interaction_id: Schema.optional(Schema.String)
  }),
  success: AcpConsultResponseSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const ProPrimitivesMcpToolkit = Toolkit.make(
  ProContextSelectTool,
  ProMemoryMutateTool,
  ProWorkListTool,
  ProWorkUpsertTool,
  ProSurfacePublishTool,
  ProAcpConsultTool
)

export const makeProPrimitivesToolkitHandlers = (deps: {
  readonly proContext: ProContextServiceApi
  readonly proGovernance: ProGovernanceServiceApi
  readonly proWorkAndSurface: ProWorkAndSurfaceServiceApi
}) =>
  ProPrimitivesMcpToolkit.toLayer({
    pro_context_select: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.proContext
          .selectProjectContext(account.accountId, params.project_id, {
            query: params.query,
            ...(params.scopes ? { scopes: params.scopes } : {}),
            ...(params.source_kinds ? { sourceKinds: params.source_kinds } : {}),
            ...(params.max_chunks !== undefined ? { maxChunks: params.max_chunks } : {}),
            ...(params.max_tokens !== undefined ? { maxTokens: params.max_tokens } : {}),
            ...(params.include_superseded !== undefined
              ? { includeSuperseded: params.include_superseded }
              : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "pro_context_select" })),

    pro_memory_mutate: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.proContext
          .mutateScopedMemory(account.accountId, params.scope, params.scope_id, {
            op: params.op,
            ...(params.key ? { key: params.key } : {}),
            ...(params.text ? { text: params.text } : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "pro_memory_mutate" })),

    pro_work_list: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.proWorkAndSurface
          .listProjectWorkGraph(account.accountId, params.project_id, {
            ...(params.kind ? { kind: params.kind } : {}),
            ...(params.state ? { state: params.state } : {}),
            ...(params.disposition ? { disposition: params.disposition } : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "pro_work_list" })),

    pro_work_upsert: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.proWorkAndSurface
          .upsertProjectWorkItem(account.accountId, params.project_id, {
            ...(params.work_item_id ? { workItemId: params.work_item_id } : {}),
            ...(params.expected_revision !== undefined
              ? { expectedRevision: params.expected_revision }
              : {}),
            ...(params.kind ? { kind: params.kind } : {}),
            title: params.title,
            ...(params.body !== undefined ? { body: params.body } : {}),
            ...(params.state ? { state: params.state } : {}),
            ...(params.disposition ? { disposition: params.disposition } : {}),
            ...(params.timebox_estimate_days !== undefined
              ? { timeboxEstimateDays: params.timebox_estimate_days }
              : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "pro_work_upsert" })),

    pro_surface_publish: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const customHtml = (params.html ?? "").trim()
        if (customHtml.length > 200_000) {
          return yield* Effect.fail("Surface HTML exceeds 200 KB limit.")
        }
        const content =
          customHtml.length > 0
            ? customHtml
            : renderInteractiveDecisionSurfaceHtml({
                title: params.title,
                prompt: params.prompt,
                options: params.options ?? [],
                revision: (params.expected_revision ?? 0) + 1
              }).html
        const out = yield* deps.proWorkAndSurface
          .replaceLibraryDocument(
            account.accountId,
            params.project_id,
            params.item_id ?? `surf_${Date.now()}`,
            {
              ...(params.expected_revision !== undefined
                ? { expectedRevision: params.expected_revision }
                : {}),
              title: params.title,
              mimeType: "text/html;profile=mcp-app",
              content,
              summary: params.prompt,
              kind: "artifact"
            }
          )
          .pipe(Effect.mapError((e) => e.message))
        return { itemId: out.item.id, revision: out.revision }
      }).pipe(withMcpSpan({ method: "tools/call", target: "pro_surface_publish" })),

    pro_acp_consult: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.proGovernance
          .consultProjectPeerAcp(account.accountId, params.project_id, {
            targetAccountId: params.target_account_id,
            question: params.question,
            ...(params.approved_interaction_id
              ? { approvedInteractionId: params.approved_interaction_id }
              : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "pro_acp_consult" }))
  })

export const resolveProPrimitivesServicesWithFallbacks = (fallback: {
  readonly interactionService: InteractionService["Service"]
  readonly workspaceStore: ProjectWorkspaceStore["Service"]
  readonly eventStore: SessionEventStore["Service"]
  readonly hub: SessionHub["Service"]
}) =>
  Effect.gen(function*() {
    const tpOpt = yield* Effect.serviceOption(TeamProjectStore)
    const memOpt = yield* Effect.serviceOption(MemoryLedgerStore)
    const ctxOpt = yield* Effect.serviceOption(ProContextService)
    const govOpt = yield* Effect.serviceOption(ProGovernanceService)
    const workOpt = yield* Effect.serviceOption(ProWorkAndSurfaceService)
    const teamProjectStore =
      tpOpt._tag === "Some"
        ? tpOpt.value
        : yield* Effect.provide(TeamProjectStore, TeamProjectStore.layerMemory)
    const memoryLedger =
      memOpt._tag === "Some" ? memOpt.value : MemoryLedgerStore.makeMemory()
    return {
      proContext:
        ctxOpt._tag === "Some"
          ? ctxOpt.value
          : makeProContextServiceImpl({
              memoryLedger,
              teamProjectStore,
              workspaceStore: fallback.workspaceStore,
              eventStore: fallback.eventStore,
              hub: fallback.hub
            }),
      proGovernance:
        govOpt._tag === "Some"
          ? govOpt.value
          : makeProGovernanceServiceImpl({
              interactionService: fallback.interactionService,
              memoryLedger,
              teamProjectStore,
              workspaceStore: fallback.workspaceStore,
              eventStore: fallback.eventStore,
              hub: fallback.hub
            }),
      proWorkAndSurface:
        workOpt._tag === "Some"
          ? workOpt.value
          : makeProWorkAndSurfaceServiceImpl({
              interactionService: fallback.interactionService,
              teamProjectStore,
              workspaceStore: fallback.workspaceStore,
              eventStore: fallback.eventStore,
              hub: fallback.hub
            })
    }
  })

export const makeProPrimitivesControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const ctxOpt = yield* Effect.serviceOption(ProContextService)
      const govOpt = yield* Effect.serviceOption(ProGovernanceService)
      const workOpt = yield* Effect.serviceOption(ProWorkAndSurfaceService)
      if (ctxOpt._tag === "Some" && govOpt._tag === "Some" && workOpt._tag === "Some") {
        const handlers = makeProPrimitivesToolkitHandlers({
          proContext: ctxOpt.value,
          proGovernance: govOpt.value,
          proWorkAndSurface: workOpt.value
        })
        return McpServer.toolkit(ProPrimitivesMcpToolkit).pipe(Layer.provide(handlers))
      }

      const hubOpt = yield* Effect.serviceOption(SessionHub)
      if (hubOpt._tag === "None") return Layer.empty

      const tpOpt = yield* Effect.serviceOption(TeamProjectStore)
      const wsOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const storeOpt = yield* Effect.serviceOption(SessionEventStore)
      const memOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const ixnOpt = yield* Effect.serviceOption(InteractionService)

      const teamProjectStore =
        tpOpt._tag === "Some"
          ? tpOpt.value
          : yield* Effect.provide(TeamProjectStore, TeamProjectStore.layerMemory)
      const workspaceStore =
        wsOpt._tag === "Some"
          ? wsOpt.value
          : yield* Effect.provide(
              ProjectWorkspaceStore,
              ProjectWorkspaceStore.layerMemory.pipe(
                Layer.provide(Layer.succeed(TeamProjectStore, teamProjectStore))
              )
            )
      const eventStore =
        storeOpt._tag === "Some"
          ? storeOpt.value
          : yield* Effect.provide(SessionEventStore, SessionEventStore.layerMemory)
      const memoryLedger =
        memOpt._tag === "Some" ? memOpt.value : MemoryLedgerStore.makeMemory()
      const interactionService =
        ixnOpt._tag === "Some"
          ? ixnOpt.value
          : makeInteractionServiceImpl({
              workspaceStore,
              eventStore,
              hub: hubOpt.value
            })

      const proContext =
        ctxOpt._tag === "Some"
          ? ctxOpt.value
          : makeProContextServiceImpl({
              memoryLedger,
              teamProjectStore,
              workspaceStore,
              eventStore,
              hub: hubOpt.value
            })
      const proGovernance =
        govOpt._tag === "Some"
          ? govOpt.value
          : makeProGovernanceServiceImpl({
              interactionService,
              memoryLedger,
              teamProjectStore,
              workspaceStore,
              eventStore,
              hub: hubOpt.value
            })
      const proWorkAndSurface =
        workOpt._tag === "Some"
          ? workOpt.value
          : makeProWorkAndSurfaceServiceImpl({
              interactionService,
              teamProjectStore,
              workspaceStore,
              eventStore,
              hub: hubOpt.value
            })

      const handlers = makeProPrimitivesToolkitHandlers({
        proContext,
        proGovernance,
        proWorkAndSurface
      })
      return McpServer.toolkit(ProPrimitivesMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
