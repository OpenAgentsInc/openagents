/**
 * Browser-Safe Effuse Realtime & `LiveQuery` WebSocket Client (`@openagentsinc/effuse`, `#15111`).
 *
 * Strictly zero `node:*` imports and zero server module imports (`effusePurity.test.ts`).
 */

export interface EffuseLiveQuerySnapshotFrame<Data = unknown> {
  readonly type: "live_query.snapshot"
  readonly subscriptionId: string
  readonly query: string
  readonly version: number
  readonly data: Data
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

export interface EffuseLiveClientOptions {
  readonly url: string
  readonly webSocketFactory?: ((url: string) => EffuseWebSocketLike) | undefined
}

export interface EffuseLiveClient {
  readonly connect: () => Promise<void>
  readonly close: () => void
  readonly subscribeChannel: <Payload = unknown>(
    channel: string,
    options: {
      readonly channelData?: Readonly<Record<string, unknown>> | undefined
      readonly onEvent: (event: string, payload: Payload, frame: EffuseRealtimeEventFrame<Payload>) => void
      readonly onSubscribed?: ((info: { readonly socketId: string; readonly members?: ReadonlyArray<unknown> }) => void) | undefined
      readonly onError?: ((err: { readonly code: string; readonly message: string }) => void) | undefined
    }
  ) => () => void
  readonly watchQuery: <Data = unknown>(
    query: string,
    args: Readonly<Record<string, unknown>>,
    options: {
      readonly onSnapshot: (snapshot: EffuseLiveQuerySnapshotFrame<Data>) => void
      readonly onError?: ((err: EffuseLiveQueryErrorFrame) => void) | undefined
    }
  ) => () => void
}

export function createEffuseLiveClient(options: EffuseLiveClientOptions): EffuseLiveClient {
  let ws: EffuseWebSocketLike | null = null
  let nextSubId = 1
  const pendingOutbound: Array<string> = []

  const channelHandlers = new Map<
    string,
    {
      readonly channelData?: Readonly<Record<string, unknown>> | undefined
      readonly onEvent: (event: string, payload: any, frame: EffuseRealtimeEventFrame<any>) => void
      readonly onSubscribed?: ((info: { readonly socketId: string; readonly members?: ReadonlyArray<unknown> }) => void) | undefined
      readonly onError?: ((err: { readonly code: string; readonly message: string }) => void) | undefined
    }
  >()

  const queryHandlers = new Map<
    string,
    {
      readonly query: string
      readonly args: Readonly<Record<string, unknown>>
      readonly onSnapshot: (snapshot: EffuseLiveQuerySnapshotFrame<any>) => void
      readonly onError?: ((err: EffuseLiveQueryErrorFrame) => void) | undefined
    }
  >()

  const sendFrame = (frame: unknown): void => {
    const encoded = JSON.stringify(frame)
    if (ws !== null && ws.readyState === 1) {
      ws.send(encoded)
    } else {
      pendingOutbound.push(encoded)
    }
  }

  const connect = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const factory =
        options.webSocketFactory ??
        ((targetUrl: string) => new globalThis.WebSocket(targetUrl) as unknown as EffuseWebSocketLike)
      const sock = factory(options.url)
      ws = sock
      let settled = false

      sock.addEventListener("open", () => {
        if (!settled) {
          settled = true
          resolve()
        }
        while (pendingOutbound.length > 0 && sock.readyState === 1) {
          sock.send(pendingOutbound.shift()!)
        }
      })

      sock.addEventListener("error", (err) => {
        if (!settled) {
          settled = true
          reject(err instanceof Error ? err : new Error("Effuse WebSocket connection failed."))
        }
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
            qh.onSnapshot(parsed as unknown as EffuseLiveQuerySnapshotFrame<unknown>)
          }
        } else if (kind === "live_query.error") {
          const subId = String(parsed["subscriptionId"] ?? "")
          const qh = queryHandlers.get(subId)
          qh?.onError?.(parsed as unknown as EffuseLiveQueryErrorFrame)
        }
      })
    })

  return {
    connect,
    close: () => {
      pendingOutbound.length = 0
      if (ws !== null) {
        try {
          ws.close(1000, "Client closed")
        } catch {
          // ignore
        }
        ws = null
      }
    },
    subscribeChannel: (channel, subOpts) => {
      channelHandlers.set(channel, subOpts)
      sendFrame({
        type: "subscribe",
        channel,
        ...(subOpts.channelData !== undefined ? { channelData: subOpts.channelData } : {})
      })
      return () => {
        channelHandlers.delete(channel)
        sendFrame({ type: "unsubscribe", channel })
      }
    },
    watchQuery: (query, args, watchOpts) => {
      const subscriptionId = `lq_${nextSubId++}`
      queryHandlers.set(subscriptionId, {
        query,
        args,
        onSnapshot: watchOpts.onSnapshot,
        onError: watchOpts.onError
      })
      sendFrame({
        type: "live_query.subscribe",
        subscriptionId,
        query,
        args
      })
      return () => {
        queryHandlers.delete(subscriptionId)
        sendFrame({ type: "live_query.unsubscribe", subscriptionId })
      }
    }
  }
}
