/**
 * Layer 3 — Real MCP (Model Context Protocol) JSON-RPC 2.0 client & manager
 * supporting both `stdio` child-process and Streamable `http` transports,
 * nested JSON Schema preservation, MCP tool annotations, bounded reconnect
 * backoff, safe stderr capture, and OAuth 2.0 PKCE + RFC 9728/8414/7591 DCR.
 *
 * Reuses `@openagentsinc/agent/mcp/localMcpDiscovery.ts` for secret-safe discovery
 * across `.mcp.json`, Claude, Cursor, Codex, Gemini, and Antigravity configs, and
 * `@openagentsinc/agent/mcp/mcpGatewayHelpers.ts` for OAuth 2.1 PKCE/discovery.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import {
  discoverLocalAgentMcpServers,
  expandPureEnvReference,
  parseGenericMcpServersJson,
  type DiscoveredLocalMcpServer
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import {
  MAX_OAUTH_TOKEN_RESPONSE_BYTES,
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  discoverAndRegisterMcpOAuth,
  exchangeMcpOAuthAuthorizationCode,
  parseSafeMcpUpstreamUrl,
  type DiscoveredMcpOAuthConfig
} from "@openagentsinc/agent/mcp/mcpGatewayHelpers.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type {
  WorkspaceTool,
  WorkspaceToolJsonProperty,
  WorkspaceToolJsonSchemaType,
  WorkspaceToolParameters
} from "../tools/workspaceTools.ts"
import { scrubSubprocessEnv } from "../runtime/secretScrub.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

const MCP_PROTOCOL_VERSION = "2024-11-05"
const DEFAULT_MCP_TIMEOUT_MS = 15_000
export const DEFAULT_MCP_AUTO_BACKGROUND_MS = 120_000
const MAX_MCP_OUTPUT_CHARS = 8_000
const MAX_SCHEMA_DEPTH = 12
const MAX_STDERR_CHARS = 4_096
const DEFAULT_HTTP_MAX_RETRIES = 2
const DEFAULT_RETRY_BASE_DELAY_MS = 200
const MAX_RETRY_BACKOFF_MS = 4_000
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 2
const DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS = 120_000
const OAUTH_EXPIRY_SKEW_MS = 60_000

const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504])

const VALID_JSON_SCHEMA_TYPES = new Set<WorkspaceToolJsonSchemaType>([
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
  "null"
])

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

const StoredMcpOAuthGrantSchema = Schema.Struct({
  serverKey: Schema.String,
  resourceUrl: Schema.String,
  issuer: Schema.String,
  authorizationEndpoint: Schema.String,
  tokenEndpoint: Schema.String,
  clientId: Schema.String,
  clientSecret: Schema.optionalKey(Schema.String),
  redirectUri: Schema.String,
  scopes: Schema.Array(Schema.String),
  resourceUri: Schema.String,
  accessToken: Schema.String,
  refreshToken: Schema.optionalKey(Schema.String),
  tokenType: Schema.String,
  expiresAtMs: Schema.optionalKey(Schema.Number),
  updatedAtMs: Schema.Number
})
export type StoredMcpOAuthGrant = typeof StoredMcpOAuthGrantSchema.Type

const StoredMcpOAuthStoreFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, StoredMcpOAuthGrantSchema)
)

const OAuthTokenRefreshPayloadFromString = Schema.fromJsonString(
  Schema.Struct({
    access_token: Schema.optionalKey(Schema.String),
    refresh_token: Schema.optionalKey(Schema.String),
    token_type: Schema.optionalKey(Schema.String),
    expires_in: Schema.optionalKey(Schema.Number),
    scope: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String),
    error_description: Schema.optionalKey(Schema.String)
  })
)

export interface McpToolAnnotations {
  readonly title?: string | undefined
  readonly readOnlyHint?: boolean | undefined
  readonly destructiveHint?: boolean | undefined
  readonly idempotentHint?: boolean | undefined
  readonly openWorldHint?: boolean | undefined
}

export interface McpToolSchema {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema?: JsonObject | undefined
  readonly annotations?: McpToolAnnotations | undefined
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

export class McpHttpUnauthorizedError extends Error {
  readonly status = 401
  readonly wwwAuthenticate: string | null
  readonly body: string

  constructor(wwwAuthenticate: string | null, body: string) {
    const hint = wwwAuthenticate ? ` (${wwwAuthenticate.slice(0, 160)})` : ""
    super(`MCP HTTP 401 Unauthorized${hint}: ${body.slice(0, 200)}`)
    this.name = "McpHttpUnauthorizedError"
    this.wwwAuthenticate = wwwAuthenticate
    this.body = body
  }
}

export interface McpOAuthAuthorizeInput {
  readonly authorizeUrl: string
  readonly redirectUri: string
  readonly state: string
  readonly codeChallenge: string
  readonly config: DiscoveredMcpOAuthConfig
}

export type McpOAuthAuthorizeHandler = (
  input: McpOAuthAuthorizeInput
) => Promise<{ readonly code: string; readonly state: string }>

export interface AuthenticateMcpOAuthOptions {
  readonly serverName: string
  readonly resourceUrl: string
  readonly homeDir?: string | undefined
  readonly clientId?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly clientName?: string | undefined
  readonly redirectUri?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly nowMs?: number | undefined
  readonly authorize?: McpOAuthAuthorizeHandler | undefined
  readonly callbackTimeoutMs?: number | undefined
  readonly onAuthorizeUrl?: ((url: string) => void) | undefined
}

export interface RefreshMcpOAuthOptions {
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly nowMs?: number | undefined
  readonly persist?: boolean | undefined
}

function sanitizeToolIdentifier(raw: string): string {
  return (
    raw
      .replace(/[^A-Za-z0-9_-]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "") || "tool"
  )
}

function normalizeServerKey(name: string): string {
  return name.trim().toLowerCase()
}

function isJsonObject(value: Schema.Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isJsonArray(value: Schema.Json | undefined): value is ReadonlyArray<Schema.Json> {
  return Array.isArray(value)
}

function isValidSchemaType(value: unknown): value is WorkspaceToolJsonSchemaType {
  return typeof value === "string" && VALID_JSON_SCHEMA_TYPES.has(value as WorkspaceToolJsonSchemaType)
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function computeBackoffDelayMs(attempt: number, baseDelayMs: number): number {
  const safeBase = Math.max(0, baseDelayMs)
  if (safeBase === 0) return 0
  return Math.min(MAX_RETRY_BACKOFF_MS, safeBase * 2 ** attempt)
}

function isPrimitiveEnumValue(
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
  propVal: JsonObject,
  fallbackKey?: string,
  depth: number = 0
): WorkspaceToolJsonProperty {
  let mappedType: WorkspaceToolJsonSchemaType | ReadonlyArray<WorkspaceToolJsonSchemaType>
  if (isValidSchemaType(propVal.type)) {
    mappedType = propVal.type
  } else if (Array.isArray(propVal.type)) {
    const validTypes = propVal.type.filter(isValidSchemaType)
    mappedType =
      validTypes.length === 1
        ? validTypes[0]!
        : validTypes.length > 1
          ? validTypes
          : "string"
  } else if (isJsonObject(propVal.items)) {
    mappedType = "array"
  } else if (isJsonObject(propVal.properties) || propVal.additionalProperties !== undefined) {
    mappedType = "object"
  } else {
    mappedType = "string"
  }

  const description =
    typeof propVal.description === "string" && propVal.description.length > 0
      ? propVal.description
      : fallbackKey !== undefined
        ? `Parameter '${fallbackKey}'`
        : undefined

  const enumVals = propVal.enum
  const primitiveEnum =
    Array.isArray(enumVals) && enumVals.length > 0 && enumVals.every(isPrimitiveEnumValue)
      ? enumVals
      : undefined

  const items =
    depth < MAX_SCHEMA_DEPTH && isJsonObject(propVal.items)
      ? convertMcpJsonProperty(propVal.items, undefined, depth + 1)
      : undefined

  let properties: Record<string, WorkspaceToolJsonProperty> | undefined
  if (depth < MAX_SCHEMA_DEPTH && isJsonObject(propVal.properties)) {
    properties = {}
    for (const [childKey, childVal] of Object.entries(propVal.properties)) {
      if (!isJsonObject(childVal)) continue
      properties[childKey] = convertMcpJsonProperty(childVal, childKey, depth + 1)
    }
  }

  let required: Array<string> | undefined
  if (Array.isArray(propVal.required)) {
    const filtered: Array<string> = []
    for (const item of propVal.required) {
      if (typeof item === "string" && (!properties || item in properties)) {
        filtered.push(item)
      }
    }
    if (filtered.length > 0) {
      required = filtered
    }
  }

  let additionalProperties: boolean | WorkspaceToolJsonProperty | undefined
  if (typeof propVal.additionalProperties === "boolean") {
    additionalProperties = propVal.additionalProperties
  } else if (depth < MAX_SCHEMA_DEPTH && isJsonObject(propVal.additionalProperties)) {
    additionalProperties = convertMcpJsonProperty(propVal.additionalProperties, undefined, depth + 1)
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

export function convertMcpInputSchema(raw: JsonObject | undefined): WorkspaceToolParameters {
  const properties: Record<string, WorkspaceToolJsonProperty> = {}
  const required: Array<string> = []

  const rawProps = raw?.properties
  if (isJsonObject(rawProps)) {
    for (const [key, propVal] of Object.entries(rawProps)) {
      if (!isJsonObject(propVal)) continue
      properties[key] = convertMcpJsonProperty(propVal, key, 0)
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

  let additionalProperties: boolean | WorkspaceToolJsonProperty | undefined
  if (typeof raw?.additionalProperties === "boolean") {
    additionalProperties = raw.additionalProperties
  } else if (isJsonObject(raw?.additionalProperties)) {
    additionalProperties = convertMcpJsonProperty(raw.additionalProperties, undefined, 0)
  }

  return {
    type: "object",
    properties,
    required,
    ...(additionalProperties !== undefined ? { additionalProperties } : {})
  }
}

function parseMcpToolAnnotations(raw: Schema.Json | undefined): McpToolAnnotations | undefined {
  if (!isJsonObject(raw)) return undefined
  const title = typeof raw.title === "string" ? raw.title : undefined
  const readOnlyHint = typeof raw.readOnlyHint === "boolean" ? raw.readOnlyHint : undefined
  const destructiveHint =
    typeof raw.destructiveHint === "boolean" ? raw.destructiveHint : undefined
  const idempotentHint = typeof raw.idempotentHint === "boolean" ? raw.idempotentHint : undefined
  const openWorldHint = typeof raw.openWorldHint === "boolean" ? raw.openWorldHint : undefined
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

// --- OAuth 2.0 PKCE + RFC 9728/8414/7591 Token Cache & Refresh ---

export function mcpOAuthStorePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "mcp-oauth.json")
}

export function readStoredMcpOAuthStore(
  homeDir: string = os.homedir()
): Record<string, StoredMcpOAuthGrant> {
  const filePath = mcpOAuthStorePath(homeDir)
  if (!fs.existsSync(filePath)) return {}
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(StoredMcpOAuthStoreFromString)(raw)
    if (Option.isNone(decoded)) return {}
    return { ...decoded.value }
  } catch {
    return {}
  }
}

function persistMcpOAuthStore(
  homeDir: string,
  store: Readonly<Record<string, StoredMcpOAuthGrant>>
): void {
  const filePath = mcpOAuthStorePath(homeDir)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // Best-effort on platforms without POSIX chmod semantics
  }
}

export function getStoredMcpOAuthGrant(
  homeDir: string = os.homedir(),
  serverNameOrKey: string,
  resourceUrl?: string
): StoredMcpOAuthGrant | undefined {
  const store = readStoredMcpOAuthStore(homeDir)
  const key = normalizeServerKey(serverNameOrKey)
  const direct = store[key]
  if (direct) return direct
  if (resourceUrl) {
    const normalizedUrl = resourceUrl.trim().replace(/\/+$/, "").toLowerCase()
    for (const grant of Object.values(store)) {
      if (grant.resourceUrl.trim().replace(/\/+$/, "").toLowerCase() === normalizedUrl) {
        return grant
      }
    }
  }
  return undefined
}

export function writeStoredMcpOAuthGrant(
  homeDir: string = os.homedir(),
  serverNameOrKey: string,
  grant: StoredMcpOAuthGrant
): void {
  const store = readStoredMcpOAuthStore(homeDir)
  store[normalizeServerKey(serverNameOrKey)] = grant
  persistMcpOAuthStore(homeDir, store)
}

export function deleteStoredMcpOAuthGrant(
  homeDir: string = os.homedir(),
  serverNameOrKey: string
): boolean {
  const store = readStoredMcpOAuthStore(homeDir)
  const key = normalizeServerKey(serverNameOrKey)
  if (!(key in store)) return false
  delete store[key]
  persistMcpOAuthStore(homeDir, store)
  return true
}

export function isMcpOAuthGrantExpired(
  grant: StoredMcpOAuthGrant,
  nowMs: number = Date.now(),
  skewMs: number = OAUTH_EXPIRY_SKEW_MS
): boolean {
  if (grant.expiresAtMs === undefined) return false
  return nowMs + skewMs >= grant.expiresAtMs
}

export async function refreshMcpOAuthGrant(
  grant: StoredMcpOAuthGrant,
  options: RefreshMcpOAuthOptions = {}
): Promise<StoredMcpOAuthGrant> {
  if (!grant.refreshToken) {
    throw new Error(`MCP OAuth grant for '${grant.serverKey}' has no refresh_token.`)
  }
  const tokenUrl = parseSafeMcpUpstreamUrl(grant.tokenEndpoint)
  if (!tokenUrl) {
    throw new Error("MCP OAuth tokenEndpoint must use HTTPS (or loopback HTTP).")
  }

  const nowMs = options.nowMs ?? Date.now()
  const doFetch = options.fetchImpl ?? fetch
  const form = new URLSearchParams()
  form.set("grant_type", "refresh_token")
  form.set("refresh_token", grant.refreshToken)
  form.set("client_id", grant.clientId)
  if (grant.clientSecret) {
    form.set("client_secret", grant.clientSecret)
  }
  if (grant.scopes.length > 0) {
    form.set("scope", grant.scopes.join(" "))
  }
  if (grant.resourceUri) {
    form.set("resource", grant.resourceUri)
  }

  const resp = await doFetch(tokenUrl.toString(), {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded"
    },
    body: form.toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(DEFAULT_MCP_TIMEOUT_MS)
  })

  if (resp.status >= 300 && resp.status < 400) {
    throw new Error("MCP OAuth refresh endpoint redirected unexpectedly.")
  }

  const rawBytes = new Uint8Array(await resp.arrayBuffer())
  if (rawBytes.byteLength > MAX_OAUTH_TOKEN_RESPONSE_BYTES) {
    throw new Error("MCP OAuth refresh response exceeded maximum allowed size.")
  }

  const decoded = Schema.decodeOption(OAuthTokenRefreshPayloadFromString)(
    Buffer.from(rawBytes).toString("utf8")
  )
  if (!resp.ok || Option.isNone(decoded)) {
    const errCode = Option.isSome(decoded) && decoded.value.error ? decoded.value.error : `http_${resp.status}`
    throw new Error(`MCP OAuth token refresh failed (${errCode}).`)
  }

  const body = decoded.value
  const accessToken = body.access_token?.trim() ?? ""
  if (!accessToken) {
    throw new Error("MCP OAuth refresh response did not include an access_token.")
  }
  const nextRefresh = body.refresh_token?.trim() || grant.refreshToken
  const nextTokenType = body.token_type?.trim() || grant.tokenType || "Bearer"
  const nextScopes =
    body.scope && body.scope.trim().length > 0
      ? body.scope
          .trim()
          .split(/\s+/)
          .filter((s) => s.length > 0)
      : grant.scopes
  const nextExpiresAtMs =
    body.expires_in !== undefined && Number.isFinite(body.expires_in) && body.expires_in > 0
      ? nowMs + Math.round(body.expires_in * 1000)
      : undefined

  const updated: StoredMcpOAuthGrant = {
    ...grant,
    accessToken,
    ...(nextRefresh !== undefined ? { refreshToken: nextRefresh } : {}),
    tokenType: nextTokenType,
    scopes: nextScopes,
    ...(nextExpiresAtMs !== undefined ? { expiresAtMs: nextExpiresAtMs } : {}),
    updatedAtMs: nowMs
  }

  if (options.persist !== false) {
    writeStoredMcpOAuthGrant(options.homeDir ?? os.homedir(), grant.serverKey, updated)
  }
  return updated
}

async function startLoopbackOAuthCallbackServer(timeoutMs: number): Promise<{
  readonly redirectUri: string
  readonly waitForCallback: () => Promise<{ readonly code: string; readonly state: string }>
  readonly close: () => void
}> {
  let resolveCb: ((value: { readonly code: string; readonly state: string }) => void) | undefined
  let rejectCb: ((err: Error) => void) | undefined
  let settled = false

  const cbPromise = new Promise<{ readonly code: string; readonly state: string }>(
    (resolve, reject) => {
      resolveCb = resolve
      rejectCb = reject
    }
  )

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1")
    if (reqUrl.pathname !== "/oauth/callback") {
      res.writeHead(404, { "content-type": "text/plain" })
      res.end("Not found")
      return
    }
    const err = reqUrl.searchParams.get("error")
    const code = reqUrl.searchParams.get("code")?.trim() ?? ""
    const state = reqUrl.searchParams.get("state")?.trim() ?? ""
    if (err) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" })
      res.end("<html><body><h3>MCP OAuth login failed.</h3><p>You may close this tab.</p></body></html>")
      if (!settled) {
        settled = true
        rejectCb?.(new Error(`MCP OAuth authorization denied (${err}).`))
      }
      return
    }
    if (!code || !state) {
      res.writeHead(400, { "content-type": "text/plain" })
      res.end("Missing code or state parameter")
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end("<html><body><h3>MCP OAuth login complete.</h3><p>You may close this tab and return to Psionic Code.</p></body></html>")
    if (!settled) {
      settled = true
      resolveCb?.({ code, state })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true
      rejectCb?.(new Error(`MCP OAuth callback timed out after ${timeoutMs}ms.`))
    }
  }, timeoutMs)
  timer.unref?.()

  const close = (): void => {
    clearTimeout(timer)
    if (!settled) {
      settled = true
      rejectCb?.(new Error("MCP OAuth callback server closed."))
    }
    try {
      server.close()
    } catch {
      // Already closed
    }
  }

  return {
    redirectUri,
    waitForCallback: () => cbPromise,
    close
  }
}

/**
 * Runs MCP OAuth 2.0 PKCE + RFC 9728 Protected Resource Metadata + RFC 8414 Authorization
 * Server Metadata + RFC 7591 Dynamic Client Registration, exchanges the authorization code,
 * and persists the token grant under `~/.openagents/psionic-code/mcp-oauth.json` (`0o600`).
 */
export async function authenticateMcpServerOAuth(
  options: AuthenticateMcpOAuthOptions
): Promise<StoredMcpOAuthGrant> {
  const homeDir = options.homeDir ?? os.homedir()
  const serverKey = normalizeServerKey(options.serverName)
  const nowMs = options.nowMs ?? Date.now()
  const doFetch = options.fetchImpl ?? fetch
  const existing = getStoredMcpOAuthGrant(homeDir, serverKey, options.resourceUrl)

  const loopback = options.authorize
    ? undefined
    : await startLoopbackOAuthCallbackServer(
        options.callbackTimeoutMs ?? DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS
      )

  try {
    const redirectUri =
      loopback?.redirectUri ?? options.redirectUri ?? "http://127.0.0.1:4302/oauth/callback"

    const discovered = await discoverAndRegisterMcpOAuth({
      resourceUrl: options.resourceUrl,
      redirectUri,
      existingOAuth: existing
        ? {
            issuer: existing.issuer,
            authorizationEndpoint: existing.authorizationEndpoint,
            tokenEndpoint: existing.tokenEndpoint,
            clientId: existing.clientId,
            redirectUri: existing.redirectUri,
            scopes: existing.scopes,
            resourceUri: existing.resourceUri
          }
        : undefined,
      clientId: options.clientId,
      scopes: options.scopes,
      clientName: options.clientName ?? "Psionic Code",
      fetchImpl: doFetch
    })

    const binding = createMcpOAuthPkceBinding({
      serverId: serverKey,
      redirectUri,
      resource: discovered.resourceUri,
      nowMs
    })

    const authorizeUrl = buildMcpOAuthAuthorizeUrl({
      authorizationEndpoint: discovered.authorizationEndpoint,
      clientId: discovered.clientId,
      scopes: discovered.scopes,
      resource: discovered.resourceUri,
      binding
    })

    const callback = options.authorize
      ? await options.authorize({
          authorizeUrl,
          redirectUri,
          state: binding.state,
          codeChallenge: binding.codeChallenge,
          config: discovered
        })
      : await (async () => {
          options.onAuthorizeUrl?.(authorizeUrl)
          return loopback!.waitForCallback()
        })()

    const exchanged = await exchangeMcpOAuthAuthorizationCode({
      binding,
      code: callback.code,
      returnedState: callback.state,
      tokenEndpoint: discovered.tokenEndpoint,
      clientId: discovered.clientId,
      clientSecret: discovered.clientSecret,
      scopes: discovered.scopes,
      fetchImpl: doFetch,
      nowMs
    })

    const grant: StoredMcpOAuthGrant = {
      serverKey,
      resourceUrl: options.resourceUrl,
      issuer: discovered.issuer,
      authorizationEndpoint: discovered.authorizationEndpoint,
      tokenEndpoint: discovered.tokenEndpoint,
      clientId: exchanged.clientId,
      ...(discovered.clientSecret !== undefined ? { clientSecret: discovered.clientSecret } : {}),
      redirectUri,
      scopes: exchanged.scopes,
      resourceUri: discovered.resourceUri,
      accessToken: exchanged.accessToken,
      ...(exchanged.refreshToken !== undefined ? { refreshToken: exchanged.refreshToken } : {}),
      tokenType: exchanged.tokenType,
      ...(exchanged.expiresAtMs !== undefined ? { expiresAtMs: exchanged.expiresAtMs } : {}),
      updatedAtMs: nowMs
    }

    writeStoredMcpOAuthGrant(homeDir, serverKey, grant)
    return grant
  } finally {
    loopback?.close()
  }
}

// --- Transports ---

interface McpTransportConnection {
  request(method: string, params?: JsonObject, timeoutMs?: number): Promise<Schema.Json | undefined>
  notify(method: string, params?: JsonObject): Promise<void>
  isClosed(): boolean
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
    }
  ) {
    const explicitEnv: Record<string, string> = {}
    for (const [k, v] of extraEnvPairs) {
      explicitEnv[k] = v
    }
    const childEnv: NodeJS.ProcessEnv = scrubSubprocessEnv(envOptions?.baseEnv ?? process.env, {
      scrubEnv: envOptions?.scrubEnv !== false,
      envAllowlist: envOptions?.envAllowlist,
      extraEnv: explicitEnv
    })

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

    // Drain stderr into a bounded buffer so noisy MCP servers never deadlock pipes or leak to stdout.
    this.child.stderr.setEncoding("utf8")
    this.child.stderr.on("data", (chunk: string) => {
      const combined = this.stderrTail + chunk
      this.stderrTail =
        combined.length > MAX_STDERR_CHARS
          ? combined.slice(combined.length - MAX_STDERR_CHARS)
          : combined
    })

    this.child.on("error", (err) => {
      this.failAll(new Error(`MCP stdio spawn failed: ${err.message}`))
    })
    this.child.on("exit", (code) => {
      const tail = this.stderrTail.trim()
      const suffix = tail.length > 0 ? ` — stderr: ${tail.slice(-240)}` : ""
      this.failAll(new Error(`MCP stdio server exited (code ${code ?? "null"})${suffix}`))
    })
  }

  getStderrTail(): string {
    return this.stderrTail
  }

  isClosed(): boolean {
    return this.closed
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

export interface HttpMcpConnectionOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly getBearerToken?: (() => Promise<string | undefined>) | undefined
  readonly onUnauthorized?: ((wwwAuthenticate: string | null) => Promise<string | undefined>) | undefined
  readonly maxRetries?: number | undefined
  readonly retryBaseDelayMs?: number | undefined
}

export class HttpMcpConnection implements McpTransportConnection {
  private readonly url: string
  private readonly headerPairs: ReadonlyArray<readonly [string, string]>
  private readonly fetchImpl: typeof fetch
  private readonly getBearerToken?: (() => Promise<string | undefined>) | undefined
  private readonly onUnauthorized?:
    | ((wwwAuthenticate: string | null) => Promise<string | undefined>)
    | undefined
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
      this.maxRetries = DEFAULT_HTTP_MAX_RETRIES
      this.retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS
    } else {
      this.fetchImpl = fetchImplOrOptions.fetchImpl ?? fetch
      this.getBearerToken = fetchImplOrOptions.getBearerToken
      this.onUnauthorized = fetchImplOrOptions.onUnauthorized
      this.maxRetries = Math.max(0, fetchImplOrOptions.maxRetries ?? DEFAULT_HTTP_MAX_RETRIES)
      this.retryBaseDelayMs = Math.max(
        0,
        fetchImplOrOptions.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
      )
    }
  }

  isClosed(): boolean {
    return this.closed
  }

  private buildHeaders(bearerToken?: string): Headers {
    const headers = new Headers()
    headers.set("content-type", "application/json")
    headers.set("accept", "application/json, text/event-stream")
    let hasExplicitAuth = false
    for (const [k, v] of this.headerPairs) {
      headers.set(k, v)
      if (k.toLowerCase() === "authorization") {
        hasExplicitAuth = true
      }
    }
    if (!hasExplicitAuth && bearerToken && bearerToken.trim().length > 0) {
      headers.set("authorization", `Bearer ${bearerToken.trim()}`)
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
    if (this.closed) {
      throw new Error("MCP HTTP connection is closed")
    }
    const id = this.nextId
    this.nextId += 1
    const payload =
      params !== undefined ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method }

    let bearerToken = await this.getBearerToken?.()
    let retriedAuth = false

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let res: Response
      try {
        res = await this.fetchImpl(this.url, {
          method: "POST",
          headers: this.buildHeaders(bearerToken),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs)
        })
      } catch (err) {
        if (attempt < this.maxRetries && !this.closed) {
          await sleepMs(computeBackoffDelayMs(attempt, this.retryBaseDelayMs))
          continue
        }
        throw err instanceof Error ? err : new Error(String(err))
      }

      const nextSession = res.headers.get("mcp-session-id")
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
        throw new McpHttpUnauthorizedError(wwwAuth, errBody)
      }

      if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < this.maxRetries && !this.closed) {
        await res.text().catch(() => "")
        await sleepMs(computeBackoffDelayMs(attempt, this.retryBaseDelayMs))
        continue
      }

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

    throw new Error(`MCP HTTP request '${method}' exhausted retries`)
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
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5_000)
      })
    } catch {
      // Notifications are best-effort
    }
  }

  close(): void {
    this.closed = true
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

function isTransientTransportError(error: unknown): boolean {
  if (error instanceof McpHttpUnauthorizedError) return false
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

export interface McpManagerOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly retryBaseDelayMs?: number | undefined
  readonly maxReconnectAttempts?: number | undefined
  readonly oauthAuthorize?: McpOAuthAuthorizeHandler | undefined
  readonly onOAuthAuthorizeUrl?: ((url: string) => void) | undefined
  /**
   * When `false`, repo-local `.mcp.json` / `.cursor/mcp.json` servers are skipped and
   * cannot be activated until workspace trust is granted (default: `true` for direct callers).
   */
  readonly trustedWorkspace?: boolean | undefined
  /** Strip sensitive parent env vars from stdio MCP child processes (default: `true`). */
  readonly scrubEnv?: boolean | undefined
  /** Explicit parent env variable names allowed through stdio MCP secret scrubbing. */
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly autoBackgroundThresholdMs?: number | undefined
  readonly toolCallTimeoutMs?: number | undefined
  readonly pluginServers?: ReadonlyArray<DiscoveredLocalMcpServer> | undefined
  readonly allowManagedMcpServersOnly?: boolean | undefined
  readonly managedMcpServerNames?: ReadonlyArray<string> | undefined
  readonly managedMcpServers?: ReadonlyArray<DiscoveredLocalMcpServer> | undefined
}

export class McpManager {
  private readonly cwd: string
  private readonly homeDir: string
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly fetchImpl: typeof fetch
  private readonly retryBaseDelayMs: number
  private readonly maxReconnectAttempts: number
  private readonly oauthAuthorize?: McpOAuthAuthorizeHandler | undefined
  private readonly onOAuthAuthorizeUrl?: ((url: string) => void) | undefined
  private trustedWorkspace: boolean
  private readonly scrubEnv: boolean
  private readonly envAllowlist: ReadonlyArray<string> | undefined
  private taskRuntime?: TaskRuntime | undefined
  private autoBackgroundThresholdMs: number
  private readonly toolCallTimeoutMs?: number | undefined
  private pluginServers: ReadonlyArray<DiscoveredLocalMcpServer>
  private allowManagedMcpServersOnly: boolean
  private managedMcpServerNames: ReadonlySet<string>
  private managedMcpServers: ReadonlyArray<DiscoveredLocalMcpServer>
  private readonly states = new Map<string, McpServerState>()
  private readonly connections = new Map<string, McpTransportConnection>()
  private readonly reconnectAttempts = new Map<string, number>()

  constructor(options: McpManagerOptions = {}) {
    this.cwd = options.cwd ?? process.cwd()
    this.homeDir = options.homeDir ?? os.homedir()
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl ?? fetch
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
    this.maxReconnectAttempts = Math.max(
      0,
      options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS
    )
    this.oauthAuthorize = options.oauthAuthorize
    this.onOAuthAuthorizeUrl = options.onOAuthAuthorizeUrl
    this.trustedWorkspace = options.trustedWorkspace ?? true
    this.scrubEnv = options.scrubEnv ?? true
    this.envAllowlist = options.envAllowlist
    this.taskRuntime = options.taskRuntime
    this.autoBackgroundThresholdMs = Math.max(
      0,
      options.autoBackgroundThresholdMs ?? DEFAULT_MCP_AUTO_BACKGROUND_MS
    )
    this.toolCallTimeoutMs = options.toolCallTimeoutMs
    this.pluginServers = options.pluginServers ? [...options.pluginServers] : []
    this.allowManagedMcpServersOnly = options.allowManagedMcpServersOnly === true
    this.managedMcpServerNames = new Set(
      (options.managedMcpServerNames ?? []).map((n) => normalizeServerKey(n))
    )
    this.managedMcpServers = options.managedMcpServers ? [...options.managedMcpServers] : []
    this.refreshDiscovery()
  }

  /**
   * Atomically replace plugin-contributed MCP server specs and refresh discovery
   * (closing connections to removed plugin servers while preserving surviving ones).
   */
  setPluginServers(
    servers: ReadonlyArray<DiscoveredLocalMcpServer>
  ): ReadonlyArray<McpServerState> {
    this.pluginServers = [...servers]
    return this.refreshDiscovery()
  }

  /**
   * Apply enterprise managed-only MCP lockout (`allowManagedMcpServersOnly`) and
   * managed server allowlist, disconnecting any non-managed servers immediately.
   */
  setManagedMcpPolicy(options: {
    readonly allowManagedMcpServersOnly: boolean
    readonly managedMcpServerNames?: ReadonlyArray<string> | undefined
    readonly managedMcpServers?: ReadonlyArray<DiscoveredLocalMcpServer> | undefined
  }): ReadonlyArray<McpServerState> {
    this.allowManagedMcpServersOnly = options.allowManagedMcpServersOnly
    this.managedMcpServerNames = new Set(
      (options.managedMcpServerNames ?? []).map((n) => normalizeServerKey(n))
    )
    if (options.managedMcpServers !== undefined) {
      this.managedMcpServers = [...options.managedMcpServers]
    }
    return this.refreshDiscovery()
  }

  isWorkspaceTrusted(): boolean {
    return this.trustedWorkspace
  }

  setWorkspaceTrusted(trusted: boolean): ReadonlyArray<McpServerState> {
    this.trustedWorkspace = trusted
    if (!trusted) {
      const resolvedCwd = path.resolve(this.cwd)
      for (const [, state] of this.states) {
        const isRepoLocal = state.spec.sources.some((src) =>
          path.resolve(src.filePath).startsWith(resolvedCwd + path.sep)
        )
        if (isRepoLocal) {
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
    if (Number.isFinite(thresholdMs)) {
      this.autoBackgroundThresholdMs = Math.max(0, thresholdMs)
    }
  }

  refreshDiscovery(): ReadonlyArray<McpServerState> {
    const psionicServers = this.allowManagedMcpServersOnly ? [] : readPsionicMcpConfig(this.homeDir)
    const discovered = discoverLocalAgentMcpServers({
      ...(this.trustedWorkspace ? { workspaceDir: this.cwd } : {}),
      homeDir: this.homeDir,
      env: this.env
    })

    const merged = new Map<string, DiscoveredLocalMcpServer>()
    const candidates = this.allowManagedMcpServersOnly
      ? [
          ...this.managedMcpServers,
          ...discovered.filter(
            (s) =>
              this.managedMcpServerNames.has(normalizeServerKey(s.name)) ||
              s.sources.some(
                (src) =>
                  src.displayPath.includes("managed-settings") ||
                  src.filePath.includes("managed-settings")
              )
          )
        ]
      : [...this.managedMcpServers, ...psionicServers, ...discovered, ...this.pluginServers]
    for (const s of candidates) {
      const k = normalizeServerKey(s.name)
      if (!merged.has(k)) {
        merged.set(k, s)
      }
    }

    for (const key of [...this.states.keys()]) {
      if (!merged.has(key)) {
        const conn = this.connections.get(key)
        if (conn) {
          conn.close()
          this.connections.delete(key)
        }
        this.reconnectAttempts.delete(key)
        this.states.delete(key)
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

  async authenticateServerOAuth(
    name: string,
    overrides: Partial<Omit<AuthenticateMcpOAuthOptions, "serverName" | "resourceUrl">> = {}
  ): Promise<StoredMcpOAuthGrant> {
    const key = normalizeServerKey(name)
    const state = this.states.get(key)
    if (!state) {
      throw new Error(`Unknown MCP server '${name}'. Run /mcp to list discovered servers.`)
    }
    if (state.spec.transport !== "http" || !state.spec.url) {
      throw new Error(`MCP server '${state.spec.name}' does not use Streamable HTTP transport.`)
    }
    return authenticateMcpServerOAuth({
      serverName: state.spec.name,
      resourceUrl: state.spec.url,
      homeDir: overrides.homeDir ?? this.homeDir,
      fetchImpl: overrides.fetchImpl ?? this.fetchImpl,
      authorize: overrides.authorize ?? this.oauthAuthorize,
      onAuthorizeUrl: overrides.onAuthorizeUrl ?? this.onOAuthAuthorizeUrl,
      clientId: overrides.clientId,
      scopes: overrides.scopes,
      clientName: overrides.clientName,
      redirectUri: overrides.redirectUri,
      nowMs: overrides.nowMs,
      callbackTimeoutMs: overrides.callbackTimeoutMs
    })
  }

  private createHttpConnection(key: string, state: McpServerState, url: string): HttpMcpConnection {
    const headerPairs = resolveEnvPairs(state.spec.headers, this.env)
    return new HttpMcpConnection(url, headerPairs, {
      fetchImpl: this.fetchImpl,
      retryBaseDelayMs: this.retryBaseDelayMs,
      getBearerToken: async () => {
        const stored = getStoredMcpOAuthGrant(this.homeDir, key, url)
        if (!stored) return undefined
        if (isMcpOAuthGrantExpired(stored) && stored.refreshToken) {
          try {
            const refreshed = await refreshMcpOAuthGrant(stored, {
              homeDir: this.homeDir,
              fetchImpl: this.fetchImpl
            })
            return refreshed.accessToken
          } catch {
            return stored.accessToken
          }
        }
        return stored.accessToken
      },
      onUnauthorized: async () => {
        const stored = getStoredMcpOAuthGrant(this.homeDir, key, url)
        if (stored?.refreshToken) {
          try {
            const refreshed = await refreshMcpOAuthGrant(stored, {
              homeDir: this.homeDir,
              fetchImpl: this.fetchImpl
            })
            return refreshed.accessToken
          } catch {
            // Fall through to full PKCE auth if authorize hook is available
          }
        }
        if (this.oauthAuthorize) {
          const grant = await authenticateMcpServerOAuth({
            serverName: state.spec.name,
            resourceUrl: url,
            homeDir: this.homeDir,
            fetchImpl: this.fetchImpl,
            authorize: this.oauthAuthorize,
            onAuthorizeUrl: this.onOAuthAuthorizeUrl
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
      conn = new StdioMcpConnection(state.spec.command, state.spec.args ?? [], envPairs, this.cwd, {
        baseEnv: this.env,
        scrubEnv: this.scrubEnv,
        envAllowlist: this.envAllowlist
      })
    } else if (state.spec.transport === "http" && state.spec.url) {
      conn = this.createHttpConnection(key, state, state.spec.url)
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
          inputSchema: isJsonObject(item.inputSchema) ? item.inputSchema : undefined,
          annotations: parseMcpToolAnnotations(item.annotations)
        })
      }
      this.connections.set(key, conn)
      this.reconnectAttempts.set(key, 0)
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

  private async tryBoundedReconnect(key: string): Promise<McpTransportConnection | undefined> {
    const state = this.states.get(key)
    if (!state || state.spec.disabled) return undefined
    const prior = this.reconnectAttempts.get(key) ?? 0
    if (prior >= this.maxReconnectAttempts) return undefined
    const nextAttempt = prior + 1
    this.reconnectAttempts.set(key, nextAttempt)
    await sleepMs(computeBackoffDelayMs(prior, this.retryBaseDelayMs))
    const reconnected = await this.connectServer(state.spec.name)
    if (!reconnected.ok) {
      this.reconnectAttempts.set(key, nextAttempt)
      return undefined
    }
    this.reconnectAttempts.set(key, 0)
    return this.connections.get(key)
  }

  disconnectServer(name: string): boolean {
    const key = normalizeServerKey(name)
    const conn = this.connections.get(key)
    if (conn) {
      conn.close()
      this.connections.delete(key)
    }
    this.reconnectAttempts.delete(key)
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
      this.reconnectAttempts.delete(key)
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
      if (!this.connections.has(key)) continue
      const safeServer = sanitizeToolIdentifier(state.spec.name)

      for (const toolSchema of state.tools) {
        const safeTool = sanitizeToolIdentifier(toolSchema.name)
        const wireName = `mcp__${safeServer}__${safeTool}`
        const parameters = convertMcpInputSchema(toolSchema.inputSchema)
        // Fail-closed defaults when annotations are absent: readOnly=false, concurrencySafe=false
        const isReadOnly = toolSchema.annotations?.readOnlyHint === true
        const isConcurrencySafe = isReadOnly
        const isDestructive = !isReadOnly && toolSchema.annotations?.destructiveHint === true

        const mcpTool: WorkspaceTool = {
          name: wireName,
          description:
            toolSchema.description ??
            `MCP tool '${toolSchema.name}' on server '${state.spec.name}'.`,
          origin: "mcp",
          parameters,
          readOnly: isReadOnly,
          concurrencySafe: isConcurrencySafe,
          destructive: isDestructive,
          isEnabled: () => this.connections.has(key),
          isConcurrencySafe: () => isConcurrencySafe,
          isReadOnly: () => isReadOnly,
          isDestructive: () => isDestructive,
          summarizeArgs: (raw) => raw.trim().slice(0, 60),
          executeRaw: (rawArgs, toolCtx) =>
            Effect.tryPromise({
              try: async () => {
                const decoded = Schema.decodeOption(JsonObjectFromString)(rawArgs.trim() || "{}")
                const args: JsonObject = Option.isSome(decoded) ? decoded.value : {}
                const rpcTimeoutMs =
                  this.toolCallTimeoutMs ??
                  (this.taskRuntime
                    ? Math.max(DEFAULT_MCP_TIMEOUT_MS, this.autoBackgroundThresholdMs + 60_000)
                    : DEFAULT_MCP_TIMEOUT_MS)
                const invokeOn = async (
                  activeConn: McpTransportConnection
                ): Promise<Schema.Json | undefined> =>
                  activeConn.request(
                    "tools/call",
                    {
                      name: toolSchema.name,
                      arguments: args
                    },
                    rpcTimeoutMs
                  )

                let activeConn = this.connections.get(key)
                if (!activeConn || activeConn.isClosed()) {
                  activeConn = await this.tryBoundedReconnect(key)
                }
                if (!activeConn) {
                  throw new Error(`MCP server '${state.spec.name}' is not connected`)
                }

                const executeCall = async (): Promise<Schema.Json | undefined> => {
                  try {
                    return await invokeOn(activeConn!)
                  } catch (err) {
                    if (isTransientTransportError(err)) {
                      const reconnected = await this.tryBoundedReconnect(key)
                      if (reconnected) {
                        return await invokeOn(reconnected)
                      }
                    }
                    throw err
                  }
                }

                const formatResult = (result: Schema.Json | undefined) => {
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
                }

                const callPromise = executeCall()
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
                      bgTimer = setTimeout(() => resolve({ kind: sentinel }), bgThresholdMs)
                      bgTimer.unref?.()
                    })
                  ])
                  if (bgTimer !== undefined) clearTimeout(bgTimer)

                  if (raced.kind === sentinel) {
                    // Prevent unhandled rejection if the underlying MCP promise fails after stop/dispose
                    callPromise.catch(() => {})
                    const task = activeTaskRuntime.launchEffectTask({
                      kind: "mcp_task",
                      label: `${state.spec.name}/${toolSchema.name}`,
                      ownerAgentId: toolCtx.agentId,
                      serverName: state.spec.name,
                      toolName: toolSchema.name,
                      run: ({ appendOutput }) =>
                        Effect.promise(() =>
                          callPromise.then(
                            (value) => {
                              const formatted = formatResult(value)
                              appendOutput(formatted.content)
                              return {
                                ok: formatted.ok,
                                ...(formatted.ok ? {} : { error: formatted.content })
                              }
                            },
                            (err) => {
                              const msg = err instanceof Error ? err.message : String(err)
                              appendOutput(`Error: ${msg}\n`)
                              return { ok: false, error: msg }
                            }
                          )
                        )
                    })
                    return {
                      ok: true,
                      preview: `backgrounded (${task.id})`,
                      content: JSON.stringify({
                        taskId: task.id,
                        outputFile: task.outputFile,
                        status: "running",
                        kind: "mcp_task",
                        server: state.spec.name,
                        tool: toolSchema.name
                      })
                    }
                  }

                  if (!raced.ok) {
                    throw raced.err
                  }
                  return formatResult(raced.value)
                }

                const result = await callPromise
                return formatResult(result)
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
