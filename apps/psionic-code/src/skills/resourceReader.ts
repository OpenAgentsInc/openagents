/**
 * Layer 3 — Containment-checked Skill Resource Reader, Supporting Manifest Scanner,
 * Binary Asset Guard, and UTF-8 / Line-Boundary Cursor Pagination (#14874 CS-05).
 *
 * Operates uniformly across workspace, global (`~/.agents/skills`), admin, plugin,
 * and virtual in-memory bundled skills (`<bundled>:*`) without requiring external
 * workspace `read` permissions, while enforcing strict `fs.realpathSync` containment
 * inside each skill's canonical directory.
 */
import fs from "node:fs"
import path from "node:path"
import { safeRealpathSync, type SkillMetadata } from "@openagentsinc/agent/skills/index.ts"
import { parseBoundedYamlFrontmatter } from "../plugins/foreignAdapters.ts"
import { scanSkillMarkdown } from "../plugins/skillScan.ts"
import {
  getCuratedBundledSkillContent,
  getCuratedBundledSkillResource,
  getCuratedBundledSkillResources
} from "./bundled/index.ts"
import { isForeignOrPluginSkill } from "./roots.ts"

export const SUPPORTING_RESOURCE_DIRS = ["references", "scripts", "assets"] as const
export type SupportingResourceCategory = (typeof SUPPORTING_RESOURCE_DIRS)[number]

const SUPPORTING_RESOURCE_DIR_SET = new Set<string>(SUPPORTING_RESOURCE_DIRS)

export const MAX_MANIFEST_ENTRIES = 64
export const MAX_RESOURCE_DEPTH = 4
export const DEFAULT_SKILL_PAGE_MAX_BYTES = 128 * 1024
export const HARD_MAX_SKILL_PAGE_BYTES = 512 * 1024

const MIN_SKILL_PAGE_BYTES = 16
const MAX_MANIFEST_SCAN_TOTAL = 512
const BINARY_PROBE_BYTES = 8 * 1024
const MAX_SKILL_TEXT_RESOURCE_BYTES = 16 * 1024 * 1024

const KNOWN_BINARY_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".tiff": "image/tiff",
  ".tif": "image/tiff",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".jar": "application/java-archive",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".bz2": "application/x-bzip2",
  ".xz": "application/x-xz",
  ".zst": "application/zstd",
  ".7z": "application/x-7z-compressed",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".exe": "application/octet-stream",
  ".dll": "application/octet-stream",
  ".so": "application/octet-stream",
  ".dylib": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".pyc": "application/octet-stream",
  ".class": "application/octet-stream",
  ".o": "application/octet-stream",
  ".a": "application/octet-stream",
  ".sqlite": "application/vnd.sqlite3",
  ".db": "application/octet-stream"
}

export type SkillEntryRef = Pick<SkillMetadata<unknown>, "name" | "skillPath" | "source"> & {
  readonly sourceDir?: string | undefined
}

export interface ListSkillResourcesOptions {
  readonly maxEntries?: number | undefined
  readonly maxDepth?: number | undefined
}

export interface SkillSupportingResourceManifest {
  readonly skillRoot: string
  readonly isBundled: boolean
  readonly entries: ReadonlyArray<string>
  readonly byCategory: {
    readonly references: ReadonlyArray<string>
    readonly scripts: ReadonlyArray<string>
    readonly assets: ReadonlyArray<string>
  }
  readonly totalCount: number
  readonly truncatedCount: number
}

export interface PaginateSkillTextOptions {
  readonly cursor?: string | undefined
  readonly maxBytes?: number | undefined
}

export type PaginateSkillTextResult =
  | {
      readonly ok: true
      readonly content: string
      readonly byteOffset: number
      readonly pageByteLength: number
      readonly byteLength: number
      readonly hasMore: boolean
      readonly nextCursor?: string | undefined
    }
  | {
      readonly ok: false
      readonly code: "invalid_cursor"
      readonly message: string
    }

export type SkillResourceErrorCode =
  | "invalid_resource_path"
  | "path_traversal"
  | "symlink_escape"
  | "unsupported_resource_dir"
  | "not_found"
  | "not_a_file"
  | "invalid_cursor"
  | "resource_too_large"
  | "read_error"

export type ReadSkillResourceResult =
  | {
      readonly ok: true
      readonly isBinary: false
      readonly resourcePath: string
      readonly skillRoot: string
      readonly content: string
      readonly byteOffset: number
      readonly pageByteLength: number
      readonly byteLength: number
      readonly hasMore: boolean
      readonly nextCursor?: string | undefined
    }
  | {
      readonly ok: true
      readonly isBinary: true
      readonly resourcePath: string
      readonly skillRoot: string
      readonly byteLength: number
      readonly mimeHint: string
      readonly hasMore: false
    }
  | {
      readonly ok: false
      readonly code: SkillResourceErrorCode
      readonly resourcePath: string
      readonly skillRoot: string
      readonly message: string
    }

export type ReadPaginatedSkillMarkdownResult =
  | {
      readonly ok: true
      readonly skillRoot: string
      readonly content: string
      readonly byteOffset: number
      readonly pageByteLength: number
      readonly byteLength: number
      readonly hasMore: boolean
      readonly nextCursor?: string | undefined
    }
  | {
      readonly ok: false
      readonly code: "not_found" | "invalid_cursor" | "resource_too_large" | "read_error"
      readonly skillRoot: string
      readonly message: string
    }

export function isBundledVirtualSkill(skill: SkillEntryRef): boolean {
  return (
    skill.source === "bundled" ||
    skill.skillPath.startsWith("<bundled>:") ||
    skill.skillPath.startsWith("bundled://")
  )
}

export function resolveCanonicalSkillRoot(skill: SkillEntryRef): string {
  if (isBundledVirtualSkill(skill)) {
    if (
      skill.skillPath.startsWith("<bundled>:") ||
      skill.skillPath.startsWith("bundled://")
    ) {
      return path.posix.dirname(skill.skillPath)
    }
    return `<bundled>:${skill.name.toLowerCase()}`
  }
  return safeRealpathSync(path.dirname(skill.skillPath))
}

function compareLexicographic(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function isStrictlyInsideRealDir(candidateReal: string, baseDirReal: string): boolean {
  const prefix = baseDirReal.endsWith(path.sep) ? baseDirReal : `${baseDirReal}${path.sep}`
  return candidateReal.startsWith(prefix) && candidateReal.length > prefix.length
}

function detectBinaryFromProbe(probe: Buffer, resourcePath: string): string | undefined {
  if (
    probe.byteLength >= 8 &&
    probe[0] === 0x89 &&
    probe[1] === 0x50 &&
    probe[2] === 0x4e &&
    probe[3] === 0x47 &&
    probe[4] === 0x0d &&
    probe[5] === 0x0a &&
    probe[6] === 0x1a &&
    probe[7] === 0x0a
  ) {
    return "image/png"
  }
  if (probe.byteLength >= 3 && probe[0] === 0xff && probe[1] === 0xd8 && probe[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    probe.byteLength >= 6 &&
    probe[0] === 0x47 &&
    probe[1] === 0x49 &&
    probe[2] === 0x46 &&
    probe[3] === 0x38 &&
    (probe[4] === 0x37 || probe[4] === 0x39) &&
    probe[5] === 0x61
  ) {
    return "image/gif"
  }
  if (
    probe.byteLength >= 12 &&
    probe.subarray(0, 4).toString("latin1") === "RIFF" &&
    probe.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp"
  }
  if (probe.byteLength >= 5 && probe.subarray(0, 5).toString("latin1") === "%PDF-") {
    return "application/pdf"
  }
  if (
    probe.byteLength >= 4 &&
    probe[0] === 0x50 &&
    probe[1] === 0x4b &&
    ((probe[2] === 0x03 && probe[3] === 0x04) || (probe[2] === 0x05 && probe[3] === 0x06))
  ) {
    return "application/zip"
  }
  if (probe.byteLength >= 2 && probe[0] === 0x1f && probe[1] === 0x8b) {
    return "application/gzip"
  }
  if (
    probe.byteLength >= 4 &&
    probe[0] === 0x00 &&
    probe[1] === 0x61 &&
    probe[2] === 0x73 &&
    probe[3] === 0x6d
  ) {
    return "application/wasm"
  }
  if (probe.byteLength >= 4 && probe.subarray(0, 4).toString("latin1") === "wOF2") {
    return "font/woff2"
  }
  if (probe.byteLength >= 4 && probe.subarray(0, 4).toString("latin1") === "wOFF") {
    return "font/woff"
  }
  if (
    probe.byteLength >= 4 &&
    probe[0] === 0x00 &&
    probe[1] === 0x00 &&
    probe[2] === 0x01 &&
    probe[3] === 0x00
  ) {
    return "image/x-icon"
  }

  const ext = path.posix.extname(resourcePath).toLowerCase()
  if (Object.hasOwn(KNOWN_BINARY_MIME_BY_EXT, ext)) {
    return KNOWN_BINARY_MIME_BY_EXT[ext]
  }

  if (probe.includes(0x00)) {
    return "application/octet-stream"
  }

  return undefined
}

function clampPageMaxBytes(rawMaxBytes: number | undefined): number {
  if (rawMaxBytes === undefined || !Number.isFinite(rawMaxBytes)) {
    return DEFAULT_SKILL_PAGE_MAX_BYTES
  }
  return Math.max(
    MIN_SKILL_PAGE_BYTES,
    Math.min(HARD_MAX_SKILL_PAGE_BYTES, Math.floor(rawMaxBytes))
  )
}

function parseByteOffsetCursor(
  rawCursor: string | undefined,
  totalBytes: number,
  buf: Buffer
): { readonly ok: true; readonly offset: number } | { readonly ok: false; readonly message: string } {
  if (rawCursor === undefined) {
    return { ok: true, offset: 0 }
  }
  const trimmed = rawCursor.trim()
  if (trimmed.length === 0) {
    return { ok: true, offset: 0 }
  }
  const match = /^(?:offset:)?(\d+)$/i.exec(trimmed)
  if (!match) {
    return {
      ok: false,
      message: `Invalid pagination cursor '${rawCursor}'. Expected 'offset:<byteOffset>'.`
    }
  }
  const offset = Number.parseInt(match[1]!, 10)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > totalBytes) {
    return {
      ok: false,
      message: `Pagination cursor '${rawCursor}' is out of bounds for resource size (${totalBytes} bytes).`
    }
  }
  if (offset < totalBytes && (buf[offset]! & 0xc0) === 0x80) {
    return {
      ok: false,
      message: `Pagination cursor '${rawCursor}' does not align to a valid UTF-8 character boundary.`
    }
  }
  return { ok: true, offset }
}

export function paginateSkillBuffer(
  buf: Buffer,
  options: PaginateSkillTextOptions = {}
): PaginateSkillTextResult {
  const totalBytes = buf.byteLength
  const parsedCursor = parseByteOffsetCursor(options.cursor, totalBytes, buf)
  if (!parsedCursor.ok) {
    return {
      ok: false,
      code: "invalid_cursor",
      message: parsedCursor.message
    }
  }

  const startByte = parsedCursor.offset
  const maxBytes = clampPageMaxBytes(options.maxBytes)

  if (startByte + maxBytes >= totalBytes) {
    const slice = buf.subarray(startByte, totalBytes)
    return {
      ok: true,
      content: slice.toString("utf8"),
      byteOffset: startByte,
      pageByteLength: slice.byteLength,
      byteLength: totalBytes,
      hasMore: false
    }
  }

  let candidateEnd = startByte + maxBytes
  // Step backward off any UTF-8 continuation byte (10xxxxxx) so multi-byte sequences never tear.
  while (candidateEnd > startByte && (buf[candidateEnd]! & 0xc0) === 0x80) {
    candidateEnd -= 1
  }

  // Prefer slicing cleanly after a newline (`\n`) in the second half of the page window.
  let endByte = candidateEnd
  const lineSearchFloor = startByte + Math.floor((candidateEnd - startByte) * 0.5)
  for (let idx = candidateEnd - 1; idx >= lineSearchFloor; idx -= 1) {
    if (buf[idx] === 0x0a) {
      endByte = idx + 1
      break
    }
  }

  // Guarantee forward progress even on degenerate micro-windows.
  if (endByte <= startByte) {
    endByte = startByte + 1
    while (endByte < totalBytes && (buf[endByte]! & 0xc0) === 0x80) {
      endByte += 1
    }
  }

  const slice = buf.subarray(startByte, endByte)
  const hasMore = endByte < totalBytes
  return {
    ok: true,
    content: slice.toString("utf8"),
    byteOffset: startByte,
    pageByteLength: slice.byteLength,
    byteLength: totalBytes,
    hasMore,
    ...(hasMore ? { nextCursor: `offset:${endByte}` } : {})
  }
}

export function paginateSkillText(
  content: string,
  options: PaginateSkillTextOptions = {}
): PaginateSkillTextResult {
  return paginateSkillBuffer(Buffer.from(content, "utf8"), options)
}

export type ValidatedResourcePathResult =
  | {
      readonly ok: true
      readonly normalizedPath: string
      readonly category: SupportingResourceCategory
      readonly segments: ReadonlyArray<string>
    }
  | {
      readonly ok: false
      readonly code: "invalid_resource_path" | "path_traversal" | "unsupported_resource_dir"
      readonly message: string
    }

export function validateSkillResourceRelativePath(resourcePath: string): ValidatedResourcePathResult {
  const trimmed = resourcePath.trim()
  if (trimmed.length === 0 || trimmed === "." || trimmed === "./") {
    return {
      ok: false,
      code: "invalid_resource_path",
      message: "Supporting resource path must not be empty."
    }
  }
  if (trimmed.includes("\0") || /%00/i.test(trimmed)) {
    return {
      ok: false,
      code: "path_traversal",
      message: "Rejected resource path containing NUL byte."
    }
  }
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    trimmed.includes("\\") ||
    /^[A-Za-z]:/.test(trimmed) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed) ||
    /%(?:2e|2f|5c)/i.test(trimmed)
  ) {
    return {
      ok: false,
      code: "path_traversal",
      message: `Rejected unsafe resource path '${resourcePath}': absolute paths, URL schemes, backslashes, and encoded traversal sequences are forbidden.`
    }
  }

  const withoutDotSlash = trimmed.startsWith("./") ? trimmed.slice(2) : trimmed
  if (withoutDotSlash.length === 0) {
    return {
      ok: false,
      code: "invalid_resource_path",
      message: "Supporting resource path must name a file under references/, scripts/, or assets/."
    }
  }

  const segments = withoutDotSlash.split("/")
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === ".." || seg.includes("..")) {
      return {
        ok: false,
        code: "path_traversal",
        message: `Rejected path traversal in skill resource '${resourcePath}'.`
      }
    }
  }

  const topDir = segments[0]!
  if (!SUPPORTING_RESOURCE_DIR_SET.has(topDir) || segments.length < 2) {
    return {
      ok: false,
      code: "unsupported_resource_dir",
      message: `Supporting resource '${resourcePath}' must reside under 'references/', 'scripts/', or 'assets/'.`
    }
  }

  return {
    ok: true,
    normalizedPath: segments.join("/"),
    category: topDir as SupportingResourceCategory,
    segments
  }
}

function buildCategorizedManifest(
  skillRoot: string,
  isBundled: boolean,
  sortedAll: ReadonlyArray<string>,
  maxEntries: number
): SkillSupportingResourceManifest {
  const entries = sortedAll.slice(0, maxEntries)
  const truncatedCount = Math.max(0, sortedAll.length - entries.length)
  return {
    skillRoot,
    isBundled,
    entries,
    byCategory: {
      references: entries.filter((p) => p.startsWith("references/")),
      scripts: entries.filter((p) => p.startsWith("scripts/")),
      assets: entries.filter((p) => p.startsWith("assets/"))
    },
    totalCount: sortedAll.length,
    truncatedCount
  }
}

export function listSkillSupportingResources(
  skill: SkillEntryRef,
  options: ListSkillResourcesOptions = {}
): SkillSupportingResourceManifest {
  const maxEntries = Math.max(
    1,
    Math.min(256, Math.floor(options.maxEntries ?? MAX_MANIFEST_ENTRIES))
  )
  const maxDepth = Math.max(
    1,
    Math.min(8, Math.floor(options.maxDepth ?? MAX_RESOURCE_DEPTH))
  )
  const isBundled = isBundledVirtualSkill(skill)

  if (isBundled) {
    const skillRoot = resolveCanonicalSkillRoot(skill)
    const resources =
      getCuratedBundledSkillResources(skill.skillPath) ??
      getCuratedBundledSkillResources(skill.name)
    if (!resources) {
      return buildCategorizedManifest(skillRoot, true, [], maxEntries)
    }
    const validPaths = Object.keys(resources)
      .map((rawKey) => validateSkillResourceRelativePath(rawKey))
      .filter((v): v is Extract<ValidatedResourcePathResult, { readonly ok: true }> => v.ok)
      .map((v) => v.normalizedPath)
      .sort(compareLexicographic)
    return buildCategorizedManifest(skillRoot, true, validPaths, maxEntries)
  }

  const rawDir = path.dirname(skill.skillPath)
  let skillDirReal: string
  try {
    skillDirReal = fs.realpathSync(rawDir)
  } catch {
    return buildCategorizedManifest(rawDir, false, [], maxEntries)
  }

  const collected: Array<string> = []

  const walkSubtree = (
    currentDirReal: string,
    relPrefixPosix: string,
    depth: number,
    ancestors: ReadonlySet<string>
  ): void => {
    if (collected.length >= MAX_MANIFEST_SCAN_TOTAL) return
    let dirents: Array<fs.Dirent>
    try {
      dirents = fs.readdirSync(currentDirReal, { withFileTypes: true })
    } catch {
      return
    }
    dirents.sort((a, b) => compareLexicographic(a.name, b.name))

    for (const dirent of dirents) {
      if (collected.length >= MAX_MANIFEST_SCAN_TOTAL) break
      if (dirent.name === ".DS_Store") continue
      const candidatePath = path.join(currentDirReal, dirent.name)
      const relPosix = `${relPrefixPosix}/${dirent.name}`
      let targetReal: string
      try {
        targetReal = fs.realpathSync(candidatePath)
      } catch {
        // Broken symlink or vanished entry — skip safely.
        continue
      }
      if (!isStrictlyInsideRealDir(targetReal, skillDirReal)) {
        // Skip symlinks escaping `realpathSync(skillDir)`.
        continue
      }
      let stat: fs.Stats
      try {
        stat = fs.statSync(targetReal)
      } catch {
        continue
      }
      if (stat.isFile()) {
        collected.push(relPosix)
      } else if (stat.isDirectory() && depth < maxDepth && !ancestors.has(targetReal)) {
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(targetReal)
        walkSubtree(targetReal, relPosix, depth + 1, nextAncestors)
      }
    }
  }

  for (const category of SUPPORTING_RESOURCE_DIRS) {
    if (collected.length >= MAX_MANIFEST_SCAN_TOTAL) break
    const categoryPath = path.join(skillDirReal, category)
    let categoryReal: string
    try {
      categoryReal = fs.realpathSync(categoryPath)
    } catch {
      continue
    }
    if (!isStrictlyInsideRealDir(categoryReal, skillDirReal)) {
      continue
    }
    try {
      if (!fs.statSync(categoryReal).isDirectory()) continue
    } catch {
      continue
    }
    walkSubtree(categoryReal, category, 1, new Set([skillDirReal, categoryReal]))
  }

  collected.sort(compareLexicographic)
  return buildCategorizedManifest(skillDirReal, false, collected, maxEntries)
}

export function hasSkillSupportingResources(skill: SkillEntryRef): boolean {
  return listSkillSupportingResources(skill, { maxEntries: 1 }).totalCount > 0
}

export function readPaginatedSkillMarkdown(
  skill: SkillEntryRef,
  options: PaginateSkillTextOptions = {}
): ReadPaginatedSkillMarkdownResult {
  const skillRoot = resolveCanonicalSkillRoot(skill)
  if (isBundledVirtualSkill(skill)) {
    const raw =
      getCuratedBundledSkillContent(skill.skillPath) ??
      getCuratedBundledSkillContent(skill.name)
    if (raw === undefined || raw.trim().length === 0) {
      return {
        ok: false,
        code: "not_found",
        skillRoot,
        message: `Bundled skill '${skill.name}' content not found at ${skill.skillPath}.`
      }
    }
    const page = paginateSkillText(raw, options)
    if (!page.ok) {
      return {
        ok: false,
        code: "invalid_cursor",
        skillRoot,
        message: page.message
      }
    }
    return {
      ok: true,
      skillRoot,
      content: page.content,
      byteOffset: page.byteOffset,
      pageByteLength: page.pageByteLength,
      byteLength: page.byteLength,
      hasMore: page.hasMore,
      ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {})
    }
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(skill.skillPath)
  } catch {
    return {
      ok: false,
      code: "not_found",
      skillRoot,
      message: `Failed to read ${skill.skillPath}.`
    }
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      code: "not_found",
      skillRoot,
      message: `Skill path ${skill.skillPath} is not a regular file.`
    }
  }
  if (stat.size > MAX_SKILL_TEXT_RESOURCE_BYTES) {
    return {
      ok: false,
      code: "resource_too_large",
      skillRoot,
      message: `Skill file ${skill.skillPath} (${stat.size} bytes) exceeds maximum supported text size.`
    }
  }

  let rawBuf: Buffer
  try {
    rawBuf = fs.readFileSync(skill.skillPath)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      code: "read_error",
      skillRoot,
      message: `Failed to read ${skill.skillPath}: ${detail}`
    }
  }

  const rawText = rawBuf.toString("utf8")
  if (rawText.trim().length === 0) {
    return {
      ok: false,
      code: "not_found",
      skillRoot,
      message: `Skill file ${skill.skillPath} is empty.`
    }
  }

  try {
    parseBoundedYamlFrontmatter(rawText, { filePath: skill.skillPath })
  } catch (err) {
    return {
      ok: false,
      code: "resource_too_large",
      skillRoot,
      message: err instanceof Error ? err.message : String(err)
    }
  }

  const enforceUntrustedGuard = isForeignOrPluginSkill(skill)
  const scanned = scanSkillMarkdown(rawText, {
    skillPath: skill.skillPath,
    enforceGuardHeuristics: enforceUntrustedGuard
  })
  if (enforceUntrustedGuard && !scanned.passed) {
    return {
      ok: false,
      code: "read_error",
      skillRoot,
      message: `Skill '${skill.name}' failed SkillScan security validation.`
    }
  }

  const sanitizedBuf = Buffer.from(scanned.normalizedText, "utf8")
  const page = paginateSkillBuffer(sanitizedBuf, options)
  if (!page.ok) {
    return {
      ok: false,
      code: "invalid_cursor",
      skillRoot,
      message: page.message
    }
  }
  return {
    ok: true,
    skillRoot,
    content: page.content,
    byteOffset: page.byteOffset,
    pageByteLength: page.pageByteLength,
    byteLength: page.byteLength,
    hasMore: page.hasMore,
    ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {})
  }
}

export function readSkillResource(
  skill: SkillEntryRef,
  resourcePath: string,
  options: PaginateSkillTextOptions = {}
): ReadSkillResourceResult {
  const initialRoot = resolveCanonicalSkillRoot(skill)
  const validated = validateSkillResourceRelativePath(resourcePath)
  if (!validated.ok) {
    return {
      ok: false,
      code: validated.code,
      resourcePath: resourcePath.trim(),
      skillRoot: initialRoot,
      message: validated.message
    }
  }

  const { normalizedPath, segments } = validated

  if (isBundledVirtualSkill(skill)) {
    const content =
      getCuratedBundledSkillResource(skill.skillPath, normalizedPath) ??
      getCuratedBundledSkillResource(skill.name, normalizedPath)
    if (content === undefined) {
      return {
        ok: false,
        code: "not_found",
        resourcePath: normalizedPath,
        skillRoot: initialRoot,
        message: `Bundled skill '${skill.name}' has no supporting resource '${normalizedPath}'.`
      }
    }
    const buf = Buffer.from(content, "utf8")
    const probe = buf.subarray(0, Math.min(buf.byteLength, BINARY_PROBE_BYTES))
    const binaryMime = detectBinaryFromProbe(probe, normalizedPath)
    if (binaryMime !== undefined) {
      return {
        ok: true,
        isBinary: true,
        resourcePath: normalizedPath,
        skillRoot: initialRoot,
        byteLength: buf.byteLength,
        mimeHint: binaryMime,
        hasMore: false
      }
    }
    const page = paginateSkillBuffer(buf, options)
    if (!page.ok) {
      return {
        ok: false,
        code: "invalid_cursor",
        resourcePath: normalizedPath,
        skillRoot: initialRoot,
        message: page.message
      }
    }
    return {
      ok: true,
      isBinary: false,
      resourcePath: normalizedPath,
      skillRoot: initialRoot,
      content: page.content,
      byteOffset: page.byteOffset,
      pageByteLength: page.pageByteLength,
      byteLength: page.byteLength,
      hasMore: page.hasMore,
      ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {})
    }
  }

  let skillDirReal: string
  try {
    skillDirReal = fs.realpathSync(path.dirname(skill.skillPath))
  } catch {
    return {
      ok: false,
      code: "not_found",
      resourcePath: normalizedPath,
      skillRoot: initialRoot,
      message: `Skill directory for '${skill.name}' does not exist.`
    }
  }

  const candidate = path.join(skillDirReal, ...segments)
  if (!isStrictlyInsideRealDir(candidate, skillDirReal)) {
    return {
      ok: false,
      code: "path_traversal",
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      message: `Rejected path traversal outside skill directory for '${normalizedPath}'.`
    }
  }

  // Walk every path prefix segment to catch intermediate and leaf symlinks escaping `skillDirReal`
  // before reading any target metadata or bytes.
  let prefixCursor = skillDirReal
  for (const seg of segments) {
    prefixCursor = path.join(prefixCursor, seg)
    let lstat: fs.Stats
    try {
      lstat = fs.lstatSync(prefixCursor)
    } catch {
      return {
        ok: false,
        code: "not_found",
        resourcePath: normalizedPath,
        skillRoot: skillDirReal,
        message: `Skill resource '${normalizedPath}' not found in '${skill.name}'.`
      }
    }
    if (lstat.isSymbolicLink()) {
      let linkReal: string
      try {
        linkReal = fs.realpathSync(prefixCursor)
      } catch {
        try {
          const rawTarget = fs.readlinkSync(prefixCursor)
          const resolvedBroken = path.resolve(path.dirname(prefixCursor), rawTarget)
          if (!isStrictlyInsideRealDir(resolvedBroken, skillDirReal)) {
            return {
              ok: false,
              code: "symlink_escape",
              resourcePath: normalizedPath,
              skillRoot: skillDirReal,
              message: `Security error: symlink '${normalizedPath}' escapes skill root '${skillDirReal}'.`
            }
          }
        } catch {
          // Fall through to not_found when broken link target cannot be read.
        }
        return {
          ok: false,
          code: "not_found",
          resourcePath: normalizedPath,
          skillRoot: skillDirReal,
          message: `Skill resource '${normalizedPath}' points to a missing target.`
        }
      }
      if (!isStrictlyInsideRealDir(linkReal, skillDirReal)) {
        return {
          ok: false,
          code: "symlink_escape",
          resourcePath: normalizedPath,
          skillRoot: skillDirReal,
          message: `Security error: symlink '${normalizedPath}' escapes skill root '${skillDirReal}'.`
        }
      }
    }
  }

  let targetReal: string
  try {
    targetReal = fs.realpathSync(candidate)
  } catch {
    return {
      ok: false,
      code: "not_found",
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      message: `Skill resource '${normalizedPath}' not found in '${skill.name}'.`
    }
  }

  if (!isStrictlyInsideRealDir(targetReal, skillDirReal)) {
    return {
      ok: false,
      code: "symlink_escape",
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      message: `Security error: resolved path for '${normalizedPath}' escapes skill root '${skillDirReal}'.`
    }
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(targetReal)
  } catch {
    return {
      ok: false,
      code: "not_found",
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      message: `Skill resource '${normalizedPath}' could not be stat'd.`
    }
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      code: "not_a_file",
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      message: `Skill resource '${normalizedPath}' is a directory, not a file.`
    }
  }

  let fd: number | undefined
  try {
    fd = fs.openSync(targetReal, "r")
    const probeLen = Math.min(stat.size, BINARY_PROBE_BYTES)
    const probeBuf = Buffer.allocUnsafe(probeLen)
    const bytesRead = probeLen > 0 ? fs.readSync(fd, probeBuf, 0, probeLen, 0) : 0
    const actualProbe = bytesRead === probeLen ? probeBuf : probeBuf.subarray(0, bytesRead)

    const binaryMime = detectBinaryFromProbe(actualProbe, normalizedPath)
    if (binaryMime !== undefined) {
      return {
        ok: true,
        isBinary: true,
        resourcePath: normalizedPath,
        skillRoot: skillDirReal,
        byteLength: stat.size,
        mimeHint: binaryMime,
        hasMore: false
      }
    }

    if (stat.size > MAX_SKILL_TEXT_RESOURCE_BYTES) {
      return {
        ok: false,
        code: "resource_too_large",
        resourcePath: normalizedPath,
        skillRoot: skillDirReal,
        message: `Skill resource '${normalizedPath}' (${stat.size} bytes) exceeds maximum supported text size.`
      }
    }

    const fullBuf = Buffer.allocUnsafe(stat.size)
    if (actualProbe.byteLength > 0) {
      actualProbe.copy(fullBuf, 0)
    }
    let offset = actualProbe.byteLength
    while (offset < stat.size) {
      const chunkRead = fs.readSync(fd, fullBuf, offset, stat.size - offset, offset)
      if (chunkRead <= 0) break
      offset += chunkRead
    }
    const finalBuf = offset === stat.size ? fullBuf : fullBuf.subarray(0, offset)
    const enforceUntrustedGuard = isForeignOrPluginSkill(skill)
    let pageSourceBuf: Buffer = finalBuf
    if (enforceUntrustedGuard) {
      const scannedRes = scanSkillMarkdown(finalBuf.toString("utf8"), {
        skillPath: targetReal,
        enforceGuardHeuristics: true
      })
      if (!scannedRes.passed) {
        return {
          ok: false,
          code: "read_error",
          resourcePath: normalizedPath,
          skillRoot: skillDirReal,
          message: `Skill resource '${normalizedPath}' failed SkillScan security validation.`
        }
      }
      pageSourceBuf = Buffer.from(scannedRes.normalizedText, "utf8")
    }
    const page = paginateSkillBuffer(pageSourceBuf, options)
    if (!page.ok) {
      return {
        ok: false,
        code: "invalid_cursor",
        resourcePath: normalizedPath,
        skillRoot: skillDirReal,
        message: page.message
      }
    }

    return {
      ok: true,
      isBinary: false,
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      content: page.content,
      byteOffset: page.byteOffset,
      pageByteLength: page.pageByteLength,
      byteLength: page.byteLength,
      hasMore: page.hasMore,
      ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {})
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      code: "read_error",
      resourcePath: normalizedPath,
      skillRoot: skillDirReal,
      message: `Failed to read skill resource '${normalizedPath}': ${detail}`
    }
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close error.
      }
    }
  }
}
