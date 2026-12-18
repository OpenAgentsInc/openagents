// Firm reason: 1 (Focused VaultCryptoV2 Cloud KMS / Team CMEK envelope encryption and team ACL helpers for TraceArchiveStore #14512, #14513).
import { Data, Effect } from "effect"
import {
  ATIF_V2_SCHEMA_VERSION,
  computeSha256Hex,
  detectAtifFormat,
  INLINE_ATIF_MAX_BYTES,
  MAX_ATIF_CHUNK_BYTES,
  MAX_ATIF_CHUNKS,
  MAX_ATIF_TRACE_BYTES,
  parseAndValidateAtif,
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
import type { ConvexAdminClientApi, ConvexAdminError } from "./ConvexAdminClient.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"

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

export const mapTraceConvexError = (err: ConvexAdminError): TraceArchiveStoreError => {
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

export const upgradeMemoryTracesToV2Helper = (params: {
  readonly accountId: string
  readonly entries: ReadonlyArray<StoredMemoryTrace>
  readonly limit?: number | undefined
  readonly encryptionService: EncryptionKeyServiceApi | null
  readonly encryptAtRest?: boolean | undefined
  readonly tracesById: Map<string, StoredMemoryTrace>
  readonly digestIndex: Map<string, string>
  readonly digestKey: (accountId: string, teamId: string | undefined, sha: string) => string
}): Effect.Effect<
  { readonly scanned: number; readonly upgraded: number; readonly alreadyV2: number },
  TraceArchiveStoreError
> =>
  Effect.gen(function*() {
    const owned = params.entries.filter((e) => e.summary.accountId === params.accountId)
    const capped = owned.slice(0, Math.min(500, Math.max(1, params.limit ?? 200)))
    let upgraded = 0
    let alreadyV2 = 0
    for (const entry of capped) {
      const raw = yield* decryptTraceField(
        params.encryptionService,
        entry.summary.accountId,
        entry.summary.id,
        "raw_atif",
        entry.rawAtif,
        entry.teamId
      )
      if (
        entry.summary.schemaVersion === ATIF_V2_SCHEMA_VERSION &&
        detectAtifFormat(raw) === "v2_trajectories"
      ) {
        alreadyV2 += 1
        continue
      }
      const parsedRes = parseAndValidateAtif(raw, {
        source: entry.summary.sourceHarness,
        externalSessionId: entry.summary.externalSessionId,
        project: entry.summary.project,
        tags: entry.summary.tags,
        skipSecretScan: true
      })
      if (!parsedRes.ok) continue
      const p = parsedRes.parsed
      const oldKey = params.digestKey(
        params.accountId,
        entry.teamId,
        entry.summary.artifactSha256
      )
      if (params.digestIndex.get(oldKey) === entry.summary.id) {
        params.digestIndex.delete(oldKey)
      }
      const encRaw = yield* encryptTraceField(
        params.encryptionService,
        params.encryptAtRest,
        params.accountId,
        entry.summary.id,
        "raw_atif",
        p.canonicalAtifJsonl,
        entry.teamId
      )
      const nextSummary: AtifTraceSummary = {
        ...entry.summary,
        schemaVersion: ATIF_V2_SCHEMA_VERSION,
        byteLength: p.byteLength,
        artifactSha256: p.artifactSha256,
        stepsDigest: p.stepsDigest,
        updatedMs: Date.now()
      }
      params.tracesById.set(entry.summary.id, {
        ...entry,
        summary: nextSummary,
        rawAtif: encRaw.value,
        steps: p.steps,
        encrypted: encRaw.encrypted
      })
      params.digestIndex.set(
        params.digestKey(params.accountId, entry.teamId, p.artifactSha256),
        entry.summary.id
      )
      upgraded += 1
    }
    return { scanned: capped.length, upgraded, alreadyV2 }
  })

export const upgradeConvexTracesToV2Helper = (params: {
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly limit?: number | undefined
  readonly client: ConvexAdminClientApi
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
