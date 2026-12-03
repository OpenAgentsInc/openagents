import { Effect, Layer, Option, Schema } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import { AtifPrivacyService, makeAtifPrivacyService } from "../server/AtifPrivacyService.ts"
import {
  makeNostrIdentityService,
  NostrIdentityService
} from "../server/NostrIdentityService.ts"
import {
  importConversationFromRaw,
  importConversationFromTraceId
} from "../server/ConversationImportService.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import {
  AtifTraceSearchHitSchema,
  AtifTraceSourceSchema,
  AtifTraceStatsSchema,
  AtifTraceStepSummarySchema,
  AtifTraceSummarySchema
} from "@openagentsinc/shared/atif-traces.ts"
import {
  EncryptedAtifBundle,
  NipAtifBundleKind,
  RedactedAtifExport
} from "@openagentsinc/shared/sovereign-identity.ts"
import { McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * MCP `2026-07-28` Data-Mining surface for Archived Historical ATIF-v1.8 Traces (#14184):
 *  - 6 typed tools: `list_traces`, `search_traces`, `get_trace`, `get_trace_steps`,
 *    `trace_stats`, `delete_trace`
 *  - Static resource: `openagents://traces`
 *  - Parameterized resource template: `openagents://traces/{traceId}` with completions
 */

export const TRACES_MCP_WRITE_TOOLS = new Set<string>(["delete_trace"])

const ListTracesTool = Tool.make("list_traces", {
  description:
    "List historical archived ATIF-v1.8 coding-agent chats (Antigravity, Claude Code, Codex, OpenAgents, OpenCode) uploaded to the authenticated OpenAgents account.",
  parameters: Schema.Struct({
    source: Schema.optional(AtifTraceSourceSchema),
    project: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    tool: Schema.optional(Schema.String),
    tag: Schema.optional(Schema.String),
    has_errors: Schema.optional(Schema.Boolean),
    since_ms: Schema.optional(Schema.Number),
    until_ms: Schema.optional(Schema.Number),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    traces: Schema.Array(AtifTraceSummarySchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const SearchTracesTool = Tool.make("search_traces", {
  description:
    "Full-text and structured search across archived historical ATIF-v1.8 chats (Antigravity, Claude Code, Codex, OpenAgents, OpenCode), returning ranked traces and matching step snippets for data mining.",
  parameters: Schema.Struct({
    query: Schema.String,
    source: Schema.optional(AtifTraceSourceSchema),
    project: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    tool: Schema.optional(Schema.String),
    tag: Schema.optional(Schema.String),
    errors_only: Schema.optional(Schema.Boolean),
    limit: Schema.optional(Schema.Number),
    max_matches_per_trace: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    query: Schema.String,
    scanned: Schema.Number,
    hits: Schema.Array(AtifTraceSearchHitSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const GetTraceTool = Tool.make("get_trace", {
  description:
    "Get full metadata, ATIF-v1.8 digests (artifactSha256 & stepsDigest), model/tool list, token/cost totals, and optional owner-encrypted NIP-ATIF or consent-gated redacted eval export for one archived trace.",
  parameters: Schema.Struct({
    trace_id: Schema.String,
    export_mode: Schema.optional(Schema.Literals(["encrypted", "redacted_eval"])),
    bundle_kind: Schema.optional(NipAtifBundleKind),
    passphrase: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    trace: AtifTraceSummarySchema,
    privacy: Schema.optional(
      Schema.Struct({
        ownerEncryptedDefault: Schema.Boolean,
        allowRedactedEvalSharing: Schema.Boolean,
        encryptedBundle: Schema.optional(EncryptedAtifBundle),
        redactedEval: Schema.optional(RedactedAtifExport)
      })
    )
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const GetTraceStepsTool = Tool.make("get_trace_steps", {
  description:
    "Read a paginated, filterable slice of structured ATIF-v1.8 steps (messages, reasoning previews, tool calls, and error observations) from an archived trace without loading the whole file.",
  parameters: Schema.Struct({
    trace_id: Schema.String,
    offset: Schema.optional(Schema.Number),
    limit: Schema.optional(Schema.Number),
    source: Schema.optional(Schema.Literals(["system", "user", "agent"])),
    tool: Schema.optional(Schema.String),
    errors_only: Schema.optional(Schema.Boolean),
    query: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    trace: AtifTraceSummarySchema,
    totalSteps: Schema.Number,
    matchedSteps: Schema.Number,
    offset: Schema.Number,
    limit: Schema.Number,
    steps: Schema.Array(AtifTraceStepSummarySchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const TraceStatsTool = Tool.make("trace_stats", {
  description:
    "Compute aggregate data-mining analytics across archived ATIF-v1.8 traces: counts by harness (Antigravity/Claude/Codex/OpenAgents/OpenCode), top models, top projects, top tools & error counts, and token/cost totals.",
  parameters: Schema.Struct({
    source: Schema.optional(AtifTraceSourceSchema),
    project: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    stats: AtifTraceStatsSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const DeleteTraceTool = Tool.make("delete_trace", {
  description:
    "Permanently delete an archived historical ATIF-v1.8 trace owned by the authenticated account.",
  parameters: Schema.Struct({
    trace_id: Schema.String
  }),
  success: Schema.Struct({
    deleted: Schema.Boolean,
    trace_id: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ImportTraceConversationTool = Tool.make("import_trace_conversation", {
  description:
    "Import an archived ATIF trace (by trace_id) or raw ATIF/Claude/Codex/Antigravity conversation into a live, continuable OpenAgents Cloud conversation in Convex.",
  parameters: Schema.Struct({
    trace_id: Schema.optional(Schema.String),
    content: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String),
    workspace: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    redact: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    conversation_id: Schema.String,
    title: Schema.String,
    imported_turns: Schema.Number,
    imported_messages: Schema.Number,
    imported_events: Schema.Number,
    source: Schema.String,
    trace_id: Schema.optional(Schema.String)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const TracesMcpToolkit = Toolkit.make(
  ListTracesTool,
  SearchTracesTool,
  GetTraceTool,
  GetTraceStepsTool,
  TraceStatsTool,
  DeleteTraceTool,
  ImportTraceConversationTool
)

export const makeTracesControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const storeOpt = yield* Effect.serviceOption(TraceArchiveStore)
      const traceStore =
        storeOpt._tag === "Some" ? storeOpt.value : TraceArchiveStore.makeMemory()
      const sessionStoreOpt = yield* Effect.serviceOption(SessionEventStore)
      const identityOpt = yield* Effect.serviceOption(NostrIdentityService)
      const identityService = Option.getOrElse(identityOpt, () =>
        makeNostrIdentityService({ traceStore })
      )
      const privacyOpt = yield* Effect.serviceOption(AtifPrivacyService)
      const privacyService = Option.getOrElse(privacyOpt, () =>
        makeAtifPrivacyService({ identityService, traceStore })
      )

      const handlers = TracesMcpToolkit.toLayer({
        list_traces: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const traces = yield* traceStore
              .listTraces(account.accountId, {
                ...(params.source !== undefined ? { source: params.source } : {}),
                ...(params.project !== undefined ? { project: params.project } : {}),
                ...(params.model !== undefined ? { model: params.model } : {}),
                ...(params.tool !== undefined ? { tool: params.tool } : {}),
                ...(params.tag !== undefined ? { tag: params.tag } : {}),
                ...(params.has_errors !== undefined ? { hasErrors: params.has_errors } : {}),
                ...(params.since_ms !== undefined ? { sinceMs: params.since_ms } : {}),
                ...(params.until_ms !== undefined ? { untilMs: params.until_ms } : {}),
                ...(params.limit !== undefined ? { limit: params.limit } : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            return { traces }
          }).pipe(withMcpSpan({ method: "tools/call", target: "list_traces" })),

        search_traces: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const query = params.query.trim()
            if (query.length === 0) {
              return yield* Effect.fail("query is required")
            }
            return yield* traceStore
              .searchTraces(account.accountId, {
                query,
                ...(params.source !== undefined ? { source: params.source } : {}),
                ...(params.project !== undefined ? { project: params.project } : {}),
                ...(params.model !== undefined ? { model: params.model } : {}),
                ...(params.tool !== undefined ? { tool: params.tool } : {}),
                ...(params.tag !== undefined ? { tag: params.tag } : {}),
                ...(params.errors_only !== undefined ? { errorsOnly: params.errors_only } : {}),
                ...(params.limit !== undefined ? { limit: params.limit } : {}),
                ...(params.max_matches_per_trace !== undefined
                  ? { maxMatchesPerTrace: params.max_matches_per_trace }
                  : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          }).pipe(withMcpSpan({ method: "tools/call", target: "search_traces" })),

        get_trace: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const id = params.trace_id.trim()
            if (id.length === 0) return yield* Effect.fail("trace_id is required")
            const trace = yield* traceStore
              .getTrace(account.accountId, id)
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            if (!trace) return yield* Effect.fail(`Trace '${id}' not found`)
            const prefs = yield* identityService.getDataRights(account.accountId)
            if (params.export_mode !== undefined) {
              const exported = yield* privacyService
                .exportTraces(account.accountId, {
                  mode: params.export_mode,
                  traceIds: [id],
                  ...(params.bundle_kind !== undefined ? { bundleKind: params.bundle_kind } : {}),
                  ...(params.passphrase !== undefined ? { passphrase: params.passphrase } : {})
                })
                .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
              return {
                trace,
                privacy: {
                  ownerEncryptedDefault: prefs.ownerEncryptedDefault,
                  allowRedactedEvalSharing: prefs.allowRedactedEvalSharing,
                  ...(exported.mode === "encrypted"
                    ? { encryptedBundle: exported.bundle }
                    : { redactedEval: exported.export })
                }
              }
            }
            return {
              trace,
              privacy: {
                ownerEncryptedDefault: prefs.ownerEncryptedDefault,
                allowRedactedEvalSharing: prefs.allowRedactedEvalSharing
              }
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "get_trace" })),

        get_trace_steps: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const id = params.trace_id.trim()
            if (id.length === 0) return yield* Effect.fail("trace_id is required")
            const page = yield* traceStore
              .getTraceSteps(account.accountId, id, {
                ...(params.offset !== undefined ? { offset: params.offset } : {}),
                ...(params.limit !== undefined ? { limit: params.limit } : {}),
                ...(params.source !== undefined ? { source: params.source } : {}),
                ...(params.tool !== undefined ? { tool: params.tool } : {}),
                ...(params.errors_only !== undefined ? { errorsOnly: params.errors_only } : {}),
                ...(params.query !== undefined ? { query: params.query } : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            if (!page) return yield* Effect.fail(`Trace '${id}' not found`)
            return page
          }).pipe(withMcpSpan({ method: "tools/call", target: "get_trace_steps" })),

        trace_stats: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const stats = yield* traceStore
              .getTraceStats(account.accountId, {
                ...(params.source !== undefined ? { source: params.source } : {}),
                ...(params.project !== undefined ? { project: params.project } : {})
              })
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            return { stats }
          }).pipe(withMcpSpan({ method: "tools/call", target: "trace_stats" })),

        delete_trace: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            const id = params.trace_id.trim()
            if (id.length === 0) return yield* Effect.fail("trace_id is required")
            const res = yield* traceStore
              .deleteTrace(account.accountId, id)
              .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            return { deleted: res.deleted, trace_id: id }
          }).pipe(withMcpSpan({ method: "tools/call", target: "delete_trace" })),

        import_trace_conversation: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            if (sessionStoreOpt._tag !== "Some") {
              return yield* Effect.fail("SessionEventStore is not configured on this server")
            }
            const sessionStore = sessionStoreOpt.value
            const traceId = params.trace_id?.trim() ?? ""
            const content = params.content ?? ""
            if (traceId.length === 0 && content.trim().length === 0) {
              return yield* Effect.fail("Either trace_id or content is required")
            }
            const res =
              traceId.length > 0
                ? yield* importConversationFromTraceId(
                    { store: sessionStore, traceStore },
                    account.accountId,
                    traceId,
                    {
                      ...(params.title !== undefined ? { title: params.title } : {}),
                      ...(params.project_id !== undefined ? { projectId: params.project_id } : {}),
                      ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
                      ...(params.model !== undefined ? { model: params.model } : {})
                    }
                  ).pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
                : yield* importConversationFromRaw(
                    { store: sessionStore, traceStore },
                    account.accountId,
                    {
                      content,
                      ...(params.title !== undefined ? { title: params.title } : {}),
                      ...(params.project_id !== undefined ? { projectId: params.project_id } : {}),
                      ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
                      ...(params.model !== undefined ? { model: params.model } : {}),
                      ...(params.redact !== undefined ? { redact: params.redact } : {})
                    }
                  ).pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
            return {
              conversation_id: res.conversation.id,
              title: res.conversation.title,
              imported_turns: res.importedTurns,
              imported_messages: res.importedMessages,
              imported_events: res.importedEvents,
              source: res.source,
              ...(res.traceId !== undefined ? { trace_id: res.traceId } : {})
            }
          }).pipe(withMcpSpan({ method: "tools/call", target: "import_trace_conversation" }))
      })

      const TracesListResource = McpServer.resource({
        uri: "openagents://traces",
        name: "archived_traces",
        description:
          "Recent archived historical ATIF-v1.8 coding-agent traces (Antigravity, Claude Code, Codex, OpenAgents, OpenCode) for the authenticated account.",
        mimeType: "application/json",
        content: Effect.gen(function*() {
          const account = yield* McpCurrentAccount
          const traces = yield* traceStore
            .listTraces(account.accountId, { limit: 50 })
            .pipe(Effect.orElseSucceed(() => []))
          return JSON.stringify({ traces }, null, 2)
        })
      })

      const TraceDetailResource =
        McpServer.resource`openagents://traces/${McpSchema.param("traceId", Schema.String)}`({
          name: "archived_trace_detail",
          description:
            "Metadata and first 50 ATIF-v1.8 steps of a specific archived historical coding-agent trace.",
          mimeType: "application/json",
          completion: {
            traceId: (input) =>
              Effect.gen(function*() {
                const account = yield* McpCurrentAccount
                const traces = yield* traceStore
                  .listTraces(account.accountId, { limit: 25 })
                  .pipe(Effect.orElseSucceed(() => []))
                const prefix = input.trim().toLowerCase()
                return traces
                  .map((t) => t.id)
                  .filter((id) => prefix.length === 0 || id.toLowerCase().startsWith(prefix))
              })
          },
          content: (_uri, traceId) =>
            Effect.gen(function*() {
              const account = yield* McpCurrentAccount
              const page = yield* traceStore
                .getTraceSteps(account.accountId, traceId, { offset: 0, limit: 50 })
                .pipe(Effect.orElseSucceed(() => null))
              if (!page) {
                return JSON.stringify({ error: `Trace '${traceId}' not found` })
              }
              return JSON.stringify(page, null, 2)
            })
        })

      return Layer.mergeAll(
        McpServer.toolkit(TracesMcpToolkit).pipe(Layer.provide(handlers)),
        TracesListResource,
        TraceDetailResource
      )
    })
  )
