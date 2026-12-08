// Firm reason: 6 (Effect v4 HttpClient boundary for @openagentsinc/gamebuilder web API calls #14522).
import { Context, Duration, Effect, Layer, ManagedRuntime, Option, Schema } from "effect"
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

export interface GameBuilderHttpClientApi {
  readonly fetchCompat: (
    url: string,
    init?: RequestInit & { readonly timeoutMs?: number | undefined }
  ) => Effect.Effect<Response, GameBuilderHttpError>
}

export class GameBuilderHttpClient extends Context.Service<
  GameBuilderHttpClient,
  GameBuilderHttpClientApi
>()("@openagentsinc/gamebuilder/GameBuilderHttpClient") {}

const resolveUrl = (rawUrl: string): string => {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl
  const origin =
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : "http://localhost"
  return rawUrl.startsWith("/") ? `${origin}${rawUrl}` : `${origin}/${rawUrl}`
}

const makeGameBuilderHttpClient = (http: HttpClient.HttpClient): GameBuilderHttpClientApi => ({
  fetchCompat: (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase()
    let req = HttpClientRequest.make(
      method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
    )(resolveUrl(url))
    if (init?.headers) {
      const entries =
        init.headers instanceof Headers
          ? [...init.headers.entries()]
          : Array.isArray(init.headers)
            ? init.headers
            : Object.entries(init.headers)
      for (const [k, v] of entries) {
        if (typeof v === "string") req = HttpClientRequest.setHeader(req, k, v)
      }
    }
    if (typeof init?.body === "string") {
      req = HttpClientRequest.bodyText(req, init.body, "application/json")
    }
    const exec = Effect.gen(function*() {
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
      const text = yield* res.text.pipe(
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
      return new Response(res.status === 204 || res.status === 304 ? null : text, {
        status: res.status,
        headers
      })
    })

    if (init?.timeoutMs && init.timeoutMs > 0) {
      return exec.pipe(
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
    }
    return exec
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
    readonly bodyText: string | null
  }) => { readonly status?: number | undefined; readonly body?: unknown }
): Layer.Layer<GameBuilderHttpClient> => {
  const client = HttpClient.make((request, url) =>
    Effect.try({
      try: () => {
        const bodyText =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : null
        const out = handler({ method: request.method, url, bodyText })
        const status = out.status ?? 200
        const rawBody =
          out.body === undefined || out.body === null
            ? null
            : typeof out.body === "string"
              ? out.body
              : JSON.stringify(out.body)
        return HttpClientResponse.fromWeb(
          request,
          new Response(rawBody, {
            status,
            headers: { "content-type": "application/json" }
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
    init?: RequestInit & { readonly timeoutMs?: number | undefined }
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
