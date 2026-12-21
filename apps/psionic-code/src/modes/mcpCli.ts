/**
 * Layer 3 — MCP CLI subcommand handler (`add`, `add-json`, `remove`, `list`, `get`,
 * `reset-project-choices`) and `--mcp-config` / `--strict-mcp-config` ephemeral config loader.
 *
 * Scopes:
 * - `local`:   `<cwd>/.psionic/mcp.local.json` (gitignored per-workspace override, default for `add`)
 * - `project`: `<cwd>/.mcp.json` (checked-in shared workspace config)
 * - `user`:    `<homeDir>/.openagents/psionic-code/mcp.json` (cross-project user config)
 *
 * All MCP transports (`stdio`, `http`, `sse`) and OAuth stay fully enabled in v0.2.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  isPureEnvReference,
  parseJsoncText,
  type DiscoveredLocalMcpServer,
  type DiscoveredMcpVariable
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"

export type McpConfigScope = "local" | "project" | "user"
export type McpCliTransport = "stdio" | "http" | "sse"

export interface McpStoredServerEntry {
  readonly type?: McpCliTransport | undefined
  readonly transport?: McpCliTransport | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly url?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly disabled?: boolean | undefined
}

export interface McpResolvedServerEntry {
  readonly name: string
  readonly scope: McpConfigScope
  readonly filePath: string
  readonly transport: McpCliTransport
  readonly entry: McpStoredServerEntry
}

export interface ProjectMcpChoiceRecord {
  readonly approved: ReadonlyArray<string>
  readonly rejected: ReadonlyArray<string>
  readonly updatedAtMs: number
}

export interface LoadEphemeralMcpConfigsResult {
  readonly servers: ReadonlyArray<DiscoveredLocalMcpServer>
  readonly strict: boolean
  readonly sources: ReadonlyArray<string>
  readonly errors: ReadonlyArray<string>
}

export interface RunMcpCliOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

export type ParsedMcpCliCommand =
  | {
      readonly action: "add"
      readonly name: string
      readonly scope: McpConfigScope
      readonly transport?: McpCliTransport | undefined
      readonly commandOrUrl: string
      readonly args: ReadonlyArray<string>
      readonly env: Readonly<Record<string, string>>
      readonly headers: Readonly<Record<string, string>>
    }
  | {
      readonly action: "add-json"
      readonly name: string
      readonly scope: McpConfigScope
      readonly rawJson: string
    }
  | {
      readonly action: "remove"
      readonly name: string
      readonly scope?: McpConfigScope | undefined
    }
  | {
      readonly action: "list"
      readonly scope?: McpConfigScope | undefined
      readonly json: boolean
    }
  | {
      readonly action: "get"
      readonly name: string
      readonly scope?: McpConfigScope | undefined
      readonly json: boolean
    }
  | {
      readonly action: "reset-project-choices"
    }
  | {
      readonly action: "help"
    }
  | {
      readonly action: "error"
      readonly message: string
    }

const VALID_SCOPES = new Set<McpConfigScope>(["local", "project", "user"])
const VALID_TRANSPORTS = new Set<McpCliTransport>(["stdio", "http", "sse"])
const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SENSITIVE_KEY_RE = /token|secret|key|auth|pass|cookie/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizeScope(raw: string): McpConfigScope | undefined {
  const clean = raw.trim().toLowerCase()
  return VALID_SCOPES.has(clean as McpConfigScope) ? (clean as McpConfigScope) : undefined
}

function normalizeTransport(raw: string): McpCliTransport | undefined {
  const clean = raw.trim().toLowerCase()
  if (clean === "streamable-http" || clean === "streamable_http") return "http"
  return VALID_TRANSPORTS.has(clean as McpCliTransport) ? (clean as McpCliTransport) : undefined
}

function canonicalProjectKey(cwd: string): string {
  const resolved = path.resolve(cwd)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function resolveExplicitConfigDir(options?: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly configDir?: string | undefined
}): string | undefined {
  const explicit = options?.configDir?.trim()
  if (explicit && explicit.length > 0) return path.resolve(explicit)
  const envMap = options?.env ?? process.env
  const envDir = envMap["PSIONIC_CONFIG_DIR"]?.trim()
  if (envDir && envDir.length > 0) return path.resolve(envDir)
  return undefined
}

export function mcpConfigPathForScope(
  scope: McpConfigScope,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  } = {}
): string {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const homeDir = path.resolve(options.homeDir ?? os.homedir())
  const overrideDir = resolveExplicitConfigDir(options)
  switch (scope) {
    case "local":
      return overrideDir
        ? path.join(overrideDir, "mcp.local.json")
        : path.join(cwd, ".psionic", "mcp.local.json")
    case "project":
      return path.join(cwd, ".mcp.json")
    case "user":
      return overrideDir
        ? path.join(overrideDir, "mcp.json")
        : path.join(homeDir, ".openagents", "psionic-code", "mcp.json")
  }
}

export function mcpProjectChoicesPath(
  homeDir: string = os.homedir(),
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): string {
  const overrideDir = resolveExplicitConfigDir(options)
  const baseDir = overrideDir ?? path.join(path.resolve(homeDir), ".openagents", "psionic-code")
  return path.join(baseDir, "mcp-project-choices.json")
}

function readAllProjectChoices(
  homeDir: string,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): Record<string, ProjectMcpChoiceRecord> {
  const filePath = mcpProjectChoicesPath(homeDir, options)
  if (!fs.existsSync(filePath)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown
    if (!isRecord(parsed)) return {}
    const out: Record<string, ProjectMcpChoiceRecord> = {}
    for (const [projectPath, val] of Object.entries(parsed)) {
      if (!isRecord(val)) continue
      const approved = Array.isArray(val.approved)
        ? val.approved.filter((v): v is string => typeof v === "string")
        : []
      const rejected = Array.isArray(val.rejected)
        ? val.rejected.filter((v): v is string => typeof v === "string")
        : []
      const updatedAtMs = typeof val.updatedAtMs === "number" ? val.updatedAtMs : 0
      out[projectPath] = { approved, rejected, updatedAtMs }
    }
    return out
  } catch {
    return {}
  }
}

function writeAtomicJsonFile(filePath: string, data: unknown, mode: number = 0o600): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode
  })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, mode)
  } catch {
    // Best-effort on non-POSIX filesystems
  }
}

export function readProjectMcpChoices(
  cwd: string,
  homeDir: string = os.homedir(),
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): ProjectMcpChoiceRecord | undefined {
  const all = readAllProjectChoices(homeDir, options)
  return all[canonicalProjectKey(cwd)]
}

export function writeProjectMcpChoices(
  cwd: string,
  choices: {
    readonly approved?: ReadonlyArray<string> | undefined
    readonly rejected?: ReadonlyArray<string> | undefined
  },
  homeDir: string = os.homedir(),
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): ProjectMcpChoiceRecord {
  const all = readAllProjectChoices(homeDir, options)
  const key = canonicalProjectKey(cwd)
  const record: ProjectMcpChoiceRecord = {
    approved: [...new Set(choices.approved ?? [])].sort(),
    rejected: [...new Set(choices.rejected ?? [])].sort(),
    updatedAtMs: Date.now()
  }
  all[key] = record
  writeAtomicJsonFile(mcpProjectChoicesPath(homeDir, options), all, 0o600)
  return record
}

export function resetProjectMcpChoices(
  cwd: string,
  homeDir: string = os.homedir(),
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): boolean {
  const all = readAllProjectChoices(homeDir, options)
  const key = canonicalProjectKey(cwd)
  if (!(key in all)) return false
  delete all[key]
  writeAtomicJsonFile(mcpProjectChoicesPath(homeDir, options), all, 0o600)
  return true
}

function readScopeConfigFile(filePath: string): {
  readonly rawRoot: Record<string, unknown>
  readonly servers: Record<string, McpStoredServerEntry>
} {
  if (!fs.existsSync(filePath)) {
    return { rawRoot: {}, servers: {} }
  }
  const raw = fs.readFileSync(filePath, "utf8")
  if (raw.trim().length === 0) {
    return { rawRoot: {}, servers: {} }
  }
  const parsed = parseJsoncText(raw)
  if (!isRecord(parsed)) {
    throw new Error(`Invalid MCP config file '${filePath}': root must be a JSON object.`)
  }
  const rawServers = isRecord(parsed.mcpServers) ? parsed.mcpServers : {}
  const servers: Record<string, McpStoredServerEntry> = {}
  for (const [name, val] of Object.entries(rawServers)) {
    const normalized = parseServerEntryObject(val)
    if (normalized) {
      servers[name] = normalized
    }
  }
  return { rawRoot: { ...parsed }, servers }
}

function writeScopeConfigFile(
  filePath: string,
  rawRoot: Record<string, unknown>,
  servers: Record<string, McpStoredServerEntry>,
  scope: McpConfigScope
): void {
  const nextRoot: Record<string, unknown> = {
    ...rawRoot,
    mcpServers: servers
  }
  // Project `.mcp.json` uses standard readable permissions; local/user configs use 0o600
  writeAtomicJsonFile(filePath, nextRoot, scope === "project" ? 0o644 : 0o600)
}

function parseStringRecord(val: unknown): Record<string, string> | undefined {
  if (!isRecord(val)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(val)) {
    if (typeof v === "string") {
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function parseServerEntryObject(raw: unknown): McpStoredServerEntry | undefined {
  if (!isRecord(raw)) return undefined
  const rawTransport =
    typeof raw.type === "string"
      ? normalizeTransport(raw.type)
      : typeof raw.transport === "string"
        ? normalizeTransport(raw.transport)
        : undefined
  const command = typeof raw.command === "string" && raw.command.trim().length > 0 ? raw.command.trim() : undefined
  const args = Array.isArray(raw.args)
    ? raw.args.filter((a): a is string => typeof a === "string")
    : undefined
  const url = typeof raw.url === "string" && raw.url.trim().length > 0 ? raw.url.trim() : undefined
  const env = parseStringRecord(raw.env)
  const headers = parseStringRecord(raw.headers)
  const disabled = typeof raw.disabled === "boolean" ? raw.disabled : undefined

  const inferredTransport: McpCliTransport | undefined =
    rawTransport ?? (url ? "http" : command ? "stdio" : undefined)
  if (!inferredTransport) return undefined

  if (inferredTransport === "stdio" && !command) return undefined
  if ((inferredTransport === "http" || inferredTransport === "sse") && !url) return undefined

  return {
    type: inferredTransport,
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined && args.length > 0 ? { args } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(disabled !== undefined ? { disabled } : {})
  }
}

function inferTransportFromEntry(entry: McpStoredServerEntry): McpCliTransport {
  if (entry.type) return entry.type
  if (entry.transport) return entry.transport
  if (entry.url) return "http"
  return "stdio"
}

function validateUrlForHttpOrSse(rawUrl: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return `Invalid URL '${rawUrl}'. Expected an http:// or https:// URL.`
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `Unsupported URL protocol '${parsed.protocol}' in '${rawUrl}'. Use http:// or https://.`
  }
  return undefined
}

function parseEnvFlag(raw: string): { readonly ok: true; readonly key: string; readonly value: string } | { readonly ok: false; readonly error: string } {
  const eq = raw.indexOf("=")
  if (eq <= 0) {
    return { ok: false, error: `Invalid --env '${raw}'. Expected KEY=VALUE.` }
  }
  const key = raw.slice(0, eq).trim()
  const value = raw.slice(eq + 1)
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return { ok: false, error: `Invalid environment variable name '${key}'.` }
  }
  return { ok: true, key, value }
}

function parseHeaderFlag(raw: string): { readonly ok: true; readonly key: string; readonly value: string } | { readonly ok: false; readonly error: string } {
  const colon = raw.indexOf(":")
  if (colon <= 0) {
    return { ok: false, error: `Invalid --header '${raw}'. Expected 'Header-Name: Value'.` }
  }
  const key = raw.slice(0, colon).trim()
  const value = raw.slice(colon + 1).trim()
  if (key.length === 0) {
    return { ok: false, error: `Invalid --header '${raw}': header name cannot be empty.` }
  }
  return { ok: true, key, value }
}

function redactDisplayValue(key: string, value: string): string {
  if (isPureEnvReference(value)) return value
  if (SENSITIVE_KEY_RE.test(key)) {
    if (value.length <= 4) return "****"
    return `${value.slice(0, 2)}****${value.slice(-2)}`
  }
  return value
}

export function formatMcpCliHelp(): string {
  return [
    "Usage: psionic-code mcp <subcommand> [options]",
    "",
    "Subcommands:",
    "  add <name> <commandOrUrl> [args...]   Add an MCP server (stdio, http, or sse)",
    "    -s, --scope <local|project|user>    Config scope (default: local)",
    "    -t, --transport <stdio|http|sse>    Transport kind (inferred from URL when omitted)",
    "    -e, --env KEY=VALUE                 Environment variable for stdio server (repeatable)",
    "    -H, --header 'Name: Value'          HTTP header for http/sse server (repeatable)",
    "  add-json <name> <json>                Add an MCP server from a JSON object",
    "    -s, --scope <local|project|user>    Config scope (default: local)",
    "  remove <name> [-s|--scope SCOPE]      Remove a configured MCP server",
    "  list [-s|--scope SCOPE] [--json]      List configured MCP servers across scopes",
    "  get <name> [-s|--scope SCOPE] [--json] Show configuration details for one MCP server",
    "  reset-project-choices                 Reset approved/rejected .mcp.json choices for cwd",
    "  serve [options]                       Run Psionic Code itself as an MCP stdio server",
    "",
    "Environment:",
    "  PSIONIC_CONFIG_DIR                    Override config directory for local (mcp.local.json) and user (mcp.json) MCP configs"
  ].join("\n")
}

export function parseMcpCliArgs(argv: ReadonlyArray<string>): ParsedMcpCliCommand {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    return { action: "help" }
  }

  const sub = argv[0]!
  const rest = argv.slice(1)

  if (rest.includes("-h") || rest.includes("--help")) {
    return { action: "help" }
  }

  if (sub === "reset-project-choices") {
    if (rest.length > 0) {
      return { action: "error", message: `Unexpected argument '${rest[0]}' for 'mcp reset-project-choices'.` }
    }
    return { action: "reset-project-choices" }
  }

  if (sub === "list") {
    let scope: McpConfigScope | undefined
    let json = false
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "--json") {
        json = true
      } else if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else {
        return { action: "error", message: `Unknown option '${arg}' for 'mcp list'.` }
      }
    }
    return { action: "list", ...(scope !== undefined ? { scope } : {}), json }
  }

  if (sub === "get" || sub === "remove") {
    let scope: McpConfigScope | undefined
    let json = false
    const positionals: Array<string> = []
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "--json" && sub === "get") {
        json = true
      } else if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("-")) {
        return { action: "error", message: `Unknown option '${arg}' for 'mcp ${sub}'.` }
      } else {
        positionals.push(arg)
      }
    }
    const name = positionals[0]?.trim()
    if (!name) {
      return { action: "error", message: `Usage: psionic-code mcp ${sub} <name> [--scope local|project|user]` }
    }
    if (positionals.length > 1) {
      return { action: "error", message: `Unexpected extra argument '${positionals[1]}' for 'mcp ${sub}'.` }
    }
    if (sub === "get") {
      return { action: "get", name, ...(scope !== undefined ? { scope } : {}), json }
    }
    return { action: "remove", name, ...(scope !== undefined ? { scope } : {}) }
  }

  if (sub === "add-json") {
    let scope: McpConfigScope = "local"
    const positionals: Array<string> = []
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("-") && positionals.length < 2) {
        return { action: "error", message: `Unknown option '${arg}' for 'mcp add-json'.` }
      } else {
        positionals.push(arg)
      }
    }
    const name = positionals[0]?.trim()
    const rawJson = positionals[1]
    if (!name || rawJson === undefined) {
      return {
        action: "error",
        message: "Usage: psionic-code mcp add-json <name> '<json>' [--scope local|project|user]"
      }
    }
    if (!SERVER_NAME_RE.test(name)) {
      return { action: "error", message: `Invalid MCP server name '${name}'.` }
    }
    return { action: "add-json", name, scope, rawJson }
  }

  if (sub === "add") {
    let scope: McpConfigScope = "local"
    let transport: McpCliTransport | undefined
    const env: Record<string, string> = {}
    const headers: Record<string, string> = {}
    const positionals: Array<string> = []
    let afterDoubleDash = false

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (afterDoubleDash) {
        positionals.push(arg)
        continue
      }
      if (arg === "--") {
        afterDoubleDash = true
        continue
      }
      // Once we have <name> and <command>, treat subsequent tokens as stdio args unless it's a known flag before args
      if (positionals.length >= 2) {
        if (arg === "-s" || arg === "--scope") {
          const next = rest[++i]
          if (!next) return { action: "error", message: `Missing value for ${arg}.` }
          const parsedScope = normalizeScope(next)
          if (!parsedScope) {
            return { action: "error", message: `Invalid scope '${next}'. Expected local, project, or user.` }
          }
          scope = parsedScope
          continue
        }
        if (arg.startsWith("--scope=")) {
          const raw = arg.slice("--scope=".length)
          const parsedScope = normalizeScope(raw)
          if (!parsedScope) {
            return { action: "error", message: `Invalid scope '${raw}'. Expected local, project, or user.` }
          }
          scope = parsedScope
          continue
        }
        if (arg === "-t" || arg === "--transport") {
          const next = rest[++i]
          if (!next) return { action: "error", message: `Missing value for ${arg}.` }
          const parsedTransport = normalizeTransport(next)
          if (!parsedTransport) {
            return { action: "error", message: `Invalid transport '${next}'. Expected stdio, http, or sse.` }
          }
          transport = parsedTransport
          continue
        }
        if (arg.startsWith("--transport=")) {
          const raw = arg.slice("--transport=".length)
          const parsedTransport = normalizeTransport(raw)
          if (!parsedTransport) {
            return { action: "error", message: `Invalid transport '${raw}'. Expected stdio, http, or sse.` }
          }
          transport = parsedTransport
          continue
        }
        if (arg === "-e" || arg === "--env") {
          const next = rest[++i]
          if (!next) return { action: "error", message: `Missing value for ${arg}.` }
          const parsedEnv = parseEnvFlag(next)
          if (!parsedEnv.ok) return { action: "error", message: parsedEnv.error }
          env[parsedEnv.key] = parsedEnv.value
          continue
        }
        if (arg.startsWith("--env=")) {
          const parsedEnv = parseEnvFlag(arg.slice("--env=".length))
          if (!parsedEnv.ok) return { action: "error", message: parsedEnv.error }
          env[parsedEnv.key] = parsedEnv.value
          continue
        }
        if (arg === "-H" || arg === "--header") {
          const next = rest[++i]
          if (!next) return { action: "error", message: `Missing value for ${arg}.` }
          const parsedHeader = parseHeaderFlag(next)
          if (!parsedHeader.ok) return { action: "error", message: parsedHeader.error }
          headers[parsedHeader.key] = parsedHeader.value
          continue
        }
        if (arg.startsWith("--header=")) {
          const parsedHeader = parseHeaderFlag(arg.slice("--header=".length))
          if (!parsedHeader.ok) return { action: "error", message: parsedHeader.error }
          headers[parsedHeader.key] = parsedHeader.value
          continue
        }
        positionals.push(arg)
        continue
      }

      if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected local, project, or user.` }
        }
        scope = parsedScope
      } else if (arg === "-t" || arg === "--transport") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedTransport = normalizeTransport(next)
        if (!parsedTransport) {
          return { action: "error", message: `Invalid transport '${next}'. Expected stdio, http, or sse.` }
        }
        transport = parsedTransport
      } else if (arg.startsWith("--transport=")) {
        const raw = arg.slice("--transport=".length)
        const parsedTransport = normalizeTransport(raw)
        if (!parsedTransport) {
          return { action: "error", message: `Invalid transport '${raw}'. Expected stdio, http, or sse.` }
        }
        transport = parsedTransport
      } else if (arg === "-e" || arg === "--env") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedEnv = parseEnvFlag(next)
        if (!parsedEnv.ok) return { action: "error", message: parsedEnv.error }
        env[parsedEnv.key] = parsedEnv.value
      } else if (arg.startsWith("--env=")) {
        const parsedEnv = parseEnvFlag(arg.slice("--env=".length))
        if (!parsedEnv.ok) return { action: "error", message: parsedEnv.error }
        env[parsedEnv.key] = parsedEnv.value
      } else if (arg === "-H" || arg === "--header") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedHeader = parseHeaderFlag(next)
        if (!parsedHeader.ok) return { action: "error", message: parsedHeader.error }
        headers[parsedHeader.key] = parsedHeader.value
      } else if (arg.startsWith("--header=")) {
        const parsedHeader = parseHeaderFlag(arg.slice("--header=".length))
        if (!parsedHeader.ok) return { action: "error", message: parsedHeader.error }
        headers[parsedHeader.key] = parsedHeader.value
      } else if (arg.startsWith("-")) {
        return { action: "error", message: `Unknown option '${arg}' for 'mcp add'.` }
      } else {
        positionals.push(arg)
      }
    }

    const name = positionals[0]?.trim()
    const commandOrUrl = positionals[1]?.trim()
    if (!name || !commandOrUrl) {
      return {
        action: "error",
        message:
          "Usage: psionic-code mcp add <name> <commandOrUrl> [args...] [--scope local|project|user] [--transport stdio|http|sse]"
      }
    }
    if (!SERVER_NAME_RE.test(name)) {
      return { action: "error", message: `Invalid MCP server name '${name}'.` }
    }
    return {
      action: "add",
      name,
      scope,
      ...(transport !== undefined ? { transport } : {}),
      commandOrUrl,
      args: positionals.slice(2),
      env,
      headers
    }
  }

  return {
    action: "error",
    message: `Unknown mcp subcommand '${sub}'. Run 'psionic-code mcp --help' for usage.`
  }
}

export function listConfiguredMcpServers(options: {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly configDir?: string | undefined
  readonly scope?: McpConfigScope | undefined
} = {}): ReadonlyArray<McpResolvedServerEntry> {
  const scopes: ReadonlyArray<McpConfigScope> = options.scope
    ? [options.scope]
    : ["local", "project", "user"]
  const out: Array<McpResolvedServerEntry> = []
  for (const scope of scopes) {
    const filePath = mcpConfigPathForScope(scope, options)
    if (!fs.existsSync(filePath)) continue
    try {
      const { servers } = readScopeConfigFile(filePath)
      for (const [name, entry] of Object.entries(servers)) {
        out.push({
          name,
          scope,
          filePath,
          transport: inferTransportFromEntry(entry),
          entry
        })
      }
    } catch {
      // Skip malformed files when listing
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name) || a.scope.localeCompare(b.scope))
  return out
}

export async function runMcpCli(
  argv: ReadonlyArray<string>,
  options: RunMcpCliOptions = {}
): Promise<number> {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const homeDir = path.resolve(options.homeDir ?? os.homedir())
  const env = options.env ?? process.env
  const writeStdout = options.writeStdout ?? ((s: string) => process.stdout.write(s))
  const writeStderr = options.writeStderr ?? ((s: string) => process.stderr.write(s))

  const parsed = parseMcpCliArgs(argv)
  if (parsed.action === "help") {
    writeStdout(`${formatMcpCliHelp()}\n`)
    return 0
  }
  if (parsed.action === "error") {
    writeStderr(`Error: ${parsed.message}\n`)
    return 2
  }

  try {
    if (parsed.action === "add") {
      const inferredTransport: McpCliTransport =
        parsed.transport ??
        (/^https?:\/\//i.test(parsed.commandOrUrl) ? "http" : "stdio")

      let entry: McpStoredServerEntry
      if (inferredTransport === "http" || inferredTransport === "sse") {
        const urlErr = validateUrlForHttpOrSse(parsed.commandOrUrl)
        if (urlErr) {
          writeStderr(`Error: ${urlErr}\n`)
          return 2
        }
        if (parsed.args.length > 0) {
          writeStderr(
            `Error: Extra positional arguments (${parsed.args.join(" ")}) are not allowed for '${inferredTransport}' transport.\n`
          )
          return 2
        }
        entry = {
          type: inferredTransport,
          url: parsed.commandOrUrl,
          ...(Object.keys(parsed.headers).length > 0 ? { headers: parsed.headers } : {})
        }
      } else {
        entry = {
          type: "stdio",
          command: parsed.commandOrUrl,
          ...(parsed.args.length > 0 ? { args: parsed.args } : {}),
          ...(Object.keys(parsed.env).length > 0 ? { env: parsed.env } : {})
        }
      }

      const filePath = mcpConfigPathForScope(parsed.scope, { cwd, homeDir, env })
      const { rawRoot, servers } = readScopeConfigFile(filePath)
      servers[parsed.name] = entry
      writeScopeConfigFile(filePath, rawRoot, servers, parsed.scope)
      writeStdout(
        `Added ${inferredTransport} MCP server '${parsed.name}' to ${parsed.scope} config (${filePath}).\n`
      )
      return 0
    }

    if (parsed.action === "add-json") {
      let decoded: unknown
      try {
        decoded = parseJsoncText(parsed.rawJson)
      } catch (err) {
        writeStderr(
          `Error: Invalid JSON for 'mcp add-json': ${err instanceof Error ? err.message : String(err)}\n`
        )
        return 2
      }
      const entry = parseServerEntryObject(decoded)
      if (!entry) {
        writeStderr(
          "Error: Invalid MCP server JSON. Expected `{ command, args?, env? }` for stdio or `{ type?: 'http'|'sse', url, headers? }` for HTTP/SSE.\n"
        )
        return 2
      }
      const transport = inferTransportFromEntry(entry)
      if ((transport === "http" || transport === "sse") && entry.url) {
        const urlErr = validateUrlForHttpOrSse(entry.url)
        if (urlErr) {
          writeStderr(`Error: ${urlErr}\n`)
          return 2
        }
      }
      const filePath = mcpConfigPathForScope(parsed.scope, { cwd, homeDir, env })
      const { rawRoot, servers } = readScopeConfigFile(filePath)
      servers[parsed.name] = entry
      writeScopeConfigFile(filePath, rawRoot, servers, parsed.scope)
      writeStdout(
        `Added ${transport} MCP server '${parsed.name}' to ${parsed.scope} config (${filePath}).\n`
      )
      return 0
    }

    if (parsed.action === "remove") {
      const scopes: ReadonlyArray<McpConfigScope> = parsed.scope
        ? [parsed.scope]
        : ["local", "project", "user"]
      for (const scope of scopes) {
        const filePath = mcpConfigPathForScope(scope, { cwd, homeDir, env })
        if (!fs.existsSync(filePath)) continue
        const { rawRoot, servers } = readScopeConfigFile(filePath)
        const existingKey = Object.keys(servers).find(
          (k) => k.toLowerCase() === parsed.name.toLowerCase()
        )
        if (existingKey !== undefined) {
          delete servers[existingKey]
          writeScopeConfigFile(filePath, rawRoot, servers, scope)
          writeStdout(`Removed MCP server '${existingKey}' from ${scope} config (${filePath}).\n`)
          return 0
        }
      }
      const scopeHint = parsed.scope ? ` in ${parsed.scope} scope` : ""
      writeStderr(`Error: MCP server '${parsed.name}' not found${scopeHint}.\n`)
      return 1
    }

    if (parsed.action === "list") {
      const entries = listConfiguredMcpServers({ cwd, homeDir, env, scope: parsed.scope })
      if (parsed.json) {
        writeStdout(`${JSON.stringify(entries, null, 2)}\n`)
        return 0
      }
      if (entries.length === 0) {
        writeStdout("No MCP servers configured.\n")
        return 0
      }
      const lines: Array<string> = []
      for (const item of entries) {
        const target =
          item.transport === "stdio"
            ? [item.entry.command ?? "", ...(item.entry.args ?? [])].join(" ").trim()
            : (item.entry.url ?? "")
        const status = item.entry.disabled ? " (disabled)" : ""
        lines.push(`${item.name}: ${target} [${item.transport} · ${item.scope}]${status}`)
      }
      writeStdout(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.action === "get") {
      const entries = listConfiguredMcpServers({ cwd, homeDir, env, scope: parsed.scope })
      const match = entries.find((e) => e.name.toLowerCase() === parsed.name.toLowerCase())
      if (!match) {
        const scopeHint = parsed.scope ? ` in ${parsed.scope} scope` : ""
        writeStderr(`Error: MCP server '${parsed.name}' not found${scopeHint}.\n`)
        return 1
      }
      if (parsed.json) {
        writeStdout(`${JSON.stringify(match, null, 2)}\n`)
        return 0
      }
      const lines: Array<string> = [
        `${match.name}:`,
        `  Scope:     ${match.scope} (${match.filePath})`,
        `  Transport: ${match.transport}`,
        ...(match.entry.disabled ? ["  Status:    disabled"] : [])
      ]
      if (match.transport === "stdio") {
        lines.push(`  Command:   ${match.entry.command ?? ""}`)
        if (match.entry.args && match.entry.args.length > 0) {
          lines.push(`  Args:      ${match.entry.args.join(" ")}`)
        }
        if (match.entry.env && Object.keys(match.entry.env).length > 0) {
          lines.push("  Env:")
          for (const [k, v] of Object.entries(match.entry.env)) {
            lines.push(`    ${k}=${redactDisplayValue(k, v)}`)
          }
        }
      } else {
        lines.push(`  URL:       ${match.entry.url ?? ""}`)
        if (match.entry.headers && Object.keys(match.entry.headers).length > 0) {
          lines.push("  Headers:")
          for (const [k, v] of Object.entries(match.entry.headers)) {
            lines.push(`    ${k}: ${redactDisplayValue(k, v)}`)
          }
        }
      }
      writeStdout(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.action === "reset-project-choices") {
      const removed = resetProjectMcpChoices(cwd, homeDir, { env })
      if (removed) {
        writeStdout(`Reset project MCP approval choices for ${canonicalProjectKey(cwd)}.\n`)
      } else {
        writeStdout(`No saved project MCP approval choices for ${canonicalProjectKey(cwd)}.\n`)
      }
      return 0
    }

    return 0
  } catch (err) {
    writeStderr(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }
}

// ---------------------------------------------------------------------------
// `--mcp-config <path|json>` & `--strict-mcp-config` Loader for Wave 2A (`cli.ts`)
// ---------------------------------------------------------------------------

function toDiscoveredVariables(
  record: Readonly<Record<string, string>> | undefined
): ReadonlyArray<DiscoveredMcpVariable> | undefined {
  if (!record) return undefined
  const entries = Object.entries(record)
  if (entries.length === 0) return undefined
  return entries.map(([name, value]) => ({
    name,
    value,
    sensitive: SENSITIVE_KEY_RE.test(name) && !isPureEnvReference(value)
  }))
}

function storedEntryToDiscoveredServer(
  name: string,
  entry: McpStoredServerEntry,
  sourcePath: string,
  displayPath: string
): DiscoveredLocalMcpServer {
  const transport = inferTransportFromEntry(entry)
  const envVars = toDiscoveredVariables(entry.env)
  const headerVars = toDiscoveredVariables(entry.headers)
  return {
    key: `ephemeral:${name.toLowerCase()}`,
    name,
    transport: transport === "sse" ? "http" : transport,
    ...(transport === "sse" ? { unsupported: "sse" as const } : {}),
    ...(entry.command !== undefined ? { command: entry.command } : {}),
    ...(entry.args !== undefined ? { args: entry.args } : {}),
    ...(envVars !== undefined ? { env: envVars } : {}),
    ...(entry.url !== undefined ? { url: entry.url } : {}),
    ...(headerVars !== undefined ? { headers: headerVars } : {}),
    valuesToEnter: [],
    dropped: [],
    disabled: entry.disabled === true,
    sources: [
      {
        agent: "workspace",
        filePath: sourcePath,
        displayPath
      }
    ]
  }
}

/**
 * Loads one or more `--mcp-config <path|json>` arguments into `DiscoveredLocalMcpServer[]`
 * for injection into `McpManager({ ephemeralServers, strictMcpConfig })`.
 *
 * Accepts:
 * - Inline JSON objects (`{"mcpServers": {...}}` or direct `{"name": {...}}`)
 * - Relative or absolute JSON/JSONC file paths
 */
export function loadEphemeralMcpConfigs(
  configs: ReadonlyArray<string>,
  options: {
    readonly cwd?: string | undefined
    readonly strict?: boolean | undefined
  } = {}
): LoadEphemeralMcpConfigsResult {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const strict = options.strict === true
  const merged = new Map<string, DiscoveredLocalMcpServer>()
  const sources: Array<string> = []
  const errors: Array<string> = []

  for (const rawConfig of configs) {
    const trimmed = rawConfig.trim()
    if (trimmed.length === 0) continue

    let parsed: unknown
    let sourcePath: string
    let displayPath: string

    if (trimmed.startsWith("{")) {
      sourcePath = "<inline:--mcp-config>"
      displayPath = "--mcp-config (inline)"
      try {
        parsed = parseJsoncText(trimmed)
      } catch (err) {
        errors.push(
          `Invalid inline --mcp-config JSON: ${err instanceof Error ? err.message : String(err)}`
        )
        continue
      }
    } else {
      const resolvedPath = path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed)
      sourcePath = resolvedPath
      displayPath = trimmed
      if (!fs.existsSync(resolvedPath)) {
        errors.push(`--mcp-config file not found: '${resolvedPath}'.`)
        continue
      }
      try {
        parsed = parseJsoncText(fs.readFileSync(resolvedPath, "utf8"))
      } catch (err) {
        errors.push(
          `Failed to parse --mcp-config file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`
        )
        continue
      }
    }

    if (!isRecord(parsed)) {
      errors.push(`Invalid --mcp-config '${displayPath}': expected a JSON object.`)
      continue
    }

    const rawMap = isRecord(parsed.mcpServers) ? parsed.mcpServers : parsed
    sources.push(displayPath)

    for (const [serverName, rawSpec] of Object.entries(rawMap)) {
      if (!SERVER_NAME_RE.test(serverName)) {
        errors.push(`Invalid MCP server name '${serverName}' in '${displayPath}'.`)
        continue
      }
      const entry = parseServerEntryObject(rawSpec)
      if (!entry) {
        errors.push(`Invalid MCP server config for '${serverName}' in '${displayPath}'.`)
        continue
      }
      const transport = inferTransportFromEntry(entry)
      if ((transport === "http" || transport === "sse") && entry.url) {
        const urlErr = validateUrlForHttpOrSse(entry.url)
        if (urlErr) {
          errors.push(`Server '${serverName}' in '${displayPath}': ${urlErr}`)
          continue
        }
      }
      merged.set(
        serverName.toLowerCase(),
        storedEntryToDiscoveredServer(serverName, entry, sourcePath, displayPath)
      )
    }
  }

  return {
    servers: [...merged.values()],
    strict,
    sources,
    errors
  }
}

/**
 * Convenience helper for Wave 2A (`cli.ts`) translating `--mcp-config` and
 * `--strict-mcp-config` flags directly into `McpManagerOptions` fields.
 */
export function resolveMcpManagerConfigOptions(options: {
  readonly cwd?: string | undefined
  readonly mcpConfigs?: ReadonlyArray<string> | undefined
  readonly strictMcpConfig?: boolean | undefined
}): {
  readonly ephemeralServers: ReadonlyArray<DiscoveredLocalMcpServer>
  readonly strictMcpConfig: boolean
  readonly sources: ReadonlyArray<string>
  readonly errors: ReadonlyArray<string>
} {
  const loaded = loadEphemeralMcpConfigs(options.mcpConfigs ?? [], {
    cwd: options.cwd,
    strict: options.strictMcpConfig
  })
  return {
    ephemeralServers: loaded.servers,
    strictMcpConfig: loaded.strict,
    sources: loaded.sources,
    errors: loaded.errors
  }
}
