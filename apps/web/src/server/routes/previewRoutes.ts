/**
 * Tenant-scoped Live App Preview, Local Preview Tunnel, and `html_render` HTTP API routes.
 *
 * Security invariants:
 *  - Every route declares explicit `RouteAuthScope` (`authenticated`) via `routeAuth.ts`.
 *  - Strict tenant ownership checks match `workspaceProxyRoutes.ts`:
 *    - Cloud sandbox sessions require conversation ownership or verified team membership.
 *    - Desktop workstation preview tunnels are strictly host-owner-only.
 *  - All navigation & tunnel URLs enforce loopback-only & non-control-port SSRF blocking.
 *  - Published `html_render` documents are served with strict default-deny CSP headers.
 */
import { Effect, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  buildHtmlRenderCsp,
  formatHtmlRenderBlock,
  PreviewError,
  type PreviewActionRequest,
  type PreviewErrorCode,
  type PreviewViewport
} from "@openagentsinc/shared/preview.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"
import { Auth, AuthError, resolvePrincipalSessionId } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { PreviewService, type PreviewRoutingContext } from "../PreviewService.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { WorkspaceService } from "../WorkspaceService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_SERVERS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/preview/servers",
  authScope: "authenticated",
  summary: "Discover listening dev-server ports across cloud sandbox, desktop workstation, or local dev"
}

const ROUTE_LIST_SESSIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/preview/sessions",
  authScope: "authenticated",
  summary: "List live preview sessions for an authorized workspace session"
}

const ROUTE_OPEN_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/preview/sessions",
  authScope: "authenticated",
  summary: "Open a new live app preview session with loopback SSRF & control-port guards"
}

const ROUTE_GET_SESSION: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/preview/sessions/:previewId",
  authScope: "authenticated",
  summary: "Fetch current preview session state, frame snapshot, console logs, and network logs"
}

const ROUTE_STREAM_SESSION: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/preview/sessions/:previewId/stream",
  authScope: "authenticated",
  summary: "Stream live preview frames, agent cursor updates, and control handoff state over SSE"
}

const ROUTE_ACTION_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/preview/sessions/:previewId/action",
  authScope: "authenticated",
  summary: "Dispatch preview navigate/click/type/viewport/pick/screenshot/control handoff action"
}

const ROUTE_CLOSE_SESSION: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/preview/sessions/:previewId",
  authScope: "authenticated",
  summary: "Close a live app preview session and release browser resources"
}

const ROUTE_TUNNEL_PROXY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/preview/tunnel",
  authScope: "authenticated",
  summary: "Proxy a bounded HTTP request over the loopback-only preview tunnel"
}

const ROUTE_HTML_RENDER_CREATE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/preview/html-render",
  authScope: "authenticated",
  summary: "Validate, verify, and publish a strict-CSP monochrome inline html_render visual reply"
}

const ROUTE_HTML_RENDER_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/preview/html-render/:renderId",
  authScope: "authenticated",
  summary: "Retrieve a tenant-owned html_render visual reply artifact with strict CSP headers"
}

export const PREVIEW_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_SERVERS,
  ROUTE_LIST_SESSIONS,
  ROUTE_OPEN_SESSION,
  ROUTE_GET_SESSION,
  ROUTE_STREAM_SESSION,
  ROUTE_ACTION_SESSION,
  ROUTE_CLOSE_SESSION,
  ROUTE_TUNNEL_PROXY,
  ROUTE_HTML_RENDER_CREATE,
  ROUTE_HTML_RENDER_GET
]

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const
const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no"
} as const

const encoder = new TextEncoder()

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const jsonOk = (body: unknown, extraHeaders?: Record<string, string>) =>
  HttpServerResponse.jsonUnsafe(body, {
    status: 200,
    headers: { ...NO_STORE_HEADERS, ...(extraHeaders ?? {}) }
  })

const jsonErr = (
  status: number,
  message: string,
  code: PreviewErrorCode
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.succeed(
    HttpServerResponse.jsonUnsafe(
      { error: message, code },
      { status, headers: NO_STORE_HEADERS }
    )
  )

const readJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, PreviewError> =>
  req.json.pipe(
    Effect.flatMap((raw) =>
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? Effect.succeed(raw as Record<string, unknown>)
        : Effect.fail(new PreviewError("Expected a JSON object request body.", 400, "invalid_url"))
    ),
    Effect.catch(() =>
      Effect.fail(new PreviewError("Request body must be valid JSON.", 400, "invalid_url"))
    )
  )

const mapPreviewRouteError = (err: unknown) => {
  if (err instanceof AuthError) {
    return jsonErr(err.status, err.message, "forbidden")
  }
  if (err instanceof PreviewError) {
    return jsonErr(err.status, err.message, err.code)
  }
  if (err instanceof EventStoreError) {
    return jsonErr(err.status, err.message, "upstream_error")
  }
  return Effect.logError(`preview_routes.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(jsonErr(500, "Preview request failed", "upstream_error"))
  )
}

export const PreviewRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const store = yield* SessionEventStore
    const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
    const syncTokens =
      syncTokensOpt._tag === "Some" ? syncTokensOpt.value : SyncTokenService.makeEphemeral()
    const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
    const teamProjectStore =
      teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null
    const projectWorkspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
    const projectWorkspaceStore =
      projectWorkspaceStoreOpt._tag === "Some" ? projectWorkspaceStoreOpt.value : null
    const sessionHubOpt = yield* Effect.serviceOption(SessionHub)
    const sessionHub = sessionHubOpt._tag === "Some" ? sessionHubOpt.value : null
    const backendOpt = yield* Effect.serviceOption(WorkerBackend)
    const backend = backendOpt._tag === "Some" ? backendOpt.value : null
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const desktopHub = desktopHubOpt._tag === "Some" ? desktopHubOpt.value : null
    const workspaceOpt = yield* Effect.serviceOption(WorkspaceService)
    const defaultAllowedRootDir =
      workspaceOpt._tag === "Some" ? workspaceOpt.value.root : process.cwd()
    const previewServiceOpt = yield* Effect.serviceOption(PreviewService)
    const previewService =
      previewServiceOpt._tag === "Some"
        ? previewServiceOpt.value
        : PreviewService.make({
            ...(backend?.preview ? { remotePreview: backend.preview } : {}),
            ...(desktopHub ? { desktopHub } : {}),
            defaultAllowedRootDir
          })

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(toLowercaseHeaders(req.headers), req.method).pipe(
        Effect.flatMap((principal) => {
          const sid = resolvePrincipalSessionId(principal)
          if (principal.authMethod !== "dev_local" && syncTokens.isSessionRevoked(sid)) {
            return Effect.fail(new AuthError("Session has been revoked", 401))
          }
          return Effect.succeed(principal)
        })
      )

    const resolveRoutingContext = (
      req: HttpServerRequest.HttpServerRequest,
      rawSessionId: string
    ): Effect.Effect<PreviewRoutingContext, AuthError | PreviewError | EventStoreError> =>
      Effect.gen(function*() {
        const principal = yield* authenticate(req)
        const sessionId = rawSessionId.trim()
        const isVercelProd =
          process.env["VERCEL"] === "1" && (process.env["OA_SPIKE_CWD"] ?? "").trim().length === 0
        const isRemoteSandbox = backend?.mode === "remote_sandbox"

        if (sessionId.length === 0) {
          if (isVercelProd || isRemoteSandbox) {
            return yield* Effect.fail(
              new PreviewError("sessionId parameter is required.", 400, "session_required")
            )
          }
          return {
            accountId: principal.accountId,
            sessionId: "default",
            plane: "local" as const,
            allowedRootDir: defaultAllowedRootDir
          }
        }

        if (!isValidWorkspaceSessionId(sessionId)) {
          return yield* Effect.fail(
            new PreviewError("Invalid sessionId.", 400, "session_required")
          )
        }

        const conv = yield* store.getConversation(principal.accountId, sessionId)
        if (conv === null) {
          if (!isVercelProd && auth.mode === "dev" && !isRemoteSandbox) {
            return {
              accountId: principal.accountId,
              sessionId,
              plane: "local" as const,
              allowedRootDir: defaultAllowedRootDir
            }
          }
          return yield* Effect.fail(
            new PreviewError("Preview session not found.", 404, "session_not_found")
          )
        }

        const isOwner = conv.account === principal.accountId
        if (!isOwner) {
          let effectiveTeamId = (conv.teamId ?? "").trim()
          if (effectiveTeamId.length === 0 && conv.projectId && teamProjectStore !== null) {
            const project = yield* teamProjectStore
              .getProject(principal.accountId, conv.projectId)
              .pipe(Effect.catch(() => Effect.succeed(null)))
            effectiveTeamId = (project?.teamId ?? "").trim()
          }
          if (effectiveTeamId.length === 0 || teamProjectStore === null) {
            return yield* Effect.fail(
              new PreviewError("Preview session not found.", 404, "session_not_found")
            )
          }
          const verifiedTeam = yield* teamProjectStore
            .getTeam(principal.accountId, effectiveTeamId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (verifiedTeam === null) {
            return yield* Effect.fail(
              new PreviewError("Preview session not found.", 404, "session_not_found")
            )
          }
        }

        let executionTarget = conv.executionTarget
        let desktopHostId = conv.desktopHostId
        if (
          executionTarget === undefined &&
          desktopHostId === undefined &&
          conv.projectId &&
          projectWorkspaceStore !== null
        ) {
          const bundle = yield* projectWorkspaceStore
            .getWorkspace(principal.accountId, conv.projectId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          const thread = bundle?.threads.find((t) => t.conversationId === conv.id)
          if (thread) {
            executionTarget = thread.executionTarget
            desktopHostId = thread.desktopHostId ?? undefined
          }
        }
        if (
          executionTarget === undefined &&
          desktopHostId === undefined &&
          sessionHub?.getSessionRoutingHint !== undefined
        ) {
          const hint = yield* sessionHub
            .getSessionRoutingHint(conv.account, conv.id)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (hint && (hint.route === "connected_device" || hint.targetHostId !== null)) {
            executionTarget = "desktop"
            desktopHostId = hint.targetHostId ?? undefined
          }
        }

        const isDesktopTarget =
          executionTarget === "desktop" ||
          (typeof desktopHostId === "string" && desktopHostId.trim().length > 0)

        if (isDesktopTarget) {
          if (!isOwner) {
            return yield* Effect.fail(
              new PreviewError(
                "Local workstation preview tunnel is strictly restricted to the host owner.",
                403,
                "forbidden"
              )
            )
          }
          return {
            accountId: conv.account,
            sessionId,
            plane: "desktop_host" as const,
            ...(desktopHostId ? { hostId: desktopHostId } : {}),
            allowedRootDir: defaultAllowedRootDir
          }
        }

        if (backend?.mode === "remote_sandbox" && backend.preview !== undefined) {
          return {
            accountId: principal.accountId,
            sessionId,
            plane: "cloud_sandbox" as const
          }
        }

        return {
          accountId: principal.accountId,
          sessionId,
          plane: "local" as const,
          allowedRootDir: defaultAllowedRootDir
        }
      })

    return [
      declareRoute(ROUTE_SERVERS, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const ctx = yield* resolveRoutingContext(req, url.searchParams.get("sessionId") ?? "")
          const servers = yield* previewService.discoverServers(ctx)
          return jsonOk({ ok: true, plane: ctx.plane, servers })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_LIST_SESSIONS, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const ctx = yield* resolveRoutingContext(req, url.searchParams.get("sessionId") ?? "")
          const sessions = yield* previewService.listSessions(ctx)
          return jsonOk({ ok: true, plane: ctx.plane, sessions })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_OPEN_SESSION, (req) =>
        Effect.gen(function*() {
          const body = yield* readJsonObject(req)
          const rawSid = typeof body["sessionId"] === "string" ? body["sessionId"] : ""
          const targetUrl = typeof body["url"] === "string" ? body["url"] : ""
          const viewport =
            typeof body["viewport"] === "object" && body["viewport"] !== null
              ? (body["viewport"] as Partial<PreviewViewport>)
              : undefined
          const ctx = yield* resolveRoutingContext(req, rawSid)
          const session = yield* previewService.openSession(ctx, {
            url: targetUrl,
            ...(viewport ? { viewport } : {})
          })
          return jsonOk({ ok: true, plane: ctx.plane, session })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_GET_SESSION, (req) =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const previewId = (params["previewId"] ?? "").trim()
          const url = new URL(req.url, "http://localhost")
          const ctx = yield* resolveRoutingContext(req, url.searchParams.get("sessionId") ?? "")
          const session = yield* previewService.getSession(ctx, previewId)
          if (!session) {
            return yield* jsonErr(404, "Preview session not found.", "preview_not_found")
          }
          return jsonOk({ ok: true, plane: ctx.plane, session })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_STREAM_SESSION, (req) =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const previewId = (params["previewId"] ?? "").trim()
          const url = new URL(req.url, "http://localhost")
          const ctx = yield* resolveRoutingContext(req, url.searchParams.get("sessionId") ?? "")
          const current = yield* previewService.getSession(ctx, previewId)
          if (!current) {
            return yield* jsonErr(404, "Preview session not found.", "preview_not_found")
          }
          const sseStream = previewService.subscribeSession(ctx, previewId).pipe(
            Stream.map((snap) =>
              encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`)
            ),
            Stream.catch(() => Stream.empty)
          )
          return HttpServerResponse.stream(sseStream, { status: 200, headers: SSE_HEADERS })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_ACTION_SESSION, (req) =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const previewId = (params["previewId"] ?? "").trim()
          const body = yield* readJsonObject(req)
          const url = new URL(req.url, "http://localhost")
          const rawSid =
            typeof body["sessionId"] === "string"
              ? body["sessionId"]
              : (url.searchParams.get("sessionId") ?? "")
          const ctx = yield* resolveRoutingContext(req, rawSid)
          const action =
            typeof body["action"] === "object" && body["action"] !== null
              ? (body["action"] as PreviewActionRequest)
              : (body as unknown as PreviewActionRequest)
          const result = yield* previewService.performAction(ctx, previewId, action)
          return jsonOk(result)
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_CLOSE_SESSION, (req) =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const previewId = (params["previewId"] ?? "").trim()
          const url = new URL(req.url, "http://localhost")
          const ctx = yield* resolveRoutingContext(req, url.searchParams.get("sessionId") ?? "")
          const closed = yield* previewService.closeSession(ctx, previewId)
          if (!closed) {
            return yield* jsonErr(404, "Preview session not found.", "preview_not_found")
          }
          return jsonOk({ ok: true, closed: true })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_TUNNEL_PROXY, (req) =>
        Effect.gen(function*() {
          const body = yield* readJsonObject(req)
          const rawSid = typeof body["sessionId"] === "string" ? body["sessionId"] : ""
          const port = typeof body["port"] === "number" ? body["port"] : Number(body["port"])
          const host = typeof body["host"] === "string" ? body["host"] : undefined
          const pathVal = typeof body["path"] === "string" ? body["path"] : "/"
          const methodRaw = typeof body["method"] === "string" ? body["method"].toUpperCase() : "GET"
          const method: "GET" | "HEAD" | "POST" =
            methodRaw === "HEAD" || methodRaw === "POST" ? methodRaw : "GET"
          const bodyBase64 = typeof body["bodyBase64"] === "string" ? body["bodyBase64"] : undefined
          const ctx = yield* resolveRoutingContext(req, rawSid)
          const data = yield* previewService.proxyTunnel(ctx, {
            port,
            path: pathVal,
            method,
            ...(host ? { host } : {}),
            ...(bodyBase64 ? { bodyBase64 } : {})
          })
          return jsonOk({ ok: true, plane: ctx.plane, data })
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_HTML_RENDER_CREATE, (req) =>
        Effect.gen(function*() {
          const body = yield* readJsonObject(req)
          const rawSid = typeof body["sessionId"] === "string" ? body["sessionId"] : ""
          const html = typeof body["html"] === "string" ? body["html"] : ""
          const title = typeof body["title"] === "string" ? body["title"] : undefined
          const height = typeof body["height"] === "number" ? body["height"] : undefined
          const width = typeof body["width"] === "number" ? body["width"] : undefined
          const theme = body["theme"] === "light" ? "light" : "dark"
          const assets = Array.isArray(body["assets"])
            ? body["assets"].filter((a): a is string => typeof a === "string")
            : undefined
          const ctx = yield* resolveRoutingContext(req, rawSid)
          const artifact = yield* previewService.renderHtml(ctx, {
            html,
            ...(title !== undefined ? { title } : {}),
            ...(height !== undefined ? { height } : {}),
            ...(width !== undefined ? { width } : {}),
            theme,
            ...(assets ? { assets } : {})
          })
          return jsonOk(
            { ok: true, artifact, markdownBlock: formatHtmlRenderBlock(artifact) },
            { "content-security-policy": buildHtmlRenderCsp() }
          )
        }).pipe(Effect.catch(mapPreviewRouteError))
      ),

      declareRoute(ROUTE_HTML_RENDER_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const renderId = (params["renderId"] ?? "").trim()
          const artifact = yield* previewService.getHtmlRender(principal.accountId, renderId)
          if (!artifact) {
            return yield* jsonErr(404, "HTML render artifact not found.", "preview_not_found")
          }
          return jsonOk(
            { ok: true, artifact },
            {
              "content-security-policy": buildHtmlRenderCsp(),
              "x-content-type-options": "nosniff",
              "x-frame-options": "SAMEORIGIN",
              "referrer-policy": "no-referrer"
            }
          )
        }).pipe(Effect.catch(mapPreviewRouteError))
      )
    ]
  })
)
