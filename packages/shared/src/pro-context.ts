// Firm reason: 1 (Shared Effect Schemas, /remember parser, /v1/memory_stores wire contracts, and ACL-before-rank hybrid RAG + EvidenceGraph engine for OpenAgents Pro Wave 2).
import * as Schema from "effect/Schema"
import {
  MemoryConflictSummarySchema,
  MemoryFactRecordSchema,
  MemoryOpSchema,
  MemoryReasonSchema,
  MemoryScopeSchema,
  memorySha256Hex,
  scanMemoryWriteForSecrets,
  type MemoryScope
} from "./memory-ledger.ts"

export const ProResourceOwnerScopeSchema = Schema.Literals(["account", "team", "project"])
export type ProResourceOwnerScope = typeof ProResourceOwnerScopeSchema.Type

export const ContextScopeSchema = Schema.Literals([
  "session",
  "user",
  "project",
  "team",
  "public"
])
export type ContextScope = typeof ContextScopeSchema.Type

export const ResourceVisibilitySchema = Schema.Literals(["private", "team", "public"])
export type ResourceVisibility = typeof ResourceVisibilitySchema.Type

export const ContextSourceKindSchema = Schema.Literals([
  "memory_fact",
  "memory_store",
  "library_item",
  "connector_file",
  "repo_doc",
  "conversation_digest",
  "work_item"
])
export type ContextSourceKind = typeof ContextSourceKindSchema.Type

export const ContextAuthorityTierSchema = Schema.Literals([
  "approved_spec",
  "policy",
  "memory",
  "document",
  "digest"
])
export type ContextAuthorityTier = typeof ContextAuthorityTierSchema.Type

export const EvidenceRelationKindSchema = Schema.Literals([
  "contradicts",
  "supersedes",
  "supports",
  "cites"
])
export type EvidenceRelationKind = typeof EvidenceRelationKindSchema.Type

export const EvidenceEdgeSchema = Schema.Struct({
  fromChunkId: Schema.String,
  toChunkId: Schema.String,
  relation: EvidenceRelationKindSchema,
  reason: Schema.String
})
export type EvidenceEdge = typeof EvidenceEdgeSchema.Type

export const ContextChunkRecordSchema = Schema.Struct({
  chunkId: Schema.String,
  scope: ContextScopeSchema,
  ownerId: Schema.String,
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  visibility: ResourceVisibilitySchema,
  sourceKind: ContextSourceKindSchema,
  sourceId: Schema.String,
  sourceRevision: Schema.optional(Schema.String),
  mountId: Schema.optional(Schema.String),
  title: Schema.String,
  pathOrUrl: Schema.String,
  text: Schema.String,
  sha256: Schema.String,
  tokenCount: Schema.Number,
  authorityTier: ContextAuthorityTierSchema,
  embedding: Schema.optional(Schema.Array(Schema.Number)),
  edges: Schema.optional(Schema.Array(EvidenceEdgeSchema)),
  updatedMs: Schema.Number
})
export type ContextChunkRecord = typeof ContextChunkRecordSchema.Type

export const RankedContextChunkSchema = Schema.Struct({
  chunk: ContextChunkRecordSchema,
  lexicalScore: Schema.Number,
  semanticScore: Schema.Number,
  authorityWeight: Schema.Number,
  combinedScore: Schema.Number
})
export type RankedContextChunk = typeof RankedContextChunkSchema.Type

export const EvidenceGraphSchema = Schema.Struct({
  nodeIds: Schema.Array(Schema.String),
  edges: Schema.Array(EvidenceEdgeSchema),
  hasContradictions: Schema.Boolean,
  supersededChunkIds: Schema.Array(Schema.String)
})
export type EvidenceGraph = typeof EvidenceGraphSchema.Type

export const ContextSelectRequestSchema = Schema.Struct({
  query: Schema.String,
  queryEmbedding: Schema.optional(Schema.Array(Schema.Number)),
  scopes: Schema.optional(Schema.Array(ContextScopeSchema)),
  sourceKinds: Schema.optional(Schema.Array(ContextSourceKindSchema)),
  maxChunks: Schema.optional(Schema.Number),
  maxTokens: Schema.optional(Schema.Number),
  includeSuperseded: Schema.optional(Schema.Boolean)
})
export type ContextSelectRequest = typeof ContextSelectRequestSchema.Type

export const ContextSelectResponseSchema = Schema.Struct({
  projectId: Schema.String,
  query: Schema.String,
  selected: Schema.Array(RankedContextChunkSchema),
  totalCandidateCount: Schema.Number,
  aclPermittedCount: Schema.Number,
  tokenBudgetUsed: Schema.Number,
  evidenceGraph: EvidenceGraphSchema
})
export type ContextSelectResponse = typeof ContextSelectResponseSchema.Type

export const IngestContextDocumentSchema = Schema.Struct({
  sourceId: Schema.String,
  title: Schema.String,
  pathOrUrl: Schema.String,
  content: Schema.String,
  sourceRevision: Schema.optional(Schema.String),
  authorityTier: Schema.optional(ContextAuthorityTierSchema),
  supersedesSourceId: Schema.optional(Schema.String),
  visibility: Schema.optional(ResourceVisibilitySchema)
})
export type IngestContextDocument = typeof IngestContextDocumentSchema.Type

export const IngestProjectContextRequestSchema = Schema.Struct({
  mountId: Schema.optional(Schema.String),
  connectorKind: Schema.optional(Schema.String),
  scope: Schema.optional(ContextScopeSchema),
  sourceKind: Schema.optional(ContextSourceKindSchema),
  visibility: Schema.optional(ResourceVisibilitySchema),
  authorityTier: Schema.optional(ContextAuthorityTierSchema),
  maxTokensPerChunk: Schema.optional(Schema.Number),
  overlapTokens: Schema.optional(Schema.Number),
  documents: Schema.Array(IngestContextDocumentSchema)
})
export type IngestProjectContextRequest = typeof IngestProjectContextRequestSchema.Type

export const IngestProjectContextResponseSchema = Schema.Struct({
  projectId: Schema.String,
  mountId: Schema.NullOr(Schema.String),
  documentCount: Schema.Number,
  chunkCount: Schema.Number,
  embeddingProvider: Schema.Literals(["live_http", "deterministic_local"]),
  chunks: Schema.Array(ContextChunkRecordSchema)
})
export type IngestProjectContextResponse = typeof IngestProjectContextResponseSchema.Type

// ---- Scoped Memory (`/api/scopes/:scope/:scopeId/memory`) ----

export const ScopedMemoryMutationRequestSchema = Schema.Struct({
  op: MemoryOpSchema,
  key: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  reason: Schema.optional(MemoryReasonSchema),
  validFromMs: Schema.optional(Schema.Number),
  validUntilMs: Schema.optional(Schema.Number),
  sourceRef: Schema.optional(Schema.String)
})
export type ScopedMemoryMutationRequest = typeof ScopedMemoryMutationRequestSchema.Type

// ---- `/v1/memory_stores` Parity Schemas (`memstore_`, `mem_`, `memver_`) ----

export const MemoryStoreStatusSchema = Schema.Literals(["active", "archived"])
export type MemoryStoreStatus = typeof MemoryStoreStatusSchema.Type

export const MemoryVersionOperationSchema = Schema.Literals([
  "created",
  "modified",
  "deleted"
])
export type MemoryVersionOperation = typeof MemoryVersionOperationSchema.Type

export const MemoryActorTypeSchema = Schema.Literals([
  "session_actor",
  "api_actor",
  "user_actor"
])
export type MemoryActorType = typeof MemoryActorTypeSchema.Type

export const MemoryStoreWireSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Literal("memory_store"),
  owner_scope: ProResourceOwnerScopeSchema,
  owner_id: Schema.String,
  project_id: Schema.NullOr(Schema.String),
  team_id: Schema.NullOr(Schema.String),
  name: Schema.String,
  description: Schema.String,
  status: MemoryStoreStatusSchema,
  metadata: Schema.Record(Schema.String, Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  archived_at: Schema.NullOr(Schema.String)
})
export type MemoryStoreWire = typeof MemoryStoreWireSchema.Type

export const MemoryEntryWireSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Literal("memory"),
  memory_store_id: Schema.String,
  path: Schema.String,
  content: Schema.String,
  content_sha256: Schema.String,
  size_bytes: Schema.Number,
  latest_version_id: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String
})
export type MemoryEntryWire = typeof MemoryEntryWireSchema.Type

export const MemoryVersionWireSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Literal("memory_version"),
  memory_store_id: Schema.String,
  memory_id: Schema.String,
  path: Schema.String,
  operation: MemoryVersionOperationSchema,
  content: Schema.NullOr(Schema.String),
  content_sha256: Schema.String,
  size_bytes: Schema.Number,
  redacted: Schema.Boolean,
  actor_type: MemoryActorTypeSchema,
  actor_id: Schema.String,
  created_at: Schema.String
})
export type MemoryVersionWire = typeof MemoryVersionWireSchema.Type

export const ScopedMemoryListResponseSchema = Schema.Struct({
  scope: MemoryScopeSchema,
  scopeId: Schema.String,
  facts: Schema.Array(MemoryFactRecordSchema),
  conflicts: Schema.Array(MemoryConflictSummarySchema),
  memoryStores: Schema.Array(MemoryStoreWireSchema),
  chainVerified: Schema.Boolean
})
export type ScopedMemoryListResponse = typeof ScopedMemoryListResponseSchema.Type

export const CreateMemoryStoreRequestSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  owner_scope: Schema.optional(ProResourceOwnerScopeSchema),
  owner_id: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type CreateMemoryStoreRequest = typeof CreateMemoryStoreRequestSchema.Type

export const WriteMemoryEntryRequestSchema = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
  create_only: Schema.optional(Schema.Boolean),
  expected_content_sha256: Schema.optional(Schema.String)
})
export type WriteMemoryEntryRequest = typeof WriteMemoryEntryRequestSchema.Type

export const PatchMemoryEntryRequestSchema = Schema.Struct({
  content: Schema.String,
  expected_content_sha256: Schema.optional(Schema.String)
})
export type PatchMemoryEntryRequest = typeof PatchMemoryEntryRequestSchema.Type

// ---- `/remember` Slash Command Parser ----

export interface ParsedRememberSlashCommand {
  readonly scope: MemoryScope
  readonly key: string
  readonly text: string
}

export const deriveStandingMemoryKey = (text: string): string => {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s/_-]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join("-")
    .replace(/^-+|-+$/g, "")
  if (cleaned.length > 0) {
    return `standing/${cleaned.slice(0, 72)}`
  }
  return `standing/${memorySha256Hex(text).slice(0, 12)}`
}

export const parseRememberSlashCommand = (rawText: string): ParsedRememberSlashCommand | null => {
  const trimmed = rawText.trim()
  const match = /^\/remember(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (!match) return null
  let rest = (match[1] ?? "").trim()
  if (rest.length === 0) return null

  let scope: MemoryScope = "user"
  let explicitKey: string | null = null

  let progressed = true
  while (progressed) {
    progressed = false
    const scopeFlag = /^(?:--scope(?:=|\s+)|scope:)(session|user|project|team)\b\s*/i.exec(rest)
    if (scopeFlag?.[1]) {
      scope = scopeFlag[1].toLowerCase() as MemoryScope
      rest = rest.slice(scopeFlag[0].length).trim()
      progressed = true
    }
    const keyFlag = /^(?:--key(?:=|\s+)|key:)([A-Za-z0-9._/-]{1,120})\s*/i.exec(rest)
    if (keyFlag?.[1]) {
      explicitKey = keyFlag[1].trim()
      rest = rest.slice(keyFlag[0].length).trim()
      progressed = true
    }
  }

  if (rest.length === 0) return null
  return {
    scope,
    key: explicitKey ?? deriveStandingMemoryKey(rest),
    text: rest
  }
}

// ---- Deterministic Secret Gate for Memory Stores & Context Chunks ----

export const assertCleanContextText = (
  text: string,
  label = "content"
): { readonly ok: true } | { readonly ok: false; readonly rule: string; readonly reason: string } => {
  const res = scanMemoryWriteForSecrets({ key: label, text })
  if (!res.ok) {
    return { ok: false, rule: res.rule, reason: res.reason }
  }
  return { ok: true }
}

// ---- Tokenization, Deterministic Feature Embeddings & Cosine Similarity ----

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with"
])

export const tokenizeForContextSearch = (text: string): ReadonlyArray<string> =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9_/-]+/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t))

export const estimateContextTokens = (text: string): number =>
  Math.max(1, Math.ceil(text.length / 4))

export const computeDeterministicTextEmbedding = (
  text: string,
  dimensions = 64
): ReadonlyArray<number> => {
  const dims = Math.max(8, Math.min(1536, Math.floor(dimensions)))
  const vec = new Float64Array(dims)
  const tokens = tokenizeForContextSearch(text)
  if (tokens.length === 0) {
    return Array.from(vec)
  }
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    const digest = memorySha256Hex(tok)
    const bucket = Number.parseInt(digest.slice(0, 8), 16) % dims
    const sign = Number.parseInt(digest.slice(8, 10), 16) % 2 === 0 ? 1 : -1
    vec[bucket] = (vec[bucket] ?? 0) + sign
    if (i + 1 < tokens.length) {
      const bigramDigest = memorySha256Hex(`${tok}:${tokens[i + 1]!}`)
      const biBucket = Number.parseInt(bigramDigest.slice(0, 8), 16) % dims
      const biSign = Number.parseInt(bigramDigest.slice(8, 10), 16) % 2 === 0 ? 0.5 : -0.5
      vec[biBucket] = (vec[biBucket] ?? 0) + biSign
    }
  }
  let normSq = 0
  for (let d = 0; d < dims; d++) {
    normSq += (vec[d] ?? 0) * (vec[d] ?? 0)
  }
  const norm = Math.sqrt(normSq)
  if (norm > 0) {
    for (let d = 0; d < dims; d++) {
      vec[d] = Math.round(((vec[d] ?? 0) / norm) * 1e6) / 1e6
    }
  }
  return Array.from(vec)
}

export const cosineSimilarity = (
  a: ReadonlyArray<number>,
  b: ReadonlyArray<number>
): number => {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0
    const vb = b[i] ?? 0
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  if (normA <= 0 || normB <= 0) return 0
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))))
}

// ---- ACL-Before-Rank Principal Gate ----

export interface ContextPrincipalAclContext {
  readonly accountId: string
  readonly authorizedProjectIds: ReadonlySet<string>
  readonly authorizedTeamIds: ReadonlySet<string>
  readonly authorizedSessionIds?: ReadonlySet<string> | undefined
}

export const isContextChunkPermittedForPrincipal = (
  chunk: ContextChunkRecord,
  acl: ContextPrincipalAclContext
): boolean => {
  if (chunk.scope === "public" && chunk.visibility === "public") {
    return true
  }
  if (chunk.scope === "user") {
    // Personal user memories and private user mounts NEVER cross account boundaries.
    return chunk.ownerId === acl.accountId
  }
  if (chunk.scope === "session") {
    if (chunk.ownerId === acl.accountId) return true
    return Boolean(acl.authorizedSessionIds?.has(chunk.ownerId))
  }
  if (chunk.scope === "project") {
    if (chunk.visibility === "private") {
      return (
        chunk.ownerId === acl.accountId ||
        acl.authorizedProjectIds.has(chunk.ownerId) ||
        (chunk.projectId !== undefined && acl.authorizedProjectIds.has(chunk.projectId))
      )
    }
    const projId = chunk.projectId ?? chunk.ownerId
    if (acl.authorizedProjectIds.has(projId)) return true
    if (chunk.visibility === "team" && chunk.teamId && acl.authorizedTeamIds.has(chunk.teamId)) {
      return true
    }
    return false
  }
  if (chunk.scope === "team") {
    const tId = chunk.teamId ?? chunk.ownerId
    if (chunk.visibility === "private") {
      return chunk.ownerId === acl.accountId
    }
    return acl.authorizedTeamIds.has(tId)
  }
  return false
}

// ---- Hybrid BM25 + Vector Ranking & EvidenceGraph Synthesis ----

const AUTHORITY_WEIGHTS: Readonly<Record<ContextAuthorityTier, number>> = {
  approved_spec: 1.35,
  policy: 1.3,
  memory: 1.2,
  document: 1.0,
  digest: 0.9
}

const NEGATIVE_POLARITY_RE = /\b(never|do\s+not|don't|forbid|forbidden|prohibit|disable|avoid|must\s+not)\b/i
const POSITIVE_POLARITY_RE = /\b(always|must|require|required|enable|prefer|use\s+only)\b/i

const normalizeTopicKey = (chunk: ContextChunkRecord): string => {
  const cleanPath = chunk.pathOrUrl.trim().toLowerCase()
  if (cleanPath.length > 0 && cleanPath !== "/") return cleanPath
  return chunk.title.trim().toLowerCase()
}

const detectDirectivePolarity = (text: string): "positive" | "negative" | "neutral" => {
  const hasNeg = NEGATIVE_POLARITY_RE.test(text)
  const hasPos = POSITIVE_POLARITY_RE.test(text)
  if (hasNeg && !hasPos) return "negative"
  if (hasPos && !hasNeg) return "positive"
  return "neutral"
}

export const buildContextEvidenceGraph = (
  chunks: ReadonlyArray<ContextChunkRecord>
): EvidenceGraph => {
  const nodeIds = chunks.map((c) => c.chunkId)
  const nodeSet = new Set(nodeIds)
  const edges: Array<EvidenceEdge> = []
  const edgeKeys = new Set<string>()
  const supersededSet = new Set<string>()

  const pushEdge = (edge: EvidenceEdge) => {
    if (!nodeSet.has(edge.fromChunkId) || !nodeSet.has(edge.toChunkId)) return
    if (edge.fromChunkId === edge.toChunkId) return
    const key = `${edge.fromChunkId}->${edge.toChunkId}:${edge.relation}`
    if (edgeKeys.has(key)) return
    edgeKeys.add(key)
    edges.push(edge)
    if (edge.relation === "supersedes") {
      supersededSet.add(edge.toChunkId)
    }
  }

  for (const chunk of chunks) {
    for (const explicit of chunk.edges ?? []) {
      pushEdge(explicit)
    }
  }

  const byTopic = new Map<string, Array<ContextChunkRecord>>()
  for (const chunk of chunks) {
    const topic = normalizeTopicKey(chunk)
    if (!topic) continue
    const list = byTopic.get(topic) ?? []
    list.push(chunk)
    byTopic.set(topic, list)
  }

  for (const [topic, group] of byTopic.entries()) {
    if (group.length < 2) continue
    const sorted = [...group].sort((a, b) => b.updatedMs - a.updatedMs)
    for (let i = 0; i < sorted.length; i++) {
      const newer = sorted[i]!
      const newerPol = detectDirectivePolarity(newer.text)
      for (let j = i + 1; j < sorted.length; j++) {
        const older = sorted[j]!
        if (older.sha256 === newer.sha256) continue
        const olderPol = detectDirectivePolarity(older.text)
        if (
          newer.updatedMs > older.updatedMs &&
          newer.sourceKind === older.sourceKind &&
          newer.scope === older.scope
        ) {
          pushEdge({
            fromChunkId: newer.chunkId,
            toChunkId: older.chunkId,
            relation: "supersedes",
            reason: `Newer revision on "${topic}" (${newer.updatedMs} > ${older.updatedMs})`
          })
        } else if (
          newerPol !== "neutral" &&
          olderPol !== "neutral" &&
          newerPol !== olderPol &&
          newer.scope !== older.scope
        ) {
          pushEdge({
            fromChunkId: newer.chunkId,
            toChunkId: older.chunkId,
            relation: "contradicts",
            reason: `Opposing directive polarity on "${topic}" (${newer.scope} vs ${older.scope})`
          })
        }
      }
    }
  }

  return {
    nodeIds,
    edges,
    hasContradictions: edges.some((e) => e.relation === "contradicts"),
    supersededChunkIds: Array.from(supersededSet)
  }
}

export const selectContextWithEvidenceGraph = (params: {
  readonly projectId: string
  readonly candidates: ReadonlyArray<ContextChunkRecord>
  readonly request: ContextSelectRequest
  readonly acl: ContextPrincipalAclContext
}): ContextSelectResponse => {
  const { projectId, candidates, request, acl } = params
  const allowedScopes =
    request.scopes && request.scopes.length > 0 ? new Set(request.scopes) : null
  const allowedKinds =
    request.sourceKinds && request.sourceKinds.length > 0
      ? new Set(request.sourceKinds)
      : null

  // 1. Strict ACL-before-rank filtering (never score or leak unauthorized chunks!)
  const aclPermitted = candidates.filter((chunk) => {
    if (!isContextChunkPermittedForPrincipal(chunk, acl)) return false
    if (allowedScopes && !allowedScopes.has(chunk.scope)) return false
    if (allowedKinds && !allowedKinds.has(chunk.sourceKind)) return false
    return true
  })

  if (aclPermitted.length === 0) {
    return {
      projectId,
      query: request.query,
      selected: [],
      totalCandidateCount: candidates.length,
      aclPermittedCount: 0,
      tokenBudgetUsed: 0,
      evidenceGraph: {
        nodeIds: [],
        edges: [],
        hasContradictions: false,
        supersededChunkIds: []
      }
    }
  }

  // 2. BM25 lexical + cosine vector similarity + authority tier weighting
  const queryTokens = tokenizeForContextSearch(request.query)
  const docTokensList = aclPermitted.map((c) =>
    tokenizeForContextSearch(`${c.title} ${c.pathOrUrl} ${c.text}`)
  )
  const avgDocLen =
    docTokensList.reduce((acc, toks) => acc + toks.length, 0) /
    Math.max(1, docTokensList.length)

  const docFreq = new Map<string, number>()
  for (const qTok of new Set(queryTokens)) {
    let df = 0
    for (const dToks of docTokensList) {
      if (dToks.includes(qTok)) df += 1
    }
    docFreq.set(qTok, df)
  }

  const queryVec =
    request.queryEmbedding && request.queryEmbedding.length > 0
      ? request.queryEmbedding
      : computeDeterministicTextEmbedding(request.query)

  const k1 = 1.2
  const b = 0.75
  const nDocs = aclPermitted.length

  const scored: Array<RankedContextChunk> = aclPermitted.map((chunk, idx) => {
    const dToks = docTokensList[idx] ?? []
    let bm25 = 0
    if (queryTokens.length > 0 && dToks.length > 0) {
      const tfMap = new Map<string, number>()
      for (const tok of dToks) {
        tfMap.set(tok, (tfMap.get(tok) ?? 0) + 1)
      }
      for (const qTok of new Set(queryTokens)) {
        const tf = tfMap.get(qTok) ?? 0
        if (tf === 0) continue
        const df = docFreq.get(qTok) ?? 0
        const idf = Math.log(1 + (nDocs - df + 0.5) / (df + 0.5))
        const denom = tf + k1 * (1 - b + b * (dToks.length / Math.max(1, avgDocLen)))
        bm25 += idf * ((tf * (k1 + 1)) / denom)
      }
    }

    const chunkVec =
      chunk.embedding && chunk.embedding.length === queryVec.length
        ? chunk.embedding
        : computeDeterministicTextEmbedding(`${chunk.title} ${chunk.text}`, queryVec.length)
    const semRaw = cosineSimilarity(queryVec, chunkVec)
    const semanticScore = Math.max(0, Math.round(semRaw * 1000) / 1000)
    const lexicalScore = Math.round(bm25 * 1000) / 1000
    const authorityWeight = AUTHORITY_WEIGHTS[chunk.authorityTier]
    const baseCombined =
      queryTokens.length === 0
        ? 1.0
        : lexicalScore * 0.65 + semanticScore * 1.35
    const combinedScore = Math.round(baseCombined * authorityWeight * 1000) / 1000

    return {
      chunk,
      lexicalScore,
      semanticScore,
      authorityWeight,
      combinedScore
    }
  })

  const fullGraph = buildContextEvidenceGraph(aclPermitted)
  const supersededIds = new Set(fullGraph.supersededChunkIds)

  const filteredRanked = scored
    .filter((item) => {
      if (!request.includeSuperseded && supersededIds.has(item.chunk.chunkId)) {
        return false
      }
      if (queryTokens.length > 0 && item.combinedScore <= 0) {
        return false
      }
      return true
    })
    .sort((a, b) => {
      if (b.combinedScore !== a.combinedScore) return b.combinedScore - a.combinedScore
      return b.chunk.updatedMs - a.chunk.updatedMs
    })

  const maxChunks = Math.max(1, Math.min(100, Math.floor(request.maxChunks ?? 20)))
  const maxTokens = Math.max(64, Math.min(128_000, Math.floor(request.maxTokens ?? 12_000)))

  const selected: Array<RankedContextChunk> = []
  let tokenBudgetUsed = 0
  for (const item of filteredRanked) {
    if (selected.length >= maxChunks) break
    const chunkTokens = Math.max(1, item.chunk.tokenCount || estimateContextTokens(item.chunk.text))
    if (selected.length > 0 && tokenBudgetUsed + chunkTokens > maxTokens) {
      continue
    }
    selected.push(item)
    tokenBudgetUsed += chunkTokens
  }

  const selectedIds = new Set(selected.map((s) => s.chunk.chunkId))
  const selectedGraph = buildContextEvidenceGraph(selected.map((s) => s.chunk))
  const provenanceEdges = fullGraph.edges.filter(
    (e) =>
      selectedIds.has(e.fromChunkId) &&
      (e.relation === "supersedes" || e.relation === "cites") &&
      !selectedGraph.edges.some(
        (se) =>
          se.fromChunkId === e.fromChunkId &&
          se.toChunkId === e.toChunkId &&
          se.relation === e.relation
      )
  )
  const mergedEdges = [...selectedGraph.edges, ...provenanceEdges]
  const mergedSuperseded = Array.from(
    new Set([
      ...selectedGraph.supersededChunkIds,
      ...provenanceEdges.filter((e) => e.relation === "supersedes").map((e) => e.toChunkId)
    ])
  )
  const evidenceGraph: EvidenceGraph = {
    nodeIds: selectedGraph.nodeIds,
    edges: mergedEdges,
    hasContradictions: mergedEdges.some((e) => e.relation === "contradicts"),
    supersededChunkIds: mergedSuperseded
  }

  return {
    projectId,
    query: request.query,
    selected,
    totalCandidateCount: candidates.length,
    aclPermittedCount: aclPermitted.length,
    tokenBudgetUsed,
    evidenceGraph
  }
}

export interface DocumentChunkSlice {
  readonly index: number
  readonly heading: string
  readonly text: string
  readonly tokenCount: number
}

export const splitDocumentIntoContextChunks = (
  rawContent: string,
  opts?: {
    readonly maxTokensPerChunk?: number | undefined
    readonly overlapTokens?: number | undefined
  }
): ReadonlyArray<DocumentChunkSlice> => {
  const normalized = rawContent.replace(/\r\n/g, "\n").trim()
  if (normalized.length === 0) return []
  const maxTokens = Math.max(48, Math.min(2_000, Math.floor(opts?.maxTokensPerChunk ?? 220)))
  const overlapTokens = Math.max(0, Math.min(Math.floor(maxTokens / 3), Math.floor(opts?.overlapTokens ?? 24)))

  const blocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0)

  const slices: Array<DocumentChunkSlice> = []
  let currentHeading = ""
  let buffer: Array<string> = []
  let bufferTokens = 0

  const flush = () => {
    if (buffer.length === 0) return
    const text = buffer.join("\n\n").trim()
    if (text.length > 0) {
      slices.push({
        index: slices.length,
        heading: currentHeading,
        text,
        tokenCount: estimateContextTokens(text)
      })
    }
    if (overlapTokens > 0 && buffer.length > 0) {
      const tail = buffer[buffer.length - 1]!
      const tailWords = tail.split(/\s+/)
      const keepWords = Math.min(tailWords.length, overlapTokens)
      const overlapText = keepWords > 0 ? tailWords.slice(-keepWords).join(" ") : ""
      buffer = overlapText.length > 0 ? [overlapText] : []
      bufferTokens = overlapText.length > 0 ? estimateContextTokens(overlapText) : 0
    } else {
      buffer = []
      bufferTokens = 0
    }
  }

  for (const block of blocks) {
    const headingMatch = /^#{1,4}\s+(.+)$/m.exec(block)
    if (headingMatch?.[1]) {
      if (bufferTokens >= Math.floor(maxTokens * 0.4)) {
        flush()
      }
      currentHeading = headingMatch[1].trim().slice(0, 120)
    }
    const blockTokens = estimateContextTokens(block)
    if (blockTokens > maxTokens) {
      flush()
      const words = block.split(/\s+/)
      const wordsPerChunk = Math.max(24, Math.floor(maxTokens * 0.75))
      const step = Math.max(12, wordsPerChunk - overlapTokens)
      for (let start = 0; start < words.length; start += step) {
        const subText = words.slice(start, start + wordsPerChunk).join(" ").trim()
        if (!subText) continue
        slices.push({
          index: slices.length,
          heading: currentHeading,
          text: subText,
          tokenCount: estimateContextTokens(subText)
        })
        if (start + wordsPerChunk >= words.length) break
      }
      buffer = []
      bufferTokens = 0
      continue
    }
    if (bufferTokens > 0 && bufferTokens + blockTokens > maxTokens) {
      flush()
    }
    buffer.push(block)
    bufferTokens += blockTokens
  }
  if (buffer.length > 0 && !(slices.length > 0 && buffer.length === 1 && slices[slices.length - 1]!.text.endsWith(buffer[0]!))) {
    const text = buffer.join("\n\n").trim()
    if (text.length > 0) {
      slices.push({
        index: slices.length,
        heading: currentHeading,
        text,
        tokenCount: estimateContextTokens(text)
      })
    }
  }
  return slices
}
