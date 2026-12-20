/**
 * Layer 3 — MCP JSON-RPC wire helpers, OAuth 2.1 PKCE token store, secret collection,
 * and resource blob-spilling utilities extracted from `mcp/client.ts` (`<= 1,500` lines).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import {
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  discoverAndRegisterMcpOAuth,
  exchangeMcpOAuthAuthorizationCode,
  refreshMcpOAuthAccessToken,
  type DiscoveredMcpOAuthConfig
} from "@openagentsinc/agent/mcp/mcpGatewayHelpers.ts"
import type { StoredMcpOAuthGrant } from "@openagentsinc/agent/mcp/mcpTypes.ts"
import {
  assertMcpWireJsonSafe,
  DuplicateJsonKeyWireError,
  parseGuardedMcpJson
} from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const DEFAULT_MCP_HELPER_TIMEOUT_MS = 15_000
const MAX_RETRY_BACKOFF_MS = 4_000
const DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS = 120_000
const OAUTH_EXPIRY_SKEW_MS = 60_000

export type JsonObject = Readonly<Record<string, Schema.Json>>
const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const JsonRpcMessageSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.Number),
      message: Schema.optionalKey(Schema.String)
    })
  )
})
export type JsonRpcMessage = typeof JsonRpcMessageSchema.Type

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
const StoredMcpOAuthStoreFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, StoredMcpOAuthGrantSchema)
)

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

export function decodeGuardedJsonRpcFrame(raw: string | Uint8Array): JsonRpcMessage | undefined {
  const decoded = Schema.decodeUnknownOption(JsonRpcMessageSchema)(parseGuardedMcpJson(raw))
  return Option.isSome(decoded) ? decoded.value : undefined
}

export function encodeGuardedJsonRpcFrame(payloadOrRaw: unknown): string {
  return typeof payloadOrRaw === "string" || payloadOrRaw instanceof Uint8Array
    ? assertMcpWireJsonSafe(payloadOrRaw)
    : assertMcpWireJsonSafe(JSON.stringify(payloadOrRaw))
}

export function parseGuardedMcpToolCallArgs(rawArgs: string | Uint8Array): JsonObject {
  if (typeof rawArgs === "string" && rawArgs.trim().length === 0) return {}
  const decoded = Schema.decodeUnknownOption(JsonObjectSchema)(parseGuardedMcpJson(rawArgs))
  if (Option.isNone(decoded)) {
    throw new DuplicateJsonKeyWireError({
      reason: "malformed_json",
      jsonPath: "$",
      byteOffset: 0,
      depth: 0,
      message: "MCP tool call arguments must decode to a JSON object."
    })
  }
  return decoded.value
}

export function trimAsciiLineBytes(bytes: Uint8Array): Uint8Array {
  let start = 0
  let end = bytes.byteLength
  while (start < end) {
    const b = bytes[start]!
    if (b === 0x20 || b === 0x09 || b === 0x0d) start += 1
    else break
  }
  while (end > start) {
    const b = bytes[end - 1]!
    if (b === 0x20 || b === 0x09 || b === 0x0d) end -= 1
    else break
  }
  return start === 0 && end === bytes.byteLength ? bytes : bytes.subarray(start, end)
}

export function sanitizeToolIdentifier(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "tool"
}

export function normalizeServerKey(name: string): string {
  return name.trim().toLowerCase()
}

export function isJsonObject(value: Schema.Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isJsonArray(value: Schema.Json | undefined): value is ReadonlyArray<Schema.Json> {
  return Array.isArray(value)
}

export function sleepMs(ms: number): Promise<void> {
  return ms <= 0
    ? Promise.resolve()
    : new Promise((resolve) => {
        const t = setTimeout(resolve, ms)
        t.unref?.()
      })
}

export function computeBackoffDelayMs(attempt: number, baseDelayMs: number): number {
  const safeBase = Math.max(0, baseDelayMs)
  return safeBase === 0 ? 0 : Math.min(MAX_RETRY_BACKOFF_MS, safeBase * 2 ** attempt)
}

export function extractMcpToolCallText(result: Schema.Json | undefined): {
  readonly ok: boolean
  readonly text: string
} {
  if (!isJsonObject(result)) return { ok: true, text: String(result ?? "") }
  const isError = result.isError === true
  if (isJsonArray(result.content)) {
    const parts: Array<string> = []
    for (const block of result.content) {
      if (isJsonObject(block) && typeof block.text === "string") parts.push(block.text)
      else if (isJsonObject(block)) parts.push(JSON.stringify(block))
    }
    const joined = parts.join("\n").trim()
    return { ok: !isError, text: joined.length > 0 ? joined : JSON.stringify(result) }
  }
  return { ok: !isError, text: JSON.stringify(result) }
}

export function mcpOAuthStorePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "mcp-oauth.json")
}

export function readStoredMcpOAuthStore(
  homeDir: string = os.homedir()
): Record<string, StoredMcpOAuthGrant> {
  const filePath = mcpOAuthStorePath(homeDir)
  if (!fs.existsSync(filePath)) return {}
  try {
    const decoded = Schema.decodeOption(StoredMcpOAuthStoreFromString)(fs.readFileSync(filePath, "utf8"))
    return Option.isSome(decoded) ? { ...decoded.value } : {}
  } catch {
    return {}
  }
}

const oauthSecretsCache = new Map<
  string,
  { readonly mtimeMs: number; readonly size: number; readonly secrets: ReadonlyArray<string> }
>()

export function collectStoredMcpOAuthSecrets(homeDir: string = os.homedir()): ReadonlyArray<string> {
  const filePath = mcpOAuthStorePath(homeDir)
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
  } catch {
    oauthSecretsCache.delete(filePath)
    return []
  }
  const cached = oauthSecretsCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.secrets
  }
  const store = readStoredMcpOAuthStore(homeDir)
  const found = new Set<string>()
  for (const grant of Object.values(store)) {
    if (grant.accessToken && grant.accessToken.trim().length > 0) found.add(grant.accessToken.trim())
    if (grant.refreshToken && grant.refreshToken.trim().length > 0) found.add(grant.refreshToken.trim())
    if (grant.clientSecret && grant.clientSecret.trim().length > 0) found.add(grant.clientSecret.trim())
  }
  const secrets = Object.freeze([...found])
  oauthSecretsCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, secrets })
  return secrets
}

function persistMcpOAuthStore(
  homeDir: string,
  store: Readonly<Record<string, StoredMcpOAuthGrant>>
): void {
  const filePath = mcpOAuthStorePath(homeDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(store, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    /* Non-POSIX */
  }
  oauthSecretsCache.delete(filePath)
}

export function getStoredMcpOAuthGrant(
  homeDir: string = os.homedir(),
  serverNameOrKey: string,
  resourceUrl?: string
): StoredMcpOAuthGrant | undefined {
  const store = readStoredMcpOAuthStore(homeDir)
  const direct = store[normalizeServerKey(serverNameOrKey)]
  if (direct) return direct
  if (resourceUrl) {
    const normalizedUrl = resourceUrl.trim().replace(/\/+$/, "").toLowerCase()
    for (const grant of Object.values(store)) {
      if (grant.resourceUrl.trim().replace(/\/+$/, "").toLowerCase() === normalizedUrl) return grant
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
  return grant.expiresAtMs !== undefined && nowMs + skewMs >= grant.expiresAtMs
}

export async function refreshMcpOAuthGrant(
  grant: StoredMcpOAuthGrant,
  options: RefreshMcpOAuthOptions = {}
): Promise<StoredMcpOAuthGrant> {
  if (!grant.refreshToken) {
    throw new Error(`MCP OAuth grant for '${grant.serverKey}' has no refresh_token.`)
  }
  const nowMs = options.nowMs ?? Date.now()
  const refreshed = await refreshMcpOAuthAccessToken({
    tokenEndpoint: grant.tokenEndpoint,
    refreshToken: grant.refreshToken,
    clientId: grant.clientId,
    clientSecret: grant.clientSecret,
    scopes: grant.scopes,
    resourceUri: grant.resourceUri,
    fallbackTokenType: grant.tokenType,
    timeoutMs: DEFAULT_MCP_HELPER_TIMEOUT_MS,
    fetchImpl: options.fetchImpl,
    nowMs
  })
  const updated: StoredMcpOAuthGrant = {
    ...grant,
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken,
    tokenType: refreshed.tokenType,
    scopes: refreshed.scopes,
    ...(refreshed.expiresAtMs !== undefined ? { expiresAtMs: refreshed.expiresAtMs } : {}),
    updatedAtMs: nowMs
  }
  if (options.persist !== false) {
    writeStoredMcpOAuthGrant(options.homeDir ?? os.homedir(), grant.serverKey, updated)
  }
  return updated
}

export async function resolveFreshAccessToken(
  homeDir: string,
  serverKey: string,
  resourceUrl: string | undefined,
  fetchImpl: typeof fetch
): Promise<string | undefined> {
  const stored = getStoredMcpOAuthGrant(homeDir, serverKey, resourceUrl)
  if (!stored) return undefined
  if (isMcpOAuthGrantExpired(stored) && stored.refreshToken) {
    try {
      return (await refreshMcpOAuthGrant(stored, { homeDir, fetchImpl })).accessToken
    } catch {
      return stored.accessToken
    }
  }
  return stored.accessToken
}

async function startLoopbackOAuthCallbackServer(timeoutMs: number): Promise<{
  readonly redirectUri: string
  readonly waitForCallback: () => Promise<{ readonly code: string; readonly state: string }>
  readonly close: () => void
}> {
  let resolveCb: ((value: { readonly code: string; readonly state: string }) => void) | undefined
  let rejectCb: ((err: Error) => void) | undefined
  let settled = false
  const cbPromise = new Promise<{ readonly code: string; readonly state: string }>((resolve, reject) => {
    resolveCb = resolve
    rejectCb = reject
  })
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
      res.end("<html><body><h3>MCP OAuth sign-in failed.</h3><p>You may close this tab.</p></body></html>")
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
    res.end(
      "<html><body><h3>MCP OAuth sign-in complete.</h3><p>You may close this tab and return to Psionic Code.</p></body></html>"
    )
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
  const redirectUri = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/oauth/callback`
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
      /* Already closed */
    }
  }
  return { redirectUri, waitForCallback: () => cbPromise, close }
}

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
    : await startLoopbackOAuthCallbackServer(options.callbackTimeoutMs ?? DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS)
  try {
    const redirectUri = loopback?.redirectUri ?? options.redirectUri ?? "http://127.0.0.1:4302/oauth/callback"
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

const MIME_EXT_MAP: Readonly<Record<string, string>> = {
  "application/json": ".json",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/html": ".html",
  "text/csv": ".csv",
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "application/xml": ".xml",
  "text/xml": ".xml",
  "application/zip": ".zip"
}

function mimeTypeToExtension(mimeType: string | undefined): string {
  if (!mimeType) return ".bin"
  const clean = mimeType.split(";")[0]?.trim().toLowerCase() ?? ""
  return MIME_EXT_MAP[clean] ?? (clean.startsWith("text/") ? ".txt" : ".bin")
}

export function spillMcpResourceBlobToDisk(
  data: Buffer,
  options: {
    readonly serverName: string
    readonly uri: string
    readonly mimeType?: string | undefined
    readonly blobSpillDir?: string | undefined
  }
): { readonly filePath: string; readonly byteLength: number; readonly sha256: string } {
  const dir = options.blobSpillDir ?? path.join(os.tmpdir(), "psionic-mcp-blobs")
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const sha256 = crypto.createHash("sha256").update(data).digest("hex")
  const filePath = path.join(
    dir,
    `${sanitizeToolIdentifier(options.serverName).slice(0, 32)}-${sha256.slice(0, 16)}${mimeTypeToExtension(options.mimeType)}`
  )
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data, { mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    /* Non-POSIX */
  }
  return { filePath, byteLength: data.byteLength, sha256 }
}
