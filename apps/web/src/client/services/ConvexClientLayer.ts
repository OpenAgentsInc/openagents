/**
 * Effuse-Backed Browser Client Adapter (`#15135`, `EC-M3a`).
 *
 * Bridges `ConvexBrowserClient` consumers onto `EffuseLiveClientService` with `0`
 * legacy realtime SDK imports. Standard browser mode (`layerBrowser`) uses
 * same-origin `HttpOnly` session cookies (`0` sync-token fetches), while preserving
 * Desktop token bridge overrides (`layerDesktop`) and injected test sockets.
 */
import { Context, Effect, Exit, Layer, Scope, Stream } from "effect"
import type { EffuseWebSocketLike } from "@openagentsinc/server-core"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  getInitialDesktopMeta,
  invokeDesktopSyncToken,
  type DesktopSyncTokenResult
} from "./DesktopBridge.ts"
import {
  EffuseLiveClientService,
  type EffuseChannelEvent,
  type EffuseLiveClientApi,
  type EffuseStreamDeltaFrame
} from "./EffuseLiveClientLayer.ts"
import {
  DEFAULT_EFFUSE_SYNC_URL,
  normalizeEffuseSyncUrl,
  parseSyncTokenResponse,
  readViteConvexUrl,
  type SyncTokenResponse
} from "./SharedSyncNormalizer.ts"

export { parseSyncTokenResponse, readViteConvexUrl, type SyncTokenResponse }

const TOKEN_REFRESH_SAFETY_MS = 60_000

export type SyncTokenOverrideResult = DesktopSyncTokenResult

export interface BrowserSyncSocketLike {
  readonly url?: string | undefined
  readonly setAuth?:
    | ((
        fetchToken: (opts: { readonly forceRefreshToken: boolean }) => Effect.Effect<string | null>
      ) => Effect.Effect<void, unknown>)
    | undefined
  readonly query: (...args: ReadonlyArray<any>) => Effect.Effect<any, any>
  readonly mutation?: ((...args: ReadonlyArray<any>) => Effect.Effect<any, any>) | undefined
  readonly action?: ((...args: ReadonlyArray<any>) => Effect.Effect<any, any>) | undefined
  readonly reactiveQuery: (...args: ReadonlyArray<any>) => Stream.Stream<any, any>
  readonly reactiveQueryResult?: ((...args: ReadonlyArray<any>) => Stream.Stream<any, any>) | undefined
  readonly watchQuery?:
    | (<A = unknown>(
        queryName: string,
        args?: Readonly<Record<string, unknown>>
      ) => Stream.Stream<A, unknown>)
    | undefined
  readonly subscribeStreamChannel?:
    | (<Payload = EffuseStreamDeltaFrame>(
        conversationId: string
      ) => Stream.Stream<EffuseChannelEvent<Payload>, unknown>)
    | undefined
}

export interface ConvexConnection {
  readonly client: BrowserSyncSocketLike
  readonly accountId: string
  readonly convexUrl: string
}

export interface ConvexBrowserClientApi {
  readonly configuredUrl: string | null
  readonly fetchSyncToken: (opts?: {
    readonly forceRefreshToken?: boolean | undefined
  }) => Effect.Effect<SyncTokenResponse | null>
  readonly getAccountId: () => Effect.Effect<string | null>
  readonly getClient: () => Effect.Effect<ConvexConnection | null>
  readonly clearAuthCache: () => Effect.Effect<void>
}

export interface ConvexBrowserClientConfig {
  readonly convexUrl?: string | undefined
  readonly baseUrl?: string | undefined
  readonly wsUrl?: string | undefined
  readonly authMode?: "cookie" | "token" | undefined
  readonly syncTokenEndpoint?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: ((url: string) => EffuseWebSocketLike) | undefined
  readonly fetchSyncTokenOverride?:
    | ((opts: { readonly forceRefreshToken: boolean }) => Promise<SyncTokenOverrideResult>)
    | undefined
  readonly buildWebSocketClient?:
    | ((url: string, scope: Scope.Scope) => Effect.Effect<BrowserSyncSocketLike>)
    | undefined
}

const resolveFnPath = (refOrPath: unknown): string => {
  if (typeof refOrPath === "string") return refOrPath
  if (typeof refOrPath === "object" && refOrPath !== null) {
    const rec = refOrPath as Record<string, unknown>
    if (typeof rec["convexFunctionName"] === "string") return rec["convexFunctionName"]
    if (typeof rec["name"] === "string") return rec["name"]
  }
  return String(refOrPath)
}

const buildEffuseSocketAdapter = (effuse: EffuseLiveClientApi): BrowserSyncSocketLike => ({
  url: effuse.baseUrl ?? DEFAULT_EFFUSE_SYNC_URL,
  setAuth: () => Effect.void,
  query: (refOrPath: unknown, args?: Record<string, unknown>) =>
    effuse.query(resolveFnPath(refOrPath), args),
  mutation: (refOrPath: unknown, args?: Record<string, unknown>) =>
    effuse.mutate(resolveFnPath(refOrPath), args),
  reactiveQuery: (refOrPath: unknown, args?: Record<string, unknown>) =>
    effuse.watchQuery(resolveFnPath(refOrPath), args),
  watchQuery: <A = unknown>(queryName: string, args?: Readonly<Record<string, unknown>>) =>
    effuse.watchQuery<A>(queryName, args),
  subscribeStreamChannel: <Payload = EffuseStreamDeltaFrame>(conversationId: string) =>
    effuse.subscribeStreamChannel<Payload>(conversationId)
})

export const watchClientQuery = <A = unknown>(
  conn: ConvexConnection,
  queryName: string,
  args?: Readonly<Record<string, unknown>>
): Stream.Stream<A, unknown> =>
  typeof conn.client.watchQuery === "function"
    ? conn.client.watchQuery<A>(queryName, args)
    : conn.client.reactiveQuery({ convexFunctionName: queryName }, args ?? {})

export const runClientQuery = <A = unknown>(
  conn: ConvexConnection,
  queryName: string,
  args?: Readonly<Record<string, unknown>>
): Effect.Effect<A, unknown> =>
  typeof conn.client.watchQuery === "function"
    ? conn.client.query(queryName, args ?? {})
    : conn.client.query({ convexFunctionName: queryName }, args ?? {})

export const subscribeClientStreamChannel = <Payload = EffuseStreamDeltaFrame>(
  conn: ConvexConnection,
  conversationId: string
): Stream.Stream<EffuseChannelEvent<Payload>, unknown> =>
  typeof conn.client.subscribeStreamChannel === "function"
    ? conn.client.subscribeStreamChannel<Payload>(conversationId)
    : Stream.empty

const isAllowedSubject = (accountId: string): boolean =>
  accountId.startsWith("acct_") || accountId.startsWith("wos_")

export class ConvexBrowserClient extends Context.Service<
  ConvexBrowserClient,
  ConvexBrowserClientApi
>()("openagents/ConvexBrowserClient") {
  static readonly make = (
    config: ConvexBrowserClientConfig = {}
  ): Effect.Effect<ConvexBrowserClientApi, never, Scope.Scope> =>
    Effect.gen(function* () {
      const parentScope = yield* Scope.Scope
      const explicitUrl =
        normalizeEffuseSyncUrl(config.baseUrl ?? config.convexUrl) ?? readViteConvexUrl()
      const useCookieMode =
        config.authMode === "cookie" ||
        (config.authMode === undefined &&
          config.buildWebSocketClient === undefined &&
          config.fetchSyncTokenOverride === undefined &&
          config.fetchImpl === undefined &&
          config.syncTokenEndpoint === undefined)

      const effuse = yield* EffuseLiveClientService.make({
        baseUrl: explicitUrl ?? undefined,
        ...(config.wsUrl !== undefined ? { wsUrl: config.wsUrl } : {}),
        ...(config.fetchImpl !== undefined ? { fetchImpl: config.fetchImpl } : {}),
        ...(config.webSocketFactory !== undefined
          ? { webSocketFactory: config.webSocketFactory }
          : {}),
        ...(config.fetchSyncTokenOverride !== undefined
          ? { fetchTokenOverride: config.fetchSyncTokenOverride }
          : {})
      })
      const effuseAdapter = buildEffuseSocketAdapter(effuse)

      let authEpoch = 0
      let cachedToken: SyncTokenResponse | null = null
      let inflightFetch: Promise<SyncTokenResponse | null> | null = null
      let customConn: {
        readonly url: string
        readonly client: BrowserSyncSocketLike
        readonly scope: Scope.Closeable
        readonly epoch: number
      } | null = null

      const closeCustomConn = (): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (customConn === null) return
          const prev = customConn
          customConn = null
          yield* Scope.close(prev.scope, Exit.void).pipe(Effect.ignore)
        })

      yield* Effect.addFinalizer(() => closeCustomConn())

      const fetchSyncTokenImpl = async (
        forceRefresh: boolean
      ): Promise<SyncTokenResponse | null> => {
        const now = Date.now()
        if (
          !forceRefresh &&
          cachedToken !== null &&
          cachedToken.expiresAtMs - TOKEN_REFRESH_SAFETY_MS > now
        ) {
          return cachedToken
        }
        if (!forceRefresh && inflightFetch !== null) return inflightFetch
        const myEpoch = authEpoch

        const run = (async (): Promise<SyncTokenResponse | null> => {
          if (config.fetchSyncTokenOverride !== undefined) {
            try {
              let overrideRes = await config.fetchSyncTokenOverride({
                forceRefreshToken: forceRefresh
              })
              if (myEpoch !== authEpoch) return null
              if (
                overrideRes.kind === "token" &&
                overrideRes.token.expiresAtMs <= Date.now() &&
                !forceRefresh
              ) {
                overrideRes = await config.fetchSyncTokenOverride({ forceRefreshToken: true })
                if (myEpoch !== authEpoch) return null
              }
              if (overrideRes.kind === "signed_out") {
                cachedToken = null
                return null
              }
              if (overrideRes.kind === "token") {
                if (overrideRes.token.expiresAtMs <= Date.now()) {
                  cachedToken = null
                } else {
                  cachedToken = overrideRes.token
                  return overrideRes.token
                }
              }
            } catch (err) {
              recordNonFatalError("web/effuse-adapter", err, "token-override")
              if (myEpoch !== authEpoch) return null
            }
          }

          if (useCookieMode) {
            return null
          }

          if (myEpoch !== authEpoch) return null
          const activeFetch = config.fetchImpl ?? globalThis.fetch
          if (typeof activeFetch !== "function") return null
          const endpoint = config.syncTokenEndpoint ?? "/api/auth/sync-token"
          try {
            const res = await activeFetch(endpoint, {
              method: "POST",
              headers: { accept: "application/json" },
              credentials: "same-origin",
              cache: "no-store"
            })
            if (myEpoch !== authEpoch) return null
            if (res.status === 401 || res.status === 403 || !res.ok) {
              cachedToken = null
              return null
            }
            const parsed = parseSyncTokenResponse(await res.json())
            if (myEpoch !== authEpoch || parsed === null || parsed.expiresAtMs <= Date.now()) {
              cachedToken = null
              return null
            }
            cachedToken = parsed
            return parsed
          } catch (err) {
            recordNonFatalError("web/effuse-adapter", err, "fetch-token")
            return null
          }
        })()

        inflightFetch = run
        try {
          return await run
        } finally {
          if (inflightFetch === run) inflightFetch = null
        }
      }

      const fetchSyncToken: ConvexBrowserClientApi["fetchSyncToken"] = (opts) =>
        Effect.promise(() => fetchSyncTokenImpl(Boolean(opts?.forceRefreshToken)))

      const getOrCreateCustomSocket = (
        url: string,
        myEpoch: number
      ): Effect.Effect<BrowserSyncSocketLike | null> =>
        Effect.gen(function* () {
          if (!config.buildWebSocketClient) return effuseAdapter
          if (customConn !== null && customConn.url === url && customConn.epoch === myEpoch) {
            return customConn.client
          }
          if (customConn !== null) {
            yield* closeCustomConn()
            if (myEpoch !== authEpoch) return null
          }
          const childScope = yield* Scope.fork(parentScope)
          const built = yield* config.buildWebSocketClient(url, childScope).pipe(
            Effect.catchDefect(() => Effect.succeed(null)),
            Effect.catch(() => Effect.succeed(null))
          )
          if (built === null || myEpoch !== authEpoch) {
            yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)
            return null
          }
          if (typeof built.setAuth === "function") {
            const ok = yield* built
              .setAuth(({ forceRefreshToken }) =>
                myEpoch !== authEpoch
                  ? Effect.succeed(null)
                  : fetchSyncToken({ forceRefreshToken }).pipe(
                      Effect.map((r) => (myEpoch === authEpoch ? (r?.token ?? null) : null))
                    )
              )
              .pipe(
                Effect.as(true),
                Effect.catchDefect(() => Effect.succeed(false)),
                Effect.catch(() => Effect.succeed(false))
              )
            if (!ok || myEpoch !== authEpoch) {
              yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)
              return null
            }
          }
          customConn = { url, client: built, scope: childScope, epoch: myEpoch }
          return built
        })

      return ConvexBrowserClient.of({
        configuredUrl: explicitUrl ?? effuse.baseUrl,
        fetchSyncToken,
        getAccountId: () =>
          useCookieMode
            ? effuse.getAccountId()
            : fetchSyncToken().pipe(
                Effect.flatMap((res) =>
                  res !== null ? Effect.succeed(res.accountId) : effuse.getAccountId()
                )
              ),
        getClient: () =>
          Effect.gen(function* () {
            const myEpoch = authEpoch
            if (useCookieMode) {
              const accountId = yield* effuse.getAccountId()
              if (!accountId || myEpoch !== authEpoch || !isAllowedSubject(accountId)) {
                return null
              }
              const targetUrl = explicitUrl ?? effuse.baseUrl ?? DEFAULT_EFFUSE_SYNC_URL
              return {
                client: effuseAdapter,
                accountId,
                convexUrl: targetUrl
              }
            }

            const tokenRes = yield* fetchSyncToken()
            if (myEpoch !== authEpoch) return null
            if (tokenRes === null) {
              if (config.fetchSyncTokenOverride !== undefined && config.buildWebSocketClient === undefined) {
                const cookieAccountId = yield* effuse.getAccountId()
                if (cookieAccountId && myEpoch === authEpoch && isAllowedSubject(cookieAccountId)) {
                  return {
                    client: effuseAdapter,
                    accountId: cookieAccountId,
                    convexUrl: explicitUrl ?? effuse.baseUrl ?? DEFAULT_EFFUSE_SYNC_URL
                  }
                }
              }
              return null
            }
            const targetUrl = explicitUrl ?? tokenRes.convexUrl
            if (targetUrl === null || !isAllowedSubject(tokenRes.accountId)) return null
            const socket = yield* getOrCreateCustomSocket(targetUrl, myEpoch)
            if (socket === null || myEpoch !== authEpoch) return null
            return {
              client: socket,
              accountId: tokenRes.accountId,
              convexUrl: targetUrl
            }
          }),
        clearAuthCache: () =>
          Effect.gen(function* () {
            authEpoch += 1
            cachedToken = null
            inflightFetch = null
            yield* effuse.clearAuthCache()
            yield* closeCustomConn()
          })
      })
    })

  static readonly layerBrowser: Layer.Layer<ConvexBrowserClient> = Layer.effect(
    ConvexBrowserClient,
    ConvexBrowserClient.make({ authMode: "cookie" })
  )

  static readonly layerDesktop: Layer.Layer<ConvexBrowserClient> = Layer.effect(
    ConvexBrowserClient,
    Effect.suspend(() =>
      ConvexBrowserClient.make({
        baseUrl: getInitialDesktopMeta()?.convexUrl ?? readViteConvexUrl() ?? undefined,
        fetchSyncTokenOverride: ({ forceRefreshToken }) => invokeDesktopSyncToken(forceRefreshToken)
      })
    )
  )

  static readonly layerDisabled: Layer.Layer<ConvexBrowserClient> = Layer.succeed(
    ConvexBrowserClient,
    ConvexBrowserClient.of({
      configuredUrl: null,
      fetchSyncToken: () => Effect.succeed(null),
      getAccountId: () => Effect.succeed(null),
      getClient: () => Effect.succeed(null),
      clearAuthCache: () => Effect.void
    })
  )

  static readonly layer = (
    config: ConvexBrowserClientConfig
  ): Layer.Layer<ConvexBrowserClient> =>
    Layer.effect(ConvexBrowserClient, ConvexBrowserClient.make(config))
}
