import { Data, Effect, Queue, Stream } from "effect"
import {
  parseOpenAgentsDeepLink,
  type ApsEnvironment,
  type MobilePushDevicePublic,
  type ParsedOpenAgentsDeepLink,
  type RegisterMobilePushDeviceRequest,
  type RotateMobilePushTokensRequest
} from "@openagentsinc/shared/mobile-notifications.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export type MobileOS = "ios" | "android"

export interface MobileBridgeEvent {
  readonly topic: string
  readonly seq: number
  readonly payload: unknown
}

export interface MobileBridgeInitMeta {
  readonly os: MobileOS
  readonly appVersion: string
  readonly buildNumber?: string | undefined
  readonly apiOrigin?: string | undefined
  readonly initialConversationId?: string | undefined
}

export interface MobileBridgeAdapter {
  readonly invoke: (method: string, params?: unknown) => Promise<unknown>
  readonly subscribe: (listener: (event: MobileBridgeEvent) => void) => () => void
  readonly initMeta?: MobileBridgeInitMeta | undefined
}

export interface MobileHttpResponsePayload {
  readonly status: number
  readonly headers?: Record<string, string> | undefined
  readonly body?: string | undefined
  readonly bodyBase64?: string | undefined
}

interface PendingCall {
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface NativeWebKitMessageHandler {
  postMessage(message: unknown): void
}

interface NativeAndroidBridge {
  postMessage(jsonMessage: string): void
}

interface MobileWindowGlobals {
  __OA_MOBILE_INIT__?: MobileBridgeInitMeta
  __oaMobileRecv?: (raw: unknown) => void
  __oaAndroidBridge?: NativeAndroidBridge
  webkit?: {
    messageHandlers?: {
      oaMobile?: NativeWebKitMessageHandler
    }
  }
}

let testAdapter: MobileBridgeAdapter | null = null
let installedReceiver = false
let installedFetchBridge = false
let originalFetch: typeof globalThis.fetch | null = null
let nextReqSeq = 0
let nextSseSeq = 0
const pendingCalls = new Map<string, PendingCall>()
const eventListeners = new Set<(event: MobileBridgeEvent) => void>()

const getGlobals = (): MobileWindowGlobals | null => {
  if (typeof window === "undefined") return null
  return window as unknown as MobileWindowGlobals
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
          : "Mobile bridge request failed"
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
      const ev: MobileBridgeEvent = {
        topic: evRec["topic"],
        seq: typeof evRec["seq"] === "number" ? evRec["seq"] : 0,
        payload: evRec["payload"]
      }
      for (const listener of eventListeners) {
        try {
          listener(ev)
        } catch (err) { recordNonFatalError("MobileBridge", err) }
      }
    }
  }
}

const ensureNativeReceiver = (): void => {
  if (installedReceiver) return
  const g = getGlobals()
  if (!g) return
  g.__oaMobileRecv = dispatchIncoming
  installedReceiver = true
}

export const setMobileBridgeTestAdapter = (adapter: MobileBridgeAdapter | null): void => {
  testAdapter = adapter
}

export const isMobileHost = (): boolean => {
  if (testAdapter !== null) return true
  const g = getGlobals()
  if (!g) return false
  return Boolean(
    g.__OA_MOBILE_INIT__ ||
      g.webkit?.messageHandlers?.oaMobile ||
      g.__oaAndroidBridge
  )
}

export const getInitialMobileMeta = (): MobileBridgeInitMeta | null => {
  if (testAdapter !== null) {
    return (
      testAdapter.initMeta ?? {
        os: "ios",
        appVersion: "1.0.0-test",
        apiOrigin: "https://openagents.com"
      }
    )
  }
  const g = getGlobals()
  return g?.__OA_MOBILE_INIT__ ?? null
}

const postNativeMessage = (envelope: Record<string, unknown>): boolean => {
  const g = getGlobals()
  if (!g) return false
  if (g.webkit?.messageHandlers?.oaMobile) {
    g.webkit.messageHandlers.oaMobile.postMessage(envelope)
    return true
  }
  if (g.__oaAndroidBridge && typeof g.__oaAndroidBridge.postMessage === "function") {
    g.__oaAndroidBridge.postMessage(JSON.stringify(envelope))
    return true
  }
  return false
}

export const invokeMobileRpc = <T = unknown>(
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
    const id = `mreq_${nextReqSeq}`
    const timer = setTimeout(() => {
      pendingCalls.delete(id)
      reject(new Error(`MobileBridge timeout calling ${method}`))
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
      reject(new Error(`MobileBridge unavailable for ${method}`))
    }
  })
}

export class MobileBridgeError extends Data.TaggedError("MobileBridgeError")<{
  readonly method: string
  readonly message: string
}> {
  constructor(method: string, message: string) {
    super({ method, message })
  }
}

export const invokeMobileRpcEffect = <T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000
): Effect.Effect<T, MobileBridgeError> =>
  Effect.tryPromise({
    try: () => invokeMobileRpc<T>(method, params, timeoutMs),
    catch: (err) =>
      err instanceof MobileBridgeError
        ? err
        : new MobileBridgeError(method, err instanceof Error ? err.message : String(err))
  })

export const subscribeMobileEvents = (
  listener: (event: MobileBridgeEvent) => void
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

export const mobileEventStream = (): Stream.Stream<MobileBridgeEvent> =>
  Stream.callback<MobileBridgeEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        subscribeMobileEvents((ev) => {
          Queue.offerUnsafe(queue, ev)
        })
      ),
      (unsub) => Effect.sync(() => unsub())
    )
  )

export const triggerMobileHaptic = (style: "light" | "medium" | "selection" = "light"): void => {
  if (!isMobileHost()) return
  void invokeMobileRpc("mobile.haptic", { style }, 5_000).catch((err) => { recordNonFatalError("MobileBridge", err) })
}

export interface MobileNativePushTokensResult {
  readonly deviceId: string
  readonly platform?: MobileOS | undefined
  readonly deviceName?: string | undefined
  readonly appVersion?: string | undefined
  readonly bundleId?: string | undefined
  readonly apsEnvironment?: ApsEnvironment | undefined
  readonly pushToken?: string | null | undefined
  readonly liveActivityPushToStartToken?: string | null | undefined
  readonly liveActivityUpdateToken?: string | null | undefined
  readonly liveActivityId?: string | null | undefined
  readonly permissionStatus?: "authorized" | "denied" | "provisional" | "not_determined" | undefined
}

export interface MobilePushTokenRotationEvent {
  readonly kind: "push_token" | "live_activity_push_to_start" | "live_activity_update"
  readonly deviceId?: string | undefined
  readonly token: string | null
  readonly liveActivityId?: string | null | undefined
  readonly apsEnvironment?: ApsEnvironment | undefined
  readonly bundleId?: string | undefined
}

const cleanTokenStr = (v: unknown): string | null | undefined => {
  if (v === null) return null
  if (typeof v !== "string") return undefined
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : null
}

const cleanOptMetaStr = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const cleanApsEnv = (v: unknown): ApsEnvironment | undefined =>
  v === "sandbox" || v === "production" ? v : undefined

/**
 * Requests push notification + iOS Live Activity token registration from the native
 * `openagents-ios` (or Android) host shell via `MobileBridge`.
 */
export const requestMobilePushRegistration = async (
  opts?: { readonly requestPermission?: boolean | undefined }
): Promise<MobileNativePushTokensResult | null> => {
  if (!isMobileHost()) return null
  const meta = getInitialMobileMeta()
  const method = opts?.requestPermission === false ? "mobile.push.getTokens" : "mobile.push.register"
  try {
    const raw = await invokeMobileRpc<Record<string, unknown>>(
      method,
      { requestPermission: opts?.requestPermission !== false },
      15_000
    )
    if (!raw || typeof raw !== "object") return null
    const deviceId =
      cleanOptMetaStr(raw["deviceId"]) ??
      `${meta?.os ?? "ios"}-${meta?.buildNumber ?? "device"}`
    const platform: MobileOS =
      raw["platform"] === "android"
        ? "android"
        : raw["platform"] === "ios"
          ? "ios"
          : (meta?.os ?? "ios")
    const apsEnvironment = cleanApsEnv(raw["apsEnvironment"])
    const deviceName = cleanOptMetaStr(raw["deviceName"])
    const appVersion = cleanOptMetaStr(raw["appVersion"]) ?? meta?.appVersion
    const bundleId = cleanOptMetaStr(raw["bundleId"])
    const pushToken = cleanTokenStr(raw["pushToken"])
    const liveActivityPushToStartToken = cleanTokenStr(raw["liveActivityPushToStartToken"])
    const liveActivityUpdateToken = cleanTokenStr(raw["liveActivityUpdateToken"])
    const liveActivityId = cleanTokenStr(raw["liveActivityId"])
    const perm = raw["permissionStatus"]
    const permissionStatus =
      perm === "authorized" ||
      perm === "denied" ||
      perm === "provisional" ||
      perm === "not_determined"
        ? perm
        : undefined
    return {
      deviceId,
      platform,
      ...(deviceName !== undefined ? { deviceName } : {}),
      ...(appVersion !== undefined ? { appVersion } : {}),
      ...(bundleId !== undefined ? { bundleId } : {}),
      ...(apsEnvironment !== undefined ? { apsEnvironment } : {}),
      ...(pushToken !== undefined ? { pushToken } : {}),
      ...(liveActivityPushToStartToken !== undefined ? { liveActivityPushToStartToken } : {}),
      ...(liveActivityUpdateToken !== undefined ? { liveActivityUpdateToken } : {}),
      ...(liveActivityId !== undefined ? { liveActivityId } : {}),
      ...(permissionStatus !== undefined ? { permissionStatus } : {})
    }
  } catch {
    return null
  }
}

/**
 * Syncs a native device push/Live-Activity token bundle with `/api/mobile/push/devices`.
 */
export const syncMobilePushRegistrationToServer = async (
  registration: RegisterMobilePushDeviceRequest,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): Promise<MobilePushDevicePublic | null> => {
  try {
    const res = await fetchImpl("/api/mobile/push/devices", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      credentials: "same-origin",
      body: JSON.stringify(registration)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { readonly device?: MobilePushDevicePublic }
    return data.device ?? null
  } catch {
    return null
  }
}

/**
 * Rotates APNs/FCM push or Live Activity push-to-start/update tokens on the server.
 */
export const rotateMobilePushTokensOnServer = async (
  deviceId: string,
  patch: RotateMobilePushTokensRequest,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): Promise<MobilePushDevicePublic | null> => {
  const cleanId = deviceId.trim()
  if (cleanId.length === 0) return null
  try {
    const res = await fetchImpl(
      `/api/mobile/push/devices/${encodeURIComponent(cleanId)}/tokens`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        credentials: "same-origin",
        body: JSON.stringify(patch)
      }
    )
    if (!res.ok) return null
    const data = (await res.json()) as { readonly device?: MobilePushDevicePublic }
    return data.device ?? null
  } catch {
    return null
  }
}

/**
 * Subscribes to native APNs/FCM and iOS ActivityKit Live Activity token rotation events
 * emitted by the `openagents-ios` / Android host shell.
 */
export const subscribeMobilePushTokenRotation = (
  listener: (event: MobilePushTokenRotationEvent) => void
): (() => void) =>
  subscribeMobileEvents((ev) => {
    const payload =
      typeof ev.payload === "object" && ev.payload !== null
        ? (ev.payload as Record<string, unknown>)
        : null
    if (!payload) return

    if (ev.topic === "mobile.pushTokenRotated") {
      const token = cleanTokenStr(payload["pushToken"] ?? payload["token"])
      if (token === undefined) return
      const deviceId = cleanOptMetaStr(payload["deviceId"])
      const apsEnvironment = cleanApsEnv(payload["apsEnvironment"])
      const bundleId = cleanOptMetaStr(payload["bundleId"])
      listener({
        kind: "push_token",
        token,
        ...(deviceId !== undefined ? { deviceId } : {}),
        ...(apsEnvironment !== undefined ? { apsEnvironment } : {}),
        ...(bundleId !== undefined ? { bundleId } : {})
      })
      return
    }

    if (ev.topic === "mobile.liveActivityPushToStartToken") {
      const token = cleanTokenStr(
        payload["liveActivityPushToStartToken"] ?? payload["token"]
      )
      if (token === undefined) return
      const deviceId = cleanOptMetaStr(payload["deviceId"])
      const apsEnvironment = cleanApsEnv(payload["apsEnvironment"])
      const bundleId = cleanOptMetaStr(payload["bundleId"])
      listener({
        kind: "live_activity_push_to_start",
        token,
        ...(deviceId !== undefined ? { deviceId } : {}),
        ...(apsEnvironment !== undefined ? { apsEnvironment } : {}),
        ...(bundleId !== undefined ? { bundleId } : {})
      })
      return
    }

    if (ev.topic === "mobile.liveActivityUpdateToken") {
      const token = cleanTokenStr(payload["liveActivityUpdateToken"] ?? payload["token"])
      if (token === undefined) return
      const deviceId = cleanOptMetaStr(payload["deviceId"])
      const liveActivityId = cleanTokenStr(payload["liveActivityId"])
      const apsEnvironment = cleanApsEnv(payload["apsEnvironment"])
      const bundleId = cleanOptMetaStr(payload["bundleId"])
      listener({
        kind: "live_activity_update",
        token,
        ...(deviceId !== undefined ? { deviceId } : {}),
        ...(liveActivityId !== undefined ? { liveActivityId } : {}),
        ...(apsEnvironment !== undefined ? { apsEnvironment } : {}),
        ...(bundleId !== undefined ? { bundleId } : {})
      })
    }
  })

/**
 * Installs automatic push + iOS Live Activity token sync and rotation hooks for the
 * mobile WKWebView shell (`entry.mobile.ts`).
 */
export const installMobilePushBridge = (opts?: {
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly onDeepLink?: ((parsed: ParsedOpenAgentsDeepLink) => void) | undefined
}): (() => void) => {
  if (!isMobileHost()) return () => {}
  const fetchImpl = opts?.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const meta = getInitialMobileMeta()
  let lastKnownDeviceId: string | null = null

  const syncInitial = async (): Promise<void> => {
    const tokens = await requestMobilePushRegistration({ requestPermission: false })
    if (!tokens) return
    lastKnownDeviceId = tokens.deviceId
    await syncMobilePushRegistrationToServer(
      {
        deviceId: tokens.deviceId,
        platform: tokens.platform ?? meta?.os ?? "ios",
        ...(tokens.deviceName !== undefined ? { deviceName: tokens.deviceName } : {}),
        ...(tokens.appVersion !== undefined ? { appVersion: tokens.appVersion } : {}),
        ...(tokens.bundleId !== undefined ? { bundleId: tokens.bundleId } : {}),
        ...(tokens.apsEnvironment !== undefined
          ? { apsEnvironment: tokens.apsEnvironment }
          : {}),
        ...(tokens.pushToken !== undefined ? { pushToken: tokens.pushToken } : {}),
        ...(tokens.liveActivityPushToStartToken !== undefined
          ? { liveActivityPushToStartToken: tokens.liveActivityPushToStartToken }
          : {}),
        ...(tokens.liveActivityUpdateToken !== undefined
          ? { liveActivityUpdateToken: tokens.liveActivityUpdateToken }
          : {}),
        ...(tokens.liveActivityId !== undefined
          ? { liveActivityId: tokens.liveActivityId }
          : {})
      },
      fetchImpl
    )
  }

  void syncInitial()

  const unsubRotation = subscribeMobilePushTokenRotation((ev) => {
    const deviceId = ev.deviceId ?? lastKnownDeviceId ?? `${meta?.os ?? "ios"}-primary`
    lastKnownDeviceId = deviceId
    const patch: RotateMobilePushTokensRequest = {
      ...(ev.kind === "push_token" ? { pushToken: ev.token } : {}),
      ...(ev.kind === "live_activity_push_to_start"
        ? { liveActivityPushToStartToken: ev.token }
        : {}),
      ...(ev.kind === "live_activity_update"
        ? {
            liveActivityUpdateToken: ev.token,
            ...(ev.liveActivityId !== undefined ? { liveActivityId: ev.liveActivityId } : {})
          }
        : {}),
      ...(ev.apsEnvironment !== undefined ? { apsEnvironment: ev.apsEnvironment } : {}),
      ...(ev.bundleId !== undefined ? { bundleId: ev.bundleId } : {})
    }
    void rotateMobilePushTokensOnServer(deviceId, patch, fetchImpl).then((updated) => {
      if (updated === null) {
        // Device not registered yet — fall back to full upsert registration
        void syncMobilePushRegistrationToServer(
          {
            deviceId,
            platform: meta?.os ?? "ios",
            ...(meta?.appVersion ? { appVersion: meta.appVersion } : {}),
            ...patch
          },
          fetchImpl
        )
      }
    })
  })

  const unsubDeepLink = subscribeMobileEvents((ev) => {
    if (ev.topic !== "mobile.openDeepLink" || !opts?.onDeepLink) return
    const payload =
      typeof ev.payload === "object" && ev.payload !== null
        ? (ev.payload as Record<string, unknown>)
        : null
    const rawUrl =
      typeof ev.payload === "string"
        ? ev.payload
        : typeof payload?.["url"] === "string"
          ? payload["url"]
          : typeof payload?.["deepLink"] === "string"
            ? payload["deepLink"]
            : ""
    if (rawUrl.length > 0) {
      const parsed = parseOpenAgentsDeepLink(rawUrl)
      if (parsed.kind !== "unknown") {
        opts.onDeepLink(parsed)
      }
    }
  })

  return () => {
    unsubRotation()
    unsubDeepLink()
  }
}

const resolveProxiedApiPath = (input: RequestInfo | URL): string | null => {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url
  if (raw.startsWith("/api/")) return raw
  try {
    const base =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "openagents://app/index.html"
    const parsed = new URL(raw, base)
    if (
      (parsed.protocol === "openagents:" ||
        (typeof window !== "undefined" && parsed.origin === window.location.origin)) &&
      parsed.pathname.startsWith("/api/")
    ) {
      return `${parsed.pathname}${parsed.search}`
    }
  } catch (err) { recordNonFatalError("MobileBridge", err) }
  return null
}

const headersToRecord = (
  input: RequestInfo | URL,
  init?: RequestInit
): Record<string, string> => {
  const out: Record<string, string> = {}
  const collect = (h: HeadersInit | undefined) => {
    if (!h) return
    if (h instanceof Headers) {
      h.forEach((value, key) => {
        out[key.toLowerCase()] = value
      })
      return
    }
    if (Array.isArray(h)) {
      for (const [key, value] of h) {
        out[key.toLowerCase()] = value
      }
      return
    }
    for (const [key, value] of Object.entries(h)) {
      if (value !== undefined) {
        out[key.toLowerCase()] = value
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

const openBridgedSseResponse = async (
  path: string,
  headers: Record<string, string>,
  signal: AbortSignal | null | undefined
): Promise<Response> => {
  nextSseSeq += 1
  const streamId = `msse_${nextSseSeq}`
  const encoder = new TextEncoder()
  let closed = false
  let unsubscribe: (() => void) | null = null

  const closeRemote = () => {
    if (closed) return
    closed = true
    unsubscribe?.()
    unsubscribe = null
    void invokeMobileRpc("http.sseClose", { streamId }, 5_000).catch((err) => { recordNonFatalError("MobileBridge", err) })
  }

  let closeStream = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      closeStream = () => {
        try {
          controller.close()
        } catch (err) { recordNonFatalError("MobileBridge", err) }
      }
      unsubscribe = subscribeMobileEvents((ev) => {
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
          unsubscribe?.()
          unsubscribe = null
          try {
            controller.close()
          } catch (err) { recordNonFatalError("MobileBridge", err) }
          return
        }
        if (ev.topic === "http.sseError") {
          const msg =
            typeof payload["message"] === "string" ? payload["message"] : "SSE stream failed"
          closed = true
          unsubscribe?.()
          unsubscribe = null
          try {
            controller.error(new Error(msg))
          } catch (err) { recordNonFatalError("MobileBridge", err) }
        }
      })

      if (signal) {
        if (signal.aborted) {
          closeRemote()
          try {
            controller.close()
          } catch (err) { recordNonFatalError("MobileBridge", err) }
        } else {
          signal.addEventListener(
            "abort",
            () => {
              closeRemote()
              try {
                controller.close()
              } catch (err) { recordNonFatalError("MobileBridge", err) }
            },
            { once: true }
          )
        }
      }
    },
    cancel() {
      closeRemote()
    }
  })

  try {
    const openResult = await invokeMobileRpc<{ readonly status?: number }>(
      "http.sseOpen",
      { streamId, path, headers },
      20_000
    )
    const status = typeof openResult?.status === "number" ? openResult.status : 200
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
    throw err
  }
}

/**
 * Installs a transparent `globalThis.fetch` bridge for `/api/...` calls inside the
 * native mobile WKWebView host so every existing `@effect/ui` query, command, and
 * Convex sync-token request is signed by native `AppAuth` (`Authorization: Bearer`)
 * without exposing tokens to WebView storage or requiring a second login.
 */
export const installMobileFetchBridge = (): (() => void) => {
  if (installedFetchBridge || typeof globalThis.fetch !== "function") {
    return () => {}
  }
  const baseFetch = globalThis.fetch.bind(globalThis)
  originalFetch = baseFetch
  installedFetchBridge = true

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const apiPath = resolveProxiedApiPath(input)
    if (apiPath === null || !isMobileHost()) {
      return baseFetch(input, init)
    }

    const method = (
      init?.method ??
      (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")
    ).toUpperCase()
    const headers = headersToRecord(input, init)
    const accept = headers["accept"] ?? ""
    const isSse =
      method === "GET" &&
      (accept.includes("text/event-stream") || apiPath.includes("/stream"))

    if (isSse) {
      return openBridgedSseResponse(apiPath, headers, init?.signal)
    }

    if (init?.signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError")
    }

    const body = await readBodyText(input, init)
    const result = await invokeMobileRpc<MobileHttpResponsePayload>(
      "http.request",
      {
        method,
        path: apiPath,
        headers,
        ...(body !== undefined ? { body } : {})
      },
      60_000
    )

    const status =
      typeof result?.status === "number" && result.status >= 100 && result.status <= 599
        ? result.status
        : 502
    const respHeaders = new Headers()
    if (result?.headers && typeof result.headers === "object") {
      for (const [k, v] of Object.entries(result.headers)) {
        if (typeof v === "string") {
          respHeaders.set(k, v)
        }
      }
    }
    if (status === 204 || status === 205 || status === 304) {
      return new Response(null, { status, headers: respHeaders })
    }
    if (typeof result?.bodyBase64 === "string") {
      const bytes = decodeBase64ToBytes(result.bodyBase64)
      const buf = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(buf).set(bytes)
      return new Response(buf, { status, headers: respHeaders })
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
