/**
 * Domain D8 Effuse SQL Repository — ATIF Trace Archive & Chunked Uploads (`EC-M2d`, `#15134`):
 *   - `atif_traces` + `atif_trace_uploads` + `atif_trace_upload_chunks` + `BlobRegistryService`
 *     (`makeTraceArchiveRepo`)
 */
import { createHash } from "node:crypto"
import type { DbError } from "@openagentsinc/server-core/server"
import type { AtifTraceSource } from "@openagentsinc/shared/atif-traces.ts"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import { Effect } from "effect"
import {
  atifTracesTable,
  atifTraceUploadChunksTable,
  atifTraceUploadsTable
} from "../../db/catalogDomainsPart3.ts"
import {
  type EffuseDomainDeps,
  getActiveTeamMemberRole,
  listAccountTeamIds,
  selectDecodedRows,
  selectFirstDecodedRow,
  upsertCatalogRow
} from "./dbRuntime.ts"

export const INLINE_ATIF_MAX_BYTES = 512 * 1024

export interface AtifTraceRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly traceId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly schemaVersion: string
  readonly trajectoryId: string
  readonly externalSessionId: string
  readonly sourceHarness: AtifTraceSource
  readonly title: string
  readonly project: string
  readonly cwd?: string | undefined
  readonly gitBranch?: string | undefined
  readonly agentName: string
  readonly modelNames: ReadonlyArray<string>
  readonly toolNames: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly state: "ended" | "interrupted"
  readonly stepCount: number
  readonly turnCount: number
  readonly toolCallCount: number
  readonly failedToolCallCount: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly cachedTokens: number
  readonly costUsdMicros: number
  readonly byteLength: number
  readonly artifactSha256: string
  readonly stepsDigest: string
  readonly startedAt?: string | undefined
  readonly endedAt?: string | undefined
  readonly searchText: string
  readonly rawAtif?: string | undefined
  readonly blobStorageId?: string | undefined
  readonly uploadedMs: number
  readonly updatedMs: number
}

export interface AtifTraceUploadRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly uploadId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly sourceHarness?: AtifTraceSource | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly totalChunks: number
  readonly totalBytes: number
  readonly expectedSha256: string
  readonly createdMs: number
  readonly expiresMs: number
}

export interface AtifTraceUploadChunkRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly uploadId: string
  readonly accountId: string
  readonly chunkIndex: number
  readonly sha256: string
  readonly data: string
  readonly byteLength: number
  readonly createdMs: number
}

export interface TraceArchiveRepoOptions {
  readonly inlineMaxBytes?: number | undefined
}

export const makeTraceArchiveRepo = (
  deps: EffuseDomainDeps,
  repoOptions?: TraceArchiveRepoOptions
) => {
  const { db, blobRegistry } = deps
  const q = db.quoteIdent
  const inlineMaxBytes = repoOptions?.inlineMaxBytes ?? INLINE_ATIF_MAX_BYTES

  const canReadTraceDoc = (
    doc: AtifTraceRowDoc,
    viewerAccountId: string,
    viewerTeamIds?: ReadonlySet<string> | undefined
  ): Effect.Effect<boolean, DbError> =>
    Effect.gen(function* () {
      if (doc.accountId === viewerAccountId) return true
      const access = doc.access ?? (doc.teamId ? "team" : "private")
      if (access === "people" && doc.memberAccountIds?.includes(viewerAccountId)) {
        return true
      }
      if (doc.teamId && access !== "private") {
        if (viewerTeamIds !== undefined) {
          return viewerTeamIds.has(doc.teamId)
        }
        const role = yield* getActiveTeamMemberRole(db, doc.teamId, viewerAccountId)
        return role !== null
      }
      return false
    })

  const checkDigests = (
    accountId: string,
    digests: ReadonlyArray<string>
  ): Effect.Effect<
    ReadonlyArray<{ readonly digest: string; readonly traceId: string }>,
    DbError
  > =>
    Effect.gen(function* () {
      const cleaned = [
        ...new Set(digests.map((d) => d.trim().toLowerCase()).filter((d) => d.length > 0))
      ]
      if (cleaned.length === 0) return []
      const placeholders = cleaned.map(() => "?").join(", ")
      const rows = yield* db.query<Record<string, unknown>>(
        `SELECT ${q("artifact_sha256")}, ${q("trace_id")}
         FROM ${q("atif_traces")}
         WHERE ${q("account_id")} = ? AND ${q("artifact_sha256")} IN (${placeholders})`,
        [accountId, ...cleaned]
      )
      const seen = new Set<string>()
      const out: Array<{ readonly digest: string; readonly traceId: string }> = []
      for (const r of rows) {
        const digest = String(r["artifact_sha256"])
        const traceId = String(r["trace_id"])
        if (!seen.has(digest)) {
          seen.add(digest)
          out.push({ digest, traceId })
        }
      }
      return out
    })

  const findExistingByScopeDigest = (
    accountId: string,
    teamId: string | undefined,
    artifactSha256: string
  ): Effect.Effect<AtifTraceRowDoc | null, DbError> =>
    selectDecodedRows<AtifTraceRowDoc>(
      db,
      atifTracesTable,
      `WHERE ${q("account_id")} = ? AND ${q("artifact_sha256")} = ? ORDER BY ${q("uploaded_ms")} DESC`,
      [accountId, artifactSha256]
    ).pipe(
      Effect.map(
        (rows) => rows.find((r) => (r.teamId ?? undefined) === (teamId ?? undefined)) ?? null
      )
    )

  const upsertTrace = (input: {
    readonly accountId: string
    readonly traceId: string
    readonly teamId?: string | undefined
    readonly access?: ConversationAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
    readonly schemaVersion: string
    readonly trajectoryId: string
    readonly externalSessionId: string
    readonly sourceHarness: AtifTraceSource
    readonly title: string
    readonly project: string
    readonly cwd?: string | undefined
    readonly gitBranch?: string | undefined
    readonly agentName: string
    readonly modelNames: ReadonlyArray<string>
    readonly toolNames: ReadonlyArray<string>
    readonly tags: ReadonlyArray<string>
    readonly state: "ended" | "interrupted"
    readonly stepCount: number
    readonly turnCount: number
    readonly toolCallCount: number
    readonly failedToolCallCount: number
    readonly promptTokens: number
    readonly completionTokens: number
    readonly cachedTokens: number
    readonly costUsdMicros: number
    readonly byteLength: number
    readonly artifactSha256: string
    readonly stepsDigest: string
    readonly startedAt?: string | undefined
    readonly endedAt?: string | undefined
    readonly searchText: string
    readonly rawAtif: string
    readonly nowMs: number
  }): Effect.Effect<
    { readonly created: boolean; readonly doc: AtifTraceRowDoc },
    DbError
  > =>
    Effect.gen(function* () {
      const rawBytes = Buffer.from(input.rawAtif, "utf8")
      let blobStorageId: string | undefined
      let inlineRawAtif: string | undefined = input.rawAtif

      if (rawBytes.byteLength > inlineMaxBytes && blobRegistry) {
        const blobRec = yield* blobRegistry
          .putBlob({
            accountId: input.accountId,
            contentType: "application/x-ndjson",
            bytes: rawBytes,
            createdAtMs: input.nowMs
          })
          .pipe(
            Effect.mapError((cause) =>
              "dialect" in cause
                ? cause
                : ({
                    _tag: "DbError",
                    code: "query_error",
                    dialect: db.dialect,
                    message: String(cause),
                    cause
                  } as unknown as DbError)
            )
          )
        blobStorageId = blobRec.blobId
        inlineRawAtif = undefined
      }

      const staleBlobIdsToDelete: Array<string> = []

      const result = yield* db.transaction(
        Effect.gen(function* () {
          const existing = yield* selectFirstDecodedRow<AtifTraceRowDoc>(
            db,
            atifTracesTable,
            `WHERE ${q("account_id")} = ? AND ${q("trace_id")} = ?`,
            [input.accountId, input.traceId]
          )

          if (existing?.blobStorageId && existing.blobStorageId !== blobStorageId) {
            staleBlobIdsToDelete.push(existing.blobStorageId)
          }

          const uploadedMs = existing ? existing.uploadedMs : input.nowMs
          const docToWrite: Record<string, unknown> = {
            ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
            traceId: input.traceId,
            accountId: input.accountId,
            ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
            ...(input.access !== undefined ? { access: input.access } : {}),
            ...(input.memberAccountIds !== undefined
              ? { memberAccountIds: [...input.memberAccountIds] }
              : {}),
            schemaVersion: input.schemaVersion,
            trajectoryId: input.trajectoryId,
            externalSessionId: input.externalSessionId,
            sourceHarness: input.sourceHarness,
            title: input.title,
            project: input.project,
            ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
            ...(input.gitBranch !== undefined ? { gitBranch: input.gitBranch } : {}),
            agentName: input.agentName,
            modelNames: [...input.modelNames],
            toolNames: [...input.toolNames],
            tags: [...input.tags],
            state: input.state,
            stepCount: input.stepCount,
            turnCount: input.turnCount,
            toolCallCount: input.toolCallCount,
            failedToolCallCount: input.failedToolCallCount,
            promptTokens: input.promptTokens,
            completionTokens: input.completionTokens,
            cachedTokens: input.cachedTokens,
            costUsdMicros: input.costUsdMicros,
            byteLength: input.byteLength,
            artifactSha256: input.artifactSha256,
            stepsDigest: input.stepsDigest,
            ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
            ...(input.endedAt !== undefined ? { endedAt: input.endedAt } : {}),
            searchText: input.searchText,
            ...(inlineRawAtif !== undefined ? { rawAtif: inlineRawAtif } : {}),
            ...(blobStorageId !== undefined ? { blobStorageId } : {}),
            uploadedMs,
            updatedMs: input.nowMs
          }

          const savedId = yield* upsertCatalogRow(db, atifTracesTable, docToWrite, input.nowMs)
          const saved = yield* selectFirstDecodedRow<AtifTraceRowDoc>(
            db,
            atifTracesTable,
            `WHERE ${q("id")} = ?`,
            [savedId]
          )
          return {
            created: existing === null,
            doc: (saved ?? {
              _id: savedId,
              _creationTime: uploadedMs,
              ...docToWrite
            }) as AtifTraceRowDoc
          }
        })
      )

      if (blobRegistry && staleBlobIdsToDelete.length > 0) {
        for (const staleBlobId of staleBlobIdsToDelete) {
          yield* blobRegistry.deleteBlob(staleBlobId).pipe(Effect.ignore)
        }
      }

      return result
    })

  const hydrateTraceBlobIfNeeded = (
    doc: AtifTraceRowDoc
  ): Effect.Effect<AtifTraceRowDoc, DbError> => {
    if (doc.rawAtif !== undefined || !doc.blobStorageId || !blobRegistry) {
      return Effect.succeed(doc)
    }
    return blobRegistry.getBlobBytes(doc.blobStorageId).pipe(
      Effect.map((loaded) => ({
        ...doc,
        rawAtif: Buffer.from(loaded.bytes).toString("utf8")
      })),
      Effect.mapError((cause) =>
        "dialect" in cause
          ? cause
          : ({
              _tag: "DbError",
              code: "query_error",
              dialect: db.dialect,
              message: `Failed loading ATIF trace blob "${doc.blobStorageId}": ${String(cause)}`,
              cause
            } as unknown as DbError)
      )
    )
  }

  const getByTraceIdRaw = (traceId: string): Effect.Effect<AtifTraceRowDoc | null, DbError> =>
    selectFirstDecodedRow<AtifTraceRowDoc>(
      db,
      atifTracesTable,
      `WHERE ${q("trace_id")} = ? ORDER BY ${q("uploaded_ms")} DESC`,
      [traceId.trim()]
    )

  const getTrace = (
    accountId: string,
    traceId: string,
    options?: {
      readonly viewerTeamIds?: ReadonlySet<string> | undefined
      readonly hydrateBlob?: boolean | undefined
    }
  ): Effect.Effect<AtifTraceRowDoc | null, DbError> =>
    Effect.gen(function* () {
      const candidates = yield* selectDecodedRows<AtifTraceRowDoc>(
        db,
        atifTracesTable,
        `WHERE ${q("trace_id")} = ? ORDER BY ${q("uploaded_ms")} DESC`,
        [traceId.trim()]
      )
      for (const doc of candidates) {
        const readable = yield* canReadTraceDoc(doc, accountId, options?.viewerTeamIds)
        if (readable) {
          return options?.hydrateBlob === false ? doc : yield* hydrateTraceBlobIfNeeded(doc)
        }
      }
      return null
    })

  const listCandidateTracesForViewer = (
    accountId: string,
    teamId?: string | undefined
  ): Effect.Effect<ReadonlyArray<AtifTraceRowDoc>, DbError> => {
    const cleanTeam = teamId?.trim() ?? ""
    if (cleanTeam.length > 0) {
      return selectDecodedRows<AtifTraceRowDoc>(
        db,
        atifTracesTable,
        `WHERE ${q("team_id")} = ? ORDER BY ${q("uploaded_ms")} DESC LIMIT 500`,
        [cleanTeam]
      )
    }
    return selectDecodedRows<AtifTraceRowDoc>(
      db,
      atifTracesTable,
      `WHERE ${q("account_id")} = ? ORDER BY ${q("uploaded_ms")} DESC LIMIT 500`,
      [accountId]
    )
  }

  const listAccessibleTraces = (
    accountId: string,
    options?: {
      readonly source?: AtifTraceSource | undefined
      readonly teamId?: string | undefined
      readonly viewerTeamIds?: ReadonlyArray<string> | undefined
      readonly hydrateBlobs?: boolean | undefined
    }
  ): Effect.Effect<ReadonlyArray<AtifTraceRowDoc>, DbError> =>
    Effect.gen(function* () {
      const effectiveTeamIds =
        options?.viewerTeamIds !== undefined
          ? [...options.viewerTeamIds]
          : [...(yield* listAccountTeamIds(db, accountId))]
      const viewerTeamSet = new Set(effectiveTeamIds)

      const personal = yield* selectDecodedRows<AtifTraceRowDoc>(
        db,
        atifTracesTable,
        options?.source
          ? `WHERE ${q("account_id")} = ? AND ${q("source_harness")} = ? ORDER BY ${q("uploaded_ms")} DESC`
          : `WHERE ${q("account_id")} = ? ORDER BY ${q("uploaded_ms")} DESC`,
        options?.source ? [accountId, options.source] : [accountId]
      )

      const byId = new Map<string, AtifTraceRowDoc>()
      for (const p of personal) byId.set(p._id, p)

      if (effectiveTeamIds.length > 0) {
        const placeholders = effectiveTeamIds.map(() => "?").join(", ")
        const teamRows = yield* selectDecodedRows<AtifTraceRowDoc>(
          db,
          atifTracesTable,
          `WHERE ${q("team_id")} IN (${placeholders}) ORDER BY ${q("uploaded_ms")} DESC`,
          effectiveTeamIds
        )
        for (const r of teamRows) {
          if ((r.access ?? "team") !== "private") {
            byId.set(r._id, r)
          }
        }
      }

      const sharedRows = yield* selectDecodedRows<AtifTraceRowDoc>(
        db,
        atifTracesTable,
        `WHERE ${q("access")} = ? ORDER BY ${q("uploaded_ms")} DESC`,
        ["people"]
      )
      for (const r of sharedRows) {
        if (r.memberAccountIds?.includes(accountId)) {
          byId.set(r._id, r)
        }
      }

      const cleanTeamFilter = options?.teamId?.trim()
      const out: Array<AtifTraceRowDoc> = []
      for (const doc of byId.values()) {
        if (options?.source && doc.sourceHarness !== options.source) continue
        if (cleanTeamFilter && cleanTeamFilter.length > 0 && doc.teamId !== cleanTeamFilter) {
          continue
        }
        const readable = yield* canReadTraceDoc(doc, accountId, viewerTeamSet)
        if (!readable) continue
        out.push(options?.hydrateBlobs ? yield* hydrateTraceBlobIfNeeded(doc) : doc)
      }

      out.sort((a, b) => b.uploadedMs - a.uploadedMs)
      return out
    })

  const deleteTrace = (
    accountId: string,
    traceId: string
  ): Effect.Effect<boolean, DbError> =>
    Effect.gen(function* () {
      const existing = yield* selectFirstDecodedRow<AtifTraceRowDoc>(
        db,
        atifTracesTable,
        `WHERE ${q("account_id")} = ? AND ${q("trace_id")} = ?`,
        [accountId, traceId.trim()]
      )
      if (!existing) return false
      yield* db.exec(
        `DELETE FROM ${q("atif_traces")} WHERE ${q("id")} = ?`,
        [existing._id],
        { role: "write" }
      )
      if (existing.blobStorageId && blobRegistry) {
        yield* blobRegistry.deleteBlob(existing.blobStorageId).pipe(Effect.ignore)
      }
      return true
    })

  const initUpload = (input: {
    readonly accountId: string
    readonly uploadId: string
    readonly teamId?: string | undefined
    readonly access?: ConversationAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
    readonly sourceHarness?: AtifTraceSource | undefined
    readonly externalSessionId?: string | undefined
    readonly project?: string | undefined
    readonly title?: string | undefined
    readonly tags: ReadonlyArray<string>
    readonly totalChunks: number
    readonly totalBytes: number
    readonly expectedSha256: string
    readonly createdMs: number
    readonly expiresMs: number
  }): Effect.Effect<void, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        yield* db.exec(
          `DELETE FROM ${q("atif_trace_uploads")} WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
          [input.accountId, input.uploadId],
          { role: "write" }
        )
        yield* upsertCatalogRow(
          db,
          atifTraceUploadsTable,
          {
            uploadId: input.uploadId,
            accountId: input.accountId,
            ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
            ...(input.access !== undefined ? { access: input.access } : {}),
            ...(input.memberAccountIds !== undefined
              ? { memberAccountIds: [...input.memberAccountIds] }
              : {}),
            ...(input.sourceHarness !== undefined ? { sourceHarness: input.sourceHarness } : {}),
            ...(input.externalSessionId !== undefined
              ? { externalSessionId: input.externalSessionId }
              : {}),
            ...(input.project !== undefined ? { project: input.project } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            tags: [...input.tags],
            totalChunks: input.totalChunks,
            totalBytes: input.totalBytes,
            expectedSha256: input.expectedSha256,
            createdMs: input.createdMs,
            expiresMs: input.expiresMs
          },
          input.createdMs
        )
      })
    )

  const appendUploadChunk = (input: {
    readonly accountId: string
    readonly uploadId: string
    readonly chunkIndex: number
    readonly data: string
    readonly sha256?: string | undefined
    readonly nowMs: number
  }): Effect.Effect<
    | { readonly status: "not_found" | "expired" | "out_of_range" | "sha256_mismatch" }
    | {
        readonly status: "ok"
        readonly uploadId: string
        readonly chunkIndex: number
        readonly sha256: string
        readonly receivedChunks: number
        readonly totalChunks: number
      },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const upload = yield* selectFirstDecodedRow<AtifTraceUploadRowDoc>(
          db,
          atifTraceUploadsTable,
          `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
          [input.accountId, input.uploadId]
        )
        if (!upload) return { status: "not_found" as const }
        if (input.nowMs > upload.expiresMs) {
          yield* db.exec(
            `DELETE FROM ${q("atif_trace_uploads")} WHERE ${q("id")} = ?`,
            [upload._id],
            { role: "write" }
          )
          return { status: "expired" as const }
        }
        if (
          !Number.isInteger(input.chunkIndex) ||
          input.chunkIndex < 0 ||
          input.chunkIndex >= upload.totalChunks
        ) {
          return { status: "out_of_range" as const }
        }

        const actualHash = createHash("sha256").update(input.data, "utf8").digest("hex")
        if (input.sha256 && input.sha256.trim().toLowerCase() !== actualHash) {
          return { status: "sha256_mismatch" as const }
        }

        yield* db.exec(
          `DELETE FROM ${q("atif_trace_upload_chunks")}
           WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ? AND ${q("chunk_index")} = ?`,
          [input.accountId, input.uploadId, input.chunkIndex],
          { role: "write" }
        )

        yield* upsertCatalogRow(
          db,
          atifTraceUploadChunksTable,
          {
            uploadId: input.uploadId,
            accountId: input.accountId,
            chunkIndex: input.chunkIndex,
            sha256: actualHash,
            data: input.data,
            byteLength: Buffer.byteLength(input.data, "utf8"),
            createdMs: input.nowMs
          },
          input.nowMs
        )

        const countRows = yield* db.query<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt FROM ${q("atif_trace_upload_chunks")}
           WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
          [input.accountId, input.uploadId]
        )
        const receivedChunks = Number(countRows[0]?.["cnt"] ?? 0)
        return {
          status: "ok" as const,
          uploadId: input.uploadId,
          chunkIndex: input.chunkIndex,
          sha256: actualHash,
          receivedChunks,
          totalChunks: upload.totalChunks
        }
      })
    )

  const getUploadWithChunks = (
    accountId: string,
    uploadId: string
  ): Effect.Effect<
    {
      readonly upload: AtifTraceUploadRowDoc
      readonly chunks: ReadonlyArray<AtifTraceUploadChunkRowDoc>
    } | null,
    DbError
  > =>
    Effect.gen(function* () {
      const upload = yield* selectFirstDecodedRow<AtifTraceUploadRowDoc>(
        db,
        atifTraceUploadsTable,
        `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
        [accountId, uploadId]
      )
      if (!upload) return null
      const chunks = yield* selectDecodedRows<AtifTraceUploadChunkRowDoc>(
        db,
        atifTraceUploadChunksTable,
        `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ? ORDER BY ${q("chunk_index")} ASC`,
        [accountId, uploadId]
      )
      return { upload, chunks }
    })

  /**
   * Deletes the parent row in `atif_trace_uploads`; `ON DELETE CASCADE` automatically
   * deletes all child rows in `atif_trace_upload_chunks`.
   */
  const deleteUpload = (accountId: string, uploadId: string): Effect.Effect<void, DbError> =>
    db
      .exec(
        `DELETE FROM ${q("atif_trace_uploads")} WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
        [accountId, uploadId],
        { role: "write" }
      )
      .pipe(Effect.asVoid)

  const listOwnedTracesForUpgrade = (
    accountId: string,
    limit: number,
    teamId?: string | undefined
  ): Effect.Effect<ReadonlyArray<AtifTraceRowDoc>, DbError> =>
    Effect.gen(function* () {
      const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)))
      const cleanTeam = teamId?.trim() ?? ""
      const rows = yield* selectDecodedRows<AtifTraceRowDoc>(
        db,
        atifTracesTable,
        cleanTeam.length > 0
          ? `WHERE ${q("account_id")} = ? AND ${q("team_id")} = ? ORDER BY ${q("uploaded_ms")} ASC LIMIT ?`
          : `WHERE ${q("account_id")} = ? ORDER BY ${q("uploaded_ms")} ASC LIMIT ?`,
        cleanTeam.length > 0 ? [accountId, cleanTeam, safeLimit] : [accountId, safeLimit]
      )
      return yield* Effect.forEach(rows, (r) => hydrateTraceBlobIfNeeded(r))
    })

  return {
    checkDigests,
    findExistingByScopeDigest,
    upsertTrace,
    hydrateTraceBlobIfNeeded,
    getByTraceIdRaw,
    getTrace,
    listCandidateTracesForViewer,
    listAccessibleTraces,
    deleteTrace,
    initUpload,
    appendUploadChunk,
    getUploadWithChunks,
    deleteUpload,
    listOwnedTracesForUpgrade
  }
}
