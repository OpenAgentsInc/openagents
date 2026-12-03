import { Effect, Queue, Stream } from "effect"
import type { DesktopOS } from "@openagentsinc/shared/desktop-bridge.ts"

export interface SyncTokenResponse {
  readonly token: string
  readonly expiresAtMs: number
  readonly issuer: string
  readonly audience: string
  readonly accountId: string
  readonly sid: string
  readonly convexUrl: string | null
}

export interface DesktopBridgeEvent {
  readonly topic: string
  readonly seq: number
  readonly payload: unknown
}

export interface DesktopBridgeInitMeta {
  readonly os: DesktopOS
  readonly appVersion: string
  readonly fullscreen?: boolean | undefined
  readonly apiOrigin?: string | undefined
  readonly convexUrl?: string | undefined
  readonly httpProxySupported?: boolean | undefined
}

export interface DesktopBridgeAdapter {
  readonly invoke: (method: string, params?: unknown) => Promise<unknown>
  readonly subscribe: (listener: (event: DesktopBridgeEvent) => void) => () => void
  readonly initMeta?: DesktopBridgeInitMeta | undefined
}

export interface DesktopHttpResponsePayload {
  readonly status: number
  readonly headers?: Record<string, string> | undefined
  readonly body?: string | undefined
  readonly bodyBase64?: string | undefined
}

export type DesktopSyncTokenResult =
  | { readonly kind: "token"; readonly token: SyncTokenResponse }
  | { readonly kind: "signed_out" }
  | { readonly kind: "fallback" }

interface PendingCall {
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface NativeWebKitMessageHandler {
  postMessage(message: unknown): void
}

interface DesktopWindowGlobals {
  __OA_DESKTOP_INIT__?: DesktopBridgeInitMeta
  __oaDesktopRecv?: (raw: unknown) => void
  webkit?: {
    messageHandlers?: {
      oaDesktop?: NativeWebKitMessageHandler
    }
  }
  chrome?: {
    webview?: {
      postMessage(message: unknown): void
      addEventListener?(type: string, listener: (ev: { data: unknown }) => void): void
    }
  }
}

let testAdapter: DesktopBridgeAdapter | null = null
let installedReceiver = false
let installedFetchBridge = false
let originalFetch: typeof globalThis.fetch | null = null
let nextReqSeq = 0
let nextSseSeq = 0
const pendingCalls = new Map<string, PendingCall>()
const eventListeners = new Set<(event: DesktopBridgeEvent) => void>()

const getGlobals = (): DesktopWindowGlobals | null => {
  if (typeof window === "undefined") return null
  return window as unknown as DesktopWindowGlobals
}

const dispatchIncoming = (raw: unknown): void => {
  let msg: unknown = raw
  if (typeof raw === "string") {
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
  }
  if (typeof msg !== "object" || msg === null) return
  const rec = msg as Record<string, unknown>

  // RPC response envelope
  if (typeof rec["id"] === "string" && typeof rec["ok"] === "boolean") {
    const id = rec["id"]
    const pending = pendingCalls.get(id)
    if (!pending) return
    pendingCalls.delete(id)
    clearTimeout(pending.timer)
    if (rec["ok"] === true) {
      pending.resolve(rec["result"])
    } else {
      const errObj = rec["error"] as Record<string, unknown> | undefined
      const errMsg =
        typeof errObj?.["message"] === "string"
          ? errObj["message"]
          : "Desktop bridge request failed"
      pending.reject(new Error(errMsg))
    }
    return
  }

  // Batched event push envelope
  if (Array.isArray(rec["events"])) {
    for (const item of rec["events"]) {
      if (typeof item !== "object" || item === null) continue
      const evRec = item as Record<string, unknown>
      if (typeof evRec["topic"] !== "string") continue
      const ev: DesktopBridgeEvent = {
        topic: evRec["topic"],
        seq: typeof evRec["seq"] === "number" ? evRec["seq"] : 0,
        payload: evRec["payload"]
      }
      for (const listener of eventListeners) {
        try {
          listener(ev)
        } catch {
          // isolate subscriber failures
        }
      }
    }
  }
}

const ensureNativeReceiver = (): void => {
  if (installedReceiver) return
  const g = getGlobals()
  if (!g) return
  g.__oaDesktopRecv = dispatchIncoming
  if (g.chrome?.webview?.addEventListener) {
    g.chrome.webview.addEventListener("message", (ev) => dispatchIncoming(ev.data))
  }
  installedReceiver = true
}

export const setDesktopBridgeTestAdapter = (adapter: DesktopBridgeAdapter | null): void => {
  testAdapter = adapter
}

export const isDesktopHost = (): boolean => {
  if (testAdapter !== null) return true
  const g = getGlobals()
  if (!g) return false
  return Boolean(
    g.__OA_DESKTOP_INIT__ ||
      g.webkit?.messageHandlers?.oaDesktop ||
      g.chrome?.webview?.postMessage
  )
}

export const getInitialDesktopMeta = (): DesktopBridgeInitMeta | null => {
  if (testAdapter !== null) {
    return (
      testAdapter.initMeta ?? {
        os: "macos",
        appVersion: "1.0.0-test",
        fullscreen: false
      }
    )
  }
  const g = getGlobals()
  return g?.__OA_DESKTOP_INIT__ ?? null
}

const postNativeMessage = (envelope: Record<string, unknown>): boolean => {
  const g = getGlobals()
  if (!g) return false
  if (g.webkit?.messageHandlers?.oaDesktop) {
    g.webkit.messageHandlers.oaDesktop.postMessage(envelope)
    return true
  }
  if (g.chrome?.webview?.postMessage) {
    g.chrome.webview.postMessage(envelope)
    return true
  }
  return false
}

export const invokeDesktopRpc = <T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000
): Promise<T> => {
  if (testAdapter !== null) {
    return testAdapter.invoke(method, params) as Promise<T>
  }
  ensureNativeReceiver()
  return new Promise<T>((resolve, reject) => {
    nextReqSeq += 1
    const id = `req_${nextReqSeq}`
    const timer = setTimeout(() => {
      pendingCalls.delete(id)
      reject(new Error(`DesktopBridge timeout calling ${method}`))
    }, timeoutMs)
    pendingCalls.set(id, {
      resolve: (v) => resolve(v as T),
      reject,
      timer
    })
    const sent = postNativeMessage({ v: 1, id, method, params })
    if (!sent) {
      pendingCalls.delete(id)
      clearTimeout(timer)
      reject(new Error(`DesktopBridge unavailable for ${method}`))
    }
  })
}

export const invokeDesktopRpcEffect = <T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000
): Effect.Effect<T, Error> =>
  Effect.tryPromise({
    try: () => invokeDesktopRpc<T>(method, params, timeoutMs),
    catch: (err) => (err instanceof Error ? err : new Error(String(err)))
  })

export const subscribeDesktopEvents = (
  listener: (event: DesktopBridgeEvent) => void
): (() => void) => {
  if (testAdapter !== null) {
    return testAdapter.subscribe(listener)
  }
  ensureNativeReceiver()
  eventListeners.add(listener)
  return () => {
    eventListeners.delete(listener)
  }
}

export const desktopEventStream = (): Stream.Stream<DesktopBridgeEvent> =>
  Stream.callback<DesktopBridgeEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        subscribeDesktopEvents((ev) => {
          Queue.offerUnsafe(queue, ev)
        })
      ),
      (unsub) => Effect.sync(() => unsub())
    )
  )

const isUnsupportedBridgeError = (err: unknown): boolean => {
  const msg = err instanceof Error ? err.message : String(err)
  return /unknown desktopbridge method|not implemented|unsupported/i.test(msg)
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const STRIPPED_REQUEST_HEADERS = new Set(["authorization", "cookie", "host", "origin"])

const normalizeResponseStatus = (raw: unknown): number =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= 200 && raw <= 599 ? raw : 502

const isNullBodyStatus = (status: number): boolean =>
  status === 204 || status === 205 || status === 304

const normalizeOptionalUrl = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim().replace(/\/+$/, "")
  return trimmed.length > 0 && /^https?:\/\//i.test(trimmed) ? trimmed : null
}

const parseDesktopSyncTokenGrantShape = (raw: unknown): SyncTokenResponse | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const token = rec["token"]
  const expiresAtMs = rec["expiresAtMs"]
  const accountId = rec["accountId"]
  const sid = rec["sid"]
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    typeof accountId !== "string" ||
    accountId.length === 0
  ) {
    return null
  }
  return {
    token,
    expiresAtMs,
    issuer: typeof rec["issuer"] === "string" ? rec["issuer"] : "",
    audience: typeof rec["audience"] === "string" ? rec["audience"] : "",
    accountId,
    sid: typeof sid === "string" ? sid : "",
    convexUrl: normalizeOptionalUrl(rec["convexUrl"])
  }
}

const parseDesktopSyncTokenGrant = (raw: unknown): SyncTokenResponse | null => {
  const grant = parseDesktopSyncTokenGrantShape(raw)
  if (grant === null || grant.expiresAtMs <= Date.now()) return null
  return grant
}

/**
 * Opens an external `http:`/`https:` URL in the host OS default browser via
 * `shell.openExternal`, falling back to `window.open` when running outside
 * a supporting native Desktop host.
 */
export const openDesktopExternalUrl = async (url: string): Promise<void> => {
  if (typeof url !== "string" || CONTROL_CHAR_RE.test(url)) return
  const clean = url.trim()
  if (clean.length === 0) return
  let parsed: URL
  try {
    parsed = new URL(clean)
  } catch {
    return
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname.length === 0
  ) {
    return
  }
  const safeUrl = parsed.toString()
  if (isDesktopHost()) {
    try {
      await invokeDesktopRpc("shell.openExternal", { url: safeUrl }, 10_000)
      return
    } catch {
      // fall through to browser window.open
    }
  }
  if (typeof window !== "undefined") {
    window.open(safeUrl, "_blank", "noopener,noreferrer")
  }
}

/**
 * Fetches an Option A1 RS256 Convex sync token directly from the native Desktop host
 * (`account.getSyncToken` RPC) when supported. Returns `{ kind: "signed_out" }` when the
 * host explicitly reports no signed-in account, or `{ kind: "fallback" }` so
 * `ConvexBrowserClient` can seamlessly fall back to bridged `POST /api/auth/sync-token`.
 */
export const invokeDesktopSyncToken = async (
  forceRefresh = false
): Promise<DesktopSyncTokenResult> => {
  if (!isDesktopHost()) {
    return { kind: "fallback" }
  }
  const checkExplicitSignedOut = async (): Promise<DesktopSyncTokenResult> => {
    try {
      const status = await invokeDesktopRpc<{ readonly signedIn?: unknown }>(
        "account.getStatus",
        {},
        5_000
      )
      if (status && typeof status === "object" && status.signedIn === false) {
        return { kind: "signed_out" }
      }
    } catch {
      // ignore status probe failure and let HTTP fallback decide
    }
    return { kind: "fallback" }
  }

  try {
    const res = await invokeDesktopRpc<unknown>(
      "account.getSyncToken",
      { forceRefresh },
      15_000
    )
    if (res === null) {
      return { kind: "signed_out" }
    }
    if (typeof res === "object" && !Array.isArray(res)) {
      const rec = res as Record<string, unknown>
      if (rec["signedIn"] === false) {
        return { kind: "signed_out" }
      }
      const shaped = parseDesktopSyncTokenGrantShape(rec)
      if (shaped !== null) {
        if (shaped.expiresAtMs > Date.now()) {
          return { kind: "token", token: shaped }
        }
        // Native host returned an expired grant: retry once with forceRefresh: true
        if (!forceRefresh) {
          const refreshed = await invokeDesktopRpc<unknown>(
            "account.getSyncToken",
            { forceRefresh: true },
            15_000
          )
          if (refreshed === null) {
            return { kind: "signed_out" }
          }
          if (typeof refreshed === "object" && !Array.isArray(refreshed)) {
            const refreshedRec = refreshed as Record<string, unknown>
            if (refreshedRec["signedIn"] === false) {
              return { kind: "signed_out" }
            }
            const freshGrant = parseDesktopSyncTokenGrant(refreshedRec)
            if (freshGrant !== null) {
              return { kind: "token", token: freshGrant }
            }
          }
        }
        return { kind: "fallback" }
      }
    }
    return await checkExplicitSignedOut()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/signed.?out|unauthenticated|\b401\b/i.test(msg)) {
      return { kind: "signed_out" }
    }
    if (isUnsupportedBridgeError(err)) {
      return await checkExplicitSignedOut()
    }
    return { kind: "fallback" }
  }
}

const resolveProxiedApiPath = (input: RequestInfo | URL): string | null => {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url
  if (raw.length === 0 || CONTROL_CHAR_RE.test(raw)) return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.includes("\\") || trimmed.startsWith("//")) {
    return null
  }
  if (trimmed.startsWith("/")) {
    try {
      const normalized = new URL(trimmed, "https://openagents.invalid")
      if (
        normalized.origin === "https://openagents.invalid" &&
        normalized.pathname.startsWith("/api/")
      ) {
        return `${normalized.pathname}${normalized.search}`
      }
    } catch {
      return null
    }
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.username !== "" || parsed.password !== "") {
      return null
    }
    const expectedDesktopHost =
      typeof window !== "undefined" &&
      window.location?.protocol === "openagents:" &&
      typeof window.location?.host === "string" &&
      window.location.host.length > 0
        ? window.location.host.toLowerCase()
        : "app"
    const isAllowedDesktopScheme =
      parsed.protocol === "openagents:" &&
      parsed.host.toLowerCase() === expectedDesktopHost
    const isAllowedHttpSameOrigin =
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      typeof window !== "undefined" &&
      typeof window.location?.origin === "string" &&
      window.location.origin !== "null" &&
      parsed.origin === window.location.origin
    if (
      (isAllowedDesktopScheme || isAllowedHttpSameOrigin) &&
      parsed.pathname.startsWith("/api/")
    ) {
      return `${parsed.pathname}${parsed.search}`
    }
  } catch {
    // non-API URL
  }
  return null
}

const headersToRecord = (
  input: RequestInfo | URL,
  init?: RequestInit
): Record<string, string> => {
  const out: Record<string, string> = {}
  const setSafe = (key: string, value: string) => {
    const lower = key.toLowerCase()
    if (STRIPPED_REQUEST_HEADERS.has(lower)) return
    out[lower] = value
  }
  const collect = (h: HeadersInit | undefined) => {
    if (!h) return
    if (h instanceof Headers) {
      h.forEach((value, key) => {
        setSafe(key, value)
      })
      return
    }
    if (Array.isArray(h)) {
      for (const [key, value] of h) {
        setSafe(key, value)
      }
      return
    }
    for (const [key, value] of Object.entries(h)) {
      if (value !== undefined) {
        setSafe(key, value)
      }
    }
  }
  if (typeof Request !== "undefined" && input instanceof Request) {
    collect(input.headers)
  }
  collect(init?.headers)
  return out
}

const readBodyText = async (
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<string | undefined> => {
  if (init?.body !== undefined && init.body !== null) {
    if (typeof init.body === "string") return init.body
    if (init.body instanceof URLSearchParams) return init.body.toString()
    if (typeof Blob !== "undefined" && init.body instanceof Blob) {
      return await init.body.text()
    }
    if (init.body instanceof ArrayBuffer || ArrayBuffer.isView(init.body)) {
      return new TextDecoder().decode(init.body)
    }
    return String(init.body)
  }
  if (typeof Request !== "undefined" && input instanceof Request) {
    const method = (init?.method ?? input.method ?? "GET").toUpperCase()
    if (method !== "GET" && method !== "HEAD") {
      try {
        const text = await input.clone().text()
        return text.length > 0 ? text : undefined
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

const decodeBase64ToBytes = (b64: string): Uint8Array => {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

const makeCloudProxyUnavailableResponse = (): Response =>
  new Response(
    JSON.stringify({
      error: "OpenAgents Cloud proxy unavailable on this desktop host.",
      code: "cloud_offline"
    }),
    {
      status: 503,
      headers: { "content-type": "application/json" }
    }
  )

const isHttpWindowOrigin = (): boolean =>
  typeof window !== "undefined" &&
  (window.location?.protocol === "http:" || window.location?.protocol === "https:")

const handleUnsupportedDesktopProxy = (
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  baseFetch: typeof globalThis.fetch
): Promise<Response> => {
  if (isHttpWindowOrigin()) {
    return baseFetch(input, init)
  }
  return Promise.resolve(makeCloudProxyUnavailableResponse())
}

const raceWithAbort = <T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined
): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(new DOMException("The operation was aborted.", "AbortError"))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("The operation was aborted.", "AbortError"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener("abort", onAbort)
        reject(err)
      }
    )
  })
}

const openBridgedSseResponse = async (
  path: string,
  headers: Record<string, string>,
  signal: AbortSignal | null | undefined
): Promise<Response> => {
  nextSseSeq += 1
  const streamId = `dsse_${nextSseSeq}`
  const encoder = new TextEncoder()
  let closed = false
  let unsubscribe: (() => void) | null = null
  let onAbort: (() => void) | null = null

  const detachAbortListener = () => {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort)
      onAbort = null
    }
  }

  const closeRemote = () => {
    if (closed) return
    closed = true
    detachAbortListener()
    unsubscribe?.()
    unsubscribe = null
    void invokeDesktopRpc("http.sseClose", { streamId }, 5_000).catch(() => {})
  }

  let closeStream = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      closeStream = () => {
        try {
          controller.close()
        } catch {
          // noop
        }
      }
      unsubscribe = subscribeDesktopEvents((ev) => {
        if (closed) return
        const payload =
          typeof ev.payload === "object" && ev.payload !== null
            ? (ev.payload as Record<string, unknown>)
            : null
        if (!payload || payload["streamId"] !== streamId) return
        if (ev.topic === "http.sseChunk") {
          const text = typeof payload["chunk"] === "string" ? payload["chunk"] : ""
          if (text.length > 0) {
            try {
              controller.enqueue(encoder.encode(text))
            } catch {
              closeRemote()
            }
          }
          return
        }
        if (ev.topic === "http.sseEnd") {
          closed = true
          detachAbortListener()
          unsubscribe?.()
          unsubscribe = null
          try {
            controller.close()
          } catch {
            // already closed
          }
          return
        }
        if (ev.topic === "http.sseError") {
          const msg =
            typeof payload["message"] === "string" ? payload["message"] : "SSE stream failed"
          closed = true
          detachAbortListener()
          unsubscribe?.()
          unsubscribe = null
          try {
            controller.error(new Error(msg))
          } catch {
            // already errored
          }
        }
      })

      if (signal) {
        if (signal.aborted) {
          closeRemote()
          closeStream()
        } else {
          onAbort = () => {
            onAbort = null
            closeRemote()
            closeStream()
          }
          signal.addEventListener("abort", onAbort, { once: true })
        }
      }
    },
    cancel() {
      closeRemote()
    }
  })

  try {
    const openResult = await raceWithAbort(
      invokeDesktopRpc<{ readonly status?: number }>(
        "http.sseOpen",
        { streamId, path, headers },
        20_000
      ),
      signal
    )
    const status =
      openResult?.status === undefined ? 200 : normalizeResponseStatus(openResult.status)
    if (isNullBodyStatus(status)) {
      closeRemote()
      closeStream()
      return new Response(null, {
        status,
        headers: { "content-type": "text/event-stream" }
      })
    }
    if (status < 200 || status >= 300) {
      closeRemote()
      closeStream()
      return new Response("", {
        status,
        headers: { "content-type": "text/event-stream" }
      })
    }
    return new Response(stream, {
      status,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store"
      }
    })
  } catch (err) {
    closeRemote()
    closeStream()
    throw err
  }
}

/**
 * Installs a transparent `globalThis.fetch` bridge for `/api/...` calls inside the
 * native Desktop WebView (`openagents://` / `WKWebView` / `WebKitGTK` / `WebView2`)
 * so every `@effect/ui` cloud query, command, SSE stream, and Convex sync-token request
 * is signed natively by the host without exposing tokens to WebView JS storage.
 *
 * Only invoked from `src/client/entry.desktop.ts` (never implicitly on import) so tests
 * mocking `globalThis.fetch` directly remain isolated.
 */
export const installDesktopFetchBridge = (): (() => void) => {
  if (installedFetchBridge || typeof globalThis.fetch !== "function") {
    return () => {}
  }
  const baseFetch = globalThis.fetch.bind(globalThis)
  originalFetch = baseFetch
  installedFetchBridge = true

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const apiPath = resolveProxiedApiPath(input)
    if (apiPath === null || !isDesktopHost()) {
      return baseFetch(input, init)
    }

    const signal =
      init?.signal !== undefined
        ? init.signal
        : typeof Request !== "undefined" && input instanceof Request
          ? input.signal
          : undefined

    if (signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError")
    }

    const meta = getInitialDesktopMeta()
    if (meta?.httpProxySupported === false) {
      return handleUnsupportedDesktopProxy(input, init, baseFetch)
    }

    const method = (
      init?.method ??
      (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")
    ).toUpperCase()
    const headers = headersToRecord(input, init)
    const accept = (headers["accept"] ?? "").toLowerCase()
    const qIdx = apiPath.indexOf("?")
    const pathname = qIdx >= 0 ? apiPath.slice(0, qIdx) : apiPath
    const isSse =
      method === "GET" &&
      (accept.includes("text/event-stream") || pathname.endsWith("/stream"))

    if (isSse) {
      try {
        return await openBridgedSseResponse(apiPath, headers, signal)
      } catch (err) {
        if (isUnsupportedBridgeError(err)) {
          return handleUnsupportedDesktopProxy(input, init, baseFetch)
        }
        throw err
      }
    }

    const body = await readBodyText(input, init)
    let result: DesktopHttpResponsePayload
    try {
      result = await raceWithAbort(
        invokeDesktopRpc<DesktopHttpResponsePayload>(
          "http.request",
          {
            method,
            path: apiPath,
            headers,
            ...(body !== undefined ? { body } : {})
          },
          60_000
        ),
        signal
      )
    } catch (err) {
      if (isUnsupportedBridgeError(err)) {
        return handleUnsupportedDesktopProxy(input, init, baseFetch)
      }
      throw err
    }

    const status = normalizeResponseStatus(result?.status)
    const respHeaders = new Headers()
    if (result?.headers && typeof result.headers === "object") {
      for (const [k, v] of Object.entries(result.headers)) {
        if (typeof v === "string") {
          respHeaders.set(k, v)
        }
      }
    }
    if (isNullBodyStatus(status)) {
      return new Response(null, { status, headers: respHeaders })
    }
    if (typeof result?.bodyBase64 === "string") {
      try {
        const bytes = decodeBase64ToBytes(result.bodyBase64)
        const buf = new ArrayBuffer(bytes.byteLength)
        new Uint8Array(buf).set(bytes)
        return new Response(buf, { status, headers: respHeaders })
      } catch {
        return new Response(
          JSON.stringify({
            error: "Invalid base64 response body from desktop host proxy.",
            code: "invalid_proxy_response"
          }),
          {
            status: 502,
            headers: { "content-type": "application/json" }
          }
        )
      }
    }
    return new Response(typeof result?.body === "string" ? result.body : "", {
      status,
      headers: respHeaders
    })
  }

  return () => {
    if (originalFetch !== null) {
      globalThis.fetch = originalFetch
      originalFetch = null
    }
    installedFetchBridge = false
  }
}
