import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { findConnectorCatalogEntry } from "@openagentsinc/shared/project-connectors.ts"
import {
  getProviderCapabilities,
  type ProviderCapabilities,
  type ProviderHarness
} from "@openagentsinc/shared/provider-adapter.ts"
import type {
  EffortLevel,
  LibraryItemKind,
  PatchProjectThreadRequest,
  PatchPullRequestRequest,
  ProjectActivityEntry,
  ProjectConnector,
  ProjectLibraryComment,
  ProjectLibraryItem,
  ProjectPullRequest,
  ProjectRecord,
  ProjectRoutine,
  ProjectThreadSummary,
  ProjectUsageSummary,
  ProjectWorkspaceBundle,
  PullRequestStatus,
  RoutineOverlapPolicy,
  ThreadExecutionTarget,
  ThreadTriageState,
  ToggleConnectorRequest,
  UpsertLibraryItemRequest,
  UpsertPullRequestRequest,
  UpsertRoutineRequest
} from "@openagentsinc/shared/teams-projects.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import {
  type ConvexProjectDoc,
  mapConvexProjectDoc,
  TeamProjectStore,
  type TeamProjectStoreApi
} from "./TeamProjectStore.ts"
import {
  ConvexTenantDekStore,
  EncryptionKeyService,
  makeEncryptionKeyService
} from "./crypto/EncryptionKeyService.ts"
import {
  decryptProjectThreadDocStrings,
  encryptConversationStrings,
  mapHydratedProjectThreadDoc,
  type SessionEventStoreOptions
} from "./sessionEventCrypto.ts"

export class ProjectWorkspaceStoreError {
  readonly _tag = "ProjectWorkspaceStoreError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface SpawnThreadStoreInput {
  readonly externalId?: string | undefined
  readonly title: string
  readonly branchName?: string | undefined
  readonly executionTarget?: ThreadExecutionTarget | undefined
  readonly desktopHostId?: string | undefined
  readonly triageState?: ThreadTriageState | undefined
  readonly triageSummary?: string | undefined
  readonly blockedQuestion?: string | undefined
  readonly progressDone?: number | undefined
  readonly progressTotal?: number | undefined
  readonly threadModel?: string | undefined
  readonly threadEffort?: EffortLevel | undefined
  readonly providerAccountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly runtimeLabel?: string | undefined
  readonly harness?: ProviderHarness | undefined
  readonly providerCapabilities?: ProviderCapabilities | undefined
}

export interface ProjectWorkspaceStoreApi {
  readonly mode: "convex" | "memory"
  readonly getWorkspace: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<ProjectWorkspaceBundle | null, ProjectWorkspaceStoreError>
  readonly ensureCoordinator: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<string, ProjectWorkspaceStoreError>
  readonly spawnThread: (
    accountId: string,
    projectId: string,
    input: SpawnThreadStoreInput
  ) => Effect.Effect<ProjectThreadSummary, ProjectWorkspaceStoreError>
  readonly updateThreadState: (
    accountId: string,
    projectId: string,
    conversationId: string,
    patch: PatchProjectThreadRequest
  ) => Effect.Effect<ProjectThreadSummary | null, ProjectWorkspaceStoreError>
  readonly upsertPullRequest: (
    accountId: string,
    projectId: string,
    req: UpsertPullRequestRequest
  ) => Effect.Effect<ProjectPullRequest, ProjectWorkspaceStoreError>
  readonly updatePullRequest: (
    accountId: string,
    projectId: string,
    prId: string,
    patch: PatchPullRequestRequest
  ) => Effect.Effect<ProjectPullRequest | null, ProjectWorkspaceStoreError>
  readonly upsertLibraryItem: (
    accountId: string,
    projectId: string,
    req: UpsertLibraryItemRequest
  ) => Effect.Effect<ProjectLibraryItem, ProjectWorkspaceStoreError>
  readonly addLibraryComment: (
    accountId: string,
    projectId: string,
    itemId: string,
    authorLabel: string,
    text: string
  ) => Effect.Effect<ProjectLibraryItem | null, ProjectWorkspaceStoreError>
  readonly removeLibraryItem: (
    accountId: string,
    projectId: string,
    itemId: string
  ) => Effect.Effect<boolean, ProjectWorkspaceStoreError>
  readonly upsertRoutine: (
    accountId: string,
    projectId: string,
    req: UpsertRoutineRequest
  ) => Effect.Effect<ProjectRoutine, ProjectWorkspaceStoreError>
  readonly toggleRoutine: (
    accountId: string,
    projectId: string,
    routineId: string,
    enabled: boolean
  ) => Effect.Effect<ProjectRoutine | null, ProjectWorkspaceStoreError>
  readonly removeRoutine: (
    accountId: string,
    projectId: string,
    routineId: string
  ) => Effect.Effect<boolean, ProjectWorkspaceStoreError>
  readonly recordRoutineRun: (
    accountId: string,
    projectId: string,
    routineId: string,
    opts: {
      readonly status: string
      readonly spawnedConversationId?: string | undefined
      readonly nextRunMs?: number | undefined
    }
  ) => Effect.Effect<ProjectRoutine | null, ProjectWorkspaceStoreError>
  readonly toggleConnector: (
    accountId: string,
    projectId: string,
    connectorSlug: string,
    req: ToggleConnectorRequest
  ) => Effect.Effect<ProjectConnector, ProjectWorkspaceStoreError>
  readonly updateMemory: (
    accountId: string,
    projectId: string,
    memoryDoc: string
  ) => Effect.Effect<ProjectRecord, ProjectWorkspaceStoreError>
  readonly storeLibraryBlob?: (
    accountId: string,
    projectId: string,
    input: { readonly bytes: Uint8Array; readonly mimeType: string }
  ) => Effect.Effect<{ readonly storageId: string; readonly byteLength: number }, ProjectWorkspaceStoreError>
  readonly getLibraryBlobUrl?: (
    accountId: string,
    projectId: string,
    storageId: string
  ) => Effect.Effect<string | null, ProjectWorkspaceStoreError>
  readonly getMemoryLibraryBlob?: (
    storageId: string
  ) => { readonly bytes: Uint8Array; readonly mimeType: string } | null
  readonly findPullRequestsByRepo?: (query: {
    readonly repoSlug: string
    readonly prNumber?: number | undefined
    readonly branchName?: string | undefined
  }) => Effect.Effect<
    ReadonlyArray<{ readonly pr: ProjectPullRequest; readonly ownerAccountId: string }>,
    ProjectWorkspaceStoreError
  >
}

export const slugifyBranch = (raw: string, fallback = "task"): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44)
  return cleaned.length > 0 ? cleaned : fallback
}

/**
 * Applies a natural-language memory edit instruction to `MEMORY.md`
 * (supports "forget/remove ..." deletions and "remember/add/note ..." additions).
 */
export const applyMemoryInstruction = (existingDoc: string, instruction: string): string => {
  const trimmed = instruction.trim()
  if (trimmed.length === 0) return existingDoc
  const base = existingDoc.trim()
  const lines = base.length > 0 ? base.split("\n") : ["# Project Memory"]

  const removeMatch = trimmed.match(/^(?:forget|remove|delete|drop)\s+(?:that\s+)?(.+)$/i)
  if (removeMatch) {
    const needle = removeMatch[1]!.trim().toLowerCase()
    const keywords = needle
      .replace(/[^a-z0-9\s/-]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
    const filtered = lines.filter((line) => {
      const lower = line.toLowerCase()
      if (lower.startsWith("#")) return true
      if (lower.includes(needle)) return false
      if (keywords.length >= 2) {
        const hits = keywords.filter((kw) => lower.includes(kw)).length
        if (hits >= Math.ceil(keywords.length * 0.6)) return false
      }
      return true
    })
    return filtered.join("\n").trim()
  }

  const cleanedFact = trimmed
    .replace(
      /^(?:remember(?:\s+that)?|note(?:\s+that)?|add\s+to\s+memory(?:\s+that)?|save\s+to\s+memory(?:\s+that)?|always\s+remember(?:\s+that)?|update\s+memory(?:\s+to)?)\s*[:,-]?\s*/i,
      ""
    )
    .trim()
  const bullet = `- ${cleanedFact.length > 0 ? cleanedFact : trimmed}`
  if (lines.some((l) => l.trim().toLowerCase() === bullet.toLowerCase())) {
    return lines.join("\n")
  }
  return [...lines, bullet].join("\n").slice(0, 32000)
}

const mapConvexError = (err: ConvexAdminError): ProjectWorkspaceStoreError => {
  const msg = err.message
  if (msg.includes("AccessDenied") || msg.includes("Not authorized")) {
    return new ProjectWorkspaceStoreError(msg, 403)
  }
  if (msg.includes("NotFound")) {
    return new ProjectWorkspaceStoreError(msg, 404)
  }
  if (msg.includes("InvalidWorkspaceActionError")) {
    return new ProjectWorkspaceStoreError(msg, 400)
  }
  return new ProjectWorkspaceStoreError(msg, err.status)
}

interface ConvexConversationDoc {
  readonly accountId?: string | undefined
  readonly externalId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly encryptionTier?: string | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly threadRole?: "standalone" | "project_coordinator" | "project_thread" | undefined
  readonly lastEventSeq?: number | undefined
  readonly title: string
  readonly branchName?: string | undefined
  readonly executionTarget?: ThreadExecutionTarget | undefined
  readonly desktopHostId?: string | undefined
  readonly triageState?: ThreadTriageState | undefined
  readonly triageSummary?: string | undefined
  readonly blockedQuestion?: string | undefined
  readonly progressDone?: number | undefined
  readonly progressTotal?: number | undefined
  readonly threadModel?: string | undefined
  readonly threadEffort?: EffortLevel | undefined
  readonly providerAccountId?: string | undefined
  readonly harness?: ProviderHarness | undefined
  readonly providerCapabilities?: ProviderCapabilities | undefined
  readonly unread?: boolean | undefined
  readonly snoozedUntilMs?: number | undefined
  readonly settledAtMs?: number | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

interface ConvexPullRequestDoc {
  readonly prId: string
  readonly projectId: string
  readonly conversationId: string
  readonly repoSlug: string
  readonly prNumber: number
  readonly title: string
  readonly url: string
  readonly branchName: string
  readonly status: PullRequestStatus
  readonly additions: number
  readonly deletions: number
  readonly ciPassed: number
  readonly ciInProgress: number
  readonly ciFailed: number
  readonly autoFixCi: boolean
  readonly autoMerge: boolean
  readonly createdMs: number
  readonly updatedMs: number
}

interface ConvexLibraryItemDoc {
  readonly itemId: string
  readonly projectId: string
  readonly kind: LibraryItemKind
  readonly folder: string
  readonly title: string
  readonly mimeType: string
  readonly content: string
  readonly summary: string
  readonly sourceConversationId?: string | undefined
  readonly storageId?: string | undefined
  readonly byteLength?: number | undefined
  readonly fileName?: string | undefined
  readonly pinned: boolean
  readonly comments: ReadonlyArray<ProjectLibraryComment>
  readonly createdByAccountId: string
  readonly createdMs: number
  readonly updatedMs: number
}

interface ConvexRoutineDoc {
  readonly routineId: string
  readonly projectId: string
  readonly name: string
  readonly scheduleLabel: string
  readonly cronExpression: string
  readonly timezone: string
  readonly prompt: string
  readonly enabled: boolean
  readonly lastRunMs?: number | undefined
  readonly nextRunMs?: number | undefined
  readonly lastStatus: string
  readonly lastSpawnedConversationId?: string | undefined
  readonly misfireWindowMs?: number | undefined
  readonly overlapPolicy?: RoutineOverlapPolicy | undefined
  readonly maxRetries?: number | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

interface ConvexConnectorDoc {
  readonly connectorId: string
  readonly projectId: string
  readonly connectorSlug: string
  readonly name: string
  readonly category: string
  readonly description: string
  readonly enabled: boolean
  readonly configJson: string
  readonly connectedMs: number
  readonly updatedMs: number
}

interface ConvexActivityDoc {
  readonly projectId: string
  readonly teamId?: string | undefined
  readonly actorAccountId: string
  readonly action: ProjectActivityEntry["action"]
  readonly summary: string
  readonly createdMs: number
}

interface ConvexWorkspacePayload {
  readonly project: ConvexProjectDoc
  readonly coordinatorConversationId: string
  readonly threads: ReadonlyArray<ConvexConversationDoc>
  readonly pullRequests: ReadonlyArray<ConvexPullRequestDoc>
  readonly libraryItems: ReadonlyArray<ConvexLibraryItemDoc>
  readonly routines: ReadonlyArray<ConvexRoutineDoc>
  readonly connectors: ReadonlyArray<ConvexConnectorDoc>
  readonly activity: ReadonlyArray<ConvexActivityDoc>
  readonly totalTurns: number
}

const mapPrDoc = (doc: ConvexPullRequestDoc): ProjectPullRequest => ({
  id: doc.prId,
  projectId: doc.projectId,
  conversationId: doc.conversationId,
  repoSlug: doc.repoSlug,
  prNumber: doc.prNumber,
  title: doc.title,
  url: doc.url,
  branchName: doc.branchName,
  status: doc.status,
  additions: doc.additions,
  deletions: doc.deletions,
  ciPassed: doc.ciPassed,
  ciInProgress: doc.ciInProgress,
  ciFailed: doc.ciFailed,
  autoFixCi: doc.autoFixCi,
  autoMerge: doc.autoMerge,
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

const mapLibraryDoc = (doc: ConvexLibraryItemDoc): ProjectLibraryItem => ({
  id: doc.itemId,
  projectId: doc.projectId,
  kind: doc.kind,
  folder: doc.folder,
  title: doc.title,
  mimeType: doc.mimeType,
  content: doc.content,
  summary: doc.summary,
  sourceConversationId: doc.sourceConversationId ?? null,
  ...(doc.storageId !== undefined ? { storageId: doc.storageId } : {}),
  ...(doc.byteLength !== undefined ? { byteLength: doc.byteLength } : {}),
  ...(doc.fileName !== undefined ? { fileName: doc.fileName } : {}),
  pinned: doc.pinned,
  comments: doc.comments.map((c) => ({ ...c })),
  createdByAccountId: doc.createdByAccountId,
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

const mapRoutineDoc = (doc: ConvexRoutineDoc): ProjectRoutine => ({
  id: doc.routineId,
  projectId: doc.projectId,
  name: doc.name,
  scheduleLabel: doc.scheduleLabel,
  cronExpression: doc.cronExpression,
  timezone: doc.timezone,
  prompt: doc.prompt,
  enabled: doc.enabled,
  lastRunAtMs: doc.lastRunMs ?? null,
  nextRunAtMs: doc.nextRunMs ?? null,
  lastStatus: doc.lastStatus,
  lastSpawnedConversationId: doc.lastSpawnedConversationId ?? null,
  ...(doc.misfireWindowMs !== undefined ? { misfireWindowMs: doc.misfireWindowMs } : {}),
  ...(doc.overlapPolicy !== undefined ? { overlapPolicy: doc.overlapPolicy } : {}),
  ...(doc.maxRetries !== undefined ? { maxRetries: doc.maxRetries } : {}),
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

const mapConnectorDoc = (doc: ConvexConnectorDoc): ProjectConnector => ({
  id: doc.connectorId,
  projectId: doc.projectId,
  connectorSlug: doc.connectorSlug,
  name: doc.name,
  category: doc.category,
  description: doc.description,
  enabled: doc.enabled,
  configJson: doc.configJson,
  connectedAtMs: doc.connectedMs,
  updatedAtMs: doc.updatedMs
})

const mapThreadDoc = (
  doc: ConvexConversationDoc,
  project: ProjectRecord,
  prsByConversation: ReadonlyMap<string, ReadonlyArray<ProjectPullRequest>>,
  artifactsByConversation: ReadonlyMap<string, number>
): ProjectThreadSummary => ({
  conversationId: doc.externalId,
  projectId: doc.projectId ?? project.id,
  teamId: doc.teamId ?? project.teamId,
  title: doc.title || "Untitled thread",
  branchName: doc.branchName ?? (project.repos.length > 0 || project.githubRepo.trim().length > 0 ? `oa/${slugifyBranch(doc.title || doc.externalId)}` : ""),
  executionTarget: doc.executionTarget ?? "cloud",
  desktopHostId: doc.desktopHostId ?? null,
  triageState: doc.triageState ?? "idle",
  triageSummary: doc.triageSummary ?? "",
  blockedQuestion: doc.blockedQuestion ?? null,
  progressDone: doc.progressDone ?? 0,
  progressTotal: doc.progressTotal ?? 0,
  model: doc.threadModel ?? project.threadModel ?? project.defaultModel ?? "",
  effort: doc.threadEffort ?? project.threadEffort ?? "medium",
  providerAccountId: doc.providerAccountId ?? project.threadProviderAccountId ?? null,
  ...(doc.harness !== undefined
    ? { harness: doc.harness }
    : project.threadHarness !== undefined && project.threadHarness !== "auto"
      ? { harness: project.threadHarness }
      : {}),
  ...(doc.providerCapabilities !== undefined
    ? { providerCapabilities: doc.providerCapabilities }
    : doc.harness !== undefined
      ? { providerCapabilities: getProviderCapabilities(doc.harness) }
      : {}),
  artifactCount: artifactsByConversation.get(doc.externalId) ?? 0,
  unread: doc.unread ?? false,
  ...(doc.snoozedUntilMs !== undefined ? { snoozedUntilMs: doc.snoozedUntilMs } : {}),
  ...(doc.settledAtMs !== undefined ? { settledAtMs: doc.settledAtMs } : {}),
  prs: [...(prsByConversation.get(doc.externalId) ?? [])],
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

export const computeProjectUsage = (params: {
  readonly threads: ReadonlyArray<ProjectThreadSummary>
  readonly pullRequests: ReadonlyArray<ProjectPullRequest>
  readonly libraryItems: ReadonlyArray<ProjectLibraryItem>
  readonly routines: ReadonlyArray<ProjectRoutine>
  readonly connectors: ReadonlyArray<ProjectConnector>
  readonly totalTurns: number
}): ProjectUsageSummary => ({
  totalThreads: params.threads.length,
  workingThreads: params.threads.filter((t) => t.triageState === "working").length,
  waitingThreads: params.threads.filter((t) => t.triageState === "waiting_on_user").length,
  reviewThreads: params.threads.filter((t) => t.triageState === "ready_for_review").length,
  resolvedThreads: params.threads.filter((t) => t.triageState === "resolved").length,
  openPrs: params.pullRequests.filter(
    (p) => p.status === "draft" || p.status === "open" || p.status === "approved"
  ).length,
  mergedPrs: params.pullRequests.filter((p) => p.status === "merged").length,
  artifactCount: params.libraryItems.filter((i) => i.kind === "artifact").length,
  activeRoutines: params.routines.filter((r) => r.enabled).length,
  connectedServices: params.connectors.filter((c) => c.enabled).length,
  totalTurns: params.totalTurns
})

export const mapConvexWorkspacePayload = (
  payload: ConvexWorkspacePayload
): ProjectWorkspaceBundle => {
  const project = mapConvexProjectDoc(payload.project)
  const pullRequests = payload.pullRequests.map(mapPrDoc)
  const libraryItems = payload.libraryItems.map(mapLibraryDoc)
  const routines = payload.routines.map(mapRoutineDoc)
  const connectors = payload.connectors.map(mapConnectorDoc)
  const prsByConv = new Map<string, Array<ProjectPullRequest>>()
  for (const pr of pullRequests) {
    const list = prsByConv.get(pr.conversationId) ?? []
    list.push(pr)
    prsByConv.set(pr.conversationId, list)
  }
  const artifactsByConv = new Map<string, number>()
  for (const item of libraryItems) {
    if (item.sourceConversationId) {
      artifactsByConv.set(
        item.sourceConversationId,
        (artifactsByConv.get(item.sourceConversationId) ?? 0) + 1
      )
    }
  }
  const threads = payload.threads
    .filter(
      (doc) =>
        doc.externalId !== payload.coordinatorConversationId &&
        doc.threadRole !== "project_coordinator" &&
        ((doc.lastEventSeq !== undefined
          ? doc.lastEventSeq > 0
          : doc.title.trim().length > 0) ||
          (doc.threadRole === "project_thread" && doc.title.trim().length > 0))
    )
    .map((doc) => mapThreadDoc(doc, project, prsByConv, artifactsByConv))
  const activity: Array<ProjectActivityEntry> = payload.activity.map((a) => ({
    projectId: a.projectId,
    teamId: a.teamId ?? null,
    actorAccountId: a.actorAccountId,
    action: a.action,
    summary: a.summary,
    createdAtMs: a.createdMs
  }))

  return {
    project,
    coordinatorConversationId: payload.coordinatorConversationId,
    threads,
    pullRequests,
    libraryItems,
    routines,
    connectors,
    activity,
    usage: computeProjectUsage({
      threads,
      pullRequests,
      libraryItems,
      routines,
      connectors,
      totalTurns: payload.totalTurns
    })
  }
}

export class ProjectWorkspaceStore extends Context.Service<
  ProjectWorkspaceStore,
  ProjectWorkspaceStoreApi
>()("openagents/ProjectWorkspaceStore") {
  static readonly makeMemory = (
    teamProjectStore: TeamProjectStoreApi
  ): ProjectWorkspaceStoreApi => {
    const coordinators = new Map<string, string>()
    const threads = new Map<string, ProjectThreadSummary>()
    const pullRequests = new Map<string, ProjectPullRequest>()
    const prOwners = new Map<string, string>()
    const libraryItems = new Map<string, ProjectLibraryItem>()
    const libraryBlobs = new Map<string, { readonly bytes: Uint8Array; readonly mimeType: string }>()
    const routines = new Map<string, ProjectRoutine>()
    const connectors = new Map<string, ProjectConnector>()
    const activityLog: Array<ProjectActivityEntry> = []

    const loadProject = (accountId: string, projectId: string) =>
      teamProjectStore.getProject(accountId, projectId).pipe(
        Effect.mapError((e) => new ProjectWorkspaceStoreError(e.message, e.status))
      )

    const requireProject = (accountId: string, projectId: string) =>
      loadProject(accountId, projectId).pipe(
        Effect.flatMap((p) =>
          p === null
            ? Effect.fail(new ProjectWorkspaceStoreError("Project not found.", 404))
            : Effect.succeed(p)
        )
      )

    const pushActivity = (
      project: ProjectRecord,
      actorAccountId: string,
      action: ProjectActivityEntry["action"],
      summary: string
    ) => {
      activityLog.unshift({
        projectId: project.id,
        teamId: project.teamId,
        actorAccountId,
        action,
        summary,
        createdAtMs: Date.now()
      })
    }

    const syncThreadFromPr = (conversationId: string, status: PullRequestStatus, now: number) => {
      const thr = threads.get(conversationId)
      if (!thr) return
      if (status === "open" || status === "approved") {
        if (thr.triageState !== "waiting_on_user") {
          threads.set(conversationId, {
            ...thr,
            triageState: "ready_for_review",
            triageSummary:
              status === "approved" ? "PR approved and ready to merge" : "PR ready for review",
            unread: true,
            updatedAtMs: now
          })
        }
      } else if (status === "merged") {
        const openSiblings = Array.from(pullRequests.values()).some(
          (p) =>
            p.conversationId === conversationId &&
            (p.status === "draft" || p.status === "open" || p.status === "approved")
        )
        if (!openSiblings) {
          threads.set(conversationId, {
            ...thr,
            triageState: "resolved",
            triageSummary: "Pull request merged",
            unread: false,
            updatedAtMs: now
          })
        }
      }
    }

    const buildThreadList = (projectId: string): Array<ProjectThreadSummary> => {
      const prList = Array.from(pullRequests.values()).filter((p) => p.projectId === projectId)
      const itemList = Array.from(libraryItems.values()).filter((i) => i.projectId === projectId)
      return Array.from(threads.values())
        .filter((t) => t.projectId === projectId)
        .map((t) => ({
          ...t,
          prs: prList.filter((p) => p.conversationId === t.conversationId),
          artifactCount: itemList.filter((i) => i.sourceConversationId === t.conversationId).length
        }))
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    }

    return ProjectWorkspaceStore.of({
      mode: "memory",

      getWorkspace: (accountId, projectId) =>
        Effect.gen(function*() {
          const project = yield* loadProject(accountId, projectId)
          if (!project) return null
          const coordId =
            coordinators.get(project.id) ??
            project.coordinatorConversationId ??
            `coord_${project.id}`
          const projectThreads = buildThreadList(project.id)
          const projectPrs = Array.from(pullRequests.values())
            .filter((p) => p.projectId === project.id)
            .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          const projectLibrary = Array.from(libraryItems.values())
            .filter((i) => i.projectId === project.id)
            .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAtMs - a.updatedAtMs)
          const projectRoutines = Array.from(routines.values())
            .filter((r) => r.projectId === project.id)
            .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          const projectConnectors = Array.from(connectors.values())
            .filter((c) => c.projectId === project.id)
            .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          const projectActivity = activityLog
            .filter((a) => a.projectId === project.id)
            .slice(0, 60)
          return {
            project,
            coordinatorConversationId: coordId,
            threads: projectThreads,
            pullRequests: projectPrs,
            libraryItems: projectLibrary,
            routines: projectRoutines,
            connectors: projectConnectors,
            activity: projectActivity,
            usage: computeProjectUsage({
              threads: projectThreads,
              pullRequests: projectPrs,
              libraryItems: projectLibrary,
              routines: projectRoutines,
              connectors: projectConnectors,
              totalTurns: projectThreads.length
            })
          }
        }),

      ensureCoordinator: (accountId, projectId) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const coordId =
            coordinators.get(project.id) ??
            project.coordinatorConversationId ??
            randomUUID()
          coordinators.set(project.id, coordId)
          if (project.coordinatorConversationId !== coordId) {
            yield* teamProjectStore
              .patchProject(accountId, project.id, { coordinatorConversationId: coordId })
              .pipe(Effect.ignore)
          }
          return coordId
        }),

      spawnThread: (accountId, projectId, input) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const title = input.title.trim()
          if (title.length === 0) {
            return yield* Effect.fail(
              new ProjectWorkspaceStoreError("Thread title is required.", 400)
            )
          }
          const now = Date.now()
          const id =
            input.externalId && input.externalId.trim().length > 0
              ? input.externalId.trim()
              : randomUUID()
          const branchName = input.branchName !== undefined ? input.branchName.trim() : (project.repos.length > 0 || project.githubRepo.trim().length > 0 ? `oa/${slugifyBranch(title)}` : "")
          const resolvedProviderAccountId =
            input.providerAccountId?.trim() || project.threadProviderAccountId || null
          const resolvedHarness: ProviderHarness | undefined =
            input.harness ??
            (project.threadHarness !== undefined && project.threadHarness !== "auto"
              ? project.threadHarness
              : undefined)
          const resolvedCapabilities =
            input.providerCapabilities ??
            (resolvedHarness !== undefined ? getProviderCapabilities(resolvedHarness) : undefined)
          const created: ProjectThreadSummary = {
            conversationId: id,
            projectId: project.id,
            teamId: project.teamId,
            title,
            branchName,
            executionTarget:
              input.executionTarget ??
              (project.defaultExecutionTarget === "desktop" ? "desktop" : "cloud"),
            desktopHostId: input.desktopHostId ?? null,
            triageState: input.triageState ?? "working",
            triageSummary: input.triageSummary ?? "Starting thread",
            blockedQuestion: input.blockedQuestion ?? null,
            progressDone: input.progressDone ?? 0,
            progressTotal: input.progressTotal ?? 0,
            model: input.threadModel ?? project.threadModel ?? project.defaultModel ?? "",
            effort: input.threadEffort ?? project.threadEffort ?? "medium",
            providerAccountId: resolvedProviderAccountId,
            ...(input.runtimeId !== undefined ? { runtimeId: input.runtimeId } : {}),
            ...(input.runtimeKind !== undefined ? { runtimeKind: input.runtimeKind } : {}),
            ...(input.runtimeLabel !== undefined ? { runtimeLabel: input.runtimeLabel } : {}),
            ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
            ...(resolvedCapabilities !== undefined
              ? { providerCapabilities: resolvedCapabilities }
              : {}),
            artifactCount: 0,
            unread: false,
            prs: [],
            createdAtMs: now,
            updatedAtMs: now
          }
          threads.set(id, created)
          pushActivity(project, accountId, "thread_spawned", `Spawned thread "${title}" on ${branchName}`)
          return created
        }),

      updateThreadState: (accountId, projectId, conversationId, patch) =>
        Effect.gen(function*() {
          yield* requireProject(accountId, projectId)
          const existing = threads.get(conversationId)
          if (!existing || existing.projectId !== projectId) return null
          const nextHarness = patch.harness ?? existing.harness
          const nextCapabilities =
            patch.providerCapabilities ??
            (patch.harness !== undefined
              ? getProviderCapabilities(patch.harness)
              : existing.providerCapabilities)
          const updated: ProjectThreadSummary = {
            ...existing,
            title: patch.title !== undefined && patch.title.trim().length > 0 ? patch.title.trim() : existing.title,
            branchName:
              patch.branchName !== undefined && patch.branchName.trim().length > 0
                ? patch.branchName.trim()
                : existing.branchName,
            executionTarget: patch.executionTarget ?? existing.executionTarget,
            desktopHostId:
              patch.desktopHostId !== undefined ? patch.desktopHostId : existing.desktopHostId,
            triageState: patch.triageState ?? existing.triageState,
            triageSummary: patch.triageSummary ?? existing.triageSummary,
            blockedQuestion:
              patch.blockedQuestion !== undefined ? patch.blockedQuestion : existing.blockedQuestion,
            progressDone: patch.progressDone ?? existing.progressDone,
            progressTotal: patch.progressTotal ?? existing.progressTotal,
            model:
              patch.threadModel !== undefined && patch.threadModel.trim().length > 0
                ? patch.threadModel.trim()
                : existing.model,
            effort: patch.threadEffort ?? existing.effort,
            providerAccountId:
              patch.providerAccountId !== undefined
                ? patch.providerAccountId
                : (existing.providerAccountId ?? null),
            ...(patch.runtimeId !== undefined
              ? { runtimeId: patch.runtimeId }
              : existing.runtimeId !== undefined
                ? { runtimeId: existing.runtimeId }
                : {}),
            ...(patch.runtimeKind !== undefined
              ? { runtimeKind: patch.runtimeKind }
              : existing.runtimeKind !== undefined
                ? { runtimeKind: existing.runtimeKind }
                : {}),
            ...(patch.runtimeLabel !== undefined
              ? { runtimeLabel: patch.runtimeLabel }
              : existing.runtimeLabel !== undefined
                ? { runtimeLabel: existing.runtimeLabel }
                : {}),
            ...(nextHarness !== undefined ? { harness: nextHarness } : {}),
            ...(nextCapabilities !== undefined ? { providerCapabilities: nextCapabilities } : {}),
            unread: patch.unread ?? existing.unread,
            ...(patch.snoozedUntilMs !== undefined
              ? { snoozedUntilMs: patch.snoozedUntilMs }
              : existing.snoozedUntilMs !== undefined
                ? { snoozedUntilMs: existing.snoozedUntilMs }
                : {}),
            ...(patch.settledAtMs !== undefined
              ? { settledAtMs: patch.settledAtMs }
              : existing.settledAtMs !== undefined
                ? { settledAtMs: existing.settledAtMs }
                : {}),
            updatedAtMs: Date.now()
          }
          threads.set(conversationId, updated)
          return updated
        }),

      upsertPullRequest: (accountId, projectId, req) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const now = Date.now()
          const prNum = Math.max(0, Math.floor(req.prNumber ?? 0))
          const explicitPrId = req.id?.trim() ?? ""
          const normRepoSlug = req.repoSlug.trim().toLowerCase()
          const existing =
            (explicitPrId.length > 0 ? pullRequests.get(explicitPrId) : undefined) ??
            Array.from(pullRequests.values()).find(
              (p) =>
                p.projectId === project.id &&
                p.repoSlug.trim().toLowerCase() === normRepoSlug &&
                p.prNumber === prNum
            )
          const prId = existing?.id ?? (explicitPrId.length > 0 ? explicitPrId : randomUUID())
          const status: PullRequestStatus = req.status ?? existing?.status ?? "open"
          const next: ProjectPullRequest = {
            id: prId,
            projectId: project.id,
            conversationId: req.conversationId,
            repoSlug: req.repoSlug.trim(),
            prNumber: prNum,
            title: req.title.trim(),
            url:
              req.url?.trim() ||
              existing?.url ||
              `https://github.com/${req.repoSlug.trim()}/pull/${prNum}`,
            branchName: req.branchName ?? existing?.branchName ?? "",
            status,
            additions: req.additions ?? existing?.additions ?? 0,
            deletions: req.deletions ?? existing?.deletions ?? 0,
            ciPassed: req.ciPassed ?? existing?.ciPassed ?? 0,
            ciInProgress: req.ciInProgress ?? existing?.ciInProgress ?? 0,
            ciFailed: req.ciFailed ?? existing?.ciFailed ?? 0,
            autoFixCi: req.autoFixCi ?? existing?.autoFixCi ?? true,
            autoMerge: req.autoMerge ?? existing?.autoMerge ?? false,
            createdAtMs: existing?.createdAtMs ?? now,
            updatedAtMs: now
          }
          pullRequests.set(prId, next)
          prOwners.set(prId, project.createdByAccountId || accountId)
          syncThreadFromPr(next.conversationId, status, now)
          if (!existing) {
            pushActivity(
              project,
              accountId,
              status === "merged" ? "pr_merged" : "pr_opened",
              `${status === "merged" ? "Merged" : "Opened"} PR #${next.prNumber} (${next.repoSlug}): ${next.title}`
            )
          }
          return next
        }),

      updatePullRequest: (accountId, projectId, prId, patch) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const existing = pullRequests.get(prId)
          if (!existing || existing.projectId !== project.id) return null
          const now = Date.now()
          const next: ProjectPullRequest = {
            ...existing,
            status: patch.status ?? existing.status,
            title: patch.title !== undefined && patch.title.trim().length > 0 ? patch.title.trim() : existing.title,
            additions: patch.additions ?? existing.additions,
            deletions: patch.deletions ?? existing.deletions,
            ciPassed: patch.ciPassed ?? existing.ciPassed,
            ciInProgress: patch.ciInProgress ?? existing.ciInProgress,
            ciFailed: patch.ciFailed ?? existing.ciFailed,
            autoFixCi: patch.autoFixCi ?? existing.autoFixCi,
            autoMerge: patch.autoMerge ?? existing.autoMerge,
            updatedAtMs: now
          }
          pullRequests.set(prId, next)
          if (patch.status !== undefined) {
            syncThreadFromPr(next.conversationId, patch.status, now)
            if (patch.status === "merged" && existing.status !== "merged") {
              pushActivity(
                project,
                accountId,
                "pr_merged",
                `Merged PR #${next.prNumber} (${next.repoSlug}): ${next.title}`
              )
            }
          }
          return next
        }),

      upsertLibraryItem: (accountId, projectId, req) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const title = req.title.trim()
          if (title.length === 0) {
            return yield* Effect.fail(
              new ProjectWorkspaceStoreError("Library item title is required.", 400)
            )
          }
          const now = Date.now()
          const id =
            req.id && req.id.trim().length > 0
              ? req.id.trim()
              : randomUUID()
          const existing = libraryItems.get(id)
          const next: ProjectLibraryItem = {
            id,
            projectId: project.id,
            kind: req.kind,
            folder:
              req.folder?.trim() ||
              existing?.folder ||
              (req.kind === "artifact" ? "Artifacts" : "Uploads"),
            title,
            mimeType: req.mimeType?.trim() || existing?.mimeType || "text/markdown",
            content: req.content.slice(0, 120000),
            summary:
              req.summary ??
              req.content.replace(/\s+/g, " ").trim().slice(0, 160),
            sourceConversationId:
              req.sourceConversationId !== undefined
                ? req.sourceConversationId
                : (existing?.sourceConversationId ?? null),
            ...(req.storageId !== undefined && req.storageId !== null
              ? { storageId: req.storageId }
              : existing?.storageId !== undefined
                ? { storageId: existing.storageId }
                : {}),
            ...(req.byteLength !== undefined && req.byteLength !== null
              ? { byteLength: req.byteLength }
              : existing?.byteLength !== undefined
                ? { byteLength: existing.byteLength }
                : {}),
            ...(req.fileName !== undefined && req.fileName !== null
              ? { fileName: req.fileName }
              : existing?.fileName !== undefined
                ? { fileName: existing.fileName }
                : {}),
            pinned: req.pinned ?? existing?.pinned ?? false,
            comments: existing ? [...existing.comments] : [],
            createdByAccountId: existing?.createdByAccountId ?? accountId,
            createdAtMs: existing?.createdAtMs ?? now,
            updatedAtMs: now
          }
          libraryItems.set(id, next)
          if (!existing) {
            pushActivity(project, accountId, "artifact_created", `Added ${next.kind} "${next.title}" to Library`)
          }
          return next
        }),

      addLibraryComment: (accountId, projectId, itemId, authorLabel, text) =>
        Effect.gen(function*() {
          yield* requireProject(accountId, projectId)
          const existing = libraryItems.get(itemId)
          if (!existing || existing.projectId !== projectId) return null
          const trimmed = text.trim()
          if (trimmed.length === 0) {
            return yield* Effect.fail(new ProjectWorkspaceStoreError("Comment cannot be empty.", 400))
          }
          const now = Date.now()
          const comment: ProjectLibraryComment = {
            id: randomUUID(),
            authorLabel: authorLabel.trim() || "Member",
            text: trimmed.slice(0, 4000),
            createdAtMs: now
          }
          const next: ProjectLibraryItem = {
            ...existing,
            comments: [...existing.comments, comment],
            updatedAtMs: now
          }
          libraryItems.set(itemId, next)
          return next
        }),

      removeLibraryItem: (accountId, projectId, itemId) =>
        Effect.gen(function*() {
          yield* requireProject(accountId, projectId)
          const existing = libraryItems.get(itemId)
          if (!existing || existing.projectId !== projectId) return false
          return libraryItems.delete(itemId)
        }),

      upsertRoutine: (accountId, projectId, req) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const name = req.name.trim()
          const prompt = req.prompt.trim()
          if (name.length === 0 || prompt.length === 0) {
            return yield* Effect.fail(
              new ProjectWorkspaceStoreError("Routine requires a name and prompt.", 400)
            )
          }
          const now = Date.now()
          const id =
            req.id && req.id.trim().length > 0
              ? req.id.trim()
              : randomUUID()
          const existing = routines.get(id)
          const next: ProjectRoutine = {
            id,
            projectId: project.id,
            name,
            scheduleLabel: req.scheduleLabel?.trim() || existing?.scheduleLabel || "Daily at 9:00 AM",
            cronExpression: req.cronExpression?.trim() || existing?.cronExpression || "0 9 * * *",
            timezone: req.timezone?.trim() || existing?.timezone || "UTC",
            prompt,
            enabled: req.enabled ?? existing?.enabled ?? true,
            lastRunAtMs: existing?.lastRunAtMs ?? null,
            nextRunAtMs: existing?.nextRunAtMs ?? now + 24 * 60 * 60 * 1000,
            lastStatus: existing?.lastStatus ?? "scheduled",
            lastSpawnedConversationId: existing?.lastSpawnedConversationId ?? null,
            ...(req.misfireWindowMs !== undefined
              ? { misfireWindowMs: req.misfireWindowMs }
              : existing?.misfireWindowMs !== undefined
                ? { misfireWindowMs: existing.misfireWindowMs }
                : {}),
            ...(req.overlapPolicy !== undefined
              ? { overlapPolicy: req.overlapPolicy }
              : existing?.overlapPolicy !== undefined
                ? { overlapPolicy: existing.overlapPolicy }
                : {}),
            ...(req.maxRetries !== undefined
              ? { maxRetries: req.maxRetries }
              : existing?.maxRetries !== undefined
                ? { maxRetries: existing.maxRetries }
                : {}),
            createdAtMs: existing?.createdAtMs ?? now,
            updatedAtMs: now
          }
          routines.set(id, next)
          if (!existing) {
            pushActivity(project, accountId, "routine_created", `Created routine "${next.name}"`)
          }
          return next
        }),

      toggleRoutine: (accountId, projectId, routineId, enabled) =>
        Effect.gen(function*() {
          yield* requireProject(accountId, projectId)
          const existing = routines.get(routineId)
          if (!existing || existing.projectId !== projectId) return null
          const next: ProjectRoutine = { ...existing, enabled, updatedAtMs: Date.now() }
          routines.set(routineId, next)
          return next
        }),

      removeRoutine: (accountId, projectId, routineId) =>
        Effect.gen(function*() {
          yield* requireProject(accountId, projectId)
          const existing = routines.get(routineId)
          if (!existing || existing.projectId !== projectId) return false
          return routines.delete(routineId)
        }),

      recordRoutineRun: (accountId, projectId, routineId, opts) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const existing = routines.get(routineId)
          if (!existing || existing.projectId !== projectId) return null
          const now = Date.now()
          const next: ProjectRoutine = {
            ...existing,
            lastRunAtMs: now,
            nextRunAtMs: opts.nextRunMs ?? now + 24 * 60 * 60 * 1000,
            lastStatus: opts.status,
            lastSpawnedConversationId:
              opts.spawnedConversationId ?? existing.lastSpawnedConversationId,
            updatedAtMs: now
          }
          routines.set(routineId, next)
          pushActivity(project, accountId, "routine_triggered", `Ran routine "${next.name}"`)
          return next
        }),

      toggleConnector: (accountId, projectId, connectorSlug, req) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const slug = connectorSlug.trim().toLowerCase()
          const catalog = findConnectorCatalogEntry(slug)
          const now = Date.now()
          const key = `${project.id}\0${slug}`
          const existing = connectors.get(key)
          const next: ProjectConnector = {
            id: existing?.id ?? randomUUID(),
            projectId: project.id,
            connectorSlug: slug,
            name: req.name ?? existing?.name ?? catalog?.name ?? slug,
            category: req.category ?? existing?.category ?? catalog?.category ?? "Developer Tools",
            description: req.description ?? existing?.description ?? catalog?.description ?? "",
            enabled: req.enabled,
            configJson: req.configJson ?? existing?.configJson ?? "{}",
            connectedAtMs: existing?.connectedAtMs ?? now,
            updatedAtMs: now
          }
          connectors.set(key, next)
          pushActivity(
            project,
            accountId,
            "connector_updated",
            `${req.enabled ? "Enabled" : "Disabled"} connector ${next.name}`
          )
          return next
        }),

      updateMemory: (accountId, projectId, memoryDoc) =>
        Effect.gen(function*() {
          const project = yield* requireProject(accountId, projectId)
          const updated = yield* teamProjectStore
            .patchProject(accountId, project.id, { memoryDoc: memoryDoc.slice(0, 32000) })
            .pipe(Effect.mapError((e) => new ProjectWorkspaceStoreError(e.message, e.status)))
          pushActivity(project, accountId, "memory_updated", "Updated MEMORY.md")
          return updated
        }),

      storeLibraryBlob: (accountId, projectId, input) =>
        Effect.gen(function*() {
          yield* requireProject(accountId, projectId)
          const storageId = randomUUID()
          libraryBlobs.set(storageId, {
            bytes: new Uint8Array(input.bytes),
            mimeType: input.mimeType
          })
          return { storageId, byteLength: input.bytes.byteLength }
        }),

      getLibraryBlobUrl: (_accountId, _projectId, _storageId) => Effect.succeed(null),

      getMemoryLibraryBlob: (storageId) => libraryBlobs.get(storageId) ?? null,

      findPullRequestsByRepo: (query) =>
        Effect.sync(() => {
          const cleanRepo = query.repoSlug.trim().toLowerCase()
          if (cleanRepo.length === 0) return []
          const out: Array<{ readonly pr: ProjectPullRequest; readonly ownerAccountId: string }> = []
          for (const pr of pullRequests.values()) {
            if (pr.repoSlug.trim().toLowerCase() !== cleanRepo) continue
            if (query.prNumber !== undefined) {
              if (pr.prNumber !== Math.floor(query.prNumber)) continue
            } else if (query.branchName !== undefined && query.branchName.trim().length > 0) {
              if (pr.branchName.trim() !== query.branchName.trim()) continue
            } else {
              continue
            }
            out.push({ pr, ownerAccountId: prOwners.get(pr.id) ?? "acct_local_dev" })
          }
          return out
        })
    })
  }

  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: SessionEventStoreOptions
  ): ProjectWorkspaceStoreApi => {
    const mapCryptoErr = (e: { readonly message: string; readonly status: number }) =>
      new ProjectWorkspaceStoreError(e.message, e.status)
    const resolveProjectTeamId = (accountId: string, projectId: string) =>
      options?.encryptionService
        ? client
            .query<ConvexProjectDoc | null>("projects:getInternal", { accountId, projectId })
            .pipe(
              Effect.map((p) => p?.teamId),
              Effect.catch(() => Effect.succeed(undefined as string | undefined))
            )
        : Effect.succeed(undefined as string | undefined)

    return ProjectWorkspaceStore.of({
      mode: "convex",
      getWorkspace: (accountId, projectId) =>
        Effect.gen(function*() {
          const doc = yield* client
            .query<ConvexWorkspacePayload | null>("projectWorkspace:getWorkspaceInternal", { accountId, projectId })
            .pipe(Effect.mapError(mapConvexError))
          if (!doc) return null
          if (!options?.encryptionService || doc.threads.length === 0) return mapConvexWorkspacePayload(doc)
          const decThreads: Array<ConvexConversationDoc> = []
          for (const th of doc.threads) {
            decThreads.push(
              yield* decryptProjectThreadDocStrings(options, accountId, doc.project.teamId, th).pipe(Effect.mapError(mapCryptoErr))
            )
          }
          return mapConvexWorkspacePayload({ ...doc, threads: decThreads })
        }),
      ensureCoordinator: (accountId, projectId) =>
        client
          .mutation<string>("projectWorkspace:ensureCoordinatorInternal", { accountId, projectId })
          .pipe(Effect.mapError(mapConvexError)),
      spawnThread: (accountId, projectId, input) =>
        Effect.gen(function*() {
          const externalId = input.externalId?.trim() || randomUUID()
          const teamId = yield* resolveProjectTeamId(accountId, projectId)
          const enc = yield* encryptConversationStrings(options, { accountId, teamId }, externalId, {
            title: input.title,
            triageSummary: input.triageSummary,
            blockedQuestion: input.blockedQuestion
          }).pipe(Effect.mapError(mapCryptoErr))
          const doc = yield* client
            .mutation<ConvexConversationDoc>("projectWorkspace:spawnThreadInternal", {
              accountId,
              projectId,
              externalId,
              title: enc.title ?? input.title,
              ...(input.branchName !== undefined ? { branchName: input.branchName } : {}),
              ...(input.executionTarget !== undefined ? { executionTarget: input.executionTarget } : {}),
              ...(input.desktopHostId !== undefined ? { desktopHostId: input.desktopHostId } : {}),
              ...(input.triageState !== undefined ? { triageState: input.triageState } : {}),
              ...(typeof enc.triageSummary === "string" ? { triageSummary: enc.triageSummary } : {}),
              ...(typeof enc.blockedQuestion === "string" ? { blockedQuestion: enc.blockedQuestion } : {}),
              ...(input.progressDone !== undefined ? { progressDone: input.progressDone } : {}),
              ...(input.progressTotal !== undefined ? { progressTotal: input.progressTotal } : {}),
              ...(input.threadModel !== undefined ? { threadModel: input.threadModel } : {}),
              ...(input.threadEffort !== undefined ? { threadEffort: input.threadEffort } : {}),
              ...(input.providerAccountId !== undefined ? { providerAccountId: input.providerAccountId } : {}),
              ...(input.harness !== undefined ? { harness: input.harness } : {}),
              ...(input.providerCapabilities !== undefined ? { providerCapabilities: input.providerCapabilities } : {})
            })
            .pipe(Effect.mapError(mapConvexError))
          const hydrated = yield* decryptProjectThreadDocStrings(options, accountId, teamId, doc).pipe(Effect.mapError(mapCryptoErr))
          return mapHydratedProjectThreadDoc(hydrated, projectId, "working", "cloud", "medium")
        }),
      updateThreadState: (accountId, projectId, conversationId, patch) =>
        Effect.gen(function*() {
          const teamId = yield* resolveProjectTeamId(accountId, projectId)
          const enc = yield* encryptConversationStrings(options, { accountId, teamId }, conversationId, {
            title: patch.title,
            triageSummary: patch.triageSummary,
            blockedQuestion: patch.blockedQuestion
          }).pipe(Effect.mapError(mapCryptoErr))
          const doc = yield* client
            .mutation<ConvexConversationDoc | null>("projectWorkspace:updateThreadStateInternal", {
              accountId,
              projectId,
              conversationId,
              ...(enc.title !== undefined ? { title: enc.title } : {}),
              ...(patch.branchName !== undefined ? { branchName: patch.branchName } : {}),
              ...(patch.executionTarget !== undefined ? { executionTarget: patch.executionTarget } : {}),
              ...(patch.desktopHostId !== undefined ? { desktopHostId: patch.desktopHostId } : {}),
              ...(patch.triageState !== undefined ? { triageState: patch.triageState } : {}),
              ...(enc.triageSummary !== undefined ? { triageSummary: enc.triageSummary } : {}),
              ...(enc.blockedQuestion !== undefined ? { blockedQuestion: enc.blockedQuestion } : {}),
              ...(patch.progressDone !== undefined ? { progressDone: patch.progressDone } : {}),
              ...(patch.progressTotal !== undefined ? { progressTotal: patch.progressTotal } : {}),
              ...(patch.threadModel !== undefined ? { threadModel: patch.threadModel } : {}),
              ...(patch.threadEffort !== undefined ? { threadEffort: patch.threadEffort } : {}),
              ...(patch.providerAccountId !== undefined ? { providerAccountId: patch.providerAccountId } : {}),
              ...(patch.harness !== undefined ? { harness: patch.harness } : {}),
              ...(patch.providerCapabilities !== undefined ? { providerCapabilities: patch.providerCapabilities } : {}),
              ...(patch.unread !== undefined ? { unread: patch.unread } : {}),
              ...(patch.snoozedUntilMs !== undefined ? { snoozedUntilMs: patch.snoozedUntilMs } : {}),
              ...(patch.settledAtMs !== undefined ? { settledAtMs: patch.settledAtMs } : {})
            })
            .pipe(Effect.mapError(mapConvexError))
          if (doc === null) return null
          const hydrated = yield* decryptProjectThreadDocStrings(options, accountId, teamId, doc).pipe(Effect.mapError(mapCryptoErr))
          return mapHydratedProjectThreadDoc(hydrated, projectId, "idle", "cloud", "medium")
        }),

      upsertPullRequest: (accountId, projectId, req) =>
        client
          .mutation<ConvexPullRequestDoc>("projectWorkspace:upsertPullRequestInternal", {
            accountId,
            projectId,
            ...(req.id !== undefined ? { prId: req.id } : {}),
            conversationId: req.conversationId,
            repoSlug: req.repoSlug,
            prNumber: Math.max(0, Math.floor(req.prNumber ?? 0)),
            title: req.title,
            ...(req.url !== undefined ? { url: req.url } : {}),
            ...(req.branchName !== undefined ? { branchName: req.branchName } : {}),
            ...(req.status !== undefined ? { status: req.status } : {}),
            ...(req.additions !== undefined ? { additions: req.additions } : {}),
            ...(req.deletions !== undefined ? { deletions: req.deletions } : {}),
            ...(req.ciPassed !== undefined ? { ciPassed: req.ciPassed } : {}),
            ...(req.ciInProgress !== undefined ? { ciInProgress: req.ciInProgress } : {}),
            ...(req.ciFailed !== undefined ? { ciFailed: req.ciFailed } : {}),
            ...(req.autoFixCi !== undefined ? { autoFixCi: req.autoFixCi } : {}),
            ...(req.autoMerge !== undefined ? { autoMerge: req.autoMerge } : {})
          })
          .pipe(Effect.map(mapPrDoc), Effect.mapError(mapConvexError)),

      updatePullRequest: (accountId, projectId, prId, patch) =>
        client
          .mutation<ConvexPullRequestDoc | null>("projectWorkspace:updatePullRequestInternal", {
            accountId,
            projectId,
            prId,
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.additions !== undefined ? { additions: patch.additions } : {}),
            ...(patch.deletions !== undefined ? { deletions: patch.deletions } : {}),
            ...(patch.ciPassed !== undefined ? { ciPassed: patch.ciPassed } : {}),
            ...(patch.ciInProgress !== undefined ? { ciInProgress: patch.ciInProgress } : {}),
            ...(patch.ciFailed !== undefined ? { ciFailed: patch.ciFailed } : {}),
            ...(patch.autoFixCi !== undefined ? { autoFixCi: patch.autoFixCi } : {}),
            ...(patch.autoMerge !== undefined ? { autoMerge: patch.autoMerge } : {})
          })
          .pipe(
            Effect.map((doc) => (doc ? mapPrDoc(doc) : null)),
            Effect.mapError(mapConvexError)
          ),

      upsertLibraryItem: (accountId, projectId, req) =>
        client
          .mutation<ConvexLibraryItemDoc>("projectWorkspace:upsertLibraryItemInternal", {
            accountId,
            projectId,
            ...(req.id !== undefined ? { itemId: req.id } : {}),
            kind: req.kind,
            ...(req.folder !== undefined ? { folder: req.folder } : {}),
            title: req.title,
            ...(req.mimeType !== undefined ? { mimeType: req.mimeType } : {}),
            content: req.content,
            ...(req.summary !== undefined ? { summary: req.summary } : {}),
            ...(req.sourceConversationId !== undefined && req.sourceConversationId !== null
              ? { sourceConversationId: req.sourceConversationId }
              : {}),
            ...(req.storageId !== undefined && req.storageId !== null
              ? { storageId: req.storageId }
              : {}),
            ...(req.byteLength !== undefined && req.byteLength !== null
              ? { byteLength: req.byteLength }
              : {}),
            ...(req.fileName !== undefined && req.fileName !== null
              ? { fileName: req.fileName }
              : {}),
            ...(req.pinned !== undefined ? { pinned: req.pinned } : {})
          })
          .pipe(Effect.map(mapLibraryDoc), Effect.mapError(mapConvexError)),

      addLibraryComment: (accountId, projectId, itemId, authorLabel, text) =>
        client
          .mutation<ConvexLibraryItemDoc | null>("projectWorkspace:addLibraryCommentInternal", {
            accountId,
            projectId,
            itemId,
            authorLabel,
            text
          })
          .pipe(
            Effect.map((doc) => (doc ? mapLibraryDoc(doc) : null)),
            Effect.mapError(mapConvexError)
          ),

      removeLibraryItem: (accountId, projectId, itemId) =>
        client
          .mutation<boolean>("projectWorkspace:removeLibraryItemInternal", {
            accountId,
            projectId,
            itemId
          })
          .pipe(Effect.mapError(mapConvexError)),

      upsertRoutine: (accountId, projectId, req) =>
        client
          .mutation<ConvexRoutineDoc>("projectWorkspace:upsertRoutineInternal", {
            accountId,
            projectId,
            ...(req.id !== undefined ? { routineId: req.id } : {}),
            name: req.name,
            ...(req.scheduleLabel !== undefined ? { scheduleLabel: req.scheduleLabel } : {}),
            ...(req.cronExpression !== undefined ? { cronExpression: req.cronExpression } : {}),
            ...(req.timezone !== undefined ? { timezone: req.timezone } : {}),
            prompt: req.prompt,
            ...(req.enabled !== undefined ? { enabled: req.enabled } : {}),
            ...(req.misfireWindowMs !== undefined ? { misfireWindowMs: req.misfireWindowMs } : {}),
            ...(req.overlapPolicy !== undefined ? { overlapPolicy: req.overlapPolicy } : {}),
            ...(req.maxRetries !== undefined ? { maxRetries: req.maxRetries } : {})
          })
          .pipe(Effect.map(mapRoutineDoc), Effect.mapError(mapConvexError)),

      toggleRoutine: (accountId, projectId, routineId, enabled) =>
        client
          .mutation<ConvexRoutineDoc | null>("projectWorkspace:toggleRoutineInternal", {
            accountId,
            projectId,
            routineId,
            enabled
          })
          .pipe(
            Effect.map((doc) => (doc ? mapRoutineDoc(doc) : null)),
            Effect.mapError(mapConvexError)
          ),

      removeRoutine: (accountId, projectId, routineId) =>
        client
          .mutation<boolean>("projectWorkspace:removeRoutineInternal", {
            accountId,
            projectId,
            routineId
          })
          .pipe(Effect.mapError(mapConvexError)),

      recordRoutineRun: (accountId, projectId, routineId, opts) =>
        client
          .mutation<ConvexRoutineDoc | null>("projectWorkspace:recordRoutineRunInternal", {
            accountId,
            projectId,
            routineId,
            status: opts.status,
            ...(opts.spawnedConversationId !== undefined
              ? { spawnedConversationId: opts.spawnedConversationId }
              : {}),
            ...(opts.nextRunMs !== undefined ? { nextRunMs: opts.nextRunMs } : {})
          })
          .pipe(
            Effect.map((doc) => (doc ? mapRoutineDoc(doc) : null)),
            Effect.mapError(mapConvexError)
          ),

      toggleConnector: (accountId, projectId, connectorSlug, req) => {
        const catalog = findConnectorCatalogEntry(connectorSlug)
        return client
          .mutation<ConvexConnectorDoc>("projectWorkspace:toggleConnectorInternal", {
            accountId,
            projectId,
            connectorSlug,
            enabled: req.enabled,
            ...(req.name !== undefined
              ? { name: req.name }
              : catalog?.name !== undefined
                ? { name: catalog.name }
                : {}),
            ...(req.category !== undefined
              ? { category: req.category }
              : catalog?.category !== undefined
                ? { category: catalog.category }
                : {}),
            ...(req.description !== undefined
              ? { description: req.description }
              : catalog?.description !== undefined
                ? { description: catalog.description }
                : {}),
            ...(req.configJson !== undefined ? { configJson: req.configJson } : {})
          })
          .pipe(Effect.map(mapConnectorDoc), Effect.mapError(mapConvexError))
      },

      updateMemory: (accountId, projectId, memoryDoc) =>
        client
          .mutation<ConvexProjectDoc>("projectWorkspace:updateMemoryInternal", {
            accountId,
            projectId,
            memoryDoc
          })
          .pipe(Effect.map(mapConvexProjectDoc), Effect.mapError(mapConvexError)),

      storeLibraryBlob: (accountId, projectId, input) =>
        Effect.gen(function*() {
          const uploadUrl = yield* client
            .mutation<string>("projectWorkspace:generateLibraryUploadUrlInternal", {
              accountId,
              projectId
            })
            .pipe(Effect.mapError(mapConvexError))
          const uploaded = yield* Effect.tryPromise({
            try: async () => {
              const res = await fetch(uploadUrl, {
                method: "POST",
                headers: { "content-type": input.mimeType || "application/octet-stream" },
                body: Buffer.from(input.bytes)
              })
              if (!res.ok) {
                throw new ProjectWorkspaceStoreError(
                  `Library blob upload failed (HTTP ${res.status})`,
                  res.status >= 400 && res.status < 600 ? res.status : 502
                )
              }
              const json = (await res.json()) as Record<string, unknown>
              const storageId = typeof json["storageId"] === "string" ? json["storageId"].trim() : ""
              if (storageId.length === 0) {
                throw new ProjectWorkspaceStoreError("Convex storage did not return storageId", 502)
              }
              return storageId
            },
            catch: (err) =>
              err instanceof ProjectWorkspaceStoreError
                ? err
                : new ProjectWorkspaceStoreError(`Library blob upload failed: ${String(err)}`, 502)
          })
          return { storageId: uploaded, byteLength: input.bytes.byteLength }
        }),

      getLibraryBlobUrl: (accountId, projectId, storageId) =>
        client
          .query<string | null>("projectWorkspace:getLibraryBlobUrlInternal", {
            accountId,
            projectId,
            storageId
          })
          .pipe(Effect.mapError(mapConvexError)),

      findPullRequestsByRepo: (query) =>
        client
          .query<
            ReadonlyArray<{
              readonly pr: ConvexPullRequestDoc
              readonly ownerAccountId: string
            }>
          >("projectWorkspace:findPullRequestsByRepoInternal", {
            repoSlug: query.repoSlug,
            ...(query.prNumber !== undefined ? { prNumber: query.prNumber } : {}),
            ...(query.branchName !== undefined ? { branchName: query.branchName } : {})
          })
          .pipe(
            Effect.map((rows) =>
              rows.map((r) => ({
                pr: mapPrDoc(r.pr),
                ownerAccountId: r.ownerAccountId
              }))
            ),
            Effect.mapError(mapConvexError)
          )
    })
  }

  static readonly layerMemory: Layer.Layer<ProjectWorkspaceStore, never, TeamProjectStore> =
    Layer.effect(
      ProjectWorkspaceStore,
      Effect.map(TeamProjectStore, (tps) => ProjectWorkspaceStore.makeMemory(tps))
    )

  static readonly layerConvex = (
    config: ConvexAdminClientConfig,
    options?: SessionEventStoreOptions
  ): Layer.Layer<ProjectWorkspaceStore> =>
    Layer.effect(
      ProjectWorkspaceStore,
      Effect.gen(function*() {
        const encryptionOpt = yield* Effect.serviceOption(EncryptionKeyService)
        const sharedEncryption = encryptionOpt._tag === "Some" ? encryptionOpt.value : undefined
        const client = ConvexAdminClient.make(config)
        const encryptionService =
          options?.encryptionService ??
          sharedEncryption ??
          makeEncryptionKeyService({ store: new ConvexTenantDekStore(client) })
        return ProjectWorkspaceStore.makeConvex(client, { ...options, encryptionService })
      })
    )

  static readonly layerFromEnv: Layer.Layer<ProjectWorkspaceStore, never, TeamProjectStore> =
    Layer.unwrap(
      Effect.sync(() => {
        const convex = resolveConvexAdminEnv()
        if (convex !== null) {
          return ProjectWorkspaceStore.layerConvex(convex)
        }
        return ProjectWorkspaceStore.layerMemory
      })
    )
}
