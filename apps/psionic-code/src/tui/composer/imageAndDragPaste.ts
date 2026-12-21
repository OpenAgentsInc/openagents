/**
 * Multi-format clipboard image attachments, downsampling, drag-and-drop path unescaping,
 * and unified `handleComposerPaste` pipeline.
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { ChatImageAttachment } from "../../chat/provider.ts"
import {
  findComposerPillSpans,
  type PasteRegistry,
  type StoredPasteEntry
} from "./pillsAndPasteRegistry.ts"

const execFileAsync = promisify(execFile)

// ============================================================================
// 2. Multi-Format Clipboard Image Attachments, Downsampling & Drag-and-Drop
// ============================================================================

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MiB
export const MAX_IMAGE_DIMENSION = 2_000 // 2000px max edge

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

export interface RawClipboardImage {
  readonly mediaType: string
  readonly data: Uint8Array
  readonly source?: string | undefined
  readonly sourcePath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly downsampled?: boolean | undefined
}

export type ClipboardImageReader = () => Promise<RawClipboardImage | undefined>

export type ImageResizer = (
  input: RawClipboardImage,
  limits: { readonly maxBytes: number; readonly maxDimension: number }
) => Promise<RawClipboardImage | undefined>

export interface ComposerImageAttachment {
  readonly id: number
  readonly token: string
  readonly mediaType: string
  readonly dataBase64: string
  readonly byteLength: number
  readonly source: string
  readonly sourcePath?: string | undefined
  readonly cachedPath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly downsampled?: boolean | undefined
}

const IMAGE_CACHE_DIR_NAME = "image-cache"
const MAX_STORED_IMAGE_PATHS = 200

function sanitizeSessionCacheSegment(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96)
  return cleaned.length > 0 ? cleaned : "default"
}

export function resolveImageCacheRootDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", IMAGE_CACHE_DIR_NAME)
}

export function resolveImageCacheDir(
  sessionId: string,
  homeDir: string = os.homedir()
): string {
  return path.join(resolveImageCacheRootDir(homeDir), sanitizeSessionCacheSegment(sessionId))
}

function imageMediaTypeToExt(mediaType: string): string {
  const lower = mediaType.toLowerCase()
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg"
  if (lower.includes("gif")) return "gif"
  if (lower.includes("webp")) return "webp"
  if (lower.includes("bmp")) return "bmp"
  return "png"
}

/**
 * Persists an image attachment under `~/.openagents/psionic-code/image-cache/<sessionId>/<id>.<ext>`
 * with `0o600` permissions so both OSC-8 hyperlinks and model CLI tools can access it on disk.
 */
export function persistImageToSessionCache(
  id: number,
  bytes: Uint8Array,
  mediaType: string,
  sessionId: string,
  options?: { readonly homeDir?: string | undefined; readonly cacheDir?: string | undefined }
): string | undefined {
  const dir = options?.cacheDir ?? resolveImageCacheDir(sessionId, options?.homeDir)
  const filePath = path.join(dir, `${id}.${imageMediaTypeToExt(mediaType)}`)
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(filePath, bytes, { mode: 0o600 })
    return filePath
  } catch {
    return undefined
  }
}

/**
 * Best-effort cleanup of old session directories under `image-cache/`, keeping only
 * `currentSessionId`.
 */
export async function cleanupOldImageCaches(
  currentSessionId: string,
  homeDir: string = os.homedir()
): Promise<number> {
  const rootDir = resolveImageCacheRootDir(homeDir)
  const keepName = sanitizeSessionCacheSegment(currentSessionId)
  let removed = 0
  try {
    const entries = await fs.promises.readdir(rootDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === keepName) continue
      try {
        await fs.promises.rm(path.join(rootDir, entry.name), { recursive: true, force: true })
        removed += 1
      } catch {
        // ignore per-directory cleanup errors
      }
    }
  } catch {
    // rootDir does not exist yet
  }
  return removed
}

export type PasteImageResult =
  | { readonly ok: true; readonly attachment: ComposerImageAttachment }
  | { readonly ok: false; readonly reason: string }

const IMAGE_TOKEN_REGEX = /\[Image #(\d+)\]/g

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"])

/**
 * Inspects leading magic bytes to identify PNG, JPEG, GIF, WebP, or BMP images.
 */
export function detectImageMediaType(bytes: Uint8Array): string | undefined {
  if (bytes.length < 4) return undefined
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png"
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 12 &&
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
  // BMP: "BM"
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp"
  }
  return undefined
}

/**
 * Pure-JS header parser extracting pixel dimensions for PNG, JPEG, GIF, WebP, and BMP
 * without native dependencies.
 */
export function getImageDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  const mediaType = detectImageMediaType(bytes)
  if (!mediaType) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (mediaType === "image/png") {
    if (bytes.length < 24) return undefined
    // IHDR chunk starts at byte 12 ("IHDR")
    if (
      bytes[12] !== 0x49 ||
      bytes[13] !== 0x48 ||
      bytes[14] !== 0x44 ||
      bytes[15] !== 0x52
    ) {
      return undefined
    }
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  if (mediaType === "image/gif") {
    if (bytes.length < 10) return undefined
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  if (mediaType === "image/bmp") {
    if (bytes.length < 26) return undefined
    const width = Math.abs(view.getInt32(18, true))
    const height = Math.abs(view.getInt32(22, true))
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  if (mediaType === "image/jpeg") {
    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]!
      if (marker === 0xd9 || marker === 0xda) break // EOI / SOS
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        offset += 2
        continue
      }
      if (offset + 4 > bytes.length) break
      const segLen = view.getUint16(offset + 2, false)
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && offset + 9 <= bytes.length) {
        const height = view.getUint16(offset + 5, false)
        const width = view.getUint16(offset + 7, false)
        return width > 0 && height > 0 ? { width, height } : undefined
      }
      if (segLen < 2) break
      offset += 2 + segLen
    }
    return undefined
  }

  if (mediaType === "image/webp") {
    if (bytes.length < 30) return undefined
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    if (chunk === "VP8 " && bytes.length >= 30) {
      const width = view.getUint16(26, true) & 0x3fff
      const height = view.getUint16(28, true) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const bits = view.getUint32(21, true)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    return undefined
  }

  return undefined
}

async function defaultPlatformImageResizer(
  input: RawClipboardImage,
  limits: { readonly maxBytes: number; readonly maxDimension: number }
): Promise<RawClipboardImage | undefined> {
  const ext =
    input.mediaType === "image/jpeg"
      ? ".jpg"
      : input.mediaType === "image/gif"
        ? ".gif"
        : input.mediaType === "image/webp"
          ? ".webp"
          : input.mediaType === "image/bmp"
            ? ".bmp"
            : ".png"
  const token = crypto.randomBytes(6).toString("hex")
  const inFile = path.join(os.tmpdir(), `psionic-img-in-${token}${ext}`)
  const outFile = path.join(os.tmpdir(), `psionic-img-out-${token}.jpg`)
  try {
    await fs.promises.writeFile(inFile, input.data)
    if (process.platform === "darwin") {
      await execFileAsync(
        "sips",
        [
          "-Z",
          String(limits.maxDimension),
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "82",
          inFile,
          "--out",
          outFile
        ],
        { timeout: 8_000 }
      )
    } else {
      let converted = false
      for (const [cmd, args] of [
        [
          "magick",
          [inFile, "-resize", `${limits.maxDimension}x${limits.maxDimension}>`, "-quality", "82", outFile]
        ],
        [
          "convert",
          [inFile, "-resize", `${limits.maxDimension}x${limits.maxDimension}>`, "-quality", "82", outFile]
        ]
      ] as const) {
        try {
          await execFileAsync(cmd, [...args], { timeout: 8_000 })
          converted = true
          break
        } catch {
          // try next image tool
        }
      }
      if (!converted) return undefined
    }
    if (!fs.existsSync(outFile)) return undefined
    const buf = await fs.promises.readFile(outFile)
    if (buf.length === 0) return undefined
    const outBytes = new Uint8Array(buf)
    const dims = getImageDimensions(outBytes)
    return {
      mediaType: "image/jpeg",
      data: outBytes,
      source: input.source,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      downsampled: true
    }
  } catch {
    return undefined
  } finally {
    for (const f of [inFile, outFile]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f)
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

/**
 * Downsamples images exceeding `maxBytes` (default 5 MiB) or `maxDimension`
 * (default 2000px) and converts BMP into PNG/JPEG for multimodal model compatibility.
 */
export async function downsampleImageIfNeeded(
  raw: RawClipboardImage,
  options: {
    readonly maxBytes?: number | undefined
    readonly maxDimension?: number | undefined
    readonly resizer?: ImageResizer | undefined
  } = {}
): Promise<RawClipboardImage> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES
  const maxDimension = options.maxDimension ?? MAX_IMAGE_DIMENSION
  const detectedType = detectImageMediaType(raw.data) ?? raw.mediaType ?? "image/png"
  const dims =
    raw.width !== undefined && raw.height !== undefined
      ? { width: raw.width, height: raw.height }
      : getImageDimensions(raw.data)

  const exceedsBytes = raw.data.byteLength > maxBytes
  const exceedsDims =
    dims !== undefined && (dims.width > maxDimension || dims.height > maxDimension)
  const needsFormatConvert = detectedType === "image/bmp"

  if (!exceedsBytes && !exceedsDims && !needsFormatConvert) {
    return {
      ...raw,
      mediaType: detectedType,
      ...(dims ? { width: dims.width, height: dims.height } : {})
    }
  }

  const resizer = options.resizer ?? defaultPlatformImageResizer
  const resized = await resizer(
    {
      ...raw,
      mediaType: detectedType,
      ...(dims ? { width: dims.width, height: dims.height } : {})
    },
    { maxBytes, maxDimension }
  )
  if (resized && resized.data.byteLength > 0) {
    const outDims =
      resized.width !== undefined && resized.height !== undefined
        ? { width: resized.width, height: resized.height }
        : getImageDimensions(resized.data)
    return {
      ...resized,
      mediaType: detectImageMediaType(resized.data) ?? resized.mediaType,
      ...(outDims ? { width: outDims.width, height: outDims.height } : {}),
      downsampled: true
    }
  }

  return {
    ...raw,
    mediaType: detectedType,
    ...(dims ? { width: dims.width, height: dims.height } : {})
  }
}

export async function readSystemClipboardImage(
  platform: NodeJS.Platform = process.platform
): Promise<RawClipboardImage | undefined> {
  if (platform === "darwin") {
    // 1. Prefer `pngpaste -` if installed
    try {
      const res = await execFileAsync("pngpaste", ["-"], {
        encoding: "buffer",
        maxBuffer: 25 * 1024 * 1024,
        timeout: 4_000
      })
      const buf = res.stdout as unknown as Buffer
      const detected = buf && buf.length > 0 ? detectImageMediaType(buf) : undefined
      if (detected) {
        return { mediaType: detected, data: new Uint8Array(buf), source: "pngpaste" }
      }
    } catch {
      // Fall back to AppleScript `osascript`
    }

    // 2. macOS built-in AppleScript clipboard extraction (PNGf, JPEG, GIFf)
    const macClasses: ReadonlyArray<{
      readonly osClass: string
      readonly ext: string
      readonly fallbackMime: string
    }> = [
      { osClass: "«class PNGf»", ext: ".png", fallbackMime: "image/png" },
      { osClass: "JPEG picture", ext: ".jpg", fallbackMime: "image/jpeg" },
      { osClass: "GIF picture", ext: ".gif", fallbackMime: "image/gif" }
    ]
    for (const candidate of macClasses) {
      const tmpFile = path.join(
        os.tmpdir(),
        `psionic-clip-${crypto.randomBytes(6).toString("hex")}${candidate.ext}`
      )
      try {
        const script = [
          `set imgData to the clipboard as ${candidate.osClass}`,
          `set fileRef to open for access POSIX file "${tmpFile}" with write permission`,
          `set eof fileRef to 0`,
          `write imgData to fileRef`,
          `close access fileRef`
        ].join("\n")
        await execFileAsync("osascript", ["-e", script], { timeout: 4_000 })
        if (fs.existsSync(tmpFile)) {
          const buf = await fs.promises.readFile(tmpFile)
          const detected = buf.length > 0 ? detectImageMediaType(buf) : undefined
          if (detected) {
            return {
              mediaType: detected ?? candidate.fallbackMime,
              data: new Uint8Array(buf),
              source: "osascript"
            }
          }
        }
      } catch {
        // try next clipboard representation
      } finally {
        try {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
        } catch {
          // ignore temp cleanup failure
        }
      }
    }
    return undefined
  }

  if (platform === "linux") {
    const mimeCandidates = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const
    const tools: ReadonlyArray<{
      readonly cmd: string
      readonly buildArgs: (mime: string) => ReadonlyArray<string>
      readonly source: string
    }> = [
      {
        cmd: "wl-paste",
        buildArgs: (mime) => ["--no-newline", "--type", mime],
        source: "wl-paste"
      },
      {
        cmd: "xclip",
        buildArgs: (mime) => ["-selection", "clipboard", "-t", mime, "-o"],
        source: "xclip"
      }
    ]
    for (const tool of tools) {
      for (const mime of mimeCandidates) {
        try {
          const res = await execFileAsync(tool.cmd, [...tool.buildArgs(mime)], {
            encoding: "buffer",
            maxBuffer: 25 * 1024 * 1024,
            timeout: 4_000
          })
          const buf = res.stdout as unknown as Buffer
          const detected = buf && buf.length > 0 ? detectImageMediaType(buf) : undefined
          if (detected) {
            return { mediaType: detected, data: new Uint8Array(buf), source: tool.source }
          }
        } catch {
          // try next mime/tool
        }
      }
    }
    return undefined
  }

  if (platform === "win32") {
    const tmpFile = path.join(
      os.tmpdir(),
      `psionic-clip-${crypto.randomBytes(6).toString("hex")}.png`
    )
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "Add-Type -AssemblyName System.Drawing;",
      "$img = [System.Windows.Forms.Clipboard]::GetImage();",
      `if ($null -ne $img) { $img.Save('${tmpFile.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png); exit 0 }`,
      "exit 1"
    ].join(" ")
    try {
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Sta", "-Command", psScript],
        { timeout: 6_000 }
      )
      if (fs.existsSync(tmpFile)) {
        const buf = await fs.promises.readFile(tmpFile)
        const detected = buf.length > 0 ? detectImageMediaType(buf) : undefined
        if (detected) {
          return { mediaType: detected, data: new Uint8Array(buf), source: "powershell" }
        }
      }
    } catch {
      return undefined
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  return undefined
}

export class ImageAttachmentRegistry {
  private nextId = 1
  private readonly attachments = new Map<number, ComposerImageAttachment>()
  private readonly storedPaths = new Map<number, string>()
  private readonly reader: ClipboardImageReader
  private readonly resizer?: ImageResizer | undefined
  private readonly persistToDisk: boolean
  private readonly homeDir?: string | undefined
  private readonly cacheDirOverride?: string | undefined
  private sessionId: string

  constructor(options?: {
    readonly reader?: ClipboardImageReader | undefined
    readonly resizer?: ImageResizer | undefined
    readonly persistToDisk?: boolean | undefined
    readonly homeDir?: string | undefined
    readonly cacheDir?: string | undefined
    readonly sessionId?: string | undefined
  }) {
    this.reader = options?.reader ?? (() => readSystemClipboardImage())
    this.resizer = options?.resizer
    this.persistToDisk = Boolean(options?.persistToDisk || options?.cacheDir)
    this.homeDir = options?.homeDir
    this.cacheDirOverride = options?.cacheDir
    this.sessionId = options?.sessionId ?? `session-${process.pid}`
  }

  private rememberStoredPath(id: number, filePath: string): void {
    if (this.storedPaths.has(id)) {
      this.storedPaths.delete(id)
    } else if (this.storedPaths.size >= MAX_STORED_IMAGE_PATHS) {
      const oldest = this.storedPaths.keys().next().value
      if (oldest !== undefined) this.storedPaths.delete(oldest)
    }
    this.storedPaths.set(id, filePath)
  }

  setSessionId(sessionId: string): void {
    if (sessionId.trim().length > 0) {
      this.sessionId = sessionId.trim()
    }
  }

  seedNextId(minNextId: number): void {
    if (Number.isFinite(minNextId) && minNextId > this.nextId) {
      this.nextId = Math.floor(minNextId)
    }
  }

  getStoredImagePath(id: number): string | undefined {
    const active = this.attachments.get(id)
    if (active?.cachedPath) return active.cachedPath
    if (active?.sourcePath) return active.sourcePath
    return this.storedPaths.get(id)
  }

  registerImage(raw: RawClipboardImage): ComposerImageAttachment {
    const id = this.nextId
    this.nextId += 1
    const token = `[Image #${id}]`
    const mediaType = detectImageMediaType(raw.data) ?? raw.mediaType ?? "image/png"
    const dims =
      raw.width !== undefined && raw.height !== undefined
        ? { width: raw.width, height: raw.height }
        : getImageDimensions(raw.data)
    const cachedPath = this.persistToDisk
      ? persistImageToSessionCache(id, raw.data, mediaType, this.sessionId, {
          homeDir: this.homeDir,
          cacheDir: this.cacheDirOverride
        })
      : undefined
    const effectivePath = raw.sourcePath ?? cachedPath
    if (effectivePath) {
      this.rememberStoredPath(id, effectivePath)
    }
    const attachment: ComposerImageAttachment = {
      id,
      token,
      mediaType,
      dataBase64: Buffer.from(raw.data).toString("base64"),
      byteLength: raw.data.byteLength,
      source: raw.source ?? "clipboard",
      ...(raw.sourcePath ? { sourcePath: raw.sourcePath } : {}),
      ...(cachedPath ? { cachedPath } : {}),
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      ...(raw.downsampled ? { downsampled: true } : {})
    }
    this.attachments.set(id, attachment)
    return attachment
  }

  async pasteFromClipboard(
    overrideReader?: ClipboardImageReader,
    options?: {
      readonly maxBytes?: number | undefined
      readonly maxDimension?: number | undefined
      readonly downsample?: boolean | undefined
    }
  ): Promise<PasteImageResult> {
    try {
      const raw = await (overrideReader ?? this.reader)()
      if (!raw || raw.data.byteLength === 0) {
        return { ok: false, reason: "No image found in clipboard." }
      }
      const prepared =
        options?.downsample === false
          ? raw
          : await downsampleImageIfNeeded(raw, {
              maxBytes: options?.maxBytes,
              maxDimension: options?.maxDimension,
              resizer: this.resizer
            })
      const attachment = this.registerImage(prepared)
      return { ok: true, attachment }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, reason: `Clipboard image read failed: ${detail}` }
    }
  }

  async attachImageFile(
    filePath: string,
    options?: {
      readonly maxBytes?: number | undefined
      readonly maxDimension?: number | undefined
      readonly downsample?: boolean | undefined
    }
  ): Promise<PasteImageResult> {
    try {
      const buf = await fs.promises.readFile(filePath)
      const bytes = new Uint8Array(buf)
      const mediaType = detectImageMediaType(bytes)
      if (!mediaType) {
        return { ok: false, reason: `File '${filePath}' is not a supported image format.` }
      }
      const raw: RawClipboardImage = {
        mediaType,
        data: bytes,
        source: `file:${path.basename(filePath)}`,
        sourcePath: path.resolve(filePath)
      }
      const prepared =
        options?.downsample === false
          ? raw
          : await downsampleImageIfNeeded(raw, {
              maxBytes: options?.maxBytes,
              maxDimension: options?.maxDimension,
              resizer: this.resizer
            })
      const attachment = this.registerImage(prepared)
      return { ok: true, attachment }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, reason: `Failed to read image '${filePath}': ${detail}` }
    }
  }

  get(id: number): ComposerImageAttachment | undefined {
    return this.attachments.get(id)
  }

  list(): ReadonlyArray<ComposerImageAttachment> {
    return [...this.attachments.values()]
  }

  extractReferencedAttachments(composerText: string): ReadonlyArray<ChatImageAttachment> {
    if (this.attachments.size === 0) return []
    const seen = new Set<number>()
    const result: Array<ChatImageAttachment> = []
    IMAGE_TOKEN_REGEX.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = IMAGE_TOKEN_REGEX.exec(composerText)) !== null) {
      const id = Number.parseInt(match[1] ?? "", 10)
      if (seen.has(id)) continue
      const att = this.attachments.get(id)
      if (att) {
        seen.add(id)
        const diskPath = att.sourcePath ?? att.cachedPath
        result.push({
          mediaType: att.mediaType,
          dataBase64: att.dataBase64,
          label: att.token,
          ...(diskPath ? { sourcePath: diskPath } : {}),
          ...(att.width !== undefined ? { width: att.width } : {}),
          ...(att.height !== undefined ? { height: att.height } : {})
        })
      }
    }
    return result
  }

  /** Remove image attachments whose `[Image #N]` tokens were deleted from `composerText`. */
  pruneUnreferenced(composerText: string): number {
    const activeIds = new Set(
      findComposerPillSpans(composerText)
        .filter((s) => s.kind === "image")
        .map((s) => s.id)
    )
    let pruned = 0
    for (const id of [...this.attachments.keys()]) {
      if (!activeIds.has(id)) {
        this.attachments.delete(id)
        pruned += 1
      }
    }
    return pruned
  }

  snapshot(): ReadonlyArray<ComposerImageAttachment> {
    return [...this.attachments.values()]
  }

  restoreSnapshot(entries: ReadonlyArray<ComposerImageAttachment>): void {
    this.attachments.clear()
    for (const entry of entries) {
      this.attachments.set(entry.id, entry)
      const storedPath = entry.sourcePath ?? entry.cachedPath
      if (storedPath) {
        this.rememberStoredPath(entry.id, storedPath)
      }
      if (entry.id >= this.nextId) {
        this.nextId = entry.id + 1
      }
    }
  }

  clear(): void {
    this.attachments.clear()
  }
}

// ============================================================================
// 2b. Drag-and-Drop Path Unescaping & Unified Paste Handler (incl. Empty Cmd+V)
// ============================================================================

export interface DraggedFileEntry {
  readonly rawToken: string
  readonly resolvedPath: string
  readonly displayPath: string
  readonly isImage: boolean
}

export function isImageFilePath(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

/**
 * Unescapes a single dragged file path pasted by macOS Terminal, iTerm2, Ghostty,
 * Kitty, VS Code, or Linux/Windows terminals (handles single/double quotes, `file://`
 * URIs, and POSIX backslash escapes like `my\ file\ \(1\).png`).
 */
export function unescapeDraggedPath(raw: string): string {
  let s = raw.trim()
  if (s.length === 0) return ""

  // Strip matching outer quotes
  if (
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2) ||
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2)
  ) {
    const quote = s[0]
    s = s.slice(1, -1)
    if (quote === '"') {
      s = s.replace(/\\(["\\$`])/g, "$1")
    }
    return s
  }

  // Decode file:// URI
  if (s.startsWith("file://")) {
    try {
      const url = new URL(s)
      s = decodeURIComponent(url.pathname)
      if (process.platform === "win32" && /^\/[A-Za-z]:/.test(s)) {
        s = s.slice(1)
      }
      return s
    } catch {
      // fall through
    }
  }

  // Unescape POSIX shell backslash escapes (`\ `, `\(`, `\)`, `\&`, `\'`, etc.)
  // while preserving Windows drive paths like `C:\Users\name\file.png`
  if (/^[A-Za-z]:\\/.test(s)) {
    return s
  }
  return s.replace(/\\(.)/g, "$1")
}

/**
 * Splits a multi-file terminal drag-and-drop payload into individual path tokens
 * while keeping quoted segments and backslash-escaped spaces intact.
 */
export function splitDraggedPathTokens(rawPaste: string): ReadonlyArray<string> {
  const trimmed = rawPaste.trim()
  if (trimmed.length === 0) return []
  const tokens: Array<string> = []
  let current = ""
  let inQuote: "'" | '"' | null = null
  let escaped = false

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (escaped) {
      current += `\\${ch}`
      escaped = false
      continue
    }
    if (inQuote) {
      current += ch
      if (ch === "\\" && inQuote === '"') {
        escaped = true
      } else if (ch === inQuote) {
        inQuote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      inQuote = ch
      current += ch
      continue
    }
    if (ch === "\\" && !/^[A-Za-z]:\\/.test(current)) {
      escaped = true
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (escaped) current += "\\"
  if (current.length > 0) tokens.push(current)
  return tokens
}

function resolveWithMacOsScreenshotFallback(
  candidatePath: string,
  existsFn: (p: string) => boolean
): string | undefined {
  if (existsFn(candidatePath)) return candidatePath
  // macOS Sequoia/Sonoma screenshots use U+202F (narrow no-break space) before AM/PM
  const withNnbsp = candidatePath.replace(/ (AM|PM)(\.[A-Za-z0-9]+)$/i, "\u202f$1$2")
  if (withNnbsp !== candidatePath && existsFn(withNnbsp)) return withNnbsp
  const withoutNnbsp = candidatePath.replace(/\u202f/g, " ")
  if (withoutNnbsp !== candidatePath && existsFn(withoutNnbsp)) return withoutNnbsp
  return undefined
}

/**
 * Detects whether `rawPaste` consists strictly of one or more existing file paths
 * dragged onto the terminal. Returns `[]` if any token is not a real path.
 */
export function extractDraggedFilePaths(
  rawPaste: string,
  options: {
    readonly cwd?: string | undefined
    readonly existsSync?: ((p: string) => boolean) | undefined
    readonly isFileSync?: ((p: string) => boolean) | undefined
  } = {}
): ReadonlyArray<DraggedFileEntry> {
  const tokens = splitDraggedPathTokens(rawPaste)
  if (tokens.length === 0) return []
  const cwd = options.cwd ?? process.cwd()
  const existsFn =
    options.existsSync ??
    ((p: string) => {
      try {
        return fs.existsSync(p)
      } catch {
        return false
      }
    })
  const isFileFn =
    options.isFileSync ??
    ((p: string) => {
      try {
        return fs.statSync(p).isFile()
      } catch {
        return false
      }
    })

  const results: Array<DraggedFileEntry> = []
  for (const rawToken of tokens) {
    const unescaped = unescapeDraggedPath(rawToken)
    if (unescaped.length === 0) return []
    const looksLikePath =
      unescaped.startsWith("/") ||
      unescaped.startsWith("~/") ||
      unescaped.startsWith("./") ||
      unescaped.startsWith("../") ||
      /^[A-Za-z]:\\/.test(unescaped) ||
      unescaped.includes("/")
    if (!looksLikePath) return []

    const expanded = unescaped.startsWith("~/")
      ? path.join(os.homedir(), unescaped.slice(2))
      : path.isAbsolute(unescaped)
        ? unescaped
        : path.resolve(cwd, unescaped)

    const existing = resolveWithMacOsScreenshotFallback(expanded, existsFn)
    if (!existing || !isFileFn(existing)) return []

    const rel = path.relative(cwd, existing)
    const insideCwd = rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
    results.push({
      rawToken,
      resolvedPath: existing,
      displayPath: insideCwd ? rel : existing,
      isImage: isImageFilePath(existing)
    })
  }
  return results
}

export type HandleComposerPasteResult =
  | {
      readonly kind: "image"
      readonly textToInsert: string
      readonly attachments: ReadonlyArray<ComposerImageAttachment>
    }
  | {
      readonly kind: "files"
      readonly textToInsert: string
      readonly files: ReadonlyArray<DraggedFileEntry>
      readonly attachments: ReadonlyArray<ComposerImageAttachment>
    }
  | {
      readonly kind: "text"
      readonly collapsed: boolean
      readonly textToInsert: string
      readonly entry?: StoredPasteEntry | undefined
    }
  | {
      readonly kind: "noop"
      readonly textToInsert: ""
      readonly reason?: string | undefined
    }

/**
 * Unified paste pipeline handling:
 * 1. Empty bracketed paste (`Cmd+V` with image on clipboard) -> auto-attaches `[Image #N]`
 * 2. Dragged file/image paths -> unescapes paths & auto-attaches image files as `[Image #N]`
 * 3. Normal or large text paste -> normalizes & collapses via `PasteRegistry`
 */
export async function handleComposerPaste(
  rawPastedText: string,
  options: {
    readonly pasteRegistry: PasteRegistry
    readonly imageRegistry: ImageAttachmentRegistry
    readonly cwd?: string | undefined
    readonly existsSync?: ((p: string) => boolean) | undefined
    readonly isFileSync?: ((p: string) => boolean) | undefined
  }
): Promise<HandleComposerPasteResult> {
  // 1. Empty Cmd+V bracketed paste -> attempt clipboard image read
  if (rawPastedText.length === 0) {
    const clip = await options.imageRegistry.pasteFromClipboard()
    if (clip.ok) {
      return {
        kind: "image",
        textToInsert: `${clip.attachment.token} `,
        attachments: [clip.attachment]
      }
    }
    return { kind: "noop", textToInsert: "", reason: clip.reason }
  }

  // 2. Drag-and-drop file/image paths
  const dragged = extractDraggedFilePaths(rawPastedText, {
    cwd: options.cwd,
    existsSync: options.existsSync,
    isFileSync: options.isFileSync
  })
  if (dragged.length > 0) {
    const parts: Array<string> = []
    const attachments: Array<ComposerImageAttachment> = []
    for (const entry of dragged) {
      if (entry.isImage) {
        const res = await options.imageRegistry.attachImageFile(entry.resolvedPath)
        if (res.ok) {
          attachments.push(res.attachment)
          parts.push(res.attachment.token)
          continue
        }
      }
      const needsQuotes = /\s/.test(entry.displayPath)
      parts.push(needsQuotes ? `@"${entry.displayPath}"` : `@${entry.displayPath}`)
    }
    return {
      kind: "files",
      textToInsert: `${parts.join(" ")} `,
      files: dragged,
      attachments
    }
  }

  // 2b. macOS vanished temporary screenshot path fallback -> read image from clipboard
  if (
    process.platform === "darwin" &&
    /\/TemporaryItems\/.*screencaptureui.*\/Screenshot/i.test(rawPastedText)
  ) {
    const clip = await options.imageRegistry.pasteFromClipboard()
    if (clip.ok) {
      return {
        kind: "image",
        textToInsert: `${clip.attachment.token} `,
        attachments: [clip.attachment]
      }
    }
  }

  // 2c. Mixed paste containing existing image file path(s) alongside non-image text
  const mixedTokens = splitDraggedPathTokens(rawPastedText)
  if (mixedTokens.length > 1) {
    const cwd = options.cwd ?? process.cwd()
    const existsFn =
      options.existsSync ??
      ((p: string) => {
        try {
          return fs.existsSync(p)
        } catch {
          return false
        }
      })
    const isFileFn =
      options.isFileSync ??
      ((p: string) => {
        try {
          return fs.statSync(p).isFile()
        } catch {
          return false
        }
      })
    const mixedFiles: Array<DraggedFileEntry> = []
    const mixedAttachments: Array<ComposerImageAttachment> = []
    const nonImageTokens: Array<string> = []
    const imageTokens: Array<string> = []
    for (const rawToken of mixedTokens) {
      const unescaped = unescapeDraggedPath(rawToken)
      const looksLikePath =
        unescaped.startsWith("/") ||
        unescaped.startsWith("~/") ||
        unescaped.startsWith("./") ||
        unescaped.startsWith("../") ||
        /^[A-Za-z]:\\/.test(unescaped)
      if (looksLikePath && isImageFilePath(unescaped)) {
        const expanded = unescaped.startsWith("~/")
          ? path.join(os.homedir(), unescaped.slice(2))
          : path.isAbsolute(unescaped)
            ? unescaped
            : path.resolve(cwd, unescaped)
        const existing = resolveWithMacOsScreenshotFallback(expanded, existsFn)
        if (existing && isFileFn(existing)) {
          const attached = await options.imageRegistry.attachImageFile(existing)
          if (attached.ok) {
            const rel = path.relative(cwd, existing)
            const insideCwd = rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
            mixedFiles.push({
              rawToken,
              resolvedPath: existing,
              displayPath: insideCwd ? rel : existing,
              isImage: true
            })
            mixedAttachments.push(attached.attachment)
            imageTokens.push(attached.attachment.token)
            continue
          }
        }
      }
      nonImageTokens.push(rawToken)
    }
    if (mixedAttachments.length > 0) {
      const remainder = nonImageTokens.join(" ").trim()
      const textToInsert =
        remainder.length > 0
          ? `${imageTokens.join(" ")} ${remainder}`
          : `${imageTokens.join(" ")} `
      return {
        kind: "files",
        textToInsert,
        files: mixedFiles,
        attachments: mixedAttachments
      }
    }
  }

  // 3. Regular / large text paste
  const registered = options.pasteRegistry.registerPaste(rawPastedText)
  return {
    kind: "text",
    collapsed: registered.collapsed,
    textToInsert: registered.textToInsert,
    ...(registered.entry ? { entry: registered.entry } : {})
  }
}
