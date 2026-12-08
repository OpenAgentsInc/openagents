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
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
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
    this.cookiesRef = Ref.makeUnsafe(map)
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

    const cookies = Ref.getUnsafe(this.cookiesRef)
    if (expired) {
      cookies.delete(name)
    } else {
      cookies.set(name, value)
    }
  }

  readonly ingestSetCookieHeaderEffect = Effect.fn("AcpCookieJar.ingestSetCookieHeader")(
    function*(this: AcpCookieJar, headerValue: string) {
      const nowMs = yield* Clock.currentTimeMillis
      this.ingestSetCookieHeader(headerValue, nowMs)
    }
  )

  toCookieHeader(): string | undefined {
    const cookies = Ref.getUnsafe(this.cookiesRef)
    if (cookies.size === 0) return undefined
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
  }

  get toCookieHeaderEffect(): Effect.Effect<string | undefined> {
    return Effect.map(Ref.get(this.cookiesRef), (cookies) =>
      cookies.size === 0 ? undefined : [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
    )
  }

  snapshot(): Readonly<Record<string, string>> {
    return Object.fromEntries(Ref.getUnsafe(this.cookiesRef).entries())
  }

  get snapshotEffect(): Effect.Effect<Readonly<Record<string, string>>> {
    return Effect.map(Ref.get(this.cookiesRef), (cookies) => Object.fromEntries(cookies.entries()))
  }

  clear(): void {
    Ref.getUnsafe(this.cookiesRef).clear()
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

const waitDelay = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    if (typeof timer.unref === "function") timer.unref()
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })

// ---- Transport Implementation ----

interface ActiveSseStream {
  readonly scopeKey: string
  readonly sessionId: string | undefined
  readonly controller: AbortController
  lastEventId: string | undefined
  closed: boolean
}

export const makeAcpHttpStreamTransport = (
  options: AcpHttpStreamTransportOptions
): Effect.Effect<AcpHttpStreamTransport, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fetchImpl = options.fetch ?? globalThis.fetch
    const cookieJar = new AcpCookieJar(options.initialCookies)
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

    const deliverIncomingMessage = (msg: JsonRpcMessage): void => {
      if (isJsonRpcRequest(msg)) {
        const sid = extractSessionIdFromParams(msg.params)
        if (sid !== undefined) {
          incomingRequestSessionIds.set(idKey(msg.id), sid)
        }
      }
      if (!queueTerminated) {
        Queue.offerUnsafe(incomingQueue, msg)
      }
    }

    const openSseStreamInternal = async (sessionId: string | undefined): Promise<void> => {
      if (closed) return
      if (!connectionId) {
        throw new AcpTransportError({
          transport: "http",
          operation: "sse",
          detail: "Cannot open SSE stream before initialize establishes Acp-Connection-Id"
        })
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

      const connectOnce = async (): Promise<Response> => {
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
      }

      const initialResponse = await connectOnce().catch((err) => {
        activeStreams.delete(scopeKey)
        throw err instanceof AcpTransportError
          ? err
          : new AcpTransportError({
              transport: "http",
              operation: "sse",
              detail: err instanceof Error ? err.message : String(err),
              cause: err
            })
      })

      const pumpLoop = async (firstResponse: Response) => {
        let currentRes: Response | null = firstResponse
        let reconnectAttempt = 0

        while (!closed && !streamState.closed && !controller.signal.aborted) {
          try {
            if (!currentRes) {
              currentRes = await connectOnce()
              reconnectAttempt = 0
            }
            const body = currentRes.body
            if (!body) {
              currentRes = null
              break
            }
            const reader = body.getReader()
            const decoder = new TextDecoder()
            const parser = createSseParser((ev) => {
              if (ev.id !== undefined) {
                streamState.lastEventId = ev.id
                lastEventIds.set(scopeKey, ev.id)
              }
              const trimmed = ev.data.trim()
              if (trimmed.length === 0) return
              const parsed = parseJsonRpcText(trimmed)
              if (parsed.kind === "message") {
                deliverIncomingMessage(parsed.message)
              }
            })

            try {
              while (!closed && !streamState.closed && !controller.signal.aborted) {
                const { value, done } = await reader.read()
                if (done) break
                if (value) {
                  parser.push(decoder.decode(value, { stream: true }))
                }
              }
              parser.push(decoder.decode())
              parser.end()
            } finally {
              reader.releaseLock()
            }

            currentRes = null
            if (closed || streamState.closed || controller.signal.aborted) return
            if (!autoReconnectSse || reconnectAttempt >= maxReconnectAttempts) return
            reconnectAttempt += 1
            await waitDelay(reconnectDelayMs, controller.signal)
          } catch (err) {
            currentRes = null
            if (closed || streamState.closed || controller.signal.aborted) return
            if (!autoReconnectSse || reconnectAttempt >= maxReconnectAttempts) {
              const transportErr =
                err instanceof AcpTransportError
                  ? err
                  : new AcpTransportError({
                      transport: "http",
                      operation: "sse",
                      detail: err instanceof Error ? err.message : String(err),
                      cause: err
                    })
              if (!sessionId) {
                failQueue(transportErr)
              }
              return
            }
            reconnectAttempt += 1
            await waitDelay(reconnectDelayMs, controller.signal)
          }
        }
      }

      void pumpLoop(initialResponse)
    }

    const openSessionStream = (sessionId: string): Effect.Effect<void, AcpTransportError> =>
      Effect.tryPromise({
        try: () => openSseStreamInternal(sessionId),
        catch: (err) =>
          err instanceof AcpTransportError
            ? err
            : new AcpTransportError({
                transport: "http",
                operation: "sse",
                detail: err instanceof Error ? err.message : String(err),
                cause: err
              })
      })

    const closeSessionStream = (sessionId: string): Effect.Effect<void> =>
      Effect.sync(() => {
        const scopeKey = `session:${sessionId}`
        const stream = activeStreams.get(scopeKey)
        if (!stream) return
        stream.closed = true
        stream.controller.abort()
        activeStreams.delete(scopeKey)
      })

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.tryPromise({
        try: async () => {
          if (closed) {
            throw new AcpTransportError({
              transport: "http",
              operation: "post",
              detail: "Cannot POST message: HTTP ACP transport is closed"
            })
          }

          const isInitialize =
            isJsonRpcRequest(message) && message.method === "initialize"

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

          const res = await fetchImpl(options.url, {
            method: "POST",
            headers: buildHeaders(extraHeaders),
            body: JSON.stringify(message)
          })
          cookieJar.ingestResponseHeaders(res.headers)

          if (isInitialize) {
            const headerConnId = res.headers.get(ACP_CONNECTION_ID_HEADER)
            const bodyText = await res.text()
            if (!res.ok) {
              // Still surface JSON-RPC error responses (e.g., 400 with -32602 / -32022) if present
              const parsedErr = parseJsonRpcText(bodyText)
              if (parsedErr.kind === "message" && isJsonRpcResponse(parsedErr.message)) {
                deliverIncomingMessage(parsedErr.message)
                return
              }
              throw new AcpTransportError({
                transport: "http",
                operation: "initialize",
                statusCode: res.status,
                detail: bodyText || `POST ${options.url} initialize failed with HTTP ${res.status}`
              })
            }

            let parsedJson: unknown
            try {
              parsedJson = JSON.parse(bodyText)
            } catch (cause) {
              throw new AcpTransportError({
                transport: "http",
                operation: "initialize",
                detail: "Invalid JSON body in HTTP initialize response",
                cause
              })
            }
            const validated = validateJsonRpcValue(parsedJson)
            if (validated.kind !== "message") {
              throw new AcpTransportError({
                transport: "http",
                operation: "initialize",
                detail: `Invalid JSON-RPC initialize response: ${validated.kind}`
              })
            }

            const bodyConnId =
              "result" in validated.message
                ? asRecord(validated.message.result)?.["connectionId"]
                : undefined
            const resolvedConnId =
              headerConnId ?? (typeof bodyConnId === "string" ? bodyConnId : undefined)
            if (resolvedConnId) {
              connectionId = resolvedConnId
              await openSseStreamInternal(undefined)
            }
            deliverIncomingMessage(validated.message)
            return
          }

          if (res.status === 202) {
            // Drain empty body cleanly so HTTP connection returns to pool
            await res.arrayBuffer().catch(() => undefined)
            return
          }

          const bodyText = await res.text().catch(() => "")
          if (res.ok) {
            // Optional inline JSON-RPC response on 200 OK
            if (bodyText.trim().length > 0) {
              const parsed = parseJsonRpcText(bodyText)
              if (parsed.kind === "message") {
                deliverIncomingMessage(parsed.message)
              }
            }
            return
          }

          // Non-2xx response: if server returned a correlated JSON-RPC error response, route it
          if (bodyText.trim().length > 0) {
            const parsed = parseJsonRpcText(bodyText)
            if (
              parsed.kind === "message" &&
              isJsonRpcResponse(parsed.message) &&
              parsed.message.id !== null
            ) {
              deliverIncomingMessage(parsed.message)
              return
            }
          }

          throw new AcpTransportError({
            transport: "http",
            operation: "post",
            statusCode: res.status,
            detail: bodyText || `POST ${options.url} failed with HTTP ${res.status}`
          })
        },
        catch: (err) =>
          err instanceof AcpTransportError
            ? err
            : new AcpTransportError({
                transport: "http",
                operation: "post",
                detail: err instanceof Error ? err.message : String(err),
                cause: err
              })
      })

    const close: Effect.Effect<void> = Effect.promise(async () => {
      if (closed) return
      closed = true

      for (const stream of activeStreams.values()) {
        stream.closed = true
        stream.controller.abort()
      }
      activeStreams.clear()

      if (connectionId !== undefined) {
        const headers = buildHeaders({
          [ACP_CONNECTION_ID_HEADER]: connectionId
        })
        try {
          await fetchImpl(options.url, {
            method: "DELETE",
            headers
          })
        } catch {
          // Best-effort DELETE on close
        }
      }

      cookieJar.clear()
      endQueue()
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
