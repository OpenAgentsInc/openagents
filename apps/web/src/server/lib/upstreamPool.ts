/**
 * Persistent HTTP/1.1 Keep-Alive & HTTP/2 Upstream Connection Pool + Split-Latency Timing (`IE-06`).
 *
 * Eliminates cold TCP + TLS handshakes between the OpenAgents Inference Gateway
 * (`apps/web/src/server/routes/inferenceRoutes.ts`) and Psionic / Vertex AI upstreams,
 * records per-request socket reuse and handshake latency (`upstream_connect_ms`),
 * computes streaming inter-token latency percentiles (`P50` / `P99` ITL), and formats
 * strictly non-PII `X-OA-Timing` headers and SSE trailers (`--zdr` safe).
 */
import { once } from "node:events"
import http from "node:http"
import http2 from "node:http2"
import https from "node:https"
import { performance } from "node:perf_hooks"
import { Readable } from "node:stream"

export interface UpstreamPoolConfig {
  readonly keepAliveMsecs?: number | undefined
  readonly maxSockets?: number | undefined
  readonly maxFreeSockets?: number | undefined
  readonly maxCachedTlsSessions?: number | undefined
  readonly socketTimeoutMs?: number | undefined
  readonly http2Origins?: ReadonlySet<string> | undefined
}

export interface UpstreamTransportTelemetry {
  readonly upstreamConnectMs: number
  readonly responseHeadersMs: number
  readonly socketReused: boolean
  readonly protocol: "http/1.1" | "h2"
}

export interface UpstreamPoolStats {
  readonly activeSockets: number
  readonly freeSockets: number
  readonly pendingRequests: number
  readonly activeHttp2Sessions: number
  readonly totalRequests: number
  readonly reusedSocketRequests: number
}

export interface InferenceSplitTiming {
  readonly gatewayMs: number
  readonly upstreamConnectMs: number
  readonly queueWaitMs: number
  readonly ttftMs: number
  readonly itlP50Ms: number
  readonly itlP99Ms: number
  readonly e2eMs: number
  readonly cachedTokens: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly backendId: string
  readonly socketReused: boolean
}

const responseTelemetryMap = new WeakMap<Response, UpstreamTransportTelemetry>()

export const attachUpstreamTransportTelemetry = (
  response: Response,
  telemetry: UpstreamTransportTelemetry
): Response => {
  responseTelemetryMap.set(response, telemetry)
  return response
}

export const getUpstreamTransportTelemetry = (
  response: Response
): UpstreamTransportTelemetry | null => responseTelemetryMap.get(response) ?? null

const roundTimingMs = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.round(value * 10) / 10
}

export const computePercentileMs = (
  samples: ReadonlyArray<number>,
  percentile: number
): number => {
  if (samples.length === 0) return 0
  const sorted = [...samples].filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const clamped = Math.max(0, Math.min(100, percentile))
  const rank = Math.max(0, Math.min(sorted.length - 1, Math.ceil((clamped / 100) * sorted.length) - 1))
  return roundTimingMs(sorted[rank] ?? 0)
}

const sanitizeBackendToken = (raw: string): string => {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._:-]/g, "_")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "unknown"
}

/**
 * Formats the canonical `X-OA-Timing` header value (`IE-06`, zero PII / zero prompt content):
 * `gateway=<ms>,upstream_connect=<ms>,queue_wait=<ms>,ttft=<ms>,itl_p50=<ms>,itl_p99=<ms>,backend=<id>`
 */
export const formatOaTimingHeader = (input: {
  readonly gatewayMs: number
  readonly upstreamConnectMs: number
  readonly queueWaitMs?: number | undefined
  readonly ttftMs: number
  readonly itlP50Ms: number
  readonly itlP99Ms: number
  readonly backendId: string
}): string => {
  const gw = roundTimingMs(input.gatewayMs)
  const conn = roundTimingMs(input.upstreamConnectMs)
  const queue = roundTimingMs(input.queueWaitMs ?? 0)
  const ttft = roundTimingMs(input.ttftMs)
  const p50 = roundTimingMs(input.itlP50Ms)
  const p99 = roundTimingMs(input.itlP99Ms)
  const backend = sanitizeBackendToken(input.backendId)
  return `gateway=${gw},upstream_connect=${conn},queue_wait=${queue},ttft=${ttft},itl_p50=${p50},itl_p99=${p99},backend=${backend}`
}

/**
 * Formats an RFC-compliant SSE comment trailer carrying full stream-end split timing
 * (`ttft`, `itl_p50`, `itl_p99`, token counts, and backend ID) without altering OpenAI data frames.
 */
export const formatOaTimingSseComment = (timing: InferenceSplitTiming): string => {
  const base = formatOaTimingHeader(timing)
  const e2e = roundTimingMs(timing.e2eMs)
  const cached = Math.max(0, Math.trunc(timing.cachedTokens))
  const prompt = Math.max(0, Math.trunc(timing.promptTokens))
  const completion = Math.max(0, Math.trunc(timing.completionTokens))
  const reused = timing.socketReused ? 1 : 0
  return `: oa-timing ${base},e2e=${e2e},cached_tokens=${cached},prompt_tokens=${prompt},completion_tokens=${completion},socket_reused=${reused}\n\n`
}

export const parseUpstreamQueueWaitHeaderMs = (headers: Headers): number => {
  const raw =
    headers.get("x-psionic-queue-wait-ms") ??
    headers.get("x-queue-wait-ms") ??
    headers.get("x-oa-queue-wait-ms")
  if (!raw) return 0
  const parsed = Number(raw.trim())
  return Number.isFinite(parsed) && parsed >= 0 ? roundTimingMs(parsed) : 0
}

export const parseHttp2OriginSet = (raw: string | undefined): ReadonlySet<string> => {
  const out = new Set<string>()
  if (!raw) return out
  for (const part of raw.split(",")) {
    const trimmed = part.trim()
    if (trimmed.length === 0) continue
    try {
      const url = new URL(trimmed)
      out.add(url.origin)
    } catch {
      continue
    }
  }
  return out
}

const normalizeRequestHeaders = (initHeaders: HeadersInit | undefined): Record<string, string> => {
  const headers = new Headers(initHeaders)
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value
  })
  return out
}

const serializeRequestBody = async (
  body: BodyInit | null | undefined
): Promise<Buffer | null> => {
  if (body === null || body === undefined) return null
  if (typeof body === "string") return Buffer.from(body, "utf8")
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8")
  if (Buffer.isBuffer(body)) return body
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  const blobLike = new Response(body)
  const ab = await blobLike.arrayBuffer()
  return Buffer.from(ab)
}

const countAgentBuckets = (
  buckets: Readonly<Record<string, ReadonlyArray<unknown> | undefined>>
): number => {
  let sum = 0
  for (const list of Object.values(buckets)) {
    if (Array.isArray(list)) sum += list.length
  }
  return sum
}

export interface PooledUpstreamClient {
  readonly fetch: typeof fetch
  readonly getStats: () => UpstreamPoolStats
  readonly close: () => void
}

export const createPooledUpstreamClient = (
  config?: UpstreamPoolConfig
): PooledUpstreamClient => {
  const keepAliveMsecs = config?.keepAliveMsecs ?? 60_000
  const maxSockets = config?.maxSockets ?? 128
  const maxFreeSockets = config?.maxFreeSockets ?? 32
  const maxCachedSessions = config?.maxCachedTlsSessions ?? 128
  const socketTimeoutMs = config?.socketTimeoutMs ?? 300_000
  const activeKeepAliveMsecs = Math.max(1_000, Math.min(keepAliveMsecs, 30_000))
  const http2Origins = config?.http2Origins ?? new Set<string>()

  const httpAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs,
    maxSockets,
    maxFreeSockets,
    timeout: socketTimeoutMs,
    scheduling: "lifo"
  })

  const httpsAgent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs,
    maxSockets,
    maxFreeSockets,
    maxCachedSessions,
    timeout: socketTimeoutMs,
    scheduling: "lifo"
  })

  const http2Sessions = new Map<
    string,
    { readonly session: http2.ClientHttp2Session; readonly connectedAtMs: number }
  >()

  let totalRequests = 0
  let reusedSocketRequests = 0

  const dispatchHttp2 = async (
    targetUrl: URL,
    method: string,
    headers: Record<string, string>,
    bodyBuf: Buffer | null,
    signal: AbortSignal | null | undefined
  ): Promise<Response> => {
    const startMs = performance.now()
    let entry = http2Sessions.get(targetUrl.origin)
    let socketReused = true
    let connectDoneMs = startMs

    if (!entry || entry.session.closed || entry.session.destroyed) {
      socketReused = false
      const session = http2.connect(targetUrl.origin)
      session.once("close", () => {
        const cur = http2Sessions.get(targetUrl.origin)
        if (cur?.session === session) http2Sessions.delete(targetUrl.origin)
      })
      try {
        await once(session, "connect")
      } catch (err) {
        http2Sessions.delete(targetUrl.origin)
        throw err
      }
      connectDoneMs = performance.now()
      entry = { session, connectedAtMs: connectDoneMs }
      http2Sessions.set(targetUrl.origin, entry)
    }

    totalRequests += 1
    if (socketReused) reusedSocketRequests += 1

    const h2Headers: http2.OutgoingHttpHeaders = {
      ":method": method,
      ":path": `${targetUrl.pathname}${targetUrl.search}`,
      ":scheme": targetUrl.protocol.replace(":", ""),
      ":authority": targetUrl.host
    }
    for (const [k, v] of Object.entries(headers)) {
      if (k === "connection" || k === "keep-alive" || k === "host" || k === "transfer-encoding") {
        continue
      }
      h2Headers[k] = v
    }
    if (bodyBuf !== null && h2Headers["content-length"] === undefined) {
      h2Headers["content-length"] = String(bodyBuf.byteLength)
    }

    if (signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError")
    }

    const reqStream = entry.session.request(h2Headers)
    const onAbort = () => {
      reqStream.destroy(new DOMException("The operation was aborted.", "AbortError"))
    }
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true })
    }
    reqStream.once("close", () => {
      if (signal) signal.removeEventListener("abort", onAbort)
    })

    const responseEventPromise = once(reqStream, "response") as Promise<
      [http2.IncomingHttpHeaders & http2.IncomingHttpStatusHeader]
    >
    if (bodyBuf !== null && bodyBuf.byteLength > 0) {
      reqStream.end(bodyBuf)
    } else {
      reqStream.end()
    }

    const [respHeaders] = await responseEventPromise
    const headersMs = performance.now() - startMs
    const status = typeof respHeaders[":status"] === "number" ? respHeaders[":status"] : 200
    const outHeaders = new Headers()
    for (const [k, v] of Object.entries(respHeaders)) {
      if (k.startsWith(":") || v === undefined) continue
      if (Array.isArray(v)) {
        for (const item of v) outHeaders.append(k, String(item))
      } else {
        outHeaders.set(k, String(v))
      }
    }
    const webBody =
      status === 204 || status === 304 || method === "HEAD"
        ? null
        : (Readable.toWeb(reqStream) as unknown as ReadableStream<Uint8Array>)
    const response = new Response(webBody, { status, headers: outHeaders })
    attachUpstreamTransportTelemetry(response, {
      upstreamConnectMs: socketReused ? 0 : roundTimingMs(connectDoneMs - startMs),
      responseHeadersMs: roundTimingMs(headersMs),
      socketReused,
      protocol: "h2"
    })
    return response
  }

  const pooledFetch: typeof fetch = async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    const targetUrl = new URL(rawUrl)
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase()
    const mergedHeaders = normalizeRequestHeaders(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    const bodyBuf = await serializeRequestBody(
      init?.body !== undefined ? init.body : input instanceof Request ? input.body : null
    )
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    if (http2Origins.has(targetUrl.origin)) {
      return dispatchHttp2(targetUrl, method, mergedHeaders, bodyBuf, signal)
    }

    const isHttps = targetUrl.protocol === "https:"
    const requestFn = isHttps ? https.request : http.request
    const agent = isHttps ? httpsAgent : httpAgent

    if (mergedHeaders["connection"] === undefined) {
      mergedHeaders["connection"] = "keep-alive"
    }
    if (bodyBuf !== null && mergedHeaders["content-length"] === undefined) {
      mergedHeaders["content-length"] = String(bodyBuf.byteLength)
    }

    if (signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError")
    }

    const startMs = performance.now()
    let socketAssignedMs = startMs
    let connectCompleteMs: number | null = null
    let socketReused = false

    const clientReq = requestFn(targetUrl, {
      method,
      headers: mergedHeaders,
      agent
    })

    const onAbort = () => {
      clientReq.destroy(new DOMException("The operation was aborted.", "AbortError"))
    }
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true })
    }
    clientReq.once("close", () => {
      if (signal) signal.removeEventListener("abort", onAbort)
    })

    clientReq.once("socket", (socket) => {
      socketAssignedMs = performance.now()
      totalRequests += 1
      socket.setKeepAlive(true, activeKeepAliveMsecs)
      if (!socket.connecting) {
        socketReused = true
        reusedSocketRequests += 1
        connectCompleteMs = socketAssignedMs
      } else {
        const handshakeEvent = isHttps ? "secureConnect" : "connect"
        socket.once(handshakeEvent, () => {
          connectCompleteMs = performance.now()
        })
      }
    })

    const responseEventPromise = once(clientReq, "response") as Promise<[http.IncomingMessage]>
    if (bodyBuf !== null && bodyBuf.byteLength > 0) {
      clientReq.end(bodyBuf)
    } else {
      clientReq.end()
    }

    const [res] = await responseEventPromise
    // `events.once` detaches its error listener once headers arrive; absorb subsequent
    // client-abort destroy errors on `clientReq` so mid-stream cancellations never crash Node.
    clientReq.on("error", () => {})
    const headersMs = performance.now() - startMs
    const connectMs = socketReused
      ? roundTimingMs(Math.min(headersMs, Math.max(0, socketAssignedMs - startMs)))
      : roundTimingMs((connectCompleteMs ?? performance.now()) - startMs)

    const status = res.statusCode ?? 502
    const outHeaders = new Headers()
    for (const [k, v] of Object.entries(res.headers)) {
      if (v === undefined) continue
      if (Array.isArray(v)) {
        for (const item of v) outHeaders.append(k, item)
      } else {
        outHeaders.set(k, v)
      }
    }

    const isBodyless = status === 204 || status === 304 || method === "HEAD"
    if (isBodyless) {
      res.resume()
    }
    const webBody = isBodyless
      ? null
      : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>)

    const response = new Response(webBody, {
      status,
      statusText: res.statusMessage ?? "",
      headers: outHeaders
    })
    attachUpstreamTransportTelemetry(response, {
      upstreamConnectMs: connectMs,
      responseHeadersMs: roundTimingMs(headersMs),
      socketReused,
      protocol: "http/1.1"
    })
    return response
  }

  const getStats = (): UpstreamPoolStats => ({
    activeSockets:
      countAgentBuckets(httpAgent.sockets) + countAgentBuckets(httpsAgent.sockets),
    freeSockets:
      countAgentBuckets(httpAgent.freeSockets) + countAgentBuckets(httpsAgent.freeSockets),
    pendingRequests:
      countAgentBuckets(httpAgent.requests) + countAgentBuckets(httpsAgent.requests),
    activeHttp2Sessions: http2Sessions.size,
    totalRequests,
    reusedSocketRequests
  })

  const close = (): void => {
    httpAgent.destroy()
    httpsAgent.destroy()
    for (const { session } of http2Sessions.values()) {
      session.close()
    }
    http2Sessions.clear()
  }

  return {
    fetch: pooledFetch,
    getStats,
    close
  }
}

let sharedDefaultClient: PooledUpstreamClient | null = null

export const getSharedUpstreamClient = (
  env?: Readonly<Record<string, string | undefined>>
): PooledUpstreamClient => {
  if (sharedDefaultClient !== null) return sharedDefaultClient
  sharedDefaultClient = createPooledUpstreamClient({
    http2Origins: parseHttp2OriginSet(env?.["OA_UPSTREAM_HTTP2_ORIGINS"])
  })
  return sharedDefaultClient
}

export const resetSharedUpstreamClientForTests = (): void => {
  if (sharedDefaultClient !== null) {
    sharedDefaultClient.close()
    sharedDefaultClient = null
  }
}
