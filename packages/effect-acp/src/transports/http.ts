/**
 * `AcpHttpStreamTransport`: Official ACP RFD Streamable HTTP transport (`POST`/`GET`/`DELETE /acp`).
 *
 * Implements:
 *   - `POST /acp` (`Content-Type: application/json`):
 *       * `initialize` returns `200 OK` with JSON-RPC body + `Acp-Connection-Id` header
 *       * All subsequent RPCs include `Acp-Connection-Id` (and `Acp-Session-Id` for session-scoped
 *         requests/responses) and accept `202 Accepted` (or inline `200 OK`)
 *   - Connection-scoped SSE `GET /acp` (`Acp-Connection-Id`, `Accept: text/event-stream`)
 *   - Per-session SSE `GET /acp` (`Acp-Connection-Id`, `Acp-Session-Id`, `Accept: text/event-stream`)
 *   - In-memory sticky-affinity cookie jar (`Set-Cookie` -> `Cookie` across POST/GET/DELETE)
 *   - v2 `Last-Event-ID` SSE resumption header on reconnect
 *   - `DELETE /acp` clean connection termination
 *   - Injectable `fetch` for deterministic testing
 */
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { AcpTransportError } from "../errors.ts"
import {
  isJsonRpcRequest,
  isJsonRpcResponse,
  parseJsonRpcText,
  validateJsonRpcValue,
  type AcpTransport,
  type JsonRpcMessage
} from "../rpc.ts"

export const ACP_CONNECTION_ID_HEADER = "Acp-Connection-Id" as const
export const ACP_SESSION_ID_HEADER = "Acp-Session-Id" as const
export const ACP_PROTOCOL_VERSION_HEADER = "Acp-Protocol-Version" as const

export interface AcpHttpStreamTransportOptions {
  readonly url: string
  readonly fetch?: typeof fetch | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly initialCookies?: Readonly<Record<string, string>> | undefined
  readonly autoReconnectSse?: boolean | undefined
  readonly maxReconnectAttempts?: number | undefined
  readonly reconnectDelayMs?: number | undefined
}

export interface AcpHttpStreamTransport extends AcpTransport {
  readonly kind: "http"
  readonly openSessionStream: (sessionId: string) => Effect.Effect<void, AcpTransportError>
  readonly closeSessionStream: (sessionId: string) => Effect.Effect<void>
  readonly getConnectionId: () => string | undefined
  readonly getCookies: () => Readonly<Record<string, string>>
  readonly getLastEventId: (scope?: "connection" | string) => string | undefined
}

// ---- In-Memory Sticky Affinity Cookie Jar ----

const cookieJarRuntime = ManagedRuntime.make(Layer.empty)

const applySetCookieHeader = (
  cookies: Map<string, string>,
  headerValue: string,
  nowMs: number
): void => {
  const parts = headerValue.split(";").map((p) => p.trim())
  const pair = parts[0]
  if (!pair) return
  const eqIdx = pair.indexOf("=")
  if (eqIdx <= 0) return
  const name = pair.slice(0, eqIdx).trim()
  const value = pair.slice(eqIdx + 1).trim()
  if (!name) return

  let expired = false
  for (const attr of parts.slice(1)) {
    const lower = attr.toLowerCase()
    if (lower.startsWith("max-age=")) {
      const secs = Number(lower.slice("max-age=".length))
      if (Number.isFinite(secs) && secs <= 0) expired = true
    } else if (lower.startsWith("expires=")) {
      const ts = Date.parse(attr.slice("expires=".length))
      if (Number.isFinite(ts) && ts <= nowMs) expired = true
    }
  }

  if (expired) {
    cookies.delete(name)
  } else {
    cookies.set(name, value)
  }
}

export class AcpCookieJar {
  private readonly cookiesRef: Ref.Ref<Map<string, string>>

  constructor(
    initial?: Readonly<Record<string, string>>,
    cookiesRef?: Ref.Ref<Map<string, string>>
  ) {
    if (cookiesRef) {
      this.cookiesRef = cookiesRef
      return
    }
    const map = new Map<string, string>()
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        map.set(k, v)
      }
    }
    this.cookiesRef = cookieJarRuntime.runSync(Ref.make(map))
  }

  static make(initial?: Readonly<Record<string, string>>): Effect.Effect<AcpCookieJar> {
    return Effect.gen(function*() {
      const map = new Map<string, string>()
      if (initial) {
        for (const [k, v] of Object.entries(initial)) {
          map.set(k, v)
        }
      }
      const ref = yield* Ref.make(map)
      return new AcpCookieJar(undefined, ref)
    })
  }

  ingestResponseHeaders(headers: Headers): void {
    const rawList: Array<string> = []
    const maybeGetSetCookie = (headers as Headers & { getSetCookie?: () => Array<string> })
      .getSetCookie
    if (typeof maybeGetSetCookie === "function") {
      rawList.push(...maybeGetSetCookie.call(headers))
    } else {
      const single = headers.get("set-cookie")
      if (single) rawList.push(single)
    }
    for (const raw of rawList) {
      this.ingestSetCookieHeader(raw)
    }
  }

  ingestSetCookieHeader(headerValue: string, nowMs = Date.now()): void {
    const cookies = cookieJarRuntime.runSync(Ref.get(this.cookiesRef))
    applySetCookieHeader(cookies, headerValue, nowMs)
  }

  readonly ingestSetCookieHeaderEffect = Effect.fn("AcpCookieJar.ingestSetCookieHeader")(
    function*(this: AcpCookieJar, headerValue: string) {
      const nowMs = yield* Clock.currentTimeMillis
      const cookies = yield* Ref.get(this.cookiesRef)
      applySetCookieHeader(cookies, headerValue, nowMs)
    }
  )

  toCookieHeader(): string | undefined {
    const cookies = cookieJarRuntime.runSync(Ref.get(this.cookiesRef))
    if (cookies.size === 0) return undefined
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
  }

  get toCookieHeaderEffect(): Effect.Effect<string | undefined> {
    return Effect.map(Ref.get(this.cookiesRef), (cookies) =>
      cookies.size === 0 ? undefined : [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
    )
  }

  snapshot(): Readonly<Record<string, string>> {
    return Object.fromEntries(cookieJarRuntime.runSync(Ref.get(this.cookiesRef)).entries())
  }

  get snapshotEffect(): Effect.Effect<Readonly<Record<string, string>>> {
    return Effect.map(Ref.get(this.cookiesRef), (cookies) => Object.fromEntries(cookies.entries()))
  }

  clear(): void {
    cookieJarRuntime.runSync(Ref.get(this.cookiesRef)).clear()
  }

  get clearEffect(): Effect.Effect<void> {
    return Effect.flatMap(Ref.get(this.cookiesRef), (cookies) => Effect.sync(() => cookies.clear()))
  }
}

export class AcpCookieJarService extends Context.Service<
  AcpCookieJarService,
  AcpCookieJar
>()("@openagentsinc/effect-acp/AcpCookieJarService") {}

export const makeAcpCookieJarLayer = (
  initial?: Readonly<Record<string, string>>
): Layer.Layer<AcpCookieJarService> =>
  Layer.effect(AcpCookieJarService, AcpCookieJar.make(initial))

// ---- SSE Frame Parser ----

export interface ParsedSseEvent {
  readonly id?: string | undefined
  readonly event?: string | undefined
  readonly data: string
}

const createSseParser = (onEvent: (ev: ParsedSseEvent) => void) => {
  let buffer = ""
  let eventId: string | undefined
  let eventType: string | undefined
  let dataLines: Array<string> = []

  const flushEvent = () => {
    if (dataLines.length === 0) {
      eventType = undefined
      return
    }
    const data = dataLines.join("\n")
    const ev: ParsedSseEvent = {
      ...(eventId !== undefined ? { id: eventId } : {}),
      ...(eventType !== undefined ? { event: eventType } : {}),
      data
    }
    dataLines = []
    eventType = undefined
    onEvent(ev)
  }

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (line.length === 0) {
      flushEvent()
      return
    }
    if (line.startsWith(":")) {
      // SSE comment / keepalive
      return
    }
    const colonIdx = line.indexOf(":")
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
    let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1)
    if (value.startsWith(" ")) value = value.slice(1)

    if (field === "data") {
      dataLines.push(value)
    } else if (field === "id") {
      if (!value.includes("\0")) eventId = value
    } else if (field === "event") {
      eventType = value
    }
  }

  return {
    push: (chunk: string): void => {
      buffer += chunk
      let nlIdx = buffer.indexOf("\n")
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx)
        buffer = buffer.slice(nlIdx + 1)
        processLine(line)
        nlIdx = buffer.indexOf("\n")
      }
    },
    end: (): void => {
      if (buffer.length > 0) {
        processLine(buffer)
        buffer = ""
      }
      flushEvent()
    }
  }
}

// ---- Helper Functions ----

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

const idKey = (id: string | number): string => `${typeof id}:${String(id)}`

const extractSessionIdFromParams = (params: unknown): string | undefined => {
  const rec = asRecord(params)
  return typeof rec?.["sessionId"] === "string" && rec["sessionId"].length > 0
    ? rec["sessionId"]
    : undefined
}

// ---- Transport Implementation ----

interface ActiveSseStream {
  readonly scopeKey: string
  readonly sessionId: string | undefined
  readonly controller: AbortController
  fiber?: Fiber.Fiber<void, never> | undefined
  lastEventId: string | undefined
  closed: boolean
}

export const makeAcpHttpStreamTransport = (
  options: AcpHttpStreamTransportOptions
): Effect.Effect<AcpHttpStreamTransport, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const fetchImpl = options.fetch ?? globalThis.fetch
    const cookieJar = yield* AcpCookieJar.make(options.initialCookies)
    const autoReconnectSse = options.autoReconnectSse ?? true
    const maxReconnectAttempts = options.maxReconnectAttempts ?? 3
    const reconnectDelayMs = options.reconnectDelayMs ?? 15

    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()
    const activeStreams = new Map<string, ActiveSseStream>()
    const lastEventIds = new Map<string, string>()
    const incomingRequestSessionIds = new Map<string, string>()

    let connectionId: string | undefined
    let closed = false
    let queueTerminated = false

    const endQueueEffect: Effect.Effect<void> = Effect.suspend(() => {
      if (queueTerminated) return Effect.void
      queueTerminated = true
      return Queue.end(incomingQueue).pipe(Effect.asVoid)
    })

    const failQueueEffect = (err: AcpTransportError): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (queueTerminated) return Effect.void
        queueTerminated = true
        return Queue.failCause(incomingQueue, Cause.fail(err)).pipe(Effect.asVoid)
      })

    const buildHeaders = (extra: Record<string, string>): Record<string, string> => {
      const merged: Record<string, string> = {
        ...(options.headers ?? {}),
        ...extra
      }
      const cookieHeader = cookieJar.toCookieHeader()
      if (cookieHeader !== undefined) {
        merged["Cookie"] = merged["Cookie"]
          ? `${merged["Cookie"]}; ${cookieHeader}`
          : cookieHeader
      }
      return merged
    }

    const deliverIncomingMessageEffect = (msg: JsonRpcMessage): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (isJsonRpcRequest(msg)) {
          const sid = extractSessionIdFromParams(msg.params)
          if (sid !== undefined) {
            incomingRequestSessionIds.set(idKey(msg.id), sid)
          }
        }
        return queueTerminated ? Effect.void : Queue.offer(incomingQueue, msg).pipe(Effect.asVoid)
      })

    const toSseTransportError = (err: unknown): AcpTransportError =>
      err instanceof AcpTransportError
        ? err
        : new AcpTransportError({
            transport: "http",
            operation: "sse",
            detail: err instanceof Error ? err.message : String(err),
            cause: err
          })

    const openSseStreamInternalEffect = (
      sessionId: string | undefined
    ): Effect.Effect<void, AcpTransportError> =>
      Effect.gen(function* () {
        if (closed) return
        if (!connectionId) {
          return yield* Effect.fail(
            new AcpTransportError({
              transport: "http",
              operation: "sse",
              detail: "Cannot open SSE stream before initialize establishes Acp-Connection-Id"
            })
          )
        }
        const scopeKey = sessionId ? `session:${sessionId}` : "connection"
        const existing = activeStreams.get(scopeKey)
        if (existing && !existing.closed) return

        const controller = new AbortController()
        const streamState: ActiveSseStream = {
          scopeKey,
          sessionId,
          controller,
          lastEventId: lastEventIds.get(scopeKey),
          closed: false
        }
        activeStreams.set(scopeKey, streamState)

        const connectOnceEffect = (): Effect.Effect<Response, AcpTransportError> =>
          Effect.tryPromise({
            try: async () => {
              const headers = buildHeaders({
                Accept: "text/event-stream",
                [ACP_CONNECTION_ID_HEADER]: connectionId!,
                ...(sessionId !== undefined ? { [ACP_SESSION_ID_HEADER]: sessionId } : {}),
                ...(streamState.lastEventId !== undefined
                  ? { "Last-Event-ID": streamState.lastEventId }
                  : {})
              })
              const res = await fetchImpl(options.url, {
                method: "GET",
                headers,
                signal: controller.signal
              })
              cookieJar.ingestResponseHeaders(res.headers)
              if (!res.ok) {
                const text = await res.text().catch(() => "")
                throw new AcpTransportError({
                  transport: "http",
                  operation: "sse",
                  statusCode: res.status,
                  detail: text || `SSE GET ${options.url} failed with HTTP ${res.status}`
                })
              }
              return res
            },
            catch: toSseTransportError
          })

        const initialResponse = yield* connectOnceEffect().pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              activeStreams.delete(scopeKey)
            })
          )
        )

        const sleepReconnectEffect: Effect.Effect<void> =
          reconnectDelayMs <= 0 || controller.signal.aborted
            ? Effect.void
            : Effect.sleep(Duration.millis(reconnectDelayMs))

        const pumpLoopEffect = (firstResponse: Response): Effect.Effect<void> =>
          Effect.gen(function* () {
            let currentRes: Response | null = firstResponse
            let reconnectAttempt = 0

            while (!closed && !streamState.closed && !controller.signal.aborted) {
              const stepResult = yield* Effect.gen(function* () {
                if (!currentRes) {
                  currentRes = yield* connectOnceEffect()
                  reconnectAttempt = 0
                }
                const body = currentRes.body
                if (!body) {
                  currentRes = null
                  return "break" as const
                }
                const reader = body.getReader()
                const decoder = new TextDecoder()
                const pendingMessages: Array<JsonRpcMessage> = []
                const parser = createSseParser((ev) => {
                  if (ev.id !== undefined) {
                    streamState.lastEventId = ev.id
                    lastEventIds.set(scopeKey, ev.id)
                  }
                  const trimmed = ev.data.trim()
                  if (trimmed.length === 0) return
                  const parsed = parseJsonRpcText(trimmed)
                  if (parsed.kind === "message") {
                    pendingMessages.push(parsed.message)
                  }
                })

                const flushPending = Effect.gen(function* () {
                  if (pendingMessages.length === 0) return
                  const batch = pendingMessages.splice(0)
                  for (const msg of batch) {
                    yield* deliverIncomingMessageEffect(msg)
                  }
                })

                yield* Effect.gen(function* () {
                  while (!closed && !streamState.closed && !controller.signal.aborted) {
                    const readRes = yield* Effect.tryPromise({
                      try: () => reader.read(),
                      catch: toSseTransportError
                    })
                    if (readRes.done) break
                    if (readRes.value) {
                      parser.push(decoder.decode(readRes.value, { stream: true }))
                      yield* flushPending
                    }
                  }
                  parser.push(decoder.decode())
                  parser.end()
                  yield* flushPending
                }).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      reader.releaseLock()
                    })
                  )
                )

                currentRes = null
                return "continue" as const
              }).pipe(Effect.result)

              if (stepResult._tag === "Success") {
                if (stepResult.success === "break") break
                if (closed || streamState.closed || controller.signal.aborted) return
                if (!autoReconnectSse || reconnectAttempt >= maxReconnectAttempts) return
                reconnectAttempt += 1
                yield* sleepReconnectEffect
              } else {
                currentRes = null
                if (closed || streamState.closed || controller.signal.aborted) return
                if (!autoReconnectSse || reconnectAttempt >= maxReconnectAttempts) {
                  if (!sessionId) {
                    yield* failQueueEffect(stepResult.failure)
                  }
                  return
                }
                reconnectAttempt += 1
                yield* sleepReconnectEffect
              }
            }
          })

        streamState.fiber = yield* Effect.forkIn(pumpLoopEffect(initialResponse), scope)
      })

    const openSessionStream = (sessionId: string): Effect.Effect<void, AcpTransportError> =>
      openSseStreamInternalEffect(sessionId)

    const closeSessionStream = (sessionId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const scopeKey = `session:${sessionId}`
        const stream = activeStreams.get(scopeKey)
        if (!stream) return
        stream.closed = true
        stream.controller.abort()
        activeStreams.delete(scopeKey)
        if (stream.fiber) {
          yield* Fiber.interrupt(stream.fiber)
        }
      })

    const toPostTransportError = (err: unknown): AcpTransportError =>
      err instanceof AcpTransportError
        ? err
        : new AcpTransportError({
            transport: "http",
            operation: "post",
            detail: err instanceof Error ? err.message : String(err),
            cause: err
          })

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.gen(function* () {
        if (closed) {
          return yield* Effect.fail(
            new AcpTransportError({
              transport: "http",
              operation: "post",
              detail: "Cannot POST message: HTTP ACP transport is closed"
            })
          )
        }

        const isInitialize = isJsonRpcRequest(message) && message.method === "initialize"

        let sessionId: string | undefined
        if ("method" in message) {
          sessionId = extractSessionIdFromParams(message.params)
        } else if (isJsonRpcResponse(message) && message.id !== null) {
          const key = idKey(message.id)
          sessionId = incomingRequestSessionIds.get(key)
          incomingRequestSessionIds.delete(key)
        }

        const extraHeaders: Record<string, string> = {
          "Content-Type": "application/json",
          Accept: "application/json"
        }
        if (!isInitialize && connectionId !== undefined) {
          extraHeaders[ACP_CONNECTION_ID_HEADER] = connectionId
        }
        if (sessionId !== undefined) {
          extraHeaders[ACP_SESSION_ID_HEADER] = sessionId
        }

        const res = yield* Effect.tryPromise({
          try: () =>
            fetchImpl(options.url, {
              method: "POST",
              headers: buildHeaders(extraHeaders),
              body: JSON.stringify(message)
            }),
          catch: toPostTransportError
        })
        cookieJar.ingestResponseHeaders(res.headers)

        if (isInitialize) {
          const headerConnId = res.headers.get(ACP_CONNECTION_ID_HEADER)
          const bodyText = yield* Effect.tryPromise({
            try: () => res.text(),
            catch: toPostTransportError
          })
          if (!res.ok) {
            const parsedErr = parseJsonRpcText(bodyText)
            if (parsedErr.kind === "message" && isJsonRpcResponse(parsedErr.message)) {
              yield* deliverIncomingMessageEffect(parsedErr.message)
              return
            }
            return yield* Effect.fail(
              new AcpTransportError({
                transport: "http",
                operation: "initialize",
                statusCode: res.status,
                detail: bodyText || `POST ${options.url} initialize failed with HTTP ${res.status}`
              })
            )
          }

          let parsedJson: unknown
          try {
            parsedJson = JSON.parse(bodyText)
          } catch (cause) {
            return yield* Effect.fail(
              new AcpTransportError({
                transport: "http",
                operation: "initialize",
                detail: "Invalid JSON body in HTTP initialize response",
                cause
              })
            )
          }
          const validated = validateJsonRpcValue(parsedJson)
          if (validated.kind !== "message") {
            return yield* Effect.fail(
              new AcpTransportError({
                transport: "http",
                operation: "initialize",
                detail: `Invalid JSON-RPC initialize response: ${validated.kind}`
              })
            )
          }

          const bodyConnId =
            "result" in validated.message
              ? asRecord(validated.message.result)?.["connectionId"]
              : undefined
          const resolvedConnId =
            headerConnId ?? (typeof bodyConnId === "string" ? bodyConnId : undefined)
          if (resolvedConnId) {
            connectionId = resolvedConnId
            yield* openSseStreamInternalEffect(undefined)
          }
          yield* deliverIncomingMessageEffect(validated.message)
          return
        }

        if (res.status === 202) {
          yield* Effect.tryPromise(() => res.arrayBuffer()).pipe(Effect.ignore)
          return
        }

        const bodyText = yield* Effect.tryPromise(() => res.text()).pipe(
          Effect.orElseSucceed(() => "")
        )
        if (res.ok) {
          if (bodyText.trim().length > 0) {
            const parsed = parseJsonRpcText(bodyText)
            if (parsed.kind === "message") {
              yield* deliverIncomingMessageEffect(parsed.message)
            }
          }
          return
        }

        if (bodyText.trim().length > 0) {
          const parsed = parseJsonRpcText(bodyText)
          if (
            parsed.kind === "message" &&
            isJsonRpcResponse(parsed.message) &&
            parsed.message.id !== null
          ) {
            yield* deliverIncomingMessageEffect(parsed.message)
            return
          }
        }

        return yield* Effect.fail(
          new AcpTransportError({
            transport: "http",
            operation: "post",
            statusCode: res.status,
            detail: bodyText || `POST ${options.url} failed with HTTP ${res.status}`
          })
        )
      })

    const close: Effect.Effect<void> = Effect.gen(function* () {
      if (closed) return
      closed = true

      const streams = [...activeStreams.values()]
      activeStreams.clear()
      for (const stream of streams) {
        stream.closed = true
        stream.controller.abort()
        if (stream.fiber) {
          yield* Fiber.interrupt(stream.fiber)
        }
      }

      if (connectionId !== undefined) {
        const headers = buildHeaders({
          [ACP_CONNECTION_ID_HEADER]: connectionId
        })
        yield* Effect.tryPromise(() =>
          fetchImpl(options.url, {
            method: "DELETE",
            headers
          })
        ).pipe(Effect.ignore)
      }

      yield* cookieJar.clearEffect
      yield* endQueueEffect
    })

    yield* Effect.addFinalizer(() => close)

    return {
      kind: "http",
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close,
      openSessionStream,
      closeSessionStream,
      getConnectionId: () => connectionId,
      getCookies: () => cookieJar.snapshot(),
      getLastEventId: (scope = "connection") =>
        lastEventIds.get(scope === "connection" ? "connection" : `session:${scope}`)
    }
  })
