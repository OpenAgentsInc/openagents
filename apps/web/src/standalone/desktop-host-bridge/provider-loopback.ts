// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: provider-loopback, #14322).
import type { ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import { Data, Deferred, Duration, Effect, Exit, Fiber, Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { asObj, errStatus, isObj, type UnknownRecord } from "./bridge-types.ts"
import { activeDesktopBridgePorts, redactDesktopSecrets } from "./constants-and-env.ts"
import {
  DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS,
  DESKTOP_MAX_TOKEN_BROKER_JOBS,
  buildDesktopUpstreamHeaders,
  fetchWithDesktopTimeout,
  pipeDesktopWebStreamToNodeResponse,
  type DesktopFetchLike
} from "./provider-normalizers.ts"
import {
  asDesktopRec,
  classifyDesktopUsageLimit,
  isDesktopLoopbackAddr,
  isSafeDesktopRawProxyPath,
  isSafeDesktopSubpath,
  joinDesktopBaseAndPath,
  normalizeDesktopPassthroughPath,
  resolveDesktopUpstreamOrigin,
  safeEqualDesktopSecret,
  sanitizeDesktopUpstreamSearch,
  stripDesktopModelPrefix,
  validateDesktopUpstreamModelId,
  type DesktopDefaultUpstreamOrigins,
  type DesktopProviderCredential,
  type DesktopUsageLimitInfo
} from "./provider-security-context.ts"
import {
  desktopAnthropicJsonToOpenAiJson,
  desktopAnthropicJsonToOpenAiSse,
  desktopAnthropicSseToOpenAiSse,
  desktopGeminiJsonToOpenAiJson,
  desktopGeminiSseToOpenAiSse,
  desktopOpenAiToAnthropicRequest,
  desktopOpenAiToGeminiRequest,
  normalizeDesktopOpenAiChatRequest
} from "./provider-translators.ts"

export interface DesktopResolvedExecutionLease {
  readonly provider?: string | undefined
  readonly credential?: DesktopProviderCredential | undefined
  readonly token?: string | undefined
  readonly expiresAtMs?: number | undefined
}

interface CachedExecutionLease extends DesktopResolvedExecutionLease {
  readonly expiresAtMs: number
}

export type DesktopResolveCredentialFn = (args: {
  providerAccountId: string
  provider: string
  forceRefresh: boolean
}) => Promise<DesktopResolvedExecutionLease> | DesktopResolvedExecutionLease

export interface CreateDesktopLoopbackProviderServerOptions {
  readonly origin?: string | undefined
  readonly token?: string | undefined
  readonly cookie?: string | undefined
  readonly fetchImpl?: DesktopFetchLike | undefined
  readonly resolveCredential?: DesktopResolveCredentialFn | undefined
  readonly defaultUpstreamOrigins?: DesktopDefaultUpstreamOrigins | undefined
  readonly upstreamTimeoutMs?: number | undefined
  readonly onUsageLimit?: ((limit: DesktopUsageLimitInfo) => unknown) | undefined
}

export interface DesktopLoopbackProviderServer {
  readonly baseUrl: string
  readonly port: number
  readonly providerProxySecret: string
  readonly providerTokenSecret: string
  readonly gatewaySecret: string
  bindAccount(providerAccountId: string, provider?: string): void
  close(): Promise<void>
}

export interface DesktopProjectInstructionsInput {
  readonly pinnedContext?: unknown
  readonly pinned?: unknown
  readonly memoryDoc?: unknown
  readonly recall?: unknown
}

export interface DesktopHarnessMcpGatewayConfig {
  readonly claudeMcpConfig: {
    readonly mcpServers: {
      readonly "openagents-gateway": {
        readonly type: "http"
        readonly url: string
        readonly headers: { readonly "x-oa-session-secret": string }
      }
    }
  }
  readonly codexMcpServers: {
    readonly "openagents-gateway": {
      readonly url: string
      readonly http_headers: { readonly "x-oa-session-secret": string }
    }
  }
  readonly acpMcpServers: Array<{
    readonly name: "openagents-gateway"
    readonly type: "http"
    readonly url: string
    readonly headers: Array<{ readonly name: "x-oa-session-secret"; readonly value: string }>
  }>
}

export interface DesktopJsonRpcLineTransport {
  sendRequest: (method: string, params?: unknown) => Promise<UnknownRecord>
  sendNotification: (method: string, params?: unknown) => void
  sendResponse: (id: string | number, result: unknown) => void
  sendErrorResponse: (id: string | number, code: number, message: string) => void
  flushBuffer: () => void
  failAllPending: (reason: string) => void
}

type UpstreamExecutionMode =
  | "passthrough"
  | "anthropic_chat_translate"
  | "anthropic_chat_json"
  | "google_chat_translate"
  | "google_chat_json"

class DesktopLoopbackError extends Data.TaggedError("DesktopLoopbackError")<{
  readonly message: string
  readonly status?: number | undefined
  readonly cause?: unknown
}> {}

const readJsonBodyEffect = (
  req: http.IncomingMessage,
  limitBytes: number
): Effect.Effect<Buffer<ArrayBuffer>, DesktopLoopbackError> =>
  Effect.callback<Buffer<ArrayBuffer>, DesktopLoopbackError>((resume) => {
    const chunks: Array<Buffer> = []
    let total = 0
    let settled = false
    const cleanup = (): void => {
      req.off("data", onData)
      req.off("end", onEnd)
      req.off("error", onError)
      req.off("aborted", onAborted)
    }
    const onData = (c: Buffer | string): void => {
      if (settled) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
      total += buf.length
      if (total > limitBytes) {
        settled = true
        cleanup()
        req.pause()
        resume(Effect.fail(new DesktopLoopbackError({ message: "Body too large", status: 413 })))
        return
      }
      chunks.push(buf)
    }
    const onEnd = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.succeed(Buffer.concat(chunks)))
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new DesktopLoopbackError({ message: err.message, cause: err })))
    }
    const onAborted = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new DesktopLoopbackError({ message: "Request aborted", status: 499 })))
    }
    req.on("data", onData)
    req.once("end", onEnd)
    req.once("error", onError)
    req.once("aborted", onAborted)
    return Effect.sync(() => {
      settled = true
      cleanup()
    })
  })

const listenLoopbackServerEffect = (
  server: http.Server
): Effect.Effect<void, DesktopLoopbackError> =>
  Effect.callback<void, DesktopLoopbackError>((resume) => {
    let settled = false
    const cleanup = (): void => {
      server.off("error", onError)
      server.off("listening", onListening)
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new DesktopLoopbackError({ message: err.message, cause: err })))
    }
    const onListening = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.void)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(0, "127.0.0.1")
    return Effect.sync(() => {
      settled = true
      cleanup()
    }).pipe(
      Effect.andThen(
        Effect.try({
          try: () => {
            server.close()
          },
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.catch((reason) =>
            Effect.logDebug(
              `[desktop-bridge] loopback server close on listen interrupt ignored: ${reason}`
            )
          )
        )
      )
    )
  })

const closeLoopbackServerEffect = (server: http.Server): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let settled = false
    const onClose = (): void => {
      if (settled) return
      settled = true
      resume(Effect.void)
    }
    server.close(onClose)
    return Effect.sync(() => {
      settled = true
    })
  })

export const createDesktopLoopbackProviderServer = async ({
  origin = "",
  token = "",
  cookie = "",
  fetchImpl = fetch,
  resolveCredential = undefined,
  defaultUpstreamOrigins = undefined,
  upstreamTimeoutMs = DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS,
  onUsageLimit = undefined
}: CreateDesktopLoopbackProviderServerOptions = {}): Promise<DesktopLoopbackProviderServer> => {
  const providerProxySecret = `oa_lbp_${randomBytes(24).toString("hex")}`
  const providerTokenSecret = `oa_ptk_${randomBytes(24).toString("hex")}`
  const gatewaySecret = `oa_gtw_${randomBytes(24).toString("hex")}`
  const credCache = new Map<string, CachedExecutionLease>()
  let inflightTokenBrokerJobs = 0
  let bindEpoch = 0

  const readJsonBody = (req: http.IncomingMessage, limitBytes: number): Promise<Buffer<ArrayBuffer>> =>
    desktopBridgeRuntime.runPromise(readJsonBodyEffect(req, limitBytes))

  const sendJsonRes = (res: http.ServerResponse, status: number, body: unknown): void => {
    if (res.headersSent || res.writableEnded) {
      if (!res.writableEnded && !res.destroyed) res.end()
      return
    }
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(payload))
    })
    res.end(payload)
  }

  const parseDesktopJsonObjectOr400 = (raw: Buffer): UnknownRecord => {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.toString("utf8") || "{}")
    } catch {
      throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 })
    }
    const rec = asDesktopRec(parsed)
    if (!rec) throw Object.assign(new Error("Request body must be a JSON object."), { status: 400 })
    return rec
  }

  const parseDesktopUpstreamJsonObjectOr502 = (rawText: string): UnknownRecord => {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw Object.assign(new Error("Upstream provider returned malformed JSON."), { status: 502 })
    }
    const rec = asDesktopRec(parsed)
    if (!rec) {
      throw Object.assign(new Error("Upstream provider returned non-object JSON."), { status: 502 })
    }
    return rec
  }

  let activeProviderAccountId = ""
  let activeProvider = "openagents"

  const fetchExecutionLease = async (forceRefresh = false): Promise<CachedExecutionLease> => {
    const boundId = activeProviderAccountId
    const epoch = bindEpoch
    const cached = credCache.get(boundId)
    if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) {
      return cached
    }
    if (typeof resolveCredential === "function") {
      const fresh = await resolveCredential({
        providerAccountId: boundId,
        provider: activeProvider,
        forceRefresh
      })
      const entry: CachedExecutionLease = {
        ...fresh,
        expiresAtMs: fresh.expiresAtMs || Date.now() + 5 * 60_000
      }
      if (activeProviderAccountId === boundId && bindEpoch === epoch) {
        credCache.set(boundId, entry)
      }
      return entry
    }
    if (!origin || !boundId) {
      throw new Error("No control-plane origin configured for provider execution lease.")
    }
    const authHeaders: Record<string, string> = token
      ? { authorization: `Bearer ${token}` }
      : cookie
        ? { cookie }
        : {}
    const res = await fetchWithDesktopTimeout(
      fetchImpl,
      `${origin.replace(/\/+$/, "")}/api/provider-accounts/${encodeURIComponent(boundId)}/execution-lease`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders
        },
        body: JSON.stringify({ target: "local", forceRefresh })
      },
      upstreamTimeoutMs
    )
    const text = await res.text()
    if (!res.ok) {
      throw new Error(
        redactDesktopSecrets(`Execution lease failed (HTTP ${res.status}): ${text.slice(0, 200)}`)
      )
    }
    const parsed = asObj(JSON.parse(text))
    const parsedCred = isObj(parsed.credential) ? parsed.credential : undefined
    const entry: CachedExecutionLease = {
      provider: typeof parsed.provider === "string" && parsed.provider ? parsed.provider : activeProvider,
      ...(parsedCred ? { credential: parsedCred } : {}),
      ...(typeof parsed.token === "string" ? { token: parsed.token } : {}),
      expiresAtMs:
        typeof parsed.expiresAtMs === "number" && parsed.expiresAtMs > 0
          ? parsed.expiresAtMs
          : Date.now() + 5 * 60_000
    }
    if (activeProviderAccountId === boundId && bindEpoch === epoch) {
      credCache.set(boundId, entry)
    }
    return entry
  }

  const handleDesktopLoopbackRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> => {
    if (!isDesktopLoopbackAddr(req.socket.remoteAddress)) {
      sendJsonRes(res, 403, { error: "Loopback access only" })
      return
    }

    const rawUrlPath = String(req.url || "/").split(/[?#]/, 1)[0] || ""
    if (rawUrlPath.startsWith("/local/") && !isSafeDesktopRawProxyPath(req.url)) {
      sendJsonRes(res, 400, { error: "Invalid upstream provider path" })
      return
    }

    let url: URL
    try {
      url = new URL(req.url || "/", "http://127.0.0.1")
    } catch {
      sendJsonRes(res, 400, { error: "Invalid request URL" })
      return
    }
    if (url.pathname.startsWith("/local/") && !isSafeDesktopRawProxyPath(req.url)) {
      sendJsonRes(res, 400, { error: "Invalid upstream provider path" })
      return
    }

    if (url.pathname === "/local/provider-token") {
      if (req.method !== "POST") {
        sendJsonRes(res, 405, { error: "Method not allowed; use POST" })
        return
      }
      const supplied = String(
        req.headers["x-oa-provider-token-secret"] ||
          req.headers["x-oa-session-secret"] ||
          (String(req.headers.authorization || "").toLowerCase().startsWith("bearer ")
            ? String(req.headers.authorization).slice(7)
            : "")
      ).trim()
      if (
        safeEqualDesktopSecret(supplied, providerProxySecret) ||
        safeEqualDesktopSecret(supplied, gatewaySecret) ||
        !safeEqualDesktopSecret(supplied, providerTokenSecret)
      ) {
        sendJsonRes(res, 401, { error: "Invalid provider token secret" })
        return
      }
      if (inflightTokenBrokerJobs >= DESKTOP_MAX_TOKEN_BROKER_JOBS) {
        sendJsonRes(res, 429, { error: "Token broker concurrency limit exceeded" })
        return
      }
      inflightTokenBrokerJobs += 1
      try {
        const raw = await readJsonBody(req, 4096)
        const body = raw.length > 0 ? parseDesktopJsonObjectOr400(raw) : {}
        const leased = await fetchExecutionLease(body.forceRefresh === true)
        const cred: DesktopProviderCredential = leased.credential || {}
        const credKind = typeof cred.kind === "string" ? cred.kind : ""
        const credAccessToken = typeof cred.accessToken === "string" ? cred.accessToken : ""
        let accessToken = ""
        if (credKind === "oauth_subscription" && credAccessToken) {
          accessToken = credAccessToken
        } else if (credKind === "setup_token" && credAccessToken) {
          accessToken = credAccessToken
        } else if (credKind === "vertex_adc" && credAccessToken) {
          accessToken = credAccessToken
        } else if (!credKind && typeof leased.token === "string" && leased.token) {
          accessToken = leased.token
        } else {
          sendJsonRes(res, 400, {
            error: `Credential kind "${String(cred.kind || "unknown")}" does not support short-lived access-token brokering.`
          })
          return
        }
        sendJsonRes(res, 200, {
          token: accessToken,
          tokenType: "Bearer",
          ...(leased.expiresAtMs ? { expiresAtMs: leased.expiresAtMs } : {}),
          provider: leased.provider
        })
      } catch (err) {
        if (res.headersSent || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        sendJsonRes(res, errStatus(err) ?? 502, {
          error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
        })
      } finally {
        inflightTokenBrokerJobs = Math.max(0, inflightTokenBrokerJobs - 1)
      }
      return
    }

    const gwRestMatch = /^\/local\/gateway\/(skills|search|describe|call|execute|resume|resource)$/.exec(url.pathname)
    if (url.pathname === "/local/gateway" || gwRestMatch) {
      if (req.method !== "POST") {
        sendJsonRes(res, 405, { error: "Method not allowed; use POST" })
        return
      }
      const rawAuth = String(req.headers.authorization || "").trim()
      const bearerSec = rawAuth.toLowerCase().startsWith("bearer ") ? rawAuth.slice(7).trim() : ""
      const supplied = String(
        req.headers["x-oa-session-secret"] ||
          req.headers["x-oa-gateway-secret"] ||
          req.headers["x-oa-mcp-secret"] ||
          bearerSec
      ).trim()
      if (
        safeEqualDesktopSecret(supplied, providerProxySecret) ||
        safeEqualDesktopSecret(supplied, providerTokenSecret) ||
        !safeEqualDesktopSecret(supplied, gatewaySecret)
      ) {
        sendJsonRes(res, 401, { error: "Invalid gateway secret" })
        return
      }
      if (!origin) {
        sendJsonRes(res, 503, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: "No control-plane origin configured for /local/gateway" }
        })
        return
      }
      try {
        const raw = await readJsonBody(req, 4 * 1024 * 1024)
        const targetUrl = gwRestMatch
          ? `${origin.replace(/\/+$/, "")}/api/mcp/gateway/${gwRestMatch[1]}`
          : `${origin.replace(/\/+$/, "")}/mcp/gateway`
        const upHeaders: Record<string, string> = {
          "content-type": String(req.headers["content-type"] || "application/json"),
          accept: String(req.headers.accept || "application/json, text/event-stream"),
          ...(token ? { authorization: `Bearer ${token}` } : cookie ? { cookie } : {})
        }
        for (const h of ["mcp-protocol-version", "mcp-session-id", "mcp-method", "mcp-name"]) {
          const hv = req.headers[h]
          if (typeof hv === "string" && hv.trim()) {
            upHeaders[h] = hv.trim()
          }
        }
        const upRes = await fetchWithDesktopTimeout(
          fetchImpl,
          targetUrl,
          {
            method: "POST",
            headers: upHeaders,
            ...(raw.length > 0 ? { body: raw } : {})
          },
          upstreamTimeoutMs
        )
        if (!upRes.ok) {
          const errText = await upRes.text().catch(() => "")
          sendJsonRes(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, {
            error: redactDesktopSecrets(errText.trim() || `Gateway failed with HTTP ${upRes.status}`).slice(0, 2048)
          })
          return
        }
        const resHeaders: Record<string, string> = {
          "content-type": upRes.headers.get("content-type") || "application/json; charset=utf-8",
          "cache-control": "no-store"
        }
        const mcpSid = upRes.headers.get("mcp-session-id")
        if (mcpSid) resHeaders["mcp-session-id"] = mcpSid
        const mcpVer = upRes.headers.get("mcp-protocol-version")
        if (mcpVer) resHeaders["mcp-protocol-version"] = mcpVer
        res.writeHead(upRes.status, resHeaders)
        if (upRes.body) {
          await pipeDesktopWebStreamToNodeResponse(upRes.body, res)
        } else {
          res.end(await upRes.text().catch(() => ""))
        }
      } catch (err) {
        if (res.headersSent || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        sendJsonRes(res, errStatus(err) ?? 502, {
          error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
        })
      }
      return
    }

    const pMatch = /^\/local\/providers\/(anthropic|openai|google)(\/.*)?$/.exec(url.pathname)
    if (pMatch) {
      const provider = pMatch[1] ?? ""
      const subpath = pMatch[2] || "/"
      if (!isSafeDesktopRawProxyPath(req.url) || !isSafeDesktopSubpath(subpath)) {
        sendJsonRes(res, 400, { error: "Invalid upstream provider path" })
        return
      }
      const supplied = String(
        req.headers["x-oa-session-secret"] ||
          req.headers["x-api-key"] ||
          req.headers["x-goog-api-key"] ||
          (String(req.headers.authorization || "").toLowerCase().startsWith("bearer ")
            ? String(req.headers.authorization).slice(7)
            : "")
      ).trim()
      if (!safeEqualDesktopSecret(supplied, providerProxySecret)) {
        sendJsonRes(res, 401, { error: "Invalid provider proxy secret" })
        return
      }
      if (activeProvider !== "openagents" && activeProvider !== provider) {
        sendJsonRes(res, 403, {
          error: `Session is bound to provider "${activeProvider}" and cannot proxy "${provider}".`
        })
        return
      }

      let rawBody: Buffer<ArrayBuffer> = Buffer.alloc(0)
      if (req.method !== "GET" && req.method !== "HEAD") {
        try {
          rawBody = await readJsonBody(req, 16 * 1024 * 1024)
        } catch (err) {
          sendJsonRes(res, errStatus(err) || 400, {
            error: redactDesktopSecrets(err instanceof Error ? err.message : "Failed to read body")
          })
          return
        }
      }

      const executeUpstream = async (
        forceRefresh: boolean
      ): Promise<{
        upRes: Response
        cred: DesktopProviderCredential
        mode: UpstreamExecutionMode
        model: string
      }> => {
        const leased = await fetchExecutionLease(forceRefresh)
        if (leased.provider && leased.provider !== "openagents" && leased.provider !== provider) {
          throw Object.assign(
            new Error(`Account is bound to provider "${leased.provider}" and cannot proxy "${provider}".`),
            { status: 403 }
          )
        }
        const cred: DesktopProviderCredential = leased.credential || {}
        if (cred.kind === "bedrock" && !cred.bedrockApiKey) {
          throw Object.assign(
            new Error(
              "Amazon Bedrock IAM SigV4 signing is not supported by the loopback proxy; provide a Bedrock API key."
            ),
            { status: 501 }
          )
        }
        const originRes = resolveDesktopUpstreamOrigin(provider, cred, defaultUpstreamOrigins)
        if (!originRes.ok) {
          throw Object.assign(new Error(originRes.message), { status: 400 })
        }
        const targetOrigin = originRes.origin
        const requireDesktopSafeModelId = (rawModel: unknown): string => {
          const check = validateDesktopUpstreamModelId(rawModel)
          if (!check.ok) {
            throw Object.assign(new Error(check.message), { status: 400 })
          }
          return check.value
        }
        const isChatCompletions =
          req.method === "POST" &&
          (subpath === "/chat/completions" || subpath === "/v1/chat/completions")

        if (isChatCompletions && provider === "anthropic") {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const wantsStream = parsed.stream !== false
          const anthReq = desktopOpenAiToAnthropicRequest(parsed)
          const model = typeof anthReq.model === "string" ? anthReq.model : "claude"
          const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true)
          let targetUrl: string
          let bodyPayload: unknown
          if (cred.kind === "vertex_adc") {
            const safeModel = requireDesktopSafeModelId(model)
            const vBody: UnknownRecord = { ...anthReq, anthropic_version: "vertex-2023-10-16" }
            delete vBody.model
            const loc = String(cred.gcpLocation || "us-central1").trim() || "us-central1"
            targetUrl = joinDesktopBaseAndPath(
              targetOrigin,
              `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`
            )
            headers.accept = wantsStream ? "text/event-stream" : "application/json"
            bodyPayload = vBody
          } else if (cred.kind === "bedrock" && !cred.baseUrl) {
            const safeModel = requireDesktopSafeModelId(model)
            const bBody: UnknownRecord = { ...anthReq, anthropic_version: "bedrock-2023-05-31" }
            delete bBody.model
            delete bBody.stream
            targetUrl = joinDesktopBaseAndPath(targetOrigin, `/model/${encodeURIComponent(safeModel)}/invoke`)
            headers.accept = "application/json"
            bodyPayload = bBody
          } else {
            targetUrl = joinDesktopBaseAndPath(targetOrigin, "/v1/messages")
            headers.accept = wantsStream ? "text/event-stream" : "application/json"
            bodyPayload = anthReq
          }
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            targetUrl,
            { method: "POST", headers, body: JSON.stringify(bodyPayload) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: wantsStream ? "anthropic_chat_translate" : "anthropic_chat_json", model }
        }

        if (isChatCompletions && provider === "openai") {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const normalized = normalizeDesktopOpenAiChatRequest(parsed)
          const model = typeof normalized.model === "string" ? normalized.model : "gpt-5"
          const targetUrl = joinDesktopBaseAndPath(targetOrigin, "/v1/chat/completions")
          const headers = buildDesktopUpstreamHeaders(req, "openai", cred, true)
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            targetUrl,
            { method: "POST", headers, body: JSON.stringify(normalized) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: "passthrough", model }
        }

        if (isChatCompletions && provider === "google") {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const wantsStream = parsed.stream !== false
          const { model, payload } = desktopOpenAiToGeminiRequest(parsed)
          const safeModel = requireDesktopSafeModelId(model)
          const loc = cred.kind === "vertex_adc" ? String(cred.gcpLocation || "us-central1").trim() || "us-central1" : ""
          const geminiPath =
            cred.kind === "vertex_adc"
              ? `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`
              : `/v1beta/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`
          const targetUrl = joinDesktopBaseAndPath(targetOrigin, geminiPath)
          const headers = buildDesktopUpstreamHeaders(req, "google", cred, true)
          headers.accept = wantsStream ? "text/event-stream" : "application/json"
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            targetUrl,
            { method: "POST", headers, body: JSON.stringify(payload) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: wantsStream ? "google_chat_translate" : "google_chat_json", model: safeModel }
        }

        const normalizedPath = normalizeDesktopPassthroughPath(provider, subpath)
        if (!normalizedPath) {
          throw Object.assign(
            new Error(`Unsupported proxy path "${subpath}" for provider "${provider}".`),
            { status: 404 }
          )
        }

        if (
          provider === "anthropic" &&
          req.method === "POST" &&
          normalizedPath === "/v1/messages" &&
          cred.kind === "vertex_adc"
        ) {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const model = requireDesktopSafeModelId(
            stripDesktopModelPrefix(typeof parsed.model === "string" ? parsed.model : "") ||
              "claude-sonnet-4-6"
          )
          const wantsStream = parsed.stream === true
          const vBody: UnknownRecord = { ...parsed, anthropic_version: "vertex-2023-10-16" }
          delete vBody.model
          const loc = String(cred.gcpLocation || "us-central1").trim() || "us-central1"
          const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true)
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            joinDesktopBaseAndPath(
              targetOrigin,
              `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(model)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`
            ),
            { method: "POST", headers, body: JSON.stringify(vBody) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: "passthrough", model }
        }

        if (
          provider === "anthropic" &&
          req.method === "POST" &&
          normalizedPath === "/v1/messages" &&
          cred.kind === "bedrock" &&
          !cred.baseUrl
        ) {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const model = requireDesktopSafeModelId(
            stripDesktopModelPrefix(typeof parsed.model === "string" ? parsed.model : "") ||
              "claude-sonnet-4-6"
          )
          const bBody: UnknownRecord = { ...parsed, anthropic_version: "bedrock-2023-05-31" }
          delete bBody.model
          delete bBody.stream
          const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true)
          headers.accept = "application/json"
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            joinDesktopBaseAndPath(targetOrigin, `/model/${encodeURIComponent(model)}/invoke`),
            { method: "POST", headers, body: JSON.stringify(bBody) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: "passthrough", model }
        }

        const safeSearch = sanitizeDesktopUpstreamSearch(url.search)
        const targetUrl = `${joinDesktopBaseAndPath(targetOrigin, normalizedPath)}${safeSearch}`
        const headers = buildDesktopUpstreamHeaders(req, provider, cred, false)
        const upRes = await fetchWithDesktopTimeout(
          fetchImpl,
          targetUrl,
          {
            method: req.method || "POST",
            headers,
            ...(req.method !== "GET" && req.method !== "HEAD" && rawBody.length > 0 ? { body: rawBody } : {})
          },
          upstreamTimeoutMs
        )
        return { upRes, cred, mode: "passthrough", model: "" }
      }

      try {
        let attempt = await executeUpstream(false)
        if (
          attempt.upRes.status === 401 &&
          (attempt.cred.kind === "oauth_subscription" || attempt.cred.kind === "vertex_adc")
        ) {
          await attempt.upRes.body?.cancel().catch((err: unknown) => {
            recordNonFatalError("desktop-provider-loopback", err, "retry.cancelBody")
          })
          attempt = await executeUpstream(true)
        }
        const { upRes, mode, model } = attempt
        if (!upRes.ok) {
          const rawErr = await upRes.text().catch(() => "")
          const limit = classifyDesktopUsageLimit({
            provider,
            providerAccountId: activeProviderAccountId,
            status: upRes.status,
            headers: upRes.headers,
            body: rawErr,
            text: rawErr
          })
          if (limit) {
            try {
              await onUsageLimit?.(limit)
            } catch (err) {
              recordNonFatalError("desktop-provider-loopback", err, "onUsageLimit")
            }
            const msgWithReset =
              limit.resetAtMs !== undefined && !limit.message.includes("reset_at_ms=")
                ? `${limit.message} (reset_at_ms=${limit.resetAtMs})`
                : limit.message
            sendJsonRes(res, 429, {
              error: {
                type: "rate_limit_error",
                code: "usage_limit",
                message: redactDesktopSecrets(msgWithReset),
                ...(limit.resetAtMs !== undefined ? { reset_at_ms: limit.resetAtMs } : {}),
                usage_limit: limit
              },
              ...(limit.resetAtMs !== undefined ? { reset_at_ms: limit.resetAtMs } : {}),
              usage_limit: limit
            })
            return
          }
          sendJsonRes(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, {
            error: {
              message: redactDesktopSecrets(
                rawErr.trim() || `Upstream ${provider} request failed with HTTP ${upRes.status}`
              ).slice(0, 2048),
              status: upRes.status
            }
          })
          return
        }

        if (mode === "anthropic_chat_json") {
          const rawText = await upRes.text()
          const json = parseDesktopUpstreamJsonObjectOr502(rawText)
          sendJsonRes(res, 200, desktopAnthropicJsonToOpenAiJson(json, model))
          return
        }
        if (mode === "anthropic_chat_translate") {
          const upCt = (upRes.headers.get("content-type") || "").toLowerCase()
          if (upCt.includes("application/json")) {
            const rawText = await upRes.text()
            const json = parseDesktopUpstreamJsonObjectOr502(rawText)
            const sseStream = desktopAnthropicJsonToOpenAiSse(json, model)
            res.writeHead(200, {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-store",
              connection: "keep-alive"
            })
            await pipeDesktopWebStreamToNodeResponse(sseStream, res)
            return
          }
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive"
          })
          await pipeDesktopWebStreamToNodeResponse(
            upRes.body ? desktopAnthropicSseToOpenAiSse(upRes.body, model) : null,
            res
          )
          return
        }
        if (mode === "google_chat_json") {
          const rawText = await upRes.text()
          const json = parseDesktopUpstreamJsonObjectOr502(rawText)
          sendJsonRes(res, 200, desktopGeminiJsonToOpenAiJson(json, model))
          return
        }
        if (mode === "google_chat_translate") {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive"
          })
          await pipeDesktopWebStreamToNodeResponse(
            upRes.body ? desktopGeminiSseToOpenAiSse(upRes.body, model) : null,
            res
          )
          return
        }

        res.writeHead(upRes.status, {
          "content-type": upRes.headers.get("content-type") || "application/json",
          "cache-control": "no-store"
        })
        if (upRes.body) {
          await pipeDesktopWebStreamToNodeResponse(upRes.body, res)
        } else {
          res.end(await upRes.text().catch(() => ""))
        }
      } catch (err) {
        if (res.headersSent || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        sendJsonRes(res, errStatus(err) ?? 502, {
          error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) }
        })
      }
      return
    }

    sendJsonRes(res, 404, { error: "Not found" })
  }

  const server = http.createServer((req, res) => {
    void handleDesktopLoopbackRequest(req, res).catch((err: unknown) => {
      if (res.headersSent || res.writableEnded) {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end()
          } catch {
            res.destroy()
          }
        }
        return
      }
      sendJsonRes(res, errStatus(err) ?? 500, {
        error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
      })
    })
  })

  await desktopBridgeRuntime.runPromise(listenLoopbackServerEffect(server))
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  if (port > 0) activeDesktopBridgePorts.add(port)
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    baseUrl,
    port,
    providerProxySecret,
    providerTokenSecret,
    gatewaySecret,
    bindAccount(providerAccountId: string, provider?: string): void {
      bindEpoch += 1
      activeProviderAccountId = String(providerAccountId || "")
      activeProvider = String(provider || "openagents")
      credCache.clear()
    },
    async close(): Promise<void> {
      bindEpoch += 1
      credCache.clear()
      if (port > 0) activeDesktopBridgePorts.delete(port)
      await desktopBridgeRuntime.runPromise(closeLoopbackServerEffect(server))
    }
  }
}

export const buildDesktopProjectInstructions = (
  payload: DesktopProjectInstructionsInput | UnknownRecord | null | undefined
): string => {
  const sections: Array<string> = []
  const pinned =
    typeof payload?.pinnedContext === "string"
      ? payload.pinnedContext.trim()
      : typeof payload?.pinned === "string"
        ? payload.pinned.trim()
        : ""
  if (pinned) sections.push(pinned)
  const mem = typeof payload?.memoryDoc === "string" ? payload.memoryDoc.trim() : ""
  if (mem) sections.push(`## Project Memory (MEMORY.md)\n${mem}`)
  const recall = Array.isArray(payload?.recall) ? payload.recall.slice(-4) : []
  if (recall.length > 0) {
    const lines = ["## Recent Context"]
    for (const rawPair of recall) {
      const pair = asDesktopRec(rawPair)
      if (pair?.task) lines.push(`User: ${String(pair.task).trim()}`)
      if (pair?.reply) lines.push(`Assistant: ${String(pair.reply).trim()}`)
    }
    sections.push(lines.join("\n"))
  }
  return sections.join("\n\n").trim()
}

export const splitDesktopCodexAdditionalContext = (
  text: string | null | undefined,
  maxEntryBytes = 4000
): Record<string, { kind: "application"; value: string }> => {
  const trimmed = String(text || "").trim()
  if (!trimmed) return {}
  const cap = Math.max(256, Math.min(4000, Math.floor(maxEntryBytes)))
  const out: Record<string, { kind: "application"; value: string }> = {}
  let chunkIndex = 1
  let current = ""
  let currentBytes = 0
  for (const ch of trimmed) {
    const chBytes = Buffer.byteLength(ch, "utf8")
    if (currentBytes + chBytes > cap && current.length > 0) {
      out[`oa_context_${String(chunkIndex).padStart(2, "0")}`] = { kind: "application", value: current }
      chunkIndex += 1
      current = ch
      currentBytes = chBytes
    } else {
      current += ch
      currentBytes += chBytes
    }
  }
  if (current.length > 0) {
    out[`oa_context_${String(chunkIndex).padStart(2, "0")}`] = { kind: "application", value: current }
  }
  return out
}

export const buildDesktopHarnessMcpGatewayConfig = ({
  gatewayUrl,
  sessionSecret
}: {
  readonly gatewayUrl: string
  readonly sessionSecret: string
}): DesktopHarnessMcpGatewayConfig => ({
  claudeMcpConfig: {
    mcpServers: {
      "openagents-gateway": {
        type: "http",
        url: gatewayUrl,
        headers: { "x-oa-session-secret": sessionSecret }
      }
    }
  },
  codexMcpServers: {
    "openagents-gateway": {
      url: gatewayUrl,
      http_headers: { "x-oa-session-secret": sessionSecret }
    }
  },
  acpMcpServers: [
    {
      name: "openagents-gateway",
      type: "http",
      url: gatewayUrl,
      headers: [{ name: "x-oa-session-secret", value: sessionSecret }]
    }
  ]
})

export const resolveDesktopClaudePermissionArgs = (
  mode: string | null | undefined,
  gated: boolean
): [string, string] => {
  const m = String(mode || "").trim().toLowerCase()
  if (!gated && m === "bypass") return ["--permission-mode", "bypassPermissions"]
  if (m === "plan") return ["--permission-mode", "plan"]
  if (m === "auto-accept-edits") return ["--permission-mode", "acceptEdits"]
  return ["--permission-mode", "default"]
}

export const fetchDesktopShortLivedToken = async ({
  loopbackBaseUrl,
  providerTokenSecret,
  forceRefresh = false,
  fetchImpl = fetch
}: {
  readonly loopbackBaseUrl: string
  readonly providerTokenSecret: string
  readonly forceRefresh?: boolean | undefined
  readonly fetchImpl?: DesktopFetchLike | undefined
}): Promise<{ token: string; expiresAtMs: number | undefined }> => {
  const res = await fetchWithDesktopTimeout(
    fetchImpl,
    `${loopbackBaseUrl.replace(/\/+$/, "")}/local/provider-token`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-oa-provider-token-secret": providerTokenSecret
      },
      body: JSON.stringify({ forceRefresh })
    },
    15_000
  )
  const text = await res.text()
  if (!res.ok) {
    throw new Error(
      redactDesktopSecrets(`Token broker failed (HTTP ${res.status}): ${text.slice(0, 200)}`)
    )
  }
  const parsed = asObj(JSON.parse(text))
  const tok = typeof parsed.token === "string" ? parsed.token.trim() : ""
  if (!tok) throw new Error("Token broker returned empty short-lived token.")
  return {
    token: tok,
    expiresAtMs: typeof parsed.expiresAtMs === "number" ? parsed.expiresAtMs : undefined
  }
}

export const safeDesktopUnlink = (targetPath: string | null | undefined): void => {
  if (!targetPath) return
  try {
    fs.rmSync(targetPath, { recursive: true, force: true })
  } catch (err) {
    recordNonFatalError("desktop-provider-loopback", err, `safeDesktopUnlink:${targetPath}`)
  }
}

const sendChildSignalEffect = (child: ChildProcess, sig: NodeJS.Signals): Effect.Effect<void> =>
  Effect.try({
    try: () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(sig)
      }
    },
    catch: (err) => (err instanceof Error ? err.message : String(err))
  }).pipe(
    Effect.catch((reason) =>
      Effect.logDebug(`[desktop-bridge] child.kill(${sig}) ignored: ${reason}`)
    )
  )

export const killDesktopChildGracefullyEffect = (
  child: ChildProcess | null | undefined
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    yield* sendChildSignalEffect(child, "SIGINT")

    const escalationFiber = yield* Effect.forkChild(
      Effect.sleep(Duration.millis(250)).pipe(
        Effect.andThen(sendChildSignalEffect(child, "SIGTERM")),
        Effect.andThen(Effect.sleep(Duration.millis(1_250))),
        Effect.andThen(sendChildSignalEffect(child, "SIGKILL"))
      )
    )

    yield* Effect.callback<void>((resume) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resume(Effect.void)
        return Effect.void
      }
      let settled = false
      const onExit = (): void => {
        if (settled) return
        settled = true
        child.off("exit", onExit)
        resume(Effect.void)
      }
      child.once("exit", onExit)
      return Effect.sync(() => {
        settled = true
        child.off("exit", onExit)
      })
    }).pipe(
      Effect.timeoutOption(Duration.millis(2_000)),
      Effect.asVoid,
      Effect.ensuring(Fiber.interrupt(escalationFiber))
    )
  })

export const killDesktopChildGracefully = (child: ChildProcess | null | undefined): void => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  desktopBridgeRuntime.runFork(killDesktopChildGracefullyEffect(child))
}

export const createDesktopJsonRpcLineTransport = (
  child: ChildProcess,
  onIncoming: (msg: UnknownRecord) => void,
  timeoutMs = 30_000
): DesktopJsonRpcLineTransport => {
  let nextId = 1
  const pending = new Map<number, Deferred.Deferred<UnknownRecord, DesktopLoopbackError>>()

  const writeJson = (payload: unknown): void => {
    if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8")
  }

  const processLine = (rawLine: string): void => {
    const line = String(rawLine || "").trim()
    if (!line.startsWith("{")) return
    try {
      const parsed: unknown = JSON.parse(line)
      if (isObj(parsed)) {
        const hasMethod = typeof parsed.method === "string" && parsed.method.length > 0
        const id = parsed.id
        if (!hasMethod && typeof id === "number") {
          const entry = pending.get(id)
          if (entry) {
            pending.delete(id)
            desktopBridgeRuntime.runFork(Deferred.done(entry, Exit.succeed(parsed)))
            return
          }
        }
        onIncoming(parsed)
      }
    } catch (err) {
      recordNonFatalError("desktop-provider-loopback", err, "jsonRpc.parseStdoutLine")
    }
  }

  let buf = ""
  const flushBuffer = (): void => {
    if (!buf) return
    const rem = buf
    buf = ""
    for (const part of rem.split("\n")) processLine(part)
  }

  if (child.stdout) {
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string | Buffer) => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      let nl = buf.indexOf("\n")
      while (nl !== -1) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        processLine(line)
        nl = buf.indexOf("\n")
      }
    })
    child.stdout.on("end", flushBuffer)
  }

  const failAllPending = (reason: string): void => {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id)
      desktopBridgeRuntime.runFork(
        Deferred.done(entry, Exit.fail(new DesktopLoopbackError({ message: reason })))
      )
    }
  }

  const sendRequestEffect = (
    method: string,
    params?: unknown
  ): Effect.Effect<UnknownRecord, DesktopLoopbackError> =>
    Effect.gen(function* () {
      if (
        child.killed ||
        child.exitCode !== null ||
        !child.stdin ||
        child.stdin.destroyed ||
        !child.stdin.writable
      ) {
        return yield* Effect.fail(
          new DesktopLoopbackError({
            message: `Cannot send JSON-RPC "${method}": process stdin is closed`
          })
        )
      }
      const id = nextId++
      const deferred = yield* Deferred.make<UnknownRecord, DesktopLoopbackError>()
      pending.set(id, deferred)
      writeJson({
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {})
      })
      const timed = yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
        Effect.ensuring(
          Effect.sync(() => {
            pending.delete(id)
          })
        )
      )
      if (Option.isNone(timed)) {
        return yield* Effect.fail(
          new DesktopLoopbackError({
            message: `JSON-RPC "${method}" timed out after ${timeoutMs}ms`
          })
        )
      }
      return timed.value
    })

  return {
    sendRequest: (method: string, params?: unknown): Promise<UnknownRecord> =>
      desktopBridgeRuntime.runPromise(sendRequestEffect(method, params)),
    sendNotification: (method: string, params?: unknown): void => {
      writeJson({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {})
      })
    },
    sendResponse: (id: string | number, result: unknown): void => {
      writeJson({ jsonrpc: "2.0", id, result })
    },
    sendErrorResponse: (id: string | number, code: number, message: string): void => {
      writeJson({ jsonrpc: "2.0", id, error: { code, message } })
    },
    flushBuffer,
    failAllPending
  }
}
