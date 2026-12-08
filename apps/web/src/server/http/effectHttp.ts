/**
 * Shared server-side Effect v4 HttpClient boundary helpers (#14582).
 *
 * Replaces raw `fetch()` calls across `apps/web/src/server/**` with Effect
 * `HttpClient` (`FetchHttpClient.layer`), typed `Effect.timeoutOption` timeouts,
 * `Schema.fromJsonString` decoding, and a single `ManagedRuntime` for Promise
 * boundaries (`serverFetchCompat`).
 */
import { Data, Duration, Effect, ManagedRuntime, Option, Schema, Stream } from "effect"
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse
} from "effect/http"

export class ServerHttpError extends Data.TaggedError("ServerHttpError")<{
  readonly method: string
  readonly url: string
  readonly message: string
  readonly cause?: unknown
}> {}

export interface ServerHttpRequestOptions {
  readonly method?: string | undefined
  readonly headers?: HeadersInit | undefined
  readonly body?: BodyInit | Uint8Array | null | undefined
  readonly redirect?: RequestRedirect | undefined
  readonly credentials?: RequestCredentials | undefined
  readonly cache?: RequestCache | undefined
  readonly timeoutMs?: number | undefined
}

const ConvexBlobUploadResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    storageId: Schema.optional(Schema.String)
  })
)

const normalizeHeaders = (headers?: HeadersInit | undefined): Record<string, string> => {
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

const buildRequest = (
  url: string,
  opts?: ServerHttpRequestOptions
): { readonly method: string; readonly req: HttpClientRequest.HttpClientRequest } => {
  const method = (opts?.method ?? "GET").toUpperCase()
  const headers = normalizeHeaders(opts?.headers)
  let req = HttpClientRequest.make(
    method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
  )(url)
  for (const [k, v] of Object.entries(headers)) {
    req = HttpClientRequest.setHeader(req, k, v)
  }
  const contentType = headers["content-type"] ?? headers["Content-Type"]
  const body = opts?.body
  if (body !== undefined && body !== null) {
    if (typeof body === "string") {
      req = HttpClientRequest.setBody(
        req,
        HttpBody.raw(body, { contentType: contentType ?? "text/plain" })
      )
    } else if (body instanceof URLSearchParams) {
      req = HttpClientRequest.setBody(
        req,
        HttpBody.raw(body.toString(), {
          contentType: contentType ?? "application/x-www-form-urlencoded"
        })
      )
    } else if (body instanceof Uint8Array) {
      req = HttpClientRequest.bodyUint8Array(
        req,
        body,
        contentType ?? "application/octet-stream"
      )
    } else if (body instanceof ArrayBuffer) {
      req = HttpClientRequest.bodyUint8Array(
        req,
        new Uint8Array(body),
        contentType ?? "application/octet-stream"
      )
    } else if (ArrayBuffer.isView(body)) {
      req = HttpClientRequest.bodyUint8Array(
        req,
        new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
        contentType ?? "application/octet-stream"
      )
    } else if (typeof FormData !== "undefined" && body instanceof FormData) {
      req = HttpClientRequest.bodyFormData(req, body)
    } else {
      req = HttpClientRequest.bodyText(req, String(body), contentType ?? "text/plain")
    }
  }
  return { method, req }
}

const toWebHeaders = (raw: Readonly<Record<string, string | undefined>>): Headers => {
  const headers = new Headers()
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") headers.set(k, v)
  }
  return headers
}

const withTimeout = <A>(
  method: string,
  url: string,
  timeoutMs: number | undefined,
  eff: Effect.Effect<A, ServerHttpError>
): Effect.Effect<A, ServerHttpError> => {
  if (timeoutMs === undefined || timeoutMs <= 0) return eff
  return eff.pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.flatMap((opt) =>
      Option.isSome(opt)
        ? Effect.succeed(opt.value)
        : Effect.fail(
            new ServerHttpError({
              method,
              url,
              message: `HTTP ${method} ${url} timed out after ${timeoutMs}ms`
            })
          )
    )
  )
}

const executeRaw = (
  url: string,
  opts?: ServerHttpRequestOptions
): Effect.Effect<HttpClientResponse.HttpClientResponse, ServerHttpError, HttpClient.HttpClient> => {
  const { method, req } = buildRequest(url, opts)
  const initOverrides: RequestInit = {}
  if (opts?.redirect !== undefined) initOverrides.redirect = opts.redirect
  if (opts?.credentials !== undefined) initOverrides.credentials = opts.credentials
  if (opts?.cache !== undefined) initOverrides.cache = opts.cache

  return Effect.flatMap(HttpClient.HttpClient, (http) =>
    http.execute(req).pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(FetchHttpClient.RequestInit, initOverrides),
      Effect.mapError(
        (cause) =>
          new ServerHttpError({
            method,
            url,
            message: cause instanceof Error ? cause.message : String(cause),
            cause
          })
      )
    )
  )
}

export const effectFetchText = (
  url: string,
  opts?: ServerHttpRequestOptions
): Effect.Effect<
  {
    readonly status: number
    readonly ok: boolean
    readonly headers: Headers
    readonly text: string
  },
  ServerHttpError
> => {
  const method = (opts?.method ?? "GET").toUpperCase()
  return withTimeout(
    method,
    url,
    opts?.timeoutMs,
    Effect.gen(function*() {
      const res = yield* executeRaw(url, opts)
      const text = yield* res.text.pipe(
        Effect.mapError(
          (cause) =>
            new ServerHttpError({
              method,
              url,
              message: cause instanceof Error ? cause.message : String(cause),
              cause
            })
        )
      )
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers: toWebHeaders(res.headers),
        text
      }
    }).pipe(Effect.provide(FetchHttpClient.layer))
  )
}

export const effectFetchBytes = (
  url: string,
  opts?: ServerHttpRequestOptions
): Effect.Effect<
  {
    readonly status: number
    readonly ok: boolean
    readonly headers: Headers
    readonly bytes: Uint8Array
  },
  ServerHttpError
> => {
  const method = (opts?.method ?? "GET").toUpperCase()
  return withTimeout(
    method,
    url,
    opts?.timeoutMs,
    Effect.gen(function*() {
      const res = yield* executeRaw(url, opts)
      const buf = yield* res.arrayBuffer.pipe(
        Effect.mapError(
          (cause) =>
            new ServerHttpError({
              method,
              url,
              message: cause instanceof Error ? cause.message : String(cause),
              cause
            })
        )
      )
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers: toWebHeaders(res.headers),
        bytes: new Uint8Array(buf)
      }
    }).pipe(Effect.provide(FetchHttpClient.layer))
  )
}

export const effectUploadConvexBlob = (
  uploadUrl: string,
  body: Uint8Array | string,
  contentType: string
): Effect.Effect<
  {
    readonly status: number
    readonly ok: boolean
    readonly text: string
    readonly storageId: string | null
  },
  ServerHttpError
> =>
  Effect.gen(function*() {
    const res = yield* effectFetchText(uploadUrl, {
      method: "POST",
      headers: { "content-type": contentType || "application/octet-stream" },
      body
    })
    if (!res.ok) {
      return { status: res.status, ok: false, text: res.text, storageId: null }
    }
    const decoded = yield* Schema.decodeUnknownEffect(ConvexBlobUploadResponseSchema)(res.text).pipe(
      Effect.orElseSucceed(() => ({ storageId: undefined }))
    )
    const storageId =
      typeof decoded.storageId === "string" && decoded.storageId.trim().length > 0
        ? decoded.storageId.trim()
        : null
    return { status: res.status, ok: true, text: res.text, storageId }
  })

export const effectFetchWebResponse = (
  url: string,
  opts?: ServerHttpRequestOptions
): Effect.Effect<Response, ServerHttpError> => {
  const method = (opts?.method ?? "GET").toUpperCase()
  return withTimeout(
    method,
    url,
    opts?.timeoutMs,
    Effect.gen(function*() {
      const res = yield* executeRaw(url, opts)
      const webOpt = HttpClientResponse.toWeb(res)
      if (Option.isSome(webOpt)) {
        return webOpt.value
      }
      const readable = Stream.toReadableStream(res.stream)
      return new Response(res.status === 204 || res.status === 304 ? null : readable, {
        status: res.status,
        headers: toWebHeaders(res.headers)
      })
    }).pipe(Effect.provide(FetchHttpClient.layer))
  )
}

export const serverHttpRuntime = ManagedRuntime.make(FetchHttpClient.layer)

export const serverFetchCompat = (
  input: string | URL,
  init?: RequestInit & { readonly timeoutMs?: number | undefined }
): Promise<Response> => {
  const url = typeof input === "string" ? input : input.toString()
  return serverHttpRuntime.runPromise(
    effectFetchWebResponse(url, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
      redirect: init?.redirect,
      credentials: init?.credentials,
      cache: init?.cache,
      timeoutMs: init?.timeoutMs
    }),
    init?.signal ? { signal: init.signal } : undefined
  )
}

export const logServerInfoSync = (message: string): void => {
  serverHttpRuntime.runSync(Effect.logInfo(message))
}

export const logServerWarningSync = (message: string): void => {
  serverHttpRuntime.runSync(Effect.logWarning(message))
}
