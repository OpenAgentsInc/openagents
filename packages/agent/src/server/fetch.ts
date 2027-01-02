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
import fs from "node:fs"
import type http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import { withoutParentSpan } from "@openagentsinc/shared/effect"
import { readAgentEnvString } from "../agentEnvConfig.ts"
import {
  asSessionCatalogWithSearch,
  type SessionCatalogServiceShape
} from "../psionic-engine/sqlite/index.ts"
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
import { makePsionicEngineSessionDriver } from "./defaultDriver.ts"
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
import { resolveCatalogNativeDriverSpec } from "./drivers/index.ts"
import {
  getMobileCorsHeaders,
  handleAuthenticatedMobileRoutesEffect,
  handlePublicMobileRoutesEffect
} from "./mobilePairingRoutes.ts"
import { handleHandoffBundleRoutesEffect } from "./handoffBundleRoutes.ts"
import {
  HostPairingCoordinator,
  verifyServerBearerToken,
  type PairingCandidateUrl
} from "./pairingAuth.ts"
import {
  canonicalizeGatewayRequestTarget,
  isGatewayMcpPath
} from "./pairedGateway.ts"
import {
  startSessionPushWatcher,
  type SessionPushWatcherHandle
} from "./pushWatcher.ts"
import {
  createMobileClientMcpBroker,
  resolveSessionHostMobileCapabilityGrants,
  type MobileCapabilityGrant,
  type MobileClientMcpBroker
} from "./mobileClientMcp.ts"
import type { SetupAuthControlAdapter } from "../protocol/setupAuthSchemas.ts"
import {
  AuthSetupControlService,
  handleSetupAndAuthRoutesEffect,
  makeSetupAndAuthControlLayer,
  type AuthSetupControlServiceShape
} from "./authSetupRoutes.ts"
import {
  LocalModelQuickstartEngine,
  handleLocalModelsRoutesEffect,
  makeLocalModelsControlLayer,
  type LocalModelQuickstartEngineShape,
  type MakeLocalModelQuickstartEngineOptions
} from "./localModelsRoutes.ts"
import { SetupControlService, type SetupControlServiceShape } from "./setupRoutes.ts"
import { createDefaultFenixServerMount } from "./mobileWorkspaceFsRoutes.ts"
import type { FenixCowfsWorkspace } from "../fenix/fenixCowfs.ts"
import type { FenixNamespace } from "../fenix/fenixPolicy.ts"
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
  /** Optional reverse mobile client MCP timeout & opt-in capability grants (`#15047`, `#15127`). */
  readonly clientMcpDefaultTimeoutMs?: number | undefined
  readonly clientMcpGrants?: ReadonlyArray<MobileCapabilityGrant> | undefined
  readonly clientMcpDefaultVia?: ReadonlyArray<string> | undefined
  /** Optional SQLite session catalog for FTS5 snippet search & archive routes (`#15064`). */
  readonly sessionCatalog?: SessionCatalogServiceShape | undefined
  /** Optional host resource / memory pressure telemetry callback (`#15068`). */
  readonly getHostResources?: (() => Promise<Record<string, unknown>>) | undefined
  /** Optional scheduled-tasks callbacks (`#15068`). */
  readonly listScheduledTasks?: (() => Promise<ReadonlyArray<Record<string, unknown>>>) | undefined
  readonly toggleScheduledTask?:
    | ((id: string, body: Record<string, unknown>) => Promise<Record<string, unknown> | null>)
    | undefined
  readonly runScheduledTask?:
    | ((id: string) => Promise<Record<string, unknown> | null>)
    | undefined
  readonly approveScheduledTask?:
    | ((id: string, body: Record<string, unknown>) => Promise<Record<string, unknown> | null>)
    | undefined
  /** Optional injected cloud/BYOK auth adapter (`#15120`, `0` cloud bytes when omitted). */
  readonly setupAuthAdapter?: SetupAuthControlAdapter | undefined
  /** Optional local-models quickstart & hardware override options (`#15121`). */
  readonly localModelsOptions?: MakeLocalModelQuickstartEngineOptions | undefined
  /** Optional Fenix `cowfs` workspace & Plan 9 capability namespace (`#15125`, default-mounted when omitted). */
  readonly fenixWorkspace?: FenixCowfsWorkspace | undefined
  readonly fenixNamespace?: FenixNamespace | undefined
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
  readonly setupService: SetupControlServiceShape
  readonly authService: AuthSetupControlServiceShape
  readonly localModelsEngine: LocalModelQuickstartEngineShape
  readonly fenixWorkspace: FenixCowfsWorkspace
  readonly fenixNamespace: FenixNamespace
  readonly hasPairedMobileDevices: () => boolean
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
            const rawAgentId = ctx.payload.agentId?.trim().toLowerCase()
            let createReq = ctx.payload
            if (
              rawAgentId &&
              rawAgentId !== "psionic-code" &&
              rawAgentId !== "psionic" &&
              !ctx.payload.driverKind
            ) {
              const normalizedHarness: ExternalHarnessName | undefined =
                rawAgentId === "antigravity" ||
                rawAgentId === "claude-code" ||
                rawAgentId === "codex" ||
                rawAgentId === "gemini-cli" ||
                rawAgentId === "opencode" ||
                rawAgentId === "hermes"
                  ? rawAgentId
                  : rawAgentId === "claude"
                    ? "claude-code"
                    : undefined
              if (normalizedHarness) {
                const spec = resolveCatalogNativeDriverSpec(normalizedHarness, {
                  commandOverrides: options.driverCommandOverrides
                })
                if (spec && spec.binaryInstalled) {
                  const rawModel = ctx.payload.model?.trim()
                  const isPsionicOnlyModel =
                    rawModel !== undefined &&
                    (rawModel === "psionic/zeratul" ||
                      rawModel === "local/pq4a" ||
                      rawModel.startsWith("psionic/") ||
                      rawModel.startsWith("local/"))
                  createReq = {
                    ...ctx.payload,
                    ...(isPsionicOnlyModel ? { model: undefined } : {}),
                    agentId: normalizedHarness,
                    driverKind: spec.driverKind,
                    driverMeta: {
                      ...(ctx.payload.driverMeta ?? {}),
                      sourceHarness: normalizedHarness,
                      command: spec.command,
                      ...(spec.args ? { args: [...spec.args] } : {})
                    }
                  }
                }
              }
            }
            return yield* host.createSession(createReq, ws.directory)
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
    !p.startsWith("/session/") &&
    p !== "/git/branches" &&
    p !== "/host/resources" &&
    p !== "/scheduled-tasks" &&
    !p.startsWith("/scheduled-tasks/")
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
  let clientMcpRef: MobileClientMcpBroker | undefined
  let viewerSeq = 0
  const effectiveRoutesOptions: ServerFetchOptions =
    options.driver !== undefined
      ? options
      : {
          ...options,
          driver: makePsionicEngineSessionDriver({
            clientMcp: () => clientMcpRef,
            hasPairedMobileDevices: () => pairingCoordinator.listPairedDevices().length > 0
          })
        }
  const routesLayer = makePsionicRoutesLayer(
    effectiveRoutesOptions,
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
  let notifySetupUpdatedRef: (() => Effect.Effect<void>) | undefined
  const resolvedControlHomeDir =
    options.localModelsOptions?.homeDir ?? options.externalCatalogHomeDir
  const localModelsLayer = makeLocalModelsControlLayer({
    ...(resolvedControlHomeDir !== undefined ? { homeDir: resolvedControlHomeDir } : {}),
    ...options.localModelsOptions,
    onSetupUpdatedHook: () =>
      notifySetupUpdatedRef ? notifySetupUpdatedRef() : Effect.void
  })
  const setupAndAuthLayer = makeSetupAndAuthControlLayer({
    setupAuthAdapter: options.setupAuthAdapter,
    ...(resolvedControlHomeDir !== undefined ? { homeDir: resolvedControlHomeDir } : {}),
    externalCatalog
  })
  const controlPlanesCtx = yield* Layer.buildWithMemoMap(
    setupAndAuthLayer.pipe(
      Layer.provideMerge(localModelsLayer),
      Layer.provide(Layer.succeed(EventFeed, feed))
    ),
    memoMap,
    scope
  ).pipe(withoutParentSpan)
  const setupService = Context.get(controlPlanesCtx, SetupControlService)
  const authService = Context.get(controlPlanesCtx, AuthSetupControlService)
  const localModelsEngine = Context.get(controlPlanesCtx, LocalModelQuickstartEngine)
  notifySetupUpdatedRef = () => setupService.emitSetupUpdated().pipe(Effect.asVoid, Effect.ignore)
  const fullWebContext = Context.merge(context, controlPlanesCtx)
  const clientMcp = createMobileClientMcpBroker({
    feed,
    defaultTimeoutMs: options.clientMcpDefaultTimeoutMs,
    grants:
      options.clientMcpGrants ??
      resolveSessionHostMobileCapabilityGrants(readAgentEnvString("OA_MOBILE_CLIENT_MCP_GRANTS")),
    defaultVia: options.clientMcpDefaultVia
  })
  clientMcpRef = clientMcp
  const feedSub = yield* feed.subscribe()
  yield* Effect.forkIn(
    feedSub.events.pipe(
      Stream.catchTag("SubscriberOverflowError", () => Stream.empty),
      Stream.runForEach((ev) =>
        Effect.sync(() => {
          if (ev.type === "session.removed") {
            const removedId =
              ev.sessionID ??
              (typeof (ev.data as { sessionID?: unknown } | undefined)?.sessionID === "string"
                ? (ev.data as { sessionID: string }).sessionID
                : undefined)
            if (removedId) {
              clientMcp.cancelSessionPending(removedId)
            }
          }
        })
      )
    ),
    scope
  )
  const defaultFenix =
    options.fenixWorkspace && options.fenixNamespace
      ? { workspace: options.fenixWorkspace, namespace: options.fenixNamespace }
      : createDefaultFenixServerMount()
  const fenixWorkspace = options.fenixWorkspace ?? defaultFenix.workspace
  const fenixNamespace = options.fenixNamespace ?? defaultFenix.namespace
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
    fenixWorkspace,
    fenixNamespace,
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
    const cors = getMobileCorsHeaders(req.headers["origin"])
    const isMobileCorsOrigin = Object.keys(cors).length > 0
    const canonReq = canonicalizeGatewayRequestTarget(req.url)
    if (!canonReq.ok) {
      return HttpServerResponse.jsonUnsafe(
        {
          _tag: "InvalidRequestError",
          message: canonReq.message
        },
        { status: 400, headers: cors }
      )
    }
    const preAuthPathname = canonReq.pathname
    const isRemoteGateway =
      req.headers["x-psionic-remote-gateway"] === "1" ||
      req.headers["x-psionic-gateway-port"] !== undefined
    if (isRemoteGateway && isGatewayMcpPath(canonReq.pathname, canonReq.decodedPathname)) {
      return HttpServerResponse.jsonUnsafe(
        {
          _tag: "NonLoopbackForbiddenError",
          url: req.url,
          message: "Loopback MCP endpoints (/mcp, /mcp/up/*) are forbidden on network gateways"
        },
        { status: 403, headers: cors }
      )
    }
    if (preAuthPathname === "/mcp/up" || preAuthPathname.startsWith("/mcp/up/")) {
      return yield* handleLoopbackMcpUpstreamProxyEffect(mcpUpstreamProxy)
    }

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
    const healthProofHeaders =
      preAuthPathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")
        ? pairingCoordinator.createHealthProofHeaders({
            serverId: host.serverId,
            challengeHeader: req.headers["x-psionic-challenge"],
            nowMs: reqNowMs
          })
        : undefined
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
            { status: 401, headers: { ...cors, ...healthProofHeaders } }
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
            { status: 401, headers: { ...healthProofHeaders } }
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
          { status: 401, headers: { ...cors, ...healthProofHeaders } }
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

    const pathname = canonReq.pathname
    const urlObj = new URL(`${canonReq.pathname}${canonReq.search}`, "http://127.0.0.1")

    const setupGuard = {
      pathname,
      callerKind,
      expectedToken: options.token,
      webController,
      revokedDeviceIds: () => pairingCoordinator.getRevokedDeviceIds(),
      corsHeaders: cors
    }
    const setupOrAuthRes = yield* handleSetupAndAuthRoutesEffect(setupGuard)
    if (setupOrAuthRes !== null) return setupOrAuthRes

    const localModelsRes = yield* handleLocalModelsRoutesEffect({
      ...setupGuard,
      heartbeatIntervalMs: heartbeatMs
    })
    if (localModelsRes !== null) return localModelsRes

    // `/api/capabilities` — mobile host capabilities probe (parity with desktop bridge `routes.ts`).
    if (pathname === "/api/capabilities" && req.method === "GET") {
      const homeDir = os.homedir()
      const readCodexDefaultModel = (): string | null => {
        try {
          const toml = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8")
          const m = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(toml)
          return m?.[1]?.trim() || null
        } catch {
          return null
        }
      }
      const readOpenCodeDefaultModel = (): string => {
        try {
          const raw = fs.readFileSync(
            path.join(homeDir, ".config", "opencode", "opencode.json"),
            "utf8"
          )
          const parsed = JSON.parse(raw) as Record<string, unknown>
          const configured = typeof parsed["model"] === "string" ? parsed["model"].trim() : ""
          // Deprecated `cursor/*` proxy models fail with `cursor_stream_error`; fall back to a
          // working multimodal OpenCode model instead of advertising a broken default.
          if (configured && !configured.startsWith("cursor/")) {
            return configured
          }
        } catch {
          // ignore missing/invalid config
        }
        return "opencode/deepseek-v4.1-flash-free"
      }
      const readHermesDefaultModel = (): string | null => {
        try {
          const yaml = fs.readFileSync(path.join(homeDir, ".hermes", "config.yaml"), "utf8")
          const m = /^model:\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+default:\s*["']?([^"'\n#]+)["']?/m.exec(
            yaml
          )
          return m?.[1]?.trim() || null
        } catch {
          return null
        }
      }

      const codexDefaultModel = readCodexDefaultModel()
      const codexModels: ReadonlyArray<{ readonly id: string; readonly label: string }> =
        codexDefaultModel
          ? [{ id: codexDefaultModel, label: codexDefaultModel }]
          : []
      const openCodeDefaultModel = readOpenCodeDefaultModel()
      const openCodeModels: Array<{ readonly id: string; readonly label: string }> = [
        { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash" },
        { id: "opencode/big-pickle", label: "Big Pickle" }
      ]
      if (!openCodeModels.some((m) => m.id === openCodeDefaultModel)) {
        openCodeModels.unshift({ id: openCodeDefaultModel, label: openCodeDefaultModel })
      }
      const hermesDefaultModel = readHermesDefaultModel()
      const hermesModels: ReadonlyArray<{ readonly id: string; readonly label: string }> =
        hermesDefaultModel
          ? [{ id: hermesDefaultModel, label: hermesDefaultModel }]
          : []

      const harnessDefs: ReadonlyArray<{
        readonly id: ExternalHarnessName
        readonly name: string
        readonly defaultModel: string | null
        readonly models: ReadonlyArray<{ readonly id: string; readonly label: string }>
        readonly supportsEffort: boolean
      }> = [
        {
          id: "psionic-code",
          name: "Psionic Code",
          defaultModel: "psionic/zeratul",
          models: [
            { id: "psionic/zeratul", label: "Zeratul (Local)" },
            { id: "local/pq4a", label: "PQ4A (Local)" }
          ],
          supportsEffort: true
        },
        {
          id: "antigravity",
          name: "Antigravity",
          defaultModel: "gemini-4-neon-medium",
          models: [
            { id: "gemini-4-neon-medium", label: "Gemini 4 Neon" },
            { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon" },
            { id: "gemini-helium-medium", label: "Gemini Helium" },
            { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" }
          ],
          supportsEffort: true
        },
        {
          id: "claude-code",
          name: "Claude Code",
          defaultModel: "claude-sonnet-4-6",
          models: [
            { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
            { id: "claude-opus-4-6", label: "Claude Opus 4.6" }
          ],
          supportsEffort: true
        },
        {
          id: "codex",
          name: "Codex",
          defaultModel: codexDefaultModel,
          models: codexModels,
          supportsEffort: true
        },
        {
          id: "gemini-cli",
          name: "Gemini CLI",
          defaultModel: "gemini-2.5-pro",
          models: [{ id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" }],
          supportsEffort: true
        },
        {
          id: "opencode",
          name: "OpenCode",
          defaultModel: openCodeDefaultModel,
          models: openCodeModels,
          supportsEffort: false
        },
        {
          id: "hermes",
          name: "Hermes",
          defaultModel: hermesDefaultModel,
          models: hermesModels,
          supportsEffort: false
        }
      ]
      const agents = harnessDefs.map((def) => {
        if (def.id === "psionic-code") {
          return {
            id: def.id,
            name: def.name,
            installed: true,
            ready: true,
            version: null,
            defaultModel: def.defaultModel,
            models: def.models,
            supportsEffort: def.supportsEffort,
            statusDetail: "Ready"
          }
        }
        const spec = resolveCatalogNativeDriverSpec(def.id, {
          commandOverrides: options.driverCommandOverrides
        })
        const installed = spec?.binaryInstalled ?? false
        return {
          id: def.id,
          name: def.name,
          installed,
          ready: installed,
          version: null,
          defaultModel: installed ? def.defaultModel : null,
          models: installed ? def.models : ([] as ReadonlyArray<{ id: string; label: string }>),
          supportsEffort: def.supportsEffort,
          statusDetail: installed
            ? "Ready"
            : `${spec?.command ?? def.id} CLI not installed on this computer`
        }
      })
      const models = agents.flatMap((a) =>
        a.ready
          ? a.models.map((m) => ({
              id: m.id,
              label: m.label,
              provider: a.id
            }))
          : []
      )
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          hostKind: "psionic-code",
          ...(options.pushHostName ? { hostName: options.pushHostName } : {}),
          defaultModel: "psionic/zeratul",
          models,
          agents
        },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    // Exact-order authenticated mobile & workbench routes BEFORE `/api/session/:sessionID` router.
    if (/^\/(?:api\/)?host\/resources$/.test(pathname) && req.method === "GET") {
      if (options.getHostResources) {
        const payload = yield* Effect.tryPromise({
          try: () => options.getHostResources!(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.match({
            onSuccess: (data) => ({ ok: true as const, ...data }),
            onFailure: (message) => ({ ok: false as const, error: message })
          })
        )
        return HttpServerResponse.jsonUnsafe(payload, {
          status: payload.ok ? 200 : 500,
          headers: { "cache-control": "no-store", ...cors }
        })
      }
      return HttpServerResponse.jsonUnsafe(
        { ok: true, level: "NORMAL" },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    if (/^\/(?:api\/)?scheduled-tasks$/.test(pathname) && req.method === "GET") {
      if (options.listScheduledTasks) {
        const res = yield* Effect.tryPromise({
          try: () => options.listScheduledTasks!(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.match({
            onSuccess: (tasks) => ({ ok: true as const, tasks: [...tasks] }),
            onFailure: (message) => ({ ok: false as const, error: message })
          })
        )
        return HttpServerResponse.jsonUnsafe(res, {
          status: res.ok ? 200 : 500,
          headers: { "cache-control": "no-store", ...cors }
        })
      }
      return HttpServerResponse.jsonUnsafe(
        { ok: true, tasks: [] },
        { status: 200, headers: { "cache-control": "no-store", ...cors } }
      )
    }

    const scheduledActionMatch = /^\/(?:api\/)?scheduled-tasks\/([^/]+)\/(toggle|run|approve)$/.exec(
      pathname
    )
    if (scheduledActionMatch && req.method === "POST") {
      const taskId = decodeURIComponent(scheduledActionMatch[1]!)
      const action = scheduledActionMatch[2]! as "toggle" | "run" | "approve"
      const body = yield* req.arrayBuffer.pipe(
        Effect.map((buf) => {
          if (buf.byteLength === 0) return {} as Record<string, unknown>
          try {
            const parsed: unknown = JSON.parse(new TextDecoder().decode(buf))
            return parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : ({} as Record<string, unknown>)
          } catch {
            return {} as Record<string, unknown>
          }
        }),
        Effect.orElseSucceed(() => ({} as Record<string, unknown>))
      )
      const fn =
        action === "toggle"
          ? options.toggleScheduledTask
          : action === "run"
            ? options.runScheduledTask
            : options.approveScheduledTask
      if (!fn) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Scheduled task handler not configured" },
          { status: 404, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const outcome = yield* Effect.tryPromise({
        try: () => (action === "run" ? (fn as (id: string) => Promise<Record<string, unknown> | null>)(taskId) : fn(taskId, body)),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.match({
          onSuccess: (data) => (data === null ? { status: 404 as const, body: { ok: false, error: "Scheduled task not found" } } : { status: 200 as const, body: { ok: true, ...data } }),
          onFailure: (message) => ({ status: 500 as const, body: { ok: false, error: message } })
        })
      )
      return HttpServerResponse.jsonUnsafe(outcome.body, {
        status: outcome.status,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    if (/^\/(?:api\/)?session\/search$/.test(pathname) && req.method === "GET") {
      const query = urlObj.searchParams.get("q") ?? urlObj.searchParams.get("query") ?? ""
      const cwd = urlObj.searchParams.get("cwd")?.trim() || undefined
      const tag = urlObj.searchParams.get("tag")?.trim() || undefined
      const rawLimit = urlObj.searchParams.get("limit")?.trim()
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 25
      const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, 200) : 25
      const includeArchived =
        urlObj.searchParams.get("includeArchived") === "true" ||
        urlObj.searchParams.get("includeArchived") === "1"
      const includeSubagents =
        urlObj.searchParams.get("includeSubagents") === "true" ||
        urlObj.searchParams.get("includeSubagents") === "1"
      if (!options.sessionCatalog) {
        return HttpServerResponse.jsonUnsafe(
          { ok: true, query, normalizedFtsQuery: query.trim(), elapsedMs: 0, hits: [] },
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const catalogWithSearch = asSessionCatalogWithSearch(options.sessionCatalog)
      const searchOutcome = yield* catalogWithSearch
        .searchSessionsWithSnippets({
          query,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(tag !== undefined ? { tag } : {}),
          limit,
          includeArchived,
          includeSubagents
        })
        .pipe(
          Effect.match({
            onSuccess: (result) => ({ status: 200 as const, body: { ok: true, ...result } }),
            onFailure: (err) => ({
              status: 500 as const,
              body: { ok: false, error: err instanceof Error ? err.message : String(err) }
            })
          })
        )
      return HttpServerResponse.jsonUnsafe(searchOutcome.body, {
        status: searchOutcome.status,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    if (/^\/(?:api\/)?session\/archive\/bulk$/.test(pathname) && req.method === "POST") {
      const body = yield* req.arrayBuffer.pipe(
        Effect.map((buf) => {
          if (buf.byteLength === 0) return {} as Record<string, unknown>
          try {
            const parsed: unknown = JSON.parse(new TextDecoder().decode(buf))
            return parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : ({} as Record<string, unknown>)
          } catch {
            return {} as Record<string, unknown>
          }
        }),
        Effect.orElseSucceed(() => ({} as Record<string, unknown>))
      )
      const rawIds = Array.isArray(body["ids"])
        ? body["ids"]
        : Array.isArray(body["sessionIds"])
          ? body["sessionIds"]
          : undefined
      if (!rawIds || !rawIds.every((v) => typeof v === "string" && v.trim().length > 0)) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "ids",
            message: "Body field 'ids' (or 'sessionIds') must be an array of non-empty strings"
          },
          { status: 400, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const archived = typeof body["archived"] === "boolean" ? body["archived"] : true
      if (!options.sessionCatalog) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Session catalog not configured" },
          { status: 503, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const catalogWithSearch = asSessionCatalogWithSearch(options.sessionCatalog)
      const bulkOutcome = yield* catalogWithSearch
        .bulkSetArchived(rawIds as ReadonlyArray<string>, archived)
        .pipe(
          Effect.match({
            onSuccess: (updated) => ({ status: 200 as const, body: { ok: true, updated, archived } }),
            onFailure: (err) => ({
              status: 500 as const,
              body: { ok: false, error: err instanceof Error ? err.message : String(err) }
            })
          })
        )
      return HttpServerResponse.jsonUnsafe(bulkOutcome.body, {
        status: bulkOutcome.status,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    const handoffRouteRes = yield* handleHandoffBundleRoutesEffect({
      pathname,
      defaultDirectory,
      corsHeaders: cors
    })
    if (handoffRouteRes !== null) {
      return handoffRouteRes
    }

    const sessionArchiveMatch = /^\/(?:api\/)?session\/([^/]+)\/archive$/.exec(pathname)
    if (sessionArchiveMatch && req.method === "POST") {
      const sessionId = decodeURIComponent(sessionArchiveMatch[1]!)
      const body = yield* req.arrayBuffer.pipe(
        Effect.map((buf) => {
          if (buf.byteLength === 0) return {} as Record<string, unknown>
          try {
            const parsed: unknown = JSON.parse(new TextDecoder().decode(buf))
            return parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : ({} as Record<string, unknown>)
          } catch {
            return {} as Record<string, unknown>
          }
        }),
        Effect.orElseSucceed(() => ({} as Record<string, unknown>))
      )
      const archived = typeof body["archived"] === "boolean" ? body["archived"] : true
      if (!options.sessionCatalog) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Session catalog not configured" },
          { status: 503, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const catalogWithSearch = asSessionCatalogWithSearch(options.sessionCatalog)
      const archiveOutcome = yield* catalogWithSearch.setArchived(sessionId, archived).pipe(
        Effect.match({
          onSuccess: (updated) => ({
            status: 200 as const,
            body: { ok: true, sessionId, archived, updated }
          }),
          onFailure: (err) => ({
            status: 500 as const,
            body: { ok: false, error: err instanceof Error ? err.message : String(err) }
          })
        })
      )
      return HttpServerResponse.jsonUnsafe(archiveOutcome.body, {
        status: archiveOutcome.status,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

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
    if (isGatewayMcpPath(pathname, canonReq.decodedPathname)) {
      if (isRemoteGateway || callerKind !== "local_owner") {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "NonLoopbackForbiddenError",
            url: req.url,
            message: "Inbound /mcp endpoint is strictly restricted to local loopback owners"
          },
          { status: 403, headers: cors }
        )
      }
      return yield* handleLoopbackMcpHttpEffect({
        defaultDirectory,
        heartbeatIntervalMs: heartbeatMs,
        clientMcp,
        hasPairedMobileDevices: () => pairingCoordinator.listPairedDevices().length > 0
      })
    }

    let routedRes = yield* router.asHttpEffect()
    if (healthProofHeaders !== undefined) {
      routedRes = HttpServerResponse.setHeaders(routedRes, healthProofHeaders)
    }
    return isMobileCorsOrigin ? HttpServerResponse.setHeaders(routedRes, cors) : routedRes
  })

  const coreHandler = appEffect.pipe(Effect.interruptible, HttpEffect.toWebHandlerWith(fullWebContext))
  const isPublicMobileBootstrapRoute = (pathname: string, method: string, request: Request): boolean => {
    if (method === "OPTIONS") return true
    if (
      (pathname === "/api/health" || pathname === "/health") &&
      (method === "GET" || method === "HEAD") &&
      Boolean(request.headers.get("x-psionic-challenge")?.trim()) &&
      !request.headers.get("authorization")
    ) {
      return true
    }
    if (pathname.startsWith("/auth/connect/") && (method === "GET" || method === "HEAD")) {
      return true
    }
    if (pathname === "/auth/tailnet-status" && (method === "GET" || method === "HEAD")) {
      return true
    }
    if (pathname === "/auth/tailnet-pair" && method === "POST") {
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
    const canonOuter = canonicalizeGatewayRequestTarget(request.url)
    if (!canonOuter.ok) {
      return new Response(
        JSON.stringify({ _tag: "InvalidRequestError", message: canonOuter.message }),
        {
          status: 400,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
        }
      )
    }
    const pathname = canonOuter.pathname
    const isRemoteGatewayOuter =
      request.headers.get("x-psionic-remote-gateway") === "1" ||
      request.headers.get("x-psionic-gateway-port") !== null
    if (isRemoteGatewayOuter && isGatewayMcpPath(canonOuter.pathname, canonOuter.decodedPathname)) {
      return new Response(
        JSON.stringify({
          _tag: "NonLoopbackForbiddenError",
          url: request.url,
          message: "Loopback MCP endpoints (/mcp, /mcp/up/*) are forbidden on network gateways"
        }),
        {
          status: 403,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
        }
      )
    }
    const previewMatch =
      parsePreviewRoutePath(canonOuter.pathname) ??
      parsePreviewRoutePath(canonOuter.decodedPathname)
    if (previewMatch) {
      const targetCheck = validatePreviewTarget({
        port: previewMatch.port,
        path: `${previewMatch.subpath}${canonOuter.search}`,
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
        search: canonOuter.search,
        forbiddenPorts: forbiddenPreviewPorts
      })
    }

    const upperMethod = request.method.toUpperCase()
    const isPublicWebServeAsset =
      webController.enabled &&
      (upperMethod === "GET" || upperMethod === "HEAD") &&
      (pathname === "/assets/setup.css" || pathname === "/assets/setup.js")
    if (
      options.fallbackWebHandler &&
      pathname !== "/" &&
      pathname !== "/favicon.ico" &&
      pathname !== "/auth/session" &&
      !isPublicWebServeAsset &&
      pathname !== "/mcp" &&
      pathname !== "/mcp/up" &&
      !pathname.startsWith("/mcp/up/") &&
      !isPublicMobileBootstrapRoute(pathname, upperMethod, request)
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
    clientMcp,
    setupService,
    authService,
    localModelsEngine,
    fenixWorkspace,
    fenixNamespace,
    hasPairedMobileDevices: () => pairingCoordinator.listPairedDevices().length > 0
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
