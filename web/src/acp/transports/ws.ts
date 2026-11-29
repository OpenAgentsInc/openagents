/**
 * `AcpWebSocketTransport`: Official ACP RFD WebSocket upgrade transport (`GET /acp`, `Upgrade: websocket`).
 *
 * Implements:
 *   - Node 24 built-in `WebSocket` (with custom injectable `WebSocket` constructor for tests)
 *   - Cookie header persistence across initial connect and reconnects
 *   - Text-frame JSON-RPC 2.0 messaging (ignores binary frames; rejects JSON arrays with `-32600`)
 *   - Optional keepalive interval hook
 *   - Clean close and explicit / automatic reconnect support
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { AcpTransportError } from "../errors.ts"
import {
  makeBatchRejectedErrorResponse,
  parseJsonRpcText,
  type AcpTransport,
  type JsonRpcMessage
} from "../rpc.ts"
import { AcpCookieJar } from "./http.ts"

export interface AcpWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: unknown) => void): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}

export type AcpWebSocketFactory = (
  url: string,
  options: {
    readonly protocols?: ReadonlyArray<string> | undefined
    readonly headers: Readonly<Record<string, string>>
  }
) => AcpWebSocketLike

export interface AcpWebSocketTransportOptions {
  readonly url: string
  readonly protocols?: ReadonlyArray<string> | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly initialCookies?: Readonly<Record<string, string>> | undefined
  readonly webSocketFactory?: AcpWebSocketFactory | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly keepaliveIntervalMs?: number | undefined
  readonly onKeepalive?: ((ws: AcpWebSocketLike) => void) | undefined
  readonly autoReconnect?: boolean | undefined
  readonly maxReconnectAttempts?: number | undefined
  readonly reconnectDelayMs?: number | undefined
}

export interface AcpWebSocketTransport extends AcpTransport {
  readonly kind: "ws"
  readonly reconnect: Effect.Effect<void, AcpTransportError>
  readonly setCookie: (setCookieHeader: string) => void
  readonly getCookies: () => Readonly<Record<string, string>>
  readonly isConnected: () => boolean
}

const WS_OPEN = 1

const toWebSocketUrl = (rawUrl: string): string => {
  if (rawUrl.startsWith("http://")) return `ws://${rawUrl.slice("http://".length)}`
  if (rawUrl.startsWith("https://")) return `wss://${rawUrl.slice("https://".length)}`
  return rawUrl
}

const defaultWebSocketFactory: AcpWebSocketFactory = (url, opts) => {
  const GlobalWs = globalThis.WebSocket as unknown as new (
    u: string,
    init?: string | ReadonlyArray<string> | Record<string, unknown>
  ) => AcpWebSocketLike
  if (typeof GlobalWs !== "function") {
    throw new Error("Global WebSocket constructor is not available in this runtime")
  }
  const hasHeaders = Object.keys(opts.headers).length > 0
  if (hasHeaders) {
    // Node 24 Undici WebSocket supports `{ protocols, headers }` as the 2nd argument.
    return new GlobalWs(url, {
      ...(opts.protocols && opts.protocols.length > 0 ? { protocols: [...opts.protocols] } : {}),
      headers: opts.headers
    })
  }
  return opts.protocols && opts.protocols.length > 0
    ? new GlobalWs(url, [...opts.protocols])
    : new GlobalWs(url)
}

export const makeAcpWebSocketTransport = (
  options: AcpWebSocketTransportOptions
): Effect.Effect<AcpWebSocketTransport, AcpTransportError, Scope.Scope> =>
  Effect.gen(function* () {
    const wsUrl = toWebSocketUrl(options.url)
    const factory = options.webSocketFactory ?? defaultWebSocketFactory
    const cookieJar = new AcpCookieJar(options.initialCookies)
    const connectTimeoutMs = options.connectTimeoutMs ?? 10_000
    const autoReconnect = options.autoReconnect ?? false
    const maxReconnectAttempts = options.maxReconnectAttempts ?? 3
    const reconnectDelayMs = options.reconnectDelayMs ?? 20

    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()

    let socket: AcpWebSocketLike | null = null
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null
    let closed = false
    let queueTerminated = false
    let reconnectAttempts = 0
    let reconnectingPromise: Promise<void> | null = null

    const clearKeepalive = () => {
      if (keepaliveTimer !== null) {
        clearInterval(keepaliveTimer)
        keepaliveTimer = null
      }
    }

    const startKeepalive = (ws: AcpWebSocketLike) => {
      clearKeepalive()
      if (!options.keepaliveIntervalMs || options.keepaliveIntervalMs <= 0) return
      keepaliveTimer = setInterval(() => {
        if (closed || ws.readyState !== WS_OPEN) return
        if (options.onKeepalive) {
          try {
            options.onKeepalive(ws)
          } catch {
            // ignore keepalive callback errors
          }
        }
      }, options.keepaliveIntervalMs)
      if (typeof keepaliveTimer.unref === "function") keepaliveTimer.unref()
    }

    const endQueue = () => {
      if (queueTerminated) return
      queueTerminated = true
      Queue.endUnsafe(incomingQueue)
    }

    const failQueue = (err: AcpTransportError) => {
      if (queueTerminated) return
      queueTerminated = true
      Queue.failCauseUnsafe(incomingQueue, Cause.fail(err))
    }

    const buildHandshakeHeaders = (): Record<string, string> => {
      const headers: Record<string, string> = { ...(options.headers ?? {}) }
      const cookieHeader = cookieJar.toCookieHeader()
      if (cookieHeader !== undefined) {
        headers["Cookie"] = headers["Cookie"]
          ? `${headers["Cookie"]}; ${cookieHeader}`
          : cookieHeader
      }
      return headers
    }

    const connectSocket = (): Promise<AcpWebSocketLike> =>
      new Promise((resolve, reject) => {
        let ws: AcpWebSocketLike
        try {
          ws = factory(wsUrl, {
            protocols: options.protocols,
            headers: buildHandshakeHeaders()
          })
        } catch (cause) {
          reject(
            new AcpTransportError({
              transport: "ws",
              operation: "connect",
              detail: `Failed to create WebSocket for ${wsUrl}`,
              cause
            })
          )
          return
        }

        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          try {
            ws.close(1000, "connect timeout")
          } catch {
            // ignore
          }
          reject(
            new AcpTransportError({
              transport: "ws",
              operation: "connect",
              detail: `WebSocket handshake to ${wsUrl} timed out after ${connectTimeoutMs}ms`
            })
          )
        }, connectTimeoutMs)
        if (typeof timer.unref === "function") timer.unref()

        const onOpen = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          ws.removeEventListener("open", onOpen)
          ws.removeEventListener("error", onOpenError)
          attachLiveHandlers(ws)
          resolve(ws)
        }

        const onOpenError = (ev: unknown) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          ws.removeEventListener("open", onOpen)
          ws.removeEventListener("error", onOpenError)
          const msg =
            typeof ev === "object" && ev !== null && "message" in ev
              ? String((ev as { message?: unknown }).message)
              : "WebSocket connection error"
          reject(
            new AcpTransportError({
              transport: "ws",
              operation: "connect",
              detail: `Failed to connect WebSocket ${wsUrl}: ${msg}`,
              cause: ev
            })
          )
        }

        ws.addEventListener("open", onOpen)
        ws.addEventListener("error", onOpenError)
      })

    const attachLiveHandlers = (ws: AcpWebSocketLike) => {
      socket = ws
      reconnectAttempts = 0
      startKeepalive(ws)

      const onMessage = (event: unknown) => {
        if (closed || queueTerminated || socket !== ws) return
        const data =
          typeof event === "object" && event !== null && "data" in event
            ? (event as { data: unknown }).data
            : event
        // Per ACP RFD: "All messages are WebSocket text frames containing a single JSON-RPC message.
        // Binary frames are ignored."
        if (typeof data !== "string") return
        if (data.trim().length === 0) return

        const parsed = parseJsonRpcText(data)
        if (parsed.kind === "message") {
          Queue.offerUnsafe(incomingQueue, parsed.message)
          return
        }
        if (parsed.kind === "batch") {
          if (ws.readyState === WS_OPEN) {
            try {
              ws.send(JSON.stringify(makeBatchRejectedErrorResponse()))
            } catch {
              // ignore
            }
          }
          return
        }
        failQueue(
          new AcpTransportError({
            transport: "ws",
            operation: "read",
            detail: `Malformed JSON-RPC frame on ACP WebSocket: ${parsed.reason}`,
            cause: parsed.kind === "parse_error" ? parsed.cause : undefined
          })
        )
      }

      const onClose = (event: unknown) => {
        // Ignore close events from a superseded socket (e.g., during explicit `reconnect`)
        if (socket !== ws) {
          return
        }
        clearKeepalive()
        socket = null
        if (closed) {
          endQueue()
          return
        }

        const code =
          typeof event === "object" && event !== null && "code" in event
            ? Number((event as { code?: unknown }).code)
            : undefined
        const reason =
          typeof event === "object" && event !== null && "reason" in event
            ? String((event as { reason?: unknown }).reason ?? "")
            : ""

        if (autoReconnect && reconnectAttempts < maxReconnectAttempts) {
          void scheduleReconnect()
          return
        }

        if (code === 1000) {
          endQueue()
        } else {
          failQueue(
            new AcpTransportError({
              transport: "ws",
              operation: "close",
              detail: `ACP WebSocket closed unexpectedly (code ${code ?? "unknown"}${reason ? `: ${reason}` : ""})`
            })
          )
        }
      }

      const onError = (event: unknown) => {
        if (closed || socket !== ws) return
        if (autoReconnect && reconnectAttempts < maxReconnectAttempts) return
        const msg =
          typeof event === "object" && event !== null && "message" in event && String((event as { message?: unknown }).message).length > 0
            ? String((event as { message?: unknown }).message)
            : "WebSocket transport error"
        failQueue(
          new AcpTransportError({
            transport: "ws",
            operation: "error",
            detail: msg,
            cause: event
          })
        )
      }

      ws.addEventListener("message", onMessage)
      ws.addEventListener("close", onClose)
      ws.addEventListener("error", onError)
    }

    const scheduleReconnect = async (): Promise<void> => {
      if (reconnectingPromise) return reconnectingPromise
      reconnectingPromise = (async () => {
        while (!closed && reconnectAttempts < maxReconnectAttempts) {
          reconnectAttempts += 1
          if (reconnectDelayMs > 0) {
            await new Promise<void>((r) => {
              const t = setTimeout(r, reconnectDelayMs)
              if (typeof t.unref === "function") t.unref()
            })
          }
          if (closed) return
          try {
            await connectSocket()
            return
          } catch (err) {
            if (reconnectAttempts >= maxReconnectAttempts && !closed) {
              failQueue(
                err instanceof AcpTransportError
                  ? err
                  : new AcpTransportError({
                      transport: "ws",
                      operation: "reconnect",
                      detail: err instanceof Error ? err.message : String(err),
                      cause: err
                    })
              )
            }
          }
        }
      })().finally(() => {
        reconnectingPromise = null
      })
      return reconnectingPromise
    }

    // Establish initial WebSocket connection
    yield* Effect.tryPromise({
      try: () => connectSocket(),
      catch: (err) =>
        err instanceof AcpTransportError
          ? err
          : new AcpTransportError({
              transport: "ws",
              operation: "connect",
              detail: err instanceof Error ? err.message : String(err),
              cause: err
            })
    })

    const reconnect: Effect.Effect<void, AcpTransportError> = Effect.tryPromise({
      try: async () => {
        if (closed) {
          throw new AcpTransportError({
            transport: "ws",
            operation: "reconnect",
            detail: "Cannot reconnect closed WebSocket transport"
          })
        }
        const prev = socket
        socket = null
        clearKeepalive()
        if (prev) {
          try {
            prev.close(1000, "client reconnect")
          } catch {
            // ignore
          }
        }
        await connectSocket()
      },
      catch: (err) =>
        err instanceof AcpTransportError
          ? err
          : new AcpTransportError({
              transport: "ws",
              operation: "reconnect",
              detail: err instanceof Error ? err.message : String(err),
              cause: err
            })
    })

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.tryPromise({
        try: async () => {
          if (closed) {
            throw new AcpTransportError({
              transport: "ws",
              operation: "send",
              detail: "Cannot send over closed ACP WebSocket"
            })
          }
          if (reconnectingPromise) {
            await reconnectingPromise
          }
          const ws = socket
          if (!ws || ws.readyState !== WS_OPEN) {
            throw new AcpTransportError({
              transport: "ws",
              operation: "send",
              detail: "ACP WebSocket is not open"
            })
          }
          ws.send(JSON.stringify(message))
        },
        catch: (err) =>
          err instanceof AcpTransportError
            ? err
            : new AcpTransportError({
                transport: "ws",
                operation: "send",
                detail: err instanceof Error ? err.message : String(err),
                cause: err
              })
      })

    const close: Effect.Effect<void> = Effect.sync(() => {
      if (closed) return
      closed = true
      clearKeepalive()
      const ws = socket
      socket = null
      if (ws) {
        try {
          ws.close(1000, "client close")
        } catch {
          // ignore
        }
      }
      cookieJar.clear()
      endQueue()
    })

    yield* Effect.addFinalizer(() => close)

    return {
      kind: "ws",
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close,
      reconnect,
      setCookie: (setCookieHeader: string) => cookieJar.ingestSetCookieHeader(setCookieHeader),
      getCookies: () => cookieJar.snapshot(),
      isConnected: () => !closed && socket !== null && socket.readyState === WS_OPEN
    }
  })
