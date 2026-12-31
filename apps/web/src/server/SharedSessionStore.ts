import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type { DbApi } from "@openagentsinc/server-core/server"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import {
  decodeBase64Url,
  encodeBase64Url,
  INLINE_SHARED_SESSION_MAX_BYTES,
  isValidShareId,
  MAX_SHARE_TTL_SECONDS,
  MAX_SHARED_SESSION_BYTES,
  MIN_SHARE_TTL_SECONDS,
  SHARED_SESSION_ENCRYPTION_ALGO,
  SharedSessionSnapshotV1,
  type CreateSharedSessionRequest,
  type CreateSharedSessionResponse,
  type GetSharedSessionResponse,
  type RevokeSharedSessionResponse,
  type SharedSessionPublicMeta,
  type SharedSessionVisibility
} from "@openagentsinc/shared/session-shares.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { type BlobRegistryApi, sharedSessionSnapshotsTable } from "./db/index.ts"
import {
  acquireAmbientOrEnvEffuseDeps,
  createLazyIsolatedEffuseDeps,
  makeBlobRegistryFromDbAndStorage,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "./domains/d2-d3-e2ee-conversations/runtimeEnv.ts"

export class SharedSessionStoreError extends Schema.TaggedError<
  SharedSessionStoreError,
  { readonly brand: unique symbol }
>()("SharedSessionStoreError", {
  message: Schema.String,
  status: Schema.Number,
  code: Schema.String
}) {}

export interface SharedSessionMetaSummary {
  readonly shareId: string
  readonly visibility: SharedSessionVisibility
  readonly publicMeta?: SharedSessionPublicMeta | undefined
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
}

export interface CreateShareStoreInput extends CreateSharedSessionRequest {
  readonly ownerAccountId?: string | undefined
  readonly nowMs?: number | undefined
}

export interface RevokeShareStoreInput {
  readonly shareId: string
  readonly revokeToken?: string | undefined
  readonly callerAccountId?: string | undefined
  readonly nowMs?: number | undefined
}

export interface SharedSessionStoreApi {
  readonly mode: "convex" | "memory"
  readonly createShare: (
    input: CreateShareStoreInput
  ) => Effect.Effect<CreateSharedSessionResponse, SharedSessionStoreError>
  readonly getShareMeta: (
    shareId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<SharedSessionMetaSummary | null, SharedSessionStoreError>
  readonly getShare: (
    shareId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<GetSharedSessionResponse | null, SharedSessionStoreError>
  readonly revokeShare: (
    input: RevokeShareStoreInput
  ) => Effect.Effect<RevokeSharedSessionResponse, SharedSessionStoreError>
}

interface SharedSessionSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly shareId: string
  readonly ownerAccountId?: string | undefined
  readonly visibility: SharedSessionVisibility
  readonly encryptionAlg?: string | undefined
  readonly ivBase64Url?: string | undefined
  readonly inlineCiphertext?: string | undefined
  readonly inlinePlaintext?: string | undefined
  readonly blobStorageId?: string | undefined
  readonly byteLength: number
  readonly payloadSha256: string
  readonly revokeSalt: string
  readonly revokeTokenHash: string
  readonly publicTitle?: string | undefined
  readonly publicProject?: string | undefined
  readonly publicStepCount?: number | undefined
  readonly publicTurnCount?: number | undefined
  readonly publicModelNames?: ReadonlyArray<string> | undefined
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
  readonly revokedAtMs?: number | undefined
}

const mintShareId = (): string => `shr_${encodeBase64Url(randomBytes(18))}`
const mintRevokeSalt = (): string => encodeBase64Url(randomBytes(16))
const mintRevokeToken = (): string => `shr_rev_${encodeBase64Url(randomBytes(32))}`

export const computeShareRevokeHmac = (
  shareId: string,
  revokeSalt: string,
  revokeToken: string
): string =>
  createHmac("sha256", `oa-share-revoke-hmac-v1:${revokeSalt}`)
    .update(`${shareId}:${revokeToken}`)
    .digest("hex")

export const verifyShareRevokeHmac = (params: {
  readonly shareId: string
  readonly revokeSalt: string
  readonly expectedHashHex: string
  readonly candidateToken: string
}): boolean => {
  const trimmed = params.candidateToken.trim()
  if (trimmed.length === 0 || params.expectedHashHex.length !== 64) return false
  const actualHex = computeShareRevokeHmac(params.shareId, params.revokeSalt, trimmed)
  const a = Buffer.from(actualHex, "hex")
  const b = Buffer.from(params.expectedHashHex, "hex")
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b)
}

const resolveNowMs = (nowMs?: number | undefined): number =>
  nowMs !== undefined && Number.isFinite(nowMs) && nowMs >= 0 ? Math.floor(nowMs) : Date.now()

interface ValidatedCreateShare {
  readonly visibility: SharedSessionVisibility
  readonly encryptionAlg?: string | undefined
  readonly ivBase64Url?: string | undefined
  readonly payloadBody: string
  readonly publicMeta?: SharedSessionPublicMeta | undefined
  readonly byteLength: number
  readonly payloadSha256: string
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
}

const validateCreateShareInput = (
  input: CreateShareStoreInput
): Effect.Effect<ValidatedCreateShare, SharedSessionStoreError> =>
  Effect.gen(function* () {
    const now = resolveNowMs(input.nowMs)
    let expiresAtMs: number | undefined
    if (input.ttlSeconds !== undefined) {
      if (
        !Number.isFinite(input.ttlSeconds) ||
        input.ttlSeconds < MIN_SHARE_TTL_SECONDS ||
        input.ttlSeconds > MAX_SHARE_TTL_SECONDS
      ) {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: `ttlSeconds must be between ${MIN_SHARE_TTL_SECONDS} and ${MAX_SHARE_TTL_SECONDS}.`,
            status: 400,
            code: "invalid_ttl"
          })
        )
      }
      expiresAtMs = now + Math.round(input.ttlSeconds) * 1_000
    }

    if (input.visibility === "e2ee") {
      if (input.plaintextSnapshot !== undefined || input.publicMeta !== undefined) {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: "Encrypted shares must not include plaintextSnapshot or publicMeta.",
            status: 400,
            code: "invalid_e2ee_payload"
          })
        )
      }
      if (input.encryptionAlg !== SHARED_SESSION_ENCRYPTION_ALGO) {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: `Unsupported encryption algorithm "${String(input.encryptionAlg)}".`,
            status: 400,
            code: "unsupported_algorithm"
          })
        )
      }
      const ivStr = input.ivBase64Url?.trim() ?? ""
      const ciphertext = input.ciphertext?.trim() ?? ""
      if (!ivStr || !ciphertext) {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: "Encrypted share requires ivBase64Url and ciphertext.",
            status: 400,
            code: "missing_ciphertext"
          })
        )
      }
      let ivBytes: Uint8Array
      let cipherBytes: Uint8Array
      try {
        ivBytes = decodeBase64Url(ivStr)
        cipherBytes = decodeBase64Url(ciphertext)
      } catch {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: "ivBase64Url and ciphertext must be valid base64url strings.",
            status: 400,
            code: "invalid_base64url"
          })
        )
      }
      if (ivBytes.byteLength !== 12) {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: "AES-256-GCM IV must be 12 bytes.",
            status: 400,
            code: "invalid_iv"
          })
        )
      }
      if (cipherBytes.byteLength < 17 || cipherBytes.byteLength > MAX_SHARED_SESSION_BYTES) {
        return yield* Effect.fail(
          new SharedSessionStoreError({
            message: `Encrypted share payload exceeds limit or is truncated (${cipherBytes.byteLength} bytes).`,
            status: cipherBytes.byteLength > MAX_SHARED_SESSION_BYTES ? 413 : 400,
            code:
              cipherBytes.byteLength > MAX_SHARED_SESSION_BYTES
                ? "payload_too_large"
                : "invalid_ciphertext"
          })
        )
      }
      return {
        visibility: "e2ee",
        encryptionAlg: SHARED_SESSION_ENCRYPTION_ALGO,
        ivBase64Url: ivStr,
        payloadBody: ciphertext,
        byteLength: cipherBytes.byteLength,
        payloadSha256: sha256Hex(ciphertext),
        createdAtMs: now,
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
      }
    }

    const rawPlaintext = input.plaintextSnapshot ?? ""
    const rawBytes = Buffer.byteLength(rawPlaintext, "utf8")
    if (rawBytes === 0 || rawBytes > MAX_SHARED_SESSION_BYTES) {
      return yield* Effect.fail(
        new SharedSessionStoreError({
          message:
            rawBytes === 0
              ? "Public share requires plaintextSnapshot."
              : `Shared session exceeds ${MAX_SHARED_SESSION_BYTES} byte limit.`,
          status: rawBytes === 0 ? 400 : 413,
          code: rawBytes === 0 ? "missing_plaintext" : "payload_too_large"
        })
      )
    }

    const secretScan = scanAtifForSecrets(rawPlaintext)
    if (!secretScan.ok) {
      return yield* Effect.fail(
        new SharedSessionStoreError({
          message: secretScan.reason,
          status: 422,
          code: "secret_detected"
        })
      )
    }

    let parsedObj: unknown
    try {
      parsedObj = JSON.parse(rawPlaintext)
    } catch {
      return yield* Effect.fail(
        new SharedSessionStoreError({
          message: "plaintextSnapshot is not valid JSON.",
          status: 400,
          code: "invalid_json"
        })
      )
    }
    const decodedOpt = Schema.decodeUnknownOption(SharedSessionSnapshotV1)(parsedObj)
    if (Option.isNone(decodedOpt)) {
      return yield* Effect.fail(
        new SharedSessionStoreError({
          message: "plaintextSnapshot does not match SharedSessionSnapshotV1 schema.",
          status: 400,
          code: "invalid_snapshot_schema"
        })
      )
    }
    const snap = decodedOpt.value
    const atifScan = scanAtifForSecrets(snap.canonicalAtifJsonl)
    if (!atifScan.ok) {
      return yield* Effect.fail(
        new SharedSessionStoreError({
          message: atifScan.reason,
          status: 422,
          code: "secret_detected"
        })
      )
    }

    const publicMeta: SharedSessionPublicMeta = {
      title: snap.title.slice(0, 140),
      project: snap.project.slice(0, 120),
      stepCount: snap.stepCount,
      turnCount: snap.turnCount,
      modelNames: [...snap.modelNames].slice(0, 12)
    }
    return {
      visibility: "public",
      payloadBody: rawPlaintext,
      publicMeta,
      byteLength: rawBytes,
      payloadSha256: sha256Hex(rawPlaintext),
      createdAtMs: now,
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
    }
  })

const extractPublicMetaFromSqlDoc = (
  doc: SharedSessionSqlDoc
): SharedSessionPublicMeta | undefined => {
  if (doc.visibility !== "public" || doc.publicTitle === undefined) return undefined
  return {
    title: doc.publicTitle,
    project: doc.publicProject ?? "",
    stepCount: doc.publicStepCount ?? 0,
    turnCount: doc.publicTurnCount ?? 0,
    modelNames: [...(doc.publicModelNames ?? [])]
  }
}

const mapDbErr = (err: unknown): SharedSessionStoreError =>
  err instanceof SharedSessionStoreError
    ? err
    : new SharedSessionStoreError({
        message: err instanceof Error ? err.message : String(err),
        status: 503,
        code: "share_storage_error"
      })

export class SharedSessionStore extends Context.Service<
  SharedSessionStore,
  SharedSessionStoreApi
>()("openagents/SharedSessionStore") {
  static readonly makeEffuseDb = (deps: {
    readonly db: DbApi
    readonly blobRegistry?: BlobRegistryApi | undefined
    readonly mode?: "convex" | "memory" | undefined
  }): SharedSessionStoreApi => {
    const { db } = deps
    const q = db.quoteIdent
    let lazyBlobReg: BlobRegistryApi | null = deps.blobRegistry ?? null

    const getBlobRegistry = (): Effect.Effect<BlobRegistryApi> => {
      if (lazyBlobReg !== null) return Effect.succeed(lazyBlobReg)
      return Effect.map(makeBlobRegistryFromDbAndStorage(db), (reg) => {
        lazyBlobReg = reg
        return reg
      })
    }

    const loadActiveShareDoc = (
      shareId: string,
      nowMs?: number | undefined
    ): Effect.Effect<SharedSessionSqlDoc | null, SharedSessionStoreError> =>
      Effect.gen(function* () {
        const cleanId = shareId.trim()
        if (!isValidShareId(cleanId)) return null
        const doc = yield* queryFirstCatalogDoc<SharedSessionSqlDoc>(
          db,
          sharedSessionSnapshotsTable,
          `WHERE ${q("share_id")} = ?`,
          [cleanId]
        ).pipe(Effect.mapError(mapDbErr))
        if (!doc || doc.revokedAtMs !== undefined) return null
        const now = resolveNowMs(nowMs)
        if (doc.expiresAtMs !== undefined && now >= doc.expiresAtMs) {
          yield* db
            .exec(
              `DELETE FROM ${q(sharedSessionSnapshotsTable.sqlName)} WHERE ${q("id")} = ?`,
              [doc._id],
              { role: "write" }
            )
            .pipe(Effect.ignore)
          if (doc.blobStorageId) {
            const reg = yield* getBlobRegistry()
            yield* reg.deleteBlob(doc.blobStorageId).pipe(Effect.ignore)
          }
          return null
        }
        return doc
      })

    return SharedSessionStore.of({
      mode: deps.mode ?? "memory",

      createShare: (input) =>
        Effect.gen(function* () {
          const validated = yield* validateCreateShareInput(input)
          const shareId = mintShareId()
          const revokeSalt = mintRevokeSalt()
          const revokeToken = mintRevokeToken()
          const revokeTokenHash = computeShareRevokeHmac(shareId, revokeSalt, revokeToken)

          const payloadUtf8Bytes = Buffer.byteLength(validated.payloadBody, "utf8")
          const storeInBlob = payloadUtf8Bytes > INLINE_SHARED_SESSION_MAX_BYTES
          let blobStorageId: string | undefined
          if (storeInBlob) {
            const reg = yield* getBlobRegistry()
            const savedBlob = yield* reg
              .putBlob({
                accountId: input.ownerAccountId ?? null,
                contentType:
                  validated.visibility === "e2ee"
                    ? "application/octet-stream"
                    : "application/json; charset=utf-8",
                bytes: Buffer.from(validated.payloadBody, "utf8"),
                createdAtMs: validated.createdAtMs,
                expiresAtMs: validated.expiresAtMs ?? null
              })
              .pipe(Effect.mapError(mapDbErr))
            blobStorageId = savedBlob.blobId
          }

          yield* upsertCatalogDoc<SharedSessionSqlDoc>(
            db,
            sharedSessionSnapshotsTable,
            {
              shareId,
              ...(input.ownerAccountId ? { ownerAccountId: input.ownerAccountId } : {}),
              visibility: validated.visibility,
              ...(validated.encryptionAlg ? { encryptionAlg: validated.encryptionAlg } : {}),
              ...(validated.ivBase64Url ? { ivBase64Url: validated.ivBase64Url } : {}),
              ...(!storeInBlob && validated.visibility === "e2ee"
                ? { inlineCiphertext: validated.payloadBody }
                : {}),
              ...(!storeInBlob && validated.visibility === "public"
                ? { inlinePlaintext: validated.payloadBody }
                : {}),
              ...(blobStorageId ? { blobStorageId } : {}),
              byteLength: validated.byteLength,
              payloadSha256: validated.payloadSha256,
              revokeSalt,
              revokeTokenHash,
              ...(validated.publicMeta
                ? {
                    publicTitle: validated.publicMeta.title,
                    publicProject: validated.publicMeta.project,
                    publicStepCount: validated.publicMeta.stepCount,
                    publicTurnCount: validated.publicMeta.turnCount,
                    publicModelNames: [...validated.publicMeta.modelNames]
                  }
                : {}),
              createdAtMs: validated.createdAtMs,
              ...(validated.expiresAtMs !== undefined ? { expiresAtMs: validated.expiresAtMs } : {})
            },
            validated.createdAtMs
          ).pipe(Effect.mapError(mapDbErr))

          return {
            ok: true as const,
            shareId,
            revokeToken,
            visibility: validated.visibility,
            createdAtMs: validated.createdAtMs,
            ...(validated.expiresAtMs !== undefined ? { expiresAtMs: validated.expiresAtMs } : {})
          }
        }),

      getShareMeta: (shareId, nowMs) =>
        Effect.gen(function* () {
          const doc = yield* loadActiveShareDoc(shareId, nowMs)
          if (!doc) return null
          const publicMeta = extractPublicMetaFromSqlDoc(doc)
          return {
            shareId: doc.shareId,
            visibility: doc.visibility,
            ...(publicMeta ? { publicMeta } : {}),
            createdAtMs: doc.createdAtMs,
            ...(doc.expiresAtMs !== undefined ? { expiresAtMs: doc.expiresAtMs } : {})
          }
        }),

      getShare: (shareId, nowMs) =>
        Effect.gen(function* () {
          const doc = yield* loadActiveShareDoc(shareId, nowMs)
          if (!doc) return null

          let payloadBody =
            doc.visibility === "e2ee" ? doc.inlineCiphertext : doc.inlinePlaintext
          if (payloadBody === undefined) {
            if (!doc.blobStorageId) return null
            const reg = yield* getBlobRegistry()
            const blobOpt = yield* reg.getBlobBytes(doc.blobStorageId).pipe(Effect.option)
            if (Option.isNone(blobOpt)) return null
            payloadBody = Buffer.from(blobOpt.value.bytes).toString("utf8")
          }

          const publicMeta = extractPublicMetaFromSqlDoc(doc)
          return {
            shareId: doc.shareId,
            visibility: doc.visibility,
            ...(doc.encryptionAlg ? { encryptionAlg: doc.encryptionAlg } : {}),
            ...(doc.ivBase64Url ? { ivBase64Url: doc.ivBase64Url } : {}),
            ...(doc.visibility === "e2ee"
              ? { ciphertext: payloadBody }
              : { plaintextSnapshot: payloadBody }),
            ...(publicMeta ? { publicMeta } : {}),
            byteLength: doc.byteLength,
            createdAtMs: doc.createdAtMs,
            ...(doc.expiresAtMs !== undefined ? { expiresAtMs: doc.expiresAtMs } : {})
          }
        }),

      revokeShare: (input) =>
        Effect.gen(function* () {
          const cleanId = input.shareId.trim()
          if (!isValidShareId(cleanId)) {
            return yield* Effect.fail(
              new SharedSessionStoreError({
                message: "Shared session not found.",
                status: 404,
                code: "not_found"
              })
            )
          }
          const doc = yield* loadActiveShareDoc(cleanId, input.nowMs)
          if (!doc) {
            return yield* Effect.fail(
              new SharedSessionStoreError({
                message: "Shared session not found or already expired.",
                status: 404,
                code: "not_found"
              })
            )
          }

          const hmacMatches =
            input.revokeToken !== undefined &&
            verifyShareRevokeHmac({
              shareId: doc.shareId,
              revokeSalt: doc.revokeSalt,
              expectedHashHex: doc.revokeTokenHash,
              candidateToken: input.revokeToken
            })
          const ownerMatches =
            input.callerAccountId !== undefined &&
            doc.ownerAccountId !== undefined &&
            input.callerAccountId === doc.ownerAccountId

          if (!hmacMatches && !ownerMatches) {
            return yield* Effect.fail(
              new SharedSessionStoreError({
                message:
                  input.revokeToken || input.callerAccountId
                    ? "Invalid revocation credentials for this shared session."
                    : "Revocation token or owner authentication is required.",
                status: input.revokeToken || input.callerAccountId ? 403 : 401,
                code: input.revokeToken || input.callerAccountId ? "forbidden" : "unauthorized"
              })
            )
          }

          yield* db
            .exec(
              `DELETE FROM ${q(sharedSessionSnapshotsTable.sqlName)} WHERE ${q("id")} = ?`,
              [doc._id],
              { role: "write" }
            )
            .pipe(Effect.mapError(mapDbErr))

          if (doc.blobStorageId) {
            const reg = yield* getBlobRegistry()
            yield* reg.deleteBlob(doc.blobStorageId).pipe(Effect.ignore)
          }

          return {
            ok: true as const,
            shareId: cleanId,
            revoked: true as const
          }
        })
    })
  }

  static readonly makeMemory = (): SharedSessionStoreApi => {
    const lazy = createLazyIsolatedEffuseDeps()
    let cached: SharedSessionStoreApi | null = null

    const getStore = (): Effect.Effect<SharedSessionStoreApi, SharedSessionStoreError> => {
      if (cached !== null) return Effect.succeed(cached)
      return lazy.getDeps().pipe(
        Effect.map((deps) => {
          if (cached === null) {
            cached = SharedSessionStore.makeEffuseDb({
              db: deps.db,
              blobRegistry: deps.blobRegistry,
              mode: "memory"
            })
          }
          return cached
        }),
        Effect.mapError(mapDbErr)
      )
    }

    return SharedSessionStore.of({
      mode: "memory",
      createShare: (input) => Effect.flatMap(getStore(), (s) => s.createShare(input)),
      getShareMeta: (id, now) => Effect.flatMap(getStore(), (s) => s.getShareMeta(id, now)),
      getShare: (id, now) => Effect.flatMap(getStore(), (s) => s.getShare(id, now)),
      revokeShare: (input) => Effect.flatMap(getStore(), (s) => s.revokeShare(input))
    })
  }

  static readonly layerEffuseDb = (deps: {
    readonly db: DbApi
    readonly blobRegistry?: BlobRegistryApi | undefined
  }): Layer.Layer<SharedSessionStore> =>
    Layer.succeed(SharedSessionStore, SharedSessionStore.makeEffuseDb(deps))

  static readonly layerMemory = Layer.sync(SharedSessionStore, SharedSessionStore.makeMemory)

  static readonly layerFromEnv = Layer.effect(
    SharedSessionStore,
    Effect.gen(function* () {
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      return SharedSessionStore.makeEffuseDb({
        db: deps.db,
        blobRegistry: deps.blobRegistry,
        mode: deps.isEphemeralMemory ? "memory" : "convex"
      })
    })
  )
}
