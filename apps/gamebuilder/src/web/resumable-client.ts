/**
 * Client-side resumable content-addressed chunked `.e3dworld.zip` upload/download
 * with automatic chunk retry & SHA-256 verification, plus persistent offline-outage
 * command delta queueing and reconnect reconciliation.
 */

import { Context, Data, Duration, Effect, Layer } from "effect"
import type {
  OfflineDeltaQueueEntry,
  ReconciliationConflict,
  WorldCommand,
  WorldSnapshot
} from "@openagentsinc/worlds"

const OUTAGE_DB_NAME = "openagents_gamebuilder_outage_queue_v1"
const OUTAGE_STORE = "delta_queues"
const DEFAULT_UPLOAD_CHUNK_SIZE = 256 * 1024
const DEFAULT_DOWNLOAD_CHUNK_SIZE = 256 * 1024

export interface ResumableTransferProgress {
  readonly phase: "uploading" | "downloading" | "verifying" | "complete"
  readonly uploadId?: string | undefined
  readonly completedChunks: number
  readonly totalChunks: number
  readonly transferredBytes: number
  readonly totalBytes: number
}

export interface ResumableUploadOptions {
  readonly origin?: string | undefined
  readonly worldId?: string | undefined
  readonly fileName?: string | undefined
  readonly bytes: Uint8Array
  readonly chunkSize?: number | undefined
  readonly maxRetries?: number | undefined
  readonly retryDelayMs?: number | undefined
  readonly resumeUploadId?: string | undefined
  readonly ownerActorId?: string | undefined
  readonly ownerName?: string | undefined
  readonly ownerPubKey?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((progress: ResumableTransferProgress) => void) | undefined
}

export interface ResumableUploadResult {
  readonly ok: true
  readonly uploadId: string
  readonly worldId: string
  readonly snapshot: WorldSnapshot
  readonly sha256: string
  readonly uploadedChunks: ReadonlyArray<number>
  readonly skippedChunks: ReadonlyArray<number>
}

export interface ResumableDownloadOptions {
  readonly origin?: string | undefined
  readonly worldId: string
  readonly chunkSize?: number | undefined
  readonly maxRetries?: number | undefined
  readonly retryDelayMs?: number | undefined
  readonly existingBytes?: Uint8Array | undefined
  readonly expectedEtag?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((progress: ResumableTransferProgress) => void) | undefined
}

export interface ResumableDownloadResult {
  readonly bytes: Uint8Array
  readonly etag: string
  readonly sha256: string
  readonly resumedFromBytes: number
  readonly totalBytes: number
}

export type ReconcileStrategy = "merge" | "fork_on_conflict"

export type ReconcileApiResponse =
  | {
      readonly status: "merged"
      readonly worldId: string
      readonly baseRev: number
      readonly serverRev: number
      readonly snapshot: WorldSnapshot
      readonly mergedState: WorldSnapshot
      readonly appliedCommandIds: ReadonlyArray<string>
      readonly conflicts: ReadonlyArray<ReconciliationConflict>
    }
  | {
      readonly status: "conflicts"
      readonly worldId: string
      readonly baseRev: number
      readonly serverRev: number
      readonly serverSnapshot: WorldSnapshot
      readonly mergedState: WorldSnapshot
      readonly appliedCommandIds: ReadonlyArray<string>
      readonly conflicts: ReadonlyArray<ReconciliationConflict>
      readonly forkedCopySnapshot?: WorldSnapshot | undefined
      readonly forkedWorldId?: string | undefined
      readonly forkedInviteCode?: string | undefined
    }

export interface PendingReconciliationConflict {
  readonly worldId: string
  readonly baseRev: number
  readonly serverRev: number
  readonly serverSnapshot: WorldSnapshot
  readonly conflicts: ReadonlyArray<ReconciliationConflict>
  readonly forkedCopySnapshot?: WorldSnapshot | undefined
  readonly commands: ReadonlyArray<OfflineDeltaQueueEntry>
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

export const sha256HexBytes = async (bytes: Uint8Array): Promise<string> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer)
  return toHex(new Uint8Array(digest))
}

const normalizeOrigin = (origin?: string): string => (origin ? origin.replace(/\/+$/, "") : "")

const extractShaFromEtag = (etag: string | null): string | null => {
  if (!etag) return null
  const clean = etag.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "")
  if (!clean.toLowerCase().startsWith("sha256:")) return null
  const hex = clean.slice("sha256:".length).toLowerCase()
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null
}

export class GameBuilderTransferError extends Data.TaggedError("GameBuilderTransferError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toTransferError = (err: unknown, fallback = "Transfer failed"): GameBuilderTransferError =>
  err instanceof GameBuilderTransferError
    ? err
    : new GameBuilderTransferError({
        message: err instanceof Error ? err.message : err ? String(err) : fallback,
        cause: err
      })

const tryTransfer = <A>(fn: () => Promise<A>): Effect.Effect<A, GameBuilderTransferError> =>
  Effect.tryPromise({
    try: fn,
    catch: (err) => toTransferError(err)
  })

const withRetriesEffect = <T>(
  maxRetries: number,
  retryDelayMs: number,
  fn: (attempt: number) => Promise<T>
): Effect.Effect<T, GameBuilderTransferError> =>
  Effect.gen(function* () {
    let lastErr: GameBuilderTransferError = new GameBuilderTransferError({
      message: "Retry failed"
    })
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = yield* tryTransfer(() => fn(attempt)).pipe(Effect.result)
      if (res._tag === "Success") {
        return res.success
      }
      lastErr = res.failure
      if (attempt < maxRetries && retryDelayMs > 0) {
        yield* Effect.sleep(Duration.millis(retryDelayMs * (attempt + 1)))
      }
    }
    return yield* Effect.fail(lastErr)
  })

/**
 * Effect-native resumable chunked upload for `.e3dworld.zip` archives with
 * per-chunk + full SHA-256 verification and `Effect.sleep` retry backoff.
 */
export const uploadWorldZipResumableEffect = (
  options: ResumableUploadOptions
): Effect.Effect<ResumableUploadResult, GameBuilderTransferError> =>
  Effect.gen(function* () {
    const fetchFn = options.fetchImpl ?? fetch
    const origin = normalizeOrigin(options.origin)
    const bytes = options.bytes
    const totalBytes = bytes.byteLength
    const requestedChunkSize = options.chunkSize ?? DEFAULT_UPLOAD_CHUNK_SIZE
    const maxRetries = options.maxRetries ?? 3
    const retryDelayMs = options.retryDelayMs ?? 150
    const expectedSha256 = yield* tryTransfer(() => sha256HexBytes(bytes))

    let uploadId = options.resumeUploadId ?? ""
    let chunkSize = requestedChunkSize
    let totalChunks = Math.ceil(totalBytes / chunkSize)
    let receivedSet = new Set<number>()

    if (uploadId) {
      const statusRes = yield* tryTransfer(() =>
        fetchFn(`${origin}/api/transfers/uploads/${encodeURIComponent(uploadId)}`)
      )
      if (statusRes.ok) {
        const status = (yield* tryTransfer(() => statusRes.json())) as {
          uploadId: string
          chunkSize: number
          totalChunks: number
          receivedChunks: ReadonlyArray<number>
        }
        uploadId = status.uploadId
        chunkSize = status.chunkSize
        totalChunks = status.totalChunks
        receivedSet = new Set(status.receivedChunks)
      } else {
        uploadId = ""
      }
    }

    if (!uploadId) {
      const initRes = yield* tryTransfer(() =>
        fetchFn(`${origin}/api/transfers/uploads`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(options.worldId ? { worldId: options.worldId } : {}),
            fileName: options.fileName ?? "world.e3dworld.zip",
            totalBytes,
            chunkSize: requestedChunkSize,
            expectedSha256,
            ...(options.ownerActorId ? { ownerActorId: options.ownerActorId } : {}),
            ...(options.ownerName ? { ownerName: options.ownerName } : {}),
            ...(options.ownerPubKey ? { ownerPubKey: options.ownerPubKey } : {})
          })
        })
      )
      if (!initRes.ok) {
        const errBody = (yield* tryTransfer(() => initRes.json()).pipe(
          Effect.catch(() => Effect.succeed({}))
        )) as { error?: string }
        return yield* Effect.fail(
          new GameBuilderTransferError({
            message: errBody.error ?? `Failed to initiate upload (HTTP ${initRes.status})`
          })
        )
      }
      const init = (yield* tryTransfer(() => initRes.json())) as {
        uploadId: string
        chunkSize: number
        totalChunks: number
        receivedChunks: ReadonlyArray<number>
      }
      uploadId = init.uploadId
      chunkSize = init.chunkSize
      totalChunks = init.totalChunks
      receivedSet = new Set(init.receivedChunks)
    }

    const skippedChunks = Array.from(receivedSet).sort((a, b) => a - b)
    const uploadedChunks: Array<number> = []
    let completedChunks = receivedSet.size
    let transferredBytes = 0
    for (const idx of receivedSet) {
      const start = idx * chunkSize
      transferredBytes += Math.min(chunkSize, totalBytes - start)
    }

    for (let index = 0; index < totalChunks; index++) {
      if (receivedSet.has(index)) continue
      const start = index * chunkSize
      const end = Math.min(start + chunkSize, totalBytes)
      const slice = bytes.subarray(start, end)
      const chunkSha = yield* tryTransfer(() => sha256HexBytes(slice))

      yield* withRetriesEffect(maxRetries, retryDelayMs, async () => {
        const putRes = await fetchFn(
          `${origin}/api/transfers/uploads/${encodeURIComponent(uploadId)}/chunks/${index}`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/octet-stream",
              "X-Chunk-Sha256": chunkSha
            },
            body: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer
          }
        )
        if (!putRes.ok) {
          const errBody = (await putRes.json().catch(() => ({}))) as { error?: string }
          const message = errBody.error ?? `Chunk ${index} upload failed (HTTP ${putRes.status})`
          throw new Error(message)
        }
      })

      uploadedChunks.push(index)
      completedChunks += 1
      transferredBytes += slice.byteLength
      options.onProgress?.({
        phase: "uploading",
        uploadId,
        completedChunks,
        totalChunks,
        transferredBytes,
        totalBytes
      })
    }

    options.onProgress?.({
      phase: "verifying",
      uploadId,
      completedChunks: totalChunks,
      totalChunks,
      transferredBytes: totalBytes,
      totalBytes
    })

    const completeRes = yield* tryTransfer(() =>
      fetchFn(`${origin}/api/transfers/uploads/${encodeURIComponent(uploadId)}/complete`, {
        method: "POST"
      })
    )
    const completeBody = (yield* tryTransfer(() => completeRes.json()).pipe(
      Effect.catch(() => Effect.succeed({}))
    )) as {
      ok?: boolean
      worldId?: string
      snapshot?: WorldSnapshot
      sha256?: string
      error?: string
    }
    if (!completeRes.ok || !completeBody.ok || !completeBody.snapshot || !completeBody.worldId) {
      return yield* Effect.fail(
        new GameBuilderTransferError({
          message: completeBody.error ?? `Failed to complete upload (HTTP ${completeRes.status})`
        })
      )
    }
    if (completeBody.sha256 && completeBody.sha256 !== expectedSha256) {
      return yield* Effect.fail(
        new GameBuilderTransferError({
          message: `Completed upload SHA-256 mismatch: expected ${expectedSha256}, got ${completeBody.sha256}`
        })
      )
    }

    options.onProgress?.({
      phase: "complete",
      uploadId,
      completedChunks: totalChunks,
      totalChunks,
      transferredBytes: totalBytes,
      totalBytes
    })

    return {
      ok: true as const,
      uploadId,
      worldId: completeBody.worldId,
      snapshot: completeBody.snapshot,
      sha256: completeBody.sha256 ?? expectedSha256,
      uploadedChunks,
      skippedChunks
    }
  })

/**
 * Resumable chunked upload for `.e3dworld.zip` archives with per-chunk + full
 * SHA-256 verification and automatic retry.
 */
export const uploadWorldZipResumable = (
  options: ResumableUploadOptions
): Promise<ResumableUploadResult> => Effect.runPromise(uploadWorldZipResumableEffect(options))

/**
 * Effect-native resumable HTTP `Range` download for `.e3dworld.zip` archives
 * with `Effect.sleep` chunk retry backoff, ETag change detection, and SHA-256 verification.
 */
export const downloadWorldZipResumableEffect = (
  options: ResumableDownloadOptions
): Effect.Effect<ResumableDownloadResult, GameBuilderTransferError> =>
  Effect.gen(function* () {
    const fetchFn = options.fetchImpl ?? fetch
    const origin = normalizeOrigin(options.origin)
    const url = `${origin}/api/worlds/${encodeURIComponent(options.worldId)}/download`
    const chunkSize = options.chunkSize ?? DEFAULT_DOWNLOAD_CHUNK_SIZE
    const maxRetries = options.maxRetries ?? 3
    const retryDelayMs = options.retryDelayMs ?? 150

    const headRes = yield* withRetriesEffect(maxRetries, retryDelayMs, async () => {
      const res = await fetchFn(url, { method: "HEAD" })
      if (!res.ok) throw new Error(`HEAD download failed (HTTP ${res.status})`)
      return res
    })

    const totalBytes = Number(headRes.headers.get("content-length") ?? "0")
    const etag = headRes.headers.get("etag") ?? ""
    const acceptsRanges = (headRes.headers.get("accept-ranges") ?? "").toLowerCase().includes("bytes")

    if (!Number.isInteger(totalBytes) || totalBytes <= 0 || !acceptsRanges) {
      const fullRes = yield* withRetriesEffect(maxRetries, retryDelayMs, async () => {
        const res = await fetchFn(url)
        if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`)
        return res
      })
      const bytes = new Uint8Array(yield* tryTransfer(() => fullRes.arrayBuffer()))
      const fullEtag = fullRes.headers.get("etag") ?? etag
      const sha256 = yield* tryTransfer(() => sha256HexBytes(bytes))
      const expectedSha = extractShaFromEtag(fullEtag)
      if (expectedSha && expectedSha !== sha256) {
        return yield* Effect.fail(
          new GameBuilderTransferError({
            message: `Downloaded world archive SHA-256 mismatch: expected ${expectedSha}, got ${sha256}`
          })
        )
      }
      return { bytes, etag: fullEtag, sha256, resumedFromBytes: 0, totalBytes: bytes.byteLength }
    }

    let offset = 0
    const chunks: Array<Uint8Array> = []
    const canResume =
      options.existingBytes &&
      options.existingBytes.byteLength > 0 &&
      options.existingBytes.byteLength <= totalBytes &&
      (!options.expectedEtag || options.expectedEtag === etag)

    if (canResume && options.existingBytes) {
      chunks.push(options.existingBytes)
      offset = options.existingBytes.byteLength
    }

    const resumedFromBytes = offset
    const totalChunks = Math.ceil(totalBytes / chunkSize)

    while (offset < totalBytes) {
      const end = Math.min(offset + chunkSize - 1, totalBytes - 1)
      const part = yield* withRetriesEffect(maxRetries, retryDelayMs, async () => {
        const headers: Record<string, string> = { Range: `bytes=${offset}-${end}` }
        if (etag) headers["If-Range"] = etag
        const res = await fetchFn(url, { headers })
        if (res.status !== 206 && res.status !== 200) {
          throw new Error(`Range download failed at byte ${offset} (HTTP ${res.status})`)
        }
        const data = new Uint8Array(await res.arrayBuffer())
        return { status: res.status, data }
      })

      if (part.status === 200) {
        chunks.length = 0
        chunks.push(part.data)
        offset = part.data.byteLength
        break
      }

      chunks.push(part.data)
      offset += part.data.byteLength
      options.onProgress?.({
        phase: "downloading",
        completedChunks: Math.min(totalChunks, Math.ceil(offset / chunkSize)),
        totalChunks,
        transferredBytes: offset,
        totalBytes
      })
    }

    const full = new Uint8Array(offset)
    let cursor = 0
    for (const part of chunks) {
      full.set(part, cursor)
      cursor += part.byteLength
    }

    options.onProgress?.({
      phase: "verifying",
      completedChunks: totalChunks,
      totalChunks,
      transferredBytes: full.byteLength,
      totalBytes
    })

    const sha256 = yield* tryTransfer(() => sha256HexBytes(full))
    const expectedSha = extractShaFromEtag(etag)
    if (expectedSha && expectedSha !== sha256) {
      return yield* Effect.fail(
        new GameBuilderTransferError({
          message: `Downloaded world archive SHA-256 mismatch: expected ${expectedSha}, got ${sha256}`
        })
      )
    }

    options.onProgress?.({
      phase: "complete",
      completedChunks: totalChunks,
      totalChunks,
      transferredBytes: full.byteLength,
      totalBytes
    })

    return {
      bytes: full,
      etag,
      sha256,
      resumedFromBytes,
      totalBytes: full.byteLength
    }
  })

/**
 * Resumable HTTP `Range` download for `.e3dworld.zip` archives with automatic
 * chunk retry, ETag change detection, and full SHA-256 verification.
 */
export const downloadWorldZipResumable = (
  options: ResumableDownloadOptions
): Promise<ResumableDownloadResult> => Effect.runPromise(downloadWorldZipResumableEffect(options))

interface StoredQueueRecord {
  readonly worldId: string
  readonly entries: ReadonlyArray<OfflineDeltaQueueEntry>
}

const openQueueDbEffect = (): Effect.Effect<IDBDatabase, GameBuilderTransferError> =>
  Effect.callback<IDBDatabase, GameBuilderTransferError>((resume) => {
    if (typeof indexedDB === "undefined") {
      resume(Effect.fail(new GameBuilderTransferError({ message: "IndexedDB unavailable" })))
      return Effect.void
    }
    let settled = false
    let openedDb: IDBDatabase | null = null
    const req = indexedDB.open(OUTAGE_DB_NAME, 1)
    const cleanup = (): void => {
      req.onupgradeneeded = null
      req.onsuccess = null
      req.onerror = null
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(OUTAGE_STORE)) {
        db.createObjectStore(OUTAGE_STORE, { keyPath: "worldId" })
      }
    }
    req.onsuccess = () => {
      if (settled) {
        req.result.close()
        return
      }
      settled = true
      openedDb = req.result
      cleanup()
      resume(Effect.succeed(req.result))
    }
    req.onerror = () => {
      if (settled) return
      settled = true
      const err = req.error
      cleanup()
      resume(Effect.fail(toTransferError(err, "IndexedDB open error")))
    }
    return Effect.sync(() => {
      settled = true
      cleanup()
      openedDb?.close()
    })
  })

const withQueueDbEffect = <A>(
  use: (db: IDBDatabase) => Effect.Effect<A, GameBuilderTransferError>
): Effect.Effect<A, GameBuilderTransferError> =>
  Effect.acquireUseRelease(openQueueDbEffect(), use, (db) =>
    Effect.sync(() => {
      db.close()
    })
  )

/**
 * Persistent offline-outage command delta queue backed by IndexedDB with
 * `localStorage` and in-memory fallbacks.
 */
export class OfflineDeltaQueueStore {
  private readonly memory = new Map<string, Array<OfflineDeltaQueueEntry>>()

  private readRecordEffect(worldId: string): Effect.Effect<ReadonlyArray<OfflineDeltaQueueEntry>> {
    const self = this
    return withQueueDbEffect((db) =>
      Effect.callback<StoredQueueRecord | null, GameBuilderTransferError>((resume) => {
        let settled = false
        const tx = db.transaction(OUTAGE_STORE, "readonly")
        const req = tx.objectStore(OUTAGE_STORE).get(worldId)
        const cleanup = (): void => {
          req.onsuccess = null
          req.onerror = null
        }
        req.onsuccess = () => {
          if (settled) return
          settled = true
          const val = (req.result as StoredQueueRecord | undefined) ?? null
          cleanup()
          resume(Effect.succeed(val))
        }
        req.onerror = () => {
          if (settled) return
          settled = true
          const err = req.error
          cleanup()
          resume(Effect.fail(toTransferError(err, "IndexedDB queue get error")))
        }
        return Effect.sync(() => {
          settled = true
          cleanup()
          try {
            tx.abort()
          } catch {
            // transaction already completed
          }
        })
      })
    ).pipe(
      Effect.map((rec) => (rec ? rec.entries : self.memory.get(worldId) ?? [])),
      Effect.catch((err) =>
        Effect.logDebug(
          `[gamebuilder] OfflineDeltaQueueStore.readRecord(${worldId}) fallback: ${err.message}`
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (typeof localStorage !== "undefined") {
                const raw = localStorage.getItem(`gb:outage_queue:${worldId}`)
                if (raw) {
                  try {
                    return JSON.parse(raw) as ReadonlyArray<OfflineDeltaQueueEntry>
                  } catch {
                    return []
                  }
                }
              }
              return self.memory.get(worldId) ?? []
            })
          )
        )
      )
    )
  }

  private writeRecordEffect(
    worldId: string,
    entries: ReadonlyArray<OfflineDeltaQueueEntry>
  ): Effect.Effect<void> {
    const self = this
    return Effect.sync(() => {
      self.memory.set(worldId, [...entries])
    }).pipe(
      Effect.andThen(
        withQueueDbEffect((db) =>
          Effect.callback<void, GameBuilderTransferError>((resume) => {
            let settled = false
            const tx = db.transaction(OUTAGE_STORE, "readwrite")
            const cleanup = (): void => {
              tx.oncomplete = null
              tx.onerror = null
              tx.onabort = null
            }
            tx.oncomplete = () => {
              if (settled) return
              settled = true
              cleanup()
              resume(Effect.void)
            }
            tx.onerror = () => {
              if (settled) return
              settled = true
              const err = tx.error
              cleanup()
              resume(Effect.fail(toTransferError(err, "IndexedDB queue write error")))
            }
            tx.onabort = () => {
              if (settled) return
              settled = true
              const err = tx.error
              cleanup()
              resume(Effect.fail(toTransferError(err, "IndexedDB queue transaction aborted")))
            }
            if (entries.length === 0) {
              tx.objectStore(OUTAGE_STORE).delete(worldId)
            } else {
              tx.objectStore(OUTAGE_STORE).put({ worldId, entries })
            }
            return Effect.sync(() => {
              settled = true
              cleanup()
              try {
                tx.abort()
              } catch {
                // transaction already completed
              }
            })
          })
        ).pipe(
          Effect.catch((err) =>
            Effect.logDebug(
              `[gamebuilder] OfflineDeltaQueueStore.writeRecord(${worldId}) fallback: ${err.message}`
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (typeof localStorage !== "undefined") {
                    if (entries.length === 0) {
                      localStorage.removeItem(`gb:outage_queue:${worldId}`)
                    } else {
                      localStorage.setItem(`gb:outage_queue:${worldId}`, JSON.stringify(entries))
                    }
                  }
                })
              )
            )
          )
        )
      )
    )
  }

  private readRecord(worldId: string): Promise<ReadonlyArray<OfflineDeltaQueueEntry>> {
    return Effect.runPromise(this.readRecordEffect(worldId))
  }

  private writeRecord(
    worldId: string,
    entries: ReadonlyArray<OfflineDeltaQueueEntry>
  ): Promise<void> {
    return Effect.runPromise(this.writeRecordEffect(worldId, entries))
  }

  async enqueue(
    worldId: string,
    baseRev: number,
    command: WorldCommand,
    queuedAtMs = Date.now()
  ): Promise<OfflineDeltaQueueEntry> {
    const existing = await this.readRecord(worldId)
    const nextSeq = existing.length > 0 ? existing[existing.length - 1]!.seq + 1 : 1
    const entry: OfflineDeltaQueueEntry = {
      seq: nextSeq,
      worldId,
      baseRev: existing[0]?.baseRev ?? baseRev,
      queuedAtMs,
      command
    }
    await this.writeRecord(worldId, [...existing, entry])
    return entry
  }

  async list(worldId: string): Promise<ReadonlyArray<OfflineDeltaQueueEntry>> {
    return this.readRecord(worldId)
  }

  async clear(worldId: string): Promise<void> {
    await this.writeRecord(worldId, [])
  }

  async count(worldId: string): Promise<number> {
    return (await this.readRecord(worldId)).length
  }
}

export const reconcileWorldWithServer = async (options: {
  readonly origin?: string | undefined
  readonly worldId: string
  readonly baseRev: number
  readonly actorId: string
  readonly actorName: string
  readonly commands: ReadonlyArray<WorldCommand | OfflineDeltaQueueEntry>
  readonly strategy?: ReconcileStrategy | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<ReconcileApiResponse> => {
  const fetchFn = options.fetchImpl ?? fetch
  const origin = normalizeOrigin(options.origin)
  const res = await fetchFn(
    `${origin}/api/worlds/${encodeURIComponent(options.worldId)}/reconcile`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseRev: options.baseRev,
        actorId: options.actorId,
        actorName: options.actorName,
        commands: options.commands,
        strategy: options.strategy ?? "merge"
      })
    }
  )
  const body = (await res.json()) as ReconcileApiResponse & { error?: string }
  if (!res.ok) {
    throw new Error(body.error ?? `Reconciliation failed (HTTP ${res.status})`)
  }
  return body
}

/**
 * Coordinates offline-outage command queueing, automatic reconnect reconciliation,
 * and merge-vs-fork conflict resolution for `GameBuilderClientSession`.
 */
export class OutageSyncController {
  readonly queue = new OfflineDeltaQueueStore()
  private pendingConflict: PendingReconciliationConflict | null = null

  getPendingConflict(): PendingReconciliationConflict | null {
    return this.pendingConflict
  }

  async recordOfflineCommand(
    worldId: string,
    baseRev: number,
    command: WorldCommand
  ): Promise<OfflineDeltaQueueEntry> {
    return this.queue.enqueue(worldId, baseRev, command)
  }

  async reconcileOnReconnect(options: {
    readonly origin?: string | undefined
    readonly worldId: string
    readonly actorId: string
    readonly actorName: string
    readonly strategy?: ReconcileStrategy | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): Promise<
    | { readonly status: "idle" }
    | {
        readonly status: "merged"
        readonly snapshot: WorldSnapshot
        readonly appliedCommandIds: ReadonlyArray<string>
      }
    | {
        readonly status: "conflicts"
        readonly conflict: PendingReconciliationConflict
        readonly forkedWorldId?: string | undefined
        readonly forkedInviteCode?: string | undefined
      }
  > {
    const entries = await this.queue.list(options.worldId)
    if (entries.length === 0) return { status: "idle" }

    const baseRev = entries[0]!.baseRev
    const response = await reconcileWorldWithServer({
      origin: options.origin,
      worldId: options.worldId,
      baseRev,
      actorId: options.actorId,
      actorName: options.actorName,
      commands: entries,
      strategy: options.strategy ?? "merge",
      fetchImpl: options.fetchImpl
    })

    if (response.status === "merged") {
      await this.queue.clear(options.worldId)
      this.pendingConflict = null
      return {
        status: "merged",
        snapshot: response.snapshot,
        appliedCommandIds: response.appliedCommandIds
      }
    }

    const conflict: PendingReconciliationConflict = {
      worldId: options.worldId,
      baseRev: response.baseRev,
      serverRev: response.serverRev,
      serverSnapshot: response.serverSnapshot,
      conflicts: response.conflicts,
      forkedCopySnapshot: response.forkedCopySnapshot,
      commands: entries
    }
    this.pendingConflict = conflict
    return {
      status: "conflicts",
      conflict,
      ...(response.forkedWorldId ? { forkedWorldId: response.forkedWorldId } : {}),
      ...(response.forkedInviteCode ? { forkedInviteCode: response.forkedInviteCode } : {})
    }
  }

  async resolveConflict(
    choice: "use_server" | "fork_copy",
    options: {
      readonly origin?: string | undefined
      readonly actorId: string
      readonly actorName: string
      readonly fetchImpl?: typeof fetch | undefined
    }
  ): Promise<
    | { readonly action: "none" }
    | { readonly action: "use_server"; readonly snapshot: WorldSnapshot }
    | {
        readonly action: "fork_copy"
        readonly snapshot: WorldSnapshot
        readonly worldId: string
        readonly inviteCode?: string | undefined
      }
  > {
    const conflict = this.pendingConflict
    if (!conflict) return { action: "none" }

    if (choice === "use_server") {
      await this.queue.clear(conflict.worldId)
      this.pendingConflict = null
      return { action: "use_server", snapshot: conflict.serverSnapshot }
    }

    const response = await reconcileWorldWithServer({
      origin: options.origin,
      worldId: conflict.worldId,
      baseRev: conflict.baseRev,
      actorId: options.actorId,
      actorName: options.actorName,
      commands: conflict.commands,
      strategy: "fork_on_conflict",
      fetchImpl: options.fetchImpl
    })

    await this.queue.clear(conflict.worldId)
    this.pendingConflict = null

    if (response.status === "merged") {
      return {
        action: "fork_copy",
        snapshot: response.snapshot,
        worldId: response.snapshot.manifest.worldId
      }
    }

    const forked = response.forkedCopySnapshot ?? conflict.forkedCopySnapshot ?? conflict.serverSnapshot
    return {
      action: "fork_copy",
      snapshot: forked,
      worldId: response.forkedWorldId ?? forked.manifest.worldId,
      ...(response.forkedInviteCode ? { inviteCode: response.forkedInviteCode } : {})
    }
  }

  async syncSessionOnReconnect(hooks: {
    readonly origin: string
    readonly worldId: string
    readonly actorId: string
    readonly actorName: string
    readonly onSnapshot: (snapshot: WorldSnapshot) => Promise<void>
    readonly notify: (text: string, tone?: "info" | "warn" | "error") => void
  }): Promise<void> {
    const res = await this.reconcileOnReconnect(hooks).catch(() => ({ status: "idle" as const }))
    if (res.status === "merged") {
      await hooks.onSnapshot(res.snapshot)
      hooks.notify(`Synced ${res.appliedCommandIds.length} offline edits`)
    } else if (res.status === "conflicts") {
      hooks.notify(`${res.conflict.conflicts.length} offline edit conflicts detected. Keep server or fork copy.`, "warn")
    }
  }

  async resolveSessionConflict(
    choice: "use_server" | "fork_copy",
    hooks: {
      readonly origin: string
      readonly actorId: string
      readonly actorName: string
      readonly onSnapshot: (snapshot: WorldSnapshot) => Promise<void>
      readonly notify: (text: string, tone?: "info" | "warn" | "error") => void
    }
  ): Promise<void> {
    const res = await this.resolveConflict(choice, hooks)
    if (res.action === "none") return
    await hooks.onSnapshot(res.snapshot)
    hooks.notify(
      res.action === "fork_copy"
        ? `Saved offline work as ${res.snapshot.manifest.name}`
        : "Synced with server world"
    )
  }
}

export class OutageSyncControllerService extends Context.Service<
  OutageSyncControllerService,
  OutageSyncController
>()("@openagentsinc/gamebuilder/OutageSyncControllerService") {}

export const makeOutageSyncControllerLayer = (
  controller?: OutageSyncController
): Layer.Layer<OutageSyncControllerService> =>
  Layer.succeed(OutageSyncControllerService, controller ?? new OutageSyncController())
