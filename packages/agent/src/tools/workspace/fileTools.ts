import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Schema from "effect/Schema"
import { checkEditIntegrity } from "../../harness/editGrounding.ts"
import { computeFileContentHash } from "../fileStateCache.ts"
import { resolveHostShellSandboxStatus } from "./osSandbox.ts"
import {
  formatToolDisplayPath,
  isWorkspaceConfined,
  resolveToolPath
} from "./pathConfinement.ts"
import {
  formatByteSize,
  makeWorkspaceTool,
  MAX_LIST_ENTRIES,
  MAX_READ_BYTES,
  MAX_READ_IMAGE_BYTES,
  MAX_READ_IMAGE_DIMENSION,
  MAX_READ_LINES,
  truncateOutput,
  type WorkspaceTool,
  type WorkspaceToolImageAttachment
} from "./types.ts"

const execFileAsync = promisify(execFile)

// --- Multimodal Image Read Helpers (PNG / JPEG / GIF / WebP) ---

export type SupportedImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

const IMAGE_EXTENSION_TO_MEDIA_TYPE: Readonly<Record<string, SupportedImageMediaType>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp"
}

/**
 * Detect PNG, JPEG, GIF, or WebP from magic bytes (preferring magic bytes over file extension).
 */
export function detectImageMediaType(
  bytes: Buffer,
  filePath?: string
): SupportedImageMediaType | null {
  if (
    bytes.length >= 8 &&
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
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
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
  // Never misclassify arbitrary non-image files merely by extension if magic bytes don't match
  void filePath
  return null
}

/**
 * Pure-JS binary header parser extracting pixel dimensions for PNG, JPEG, GIF, and WebP.
 */
export function readImageDimensionsFromBuffer(
  bytes: Buffer,
  mediaType: SupportedImageMediaType
): ImageDimensions | undefined {
  if (mediaType === "image/png" && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }
  if (mediaType === "image/gif" && bytes.length >= 10) {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }
  if (mediaType === "image/jpeg" && bytes.length >= 4) {
    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1
      }
      if (offset >= bytes.length) break
      const marker = bytes[offset]!
      offset += 1
      // Standalone markers without length field (SOI, EOI, RST0..RST7, TEM)
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > bytes.length) break
      const segmentLen = bytes.readUInt16BE(offset)
      if (segmentLen < 2 || offset + segmentLen > bytes.length) break
      // SOF markers carrying image height & width
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && offset + 7 <= bytes.length) {
        const height = bytes.readUInt16BE(offset + 3)
        const width = bytes.readUInt16BE(offset + 5)
        if (width > 0 && height > 0) return { width, height }
      }
      offset += segmentLen
    }
    return undefined
  }
  if (mediaType === "image/webp" && bytes.length >= 30) {
    const chunk = bytes.subarray(12, 16).toString("ascii")
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = bytes.readUInt16LE(26) & 0x3fff
      const height = bytes.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8X") {
      const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1
      const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }
  return undefined
}

interface DownscaleImageResult {
  readonly ok: true
  readonly bytes: Buffer
  readonly mediaType: SupportedImageMediaType
  readonly dimensions?: ImageDimensions | undefined
  readonly downscaled: boolean
}

async function tryDownscaleImageWithPlatformTool(
  sourcePath: string,
  targetFormat: "png" | "jpeg",
  maxDim: number,
  jpegQuality: number,
  tmpDir: string
): Promise<Buffer | undefined> {
  const outExt = targetFormat === "png" ? "png" : "jpg"
  const outPath = path.join(
    tmpDir,
    `scaled-${maxDim}-${jpegQuality}-${crypto.randomBytes(3).toString("hex")}.${outExt}`
  )
  const candidates: Array<{ readonly cmd: string; readonly args: ReadonlyArray<string> }> = []

  if (process.platform === "darwin") {
    const sipsArgs =
      targetFormat === "jpeg"
        ? [
            "-Z",
            String(maxDim),
            "-s",
            "format",
            "jpeg",
            "-s",
            "formatOptions",
            String(jpegQuality),
            sourcePath,
            "--out",
            outPath
          ]
        : ["-Z", String(maxDim), "-s", "format", "png", sourcePath, "--out", outPath]
    candidates.push({ cmd: "/usr/bin/sips", args: sipsArgs })
  }
  candidates.push(
    {
      cmd: "magick",
      args: [
        `${sourcePath}[0]`,
        "-resize",
        `${maxDim}x${maxDim}>`,
        "-strip",
        ...(targetFormat === "jpeg" ? ["-quality", String(jpegQuality)] : []),
        outPath
      ]
    },
    {
      cmd: "convert",
      args: [
        `${sourcePath}[0]`,
        "-resize",
        `${maxDim}x${maxDim}>`,
        "-strip",
        ...(targetFormat === "jpeg" ? ["-quality", String(jpegQuality)] : []),
        outPath
      ]
    },
    {
      cmd: "ffmpeg",
      args: [
        "-y",
        "-v",
        "error",
        "-i",
        sourcePath,
        "-vf",
        `scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease`,
        ...(targetFormat === "jpeg"
          ? ["-q:v", String(Math.max(2, Math.round((100 - jpegQuality) / 3)))]
          : []),
        outPath
      ]
    }
  )

  for (const cand of candidates) {
    try {
      await execFileAsync(cand.cmd, [...cand.args], { timeout: 10_000 })
      if (fs.existsSync(outPath)) {
        const buf = fs.readFileSync(outPath)
        if (buf.byteLength > 0 && detectImageMediaType(buf) !== null) {
          return buf
        }
      }
    } catch {
      // Try next downscaler
    } finally {
      try {
        fs.rmSync(outPath, { force: true })
      } catch {
        // Best-effort cleanup
      }
    }
  }
  return undefined
}

async function ensureImageWithinMultimodalBudget(
  rawBuf: Buffer,
  mediaType: SupportedImageMediaType,
  sourcePath: string,
  originalDims: ImageDimensions | undefined
): Promise<DownscaleImageResult | { readonly ok: false; readonly error: string }> {
  const exceedsBytes = rawBuf.byteLength >= MAX_READ_IMAGE_BYTES
  const exceedsDims =
    originalDims !== undefined &&
    (originalDims.width > MAX_READ_IMAGE_DIMENSION ||
      originalDims.height > MAX_READ_IMAGE_DIMENSION)

  if (!exceedsBytes && !exceedsDims) {
    return {
      ok: true,
      bytes: rawBuf,
      mediaType,
      ...(originalDims ? { dimensions: originalDims } : {}),
      downscaled: false
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-img-scale-"))
  try {
    const attempts: ReadonlyArray<{
      readonly format: "png" | "jpeg"
      readonly maxDim: number
      readonly quality: number
    }> = [
      ...(mediaType === "image/png" && !exceedsBytes
        ? [{ format: "png" as const, maxDim: MAX_READ_IMAGE_DIMENSION, quality: 90 }]
        : []),
      { format: "jpeg", maxDim: MAX_READ_IMAGE_DIMENSION, quality: 85 },
      { format: "jpeg", maxDim: 1600, quality: 75 },
      { format: "jpeg", maxDim: 1200, quality: 65 },
      { format: "jpeg", maxDim: 800, quality: 55 }
    ]

    for (const attempt of attempts) {
      const scaled = await tryDownscaleImageWithPlatformTool(
        sourcePath,
        attempt.format,
        attempt.maxDim,
        attempt.quality,
        tmpDir
      )
      if (!scaled) continue
      const scaledMime = detectImageMediaType(scaled)
      if (!scaledMime) continue
      const scaledDims = readImageDimensionsFromBuffer(scaled, scaledMime)
      const dimsOk =
        !scaledDims ||
        (scaledDims.width <= MAX_READ_IMAGE_DIMENSION &&
          scaledDims.height <= MAX_READ_IMAGE_DIMENSION)
      if (scaled.byteLength < MAX_READ_IMAGE_BYTES && dimsOk) {
        return {
          ok: true,
          bytes: scaled,
          mediaType: scaledMime,
          ...(scaledDims ? { dimensions: scaledDims } : {}),
          downscaled: true
        }
      }
    }

    const dimLabel = originalDims ? `${originalDims.width}x${originalDims.height}, ` : ""
    return {
      ok: false,
      error: `Image (${dimLabel}${formatByteSize(rawBuf.byteLength)}) exceeds multimodal limits (< ${formatByteSize(MAX_READ_IMAGE_BYTES)} and <= ${MAX_READ_IMAGE_DIMENSION}px) and could not be downscaled automatically.`
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup
    }
  }
}

const ReadInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number)
})

const ListInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const EnvInfoInput = Schema.Struct({})

const WriteInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  content: Schema.String
})

const EditInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  oldString: Schema.NonEmptyString,
  newString: Schema.String,
  replaceAll: Schema.optionalKey(Schema.Boolean)
})

export const readTool: WorkspaceTool = makeWorkspaceTool({
  name: "read",
  description:
    "Read a UTF-8 text file (workspace-relative or explicit absolute/`~/` path) with 1-based line numbers (up to 250 lines per call), or read a PNG/JPEG/GIF/WebP image returning a multimodal image attachment (auto-downscaled to <5MB and <=2000px).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Workspace-relative, `~/`, or absolute path to the file or image"
      },
      offset: { type: "number", description: "Optional 1-based starting line number (default: 1)" },
      limit: {
        type: "number",
        description: "Optional maximum number of lines to read (default: 250)"
      }
    },
    required: ["filePath"]
  },
  inputSchema: ReadInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  validate: (i) =>
    i.filePath?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for read: Missing required parameter 'filePath'." },
  summarize: (i) => {
    const target = i.filePath?.trim() || i.path?.trim() || ""
    if (i.offset !== undefined) {
      const end = i.limit !== undefined ? i.offset + i.limit - 1 : undefined
      return `${target}:${i.offset}${end !== undefined ? `-${end}` : ""}`
    }
    return target
  },
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)

    // Detect PNG/JPEG/GIF/WebP images before rejecting NUL bytes as binary
    const detectedImageType = detectImageMediaType(rawBuf, resolved)
    if (detectedImageType !== null) {
      const origDims = readImageDimensionsFromBuffer(rawBuf, detectedImageType)
      const prepared = await ensureImageWithinMultimodalBudget(
        rawBuf,
        detectedImageType,
        resolved,
        origDims
      )
      if (!prepared.ok) {
        return {
          content: `Error reading image '${rawPath}': ${prepared.error}`,
          preview: "image too large",
          ok: false
        }
      }
      const dims = prepared.dimensions
      const dimLabel = dims ? ` ${dims.width}x${dims.height}` : ""
      const formatLabel = prepared.mediaType.replace("image/", "").toUpperCase()
      const attachment: WorkspaceToolImageAttachment = {
        mediaType: prepared.mediaType,
        dataBase64: prepared.bytes.toString("base64"),
        label: displayPath
      }
      const detailLines = [
        `Image: ${displayPath} (${prepared.mediaType}${dimLabel}, ${formatByteSize(prepared.bytes.byteLength)})`
      ]
      if (prepared.downscaled) {
        const origDimStr = origDims ? `${origDims.width}x${origDims.height}, ` : ""
        detailLines.push(
          `Downscaled from ${origDimStr}${formatByteSize(rawBuf.byteLength)} to fit multimodal budget (<5MB, <=2000px).`
        )
      }
      detailLines.push("Image attached for multimodal inspection.")
      return {
        content: detailLines.join("\n"),
        preview: `${formatLabel}${dimLabel} · ${formatByteSize(prepared.bytes.byteLength)}${prepared.downscaled ? " (downscaled)" : ""}`,
        ok: true,
        images: [attachment]
      }
    }

    const probeLen = Math.min(rawBuf.length, 4096)
    for (let i = 0; i < probeLen; i += 1) {
      if (rawBuf[i] === 0) {
        const ext = path.extname(resolved).toLowerCase()
        const expectedImageType = IMAGE_EXTENSION_TO_MEDIA_TYPE[ext]
        if (expectedImageType) {
          return {
            content: `Error: '${rawPath}' has image extension '${ext}' (${expectedImageType}) but invalid or unsupported image header (${formatByteSize(stat.size)}).`,
            preview: "invalid image",
            ok: false
          }
        }
        return {
          content: `Error: '${rawPath}' appears to be a binary file (${formatByteSize(stat.size)}).`,
          preview: "binary file",
          ok: false
        }
      }
    }
    const start = Math.max(1, Math.floor(input.offset ?? 1))
    const count = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(input.limit ?? MAX_READ_LINES)))

    if (ctx.fileStateCache) {
      const contentHash = computeFileContentHash(rawBuf)
      if (ctx.fileStateCache.isUnchangedRead(resolved, start, count, stat, contentHash)) {
        const prev = ctx.fileStateCache.peek(resolved)
        ctx.fileStateCache.touch(resolved, Date.now())
        const totalLines = prev?.lineCount ?? rawBuf.toString("utf8").split(/\r?\n/).length
        const endLine = Math.min(totalLines, start + count - 1)
        return {
          content: `[File unchanged since last read: ${displayPath} (${totalLines} lines, ${formatByteSize(stat.size)}, lines ${start}-${endLine}). Refer to earlier read output.]`,
          preview: "unchanged (cached)",
          ok: true
        }
      }

      const allLines = rawBuf.toString("utf8").split(/\r?\n/)
      const end = Math.min(allLines.length, start + count - 1)
      const slice = allLines.slice(start - 1, end)
      const numbered = slice.map((line, idx) => `${String(start + idx).padStart(4, " ")} | ${line}`)
      const body = truncateOutput(numbered.join("\n"), MAX_READ_BYTES)
      ctx.fileStateCache.recordRead({
        path: resolved,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: start,
        limit: count,
        isPartialView: start > 1 || end < allLines.length,
        contentHash,
        byteLength: rawBuf.byteLength,
        readAtMs: Date.now(),
        lineCount: allLines.length
      })
      return {
        content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
        preview: `${slice.length} lines`,
        ok: true
      }
    }

    const allLines = rawBuf.toString("utf8").split(/\r?\n/)
    const end = Math.min(allLines.length, start + count - 1)
    const slice = allLines.slice(start - 1, end)
    const numbered = slice.map((line, idx) => `${String(start + idx).padStart(4, " ")} | ${line}`)
    const body = truncateOutput(numbered.join("\n"), MAX_READ_BYTES)
    return {
      content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
      preview: `${slice.length} lines`,
      ok: true
    }
  }
})

export const listTool: WorkspaceTool = makeWorkspaceTool({
  name: "list",
  description:
    "List files and directories inside a directory (workspace-relative or explicit absolute/`~/` path).",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Directory path (relative, `~/`, or absolute; default: '.')"
      },
      limit: { type: "number", description: "Maximum number of entries to return (default: 100)" }
    },
    required: []
  },
  inputSchema: ListInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.path?.trim() || ".",
  run: async (input, ctx) => {
    const resolved = resolveToolPath(
      ctx.cwd,
      input.path,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) {
      return {
        content: `Error: '${input.path ?? "."}' is not a directory.`,
        preview: "not a directory",
        ok: false
      }
    }
    const limit = Math.max(1, Math.min(MAX_LIST_ENTRIES, Math.floor(input.limit ?? 100)))
    const entries = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((e) => e.name !== ".git" && e.name !== "node_modules")
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
        return a.name.localeCompare(b.name)
      })

    const shown = entries.slice(0, limit)
    const lines = shown.map((entry) => {
      if (entry.isDirectory()) return `[dir]  ${entry.name}/`
      try {
        const size = fs.statSync(path.join(resolved, entry.name)).size
        return `[file] ${entry.name} (${formatByteSize(size)})`
      } catch {
        return `[file] ${entry.name}`
      }
    })
    if (entries.length > shown.length) {
      lines.push(`… (${entries.length - shown.length} more entries omitted)`)
    }
    const rel = path.relative(fs.realpathSync(ctx.cwd), resolved) || "."
    return {
      content: `Directory: ${rel} (${entries.length} entries)\n${lines.join("\n")}`,
      preview: `${entries.length} entries`,
      ok: true
    }
  }
})

export const envInfoTool: WorkspaceTool = makeWorkspaceTool({
  name: "env_info",
  description:
    "Return read-only runtime & environment details: active model/provider/mode, current working directory, OS/architecture, runtime versions, and git HEAD/branch (never exposes secrets).",
  parameters: {
    type: "object",
    properties: {},
    required: []
  },
  inputSchema: EnvInfoInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: () => "",
  run: async (_input, ctx) => {
    let gitBranch = "(not a git repo)"
    let gitHead = ""
    try {
      const branchRes = await execFileAsync(
        "git",
        ["-C", ctx.cwd, "rev-parse", "--abbrev-ref", "HEAD"],
        { timeout: 3000 }
      )
      const headRes = await execFileAsync("git", ["-C", ctx.cwd, "rev-parse", "--short", "HEAD"], {
        timeout: 3000
      })
      gitBranch = branchRes.stdout.trim()
      gitHead = headRes.stdout.trim()
    } catch {
      // not a git repo
    }

    const runtime =
      "Bun" in globalThis ? `Bun ${process.versions["bun"] ?? ""}` : `Node ${process.versions.node}`
    const modelLine = ctx.model
      ? `${ctx.model}${ctx.modelLabel && ctx.modelLabel !== ctx.model ? ` — ${ctx.modelLabel}` : ""}`
      : undefined
    const lines: Array<string> = []
    if (modelLine) lines.push(`model:     ${modelLine}`)
    if (ctx.provider) {
      lines.push(`provider:  ${ctx.provider}${ctx.mode ? ` (mode: ${ctx.mode})` : ""}`)
    }
    if (ctx.endpointBaseUrl) lines.push(`endpoint:  ${ctx.endpointBaseUrl}`)
    const sandboxStatus = resolveHostShellSandboxStatus(ctx.sandbox)
    lines.push(
      `cwd:       ${ctx.cwd}`,
      `platform:  ${process.platform} (${os.release()}) · ${process.arch}`,
      `cpus:      ${os.cpus().length}`,
      `runtime:   ${runtime.trim()}`,
      `sandbox:   ${sandboxStatus}`,
      `git:       ${gitBranch}${gitHead ? ` @ ${gitHead}` : ""}`
    )

    return {
      content: lines.join("\n"),
      preview: ctx.model
        ? `${ctx.model} · ${process.platform}/${process.arch}`
        : `${process.platform}/${process.arch}`,
      ok: true
    }
  }
})

export const writeTool: WorkspaceTool = makeWorkspaceTool({
  name: "write",
  description:
    "Create or overwrite a UTF-8 file inside the workspace (creates parent directories automatically and runs syntax integrity checks on .ts/.json/.py/.coax).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Relative path to create or overwrite inside the workspace"
      },
      content: { type: "string", description: "Full UTF-8 file content to write" }
    },
    required: ["filePath", "content"]
  },
  inputSchema: WriteInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) =>
    i.filePath?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for write: Missing required parameter 'filePath'." },
  summarize: (i) => i.filePath?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    if (ctx.fileStateCache && fs.existsSync(resolved)) {
      const existingStat = fs.statSync(resolved)
      if (!existingStat.isFile()) {
        return {
          content: `Error: '${rawPath}' is not a regular file.`,
          preview: "not a file",
          ok: false
        }
      }
      const freshness = ctx.fileStateCache.checkFreshness(resolved, existingStat)
      if (freshness.status === "unread") {
        return {
          content: `Error: File must be read before editing; call read first on '${rawPath}' before overwriting an existing file.`,
          preview: "read required before write",
          ok: false
        }
      }
      if (freshness.status === "stale") {
        return {
          content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).`,
          preview: "file modified on disk",
          ok: false
        }
      }
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const tmpPath = `${resolved}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, input.content, "utf8")
    fs.renameSync(tmpPath, resolved)

    const lineCount = input.content.length === 0 ? 0 : input.content.split(/\r?\n/).length
    const postBuf = Buffer.from(input.content, "utf8")
    if (ctx.fileStateCache) {
      const postStat = fs.statSync(resolved)
      ctx.fileStateCache.recordWrite({
        path: resolved,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "write",
        lineCount
      })
    }
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)
    const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
    const message = integrityWarning
      ? `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).\n${integrityWarning}`
      : `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).`
    return {
      content: message,
      preview: integrityWarning ? `${lineCount} lines · syntax warning` : `${lineCount} lines`,
      ok: true,
      mutated: true
    }
  }
})

export const editTool: WorkspaceTool = makeWorkspaceTool({
  name: "edit",
  description:
    "Perform an exact string replacement inside an existing file (fail-closed if oldString is missing or matches multiple locations unless replaceAll is true; runs syntax integrity checks).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Path to the existing file (relative, `~/`, or absolute)"
      },
      oldString: { type: "string", description: "Exact existing text to replace" },
      newString: { type: "string", description: "Replacement text" },
      replaceAll: {
        type: "boolean",
        description: "Replace all occurrences instead of requiring a unique match (default: false)"
      }
    },
    required: ["filePath", "oldString", "newString"]
  },
  inputSchema: EditInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) =>
    i.filePath?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for edit: Missing required parameter 'filePath'." },
  summarize: (i) => i.filePath?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    if (ctx.fileStateCache) {
      const freshness = ctx.fileStateCache.checkFreshness(resolved, stat, rawBuf)
      if (freshness.status === "unread") {
        return {
          content: `Error: File must be read before editing; call read first on '${rawPath}'.`,
          preview: "read required before edit",
          ok: false
        }
      }
      if (freshness.status === "stale") {
        return {
          content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).`,
          preview: "file modified on disk",
          ok: false
        }
      }
    }
    const original = rawBuf.toString("utf8")
    const occurrences = original.split(input.oldString).length - 1
    if (occurrences === 0) {
      return {
        content: `Error: oldString was not found in '${rawPath}'. Read the file first to get exact text.`,
        preview: "target not found",
        ok: false
      }
    }
    if (occurrences > 1 && input.replaceAll !== true) {
      return {
        content: `Error: oldString matched ${occurrences} locations in '${rawPath}'. Provide more surrounding context or set replaceAll: true.`,
        preview: `ambiguous (${occurrences} matches)`,
        ok: false
      }
    }

    const updated =
      input.replaceAll === true
        ? original.replaceAll(input.oldString, () => input.newString)
        : original.replace(input.oldString, () => input.newString)
    const tmpPath = `${resolved}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, updated, "utf8")
    fs.renameSync(tmpPath, resolved)

    if (ctx.fileStateCache) {
      const postStat = fs.statSync(resolved)
      const postBuf = Buffer.from(updated, "utf8")
      const lineCount = updated.length === 0 ? 0 : updated.split(/\r?\n/).length
      ctx.fileStateCache.recordWrite({
        path: resolved,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "edit",
        lineCount
      })
    }

    const rel = formatToolDisplayPath(ctx.cwd, resolved)
    const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
    const countLabel = occurrences === 1 ? "1 replacement" : `${occurrences} replacements`
    const message = integrityWarning
      ? `Edited ${rel} (${countLabel}).\n${integrityWarning}`
      : `Edited ${rel} (${countLabel}).`
    return {
      content: message,
      preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
      ok: true,
      mutated: true
    }
  }
})
