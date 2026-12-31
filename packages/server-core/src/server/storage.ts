/**
 * Symlink-Safe `openInRoot` (`O_NOFOLLOW` + Component Traversal + `realpath` Confinement),
 * `servePublicStatic`, Multipart Magic-Byte MIME Sniffing, and `Storage` Disks
 * (`@openagentsinc/server-core/server/storage`).
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { Clock, Context, Duration, Effect, Layer, Option, Result, Schema, Stream } from "effect"
import { Telemetry } from "./telemetry.js"

export const StorageErrorCode = Schema.Literals([
  "invalid_path",
  "symlink_escaped",
  "not_found",
  "io_error",
  "mime_rejected",
  "size_exceeded",
  "disk_not_configured",
  "signature_invalid",
  "expired"
])
export type StorageErrorCode = typeof StorageErrorCode.Type

export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  code: StorageErrorCode,
  message: Schema.String,
  path: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Unknown)
}) {}

const EXTENSION_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wgsl": "text/wgsl; charset=utf-8",
  ".pdf": "application/pdf"
}

export function contentTypeForFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase()
  return EXTENSION_CONTENT_TYPES[ext] ?? "application/octet-stream"
}

export function sniffMimeType(bytes: Uint8Array): string {
  if (bytes.byteLength >= 8) {
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return "image/png"
    }
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  if (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf"
  }
  let isPrintableText = bytes.byteLength > 0
  const sampleLen = Math.min(bytes.byteLength, 512)
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i] ?? 0
    if (b === 0) {
      isPrintableText = false
      break
    }
    if (b < 9 || (b > 13 && b < 32)) {
      isPrintableText = false
      break
    }
  }
  if (isPrintableText) {
    return "text/plain"
  }
  return "application/octet-stream"
}

export interface UploadedFile {
  readonly fieldName: string
  readonly clientFilename: string
  readonly clientContentType: string
  readonly detectedMimeType: string
  readonly byteLength: number
  readonly sha256: string
  readonly bytes: Uint8Array
}

export function sanitizeClientFilename(raw: string): string {
  const stripped = raw.replace(/[\x00-\x1f\x7f\\/]+/g, "_").trim()
  if (stripped.length === 0 || stripped === "." || stripped === "..") {
    return "upload.bin"
  }
  return stripped.slice(0, 128)
}

export function parseSafeRelativeSegments(relPath: string): ReadonlyArray<string> | null {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 1_024) {
    return null
  }
  if (relPath.startsWith("/") || relPath.endsWith("/")) {
    return null
  }
  for (let i = 0; i < relPath.length; i++) {
    const code = relPath.charCodeAt(i)
    if (code === 0 || code < 32 || code === 127 || code === 92) {
      return null
    }
  }
  const parts = relPath.split("/")
  for (const seg of parts) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      return null
    }
  }
  return parts
}

export function isValidStoragePath(relPath: string): boolean {
  return parseSafeRelativeSegments(relPath) !== null
}

export function decodeSafePublicUrlPath(rawUrlOrPathname: string): string | null {
  if (typeof rawUrlOrPathname !== "string" || rawUrlOrPathname.length === 0) {
    return null
  }
  if (
    rawUrlOrPathname.includes("\0") ||
    rawUrlOrPathname.includes("\\") ||
    /%00/i.test(rawUrlOrPathname) ||
    /%5c/i.test(rawUrlOrPathname) ||
    /%2f/i.test(rawUrlOrPathname)
  ) {
    return null
  }
  const qIdx = rawUrlOrPathname.indexOf("?")
  const hIdx = rawUrlOrPathname.indexOf("#")
  let end = rawUrlOrPathname.length
  if (qIdx >= 0 && qIdx < end) end = qIdx
  if (hIdx >= 0 && hIdx < end) end = hIdx
  const rawPathname = rawUrlOrPathname.slice(0, end)

  let decoded: string
  try {
    decoded = decodeURIComponent(rawPathname)
  } catch {
    return null
  }
  const trimmed = decoded.replace(/^\/+/, "")
  if (trimmed.length === 0) return null
  const segments = parseSafeRelativeSegments(trimmed)
  if (segments === null) return null
  return segments.join("/")
}

function isErrnoSymlinkLoop(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false
  return err.code === "ELOOP" || err.code === "EMLINK"
}

function isErrnoNotFound(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false
  return err.code === "ENOENT" || err.code === "ENOTDIR"
}

function isInsideCanonicalRoot(canonicalRoot: string, candidateRealpath: string): boolean {
  if (candidateRealpath === canonicalRoot) return true
  const prefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`
  return candidateRealpath.startsWith(prefix)
}

export interface OpenedRootFile {
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly mtimeMs: number
  readonly contentType: string
  readonly relativePath: string
}

export const openInRoot: (
  rootDir: string,
  rawRelativePath: string
) => Effect.Effect<OpenedRootFile, StorageError> = Effect.fn("Storage.openInRoot")(function* (
  rootDir: string,
  rawRelativePath: string
) {
  let candidateRel = rawRelativePath
  if (rawRelativePath.includes("%")) {
    const decoded = decodeSafePublicUrlPath(rawRelativePath)
    if (decoded === null) {
      return yield* new StorageError({
        code: "invalid_path",
        path: rawRelativePath,
        message: "Rejected invalid or encoded path traversal sequence."
      })
    }
    candidateRel = decoded
  }
  const segments = parseSafeRelativeSegments(candidateRel)
  if (segments === null) {
    return yield* new StorageError({
      code: "invalid_path",
      path: rawRelativePath,
      message: "Invalid storage path: traversal, NUL, backslash, or empty segments are forbidden."
    })
  }

  return yield* Effect.try({
    try: () => {
      const rootLstat = fs.lstatSync(rootDir)
      if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        throw new StorageError({
          code: "symlink_escaped",
          path: candidateRel,
          message: "Storage root must be a real directory, not a symbolic link."
        })
      }
      const canonicalRoot = fs.realpathSync(rootDir)
      let currentDir = canonicalRoot
      const oNofollow = fs.constants.O_NOFOLLOW ?? 0
      const oDirectory = fs.constants.O_DIRECTORY ?? 0

      for (let i = 0; i < segments.length - 1; i++) {
        const seg = segments[i] ?? ""
        const nextDir = path.join(currentDir, seg)
        const dirLstat = fs.lstatSync(nextDir)
        if (dirLstat.isSymbolicLink()) {
          throw new StorageError({
            code: "symlink_escaped",
            path: candidateRel,
            message: `Intermediate symbolic link rejected at segment "${seg}".`
          })
        }
        if (!dirLstat.isDirectory()) {
          throw new StorageError({
            code: "not_found",
            path: candidateRel,
            message: "Directory component is not a directory."
          })
        }
        const dirFd = fs.openSync(nextDir, fs.constants.O_RDONLY | oNofollow | oDirectory)
        try {
          const dirFstat = fs.fstatSync(dirFd)
          if (dirFstat.ino !== dirLstat.ino || dirFstat.dev !== dirLstat.dev) {
            throw new StorageError({
              code: "symlink_escaped",
              path: candidateRel,
              message: "Concurrent directory replacement detected during openInRoot."
            })
          }
        } finally {
          fs.closeSync(dirFd)
        }
        const realNext = fs.realpathSync(nextDir)
        if (!isInsideCanonicalRoot(canonicalRoot, realNext)) {
          throw new StorageError({
            code: "symlink_escaped",
            path: candidateRel,
            message: "Directory resolved outside canonical storage root."
          })
        }
        currentDir = realNext
      }

      const leafSeg = segments[segments.length - 1] ?? ""
      const leafPath = path.join(currentDir, leafSeg)
      const leafLstat = fs.lstatSync(leafPath)
      if (leafLstat.isSymbolicLink()) {
        throw new StorageError({
          code: "symlink_escaped",
          path: candidateRel,
          message: "Leaf symbolic link rejected by openInRoot."
        })
      }

      const fd = fs.openSync(leafPath, fs.constants.O_RDONLY | oNofollow)
      try {
        const st = fs.fstatSync(fd)
        if (st.ino !== leafLstat.ino || st.dev !== leafLstat.dev) {
          throw new StorageError({
            code: "symlink_escaped",
            path: candidateRel,
            message: "Concurrent leaf replacement detected during openInRoot."
          })
        }
        if (!st.isFile()) {
          throw new StorageError({
            code: "not_found",
            path: candidateRel,
            message: "Target path is not a regular file."
          })
        }
        const realLeaf = fs.realpathSync(leafPath)
        if (!isInsideCanonicalRoot(canonicalRoot, realLeaf)) {
          throw new StorageError({
            code: "symlink_escaped",
            path: candidateRel,
            message: "Resolved file escaped canonical storage root."
          })
        }

        const size = st.size
        const buf = Buffer.allocUnsafe(size)
        let offset = 0
        while (offset < size) {
          const bytesRead = fs.readSync(fd, buf, offset, size - offset, offset)
          if (bytesRead <= 0) break
          offset += bytesRead
        }
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, offset)
        return {
          bytes,
          byteLength: offset,
          mtimeMs: st.mtimeMs,
          contentType: contentTypeForFilename(leafSeg),
          relativePath: segments.join("/")
        } satisfies OpenedRootFile
      } finally {
        fs.closeSync(fd)
      }
    },
    catch: (cause) => {
      if (cause instanceof StorageError) return cause
      if (isErrnoSymlinkLoop(cause)) {
        return new StorageError({
          code: "symlink_escaped",
          path: candidateRel,
          message: "O_NOFOLLOW kernel check rejected symbolic link.",
          cause
        })
      }
      if (isErrnoNotFound(cause)) {
        return new StorageError({
          code: "not_found",
          path: candidateRel,
          message: "File not found in storage root.",
          cause
        })
      }
      return new StorageError({
        code: "io_error",
        path: candidateRel,
        message: "Storage I/O failure while reading file.",
        cause
      })
    }
  })
})

function writeInRootSync(rootDir: string, segments: ReadonlyArray<string>, data: Uint8Array): void {
  fs.mkdirSync(rootDir, { recursive: true })
  const rootLstat = fs.lstatSync(rootDir)
  if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
    throw new StorageError({
      code: "symlink_escaped",
      message: "Storage root cannot be a symbolic link."
    })
  }
  const canonicalRoot = fs.realpathSync(rootDir)
  let currentDir = canonicalRoot
  const oNofollow = fs.constants.O_NOFOLLOW ?? 0

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i] ?? ""
    const nextDir = path.join(currentDir, seg)
    if (fs.existsSync(nextDir)) {
      const st = fs.lstatSync(nextDir)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new StorageError({
          code: "symlink_escaped",
          message: `Cannot traverse symbolic link or non-directory "${seg}" on write.`
        })
      }
    } else {
      fs.mkdirSync(nextDir)
    }
    const realNext = fs.realpathSync(nextDir)
    if (!isInsideCanonicalRoot(canonicalRoot, realNext)) {
      throw new StorageError({
        code: "symlink_escaped",
        message: "Directory escaped canonical storage root on write."
      })
    }
    currentDir = realNext
  }

  const leafSeg = segments[segments.length - 1] ?? ""
  const leafPath = path.join(currentDir, leafSeg)
  if (fs.existsSync(leafPath)) {
    const st = fs.lstatSync(leafPath)
    if (st.isSymbolicLink()) {
      throw new StorageError({
        code: "symlink_escaped",
        message: "Refusing to overwrite symbolic link in storage root."
      })
    }
  }
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | oNofollow
  const fd = fs.openSync(leafPath, flags, 0o600)
  try {
    fs.writeSync(fd, data, 0, data.byteLength)
  } finally {
    fs.closeSync(fd)
  }
}

export const servePublicStatic: (
  publicRootDir: string,
  requestOrPath: Request | string,
  options?: { readonly urlPrefix?: string | undefined }
) => Effect.Effect<globalThis.Response> = Effect.fn("Storage.servePublicStatic")(function* (
  publicRootDir: string,
  requestOrPath: Request | string,
  options?: { readonly urlPrefix?: string | undefined }
) {
  const method = typeof requestOrPath === "string" ? "GET" : requestOrPath.method.toUpperCase()
  if (method !== "GET" && method !== "HEAD") {
    return new globalThis.Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" }
    })
  }
  const rawPathname =
    typeof requestOrPath === "string"
      ? requestOrPath
      : (() => {
          try {
            return new URL(requestOrPath.url, "http://localhost").pathname
          } catch {
            return ""
          }
        })()

  let stripped = rawPathname
  if (options?.urlPrefix) {
    const normPrefix = `/${options.urlPrefix.replace(/^\/+|\/+$/g, "")}`
    if (stripped === normPrefix || !stripped.startsWith(`${normPrefix}/`)) {
      return new globalThis.Response("Not Found", { status: 404 })
    }
    stripped = stripped.slice(normPrefix.length)
  }

  const safeRel = decodeSafePublicUrlPath(stripped)
  if (safeRel === null) {
    return new globalThis.Response("Bad Request", {
      status: 400,
      headers: { "X-Content-Type-Options": "nosniff" }
    })
  }

  const opened = yield* Effect.result(openInRoot(publicRootDir, safeRel))
  if (Result.isFailure(opened)) {
    const status = opened.failure.code === "invalid_path" ? 400 : 404
    return new globalThis.Response(status === 400 ? "Bad Request" : "Not Found", {
      status,
      headers: { "X-Content-Type-Options": "nosniff" }
    })
  }

  const file = opened.success
  const headers = new Headers({
    "Content-Type": file.contentType,
    "Content-Length": String(file.byteLength),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=60"
  })
  if (method === "HEAD") {
    return new globalThis.Response(null, { status: 200, headers })
  }
  const bodyCopy = new Uint8Array(file.bytes.byteLength)
  bodyCopy.set(file.bytes)
  return new globalThis.Response(bodyCopy, { status: 200, headers })
})

export interface S3Credentials {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken?: string | undefined
}

export type DiskDriverConfig =
  | {
      readonly driver: "local"
      readonly root: string
      readonly publicUrlPrefix?: string | undefined
      readonly signingKey?: string | undefined
    }
  | {
      readonly driver: "memory"
      readonly publicUrlPrefix?: string | undefined
      readonly signingKey?: string | undefined
    }
  | {
      readonly driver: "s3"
      readonly bucket: string
      readonly region: string
      readonly endpoint?: string | undefined
      readonly credentialsProvider: () => Promise<S3Credentials> | S3Credentials
      readonly fetchImpl?: typeof fetch | undefined
    }

export interface StorageConfig {
  readonly defaultDisk: string
  readonly signingKey?: string | undefined
  readonly disks: Readonly<Record<string, DiskDriverConfig>>
}

export interface PutOptions {
  readonly contentType?: string | undefined
  readonly cacheControl?: string | undefined
}

export const DEFAULT_SIGNED_UPLOAD_PATH = "/_effuse/storage/upload" as const
export const DEFAULT_SIGNED_UPLOAD_MAX_BYTES = 64 * 1024 * 1024

export interface TemporaryUrlOptions {
  readonly expiresIn: Duration.Input
  readonly responseContentDisposition?: string | undefined
}

export interface TemporaryUploadUrlOptions {
  readonly expiresIn: Duration.Input
  readonly contentType?: string | undefined
  readonly contentLength?: number | undefined
  readonly maxContentLength?: number | undefined
  readonly sha256Base64?: string | undefined
  readonly baseUrl?: string | undefined
}

export interface TemporaryUploadUrlReceipt {
  readonly url: string
  readonly method: "PUT"
  readonly headers: Readonly<Record<string, string>>
  readonly expiresAtIso: string
}

export interface SignedUploadRequestLike {
  readonly url: string
  readonly method: string
  readonly headers: Headers
  readonly rawBytes?: Uint8Array | undefined
  readonly arrayBuffer?: (() => Promise<ArrayBuffer>) | undefined
  readonly body?: ReadableStream<Uint8Array> | null | undefined
}

export interface HandleSignedUploadOptions {
  readonly maxBytes?: number | undefined
}

export interface StorageDiskApi {
  readonly name: string
  readonly putBytes: (
    key: string,
    bytes: Uint8Array,
    options?: PutOptions | undefined
  ) => Effect.Effect<void, StorageError>
  readonly putStream: (
    key: string,
    stream: Stream.Stream<Uint8Array, unknown>,
    options?: PutOptions | undefined
  ) => Effect.Effect<void, StorageError>
  readonly putFile: (
    prefix: string,
    file: UploadedFile,
    options?: PutOptions | undefined
  ) => Effect.Effect<string, StorageError>
  readonly getBytes: (key: string) => Effect.Effect<Uint8Array, StorageError>
  readonly exists: (key: string) => Effect.Effect<boolean, StorageError>
  readonly delete: (key: string) => Effect.Effect<void, StorageError>
  readonly temporaryUrl: (
    key: string,
    options: TemporaryUrlOptions
  ) => Effect.Effect<string, StorageError>
  readonly temporaryUploadUrl: (
    key: string,
    options: TemporaryUploadUrlOptions
  ) => Effect.Effect<TemporaryUploadUrlReceipt, StorageError>
  readonly handleSignedUploadRequest: (
    request: Request | SignedUploadRequestLike,
    options?: HandleSignedUploadOptions | undefined
  ) => Effect.Effect<globalThis.Response>
}

export interface StorageApi {
  readonly disk: (name?: string | undefined) => StorageDiskApi
  readonly putFile: (
    prefix: string,
    file: UploadedFile,
    options?: PutOptions | undefined
  ) => Effect.Effect<string, StorageError>
  readonly openInRoot: typeof openInRoot
  readonly handleSignedUploadRequest: (
    disk: StorageDiskApi,
    request: Request | SignedUploadRequestLike,
    options?: HandleSignedUploadOptions | undefined
  ) => Effect.Effect<globalThis.Response>
}

function hmacSha256Bytes(key: Uint8Array | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest()
}

function buildS3PresignedGetUrl(params: {
  readonly endpoint: string
  readonly bucket: string
  readonly region: string
  readonly key: string
  readonly creds: S3Credentials
  readonly nowMs: number
  readonly expiresSec: number
  readonly method?: "GET" | "DELETE" | undefined
  readonly responseContentDisposition?: string | undefined
}): string {
  const iso = new Date(params.nowMs).toISOString().replace(/[:-]|\.\d{3}/g, "")
  const dateStamp = iso.slice(0, 8)
  const baseEndpoint = params.endpoint.replace(/\/+$/, "")
  const url = new URL(`${baseEndpoint}/${encodeURIComponent(params.bucket)}/${params.key.split("/").map(encodeURIComponent).join("/")}`)
  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256")
  url.searchParams.set("X-Amz-Credential", `${params.creds.accessKeyId}/${credentialScope}`)
  url.searchParams.set("X-Amz-Date", iso)
  url.searchParams.set("X-Amz-Expires", String(Math.max(1, Math.min(604_800, Math.trunc(params.expiresSec)))))
  url.searchParams.set("X-Amz-SignedHeaders", "host")
  if (params.creds.sessionToken) {
    url.searchParams.set("X-Amz-Security-Token", params.creds.sessionToken)
  }
  if (params.responseContentDisposition) {
    url.searchParams.set("response-content-disposition", params.responseContentDisposition)
  }
  const sortedParams = [...url.searchParams.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
  )
  const canonicalQuery = sortedParams
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&")
  const canonicalRequest = [
    params.method ?? "GET",
    url.pathname,
    canonicalQuery,
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD"
  ].join("\n")
  const canonicalHash = crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex")
  const stringToSign = ["AWS4-HMAC-SHA256", iso, credentialScope, canonicalHash].join("\n")
  const kDate = hmacSha256Bytes(`AWS4${params.creds.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256Bytes(kDate, params.region)
  const kService = hmacSha256Bytes(kRegion, "s3")
  const kSigning = hmacSha256Bytes(kService, "aws4_request")
  const signature = hmacSha256Bytes(kSigning, stringToSign).toString("hex")
  url.searchParams.set("X-Amz-Signature", signature)
  return url.toString()
}

function rfc3986EncodeSegment(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function buildS3PresignedPutUrl(params: {
  readonly endpoint: string
  readonly bucket: string
  readonly region: string
  readonly key: string
  readonly creds: S3Credentials
  readonly nowMs: number
  readonly expiresSec: number
  readonly contentType?: string | undefined
  readonly contentLength?: number | undefined
  readonly sha256Base64?: string | undefined
}): { readonly url: string; readonly headers: Readonly<Record<string, string>> } {
  const iso = new Date(params.nowMs).toISOString().replace(/[:-]|\.\d{3}/g, "")
  const dateStamp = iso.slice(0, 8)
  const baseEndpoint = params.endpoint.replace(/\/+$/, "")
  const encodedBucket = rfc3986EncodeSegment(params.bucket)
  const encodedKey = params.key.split("/").map(rfc3986EncodeSegment).join("/")
  const url = new URL(`${baseEndpoint}/${encodedBucket}/${encodedKey}`)

  const signedHeaderMap = new Map<string, string>([["host", url.host]])
  const requiredClientHeaders: Record<string, string> = {}

  if (params.contentType !== undefined && params.contentType.trim().length > 0) {
    const cleanCt = params.contentType.trim()
    signedHeaderMap.set("content-type", cleanCt)
    requiredClientHeaders["content-type"] = cleanCt
  }
  if (
    params.contentLength !== undefined &&
    Number.isInteger(params.contentLength) &&
    params.contentLength >= 0
  ) {
    const lenStr = String(params.contentLength)
    signedHeaderMap.set("content-length", lenStr)
    requiredClientHeaders["content-length"] = lenStr
  }
  if (params.sha256Base64 !== undefined && params.sha256Base64.trim().length > 0) {
    const cleanSha = params.sha256Base64.trim()
    signedHeaderMap.set("x-amz-checksum-sha256", cleanSha)
    requiredClientHeaders["x-amz-checksum-sha256"] = cleanSha
  }

  const sortedSignedHeaderKeys = [...signedHeaderMap.keys()].sort()
  const signedHeadersList = sortedSignedHeaderKeys.join(";")
  const canonicalHeaders = sortedSignedHeaderKeys
    .map((k) => `${k}:${(signedHeaderMap.get(k) ?? "").replace(/\s+/g, " ")}\n`)
    .join("")

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256")
  url.searchParams.set("X-Amz-Credential", `${params.creds.accessKeyId}/${credentialScope}`)
  url.searchParams.set("X-Amz-Date", iso)
  url.searchParams.set(
    "X-Amz-Expires",
    String(Math.max(1, Math.min(604_800, Math.trunc(params.expiresSec))))
  )
  url.searchParams.set("X-Amz-SignedHeaders", signedHeadersList)
  if (params.creds.sessionToken) {
    url.searchParams.set("X-Amz-Security-Token", params.creds.sessionToken)
  }

  const sortedParams = [...url.searchParams.entries()]
    .map(([k, v]) => [rfc3986EncodeSegment(k), rfc3986EncodeSegment(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  const canonicalQuery = sortedParams.map(([k, v]) => `${k}=${v}`).join("&")

  const canonicalRequest = [
    "PUT",
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersList,
    "UNSIGNED-PAYLOAD"
  ].join("\n")

  const canonicalHash = crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex")
  const stringToSign = ["AWS4-HMAC-SHA256", iso, credentialScope, canonicalHash].join("\n")
  const kDate = hmacSha256Bytes(`AWS4${params.creds.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256Bytes(kDate, params.region)
  const kService = hmacSha256Bytes(kRegion, "s3")
  const kSigning = hmacSha256Bytes(kService, "aws4_request")
  const signature = hmacSha256Bytes(kSigning, stringToSign).toString("hex")
  url.searchParams.set("X-Amz-Signature", signature)

  return {
    url: url.toString(),
    headers: requiredClientHeaders
  }
}

function computeLocalUploadHmacHex(
  signingKey: string,
  payload: {
    readonly disk: string
    readonly key: string
    readonly expiresAtMs: number
    readonly contentType: string
    readonly contentLength: string
    readonly maxBytes: string
    readonly sha256Base64: string
  }
): string {
  const canonical = [
    "EFFUSE-UPLOAD-PUT-V1",
    payload.disk,
    payload.key,
    String(payload.expiresAtMs),
    payload.contentType,
    payload.contentLength,
    payload.maxBytes,
    payload.sha256Base64
  ].join("\n")
  return crypto.createHmac("sha256", signingKey).update(canonical, "utf8").digest("hex")
}

async function readBoundedUploadBytes(
  req: Request | SignedUploadRequestLike,
  maxBytes: number
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly status: 400 | 413; readonly message: string }
> {
  if ("rawBytes" in req && req.rawBytes instanceof Uint8Array) {
    if (req.rawBytes.byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        message: `Upload payload (${req.rawBytes.byteLength} bytes) exceeds maximum (${maxBytes} bytes).`
      }
    }
    return { ok: true, bytes: req.rawBytes }
  }

  const stream = req.body
  if (stream && typeof stream.getReader === "function") {
    const reader = stream.getReader()
    const chunks: Array<Uint8Array> = []
    let total = 0
    try {
      while (true) {
        const step = await reader.read()
        if (step.done) break
        const chunk = step.value
        total += chunk.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          return {
            ok: false,
            status: 413,
            message: `Upload payload exceeds maximum (${maxBytes} bytes).`
          }
        }
        chunks.push(chunk)
      }
    } catch {
      return { ok: false, status: 400, message: "Failed reading upload body stream." }
    }
    const merged = new Uint8Array(total)
    let off = 0
    for (const c of chunks) {
      merged.set(c, off)
      off += c.byteLength
    }
    return { ok: true, bytes: merged }
  }

  if (typeof req.arrayBuffer === "function") {
    const ab = await req.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        message: `Upload payload (${ab.byteLength} bytes) exceeds maximum (${maxBytes} bytes).`
      }
    }
    return { ok: true, bytes: new Uint8Array(ab) }
  }

  return { ok: true, bytes: new Uint8Array(0) }
}

function jsonUploadError(
  status: number,
  code: string,
  message: string,
  extra?: Readonly<Record<string, string>>
): globalThis.Response {
  return new globalThis.Response(JSON.stringify({ ok: false, code, error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...(extra ?? {})
    }
  })
}

function createDiskInstance(
  diskName: string,
  cfg: DiskDriverConfig,
  fallbackSigningKey: string
): StorageDiskApi {
  const memoryMap = new Map<string, Uint8Array>()

  const emitTelemetry = (action: string, assetPath: string) =>
    Effect.gen(function* () {
      const telOpt = yield* Effect.serviceOption(Telemetry)
      if (Option.isSome(telOpt)) {
        yield* telOpt.value.emit({
          event: "storage.operation",
          store: cfg.driver,
          action,
          asset: assetPath
        })
      }
    })

  const validateSegments = (key: string): Effect.Effect<ReadonlyArray<string>, StorageError> => {
    const segs = parseSafeRelativeSegments(key)
    if (segs === null) {
      return Effect.fail(
        new StorageError({
          code: "invalid_path",
          path: key,
          message: `Invalid storage key "${key}".`
        })
      )
    }
    return Effect.succeed(segs)
  }

  const putBytes: StorageDiskApi["putBytes"] = Effect.fn("StorageDisk.putBytes")(function* (
    key,
    bytes,
    options
  ) {
    const segs = yield* validateSegments(key)
    const normalizedKey = segs.join("/")
    if (cfg.driver === "memory") {
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      memoryMap.set(normalizedKey, copy)
      yield* emitTelemetry("put", normalizedKey)
      return
    }
    if (cfg.driver === "local") {
      yield* Effect.try({
        try: () => writeInRootSync(cfg.root, segs, bytes),
        catch: (cause) =>
          cause instanceof StorageError
            ? cause
            : isErrnoSymlinkLoop(cause)
              ? new StorageError({
                  code: "symlink_escaped",
                  path: normalizedKey,
                  message: "O_NOFOLLOW rejected symbolic link during write.",
                  cause
                })
              : new StorageError({
                  code: "io_error",
                  path: normalizedKey,
                  message: "Failed writing local storage file.",
                  cause
                })
      })
      yield* emitTelemetry("put", normalizedKey)
      return
    }
    const fetchFn = cfg.fetchImpl ?? globalThis.fetch
    const endpoint = (cfg.endpoint ?? `https://s3.${cfg.region}.amazonaws.com`).replace(/\/+$/, "")
    const nowMs = yield* Clock.currentTimeMillis
    const creds = yield* Effect.tryPromise({
      try: async () => await cfg.credentialsProvider(),
      catch: (cause) =>
        new StorageError({
          code: "io_error",
          path: normalizedKey,
          message: "Failed acquiring S3 credentials.",
          cause
        })
    })
    const bodyCopy = new Uint8Array(bytes.byteLength)
    bodyCopy.set(bytes)
    const contentType = options?.contentType ?? contentTypeForFilename(normalizedKey)
    const presigned = buildS3PresignedPutUrl({
      endpoint,
      bucket: cfg.bucket,
      region: cfg.region,
      key: normalizedKey,
      creds,
      nowMs,
      expiresSec: 300,
      contentType,
      contentLength: bodyCopy.byteLength
    })
    yield* Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(presigned.url, {
          method: "PUT",
          headers: {
            ...presigned.headers,
            ...(options?.cacheControl !== undefined ? { "Cache-Control": options.cacheControl } : {})
          },
          body: bodyCopy
        })
        if (!res.ok) {
          throw new Error(`S3 PUT status=${res.status}`)
        }
      },
      catch: (cause) =>
        new StorageError({
          code: "io_error",
          path: normalizedKey,
          message: "S3 object upload failed.",
          cause
        })
    })
    yield* emitTelemetry("put", normalizedKey)
  })

  const putStream: StorageDiskApi["putStream"] = Effect.fn("StorageDisk.putStream")(function* (
    key,
    stream,
    options
  ) {
    const chunks: Array<Uint8Array> = []
    let total = 0
    yield* Stream.runForEach(stream, (chunk) =>
      Effect.sync(() => {
        chunks.push(chunk)
        total += chunk.byteLength
      })
    ).pipe(
      Effect.mapError(
        (cause) =>
          new StorageError({
            code: "io_error",
            path: key,
            message: "Failed consuming storage byte stream.",
            cause
          })
      )
    )
    const combined = new Uint8Array(total)
    let offset = 0
    for (const c of chunks) {
      combined.set(c, offset)
      offset += c.byteLength
    }
    yield* putBytes(key, combined, options)
  })

  const putFile: StorageDiskApi["putFile"] = Effect.fn("StorageDisk.putFile")(function* (
    prefix,
    file,
    options
  ) {
    const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "")
    const ext = path.extname(sanitizeClientFilename(file.clientFilename)).toLowerCase()
    const safeExt = /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ""
    const storedKey =
      cleanPrefix.length > 0
        ? `${cleanPrefix}/${file.sha256.slice(0, 32)}${safeExt}`
        : `${file.sha256.slice(0, 32)}${safeExt}`
    yield* putBytes(storedKey, file.bytes, {
      contentType: options?.contentType ?? file.detectedMimeType,
      cacheControl: options?.cacheControl
    })
    return storedKey
  })

  const getBytes: StorageDiskApi["getBytes"] = Effect.fn("StorageDisk.getBytes")(function* (key) {
    const segs = yield* validateSegments(key)
    const normalizedKey = segs.join("/")
    if (cfg.driver === "memory") {
      const found = memoryMap.get(normalizedKey)
      if (!found) {
        return yield* new StorageError({
          code: "not_found",
          path: normalizedKey,
          message: `Object "${normalizedKey}" not found in memory disk "${diskName}".`
        })
      }
      yield* emitTelemetry("get", normalizedKey)
      const copy = new Uint8Array(found.byteLength)
      copy.set(found)
      return copy
    }
    if (cfg.driver === "local") {
      const opened = yield* openInRoot(cfg.root, normalizedKey)
      yield* emitTelemetry("get", normalizedKey)
      return opened.bytes
    }
    const fetchFn = cfg.fetchImpl ?? globalThis.fetch
    const endpoint = (cfg.endpoint ?? `https://s3.${cfg.region}.amazonaws.com`).replace(/\/+$/, "")
    const nowMs = yield* Clock.currentTimeMillis
    const creds = yield* Effect.tryPromise({
      try: async () => await cfg.credentialsProvider(),
      catch: (cause) =>
        new StorageError({
          code: "io_error",
          path: normalizedKey,
          message: "Failed acquiring S3 credentials.",
          cause
        })
    })
    const presignedUrl = buildS3PresignedGetUrl({
      endpoint,
      bucket: cfg.bucket,
      region: cfg.region,
      key: normalizedKey,
      creds,
      nowMs,
      expiresSec: 300
    })
    const bytes = yield* Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(presignedUrl, { method: "GET" })
        if (res.status === 404) {
          throw new StorageError({
            code: "not_found",
            path: normalizedKey,
            message: "S3 object not found."
          })
        }
        if (!res.ok) {
          throw new StorageError({
            code: "io_error",
            path: normalizedKey,
            message: `S3 GET status=${res.status}`
          })
        }
        return new Uint8Array(await res.arrayBuffer())
      },
      catch: (cause) =>
        cause instanceof StorageError
          ? cause
          : new StorageError({
              code: "io_error",
              path: normalizedKey,
              message: "S3 object fetch failed.",
              cause
            })
    })
    yield* emitTelemetry("get", normalizedKey)
    return bytes
  })

  const exists: StorageDiskApi["exists"] = Effect.fn("StorageDisk.exists")(function* (key) {
    const res = yield* Effect.result(getBytes(key))
    if (Result.isSuccess(res)) return true
    if (res.failure.code === "not_found") return false
    return yield* res.failure
  })

  const deleteObj: StorageDiskApi["delete"] = Effect.fn("StorageDisk.delete")(function* (key) {
    const segs = yield* validateSegments(key)
    const normalizedKey = segs.join("/")
    if (cfg.driver === "memory") {
      memoryMap.delete(normalizedKey)
      yield* emitTelemetry("delete", normalizedKey)
      return
    }
    if (cfg.driver === "local") {
      yield* Effect.try({
        try: () => {
          const openedCheck = fs.realpathSync(cfg.root)
          const target = path.join(openedCheck, ...segs)
          if (fs.existsSync(target)) {
            const st = fs.lstatSync(target)
            if (st.isSymbolicLink()) {
              throw new StorageError({
                code: "symlink_escaped",
                path: normalizedKey,
                message: "Refusing to unlink symbolic link."
              })
            }
            fs.unlinkSync(target)
          }
        },
        catch: (cause) =>
          cause instanceof StorageError
            ? cause
            : new StorageError({
                code: "io_error",
                path: normalizedKey,
                message: "Failed deleting local storage object.",
                cause
              })
      })
      yield* emitTelemetry("delete", normalizedKey)
      return
    }
    const fetchFn = cfg.fetchImpl ?? globalThis.fetch
    const endpoint = (cfg.endpoint ?? `https://s3.${cfg.region}.amazonaws.com`).replace(/\/+$/, "")
    const nowMs = yield* Clock.currentTimeMillis
    const creds = yield* Effect.tryPromise({
      try: async () => await cfg.credentialsProvider(),
      catch: (cause) =>
        new StorageError({
          code: "io_error",
          path: normalizedKey,
          message: "Failed acquiring S3 credentials.",
          cause
        })
    })
    const presignedUrl = buildS3PresignedGetUrl({
      endpoint,
      bucket: cfg.bucket,
      region: cfg.region,
      key: normalizedKey,
      creds,
      nowMs,
      expiresSec: 300,
      method: "DELETE"
    })
    yield* Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(presignedUrl, { method: "DELETE" })
        if (!res.ok && res.status !== 404) {
          throw new Error(`S3 DELETE status=${res.status}`)
        }
      },
      catch: (cause) =>
        new StorageError({
          code: "io_error",
          path: normalizedKey,
          message: "S3 object delete failed.",
          cause
        })
    })
    yield* emitTelemetry("delete", normalizedKey)
  })

  const temporaryUrl: StorageDiskApi["temporaryUrl"] = Effect.fn("StorageDisk.temporaryUrl")(
    function* (key, options) {
      const segs = yield* validateSegments(key)
      const normalizedKey = segs.join("/")
      const nowMs = yield* Clock.currentTimeMillis
      const ttlMs = Math.max(1_000, Duration.toMillis(Duration.fromInputUnsafe(options.expiresIn)))

      if (cfg.driver === "s3") {
        const creds = yield* Effect.tryPromise({
          try: async () => await cfg.credentialsProvider(),
          catch: (cause) =>
            new StorageError({
              code: "io_error",
              path: normalizedKey,
              message: "Failed acquiring S3 credentials for presigned URL.",
              cause
            })
        })
        const endpoint = cfg.endpoint ?? `https://s3.${cfg.region}.amazonaws.com`
        const presigned = buildS3PresignedGetUrl({
          endpoint,
          bucket: cfg.bucket,
          region: cfg.region,
          key: normalizedKey,
          creds,
          nowMs,
          expiresSec: Math.ceil(ttlMs / 1_000),
          responseContentDisposition: options.responseContentDisposition
        })
        yield* emitTelemetry("temporary_url", normalizedKey)
        return presigned
      }

      const prefix = (cfg.publicUrlPrefix ?? "/storage").replace(/\/+$/, "")
      const expiresAt = nowMs + ttlMs
      const url = new URL(`http://localhost${prefix}/${segs.map(encodeURIComponent).join("/")}`)
      url.searchParams.set("expires", String(expiresAt))
      if (options.responseContentDisposition) {
        url.searchParams.set("disposition", options.responseContentDisposition)
      }
      const signingKey = cfg.signingKey ?? fallbackSigningKey
      const sig = crypto
        .createHmac("sha256", signingKey)
        .update(`${url.pathname}?${url.searchParams.toString()}`, "utf8")
        .digest("hex")
      url.searchParams.set("signature", sig)
      yield* emitTelemetry("temporary_url", normalizedKey)
      return `${url.pathname}?${url.searchParams.toString()}`
    }
  )

  const temporaryUploadUrl: StorageDiskApi["temporaryUploadUrl"] = Effect.fn(
    "StorageDisk.temporaryUploadUrl"
  )(function* (key, options) {
    const segs = yield* validateSegments(key)
    const normalizedKey = segs.join("/")
    const nowMs = yield* Clock.currentTimeMillis
    const ttlMs = Math.max(1_000, Duration.toMillis(Duration.fromInputUnsafe(options.expiresIn)))
    const expiresAtMs = nowMs + ttlMs
    const expiresAtIso = new Date(expiresAtMs).toISOString()

    if (cfg.driver === "s3") {
      const creds = yield* Effect.tryPromise({
        try: async () => await cfg.credentialsProvider(),
        catch: (cause) =>
          new StorageError({
            code: "io_error",
            path: normalizedKey,
            message: "Failed acquiring S3 credentials for presigned PUT URL.",
            cause
          })
      })
      const endpoint = cfg.endpoint ?? `https://s3.${cfg.region}.amazonaws.com`
      const presigned = buildS3PresignedPutUrl({
        endpoint,
        bucket: cfg.bucket,
        region: cfg.region,
        key: normalizedKey,
        creds,
        nowMs,
        expiresSec: Math.ceil(ttlMs / 1_000),
        contentType: options.contentType,
        contentLength: options.contentLength,
        sha256Base64: options.sha256Base64
      })
      yield* emitTelemetry("temporary_upload_url", normalizedKey)
      return {
        url: presigned.url,
        method: "PUT" as const,
        headers: presigned.headers,
        expiresAtIso
      }
    }

    const signingKey = cfg.signingKey ?? fallbackSigningKey
    const contentType = options.contentType?.trim() ?? ""
    const contentLength =
      options.contentLength !== undefined &&
      Number.isInteger(options.contentLength) &&
      options.contentLength >= 0
        ? String(options.contentLength)
        : ""
    const maxBytes =
      options.maxContentLength !== undefined &&
      Number.isInteger(options.maxContentLength) &&
      options.maxContentLength > 0
        ? String(options.maxContentLength)
        : ""
    const sha256Base64 = options.sha256Base64?.trim() ?? ""

    const sig = computeLocalUploadHmacHex(signingKey, {
      disk: diskName,
      key: normalizedKey,
      expiresAtMs,
      contentType,
      contentLength,
      maxBytes,
      sha256Base64
    })

    const search = new URLSearchParams()
    search.set("disk", diskName)
    search.set("key", normalizedKey)
    search.set("expires", String(expiresAtMs))
    if (contentType.length > 0) search.set("ct", contentType)
    if (contentLength.length > 0) search.set("cl", contentLength)
    if (maxBytes.length > 0) search.set("maxBytes", maxBytes)
    if (sha256Base64.length > 0) search.set("sha256", sha256Base64)
    search.set("signature", sig)

    const uploadPath = DEFAULT_SIGNED_UPLOAD_PATH
    const relativeTarget = `${uploadPath}?${search.toString()}`
    const finalUrl =
      options.baseUrl && options.baseUrl.trim().length > 0
        ? `${options.baseUrl.trim().replace(/\/+$/, "")}${relativeTarget}`
        : relativeTarget

    const headers: Record<string, string> = {}
    if (contentType.length > 0) headers["content-type"] = contentType
    if (contentLength.length > 0) headers["content-length"] = contentLength
    if (sha256Base64.length > 0) headers["x-amz-checksum-sha256"] = sha256Base64

    yield* emitTelemetry("temporary_upload_url", normalizedKey)
    return {
      url: finalUrl,
      method: "PUT" as const,
      headers,
      expiresAtIso
    }
  })

  const handleSignedUploadRequest: StorageDiskApi["handleSignedUploadRequest"] = Effect.fn(
    "StorageDisk.handleSignedUploadRequest"
  )(function* (request, options) {
    const method = (request.method ?? "").toUpperCase()
    if (method !== "PUT") {
      return jsonUploadError(405, "method_not_allowed", "Signed uploads require HTTP PUT.", {
        Allow: "PUT"
      })
    }
    if (cfg.driver === "s3") {
      return jsonUploadError(
        400,
        "unsupported_driver",
        "S3 disks upload directly to the presigned object storage URL."
      )
    }

    let parsedUrl: URL
    try {
      parsedUrl = new URL(request.url, "http://localhost")
    } catch {
      return jsonUploadError(400, "invalid_url", "Malformed upload request URL.")
    }

    const tokenDisk = parsedUrl.searchParams.get("disk") ?? ""
    const rawKey = parsedUrl.searchParams.get("key") ?? ""
    const rawExpires = parsedUrl.searchParams.get("expires") ?? ""
    const expectedCt = parsedUrl.searchParams.get("ct") ?? ""
    const expectedCl = parsedUrl.searchParams.get("cl") ?? ""
    const signedMaxBytes = parsedUrl.searchParams.get("maxBytes") ?? ""
    const expectedSha256B64 = parsedUrl.searchParams.get("sha256") ?? ""
    const providedSig = parsedUrl.searchParams.get("signature") ?? ""

    if (tokenDisk !== diskName) {
      return jsonUploadError(403, "signature_invalid", "Signed upload token disk mismatch.")
    }

    const segs = parseSafeRelativeSegments(rawKey)
    if (segs === null) {
      return jsonUploadError(400, "invalid_path", "Invalid or unsafe storage object key.")
    }
    const normalizedKey = segs.join("/")

    const expiresAtMs = Number(rawExpires)
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
      return jsonUploadError(400, "invalid_expiry", "Malformed upload token expiration.")
    }

    const signingKey = cfg.signingKey ?? fallbackSigningKey
    const expectedSig = computeLocalUploadHmacHex(signingKey, {
      disk: diskName,
      key: normalizedKey,
      expiresAtMs,
      contentType: expectedCt,
      contentLength: expectedCl,
      maxBytes: signedMaxBytes,
      sha256Base64: expectedSha256B64
    })

    const providedBuf = Buffer.from(providedSig, "utf8")
    const expectedBuf = Buffer.from(expectedSig, "utf8")
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return jsonUploadError(403, "signature_invalid", "Invalid HMAC upload signature.")
    }

    const nowMs = yield* Clock.currentTimeMillis
    if (nowMs > expiresAtMs) {
      return jsonUploadError(403, "expired", "Signed upload URL has expired.")
    }

    if (expectedCt.length > 0) {
      const actualCt = (request.headers.get("content-type") ?? "").trim()
      if (actualCt.toLowerCase() !== expectedCt.toLowerCase()) {
        return jsonUploadError(
          415,
          "mime_rejected",
          `Upload Content-Type "${actualCt}" does not match signed "${expectedCt}".`
        )
      }
    }

    const hardMaxBytes = Math.min(
      options?.maxBytes ?? DEFAULT_SIGNED_UPLOAD_MAX_BYTES,
      signedMaxBytes.length > 0 ? Math.max(1, Number(signedMaxBytes)) : DEFAULT_SIGNED_UPLOAD_MAX_BYTES,
      expectedCl.length > 0 ? Math.max(0, Number(expectedCl)) : DEFAULT_SIGNED_UPLOAD_MAX_BYTES
    )

    const declaredLenHdr = request.headers.get("content-length")
    if (declaredLenHdr !== null) {
      const declaredLen = Number(declaredLenHdr)
      if (Number.isFinite(declaredLen) && declaredLen > hardMaxBytes) {
        return jsonUploadError(
          413,
          "size_exceeded",
          `Declared Content-Length (${declaredLen}) exceeds upload limit (${hardMaxBytes}).`
        )
      }
    }

    const bodyRead = yield* Effect.promise(() => readBoundedUploadBytes(request, hardMaxBytes))
    if (!bodyRead.ok) {
      return jsonUploadError(
        bodyRead.status,
        bodyRead.status === 413 ? "size_exceeded" : "io_error",
        bodyRead.message
      )
    }

    const bytes = bodyRead.bytes
    if (expectedCl.length > 0 && bytes.byteLength !== Number(expectedCl)) {
      return jsonUploadError(
        400,
        "size_exceeded",
        `Uploaded byte length (${bytes.byteLength}) does not match signed Content-Length (${expectedCl}).`
      )
    }

    const sha256Buf = crypto.createHash("sha256").update(bytes).digest()
    if (expectedSha256B64.length > 0 && sha256Buf.toString("base64") !== expectedSha256B64) {
      return jsonUploadError(422, "checksum_mismatch", "Uploaded payload SHA-256 checksum mismatch.")
    }

    const writeRes = yield* Effect.result(
      putBytes(normalizedKey, bytes, {
        ...(expectedCt.length > 0
          ? { contentType: expectedCt }
          : request.headers.get("content-type")
            ? { contentType: request.headers.get("content-type")! }
            : {})
      })
    )

    if (Result.isFailure(writeRes)) {
      const err = writeRes.failure
      const status =
        err.code === "symlink_escaped"
          ? 403
          : err.code === "invalid_path"
            ? 400
            : err.code === "size_exceeded"
              ? 413
              : 500
      return jsonUploadError(status, err.code, err.message)
    }

    return new globalThis.Response(
      JSON.stringify({
        ok: true,
        disk: diskName,
        key: normalizedKey,
        byteLength: bytes.byteLength,
        sha256: sha256Buf.toString("hex")
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff"
        }
      }
    )
  })

  return {
    name: diskName,
    putBytes,
    putStream,
    putFile,
    getBytes,
    exists,
    delete: deleteObj,
    temporaryUrl,
    temporaryUploadUrl,
    handleSignedUploadRequest
  }
}

export class Storage extends Context.Service<Storage, StorageApi>()(
  "@openagentsinc/server-core/server/Storage"
) {
  static readonly handleSignedUploadRequest = (
    disk: StorageDiskApi,
    request: Request | SignedUploadRequestLike,
    options?: HandleSignedUploadOptions | undefined
  ): Effect.Effect<globalThis.Response> => disk.handleSignedUploadRequest(request, options)

  static readonly layer = (config: StorageConfig): Layer.Layer<Storage> =>
    Layer.sync(Storage, () => {
      const signingKey = config.signingKey ?? "effuse-dev-storage-signing-key-32b"
      const built = new Map<string, StorageDiskApi>()
      for (const [name, diskCfg] of Object.entries(config.disks)) {
        built.set(name, createDiskInstance(name, diskCfg, signingKey))
      }
      const resolveDisk = (name?: string): StorageDiskApi => {
        const target = name ?? config.defaultDisk
        const found = built.get(target)
        if (found) return found
        const fallback = createDiskInstance(target, { driver: "memory" }, signingKey)
        built.set(target, fallback)
        return fallback
      }
      return Storage.of({
        disk: resolveDisk,
        putFile: (prefix, file, options) => resolveDisk().putFile(prefix, file, options),
        openInRoot,
        handleSignedUploadRequest: (disk, request, options) =>
          disk.handleSignedUploadRequest(request, options)
      })
    })

  static readonly memoryDiskLayer = (
    diskNames: ReadonlyArray<string> = ["private", "publicAssets", "artifacts"]
  ): Layer.Layer<Storage> => {
    const disks: Record<string, DiskDriverConfig> = {}
    for (const name of diskNames) {
      disks[name] = { driver: "memory" }
    }
    const defaultDisk = diskNames[0] ?? "private"
    return Storage.layer({ defaultDisk, disks })
  }
}
