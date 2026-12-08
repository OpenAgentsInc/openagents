// Firm reason: 1 (VaultCryptoV2 Cloud KMS / Team CMEK envelope encryption, cold-start Convex read-through, and ACL-filtered imported conversation + TeamDoc RAG hydration for ProContextService #14512, #14513).
import { Effect } from "effect"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { memorySha256Hex } from "@openagentsinc/shared/memory-ledger.ts"
import {
  computeDeterministicTextEmbedding,
  estimateContextTokens,
  type ContextAuthorityTier,
  type ContextChunkRecord,
  type ContextScope,
  type ContextSourceKind,
  type ResourceVisibility
} from "@openagentsinc/shared/pro-context.ts"
import { teamDocJsonToMarkdown } from "@openagentsinc/shared/team-doc-schema.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import type { SessionEventStoreApi } from "./SessionEventStore.ts"
import type { TeamDocStoreApi } from "./TeamDocStore.ts"

export interface ConvexContextChunkDoc {
  readonly chunkId: string
  readonly scope: ContextScope
  readonly ownerId: string
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly visibility: ResourceVisibility
  readonly sourceKind: ContextSourceKind
  readonly sourceId: string
  readonly sourceRevision?: string | undefined
  readonly mountId?: string | undefined
  readonly title: string
  readonly pathOrUrl: string
  readonly text: string
  readonly sha256: string
  readonly tokenCount?: number | undefined
  readonly authorityTier: ContextAuthorityTier
  readonly embedding?: ReadonlyArray<number> | undefined
  readonly edgesJson?: string | undefined
  readonly updatedMs: number
}

export const encryptContextChunkFields = <E>(
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  chunk: ContextChunkRecord,
  mapErr: (err: VaultCryptoError) => E
): Effect.Effect<{ readonly title: string; readonly text: string; readonly encrypted: boolean }, E> => {
  if (!encryptionService || chunk.scope === "public") {
    return Effect.succeed({ title: chunk.title, text: chunk.text, encrypted: false })
  }
  const cleanTeam = chunk.teamId?.trim() || undefined
  const tenantScope = cleanTeam ? ("team" as const) : ("account" as const)
  const tenantId = cleanTeam ?? accountId
  return Effect.all([
    encryptionService.encryptRecordString({
      tableName: "contextChunks",
      tenantScope,
      tenantId,
      recordId: chunk.chunkId,
      plaintext: chunk.title,
      subPurpose: "title",
      ...(cleanTeam ? { teamId: cleanTeam } : {})
    }),
    encryptionService.encryptRecordString({
      tableName: "contextChunks",
      tenantScope,
      tenantId,
      recordId: chunk.chunkId,
      plaintext: chunk.text,
      subPurpose: "text",
      ...(cleanTeam ? { teamId: cleanTeam } : {})
    })
  ]).pipe(
    Effect.map(([tRes, txtRes]) => ({
      title: tRes.value,
      text: txtRes.value,
      encrypted: tRes.encrypted || txtRes.encrypted
    })),
    Effect.mapError(mapErr)
  )
}

export const hydrateStoredContextChunkDoc = <E>(
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  doc: ConvexContextChunkDoc,
  mapErr: (err: VaultCryptoError) => E
): Effect.Effect<ContextChunkRecord, E> =>
  Effect.gen(function*() {
    const cleanTeam = doc.teamId?.trim() || undefined
    const tenantScope = cleanTeam ? ("team" as const) : ("account" as const)
    const tenantId = cleanTeam ?? (doc.scope === "user" ? doc.ownerId : accountId)
    const title =
      isVaultCryptoV2Envelope(doc.title) && encryptionService
        ? yield* encryptionService
            .decryptRecordString({
              tableName: "contextChunks",
              tenantScope,
              tenantId,
              recordId: doc.chunkId,
              stored: doc.title,
              subPurpose: "title",
              ...(cleanTeam ? { teamId: cleanTeam } : {})
            })
            .pipe(Effect.mapError(mapErr))
        : doc.title
    const text =
      isVaultCryptoV2Envelope(doc.text) && encryptionService
        ? yield* encryptionService
            .decryptRecordString({
              tableName: "contextChunks",
              tenantScope,
              tenantId,
              recordId: doc.chunkId,
              stored: doc.text,
              subPurpose: "text",
              ...(cleanTeam ? { teamId: cleanTeam } : {})
            })
            .pipe(Effect.mapError(mapErr))
        : doc.text
    return {
      chunkId: doc.chunkId,
      scope: doc.scope,
      ownerId: doc.ownerId,
      ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
      ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
      visibility: doc.visibility,
      sourceKind: doc.sourceKind,
      sourceId: doc.sourceId,
      ...(doc.sourceRevision !== undefined ? { sourceRevision: doc.sourceRevision } : {}),
      ...(doc.mountId !== undefined ? { mountId: doc.mountId } : {}),
      title,
      pathOrUrl: doc.pathOrUrl,
      text,
      sha256: doc.sha256,
      tokenCount: doc.tokenCount ?? estimateContextTokens(text),
      authorityTier: doc.authorityTier,
      embedding:
        doc.embedding && doc.embedding.length > 0
          ? [...doc.embedding]
          : [...computeDeterministicTextEmbedding(`${title} ${text}`)],
      updatedMs: doc.updatedMs
    }
  })

export const readThroughConvexContextChunks = <E>(params: {
  readonly convexClient: ConvexAdminClientApi | null | undefined
  readonly encryptionService: EncryptionKeyServiceApi | null | undefined
  readonly accountId: string
  readonly projectId: string
  readonly teamId?: string | undefined
  readonly mapErr: (err: VaultCryptoError) => E
}): Effect.Effect<ReadonlyArray<ContextChunkRecord>, E> =>
  Effect.gen(function*() {
    const { convexClient, encryptionService, accountId, projectId, teamId, mapErr } = params
    if (!convexClient) return []
    const [projDocs, teamDocs] = yield* Effect.all([
      convexClient
        .query<ReadonlyArray<ConvexContextChunkDoc>>("contextStores:listContextChunksInternal", {
          projectId,
          limit: 100
        })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ConvexContextChunkDoc>)),
      teamId
        ? convexClient
            .query<ReadonlyArray<ConvexContextChunkDoc>>("contextStores:listContextChunksInternal", {
              teamId,
              limit: 100
            })
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ConvexContextChunkDoc>))
        : Effect.succeed([] as ReadonlyArray<ConvexContextChunkDoc>)
    ])
    const deduped = new Map<string, ConvexContextChunkDoc>()
    for (const d of projDocs) deduped.set(d.chunkId, d)
    for (const d of teamDocs) deduped.set(d.chunkId, d)
    const out: Array<ContextChunkRecord> = []
    for (const doc of deduped.values()) {
      const hydrated = yield* hydrateStoredContextChunkDoc(
        encryptionService,
        accountId,
        doc,
        mapErr
      )
      out.push(hydrated)
    }
    return out
  })

/**
 * Hydrates ACL-authorized conversations (project + team) and collaborative `TeamDocs`
 * into `candidateMap` so synthesis queries ("make a doc / project from our chats")
 * retrieve authorized imported conversations while strictly excluding teammates'
 * `"private"` or non-matching `"people"` threads.
 */
export const hydrateAuthorizedTeamAndSessionCandidates = (params: {
  readonly accountId: string
  readonly projectId: string
  readonly teamId?: string | undefined
  readonly projectConvs: ReadonlyArray<ConversationSummary>
  readonly eventStore: SessionEventStoreApi
  readonly teamDocStore?: TeamDocStoreApi | null | undefined
}): Effect.Effect<{
  readonly allAuthorizedConvs: ReadonlyArray<ConversationSummary>
  readonly extraChunks: ReadonlyArray<ContextChunkRecord>
}> =>
  Effect.gen(function*() {
    const { accountId, projectId, teamId, projectConvs, eventStore, teamDocStore } = params
    const teamConvs = teamId
      ? yield* eventStore
          .listConversations(accountId, { teamId, limit: 40 })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ConversationSummary>))
      : []

    const convById = new Map<string, ConversationSummary>()
    for (const c of projectConvs) convById.set(c.id, c)
    for (const c of teamConvs) convById.set(c.id, c)
    const allAuthorizedConvs = Array.from(convById.values())

    const extraChunks: Array<ContextChunkRecord> = []
    const topConvs = [...allAuthorizedConvs]
      .filter((c) => c.lastEventId > 0)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, 24)

    const convDigests = yield* Effect.forEach(
      topConvs,
      (conv) =>
        eventStore.listEvents(accountId, conv.id, 0, 80).pipe(
          Effect.map((evs) => {
            const lines: Array<string> = []
            for (const ev of evs) {
              if (!ev.text) continue
              if (ev.kind === "user_message") {
                lines.push(`User: ${ev.text.slice(0, 600)}`)
              } else if (ev.kind === "completed") {
                lines.push(`Assistant: ${ev.text.slice(0, 900)}`)
              }
            }
            if (lines.length === 0) return null
            const body = lines.slice(-12).join("\n").slice(0, 4_000)
            const chunk: ContextChunkRecord = {
              chunkId: `chk_session_${conv.id}`,
              scope: "session",
              ownerId: conv.id,
              projectId: conv.projectId ?? projectId,
              ...(conv.teamId ?? teamId ? { teamId: conv.teamId ?? teamId } : {}),
              visibility: conv.access === "team" ? "team" : "private",
              sourceKind: "conversation_digest",
              sourceId: conv.id,
              title: conv.title || "Imported conversation",
              pathOrUrl: `/chat/${conv.id}`,
              text: body,
              sha256: memorySha256Hex(body),
              tokenCount: estimateContextTokens(body),
              authorityTier: "digest",
              embedding: [...computeDeterministicTextEmbedding(`${conv.title} ${body}`)],
              updatedMs: conv.updatedAtMs
            }
            return chunk
          }),
          Effect.orElseSucceed(() => null)
        ),
      { concurrency: 6 }
    )
    for (const ch of convDigests) {
      if (ch !== null) extraChunks.push(ch)
    }

    if (teamId && teamDocStore) {
      const docSummaries = yield* teamDocStore
        .list(accountId, teamId)
        .pipe(Effect.orElseSucceed(() => []))
      const topDocs = docSummaries.slice(0, 16)
      const docChunks = yield* Effect.forEach(
        topDocs,
        (sum) =>
          teamDocStore.get(accountId, sum.docId).pipe(
            Effect.map((det) => {
              if (!det) return null
              let md = ""
              try {
                md = teamDocJsonToMarkdown(det.docJson).trim()
              } catch {
                md = ""
              }
              if (md.length === 0) return null
              const clipped = md.slice(0, 6_000)
              const chunk: ContextChunkRecord = {
                chunkId: `chk_teamdoc_${det.docId}`,
                scope: "team",
                ownerId: det.access === "team" ? teamId : accountId,
                projectId,
                teamId,
                visibility: det.access === "team" ? "team" : "private",
                sourceKind: "repo_doc",
                sourceId: det.docId,
                sourceRevision: String(det.version),
                title: det.title,
                pathOrUrl: `/teams/${teamId}/docs/${det.docId}`,
                text: clipped,
                sha256: memorySha256Hex(clipped),
                tokenCount: estimateContextTokens(clipped),
                authorityTier: "approved_spec",
                embedding: [...computeDeterministicTextEmbedding(`${det.title} ${clipped}`)],
                updatedMs: det.updatedMs
              }
              return chunk
            }),
            Effect.orElseSucceed(() => null)
          ),
        { concurrency: 6 }
      )
      for (const dc of docChunks) {
        if (dc !== null) extraChunks.push(dc)
      }
    }

    return { allAuthorizedConvs, extraChunks }
  })
