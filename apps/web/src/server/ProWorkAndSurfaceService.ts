// Firm reason: 1 (Effect v4 control-plane service for Wave 4 Project Work Graph, capacity rollup, conditional artv_ library revisions, /surface MCP Apps, and host bridge).
import { randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import { memorySha256Hex } from "@openagentsinc/shared/memory-ledger.ts"
import {
  computeProjectCapacitySummary,
  parseSurfaceSlashCommand,
  renderInteractiveDecisionSurfaceHtml,
  type LibraryBridgeActionRequest,
  type LibraryBridgeActionResponse,
  type LibraryRevisionRecord,
  type ProjectCapacitySettings,
  type ProjectWorkGraphResponse,
  type ReplaceLibraryDocumentRequest,
  type UpsertWorkItemRequest,
  type WorkItemDisposition,
  type WorkItemKind,
  type WorkItemRecord,
  type WorkItemState
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import type {
  CoordinatorMessageResponse,
  ProjectLibraryItem
} from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { InteractionService, type InteractionServiceApi } from "./InteractionService.ts"
import {
  hydrateLibraryRevisionsFromConvex,
  hydrateWorkItemsFromConvex
} from "./proConvexReadThrough.ts"
import { ProjectWorkspaceStore, type ProjectWorkspaceStoreApi } from "./ProjectWorkspaceStore.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class ProWorkAndSurfaceError {
  readonly _tag = "ProWorkAndSurfaceError"
  readonly status: number
  readonly code: string
  readonly message: string
  constructor(message: string, status = 500, code = "work_surface_error") {
    this.message = message
    this.status = status
    this.code = code
  }
}

const makePrefixedId = (prefix: string): string =>
  `${prefix}_${randomBytes(10).toString("hex")}`

export interface ProWorkAndSurfaceServiceApi {
  readonly mode: "convex" | "memory"
  readonly listProjectWorkGraph: (
    accountId: string,
    projectId: string,
    filter?: {
      readonly kind?: WorkItemKind | undefined
      readonly state?: WorkItemState | undefined
      readonly disposition?: WorkItemDisposition | undefined
    }
  ) => Effect.Effect<ProjectWorkGraphResponse, ProWorkAndSurfaceError>
  readonly upsertProjectWorkItem: (
    accountId: string,
    projectId: string,
    req: UpsertWorkItemRequest
  ) => Effect.Effect<{ readonly item: WorkItemRecord; readonly graph: ProjectWorkGraphResponse }, ProWorkAndSurfaceError>
  readonly updateProjectCapacity: (
    accountId: string,
    projectId: string,
    patch: {
      readonly targetLaunchMs?: number | undefined
      readonly availableEngineerDays?: number | undefined
      readonly riskBufferPct?: number | undefined
    }
  ) => Effect.Effect<ProjectWorkGraphResponse, ProWorkAndSurfaceError>
  readonly replaceLibraryDocument: (
    accountId: string,
    projectId: string,
    itemId: string,
    req: ReplaceLibraryDocumentRequest,
    bridgeActionSummary?: string | undefined
  ) => Effect.Effect<{ readonly item: ProjectLibraryItem; readonly revision: LibraryRevisionRecord }, ProWorkAndSurfaceError>
  readonly listLibraryRevisions: (
    accountId: string,
    projectId: string,
    itemId: string
  ) => Effect.Effect<ReadonlyArray<LibraryRevisionRecord>, ProWorkAndSurfaceError>
  readonly executeLibraryBridgeAction: (
    accountId: string,
    projectId: string,
    itemId: string,
    req: LibraryBridgeActionRequest
  ) => Effect.Effect<LibraryBridgeActionResponse, ProWorkAndSurfaceError>
  readonly tryHandleCoordinatorSurfaceSlash: (
    accountId: string,
    projectId: string,
    rawText: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<
    | (CoordinatorMessageResponse & {
        readonly surface?: {
          readonly item: ProjectLibraryItem
          readonly revision: LibraryRevisionRecord
        }
      })
    | null,
    ProWorkAndSurfaceError
  >
  readonly tryHandleSessionSurfaceSlash: (
    accountId: string,
    conversationId: string,
    payload: StartTurnRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot | null, ProWorkAndSurfaceError>
}

interface MakeProWorkAndSurfaceDeps {
  readonly interactionService: InteractionServiceApi
  readonly teamProjectStore: TeamProjectStoreApi
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly hub: Context.Service.Shape<typeof SessionHub>
  readonly convexClient?: ConvexAdminClientApi | null | undefined
}

export const makeProWorkAndSurfaceServiceImpl = (
  deps: MakeProWorkAndSurfaceDeps
): ProWorkAndSurfaceServiceApi => {
  const {
    interactionService,
    teamProjectStore,
    workspaceStore,
    eventStore,
    hub,
    convexClient
  } = deps

  const workByProject = new Map<string, Map<string, WorkItemRecord>>()
  const hydratedWorkProjects = new Set<string>()
  const capacityByProject = new Map<string, ProjectCapacitySettings>()
  const revisionsByItem = new Map<string, Array<LibraryRevisionRecord>>()

  const requireAuthorizedProject = (accountId: string, projectId: string) =>
    Effect.gen(function*() {
      const cleanId = projectId.trim()
      const proj = yield* teamProjectStore
        .getProject(accountId, cleanId)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      if (!proj || proj.archived) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError(`Project "${projectId}" is not accessible.`, 403, "forbidden")
        )
      }
      return proj
    })

  const getCapacityForProject = (projectId: string): ProjectCapacitySettings =>
    capacityByProject.get(projectId) ?? {
      availableEngineerDays: 60,
      riskBufferPct: 15
    }

  const listProjectWorkGraph: ProWorkAndSurfaceServiceApi["listProjectWorkGraph"] = (
    accountId,
    projectId,
    filter
  ) =>
    Effect.gen(function*() {
      yield* requireAuthorizedProject(accountId, projectId)
      if (!hydratedWorkProjects.has(projectId) && convexClient) {
        hydratedWorkProjects.add(projectId)
        const remote = yield* hydrateWorkItemsFromConvex(convexClient, projectId)
        if (remote.length > 0) {
          const map = workByProject.get(projectId) ?? new Map<string, WorkItemRecord>()
          for (const item of remote) {
            if (!map.has(item.workItemId)) map.set(item.workItemId, item)
          }
          workByProject.set(projectId, map)
        }
      }
      const projMap = workByProject.get(projectId) ?? new Map<string, WorkItemRecord>()
      const allItems = Array.from(projMap.values()).sort((a, b) => b.updatedMs - a.updatedMs)
      const filtered = allItems.filter((item) => {
        if (filter?.kind && item.kind !== filter.kind) return false
        if (filter?.state && item.state !== filter.state) return false
        if (filter?.disposition && item.disposition !== filter.disposition) return false
        return true
      })
      return {
        projectId,
        items: filtered,
        capacity: computeProjectCapacitySummary(allItems, getCapacityForProject(projectId))
      }
    })

  const updateProjectCapacity: ProWorkAndSurfaceServiceApi["updateProjectCapacity"] = (
    accountId,
    projectId,
    patch
  ) =>
    Effect.gen(function*() {
      yield* requireAuthorizedProject(accountId, projectId)
      const current = getCapacityForProject(projectId)
      const next: ProjectCapacitySettings = {
        ...(patch.targetLaunchMs !== undefined
          ? { targetLaunchMs: patch.targetLaunchMs }
          : current.targetLaunchMs !== undefined
            ? { targetLaunchMs: current.targetLaunchMs }
            : {}),
        availableEngineerDays:
          patch.availableEngineerDays !== undefined
            ? Math.max(0, patch.availableEngineerDays)
            : current.availableEngineerDays,
        riskBufferPct:
          patch.riskBufferPct !== undefined
            ? Math.max(0, Math.min(80, patch.riskBufferPct))
            : current.riskBufferPct
      }
      capacityByProject.set(projectId, next)
      return yield* listProjectWorkGraph(accountId, projectId)
    })

  const upsertProjectWorkItem: ProWorkAndSurfaceServiceApi["upsertProjectWorkItem"] = (
    accountId,
    projectId,
    req
  ) =>
    Effect.gen(function*() {
      const proj = yield* requireAuthorizedProject(accountId, projectId)
      const title = req.title.trim()
      if (!title) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError("Work item title is required.", 400, "invalid_input")
        )
      }

      if (req.capacityPatch) {
        yield* updateProjectCapacity(accountId, projectId, req.capacityPatch)
      }

      let projMap = workByProject.get(projectId)
      if (!projMap) {
        projMap = new Map()
        workByProject.set(projectId, projMap)
      }

      const workItemId = req.workItemId?.trim() || makePrefixedId("work")
      const existing = projMap.get(workItemId)
      const currentRev = existing?.revision ?? 0

      if (req.expectedRevision !== undefined && req.expectedRevision !== currentRev) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError(
            `Revision conflict on "${workItemId}": expected r${req.expectedRevision}, current is r${currentRev}.`,
            409,
            "revision_conflict"
          )
        )
      }

      const nowMs = Date.now()
      const nextRev = currentRev + 1
      const item: WorkItemRecord = {
        workItemId,
        projectId,
        ...(proj.teamId ? { teamId: proj.teamId } : {}),
        revision: nextRev,
        kind: req.kind ?? existing?.kind ?? "work",
        title,
        body: req.body !== undefined ? req.body : existing?.body ?? "",
        ...(req.accountableAccountId !== undefined
          ? { accountableAccountId: req.accountableAccountId }
          : existing?.accountableAccountId !== undefined
            ? { accountableAccountId: existing.accountableAccountId }
            : {}),
        state: req.state ?? existing?.state ?? "open",
        ...(req.disposition !== undefined
          ? { disposition: req.disposition }
          : existing?.disposition !== undefined
            ? { disposition: existing.disposition }
            : {}),
        ...(req.frame !== undefined
          ? { frame: req.frame }
          : existing?.frame !== undefined
            ? { frame: existing.frame }
            : {}),
        ...(req.acceptance !== undefined
          ? { acceptance: req.acceptance }
          : existing?.acceptance !== undefined
            ? { acceptance: existing.acceptance }
            : {}),
        relations: req.relations ? [...req.relations] : existing?.relations ?? [],
        resources: req.resources ? [...req.resources] : existing?.resources ?? [],
        labels: req.labels ? [...req.labels] : existing?.labels ?? [],
        ...(req.dueAtMs !== undefined
          ? { dueAtMs: req.dueAtMs }
          : existing?.dueAtMs !== undefined
            ? { dueAtMs: existing.dueAtMs }
            : {}),
        ...(req.timeboxEstimateDays !== undefined
          ? { timeboxEstimateDays: req.timeboxEstimateDays }
          : existing?.timeboxEstimateDays !== undefined
            ? { timeboxEstimateDays: existing.timeboxEstimateDays }
            : {}),
        ...(req.externalSource !== undefined
          ? { externalSource: req.externalSource }
          : existing?.externalSource !== undefined
            ? { externalSource: existing.externalSource }
            : {}),
        createdByAccountId: existing?.createdByAccountId ?? accountId,
        createdMs: existing?.createdMs ?? nowMs,
        updatedMs: nowMs
      }

      projMap.set(workItemId, item)

      if (convexClient) {
        yield* convexClient
          .mutation("projectPrimitives:upsertWorkItemInternal", {
            workItemId: item.workItemId,
            projectId: item.projectId,
            ...(item.teamId ? { teamId: item.teamId } : {}),
            ...(req.expectedRevision !== undefined
              ? { expectedRevision: req.expectedRevision }
              : {}),
            kind: item.kind,
            title: item.title,
            body: item.body,
            ...(item.accountableAccountId
              ? { accountableAccountId: item.accountableAccountId }
              : {}),
            state: item.state,
            ...(item.disposition ? { disposition: item.disposition } : {}),
            ...(item.frame ? { frame: item.frame } : {}),
            ...(item.acceptance ? { acceptance: item.acceptance } : {}),
            relations: [...item.relations],
            resources: [...item.resources],
            labels: [...item.labels],
            ...(item.dueAtMs !== undefined ? { dueAtMs: item.dueAtMs } : {}),
            ...(item.timeboxEstimateDays !== undefined
              ? { timeboxEstimateDays: item.timeboxEstimateDays }
              : {}),
            ...(item.externalSource ? { externalSource: item.externalSource } : {}),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      const graph = yield* listProjectWorkGraph(accountId, projectId)
      return { item, graph }
    })

  const replaceLibraryDocument: ProWorkAndSurfaceServiceApi["replaceLibraryDocument"] = (
    accountId,
    projectId,
    itemId,
    req,
    bridgeActionSummary
  ) =>
    Effect.gen(function*() {
      yield* requireAuthorizedProject(accountId, projectId)
      const cleanItemId = itemId.trim() || makePrefixedId("art")
      const history = revisionsByItem.get(`${projectId}:${cleanItemId}`) ?? []
      const currentRev = history[0]?.revision ?? 0

      if (req.expectedRevision !== undefined && req.expectedRevision !== currentRev) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError(
            `Library revision conflict on "${cleanItemId}": expected r${req.expectedRevision}, current is r${currentRev}.`,
            409,
            "revision_conflict"
          )
        )
      }

      const nextRev = currentRev + 1
      const nowMs = Date.now()
      const mimeType = (req.mimeType ?? "text/markdown").trim()
      const summary = (req.summary ?? `Revision r${nextRev}`).trim()
      const byteLength = Buffer.byteLength(req.content, "utf8")
      const sha256 = memorySha256Hex(req.content)
      const revisionId = makePrefixedId("artv")

      const libraryItem = yield* workspaceStore
        .upsertLibraryItem(accountId, projectId, {
          id: cleanItemId,
          kind: req.kind ?? (mimeType.includes("profile=mcp-app") ? "artifact" : "upload"),
          title: req.title.trim(),
          mimeType,
          content: req.content,
          summary,
          sourceConversationId: req.sourceConversationId ?? null,
          byteLength
        })
        .pipe(
          Effect.mapError(
            (e) => new ProWorkAndSurfaceError(e.message, e.status, "library_error")
          )
        )

      const revRecord: LibraryRevisionRecord = {
        revisionId,
        itemId: libraryItem.id,
        projectId,
        revision: nextRev,
        title: libraryItem.title,
        mimeType,
        content: req.content,
        summary,
        sha256,
        byteLength,
        ...(req.mcpAppMetaJson ? { mcpAppMetaJson: req.mcpAppMetaJson } : {}),
        ...(bridgeActionSummary ? { bridgeActionSummary } : {}),
        ...(req.sourceConversationId ? { sourceConversationId: req.sourceConversationId } : {}),
        actorAccountId: accountId,
        createdMs: nowMs
      }

      const nextHistory = [revRecord, ...history]
      revisionsByItem.set(`${projectId}:${libraryItem.id}`, nextHistory)

      if (convexClient) {
        yield* convexClient
          .mutation("projectPrimitives:appendLibraryRevisionInternal", {
            revisionId: revRecord.revisionId,
            itemId: revRecord.itemId,
            projectId: revRecord.projectId,
            ...(req.expectedRevision !== undefined
              ? { expectedRevision: req.expectedRevision }
              : {}),
            title: revRecord.title,
            mimeType: revRecord.mimeType,
            content: revRecord.content,
            summary: revRecord.summary,
            sha256: revRecord.sha256,
            byteLength: revRecord.byteLength,
            ...(revRecord.mcpAppMetaJson ? { mcpAppMetaJson: revRecord.mcpAppMetaJson } : {}),
            ...(revRecord.bridgeActionSummary
              ? { bridgeActionSummary: revRecord.bridgeActionSummary }
              : {}),
            ...(revRecord.sourceConversationId
              ? { sourceConversationId: revRecord.sourceConversationId }
              : {}),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      return { item: libraryItem, revision: revRecord }
    })

  const listLibraryRevisions: ProWorkAndSurfaceServiceApi["listLibraryRevisions"] = (
    accountId,
    projectId,
    itemId
  ) =>
    Effect.gen(function*() {
      yield* requireAuthorizedProject(accountId, projectId)
      const key = `${projectId}:${itemId.trim()}`
      if (!revisionsByItem.has(key) && convexClient) {
        const remote = yield* hydrateLibraryRevisionsFromConvex(convexClient, projectId, itemId.trim())
        if (remote.length > 0) {
          revisionsByItem.set(key, [...remote])
        }
      }
      return revisionsByItem.get(key) ?? []
    })

  const executeLibraryBridgeAction: ProWorkAndSurfaceServiceApi["executeLibraryBridgeAction"] = (
    accountId,
    projectId,
    itemId,
    req
  ) =>
    Effect.gen(function*() {
      const ws = yield* workspaceStore
        .getWorkspace(accountId, projectId)
        .pipe(Effect.mapError((e) => new ProWorkAndSurfaceError(e.message, e.status)))
      if (!ws) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError(`Project "${projectId}" not found.`, 404, "not_found")
        )
      }
      const existingItem = ws.libraryItems.find((l) => l.id === itemId.trim())
      if (!existingItem) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError(`Library item "${itemId}" not found.`, 404, "not_found")
        )
      }

      const resolvedInteractionIds: Array<string> = []
      const patchedWorkItemIds: Array<string> = []
      let submittedConversationId: string | null = null

      if (req.action === "resolve_interactions") {
        for (const patch of req.interactions ?? []) {
          const resolved = yield* interactionService
            .resolveInteraction(accountId, projectId, patch.interactionId, {
              ...(patch.choiceId ? { choiceId: patch.choiceId } : {}),
              ...(patch.freeformText ? { freeformText: patch.freeformText } : {}),
              injectIntoSession: true
            })
            .pipe(
              Effect.mapError(
                (e) => new ProWorkAndSurfaceError(e.message, e.status, "interaction_error")
              )
            )
          resolvedInteractionIds.push(resolved.interaction.interactionId)
        }
      } else if (req.action === "patch_work_items") {
        const projMap = workByProject.get(projectId)
        for (const patch of req.workPatches ?? []) {
          const existingWork = projMap?.get(patch.workItemId)
          const title = existingWork?.title ?? patch.workItemId
          const upserted = yield* upsertProjectWorkItem(accountId, projectId, {
            workItemId: patch.workItemId,
            title,
            ...(patch.disposition ? { disposition: patch.disposition } : {}),
            ...(patch.state ? { state: patch.state } : {}),
            ...(patch.timeboxEstimateDays !== undefined
              ? { timeboxEstimateDays: patch.timeboxEstimateDays }
              : {})
          })
          patchedWorkItemIds.push(upserted.item.workItemId)
        }
      } else if (req.action === "submit_turn") {
        const defaultCoord =
          ws.coordinatorConversationId ??
          (yield* workspaceStore
            .ensureCoordinator(accountId, projectId)
            .pipe(Effect.mapError((e) => new ProWorkAndSurfaceError(e.message, e.status))))
        const targetConv = (req.targetConversationId ?? "").trim() || defaultCoord
        const text = (req.turnText ?? req.summaryNote ?? "").trim()
        if (text.length > 0) {
          const turnId = makeTurnId()
          yield* eventStore.ensureConversation(accountId, targetConv, { projectId }).pipe(Effect.ignore)
          yield* eventStore
            .appendEvent(accountId, {
              conversation: targetConv,
              turn: turnId,
              event: { kind: "user_message", text }
            })
            .pipe(Effect.ignore)
          yield* hub
            .startTurn(
              targetConv,
              {
                task: text,
                extraPinnedContext: `Feedback from live decision surface "${existingItem.title}" (itemId=${existingItem.id}). If decisions changed, publish an updated revision via pro_surface_publish with item_id="${existingItem.id}".`
              },
              { accountId }
            )
            .pipe(Effect.ignore)
          submittedConversationId = targetConv
        }
      }

      const history = revisionsByItem.get(`${projectId}:${existingItem.id}`) ?? []
      const nextRevNumber = (history[0]?.revision ?? 0) + 1
      const bridgeSummary =
        (req.summaryNote ?? "").trim() ||
        `Bridge action: ${req.action}`

      let nextContent = req.nextContent ?? existingItem.content
      const isStaticSurfaceTemplate =
        existingItem.content.includes('class="opt-btn"') ||
        existingItem.content.includes("Select an option or scope disposition")
      if (
        !req.nextContent &&
        isStaticSurfaceTemplate &&
        existingItem.mimeType.includes("profile=mcp-app") &&
        bridgeSummary.length > 0
      ) {
        const rootSummary =
          history[history.length - 1]?.summary || existingItem.summary || existingItem.title
        const parsedSurface = parseSurfaceSlashCommand(
          `/surface ${existingItem.title} :: ${rootSummary}`
        )
        if (parsedSurface) {
          const liveWork = [...(workByProject.get(projectId)?.values() ?? [])]
          const liveIxns = yield* interactionService
            .listProjectInteractions(accountId, projectId, { state: "open", limit: 12 })
            .pipe(
              Effect.map((r) => r.interactions.filter((x) => x.choices.length > 0)),
              Effect.orElseSucceed(() => [])
            )
          nextContent = renderInteractiveDecisionSurfaceHtml({
            title: existingItem.title,
            prompt: parsedSurface.prompt,
            options: parsedSurface.options,
            revision: nextRevNumber,
            decisionNote: bridgeSummary,
            workItems: liveWork,
            interactions: liveIxns
          }).html
        }
      }

      const { revision } = yield* replaceLibraryDocument(
        accountId,
        projectId,
        existingItem.id,
        {
          ...(req.expectedRevision !== undefined
            ? { expectedRevision: req.expectedRevision }
            : {}),
          title: existingItem.title,
          mimeType: existingItem.mimeType,
          content: nextContent,
          summary: bridgeSummary,
          kind: existingItem.kind,
          ...(existingItem.sourceConversationId
            ? { sourceConversationId: existingItem.sourceConversationId }
            : {})
        },
        bridgeSummary
      )

      return {
        ok: true,
        action: req.action,
        itemId: existingItem.id,
        revision,
        resolvedInteractionIds,
        patchedWorkItemIds,
        submittedConversationId
      }
    })

  const createSurfaceArtifact = (
    accountId: string,
    projectId: string,
    conversationId: string,
    rawText: string
  ) =>
    Effect.gen(function*() {
      const parsed = parseSurfaceSlashCommand(rawText)
      if (!parsed) return null
      const liveWork = [...(workByProject.get(projectId)?.values() ?? [])]
      const liveIxns = yield* interactionService
        .listProjectInteractions(accountId, projectId, { state: "open", limit: 12 })
        .pipe(
          Effect.map((r) => r.interactions.filter((x) => x.choices.length > 0)),
          Effect.orElseSucceed(() => [])
        )
      const rendered = renderInteractiveDecisionSurfaceHtml({
        title: parsed.title,
        prompt: parsed.prompt,
        options: parsed.options,
        revision: 1,
        workItems: liveWork,
        interactions: liveIxns
      })
      const itemId = makePrefixedId("surf")
      const { item, revision } = yield* replaceLibraryDocument(
        accountId,
        projectId,
        itemId,
        {
          title: parsed.title,
          mimeType: rendered.mimeType,
          content: rendered.html,
          summary: parsed.prompt,
          kind: "artifact",
          sourceConversationId: conversationId
        },
        "Initial /surface publication"
      )
      const summary = [
        `**Published Live Decision Surface \`${item.id}\`** (\`r${revision.revision}\` · \`${rendered.mimeType}\`)`,
        `**${parsed.title}** — open the **Library** tab in Overview to inspect and click options interactively.`,
        parsed.options.map((o, i) => `${i + 1}. ${o}`).join("\n")
      ].join("\n\n")
      return { item, revision, summary }
    })

  const tryHandleCoordinatorSurfaceSlash: ProWorkAndSurfaceServiceApi["tryHandleCoordinatorSurfaceSlash"] =
    (accountId, projectId, rawText) =>
      Effect.gen(function*() {
        const parsed = parseSurfaceSlashCommand(rawText)
        if (!parsed) return null
        const ws = yield* workspaceStore
          .getWorkspace(accountId, projectId)
          .pipe(Effect.mapError((e) => new ProWorkAndSurfaceError(e.message, e.status)))
        if (!ws) return null
        const coordId = yield* workspaceStore
          .ensureCoordinator(accountId, projectId)
          .pipe(Effect.mapError((e) => new ProWorkAndSurfaceError(e.message, e.status)))
        const created = yield* createSurfaceArtifact(accountId, projectId, coordId, rawText)
        if (!created) return null

        const turnId = makeTurnId()
        yield* eventStore.ensureConversation(accountId, coordId, { projectId }).pipe(Effect.ignore)
        yield* eventStore
          .appendEvent(accountId, {
            conversation: coordId,
            turn: turnId,
            event: { kind: "user_message", text: rawText }
          })
          .pipe(Effect.ignore)
        yield* eventStore
          .appendEvent(accountId, {
            conversation: coordId,
            turn: turnId,
            event: { kind: "text_delta", text: created.summary }
          })
          .pipe(Effect.ignore)
        yield* eventStore
          .appendEvent(accountId, {
            conversation: coordId,
            turn: turnId,
            event: { kind: "completed", text: created.summary, stopReason: "end_turn" }
          })
          .pipe(Effect.ignore)

        return {
          action: "replied_coordinator",
          coordinatorConversationId: coordId,
          summary: created.summary,
          spawnedThreadIds: [],
          routedThreadId: null,
          routineId: null,
          mergedPrIds: [],
          proposedPlan: null,
          surface: {
            item: created.item,
            revision: created.revision
          }
        }
      })

  const tryHandleSessionSurfaceSlash: ProWorkAndSurfaceServiceApi["tryHandleSessionSurfaceSlash"] = (
    accountId,
    conversationId,
    payload,
    ctx
  ) =>
    Effect.gen(function*() {
      const parsed = parseSurfaceSlashCommand(payload.task)
      if (!parsed) return null
      const conv = yield* eventStore
        .getConversation(accountId, conversationId)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      if (!conv?.projectId) {
        return yield* Effect.fail(
          new ProWorkAndSurfaceError("/surface requires a project-bound session.", 400, "missing_project")
        )
      }
      const created = yield* createSurfaceArtifact(
        accountId,
        conv.projectId,
        conversationId,
        payload.task
      )
      if (!created) return null

      const turnId = makeTurnId()
      yield* eventStore.ensureConversation(accountId, conversationId).pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "user_message", text: payload.task }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "text_delta", text: created.summary }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "completed", text: created.summary, stopReason: "end_turn" }
        })
        .pipe(Effect.ignore)
      return yield* hub
        .getSnapshot(conversationId, ctx ?? { accountId })
        .pipe(Effect.mapError((e) => new ProWorkAndSurfaceError(String(e), 500)))
    })

  return {
    mode: convexClient ? "convex" : "memory",
    listProjectWorkGraph,
    upsertProjectWorkItem,
    updateProjectCapacity,
    replaceLibraryDocument,
    listLibraryRevisions,
    executeLibraryBridgeAction,
    tryHandleCoordinatorSurfaceSlash,
    tryHandleSessionSurfaceSlash
  }
}

export class ProWorkAndSurfaceService extends Context.Service<
  ProWorkAndSurfaceService,
  ProWorkAndSurfaceServiceApi
>()("openagents/ProWorkAndSurfaceService") {
  static readonly layerMemory = (opts?: {
    readonly convexClient?: ConvexAdminClientApi | null | undefined
  }): Layer.Layer<
    ProWorkAndSurfaceService,
    never,
    InteractionService | TeamProjectStore | ProjectWorkspaceStore | SessionEventStore | SessionHub
  > =>
    Layer.effect(
      ProWorkAndSurfaceService,
      Effect.gen(function*() {
        const interactionService = yield* InteractionService
        const teamProjectStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const hub = yield* SessionHub
        return ProWorkAndSurfaceService.of(
          makeProWorkAndSurfaceServiceImpl({
            interactionService,
            teamProjectStore,
            workspaceStore,
            eventStore,
            hub,
            convexClient: opts?.convexClient ?? null
          })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return ProWorkAndSurfaceService.layerMemory()
      }
      return Layer.effect(
        ProWorkAndSurfaceService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const interactionService = yield* InteractionService
          const teamProjectStore = yield* TeamProjectStore
          const workspaceStore = yield* ProjectWorkspaceStore
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          return ProWorkAndSurfaceService.of(
            makeProWorkAndSurfaceServiceImpl({
              interactionService,
              teamProjectStore,
              workspaceStore,
              eventStore,
              hub,
              convexClient
            })
          )
        })
      ).pipe(
        Layer.provide(
          ConvexAdminClient.layer({
            convexUrl: env.convexUrl,
            deployKey: env.deployKey
          })
        )
      )
    })
  )
}
