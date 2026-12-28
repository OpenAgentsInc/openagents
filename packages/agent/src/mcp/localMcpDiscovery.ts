// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 read-only secret-scrubbing local agent MCP importer #14417).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type * as Schema from "effect/Schema"
import type {
  WorkspaceToolJsonProperty,
  WorkspaceToolJsonSchemaType,
  WorkspaceToolParameters
} from "../tools/workspace/types.ts"
import type {
  DiscoveredLocalMcpServer,
  DiscoveredMcpSource,
  DiscoveredMcpVariable,
  LocalMcpSourceAgent,
  McpJsonObject,
  McpToolAnnotations
} from "./mcpTypes.ts"

export type {
  DiscoveredLocalMcpServer,
  DiscoveredMcpSource,
  DiscoveredMcpVariable,
  LocalMcpSourceAgent,
  McpJsonObject,
  McpToolAnnotations
} from "./mcpTypes.ts"

/**
 * Exact T3 / #authority pure environment-variable reference grammar (matches `ap_is_pure_env_ref`
 * in `runtime/cloud/agent-proxy-policy.coax`).
 *
 * Accepts ONLY plain `${VAR}`, `${env:VAR}`, or `(Bearer|Basic|Token) ${VAR}` / `(Bearer|Basic|Token) ${env:VAR}`.
 * Rejects empty strings, literal tokens (`sk-...`), shell fallback defaults (`${TOKEN:-sk-secret}`,
 * `${TOKEN:=x}`), trailing text, and malformed braces.
 */
export const PURE_ENV_REFERENCE_REGEX =
  /^(?:(?:Bearer|Basic|Token) )?\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/

export function isPureEnvReference(val: string): boolean {
  return PURE_ENV_REFERENCE_REGEX.test(val)
}

/**
 * Resolves a validated pure environment reference against `env` on the last hop.
 * Returns `undefined` if `val` is not a pure env reference or the referenced variable is unset/empty.
 */
export function expandPureEnvReference(
  val: string,
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  const match = PURE_ENV_REFERENCE_REGEX.exec(val)
  if (!match) return undefined
  const varName = match[1]!
  const resolved = env[varName]
  if (typeof resolved !== "string" || resolved.length === 0) return undefined
  const spaceIdx = val.indexOf(" ")
  if (spaceIdx > 0 && val.slice(0, spaceIdx) !== "") {
    const scheme = val.slice(0, spaceIdx)
    return `${scheme} ${resolved}`
  }
  return resolved
}

const isRecord = (val: unknown): val is Record<string, unknown> =>
  typeof val === "object" && val !== null && !Array.isArray(val)

const stringOf = (val: unknown): string | undefined =>
  typeof val === "string" ? val : undefined

/**
 * Zero-dependency JSONC parser tolerating UTF-8 BOM, `//` line comments,
 * `/* ... *\/` block comments, and trailing commas before `}` or `]`, while
 * preserving comment-like characters inside JSON string literals.
 */
export function parseJsoncText(raw: string): unknown {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw

  // Pass 1: strip // and /* */ comments outside double-quoted strings
  let noComments = ""
  let i = 0
  let inString = false
  while (i < text.length) {
    const ch = text[i]!
    if (inString) {
      noComments += ch
      if (ch === "\\" && i + 1 < text.length) {
        noComments += text[i + 1]!
        i += 2
        continue
      }
      if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }

    if (ch === '"') {
      inString = true
      noComments += ch
      i += 1
      continue
    }

    if (ch === "/" && text[i + 1] === "/") {
      i += 2
      while (i < text.length && text[i] !== "\n") {
        i += 1
      }
      continue
    }

    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      if (end === -1) {
        throw new SyntaxError("Unterminated block comment in JSONC")
      }
      i = end + 2
      continue
    }

    noComments += ch
    i += 1
  }

  // Pass 2: strip trailing commas before `}` or `]` outside strings
  let cleanJson = ""
  i = 0
  inString = false
  while (i < noComments.length) {
    const ch = noComments[i]!
    if (inString) {
      cleanJson += ch
      if (ch === "\\" && i + 1 < noComments.length) {
        cleanJson += noComments[i + 1]!
        i += 2
        continue
      }
      if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }

    if (ch === '"') {
      inString = true
      cleanJson += ch
      i += 1
      continue
    }

    if (ch === ",") {
      let lookahead = i + 1
      while (lookahead < noComments.length) {
        const nextCh = noComments[lookahead]!
        if (nextCh === " " || nextCh === "\t" || nextCh === "\r" || nextCh === "\n") {
          lookahead += 1
          continue
        }
        break
      }
      const nextToken = noComments[lookahead]
      if (nextToken === "}" || nextToken === "]") {
        i += 1
        continue
      }
    }

    cleanJson += ch
    i += 1
  }

  return JSON.parse(cleanJson)
}

interface RawParsedServer {
  readonly name: string
  readonly transport?: "stdio" | "http" | undefined
  readonly unsupported?: "sse" | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: ReadonlyArray<DiscoveredMcpVariable> | undefined
  readonly url?: string | undefined
  readonly headers?: ReadonlyArray<DiscoveredMcpVariable> | undefined
  readonly valuesToEnter: ReadonlyArray<string>
  readonly dropped: ReadonlyArray<string>
  readonly disabled: boolean
  readonly project?: string | undefined
}

const pushUnique = (target: Array<string>, key: string): void => {
  if (!target.includes(key)) {
    target.push(key)
  }
}

function scrubVariableMap(
  record: unknown,
  valuesToEnter: Array<string>
): Array<DiscoveredMcpVariable> {
  if (!isRecord(record)) return []
  const out: Array<DiscoveredMcpVariable> = []
  for (const [rawKey, rawVal] of Object.entries(record)) {
    const key = rawKey.trim()
    if (!key || typeof rawVal !== "string") continue
    if (isPureEnvReference(rawVal)) {
      out.push({ name: key, value: rawVal, sensitive: false })
    } else {
      pushUnique(valuesToEnter, key)
      out.push({ name: key, value: "", sensitive: true })
    }
  }
  return out
}

function sanitizeServerUrl(rawUrl: string, valuesToEnter: Array<string>): string {
  const trimmed = rawUrl.trim()
  if (!URL.canParse(trimmed)) return trimmed
  const parsed = new URL(trimmed)
  if (parsed.username !== "" || parsed.password !== "") {
    parsed.username = ""
    parsed.password = ""
    pushUnique(valuesToEnter, "Authorization")
    return parsed.toString()
  }
  return trimmed
}

const JSON_KNOWN_KEYS = new Set([
  "type",
  "transport",
  "command",
  "args",
  "env",
  "url",
  "serverUrl",
  "httpUrl",
  "sseUrl",
  "headers",
  "disabled",
  "enabled"
])

function parseJsonServerEntry(
  rawName: string,
  entry: unknown,
  project?: string
): RawParsedServer | undefined {
  const name = rawName.trim()
  if (!name || !isRecord(entry)) return undefined

  const valuesToEnter: Array<string> = []
  const dropped = Object.keys(entry).filter((k) => !JSON_KNOWN_KEYS.has(k))
  const disabled = entry["disabled"] === true || entry["enabled"] === false

  const command = stringOf(entry["command"])?.trim()
  if (command) {
    const args = Array.isArray(entry["args"])
      ? entry["args"].filter((a): a is string => typeof a === "string")
      : []
    const env = scrubVariableMap(entry["env"], valuesToEnter)
    return {
      name,
      transport: "stdio",
      command,
      args,
      env,
      valuesToEnter,
      dropped,
      disabled,
      ...(project !== undefined ? { project } : {})
    }
  }

  const declaredType = (stringOf(entry["type"]) ?? stringOf(entry["transport"]) ?? "")
    .trim()
    .toLowerCase()
  const httpUrl = stringOf(entry["httpUrl"])?.trim()
  const genericUrl = (stringOf(entry["url"]) ?? stringOf(entry["serverUrl"]))?.trim()
  const sseUrl = stringOf(entry["sseUrl"])?.trim()

  if ((declaredType === "sse" && !httpUrl) || (!httpUrl && !genericUrl && Boolean(sseUrl))) {
    const rawSseTarget = genericUrl ?? sseUrl
    const cleanUrl = rawSseTarget ? sanitizeServerUrl(rawSseTarget, valuesToEnter) : undefined
    return {
      name,
      unsupported: "sse",
      ...(cleanUrl ? { url: cleanUrl } : {}),
      valuesToEnter,
      dropped,
      disabled,
      ...(project !== undefined ? { project } : {})
    }
  }

  const chosenUrl = httpUrl ?? genericUrl
  if (!chosenUrl) return undefined

  const url = sanitizeServerUrl(chosenUrl, valuesToEnter)
  const headers = scrubVariableMap(entry["headers"], valuesToEnter)
  return {
    name,
    transport: "http",
    url,
    headers,
    valuesToEnter,
    dropped,
    disabled,
    ...(project !== undefined ? { project } : {})
  }
}

function parseMcpServersMap(
  serversObj: unknown,
  project?: string
): ReadonlyArray<RawParsedServer> {
  if (!isRecord(serversObj)) return []
  const out: Array<RawParsedServer> = []
  for (const [name, entry] of Object.entries(serversObj)) {
    const parsed = parseJsonServerEntry(name, entry, project)
    if (parsed) out.push(parsed)
  }
  return out
}

export function parseGenericMcpServersJson(text: string): ReadonlyArray<RawParsedServer> {
  const root = parseJsoncText(text)
  if (!isRecord(root)) return []
  return parseMcpServersMap(root["mcpServers"])
}

export function parseClaudeMcpJson(text: string): ReadonlyArray<RawParsedServer> {
  const root = parseJsoncText(text)
  if (!isRecord(root)) return []
  const out: Array<RawParsedServer> = [...parseMcpServersMap(root["mcpServers"])]
  const projects = root["projects"]
  if (isRecord(projects)) {
    for (const [projectPath, projectEntry] of Object.entries(projects)) {
      if (isRecord(projectEntry)) {
        out.push(...parseMcpServersMap(projectEntry["mcpServers"], projectPath))
      }
    }
  }
  return out
}

// ---- Minimal Dependency-Free Codex `[mcp_servers.<name>]` TOML Parser ----

function stripTomlComment(line: string): string {
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inDouble) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1
        continue
      }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') {
      inDouble = true
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === "#") {
      return line.slice(0, i)
    }
  }
  return line
}

function countUnquotedDelimiters(text: string): number {
  let depth = 0
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1
        continue
      }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') inDouble = true
    else if (ch === "'") inSingle = true
    else if (ch === "[" || ch === "{") depth += 1
    else if (ch === "]" || ch === "}") depth -= 1
  }
  return depth
}

function unquoteTomlString(token: string): string {
  const trimmed = token.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return JSON.parse(trimmed) as string
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function splitTopLevelCommas(inner: string): Array<string> {
  const parts: Array<string> = []
  let current = ""
  let depth = 0
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (inDouble) {
      current += ch
      if (ch === "\\" && i + 1 < inner.length) {
        current += inner[i + 1]!
        i += 1
        continue
      }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      current += ch
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') {
      inDouble = true
      current += ch
      continue
    }
    if (ch === "'") {
      inSingle = true
      current += ch
      continue
    }
    if (ch === "[" || ch === "{") {
      depth += 1
      current += ch
      continue
    }
    if (ch === "]" || ch === "}") {
      depth -= 1
      current += ch
      continue
    }
    if (ch === "," && depth === 0) {
      if (current.trim().length > 0) parts.push(current.trim())
      current = ""
      continue
    }
    current += ch
  }
  if (current.trim().length > 0) parts.push(current.trim())
  return parts
}

function splitTomlKeyValue(stmt: string): readonly [string, string] | null {
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < stmt.length; i += 1) {
    const ch = stmt[i]!
    if (inDouble) {
      if (ch === "\\" && i + 1 < stmt.length) {
        i += 1
        continue
      }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') inDouble = true
    else if (ch === "'") inSingle = true
    else if (ch === "=") {
      const rawKey = stmt.slice(0, i).trim()
      const rawVal = stmt.slice(i + 1).trim()
      if (!rawKey || !rawVal) return null
      return [unquoteTomlString(rawKey), rawVal] as const
    }
  }
  return null
}

function parseTomlDottedPath(headerInner: string): Array<string> {
  const segments: Array<string> = []
  let current = ""
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < headerInner.length; i += 1) {
    const ch = headerInner[i]!
    if (inDouble) {
      current += ch
      if (ch === "\\" && i + 1 < headerInner.length) {
        current += headerInner[i + 1]!
        i += 1
        continue
      }
      if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      current += ch
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') {
      inDouble = true
      current += ch
      continue
    }
    if (ch === "'") {
      inSingle = true
      current += ch
      continue
    }
    if (ch === ".") {
      segments.push(unquoteTomlString(current))
      current = ""
      continue
    }
    current += ch
  }
  if (current.trim().length > 0) {
    segments.push(unquoteTomlString(current))
  }
  return segments
}

function parseTomlValue(rawVal: string): unknown {
  const v = rawVal.trim()
  if (v === "true") return true
  if (v === "false") return false
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return unquoteTomlString(v)
  }
  if (v.startsWith("[") && v.endsWith("]")) {
    return splitTopLevelCommas(v.slice(1, -1)).map((item) => parseTomlValue(item))
  }
  if (v.startsWith("{") && v.endsWith("}")) {
    const obj: Record<string, unknown> = {}
    for (const pair of splitTopLevelCommas(v.slice(1, -1))) {
      const kv = splitTomlKeyValue(pair)
      if (kv) {
        obj[kv[0]] = parseTomlValue(kv[1])
      }
    }
    return obj
  }
  const num = Number(v)
  if (!Number.isNaN(num) && v.length > 0) return num
  return v
}

const CODEX_KNOWN_KEYS = new Set([
  "type",
  "transport",
  "command",
  "args",
  "env",
  "env_vars",
  "url",
  "bearer_token_env_var",
  "http_headers",
  "env_http_headers",
  "enabled",
  "disabled"
])

const VALID_ENV_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

function dedupeVariablesCaseAware(
  vars: ReadonlyArray<DiscoveredMcpVariable>,
  caseInsensitive: boolean
): Array<DiscoveredMcpVariable> {
  const seen = new Set<string>()
  const out: Array<DiscoveredMcpVariable> = []
  for (const item of vars) {
    const k = caseInsensitive ? item.name.toLowerCase() : item.name
    if (seen.has(k)) continue
    seen.add(k)
    out.push(item)
  }
  return out
}

export function parseCodexMcpToml(rawText: string): ReadonlyArray<RawParsedServer> {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText
  const lines = text.split(/\r?\n/)
  const servers = new Map<string, Record<string, unknown>>()

  let activeServerName: string | null = null
  let activeSubtable: string | null = null
  let pendingStmt = ""

  for (const rawLine of lines) {
    const stripped = stripTomlComment(rawLine).trim()
    if (!stripped) continue

    if (pendingStmt.length > 0) {
      pendingStmt += ` ${stripped}`
      if (countUnquotedDelimiters(pendingStmt) > 0) {
        continue
      }
      const completed = pendingStmt
      pendingStmt = ""
      if (activeServerName !== null) {
        const kv = splitTomlKeyValue(completed)
        if (kv) {
          const srv = servers.get(activeServerName)!
          if (activeSubtable) {
            const sub = (isRecord(srv[activeSubtable]) ? srv[activeSubtable] : {}) as Record<
              string,
              unknown
            >
            sub[kv[0]] = parseTomlValue(kv[1])
            srv[activeSubtable] = sub
          } else {
            srv[kv[0]] = parseTomlValue(kv[1])
          }
        }
      }
      continue
    }

    if (stripped.startsWith("[[") && stripped.endsWith("]]")) {
      activeServerName = null
      activeSubtable = null
      continue
    }

    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      const segments = parseTomlDottedPath(stripped.slice(1, -1).trim())
      if (segments[0] === "mcp_servers" && segments.length >= 2 && segments[1]) {
        activeServerName = segments[1]
        activeSubtable = segments.length >= 3 ? segments[2] ?? null : null
        if (!servers.has(activeServerName)) {
          servers.set(activeServerName, {})
        }
      } else {
        activeServerName = null
        activeSubtable = null
      }
      continue
    }

    if (activeServerName === null) continue

    if (countUnquotedDelimiters(stripped) > 0) {
      pendingStmt = stripped
      continue
    }

    const kv = splitTomlKeyValue(stripped)
    if (!kv) continue
    const srv = servers.get(activeServerName)!
    if (activeSubtable) {
      const sub = (isRecord(srv[activeSubtable]) ? srv[activeSubtable] : {}) as Record<
        string,
        unknown
      >
      sub[kv[0]] = parseTomlValue(kv[1])
      srv[activeSubtable] = sub
    } else {
      srv[kv[0]] = parseTomlValue(kv[1])
    }
  }

  const out: Array<RawParsedServer> = []
  for (const [name, entry] of servers.entries()) {
    const valuesToEnter: Array<string> = []
    const dropped = Object.keys(entry).filter((k) => !CODEX_KNOWN_KEYS.has(k))
    const disabled = entry["enabled"] === false || entry["disabled"] === true
    const declaredType = (stringOf(entry["type"]) ?? stringOf(entry["transport"]) ?? "")
      .trim()
      .toLowerCase()

    const command = stringOf(entry["command"])?.trim()
    if (command) {
      const args = Array.isArray(entry["args"])
        ? entry["args"].filter((a): a is string => typeof a === "string")
        : []
      const explicitEnv = scrubVariableMap(entry["env"], valuesToEnter)
      const passthroughEnv: Array<DiscoveredMcpVariable> = Array.isArray(entry["env_vars"])
        ? entry["env_vars"].flatMap((v) =>
            typeof v === "string" && VALID_ENV_IDENT.test(v.trim())
              ? [{ name: v.trim(), value: `\${${v.trim()}}`, sensitive: false }]
              : []
          )
        : []
      out.push({
        name,
        transport: "stdio",
        command,
        args,
        env: dedupeVariablesCaseAware([...explicitEnv, ...passthroughEnv], false),
        valuesToEnter,
        dropped,
        disabled
      })
      continue
    }

    const rawUrl = stringOf(entry["url"])?.trim()
    if (!rawUrl) continue
    const url = sanitizeServerUrl(rawUrl, valuesToEnter)
    if (declaredType === "sse") {
      out.push({
        name,
        unsupported: "sse",
        url,
        valuesToEnter,
        dropped,
        disabled
      })
      continue
    }

    const explicitHeaders = scrubVariableMap(entry["http_headers"], valuesToEnter)
    const bearerVar = stringOf(entry["bearer_token_env_var"])?.trim()
    const bearerHeaders: Array<DiscoveredMcpVariable> =
      bearerVar && VALID_ENV_IDENT.test(bearerVar)
        ? [{ name: "Authorization", value: `Bearer \${${bearerVar}}`, sensitive: false }]
        : []
    const envHttpHeaders: Array<DiscoveredMcpVariable> = isRecord(entry["env_http_headers"])
      ? Object.entries(entry["env_http_headers"]).flatMap(([hdr, envVar]) =>
          typeof envVar === "string" && VALID_ENV_IDENT.test(envVar.trim())
            ? [{ name: hdr.trim(), value: `\${${envVar.trim()}}`, sensitive: false }]
            : []
        )
      : []

    out.push({
      name,
      transport: "http",
      url,
      headers: dedupeVariablesCaseAware(
        [...explicitHeaders, ...bearerHeaders, ...envHttpHeaders],
        true
      ),
      valuesToEnter,
      dropped,
      disabled
    })
  }

  return out
}

function computeServerDedupKey(srv: Omit<RawParsedServer, "disabled" | "project" | "dropped">): string {
  const exact = (s: string) => `${s.length}:${s}`
  if (srv.unsupported) {
    return [srv.name, "unsupported", srv.unsupported, srv.url ?? ""].map(exact).join("")
  }
  if (srv.transport === "stdio") {
    return [
      srv.name,
      "stdio",
      srv.command ?? "",
      ...(srv.args ?? []),
      ...(srv.env ?? []).flatMap((v) => [v.name, v.value, v.sensitive ? "1" : "0"])
    ]
      .map(exact)
      .join("")
  }
  return [
    srv.name,
    "http",
    srv.url ?? "",
    ...(srv.headers ?? []).flatMap((v) => [v.name.toLowerCase(), v.value, v.sensitive ? "1" : "0"])
  ]
    .map(exact)
    .join("")
}

export interface DiscoverLocalAgentMcpOptions {
  readonly homeDir?: string | undefined
  readonly workspaceDir?: string | undefined
  readonly geminiHome?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

interface CandidateConfigSpec {
  readonly agent: LocalMcpSourceAgent
  readonly filePath: string
  readonly parse: (text: string) => ReadonlyArray<RawParsedServer>
}

/**
 * Strictly read-only discovery of MCP server configurations across local coding agents:
 * - Claude Code: `~/.claude.json` (top-level `mcpServers` + `projects[*].mcpServers`) & `<workspaceDir>/.mcp.json`
 * - Antigravity / Gemini: `~/.gemini/settings.json` & `~/.gemini/antigravity-cli/mcp_config.json` (plus `~/.gemini/antigravity/mcp_config.json`)
 * - Cursor: `~/.cursor/mcp.json` & `<workspaceDir>/.cursor/mcp.json` (JSONC comments & trailing commas supported)
 * - Codex: `~/.codex/config.toml` (`[mcp_servers.<name>]` sections)
 *
 * Enforces T3 / #authority secret safety: plain `${ENV_VAR}` references pass through with
 * `sensitive: false`, while literal tokens and `${VAR:-fallback}` defaults are scrubbed (`value: ""`)
 * and reported in `valuesToEnter`. Never writes to or modifies any vendor config file.
 */
export function discoverLocalAgentMcpServers(
  opts?: DiscoverLocalAgentMcpOptions
): ReadonlyArray<DiscoveredLocalMcpServer> {
  const home = path.resolve(opts?.homeDir ?? os.homedir())
  const env = opts?.env ?? process.env
  const geminiRoot = path.resolve(opts?.geminiHome ?? path.join(home, ".gemini"))
  const claudeDir = env["CLAUDE_CONFIG_DIR"]?.trim()
    ? path.resolve(env["CLAUDE_CONFIG_DIR"].trim())
    : home
  const cursorDir = env["CURSOR_CONFIG_DIR"]?.trim()
    ? path.resolve(env["CURSOR_CONFIG_DIR"].trim())
    : path.join(home, ".cursor")
  const codexDir = env["CODEX_HOME"]?.trim()
    ? path.resolve(env["CODEX_HOME"].trim())
    : path.join(home, ".codex")

  const candidates: Array<CandidateConfigSpec> = [
    {
      agent: "claude",
      filePath: path.join(claudeDir, ".claude.json"),
      parse: parseClaudeMcpJson
    },
    ...(claudeDir !== home
      ? [
          {
            agent: "claude" as const,
            filePath: path.join(home, ".claude.json"),
            parse: parseClaudeMcpJson
          }
        ]
      : []),
    {
      agent: "gemini",
      filePath: path.join(geminiRoot, "settings.json"),
      parse: parseGenericMcpServersJson
    },
    {
      agent: "antigravity",
      filePath: path.join(geminiRoot, "antigravity-cli", "mcp_config.json"),
      parse: parseGenericMcpServersJson
    },
    {
      agent: "antigravity",
      filePath: path.join(geminiRoot, "antigravity", "mcp_config.json"),
      parse: parseGenericMcpServersJson
    },
    {
      agent: "cursor",
      filePath: path.join(cursorDir, "mcp.json"),
      parse: parseGenericMcpServersJson
    },
    {
      agent: "codex",
      filePath: path.join(codexDir, "config.toml"),
      parse: parseCodexMcpToml
    }
  ]

  if (opts?.workspaceDir && opts.workspaceDir.trim().length > 0) {
    const wsRoot = path.resolve(opts.workspaceDir.trim())
    candidates.push(
      {
        agent: "claude",
        filePath: path.join(wsRoot, ".mcp.json"),
        parse: parseGenericMcpServersJson
      },
      {
        agent: "claude",
        filePath: path.join(wsRoot, ".claude", ".mcp.json"),
        parse: parseGenericMcpServersJson
      },
      {
        agent: "cursor",
        filePath: path.join(wsRoot, ".cursor", "mcp.json"),
        parse: parseGenericMcpServersJson
      }
    )
  }

  const formatTilde = (targetPath: string): string => {
    const resolved = path.resolve(targetPath)
    if (resolved === home) return "~"
    if (resolved.startsWith(`${home}${path.sep}`)) {
      return `~${resolved.slice(home.length)}`
    }
    return resolved
  }

  const seenFiles = new Set<string>()
  const merged = new Map<
    string,
    {
      mutableSources: Array<DiscoveredMcpSource>
      mutableDropped: Array<string>
      mutableValuesToEnter: Array<string>
      disabledAll: boolean
      record: RawParsedServer
    }
  >()

  for (const spec of candidates) {
    const absFile = path.resolve(spec.filePath)
    if (seenFiles.has(absFile)) continue
    seenFiles.add(absFile)

    let rawText: string
    try {
      if (!fs.existsSync(absFile)) continue
      const st = fs.statSync(absFile)
      if (!st.isFile()) continue
      rawText = fs.readFileSync(absFile, "utf8")
    } catch {
      continue
    }

    let parsedEntries: ReadonlyArray<RawParsedServer>
    try {
      parsedEntries = spec.parse(rawText)
    } catch {
      continue
    }

    for (const entry of parsedEntries) {
      const source: DiscoveredMcpSource = {
        agent: spec.agent,
        filePath: absFile,
        displayPath: formatTilde(absFile),
        ...(entry.project !== undefined ? { project: formatTilde(entry.project) } : {}),
        ...(entry.disabled ? { disabled: true } : {})
      }
      const key = computeServerDedupKey(entry)
      const existing = merged.get(key)
      if (!existing) {
        merged.set(key, {
          mutableSources: [source],
          mutableDropped: [...entry.dropped],
          mutableValuesToEnter: [...entry.valuesToEnter],
          disabledAll: entry.disabled,
          record: entry
        })
      } else {
        existing.mutableSources.push(source)
        existing.disabledAll = existing.disabledAll && entry.disabled
        for (const d of entry.dropped) pushUnique(existing.mutableDropped, d)
        for (const v of entry.valuesToEnter) pushUnique(existing.mutableValuesToEnter, v)
      }
    }
  }

  const results: Array<DiscoveredLocalMcpServer> = []
  for (const [key, item] of merged.entries()) {
    const r = item.record
    results.push({
      key,
      name: r.name,
      ...(r.transport !== undefined ? { transport: r.transport } : {}),
      ...(r.unsupported !== undefined ? { unsupported: r.unsupported } : {}),
      ...(r.command !== undefined ? { command: r.command } : {}),
      ...(r.args !== undefined ? { args: r.args } : {}),
      ...(r.env !== undefined ? { env: r.env } : {}),
      ...(r.url !== undefined ? { url: r.url } : {}),
      ...(r.headers !== undefined ? { headers: r.headers } : {}),
      valuesToEnter: item.mutableValuesToEnter,
      dropped: item.mutableDropped,
      disabled: item.disabledAll,
      sources: item.mutableSources
    })
  }

  return results
}

// --- Shared MCP Schema Conversion, Variable Expansion & Scoped Config Readers (#14780) ---

const MAX_MCP_SCHEMA_DEPTH = 12

const VALID_MCP_JSON_SCHEMA_TYPES = new Set<WorkspaceToolJsonSchemaType>([
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
  "null"
])

function isMcpJsonObject(value: Schema.Json | undefined): value is McpJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isValidMcpSchemaType(value: unknown): value is WorkspaceToolJsonSchemaType {
  return (
    typeof value === "string" &&
    VALID_MCP_JSON_SCHEMA_TYPES.has(value as WorkspaceToolJsonSchemaType)
  )
}

function isPrimitiveMcpEnumValue(
  value: Schema.Json
): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
}

function convertMcpJsonProperty(
  propVal: McpJsonObject,
  fallbackKey?: string,
  depth = 0
): WorkspaceToolJsonProperty {
  let mappedType: WorkspaceToolJsonSchemaType | ReadonlyArray<WorkspaceToolJsonSchemaType>
  if (isValidMcpSchemaType(propVal["type"])) {
    mappedType = propVal["type"]
  } else if (Array.isArray(propVal["type"])) {
    const validTypes = propVal["type"].filter(isValidMcpSchemaType)
    mappedType =
      validTypes.length === 1
        ? validTypes[0]!
        : validTypes.length > 1
          ? validTypes
          : "string"
  } else if (isMcpJsonObject(propVal["items"])) {
    mappedType = "array"
  } else if (
    isMcpJsonObject(propVal["properties"]) ||
    propVal["additionalProperties"] !== undefined
  ) {
    mappedType = "object"
  } else {
    mappedType = "string"
  }

  const rawDesc = propVal["description"]
  const description =
    typeof rawDesc === "string" && rawDesc.length > 0
      ? rawDesc
      : fallbackKey !== undefined
        ? `Parameter '${fallbackKey}'`
        : undefined

  const enumVals = propVal["enum"]
  const primitiveEnum =
    Array.isArray(enumVals) && enumVals.length > 0 && enumVals.every(isPrimitiveMcpEnumValue)
      ? enumVals
      : undefined

  const items =
    depth < MAX_MCP_SCHEMA_DEPTH && isMcpJsonObject(propVal["items"])
      ? convertMcpJsonProperty(propVal["items"], undefined, depth + 1)
      : undefined

  let properties: Record<string, WorkspaceToolJsonProperty> | undefined
  if (depth < MAX_MCP_SCHEMA_DEPTH && isMcpJsonObject(propVal["properties"])) {
    properties = {}
    for (const [childKey, childVal] of Object.entries(propVal["properties"])) {
      if (!isMcpJsonObject(childVal)) continue
      properties[childKey] = convertMcpJsonProperty(childVal, childKey, depth + 1)
    }
  }

  let required: Array<string> | undefined
  if (Array.isArray(propVal["required"])) {
    const filtered: Array<string> = []
    for (const item of propVal["required"]) {
      if (typeof item === "string" && (!properties || item in properties)) {
        filtered.push(item)
      }
    }
    if (filtered.length > 0) {
      required = filtered
    }
  }

  let additionalProperties: boolean | WorkspaceToolJsonProperty | undefined
  if (typeof propVal["additionalProperties"] === "boolean") {
    additionalProperties = propVal["additionalProperties"]
  } else if (depth < MAX_MCP_SCHEMA_DEPTH && isMcpJsonObject(propVal["additionalProperties"])) {
    additionalProperties = convertMcpJsonProperty(
      propVal["additionalProperties"],
      undefined,
      depth + 1
    )
  }

  return {
    type: mappedType,
    ...(description !== undefined ? { description } : {}),
    ...(primitiveEnum !== undefined ? { enum: primitiveEnum } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(properties !== undefined ? { properties } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(additionalProperties !== undefined ? { additionalProperties } : {})
  }
}

/**
 * Converts an arbitrary MCP `inputSchema` JSON object into a bounded, normalized
 * `WorkspaceToolParameters` definition (preserving nested objects, arrays, and enums).
 */
export function convertMcpInputSchema(raw: McpJsonObject | undefined): WorkspaceToolParameters {
  const properties: Record<string, WorkspaceToolJsonProperty> = {}
  const required: Array<string> = []

  const rawProps = raw?.["properties"]
  if (isMcpJsonObject(rawProps)) {
    for (const [key, propVal] of Object.entries(rawProps)) {
      if (!isMcpJsonObject(propVal)) continue
      properties[key] = convertMcpJsonProperty(propVal, key, 0)
    }
  }

  const rawReq = raw?.["required"]
  if (Array.isArray(rawReq)) {
    for (const item of rawReq) {
      if (typeof item === "string" && item in properties) {
        required.push(item)
      }
    }
  }

  let additionalProperties: boolean | WorkspaceToolJsonProperty | undefined
  if (typeof raw?.["additionalProperties"] === "boolean") {
    additionalProperties = raw["additionalProperties"]
  } else if (isMcpJsonObject(raw?.["additionalProperties"])) {
    additionalProperties = convertMcpJsonProperty(raw["additionalProperties"], undefined, 0)
  }

  return {
    type: "object",
    properties,
    required,
    ...(additionalProperties !== undefined ? { additionalProperties } : {})
  }
}

export function parseMcpToolAnnotations(
  raw: Schema.Json | undefined
): McpToolAnnotations | undefined {
  if (!isMcpJsonObject(raw)) return undefined
  const title = typeof raw["title"] === "string" ? raw["title"] : undefined
  const readOnlyHint = typeof raw["readOnlyHint"] === "boolean" ? raw["readOnlyHint"] : undefined
  const destructiveHint =
    typeof raw["destructiveHint"] === "boolean" ? raw["destructiveHint"] : undefined
  const idempotentHint =
    typeof raw["idempotentHint"] === "boolean" ? raw["idempotentHint"] : undefined
  const openWorldHint =
    typeof raw["openWorldHint"] === "boolean" ? raw["openWorldHint"] : undefined
  if (
    title === undefined &&
    readOnlyHint === undefined &&
    destructiveHint === undefined &&
    idempotentHint === undefined &&
    openWorldHint === undefined
  ) {
    return undefined
  }
  return {
    ...(title !== undefined ? { title } : {}),
    ...(readOnlyHint !== undefined ? { readOnlyHint } : {}),
    ...(destructiveHint !== undefined ? { destructiveHint } : {}),
    ...(idempotentHint !== undefined ? { idempotentHint } : {}),
    ...(openWorldHint !== undefined ? { openWorldHint } : {})
  }
}

/**
 * Expands discovered MCP env/header variables against `baseEnv` on the last hop.
 */
export function resolveDiscoveredMcpVariables(
  vars: ReadonlyArray<DiscoveredMcpVariable> | undefined,
  baseEnv: Readonly<Record<string, string | undefined>>
): ReadonlyArray<readonly [string, string]> {
  if (!vars) return []
  const pairs: Array<readonly [string, string]> = []
  for (const v of vars) {
    if (!v.name) continue
    if (v.value.length > 0) {
      const expanded = expandPureEnvReference(v.value, baseEnv)
      pairs.push([v.name, expanded ?? v.value])
    } else if (baseEnv[v.name] !== undefined) {
      pairs.push([v.name, baseEnv[v.name] ?? ""])
    }
  }
  return pairs
}

export interface ReadScopedMcpServersFileOptions {
  readonly filePath: string
  readonly displayPath: string
  readonly keyPrefix: string
  readonly agent?: LocalMcpSourceAgent | undefined
}

/**
 * Reads a single JSON/JSONC `mcpServers` file (such as `.psionic/mcp.local.json` or
 * `~/.openagents/psionic-code/mcp.json`) into normalized `DiscoveredLocalMcpServer` entries.
 */
export function readScopedMcpServersFile(
  options: ReadScopedMcpServersFileOptions
): ReadonlyArray<DiscoveredLocalMcpServer> {
  if (!fs.existsSync(options.filePath)) return []
  try {
    const raw = fs.readFileSync(options.filePath, "utf8")
    const parsed = parseGenericMcpServersJson(raw)
    const agent = options.agent ?? "workspace"
    return parsed.map((srv) => ({
      key: `${options.keyPrefix}:${srv.name.toLowerCase()}`,
      name: srv.name,
      transport: srv.transport === "http" || srv.transport === "stdio" ? srv.transport : undefined,
      ...(srv.unsupported !== undefined ? { unsupported: srv.unsupported } : {}),
      command: srv.command,
      args: srv.args,
      env: srv.env,
      url: srv.url,
      headers: srv.headers,
      valuesToEnter: [],
      dropped: [],
      disabled: srv.disabled === true,
      sources: [
        {
          agent,
          filePath: options.filePath,
          displayPath: options.displayPath
        }
      ]
    }))
  } catch {
    return []
  }
}
