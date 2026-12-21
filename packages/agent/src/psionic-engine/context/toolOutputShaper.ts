/**
 * Layer 2 — Tool output ANSI/control noise sanitization and fail-closed structured runner shaping
 * (`OMP-01` / `#14884`).
 *
 * Strips raw ANSI/OSC/CSI escape sequences and `\r` spinner overwrites before tool results enter
 * model context or `<persisted-output>` spill files, and prepends a compact (`<= 2,500` chars)
 * structured failure header for common dev/test runners (`vitest`, `bun test`, `tsc`/`tsgo`/`tsrs`,
 * `verify-local-bundle`) while keeping raw TUI SGR colors untouched.
 */
import { byteBoundary } from "../../tools/workspaceTools.ts"
import {
  stripAnsiAndControlNoise,
  type StripAnsiAndControlOptions
} from "../../tools/workspaceTools.ts"

export { stripAnsiAndControlNoise, type StripAnsiAndControlOptions }

export const MAX_SHAPED_HEADER_CHARS = 2_500
export const MAX_TSC_SHAPED_DIAGNOSTICS = 25

export type ShapedRunnerKind =
  | "none"
  | "already_shaped"
  | "test_runner"
  | "typescript"
  | "bundle_verifier"

export interface ShapeToolOutputInput {
  readonly toolName: string
  readonly content: string
  readonly command?: string | undefined
  readonly cwd?: string | undefined
  readonly maxHeaderChars?: number | undefined
  readonly exitNonZero?: boolean | undefined
}

export interface ShapedToolOutputResult {
  readonly kind: ShapedRunnerKind
  /** Full ANSI/control-sanitized output suitable for disk spill persistence. */
  readonly cleanedContent: string
  /** Optional leading `exit <N>` / `timed out` status line preserved from `bashTool`. */
  readonly leadingStatusLine?: string | undefined
  /** Bounded (`<= 2_500` chars) structured runner failure summary when a runner failure matched. */
  readonly header?: string | undefined
  /**
   * Cleaned body with noisy passing-test checkmarks (`✓ ...`) and progress frames dropped
   * so inline output and `<persisted-output>` previews retain high-signal failure context.
   */
  readonly filteredBody: string
}

const LEADING_BASH_STATUS_RE =
  /^(exit\s+(?:\d+|SIG[A-Z0-9]+|error)(?:\s+\(no output\))?|timed out after \d+ms|aborted)$/i

const ALREADY_SHAPED_SENTINELS = [
  "[Structured Test Failure Summary]",
  "[Structured TypeScript Diagnostics",
  "[Structured Bundle Purity Failure]"
] as const

// TypeScript diagnostics:
//   1) `src/foo.ts(42,7): error TS2322: Type 'string' is not assignable...`
//   2) `src/foo.ts:42:7 - error TS2322: Type 'string' is not assignable...`
const TSC_PAREN_DIAG_RE = /^([^\s:(][^\n]*?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/
const TSC_COLON_DIAG_RE = /^([^\s:][^\n]*?):(\d+):(\d+)\s*-\s*error\s+(TS\d+):\s*(.+)$/

// Vitest / Bun test markers
const VITEST_BANNER_RE = /^\s*RUN\s+v\d+\.\d+/m
const BUN_TEST_BANNER_RE = /^bun test v\d+\.\d+/m
const VITEST_FAIL_HEADER_RE = /^\s*FAIL\s+(.+?)\s*$/
const BUN_FAIL_HEADER_RE = /^\s*\(fail\)\s+(.+?)\s*$/
const PASSING_CHECKMARK_LINE_RE =
  /^\s*(?:[✓✔]\s+|\(pass\)\s+|❯\s+\S+\s+(?:\[queued\]|\d+\/\d+)\s*$)/
const VITEST_TRANSIENT_ZERO_SUMMARY_RE =
  /^\s*(?:Test Files\s+0 passed\s*\(\d+\)|Tests\s+\d+\s+passed\s*\(\d+\)|Start at\s+\d{2}:\d{2}:\d{2}|Duration\s+[\d.]+m?s)\s*$/

const ASSERTION_SIGNAL_LINE_RE =
  /^\s*(?:(?:AssertionError|Error|TypeError|RangeError|ReferenceError|SyntaxError)\b.*|- Expected\b.*|\+ Received\b.*|Expected\s*:.*|Received\s*:.*|-\s+\S.*|\+\s+\S.*|expected\s+.+\s+to\s+.*)$/

const STACK_FRAME_CANDIDATE_RE =
  /^\s*(?:❯|at)\s+(?:.+?\s+\()?([^\s():]+?\.(?:[cm]?[jt]sx?|py|rs|go|coax)):(\d+)(?::(\d+))?\)?/

function capHeaderSafely(lines: ReadonlyArray<string>, maxChars: number): string {
  const effectiveMax = Math.max(256, Math.min(MAX_SHAPED_HEADER_CHARS, Math.floor(maxChars)))
  const out: Array<string> = []
  let used = 0
  for (const line of lines) {
    const needed = (out.length > 0 ? 1 : 0) + line.length
    if (used + needed > effectiveMax) {
      const remaining = effectiveMax - used - (out.length > 0 ? 1 : 0)
      if (remaining > 48 && out.length === 0) {
        out.push(`${line.slice(0, byteBoundary(line, remaining - 1))}…`)
      } else if (remaining >= 32) {
        out.push("... [additional diagnostics see full output]")
      }
      break
    }
    out.push(line)
    used += needed
  }
  return out.join("\n")
}

function splitLeadingStatus(cleaned: string): {
  readonly statusLine?: string | undefined
  readonly body: string
} {
  const nl = cleaned.indexOf("\n")
  if (nl < 0) {
    return LEADING_BASH_STATUS_RE.test(cleaned.trim())
      ? { statusLine: cleaned.trim(), body: "" }
      : { body: cleaned }
  }
  const first = cleaned.slice(0, nl).trim()
  if (LEADING_BASH_STATUS_RE.test(first)) {
    return { statusLine: first, body: cleaned.slice(nl + 1) }
  }
  return { body: cleaned }
}

function hasAlreadyShapedSentinel(body: string): boolean {
  const head = body.slice(0, 256).trimStart()
  return ALREADY_SHAPED_SENTINELS.some((sentinel) => head.startsWith(sentinel))
}

function normalizeWorkspaceRelPath(rawPath: string, cwd?: string): string {
  const trimmed = rawPath.trim()
  if (!cwd) return trimmed
  const cleanCwd = cwd.replace(/\/+$/, "")
  if (cleanCwd.length > 0 && trimmed.startsWith(`${cleanCwd}/`)) {
    return trimmed.slice(cleanCwd.length + 1)
  }
  return trimmed
}

function isWorkspaceFrame(framePath: string): boolean {
  if (
    framePath.includes("node_modules/") ||
    framePath.includes("node_modules\\") ||
    framePath.startsWith("node:") ||
    framePath.includes("/.bun/")
  ) {
    return false
  }
  return true
}

function detectAndShapeBundleVerifier(
  body: string,
  maxHeaderChars: number
): { readonly header: string; readonly filteredBody: string } | undefined {
  if (
    !body.includes("[verify-local-bundle]") &&
    !body.includes("PURITY FAIL") &&
    !body.includes("CLOUD GATE FAIL")
  ) {
    return undefined
  }
  const lines = body.split("\n")
  const hasFailure = lines.some(
    (l) =>
      (l.includes("[verify-local-bundle]") && l.includes("ok=false")) ||
      l.includes("PURITY FAIL") ||
      l.includes("CLOUD GATE FAIL") ||
      /^\s*Layer\s+\d+.*:\s*FAIL\b/.test(l) ||
      /^\s*\[FAIL\]\s+/.test(l)
  )
  if (!hasFailure) return undefined

  const headerLines: Array<string> = ["[Structured Bundle Purity Failure]"]
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    if (
      (trimmed.startsWith("[verify-local-bundle]") && trimmed.includes("ok=false")) ||
      trimmed.includes("PURITY FAIL") ||
      trimmed.includes("CLOUD GATE FAIL") ||
      /^Layer\s+\d+.*:\s*FAIL\b/.test(trimmed) ||
      /^\[FAIL\]\s+/.test(trimmed) ||
      /^Forbidden\b/i.test(trimmed)
    ) {
      headerLines.push(line.trimEnd())
    }
  }
  if (headerLines.length <= 1) return undefined

  const filteredBody = lines
    .filter((l) => !/^\s*\[PASS\]\s+/.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")

  return {
    header: capHeaderSafely(headerLines, maxHeaderChars),
    filteredBody
  }
}

interface ParsedTscDiagnostic {
  readonly file: string
  readonly line: string
  readonly col: string
  readonly code: string
  readonly message: string
}

function detectAndShapeTypeScript(
  body: string,
  maxHeaderChars: number,
  cwd?: string
): { readonly header: string; readonly filteredBody: string } | undefined {
  if (!/error\s+TS\d+:/m.test(body)) return undefined

  const lines = body.split("\n")
  const diagnostics: Array<ParsedTscDiagnostic> = []
  const seenKeys = new Set<string>()

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    const m = TSC_PAREN_DIAG_RE.exec(trimmed) ?? TSC_COLON_DIAG_RE.exec(trimmed)
    if (!m) continue
    const file = normalizeWorkspaceRelPath(m[1]!, cwd)
    const line = m[2]!
    const col = m[3]!
    const code = m[4]!
    const message = m[5]!.trim()
    const dedupKey = `${file}:${line}:${col}:${code}:${message}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    diagnostics.push({ file, line, col, code, message })
  }

  if (diagnostics.length === 0) return undefined

  const byFile = new Map<string, Array<ParsedTscDiagnostic>>()
  for (const diag of diagnostics) {
    let group = byFile.get(diag.file)
    if (!group) {
      group = []
      byFile.set(diag.file, group)
    }
    group.push(diag)
  }

  const totalCount = diagnostics.length
  const totalFiles = byFile.size
  const capped = diagnostics.slice(0, MAX_TSC_SHAPED_DIAGNOSTICS)
  const shownByFile = new Map<string, Array<ParsedTscDiagnostic>>()
  for (const diag of capped) {
    let group = shownByFile.get(diag.file)
    if (!group) {
      group = []
      shownByFile.set(diag.file, group)
    }
    group.push(diag)
  }

  const effectiveBudget = Math.max(
    400,
    Math.min(MAX_SHAPED_HEADER_CHARS, Math.floor(maxHeaderChars))
  )
  // Budget per diagnostic message so up to 25 `file(line,col): error TSxxxx` lines ALWAYS fit without
  // ever truncating the file path, (line,col), or TSxxxx code!
  const perDiagMsgCap = Math.max(
    48,
    Math.floor((effectiveBudget - 160) / Math.max(1, capped.length)) - 36
  )

  const headerLines: Array<string> = [
    totalCount > capped.length
      ? `[Structured TypeScript Diagnostics — ${totalCount} unique error(s) across ${totalFiles} file(s); showing first ${capped.length}]`
      : `[Structured TypeScript Diagnostics — ${totalCount} unique error(s) across ${totalFiles} file(s)]`
  ]

  for (const [file, group] of shownByFile) {
    if (totalFiles > 1) {
      headerLines.push(`# ${file} (${byFile.get(file)?.length ?? group.length})`)
    }
    for (const d of group) {
      const prefix = `${d.file}(${d.line},${d.col}): error ${d.code}: `
      const msg =
        d.message.length > perDiagMsgCap
          ? `${d.message.slice(0, byteBoundary(d.message, Math.max(24, perDiagMsgCap - 1)))}…`
          : d.message
      headerLines.push(`${prefix}${msg}`)
    }
  }
  if (totalCount > capped.length) {
    headerLines.push(`... (+${totalCount - capped.length} more TypeScript error(s) in full output)`)
  }

  return {
    header: capHeaderSafely(headerLines, effectiveBudget),
    filteredBody: body
  }
}

interface ExtractedTestFailureBlock {
  readonly header: string
  readonly assertions: Array<string>
  readonly frame?: string | undefined
}

function detectAndShapeTestRunner(
  body: string,
  maxHeaderChars: number,
  cwd?: string
): { readonly header: string; readonly filteredBody: string } | undefined {
  const isVitestLike =
    VITEST_BANNER_RE.test(body) ||
    /^\s*FAIL\s+\S+/m.test(body) ||
    body.includes("⎯⎯⎯ Failed Tests") ||
    /^\s*Test Files\s+\d+\s+failed/m.test(body)
  const isBunTestLike =
    BUN_TEST_BANNER_RE.test(body) ||
    (/^\s*\(fail\)\s+\S+/m.test(body) && /\b\d+\s+fail\b/m.test(body))

  if (!isVitestLike && !isBunTestLike) return undefined

  const lines = body.split("\n")
  const summaryLines: Array<string> = []
  const failures: Array<ExtractedTestFailureBlock> = []
  const seenFailHeaders = new Set<string>()
  let currentBlock: ExtractedTestFailureBlock | undefined

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue

    // Summary count lines at bottom of Vitest / Bun test
    if (
      /^(?:Test Files|Tests|Errors)\s+\d+\s+failed\b/i.test(trimmed) ||
      /^\d+\s+pass\b/i.test(trimmed) ||
      /^\d+\s+fail\b/i.test(trimmed)
    ) {
      if (!VITEST_TRANSIENT_ZERO_SUMMARY_RE.test(trimmed) && !summaryLines.includes(trimmed)) {
        summaryLines.push(trimmed)
      }
      continue
    }

    const vitestFail = VITEST_FAIL_HEADER_RE.exec(rawLine)
    const bunFail = !vitestFail ? BUN_FAIL_HEADER_RE.exec(rawLine) : null
    if (vitestFail || bunFail) {
      const label = vitestFail
        ? `FAIL ${vitestFail[1]!.trim()}`
        : `FAIL (bun) ${bunFail![1]!.trim()}`
      let existing = failures.find((f) => f.header === label)
      if (!existing && !seenFailHeaders.has(label)) {
        seenFailHeaders.add(label)
        existing = { header: label, assertions: [] }
        failures.push(existing)
      }
      currentBlock = existing
      continue
    }

    if (currentBlock) {
      if (currentBlock.assertions.length < 5 && ASSERTION_SIGNAL_LINE_RE.test(rawLine)) {
        const cleanAssertion = trimmed.length > 220 ? `${trimmed.slice(0, 219)}…` : trimmed
        if (!currentBlock.assertions.includes(cleanAssertion)) {
          currentBlock.assertions.push(cleanAssertion)
        }
        continue
      }

      if (currentBlock.frame === undefined) {
        const frameMatch = STACK_FRAME_CANDIDATE_RE.exec(rawLine)
        if (frameMatch && isWorkspaceFrame(frameMatch[1]!)) {
          const relFile = normalizeWorkspaceRelPath(frameMatch[1]!, cwd)
          const lineNo = frameMatch[2]!
          const colPart = frameMatch[3] ? `:${frameMatch[3]}` : ""
          currentBlock = {
            ...currentBlock,
            frame: `${relFile}:${lineNo}${colPart}`
          }
          const idx = failures.findIndex((f) => f.header === currentBlock!.header)
          if (idx >= 0) failures[idx] = currentBlock
        }
      }
    }
  }

  const hasExplicitFailSummary = summaryLines.some((s) => /\b[1-9]\d*\s+fail(?:ed)?\b/i.test(s))
  if (failures.length === 0 && !hasExplicitFailSummary) {
    return undefined
  }

  const headerLines: Array<string> = ["[Structured Test Failure Summary]"]
  if (summaryLines.length > 0) {
    headerLines.push(summaryLines.join(" · "))
  }
  for (const block of failures.slice(0, 12)) {
    headerLines.push(block.frame ? `${block.header} (${block.frame})` : block.header)
    for (const assertion of block.assertions.slice(0, 4)) {
      headerLines.push(`  ${assertion}`)
    }
    if (block.frame) {
      headerLines.push(`  at ${block.frame}`)
    }
  }
  if (failures.length > 12) {
    headerLines.push(`... (+${failures.length - 12} more failing test(s) in full output)`)
  }

  const filteredBody = lines
    .filter((l) => !PASSING_CHECKMARK_LINE_RE.test(l) && !VITEST_TRANSIENT_ZERO_SUMMARY_RE.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")

  return {
    header: capHeaderSafely(headerLines, maxHeaderChars),
    filteredBody
  }
}

/**
 * Sanitize ANSI/control sequences from a tool output and, when a known test/build/purity runner
 * failed, construct a bounded (`<= 2_500` chars) structured header plus checkmark-pruned preview body.
 *
 * Strictly idempotent: running `shapeToolOutput` on an already-shaped output produces the exact
 * same `cleanedContent` without duplicating headers.
 */
export function shapeToolOutput(input: ShapeToolOutputInput): ShapedToolOutputResult {
  const maxHeaderChars = Math.max(
    256,
    Math.min(MAX_SHAPED_HEADER_CHARS, Math.floor(input.maxHeaderChars ?? MAX_SHAPED_HEADER_CHARS))
  )

  if (input.toolName === "read") {
    return {
      kind: "none",
      cleanedContent: input.content,
      filteredBody: input.content
    }
  }

  const cleanedContent = stripAnsiAndControlNoise(input.content, {
    exitNonZero: input.exitNonZero
  })
  const { statusLine, body } = splitLeadingStatus(cleanedContent)

  if (hasAlreadyShapedSentinel(body)) {
    return {
      kind: "already_shaped",
      cleanedContent,
      ...(statusLine !== undefined ? { leadingStatusLine: statusLine } : {}),
      filteredBody: body
    }
  }

  // Only inspect bash / execute_batch / runner-like tool outputs
  if (input.toolName !== "bash" && input.toolName !== "execute_batch") {
    return {
      kind: "none",
      cleanedContent,
      ...(statusLine !== undefined ? { leadingStatusLine: statusLine } : {}),
      filteredBody: body
    }
  }

  const bundleShaped = detectAndShapeBundleVerifier(body, maxHeaderChars)
  if (bundleShaped) {
    return {
      kind: "bundle_verifier",
      cleanedContent,
      ...(statusLine !== undefined ? { leadingStatusLine: statusLine } : {}),
      header: bundleShaped.header,
      filteredBody: bundleShaped.filteredBody
    }
  }

  const tscShaped = detectAndShapeTypeScript(body, maxHeaderChars, input.cwd)
  if (tscShaped) {
    return {
      kind: "typescript",
      cleanedContent,
      ...(statusLine !== undefined ? { leadingStatusLine: statusLine } : {}),
      header: tscShaped.header,
      filteredBody: tscShaped.filteredBody
    }
  }

  const testShaped = detectAndShapeTestRunner(body, maxHeaderChars, input.cwd)
  if (testShaped) {
    return {
      kind: "test_runner",
      cleanedContent,
      ...(statusLine !== undefined ? { leadingStatusLine: statusLine } : {}),
      header: testShaped.header,
      filteredBody: testShaped.filteredBody
    }
  }

  return {
    kind: "none",
    cleanedContent,
    ...(statusLine !== undefined ? { leadingStatusLine: statusLine } : {}),
    filteredBody: body
  }
}

/**
 * Format an inline (non-spilled) model-facing tool string combining optional leading status,
 * structured runner header, and filtered body.
 */
export function formatShapedInlineToolOutput(shaped: ShapedToolOutputResult): string {
  if (!shaped.header) {
    return shaped.cleanedContent
  }
  const prefix = shaped.leadingStatusLine
    ? `${shaped.leadingStatusLine}\n${shaped.header}`
    : shaped.header
  const trimmedBody = shaped.filteredBody.trim()
  if (trimmedBody.length === 0) {
    return prefix
  }
  return `${prefix}\n\n${trimmedBody}`
}
