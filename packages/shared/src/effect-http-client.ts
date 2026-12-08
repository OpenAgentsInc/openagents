// Firm reason: 6 (Shared Effect v4 HttpClient service & boundary helpers with timeout, Schedule.exponential retry, and Schema decoding #14522).
import {
  Context,
  Duration,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Schedule,
  Schema
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse
} from "effect/http"

const decodeHttpJsonUnknownOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

export class HttpApiError extends Schema.TaggedError<HttpApiError>()("HttpApiError", {
  method: Schema.String,
  url: Schema.String,
  status: Schema.NullOr(Schema.Number),
  body: Schema.optional(Schema.String),
  message: Schema.String
}) {}

export type ApiHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"

export interface ApiHttpRequestOptions {
  readonly method?: ApiHttpMethod | undefined
  readonly url: string
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly jsonBody?: unknown
  readonly textBody?: string | undefined
  readonly rawBody?: BodyInit | null | undefined
  readonly credentials?: RequestCredentials | undefined
  readonly cache?: RequestCache | undefined
  readonly timeoutMs?: number | undefined
  readonly retries?: number | undefined
  readonly retryBaseDelayMs?: number | undefined
}

export interface ApiHttpResponse {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly text: string
  readonly json: <T = unknown>() => T | null
}

export interface ApiHttpClientApi {
  readonly request: (
    opts: ApiHttpRequestOptions
  ) => Effect.Effect<ApiHttpResponse, HttpApiError>
  readonly requestJson: <A, I>(
    opts: ApiHttpRequestOptions,
    schema: Schema.Codec<A, I>
  ) => Effect.Effect<A, HttpApiError>
  readonly fetchCompat: (
    url: string,
    init?: RequestInit & { readonly timeoutMs?: number | undefined; readonly retries?: number | undefined }
  ) => Effect.Effect<Response, HttpApiError>
}

export class ApiHttpClient extends Context.Service<
  ApiHttpClient,
  ApiHttpClientApi
>()("@openagentsinc/shared/ApiHttpClient") {}

const resolveRequestUrl = (rawUrl: string): string => {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl
  const origin =
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : "http://localhost"
  return rawUrl.startsWith("/") ? `${origin}${rawUrl}` : `${origin}/${rawUrl}`
}

const normalizeHeadersInput = (
  headers?: HeadersInit | Readonly<Record<string, string>> | undefined
): Record<string, string> => {
  const out: Record<string, string> = {}
  if (!headers) return out
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k] = v
    })
    return out
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v
    }
    return out
  }
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

const isTransientStatus = (status: number | null): boolean =>
  status === null || status === 429 || status === 502 || status === 503 || status === 504

const buildHttpRequest = (
  method: ApiHttpMethod,
  url: string,
  headers: Readonly<Record<string, string>>,
  opts: {
    readonly jsonBody?: unknown
    readonly textBody?: string | undefined
    readonly rawBody?: BodyInit | null | undefined
  }
): HttpClientRequest.HttpClientRequest => {
  let req = HttpClientRequest.make(method)(resolveRequestUrl(url))
  for (const [k, v] of Object.entries(headers)) {
    req = HttpClientRequest.setHeader(req, k, v)
  }
  if (opts.jsonBody !== undefined) {
    req = HttpClientRequest.bodyText(req, JSON.stringify(opts.jsonBody), "application/json")
  } else if (opts.textBody !== undefined) {
    const contentType = headers["content-type"] ?? headers["Content-Type"] ?? "text/plain"
    req = HttpClientRequest.bodyText(req, opts.textBody, contentType)
  } else if (opts.rawBody !== undefined && opts.rawBody !== null) {
    if (typeof opts.rawBody === "string") {
      const contentType = headers["content-type"] ?? headers["Content-Type"] ?? "text/plain"
      req = HttpClientRequest.bodyText(req, opts.rawBody, contentType)
    } else if (opts.rawBody instanceof URLSearchParams) {
      req = HttpClientRequest.bodyText(
        req,
        opts.rawBody.toString(),
        "application/x-www-form-urlencoded"
      )
    } else if (opts.rawBody instanceof Uint8Array) {
      req = HttpClientRequest.bodyUint8Array(req, opts.rawBody)
    } else if (opts.rawBody instanceof ArrayBuffer) {
      req = HttpClientRequest.bodyUint8Array(req, new Uint8Array(opts.rawBody))
    } else if (typeof FormData !== "undefined" && opts.rawBody instanceof FormData) {
      req = HttpClientRequest.bodyFormData(req, opts.rawBody)
    }
  }
  return req
}

const makeApiHttpClient = (http: HttpClient.HttpClient): ApiHttpClientApi => {
  const executeCore = (
    opts: ApiHttpRequestOptions
  ): Effect.Effect<{ readonly status: number; readonly headers: Headers; readonly text: string }, HttpApiError> => {
    const method: ApiHttpMethod = opts.method ?? "GET"
    const headers = opts.headers ?? {}
    const req = buildHttpRequest(method, opts.url, headers, opts)

    const initOverrides: RequestInit = {}
    if (opts.credentials !== undefined) initOverrides.credentials = opts.credentials
    if (opts.cache !== undefined) initOverrides.cache = opts.cache

    const singleAttempt = Effect.gen(function*() {
      const res = yield* http.execute(req).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(FetchHttpClient.RequestInit, initOverrides),
        Effect.mapError(
          (err) =>
            new HttpApiError({
              method,
              url: opts.url,
              status: null,
              message: err.message || String(err)
            })
        )
      )
      const text = yield* res.text.pipe(
        Effect.mapError(
          (err) =>
            new HttpApiError({
              method,
              url: opts.url,
              status: res.status,
              message: err.message || String(err)
            })
        )
      )
      const webHeaders = new Headers()
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === "string") webHeaders.set(k, v)
      }
      return { status: res.status, headers: webHeaders, text }
    })

    const withTimeout =
      opts.timeoutMs !== undefined && opts.timeoutMs > 0
        ? singleAttempt.pipe(
            Effect.timeoutOption(Duration.millis(opts.timeoutMs)),
            Effect.flatMap((opt) =>
              Option.isSome(opt)
                ? Effect.succeed(opt.value)
                : Effect.fail(
                    new HttpApiError({
                      method,
                      url: opts.url,
                      status: null,
                      message: `HTTP ${method} ${opts.url} timed out after ${opts.timeoutMs}ms`
                    })
                  )
            )
          )
        : singleAttempt

    const retries = Math.max(0, opts.retries ?? 0)
    if (retries === 0) return withTimeout

    const baseDelayMs = Math.max(10, opts.retryBaseDelayMs ?? 150)
    return withTimeout.pipe(
      Effect.flatMap((res) =>
        isTransientStatus(res.status)
          ? Effect.fail(
              new HttpApiError({
                method,
                url: opts.url,
                status: res.status,
                body: res.text,
                message: `Transient HTTP ${res.status} for ${method} ${opts.url}`
              })
            )
          : Effect.succeed(res)
      ),
      Effect.retry({
        times: retries,
        schedule: Schedule.exponential(Duration.millis(baseDelayMs)),
        while: (err) => isTransientStatus(err.status)
      })
    )
  }

  const request: ApiHttpClientApi["request"] = (opts) =>
    Effect.map(executeCore(opts), ({ status, headers, text }) => ({
      status,
      ok: status >= 200 && status < 300,
      headers,
      text,
      json: <T = unknown>(): T | null => {
        if (text.trim().length === 0) return null
        const decoded = decodeHttpJsonUnknownOption(text)
        return Option.isSome(decoded) ? (decoded.value as T) : null
      }
    }))

  const requestJson: ApiHttpClientApi["requestJson"] = (opts, schema) =>
    Effect.gen(function*() {
      const res = yield* request(opts)
      if (!res.ok) {
        return yield* Effect.fail(
          new HttpApiError({
            method: opts.method ?? "GET",
            url: opts.url,
            status: res.status,
            body: res.text,
            message: `HTTP ${res.status} for ${opts.method ?? "GET"} ${opts.url}`
          })
        )
      }
      const parsed = res.json<unknown>()
      return yield* Schema.decodeUnknownEffect(schema)(parsed).pipe(
        Effect.mapError(
          (err) =>
            new HttpApiError({
              method: opts.method ?? "GET",
              url: opts.url,
              status: res.status,
              body: res.text,
              message: `Schema decode failed for ${opts.url}: ${String(err)}`
            })
        )
      )
    })

  const fetchCompat: ApiHttpClientApi["fetchCompat"] = (url, init) => {
    const method = ((init?.method ?? "GET").toUpperCase() as ApiHttpMethod)
    const headers = normalizeHeadersInput(init?.headers)
    return Effect.map(
      executeCore({
        method,
        url,
        headers,
        rawBody: init?.body,
        credentials: init?.credentials,
        cache: init?.cache,
        timeoutMs: init?.timeoutMs,
        retries: init?.retries
      }),
      ({ status, headers: resHeaders, text }) =>
        new Response(status === 204 || status === 304 ? null : text, {
          status,
          headers: resHeaders
        })
    )
  }

  return { request, requestJson, fetchCompat }
}

export const ApiHttpClientLayer: Layer.Layer<ApiHttpClient, never, HttpClient.HttpClient> =
  Layer.effect(
    ApiHttpClient,
    Effect.map(HttpClient.HttpClient, makeApiHttpClient)
  )

export const ApiHttpClientFetchLayer: Layer.Layer<ApiHttpClient> = ApiHttpClientLayer.pipe(
  Layer.provide(FetchHttpClient.layer)
)

export interface TestHttpResponseInit {
  readonly status?: number | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: string | Record<string, unknown> | ReadonlyArray<unknown> | null | undefined
}

export type TestHttpHandler = (req: {
  readonly method: string
  readonly url: URL
  readonly headers: Readonly<Record<string, string>>
  readonly bodyText: string | null
}) => Promise<TestHttpResponseInit> | TestHttpResponseInit

/**
 * Deterministic in-memory `HttpClient` test layer (`HttpClient.make`) — zero
 * `globalThis.fetch` monkey-patching (#14522).
 */
export const makeTestApiHttpClientLayer = (
  handler: TestHttpHandler
): Layer.Layer<ApiHttpClient> => {
  const testHttpClient = HttpClient.make((request, url) =>
    Effect.tryPromise({
      try: async () => {
        const bodyText =
          request.body._tag === "Uint8Array"
            ? new TextDecoder().decode(request.body.body)
            : null
        const headerRecord: Record<string, string> = {}
        for (const [k, v] of Object.entries(request.headers)) {
          if (typeof v === "string") headerRecord[k] = v
        }
        const out = await handler({
          method: request.method,
          url,
          headers: headerRecord,
          bodyText
        })
        const status = out.status ?? 200
        const resHeaders: Record<string, string> = { ...(out.headers ?? {}) }
        let rawBody: string | null = null
        if (typeof out.body === "string") {
          rawBody = out.body
        } else if (out.body !== undefined && out.body !== null) {
          rawBody = JSON.stringify(out.body)
          if (!resHeaders["content-type"] && !resHeaders["Content-Type"]) {
            resHeaders["content-type"] = "application/json"
          }
        }
        const webRes = new Response(status === 204 || status === 304 ? null : rawBody, {
          status,
          headers: resHeaders
        })
        return HttpClientResponse.fromWeb(request, webRes)
      },
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause })
        })
    })
  )

  return ApiHttpClientLayer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, testHttpClient))
  )
}

export interface ApiHttpBoundary {
  readonly fetch: (
    url: string,
    init?: RequestInit & { readonly timeoutMs?: number | undefined; readonly retries?: number | undefined }
  ) => Promise<Response>
  readonly request: (opts: ApiHttpRequestOptions) => Promise<ApiHttpResponse>
  readonly dispose: () => Promise<void>
}

export const createApiHttpBoundary = (
  layer: Layer.Layer<ApiHttpClient> = ApiHttpClientFetchLayer
): ApiHttpBoundary => {
  const rt = ManagedRuntime.make(layer)
  return {
    fetch: (url, init) =>
      rt.runPromise(
        Effect.flatMap(ApiHttpClient, (client) => client.fetchCompat(url, init))
      ),
    request: (opts) =>
      rt.runPromise(
        Effect.flatMap(ApiHttpClient, (client) => client.request(opts))
      ),
    dispose: () => rt.dispose()
  }
}

export const defaultApiHttpBoundary: ApiHttpBoundary = createApiHttpBoundary()
