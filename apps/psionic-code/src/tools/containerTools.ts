/**
 * Layer 3 — Transparent Docker container routing for Psionic Code's workspace tools
 * (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `env_info`) when a
 * Terminal-Bench task container is attached to the active `ChatSession`.
 *
 * Reuses `SessionContainerBinding`, `resolveContainerPosixPath`, and
 * `isForbiddenTBenchContainerPath` from `@openagentsinc/agent/sandbox/containerToolRouter.ts`.
 */
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  execDockerPipe,
  globPatternToRegExp,
  isForbiddenTBenchContainerPath,
  resolveContainerPosixPath,
  syncContainerMirrorIfUnderWorkdir,
  type ContainerDockerExecResult,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolImageAttachment,
  WorkspaceToolOutput
} from "./workspaceTools.ts"

const MAX_OUTPUT_CHARS = 18_000
const DEFAULT_BASH_TIMEOUT_MS = 30_000
const MAX_BASH_TIMEOUT_MS = 300_000

export const DEFAULT_CONTAINER_READ_MAX_LINES = 250
export const DEFAULT_CONTAINER_READ_MAX_BYTES = 16 * 1024
export const EXPLICIT_CONTAINER_READ_MAX_LINES = 500
export const EXPLICIT_CONTAINER_READ_MAX_BYTES = 32 * 1024

export const CONTAINER_BASH_SPILL_MAX_BYTES = 12 * 1024
export const CONTAINER_BASH_SPILL_MAX_LINES = 200
export const CONTAINER_BASH_PREVIEW_HEAD_BYTES = 4 * 1024
export const CONTAINER_BASH_PREVIEW_TAIL_BYTES = 6 * 1024
export const CONTAINER_BASH_SPILL_DIR = "/tmp"
const CONTAINER_BASH_PREVIEW_FALLBACK_HEAD_LINES = 80
const CONTAINER_BASH_PREVIEW_FALLBACK_TAIL_LINES = 100
const CONTAINER_BASH_SPILL_WRITE_TIMEOUT_MS = 10_000

export type ContainerExecFn = typeof execDockerPipe

const containerBashSpillSeq = new Map<string, number>()
const containerBashBgSeq = new Map<string, number>()

export function resetContainerBashSpillCounter(containerName?: string): void {
  if (containerName !== undefined) {
    containerBashSpillSeq.delete(containerName)
    containerBashBgSeq.delete(containerName)
  } else {
    containerBashSpillSeq.clear()
    containerBashBgSeq.clear()
  }
}

function allocateContainerBashBgTask(containerName: string): {
  readonly taskId: string
  readonly logPath: string
} {
  const nextSeq = (containerBashBgSeq.get(containerName) ?? 0) + 1
  containerBashBgSeq.set(containerName, nextSeq)
  return {
    taskId: `bg-${nextSeq}`,
    logPath: `${CONTAINER_BASH_SPILL_DIR}/oa-bg-${nextSeq}.log`
  }
}

function allocateContainerBashSpillPath(containerName: string): string {
  const nextSeq = (containerBashSpillSeq.get(containerName) ?? 0) + 1
  containerBashSpillSeq.set(containerName, nextSeq)
  return `${CONTAINER_BASH_SPILL_DIR}/oa-out-${nextSeq}.log`
}

export async function cleanupContainerBashSpillFiles(
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer
): Promise<{ readonly ok: boolean; readonly exitCode: number }> {
  resetContainerBashSpillCounter(binding.containerName)
  const res = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      `rm -f ${CONTAINER_BASH_SPILL_DIR}/oa-out-*.log`
    ],
    timeoutMs: 5_000
  })
  return { ok: !res.timedOut && res.exitCode === 0, exitCode: res.exitCode }
}

function sliceUtf8ToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ""
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  let lo = 0
  let hi = Math.min(text.length, maxBytes)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  if (lo > 0) {
    const code = text.charCodeAt(lo - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      lo -= 1
    }
  }
  return text.slice(0, lo)
}

function sliceUtf8TailToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ""
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  let lo = Math.max(0, text.length - maxBytes)
  let hi = text.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (Buffer.byteLength(text.slice(mid), "utf8") <= maxBytes) {
      hi = mid
    } else {
      lo = mid + 1
    }
  }
  if (lo < text.length) {
    const code = text.charCodeAt(lo)
    if (code >= 0xdc00 && code <= 0xdfff) {
      lo += 1
    }
  }
  return text.slice(lo)
}

function snapHeadToNewline(head: string): string {
  const lastNl = head.lastIndexOf("\n")
  if (lastNl >= Math.floor(head.length * 0.5)) {
    return head.slice(0, lastNl)
  }
  return head
}

function snapTailToNewline(tail: string): string {
  const firstNl = tail.indexOf("\n")
  if (firstNl >= 0 && firstNl < tail.length - 1 && tail.length - firstNl >= Math.floor(tail.length * 0.5)) {
    return tail.slice(firstNl + 1)
  }
  return tail
}

export interface ContainerReadPaginationResult {
  readonly content: string
  readonly preview: string
  readonly startLine: number
  readonly endLine: number
  readonly totalLines: number
  readonly clipped: boolean
  readonly clippedByBytes: boolean
  readonly nextOffset?: number | undefined
  readonly suggestedLimit?: number | undefined
}

export function paginateContainerReadContent(
  target: string,
  rawText: string,
  options: {
    readonly offset?: number | undefined
    readonly limit?: number | undefined
  } = {}
): ContainerReadPaginationResult {
  const hasExplicitLimit = options.limit !== undefined
  const maxLines = hasExplicitLimit
    ? Math.max(1, Math.min(EXPLICIT_CONTAINER_READ_MAX_LINES, Math.floor(options.limit!)))
    : DEFAULT_CONTAINER_READ_MAX_LINES
  const maxBytes = hasExplicitLimit
    ? EXPLICIT_CONTAINER_READ_MAX_BYTES
    : DEFAULT_CONTAINER_READ_MAX_BYTES
  const offset = Math.max(1, Math.floor(options.offset ?? 1))

  if (rawText.length === 0) {
    return {
      content: `${target} (empty file, 0 lines)`,
      preview: "0 lines",
      startLine: 1,
      endLine: 0,
      totalLines: 0,
      clipped: false,
      clippedByBytes: false
    }
  }

  const rawLines = rawText.split(/\r?\n/)
  if (rawText.endsWith("\n") && rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop()
  }
  const totalLines = rawLines.length

  if (offset > totalLines) {
    return {
      content: `${target} (offset ${offset} exceeds total ${totalLines.toLocaleString("en-US")} lines)`,
      preview: "0 lines",
      startLine: offset,
      endLine: offset - 1,
      totalLines,
      clipped: false,
      clippedByBytes: false
    }
  }

  const startIdx = offset - 1
  const endCandidateIdx = Math.min(totalLines, startIdx + maxLines)
  const formattedLines: Array<string> = []
  let usedBytes = 0
  let clippedByBytes = false
  let singleLineTruncated = false

  for (let idx = startIdx; idx < endCandidateIdx; idx += 1) {
    const lineNum = idx + 1
    const prefix = `${String(lineNum).padStart(5, " ")}| `
    const formatted = `${prefix}${rawLines[idx] ?? ""}`
    const lineBytes = Buffer.byteLength(formatted, "utf8") + (formattedLines.length > 0 ? 1 : 0)
    if (usedBytes + lineBytes > maxBytes) {
      clippedByBytes = true
      if (formattedLines.length === 0) {
        const prefixBytes = Buffer.byteLength(prefix, "utf8")
        const allowedLineBytes = Math.max(64, maxBytes - prefixBytes - 32)
        const truncatedLine = sliceUtf8ToMaxBytes(rawLines[idx] ?? "", allowedLineBytes)
        formattedLines.push(`${prefix}${truncatedLine} ... [line truncated]`)
        singleLineTruncated = true
      }
      break
    }
    formattedLines.push(formatted)
    usedBytes += lineBytes
  }

  const shownCount = formattedLines.length
  const endLine = offset - 1 + shownCount
  const hasMoreLines = endLine < totalLines
  const clipped = hasMoreLines || singleLineTruncated
  const header = `${target} (lines ${offset}-${endLine} of ${totalLines})`
  const parts: Array<string> = [header, formattedLines.join("\n")]

  let nextOffset: number | undefined
  let suggestedLimit: number | undefined
  if (hasMoreLines) {
    nextOffset = endLine + 1
    suggestedLimit = DEFAULT_CONTAINER_READ_MAX_LINES
    parts.push(
      `[showing lines ${offset}–${endLine} of ${totalLines.toLocaleString("en-US")} — use read(${JSON.stringify(target)}, offset=${nextOffset}, limit=${suggestedLimit}) or grep() to inspect specific sections]`
    )
  } else if (singleLineTruncated) {
    parts.push(
      `[showing line ${offset} of ${totalLines.toLocaleString("en-US")} (truncated at ${Math.round(maxBytes / 1024)} KB) — use grep() or bash to inspect specific slices]`
    )
  }

  return {
    content: parts.join("\n"),
    preview: clipped
      ? `${shownCount} lines (of ${totalLines.toLocaleString("en-US")})`
      : `${shownCount} lines`,
    startLine: offset,
    endLine,
    totalLines,
    clipped,
    clippedByBytes,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
    ...(suggestedLimit !== undefined ? { suggestedLimit } : {})
  }
}

export interface ContainerBashSpillPreviewResult {
  readonly previewBody: string
  readonly notice: string
  readonly omittedLines: number
  readonly omittedBytes: number
}

export function buildContainerBashSpillPreview(
  combined: string,
  spillPath: string,
  rawBytes: number,
  lineCount: number,
  options: {
    readonly headBytes?: number | undefined
    readonly tailBytes?: number | undefined
    readonly spillSaved?: boolean | undefined
  } = {}
): ContainerBashSpillPreviewResult {
  const headBudget = options.headBytes ?? CONTAINER_BASH_PREVIEW_HEAD_BYTES
  const tailBudget = options.tailBytes ?? CONTAINER_BASH_PREVIEW_TAIL_BYTES
  const spillSaved = options.spillSaved !== false

  const rawHead = sliceUtf8ToMaxBytes(combined, headBudget)
  const rawTail = sliceUtf8TailToMaxBytes(combined, tailBudget)
  let head = snapHeadToNewline(rawHead).trimEnd()
  let tail = snapTailToNewline(rawTail).trimStart()

  // Handle outputs that exceed the line cap (> 200 lines) while staying under head+tail byte budgets
  if (head.length + tail.length >= combined.length && lineCount > CONTAINER_BASH_SPILL_MAX_LINES) {
    const allLines = combined.split(/\r?\n/)
    head = sliceUtf8ToMaxBytes(
      allLines.slice(0, CONTAINER_BASH_PREVIEW_FALLBACK_HEAD_LINES).join("\n"),
      headBudget
    ).trimEnd()
    tail = sliceUtf8TailToMaxBytes(
      allLines.slice(-CONTAINER_BASH_PREVIEW_FALLBACK_TAIL_LINES).join("\n"),
      tailBudget
    ).trimStart()
  }

  const headBytesUsed = Buffer.byteLength(head, "utf8")
  const tailBytesUsed = Buffer.byteLength(tail, "utf8")
  const headLines = head.length > 0 ? head.split(/\r?\n/).length : 0
  const tailLines = tail.length > 0 ? tail.split(/\r?\n/).length : 0
  const omittedBytes = Math.max(0, rawBytes - headBytesUsed - tailBytesUsed)
  const omittedLines = Math.max(0, lineCount - headLines - tailLines)

  const sizeKb = (rawBytes / 1024).toFixed(1)
  const formattedLines = lineCount.toLocaleString("en-US")
  const notice = spillSaved
    ? `[output truncated: ${sizeKb} KB / ${formattedLines} lines saved to ${spillPath} — inspect with read or grep]`
    : `[output truncated: ${sizeKb} KB / ${formattedLines} lines (failed to persist ${spillPath}) — re-run with grep/head/tail]`

  const separator =
    omittedLines > 0
      ? `... [${omittedLines.toLocaleString("en-US")} lines / ${omittedBytes.toLocaleString("en-US")} bytes omitted] ...`
      : `... [${omittedBytes.toLocaleString("en-US")} bytes omitted] ...`

  const previewBody = [head, separator, tail, notice].filter((part) => part.length > 0).join("\n")
  return {
    previewBody,
    notice,
    omittedLines,
    omittedBytes
  }
}

const JsonObjectSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

function parseArgsRecord(rawArgs: string): Record<string, unknown> {
  const decoded = Schema.decodeOption(JsonObjectSchema)(rawArgs.trim() || "{}")
  return Option.isSome(decoded) ? { ...decoded.value } : {}
}

function pickStr(rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string {
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return ""
}

function pickNum(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === "number" && Number.isFinite(val) ? val : undefined
}

function truncateOutput(text: string, maxChars: number = MAX_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  const headChars = Math.floor(maxChars * 0.65)
  const tailChars = Math.max(0, maxChars - headChars)
  const omitted = text.length - headChars - tailChars
  return `${text.slice(0, headChars)}\n... [${omitted} chars truncated] ...\n${text.slice(text.length - tailChars)}`
}

const SHELL_MUTATION_RE =
  /(?:^|[\s;|&(])(?:rm|mv|cp|mkdir|rmdir|touch|chmod|chown|chgrp|ln|tee|install|patch|dd|truncate|shred|tar|unzip|zip|gzip|gunzip|sed\s+-i|perl\s+-i|apt|apt-get|dpkg|pip\s+install|pip3\s+install|uv\s+(?:pip|sync|add)|npm\s+(?:install|i|ci|run\s+build)|pnpm\s+(?:install|add|build)|cargo\s+(?:build|install|add)|make\b|cmake\b|gcc\b|g\+\+|clang|rustc\b|git\s+(?:add|commit|checkout|reset|revert|merge|rebase|apply|stash|clean|rm|mv|init|clone|pull|push))\b/i

const PYTHON_WRITE_TOKEN_RE =
  /(?:open\s*\([^)]*['"][wax+]|write_text\s*\(|write_bytes\s*\(|to_csv\s*\(|to_json\s*\(|to_excel\s*\(|shutil\.(?:copy|move|rmtree)|os\.(?:remove|unlink|rename|replace|makedirs|mkdir)|\.save\s*\(|sqlite3\.connect)/i

/**
 * Classifies container `bash` commands that strictly inspect state without mutating
 * workspace files, so read-only probes do not wipe read deduplication or falsely
 * count as file edits during Terminal-Bench sessions.
 */
export function isLikelyReadOnlyContainerBash(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return true
  // For heredocs (`<< 'EOF' ...`), only inspect the shell command header line(s) for
  // file redirections and shell mutators; inspect the full body for Python write calls.
  const heredocMatch = trimmed.match(/^([^\n]*?)<<-?\s*['"]?([A-Za-z0-9_]+)['"]?([^\n]*)\n([\s\S]*)$/)
  const shellHeader = heredocMatch ? `${heredocMatch[1] ?? ""} ${heredocMatch[3] ?? ""}` : trimmed
  // Strip quoted strings (e.g., `python3 -c "if a > b: print(a)"`) and harmless stderr redirections
  // before testing for shell output redirections (`>` / `>>`).
  const withoutQuotesAndStdRedir = shellHeader
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/\b2>\s*\/dev\/null\b/g, "")
    .replace(/\b2>&1\b/g, "")
    .replace(/\b1>&2\b/g, "")
  if (/(?:^|[^-])>>?/.test(withoutQuotesAndStdRedir)) return false
  if (SHELL_MUTATION_RE.test(withoutQuotesAndStdRedir)) return false
  if (/\bpython3?\b/.test(withoutQuotesAndStdRedir) && PYTHON_WRITE_TOKEN_RE.test(trimmed)) return false
  return true
}

export type DockerExecResult = ContainerDockerExecResult

export const execInContainer = execDockerPipe

const syncHostMirror = syncContainerMirrorIfUnderWorkdir
const globToRegExp = globPatternToRegExp

export async function runContainerRead(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "filePath", "path", "file_path")
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const offset = pickNum(args, "offset")
  const limit = pickNum(args, "limit")

  const res = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -e "$1" ]; then exit 44; elif [ -d "$1" ]; then ls -la "$1"; exit 45; else cat "$1"; fi',
      "sh",
      target
    ]
  })
  if (res.exitCode === 44) {
    return {
      ok: false,
      preview: "not found",
      content: `File not found in container: ${target}`
    }
  }
  if (res.exitCode === 45) {
    const text = truncateOutput(res.stdout.toString("utf8"))
    return {
      ok: true,
      preview: "directory listing",
      content: `Directory listing for ${target}:\n${text}`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `read(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }

  const paginated = paginateContainerReadContent(target, res.stdout.toString("utf8"), {
    offset,
    limit
  })
  return {
    ok: true,
    preview: paginated.preview,
    content: paginated.content
  }
}

async function runContainerList(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "path")
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const limit = Math.max(1, Math.min(500, Math.floor(pickNum(args, "limit") ?? 200)))
  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -d "$1" ]; then exit 44; fi; ls -1Ap "$1"',
      "sh",
      target
    ]
  })
  if (res.exitCode === 44) {
    return {
      ok: false,
      preview: "not a directory",
      content: `Directory not found in container: ${target}`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `list(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }
  const entries = res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "tests/" && line !== "solution/")
    .slice(0, limit)
  return {
    ok: true,
    preview: `${entries.length} entries`,
    content: entries.length > 0 ? entries.join("\n") : "(empty directory)"
  }
}

async function runContainerGlob(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const pattern = pickStr(args, "pattern")
  if (!pattern) {
    return { ok: false, preview: "missing pattern", content: "glob requires a non-empty `pattern`." }
  }
  const base = resolveContainerPosixPath(pickStr(args, "path"), binding)
  if (isForbiddenTBenchContainerPath(base)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${base} is hidden during Terminal-Bench evaluation.`
    }
  }
  const limit = Math.max(1, Math.min(500, Math.floor(pickNum(args, "limit") ?? 200)))
  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -d "$1" ]; then exit 44; fi; find "$1" -maxdepth 8 \\( -name .git -o -name node_modules \\) -prune -o -type f -print 2>/dev/null | head -n 4000',
      "sh",
      base
    ]
  })
  if (res.exitCode === 44) {
    return { ok: false, preview: "not found", content: `Directory not found in container: ${base}` }
  }
  const matcher = globToRegExp(pattern)
  const matches: Array<string> = []
  for (const rawLine of res.stdout.toString("utf8").split(/\r?\n/)) {
    const filePath = rawLine.trim()
    if (!filePath || isForbiddenTBenchContainerPath(filePath)) continue
    const rel = path.posix.relative(base, filePath)
    if (matcher.test(rel) || matcher.test(path.posix.basename(filePath))) {
      matches.push(filePath)
      if (matches.length >= limit) break
    }
  }
  return {
    ok: true,
    preview: `${matches.length} files`,
    content: matches.length > 0 ? matches.join("\n") : `No files matched '${pattern}' in ${base}.`
  }
}

async function runContainerGrep(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const query = pickStr(args, "pattern", "query")
  if (!query) {
    return { ok: false, preview: "missing pattern", content: "grep requires a `pattern` or `query`." }
  }
  const target = resolveContainerPosixPath(pickStr(args, "path"), binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const includeGlob = pickStr(args, "include", "glob")
  const caseSensitive = args["case_sensitive"] === true
  const maxResults = Math.max(1, Math.min(200, Math.floor(pickNum(args, "max_results") ?? 80)))

  const script = [
    'if command -v rg >/dev/null 2>&1; then',
    `  rg --no-heading --line-number ${caseSensitive ? "" : "-i"} ${includeGlob ? '-g "$3"' : ""} -m 200 -- "$1" "$2" 2>/dev/null | head -n ${maxResults}`,
    "else",
    `  grep -rnE ${caseSensitive ? "" : "-i"} ${includeGlob ? '--include="$3"' : ""} -- "$1" "$2" 2>/dev/null | head -n ${maxResults}`,
    "fi"
  ].join("\n")

  const res = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      script,
      "sh",
      query,
      target,
      includeGlob
    ]
  })
  const lines = res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .filter((line) => line.length > 0 && !line.startsWith("/tests/") && !line.startsWith("/solution/"))
  return {
    ok: true,
    preview: `${lines.length} matches`,
    content:
      lines.length > 0 ? truncateOutput(lines.join("\n")) : `No matches for '${query}' in ${target}.`
  }
}

async function runContainerWrite(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "filePath", "path", "file_path")
  const content = typeof args["content"] === "string" ? args["content"] : undefined
  if (!rawPath || content === undefined) {
    return {
      ok: false,
      preview: "invalid arguments",
      content: "write requires `path` (or `filePath`) and string `content`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const buf = Buffer.from(content, "utf8")
  const res = await execInContainer({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'mkdir -p "$(dirname "$1")" && cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `write(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }
  syncHostMirror(binding, target, buf)
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length
  return {
    ok: true,
    mutated: true,
    preview: `wrote ${lineCount} lines`,
    content: `Wrote ${buf.length} bytes (${lineCount} lines) to ${target} inside container ${binding.containerName}.`
  }
}

async function runContainerEdit(
  rawArgs: string,
  binding: SessionContainerBinding
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "filePath", "path", "file_path")
  const oldString = typeof args["oldString"] === "string" ? args["oldString"] : ""
  const newString = typeof args["newString"] === "string" ? args["newString"] : undefined
  const replaceAll = args["replaceAll"] === true
  if (!rawPath || oldString.length === 0 || newString === undefined) {
    return {
      ok: false,
      preview: "invalid arguments",
      content: "edit requires `path` (or `filePath`), non-empty `oldString`, and `newString`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const readRes = await execInContainer({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -f "$1" ]; then exit 44; fi; cat "$1"',
      "sh",
      target
    ]
  })
  if (readRes.exitCode === 44) {
    return { ok: false, preview: "not found", content: `File not found in container: ${target}` }
  }
  if (readRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${readRes.exitCode}`,
      content: `edit(${target}) failed reading file: ${readRes.stderr.trim()}`
    }
  }
  const original = readRes.stdout.toString("utf8")
  if (!original.includes(oldString)) {
    return {
      ok: false,
      preview: "no match",
      content: `oldString was not found in ${target}. Read the file first to verify exact text.`
    }
  }
  const occurrences = original.split(oldString).length - 1
  if (!replaceAll && occurrences > 1) {
    return {
      ok: false,
      preview: `${occurrences} matches`,
      content: `oldString matched ${occurrences} times in ${target}. Provide more surrounding context or pass replaceAll: true.`
    }
  }
  const updated = replaceAll
    ? original.split(oldString).join(newString)
    : original.replace(oldString, () => newString)
  const buf = Buffer.from(updated, "utf8")
  const writeRes = await execInContainer({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (writeRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${writeRes.exitCode}`,
      content: `edit(${target}) failed writing file: ${writeRes.stderr.trim()}`
    }
  }
  syncHostMirror(binding, target, buf)
  return {
    ok: true,
    mutated: true,
    preview: `replaced ${replaceAll ? occurrences : 1}`,
    content: `Updated ${target} in container ${binding.containerName} (${replaceAll ? occurrences : 1} replacement${occurrences === 1 || !replaceAll ? "" : "s"}).`
  }
}

const IN_CONTAINER_BASH_WRAPPER = [
  'if command -v timeout >/dev/null 2>&1; then',
  '  if [ -x /bin/bash ]; then exec timeout -k 2 "${OA_TIMEOUT_SEC}s" /bin/bash -c "$1" </dev/null; else exec timeout -k 2 "${OA_TIMEOUT_SEC}s" /bin/sh -c "$1" </dev/null; fi',
  'else',
  '  if [ -x /bin/bash ]; then exec /bin/bash -c "$1" </dev/null; else exec /bin/sh -c "$1" </dev/null; fi',
  'fi'
].join("\n")

const IN_CONTAINER_BG_WRAPPER = [
  'log_path="$1"; cmd="$2"',
  'if [ -x /bin/bash ]; then nohup /bin/bash -c "$cmd" >"$log_path" 2>&1 </dev/null & else nohup /bin/sh -c "$cmd" >"$log_path" 2>&1 </dev/null & fi',
  'pid=$!',
  'sleep 0.12',
  'if kill -0 "$pid" 2>/dev/null; then',
  '  printf "running:%s\\n" "$pid"',
  'else',
  '  wait "$pid" 2>/dev/null; code=$?',
  '  printf "exited:%s:%s\\n" "$pid" "$code"',
  '  cat "$log_path" 2>/dev/null || true',
  'fi'
].join("\n")

const IN_CONTAINER_KILL_BY_EXEC_ID_SCRIPT = [
  'target="OA_EXEC_ID=$1"',
  'pids=""',
  'for env_file in /proc/[0-9]*/environ; do',
  '  [ -r "$env_file" ] || continue',
  '  pid=${env_file#/proc/}; pid=${pid%/environ}',
  '  [ "$pid" = "$$" ] && continue',
  '  if tr "\\000" "\\n" < "$env_file" 2>/dev/null | grep -Fxq "$target"; then',
  '    pids="$pids $pid"',
  '  fi',
  'done',
  'if [ -n "$pids" ]; then',
  '  kill -TERM $pids 2>/dev/null || true',
  '  sleep 0.2',
  '  kill -KILL $pids 2>/dev/null || true',
  'fi'
].join("\n")

export async function runContainerBash(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer,
  options: {
    readonly signal?: AbortSignal | undefined
  } = {}
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const command = pickStr(args, "command")
  if (!command) {
    return { ok: false, preview: "missing command", content: "bash requires a non-empty `command`." }
  }
  const rawWorkdir = pickStr(args, "workdir")
  const containerCwd = resolveContainerPosixPath(rawWorkdir, binding)
  if (isForbiddenTBenchContainerPath(containerCwd)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${containerCwd} is hidden during Terminal-Bench evaluation.`
    }
  }

  if (args["run_in_background"] === true) {
    const bg = allocateContainerBashBgTask(binding.containerName)
    const bgRes = await execFn({
      binding,
      args: [
        "exec",
        "-e",
        "DEBIAN_FRONTEND=noninteractive",
        "-e",
        "CI=1",
        "-e",
        "GIT_TERMINAL_PROMPT=0",
        "-e",
        "TERM=dumb",
        "-w",
        containerCwd,
        binding.containerName,
        "/bin/sh",
        "-c",
        IN_CONTAINER_BG_WRAPPER,
        "sh",
        bg.logPath,
        command
      ],
      timeoutMs: 10_000,
      signal: options.signal
    })
    const outLines = bgRes.stdout.toString("utf8").split(/\r?\n/)
    const firstLine = (outLines[0] ?? "").trim()
    const restText = outLines.slice(1).join("\n").trim()
    if (firstLine.startsWith("running:")) {
      const pid = Number(firstLine.slice("running:".length)) || undefined
      const payload = JSON.stringify({
        taskId: bg.taskId,
        ...(pid !== undefined ? { pid } : {}),
        outputFile: bg.logPath,
        status: "running"
      })
      return {
        ok: true,
        mutated: true,
        preview: `${bg.taskId} running${pid !== undefined ? ` (pid ${pid})` : ""}`,
        content: `[container ${binding.containerName} @ ${containerCwd}] background task started\n${payload}`
      }
    }
    const [, pidRaw, codeRaw] = firstLine.split(":")
    const exitCode = Number(codeRaw ?? bgRes.exitCode)
    const pid = Number(pidRaw) || undefined
    const payload = JSON.stringify({
      taskId: bg.taskId,
      ...(pid !== undefined ? { pid } : {}),
      outputFile: bg.logPath,
      status: "exited",
      exitCode
    })
    return {
      ok: exitCode === 0 && !bgRes.timedOut && !bgRes.aborted,
      mutated: true,
      preview: `${bg.taskId} exited (${exitCode})`,
      content: [
        `[container ${binding.containerName} @ ${containerCwd}] background task exited (${exitCode})`,
        payload,
        restText
      ]
        .filter((s) => s.length > 0)
        .join("\n")
    }
  }

  const rawTimeout = pickNum(args, "timeoutMs") ?? pickNum(args, "timeout_ms")
  const timeoutMs = Math.max(
    1_000,
    Math.min(MAX_BASH_TIMEOUT_MS, Math.floor(rawTimeout ?? DEFAULT_BASH_TIMEOUT_MS))
  )
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1_000))
  const execId = `oa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const startedAtMs = Date.now()

  const res = await execFn({
    binding,
    args: [
      "exec",
      "-e",
      "DEBIAN_FRONTEND=noninteractive",
      "-e",
      "CI=1",
      "-e",
      "GIT_TERMINAL_PROMPT=0",
      "-e",
      "TERM=dumb",
      "-e",
      `OA_TIMEOUT_SEC=${timeoutSec}`,
      "-e",
      `OA_EXEC_ID=${execId}`,
      "-w",
      containerCwd,
      binding.containerName,
      "/bin/sh",
      "-c",
      IN_CONTAINER_BASH_WRAPPER,
      "sh",
      command
    ],
    timeoutMs: timeoutMs + 2_500,
    signal: options.signal
  })
  const elapsedMs = Date.now() - startedAtMs
  const inContainerTimedOut =
    (res.exitCode === 124 || res.exitCode === 137) && elapsedMs >= Math.max(800, timeoutMs - 500)
  const effectiveTimedOut = res.timedOut || inContainerTimedOut

  if (res.aborted || res.timedOut) {
    // Ensure no runaway child process continues burning container CPU after host-side abort/timeout
    void execFn({
      binding,
      args: [
        "exec",
        binding.containerName,
        "/bin/sh",
        "-c",
        IN_CONTAINER_KILL_BY_EXEC_ID_SCRIPT,
        "sh",
        execId
      ],
      timeoutMs: 3_000
    }).catch(() => undefined)
  }

  const stdoutText = res.stdout.toString("utf8")
  const stderrText = res.stderr
  const combined = [stdoutText, stderrText]
    .filter((s) => s.length > 0)
    .join(stdoutText.endsWith("\n") ? "" : "\n")
    .trimEnd()
  const lines = combined.length > 0 ? combined.split(/\r?\n/).length : 0
  const rawBytes = Buffer.byteLength(combined, "utf8")
  const preview = res.aborted
    ? "aborted"
    : effectiveTimedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s`
      : `exit ${res.exitCode} · ${lines} ${lines === 1 ? "line" : "lines"}`
  const header = res.aborted
    ? `[container ${binding.containerName} @ ${containerCwd}] command aborted`
    : effectiveTimedOut
      ? `[container ${binding.containerName} @ ${containerCwd}] command timed out after ${timeoutMs}ms (terminated inside container)`
      : `[container ${binding.containerName} @ ${containerCwd}] exit ${res.exitCode}`

  const shouldSpill =
    rawBytes > CONTAINER_BASH_SPILL_MAX_BYTES || lines > CONTAINER_BASH_SPILL_MAX_LINES
  let bodyContent = combined
  if (shouldSpill) {
    const spillPath = allocateContainerBashSpillPath(binding.containerName)
    let spillSaved = false
    try {
      const spillRes = await execFn({
        binding,
        args: [
          "exec",
          "-i",
          binding.containerName,
          "/bin/sh",
          "-c",
          'cat > "$1"',
          "sh",
          spillPath
        ],
        stdinBuffer: Buffer.from(combined, "utf8"),
        timeoutMs: CONTAINER_BASH_SPILL_WRITE_TIMEOUT_MS
      })
      spillSaved = !spillRes.timedOut && spillRes.exitCode === 0
    } catch {
      spillSaved = false
    }
    const spillPreview = buildContainerBashSpillPreview(combined, spillPath, rawBytes, lines, {
      spillSaved
    })
    bodyContent = spillPreview.previewBody
  }

  return {
    ok: !effectiveTimedOut && !res.aborted && res.exitCode === 0,
    mutated: !isLikelyReadOnlyContainerBash(command),
    preview,
    content: bodyContent.length > 0 ? `${header}\n${bodyContent}` : header
  }
}

export const CONTAINER_LOGS_TOOL_NAME = "container_logs"
export const CONTAINER_LOGS_MAX_CHARS = 12_288
const CONTAINER_LOGS_DEFAULT_TAIL = 80
const CONTAINER_LOGS_MAX_TAIL = 1_000
const CONTAINER_LOGS_TIMEOUT_MS = 10_000
const SAFE_COMPOSE_SERVICE_RE = /^[A-Za-z0-9_.-]+$/
const SAFE_COMPOSE_SINCE_RE = /^[A-Za-z0-9:._+-]+$/

function capLogsTail(text: string, maxChars: number = CONTAINER_LOGS_MAX_CHARS): {
  readonly text: string
  readonly truncated: boolean
} {
  if (text.length <= maxChars) return { text, truncated: false }
  const prefix = `[output capped at ${maxChars} bytes; showing most recent logs]\n`
  const budget = Math.max(0, maxChars - prefix.length)
  return {
    text: `${prefix}${text.slice(text.length - budget)}`,
    truncated: true
  }
}

export async function runContainerLogs(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: typeof execInContainer = execInContainer
): Promise<WorkspaceToolOutput> {
  if (!binding.composeProjectName || binding.composeProjectName.trim().length === 0) {
    return {
      ok: false,
      preview: "not a compose session",
      content: "container_logs is only available when a multi-container docker-compose session is active."
    }
  }

  const args = parseArgsRecord(rawArgs)
  const service = pickStr(args, "service")
  if (!service) {
    const known =
      binding.composeServices && binding.composeServices.length > 0
        ? ` Available services: ${binding.composeServices.join(", ")}.`
        : ""
    return {
      ok: false,
      preview: "missing service",
      content: `container_logs requires a non-empty \`service\` name.${known}`
    }
  }
  if (!SAFE_COMPOSE_SERVICE_RE.test(service)) {
    return {
      ok: false,
      preview: "invalid service",
      content: `Invalid service name "${service}". Must match ${SAFE_COMPOSE_SERVICE_RE.source}.`
    }
  }
  if (
    binding.composeServices &&
    binding.composeServices.length > 0 &&
    !binding.composeServices.includes(service)
  ) {
    return {
      ok: false,
      preview: "unknown service",
      content: `Unknown compose service "${service}". Available services: ${binding.composeServices.join(", ")}.`
    }
  }

  const rawTail = pickNum(args, "tail")
  if (rawTail !== undefined && (rawTail < 1 || rawTail > CONTAINER_LOGS_MAX_TAIL)) {
    return {
      ok: false,
      preview: "invalid tail",
      content: `Invalid \`tail\` value (${rawTail}). Must be between 1 and ${CONTAINER_LOGS_MAX_TAIL}.`
    }
  }
  const tail = Math.max(
    1,
    Math.min(CONTAINER_LOGS_MAX_TAIL, Math.floor(rawTail ?? CONTAINER_LOGS_DEFAULT_TAIL))
  )

  const since = pickStr(args, "since")
  if (since && !SAFE_COMPOSE_SINCE_RE.test(since)) {
    return {
      ok: false,
      preview: "invalid since",
      content: `Invalid \`since\` value "${since}". Use a relative duration like "5m" or ISO-8601 timestamp.`
    }
  }

  const composePrefix = binding.composePrefixArgs ?? ["compose"]
  const composeArgs: Array<string> = [
    ...composePrefix,
    "-p",
    binding.composeProjectName
  ]
  if (binding.composeFilePath) {
    composeArgs.push("--project-directory", path.dirname(binding.composeFilePath))
  }
  if (binding.composeEnvFilePath) {
    composeArgs.push("--env-file", binding.composeEnvFilePath)
  }
  if (binding.composeBaseFilePath) {
    composeArgs.push("-f", binding.composeBaseFilePath)
  }
  if (binding.composeFilePath) {
    composeArgs.push("-f", binding.composeFilePath)
  }
  composeArgs.push("logs", "--no-color", "--tail", String(tail))
  if (since) {
    composeArgs.push("--since", since)
  }
  composeArgs.push(service)

  const effectiveBinding: SessionContainerBinding =
    binding.composeBin && binding.composeBin !== binding.dockerBin
      ? { ...binding, dockerBin: binding.composeBin }
      : binding

  const res = await execImpl({
    binding: effectiveBinding,
    args: composeArgs,
    timeoutMs: CONTAINER_LOGS_TIMEOUT_MS
  })

  const stdoutText = res.stdout.toString("utf8")
  const stderrText = res.stderr
  const combined = [stdoutText, stderrText]
    .filter((s) => s.length > 0)
    .join(stdoutText.endsWith("\n") ? "" : "\n")
    .trimEnd()

  if (res.timedOut) {
    return {
      ok: false,
      preview: `timed out (${service})`,
      content: `container_logs(${service}) timed out after ${CONTAINER_LOGS_TIMEOUT_MS}ms.`
    }
  }
  if (res.exitCode !== 0) {
    const cappedErr = capLogsTail(combined || `exit ${res.exitCode}`, CONTAINER_LOGS_MAX_CHARS)
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `container_logs(${service}) failed (exit ${res.exitCode}):\n${cappedErr.text}`
    }
  }
  if (combined.length === 0) {
    return {
      ok: true,
      preview: `${service} · 0 lines`,
      content: `(no log output for service "${service}")`
    }
  }
  const capped = capLogsTail(combined, CONTAINER_LOGS_MAX_CHARS)
  const lineCount = capped.text.split(/\r?\n/).length
  return {
    ok: true,
    preview: `${service} · ${lineCount} ${lineCount === 1 ? "line" : "lines"}${capped.truncated ? " (capped)" : ""}`,
    content: capped.text
  }
}

export function createContainerLogsTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: typeof execInContainer = execInContainer
): WorkspaceTool {
  return {
    name: CONTAINER_LOGS_TOOL_NAME,
    description:
      "Read recent logs from a sibling service in the active docker-compose stack (read-only, executed via host `docker compose logs`, output capped at 12 KB).",
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => Boolean(getBinding()?.composeProjectName),
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseArgsRecord(raw)
      const svc = pickStr(rec, "service")
      const tail = pickNum(rec, "tail")
      const since = pickStr(rec, "since")
      return [svc, tail !== undefined ? `tail=${tail}` : "", since ? `since=${since}` : ""]
        .filter(Boolean)
        .join(" ")
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        service: {
          type: "string",
          description: "Compose service name (e.g. kafka, customer, warehouse-api, warranty-portal)."
        },
        tail: {
          type: "number",
          description: "Number of trailing log lines to fetch (default 80, max 1000)."
        },
        since: {
          type: "string",
          description: "Optional relative duration (e.g. '5m', '30s') or ISO-8601 timestamp."
        }
      },
      required: ["service"]
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding || !binding.composeProjectName) {
        return Effect.succeed({
          ok: false,
          preview: "not a compose session",
          content:
            "container_logs is only available when a multi-container docker-compose session is active."
        })
      }
      return Effect.promise(() => runContainerLogs(rawArgs, binding, execImpl))
    }
  }
}

export const READ_IMAGE_TOOL_NAME = "read_image"
export const READ_IMAGE_MAX_BYTES = 4 * 1024 * 1024
export const READ_IMAGE_SUPPORTED_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
] as const
export type SupportedImageMimeType = (typeof READ_IMAGE_SUPPORTED_MIME_TYPES)[number]
const READ_IMAGE_TIMEOUT_MS = 15_000
const READ_IMAGE_DEFAULT_DOWNSCALE_MAX_DIM = 2048

export function detectImageMimeType(bytes: Buffer): SupportedImageMimeType | null {
  if (bytes.length >= 8) {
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
  return null
}

export function readImageDimensions(
  bytes: Buffer,
  mimeType: SupportedImageMimeType
): { readonly width: number; readonly height: number } | undefined {
  if (mimeType === "image/png" && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }
  if (mimeType === "image/gif" && bytes.length >= 10) {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
  }
  return undefined
}

interface ReadImageCropRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function parseReadImageCrop(
  rawCrop: unknown
): { readonly ok: true; readonly crop: ReadImageCropRegion | undefined } | { readonly ok: false; readonly error: string } {
  if (rawCrop === undefined || rawCrop === null) return { ok: true, crop: undefined }
  if (typeof rawCrop !== "object" || Array.isArray(rawCrop)) {
    return { ok: false, error: "`crop` must be an object `{ x, y, width, height }`." }
  }
  const rec = rawCrop as Record<string, unknown>
  const x = pickNum(rec, "x")
  const y = pickNum(rec, "y")
  const width = pickNum(rec, "width")
  const height = pickNum(rec, "height")
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    return {
      ok: false,
      error: "`crop` requires finite numbers with x >= 0, y >= 0, width > 0, height > 0."
    }
  }
  return {
    ok: true,
    crop: {
      x: Math.floor(x),
      y: Math.floor(y),
      width: Math.floor(width),
      height: Math.floor(height)
    }
  }
}

const CONTAINER_PIL_IMAGE_SCRIPT = [
  "import io, os, sys",
  "target = sys.argv[1]",
  "x, y, w, h = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])",
  "max_dim = int(sys.argv[6])",
  "max_bytes = int(sys.argv[7])",
  "if not os.path.exists(target): sys.exit(44)",
  "if os.path.isdir(target): sys.exit(45)",
  "try:",
  "    from PIL import Image",
  "except Exception:",
  "    sys.stderr.write('Pillow (PIL) is not installed in container')",
  "    sys.exit(46)",
  "img = Image.open(target)",
  "if w > 0 and h > 0:",
  "    iw, ih = img.size",
  "    if x >= iw or y >= ih:",
  "        sys.stderr.write(f'Crop origin ({x},{y}) outside image bounds ({iw}x{ih})')",
  "        sys.exit(47)",
  "    img = img.crop((x, y, min(iw, x + w), min(ih, y + h)))",
  "if max_dim > 0 and (img.width > max_dim or img.height > max_dim):",
  "    img.thumbnail((max_dim, max_dim))",
  "buf = io.BytesIO()",
  "img.save(buf, format='PNG', optimize=True)",
  "data = buf.getvalue()",
  "if len(data) > max_bytes:",
  "    for dim in (1600, 1280, 1024, 768):",
  "        tmp = img.copy()",
  "        tmp.thumbnail((dim, dim))",
  "        b2 = io.BytesIO()",
  "        tmp.convert('RGB').save(b2, format='JPEG', quality=85, optimize=True)",
  "        data = b2.getvalue()",
  "        if len(data) <= max_bytes: break",
  "sys.stdout.buffer.write(data)"
].join("\n")

export async function runContainerReadImage(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: ContainerExecFn = execInContainer,
  options: {
    readonly maxBytes?: number | undefined
    readonly autoDownscale?: boolean | undefined
  } = {}
): Promise<WorkspaceToolOutput> {
  const args = parseArgsRecord(rawArgs)
  const rawPath = pickStr(args, "path", "filePath", "file_path")
  if (!rawPath) {
    return {
      ok: false,
      preview: "missing path",
      content: "read_image requires a non-empty `path`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const parsedCrop = parseReadImageCrop(args["crop"])
  if (!parsedCrop.ok) {
    return {
      ok: false,
      preview: "invalid crop",
      content: parsedCrop.error
    }
  }
  const crop = parsedCrop.crop
  const prompt = pickStr(args, "prompt")
  const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? READ_IMAGE_MAX_BYTES))
  const autoDownscale = options.autoDownscale !== false
  const requestedMaxDim = pickNum(args, "maxDimension")
  const maxDim =
    requestedMaxDim !== undefined && requestedMaxDim >= 32
      ? Math.min(4096, Math.floor(requestedMaxDim))
      : 0

  let imageBytes: Buffer
  let downscaledFromBytes: number | undefined

  if (crop) {
    const res = await execImpl({
      binding,
      args: [
        "exec",
        binding.containerName,
        "python3",
        "-c",
        CONTAINER_PIL_IMAGE_SCRIPT,
        target,
        String(crop.x),
        String(crop.y),
        String(crop.width),
        String(crop.height),
        String(maxDim),
        String(maxBytes)
      ],
      timeoutMs: READ_IMAGE_TIMEOUT_MS
    })
    if (res.timedOut) {
      return {
        ok: false,
        preview: "timed out",
        content: `read_image(${target}) timed out after ${READ_IMAGE_TIMEOUT_MS}ms.`
      }
    }
    if (res.exitCode === 44) {
      return { ok: false, preview: "not found", content: `Image file not found in container: ${target}` }
    }
    if (res.exitCode === 45) {
      return { ok: false, preview: "is a directory", content: `Path is a directory, not an image file: ${target}` }
    }
    if (res.exitCode !== 0) {
      return {
        ok: false,
        preview: `exit ${res.exitCode}`,
        content: `read_image(${target}) crop failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
      }
    }
    imageBytes = res.stdout
  } else {
    const res = await execImpl({
      binding,
      args: [
        "exec",
        binding.containerName,
        "/bin/sh",
        "-c",
        'if [ ! -e "$1" ]; then exit 44; elif [ -d "$1" ]; then exit 45; else cat "$1"; fi',
        "sh",
        target
      ],
      timeoutMs: READ_IMAGE_TIMEOUT_MS
    })
    if (res.timedOut) {
      return {
        ok: false,
        preview: "timed out",
        content: `read_image(${target}) timed out after ${READ_IMAGE_TIMEOUT_MS}ms.`
      }
    }
    if (res.exitCode === 44) {
      return { ok: false, preview: "not found", content: `Image file not found in container: ${target}` }
    }
    if (res.exitCode === 45) {
      return { ok: false, preview: "is a directory", content: `Path is a directory, not an image file: ${target}` }
    }
    if (res.exitCode !== 0) {
      return {
        ok: false,
        preview: `exit ${res.exitCode}`,
        content: `read_image(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
      }
    }
    imageBytes = res.stdout
  }

  if (imageBytes.length === 0) {
    return {
      ok: false,
      preview: "empty file",
      content: `Image file is empty: ${target}`
    }
  }

  let mediaType = detectImageMimeType(imageBytes)
  if (!mediaType) {
    return {
      ok: false,
      preview: "unsupported media type",
      content: `Unsupported or unrecognized image format for ${target}. Supported formats: PNG, JPEG, WEBP, GIF.`
    }
  }

  if (imageBytes.length > maxBytes) {
    const originalBytes = imageBytes.length
    if (autoDownscale && !crop) {
      const scaled = await execImpl({
        binding,
        args: [
          "exec",
          binding.containerName,
          "python3",
          "-c",
          CONTAINER_PIL_IMAGE_SCRIPT,
          target,
          "0",
          "0",
          "0",
          "0",
          String(maxDim > 0 ? maxDim : READ_IMAGE_DEFAULT_DOWNSCALE_MAX_DIM),
          String(maxBytes)
        ],
        timeoutMs: READ_IMAGE_TIMEOUT_MS
      })
      const scaledMime = !scaled.timedOut && scaled.exitCode === 0 ? detectImageMimeType(scaled.stdout) : null
      if (scaledMime && scaled.stdout.length > 0 && scaled.stdout.length <= maxBytes) {
        imageBytes = scaled.stdout
        mediaType = scaledMime
        downscaledFromBytes = originalBytes
      }
    }
    if (imageBytes.length > maxBytes) {
      const maxMb = (maxBytes / (1024 * 1024)).toFixed(1)
      return {
        ok: false,
        preview: "image too large",
        content: `Image ${target} (${originalBytes.toLocaleString("en-US")} bytes) exceeds the maximum allowed size (${maxBytes.toLocaleString("en-US")} bytes / ${maxMb} MB). Use \`crop\` or downscale the image first.`
      }
    }
  }

  const dims = readImageDimensions(imageBytes, mediaType)
  const dimSuffix = dims ? ` ${dims.width}x${dims.height}` : ""
  const kb = Math.max(1, Math.round(imageBytes.length / 1024))
  const label = crop
    ? `${target} [crop ${crop.x},${crop.y} ${crop.width}x${crop.height}]`
    : target
  const attachment: WorkspaceToolImageAttachment = {
    mediaType,
    dataBase64: imageBytes.toString("base64"),
    label
  }

  return {
    ok: true,
    preview: `${mediaType.replace("image/", "").toUpperCase()}${dimSuffix} · ${kb} KB`,
    content: [
      `Loaded image ${target} (${mediaType}${dimSuffix}, ${imageBytes.length.toLocaleString("en-US")} bytes).`,
      ...(crop
        ? [`Crop region: x=${crop.x}, y=${crop.y}, width=${crop.width}, height=${crop.height}.`]
        : []),
      ...(downscaledFromBytes !== undefined
        ? [
            `Auto-downscaled from ${downscaledFromBytes.toLocaleString("en-US")} bytes to fit multimodal payload limit.`
          ]
        : []),
      ...(prompt ? [`Inspection focus: ${prompt}`] : []),
      "Image attached to this tool result for multimodal visual inspection."
    ].join("\n"),
    images: [attachment]
  }
}

export function createContainerReadImageTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: ContainerExecFn = execInContainer
): WorkspaceTool {
  return {
    name: READ_IMAGE_TOOL_NAME,
    description:
      "Read a PNG, JPEG, WEBP, or GIF image file from inside the active Terminal-Bench container and attach it for multimodal visual inspection (max 4 MB; optional pixel crop for zooming into engineering drawings or visual diffs).",
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => getBinding() !== null,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseArgsRecord(raw)
      const p = pickStr(rec, "path", "filePath", "file_path")
      return p || "(image)"
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the image file inside the container (e.g. '/app/drawing.png' or 'data/layout.png')."
        },
        prompt: {
          type: "string",
          description: "Optional visual inspection focus hint (e.g. 'Read all outer dimensions in mm')."
        },
        crop: {
          type: "object",
          description: "Optional pixel crop region { x, y, width, height } to zoom into a detail area (requires Pillow in container)."
        },
        maxDimension: {
          type: "number",
          description: "Optional maximum width/height in pixels when cropping or downscaling."
        }
      },
      required: ["path"]
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding) {
        return Effect.succeed({
          ok: false,
          preview: "no container",
          content: "read_image is only available when a Terminal-Bench container is attached."
        })
      }
      return Effect.promise(() => runContainerReadImage(rawArgs, binding, execImpl))
    }
  }
}

export const VNC_SCREENSHOT_TOOL_NAME = "vnc_screenshot"
export const VNC_ACTION_TOOL_NAME = "vnc_action"
export const VNC_ACTION_KINDS = ["click", "double_click", "type", "key", "drag"] as const
export type VncActionKind = (typeof VNC_ACTION_KINDS)[number]
export const VNC_DEFAULT_SCREENSHOT_PATH = "/tmp/oa-vnc-latest.png"
export const VNC_PREVIOUS_SCREENSHOT_PATH = "/tmp/oa-vnc-prev.png"
const VNC_TIMEOUT_MS = 20_000
const SAFE_VNC_HOST_RE = /^[A-Za-z0-9._-]{1,128}$/
const SAFE_VNC_KEY_RE = /^[A-Za-z0-9_+.-]{1,64}$/
const VNC_MAX_TYPE_CHARS = 4_096

function resolveVncHostAndPort(
  args: Record<string, unknown>,
  binding: SessionContainerBinding
):
  | { readonly ok: true; readonly host: string; readonly port: number }
  | { readonly ok: false; readonly preview: string; readonly content: string } {
  const host = pickStr(args, "host") || binding.vnc?.host || ""
  if (!host || !SAFE_VNC_HOST_RE.test(host)) {
    return {
      ok: false,
      preview: "invalid VNC host",
      content: `Invalid VNC host "${host}". Expected a valid compose service hostname (e.g. "legacy-workstation").`
    }
  }
  const rawPort = pickNum(args, "port")
  const port = rawPort !== undefined ? Math.floor(rawPort) : (binding.vnc?.port ?? 5900)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      preview: "invalid VNC port",
      content: `Invalid VNC port "${String(args["port"])}". Expected an integer between 1 and 65535.`
    }
  }
  return { ok: true, host, port }
}

const VNC_PYTHON_CAPTURE_SCRIPT = [
  "import socket, struct, sys, zlib",
  "host, port, out_path = sys.argv[1], int(sys.argv[2]), sys.argv[3]",
  "def recvn(s, n):",
  "    buf = bytearray()",
  "    while len(buf) < n:",
  "        chunk = s.recv(n - len(buf))",
  "        if not chunk: raise EOFError('VNC connection closed')",
  "        buf.extend(chunk)",
  "    return bytes(buf)",
  "def png_chunk(tag, data):",
  "    crc = zlib.crc32(tag + data) & 0xffffffff",
  "    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', crc)",
  "sock = socket.create_connection((host, port), timeout=10.0)",
  "sock.settimeout(10.0)",
  "try:",
  "    ver = recvn(sock, 12)",
  "    if not ver.startswith(b'RFB '): raise RuntimeError(f'Not RFB: {ver!r}')",
  "    minor = int(ver[8:11]) if ver[8:11].isdigit() else 8",
  "    proto = b'RFB 003.008\\n' if minor >= 8 else (b'RFB 003.007\\n' if minor == 7 else b'RFB 003.003\\n')",
  "    sock.sendall(proto)",
  "    if minor >= 7:",
  "        nsec = recvn(sock, 1)[0]",
  "        if nsec == 0:",
  "            rlen = struct.unpack('>I', recvn(sock, 4))[0]",
  "            raise RuntimeError(recvn(sock, rlen).decode('utf-8', 'replace'))",
  "        types = list(recvn(sock, nsec))",
  "        if 1 not in types: raise RuntimeError(f'Unsupported VNC security types {types}; install vncdotool for auth')",
  "        sock.sendall(b'\\x01')",
  "        if minor >= 8:",
  "            status = struct.unpack('>I', recvn(sock, 4))[0]",
  "            if status != 0: raise RuntimeError(f'VNC security handshake failed ({status})')",
  "    else:",
  "        stype = struct.unpack('>I', recvn(sock, 4))[0]",
  "        if stype != 1: raise RuntimeError(f'Unsupported RFB 3.3 security type {stype}')",
  "    sock.sendall(b'\\x01')",
  "    init = recvn(sock, 24)",
  "    fb_w, fb_h = struct.unpack('>HH', init[:4])",
  "    name_len = struct.unpack('>I', init[20:24])[0]",
  "    if name_len: recvn(sock, name_len)",
  "    pf = struct.pack('>BBBBHHHBBB3x', 32, 24, 0, 1, 255, 255, 255, 0, 8, 16)",
  "    sock.sendall(b'\\x00\\x00\\x00\\x00' + pf)",
  "    sock.sendall(struct.pack('>BBHi', 2, 0, 1, 0))",
  "    sock.sendall(struct.pack('>BBHHHH', 3, 0, 0, 0, fb_w, fb_h))",
  "    rgb = bytearray(fb_w * fb_h * 3)",
  "    got = False",
  "    while not got:",
  "        mtype = recvn(sock, 1)[0]",
  "        if mtype == 0:",
  "            _, nrects = struct.unpack('>BH', recvn(sock, 3))",
  "            for _ in range(nrects):",
  "                rx, ry, rw, rh, enc = struct.unpack('>HHHHi', recvn(sock, 12))",
  "                if enc != 0: raise RuntimeError(f'Unexpected RFB encoding {enc}')",
  "                raw = recvn(sock, rw * rh * 4)",
  "                for row in range(rh):",
  "                    src = row * rw * 4",
  "                    dst = ((ry + row) * fb_w + rx) * 3",
  "                    for col in range(rw):",
  "                        p = src + col * 4",
  "                        d = dst + col * 3",
  "                        rgb[d] = raw[p]; rgb[d+1] = raw[p+1]; rgb[d+2] = raw[p+2]",
  "            got = True",
  "        elif mtype == 1:",
  "            _, _, ncolors = struct.unpack('>BHH', recvn(sock, 5))",
  "            recvn(sock, ncolors * 6)",
  "        elif mtype == 2:",
  "            pass",
  "        elif mtype == 3:",
  "            _, clen = struct.unpack('>3xI', recvn(sock, 7))",
  "            recvn(sock, clen)",
  "    rows = b''.join(b'\\x00' + bytes(rgb[r*fb_w*3:(r+1)*fb_w*3]) for r in range(fb_h))",
  "    ihdr = struct.pack('>IIBBBBB', fb_w, fb_h, 8, 2, 0, 0, 0)",
  "    png = b'\\x89PNG\\r\\n\\x1a\\n' + png_chunk(b'IHDR', ihdr) + png_chunk(b'IDAT', zlib.compress(rows, 6)) + png_chunk(b'IEND', b'')",
  "    with open(out_path, 'wb') as f: f.write(png)",
  "finally:",
  "    sock.close()"
].join("\n")

const VNC_PYTHON_DIFF_SCRIPT = [
  "import sys",
  "prev_p, cur_p = sys.argv[1], sys.argv[2]",
  "try:",
  "    from PIL import Image, ImageChops",
  "    a, b = Image.open(prev_p).convert('RGB'), Image.open(cur_p).convert('RGB')",
  "    if a.size != b.size:",
  "        print(f'OA_VNC_DIFF:dimensions changed {a.size[0]}x{a.size[1]} -> {b.size[0]}x{b.size[1]}')",
  "    else:",
  "        diff = ImageChops.difference(a, b)",
  "        bbox = diff.getbbox()",
  "        if bbox is None:",
  "            print('OA_VNC_DIFF:0.00% pixels changed (identical frame)')",
  "        else:",
  "            gray = diff.convert('L')",
  "            hist = gray.histogram()",
  "            total = a.size[0] * a.size[1]",
  "            changed = total - hist[0]",
  "            pct = (changed * 100.0) / max(1, total)",
  "            print(f'OA_VNC_DIFF:{pct:.2f}% pixels changed ({changed}/{total}), bbox={bbox[0]},{bbox[1]}..{bbox[2]},{bbox[3]}')",
  "except Exception:",
  "    with open(prev_p, 'rb') as fa, open(cur_p, 'rb') as fb:",
  "        same = fa.read() == fb.read()",
  "    print('OA_VNC_DIFF:identical frame' if same else 'OA_VNC_DIFF:frame bytes changed')"
].join("\n")

const VNC_PYTHON_ACTION_SCRIPT = [
  "import json, socket, struct, sys, time",
  "host, port, spec = sys.argv[1], int(sys.argv[2]), json.loads(sys.argv[3])",
  "KEYSYMS = {",
  "  'return': 0xff0d, 'enter': 0xff0d, 'tab': 0xff09, 'escape': 0xff1b, 'esc': 0xff1b,",
  "  'backspace': 0xff08, 'bsp': 0xff08, 'delete': 0xffff, 'del': 0xffff, 'space': 0x0020,",
  "  'home': 0xff50, 'left': 0xff51, 'up': 0xff52, 'right': 0xff53, 'down': 0xff54,",
  "  'page_up': 0xff55, 'pgup': 0xff55, 'page_down': 0xff56, 'pgdn': 0xff56, 'end': 0xff57,",
  "  'shift': 0xffe1, 'lshift': 0xffe1, 'rshift': 0xffe2, 'ctrl': 0xffe3, 'lctrl': 0xffe3,",
  "  'rctrl': 0xffe4, 'alt': 0xffe9, 'lalt': 0xffe9, 'ralt': 0xffea, 'super': 0xffeb, 'meta': 0xffe7,",
  "  'f1': 0xffbe, 'f2': 0xffbf, 'f3': 0xffc0, 'f4': 0xffc1, 'f5': 0xffc2, 'f6': 0xffc3,",
  "  'f7': 0xffc4, 'f8': 0xffc5, 'f9': 0xffc6, 'f10': 0xffc7, 'f11': 0xffc8, 'f12': 0xffc9",
  "}",
  "def recvn(s, n):",
  "    buf = bytearray()",
  "    while len(buf) < n:",
  "        c = s.recv(n - len(buf))",
  "        if not c: raise EOFError('VNC connection closed')",
  "        buf.extend(c)",
  "    return bytes(buf)",
  "def ptr(s, x, y, mask): s.sendall(struct.pack('>BBHH', 5, mask, max(0, x), max(0, y)))",
  "def keyev(s, ks, down): s.sendall(struct.pack('>BB2xI', 4, 1 if down else 0, ks))",
  "def resolve_ks(tok):",
  "    low = tok.lower()",
  "    if low in KEYSYMS: return KEYSYMS[low]",
  "    if len(tok) == 1: return ord(tok)",
  "    raise ValueError(f'Unknown key token: {tok}')",
  "sock = socket.create_connection((host, port), timeout=10.0)",
  "sock.settimeout(10.0)",
  "try:",
  "    ver = recvn(sock, 12)",
  "    minor = int(ver[8:11]) if ver[8:11].isdigit() else 8",
  "    proto = b'RFB 003.008\\n' if minor >= 8 else (b'RFB 003.007\\n' if minor == 7 else b'RFB 003.003\\n')",
  "    sock.sendall(proto)",
  "    if minor >= 7:",
  "        nsec = recvn(sock, 1)[0]",
  "        types = list(recvn(sock, nsec))",
  "        if 1 not in types: raise RuntimeError(f'Unsupported VNC security types {types}')",
  "        sock.sendall(b'\\x01')",
  "        if minor >= 8 and struct.unpack('>I', recvn(sock, 4))[0] != 0: raise RuntimeError('VNC auth failed')",
  "    else:",
  "        if struct.unpack('>I', recvn(sock, 4))[0] != 1: raise RuntimeError('Unsupported RFB 3.3 auth')",
  "    sock.sendall(b'\\x01')",
  "    init = recvn(sock, 24)",
  "    nlen = struct.unpack('>I', init[20:24])[0]",
  "    if nlen: recvn(sock, nlen)",
  "    kind = spec['kind']",
  "    btn_mask = 1 << (int(spec.get('button', 1)) - 1)",
  "    if kind in ('click', 'double_click'):",
  "        x, y = int(spec['x']), int(spec['y'])",
  "        clicks = 2 if kind == 'double_click' else 1",
  "        for i in range(clicks):",
  "            ptr(sock, x, y, 0); ptr(sock, x, y, btn_mask); ptr(sock, x, y, 0)",
  "            if i + 1 < clicks: time.sleep(0.05)",
  "    elif kind == 'drag':",
  "        x, y, ex, ey = int(spec['x']), int(spec['y']), int(spec['endX']), int(spec['endY'])",
  "        ptr(sock, x, y, 0); ptr(sock, x, y, btn_mask)",
  "        for step in range(1, 6):",
  "            nx = x + ((ex - x) * step) // 5; ny = y + ((ey - y) * step) // 5",
  "            ptr(sock, nx, ny, btn_mask); time.sleep(0.015)",
  "        ptr(sock, ex, ey, 0)",
  "    elif kind == 'type':",
  "        for ch in spec['text']:",
  "            ks = 0xff0d if ch == '\\n' else (0xff09 if ch == '\\t' else ord(ch))",
  "            keyev(sock, ks, True); keyev(sock, ks, False)",
  "    elif kind == 'key':",
  "        parts = [p for p in spec['key'].replace('+', '-').split('-') if p]",
  "        syms = [resolve_ks(p) for p in parts]",
  "        for ks in syms: keyev(sock, ks, True)",
  "        for ks in reversed(syms): keyev(sock, ks, False)",
  "    delay_ms = int(spec.get('delayMs', 0))",
  "    if delay_ms > 0: time.sleep(min(2.0, delay_ms / 1000.0))",
  "finally:",
  "    sock.close()"
].join("\n")

export function buildVncScreenshotDockerArgs(options: {
  readonly binding: SessionContainerBinding
  readonly host: string
  readonly port: number
  readonly outputPath: string
  readonly previousPath?: string | undefined
  readonly diffWithPrevious: boolean
  readonly password?: string | undefined
}): ReadonlyArray<string> {
  const prevPath = options.previousPath ?? VNC_PREVIOUS_SCREENSHOT_PATH
  const script = [
    'HOST="$1"; PORT="$2"; OUT="$3"; PREV="$4"; DIFF="$5"',
    'if [ -f "$OUT" ]; then cp -f "$OUT" "$PREV" 2>/dev/null || true; fi',
    'if command -v vncdo >/dev/null 2>&1; then',
    '  if [ -n "${OA_VNC_PASSWORD:-}" ]; then vncdo -s "$HOST::$PORT" -p "$OA_VNC_PASSWORD" capture "$OUT"; else vncdo -s "$HOST::$PORT" capture "$OUT"; fi',
    'elif command -v python3 >/dev/null 2>&1; then',
    `  python3 -c ${JSON.stringify(VNC_PYTHON_CAPTURE_SCRIPT)} "$HOST" "$PORT" "$OUT"`,
    "else",
    '  echo "Neither vncdo (vncdotool) nor python3 is installed in the container." >&2; exit 127',
    "fi",
    'if [ "$DIFF" = "1" ] && [ -f "$PREV" ] && command -v python3 >/dev/null 2>&1; then',
    `  python3 -c ${JSON.stringify(VNC_PYTHON_DIFF_SCRIPT)} "$PREV" "$OUT"`,
    "fi"
  ].join("\n")

  const envArgs = options.password ? ["-e", `OA_VNC_PASSWORD=${options.password}`] : []
  return [
    "exec",
    ...envArgs,
    options.binding.containerName,
    "/bin/sh",
    "-c",
    script,
    "sh",
    options.host,
    String(options.port),
    options.outputPath,
    prevPath,
    options.diffWithPrevious ? "1" : "0"
  ]
}

export async function runContainerVncScreenshot(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  if (!binding.vnc) {
    return {
      ok: false,
      preview: "no VNC endpoint",
      content: "vnc_screenshot is only available when the active container stack exposes a VNC endpoint (port 5900)."
    }
  }
  const args = parseArgsRecord(rawArgs)
  const targetEndpoint = resolveVncHostAndPort(args, binding)
  if (!targetEndpoint.ok) {
    return {
      ok: false,
      preview: targetEndpoint.preview,
      content: targetEndpoint.content
    }
  }
  const rawOutPath = pickStr(args, "outputPath", "path") || VNC_DEFAULT_SCREENSHOT_PATH
  const outputPath = resolveContainerPosixPath(rawOutPath, binding)
  if (isForbiddenTBenchContainerPath(outputPath)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${outputPath} is hidden during Terminal-Bench evaluation.`
    }
  }
  const diffWithPrevious = args["diffWithPrevious"] === true
  const password = pickStr(args, "password") || undefined
  const prompt = pickStr(args, "prompt") || undefined

  const dockerArgs = buildVncScreenshotDockerArgs({
    binding,
    host: targetEndpoint.host,
    port: targetEndpoint.port,
    outputPath,
    diffWithPrevious,
    password
  })
  const captureRes = await execImpl({
    binding,
    args: dockerArgs,
    timeoutMs: VNC_TIMEOUT_MS
  })
  if (captureRes.timedOut) {
    return {
      ok: false,
      preview: "VNC capture timed out",
      content: `vnc_screenshot(${targetEndpoint.host}:${targetEndpoint.port}) timed out after ${VNC_TIMEOUT_MS}ms.`
    }
  }
  if (captureRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${captureRes.exitCode}`,
      content: `vnc_screenshot(${targetEndpoint.host}:${targetEndpoint.port}) failed: ${captureRes.stderr.trim() || `exit ${captureRes.exitCode}`}`
    }
  }

  const diffLine = captureRes.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .find((line) => line.startsWith("OA_VNC_DIFF:"))
  const diffSummary = diffLine ? diffLine.slice("OA_VNC_DIFF:".length).trim() : undefined

  const imageRes = await runContainerReadImage(
    JSON.stringify({
      path: outputPath,
      ...(prompt ? { prompt } : {})
    }),
    binding,
    execImpl
  )
  if (!imageRes.ok) {
    return {
      ok: false,
      preview: imageRes.preview,
      content: `Captured VNC frame from ${targetEndpoint.host}:${targetEndpoint.port} to ${outputPath}, but failed to load image: ${imageRes.content}`
    }
  }

  const images: ReadonlyArray<WorkspaceToolImageAttachment> | undefined = imageRes.images?.map((img) => ({
    ...img,
    label: `vnc://${targetEndpoint.host}:${targetEndpoint.port} (${outputPath})`
  }))

  return {
    ok: true,
    preview: `VNC ${targetEndpoint.host}:${targetEndpoint.port} · ${imageRes.preview}`,
    content: [
      `Captured VNC screenshot from ${targetEndpoint.host}:${targetEndpoint.port} -> ${outputPath}.`,
      ...(diffSummary ? [`Visual diff vs previous frame: ${diffSummary}`] : []),
      imageRes.content
    ].join("\n"),
    ...(images ? { images } : {})
  }
}

export function createContainerVncScreenshotTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: ContainerExecFn = execInContainer
): WorkspaceTool {
  return {
    name: VNC_SCREENSHOT_TOOL_NAME,
    description:
      "Capture a live PNG screenshot from the active compose VNC workstation (port 5900) and attach it for multimodal visual inspection, with optional visual diff against the previous frame.",
    readOnly: true,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => Boolean(getBinding()?.vnc),
    isReadOnly: () => true,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseArgsRecord(raw)
      const host = pickStr(rec, "host")
      const port = pickNum(rec, "port")
      const diff = rec["diffWithPrevious"] === true
      return [
        host ? `${host}${port !== undefined ? `:${port}` : ""}` : "",
        diff ? "diff=true" : ""
      ]
        .filter(Boolean)
        .join(" ") || "capture"
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        host: {
          type: "string",
          description: "Optional VNC server hostname inside the compose network (defaults to detected VNC service, e.g. 'legacy-workstation')."
        },
        port: {
          type: "number",
          description: "Optional VNC TCP port (defaults to 5900)."
        },
        diffWithPrevious: {
          type: "boolean",
          description: "When true, compare against the previous captured frame and report changed-pixel summary."
        },
        prompt: {
          type: "string",
          description: "Optional visual inspection focus hint."
        }
      },
      required: []
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding || !binding.vnc) {
        return Effect.succeed({
          ok: false,
          preview: "no VNC endpoint",
          content:
            "vnc_screenshot is only available when the active container stack exposes a VNC endpoint (port 5900)."
        })
      }
      return Effect.promise(() => runContainerVncScreenshot(rawArgs, binding, execImpl))
    }
  }
}

export interface VncActionSpec {
  readonly host: string
  readonly port: number
  readonly kind: VncActionKind
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly endX?: number | undefined
  readonly endY?: number | undefined
  readonly button: number
  readonly text?: string | undefined
  readonly key?: string | undefined
  readonly delayMs: number
  readonly captureScreenshot: boolean
  readonly password?: string | undefined
  readonly vncdoArgs: ReadonlyArray<string>
  readonly rfbPayload: Readonly<Record<string, unknown>>
  readonly summary: string
}

function normalizeVncdoKey(rawKey: string): string {
  const map: Record<string, string> = {
    return: "enter",
    enter: "enter",
    escape: "esc",
    esc: "esc",
    backspace: "bsp",
    bsp: "bsp",
    delete: "del",
    del: "del",
    tab: "tab",
    space: "space",
    up: "up",
    down: "down",
    left: "left",
    right: "right",
    home: "home",
    end: "end",
    page_up: "pgup",
    pgup: "pgup",
    page_down: "pgdn",
    pgdn: "pgdn"
  }
  return rawKey
    .replace(/\+/g, "-")
    .split("-")
    .filter((tok) => tok.length > 0)
    .map((tok) => map[tok.toLowerCase()] ?? tok.toLowerCase())
    .join("-")
}

export function buildVncActionSpec(
  args: Record<string, unknown>,
  binding: SessionContainerBinding
):
  | { readonly ok: true; readonly spec: VncActionSpec }
  | { readonly ok: false; readonly preview: string; readonly content: string } {
  const targetEndpoint = resolveVncHostAndPort(args, binding)
  if (!targetEndpoint.ok) {
    return targetEndpoint
  }
  const rawKind = pickStr(args, "kind")
  if (!VNC_ACTION_KINDS.includes(rawKind as VncActionKind)) {
    return {
      ok: false,
      preview: "invalid action kind",
      content: `Invalid vnc_action \`kind\` "${rawKind}". Allowed kinds: ${VNC_ACTION_KINDS.join(", ")}.`
    }
  }
  const kind = rawKind as VncActionKind
  const rawButton = pickNum(args, "button")
  const button = rawButton !== undefined ? Math.floor(rawButton) : 1
  if (!Number.isInteger(button) || button < 1 || button > 3) {
    return {
      ok: false,
      preview: "invalid button",
      content: `Invalid mouse \`button\` "${String(args["button"])}". Expected 1 (left), 2 (middle), or 3 (right).`
    }
  }
  const rawDelay = pickNum(args, "delayMs")
  const delayMs =
    rawDelay !== undefined ? Math.max(0, Math.min(2_000, Math.floor(rawDelay))) : 150
  const captureScreenshot = args["captureScreenshot"] !== false
  const password = pickStr(args, "password") || undefined

  if (kind === "click" || kind === "double_click") {
    const x = pickNum(args, "x")
    const y = pickNum(args, "y")
    if (x === undefined || y === undefined || x < 0 || y < 0) {
      return {
        ok: false,
        preview: "missing coordinates",
        content: `vnc_action("${kind}") requires non-negative numeric \`x\` and \`y\` coordinates.`
      }
    }
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const vncdoArgs =
      kind === "click"
        ? ["move", String(ix), String(iy), "click", String(button)]
        : ["move", String(ix), String(iy), "click", String(button), "click", String(button)]
    return {
      ok: true,
      spec: {
        host: targetEndpoint.host,
        port: targetEndpoint.port,
        kind,
        x: ix,
        y: iy,
        button,
        delayMs,
        captureScreenshot,
        ...(password ? { password } : {}),
        vncdoArgs,
        rfbPayload: { kind, x: ix, y: iy, button, delayMs },
        summary: `${kind} (${ix},${iy})`
      }
    }
  }

  if (kind === "drag") {
    const x = pickNum(args, "x")
    const y = pickNum(args, "y")
    const endX = pickNum(args, "endX") ?? pickNum(args, "toX") ?? pickNum(args, "x2")
    const endY = pickNum(args, "endY") ?? pickNum(args, "toY") ?? pickNum(args, "y2")
    if (
      x === undefined ||
      y === undefined ||
      endX === undefined ||
      endY === undefined ||
      x < 0 ||
      y < 0 ||
      endX < 0 ||
      endY < 0
    ) {
      return {
        ok: false,
        preview: "missing drag coordinates",
        content:
          'vnc_action("drag") requires non-negative numeric `x`, `y`, `endX`, and `endY` coordinates.'
      }
    }
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const iex = Math.floor(endX)
    const iey = Math.floor(endY)
    return {
      ok: true,
      spec: {
        host: targetEndpoint.host,
        port: targetEndpoint.port,
        kind,
        x: ix,
        y: iy,
        endX: iex,
        endY: iey,
        button,
        delayMs,
        captureScreenshot,
        ...(password ? { password } : {}),
        vncdoArgs: [
          "move",
          String(ix),
          String(iy),
          "mousedown",
          String(button),
          "move",
          String(iex),
          String(iey),
          "mouseup",
          String(button)
        ],
        rfbPayload: { kind, x: ix, y: iy, endX: iex, endY: iey, button, delayMs },
        summary: `drag (${ix},${iy})->(${iex},${iey})`
      }
    }
  }

  if (kind === "type") {
    const rawText = typeof args["text"] === "string" ? args["text"] : ""
    if (rawText.length === 0) {
      return {
        ok: false,
        preview: "missing text",
        content: 'vnc_action("type") requires a non-empty `text` string.'
      }
    }
    if (rawText.length > VNC_MAX_TYPE_CHARS) {
      return {
        ok: false,
        preview: "text too long",
        content: `vnc_action("type") text exceeds maximum ${VNC_MAX_TYPE_CHARS} characters.`
      }
    }
    return {
      ok: true,
      spec: {
        host: targetEndpoint.host,
        port: targetEndpoint.port,
        kind,
        button,
        text: rawText,
        delayMs,
        captureScreenshot,
        ...(password ? { password } : {}),
        vncdoArgs: ["type", rawText],
        rfbPayload: { kind, text: rawText, delayMs },
        summary: `type (${rawText.length} chars)`
      }
    }
  }

  const key = pickStr(args, "key")
  if (!key || !SAFE_VNC_KEY_RE.test(key)) {
    return {
      ok: false,
      preview: "invalid key",
      content: `vnc_action("key") requires a valid \`key\` name or chord (e.g. "Return", "Tab", "Escape", "ctrl-c", "alt-f4").`
    }
  }
  const normalizedVncdoKey = normalizeVncdoKey(key)
  return {
    ok: true,
    spec: {
      host: targetEndpoint.host,
      port: targetEndpoint.port,
      kind,
      button,
      key,
      delayMs,
      captureScreenshot,
      ...(password ? { password } : {}),
      vncdoArgs: ["key", normalizedVncdoKey],
      rfbPayload: { kind, key, delayMs },
      summary: `key ${key}`
    }
  }
}

export function buildVncActionDockerArgs(
  spec: VncActionSpec,
  binding: SessionContainerBinding
): ReadonlyArray<string> {
  const script = [
    'HOST="$1"; PORT="$2"; PAYLOAD="$3"; shift 3',
    'if command -v vncdo >/dev/null 2>&1; then',
    '  if [ -n "${OA_VNC_PASSWORD:-}" ]; then vncdo -s "$HOST::$PORT" -p "$OA_VNC_PASSWORD" "$@"; else vncdo -s "$HOST::$PORT" "$@"; fi',
    'elif command -v python3 >/dev/null 2>&1; then',
    `  python3 -c ${JSON.stringify(VNC_PYTHON_ACTION_SCRIPT)} "$HOST" "$PORT" "$PAYLOAD"`,
    "else",
    '  echo "Neither vncdo (vncdotool) nor python3 is installed in the container." >&2; exit 127',
    "fi"
  ].join("\n")

  const envArgs = spec.password ? ["-e", `OA_VNC_PASSWORD=${spec.password}`] : []
  return [
    "exec",
    ...envArgs,
    binding.containerName,
    "/bin/sh",
    "-c",
    script,
    "sh",
    spec.host,
    String(spec.port),
    JSON.stringify(spec.rfbPayload),
    ...spec.vncdoArgs
  ]
}

export async function runContainerVncAction(
  rawArgs: string,
  binding: SessionContainerBinding,
  execImpl: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  if (!binding.vnc) {
    return {
      ok: false,
      preview: "no VNC endpoint",
      content: "vnc_action is only available when the active container stack exposes a VNC endpoint (port 5900)."
    }
  }
  const args = parseArgsRecord(rawArgs)
  const built = buildVncActionSpec(args, binding)
  if (!built.ok) {
    return {
      ok: false,
      preview: built.preview,
      content: built.content
    }
  }
  const { spec } = built
  const dockerArgs = buildVncActionDockerArgs(spec, binding)
  const res = await execImpl({
    binding,
    args: dockerArgs,
    timeoutMs: VNC_TIMEOUT_MS
  })
  if (res.timedOut) {
    return {
      ok: false,
      preview: "VNC action timed out",
      content: `vnc_action(${spec.summary}) on ${spec.host}:${spec.port} timed out after ${VNC_TIMEOUT_MS}ms.`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `vnc_action(${spec.summary}) on ${spec.host}:${spec.port} failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }

  if (!spec.captureScreenshot) {
    return {
      ok: true,
      mutated: true,
      preview: `VNC ${spec.summary}`,
      content: `Dispatched VNC action (${spec.summary}) to ${spec.host}:${spec.port}.`
    }
  }

  const shot = await runContainerVncScreenshot(
    JSON.stringify({
      host: spec.host,
      port: spec.port,
      diffWithPrevious: true,
      ...(spec.password ? { password: spec.password } : {})
    }),
    binding,
    execImpl
  )
  if (!shot.ok) {
    return {
      ok: true,
      mutated: true,
      preview: `VNC ${spec.summary} (no frame)`,
      content: `Dispatched VNC action (${spec.summary}) to ${spec.host}:${spec.port}, but follow-up screenshot failed: ${shot.content}`
    }
  }

  return {
    ok: true,
    mutated: true,
    preview: `VNC ${spec.summary} · ${shot.preview}`,
    content: [
      `Dispatched VNC action (${spec.summary}) to ${spec.host}:${spec.port}.`,
      shot.content
    ].join("\n"),
    ...(shot.images ? { images: shot.images } : {})
  }
}

export function createContainerVncActionTool(
  getBinding: () => SessionContainerBinding | null,
  execImpl: ContainerExecFn = execInContainer
): WorkspaceTool {
  return {
    name: VNC_ACTION_TOOL_NAME,
    description:
      "Dispatch deterministic RFB/VNC pointer or keyboard input (`click`, `double_click`, `type`, `key`, `drag`) to the active compose VNC workstation (port 5900) and return updated screenshot metadata/image.",
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => Boolean(getBinding()?.vnc),
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const rec = parseArgsRecord(raw)
      const kind = pickStr(rec, "kind") || "action"
      const x = pickNum(rec, "x")
      const y = pickNum(rec, "y")
      const key = pickStr(rec, "key")
      if ((kind === "click" || kind === "double_click") && x !== undefined && y !== undefined) {
        return `${kind}(${Math.floor(x)},${Math.floor(y)})`
      }
      if (kind === "key" && key) return `key(${key})`
      if (kind === "type" && typeof rec["text"] === "string") return `type(${rec["text"].length} chars)`
      return kind
    },
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: [...VNC_ACTION_KINDS],
          description: "VNC input action kind: 'click', 'double_click', 'type', 'key', or 'drag'."
        },
        x: {
          type: "number",
          description: "Target X coordinate in pixels (required for click, double_click, drag start)."
        },
        y: {
          type: "number",
          description: "Target Y coordinate in pixels (required for click, double_click, drag start)."
        },
        endX: {
          type: "number",
          description: "Drag destination X coordinate in pixels (required for drag)."
        },
        endY: {
          type: "number",
          description: "Drag destination Y coordinate in pixels (required for drag)."
        },
        button: {
          type: "number",
          description: "Mouse button: 1=left (default), 2=middle, 3=right."
        },
        text: {
          type: "string",
          description: "Text string to type (required for kind='type')."
        },
        key: {
          type: "string",
          description: "Key name or chord (required for kind='key', e.g. 'Return', 'Tab', 'Escape', 'ctrl-c', 'alt-f4')."
        },
        host: {
          type: "string",
          description: "Optional VNC hostname (defaults to detected VNC service)."
        },
        port: {
          type: "number",
          description: "Optional VNC TCP port (defaults to 5900)."
        },
        captureScreenshot: {
          type: "boolean",
          description: "Capture and attach a fresh screenshot after dispatching the action (default true)."
        }
      },
      required: ["kind"]
    },
    executeRaw: (rawArgs) => {
      const binding = getBinding()
      if (!binding || !binding.vnc) {
        return Effect.succeed({
          ok: false,
          preview: "no VNC endpoint",
          content:
            "vnc_action is only available when the active container stack exposes a VNC endpoint (port 5900)."
        })
      }
      return Effect.promise(() => runContainerVncAction(rawArgs, binding, execImpl))
    }
  }
}

function runContainerEnvInfo(
  ctx: WorkspaceToolContext,
  binding: SessionContainerBinding
): WorkspaceToolOutput {
  const lines = [
    `Environment: Terminal-Bench Linux container`,
    `Container: ${binding.containerName}`,
    `Task: ${binding.taskSlug ?? "(attached)"}`,
    `Container workdir: ${binding.containerWorkdir}`,
    ...(binding.composeProjectName
      ? [
          `Compose project: ${binding.composeProjectName}`,
          ...(binding.primaryService ? [`Primary service: ${binding.primaryService}`] : []),
          ...(binding.composeServices && binding.composeServices.length > 0
            ? [`Compose services: ${binding.composeServices.join(", ")}`]
            : [])
        ]
      : []),
    ...(binding.vnc ? [`VNC bridge: ${binding.vnc.host}:${binding.vnc.port}`] : []),
    `Sandbox: container (${binding.containerName}; host sandbox skipped)`,
    ...(ctx.model ? [`Active model: ${ctx.model}`] : []),
    ...(ctx.provider ? [`Provider: ${ctx.provider} (mode: ${ctx.mode ?? "auto"})`] : [])
  ]
  return {
    ok: true,
    preview: `${binding.taskSlug ?? binding.containerName} · ${binding.containerWorkdir}`,
    content: lines.join("\n")
  }
}

function formatContainerToolDescription(tool: WorkspaceTool): string {
  switch (tool.name) {
    case "read":
      return `${tool.description} Container pagination: defaults to ${DEFAULT_CONTAINER_READ_MAX_LINES} lines / ${Math.round(DEFAULT_CONTAINER_READ_MAX_BYTES / 1024)} KB (explicit limit capped at ${EXPLICIT_CONTAINER_READ_MAX_LINES} lines / ${Math.round(EXPLICIT_CONTAINER_READ_MAX_BYTES / 1024)} KB). Prefer grep() first to locate symbols, then line-ranged read(path, offset, limit) for large files.`
    case "grep":
      return `${tool.description} Preferred for large container codebases before calling line-ranged read(path, offset, limit); also works on spilled /tmp/oa-out-N.log files.`
    case "bash":
      return `${tool.description} Container output over ${Math.round(CONTAINER_BASH_SPILL_MAX_BYTES / 1024)} KB or ${CONTAINER_BASH_SPILL_MAX_LINES} lines is automatically spilled to /tmp/oa-out-N.log inside the container (never /app) with a head+tail preview inspectable via read or grep.`
    default:
      return tool.description
  }
}

export interface WrapContainerToolsOptions {
  readonly execInContainer?: ContainerExecFn | undefined
}

/**
 * Wraps Psionic Code's workspace tools so that whenever a Terminal-Bench container
 * binding is active on the session, `read`, `list`, `glob`, `grep`, `write`, `edit`,
 * `bash`, and `env_info` execute transparently inside the isolated Linux container.
 */
export function wrapWorkspaceToolsForContainer(
  tools: ReadonlyArray<WorkspaceTool>,
  getBinding: () => SessionContainerBinding | null,
  options: WrapContainerToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  const execFn = options.execInContainer ?? execInContainer
  return tools.map((tool): WorkspaceTool => {
    if (
      tool.name !== "read" &&
      tool.name !== "list" &&
      tool.name !== "glob" &&
      tool.name !== "grep" &&
      tool.name !== "write" &&
      tool.name !== "edit" &&
      tool.name !== "bash" &&
      tool.name !== "env_info"
    ) {
      return tool
    }
    const containerDescription = formatContainerToolDescription(tool)
    return {
      ...tool,
      get description(): string {
        return getBinding() !== null ? containerDescription : tool.description
      },
      executeRaw: (rawArgs, ctx) => {
        const binding = getBinding()
        if (!binding) {
          return tool.executeRaw(rawArgs, ctx)
        }
        if (tool.name === "env_info") {
          return Effect.sync(() => runContainerEnvInfo(ctx, binding))
        }
        return Effect.promise((fiberSignal) => {
          const combinedSignal = ctx.signal
            ? AbortSignal.any([fiberSignal, ctx.signal])
            : fiberSignal
          switch (tool.name) {
            case "read":
              return runContainerRead(rawArgs, binding, execFn)
            case "list":
              return runContainerList(rawArgs, binding)
            case "glob":
              return runContainerGlob(rawArgs, binding)
            case "grep":
              return runContainerGrep(rawArgs, binding)
            case "write":
              return runContainerWrite(rawArgs, binding)
            case "edit":
              return runContainerEdit(rawArgs, binding)
            case "bash":
              return runContainerBash(rawArgs, binding, execFn, { signal: combinedSignal })
            default:
              return Effect.runPromise(tool.executeRaw(rawArgs, ctx))
          }
        })
      }
    }
  })
}
