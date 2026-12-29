import fs from "node:fs"
import path from "node:path"
import * as Schema from "effect/Schema"
import { spawnWithProcessGroup } from "./osSandbox.ts"
import {
  isPathInsideCanonicalRoot,
  isWorkspaceConfined,
  resolveCanonicalAllowedRoots,
  resolveToolPath
} from "./pathConfinement.ts"
import {
  captureRawOutput,
  DEFAULT_GLOB_RESULTS,
  DEFAULT_GREP_HEAD_LIMIT,
  makeWorkspaceTool,
  MAX_GLOB_RESULTS,
  MAX_GREP_HEAD_LIMIT,
  MAX_TOOL_OUTPUT_CHARS,
  truncateOutput,
  type WorkspaceTool
} from "./types.ts"

const MAX_GLOB_BRACE_DEPTH = 16

function findMatchingBraceClose(fragment: string, openIdx: number): number {
  let depth = 0
  for (let i = openIdx; i < fragment.length; i += 1) {
    const ch = fragment[i]
    if (ch === "{") {
      depth += 1
    } else if (ch === "}") {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

function splitBraceAlternatives(inner: string): Array<string> {
  const alts: Array<string> = []
  let depth = 0
  let start = 0
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch === "{") {
      depth += 1
    } else if (ch === "}") {
      if (depth > 0) depth -= 1
    } else if (ch === "," && depth === 0) {
      alts.push(inner.slice(start, i))
      start = i + 1
    }
  }
  alts.push(inner.slice(start))
  return alts
}

function compileGlobFragment(fragment: string, braceDepth = 0): string {
  let out = ""
  for (let i = 0; i < fragment.length; i += 1) {
    const ch = fragment[i]
    const next = fragment[i + 1]
    if (ch === "*" && next === "*") {
      if (fragment[i + 2] === "/") {
        out += "(?:.*/)?"
        i += 2
      } else {
        out += ".*"
        i += 1
      }
    } else if (ch === "*") {
      out += "[^/]*"
    } else if (ch === "?") {
      out += "[^/]"
    } else if (ch === "{") {
      if (braceDepth < MAX_GLOB_BRACE_DEPTH) {
        const closeIdx = findMatchingBraceClose(fragment, i)
        if (closeIdx > i + 1) {
          const inner = fragment.slice(i + 1, closeIdx)
          const alts = splitBraceAlternatives(inner).map((part) =>
            compileGlobFragment(part, braceDepth + 1)
          )
          out += `(?:${alts.join("|")})`
          i = closeIdx
          continue
        }
      }
      out += "\\{"
    } else if (ch && /[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else if (ch) {
      out += ch
    }
  }
  return out
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replaceAll("\\", "/").replace(/^\.\//, "")
  return new RegExp(`^${compileGlobFragment(normalized)}$`, "i")
}

// --- `.gitignore`-Aware Pure-JS Fallback Walker for `glob` ---

interface GitignoreRule {
  readonly negated: boolean
  readonly dirOnly: boolean
  readonly regex: RegExp
}

function compileGitignoreLine(rawLine: string, baseRelDir: string): GitignoreRule | undefined {
  let line = rawLine.trim()
  if (!line || line.startsWith("#")) return undefined
  let negated = false
  if (line.startsWith("!")) {
    negated = true
    line = line.slice(1)
  }
  let dirOnly = false
  if (line.endsWith("/")) {
    dirOnly = true
    line = line.slice(0, -1)
  }
  if (!line) return undefined
  const anchored = line.startsWith("/")
  if (anchored) line = line.slice(1)
  const hasSlash = line.includes("/")
  const prefix = baseRelDir ? `${baseRelDir}/` : ""
  const fullPattern = anchored || hasSlash ? `${prefix}${line}` : `${prefix}**/${line}`
  return {
    negated,
    dirOnly,
    regex: globToRegExp(fullPattern)
  }
}

function loadGitignoreRules(dir: string, baseRelDir: string): Array<GitignoreRule> {
  const giPath = path.join(dir, ".gitignore")
  if (!fs.existsSync(giPath)) return []
  try {
    const text = fs.readFileSync(giPath, "utf8")
    const out: Array<GitignoreRule> = []
    for (const line of text.split(/\r?\n/)) {
      const compiled = compileGitignoreLine(line, baseRelDir)
      if (compiled) out.push(compiled)
    }
    return out
  } catch {
    return []
  }
}

function isIgnoredByGitignoreRules(
  relPath: string,
  isDir: boolean,
  rules: ReadonlyArray<GitignoreRule>
): boolean {
  let ignored = false
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue
    if (rule.regex.test(relPath)) {
      ignored = !rule.negated
    }
  }
  return ignored
}

function walkGlobFallback(
  startDir: string,
  rootReal: string,
  startInsideRoot: boolean,
  regex: RegExp
): Array<{ readonly fullPath: string; readonly displayPath: string }> {
  const collected: Array<{ readonly fullPath: string; readonly displayPath: string }> = []
  let visited = 0
  const MAX_WALK_NODES = 50_000

  // Load ancestor .gitignore files from rootReal down to startDir when inside workspace
  const initialRules: Array<GitignoreRule> = []
  if (startInsideRoot && startDir !== rootReal) {
    const relParts = path.relative(rootReal, startDir).split(path.sep).filter(Boolean)
    let cur = rootReal
    initialRules.push(...loadGitignoreRules(cur, ""))
    let relAccum = ""
    for (const part of relParts.slice(0, -1)) {
      cur = path.join(cur, part)
      relAccum = relAccum ? `${relAccum}/${part}` : part
      initialRules.push(...loadGitignoreRules(cur, relAccum))
    }
  }

  const walk = (dir: string, inheritedRules: ReadonlyArray<GitignoreRule>): void => {
    if (visited >= MAX_WALK_NODES) return
    const relDirFromStart = path.relative(startDir, dir).replaceAll("\\", "/")
    const relDirForGi = startInsideRoot
      ? path.relative(rootReal, dir).replaceAll("\\", "/")
      : relDirFromStart
    const localRules = loadGitignoreRules(dir, relDirForGi === "." ? "" : relDirForGi)
    const activeRules = localRules.length > 0 ? [...inheritedRules, ...localRules] : inheritedRules

    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited >= MAX_WALK_NODES) return
      visited += 1
      if (entry.name === ".git" || entry.name === "node_modules") continue
      const full = path.join(dir, entry.name)
      const relForGi = path
        .relative(startInsideRoot ? rootReal : startDir, full)
        .replaceAll("\\", "/")
      const isDir = entry.isDirectory()
      if (isIgnoredByGitignoreRules(relForGi, isDir, activeRules)) {
        continue
      }
      if (isDir) {
        walk(full, activeRules)
        continue
      }
      const relForPattern = path.relative(startDir, full).replaceAll("\\", "/")
      const relFromRoot = startInsideRoot
        ? path.relative(rootReal, full).replaceAll("\\", "/")
        : relForPattern
      if (regex.test(relForPattern) || regex.test(relFromRoot)) {
        collected.push({
          fullPath: full,
          displayPath: startInsideRoot ? relFromRoot : full
        })
      }
    }
  }

  walk(startDir, initialRules)
  return collected
}

const GlobInput = Schema.Struct({
  pattern: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GrepOutputMode = Schema.Literals(["files_with_matches", "content", "count"])

const GrepInput = Schema.Struct({
  pattern: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  include: Schema.optionalKey(Schema.String),
  glob: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  output_mode: Schema.optionalKey(GrepOutputMode),
  "-A": Schema.optionalKey(Schema.Number),
  "-B": Schema.optionalKey(Schema.Number),
  "-C": Schema.optionalKey(Schema.Number),
  after_context: Schema.optionalKey(Schema.Number),
  before_context: Schema.optionalKey(Schema.Number),
  context: Schema.optionalKey(Schema.Number),
  "-n": Schema.optionalKey(Schema.Boolean),
  "-i": Schema.optionalKey(Schema.Boolean),
  case_sensitive: Schema.optionalKey(Schema.Boolean),
  multiline: Schema.optionalKey(Schema.Boolean),
  head_limit: Schema.optionalKey(Schema.Number),
  offset: Schema.optionalKey(Schema.Number),
  max_results: Schema.optionalKey(Schema.Number)
})

export const globTool: WorkspaceTool = makeWorkspaceTool({
  name: "glob",
  description:
    "Find files matching a glob pattern (e.g. '**/*.ts', 'apps/*/package.json') using ripgrep `--files` honoring `.gitignore`, sorted by modification time descending.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match against relative file paths" },
      path: { type: "string", description: "Optional subdirectory to search (default: '.')" },
      limit: { type: "number", description: "Maximum number of matches (default: 100)" }
    },
    required: ["pattern"]
  },
  inputSchema: GlobInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.pattern,
  run: async (input, ctx) => {
    const confine = isWorkspaceConfined(ctx)
    const rootReal = fs.realpathSync(ctx.cwd)
    const startDir = resolveToolPath(ctx.cwd, input.path, confine, ctx.allowedRoots)
    const startInsideRoot =
      startDir === rootReal || startDir.startsWith(`${rootReal}${path.sep}`)
    const limit = Math.max(
      1,
      Math.min(MAX_GLOB_RESULTS, Math.floor(input.limit ?? DEFAULT_GLOB_RESULTS))
    )
    const normalizedPattern = input.pattern.trim().replaceAll("\\", "/").replace(/^\.\//, "")
    const hasSlash = normalizedPattern.includes("/")
    const regex = globToRegExp(hasSlash ? normalizedPattern : `**/${normalizedPattern}`)

    let candidates: Array<{ readonly fullPath: string; readonly displayPath: string }> | undefined

    if (ctx.disableRipgrepForGlob !== true) {
      const rgRes = await spawnWithProcessGroup({
        command: "rg",
        args: [
          "--files",
          "--no-require-git",
          "--color",
          "never",
          "--glob",
          "!.git",
          "--glob",
          "!node_modules"
        ],
        cwd: startDir,
        timeoutMs: 15_000,
        maxBufferBytes: 4 * 1024 * 1024,
        signal: ctx.signal
      })

      if (rgRes.aborted) {
        return { content: "Glob search aborted.", preview: "aborted", ok: false }
      }

      if (
        !rgRes.error &&
        !rgRes.timedOut &&
        (rgRes.exitCode === 0 || rgRes.exitCode === 1 || rgRes.maxBufferExceeded)
      ) {
        const matched: Array<{ readonly fullPath: string; readonly displayPath: string }> = []
        for (const rawLine of rgRes.stdout.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line) continue
          const relFromStart = line.replaceAll("\\", "/").replace(/^\.\//, "")
          const fullPath = path.resolve(startDir, relFromStart)
          const relFromRoot = startInsideRoot
            ? path.relative(rootReal, fullPath).replaceAll("\\", "/")
            : relFromStart
          if (regex.test(relFromStart) || regex.test(relFromRoot)) {
            matched.push({
              fullPath,
              displayPath: startInsideRoot ? relFromRoot : fullPath
            })
          }
        }
        candidates = matched
      }
    }

    if (candidates === undefined) {
      candidates = walkGlobFallback(startDir, rootReal, startInsideRoot, regex)
    }

    if (confine) {
      const canonicalRoots = resolveCanonicalAllowedRoots(ctx.cwd, ctx.allowedRoots)
      candidates = candidates.filter((item) => {
        try {
          const itemReal = fs.realpathSync(item.fullPath)
          return canonicalRoots.some((root) => isPathInsideCanonicalRoot(itemReal, root))
        } catch {
          return false
        }
      })
    }

    const withMtime = candidates.map((item) => {
      let mtimeMs = 0
      try {
        mtimeMs = fs.statSync(item.fullPath).mtimeMs
      } catch {
        mtimeMs = 0
      }
      return { displayPath: item.displayPath, mtimeMs }
    })

    withMtime.sort((a, b) => {
      if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs
      return a.displayPath.localeCompare(b.displayPath)
    })

    const matches = withMtime.slice(0, limit).map((m) => m.displayPath)
    const content =
      matches.length > 0
        ? `Matches for '${input.pattern}' (${matches.length}${withMtime.length > matches.length ? ` of ${withMtime.length}` : ""}):\n${matches.join("\n")}`
        : `No files matched '${input.pattern}'.`
    const rawOutput = captureRawOutput(content, MAX_TOOL_OUTPUT_CHARS)
    return {
      content: truncateOutput(content),
      ...(rawOutput !== undefined ? { rawOutput } : {}),
      preview: `${matches.length} files`,
      ok: true
    }
  }
})

export const MAX_GREP_LINE_CHARS = 200

const utf8LineEncoder = new TextEncoder()
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/**
 * Compute the longest prefix of `text` (returned as a UTF-16 code-unit index) that fits within
 * `budgetBytes` UTF-8 bytes without splitting a grapheme cluster (surrogate pairs, ZWJ emoji
 * sequences, regional indicator flag pairs, combining marks, or `\r\n`).
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/tool-output.ts` @ `611984b651`,
 * MIT License, Copyright (c) Anomaly).
 */
export function byteBoundary(text: string, budgetBytes: number): number {
  const safeBudget = Math.max(0, Math.floor(budgetBytes))
  const index = utf8LineEncoder.encodeInto(text, new Uint8Array(safeBudget)).read
  if (index === text.length || index === 0) return index
  const before = text.charCodeAt(index - 1)
  const after = text.charCodeAt(index)
  if (before < 0x80 && after < 0x80) {
    return before === 13 && after === 10 ? index - 1 : index
  }
  const lineStart = text.lastIndexOf("\n", index - 1) + 1
  let windowEnd = Math.min(text.length, index + 32)
  if (windowEnd < text.length) {
    const endCode = text.charCodeAt(windowEnd - 1)
    if (endCode >= 0xd800 && endCode <= 0xdbff) {
      windowEnd += 1
    }
  }
  const relCut = index - lineStart
  const containing = graphemeSegmenter.segment(text.slice(lineStart, windowEnd)).containing(relCut)
  return lineStart + (containing ? containing.index : relCut)
}

/**
 * Advance `startIndex` forward to the nearest grapheme cluster boundary so a tail slice
 * never starts on a trailing surrogate, ZWJ continuation, or `\n` half of `\r\n`.
 */
export function graphemeTailStart(text: string, startIndex: number): number {
  const clamped = Math.max(0, Math.min(text.length, Math.floor(startIndex)))
  if (clamped === 0 || clamped === text.length) return clamped
  const before = text.charCodeAt(clamped - 1)
  const at = text.charCodeAt(clamped)
  if (before < 0x80 && at < 0x80) {
    return before === 13 && at === 10 ? clamped + 1 : clamped
  }
  const lineStart = text.lastIndexOf("\n", clamped - 1) + 1
  let windowEnd = Math.min(text.length, clamped + 32)
  if (windowEnd < text.length) {
    const endCode = text.charCodeAt(windowEnd - 1)
    if (endCode >= 0xd800 && endCode <= 0xdbff) {
      windowEnd += 1
    }
  }
  const rel = clamped - lineStart
  const containing = graphemeSegmenter.segment(text.slice(lineStart, windowEnd)).containing(rel)
  if (!containing || containing.index === rel) return clamped
  return Math.min(text.length, lineStart + containing.index + containing.segment.length)
}

function clipHeadCodePointSafe(text: string, limit: number): string {
  if (text.length <= limit) return text
  const code = text.charCodeAt(limit - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit)
}

function clipTailCodePointSafe(text: string, limit: number): string {
  if (text.length <= limit) return text
  const start = text.length - limit
  const code = text.charCodeAt(start)
  return text.slice(code >= 0xdc00 && code <= 0xdfff ? start + 1 : start)
}

/**
 * Center a long line preview around `at` (UTF-16 index of the first regex submatch) rather
 * than slicing from column 0, keeping matches inside minified JS/JSON lines visible.
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/ripgrep.ts` & `packages/util/src/text-boundary.ts`
 * @ `611984b651`, MIT License, Copyright (c) Anomaly).
 */
export function around(
  text: string,
  at: number,
  maxChars: number = MAX_GREP_LINE_CHARS
): string {
  if (text.length <= maxChars) return text
  const clampedAt = Math.max(0, Math.min(text.length, Math.floor(at)))
  const start = Math.max(0, Math.min(Math.floor(clampedAt - maxChars / 2), text.length - maxChars))
  const rest = clipTailCodePointSafe(text, text.length - start)
  return (
    (start > 0 ? "..." : "") +
    clipHeadCodePointSafe(rest, maxChars) +
    (rest.length > maxChars ? "..." : "")
  )
}

/**
 * Convert a UTF-8 byte offset (`matchByteOffset` from `rg --json` `submatches[0].start`)
 * into a UTF-16 character index and return a match-centered preview snippet.
 */
export function previewRipgrepLineText(
  lineText: string,
  matchByteOffset: number = 0,
  maxChars: number = MAX_GREP_LINE_CHARS
): string {
  if (lineText.length <= maxChars) return lineText
  const safeBytes = Math.max(0, Math.floor(matchByteOffset))
  const charAt =
    Buffer.byteLength(lineText, "utf8") === lineText.length
      ? safeBytes
      : utf8LineEncoder.encodeInto(lineText, new Uint8Array(safeBytes)).read
  return around(lineText, charAt, maxChars)
}

interface RipgrepJsonDataField {
  readonly text?: string | undefined
  readonly bytes?: string | undefined
}

interface RipgrepJsonEvent {
  readonly type?: string | undefined
  readonly data?: {
    readonly path?: RipgrepJsonDataField | undefined
    readonly lines?: RipgrepJsonDataField | undefined
    readonly line_number?: number | undefined
    readonly submatches?: ReadonlyArray<{
      readonly start?: number | undefined
      readonly end?: number | undefined
    }> | undefined
  } | undefined
}

function decodeRipgrepFieldText(field: RipgrepJsonDataField | undefined): string {
  if (!field) return ""
  if (typeof field.text === "string") return field.text
  if (typeof field.bytes === "string") {
    return Buffer.from(field.bytes, "base64").toString("utf8")
  }
  return ""
}

function stripTrailingLineBreak(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2)
  if (value.endsWith("\n") || value.endsWith("\r")) return value.slice(0, -1)
  return value
}

function stripTrailingBytesLineBreak(bytes: Buffer): Buffer {
  let end = bytes.length
  if (end > 0 && bytes[end - 1] === 0x0a) end -= 1
  if (end > 0 && bytes[end - 1] === 0x0d) end -= 1
  return bytes.subarray(0, end)
}

function formatRipgrepJsonContentLines(
  stdout: string,
  rootReal: string,
  showLineNumbers: boolean,
  hasContextFlags: boolean
): Array<string> {
  const rootPrefix = `${rootReal}${path.sep}`
  const slashPrefix = `${rootReal}/`
  const normalizeDisplayPath = (rawPath: string): string => {
    if (rawPath.startsWith(rootPrefix)) return rawPath.slice(rootPrefix.length)
    if (rawPath.startsWith(slashPrefix)) return rawPath.slice(slashPrefix.length)
    return rawPath
  }

  const formatted: Array<string> = []
  let prevFile: string | undefined
  let prevLineNum: number | undefined

  for (const rawJsonLine of stdout.split(/\r?\n/)) {
    const trimmed = rawJsonLine.trim()
    if (trimmed.length === 0) continue
    let parsed: RipgrepJsonEvent
    try {
      parsed = JSON.parse(trimmed) as RipgrepJsonEvent
    } catch {
      // Gracefully skip trailing incomplete JSONL line if maxBufferBytes clipped stdout
      continue
    }

    const evType = parsed.type
    if (evType !== "match" && evType !== "context") continue
    const data = parsed.data
    if (!data) continue

    const displayPath = normalizeDisplayPath(decodeRipgrepFieldText(data.path))
    const baseLineNum = typeof data.line_number === "number" ? data.line_number : undefined
    const sep = evType === "match" ? ":" : "-"
    const firstMatchByteStart =
      evType === "match" && typeof data.submatches?.[0]?.start === "number"
        ? data.submatches[0].start
        : 0

    if (
      hasContextFlags &&
      prevFile === displayPath &&
      prevLineNum !== undefined &&
      baseLineNum !== undefined &&
      baseLineNum > prevLineNum + 1
    ) {
      formatted.push("--")
    }

    const linesField = data.lines
    if (linesField && typeof linesField.bytes === "string" && typeof linesField.text !== "string") {
      const rawBytes = stripTrailingBytesLineBreak(Buffer.from(linesField.bytes, "base64"))
      const decoded = rawBytes.toString("utf8")
      const clampedStart = Math.max(0, Math.min(rawBytes.length, firstMatchByteStart))
      const charAt =
        decoded.length <= MAX_GREP_LINE_CHARS
          ? 0
          : rawBytes.subarray(0, clampedStart).toString("utf8").length
      const snippet = around(decoded, charAt, MAX_GREP_LINE_CHARS)
      formatted.push(
        showLineNumbers && baseLineNum !== undefined
          ? `${displayPath}${sep}${baseLineNum}${sep}${snippet}`
          : `${displayPath}${sep}${snippet}`
      )
      prevFile = displayPath
      prevLineNum = baseLineNum
      continue
    }

    const rawText = stripTrailingLineBreak(decodeRipgrepFieldText(linesField))
    if (rawText.includes("\n")) {
      // Multiline match (`-U --multiline-dotall`): format each spanned line and center around match
      const subLines = rawText.split("\n")
      let byteCursor = 0
      subLines.forEach((rawSub, idx) => {
        const subByteLen = Buffer.byteLength(rawSub, "utf8")
        const cleanSub = rawSub.endsWith("\r") ? rawSub.slice(0, -1) : rawSub
        const localByteMatch =
          firstMatchByteStart >= byteCursor && firstMatchByteStart <= byteCursor + subByteLen
            ? firstMatchByteStart - byteCursor
            : 0
        const snippet = previewRipgrepLineText(cleanSub, localByteMatch, MAX_GREP_LINE_CHARS)
        const ln = baseLineNum !== undefined ? baseLineNum + idx : undefined
        formatted.push(
          showLineNumbers && ln !== undefined
            ? `${displayPath}${sep}${ln}${sep}${snippet}`
            : `${displayPath}${sep}${snippet}`
        )
        byteCursor += subByteLen + 1 // +1 for `\n`
        prevFile = displayPath
        prevLineNum = ln
      })
    } else {
      const snippet = previewRipgrepLineText(rawText, firstMatchByteStart, MAX_GREP_LINE_CHARS)
      formatted.push(
        showLineNumbers && baseLineNum !== undefined
          ? `${displayPath}${sep}${baseLineNum}${sep}${snippet}`
          : `${displayPath}${sep}${snippet}`
      )
      prevFile = displayPath
      prevLineNum = baseLineNum
    }
  }

  return formatted
}

const GREP_SOURCE_TREE_RE = /^(?:apps|packages|scripts|runtime|src)\//
const GREP_LOW_PRIORITY_RE =
  /^(?:evals|docs|vendor|dist|\.next)\/|(?:\.lock|\.jsonl|results\/[^/]+\.json)(?:[:]|$)/

/**
 * Source-first grep ranking: stably places live source trees ahead of `evals/`, `docs/`,
 * `vendor/`, lockfiles, and result JSON dumps without dropping any matches.
 */
export function rankGrepMatchesSourceFirst(lines: ReadonlyArray<string>): ReadonlyArray<string> {
  if (lines.length <= 1) return lines
  const tier = (line: string): number => {
    if (GREP_SOURCE_TREE_RE.test(line)) return 0
    if (GREP_LOW_PRIORITY_RE.test(line)) return 2
    return 1
  }
  return [...lines].sort((a, b) => tier(a) - tier(b))
}

export const grepTool: WorkspaceTool = makeWorkspaceTool({
  name: "grep",
  description:
    "Search text across workspace files using ripgrep. Supports output_mode ('content' | 'files_with_matches' | 'count'), -A/-B/-C context lines, multiline (-U --multiline-dotall), --type, glob filters, head_limit (default 250), and offset pagination.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Search string or regular expression" },
      path: { type: "string", description: "Optional file or directory to search" },
      include: { type: "string", description: "Optional file glob filter (e.g. '*.ts')" },
      glob: { type: "string", description: "Optional file glob filter alias (e.g. '*.tsx')" },
      type: {
        type: "string",
        description: "Optional ripgrep file type filter (e.g. 'ts', 'rust', 'py')"
      },
      output_mode: {
        type: "string",
        enum: ["content", "files_with_matches", "count"],
        description: "Output mode: 'content' (default), 'files_with_matches', or 'count'"
      },
      "-A": {
        type: "number",
        description: "Number of lines to show after each match (content mode)"
      },
      "-B": {
        type: "number",
        description: "Number of lines to show before each match (content mode)"
      },
      "-C": {
        type: "number",
        description: "Number of context lines before and after each match (content mode)"
      },
      "-n": { type: "boolean", description: "Show line numbers in content mode (default: true)" },
      "-i": { type: "boolean", description: "Case-insensitive search (overrides case_sensitive)" },
      case_sensitive: {
        type: "boolean",
        description: "Whether search is case-sensitive (default: false)"
      },
      multiline: {
        type: "boolean",
        description: "Enable multiline matching (-U --multiline-dotall) where '.' matches newlines"
      },
      head_limit: {
        type: "number",
        description:
          "Maximum number of result lines/entries to return after offset (default: 250, 0 for max)"
      },
      offset: {
        type: "number",
        description: "Skip the first N result lines/entries before applying head_limit (default: 0)"
      },
      max_results: {
        type: "number",
        description: "Backward-compatible alias for head_limit"
      }
    },
    required: ["pattern"]
  },
  inputSchema: GrepInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  validate: (i) =>
    i.pattern?.trim() || i.query?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for grep: Missing required parameter 'pattern'." },
  summarize: (i) => {
    const q = i.pattern?.trim() || i.query?.trim() || ""
    const filter =
      i.include?.trim() || i.glob?.trim() || (i.type?.trim() ? `type:${i.type.trim()}` : undefined)
    const parts = [`"${q}"`]
    if (filter) parts.push(filter)
    if (i.path && i.path.trim().length > 0 && i.path.trim() !== ".")
      parts.push(`in ${i.path.trim()}`)
    return parts.join(", ")
  },
  run: async (input, ctx) => {
    const query = input.pattern?.trim() || input.query?.trim()
    if (!query) {
      return { content: "Error: 'pattern' is required.", preview: "missing pattern", ok: false }
    }
    const rootReal = fs.realpathSync(ctx.cwd)
    const searchTarget = resolveToolPath(
      ctx.cwd,
      input.path,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const outputMode = input.output_mode ?? "content"
    const rawLimit =
      input.head_limit !== undefined
        ? input.head_limit === 0
          ? MAX_GREP_HEAD_LIMIT
          : input.head_limit
        : input.max_results !== undefined
          ? input.max_results
          : DEFAULT_GREP_HEAD_LIMIT
    const headLimit = Math.max(1, Math.min(MAX_GREP_HEAD_LIMIT, Math.floor(rawLimit)))
    const offset = Math.max(0, Math.floor(input.offset ?? 0))
    const includeGlob = input.include?.trim() || input.glob?.trim()
    const fileType = input.type?.trim()
    const caseInsensitive =
      input["-i"] !== undefined ? input["-i"] === true : input.case_sensitive !== true

    const showLineNumbers = input["-n"] !== false
    const ctxBoth = input["-C"] ?? input.context
    const ctxBefore = input["-B"] ?? input.before_context
    const ctxAfter = input["-A"] ?? input.after_context
    const hasContextFlags =
      (typeof ctxBoth === "number" && Number.isFinite(ctxBoth) && ctxBoth > 0) ||
      (typeof ctxBefore === "number" && Number.isFinite(ctxBefore) && ctxBefore > 0) ||
      (typeof ctxAfter === "number" && Number.isFinite(ctxAfter) && ctxAfter > 0)

    const args: Array<string> = [
      "--color",
      "never",
      "--glob",
      "!.git",
      "--glob",
      "!node_modules"
    ]

    if (outputMode === "files_with_matches") {
      args.push("--files-with-matches")
    } else if (outputMode === "count") {
      args.push("--count")
    } else {
      args.push("--json")
      if (typeof ctxBoth === "number" && Number.isFinite(ctxBoth) && ctxBoth > 0) {
        args.push("-C", String(Math.floor(ctxBoth)))
      }
      if (typeof ctxBefore === "number" && Number.isFinite(ctxBefore) && ctxBefore > 0) {
        args.push("-B", String(Math.floor(ctxBefore)))
      }
      if (typeof ctxAfter === "number" && Number.isFinite(ctxAfter) && ctxAfter > 0) {
        args.push("-A", String(Math.floor(ctxAfter)))
      }
    }

    if (caseInsensitive) {
      args.push("--ignore-case")
    }
    if (input.multiline === true) {
      args.push("-U", "--multiline-dotall")
    }
    if (fileType) {
      args.push("--type", fileType)
    }
    if (includeGlob) {
      args.push("--glob", includeGlob)
    }
    args.push("--", query, searchTarget)

    const res = await spawnWithProcessGroup({
      command: "rg",
      args,
      cwd: rootReal,
      timeoutMs: 20_000,
      maxBufferBytes: outputMode === "content" ? 16 * 1024 * 1024 : 4 * 1024 * 1024,
      signal: ctx.signal
    })
    if (res.aborted) {
      return { content: "Search aborted.", preview: "aborted", ok: false }
    }
    if (res.error) {
      return { content: `grep failed: ${res.error.message}`, preview: "search error", ok: false }
    }
    if (res.timedOut) {
      return {
        content: "grep failed: timed out after 20000ms",
        preview: "search error",
        ok: false
      }
    }
    if (res.exitCode === 1) {
      return { content: `No matches for '${query}'.`, preview: "0 matches", ok: true }
    }
    if (res.exitCode !== 0 && !res.maxBufferExceeded) {
      const detail = res.stderr.trim() || `exit ${res.exitCode ?? res.signal ?? "error"}`
      return { content: `grep failed: ${detail}`, preview: "search error", ok: false }
    }

    const rootPrefix = `${rootReal}${path.sep}`
    const rawLines =
      outputMode === "content"
        ? formatRipgrepJsonContentLines(res.stdout, rootReal, showLineNumbers, hasContextFlags)
        : res.stdout
            .split(/\r?\n/)
            .filter((l) => l.length > 0)
            .map((line) => {
              if (line.startsWith(rootPrefix)) return line.slice(rootPrefix.length)
              if (line.startsWith(`${rootReal}/`)) return line.slice(rootReal.length + 1)
              return line
            })
    const allLines = hasContextFlags ? rawLines : rankGrepMatchesSourceFirst(rawLines)

    const shown = allLines.slice(offset, offset + headLimit)
    const hasMore = offset + shown.length < allLines.length
    const unitLabel = outputMode === "content" ? "matches" : "files"

    if (shown.length === 0) {
      const emptyMsg =
        offset > 0 && allLines.length > 0
          ? `No matches for '${query}' at offset ${offset} (${allLines.length} total).`
          : `No matches for '${query}'.`
      return { content: emptyMsg, preview: `0 ${unitLabel}`, ok: true }
    }

    const rangeSuffix =
      offset > 0 || hasMore
        ? ` (showing ${offset + 1}-${offset + shown.length} of ${allLines.length})`
        : ` (${shown.length})`
    const fullText = `Matches for '${query}'${rangeSuffix}:\n${shown.join("\n")}`
    const rawOutput = captureRawOutput(fullText, MAX_TOOL_OUTPUT_CHARS)
    return {
      content: truncateOutput(fullText),
      ...(rawOutput !== undefined ? { rawOutput } : {}),
      preview: `${shown.length} ${unitLabel}`,
      ok: true
    }
  }
})
