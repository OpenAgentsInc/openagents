/**
 * Account-scoped, `oa_v2:`-encrypted multi-part upload store for large conversation imports
 * (`POST /api/v1/conversations/import/uploads*`), backed 100% by Effuse SQL
 * (`atif_trace_uploads` + `atif_trace_upload_chunks` `ON DELETE CASCADE` + `storage_blobs`).
 */
import { createHash, randomUUID } from "node:crypto"
import type { DbApi } from "@openagentsinc/server-core/server"
import type { ImportConversationFormat } from "@openagentsinc/shared/atif-conversation-import.ts"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { ConversationImportError } from "./ConversationImportService.ts"
import {
  EncryptionKeyService,
  hasVaultV2BytesPrefix,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import {
  atifTraceUploadChunksTable,
  atifTraceUploadsTable
} from "./db/catalogDomainsPart3.ts"
import type { BlobRegistryApi } from "./db/index.ts"
import {
  acquireAmbientOrEnvEffuseDeps,
  createLazyIsolatedEffuseDeps,
  makeBlobRegistryFromDbAndStorage,
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "./domains/d2-d3-e2ee-conversations/runtimeEnv.ts"

export const MAX_IMPORT_UPLOAD_PART_BYTES = 3_500_000
export const MAX_IMPORT_UPLOAD_PARTS = 32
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
  ) => Effect.Effect<
    { readonly ok: true; readonly uploadId: string; readonly aborted: true },
    ConversationImportError
  >
  readonly getRawStoredUploadForInspection?: (
    accountId: string,
    uploadId: string
  ) => Effect.Effect<RawStoredImportUploadInspection | null>
}

interface UploadSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly uploadId: string
  readonly accountId: string
  readonly externalSessionId?: string | undefined
  readonly title?: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly totalChunks: number
  readonly totalBytes: number
  readonly expectedSha256: string
  readonly createdMs: number
  readonly expiresMs: number
}

interface UploadChunkSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly uploadId: string
  readonly accountId: string
  readonly chunkIndex: number
  readonly sha256: string
  readonly data: string
  readonly byteLength: number
  readonly createdMs: number
}

interface PartPointer {
  readonly v: 1
  readonly storageId: string
  readonly encrypted: boolean
  readonly byteLength: number
  readonly sha256: string
}

const makeImportUploadId = (): string => `iupl_${randomUUID().replace(/-/g, "")}`
const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const mapCryptoError = (err: VaultCryptoError): ConversationImportError =>
  new ConversationImportError(err.message, err.status, err.reason)

const mapDbErr = (err: unknown): ConversationImportError =>
  err instanceof ConversationImportError
    ? err
    : new ConversationImportError(
        err instanceof Error ? err.message : String(err),
        503,
        "upload_storage_error"
      )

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
):
  | { readonly ok: true; readonly sha256: string }
  | { readonly ok: false; readonly err: ConversationImportError } => {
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
    ...(input.memberAccountIds !== undefined
      ? { memberAccountIds: [...input.memberAccountIds] }
      : {}),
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

const parsePartPointer = (raw: string): PartPointer | null => {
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
) => {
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
) => {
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
  if (!hasVaultV2BytesPrefix(stored)) return Effect.succeed(stored)
  const asUtf8 = Buffer.from(stored).toString("utf8")
  if (!isVaultCryptoV2Envelope(asUtf8)) return Effect.succeed(stored)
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

export class ConversationImportUploadStore extends Context.Service<
  ConversationImportUploadStore,
  ConversationImportUploadStoreApi
>()("openagents/ConversationImportUploadStore") {
  static readonly makeEffuseDb = (
    deps: {
      readonly db: DbApi
      readonly blobRegistry?: BlobRegistryApi | undefined
      readonly mode?: "convex" | "memory" | undefined
    } & ConversationImportUploadStoreOptions
  ): ConversationImportUploadStoreApi => {
    const { db } = deps
    const q = db.quoteIdent
    const encryptionService = deps.encryptionService ?? null
    const encryptAtRest = deps.encryptAtRest
    const ttlMs = deps.ttlMs ?? IMPORT_UPLOAD_TTL_MS
    const nowFn = deps.nowMs ?? (() => Date.now())
    let lazyBlobReg: BlobRegistryApi | null = deps.blobRegistry ?? null

    const getBlobRegistry = (): Effect.Effect<BlobRegistryApi> => {
      if (lazyBlobReg !== null) return Effect.succeed(lazyBlobReg)
      return Effect.map(makeBlobRegistryFromDbAndStorage(db), (reg) => {
        lazyBlobReg = reg
        return reg
      })
    }

    const deleteUploadAndBlobs = (accountId: string, uploadId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const chunks = yield* queryCatalogDocs<UploadChunkSqlDoc>(
          db,
          atifTraceUploadChunksTable,
          `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
          [accountId, uploadId]
        )
        // Single DELETE cascades `atif_trace_upload_chunks` via FK `ON DELETE CASCADE`
        yield* db.exec(
          `DELETE FROM ${q(atifTraceUploadsTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
          [accountId, uploadId],
          { role: "write" }
        )
        const reg = yield* getBlobRegistry()
        for (const ch of chunks) {
          const ptr = parsePartPointer(ch.data)
          if (ptr) {
            yield* reg.deleteBlob(ptr.storageId).pipe(Effect.ignore)
          }
        }
      }).pipe(Effect.ignore)

    const resolveActiveUpload = (
      accountId: string,
      uploadId: string
    ): Effect.Effect<
      { readonly upload: UploadSqlDoc; readonly chunks: ReadonlyArray<UploadChunkSqlDoc> },
      ConversationImportError
    > =>
      Effect.gen(function* () {
        const upload = yield* queryFirstCatalogDoc<UploadSqlDoc>(
          db,
          atifTraceUploadsTable,
          `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
          [accountId, uploadId]
        ).pipe(Effect.mapError(mapDbErr))

        if (!upload || upload.externalSessionId !== UPLOAD_KIND_MARKER) {
          return yield* Effect.fail(
            new ConversationImportError("Upload session not found.", 404, "upload_not_found")
          )
        }

        const now = nowFn()
        if (upload.expiresMs <= now) {
          yield* deleteUploadAndBlobs(accountId, uploadId)
          return yield* Effect.fail(
            new ConversationImportError("Upload session has expired.", 404, "upload_expired")
          )
        }

        const chunks = yield* queryCatalogDocs<UploadChunkSqlDoc>(
          db,
          atifTraceUploadChunksTable,
          `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ? ORDER BY ${q("chunk_index")} ASC`,
          [accountId, uploadId]
        ).pipe(Effect.mapError(mapDbErr))

        return { upload, chunks }
      })

    return ConversationImportUploadStore.of({
      mode: deps.mode ?? "memory",

      startUpload: (accountId, metadata) =>
        Effect.gen(function* () {
          const now = nowFn()
          const uploadId = makeImportUploadId()
          const encMeta = yield* encryptMetadataString(
            encryptionService,
            encryptAtRest,
            accountId,
            uploadId,
            metadata ?? {}
          )
          const expiresAtMs = now + ttlMs
          yield* upsertCatalogDoc<UploadSqlDoc>(
            db,
            atifTraceUploadsTable,
            {
              uploadId,
              accountId,
              externalSessionId: UPLOAD_KIND_MARKER,
              title: encMeta.value,
              tags: ["conversation-import-upload"],
              totalChunks: MAX_IMPORT_UPLOAD_PARTS,
              totalBytes: MAX_IMPORT_UPLOAD_PARTS * MAX_IMPORT_UPLOAD_PART_BYTES,
              expectedSha256: "0".repeat(64),
              createdMs: now,
              expiresMs: expiresAtMs
            },
            now
          ).pipe(Effect.mapError(mapDbErr))

          return {
            uploadId,
            maxPartBytes: MAX_IMPORT_UPLOAD_PART_BYTES,
            maxParts: MAX_IMPORT_UPLOAD_PARTS,
            expiresAtMs
          }
        }),

      putPart: (accountId, uploadId, partIndex, bytes, expectedSha256) =>
        Effect.gen(function* () {
          const idxErr = validatePartIndex(partIndex)
          if (idxErr) return yield* Effect.fail(idxErr)
          const bytesCheck = validatePartBytes(bytes, expectedSha256)
          if (!bytesCheck.ok) return yield* Effect.fail(bytesCheck.err)

          const active = yield* resolveActiveUpload(accountId, uploadId)
          const copy = Uint8Array.from(bytes)
          const enc = yield* encryptPartBytes(
            encryptionService,
            encryptAtRest,
            accountId,
            uploadId,
            partIndex,
            copy
          )

          const reg = yield* getBlobRegistry()
          const blob = yield* reg
            .putBlob({
              accountId,
              contentType: "application/octet-stream",
              bytes: enc.bytes
            })
            .pipe(Effect.mapError(mapDbErr))

          const pointer: PartPointer = {
            v: 1,
            storageId: blob.blobId,
            encrypted: enc.encrypted,
            byteLength: bytes.byteLength,
            sha256: bytesCheck.sha256
          }

          const existingChunk = active.chunks.find((c) => c.chunkIndex === partIndex)
          const now = nowFn()
          yield* upsertCatalogDoc<UploadChunkSqlDoc>(
            db,
            atifTraceUploadChunksTable,
            {
              ...(existingChunk
                ? { _id: existingChunk._id, _creationTime: existingChunk._creationTime }
                : {}),
              uploadId,
              accountId,
              chunkIndex: partIndex,
              sha256: bytesCheck.sha256,
              data: JSON.stringify(pointer),
              byteLength: bytes.byteLength,
              createdMs: now
            },
            now
          ).pipe(Effect.mapError(mapDbErr))

          if (existingChunk) {
            const oldPtr = parsePartPointer(existingChunk.data)
            if (oldPtr && oldPtr.storageId !== blob.blobId) {
              yield* reg.deleteBlob(oldPtr.storageId).pipe(Effect.ignore)
            }
          }

          return {
            ok: true as const,
            uploadId,
            index: partIndex,
            byteLength: bytes.byteLength,
            sha256: bytesCheck.sha256
          }
        }),

      assembleUpload: (accountId, uploadId, partCount, expectedSha256) =>
        Effect.gen(function* () {
          const countErr = validatePartCount(partCount)
          if (countErr) return yield* Effect.fail(countErr)
          const active = yield* resolveActiveUpload(accountId, uploadId)
          const byIndex = new Map(active.chunks.map((c) => [c.chunkIndex, c]))

          const missing: Array<number> = []
          for (let i = 0; i < partCount; i += 1) {
            if (!byIndex.has(i)) missing.push(i)
          }
          if (missing.length > 0) {
            return yield* Effect.fail(
              new ConversationImportError(
                `Missing upload part(s): ${missing.join(", ")} (expected ${partCount} parts: 0..${partCount - 1}).`,
                409,
                "missing_part"
              )
            )
          }

          const metadata = yield* decryptMetadataString(
            encryptionService,
            accountId,
            uploadId,
            active.upload.title
          )
          const reg = yield* getBlobRegistry()
          const buffers: Array<Buffer> = []

          for (let i = 0; i < partCount; i += 1) {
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
            const blobOpt = yield* reg.getBlobBytes(ptr.storageId).pipe(Effect.option)
            if (Option.isNone(blobOpt)) {
              return yield* Effect.fail(
                new ConversationImportError(
                  "Upload part blob was not found in storage.",
                  404,
                  "part_blob_not_found"
                )
              )
            }
            const plainBytes = yield* decryptPartBytes(
              encryptionService,
              accountId,
              uploadId,
              i,
              blobOpt.value.bytes
            )
            if (sha256Hex(plainBytes) !== ptr.sha256) {
              return yield* Effect.fail(
                new ConversationImportError(
                  `Stored upload part ${i} failed integrity verification.`,
                  500,
                  "part_integrity_failed"
                )
              )
            }
            buffers.push(Buffer.from(plainBytes))
          }

          const joinedBytes = Buffer.concat(buffers)
          const actualSha = sha256Hex(joinedBytes)
          const cleanExpected = expectedSha256?.trim().toLowerCase()
          if (cleanExpected && cleanExpected.length > 0 && cleanExpected !== actualSha) {
            return yield* Effect.fail(
              new ConversationImportError(
                `Assembled upload SHA-256 mismatch (expected ${cleanExpected}, got ${actualSha}).`,
                400,
                "sha256_mismatch"
              )
            )
          }

          return {
            uploadId,
            metadata,
            joinedBytes,
            partCount,
            totalBytes: joinedBytes.byteLength,
            sha256: actualSha
          }
        }),

      cleanupUpload: deleteUploadAndBlobs,

      abortUpload: (accountId, uploadId) =>
        Effect.gen(function* () {
          yield* resolveActiveUpload(accountId, uploadId)
          yield* deleteUploadAndBlobs(accountId, uploadId)
          return { ok: true as const, uploadId, aborted: true as const }
        }),

      getRawStoredUploadForInspection: (accountId, uploadId) =>
        Effect.gen(function* () {
          const upload = yield* queryFirstCatalogDoc<UploadSqlDoc>(
            db,
            atifTraceUploadsTable,
            `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ?`,
            [accountId, uploadId]
          )
          if (!upload || upload.externalSessionId !== UPLOAD_KIND_MARKER) return null

          const chunks = yield* queryCatalogDocs<UploadChunkSqlDoc>(
            db,
            atifTraceUploadChunksTable,
            `WHERE ${q("account_id")} = ? AND ${q("upload_id")} = ? ORDER BY ${q("chunk_index")} ASC`,
            [accountId, uploadId]
          )
          const reg = yield* getBlobRegistry()
          const parts: Array<RawStoredImportUploadInspection["parts"][number]> = []
          for (const ch of chunks) {
            const ptr = parsePartPointer(ch.data)
            if (!ptr) continue
            const blobOpt = yield* reg.getBlobBytes(ptr.storageId).pipe(Effect.option)
            const storedBytes = Option.isSome(blobOpt) ? blobOpt.value.bytes : new Uint8Array(0)
            parts.push({
              index: ch.chunkIndex,
              byteLength: ptr.byteLength,
              sha256: ptr.sha256,
              encrypted: ptr.encrypted || hasVaultV2BytesPrefix(storedBytes),
              storedBytes
            })
          }
          const storedMetadata = upload.title ?? ""
          return {
            uploadId: upload.uploadId,
            accountId: upload.accountId,
            storedMetadata,
            metadataEncrypted: isVaultCryptoV2Envelope(storedMetadata),
            expiresAtMs: upload.expiresMs,
            parts
          } satisfies RawStoredImportUploadInspection
        }).pipe(Effect.orElseSucceed(() => null))
    })
  }

  static readonly makeMemory = (
    options?: ConversationImportUploadStoreOptions
  ): ConversationImportUploadStoreApi => {
    const lazy = createLazyIsolatedEffuseDeps()
    let cached: ConversationImportUploadStoreApi | null = null

    const getStore = (): Effect.Effect<
      ConversationImportUploadStoreApi,
      ConversationImportError
    > => {
      if (cached !== null) return Effect.succeed(cached)
      return lazy.getDeps().pipe(
        Effect.map((deps) => {
          if (cached === null) {
            cached = ConversationImportUploadStore.makeEffuseDb({
              ...options,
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

    return ConversationImportUploadStore.of({
      mode: "memory",
      startUpload: (a, m) => Effect.flatMap(getStore(), (s) => s.startUpload(a, m)),
      putPart: (a, u, i, b, sha) => Effect.flatMap(getStore(), (s) => s.putPart(a, u, i, b, sha)),
      assembleUpload: (a, u, c, sha) =>
        Effect.flatMap(getStore(), (s) => s.assembleUpload(a, u, c, sha)),
      cleanupUpload: (a, u) =>
        Effect.flatMap(getStore().pipe(Effect.orDie), (s) => s.cleanupUpload(a, u)),
      abortUpload: (a, u) => Effect.flatMap(getStore(), (s) => s.abortUpload(a, u)),
      getRawStoredUploadForInspection: (a, u) =>
        Effect.flatMap(
          getStore().pipe(Effect.orDie),
          (s) => s.getRawStoredUploadForInspection!(a, u)
        )
    })
  }

  static readonly layerEffuseDb = (
    deps: {
      readonly db: DbApi
      readonly blobRegistry?: BlobRegistryApi | undefined
    } & ConversationImportUploadStoreOptions
  ) =>
    Layer.effect(
      ConversationImportUploadStore,
      Effect.gen(function* () {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return ConversationImportUploadStore.makeEffuseDb({
          ...deps,
          encryptionService:
            deps.encryptionService !== undefined
              ? deps.encryptionService
              : Option.isSome(ctxEnc)
                ? ctxEnc.value
                : null
        })
      })
    )

  static readonly layerMemory = (options?: ConversationImportUploadStoreOptions) =>
    Layer.effect(
      ConversationImportUploadStore,
      Effect.gen(function* () {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return ConversationImportUploadStore.makeMemory({
          ...options,
          encryptionService:
            options?.encryptionService !== undefined
              ? options.encryptionService
              : Option.isSome(ctxEnc)
                ? ctxEnc.value
                : null
        })
      })
    )

  static readonly layerFromEnv = Layer.effect(
    ConversationImportUploadStore,
    Effect.gen(function* () {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      return ConversationImportUploadStore.makeEffuseDb({
        db: deps.db,
        blobRegistry: deps.blobRegistry,
        mode: deps.isEphemeralMemory ? "memory" : "convex",
        encryptionService: Option.isSome(ctxEnc) ? ctxEnc.value : null
      })
    })
  )
}
