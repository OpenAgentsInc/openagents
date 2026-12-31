/**
 * Domain D2 SQL Repository — Mode-2 OA3E v3 Cloud Mirror (`cloud_mirror_key_rings`,
 * `cloud_mirrored_sessions`, and `storage_blobs` `>200K` Transcript Offload & Cleanup, `#15132`).
 */
import {
  CloudMirrorHandoffCheckpointSchema,
  type CloudMirrorHandoffCheckpoint,
  type CloudMirrorKeyRingWire,
  type CloudMirroredSessionWire,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import type { DbApi } from "@openagentsinc/server-core/server"
import { Effect, Option, Schema } from "effect"
import {
  type BlobRegistryApi,
  cloudMirrorKeyRingsTable,
  cloudMirroredSessionsTable
} from "../../db/index.ts"
import {
  makeBlobRegistryFromDbAndStorage,
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "./runtimeEnv.ts"

export const INLINE_MIRROR_TRANSCRIPT_MAX_CHARS = 200_000 as const
export const MAX_MIRROR_TRANSCRIPT_WIRE_CHARS = 8 * 1024 * 1024
const PAUSE_ONLY_SUMMARY_SENTINEL = "__oa_pause_only__" as const

export interface StoredHandoffTriggerPauseState {
  readonly paused: boolean
  readonly handoffId: string
  readonly activeSurface: "local" | "cloud"
  readonly updatedAtMs: number
}

interface KeyRingSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly ownerAccountId: string
  readonly keyEpoch: number
  readonly wrappedKeyBase64Url: string
  readonly ivBase64Url: string
  readonly prfSaltBase64Url: string
  readonly credentialId?: string | undefined
  readonly updatedAtMs: number
}

interface MirroredSessionSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly ownerAccountId: string
  readonly originHostId: string
  readonly originSessionId: string
  readonly hostName: string
  readonly platform: string
  readonly harness: string
  readonly keyEpoch: number
  readonly latestSeq: number
  readonly updatedAtMs: number
  readonly oa3eSummaryWire: string
  readonly inlineOa3eTranscriptWire?: string | undefined
  readonly transcriptBlobStorageId?: string | undefined
  readonly handoffCheckpointJson?: string | undefined
  readonly continuedConversationId?: string | undefined
}

const HandoffCheckpointJsonSchema = Schema.fromJsonString(CloudMirrorHandoffCheckpointSchema)

const parseStoredPauseState = (rawJson: string | undefined): StoredHandoffTriggerPauseState | null => {
  if (!rawJson || rawJson.trim().length === 0) return null
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    const raw = parsed["__triggerPauseState"]
    if (!raw || typeof raw !== "object") return null
    const rec = raw as Record<string, unknown>
    if (
      typeof rec["paused"] === "boolean" &&
      typeof rec["handoffId"] === "string" &&
      (rec["activeSurface"] === "local" || rec["activeSurface"] === "cloud") &&
      typeof rec["updatedAtMs"] === "number"
    ) {
      return {
        paused: rec["paused"],
        handoffId: rec["handoffId"],
        activeSurface: rec["activeSurface"],
        updatedAtMs: rec["updatedAtMs"]
      }
    }
  } catch {
    return null
  }
  return null
}

const mergeCheckpointJsonWithPause = (
  checkpoint: CloudMirrorHandoffCheckpoint | undefined,
  existingRawJson: string | undefined,
  nextPause?: StoredHandoffTriggerPauseState | undefined
): string | undefined => {
  const effectivePause = nextPause ?? parseStoredPauseState(existingRawJson) ?? undefined
  if (checkpoint !== undefined) {
    return JSON.stringify(
      effectivePause !== undefined ? { ...checkpoint, __triggerPauseState: effectivePause } : checkpoint
    )
  }
  if (effectivePause === undefined) return existingRawJson
  let baseObj: Record<string, unknown> = {}
  if (existingRawJson && existingRawJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(existingRawJson)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        baseObj = parsed as Record<string, unknown>
      }
    } catch {
      baseObj = {}
    }
  }
  return JSON.stringify({ ...baseObj, __triggerPauseState: effectivePause })
}

const parseHandoffCheckpoint = (
  rawJson: string | undefined
): CloudMirrorHandoffCheckpoint | undefined => {
  if (!rawJson || rawJson.trim().length === 0) return undefined
  const decoded = Schema.decodeUnknownOption(HandoffCheckpointJsonSchema)(rawJson)
  return Option.isSome(decoded) ? decoded.value : undefined
}

export interface CloudMirrorRepoErrorShape {
  readonly message: string
  readonly status: number
  readonly code: string
}

export interface EffuseCloudMirrorStoreOptions<Err> {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly makeError: (shape: CloudMirrorRepoErrorShape) => Err
}

export function buildEffuseCloudMirrorMethods<Err>(opts: EffuseCloudMirrorStoreOptions<Err>) {
  const { db, makeError } = opts
  const q = db.quoteIdent
  let lazyBlobRegistry: BlobRegistryApi | null = opts.blobRegistry ?? null

  const getBlobRegistry = (): Effect.Effect<BlobRegistryApi> => {
    if (lazyBlobRegistry !== null) {
      return Effect.succeed(lazyBlobRegistry)
    }
    return Effect.map(makeBlobRegistryFromDbAndStorage(db), (reg) => {
      lazyBlobRegistry = reg
      return reg
    })
  }

  const validateId = (value: string, fieldName: string): Effect.Effect<string, Err> => {
    const clean = value.trim()
    if (clean.length === 0 || clean.length > 160) {
      return Effect.fail(
        makeError({
          message: `Invalid ${fieldName}.`,
          status: 400,
          code: "invalid_identifier"
        })
      )
    }
    return Effect.succeed(clean)
  }

  const mapDbFail = (cause: unknown): Err =>
    makeError({
      message: cause instanceof Error ? cause.message : String(cause),
      status: 503,
      code: "mirror_storage_error"
    })

  const docToWire = (
    doc: MirroredSessionSqlDoc,
    transcriptOverride?: string | undefined
  ): CloudMirroredSessionWire => {
    const checkpoint = parseHandoffCheckpoint(doc.handoffCheckpointJson)
    const transcript = transcriptOverride ?? doc.inlineOa3eTranscriptWire
    return {
      originHostId: doc.originHostId,
      originSessionId: doc.originSessionId,
      hostName: doc.hostName,
      platform: doc.platform,
      harness: doc.harness,
      keyEpoch: doc.keyEpoch,
      latestSeq: doc.latestSeq,
      updatedAtMs: doc.updatedAtMs,
      oa3eSummaryWire: doc.oa3eSummaryWire,
      ...(transcript !== undefined ? { oa3eTranscriptWire: transcript } : {}),
      ...(checkpoint !== undefined ? { handoffCheckpoint: checkpoint } : {}),
      ...(doc.continuedConversationId !== undefined
        ? { continuedConversationId: doc.continuedConversationId }
        : {})
    }
  }

  return {
    upsertKeyRing: (input: {
      readonly ownerAccountId: string
      readonly keyEpoch: number
      readonly wrappedKeyBase64Url: string
      readonly ivBase64Url: string
      readonly prfSaltBase64Url: string
      readonly credentialId?: string | undefined
      readonly nowMs?: number | undefined
    }): Effect.Effect<CloudMirrorKeyRingWire, Err> =>
      Effect.gen(function* () {
        const ownerAccountId = yield* validateId(input.ownerAccountId, "ownerAccountId")
        const now = input.nowMs ?? Date.now()
        const saved = yield* db
          .transaction(
            Effect.gen(function* () {
              const existing = yield* queryFirstCatalogDoc<KeyRingSqlDoc>(
                db,
                cloudMirrorKeyRingsTable,
                `WHERE ${q("owner_account_id")} = ?`,
                [ownerAccountId]
              )
              return yield* upsertCatalogDoc<KeyRingSqlDoc>(
                db,
                cloudMirrorKeyRingsTable,
                {
                  ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
                  ownerAccountId,
                  keyEpoch: Math.max(1, Math.floor(input.keyEpoch)),
                  wrappedKeyBase64Url: input.wrappedKeyBase64Url.trim(),
                  ivBase64Url: input.ivBase64Url.trim(),
                  prfSaltBase64Url: input.prfSaltBase64Url.trim(),
                  ...(input.credentialId ? { credentialId: input.credentialId.trim() } : {}),
                  updatedAtMs: now
                },
                now
              )
            })
          )
          .pipe(Effect.mapError(mapDbFail))

        return {
          keyEpoch: saved.keyEpoch,
          wrappedKeyBase64Url: saved.wrappedKeyBase64Url,
          ivBase64Url: saved.ivBase64Url,
          prfSaltBase64Url: saved.prfSaltBase64Url,
          ...(saved.credentialId !== undefined ? { credentialId: saved.credentialId } : {}),
          updatedAtMs: saved.updatedAtMs
        }
      }),

    getKeyRing: (ownerAccountId: string): Effect.Effect<CloudMirrorKeyRingWire | null, Err> =>
      queryFirstCatalogDoc<KeyRingSqlDoc>(
        db,
        cloudMirrorKeyRingsTable,
        `WHERE ${q("owner_account_id")} = ?`,
        [ownerAccountId.trim()]
      ).pipe(
        Effect.map((doc) =>
          doc
            ? {
                keyEpoch: doc.keyEpoch,
                wrappedKeyBase64Url: doc.wrappedKeyBase64Url,
                ivBase64Url: doc.ivBase64Url,
                prfSaltBase64Url: doc.prfSaltBase64Url,
                ...(doc.credentialId !== undefined ? { credentialId: doc.credentialId } : {}),
                updatedAtMs: doc.updatedAtMs
              }
            : null
        ),
        Effect.mapError(mapDbFail)
      ),

    upsertMirroredSession: (
      input: UpsertCloudMirroredSessionRequest & { readonly ownerAccountId: string }
    ): Effect.Effect<CloudMirroredSessionWire, Err> =>
      Effect.gen(function* () {
        const ownerAccountId = yield* validateId(input.ownerAccountId, "ownerAccountId")
        const originHostId = yield* validateId(input.originHostId, "originHostId")
        const originSessionId = yield* validateId(input.originSessionId, "originSessionId")
        const transcriptWire = input.oa3eTranscriptWire.trim()
        if (transcriptWire.length > MAX_MIRROR_TRANSCRIPT_WIRE_CHARS) {
          return yield* Effect.fail(
            makeError({
              message: "Encrypted transcript exceeds maximum mirror payload size.",
              status: 413,
              code: "payload_too_large"
            })
          )
        }

        let inlineOa3eTranscriptWire: string | undefined = transcriptWire
        let transcriptBlobStorageId: string | undefined
        if (transcriptWire.length > INLINE_MIRROR_TRANSCRIPT_MAX_CHARS) {
          const blobReg = yield* getBlobRegistry()
          const uploaded = yield* blobReg
            .putBlob({
              accountId: ownerAccountId,
              contentType: "application/octet-stream",
              bytes: Buffer.from(transcriptWire, "utf8")
            })
            .pipe(Effect.mapError(mapDbFail))
          transcriptBlobStorageId = uploaded.blobId
          inlineOa3eTranscriptWire = undefined
        }

        const now = input.updatedAtMs > 0 ? Math.floor(input.updatedAtMs) : Date.now()
        const txResult = yield* db
          .transaction(
            Effect.gen(function* () {
              const existing = yield* queryFirstCatalogDoc<MirroredSessionSqlDoc>(
                db,
                cloudMirroredSessionsTable,
                `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? AND ${q("origin_session_id")} = ?`,
                [ownerAccountId, originHostId, originSessionId]
              )
              const priorBlobId = existing?.transcriptBlobStorageId
              const mergedCheckpointJson = mergeCheckpointJsonWithPause(
                input.handoffCheckpoint,
                existing?.handoffCheckpointJson
              )
              const saved = yield* upsertCatalogDoc<MirroredSessionSqlDoc>(
                db,
                cloudMirroredSessionsTable,
                {
                  ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
                  ownerAccountId,
                  originHostId,
                  originSessionId,
                  hostName: input.hostName.trim().slice(0, 80) || "Psionic Host",
                  platform: input.platform.trim().slice(0, 32) || "darwin",
                  harness: input.harness.trim().slice(0, 48) || "psionic-code",
                  keyEpoch: Math.max(1, Math.floor(input.keyEpoch)),
                  latestSeq: Math.max(0, Math.floor(input.latestSeq)),
                  updatedAtMs: now,
                  oa3eSummaryWire: input.oa3eSummaryWire.trim(),
                  ...(inlineOa3eTranscriptWire !== undefined ? { inlineOa3eTranscriptWire } : {}),
                  ...(transcriptBlobStorageId !== undefined ? { transcriptBlobStorageId } : {}),
                  ...(mergedCheckpointJson !== undefined
                    ? { handoffCheckpointJson: mergedCheckpointJson }
                    : {}),
                  ...(existing?.continuedConversationId !== undefined
                    ? { continuedConversationId: existing.continuedConversationId }
                    : {})
                },
                now
              )
              return { saved, priorBlobId }
            })
          )
          .pipe(Effect.mapError(mapDbFail))

        if (
          txResult.priorBlobId !== undefined &&
          txResult.priorBlobId !== transcriptBlobStorageId
        ) {
          const blobReg = yield* getBlobRegistry()
          yield* blobReg.deleteBlob(txResult.priorBlobId).pipe(Effect.ignore)
        }

        return docToWire(txResult.saved, transcriptWire)
      }),

    listMirroredSessions: (input: {
      readonly ownerAccountId: string
      readonly originHostId?: string | undefined
      readonly limit?: number | undefined
    }): Effect.Effect<ReadonlyArray<CloudMirroredSessionWire>, Err> =>
      Effect.gen(function* () {
        const cap =
          input.limit !== undefined && Number.isFinite(input.limit)
            ? Math.min(200, Math.max(1, Math.floor(input.limit)))
            : 100
        const owner = input.ownerAccountId.trim()
        const hostFilter = input.originHostId?.trim() ?? ""
        const docs =
          hostFilter.length > 0
            ? yield* queryCatalogDocs<MirroredSessionSqlDoc>(
                db,
                cloudMirroredSessionsTable,
                `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? ORDER BY ${q("updated_at_ms")} DESC LIMIT ?`,
                [owner, hostFilter, cap]
              ).pipe(Effect.mapError(mapDbFail))
            : yield* queryCatalogDocs<MirroredSessionSqlDoc>(
                db,
                cloudMirroredSessionsTable,
                `WHERE ${q("owner_account_id")} = ? ORDER BY ${q("updated_at_ms")} DESC LIMIT ?`,
                [owner, cap]
              ).pipe(Effect.mapError(mapDbFail))

        return docs
          .filter((doc) => doc.oa3eSummaryWire !== PAUSE_ONLY_SUMMARY_SENTINEL)
          .map((doc) => {
            const wire = docToWire(doc)
            const { oa3eTranscriptWire: _omitHeavy, ...summaryOnly } = wire
            return summaryOnly
          })
      }),

    getMirroredSession: (input: {
      readonly ownerAccountId: string
      readonly originHostId: string
      readonly originSessionId: string
    }): Effect.Effect<CloudMirroredSessionWire | null, Err> =>
      Effect.gen(function* () {
        const doc = yield* queryFirstCatalogDoc<MirroredSessionSqlDoc>(
          db,
          cloudMirroredSessionsTable,
          `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? AND ${q("origin_session_id")} = ?`,
          [
            input.ownerAccountId.trim(),
            input.originHostId.trim(),
            input.originSessionId.trim()
          ]
        ).pipe(Effect.mapError(mapDbFail))
        if (!doc || doc.oa3eSummaryWire === PAUSE_ONLY_SUMMARY_SENTINEL) return null

        let transcript = doc.inlineOa3eTranscriptWire
        if (transcript === undefined && doc.transcriptBlobStorageId !== undefined) {
          const blobReg = yield* getBlobRegistry()
          const blobRes = yield* blobReg
            .getBlobBytes(doc.transcriptBlobStorageId)
            .pipe(Effect.mapError(mapDbFail))
          transcript = Buffer.from(blobRes.bytes).toString("utf8")
        }
        return docToWire(doc, transcript)
      }),

    markContinuedConversation: (input: {
      readonly ownerAccountId: string
      readonly originHostId: string
      readonly originSessionId: string
      readonly continuedConversationId: string
      readonly nowMs?: number | undefined
    }): Effect.Effect<boolean, Err> =>
      db
        .transaction(
          Effect.gen(function* () {
            const existing = yield* queryFirstCatalogDoc<MirroredSessionSqlDoc>(
              db,
              cloudMirroredSessionsTable,
              `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? AND ${q("origin_session_id")} = ?`,
              [
                input.ownerAccountId.trim(),
                input.originHostId.trim(),
                input.originSessionId.trim()
              ]
            )
            if (!existing) return false
            const now = input.nowMs ?? Date.now()
            yield* upsertCatalogDoc<MirroredSessionSqlDoc>(
              db,
              cloudMirroredSessionsTable,
              {
                ...existing,
                continuedConversationId: input.continuedConversationId,
                updatedAtMs: now
              },
              now
            )
            return true
          })
        )
        .pipe(Effect.mapError(mapDbFail)),

    deleteMirroredSession: (input: {
      readonly ownerAccountId: string
      readonly originHostId: string
      readonly originSessionId: string
    }): Effect.Effect<boolean, Err> =>
      Effect.gen(function* () {
        const deletedInfo = yield* db
          .transaction(
            Effect.gen(function* () {
              const existing = yield* queryFirstCatalogDoc<MirroredSessionSqlDoc>(
                db,
                cloudMirroredSessionsTable,
                `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? AND ${q("origin_session_id")} = ?`,
                [
                  input.ownerAccountId.trim(),
                  input.originHostId.trim(),
                  input.originSessionId.trim()
                ]
              )
              if (!existing) {
                return { deleted: false, blobId: undefined as string | undefined }
              }
              const res = yield* db.exec(
                `DELETE FROM ${q(cloudMirroredSessionsTable.sqlName)} WHERE ${q("id")} = ?`,
                [existing._id],
                { role: "write" }
              )
              return {
                deleted: res.rowCount > 0,
                blobId: existing.transcriptBlobStorageId
              }
            })
          )
          .pipe(Effect.mapError(mapDbFail))

        if (deletedInfo.deleted && deletedInfo.blobId !== undefined) {
          const blobReg = yield* getBlobRegistry()
          yield* blobReg.deleteBlob(deletedInfo.blobId).pipe(Effect.ignore)
        }
        return deletedInfo.deleted
      }),

    upsertHandoffTriggerPauseState: (input: {
      readonly ownerAccountId: string
      readonly originHostId: string
      readonly originSessionId: string
      readonly state: StoredHandoffTriggerPauseState
    }): Effect.Effect<void, Err> =>
      db
        .transaction(
          Effect.gen(function* () {
            const ownerAccountId = input.ownerAccountId.trim()
            const originHostId = input.originHostId.trim()
            const originSessionId = input.originSessionId.trim()
            if (!ownerAccountId || !originHostId || !originSessionId) return
            const existing = yield* queryFirstCatalogDoc<MirroredSessionSqlDoc>(
              db,
              cloudMirroredSessionsTable,
              `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? AND ${q("origin_session_id")} = ?`,
              [ownerAccountId, originHostId, originSessionId]
            )
            const handoffCheckpointJson = mergeCheckpointJsonWithPause(
              undefined,
              existing?.handoffCheckpointJson,
              input.state
            )
            yield* upsertCatalogDoc<MirroredSessionSqlDoc>(
              db,
              cloudMirroredSessionsTable,
              {
                ...(existing
                  ? existing
                  : {
                      ownerAccountId,
                      originHostId,
                      originSessionId,
                      hostName: "Psionic Host",
                      platform: "linux",
                      harness: "psionic-code",
                      keyEpoch: 1,
                      latestSeq: 0,
                      updatedAtMs: input.state.updatedAtMs,
                      oa3eSummaryWire: PAUSE_ONLY_SUMMARY_SENTINEL
                    }),
                ...(handoffCheckpointJson !== undefined ? { handoffCheckpointJson } : {})
              },
              input.state.updatedAtMs
            )
          })
        )
        .pipe(Effect.mapError(mapDbFail)),

    readHandoffTriggerPauseState: (input: {
      readonly ownerAccountId: string
      readonly originHostId: string
      readonly originSessionId: string
    }): Effect.Effect<StoredHandoffTriggerPauseState | null, Err> =>
      queryFirstCatalogDoc<MirroredSessionSqlDoc>(
        db,
        cloudMirroredSessionsTable,
        `WHERE ${q("owner_account_id")} = ? AND ${q("origin_host_id")} = ? AND ${q("origin_session_id")} = ?`,
        [input.ownerAccountId.trim(), input.originHostId.trim(), input.originSessionId.trim()]
      ).pipe(
        Effect.map((doc) => parseStoredPauseState(doc?.handoffCheckpointJson)),
        Effect.mapError(mapDbFail)
      )
  }
}
