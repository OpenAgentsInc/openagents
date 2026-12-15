/**
 * Layer 3 — Real MCP (Model Context Protocol) JSON-RPC 2.0 client & manager
 * supporting both `stdio` child-process and Streamable `http` transports.
 *
 * Reuses `@openagentsinc/agent/mcp/localMcpDiscovery.ts` for secret-safe discovery
 * across `.mcp.json`, Claude, Cursor, Codex, Gemini, and Antigravity configs, and
 * attaches live server tools in a separate sorted partition after built-ins so
 * connecting/disconnecting MCP servers never shifts the built-in tool cache prefix.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  discoverLocalAgentMcpServers,
  expandPureEnvReference,
  parseGenericMcpServersJson,
  type DiscoveredLocalMcpServer
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  WorkspaceTool,
  WorkspaceToolJsonProperty,
  WorkspaceToolParameters
} from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

const MCP_PROTOCOL_VERSION = "2024-11-05"
const DEFAULT_MCP_TIMEOUT_MS = 15_000
const MAX_MCP_OUTPUT_CHARS = 8_000

export type McpServerStatus = "disconnected" | "connected" | "error" | "disabled"

export interface McpConnectResult {
  readonly ok: boolean
  readonly message: string
}

type JsonObject = Readonly<Record<string, Schema.Json>>

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const JsonObjectFromString = Schema.fromJsonString(JsonObjectSchema)

const JsonRpcResponseFromString = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
    result: Schema.optionalKey(Schema.Json),
    error: Schema.optionalKey(
      Schema.Struct({
        code: Schema.optionalKey(Schema.Number),
        message: Schema.optionalKey(Schema.String)
      })
    )
  })
)
type JsonRpcResponse = typeof JsonRpcResponseFromString.Type

export interface McpToolSchema {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema?: JsonObject | undefined
}

export interface McpServerState {
  readonly spec: DiscoveredLocalMcpServer
  status: McpServerStatus
  tools: ReadonlyArray<McpToolSchema>
  error?: string | undefined
}

interface McpExtractedText {
  readonly ok: boolean
  readonly text: string
}

function sanitizeToolIdentifier(raw: string): string {
  return (
    raw
      .replace(/[^A-Za-z0-9_-]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "") || "tool"
  )
}

function isJsonObject(value: Schema.Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isJsonArray(value: Schema.Json | undefined): value is ReadonlyArray<Schema.Json> {
  return Array.isArray(value)
}

function convertMcpInputSchema(raw: JsonObject | undefined): WorkspaceToolParameters {
  const properties: Record<string, WorkspaceToolJsonProperty> = {}
  const required: Array<string> = []

  const rawProps = raw?.properties
  if (isJsonObject(rawProps)) {
    for (const [key, propVal] of Object.entries(rawProps)) {
      if (!isJsonObject(propVal)) continue
      const rawType = typeof propVal.type === "string" ? propVal.type : "string"
      let mappedType: "string" | "number" | "boolean" = "string"
      if (rawType === "number" || rawType === "integer") mappedType = "number"
      else if (rawType === "boolean") mappedType = "boolean"
      const desc =
        typeof propVal.description === "string" && propVal.description.length > 0
          ? propVal.description
          : `Parameter '${key}'`
      const enumVals = propVal.enum
      const stringEnum =
        Array.isArray(enumVals) && enumVals.every((v): v is string => typeof v === "string")
          ? enumVals
          : undefined
      properties[key] = stringEnum
        ? { type: mappedType, description: desc, enum: stringEnum }
        : { type: mappedType, description: desc }
    }
  }

  const rawReq = raw?.required
  if (Array.isArray(rawReq)) {
    for (const item of rawReq) {
      if (typeof item === "string" && item in properties) {
        required.push(item)
      }
    }
  }

  return { type: "object", properties, required }
}

function extractMcpToolCallText(result: Schema.Json | undefined): McpExtractedText {
  if (!isJsonObject(result)) {
    return { ok: true, text: String(result ?? "") }
  }
  const isError = result.isError === true
  const content = result.content
  if (isJsonArray(content)) {
    const parts: Array<string> = []
    for (const block of content) {
      if (isJsonObject(block) && typeof block.text === "string") {
        parts.push(block.text)
      } else if (isJsonObject(block)) {
        parts.push(JSON.stringify(block))
      }
    }
    const joined = parts.join("\n").trim()
    return { ok: !isError, text: joined.length > 0 ? joined : JSON.stringify(result) }
  }
  return { ok: !isError, text: JSON.stringify(result) }
}

function resolveEnvPairs(
  vars:
    | ReadonlyArray<{
        readonly name: string
        readonly value: string
        readonly sensitive: boolean
      }>
    | undefined,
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

interface McpTransportConnection {
  request(method: string, params?: JsonObject, timeoutMs?: number): Promise<Schema.Json | undefined>
  notify(method: string, params?: JsonObject): Promise<void>
  close(): void
}

class StdioMcpConnection implements McpTransportConnection {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (val: Schema.Json | undefined) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  private nextId = 1
  private buffer = ""
  private closed = false

  constructor(
    command: string,
    args: ReadonlyArray<string>,
    extraEnvPairs: ReadonlyArray<readonly [string, string]>,
    cwd: string
  ) {
    const childEnv: NodeJS.ProcessEnv = { ...process.env }
    for (const [k, v] of extraEnvPairs) {
      childEnv[k] = v
    }

    this.child = spawn(command, [...args], {
      cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"]
    })

    this.child.stdout.setEncoding("utf8")
    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk
      this.drainBuffer()
    })

    this.child.on("error", (err) => {
      this.failAll(new Error(`MCP stdio spawn failed: ${err.message}`))
    })
    this.child.on("exit", (code) => {
      this.failAll(new Error(`MCP stdio server exited (code ${code ?? "null"})`))
    })
  }

  private drainBuffer(): void {
    let idx = this.buffer.indexOf("\n")
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx).trim()
      this.buffer = this.buffer.slice(idx + 1)
      if (line.length > 0) {
        this.handleLine(line)
      }
      idx = this.buffer.indexOf("\n")
    }
  }

  private handleLine(line: string): void {
    const decoded = Schema.decodeOption(JsonRpcResponseFromString)(line)
    if (Option.isNone(decoded)) return
    const parsed: JsonRpcResponse = decoded.value
    if (typeof parsed.id !== "number") return
    const waiter = this.pending.get(parsed.id)
    if (!waiter) return
    clearTimeout(waiter.timer)
    this.pending.delete(parsed.id)
    if (parsed.error) {
      waiter.reject(new Error(parsed.error.message ?? `MCP error ${parsed.error.code ?? -1}`))
    } else {
      waiter.resolve(parsed.result)
    }
  }

  private failAll(error: Error): void {
    this.closed = true
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
      this.pending.delete(id)
    }
  }

  request(
    method: string,
    params?: JsonObject,
    timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS
  ): Promise<Schema.Json | undefined> {
    if (this.closed) {
      return Promise.reject(new Error("MCP stdio connection is closed"))
    }
    const id = this.nextId
    this.nextId += 1
    const payload =
      params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }

    return new Promise<Schema.Json | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child.stdin.write(`${JSON.stringify(payload)}\n`)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async notify(method: string, params?: JsonObject): Promise<void> {
    if (this.closed) return
    const payload =
      params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch {
      // Ignore write-after-close
    }
  }

  close(): void {
    this.closed = true
    this.failAll(new Error("MCP connection closed"))
    try {
      this.child.stdin.end()
    } catch {
      // Ignore
    }
    try {
      this.child.kill("SIGTERM")
      this.child.unref()
    } catch {
      // Already exited
    }
  }
}

class HttpMcpConnection implements McpTransportConnection {
  private readonly url: string
  private readonly headerPairs: ReadonlyArray<readonly [string, string]>
  private readonly fetchImpl: typeof fetch
  private sessionId: string | undefined
  private nextId = 1

  constructor(
    url: string,
    headerPairs: ReadonlyArray<readonly [string, string]>,
    fetchImpl: typeof fetch = fetch
  ) {
    this.url = url
    this.headerPairs = headerPairs
    this.fetchImpl = fetchImpl
  }

  private buildHeaders(): Headers {
    const headers = new Headers()
    headers.set("content-type", "application/json")
    headers.set("accept", "application/json, text/event-stream")
    for (const [k, v] of this.headerPairs) {
      headers.set(k, v)
    }
    if (this.sessionId) {
      headers.set("mcp-session-id", this.sessionId)
    }
    return headers
  }

  async request(
    method: string,
    params?: JsonObject,
    timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS
  ): Promise<Schema.Json | undefined> {
    const id = this.nextId
    this.nextId += 1
    const payload =
      params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }

    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    })

    const nextSession = res.headers.get("mcp-session-id")
    if (nextSession) this.sessionId = nextSession

    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }

    const ct = res.headers.get("content-type") ?? ""
    const rawBody = await res.text()
    let parsed: JsonRpcResponse | undefined

    if (ct.includes("text/event-stream")) {
      for (const line of rawBody.split("\n")) {
        const trimmed = line.trim()
        if (!trimmed.startsWith("data:")) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === "[DONE]") continue
        const decoded = Schema.decodeOption(JsonRpcResponseFromString)(data)
        if (Option.isSome(decoded)) {
          parsed = decoded.value
        }
      }
    } else if (rawBody.trim().length > 0) {
      const decoded = Schema.decodeOption(JsonRpcResponseFromString)(rawBody)
      if (Option.isSome(decoded)) {
        parsed = decoded.value
      }
    }

    if (!parsed) {
      throw new Error(`MCP HTTP returned empty response for '${method}'`)
    }
    if (parsed.error) {
      throw new Error(parsed.error.message ?? `MCP error ${parsed.error.code ?? -1}`)
    }
    return parsed.result
  }

  async notify(method: string, params?: JsonObject): Promise<void> {
    const payload =
      params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method }
    try {
      await this.fetchImpl(this.url, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5_000)
      })
    } catch {
      // Notifications are best-effort
    }
  }

  close(): void {
    this.sessionId = undefined
  }
}

function mapParsedTransport(raw: string | undefined): "stdio" | "http" | undefined {
  return Match.value(raw).pipe(
    Match.when("http", () => "http" as const),
    Match.when("stdio", () => "stdio" as const),
    Match.orElse(() => undefined)
  )
}

function readPsionicMcpConfig(homeDir: string): ReadonlyArray<DiscoveredLocalMcpServer> {
  const filePath = path.join(homeDir, ".openagents", "psionic-code", "mcp.json")
  if (!fs.existsSync(filePath)) return []
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = parseGenericMcpServersJson(raw)
    return parsed.map((srv) => ({
      key: `psionic:${srv.name.toLowerCase()}`,
      name: srv.name,
      transport: mapParsedTransport(srv.transport),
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
          agent: "workspace" as const,
          filePath,
          displayPath: "~/.openagents/psionic-code/mcp.json"
        }
      ]
    }))
  } catch {
    return []
  }
}

export class McpManager {
  private readonly cwd: string
  private readonly homeDir: string
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly fetchImpl: typeof fetch
  private readonly states = new Map<string, McpServerState>()
  private readonly connections = new Map<string, McpTransportConnection>()

  constructor(
    options: {
      readonly cwd?: string | undefined
      readonly homeDir?: string | undefined
      readonly env?: Readonly<Record<string, string | undefined>> | undefined
      readonly fetchImpl?: typeof fetch | undefined
    } = {}
  ) {
    this.cwd = options.cwd ?? process.cwd()
    this.homeDir = options.homeDir ?? os.homedir()
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl ?? fetch
    this.refreshDiscovery()
  }

  refreshDiscovery(): ReadonlyArray<McpServerState> {
    const psionicServers = readPsionicMcpConfig(this.homeDir)
    const discovered = discoverLocalAgentMcpServers({
      workspaceDir: this.cwd,
      homeDir: this.homeDir,
      env: this.env
    })

    const merged = new Map<string, DiscoveredLocalMcpServer>()
    for (const s of [...psionicServers, ...discovered]) {
      const k = s.name.toLowerCase()
      if (!merged.has(k)) {
        merged.set(k, s)
      }
    }

    for (const [k, spec] of merged) {
      const existing = this.states.get(k)
      if (existing) {
        this.states.set(k, { ...existing, spec })
      } else {
        this.states.set(k, {
          spec,
          status: spec.disabled ? "disabled" : "disconnected",
          tools: []
        })
      }
    }
    return this.listServers()
  }

  listServers(): ReadonlyArray<McpServerState> {
    return [...this.states.values()].sort((a, b) => a.spec.name.localeCompare(b.spec.name))
  }

  async connectServer(name: string): Promise<McpConnectResult> {
    const key = name.trim().toLowerCase()
    const state = this.states.get(key)
    if (!state) {
      return {
        ok: false,
        message: `Unknown MCP server '${name}'. Run /mcp to list discovered servers.`
      }
    }
    if (state.spec.disabled) {
      return {
        ok: false,
        message: `MCP server '${state.spec.name}' is marked disabled in its config.`
      }
    }

    this.disconnectServer(state.spec.name)

    let conn: McpTransportConnection
    if (state.spec.transport === "stdio" && state.spec.command) {
      const envPairs = resolveEnvPairs(state.spec.env, this.env)
      conn = new StdioMcpConnection(state.spec.command, state.spec.args ?? [], envPairs, this.cwd)
    } else if (state.spec.transport === "http" && state.spec.url) {
      const headerPairs = resolveEnvPairs(state.spec.headers, this.env)
      conn = new HttpMcpConnection(state.spec.url, headerPairs, this.fetchImpl)
    } else {
      state.status = "error"
      state.error = "Unsupported or incomplete MCP transport configuration"
      return { ok: false, message: `MCP server '${state.spec.name}': ${state.error}.` }
    }

    try {
      await conn.request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "psionic-code", version: PSIONIC_CODE_VERSION }
      })
      await conn.notify("notifications/initialized")
      const listRes = await conn.request("tools/list")
      const rawTools = isJsonObject(listRes) && isJsonArray(listRes.tools) ? listRes.tools : []
      const tools: Array<McpToolSchema> = []
      for (const item of rawTools) {
        if (!isJsonObject(item) || typeof item.name !== "string") continue
        tools.push({
          name: item.name,
          description: typeof item.description === "string" ? item.description : undefined,
          inputSchema: isJsonObject(item.inputSchema) ? item.inputSchema : undefined
        })
      }
      this.connections.set(key, conn)
      state.status = "connected"
      state.tools = tools
      state.error = undefined
      return {
        ok: true,
        message: `Connected MCP server '${state.spec.name}' (${tools.length} tool${tools.length === 1 ? "" : "s"}).`
      }
    } catch (error) {
      conn.close()
      const msg = error instanceof Error ? error.message : String(error)
      state.status = "error"
      state.error = msg
      state.tools = []
      return { ok: false, message: `Failed to connect MCP server '${state.spec.name}': ${msg}` }
    }
  }

  disconnectServer(name: string): boolean {
    const key = name.trim().toLowerCase()
    const conn = this.connections.get(key)
    if (conn) {
      conn.close()
      this.connections.delete(key)
    }
    const state = this.states.get(key)
    if (state) {
      state.status = state.spec.disabled ? "disabled" : "disconnected"
      state.tools = []
      state.error = undefined
      return true
    }
    return false
  }

  disconnectAll(): void {
    for (const [key, conn] of this.connections) {
      conn.close()
      this.connections.delete(key)
      const state = this.states.get(key)
      if (state) {
        state.status = state.spec.disabled ? "disabled" : "disconnected"
        state.tools = []
      }
    }
  }

  getWorkspaceTools(): ReadonlyArray<WorkspaceTool> {
    const out: Array<WorkspaceTool> = []
    for (const [key, state] of this.states) {
      if (state.status !== "connected") continue
      const conn = this.connections.get(key)
      if (!conn) continue
      const safeServer = sanitizeToolIdentifier(state.spec.name)

      for (const toolSchema of state.tools) {
        const safeTool = sanitizeToolIdentifier(toolSchema.name)
        const wireName = `mcp__${safeServer}__${safeTool}`
        const parameters = convertMcpInputSchema(toolSchema.inputSchema)
        const mcpTool: WorkspaceTool = {
          name: wireName,
          description:
            toolSchema.description ??
            `MCP tool '${toolSchema.name}' on server '${state.spec.name}'.`,
          origin: "builtin",
          parameters,
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          isEnabled: () => this.connections.has(key),
          isConcurrencySafe: () => false,
          isReadOnly: () => false,
          isDestructive: () => false,
          summarizeArgs: (raw) => raw.trim().slice(0, 60),
          executeRaw: (rawArgs) =>
            Effect.tryPromise({
              try: async () => {
                const decoded = Schema.decodeOption(JsonObjectFromString)(rawArgs.trim() || "{}")
                const args: JsonObject = Option.isSome(decoded) ? decoded.value : {}
                const result = await conn.request("tools/call", {
                  name: toolSchema.name,
                  arguments: args
                })
                const extracted = extractMcpToolCallText(result)
                const clipped =
                  extracted.text.length > MAX_MCP_OUTPUT_CHARS
                    ? `${extracted.text.slice(0, MAX_MCP_OUTPUT_CHARS)}\n…[truncated]`
                    : extracted.text
                return {
                  ok: extracted.ok,
                  preview: extracted.ok ? `${clipped.split("\n").length} lines` : "mcp error",
                  content: clipped
                }
              },
              catch: (err) => (err instanceof Error ? err.message : String(err))
            }).pipe(
              Effect.catch((msg) =>
                Effect.succeed({
                  ok: false,
                  preview: "mcp call failed",
                  content: `MCP call ${wireName} failed: ${msg}`
                })
              )
            )
        }
        out.push(mcpTool)
      }
    }
    return out
  }

  formatStatus(): string {
    const servers = this.listServers()
    if (servers.length === 0) {
      return [
        "No MCP servers discovered.",
        "Add a `.mcp.json` in this workspace or `~/.openagents/psionic-code/mcp.json`, then run `/mcp connect <name>`."
      ].join("\n")
    }
    const lines: Array<string> = [`MCP servers (${servers.length} discovered):`]
    for (const s of servers) {
      const transport = s.spec.transport ?? s.spec.unsupported ?? "unknown"
      const source = s.spec.sources[0]?.displayPath ?? ""
      const toolPart = s.status === "connected" ? ` · ${s.tools.length} tool(s)` : ""
      const errPart = s.error ? ` — ${s.error}` : ""
      lines.push(`  • ${s.spec.name} [${transport} · ${s.status}${toolPart}] (${source})${errPart}`)
    }
    lines.push("")
    lines.push("Commands: /mcp connect <name|all>  ·  /mcp disconnect <name|all>  ·  /mcp refresh")
    return lines.join("\n")
  }
}
