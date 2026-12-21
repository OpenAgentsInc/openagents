/**
 * `PsionicClient` — Typed Effect v4 HTTP + Dual-Tier SSE client for `PsionicApi`
 * (`Wave 4A` / `#14808`).
 *
 * Works identically over loopback HTTP (`ServerProcess`) and zero-TCP-socket in-process
 * `ServerFetch` (`(request: Request) => Promise<Response>`).
 *
 * Includes:
 * - Exact `Schema.TaggedError` protocol error decoding (`401`, `403`, `404`, `409`, `503`)
 * - Tier 1 `subscribeEvents()` with `2,000ms` connect timeout (`server.connected`) +
 *   `45,000ms` heartbeat idle watchdog + `SubscriberOverflowError` propagation
 * - Tier 2 `followSessionLog(sessionID, { afterSeq })` with automatic `highestSeenSeq`
 *   cursor tracking and reconnect resume (`0` gaps, `0` duplicates)
 */
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { PSIONIC_DIRECTORY_HEADER } from "../protocol/api.ts"
import {
  NonLoopbackForbiddenError,
  PsionicProtocolErrorSchema,
  SubscriberOverflowError,
  type PsionicProtocolError
} from "../protocol/errors.ts"
import { PsionicServerEvent, SessionLogEntry } from "../protocol/events.ts"
import { isStrictLoopbackUrl } from "../protocol/loopback.ts"
import {
  AbortSessionResponse,
  BackgroundSessionResponse,
  ExecuteSessionCommandResponse,
  PromptSessionResponse,
  RemoveSessionResult,
  RewindSessionResponse,
  ServerHealthInfo,
  ServerShutdownResponse,
  SessionStateSnapshot,
  SessionSummaryInfo,
  SessionTasksResponse,
  SettleApprovalResponse,
  StopSessionTaskResponse,
  type AbortSessionRequest,
  type ConfigureSessionRequest,
  type CreateSessionRequest,
  type ExecuteSessionCommandRequest,
  type PromptSessionRequest,
  type RewindSessionRequest,
  type SettleApprovalRequest
} from "../protocol/session.ts"

export const DEFAULT_CONNECT_TIMEOUT_MS = 2_000
export const DEFAULT_IDLE_TIMEOUT_MS = 45_000

export class PsionicTransportError extends Schema.TaggedError<PsionicTransportError>()(
  "PsionicTransportError",
  {
    url: Schema.String,
    reason: Schema.Literals(["connect_timeout", "idle_timeout", "network", "protocol"]),
    status: Schema.optional(Schema.Int),
    message: Schema.String
  }
) {}

export type PsionicClientError = PsionicProtocolError | PsionicTransportError

export type FetchLike =
  | ((request: Request) => Promise<Response>)
  | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)

export interface PsionicClientOptions {
  readonly baseUrl?: string | undefined
  readonly token?: string | undefined
  readonly directory?: string | undefined
  readonly strictLoopback?: boolean | undefined
  readonly fetch?: FetchLike | undefined
  readonly httpClient?: HttpClient.HttpClient | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
}

export interface SubscribeEventsOptions {
  readonly types?: ReadonlyArray<string> | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface FollowSessionLogOptions {
  readonly afterSeq?: number | undefined
  readonly follow?: boolean | undefined
  readonly limit?: number | undefined
  readonly reconnect?: boolean | undefined
  readonly maxReconnects?: number | undefined
  readonly reconnectDelayMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface PsionicClientShape {
  readonly baseUrl: string
  readonly directory: string | undefined
  readonly withDirectory: (directory: string) => PsionicClientShape
  readonly health: () => Effect.Effect<ServerHealthInfo, PsionicClientError>
  readonly shutdown: () => Effect.Effect<ServerShutdownResponse, PsionicClientError>
  readonly listSessions: (options?: {
    readonly directory?: string | undefined
    readonly includeCatalog?: boolean | undefined
  }) => Effect.Effect<ReadonlyArray<SessionSummaryInfo>, PsionicClientError>
  readonly createSession: (
    input?: CreateSessionRequest
  ) => Effect.Effect<SessionSummaryInfo, PsionicClientError>
  readonly getSession: (
    sessionID: string
  ) => Effect.Effect<SessionSummaryInfo, PsionicClientError>
  readonly removeSession: (
    sessionID: string
  ) => Effect.Effect<RemoveSessionResult, PsionicClientError>
  readonly prompt: (
    sessionID: string,
    input: PromptSessionRequest
  ) => Effect.Effect<PromptSessionResponse, PsionicClientError>
  readonly abort: (
    sessionID: string,
    input?: AbortSessionRequest
  ) => Effect.Effect<AbortSessionResponse, PsionicClientError>
  readonly respawn: (
    sessionID: string
  ) => Effect.Effect<SessionSummaryInfo, PsionicClientError>
  readonly rewind: (
    sessionID: string,
    input: RewindSessionRequest
  ) => Effect.Effect<RewindSessionResponse, PsionicClientError>
  readonly configureSession: (
    sessionID: string,
    input: ConfigureSessionRequest
  ) => Effect.Effect<SessionSummaryInfo, PsionicClientError>
  readonly settleApproval: (
    sessionID: string,
    approvalID: string,
    input: SettleApprovalRequest
  ) => Effect.Effect<SettleApprovalResponse, PsionicClientError>
  readonly background: (
    sessionID: string
  ) => Effect.Effect<BackgroundSessionResponse, PsionicClientError>
  readonly listTasks: (
    sessionID: string,
    options?: { readonly taskID?: string | undefined; readonly maxBytes?: number | undefined }
  ) => Effect.Effect<SessionTasksResponse, PsionicClientError>
  readonly stopTask: (
    sessionID: string,
    taskID: string
  ) => Effect.Effect<StopSessionTaskResponse, PsionicClientError>
  readonly executeCommand: (
    sessionID: string,
    input: ExecuteSessionCommandRequest
  ) => Effect.Effect<ExecuteSessionCommandResponse, PsionicClientError>
  readonly getSnapshot: (
    sessionID: string
  ) => Effect.Effect<SessionStateSnapshot, PsionicClientError>
  readonly subscribeEvents: (
    options?: SubscribeEventsOptions
  ) => Stream.Stream<PsionicServerEvent, PsionicClientError>
  readonly readSessionLog: (
    sessionID: string,
    options?: { readonly afterSeq?: number | undefined; readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<SessionLogEntry>, PsionicClientError>
  readonly followSessionLog: (
    sessionID: string,
    options?: FollowSessionLogOptions
  ) => Stream.Stream<SessionLogEntry, PsionicClientError>
}

const decodeProtocolError = Schema.decodeUnknownOption(
  Schema.fromJsonString(PsionicProtocolErrorSchema)
)
const decodeServerEvent = Schema.decodeUnknownOption(Schema.fromJsonString(PsionicServerEvent))
const decodeSessionLogEntry = Schema.decodeUnknownOption(Schema.fromJsonString(SessionLogEntry))
const SessionListPayload = Schema.Struct({ sessions: Schema.Array(SessionSummaryInfo) })
const SubscriberOverflowPayload = Schema.Struct({
  _tag: Schema.Literal("SubscriberOverflowError"),
  capacity: Schema.Int,
  message: Schema.String
})
const decodeOverflow = Schema.decodeUnknownOption(
  Schema.fromJsonString(SubscriberOverflowPayload)
)

interface ParsedSseFrame {
  readonly event?: string | undefined
  readonly id?: string | undefined
  readonly data?: string | undefined
  readonly comment: boolean
}

function parseRawSseFrame(rawFrame: string): ParsedSseFrame {
  let eventName: string | undefined
  let eventId: string | undefined
  const dataLines: Array<string> = []
  let sawComment = false

  for (const line of rawFrame.split(/\r?\n/)) {
    if (line.startsWith(":")) {
      sawComment = true
      continue
    }
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim()
    } else if (line.startsWith("id:")) {
      eventId = line.slice(3).trim()
    } else if (line.startsWith("data:")) {
      const rest = line.slice(5)
      dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest)
    }
  }

  return {
    ...(eventName !== undefined ? { event: eventName } : {}),
    ...(eventId !== undefined ? { id: eventId } : {}),
    ...(dataLines.length > 0 ? { data: dataLines.join("\n") } : {}),
    comment: sawComment && dataLines.length === 0
  }
}

export function normalizeFetch(custom?: FetchLike): (request: Request) => Promise<Response> {
  if (!custom) {
    return (req) => globalThis.fetch(req)
  }
  return (req) => (custom as (request: Request) => Promise<Response>)(req)
}

export function makePsionicClient(options: PsionicClientOptions = {}): PsionicClientShape {
  const rawBase = (options.baseUrl ?? "http://127.0.0.1:0").replace(/\/+$/, "")
  const strictLoopback = options.strictLoopback !== false
  const executeFetch = normalizeFetch(options.fetch)
  const defaultConnectTimeout = Math.max(50, options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS)
  const defaultIdleTimeout = Math.max(100, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS)

  const checkUrl = (targetUrl: string): NonLoopbackForbiddenError | undefined => {
    if (strictLoopback && !isStrictLoopbackUrl(targetUrl)) {
      return new NonLoopbackForbiddenError({
        url: targetUrl,
        message: `Blocked non-loopback PsionicServer URL '${targetUrl}'`
      })
    }
    return undefined
  }

  const buildHeaders = (extra?: Readonly<Record<string, string>>): Headers => {
    const headers = new Headers(extra)
    if (options.token) {
      headers.set("authorization", `Bearer ${options.token}`)
    }
    if (options.directory) {
      headers.set(PSIONIC_DIRECTORY_HEADER, encodeURIComponent(options.directory))
    }
    return headers
  }

  const decodeErrorResponse = (
    url: string,
    status: number,
    rawText: string
  ): PsionicClientError => {
    const decoded = decodeProtocolError(rawText)
    if (decoded._tag === "Some") {
      return decoded.value
    }
    return new PsionicTransportError({
      url,
      reason: "protocol",
      status,
      message: rawText.trim() || `HTTP ${status} from ${url}`
    })
  }

  const requestJson = <S extends Schema.Top>(
    method: string,
    pathname: string,
    responseSchema: S,
    body?: unknown
  ): Effect.Effect<S["Type"], PsionicClientError> =>
    Effect.gen(function* () {
      const url = `${rawBase}${pathname}`
      const badLoopback = checkUrl(url)
      if (badLoopback) return yield* badLoopback

      const headers = buildHeaders({
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {})
      })
      let status: number
      let rawText: string
      if (options.httpClient) {
        const headerObj: Record<string, string> = {}
        headers.forEach((v, k) => {
          headerObj[k] = v
        })
        let clientReq = HttpClientRequest.make(
          method as "GET" | "POST" | "DELETE" | "PUT" | "PATCH"
        )(url).pipe(HttpClientRequest.setHeaders(headerObj))
        if (body !== undefined) {
          clientReq = HttpClientRequest.bodyJsonUnsafe(clientReq, body)
        }
        const clientRes = yield* options.httpClient.execute(clientReq).pipe(
          Effect.mapError(
            (err) =>
              new PsionicTransportError({
                url,
                reason: "network",
                message: err.message
              })
          )
        )
        status = clientRes.status
        rawText = yield* clientRes.text.pipe(
          Effect.mapError(
            (err) =>
              new PsionicTransportError({
                url,
                reason: "network",
                status: clientRes.status,
                message: err.message
              })
          )
        )
      } else {
        const req = new Request(url, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        })
        const res = yield* Effect.tryPromise({
          try: () => executeFetch(req),
          catch: (err) =>
            new PsionicTransportError({
              url,
              reason: "network",
              message: err instanceof Error ? err.message : String(err)
            })
        })
        status = res.status
        rawText = yield* Effect.tryPromise({
          try: () => res.text(),
          catch: (err) =>
            new PsionicTransportError({
              url,
              reason: "network",
              status: res.status,
              message: err instanceof Error ? err.message : String(err)
            })
        })
      }
      if (status < 200 || status >= 300) {
        return yield* decodeErrorResponse(url, status, rawText)
      }
      const jsonSchema = Schema.fromJsonString(responseSchema as unknown as Schema.Codec<S["Type"], string>)
      return yield* Schema.decodeUnknownEffect(jsonSchema)(rawText).pipe(
        Effect.mapError(
          (err) =>
            new PsionicTransportError({
              url,
              reason: "protocol",
              status,
              message: `Invalid response schema from ${pathname}: ${err.message}`
            })
        )
      )
    })

  const openRawSseFrames = (input: {
    readonly pathname: string
    readonly connectTimeoutMs: number
    readonly idleTimeoutMs: number
    readonly requireConnectedFirstFrame: boolean
    readonly externalSignal?: AbortSignal | undefined
  }): Stream.Stream<ParsedSseFrame, PsionicClientError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const url = `${rawBase}${input.pathname}`
        const badLoopback = checkUrl(url)
        if (badLoopback) return Stream.fail(badLoopback)

        if (options.httpClient) {
          const headerObj: Record<string, string> = {}
          buildHeaders({ accept: "text/event-stream" }).forEach((v, k) => {
            headerObj[k] = v
          })
          const clientReq = HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeaders(headerObj)
          )
          const clientRes = yield* options.httpClient.execute(clientReq).pipe(
            Effect.mapError(
              (err): PsionicClientError =>
                new PsionicTransportError({
                  url,
                  reason: "network",
                  message: err.message
                })
            )
          )
          if (clientRes.status !== 200) {
            const errBody = yield* clientRes.text.pipe(Effect.orElseSucceed(() => ""))
            return Stream.fail(decodeErrorResponse(url, clientRes.status, errBody))
          }
          let sseBuf = ""
          return clientRes.stream.pipe(
            Stream.decodeText(),
            Stream.mapError(
              (err): PsionicClientError =>
                new PsionicTransportError({
                  url,
                  reason: "network",
                  message: err.message
                })
            ),
            Stream.flatMap((chunk) => {
              sseBuf += chunk.replaceAll("\r\n", "\n")
              const parsedFrames: Array<ParsedSseFrame> = []
              for (;;) {
                const sep = sseBuf.indexOf("\n\n")
                if (sep === -1) break
                const rawFrame = sseBuf.slice(0, sep)
                sseBuf = sseBuf.slice(sep + 2)
                if (rawFrame.trim().length > 0) {
                  parsedFrames.push(parseRawSseFrame(rawFrame))
                }
              }
              return Stream.fromIterable(parsedFrames)
            })
          )
        }

        const queue = yield* Queue.unbounded<ParsedSseFrame, PsionicClientError | Cause.Done>()
        const abortCtrl = new AbortController()
        let failureReason: "connect_timeout" | "idle_timeout" | undefined

        const onExternalAbort = (): void => {
          abortCtrl.abort()
          Queue.endUnsafe(queue)
        }
        if (input.externalSignal?.aborted) {
          return Stream.empty
        }
        input.externalSignal?.addEventListener("abort", onExternalAbort, { once: true })

        let connectTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
          failureReason = "connect_timeout"
          abortCtrl.abort()
        }, input.connectTimeoutMs)
        connectTimer.unref?.()

        let idleTimer: ReturnType<typeof setTimeout> | undefined
        const resetIdleWatchdog = (): void => {
          if (idleTimer !== undefined) clearTimeout(idleTimer)
          idleTimer = setTimeout(() => {
            failureReason = "idle_timeout"
            abortCtrl.abort()
          }, input.idleTimeoutMs)
          idleTimer.unref?.()
        }

        const clearTimers = (): void => {
          if (connectTimer !== undefined) {
            clearTimeout(connectTimer)
            connectTimer = undefined
          }
          if (idleTimer !== undefined) {
            clearTimeout(idleTimer)
            idleTimer = undefined
          }
        }

        const pump = async (): Promise<void> => {
          try {
            const req = new Request(url, {
              method: "GET",
              headers: buildHeaders({ accept: "text/event-stream" }),
              signal: abortCtrl.signal
            })
            const res = await executeFetch(req)
            if (res.status !== 200) {
              clearTimers()
              const errBody = await res.text().catch(() => "")
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(decodeErrorResponse(url, res.status, errBody))
              )
              return
            }
            if (!res.body) {
              clearTimers()
              Queue.endUnsafe(queue)
              return
            }
            if (!input.requireConnectedFirstFrame) {
              if (connectTimer !== undefined) {
                clearTimeout(connectTimer)
                connectTimer = undefined
              }
              resetIdleWatchdog()
            }

            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""
            let sawFirstEvent = !input.requireConnectedFirstFrame

            try {
              for (;;) {
                const chunk = await reader.read()
                if (chunk.done) break
                if (sawFirstEvent) {
                  resetIdleWatchdog()
                }
                buffer += decoder.decode(chunk.value, { stream: true }).replaceAll("\r\n", "\n")
                for (;;) {
                  const sep = buffer.indexOf("\n\n")
                  if (sep === -1) break
                  const rawFrame = buffer.slice(0, sep)
                  buffer = buffer.slice(sep + 2)
                  if (rawFrame.trim().length === 0) continue
                  const parsed = parseRawSseFrame(rawFrame)
                  if (!sawFirstEvent && !parsed.comment) {
                    sawFirstEvent = true
                    if (connectTimer !== undefined) {
                      clearTimeout(connectTimer)
                      connectTimer = undefined
                    }
                    resetIdleWatchdog()
                  }
                  Queue.offerUnsafe(queue, parsed)
                }
              }
              clearTimers()
              Queue.endUnsafe(queue)
            } finally {
              void reader.cancel().catch(() => undefined)
            }
          } catch (err) {
            clearTimers()
            if (input.externalSignal?.aborted) {
              Queue.endUnsafe(queue)
              return
            }
            if (failureReason === "connect_timeout") {
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  new PsionicTransportError({
                    url,
                    reason: "connect_timeout",
                    message: `Timed out connecting to SSE stream ${input.pathname} after ${input.connectTimeoutMs}ms`
                  })
                )
              )
              return
            }
            if (failureReason === "idle_timeout") {
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  new PsionicTransportError({
                    url,
                    reason: "idle_timeout",
                    message: `SSE stream ${input.pathname} stalled with no heartbeat for ${input.idleTimeoutMs}ms`
                  })
                )
              )
              return
            }
            if (abortCtrl.signal.aborted) {
              Queue.endUnsafe(queue)
              return
            }
            Queue.failCauseUnsafe(
              queue,
              Cause.fail(
                new PsionicTransportError({
                  url,
                  reason: "network",
                  message: err instanceof Error ? err.message : String(err)
                })
              )
            )
          }
        }

        void pump()

        return Stream.fromQueue(queue).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              clearTimers()
              input.externalSignal?.removeEventListener("abort", onExternalAbort)
              if (!abortCtrl.signal.aborted) {
                abortCtrl.abort()
              }
            })
          )
        )
      })
    )

  const subscribeEvents = (
    subOpts: SubscribeEventsOptions = {}
  ): Stream.Stream<PsionicServerEvent, PsionicClientError> => {
    const query =
      subOpts.types && subOpts.types.length > 0
        ? `?types=${encodeURIComponent(subOpts.types.join(","))}`
        : ""
    let verifiedFirstEvent = false
    return openRawSseFrames({
      pathname: `/api/event${query}`,
      connectTimeoutMs: subOpts.connectTimeoutMs ?? defaultConnectTimeout,
      idleTimeoutMs: subOpts.idleTimeoutMs ?? defaultIdleTimeout,
      requireConnectedFirstFrame: true,
      externalSignal: subOpts.signal
    }).pipe(
      Stream.filter((frame) => !frame.comment && frame.data !== undefined),
      Stream.mapEffect(
        (frame): Effect.Effect<PsionicServerEvent, PsionicClientError> => {
          if (frame.event === "subscriber.overflow" && frame.data) {
            const overflow = decodeOverflow(frame.data)
            if (overflow._tag === "Some") {
              return Effect.fail(
                new SubscriberOverflowError({
                  capacity: overflow.value.capacity,
                  message: overflow.value.message
                })
              )
            }
          }
          const decoded = frame.data ? decodeServerEvent(frame.data) : { _tag: "None" as const }
          if (decoded._tag === "None") {
            return Effect.fail(
              new PsionicTransportError({
                url: `${rawBase}/api/event`,
                reason: "protocol",
                message: "Received malformed event frame on /api/event"
              })
            )
          }
          if (!verifiedFirstEvent) {
            verifiedFirstEvent = true
            if (decoded.value.type !== "server.connected") {
              return Effect.fail(
                new PsionicTransportError({
                  url: `${rawBase}/api/event`,
                  reason: "protocol",
                  message: `Expected server.connected first event, received '${decoded.value.type}'`
                })
              )
            }
          }
          return Effect.succeed(decoded.value)
        }
      )
    )
  }

  const singleLogPass = (
    sessionID: string,
    afterSeq: number,
    follow: boolean,
    limit: number | undefined,
    idleTimeoutMs: number,
    signal: AbortSignal | undefined
  ): Stream.Stream<SessionLogEntry, PsionicClientError> => {
    const params = new URLSearchParams()
    params.set("after", String(afterSeq))
    params.set("follow", follow ? "true" : "false")
    if (limit !== undefined) params.set("limit", String(limit))
    return openRawSseFrames({
      pathname: `/api/session/${encodeURIComponent(sessionID)}/log?${params.toString()}`,
      connectTimeoutMs: defaultConnectTimeout,
      idleTimeoutMs,
      requireConnectedFirstFrame: false,
      externalSignal: signal
    }).pipe(
      Stream.filter((frame) => !frame.comment && frame.data !== undefined),
      Stream.mapEffect(
        (frame): Effect.Effect<SessionLogEntry, PsionicClientError> => {
          const decoded = frame.data ? decodeSessionLogEntry(frame.data) : { _tag: "None" as const }
          if (decoded._tag === "None") {
            return Effect.fail(
              new PsionicTransportError({
                url: `${rawBase}/api/session/${sessionID}/log`,
                reason: "protocol",
                message: "Malformed SessionLogEntry SSE frame"
              })
            )
          }
          return Effect.succeed(decoded.value)
        }
      )
    )
  }

  const followSessionLog = (
    sessionID: string,
    logOpts: FollowSessionLogOptions = {}
  ): Stream.Stream<SessionLogEntry, PsionicClientError> => {
    const follow = logOpts.follow !== false
    const idleMs = logOpts.idleTimeoutMs ?? defaultIdleTimeout
    const autoReconnect = follow && logOpts.reconnect === true
    const maxReconnects = Math.max(0, logOpts.maxReconnects ?? 8)
    const reconnectDelayMs = Math.max(0, logOpts.reconnectDelayMs ?? 15)
    let highestSeenSeq = Math.max(0, logOpts.afterSeq ?? 0)
    let reconnectCount = 0

    const runFromCursor = (): Stream.Stream<SessionLogEntry, PsionicClientError> =>
      Stream.suspend(() =>
        singleLogPass(
          sessionID,
          highestSeenSeq,
          follow,
          logOpts.limit,
          idleMs,
          logOpts.signal
        ).pipe(
          Stream.filter((entry) => {
            if (entry.seq <= highestSeenSeq) return false
            highestSeenSeq = entry.seq
            return true
          }),
          autoReconnect
            ? Stream.catchIf(
                (err): err is PsionicTransportError =>
                  err._tag === "PsionicTransportError" &&
                  reconnectCount < maxReconnects &&
                  !logOpts.signal?.aborted,
                () => {
                  reconnectCount += 1
                  return reconnectDelayMs > 0
                    ? Stream.fromEffect(Effect.sleep(Duration.millis(reconnectDelayMs))).pipe(
                        Stream.drain,
                        Stream.concat(runFromCursor())
                      )
                    : runFromCursor()
                }
              )
            : (s) => s
        )
      )

    return runFromCursor()
  }

  return {
    baseUrl: rawBase,
    directory: options.directory,
    withDirectory: (directory: string) =>
      makePsionicClient({
        ...options,
        directory
      }),
    health: () => requestJson("GET", "/api/health", ServerHealthInfo),
    shutdown: () => requestJson("POST", "/api/shutdown", ServerShutdownResponse, {}),
    listSessions: (query) => {
      const params = new URLSearchParams()
      if (query?.directory) params.set("directory", query.directory)
      if (query?.includeCatalog) params.set("includeCatalog", "true")
      const qs = params.toString()
      return requestJson("GET", `/api/session${qs ? `?${qs}` : ""}`, SessionListPayload).pipe(
        Effect.map((r) => r.sessions)
      )
    },
    createSession: (input = {}) =>
      requestJson("POST", "/api/session", SessionSummaryInfo, input),
    getSession: (sessionID) =>
      requestJson("GET", `/api/session/${encodeURIComponent(sessionID)}`, SessionSummaryInfo),
    removeSession: (sessionID) =>
      requestJson("DELETE", `/api/session/${encodeURIComponent(sessionID)}`, RemoveSessionResult),
    prompt: (sessionID, input) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/prompt`,
        PromptSessionResponse,
        input
      ),
    abort: (sessionID, input = {}) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/abort`,
        AbortSessionResponse,
        input
      ),
    respawn: (sessionID) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/respawn`,
        SessionSummaryInfo,
        {}
      ),
    rewind: (sessionID, input) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/rewind`,
        RewindSessionResponse,
        input
      ),
    configureSession: (sessionID, input) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/config`,
        SessionSummaryInfo,
        input
      ),
    settleApproval: (sessionID, approvalID, input) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/approval/${encodeURIComponent(approvalID)}`,
        SettleApprovalResponse,
        input
      ),
    background: (sessionID) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/background`,
        BackgroundSessionResponse,
        {}
      ),
    listTasks: (sessionID, query) => {
      const params = new URLSearchParams()
      if (query?.taskID) params.set("taskID", query.taskID)
      if (query?.maxBytes !== undefined) params.set("maxBytes", String(query.maxBytes))
      const qs = params.toString()
      return requestJson(
        "GET",
        `/api/session/${encodeURIComponent(sessionID)}/tasks${qs ? `?${qs}` : ""}`,
        SessionTasksResponse
      )
    },
    stopTask: (sessionID, taskID) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/tasks/${encodeURIComponent(taskID)}/stop`,
        StopSessionTaskResponse,
        {}
      ),
    executeCommand: (sessionID, input) =>
      requestJson(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/command`,
        ExecuteSessionCommandResponse,
        input
      ),
    getSnapshot: (sessionID) =>
      requestJson(
        "GET",
        `/api/session/${encodeURIComponent(sessionID)}/snapshot`,
        SessionStateSnapshot
      ),
    subscribeEvents,
    readSessionLog: (sessionID, readOpts) =>
      Stream.runCollect(
        followSessionLog(sessionID, {
          afterSeq: readOpts?.afterSeq ?? 0,
          follow: false,
          limit: readOpts?.limit
        })
      ),
    followSessionLog
  }
}

export const PsionicClient = {
  make: makePsionicClient
} as const
