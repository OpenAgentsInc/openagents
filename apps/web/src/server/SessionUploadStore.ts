/**
 * Session-scoped multi-format file upload store.
 *
 * Security & storage invariants:
 * - Uploaded bytes are NEVER written inside the project git working tree.
 *   `assertStorageRootOutsideGitTree` enforces that local fallback storage lives
 *   strictly outside `process.cwd()` and any git repository root (defaults to `os.tmpdir()`).
 * - When Convex is configured (`CONVEX_URL` + `CONVEX_DEPLOY_KEY`), blobs are also
 *   persisted to Convex File Storage via `events:generateUploadUrl` / `events:getBlobUrl`.
 * - Every non-image document/code/text upload runs through the isolated `DocumentText`
 *   child-process extractor (`--max-old-space-size=192`, 15s timeout, 16 MiB cap).
 */
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import {
  classifyAttachmentFile,
  extractExtension,
  MAX_DOCUMENT_UPLOAD_BYTES
} from "@openagentsinc/shared/composer.ts"
import type { FileAttachmentRef } from "@openagentsinc/shared/wire.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "./ConvexAdminClient.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi,
  hasVaultV2BytesPrefix
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import { DocumentText, DocumentTextError } from "./DocumentText.ts"

const MAX_STORED_UPLOADS_PER_SESSION = 64

export class SessionUploadError {
  readonly _tag = "SessionUploadError"
  readonly status: number
  readonly code: string
  readonly message: string
  readonly cause?: unknown
  constructor(message: string, status = 400, code = "upload_failed", cause?: unknown) {
    this.message = message
    this.status = status
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

const mapUploadCryptoError = (err: VaultCryptoError): SessionUploadError =>
  new SessionUploadError(err.message, err.status, err.reason, err)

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
  ) => Effect.Effect<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly name: string } | null, SessionUploadError>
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

/**
 * Ensures the upload directory NEVER sits inside the project git working tree.
 */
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
  const configured = (process.env["OA_SESSION_UPLOAD_DIR"] ?? "").trim()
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

export interface SessionUploadStoreConfig {
  readonly storageRoot?: string | undefined
  readonly documentText?: typeof DocumentText.Service | undefined
  readonly convexAdmin?: typeof ConvexAdminClient.Service | null | undefined
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
}

export class SessionUploadStore extends Context.Service<
  SessionUploadStore,
  SessionUploadStoreApi
>()("openagents/SessionUploadStore") {
  static readonly make = (config?: SessionUploadStoreConfig): SessionUploadStoreApi => {
    const storageRoot =
      config?.storageRoot !== undefined
        ? assertStorageRootOutsideGitTree(config.storageRoot)
        : defaultUploadStorageRoot()
    const docText = config?.documentText ?? DocumentText.make()
    const convexAdmin = config?.convexAdmin ?? null
    const encryptionService = config?.encryptionService ?? null
    const encryptAtRest = config?.encryptAtRest

    // Keyed by `${accountId}\0${sessionId}` -> Map<uploadId, StoredSessionUpload>
    const bySession = new Map<string, Map<string, StoredSessionUpload>>()

    const sessionKey = (accountId: string, sessionId: string) => `${accountId}\0${sessionId}`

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
      if (!hasVaultV2BytesPrefix(rawBytes)) {
        return Effect.succeed(rawBytes)
      }
      const asUtf8 = Buffer.from(rawBytes).toString("utf8")
      if (!isVaultCryptoV2Envelope(asUtf8)) {
        return Effect.succeed(rawBytes)
      }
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
      Effect.gen(function*() {
        const plainText = yield* decryptStoredText(record, record.attachment.extractedText)
        if (plainText === record.attachment.extractedText) {
          return record
        }
        return {
          ...record,
          attachment: {
            ...record.attachment,
            ...(plainText !== undefined ? { extractedText: plainText } : {})
          }
        }
      })

    const uploadToConvexBlob = (
      accountId: string,
      bytes: Uint8Array,
      mimeType: string
    ): Effect.Effect<string | undefined> => {
      if (convexAdmin === null) return Effect.succeed(undefined)
      return convexAdmin
        .mutation<string>("events:generateUploadUrl", {}, { actingAsAccountId: accountId })
        .pipe(
          Effect.flatMap((uploadUrl) =>
            Effect.tryPromise({
              try: async () => {
                const res = await fetch(uploadUrl, {
                  method: "POST",
                  headers: { "content-type": mimeType || "application/octet-stream" },
                  body: Buffer.from(bytes)
                })
                if (!res.ok) return undefined
                const payload = (await res.json()) as { storageId?: unknown }
                return typeof payload.storageId === "string" && payload.storageId.length > 0
                  ? payload.storageId
                  : undefined
              },
              catch: () => undefined
            })
          ),
          Effect.catch(() => Effect.succeed(undefined))
        )
    }

    const saveUpload: SessionUploadStoreApi["saveUpload"] = (input) =>
      Effect.gen(function*() {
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

        // Extract text in isolated child process for all non-image attachments.
        // When KMS/CMEK encryption is active, stage plaintext in an ephemeral 0o600
        // file solely for extraction and immediately unlink it before writing oa_v2: bytes.
        let extractedText: string | undefined = undefined
        let extractedChars: number | undefined = undefined
        let truncated: boolean | undefined = undefined
        let pageCount: number | undefined = undefined
        let likelyVisualOrScanned: boolean | undefined = undefined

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
                  Effect.promise(() => fs.rm(tempExtractPath, { force: true }).catch(() => undefined))
                ),
                Effect.mapError((err: DocumentTextError) =>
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
            const extraction = yield* docText
              .extractFile(diskPath, { fileName: cleanName })
              .pipe(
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

        const storageId = yield* uploadToConvexBlob(
          input.accountId,
          bytesEnc.bytes,
          bytesEnc.encrypted ? "application/octet-stream" : classified.mimeType
        )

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
          ...(storageId !== undefined ? { storageId } : {}),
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
          ...(storageId !== undefined ? { storageId } : {}),
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
          encrypted: bytesEnc.encrypted,
          ...("cmkKeyId" in bytesEnc && bytesEnc.cmkKeyId !== undefined
            ? { cmkKeyId: bytesEnc.cmkKeyId }
            : {}),
          createdAtMs: Date.now()
        }
        const returnRecord: StoredSessionUpload = {
          ...storedRecord,
          attachment: {
            ...baseAttachment,
            ...(extractedText !== undefined ? { extractedText } : {})
          }
        }

        const key = sessionKey(input.accountId, input.sessionId)
        let bucket = bySession.get(key)
        if (!bucket) {
          bucket = new Map()
          bySession.set(key, bucket)
        }
        bucket.set(uploadId, storedRecord)
        if (bucket.size > MAX_STORED_UPLOADS_PER_SESSION) {
          const oldest = Array.from(bucket.values()).sort((a, b) => a.createdAtMs - b.createdAtMs)[0]
          if (oldest) {
            bucket.delete(oldest.uploadId)
            void fs.rm(oldest.diskPath, { force: true }).catch(() => undefined)
          }
        }

        return returnRecord
      })

    const getUpload: SessionUploadStoreApi["getUpload"] = (accountId, sessionId, uploadId) =>
      Effect.gen(function*() {
        const bucket = bySession.get(sessionKey(accountId, sessionId))
        const raw = bucket?.get(uploadId) ?? null
        if (!raw) return null
        return yield* hydrateUploadRecord(raw)
      })

    const listSessionUploads: SessionUploadStoreApi["listSessionUploads"] = (accountId, sessionId) =>
      Effect.gen(function*() {
        const bucket = bySession.get(sessionKey(accountId, sessionId))
        if (!bucket) return []
        const sorted = Array.from(bucket.values()).sort((a, b) => a.createdAtMs - b.createdAtMs)
        const hydrated = yield* Effect.forEach(sorted, hydrateUploadRecord)
        return hydrated.map((rec) => rec.attachment)
      })

    const readUploadBytes: SessionUploadStoreApi["readUploadBytes"] = (
      accountId,
      sessionId,
      uploadId
    ) =>
      Effect.gen(function*() {
        const bucket = bySession.get(sessionKey(accountId, sessionId))
        const rawRecord = bucket?.get(uploadId) ?? null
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
        if (convexAdmin !== null && rawRecord.storageId) {
          const blobUrl = yield* convexAdmin
            .query<string | null>(
              "events:getBlobUrl",
              { storageId: rawRecord.storageId },
              { actingAsAccountId: accountId }
            )
            .pipe(Effect.orElseSucceed(() => null))
          if (typeof blobUrl === "string" && blobUrl.length > 0) {
            const remoteBytes = yield* Effect.tryPromise({
              try: async () => {
                const res = await fetch(blobUrl)
                if (!res.ok) return null
                return new Uint8Array(await res.arrayBuffer())
              },
              catch: () => null
            }).pipe(Effect.orElseSucceed(() => null))
            if (remoteBytes !== null) {
              const plainBytes = yield* decryptStoredBytes(rawRecord, remoteBytes)
              return {
                bytes: plainBytes,
                mimeType: rawRecord.attachment.mimeType,
                name: rawRecord.attachment.name
              }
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
      Effect.gen(function*() {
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
        Effect.sync(() => {
          const bucket = bySession.get(sessionKey(accountId, sessionId))
          const raw = bucket?.get(uploadId) ?? null
          if (!raw) return null
          return {
            diskPath: raw.diskPath,
            ...(raw.attachment.extractedText !== undefined
              ? { storedExtractedText: raw.attachment.extractedText }
              : {}),
            encrypted: Boolean(raw.encrypted || isVaultCryptoV2Envelope(raw.attachment.extractedText)),
            ...(raw.teamId !== undefined ? { teamId: raw.teamId } : {}),
            ...(raw.cmkKeyId !== undefined ? { cmkKeyId: raw.cmkKeyId } : {})
          }
        })
    })
  }

  static readonly layerFromEnv: Layer.Layer<SessionUploadStore, never, DocumentText> = Layer.effect(
    SessionUploadStore,
    Effect.gen(function*() {
      const docText = yield* DocumentText
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      const convexEnv = resolveConvexAdminEnv()
      const convexAdmin =
        convexEnv !== null
          ? ConvexAdminClient.make({
              convexUrl: convexEnv.convexUrl,
              deployKey: convexEnv.deployKey
            })
          : null
      return SessionUploadStore.make({
        documentText: docText,
        convexAdmin,
        encryptionService: ctxEnc._tag === "Some" ? ctxEnc.value : null
      })
    })
  )
}
