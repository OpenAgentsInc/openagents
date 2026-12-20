import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Schema from "effect/Schema"
import { checkBroadOrTccScan } from "../../harness/tccAndOutput.ts"
import { checkEditIntegrity } from "../../harness/editGrounding.ts"
import {
  computeFileContentHash,
  FileStateCache,
  normalizeFileStatePath
} from "../fileStateCache.ts"
import { makeUnsafeKeyedMutex, type KeyedMutex } from "../keyedMutex.ts"
import {
  applyHashlineEdits,
  buildRefreshedAnchorWindowForEdits,
  computeLineHash,
  formatHashline,
  type HashlineEditInput,
  type HashlineEditOp
} from "./hashline.ts"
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

export const MAX_BATCH_READ_PATHS = 16
export const FILE_MUTATION_NOTE =
  "<system>Change applied; no need to re-read this file to verify.</system>"
export const DEFAULT_TRIGRAM_DICE_MIN_SIMILARITY = 0.35
export const HIGH_CONFIDENCE_TRIGRAM_DICE_SIMILARITY = 0.6
const MAX_DICE_HINT_SOURCE_BYTES = 512 * 1024
const MAX_DICE_HINT_LINES = 10_000
const MAX_SNAPSHOT_BYTES = 64 * 1024
const MAX_SESSION_TRACKERS = 64

const ReadInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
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
  file_path: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  content: Schema.String
})

const EditHunkInput = Schema.Struct({
  startAnchor: Schema.optionalKey(Schema.String),
  start_anchor: Schema.optionalKey(Schema.String),
  endAnchor: Schema.optionalKey(Schema.String),
  end_anchor: Schema.optionalKey(Schema.String),
  op: Schema.Literals(["replace", "insert_after", "delete"]),
  content: Schema.optionalKey(Schema.String)
})

const EditInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  oldString: Schema.optionalKey(Schema.String),
  old_string: Schema.optionalKey(Schema.String),
  newString: Schema.optionalKey(Schema.String),
  new_string: Schema.optionalKey(Schema.String),
  replaceAll: Schema.optionalKey(Schema.Boolean),
  replace_all: Schema.optionalKey(Schema.Boolean),
  edits: Schema.optionalKey(Schema.Array(EditHunkInput))
})

// --- UTF-8 Guard, BOM Preservation, 3-Tier LF-View Matching, LCS CRLF & `missHint` ---
// Adapted from `anomalyco/opencode` (`packages/core/src/tool/plugin/edit.ts` & `file-mutation.ts`
// @ `611984b651`, MIT License, Copyright (c) Anomaly).

const CRLF = "\r\n"
const UTF8_BOM_CHAR = "\uFEFF"
const HINT_MAX_LINES = 12
const HINT_MAX_LINE_LENGTH = 200

const fatalUtf8Validator = new TextDecoder("utf-8", { fatal: true })
const utf8BodyDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/**
 * Shared host-local per-canonical-filepath mutex serializing concurrent `write`/`edit` mutations.
 */
export const fileMutationMutex: KeyedMutex<string> = makeUnsafeKeyedMutex<string>()

export interface EditRegionMatch {
  readonly start: number
  readonly end: number
}

/**
 * Validate that `bytes` is strictly valid UTF-8 using `TextDecoder("utf-8", { fatal: true })`
 * so non-UTF-8 / binary files are rejected cleanly instead of corrupting bytes into `U+FFFD`.
 */
export function isUtf8(bytes: Uint8Array): boolean {
  try {
    fatalUtf8Validator.decode(bytes)
    return true
  } catch {
    return false
  }
}

export function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

export function splitUtf8Bom(text: string): { readonly bom: boolean; readonly text: string } {
  const stripped = text.replace(/^\uFEFF+/, "")
  return { bom: stripped.length !== text.length, text: stripped }
}

export function joinUtf8Bom(text: string, bom: boolean): string {
  const stripped = splitUtf8Bom(text).text
  return bom ? UTF8_BOM_CHAR + stripped : stripped
}

/**
 * 1-to-1 code-unit length-preserving normalization for typographic curly quotes,
 * en/em/figure dashes, minus signs, and non-breaking/thin/ideographic spaces.
 */
export function normalizeForMatch(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
}

function findOccurrences(content: string, search: string): Array<EditRegionMatch> {
  if (search.length === 0) return []
  const result: Array<EditRegionMatch> = []
  let offset = 0
  while ((offset = content.indexOf(search, offset)) !== -1) {
    result.push({ start: offset, end: offset + search.length })
    offset += search.length
  }
  return result
}

function findLineOccurrences(content: string, search: string): Array<EditRegionMatch> {
  if (search.length === 0) return []
  const trailingNewline = search.endsWith("\n")
  const expected = search.split("\n")
  if (trailingNewline) expected.pop()
  if (expected.length === 0) return []

  const lines = [...content.matchAll(/[^\n]*(?:\n|$)/g)]
    .filter((match) => match[0] !== "")
    .map((match) => {
      const start = match.index ?? 0
      const newline = match[0].endsWith("\n")
      const text = newline ? match[0].slice(0, -1) : match[0]
      return {
        start,
        end: start + match[0].length,
        text,
        contentEnd: start + text.length - (text.endsWith("\r") ? 1 : 0),
        newline
      }
    })

  const candidates = lines.flatMap((line, index) => {
    const actual = lines.slice(index, index + expected.length)
    if (actual.length !== expected.length) return []
    const matchesAll = actual.every(
      (item, lineIndex) =>
        normalizeForMatch(item.text.trimEnd()) ===
        normalizeForMatch((expected[lineIndex] ?? "").trimEnd())
    )
    if (!matchesAll) return []
    const last = actual[actual.length - 1]
    if (!last || (trailingNewline && !last.newline)) return []
    return [{ start: line.start, end: trailingNewline ? last.end : last.contentEnd }]
  })

  return candidates.reduce<Array<EditRegionMatch>>((result, candidate) => {
    if (result.some((match) => match.end > candidate.start && match.start < candidate.end)) {
      return result
    }
    result.push(candidate)
    return result
  }, [])
}

function hasBareLf(text: string): boolean {
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    if (index === 0 || text.charCodeAt(index - 1) !== 13) return true
  }
  return false
}

function dominantLineEnding(text: string, fallback: string): string {
  if (!text.includes(CRLF)) return text.includes("\n") ? "\n" : fallback
  const crlfCount = text.split(CRLF).length - 1
  const lfCount = text.split("\n").length - 1 - crlfCount
  if (crlfCount === lfCount) return fallback
  return crlfCount > lfCount ? CRLF : "\n"
}

/**
 * LCS alignment mapping each line index of `after` to the `before` line index whose
 * line ending it should inherit (kept lines keep their exact ending; in-place changed
 * lines inherit the replaced line's ending; inserted extra lines fall back).
 */
export function alignLines(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>
): ReadonlyArray<number | undefined> {
  const width = after.length + 1
  const table = new Uint32Array((before.length + 1) * width)
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      const diag = table[(i + 1) * width + j + 1] ?? 0
      const down = table[(i + 1) * width + j] ?? 0
      const right = table[i * width + j + 1] ?? 0
      table[i * width + j] = before[i] === after[j] ? diag + 1 : Math.max(down, right)
    }
  }
  const result: Array<number | undefined> = []
  const gap = { before: [] as Array<number>, after: [] as Array<number> }
  const flush = (): void => {
    gap.after.forEach((j, k) => {
      result[j] = gap.before[k]
    })
    gap.before = []
    gap.after = []
  }
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      flush()
      result[j] = i
      j += 1
      i += 1
      continue
    }
    if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      gap.before.push(i)
      i += 1
    } else {
      gap.after.push(j)
      j += 1
    }
  }
  while (i < before.length) {
    gap.before.push(i)
    i += 1
  }
  while (j < after.length) {
    gap.after.push(j)
    j += 1
  }
  flush()
  return result
}

/**
 * Join `replacement` lines (normalized to `\n`) using per-line endings preserved from
 * `region` via LCS alignment, falling back to `fallback` for newly inserted lines.
 */
export function withRegionEndings(region: string, replacement: string, fallback: string): string {
  if (!replacement.includes("\n")) return replacement
  if (!region.includes("\n")) {
    return fallback === "\n" ? replacement : replacement.replaceAll("\n", fallback)
  }
  if (fallback === "\n" && !region.includes(CRLF)) return replacement
  if (fallback === CRLF && !hasBareLf(region)) return replacement.replaceAll("\n", CRLF)
  const before = region.split(/\r?\n/)
  const endings = [...region.matchAll(/\r?\n/g)].map((match) => match[0])
  const after = replacement.split("\n")
  const key = (line: string): string => normalizeForMatch(line.trimEnd())
  const source = alignLines(before.map(key), after.map(key))
  return after
    .map((line, index) => {
      if (index === after.length - 1) return line
      const srcIdx = source[index]
      const preserved = srcIdx !== undefined ? endings[srcIdx] : undefined
      return line + (preserved ?? fallback)
    })
    .join("")
}

function countBefore(positions: ReadonlyArray<number>, offset: number): number {
  let low = 0
  let high = positions.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((positions[middle] ?? 0) < offset) low = middle + 1
    else high = middle
  }
  return low
}

const HTML_ENTITY_DECODE_MAP: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&#X27;": "'",
  "&apos;": "'"
}

const HTML_ENTITY_RE = /&(?:lt|gt|amp|quot|apos|#39|#x27|#X27);/g

/**
 * Single-pass XML/HTML entity decoder (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&#39;`, `&#x27;`, `&apos;`).
 * Never double-unescapes nested sequences such as `&amp;lt;`.
 */
export function unescapeHtmlEntities(
  value: string,
  allowedEntities?: ReadonlySet<string>
): string {
  if (!value.includes("&")) return value
  return value.replace(HTML_ENTITY_RE, (entity) => {
    if (allowedEntities && !allowedEntities.has(entity)) return entity
    return HTML_ENTITY_DECODE_MAP[entity] ?? entity
  })
}

export function extractHtmlEntities(value: string): ReadonlySet<string> {
  if (!value.includes("&")) return new Set()
  return new Set(value.match(HTML_ENTITY_RE) ?? [])
}

function matchTiersInLfView(view: string, search: string): ReadonlyArray<EditRegionMatch> {
  const exact = findOccurrences(view, search)
  if (exact.length > 0) return exact
  const unicode = findOccurrences(normalizeForMatch(view), normalizeForMatch(search))
  if (unicode.length > 0) return unicode
  return findLineOccurrences(view, search)
}

/**
 * 3-tier LF-view matcher with conditional Tier-4 XML/HTML-entity self-healing fallback,
 * mapping matched spans back to exact byte/code-unit offsets in `source` and preserving
 * CRLF / mixed line endings inside replaced regions.
 */
export function matchEditView(
  source: string,
  oldString: string,
  newString: string
): {
  readonly matches: ReadonlyArray<EditRegionMatch>
  readonly replace: (match: EditRegionMatch) => string
  readonly matchedViaHtmlEntities?: boolean | undefined
} {
  const hasCr = source.includes("\r")
  const view = hasCr ? source.replaceAll(CRLF, "\n") : source
  const search = oldString.replaceAll(CRLF, "\n")
  let replacement = newString.replaceAll(CRLF, "\n")

  let found = matchTiersInLfView(view, search)
  let matchedViaHtmlEntities = false

  if (found.length === 0 && search.includes("&")) {
    const presentEntities = extractHtmlEntities(search)
    if (presentEntities.size > 0) {
      const absentEntities = new Set(
        [...presentEntities].filter((entity) => !view.includes(entity))
      )
      // Strictly gate HTML-entity unescaping on `oldString` containing entities absent from `source`.
      if (absentEntities.size > 0) {
        const allEntitiesAbsentFromView = new Set(
          Object.keys(HTML_ENTITY_DECODE_MAP).filter((entity) => !view.includes(entity))
        )
        const unescapedAbsentSearch = unescapeHtmlEntities(search, absentEntities)
        if (unescapedAbsentSearch !== search) {
          const absentMatches = matchTiersInLfView(view, unescapedAbsentSearch)
          if (absentMatches.length > 0) {
            found = absentMatches
            replacement = unescapeHtmlEntities(replacement, allEntitiesAbsentFromView)
            matchedViaHtmlEntities = true
          }
        }
        if (found.length === 0 && absentEntities.size < presentEntities.size) {
          const unescapedAllSearch = unescapeHtmlEntities(search, presentEntities)
          if (unescapedAllSearch !== search) {
            const allMatches = matchTiersInLfView(view, unescapedAllSearch)
            if (allMatches.length > 0) {
              found = allMatches
              replacement = unescapeHtmlEntities(
                replacement,
                new Set([...allEntitiesAbsentFromView, ...presentEntities])
              )
              matchedViaHtmlEntities = true
            }
          }
        }
      }
    }
  }

  if (!hasCr) {
    return {
      matches: found,
      replace: () => replacement,
      ...(matchedViaHtmlEntities ? { matchedViaHtmlEntities: true } : {})
    }
  }

  const removed = [...source.matchAll(/\r\n/g)].map((match, index) => (match.index ?? 0) - index)
  const fileEnding = dominantLineEnding(source, "\n")
  return {
    matches: found.map((match) => ({
      start: match.start + countBefore(removed, match.start),
      end: match.end + countBefore(removed, match.end)
    })),
    replace: (match: EditRegionMatch) => {
      const region = source.slice(match.start, match.end)
      return withRegionEndings(region, replacement, dominantLineEnding(region, fileEnding))
    },
    ...(matchedViaHtmlEntities ? { matchedViaHtmlEntities: true } : {})
  }
}

function countNewlinesBefore(text: string, offset: number): number {
  let count = 0
  for (let idx = text.indexOf("\n"); idx !== -1 && idx < offset; idx = text.indexOf("\n", idx + 1)) {
    count += 1
  }
  return count
}

/**
 * Multiset character 3-gram Sørensen–Dice similarity (`2 * |A ∩ B| / (|A| + |B|)`) in `[0, 1]`.
 * Falls back to `min(|a|, |b|)`-grams when either non-empty string has `< 3` characters.
 */
export function computeTrigramDiceSimilarity(a: string, b: string): number {
  const normA = normalizeForMatch(a.replaceAll(CRLF, "\n"))
  const normB = normalizeForMatch(b.replaceAll(CRLF, "\n"))
  if (normA === normB) return 1
  if (normA.length === 0 || normB.length === 0) return 0

  const gramLen = Math.min(3, normA.length, normB.length)
  const countA = normA.length - gramLen + 1
  const countB = normB.length - gramLen + 1
  if (countA <= 0 || countB <= 0) return 0

  const shorter = countA <= countB ? normA : normB
  const longer = countA <= countB ? normB : normA
  const shorterCount = Math.min(countA, countB)
  const longerCount = Math.max(countA, countB)

  const bag = new Map<string, number>()
  for (let i = 0; i < shorterCount; i += 1) {
    const g = shorter.slice(i, i + gramLen)
    bag.set(g, (bag.get(g) ?? 0) + 1)
  }

  let intersection = 0
  for (let i = 0; i < longerCount; i += 1) {
    const g = longer.slice(i, i + gramLen)
    const rem = bag.get(g)
    if (rem !== undefined && rem > 0) {
      intersection += 1
      bag.set(g, rem - 1)
    }
  }

  return (2 * intersection) / (countA + countB)
}

export interface TrigramDiceWindowMatch {
  /** 1-based inclusive start line in `source`. */
  readonly startLine: number
  /** 1-based inclusive end line in `source`. */
  readonly endLine: number
  /** Exact 3-gram Sørensen–Dice similarity in `[0, 1]`. */
  readonly similarity: number
}

/**
 * True `O(N)` two-pointer sliding character 3-gram Sørensen–Dice search over line windows
 * of `source` (bounded to `<= 512 KB` and `<= 10,000` lines), with `±1`-line boundary trim
 * reranking over the top-5 candidate windows.
 */
export function findBestTrigramDiceWindow(
  source: string,
  oldString: string,
  options?: { readonly minSimilarity?: number | undefined }
): TrigramDiceWindowMatch | undefined {
  if (source.length === 0 || oldString.length === 0) return undefined
  if (Buffer.byteLength(source, "utf8") > MAX_DICE_HINT_SOURCE_BYTES) return undefined

  const view = normalizeForMatch(source.replaceAll(CRLF, "\n"))
  const query = normalizeForMatch(oldString.replaceAll(CRLF, "\n").replace(/\n$/, ""))
  if (query.length === 0) return undefined

  const lines = view.split("\n")
  if (lines.length === 0 || lines.length > MAX_DICE_HINT_LINES) return undefined

  const minSimilarity = options?.minSimilarity ?? DEFAULT_TRIGRAM_DICE_MIN_SIMILARITY
  const queryLines = query.split("\n")
  const windowLines = Math.min(lines.length, Math.max(1, queryLines.length))

  const lineStarts = new Int32Array(lines.length)
  const lineEnds = new Int32Array(lines.length)
  let cursor = 0
  for (let i = 0; i < lines.length; i += 1) {
    lineStarts[i] = cursor
    const len = lines[i]!.length
    lineEnds[i] = cursor + len
    cursor += len + 1
  }

  const numWindows = lines.length - windowLines + 1
  const topCandidates: Array<{ readonly startIdx: number; readonly score: number }> = []
  const recordCandidate = (startIdx: number, score: number): void => {
    if (topCandidates.length < 5) {
      topCandidates.push({ startIdx, score })
      topCandidates.sort((x, y) => y.score - x.score || x.startIdx - y.startIdx)
      return
    }
    const worst = topCandidates[topCandidates.length - 1]!
    if (score > worst.score) {
      topCandidates[topCandidates.length - 1] = { startIdx, score }
      topCandidates.sort((x, y) => y.score - x.score || x.startIdx - y.startIdx)
    }
  }

  if (query.length < 3) {
    for (let s = 0; s < numWindows; s += 1) {
      const l = lineStarts[s]!
      const r = lineEnds[s + windowLines - 1]!
      recordCandidate(s, computeTrigramDiceSimilarity(view.slice(l, r), query))
    }
  } else {
    const queryCounts = new Map<string, number>()
    const queryTrigramCount = query.length - 2
    for (let i = 0; i < queryTrigramCount; i += 1) {
      const g = query.slice(i, i + 3)
      queryCounts.set(g, (queryCounts.get(g) ?? 0) + 1)
    }

    const windowCounts = new Map<string, number>()
    let curLeft = 0
    let curRight = 0
    let intersection = 0

    for (let s = 0; s < numWindows; s += 1) {
      const l = lineStarts[s]!
      const r = lineEnds[s + windowLines - 1]!
      const targetLeft = l
      const targetRight = Math.max(l, r - 2)

      while (curRight < targetRight) {
        const g = view.slice(curRight, curRight + 3)
        const qCount = queryCounts.get(g)
        if (qCount !== undefined) {
          const prev = windowCounts.get(g) ?? 0
          if (prev < qCount) intersection += 1
          windowCounts.set(g, prev + 1)
        }
        curRight += 1
      }

      while (curLeft < targetLeft) {
        const g = view.slice(curLeft, curLeft + 3)
        const qCount = queryCounts.get(g)
        if (qCount !== undefined) {
          const prev = windowCounts.get(g) ?? 0
          if (prev <= qCount && prev > 0) intersection -= 1
          if (prev <= 1) windowCounts.delete(g)
          else windowCounts.set(g, prev - 1)
        }
        curLeft += 1
      }

      const spanLen = r - l
      const score =
        spanLen < 3
          ? computeTrigramDiceSimilarity(view.slice(l, r), query)
          : (2 * intersection) / (queryTrigramCount + (spanLen - 2))
      recordCandidate(s, score)
    }
  }

  if (topCandidates.length === 0) return undefined

  let bestStartIdx = topCandidates[0]!.startIdx
  let bestEndIdx = bestStartIdx + windowLines
  let bestRawSimilarity = topCandidates[0]!.score
  let bestWeighted = bestRawSimilarity

  for (const cand of topCandidates) {
    const baseEnd = cand.startIdx + windowLines
    const variants: ReadonlyArray<readonly [number, number]> = [
      [cand.startIdx, baseEnd - 1],
      [cand.startIdx + 1, baseEnd],
      [cand.startIdx - 1, baseEnd],
      [cand.startIdx, baseEnd + 1]
    ]
    for (const [vStart, vEnd] of variants) {
      if (vStart < 0 || vEnd > lines.length || vEnd <= vStart) continue
      const l = lineStarts[vStart]!
      const r = lineEnds[vEnd - 1]!
      const rawSim = computeTrigramDiceSimilarity(view.slice(l, r), query)
      const weighted = rawSim * 0.95
      if (weighted > bestWeighted) {
        bestWeighted = weighted
        bestRawSimilarity = rawSim
        bestStartIdx = vStart
        bestEndIdx = vEnd
      }
    }
  }

  if (bestRawSimilarity < minSimilarity) return undefined
  return {
    startLine: bestStartIdx + 1,
    endLine: bestEndIdx,
    similarity: bestRawSimilarity
  }
}

/**
 * Detect explicit tab-vs-space or indentation-width mismatches between `oldString` and
 * the target file / candidate window (Junie `detectFormattingIssues` pattern).
 */
export function detectIndentationMismatch(
  source: string,
  oldString: string,
  candidateLines?: ReadonlyArray<string>
): string | undefined {
  const searchLines = oldString.replaceAll(CRLF, "\n").replace(/\n$/, "").split("\n")
  const targetLines =
    candidateLines && candidateLines.length > 0
      ? candidateLines
      : source.replaceAll(CRLF, "\n").split("\n")

  let oldTabs = 0
  let oldSpaces = 0
  for (const line of searchLines) {
    if (/^\t+\S/.test(line)) oldTabs += 1
    else if (/^ +\S/.test(line)) oldSpaces += 1
  }

  let targetTabs = 0
  let targetSpaces = 0
  for (const line of targetLines) {
    if (/^\t+\S/.test(line)) targetTabs += 1
    else if (/^ +\S/.test(line)) targetSpaces += 1
  }

  if (oldSpaces > 0 && oldTabs === 0 && targetTabs > 0 && targetSpaces === 0) {
    return "Indentation mismatch: oldString uses spaces for indentation, whereas the file uses tabs (\\t)."
  }
  if (oldTabs > 0 && oldSpaces === 0 && targetSpaces > 0 && targetTabs === 0) {
    return "Indentation mismatch: oldString uses tabs (\\t) for indentation, whereas the file uses spaces."
  }

  if (
    candidateLines &&
    candidateLines.length === searchLines.length &&
    searchLines.some((l, idx) => {
      const c = candidateLines[idx] ?? ""
      return (
        normalizeForMatch(l.trim()) === normalizeForMatch(c.trim()) &&
        l.trim().length > 0 &&
        normalizeForMatch(l.trimEnd()) !== normalizeForMatch(c.trimEnd())
      )
    })
  ) {
    if ((oldTabs > 0) !== (targetTabs > 0)) {
      return oldTabs > 0
        ? "Indentation mismatch: oldString uses tabs (\\t) where the file uses spaces."
        : "Indentation mismatch: oldString uses spaces where the file uses tabs (\\t)."
    }
    return "Indentation mismatch: leading whitespace width in oldString differs from the file."
  }

  return undefined
}

function formatNumberedHintLines(
  lines: ReadonlyArray<string>,
  from: number,
  to: number,
  options?: {
    readonly similarity?: number | undefined
    readonly enableHashlines?: boolean | undefined
    readonly diagnosticFooter?: string | undefined
  }
): string {
  const maxCodeLines = options?.diagnosticFooter ? HINT_MAX_LINES - 1 : HINT_MAX_LINES
  const safeFrom = Math.max(0, from)
  const safeTo = Math.min(lines.length, Math.min(to, safeFrom + maxCodeLines))
  const startLineNo = safeFrom + 1
  const endLineNo = Math.max(startLineNo, safeTo)
  const pct =
    options?.similarity !== undefined ? Math.round(Math.max(0, Math.min(1, options.similarity)) * 100) : undefined
  const anchorTag =
    options?.enableHashlines === true && safeTo > safeFrom
      ? ` [anchors ${startLineNo}#${computeLineHash(lines[safeFrom] ?? "")}..${endLineNo}#${computeLineHash(lines[safeTo - 1] ?? "")}]`
      : ""
  const header =
    pct !== undefined
      ? `Did you mean lines ${startLineNo}–${endLineNo}? Closest matching lines in file: Closest match at lines ${startLineNo}-${endLineNo} (similarity ${pct}%):${anchorTag}`
      : `Did you mean lines ${startLineNo}–${endLineNo}? Closest matching lines in file:${anchorTag}`

  const rendered = [
    header,
    ...lines.slice(safeFrom, safeTo).map((line, index) => {
      const clipped =
        line.length > HINT_MAX_LINE_LENGTH ? `${line.slice(0, HINT_MAX_LINE_LENGTH)}…` : line
      return `${String(safeFrom + index + 1).padStart(4, " ")} | ${clipped}`
    })
  ]
  if (options?.diagnosticFooter) {
    rendered.push(options.diagnosticFooter)
  }
  return rendered.join("\n")
}

export interface MissHintOptions {
  readonly enableHashlines?: boolean | undefined
  readonly minDiceSimilarity?: number | undefined
}

/**
 * Compute a concise diagnostic hint when `oldString` fails to match:
 * - Reports `"new_string is already present at line N"` when `newString` is already applied.
 * - Runs `O(N)` 3-gram Sørensen–Dice window search + line-voting + tab-vs-space indentation
 *   diagnostics to return `"Did you mean lines X–Y?"` with up to 12 numbered closest lines.
 */
export function missHint(
  source: string,
  oldString: string,
  newString: string,
  options?: MissHintOptions
): string | undefined {
  const view = source.replaceAll(CRLF, "\n")
  const replacement = newString.replaceAll(CRLF, "\n")
  const normView = normalizeForMatch(view)
  const normReplacement = normalizeForMatch(replacement)
  const trimmedReplacement = replacement.trim()
  const normalizedOld = oldString.replaceAll(CRLF, "\n").replace(/\n$/, "")

  const key = (line: string): string => normalizeForMatch(line).replace(/\s+/g, " ").trim()
  const isDistinct = (line: string): boolean => /[\p{L}\p{N}]/u.test(line)
  const lines = view.split("\n")
  const search = normalizedOld.split("\n")

  const positions = new Map<string, Array<number>>()
  lines.forEach((line, index) => {
    const value = key(line)
    if (!isDistinct(value)) return
    const found = positions.get(value)
    if (found) found.push(index)
    else positions.set(value, [index])
  })

  const votes = new Map<number, number>()
  const wanted = search.filter((line, offset) => {
    const value = key(line)
    if (!isDistinct(value)) return false
    for (const index of positions.get(value) ?? []) {
      votes.set(index - offset, (votes.get(index - offset) ?? 0) + 1)
    }
    return true
  }).length

  let bestStart = 0
  let bestCount = 0
  for (const [candidateStart, voteCount] of votes) {
    if (voteCount > bestCount) {
      bestStart = candidateStart
      bestCount = voteCount
    }
  }

  const hasStrongLineVote = wanted > 0 && bestCount > 0 && bestCount * 2 >= wanted

  // Detect already-applied `new_string` and report its exact 1-based line number.
  if (trimmedReplacement.length > 0 && isDistinct(trimmedReplacement)) {
    const foundIdx = normView.indexOf(normReplacement)
    if (
      foundIdx !== -1 &&
      (trimmedReplacement.length >= 16 || (!hasStrongLineVote && trimmedReplacement.length >= 4))
    ) {
      const foundLine = countNewlinesBefore(view, foundIdx) + 1
      return `Hint: new_string is already present at line ${foundLine} (this edit may already be applied).`
    }
  }

  // Primary O(N) 3-gram Sørensen–Dice sliding-window match
  const diceMatch = findBestTrigramDiceWindow(source, normalizedOld, {
    minSimilarity: options?.minDiceSimilarity
  })

  if (hasStrongLineVote) {
    const matched = search.flatMap((line, offset) => {
      const value = key(line)
      const index = bestStart + offset
      return value !== "" && index >= 0 && index < lines.length && key(lines[index] ?? "") === value
        ? [index]
        : []
    })
    if (matched.length > 0) {
      const firstMatched = matched[0] ?? 0
      const lastMatched = matched[matched.length - 1] ?? firstMatched
      const spanStart = Math.max(0, Math.min(firstMatched, bestStart))
      const desiredSpan = Math.min(
        HINT_MAX_LINES,
        Math.max(lastMatched - spanStart + 1, Math.min(search.length, HINT_MAX_LINES))
      )
      const sliceLines = lines.slice(spanStart, spanStart + desiredSpan)
      const indentFooter = detectIndentationMismatch(source, normalizedOld, sliceLines)
      const voteSim = computeTrigramDiceSimilarity(sliceLines.join("\n"), normalizedOld)
      if (diceMatch && diceMatch.similarity > voteSim + 0.05) {
        const dFrom = diceMatch.startLine - 1
        const dTo = diceMatch.endLine
        const dSlice = lines.slice(dFrom, Math.min(dTo, dFrom + HINT_MAX_LINES))
        return formatNumberedHintLines(lines, dFrom, dTo, {
          similarity: diceMatch.similarity,
          enableHashlines: options?.enableHashlines,
          diagnosticFooter: detectIndentationMismatch(source, normalizedOld, dSlice) ?? indentFooter
        })
      }
      return formatNumberedHintLines(lines, spanStart, spanStart + desiredSpan, {
        similarity: Math.max(voteSim, diceMatch?.similarity ?? 0),
        enableHashlines: options?.enableHashlines,
        diagnosticFooter: indentFooter
      })
    }
  }

  if (diceMatch) {
    const dFrom = diceMatch.startLine - 1
    const dTo = diceMatch.endLine
    const dSlice = lines.slice(dFrom, Math.min(dTo, dFrom + HINT_MAX_LINES))
    return formatNumberedHintLines(lines, dFrom, dTo, {
      similarity: diceMatch.similarity,
      enableHashlines: options?.enableHashlines,
      diagnosticFooter: detectIndentationMismatch(source, normalizedOld, dSlice)
    })
  }

  // Secondary token-overlap line-voting fallback for large files (>512 KB, <=5,000 lines)
  if (lines.length <= 5_000) {
    const extractTokens = (text: string): Array<string> =>
      (normalizeForMatch(text).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [])
    const searchTokens = [...new Set(extractTokens(oldString))]
    if (searchTokens.length >= 2) {
      const searchTokenSet = new Set(searchTokens)
      const windowLen = Math.max(1, Math.min(search.length, HINT_MAX_LINES))
      let topWindowStart = -1
      let topOverlap = 0

      const lineTokenSets = lines.map((line) => {
        const matched = new Set<string>()
        for (const tok of extractTokens(line)) {
          if (searchTokenSet.has(tok)) matched.add(tok)
        }
        return matched
      })

      for (let i = 0; i < lines.length; i += 1) {
        const endIdx = Math.min(lines.length, i + windowLen)
        const union = new Set<string>()
        for (let k = i; k < endIdx; k += 1) {
          const setK = lineTokenSets[k]
          if (setK) {
            for (const tok of setK) union.add(tok)
          }
        }
        if (union.size > topOverlap) {
          topOverlap = union.size
          topWindowStart = i
        }
      }

      if (topWindowStart >= 0 && topOverlap * 2 >= searchTokens.length) {
        const from = Math.max(0, topWindowStart - 1)
        const to = Math.min(lines.length, from + Math.min(windowLen + 2, HINT_MAX_LINES))
        const slice = lines.slice(from, to)
        return formatNumberedHintLines(lines, from, to, {
          similarity: computeTrigramDiceSimilarity(slice.join("\n"), normalizedOld),
          enableHashlines: options?.enableHashlines,
          diagnosticFooter: detectIndentationMismatch(source, normalizedOld, slice)
        })
      }
    }
  }

  return detectIndentationMismatch(source, normalizedOld)
}

/**
 * Build a concise 5-line unified diff context snippet (`2` context lines before + changed lines
 * + `2` context lines after) for post-edit verification and external modification notices.
 */
export function buildPostEditDiffSnippet(
  beforeText: string,
  afterText: string,
  maxChangedLines = 8
): string {
  const beforeLines = beforeText.replaceAll(CRLF, "\n").split("\n")
  const afterLines = afterText.replaceAll(CRLF, "\n").split("\n")

  let prefixLen = 0
  const minLen = Math.min(beforeLines.length, afterLines.length)
  while (prefixLen < minLen && beforeLines[prefixLen] === afterLines[prefixLen]) {
    prefixLen += 1
  }

  let suffixLen = 0
  while (
    suffixLen < minLen - prefixLen &&
    beforeLines[beforeLines.length - 1 - suffixLen] ===
      afterLines[afterLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1
  }

  const beforeChangeEnd = beforeLines.length - suffixLen
  const afterChangeEnd = afterLines.length - suffixLen
  const ctxBeforeCount = Math.min(2, prefixLen)
  const ctxAfterCount = Math.min(2, suffixLen)

  const oldStart = prefixLen - ctxBeforeCount + 1
  const newStart = prefixLen - ctxBeforeCount + 1
  const oldCount = beforeChangeEnd - prefixLen + ctxBeforeCount + ctxAfterCount
  const newCount = afterChangeEnd - prefixLen + ctxBeforeCount + ctxAfterCount

  const out: Array<string> = [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`]
  for (let i = prefixLen - ctxBeforeCount; i < prefixLen; i += 1) {
    out.push(`  ${beforeLines[i] ?? ""}`)
  }

  const removedSlice = beforeLines.slice(prefixLen, beforeChangeEnd)
  const shownRemoved = removedSlice.slice(0, maxChangedLines)
  for (const line of shownRemoved) {
    out.push(`- ${line}`)
  }
  if (removedSlice.length > shownRemoved.length) {
    out.push(`  … (${removedSlice.length - shownRemoved.length} more removed line(s))`)
  }

  const addedSlice = afterLines.slice(prefixLen, afterChangeEnd)
  const shownAdded = addedSlice.slice(0, maxChangedLines)
  for (const line of shownAdded) {
    out.push(`+ ${line}`)
  }
  if (addedSlice.length > shownAdded.length) {
    out.push(`  … (${addedSlice.length - shownAdded.length} more added line(s))`)
  }

  for (let i = afterChangeEnd; i < afterChangeEnd + ctxAfterCount; i += 1) {
    out.push(`  ${afterLines[i] ?? ""}`)
  }

  return out.join("\n")
}

const cacheTextSnapshots = new WeakMap<FileStateCache, Map<string, string>>()
const fallbackSessionTrackers = new Map<string, FileStateCache>()

function getSessionFallbackTracker(ctx: {
  readonly sessionId: string
  readonly cwd: string
}): FileStateCache {
  const key = `${ctx.sessionId}\0${normalizeFileStatePath(ctx.cwd)}`
  const existing = fallbackSessionTrackers.get(key)
  if (existing) {
    fallbackSessionTrackers.delete(key)
    fallbackSessionTrackers.set(key, existing)
    return existing
  }
  const created = new FileStateCache({ maxEntries: 64, maxBytes: 8 * 1024 * 1024 })
  fallbackSessionTrackers.set(key, created)
  while (fallbackSessionTrackers.size > MAX_SESSION_TRACKERS) {
    const oldest = fallbackSessionTrackers.keys().next().value
    if (oldest === undefined) break
    fallbackSessionTrackers.delete(oldest)
  }
  return created
}

function recordFileSnapshot(cache: FileStateCache, resolvedPath: string, rawBuf: Buffer): void {
  if (rawBuf.byteLength > MAX_SNAPSHOT_BYTES || !isUtf8(rawBuf)) return
  cache.recordTextSnapshot(resolvedPath, splitUtf8Bom(utf8BodyDecoder.decode(rawBuf)).text)
  let map = cacheTextSnapshots.get(cache)
  if (!map) {
    map = new Map()
    cacheTextSnapshots.set(cache, map)
  }
  const norm = normalizeFileStatePath(resolvedPath)
  map.delete(norm)
  map.set(norm, splitUtf8Bom(utf8BodyDecoder.decode(rawBuf)).text)
  while (map.size > cache.maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function getRecordedFileSnapshot(cache: FileStateCache, resolvedPath: string): string | undefined {
  return (
    cache.getTextSnapshot(resolvedPath) ??
    cacheTextSnapshots.get(cache)?.get(normalizeFileStatePath(resolvedPath))
  )
}

export function formatExternalMutationNote(
  displayPath: string,
  reason: string,
  previousSnapshot: string | undefined,
  currentBuf: Buffer
): string {
  if (
    previousSnapshot !== undefined &&
    currentBuf.byteLength <= MAX_SNAPSHOT_BYTES &&
    isUtf8(currentBuf)
  ) {
    const currentText = splitUtf8Bom(utf8BodyDecoder.decode(currentBuf)).text
    if (currentText !== previousSnapshot) {
      const diff = buildPostEditDiffSnippet(previousSnapshot, currentText, 6)
      return `[FILE_MUTATION_NOTE] '${displayPath}' was modified externally since last read/write (${reason}):\n${diff}`
    }
  }
  return `[FILE_MUTATION_NOTE] '${displayPath}' was modified externally since last read/write (${reason}).`
}

function writeBufferAtomicallySync(targetPath: string, payload: Buffer): void {
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  try {
    fs.writeFileSync(tmpPath, payload)
    fs.renameSync(tmpPath, targetPath)
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // Best-effort cleanup
    }
    throw error
  }
}

async function readSingleTargetFile(
  rawPath: string,
  input: typeof ReadInput.Type,
  ctx: Parameters<WorkspaceTool["executeRaw"]>[1],
  perFileMaxBytes = MAX_READ_BYTES
): Promise<{
  readonly content: string
  readonly preview: string
  readonly ok: boolean
  readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
}> {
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
  const contentHash = computeFileContentHash(rawBuf)
  const activeTracker = ctx.fileStateCache ?? getSessionFallbackTracker(ctx)

  if (ctx.fileStateCache && ctx.fileStateCache.isUnchangedRead(resolved, start, count, stat, contentHash)) {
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
  const useHashlines = ctx.enableHashlines !== false
  const padWidth = String(Math.max(1, end)).length
  const numbered = slice.map((line, idx) =>
    useHashlines
      ? formatHashline(start + idx, line, padWidth)
      : `${String(start + idx).padStart(4, " ")} | ${line}`
  )
  const body = truncateOutput(numbered.join("\n"), perFileMaxBytes)
  activeTracker.recordRead({
    path: resolved,
    dev: stat.dev > 0 ? stat.dev : undefined,
    ino: stat.ino > 0 ? stat.ino : undefined,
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
  recordFileSnapshot(activeTracker, resolved, rawBuf)
  return {
    content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
    preview: `${slice.length} lines`,
    ok: true
  }
}

export const readTool: WorkspaceTool = makeWorkspaceTool({
  name: "read",
  description:
    "Read one UTF-8 text file (`filePath`) or up to 16 files in one batch (`paths`) with 1-based `<line>#<hash> | <content>` Hashline anchors (up to 250 lines per file), or read PNG/JPEG/GIF/WebP images returning multimodal image attachments (auto-downscaled to <5MB and <=2000px).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Workspace-relative, `~/`, or absolute path to a file or image"
      },
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Optional batch of up to 16 file paths to read in a single call"
      },
      offset: { type: "number", description: "Optional 1-based starting line number (default: 1)" },
      limit: {
        type: "number",
        description: "Optional maximum number of lines to read (default: 250)"
      }
    },
    required: []
  },
  inputSchema: ReadInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  validate: (i) => {
    if (i.paths !== undefined) {
      if (i.paths.length === 0) {
        return {
          ok: false,
          error: "Invalid arguments for read: 'paths' array must contain at least one path."
        }
      }
      if (i.paths.length > MAX_BATCH_READ_PATHS) {
        return {
          ok: false,
          error: `Invalid arguments for read: 'paths' supports at most ${MAX_BATCH_READ_PATHS} files per call (received ${i.paths.length}).`
        }
      }
      if (i.paths.some((p) => p.trim().length === 0)) {
        return {
          ok: false,
          error: "Invalid arguments for read: every entry in 'paths' must be a non-empty path."
        }
      }
      return { ok: true }
    }
    return i.filePath?.trim() || i.file_path?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for read: Missing required parameter 'filePath'." }
  },
  summarize: (i) => {
    if (i.paths && i.paths.length > 0) {
      const cleaned = i.paths.map((p) => p.trim()).filter((p) => p.length > 0)
      return cleaned.length <= 3
        ? cleaned.join(", ")
        : `${cleaned.slice(0, 2).join(", ")} (+${cleaned.length - 2} more)`
    }
    const target = i.filePath?.trim() || i.file_path?.trim() || i.path?.trim() || ""
    if (i.offset !== undefined) {
      const end = i.limit !== undefined ? i.offset + i.limit - 1 : undefined
      return `${target}:${i.offset}${end !== undefined ? `-${end}` : ""}`
    }
    return target
  },
  run: async (input, ctx) => {
    if (input.paths !== undefined) {
      if (input.paths.length === 0) {
        return {
          content: "Error: 'paths' array must contain at least one file path.",
          preview: "empty paths",
          ok: false
        }
      }
      if (input.paths.length > MAX_BATCH_READ_PATHS) {
        return {
          content: `Error: 'paths' supports at most ${MAX_BATCH_READ_PATHS} files per call (received ${input.paths.length}).`,
          preview: "too many paths",
          ok: false
        }
      }
      const trimmedPaths = input.paths.map((p) => p.trim())
      if (trimmedPaths.some((p) => p.length === 0)) {
        return {
          content: "Error: every entry in 'paths' must be a non-empty file path.",
          preview: "invalid path",
          ok: false
        }
      }

      if (isWorkspaceConfined(ctx)) {
        const extraRoots =
          typeof ctx.allowedRoots === "function" ? ctx.allowedRoots() : (ctx.allowedRoots ?? [])
        for (const candidate of trimmedPaths) {
          const refusal = checkBroadOrTccScan("read", { filePath: candidate }, ctx.cwd, os.homedir(), {
            confineCwd: true,
            ...(extraRoots.length > 0
              ? { allowedReadPrefixes: extraRoots, allowedWritePrefixes: extraRoots }
              : {})
          })
          if (refusal) {
            return {
              content: refusal,
              preview: "blocked by workspace guard",
              ok: false
            }
          }
        }
      }

      const sections: Array<string> = []
      const allImages: Array<WorkspaceToolImageAttachment> = []
      let okCount = 0
      for (const itemPath of trimmedPaths) {
        try {
          const single = await readSingleTargetFile(itemPath, input, ctx, MAX_READ_BYTES)
          sections.push(single.content)
          if (single.ok) okCount += 1
          if (single.images) allImages.push(...single.images)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (isWorkspaceConfined(ctx) && /escapes|Refused|outside/i.test(msg)) {
            return { content: `Error: ${msg}`, preview: "blocked by workspace guard", ok: false }
          }
          sections.push(`File: ${itemPath}\nError: ${msg}`)
        }
      }

      return {
        content: sections.join("\n\n---\n\n"),
        preview:
          okCount === trimmedPaths.length
            ? `${trimmedPaths.length} file${trimmedPaths.length === 1 ? "" : "s"}`
            : `${okCount}/${trimmedPaths.length} files read`,
        ok: okCount > 0,
        ...(allImages.length > 0 ? { images: allImages } : {})
      }
    }

    const rawPath = input.filePath?.trim() || input.file_path?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    return readSingleTargetFile(rawPath, input, ctx, MAX_READ_BYTES)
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
    "Create or overwrite a UTF-8 file inside the workspace (creates parent directories automatically and runs syntax integrity checks on .ts/.json/.py/.coax). For large files (~200+ lines) or multi-file documents, write one file per turn (or create a concise initial file and expand sections with edit) instead of batching multiple large writes in one response.",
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
    i.filePath?.trim() || i.file_path?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for write: Missing required parameter 'filePath'." },
  summarize: (i) => i.filePath?.trim() || i.file_path?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.file_path?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const canonicalLockKey = normalizeFileStatePath(resolved)

    return fileMutationMutex.withLockPromise(canonicalLockKey, async () => {
      const displayPath = formatToolDisplayPath(ctx.cwd, resolved)
      const activeTracker = ctx.fileStateCache ?? getSessionFallbackTracker(ctx)
      let preserveExistingBom = false
      let externalMutationSuffix = ""
      if (fs.existsSync(resolved)) {
        const existingStat = fs.statSync(resolved)
        if (!existingStat.isFile()) {
          return {
            content: `Error: '${rawPath}' is not a regular file.`,
            preview: "not a file",
            ok: false
          }
        }
        const existingBuf = fs.readFileSync(resolved)
        preserveExistingBom = hasUtf8Bom(existingBuf)
        if (ctx.fileStateCache) {
          if (existingStat.size > 0 || ctx.fileStateCache.has(resolved)) {
            const freshness = ctx.fileStateCache.checkFreshness(resolved, existingStat, existingBuf)
            if (freshness.status === "unread") {
              return {
                content: `Error: File must be read before editing; call read first on '${rawPath}' before overwriting an existing file.\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect existing contents (${formatByteSize(existingStat.size)}) before overwriting.`,
                preview: "read required before write",
                ok: false
              }
            }
            if (freshness.status === "stale") {
              const prevSnap = getRecordedFileSnapshot(ctx.fileStateCache, resolved)
              const extNote = formatExternalMutationNote(
                displayPath,
                freshness.reason,
                prevSnap,
                existingBuf
              )
              return {
                content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).\n${extNote}\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) to refresh the latest disk state before overwriting.`,
                preview: "file modified on disk",
                ok: false
              }
            }
          }
        } else {
          const fallbackFreshness = activeTracker.checkFreshness(resolved, existingStat, existingBuf)
          if (fallbackFreshness.status === "stale") {
            const prevSnap = getRecordedFileSnapshot(activeTracker, resolved)
            externalMutationSuffix = `\n${formatExternalMutationNote(
              displayPath,
              fallbackFreshness.reason,
              prevSnap,
              existingBuf
            )}`
          }
        }
      }
      fs.mkdirSync(path.dirname(resolved), { recursive: true })
      const textToWrite = preserveExistingBom ? joinUtf8Bom(input.content, true) : input.content
      const postBuf = Buffer.from(textToWrite, "utf8")
      writeBufferAtomicallySync(resolved, postBuf)

      const logicalBody = splitUtf8Bom(textToWrite).text
      const lineCount = logicalBody.length === 0 ? 0 : logicalBody.split(/\r?\n/).length
      const postStat = fs.statSync(resolved)
      activeTracker.recordWrite({
        path: resolved,
        dev: postStat.dev > 0 ? postStat.dev : undefined,
        ino: postStat.ino > 0 ? postStat.ino : undefined,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "write",
        lineCount
      })
      recordFileSnapshot(activeTracker, resolved, postBuf)
      const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
      const baseMessage = integrityWarning
        ? `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).\n${integrityWarning}`
        : `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).`
      return {
        content: `${baseMessage}${externalMutationSuffix}`,
        preview: integrityWarning ? `${lineCount} lines · syntax warning` : `${lineCount} lines`,
        ok: true,
        mutated: true
      }
    })
  }
})

export const editTool: WorkspaceTool = makeWorkspaceTool({
  name: "edit",
  description:
    "Edit an existing UTF-8 file using either atomic Hashline anchor hunks (`edits: [{ startAnchor: '42#a7', endAnchor?: '45#c2', op: 'replace' | 'insert_after' | 'delete', content? }]`, preferred for duplicate blocks and multi-hunk updates) or exact string replacement (`oldString`/`newString`, preserves CRLF/LF line endings and UTF-8 BOM, runs syntax integrity checks).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Path to the existing file (relative, `~/`, or absolute)"
      },
      oldString: {
        type: "string",
        description: "Exact existing text to replace (legacy mode when `edits` is omitted)"
      },
      newString: {
        type: "string",
        description: "Replacement text (legacy mode when `edits` is omitted)"
      },
      replaceAll: {
        type: "boolean",
        description: "Replace all occurrences instead of requiring a unique match (default: false)"
      },
      edits: {
        type: "array",
        description:
          "Optional atomic list of Hashline anchor hunks (`<line>#<2-char-hash>` from `read`), applied bottom-up so line offsets never shift",
        items: {
          type: "object",
          properties: {
            startAnchor: {
              type: "string",
              description: "1-based hashline anchor from `read` (e.g. `'42#a7'`, or `'0#00'` with `insert_after` for top of file)"
            },
            endAnchor: {
              type: "string",
              description: "Optional inclusive end hashline anchor for multi-line `replace` or `delete` (defaults to `startAnchor`)"
            },
            op: {
              type: "string",
              enum: ["replace", "insert_after", "delete"],
              description: "Anchor edit operation (`replace`, `insert_after`, or `delete`)"
            },
            content: {
              type: "string",
              description: "Replacement or inserted line(s) (required for `replace` and `insert_after`)"
            }
          },
          required: ["startAnchor", "op"]
        }
      }
    },
    required: ["filePath"]
  },
  inputSchema: EditInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) => {
    const rawPath = i.filePath?.trim() || i.file_path?.trim() || i.path?.trim()
    if (!rawPath) {
      return { ok: false, error: "Invalid arguments for edit: Missing required parameter 'filePath'." }
    }
    if (i.edits !== undefined) {
      if (i.edits.length === 0) {
        return {
          ok: false,
          error: "Invalid arguments for edit: 'edits' array must contain at least one hunk."
        }
      }
      for (let idx = 0; idx < i.edits.length; idx += 1) {
        const hunk = i.edits[idx]!
        const startAnchor = hunk.startAnchor?.trim() || hunk.start_anchor?.trim()
        if (!startAnchor) {
          return {
            ok: false,
            error: `Invalid arguments for edit: Missing required parameter 'edits[${idx}].startAnchor'.`
          }
        }
        if (
          (hunk.op === "replace" || hunk.op === "insert_after") &&
          typeof hunk.content !== "string"
        ) {
          return {
            ok: false,
            error: `Invalid arguments for edit: Missing required parameter 'edits[${idx}].content' for op '${hunk.op}'.`
          }
        }
      }
      return { ok: true }
    }
    const oldStr = i.oldString ?? i.old_string
    if (oldStr === undefined) {
      return { ok: false, error: "Invalid arguments for edit: Missing required parameter 'oldString'." }
    }
    if (oldStr.length === 0) {
      return {
        ok: false,
        error: "Invalid arguments for edit: 'oldString' must not be empty. Use write to create or overwrite a file."
      }
    }
    const newStr = i.newString ?? i.new_string
    if (newStr === undefined) {
      return { ok: false, error: "Invalid arguments for edit: Missing required parameter 'newString'." }
    }
    return { ok: true }
  },
  summarize: (i) => i.filePath?.trim() || i.file_path?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.file_path?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const normalizedEdits: ReadonlyArray<HashlineEditInput> | undefined =
      input.edits !== undefined
        ? input.edits.map((hunk) => ({
            startAnchor: (hunk.startAnchor ?? hunk.start_anchor ?? "").trim(),
            endAnchor: (hunk.endAnchor ?? hunk.end_anchor)?.trim(),
            op: hunk.op as HashlineEditOp,
            content: hunk.content
          }))
        : undefined
    const oldStringRaw = input.oldString ?? input.old_string
    const newStringRaw = input.newString ?? input.new_string
    const replaceAll = (input.replaceAll ?? input.replace_all) === true

    if (normalizedEdits === undefined) {
      if (oldStringRaw === undefined || oldStringRaw.length === 0) {
        return {
          content: "Error: 'oldString' must not be empty. Use write to create or overwrite a file.",
          preview: "empty oldString",
          ok: false
        }
      }
      if (newStringRaw === undefined) {
        return { content: "Error: 'newString' is required.", preview: "missing newString", ok: false }
      }
      if (oldStringRaw === newStringRaw) {
        return {
          content: "Error: No changes to apply: oldString and newString are identical.",
          preview: "identical strings",
          ok: false
        }
      }
    }

    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const canonicalLockKey = normalizeFileStatePath(resolved)

    return fileMutationMutex.withLockPromise(canonicalLockKey, async () => {
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) {
        return {
          content: `Error: '${rawPath}' is not a regular file.`,
          preview: "not a file",
          ok: false
        }
      }
      const rawBuf = fs.readFileSync(resolved)
      const rel = formatToolDisplayPath(ctx.cwd, resolved)
      const activeTracker = ctx.fileStateCache ?? getSessionFallbackTracker(ctx)
      let externalMutationSuffix = ""

      if (ctx.fileStateCache) {
        const freshness = ctx.fileStateCache.checkFreshness(resolved, stat, rawBuf)
        if (freshness.status === "unread" || freshness.status === "stale") {
          const prevSnap =
            freshness.status === "stale"
              ? getRecordedFileSnapshot(ctx.fileStateCache, resolved)
              : undefined
          let refreshedSuffix = ""
          if (normalizedEdits !== undefined && isUtf8(rawBuf)) {
            const currentBody = splitUtf8Bom(utf8BodyDecoder.decode(rawBuf)).text
            const win = buildRefreshedAnchorWindowForEdits(currentBody, normalizedEdits)
            if (win) {
              refreshedSuffix = `\n\n${win.snippet}`
              ctx.fileStateCache.recordRead({
                path: resolved,
                dev: stat.dev > 0 ? stat.dev : undefined,
                ino: stat.ino > 0 ? stat.ino : undefined,
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                offset: win.startLine,
                limit: win.endLine - win.startLine + 1,
                isPartialView: win.startLine > 1 || win.endLine < win.totalLines,
                contentHash: computeFileContentHash(rawBuf),
                byteLength: rawBuf.byteLength,
                readAtMs: Date.now(),
                lineCount: win.totalLines
              })
              recordFileSnapshot(ctx.fileStateCache, resolved, rawBuf)
            }
          }
          const readHint =
            refreshedSuffix.length > 0
              ? refreshedSuffix
              : `\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect '${rel}' (${formatByteSize(stat.size)}).`
          if (freshness.status === "unread") {
            return {
              content: `Error: File must be read before editing; call read first on '${rawPath}'.${readHint}`,
              preview: "read required before edit",
              ok: false
            }
          }
          const extNote = formatExternalMutationNote(rel, freshness.reason, prevSnap, rawBuf)
          return {
            content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).\n${extNote}${readHint}`,
            preview: "file modified on disk",
            ok: false
          }
        }
      } else {
        const fallbackFreshness = activeTracker.checkFreshness(resolved, stat, rawBuf)
        if (fallbackFreshness.status === "stale") {
          const prevSnap = getRecordedFileSnapshot(activeTracker, resolved)
          externalMutationSuffix = `\n${formatExternalMutationNote(
            rel,
            fallbackFreshness.reason,
            prevSnap,
            rawBuf
          )}`
        }
      }

      if (!isUtf8(rawBuf)) {
        return {
          content: `Error: Unable to edit '${rawPath}': file is not valid UTF-8. It was left unchanged because rewriting it as text would replace invalid bytes with U+FFFD.`,
          preview: "invalid utf-8",
          ok: false
        }
      }

      const fileHadBom = hasUtf8Bom(rawBuf)
      const source = splitUtf8Bom(utf8BodyDecoder.decode(rawBuf)).text

      if (normalizedEdits !== undefined) {
        const hashlineRes = applyHashlineEdits(source, normalizedEdits)
        if (!hashlineRes.ok) {
          return {
            content: hashlineRes.error,
            preview: hashlineRes.preview,
            ok: false
          }
        }

        const finalText = fileHadBom ? joinUtf8Bom(hashlineRes.content, true) : hashlineRes.content
        const postBuf = Buffer.from(finalText, "utf8")
        if (postBuf.equals(rawBuf)) {
          return {
            content: `Error: No changes to apply: edit leaves '${rawPath}' unchanged.`,
            preview: "no changes",
            ok: false
          }
        }

        writeBufferAtomicallySync(resolved, postBuf)

        const postStat = fs.statSync(resolved)
        const lineCount =
          hashlineRes.content.length === 0 ? 0 : hashlineRes.content.split(/\r?\n/).length
        activeTracker.recordWrite({
          path: resolved,
          dev: postStat.dev > 0 ? postStat.dev : undefined,
          ino: postStat.ino > 0 ? postStat.ino : undefined,
          mtimeMs: postStat.mtimeMs,
          size: postStat.size,
          contentHash: computeFileContentHash(postBuf),
          byteLength: postBuf.byteLength,
          readAtMs: Date.now(),
          lastOp: "edit",
          lineCount
        })
        recordFileSnapshot(activeTracker, resolved, postBuf)

        const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
        const countLabel =
          hashlineRes.appliedCount === 1
            ? "1 anchor hunk"
            : `${hashlineRes.appliedCount} anchor hunks`
        const relocatedNote =
          hashlineRes.relocatedCount > 0 ? `, ${hashlineRes.relocatedCount} relocated` : ""
        const summaryLabel = `${countLabel}${relocatedNote}`
        const diffSnippet = buildPostEditDiffSnippet(source, hashlineRes.content)
        const parts = [`Edited ${rel} (${summaryLabel}).`]
        if (integrityWarning) parts.push(integrityWarning)
        if (externalMutationSuffix) parts.push(externalMutationSuffix.trimStart())
        parts.push(diffSnippet, FILE_MUTATION_NOTE)
        return {
          content: parts.join("\n"),
          preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
          ok: true,
          mutated: true
        }
      }

      const effectiveOldString =
        fileHadBom && oldStringRaw!.startsWith(UTF8_BOM_CHAR)
          ? oldStringRaw!.slice(1)
          : oldStringRaw!
      const effectiveNewString =
        fileHadBom && newStringRaw!.startsWith(UTF8_BOM_CHAR)
          ? newStringRaw!.slice(1)
          : newStringRaw!

      // Strings that differ only in `\r` explicitly request changing line endings on exact bytes;
      // every other edit matches against the LF view across 3 tiers (+ conditional HTML-entity tier)
      // and preserves region endings.
      const endingsOnly =
        effectiveOldString.replaceAll("\r", "") === effectiveNewString.replaceAll("\r", "")
      const { matches, replace, matchedViaHtmlEntities } = endingsOnly
        ? {
            matches: findOccurrences(source, effectiveOldString),
            replace: () => effectiveNewString,
            matchedViaHtmlEntities: false
          }
        : matchEditView(source, effectiveOldString, effectiveNewString)

      const occurrences = matches.length
      if (occurrences === 0) {
        const hint = missHint(source, effectiveOldString, effectiveNewString, {
          enableHashlines: ctx.enableHashlines !== false
        })
        return {
          content: `Error: oldString was not found in '${rawPath}'.${hint ? `\n\n${hint}` : " Read the file first to get exact text."}`,
          preview: "target not found",
          ok: false
        }
      }
      if (occurrences > 1 && (matchedViaHtmlEntities || !replaceAll)) {
        const matchLines = matches.map((m) => countNewlinesBefore(source, m.start) + 1)
        const lineSummary =
          matchLines.length <= 8
            ? matchLines.join(", ")
            : `${matchLines.slice(0, 8).join(", ")}, …`
        return {
          content: matchedViaHtmlEntities
            ? `Error: oldString matched ${occurrences} locations in '${rawPath}' after HTML-entity unescaping (lines ${lineSummary}). Provide more surrounding context for a unique match.`
            : `Error: oldString matched ${occurrences} locations in '${rawPath}' (lines ${lineSummary}). Provide more surrounding context or set replaceAll: true.`,
          preview: `ambiguous (${occurrences} matches)`,
          ok: false
        }
      }

      const selected = replaceAll ? matches : matches.slice(0, 1)
      const lastMatch = selected[selected.length - 1]
      const replacedBody = [
        ...selected.flatMap((match, index) => [
          source.slice(selected[index - 1]?.end ?? 0, match.start),
          replace(match)
        ]),
        source.slice(lastMatch?.end ?? 0)
      ].join("")

      const finalText = fileHadBom ? joinUtf8Bom(replacedBody, true) : replacedBody
      const postBuf = Buffer.from(finalText, "utf8")

      if (postBuf.equals(rawBuf)) {
        return {
          content: endingsOnly
            ? `Error: No changes to apply: '${rawPath}' already has those line endings.`
            : `Error: No changes to apply: edit leaves '${rawPath}' unchanged.`,
          preview: "no changes",
          ok: false
        }
      }

      writeBufferAtomicallySync(resolved, postBuf)

      const postStat = fs.statSync(resolved)
      const lineCount = replacedBody.length === 0 ? 0 : replacedBody.split(/\r?\n/).length
      activeTracker.recordWrite({
        path: resolved,
        dev: postStat.dev > 0 ? postStat.dev : undefined,
        ino: postStat.ino > 0 ? postStat.ino : undefined,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "edit",
        lineCount
      })
      recordFileSnapshot(activeTracker, resolved, postBuf)

      const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
      const appliedCount = selected.length
      const countLabel = appliedCount === 1 ? "1 replacement" : `${appliedCount} replacements`
      const diffSnippet = buildPostEditDiffSnippet(source, replacedBody)
      const parts = [`Edited ${rel} (${countLabel}).`]
      if (integrityWarning) parts.push(integrityWarning)
      if (externalMutationSuffix) parts.push(externalMutationSuffix.trimStart())
      parts.push(diffSnippet, FILE_MUTATION_NOTE)
      return {
        content: parts.join("\n"),
        preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
        ok: true,
        mutated: true
      }
    })
  }
})
