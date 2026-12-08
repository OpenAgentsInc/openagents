import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import {
  type ActionCatalogEntry,
  type ActionEffectKind,
  type ActionScopeKind,
  admitCasRevision,
  admitTagBatch,
  effectSatisfies,
  resolveRowAccessMode,
  type ResourceTagRecord,
  type TaggedResourceRef
} from "@openagentsinc/shared/action-catalog.ts"
import {
  ActionInvokeError,
  type RegisteredActionHandlerSpec,
  type StoredProtectedAwareResource
} from "./actionInvokeTypes.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

export type { StoredProtectedAwareResource }

interface StoredTagState {
  readonly tagId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  name: string
  revision: number
  readonly targets: Map<string, TaggedResourceRef>
  readonly createdAtMs: number
  updatedAtMs: number
}

const BUILTIN_DOCS_PAGES: ReadonlyArray<{
  readonly uri: string
  readonly title: string
  readonly summary: string
  readonly markdown: string
}> = [
  {
    uri: "openagents-docs:///index.md",
    title: "OpenAgents Autonomous Workspace Index",
    summary:
      "Entry index for the OpenAgents Action Bus, Governance Boundaries, Databases, Functions, Schedules, and Workflows.",
    markdown: [
      "# OpenAgents Programmable Workspace Index",
      "",
      "- `openagents-docs:///action-bus.md` — Uniform `/api/v1/invoke`, cacheable `GET`, CAS `expected_revision`, `openagents rpc` / `oa-pro rpc`, and `openagents.tag.*` system tags.",
      "- `openagents-docs:///governance-and-approvals.md` — Workload boundaries, `forbid` policies, `oa_collab1` accountless keys, `protected` holdouts, and `access_request.resume`.",
      "- `openagents-docs:///events-workflows-and-cutoffs.md` — Pub/sub events, zero-compute `wait` workflows, `openagents.database.*` SQL, `openagents.function.*`, `openagents.schedule.*`, `openagents.model.decide`, sandbox `outbound_network_policies`, and 4-tripwire USD cutoffs."
    ].join("\n")
  },
  {
    uri: "openagents-docs:///action-bus.md",
    title: "Uniform Action Bus & System Tags",
    summary:
      "Invoke versioned openagents.<domain>.<verb> actions over HTTP POST, cacheable GET, and MCP.",
    markdown:
      "Call `POST /api/v1/invoke` with `{ action, input, options: { version: 1, idempotency_key?, query? } }` or cacheable `GET /api/v1/invoke/<scope>/<scopeId>/v1/<action>` (`<= 8,192 B` URL, `ETag` / `304`) for `no_side_effects` reads. Group multi-resource systems atomically with `openagents.tag.{assign,unassign,items,of,list,rename,delete}`."
  },
  {
    uri: "openagents-docs:///governance-and-approvals.md",
    title: "Non-Transitive Boundaries, Scoped Keys & Approval Replay",
    summary:
      "Enforce 4-condition policy checks, issue accountless oa_collab1 keys, isolate protected holdouts, and replay approved operations.",
    markdown:
      "Every call checks `permit && !forbid && principal_boundary && credential_boundary && protected_visibility`. Issue accountless collaborator keys with `openagents.credential.create`. Policies with `approval_profile_ids` pause into `403 approval_required` (`evaluation_id`), collect `k-of-n` votes via `openagents.access_request.review`, and replay once via `openagents.access_request.resume`."
  },
  {
    uri: "openagents-docs:///events-workflows-and-cutoffs.md",
    title: "Events, Zero-Compute Wait Workflows, Egress Proxy & 4-Tripwire Cutoffs",
    summary:
      "Dispatch deduplicated events, park workflows on typed waits at zero compute, inject vault headers outside sandboxes, and enforce spend cutoffs.",
    markdown:
      "Publish custom events with `openagents.event.create` and `openagents.event.dispatch` (`30d` idempotency dedupe). Subscribe declarative workflows (`openagents.workflow.*`) containing `call.action`, `for_each`, `parallel`, and zero-compute `wait` steps. Guard runaway loops with `openagents.guard.evaluate_cutoff` across all 4 USD tripwires."
  }
]

export const makeActionBusBuiltinStore = (
  getAllActions: () => ReadonlyArray<ActionCatalogEntry>,
  persistence?: SubstratePersistenceAdapter | undefined
) => {
  const tagsById = new PersistedMap<StoredTagState>(persistence, "action_bus.tags", {
    serialize: (t) => ({
      tagId: t.tagId,
      scope: t.scope,
      scopeId: t.scopeId,
      name: t.name,
      revision: t.revision,
      targets: Array.from(t.targets.entries()),
      createdAtMs: t.createdAtMs,
      updatedAtMs: t.updatedAtMs
    }),
    deserialize: (raw: any): StoredTagState => ({
      tagId: String(raw.tagId),
      scope: raw.scope,
      scopeId: String(raw.scopeId),
      name: String(raw.name),
      revision: Number(raw.revision),
      targets: new Map(Array.isArray(raw.targets) ? raw.targets : []),
      createdAtMs: Number(raw.createdAtMs),
      updatedAtMs: Number(raw.updatedAtMs)
    })
  })
  const tagIdByScopeAndName = new Map<string, string>()
  for (const state of tagsById.values()) {
    tagIdByScopeAndName.set(`${state.scope}:${state.scopeId}:${state.name}`, state.tagId)
  }
  const listedResources = new PersistedMap<StoredProtectedAwareResource>(
    persistence,
    "action_bus.listed_resources"
  )

  const toPublicTagRecord = (t: StoredTagState): ResourceTagRecord => ({
    tag_id: t.tagId,
    scope: t.scope,
    scope_id: t.scopeId,
    name: t.name,
    revision: t.revision,
    target_count: t.targets.size,
    created_at_ms: t.createdAtMs,
    updated_at_ms: t.updatedAtMs
  })

  const parseTargets = (raw: unknown): ReadonlyArray<TaggedResourceRef> => {
    if (!Array.isArray(raw)) {
      throw new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: "'targets' must be a non-empty array of { resource_type, resource_id }.",
        outcome: "not_started"
      })
    }
    return raw.map((item) => {
      const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : {}
      const rt = typeof rec["resource_type"] === "string" ? rec["resource_type"].trim() : ""
      const rid = typeof rec["resource_id"] === "string" ? rec["resource_id"].trim() : ""
      if (rt.length === 0 || rid.length === 0) {
        throw new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Every target must specify non-empty 'resource_type' and 'resource_id'.",
          outcome: "not_started"
        })
      }
      return { resource_type: rt, resource_id: rid }
    })
  }

  const findTagByNameOrId = (
    scope: ActionScopeKind,
    scopeId: string,
    tagOrId: string
  ): StoredTagState | undefined => {
    const byId = tagsById.get(tagOrId)
    if (byId && byId.scope === scope && byId.scopeId === scopeId) return byId
    const mappedId = tagIdByScopeAndName.get(`${scope}:${scopeId}:${tagOrId}`)
    return mappedId ? tagsById.get(mappedId) : undefined
  }

  const getResourceTags = (
    scope: ActionScopeKind,
    scopeId: string,
    resourceType: string,
    resourceId: string
  ): ReadonlyArray<string> => {
    const tKey = `${resourceType}:${resourceId}`
    const out: Array<string> = []
    for (const state of tagsById.values()) {
      if (state.scope === scope && state.scopeId === scopeId && state.targets.has(tKey)) {
        out.push(state.name)
      }
    }
    return out
  }

  const listTaggedTargetsSync = (
    scope: ActionScopeKind,
    scopeId: string,
    tagOrId: string
  ): ReadonlyArray<TaggedResourceRef> => {
    const state = findTagByNameOrId(scope, scopeId, tagOrId)
    return state ? Array.from(state.targets.values()) : []
  }

  const registerWorkspaceResourceForListing = (resource: StoredProtectedAwareResource): void => {
    listedResources.set(
      `${resource.scope}:${resource.scopeId}:${resource.resourceType}:${resource.id}`,
      resource
    )
  }

  const getProtectedResourceMeta = (
    scope: ActionScopeKind,
    scopeId: string,
    resourceType: string,
    resourceId: string
  ): StoredProtectedAwareResource | undefined =>
    listedResources.get(`${scope}:${scopeId}:${resourceType}:${resourceId}`)

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.tag.assign",
      version: 1,
      description:
        "Atomically assign a workspace tag (creating unknown tag names) across 1..200 resources.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        required: ["tag", "targets"],
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          tag: { type: "string", minLength: 1, maxLength: 128 },
          targets: { type: "array", minItems: 1, maxItems: 200 }
        }
      },
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rawTag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const targets = parseTargets(input["targets"])
          if (!admitTagBatch(targets.length, rawTag)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Tag name must be 1..128 UTF-8 bytes and targets must contain 1..200 items.",
              outcome: "not_started"
            })
          }
          const nowMs = Date.now()
          let state = findTagByNameOrId(scope, scopeId, rawTag)
          if (!state && rawTag.startsWith("tag_")) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Unknown tag ID '${rawTag}'.`,
              outcome: "not_started"
            })
          }
          if (!state) {
            const tagId = `tag_${randomBytes(8).toString("hex")}`
            state = {
              tagId,
              scope,
              scopeId,
              name: rawTag,
              revision: 1,
              targets: new Map(),
              createdAtMs: nowMs,
              updatedAtMs: nowMs
            }
            tagsById.set(tagId, state)
            tagIdByScopeAndName.set(`${scope}:${scopeId}:${rawTag}`, tagId)
          }
          let added = 0
          for (const target of targets) {
            const tKey = `${target.resource_type}:${target.resource_id}`
            if (!state.targets.has(tKey)) {
              state.targets.set(tKey, target)
              added += 1
            }
          }
          if (added > 0) {
            state.revision += 1
            state.updatedAtMs = nowMs
          }
          return { tag: toPublicTagRecord(state), added_count: added }
        })
    },
    {
      name: "openagents.tag.unassign",
      version: 1,
      description: "Atomically remove a workspace tag from 1..200 resources.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        required: ["tag", "targets"],
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          tag: { type: "string" },
          targets: { type: "array", minItems: 1, maxItems: 200 }
        }
      },
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rawTag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const targets = parseTargets(input["targets"])
          if (!admitTagBatch(targets.length, rawTag)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Tag must be 1..128 UTF-8 bytes and targets must contain 1..200 items.",
              outcome: "not_started"
            })
          }
          const state = findTagByNameOrId(scope, scopeId, rawTag)
          if (!state) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Tag '${rawTag}' not found in ${scope}:${scopeId}.`,
              outcome: "not_started"
            })
          }
          let removed = 0
          for (const target of targets) {
            if (state.targets.delete(`${target.resource_type}:${target.resource_id}`)) {
              removed += 1
            }
          }
          if (removed > 0) {
            state.revision += 1
            state.updatedAtMs = Date.now()
          }
          return { tag: toPublicTagRecord(state), removed_count: removed }
        })
    },
    {
      name: "openagents.tag.items",
      version: 1,
      description: "List all resources carrying a workspace tag (optionally filtered by resource_type).",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        required: ["tag"],
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          tag: { type: "string" },
          resource_type: { type: "string" }
        }
      },
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rawTag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const filterType =
            typeof input["resource_type"] === "string" && input["resource_type"].trim().length > 0
              ? input["resource_type"].trim()
              : undefined
          const state = findTagByNameOrId(scope, scopeId, rawTag)
          if (!state) return { tag: null, items: [], count: 0 }
          const items = Array.from(state.targets.values()).filter(
            (t) => filterType === undefined || t.resource_type === filterType
          )
          return { tag: toPublicTagRecord(state), items, count: items.length }
        })
    },
    {
      name: "openagents.tag.of",
      version: 1,
      description: "List all workspace tags assigned to a specific resource.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        required: ["resource_type", "resource_id"],
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          resource_type: { type: "string" },
          resource_id: { type: "string" }
        }
      },
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rt = typeof input["resource_type"] === "string" ? input["resource_type"].trim() : ""
          const rid = typeof input["resource_id"] === "string" ? input["resource_id"].trim() : ""
          if (rt.length === 0 || rid.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Both 'resource_type' and 'resource_id' are required.",
              outcome: "not_started"
            })
          }
          const tKey = `${rt}:${rid}`
          const matched = Array.from(tagsById.values())
            .filter((s) => s.scope === scope && s.scopeId === scopeId && s.targets.has(tKey))
            .map(toPublicTagRecord)
            .sort((a, b) => a.name.localeCompare(b.name))
          return { tags: matched, count: matched.length }
        })
    },
    {
      name: "openagents.tag.list",
      version: 1,
      description: "List all tags defined in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" }
        }
      },
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const tags = Array.from(tagsById.values())
            .filter((t) => t.scope === scope && t.scopeId === scopeId)
            .map(toPublicTagRecord)
            .sort((a, b) => a.name.localeCompare(b.name))
          return { tags, count: tags.length }
        })
    },
    {
      name: "openagents.tag.rename",
      version: 1,
      description: "Rename a workspace tag with CAS expected_revision protection.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        required: ["tag_id", "new_name", "expected_revision"],
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          tag_id: { type: "string" },
          new_name: { type: "string", minLength: 1, maxLength: 128 },
          expected_revision: { type: "integer", minimum: 1 }
        }
      },
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tagId = typeof input["tag_id"] === "string" ? input["tag_id"].trim() : ""
          const newName = typeof input["new_name"] === "string" ? input["new_name"].trim() : ""
          const expectedRev =
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined
          const state = tagsById.get(tagId)
          if (!state || state.scope !== scope || state.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Tag '${tagId}' not found.`,
              outcome: "not_started"
            })
          }
          if (!admitTagBatch(1, newName)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "new_name must be 1..128 UTF-8 bytes.",
              outcome: "not_started"
            })
          }
          const cas = admitCasRevision(true, expectedRev, state.revision)
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message:
                cas === "missing"
                  ? "Positive integer 'expected_revision' is required."
                  : `Tag revision mismatch: expected ${String(expectedRev)}, current is ${state.revision}.`,
              outcome: "not_started",
              ...(cas === "conflict" ? { currentRevision: state.revision } : {})
            })
          }
          const collision = tagIdByScopeAndName.get(`${scope}:${scopeId}:${newName}`)
          if (collision && collision !== state.tagId) {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: `A tag named '${newName}' already exists in ${scope}:${scopeId}.`,
              outcome: "not_started"
            })
          }
          tagIdByScopeAndName.delete(`${scope}:${scopeId}:${state.name}`)
          state.name = newName
          state.revision += 1
          state.updatedAtMs = Date.now()
          tagIdByScopeAndName.set(`${scope}:${scopeId}:${newName}`, state.tagId)
          return { tag: toPublicTagRecord(state) }
        })
    },
    {
      name: "openagents.tag.delete",
      version: 1,
      description: "Delete a workspace tag and detach its assignments with CAS expected_revision.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        required: ["tag_id", "expected_revision"],
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          tag_id: { type: "string" },
          expected_revision: { type: "integer", minimum: 1 }
        }
      },
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tagId = typeof input["tag_id"] === "string" ? input["tag_id"].trim() : ""
          const expectedRev =
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined
          const state = tagsById.get(tagId)
          if (!state || state.scope !== scope || state.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Tag '${tagId}' not found.`,
              outcome: "not_started"
            })
          }
          const cas = admitCasRevision(true, expectedRev, state.revision)
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message:
                cas === "missing"
                  ? "Positive integer 'expected_revision' is required."
                  : `Tag revision mismatch: expected ${String(expectedRev)}, current is ${state.revision}.`,
              outcome: "not_started",
              ...(cas === "conflict" ? { currentRevision: state.revision } : {})
            })
          }
          tagIdByScopeAndName.delete(`${scope}:${scopeId}:${state.name}`)
          tagsById.delete(tagId)
          return { deleted: true, tag_id: tagId }
        })
    },
    {
      name: "openagents.docs.catalog_read",
      version: 1,
      description:
        "Self-serve OpenAgents programmable workspace documentation (`openagents-docs:///index.md`) or search guides and published action contracts (`query`).",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        properties: {
          uri: { type: "string" },
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 }
        }
      },
      invoke: ({ input }) =>
        Effect.sync(() => {
          const uri = typeof input["uri"] === "string" ? input["uri"].trim() : ""
          const query = typeof input["query"] === "string" ? input["query"].trim().toLowerCase() : ""
          const limit =
            typeof input["limit"] === "number" && Number.isFinite(input["limit"])
              ? Math.max(1, Math.min(100, Math.floor(input["limit"])))
              : 25
          if (uri.length > 0) {
            const page = BUILTIN_DOCS_PAGES.find((p) => p.uri === uri)
            if (!page) {
              throw new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Unknown documentation URI '${uri}'. Start at 'openagents-docs:///index.md'.`,
                outcome: "not_started"
              })
            }
            return { uri: page.uri, title: page.title, markdown: page.markdown }
          }
          const allActions = getAllActions()
          if (query.length > 0) {
            const matchedDocs = BUILTIN_DOCS_PAGES.filter(
              (p) =>
                p.title.toLowerCase().includes(query) ||
                p.summary.toLowerCase().includes(query) ||
                p.markdown.toLowerCase().includes(query)
            ).map((p) => ({ kind: "doc" as const, uri: p.uri, title: p.title, summary: p.summary }))
            const matchedActions = allActions
              .filter(
                (a) =>
                  a.name.toLowerCase().includes(query) ||
                  a.description.toLowerCase().includes(query)
              )
              .slice(0, limit)
              .map((a) => ({
                kind: "action" as const,
                action: a.name,
                mcp_tool: a.mcpName,
                version: a.version,
                effect: a.effect,
                idempotency: a.idempotency,
                description: a.description
              }))
            return { query, results: [...matchedDocs, ...matchedActions].slice(0, limit) }
          }
          return {
            pages: BUILTIN_DOCS_PAGES.map((p) => ({
              uri: p.uri,
              title: p.title,
              summary: p.summary
            })),
            total_actions: allActions.length
          }
        })
    },
    {
      name: "openagents.workspace.list_resources_redacted",
      version: 1,
      description:
        "List workspace resources with row-level `view` vs `read` redaction (`access: 'view' | 'read'`), redacting sensitive configuration to null when caller holds `view` without `read`.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["account", "team", "project"] },
          scope_id: { type: "string" },
          resource_type: { type: "string" }
        }
      },
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const filterType =
            typeof input["resource_type"] === "string" && input["resource_type"].trim().length > 0
              ? input["resource_type"].trim()
              : undefined
          const heldEffect: ActionEffectKind = caller.maxEffect ?? "grant"
          const canView = effectSatisfies(heldEffect, "view")
          const canReadBase = effectSatisfies(heldEffect, "read")
          const rows: Array<Record<string, unknown>> = []
          for (const res of listedResources.values()) {
            if (res.scope !== scope || res.scopeId !== scopeId) continue
            if (filterType !== undefined && res.resourceType !== filterType) continue
            if (res.visibility === "protected" && res.ownerAccountId !== caller.accountId) {
              continue
            }
            const mode = resolveRowAccessMode(canView, canReadBase)
            if (mode === "hidden") continue
            rows.push({
              id: res.id,
              resource_type: res.resourceType,
              display_name: res.displayName,
              visibility: res.visibility,
              access: mode,
              configuration: mode === "read" ? res.configuration : null,
              created_at_ms: res.createdAtMs
            })
          }
          return { resources: rows, count: rows.length }
        })
    }
  ]

  const listScopeResourcesSync = (
    scope: ActionScopeKind,
    scopeId: string
  ): ReadonlyArray<StoredProtectedAwareResource> =>
    Array.from(listedResources.values()).filter(
      (res) => res.scope === scope && res.scopeId === scopeId
    )

  return {
    specs,
    getResourceTags,
    listTaggedTargetsSync,
    registerWorkspaceResourceForListing,
    getProtectedResourceMeta,
    listScopeResourcesSync
  }
}
