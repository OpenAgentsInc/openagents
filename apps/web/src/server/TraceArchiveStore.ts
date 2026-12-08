import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  aggregateAtifTraceStats,
  INLINE_ATIF_MAX_BYTES,
  MAX_ATIF_CHUNK_BYTES,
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
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import {
  canListMemoryTrace,
  checkMemoryTracePermission,
  decryptTraceField,
  decryptTraceSummaryFields,
  encryptTraceField,
  mapTraceConvexError as mapConvexError,
  matchesTraceListFilter as matchesListFilter,
  normalizeTraceAcl,
  parseRawAtifToSteps as parseRawToSteps,
  TraceArchiveStoreError,
  type TraceArchiveStoreOptions,
  validatePutTraceChunk as validatePutChunk,
  validateStartChunkedTraceUpload as validateStartChunked
} from "./traceArchiveCrypto.ts"

export { TraceArchiveStoreError, type TraceArchiveStoreOptions }

export interface IngestTraceInput {
  readonly rawAtif: string
  readonly source?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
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
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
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
  readonly teamId?: string | undefined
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
  readonly teamId?: string | undefined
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
    filter?: {
      readonly source?: AtifTraceSource | undefined
      readonly project?: string | undefined
      readonly teamId?: string | undefined
    }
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
    readonly title: string
    readonly cwd?: string | undefined
    readonly searchText: string
    readonly encrypted: boolean
    readonly teamId?: string | undefined
    readonly access?: ConversationAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
  } | null>
}

interface ConvexAtifTraceDoc {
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

interface ConvexChunkUploadDoc {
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

interface StoredMemoryTrace {
  readonly summary: AtifTraceSummary
  readonly storedTitle: string
  readonly storedCwd?: string | undefined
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
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly totalChunks: number
  readonly totalBytes: number
  readonly expectedSha256: string
  readonly chunks: Map<number, { readonly sha256: string; readonly data: string; readonly byteLength: number }>
  readonly createdMs: number
}

const mapDocToSummaryRaw = (doc: ConvexAtifTraceDoc): AtifTraceSummary => ({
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

const makeTraceId = (): string => `trc_${randomUUID().replace(/-/g, "")}`
const makeUploadId = (): string => `upl_${randomUUID().replace(/-/g, "")}`

export class TraceArchiveStore extends Context.Service<
  TraceArchiveStore,
  TraceArchiveStoreApi
>()("openagents/TraceArchiveStore") {
  static readonly makeMemory = (options?: TraceArchiveStoreOptions): TraceArchiveStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    const tracesById = new Map<string, StoredMemoryTrace>()
    const digestIndex = new Map<string, string>()
    const uploads = new Map<string, MemoryChunkUpload>()

    const digestKey = (accountId: string, teamId: string | undefined, sha: string) =>
      `${accountId}\0${teamId ?? ""}\0${sha}`

    const hydrateEntrySummary = (
      entry: StoredMemoryTrace
    ): Effect.Effect<AtifTraceSummary, TraceArchiveStoreError> =>
      decryptTraceSummaryFields(encryptionService, {
        ...entry.summary,
        title: entry.storedTitle,
        ...(entry.storedCwd !== undefined ? { cwd: entry.storedCwd } : {})
      })

    const resolveEntrySteps = (
      entry: StoredMemoryTrace
    ): Effect.Effect<ReadonlyArray<AtifTraceStepSummary>, TraceArchiveStoreError> => {
      if (entry.steps !== undefined && !isVaultCryptoV2Envelope(entry.rawAtif)) {
        return Effect.succeed(entry.steps)
      }
      return decryptTraceField(
        encryptionService,
        entry.summary.accountId,
        entry.summary.id,
        "raw_atif",
        entry.rawAtif,
        entry.teamId
      ).pipe(Effect.map(parseRawToSteps))
    }

    const findAccessibleEntry = (
      accountId: string,
      traceId: string,
      requireWrite = false
    ): StoredMemoryTrace | null => {
      const entry = tracesById.get(traceId)
      if (!entry) return null
      return checkMemoryTracePermission(entry.summary, accountId, requireWrite, options)
        ? entry
        : null
    }

    const listAccessibleEntries = (
      accountId: string,
      targetTeamId?: string | undefined
    ): ReadonlyArray<StoredMemoryTrace> => {
      const cleanTeam = (targetTeamId ?? "").trim()
      const out: Array<StoredMemoryTrace> = []
      for (const entry of tracesById.values()) {
        if (cleanTeam.length > 0) {
          if (entry.summary.teamId !== cleanTeam) continue
          if (!canListMemoryTrace(entry.summary, accountId, options)) continue
        } else {
          if (entry.summary.accountId !== accountId) continue
        }
        out.push(entry)
      }
      return out
    }

    const ingestTrace = (
      accountId: string,
      input: IngestTraceInput
    ): Effect.Effect<IngestTraceReceipt, TraceArchiveStoreError> =>
      Effect.gen(function*() {
        const cleanTeam = input.teamId?.trim() || undefined
        if (cleanTeam !== undefined && options?.resolveTeamRole) {
          const role = options.resolveTeamRole(accountId, cleanTeam)
          if (role === null || role === "viewer") {
            return yield* Effect.fail(
              new TraceArchiveStoreError(
                "Not authorized to upload traces to target team.",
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
        const dKey = digestKey(accountId, cleanTeam, p.artifactSha256)
        const existingId = digestIndex.get(dKey)
        if (existingId) {
          const existing = tracesById.get(existingId)
          if (existing) {
            return { created: false, trace: yield* hydrateEntrySummary(existing) }
          }
        }
        const now = input.nowMs ?? Date.now()
        const id = makeTraceId()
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
            id,
            "raw_atif",
            p.canonicalAtifJsonl,
            cleanTeam
          ),
          encryptTraceField(
            encryptionService,
            encryptAtRest,
            accountId,
            id,
            "title",
            p.title,
            cleanTeam
          ),
          p.cwd !== undefined
            ? encryptTraceField(
                encryptionService,
                encryptAtRest,
                accountId,
                id,
                "cwd",
                p.cwd,
                cleanTeam
              )
            : Effect.succeed({ encrypted: false, value: "" })
        ])
        const summary: AtifTraceSummary = {
          id,
          accountId,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
          ...(acl.access !== undefined ? { access: acl.access } : {}),
          ...(acl.memberAccountIds !== undefined
            ? { memberAccountIds: [...acl.memberAccountIds] }
            : {}),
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
        tracesById.set(id, {
          summary,
          storedTitle: encTitle.value,
          ...(p.cwd !== undefined ? { storedCwd: encCwd.value } : {}),
          searchText: encRaw.encrypted ? "" : p.searchText,
          rawAtif: encRaw.value,
          ...(encRaw.encrypted ? {} : { steps: p.steps }),
          encrypted: encRaw.encrypted,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {})
        })
        digestIndex.set(dKey, id)
        return { created: true, trace: summary }
      })

    return TraceArchiveStore.of({
      mode: "memory",
      ingestTrace,

      checkDigests: (accountId, digests) =>
        Effect.sync(() => {
          const existing: Record<string, string> = {}
          for (const d of digests.slice(0, 200)) {
            const clean = d.trim().toLowerCase()
            const id = digestIndex.get(digestKey(accountId, undefined, clean))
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
            ...(input.access !== undefined ? { access: input.access } : {}),
            ...(input.memberAccountIds !== undefined
              ? { memberAccountIds: [...input.memberAccountIds] }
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
            ...(session.access !== undefined ? { access: session.access } : {}),
            ...(session.memberAccountIds !== undefined
              ? { memberAccountIds: session.memberAccountIds }
              : {}),
            expectedArtifactSha256: session.expectedSha256,
            ...(opts?.expectedStepsDigest !== undefined
              ? { expectedStepsDigest: opts.expectedStepsDigest }
              : {})
          })
          uploads.delete(uploadId)
          return receipt
        }),

      listTraces: (accountId, filter) =>
        Effect.gen(function*() {
          const limit = Math.min(200, Math.max(1, Math.floor(filter?.limit ?? 50)))
          const entries = listAccessibleEntries(accountId, filter?.teamId)
          const summaries: Array<AtifTraceSummary> = []
          for (const entry of entries) {
            const hydrated = yield* hydrateEntrySummary(entry)
            if (matchesListFilter(hydrated, filter)) {
              summaries.push(hydrated)
            }
          }
          summaries.sort((a, b) => b.uploadedMs - a.uploadedMs || b.id.localeCompare(a.id))
          return summaries.slice(0, limit)
        }),

      searchTraces: (accountId, input) =>
        Effect.gen(function*() {
          const q = input.query.trim()
          const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)))
          const entries = listAccessibleEntries(accountId, input.teamId)
          const hits: Array<AtifTraceSearchHit> = []
          let scanned = 0
          for (const entry of entries) {
            const hydrated = yield* hydrateEntrySummary(entry)
            if (
              !matchesListFilter(hydrated, {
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
            scanned += 1
            const steps = yield* resolveEntrySteps(entry)
            const hit = scoreAndExtractTraceMatches(hydrated, steps, q, {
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
            scanned,
            hits: hits.slice(0, limit)
          }
        }),

      getTrace: (accountId, traceId) =>
        Effect.gen(function*() {
          const entry = findAccessibleEntry(accountId, traceId, false)
          return entry ? yield* hydrateEntrySummary(entry) : null
        }),

      getTraceRaw: (accountId, traceId) =>
        Effect.gen(function*() {
          const entry = findAccessibleEntry(accountId, traceId, false)
          if (!entry) return null
          const trace = yield* hydrateEntrySummary(entry)
          const rawAtif = yield* decryptTraceField(
            encryptionService,
            entry.summary.accountId,
            traceId,
            "raw_atif",
            entry.rawAtif,
            entry.teamId
          )
          return { trace, rawAtif }
        }),

      getTraceSteps: (accountId, traceId, opts) =>
        Effect.gen(function*() {
          const entry = findAccessibleEntry(accountId, traceId, false)
          if (!entry) return null
          const trace = yield* hydrateEntrySummary(entry)
          const steps = yield* resolveEntrySteps(entry)
          const sliced = sliceAtifSteps(steps, opts)
          return {
            trace,
            ...sliced
          }
        }),

      getTraceStats: (accountId, filter) =>
        Effect.gen(function*() {
          const entries = listAccessibleEntries(accountId, filter?.teamId)
          const matchedSummaries: Array<AtifTraceSummary> = []
          const matchedSteps: Array<ReadonlyArray<AtifTraceStepSummary>> = []
          for (const entry of entries) {
            const hydrated = yield* hydrateEntrySummary(entry)
            if (
              matchesListFilter(hydrated, {
                source: filter?.source,
                project: filter?.project,
                teamId: filter?.teamId
              })
            ) {
              matchedSummaries.push(hydrated)
              matchedSteps.push(entry.steps ?? [])
            }
          }
          return aggregateAtifTraceStats(matchedSummaries, matchedSteps)
        }),

      deleteTrace: (accountId, traceId) =>
        Effect.sync(() => {
          const existing = findAccessibleEntry(accountId, traceId, true)
          if (!existing || existing.summary.accountId !== accountId) return { deleted: false }
          tracesById.delete(traceId)
          const dKey = digestKey(accountId, existing.teamId, existing.summary.artifactSha256)
          if (digestIndex.get(dKey) === traceId) {
            digestIndex.delete(dKey)
          }
          return { deleted: true }
        }),

      getRawStoredTraceForInspection: (accountId, traceId) =>
        Effect.sync(() => {
          const entry = tracesById.get(traceId)
          if (!entry || entry.summary.accountId !== accountId) return null
          return {
            rawAtif: entry.rawAtif,
            title: entry.storedTitle,
            ...(entry.storedCwd !== undefined ? { cwd: entry.storedCwd } : {}),
            searchText: entry.searchText,
            encrypted: Boolean(
              entry.encrypted ||
                isVaultCryptoV2Envelope(entry.rawAtif) ||
                isVaultCryptoV2Envelope(entry.storedTitle)
            ),
            ...(entry.teamId !== undefined ? { teamId: entry.teamId } : {}),
            ...(entry.summary.access !== undefined ? { access: entry.summary.access } : {}),
            ...(entry.summary.memberAccountIds !== undefined
              ? { memberAccountIds: entry.summary.memberAccountIds }
              : {})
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
          new TraceArchiveStoreError("Archived ATIF trace payload is unavailable.", 500, "missing_blob")
        )
      }
      return Effect.gen(function*() {
        const url = yield* client
          .query<string | null>("traces:getTraceBlobUrlInternal", {
            accountId: callerAccountId,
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
        return yield* decryptTraceField(
          encryptionService,
          doc.accountId,
          doc.traceId,
          "raw_atif",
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
            .pipe(Effect.catch(() => Effect.succeed(null)))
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
          .pipe(Effect.mapError(mapConvexError))
        if (existingMatches.length > 0) {
          const existingDoc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", {
              accountId,
              traceId: existingMatches[0]!.traceId
            })
            .pipe(Effect.mapError(mapConvexError))
          if (existingDoc && (existingDoc.teamId ?? undefined) === cleanTeam) {
            return { created: false, trace: yield* hydrateDocSummary(existingDoc) }
          }
        }

        const traceId = makeTraceId()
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
          .pipe(Effect.mapError(mapConvexError))

        return {
          created: res.created,
          trace: yield* hydrateDocSummary(res.doc)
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
        Effect.gen(function*() {
          const docs = yield* client
            .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
              accountId,
              ...(filter?.source !== undefined ? { sourceHarness: filter.source } : {}),
              ...(filter?.teamId !== undefined && filter.teamId.trim().length > 0
                ? { teamId: filter.teamId.trim() }
                : {}),
              limit: 500
            })
            .pipe(Effect.mapError(mapConvexError))
          const limit = Math.min(200, Math.max(1, Math.floor(filter?.limit ?? 50)))
          const summaries = yield* Effect.forEach(docs, hydrateDocSummary, { concurrency: 16 })
          return summaries.filter((t) => matchesListFilter(t, filter)).slice(0, limit)
        }),

      searchTraces: (accountId, input) =>
        Effect.gen(function*() {
          const q = input.query.trim()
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
            .pipe(Effect.mapError(mapConvexError))

          const tokens = q
            .toLowerCase()
            .split(/\s+/)
            .filter((t) => t.length > 0)

          const matchingDocs: Array<{ readonly doc: ConvexAtifTraceDoc; readonly summary: AtifTraceSummary }> = []
          for (const doc of docs) {
            const summary = yield* hydrateDocSummary(doc)
            if (
              !matchesListFilter(summary, {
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

          const toHydrate = matchingDocs.slice(0, 60)
          const scored = yield* Effect.forEach(
            toHydrate,
            ({ doc, summary }) =>
              fetchRawFromDoc(accountId, doc).pipe(
                Effect.map((raw) =>
                  scoreAndExtractTraceMatches(summary, parseRawToSteps(raw), q, {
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
        Effect.gen(function*() {
          const doc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
            .pipe(Effect.mapError(mapConvexError))
          return doc ? yield* hydrateDocSummary(doc) : null
        }),

      getTraceRaw: (accountId, traceId) =>
        Effect.gen(function*() {
          const doc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
            .pipe(Effect.mapError(mapConvexError))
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
        Effect.gen(function*() {
          const doc = yield* client
            .query<ConvexAtifTraceDoc | null>("traces:getTraceInternal", { accountId, traceId })
            .pipe(Effect.mapError(mapConvexError))
          if (!doc) return null
          const [trace, rawAtif] = yield* Effect.all([
            hydrateDocSummary(doc),
            fetchRawFromDoc(accountId, doc)
          ])
          const steps = parseRawToSteps(rawAtif)
          const sliced = sliceAtifSteps(steps, opts)
          return {
            trace,
            ...sliced
          }
        }),

      getTraceStats: (accountId, filter) =>
        Effect.gen(function*() {
          const docs = yield* client
            .query<ReadonlyArray<ConvexAtifTraceDoc>>("traces:listTracesInternal", {
              accountId,
              ...(filter?.source !== undefined ? { sourceHarness: filter.source } : {}),
              ...(filter?.teamId !== undefined && filter.teamId.trim().length > 0
                ? { teamId: filter.teamId.trim() }
                : {}),
              limit: 500
            })
            .pipe(Effect.mapError(mapConvexError))
          const summaries = yield* Effect.forEach(docs, hydrateDocSummary, { concurrency: 16 })
          const filtered = summaries.filter((t) =>
            matchesListFilter(t, {
              source: filter?.source,
              project: filter?.project,
              teamId: filter?.teamId
            })
          )
          return aggregateAtifTraceStats(filtered)
        }),

      deleteTrace: (accountId, traceId) =>
        client
          .mutation<{ readonly deleted: boolean }>("traces:deleteTraceInternal", {
            accountId,
            traceId
          })
          .pipe(Effect.mapError(mapConvexError)),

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
                      isVaultCryptoV2Envelope(doc.rawAtif) ||
                        isVaultCryptoV2Envelope(doc.title)
                    ),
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
