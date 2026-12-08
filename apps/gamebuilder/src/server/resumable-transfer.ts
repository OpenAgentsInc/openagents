/**
 * Resumable content-addressed chunked uploads, HTTP Range downloads with SHA-256
 * ETags, and offline-outage reconciliation route handlers for OpenAgents GameBuilder.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import {
  OfflineDeltaQueueEntrySchema,
  WorldCommandSchema,
  encodeE3dWorldZip,
  fromWorldSnapshot,
  importWorldZip,
  reconcileOfflineQueue,
  type OfflineDeltaQueueEntry,
  type WorldCommand,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import type { WorldBlobStore } from "./gcs.ts"
import type { WorldManager } from "./world-manager.ts"

const DEFAULT_CHUNK_SIZE = 256 * 1024
const MIN_CHUNK_SIZE = 64
const MAX_CHUNK_SIZE = 16 * 1024 * 1024
const MAX_TOTAL_UPLOAD_BYTES = 256 * 1024 * 1024

interface ReceivedChunkMeta {
  readonly size: number
  readonly sha256: string
}

export interface ResumableUploadSession {
  readonly uploadId: string
  readonly worldId?: string | undefined
  readonly fileName: string
  readonly totalBytes: number
  readonly chunkSize: number
  readonly totalChunks: number
  readonly expectedSha256: string
  readonly ownerActorId?: string | undefined
  readonly ownerName?: string | undefined
  readonly ownerPubKey?: string | undefined
  status: "uploading" | "completed" | "failed"
  readonly createdAtMs: number
  updatedAtMs: number
  readonly receivedChunks: Record<number, ReceivedChunkMeta>
  completedWorldId?: string | undefined
}

const sha256Hex = (data: Uint8Array | Buffer): string =>
  crypto.createHash("sha256").update(data).digest("hex")

const normalizeSha256 = (raw: string): string =>
  raw.trim().replace(/^sha256:/i, "").toLowerCase()

const isValidSha256 = (hex: string): boolean => /^[0-9a-f]{64}$/.test(hex)

const readRawBody = async (req: http.IncomingMessage, maxBytes: number): Promise<Buffer> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new Error(`Payload exceeds limit (${maxBytes} bytes)`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

const sendTransferJson = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Chunk-Sha256, Range, If-Range",
    "Access-Control-Allow-Methods": "GET, POST, PUT, HEAD, OPTIONS",
    "Access-Control-Expose-Headers": "ETag, Content-Range, Accept-Ranges, Content-Length, X-Content-Sha256"
  })
  res.end(JSON.stringify(body))
}

const parseByteRange = (
  rangeHeader: string,
  totalBytes: number
): { readonly start: number; readonly end: number } | "invalid" => {
  const trimmed = rangeHeader.trim()
  if (!trimmed.startsWith("bytes=")) return "invalid"
  const spec = trimmed.slice("bytes=".length).trim()
  if (!spec || spec.includes(",")) return "invalid"
  const dash = spec.indexOf("-")
  if (dash < 0) return "invalid"

  const startStr = spec.slice(0, dash).trim()
  const endStr = spec.slice(dash + 1).trim()

  if (startStr === "" && endStr === "") return "invalid"

  if (startStr === "") {
    const suffixLen = Number(endStr)
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return "invalid"
    const start = Math.max(0, totalBytes - suffixLen)
    return { start, end: totalBytes - 1 }
  }

  const start = Number(startStr)
  if (!Number.isInteger(start) || start < 0 || start >= totalBytes) return "invalid"

  if (endStr === "") {
    return { start, end: totalBytes - 1 }
  }

  const endRaw = Number(endStr)
  if (!Number.isInteger(endRaw) || endRaw < start) return "invalid"
  return { start, end: Math.min(endRaw, totalBytes - 1) }
}

const stripEtagQuotes = (raw: string): string =>
  raw.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "")

export class ResumableTransferStore {
  readonly baseDir: string
  private readonly cache = new Map<string, ResumableUploadSession>()

  constructor(blobs: WorldBlobStore) {
    this.baseDir =
      blobs.kind === "disk"
        ? path.join(blobs.bucketOrDir, "transfers")
        : path.join(os.tmpdir(), "openagents-gamebuilder-transfers")
  }

  private sessionDir(uploadId: string): string {
    const safeId = uploadId.replace(/[^a-zA-Z0-9_-]/g, "")
    return path.join(this.baseDir, safeId)
  }

  private sessionFile(uploadId: string): string {
    return path.join(this.sessionDir(uploadId), "session.json")
  }

  private chunkFile(uploadId: string, index: number): string {
    return path.join(this.sessionDir(uploadId), `chunk-${index}.bin`)
  }

  private persistSession(session: ResumableUploadSession): void {
    const dir = this.sessionDir(session.uploadId)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${this.sessionFile(session.uploadId)}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(session), "utf8")
    fs.renameSync(tmp, this.sessionFile(session.uploadId))
    this.cache.set(session.uploadId, session)
  }

  getSession(uploadId: string): ResumableUploadSession | null {
    const cached = this.cache.get(uploadId)
    if (cached) return cached
    const file = this.sessionFile(uploadId)
    if (!fs.existsSync(file)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ResumableUploadSession
      this.cache.set(uploadId, parsed)
      return parsed
    } catch {
      return null
    }
  }

  getChunkLists(session: ResumableUploadSession): {
    readonly receivedChunks: ReadonlyArray<number>
    readonly missingChunks: ReadonlyArray<number>
  } {
    const receivedChunks: Array<number> = []
    const missingChunks: Array<number> = []
    for (let i = 0; i < session.totalChunks; i++) {
      if (session.receivedChunks[i] && fs.existsSync(this.chunkFile(session.uploadId, i))) {
        receivedChunks.push(i)
      } else {
        missingChunks.push(i)
      }
    }
    return { receivedChunks, missingChunks }
  }

  createSession(input: {
    readonly worldId?: string | undefined
    readonly fileName: string
    readonly totalBytes: number
    readonly chunkSize?: number | undefined
    readonly expectedSha256: string
    readonly ownerActorId?: string | undefined
    readonly ownerName?: string | undefined
    readonly ownerPubKey?: string | undefined
  }): { readonly ok: true; readonly session: ResumableUploadSession } | { readonly ok: false; readonly error: string } {
    if (!Number.isInteger(input.totalBytes) || input.totalBytes <= 0 || input.totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
      return { ok: false, error: `totalBytes must be an integer between 1 and ${MAX_TOTAL_UPLOAD_BYTES}` }
    }
    const chunkSize = input.chunkSize ?? DEFAULT_CHUNK_SIZE
    if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
      return { ok: false, error: `chunkSize must be an integer between ${MIN_CHUNK_SIZE} and ${MAX_CHUNK_SIZE}` }
    }
    const expectedSha256 = normalizeSha256(input.expectedSha256)
    if (!isValidSha256(expectedSha256)) {
      return { ok: false, error: "expectedSha256 must be a valid 64-character hex SHA-256 digest" }
    }
    const totalChunks = Math.ceil(input.totalBytes / chunkSize)
    const now = Date.now()
    const session: ResumableUploadSession = {
      uploadId: `upl_${crypto.randomBytes(8).toString("hex")}`,
      ...(input.worldId ? { worldId: input.worldId } : {}),
      fileName: input.fileName.trim() || "world.e3dworld.zip",
      totalBytes: input.totalBytes,
      chunkSize,
      totalChunks,
      expectedSha256,
      ...(input.ownerActorId ? { ownerActorId: input.ownerActorId } : {}),
      ...(input.ownerName ? { ownerName: input.ownerName } : {}),
      ...(input.ownerPubKey ? { ownerPubKey: input.ownerPubKey } : {}),
      status: "uploading",
      createdAtMs: now,
      updatedAtMs: now,
      receivedChunks: {}
    }
    this.persistSession(session)
    return { ok: true, session }
  }

  writeChunk(
    uploadId: string,
    index: number,
    bytes: Buffer,
    headerSha256?: string | undefined
  ):
    | {
        readonly ok: true
        readonly index: number
        readonly sha256: string
        readonly receivedChunks: ReadonlyArray<number>
        readonly missingChunks: ReadonlyArray<number>
      }
    | { readonly ok: false; readonly status: number; readonly error: string } {
    const session = this.getSession(uploadId)
    if (!session) {
      return { ok: false, status: 404, error: "Upload session not found" }
    }
    if (session.status === "completed") {
      return { ok: false, status: 409, error: "Upload session already completed" }
    }
    if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
      return { ok: false, status: 400, error: `Invalid chunk index ${index} (expected 0..${session.totalChunks - 1})` }
    }
    const expectedLen =
      index === session.totalChunks - 1
        ? session.totalBytes - index * session.chunkSize
        : session.chunkSize
    if (bytes.byteLength !== expectedLen) {
      return {
        ok: false,
        status: 400,
        error: `Chunk ${index} length mismatch: expected ${expectedLen} bytes, got ${bytes.byteLength}`
      }
    }

    const actualSha = sha256Hex(bytes)
    if (headerSha256) {
      const normalized = normalizeSha256(headerSha256)
      if (!isValidSha256(normalized) || normalized !== actualSha) {
        return {
          ok: false,
          status: 400,
          error: `Chunk ${index} SHA-256 mismatch: expected ${normalized}, got ${actualSha}`
        }
      }
    }

    const dir = this.sessionDir(uploadId)
    fs.mkdirSync(dir, { recursive: true })
    const chunkPath = this.chunkFile(uploadId, index)
    const tmpPath = `${chunkPath}.tmp`
    fs.writeFileSync(tmpPath, bytes)
    fs.renameSync(tmpPath, chunkPath)

    session.receivedChunks[index] = { size: bytes.byteLength, sha256: actualSha }
    session.updatedAtMs = Date.now()
    this.persistSession(session)

    const { receivedChunks, missingChunks } = this.getChunkLists(session)
    return { ok: true, index, sha256: actualSha, receivedChunks, missingChunks }
  }

  async completeUpload(
    uploadId: string,
    manager: WorldManager
  ): Promise<
    | {
        readonly ok: true
        readonly worldId: string
        readonly snapshot: WorldSnapshot
        readonly sha256: string
      }
    | {
        readonly ok: false
        readonly status: number
        readonly error: string
        readonly code?: string | undefined
        readonly missingChunks?: ReadonlyArray<number> | undefined
      }
  > {
    const session = this.getSession(uploadId)
    if (!session) {
      return { ok: false, status: 404, error: "Upload session not found" }
    }
    if (session.status === "completed" && session.completedWorldId) {
      const existing = await manager.getWorldSnapshot(session.completedWorldId)
      if (existing) {
        return { ok: true, worldId: session.completedWorldId, snapshot: existing, sha256: session.expectedSha256 }
      }
    }

    const { missingChunks } = this.getChunkLists(session)
    if (missingChunks.length > 0) {
      return {
        ok: false,
        status: 400,
        code: "INCOMPLETE_UPLOAD",
        error: `Upload incomplete: ${missingChunks.length} chunk(s) missing`,
        missingChunks
      }
    }

    const buffers: Array<Buffer> = []
    let assembledBytes = 0
    for (let i = 0; i < session.totalChunks; i++) {
      const buf = fs.readFileSync(this.chunkFile(uploadId, i))
      buffers.push(buf)
      assembledBytes += buf.byteLength
    }
    if (assembledBytes !== session.totalBytes) {
      return {
        ok: false,
        status: 400,
        code: "SIZE_MISMATCH",
        error: `Assembled upload size ${assembledBytes} does not match expected ${session.totalBytes}`
      }
    }

    const fullBuffer = Buffer.concat(buffers, assembledBytes)
    const actualSha = sha256Hex(fullBuffer)
    if (actualSha !== session.expectedSha256) {
      session.status = "failed"
      session.updatedAtMs = Date.now()
      this.persistSession(session)
      return {
        ok: false,
        status: 422,
        code: "SHA256_MISMATCH",
        error: `SHA-256 verification failed: expected ${session.expectedSha256}, got ${actualSha}`
      }
    }

    let decodedSnapshot: WorldSnapshot
    try {
      decodedSnapshot = importWorldZip(new Uint8Array(fullBuffer)).snapshot
    } catch (err) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_ARCHIVE",
        error: err instanceof Error ? err.message : "Invalid .e3dworld.zip archive"
      }
    }

    const targetSnapshot: WorldSnapshot = session.worldId
      ? {
          ...decodedSnapshot,
          manifest: {
            ...decodedSnapshot.manifest,
            worldId: session.worldId,
            updatedAtMs: Date.now()
          }
        }
      : decodedSnapshot

    const published = await manager.publishOrCreateWorld({
      snapshot: targetSnapshot,
      ownerActorId: session.ownerActorId ?? targetSnapshot.manifest.ownerActorId,
      ownerName: session.ownerName ?? targetSnapshot.manifest.ownerName,
      ownerPubKey: session.ownerPubKey
    })

    session.status = "completed"
    session.completedWorldId = published.manifest.worldId
    session.updatedAtMs = Date.now()
    this.persistSession(session)

    for (let i = 0; i < session.totalChunks; i++) {
      const chunkPath = this.chunkFile(uploadId, i)
      if (fs.existsSync(chunkPath)) {
        try {
          fs.unlinkSync(chunkPath)
        } catch {
          // ignore cleanup failures
        }
      }
    }

    return {
      ok: true,
      worldId: published.manifest.worldId,
      snapshot: published,
      sha256: actualSha
    }
  }
}

export const handleResumableUploadRoute = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  method: string,
  pathname: string,
  transfers: ResumableTransferStore,
  manager: WorldManager,
  readJsonBody: (req: http.IncomingMessage, maxBytes?: number) => Promise<Record<string, unknown>>
): Promise<boolean> => {
  if (method === "POST" && pathname === "/api/transfers/uploads") {
    const body = await readJsonBody(req)
    const created = transfers.createSession({
      worldId: typeof body.worldId === "string" && body.worldId.trim() ? body.worldId.trim() : undefined,
      fileName: typeof body.fileName === "string" ? body.fileName : "world.e3dworld.zip",
      totalBytes: Number(body.totalBytes),
      chunkSize: body.chunkSize !== undefined ? Number(body.chunkSize) : undefined,
      expectedSha256: String(body.expectedSha256 ?? ""),
      ownerActorId: typeof body.ownerActorId === "string" ? body.ownerActorId : undefined,
      ownerName: typeof body.ownerName === "string" ? body.ownerName : undefined,
      ownerPubKey: typeof body.ownerPubKey === "string" ? body.ownerPubKey : undefined
    })
    if (!created.ok) {
      sendTransferJson(res, 400, { ok: false, error: created.error })
      return true
    }
    const { session } = created
    const { receivedChunks, missingChunks } = transfers.getChunkLists(session)
    sendTransferJson(res, 200, {
      uploadId: session.uploadId,
      worldId: session.worldId,
      fileName: session.fileName,
      totalBytes: session.totalBytes,
      chunkSize: session.chunkSize,
      totalChunks: session.totalChunks,
      expectedSha256: session.expectedSha256,
      receivedChunks,
      missingChunks,
      status: session.status
    })
    return true
  }

  const chunkMatch = /^\/api\/transfers\/uploads\/([^/]+)\/chunks\/(\d+)$/.exec(pathname)
  if (method === "PUT" && chunkMatch) {
    const uploadId = decodeURIComponent(chunkMatch[1]!)
    const index = Number(chunkMatch[2]!)
    const session = transfers.getSession(uploadId)
    if (!session) {
      sendTransferJson(res, 404, { ok: false, error: "Upload session not found" })
      return true
    }
    const raw = await readRawBody(req, session.chunkSize + 64)
    const headerSha =
      typeof req.headers["x-chunk-sha256"] === "string" ? req.headers["x-chunk-sha256"] : undefined
    const written = transfers.writeChunk(uploadId, index, raw, headerSha)
    if (!written.ok) {
      sendTransferJson(res, written.status, { ok: false, error: written.error })
      return true
    }
    sendTransferJson(res, 200, written)
    return true
  }

  const completeMatch = /^\/api\/transfers\/uploads\/([^/]+)\/complete$/.exec(pathname)
  if (method === "POST" && completeMatch) {
    const uploadId = decodeURIComponent(completeMatch[1]!)
    const result = await transfers.completeUpload(uploadId, manager)
    if (!result.ok) {
      sendTransferJson(res, result.status, {
        ok: false,
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
        ...(result.missingChunks ? { missingChunks: result.missingChunks } : {})
      })
      return true
    }
    sendTransferJson(res, 200, result)
    return true
  }

  const statusMatch = /^\/api\/transfers\/uploads\/([^/]+)$/.exec(pathname)
  if (method === "GET" && statusMatch) {
    const uploadId = decodeURIComponent(statusMatch[1]!)
    const session = transfers.getSession(uploadId)
    if (!session) {
      sendTransferJson(res, 404, { ok: false, error: "Upload session not found" })
      return true
    }
    const { receivedChunks, missingChunks } = transfers.getChunkLists(session)
    sendTransferJson(res, 200, {
      uploadId: session.uploadId,
      worldId: session.completedWorldId ?? session.worldId,
      fileName: session.fileName,
      totalBytes: session.totalBytes,
      chunkSize: session.chunkSize,
      totalChunks: session.totalChunks,
      expectedSha256: session.expectedSha256,
      receivedChunks,
      missingChunks,
      status: session.status
    })
    return true
  }

  return false
}

export const handleWorldDownloadWithRange = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  method: string,
  worldId: string,
  manager: WorldManager
): Promise<void> => {
  const snap = await manager.getWorldSnapshot(worldId)
  if (!snap) {
    sendTransferJson(res, 404, { error: "World not found" })
    return
  }

  const zipBytes = encodeE3dWorldZip(snap)
  const totalBytes = zipBytes.byteLength
  const sha256 = sha256Hex(zipBytes)
  const etag = `"sha256:${sha256}"`
  const safeName = snap.manifest.name.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || worldId

  const commonHeaders: Record<string, string | number> = {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${safeName}.e3dworld.zip"`,
    "Accept-Ranges": "bytes",
    ETag: etag,
    "X-Content-Sha256": sha256,
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "ETag, Content-Range, Accept-Ranges, Content-Length, X-Content-Sha256"
  }

  const ifNoneMatch = typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : undefined
  if (ifNoneMatch && stripEtagQuotes(ifNoneMatch) === `sha256:${sha256}`) {
    res.writeHead(304, commonHeaders)
    res.end()
    return
  }

  const rawRange = typeof req.headers.range === "string" ? req.headers.range : undefined
  const ifRange = typeof req.headers["if-range"] === "string" ? req.headers["if-range"] : undefined
  const rangeAllowed = !ifRange || stripEtagQuotes(ifRange) === `sha256:${sha256}`

  if (rawRange && rangeAllowed) {
    const parsed = parseByteRange(rawRange, totalBytes)
    if (parsed === "invalid") {
      res.writeHead(416, {
        ...commonHeaders,
        "Content-Range": `bytes */${totalBytes}`
      })
      res.end()
      return
    }
    const slice = zipBytes.subarray(parsed.start, parsed.end + 1)
    res.writeHead(206, {
      ...commonHeaders,
      "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalBytes}`,
      "Content-Length": slice.byteLength
    })
    res.end(method === "HEAD" ? undefined : Buffer.from(slice))
    return
  }

  res.writeHead(200, {
    ...commonHeaders,
    "Content-Length": totalBytes
  })
  res.end(method === "HEAD" ? undefined : Buffer.from(zipBytes))
}

export const handleWorldReconcileRoute = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  worldId: string,
  manager: WorldManager,
  readJsonBody: (req: http.IncomingMessage, maxBytes?: number) => Promise<Record<string, unknown>>
): Promise<void> => {
  const body = await readJsonBody(req)
  const baseRev = typeof body.baseRev === "number" && Number.isFinite(body.baseRev) ? body.baseRev : 0
  const actorId = typeof body.actorId === "string" && body.actorId.trim() ? body.actorId.trim() : "guest"
  const actorName = typeof body.actorName === "string" && body.actorName.trim() ? body.actorName.trim() : "Explorer"
  const strategy = body.strategy === "fork_on_conflict" ? "fork_on_conflict" : "merge"
  const rawCommands = Array.isArray(body.commands) ? body.commands : []

  const decodedCommands: Array<WorldCommand | OfflineDeltaQueueEntry> = []
  for (const item of rawCommands) {
    try {
      if (item && typeof item === "object" && "command" in item && "seq" in item) {
        decodedCommands.push(Schema.decodeUnknownSync(OfflineDeltaQueueEntrySchema)(item))
      } else {
        decodedCommands.push(Schema.decodeUnknownSync(WorldCommandSchema)(item))
      }
    } catch (err) {
      sendTransferJson(res, 400, {
        ok: false,
        error: `Invalid command in reconcile payload: ${err instanceof Error ? err.message : String(err)}`
      })
      return
    }
  }

  const serverSnapshot = await manager.getWorldSnapshot(worldId)
  if (!serverSnapshot) {
    sendTransferJson(res, 404, { ok: false, error: "World not found" })
    return
  }

  const result = reconcileOfflineQueue({
    baseRev,
    serverState: serverSnapshot,
    offlineCommands: decodedCommands,
    contentPack: manager.contentPack,
    nowMs: manager.now(),
    actorId,
    actorName
  })

  if (result.status === "merged") {
    if (result.appliedCommandIds.length > 0) {
      const mergedSim = fromWorldSnapshot(result.mergedState)
      const appliedSnap = await manager.applyReconciledState(
        worldId,
        mergedSim,
        `${actorName} synced ${result.appliedCommandIds.length} offline edit${result.appliedCommandIds.length === 1 ? "" : "s"}`
      )
      sendTransferJson(res, 200, {
        status: "merged",
        worldId,
        baseRev: result.baseRev,
        serverRev: result.serverRev,
        snapshot: appliedSnap ?? result.mergedState,
        mergedState: appliedSnap ?? result.mergedState,
        appliedCommandIds: result.appliedCommandIds,
        conflicts: []
      })
      return
    }

    sendTransferJson(res, 200, {
      status: "merged",
      worldId,
      baseRev: result.baseRev,
      serverRev: result.serverRev,
      snapshot: serverSnapshot,
      mergedState: serverSnapshot,
      appliedCommandIds: [],
      conflicts: []
    })
    return
  }

  let forkedCopySnapshot = result.forkedCopySnapshot
  let forkedWorldId: string | undefined
  let forkedInviteCode: string | undefined

  if ((strategy === "fork_on_conflict" || body.createFork === true) && forkedCopySnapshot) {
    const published = await manager.publishOrCreateWorld({
      snapshot: forkedCopySnapshot,
      ownerActorId: actorId,
      ownerName: actorName
    })
    forkedCopySnapshot = published
    forkedWorldId = published.manifest.worldId
    forkedInviteCode = published.manifest.inviteCode
  }

  sendTransferJson(res, 200, {
    status: "conflicts",
    worldId,
    baseRev: result.baseRev,
    serverRev: result.serverRev,
    serverSnapshot,
    mergedState: result.mergedState,
    appliedCommandIds: result.appliedCommandIds,
    conflicts: result.conflicts,
    forkedCopySnapshot,
    ...(forkedWorldId ? { forkedWorldId } : {}),
    ...(forkedInviteCode ? { forkedInviteCode } : {})
  })
}
