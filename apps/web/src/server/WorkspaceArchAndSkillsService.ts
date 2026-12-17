import { Context, Effect, Layer } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  admitArchitectureExport,
  admitSkillBundle,
  type ArchitectureGraph,
  type ArchitectureGraphEdge,
  type ArchitectureGraphNode,
  classifyResourceArchitectureLayer,
  isValidSkillSlug,
  renderDeterministicSchematicSvg,
  renderStarterBlueprintPrompt,
  sanitizeArchitectureGraphForPublic,
  type SkillBundleFile,
  type SkillManifestEntry
} from "@openagentsinc/shared/workspace-arch-skills.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

interface StoredSkillVersionDoc {
  readonly version: number
  readonly bundleSha256: string
  readonly totalBytes: number
  readonly files: ReadonlyArray<SkillBundleFile>
  readonly authorAccountId: string
  readonly createdAtMs: number
}

interface StoredSkillRecordDoc {
  readonly slug: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  visibility: "workspace" | "protected"
  latestVersion: number
  versions: Array<StoredSkillVersionDoc>
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface WorkspaceArchAndSkillsServiceApi {
  readonly listSkillManifestSync: (
    scope: ActionScopeKind,
    scopeId: string,
    callerAccountId: string
  ) => ReadonlyArray<SkillManifestEntry>
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const escapeHtml = (raw: string): string =>
  raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const sanitizeSlugPart = (raw: string, fallback = "atlas"): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return cleaned.length >= 2 ? cleaned : fallback
}

export const makeWorkspaceArchAndSkillsServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceArchAndSkillsServiceApi => {
  const { actionInvoke, persistence } = deps
  const store = persistence ?? actionInvoke.persistence

  const skills = new PersistedMap<StoredSkillRecordDoc>(
    store,
    "workspace_skills.records"
  )

  const docKey = (scope: ActionScopeKind, scopeId: string, slug: string): string =>
    `${scope}:${scopeId}:${slug}`

  const registerSkillListing = (doc: StoredSkillRecordDoc): void => {
    const latest = doc.versions[doc.versions.length - 1]
    actionInvoke.registerWorkspaceResourceForListing({
      id: doc.slug,
      resourceType: "skill",
      scope: doc.scope,
      scopeId: doc.scopeId,
      displayName: doc.slug,
      visibility: doc.visibility,
      ownerAccountId: doc.ownerAccountId,
      configuration: {
        version: doc.latestVersion,
        bundle_sha256: latest?.bundleSha256 ?? "",
        file_count: latest?.files.length ?? 0
      },
      createdAtMs: doc.createdAtMs
    })
  }

  for (const existing of skills.values()) {
    registerSkillListing(existing)
  }

  const isSkillVisible = (doc: StoredSkillRecordDoc, callerAccountId: string): boolean => {
    if (doc.visibility !== "protected") return true
    if (doc.ownerAccountId === callerAccountId) return true
    if (store) {
      const grantKey = `${doc.scope}:${doc.scopeId}:skill:${doc.slug}:${callerAccountId}`
      if (store.entriesRaw("workload_gov.protected_grants").some(([k]) => k === grantKey)) {
        return true
      }
    }
    return false
  }

  const isResourceProtectedHidden = (
    scope: ActionScopeKind,
    scopeId: string,
    resourceType: string,
    resourceId: string,
    visibility: "workspace" | "protected",
    ownerAccountId: string,
    callerAccountId: string
  ): boolean => {
    if (visibility !== "protected") return false
    if (ownerAccountId === callerAccountId) return false
    if (store) {
      const grantKey = `${scope}:${scopeId}:${resourceType}:${resourceId}:${callerAccountId}`
      if (store.entriesRaw("workload_gov.protected_grants").some(([k]) => k === grantKey)) {
        return false
      }
    }
    return true
  }

  const listSkillManifestSync: WorkspaceArchAndSkillsServiceApi["listSkillManifestSync"] = (
    scope,
    scopeId,
    callerAccountId
  ) =>
    Array.from(skills.values())
      .filter(
        (d) =>
          d.scope === scope &&
          d.scopeId === scopeId &&
          isSkillVisible(d, callerAccountId)
      )
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((d) => {
        const latest = d.versions[d.versions.length - 1]
        return {
          slug: d.slug,
          version: d.latestVersion,
          bundle_sha256: latest?.bundleSha256 ?? "",
          file_count: latest?.files.length ?? 0,
          total_bytes: latest?.totalBytes ?? 0,
          updated_at_ms: d.updatedAtMs
        }
      })

  const listManifestAction = Effect.fn("WorkspaceArchAndSkillsService.list_manifest")(
    function*({
      caller,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const entries = listSkillManifestSync(scope, scopeId, caller.accountId)
      return yield* Effect.succeed({
        skills: entries,
        count: entries.length
      })
    }
  )

  const getBundleAction = Effect.fn("WorkspaceArchAndSkillsService.get_bundle")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const slug = typeof input["slug"] === "string" ? input["slug"].trim() : ""
      if (!isValidSkillSlug(slug)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Invalid skill slug."
          })
        )
      }
      const doc = skills.get(docKey(scope, scopeId, slug))
      if (!doc || !isSkillVisible(doc, caller.accountId)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Skill '${slug}' not found.`
          })
        )
      }
      const requestedVer =
        typeof input["version"] === "number" && Number.isInteger(input["version"])
          ? input["version"]
          : doc.latestVersion
      const verDoc = doc.versions.find((v) => v.version === requestedVer)
      if (!verDoc) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Skill '${slug}' version ${String(requestedVer)} not found.`
          })
        )
      }
      return {
        slug: doc.slug,
        version: verDoc.version,
        bundle_sha256: verDoc.bundleSha256,
        total_bytes: verDoc.totalBytes,
        files: verDoc.files,
        updated_at_ms: verDoc.createdAtMs
      }
    }
  )

  const putBundleAction = Effect.fn("WorkspaceArchAndSkillsService.put_bundle")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const slug = typeof input["slug"] === "string" ? input["slug"].trim() : ""
      if (!isValidSkillSlug(slug)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Skill slug must be 2..63 lowercase alphanumeric or hyphen characters."
          })
        )
      }
      const rawFiles = Array.isArray(input["files"]) ? input["files"] : []
      const parsedFiles: Array<SkillBundleFile> = []
      for (const item of rawFiles) {
        if (
          typeof item !== "object" ||
          item === null ||
          typeof (item as Record<string, unknown>)["path"] !== "string" ||
          typeof (item as Record<string, unknown>)["content"] !== "string"
        ) {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Each file in 'files' must be { path: string, content: string }."
            })
          )
        }
        parsedFiles.push({
          path: (item as Record<string, string>)["path"]!,
          content: (item as Record<string, string>)["content"]!
        })
      }

      const admission = admitSkillBundle(parsedFiles)
      if (!admission.ok) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: admission.status,
            code: admission.code,
            message: admission.message
          })
        )
      }

      const key = docKey(scope, scopeId, slug)
      const existing = skills.get(key)
      if (existing && !isSkillVisible(existing, caller.accountId)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Skill '${slug}' not found.`
          })
        )
      }

      const currentLatest = existing?.versions[existing.versions.length - 1]
      const expectedSha =
        typeof input["expected_sha256"] === "string"
          ? input["expected_sha256"].trim()
          : undefined
      if (expectedSha !== undefined) {
        const curSha = currentLatest?.bundleSha256 ?? ""
        if (expectedSha !== curSha) {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 409,
              code: "skill_conflict",
              message: `Skill '${slug}' bundle SHA-256 mismatch (expected '${expectedSha}', current '${curSha}').`
            })
          )
        }
      }

      // Idempotent no-op if identical bundle is already the latest version
      if (currentLatest && currentLatest.bundleSha256 === admission.bundleSha256) {
        return {
          skill: {
            slug,
            version: existing!.latestVersion,
            bundle_sha256: currentLatest.bundleSha256,
            file_count: currentLatest.files.length,
            total_bytes: currentLatest.totalBytes,
            updated_at_ms: existing!.updatedAtMs
          },
          unchanged: true
        }
      }

      const nowMs = Date.now()
      const nextVersion = (existing?.latestVersion ?? 0) + 1
      const versionDoc: StoredSkillVersionDoc = {
        version: nextVersion,
        bundleSha256: admission.bundleSha256,
        totalBytes: admission.totalBytes,
        files: admission.normalizedFiles,
        authorAccountId: caller.accountId,
        createdAtMs: nowMs
      }

      const visibility =
        input["visibility"] === "protected"
          ? "protected"
          : (existing?.visibility ?? "workspace")

      const doc: StoredSkillRecordDoc = existing
        ? {
            ...existing,
            visibility,
            latestVersion: nextVersion,
            versions: [...existing.versions, versionDoc],
            updatedAtMs: nowMs
          }
        : {
            slug,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            visibility,
            latestVersion: nextVersion,
            versions: [versionDoc],
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }

      skills.set(key, doc)
      registerSkillListing(doc)

      // Mirror SKILL.md into the workspace knowledge tree so `openagents.kb.search` indexes it automatically!
      const skillMd = admission.normalizedFiles.find((f) => f.path === "SKILL.md")
      if (skillMd && visibility === "workspace") {
        yield* actionInvoke
          .invoke({
            caller,
            request: {
              action: "openagents.file.write",
              scope,
              scope_id: scopeId,
              input: {
                path: `/workspace/skills/${slug}/SKILL.md`,
                text: skillMd.content,
                content_type: "text/markdown"
              },
              options: { version: 1 }
            }
          })
          .pipe(Effect.ignore)
      }

      return {
        skill: {
          slug: doc.slug,
          version: doc.latestVersion,
          bundle_sha256: versionDoc.bundleSha256,
          file_count: versionDoc.files.length,
          total_bytes: versionDoc.totalBytes,
          updated_at_ms: doc.updatedAtMs
        },
        unchanged: false
      }
    }
  )

  const buildLiveArchitectureGraph = (params: {
    readonly caller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly filterTag: string | null
    readonly title?: string | undefined
  }): Effect.Effect<ArchitectureGraph, ActionInvokeError> =>
    Effect.gen(function*() {
      const { caller, scope, scopeId, filterTag } = params
      const allResources = actionInvoke.listScopeResourcesSync(scope, scopeId)

      const allowedRefs = filterTag
        ? new Set(
            actionInvoke
              .listTaggedTargetsSync(scope, scopeId, filterTag)
              .map((t) => `${t.resource_type}:${t.resource_id}`)
          )
        : null

      // Query scope-wide telemetry p95 & tag billing summaries when available
      const telemEnv = yield* actionInvoke
        .invoke({
          caller,
          request: {
            action: "openagents.telemetry.query_aggregate",
            scope,
            scope_id: scopeId,
            input: {},
            options: { version: 1 }
          }
        })
        .pipe(Effect.orElseSucceed(() => null))
      const defaultP95Ms =
        telemEnv &&
        typeof (telemEnv.result as Record<string, unknown>)?.["p95_ms"] === "number"
          ? Number((telemEnv.result as Record<string, unknown>)["p95_ms"])
          : 0

      const spendByTag = new Map<string, number>()
      const billEnv = yield* actionInvoke
        .invoke({
          caller,
          request: {
            action: "openagents.billing.summarize_tag_usage",
            scope,
            scope_id: scopeId,
            input: {},
            options: { version: 1 }
          }
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (billEnv && typeof billEnv.result === "object" && billEnv.result !== null) {
        const rollups = (billEnv.result as Record<string, unknown>)["tags"]
        if (Array.isArray(rollups)) {
          for (const row of rollups) {
            if (typeof row === "object" && row !== null) {
              const r = row as Record<string, unknown>
              if (typeof r["tag"] === "string" && typeof r["period_spend_usd_micros"] === "number") {
                spendByTag.set(r["tag"], r["period_spend_usd_micros"])
              }
            }
          }
        }
      }

      const nodes: Array<ArchitectureGraphNode> = []
      const seenNodeIds = new Set<string>()
      const rawConfigs = new Map<string, Readonly<Record<string, unknown>>>()

      const tryAddResource = (params: {
        readonly resourceType: string
        readonly id: string
        readonly displayName: string
        readonly visibility: "workspace" | "protected"
        readonly ownerAccountId: string
        readonly configuration: Readonly<Record<string, unknown>>
      }) => {
        if (
          isResourceProtectedHidden(
            scope,
            scopeId,
            params.resourceType,
            params.id,
            params.visibility,
            params.ownerAccountId,
            caller.accountId
          )
        ) {
          return
        }
        const refKey = `${params.resourceType}:${params.id}`
        if (seenNodeIds.has(refKey)) return
        if (allowedRefs && !allowedRefs.has(refKey)) return
        seenNodeIds.add(refKey)

        const tags = actionInvoke.getResourceTags(
          scope,
          scopeId,
          params.resourceType,
          params.id
        )
        let attributedMicros = 0
        for (const t of tags) {
          attributedMicros += spendByTag.get(t) ?? 0
        }

        rawConfigs.set(refKey, params.configuration)
        nodes.push({
          id: refKey,
          resource_type: params.resourceType,
          display_name: params.displayName,
          layer: classifyResourceArchitectureLayer(params.resourceType),
          visibility: params.visibility,
          tags,
          p95_ms: defaultP95Ms,
          usd_spend_micros: attributedMicros
        })
      }

      for (const res of allResources) {
        tryAddResource({
          resourceType: res.resourceType,
          id: res.id,
          displayName: res.displayName,
          visibility: res.visibility,
          ownerAccountId: res.ownerAccountId,
          configuration: res.configuration
        })
      }

      // Also introspect live databases, functions, schedules, and events via read actions
      const probeList = (actionName: string) =>
        actionInvoke
          .invoke({
            caller,
            request: {
              action: actionName,
              scope,
              scope_id: scopeId,
              input: {},
              options: { version: 1 }
            }
          })
          .pipe(
            Effect.map((env) => (env.result ?? {}) as Record<string, unknown>),
            Effect.orElseSucceed(() => ({}) as Record<string, unknown>)
          )

      const dbList = yield* probeList("openagents.database.list")
      if (Array.isArray(dbList["databases"])) {
        for (const item of dbList["databases"]) {
          if (typeof item === "object" && item !== null) {
            const r = item as Record<string, unknown>
            const id = String(r["database_id"] ?? r["slug"] ?? "")
            const slug = String(r["slug"] ?? id)
            if (id) {
              tryAddResource({
                resourceType: "database",
                id,
                displayName: slug,
                visibility: "workspace",
                ownerAccountId: caller.accountId,
                configuration: r
              })
            }
          }
        }
      }

      const fnList = yield* probeList("openagents.function.list")
      if (Array.isArray(fnList["functions"])) {
        for (const item of fnList["functions"]) {
          if (typeof item === "object" && item !== null) {
            const r = item as Record<string, unknown>
            const id = String(r["function_id"] ?? r["name"] ?? "")
            const name = String(r["name"] ?? id)
            if (id) {
              tryAddResource({
                resourceType: "function",
                id,
                displayName: name,
                visibility: "workspace",
                ownerAccountId: caller.accountId,
                configuration: r
              })
            }
          }
        }
      }

      const schedList = yield* probeList("openagents.schedule.list")
      if (Array.isArray(schedList["schedules"])) {
        for (const item of schedList["schedules"]) {
          if (typeof item === "object" && item !== null) {
            const r = item as Record<string, unknown>
            const id = String(r["schedule_id"] ?? r["name"] ?? "")
            const name = String(r["name"] ?? id)
            if (id) {
              tryAddResource({
                resourceType: "schedule",
                id,
                displayName: name,
                visibility: "workspace",
                ownerAccountId: caller.accountId,
                configuration: r
              })
            }
          }
        }
      }

      const evList = yield* probeList("openagents.event.list")
      if (Array.isArray(evList["events"])) {
        for (const item of evList["events"]) {
          if (typeof item === "object" && item !== null) {
            const r = item as Record<string, unknown>
            const id = String(r["event_type"] ?? "")
            if (id) {
              tryAddResource({
                resourceType: "event",
                id,
                displayName: id,
                visibility: "workspace",
                ownerAccountId: caller.accountId,
                configuration: r
              })
            }
          }
        }
      }

      nodes.sort((a, b) => a.id.localeCompare(b.id))
      const nodeById = new Map(nodes.map((n) => [n.id, n]))
      const edgeKeys = new Set<string>()
      const edges: Array<ArchitectureGraphEdge> = []

      const addEdge = (fromId: string, toId: string, relation: string) => {
        if (fromId === toId || !nodeById.has(fromId) || !nodeById.has(toId)) return
        const k = `${fromId}->${toId}:${relation}`
        if (edgeKeys.has(k)) return
        edgeKeys.add(k)
        edges.push({ from_id: fromId, to_id: toId, relation })
      }

      // 1. Explicit target/dependency references in configuration
      for (const node of nodes) {
        const cfg = rawConfigs.get(node.id) ?? {}
        for (const [cfgKey, cfgVal] of Object.entries(cfg)) {
          if (typeof cfgVal !== "string" || cfgVal.length === 0) continue
          for (const candidate of nodes) {
            const bareId = candidate.id.slice(candidate.resource_type.length + 1)
            if (cfgVal === bareId || cfgVal === candidate.display_name) {
              addEdge(node.id, candidate.id, cfgKey)
            }
          }
        }
      }

      // 2. Shared system-tag pipeline flow (`trigger -> compute -> state -> surface`)
      const layerRank: Record<string, number> = {
        trigger: 0,
        compute: 1,
        state: 2,
        surface: 3
      }
      const byTag = new Map<string, Array<ArchitectureGraphNode>>()
      for (const node of nodes) {
        for (const t of node.tags) {
          const list = byTag.get(t) ?? []
          list.push(node)
          byTag.set(t, list)
        }
      }
      for (const [tag, group] of byTag.entries()) {
        for (const a of group) {
          for (const b of group) {
            if (layerRank[b.layer]! === layerRank[a.layer]! + 1) {
              addEdge(a.id, b.id, `tag:${tag}`)
            }
          }
        }
      }

      let totalMicros = 0
      const countedTags = new Set<string>()
      for (const node of nodes) {
        for (const t of node.tags) {
          if (!countedTags.has(t)) {
            countedTags.add(t)
            totalMicros += spendByTag.get(t) ?? 0
          }
        }
      }

      return {
        title:
          params.title?.trim() ||
          (filterTag ? `System Atlas: ${filterTag}` : `Workspace Atlas (${scope}:${scopeId})`),
        scope_label: `${scope}:${scopeId}`,
        filter_tag: filterTag,
        nodes,
        edges,
        total_usd_spend_micros: totalMicros
      }
    })

  const describeArchAction = Effect.fn("WorkspaceArchAndSkillsService.arch_describe")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const filterTag =
        typeof input["tag"] === "string" && input["tag"].trim().length > 0
          ? input["tag"].trim()
          : null
      const title =
        typeof input["title"] === "string" ? input["title"].trim() : undefined
      const graph = yield* buildLiveArchitectureGraph({
        caller,
        scope,
        scopeId,
        filterTag,
        title
      })
      return { graph }
    }
  )

  const renderSvgAction = Effect.fn("WorkspaceArchAndSkillsService.arch_render_svg")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const inlineGraph =
        typeof input["graph"] === "object" &&
        input["graph"] !== null &&
        Array.isArray((input["graph"] as Record<string, unknown>)["nodes"])
          ? (input["graph"] as ArchitectureGraph)
          : null
      const filterTag =
        typeof input["tag"] === "string" && input["tag"].trim().length > 0
          ? input["tag"].trim()
          : null
      const title =
        typeof input["title"] === "string" ? input["title"].trim() : undefined

      const graph =
        inlineGraph ??
        (yield* buildLiveArchitectureGraph({
          caller,
          scope,
          scopeId,
          filterTag,
          title
        }))
      if (graph.nodes.length === 0) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_node_count",
            message: "Cannot render schematic SVG for an empty architecture graph (0 nodes)."
          })
        )
      }
      const rendered = renderDeterministicSchematicSvg(graph)
      return {
        graph,
        layout: rendered.layout,
        svg: rendered.svg
      }
    }
  )

  const publishBlueprintAction = Effect.fn(
    "WorkspaceArchAndSkillsService.arch_publish_blueprint"
  )(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const inlineGraph =
      typeof input["graph"] === "object" &&
      input["graph"] !== null &&
      Array.isArray((input["graph"] as Record<string, unknown>)["nodes"])
        ? (input["graph"] as ArchitectureGraph)
        : null
    const filterTag =
      typeof input["tag"] === "string" && input["tag"].trim().length > 0
        ? input["tag"].trim()
        : null
    const title =
      typeof input["title"] === "string" ? input["title"].trim() : undefined

    const rawGraph =
      inlineGraph ??
      (yield* buildLiveArchitectureGraph({
        caller,
        scope,
        scopeId,
        filterTag,
        title
      }))

    // If caller supplied an explicit graph containing protected nodes or secrets, fail closed (422)!
    if (inlineGraph !== null) {
      const explicitCheck = admitArchitectureExport(inlineGraph)
      if (!explicitCheck.ok) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: explicitCheck.status,
            code: explicitCheck.code,
            message: explicitCheck.message
          })
        )
      }
    }

    const sanitizedGraph = sanitizeArchitectureGraphForPublic(rawGraph)
    const exportDecision = admitArchitectureExport(sanitizedGraph)
    if (!exportDecision.ok) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: exportDecision.status,
          code: exportDecision.code,
          message: exportDecision.message
        })
      )
    }

    const { svg } = renderDeterministicSchematicSvg(sanitizedGraph)
    const starterPrompt = renderStarterBlueprintPrompt(sanitizedGraph)

    const atlasSlug = sanitizeSlugPart(
      typeof input["atlas_slug"] === "string"
        ? input["atlas_slug"]
        : `atlas-${scopeId}`,
      "atlas-main"
    )
    const systemSlug = sanitizeSlugPart(
      typeof input["system_slug"] === "string"
        ? input["system_slug"]
        : filterTag ?? "workspace",
      "system"
    )
    const routePrefix = `/ext/${systemSlug}`

    const htmlPage = [
      "<!doctype html>",
      '<html lang="en"><head><meta charset="utf-8" />',
      `<title>${escapeHtml(sanitizedGraph.title)} — OpenAgents Blueprint</title>`,
      '<style>@font-face{font-family:"Psionic Sans";font-style:normal;font-display:swap;font-weight:100 900;src:url(/fonts/PsionicSans-Variable.woff2) format("woff2");}@font-face{font-family:"Psionic Mono";font-style:normal;font-display:swap;font-weight:100 900;src:url(/fonts/PsionicMono-Variable.woff2) format("woff2");}body{background:rgb(9,9,11);color:rgb(244,244,245);font-family:"Psionic Sans",sans-serif;margin:0;padding:32px;}pre{background:rgb(24,24,27);border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:16px;overflow:auto;color:rgb(228,228,231);font-family:"Psionic Mono",monospace;font-size:13px;}button{background:rgb(24,24,27);color:rgb(244,244,245);border:1px solid rgba(255,255,255,0.14);border-radius:8px;padding:8px 14px;font-family:"Psionic Sans",sans-serif;font-size:13px;cursor:pointer;}</style>',
      "</head><body>",
      `<h1>${escapeHtml(sanitizedGraph.title)}</h1>`,
      `<div id="schematic">${svg}</div>`,
      '<div style="margin-top:24px;display:flex;align-items:center;justify-content:space-between;">',
      "<h2>Starter Blueprint</h2>",
      '<button type="button" onclick="navigator.clipboard.writeText(document.getElementById(\'oa-starter-prompt\').textContent)">Copy prompt for OpenAgents</button>',
      "</div>",
      `<pre id="oa-starter-prompt">${escapeHtml(starterPrompt)}</pre>`,
      "</body></html>"
    ].join("\n")

    // Verify public leak gate explicitly before mounting route
    const lintEnv = yield* actionInvoke.invoke({
      caller,
      request: {
        action: "openagents.website.lint_public_payload",
        scope,
        scope_id: scopeId,
        input: { content: htmlPage },
        options: { version: 1 }
      }
    })
    const lintRes = (lintEnv.result ?? {}) as Record<string, unknown>
    if (lintRes["ok"] === false) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 422,
          code: "public_leak_detected",
          message: String(
            lintRes["reason"] ?? "Blueprint page failed public leak scanner."
          )
        })
      )
    }

    // Ensure website exists, upsert route, and publish
    yield* actionInvoke
      .invoke({
        caller,
        request: {
          action: "openagents.website.create",
          scope,
          scope_id: scopeId,
          input: {
            slug: atlasSlug,
            display_name: `Architecture Atlas (${atlasSlug})`
          },
          options: { version: 1 }
        }
      })
      .pipe(
        Effect.catchTag("ActionInvokeError", (err) =>
          err.status === 409 ? Effect.succeed(null) : Effect.fail(err)
        )
      )

    yield* actionInvoke.invoke({
      caller,
      request: {
        action: "openagents.website.upsert_route",
        scope,
        scope_id: scopeId,
        input: {
          website: atlasSlug,
          path_prefix: routePrefix,
          access_mode: "public",
          target_kind: "static",
          content_type: "text/html; charset=utf-8",
          body: htmlPage
        },
        options: { version: 1 }
      }
    })

    yield* actionInvoke.invoke({
      caller,
      request: {
        action: "openagents.website.publish",
        scope,
        scope_id: scopeId,
        input: {
          website: atlasSlug,
          published: true
        },
        options: { version: 1 }
      }
    })

    return {
      atlas_slug: atlasSlug,
      route_prefix: routePrefix,
      public_path: `/sites/${atlasSlug}${routePrefix}`,
      node_count: sanitizedGraph.nodes.length,
      edge_count: sanitizedGraph.edges.length,
      starter_prompt: starterPrompt,
      svg
    }
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.skill.list_manifest",
      version: 1,
      description:
        "List versioned workspace skills and their content-addressed SHA-256 bundle digests.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: listManifestAction
    },
    {
      name: "openagents.skill.get_bundle",
      version: 1,
      description:
        "Fetch a versioned workspace skill bundle (SKILL.md + supporting files) and its SHA-256 digest.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["slug"]),
      invoke: getBundleAction
    },
    {
      name: "openagents.skill.put_bundle",
      version: 1,
      description:
        "Upload a secret/path-scrubbed skill bundle with optional expected_sha256 CAS and automatic kb.search indexing.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["slug", "files"]),
      invoke: putBundleAction
    },
    {
      name: "openagents.arch.describe",
      version: 1,
      description:
        "Introspect live workspace resources, subscriptions, p95 latency histograms, and USD tag spend into a topological ArchitectureGraph.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: describeArchAction
    },
    {
      name: "openagents.arch.render_svg",
      version: 1,
      description:
        "Render a byte-deterministic Darklit orthogonal schematic SVG (>= 16px box gutters) from a live or inline ArchitectureGraph.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: renderSvgAction
    },
    {
      name: "openagents.arch.publish_blueprint",
      version: 1,
      description:
        "Sanitize and publish a leak-gated architecture schematic SVG + 'Copy prompt for OpenAgents' starter sheet to /sites/<atlas>/ext/<system>.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: publishBlueprintAction
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    listSkillManifestSync
  }
}

export class WorkspaceArchAndSkillsService extends Context.Service<
  WorkspaceArchAndSkillsService,
  WorkspaceArchAndSkillsServiceApi
>()("openagents/server/WorkspaceArchAndSkillsService") {
  static readonly makeMemory = makeWorkspaceArchAndSkillsServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceArchAndSkillsService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      return makeWorkspaceArchAndSkillsServiceImpl({ actionInvoke })
    })
  )
}
