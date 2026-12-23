/**
 * `ServerFetch` — Zero-TCP-socket Web `Request -> Promise<Response>` handler for
 * `PsionicApi` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/server/src/fetch.ts:22-93`, MIT).
 * Builds the `HttpApiBuilder` + `HttpRouter` graph eagerly inside the caller's `Scope`
 * (`withoutParentSpan`) so `--standalone`, `-p`, `acp`, cloud workers, and Tear tests
 * serve the full `PsionicApi` + SSE streams in-memory with `0` bound ports.
 */
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpEffect, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import type http from "node:http"
import type net from "node:net"
import { withoutParentSpan } from "@openagentsinc/shared/effect"
import {
  DirectoryMiddleware,
  PSIONIC_DIRECTORY_HEADER,
  PsionicApi,
  ServerAuthMiddleware,
  WorkspaceDirectory
} from "../protocol/api.ts"
import { InvalidRequestError, UnauthorizedServerError } from "../protocol/errors.ts"
import type { PsionicServerEvent } from "../protocol/events.ts"
import {
  EventFeed,
  formatServerEventSseFrame,
  formatSubscriberOverflowSseFrame,
  makeEventFeedLayer,
  type EventFeedShape
} from "./eventFeed.ts"
import {
  DEFAULT_SHUTDOWN_DEADLINE_MS,
  SessionHost,
  makeSessionHostLayer
} from "./sessionHost.ts"
import {
  UpstreamMcpProxyRegistry,
  handleLoopbackMcpHttpEffect,
  handleLoopbackMcpUpstreamProxyEffect
} from "./loopbackMcpHttp.ts"
import {
  createLoopbackWebServeController,
  isMutatingHttpMethod,
  type LoopbackWebServeController,
  type LoopbackWebServeOptions
} from "./loopbackWebServe.ts"
import {
  BrowserPreviewTunnelCoordinator,
  PREVIEW_CSP_HEADER,
  handlePreviewWebSocketUpgrade,
  parsePreviewRoutePath,
  proxyLoopbackPreviewHttp,
  validatePreviewTarget,
  verifyPreviewPortCookie
} from "./browserPreviewTunnel.ts"
import {
  ExternalHarnessCatalog,
  type ExternalCatalogRoot,
  type ExternalHarnessName
} from "./externalHarnessCatalog.ts"
import {
  getMobileCorsHeaders,
  handleAuthenticatedMobileRoutesEffect,
  handlePublicMobileRoutesEffect
} from "./mobilePairingRoutes.ts"
import {
  HostPairingCoordinator,
  verifyServerBearerToken,
  type PairingCandidateUrl
} from "./pairingAuth.ts"
import {
  startSessionPushWatcher,
  type SessionPushWatcherHandle
} from "./pushWatcher.ts"
import {
  createMobileClientMcpBroker,
  type MobileClientMcpBroker
} from "./mobileClientMcp.ts"
import type { SessionHostOptions, SessionHostShape } from "./sessionTypes.ts"

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000

export interface ServerFetchOptions extends SessionHostOptions {
  /** Optional bearer secret (`Authorization: Bearer <token>`). Unauthenticated when omitted. */
  readonly token?: string | undefined
  /** Optional `--serve` session-gated browser UI & cookie auth configuration (disabled by default). */
  readonly webServe?: LoopbackWebServeOptions | undefined
  /** Tier 1 `EventFeed` dropping queue capacity (default: `4096`). */
  readonly subscriberCapacity?: number | undefined
  /** SSE `: heartbeat\n\n` comment interval in ms (default: `15000`). */
  readonly heartbeatIntervalMs?: number | undefined
  /** Optional authenticated Web `Request -> Promise<Response | null>` extension handler (e.g. `/v1/*` programmatic routes). */
  readonly fallbackWebHandler?:
    | ((request: Request) => Promise<Response | null>)
    | undefined
  /** Optional Phase-1 mobile pairing coordinator & state directory (`0600` device revocation). */
  readonly pairingCoordinator?: HostPairingCoordinator | undefined
  readonly pairingStateDir?: string | undefined
  readonly pairingPort?: number | undefined
  readonly pairingCandidateUrls?: ReadonlyArray<PairingCandidateUrl> | undefined
  readonly uploadsRoot?: string | undefined
  /** Optional local multi-harness catalog (`Claude Code`, `Codex`, `Antigravity`, etc.). */
  readonly externalCatalog?: ExternalHarnessCatalog | undefined
  readonly externalCatalogHomeDir?: string | undefined
  readonly externalCatalogRoots?: ReadonlyArray<ExternalCatalogRoot> | undefined
  readonly externalCatalogDbPath?: string | false | undefined
  readonly externalCatalogWatch?: boolean | undefined
  readonly driverCommandOverrides?: Readonly<
    Partial<
      Record<
        ExternalHarnessName,
        {
          readonly command: string
          readonly args?: ReadonlyArray<string> | undefined
        }
      >
    >
  > | undefined
  /** Optional E2EE push watcher overrides (`#15036`). */
  readonly pushFetchImpl?: typeof fetch | undefined
  readonly pushHostName?: string | undefined
  readonly pushViewedClearGraceMs?: number | undefined
  readonly pushFocusSuppressWindowMs?: number | undefined
  readonly getLastLocalActivityAtMs?: (() => number | undefined) | undefined
  /** Optional last-hop loopback `/mcp/up/<serverKey>` subagent OAuth proxy registry (`#15045`). */
  readonly mcpUpstreamProxy?: UpstreamMcpProxyRegistry | undefined
  /** Optional localhost dev-server preview tunnel coordinator & forbidden daemon ports (`#15049`). */
  readonly previewCoordinator?: BrowserPreviewTunnelCoordinator | undefined
  readonly forbiddenPreviewPorts?: ReadonlyArray<number> | undefined
  /** Optional reverse mobile client MCP timeout override (`#15047`). */
  readonly clientMcpDefaultTimeoutMs?: number | undefined
}

export interface ServerFetchHandle {
  readonly handler: (request: Request) => Promise<Response>
  readonly handleUpgrade: (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ) => boolean
  readonly registerForbiddenPreviewPort: (port: number) => void
  readonly context: Context.Context<HttpRouter.HttpRouter | SessionHost | EventFeed>
  readonly host: SessionHostShape
  readonly feed: EventFeedShape
  readonly pushWatcher: SessionPushWatcherHandle
  readonly mcpUpstreamProxy: UpstreamMcpProxyRegistry
  readonly clientMcp: MobileClientMcpBroker
}

function decodeHeaderComponent(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export const makeServerAuthMiddlewareLayer = (
  expectedToken?: string,
  webController?: LoopbackWebServeController,
  revokedDeviceIds?: () => ReadonlySet<string>
): Layer.Layer<ServerAuthMiddleware> =>
  Layer.succeed(
    ServerAuthMiddleware,
    !expectedToken
      ? ServerAuthMiddleware.of((effect) => effect)
      : ServerAuthMiddleware.of((effect) =>
          Effect.gen(function* () {
            const req = yield* HttpServerRequest.HttpServerRequest
            const nowMs = yield* Clock.currentTimeMillis
            const authHeader = req.headers["authorization"]
            if (authHeader !== undefined) {
              const principal = verifyServerBearerToken({
                authorizationHeaderOrToken: authHeader,
                masterSecret: expectedToken,
                nowMs,
                revokedDeviceIds: revokedDeviceIds?.()
              })
              if (!principal.ok) {
                return yield* new UnauthorizedServerError({
                  message: "Valid Authorization bearer token is required"
                })
              }
              return yield* effect
            }
            if (webController?.enabled === true) {
              if (webController.verifySessionCookie(req.headers["cookie"], nowMs)) {
                return yield* effect
              }
            }
            return yield* new UnauthorizedServerError({
              message: "Valid Authorization bearer token is required"
            })
          })
        )
  )

export const makeDirectoryMiddlewareLayer = (
  defaultDirectory: string
): Layer.Layer<DirectoryMiddleware> =>
  Layer.succeed(
    DirectoryMiddleware,
    DirectoryMiddleware.of((effect) =>
      Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest
        const params = new URL(req.url, "http://127.0.0.1").searchParams
        const headerDir = req.headers[PSIONIC_DIRECTORY_HEADER]
        const rawDir =
          params.get("directory") ??
          params.get("location[directory]") ??
          (typeof headerDir === "string" && headerDir.trim().length > 0
            ? decodeHeaderComponent(headerDir.trim())
            : defaultDirectory)
        if (rawDir.includes("\0")) {
          return yield* new InvalidRequestError({
            field: "directory",
            message: "Directory path must not contain null bytes"
          })
        }
        return yield* effect.pipe(
          Effect.provideService(WorkspaceDirectory, WorkspaceDirectory.of({ directory: rawDir }))
        )
      })
    )
  )

const SSE_HEADERS = {
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff"
} as const

export const makePsionicRoutesLayer = (
  options: ServerFetchOptions = {},
  sharedWebController?: LoopbackWebServeController,
  revokedDeviceIds?: () => ReadonlySet<string>,
  onLogStreamFollow?: {
    readonly open: (
      sessionID: string,
      req: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<string | undefined>
    readonly close: (sessionID: string, viewerId: string) => Effect.Effect<void>
  }
) => {
  const defaultDirectory =
    options.defaultDirectory ?? (typeof process === "object" ? process.cwd() : "/")
  const deadlineMs = Math.max(50, options.shutdownDeadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS)
  const heartbeatMs = Math.max(25, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)

  const serverGroupLayer = HttpApiBuilder.group(PsionicApi, "server", (handlers) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      return handlers
        .handle("health", () => host.health())
        .handle("shutdown", () =>
          Effect.gen(function* () {
            yield* Effect.sleep(Duration.millis(10)).pipe(
              Effect.andThen(host.beginShutdown(deadlineMs)),
              withoutParentSpan,
              Effect.forkDetach
            )
            return {
              ok: true as const,
              shuttingDown: true as const,
              deadlineMs
            }
          })
        )
    })
  )

  const sessionGroupLayer = HttpApiBuilder.group(PsionicApi, "session", (handlers) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      return handlers
        .handle("list", (ctx) =>
          Effect.gen(function* () {
            const ws = yield* WorkspaceDirectory
            const explicitDir = ctx.query.directory?.trim()
            const includeCatalog =
              ctx.query.includeCatalog === "true" || ctx.query.includeCatalog === "1"
            const sessions = yield* host.listSessions({
              directory: explicitDir || (includeCatalog ? ws.directory : undefined),
              includeCatalog
            })
            return { sessions: [...sessions] }
          })
        )
        .handle("create", (ctx) =>
          Effect.gen(function* () {
            const ws = yield* WorkspaceDirectory
            return yield* host.createSession(ctx.payload, ws.directory)
          })
        )
        .handle("get", (ctx) => host.getSession(ctx.params.sessionID))
        .handle("remove", (ctx) => host.removeSession(ctx.params.sessionID))
        .handle("prompt", (ctx) => host.promptSession(ctx.params.sessionID, ctx.payload))
        .handle("abort", (ctx) => host.abortSession(ctx.params.sessionID, ctx.payload))
        .handle("respawn", (ctx) => host.respawnSession(ctx.params.sessionID))
        .handle("rewind", (ctx) => host.rewindSession(ctx.params.sessionID, ctx.payload))
        .handle("configure", (ctx) => host.configureSession(ctx.params.sessionID, ctx.payload))
        .handle("settleApproval", (ctx) =>
          host.settleApproval(ctx.params.sessionID, ctx.params.approvalID, ctx.payload)
        )
        .handle("background", (ctx) => host.backgroundSession(ctx.params.sessionID))
        .handle("listTasks", (ctx) =>
          host.listSessionTasks(ctx.params.sessionID, {
            taskID: ctx.query.taskID,
            maxBytes: ctx.query.maxBytes
          })
        )
        .handle("stopTask", (ctx) =>
          host.stopSessionTask(ctx.params.sessionID, ctx.params.taskID)
        )
        .handle("command", (ctx) =>
          host.executeSessionCommand(ctx.params.sessionID, ctx.payload)
        )
        .handle("snapshot", (ctx) => host.getSessionSnapshot(ctx.params.sessionID))
        .handleRaw("log", (ctx) =>
          Effect.gen(function* () {
            yield* host.getSession(ctx.params.sessionID)
            const follow = ctx.query.follow === "true" || ctx.query.follow === "1"
            const rawAfter = ctx.query.after
            if (rawAfter !== undefined && (!Number.isFinite(rawAfter) || rawAfter < 0)) {
              return yield* new InvalidRequestError({
                field: "after",
                message: "Query parameter 'after' must be a non-negative integer"
              })
            }
            const req = yield* HttpServerRequest.HttpServerRequest
            const viewerId =
              follow && onLogStreamFollow
                ? yield* onLogStreamFollow.open(ctx.params.sessionID, req)
                : undefined
            const entriesStream = Stream.unwrap(
              Effect.map(
                host.followSessionLog(ctx.params.sessionID, {
                  after: rawAfter,
                  follow,
                  limit: ctx.query.limit
                }),
                (s) =>
                  s.pipe(
                    Stream.map(
                      (entry) =>
                        `id: ${entry.seq}\nevent: ${entry.type}\ndata: ${JSON.stringify(entry)}\n\n`
                    )
                  )
              )
            )
            const withKeepaliveBase = follow
              ? entriesStream.pipe(
                  Stream.merge(
                    Stream.tick(Duration.millis(heartbeatMs)).pipe(
                      Stream.map(() => ": heartbeat\n\n")
                    ),
                    { haltStrategy: "left" }
                  )
                )
              : entriesStream
            const withKeepalive =
              viewerId && onLogStreamFollow
                ? withKeepaliveBase.pipe(
                    Stream.ensuring(onLogStreamFollow.close(ctx.params.sessionID, viewerId))
                  )
                : withKeepaliveBase

            return HttpServerResponse.stream(withKeepalive.pipe(Stream.encodeText), {
              contentType: "text/event-stream",
              headers: SSE_HEADERS
            })
          })
        )
    })
  )

  const eventGroupLayer = HttpApiBuilder.group(PsionicApi, "event", (handlers) =>
    Effect.gen(function* () {
      const feed = yield* EventFeed
      const host = yield* SessionHost
      return handlers.handleRaw("subscribe", (ctx) =>
        Effect.gen(function* () {
          const types = ctx.query.types
            ? ctx.query.types
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean)
            : undefined
          const nowMs = yield* Clock.currentTimeMillis
          const eventStream = Stream.unwrap(
            feed.subscribe(types).pipe(
              Effect.map((sub) => {
                const connectedEvent: PsionicServerEvent = {
                  id: `ev_${nowMs}_connected`,
                  type: "server.connected",
                  createdAt: nowMs,
                  data: {
                    stream: sub.id,
                    serverId: host.serverId,
                    version: host.version
                  }
                }
                const liveFrames = sub.events.pipe(
                  Stream.map(formatServerEventSseFrame),
                  Stream.catchTag("SubscriberOverflowError", (err) =>
                    Stream.make(formatSubscriberOverflowSseFrame(err))
                  )
                )
                return Stream.make(formatServerEventSseFrame(connectedEvent)).pipe(
                  Stream.concat(liveFrames)
                )
              })
            )
          )
          const heartbeat = Stream.tick(Duration.millis(heartbeatMs)).pipe(
            Stream.map(() => ": heartbeat\n\n")
          )
          return HttpServerResponse.stream(
            eventStream.pipe(
              Stream.merge(heartbeat, { haltStrategy: "left" }),
              Stream.encodeText
            ),
            {
              contentType: "text/event-stream",
              headers: SSE_HEADERS
            }
          )
        })
      )
    })
  )

  const feedLayer = makeEventFeedLayer({ capacity: options.subscriberCapacity })
  const hostLayer = makeSessionHostLayer(options).pipe(Layer.provideMerge(feedLayer))
  const handlersLayer = Layer.mergeAll(serverGroupLayer, sessionGroupLayer, eventGroupLayer).pipe(
    Layer.provide(hostLayer)
  )

  const webController =
    sharedWebController ?? createLoopbackWebServeController(options.token, options.webServe)

  return HttpApiBuilder.layer(PsionicApi).pipe(
    Layer.provide(handlersLayer),
    Layer.provide(makeServerAuthMiddlewareLayer(options.token, webController, revokedDeviceIds)),
    Layer.provide(makeDirectoryMiddlewareLayer(defaultDirectory)),
    Layer.provideMerge(hostLayer),
    Layer.provideMerge(
      HttpRouter.layer.pipe(
        Layer.provide(Layer.succeed(HttpRouter.RouterConfig, { maxParamLength: 512 }))
      )
    )
  )
}

async function maybeRewriteShorthandApiRequest(request: Request): Promise<Request> {
  const urlObj = new URL(request.url, "http://127.0.0.1")
  const p = urlObj.pathname
  if (
    p !== "/health" &&
    p !== "/shutdown" &&
    p !== "/event" &&
    p !== "/session" &&
    !p.startsWith("/session/")
  ) {
    return request
  }
  urlObj.pathname = `/api${p}`
  if (request.method === "GET" || request.method === "HEAD") {
    return new Request(urlObj.toString(), {
      method: request.method,
      headers: request.headers,
      signal: request.signal
    })
  }
  const buf = await request.arrayBuffer()
  return new Request(urlObj.toString(), {
    method: request.method,
    headers: request.headers,
    ...(buf.byteLength > 0 ? { body: new Uint8Array(buf) } : {}),
    signal: request.signal
  })
}

function authorizeWebRequestSync(
  request: Request,
  expectedToken: string | undefined,
  webController: LoopbackWebServeController,
  nowMs: number,
  revokedDeviceIds?: ReadonlySet<string>
): Response | null {
  const hostHeader = request.headers.get("host") ?? undefined
  const hostCheck = webController.enabled
    ? webController.validateRequestHost(hostHeader, request.url)
    : undefined
  if (hostCheck && !hostCheck.ok) {
    return new Response(
      JSON.stringify({
        _tag: "NonLoopbackForbiddenError",
        url: request.url,
        message: hostCheck.message
      }),
      { status: 403, headers: { "content-type": "application/json" } }
    )
  }

  if (!expectedToken) return null

  const authHeader = request.headers.get("authorization") ?? undefined
  if (authHeader !== undefined) {
    const principal = verifyServerBearerToken({
      authorizationHeaderOrToken: authHeader,
      masterSecret: expectedToken,
      nowMs,
      revokedDeviceIds
    })
    if (!principal.ok) {
      return new Response(
        JSON.stringify({
          _tag: "UnauthorizedServerError",
          message: "Valid Authorization bearer token is required"
        }),
        { status: 401, headers: { "content-type": "application/json" } }
      )
    }
    return null
  }

  if (webController.enabled && hostCheck && hostCheck.ok) {
    const cookieHeader = request.headers.get("cookie") ?? undefined
    if (!webController.verifySessionCookie(cookieHeader, nowMs)) {
      return new Response(
        JSON.stringify({
          _tag: "UnauthorizedServerError",
          message: "Valid Authorization bearer token or session cookie is required"
        }),
        { status: 401, headers: { "content-type": "application/json" } }
      )
    }
    if (isMutatingHttpMethod(request.method)) {
      const originCheck = webController.validateMutationOrigin(
        request.headers.get("origin") ?? undefined,
        hostCheck.authority,
        hostCheck.syntheticPortZero
      )
      if (!originCheck.ok) {
        return new Response(
          JSON.stringify({
            _tag: "NonLoopbackForbiddenError",
            url: request.url,
            message: originCheck.message
          }),
          { status: 403, headers: { "content-type": "application/json" } }
        )
      }
    }
    return null
  }

  return new Response(
    JSON.stringify({
      _tag: "UnauthorizedServerError",
      message: "Valid Authorization bearer token is required"
    }),
    { status: 401, headers: { "content-type": "application/json" } }
  )
}

export const makeWithContext = Effect.fn("ServerFetch.makeWithContext")(function* (
  options: ServerFetchOptions = {}
) {
  const defaultDirectory =
    options.defaultDirectory ?? (typeof process === "object" ? process.cwd() : "/")
  const heartbeatMs = Math.max(25, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)
  const webController = createLoopbackWebServeController(options.token, options.webServe)
  const mcpUpstreamProxy = options.mcpUpstreamProxy ?? new UpstreamMcpProxyRegistry()
  const pairingCoordinator =
    options.pairingCoordinator ??
    new HostPairingCoordinator({ stateDir: options.pairingStateDir })
  const ownsCatalog = options.externalCatalog === undefined
  const externalCatalog =
    options.externalCatalog ??
    new ExternalHarnessCatalog({
      homeDir: options.externalCatalogHomeDir,
      roots: options.externalCatalogRoots,
      defaultCwd: defaultDirectory,
      dbPath: options.externalCatalogDbPath ?? false
    })
  const previewCoordinator =
    options.previewCoordinator ?? new BrowserPreviewTunnelCoordinator()
  const forbiddenPreviewPorts = new Set<number>(options.forbiddenPreviewPorts ?? [])
  if (options.pairingPort && options.pairingPort > 0) {
    forbiddenPreviewPorts.add(options.pairingPort)
  }
  const scope = yield* Scope.Scope
  const memoMap = yield* Layer.makeMemoMap
  let pushWatcherRef: SessionPushWatcherHandle | undefined
  let viewerSeq = 0
  const routesLayer = makePsionicRoutesLayer(
    options,
    webController,
    () => pairingCoordinator.getRevokedDeviceIds(),
    {
      open: (sessionID, req) =>
        Effect.gen(function* () {
          if (!options.token || !pushWatcherRef) return undefined
          const nowMs = yield* Clock.currentTimeMillis
          const principal = verifyServerBearerToken({
            authorizationHeaderOrToken: req.headers["authorization"],
            masterSecret: options.token,
            nowMs,
            revokedDeviceIds: pairingCoordinator.getRevokedDeviceIds()
          })
          if (!principal.ok || principal.callerKind !== "paired_remote") {
            return undefined
          }
          viewerSeq += 1
          const viewerId = `${principal.deviceId}:${viewerSeq}`
          yield* pushWatcherRef.onMobileSessionViewOpened(sessionID, viewerId)
          return viewerId
        }),
      close: (sessionID, viewerId) =>
        pushWatcherRef
          ? pushWatcherRef.onMobileSessionViewClosed(sessionID, viewerId)
          : Effect.void
    }
  )
  const context = yield* Layer.buildWithMemoMap(
    routesLayer.pipe(Layer.provide(HttpServer.layerServices)),
    memoMap,
    scope
  ).pipe(withoutParentSpan)
  const router = Context.get(context, HttpRouter.HttpRouter)
  const host = Context.get(context, SessionHost)
  const feed = Context.get(context, EventFeed)
  const clientMcp = createMobileClientMcpBroker({
    feed,
    defaultTimeoutMs: options.clientMcpDefaultTimeoutMs
  })
  const pairingRouteConfig = {
    masterSecret: options.token,
    coordinator: pairingCoordinator,
    catalog: externalCatalog,
    previewCoordinator,
    getForbiddenPreviewPorts: () => forbiddenPreviewPorts,
    clientMcp,
    defaultPort: options.pairingPort,
    defaultDirectory,
    extraCandidateUrls: options.pairingCandidateUrls,
    pairingStateDir: options.pairingStateDir,
    uploadsRoot: options.uploadsRoot,
    driverCommandOverrides: options.driverCommandOverrides
  }
  const pushWatcher = yield* startSessionPushWatcher({
    host,
    feed,
    coordinator: pairingCoordinator,
    hostName: options.pushHostName,
    fetchImpl: options.pushFetchImpl,
    viewedClearGraceMs: options.pushViewedClearGraceMs,
    focusSuppressWindowMs: options.pushFocusSuppressWindowMs,
    getLastLocalActivityAtMs: options.getLastLocalActivityAtMs
  })
  pushWatcherRef = pushWatcher
  const shouldWatchCatalog =
    options.externalCatalogWatch ??
    (options.externalCatalogRoots !== undefined || options.externalCatalog !== undefined)
  if (shouldWatchCatalog) {
    externalCatalog.startWatching(feed)
  }
  yield* Scope.addFinalizer(
    scope,
    Effect.sync(() => {
      if (ownsCatalog) {
        externalCatalog.close()
      } else {
        externalCatalog.stopWatching()
      }
    })
  )

  const appEffect = Effect.gen(function* () {
    const publicMobileRes = yield* handlePublicMobileRoutesEffect(pairingRouteConfig)
    if (publicMobileRes !== null) {
      return publicMobileRes
    }

    const webRouteRes = yield* webController.handleWebRouteEffect
    if (webRouteRes !== null) {
      return webRouteRes
    }

    const req = yield* HttpServerRequest.HttpServerRequest
    const preAuthPathname = new URL(req.url, "http://127.0.0.1").pathname
    if (preAuthPathname === "/mcp/up" || preAuthPathname.startsWith("/mcp/up/")) {
      return yield* handleLoopbackMcpUpstreamProxyEffect(mcpUpstreamProxy)
    }

    const cors = getMobileCorsHeaders(req.headers["origin"])
    const isMobileCorsOrigin = Object.keys(cors).length > 0
    const hostCheck =
      webController.enabled && !isMobileCorsOrigin
        ? webController.validateRequestHost(req.headers["host"], req.url)
        : undefined
    if (hostCheck && !hostCheck.ok) {
      return HttpServerResponse.jsonUnsafe(
        {
          _tag: "NonLoopbackForbiddenError",
          url: req.url,
          message: hostCheck.message
        },
        { status: 403 }
      )
    }

    let callerKind: "local_owner" | "paired_remote" = "local_owner"
    let pairedPrincipal:
      | { readonly deviceId: string; readonly expiresAtMs: number }
      | undefined
    const reqNowMs = yield* Clock.currentTimeMillis
    if (options.token) {
      const nowMs = reqNowMs
      const authHeader = req.headers["authorization"]
      if (authHeader !== undefined) {
        const principal = verifyServerBearerToken({
          authorizationHeaderOrToken: authHeader,
          masterSecret: options.token,
          nowMs,
          revokedDeviceIds: pairingCoordinator.getRevokedDeviceIds()
        })
        if (!principal.ok) {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "UnauthorizedServerError",
              message: "Valid Authorization bearer token is required"
            },
            { status: 401, headers: cors }
          )
        }
        callerKind = principal.callerKind
        if (principal.callerKind === "paired_remote") {
          pairedPrincipal = {
            deviceId: principal.deviceId,
            expiresAtMs: principal.expiresAtMs
          }
        }
      } else if (webController.enabled && hostCheck && hostCheck.ok) {
        if (!webController.verifySessionCookie(req.headers["cookie"], nowMs)) {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "UnauthorizedServerError",
              message: "Valid Authorization bearer token or session cookie is required"
            },
            { status: 401 }
          )
        }
        if (isMutatingHttpMethod(req.method)) {
          const originCheck = webController.validateMutationOrigin(
            req.headers["origin"],
            hostCheck.authority,
            hostCheck.syntheticPortZero
          )
          if (!originCheck.ok) {
            return HttpServerResponse.jsonUnsafe(
              {
                _tag: "NonLoopbackForbiddenError",
                url: req.url,
                message: originCheck.message
              },
              { status: 403 }
            )
          }
        }
      } else {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "UnauthorizedServerError",
            message: "Valid Authorization bearer token is required"
          },
          { status: 401, headers: cors }
        )
      }
    }

    const authedMobileRes = yield* handleAuthenticatedMobileRoutesEffect(
      pairingRouteConfig,
      callerKind,
      pairedPrincipal
    )
    if (authedMobileRes !== null) {
      return authedMobileRes
    }

    const pathname = new URL(req.url, "http://127.0.0.1").pathname
    if (
      callerKind === "local_owner" &&
      req.headers["x-psionic-auto-wakeup"] !== "1" &&
      (req.headers["x-psionic-local-activity"] === "1" ||
        (isMutatingHttpMethod(req.method) &&
          (pathname === "/api/session" ||
            pathname.startsWith("/api/session/") ||
            pathname === "/session" ||
            pathname.startsWith("/session/"))))
    ) {
      pushWatcher.recordLocalActivity(reqNowMs)
    }
    if (pathname === "/mcp") {
      return yield* handleLoopbackMcpHttpEffect({
        defaultDirectory,
        heartbeatIntervalMs: heartbeatMs
      })
    }

    let routedRes = yield* router.asHttpEffect()
    if (pathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")) {
      const nowMs = yield* Clock.currentTimeMillis
      const proofHeaders = pairingCoordinator.createHealthProofHeaders({
        serverId: host.serverId,
        challengeHeader: req.headers["x-psionic-challenge"],
        nowMs
      })
      routedRes = HttpServerResponse.setHeaders(routedRes, proofHeaders)
    }
    return isMobileCorsOrigin ? HttpServerResponse.setHeaders(routedRes, cors) : routedRes
  })

  const coreHandler = appEffect.pipe(Effect.interruptible, HttpEffect.toWebHandlerWith(context))
  const isPublicMobileBootstrapRoute = (pathname: string, method: string): boolean => {
    if (method === "OPTIONS") return true
    if (pathname.startsWith("/auth/connect/") && (method === "GET" || method === "HEAD")) {
      return true
    }
    if ((pathname === "/api/pair/redeem" || pathname === "/pair/redeem") && method === "POST") {
      return true
    }
    if (/^\/(?:api\/)?session\/[^/]+\/file$/.test(pathname) && (method === "GET" || method === "HEAD")) {
      return true
    }
    if (
      (pathname === "/api/browser-tunnel" || pathname === "/browser-tunnel") &&
      (method === "GET" || method === "HEAD")
    ) {
      return true
    }
    if (pathname.startsWith("/_preview/")) {
      return true
    }
    return false
  }
  const handler = async (request: Request): Promise<Response> => {
    const reqUrl = new URL(request.url, "http://127.0.0.1")
    const pathname = reqUrl.pathname
    const previewMatch = parsePreviewRoutePath(pathname)
    if (previewMatch) {
      const targetCheck = validatePreviewTarget({
        port: previewMatch.port,
        path: `${previewMatch.subpath}${reqUrl.search}`,
        forbiddenPorts: forbiddenPreviewPorts
      })
      if (!targetCheck.ok) {
        return new Response(
          JSON.stringify({ _tag: "NonLoopbackForbiddenError", message: targetCheck.message }),
          {
            status: targetCheck.status,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
              "content-security-policy": PREVIEW_CSP_HEADER
            }
          }
        )
      }
      if (options.token) {
        const cookieOk = verifyPreviewPortCookie({
          cookieHeader: request.headers.get("cookie") ?? undefined,
          port: previewMatch.port,
          masterSecret: options.token,
          forbiddenPorts: forbiddenPreviewPorts
        })
        if (!cookieOk) {
          return new Response(
            JSON.stringify({
              _tag: "UnauthorizedServerError",
              message: "Valid preview session cookie is required"
            }),
            {
              status: 401,
              headers: {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "no-store",
                "content-security-policy": PREVIEW_CSP_HEADER
              }
            }
          )
        }
      }
      return await proxyLoopbackPreviewHttp(request, {
        port: previewMatch.port,
        subpath: previewMatch.subpath,
        search: reqUrl.search,
        forbiddenPorts: forbiddenPreviewPorts
      })
    }

    if (
      options.fallbackWebHandler &&
      pathname !== "/" &&
      pathname !== "/favicon.ico" &&
      pathname !== "/auth/session" &&
      pathname !== "/mcp" &&
      pathname !== "/mcp/up" &&
      !pathname.startsWith("/mcp/up/") &&
      !isPublicMobileBootstrapRoute(pathname, request.method)
    ) {
      const authReject = authorizeWebRequestSync(
        request,
        options.token,
        webController,
        Date.now(),
        pairingCoordinator.getRevokedDeviceIds()
      )
      if (authReject !== null) return authReject
      const custom = await options.fallbackWebHandler(request)
      if (custom !== null) return custom
    }
    const normalizedReq = await maybeRewriteShorthandApiRequest(request)
    return coreHandler(normalizedReq)
  }

  const handleUpgrade = (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): boolean =>
    handlePreviewWebSocketUpgrade(req, clientSocket, head, {
      masterSecret: options.token,
      getForbiddenPorts: () => forbiddenPreviewPorts
    })

  const registerForbiddenPreviewPort = (port: number): void => {
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      forbiddenPreviewPorts.add(port)
    }
  }

  return {
    handler,
    handleUpgrade,
    registerForbiddenPreviewPort,
    context,
    host,
    feed,
    pushWatcher,
    mcpUpstreamProxy,
    clientMcp
  } satisfies ServerFetchHandle
})

export const make = (
  options: ServerFetchOptions = {}
): Effect.Effect<(request: Request) => Promise<Response>, never, Scope.Scope> =>
  makeWithContext(options).pipe(Effect.map((built) => built.handler))

export const ServerFetch = {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  makeServerAuthMiddlewareLayer,
  makeDirectoryMiddlewareLayer,
  makePsionicRoutesLayer,
  makeWithContext,
  make
} as const
