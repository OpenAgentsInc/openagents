/**
 * Layer 3 — Read-only workspace tools for Psionic Code.
 *
 * Every tool uses the Layer 1 `defineTool()` contract with `isReadOnly: true`,
 * `isConcurrencySafe: true`, and `isDestructive: false`, and enforces strict
 * workspace-root confinement (no `..` escapes, no global filesystem walks, hard
 * subprocess timeouts, and bounded outputs).
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  assembleToolPool,
  defineTool,
  type ToolContract,
  type ToolExecutionContext
} from "../contracts/tool.ts"

const execFileAsync = promisify(execFile)

const MAX_READ_LINES = 250
const MAX_READ_BYTES = 12 * 1024
const MAX_LIST_ENTRIES = 120
const MAX_GLOB_RESULTS = 80
const MAX_GREP_RESULTS = 20
const MAX_TOOL_OUTPUT_CHARS = 4_500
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

export interface JsonSchemaProperty {
  readonly type: "string" | "number" | "boolean"
  readonly description: string
  readonly enum?: ReadonlyArray<string> | undefined
}

export interface ToolJsonParameters {
  readonly type: "object"
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>
  readonly required: ReadonlyArray<string>
}

export interface ToolWireDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: ToolJsonParameters
}

export interface ToolRunOutput {
  readonly content: string
  readonly preview: string
  readonly ok: boolean
}

export interface RegisteredReadOnlyTool {
  readonly name: string
  readonly description: string
  readonly origin: "builtin"
  readonly parameters: ToolJsonParameters
  readonly isEnabled: () => boolean
  readonly contract: Pick<
    ToolContract,
    "name" | "origin" | "isEnabled" | "isReadOnly" | "isConcurrencySafe" | "isDestructive"
  >
  readonly summarizeArgs: (rawArgs: string) => string
  readonly executeRaw: (
    rawArgs: string,
    context: ToolExecutionContext
  ) => Effect.Effect<ToolRunOutput>
}

function truncateOutput(text: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… [truncated ${text.length - maxChars} chars]`
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Resolve a user/model-supplied path strictly within `workspaceRoot`.
 * Rejects any path traversal or symlink escaping the workspace root.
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

const ErrorWithCodeSchema = Schema.Struct({
  code: Schema.Union([Schema.Number, Schema.String])
})

type PureInputSchema = Schema.Top & { readonly DecodingServices: never }

function makeRegisteredTool<S extends PureInputSchema>(config: {
  readonly name: string
  readonly description: string
  readonly parameters: ToolJsonParameters
  readonly inputSchema: S
  readonly summarize: (input: S["Type"]) => string
  readonly run: (input: S["Type"], ctx: ToolExecutionContext) => Promise<ToolRunOutput>
}): RegisteredReadOnlyTool {
  const inputJsonSchema = Schema.fromJsonString(config.inputSchema)
  const contract = defineTool({
    name: config.name,
    description: config.description,
    origin: "builtin",
    inputSchema: config.inputSchema,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    userFacingName: (input) =>
      input !== undefined ? `${config.name}(${config.summarize(input)})` : config.name,
    execute: (input, ctx): Effect.Effect<ToolRunOutput> =>
      Effect.tryPromise({
        try: () => config.run(input, ctx),
        catch: (error): ToolRunOutput => {
          const message = error instanceof Error ? error.message : String(error)
          return { content: `Error: ${message}`, preview: message, ok: false }
        }
      }).pipe(Effect.catch((failedOutput) => Effect.succeed(failedOutput)))
  })

  return {
    name: config.name,
    description: config.description,
    origin: "builtin",
    parameters: config.parameters,
    isEnabled: () => contract.isEnabled(),
    contract,
    summarizeArgs(rawArgs: string): string {
      const normalized = rawArgs.trim().length > 0 ? rawArgs : "{}"
      const decoded = Schema.decodeOption(inputJsonSchema)(normalized)
      if (Option.isSome(decoded)) {
        return config.summarize(decoded.value)
      }
      return ""
    },
    executeRaw(rawArgs: string, ctx: ToolExecutionContext): Effect.Effect<ToolRunOutput> {
      const normalized = rawArgs.trim().length > 0 ? rawArgs : "{}"
      const decoded = Schema.decodeOption(inputJsonSchema)(normalized)
      if (Option.isNone(decoded)) {
        return Effect.succeed({
          content: `Invalid arguments for ${config.name}: ${rawArgs || "{}"}`,
          preview: "invalid arguments",
          ok: false
        })
      }
      return contract.execute(decoded.value, ctx)
    }
  }
}

const ReadFileInput = Schema.Struct({
  path: Schema.NonEmptyString,
  start_line: Schema.optionalKey(Schema.Number),
  end_line: Schema.optionalKey(Schema.Number)
})

const ListDirInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GlobFilesInput = Schema.Struct({
  pattern: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GrepSearchInput = Schema.Struct({
  query: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  glob: Schema.optionalKey(Schema.String),
  case_sensitive: Schema.optionalKey(Schema.Boolean),
  max_results: Schema.optionalKey(Schema.Number)
})

const GitStatusInput = Schema.Struct({
  action: Schema.optionalKey(Schema.Literals(["status", "diff_stat", "log", "branch"])),
  limit: Schema.optionalKey(Schema.Number)
})

const EnvInfoInput = Schema.Struct({})

const readFileTool = makeRegisteredTool({
  name: "read_file",
  description:
    "Read a UTF-8 text file inside the current workspace with 1-based line numbers (bounded to 250 lines per call).",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Relative path to the file inside the workspace" },
      start_line: { type: "number", description: "Optional 1-based starting line number" },
      end_line: { type: "number", description: "Optional 1-based inclusive ending line number" }
    },
    required: ["path"]
  },
  inputSchema: ReadFileInput,
  summarize: (i) =>
    i.start_line !== undefined
      ? `${i.path}:${i.start_line}${i.end_line !== undefined ? `-${i.end_line}` : ""}`
      : i.path,
  run: async (input, ctx) => {
    const resolved = resolveWorkspacePath(ctx.cwd, input.path)
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${input.path}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    const probeLen = Math.min(rawBuf.length, 4096)
    for (let i = 0; i < probeLen; i += 1) {
      if (rawBuf[i] === 0) {
        return {
          content: `Error: '${input.path}' appears to be a binary file (${formatByteSize(stat.size)}).`,
          preview: "binary file",
          ok: false
        }
      }
    }
    const allLines = rawBuf.toString("utf8").split(/\r?\n/)
    const start = Math.max(1, Math.floor(input.start_line ?? 1))
    const maxEnd = Math.min(allLines.length, start + MAX_READ_LINES - 1)
    const end =
      input.end_line !== undefined
        ? Math.min(maxEnd, Math.max(start, Math.floor(input.end_line)))
        : maxEnd

    const slice = allLines.slice(start - 1, end)
    const numbered = slice.map((line, idx) => `${String(start + idx).padStart(4, " ")} | ${line}`)
    const body = truncateOutput(numbered.join("\n"), MAX_READ_BYTES)
    const header = `File: ${path.relative(fs.realpathSync(ctx.cwd), resolved)} (lines ${start}-${end} of ${allLines.length})`
    return {
      content: `${header}\n${body}`,
      preview: `${slice.length} lines`,
      ok: true
    }
  }
})

const listDirTool = makeRegisteredTool({
  name: "list_dir",
  description: "List files and directories inside a workspace directory.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Relative directory path (default: '.')" },
      limit: { type: "number", description: "Maximum number of entries to return (default: 100)" }
    },
    required: []
  },
  inputSchema: ListDirInput,
  summarize: (i) => i.path?.trim() || ".",
  run: async (input, ctx) => {
    const resolved = resolveWorkspacePath(ctx.cwd, input.path)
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

const globFilesTool = makeRegisteredTool({
  name: "glob_files",
  description:
    "Find files inside the workspace whose relative path matches a glob pattern (e.g. '**/*.ts', 'apps/*/package.json').",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match against relative file paths" },
      path: { type: "string", description: "Optional subdirectory to search (default: '.')" },
      limit: { type: "number", description: "Maximum number of matches (default: 100)" }
    },
    required: ["pattern"]
  },
  inputSchema: GlobFilesInput,
  summarize: (i) => i.pattern,
  run: async (input, ctx) => {
    const rootReal = fs.realpathSync(ctx.cwd)
    const startDir = resolveWorkspacePath(ctx.cwd, input.path)
    const limit = Math.max(1, Math.min(MAX_GLOB_RESULTS, Math.floor(input.limit ?? 100)))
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
        const rel = path.relative(rootReal, full).replaceAll("\\", "/")
        if (regex.test(rel)) {
          matches.push(rel)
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

const grepSearchTool = makeRegisteredTool({
  name: "grep_search",
  description:
    "Search text across workspace files using ripgrep (fixed-string or regex). Returns file:line:text matches.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Search string or regular expression" },
      path: { type: "string", description: "Optional relative file or directory to search" },
      glob: { type: "string", description: "Optional file glob filter (e.g. '*.ts')" },
      case_sensitive: {
        type: "boolean",
        description: "Whether search is case-sensitive (default: false)"
      },
      max_results: { type: "number", description: "Maximum number of matching lines (default: 50)" }
    },
    required: ["query"]
  },
  inputSchema: GrepSearchInput,
  summarize: (i) => {
    const parts = [`"${i.query}"`]
    if (i.glob && i.glob.trim().length > 0) parts.push(i.glob.trim())
    if (i.path && i.path.trim().length > 0 && i.path.trim() !== ".")
      parts.push(`in ${i.path.trim()}`)
    return parts.join(", ")
  },
  run: async (input, ctx) => {
    const rootReal = fs.realpathSync(ctx.cwd)
    const searchTarget = resolveWorkspacePath(ctx.cwd, input.path)
    const maxResults = Math.max(1, Math.min(MAX_GREP_RESULTS, Math.floor(input.max_results ?? 20)))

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
    if (input.glob && input.glob.trim().length > 0) {
      args.push("--glob", input.glob.trim())
    }
    args.push("--", input.query, searchTarget)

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
            ? `Matches for '${input.query}' (${lines.length}):\n${lines.join("\n")}`
            : `No matches for '${input.query}'.`
        ),
        preview: `${lines.length} matches`,
        ok: true
      }
    } catch (error) {
      const errCode = Schema.decodeUnknownOption(ErrorWithCodeSchema)(error)
      if (Option.isSome(errCode) && errCode.value.code === 1) {
        return {
          content: `No matches for '${input.query}'.`,
          preview: "0 matches",
          ok: true
        }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        content: `grep_search failed: ${message}`,
        preview: "search error",
        ok: false
      }
    }
  }
})

const gitStatusTool = makeRegisteredTool({
  name: "git_status",
  description:
    "Inspect read-only git repository state in the current workspace: status, branch, diff_stat, or recent log.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "Git read-only query to run (default: 'status')",
        enum: ["status", "diff_stat", "log", "branch"]
      },
      limit: { type: "number", description: "Number of commits for 'log' (default: 10)" }
    },
    required: []
  },
  inputSchema: GitStatusInput,
  summarize: (i) => i.action ?? "status",
  run: async (input, ctx) => {
    const action = input.action ?? "status"
    const limit = Math.max(1, Math.min(30, Math.floor(input.limit ?? 10)))
    let gitArgs: ReadonlyArray<string>
    if (action === "diff_stat") {
      gitArgs = ["diff", "--stat"]
    } else if (action === "log") {
      gitArgs = ["log", "-n", String(limit), "--oneline"]
    } else if (action === "branch") {
      gitArgs = ["branch", "--show-current"]
    } else {
      gitArgs = ["status", "--short", "--branch"]
    }

    const { stdout } = await execFileAsync("git", ["-C", ctx.cwd, ...gitArgs], {
      timeout: 5_000,
      maxBuffer: 256 * 1024
    })
    const trimmed = stdout.trim()
    const lineCount = trimmed.length > 0 ? trimmed.split(/\r?\n/).length : 0
    return {
      content: truncateOutput(trimmed.length > 0 ? trimmed : `(git ${action}: clean / empty)`),
      preview: `${action} (${lineCount} lines)`,
      ok: true
    }
  }
})

const envInfoTool = makeRegisteredTool({
  name: "env_info",
  description:
    "Return read-only runtime & environment details: active model/provider/mode, current working directory, OS/architecture, runtime versions, and git HEAD/branch (never exposes secrets).",
  parameters: {
    type: "object",
    properties: {},
    required: []
  },
  inputSchema: EnvInfoInput,
  summarize: () => "",
  run: async (_input, ctx) => {
    let gitBranch = "(not a git repo)"
    let gitHead = ""
    try {
      const branchRes = await execFileAsync(
        "git",
        ["-C", ctx.cwd, "rev-parse", "--abbrev-ref", "HEAD"],
        {
          timeout: 3000
        }
      )
      const headRes = await execFileAsync("git", ["-C", ctx.cwd, "rev-parse", "--short", "HEAD"], {
        timeout: 3000
      })
      gitBranch = branchRes.stdout.trim()
      gitHead = headRes.stdout.trim()
    } catch {
      // ignore if outside a git repo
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

/**
 * Deterministic, prompt-cache-stable default pool of read-only workspace tools.
 */
export function createDefaultReadOnlyTools(): ReadonlyArray<RegisteredReadOnlyTool> {
  return assembleToolPool([
    readFileTool,
    listDirTool,
    globFilesTool,
    grepSearchTool,
    gitStatusTool,
    envInfoTool
  ])
}

export function toWireToolDefinitions(
  tools: ReadonlyArray<RegisteredReadOnlyTool>
): ReadonlyArray<ToolWireDefinition> {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters
  }))
}
