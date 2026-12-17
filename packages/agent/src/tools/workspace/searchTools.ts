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
      args.push(
        input["-n"] === false ? "--no-line-number" : "--line-number",
        "--no-heading",
        "--max-columns",
        "200",
        "--max-columns-preview"
      )
      const ctxBoth = input["-C"] ?? input.context
      const ctxBefore = input["-B"] ?? input.before_context
      const ctxAfter = input["-A"] ?? input.after_context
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
      maxBufferBytes: 4 * 1024 * 1024,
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
    const allLines = res.stdout
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((line) => {
        if (line.startsWith(rootPrefix)) return line.slice(rootPrefix.length)
        if (line.startsWith(`${rootReal}/`)) return line.slice(rootReal.length + 1)
        return line
      })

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
