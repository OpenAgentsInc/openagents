/**
 * Authenticated Wanix-Inspired `HTTPFS` Multipart Tree Streaming (`GET /api/fenix/fs/dir/...`)
 * and Atomic `application/x-tar` `PATCH` Delta Sync (`PATCH /api/fenix/fs/tar`) with PAX `delete`
 * tombstones (`FTE-v1.1`, #15098, `WNX-A5`, `WNX-A6`).
 *
 * Security invariants (fail-closed):
 * - Requires valid `pss1.*` HMAC paired session token (or explicit local owner token).
 * - Strict `Origin` allowlist (never `CheckOrigin: true`); cross-origin browser requests -> `403`.
 * - Every tar/dir path validated via `#authority`-matching `fenixNsPathSafe()` + `FenixNamespace`
 *   (`ro:` mounts reject writes with `403`; `..`, absolute `/`, `\`, NUL, symlinks/hardlinks -> `403`).
 * - Atomic `cowfs` application: every `PATCH` runs in a forked in-memory branch and discards on any error.
 */
import crypto from "node:crypto"
import type http from "node:http"
import {
  CSHM_DTYPE_U8,
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_MAX_SLOT_BYTES,
  decodeCoalesceShmFrame,
  encodeCoalesceShmFrame,
  isValidCoalesceShmSlotId,
  type DecodedCoalesceShmFrame
} from "@openagentsinc/coalesce/CoalesceBinaryPort.ts"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Stream from "effect/Stream"
import { FenixCowfsWorkspace } from "../fenix/fenixCowfs.ts"
import { FenixNamespace, fenixNsPathSafe } from "../fenix/fenixPolicy.ts"
import { getMobileCorsHeaders, verifyServerBearerToken } from "./pairingAuth.ts"

export const FENIX_HTTPFS_BOUNDARY = "fenix-httpfs-v1"
export const FENIX_HTTPFS_CSHM_MIME = "application/x-coalesce-cshm"
export const FENIX_HTTPFS_MAX_TAR_BYTES = 32 * 1024 * 1024

export function encodeHttpfsCshmFrame(payload: Uint8Array, generation = 1n): Uint8Array {
  return encodeCoalesceShmFrame({
    dtype: CSHM_DTYPE_U8,
    flags: CSHM_FLAG_PAYLOAD_CRC,
    generation: generation >= 1n ? generation : 1n,
    payload
  })
}

export function decodeHttpfsCshmFrame(frame: Uint8Array): DecodedCoalesceShmFrame | null {
  return decodeCoalesceShmFrame(frame)
}

function buildHttpfsCshmHeaders(payloadByteLength: number, generation: bigint): Record<string, string> {
  return {
    "x-coalesce-shm-version": "1",
    "x-coalesce-shm-gen": generation.toString(10),
    "x-coalesce-shm-dtype": String(CSHM_DTYPE_U8),
    "x-coalesce-shm-flags": String(CSHM_FLAG_PAYLOAD_CRC),
    "x-coalesce-shm-byte-length": String(payloadByteLength)
  }
}

class FenixTarBodyTooLargeError extends Data.TaggedError("FenixTarBodyTooLargeError")<{}> {}

const workspaceCshmGeneration = new WeakMap<FenixCowfsWorkspace, bigint>()

export function getWorkspaceCshmGeneration(workspace: FenixCowfsWorkspace): bigint {
  return workspaceCshmGeneration.get(workspace) ?? 1n
}

export function bumpWorkspaceCshmGeneration(workspace: FenixCowfsWorkspace): bigint {
  const next = getWorkspaceCshmGeneration(workspace) + 1n
  workspaceCshmGeneration.set(workspace, next)
  return next
}

function extractRawPathWithoutNormalization(rawUrl: string): string {
  const hashIdx = rawUrl.indexOf("#")
  const noHash = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl
  const qIdx = noHash.indexOf("?")
  const beforeQuery = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(beforeQuery)) {
    const schemeEnd = beforeQuery.indexOf("://") + 3
    const slashIdx = beforeQuery.indexOf("/", schemeEnd)
    return slashIdx >= 0 ? beforeQuery.slice(slashIdx) : "/"
  }
  return beforeQuery
}

export function isRawFenixHttpfsTarget(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  let stage = extractRawPathWithoutNormalization(rawUrl)
  for (let round = 0; round < 3; round++) {
    const normalizedSlashes = stage.replaceAll("\\", "/").replace(/\/+/g, "/").toLowerCase()
    if (
      normalizedSlashes === "/api/fenix/fs" ||
      normalizedSlashes.startsWith("/api/fenix/fs/") ||
      normalizedSlashes.includes("/api/fenix/fs/")
    ) {
      return true
    }
    if (!stage.includes("%")) break
    try {
      const next = decodeURIComponent(stage)
      if (next === stage) break
      stage = next
    } catch {
      return normalizedSlashes.includes("fenix/fs")
    }
  }
  return false
}

export function hasUnsafeRawUrlTraversal(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  let stage = extractRawPathWithoutNormalization(rawUrl)
  for (let round = 0; round < 4; round++) {
    if (/[\u0000-\u001f\u007f]/.test(stage) || stage.includes("\\")) return true
    if (/%2f|%5c|%00/i.test(stage)) return true
    for (const seg of stage.split("/")) {
      if (seg === "." || seg === "..") return true
    }
    if (!stage.includes("%")) break
    try {
      const next = decodeURIComponent(stage)
      if (next === stage) break
      stage = next
    } catch {
      return true
    }
  }
  return false
}

function isPrefixReadableInNamespace(namespace: FenixNamespace, cleanPrefix: string): boolean {
  if (!cleanPrefix) return true
  if (namespace.resolve(cleanPrefix, false).status === "ok") return true
  const prefixSlash = `${cleanPrefix}/`
  return namespace.listMounts().some((m) => m.dstPrefix.startsWith(prefixSlash))
}

export interface FenixTarPatchEntry {
  readonly kind: "write" | "delete" | "rename"
  readonly path: string
  readonly data?: Uint8Array | undefined
  readonly renameFrom?: string | undefined
}

export interface FenixMultipartTreeFile {
  readonly path: string
  readonly sha256: string
  readonly data: Uint8Array
}

export interface FenixMultipartTreeManifest {
  readonly fileCount: number
  readonly packSha256: string
  readonly overlaySha256: string
}

export interface FenixTarPatchResponse {
  readonly ok: true
  readonly appliedWrites: number
  readonly appliedDeletes: number
  readonly appliedRenames: number
  readonly overlaySha256: string
  readonly fileCount: number
}

// ---- Strict Origin & `pss1.*` Auth Helpers ----

const DEFAULT_ALLOWED_ORIGIN_PATTERNS: ReadonlyArray<RegExp> = [
  /^psionic:\/\/app$/i,
  /^https?:\/\/localhost(?::\d+)?$/i,
  /^https?:\/\/127\.0\.0\.1(?::\d+)?$/i,
  /^https?:\/\/\[::1\](?::\d+)?$/i,
  /^capacitor:\/\/localhost$/i,
  /^https:\/\/openagents\.com$/i
]

export function isAllowedFenixHttpfsOrigin(
  originHeader: string | undefined,
  extraAllowedOrigins?: ReadonlyArray<string>
): boolean {
  if (!originHeader || originHeader.trim().length === 0) {
    // Native iOS URLSession / Desktop Swift / CLI clients send no Origin header
    return true
  }
  const trimmed = originHeader.trim()
  if (extraAllowedOrigins?.includes(trimmed)) return true
  return DEFAULT_ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(trimmed))
}

export function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
  return m?.[1]?.trim() || undefined
}

export function verifyFenixHttpfsAuth(options: {
  readonly authHeader: string | undefined
  readonly masterSecret: string
  readonly localOwnerToken?: string | undefined
  readonly revokedDeviceIds?: ReadonlySet<string> | undefined
  readonly nowMs?: number | undefined
}): { readonly ok: true; readonly subject: string } | { readonly ok: false; readonly reason: string } {
  const token = extractBearerToken(options.authHeader)
  if (!token) return { ok: false, reason: "missing_token" }
  if (options.localOwnerToken && token.length === options.localOwnerToken.length) {
    const a = Buffer.from(token, "utf8")
    const b = Buffer.from(options.localOwnerToken, "utf8")
    if (crypto.timingSafeEqual(a, b)) {
      return { ok: true, subject: "local_owner" }
    }
  }
  const verified = verifyServerBearerToken({
    authorizationHeaderOrToken: token,
    masterSecret: options.masterSecret,
    revokedDeviceIds: options.revokedDeviceIds,
    nowMs: options.nowMs
  })
  if (!verified.ok) {
    return { ok: false, reason: verified.reason }
  }
  return {
    ok: true,
    subject: verified.callerKind === "paired_remote" ? verified.deviceId : "local_owner"
  }
}

// ---- POSIX ustar + PAX Tar Patch Encoder / Parser ----

function writeOctal(buf: Buffer, offset: number, width: number, value: number): void {
  const str = value.toString(8).padStart(width - 1, "0")
  buf.write(str.slice(-(width - 1)), offset, width - 1, "ascii")
  buf[offset + width - 1] = 0
}

function makeTarHeaderBlock(name: string, size: number, typeflag: string): Buffer {
  const hdr = Buffer.alloc(512, 0)
  const nameBytes = Buffer.from(name, "utf8")
  nameBytes.copy(hdr, 0, 0, Math.min(nameBytes.length, 100))
  writeOctal(hdr, 100, 8, 0o644)
  writeOctal(hdr, 108, 8, 0)
  writeOctal(hdr, 116, 8, 0)
  writeOctal(hdr, 124, 12, size)
  writeOctal(hdr, 136, 12, 0)
  hdr.fill(0x20, 148, 156) // checksum placeholder
  hdr.write(typeflag, 156, 1, "ascii")
  hdr.write("ustar\0", 257, 6, "ascii")
  hdr.write("00", 263, 2, "ascii")
  let sum = 0
  for (let i = 0; i < 512; i++) sum += hdr[i]!
  const chk = sum.toString(8).padStart(6, "0")
  hdr.write(chk, 148, 6, "ascii")
  hdr[154] = 0
  hdr[155] = 0x20
  return hdr
}

function pad512(data: Uint8Array): Buffer {
  const rem = data.byteLength % 512
  if (rem === 0) return Buffer.from(data)
  return Buffer.concat([Buffer.from(data), Buffer.alloc(512 - rem, 0)])
}

function encodePaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  let totalLen = Buffer.byteLength(body, "utf8") + 1
  while (true) {
    const candidate = `${totalLen}${body}`
    const byteLen = Buffer.byteLength(candidate, "utf8")
    if (byteLen === totalLen) return Buffer.from(candidate, "utf8")
    totalLen = byteLen
  }
}

export function encodeFenixTarPatch(entries: ReadonlyArray<FenixTarPatchEntry>): Uint8Array {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const paxRecords: Buffer[] = []
    if (Buffer.byteLength(entry.path, "utf8") > 99) {
      paxRecords.push(encodePaxRecord("path", entry.path))
    }
    if (entry.kind === "delete") {
      paxRecords.push(encodePaxRecord("delete", "1"))
      paxRecords.push(encodePaxRecord("FENIX.delete", "1"))
    } else if (entry.kind === "rename" && entry.renameFrom) {
      paxRecords.push(encodePaxRecord("FENIX.rename_from", entry.renameFrom))
    }
    if (paxRecords.length > 0) {
      const paxPayload = Buffer.concat(paxRecords)
      chunks.push(makeTarHeaderBlock(`PaxHeader/${entry.path.slice(0, 80)}`, paxPayload.byteLength, "x"))
      chunks.push(pad512(paxPayload))
    }
    const payload = entry.kind === "write" && entry.data ? entry.data : new Uint8Array(0)
    chunks.push(makeTarHeaderBlock(entry.path.slice(0, 100), payload.byteLength, "0"))
    if (payload.byteLength > 0) {
      chunks.push(pad512(payload))
    }
  }
  chunks.push(Buffer.alloc(1024, 0)) // EOF two zero 512B blocks
  return new Uint8Array(Buffer.concat(chunks))
}

function parsePaxPayload(buf: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {}
  const text = Buffer.from(buf).toString("utf8")
  let pos = 0
  while (pos < text.length) {
    const sp = text.indexOf(" ", pos)
    if (sp < 0) break
    const recLen = Number.parseInt(text.slice(pos, sp), 10)
    if (!Number.isFinite(recLen) || recLen <= 0) break
    const nl = text.indexOf("\n", sp)
    if (nl < 0) break
    const kv = text.slice(sp + 1, nl)
    const eq = kv.indexOf("=")
    if (eq > 0) {
      out[kv.slice(0, eq)] = kv.slice(eq + 1)
    }
    pos = nl + 1
  }
  return out
}

function readCString(buf: Uint8Array, offset: number, maxLen: number): string {
  let end = offset
  while (end < offset + maxLen && buf[end] !== 0) end++
  return Buffer.from(buf.subarray(offset, end)).toString("utf8")
}

export function parseFenixTarPatch(
  raw: Uint8Array
):
  | { readonly ok: true; readonly entries: ReadonlyArray<FenixTarPatchEntry> }
  | { readonly ok: false; readonly status: number; readonly error: string } {
  if (raw.byteLength > FENIX_HTTPFS_MAX_TAR_BYTES) {
    return { ok: false, status: 413, error: "Tar patch exceeds maximum allowed size" }
  }
  const entries: FenixTarPatchEntry[] = []
  let offset = 0
  let pendingPax: Record<string, string> = {}

  while (offset + 512 <= raw.byteLength) {
    const hdr = raw.subarray(offset, offset + 512)
    let allZero = true
    for (let i = 0; i < 512; i++) {
      if (hdr[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const sizeStr = readCString(hdr, 124, 12).trim()
    const size = sizeStr.length > 0 ? Number.parseInt(sizeStr, 8) : 0
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > raw.byteLength) {
      return { ok: false, status: 400, error: "Malformed tar entry size" }
    }
    const typeflag = String.fromCharCode(hdr[156]!)
    const dataStart = offset + 512
    const dataSlice = raw.subarray(dataStart, dataStart + size)
    const padded = Math.ceil(size / 512) * 512
    offset = dataStart + padded

    if (typeflag === "x" || typeflag === "g") {
      pendingPax = { ...pendingPax, ...parsePaxPayload(dataSlice) }
      continue
    }

    // Fail closed on symlinks ('2'), hardlinks ('1'), device/fifo nodes
    if (typeflag === "1" || typeflag === "2" || typeflag === "3" || typeflag === "4" || typeflag === "6") {
      return { ok: false, status: 403, error: `Forbidden tar entry typeflag '${typeflag}' (links/devices banned)` }
    }

    const prefix = readCString(hdr, 345, 155)
    const baseName = readCString(hdr, 0, 100)
    const rawName = pendingPax["path"] ?? (prefix ? `${prefix}/${baseName}` : baseName)
    const isDelete =
      pendingPax["delete"] === "1" ||
      pendingPax["FENIX.delete"] === "1" ||
      pendingPax["SCHILY.xattr.user.fenix.delete"] === "1"
    const renameFrom = pendingPax["FENIX.rename_from"]
    pendingPax = {}

    if (typeflag === "5") {
      continue // directory entry
    }

    // Handle `.wh.<file>` whiteout convention as delete tombstone
    let targetPath = rawName
    let whiteoutDelete = isDelete
    const slashIdx = targetPath.lastIndexOf("/")
    const leaf = slashIdx >= 0 ? targetPath.slice(slashIdx + 1) : targetPath
    if (leaf.startsWith(".wh.") && leaf.length > 4) {
      const dir = slashIdx >= 0 ? targetPath.slice(0, slashIdx + 1) : ""
      targetPath = `${dir}${leaf.slice(4)}`
      whiteoutDelete = true
    }

    // Strict #authority path confinement & control-byte check (blocks CRLF header injection)
    if (
      /[\u0000-\u001f\u007f]/.test(rawName) ||
      fenixNsPathSafe(targetPath) !== "ok"
    ) {
      return { ok: false, status: 403, error: `Unsafe tar path rejected` }
    }
    if (renameFrom !== undefined && fenixNsPathSafe(renameFrom) !== "ok") {
      return { ok: false, status: 403, error: `Unsafe tar rename_from path rejected` }
    }

    if (whiteoutDelete) {
      entries.push({ kind: "delete", path: targetPath })
    } else if (renameFrom) {
      entries.push({
        kind: "rename",
        path: targetPath,
        renameFrom,
        data: size > 0 ? new Uint8Array(dataSlice) : undefined
      })
    } else {
      entries.push({ kind: "write", path: targetPath, data: new Uint8Array(dataSlice) })
    }
  }

  return { ok: true, entries }
}

// ---- Wanix HTTPFS Multipart Tree Codec (`GET /api/fenix/fs/dir/...`) ----

export function encodeHttpfsMultipartTree(
  workspace: FenixCowfsWorkspace,
  prefix = "",
  branchId?: string,
  boundary = FENIX_HTTPFS_BOUNDARY,
  namespace?: FenixNamespace
): Uint8Array {
  if (!/^[A-Za-z0-9._-]+$/.test(boundary)) {
    throw new Error("Invalid HTTPFS multipart boundary")
  }
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "")
  const allPaths = workspace.listPaths(branchId).filter((p) => {
    if (fenixNsPathSafe(p) !== "ok" || /[\u0000-\u001f\u007f]/.test(p)) return false
    if (namespace && namespace.resolve(p, false).status !== "ok") return false
    if (!cleanPrefix) return true
    return p === cleanPrefix || p.startsWith(`${cleanPrefix}/`)
  })

  const chunks: Buffer[] = []
  const manifest: FenixMultipartTreeManifest = {
    fileCount: allPaths.length,
    packSha256: workspace.packSha256,
    overlaySha256: workspace.overlaySha256(branchId)
  }
  const manifestBuf = Buffer.from(JSON.stringify(manifest), "utf8")
  chunks.push(
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Type: application/json\r\n` +
        `X-Fenix-Manifest: true\r\n` +
        `Content-Length: ${manifestBuf.byteLength}\r\n\r\n`,
      "utf8"
    )
  )
  chunks.push(manifestBuf)
  chunks.push(Buffer.from("\r\n", "utf8"))

  for (const p of allPaths) {
    const data = workspace.readBytes(p, branchId) ?? new Uint8Array(0)
    const sha = crypto.createHash("sha256").update(data).digest("hex")
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Type: application/octet-stream\r\n` +
          `X-Fenix-Path: ${p}\r\n` +
          `X-Fenix-Sha256: ${sha}\r\n` +
          `Content-Length: ${data.byteLength}\r\n\r\n`,
        "utf8"
      )
    )
    chunks.push(Buffer.from(data))
    chunks.push(Buffer.from("\r\n", "utf8"))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"))
  return new Uint8Array(Buffer.concat(chunks))
}

export function parseHttpfsMultipartTree(
  body: Uint8Array,
  boundary = FENIX_HTTPFS_BOUNDARY
): { readonly manifest: FenixMultipartTreeManifest; readonly files: ReadonlyArray<FenixMultipartTreeFile> } {
  const buf = Buffer.from(body)
  const delim = Buffer.from(`--${boundary}`, "utf8")
  const headerSep = Buffer.from("\r\n\r\n", "utf8")
  const files: FenixMultipartTreeFile[] = []
  let manifest: FenixMultipartTreeManifest = { fileCount: 0, packSha256: "", overlaySha256: "" }

  let pos = buf.indexOf(delim, 0)
  while (pos >= 0) {
    pos += delim.byteLength
    if (buf[pos] === 0x2d && buf[pos + 1] === 0x2d) break // "--" end boundary
    if (buf[pos] === 0x0d && buf[pos + 1] === 0x0a) pos += 2

    const hdrEnd = buf.indexOf(headerSep, pos)
    if (hdrEnd < 0) break
    const hdrText = buf.subarray(pos, hdrEnd).toString("utf8")
    const headers: Record<string, string> = {}
    for (const line of hdrText.split("\r\n")) {
      const idx = line.indexOf(":")
      if (idx > 0) {
        headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim()
      }
    }
    const contentLen = Number.parseInt(headers["content-length"] ?? "0", 10)
    const bodyStart = hdrEnd + 4
    const partBody = new Uint8Array(buf.subarray(bodyStart, bodyStart + contentLen))
    pos = buf.indexOf(delim, bodyStart + contentLen)

    if (headers["x-fenix-manifest"] === "true") {
      manifest = JSON.parse(Buffer.from(partBody).toString("utf8")) as FenixMultipartTreeManifest
    } else if (headers["x-fenix-path"]) {
      files.push({
        path: headers["x-fenix-path"],
        sha256: headers["x-fenix-sha256"] ?? "",
        data: partBody
      })
    }
  }
  return { manifest, files }
}

// ---- Atomic Branch-Backed Tar Patch Applicator ----

export function applyFenixTarPatchAtomic(options: {
  readonly workspace: FenixCowfsWorkspace
  readonly namespace: FenixNamespace
  readonly tarBytes: Uint8Array
}):
  | { readonly ok: true; readonly result: FenixTarPatchResponse }
  | { readonly ok: false; readonly status: number; readonly error: string } {
  const parsed = parseFenixTarPatch(options.tarBytes)
  if (!parsed.ok) return parsed

  const branchId = `httpfs-patch-${crypto.randomBytes(6).toString("hex")}`
  options.workspace.forkBranch(branchId)

  let appliedWrites = 0
  let appliedDeletes = 0
  let appliedRenames = 0

  try {
    for (const entry of parsed.entries) {
      const access = options.namespace.resolve(entry.path, true)
      if (access.status !== "ok") {
        options.workspace.discardBranch(branchId)
        return {
          ok: false,
          status: 403,
          error: `FenixNS denied write to '${entry.path}' (${access.status})`
        }
      }
      if (entry.kind === "rename" && entry.renameFrom) {
        const srcAccess = options.namespace.resolve(entry.renameFrom, true)
        if (srcAccess.status !== "ok") {
          options.workspace.discardBranch(branchId)
          return {
            ok: false,
            status: 403,
            error: `FenixNS denied rename from '${entry.renameFrom}' (${srcAccess.status})`
          }
        }
        options.workspace.renameFile(entry.renameFrom, entry.path, branchId)
        if (entry.data && entry.data.byteLength > 0) {
          options.workspace.writeFile(entry.path, entry.data, branchId)
        }
        appliedRenames += 1
      } else if (entry.kind === "delete") {
        options.workspace.deleteFile(entry.path, branchId)
        appliedDeletes += 1
      } else {
        options.workspace.writeFile(entry.path, entry.data ?? new Uint8Array(0), branchId)
        appliedWrites += 1
      }
    }

    options.workspace.commitBranch(branchId)
    bumpWorkspaceCshmGeneration(options.workspace)
    return {
      ok: true,
      result: {
        ok: true,
        appliedWrites,
        appliedDeletes,
        appliedRenames,
        overlaySha256: options.workspace.overlaySha256("main"),
        fileCount: options.workspace.listPaths("main").length
      }
    }
  } catch (err) {
    if (options.workspace.hasBranch(branchId)) {
      options.workspace.discardBranch(branchId)
    }
    return {
      ok: false,
      status: 400,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

// ---- Standalone Node HTTP RequestListener (Desktop / Daemon / E2E Tests) ----

export interface FenixHttpfsServerOptions {
  readonly workspace: FenixCowfsWorkspace
  readonly namespace: FenixNamespace
  readonly masterSecret: string
  readonly localOwnerToken?: string | undefined
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  readonly revokedDeviceIds?: ReadonlySet<string> | undefined
}

export function createFenixHttpfsHandler(options: FenixHttpfsServerOptions): http.RequestListener {
  return (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined
    const cors = getMobileCorsHeaders(origin)
    if (!isAllowedFenixHttpfsOrigin(origin, options.allowedOrigins)) {
      res.writeHead(403, { "content-type": "application/json", ...cors })
      res.end(JSON.stringify({ ok: false, error: "Forbidden origin" }))
      return
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "cache-control": "no-store", ...cors })
      res.end()
      return
    }

    const auth = verifyFenixHttpfsAuth({
      authHeader: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
      masterSecret: options.masterSecret,
      localOwnerToken: options.localOwnerToken,
      revokedDeviceIds: options.revokedDeviceIds
    })
    if (!auth.ok) {
      res.writeHead(401, { "content-type": "application/json", ...cors })
      res.end(JSON.stringify({ ok: false, error: `Unauthorized (${auth.reason})` }))
      return
    }

    if (hasUnsafeRawUrlTraversal(req.url)) {
      res.writeHead(403, { "content-type": "application/json", ...cors })
      res.end(JSON.stringify({ ok: false, error: "Unsafe path traversal in request URL" }))
      return
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    const pathname = url.pathname

    // GET /api/fenix/fs/shm/<slotId>?gen=<u64> (CoalesceBinaryPort CSHM binary slot endpoint)
    if (req.method === "GET" && pathname.startsWith("/api/fenix/fs/shm/")) {
      const slotId = decodeURIComponent(pathname.slice("/api/fenix/fs/shm/".length))
      if (!isValidCoalesceShmSlotId(slotId) || (slotId !== "tree" && slotId !== "dir")) {
        res.writeHead(404, { "content-type": "application/json", ...cors })
        res.end(JSON.stringify({ ok: false, error: "CSHM slot not found" }))
        return
      }
      const activeGen = getWorkspaceCshmGeneration(options.workspace)
      const reqGenRaw = url.searchParams.get("gen")
      if (reqGenRaw !== null) {
        if (!/^[0-9]+$/.test(reqGenRaw) || BigInt(reqGenRaw) !== activeGen) {
          res.writeHead(409, {
            "content-type": "application/json",
            "x-coalesce-shm-active-gen": activeGen.toString(10),
            ...cors
          })
          res.end(JSON.stringify({ ok: false, error: "Stale CSHM generation" }))
          return
        }
      }
      const treePayload = encodeHttpfsMultipartTree(
        options.workspace,
        "",
        undefined,
        FENIX_HTTPFS_BOUNDARY,
        options.namespace
      )
      const cshm = encodeHttpfsCshmFrame(treePayload, activeGen)
      res.writeHead(200, {
        "content-type": FENIX_HTTPFS_CSHM_MIME,
        "content-length": String(cshm.byteLength),
        "cache-control": "no-store",
        "x-fenix-overlay-sha256": options.workspace.overlaySha256("main"),
        "x-coalesce-shm-active-gen": activeGen.toString(10),
        ...buildHttpfsCshmHeaders(treePayload.byteLength, activeGen),
        ...cors
      })
      res.end(Buffer.from(cshm))
      return
    }

    // GET /api/fenix/fs/dir or GET /api/fenix/fs/dir/<prefix>
    if (req.method === "GET" && (pathname === "/api/fenix/fs/dir" || pathname.startsWith("/api/fenix/fs/dir/"))) {
      const rawPrefix = pathname.length > "/api/fenix/fs/dir/".length
        ? decodeURIComponent(pathname.slice("/api/fenix/fs/dir/".length))
        : ""
      if (
        rawPrefix.length > 0 &&
        (fenixNsPathSafe(rawPrefix) !== "ok" || !isPrefixReadableInNamespace(options.namespace, rawPrefix))
      ) {
        res.writeHead(403, { "content-type": "application/json", ...cors })
        res.end(JSON.stringify({ ok: false, error: "Unsafe or unmounted directory prefix" }))
        return
      }
      const body = encodeHttpfsMultipartTree(
        options.workspace,
        rawPrefix,
        undefined,
        FENIX_HTTPFS_BOUNDARY,
        options.namespace
      )
      const acceptHdr = typeof req.headers.accept === "string" ? req.headers.accept.toLowerCase() : ""
      const wantCshm = url.searchParams.get("framed") === "cshm" || acceptHdr.includes(FENIX_HTTPFS_CSHM_MIME)
      if (wantCshm && body.byteLength <= CSHM_MAX_SLOT_BYTES) {
        const activeGen = getWorkspaceCshmGeneration(options.workspace)
        const genRaw = url.searchParams.get("gen")
        const gen = genRaw && /^[0-9]+$/.test(genRaw) && BigInt(genRaw) >= 1n ? BigInt(genRaw) : activeGen
        const framed = encodeHttpfsCshmFrame(body, gen)
        res.writeHead(200, {
          "content-type": FENIX_HTTPFS_CSHM_MIME,
          "content-length": String(framed.byteLength),
          "cache-control": "no-store",
          "x-fenix-overlay-sha256": options.workspace.overlaySha256("main"),
          "x-coalesce-shm-active-gen": activeGen.toString(10),
          ...buildHttpfsCshmHeaders(body.byteLength, gen),
          ...cors
        })
        res.end(Buffer.from(framed))
        return
      }
      res.writeHead(200, {
        "content-type": `multipart/mixed; boundary=${FENIX_HTTPFS_BOUNDARY}`,
        "content-length": String(body.byteLength),
        "cache-control": "no-store",
        "x-fenix-overlay-sha256": options.workspace.overlaySha256("main"),
        ...cors
      })
      res.end(Buffer.from(body))
      return
    }

    // PATCH /api/fenix/fs/tar (accepts raw application/x-tar or CoalesceBinaryPort application/x-coalesce-cshm)
    if (req.method === "PATCH" && pathname === "/api/fenix/fs/tar") {
      const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"].toLowerCase() : ""
      const isCshmBody = contentType.includes(FENIX_HTTPFS_CSHM_MIME)
      const maxWireBytes = FENIX_HTTPFS_MAX_TAR_BYTES + (isCshmBody ? 64 : 0)
      const chunks: Buffer[] = []
      let total = 0
      let aborted = false
      req.on("data", (chunk: Buffer) => {
        if (aborted) return
        total += chunk.byteLength
        if (total > maxWireBytes) {
          aborted = true
          res.writeHead(413, { "content-type": "application/json", ...cors })
          res.end(JSON.stringify({ ok: false, error: "Payload too large" }))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on("end", () => {
        if (aborted) return
        const wireBytes: Uint8Array = new Uint8Array(Buffer.concat(chunks))
        let tarBytes: Uint8Array = wireBytes
        if (isCshmBody) {
          const decoded = decodeHttpfsCshmFrame(wireBytes)
          if (!decoded) {
            res.writeHead(400, { "content-type": "application/json", ...cors })
            res.end(JSON.stringify({ ok: false, error: "Invalid or tampered CoalesceBinaryPort CSHM frame" }))
            return
          }
          tarBytes = decoded.payload
        }
        const applied = applyFenixTarPatchAtomic({
          workspace: options.workspace,
          namespace: options.namespace,
          tarBytes
        })
        if (!applied.ok) {
          res.writeHead(applied.status, { "content-type": "application/json", ...cors })
          res.end(JSON.stringify({ ok: false, error: applied.error }))
          return
        }
        const nextGen = getWorkspaceCshmGeneration(options.workspace)
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-fenix-overlay-sha256": applied.result.overlaySha256,
          "x-coalesce-shm-active-gen": nextGen.toString(10),
          ...cors
        })
        res.end(JSON.stringify(applied.result))
      })
      return
    }

    res.writeHead(404, { "content-type": "application/json", ...cors })
    res.end(JSON.stringify({ ok: false, error: "Not found" }))
  }
}

// ---- Effect v4 Route Integration (`mobileWorkbenchRoutes.ts`) ----

export function createDefaultFenixServerMount(): {
  readonly workspace: FenixCowfsWorkspace
  readonly namespace: FenixNamespace
} {
  const workspace = new FenixCowfsWorkspace()
  const namespace = new FenixNamespace()
  for (const rwDir of [
    "workspace",
    "src",
    "apps",
    "packages",
    "docs",
    "scripts",
    "tests",
    "lib",
    "tmp"
  ]) {
    namespace.mount(`rw:${rwDir}`, rwDir)
  }
  namespace.mount("ro:readonly", "readonly")
  return { workspace, namespace }
}

export function handleAuthenticatedFenixHttpfsRoutesEffect(options: {
  readonly corsHeaders: Readonly<Record<string, string>>
  readonly workspace?: FenixCowfsWorkspace | undefined
  readonly namespace?: FenixNamespace | undefined
}): Effect.Effect<HttpServerResponse.HttpServerResponse | null, never, HttpServerRequest.HttpServerRequest> {
  return Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    if (isRawFenixHttpfsTarget(req.url) && hasUnsafeRawUrlTraversal(req.url)) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "Unsafe path traversal in request URL" },
        { status: 403, headers: { "cache-control": "no-store", ...options.corsHeaders } }
      )
    }
    const url = new URL(req.url, "http://127.0.0.1")
    const pathname = url.pathname
    if (!pathname.startsWith("/api/fenix/fs/")) {
      return null
    }
    if (hasUnsafeRawUrlTraversal(req.url)) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "Unsafe path traversal in request URL" },
        { status: 403, headers: { "cache-control": "no-store", ...options.corsHeaders } }
      )
    }

    const originHeader = req.headers["origin"]
    if (!isAllowedFenixHttpfsOrigin(typeof originHeader === "string" ? originHeader : undefined)) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "Forbidden origin" },
        { status: 403, headers: { "cache-control": "no-store", ...options.corsHeaders } }
      )
    }

    if (!options.workspace || !options.namespace) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "Fenix workspace not mounted on this host" },
        { status: 503, headers: { "cache-control": "no-store", ...options.corsHeaders } }
      )
    }

    if (req.method === "GET" && pathname.startsWith("/api/fenix/fs/shm/")) {
      const slotId = decodeURIComponent(pathname.slice("/api/fenix/fs/shm/".length))
      if (!isValidCoalesceShmSlotId(slotId) || (slotId !== "tree" && slotId !== "dir")) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "CSHM slot not found" },
          { status: 404, headers: { "cache-control": "no-store", ...options.corsHeaders } }
        )
      }
      const activeGen = getWorkspaceCshmGeneration(options.workspace)
      const reqGenRaw = url.searchParams.get("gen")
      if (reqGenRaw !== null && (!/^[0-9]+$/.test(reqGenRaw) || BigInt(reqGenRaw) !== activeGen)) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Stale CSHM generation" },
          {
            status: 409,
            headers: {
              "cache-control": "no-store",
              "x-coalesce-shm-active-gen": activeGen.toString(10),
              ...options.corsHeaders
            }
          }
        )
      }
      const treePayload = encodeHttpfsMultipartTree(
        options.workspace,
        "",
        undefined,
        FENIX_HTTPFS_BOUNDARY,
        options.namespace
      )
      const cshm = encodeHttpfsCshmFrame(treePayload, activeGen)
      return HttpServerResponse.uint8Array(cshm, {
        status: 200,
        contentType: FENIX_HTTPFS_CSHM_MIME,
        headers: {
          "cache-control": "no-store",
          "x-fenix-overlay-sha256": options.workspace.overlaySha256("main"),
          "x-coalesce-shm-active-gen": activeGen.toString(10),
          ...buildHttpfsCshmHeaders(treePayload.byteLength, activeGen),
          ...options.corsHeaders
        }
      })
    }

    if (req.method === "GET" && (pathname === "/api/fenix/fs/dir" || pathname.startsWith("/api/fenix/fs/dir/"))) {
      const rawPrefix = pathname.length > "/api/fenix/fs/dir/".length
        ? decodeURIComponent(pathname.slice("/api/fenix/fs/dir/".length))
        : ""
      if (
        rawPrefix.length > 0 &&
        (fenixNsPathSafe(rawPrefix) !== "ok" || !isPrefixReadableInNamespace(options.namespace, rawPrefix))
      ) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Unsafe or unmounted directory prefix" },
          { status: 403, headers: { "cache-control": "no-store", ...options.corsHeaders } }
        )
      }
      const body = encodeHttpfsMultipartTree(
        options.workspace,
        rawPrefix,
        undefined,
        FENIX_HTTPFS_BOUNDARY,
        options.namespace
      )
      const acceptHdr = typeof req.headers["accept"] === "string" ? req.headers["accept"].toLowerCase() : ""
      const wantCshm = url.searchParams.get("framed") === "cshm" || acceptHdr.includes(FENIX_HTTPFS_CSHM_MIME)
      if (wantCshm && body.byteLength <= CSHM_MAX_SLOT_BYTES) {
        const activeGen = getWorkspaceCshmGeneration(options.workspace)
        const genRaw = url.searchParams.get("gen")
        const gen = genRaw && /^[0-9]+$/.test(genRaw) && BigInt(genRaw) >= 1n ? BigInt(genRaw) : activeGen
        const framed = encodeHttpfsCshmFrame(body, gen)
        return HttpServerResponse.uint8Array(framed, {
          status: 200,
          contentType: FENIX_HTTPFS_CSHM_MIME,
          headers: {
            "cache-control": "no-store",
            "x-fenix-overlay-sha256": options.workspace.overlaySha256("main"),
            "x-coalesce-shm-active-gen": activeGen.toString(10),
            ...buildHttpfsCshmHeaders(body.byteLength, gen),
            ...options.corsHeaders
          }
        })
      }
      return HttpServerResponse.uint8Array(body, {
        status: 200,
        contentType: `multipart/mixed; boundary=${FENIX_HTTPFS_BOUNDARY}`,
        headers: {
          "cache-control": "no-store",
          "x-fenix-overlay-sha256": options.workspace.overlaySha256("main"),
          ...options.corsHeaders
        }
      })
    }

    if (req.method === "PATCH" && pathname === "/api/fenix/fs/tar") {
      const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"].toLowerCase() : ""
      const isCshmBody = contentType.includes(FENIX_HTTPFS_CSHM_MIME)
      const maxWireBytes = FENIX_HTTPFS_MAX_TAR_BYTES + (isCshmBody ? 64 : 0)
      const contentLenHdr = req.headers["content-length"]
      if (typeof contentLenHdr === "string") {
        const declared = Number.parseInt(contentLenHdr, 10)
        if (Number.isFinite(declared) && declared > maxWireBytes) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: "Tar patch exceeds maximum allowed size" },
            { status: 413, headers: { "cache-control": "no-store", ...options.corsHeaders } }
          )
        }
      }
      const chunks: Buffer[] = []
      let totalBytes = 0
      const streamRes = yield* Stream.runForEach(req.stream, (chunk) => {
        totalBytes += chunk.byteLength
        if (totalBytes > maxWireBytes) {
          return Effect.fail(new FenixTarBodyTooLargeError())
        }
        chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        return Effect.void
      }).pipe(
        Effect.map(() => ({ ok: true as const })),
        Effect.catchTag("FenixTarBodyTooLargeError", () =>
          Effect.succeed({ ok: false as const, tooLarge: true as const })
        ),
        Effect.orElseSucceed(() => ({ ok: false as const, tooLarge: false as const }))
      )
      if (!streamRes.ok && streamRes.tooLarge) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Tar patch exceeds maximum allowed size" },
          { status: 413, headers: { "cache-control": "no-store", ...options.corsHeaders } }
        )
      }
      let tarBytes: Uint8Array = new Uint8Array(Buffer.concat(chunks))
      if (isCshmBody) {
        const decoded = decodeHttpfsCshmFrame(tarBytes)
        if (!decoded) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: "Invalid or tampered CoalesceBinaryPort CSHM frame" },
            { status: 400, headers: { "cache-control": "no-store", ...options.corsHeaders } }
          )
        }
        tarBytes = decoded.payload
      }
      const applied = applyFenixTarPatchAtomic({
        workspace: options.workspace,
        namespace: options.namespace,
        tarBytes
      })
      if (!applied.ok) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: applied.error },
          { status: applied.status, headers: { "cache-control": "no-store", ...options.corsHeaders } }
        )
      }
      const nextGen = getWorkspaceCshmGeneration(options.workspace)
      return HttpServerResponse.jsonUnsafe(applied.result, {
        status: 200,
        headers: {
          "cache-control": "no-store",
          "x-fenix-overlay-sha256": applied.result.overlaySha256,
          "x-coalesce-shm-active-gen": nextGen.toString(10),
          ...options.corsHeaders
        }
      })
    }

    return null
  })
}
