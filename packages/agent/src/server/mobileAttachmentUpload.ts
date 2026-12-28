/**
 * Mode-1 Mobile Attachment Upload & Confined `psf1.*` Preview Routes (`#15040`).
 *
 * Pure Effect v4 route handlers (`0` interior `Effect.run*` / `ManagedRuntime.make` calls):
 * - `POST /api/session/:sessionID/upload` (`<= 36 MiB` wire body, `<= 25 MiB` decoded blob)
 * - `GET /api/session/:sessionID/upload` (lists uploaded session attachments with fresh 1h `psf1.*` tickets)
 * - Stores `0o600` blobs under `~/.openagents/psionic-code/uploads/<sessionID>/<sha256><ext>`
 *   outside `session.cwd` so git working trees, `/diff`, and `HandoffGitBundle` remain 100% clean.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { readAgentEnvString } from "../agentEnvConfig.ts"
import type { EngineImageAttachment } from "../psionic-engine/contracts.ts"
import { issueSessionFileTicket } from "./pairingAuth.ts"
import { tryDecodeUriSegment } from "./mobileWorkspaceRoutes.ts"
import { SessionHost } from "./sessionHost.ts"

export const DEFAULT_MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024
export const FENIX_TAR_MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024 + 64
export const UPLOAD_MAX_REQUEST_BODY_BYTES = 36 * 1024 * 1024
export const MAX_ATTACHMENT_DECODED_BYTES = 25 * 1024 * 1024
const MAX_MANIFEST_ENTRIES = 100

const IMAGE_MEDIA_TYPES = new Map<EngineImageAttachment["mediaType"], string>([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"]
])

const FILE_MEDIA_TYPES = new Map<string, ReadonlyArray<string>>([
  ["application/pdf", [".pdf"]],
  ["text/plain", [".txt", ".log", ".ts", ".tsx", ".js", ".py", ".rs", ".go", ".c", ".h", ".swift", ".kt", ".sh", ".yaml", ".yml", ".toml"]],
  ["text/markdown", [".md", ".markdown"]],
  ["text/csv", [".csv", ".tsv"]],
  ["application/json", [".json", ".jsonl"]]
])

export interface UploadedSessionAttachmentRecord {
  readonly kind: "image" | "file"
  readonly sha256: string
  readonly fileName: string
  readonly mediaType: string
  readonly byteLength: number
  readonly storedPath: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly createdAt: string
}

export interface MobileAttachmentUploadOptions {
  readonly corsHeaders: Readonly<Record<string, string>>
  readonly masterSecret?: string | undefined
  readonly uploadsRoot?: string | undefined
}

export function isSessionUploadRoute(method: string, rawUrl: string): boolean {
  if (method.toUpperCase() !== "POST") return false
  const pathname = (rawUrl.split("?")[0] ?? "/").trim()
  return /^\/(?:api\/)?session\/[^/]+\/upload$/.test(pathname)
}

export function isFenixTarPatchRoute(method: string, rawUrl: string): boolean {
  if (method.toUpperCase() !== "PATCH") return false
  const pathname = (rawUrl.split("?")[0] ?? "/").trim()
  return pathname === "/api/fenix/fs/tar"
}

export function resolveMaxRequestBodyBytes(
  method: string,
  rawUrl: string,
  defaultLimit: number
): number {
  if (isSessionUploadRoute(method, rawUrl)) {
    return Math.max(defaultLimit, UPLOAD_MAX_REQUEST_BODY_BYTES)
  }
  if (isFenixTarPatchRoute(method, rawUrl)) {
    return Math.max(defaultLimit, FENIX_TAR_MAX_REQUEST_BODY_BYTES)
  }
  return defaultLimit
}

export function resolveDefaultUploadsRoot(homeDir: string = os.homedir()): string {
  const envDir = readAgentEnvString("PSIONIC_CONFIG_DIR")
  const baseDir =
    envDir && envDir.length > 0
      ? path.resolve(envDir)
      : path.join(homeDir, ".openagents", "psionic-code")
  return path.join(baseDir, "uploads")
}

export function sanitizeUploadSessionIdSegment(sessionId: string): string | undefined {
  const trimmed = sessionId.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > 128 ||
    trimmed === "." ||
    trimmed === ".." ||
    !/^[A-Za-z0-9._-]+$/.test(trimmed)
  ) {
    return undefined
  }
  return trimmed
}

export function resolveSessionUploadsDir(
  sessionId: string,
  uploadsRoot?: string | undefined
): string | undefined {
  const safeSession = sanitizeUploadSessionIdSegment(sessionId)
  if (!safeSession) return undefined
  const root = path.resolve(uploadsRoot && uploadsRoot.trim().length > 0 ? uploadsRoot : resolveDefaultUploadsRoot())
  const joined = path.resolve(root, safeSession)
  if (!joined.startsWith(`${root}${path.sep}`)) {
    return undefined
  }
  return joined
}

function confineInsideSingleRoot(rootDir: string, requestedPath: string): string | undefined {
  if (!requestedPath || requestedPath.includes("\0")) return undefined
  try {
    if (!fs.existsSync(rootDir)) return undefined
    const realRoot = fs.realpathSync(rootDir)
    const candidate = path.resolve(realRoot, requestedPath)
    if (!fs.existsSync(candidate)) return undefined
    const realTarget = fs.realpathSync(candidate)
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
      return undefined
    }
    const st = fs.statSync(realTarget)
    if (!st.isFile()) return undefined
    return realTarget
  } catch {
    return undefined
  }
}

/**
 * Admits exact files confined inside EITHER `realpathSync(sessionCwd)` OR
 * `realpathSync(<uploadsRoot>/<sessionId>)`, rejecting symlinks/traversals/sibling sessions.
 */
export function confineSessionFileOrUploadPath(
  sessionCwd: string,
  sessionId: string,
  requestedPath: string,
  uploadsRoot?: string | undefined
): string | undefined {
  if (!requestedPath || requestedPath.includes("\0")) return undefined
  const inWorkspace = confineInsideSingleRoot(sessionCwd, requestedPath)
  if (inWorkspace) return inWorkspace

  const sessionUploadsDir = resolveSessionUploadsDir(sessionId, uploadsRoot)
  if (!sessionUploadsDir) return undefined
  const inUploads = confineInsideSingleRoot(sessionUploadsDir, requestedPath)
  if (inUploads && path.basename(inUploads) !== "manifest.json") {
    return inUploads
  }
  return undefined
}

function sanitizeDisplayFileName(rawName: string | undefined, fallbackExt: string): string {
  const base = path.basename((rawName ?? "").replaceAll("\\", "/").replaceAll("\0", "")).trim()
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 120).trim()
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return `attachment${fallbackExt}`
  }
  return cleaned
}

function normalizeMimeType(rawMime: string | undefined): string {
  const base = (rawMime ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
  if (base === "image/jpg") return "image/jpeg"
  return base
}

function resolveAllowedMimeAndExt(
  rawMime: string | undefined,
  rawFileName: string | undefined
):
  | {
      readonly ok: true
      readonly kind: "image"
      readonly mediaType: EngineImageAttachment["mediaType"]
      readonly ext: string
    }
  | {
      readonly ok: true
      readonly kind: "file"
      readonly mediaType: string
      readonly ext: string
    }
  | {
      readonly ok: false
      readonly message: string
    } {
  const mime = normalizeMimeType(rawMime)
  const imgExt = IMAGE_MEDIA_TYPES.get(mime as EngineImageAttachment["mediaType"])
  if (imgExt) {
    return {
      ok: true,
      kind: "image",
      mediaType: mime as EngineImageAttachment["mediaType"],
      ext: imgExt
    }
  }
  const allowedExts = FILE_MEDIA_TYPES.get(mime)
  if (allowedExts) {
    const rawExt = path.extname((rawFileName ?? "").trim()).toLowerCase()
    const chosenExt =
      rawExt && /^[.][a-z0-9]{1,10}$/.test(rawExt) && allowedExts.includes(rawExt)
        ? rawExt
        : allowedExts[0]!
    return {
      ok: true,
      kind: "file",
      mediaType: mime,
      ext: chosenExt
    }
  }
  return {
    ok: false,
    message: `Unsupported attachment mediaType '${mime || "unknown"}' (allowed: PNG, JPEG, GIF, WebP, PDF, plain text, Markdown, CSV, JSON)`
  }
}

function stripBase64DataUrlPrefix(raw: string): string {
  const trimmed = raw.trim()
  const commaIdx = trimmed.indexOf(",")
  if (trimmed.startsWith("data:") && commaIdx >= 0 && trimmed.slice(0, commaIdx).includes(";base64")) {
    return trimmed.slice(commaIdx + 1).replace(/\s+/g, "")
  }
  return trimmed.replace(/\s+/g, "")
}

interface ParsedUploadPayload {
  readonly fileName: string | undefined
  readonly mediaType: string | undefined
  readonly bytes: Buffer
  readonly width?: number | undefined
  readonly height?: number | undefined
}

function parseMultipartUpload(
  rawBuf: Buffer,
  contentTypeHeader: string
): { readonly ok: true; readonly value: ParsedUploadPayload } | { readonly ok: false; readonly message: string } {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentTypeHeader)
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
  if (!boundary) {
    return { ok: false, message: "Missing multipart boundary" }
  }
  const delimiter = Buffer.from(`--${boundary}`, "utf8")
  const headerSep = Buffer.from("\r\n\r\n", "utf8")

  let fileBytes: Buffer | undefined
  let fileName: string | undefined
  let mediaType: string | undefined
  let width: number | undefined
  let height: number | undefined

  let cursor = rawBuf.indexOf(delimiter)
  while (cursor >= 0) {
    const partStart = cursor + delimiter.length
    if (rawBuf.subarray(partStart, partStart + 2).equals(Buffer.from("--", "utf8"))) {
      break
    }
    const afterBoundary =
      rawBuf.subarray(partStart, partStart + 2).equals(Buffer.from("\r\n", "utf8"))
        ? partStart + 2
        : partStart
    const nextBoundary = rawBuf.indexOf(delimiter, afterBoundary)
    if (nextBoundary < 0) break

    const headerEnd = rawBuf.indexOf(headerSep, afterBoundary)
    if (headerEnd >= 0 && headerEnd < nextBoundary) {
      const rawHeaders = rawBuf.subarray(afterBoundary, headerEnd).toString("utf8")
      let bodyEnd = nextBoundary
      if (bodyEnd >= 2 && rawBuf[bodyEnd - 2] === 13 && rawBuf[bodyEnd - 1] === 10) {
        bodyEnd -= 2
      }
      const partBody = rawBuf.subarray(headerEnd + 4, bodyEnd)
      const dispMatch = /content-disposition:[^\r\n]*\bname="([^"]+)"/i.exec(rawHeaders)
      const fieldName = dispMatch?.[1] ?? ""
      const fnMatch = /content-disposition:[^\r\n]*\bfilename="([^"]*)"/i.exec(rawHeaders)
      const ctMatch = /content-type:\s*([^\r\n]+)/i.exec(rawHeaders)

      if (fnMatch || fieldName === "file") {
        fileBytes = Buffer.from(partBody)
        fileName = fnMatch?.[1] || fileName
        mediaType = ctMatch?.[1]?.trim() || mediaType
      } else if (fieldName === "fileName") {
        fileName = partBody.toString("utf8").trim() || fileName
      } else if (fieldName === "mediaType") {
        mediaType = partBody.toString("utf8").trim() || mediaType
      } else if (fieldName === "width") {
        const parsedW = Number.parseInt(partBody.toString("utf8").trim(), 10)
        if (Number.isInteger(parsedW) && parsedW > 0) width = parsedW
      } else if (fieldName === "height") {
        const parsedH = Number.parseInt(partBody.toString("utf8").trim(), 10)
        if (Number.isInteger(parsedH) && parsedH > 0) height = parsedH
      }
    }
    cursor = nextBoundary
  }

  if (!fileBytes) {
    return { ok: false, message: "Multipart upload did not include a 'file' part" }
  }
  return {
    ok: true,
    value: {
      fileName,
      mediaType,
      bytes: fileBytes,
      width,
      height
    }
  }
}

function parseJsonUpload(
  rawBuf: Buffer
): { readonly ok: true; readonly value: ParsedUploadPayload } | { readonly ok: false; readonly message: string } {
  let body: Record<string, unknown>
  try {
    body = JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>
  } catch {
    return { ok: false, message: "Malformed JSON upload body" }
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "Expected JSON object upload body" }
  }
  const rawBase64 = typeof body["base64Data"] === "string" ? body["base64Data"] : ""
  if (!rawBase64.trim()) {
    return { ok: false, message: "Field 'base64Data' is required" }
  }
  const cleanedB64 = stripBase64DataUrlPrefix(rawBase64)
  if (!/^[A-Za-z0-9+/_=-]+$/.test(cleanedB64)) {
    return { ok: false, message: "Field 'base64Data' contains invalid base64 characters" }
  }
  const normalizedB64 = cleanedB64.replaceAll("-", "+").replaceAll("_", "/")
  const bytes = Buffer.from(normalizedB64, "base64")
  const width =
    typeof body["width"] === "number" && Number.isInteger(body["width"]) && body["width"] > 0
      ? body["width"]
      : undefined
  const height =
    typeof body["height"] === "number" && Number.isInteger(body["height"]) && body["height"] > 0
      ? body["height"]
      : undefined

  return {
    ok: true,
    value: {
      fileName: typeof body["fileName"] === "string" ? body["fileName"] : undefined,
      mediaType: typeof body["mediaType"] === "string" ? body["mediaType"] : undefined,
      bytes,
      width,
      height
    }
  }
}

function readManifestRecordsSync(manifestPath: string): Array<UploadedSessionAttachmentRecord> {
  try {
    if (!fs.existsSync(manifestPath)) return []
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (r): r is UploadedSessionAttachmentRecord =>
        typeof r === "object" &&
        r !== null &&
        typeof r["sha256"] === "string" &&
        typeof r["storedPath"] === "string"
    )
  } catch {
    return []
  }
}

function writeManifestRecordsAtomicSync(
  manifestPath: string,
  records: ReadonlyArray<UploadedSessionAttachmentRecord>
): void {
  const tmp = `${manifestPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(records, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {
    // Ignore on filesystems without POSIX chmod
  }
  fs.renameSync(tmp, manifestPath)
}

function buildPreviewUrl(
  sessionId: string,
  storedRealPath: string,
  masterSecret: string | undefined,
  nowMs: number
): {
  readonly ticket?: string | undefined
  readonly expiresAt?: string | undefined
  readonly previewUrl: string
} {
  if (!masterSecret) {
    return {
      previewUrl: `/api/session/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(storedRealPath)}`
    }
  }
  const minted = issueSessionFileTicket({
    masterSecret,
    sessionId,
    exactPath: storedRealPath,
    nowMs
  })
  return {
    ticket: minted.ticket,
    expiresAt: new Date(minted.expiresAtMs).toISOString(),
    previewUrl: `/api/session/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(storedRealPath)}&ticket=${encodeURIComponent(minted.ticket)}`
  }
}

export const handleAuthenticatedMobileUploadRoutesEffect = (
  options: MobileAttachmentUploadOptions
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const nowMs = yield* Clock.currentTimeMillis
    const cors = options.corsHeaders
    const urlObj = new URL(req.url, "http://127.0.0.1")
    const pathname = urlObj.pathname

    const uploadMatch = /^\/(?:api\/)?session\/([^/]+)\/upload$/.exec(pathname)
    if (!uploadMatch) return null

    const sessionId = tryDecodeUriSegment(uploadMatch[1]!)
    if (sessionId === null) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "InvalidRequestError", message: "Malformed percent-encoded session ID" },
        { status: 400, headers: cors }
      )
    }
    const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
    if (sessionOpt._tag === "None") {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
        { status: 404, headers: cors }
      )
    }

    const sessionUploadsDir = resolveSessionUploadsDir(sessionId, options.uploadsRoot)
    if (!sessionUploadsDir) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "InvalidRequestError", message: "Invalid session identifier for uploads" },
        { status: 400, headers: cors }
      )
    }

    if (req.method === "GET") {
      const manifestPath = path.join(sessionUploadsDir, "manifest.json")
      const records = readManifestRecordsSync(manifestPath).filter((r) => fs.existsSync(r.storedPath))
      const uploads = records.map((rec) => {
        const signed = buildPreviewUrl(sessionId, rec.storedPath, options.masterSecret, nowMs)
        return {
          ...rec,
          ...signed
        }
      })
      return HttpServerResponse.jsonUnsafe(
        { sessionID: sessionId, uploads },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    if (req.method !== "POST") {
      return null
    }

    const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
    if (abOpt._tag === "None" || abOpt.value.byteLength === 0) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "InvalidRequestError", message: "Attachment upload body is empty" },
        { status: 400, headers: { "cache-control": "no-store", ...cors } }
      )
    }
    if (abOpt.value.byteLength > UPLOAD_MAX_REQUEST_BODY_BYTES) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "PayloadTooLargeError", message: "Upload request exceeds 36 MiB wire limit" },
        { status: 413, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    const rawBuf = Buffer.from(abOpt.value)
    const contentType = req.headers["content-type"] ?? "application/json"
    const parsed = contentType.toLowerCase().startsWith("multipart/form-data")
      ? parseMultipartUpload(rawBuf, contentType)
      : parseJsonUpload(rawBuf)

    if (!parsed.ok) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "InvalidRequestError", message: parsed.message },
        { status: 400, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    const { bytes, fileName: rawFileName, mediaType: rawMediaType, width, height } = parsed.value
    if (bytes.byteLength === 0) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "InvalidRequestError", message: "Decoded attachment payload is empty" },
        { status: 400, headers: { "cache-control": "no-store", ...cors } }
      )
    }
    if (bytes.byteLength > MAX_ATTACHMENT_DECODED_BYTES) {
      return HttpServerResponse.jsonUnsafe(
        {
          _tag: "PayloadTooLargeError",
          maxBytes: MAX_ATTACHMENT_DECODED_BYTES,
          byteLength: bytes.byteLength,
          message: "Decoded attachment exceeds 25 MiB maximum size"
        },
        { status: 413, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    const mimeCheck = resolveAllowedMimeAndExt(rawMediaType, rawFileName)
    if (!mimeCheck.ok) {
      return HttpServerResponse.jsonUnsafe(
        { _tag: "UnsupportedMediaTypeError", message: mimeCheck.message },
        { status: 415, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    fs.mkdirSync(sessionUploadsDir, { recursive: true, mode: 0o700 })
    try {
      fs.chmodSync(sessionUploadsDir, 0o700)
    } catch {
      // Ignore on filesystems without POSIX chmod
    }
    const realUploadsDir = fs.realpathSync(sessionUploadsDir)
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex")
    const targetFile = path.join(realUploadsDir, `${sha256}${mimeCheck.ext}`)
    const tmpFile = `${targetFile}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
    fs.writeFileSync(tmpFile, bytes, { mode: 0o600 })
    try {
      fs.chmodSync(tmpFile, 0o600)
    } catch {
      // Ignore
    }
    fs.renameSync(tmpFile, targetFile)
    const storedRealPath = fs.realpathSync(targetFile)

    const safeDisplayName = sanitizeDisplayFileName(rawFileName, mimeCheck.ext)
    const createdAt = new Date(nowMs).toISOString()
    const record: UploadedSessionAttachmentRecord = {
      kind: mimeCheck.kind,
      sha256,
      fileName: safeDisplayName,
      mediaType: mimeCheck.mediaType,
      byteLength: bytes.byteLength,
      storedPath: storedRealPath,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      createdAt
    }

    const manifestPath = path.join(realUploadsDir, "manifest.json")
    const existing = readManifestRecordsSync(manifestPath).filter((r) => r.sha256 !== sha256)
    const updatedManifest = [...existing, record].slice(-MAX_MANIFEST_ENTRIES)
    writeManifestRecordsAtomicSync(manifestPath, updatedManifest)

    const signed = buildPreviewUrl(sessionId, storedRealPath, options.masterSecret, nowMs)
    const imageAttachment: EngineImageAttachment | undefined =
      mimeCheck.kind === "image"
        ? {
            mediaType: mimeCheck.mediaType,
            base64Data: bytes.toString("base64"),
            sourcePath: storedRealPath,
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {})
          }
        : undefined

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        sessionID: sessionId,
        attachment: {
          ...record,
          ...(imageAttachment ? { image: imageAttachment } : {})
        },
        ...signed
      },
      { status: 200, headers: { "cache-control": "no-store", ...cors } }
    )
  })
