import { randomUUID } from "node:crypto"
import { Data, Context, Effect, Layer } from "effect"
import {
  aggregateAtifTraceStats,
  computeSha256Hex,
  INLINE_ATIF_MAX_BYTES,
  MAX_ATIF_CHUNK_BYTES,
  MAX_ATIF_CHUNKS,
  MAX_ATIF_TRACE_BYTES,
  normalizeAtifSource,
  parseAndValidateAtif,
  scoreAndExtractTraceMatches,
  sliceAtifSteps,
  type AtifStepSliceOptions,
  type AtifTraceSearchHit,
  type AtifTraceSource,
  type AtifTraceStats,
  type AtifTraceStepSummary,
  type AtifTraceSummary
} from "@openagentsinc/shared/atif-traces.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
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
}

const mapTraceCryptoError = (err: VaultCryptoError): TraceArchiveStoreError =>
  new TraceArchiveStoreError(err.message, err.status, err.reason, { cause: err })

const encryptTraceRawAtif = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined,
  accountId: string,
  traceId: string,
  rawAtif: string,
  teamId?: string | undefined
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, TraceArchiveStoreError> => {
  if (!encryptionService) {
    return Effect.succeed({ encrypted: false, value: rawAtif })
  }
  const cleanTeam = teamId?.trim() || undefined
  return encryptionService
    .encryptRecordString({
      tableName: "atifTraces",
      tenantScope: cleanTeam ? "team" : "account",
      tenantId: cleanTeam ?? accountId,
      recordId: traceId,
      plaintext: rawAtif,
      subPurpose: "raw_atif",
      ...(cleanTeam ? { teamId: cleanTeam } : {}),
      ...(encryptAtRest !== undefined ? { forceEncrypt: encryptAtRest } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, value: res.value })),
      Effect.mapError(mapTraceCryptoError)
    )
}

const decryptTraceRawAtif = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  traceId: string,
  storedRawAtif: string,
  teamId?: string | undefined
): Effect.Effect<string, TraceArchiveStoreError> => {
  if (!isVaultCryptoV2Envelope(storedRawAtif)) {
    return Effect.succeed(storedRawAtif)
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
      stored: storedRawAtif,
      subPurpose: "raw_atif",
      ...(cleanTeam ? { teamId: cleanTeam } : {})
    })
    .pipe(Effect.mapError(mapTraceCryptoError))
}

export interface IngestTraceInput {
  readonly rawAtif: string
  readonly source?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly teamId?: string | undefined
  readonly expectedStepsDigest?: string | undefined
  readonly expectedArtifactSha256?: string | undefined
  readonly nowMs?: number | undefined
}

export interface IngestTraceReceipt {
  readonly created: boolean
  readonly trace: AtifTraceSummary
}

export interface StartChunkedTraceUploadInput {
  readonly totalChunks: number
  readonly totalBytes: number
  readonly sha256: string
  readonly source?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly teamId?: string | undefined
  readonly nowMs?: number | undefined
}

export interface StartChunkedTraceUploadReceipt {
  readonly uploadId: string
  readonly maxChunkBytes: number
  readonly totalChunks: number
}

export interface ListTracesFilter {
  readonly source?: AtifTraceSource | undefined
  readonly project?: string | undefined
  readonly model?: string | undefined
  readonly tool?: string | undefined
  readonly tag?: string | undefined
  readonly hasErrors?: boolean | undefined
  readonly sinceMs?: number | undefined
  readonly untilMs?: number | undefined
  readonly limit?: number | undefined
}

export interface SearchTracesInput {
  readonly query: string
  readonly source?: AtifTraceSource | undefined
  readonly project?: string | undefined
  readonly model?: string | undefined
  readonly tool?: string | undefined
  readonly tag?: string | undefined
  readonly errorsOnly?: boolean | undefined
  readonly limit?: number | undefined
  readonly maxMatchesPerTrace?: number | undefined
}

export interface TraceStepsPage {
  readonly trace: AtifTraceSummary
  readonly totalSteps: number
  readonly matchedSteps: number
  readonly offset: number
  readonly limit: number
  readonly steps: ReadonlyArray<AtifTraceStepSummary>
}

export interface TraceArchiveStoreApi {
  readonly mode: "convex" | "memory"
  readonly ingestTrace: (
    accountId: string,
    input: IngestTraceInput
  ) => Effect.Effect<IngestTraceReceipt, TraceArchiveStoreError>
  readonly checkDigests: (
    accountId: string,
    digests: ReadonlyArray<string>
  ) => Effect.Effect<Readonly<Record<string, string>>, TraceArchiveStoreError>
  readonly startChunkedUpload: (
    accountId: string,
    input: StartChunkedTraceUploadInput
  ) => Effect.Effect<StartChunkedTraceUploadReceipt, TraceArchiveStoreError>
  readonly putUploadChunk: (
    accountId: string,
    uploadId: string,
    chunkIndex: number,
    data: string,
    expectedChunkSha256?: string | undefined
  ) => Effect.Effect<{ readonly ok: true; readonly chunkIndex: number; readonly sha256: string }, TraceArchiveStoreError>
  readonly completeChunkedUpload: (
    accountId: string,
    uploadId: string,
    opts?: { readonly expectedStepsDigest?: string | undefined }
  ) => Effect.Effect<IngestTraceReceipt, TraceArchiveStoreError>
  readonly listTraces: (
    accountId: string,
    filter?: ListTracesFilter
  ) => Effect.Effect<ReadonlyArray<AtifTraceSummary>, TraceArchiveStoreError>
  readonly searchTraces: (
    accountId: string,
    input: SearchTracesInput
  ) => Effect.Effect<
    {
      readonly query: string
      readonly scanned: number
      readonly hits: ReadonlyArray<AtifTraceSearchHit>
    },
    TraceArchiveStoreError
  >
  readonly getTrace: (
    accountId: string,
    traceId: string
  ) => Effect.Effect<AtifTraceSummary | null, TraceArchiveStoreError>
  readonly getTraceRaw: (
    accountId: string,
    traceId: string
  ) => Effect.Effect<{ readonly trace: AtifTraceSummary; readonly rawAtif: string } | null, TraceArchiveStoreError>
  readonly getTraceSteps: (
    accountId: string,
    traceId: string,
    opts?: AtifStepSliceOptions
  ) => Effect.Effect<TraceStepsPage | null, TraceArchiveStoreError>
  readonly getTraceStats: (
    accountId: string,
    filter?: { readonly source?: AtifTraceSource | undefined; readonly project?: string | undefined }
  ) => Effect.Effect<AtifTraceStats, TraceArchiveStoreError>
  readonly deleteTrace: (
    accountId: string,
    traceId: string
  ) => Effect.Effect<{ readonly deleted: boolean }, TraceArchiveStoreError>
  readonly getRawStoredTraceForInspection?: (
    accountId: string,
    traceId: string
  ) => Effect.Effect<{
    readonly rawAtif: string
    readonly searchText: string
    readonly encrypted: boolean
    readonly teamId?: string | undefined
  } | null>
}

interface ConvexAtifTraceDoc {
  readonly traceId: string
  readonly accountId: string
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

interface ConvexChunkUploadDoc {
  readonly uploadId: string
  readonly accountId: string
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

interface StoredMemoryTrace {
  readonly summary: AtifTraceSummary
  readonly searchText: string
  readonly rawAtif: string
  readonly steps?: ReadonlyArray<AtifTraceStepSummary> | undefined
  readonly encrypted?: boolean | undefined
  readonly teamId?: string | undefined
}

interface MemoryChunkUpload {
  readonly uploadId: string
  readonly accountId: string
  readonly sourceHarness?: AtifTraceSource | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly teamId?: string | undefined
  readonly totalChunks: number
  readonly totalBytes: number
  readonly expectedSha256: string
  readonly chunks: Map<number, { readonly sha256: string; readonly data: string; readonly byteLength: number }>
  readonly createdMs: number
}

const mapDocToSummary = (doc: ConvexAtifTraceDoc): AtifTraceSummary => ({
  id: doc.traceId,
  accountId: doc.accountId,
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

const matchesListFilter = (trace: AtifTraceSummary, filter?: ListTracesFilter): boolean => {
  if (!filter) return true
  if (filter.source && trace.sourceHarness !== filter.source) return false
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

const mapConvexError = (err: ConvexAdminError): TraceArchiveStoreError => {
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

const makeTraceId = (): string => `trc_${randomUUID().replace(/-/g, "")}`
const makeUploadId = (): string => `upl_${randomUUID().replace(/-/g, "")}`

const validateStartChunked = (
  input: StartChunkedTraceUploadInput
): TraceArchiveStoreError | null => {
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

const validatePutChunk = (
  chunkIndex: number,
  data: string,
  expectedChunkSha256?: string | undefined
): { readonly ok: true; readonly sha256: string; readonly byteLength: number } | { readonly ok: false; readonly err: TraceArchiveStoreError } => {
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

const parseRawToSteps = (rawAtif: string): ReadonlyArray<AtifTraceStepSummary> => {
  const res = parseAndValidateAtif(rawAtif, { skipSecretScan: true })
  return res.ok ? res.parsed.steps : []
}

export class TraceArchiveStore extends Context.Service<
  TraceArchiveStore,
  TraceArchiveStoreApi
>()("openagents/TraceArchiveStore") {
  static readonly makeMemory = (options?: TraceArchiveStoreOptions): TraceArchiveStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    const byAccount = new Map<string, Map<string, StoredMemoryTrace>>()
    const digestIndex = new Map<string, Map<string, string>>()
    const uploads = new Map<string, MemoryChunkUpload>()

    const accountMap = (accountId: string) => {
      let m = byAccount.get(accountId)
      if (!m) {
        m = new Map()
        byAccount.set(accountId, m)
      }
      return m
    }

    const accountDigests = (accountId: string) => {
      let m = digestIndex.get(accountId)
      if (!m) {
        m = new Map()
        digestIndex.set(accountId, m)
      }
      return m
    }

    const resolveEntrySteps = (
      accountId: string,
      entry: StoredMemoryTrace
    ): Effect.Effect<ReadonlyArray<AtifTraceStepSummary>, TraceArchiveStoreError> => {
      if (entry.steps !== undefined && !isVaultCryptoV2Envelope(entry.rawAtif)) {
        return Effect.succeed(entry.steps)
      }
      return decryptTraceRawAtif(
        encryptionService,
        accountId,
        entry.summary.id,
        entry.rawAtif,
        entry.teamId
      ).pipe(Effect.map(parseRawToSteps))
    }

    const ingestTrace = (
      accountId: string,
      input: IngestTraceInput
    ): Effect.Effect<IngestTraceReceipt, TraceArchiveStoreError> =>
      Effect.gen(function*() {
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
        const traces = accountMap(accountId)
        const digests = accountDigests(accountId)
        const existingId = digests.get(p.artifactSha256)
        if (existingId) {
          const existing = traces.get(existingId)
          if (existing) {
            return { created: false, trace: existing.summary }
          }
        }
        const now = input.nowMs ?? Date.now()
        const id = makeTraceId()
        const cleanTeam = input.teamId?.trim() || undefined
        const enc = yield* encryptTraceRawAtif(
          encryptionService,
          encryptAtRest,
          accountId,
          id,
          p.canonicalAtifJsonl,
          cleanTeam
        )
        const summary: AtifTraceSummary = {
          id,
          accountId,
          schemaVersion: p.schemaVersion,
          trajectoryId: p.trajectoryId,
          externalSessionId: p.externalSessionId,
          sourceHarness: p.sourceHarness,
          title: p.title,
          project: p.project,
          ...(p.cwd !== undefined ? { cwd: p.cwd } : {}),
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
          uploadedMs: now,
          updatedMs: now
        }
        traces.set(id, {
          summary,
          searchText: enc.encrypted ? "" : p.searchText,
          rawAtif: enc.value,
          ...(enc.encrypted ? {} : { steps: p.steps }),
          encrypted: enc.encrypted,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {})
        })
        digests.set(p.artifactSha256, id)
        return { created: true, trace: summary }
      })

    return TraceArchiveStore.of({
      mode: "memory",
      ingestTrace,

      checkDigests: (accountId, digests) =>
        Effect.sync(() => {
          const dmap = accountDigests(accountId)
          const existing: Record<string, string> = {}
          for (const d of digests.slice(0, 200)) {
            const clean = d.trim().toLowerCase()
            const id = dmap.get(clean)
            if (id) existing[clean] = id
          }
          return existing
        }),

      startChunkedUpload: (accountId, input) =>
        Effect.suspend(() => {
          const err = validateStartChunked(input)
          if (err) return Effect.fail(err)
          const uploadId = makeUploadId()
          const sourceHarness =
            input.source !== undefined ? normalizeAtifSource(input.source) : undefined
          uploads.set(uploadId, {
            uploadId,
            accountId,
            ...(sourceHarness !== undefined ? { sourceHarness } : {}),
            ...(input.externalSessionId !== undefined
              ? { externalSessionId: input.externalSessionId }
              : {}),
            ...(input.project !== undefined ? { project: input.project } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            tags: input.tags ? [...input.tags] : [],
            ...(input.teamId !== undefined && input.teamId.trim().length > 0
              ? { teamId: input.teamId.trim() }
              : {}),
            totalChunks: input.totalChunks,
            totalBytes: input.totalBytes,
            expectedSha256: input.sha256.trim().toLowerCase(),
            chunks: new Map(),
            createdMs: input.nowMs ?? Date.now()
          })
          return Effect.succeed({
            uploadId,
            maxChunkBytes: MAX_ATIF_CHUNK_BYTES,
            totalChunks: input.totalChunks
          })
        }),

      putUploadChunk: (accountId, uploadId, chunkIndex, data, expectedChunkSha256) =>
        Effect.suspend(() => {
          const session = uploads.get(uploadId)
          if (!session || session.accountId !== accountId) {
            return Effect.fail(new TraceArchiveStoreError("Upload session not found.", 404, "not_found"))
          }
          if (chunkIndex < 0 || chunkIndex >= session.totalChunks) {
            return Effect.fail(
              new TraceArchiveStoreError(
                `chunkIndex ${chunkIndex} out of range 0..${session.totalChunks - 1}.`,
                400,
                "invalid_chunk_index"
              )
            )
          }
          const checked = validatePutChunk(chunkIndex, data, expectedChunkSha256)
          if (!checked.ok) return Effect.fail(checked.err)
          session.chunks.set(chunkIndex, {
            sha256: checked.sha256,
            data,
            byteLength: checked.byteLength
          })
          return Effect.succeed({ ok: true as const, chunkIndex, sha256: checked.sha256 })
        }),

      completeChunkedUpload: (accountId, uploadId, opts) =>
        Effect.gen(function*() {
          const session = uploads.get(uploadId)
          if (!session || session.accountId !== accountId) {
            return yield* Effect.fail(
              new TraceArchiveStoreError("Upload session not found.", 404, "not_found")
            )
          }
          const parts: Array<string> = []
          for (let i = 0; i < session.totalChunks; i++) {
            const chunk = session.chunks.get(i)
            if (!chunk) {
              return yield* Effect.fail(
                new TraceArchiveStoreError(
                  `Missing upload chunk ${i} of ${session.totalChunks}.`,
                  400,
                  "missing_chunk"
                )
              )
            }
            parts.push(chunk.data)
          }
          const assembled = parts.join("")
          const receipt = yield* ingestTrace(accountId, {
            rawAtif: assembled,
            ...(session.sourceHarness !== undefined ? { source: session.sourceHarness } : {}),
            ...(session.externalSessionId !== undefined
              ? { externalSessionId: session.externalSessionId }
              : {}),
            ...(session.project !== undefined ? { project: session.project } : {}),
            ...(session.title !== undefined ? { title: session.title } : {}),
            tags: session.tags,
            ...(session.teamId !== undefined ? { teamId: session.teamId } : {}),
            expectedArtifactSha256: session.expectedSha256,
            ...(opts?.expectedStepsDigest !== undefined
              ? { expectedStepsDigest: opts.expectedStepsDigest }
              : {})
          })
          uploads.delete(uploadId)
          return receipt
        }),

      listTraces: (accountId, filter) =>
        Effect.sync(() => {
          const limit = Math.min(200, Math.max(1, Math.floor(filter?.limit ?? 50)))
          const all = Array.from(accountMap(accountId).values())
            .map((e) => e.summary)
            .filter((t) => matchesListFilter(t, filter))
            .sort((a, b) => b.uploadedMs - a.uploadedMs || b.id.localeCompare(a.id))
          return all.slice(0, limit)
        }),

      searchTraces: (accountId, input) =>
        Effect.gen(function*() {
          const q = input.query.trim()
          const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)))
          const candidates = Array.from(accountMap(accountId).values()).filter((e) =>
            matchesListFilter(e.summary, {
              source: input.source,
              project: input.project,
              model: input.model,
              tool: input.tool,
              tag: input.tag,
              ...(input.errorsOnly ? { hasErrors: true } : {})
            })
          )
          const hits: Array<AtifTraceSearchHit> = []
          for (const entry of candidates) {
            const steps = yield* resolveEntrySteps(accountId, entry)
            const hit = scoreAndExtractTraceMatches(entry.summary, steps, q, {
              maxMatches: input.maxMatchesPerTrace ?? 5,
              errorsOnly: input.errorsOnly
            })
            if (hit) hits.push(hit)
          }
          hits.sort(
            (a, b) =>
              b.score - a.score ||
              b.trace.uploadedMs - a.trace.uploadedMs ||
              b.trace.id.localeCompare(a.trace.id)
          )
          return {
            query: q,
            scanned: candidates.length,
            hits: hits.slice(0, limit)
          }
        }),

      getTrace: (accountId, traceId) =>
        Effect.sync(() => accountMap(accountId).get(traceId)?.summary ?? null),

      getTraceRaw: (accountId, traceId) =>
        Effect.gen(function*() {
          const entry = accountMap(accountId).get(traceId)
          if (!entry) return null
          const rawAtif = yield* decryptTraceRawAtif(
            encryptionService,
            accountId,
            traceId,
            entry.rawAtif,
            entry.teamId
          )
          return { trace: entry.summary, rawAtif }
        }),

      getTraceSteps: (accountId, traceId, opts) =>
        Effect.gen(function*() {
          const entry = accountMap(accountId).get(traceId)
          if (!entry) return null
          const steps = yield* resolveEntrySteps(accountId, entry)
          const sliced = sliceAtifSteps(steps, opts)
          return {
            trace: entry.summary,
            ...sliced
          }
        }),

      getTraceStats: (accountId, filter) =>
        Effect.sync(() => {
          const entries = Array.from(accountMap(accountId).values()).filter((e) =>
            matchesListFilter(e.summary, {
              source: filter?.source,
              project: filter?.project
            })
          )
          return aggregateAtifTraceStats(
            entries.map((e) => e.summary),
            entries.map((e) => e.steps ?? [])
          )
        }),

      deleteTrace: (accountId, traceId) =>
        Effect.sync(() => {
          const traces = accountMap(accountId)
          const existing = traces.get(traceId)
          if (!existing) return { deleted: false }
          traces.delete(traceId)
          const dmap = accountDigests(accountId)
          if (dmap.get(existing.summary.artifactSha256) === traceId) {
            dmap.delete(existing.summary.artifactSha256)
          }
          return { deleted: true }
        }),

      getRawStoredTraceForInspection: (accountId, traceId) =>
        Effect.sync(() => {
          const entry = accountMap(accountId).get(traceId)
          if (!entry) return null
          return {
            rawAtif: entry.rawAtif,
            searchText: entry.searchText,
            encrypted: Boolean(entry.encrypted || isVaultCryptoV2Envelope(entry.rawAtif)),
            ...(entry.teamId !== undefined ? { teamId: entry.teamId } : {})
          }
        })
    })
  }

  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: TraceArchiveStoreOptions
  ): TraceArchiveStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    const traceTeamById = new Map<string, string>()
    const uploadTeamById = new Map<string, string>()

    const fetchRawFromDoc = (
      accountId: string,
      doc: ConvexAtifTraceDoc
    ): Effect.Effect<string, TraceArchiveStoreError> => {
      const teamId = traceTeamById.get(doc.traceId)
      if (doc.rawAtif !== undefined) {
        return decryptTraceRawAtif(encryptionService, accountId, doc.traceId, doc.rawAtif, teamId)
      }
      if (!doc.blobStorageId) {
        return Effect.fail(
          new TraceArchiveStoreError("Archived ATIF trace payload is unavailable.", 500, "missing_blob")
        )
      }
      return Effect.gen(function*() {
        const url = yield* client
          .query<string | null>("traces:getTraceBlobUrlInternal", {
            accountId,
            storageId: doc.blobStorageId
          })
          .pipe(Effect.mapError(mapConvexError))
        if (!url) {
          return yield* Effect.fail(
            new TraceArchiveStoreError("Archived ATIF blob was not found in storage.", 404, "blob_not_found")
          )
        }
        const storedText = yield* Effect.tryPromise({
          try: async () => {
            const res = await fetch(url)
            if (!res.ok) {
              throw new TraceArchiveStoreError(
                `Failed to fetch ATIF blob (HTTP ${res.status}).`,
                502,
                "blob_fetch_failed"
              )
            }
            return await res.text()
          },
          catch: (err) =>
            err instanceof TraceArchiveStoreError
              ? err
              : new TraceArchiveStoreError(`Failed to fetch ATIF blob: ${String(err)}`, 502, "blob_fetch_failed")
        })
        return yield* decryptTraceRawAtif(
          encryptionService,
          accountId,
          doc.traceId,
          storedText,
          teamId
        )
      })
    }

    const uploadBlobToStorage = (
      accountId: string,
      rawAtif: string
    ): Effect.Effect<string, TraceArchiveStoreError> =>
      Effect.gen(function*() {
        const uploadUrl = yield* client
          .mutation<string>("traces:generateTraceUploadUrlInternal", { accountId })
          .pipe(Effect.mapError(mapConvexError))
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await fetch(uploadUrl, {
              method: "POST",
              headers: { "content-type": "application/jsonl; charset=utf-8" },
              body: Buffer.from(rawAtif, "utf8")
            })
            if (!res.ok) {
              throw new TraceArchiveStoreError(
                `ATIF blob upload failed (HTTP ${res.status}).`,
                res.status >= 400 && res.status < 600 ? res.status : 502,
                "blob_upload_failed"
              )
            }
            const json = (await res.json()) as Record<string, unknown>
            const storageId = typeof json["storageId"] === "string" ? json["storageId"].trim() : ""
            if (storageId.length === 0) {
              throw new TraceArchiveStoreError("Storage did not return storageId.", 502, "blob_upload_failed")
            }
            return storageId
          },
          catch: (err) =>
            err instanceof TraceArchiveStoreError
              ? err
              : new TraceArchiveStoreError(`ATIF blob upload failed: ${String(err)}`, 502, "blob_upload_failed")
        })
      })

    const ingestTrace = (
      accountId: string,
      input: IngestTraceInput
    ): Effect.Effect<IngestTraceReceipt, TraceArchiveStoreError> =>
      Effect.gen(function*() {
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

        // Fast idempotency check before uploading large blobs to _storage.
        const existingMatches = yield* client
          .query<ReadonlyArray<{ readonly artifactSha256: string; readonly traceId: string }>>(
            "traces:checkDigestsInternal",
            { accountId, digests: [p.artifactSha256] }
          )
          .pipe(Effect.mapError(mapConvexError))
        if (existingMatches.length > 0) {
          const existingDoc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", {
              accountId,
              traceId: existingMatches[0]!.traceId
            })
            .pipe(Effect.mapError(mapConvexError))
          if (existingDoc) {
            return { created: false, trace: mapDocToSummary(existingDoc) }
          }
        }

        const traceId = makeTraceId()
        const cleanTeam = input.teamId?.trim() || undefined
        const enc = yield* encryptTraceRawAtif(
          encryptionService,
          encryptAtRest,
          accountId,
          traceId,
          p.canonicalAtifJsonl,
          cleanTeam
        )
        if (cleanTeam) {
          traceTeamById.set(traceId, cleanTeam)
        }

        let rawAtifInline: string | undefined
        let blobStorageId: string | undefined
        if (Buffer.byteLength(enc.value, "utf8") <= INLINE_ATIF_MAX_BYTES) {
          rawAtifInline = enc.value
        } else {
          blobStorageId = yield* uploadBlobToStorage(accountId, enc.value)
        }

        const res = yield* client
          .mutation<{ readonly created: boolean; readonly doc: ConvexAtifTraceDoc }>(
            "traces:upsertTraceInternal",
            {
              accountId,
              traceId,
              schemaVersion: p.schemaVersion,
              trajectoryId: p.trajectoryId,
              externalSessionId: p.externalSessionId,
              sourceHarness: p.sourceHarness,
              title: p.title,
              project: p.project,
              ...(p.cwd !== undefined ? { cwd: p.cwd } : {}),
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
              searchText: enc.encrypted ? "" : p.searchText,
              ...(rawAtifInline !== undefined ? { rawAtif: rawAtifInline } : {}),
              ...(blobStorageId !== undefined ? { blobStorageId } : {}),
              ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
            }
          )
          .pipe(Effect.mapError(mapConvexError))

        return {
          created: res.created,
          trace: mapDocToSummary(res.doc)
        }
      })

    return TraceArchiveStore.of({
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
            Effect.mapError(mapConvexError)
          ),

      startChunkedUpload: (accountId, input) =>
        Effect.gen(function*() {
          const err = validateStartChunked(input)
          if (err) return yield* Effect.fail(err)
          const uploadId = makeUploadId()
          if (input.teamId && input.teamId.trim().length > 0) {
            uploadTeamById.set(uploadId, input.teamId.trim())
          }
          const sourceHarness =
            input.source !== undefined ? normalizeAtifSource(input.source) : undefined
          yield* client
            .mutation<ConvexChunkUploadDoc>("traces:startChunkUploadInternal", {
              accountId,
              uploadId,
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
            .pipe(Effect.mapError(mapConvexError))
          return {
            uploadId,
            maxChunkBytes: MAX_ATIF_CHUNK_BYTES,
            totalChunks: input.totalChunks
          }
        }),

      putUploadChunk: (accountId, uploadId, chunkIndex, data, expectedChunkSha256) =>
        Effect.gen(function*() {
          const checked = validatePutChunk(chunkIndex, data, expectedChunkSha256)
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
            .pipe(Effect.mapError(mapConvexError))
          return { ok: true as const, chunkIndex, sha256: checked.sha256 }
        }),

      completeChunkedUpload: (accountId, uploadId, opts) =>
        Effect.gen(function*() {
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
            .pipe(Effect.mapError(mapConvexError))
          if (!collected) {
            return yield* Effect.fail(
              new TraceArchiveStoreError("Upload session not found.", 404, "not_found")
            )
          }
          const byIndex = new Map(collected.chunks.map((c) => [c.chunkIndex, c]))
          const parts: Array<string> = []
          for (let i = 0; i < collected.upload.totalChunks; i++) {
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
          const assembled = parts.join("")
          const uploadTeamId = uploadTeamById.get(uploadId)
          const receipt = yield* ingestTrace(accountId, {
            rawAtif: assembled,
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
            ...(uploadTeamId !== undefined ? { teamId: uploadTeamId } : {}),
            expectedArtifactSha256: collected.upload.expectedSha256,
            ...(opts?.expectedStepsDigest !== undefined
              ? { expectedStepsDigest: opts.expectedStepsDigest }
              : {})
          })
          uploadTeamById.delete(uploadId)
          yield* client
            .mutation("traces:cleanupChunkUploadInternal", { accountId, uploadId })
            .pipe(Effect.ignore)
          return receipt
        }),

      listTraces: (accountId, filter) =>
        client
          .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
            accountId,
            ...(filter?.source !== undefined ? { sourceHarness: filter.source } : {}),
            limit: 500
          })
          .pipe(
            Effect.map((docs) => {
              const limit = Math.min(200, Math.max(1, Math.floor(filter?.limit ?? 50)))
              return docs
                .map(mapDocToSummary)
                .filter((t) => matchesListFilter(t, filter))
                .slice(0, limit)
            }),
            Effect.mapError(mapConvexError)
          ),

      searchTraces: (accountId, input) =>
        Effect.gen(function*() {
          const q = input.query.trim()
          const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)))
          const docs = yield* client
            .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
              accountId,
              ...(input.source !== undefined ? { sourceHarness: input.source } : {}),
              limit: 500
            })
            .pipe(Effect.mapError(mapConvexError))

          const tokens = q
            .toLowerCase()
            .split(/\s+/)
            .filter((t) => t.length > 0)

          const matchingDocs = docs.filter((doc) => {
            const summary = mapDocToSummary(doc)
            if (
              !matchesListFilter(summary, {
                source: input.source,
                project: input.project,
                model: input.model,
                tool: input.tool,
                tag: input.tag,
                ...(input.errorsOnly ? { hasErrors: true } : {})
              })
            ) {
              return false
            }
            if (tokens.length === 0) return false
            // Encrypted traces store oa_v2: ciphertext and empty searchText, so include them
            // for authenticated decryption before scoring.
            if (isVaultCryptoV2Envelope(doc.rawAtif) || (doc.searchText.length === 0 && Boolean(doc.blobStorageId))) {
              return true
            }
            // Pre-filter against searchText + inline rawAtif if available; for blob-backed
            // docs check searchText first (avoiding unnecessary blob downloads).
            const hay = `${doc.searchText}\n${doc.rawAtif ?? ""}`.toLowerCase()
            return tokens.some((tok) => hay.includes(tok))
          })

          // Hydrate top candidate docs (up to 60) to extract exact step matches & snippets.
          const toHydrate = matchingDocs.slice(0, 60)
          const scored = yield* Effect.forEach(
            toHydrate,
            (doc) =>
              fetchRawFromDoc(accountId, doc).pipe(
                Effect.map((raw) =>
                  scoreAndExtractTraceMatches(mapDocToSummary(doc), parseRawToSteps(raw), q, {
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

          return {
            query: q,
            scanned: docs.length,
            hits
          }
        }),

      getTrace: (accountId, traceId) =>
        client
          .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
          .pipe(
            Effect.map((doc) => (doc ? mapDocToSummary(doc) : null)),
            Effect.mapError(mapConvexError)
          ),

      getTraceRaw: (accountId, traceId) =>
        Effect.gen(function*() {
          const doc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
            .pipe(Effect.mapError(mapConvexError))
          if (!doc) return null
          const rawAtif = yield* fetchRawFromDoc(accountId, doc)
          return { trace: mapDocToSummary(doc), rawAtif }
        }),

      getTraceSteps: (accountId, traceId, opts) =>
        Effect.gen(function*() {
          const doc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
            .pipe(Effect.mapError(mapConvexError))
          if (!doc) return null
          const rawAtif = yield* fetchRawFromDoc(accountId, doc)
          const steps = parseRawToSteps(rawAtif)
          const sliced = sliceAtifSteps(steps, opts)
          return {
            trace: mapDocToSummary(doc),
            ...sliced
          }
        }),

      getTraceStats: (accountId, filter) =>
        client
          .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
            accountId,
            ...(filter?.source !== undefined ? { sourceHarness: filter.source } : {}),
            limit: 500
          })
          .pipe(
            Effect.map((docs) => {
              const filtered = docs
                .map(mapDocToSummary)
                .filter((t) =>
                  matchesListFilter(t, {
                    source: filter?.source,
                    project: filter?.project
                  })
                )
              return aggregateAtifTraceStats(filtered)
            }),
            Effect.mapError(mapConvexError)
          ),

      deleteTrace: (accountId, traceId) =>
        client
          .mutation<{ readonly deleted: boolean }>("traces:deleteTraceInternal", {
            accountId,
            traceId
          })
          .pipe(Effect.mapError(mapConvexError))
    })
  }

  static readonly layerMemory = Layer.effect(
    TraceArchiveStore,
    Effect.gen(function*() {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      return TraceArchiveStore.makeMemory({
        encryptionService: ctxEnc._tag === "Some" ? ctxEnc.value : null
      })
    })
  )

  static readonly layerConvex = (
    config: ConvexAdminClientConfig,
    options?: TraceArchiveStoreOptions
  ) =>
    Layer.effect(
      TraceArchiveStore,
      Effect.gen(function*() {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return TraceArchiveStore.makeConvex(ConvexAdminClient.make(config), {
          ...options,
          encryptionService:
            options?.encryptionService !== undefined
              ? options.encryptionService
              : ctxEnc._tag === "Some"
                ? ctxEnc.value
                : null
        })
      })
    )

  static readonly layerFromEnv = Layer.effect(
    TraceArchiveStore,
    Effect.gen(function*() {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      const encryptionService = ctxEnc._tag === "Some" ? ctxEnc.value : null
      const convexEnv = resolveConvexAdminEnv()
      if (convexEnv) {
        return TraceArchiveStore.makeConvex(ConvexAdminClient.make(convexEnv), {
          encryptionService
        })
      }
      return TraceArchiveStore.makeMemory({ encryptionService })
    })
  )
}
