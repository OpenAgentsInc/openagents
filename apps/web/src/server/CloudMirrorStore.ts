import { Context, Effect, Layer, Option, Schema } from "effect"
import {
  CloudMirrorHandoffCheckpointSchema,
  makeCanonicalOriginKey,
  type CloudMirrorHandoffCheckpoint,
  type CloudMirrorKeyRingWire,
  type CloudMirroredSessionWire,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { effectFetchText, effectUploadConvexBlob } from "./http/effectHttp.ts"

const INLINE_TRANSCRIPT_MAX_CHARS = 200_000
const MAX_TRANSCRIPT_WIRE_CHARS = 8 * 1024 * 1024

export class CloudMirrorStoreError extends Schema.TaggedError<
  CloudMirrorStoreError,
  { readonly brand: unique symbol }
>()("CloudMirrorStoreError", {
  message: Schema.String,
  status: Schema.Number,
  code: Schema.String
}) {}

export interface UpsertKeyRingInput {
  readonly ownerAccountId: string
  readonly keyEpoch: number
  readonly wrappedKeyBase64Url: string
  readonly ivBase64Url: string
  readonly prfSaltBase64Url: string
  readonly credentialId?: string | undefined
  readonly nowMs?: number | undefined
}

export interface UpsertMirroredSessionStoreInput extends UpsertCloudMirroredSessionRequest {
  readonly ownerAccountId: string
}

export interface CloudMirrorStoreApi {
  readonly mode: "convex" | "memory"
  readonly upsertKeyRing: (
    input: UpsertKeyRingInput
  ) => Effect.Effect<CloudMirrorKeyRingWire, CloudMirrorStoreError>
  readonly getKeyRing: (
    ownerAccountId: string
  ) => Effect.Effect<CloudMirrorKeyRingWire | null, CloudMirrorStoreError>
  readonly upsertMirroredSession: (
    input: UpsertMirroredSessionStoreInput
  ) => Effect.Effect<CloudMirroredSessionWire, CloudMirrorStoreError>
  readonly listMirroredSessions: (input: {
    readonly ownerAccountId: string
    readonly originHostId?: string | undefined
    readonly limit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<CloudMirroredSessionWire>, CloudMirrorStoreError>
  readonly getMirroredSession: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
  }) => Effect.Effect<CloudMirroredSessionWire | null, CloudMirrorStoreError>
  readonly markContinuedConversation: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
    readonly continuedConversationId: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<boolean, CloudMirrorStoreError>
  readonly deleteMirroredSession: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
  }) => Effect.Effect<boolean, CloudMirrorStoreError>
}

interface ConvexKeyRingDoc {
  readonly _id: string
  readonly ownerAccountId: string
  readonly keyEpoch: number
  readonly wrappedKeyBase64Url: string
  readonly ivBase64Url: string
  readonly prfSaltBase64Url: string
  readonly credentialId?: string | undefined
  readonly updatedAtMs: number
}

interface ConvexMirroredSessionDoc {
  readonly _id: string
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

const parseHandoffCheckpoint = (
  rawJson: string | undefined
): CloudMirrorHandoffCheckpoint | undefined => {
  if (!rawJson || rawJson.trim().length === 0) return undefined
  const decoded = Schema.decodeUnknownOption(HandoffCheckpointJsonSchema)(rawJson)
  return Option.isSome(decoded) ? decoded.value : undefined
}

const validateIdentifier = (
  value: string,
  fieldName: string
): Effect.Effect<string, CloudMirrorStoreError> => {
  const clean = value.trim()
  if (clean.length === 0 || clean.length > 160) {
    return Effect.fail(
      new CloudMirrorStoreError({
        message: `Invalid ${fieldName}.`,
        status: 400,
        code: "invalid_identifier"
      })
    )
  }
  return Effect.succeed(clean)
}

export const makeMemoryCloudMirrorStore = (): CloudMirrorStoreApi => {
  const keyRings = new Map<string, CloudMirrorKeyRingWire>()
  const sessionsByOwner = new Map<string, Map<string, CloudMirroredSessionWire>>()

  return {
    mode: "memory",

    upsertKeyRing: (input) =>
      Effect.gen(function* () {
        const owner = yield* validateIdentifier(input.ownerAccountId, "ownerAccountId")
        const record: CloudMirrorKeyRingWire = {
          keyEpoch: Math.max(1, Math.floor(input.keyEpoch)),
          wrappedKeyBase64Url: input.wrappedKeyBase64Url.trim(),
          ivBase64Url: input.ivBase64Url.trim(),
          prfSaltBase64Url: input.prfSaltBase64Url.trim(),
          ...(input.credentialId ? { credentialId: input.credentialId.trim() } : {}),
          updatedAtMs: input.nowMs ?? Date.now()
        }
        keyRings.set(owner, record)
        return record
      }),

    getKeyRing: (ownerAccountId) =>
      Effect.sync(() => keyRings.get(ownerAccountId.trim()) ?? null),

    upsertMirroredSession: (input) =>
      Effect.gen(function* () {
        const owner = yield* validateIdentifier(input.ownerAccountId, "ownerAccountId")
        const originHostId = yield* validateIdentifier(input.originHostId, "originHostId")
        const originSessionId = yield* validateIdentifier(input.originSessionId, "originSessionId")
        if (input.oa3eTranscriptWire.length > MAX_TRANSCRIPT_WIRE_CHARS) {
          return yield* Effect.fail(
            new CloudMirrorStoreError({
              message: "Encrypted transcript exceeds maximum mirror payload size.",
              status: 413,
              code: "payload_too_large"
            })
          )
        }

        let ownerMap = sessionsByOwner.get(owner)
        if (!ownerMap) {
          ownerMap = new Map()
          sessionsByOwner.set(owner, ownerMap)
        }
        const key = makeCanonicalOriginKey(originHostId, originSessionId)
        const existing = ownerMap.get(key)
        const stored: CloudMirroredSessionWire = {
          originHostId,
          originSessionId,
          hostName: input.hostName.trim().slice(0, 80) || "Psionic Host",
          platform: input.platform.trim().slice(0, 32) || "darwin",
          harness: input.harness.trim().slice(0, 48) || "psionic-code",
          keyEpoch: Math.max(1, Math.floor(input.keyEpoch)),
          latestSeq: Math.max(0, Math.floor(input.latestSeq)),
          updatedAtMs: input.updatedAtMs > 0 ? Math.floor(input.updatedAtMs) : Date.now(),
          oa3eSummaryWire: input.oa3eSummaryWire.trim(),
          oa3eTranscriptWire: input.oa3eTranscriptWire.trim(),
          ...(input.handoffCheckpoint ? { handoffCheckpoint: input.handoffCheckpoint } : {}),
          ...(existing?.continuedConversationId
            ? { continuedConversationId: existing.continuedConversationId }
            : {})
        }
        ownerMap.set(key, stored)
        return stored
      }),

    listMirroredSessions: ({ ownerAccountId, originHostId, limit }) =>
      Effect.sync(() => {
        const ownerMap = sessionsByOwner.get(ownerAccountId.trim())
        if (!ownerMap) return []
        const cap =
          limit !== undefined && Number.isFinite(limit)
            ? Math.min(200, Math.max(1, Math.floor(limit)))
            : 100
        const hostFilter = originHostId?.trim()
        const rows = [...ownerMap.values()]
          .filter((row) => !hostFilter || row.originHostId === hostFilter)
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          .slice(0, cap)
          .map(({ oa3eTranscriptWire: _omitHeavy, ...summaryOnly }) => summaryOnly)
        return rows
      }),

    getMirroredSession: ({ ownerAccountId, originHostId, originSessionId }) =>
      Effect.sync(() => {
        const ownerMap = sessionsByOwner.get(ownerAccountId.trim())
        if (!ownerMap) return null
        return ownerMap.get(makeCanonicalOriginKey(originHostId, originSessionId)) ?? null
      }),

    markContinuedConversation: ({
      ownerAccountId,
      originHostId,
      originSessionId,
      continuedConversationId,
      nowMs
    }) =>
      Effect.sync(() => {
        const ownerMap = sessionsByOwner.get(ownerAccountId.trim())
        if (!ownerMap) return false
        const key = makeCanonicalOriginKey(originHostId, originSessionId)
        const existing = ownerMap.get(key)
        if (!existing) return false
        ownerMap.set(key, {
          ...existing,
          continuedConversationId,
          updatedAtMs: nowMs ?? Date.now()
        })
        return true
      }),

    deleteMirroredSession: ({ ownerAccountId, originHostId, originSessionId }) =>
      Effect.sync(() => {
        const ownerMap = sessionsByOwner.get(ownerAccountId.trim())
        if (!ownerMap) return false
        return ownerMap.delete(makeCanonicalOriginKey(originHostId, originSessionId))
      })
  }
}

export const makeConvexCloudMirrorStore = (client: ConvexAdminClientApi): CloudMirrorStoreApi => {
  const mapConvexError = (err: unknown): CloudMirrorStoreError =>
    new CloudMirrorStoreError({
      message: err instanceof Error ? err.message : String(err),
      status: 502,
      code: "convex_mirror_error"
    })

  const docToWire = (
    doc: ConvexMirroredSessionDoc,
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
    mode: "convex",

    upsertKeyRing: (input) =>
      Effect.gen(function* () {
        const ownerAccountId = yield* validateIdentifier(input.ownerAccountId, "ownerAccountId")
        const doc = yield* client
          .mutation<ConvexKeyRingDoc>("cloudMirror:upsertKeyRingInternal", {
            ownerAccountId,
            keyEpoch: Math.max(1, Math.floor(input.keyEpoch)),
            wrappedKeyBase64Url: input.wrappedKeyBase64Url.trim(),
            ivBase64Url: input.ivBase64Url.trim(),
            prfSaltBase64Url: input.prfSaltBase64Url.trim(),
            ...(input.credentialId ? { credentialId: input.credentialId.trim() } : {}),
            updatedAtMs: input.nowMs ?? Date.now()
          })
          .pipe(Effect.mapError(mapConvexError))
        return {
          keyEpoch: doc.keyEpoch,
          wrappedKeyBase64Url: doc.wrappedKeyBase64Url,
          ivBase64Url: doc.ivBase64Url,
          prfSaltBase64Url: doc.prfSaltBase64Url,
          ...(doc.credentialId !== undefined ? { credentialId: doc.credentialId } : {}),
          updatedAtMs: doc.updatedAtMs
        }
      }),

    getKeyRing: (ownerAccountId) =>
      client
        .query<ConvexKeyRingDoc | null>("cloudMirror:getKeyRingInternal", {
          ownerAccountId: ownerAccountId.trim()
        })
        .pipe(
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
          Effect.mapError(mapConvexError)
        ),

    upsertMirroredSession: (input) =>
      Effect.gen(function* () {
        const ownerAccountId = yield* validateIdentifier(input.ownerAccountId, "ownerAccountId")
        const originHostId = yield* validateIdentifier(input.originHostId, "originHostId")
        const originSessionId = yield* validateIdentifier(input.originSessionId, "originSessionId")
        const transcriptWire = input.oa3eTranscriptWire.trim()
        if (transcriptWire.length > MAX_TRANSCRIPT_WIRE_CHARS) {
          return yield* Effect.fail(
            new CloudMirrorStoreError({
              message: "Encrypted transcript exceeds maximum mirror payload size.",
              status: 413,
              code: "payload_too_large"
            })
          )
        }

        let inlineOa3eTranscriptWire: string | undefined = transcriptWire
        let transcriptBlobStorageId: string | undefined
        if (transcriptWire.length > INLINE_TRANSCRIPT_MAX_CHARS) {
          const uploadUrl = yield* client
            .mutation<string>("cloudMirror:generateMirrorUploadUrlInternal", {})
            .pipe(Effect.mapError(mapConvexError))
          const uploaded = yield* effectUploadConvexBlob(
            uploadUrl,
            transcriptWire,
            "application/octet-stream"
          ).pipe(Effect.mapError(mapConvexError))
          if (!uploaded.ok || !uploaded.storageId) {
            return yield* Effect.fail(
              new CloudMirrorStoreError({
                message: "Failed to upload encrypted transcript blob.",
                status: 502,
                code: "convex_blob_upload_failed"
              })
            )
          }
          transcriptBlobStorageId = uploaded.storageId
          inlineOa3eTranscriptWire = undefined
        }

        const doc = yield* client
          .mutation<ConvexMirroredSessionDoc>("cloudMirror:upsertMirroredSessionInternal", {
            ownerAccountId,
            originHostId,
            originSessionId,
            hostName: input.hostName.trim().slice(0, 80) || "Psionic Host",
            platform: input.platform.trim().slice(0, 32) || "darwin",
            harness: input.harness.trim().slice(0, 48) || "psionic-code",
            keyEpoch: Math.max(1, Math.floor(input.keyEpoch)),
            latestSeq: Math.max(0, Math.floor(input.latestSeq)),
            updatedAtMs: input.updatedAtMs > 0 ? Math.floor(input.updatedAtMs) : Date.now(),
            oa3eSummaryWire: input.oa3eSummaryWire.trim(),
            ...(inlineOa3eTranscriptWire !== undefined ? { inlineOa3eTranscriptWire } : {}),
            ...(transcriptBlobStorageId !== undefined ? { transcriptBlobStorageId } : {}),
            ...(input.handoffCheckpoint !== undefined
              ? { handoffCheckpointJson: JSON.stringify(input.handoffCheckpoint) }
              : {})
          })
          .pipe(Effect.mapError(mapConvexError))
        return docToWire(doc, transcriptWire)
      }),

    listMirroredSessions: ({ ownerAccountId, originHostId, limit }) =>
      client
        .query<ReadonlyArray<ConvexMirroredSessionDoc>>("cloudMirror:listMirroredSessionsInternal", {
          ownerAccountId: ownerAccountId.trim(),
          ...(originHostId ? { originHostId: originHostId.trim() } : {}),
          ...(limit !== undefined ? { limit } : {})
        })
        .pipe(
          Effect.map((docs) =>
            docs.map((doc) => {
              const wire = docToWire(doc)
              const { oa3eTranscriptWire: _omitHeavy, ...summaryOnly } = wire
              return summaryOnly
            })
          ),
          Effect.mapError(mapConvexError)
        ),

    getMirroredSession: ({ ownerAccountId, originHostId, originSessionId }) =>
      Effect.gen(function* () {
        const res = yield* client
          .query<{ readonly doc: ConvexMirroredSessionDoc; readonly blobUrl: string | null } | null>(
            "cloudMirror:getMirroredSessionInternal",
            {
              ownerAccountId: ownerAccountId.trim(),
              originHostId: originHostId.trim(),
              originSessionId: originSessionId.trim()
            }
          )
          .pipe(Effect.mapError(mapConvexError))
        if (!res) return null
        let transcript = res.doc.inlineOa3eTranscriptWire
        if (transcript === undefined && res.blobUrl !== null) {
          const fetched = yield* effectFetchText(res.blobUrl).pipe(Effect.mapError(mapConvexError))
          if (fetched.ok) {
            transcript = fetched.text
          }
        }
        return docToWire(res.doc, transcript)
      }),

    markContinuedConversation: ({
      ownerAccountId,
      originHostId,
      originSessionId,
      continuedConversationId,
      nowMs
    }) =>
      client
        .mutation<{ readonly updated: boolean }>("cloudMirror:markContinuedConversationInternal", {
          ownerAccountId: ownerAccountId.trim(),
          originHostId: originHostId.trim(),
          originSessionId: originSessionId.trim(),
          continuedConversationId,
          updatedAtMs: nowMs ?? Date.now()
        })
        .pipe(
          Effect.map((r) => r.updated),
          Effect.mapError(mapConvexError)
        ),

    deleteMirroredSession: ({ ownerAccountId, originHostId, originSessionId }) =>
      client
        .mutation<{ readonly deleted: boolean }>("cloudMirror:deleteMirroredSessionInternal", {
          ownerAccountId: ownerAccountId.trim(),
          originHostId: originHostId.trim(),
          originSessionId: originSessionId.trim()
        })
        .pipe(
          Effect.map((r) => r.deleted),
          Effect.mapError(mapConvexError)
        )
  }
}

export class CloudMirrorStore extends Context.Service<CloudMirrorStore, CloudMirrorStoreApi>()(
  "openagents/CloudMirrorStore"
) {
  static readonly makeMemory = makeMemoryCloudMirrorStore

  static readonly layerMemory: Layer.Layer<CloudMirrorStore> = Layer.sync(
    CloudMirrorStore,
    makeMemoryCloudMirrorStore
  )

  static readonly layerFromConvex = (
    config: ConvexAdminClientConfig
  ): Layer.Layer<CloudMirrorStore> =>
    Layer.effect(
      CloudMirrorStore,
      Effect.map(ConvexAdminClient, makeConvexCloudMirrorStore)
    ).pipe(Layer.provide(ConvexAdminClient.layer(config)))

  static readonly layerFromEnv: Layer.Layer<CloudMirrorStore> = Layer.unwrap(
    Effect.sync(() => {
      const cfg = resolveConvexAdminEnv()
      return cfg !== null ? CloudMirrorStore.layerFromConvex(cfg) : CloudMirrorStore.layerMemory
    })
  )
}
