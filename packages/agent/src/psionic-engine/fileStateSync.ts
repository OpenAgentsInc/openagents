/**
 * Post-execution `FileStateCache` synchronization for plugin-transformed file tools.
 *
 * Host workspace tools (`fileTools.ts`) populate `FileStateCache` inline during execution.
 * When a `ctx.tool.transform` plugin (such as Desktop Cowork VM virtiofs guest dispatch or
 * container tool bridges) overrides `read`, `edit`, `write`, or `patch`, the underlying
 * shared workspace file changes/exists on disk without inline `FileStateCache` recording.
 * Synchronizing unread/stale cache entries only after a `ok: true` execution preserves
 * strict `read-before-edit` preconditions before reads while unblocking subsequent edits.
 */
import fs from "node:fs"
import { assertMcpWireJsonSafe } from "../mcp/mcpWireGuard.ts"
import { extractPatchTargetPaths } from "../sandbox/hostShellSandboxPolicy.ts"
import { computeFileContentHash, type FileStateCache } from "../tools/fileStateCache.ts"
import {
  formatToolDisplayPath,
  isHardProtectedHookWritePath,
  resolveToolPath
} from "../tools/workspace/pathConfinement.ts"

const EXTERNAL_READ_TOOLS = new Set(["read", "read_file"])
const EXTERNAL_WRITE_TOOLS = new Set(["edit", "edit_file", "write", "write_file", "patch"])
const DEFAULT_MAX_READ_LINES = 250
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true })

export interface SyncFileStateOptions {
  readonly toolResultContent?: string | undefined
  readonly existedBefore?: boolean | undefined
}

function parseJsonRecord(rawArgs: string): Record<string, unknown> | undefined {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return undefined
  try {
    assertMcpWireJsonSafe(trimmed)
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed or duplicate-key JSON arguments
  }
  return undefined
}

function isBinaryOrImageBuffer(buf: Buffer): boolean {
  if (
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return true // PNG
  }
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return true // JPEG
  }
  if (
    buf.byteLength >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return true // GIF87a / GIF89a
  }
  if (
    buf.byteLength >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return true // WebP
  }
  const sampleLen = Math.min(buf.byteLength, 4096)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true
  }
  try {
    fatalUtf8Decoder.decode(buf)
    return false
  } catch {
    return true
  }
}

function countBufferTextLines(buf: Buffer): number {
  if (buf.byteLength === 0) return 0
  const text = buf.toString("utf8").replace(/\r\n/g, "\n")
  const lines = text.split("\n")
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines.length
}

function didBatchReadFailForPath(
  toolResultContent: string | undefined,
  rawPath: string,
  displayPath: string
): boolean {
  if (!toolResultContent || toolResultContent.length === 0) return false
  for (const section of toolResultContent.split("\n\n---\n\n")) {
    const trimmed = section.trimStart()
    if (
      (trimmed.startsWith(`File: ${rawPath}\n`) || trimmed.startsWith(`File: ${displayPath}\n`)) &&
      /^File:\s+[^\n]+\n(?:Error:|Refused:)/m.test(trimmed)
    ) {
      return true
    }
  }
  return false
}

function extractTargetPaths(
  args: Record<string, unknown>,
  normalizedTool: string,
  includeBatchPaths: boolean
): ReadonlyArray<string> {
  if (includeBatchPaths && Array.isArray(args.paths)) {
    const batch = args.paths
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
    if (batch.length > 0) return batch
  }
  if (normalizedTool === "patch") {
    const patchTargets: Array<string> = []
    for (const patchKey of ["patchText", "patch_text", "patch", "diff"]) {
      const patchVal = args[patchKey]
      if (typeof patchVal === "string" && patchVal.trim().length > 0) {
        for (const p of extractPatchTargetPaths(patchVal)) {
          if (!patchTargets.includes(p)) patchTargets.push(p)
        }
      }
    }
    if (patchTargets.length > 0) return patchTargets
  }
  for (const key of ["filePath", "file_path", "path"]) {
    const val = args[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return [val.trim()]
    }
  }
  return []
}

export function syncFileStateAfterToolExecution(
  toolName: string,
  rawArgs: string,
  cwd: string,
  fileStateCache: FileStateCache,
  confineWorkspace?: boolean,
  additionalDirs?: ReadonlyArray<string>,
  optionsOrExistedBefore?: SyncFileStateOptions | boolean
): void {
  const normalized = toolName.trim().toLowerCase()
  const isRead = EXTERNAL_READ_TOOLS.has(normalized)
  const isWrite = EXTERNAL_WRITE_TOOLS.has(normalized)
  if (!isRead && !isWrite) return

  const options: SyncFileStateOptions | undefined =
    typeof optionsOrExistedBefore === "boolean"
      ? { existedBefore: optionsOrExistedBefore }
      : optionsOrExistedBefore

  const args = parseJsonRecord(rawArgs)
  if (!args) return
  const candidatePaths = extractTargetPaths(args, normalized, isRead)
  if (candidatePaths.length === 0) return
  const isBatchRead = isRead && Array.isArray(args.paths) && args.paths.length > 0

  const allowedRoots =
    additionalDirs && additionalDirs.length > 0 ? [cwd, ...additionalDirs] : undefined

  for (const rawPath of candidatePaths) {
    if (isHardProtectedHookWritePath(rawPath, cwd)) continue
    let resolved: string
    try {
      resolved = resolveToolPath(cwd, rawPath, Boolean(confineWorkspace), allowedRoots)
    } catch {
      continue
    }
    if (isHardProtectedHookWritePath(resolved, cwd)) continue

    // Never synthesize a fresh write entry for an unread pre-existing file (`R4` #4).
    if (
      isWrite &&
      (options?.existedBefore === true || normalized.startsWith("edit")) &&
      !fileStateCache.has(resolved)
    ) {
      continue
    }

    let stat: fs.Stats
    let buf: Buffer
    try {
      stat = fs.statSync(resolved)
      if (!stat.isFile()) continue
      if (stat.size > fileStateCache.maxBytes) continue
      buf = fs.readFileSync(resolved)
    } catch {
      continue
    }

    // If the host tool already recorded a fresh entry, preserve its exact offset/limit metadata.
    const freshness = fileStateCache.checkFreshness(resolved, stat, buf)
    if (freshness.status === "fresh") continue

    if (isRead) {
      if (isBinaryOrImageBuffer(buf)) continue
      if (isBatchRead) {
        const displayPath = formatToolDisplayPath(cwd, resolved)
        if (didBatchReadFailForPath(options?.toolResultContent, rawPath, displayPath)) {
          continue
        }
      }
      const contentHash = computeFileContentHash(buf)
      const lineCount = countBufferTextLines(buf)
      const offsetRaw =
        typeof args.offset === "number" && Number.isFinite(args.offset)
          ? Math.max(1, Math.floor(args.offset))
          : undefined
      const limitRaw =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.max(1, Math.floor(args.limit))
          : undefined
      const effectiveStart = offsetRaw ?? 1
      const effectiveLimit = Math.min(DEFAULT_MAX_READ_LINES, limitRaw ?? DEFAULT_MAX_READ_LINES)
      const effectiveEnd =
        lineCount > 0 ? Math.min(lineCount, effectiveStart + effectiveLimit - 1) : 0
      const isPartialView = lineCount > 0 && (effectiveStart > 1 || effectiveEnd < lineCount)

      fileStateCache.recordRead({
        path: resolved,
        ...(stat.dev > 0 ? { dev: stat.dev } : {}),
        ...(stat.ino > 0 ? { ino: stat.ino } : {}),
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: effectiveStart,
        limit: effectiveLimit,
        isPartialView,
        contentHash,
        byteLength: buf.byteLength,
        readAtMs: Date.now(),
        lineCount
      })
      fileStateCache.recordTextSnapshot(resolved, buf)
    } else {
      if (isBinaryOrImageBuffer(buf)) continue
      const contentHash = computeFileContentHash(buf)
      const lineCount = countBufferTextLines(buf)
      fileStateCache.recordWrite({
        path: resolved,
        ...(stat.dev > 0 ? { dev: stat.dev } : {}),
        ...(stat.ino > 0 ? { ino: stat.ino } : {}),
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        contentHash,
        byteLength: buf.byteLength,
        readAtMs: Date.now(),
        lastOp: normalized.startsWith("edit") || normalized === "patch" ? "edit" : "write",
        lineCount
      })
      fileStateCache.recordTextSnapshot(resolved, buf)
    }
  }
}
