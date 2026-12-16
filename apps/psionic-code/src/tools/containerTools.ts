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
  WorkspaceToolOutput
} from "./workspaceTools.ts"

const MAX_OUTPUT_CHARS = 18_000
const DEFAULT_BASH_TIMEOUT_MS = 90_000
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

export function resetContainerBashSpillCounter(containerName?: string): void {
  if (containerName !== undefined) {
    containerBashSpillSeq.delete(containerName)
  } else {
    containerBashSpillSeq.clear()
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

export async function runContainerBash(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer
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
  const timeoutMs = Math.max(
    1_000,
    Math.min(MAX_BASH_TIMEOUT_MS, Math.floor(pickNum(args, "timeoutMs") ?? DEFAULT_BASH_TIMEOUT_MS))
  )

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
      "-w",
      containerCwd,
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ -x /bin/bash ]; then exec /bin/bash -c "$1"; else exec /bin/sh -c "$1"; fi',
      "sh",
      command
    ],
    timeoutMs
  })

  const stdoutText = res.stdout.toString("utf8")
  const stderrText = res.stderr
  const combined = [stdoutText, stderrText]
    .filter((s) => s.length > 0)
    .join(stdoutText.endsWith("\n") ? "" : "\n")
    .trimEnd()
  const lines = combined.length > 0 ? combined.split(/\r?\n/).length : 0
  const rawBytes = Buffer.byteLength(combined, "utf8")
  const preview = res.timedOut
    ? `timed out after ${Math.round(timeoutMs / 1000)}s`
    : `exit ${res.exitCode} · ${lines} ${lines === 1 ? "line" : "lines"}`
  const header = res.timedOut
    ? `[container ${binding.containerName} @ ${containerCwd}] command timed out after ${timeoutMs}ms`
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
    ok: !res.timedOut && res.exitCode === 0,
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
        return Effect.promise(() => {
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
              return runContainerBash(rawArgs, binding, execFn)
            default:
              return Effect.runPromise(tool.executeRaw(rawArgs, ctx))
          }
        })
      }
    }
  })
}
