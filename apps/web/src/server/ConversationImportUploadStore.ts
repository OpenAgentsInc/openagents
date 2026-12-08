/**
 * Serverless-safe, account-scoped, `oa_v2:`-encrypted multi-part upload store
 * for large conversation imports (`POST /api/v1/conversations/import/uploads*`).
 *
 * Security & durability invariants:
 * - Zero in-memory or local-disk state between serverless invocations in Convex
 *   mode (`makeConvex`): upload metadata lives in `atifTraceUploads` (scoped by
 *   `accountId` with a 1-hour `expiresMs`), and encrypted part bytes (`oa_v2:`)
 *   live in Convex File Storage referenced by tiny chunk pointer rows in
 *   `atifTraceUploadChunks`.
 * - Every part and metadata payload is envelope-encrypted at rest under the
 *   uploading account's DEK (`oa_v2:`, `tableName: "conversationImportUploads"`).
 * - Unknown, foreign-account, or expired uploads fail closed with HTTP `404`.
 * - Missing part indices at completion fail with HTTP `409 Conflict` without
 *   discarding already-uploaded parts so callers can upload missing parts and retry.
 * - Parts are deleted immediately after successful completion or explicit abort.
 */
import { createHash, randomUUID } from "node:crypto"
import { Context, Effect, Layer, Option, Schema } from "effect"
import type { ImportConversationFormat } from "@openagentsinc/shared/atif-conversation-import.ts"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { ConversationImportError } from "./ConversationImportService.ts"
import {
  EncryptionKeyService,
  hasVaultV2BytesPrefix,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"

/** Maximum raw byte size per uploaded part (3.5 MB, safely below Vercel's ~4.5 MB payload limit). */
export const MAX_IMPORT_UPLOAD_PART_BYTES = 3_500_000

/** Maximum number of parts per multi-part conversation import upload (32 * 3.5 MB = 112 MB encoded). */
export const MAX_IMPORT_UPLOAD_PARTS = 32

/** Lifetime of an incomplete upload session before automatic expiration (1 hour). */
export const IMPORT_UPLOAD_TTL_MS = 60 * 60 * 1_000

const UPLOAD_TABLE_NAME = "conversationImportUploads"
const UPLOAD_KIND_MARKER = "conv_import_v1"

export type ImportContentEncoding = "identity" | "gzip+base64"

export interface ImportUploadMetadata {
  readonly contentEncoding?: ImportContentEncoding | undefined
  readonly format?: ImportConversationFormat | undefined
  readonly source?: string | undefined
  readonly title?: string | undefined
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly workspace?: string | undefined
  readonly model?: string | undefined
  readonly redact?: boolean | undefined
  readonly archiveTrace?: boolean | undefined
}

export interface StartImportUploadReceipt {
  readonly uploadId: string
  readonly maxPartBytes: number
  readonly maxParts: number
  readonly expiresAtMs: number
}

export interface PutImportUploadPartReceipt {
  readonly ok: true
  readonly uploadId: string
  readonly index: number
  readonly byteLength: number
  readonly sha256: string
}

export interface AssembledImportUpload {
  readonly uploadId: string
  readonly metadata: ImportUploadMetadata
  readonly joinedBytes: Buffer
  readonly partCount: number
  readonly totalBytes: number
  readonly sha256: string
}

export interface RawStoredImportUploadInspection {
  readonly uploadId: string
  readonly accountId: string
  readonly storedMetadata: string
  readonly metadataEncrypted: boolean
  readonly expiresAtMs: number
  readonly parts: ReadonlyArray<{
    readonly index: number
    readonly byteLength: number
    readonly sha256: string
    readonly encrypted: boolean
    readonly storedBytes: Uint8Array
  }>
}

export interface ConversationImportUploadStoreOptions {
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
  readonly ttlMs?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface ConversationImportUploadStoreApi {
  readonly mode: "convex" | "memory"
  readonly startUpload: (
    accountId: string,
    metadata?: ImportUploadMetadata
  ) => Effect.Effect<StartImportUploadReceipt, ConversationImportError>
  readonly putPart: (
    accountId: string,
    uploadId: string,
    partIndex: number,
    bytes: Uint8Array,
    expectedSha256?: string | undefined
  ) => Effect.Effect<PutImportUploadPartReceipt, ConversationImportError>
  readonly assembleUpload: (
    accountId: string,
    uploadId: string,
    partCount: number,
    expectedSha256?: string | undefined
  ) => Effect.Effect<AssembledImportUpload, ConversationImportError>
  readonly cleanupUpload: (accountId: string, uploadId: string) => Effect.Effect<void>
  readonly abortUpload: (
    accountId: string,
    uploadId: string
  ) => Effect.Effect<{ readonly ok: true; readonly uploadId: string; readonly aborted: true }, ConversationImportError>
  readonly getRawStoredUploadForInspection?: (
    accountId: string,
    uploadId: string
  ) => Effect.Effect<RawStoredImportUploadInspection | null>
}

interface ConvexChunkUploadDoc {
  readonly uploadId: string
  readonly accountId: string
  readonly externalSessionId?: string | undefined
  readonly title?: string | undefined
  readonly totalChunks: number
  readonly totalBytes: number
  readonly expectedSha256: string
  readonly createdMs: number
  readonly expiresMs: number
}

interface ConvexChunkRow {
  readonly chunkIndex: number
  readonly sha256: string
  readonly data: string
  readonly byteLength: number
}

interface ConvexPartPointer {
  readonly v: 1
  readonly storageId: string
  readonly encrypted: boolean
  readonly byteLength: number
  readonly sha256: string
}

interface StoredMemoryPart {
  readonly index: number
  readonly byteLength: number
  readonly sha256: string
  readonly encrypted: boolean
  readonly storedBytes: Uint8Array
}

interface StoredMemoryUpload {
  readonly uploadId: string
  readonly accountId: string
  readonly storedMetadata: string
  readonly metadataEncrypted: boolean
  readonly createdAtMs: number
  readonly expiresAtMs: number
  readonly parts: Map<number, StoredMemoryPart>
}

const makeImportUploadId = (): string => `iupl_${randomUUID().replace(/-/g, "")}`

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const mapCryptoError = (err: VaultCryptoError): ConversationImportError =>
  new ConversationImportError(err.message, err.status, err.reason)

const mapConvexError = (err: ConvexAdminError): ConversationImportError => {
  const msg = err.message || "Convex upload storage error."
  if (/TraceUploadNotFoundError|not found/i.test(msg)) {
    return new ConversationImportError("Upload session not found.", 404, "upload_not_found")
  }
  return new ConversationImportError(
    msg,
    err.status >= 400 && err.status < 600 ? err.status : 502,
    "upload_storage_error"
  )
}

const shouldForceEncrypt = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined
): boolean | undefined => {
  if (encryptAtRest !== undefined) return encryptAtRest
  if (!encryptionService) return undefined
  if (encryptionService.kmsProviderKind === "local_dev") return true
  return undefined
}

const validatePartIndex = (partIndex: number): ConversationImportError | null => {
  if (!Number.isInteger(partIndex) || partIndex < 0) {
    return new ConversationImportError(
      `Part index must be a non-negative integer (got ${String(partIndex)}).`,
      400,
      "invalid_part_index"
    )
  }
  if (partIndex >= MAX_IMPORT_UPLOAD_PARTS) {
    return new ConversationImportError(
      `Part index ${partIndex} exceeds maximum of ${MAX_IMPORT_UPLOAD_PARTS} parts (0..${MAX_IMPORT_UPLOAD_PARTS - 1}).`,
      400,
      "too_many_parts"
    )
  }
  return null
}

const validatePartCount = (partCount: number): ConversationImportError | null => {
  if (!Number.isInteger(partCount) || partCount < 1 || partCount > MAX_IMPORT_UPLOAD_PARTS) {
    return new ConversationImportError(
      `partCount must be an integer between 1 and ${MAX_IMPORT_UPLOAD_PARTS}.`,
      400,
      "invalid_part_count"
    )
  }
  return null
}

const validatePartBytes = (
  bytes: Uint8Array,
  expectedSha256?: string | undefined
): { readonly ok: true; readonly sha256: string } | { readonly ok: false; readonly err: ConversationImportError } => {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      err: new ConversationImportError("Upload part body must not be empty.", 400, "empty_part")
    }
  }
  if (bytes.byteLength > MAX_IMPORT_UPLOAD_PART_BYTES) {
    return {
      ok: false,
      err: new ConversationImportError(
        `Upload part (${bytes.byteLength} bytes) exceeds the ${MAX_IMPORT_UPLOAD_PART_BYTES} byte limit.`,
        413,
        "part_too_large"
      )
    }
  }
  const actualSha = sha256Hex(bytes)
  const cleanExpected = expectedSha256?.trim().toLowerCase()
  if (cleanExpected && cleanExpected.length > 0 && cleanExpected !== actualSha) {
    return {
      ok: false,
      err: new ConversationImportError(
        "Upload part SHA-256 checksum mismatch.",
        400,
        "part_sha256_mismatch"
      )
    }
  }
  return { ok: true, sha256: actualSha }
}

const sanitizeMetadata = (input?: ImportUploadMetadata): ImportUploadMetadata => {
  if (!input) return {}
  return {
    ...(input.contentEncoding !== undefined ? { contentEncoding: input.contentEncoding } : {}),
    ...(input.format !== undefined ? { format: input.format } : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    ...(input.access !== undefined ? { access: input.access } : {}),
    ...(input.memberAccountIds !== undefined ? { memberAccountIds: [...input.memberAccountIds] } : {}),
    ...(input.tags !== undefined ? { tags: [...input.tags] } : {}),
    ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.redact !== undefined ? { redact: input.redact } : {}),
    ...(input.archiveTrace !== undefined ? { archiveTrace: input.archiveTrace } : {})
  }
}

const JsonUnknownFromString = Schema.fromJsonString(Schema.Unknown)

const parseMetadataJson = (raw: string): ImportUploadMetadata => {
  if (raw.trim().length === 0) return {}
  const decoded = Schema.decodeUnknownOption(JsonUnknownFromString)(raw)
  if (Option.isNone(decoded)) return {}
  const parsed = decoded.value
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
  return sanitizeMetadata(parsed as ImportUploadMetadata)
}

const parsePartPointer = (raw: string): ConvexPartPointer | null => {
  const decoded = Schema.decodeUnknownOption(JsonUnknownFromString)(raw)
  if (Option.isNone(decoded)) return null
  const parsed = decoded.value
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>
  if (
    rec["v"] === 1 &&
    typeof rec["storageId"] === "string" &&
    rec["storageId"].length > 0 &&
    typeof rec["byteLength"] === "number" &&
    typeof rec["sha256"] === "string"
  ) {
    return {
      v: 1,
      storageId: rec["storageId"],
      encrypted: rec["encrypted"] === true,
      byteLength: rec["byteLength"],
      sha256: rec["sha256"]
    }
  }
  return null
}

const encryptMetadataString = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined,
  accountId: string,
  uploadId: string,
  metadata: ImportUploadMetadata
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, ConversationImportError> => {
  const plaintext = JSON.stringify(sanitizeMetadata(metadata))
  if (!encryptionService) {
    return Effect.succeed({ encrypted: false, value: plaintext })
  }
  const forceEncrypt = shouldForceEncrypt(encryptionService, encryptAtRest)
  return encryptionService
    .encryptRecordString({
      tableName: UPLOAD_TABLE_NAME,
      tenantScope: "account",
      tenantId: accountId,
      recordId: uploadId,
      plaintext,
      subPurpose: "metadata",
      ...(forceEncrypt !== undefined ? { forceEncrypt } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, value: res.value })),
      Effect.mapError(mapCryptoError)
    )
}

const decryptMetadataString = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  uploadId: string,
  stored: string | undefined
): Effect.Effect<ImportUploadMetadata, ConversationImportError> => {
  if (!stored || stored.trim().length === 0) return Effect.succeed({})
  if (!isVaultCryptoV2Envelope(stored)) {
    return Effect.succeed(parseMetadataJson(stored))
  }
  if (!encryptionService) {
    return Effect.fail(
      new ConversationImportError(
        "Encrypted import upload metadata requires EncryptionKeyService.",
        503,
        "kms_unconfigured"
      )
    )
  }
  return encryptionService
    .decryptRecordString({
      tableName: UPLOAD_TABLE_NAME,
      tenantScope: "account",
      tenantId: accountId,
      recordId: uploadId,
      stored,
      subPurpose: "metadata"
    })
    .pipe(Effect.map(parseMetadataJson), Effect.mapError(mapCryptoError))
}

const encryptPartBytes = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined,
  accountId: string,
  uploadId: string,
  partIndex: number,
  bytes: Uint8Array
): Effect.Effect<{ readonly encrypted: boolean; readonly bytes: Uint8Array }, ConversationImportError> => {
  if (!encryptionService) {
    return Effect.succeed({ encrypted: false, bytes })
  }
  const forceEncrypt = shouldForceEncrypt(encryptionService, encryptAtRest)
  return encryptionService
    .encryptRecordBytes({
      tableName: UPLOAD_TABLE_NAME,
      tenantScope: "account",
      tenantId: accountId,
      recordId: uploadId,
      plaintext: bytes,
      subPurpose: `part_${partIndex}`,
      ...(forceEncrypt !== undefined ? { forceEncrypt } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, bytes: res.bytes })),
      Effect.mapError(mapCryptoError)
    )
}

const decryptPartBytes = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  uploadId: string,
  partIndex: number,
  stored: Uint8Array
): Effect.Effect<Uint8Array, ConversationImportError> => {
  if (!hasVaultV2BytesPrefix(stored)) {
    return Effect.succeed(stored)
  }
  const asUtf8 = Buffer.from(stored).toString("utf8")
  if (!isVaultCryptoV2Envelope(asUtf8)) {
    return Effect.succeed(stored)
  }
  if (!encryptionService) {
    return Effect.fail(
      new ConversationImportError(
        "Encrypted import upload part requires EncryptionKeyService.",
        503,
        "kms_unconfigured"
      )
    )
  }
  return encryptionService
    .decryptRecordBytes({
      tableName: UPLOAD_TABLE_NAME,
      tenantScope: "account",
      tenantId: accountId,
      recordId: uploadId,
      stored,
      subPurpose: `part_${partIndex}`
    })
    .pipe(Effect.mapError(mapCryptoError))
}

const checkMissingPartIndices = (
  partCount: number,
  hasIndex: (index: number) => boolean
): ConversationImportError | null => {
  const missing: Array<number> = []
  for (let i = 0; i < partCount; i += 1) {
    if (!hasIndex(i)) missing.push(i)
  }
  if (missing.length > 0) {
    return new ConversationImportError(
      `Missing upload part(s): ${missing.join(", ")} (expected ${partCount} parts: 0..${partCount - 1}).`,
      409,
      "missing_part"
    )
  }
  return null
}

const verifyJoinedSha256 = (
  joinedBytes: Buffer,
  expectedSha256?: string | undefined
): { readonly ok: true; readonly sha256: string } | { readonly ok: false; readonly err: ConversationImportError } => {
  const actualSha = sha256Hex(joinedBytes)
  const cleanExpected = expectedSha256?.trim().toLowerCase()
  if (cleanExpected && cleanExpected.length > 0 && cleanExpected !== actualSha) {
    return {
      ok: false,
      err: new ConversationImportError(
        `Assembled upload SHA-256 mismatch (expected ${cleanExpected}, got ${actualSha}).`,
        400,
        "sha256_mismatch"
      )
    }
  }
  return { ok: true, sha256: actualSha }
}

export class ConversationImportUploadStore extends Context.Service<
  ConversationImportUploadStore,
  ConversationImportUploadStoreApi
>()("openagents/ConversationImportUploadStore") {
  static readonly makeMemory = (
    options?: ConversationImportUploadStoreOptions
  ): ConversationImportUploadStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    const ttlMs = options?.ttlMs ?? IMPORT_UPLOAD_TTL_MS
    const nowFn = options?.nowMs ?? (() => Date.now())
    const uploads = new Map<string, StoredMemoryUpload>()

    const evictExpired = (now: number): void => {
      for (const [id, u] of uploads) {
        if (u.expiresAtMs <= now) uploads.delete(id)
      }
    }

    const resolveActiveUpload = (
      accountId: string,
      uploadId: string
    ): Effect.Effect<StoredMemoryUpload, ConversationImportError> =>
      Effect.gen(function*() {
        const now = nowFn()
        const existing = uploads.get(uploadId)
        if (!existing || existing.accountId !== accountId) {
          return yield* Effect.fail(
            new ConversationImportError("Upload session not found.", 404, "upload_not_found")
          )
        }
        if (existing.expiresAtMs <= now) {
          uploads.delete(uploadId)
          return yield* Effect.fail(
            new ConversationImportError("Upload session has expired.", 404, "upload_expired")
          )
        }
        return existing
      })

    return ConversationImportUploadStore.of({
      mode: "memory",

      startUpload: (accountId, metadata) =>
        Effect.gen(function*() {
          const now = nowFn()
          evictExpired(now)
          const uploadId = makeImportUploadId()
          const encMeta = yield* encryptMetadataString(
            encryptionService,
            encryptAtRest,
            accountId,
            uploadId,
            metadata ?? {}
          )
          const expiresAtMs = now + ttlMs
          uploads.set(uploadId, {
            uploadId,
            accountId,
            storedMetadata: encMeta.value,
            metadataEncrypted: encMeta.encrypted,
            createdAtMs: now,
            expiresAtMs,
            parts: new Map()
          })
          return {
            uploadId,
            maxPartBytes: MAX_IMPORT_UPLOAD_PART_BYTES,
            maxParts: MAX_IMPORT_UPLOAD_PARTS,
            expiresAtMs
          }
        }),

      putPart: (accountId, uploadId, partIndex, bytes, expectedSha256) =>
        Effect.gen(function*() {
          const idxErr = validatePartIndex(partIndex)
          if (idxErr) return yield* Effect.fail(idxErr)
          const bytesCheck = validatePartBytes(bytes, expectedSha256)
          if (!bytesCheck.ok) return yield* Effect.fail(bytesCheck.err)

          const upload = yield* resolveActiveUpload(accountId, uploadId)
          const copy = Uint8Array.from(bytes)
          const enc = yield* encryptPartBytes(
            encryptionService,
            encryptAtRest,
            accountId,
            uploadId,
            partIndex,
            copy
          )
          upload.parts.set(partIndex, {
            index: partIndex,
            byteLength: bytes.byteLength,
            sha256: bytesCheck.sha256,
            encrypted: enc.encrypted,
            storedBytes: enc.bytes
          })
          return {
            ok: true as const,
            uploadId,
            index: partIndex,
            byteLength: bytes.byteLength,
            sha256: bytesCheck.sha256
          }
        }),

      assembleUpload: (accountId, uploadId, partCount, expectedSha256) =>
        Effect.gen(function*() {
          const countErr = validatePartCount(partCount)
          if (countErr) return yield* Effect.fail(countErr)
          const upload = yield* resolveActiveUpload(accountId, uploadId)
          const missingErr = checkMissingPartIndices(partCount, (i) => upload.parts.has(i))
          if (missingErr) return yield* Effect.fail(missingErr)

          const metadata = yield* decryptMetadataString(
            encryptionService,
            accountId,
            uploadId,
            upload.storedMetadata
          )
          const buffers: Array<Buffer> = []
          for (let i = 0; i < partCount; i += 1) {
            const part = upload.parts.get(i)!
            const plainBytes = yield* decryptPartBytes(
              encryptionService,
              accountId,
              uploadId,
              i,
              part.storedBytes
            )
            buffers.push(Buffer.from(plainBytes))
          }
          const joinedBytes = Buffer.concat(buffers)
          const shaCheck = verifyJoinedSha256(joinedBytes, expectedSha256)
          if (!shaCheck.ok) return yield* Effect.fail(shaCheck.err)
          return {
            uploadId,
            metadata,
            joinedBytes,
            partCount,
            totalBytes: joinedBytes.byteLength,
            sha256: shaCheck.sha256
          }
        }),

      cleanupUpload: (accountId, uploadId) =>
        Effect.sync(() => {
          const existing = uploads.get(uploadId)
          if (existing && existing.accountId === accountId) {
            uploads.delete(uploadId)
          }
        }),

      abortUpload: (accountId, uploadId) =>
        Effect.gen(function*() {
          yield* resolveActiveUpload(accountId, uploadId)
          uploads.delete(uploadId)
          return { ok: true as const, uploadId, aborted: true as const }
        }),

      getRawStoredUploadForInspection: (accountId, uploadId) =>
        Effect.sync(() => {
          const existing = uploads.get(uploadId)
          if (!existing || existing.accountId !== accountId) return null
          return {
            uploadId: existing.uploadId,
            accountId: existing.accountId,
            storedMetadata: existing.storedMetadata,
            metadataEncrypted:
              existing.metadataEncrypted || isVaultCryptoV2Envelope(existing.storedMetadata),
            expiresAtMs: existing.expiresAtMs,
            parts: [...existing.parts.values()]
              .sort((a, b) => a.index - b.index)
              .map((p) => ({
                index: p.index,
                byteLength: p.byteLength,
                sha256: p.sha256,
                encrypted: p.encrypted || hasVaultV2BytesPrefix(p.storedBytes),
                storedBytes: p.storedBytes
              }))
          }
        })
    })
  }

  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: ConversationImportUploadStoreOptions
  ): ConversationImportUploadStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    const nowFn = options?.nowMs ?? (() => Date.now())
    const fetchFn = options?.fetchImpl ?? fetch

    const cleanupQuietly = (accountId: string, uploadId: string): Effect.Effect<void> =>
      client
        .mutation("traces:cleanupChunkUploadInternal", { accountId, uploadId })
        .pipe(Effect.asVoid, Effect.ignore)

    const fetchActiveConvexUpload = (
      accountId: string,
      uploadId: string
    ): Effect.Effect<
      { readonly upload: ConvexChunkUploadDoc; readonly chunks: ReadonlyArray<ConvexChunkRow> },
      ConversationImportError
    > =>
      Effect.gen(function*() {
        const collected = yield* client
          .query<{
            readonly upload: ConvexChunkUploadDoc
            readonly chunks: ReadonlyArray<ConvexChunkRow>
          } | null>("traces:getChunkUploadInternal", { accountId, uploadId })
          .pipe(Effect.mapError(mapConvexError))
        if (!collected || collected.upload.externalSessionId !== UPLOAD_KIND_MARKER) {
          return yield* Effect.fail(
            new ConversationImportError("Upload session not found.", 404, "upload_not_found")
          )
        }
        const now = nowFn()
        if (collected.upload.expiresMs <= now) {
          yield* cleanupQuietly(accountId, uploadId)
          return yield* Effect.fail(
            new ConversationImportError("Upload session has expired.", 404, "upload_expired")
          )
        }
        return collected
      })

    const uploadPartBlobToConvex = (
      accountId: string,
      storedBytes: Uint8Array
    ): Effect.Effect<string, ConversationImportError> =>
      Effect.gen(function*() {
        const uploadUrl = yield* client
          .mutation<string>("traces:generateTraceUploadUrlInternal", { accountId })
          .pipe(Effect.mapError(mapConvexError))
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await fetchFn(uploadUrl, {
              method: "POST",
              headers: { "content-type": "application/octet-stream" },
              body: Buffer.from(storedBytes)
            })
            if (!res.ok) {
              throw new ConversationImportError(
                `Upload part storage write failed (HTTP ${res.status}).`,
                res.status >= 400 && res.status < 600 ? res.status : 502,
                "part_blob_upload_failed"
              )
            }
            const json = (await res.json()) as Record<string, unknown>
            const storageId = typeof json["storageId"] === "string" ? json["storageId"].trim() : ""
            if (storageId.length === 0) {
              throw new ConversationImportError(
                "Upload storage did not return a storageId.",
                502,
                "part_blob_upload_failed"
              )
            }
            return storageId
          },
          catch: (err) =>
            err instanceof ConversationImportError
              ? err
              : new ConversationImportError(
                  `Upload part storage write failed: ${String(err)}`,
                  502,
                  "part_blob_upload_failed"
                )
        })
      })

    const downloadPartBlobFromConvex = (
      accountId: string,
      storageId: string
    ): Effect.Effect<Uint8Array, ConversationImportError> =>
      Effect.gen(function*() {
        const url = yield* client
          .query<string | null>("traces:getTraceBlobUrlInternal", {
            accountId,
            storageId
          })
          .pipe(Effect.mapError(mapConvexError))
        if (!url) {
          return yield* Effect.fail(
            new ConversationImportError(
              "Upload part blob was not found in storage.",
              404,
              "part_blob_not_found"
            )
          )
        }
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await fetchFn(url)
            if (!res.ok) {
              throw new ConversationImportError(
                `Failed to fetch upload part blob (HTTP ${res.status}).`,
                502,
                "part_blob_fetch_failed"
              )
            }
            return new Uint8Array(await res.arrayBuffer())
          },
          catch: (err) =>
            err instanceof ConversationImportError
              ? err
              : new ConversationImportError(
                  `Failed to fetch upload part blob: ${String(err)}`,
                  502,
                  "part_blob_fetch_failed"
                )
        })
      })

    return ConversationImportUploadStore.of({
      mode: "convex",

      startUpload: (accountId, metadata) =>
        Effect.gen(function*() {
          const now = nowFn()
          const uploadId = makeImportUploadId()
          const encMeta = yield* encryptMetadataString(
            encryptionService,
            encryptAtRest,
            accountId,
            uploadId,
            metadata ?? {}
          )
          const doc = yield* client
            .mutation<ConvexChunkUploadDoc>("traces:startChunkUploadInternal", {
              accountId,
              uploadId,
              externalSessionId: UPLOAD_KIND_MARKER,
              title: encMeta.value,
              tags: ["conversation-import-upload"],
              totalChunks: MAX_IMPORT_UPLOAD_PARTS,
              totalBytes: MAX_IMPORT_UPLOAD_PARTS * MAX_IMPORT_UPLOAD_PART_BYTES,
              expectedSha256: "0".repeat(64),
              nowMs: now
            })
            .pipe(Effect.mapError(mapConvexError))
          return {
            uploadId,
            maxPartBytes: MAX_IMPORT_UPLOAD_PART_BYTES,
            maxParts: MAX_IMPORT_UPLOAD_PARTS,
            expiresAtMs: doc.expiresMs
          }
        }),

      putPart: (accountId, uploadId, partIndex, bytes, expectedSha256) =>
        Effect.gen(function*() {
          const idxErr = validatePartIndex(partIndex)
          if (idxErr) return yield* Effect.fail(idxErr)
          const bytesCheck = validatePartBytes(bytes, expectedSha256)
          if (!bytesCheck.ok) return yield* Effect.fail(bytesCheck.err)

          // Verify existence, ownership, kind marker, and expiry before writing blob.
          yield* fetchActiveConvexUpload(accountId, uploadId)

          const enc = yield* encryptPartBytes(
            encryptionService,
            encryptAtRest,
            accountId,
            uploadId,
            partIndex,
            bytes
          )
          const storageId = yield* uploadPartBlobToConvex(accountId, enc.bytes)
          const pointer: ConvexPartPointer = {
            v: 1,
            storageId,
            encrypted: enc.encrypted,
            byteLength: bytes.byteLength,
            sha256: bytesCheck.sha256
          }
          yield* client
            .mutation("traces:putUploadChunkInternal", {
              accountId,
              uploadId,
              chunkIndex: partIndex,
              sha256: bytesCheck.sha256,
              data: JSON.stringify(pointer),
              byteLength: bytes.byteLength,
              nowMs: nowFn()
            })
            .pipe(Effect.mapError(mapConvexError))
          return {
            ok: true as const,
            uploadId,
            index: partIndex,
            byteLength: bytes.byteLength,
            sha256: bytesCheck.sha256
          }
        }),

      assembleUpload: (accountId, uploadId, partCount, expectedSha256) =>
        Effect.gen(function*() {
          const countErr = validatePartCount(partCount)
          if (countErr) return yield* Effect.fail(countErr)
          const collected = yield* fetchActiveConvexUpload(accountId, uploadId)
          const byIndex = new Map(collected.chunks.map((c) => [c.chunkIndex, c]))
          const missingErr = checkMissingPartIndices(partCount, (i) => byIndex.has(i))
          if (missingErr) return yield* Effect.fail(missingErr)

          const metadata = yield* decryptMetadataString(
            encryptionService,
            accountId,
            uploadId,
            collected.upload.title
          )

          const indices = Array.from({ length: partCount }, (_, i) => i)
          const partBuffers = yield* Effect.forEach(
            indices,
            (i) =>
              Effect.gen(function*() {
                const row = byIndex.get(i)!
                const ptr = parsePartPointer(row.data)
                if (!ptr) {
                  return yield* Effect.fail(
                    new ConversationImportError(
                      `Corrupted upload part metadata at index ${i}.`,
                      500,
                      "corrupted_part_pointer"
                    )
                  )
                }
                const storedBytes = yield* downloadPartBlobFromConvex(accountId, ptr.storageId)
                const plainBytes = yield* decryptPartBytes(
                  encryptionService,
                  accountId,
                  uploadId,
                  i,
                  storedBytes
                )
                const actualSha = sha256Hex(plainBytes)
                if (actualSha !== ptr.sha256) {
                  return yield* Effect.fail(
                    new ConversationImportError(
                      `Stored upload part ${i} failed integrity verification.`,
                      500,
                      "part_integrity_failed"
                    )
                  )
                }
                return Buffer.from(plainBytes)
              }),
            { concurrency: 4 }
          )

          const joinedBytes = Buffer.concat(partBuffers)
          const shaCheck = verifyJoinedSha256(joinedBytes, expectedSha256)
          if (!shaCheck.ok) return yield* Effect.fail(shaCheck.err)
          return {
            uploadId,
            metadata,
            joinedBytes,
            partCount,
            totalBytes: joinedBytes.byteLength,
            sha256: shaCheck.sha256
          }
        }),

      cleanupUpload: cleanupQuietly,

      abortUpload: (accountId, uploadId) =>
        Effect.gen(function*() {
          yield* fetchActiveConvexUpload(accountId, uploadId)
          yield* cleanupQuietly(accountId, uploadId)
          return { ok: true as const, uploadId, aborted: true as const }
        })
    })
  }

  static readonly layerMemory = (options?: ConversationImportUploadStoreOptions) =>
    Layer.effect(
      ConversationImportUploadStore,
      Effect.gen(function*() {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return ConversationImportUploadStore.makeMemory({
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

  static readonly layerConvex = (
    config: ConvexAdminClientConfig,
    options?: ConversationImportUploadStoreOptions
  ) =>
    Layer.effect(
      ConversationImportUploadStore,
      Effect.gen(function*() {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return ConversationImportUploadStore.makeConvex(ConvexAdminClient.make(config), {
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
    ConversationImportUploadStore,
    Effect.gen(function*() {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      const encryptionService = ctxEnc._tag === "Some" ? ctxEnc.value : null
      const convexEnv = resolveConvexAdminEnv()
      if (convexEnv) {
        return ConversationImportUploadStore.makeConvex(ConvexAdminClient.make(convexEnv), {
          encryptionService
        })
      }
      return ConversationImportUploadStore.makeMemory({ encryptionService })
    })
  )
}
