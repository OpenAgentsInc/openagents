/**
 * Client-Safe Schema-Validated HTTP RPC + Realtime `watchQuery` Client (`@openagentsinc/server-core`, `#15129`).
 *
 * Strictly zero `node:*` imports and zero server module imports (`effusePurity.test.ts`).
 * Shared across Browser, Sandbox, Desktop, and CLI runtimes.
 */
import { Effect, Result, Schema } from "effect"
import type {
  EffuseLiveClient,
  EffuseLiveQueryErrorFrame,
  EffuseLiveQuerySnapshotFrame,
  EffuseLiveQueryUnchangedFrame
} from "./liveClient.js"

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key" as const
export const DEFAULT_RPC_RETRYABLE_STATUSES = [502, 503, 504] as const

export const EffuseRpcClientErrorCode = Schema.Literals([
  "network_error",
  "http_error",
  "invalid_json",
  "validation_error",
  "live_client_unavailable"
])
export type EffuseRpcClientErrorCode = typeof EffuseRpcClientErrorCode.Type

export class EffuseRpcClientError extends Schema.TaggedError<EffuseRpcClientError>()(
  "EffuseRpcClientError",
  {
    code: EffuseRpcClientErrorCode,
    path: Schema.String,
    status: Schema.optional(Schema.Number),
    message: Schema.String,
    body: Schema.optional(Schema.Unknown),
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface EffuseRpcRetryOptions {
  readonly maxRetries?: number | undefined
  readonly initialDelayMs?: number | undefined
  readonly maxDelayMs?: number | undefined
  readonly retryableStatuses?: ReadonlyArray<number> | undefined
  readonly random?: (() => number) | undefined
}

export interface EffuseRpcClientOptions {
  readonly baseUrl: string
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly getHeaders?:
    | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>)
    | undefined
  readonly liveClient?: EffuseLiveClient | undefined
  readonly retry?: EffuseRpcRetryOptions | undefined
}

export interface EffuseRpcQueryOptions<ResultSchema extends Schema.Top> {
  readonly method?: "GET" | "POST" | undefined
  readonly params?: Readonly<Record<string, unknown>> | undefined
  readonly body?: unknown
  readonly responseSchema: ResultSchema
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly signal?: AbortSignal | undefined
  readonly retry?: EffuseRpcRetryOptions | undefined
}

export interface EffuseRpcMutateOptions<ResultSchema extends Schema.Top> {
  readonly method?: "POST" | "PUT" | "PATCH" | "DELETE" | undefined
  readonly body?: unknown
  readonly responseSchema: ResultSchema
  readonly idempotencyKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly signal?: AbortSignal | undefined
  readonly retry?: EffuseRpcRetryOptions | undefined
}

export interface EffuseRpcWatchQueryOptions<ResultSchema extends Schema.Top = Schema.Top> {
  readonly resultSchema?: ResultSchema | undefined
  readonly onSnapshot: (
    snapshot: EffuseLiveQuerySnapshotFrame<ResultSchema["Type"]>
  ) => void
  readonly onUnchanged?: ((frame: EffuseLiveQueryUnchangedFrame) => void) | undefined
  readonly onError?: ((err: EffuseLiveQueryErrorFrame) => void) | undefined
}

export interface EffuseRpcClient {
  readonly query: <ResultSchema extends Schema.Top>(
    path: string,
    options: EffuseRpcQueryOptions<ResultSchema>
  ) => Promise<ResultSchema["Type"]>
  readonly queryEffect: <ResultSchema extends Schema.Top>(
    path: string,
    options: EffuseRpcQueryOptions<ResultSchema>
  ) => Effect.Effect<ResultSchema["Type"], EffuseRpcClientError>
  readonly mutate: <ResultSchema extends Schema.Top>(
    path: string,
    options: EffuseRpcMutateOptions<ResultSchema>
  ) => Promise<ResultSchema["Type"]>
  readonly mutateEffect: <ResultSchema extends Schema.Top>(
    path: string,
    options: EffuseRpcMutateOptions<ResultSchema>
  ) => Effect.Effect<ResultSchema["Type"], EffuseRpcClientError>
  readonly watchQuery: <ResultSchema extends Schema.Top = Schema.Top>(
    query: string,
    args: Readonly<Record<string, unknown>>,
    options: EffuseRpcWatchQueryOptions<ResultSchema>
  ) => () => void
}

function generateIdempotencyKey(): string {
  const g = globalThis.crypto as { readonly randomUUID?: () => string } | undefined
  if (g && typeof g.randomUUID === "function") {
    return g.randomUUID()
  }
  const randHex = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0")
  return `idem_${Date.now().toString(36)}_${randHex()}${randHex()}`
}

function resolveEndpointUrl(
  baseUrl: string,
  path: string,
  queryParams?: Readonly<Record<string, unknown>> | undefined
): string {
  const cleanBase = baseUrl.replace(/\/+$/, "")
  const cleanPath = path.startsWith("/") ? path : `/${path}`
  const target =
    path.startsWith("http://") || path.startsWith("https://")
      ? new URL(path)
      : new URL(`${cleanBase}${cleanPath}`)

  if (queryParams) {
    for (const [key, val] of Object.entries(queryParams)) {
      if (val === undefined) continue
      if (val === null) {
        target.searchParams.set(key, "null")
      } else if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        target.searchParams.set(key, String(val))
      } else {
        target.searchParams.set(key, JSON.stringify(val))
      }
    }
  }
  return target.toString()
}

function sleepJitterMs(
  attemptIdx: number,
  retryOpts: EffuseRpcRetryOptions | undefined,
  fallbackOpts: EffuseRpcRetryOptions | undefined
): Promise<void> {
  const baseMs = Math.max(
    0,
    Math.trunc(retryOpts?.initialDelayMs ?? fallbackOpts?.initialDelayMs ?? 40)
  )
  const maxMs = Math.max(
    baseMs,
    Math.trunc(retryOpts?.maxDelayMs ?? fallbackOpts?.maxDelayMs ?? 1_000)
  )
  if (maxMs === 0 || baseMs === 0) {
    return Promise.resolve()
  }
  const rand = retryOpts?.random ?? fallbackOpts?.random ?? Math.random
  const cap = Math.min(maxMs, baseMs * Math.pow(2, attemptIdx))
  const delay = Math.floor(Math.max(0, Math.min(1, rand())) * (cap + 1))
  if (delay <= 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    setTimeout(resolve, delay)
  })
}

export function createEffuseRpcClient(clientOptions: EffuseRpcClientOptions): EffuseRpcClient {
  const fetchFn = clientOptions.fetchImpl ?? globalThis.fetch

  const executeHttpRpc = async <ResultSchema extends Schema.Top>(params: {
    readonly path: string
    readonly method: string
    readonly queryParams?: Readonly<Record<string, unknown>> | undefined
    readonly jsonBody?: unknown
    readonly hasJsonBody: boolean
    readonly responseSchema: ResultSchema
    readonly extraHeaders?: Readonly<Record<string, string>> | undefined
    readonly idempotencyKey?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly retry?: EffuseRpcRetryOptions | undefined
  }): Promise<ResultSchema["Type"]> => {
    const maxRetries = Math.max(
      0,
      Math.trunc(params.retry?.maxRetries ?? clientOptions.retry?.maxRetries ?? 2)
    )
    const retryableSet = new Set<number>(
      params.retry?.retryableStatuses ??
        clientOptions.retry?.retryableStatuses ??
        DEFAULT_RPC_RETRYABLE_STATUSES
    )
    const url = resolveEndpointUrl(clientOptions.baseUrl, params.path, params.queryParams)
    const encodedBody = params.hasJsonBody ? JSON.stringify(params.jsonBody ?? {}) : undefined

    let attempt = 0
    while (true) {
      if (params.signal?.aborted) {
        throw new EffuseRpcClientError({
          code: "network_error",
          path: params.path,
          message: "RPC request aborted by caller signal."
        })
      }

      const dynamicHeaders = clientOptions.getHeaders ? await clientOptions.getHeaders() : {}
      const headers: Record<string, string> = {
        Accept: "application/json",
        ...dynamicHeaders,
        ...(params.extraHeaders ?? {})
      }
      if (params.hasJsonBody && !("Content-Type" in headers) && !("content-type" in headers)) {
        headers["Content-Type"] = "application/json"
      }
      if (params.idempotencyKey !== undefined && params.idempotencyKey.length > 0) {
        headers[IDEMPOTENCY_KEY_HEADER] = params.idempotencyKey
      }

      let response: Response
      try {
        response = await fetchFn(url, {
          method: params.method,
          headers,
          ...(encodedBody !== undefined ? { body: encodedBody } : {}),
          ...(params.signal !== undefined ? { signal: params.signal } : {})
        })
      } catch (cause) {
        if (attempt < maxRetries && !params.signal?.aborted) {
          await sleepJitterMs(attempt, params.retry, clientOptions.retry)
          attempt += 1
          continue
        }
        throw new EffuseRpcClientError({
          code: "network_error",
          path: params.path,
          message: `RPC ${params.method} ${params.path} network failure: ${cause instanceof Error ? cause.message : String(cause)}`,
          cause
        })
      }

      if (!response.ok) {
        if (retryableSet.has(response.status) && attempt < maxRetries && !params.signal?.aborted) {
          await sleepJitterMs(attempt, params.retry, clientOptions.retry)
          attempt += 1
          continue
        }
        let errBody: unknown
        try {
          const rawText = await response.text()
          errBody = rawText.length > 0 ? JSON.parse(rawText) : undefined
        } catch {
          errBody = undefined
        }
        throw new EffuseRpcClientError({
          code: "http_error",
          path: params.path,
          status: response.status,
          message: `RPC ${params.method} ${params.path} failed with HTTP ${response.status}.`,
          ...(errBody !== undefined ? { body: errBody } : {})
        })
      }

      const rawText = await response.text()
      let parsedJson: unknown = null
      if (rawText.trim().length > 0) {
        try {
          parsedJson = JSON.parse(rawText)
        } catch (cause) {
          throw new EffuseRpcClientError({
            code: "invalid_json",
            path: params.path,
            status: response.status,
            message: `RPC ${params.method} ${params.path} returned invalid JSON.`,
            cause
          })
        }
      }

      const codec = params.responseSchema as unknown as Schema.Codec<
        ResultSchema["Type"],
        unknown,
        never,
        never
      >
      const decoded = Schema.decodeUnknownResult(codec)(parsedJson)
      if (Result.isFailure(decoded)) {
        throw new EffuseRpcClientError({
          code: "validation_error",
          path: params.path,
          status: response.status,
          message: `RPC ${params.method} ${params.path} response failed schema validation: ${String(decoded.failure)}`,
          body: parsedJson,
          cause: decoded.failure
        })
      }

      return decoded.success
    }
  }

  const queryEffect: EffuseRpcClient["queryEffect"] = (path, options) => {
    const method = options.method ?? (options.body !== undefined ? "POST" : "GET")
    const hasJsonBody = method === "POST"
    return Effect.tryPromise({
      try: () =>
        executeHttpRpc({
          path,
          method,
          ...(method === "GET" && options.params !== undefined
            ? { queryParams: options.params }
            : {}),
          ...(hasJsonBody ? { jsonBody: options.body ?? options.params ?? {} } : {}),
          hasJsonBody,
          responseSchema: options.responseSchema,
          ...(options.headers !== undefined ? { extraHeaders: options.headers } : {}),
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
          ...(options.retry !== undefined ? { retry: options.retry } : {})
        }),
      catch: (cause) =>
        cause instanceof EffuseRpcClientError
          ? cause
          : new EffuseRpcClientError({
              code: "network_error",
              path,
              message: String(cause),
              cause
            })
    })
  }

  const mutateEffect: EffuseRpcClient["mutateEffect"] = (path, options) => {
    const method = options.method ?? "POST"
    const idempotencyKey =
      options.idempotencyKey && options.idempotencyKey.trim().length > 0
        ? options.idempotencyKey.trim()
        : generateIdempotencyKey()
    return Effect.tryPromise({
      try: () =>
        executeHttpRpc({
          path,
          method,
          jsonBody: options.body ?? {},
          hasJsonBody: true,
          responseSchema: options.responseSchema,
          idempotencyKey,
          ...(options.headers !== undefined ? { extraHeaders: options.headers } : {}),
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
          ...(options.retry !== undefined ? { retry: options.retry } : {})
        }),
      catch: (cause) =>
        cause instanceof EffuseRpcClientError
          ? cause
          : new EffuseRpcClientError({
              code: "network_error",
              path,
              message: String(cause),
              cause
            })
    })
  }

  return {
    query: (path, options) => Effect.runPromise(queryEffect(path, options)),
    queryEffect,
    mutate: (path, options) => Effect.runPromise(mutateEffect(path, options)),
    mutateEffect,
    watchQuery: (query, args, options) => {
      if (!clientOptions.liveClient) {
        throw new EffuseRpcClientError({
          code: "live_client_unavailable",
          path: query,
          message: `watchQuery("${query}") requires liveClient in createEffuseRpcClient options.`
        })
      }
      return clientOptions.liveClient.watchQuery(query, args, {
        onSnapshot: (snap) => {
          if (!options.resultSchema) {
            options.onSnapshot(
              snap as EffuseLiveQuerySnapshotFrame<(typeof options.resultSchema & Schema.Top)["Type"]>
            )
            return
          }
          const codec = options.resultSchema as unknown as Schema.Codec<
            unknown,
            unknown,
            never,
            never
          >
          const decoded = Schema.decodeUnknownResult(codec)(snap.data)
          if (Result.isFailure(decoded)) {
            options.onError?.({
              type: "live_query.error",
              subscriptionId: snap.subscriptionId,
              query: snap.query,
              code: "validation_error",
              message: `LiveQuery "${snap.query}" snapshot failed client schema validation: ${String(decoded.failure)}`
            })
            return
          }
          options.onSnapshot({
            ...snap,
            data: decoded.success
          })
        },
        ...(options.onUnchanged !== undefined ? { onUnchanged: options.onUnchanged } : {}),
        ...(options.onError !== undefined ? { onError: options.onError } : {})
      })
    }
  }
}
