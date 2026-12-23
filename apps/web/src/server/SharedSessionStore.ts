import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { Context, Effect, Layer, Option, Schema } from "effect"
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
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { effectFetchText, effectUploadConvexBlob } from "./http/effectHttp.ts"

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

interface StoredMemoryShare {
  readonly shareId: string
  readonly ownerAccountId?: string | undefined
  readonly visibility: SharedSessionVisibility
  readonly encryptionAlg?: string | undefined
  readonly ivBase64Url?: string | undefined
  readonly ciphertext?: string | undefined
  readonly plaintextSnapshot?: string | undefined
  readonly publicMeta?: SharedSessionPublicMeta | undefined
  readonly byteLength: number
  readonly payloadSha256: string
  readonly revokeSalt: string
  readonly revokeTokenHash: string
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
}

interface ConvexSharedSessionDoc {
  readonly _id: string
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

interface ConvexActiveShareLookup {
  readonly doc: ConvexSharedSessionDoc
  readonly blobUrl: string | null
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

    // `visibility === "public"`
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

const extractPublicMetaFromConvexDoc = (
  doc: ConvexSharedSessionDoc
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

const mapConvexErr = (err: unknown): SharedSessionStoreError =>
  new SharedSessionStoreError({
    message: err instanceof Error ? err.message : String(err),
    status: 502,
    code: "convex_error"
  })

export class SharedSessionStore extends Context.Service<
  SharedSessionStore,
  SharedSessionStoreApi
>()("openagents/SharedSessionStore") {
  static readonly makeMemory = (): SharedSessionStoreApi => {
    const shares = new Map<string, StoredMemoryShare>()

    const getActive = (shareId: string, nowMs?: number | undefined): StoredMemoryShare | null => {
      const clean = shareId.trim()
      if (!isValidShareId(clean)) return null
      const entry = shares.get(clean)
      if (!entry) return null
      const now = resolveNowMs(nowMs)
      if (entry.expiresAtMs !== undefined && now >= entry.expiresAtMs) {
        shares.delete(clean)
        return null
      }
      return entry
    }

    return SharedSessionStore.of({
      mode: "memory",

      createShare: (input) =>
        Effect.gen(function* () {
          const validated = yield* validateCreateShareInput(input)
          const shareId = mintShareId()
          const revokeSalt = mintRevokeSalt()
          const revokeToken = mintRevokeToken()
          const revokeTokenHash = computeShareRevokeHmac(shareId, revokeSalt, revokeToken)

          shares.set(shareId, {
            shareId,
            ...(input.ownerAccountId ? { ownerAccountId: input.ownerAccountId } : {}),
            visibility: validated.visibility,
            ...(validated.encryptionAlg ? { encryptionAlg: validated.encryptionAlg } : {}),
            ...(validated.ivBase64Url ? { ivBase64Url: validated.ivBase64Url } : {}),
            ...(validated.visibility === "e2ee"
              ? { ciphertext: validated.payloadBody }
              : { plaintextSnapshot: validated.payloadBody }),
            ...(validated.publicMeta ? { publicMeta: validated.publicMeta } : {}),
            byteLength: validated.byteLength,
            payloadSha256: validated.payloadSha256,
            revokeSalt,
            revokeTokenHash,
            createdAtMs: validated.createdAtMs,
            ...(validated.expiresAtMs !== undefined ? { expiresAtMs: validated.expiresAtMs } : {})
          })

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
        Effect.sync(() => {
          const entry = getActive(shareId, nowMs)
          if (!entry) return null
          return {
            shareId: entry.shareId,
            visibility: entry.visibility,
            ...(entry.publicMeta ? { publicMeta: entry.publicMeta } : {}),
            createdAtMs: entry.createdAtMs,
            ...(entry.expiresAtMs !== undefined ? { expiresAtMs: entry.expiresAtMs } : {})
          }
        }),

      getShare: (shareId, nowMs) =>
        Effect.sync(() => {
          const entry = getActive(shareId, nowMs)
          if (!entry) return null
          return {
            shareId: entry.shareId,
            visibility: entry.visibility,
            ...(entry.encryptionAlg ? { encryptionAlg: entry.encryptionAlg } : {}),
            ...(entry.ivBase64Url ? { ivBase64Url: entry.ivBase64Url } : {}),
            ...(entry.ciphertext ? { ciphertext: entry.ciphertext } : {}),
            ...(entry.plaintextSnapshot ? { plaintextSnapshot: entry.plaintextSnapshot } : {}),
            ...(entry.publicMeta ? { publicMeta: entry.publicMeta } : {}),
            byteLength: entry.byteLength,
            createdAtMs: entry.createdAtMs,
            ...(entry.expiresAtMs !== undefined ? { expiresAtMs: entry.expiresAtMs } : {})
          }
        }),

      revokeShare: (input) =>
        Effect.gen(function* () {
          const cleanId = input.shareId.trim()
          const entry = getActive(cleanId, input.nowMs)
          if (!entry) {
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
              shareId: entry.shareId,
              revokeSalt: entry.revokeSalt,
              expectedHashHex: entry.revokeTokenHash,
              candidateToken: input.revokeToken
            })
          const ownerMatches =
            input.callerAccountId !== undefined &&
            entry.ownerAccountId !== undefined &&
            input.callerAccountId === entry.ownerAccountId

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
          shares.delete(cleanId)
          return {
            ok: true as const,
            shareId: cleanId,
            revoked: true as const
          }
        })
    })
  }

  static readonly makeConvex = (client: ConvexAdminClientApi): SharedSessionStoreApi => {
    const uploadLargeSharePayload = (
      payloadBody: string,
      contentType: string
    ): Effect.Effect<string, SharedSessionStoreError> =>
      Effect.gen(function* () {
        const uploadUrl = yield* client
          .mutation<string>("shares:generateShareUploadUrlInternal", {})
          .pipe(Effect.mapError(mapConvexErr))
        const uploadRes = yield* effectUploadConvexBlob(uploadUrl, payloadBody, contentType).pipe(
          Effect.mapError(
            (err) =>
              new SharedSessionStoreError({
                message: `Share blob upload failed: ${err.message}`,
                status: 502,
                code: "blob_upload_failed"
              })
          )
        )
        if (!uploadRes.ok || !uploadRes.storageId) {
          return yield* Effect.fail(
            new SharedSessionStoreError({
              message: `Share blob upload failed (HTTP ${uploadRes.status}).`,
              status: 502,
              code: "blob_upload_failed"
            })
          )
        }
        return uploadRes.storageId
      })

    return SharedSessionStore.of({
      mode: "convex",

      createShare: (input) =>
        Effect.gen(function* () {
          const validated = yield* validateCreateShareInput(input)
          const shareId = mintShareId()
          const revokeSalt = mintRevokeSalt()
          const revokeToken = mintRevokeToken()
          const revokeTokenHash = computeShareRevokeHmac(shareId, revokeSalt, revokeToken)

          const payloadUtf8Bytes = Buffer.byteLength(validated.payloadBody, "utf8")
          const storeInBlob = payloadUtf8Bytes > INLINE_SHARED_SESSION_MAX_BYTES
          const blobStorageId = storeInBlob
            ? yield* uploadLargeSharePayload(
                validated.payloadBody,
                validated.visibility === "e2ee"
                  ? "application/octet-stream"
                  : "application/json; charset=utf-8"
              )
            : undefined

          yield* client
            .mutation("shares:createShareInternal", {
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
            })
            .pipe(Effect.mapError(mapConvexErr))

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
          const cleanId = shareId.trim()
          if (!isValidShareId(cleanId)) return null
          const found = yield* client
            .query<ConvexActiveShareLookup | null>("shares:getActiveShareInternal", {
              shareId: cleanId,
              ...(nowMs !== undefined ? { nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))
          if (!found) return null
          const publicMeta = extractPublicMetaFromConvexDoc(found.doc)
          return {
            shareId: found.doc.shareId,
            visibility: found.doc.visibility,
            ...(publicMeta ? { publicMeta } : {}),
            createdAtMs: found.doc.createdAtMs,
            ...(found.doc.expiresAtMs !== undefined ? { expiresAtMs: found.doc.expiresAtMs } : {})
          }
        }),

      getShare: (shareId, nowMs) =>
        Effect.gen(function* () {
          const cleanId = shareId.trim()
          if (!isValidShareId(cleanId)) return null
          const found = yield* client
            .query<ConvexActiveShareLookup | null>("shares:getActiveShareInternal", {
              shareId: cleanId,
              ...(nowMs !== undefined ? { nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))
          if (!found) return null
          const { doc, blobUrl } = found

          let payloadBody =
            doc.visibility === "e2ee" ? doc.inlineCiphertext : doc.inlinePlaintext
          if (payloadBody === undefined) {
            if (!blobUrl) return null
            const fetched = yield* effectFetchText(blobUrl).pipe(
              Effect.mapError(
                (err) =>
                  new SharedSessionStoreError({
                    message: `Failed to fetch share blob: ${err.message}`,
                    status: 502,
                    code: "blob_fetch_failed"
                  })
              )
            )
            if (!fetched.ok) return null
            payloadBody = fetched.text
          }

          const publicMeta = extractPublicMetaFromConvexDoc(doc)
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
          const found = yield* client
            .query<ConvexActiveShareLookup | null>("shares:getActiveShareInternal", {
              shareId: cleanId,
              ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))
          if (!found) {
            return yield* Effect.fail(
              new SharedSessionStoreError({
                message: "Shared session not found or already expired.",
                status: 404,
                code: "not_found"
              })
            )
          }
          const { doc } = found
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

          yield* client
            .mutation("shares:deleteShareInternal", { shareId: cleanId })
            .pipe(Effect.mapError(mapConvexErr))
          return {
            ok: true as const,
            shareId: cleanId,
            revoked: true as const
          }
        })
    })
  }

  static readonly layerMemory = Layer.succeed(SharedSessionStore, SharedSessionStore.makeMemory())

  static readonly layerConvex = (config: ConvexAdminClientConfig) =>
    Layer.succeed(SharedSessionStore, SharedSessionStore.makeConvex(ConvexAdminClient.make(config)))

  static readonly layerFromEnv = Layer.effect(
    SharedSessionStore,
    Effect.sync(() => {
      const convexEnv = resolveConvexAdminEnv()
      if (convexEnv) {
        return SharedSessionStore.makeConvex(ConvexAdminClient.make(convexEnv))
      }
      return SharedSessionStore.makeMemory()
    })
  )
}
