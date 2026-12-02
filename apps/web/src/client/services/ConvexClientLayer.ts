import { WebSocketClient } from "@confect/js"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import {
  getInitialDesktopMeta,
  invokeDesktopSyncToken,
  type DesktopSyncTokenResult
} from "./DesktopBridge.ts"

const TOKEN_REFRESH_SAFETY_MS = 60_000

export interface SyncTokenResponse {
  readonly token: string
  readonly expiresAtMs: number
  readonly issuer: string
  readonly audience: string
  readonly accountId: string
  readonly sid: string
  readonly convexUrl: string | null
}

export type SyncTokenOverrideResult = DesktopSyncTokenResult

export interface ConvexConnection {
  readonly client: WebSocketClient.WebSocketClient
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
  readonly syncTokenEndpoint?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly fetchSyncTokenOverride?: ((opts: {
    readonly forceRefreshToken: boolean
  }) => Promise<SyncTokenOverrideResult>) | undefined
  readonly buildWebSocketClient?: (
    url: string,
    scope: Scope.Scope
  ) => Effect.Effect<WebSocketClient.WebSocketClient>
}

const normalizeUrl = (raw: string | null | undefined): string | null => {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "")
  return trimmed.length > 0 && /^https?:\/\//i.test(trimmed) ? trimmed : null
}

export const readViteConvexUrl = (): string | null => {
  try {
    const env = (import.meta as unknown as {
      readonly env?: Record<string, string | undefined>
    }).env
    return normalizeUrl(env?.["VITE_CONVEX_URL"])
  } catch {
    return null
  }
}

export const parseSyncTokenResponse = (raw: unknown): SyncTokenResponse | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const token = rec["token"]
  const expiresAtMs = rec["expiresAtMs"]
  const accountId = rec["accountId"]
  const sid = rec["sid"]
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    typeof accountId !== "string" ||
    accountId.length === 0
  ) {
    return null
  }
  return {
    token,
    expiresAtMs,
    issuer: typeof rec["issuer"] === "string" ? rec["issuer"] : "",
    audience: typeof rec["audience"] === "string" ? rec["audience"] : "",
    accountId,
    sid: typeof sid === "string" ? sid : "",
    convexUrl: normalizeUrl(typeof rec["convexUrl"] === "string" ? rec["convexUrl"] : null)
  }
}

export class ConvexBrowserClient extends Context.Service<
  ConvexBrowserClient,
  ConvexBrowserClientApi
>()("openagents/ConvexBrowserClient") {
  static readonly make = (
    config: ConvexBrowserClientConfig = {}
  ): Effect.Effect<ConvexBrowserClientApi, never, Scope.Scope> =>
    Effect.gen(function*() {
      const parentScope = yield* Scope.Scope
      const explicitUrl = normalizeUrl(config.convexUrl) ?? readViteConvexUrl()
      const endpoint = config.syncTokenEndpoint ?? "/api/auth/sync-token"

      let authEpoch = 0
      let cachedToken: SyncTokenResponse | null = null
      let inflightFetch: Promise<SyncTokenResponse | null> | null = null
      let activeConn: {
        readonly url: string
        readonly client: WebSocketClient.WebSocketClient
        readonly scope: Scope.Closeable
        readonly epoch: number
      } | null = null

      const closeActiveClient = (): Effect.Effect<void> =>
        Effect.gen(function*() {
          if (activeConn === null) return
          const prev = activeConn
          activeConn = null
          yield* Scope.close(prev.scope, Exit.void).pipe(Effect.ignore)
        })

      yield* Effect.addFinalizer(() => closeActiveClient())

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
        if (!forceRefresh && inflightFetch !== null) {
          return inflightFetch
        }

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
                overrideRes = await config.fetchSyncTokenOverride({
                  forceRefreshToken: true
                })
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
            } catch {
              if (myEpoch !== authEpoch) return null
              // fall through to standard HTTP sync-token endpoint
            }
          }

          if (myEpoch !== authEpoch) return null
          const activeFetch = config.fetchImpl ?? globalThis.fetch
          if (typeof activeFetch !== "function") return null
          try {
            const res = await activeFetch(endpoint, {
              method: "POST",
              headers: { accept: "application/json" },
              credentials: "same-origin",
              cache: "no-store"
            })
            if (myEpoch !== authEpoch) return null
            if (res.status === 401 || res.status === 403) {
              cachedToken = null
              return null
            }
            if (!res.ok) {
              return null
            }
            const parsed = parseSyncTokenResponse(await res.json())
            if (myEpoch !== authEpoch) return null
            if (parsed === null || parsed.expiresAtMs <= Date.now()) {
              cachedToken = null
              return null
            }
            cachedToken = parsed
            return parsed
          } catch {
            return null
          }
        })()

        inflightFetch = run
        try {
          return await run
        } finally {
          if (inflightFetch === run) {
            inflightFetch = null
          }
        }
      }

      const fetchSyncToken: ConvexBrowserClientApi["fetchSyncToken"] = (opts) =>
        Effect.promise(() => fetchSyncTokenImpl(Boolean(opts?.forceRefreshToken)))

      const getOrCreateClient = (
        url: string,
        myEpoch: number
      ): Effect.Effect<WebSocketClient.WebSocketClient | null> =>
        Effect.gen(function*() {
          if (myEpoch !== authEpoch) return null
          if (
            activeConn !== null &&
            activeConn.url === url &&
            activeConn.epoch === myEpoch
          ) {
            return activeConn.client
          }
          if (activeConn !== null) {
            yield* closeActiveClient()
            if (myEpoch !== authEpoch) return null
          }

          const childScope = yield* Scope.fork(parentScope)
          const built = yield* (
            config.buildWebSocketClient !== undefined
              ? config.buildWebSocketClient(url, childScope)
              : Layer.buildWithScope(
                WebSocketClient.layer(url, { skipConvexDeploymentUrlCheck: true }),
                childScope
              ).pipe(Effect.map((ctx) => Context.get(ctx, WebSocketClient.WebSocketClient)))
          ).pipe(
            Effect.catchDefect(() => Effect.succeed(null)),
            Effect.catch(() => Effect.succeed(null))
          )

          if (built === null || myEpoch !== authEpoch) {
            yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)
            return null
          }

          const authWired = yield* built
            .setAuth(({ forceRefreshToken }) =>
              myEpoch !== authEpoch
                ? Effect.succeed(null)
                : fetchSyncToken({ forceRefreshToken }).pipe(
                  Effect.map((res) => (myEpoch === authEpoch ? (res?.token ?? null) : null))
                )
            )
            .pipe(
              Effect.as(true),
              Effect.catchDefect(() => Effect.succeed(false)),
              Effect.catch(() => Effect.succeed(false))
            )

          if (!authWired || myEpoch !== authEpoch) {
            yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)
            return null
          }

          if (
            activeConn !== null &&
            activeConn.url === url &&
            activeConn.epoch === myEpoch
          ) {
            yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)
            return activeConn.client
          }
          if (activeConn !== null) {
            yield* closeActiveClient()
            if (myEpoch !== authEpoch) {
              yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)
              return null
            }
          }

          activeConn = { url, client: built, scope: childScope, epoch: myEpoch }
          return built
        })

      return ConvexBrowserClient.of({
        configuredUrl: explicitUrl,
        fetchSyncToken,
        getAccountId: () =>
          fetchSyncToken().pipe(Effect.map((res) => res?.accountId ?? null)),
        getClient: () =>
          Effect.gen(function*() {
            const myEpoch = authEpoch
            const tokenRes = yield* fetchSyncToken()
            if (tokenRes === null || myEpoch !== authEpoch) return null
            const targetUrl = explicitUrl ?? tokenRes.convexUrl
            if (targetUrl === null) return null
            // RequireAccount accepts `acct_` and `wos_` subjects; fall back cleanly to SSE/REST
            // for any other unrecognized legacy subject instead of looping on UnauthenticatedError.
            if (
              !tokenRes.accountId.startsWith("acct_") &&
              !tokenRes.accountId.startsWith("wos_")
            ) {
              return null
            }
            const client = yield* getOrCreateClient(targetUrl, myEpoch)
            if (client === null || myEpoch !== authEpoch) return null
            return {
              client,
              accountId: tokenRes.accountId,
              convexUrl: targetUrl
            }
          }),
        clearAuthCache: () =>
          Effect.gen(function*() {
            authEpoch += 1
            cachedToken = null
            inflightFetch = null
            yield* closeActiveClient()
          })
      })
    })

  static readonly layerBrowser: Layer.Layer<ConvexBrowserClient> = Layer.effect(
    ConvexBrowserClient,
    ConvexBrowserClient.make()
  )

  static readonly layerDesktop: Layer.Layer<ConvexBrowserClient> = Layer.effect(
    ConvexBrowserClient,
    Effect.suspend(() =>
      ConvexBrowserClient.make({
        convexUrl: getInitialDesktopMeta()?.convexUrl ?? readViteConvexUrl() ?? undefined,
        fetchSyncTokenOverride: ({ forceRefreshToken }) =>
          invokeDesktopSyncToken(forceRefreshToken)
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
