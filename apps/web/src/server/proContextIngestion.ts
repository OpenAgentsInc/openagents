// Firm reason: 1 (Modular ConnectorMount document chunk ingestion & pluggable live HTTP / offline deterministic embedding engine for ProContextService, #14386).
import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import { memorySha256Hex } from "@openagentsinc/shared/memory-ledger.ts"
import {
  assertCleanContextText,
  computeDeterministicTextEmbedding,
  splitDocumentIntoContextChunks,
  type ContextChunkRecord,
  type EvidenceEdge,
  type IngestProjectContextRequest,
  type IngestProjectContextResponse,
  type MemoryActorType,
  type MemoryEntryWire,
  type MemoryStoreWire,
  type MemoryVersionOperation,
  type MemoryVersionWire,
  type ProResourceOwnerScope,
  type ResourceVisibility
} from "@openagentsinc/shared/pro-context.ts"

export interface StoredMemoryStoreDoc {
  readonly memoryStoreId: string
  readonly ownerScope: ProResourceOwnerScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly name: string
  readonly description: string
  readonly status: "active" | "archived"
  readonly metadata: Readonly<Record<string, string>>
  readonly createdMs: number
  readonly updatedMs: number
  readonly archivedMs?: number | undefined
}

export interface StoredMemoryEntryDoc {
  readonly memoryId: string
  readonly memoryStoreId: string
  readonly path: string
  readonly content: string
  readonly contentSha256: string
  readonly sizeBytes: number
  readonly latestVersionId: string
  readonly createdMs: number
  readonly updatedMs: number
}

export interface StoredMemoryVersionDoc {
  readonly versionId: string
  readonly memoryStoreId: string
  readonly memoryId: string
  readonly path: string
  readonly operation: MemoryVersionOperation
  readonly content: string | null
  readonly contentSha256: string
  readonly sizeBytes: number
  readonly redacted: boolean
  readonly actorType: MemoryActorType
  readonly actorId: string
  readonly createdMs: number
}

const toIso = (ms: number): string => new Date(ms).toISOString()

export const toStoreWire = (doc: StoredMemoryStoreDoc): MemoryStoreWire => ({
  id: doc.memoryStoreId,
  type: "memory_store",
  owner_scope: doc.ownerScope,
  owner_id: doc.ownerId,
  project_id: doc.projectId ?? null,
  team_id: doc.teamId ?? null,
  name: doc.name,
  description: doc.description,
  status: doc.status,
  metadata: { ...doc.metadata },
  created_at: toIso(doc.createdMs),
  updated_at: toIso(doc.updatedMs),
  archived_at: doc.archivedMs !== undefined ? toIso(doc.archivedMs) : null
})

export const toEntryWire = (doc: StoredMemoryEntryDoc): MemoryEntryWire => ({
  id: doc.memoryId,
  type: "memory",
  memory_store_id: doc.memoryStoreId,
  path: doc.path,
  content: doc.content,
  content_sha256: doc.contentSha256,
  size_bytes: doc.sizeBytes,
  latest_version_id: doc.latestVersionId,
  created_at: toIso(doc.createdMs),
  updated_at: toIso(doc.updatedMs)
})

export const toVersionWire = (doc: StoredMemoryVersionDoc): MemoryVersionWire => ({
  id: doc.versionId,
  type: "memory_version",
  memory_store_id: doc.memoryStoreId,
  memory_id: doc.memoryId,
  path: doc.path,
  operation: doc.operation,
  content: doc.redacted ? null : doc.content,
  content_sha256: doc.contentSha256,
  size_bytes: doc.sizeBytes,
  redacted: doc.redacted,
  actor_type: doc.actorType,
  actor_id: doc.actorId,
  created_at: toIso(doc.createdMs)
})

export interface EmbeddingProviderConfig {
  readonly fetchImpl?: typeof fetch | undefined
  readonly endpointUrl?: string | undefined
  readonly apiKey?: string | undefined
  readonly model?: string | undefined
}

export interface ComputedBatchEmbeddings {
  readonly provider: "live_http" | "deterministic_local"
  readonly vectors: ReadonlyArray<ReadonlyArray<number>>
}

const normalizeL2 = (vec: ReadonlyArray<number>): ReadonlyArray<number> => {
  let sumSq = 0
  for (const v of vec) sumSq += v * v
  const norm = Math.sqrt(sumSq)
  if (!Number.isFinite(norm) || norm <= 1e-12) return vec
  return vec.map((v) => Math.round((v / norm) * 1_000_000) / 1_000_000)
}

export const resolveEmbeddingEndpointConfig = (
  explicit?: EmbeddingProviderConfig | undefined
): {
  readonly endpointUrl: string | null
  readonly apiKey: string | null
  readonly model: string
  readonly fetchFn: typeof fetch
} => {
  const envUrl = (explicit?.endpointUrl ?? process.env["OA_EMBEDDING_URL"] ?? "").trim()
  const apiKey = (
    explicit?.apiKey ??
    process.env["OA_EMBEDDING_API_KEY"] ??
    process.env["OPENAI_API_KEY"] ??
    ""
  ).trim()
  const model = (
    explicit?.model ??
    process.env["OA_EMBEDDING_MODEL"] ??
    "text-embedding-3-small"
  ).trim()
  const endpointUrl =
    envUrl.length > 0
      ? envUrl
      : apiKey.length > 0
        ? "https://api.openai.com/v1/embeddings"
        : null
  return {
    endpointUrl,
    apiKey: apiKey.length > 0 ? apiKey : null,
    model,
    fetchFn: explicit?.fetchImpl ?? fetch
  }
}

export const computeContextEmbeddings = (
  texts: ReadonlyArray<string>,
  config?: EmbeddingProviderConfig | undefined
): Effect.Effect<ComputedBatchEmbeddings> =>
  Effect.promise(async (): Promise<ComputedBatchEmbeddings> => {
    if (texts.length === 0) {
      return { provider: "deterministic_local", vectors: [] }
    }
    const resolved = resolveEmbeddingEndpointConfig(config)
    if (resolved.endpointUrl) {
      try {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "application/json"
        }
        if (resolved.apiKey) {
          headers["authorization"] = `Bearer ${resolved.apiKey}`
        }
        const res = await resolved.fetchFn(resolved.endpointUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: resolved.model,
            input: [...texts]
          }),
          signal: AbortSignal.timeout(10_000)
        })
        if (res.ok) {
          const json = (await res.json()) as {
            readonly data?: ReadonlyArray<{
              readonly index?: number
              readonly embedding?: ReadonlyArray<number>
            }>
          }
          if (Array.isArray(json.data) && json.data.length === texts.length) {
            const ordered = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
            const vectors = ordered.map((item) =>
              Array.isArray(item.embedding) && item.embedding.length > 0
                ? normalizeL2(item.embedding)
                : computeDeterministicTextEmbedding("")
            )
            if (vectors.every((v) => v.length === vectors[0]!.length && v.length > 0)) {
              return { provider: "live_http", vectors }
            }
          }
        }
      } catch {
        // Offline / timeout / upstream failure -> deterministic local fallback
      }
    }
    return {
      provider: "deterministic_local",
      vectors: texts.map((t) => computeDeterministicTextEmbedding(t))
    }
  })

const makeChunkId = (): string => `chk_${randomBytes(10).toString("hex")}`

export const executeConnectorMountIngestion = <TErr>(
  deps: {
    readonly existingChunks: ReadonlyMap<string, ContextChunkRecord>
    readonly persistChunk: (chunk: ContextChunkRecord) => Effect.Effect<void>
    readonly embeddingConfig?: EmbeddingProviderConfig | undefined
    readonly makeError: (message: string, status: number, code: string) => TErr
  },
  input: {
    readonly projectId: string
    readonly teamId?: string | undefined
    readonly req: IngestProjectContextRequest
  }
): Effect.Effect<IngestProjectContextResponse, TErr> =>
  Effect.gen(function*() {
    const { projectId, teamId, req } = input
    if (req.documents.length === 0) {
      return yield* Effect.fail(
        deps.makeError("At least one document is required for ingestion.", 400, "invalid_input")
      )
    }
    if (req.documents.length > 64) {
      return yield* Effect.fail(
        deps.makeError("Cannot ingest more than 64 documents in one batch.", 400, "invalid_input")
      )
    }

    const mountId = req.mountId?.trim() || null
    const scope = req.scope ?? "project"
    const sourceKind = req.sourceKind ?? "connector_file"
    const defaultVisibility: ResourceVisibility =
      req.visibility ??
      (scope === "public" ? "public" : scope === "user" || scope === "session" ? "private" : "team")
    const defaultTier = req.authorityTier ?? "document"

    interface PreparedSlice {
      readonly docIndex: number
      readonly sliceIndex: number
      readonly sourceId: string
      readonly sourceRevision?: string | undefined
      readonly supersedesSourceId?: string | undefined
      readonly visibility: ResourceVisibility
      readonly authorityTier: ContextChunkRecord["authorityTier"]
      readonly title: string
      readonly pathOrUrl: string
      readonly text: string
      readonly tokenCount: number
    }

    const prepared: Array<PreparedSlice> = []
    for (let dIdx = 0; dIdx < req.documents.length; dIdx++) {
      const doc = req.documents[dIdx]!
      const cleanCheck = assertCleanContextText(
        `${doc.title}\n${doc.content}`,
        doc.pathOrUrl || doc.sourceId
      )
      if (!cleanCheck.ok) {
        return yield* Effect.fail(deps.makeError(cleanCheck.reason, 400, "secret_detected"))
      }
      const slices = splitDocumentIntoContextChunks(doc.content, {
        maxTokensPerChunk: req.maxTokensPerChunk,
        overlapTokens: req.overlapTokens
      })
      for (const sl of slices) {
        const chunkTitle =
          sl.heading && sl.heading !== doc.title
            ? `${doc.title} — ${sl.heading}`
            : slices.length > 1
              ? `${doc.title} (part ${sl.index + 1})`
              : doc.title
        prepared.push({
          docIndex: dIdx,
          sliceIndex: sl.index,
          sourceId: doc.sourceId.trim(),
          ...(doc.sourceRevision ? { sourceRevision: doc.sourceRevision.trim() } : {}),
          ...(doc.supersedesSourceId
            ? { supersedesSourceId: doc.supersedesSourceId.trim() }
            : {}),
          visibility: doc.visibility ?? defaultVisibility,
          authorityTier: doc.authorityTier ?? defaultTier,
          title: chunkTitle,
          pathOrUrl: doc.pathOrUrl.trim() || `connector/${doc.sourceId.trim()}`,
          text: sl.text,
          tokenCount: sl.tokenCount
        })
      }
    }

    const embedInputs = prepared.map((p) => `${p.title}\n${p.text}`)
    const embedded = yield* computeContextEmbeddings(embedInputs, deps.embeddingConfig)
    const nowMs = Date.now()

    // Index existing chunks by sourceId so supersedesSourceId or re-ingested revisions wire EvidenceGraph edges!
    const priorBySourceId = new Map<string, Array<ContextChunkRecord>>()
    for (const prev of deps.existingChunks.values()) {
      if (prev.projectId !== projectId && prev.ownerId !== projectId) continue
      const arr = priorBySourceId.get(prev.sourceId) ?? []
      arr.push(prev)
      priorBySourceId.set(prev.sourceId, arr)
    }

    const createdChunks: Array<ContextChunkRecord> = []
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i]!
      const vec = embedded.vectors[i] ?? computeDeterministicTextEmbedding(`${p.title}\n${p.text}`)
      const chunkId = makeChunkId()
      const edges: Array<EvidenceEdge> = []

      const supersededTargets = [
        ...(p.supersedesSourceId ? (priorBySourceId.get(p.supersedesSourceId) ?? []) : []),
        ...(p.sourceRevision
          ? (priorBySourceId.get(p.sourceId) ?? []).filter(
              (old) => old.sourceRevision !== p.sourceRevision
            )
          : [])
      ]
      for (const oldChunk of supersededTargets) {
        edges.push({
          fromChunkId: chunkId,
          toChunkId: oldChunk.chunkId,
          relation: "supersedes",
          reason: p.supersedesSourceId
            ? `Connector document "${p.sourceId}" supersedes "${p.supersedesSourceId}".`
            : `Connector revision "${p.sourceRevision}" supersedes "${oldChunk.sourceRevision ?? "prior"}".`
        })
      }

      const ownerId =
        scope === "team" && teamId
          ? teamId
          : projectId
      const chunk: ContextChunkRecord = {
        chunkId,
        scope,
        ownerId,
        projectId,
        ...(teamId ? { teamId } : {}),
        visibility: p.visibility,
        sourceKind,
        sourceId: p.sourceId,
        ...(p.sourceRevision ? { sourceRevision: p.sourceRevision } : {}),
        ...(mountId ? { mountId } : {}),
        title: p.title,
        pathOrUrl: p.pathOrUrl,
        text: p.text,
        sha256: memorySha256Hex(p.text),
        tokenCount: p.tokenCount,
        authorityTier: p.authorityTier,
        embedding: [...vec],
        ...(edges.length > 0 ? { edges } : {}),
        updatedMs: nowMs + i
      }
      yield* deps.persistChunk(chunk)
      createdChunks.push(chunk)
    }

    return {
      projectId,
      mountId,
      documentCount: req.documents.length,
      chunkCount: createdChunks.length,
      embeddingProvider: embedded.provider,
      chunks: createdChunks
    }
  })
