import { Effect, Layer, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  markdownToTeamDocJson,
  teamDocJsonToMarkdown
} from "@openagentsinc/shared/team-doc-schema.ts"
import { TeamDocStore, type TeamDocStoreApi } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { DOCS_MCP_WRITE_TOOLS, McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { DOCS_MCP_WRITE_TOOLS }

/**
 * Team Docs MCP Control-Plane Surface (Wave D1, #14466):
 *  - `docs_list`   — read  (`mcp:read`); list visible non-archived docs in a team
 *  - `docs_get`    — read  (`mcp:read`); read a doc with metadata, images, and Markdown
 *  - `docs_create` — write (`mcp:write`); create a team doc (optionally seeded with Markdown or ProseMirror JSON)
 *  - `docs_edit`   — write (`mcp:write`); non-locking step-diff edit attributed to `actorKind: "agent"`
 *  - `docs_update` — write (`mcp:write`); rename, change sharing access/members, or archive a doc
 *
 * Every tool runs strictly under `McpCurrentAccount.accountId` so an agent
 * inherits the invoking signed-in user's exact permission ceiling (viewers
 * cannot create or edit docs; unlisted `"people"` docs return not found).
 */

export const DOCS_MCP_TOOL_NAMES = [
  "docs_list",
  "docs_get",
  "docs_create",
  "docs_edit",
  "docs_update"
] as const

const DocAccessSchema = Schema.Literals(["team", "people"])

const DocSummaryOutput = Schema.Struct({
  docId: Schema.String,
  teamId: Schema.String,
  title: Schema.String,
  access: DocAccessSchema,
  updatedMs: Schema.Number,
  updatedByName: Schema.NullOr(Schema.String),
  docUrl: Schema.String
})

const DocImageOutput = Schema.Struct({
  imageId: Schema.String,
  url: Schema.String,
  mimeType: Schema.String
})

const docUrlOf = (teamId: string, docId: string): string =>
  `/teams/${encodeURIComponent(teamId)}/docs/${encodeURIComponent(docId)}`

const DocsListTool = Tool.make("docs_list", {
  description:
    "List all non-archived team docs visible to the signed-in user in a team, newest change first.",
  parameters: Schema.Struct({
    teamId: Schema.String
  }),
  success: Schema.Struct({
    docs: Schema.Array(DocSummaryOutput),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const DocsGetTool = Tool.make("docs_get", {
  description:
    "Read a team doc by docId, returning its title, access settings, version, write permission, images, Markdown representation, and canonical ProseMirror docJson.",
  parameters: Schema.Struct({
    docId: Schema.String
  }),
  success: Schema.Struct({
    docId: Schema.String,
    teamId: Schema.String,
    title: Schema.String,
    access: DocAccessSchema,
    memberAccountIds: Schema.Array(Schema.String),
    version: Schema.Number,
    canWrite: Schema.Boolean,
    archived: Schema.Boolean,
    updatedMs: Schema.Number,
    updatedByName: Schema.NullOr(Schema.String),
    docUrl: Schema.String,
    markdown: Schema.String,
    docJson: Schema.String,
    images: Schema.Array(DocImageOutput)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const DocsCreateTool = Tool.make("docs_create", {
  description:
    "Create a living collaborative team doc (optionally seeded with Markdown or ProseMirror JSON). Returns the docId and shareable docUrl so the user can open and co-edit it immediately.",
  parameters: Schema.Struct({
    teamId: Schema.String,
    title: Schema.String,
    access: Schema.optional(DocAccessSchema),
    memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
    markdown: Schema.optional(Schema.String),
    docJson: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    docId: Schema.String,
    teamId: Schema.String,
    title: Schema.String,
    version: Schema.Number,
    docUrl: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const DocsEditTool = Tool.make("docs_edit", {
  description:
    "Apply a non-locking live edit to an existing team doc using Markdown or ProseMirror JSON. Computes minimal ProseMirror steps against the authoritative snapshot with agent attribution so concurrent human editors keep typing without losing work. Strictly enforces the invoking user's write permissions.",
  parameters: Schema.Struct({
    docId: Schema.String,
    markdown: Schema.optional(Schema.String),
    docJson: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    actorLabel: Schema.optional(Schema.String),
    agentRunId: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    docId: Schema.String,
    teamId: Schema.String,
    version: Schema.Number,
    stepsApplied: Schema.Number,
    docUrl: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const DocsUpdateTool = Tool.make("docs_update", {
  description:
    "Update a team doc's metadata: rename title, switch access between 'team' and 'people', update listed memberAccountIds, or archive/unarchive the doc.",
  parameters: Schema.Struct({
    docId: Schema.String,
    title: Schema.optional(Schema.String),
    access: Schema.optional(DocAccessSchema),
    memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
    archived: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    docId: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const DocsMcpToolkit = Toolkit.make(
  DocsListTool,
  DocsGetTool,
  DocsCreateTool,
  DocsEditTool,
  DocsUpdateTool
)

export interface DocsToolkitDeps {
  readonly docs: TeamDocStoreApi
}

export const makeDocsToolkitHandlers = (deps: DocsToolkitDeps) =>
  DocsMcpToolkit.toLayer({
    docs_list: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const list = yield* deps.docs
          .list(account.accountId, params.teamId)
          .pipe(Effect.mapError((e) => e.message))
        const docs = list.map((d) => ({
          ...d,
          docUrl: docUrlOf(d.teamId, d.docId)
        }))
        return { docs, count: docs.length }
      }).pipe(withMcpSpan({ method: "tools/call", target: "docs_list" })),

    docs_get: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const doc = yield* deps.docs
          .get(account.accountId, params.docId)
          .pipe(Effect.mapError((e) => e.message))
        if (doc === null) return yield* Effect.fail("Doc not found.")
        return {
          docId: doc.docId,
          teamId: doc.teamId,
          title: doc.title,
          access: doc.access,
          memberAccountIds: [...doc.memberAccountIds],
          version: doc.version,
          canWrite: doc.canWrite,
          archived: doc.archived,
          updatedMs: doc.updatedMs,
          updatedByName: doc.updatedByName,
          docUrl: docUrlOf(doc.teamId, doc.docId),
          markdown: teamDocJsonToMarkdown(doc.docJson),
          docJson: doc.docJson,
          images: [...doc.images]
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "docs_get" })),

    docs_create: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const docJson =
          params.docJson !== undefined
            ? params.docJson
            : params.markdown !== undefined
              ? markdownToTeamDocJson(params.markdown)
              : undefined
        const created = yield* deps.docs
          .create(account.accountId, params.teamId, {
            title: params.title,
            access: params.access ?? "team",
            memberAccountIds: params.memberAccountIds ?? [],
            docJson
          })
          .pipe(Effect.mapError((e) => e.message))
        const detail = yield* deps.docs
          .get(account.accountId, created.docId)
          .pipe(Effect.mapError((e) => e.message))
        return {
          docId: created.docId,
          teamId: params.teamId,
          title: detail?.title ?? params.title.trim(),
          version: detail?.version ?? 0,
          docUrl: docUrlOf(params.teamId, created.docId)
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "docs_create" })),

    docs_edit: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const existing = yield* deps.docs
          .get(account.accountId, params.docId)
          .pipe(Effect.mapError((e) => e.message))
        if (existing === null) return yield* Effect.fail("Doc not found.")

        if (params.title !== undefined) {
          yield* deps.docs
            .update(account.accountId, params.docId, { title: params.title })
            .pipe(Effect.mapError((e) => e.message))
        }

        const targetDocJson =
          params.docJson !== undefined
            ? params.docJson
            : params.markdown !== undefined
              ? markdownToTeamDocJson(params.markdown)
              : null
        if (targetDocJson === null && params.title === undefined) {
          return yield* Effect.fail("Provide markdown, docJson, or title to edit.")
        }

        if (targetDocJson === null) {
          return {
            ok: true,
            docId: existing.docId,
            teamId: existing.teamId,
            version: existing.version,
            stepsApplied: 0,
            docUrl: docUrlOf(existing.teamId, existing.docId)
          }
        }

        const edited = yield* deps.docs
          .applyEdit(account.accountId, params.docId, {
            docJson: targetDocJson,
            clientId: params.agentRunId ? `agent:${params.agentRunId}` : "agent",
            actorKind: "agent",
            actorLabel: params.actorLabel ?? "Agent Q",
            ...(params.agentRunId !== undefined ? { agentRunId: params.agentRunId } : {})
          })
          .pipe(Effect.mapError((e) => e.message))

        return {
          ok: edited.ok,
          docId: existing.docId,
          teamId: existing.teamId,
          version: edited.version,
          stepsApplied: edited.stepsApplied,
          docUrl: docUrlOf(existing.teamId, existing.docId)
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "docs_edit" })),

    docs_update: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const res = yield* deps.docs
          .update(account.accountId, params.docId, {
            ...(params.title !== undefined ? { title: params.title } : {}),
            ...(params.access !== undefined ? { access: params.access } : {}),
            ...(params.memberAccountIds !== undefined
              ? { memberAccountIds: [...params.memberAccountIds] }
              : {}),
            ...(params.archived !== undefined ? { archived: params.archived } : {})
          })
          .pipe(Effect.mapError((e) => e.message))
        return { ok: res.ok, docId: params.docId }
      }).pipe(withMcpSpan({ method: "tools/call", target: "docs_update" }))
  })

export const makeDocsControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const storeOpt = yield* Effect.serviceOption(TeamDocStore)
      const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const teamStore =
        teamStoreOpt._tag === "Some" ? teamStoreOpt.value : TeamProjectStore.makeMemory()
      const docs =
        storeOpt._tag === "Some" ? storeOpt.value : TeamDocStore.makeMemory(teamStore)
      const handlers = makeDocsToolkitHandlers({ docs })
      return McpServer.toolkit(DocsMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
