import { randomUUID } from "node:crypto"
import { Db, type DbError, LiveQueryInvalidator } from "@openagentsinc/server-core/server"
import {
  aggregateAtifTraceStats,
  ATIF_V2_SCHEMA_VERSION,
  detectAtifFormat,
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
import {
  canListConversationInScope,
  conversationPermission,
  type ConversationAccess,
  type ConversationTeamRole
} from "@openagentsinc/shared/conversation-access.ts"
import { Context, Effect, Layer, Option } from "effect"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import { BlobRegistryService } from "./db/blobStore.ts"
import {
  type AtifTraceRowDoc,
  makeTraceArchiveRepo
} from "./domains/d7-d8-agents-vaults-ops/d8TraceArchiveRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  getActiveTeamMemberRole,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import {
  decryptTraceField,
  decryptTraceSummaryFields,
  encryptTraceField,
  makeLegacyConvexTraceArchiveStore,
  mapDocToSummaryRaw,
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
  readonly mode: "effuse" | "convex" | "memory"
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
  ) => Effect.Effect<
    { readonly ok: true; readonly chunkIndex: number; readonly sha256: string },
    TraceArchiveStoreError
  >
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
  ) => Effect.Effect<
    { readonly trace: AtifTraceSummary; readonly rawAtif: string } | null,
    TraceArchiveStoreError
  >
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
  readonly upgradeLegacyTracesToV2?: (
    accountId: string,
    opts?: { readonly teamId?: string | undefined; readonly limit?: number | undefined }
  ) => Effect.Effect<
    { readonly scanned: number; readonly upgraded: number; readonly alreadyV2: number },
    TraceArchiveStoreError
  >
  readonly getRawStoredTraceForInspection?: (
    accountId: string,
    traceId: string
  ) => Effect.Effect<{
    readonly rawAtif: string
    readonly title: string
    readonly cwd?: string | undefined
    readonly searchText: string
    readonly encrypted: boolean
    readonly blobStorageId?: string | undefined
    readonly teamId?: string | undefined
    readonly access?: ConversationAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
  } | null>
}

const makeTraceId = (): string => `trc_${randomUUID().replace(/-/g, "")}`
const makeUploadId = (): string => `upl_${randomUUID().replace(/-/g, "")}`
const CHUNK_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000

const mapDbTraceErr = (err: DbError): TraceArchiveStoreError =>
  new TraceArchiveStoreError(err.message, 503, "db_error", { cause: err })

export class TraceArchiveStore extends Context.Service<
  TraceArchiveStore,
  TraceArchiveStoreApi
>()("openagents/TraceArchiveStore") {
  static readonly makeEffuseDb = (
    deps: EffuseDomainDeps & {
      readonly modeOverride?: "effuse" | "memory" | undefined
      readonly inlineMaxBytes?: number | undefined
    },
    options?: TraceArchiveStoreOptions
  ): TraceArchiveStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    const repo = makeTraceArchiveRepo(deps, { inlineMaxBytes: deps.inlineMaxBytes })
    const { db, blobRegistry } = deps
    const q = db.quoteIdent

    const resolveEffectiveTeamRole = (
      callerAccountId: string,
      teamId: string
    ): Effect.Effect<ConversationTeamRole | null, TraceArchiveStoreError> => {
      const cleanTeam = teamId.trim()
      if (cleanTeam.length === 0) return Effect.succeed(null)
      if (options?.resolveTeamRole) {
        return Effect.succeed(options.resolveTeamRole(callerAccountId, cleanTeam))
      }
      return Effect.gen(function* () {
        const sqlRole = yield* getActiveTeamMemberRole(db, cleanTeam, callerAccountId).pipe(
          Effect.mapError(mapDbTraceErr)
        )
        if (sqlRole !== null) return sqlRole
        const teamExists = yield* db
          .query<Record<string, unknown>>(
            `SELECT ${q("id")} FROM ${q("teams")} WHERE ${q("team_id")} = ? LIMIT 1`,
            [cleanTeam]
          )
          .pipe(Effect.mapError(mapDbTraceErr))
        return teamExists.length > 0 ? null : ("member" as const)
      })
    }

    const canAccessDoc = (
      doc: AtifTraceRowDoc,
      callerAccountId: string,
      requireWrite: boolean
    ): Effect.Effect<boolean, TraceArchiveStoreError> =>
      Effect.gen(function* () {
        const cleanTeam = (doc.teamId ?? "").trim()
        const role =
          cleanTeam.length > 0 ? yield* resolveEffectiveTeamRole(callerAccountId, cleanTeam) : null
        const perm = conversationPermission(
          {
            accountId: doc.accountId,
            teamId: cleanTeam,
            access: doc.access,
            memberAccountIds: doc.memberAccountIds
          },
          callerAccountId,
          role
        )
        return requireWrite ? perm.canWrite : perm.canRead
      })

    const canListDoc = (
      doc: AtifTraceRowDoc,
      callerAccountId: string
    ): Effect.Effect<boolean, TraceArchiveStoreError> =>
      Effect.gen(function* () {
        const cleanTeam = (doc.teamId ?? "").trim()
        const role =
          cleanTeam.length > 0 ? yield* resolveEffectiveTeamRole(callerAccountId, cleanTeam) : null
        return canListConversationInScope(
          {
            accountId: doc.accountId,
            teamId: cleanTeam,
            access: doc.access,
            memberAccountIds: doc.memberAccountIds
          },
          callerAccountId,
          role
        )
      })

    const hydrateDocSummary = (
      doc: AtifTraceRowDoc
    ): Effect.Effect<AtifTraceSummary, TraceArchiveStoreError> =>
      decryptTraceSummaryFields(encryptionService, mapDocToSummaryRaw(doc))

    const loadPlaintextRawFromDoc = (
      doc: AtifTraceRowDoc
    ): Effect.Effect<string, TraceArchiveStoreError> =>
      repo.hydrateTraceBlobIfNeeded(doc).pipe(
        Effect.mapError(mapDbTraceErr),
        Effect.flatMap((hydrated) => {
          if (hydrated.rawAtif === undefined) {
            return Effect.fail(
              new TraceArchiveStoreError(
                "Archived ATIF trace payload is unavailable.",
                500,
                "missing_blob"
              )
            )
          }
          return decryptTraceField(
            encryptionService,
            hydrated.accountId,
            hydrated.traceId,
            "raw_atif",
            hydrated.rawAtif,
            hydrated.teamId
          )
        })
      )

    const findAccessibleDoc = (
      accountId: string,
      traceId: string,
      requireWrite: boolean
    ): Effect.Effect<AtifTraceRowDoc | null, TraceArchiveStoreError> =>
      Effect.gen(function* () {
        const doc = yield* repo.getByTraceIdRaw(traceId).pipe(Effect.mapError(mapDbTraceErr))
        if (!doc) return null
        const allowed = yield* canAccessDoc(doc, accountId, requireWrite)
        return allowed ? doc : null
      })

    const listAccessibleDocs = (
      accountId: string,
      targetTeamId?: string | undefined
    ): Effect.Effect<ReadonlyArray<AtifTraceRowDoc>, TraceArchiveStoreError> =>
      Effect.gen(function* () {
        const candidates = yield* repo
          .listCandidateTracesForViewer(accountId, targetTeamId)
          .pipe(Effect.mapError(mapDbTraceErr))
        const cleanTeam = (targetTeamId ?? "").trim()
        const out: Array<AtifTraceRowDoc> = []
        for (const doc of candidates) {
          if (cleanTeam.length > 0) {
            if (doc.teamId !== cleanTeam) continue
            const ok = yield* canListDoc(doc, accountId)
            if (!ok) continue
          } else if (doc.accountId !== accountId) {
            continue
          }
          out.push(doc)
        }
        return out
      })

    const ingestTrace: TraceArchiveStoreApi["ingestTrace"] = (accountId, input) =>
      Effect.gen(function* () {
        const cleanTeam = input.teamId?.trim() || undefined
        if (cleanTeam !== undefined) {
          const role = yield* resolveEffectiveTeamRole(accountId, cleanTeam)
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

        const existing = yield* repo
          .findExistingByScopeDigest(accountId, cleanTeam, p.artifactSha256)
          .pipe(Effect.mapError(mapDbTraceErr))
        if (existing) {
          return { created: false, trace: yield* hydrateDocSummary(existing) }
        }

        const nowMs = input.nowMs ?? Date.now()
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

        const saved = yield* repo
          .upsertTrace({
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
            rawAtif: encRaw.value,
            nowMs
          })
          .pipe(Effect.mapError(mapDbTraceErr))

        return {
          created: saved.created,
          trace: yield* hydrateDocSummary(saved.doc)
        }
      })

    return TraceArchiveStore.of({
      mode: deps.modeOverride ?? "effuse",
      ingestTrace,

      checkDigests: (accountId, digests) =>
        repo.checkDigests(accountId, digests.slice(0, 200)).pipe(
          Effect.map((rows) => {
            const out: Record<string, string> = {}
            for (const r of rows) out[r.digest] = r.traceId
            return out
          }),
          Effect.mapError(mapDbTraceErr)
        ),

      startChunkedUpload: (accountId, input) =>
        Effect.gen(function* () {
          const err = validateStartChunked(input)
          if (err) return yield* Effect.fail(err)
          const uploadId = makeUploadId()
          const createdMs = input.nowMs ?? Date.now()
          const sourceHarness =
            input.source !== undefined ? normalizeAtifSource(input.source) : undefined
          const cleanTeam = input.teamId?.trim() || undefined
          yield* repo
            .initUpload({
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
              createdMs,
              expiresMs: createdMs + CHUNK_UPLOAD_TTL_MS
            })
            .pipe(Effect.mapError(mapDbTraceErr))
          return {
            uploadId,
            maxChunkBytes: MAX_ATIF_CHUNK_BYTES,
            totalChunks: input.totalChunks
          }
        }),

      putUploadChunk: (accountId, uploadId, chunkIndex, data, expectedChunkSha256) =>
        Effect.gen(function* () {
          const checked = validatePutChunk(chunkIndex, data, expectedChunkSha256)
          if (!checked.ok) return yield* Effect.fail(checked.err)
          const appended = yield* repo
            .appendUploadChunk({
              accountId,
              uploadId,
              chunkIndex,
              data,
              sha256: checked.sha256,
              nowMs: Date.now()
            })
            .pipe(Effect.mapError(mapDbTraceErr))
          if (appended.status === "not_found" || appended.status === "expired") {
            return yield* Effect.fail(
              new TraceArchiveStoreError("Upload session not found.", 404, "not_found")
            )
          }
          if (appended.status === "out_of_range") {
            return yield* Effect.fail(
              new TraceArchiveStoreError("chunkIndex out of range.", 400, "invalid_chunk_index")
            )
          }
          if (appended.status === "sha256_mismatch") {
            return yield* Effect.fail(
              new TraceArchiveStoreError(
                "Chunk SHA-256 does not match x-chunk-sha256.",
                400,
                "chunk_digest_mismatch"
              )
            )
          }
          return { ok: true as const, chunkIndex, sha256: checked.sha256 }
        }),

      completeChunkedUpload: (accountId, uploadId, opts) =>
        Effect.gen(function* () {
          const collected = yield* repo
            .getUploadWithChunks(accountId, uploadId)
            .pipe(Effect.mapError(mapDbTraceErr))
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
          // `ON DELETE CASCADE` deletes all child rows in `atif_trace_upload_chunks`
          yield* repo.deleteUpload(accountId, uploadId).pipe(Effect.mapError(mapDbTraceErr))
          return receipt
        }),

      listTraces: (accountId, filter) =>
        Effect.gen(function* () {
          const limit = Math.min(200, Math.max(1, Math.floor(filter?.limit ?? 50)))
          const docs = yield* listAccessibleDocs(accountId, filter?.teamId)
          const summaries: Array<AtifTraceSummary> = []
          for (const doc of docs) {
            const hydrated = yield* hydrateDocSummary(doc)
            if (matchesListFilter(hydrated, filter)) {
              summaries.push(hydrated)
            }
          }
          summaries.sort((a, b) => b.uploadedMs - a.uploadedMs || b.id.localeCompare(a.id))
          return summaries.slice(0, limit)
        }),

      searchTraces: (accountId, input) =>
        Effect.gen(function* () {
          const query = input.query.trim()
          const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)))
          const docs = yield* listAccessibleDocs(accountId, input.teamId)
          const hits: Array<AtifTraceSearchHit> = []
          let scanned = 0
          for (const doc of docs) {
            const hydrated = yield* hydrateDocSummary(doc)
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
            const raw = yield* loadPlaintextRawFromDoc(doc)
            const steps = parseRawToSteps(raw)
            const hit = scoreAndExtractTraceMatches(hydrated, steps, query, {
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
            query,
            scanned,
            hits: hits.slice(0, limit)
          }
        }),

      getTrace: (accountId, traceId) =>
        Effect.gen(function* () {
          const doc = yield* findAccessibleDoc(accountId, traceId, false)
          return doc ? yield* hydrateDocSummary(doc) : null
        }),

      getTraceRaw: (accountId, traceId) =>
        Effect.gen(function* () {
          const doc = yield* findAccessibleDoc(accountId, traceId, false)
          if (!doc) return null
          const rawAtif = yield* loadPlaintextRawFromDoc(doc)
          const trace = yield* hydrateDocSummary(doc)
          return { trace, rawAtif }
        }),

      getTraceSteps: (accountId, traceId, opts) =>
        Effect.gen(function* () {
          const doc = yield* findAccessibleDoc(accountId, traceId, false)
          if (!doc) return null
          const trace = yield* hydrateDocSummary(doc)
          const raw = yield* loadPlaintextRawFromDoc(doc)
          const steps = parseRawToSteps(raw)
          const sliced = sliceAtifSteps(steps, opts)
          return {
            trace,
            ...sliced
          }
        }),

      getTraceStats: (accountId, filter) =>
        Effect.gen(function* () {
          const docs = yield* listAccessibleDocs(accountId, filter?.teamId)
          const matchedSummaries: Array<AtifTraceSummary> = []
          const matchedSteps: Array<ReadonlyArray<AtifTraceStepSummary>> = []
          for (const doc of docs) {
            const hydrated = yield* hydrateDocSummary(doc)
            if (
              matchesListFilter(hydrated, {
                source: filter?.source,
                project: filter?.project,
                teamId: filter?.teamId
              })
            ) {
              matchedSummaries.push(hydrated)
              const steps = yield* loadPlaintextRawFromDoc(doc).pipe(
                Effect.map(parseRawToSteps),
                Effect.orElseSucceed(() => [] as ReadonlyArray<AtifTraceStepSummary>)
              )
              matchedSteps.push(steps)
            }
          }
          return aggregateAtifTraceStats(matchedSummaries, matchedSteps)
        }),

      deleteTrace: (accountId, traceId) =>
        Effect.gen(function* () {
          const doc = yield* findAccessibleDoc(accountId, traceId, true)
          if (!doc || doc.accountId !== accountId) return { deleted: false }
          const deleted = yield* repo
            .deleteTrace(accountId, traceId)
            .pipe(Effect.mapError(mapDbTraceErr))
          return { deleted }
        }),

      upgradeLegacyTracesToV2: (accountId, opts) =>
        Effect.gen(function* () {
          const docs = yield* repo
            .listOwnedTracesForUpgrade(accountId, opts?.limit ?? 200, opts?.teamId)
            .pipe(Effect.mapError(mapDbTraceErr))
          let upgraded = 0
          let alreadyV2 = 0
          for (const doc of docs) {
            const raw = yield* loadPlaintextRawFromDoc(doc)
            if (
              doc.schemaVersion === ATIF_V2_SCHEMA_VERSION &&
              detectAtifFormat(raw) === "v2_trajectories"
            ) {
              alreadyV2 += 1
              continue
            }
            const hydrated = yield* hydrateDocSummary(doc)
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
              encryptionService,
              encryptAtRest,
              accountId,
              doc.traceId,
              "raw_atif",
              p.canonicalAtifJsonl,
              cleanTeam
            )
            yield* repo
              .upsertTrace({
                accountId,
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
                rawAtif: encRaw.value,
                nowMs: Date.now()
              })
              .pipe(Effect.mapError(mapDbTraceErr))
            upgraded += 1
          }
          return { scanned: docs.length, upgraded, alreadyV2 }
        }),

      getRawStoredTraceForInspection: (accountId, traceId) =>
        Effect.gen(function* () {
          const doc = yield* repo
            .getByTraceIdRaw(traceId)
            .pipe(Effect.orElseSucceed(() => null))
          if (!doc || doc.accountId !== accountId) return null
          let storedRaw = doc.rawAtif ?? ""
          if (storedRaw.length === 0 && doc.blobStorageId && blobRegistry) {
            const loaded = yield* blobRegistry
              .getBlobBytes(doc.blobStorageId)
              .pipe(Effect.orElseSucceed(() => null))
            if (loaded) storedRaw = Buffer.from(loaded.bytes).toString("utf8")
          }
          return {
            rawAtif: storedRaw,
            title: doc.title,
            ...(doc.cwd !== undefined ? { cwd: doc.cwd } : {}),
            searchText: doc.searchText,
            encrypted: Boolean(
              isVaultCryptoV2Envelope(storedRaw) || isVaultCryptoV2Envelope(doc.title)
            ),
            ...(doc.blobStorageId !== undefined ? { blobStorageId: doc.blobStorageId } : {}),
            ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
            ...(doc.access !== undefined ? { access: doc.access } : {}),
            ...(doc.memberAccountIds !== undefined
              ? { memberAccountIds: [...doc.memberAccountIds] }
              : {})
          }
        })
    })
  }

  static readonly layerEffuseDb = (
    options?: TraceArchiveStoreOptions
  ): Layer.Layer<TraceArchiveStore, never, Db> =>
    Layer.effect(
      TraceArchiveStore,
      Effect.gen(function* () {
        const db = yield* Db
        const blobOpt = yield* Effect.serviceOption(BlobRegistryService)
        const invOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
        const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
        return TraceArchiveStore.makeEffuseDb(
          {
            db,
            blobRegistry: Option.getOrUndefined(blobOpt),
            liveQueryInvalidator: Option.getOrUndefined(invOpt)
          },
          {
            ...options,
            encryptionService:
              options?.encryptionService !== undefined
                ? options.encryptionService
                : Option.getOrNull(encOpt)
          }
        )
      })
    )

  static readonly makeMemory = (options?: TraceArchiveStoreOptions): TraceArchiveStoreApi => {
    const lazy = createLazyMemoryEffuseDeps()
    return TraceArchiveStore.makeEffuseDb(
      {
        db: lazy.db,
        blobRegistry: lazy.blobRegistry,
        modeOverride: "memory"
      },
      options
    )
  }

  static readonly layerMemory = Layer.effect(
    TraceArchiveStore,
    Effect.gen(function* () {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      return TraceArchiveStore.makeMemory({
        encryptionService: Option.getOrNull(ctxEnc)
      })
    })
  )

  /** @deprecated Legacy RPC shim retained for unmigrated mock tests (`ProStoresKmsAtRest.test.ts`). */
  static readonly makeConvex = (
    client: LegacyRpcClientLike,
    options?: TraceArchiveStoreOptions
  ): TraceArchiveStoreApi =>
    TraceArchiveStore.of(makeLegacyConvexTraceArchiveStore(client, options))

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerConvex = (
    config: LegacyRpcConfigLike,
    options?: TraceArchiveStoreOptions
  ) =>
    Layer.effect(
      TraceArchiveStore,
      Effect.gen(function* () {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return TraceArchiveStore.makeConvex(makeStructuralHttpRpcClient(config), {
          ...options,
          encryptionService:
            options?.encryptionService !== undefined
              ? options.encryptionService
              : Option.getOrNull(ctxEnc)
        })
      })
    )

  static readonly layerFromEnv = Layer.effect(
    TraceArchiveStore,
    Effect.gen(function* () {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      return TraceArchiveStore.makeEffuseDb(
        {
          db: resolved.db,
          blobRegistry: resolved.blobRegistry,
          liveQueryInvalidator: resolved.liveQueryInvalidator,
          modeOverride: resolved.mode
        },
        {
          encryptionService: Option.getOrNull(ctxEnc)
        }
      )
    })
  )
}
