/**
 * Canonical shared workspace tools (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`)
 * for OpenAgents agents (Desktop & Psionic Code).
 *
 * Uses the exact OpenAgents Desktop / OpenCode tool names and parameter conventions and
 * reuses the canonical harness guards directly:
 * - `checkBroadOrTccScan` (`harness/tccAndOutput.ts`) for macOS TCC & workspace confinement
 * - `checkEditIntegrity` (`harness/editGrounding.ts`) for `<50ms` post-write/edit syntax checks
 * - `isPotentiallyMutatingShellCommand` (`harness/workingSetRecall.ts`) for shell classification
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { checkEditIntegrity } from "../harness/editGrounding.ts"
import { checkBroadOrTccScan } from "../harness/tccAndOutput.ts"
import { isPotentiallyMutatingShellCommand } from "../harness/workingSetRecall.ts"

const execFileAsync = promisify(execFile)

const MAX_READ_LINES = 250
const MAX_READ_BYTES = 12 * 1024
const MAX_LIST_ENTRIES = 120
const MAX_GLOB_RESULTS = 80
const MAX_GREP_RESULTS = 20
const MAX_TOOL_OUTPUT_CHARS = 4_500
const MAX_BASH_OUTPUT_CHARS = 6_000
const DEFAULT_BASH_TIMEOUT_MS = 30_000
const MAX_BASH_TIMEOUT_MS = 120_000

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
  ".cache"
])

export interface WorkspaceToolJsonProperty {
  readonly type: "string" | "number" | "boolean"
  readonly description: string
  readonly enum?: ReadonlyArray<string> | undefined
}

export interface WorkspaceToolParameters {
  readonly type: "object"
  readonly properties: Readonly<Record<string, WorkspaceToolJsonProperty>>
  readonly required: ReadonlyArray<string>
}

export interface ToolWireDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: WorkspaceToolParameters
}

export interface WorkspaceToolContext {
  readonly cwd: string
  readonly sessionId: string
  readonly agentId: string
  readonly model?: string | undefined
  readonly modelLabel?: string | undefined
  readonly provider?: string | undefined
  readonly mode?: string | undefined
  readonly endpointBaseUrl?: string | undefined
  /**
   * When true, strictly confines file/shell tools inside `cwd` and enables the TCC/broad-scan
   * workspace guard. Defaults to `process.env["OA_AGENT_CONFINE_CWD"] === "1"` (false / unconfined).
   */
  readonly confineWorkspace?: boolean | undefined
}

export interface WorkspaceToolOutput {
  readonly content: string
  readonly preview: string
  readonly ok: boolean
  readonly mutated?: boolean | undefined
}

export interface WorkspaceTool {
  readonly name: string
  readonly description: string
  readonly origin: "builtin"
  readonly parameters: WorkspaceToolParameters
  readonly readOnly: boolean
  readonly concurrencySafe: boolean
  readonly destructive: boolean
  readonly isEnabled: () => boolean
  readonly isReadOnly: () => boolean
  readonly isConcurrencySafe: () => boolean
  readonly isDestructive: () => boolean
  readonly summarizeArgs: (rawArgs: string) => string
  readonly executeRaw: (
    rawArgs: string,
    context: WorkspaceToolContext
  ) => Effect.Effect<WorkspaceToolOutput>
}

export interface CreateWorkspaceToolsOptions {
  /** When true, exposes only read-only tools (`read`, `list`, `glob`, `grep`, `env_info`). */
  readonly readOnly?: boolean | undefined
  /**
   * Optional strict workspace confinement + TCC scan guard.
   * Defaults to `process.env["OA_AGENT_CONFINE_CWD"] === "1"` (disabled by default so explicit
   * absolute or `~/` paths outside the workspace work directly).
   */
  readonly confineWorkspace?: boolean | undefined
}

const ErrorWithCodeSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  stdout: Schema.optionalKey(Schema.String),
  stderr: Schema.optionalKey(Schema.String),
  killed: Schema.optionalKey(Schema.Boolean),
  signal: Schema.optionalKey(Schema.NullOr(Schema.String))
})

function truncateOutput(text: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… [truncated ${text.length - maxChars} chars]`
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isWorkspaceConfined(ctx: WorkspaceToolContext): boolean {
  if (typeof ctx.confineWorkspace === "boolean") {
    return ctx.confineWorkspace
  }
  return process.env["OA_AGENT_CONFINE_CWD"] === "1"
}

function expandHomePrefix(rawPath: string): string {
  const home = os.homedir()
  if (rawPath === "~" || rawPath === "~/") return home
  if (rawPath.startsWith("~/")) return path.join(home, rawPath.slice(2))
  if (rawPath === "$HOME" || rawPath === "${HOME}") return home
  if (rawPath.startsWith("$HOME/")) return path.join(home, rawPath.slice(6))
  if (rawPath.startsWith("${HOME}/")) return path.join(home, rawPath.slice(8))
  return rawPath
}

/**
 * Resolve a tool path: strictly confined when `confine === true`, or allowing explicit
 * absolute, `~/`, and relative paths anywhere on disk when unconfined (default).
 */
export function resolveToolPath(
  workspaceRoot: string,
  requestedPath?: string,
  confine = false
): string {
  if (confine) {
    return resolveWorkspacePath(workspaceRoot, requestedPath)
  }
  const rootReal = fs.realpathSync(workspaceRoot)
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal
  const expanded = expandHomePrefix(raw)
  const target = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(rootReal, expanded)
  if (fs.existsSync(target)) {
    try {
      return fs.realpathSync(target)
    } catch {
      return target
    }
  }
  return target
}

function formatToolDisplayPath(workspaceRoot: string, resolvedPath: string): string {
  try {
    const rootReal = fs.realpathSync(workspaceRoot)
    const rel = path.relative(rootReal, resolvedPath)
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel || "."
    }
  } catch {
    // fall through to absolute path
  }
  return resolvedPath
}

/**
 * Resolve a path strictly within `workspaceRoot`, rejecting `..` traversal and
 * symlink escapes outside the workspace root (including for not-yet-created files).
 */
export function resolveWorkspacePath(workspaceRoot: string, requestedPath?: string): string {
  const rootReal = fs.realpathSync(workspaceRoot)
  const raw = requestedPath?.trim()
  const target = !raw || raw === "." ? rootReal : path.resolve(rootReal, raw)
  const rel = path.relative(rootReal, target)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes workspace root: ${requestedPath ?? "."}`)
  }
  if (fs.existsSync(target)) {
    const targetReal = fs.realpathSync(target)
    const realRel = path.relative(rootReal, targetReal)
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new Error(`Symlink target escapes workspace root: ${requestedPath ?? "."}`)
    }
    return targetReal
  }
  // Verify deepest existing ancestor doesn't symlink outside workspaceRoot
  let ancestor = path.dirname(target)
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  if (fs.existsSync(ancestor)) {
    const ancestorReal = fs.realpathSync(ancestor)
    const ancRel = path.relative(rootReal, ancestorReal)
    if (ancRel.startsWith("..") || path.isAbsolute(ancRel)) {
      throw new Error(`Parent symlink escapes workspace root: ${requestedPath ?? "."}`)
    }
  }
  return target
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replaceAll("\\", "/")
  let out = "^"
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    const next = normalized[i + 1]
    if (ch === "*" && next === "*") {
      if (normalized[i + 2] === "/") {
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
    } else if (ch && /[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else if (ch) {
      out += ch
    }
  }
  out += "$"
  return new RegExp(out, "i")
}

type PureInputSchema = Schema.Top & { readonly DecodingServices: never }

function makeWorkspaceTool<S extends PureInputSchema>(config: {
  readonly name: string
  readonly description: string
  readonly parameters: WorkspaceToolParameters
  readonly inputSchema: S
  readonly readOnly: boolean
  readonly concurrencySafe: boolean
  readonly destructive: boolean
  readonly summarize: (input: S["Type"]) => string
  readonly run: (input: S["Type"], ctx: WorkspaceToolContext) => Promise<WorkspaceToolOutput>
}): WorkspaceTool {
  const inputJsonSchema = Schema.fromJsonString(config.inputSchema)

  return {
    name: config.name,
    description: config.description,
    origin: "builtin",
    parameters: config.parameters,
    readOnly: config.readOnly,
    concurrencySafe: config.concurrencySafe,
    destructive: config.destructive,
    isEnabled: () => true,
    isReadOnly: () => config.readOnly,
    isConcurrencySafe: () => config.concurrencySafe,
    isDestructive: () => config.destructive,
    summarizeArgs(rawArgs: string): string {
      const normalized = rawArgs.trim().length > 0 ? rawArgs : "{}"
      const decoded = Schema.decodeOption(inputJsonSchema)(normalized)
      return Option.isSome(decoded) ? config.summarize(decoded.value) : ""
    },
    executeRaw(rawArgs: string, ctx: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> {
      const normalized = rawArgs.trim().length > 0 ? rawArgs : "{}"
      const decoded = Schema.decodeOption(inputJsonSchema)(normalized)
      if (Option.isNone(decoded)) {
        return Effect.succeed({
          content: `Invalid arguments for ${config.name}: ${rawArgs || "{}"}`,
          preview: "invalid arguments",
          ok: false
        })
      }

      if (isWorkspaceConfined(ctx)) {
        const tccRefusal = checkBroadOrTccScan(config.name, decoded.value, ctx.cwd, os.homedir(), {
          confineCwd: true
        })
        if (tccRefusal) {
          return Effect.succeed({
            content: tccRefusal,
            preview: "blocked by workspace guard",
            ok: false
          })
        }
      }

      return Effect.tryPromise({
        try: () => config.run(decoded.value, ctx),
        catch: (error): WorkspaceToolOutput => {
          const message = error instanceof Error ? error.message : String(error)
          return { content: `Error: ${message}`, preview: message, ok: false }
        }
      }).pipe(Effect.catch((failed) => Effect.succeed(failed)))
    }
  }
}

// --- Schemas (aligned with OpenAgents Desktop / OpenCode tool parameter names) ---

const ReadInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number)
})

const ListInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GlobInput = Schema.Struct({
  pattern: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GrepInput = Schema.Struct({
  pattern: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  include: Schema.optionalKey(Schema.String),
  glob: Schema.optionalKey(Schema.String),
  case_sensitive: Schema.optionalKey(Schema.Boolean),
  max_results: Schema.optionalKey(Schema.Number)
})

const EnvInfoInput = Schema.Struct({})

const WriteInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  content: Schema.String
})

const EditInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  oldString: Schema.NonEmptyString,
  newString: Schema.String,
  replaceAll: Schema.optionalKey(Schema.Boolean)
})

const BashInput = Schema.Struct({
  command: Schema.NonEmptyString,
  workdir: Schema.optionalKey(Schema.String),
  timeoutMs: Schema.optionalKey(Schema.Number)
})

// --- Read-Only Tools ---

const readTool = makeWorkspaceTool({
  name: "read",
  description:
    "Read a UTF-8 text file (workspace-relative or explicit absolute/`~/` path) with 1-based line numbers (up to 250 lines per call).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Workspace-relative, `~/`, or absolute path to the file"
      },
      offset: { type: "number", description: "Optional 1-based starting line number (default: 1)" },
      limit: {
        type: "number",
        description: "Optional maximum number of lines to read (default: 250)"
      }
    },
    required: ["filePath"]
  },
  inputSchema: ReadInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => {
    const target = i.filePath?.trim() || i.path?.trim() || ""
    if (i.offset !== undefined) {
      const end = i.limit !== undefined ? i.offset + i.limit - 1 : undefined
      return `${target}:${i.offset}${end !== undefined ? `-${end}` : ""}`
    }
    return target
  },
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(ctx.cwd, rawPath, isWorkspaceConfined(ctx))
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    const probeLen = Math.min(rawBuf.length, 4096)
    for (let i = 0; i < probeLen; i += 1) {
      if (rawBuf[i] === 0) {
        return {
          content: `Error: '${rawPath}' appears to be a binary file (${formatByteSize(stat.size)}).`,
          preview: "binary file",
          ok: false
        }
      }
    }
    const allLines = rawBuf.toString("utf8").split(/\r?\n/)
    const start = Math.max(1, Math.floor(input.offset ?? 1))
    const count = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(input.limit ?? MAX_READ_LINES)))
    const end = Math.min(allLines.length, start + count - 1)
    const slice = allLines.slice(start - 1, end)
    const numbered = slice.map((line, idx) => `${String(start + idx).padStart(4, " ")} | ${line}`)
    const body = truncateOutput(numbered.join("\n"), MAX_READ_BYTES)
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)
    return {
      content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
      preview: `${slice.length} lines`,
      ok: true
    }
  }
})

const listTool = makeWorkspaceTool({
  name: "list",
  description: "List files and directories inside a directory (workspace-relative or explicit absolute/`~/` path).",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory path (relative, `~/`, or absolute; default: '.')" },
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
    const resolved = resolveToolPath(ctx.cwd, input.path, isWorkspaceConfined(ctx))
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

const globTool = makeWorkspaceTool({
  name: "glob",
  description:
    "Find files inside the workspace whose relative path matches a glob pattern (e.g. '**/*.ts', 'apps/*/package.json').",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match against relative file paths" },
      path: { type: "string", description: "Optional subdirectory to search (default: '.')" },
      limit: { type: "number", description: "Maximum number of matches (default: 80)" }
    },
    required: ["pattern"]
  },
  inputSchema: GlobInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.pattern,
  run: async (input, ctx) => {
    const rootReal = fs.realpathSync(ctx.cwd)
    const startDir = resolveToolPath(ctx.cwd, input.path, isWorkspaceConfined(ctx))
    const startInsideRoot =
      startDir === rootReal || startDir.startsWith(`${rootReal}${path.sep}`)
    const limit = Math.max(1, Math.min(MAX_GLOB_RESULTS, Math.floor(input.limit ?? 80)))
    const hasSlash = input.pattern.includes("/")
    const regex = globToRegExp(hasSlash ? input.pattern : `**/${input.pattern}`)
    const matches: Array<string> = []
    let visited = 0
    const MAX_WALK_NODES = 15_000

    const walk = (dir: string): void => {
      if (matches.length >= limit || visited >= MAX_WALK_NODES) return
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (matches.length >= limit || visited >= MAX_WALK_NODES) return
        visited += 1
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue
          walk(path.join(dir, entry.name))
          continue
        }
        const full = path.join(dir, entry.name)
        const rel = path.relative(startInsideRoot ? rootReal : startDir, full).replaceAll("\\", "/")
        if (regex.test(rel)) {
          matches.push(startInsideRoot ? rel : full)
        }
      }
    }

    walk(startDir)
    const content =
      matches.length > 0
        ? `Matches for '${input.pattern}' (${matches.length}):\n${matches.join("\n")}`
        : `No files matched '${input.pattern}'.`
    return {
      content: truncateOutput(content),
      preview: `${matches.length} files`,
      ok: true
    }
  }
})

const grepTool = makeWorkspaceTool({
  name: "grep",
  description:
    "Search text across workspace files using ripgrep (returns file:line:text matches, bounded to 20 matches).",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Search string or regular expression" },
      path: { type: "string", description: "Optional relative file or directory to search" },
      include: { type: "string", description: "Optional file glob filter (e.g. '*.ts')" },
      case_sensitive: {
        type: "boolean",
        description: "Whether search is case-sensitive (default: false)"
      },
      max_results: { type: "number", description: "Maximum number of matching lines (default: 20)" }
    },
    required: ["pattern"]
  },
  inputSchema: GrepInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => {
    const q = i.pattern?.trim() || i.query?.trim() || ""
    const filter = i.include?.trim() || i.glob?.trim()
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
    const searchTarget = resolveToolPath(ctx.cwd, input.path, isWorkspaceConfined(ctx))
    const maxResults = Math.max(1, Math.min(MAX_GREP_RESULTS, Math.floor(input.max_results ?? 20)))
    const includeGlob = input.include?.trim() || input.glob?.trim()

    const args: Array<string> = [
      "--line-number",
      "--no-heading",
      "--color",
      "never",
      "--max-columns",
      "200",
      "--max-columns-preview",
      "--max-count",
      "5",
      "--glob",
      "!.git",
      "--glob",
      "!node_modules"
    ]
    if (!input.case_sensitive) {
      args.push("--ignore-case")
    }
    if (includeGlob) {
      args.push("--glob", includeGlob)
    }
    args.push("--", query, searchTarget)

    try {
      const { stdout } = await execFileAsync("rg", args, {
        cwd: rootReal,
        timeout: 10_000,
        maxBuffer: 512 * 1024
      })
      const lines = stdout
        .split(/\r?\n/)
        .filter((l) => l.length > 0)
        .slice(0, maxResults)
        .map((line) => (line.startsWith(`${rootReal}/`) ? line.slice(rootReal.length + 1) : line))
      return {
        content: truncateOutput(
          lines.length > 0
            ? `Matches for '${query}' (${lines.length}):\n${lines.join("\n")}`
            : `No matches for '${query}'.`
        ),
        preview: `${lines.length} matches`,
        ok: true
      }
    } catch (error) {
      const errCode = Schema.decodeUnknownOption(ErrorWithCodeSchema)(error)
      if (Option.isSome(errCode) && errCode.value.code === 1) {
        return { content: `No matches for '${query}'.`, preview: "0 matches", ok: true }
      }
      const message = error instanceof Error ? error.message : String(error)
      return { content: `grep failed: ${message}`, preview: "search error", ok: false }
    }
  }
})

const envInfoTool = makeWorkspaceTool({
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
    lines.push(
      `cwd:       ${ctx.cwd}`,
      `platform:  ${process.platform} (${os.release()}) · ${process.arch}`,
      `cpus:      ${os.cpus().length}`,
      `runtime:   ${runtime.trim()}`,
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

// --- Write & Shell Tools (sequential execution, TCC-guarded, post-edit syntax grounded) ---

const writeTool = makeWorkspaceTool({
  name: "write",
  description:
    "Create or overwrite a UTF-8 file inside the workspace (creates parent directories automatically and runs syntax integrity checks on .ts/.json/.py/.coax).",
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
  summarize: (i) => i.filePath?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(ctx.cwd, rawPath, isWorkspaceConfined(ctx))
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const tmpPath = `${resolved}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, input.content, "utf8")
    fs.renameSync(tmpPath, resolved)

    const lineCount = input.content.length === 0 ? 0 : input.content.split(/\r?\n/).length
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)
    const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
    const message = integrityWarning
      ? `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(Buffer.byteLength(input.content, "utf8"))}).\n${integrityWarning}`
      : `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(Buffer.byteLength(input.content, "utf8"))}).`
    return {
      content: message,
      preview: integrityWarning ? `${lineCount} lines · syntax warning` : `${lineCount} lines`,
      ok: true,
      mutated: true
    }
  }
})

const editTool = makeWorkspaceTool({
  name: "edit",
  description:
    "Perform an exact string replacement inside an existing file (fail-closed if oldString is missing or matches multiple locations unless replaceAll is true; runs syntax integrity checks).",
  parameters: {
    type: "object",
    properties: {
      filePath: { type: "string", description: "Path to the existing file (relative, `~/`, or absolute)" },
      oldString: { type: "string", description: "Exact existing text to replace" },
      newString: { type: "string", description: "Replacement text" },
      replaceAll: {
        type: "boolean",
        description: "Replace all occurrences instead of requiring a unique match (default: false)"
      }
    },
    required: ["filePath", "oldString", "newString"]
  },
  inputSchema: EditInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  summarize: (i) => i.filePath?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(ctx.cwd, rawPath, isWorkspaceConfined(ctx))
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const original = fs.readFileSync(resolved, "utf8")
    const occurrences = original.split(input.oldString).length - 1
    if (occurrences === 0) {
      return {
        content: `Error: oldString was not found in '${rawPath}'. Read the file first to get exact text.`,
        preview: "target not found",
        ok: false
      }
    }
    if (occurrences > 1 && input.replaceAll !== true) {
      return {
        content: `Error: oldString matched ${occurrences} locations in '${rawPath}'. Provide more surrounding context or set replaceAll: true.`,
        preview: `ambiguous (${occurrences} matches)`,
        ok: false
      }
    }

    const updated =
      input.replaceAll === true
        ? original.replaceAll(input.oldString, () => input.newString)
        : original.replace(input.oldString, () => input.newString)
    const tmpPath = `${resolved}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, updated, "utf8")
    fs.renameSync(tmpPath, resolved)

    const rel = path.relative(fs.realpathSync(ctx.cwd), resolved)
    const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
    const countLabel = occurrences === 1 ? "1 replacement" : `${occurrences} replacements`
    const message = integrityWarning
      ? `Edited ${rel} (${countLabel}).\n${integrityWarning}`
      : `Edited ${rel} (${countLabel}).`
    return {
      content: message,
      preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
      ok: true,
      mutated: true
    }
  }
})

const bashTool = makeWorkspaceTool({
  name: "bash",
  description:
    "Run a shell command inside the workspace (e.g. git status/pull/stash, pnpm test, build scripts). Bounded timeout (default 30s, max 120s) and bounded output.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute" },
      workdir: {
        type: "string",
        description: "Optional relative working directory inside the workspace"
      },
      timeoutMs: {
        type: "number",
        description: "Optional timeout in milliseconds (default: 30000, max: 120000)"
      }
    },
    required: ["command"]
  },
  inputSchema: BashInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  summarize: (i) => {
    const compact = i.command.replace(/\s+/g, " ").trim()
    return compact.length > 64 ? `${compact.slice(0, 61)}…` : compact
  },
  run: async (input, ctx) => {
    const workdir = resolveToolPath(ctx.cwd, input.workdir, isWorkspaceConfined(ctx))
    const timeout = Math.max(
      1000,
      Math.min(MAX_BASH_TIMEOUT_MS, Math.floor(input.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS))
    )
    const shellBin = process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"
    const shellFlag = "-c"
    const mutated =
      isPotentiallyMutatingShellCommand(input.command) ||
      /\bgit\s+(?:pull|stash|checkout|reset|rebase|merge|commit|cherry-pick|fetch)\b/i.test(
        input.command
      )

    try {
      const { stdout, stderr } = await execFileAsync(shellBin, [shellFlag, input.command], {
        cwd: workdir,
        timeout,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, PAGER: "cat", GIT_TERMINAL_PROMPT: "0" }
      })
      const combined = [stdout.trimEnd(), stderr.trimEnd()].filter((s) => s.length > 0).join("\n")
      const lineCount = combined.length > 0 ? combined.split(/\r?\n/).length : 0
      return {
        content: truncateOutput(
          combined.length > 0 ? `exit 0\n${combined}` : "exit 0 (no output)",
          MAX_BASH_OUTPUT_CHARS
        ),
        preview: lineCount > 0 ? `exit 0 · ${lineCount} lines` : "exit 0",
        ok: true,
        mutated
      }
    } catch (error) {
      const decoded = Schema.decodeUnknownOption(ErrorWithCodeSchema)(error)
      const stdout = Option.isSome(decoded) ? (decoded.value.stdout ?? "").trimEnd() : ""
      const stderr = Option.isSome(decoded) ? (decoded.value.stderr ?? "").trimEnd() : ""
      const exitCode = Option.isSome(decoded) ? decoded.value.code : undefined
      const timedOut = Option.isSome(decoded) && decoded.value.killed === true
      const combined = [stdout, stderr].filter((s) => s.length > 0).join("\n")
      const statusLabel = timedOut
        ? `timed out after ${timeout}ms`
        : `exit ${exitCode !== undefined ? String(exitCode) : "error"}`
      return {
        content: truncateOutput(
          combined.length > 0
            ? `${statusLabel}\n${combined}`
            : `${statusLabel}${error instanceof Error ? `: ${error.message}` : ""}`,
          MAX_BASH_OUTPUT_CHARS
        ),
        preview: statusLabel,
        ok: false,
        mutated
      }
    }
  }
})

const READ_ONLY_TOOLS: ReadonlyArray<WorkspaceTool> = [
  envInfoTool,
  globTool,
  grepTool,
  listTool,
  readTool
]

const WRITE_AND_SHELL_TOOLS: ReadonlyArray<WorkspaceTool> = [bashTool, editTool, writeTool]

/**
 * Return the canonical, deterministically sorted OpenAgents workspace tool pool.
 */
export function createWorkspaceTools(
  options: CreateWorkspaceToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  const baseList = options.readOnly
    ? [...READ_ONLY_TOOLS]
    : [...READ_ONLY_TOOLS, ...WRITE_AND_SHELL_TOOLS]
  const sorted = baseList.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (typeof options.confineWorkspace !== "boolean") {
    return sorted
  }
  const defaultConfine = options.confineWorkspace
  return sorted.map((tool) => ({
    ...tool,
    executeRaw(rawArgs: string, ctx: WorkspaceToolContext) {
      return tool.executeRaw(rawArgs, {
        ...ctx,
        confineWorkspace: ctx.confineWorkspace ?? defaultConfine
      })
    }
  }))
}

export function toWireToolDefinitions(
  tools: ReadonlyArray<WorkspaceTool>
): ReadonlyArray<ToolWireDefinition> {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters
  }))
}
