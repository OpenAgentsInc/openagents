// Firm reason: 6 (Effect v4 HttpClient boundary for @openagentsinc/gamebuilder web API calls #14522, #14543).
import { Context, Duration, Effect, Layer, ManagedRuntime, Option, Schedule, Schema } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse
} from "effect/http"

export class GameBuilderHttpError extends Schema.TaggedError<GameBuilderHttpError>()(
  "GameBuilderHttpError",
  {
    method: Schema.String,
    url: Schema.String,
    status: Schema.NullOr(Schema.Number),
    message: Schema.String
  }
) {}

export interface GameBuilderFetchInit extends RequestInit {
  readonly timeoutMs?: number | undefined
  readonly retries?: number | undefined
  readonly retryBaseDelayMs?: number | undefined
}

export interface GameBuilderHttpClientApi {
  readonly fetchCompat: (
    url: string,
    init?: GameBuilderFetchInit
  ) => Effect.Effect<Response, GameBuilderHttpError>
}

export class GameBuilderHttpClient extends Context.Service<
  GameBuilderHttpClient,
  GameBuilderHttpClientApi
>()("@openagentsinc/gamebuilder/GameBuilderHttpClient") {}

const resolveUrl = (rawUrl: string): string => {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl
  const loc = (globalThis as { readonly location?: { readonly origin?: string } }).location
  const origin =
    loc?.origin && loc.origin !== "null" ? loc.origin : "http://localhost"
  return rawUrl.startsWith("/") ? `${origin}${rawUrl}` : `${origin}/${rawUrl}`
}

const isTransientStatus = (status: number | null): boolean =>
  status === null || status === 429 || status === 502 || status === 503 || status === 504

const makeGameBuilderHttpClient = (http: HttpClient.HttpClient): GameBuilderHttpClientApi => ({
  fetchCompat: (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase()
    let req = HttpClientRequest.make(
      method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
    )(resolveUrl(url))
    let explicitContentType: string | undefined
    if (init?.headers) {
      const entries =
        init.headers instanceof Headers
          ? [...init.headers.entries()]
          : Array.isArray(init.headers)
            ? init.headers
            : Object.entries(init.headers)
      for (const [k, v] of entries) {
        if (typeof v === "string") {
          req = HttpClientRequest.setHeader(req, k, v)
          if (k.toLowerCase() === "content-type") explicitContentType = v
        }
      }
    }
    if (typeof init?.body === "string") {
      req = HttpClientRequest.bodyText(req, init.body, explicitContentType ?? "application/json")
    } else if (init?.body instanceof Uint8Array) {
      req = HttpClientRequest.bodyUint8Array(
        req,
        init.body,
        explicitContentType ?? "application/octet-stream"
      )
    } else if (init?.body instanceof ArrayBuffer) {
      req = HttpClientRequest.bodyUint8Array(
        req,
        new Uint8Array(init.body),
        explicitContentType ?? "application/octet-stream"
      )
    } else if (init?.body instanceof URLSearchParams) {
      req = HttpClientRequest.bodyText(
        req,
        init.body.toString(),
        explicitContentType ?? "application/x-www-form-urlencoded"
      )
    } else if (typeof FormData !== "undefined" && init?.body instanceof FormData) {
      req = HttpClientRequest.bodyFormData(req, init.body)
    }

    const singleAttempt = Effect.gen(function*() {
      const res = yield* http.execute(req).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(
          (err) =>
            new GameBuilderHttpError({
              method,
              url,
              status: null,
              message: err.message || String(err)
            })
        )
      )
      const buf = yield* res.arrayBuffer.pipe(
        Effect.mapError(
          (err) =>
            new GameBuilderHttpError({
              method,
              url,
              status: res.status,
              message: err.message || String(err)
            })
        )
      )
      const headers = new Headers()
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === "string") headers.set(k, v)
      }
      return new Response(
        res.status === 204 || res.status === 304 ? null : buf,
        {
          status: res.status,
          headers
        }
      )
    })

    const withTimeout =
      init?.timeoutMs && init.timeoutMs > 0
        ? singleAttempt.pipe(
            Effect.timeoutOption(Duration.millis(init.timeoutMs)),
            Effect.flatMap((opt) =>
              Option.isSome(opt)
                ? Effect.succeed(opt.value)
                : Effect.fail(
                    new GameBuilderHttpError({
                      method,
                      url,
                      status: null,
                      message: `HTTP ${method} ${url} timed out after ${init.timeoutMs}ms`
                    })
                  )
            )
          )
        : singleAttempt

    const retries = Math.max(0, init?.retries ?? 0)
    if (retries === 0) return withTimeout

    const baseDelayMs = Math.max(10, init?.retryBaseDelayMs ?? 100)
    return withTimeout.pipe(
      Effect.flatMap((res) =>
        isTransientStatus(res.status)
          ? Effect.fail(
              new GameBuilderHttpError({
                method,
                url,
                status: res.status,
                message: `Transient HTTP ${res.status} for ${method} ${url}`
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
})

export const GameBuilderHttpClientFetchLayer: Layer.Layer<GameBuilderHttpClient> = Layer.effect(
  GameBuilderHttpClient,
  Effect.map(HttpClient.HttpClient, makeGameBuilderHttpClient)
).pipe(Layer.provide(FetchHttpClient.layer))

export const makeTestGameBuilderHttpClientLayer = (
  handler: (req: {
    readonly method: string
    readonly url: URL
    readonly headers: Readonly<Record<string, string>>
    readonly bodyText: string | null
    readonly bodyBytes: Uint8Array | null
  }) => {
    readonly status?: number | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly body?: unknown
  }
): Layer.Layer<GameBuilderHttpClient> => {
  const client = HttpClient.make((request, url) =>
    Effect.try({
      try: () => {
        const bodyBytes = request.body._tag === "Uint8Array" ? request.body.body : null
        const bodyText = bodyBytes ? new TextDecoder().decode(bodyBytes) : null
        const headers: Record<string, string> = {}
        for (const [k, v] of Object.entries(request.headers)) {
          if (typeof v === "string") headers[k] = v
        }
        const out = handler({ method: request.method, url, headers, bodyText, bodyBytes })
        const status = out.status ?? 200
        const resHeaders: Record<string, string> = { ...(out.headers ?? {}) }
        let rawBody: BodyInit | null = null
        if (out.body instanceof Uint8Array) {
          rawBody = new Uint8Array(out.body)
          if (!resHeaders["content-type"] && !resHeaders["Content-Type"]) {
            resHeaders["content-type"] = "application/octet-stream"
          }
        } else if (typeof out.body === "string") {
          rawBody = out.body
          if (!resHeaders["content-type"] && !resHeaders["Content-Type"]) {
            resHeaders["content-type"] = "text/plain"
          }
        } else if (out.body !== undefined && out.body !== null) {
          rawBody = JSON.stringify(out.body)
          if (!resHeaders["content-type"] && !resHeaders["Content-Type"]) {
            resHeaders["content-type"] = "application/json"
          }
        }
        return HttpClientResponse.fromWeb(
          request,
          new Response(status === 204 || status === 304 ? null : rawBody, {
            status,
            headers: resHeaders
          })
        )
      },
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause })
        })
    })
  )
  return Layer.effect(
    GameBuilderHttpClient,
    Effect.map(HttpClient.HttpClient, makeGameBuilderHttpClient)
  ).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)))
}

export interface GameBuilderHttpBoundary {
  readonly fetch: (
    url: string,
    init?: GameBuilderFetchInit
  ) => Promise<Response>
  readonly dispose: () => Promise<void>
}

export const createGameBuilderHttpBoundary = (
  layer: Layer.Layer<GameBuilderHttpClient> = GameBuilderHttpClientFetchLayer
): GameBuilderHttpBoundary => {
  const rt = ManagedRuntime.make(layer)
  return {
    fetch: (url, init) =>
      rt.runPromise(Effect.flatMap(GameBuilderHttpClient, (c) => c.fetchCompat(url, init))),
    dispose: () => rt.dispose()
  }
}

export const defaultGameBuilderHttpBoundary: GameBuilderHttpBoundary =
  createGameBuilderHttpBoundary()
