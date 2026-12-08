// Firm reason: 1 (Effect v4 control-plane service for Wave 2 Scoped Memory, /remember intake, /v1/memory_stores parity, and ACL-before-rank hybrid RAG + EvidenceGraph).
import { randomBytes } from "node:crypto"
import { Data, Context, Effect, Layer } from "effect"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  memorySha256Hex,
  type MemoryFactRecord,
  type MemoryScope,
  type MemoryScopeTarget
} from "@openagentsinc/shared/memory-ledger.ts"
import {
  assertCleanContextText,
  computeDeterministicTextEmbedding,
  estimateContextTokens,
  parseRememberSlashCommand,
  selectContextWithEvidenceGraph,
  type ContextAuthorityTier,
  type ContextChunkRecord,
  type ContextScope,
  type ContextSelectRequest,
  type ContextSelectResponse,
  type CreateMemoryStoreRequest,
  type IngestProjectContextRequest,
  type IngestProjectContextResponse,
  type MemoryActorType,
  type MemoryEntryWire,
  type MemoryStoreWire,
  type MemoryVersionOperation,
  type MemoryVersionWire,
  type PatchMemoryEntryRequest,
  type ProResourceOwnerScope,
  type ResourceVisibility,
  type ScopedMemoryListResponse,
  type ScopedMemoryMutationRequest,
  type WriteMemoryEntryRequest
} from "@openagentsinc/shared/pro-context.ts"
import type { CoordinatorMessageResponse } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { MemoryLedgerStore, type MemoryLedgerStoreApi } from "./MemoryLedgerStore.ts"
import {
  encryptContextChunkFields,
  hydrateAuthorizedTeamAndSessionCandidates,
  readThroughConvexContextChunks
} from "./proContextCrypto.ts"
import {
  computeContextEmbeddings,
  executeConnectorMountIngestion,
  resolveEmbeddingEndpointConfig,
  toEntryWire,
  toStoreWire,
  toVersionWire,
  type EmbeddingProviderConfig,
  type StoredMemoryEntryDoc,
  type StoredMemoryStoreDoc,
  type StoredMemoryVersionDoc
} from "./proContextIngestion.ts"
import { hydrateMemoryStoresFromConvex } from "./proConvexReadThrough.ts"
import { ProjectWorkspaceStore, type ProjectWorkspaceStoreApi } from "./ProjectWorkspaceStore.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"
import { TeamDocStore, type TeamDocStoreApi } from "./TeamDocStore.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class ProContextError extends Data.TaggedError("ProContextError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {
  constructor(message: string, status = 500, code = "context_error") {
    super({ message, status, code })
  }
}

const makePrefixedId = (prefix: string): string =>
  `${prefix}_${randomBytes(10).toString("hex")}`

export interface ProContextServiceApi {
  readonly mode: "convex" | "memory"
  readonly listScopedMemory: (
    accountId: string,
    scope: MemoryScope,
    scopeId: string,
    query?: string | undefined
  ) => Effect.Effect<ScopedMemoryListResponse, ProContextError>
  readonly mutateScopedMemory: (
    accountId: string,
    scope: MemoryScope,
    scopeId: string,
    req: ScopedMemoryMutationRequest
  ) => Effect.Effect<Record<string, unknown>, ProContextError>
  readonly selectProjectContext: (
    accountId: string,
    projectId: string,
    req: ContextSelectRequest
  ) => Effect.Effect<ContextSelectResponse, ProContextError>
  readonly ingestProjectContext: (
    accountId: string,
    projectId: string,
    req: IngestProjectContextRequest
  ) => Effect.Effect<IngestProjectContextResponse, ProContextError>
  readonly upsertContextChunk: (
    accountId: string,
    input: {
      readonly chunkId?: string | undefined
      readonly scope: ContextScope
      readonly ownerId: string
      readonly projectId?: string | undefined
      readonly teamId?: string | undefined
      readonly visibility?: ResourceVisibility | undefined
      readonly sourceKind: ContextChunkRecord["sourceKind"]
      readonly sourceId: string
      readonly title: string
      readonly pathOrUrl: string
      readonly text: string
      readonly authorityTier?: ContextAuthorityTier | undefined
    }
  ) => Effect.Effect<ContextChunkRecord, ProContextError>
  // `/v1/memory_stores` parity
  readonly createMemoryStore: (
    accountId: string,
    req: CreateMemoryStoreRequest
  ) => Effect.Effect<MemoryStoreWire, ProContextError>
  readonly listMemoryStores: (
    accountId: string,
    opts?: {
      readonly ownerScope?: ProResourceOwnerScope | undefined
      readonly ownerId?: string | undefined
      readonly includeArchived?: boolean | undefined
    }
  ) => Effect.Effect<ReadonlyArray<MemoryStoreWire>, ProContextError>
  readonly getMemoryStore: (
    accountId: string,
    memoryStoreId: string
  ) => Effect.Effect<MemoryStoreWire, ProContextError>
  readonly archiveMemoryStore: (
    accountId: string,
    memoryStoreId: string
  ) => Effect.Effect<MemoryStoreWire, ProContextError>
  readonly writeMemoryEntry: (
    accountId: string,
    memoryStoreId: string,
    req: WriteMemoryEntryRequest,
    actorType?: MemoryActorType
  ) => Effect.Effect<{ readonly memory: MemoryEntryWire; readonly version: MemoryVersionWire }, ProContextError>
  readonly listMemoryEntries: (
    accountId: string,
    memoryStoreId: string,
    pathPrefix?: string | undefined
  ) => Effect.Effect<ReadonlyArray<MemoryEntryWire>, ProContextError>
  readonly getMemoryEntry: (
    accountId: string,
    memoryStoreId: string,
    memoryIdOrPath: string
  ) => Effect.Effect<MemoryEntryWire, ProContextError>
  readonly patchMemoryEntry: (
    accountId: string,
    memoryStoreId: string,
    memoryId: string,
    req: PatchMemoryEntryRequest,
    actorType?: MemoryActorType
  ) => Effect.Effect<{ readonly memory: MemoryEntryWire; readonly version: MemoryVersionWire }, ProContextError>
  readonly deleteMemoryEntry: (
    accountId: string,
    memoryStoreId: string,
    memoryId: string,
    expectedContentSha256?: string | undefined,
    actorType?: MemoryActorType
  ) => Effect.Effect<{ readonly id: string; readonly deleted: true; readonly version: MemoryVersionWire }, ProContextError>
  readonly listMemoryVersions: (
    accountId: string,
    memoryStoreId: string,
    memoryId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<MemoryVersionWire>, ProContextError>
  readonly getMemoryVersion: (
    accountId: string,
    memoryStoreId: string,
    versionId: string
  ) => Effect.Effect<MemoryVersionWire, ProContextError>
  readonly redactMemoryVersion: (
    accountId: string,
    memoryStoreId: string,
    versionId: string
  ) => Effect.Effect<MemoryVersionWire, ProContextError>
  readonly tryHandleCoordinatorRememberSlash: (
    accountId: string,
    projectId: string,
    rawText: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<CoordinatorMessageResponse | null, ProContextError>
  readonly tryHandleSessionRememberSlash: (
    accountId: string,
    conversationId: string,
    payload: StartTurnRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot | null, ProContextError>
}

interface MakeProContextDeps {
  readonly memoryLedger: MemoryLedgerStoreApi
  readonly teamProjectStore: TeamProjectStoreApi
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly hub: Context.Service.Shape<typeof SessionHub>
  readonly teamDocStore?: TeamDocStoreApi | null | undefined
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly convexClient?: ConvexAdminClientApi | null | undefined
  readonly embeddingConfig?: EmbeddingProviderConfig | undefined
}

export const makeProContextServiceImpl = (deps: MakeProContextDeps): ProContextServiceApi => {
  const {
    memoryLedger,
    teamProjectStore,
    workspaceStore,
    eventStore,
    hub,
    teamDocStore,
    encryptionService,
    convexClient
  } = deps
  const stores = new Map<string, StoredMemoryStoreDoc>()
  const entriesByStore = new Map<string, Map<string, StoredMemoryEntryDoc>>()
  const versionsByStore = new Map<string, Array<StoredMemoryVersionDoc>>()
  const customChunks = new Map<string, ContextChunkRecord>()

  const resolvePrincipalMemberships = (accountId: string) =>
    Effect.gen(function*() {
      const [personalProjects, teamsRes] = yield* Effect.all([
        teamProjectStore.listProjects(accountId, { includeArchived: false }).pipe(
          Effect.catch(() => Effect.succeed([]))
        ),
        teamProjectStore.listTeams(accountId).pipe(
          Effect.catch(() => Effect.succeed({ teams: [], pendingInvitations: [] }))
        )
      ])
      const teams = teamsRes.teams
      const teamProjectBatches = yield* Effect.all(
        teams.map((t) =>
          teamProjectStore
            .listProjects(accountId, { teamId: t.id, includeArchived: false })
            .pipe(Effect.catch(() => Effect.succeed([])))
        )
      )
      const byProjId = new Map<string, (typeof personalProjects)[number]>()
      for (const p of personalProjects) byProjId.set(p.id, p)
      for (const batch of teamProjectBatches) {
        for (const p of batch) byProjId.set(p.id, p)
      }
      const projects = [...byProjId.values()]
      const authorizedProjectIds = new Set(projects.map((p) => p.id))
      const authorizedTeamIds = new Set(teams.map((t) => t.id))
      for (const proj of projects) {
        if (proj.teamId) authorizedTeamIds.add(proj.teamId)
      }
      return { projects, teams, authorizedProjectIds, authorizedTeamIds }
    })

  const assertScopeAuthorized = (
    accountId: string,
    scope: MemoryScope,
    scopeId: string
  ): Effect.Effect<{ readonly resolvedOwnerKey: string; readonly teamId?: string | undefined; readonly projectId?: string | undefined }, ProContextError> =>
    Effect.gen(function*() {
      const cleanId = scopeId.trim()
      if (cleanId.length === 0) {
        return yield* Effect.fail(new ProContextError("Scope identifier is required.", 400, "invalid_scope"))
      }
      if (scope === "user") {
        const targetUser = cleanId === "me" || cleanId === "self" ? accountId : cleanId
        if (targetUser !== accountId) {
          return yield* Effect.fail(
            new ProContextError("User memory scope is private to the owning account.", 403, "forbidden")
          )
        }
        return { resolvedOwnerKey: accountId }
      }
      if (scope === "session") {
        const conv = yield* eventStore
          .getConversation(accountId, cleanId)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (!conv) {
          return yield* Effect.fail(
            new ProContextError(`Session "${cleanId}" is not accessible.`, 403, "forbidden")
          )
        }
        return { resolvedOwnerKey: cleanId, projectId: conv.projectId ?? undefined, teamId: conv.teamId ?? undefined }
      }
      const { projects, authorizedProjectIds, authorizedTeamIds } =
        yield* resolvePrincipalMemberships(accountId)
      if (scope === "project") {
        if (!authorizedProjectIds.has(cleanId)) {
          return yield* Effect.fail(
            new ProContextError(`Project "${cleanId}" is not accessible.`, 403, "forbidden")
          )
        }
        const proj = projects.find((p) => p.id === cleanId)
        return { resolvedOwnerKey: cleanId, projectId: cleanId, teamId: proj?.teamId ?? undefined }
      }
      if (!authorizedTeamIds.has(cleanId)) {
        return yield* Effect.fail(
          new ProContextError(`Team "${cleanId}" is not accessible.`, 403, "forbidden")
        )
      }
      return { resolvedOwnerKey: cleanId, teamId: cleanId }
    })

  const assertOwnerScopeAuthorized = (
    accountId: string,
    ownerScope: ProResourceOwnerScope,
    ownerId: string
  ): Effect.Effect<{ readonly teamId?: string | undefined; readonly projectId?: string | undefined }, ProContextError> =>
    Effect.gen(function*() {
      if (ownerScope === "account") {
        if (ownerId !== accountId) {
          return yield* Effect.fail(
            new ProContextError("Account memory store belongs to another principal.", 403, "forbidden")
          )
        }
        return {}
      }
      const { projects, authorizedProjectIds, authorizedTeamIds } =
        yield* resolvePrincipalMemberships(accountId)
      if (ownerScope === "project") {
        if (!authorizedProjectIds.has(ownerId)) {
          return yield* Effect.fail(
            new ProContextError(`Project "${ownerId}" is not accessible.`, 403, "forbidden")
          )
        }
        const proj = projects.find((p) => p.id === ownerId)
        return { projectId: ownerId, teamId: proj?.teamId ?? undefined }
      }
      if (!authorizedTeamIds.has(ownerId)) {
        return yield* Effect.fail(
          new ProContextError(`Team "${ownerId}" is not accessible.`, 403, "forbidden")
        )
      }
      return { teamId: ownerId }
    })

  const persistChunkEffect = (
    accountId: string,
    chunk: ContextChunkRecord
  ): Effect.Effect<void, ProContextError> =>
    Effect.gen(function*() {
      const sealed = yield* encryptContextChunkFields(
        encryptionService,
        accountId,
        chunk,
        (err) => new ProContextError(err.message, err.status, err.reason)
      )
      customChunks.set(chunk.chunkId, chunk)
      if (!convexClient) return
      const paddedEmbedding =
        chunk.embedding && chunk.embedding.length === 1536 ? chunk.embedding : undefined
      yield* convexClient
        .mutation("contextStores:upsertContextChunkInternal", {
          chunkId: chunk.chunkId,
          scope: chunk.scope,
          ownerId: chunk.ownerId,
          ...(chunk.projectId ? { projectId: chunk.projectId } : {}),
          ...(chunk.teamId ? { teamId: chunk.teamId } : {}),
          visibility: chunk.visibility,
          sourceKind: chunk.sourceKind,
          sourceId: chunk.sourceId,
          ...(chunk.sourceRevision ? { sourceRevision: chunk.sourceRevision } : {}),
          ...(chunk.mountId ? { mountId: chunk.mountId } : {}),
          title: sealed.title,
          pathOrUrl: chunk.pathOrUrl,
          text: sealed.text,
          sha256: chunk.sha256,
          tokenCount: chunk.tokenCount,
          authorityTier: chunk.authorityTier,
          ...(paddedEmbedding ? { embedding: [...paddedEmbedding] } : {}),
          ...(chunk.edges && chunk.edges.length > 0
            ? { edgesJson: JSON.stringify(chunk.edges) }
            : {}),
          updatedMs: chunk.updatedMs
        })
        .pipe(Effect.catch(() => Effect.void))
    })

  const persistChunkBestEffort = (chunk: ContextChunkRecord): Effect.Effect<void> =>
    persistChunkEffect(chunk.ownerId, chunk).pipe(Effect.catch(() => Effect.void))

  const upsertContextChunk: ProContextServiceApi["upsertContextChunk"] = (accountId, input) =>
    Effect.gen(function*() {
      const secretCheck = assertCleanContextText(`${input.title}\n${input.text}`, input.pathOrUrl)
      if (!secretCheck.ok) {
        return yield* Effect.fail(
          new ProContextError(secretCheck.reason, 400, "secret_detected")
        )
      }
      const resolvedScope =
        input.scope !== "public"
          ? yield* assertScopeAuthorized(accountId, input.scope as MemoryScope, input.ownerId)
          : undefined
      const nowMs = Date.now()
      const sha256 = memorySha256Hex(input.text)
      const visibility: ResourceVisibility =
        input.visibility ??
        (input.scope === "public"
          ? "public"
          : input.scope === "user" || input.scope === "session"
            ? "private"
            : "team")
      const effectiveTeamId = input.teamId ?? resolvedScope?.teamId
      const effectiveProjectId = input.projectId ?? resolvedScope?.projectId
      const chunk: ContextChunkRecord = {
        chunkId: input.chunkId?.trim() || makePrefixedId("chk"),
        scope: input.scope,
        ownerId: input.ownerId,
        ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
        ...(effectiveTeamId ? { teamId: effectiveTeamId } : {}),
        visibility,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        title: input.title.trim() || input.pathOrUrl,
        pathOrUrl: input.pathOrUrl.trim() || "/",
        text: input.text,
        sha256,
        tokenCount: estimateContextTokens(input.text),
        authorityTier: input.authorityTier ?? "document",
        embedding: [...computeDeterministicTextEmbedding(`${input.title} ${input.text}`)],
        updatedMs: nowMs
      }
      yield* persistChunkEffect(accountId, chunk)
      return chunk
    })

  const createMemoryStore: ProContextServiceApi["createMemoryStore"] = (accountId, req) =>
    Effect.gen(function*() {
      const name = req.name.trim()
      if (name.length === 0 || name.length > 160) {
        return yield* Effect.fail(
          new ProContextError("Memory store name must be 1..160 characters.", 400, "invalid_input")
        )
      }
      const ownerScope: ProResourceOwnerScope =
        req.owner_scope ?? (req.project_id ? "project" : req.team_id ? "team" : "account")
      const ownerId =
        (req.owner_id ?? "").trim() ||
        (ownerScope === "project"
          ? (req.project_id ?? "").trim()
          : ownerScope === "team"
            ? (req.team_id ?? "").trim()
            : accountId)
      const authMeta = yield* assertOwnerScopeAuthorized(accountId, ownerScope, ownerId)
      const nowMs = Date.now()
      const memoryStoreId = makePrefixedId("memstore")
      const doc: StoredMemoryStoreDoc = {
        memoryStoreId,
        ownerScope,
        ownerId,
        projectId: req.project_id?.trim() || authMeta.projectId,
        teamId: req.team_id?.trim() || authMeta.teamId,
        name,
        description: (req.description ?? "").trim(),
        status: "active",
        metadata: req.metadata ? { ...req.metadata } : {},
        createdMs: nowMs,
        updatedMs: nowMs
      }
      stores.set(memoryStoreId, doc)
      entriesByStore.set(memoryStoreId, new Map())
      versionsByStore.set(memoryStoreId, [])

      if (convexClient) {
        yield* convexClient
          .mutation("contextStores:upsertMemoryStoreInternal", {
            memoryStoreId,
            ownerScope,
            ownerId,
            ...(doc.teamId ? { teamId: doc.teamId } : {}),
            ...(doc.projectId ? { projectId: doc.projectId } : {}),
            name: doc.name,
            description: doc.description,
            ...(Object.keys(doc.metadata).length > 0 ? { metadata: doc.metadata } : {}),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return toStoreWire(doc)
    })

  const listMemoryStores: ProContextServiceApi["listMemoryStores"] = (accountId, opts) =>
    Effect.gen(function*() {
      const { authorizedProjectIds, authorizedTeamIds } =
        yield* resolvePrincipalMemberships(accountId)
      if (convexClient) {
        const targetScope: ProResourceOwnerScope = opts?.ownerScope ?? "account"
        const targetOwner = opts?.ownerId ?? accountId
        const remote = yield* hydrateMemoryStoresFromConvex(convexClient, targetScope, targetOwner)
        for (const r of remote) {
          if (!stores.has(r.memoryStoreId)) stores.set(r.memoryStoreId, r)
        }
      }
      const includeArchived = Boolean(opts?.includeArchived)
      const out: Array<MemoryStoreWire> = []
      for (const doc of stores.values()) {
        if (!includeArchived && doc.status === "archived") continue
        if (opts?.ownerScope && doc.ownerScope !== opts.ownerScope) continue
        if (opts?.ownerId && doc.ownerId !== opts.ownerId) continue
        const permitted =
          (doc.ownerScope === "account" && doc.ownerId === accountId) ||
          (doc.ownerScope === "project" && authorizedProjectIds.has(doc.ownerId)) ||
          (doc.ownerScope === "team" && authorizedTeamIds.has(doc.ownerId))
        if (permitted) {
          out.push(toStoreWire(doc))
        }
      }
      return out.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    })

  const requireAuthorizedStore = (
    accountId: string,
    memoryStoreId: string
  ): Effect.Effect<StoredMemoryStoreDoc, ProContextError> =>
    Effect.gen(function*() {
      const doc = stores.get(memoryStoreId.trim())
      if (!doc) {
        return yield* Effect.fail(
          new ProContextError(`Memory store "${memoryStoreId}" not found.`, 404, "memory_store_not_found")
        )
      }
      yield* assertOwnerScopeAuthorized(accountId, doc.ownerScope, doc.ownerId)
      return doc
    })

  const getMemoryStore: ProContextServiceApi["getMemoryStore"] = (accountId, memoryStoreId) =>
    requireAuthorizedStore(accountId, memoryStoreId).pipe(Effect.map(toStoreWire))

  const archiveMemoryStore: ProContextServiceApi["archiveMemoryStore"] = (
    accountId,
    memoryStoreId
  ) =>
    Effect.gen(function*() {
      const existing = yield* requireAuthorizedStore(accountId, memoryStoreId)
      const nowMs = Date.now()
      const updated: StoredMemoryStoreDoc = {
        ...existing,
        status: "archived",
        updatedMs: nowMs,
        archivedMs: existing.archivedMs ?? nowMs
      }
      stores.set(existing.memoryStoreId, updated)
      if (convexClient) {
        yield* convexClient
          .mutation("contextStores:archiveMemoryStoreInternal", {
            memoryStoreId: existing.memoryStoreId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return toStoreWire(updated)
    })

  const writeMemoryEntry: ProContextServiceApi["writeMemoryEntry"] = (
    accountId,
    memoryStoreId,
    req,
    actorType = "api_actor"
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      if (store.status === "archived") {
        return yield* Effect.fail(
          new ProContextError("Memory store is archived.", 409, "memory_store_archived")
        )
      }
      const cleanPath = req.path.trim().replace(/^\/+/, "")
      if (cleanPath.length === 0 || cleanPath.length > 240) {
        return yield* Effect.fail(
          new ProContextError("Memory entry path must be 1..240 characters.", 400, "invalid_path")
        )
      }
      const secretCheck = assertCleanContextText(req.content, cleanPath)
      if (!secretCheck.ok) {
        return yield* Effect.fail(
          new ProContextError(secretCheck.reason, 400, "secret_detected")
        )
      }

      let storeEntries = entriesByStore.get(store.memoryStoreId)
      if (!storeEntries) {
        storeEntries = new Map()
        entriesByStore.set(store.memoryStoreId, storeEntries)
      }
      const existingByPath = Array.from(storeEntries.values()).find((e) => e.path === cleanPath)

      if (req.create_only && existingByPath) {
        return yield* Effect.fail(
          new ProContextError(
            `Memory path "${cleanPath}" already exists (${existingByPath.memoryId}).`,
            409,
            "memory_path_conflict"
          )
        )
      }
      if (
        req.expected_content_sha256 !== undefined &&
        (!existingByPath || existingByPath.contentSha256 !== req.expected_content_sha256.trim())
      ) {
        return yield* Effect.fail(
          new ProContextError(
            "Memory entry content SHA-256 precondition failed.",
            409,
            "memory_precondition_failed"
          )
        )
      }

      const nowMs = Date.now()
      const contentSha256 = memorySha256Hex(req.content)
      const sizeBytes = Buffer.byteLength(req.content, "utf8")
      const memoryId = existingByPath?.memoryId ?? makePrefixedId("mem")
      const versionId = makePrefixedId("memver")
      const operation: MemoryVersionOperation = existingByPath ? "modified" : "created"

      const entryDoc: StoredMemoryEntryDoc = {
        memoryId,
        memoryStoreId: store.memoryStoreId,
        path: cleanPath,
        content: req.content,
        contentSha256,
        sizeBytes,
        latestVersionId: versionId,
        createdMs: existingByPath?.createdMs ?? nowMs,
        updatedMs: nowMs
      }
      const versionDoc: StoredMemoryVersionDoc = {
        versionId,
        memoryStoreId: store.memoryStoreId,
        memoryId,
        path: cleanPath,
        operation,
        content: req.content,
        contentSha256,
        sizeBytes,
        redacted: false,
        actorType,
        actorId: accountId,
        createdMs: nowMs
      }

      storeEntries.set(memoryId, entryDoc)
      const verList = versionsByStore.get(store.memoryStoreId) ?? []
      verList.unshift(versionDoc)
      versionsByStore.set(store.memoryStoreId, verList)
      stores.set(store.memoryStoreId, { ...store, updatedMs: nowMs })

      if (convexClient) {
        yield* convexClient
          .mutation("contextStores:writeMemoryStoreEntryInternal", {
            memoryStoreId: store.memoryStoreId,
            memoryId,
            versionId,
            path: cleanPath,
            content: req.content,
            contentSha256,
            sizeBytes,
            ...(req.create_only !== undefined ? { createOnly: req.create_only } : {}),
            ...(req.expected_content_sha256 !== undefined
              ? { expectedContentSha256: req.expected_content_sha256 }
              : {}),
            actorType,
            actorId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      // Mirror into contextChunks for unified hybrid RAG
      const chunkScope: ContextScope =
        store.ownerScope === "account"
          ? "user"
          : store.ownerScope === "project"
            ? "project"
            : "team"
      yield* persistChunkBestEffort({
        chunkId: `chk_mem_${memoryId}`,
        scope: chunkScope,
        ownerId: store.ownerId,
        ...(store.projectId ? { projectId: store.projectId } : {}),
        ...(store.teamId ? { teamId: store.teamId } : {}),
        visibility: chunkScope === "user" ? "private" : "team",
        sourceKind: "memory_store",
        sourceId: memoryId,
        sourceRevision: versionId,
        title: `${store.name}: ${cleanPath}`,
        pathOrUrl: cleanPath,
        text: req.content,
        sha256: contentSha256,
        tokenCount: estimateContextTokens(req.content),
        authorityTier: "memory",
        embedding: [...computeDeterministicTextEmbedding(`${cleanPath} ${req.content}`)],
        updatedMs: nowMs
      })

      return {
        memory: toEntryWire(entryDoc),
        version: toVersionWire(versionDoc)
      }
    })

  const listMemoryEntries: ProContextServiceApi["listMemoryEntries"] = (
    accountId,
    memoryStoreId,
    pathPrefix
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      const storeEntries = entriesByStore.get(store.memoryStoreId)
      if (!storeEntries) return []
      const cleanPrefix = (pathPrefix ?? "").trim().replace(/^\/+/, "")
      return Array.from(storeEntries.values())
        .filter((e) => (cleanPrefix ? e.path.startsWith(cleanPrefix) : true))
        .sort((a, b) => a.path.localeCompare(b.path))
        .map(toEntryWire)
    })

  const getMemoryEntry: ProContextServiceApi["getMemoryEntry"] = (
    accountId,
    memoryStoreId,
    memoryIdOrPath
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      const storeEntries = entriesByStore.get(store.memoryStoreId)
      const clean = memoryIdOrPath.trim()
      const found =
        storeEntries?.get(clean) ??
        Array.from(storeEntries?.values() ?? []).find((e) => e.path === clean.replace(/^\/+/, ""))
      if (!found) {
        return yield* Effect.fail(
          new ProContextError(`Memory entry "${memoryIdOrPath}" not found.`, 404, "not_found")
        )
      }
      return toEntryWire(found)
    })

  const patchMemoryEntry: ProContextServiceApi["patchMemoryEntry"] = (
    accountId,
    memoryStoreId,
    memoryId,
    req,
    actorType = "api_actor"
  ) =>
    Effect.gen(function*() {
      const existing = yield* getMemoryEntry(accountId, memoryStoreId, memoryId)
      return yield* writeMemoryEntry(
        accountId,
        memoryStoreId,
        {
          path: existing.path,
          content: req.content,
          ...(req.expected_content_sha256 !== undefined
            ? { expected_content_sha256: req.expected_content_sha256 }
            : {})
        },
        actorType
      )
    })

  const deleteMemoryEntry: ProContextServiceApi["deleteMemoryEntry"] = (
    accountId,
    memoryStoreId,
    memoryId,
    expectedContentSha256,
    actorType = "api_actor"
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      if (store.status === "archived") {
        return yield* Effect.fail(
          new ProContextError("Memory store is archived.", 409, "memory_store_archived")
        )
      }
      const storeEntries = entriesByStore.get(store.memoryStoreId)
      const existing = storeEntries?.get(memoryId.trim())
      if (!existing || !storeEntries) {
        return yield* Effect.fail(
          new ProContextError(`Memory entry "${memoryId}" not found.`, 404, "not_found")
        )
      }
      if (
        expectedContentSha256 !== undefined &&
        existing.contentSha256 !== expectedContentSha256.trim()
      ) {
        return yield* Effect.fail(
          new ProContextError(
            "Memory entry content SHA-256 precondition failed.",
            409,
            "memory_precondition_failed"
          )
        )
      }
      const nowMs = Date.now()
      const versionId = makePrefixedId("memver")
      storeEntries.delete(existing.memoryId)
      customChunks.delete(`chk_mem_${existing.memoryId}`)

      const versionDoc: StoredMemoryVersionDoc = {
        versionId,
        memoryStoreId: store.memoryStoreId,
        memoryId: existing.memoryId,
        path: existing.path,
        operation: "deleted",
        content: null,
        contentSha256: existing.contentSha256,
        sizeBytes: 0,
        redacted: false,
        actorType,
        actorId: accountId,
        createdMs: nowMs
      }
      const verList = versionsByStore.get(store.memoryStoreId) ?? []
      verList.unshift(versionDoc)
      versionsByStore.set(store.memoryStoreId, verList)

      if (convexClient) {
        yield* convexClient
          .mutation("contextStores:deleteMemoryStoreEntryInternal", {
            memoryStoreId: store.memoryStoreId,
            memoryId: existing.memoryId,
            versionId,
            ...(expectedContentSha256 !== undefined ? { expectedContentSha256 } : {}),
            actorType,
            actorId: accountId,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }

      return {
        id: existing.memoryId,
        deleted: true as const,
        version: toVersionWire(versionDoc)
      }
    })

  const listMemoryVersions: ProContextServiceApi["listMemoryVersions"] = (
    accountId,
    memoryStoreId,
    memoryId
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      const list = versionsByStore.get(store.memoryStoreId) ?? []
      const cleanMemId = (memoryId ?? "").trim()
      return list
        .filter((v) => (cleanMemId ? v.memoryId === cleanMemId : true))
        .map(toVersionWire)
    })

  const getMemoryVersion: ProContextServiceApi["getMemoryVersion"] = (
    accountId,
    memoryStoreId,
    versionId
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      const found = (versionsByStore.get(store.memoryStoreId) ?? []).find(
        (v) => v.versionId === versionId.trim()
      )
      if (!found) {
        return yield* Effect.fail(
          new ProContextError(`Memory version "${versionId}" not found.`, 404, "not_found")
        )
      }
      return toVersionWire(found)
    })

  const redactMemoryVersion: ProContextServiceApi["redactMemoryVersion"] = (
    accountId,
    memoryStoreId,
    versionId
  ) =>
    Effect.gen(function*() {
      const store = yield* requireAuthorizedStore(accountId, memoryStoreId)
      const list = versionsByStore.get(store.memoryStoreId) ?? []
      const idx = list.findIndex((v) => v.versionId === versionId.trim())
      if (idx === -1) {
        return yield* Effect.fail(
          new ProContextError(`Memory version "${versionId}" not found.`, 404, "not_found")
        )
      }
      const target = list[idx]!
      const updated: StoredMemoryVersionDoc = {
        ...target,
        content: null,
        redacted: true
      }
      list[idx] = updated
      if (convexClient) {
        yield* convexClient
          .mutation("contextStores:redactMemoryVersionInternal", {
            versionId: target.versionId,
            redactedByActorId: accountId,
            nowMs: Date.now()
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return toVersionWire(updated)
    })

  const listScopedMemory: ProContextServiceApi["listScopedMemory"] = (
    accountId,
    scope,
    scopeId,
    query
  ) =>
    Effect.gen(function*() {
      const { resolvedOwnerKey } = yield* assertScopeAuthorized(accountId, scope, scopeId)
      const searchRes = yield* memoryLedger
        .searchFacts(accountId, {
          scope,
          ownerKey: resolvedOwnerKey,
          ...(query ? { query } : {}),
          limit: 100
        })
        .pipe(
          Effect.mapError((e) => new ProContextError(e.message, e.status, e.code))
        )
      const verifyRes = yield* memoryLedger
        .verifyChain(accountId, { scope, ownerKey: resolvedOwnerKey })
        .pipe(Effect.orElseSucceed(() => ({ status: "ok" as const, verifiedCount: 0 })))
      const ownerScopeForStores: ProResourceOwnerScope | null =
        scope === "user"
          ? "account"
          : scope === "project"
            ? "project"
            : scope === "team"
              ? "team"
              : null
      const matchingStores = ownerScopeForStores
        ? yield* listMemoryStores(accountId, {
            ownerScope: ownerScopeForStores,
            ownerId: resolvedOwnerKey
          })
        : []

      return {
        scope,
        scopeId: resolvedOwnerKey,
        facts: searchRes.facts.map((f) => f.fact),
        conflicts: [...searchRes.conflicts],
        memoryStores: [...matchingStores],
        chainVerified: verifyRes.status === "ok"
      }
    })

  const syncFactChunk = (
    fact: MemoryFactRecord,
    meta: { readonly projectId?: string | undefined; readonly teamId?: string | undefined }
  ) =>
    persistChunkBestEffort({
      chunkId: `chk_fact_${fact.factId}`,
      scope: fact.scope,
      ownerId: fact.ownerKey,
      ...(meta.projectId ? { projectId: meta.projectId } : {}),
      ...(meta.teamId ? { teamId: meta.teamId } : {}),
      visibility: fact.scope === "user" || fact.scope === "session" ? "private" : "team",
      sourceKind: "memory_fact",
      sourceId: fact.factId,
      sourceRevision: String(fact.version),
      title: fact.key,
      pathOrUrl: fact.key,
      text: fact.text,
      sha256: memorySha256Hex(fact.text),
      tokenCount: estimateContextTokens(fact.text),
      authorityTier: "memory",
      embedding: [...computeDeterministicTextEmbedding(`${fact.key} ${fact.text}`)],
      updatedMs: fact.updatedMs
    })

  const mutateScopedMemory: ProContextServiceApi["mutateScopedMemory"] = (
    accountId,
    scope,
    scopeId,
    req
  ) =>
    Effect.gen(function*() {
      const authMeta = yield* assertScopeAuthorized(accountId, scope, scopeId)
      const key = (req.key ?? "").trim() || (req.text ? parseRememberSlashCommand(`/remember ${req.text}`)?.key ?? "standing/note" : "")
      if (key.length === 0) {
        return yield* Effect.fail(new ProContextError("Memory key is required.", 400, "invalid_key"))
      }

      if (req.op === "remember") {
        const text = (req.text ?? "").trim()
        const receipt = yield* memoryLedger
          .rememberFact(accountId, {
            scope,
            ownerKey: authMeta.resolvedOwnerKey,
            key,
            text,
            ...(req.validFromMs !== undefined ? { validFromMs: req.validFromMs } : {}),
            ...(req.validUntilMs !== undefined ? { validUntilMs: req.validUntilMs } : {}),
            ...(req.sourceRef ? { sourceKind: "cite", sourceRef: req.sourceRef } : {})
          })
          .pipe(Effect.mapError((e) => new ProContextError(e.message, e.status, e.code)))
        yield* syncFactChunk(receipt.fact, authMeta)
        return { ok: true, op: "remember", receipt }
      }

      if (req.op === "revise") {
        const text = (req.text ?? "").trim()
        const reviseReason =
          req.reason === "correction" || req.reason === "resolve" ? req.reason : "update"
        const receipt = yield* memoryLedger
          .reviseFact(accountId, {
            scope,
            ownerKey: authMeta.resolvedOwnerKey,
            key,
            text,
            reason: reviseReason,
            ...(req.validFromMs !== undefined ? { validFromMs: req.validFromMs } : {}),
            ...(req.validUntilMs !== undefined ? { validUntilMs: req.validUntilMs } : {}),
            ...(req.sourceRef ? { sourceKind: "cite", sourceRef: req.sourceRef } : {})
          })
          .pipe(Effect.mapError((e) => new ProContextError(e.message, e.status, e.code)))
        yield* syncFactChunk(receipt.fact, authMeta)
        return { ok: true, op: "revise", receipt }
      }

      const receipt = yield* memoryLedger
        .forgetFact(accountId, {
          scope,
          ownerKey: authMeta.resolvedOwnerKey,
          key,
          ...(req.sourceRef ? { sourceKind: "cite", sourceRef: req.sourceRef } : {})
        })
        .pipe(Effect.mapError((e) => new ProContextError(e.message, e.status, e.code)))
      for (const [cid, chunk] of customChunks.entries()) {
        if (chunk.scope === scope && chunk.ownerId === authMeta.resolvedOwnerKey && chunk.pathOrUrl === key) {
          customChunks.delete(cid)
        }
      }
      return { ok: true, op: "forget", receipt }
    })

  const selectProjectContext: ProContextServiceApi["selectProjectContext"] = (
    accountId,
    projectId,
    req
  ) =>
    Effect.gen(function*() {
      const { projects, authorizedProjectIds, authorizedTeamIds } =
        yield* resolvePrincipalMemberships(accountId)
      if (!authorizedProjectIds.has(projectId)) {
        return yield* Effect.fail(
          new ProContextError(`Project "${projectId}" is not accessible.`, 403, "forbidden")
        )
      }
      const proj = projects.find((p) => p.id === projectId)
      const teamId = proj?.teamId ?? undefined

      // Gather live authorized memory facts + Project Library items + indexed chunks
      const memoryTargets: Array<MemoryScopeTarget> = [
        { scope: "user", ownerKey: accountId },
        { scope: "project", ownerKey: projectId },
        ...(teamId ? [{ scope: "team" as const, ownerKey: teamId }] : [])
      ]
      const [memFactsRes, wsOpt, convs, persistedChunks] = yield* Effect.all([
        memoryLedger
          .searchFacts(accountId, { scopes: memoryTargets, limit: 150 })
          .pipe(Effect.orElseSucceed(() => ({ facts: [], conflicts: [] }))),
        workspaceStore
          .getWorkspace(accountId, projectId)
          .pipe(Effect.orElseSucceed(() => null)),
        eventStore
          .listConversations(accountId, { projectId })
          .pipe(Effect.orElseSucceed(() => [])),
        readThroughConvexContextChunks({
          convexClient,
          encryptionService,
          accountId,
          projectId,
          teamId,
          mapErr: (err) => new ProContextError(err.message, err.status, err.reason)
        })
      ])

      const { allAuthorizedConvs, extraChunks } =
        yield* hydrateAuthorizedTeamAndSessionCandidates({
          accountId,
          projectId,
          teamId,
          projectConvs: convs,
          eventStore,
          teamDocStore
        })

      const candidateMap = new Map<string, ContextChunkRecord>()
      for (const persisted of persistedChunks) {
        customChunks.set(persisted.chunkId, persisted)
        candidateMap.set(persisted.chunkId, persisted)
      }
      for (const custom of customChunks.values()) {
        candidateMap.set(custom.chunkId, custom)
      }
      for (const extra of extraChunks) {
        candidateMap.set(extra.chunkId, extra)
      }

      for (const ranked of memFactsRes.facts) {
        const f = ranked.fact
        if (f.state !== "current") continue
        const chunkId = `chk_fact_${f.factId}`
        candidateMap.set(chunkId, {
          chunkId,
          scope: f.scope,
          ownerId: f.ownerKey,
          ...(f.scope === "project" ? { projectId: f.ownerKey } : {}),
          ...(f.scope === "team" ? { teamId: f.ownerKey } : {}),
          visibility: f.scope === "user" || f.scope === "session" ? "private" : "team",
          sourceKind: "memory_fact",
          sourceId: f.factId,
          sourceRevision: String(f.version),
          title: f.key,
          pathOrUrl: f.key,
          text: f.text,
          sha256: memorySha256Hex(f.text),
          tokenCount: estimateContextTokens(f.text),
          authorityTier: "memory",
          embedding: [...computeDeterministicTextEmbedding(`${f.key} ${f.text}`)],
          updatedMs: f.updatedMs
        })
      }

      if (wsOpt) {
        if (wsOpt.project.memoryDoc && wsOpt.project.memoryDoc.trim().length > 0) {
          candidateMap.set(`chk_proj_mem_${projectId}`, {
            chunkId: `chk_proj_mem_${projectId}`,
            scope: "project",
            ownerId: projectId,
            projectId,
            ...(teamId ? { teamId } : {}),
            visibility: "team",
            sourceKind: "repo_doc",
            sourceId: `MEMORY.md:${projectId}`,
            title: "Project MEMORY.md",
            pathOrUrl: "MEMORY.md",
            text: wsOpt.project.memoryDoc,
            sha256: memorySha256Hex(wsOpt.project.memoryDoc),
            tokenCount: estimateContextTokens(wsOpt.project.memoryDoc),
            authorityTier: "policy",
            embedding: [...computeDeterministicTextEmbedding(`MEMORY.md ${wsOpt.project.memoryDoc}`)],
            updatedMs: proj?.updatedAtMs ?? Date.now()
          })
        }
        for (const item of wsOpt.libraryItems) {
          if (!item.content || item.content.trim().length === 0) continue
          const chunkId = `chk_lib_${item.id}`
          candidateMap.set(chunkId, {
            chunkId,
            scope: "project",
            ownerId: projectId,
            projectId,
            ...(teamId ? { teamId } : {}),
            visibility: "team",
            sourceKind: "library_item",
            sourceId: item.id,
            title: item.title,
            pathOrUrl: `library/${item.title}`,
            text: item.content,
            sha256: memorySha256Hex(item.content),
            tokenCount: estimateContextTokens(item.content),
            authorityTier: item.kind === "artifact" ? "document" : "approved_spec",
            embedding: [...computeDeterministicTextEmbedding(`${item.title} ${item.content}`)],
            updatedMs: item.updatedAtMs
          })
        }
      }

      let effectiveReq = req
      if (
        (!req.queryEmbedding || req.queryEmbedding.length === 0) &&
        req.query.trim().length > 0 &&
        resolveEmbeddingEndpointConfig(deps.embeddingConfig).endpointUrl !== null
      ) {
        const qEmb = yield* computeContextEmbeddings([req.query], deps.embeddingConfig)
        if (qEmb.provider === "live_http" && qEmb.vectors[0] && qEmb.vectors[0].length > 0) {
          effectiveReq = { ...req, queryEmbedding: [...qEmb.vectors[0]] }
        }
      }

      const authorizedSessionIds = new Set(allAuthorizedConvs.map((c) => c.id))
      return selectContextWithEvidenceGraph({
        projectId,
        candidates: Array.from(candidateMap.values()),
        request: effectiveReq,
        acl: {
          accountId,
          authorizedProjectIds,
          authorizedTeamIds,
          authorizedSessionIds
        }
      })
    })

  const ingestProjectContext: ProContextServiceApi["ingestProjectContext"] = (
    accountId,
    projectId,
    req
  ) =>
    Effect.gen(function*() {
      const { projects, authorizedProjectIds } = yield* resolvePrincipalMemberships(accountId)
      if (!authorizedProjectIds.has(projectId)) {
        return yield* Effect.fail(
          new ProContextError(`Project "${projectId}" is not accessible.`, 403, "forbidden")
        )
      }
      const proj = projects.find((p) => p.id === projectId)
      return yield* executeConnectorMountIngestion(
        {
          existingChunks: customChunks,
          persistChunk: persistChunkBestEffort,
          embeddingConfig: deps.embeddingConfig,
          makeError: (msg, status, code) => new ProContextError(msg, status, code)
        },
        {
          projectId,
          ...(proj?.teamId ? { teamId: proj.teamId } : {}),
          req
        }
      )
    })

  const executeRememberCommand = (
    accountId: string,
    parsed: NonNullable<ReturnType<typeof parseRememberSlashCommand>>,
    opts: {
      readonly projectId?: string | undefined
      readonly teamId?: string | undefined
      readonly conversationId: string
    }
  ) =>
    Effect.gen(function*() {
      const targetId =
        parsed.scope === "user"
          ? accountId
          : parsed.scope === "project"
            ? opts.projectId ?? ""
            : parsed.scope === "team"
              ? opts.teamId ?? ""
              : opts.conversationId
      if (targetId.trim().length === 0) {
        return yield* Effect.fail(
          new ProContextError(
            `Cannot save "${parsed.scope}" memory without an active ${parsed.scope} context.`,
            400,
            "missing_scope_context"
          )
        )
      }
      // Upsert cleanly: try rememberFact, and if key already exists, reviseFact (`update`)!
      const res = yield* mutateScopedMemory(accountId, parsed.scope, targetId, {
        op: "remember",
        key: parsed.key,
        text: parsed.text,
        sourceRef: `conversation:${opts.conversationId}`
      }).pipe(
        Effect.catch((err) =>
          err.status === 409
            ? mutateScopedMemory(accountId, parsed.scope, targetId, {
                op: "revise",
                key: parsed.key,
                text: parsed.text,
                reason: "update",
                sourceRef: `conversation:${opts.conversationId}`
              })
            : Effect.fail(err)
        )
      )
      const scopeBadge =
        parsed.scope === "user"
          ? "personal cross-repo memory (`scope: user`)"
          : `${parsed.scope} memory (\`scope: ${parsed.scope}\`)`
      const summary = `**Saved to ${scopeBadge}** (\`${parsed.key}\`)\n> ${parsed.text}\n\nThis standing instruction will auto-hydrate into matching sessions moving forward.`
      return { res, summary }
    })

  const tryHandleCoordinatorRememberSlash: ProContextServiceApi["tryHandleCoordinatorRememberSlash"] =
    (accountId, projectId, rawText) =>
      Effect.gen(function*() {
        const parsed = parseRememberSlashCommand(rawText)
        if (!parsed) return null
        const ws = yield* workspaceStore
          .getWorkspace(accountId, projectId)
          .pipe(
            Effect.mapError(
              (e) => new ProContextError(e.message, e.status, "workspace_error")
            )
          )
        if (!ws) return null
        const coordId = yield* workspaceStore
          .ensureCoordinator(accountId, projectId)
          .pipe(
            Effect.mapError((e) => new ProContextError(e.message, e.status, "workspace_error"))
          )
        const { summary } = yield* executeRememberCommand(accountId, parsed, {
          projectId,
          teamId: ws.project.teamId ?? undefined,
          conversationId: coordId
        })
        const turnId = makeTurnId()
        yield* eventStore
          .ensureConversation(accountId, coordId, {
            projectId,
            ...(ws.project.teamId ? { teamId: ws.project.teamId } : {})
          })
          .pipe(Effect.ignore)
      yield* Effect.forEach(
        [
          { kind: "user_message" as const, text: rawText },
          { kind: "text_delta" as const, text: summary },
          { kind: "completed" as const, text: summary, stopReason: "end_turn" }
        ],
        (event) =>
          eventStore
            .appendEvent(accountId, { conversation: coordId, turn: turnId, event })
            .pipe(Effect.ignore)
      )

        return {
          action: "replied_coordinator",
          coordinatorConversationId: coordId,
          summary,
          spawnedThreadIds: [],
          routedThreadId: null,
          routineId: null,
          mergedPrIds: [],
          proposedPlan: null
        } satisfies CoordinatorMessageResponse
      })

  const tryHandleSessionRememberSlash: ProContextServiceApi["tryHandleSessionRememberSlash"] = (
    accountId,
    conversationId,
    payload,
    ctx
  ) =>
    Effect.gen(function*() {
      const parsed = parseRememberSlashCommand(payload.task)
      if (!parsed) return null
      const conv = yield* eventStore
        .getConversation(accountId, conversationId)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      const { summary } = yield* executeRememberCommand(accountId, parsed, {
        projectId: conv?.projectId ?? undefined,
        teamId: conv?.teamId ?? undefined,
        conversationId
      })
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
          event: { kind: "text_delta", text: summary }
        })
        .pipe(Effect.ignore)
      yield* eventStore
        .appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "completed", text: summary, stopReason: "end_turn" }
        })
        .pipe(Effect.ignore)
      return yield* hub
        .getSnapshot(conversationId, ctx ?? { accountId })
        .pipe(Effect.mapError((e) => new ProContextError(String(e), 500)))
    })

  return {
    mode: convexClient ? "convex" : "memory",
    listScopedMemory,
    mutateScopedMemory,
    selectProjectContext,
    ingestProjectContext,
    upsertContextChunk,
    createMemoryStore,
    listMemoryStores,
    getMemoryStore,
    archiveMemoryStore,
    writeMemoryEntry,
    listMemoryEntries,
    getMemoryEntry,
    patchMemoryEntry,
    deleteMemoryEntry,
    listMemoryVersions,
    getMemoryVersion,
    redactMemoryVersion,
    tryHandleCoordinatorRememberSlash,
    tryHandleSessionRememberSlash
  }
}

export class ProContextService extends Context.Service<
  ProContextService,
  ProContextServiceApi
>()("openagents/ProContextService") {
  static readonly layerMemory = (opts?: {
    readonly embeddingConfig?: EmbeddingProviderConfig | undefined
    readonly convexClient?: ConvexAdminClientApi | null | undefined
  }): Layer.Layer<
    ProContextService,
    never,
    MemoryLedgerStore | TeamProjectStore | ProjectWorkspaceStore | SessionEventStore | SessionHub
  > =>
    Layer.effect(
      ProContextService,
      Effect.gen(function*() {
        const memoryLedger = yield* MemoryLedgerStore
        const teamProjectStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const hub = yield* SessionHub
        const teamDocOpt = yield* Effect.serviceOption(TeamDocStore)
        const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
        return ProContextService.of(
          makeProContextServiceImpl({
            memoryLedger,
            teamProjectStore,
            workspaceStore,
            eventStore,
            hub,
            teamDocStore: teamDocOpt._tag === "Some" ? teamDocOpt.value : null,
            encryptionService: encOpt._tag === "Some" ? encOpt.value : null,
            convexClient: opts?.convexClient ?? null,
            embeddingConfig: opts?.embeddingConfig
          })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return ProContextService.layerMemory()
      }
      return Layer.effect(
        ProContextService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const memoryLedger = yield* MemoryLedgerStore
          const teamProjectStore = yield* TeamProjectStore
          const workspaceStore = yield* ProjectWorkspaceStore
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          const teamDocOpt = yield* Effect.serviceOption(TeamDocStore)
          const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
          return ProContextService.of(
            makeProContextServiceImpl({
              memoryLedger,
              teamProjectStore,
              workspaceStore,
              eventStore,
              hub,
              teamDocStore: teamDocOpt._tag === "Some" ? teamDocOpt.value : null,
              encryptionService: encOpt._tag === "Some" ? encOpt.value : null,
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
