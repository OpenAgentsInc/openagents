/**
 * Unified Browser-Safe Effuse Realtime & RPC Client Layer (`#15135`, `EC-M3a`).
 *
 * Strictly built on `@openagentsinc/server-core` (`createEffuseLiveClient` +
 * `createEffuseRpcClient`) with `0` server or legacy third-party realtime SDK
 * imports. Authenticates same-origin browser sessions via `HttpOnly` cookies
 * (`0` `/api/auth/sync-token` RS256 JWT fetches) while supporting Desktop
 * preload token overrides (`?token=...` + `Authorization: Bearer`).
 */
import { Cause, Context, Effect, Layer, Queue, Scope, Schema, Stream } from "effect"
import {
  createEffuseLiveClient,
  createEffuseRpcClient,
  EffuseRpcClientError,
  type EffuseLiveClient,
  type EffuseLiveConnectionState,
  type EffuseLiveReconnectOptions,
  type EffuseRpcClient,
  type EffuseRpcRetryOptions,
  type EffuseWebSocketLike
} from "@openagentsinc/server-core"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  getInitialDesktopMeta,
  invokeDesktopSyncToken,
  type DesktopSyncTokenResult
} from "./DesktopBridge.ts"
import {
  DEFAULT_EFFUSE_SYNC_URL,
  normalizeEffuseSyncUrl,
  readBrowserSyncOrigin,
  readViteSyncUrl,
  toEffuseWebSocketUrl,
  type SyncTokenResponse
} from "./SharedSyncNormalizer.ts"

const TOKEN_REFRESH_SAFETY_MS = 60_000

const SyncEnvelopeSchema = Schema.Struct({
  status: Schema.optional(Schema.String),
  value: Schema.optional(Schema.Unknown),
  data: Schema.optional(Schema.Unknown),
  errorMessage: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  errorData: Schema.optional(Schema.Unknown)
})
const stripUndefinedRecord = (args: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> => {
  if (!args) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) if (v !== undefined) out[k] = v
  return out
}
const isUnmockedHappyDomFetch = (fn: typeof fetch | undefined): boolean => {
  if (typeof navigator === "undefined" || !navigator.userAgent.includes("HappyDOM")) return false
  if (typeof fn !== "function") return true
  const src = Function.prototype.toString.call(fn)
  return src.includes("[native code]") || src.includes("happy-dom") || src.includes("Fetch")
}

export interface EffuseStreamDeltaFrame {
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly deltaSeq?: number | undefined
  readonly kind?: "thinking_delta" | "text_delta" | string | undefined
  readonly text?: string | undefined
  readonly createdMs?: number | undefined
}
export interface EffuseChannelEvent<Payload = EffuseStreamDeltaFrame> {
  readonly channel: string
  readonly event: string
  readonly payload: Payload
  readonly sentAtIso: string
}
export interface EffuseLiveClientLayerConfig {
  readonly baseUrl?: string | undefined
  readonly wsUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: ((url: string) => EffuseWebSocketLike) | undefined
  readonly fetchTokenOverride?: ((opts: { readonly forceRefreshToken: boolean }) => Promise<DesktopSyncTokenResult>) | undefined
  readonly getExtraHeaders?: (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>) | undefined
  readonly reconnect?: boolean | EffuseLiveReconnectOptions | undefined
  readonly pingIntervalMs?: number | undefined
  readonly retry?: EffuseRpcRetryOptions | undefined
  readonly onConnectionStateChange?: ((state: EffuseLiveConnectionState) => void) | undefined
}
export interface EffuseLiveClientApi {
  readonly baseUrl: string | null
  readonly wsUrl: string | null
  readonly liveClient: EffuseLiveClient | null
  readonly rpcClient: EffuseRpcClient | null
  readonly connectionState: () => EffuseLiveConnectionState
  readonly getAccountId: () => Effect.Effect<string | null>
  readonly clearAuthCache: () => Effect.Effect<void>
  readonly query: <A = unknown>(path: string, args?: Readonly<Record<string, unknown>>) => Effect.Effect<A, EffuseRpcClientError>
  readonly mutate: <A = unknown>(path: string, args?: Readonly<Record<string, unknown>>, opts?: { readonly idempotencyKey?: string | undefined }) => Effect.Effect<A, EffuseRpcClientError>
  readonly watchQuery: <A = unknown>(queryName: string, args?: Readonly<Record<string, unknown>>) => Stream.Stream<A, EffuseRpcClientError>
  readonly subscribeStreamChannel: <Payload = EffuseStreamDeltaFrame>(conversationId: string) => Stream.Stream<EffuseChannelEvent<Payload>, EffuseRpcClientError>
}

const appendTokenQueryParam = (wsUrl: string, token: string): string =>
  token ? `${wsUrl}${wsUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}` : wsUrl

const unwrapSyncEnvelope = <A>(
  path: string,
  raw: typeof SyncEnvelopeSchema.Type
): Effect.Effect<A, EffuseRpcClientError> => {
  if (raw.status === "error") {
    return Effect.fail(
      new EffuseRpcClientError({
        code: "http_error",
        path,
        message: raw.errorMessage ?? raw.message ?? `Sync RPC ${path} failed`,
        body: raw.errorData ?? raw
      })
    )
  }
  if (raw.status === "success" || "value" in raw) return Effect.succeed((raw.value ?? null) as A)
  if ("data" in raw) return Effect.succeed((raw.data ?? null) as A)
  return Effect.succeed((raw as unknown) as A)
}

export class EffuseLiveClientService extends Context.Service<
  EffuseLiveClientService,
  EffuseLiveClientApi
>()("openagents/EffuseLiveClientService") {
  static readonly make = (
    config: EffuseLiveClientLayerConfig = {}
  ): Effect.Effect<EffuseLiveClientApi, never, Scope.Scope> =>
    Effect.gen(function* () {
      const explicitBase =
        normalizeEffuseSyncUrl(config.baseUrl) ?? readViteSyncUrl() ?? readBrowserSyncOrigin()
      const explicitWs =
        config.wsUrl && config.wsUrl.trim().length > 0
          ? config.wsUrl.trim()
          : explicitBase !== null
            ? toEffuseWebSocketUrl(explicitBase)
            : null

      let authEpoch = 0
      let cachedDesktopToken: SyncTokenResponse | null = null
      let cachedCookieAccountId: string | null = null
      let cookieProbeDoneEpoch = -1
      let inflightAccountProbe: Promise<string | null> | null = null
      let activeLiveClient: EffuseLiveClient | null = null
      let activeLiveEpoch = -1
      let inflightLiveConnect: Promise<EffuseLiveClient | null> | null = null

      const closeActiveLive = (): void => {
        if (activeLiveClient === null) return
        const prev = activeLiveClient
        activeLiveClient = null
        try {
          prev.close()
        } catch (err) {
          recordNonFatalError("web/effuse-live", err, "close-live-client")
        }
      }

      yield* Effect.addFinalizer(() => Effect.sync(closeActiveLive))

      const resolveDesktopToken = async (forceRefresh: boolean, myEpoch: number): Promise<DesktopSyncTokenResult> => {
        if (!config.fetchTokenOverride) return { kind: "fallback" }
        if (!forceRefresh && cachedDesktopToken !== null && cachedDesktopToken.expiresAtMs - TOKEN_REFRESH_SAFETY_MS > Date.now()) {
          return { kind: "token", token: cachedDesktopToken }
        }
        try {
          let res = await config.fetchTokenOverride({ forceRefreshToken: forceRefresh })
          if (myEpoch !== authEpoch) return { kind: "signed_out" }
          if (res.kind === "token" && res.token.expiresAtMs <= Date.now() && !forceRefresh) {
            res = await config.fetchTokenOverride({ forceRefreshToken: true })
            if (myEpoch !== authEpoch) return { kind: "signed_out" }
          }
          if (res.kind === "token") {
            if (res.token.expiresAtMs <= Date.now()) { cachedDesktopToken = null; return { kind: "signed_out" } }
            cachedDesktopToken = res.token
          } else if (res.kind === "signed_out") { cachedDesktopToken = null }
          return res
        } catch (err) {
          recordNonFatalError("web/effuse-live", err, "desktop-token-override")
          return { kind: "fallback" }
        }
      }

      const baseFetch = config.fetchImpl ?? globalThis.fetch
      const cookieAwareFetch: typeof fetch = (input, init) =>
        baseFetch(input, { credentials: "same-origin", ...init })

      const rpcClient = createEffuseRpcClient({
        baseUrl: explicitBase ?? DEFAULT_EFFUSE_SYNC_URL,
        fetchImpl: cookieAwareFetch,
        getHeaders: async () => {
          const myEpoch = authEpoch
          const extra = config.getExtraHeaders ? await config.getExtraHeaders() : {}
          const tokRes = await resolveDesktopToken(false, myEpoch)
          return tokRes.kind === "token" && tokRes.token.token.length > 0
            ? { ...extra, authorization: `Bearer ${tokRes.token.token}` }
            : extra
        },
        ...(config.retry !== undefined ? { retry: config.retry } : {})
      })

      const ensureLiveClient = (myEpoch: number): Promise<EffuseLiveClient | null> => {
        if (myEpoch !== authEpoch) return Promise.resolve(null)
        if (activeLiveClient !== null && activeLiveEpoch === myEpoch) {
          return Promise.resolve(activeLiveClient)
        }
        if (inflightLiveConnect !== null) return inflightLiveConnect
        const run = (async (): Promise<EffuseLiveClient | null> => {
          const tokRes = await resolveDesktopToken(false, myEpoch)
          if (myEpoch !== authEpoch || tokRes.kind === "signed_out") return null
          const resolvedWsBase =
            explicitWs ??
            (tokRes.kind === "token" && tokRes.token.convexUrl
              ? toEffuseWebSocketUrl(tokRes.token.convexUrl)
              : null)
          if (resolvedWsBase === null) return null
          if (!config.webSocketFactory && typeof globalThis.WebSocket !== "function") return null

          closeActiveLive()
          const client = createEffuseLiveClient({
            resolveUrl: async () => {
              const refreshed = await resolveDesktopToken(false, myEpoch)
              return refreshed.kind === "token" && refreshed.token.token.length > 0
                ? appendTokenQueryParam(resolvedWsBase, refreshed.token.token)
                : resolvedWsBase
            },
            ...(config.webSocketFactory !== undefined ? { webSocketFactory: config.webSocketFactory } : {}),
            reconnect: config.reconnect ?? { initialDelayMs: 250, maxDelayMs: 10_000 },
            pingIntervalMs: config.pingIntervalMs ?? 25_000,
            ...(config.onConnectionStateChange !== undefined ? { onConnectionStateChange: config.onConnectionStateChange } : {})
          })
          activeLiveClient = client
          activeLiveEpoch = myEpoch
          try {
            await client.connect()
          } catch (err) {
            recordNonFatalError("web/effuse-live", err, "initial-ws-connect")
          }
          return myEpoch === authEpoch ? client : null
        })()
        inflightLiveConnect = run
        return run.finally(() => {
          if (inflightLiveConnect === run) inflightLiveConnect = null
        })
      }

      const query = <A = unknown>(
        path: string,
        args?: Readonly<Record<string, unknown>>
      ): Effect.Effect<A, EffuseRpcClientError> =>
        rpcClient
          .queryEffect("/api/sync/query", { method: "POST", body: { path, args: stripUndefinedRecord(args) }, responseSchema: SyncEnvelopeSchema })
          .pipe(Effect.flatMap((env) => unwrapSyncEnvelope<A>(path, env)))

      const mutate = <A = unknown>(
        path: string,
        args?: Readonly<Record<string, unknown>>,
        opts?: { readonly idempotencyKey?: string | undefined }
      ): Effect.Effect<A, EffuseRpcClientError> =>
        rpcClient
          .mutateEffect("/api/sync/mutate", {
            method: "POST",
            body: { path, args: stripUndefinedRecord(args) },
            responseSchema: SyncEnvelopeSchema,
            ...(opts?.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {})
          })
          .pipe(Effect.flatMap((env) => unwrapSyncEnvelope<A>(path, env)))

      const probeAccountIdImpl = (myEpoch: number): Promise<string | null> => {
        if (cookieProbeDoneEpoch === myEpoch) return Promise.resolve(cachedCookieAccountId)
        if (inflightAccountProbe !== null) return inflightAccountProbe
        const run = (async (): Promise<string | null> => {
          const desktopRes = await resolveDesktopToken(false, myEpoch)
          if (myEpoch !== authEpoch || desktopRes.kind === "signed_out") return null
          if (desktopRes.kind === "token") return desktopRes.token.accountId
          if (explicitBase === null) return null
          if (!config.fetchImpl && isUnmockedHappyDomFetch(globalThis.fetch)) return null
          try {
            const env = await rpcClient.query("/api/sync/query", {
              method: "POST",
              body: { path: "accounts:me", args: {} },
              responseSchema: SyncEnvelopeSchema,
              retry: { maxRetries: 0 }
            })
            if (myEpoch !== authEpoch) return null
            const val = env.value as { readonly accountId?: unknown } | null | undefined
            const resolvedId = val && typeof val === "object" && typeof val.accountId === "string" ? val.accountId.trim() : ""
            cachedCookieAccountId = resolvedId.length > 0 ? resolvedId : null
            cookieProbeDoneEpoch = myEpoch
            return cachedCookieAccountId
          } catch {
            if (myEpoch === authEpoch) {
              cachedCookieAccountId = null
              cookieProbeDoneEpoch = myEpoch
            }
            return null
          }
        })()
        inflightAccountProbe = run
        return run.finally(() => {
          if (inflightAccountProbe === run) inflightAccountProbe = null
        })
      }

      const getAccountId = (): Effect.Effect<string | null> =>
        Effect.promise(() => probeAccountIdImpl(authEpoch))

      const unavailableErr = (path: string) =>
        new EffuseRpcClientError({ code: "live_client_unavailable", path, message: `Effuse live client unavailable for ${path}` })

      const watchQuery = <A = unknown>(queryName: string, args?: Readonly<Record<string, unknown>>): Stream.Stream<A, EffuseRpcClientError> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const live = yield* Effect.promise(() => ensureLiveClient(authEpoch))
            if (live === null) return Stream.fail(unavailableErr(queryName))
            return Stream.callback<A, EffuseRpcClientError>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() =>
                  live.watchQuery<A>(queryName, stripUndefinedRecord(args), {
                    onSnapshot: (snap) => { Queue.offerUnsafe(queue, snap.data) },
                    onError: (err) => {
                      Queue.failCauseUnsafe(queue, Cause.fail(new EffuseRpcClientError({ code: "http_error", path: queryName, message: `${err.code}: ${err.message}` })))
                    }
                  })
                ),
                (unsub) => Effect.sync(() => { try { unsub() } catch (err) { recordNonFatalError("web/effuse-live", err, `unsub:${queryName}`) } })
              ).pipe(Effect.asVoid)
            )
          })
        )

      const subscribeStreamChannel = <Payload = EffuseStreamDeltaFrame>(
        conversationId: string
      ): Stream.Stream<EffuseChannelEvent<Payload>, EffuseRpcClientError> => {
        const channel = `conversations.${conversationId.trim()}.stream`
        return Stream.unwrap(
          Effect.gen(function* () {
            const live = yield* Effect.promise(() => ensureLiveClient(authEpoch))
            if (live === null) return Stream.fail(unavailableErr(channel))
            return Stream.callback<EffuseChannelEvent<Payload>, EffuseRpcClientError>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() =>
                  live.subscribeChannel<Payload>(channel, {
                    onEvent: (event, payload, frame) => {
                      Queue.offerUnsafe(queue, { channel, event, payload, sentAtIso: frame.sentAtIso })
                    },
                    onError: (err) => {
                      Queue.endUnsafe(queue)
                      recordNonFatalError("web/effuse-live", err, `channel:${channel}`)
                    }
                  })
                ),
                (unsub) =>
                  Effect.sync(() => {
                    try {
                      unsub()
                    } catch (err) {
                      recordNonFatalError("web/effuse-live", err, `unsub-channel:${channel}`)
                    }
                  })
              ).pipe(Effect.asVoid)
            )
          })
        )
      }

      return EffuseLiveClientService.of({
        baseUrl: explicitBase,
        wsUrl: explicitWs,
        get liveClient() {
          return activeLiveClient
        },
        rpcClient,
        connectionState: () => activeLiveClient?.connectionState() ?? "closed",
        getAccountId,
        clearAuthCache: () =>
          Effect.sync(() => {
            authEpoch += 1
            cachedDesktopToken = null
            cachedCookieAccountId = null
            cookieProbeDoneEpoch = -1
            inflightAccountProbe = null
            inflightLiveConnect = null
            closeActiveLive()
          }),
        query,
        mutate,
        watchQuery,
        subscribeStreamChannel
      })
    })

  static readonly layerBrowser: Layer.Layer<EffuseLiveClientService> = Layer.effect(
    EffuseLiveClientService,
    EffuseLiveClientService.make()
  )
  static readonly layerDesktop: Layer.Layer<EffuseLiveClientService> = Layer.effect(
    EffuseLiveClientService,
    Effect.suspend(() =>
      EffuseLiveClientService.make({
        baseUrl: getInitialDesktopMeta()?.convexUrl ?? readViteSyncUrl() ?? undefined,
        fetchTokenOverride: ({ forceRefreshToken }) => invokeDesktopSyncToken(forceRefreshToken)
      })
    )
  )

  static readonly layerDisabled: Layer.Layer<EffuseLiveClientService> = Layer.succeed(
    EffuseLiveClientService,
    EffuseLiveClientService.of({
      baseUrl: null,
      wsUrl: null,
      liveClient: null,
      rpcClient: null,
      connectionState: () => "closed",
      getAccountId: () => Effect.succeed(null),
      clearAuthCache: () => Effect.void,
      query: (path) =>
        Effect.fail(new EffuseRpcClientError({ code: "live_client_unavailable", path, message: "disabled" })),
      mutate: (path) =>
        Effect.fail(new EffuseRpcClientError({ code: "live_client_unavailable", path, message: "disabled" })),
      watchQuery: () => Stream.empty,
      subscribeStreamChannel: () => Stream.empty
    })
  )

  static readonly layer = (config: EffuseLiveClientLayerConfig): Layer.Layer<EffuseLiveClientService> =>
    Layer.effect(EffuseLiveClientService, EffuseLiveClientService.make(config))
}

export const EffuseLiveClientLayer = EffuseLiveClientService.layerBrowser
