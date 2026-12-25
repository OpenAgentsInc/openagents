/**
 * First-party `psionic/oa-containers` plugin — Bounded container `read` pagination,
 * oversized `bash` output spill previews, and read-only shell command classification.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  execDockerPipe,
  type ContainerDockerExecResult,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"

export const MAX_CONTAINER_OUTPUT_CHARS = 18_000
export const DEFAULT_CONTAINER_BASH_TIMEOUT_MS = 90_000
export const MAX_CONTAINER_BASH_TIMEOUT_MS = 300_000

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
export const CONTAINER_BASH_SPILL_WRITE_TIMEOUT_MS = 10_000

export type ContainerExecFn = typeof execDockerPipe
export type DockerExecResult = ContainerDockerExecResult
export const execInContainer = execDockerPipe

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

export function allocateContainerBashBgTask(containerName: string): {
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

export function allocateContainerBashSpillPath(containerName: string): string {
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
    args: ["exec", binding.containerName, "/bin/sh", "-c", `rm -f ${CONTAINER_BASH_SPILL_DIR}/oa-out-*.log`],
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
  if (
    firstNl >= 0 &&
    firstNl < tail.length - 1 &&
    tail.length - firstNl >= Math.floor(tail.length * 0.5)
  ) {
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

export function parseContainerArgsRecord(rawArgs: string): Record<string, unknown> {
  const decoded = Schema.decodeOption(JsonObjectSchema)(rawArgs.trim() || "{}")
  return Option.isSome(decoded) ? { ...decoded.value } : {}
}

export function pickContainerStr(
  rec: Record<string, unknown>,
  ...keys: ReadonlyArray<string>
): string {
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return ""
}

export function pickContainerNum(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === "number" && Number.isFinite(val) ? val : undefined
}

export function truncateContainerOutput(
  text: string,
  maxChars: number = MAX_CONTAINER_OUTPUT_CHARS
): string {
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

export interface SingleLineHeredocNormalization {
  readonly command: string
  readonly normalized: boolean
}

function findUnquotedSingleLineHeredocOnLine(line: string):
  | {
      readonly opIndex: number
      readonly afterDelimIndex: number
      readonly dash: string
      readonly quote: string
      readonly delimiter: string
    }
  | undefined {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length - 2; i += 1) {
    const ch = line[i]!
    if (ch === "\\" && !inSingle) {
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (inSingle || inDouble) continue
    if (ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<" && (i === 0 || line[i - 1] !== "<")) {
      const rest = line.slice(i)
      const m = /^<<(-?)\s*(['"]?)([A-Z][A-Z0-9_]{1,23})\2(?=\s|$)/.exec(rest)
      if (m && m[3]) {
        return {
          opIndex: i,
          afterDelimIndex: i + m[0].length,
          dash: m[1] ?? "",
          quote: m[2] ?? "",
          delimiter: m[3]
        }
      }
    }
  }
  return undefined
}

/**
 * Repair single-line bash heredocs (`python3 - <<'EOF' import ... EOF` or `cat > f <<'EOF' ... EOF`)
 * emitted without a newline after `'EOF'` inside JSON `bash` arguments. Without normalization,
 * `/bin/bash -c` treats inline tokens after `<<'EOF'` as argv and feeds 0-byte stdin (`exit 0`,
 * empty output). Already-valid multi-line heredocs and `<<<` here-strings are returned verbatim.
 */
export function normalizeSingleLineBashHeredoc(command: string): SingleLineHeredocNormalization {
  if (!command.includes("<<")) {
    return { command, normalized: false }
  }
  const rawLines = command.split(/\r?\n/)
  let changed = false
  const outLines: Array<string> = []

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx]!
    const hit = findUnquotedSingleLineHeredocOnLine(line)
    if (!hit) {
      outLines.push(line)
      continue
    }
    // Leave valid multi-line heredocs untouched when a subsequent line closes the delimiter.
    const hasMultilineCloser = rawLines
      .slice(idx + 1)
      .some((later) => later.trim() === hit.delimiter)
    if (hasMultilineCloser) {
      outLines.push(line)
      continue
    }

    const tailAfterDelim = line.slice(hit.afterDelimIndex)
    if (tailAfterDelim.trim().length === 0) {
      outLines.push(line)
      continue
    }

    // Keep any shell redirections (`> /path`, `2>&1`) immediately following the delimiter on the header line.
    const redirMatch =
      /^((?:\s+(?:\d*>&\d+|\d*>>?\s*(?:\/[^\s;|&'"]+|\.\/[^\s;|&'"]+|'[^']*'|"[^"]*")))*)(.*)$/.exec(
        tailAfterDelim
      )
    const headerRedirs = redirMatch?.[1] ?? ""
    const inlineRest = (redirMatch?.[2] ?? tailAfterDelim).trim()
    if (inlineRest.length === 0) {
      outLines.push(line)
      continue
    }

    const escapedDelim = hit.delimiter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const closerRe = new RegExp(
      `^([\\s\\S]*?)\\s+${escapedDelim}(?:\\s*((?:&&|\\|\\||;)\\s*[\\s\\S]*))?$`
    )
    const closerMatch = closerRe.exec(inlineRest)
    const body = (closerMatch ? (closerMatch[1] ?? "") : inlineRest).trim()
    const trailingChain = closerMatch?.[2]?.trim() ?? ""
    if (body.length === 0) {
      outLines.push(line)
      continue
    }

    const prefix = line.slice(0, hit.opIndex)
    const chainSuffix = trailingChain.length > 0 ? ` ${trailingChain}` : ""
    const headerLine = `${prefix}<<${hit.dash}${hit.quote}${hit.delimiter}${hit.quote}${headerRedirs}${chainSuffix}`
    outLines.push(headerLine, body, hit.delimiter)
    changed = true
  }

  return changed ? { command: outLines.join("\n"), normalized: true } : { command, normalized: false }
}

export function isLikelyReadOnlyContainerBash(command: string): boolean {
  const trimmed = normalizeSingleLineBashHeredoc(command).command.trim()
  if (trimmed.length === 0) return true
  const heredocMatch = trimmed.match(/^([^\n]*?)<<-?\s*['"]?([A-Za-z0-9_]+)['"]?([^\n]*)\n([\s\S]*)$/)
  const shellHeader = heredocMatch ? `${heredocMatch[1] ?? ""} ${heredocMatch[3] ?? ""}` : trimmed
  const withoutQuotesAndStdRedir = shellHeader
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/\b2>\s*\/dev\/null\b/g, "")
    .replace(/\b2>&1\b/g, "")
    .replace(/\b1>&2\b/g, "")
  if (/(?:^|[^-])>>?/.test(withoutQuotesAndStdRedir)) return false
  if (SHELL_MUTATION_RE.test(withoutQuotesAndStdRedir)) return false
  if (/\bpython3?\b/.test(withoutQuotesAndStdRedir) && PYTHON_WRITE_TOKEN_RE.test(trimmed)) {
    return false
  }
  return true
}
