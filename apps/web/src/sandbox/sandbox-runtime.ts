/**
 * Shared Effect v4 ManagedRuntime and Effect-native HTTP/FS helpers for
 * `apps/web/src/sandbox/**`.
 *
 * Erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { Data, Duration, Effect, Layer, ManagedRuntime, Option } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"

export const SandboxPersistenceLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer
)

export const SandboxRuntimeLayer = Layer.mergeAll(
  SandboxPersistenceLayer,
  FetchHttpClient.layer
)

export const sandboxRuntime = ManagedRuntime.make(SandboxRuntimeLayer)

export class SandboxHttpError extends Data.TaggedError("SandboxHttpError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"

const normalizeHeaders = (
  headers?: HeadersInit | undefined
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

const toHttpMethod = (raw?: string | undefined): HttpMethod => {
  const upper = (raw ?? "GET").toUpperCase()
  if (
    upper === "GET" ||
    upper === "POST" ||
    upper === "PUT" ||
    upper === "PATCH" ||
    upper === "DELETE" ||
    upper === "HEAD"
  ) {
    return upper
  }
  return "GET"
}

/**
 * Executes an HTTP request via Effect `HttpClient` (`FetchHttpClient.layer`)
 * and materializes a standard Web `Response` with optional hard timeout.
 */
export const executeSandboxHttpRequestEffect = (
  url: string,
  init: Omit<RequestInit, "signal"> = {},
  timeoutMs?: number | undefined
): Effect.Effect<Response, SandboxHttpError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const method = toHttpMethod(init.method)
    const headers = normalizeHeaders(init.headers)
    let req = HttpClientRequest.make(method)(url)
    for (const [k, v] of Object.entries(headers)) {
      req = HttpClientRequest.setHeader(req, k, v)
    }
    if (init.body !== undefined && init.body !== null) {
      const ct = headers["content-type"] ?? headers["Content-Type"] ?? "application/octet-stream"
      if (typeof init.body === "string") {
        req = HttpClientRequest.bodyText(req, init.body, ct)
      } else if (init.body instanceof URLSearchParams) {
        req = HttpClientRequest.bodyText(
          req,
          init.body.toString(),
          "application/x-www-form-urlencoded"
        )
      } else if (init.body instanceof Uint8Array) {
        req = HttpClientRequest.bodyUint8Array(req, init.body, ct)
      } else if (init.body instanceof ArrayBuffer) {
        req = HttpClientRequest.bodyUint8Array(req, new Uint8Array(init.body), ct)
      } else if (typeof FormData !== "undefined" && init.body instanceof FormData) {
        req = HttpClientRequest.bodyFormData(req, init.body)
      }
    }

    const initOverrides: RequestInit = {}
    if (init.redirect !== undefined) initOverrides.redirect = init.redirect
    if (init.credentials !== undefined) initOverrides.credentials = init.credentials
    if (init.cache !== undefined) initOverrides.cache = init.cache

    const execute = Effect.gen(function* () {
      const res = yield* http.execute(req).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(FetchHttpClient.RequestInit, initOverrides),
        Effect.mapError(
          (err) =>
            new SandboxHttpError({
              message: err.message || String(err),
              cause: err
            })
        )
      )
      const buf = yield* res.arrayBuffer.pipe(
        Effect.mapError(
          (err) =>
            new SandboxHttpError({
              message: err.message || String(err),
              cause: err
            })
        )
      )
      const resHeaders = new Headers()
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === "string") resHeaders.set(k, v)
      }
      const noBody = res.status === 204 || res.status === 205 || res.status === 304 || method === "HEAD"
      return new Response(noBody ? null : buf, {
        status: res.status,
        headers: resHeaders
      })
    })

    if (timeoutMs !== undefined) {
      const timed = yield* execute.pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs)))
      )
      if (Option.isNone(timed)) {
        return yield* Effect.fail(
          new SandboxHttpError({
            message: `HTTP request timed out after ${timeoutMs}ms`
          })
        )
      }
      return timed.value
    }
    return yield* execute
  })
