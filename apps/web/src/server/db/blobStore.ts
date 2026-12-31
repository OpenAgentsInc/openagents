/**
 * `BlobRegistryService` — SQL-Backed Blob Registry Wrapping Effuse `Db` + `Storage`
 * (`apps/web/src/server/db/blobStore.ts`).
 *
 * Replaces Convex `Id("_storage")` across `turn_events` (`>128 KiB`), `turns` checkpoints
 * (`>64 KiB`), `desktop_execs` stdout (`>256 KiB`), `shared_session_snapshots`,
 * `cloud_mirrored_sessions`, and `atif_traces`. Preserves imported Convex `_storage` `_id`
 * values verbatim as `blob_id` so zero foreign references require rewriting.
 */
import { createHash } from "node:crypto"
import {
  Db,
  type DbError,
  Storage,
  type StorageError,
  type TemporaryUrlOptions
} from "@openagentsinc/server-core/server"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { mintPrefixedId } from "./tableTypes.ts"

export class BlobRegistryError extends Schema.TaggedError<BlobRegistryError>()(
  "BlobRegistryError",
  {
    code: Schema.Literals([
      "not_found",
      "expired",
      "integrity_mismatch",
      "invalid_input"
    ]),
    blobId: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export const StorageBlobRecordSchema = Schema.Struct({
  blobId: Schema.String,
  disk: Schema.String,
  objectKey: Schema.String,
  accountId: Schema.NullOr(Schema.String),
  contentType: Schema.String,
  byteLength: Schema.Number,
  sha256: Schema.String,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.NullOr(Schema.Number)
})
export type StorageBlobRecord = typeof StorageBlobRecordSchema.Type

export interface PutBlobInput {
  readonly blobId?: string | undefined
  readonly disk?: string | undefined
  readonly objectKey?: string | undefined
  readonly accountId?: string | null | undefined
  readonly contentType?: string | undefined
  readonly bytes: Uint8Array
  readonly expectedSha256Hex?: string | undefined
  readonly createdAtMs?: number | undefined
  readonly expiresAtMs?: number | null | undefined
}

export interface BlobRegistryApi {
  readonly putBlob: (
    input: PutBlobInput
  ) => Effect.Effect<StorageBlobRecord, BlobRegistryError | DbError | StorageError>
  readonly getBlobMetadata: (
    blobId: string
  ) => Effect.Effect<Option.Option<StorageBlobRecord>, BlobRegistryError | DbError>
  readonly getBlobBytes: (
    blobId: string
  ) => Effect.Effect<
    { readonly metadata: StorageBlobRecord; readonly bytes: Uint8Array },
    BlobRegistryError | DbError | StorageError
  >
  readonly getBlobTemporaryUrl: (
    blobId: string,
    options: TemporaryUrlOptions
  ) => Effect.Effect<string, BlobRegistryError | DbError | StorageError>
  readonly deleteBlob: (
    blobId: string
  ) => Effect.Effect<boolean, BlobRegistryError | DbError | StorageError>
}

export class BlobRegistryService extends Context.Service<
  BlobRegistryService,
  BlobRegistryApi
>()("@openagentsinc/web/server/db/BlobRegistryService") {}

function computeSha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function defaultObjectKeyForBlobId(blobId: string, sha256Hex: string): string {
  const safeId = blobId.replace(/[^A-Za-z0-9._-]/g, "_")
  const shard = sha256Hex.slice(0, 2)
  return `blobs/${shard}/${safeId}`
}

function parseBlobSqlRow(raw: Record<string, unknown>): StorageBlobRecord {
  return {
    blobId: String(raw["blob_id"]),
    disk: String(raw["disk"]),
    objectKey: String(raw["object_key"]),
    accountId: raw["account_id"] === null || raw["account_id"] === undefined ? null : String(raw["account_id"]),
    contentType: String(raw["content_type"]),
    byteLength: Number(raw["byte_length"]),
    sha256: String(raw["sha256"]),
    createdAtMs: Number(raw["created_at_ms"]),
    expiresAtMs:
      raw["expires_at_ms"] === null || raw["expires_at_ms"] === undefined
        ? null
        : Number(raw["expires_at_ms"])
  }
}

export const makeBlobRegistryService = Effect.gen(function* () {
  const db = yield* Db
  const storage = yield* Storage
  const q = db.quoteIdent
  const table = q("storage_blobs")

  const getBlobMetadata: BlobRegistryApi["getBlobMetadata"] = Effect.fn(
    "BlobRegistry.getBlobMetadata"
  )(function* (blobId: string) {
    const trimmed = blobId.trim()
    if (trimmed.length === 0) {
      return Option.none()
    }
    const rows = yield* db.query<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE ${q("blob_id")} = ? LIMIT 1`,
      [trimmed]
    )
    const row = rows[0]
    return row ? Option.some(parseBlobSqlRow(row)) : Option.none()
  })

  const putBlob: BlobRegistryApi["putBlob"] = Effect.fn("BlobRegistry.putBlob")(function* (
    input: PutBlobInput
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    const createdAtMs =
      input.createdAtMs !== undefined ? Math.round(input.createdAtMs) : Math.round(nowMs)
    const blobId =
      input.blobId && input.blobId.trim().length > 0
        ? input.blobId.trim()
        : mintPrefixedId("blob", createdAtMs)

    const actualSha256 = computeSha256Hex(input.bytes)
    if (
      input.expectedSha256Hex !== undefined &&
      input.expectedSha256Hex.trim().toLowerCase() !== actualSha256
    ) {
      return yield* new BlobRegistryError({
        code: "integrity_mismatch",
        blobId,
        message: `Blob SHA-256 mismatch for ${blobId}: expected ${input.expectedSha256Hex}, computed ${actualSha256}`
      })
    }

    const diskApi = storage.disk(input.disk)
    const diskName = diskApi.name
    const objectKey =
      input.objectKey && input.objectKey.trim().length > 0
        ? input.objectKey.trim()
        : defaultObjectKeyForBlobId(blobId, actualSha256)
    const contentType =
      input.contentType && input.contentType.trim().length > 0
        ? input.contentType.trim()
        : "application/octet-stream"
    const accountId =
      input.accountId !== undefined && input.accountId !== null && input.accountId.trim().length > 0
        ? input.accountId.trim()
        : null
    const expiresAtMs =
      input.expiresAtMs !== undefined && input.expiresAtMs !== null
        ? Math.round(input.expiresAtMs)
        : null

    yield* diskApi.putBytes(objectKey, input.bytes, { contentType })

    yield* db.exec(
      `INSERT INTO ${table} (
        ${q("blob_id")},
        ${q("disk")},
        ${q("object_key")},
        ${q("account_id")},
        ${q("content_type")},
        ${q("byte_length")},
        ${q("sha256")},
        ${q("created_at_ms")},
        ${q("expires_at_ms")}
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (${q("blob_id")}) DO UPDATE SET
        ${q("disk")} = EXCLUDED.${q("disk")},
        ${q("object_key")} = EXCLUDED.${q("object_key")},
        ${q("account_id")} = EXCLUDED.${q("account_id")},
        ${q("content_type")} = EXCLUDED.${q("content_type")},
        ${q("byte_length")} = EXCLUDED.${q("byte_length")},
        ${q("sha256")} = EXCLUDED.${q("sha256")},
        ${q("created_at_ms")} = EXCLUDED.${q("created_at_ms")},
        ${q("expires_at_ms")} = EXCLUDED.${q("expires_at_ms")}`,
      [
        blobId,
        diskName,
        objectKey,
        accountId,
        contentType,
        input.bytes.byteLength,
        actualSha256,
        createdAtMs,
        expiresAtMs
      ],
      { role: "write" }
    )

    return {
      blobId,
      disk: diskName,
      objectKey,
      accountId,
      contentType,
      byteLength: input.bytes.byteLength,
      sha256: actualSha256,
      createdAtMs,
      expiresAtMs
    } satisfies StorageBlobRecord
  })

  const requireActiveBlob = (blobId: string) =>
    Effect.gen(function* () {
      const opt = yield* getBlobMetadata(blobId)
      if (Option.isNone(opt)) {
        return yield* new BlobRegistryError({
          code: "not_found",
          blobId,
          message: `Blob "${blobId}" not found in storage_blobs.`
        })
      }
      const meta = opt.value
      const nowMs = yield* Clock.currentTimeMillis
      if (meta.expiresAtMs !== null && meta.expiresAtMs <= nowMs) {
        return yield* new BlobRegistryError({
          code: "expired",
          blobId,
          message: `Blob "${blobId}" expired at ${meta.expiresAtMs}.`
        })
      }
      return meta
    })

  const getBlobBytes: BlobRegistryApi["getBlobBytes"] = Effect.fn(
    "BlobRegistry.getBlobBytes"
  )(function* (blobId: string) {
    const meta = yield* requireActiveBlob(blobId)
    const diskApi = storage.disk(meta.disk)
    const bytes = yield* diskApi.getBytes(meta.objectKey)
    const sha256 = computeSha256Hex(bytes)
    if (sha256 !== meta.sha256) {
      return yield* new BlobRegistryError({
        code: "integrity_mismatch",
        blobId,
        message: `Stored blob "${blobId}" failed SHA-256 verification (expected ${meta.sha256}, read ${sha256}).`
      })
    }
    return { metadata: meta, bytes }
  })

  const getBlobTemporaryUrl: BlobRegistryApi["getBlobTemporaryUrl"] = Effect.fn(
    "BlobRegistry.getBlobTemporaryUrl"
  )(function* (blobId: string, options: TemporaryUrlOptions) {
    const meta = yield* requireActiveBlob(blobId)
    const diskApi = storage.disk(meta.disk)
    return yield* diskApi.temporaryUrl(meta.objectKey, options)
  })

  const deleteBlob: BlobRegistryApi["deleteBlob"] = Effect.fn("BlobRegistry.deleteBlob")(
    function* (blobId: string) {
      const opt = yield* getBlobMetadata(blobId)
      if (Option.isNone(opt)) {
        return false
      }
      const meta = opt.value
      const diskApi = storage.disk(meta.disk)
      yield* diskApi.delete(meta.objectKey)
      const res = yield* db.exec(
        `DELETE FROM ${table} WHERE ${q("blob_id")} = ?`,
        [meta.blobId],
        { role: "write" }
      )
      return res.rowCount > 0
    }
  )

  return {
    putBlob,
    getBlobMetadata,
    getBlobBytes,
    getBlobTemporaryUrl,
    deleteBlob
  } satisfies BlobRegistryApi
})

export const BlobRegistryLive: Layer.Layer<BlobRegistryService, never, Db | Storage> =
  Layer.effect(BlobRegistryService, makeBlobRegistryService)
