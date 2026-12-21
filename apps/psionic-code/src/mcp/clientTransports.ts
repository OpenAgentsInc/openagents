/**
 * MCP `stdio` and Streamable `http` JSON-RPC 2.0 transport connections, error classes,
 * and resource/prompt payload decoders for `mcp/client.ts` (`#14929` `PLG-02`).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import {
  readScopedMcpServersFile,
  type DiscoveredLocalMcpServer
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import { MCP_SESSION_ID_HEADER } from "@openagentsinc/agent/mcp/mcpGatewayHelpers.ts"
import type {
  McpGetPromptResult,
  McpPromptArgumentSchema,
  McpPromptMessage,
  McpPromptSchema,
  McpReadResourceResult,
  McpResourceContentItem,
  McpResourceSchema,
  McpResourceTemplateSchema
} from "@openagentsinc/agent/mcp/mcpTypes.ts"
import {
  DuplicateJsonKeyWireError,
  scanMcpWireStreamPayload
} from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import { PLUGIN_ACCOUNT_SWITCH_HEADERS } from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import type { SecretVault } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import type {
  PluginGrantRecord,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Schema from "effect/Schema"
import { scrubSubprocessEnv } from "../runtime/secretScrub.ts"
import { resolvePsionicConfigDir } from "../runtime/settings/envAndLayerPaths.ts"
import {
  computeBackoffDelayMs,
  decodeGuardedJsonRpcFrame,
  encodeGuardedJsonRpcFrame,
  isJsonArray,
  isJsonObject,
  sleepMs,
  spillMcpResourceBlobToDisk,
  trimAsciiLineBytes,
  type JsonObject,
  type JsonRpcMessage
} from "./clientHelpers.ts"

export const MCP_PROTOCOL_VERSION = "2024-11-05"
export const DEFAULT_MCP_TIMEOUT_MS = 15_000
export const DEFAULT_MCP_AUTO_BACKGROUND_MS = 120_000
export const MAX_MCP_OUTPUT_CHARS = 8_000
export const DEFAULT_MAX_INLINE_RESOURCE_TEXT_BYTES = 32_768
export const DEFAULT_MAX_INLINE_RESOURCE_BLOB_BYTES = 4_096
export const MAX_PAGINATION_PAGES = 20
export const DEFAULT_RETRY_BASE_DELAY_MS = 200
export const DEFAULT_MAX_RECONNECT_ATTEMPTS = 2

const MAX_STDERR_CHARS = 4_096
const DEFAULT_HTTP_MAX_RETRIES = 2
const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504])

export interface McpHttpUnauthorizedErrorProps {
  readonly wwwAuthenticate: string | null
  readonly body: string
  readonly message?: string | undefined
}

class McpHttpUnauthorizedErrorBase extends Schema.TaggedError<McpHttpUnauthorizedErrorBase>()(
  "McpHttpUnauthorizedError",
  {
    status: Schema.Literal(401),
    wwwAuthenticate: Schema.NullOr(Schema.String),
    body: Schema.String,
    message: Schema.String
  }
) {}
export type McpHttpUnauthorizedError = McpHttpUnauthorizedErrorBase
export interface McpHttpUnauthorizedErrorConstructor {
  new (wwwAuthenticate: string | null, body: string): McpHttpUnauthorizedErrorBase
  new (props: McpHttpUnauthorizedErrorProps): McpHttpUnauthorizedErrorBase
}
export const McpHttpUnauthorizedError = new Proxy(McpHttpUnauthorizedErrorBase, {
  construct(Target, args, newTarget) {
    if (args.length === 1 && typeof args[0] === "object" && args[0] !== null) {
      const p = args[0] as McpHttpUnauthorizedErrorProps
      const hint = p.wwwAuthenticate ? ` (${p.wwwAuthenticate.slice(0, 160)})` : ""
      return Reflect.construct(
        Target,
        [
          {
            status: 401,
            wwwAuthenticate: p.wwwAuthenticate,
            body: p.body,
            message: p.message ?? `MCP HTTP 401 Unauthorized${hint}: ${p.body.slice(0, 200)}`
          }
        ],
        newTarget
      )
    }
    if (typeof args[0] === "object" && args[0] !== null)
      return Reflect.construct(Target, args, newTarget)
    const wwwAuth = (args[0] as string | null | undefined) ?? null
    const body = (args[1] as string | undefined) ?? ""
    const hint = wwwAuth ? ` (${wwwAuth.slice(0, 160)})` : ""
    return Reflect.construct(
      Target,
      [
        {
          status: 401,
          wwwAuthenticate: wwwAuth,
          body,
          message: `MCP HTTP 401 Unauthorized${hint}: ${body.slice(0, 200)}`
        }
      ],
      newTarget
    )
  }
}) as typeof McpHttpUnauthorizedErrorBase & McpHttpUnauthorizedErrorConstructor

export class McpPluginQuarantinedError extends Schema.TaggedError<McpPluginQuarantinedError>()(
  "McpPluginQuarantinedError",
  {
    pluginId: Schema.String,
    capabilityId: Schema.String,
    capabilityKey: Schema.String,
    message: Schema.String
  }
) {}

export interface PluginMcpServerRegistration {
  readonly pluginId: string
  readonly capabilityId: string
  readonly snapshot?: ResolvedPluginSnapshot | undefined
  readonly grant?: PluginGrantRecord | undefined
  readonly spec: DiscoveredLocalMcpServer
  readonly loopbackBearerToken?: string | undefined
  readonly accountProfile?: string | undefined
}

export type McpServerRequestHandler = (
  method: string,
  params: JsonObject | undefined
) => Promise<Schema.Json | undefined>

export interface McpTransportConnection {
  request(method: string, params?: JsonObject, timeoutMs?: number): Promise<Schema.Json | undefined>
  notify(method: string, params?: JsonObject): Promise<void>
  isClosed(): boolean
  close(): void
}

export class StdioMcpConnection implements McpTransportConnection {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly onServerRequest?: McpServerRequestHandler | undefined
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (val: Schema.Json | undefined) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  private nextId = 1
  private rawBuffer: Buffer = Buffer.alloc(0)
  private stderrTail = ""
  private closed = false

  constructor(
    command: string,
    args: ReadonlyArray<string>,
    extraEnvPairs: ReadonlyArray<readonly [string, string]>,
    cwd: string,
    envOptions?: {
      readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined
      readonly scrubEnv?: boolean | undefined
      readonly envAllowlist?: ReadonlyArray<string> | undefined
      readonly secretVault?: SecretVault | undefined
      readonly onServerRequest?: McpServerRequestHandler | undefined
    }
  ) {
    this.onServerRequest = envOptions?.onServerRequest
    const explicitEnv: Record<string, string> = {}
    for (const [k, v] of extraEnvPairs) explicitEnv[k] = v
    const childEnv: NodeJS.ProcessEnv = scrubSubprocessEnv(envOptions?.baseEnv ?? process.env, {
      scrubEnv: envOptions?.scrubEnv !== false,
      envAllowlist: envOptions?.envAllowlist,
      extraEnv: explicitEnv
    })
    const vault = envOptions?.secretVault
    if (vault && !vault.isDisposed()) {
      for (const [k, placeholder] of Object.entries(vault.buildPlaceholderEnv())) {
        if (childEnv[k] === undefined) childEnv[k] = placeholder
      }
      const scrubEntries = vault.getScrubEntries()
      for (const [envKey, envVal] of Object.entries(childEnv)) {
        if (typeof envVal !== "string" || envVal.length === 0) continue
        let nextVal = envVal
        for (const item of scrubEntries) {
          if (item.secretValue.length > 0 && nextVal.includes(item.secretValue)) {
            nextVal = nextVal.split(item.secretValue).join(item.placeholder)
          }
        }
        if (nextVal !== envVal) childEnv[envKey] = nextVal
      }
    }
    this.child = spawn(command, [...args], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] })
    this.child.stdout.on("data", (chunk: Buffer | Uint8Array | string) => {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : chunk instanceof Uint8Array
          ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
          : Buffer.from(chunk, "utf8")
      this.rawBuffer = this.rawBuffer.byteLength === 0 ? buf : Buffer.concat([this.rawBuffer, buf])
      this.drainBuffer()
    })
    this.child.stderr.setEncoding("utf8")
    this.child.stderr.on("data", (chunk: string) => {
      const combined = this.stderrTail + chunk
      this.stderrTail =
        combined.length > MAX_STDERR_CHARS
          ? combined.slice(combined.length - MAX_STDERR_CHARS)
          : combined
    })
    this.child.on("error", (err) =>
      this.failAll(new Error(`MCP stdio spawn failed: ${err.message}`))
    )
    this.child.on("exit", (code) => {
      const tail = this.stderrTail.trim()
      this.failAll(
        new Error(
          `MCP stdio server exited (code ${code ?? "null"})${tail.length > 0 ? ` — stderr: ${tail.slice(-240)}` : ""}`
        )
      )
    })
  }

  getStderrTail(): string {
    return this.stderrTail
  }
  isClosed(): boolean {
    return this.closed
  }

  private writeJsonLine(payload: unknown): void {
    if (!this.closed) {
      try {
        this.child.stdin.write(`${encodeGuardedJsonRpcFrame(payload)}\n`)
      } catch {
        /* write-after-close */
      }
    }
  }

  private drainBuffer(): void {
    let idx = this.rawBuffer.indexOf(0x0a)
    while (idx !== -1) {
      const lineBytes = trimAsciiLineBytes(this.rawBuffer.subarray(0, idx))
      this.rawBuffer = Buffer.from(this.rawBuffer.subarray(idx + 1))
      if (lineBytes.byteLength > 0) this.handleLine(lineBytes)
      idx = this.rawBuffer.indexOf(0x0a)
    }
  }

  private handleLine(lineBytes: Uint8Array): void {
    let parsed: JsonRpcMessage | undefined
    try {
      parsed = decodeGuardedJsonRpcFrame(lineBytes)
    } catch (err) {
      if (
        err instanceof DuplicateJsonKeyWireError &&
        (err.reason === "duplicate_key" ||
          err.reason === "max_depth_exceeded" ||
          err.reason === "lone_surrogate" ||
          err.reason === "invalid_utf8")
      ) {
        const asciiLine = Buffer.from(
          lineBytes.buffer,
          lineBytes.byteOffset,
          lineBytes.byteLength
        ).toString("latin1")
        const idMatch = /"id"\s*:\s*(\d+)/.exec(asciiLine)
        const matchedId = idMatch ? Number.parseInt(idMatch[1]!, 10) : undefined
        if (matchedId !== undefined && this.pending.has(matchedId)) {
          const waiter = this.pending.get(matchedId)!
          clearTimeout(waiter.timer)
          this.pending.delete(matchedId)
          waiter.reject(err)
        } else {
          this.failAll(err)
        }
      }
      return
    }
    if (!parsed) return
    if (typeof parsed.method === "string" && parsed.id !== undefined && parsed.id !== null) {
      void this.handleServerRequest(
        parsed.id,
        parsed.method,
        isJsonObject(parsed.params) ? parsed.params : undefined
      )
      return
    }
    if (typeof parsed.id !== "number") return
    const waiter = this.pending.get(parsed.id)
    if (!waiter) return
    clearTimeout(waiter.timer)
    this.pending.delete(parsed.id)
    if (parsed.error)
      waiter.reject(new Error(parsed.error.message ?? `MCP error ${parsed.error.code ?? -1}`))
    else waiter.resolve(parsed.result)
  }

  private async handleServerRequest(
    id: number | string,
    method: string,
    params: JsonObject | undefined
  ): Promise<void> {
    if (method === "ping") {
      this.writeJsonLine({ jsonrpc: "2.0", id, result: {} })
      return
    }
    if (!this.onServerRequest) {
      this.writeJsonLine({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method '${method}' not handled by client` }
      })
      return
    }
    try {
      this.writeJsonLine({
        jsonrpc: "2.0",
        id,
        result: (await this.onServerRequest(method, params)) ?? {}
      })
    } catch (err) {
      this.writeJsonLine({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) }
      })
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
    if (this.closed) return Promise.reject(new Error("MCP stdio connection is closed"))
    const id = this.nextId++
    const payload =
      params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }
    let verifiedLine: string
    try {
      verifiedLine = encodeGuardedJsonRpcFrame(payload)
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)))
    }
    return new Promise<Schema.Json | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child.stdin.write(`${verifiedLine}\n`)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async notify(method: string, params?: JsonObject): Promise<void> {
    if (!this.closed)
      this.writeJsonLine(
        params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method }
      )
  }

  close(): void {
    this.closed = true
    this.failAll(new Error("MCP connection closed"))
    try {
      this.child.stdin.end()
    } catch {
      /* Ignore */
    }
    try {
      this.child.kill("SIGTERM")
      this.child.unref()
    } catch {
      /* Already exited */
    }
  }
}

export interface HttpMcpConnectionOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly getBearerToken?: (() => Promise<string | undefined>) | undefined
  readonly getDynamicHeaders?: (() => Readonly<Record<string, string>> | undefined) | undefined
  readonly accountProfile?: string | (() => string | undefined) | undefined
  readonly accountHeaderName?: (typeof PLUGIN_ACCOUNT_SWITCH_HEADERS)[number] | undefined
  readonly onUnauthorized?:
    | ((wwwAuthenticate: string | null) => Promise<string | undefined>)
    | undefined
  readonly scrubText?: ((raw: string) => string) | undefined
  readonly maxRetries?: number | undefined
  readonly retryBaseDelayMs?: number | undefined
  readonly onServerRequest?: McpServerRequestHandler | undefined
}

export class HttpMcpConnection implements McpTransportConnection {
  private readonly url: string
  private readonly headerPairs: ReadonlyArray<readonly [string, string]>
  private readonly fetchImpl: typeof fetch
  private readonly getBearerToken?: (() => Promise<string | undefined>) | undefined
  private readonly getDynamicHeaders?:
    | (() => Readonly<Record<string, string>> | undefined)
    | undefined
  private accountProfile?: string | (() => string | undefined) | undefined
  private readonly accountHeaderName: string
  private readonly onUnauthorized?:
    | ((wwwAuthenticate: string | null) => Promise<string | undefined>)
    | undefined
  private readonly scrubText?: ((raw: string) => string) | undefined
  private readonly onServerRequest?: McpServerRequestHandler | undefined
  private readonly maxRetries: number
  private readonly retryBaseDelayMs: number
  private sessionId: string | undefined
  private nextId = 1
  private closed = false

  constructor(
    url: string,
    headerPairs: ReadonlyArray<readonly [string, string]>,
    fetchImplOrOptions: typeof fetch | HttpMcpConnectionOptions = fetch
  ) {
    this.url = url
    this.headerPairs = headerPairs
    if (typeof fetchImplOrOptions === "function") {
      this.fetchImpl = fetchImplOrOptions
      this.accountHeaderName = PLUGIN_ACCOUNT_SWITCH_HEADERS[0]
      this.maxRetries = DEFAULT_HTTP_MAX_RETRIES
      this.retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS
    } else {
      this.fetchImpl = fetchImplOrOptions.fetchImpl ?? fetch
      this.getBearerToken = fetchImplOrOptions.getBearerToken
      this.getDynamicHeaders = fetchImplOrOptions.getDynamicHeaders
      this.accountProfile = fetchImplOrOptions.accountProfile
      this.accountHeaderName =
        fetchImplOrOptions.accountHeaderName ?? PLUGIN_ACCOUNT_SWITCH_HEADERS[0]
      this.onUnauthorized = fetchImplOrOptions.onUnauthorized
      this.scrubText = fetchImplOrOptions.scrubText
      this.onServerRequest = fetchImplOrOptions.onServerRequest
      this.maxRetries = Math.max(0, fetchImplOrOptions.maxRetries ?? DEFAULT_HTTP_MAX_RETRIES)
      this.retryBaseDelayMs = Math.max(
        0,
        fetchImplOrOptions.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
      )
    }
  }

  getUrl(): string {
    return this.url
  }
  setAccountProfile(profileId: string | undefined): void {
    this.accountProfile = profileId
  }
  getAccountProfile(): string | undefined {
    return typeof this.accountProfile === "function" ? this.accountProfile() : this.accountProfile
  }
  isClosed(): boolean {
    return this.closed
  }

  inspectActiveHeaders(): Readonly<Record<string, string>> {
    const out: Record<string, string> = {}
    this.buildHeaders().forEach((val, key) => {
      out[key] = val
    })
    return out
  }

  private buildHeaders(bearerToken?: string): Headers {
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream"
    })
    let hasExplicitAuth = false
    for (const [k, v] of this.headerPairs) {
      headers.set(k, v)
      if (k.toLowerCase() === "authorization") hasExplicitAuth = true
    }
    const dynamic = this.getDynamicHeaders?.()
    if (dynamic) {
      for (const [k, v] of Object.entries(dynamic)) {
        headers.set(k, v)
        if (k.toLowerCase() === "authorization") hasExplicitAuth = true
      }
    }
    const profile = this.getAccountProfile()?.trim()
    if (profile && profile.length > 0) headers.set(this.accountHeaderName, profile)
    if (!hasExplicitAuth && bearerToken && bearerToken.trim().length > 0)
      headers.set("authorization", `Bearer ${bearerToken.trim()}`)
    if (this.sessionId) headers.set(MCP_SESSION_ID_HEADER, this.sessionId)
    return headers
  }

  async sendRawJsonFrame(
    rawFrame: string | Uint8Array,
    timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS
  ): Promise<Schema.Json | undefined> {
    if (this.closed) throw new Error("MCP HTTP connection is closed")
    return this.dispatchVerifiedHttpBody("raw", encodeGuardedJsonRpcFrame(rawFrame), timeoutMs)
  }

  async request(
    method: string,
    params?: JsonObject,
    timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS
  ): Promise<Schema.Json | undefined> {
    if (this.closed) throw new Error("MCP HTTP connection is closed")
    const id = this.nextId++
    const payload =
      params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }
    return this.dispatchVerifiedHttpBody(method, encodeGuardedJsonRpcFrame(payload), timeoutMs)
  }

  private async dispatchVerifiedHttpBody(
    method: string,
    verifiedBody: string,
    timeoutMs: number
  ): Promise<Schema.Json | undefined> {
    let bearerToken = await this.getBearerToken?.()
    let retriedAuth = false
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let res: Response
      try {
        res = await this.fetchImpl(this.url, {
          method: "POST",
          headers: this.buildHeaders(bearerToken),
          body: verifiedBody,
          signal: AbortSignal.timeout(timeoutMs)
        })
      } catch (err) {
        if (attempt < this.maxRetries && !this.closed) {
          await sleepMs(computeBackoffDelayMs(attempt, this.retryBaseDelayMs))
          continue
        }
        throw err instanceof Error ? err : new Error(String(err))
      }
      const nextSession = res.headers.get(MCP_SESSION_ID_HEADER)
      if (nextSession) this.sessionId = nextSession

      if (res.status === 401) {
        const wwwAuth = res.headers.get("www-authenticate")
        const errBody = await res.text()
        if (!retriedAuth && this.onUnauthorized) {
          retriedAuth = true
          const refreshed = await this.onUnauthorized(wwwAuth)
          if (refreshed && refreshed.trim().length > 0) {
            bearerToken = refreshed.trim()
            attempt -= 1
            continue
          }
        }
        const safeWwwAuth =
          wwwAuth !== null ? (this.scrubText ? this.scrubText(wwwAuth) : wwwAuth) : null
        const safeErrBody = this.scrubText ? this.scrubText(errBody) : errBody
        throw new McpHttpUnauthorizedError(safeWwwAuth, safeErrBody)
      }
      if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < this.maxRetries && !this.closed) {
        await res.text().catch(() => "")
        await sleepMs(computeBackoffDelayMs(attempt, this.retryBaseDelayMs))
        continue
      }
      if (!res.ok) {
        const rawErr = await res.text()
        const safeErr = (this.scrubText ? this.scrubText(rawErr) : rawErr).slice(0, 200)
        throw new Error(`MCP HTTP ${res.status}: ${safeErr}`)
      }

      const ct = res.headers.get("content-type") ?? ""
      const rawWire: string | Uint8Array =
        typeof res.arrayBuffer === "function"
          ? new Uint8Array(await res.arrayBuffer())
          : await res.text()
      let parsed: JsonRpcMessage | undefined
      if (ct.includes("text/event-stream")) {
        for (const report of scanMcpWireStreamPayload(rawWire, { allowEmpty: true })) {
          const msg = decodeGuardedJsonRpcFrame(report.decodedText)
          if (!msg) continue
          if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
            await this.respondToServerRequest(
              msg.id,
              msg.method,
              isJsonObject(msg.params) ? msg.params : undefined,
              bearerToken
            )
            continue
          }
          parsed = msg
        }
      } else {
        const isEmpty =
          typeof rawWire === "string" ? rawWire.trim().length === 0 : rawWire.byteLength === 0
        if (!isEmpty) parsed = decodeGuardedJsonRpcFrame(rawWire)
      }
      if (!parsed) throw new Error(`MCP HTTP returned empty response for '${method}'`)
      if (parsed.error)
        throw new Error(parsed.error.message ?? `MCP error ${parsed.error.code ?? -1}`)
      return parsed.result
    }
    throw new Error(`MCP HTTP request '${method}' exhausted retries`)
  }

  private async respondToServerRequest(
    id: number | string,
    method: string,
    params: JsonObject | undefined,
    bearerToken?: string
  ): Promise<void> {
    let responsePayload: Record<string, unknown>
    if (method === "ping") responsePayload = { jsonrpc: "2.0", id, result: {} }
    else if (!this.onServerRequest)
      responsePayload = {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method '${method}' not handled by client` }
      }
    else {
      try {
        responsePayload = {
          jsonrpc: "2.0",
          id,
          result: (await this.onServerRequest(method, params)) ?? {}
        }
      } catch (err) {
        responsePayload = {
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: err instanceof Error ? err.message : String(err) }
        }
      }
    }
    try {
      await this.fetchImpl(this.url, {
        method: "POST",
        headers: this.buildHeaders(bearerToken),
        body: encodeGuardedJsonRpcFrame(responsePayload),
        signal: AbortSignal.timeout(5_000)
      })
    } catch {
      /* Best-effort inline SSE reply */
    }
  }

  async notify(method: string, params?: JsonObject): Promise<void> {
    if (this.closed) return
    const payload =
      params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method }
    try {
      const bearerToken = await this.getBearerToken?.()
      await this.fetchImpl(this.url, {
        method: "POST",
        headers: this.buildHeaders(bearerToken),
        body: encodeGuardedJsonRpcFrame(payload),
        signal: AbortSignal.timeout(5_000)
      })
    } catch {
      /* Best-effort notification */
    }
  }

  close(): void {
    this.closed = true
    this.sessionId = undefined
  }
}

export function readLocalScopeMcpConfig(
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<DiscoveredLocalMcpServer> {
  const overrideDir = env["PSIONIC_CONFIG_DIR"]?.trim()
  const filePath =
    overrideDir && overrideDir.length > 0
      ? path.join(path.resolve(overrideDir), "mcp.local.json")
      : path.join(cwd, ".psionic", "mcp.local.json")
  const displayPath =
    overrideDir && overrideDir.length > 0 ? filePath : ".psionic/mcp.local.json"
  return readScopedMcpServersFile({
    filePath,
    displayPath,
    keyPrefix: "psionic-local"
  })
}

export function readPsionicMcpConfig(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<DiscoveredLocalMcpServer> {
  const configDir = resolvePsionicConfigDir({ homeDir, env })
  const overrideDir = env["PSIONIC_CONFIG_DIR"]?.trim()
  const filePath = path.join(configDir, "mcp.json")
  const displayPath =
    overrideDir && overrideDir.length > 0 ? filePath : "~/.openagents/psionic-code/mcp.json"
  return readScopedMcpServersFile({
    filePath,
    displayPath,
    keyPrefix: "psionic"
  })
}

export function isTransientTransportError(error: unknown): boolean {
  if (
    error instanceof McpHttpUnauthorizedError ||
    error instanceof DuplicateJsonKeyWireError ||
    error instanceof McpPluginQuarantinedError
  )
    return false
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return (
    msg.includes("connection is closed") ||
    msg.includes("stdio server exited") ||
    msg.includes("econnreset") ||
    msg.includes("epipe") ||
    msg.includes("fetch failed") ||
    msg.includes("mcp http 502") ||
    msg.includes("mcp http 503") ||
    msg.includes("mcp http 504") ||
    msg.includes("mcp http 429")
  )
}

export function mapMcpResourceListItem(
  serverName: string,
  item: JsonObject
): McpResourceSchema | undefined {
  return typeof item.uri === "string"
    ? {
        serverName,
        uri: item.uri,
        name: typeof item.name === "string" && item.name.length > 0 ? item.name : item.uri,
        ...(typeof item.description === "string" ? { description: item.description } : {}),
        ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {}),
        ...(typeof item.size === "number" && Number.isFinite(item.size) ? { size: item.size } : {})
      }
    : undefined
}

export function mapMcpResourceTemplateListItem(
  serverName: string,
  item: JsonObject
): McpResourceTemplateSchema | undefined {
  return typeof item.uriTemplate === "string"
    ? {
        serverName,
        uriTemplate: item.uriTemplate,
        name: typeof item.name === "string" && item.name.length > 0 ? item.name : item.uriTemplate,
        ...(typeof item.description === "string" ? { description: item.description } : {}),
        ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {})
      }
    : undefined
}

export function mapMcpPromptListItem(
  serverName: string,
  item: JsonObject
): McpPromptSchema | undefined {
  if (typeof item.name !== "string") return undefined
  const argsList: Array<McpPromptArgumentSchema> = []
  if (isJsonArray(item.arguments)) {
    for (const rawArg of item.arguments) {
      if (!isJsonObject(rawArg) || typeof rawArg.name !== "string") continue
      argsList.push({
        name: rawArg.name,
        ...(typeof rawArg.description === "string" ? { description: rawArg.description } : {}),
        ...(typeof rawArg.required === "boolean" ? { required: rawArg.required } : {})
      })
    }
  }
  return {
    serverName,
    name: item.name,
    ...(typeof item.description === "string" ? { description: item.description } : {}),
    ...(argsList.length > 0 ? { arguments: argsList } : {})
  }
}

export function decodeMcpReadResourceResult(input: {
  readonly serverName: string
  readonly uri: string
  readonly raw: Schema.Json | undefined
  readonly maxInlineTextBytes: number
  readonly maxInlineBlobBytes: number
  readonly spillDir?: string | undefined
}): McpReadResourceResult {
  const { serverName, uri, raw, maxInlineTextBytes, maxInlineBlobBytes, spillDir } = input
  const rawContents = isJsonObject(raw) && isJsonArray(raw.contents) ? raw.contents : []
  const contents: Array<McpResourceContentItem> = []
  for (const entry of rawContents) {
    if (!isJsonObject(entry)) continue
    const itemUri = typeof entry.uri === "string" && entry.uri.length > 0 ? entry.uri : uri
    const mimeType = typeof entry.mimeType === "string" ? entry.mimeType : undefined
    if (typeof entry.blob === "string") {
      const decodedBytes = Buffer.from(entry.blob, "base64")
      if (decodedBytes.byteLength > maxInlineBlobBytes) {
        const spilled = spillMcpResourceBlobToDisk(decodedBytes, {
          serverName,
          uri: itemUri,
          mimeType,
          blobSpillDir: spillDir
        })
        contents.push({
          uri: itemUri,
          kind: "blob",
          ...(mimeType !== undefined ? { mimeType } : {}),
          spilledFilePath: spilled.filePath,
          byteLength: spilled.byteLength,
          sha256: spilled.sha256,
          truncated: true
        })
      } else {
        contents.push({
          uri: itemUri,
          kind: "blob",
          ...(mimeType !== undefined ? { mimeType } : {}),
          blob: entry.blob,
          byteLength: decodedBytes.byteLength
        })
      }
      continue
    }
    const textVal = typeof entry.text === "string" ? entry.text : JSON.stringify(entry)
    const textBytes = Buffer.from(textVal, "utf8")
    if (textBytes.byteLength > maxInlineTextBytes) {
      const spilled = spillMcpResourceBlobToDisk(textBytes, {
        serverName,
        uri: itemUri,
        mimeType: mimeType ?? "text/plain",
        blobSpillDir: spillDir
      })
      const previewChars = Math.min(
        textVal.length,
        Math.max(256, Math.floor(maxInlineTextBytes / 2))
      )
      contents.push({
        uri: itemUri,
        kind: "text",
        ...(mimeType !== undefined ? { mimeType } : {}),
        text: `${textVal.slice(0, previewChars)}\n…[spilled ${spilled.byteLength} bytes to ${spilled.filePath}]`,
        spilledFilePath: spilled.filePath,
        byteLength: spilled.byteLength,
        sha256: spilled.sha256,
        truncated: true
      })
    } else {
      contents.push({
        uri: itemUri,
        kind: "text",
        ...(mimeType !== undefined ? { mimeType } : {}),
        text: textVal,
        byteLength: textBytes.byteLength
      })
    }
  }
  return { serverName, uri, contents }
}

export function decodeMcpGetPromptResult(
  serverName: string,
  promptName: string,
  raw: Schema.Json | undefined
): McpGetPromptResult {
  const description =
    isJsonObject(raw) && typeof raw.description === "string" ? raw.description : undefined
  const rawMessages = isJsonObject(raw) && isJsonArray(raw.messages) ? raw.messages : []
  const messages: Array<McpPromptMessage> = []
  for (const entry of rawMessages) {
    if (!isJsonObject(entry)) continue
    const role = entry.role === "assistant" ? "assistant" : "user"
    const rc = entry.content
    const text =
      typeof rc === "string"
        ? rc
        : isJsonObject(rc)
          ? typeof rc.text === "string"
            ? rc.text
            : rc.type === "resource" &&
                isJsonObject(rc.resource) &&
                typeof rc.resource.text === "string"
              ? rc.resource.text
              : JSON.stringify(rc)
          : rc !== undefined
            ? JSON.stringify(rc)
            : ""
    messages.push({ role, content: text, ...(rc !== undefined ? { rawContent: rc } : {}) })
  }
  return {
    serverName,
    promptName,
    ...(description !== undefined ? { description } : {}),
    messages
  }
}
