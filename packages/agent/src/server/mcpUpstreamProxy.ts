/**
 * Last-Hop Loopback MCP OAuth Credential Proxy (`/mcp/up/:serverKey`, `#15045`).
 *
 * Mints short-lived per-subagent bearer tokens (`mcpu1.<tokenId>.<secret>`) scoped strictly
 * to allowed `serverKey`s, validates loopback-only client origin (`127.0.0.1` / `::1`),
 * strips the inbound subagent proxy token, and injects upstream OAuth `Authorization: Bearer <accessToken>`
 * (with automatic `401` token refresh) exclusively inside the parent daemon so child subagent
 * processes never receive raw OAuth access or refresh tokens in `env`, `args`, or config.
 *
 * Pure Effect v4 + Web Fetch — `0` interior `Effect.run*` escapes.
 */
import crypto from "node:crypto"
import http from "node:http"
import type net from "node:net"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  createStreamingSecretMask,
  scrubMcpOutputAndErrorFrame
} from "../sandbox/secretScrubber.ts"

export const DEFAULT_SUBAGENT_MCP_PROXY_TTL_MS = 15 * 60 * 1_000
export const MCP_UPSTREAM_PROXY_PREFIX = "/mcp/up/" as const
const PROXY_TOKEN_PREFIX = "mcpu1" as const

export interface UpstreamMcpServerTarget {
  readonly serverKey: string
  readonly serverName?: string | undefined
  readonly upstreamUrl: string
  readonly getAccessToken?:
    | (() => string | undefined | null | Promise<string | undefined | null>)
    | undefined
  readonly refreshAccessToken?:
    | ((expiredToken?: string | undefined) => Promise<string | undefined | null>)
    | undefined
  readonly getStaticHeaders?: (() => Readonly<Record<string, string>> | undefined) | undefined
  readonly getScrubSecrets?: (() => ReadonlyArray<string>) | undefined
}

export type UpstreamMcpResolver = (
  serverKey: string
) => UpstreamMcpServerTarget | undefined | Promise<UpstreamMcpServerTarget | undefined>

export interface IssueSubagentMcpProxyTokenOptions {
  readonly sessionId: string
  readonly subagentId?: string | undefined
  readonly allowedServerKeys: ReadonlyArray<string>
  readonly ttlMs?: number | undefined
  readonly nowMs?: number | undefined
}

export interface IssuedSubagentMcpProxyToken {
  readonly tokenId: string
  readonly bearerToken: string
  readonly sessionId: string
  readonly subagentId?: string | undefined
  readonly allowedServerKeys: ReadonlyArray<string>
  readonly createdAtMs: number
  readonly expiresAtMs: number
  readonly revoke: () => void
}

interface InternalSubagentProxyGrant {
  readonly tokenId: string
  readonly secretSha256: Buffer
  readonly sessionId: string
  readonly subagentId?: string | undefined
  readonly allowedServerKeys: ReadonlySet<string>
  readonly createdAtMs: number
  readonly expiresAtMs: number
  revoked: boolean
  readonly activeControllers: Set<AbortController>
}

export type ProxyTokenVerificationResult =
  | {
      readonly ok: true
      readonly grant: InternalSubagentProxyGrant
    }
  | {
      readonly ok: false
      readonly status: 401 | 403
      readonly tag: "UnauthorizedServerError" | "ForbiddenMcpUpstreamError"
      readonly message: string
    }

export function normalizeUpstreamMcpServerKey(raw: string): string {
  return raw.trim().toLowerCase()
}

function sha256Buffer(text: string): Buffer {
  return crypto.createHash("sha256").update(text, "utf8").digest()
}

function extractBearerSecret(headerValue: string | undefined): string | undefined {
  if (!headerValue) return undefined
  const m = /^Bearer\s+(\S+)$/i.exec(headerValue.trim())
  return m?.[1]
}

export function isLoopbackAuthorityHost(rawHostOrHostname: string | undefined): boolean {
  if (!rawHostOrHostname) return false
  const trimmed = rawHostOrHostname.trim().toLowerCase()
  if (!trimmed) return false
  if (trimmed.startsWith("[")) {
    const closeBracket = trimmed.indexOf("]")
    if (closeBracket < 0) return false
    const inner = trimmed.slice(1, closeBracket)
    const rest = trimmed.slice(closeBracket + 1)
    if (rest !== "" && !/^:\d+$/.test(rest)) return false
    return inner === "::1" || inner === "0:0:0:0:0:0:0:1"
  }
  const colonIdx = trimmed.indexOf(":")
  const hostname = colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed
  const portPart = colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : ""
  if (portPart !== "" && !/^\d+$/.test(portPart)) return false
  return hostname === "127.0.0.1" || hostname === "localhost"
}

export function isLoopbackSocketAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return true
  const clean = remoteAddress.trim().toLowerCase()
  return clean === "127.0.0.1" || clean === "::1" || clean === "::ffff:127.0.0.1"
}

export function extractMcpUpstreamServerKeyFromPath(pathname: string): string | null {
  if (pathname === "/mcp/up" || pathname === "/mcp/up/") {
    return ""
  }
  if (!pathname.startsWith(MCP_UPSTREAM_PROXY_PREFIX)) {
    return null
  }
  const rawTail = pathname.slice(MCP_UPSTREAM_PROXY_PREFIX.length).replace(/\/+$/, "")
  if (!rawTail) return ""
  try {
    return normalizeUpstreamMcpServerKey(decodeURIComponent(rawTail))
  } catch {
    return ""
  }
}

const FORWARDED_MCP_REQ_HEADERS = new Set([
  "accept",
  "content-type",
  "last-event-id",
  "mcp-session-id",
  "mcp-protocol-version",
  "x-openagents-account-profile"
])

function isSafeForwardedMcpRequestHeader(lowerName: string): boolean {
  return FORWARDED_MCP_REQ_HEADERS.has(lowerName) || lowerName.startsWith("mcp-")
}

function isSafeForwardedMcpResponseHeader(lowerName: string): boolean {
  return (
    lowerName === "content-type" ||
    lowerName === "cache-control" ||
    lowerName.startsWith("mcp-")
  )
}

export interface UpstreamMcpProxyRegistryOptions {
  readonly resolveUpstream?: UpstreamMcpResolver | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export class UpstreamMcpProxyRegistry {
  private readonly grants = new Map<string, InternalSubagentProxyGrant>()
  private readonly staticTargets = new Map<string, UpstreamMcpServerTarget>()
  private readonly sessionResolvers = new Map<string, UpstreamMcpResolver>()
  private dynamicResolver: UpstreamMcpResolver | undefined
  private fetchImpl: typeof fetch

  constructor(options: UpstreamMcpProxyRegistryOptions = {}) {
    this.dynamicResolver = options.resolveUpstream
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  setDynamicResolver(resolver: UpstreamMcpResolver | undefined): void {
    this.dynamicResolver = resolver
  }

  registerSessionResolver(sessionId: string, resolver: UpstreamMcpResolver): () => void {
    const cleanId = sessionId.trim()
    if (cleanId.length === 0) {
      this.dynamicResolver = resolver
      return () => {
        if (this.dynamicResolver === resolver) {
          this.dynamicResolver = undefined
        }
      }
    }
    this.sessionResolvers.set(cleanId, resolver)
    return () => {
      if (this.sessionResolvers.get(cleanId) === resolver) {
        this.sessionResolvers.delete(cleanId)
      }
    }
  }

  unregisterSessionResolver(sessionId: string): boolean {
    return this.sessionResolvers.delete(sessionId.trim())
  }

  setFetchImpl(fetchImpl: typeof fetch): void {
    this.fetchImpl = fetchImpl
  }

  getFetchImpl(): typeof fetch {
    return this.fetchImpl
  }

  registerUpstream(target: UpstreamMcpServerTarget): () => void {
    const key = normalizeUpstreamMcpServerKey(target.serverKey)
    const normalized: UpstreamMcpServerTarget = { ...target, serverKey: key }
    this.staticTargets.set(key, normalized)
    return () => {
      if (this.staticTargets.get(key) === normalized) {
        this.staticTargets.delete(key)
      }
    }
  }

  unregisterUpstream(serverKey: string): boolean {
    return this.staticTargets.delete(normalizeUpstreamMcpServerKey(serverKey))
  }

  async resolveUpstream(
    serverKey: string,
    sessionId?: string
  ): Promise<UpstreamMcpServerTarget | undefined> {
    const key = normalizeUpstreamMcpServerKey(serverKey)
    const direct = this.staticTargets.get(key)
    if (direct) return direct
    const cleanSessionId = sessionId?.trim()
    if (cleanSessionId) {
      const sessionResolver = this.sessionResolvers.get(cleanSessionId)
      if (sessionResolver) {
        return await sessionResolver(key)
      }
      if (this.dynamicResolver) {
        return await this.dynamicResolver(key)
      }
      return undefined
    }
    if (this.dynamicResolver) {
      const resolved = await this.dynamicResolver(key)
      if (resolved) return resolved
    }
    for (const resolver of this.sessionResolvers.values()) {
      const resolved = await resolver(key)
      if (resolved) return resolved
    }
    return undefined
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, grant] of this.grants.entries()) {
      if (grant.revoked || nowMs >= grant.expiresAtMs) {
        this.grants.delete(id)
      }
    }
  }

  issueToken(options: IssueSubagentMcpProxyTokenOptions): IssuedSubagentMcpProxyToken {
    const nowMs = options.nowMs ?? Date.now()
    this.pruneExpired(nowMs)
    const ttlMs = Math.max(1_000, Math.floor(options.ttlMs ?? DEFAULT_SUBAGENT_MCP_PROXY_TTL_MS))
    const expiresAtMs = nowMs + ttlMs
    const tokenId = crypto.randomBytes(8).toString("hex")
    const secret = crypto.randomBytes(24).toString("base64url")
    const bearerToken = `${PROXY_TOKEN_PREFIX}.${tokenId}.${secret}`
    const allowedSet = new Set(
      options.allowedServerKeys
        .map((k) => normalizeUpstreamMcpServerKey(k))
        .filter((k) => k.length > 0)
    )
    const grant: InternalSubagentProxyGrant = {
      tokenId,
      secretSha256: sha256Buffer(secret),
      sessionId: options.sessionId,
      ...(options.subagentId ? { subagentId: options.subagentId } : {}),
      allowedServerKeys: allowedSet,
      createdAtMs: nowMs,
      expiresAtMs,
      revoked: false,
      activeControllers: new Set()
    }
    this.grants.set(tokenId, grant)

    const revoke = (): void => {
      if (grant.revoked) return
      grant.revoked = true
      this.grants.delete(tokenId)
      for (const ctrl of [...grant.activeControllers]) {
        try {
          ctrl.abort(new Error("subagent_mcp_proxy_token_revoked"))
        } catch {
          // ignore
        }
      }
      grant.activeControllers.clear()
    }

    return {
      tokenId,
      bearerToken,
      sessionId: options.sessionId,
      ...(options.subagentId ? { subagentId: options.subagentId } : {}),
      allowedServerKeys: [...allowedSet],
      createdAtMs: nowMs,
      expiresAtMs,
      revoke
    }
  }

  revokeSessionTokens(sessionId: string): number {
    let count = 0
    for (const [id, grant] of [...this.grants.entries()]) {
      if (grant.sessionId === sessionId) {
        grant.revoked = true
        this.grants.delete(id)
        for (const ctrl of [...grant.activeControllers]) {
          try {
            ctrl.abort(new Error("subagent_mcp_proxy_token_revoked"))
          } catch {
            // ignore
          }
        }
        grant.activeControllers.clear()
        count += 1
      }
    }
    return count
  }

  verifyToken(
    authorizationHeader: string | undefined,
    serverKey: string,
    nowMs: number = Date.now()
  ): ProxyTokenVerificationResult {
    const rawBearer = extractBearerSecret(authorizationHeader)
    if (!rawBearer) {
      return {
        ok: false,
        status: 401,
        tag: "UnauthorizedServerError",
        message: "Missing or malformed subagent MCP proxy Authorization bearer token"
      }
    }
    const parts = rawBearer.split(".")
    if (parts.length !== 3 || parts[0] !== PROXY_TOKEN_PREFIX) {
      return {
        ok: false,
        status: 401,
        tag: "UnauthorizedServerError",
        message: "Invalid subagent MCP proxy token prefix"
      }
    }
    const tokenId = parts[1]!
    const candidateSecret = parts[2]!
    if (!tokenId || !candidateSecret) {
      return {
        ok: false,
        status: 401,
        tag: "UnauthorizedServerError",
        message: "Invalid subagent MCP proxy token structure"
      }
    }
    const grant = this.grants.get(tokenId)
    if (!grant || grant.revoked) {
      return {
        ok: false,
        status: 401,
        tag: "UnauthorizedServerError",
        message: "Unknown or revoked subagent MCP proxy token"
      }
    }
    const candidateDigest = sha256Buffer(candidateSecret)
    if (
      candidateDigest.byteLength !== grant.secretSha256.byteLength ||
      !crypto.timingSafeEqual(candidateDigest, grant.secretSha256)
    ) {
      return {
        ok: false,
        status: 401,
        tag: "UnauthorizedServerError",
        message: "Invalid subagent MCP proxy token secret"
      }
    }
    if (nowMs >= grant.expiresAtMs) {
      this.grants.delete(tokenId)
      return {
        ok: false,
        status: 401,
        tag: "UnauthorizedServerError",
        message: "Expired subagent MCP proxy token"
      }
    }
    const normalizedKey = normalizeUpstreamMcpServerKey(serverKey)
    if (!grant.allowedServerKeys.has(normalizedKey)) {
      return {
        ok: false,
        status: 403,
        tag: "ForbiddenMcpUpstreamError",
        message: `Subagent MCP proxy token is not authorized for upstream server '${normalizedKey}'`
      }
    }
    return { ok: true, grant }
  }
}

function makeJsonResponse(payload: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extraHeaders
    }
  })
}

/**
 * Execute a loopback `/mcp/up/:serverKey` Web `Request` against `UpstreamMcpProxyRegistry`.
 */
export async function handleLoopbackMcpUpstreamProxyWebRequest(
  request: Request,
  registry: UpstreamMcpProxyRegistry,
  options: {
    readonly nowMs?: number | undefined
    readonly remoteAddress?: string | undefined
  } = {}
): Promise<Response> {
  const parsedUrl = new URL(request.url, "http://127.0.0.1")
  const hostHeader = request.headers.get("host") ?? parsedUrl.host

  // 1. Strict loopback-only check (reject non-loopback Host/socket or gateway-forwarded headers)
  if (
    !isLoopbackAuthorityHost(parsedUrl.host) ||
    !isLoopbackAuthorityHost(hostHeader) ||
    !isLoopbackSocketAddress(options.remoteAddress) ||
    request.headers.get("x-psionic-remote-gateway") === "1" ||
    Boolean(request.headers.get("x-psionic-gateway-port")?.trim()) ||
    Boolean(request.headers.get("x-forwarded-for")?.trim()) ||
    Boolean(request.headers.get("forwarded")?.trim())
  ) {
    return makeJsonResponse(
      {
        _tag: "NonLoopbackForbiddenError",
        url: parsedUrl.pathname,
        message: "Loopback MCP credential proxy (/mcp/up/*) is restricted strictly to local 127.0.0.1 / ::1 callers"
      },
      403
    )
  }

  const serverKey = extractMcpUpstreamServerKeyFromPath(parsedUrl.pathname)
  if (serverKey === null || serverKey.length === 0) {
    return makeJsonResponse(
      {
        _tag: "InvalidRequestError",
        field: "serverKey",
        message: "Expected /mcp/up/<serverKey>"
      },
      400
    )
  }

  const method = request.method.toUpperCase()
  if (method !== "POST" && method !== "GET" && method !== "DELETE") {
    return makeJsonResponse(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: `Method '${method}' not allowed on /mcp/up/${serverKey}` }
      },
      405,
      { allow: "POST, GET, DELETE" }
    )
  }

  // 2. Scoped subagent token verification BEFORE touching upstream
  const nowMs = options.nowMs ?? Date.now()
  const verified = registry.verifyToken(
    request.headers.get("authorization") ?? undefined,
    serverKey,
    nowMs
  )
  if (!verified.ok) {
    return makeJsonResponse(
      {
        _tag: verified.tag,
        serverKey,
        message: verified.message
      },
      verified.status
    )
  }

  // 3. Resolve upstream server strictly inside parent daemon (scoped to grant.sessionId)
  const target = await registry.resolveUpstream(serverKey, verified.grant.sessionId)
  if (!target) {
    return makeJsonResponse(
      {
        _tag: "NotFoundError",
        serverKey,
        message: `Unknown upstream MCP server '${serverKey}'`
      },
      404
    )
  }

  let upstreamUrlObj: URL
  try {
    upstreamUrlObj = new URL(target.upstreamUrl)
  } catch {
    return makeJsonResponse(
      {
        _tag: "InvalidRequestError",
        field: "upstreamUrl",
        message: `Invalid upstream URL configured for MCP server '${serverKey}'`
      },
      502
    )
  }
  if (
    (upstreamUrlObj.protocol !== "https:" && upstreamUrlObj.protocol !== "http:") ||
    upstreamUrlObj.pathname.startsWith("/mcp/up/")
  ) {
    return makeJsonResponse(
      {
        _tag: "InvalidRequestError",
        field: "upstreamUrl",
        message: `Refusing unsafe or recursive upstream URL for MCP server '${serverKey}'`
      },
      502
    )
  }

  // Buffer request body once so 401 OAuth token refresh can replay cleanly
  const bodyBytes =
    method === "POST" ? new Uint8Array(await request.arrayBuffer()) : undefined

  const staticHeaders = target.getStaticHeaders?.() ?? {}
  const buildOutboundHeaders = (accessToken: string | undefined | null): Headers => {
    const h = new Headers()
    request.headers.forEach((value, rawName) => {
      const lower = rawName.toLowerCase()
      // NEVER forward the subagent's loopback proxy Authorization header!
      if (lower === "authorization") return
      if (isSafeForwardedMcpRequestHeader(lower)) {
        h.set(rawName, value)
      }
    })
    for (const [k, v] of Object.entries(staticHeaders)) {
      if (v !== undefined) {
        h.set(k, v)
      }
    }
    if (accessToken && accessToken.trim().length > 0) {
      h.set("Authorization", `Bearer ${accessToken.trim()}`)
    }
    if (!h.has("accept")) {
      h.set("Accept", "application/json, text/event-stream")
    }
    return h
  }

  const relayAbort = new AbortController()
  verified.grant.activeControllers.add(relayAbort)
  const onCallerAbort = (): void => {
    if (!relayAbort.signal.aborted) {
      relayAbort.abort(request.signal.reason)
    }
  }
  if (request.signal.aborted) {
    verified.grant.activeControllers.delete(relayAbort)
    return makeJsonResponse({ _tag: "CancelledError", message: "Request aborted" }, 499)
  }
  request.signal.addEventListener("abort", onCallerAbort, { once: true })

  const cleanupRelay = (): void => {
    verified.grant.activeControllers.delete(relayAbort)
    request.signal.removeEventListener("abort", onCallerAbort)
  }

  const fetchImpl = registry.getFetchImpl()
  let activeAccessToken = await target.getAccessToken?.()

  const collectSecretsToScrub = (): Array<string> => {
    const secrets: Array<string> = [...(target.getScrubSecrets?.() ?? [])]
    if (activeAccessToken && activeAccessToken.length >= 6) {
      secrets.push(activeAccessToken)
    }
    for (const v of Object.values(staticHeaders)) {
      const stripped = v.replace(/^Bearer\s+/i, "").trim()
      if (stripped.length >= 6) secrets.push(stripped)
    }
    return secrets
  }

  const dispatchOnce = async (token: string | undefined | null): Promise<Response> =>
    fetchImpl(upstreamUrlObj.toString(), {
      method,
      headers: buildOutboundHeaders(token),
      ...(bodyBytes !== undefined ? { body: new Uint8Array(bodyBytes) } : {}),
      redirect: "manual",
      signal: relayAbort.signal
    })

  try {
    let upstreamRes = await dispatchOnce(activeAccessToken)

    // 4. Transparent parent-side 401 OAuth refresh & single retry
    if (upstreamRes.status === 401 && target.refreshAccessToken) {
      await upstreamRes.body?.cancel().catch(() => undefined)
      const refreshed = await target.refreshAccessToken(activeAccessToken ?? undefined)
      if (refreshed && refreshed.trim().length > 0) {
        activeAccessToken = refreshed.trim()
        upstreamRes = await dispatchOnce(activeAccessToken)
      }
    }

    const outHeaders = new Headers({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    })
    upstreamRes.headers.forEach((v, k) => {
      if (isSafeForwardedMcpResponseHeader(k.toLowerCase())) {
        outHeaders.set(k, v)
      }
    })

    const secretsToScrub = collectSecretsToScrub()
    const contentType = (upstreamRes.headers.get("content-type") ?? "").toLowerCase()
    const isEventStream = contentType.includes("text/event-stream")

    if (isEventStream && upstreamRes.body) {
      const upstreamReader = upstreamRes.body.getReader()
      const streamScrubber = createStreamingSecretMask(secretsToScrub, {
        detectEncodedSecrets: true,
        flushAtWhitespace: true
      })
      const sseOutEncoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            for (;;) {
              const chunk = await upstreamReader.read()
              if (chunk.done) {
                const tail = streamScrubber.flush()
                if (tail.length > 0) {
                  controller.enqueue(sseOutEncoder.encode(tail))
                }
                cleanupRelay()
                controller.close()
                return
              }
              const masked = streamScrubber.push(chunk.value)
              if (masked.length > 0) {
                controller.enqueue(sseOutEncoder.encode(masked))
                return
              }
            }
          } catch (err) {
            cleanupRelay()
            controller.error(err)
          }
        },
        async cancel(reason) {
          cleanupRelay()
          await upstreamReader.cancel(reason).catch(() => undefined)
        }
      })
      return new Response(stream, {
        status: upstreamRes.status,
        headers: outHeaders
      })
    }

    const rawText = await upstreamRes.text()
    cleanupRelay()

    const finalText =
      rawText.length > 0
        ? scrubMcpOutputAndErrorFrame(rawText, {
            secrets: secretsToScrub,
            detectEncodedSecrets: true
          }).value
        : rawText

    return new Response(finalText, {
      status: upstreamRes.status,
      headers: outHeaders
    })
  } catch (err) {
    cleanupRelay()
    const rawMessage = err instanceof Error ? err.message : String(err)
    const safeMessage = scrubMcpOutputAndErrorFrame(rawMessage, {
      secrets: collectSecretsToScrub(),
      detectEncodedSecrets: true
    }).value
    return makeJsonResponse(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32002,
          message: `Upstream MCP proxy request failed for '${serverKey}': ${safeMessage}`
        }
      },
      502
    )
  }
}

/**
 * Pure Effect v4 `HttpServerRequest -> HttpServerResponse` adapter for `ServerFetch` (`fetch.ts`).
 */
export const handleLoopbackMcpUpstreamProxyEffect = (
  registry: UpstreamMcpProxyRegistry
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const nowMs = yield* Clock.currentTimeMillis
    const method = req.method.toUpperCase()
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v)
    }
    let bodyBytes: Uint8Array | undefined
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        bodyBytes = new Uint8Array(abOpt.value)
      }
    }
    const hostHeader = req.headers["host"] ?? "127.0.0.1"
    const fullUrl = req.url.startsWith("http://") || req.url.startsWith("https://")
      ? req.url
      : `http://${hostHeader}${req.url.startsWith("/") ? req.url : `/${req.url}`}`
    const webReq = new Request(fullUrl, {
      method,
      headers,
      ...(bodyBytes !== undefined ? { body: new Uint8Array(bodyBytes) } : {})
    })
    const webRes = yield* Effect.promise(() =>
      handleLoopbackMcpUpstreamProxyWebRequest(webReq, registry, { nowMs })
    )
    return HttpServerResponse.fromWeb(webRes)
  })

export interface StartedStandaloneMcpUpstreamProxy {
  readonly port: number
  readonly baseUrl: string
  readonly registry: UpstreamMcpProxyRegistry
  readonly close: () => Promise<void>
}

/**
 * Starts a loopback-only (`127.0.0.1:0`) HTTP listener serving `/mcp/up/:serverKey`
 * for standalone sessions when no `PsionicDaemonServer` port is bound.
 */
export async function startStandaloneLoopbackMcpUpstreamProxy(
  registry: UpstreamMcpProxyRegistry
): Promise<StartedStandaloneMcpUpstreamProxy> {
  const sockets = new Set<net.Socket>()
  const server = http.createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET"
      const rawUrl = req.url ?? "/"
      const addr = server.address() as net.AddressInfo | null
      const boundPort = addr?.port ?? 0
      const hostHeader = req.headers.host ?? `127.0.0.1:${boundPort}`
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v)
        else if (Array.isArray(v)) headers.set(k, v.join(", "))
      }
      const chunks: Array<Buffer> = []
      if (method !== "GET" && method !== "HEAD") {
        for await (const ch of req) {
          chunks.push(typeof ch === "string" ? Buffer.from(ch, "utf8") : (ch as Buffer))
        }
      }
      const bodyBytes = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const abortCtrl = new AbortController()
      const onClose = (): void => {
        if (!abortCtrl.signal.aborted) abortCtrl.abort()
      }
      req.once("aborted", onClose)
      res.once("close", onClose)
      try {
        const webReq = new Request(`http://${hostHeader}${rawUrl}`, {
          method,
          headers,
          ...(bodyBytes !== undefined ? { body: new Uint8Array(bodyBytes) } : {}),
          signal: abortCtrl.signal
        })
        const webRes = await handleLoopbackMcpUpstreamProxyWebRequest(webReq, registry, {
          remoteAddress: req.socket?.remoteAddress
        })
        const outHeaders: Record<string, string> = {}
        webRes.headers.forEach((v, k) => {
          outHeaders[k] = v
        })
        res.writeHead(webRes.status, outHeaders)
        if (!webRes.body || method === "HEAD") {
          res.end()
          return
        }
        const reader = webRes.body.getReader()
        try {
          for (;;) {
            const step = await reader.read()
            if (step.done || res.destroyed || res.writableEnded) break
            res.write(step.value)
          }
          if (!res.destroyed && !res.writableEnded) res.end()
        } finally {
          await reader.cancel().catch(() => undefined)
        }
      } catch {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(502, { "content-type": "application/json" })
          res.end(JSON.stringify({ message: "Bad gateway" }))
        }
      } finally {
        req.off("aborted", onClose)
        res.off("close", onClose)
      }
    })()
  })

  server.on("connection", (sock) => {
    sockets.add(sock)
    sock.once("close", () => sockets.delete(sock))
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })

  const boundPort = (server.address() as net.AddressInfo).port
  return {
    port: boundPort,
    baseUrl: `http://127.0.0.1:${boundPort}`,
    registry,
    close: async () => {
      for (const s of sockets) s.destroy()
      sockets.clear()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }
}
