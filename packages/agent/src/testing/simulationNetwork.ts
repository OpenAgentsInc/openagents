/**
 * Deterministic in-memory `SimulationNetwork` for Effect v4 `HttpClient` and Web `fetch`.
 *
 * Adapted from `anomalyco/opencode` (`packages/simulation/src/backend/network.ts`, MIT)
 * for local-Psionic testing (`http://127.0.0.1:8093/v1`). Replaces outbound HTTP with an
 * explicit route table, logs `(time, method, url, matched)` via `Clock.currentTimeMillis`,
 * and fails closed with `HttpClientError` (`TransportError`) on any unregistered destination
 * so zero tests can silently reach the real network.
 */
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  type HttpMethod
} from "effect/http"

export interface Route {
  /** Return a response effect to claim the request, or `undefined` to pass. */
  readonly match: (
    request: HttpClientRequest.HttpClientRequest,
    url: URL
  ) =>
    | Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>
    | undefined
  /**
   * Optional direct Web `Response` handler used by `run.fetch` when `options.runEffect`
   * is not supplied, avoiding interior Effect runtime execution on Web `fetch` calls.
   */
  readonly matchWeb?:
    | ((
        request: HttpClientRequest.HttpClientRequest,
        url: URL
      ) => Response | Promise<Response> | undefined)
    | undefined
}

export interface LogEntry {
  readonly time: number
  readonly method: string
  readonly url: string
  readonly matched: boolean
  readonly headers: Readonly<Record<string, string>>
  readonly bodyText?: string | undefined
}

const LOG_LIMIT = 1_000
const textDecoder = new TextDecoder()

export function decodeRequestBodyText(
  request: HttpClientRequest.HttpClientRequest
): string | undefined {
  if (request.body._tag === "Uint8Array") {
    return textDecoder.decode(request.body.body)
  }
  return undefined
}

export function extractRequestHeaders(
  request: HttpClientRequest.HttpClientRequest
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") {
      out[key] = value
    }
  }
  return out
}

/** Static JSON route: exact `method` + `origin + pathname` match answered with a JSON body. */
export function json(
  method: HttpMethod.HttpMethod,
  url: string,
  body: unknown,
  init?: {
    readonly status?: number | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
  }
): Route {
  const buildWeb = (
    request: HttpClientRequest.HttpClientRequest,
    requestUrl: URL
  ): Response | undefined => {
    if (request.method !== method) return undefined
    if (requestUrl.origin + requestUrl.pathname !== url) return undefined
    const statusCode = init?.status ?? 200
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(init?.headers ?? {})
    }
    return new Response(JSON.stringify(body), { status: statusCode, headers })
  }
  return {
    match: (request, requestUrl) => {
      if (request.method !== method) return undefined
      if (requestUrl.origin + requestUrl.pathname !== url) return undefined
      return Effect.sync(() => {
        const webRes = buildWeb(request, requestUrl)!
        return HttpClientResponse.fromWeb(request, webRes)
      })
    },
    matchWeb: buildWeb
  }
}

/** Static HTTP status route (e.g. 529 overload, 503 busy, 413 context overflow). */
export function status(
  method: HttpMethod.HttpMethod,
  url: string,
  statusCode: number,
  body: string | Readonly<Record<string, unknown>> = "",
  headers?: Readonly<Record<string, string>>
): Route {
  const buildWeb = (
    request: HttpClientRequest.HttpClientRequest,
    requestUrl: URL
  ): Response | undefined => {
    if (request.method !== method) return undefined
    if (requestUrl.origin + requestUrl.pathname !== url) return undefined
    const isJson = typeof body !== "string"
    const wireBody = isJson ? JSON.stringify(body) : body
    const mergedHeaders: Record<string, string> = {
      "content-type": isJson ? "application/json" : "text/plain; charset=utf-8",
      ...(headers ?? {})
    }
    return new Response(statusCode === 204 || statusCode === 304 ? null : wireBody, {
      status: statusCode,
      headers: mergedHeaders
    })
  }
  return {
    match: (request, requestUrl) => {
      if (request.method !== method) return undefined
      if (requestUrl.origin + requestUrl.pathname !== url) return undefined
      return Effect.sync(() => {
        const webRes = buildWeb(request, requestUrl)!
        return HttpClientResponse.fromWeb(request, webRes)
      })
    },
    matchWeb: buildWeb
  }
}

export interface RunOptions {
  /**
   * Optional Effect runner used by `run.fetch` so callers driving an `EffectHostScheduler`
   * or custom `Clock` layer execute fetch requests on that exact Effect runtime.
   */
  readonly runEffect?: (<A, E>(effect: Effect.Effect<A, E>) => Promise<A>) | undefined
}

export interface Run {
  readonly client: HttpClient.HttpClient
  readonly fetch: typeof globalThis.fetch
  readonly log: () => Effect.Effect<ReadonlyArray<LogEntry>>
  readonly logSync: () => ReadonlyArray<LogEntry>
  readonly clearLog: () => Effect.Effect<void>
}

function toHttpClientRequest(
  input: string | URL | Request,
  init?: RequestInit
): HttpClientRequest.HttpClientRequest {
  const rawUrl =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
  const rawMethod = (
    init?.method ??
    (typeof input === "object" && !(input instanceof URL) ? input.method : undefined) ??
    "GET"
  ).toUpperCase() as HttpMethod.HttpMethod

  let req = HttpClientRequest.make(rawMethod)(rawUrl)
  let explicitContentType: string | undefined

  const applyHeaders = (source: HeadersInit | undefined): void => {
    if (!source) return
    const entries: Iterable<readonly [string, string]> =
      source instanceof Headers
        ? source.entries()
        : Array.isArray(source)
          ? (source as ReadonlyArray<readonly [string, string]>)
          : Object.entries(source)
    for (const [k, v] of entries) {
      if (typeof v === "string") {
        req = HttpClientRequest.setHeader(req, k, v)
        if (k.toLowerCase() === "content-type") {
          explicitContentType = v
        }
      }
    }
  }

  if (typeof input === "object" && !(input instanceof URL)) {
    applyHeaders(input.headers)
  }
  applyHeaders(init?.headers)

  const body = init?.body
  if (typeof body === "string") {
    req = HttpClientRequest.bodyText(req, body, explicitContentType ?? "application/json")
  } else if (body instanceof Uint8Array) {
    req = HttpClientRequest.bodyUint8Array(
      req,
      body,
      explicitContentType ?? "application/octet-stream"
    )
  } else if (body instanceof ArrayBuffer) {
    req = HttpClientRequest.bodyUint8Array(
      req,
      new Uint8Array(body),
      explicitContentType ?? "application/octet-stream"
    )
  }

  return req
}

function httpClientResponseToWeb(res: HttpClientResponse.HttpClientResponse): Response {
  const direct = HttpClientResponse.toWeb(res)
  if (Option.isSome(direct)) {
    return direct.value
  }
  const headers = new Headers()
  for (const [k, v] of Object.entries(res.headers)) {
    if (typeof v === "string") {
      headers.set(k, v)
    }
  }
  if (res.status === 204 || res.status === 304) {
    return new Response(null, { status: res.status, headers })
  }
  return new Response(Stream.toReadableStream(res.stream), {
    status: res.status,
    headers
  })
}

function wrapAbortAwareWebResponse(webResponse: Response, signal?: AbortSignal | null): Response {
  if (!signal || !webResponse.body) {
    return webResponse
  }

  const reader = webResponse.body.getReader()
  const abortAwareStream = new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = (): void => {
        const reason =
          signal.reason instanceof Error
            ? signal.reason
            : new DOMException("The operation was aborted.", "AbortError")
        controller.error(reason)
        void reader.cancel(reason).catch(() => {})
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener("abort", onAbort, { once: true })
    },
    async pull(controller) {
      if (signal.aborted) {
        const reason =
          signal.reason instanceof Error
            ? signal.reason
            : new DOMException("The operation was aborted.", "AbortError")
        controller.error(reason)
        return
      }
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      if (value) {
        controller.enqueue(value)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    }
  })

  return new Response(abortAwareStream, {
    status: webResponse.status,
    statusText: webResponse.statusText,
    headers: webResponse.headers
  })
}

function buildSimulationRun(
  routes: ReadonlyArray<Route>,
  options: RunOptions | undefined,
  nowMillisSync: () => number
): Run {
  const entriesMirror: Array<LogEntry> = []
  const recordEntry = (entry: LogEntry): void => {
    entriesMirror.push(entry)
    if (entriesMirror.length > LOG_LIMIT) {
      entriesMirror.splice(0, entriesMirror.length - LOG_LIMIT)
    }
  }

  const client = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      let matched:
        | Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>
        | undefined
      for (const route of routes) {
        matched = route.match(request, url)
        if (matched !== undefined) break
      }
      const bodyText = decodeRequestBodyText(request)
      recordEntry({
        time: yield* Clock.currentTimeMillis,
        method: request.method,
        url: url.toString(),
        matched: matched !== undefined,
        headers: extractRequestHeaders(request),
        ...(bodyText !== undefined ? { bodyText } : {})
      })
      if (matched !== undefined) {
        return yield* matched
      }
      return yield* Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: `Simulation denied unregistered network destination: ${request.method} ${url.toString()}`
          })
        })
      )
    })
  )

  const simulatedFetch = async (
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> => {
    const signal =
      init?.signal ??
      (typeof input === "object" && !(input instanceof URL) ? input.signal : undefined)
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new DOMException("The operation was aborted.", "AbortError")
    }

    const req = toHttpClientRequest(input, init)
    if (options?.runEffect) {
      const response = await options.runEffect(
        client.execute(req).pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false))
      )
      return wrapAbortAwareWebResponse(httpClientResponseToWeb(response), signal)
    }

    const reqUrl = new URL(req.url)
    let matchedWeb: Response | Promise<Response> | undefined
    for (const route of routes) {
      if (route.matchWeb) {
        matchedWeb = route.matchWeb(req, reqUrl)
        if (matchedWeb !== undefined) break
      }
    }
    const bodyText = decodeRequestBodyText(req)
    recordEntry({
      time: nowMillisSync(),
      method: req.method,
      url: reqUrl.toString(),
      matched: matchedWeb !== undefined,
      headers: extractRequestHeaders(req),
      ...(bodyText !== undefined ? { bodyText } : {})
    })
    if (matchedWeb !== undefined) {
      return wrapAbortAwareWebResponse(await matchedWeb, signal)
    }
    throw new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: req,
        description: `Simulation denied unregistered network destination: ${req.method} ${reqUrl.toString()}`
      })
    })
  }

  return {
    client,
    fetch: simulatedFetch as typeof globalThis.fetch,
    log: () => Effect.sync(() => [...entriesMirror]),
    logSync: () => [...entriesMirror],
    clearLog: () =>
      Effect.sync(() => {
        entriesMirror.length = 0
      })
  }
}

export const make = Effect.fn("SimulationNetwork.make")(function* (
  routes: ReadonlyArray<Route> = [],
  options?: RunOptions
) {
  const clock = yield* Clock.Clock
  return buildSimulationRun(routes, options, () => clock.currentTimeMillisUnsafe())
})

export const makeSync = (routes: ReadonlyArray<Route> = [], options?: RunOptions): Run =>
  buildSimulationRun(routes, options, () => Date.now())

export const layer = (
  routes: ReadonlyArray<Route> = [],
  options?: RunOptions
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(HttpClient.HttpClient, make(routes, options).pipe(Effect.map((run) => run.client)))
