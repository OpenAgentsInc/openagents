/**
 * Browser-Safe Effuse Realtime & `LiveQuery` WebSocket Client (`@openagentsinc/server-core`, `#15111`, `#15129`).
 *
 * Strictly zero `node:*` imports and zero server module imports (`effusePurity.test.ts`).
 */

export type EffuseLiveConnectionState = "connecting" | "connected" | "reconnecting" | "closed"

export interface EffuseLiveQuerySnapshotFrame<Data = unknown> {
  readonly type: "live_query.snapshot"
  readonly subscriptionId: string
  readonly query: string
  readonly version: number
  readonly digest: string
  readonly data: Data
  readonly sentAtIso: string
}

export interface EffuseLiveQueryUnchangedFrame {
  readonly type: "live_query.unchanged"
  readonly subscriptionId: string
  readonly query: string
  readonly version: number
  readonly digest: string
  readonly sentAtIso: string
}

export interface EffuseLiveQueryErrorFrame {
  readonly type: "live_query.error"
  readonly subscriptionId: string
  readonly query: string
  readonly code: string
  readonly message: string
}

export interface EffuseRealtimeEventFrame<Payload = unknown> {
  readonly type: "event"
  readonly channel: string
  readonly event: string
  readonly payload: Payload
  readonly sentAtIso: string
}

export interface EffuseWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: "open" | "close" | "error", listener: (ev: unknown) => void): void
  addEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void
}

export interface EffuseLiveReconnectOptions {
  readonly initialDelayMs?: number | undefined
  readonly maxDelayMs?: number | undefined
  readonly maxAttempts?: number | undefined
  readonly random?: (() => number) | undefined
}

export interface EffuseLiveClientOptions {
  readonly url?: string | undefined
  readonly resolveUrl?: (() => string | Promise<string>) | undefined
  readonly resolveWebSocketUrl?: (() => string | Promise<string>) | undefined
  readonly webSocketFactory?: ((url: string) => EffuseWebSocketLike) | undefined
  readonly reconnect?: boolean | EffuseLiveReconnectOptions | undefined
  readonly pingIntervalMs?: number | undefined
  readonly onConnectionStateChange?: ((state: EffuseLiveConnectionState) => void) | undefined
}

export interface EffuseLiveClient {
  readonly connect: () => Promise<void>
  readonly close: () => void
  readonly connectionState: () => EffuseLiveConnectionState
  readonly subscribeChannel: <Payload = unknown>(
    channel: string,
    options: {
      readonly channelData?: Readonly<Record<string, unknown>> | undefined
      readonly onEvent: (
        event: string,
        payload: Payload,
        frame: EffuseRealtimeEventFrame<Payload>
      ) => void
      readonly onSubscribed?:
        | ((info: { readonly socketId: string; readonly members?: ReadonlyArray<unknown> }) => void)
        | undefined
      readonly onError?:
        | ((err: { readonly code: string; readonly message: string }) => void)
        | undefined
    }
  ) => () => void
  readonly watchQuery: <Data = unknown>(
    query: string,
    args: Readonly<Record<string, unknown>>,
    options: {
      readonly onSnapshot: (snapshot: EffuseLiveQuerySnapshotFrame<Data>) => void
      readonly onUnchanged?: ((frame: EffuseLiveQueryUnchangedFrame) => void) | undefined
      readonly onError?: ((err: EffuseLiveQueryErrorFrame) => void) | undefined
    }
  ) => () => void
}

const DEFAULT_RECONNECT_INITIAL_DELAY_MS = 250
const DEFAULT_RECONNECT_MAX_DELAY_MS = 10_000

function unrefTimerIfSupported(handle: unknown): void {
  if (typeof handle === "object" && handle !== null && "unref" in handle) {
    const fn = (handle as { readonly unref?: unknown }).unref
    if (typeof fn === "function") {
      fn.call(handle)
    }
  }
}

export function createEffuseLiveClient(options: EffuseLiveClientOptions): EffuseLiveClient {
  let ws: EffuseWebSocketLike | null = null
  let nextSubId = 1
  let state: EffuseLiveConnectionState = "closed"
  let explicitlyClosed = false
  let reconnectAttempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let pingTimer: ReturnType<typeof setInterval> | null = null

  const reconnectEnabled = options.reconnect !== false
  const reconnectConfig: {
    readonly initialDelayMs: number
    readonly maxDelayMs: number
    readonly maxAttempts: number
    readonly random: () => number
  } = {
    initialDelayMs: Math.max(
      1,
      typeof options.reconnect === "object" && options.reconnect !== null
        ? (options.reconnect.initialDelayMs ?? DEFAULT_RECONNECT_INITIAL_DELAY_MS)
        : DEFAULT_RECONNECT_INITIAL_DELAY_MS
    ),
    maxDelayMs: Math.max(
      1,
      typeof options.reconnect === "object" && options.reconnect !== null
        ? (options.reconnect.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS)
        : DEFAULT_RECONNECT_MAX_DELAY_MS
    ),
    maxAttempts:
      typeof options.reconnect === "object" &&
      options.reconnect !== null &&
      options.reconnect.maxAttempts !== undefined
        ? Math.max(0, Math.trunc(options.reconnect.maxAttempts))
        : Number.POSITIVE_INFINITY,
    random:
      typeof options.reconnect === "object" &&
      options.reconnect !== null &&
      options.reconnect.random
        ? options.reconnect.random
        : Math.random
  }

  const setState = (next: EffuseLiveConnectionState): void => {
    if (state === next) return
    state = next
    options.onConnectionStateChange?.(next)
  }

  const clearPingTimer = (): void => {
    if (pingTimer !== null) {
      clearInterval(pingTimer)
      pingTimer = null
    }
  }

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const channelHandlers = new Map<
    string,
    {
      readonly channelData?: Readonly<Record<string, unknown>> | undefined
      readonly onEvent: (event: string, payload: any, frame: EffuseRealtimeEventFrame<any>) => void
      readonly onSubscribed?:
        | ((info: { readonly socketId: string; readonly members?: ReadonlyArray<unknown> }) => void)
        | undefined
      readonly onError?:
        | ((err: { readonly code: string; readonly message: string }) => void)
        | undefined
    }
  >()

  const queryHandlers = new Map<
    string,
    {
      readonly query: string
      readonly args: Readonly<Record<string, unknown>>
      readonly onSnapshot: (snapshot: EffuseLiveQuerySnapshotFrame<any>) => void
      readonly onUnchanged?: ((frame: EffuseLiveQueryUnchangedFrame) => void) | undefined
      readonly onError?: ((err: EffuseLiveQueryErrorFrame) => void) | undefined
      lastKnownDigest: string | undefined
    }
  >()

  const sendIfOpen = (frame: unknown): void => {
    if (ws !== null && ws.readyState === 1) {
      ws.send(JSON.stringify(frame))
    }
  }

  const replayActiveSubscriptions = (sock: EffuseWebSocketLike): void => {
    for (const [channel, subOpts] of channelHandlers.entries()) {
      if (sock.readyState !== 1) return
      sock.send(
        JSON.stringify({
          type: "subscribe",
          channel,
          ...(subOpts.channelData !== undefined ? { channelData: subOpts.channelData } : {})
        })
      )
    }
    for (const [subscriptionId, qh] of queryHandlers.entries()) {
      if (sock.readyState !== 1) return
      sock.send(
        JSON.stringify({
          type: "live_query.subscribe",
          subscriptionId,
          query: qh.query,
          args: qh.args,
          ...(qh.lastKnownDigest !== undefined ? { lastKnownDigest: qh.lastKnownDigest } : {})
        })
      )
    }
  }

  const resolveTargetUrl = async (): Promise<string> => {
    const resolver = options.resolveUrl ?? options.resolveWebSocketUrl
    const resolved = resolver ? await resolver() : (options.url ?? "")
    const trimmed = resolved.trim()
    if (trimmed.length === 0) {
      throw new Error("EffuseLiveClient requires a non-empty url or resolveUrl() result.")
    }
    return trimmed
  }

  const computeReconnectDelayMs = (attemptIdx: number): number => {
    const expCap = Math.min(
      reconnectConfig.maxDelayMs,
      reconnectConfig.initialDelayMs * Math.pow(2, attemptIdx)
    )
    const minFloor = Math.min(25, reconnectConfig.initialDelayMs)
    const span = Math.max(0, expCap - minFloor)
    const u = Math.max(0, Math.min(1, reconnectConfig.random()))
    return Math.trunc(minFloor + u * span)
  }

  const scheduleReconnect = (): void => {
    if (explicitlyClosed || !reconnectEnabled) {
      setState("closed")
      return
    }
    if (reconnectAttempt >= reconnectConfig.maxAttempts) {
      setState("closed")
      return
    }
    if (reconnectTimer !== null) return

    setState("reconnecting")
    const delayMs = computeReconnectDelayMs(reconnectAttempt)
    reconnectAttempt += 1

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (explicitlyClosed) return
      void openSocket(true).catch(() => {
        if (!explicitlyClosed) {
          scheduleReconnect()
        }
      })
    }, delayMs)
    unrefTimerIfSupported(reconnectTimer)
  }

  const startPingLoop = (sock: EffuseWebSocketLike): void => {
    clearPingTimer()
    const intervalMs = options.pingIntervalMs
    if (intervalMs === undefined || !Number.isFinite(intervalMs) || intervalMs <= 0) {
      return
    }
    pingTimer = setInterval(() => {
      if (ws === sock && sock.readyState === 1) {
        try {
          sock.send(JSON.stringify({ type: "ping" }))
        } catch {
          // socket error/close listener handles reconnect
        }
      }
    }, Math.max(10, Math.trunc(intervalMs)))
    unrefTimerIfSupported(pingTimer)
  }

  const openSocket = async (isReconnect: boolean): Promise<void> => {
    if (!isReconnect) {
      setState("connecting")
    }
    const targetUrl = await resolveTargetUrl()
    if (explicitlyClosed) {
      setState("closed")
      return
    }

    const factory =
      options.webSocketFactory ??
      ((u: string) => new globalThis.WebSocket(u) as unknown as EffuseWebSocketLike)

    await new Promise<void>((resolve, reject) => {
      let sock: EffuseWebSocketLike
      try {
        sock = factory(targetUrl)
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
        return
      }
      ws = sock
      let settled = false

      sock.addEventListener("open", () => {
        if (explicitlyClosed || ws !== sock) {
          try {
            sock.close(1000, "Client closed")
          } catch {
            // ignore
          }
          if (!settled) {
            settled = true
            resolve()
          }
          return
        }
        reconnectAttempt = 0
        setState("connected")
        startPingLoop(sock)
        replayActiveSubscriptions(sock)
        if (!settled) {
          settled = true
          resolve()
        }
      })

      sock.addEventListener("error", (err) => {
        if (!settled) {
          settled = true
          reject(err instanceof Error ? err : new Error("Effuse WebSocket connection failed."))
        }
      })

      sock.addEventListener("close", () => {
        if (ws === sock) {
          clearPingTimer()
          ws = null
        }
        if (explicitlyClosed) {
          setState("closed")
          if (!settled) {
            settled = true
            resolve()
          }
          return
        }
        if (!settled) {
          settled = true
          reject(new Error("Effuse WebSocket closed before open."))
          return
        }
        scheduleReconnect()
      })

      sock.addEventListener("message", (ev) => {
        const raw = typeof ev.data === "string" ? ev.data : String(ev.data ?? "")
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(raw) as Record<string, unknown>
        } catch {
          return
        }
        const kind = parsed["type"]
        if (kind === "event") {
          const ch = String(parsed["channel"] ?? "")
          const handler = channelHandlers.get(ch)
          if (handler) {
            handler.onEvent(
              String(parsed["event"] ?? ""),
              parsed["payload"],
              parsed as unknown as EffuseRealtimeEventFrame<unknown>
            )
          }
        } else if (kind === "subscribed") {
          const ch = String(parsed["channel"] ?? "")
          const handler = channelHandlers.get(ch)
          handler?.onSubscribed?.({
            socketId: String(parsed["socketId"] ?? ""),
            ...(Array.isArray(parsed["members"])
              ? { members: parsed["members"] as ReadonlyArray<unknown> }
              : {})
          })
        } else if (kind === "error") {
          const ch = String(parsed["channel"] ?? "")
          const handler = channelHandlers.get(ch)
          handler?.onError?.({
            code: String(parsed["code"] ?? "error"),
            message: String(parsed["message"] ?? "")
          })
        } else if (kind === "live_query.snapshot") {
          const subId = String(parsed["subscriptionId"] ?? "")
          const qh = queryHandlers.get(subId)
          if (qh) {
            if (typeof parsed["digest"] === "string" && parsed["digest"].length > 0) {
              qh.lastKnownDigest = parsed["digest"]
            }
            qh.onSnapshot(parsed as unknown as EffuseLiveQuerySnapshotFrame<unknown>)
          }
        } else if (kind === "live_query.unchanged") {
          const subId = String(parsed["subscriptionId"] ?? "")
          const qh = queryHandlers.get(subId)
          if (qh) {
            if (typeof parsed["digest"] === "string" && parsed["digest"].length > 0) {
              qh.lastKnownDigest = parsed["digest"]
            }
            qh.onUnchanged?.(parsed as unknown as EffuseLiveQueryUnchangedFrame)
          }
        } else if (kind === "live_query.error") {
          const subId = String(parsed["subscriptionId"] ?? "")
          const qh = queryHandlers.get(subId)
          qh?.onError?.(parsed as unknown as EffuseLiveQueryErrorFrame)
        }
      })
    })
  }

  const connect = async (): Promise<void> => {
    explicitlyClosed = false
    reconnectAttempt = 0
    clearReconnectTimer()
    await openSocket(false)
  }

  return {
    connect,
    connectionState: () => state,
    close: () => {
      explicitlyClosed = true
      clearReconnectTimer()
      clearPingTimer()
      if (ws !== null) {
        const active = ws
        ws = null
        try {
          active.close(1000, "Client closed")
        } catch {
          // ignore
        }
      }
      setState("closed")
    },
    subscribeChannel: (channel, subOpts) => {
      channelHandlers.set(channel, subOpts)
      sendIfOpen({
        type: "subscribe",
        channel,
        ...(subOpts.channelData !== undefined ? { channelData: subOpts.channelData } : {})
      })
      return () => {
        channelHandlers.delete(channel)
        sendIfOpen({ type: "unsubscribe", channel })
      }
    },
    watchQuery: (query, args, watchOpts) => {
      const subscriptionId = `lq_${nextSubId++}`
      queryHandlers.set(subscriptionId, {
        query,
        args,
        onSnapshot: watchOpts.onSnapshot,
        onUnchanged: watchOpts.onUnchanged,
        onError: watchOpts.onError,
        lastKnownDigest: undefined
      })
      sendIfOpen({
        type: "live_query.subscribe",
        subscriptionId,
        query,
        args
      })
      return () => {
        queryHandlers.delete(subscriptionId)
        sendIfOpen({ type: "live_query.unsubscribe", subscriptionId })
      }
    }
  }
}
