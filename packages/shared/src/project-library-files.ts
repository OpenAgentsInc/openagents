import { Effect, FileSystem, Path, type PlatformError } from "effect"

/**
 * Shared Project Library file classification, path sanitization,
 * and sandbox `.library/` materialization primitives.
 *
 * Must stay dependency-free and erasable-TypeScript compatible because it is
 * imported by both the browser/Vercel app and the standalone pure-Node Linux
 * Sandbox Bridge (`node --experimental-strip-types src/sandbox/bridge-server.ts`).
 */

export const MAX_LIBRARY_UPLOAD_BYTES = 10 * 1024 * 1024
export const MAX_SANDBOX_LIBRARY_FILES = 32
export const MAX_SANDBOX_LIBRARY_TOTAL_BYTES = 256 * 1024
export const MAX_SANDBOX_LIBRARY_FILE_BYTES = 48 * 1024

export interface SandboxLibraryFile {
  readonly relativePath: string
  readonly content: string
  readonly title: string
  readonly folder: string
  readonly mimeType: string
  readonly pinned?: boolean | undefined
}

export interface SandboxLibrarySourceItem {
  readonly title: string
  readonly folder: string
  readonly content: string
  readonly mimeType: string
  readonly fileName?: string | null | undefined
  readonly pinned?: boolean | undefined
  readonly updatedAtMs?: number | undefined
}

export interface SandboxLibraryPlannedWrite {
  readonly relativePath: string
  readonly content: string
}

export interface SandboxLibraryWritePlan {
  readonly writes: ReadonlyArray<SandboxLibraryPlannedWrite>
  readonly includedFiles: ReadonlyArray<SandboxLibraryFile>
  readonly indexMarkdown: string
  readonly skippedCount: number
}

export interface SandboxLibraryFsAdapter {
  readonly sep: string
  readonly resolve: (...paths: Array<string>) => string
  readonly dirname: (p: string) => string
  readonly mkdirSync: (p: string, options: { readonly recursive: true }) => unknown
  readonly writeFileSync: (p: string, content: string, encoding: "utf8") => void
}

export interface MaterializeSandboxLibraryResult {
  readonly writtenPaths: ReadonlyArray<string>
  readonly skippedCount: number
}

const TEXT_EXACT_MIME_TYPES = new Set<string>([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/xhtml+xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/typescript",
  "application/x-typescript",
  "application/sql",
  "application/graphql",
  "image/svg+xml"
])

const TEXT_EXTENSIONS = new Set<string>([
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".jsonl",
  ".ndjson",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml",
  ".toml",
  ".sql",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".coax",
  ".html",
  ".htm",
  ".css",
  ".svg",
  ".xml",
  ".sh",
  ".ini",
  ".conf",
  ".log"
])

const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".coax": "text/plain",
  ".ini": "text/plain",
  ".conf": "text/plain",
  ".sh": "text/x-shellscript",
  ".json": "application/json",
  ".jsonl": "application/json",
  ".ndjson": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".xml": "application/xml",
  ".sql": "application/sql",
  ".ts": "application/typescript",
  ".tsx": "application/typescript",
  ".js": "application/javascript",
  ".jsx": "application/javascript",
  ".mjs": "application/javascript",
  ".cjs": "application/javascript",
  ".py": "text/x-python",
  ".rs": "text/x-rust",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".zip": "application/zip"
}

const MIME_DEFAULT_EXTENSION: Readonly<Record<string, string>> = {
  "text/markdown": ".md",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  "text/html": ".html",
  "text/css": ".css",
  "text/xml": ".xml",
  "text/yaml": ".yaml",
  "text/x-yaml": ".yaml",
  "text/javascript": ".js",
  "text/typescript": ".ts",
  "text/sql": ".sql",
  "text/x-python": ".py",
  "text/x-rust": ".rs",
  "application/json": ".json",
  "application/ld+json": ".json",
  "application/xml": ".xml",
  "application/xhtml+xml": ".html",
  "application/yaml": ".yaml",
  "application/x-yaml": ".yaml",
  "application/toml": ".toml",
  "application/javascript": ".js",
  "application/x-javascript": ".js",
  "application/typescript": ".ts",
  "application/x-typescript": ".ts",
  "application/sql": ".sql",
  "image/svg+xml": ".svg"
}

const TRUNCATION_NOTICE = "\n\n[Truncated at 48 KB sandbox library limit]\n"
const MAX_SEGMENT_LENGTH = 96
const MAX_RELATIVE_PATH_LENGTH = 240
const MAX_RELATIVE_PATH_SEGMENTS = 4

const utf8Encoder = new TextEncoder()

const utf8ByteLength = (value: string): number => utf8Encoder.encode(value).byteLength

const sliceUtf8Bytes = (value: string, maxBytes: number): string => {
  if (maxBytes <= 0) return ""
  if (utf8ByteLength(value) <= maxBytes) return value
  let low = 0
  let high = value.length
  while (low < high) {
    const mid = (low + high + 1) >> 1
    let end = mid
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1
    }
    if (utf8ByteLength(value.slice(0, end)) <= maxBytes) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  let end = low
  if (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1
    }
  }
  return value.slice(0, end)
}

const truncateContentToByteCap = (content: string, maxBytes: number): string => {
  if (utf8ByteLength(content) <= maxBytes) return content
  const noticeBytes = utf8ByteLength(TRUNCATION_NOTICE)
  if (maxBytes <= noticeBytes) {
    return sliceUtf8Bytes(content, maxBytes)
  }
  return `${sliceUtf8Bytes(content, maxBytes - noticeBytes)}${TRUNCATION_NOTICE}`
}

const normalizeMimeType = (mimeType: string): string => {
  const base = mimeType.split(";")[0] ?? ""
  return base.trim().toLowerCase()
}

const extractFileExtension = (fileName: string): string => {
  const trimmed = fileName.trim()
  if (trimmed.length === 0) return ""
  const parts = trimmed.split(/[/\\]/)
  const base = parts[parts.length - 1] ?? ""
  const lastDot = base.lastIndexOf(".")
  if (lastDot <= 0 || lastDot === base.length - 1) return ""
  return base.slice(lastDot).toLowerCase()
}

const EXTRACTABLE_DOCUMENT_MIME_TYPES = new Set<string>([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/epub+zip",
  "application/rtf",
  "text/rtf"
])

const EXTRACTABLE_DOCUMENT_EXTENSIONS = new Set<string>([
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".epub",
  ".rtf"
])

export const isExtractableDocumentLibraryMimeType = (
  mimeType: string,
  fileName?: string
): boolean => {
  const normalized = normalizeMimeType(mimeType)
  if (EXTRACTABLE_DOCUMENT_MIME_TYPES.has(normalized)) return true
  if (typeof fileName === "string" && fileName.length > 0) {
    const ext = extractFileExtension(fileName)
    if (ext.length > 0 && EXTRACTABLE_DOCUMENT_EXTENSIONS.has(ext)) return true
  }
  return false
}

const looksLikeExtractedDocumentText = (content: string): boolean => {
  const trimmed = content.trim()
  if (trimmed.length === 0) return false
  if (trimmed.startsWith("%PDF-")) return false
  if (trimmed.startsWith("Binary file:")) return false
  if (trimmed.includes("\u0000")) return false
  return true
}

export const isTextLibraryMimeType = (mimeType: string, fileName?: string): boolean => {
  const normalized = normalizeMimeType(mimeType)
  if (normalized.startsWith("text/")) return true
  if (TEXT_EXACT_MIME_TYPES.has(normalized)) return true
  if (
    normalized.endsWith("+json") ||
    normalized.endsWith("+xml") ||
    normalized.endsWith("+yaml")
  ) {
    return true
  }
  if (typeof fileName === "string" && fileName.length > 0) {
    const ext = extractFileExtension(fileName)
    if (ext.length > 0 && TEXT_EXTENSIONS.has(ext)) return true
  }
  return false
}

export const inferLibraryMimeType = (fileName: string, fallback?: string): string => {
  const ext = extractFileExtension(fileName)
  const mapped = ext.length > 0 ? EXTENSION_MIME_MAP[ext] : undefined
  if (mapped !== undefined) return mapped
  if (typeof fallback === "string") {
    const normalized = normalizeMimeType(fallback)
    if (normalized.length > 0) return normalized
  }
  return "application/octet-stream"
}

const sanitizeRawSegment = (raw: string): string => {
  let cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\.{2,}/g, "-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+\./g, ".")
    .replace(/\.{2,}/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "")

  if (cleaned.length > MAX_SEGMENT_LENGTH) {
    const lastDot = cleaned.lastIndexOf(".")
    if (lastDot > 0 && cleaned.length - lastDot <= 12) {
      const ext = cleaned.slice(lastDot)
      const stem = cleaned
        .slice(0, Math.max(1, MAX_SEGMENT_LENGTH - ext.length))
        .replace(/[.-]+$/, "")
      cleaned = stem.length > 0 ? `${stem}${ext}` : cleaned.slice(0, MAX_SEGMENT_LENGTH)
    } else {
      cleaned = cleaned.slice(0, MAX_SEGMENT_LENGTH).replace(/[.-]+$/, "")
    }
  }

  if (cleaned.toLowerCase() === "node_modules") {
    return "node-modules"
  }
  return cleaned
}

export const sanitizeLibrarySegment = (raw: string, fallback: string): string => {
  const cleaned = sanitizeRawSegment(raw)
  if (cleaned.length > 0) return cleaned
  const cleanedFallback = sanitizeRawSegment(fallback)
  return cleanedFallback.length > 0 ? cleanedFallback : "item"
}

export const isSafeLibraryRelativePath = (relativePath: string): boolean => {
  if (relativePath.length === 0 || relativePath.length > MAX_RELATIVE_PATH_LENGTH) return false
  if (relativePath.startsWith("/") || relativePath.startsWith("\\") || relativePath.includes("\\")) {
    return false
  }
  if (/[\x00-\x1f\x7f]/.test(relativePath)) return false
  if (relativePath.toLowerCase() === "index.md") return false
  const segments = relativePath.split("/")
  if (segments.length === 0 || segments.length > MAX_RELATIVE_PATH_SEGMENTS) return false
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment.length > MAX_SEGMENT_LENGTH ||
      segment === "." ||
      segment === ".." ||
      segment.includes("..") ||
      segment.startsWith(".")
    ) {
      return false
    }
    const lower = segment.toLowerCase()
    if (lower === ".git" || lower === "node_modules") return false
  }
  return true
}

const defaultExtensionForMimeType = (mimeType: string): string => {
  const normalized = normalizeMimeType(mimeType)
  const exact = MIME_DEFAULT_EXTENSION[normalized]
  if (exact !== undefined) return exact
  if (normalized.endsWith("+json")) return ".json"
  if (normalized.endsWith("+xml")) return ".xml"
  if (normalized.endsWith("+yaml")) return ".yaml"
  return ".txt"
}

const extractSafeBaseName = (raw: string): string => {
  const parts = raw
    .trim()
    .split(/[/\\]+/)
    .filter((part) => part.length > 0 && part !== "." && part !== "..")
  return parts[parts.length - 1] ?? ""
}

export const buildSandboxLibraryRelativePath = (item: {
  readonly folder: string
  readonly title: string
  readonly fileName?: string | null | undefined
  readonly mimeType: string
}): string => {
  const folder = sanitizeLibrarySegment(item.folder, "General")
  const explicitFileName =
    typeof item.fileName === "string" && item.fileName.trim().length > 0
      ? sanitizeRawSegment(extractSafeBaseName(item.fileName))
      : ""
  let fileSegment =
    explicitFileName.length > 0
      ? explicitFileName
      : sanitizeLibrarySegment(item.title.toLowerCase(), "document")

  if (!/\.[a-zA-Z0-9]{1,10}$/.test(fileSegment)) {
    const ext = defaultExtensionForMimeType(item.mimeType)
    const maxStem = Math.max(1, MAX_SEGMENT_LENGTH - ext.length)
    const stem = fileSegment.slice(0, maxStem).replace(/[.-]+$/, "") || "document"
    fileSegment = `${stem}${ext}`
  }

  return `${folder}/${fileSegment}`
}

const deduplicateRelativePath = (relativePath: string, usedLower: Set<string>): string => {
  if (!usedLower.has(relativePath.toLowerCase())) {
    usedLower.add(relativePath.toLowerCase())
    return relativePath
  }
  const slashIdx = relativePath.lastIndexOf("/")
  const dir = slashIdx >= 0 ? relativePath.slice(0, slashIdx) : ""
  const name = slashIdx >= 0 ? relativePath.slice(slashIdx + 1) : relativePath
  const dotIdx = name.lastIndexOf(".")
  const hasExt = dotIdx > 0 && dotIdx < name.length - 1
  const stem = hasExt ? name.slice(0, dotIdx) : name
  const ext = hasExt ? name.slice(dotIdx) : ""

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const suffixText = `-${suffix}`
    const maxStem = Math.max(1, MAX_SEGMENT_LENGTH - ext.length - suffixText.length)
    const trimmedStem = stem.slice(0, maxStem).replace(/[.-]+$/, "") || "document"
    const nextName = `${trimmedStem}${suffixText}${ext}`
    const candidate = dir.length > 0 ? `${dir}/${nextName}` : nextName
    const lower = candidate.toLowerCase()
    if (!usedLower.has(lower)) {
      usedLower.add(lower)
      return candidate
    }
  }
  return relativePath
}

export const buildSandboxLibraryFiles = (
  items: ReadonlyArray<SandboxLibrarySourceItem>
): ReadonlyArray<SandboxLibraryFile> => {
  const indexed = items.map((item, index) => ({ item, index }))
  indexed.sort((a, b) => {
    const aPinned = a.item.pinned === true ? 1 : 0
    const bPinned = b.item.pinned === true ? 1 : 0
    if (aPinned !== bPinned) return bPinned - aPinned
    const aUpdated = typeof a.item.updatedAtMs === "number" ? a.item.updatedAtMs : 0
    const bUpdated = typeof b.item.updatedAtMs === "number" ? b.item.updatedAtMs : 0
    if (aUpdated !== bUpdated) return bUpdated - aUpdated
    return a.index - b.index
  })

  const result: Array<SandboxLibraryFile> = []
  const usedLower = new Set<string>()
  let totalBytes = 0

  for (const { item } of indexed) {
    if (result.length >= MAX_SANDBOX_LIBRARY_FILES) break
    if (typeof item.content !== "string" || item.content.trim().length === 0) continue
    const fileNameHint = typeof item.fileName === "string" ? item.fileName : undefined
    const isDirectText = isTextLibraryMimeType(item.mimeType, fileNameHint)
    const isExtractedDoc =
      !isDirectText &&
      isExtractableDocumentLibraryMimeType(item.mimeType, fileNameHint) &&
      looksLikeExtractedDocumentText(item.content)
    if (!isDirectText && !isExtractedDoc) continue

    const boundedContent = truncateContentToByteCap(item.content, MAX_SANDBOX_LIBRARY_FILE_BYTES)
    const contentBytes = utf8ByteLength(boundedContent)
    if (contentBytes === 0) continue
    if (totalBytes + contentBytes > MAX_SANDBOX_LIBRARY_TOTAL_BYTES) continue

    const pathSource = isExtractedDoc
      ? {
          ...item,
          fileName:
            typeof item.fileName === "string" && item.fileName.trim().length > 0
              ? `${item.fileName.trim().replace(/\.[^.]+$/, "")}.extracted.md`
              : `${item.title.trim() || "document"}.extracted.md`,
          mimeType: "text/markdown"
        }
      : item
    const baseRelativePath = buildSandboxLibraryRelativePath(pathSource)
    const relativePath = deduplicateRelativePath(baseRelativePath, usedLower)
    if (!isSafeLibraryRelativePath(relativePath)) continue

    totalBytes += contentBytes
    result.push({
      relativePath,
      content: boundedContent,
      title: item.title.trim().slice(0, 200) || relativePath,
      folder: item.folder.trim().slice(0, 100) || "General",
      mimeType: normalizeMimeType(item.mimeType) || inferLibraryMimeType(relativePath),
      ...(item.pinned !== undefined ? { pinned: item.pinned } : {})
    })
  }

  return result
}

export const parseSandboxLibraryFilesPayload = (
  raw: unknown
): ReadonlyArray<SandboxLibraryFile> => {
  if (!Array.isArray(raw)) return []
  const result: Array<SandboxLibraryFile> = []
  const seenLower = new Set<string>()
  let totalBytes = 0

  for (const entry of raw) {
    if (result.length >= MAX_SANDBOX_LIBRARY_FILES) break
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const relativePath = rec["relativePath"]
    const content = rec["content"]
    if (typeof relativePath !== "string" || !isSafeLibraryRelativePath(relativePath)) continue
    const lowerPath = relativePath.toLowerCase()
    if (seenLower.has(lowerPath)) continue
    if (typeof content !== "string" || content.length === 0) continue

    const contentBytes = utf8ByteLength(content)
    if (contentBytes > MAX_SANDBOX_LIBRARY_FILE_BYTES) continue
    if (totalBytes + contentBytes > MAX_SANDBOX_LIBRARY_TOTAL_BYTES) continue

    const rawTitle = typeof rec["title"] === "string" ? rec["title"].trim() : ""
    const rawFolder = typeof rec["folder"] === "string" ? rec["folder"].trim() : ""
    const rawMime = typeof rec["mimeType"] === "string" ? normalizeMimeType(rec["mimeType"]) : ""
    const pinned = typeof rec["pinned"] === "boolean" ? rec["pinned"] : undefined

    const pathSegments = relativePath.split("/")
    const fallbackTitle = pathSegments[pathSegments.length - 1] ?? relativePath
    const fallbackFolder = pathSegments.length > 1 ? (pathSegments[0] ?? "General") : "General"

    seenLower.add(lowerPath)
    totalBytes += contentBytes
    result.push({
      relativePath,
      content,
      title: (rawTitle || fallbackTitle).slice(0, 200),
      folder: (rawFolder || fallbackFolder).slice(0, 100),
      mimeType: (rawMime || inferLibraryMimeType(relativePath)).slice(0, 100),
      ...(pinned !== undefined ? { pinned } : {})
    })
  }

  return result
}

const escapeMarkdownCell = (value: string): string =>
  value.replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").trim()

export const formatSandboxLibraryIndex = (
  files: ReadonlyArray<SandboxLibraryFile>
): string => {
  if (files.length === 0) return ""
  const lines: Array<string> = [
    "# Project Library",
    "",
    "Shared read-only reference documents materialized from the Project Library under `.library/`.",
    "",
    "| Title | Path | Folder | MIME Type |",
    "| --- | --- | --- | --- |"
  ]
  for (const file of files) {
    const titlePrefix = file.pinned ? "[Pinned] " : ""
    const titleCell = escapeMarkdownCell(`${titlePrefix}${file.title}`)
    const pathCell = `\`.library/${escapeMarkdownCell(file.relativePath)}\``
    const folderCell = escapeMarkdownCell(file.folder)
    const mimeCell = `\`${escapeMarkdownCell(file.mimeType)}\``
    lines.push(`| ${titleCell} | ${pathCell} | ${folderCell} | ${mimeCell} |`)
  }
  lines.push("")
  return lines.join("\n")
}

export const planSandboxLibraryWrites = (
  files: ReadonlyArray<SandboxLibraryFile>
): SandboxLibraryWritePlan => {
  const includedFiles: Array<SandboxLibraryFile> = []
  const writes: Array<SandboxLibraryPlannedWrite> = []
  const seenLower = new Set<string>()
  let totalBytes = 0
  let skippedCount = 0

  for (const file of files) {
    if (includedFiles.length >= MAX_SANDBOX_LIBRARY_FILES) {
      skippedCount += 1
      continue
    }
    if (!isSafeLibraryRelativePath(file.relativePath)) {
      skippedCount += 1
      continue
    }
    const lowerPath = file.relativePath.toLowerCase()
    if (seenLower.has(lowerPath)) {
      skippedCount += 1
      continue
    }
    if (typeof file.content !== "string" || file.content.length === 0) {
      skippedCount += 1
      continue
    }
    const contentBytes = utf8ByteLength(file.content)
    if (
      contentBytes > MAX_SANDBOX_LIBRARY_FILE_BYTES ||
      totalBytes + contentBytes > MAX_SANDBOX_LIBRARY_TOTAL_BYTES
    ) {
      skippedCount += 1
      continue
    }

    seenLower.add(lowerPath)
    totalBytes += contentBytes
    includedFiles.push(file)
    writes.push({
      relativePath: file.relativePath,
      content: file.content
    })
  }

  if (includedFiles.length === 0) {
    return {
      writes: [],
      includedFiles: [],
      indexMarkdown: "",
      skippedCount
    }
  }

  const indexMarkdown = formatSandboxLibraryIndex(includedFiles)
  writes.push({
    relativePath: "INDEX.md",
    content: indexMarkdown
  })

  return {
    writes,
    includedFiles,
    indexMarkdown,
    skippedCount
  }
}

export const materializeSandboxLibraryFiles = (
  cwd: string,
  files: ReadonlyArray<SandboxLibraryFile>,
  io: SandboxLibraryFsAdapter
): MaterializeSandboxLibraryResult => {
  const plan = planSandboxLibraryWrites(files)
  if (plan.writes.length === 0) {
    return { writtenPaths: [], skippedCount: plan.skippedCount }
  }
  const libraryRoot = io.resolve(cwd, ".library")
  const libraryPrefix = `${libraryRoot}${io.sep}`
  io.mkdirSync(libraryRoot, { recursive: true })
  const writtenPaths: Array<string> = []
  let skippedCount = plan.skippedCount

  for (const entry of plan.writes) {
    const resolvedPath = io.resolve(libraryRoot, entry.relativePath)
    if (!resolvedPath.startsWith(libraryPrefix)) {
      skippedCount += 1
      continue
    }
    const parentDir = io.dirname(resolvedPath)
    if (parentDir !== libraryRoot && !parentDir.startsWith(libraryPrefix)) {
      skippedCount += 1
      continue
    }
    io.mkdirSync(parentDir, { recursive: true })
    io.writeFileSync(resolvedPath, entry.content, "utf8")
    writtenPaths.push(entry.relativePath)
  }

  return { writtenPaths, skippedCount }
}

/**
 * Effect `FileSystem` + `Path` counterpart of `materializeSandboxLibraryFiles` (zero blocking `fs.*Sync`).
 */
export const materializeSandboxLibraryFilesEffect = (
  cwd: string,
  files: ReadonlyArray<SandboxLibraryFile>
): Effect.Effect<
  MaterializeSandboxLibraryResult,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const plan = planSandboxLibraryWrites(files)
    if (plan.writes.length === 0) {
      return { writtenPaths: [], skippedCount: plan.skippedCount }
    }
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const libraryRoot = pathService.resolve(cwd, ".library")
    const libraryPrefix = `${libraryRoot}${pathService.sep}`
    yield* fs.makeDirectory(libraryRoot, { recursive: true })
    const writtenPaths: Array<string> = []
    let skippedCount = plan.skippedCount

    for (const entry of plan.writes) {
      const resolvedPath = pathService.resolve(libraryRoot, entry.relativePath)
      if (!resolvedPath.startsWith(libraryPrefix)) {
        skippedCount += 1
        continue
      }
      const parentDir = pathService.dirname(resolvedPath)
      if (parentDir !== libraryRoot && !parentDir.startsWith(libraryPrefix)) {
        skippedCount += 1
        continue
      }
      yield* fs.makeDirectory(parentDir, { recursive: true })
      yield* fs.writeFileString(resolvedPath, entry.content)
      writtenPaths.push(entry.relativePath)
    }

    return { writtenPaths, skippedCount }
  })
