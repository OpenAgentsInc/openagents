/**
 * Session-scoped multi-format file upload store backed by Effuse SQL `storage_blobs`
 * (`BlobRegistryService`) + confined local staging (`assertStorageRootOutsideGitTree`).
 */
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { DbApi } from "@openagentsinc/server-core/server"
import {
  classifyAttachmentFile,
  extractExtension,
  MAX_DOCUMENT_UPLOAD_BYTES
} from "@openagentsinc/shared/composer.ts"
import type { FileAttachmentRef } from "@openagentsinc/shared/wire.ts"
import { Config, ConfigProvider, Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  EncryptionKeyService,
  hasVaultV2BytesPrefix,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import type { BlobRegistryApi } from "./db/index.ts"
import { DocumentText, DocumentTextError } from "./DocumentText.ts"
import {
  acquireAmbientOrEnvEffuseDeps,
  createLazyIsolatedEffuseDeps,
  makeBlobRegistryFromDbAndStorage
} from "./domains/d2-d3-e2ee-conversations/runtimeEnv.ts"

const MAX_STORED_UPLOADS_PER_SESSION = 64
const META_BLOB_PREFIX = "supl_meta:"

export class SessionUploadError extends Data.TaggedError("SessionUploadError")<{
  readonly status: number
  readonly code: string
  readonly message: string
  readonly cause?: unknown
}> {
  constructor(message: string, status = 400, code = "upload_failed", cause?: unknown) {
    super({ message, status, code, ...(cause !== undefined ? { cause } : {}) })
  }
}

const mapUploadCryptoError = (err: VaultCryptoError): SessionUploadError =>
  new SessionUploadError(err.message, err.status, err.reason, err)

const mapDbErr = (err: unknown): SessionUploadError =>
  err instanceof SessionUploadError
    ? err
    : new SessionUploadError(
        err instanceof Error ? err.message : String(err),
        503,
        "storage_error",
        err
      )

export interface StoredSessionUpload {
  readonly uploadId: string
  readonly accountId: string
  readonly sessionId: string
  readonly attachment: FileAttachmentRef
  readonly diskPath: string
  readonly storageId?: string | undefined
  readonly teamId?: string | undefined
  readonly encrypted?: boolean | undefined
  readonly cmkKeyId?: string | undefined
  readonly createdAtMs: number
}

export interface SaveUploadInput {
  readonly accountId: string
  readonly sessionId: string
  readonly fileName: string
  readonly mimeType?: string | undefined
  readonly bytes: Uint8Array
  readonly source?: "upload" | "pasted-text" | undefined
  readonly teamId?: string | undefined
}

export interface SessionUploadStoreApi {
  readonly storageRoot: string
  readonly saveUpload: (
    input: SaveUploadInput
  ) => Effect.Effect<StoredSessionUpload, SessionUploadError>
  readonly getUpload: (
    accountId: string,
    sessionId: string,
    uploadId: string
  ) => Effect.Effect<StoredSessionUpload | null, SessionUploadError>
  readonly listSessionUploads: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<FileAttachmentRef>, SessionUploadError>
  readonly readUploadBytes: (
    accountId: string,
    sessionId: string,
    uploadId: string
  ) => Effect.Effect<
    { readonly bytes: Uint8Array; readonly mimeType: string; readonly name: string } | null,
    SessionUploadError
  >
  readonly resolveAttachmentsForTurn: (
    accountId: string,
    sessionId: string,
    refs: ReadonlyArray<FileAttachmentRef>
  ) => Effect.Effect<ReadonlyArray<FileAttachmentRef>>
  readonly getRawStoredUploadForInspection?: (
    accountId: string,
    sessionId: string,
    uploadId: string
  ) => Effect.Effect<{
    readonly diskPath: string
    readonly storedExtractedText?: string | undefined
    readonly encrypted: boolean
    readonly teamId?: string | undefined
    readonly cmkKeyId?: string | undefined
  } | null>
}

const isPathInside = (parentDir: string, childPath: string): boolean => {
  const rel = path.relative(parentDir, childPath)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

const findEnclosingGitRoot = (startDir: string): string | null => {
  let current = path.resolve(startDir)
  for (let i = 0; i < 64; i += 1) {
    if (fsSync.existsSync(path.join(current, ".git"))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

export const assertStorageRootOutsideGitTree = (candidateDir: string): string => {
  const resolved = path.resolve(candidateDir)
  const cwd = path.resolve(process.cwd())
  const cwdGitRoot = findEnclosingGitRoot(cwd)
  const targetGitRoot = findEnclosingGitRoot(resolved)

  if (isPathInside(cwd, resolved)) {
    throw new SessionUploadError(
      `Upload storage path "${resolved}" must be outside the project working tree.`,
      500,
      "unsafe_storage_path"
    )
  }
  if (cwdGitRoot !== null && isPathInside(cwdGitRoot, resolved)) {
    throw new SessionUploadError(
      `Upload storage path "${resolved}" must be outside the project git repository.`,
      500,
      "unsafe_storage_path"
    )
  }
  if (targetGitRoot !== null) {
    throw new SessionUploadError(
      `Upload storage path "${resolved}" cannot reside inside a git repository ("${targetGitRoot}").`,
      500,
      "unsafe_storage_path"
    )
  }
  return resolved
}

export const defaultUploadStorageRoot = (): string => {
  const configured = Effect.runSync(
    Config.withDefault(Config.String("OA_SESSION_UPLOAD_DIR"), "")
      .parse(ConfigProvider.fromEnv())
      .pipe(Effect.orElseSucceed(() => ""))
  ).trim()
  if (configured.length > 0) {
    return assertStorageRootOutsideGitTree(configured)
  }
  return assertStorageRootOutsideGitTree(path.join(os.tmpdir(), "openagents-session-uploads"))
}

const sanitizeFileName = (raw: string): string => {
  const base = raw.trim().split(/[/\\]/).at(-1) ?? "attachment.bin"
  const clean = base.replace(/[\x00-\x1f<>:"|?*]/g, "_").slice(0, 180)
  return clean.length > 0 ? clean : "attachment.bin"
}

const sanitizePathSegment = (raw: string): string =>
  raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96) || "default"

const metaBlobIdFor = (sessionId: string, uploadId: string): string =>
  `${META_BLOB_PREFIX}${encodeURIComponent(sessionId)}:${uploadId}`

const sessionMetaPrefixFor = (sessionId: string): string =>
  `${META_BLOB_PREFIX}${encodeURIComponent(sessionId)}:`

const StoredUploadJsonSchema = Schema.fromJsonString(Schema.Unknown)

export interface SessionUploadStoreConfig {
  readonly db?: DbApi | undefined
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly storageRoot?: string | undefined
  readonly documentText?: typeof DocumentText.Service | undefined
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
}

export class SessionUploadStore extends Context.Service<
  SessionUploadStore,
  SessionUploadStoreApi
>()("openagents/SessionUploadStore") {
  static readonly makeEffuseDb = (
    config: SessionUploadStoreConfig & { readonly db: DbApi }
  ): SessionUploadStoreApi => {
    const storageRoot =
      config.storageRoot !== undefined
        ? assertStorageRootOutsideGitTree(config.storageRoot)
        : defaultUploadStorageRoot()
    const docText = config.documentText ?? DocumentText.make()
    const encryptionService = config.encryptionService ?? null
    const encryptAtRest = config.encryptAtRest
    const { db } = config
    const q = db.quoteIdent
    let lazyBlobReg: BlobRegistryApi | null = config.blobRegistry ?? null

    const getBlobRegistry = (): Effect.Effect<BlobRegistryApi> => {
      if (lazyBlobReg !== null) return Effect.succeed(lazyBlobReg)
      return Effect.map(makeBlobRegistryFromDbAndStorage(db), (reg) => {
        lazyBlobReg = reg
        return reg
      })
    }

    const loadRawUploadRecord = (
      accountId: string,
      sessionId: string,
      uploadId: string
    ): Effect.Effect<StoredSessionUpload | null, SessionUploadError> =>
      Effect.gen(function* () {
        const reg = yield* getBlobRegistry()
        const metaId = metaBlobIdFor(sessionId, uploadId)
        const opt = yield* reg.getBlobBytes(metaId).pipe(Effect.option)
        if (Option.isNone(opt)) return null
        if (opt.value.metadata.accountId !== accountId) return null
        const rawJson = Buffer.from(opt.value.bytes).toString("utf8")
        const parsedOpt = Schema.decodeUnknownOption(StoredUploadJsonSchema)(rawJson)
        if (Option.isNone(parsedOpt) || typeof parsedOpt.value !== "object" || parsedOpt.value === null) {
          return null
        }
        const rec = parsedOpt.value as StoredSessionUpload
        if (rec.accountId !== accountId || rec.sessionId !== sessionId) return null
        return rec
      })

    const listRawSessionRecords = (
      accountId: string,
      sessionId: string
    ): Effect.Effect<ReadonlyArray<StoredSessionUpload>, SessionUploadError> =>
      Effect.gen(function* () {
        const prefix = sessionMetaPrefixFor(sessionId)
        const rows = yield* db
          .query<{ readonly blob_id: string }>(
            `SELECT ${q("blob_id")} FROM ${q("storage_blobs")} WHERE ${q("account_id")} = ? AND ${q("blob_id")} LIKE ? ORDER BY ${q("created_at_ms")} ASC`,
            [accountId, `${prefix}%`]
          )
          .pipe(Effect.mapError(mapDbErr))
        const reg = yield* getBlobRegistry()
        const out: Array<StoredSessionUpload> = []
        for (const row of rows) {
          const opt = yield* reg.getBlobBytes(row.blob_id).pipe(Effect.option)
          if (Option.isNone(opt)) continue
          const parsedOpt = Schema.decodeUnknownOption(StoredUploadJsonSchema)(
            Buffer.from(opt.value.bytes).toString("utf8")
          )
          if (Option.isSome(parsedOpt) && typeof parsedOpt.value === "object" && parsedOpt.value !== null) {
            const rec = parsedOpt.value as StoredSessionUpload
            if (rec.accountId === accountId && rec.sessionId === sessionId) {
              out.push(rec)
            }
          }
        }
        return out.sort((a, b) => a.createdAtMs - b.createdAtMs)
      })

    const decryptStoredText = (
      record: StoredSessionUpload,
      storedText: string | undefined
    ): Effect.Effect<string | undefined, SessionUploadError> => {
      if (storedText === undefined || !isVaultCryptoV2Envelope(storedText)) {
        return Effect.succeed(storedText)
      }
      if (!encryptionService) {
        return Effect.fail(
          new SessionUploadError(
            "Encrypted session upload requires EncryptionKeyService.",
            503,
            "kms_unconfigured"
          )
        )
      }
      const cleanTeam = record.teamId?.trim() || undefined
      return encryptionService
        .decryptRecordString({
          tableName: "sessionUploads",
          tenantScope: cleanTeam ? "team" : "account",
          tenantId: cleanTeam ?? record.accountId,
          recordId: record.uploadId,
          stored: storedText,
          subPurpose: "extracted_text",
          ...(cleanTeam ? { teamId: cleanTeam } : {})
        })
        .pipe(Effect.mapError(mapUploadCryptoError))
    }

    const decryptStoredBytes = (
      record: StoredSessionUpload,
      rawBytes: Uint8Array
    ): Effect.Effect<Uint8Array, SessionUploadError> => {
      if (!hasVaultV2BytesPrefix(rawBytes)) return Effect.succeed(rawBytes)
      const asUtf8 = Buffer.from(rawBytes).toString("utf8")
      if (!isVaultCryptoV2Envelope(asUtf8)) return Effect.succeed(rawBytes)
      if (!encryptionService) {
        return Effect.fail(
          new SessionUploadError(
            "Encrypted session upload bytes require EncryptionKeyService.",
            503,
            "kms_unconfigured"
          )
        )
      }
      const cleanTeam = record.teamId?.trim() || undefined
      return encryptionService
        .decryptRecordBytes({
          tableName: "sessionUploads",
          tenantScope: cleanTeam ? "team" : "account",
          tenantId: cleanTeam ?? record.accountId,
          recordId: record.uploadId,
          stored: rawBytes,
          subPurpose: "file_bytes",
          ...(cleanTeam ? { teamId: cleanTeam } : {})
        })
        .pipe(Effect.mapError(mapUploadCryptoError))
    }

    const hydrateUploadRecord = (
      record: StoredSessionUpload
    ): Effect.Effect<StoredSessionUpload, SessionUploadError> =>
      Effect.gen(function* () {
        const plainText = yield* decryptStoredText(record, record.attachment.extractedText)
        if (plainText === record.attachment.extractedText) return record
        return {
          ...record,
          attachment: {
            ...record.attachment,
            ...(plainText !== undefined ? { extractedText: plainText } : {})
          }
        }
      })

    const saveUpload: SessionUploadStoreApi["saveUpload"] = (input) =>
      Effect.gen(function* () {
        const cleanName = sanitizeFileName(input.fileName)
        if (input.bytes.byteLength === 0) {
          return yield* Effect.fail(
            new SessionUploadError("Uploaded file must not be empty.", 400, "empty_file")
          )
        }
        if (input.bytes.byteLength > MAX_DOCUMENT_UPLOAD_BYTES) {
          return yield* Effect.fail(
            new SessionUploadError(
              `File "${cleanName}" exceeds the 16 MiB upload limit (${input.bytes.byteLength} bytes).`,
              413,
              "oversized"
            )
          )
        }

        const classified = classifyAttachmentFile(cleanName, input.mimeType)
        if (!classified.supported) {
          return yield* Effect.fail(
            new SessionUploadError(
              `Unsupported file format for "${cleanName}" (${classified.mimeType}).`,
              415,
              "unsupported"
            )
          )
        }

        const uploadId = `upl_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
        const cleanTeam = input.teamId?.trim() || undefined
        const ext = extractExtension(cleanName)
        const sessionDir = path.join(
          storageRoot,
          sanitizePathSegment(input.accountId),
          sanitizePathSegment(input.sessionId)
        )
        const diskPath = path.join(sessionDir, `${uploadId}${ext || ".bin"}`)

        const bytesEnc = encryptionService
          ? yield* encryptionService
              .encryptRecordBytes({
                tableName: "sessionUploads",
                tenantScope: cleanTeam ? "team" : "account",
                tenantId: cleanTeam ?? input.accountId,
                recordId: uploadId,
                plaintext: input.bytes,
                subPurpose: "file_bytes",
                ...(cleanTeam ? { teamId: cleanTeam } : {}),
                ...(encryptAtRest !== undefined ? { forceEncrypt: encryptAtRest } : {})
              })
              .pipe(Effect.mapError(mapUploadCryptoError))
          : { encrypted: false, bytes: input.bytes }

        let extractedText: string | undefined
        let extractedChars: number | undefined
        let truncated: boolean | undefined
        let pageCount: number | undefined
        let likelyVisualOrScanned: boolean | undefined

        if (bytesEnc.encrypted) {
          if (classified.category !== "image") {
            const tempExtractPath = path.join(sessionDir, `${uploadId}.extract.tmp${ext || ".bin"}`)
            yield* Effect.tryPromise({
              try: async () => {
                await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 })
                await fs.writeFile(tempExtractPath, input.bytes, { mode: 0o600 })
              },
              catch: (err) =>
                new SessionUploadError(
                  `Failed to stage upload for extraction: ${err instanceof Error ? err.message : String(err)}`,
                  500,
                  "storage_error"
                )
            })
            const extraction = yield* docText
              .extractFile(tempExtractPath, { fileName: cleanName })
              .pipe(
                Effect.ensuring(
                  Effect.promise(() =>
                    fs.rm(tempExtractPath, { force: true }).catch(() => undefined)
                  )
                ),
                Effect.mapError(
                  (err: DocumentTextError) =>
                    new SessionUploadError(err.message, err.status, err.code)
                )
              )
            extractedText = extraction.text
            extractedChars = extraction.charCount
            truncated = extraction.truncated
            pageCount = extraction.pageCount
            likelyVisualOrScanned = extraction.likelyVisualOrScanned
          }
          yield* Effect.tryPromise({
            try: async () => {
              await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 })
              await fs.writeFile(diskPath, bytesEnc.bytes, { mode: 0o600 })
            },
            catch: (err) =>
              new SessionUploadError(
                `Failed to persist encrypted upload outside repository: ${err instanceof Error ? err.message : String(err)}`,
                500,
                "storage_error"
              )
          })
        } else {
          yield* Effect.tryPromise({
            try: async () => {
              await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 })
              await fs.writeFile(diskPath, input.bytes, { mode: 0o600 })
            },
            catch: (err) =>
              new SessionUploadError(
                `Failed to persist upload outside repository: ${err instanceof Error ? err.message : String(err)}`,
                500,
                "storage_error"
              )
          })
          if (classified.category !== "image") {
            const extraction = yield* docText.extractFile(diskPath, { fileName: cleanName }).pipe(
              Effect.mapError((err: DocumentTextError) => {
                void fs.rm(diskPath, { force: true }).catch(() => undefined)
                return new SessionUploadError(err.message, err.status, err.code)
              })
            )
            extractedText = extraction.text
            extractedChars = extraction.charCount
            truncated = extraction.truncated
            pageCount = extraction.pageCount
            likelyVisualOrScanned = extraction.likelyVisualOrScanned
          }
        }

        const storedExtractedText =
          extractedText !== undefined && encryptionService && bytesEnc.encrypted
            ? (
                yield* encryptionService
                  .encryptRecordString({
                    tableName: "sessionUploads",
                    tenantScope: cleanTeam ? "team" : "account",
                    tenantId: cleanTeam ?? input.accountId,
                    recordId: uploadId,
                    plaintext: extractedText,
                    subPurpose: "extracted_text",
                    ...(cleanTeam ? { teamId: cleanTeam } : {}),
                    ...(encryptAtRest !== undefined ? { forceEncrypt: encryptAtRest } : {})
                  })
                  .pipe(Effect.mapError(mapUploadCryptoError))
              ).value
            : extractedText

        const reg = yield* getBlobRegistry()
        const payloadBlob = yield* reg
          .putBlob({
            blobId: uploadId,
            accountId: input.accountId,
            contentType: bytesEnc.encrypted ? "application/octet-stream" : classified.mimeType,
            bytes: bytesEnc.bytes
          })
          .pipe(Effect.mapError(mapDbErr))
        const storageId = payloadBlob.blobId

        const now = Date.now()
        const category =
          input.source === "pasted-text" ? ("pasted-text" as const) : classified.category
        const baseAttachment: FileAttachmentRef = {
          id: uploadId,
          uploadId,
          name: cleanName,
          mimeType: classified.mimeType,
          sizeBytes: input.bytes.byteLength,
          category,
          ...(extractedChars !== undefined ? { extractedChars } : {}),
          ...(truncated !== undefined ? { truncated } : {}),
          ...(pageCount !== undefined ? { pageCount } : {}),
          ...(likelyVisualOrScanned !== undefined ? { likelyVisualOrScanned } : {}),
          storageId,
          source: input.source ?? "upload",
          status: "ready"
        }

        const storedRecord: StoredSessionUpload = {
          uploadId,
          accountId: input.accountId,
          sessionId: input.sessionId,
          attachment: {
            ...baseAttachment,
            ...(storedExtractedText !== undefined ? { extractedText: storedExtractedText } : {})
          },
          diskPath,
          storageId,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
          encrypted: bytesEnc.encrypted,
          ...("cmkKeyId" in bytesEnc && bytesEnc.cmkKeyId !== undefined
            ? { cmkKeyId: bytesEnc.cmkKeyId }
            : {}),
          createdAtMs: now
        }

        yield* reg
          .putBlob({
            blobId: metaBlobIdFor(input.sessionId, uploadId),
            accountId: input.accountId,
            contentType: "application/json; charset=utf-8",
            bytes: Buffer.from(JSON.stringify(storedRecord), "utf8"),
            createdAtMs: now
          })
          .pipe(Effect.mapError(mapDbErr))

        const allSessionRecords = yield* listRawSessionRecords(input.accountId, input.sessionId)
        if (allSessionRecords.length > MAX_STORED_UPLOADS_PER_SESSION) {
          const overflow = allSessionRecords.slice(
            0,
            allSessionRecords.length - MAX_STORED_UPLOADS_PER_SESSION
          )
          for (const old of overflow) {
            yield* reg.deleteBlob(metaBlobIdFor(input.sessionId, old.uploadId)).pipe(Effect.ignore)
            if (old.storageId) {
              yield* reg.deleteBlob(old.storageId).pipe(Effect.ignore)
            }
            yield* Effect.promise(() => fs.rm(old.diskPath, { force: true }).catch(() => undefined))
          }
        }

        return {
          ...storedRecord,
          attachment: {
            ...baseAttachment,
            ...(extractedText !== undefined ? { extractedText } : {})
          }
        }
      })

    const getUpload: SessionUploadStoreApi["getUpload"] = (accountId, sessionId, uploadId) =>
      Effect.gen(function* () {
        const raw = yield* loadRawUploadRecord(accountId, sessionId, uploadId)
        if (!raw) return null
        return yield* hydrateUploadRecord(raw)
      })

    const listSessionUploads: SessionUploadStoreApi["listSessionUploads"] = (
      accountId,
      sessionId
    ) =>
      Effect.gen(function* () {
        const sorted = yield* listRawSessionRecords(accountId, sessionId)
        const hydrated = yield* Effect.forEach(sorted, hydrateUploadRecord)
        return hydrated.map((rec) => rec.attachment)
      })

    const readUploadBytes: SessionUploadStoreApi["readUploadBytes"] = (
      accountId,
      sessionId,
      uploadId
    ) =>
      Effect.gen(function* () {
        const rawRecord = yield* loadRawUploadRecord(accountId, sessionId, uploadId)
        if (!rawRecord) return null
        const localBytes = yield* Effect.tryPromise({
          try: () => fs.readFile(rawRecord.diskPath),
          catch: () => null
        }).pipe(Effect.orElseSucceed(() => null))
        if (localBytes !== null) {
          const plainBytes = yield* decryptStoredBytes(rawRecord, new Uint8Array(localBytes))
          return {
            bytes: plainBytes,
            mimeType: rawRecord.attachment.mimeType,
            name: rawRecord.attachment.name
          }
        }
        if (rawRecord.storageId) {
          const reg = yield* getBlobRegistry()
          const blobOpt = yield* reg.getBlobBytes(rawRecord.storageId).pipe(Effect.option)
          if (Option.isSome(blobOpt)) {
            const plainBytes = yield* decryptStoredBytes(rawRecord, blobOpt.value.bytes)
            return {
              bytes: plainBytes,
              mimeType: rawRecord.attachment.mimeType,
              name: rawRecord.attachment.name
            }
          }
        }
        return null
      })

    const resolveAttachmentsForTurn: SessionUploadStoreApi["resolveAttachmentsForTurn"] = (
      accountId,
      sessionId,
      refs
    ) =>
      Effect.gen(function* () {
        if (refs.length === 0) return []
        const out: Array<FileAttachmentRef> = []
        for (const ref of refs) {
          if (ref.extractedText && ref.extractedText.length > 0) {
            out.push(ref)
            continue
          }
          const lookupId = ref.uploadId ?? ref.id
          const stored = yield* getUpload(accountId, sessionId, lookupId).pipe(
            Effect.orElseSucceed(() => null)
          )
          if (stored !== null) {
            out.push({
              ...ref,
              ...(stored.attachment.extractedText !== undefined
                ? { extractedText: stored.attachment.extractedText }
                : {}),
              ...(stored.attachment.extractedChars !== undefined
                ? { extractedChars: stored.attachment.extractedChars }
                : {}),
              ...(stored.attachment.truncated !== undefined
                ? { truncated: stored.attachment.truncated }
                : {}),
              ...(stored.attachment.pageCount !== undefined
                ? { pageCount: stored.attachment.pageCount }
                : {}),
              ...(stored.attachment.likelyVisualOrScanned !== undefined
                ? { likelyVisualOrScanned: stored.attachment.likelyVisualOrScanned }
                : {}),
              ...(stored.storageId !== undefined ? { storageId: stored.storageId } : {})
            })
          } else {
            out.push(ref)
          }
        }
        return out
      })

    return SessionUploadStore.of({
      storageRoot,
      saveUpload,
      getUpload,
      listSessionUploads,
      readUploadBytes,
      resolveAttachmentsForTurn,
      getRawStoredUploadForInspection: (accountId, sessionId, uploadId) =>
        loadRawUploadRecord(accountId, sessionId, uploadId).pipe(
          Effect.map((raw) => {
            if (!raw) return null
            return {
              diskPath: raw.diskPath,
              ...(raw.attachment.extractedText !== undefined
                ? { storedExtractedText: raw.attachment.extractedText }
                : {}),
              encrypted: Boolean(
                raw.encrypted || isVaultCryptoV2Envelope(raw.attachment.extractedText)
              ),
              ...(raw.teamId !== undefined ? { teamId: raw.teamId } : {}),
              ...(raw.cmkKeyId !== undefined ? { cmkKeyId: raw.cmkKeyId } : {})
            }
          }),
          Effect.orElseSucceed(() => null)
        )
    })
  }

  static readonly make = (config?: SessionUploadStoreConfig): SessionUploadStoreApi => {
    if (config?.db !== undefined) {
      return SessionUploadStore.makeEffuseDb({ ...config, db: config.db })
    }
    const resolvedRoot =
      config?.storageRoot !== undefined
        ? assertStorageRootOutsideGitTree(config.storageRoot)
        : defaultUploadStorageRoot()
    const lazy = createLazyIsolatedEffuseDeps()
    let cached: SessionUploadStoreApi | null = null

    const getStore = (): Effect.Effect<SessionUploadStoreApi, SessionUploadError> => {
      if (cached !== null) return Effect.succeed(cached)
      return lazy.getDeps().pipe(
        Effect.map((deps) => {
          if (cached === null) {
            cached = SessionUploadStore.makeEffuseDb({
              ...config,
              storageRoot: resolvedRoot,
              db: deps.db,
              blobRegistry: deps.blobRegistry
            })
          }
          return cached
        }),
        Effect.mapError(mapDbErr)
      )
    }

    return SessionUploadStore.of({
      storageRoot: resolvedRoot,
      saveUpload: (i) => Effect.flatMap(getStore(), (s) => s.saveUpload(i)),
      getUpload: (a, sid, uid) => Effect.flatMap(getStore(), (s) => s.getUpload(a, sid, uid)),
      listSessionUploads: (a, sid) =>
        Effect.flatMap(getStore(), (s) => s.listSessionUploads(a, sid)),
      readUploadBytes: (a, sid, uid) =>
        Effect.flatMap(getStore(), (s) => s.readUploadBytes(a, sid, uid)),
      resolveAttachmentsForTurn: (a, sid, refs) =>
        Effect.flatMap(getStore().pipe(Effect.orDie), (s) =>
          s.resolveAttachmentsForTurn(a, sid, refs)
        ),
      getRawStoredUploadForInspection: (a, sid, uid) =>
        Effect.flatMap(getStore().pipe(Effect.orDie), (s) =>
          s.getRawStoredUploadForInspection!(a, sid, uid)
        )
    })
  }

  static readonly makeMemory = SessionUploadStore.make

  static readonly layerFromEnv: Layer.Layer<SessionUploadStore, never, DocumentText> = Layer.effect(
    SessionUploadStore,
    Effect.gen(function* () {
      const docText = yield* DocumentText
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      return SessionUploadStore.makeEffuseDb({
        db: deps.db,
        blobRegistry: deps.blobRegistry,
        documentText: docText,
        encryptionService: Option.isSome(ctxEnc) ? ctxEnc.value : null
      })
    })
  )
}
