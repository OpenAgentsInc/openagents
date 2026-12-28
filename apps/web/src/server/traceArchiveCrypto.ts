// Firm reason: 1 (Focused VaultCryptoV2 Cloud KMS / Team CMEK envelope encryption and team ACL helpers for TraceArchiveStore #14512, #14513).
import { randomUUID } from "node:crypto"
import { Data, Effect } from "effect"
import {
  aggregateAtifTraceStats,
  ATIF_V2_SCHEMA_VERSION,
  computeSha256Hex,
  detectAtifFormat,
  INLINE_ATIF_MAX_BYTES,
  MAX_ATIF_CHUNK_BYTES,
  MAX_ATIF_CHUNKS,
  MAX_ATIF_TRACE_BYTES,
  normalizeAtifSource,
  parseAndValidateAtif,
  scoreAndExtractTraceMatches,
  sliceAtifSteps,
  type AtifTraceSearchHit,
  type AtifTraceSource,
  type AtifTraceStepSummary,
  type AtifTraceSummary
} from "@openagentsinc/shared/atif-traces.ts"
import {
  canListConversationInScope,
  conversationPermission,
  normalizeConversationMembers,
  type ConversationAccess,
  type ConversationTeamRole
} from "@openagentsinc/shared/conversation-access.ts"
import type {
  LegacyRpcClientLike,
  LegacyRpcErrorLike
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import { effectFetchText, effectUploadConvexBlob } from "./http/effectHttp.ts"
import type { TraceArchiveStoreApi } from "./TraceArchiveStore.ts"

export class TraceArchiveStoreError extends Data.TaggedError("TraceArchiveStoreError")<{
  readonly status: number
  readonly code: string
  readonly message: string
  readonly rule?: string | undefined
  readonly cause?: unknown
}> {
  constructor(
    message: string,
    status = 500,
    code = "trace_archive_error",
    opts?: { readonly rule?: string | undefined; readonly cause?: unknown }
  ) {
    super({
      message,
      status,
      code,
      ...(opts?.rule !== undefined ? { rule: opts.rule } : {}),
      ...(opts?.cause !== undefined ? { cause: opts.cause } : {})
    })
  }
}

export interface TraceArchiveStoreOptions {
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
  readonly resolveTeamRole?:
    | ((accountId: string, teamId: string) => ConversationTeamRole | null)
    | undefined
}

export const mapTraceCryptoError = (err: VaultCryptoError): TraceArchiveStoreError =>
  new TraceArchiveStoreError(err.message, err.status, err.reason, { cause: err })

export const encryptTraceField = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined,
  accountId: string,
  traceId: string,
  subPurpose: "raw_atif" | "title" | "cwd",
  plaintext: string,
  teamId?: string | undefined
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, TraceArchiveStoreError> => {
  if (!encryptionService || plaintext.length === 0 || isVaultCryptoV2Envelope(plaintext)) {
    return Effect.succeed({ encrypted: false, value: plaintext })
  }
  const cleanTeam = teamId?.trim() || undefined
  return encryptionService
    .encryptRecordString({
      tableName: "atifTraces",
      tenantScope: cleanTeam ? "team" : "account",
      tenantId: cleanTeam ?? accountId,
      recordId: traceId,
      plaintext,
      subPurpose,
      ...(cleanTeam ? { teamId: cleanTeam } : {}),
      ...(encryptAtRest !== undefined ? { forceEncrypt: encryptAtRest } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, value: res.value })),
      Effect.mapError(mapTraceCryptoError)
    )
}

export const decryptTraceField = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  traceId: string,
  subPurpose: "raw_atif" | "title" | "cwd",
  stored: string,
  teamId?: string | undefined
): Effect.Effect<string, TraceArchiveStoreError> => {
  if (!isVaultCryptoV2Envelope(stored)) {
    return Effect.succeed(stored)
  }
  if (!encryptionService) {
    return Effect.fail(
      new TraceArchiveStoreError(
        "Encrypted ATIF trace payload requires EncryptionKeyService.",
        503,
        "kms_unconfigured"
      )
    )
  }
  const cleanTeam = teamId?.trim() || undefined
  return encryptionService
    .decryptRecordString({
      tableName: "atifTraces",
      tenantScope: cleanTeam ? "team" : "account",
      tenantId: cleanTeam ?? accountId,
      recordId: traceId,
      stored,
      subPurpose,
      ...(cleanTeam ? { teamId: cleanTeam } : {})
    })
    .pipe(Effect.mapError(mapTraceCryptoError))
}

export const decryptTraceSummaryFields = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  summary: AtifTraceSummary
): Effect.Effect<AtifTraceSummary, TraceArchiveStoreError> =>
  Effect.gen(function*() {
    if (!isVaultCryptoV2Envelope(summary.title) && !isVaultCryptoV2Envelope(summary.cwd)) {
      return summary
    }
    const title = yield* decryptTraceField(
      encryptionService,
      summary.accountId,
      summary.id,
      "title",
      summary.title,
      summary.teamId
    )
    const cwd =
      summary.cwd !== undefined
        ? yield* decryptTraceField(
            encryptionService,
            summary.accountId,
            summary.id,
            "cwd",
            summary.cwd,
            summary.teamId
          )
        : undefined
    return {
      ...summary,
      title,
      ...(cwd !== undefined ? { cwd } : {})
    }
  })

export const normalizeTraceAcl = (params: {
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly ownerAccountId: string
}): {
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
} => {
  const cleanTeam = (params.teamId ?? "").trim()
  if (cleanTeam.length === 0) {
    return params.access !== undefined ? { access: "private" } : {}
  }
  const access: ConversationAccess = params.access ?? "team"
  return {
    access,
    memberAccountIds: normalizeConversationMembers(
      access,
      params.memberAccountIds,
      params.ownerAccountId
    )
  }
}

export const checkMemoryTracePermission = (
  summary: AtifTraceSummary,
  callerAccountId: string,
  requireWrite: boolean,
  options?: TraceArchiveStoreOptions | undefined
): boolean => {
  const cleanTeam = (summary.teamId ?? "").trim()
  const role: ConversationTeamRole | null =
    cleanTeam.length === 0
      ? null
      : options?.resolveTeamRole
        ? options.resolveTeamRole(callerAccountId, cleanTeam)
        : "member"
  const perm = conversationPermission(
    {
      accountId: summary.accountId,
      teamId: cleanTeam,
      access: summary.access,
      memberAccountIds: summary.memberAccountIds
    },
    callerAccountId,
    role
  )
  return requireWrite ? perm.canWrite : perm.canRead
}

export const canListMemoryTrace = (
  summary: AtifTraceSummary,
  callerAccountId: string,
  options?: TraceArchiveStoreOptions | undefined
): boolean => {
  const cleanTeam = (summary.teamId ?? "").trim()
  const role: ConversationTeamRole | null =
    cleanTeam.length === 0
      ? null
      : options?.resolveTeamRole
        ? options.resolveTeamRole(callerAccountId, cleanTeam)
        : "member"
  return canListConversationInScope(
    {
      accountId: summary.accountId,
      teamId: cleanTeam,
      access: summary.access,
      memberAccountIds: summary.memberAccountIds
    },
    callerAccountId,
    role
  )
}

export interface TraceListFilterShape {
  readonly source?: AtifTraceSource | undefined
  readonly project?: string | undefined
  readonly teamId?: string | undefined
  readonly model?: string | undefined
  readonly tool?: string | undefined
  readonly tag?: string | undefined
  readonly hasErrors?: boolean | undefined
  readonly sinceMs?: number | undefined
  readonly untilMs?: number | undefined
  readonly limit?: number | undefined
}

export const matchesTraceListFilter = (
  trace: AtifTraceSummary,
  filter?: TraceListFilterShape
): boolean => {
  if (!filter) return true
  if (filter.source && trace.sourceHarness !== filter.source) return false
  if (filter.teamId && filter.teamId.trim().length > 0 && trace.teamId !== filter.teamId.trim()) {
    return false
  }
  if (filter.project && filter.project.trim().length > 0) {
    const p = filter.project.trim().toLowerCase()
    if (!trace.project.toLowerCase().includes(p)) return false
  }
  if (filter.model && filter.model.trim().length > 0) {
    const m = filter.model.trim().toLowerCase()
    if (!trace.modelNames.some((x) => x.toLowerCase().includes(m))) return false
  }
  if (filter.tool && filter.tool.trim().length > 0) {
    const t = filter.tool.trim().toLowerCase()
    if (!trace.toolNames.some((x) => x.toLowerCase().includes(t))) return false
  }
  if (filter.tag && filter.tag.trim().length > 0) {
    const tg = filter.tag.trim().toLowerCase()
    if (!trace.tags.includes(tg)) return false
  }
  if (filter.hasErrors === true && trace.failedToolCallCount === 0) return false
  if (filter.hasErrors === false && trace.failedToolCallCount > 0) return false
  if (filter.sinceMs !== undefined && trace.uploadedMs < filter.sinceMs) return false
  if (filter.untilMs !== undefined && trace.uploadedMs > filter.untilMs) return false
  return true
}

export const mapTraceConvexError = (err: LegacyRpcErrorLike): TraceArchiveStoreError => {
  const data = err.errorData
  if (data !== null && typeof data === "object") {
    const rec = data as Record<string, unknown>
    const tag = typeof rec["_tag"] === "string" ? rec["_tag"] : ""
    if (tag === "TraceNotFoundError" || tag === "TraceUploadNotFoundError") {
      return new TraceArchiveStoreError(err.message, 404, "not_found")
    }
    if (tag === "InvalidTraceInputError") {
      const code = typeof rec["code"] === "string" ? rec["code"] : "invalid_input"
      const reason = typeof rec["reason"] === "string" ? rec["reason"] : err.message
      return new TraceArchiveStoreError(reason, 400, code)
    }
  }
  return new TraceArchiveStoreError(
    err.message,
    err.status >= 400 && err.status < 600 ? err.status : 500,
    "convex_error"
  )
}

export const validateStartChunkedTraceUpload = (input: {
  readonly totalChunks: number
  readonly totalBytes: number
  readonly sha256: string
}): TraceArchiveStoreError | null => {
  if (!Number.isInteger(input.totalChunks) || input.totalChunks < 1 || input.totalChunks > MAX_ATIF_CHUNKS) {
    return new TraceArchiveStoreError(
      `totalChunks must be an integer between 1 and ${MAX_ATIF_CHUNKS}.`,
      400,
      "invalid_total_chunks"
    )
  }
  if (!Number.isFinite(input.totalBytes) || input.totalBytes <= 0 || input.totalBytes > MAX_ATIF_TRACE_BYTES) {
    return new TraceArchiveStoreError(
      `totalBytes must be between 1 and ${MAX_ATIF_TRACE_BYTES}.`,
      input.totalBytes > MAX_ATIF_TRACE_BYTES ? 413 : 400,
      "invalid_total_bytes"
    )
  }
  const sha = input.sha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    return new TraceArchiveStoreError(
      "sha256 must be a 64-character lowercase hex SHA-256 digest.",
      400,
      "invalid_sha256"
    )
  }
  return null
}

export const validatePutTraceChunk = (
  chunkIndex: number,
  data: string,
  expectedChunkSha256?: string | undefined
):
  | { readonly ok: true; readonly sha256: string; readonly byteLength: number }
  | { readonly ok: false; readonly err: TraceArchiveStoreError } => {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= MAX_ATIF_CHUNKS) {
    return {
      ok: false,
      err: new TraceArchiveStoreError("chunkIndex out of range.", 400, "invalid_chunk_index")
    }
  }
  const byteLength = Buffer.byteLength(data, "utf8")
  if (byteLength === 0 || byteLength > MAX_ATIF_CHUNK_BYTES) {
    return {
      ok: false,
      err: new TraceArchiveStoreError(
        `Chunk size must be between 1 and ${MAX_ATIF_CHUNK_BYTES} bytes.`,
        byteLength > MAX_ATIF_CHUNK_BYTES ? 413 : 400,
        "invalid_chunk_size"
      )
    }
  }
  const sha256 = computeSha256Hex(data)
  if (expectedChunkSha256 && expectedChunkSha256.trim().toLowerCase() !== sha256) {
    return {
      ok: false,
      err: new TraceArchiveStoreError(
        "Chunk SHA-256 does not match x-chunk-sha256.",
        400,
        "chunk_digest_mismatch"
      )
    }
  }
  return { ok: true, sha256, byteLength }
}

export const parseRawAtifToSteps = (rawAtif: string): ReadonlyArray<AtifTraceStepSummary> => {
  const res = parseAndValidateAtif(rawAtif, { skipSecretScan: true })
  return res.ok ? res.parsed.steps : []
}

export interface ConvexAtifTraceDoc {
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

export interface ConvexChunkUploadDoc {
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

export interface StoredMemoryTrace {
  readonly summary: AtifTraceSummary
  readonly storedTitle: string
  readonly storedCwd?: string | undefined
  readonly searchText: string
  readonly rawAtif: string
  readonly steps?: ReadonlyArray<AtifTraceStepSummary> | undefined
  readonly encrypted?: boolean | undefined
  readonly teamId?: string | undefined
}

export interface MemoryChunkUpload {
  readonly uploadId: string
  readonly accountId: string
  readonly sourceHarness?: AtifTraceSource | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly totalChunks: number
  readonly totalBytes: number
  readonly expectedSha256: string
  readonly chunks: Map<
    number,
    { readonly sha256: string; readonly data: string; readonly byteLength: number }
  >
  readonly createdMs: number
}

export const mapDocToSummaryRaw = (doc: ConvexAtifTraceDoc): AtifTraceSummary => ({
  id: doc.traceId,
  accountId: doc.accountId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  ...(doc.access !== undefined ? { access: doc.access } : {}),
  ...(doc.memberAccountIds !== undefined
    ? { memberAccountIds: [...doc.memberAccountIds] }
    : {}),
  schemaVersion: doc.schemaVersion,
  trajectoryId: doc.trajectoryId,
  externalSessionId: doc.externalSessionId,
  sourceHarness: doc.sourceHarness,
  title: doc.title,
  project: doc.project,
  ...(doc.cwd !== undefined ? { cwd: doc.cwd } : {}),
  ...(doc.gitBranch !== undefined ? { gitBranch: doc.gitBranch } : {}),
  agentName: doc.agentName,
  modelNames: [...doc.modelNames],
  toolNames: [...doc.toolNames],
  tags: [...doc.tags],
  state: doc.state,
  stepCount: doc.stepCount,
  turnCount: doc.turnCount,
  toolCallCount: doc.toolCallCount,
  failedToolCallCount: doc.failedToolCallCount,
  promptTokens: doc.promptTokens,
  completionTokens: doc.completionTokens,
  cachedTokens: doc.cachedTokens,
  costUsdMicros: doc.costUsdMicros,
  byteLength: doc.byteLength,
  artifactSha256: doc.artifactSha256,
  stepsDigest: doc.stepsDigest,
  ...(doc.startedAt !== undefined ? { startedAt: doc.startedAt } : {}),
  ...(doc.endedAt !== undefined ? { endedAt: doc.endedAt } : {}),
  uploadedMs: doc.uploadedMs,
  updatedMs: doc.updatedMs
})

export const upgradeConvexTracesToV2Helper = (params: {
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly limit?: number | undefined
  readonly client: LegacyRpcClientLike
  readonly encryptionService: EncryptionKeyServiceApi | null
  readonly encryptAtRest?: boolean | undefined
  readonly fetchRawFromDoc: (
    callerAccountId: string,
    doc: ConvexAtifTraceDoc
  ) => Effect.Effect<string, TraceArchiveStoreError>
  readonly hydrateDocSummary: (
    doc: ConvexAtifTraceDoc
  ) => Effect.Effect<AtifTraceSummary, TraceArchiveStoreError>
  readonly uploadBlobToStorage: (
    accountId: string,
    rawAtif: string
  ) => Effect.Effect<string, TraceArchiveStoreError>
}): Effect.Effect<
  { readonly scanned: number; readonly upgraded: number; readonly alreadyV2: number },
  TraceArchiveStoreError
> =>
  Effect.gen(function*() {
    const cap = Math.min(500, Math.max(1, params.limit ?? 200))
    const docs = yield* params.client
      .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
        accountId: params.accountId,
        ...(params.teamId && params.teamId.trim().length > 0
          ? { teamId: params.teamId.trim() }
          : {}),
        limit: cap
      })
      .pipe(Effect.mapError(mapTraceConvexError))
    const ownedDocs = docs.filter((d) => d.accountId === params.accountId)
    let upgraded = 0
    let alreadyV2 = 0
    for (const doc of ownedDocs) {
      const raw = yield* params.fetchRawFromDoc(params.accountId, doc)
      if (
        doc.schemaVersion === ATIF_V2_SCHEMA_VERSION &&
        detectAtifFormat(raw) === "v2_trajectories"
      ) {
        alreadyV2 += 1
        continue
      }
      const hydrated = yield* params.hydrateDocSummary(doc)
      const parsedRes = parseAndValidateAtif(raw, {
        source: doc.sourceHarness,
        externalSessionId: doc.externalSessionId,
        project: doc.project,
        title: hydrated.title,
        tags: doc.tags,
        skipSecretScan: true
      })
      if (!parsedRes.ok) continue
      const p = parsedRes.parsed
      const cleanTeam = doc.teamId?.trim() || undefined
      const encRaw = yield* encryptTraceField(
        params.encryptionService,
        params.encryptAtRest,
        params.accountId,
        doc.traceId,
        "raw_atif",
        p.canonicalAtifJsonl,
        cleanTeam
      )
      let rawAtifInline: string | undefined
      let blobStorageId: string | undefined
      if (Buffer.byteLength(encRaw.value, "utf8") <= INLINE_ATIF_MAX_BYTES) {
        rawAtifInline = encRaw.value
      } else {
        blobStorageId = yield* params.uploadBlobToStorage(params.accountId, encRaw.value)
      }
      yield* params.client
        .mutation("traces:upsertTraceInternal", {
          accountId: params.accountId,
          traceId: doc.traceId,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
          ...(doc.access !== undefined ? { access: doc.access } : {}),
          ...(doc.memberAccountIds !== undefined
            ? { memberAccountIds: [...doc.memberAccountIds] }
            : {}),
          schemaVersion: ATIF_V2_SCHEMA_VERSION,
          trajectoryId: p.trajectoryId,
          externalSessionId: p.externalSessionId,
          sourceHarness: p.sourceHarness,
          title: doc.title,
          project: p.project,
          ...(doc.cwd !== undefined ? { cwd: doc.cwd } : {}),
          ...(p.gitBranch !== undefined ? { gitBranch: p.gitBranch } : {}),
          agentName: p.agentName,
          modelNames: [...p.modelNames],
          toolNames: [...p.toolNames],
          tags: [...p.tags],
          state: p.state,
          stepCount: p.stepCount,
          turnCount: p.turnCount,
          toolCallCount: p.toolCallCount,
          failedToolCallCount: p.failedToolCallCount,
          promptTokens: p.promptTokens,
          completionTokens: p.completionTokens,
          cachedTokens: p.cachedTokens,
          costUsdMicros: p.costUsdMicros,
          byteLength: p.byteLength,
          artifactSha256: p.artifactSha256,
          stepsDigest: p.stepsDigest,
          ...(p.startedAt !== undefined ? { startedAt: p.startedAt } : {}),
          ...(p.endedAt !== undefined ? { endedAt: p.endedAt } : {}),
          searchText: encRaw.encrypted ? "" : p.searchText,
          ...(rawAtifInline !== undefined ? { rawAtif: rawAtifInline } : {}),
          ...(blobStorageId !== undefined ? { blobStorageId } : {})
        })
        .pipe(Effect.mapError(mapTraceConvexError))
      upgraded += 1
    }
    return { scanned: ownedDocs.length, upgraded, alreadyV2 }
  })

const makeLegacyTraceId = (): string => `trc_${randomUUID().replace(/-/g, "")}`
const makeLegacyUploadId = (): string => `upl_${randomUUID().replace(/-/g, "")}`

/** @deprecated Legacy RPC shim retained for unmigrated mock tests (`ProStoresKmsAtRest.test.ts`). */
export const makeLegacyConvexTraceArchiveStore = (
  client: LegacyRpcClientLike,
  options?: TraceArchiveStoreOptions
): TraceArchiveStoreApi => {
  const encryptionService = options?.encryptionService ?? null
  const encryptAtRest = options?.encryptAtRest

  const hydrateDocSummary = (
    doc: ConvexAtifTraceDoc
  ): Effect.Effect<AtifTraceSummary, TraceArchiveStoreError> =>
    decryptTraceSummaryFields(encryptionService, mapDocToSummaryRaw(doc))

  const fetchRawFromDoc = (
    callerAccountId: string,
    doc: ConvexAtifTraceDoc
  ): Effect.Effect<string, TraceArchiveStoreError> => {
    const teamId = doc.teamId?.trim() || undefined
    if (doc.rawAtif !== undefined) {
      return decryptTraceField(
        encryptionService,
        doc.accountId,
        doc.traceId,
        "raw_atif",
        doc.rawAtif,
        teamId
      )
    }
    if (!doc.blobStorageId) {
      return Effect.fail(
        new TraceArchiveStoreError(
          "Archived ATIF trace payload is unavailable.",
          500,
          "missing_blob"
        )
      )
    }
    return Effect.gen(function* () {
      const url = yield* client
        .query<string | null>("traces:getTraceBlobUrlInternal", {
          accountId: callerAccountId,
          storageId: doc.blobStorageId
        })
        .pipe(Effect.mapError(mapTraceConvexError))
      if (!url) {
        return yield* Effect.fail(
          new TraceArchiveStoreError(
            "Archived ATIF blob was not found in storage.",
            404,
            "blob_not_found"
          )
        )
      }
      const blobRes = yield* effectFetchText(url).pipe(
        Effect.mapError(
          (err) =>
            new TraceArchiveStoreError(
              `Failed to fetch ATIF blob: ${err.message}`,
              502,
              "blob_fetch_failed"
            )
        )
      )
      if (!blobRes.ok) {
        return yield* Effect.fail(
          new TraceArchiveStoreError(
            `Failed to fetch ATIF blob (HTTP ${blobRes.status}).`,
            502,
            "blob_fetch_failed"
          )
        )
      }
      return yield* decryptTraceField(
        encryptionService,
        doc.accountId,
        doc.traceId,
        "raw_atif",
        blobRes.text,
        teamId
      )
    })
  }

  const uploadBlobToStorage = (
    accountId: string,
    rawAtif: string
  ): Effect.Effect<string, TraceArchiveStoreError> =>
    Effect.gen(function* () {
      const uploadUrl = yield* client
        .mutation<string>("traces:generateTraceUploadUrlInternal", { accountId })
        .pipe(Effect.mapError(mapTraceConvexError))
      const uploadRes = yield* effectUploadConvexBlob(
        uploadUrl,
        rawAtif,
        "application/jsonl; charset=utf-8"
      ).pipe(
        Effect.mapError(
          (err) =>
            new TraceArchiveStoreError(
              `ATIF blob upload failed: ${err.message}`,
              502,
              "blob_upload_failed"
            )
        )
      )
      if (!uploadRes.ok) {
        return yield* Effect.fail(
          new TraceArchiveStoreError(
            `ATIF blob upload failed (HTTP ${uploadRes.status}).`,
            uploadRes.status >= 400 && uploadRes.status < 600 ? uploadRes.status : 502,
            "blob_upload_failed"
          )
        )
      }
      if (!uploadRes.storageId) {
        return yield* Effect.fail(
          new TraceArchiveStoreError(
            "Storage did not return storageId.",
            502,
            "blob_upload_failed"
          )
        )
      }
      return uploadRes.storageId
    })

  const ingestTrace: TraceArchiveStoreApi["ingestTrace"] = (accountId, input) =>
    Effect.gen(function* () {
      const cleanTeam = input.teamId?.trim() || undefined
      if (cleanTeam) {
        const authCheck = yield* client
          .query<{
            readonly authorized: boolean
            readonly effectiveTeamId: string | null
            readonly reason?: string | undefined
          } | null>("snapshots:resolveConversationTenantInternal", {
            accountId,
            teamId: cleanTeam,
            requireWrite: true
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (authCheck && authCheck.authorized === false) {
          return yield* Effect.fail(
            new TraceArchiveStoreError(
              authCheck.reason ?? "Not authorized to upload traces to target team.",
              403,
              "forbidden"
            )
          )
        }
      }

      const parsedRes = parseAndValidateAtif(input.rawAtif, {
        source: input.source,
        externalSessionId: input.externalSessionId,
        project: input.project,
        title: input.title,
        tags: input.tags,
        expectedStepsDigest: input.expectedStepsDigest,
        expectedArtifactSha256: input.expectedArtifactSha256
      })
      if (!parsedRes.ok) {
        return yield* Effect.fail(
          new TraceArchiveStoreError(parsedRes.message, parsedRes.status, parsedRes.code, {
            ...(parsedRes.rule !== undefined ? { rule: parsedRes.rule } : {})
          })
        )
      }
      const p = parsedRes.parsed

      const existingMatches = yield* client
        .query<ReadonlyArray<{ readonly artifactSha256: string; readonly traceId: string }>>(
          "traces:checkDigestsInternal",
          { accountId, digests: [p.artifactSha256] }
        )
        .pipe(Effect.mapError(mapTraceConvexError))
      if (existingMatches.length > 0) {
        const existingDoc = yield* client
          .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", {
            accountId,
            traceId: existingMatches[0]!.traceId
          })
          .pipe(Effect.mapError(mapTraceConvexError))
        if (existingDoc && (existingDoc.teamId ?? undefined) === cleanTeam) {
          return { created: false, trace: yield* hydrateDocSummary(existingDoc) }
        }
      }

      const traceId = makeLegacyTraceId()
      const acl = normalizeTraceAcl({
        teamId: cleanTeam,
        access: input.access,
        memberAccountIds: input.memberAccountIds,
        ownerAccountId: accountId
      })
      const [encRaw, encTitle, encCwd] = yield* Effect.all([
        encryptTraceField(
          encryptionService,
          encryptAtRest,
          accountId,
          traceId,
          "raw_atif",
          p.canonicalAtifJsonl,
          cleanTeam
        ),
        encryptTraceField(
          encryptionService,
          encryptAtRest,
          accountId,
          traceId,
          "title",
          p.title,
          cleanTeam
        ),
        p.cwd !== undefined
          ? encryptTraceField(
              encryptionService,
              encryptAtRest,
              accountId,
              traceId,
              "cwd",
              p.cwd,
              cleanTeam
            )
          : Effect.succeed({ encrypted: false, value: "" })
      ])

      let rawAtifInline: string | undefined
      let blobStorageId: string | undefined
      if (Buffer.byteLength(encRaw.value, "utf8") <= INLINE_ATIF_MAX_BYTES) {
        rawAtifInline = encRaw.value
      } else {
        blobStorageId = yield* uploadBlobToStorage(accountId, encRaw.value)
      }

      const res = yield* client
        .mutation<{ readonly created: boolean; readonly doc: ConvexAtifTraceDoc }>(
          "traces:upsertTraceInternal",
          {
            accountId,
            traceId,
            ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
            ...(acl.access !== undefined ? { access: acl.access } : {}),
            ...(acl.memberAccountIds !== undefined
              ? { memberAccountIds: [...acl.memberAccountIds] }
              : {}),
            schemaVersion: p.schemaVersion,
            trajectoryId: p.trajectoryId,
            externalSessionId: p.externalSessionId,
            sourceHarness: p.sourceHarness,
            title: encTitle.value,
            project: p.project,
            ...(p.cwd !== undefined ? { cwd: encCwd.value } : {}),
            ...(p.gitBranch !== undefined ? { gitBranch: p.gitBranch } : {}),
            agentName: p.agentName,
            modelNames: [...p.modelNames],
            toolNames: [...p.toolNames],
            tags: [...p.tags],
            state: p.state,
            stepCount: p.stepCount,
            turnCount: p.turnCount,
            toolCallCount: p.toolCallCount,
            failedToolCallCount: p.failedToolCallCount,
            promptTokens: p.promptTokens,
            completionTokens: p.completionTokens,
            cachedTokens: p.cachedTokens,
            costUsdMicros: p.costUsdMicros,
            byteLength: p.byteLength,
            artifactSha256: p.artifactSha256,
            stepsDigest: p.stepsDigest,
            ...(p.startedAt !== undefined ? { startedAt: p.startedAt } : {}),
            ...(p.endedAt !== undefined ? { endedAt: p.endedAt } : {}),
            searchText: encRaw.encrypted ? "" : p.searchText,
            ...(rawAtifInline !== undefined ? { rawAtif: rawAtifInline } : {}),
            ...(blobStorageId !== undefined ? { blobStorageId } : {}),
            ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
          }
        )
        .pipe(Effect.mapError(mapTraceConvexError))

      return { created: res.created, trace: yield* hydrateDocSummary(res.doc) }
    })

  return {
    mode: "convex",
    ingestTrace,
    checkDigests: (accountId, digests) =>
      client
        .query<ReadonlyArray<{ readonly artifactSha256: string; readonly traceId: string }>>(
          "traces:checkDigestsInternal",
          { accountId, digests: [...digests.slice(0, 200)] }
        )
        .pipe(
          Effect.map((rows) => {
            const out: Record<string, string> = {}
            for (const r of rows) out[r.artifactSha256] = r.traceId
            return out
          }),
          Effect.mapError(mapTraceConvexError)
        ),
    startChunkedUpload: (accountId, input) =>
      Effect.gen(function* () {
        const err = validateStartChunkedTraceUpload(input)
        if (err) return yield* Effect.fail(err)
        const uploadId = makeLegacyUploadId()
        const cleanTeam = input.teamId?.trim() || undefined
        const sourceHarness =
          input.source !== undefined ? normalizeAtifSource(input.source) : undefined
        yield* client
          .mutation<ConvexChunkUploadDoc>("traces:startChunkUploadInternal", {
            accountId,
            uploadId,
            ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
            ...(input.access !== undefined ? { access: input.access } : {}),
            ...(input.memberAccountIds !== undefined
              ? { memberAccountIds: [...input.memberAccountIds] }
              : {}),
            ...(sourceHarness !== undefined ? { sourceHarness } : {}),
            ...(input.externalSessionId !== undefined
              ? { externalSessionId: input.externalSessionId }
              : {}),
            ...(input.project !== undefined ? { project: input.project } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            tags: input.tags ? [...input.tags] : [],
            totalChunks: input.totalChunks,
            totalBytes: input.totalBytes,
            expectedSha256: input.sha256.trim().toLowerCase(),
            ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
          })
          .pipe(Effect.mapError(mapTraceConvexError))
        return { uploadId, maxChunkBytes: MAX_ATIF_CHUNK_BYTES, totalChunks: input.totalChunks }
      }),
    putUploadChunk: (accountId, uploadId, chunkIndex, data, expectedChunkSha256) =>
      Effect.gen(function* () {
        const checked = validatePutTraceChunk(chunkIndex, data, expectedChunkSha256)
        if (!checked.ok) return yield* Effect.fail(checked.err)
        yield* client
          .mutation("traces:putUploadChunkInternal", {
            accountId,
            uploadId,
            chunkIndex,
            sha256: checked.sha256,
            data,
            byteLength: checked.byteLength
          })
          .pipe(Effect.mapError(mapTraceConvexError))
        return { ok: true as const, chunkIndex, sha256: checked.sha256 }
      }),
    completeChunkedUpload: (accountId, uploadId, opts) =>
      Effect.gen(function* () {
        const collected = yield* client
          .query<{
            readonly upload: ConvexChunkUploadDoc
            readonly chunks: ReadonlyArray<{
              readonly chunkIndex: number
              readonly sha256: string
              readonly data: string
              readonly byteLength: number
            }>
          } | null>("traces:getChunkUploadInternal", { accountId, uploadId })
          .pipe(Effect.mapError(mapTraceConvexError))
        if (!collected) {
          return yield* Effect.fail(
            new TraceArchiveStoreError("Upload session not found.", 404, "not_found")
          )
        }
        const byIndex = new Map(collected.chunks.map((c) => [c.chunkIndex, c]))
        const parts: Array<string> = []
        for (let i = 0; i < collected.upload.totalChunks; i += 1) {
          const c = byIndex.get(i)
          if (!c) {
            return yield* Effect.fail(
              new TraceArchiveStoreError(
                `Missing upload chunk ${i} of ${collected.upload.totalChunks}.`,
                400,
                "missing_chunk"
              )
            )
          }
          parts.push(c.data)
        }
        const receipt = yield* ingestTrace(accountId, {
          rawAtif: parts.join(""),
          ...(collected.upload.sourceHarness !== undefined
            ? { source: collected.upload.sourceHarness }
            : {}),
          ...(collected.upload.externalSessionId !== undefined
            ? { externalSessionId: collected.upload.externalSessionId }
            : {}),
          ...(collected.upload.project !== undefined
            ? { project: collected.upload.project }
            : {}),
          ...(collected.upload.title !== undefined ? { title: collected.upload.title } : {}),
          tags: collected.upload.tags,
          ...(collected.upload.teamId !== undefined
            ? { teamId: collected.upload.teamId }
            : {}),
          ...(collected.upload.access !== undefined
            ? { access: collected.upload.access }
            : {}),
          ...(collected.upload.memberAccountIds !== undefined
            ? { memberAccountIds: collected.upload.memberAccountIds }
            : {}),
          expectedArtifactSha256: collected.upload.expectedSha256,
          ...(opts?.expectedStepsDigest !== undefined
            ? { expectedStepsDigest: opts.expectedStepsDigest }
            : {})
        })
        yield* client
          .mutation("traces:cleanupChunkUploadInternal", { accountId, uploadId })
          .pipe(Effect.ignore)
        return receipt
      }),
    listTraces: (accountId, filter) =>
      Effect.gen(function* () {
        const docs = yield* client
          .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
            accountId,
            ...(filter?.source !== undefined ? { sourceHarness: filter.source } : {}),
            ...(filter?.teamId !== undefined && filter.teamId.trim().length > 0
              ? { teamId: filter.teamId.trim() }
              : {}),
            limit: 500
          })
          .pipe(Effect.mapError(mapTraceConvexError))
        const limit = Math.min(200, Math.max(1, Math.floor(filter?.limit ?? 50)))
        const summaries = yield* Effect.forEach(docs, hydrateDocSummary, { concurrency: 16 })
        return summaries.filter((t) => matchesTraceListFilter(t, filter)).slice(0, limit)
      }),
    searchTraces: (accountId, input) =>
      Effect.gen(function* () {
        const query = input.query.trim()
        const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)))
        const docs = yield* client
          .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
            accountId,
            ...(input.source !== undefined ? { sourceHarness: input.source } : {}),
            ...(input.teamId !== undefined && input.teamId.trim().length > 0
              ? { teamId: input.teamId.trim() }
              : {}),
            limit: 500
          })
          .pipe(Effect.mapError(mapTraceConvexError))
        const tokens = query
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length > 0)
        const matchingDocs: Array<{
          readonly doc: ConvexAtifTraceDoc
          readonly summary: AtifTraceSummary
        }> = []
        for (const doc of docs) {
          const summary = yield* hydrateDocSummary(doc)
          if (
            !matchesTraceListFilter(summary, {
              source: input.source,
              project: input.project,
              teamId: input.teamId,
              model: input.model,
              tool: input.tool,
              tag: input.tag,
              ...(input.errorsOnly ? { hasErrors: true } : {})
            })
          ) {
            continue
          }
          if (tokens.length === 0) continue
          if (
            isVaultCryptoV2Envelope(doc.rawAtif) ||
            (doc.searchText.length === 0 && Boolean(doc.blobStorageId))
          ) {
            matchingDocs.push({ doc, summary })
            continue
          }
          const hay = `${summary.title}\n${doc.searchText}\n${doc.rawAtif ?? ""}`.toLowerCase()
          if (tokens.some((tok) => hay.includes(tok))) {
            matchingDocs.push({ doc, summary })
          }
        }
        const scored = yield* Effect.forEach(
          matchingDocs.slice(0, 60),
          ({ doc, summary }) =>
            fetchRawFromDoc(accountId, doc).pipe(
              Effect.map((raw) =>
                scoreAndExtractTraceMatches(summary, parseRawAtifToSteps(raw), query, {
                  maxMatches: input.maxMatchesPerTrace ?? 5,
                  errorsOnly: input.errorsOnly
                })
              ),
              Effect.catchIf(
                (err) => err.status !== 423,
                () => Effect.succeed(null)
              )
            ),
          { concurrency: 6 }
        )
        const hits = scored
          .filter((h): h is AtifTraceSearchHit => h !== null)
          .sort(
            (a, b) =>
              b.score - a.score ||
              b.trace.uploadedMs - a.trace.uploadedMs ||
              b.trace.id.localeCompare(a.trace.id)
          )
          .slice(0, limit)
        return { query, scanned: docs.length, hits }
      }),
    getTrace: (accountId, traceId) =>
      Effect.gen(function* () {
        const doc = yield* client
          .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
          .pipe(Effect.mapError(mapTraceConvexError))
        return doc ? yield* hydrateDocSummary(doc) : null
      }),
    getTraceRaw: (accountId, traceId) =>
      Effect.gen(function* () {
        const doc = yield* client
          .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
          .pipe(Effect.mapError(mapTraceConvexError))
        if (!doc) return null
        const rawAtif = yield* fetchRawFromDoc(accountId, doc)
        const trace = yield* hydrateDocSummary(doc).pipe(
          Effect.catch((err) =>
            !isVaultCryptoV2Envelope(doc.rawAtif ?? "") && err.status !== 423
              ? Effect.succeed(mapDocToSummaryRaw(doc))
              : Effect.fail(err)
          )
        )
        return { trace, rawAtif }
      }),
    getTraceSteps: (accountId, traceId, opts) =>
      Effect.gen(function* () {
        const doc = yield* client
          .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
          .pipe(Effect.mapError(mapTraceConvexError))
        if (!doc) return null
        const [trace, rawAtif] = yield* Effect.all([
          hydrateDocSummary(doc),
          fetchRawFromDoc(accountId, doc)
        ])
        const sliced = sliceAtifSteps(parseRawAtifToSteps(rawAtif), opts)
        return { trace, ...sliced }
      }),
    getTraceStats: (accountId, filter) =>
      Effect.gen(function* () {
        const docs = yield* client
          .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
            accountId,
            ...(filter?.source !== undefined ? { sourceHarness: filter.source } : {}),
            ...(filter?.teamId !== undefined && filter.teamId.trim().length > 0
              ? { teamId: filter.teamId.trim() }
              : {}),
            limit: 500
          })
          .pipe(Effect.mapError(mapTraceConvexError))
        const summaries = yield* Effect.forEach(docs, hydrateDocSummary, { concurrency: 16 })
        return aggregateAtifTraceStats(
          summaries.filter((t) =>
            matchesTraceListFilter(t, {
              source: filter?.source,
              project: filter?.project,
              teamId: filter?.teamId
            })
          )
        )
      }),
    deleteTrace: (accountId, traceId) =>
      client
        .mutation<{ readonly deleted: boolean }>("traces:deleteTraceInternal", {
          accountId,
          traceId
        })
        .pipe(Effect.mapError(mapTraceConvexError)),
    upgradeLegacyTracesToV2: (accountId, opts) =>
      upgradeConvexTracesToV2Helper({
        accountId,
        teamId: opts?.teamId,
        limit: opts?.limit,
        client,
        encryptionService,
        encryptAtRest,
        fetchRawFromDoc,
        hydrateDocSummary,
        uploadBlobToStorage
      }),
    getRawStoredTraceForInspection: (accountId, traceId) =>
      client
        .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
        .pipe(
          Effect.map((doc) =>
            doc
              ? {
                  rawAtif: doc.rawAtif ?? "",
                  title: doc.title,
                  ...(doc.cwd !== undefined ? { cwd: doc.cwd } : {}),
                  searchText: doc.searchText,
                  encrypted: Boolean(
                    isVaultCryptoV2Envelope(doc.rawAtif) || isVaultCryptoV2Envelope(doc.title)
                  ),
                  ...(doc.blobStorageId !== undefined
                    ? { blobStorageId: doc.blobStorageId }
                    : {}),
                  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
                  ...(doc.access !== undefined ? { access: doc.access } : {}),
                  ...(doc.memberAccountIds !== undefined
                    ? { memberAccountIds: [...doc.memberAccountIds] }
                    : {})
                }
              : null
          ),
          Effect.orElseSucceed(() => null)
        )
  }
}
