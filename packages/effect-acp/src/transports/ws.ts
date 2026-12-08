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
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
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

    const ctx = yield* Effect.context<never>()
    const runFork = Effect.runForkWith(ctx)
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()

    let socket: AcpWebSocketLike | null = null
    let keepaliveFiber: Fiber.Fiber<void, never> | null = null
    let closed = false
    let queueTerminated = false
    let reconnectAttempts = 0
    let reconnectFiber: Fiber.Fiber<void, never> | null = null

    const logNonFatal = (detail: string, err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      runFork(Effect.logDebug(`[effect-acp/ws] non-fatal error (${detail}): ${msg}`))
    }

    const clearKeepalive = () => {
      const fiber = keepaliveFiber
      keepaliveFiber = null
      if (fiber !== null) {
        runFork(Fiber.interrupt(fiber))
      }
    }

    const startKeepalive = (ws: AcpWebSocketLike) => {
      clearKeepalive()
      const intervalMs = options.keepaliveIntervalMs
      if (!intervalMs || intervalMs <= 0) return
      const loop = Effect.gen(function* () {
        while (!closed && socket === ws) {
          yield* Effect.sleep(Duration.millis(intervalMs))
          if (closed || socket !== ws) break
          if (ws.readyState === WS_OPEN && options.onKeepalive) {
            try {
              options.onKeepalive(ws)
            } catch (err) {
              yield* Effect.logDebug(
                `[effect-acp/ws] keepalive callback failed: ${err instanceof Error ? err.message : String(err)}`
              )
            }
          }
        }
      })
      keepaliveFiber = runFork(loop)
    }

    const endQueue = () => {
      if (queueTerminated) return
      queueTerminated = true
      runFork(Queue.end(incomingQueue))
    }

    const failQueue = (err: AcpTransportError) => {
      if (queueTerminated) return
      queueTerminated = true
      runFork(Queue.failCause(incomingQueue, Cause.fail(err)))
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

    const connectSocketEffect: Effect.Effect<AcpWebSocketLike, AcpTransportError> =
      Effect.suspend(() => {
        let createdWs: AcpWebSocketLike | null = null
        return Effect.callback<AcpWebSocketLike, AcpTransportError>((resume) => {
          let ws: AcpWebSocketLike
          try {
            ws = factory(wsUrl, {
              protocols: options.protocols,
              headers: buildHandshakeHeaders()
            })
          } catch (cause) {
            resume(
              Effect.fail(
                new AcpTransportError({
                  transport: "ws",
                  operation: "connect",
                  detail: `Failed to create WebSocket for ${wsUrl}`,
                  cause
                })
              )
            )
            return
          }
          createdWs = ws

          let settled = false

          const onOpen = () => {
            if (settled) return
            settled = true
            ws.removeEventListener("open", onOpen)
            ws.removeEventListener("error", onOpenError)
            attachLiveHandlers(ws)
            resume(Effect.succeed(ws))
          }

          const onOpenError = (ev: unknown) => {
            if (settled) return
            settled = true
            ws.removeEventListener("open", onOpen)
            ws.removeEventListener("error", onOpenError)
            const msg =
              typeof ev === "object" && ev !== null && "message" in ev
                ? String((ev as { message?: unknown }).message)
                : "WebSocket connection error"
            resume(
              Effect.fail(
                new AcpTransportError({
                  transport: "ws",
                  operation: "connect",
                  detail: `Failed to connect WebSocket ${wsUrl}: ${msg}`,
                  cause: ev
                })
              )
            )
          }

          ws.addEventListener("open", onOpen)
          ws.addEventListener("error", onOpenError)

          return Effect.sync(() => {
            if (!settled) {
              settled = true
              ws.removeEventListener("open", onOpen)
              ws.removeEventListener("error", onOpenError)
              try {
                ws.close(1000, "connect aborted")
              } catch (err) {
                logNonFatal("connect-abort-close", err)
              }
            }
          })
        }).pipe(
          Effect.timeoutOption(Duration.millis(connectTimeoutMs)),
          Effect.flatMap((opt) => {
            if (Option.isSome(opt)) return Effect.succeed(opt.value)
            if (createdWs) {
              try {
                createdWs.close(1000, "connect timeout")
              } catch (err) {
                logNonFatal("connect-timeout-close", err)
              }
            }
            return Effect.fail(
              new AcpTransportError({
                transport: "ws",
                operation: "connect",
                detail: `WebSocket handshake to ${wsUrl} timed out after ${connectTimeoutMs}ms`
              })
            )
          })
        )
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
          runFork(Queue.offer(incomingQueue, parsed.message))
          return
        }
        if (parsed.kind === "batch") {
          if (ws.readyState === WS_OPEN) {
            try {
              ws.send(JSON.stringify(makeBatchRejectedErrorResponse()))
            } catch (err) {
              logNonFatal("send-batch-rejected", err)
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
          scheduleReconnect()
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

    const scheduleReconnect = (): void => {
      if (reconnectFiber !== null) return
      const reconnectLoop = Effect.gen(function* () {
        while (!closed && reconnectAttempts < maxReconnectAttempts) {
          reconnectAttempts += 1
          if (reconnectDelayMs > 0) {
            yield* Effect.sleep(Duration.millis(reconnectDelayMs))
          }
          if (closed) return
          const res = yield* Effect.result(connectSocketEffect)
          if (res._tag === "Success") {
            return
          }
          if (reconnectAttempts >= maxReconnectAttempts && !closed) {
            failQueue(res.failure)
          }
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            reconnectFiber = null
          })
        )
      )
      reconnectFiber = runFork(reconnectLoop)
    }

    // Establish initial WebSocket connection
    yield* connectSocketEffect

    const reconnect: Effect.Effect<void, AcpTransportError> = Effect.gen(function* () {
      if (closed) {
        return yield* Effect.fail(
          new AcpTransportError({
            transport: "ws",
            operation: "reconnect",
            detail: "Cannot reconnect closed WebSocket transport"
          })
        )
      }
      const prev = socket
      socket = null
      clearKeepalive()
      if (prev) {
        try {
          prev.close(1000, "client reconnect")
        } catch (err) {
          logNonFatal("reconnect-prev-close", err)
        }
      }
      yield* connectSocketEffect
    })

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.gen(function* () {
        if (closed) {
          return yield* Effect.fail(
            new AcpTransportError({
              transport: "ws",
              operation: "send",
              detail: "Cannot send over closed ACP WebSocket"
            })
          )
        }
        const pendingReconnect = reconnectFiber
        if (pendingReconnect !== null) {
          yield* Fiber.await(pendingReconnect)
        }
        const ws = socket
        if (!ws || ws.readyState !== WS_OPEN) {
          return yield* Effect.fail(
            new AcpTransportError({
              transport: "ws",
              operation: "send",
              detail: "ACP WebSocket is not open"
            })
          )
        }
        yield* Effect.try({
          try: () => {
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
      })

    const close: Effect.Effect<void> = Effect.gen(function* () {
      if (closed) return
      closed = true
      const ka = keepaliveFiber
      keepaliveFiber = null
      if (ka !== null) {
        yield* Fiber.interrupt(ka)
      }
      const rf = reconnectFiber
      reconnectFiber = null
      if (rf !== null) {
        yield* Fiber.interrupt(rf)
      }
      const ws = socket
      socket = null
      if (ws) {
        try {
          ws.close(1000, "client close")
        } catch (err) {
          logNonFatal("client-close", err)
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
