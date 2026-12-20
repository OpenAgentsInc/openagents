/**
 * Layer 3 — Real MCP JSON-RPC 2.0 client & manager supporting `stdio` child-process and Streamable
 * `http` transports, pre-`JSON.parse` raw-byte duplicate-key wire guards (`#14929` `PLG-02`),
 * quarantined `stdio` plugin MCP refusal, `LastHopCredentialProxy` `/mcp/up/<plugin>` multi-account
 * profile routing (`personal` / `work`), URL/Base64/Hex `isError` secret scrubbing, and OAuth 2.1 PKCE.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import crypto from "node:crypto"
import os from "node:os"
import path from "node:path"
import {
  convertMcpInputSchema, discoverLocalAgentMcpServers, parseMcpToolAnnotations,
  readScopedMcpServersFile, resolveDiscoveredMcpVariables, type DiscoveredLocalMcpServer
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import { MCP_SESSION_ID_HEADER } from "@openagentsinc/agent/mcp/mcpGatewayHelpers.ts"
import type {
  ManagedMcpServerRecord, McpConnectResult, McpElicitationAction, McpElicitationHandler,
  McpElicitationRequest, McpElicitationResponse, McpGetPromptResult, McpPromptArgumentSchema,
  McpPromptMessage, McpPromptSchema, McpReadResourceResult, McpResourceContentItem,
  McpResourceSchema, McpResourceTemplateSchema, McpServerCapabilities, McpServerState,
  McpServerStatus, McpToolAnnotations, McpToolSchema, ReadMcpResourceOptions,
  ScopedMcpGatewayBinding, StoredMcpOAuthGrant
} from "@openagentsinc/agent/mcp/mcpTypes.ts"
import {
  assertMcpWireJsonSafe, DuplicateJsonKeyWireError, parseGuardedMcpJson,
  scanMcpWireJson, scanMcpWireStreamPayload
} from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import { SessionMcpHost } from "@openagentsinc/agent/mcp/sessionMcpHost.ts"
import type { LastHopCredentialProxyHandle, LastHopDnsLookup } from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import { PLUGIN_ACCOUNT_SWITCH_HEADERS, type PluginAccountBrokerShape } from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { scrubMcpOutputAndErrorFrame, type SecretVault } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import type { PluginGrantRecord, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { buildQuarantineMarkerFile } from "../plugins/manifest.ts"
import { isCapabilityQuarantined, listPendingQuarantineMarkerFiles } from "../plugins/quarantine.ts"
import { scrubSubprocessEnv } from "../runtime/secretScrub.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type { WorkspaceTool, WorkspaceToolContext } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  authenticateMcpServerOAuth, collectStoredMcpOAuthSecrets, computeBackoffDelayMs,
  decodeGuardedJsonRpcFrame, deleteStoredMcpOAuthGrant, encodeGuardedJsonRpcFrame,
  extractMcpToolCallText, getStoredMcpOAuthGrant, isJsonArray, isJsonObject,
  isMcpOAuthGrantExpired, mcpOAuthStorePath, normalizeServerKey,
  parseGuardedMcpToolCallArgs, readStoredMcpOAuthStore, refreshMcpOAuthGrant,
  resolveFreshAccessToken, sanitizeToolIdentifier, sleepMs, spillMcpResourceBlobToDisk,
  trimAsciiLineBytes, writeStoredMcpOAuthGrant,
  type AuthenticateMcpOAuthOptions, type JsonObject, type JsonRpcMessage,
  type McpOAuthAuthorizeHandler, type McpOAuthAuthorizeInput, type RefreshMcpOAuthOptions
} from "./clientHelpers.ts"

export {
  assertMcpWireJsonSafe, authenticateMcpServerOAuth, convertMcpInputSchema,
  decodeGuardedJsonRpcFrame, deleteStoredMcpOAuthGrant, DuplicateJsonKeyWireError,
  encodeGuardedJsonRpcFrame, getStoredMcpOAuthGrant, isMcpOAuthGrantExpired,
  mcpOAuthStorePath, parseGuardedMcpJson, parseGuardedMcpToolCallArgs,
  readStoredMcpOAuthStore, refreshMcpOAuthGrant, scanMcpWireJson,
  scanMcpWireStreamPayload, scrubMcpOutputAndErrorFrame, spillMcpResourceBlobToDisk,
  writeStoredMcpOAuthGrant
}
export type {
  AuthenticateMcpOAuthOptions, McpConnectResult, McpElicitationAction, McpElicitationHandler,
  McpElicitationRequest, McpElicitationResponse, McpGetPromptResult, McpOAuthAuthorizeHandler,
  McpOAuthAuthorizeInput, McpPromptArgumentSchema, McpPromptMessage, McpPromptSchema,
  McpReadResourceResult, McpResourceContentItem, McpResourceSchema, McpResourceTemplateSchema,
  McpServerCapabilities, McpServerState, McpServerStatus, McpToolAnnotations, McpToolSchema,
  ReadMcpResourceOptions, RefreshMcpOAuthOptions, StoredMcpOAuthGrant
}

const MCP_PROTOCOL_VERSION = "2024-11-05", DEFAULT_MCP_TIMEOUT_MS = 15_000
export const DEFAULT_MCP_AUTO_BACKGROUND_MS = 120_000
const MAX_MCP_OUTPUT_CHARS = 8_000, DEFAULT_MAX_INLINE_RESOURCE_TEXT_BYTES = 32_768, DEFAULT_MAX_INLINE_RESOURCE_BLOB_BYTES = 4_096
const MAX_PAGINATION_PAGES = 20, MAX_STDERR_CHARS = 4_096, DEFAULT_HTTP_MAX_RETRIES = 2
const DEFAULT_RETRY_BASE_DELAY_MS = 200, DEFAULT_MAX_RECONNECT_ATTEMPTS = 2
const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504])
const resolveEnvPairs = resolveDiscoveredMcpVariables

export interface McpHttpUnauthorizedErrorProps {
  readonly wwwAuthenticate: string | null; readonly body: string; readonly message?: string | undefined
}

class McpHttpUnauthorizedErrorBase extends Schema.TaggedError<McpHttpUnauthorizedErrorBase>()(
  "McpHttpUnauthorizedError",
  { status: Schema.Literal(401), wwwAuthenticate: Schema.NullOr(Schema.String), body: Schema.String, message: Schema.String }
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
      return Reflect.construct(Target, [{ status: 401, wwwAuthenticate: p.wwwAuthenticate, body: p.body, message: p.message ?? `MCP HTTP 401 Unauthorized${hint}: ${p.body.slice(0, 200)}` }], newTarget)
    }
    if (typeof args[0] === "object" && args[0] !== null) return Reflect.construct(Target, args, newTarget)
    const wwwAuth = (args[0] as string | null | undefined) ?? null
    const body = (args[1] as string | undefined) ?? ""
    const hint = wwwAuth ? ` (${wwwAuth.slice(0, 160)})` : ""
    return Reflect.construct(Target, [{ status: 401, wwwAuthenticate: wwwAuth, body, message: `MCP HTTP 401 Unauthorized${hint}: ${body.slice(0, 200)}` }], newTarget)
  }
}) as typeof McpHttpUnauthorizedErrorBase & McpHttpUnauthorizedErrorConstructor

export class McpPluginQuarantinedError extends Schema.TaggedError<McpPluginQuarantinedError>()(
  "McpPluginQuarantinedError",
  { pluginId: Schema.String, capabilityId: Schema.String, capabilityKey: Schema.String, message: Schema.String }
) {}

export interface PluginMcpServerRegistration {
  readonly pluginId: string; readonly capabilityId: string
  readonly snapshot?: ResolvedPluginSnapshot | undefined; readonly grant?: PluginGrantRecord | undefined
  readonly spec: DiscoveredLocalMcpServer
  readonly loopbackBearerToken?: string | undefined; readonly accountProfile?: string | undefined
}

type McpServerRequestHandler = (method: string, params: JsonObject | undefined) => Promise<Schema.Json | undefined>
interface McpTransportConnection {
  request(method: string, params?: JsonObject, timeoutMs?: number): Promise<Schema.Json | undefined>
  notify(method: string, params?: JsonObject): Promise<void>
  isClosed(): boolean
  close(): void
}

class StdioMcpConnection implements McpTransportConnection {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly onServerRequest?: McpServerRequestHandler | undefined
  private readonly pending = new Map<
    number,
    { readonly resolve: (val: Schema.Json | undefined) => void; readonly reject: (err: Error) => void; readonly timer: ReturnType<typeof setTimeout> }
  >()
  private nextId = 1
  private rawBuffer: Buffer = Buffer.alloc(0)
  private stderrTail = ""
  private closed = false

  constructor(
    command: string, args: ReadonlyArray<string>, extraEnvPairs: ReadonlyArray<readonly [string, string]>, cwd: string,
    envOptions?: {
      readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined; readonly scrubEnv?: boolean | undefined
      readonly envAllowlist?: ReadonlyArray<string> | undefined; readonly secretVault?: SecretVault | undefined
      readonly onServerRequest?: McpServerRequestHandler | undefined
    }
  ) {
    this.onServerRequest = envOptions?.onServerRequest
    const explicitEnv: Record<string, string> = {}
    for (const [k, v] of extraEnvPairs) explicitEnv[k] = v
    const childEnv: NodeJS.ProcessEnv = scrubSubprocessEnv(envOptions?.baseEnv ?? process.env, {
      scrubEnv: envOptions?.scrubEnv !== false, envAllowlist: envOptions?.envAllowlist, extraEnv: explicitEnv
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
      this.stderrTail = combined.length > MAX_STDERR_CHARS ? combined.slice(combined.length - MAX_STDERR_CHARS) : combined
    })
    this.child.on("error", (err) => this.failAll(new Error(`MCP stdio spawn failed: ${err.message}`)))
    this.child.on("exit", (code) => {
      const tail = this.stderrTail.trim()
      this.failAll(new Error(`MCP stdio server exited (code ${code ?? "null"})${tail.length > 0 ? ` — stderr: ${tail.slice(-240)}` : ""}`))
    })
  }

  getStderrTail(): string { return this.stderrTail }
  isClosed(): boolean { return this.closed }

  private writeJsonLine(payload: unknown): void {
    if (!this.closed) { try { this.child.stdin.write(`${encodeGuardedJsonRpcFrame(payload)}\n`) } catch { /* write-after-close */ } }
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
    try { parsed = decodeGuardedJsonRpcFrame(lineBytes) }
    catch (err) {
      if (
        err instanceof DuplicateJsonKeyWireError &&
        (err.reason === "duplicate_key" || err.reason === "max_depth_exceeded" || err.reason === "lone_surrogate" || err.reason === "invalid_utf8")
      ) {
        const asciiLine = Buffer.from(lineBytes.buffer, lineBytes.byteOffset, lineBytes.byteLength).toString("latin1")
        const idMatch = /"id"\s*:\s*(\d+)/.exec(asciiLine)
        const matchedId = idMatch ? Number.parseInt(idMatch[1]!, 10) : undefined
        if (matchedId !== undefined && this.pending.has(matchedId)) {
          const waiter = this.pending.get(matchedId)!
          clearTimeout(waiter.timer); this.pending.delete(matchedId); waiter.reject(err)
        } else { this.failAll(err) }
      }
      return
    }
    if (!parsed) return
    if (typeof parsed.method === "string" && parsed.id !== undefined && parsed.id !== null) {
      void this.handleServerRequest(parsed.id, parsed.method, isJsonObject(parsed.params) ? parsed.params : undefined)
      return
    }
    if (typeof parsed.id !== "number") return
    const waiter = this.pending.get(parsed.id)
    if (!waiter) return
    clearTimeout(waiter.timer); this.pending.delete(parsed.id)
    if (parsed.error) waiter.reject(new Error(parsed.error.message ?? `MCP error ${parsed.error.code ?? -1}`))
    else waiter.resolve(parsed.result)
  }

  private async handleServerRequest(id: number | string, method: string, params: JsonObject | undefined): Promise<void> {
    if (method === "ping") { this.writeJsonLine({ jsonrpc: "2.0", id, result: {} }); return }
    if (!this.onServerRequest) {
      this.writeJsonLine({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method '${method}' not handled by client` } })
      return
    }
    try { this.writeJsonLine({ jsonrpc: "2.0", id, result: (await this.onServerRequest(method, params)) ?? {} }) }
    catch (err) { this.writeJsonLine({ jsonrpc: "2.0", id, error: { code: -32000, message: err instanceof Error ? err.message : String(err) } }) }
  }

  private failAll(error: Error): void {
    this.closed = true
    for (const [id, waiter] of this.pending) { clearTimeout(waiter.timer); waiter.reject(error); this.pending.delete(id) }
  }

  request(method: string, params?: JsonObject, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<Schema.Json | undefined> {
    if (this.closed) return Promise.reject(new Error("MCP stdio connection is closed"))
    const id = this.nextId++
    const payload = params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }
    let verifiedLine: string
    try { verifiedLine = encodeGuardedJsonRpcFrame(payload) }
    catch (err) { return Promise.reject(err instanceof Error ? err : new Error(String(err))) }
    return new Promise<Schema.Json | undefined>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms`)) }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.child.stdin.write(`${verifiedLine}\n`) }
      catch (err) { clearTimeout(timer); this.pending.delete(id); reject(err instanceof Error ? err : new Error(String(err))) }
    })
  }

  async notify(method: string, params?: JsonObject): Promise<void> {
    if (!this.closed) this.writeJsonLine(params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method })
  }

  close(): void {
    this.closed = true
    this.failAll(new Error("MCP connection closed"))
    try { this.child.stdin.end() } catch { /* Ignore */ }
    try { this.child.kill("SIGTERM"); this.child.unref() } catch { /* Already exited */ }
  }
}

export interface HttpMcpConnectionOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly getBearerToken?: (() => Promise<string | undefined>) | undefined
  readonly getDynamicHeaders?: (() => Readonly<Record<string, string>> | undefined) | undefined
  readonly accountProfile?: string | (() => string | undefined) | undefined
  readonly accountHeaderName?: (typeof PLUGIN_ACCOUNT_SWITCH_HEADERS)[number] | undefined
  readonly onUnauthorized?: ((wwwAuthenticate: string | null) => Promise<string | undefined>) | undefined
  readonly scrubText?: ((raw: string) => string) | undefined
  readonly maxRetries?: number | undefined; readonly retryBaseDelayMs?: number | undefined
  readonly onServerRequest?: McpServerRequestHandler | undefined
}

export class HttpMcpConnection implements McpTransportConnection {
  private readonly url: string; private readonly headerPairs: ReadonlyArray<readonly [string, string]>
  private readonly fetchImpl: typeof fetch; private readonly getBearerToken?: (() => Promise<string | undefined>) | undefined
  private readonly getDynamicHeaders?: (() => Readonly<Record<string, string>> | undefined) | undefined
  private accountProfile?: string | (() => string | undefined) | undefined; private readonly accountHeaderName: string
  private readonly onUnauthorized?: ((wwwAuthenticate: string | null) => Promise<string | undefined>) | undefined
  private readonly scrubText?: ((raw: string) => string) | undefined
  private readonly onServerRequest?: McpServerRequestHandler | undefined
  private readonly maxRetries: number; private readonly retryBaseDelayMs: number
  private sessionId: string | undefined; private nextId = 1; private closed = false

  constructor(url: string, headerPairs: ReadonlyArray<readonly [string, string]>, fetchImplOrOptions: typeof fetch | HttpMcpConnectionOptions = fetch) {
    this.url = url; this.headerPairs = headerPairs
    if (typeof fetchImplOrOptions === "function") {
      this.fetchImpl = fetchImplOrOptions
      this.accountHeaderName = PLUGIN_ACCOUNT_SWITCH_HEADERS[0]
      this.maxRetries = DEFAULT_HTTP_MAX_RETRIES; this.retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS
    } else {
      this.fetchImpl = fetchImplOrOptions.fetchImpl ?? fetch
      this.getBearerToken = fetchImplOrOptions.getBearerToken; this.getDynamicHeaders = fetchImplOrOptions.getDynamicHeaders
      this.accountProfile = fetchImplOrOptions.accountProfile
      this.accountHeaderName = fetchImplOrOptions.accountHeaderName ?? PLUGIN_ACCOUNT_SWITCH_HEADERS[0]
      this.onUnauthorized = fetchImplOrOptions.onUnauthorized; this.scrubText = fetchImplOrOptions.scrubText
      this.onServerRequest = fetchImplOrOptions.onServerRequest
      this.maxRetries = Math.max(0, fetchImplOrOptions.maxRetries ?? DEFAULT_HTTP_MAX_RETRIES)
      this.retryBaseDelayMs = Math.max(0, fetchImplOrOptions.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
    }
  }

  getUrl(): string { return this.url }
  setAccountProfile(profileId: string | undefined): void { this.accountProfile = profileId }
  getAccountProfile(): string | undefined { return typeof this.accountProfile === "function" ? this.accountProfile() : this.accountProfile }
  isClosed(): boolean { return this.closed }

  inspectActiveHeaders(): Readonly<Record<string, string>> {
    const out: Record<string, string> = {}
    this.buildHeaders().forEach((val, key) => { out[key] = val })
    return out
  }

  private buildHeaders(bearerToken?: string): Headers {
    const headers = new Headers({ "content-type": "application/json", accept: "application/json, text/event-stream" })
    let hasExplicitAuth = false
    for (const [k, v] of this.headerPairs) {
      headers.set(k, v); if (k.toLowerCase() === "authorization") hasExplicitAuth = true
    }
    const dynamic = this.getDynamicHeaders?.()
    if (dynamic) {
      for (const [k, v] of Object.entries(dynamic)) {
        headers.set(k, v); if (k.toLowerCase() === "authorization") hasExplicitAuth = true
      }
    }
    const profile = this.getAccountProfile()?.trim()
    if (profile && profile.length > 0) headers.set(this.accountHeaderName, profile)
    if (!hasExplicitAuth && bearerToken && bearerToken.trim().length > 0) headers.set("authorization", `Bearer ${bearerToken.trim()}`)
    if (this.sessionId) headers.set(MCP_SESSION_ID_HEADER, this.sessionId)
    return headers
  }

  async sendRawJsonFrame(rawFrame: string | Uint8Array, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<Schema.Json | undefined> {
    if (this.closed) throw new Error("MCP HTTP connection is closed")
    return this.dispatchVerifiedHttpBody("raw", encodeGuardedJsonRpcFrame(rawFrame), timeoutMs)
  }

  async request(method: string, params?: JsonObject, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<Schema.Json | undefined> {
    if (this.closed) throw new Error("MCP HTTP connection is closed")
    const id = this.nextId++
    const payload = params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }
    return this.dispatchVerifiedHttpBody(method, encodeGuardedJsonRpcFrame(payload), timeoutMs)
  }

  private async dispatchVerifiedHttpBody(method: string, verifiedBody: string, timeoutMs: number): Promise<Schema.Json | undefined> {
    let bearerToken = await this.getBearerToken?.()
    let retriedAuth = false
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let res: Response
      try {
        res = await this.fetchImpl(this.url, {
          method: "POST", headers: this.buildHeaders(bearerToken), body: verifiedBody, signal: AbortSignal.timeout(timeoutMs)
        })
      } catch (err) {
        if (attempt < this.maxRetries && !this.closed) { await sleepMs(computeBackoffDelayMs(attempt, this.retryBaseDelayMs)); continue }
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
          if (refreshed && refreshed.trim().length > 0) { bearerToken = refreshed.trim(); attempt -= 1; continue }
        }
        const safeWwwAuth = wwwAuth !== null ? (this.scrubText ? this.scrubText(wwwAuth) : wwwAuth) : null
        const safeErrBody = this.scrubText ? this.scrubText(errBody) : errBody
        throw new McpHttpUnauthorizedError(safeWwwAuth, safeErrBody)
      }
      if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < this.maxRetries && !this.closed) {
        await res.text().catch(() => ""); await sleepMs(computeBackoffDelayMs(attempt, this.retryBaseDelayMs)); continue
      }
      if (!res.ok) {
        const rawErr = await res.text()
        const safeErr = (this.scrubText ? this.scrubText(rawErr) : rawErr).slice(0, 200)
        throw new Error(`MCP HTTP ${res.status}: ${safeErr}`)
      }

      const ct = res.headers.get("content-type") ?? ""
      const rawWire: string | Uint8Array = typeof res.arrayBuffer === "function" ? new Uint8Array(await res.arrayBuffer()) : await res.text()
      let parsed: JsonRpcMessage | undefined
      if (ct.includes("text/event-stream")) {
        for (const report of scanMcpWireStreamPayload(rawWire, { allowEmpty: true })) {
          const msg = decodeGuardedJsonRpcFrame(report.decodedText)
          if (!msg) continue
          if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
            await this.respondToServerRequest(msg.id, msg.method, isJsonObject(msg.params) ? msg.params : undefined, bearerToken)
            continue
          }
          parsed = msg
        }
      } else {
        const isEmpty = typeof rawWire === "string" ? rawWire.trim().length === 0 : rawWire.byteLength === 0
        if (!isEmpty) parsed = decodeGuardedJsonRpcFrame(rawWire)
      }
      if (!parsed) throw new Error(`MCP HTTP returned empty response for '${method}'`)
      if (parsed.error) throw new Error(parsed.error.message ?? `MCP error ${parsed.error.code ?? -1}`)
      return parsed.result
    }
    throw new Error(`MCP HTTP request '${method}' exhausted retries`)
  }

  private async respondToServerRequest(id: number | string, method: string, params: JsonObject | undefined, bearerToken?: string): Promise<void> {
    let responsePayload: Record<string, unknown>
    if (method === "ping") responsePayload = { jsonrpc: "2.0", id, result: {} }
    else if (!this.onServerRequest) responsePayload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method '${method}' not handled by client` } }
    else {
      try { responsePayload = { jsonrpc: "2.0", id, result: (await this.onServerRequest(method, params)) ?? {} } }
      catch (err) { responsePayload = { jsonrpc: "2.0", id, error: { code: -32000, message: err instanceof Error ? err.message : String(err) } } }
    }
    try {
      await this.fetchImpl(this.url, {
        method: "POST", headers: this.buildHeaders(bearerToken), body: encodeGuardedJsonRpcFrame(responsePayload), signal: AbortSignal.timeout(5_000)
      })
    } catch { /* Best-effort inline SSE reply */ }
  }

  async notify(method: string, params?: JsonObject): Promise<void> {
    if (this.closed) return
    const payload = params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method }
    try {
      const bearerToken = await this.getBearerToken?.()
      await this.fetchImpl(this.url, {
        method: "POST", headers: this.buildHeaders(bearerToken), body: encodeGuardedJsonRpcFrame(payload), signal: AbortSignal.timeout(5_000)
      })
    } catch { /* Best-effort notification */ }
  }

  close(): void { this.closed = true; this.sessionId = undefined }
}

function readLocalScopeMcpConfig(cwd: string): ReadonlyArray<DiscoveredLocalMcpServer> {
  return readScopedMcpServersFile({ filePath: path.join(cwd, ".psionic", "mcp.local.json"), displayPath: ".psionic/mcp.local.json", keyPrefix: "psionic-local" })
}
function readPsionicMcpConfig(homeDir: string): ReadonlyArray<DiscoveredLocalMcpServer> {
  return readScopedMcpServersFile({ filePath: path.join(homeDir, ".openagents", "psionic-code", "mcp.json"), displayPath: "~/.openagents/psionic-code/mcp.json", keyPrefix: "psionic" })
}
function isTransientTransportError(error: unknown): boolean {
  if (error instanceof McpHttpUnauthorizedError || error instanceof DuplicateJsonKeyWireError || error instanceof McpPluginQuarantinedError) return false
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return (
    msg.includes("connection is closed") || msg.includes("stdio server exited") ||
    msg.includes("econnreset") || msg.includes("epipe") || msg.includes("fetch failed") ||
    msg.includes("mcp http 502") || msg.includes("mcp http 503") || msg.includes("mcp http 504") || msg.includes("mcp http 429")
  )
}

export interface McpManagerOptions {
  readonly cwd?: string | undefined; readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly retryBaseDelayMs?: number | undefined; readonly maxReconnectAttempts?: number | undefined
  readonly oauthAuthorize?: McpOAuthAuthorizeHandler | undefined; readonly onOAuthAuthorizeUrl?: ((url: string) => void) | undefined
  readonly trustedWorkspace?: boolean | undefined; readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly autoBackgroundThresholdMs?: number | undefined; readonly toolCallTimeoutMs?: number | undefined
  readonly allowManagedMcpServersOnly?: boolean | undefined
  readonly managedMcpServerNames?: ReadonlyArray<string> | undefined
  readonly managedMcpServers?: ReadonlyArray<DiscoveredLocalMcpServer> | undefined
  readonly ephemeralServers?: ReadonlyArray<DiscoveredLocalMcpServer> | undefined
  readonly strictMcpConfig?: boolean | undefined; readonly elicitationHandler?: McpElicitationHandler | undefined
  readonly blobSpillDir?: string | undefined; readonly sessionId?: string | undefined
  readonly secretVault?: SecretVault | undefined; readonly scrubSecrets?: ReadonlyArray<string> | undefined
  readonly accountBroker?: PluginAccountBrokerShape | undefined
  readonly lastHopProxy?: LastHopCredentialProxyHandle | undefined
  readonly pluginMcpServers?: ReadonlyArray<PluginMcpServerRegistration> | undefined
  readonly pluginsRootDir?: string | undefined
  readonly loopbackBroker?: SessionMcpHost | boolean | undefined
  readonly loopbackBrokerLookupImpl?: LastHopDnsLookup | undefined
  readonly loopbackBrokerAllowedPrivateIpsForTests?: ReadonlyArray<string> | undefined
}

export class McpManager {
  private readonly cwd: string; private readonly homeDir: string
  private readonly env: Readonly<Record<string, string | undefined>>; private readonly fetchImpl: typeof fetch
  private readonly retryBaseDelayMs: number; private readonly maxReconnectAttempts: number
  private readonly sessionId: string; private readonly scrubEnv: boolean; private readonly opts: McpManagerOptions
  private readonly secretVault?: SecretVault | undefined; private readonly scrubSecrets: ReadonlyArray<string>
  private trustedWorkspace: boolean; private taskRuntime?: TaskRuntime | undefined; private autoBackgroundThresholdMs: number
  private allowManagedMcpServersOnly: boolean; private managedMcpServerNames: ReadonlySet<string>
  private managedMcpServers: ReadonlyArray<DiscoveredLocalMcpServer>; private ephemeralServers: ReadonlyArray<DiscoveredLocalMcpServer>
  private strictMcpConfig: boolean; private elicitationHandler?: McpElicitationHandler | undefined
  private ownedLoopbackHost: SessionMcpHost | undefined; private activeLoopbackBinding: ScopedMcpGatewayBinding | undefined
  private readonly pluginRegistrations = new Map<string, PluginMcpServerRegistration>()
  private readonly pluginAccountProfiles = new Map<string, string>()
  private readonly states = new Map<string, McpServerState>()
  private readonly connections = new Map<string, McpTransportConnection>()
  private readonly reconnectAttempts = new Map<string, number>()

  constructor(options: McpManagerOptions = {}) {
    this.opts = options
    this.cwd = options.cwd ?? process.cwd(); this.homeDir = options.homeDir ?? os.homedir()
    this.env = options.env ?? process.env; this.fetchImpl = options.fetchImpl ?? fetch
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
    this.maxReconnectAttempts = Math.max(0, options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS)
    this.trustedWorkspace = options.trustedWorkspace ?? true; this.scrubEnv = options.scrubEnv ?? true
    this.taskRuntime = options.taskRuntime
    this.autoBackgroundThresholdMs = Math.max(0, options.autoBackgroundThresholdMs ?? DEFAULT_MCP_AUTO_BACKGROUND_MS)
    this.allowManagedMcpServersOnly = options.allowManagedMcpServersOnly === true
    this.managedMcpServerNames = new Set((options.managedMcpServerNames ?? []).map((n) => normalizeServerKey(n)))
    this.managedMcpServers = options.managedMcpServers ? [...options.managedMcpServers] : []
    this.ephemeralServers = options.ephemeralServers ? [...options.ephemeralServers] : []
    this.strictMcpConfig = options.strictMcpConfig === true
    this.elicitationHandler = options.elicitationHandler
    this.sessionId = options.sessionId?.trim() || `psionic_mcp_${crypto.randomBytes(6).toString("hex")}`
    this.secretVault = options.secretVault ?? options.accountBroker?.vault
    this.scrubSecrets = options.scrubSecrets ? [...options.scrubSecrets] : []
    for (const reg of options.pluginMcpServers ?? []) {
      this.pluginRegistrations.set(normalizeServerKey(reg.spec.name), reg)
      if (reg.accountProfile) this.pluginAccountProfiles.set(reg.pluginId.trim().toLowerCase(), reg.accountProfile)
    }
    this.refreshDiscovery()
  }

  registerPluginMcpServer(reg: PluginMcpServerRegistration): McpServerState {
    const serverKey = normalizeServerKey(reg.spec.name)
    this.pluginRegistrations.set(serverKey, reg)
    if (reg.accountProfile) this.pluginAccountProfiles.set(reg.pluginId.trim().toLowerCase(), reg.accountProfile)
    this.refreshDiscovery()
    return this.states.get(serverKey)!
  }
  syncPluginMcpServers(registrations: ReadonlyArray<PluginMcpServerRegistration>): ReadonlyArray<McpServerState> {
    this.pluginRegistrations.clear()
    for (const reg of registrations) {
      const serverKey = normalizeServerKey(reg.spec.name)
      this.pluginRegistrations.set(serverKey, reg)
      if (reg.accountProfile) this.pluginAccountProfiles.set(reg.pluginId.trim().toLowerCase(), reg.accountProfile)
    }
    return this.refreshDiscovery()
  }
  updatePluginMcpSnapshot(pluginId: string, snapshot: ResolvedPluginSnapshot, grant?: PluginGrantRecord): void {
    const cleanPlugin = pluginId.trim().toLowerCase()
    for (const [k, reg] of this.pluginRegistrations) {
      if (reg.pluginId.trim().toLowerCase() === cleanPlugin) {
        this.pluginRegistrations.set(k, { ...reg, snapshot, ...(grant !== undefined ? { grant } : {}) })
        if (snapshot.quarantineState.status === "revoked") {
          this.disconnectServer(reg.spec.name)
          const st = this.states.get(k)
          if (st) {
            st.status = "error"
            st.error = `Refused revoked plugin ${reg.spec.transport ?? reg.spec.unsupported ?? "mcp"} MCP server '${cleanPlugin}:mcp:${reg.capabilityId}'.`
          }
        }
      }
    }
  }
  switchPluginAccountProfile(pluginId: string, profileId: string, targetHost?: string): void {
    const cleanPlugin = pluginId.trim().toLowerCase(), cleanProfile = profileId.trim().toLowerCase()
    this.opts.accountBroker?.switchActiveProfile(cleanPlugin, cleanProfile, targetHost)
    this.pluginAccountProfiles.set(cleanPlugin, cleanProfile)
  }
  getPluginAccountProfile(pluginId: string, targetHost?: string): string | undefined {
    const cleanPlugin = pluginId.trim().toLowerCase()
    return this.pluginAccountProfiles.get(cleanPlugin) ?? this.opts.accountBroker?.getActiveProfileId(cleanPlugin, targetHost)
  }
  getServerTransportInfo(serverName: string): { readonly url?: string; readonly headers?: Readonly<Record<string, string>> } | undefined {
    const conn = this.connections.get(normalizeServerKey(serverName))
    return !conn ? undefined : conn instanceof HttpMcpConnection ? { url: conn.getUrl(), headers: conn.inspectActiveHeaders() } : {}
  }
  private scrubMcpFrame<T>(frame: T, options?: { readonly serverKey?: string | undefined }): T {
    const out = new Set<string>(this.scrubSecrets)
    if (this.opts.accountBroker) for (const s of this.opts.accountBroker.getAllScrubSecrets()) out.add(s)
    const isErrPayload =
      typeof frame === "object" && frame !== null && !Array.isArray(frame) &&
      ((frame as Record<string, unknown>)["isError"] === true || (frame as Record<string, unknown>)["error"] !== undefined)
    if (options?.serverKey === undefined || this.pluginRegistrations.has(options.serverKey) || isErrPayload) {
      for (const oauthSecret of collectStoredMcpOAuthSecrets(this.homeDir)) out.add(oauthSecret)
    }
    const secrets = [...out]
    return scrubMcpOutputAndErrorFrame(frame, { vault: this.secretVault, ...(secrets.length > 0 ? { secrets } : {}), detectEncodedSecrets: true }).value
  }
  private scrubErrorMessage(rawMessage: string): string { return this.scrubMcpFrame(rawMessage) }

  private checkPluginMcpAdmission(serverKey: string): string | undefined {
    const reg = this.pluginRegistrations.get(serverKey)
    if (!reg) return undefined
    const pluginId = reg.pluginId.trim().toLowerCase()
    const transportLabel = reg.spec.transport ?? reg.spec.unsupported ?? "mcp"
    const capKey = `${pluginId}:mcp:${reg.capabilityId}`
    if (reg.snapshot?.quarantineState.status === "revoked") {
      return `Refused revoked plugin ${transportLabel} MCP server '${capKey}'.`
    }
    if (reg.spec.transport !== "stdio") return undefined
    const qOpts = { pluginsRootDir: this.opts.pluginsRootDir, homeDir: this.homeDir }
    if (reg.snapshot) {
      if (isCapabilityQuarantined(reg.snapshot, "mcp", reg.capabilityId)) {
        return `Refused quarantined plugin stdio MCP server '${capKey}'; approve via 'psi plugin approve ${capKey}'.`
      }
      const mcpCap = reg.snapshot.capabilities.mcpServers.find((m) => m.id === reg.capabilityId)
      if (mcpCap && listPendingQuarantineMarkerFiles(pluginId, qOpts).includes(buildQuarantineMarkerFile(mcpCap.sha256))) {
        return `Refused quarantined plugin stdio MCP server '${capKey}' (pending .psionic-pending-hook-trust marker).`
      }
    } else if (listPendingQuarantineMarkerFiles(pluginId, qOpts).length > 0) {
      return `Refused quarantined plugin stdio MCP server '${capKey}' (pending quarantine markers present).`
    }
    return undefined
  }

  setElicitationHandler(handler: McpElicitationHandler | undefined): void { this.elicitationHandler = handler }
  getElicitationHandler(): McpElicitationHandler | undefined { return this.elicitationHandler }

  setEphemeralServers(servers: ReadonlyArray<DiscoveredLocalMcpServer>, strict?: boolean): ReadonlyArray<McpServerState> {
    this.ephemeralServers = [...servers]
    if (strict !== undefined) this.strictMcpConfig = strict
    return this.refreshDiscovery()
  }

  setManagedMcpPolicy(options: {
    readonly allowManagedMcpServersOnly: boolean
    readonly managedMcpServerNames?: ReadonlyArray<string> | undefined
    readonly managedMcpServers?: ReadonlyArray<DiscoveredLocalMcpServer> | undefined
  }): ReadonlyArray<McpServerState> {
    this.allowManagedMcpServersOnly = options.allowManagedMcpServersOnly
    this.managedMcpServerNames = new Set((options.managedMcpServerNames ?? []).map((n) => normalizeServerKey(n)))
    if (options.managedMcpServers !== undefined) this.managedMcpServers = [...options.managedMcpServers]
    return this.refreshDiscovery()
  }

  isWorkspaceTrusted(): boolean { return this.trustedWorkspace }

  setWorkspaceTrusted(trusted: boolean): ReadonlyArray<McpServerState> {
    this.trustedWorkspace = trusted
    if (!trusted) {
      const resolvedCwd = path.resolve(this.cwd)
      for (const [, state] of this.states) {
        if (state.spec.sources.some((src) => path.resolve(src.filePath).startsWith(resolvedCwd + path.sep))) {
          this.disconnectServer(state.spec.name)
        }
      }
    }
    return this.refreshDiscovery()
  }

  setTaskRuntime(taskRuntime: TaskRuntime | undefined, autoBackgroundThresholdMs?: number): void {
    this.taskRuntime = taskRuntime
    if (autoBackgroundThresholdMs !== undefined && Number.isFinite(autoBackgroundThresholdMs)) {
      this.autoBackgroundThresholdMs = Math.max(0, autoBackgroundThresholdMs)
    }
  }
  setAutoBackgroundThresholdMs(thresholdMs: number): void {
    if (Number.isFinite(thresholdMs)) this.autoBackgroundThresholdMs = Math.max(0, thresholdMs)
  }

  refreshDiscovery(): ReadonlyArray<McpServerState> {
    const merged = new Map<string, DiscoveredLocalMcpServer>()
    const pluginSpecs = [...this.pluginRegistrations.values()].map((r) => r.spec)
    let candidates: ReadonlyArray<DiscoveredLocalMcpServer>
    if (this.strictMcpConfig) {
      candidates = this.allowManagedMcpServersOnly
        ? [...this.managedMcpServers, ...this.ephemeralServers.filter((s) => this.managedMcpServerNames.has(normalizeServerKey(s.name)))]
        : [...this.ephemeralServers, ...pluginSpecs]
    } else {
      const localScopeServers = this.allowManagedMcpServersOnly || !this.trustedWorkspace ? [] : readLocalScopeMcpConfig(this.cwd)
      const psionicServers = this.allowManagedMcpServersOnly ? [] : readPsionicMcpConfig(this.homeDir)
      const discovered = discoverLocalAgentMcpServers({ ...(this.trustedWorkspace ? { workspaceDir: this.cwd } : {}), homeDir: this.homeDir, env: this.env })
      candidates = this.allowManagedMcpServersOnly
        ? [
            ...this.managedMcpServers,
            ...discovered.filter(
              (s) =>
                this.managedMcpServerNames.has(normalizeServerKey(s.name)) ||
                s.sources.some((src) => src.displayPath.includes("managed-settings") || src.filePath.includes("managed-settings"))
            )
          ]
        : [...this.managedMcpServers, ...this.ephemeralServers, ...pluginSpecs, ...localScopeServers, ...psionicServers, ...discovered]
    }
    for (const s of candidates) { const k = normalizeServerKey(s.name); if (!merged.has(k)) merged.set(k, s) }
    for (const key of [...this.states.keys()]) {
      if (!merged.has(key)) {
        const conn = this.connections.get(key)
        if (conn) { conn.close(); this.connections.delete(key) }
        this.reconnectAttempts.delete(key); this.states.delete(key)
      }
    }
    for (const [k, spec] of merged) {
      const existing = this.states.get(k)
      this.states.set(k, existing ? { ...existing, spec } : { spec, status: spec.disabled ? "disabled" : "disconnected", tools: [] })
    }
    return this.listServers()
  }

  listServers(): ReadonlyArray<McpServerState> {
    return [...this.states.values()].sort((a, b) => a.spec.name.localeCompare(b.spec.name))
  }

  async authenticateServerOAuth(
    name: string, overrides: Partial<Omit<AuthenticateMcpOAuthOptions, "serverName" | "resourceUrl">> = {}
  ): Promise<StoredMcpOAuthGrant> {
    const state = this.states.get(normalizeServerKey(name))
    if (!state) throw new Error(`Unknown MCP server '${name}'. Run /mcp to list discovered servers.`)
    if ((state.spec.transport !== "http" && state.spec.unsupported !== "sse") || !state.spec.url) {
      throw new Error(`MCP server '${state.spec.name}' does not use Streamable HTTP or SSE transport.`)
    }
    return authenticateMcpServerOAuth({
      serverName: state.spec.name, resourceUrl: state.spec.url,
      homeDir: overrides.homeDir ?? this.homeDir, fetchImpl: overrides.fetchImpl ?? this.fetchImpl,
      authorize: overrides.authorize ?? this.opts.oauthAuthorize,
      onAuthorizeUrl: overrides.onAuthorizeUrl ?? this.opts.onOAuthAuthorizeUrl,
      clientId: overrides.clientId, scopes: overrides.scopes, clientName: overrides.clientName,
      redirectUri: overrides.redirectUri, nowMs: overrides.nowMs, callbackTimeoutMs: overrides.callbackTimeoutMs
    })
  }

  private buildServerRequestHandler(serverName: string): McpServerRequestHandler {
    return async (method: string, params: JsonObject | undefined): Promise<Schema.Json | undefined> => {
      if (method === "elicitation/create") {
        const response = await this.handleElicitationRequest(serverName, params)
        return response.content !== undefined ? { action: response.action, content: response.content } : { action: response.action }
      }
      throw new Error(`Unsupported client RPC method '${method}'`)
    }
  }

  async handleElicitationRequest(serverName: string, params: JsonObject | undefined): Promise<McpElicitationResponse> {
    if (!this.elicitationHandler) return { action: "decline" }
    const mode = params?.mode === "url" ? "url" : "form"
    const message = typeof params?.message === "string" && params.message.trim().length > 0
      ? params.message : `MCP server '${serverName}' requested additional input.`
    const requestedSchema = isJsonObject(params?.requestedSchema) ? params.requestedSchema : undefined
    const url = typeof params?.url === "string" ? params.url : undefined
    const elicitationId = typeof params?.elicitationId === "string" ? params.elicitationId : undefined
    return this.elicitationHandler({
      serverName, mode, message,
      ...(requestedSchema !== undefined ? { requestedSchema } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(elicitationId !== undefined ? { elicitationId } : {})
    })
  }

  getLoopbackBrokerBinding(): ScopedMcpGatewayBinding | undefined { return this.activeLoopbackBinding }

  revokeLoopbackBrokerBinding(): number {
    const host = this.opts.loopbackBroker instanceof SessionMcpHost ? this.opts.loopbackBroker : this.ownedLoopbackHost
    if (!host || !this.activeLoopbackBinding) return 0
    const credId = this.activeLoopbackBinding.credentialId
    this.activeLoopbackBinding = undefined
    return host.revokeScopedMcpBinding(credId)
  }

  async closeLoopbackBroker(): Promise<void> {
    this.revokeLoopbackBrokerBinding()
    const owned = this.ownedLoopbackHost
    this.ownedLoopbackHost = undefined
    if (owned) await owned.close()
  }

  private async ensureLoopbackBrokerEndpoint(key: string): Promise<{ readonly gatewayUrl: string; readonly bearerToken: string } | undefined> {
    if (!this.opts.loopbackBroker) return undefined
    let host: SessionMcpHost
    if (this.opts.loopbackBroker instanceof SessionMcpHost) {
      host = this.opts.loopbackBroker
      if (host.getPort() <= 0) await host.start()
    } else {
      if (!this.ownedLoopbackHost) {
        this.ownedLoopbackHost = new SessionMcpHost({
          hostBackend: {
            listAgents: () => [], spawnAgent: async () => ({ error: "disabled" }),
            sendMessage: async () => ({ error: "disabled" }), listPeers: () => [], readLedger: () => ({ entries: [] })
          } as unknown as ConstructorParameters<typeof SessionMcpHost>[0]["hostBackend"],
          getWorkspaceDir: () => this.cwd,
          getManagedServers: (): ReadonlyArray<ManagedMcpServerRecord> => {
            const out: Array<ManagedMcpServerRecord> = []
            for (const [k, st] of this.states) {
              if ((st.spec.transport === "http" || st.spec.unsupported === "sse") && st.spec.url) {
                out.push({
                  id: k, name: st.spec.name, displayName: st.spec.name,
                  transport: st.spec.transport === "http" ? "http" : "sse", url: st.spec.url,
                  enabled: !st.spec.disabled, hasAccessToken: Boolean(getStoredMcpOAuthGrant(this.homeDir, k, st.spec.url)?.accessToken),
                  createdAtMs: 0, updatedAtMs: 0
                })
              }
            }
            return out
          },
          getExcludedServerIdsForRepo: () => new Set<string>(),
          getAccessTokenForServer: async (serverId) =>
            (await resolveFreshAccessToken(this.homeDir, serverId, this.states.get(serverId)?.spec.url, this.fetchImpl)) ?? null,
          refreshAccessTokenForServer: async (serverId) => {
            const stored = getStoredMcpOAuthGrant(this.homeDir, serverId, this.states.get(serverId)?.spec.url)
            if (!stored?.refreshToken) return null
            try { return (await refreshMcpOAuthGrant(stored, { homeDir: this.homeDir, fetchImpl: this.fetchImpl })).accessToken }
            catch { return null }
          },
          getSecretHeadersForServer: (serverId) => {
            const st = this.states.get(serverId)
            if (!st?.spec.headers) return undefined
            const pairs = resolveEnvPairs(st.spec.headers, this.env)
            return pairs.length > 0 ? Object.fromEntries(pairs) : undefined
          },
          homeDir: this.homeDir, env: this.env, fetchImpl: this.fetchImpl, secretVault: this.secretVault,
          lookupImpl: this.opts.loopbackBrokerLookupImpl, allowedPrivateIpsForTests: this.opts.loopbackBrokerAllowedPrivateIpsForTests
        })
      }
      host = this.ownedLoopbackHost
      if (host.getPort() <= 0) await host.start()
    }
    if (!this.activeLoopbackBinding) {
      this.activeLoopbackBinding = host.issueScopedMcpGatewayBinding({ sessionId: this.sessionId, harness: "psionic-code", repoRoot: this.cwd })
    }
    return { gatewayUrl: `http://127.0.0.1:${host.getPort()}/mcp/up/${encodeURIComponent(key)}`, bearerToken: this.activeLoopbackBinding.bearerToken }
  }

  private async createHttpConnection(key: string, state: McpServerState, url: string): Promise<HttpMcpConnection> {
    const pluginReg = this.pluginRegistrations.get(key)
    const scrubText = (raw: string): string => this.scrubErrorMessage(raw)
    if (pluginReg && this.opts.lastHopProxy) {
      const cleanPlugin = pluginReg.pluginId.trim().toLowerCase()
      this.opts.lastHopProxy.registerPluginUpstream({
        pluginId: cleanPlugin, upstreamUrl: url, grant: pluginReg.grant, loopbackBearerToken: pluginReg.loopbackBearerToken
      })
      const proxyRelayUrl = `${this.opts.lastHopProxy.baseUrl.replace(/\/+$/, "")}/mcp/up/${cleanPlugin.split("/").map(encodeURIComponent).join("/")}`
      const initHeaders: Array<readonly [string, string]> = pluginReg.loopbackBearerToken
        ? [["authorization", `Bearer ${pluginReg.loopbackBearerToken}`]] : []
      return new HttpMcpConnection(proxyRelayUrl, initHeaders, {
        fetchImpl: this.fetchImpl, retryBaseDelayMs: this.retryBaseDelayMs, scrubText,
        accountProfile: () => this.getPluginAccountProfile(cleanPlugin),
        onServerRequest: this.buildServerRequestHandler(state.spec.name)
      })
    }
    const brokered = await this.ensureLoopbackBrokerEndpoint(key)
    if (brokered) {
      return new HttpMcpConnection(brokered.gatewayUrl, [["authorization", `Bearer ${brokered.bearerToken}`]], {
        fetchImpl: fetch, retryBaseDelayMs: this.retryBaseDelayMs, scrubText,
        ...(pluginReg ? { accountProfile: () => this.getPluginAccountProfile(pluginReg.pluginId) } : {}),
        onServerRequest: this.buildServerRequestHandler(state.spec.name)
      })
    }
    const headerPairs = resolveEnvPairs(state.spec.headers, this.env)
    return new HttpMcpConnection(url, headerPairs, {
      fetchImpl: this.fetchImpl, retryBaseDelayMs: this.retryBaseDelayMs, scrubText,
      ...(pluginReg ? { accountProfile: () => this.getPluginAccountProfile(pluginReg.pluginId) } : {}),
      onServerRequest: this.buildServerRequestHandler(state.spec.name),
      getBearerToken: () => resolveFreshAccessToken(this.homeDir, key, url, this.fetchImpl),
      onUnauthorized: async () => {
        const stored = getStoredMcpOAuthGrant(this.homeDir, key, url)
        if (stored?.refreshToken) {
          try { return (await refreshMcpOAuthGrant(stored, { homeDir: this.homeDir, fetchImpl: this.fetchImpl })).accessToken }
          catch { /* Fall through to PKCE */ }
        }
        if (this.opts.oauthAuthorize) {
          const grant = await authenticateMcpServerOAuth({
            serverName: state.spec.name, resourceUrl: url, homeDir: this.homeDir,
            fetchImpl: this.fetchImpl, authorize: this.opts.oauthAuthorize, onAuthorizeUrl: this.opts.onOAuthAuthorizeUrl
          })
          return grant.accessToken
        }
        return undefined
      }
    })
  }

  async connectServer(name: string): Promise<McpConnectResult> {
    const key = normalizeServerKey(name)
    const state = this.states.get(key)
    if (!state) return { ok: false, message: `Unknown MCP server '${name}'. Run /mcp to list discovered servers.` }
    if (state.spec.disabled) return { ok: false, message: `MCP server '${state.spec.name}' is marked disabled in its config.` }

    const quarantineRefusal = this.checkPluginMcpAdmission(key)
    if (quarantineRefusal) {
      state.status = "error"; state.error = quarantineRefusal; state.tools = []
      return { ok: false, message: quarantineRefusal }
    }
    this.disconnectServer(state.spec.name)

    let conn: McpTransportConnection
    if (state.spec.transport === "stdio" && state.spec.command) {
      conn = new StdioMcpConnection(state.spec.command, state.spec.args ?? [], resolveEnvPairs(state.spec.env, this.env), this.cwd, {
        baseEnv: this.env, scrubEnv: this.scrubEnv, envAllowlist: this.opts.envAllowlist,
        secretVault: this.secretVault, onServerRequest: this.buildServerRequestHandler(state.spec.name)
      })
    } else if ((state.spec.transport === "http" || state.spec.unsupported === "sse") && state.spec.url) {
      conn = await this.createHttpConnection(key, state, state.spec.url)
    } else {
      state.status = "error"; state.error = "Unsupported or incomplete MCP transport configuration"
      return { ok: false, message: `MCP server '${state.spec.name}': ${state.error}.` }
    }

    try {
      const initRes = await conn.request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: this.elicitationHandler ? { elicitation: {} } : {},
        clientInfo: { name: "psionic-code", version: PSIONIC_CODE_VERSION }
      })
      await conn.notify("notifications/initialized")
      const serverCapsRaw = isJsonObject(initRes) && isJsonObject(initRes.capabilities) ? initRes.capabilities : undefined
      const capabilities: McpServerCapabilities = {
        tools: serverCapsRaw ? serverCapsRaw.tools !== undefined : true,
        resources: serverCapsRaw ? serverCapsRaw.resources !== undefined : false,
        prompts: serverCapsRaw ? serverCapsRaw.prompts !== undefined : false,
        logging: serverCapsRaw ? serverCapsRaw.logging !== undefined : false
      }
      const instructions = isJsonObject(initRes) && typeof initRes.instructions === "string" && initRes.instructions.trim().length > 0
        ? initRes.instructions.trim() : undefined
      const listRes = await conn.request("tools/list")
      const rawTools = isJsonObject(listRes) && isJsonArray(listRes.tools) ? listRes.tools : []
      const tools: Array<McpToolSchema> = []
      for (const item of rawTools) {
        if (!isJsonObject(item) || typeof item.name !== "string") continue
        tools.push({
          name: item.name, description: typeof item.description === "string" ? item.description : undefined,
          inputSchema: isJsonObject(item.inputSchema) ? item.inputSchema : undefined,
          annotations: parseMcpToolAnnotations(item.annotations)
        })
      }
      this.connections.set(key, conn); this.reconnectAttempts.set(key, 0)
      state.status = "connected"; state.tools = tools; state.capabilities = capabilities; state.instructions = instructions
      state.resources = []; state.resourceTemplates = []; state.prompts = []; state.error = undefined
      if (capabilities.resources) await this.listResources(state.spec.name).catch(() => [])
      if (capabilities.prompts) await this.listPrompts(state.spec.name).catch(() => [])
      return { ok: true, message: `Connected MCP server '${state.spec.name}' (${tools.length} tool${tools.length === 1 ? "" : "s"}).` }
    } catch (error) {
      conn.close()
      const msg = this.scrubErrorMessage(error instanceof Error ? error.message : String(error))
      state.status = "error"; state.error = msg; state.tools = []; state.resources = []; state.resourceTemplates = []; state.prompts = []
      return { ok: false, message: `Failed to connect MCP server '${state.spec.name}': ${msg}` }
    }
  }

  private rethrowScrubbedMcpError(err: unknown): never {
    if (err instanceof DuplicateJsonKeyWireError || err instanceof McpPluginQuarantinedError) throw err
    if (err instanceof McpHttpUnauthorizedError) {
      const safeWww = err.wwwAuthenticate !== null ? this.scrubErrorMessage(err.wwwAuthenticate) : null
      const safeBody = this.scrubErrorMessage(err.body)
      const safeMsg = this.scrubErrorMessage(err.message)
      if (safeWww !== err.wwwAuthenticate || safeBody !== err.body || safeMsg !== err.message) {
        throw new McpHttpUnauthorizedError({ wwwAuthenticate: safeWww, body: safeBody, message: safeMsg })
      }
      throw err
    }
    throw new Error(this.scrubErrorMessage(err instanceof Error ? err.message : String(err)))
  }
  private async requestWithReconnect(key: string, serverName: string, method: string, params?: JsonObject, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<Schema.Json | undefined> {
    const admissionErr = this.checkPluginMcpAdmission(key)
    if (admissionErr) {
      const reg = this.pluginRegistrations.get(key)
      this.disconnectServer(serverName)
      throw new McpPluginQuarantinedError({
        pluginId: reg?.pluginId ?? serverName,
        capabilityId: reg?.capabilityId ?? serverName,
        capabilityKey: `${(reg?.pluginId ?? serverName).trim().toLowerCase()}:mcp:${reg?.capabilityId ?? serverName}`,
        message: admissionErr
      })
    }
    let activeConn = this.connections.get(key)
    if (!activeConn || activeConn.isClosed()) activeConn = await this.tryBoundedReconnect(key)
    if (!activeConn) throw new Error(`MCP server '${serverName}' is not connected`)
    try { return await activeConn.request(method, params, timeoutMs) }
    catch (err) {
      if (isTransientTransportError(err)) {
        const reconnected = await this.tryBoundedReconnect(key)
        if (reconnected) {
          try { return await reconnected.request(method, params, timeoutMs) } catch (retryErr) { this.rethrowScrubbedMcpError(retryErr) }
        }
      }
      this.rethrowScrubbedMcpError(err)
    }
  }
  private resolveTargetConnectedServers(serverName?: string): ReadonlyArray<{ readonly key: string; readonly state: McpServerState }> {
    if (serverName !== undefined && serverName.trim().length > 0) {
      const key = normalizeServerKey(serverName), state = this.states.get(key)
      if (!state) throw new Error(`Unknown MCP server '${serverName}'.`)
      if (state.status !== "connected" || !this.connections.has(key)) throw new Error(`MCP server '${state.spec.name}' is not connected.`)
      return [{ key, state }]
    }
    const connected: Array<{ readonly key: string; readonly state: McpServerState }> = []
    for (const [key, state] of this.states) if (state.status === "connected" && this.connections.has(key)) connected.push({ key, state })
    return connected.sort((a, b) => a.state.spec.name.localeCompare(b.state.spec.name))
  }
  private async paginateServerList<T>(key: string, serverName: string, method: string, listField: string, strictThrow: boolean, timeoutMs: number, mapItem: (item: JsonObject) => T | undefined): Promise<Array<T>> {
    const collected: Array<T> = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGINATION_PAGES; page += 1) {
      let res: Schema.Json | undefined
      try { res = await this.requestWithReconnect(key, serverName, method, cursor ? { cursor } : undefined, timeoutMs) }
      catch (err) { if (strictThrow) throw err; break }
      const rawList = isJsonObject(res) && isJsonArray(res[listField]) ? res[listField] : []
      for (const item of rawList) { if (!isJsonObject(item)) continue; const mapped = mapItem(item); if (mapped !== undefined) collected.push(mapped) }
      cursor = isJsonObject(res) && typeof res.nextCursor === "string" && res.nextCursor.length > 0 ? res.nextCursor : undefined
      if (!cursor) break
    }
    return collected
  }

  async listResources(serverName?: string, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<ReadonlyArray<McpResourceSchema>> {
    const all: Array<McpResourceSchema> = []
    for (const { key, state } of this.resolveTargetConnectedServers(serverName)) {
      const list = await this.paginateServerList<McpResourceSchema>(
        key, state.spec.name, "resources/list", "resources", serverName !== undefined, timeoutMs,
        (item) => typeof item.uri === "string" ? {
          serverName: state.spec.name, uri: item.uri, name: typeof item.name === "string" && item.name.length > 0 ? item.name : item.uri,
          ...(typeof item.description === "string" ? { description: item.description } : {}),
          ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {}),
          ...(typeof item.size === "number" && Number.isFinite(item.size) ? { size: item.size } : {})
        } : undefined
      )
      state.resources = list; all.push(...list)
    }
    return all
  }
  async listResourceTemplates(serverName?: string, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<ReadonlyArray<McpResourceTemplateSchema>> {
    const all: Array<McpResourceTemplateSchema> = []
    for (const { key, state } of this.resolveTargetConnectedServers(serverName)) {
      const list = await this.paginateServerList<McpResourceTemplateSchema>(
        key, state.spec.name, "resources/templates/list", "resourceTemplates", serverName !== undefined, timeoutMs,
        (item) => typeof item.uriTemplate === "string" ? {
          serverName: state.spec.name, uriTemplate: item.uriTemplate,
          name: typeof item.name === "string" && item.name.length > 0 ? item.name : item.uriTemplate,
          ...(typeof item.description === "string" ? { description: item.description } : {}),
          ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {})
        } : undefined
      )
      state.resourceTemplates = list; all.push(...list)
    }
    return all
  }

  async readResource(serverName: string, uri: string, options: ReadMcpResourceOptions = {}): Promise<McpReadResourceResult> {
    const { key, state } = this.resolveTargetConnectedServers(serverName)[0]!
    const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS
    const maxInlineTextBytes = Math.max(128, options.maxInlineTextBytes ?? DEFAULT_MAX_INLINE_RESOURCE_TEXT_BYTES)
    const maxInlineBlobBytes = Math.max(0, options.maxInlineBlobBytes ?? DEFAULT_MAX_INLINE_RESOURCE_BLOB_BYTES)
    const spillDir = options.blobSpillDir ?? this.opts.blobSpillDir
    const raw = this.scrubMcpFrame(await this.requestWithReconnect(key, state.spec.name, "resources/read", { uri }, timeoutMs), { serverKey: key })
    const rawContents = isJsonObject(raw) && isJsonArray(raw.contents) ? raw.contents : []
    const contents: Array<McpResourceContentItem> = []
    for (const entry of rawContents) {
      if (!isJsonObject(entry)) continue
      const itemUri = typeof entry.uri === "string" && entry.uri.length > 0 ? entry.uri : uri
      const mimeType = typeof entry.mimeType === "string" ? entry.mimeType : undefined
      if (typeof entry.blob === "string") {
        const decodedBytes = Buffer.from(entry.blob, "base64")
        if (decodedBytes.byteLength > maxInlineBlobBytes) {
          const spilled = spillMcpResourceBlobToDisk(decodedBytes, { serverName: state.spec.name, uri: itemUri, mimeType, blobSpillDir: spillDir })
          contents.push({
            uri: itemUri, kind: "blob", ...(mimeType !== undefined ? { mimeType } : {}),
            spilledFilePath: spilled.filePath, byteLength: spilled.byteLength, sha256: spilled.sha256, truncated: true
          })
        } else {
          contents.push({ uri: itemUri, kind: "blob", ...(mimeType !== undefined ? { mimeType } : {}), blob: entry.blob, byteLength: decodedBytes.byteLength })
        }
        continue
      }
      const textVal = typeof entry.text === "string" ? entry.text : JSON.stringify(entry)
      const textBytes = Buffer.from(textVal, "utf8")
      if (textBytes.byteLength > maxInlineTextBytes) {
        const spilled = spillMcpResourceBlobToDisk(textBytes, { serverName: state.spec.name, uri: itemUri, mimeType: mimeType ?? "text/plain", blobSpillDir: spillDir })
        const previewChars = Math.min(textVal.length, Math.max(256, Math.floor(maxInlineTextBytes / 2)))
        contents.push({
          uri: itemUri, kind: "text", ...(mimeType !== undefined ? { mimeType } : {}),
          text: `${textVal.slice(0, previewChars)}\n…[spilled ${spilled.byteLength} bytes to ${spilled.filePath}]`,
          spilledFilePath: spilled.filePath, byteLength: spilled.byteLength, sha256: spilled.sha256, truncated: true
        })
      } else {
        contents.push({ uri: itemUri, kind: "text", ...(mimeType !== undefined ? { mimeType } : {}), text: textVal, byteLength: textBytes.byteLength })
      }
    }
    return { serverName: state.spec.name, uri, contents }
  }

  async listPrompts(serverName?: string, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS): Promise<ReadonlyArray<McpPromptSchema>> {
    const all: Array<McpPromptSchema> = []
    for (const { key, state } of this.resolveTargetConnectedServers(serverName)) {
      const list = await this.paginateServerList<McpPromptSchema>(
        key, state.spec.name, "prompts/list", "prompts", serverName !== undefined, timeoutMs,
        (item) => {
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
            serverName: state.spec.name, name: item.name,
            ...(typeof item.description === "string" ? { description: item.description } : {}),
            ...(argsList.length > 0 ? { arguments: argsList } : {})
          }
        }
      )
      state.prompts = list; all.push(...list)
    }
    return all
  }

  async getPrompt(
    serverName: string, promptName: string, args?: Readonly<Record<string, string>>, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS
  ): Promise<McpGetPromptResult> {
    const { key, state } = this.resolveTargetConnectedServers(serverName)[0]!
    const params: Record<string, Schema.Json> = { name: promptName, ...(args && Object.keys(args).length > 0 ? { arguments: args } : {}) }
    const raw = this.scrubMcpFrame(await this.requestWithReconnect(key, state.spec.name, "prompts/get", params, timeoutMs), { serverKey: key })
    const description = isJsonObject(raw) && typeof raw.description === "string" ? raw.description : undefined
    const rawMessages = isJsonObject(raw) && isJsonArray(raw.messages) ? raw.messages : []
    const messages: Array<McpPromptMessage> = []
    for (const entry of rawMessages) {
      if (!isJsonObject(entry)) continue
      const role = entry.role === "assistant" ? "assistant" : "user"
      const rc = entry.content
      const text = typeof rc === "string" ? rc
        : isJsonObject(rc)
          ? typeof rc.text === "string" ? rc.text
            : rc.type === "resource" && isJsonObject(rc.resource) && typeof rc.resource.text === "string" ? rc.resource.text : JSON.stringify(rc)
          : rc !== undefined ? JSON.stringify(rc) : ""
      messages.push({ role, content: text, ...(rc !== undefined ? { rawContent: rc } : {}) })
    }
    return { serverName: state.spec.name, promptName, ...(description !== undefined ? { description } : {}), messages }
  }

  private async tryBoundedReconnect(key: string): Promise<McpTransportConnection | undefined> {
    const state = this.states.get(key)
    if (!state || state.spec.disabled) return undefined
    const prior = this.reconnectAttempts.get(key) ?? 0
    if (prior >= this.maxReconnectAttempts) return undefined
    this.reconnectAttempts.set(key, prior + 1)
    await sleepMs(computeBackoffDelayMs(prior, this.retryBaseDelayMs))
    const reconnected = await this.connectServer(state.spec.name)
    if (!reconnected.ok) { this.reconnectAttempts.set(key, prior + 1); return undefined }
    this.reconnectAttempts.set(key, 0)
    return this.connections.get(key)
  }

  disconnectServer(name: string): boolean {
    const key = normalizeServerKey(name), conn = this.connections.get(key)
    if (conn) { conn.close(); this.connections.delete(key) }
    const host = this.opts.loopbackBroker instanceof SessionMcpHost ? this.opts.loopbackBroker : this.ownedLoopbackHost
    host?.revokeServerRelays(key); this.reconnectAttempts.delete(key)
    const state = this.states.get(key)
    if (!state) return false
    state.status = state.spec.disabled ? "disabled" : "disconnected"
    state.tools = []; state.resources = []; state.resourceTemplates = []; state.prompts = []; state.instructions = undefined; state.error = undefined
    return true
  }
  disconnectAll(): void {
    this.revokeLoopbackBrokerBinding()
    for (const [key, conn] of this.connections) {
      conn.close(); this.connections.delete(key); this.reconnectAttempts.delete(key)
      const state = this.states.get(key)
      if (state) {
        state.status = state.spec.disabled ? "disabled" : "disconnected"
        state.tools = []; state.resources = []; state.resourceTemplates = []; state.prompts = []; state.instructions = undefined
      }
    }
  }
  async callToolGuarded(
    serverName: string, toolName: string, rawArgsOrObj: string | Uint8Array | JsonObject, timeoutMs: number = DEFAULT_MCP_TIMEOUT_MS
  ): Promise<{ readonly ok: boolean; readonly content: string; readonly rawResult: Schema.Json | undefined }> {
    const { key, state } = this.resolveTargetConnectedServers(serverName)[0]!
    const args: JsonObject = typeof rawArgsOrObj === "string" || rawArgsOrObj instanceof Uint8Array
      ? parseGuardedMcpToolCallArgs(rawArgsOrObj) : parseGuardedMcpToolCallArgs(JSON.stringify(rawArgsOrObj))
    const scrubbedRes = this.scrubMcpFrame(await this.requestWithReconnect(key, state.spec.name, "tools/call", { name: toolName, arguments: args }, timeoutMs), { serverKey: key })
    const extracted = extractMcpToolCallText(scrubbedRes)
    const safeContent = !extracted.ok || this.pluginRegistrations.has(key)
      ? this.scrubErrorMessage(extracted.text)
      : this.scrubMcpFrame(extracted.text, { serverKey: key })
    return { ok: extracted.ok, content: safeContent, rawResult: scrubbedRes }
  }

  private async runWorkspaceMcpTool(
    key: string, state: McpServerState, toolSchema: McpToolSchema, rawArgs: string, toolCtx: WorkspaceToolContext
  ): Promise<{ readonly ok: boolean; readonly preview: string; readonly content: string }> {
    const args = parseGuardedMcpToolCallArgs(rawArgs.trim() || "{}")
    const rpcTimeoutMs = this.opts.toolCallTimeoutMs ??
      (this.taskRuntime ? Math.max(DEFAULT_MCP_TIMEOUT_MS, this.autoBackgroundThresholdMs + 60_000) : DEFAULT_MCP_TIMEOUT_MS)

    const formatResult = (result: Schema.Json | undefined) => {
      const scrubbedResult = this.scrubMcpFrame(result, { serverKey: key })
      const extracted = extractMcpToolCallText(scrubbedResult)
      const scrubbedText = !extracted.ok || this.pluginRegistrations.has(key)
        ? this.scrubErrorMessage(extracted.text)
        : this.scrubMcpFrame(extracted.text, { serverKey: key })
      const clipped = scrubbedText.length > MAX_MCP_OUTPUT_CHARS
        ? `${scrubbedText.slice(0, MAX_MCP_OUTPUT_CHARS)}\n…[truncated]` : scrubbedText
      return { ok: extracted.ok, preview: extracted.ok ? `${clipped.split("\n").length} lines` : "mcp error", content: clipped }
    }

    const callPromise = this.requestWithReconnect(key, state.spec.name, "tools/call", { name: toolSchema.name, arguments: args }, rpcTimeoutMs)
    const activeTaskRuntime = this.taskRuntime
    const bgThresholdMs = this.autoBackgroundThresholdMs
    if (activeTaskRuntime && bgThresholdMs > 0) {
      const sentinel = Symbol("mcp-auto-background")
      let bgTimer: ReturnType<typeof setTimeout> | undefined
      const raced = await Promise.race([
        callPromise.then(
          (value) => ({ kind: "settled" as const, ok: true as const, value }),
          (err) => ({ kind: "settled" as const, ok: false as const, err })
        ),
        new Promise<{ readonly kind: typeof sentinel }>((resolve) => {
          bgTimer = setTimeout(() => resolve({ kind: sentinel }), bgThresholdMs); bgTimer.unref?.()
        })
      ])
      if (bgTimer !== undefined) clearTimeout(bgTimer)
      if (raced.kind === sentinel) {
        callPromise.catch(() => {})
        const task = activeTaskRuntime.launchEffectTask({
          kind: "mcp_task", label: `${state.spec.name}/${toolSchema.name}`,
          ownerAgentId: toolCtx.agentId, serverName: state.spec.name, toolName: toolSchema.name,
          run: ({ appendOutput }) => Effect.promise(() =>
            callPromise.then(
              (value) => {
                const formatted = formatResult(value)
                appendOutput(formatted.content)
                return { ok: formatted.ok, ...(formatted.ok ? {} : { error: formatted.content }) }
              },
              (err) => {
                const msg = this.scrubErrorMessage(err instanceof Error ? err.message : String(err))
                appendOutput(`Error: ${msg}\n`)
                return { ok: false, error: msg }
              }
            )
          )
        })
        return {
          ok: true, preview: `backgrounded (${task.id})`,
          content: JSON.stringify({ taskId: task.id, outputFile: task.outputFile, status: "running", kind: "mcp_task", server: state.spec.name, tool: toolSchema.name })
        }
      }
      if (!raced.ok) throw raced.err
      return formatResult(raced.value)
    }
    return formatResult(await callPromise)
  }

  getWorkspaceTools(): ReadonlyArray<WorkspaceTool> {
    const out: Array<WorkspaceTool> = []
    for (const [key, state] of this.states) {
      if (state.status !== "connected" || !this.connections.has(key)) continue
      const safeServer = sanitizeToolIdentifier(state.spec.name)
      for (const toolSchema of state.tools) {
        const wireName = `mcp__${safeServer}__${sanitizeToolIdentifier(toolSchema.name)}`
        const parameters = convertMcpInputSchema(toolSchema.inputSchema)
        const isReadOnly = toolSchema.annotations?.readOnlyHint === true
        const isDestructive = !isReadOnly && toolSchema.annotations?.destructiveHint === true
        out.push({
          name: wireName,
          description: toolSchema.description ?? `MCP tool '${toolSchema.name}' on server '${state.spec.name}'.`,
          origin: "mcp", parameters, readOnly: isReadOnly, concurrencySafe: isReadOnly, destructive: isDestructive,
          isEnabled: () => this.connections.has(key), isConcurrencySafe: () => isReadOnly,
          isReadOnly: () => isReadOnly, isDestructive: () => isDestructive,
          summarizeArgs: (raw) => raw.trim().slice(0, 60),
          executeRaw: (rawArgs, toolCtx) =>
            Effect.tryPromise({
              try: () => this.runWorkspaceMcpTool(key, state, toolSchema, rawArgs, toolCtx),
              catch: (err) => this.scrubErrorMessage(err instanceof Error ? err.message : String(err))
            }).pipe(
              Effect.catch((msg) => Effect.succeed({ ok: false, preview: "mcp call failed", content: `MCP call ${wireName} failed: ${msg}` }))
            )
        })
      }
    }
    return out
  }

  formatStatus(): string {
    const servers = this.listServers()
    if (servers.length === 0) {
      return "No MCP servers discovered.\nAdd a `.mcp.json` in this workspace or `~/.openagents/psionic-code/mcp.json`, then run `/mcp connect <name>`."
    }
    const lines: Array<string> = [`MCP servers (${servers.length} discovered):`]
    for (const s of servers) {
      const transport = s.spec.transport ?? s.spec.unsupported ?? "unknown"
      const source = s.spec.sources[0]?.displayPath ?? ""
      const toolPart = s.status === "connected" ? ` · ${s.tools.length} tool(s)` : ""
      const errPart = s.error ? ` — ${s.error}` : ""
      lines.push(`  • ${s.spec.name} [${transport} · ${s.status}${toolPart}] (${source})${errPart}`)
    }
    lines.push("", "Commands: /mcp connect <name|all>  ·  /mcp disconnect <name|all>  ·  /mcp refresh")
    return lines.join("\n")
  }
}
