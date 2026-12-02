/**
 * Authenticated, tenant-scoped interactive PTY terminal routes (`/api/terminal/*`).
 *
 * Mirrors `workspaceProxyRoutes.ts` strict tenant authorization & routing:
 *   1. Outbound Desktop Host Bridge (`DesktopHostHub.invokePty`) for desktop-targeted sessions
 *      (strictly host-owner-only: `principal.accountId === conv.account`),
 *   2. Cloud Run Sandbox Bridge (`WorkerBackend.pty`) for cloud sandbox sessions, or
 *   3. Local interactive PTY (`TerminalService`) in local `pnpm dev` (`VERCEL !== "1"`).
 *
 * Never spawns local shells on Vercel (`VERCEL === "1"`).
 */
import { Duration, Effect, Queue, Schedule, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  isValidTerminalId,
  type PtyErrorCode,
  type PtyPollResponse,
  type PtyStreamEvent,
  type PtyTerminalInfo,
  type PtyTerminalListResponse
} from "@openagentsinc/shared/pty-protocol.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace.ts"
import { Auth, AuthError, resolvePrincipalSessionId } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { TerminalError, TerminalService } from "../TerminalService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/terminal/sessions",
  authScope: "authenticated",
  summary: "List active interactive PTY sessions for a tenant-authorized conversation across cloud sandbox, desktop host, or local dev"
}

const ROUTE_CREATE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/terminal/sessions",
  authScope: "authenticated",
  summary: "Create or attach an interactive PTY session (or split pane) for a tenant-authorized conversation"
}

const ROUTE_STREAM: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/terminal/sessions/:terminalId/stream",
  authScope: "authenticated",
  summary: "Attach to live SSE PTY output stream with bounded 5,000-line / 8 MiB scrollback replay across reconnects"
}

const ROUTE_INPUT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/terminal/sessions/:terminalId/input",
  authScope: "authenticated",
  summary: "Send UTF-8 or base64 binary keystrokes/input to an interactive PTY session"
}

const ROUTE_RESIZE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/terminal/sessions/:terminalId/resize",
  authScope: "authenticated",
  summary: "Resize an interactive PTY session grid (cols x rows)"
}

const ROUTE_CLEAR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/terminal/sessions/:terminalId/clear",
  authScope: "authenticated",
  summary: "Clear server-side scrollback buffer for an interactive PTY session"
}

const ROUTE_CLOSE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/terminal/sessions/:terminalId",
  authScope: "authenticated",
  summary: "Cleanly terminate an interactive PTY session via SIGTERM/SIGKILL"
}

export const TERMINAL_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST,
  ROUTE_CREATE,
  ROUTE_STREAM,
  ROUTE_INPUT,
  ROUTE_RESIZE,
  ROUTE_CLEAR,
  ROUTE_CLOSE
]

const encoder = new TextEncoder()
const ssePingBytes = encoder.encode(": ping\n\n")

const encodeTerminalSseFrame = (ev: PtyStreamEvent): Uint8Array => {
  const idLine = "seq" in ev ? `id: ${ev.seq}\n` : ""
  return encoder.encode(`event: ${ev.type}\n${idLine}data: ${JSON.stringify(ev)}\n\n`)
}

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "connection": "keep-alive",
  "x-accel-buffering": "no"
} as const

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const

const isCloudSandboxWorkspacePath = (cwd: string): boolean => {
  const normalized = cwd.trim()
  return normalized === "/workspace" || normalized.startsWith("/workspace/")
}

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const jsonOk = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: NO_STORE_HEADERS
  })

const jsonErr = (
  status: number,
  message: string,
  code: PtyErrorCode
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.succeed(
    HttpServerResponse.jsonUnsafe(
      { error: message, code },
      {
        status,
        headers: NO_STORE_HEADERS
      }
    )
  )

const mapTerminalError = (err: unknown) => {
  if (err instanceof AuthError) {
    return jsonErr(err.status, err.message, "forbidden")
  }
  if (err instanceof TerminalError) {
    return jsonErr(err.status, err.message, err.code)
  }
  if (err instanceof EventStoreError) {
    return jsonErr(err.status, err.message, "upstream_error")
  }
  return Effect.logError(`terminal_routes.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(jsonErr(500, "Terminal request failed", "upstream_error"))
  )
}

const readJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, TerminalError> =>
  req.json.pipe(
    Effect.mapError(() => new TerminalError("Request body must be valid JSON", 400, "invalid_request")),
    Effect.flatMap((raw) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return Effect.fail(new TerminalError("Request body must be a JSON object", 400, "invalid_request"))
      }
      return Effect.succeed(raw as Record<string, unknown>)
    })
  )

const readTerminalIdParam = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const raw = (params["terminalId"] ?? "").trim()
  if (!isValidTerminalId(raw)) {
    return yield* Effect.fail(new TerminalError("Invalid terminalId", 400, "invalid_request"))
  }
  return raw
})

const parseAfterSeq = (req: HttpServerRequest.HttpServerRequest, url: URL): number => {
  const queryVal = url.searchParams.get("afterSeq")
  if (queryVal && /^\d+$/.test(queryVal.trim())) {
    return Number(queryVal.trim())
  }
  const headerVal = req.headers["last-event-id"]
  if (typeof headerVal === "string" && /^\d+$/.test(headerVal.trim())) {
    return Number(headerVal.trim())
  }
  return 0
}

export const TerminalRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const store = yield* SessionEventStore
    const terminalSvcOpt = yield* Effect.serviceOption(TerminalService)
    const terminalSvc =
      terminalSvcOpt._tag === "Some" ? terminalSvcOpt.value : TerminalService.makeUnattached()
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

    const resolveAuthorizedTarget = (
      req: HttpServerRequest.HttpServerRequest,
      rawSessionId: string
    ) =>
      Effect.gen(function*() {
        const principal = yield* authenticate(req)
        const explicitSpikeCwd = (process.env["OA_SPIKE_CWD"] ?? "").trim()
        const isVercelProd = process.env["VERCEL"] === "1" && explicitSpikeCwd.length === 0
        const isRemoteSandbox = backend?.mode === "remote_sandbox"

        if (rawSessionId.length === 0) {
          if (isVercelProd || isRemoteSandbox) {
            return yield* Effect.fail(
              new TerminalError(
                "sessionId parameter is required",
                400,
                "session_required"
              )
            )
          }
          return { plane: "local" as const, sessionId: "local-dev" }
        }

        if (!isValidWorkspaceSessionId(rawSessionId)) {
          return yield* Effect.fail(
            new TerminalError("Invalid sessionId", 400, "invalid_request")
          )
        }

        const conv = yield* store.getConversation(principal.accountId, rawSessionId)

        if (conv === null) {
          if (
            !isVercelProd &&
            auth.mode === "dev" &&
            principal.authMethod === "dev_local" &&
            !isRemoteSandbox
          ) {
            return { plane: "local" as const, sessionId: rawSessionId }
          }
          return yield* Effect.fail(
            new TerminalError("Terminal session not found", 404, "session_not_found")
          )
        }

        // Strict tenant authorization (identical to workspaceProxyRoutes.ts):
        // Closes BOTH SessionEventStore.makeMemory's teamId bypass AND Convex's isShared: true read-only bypass.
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
              new TerminalError("Terminal session not found", 404, "session_not_found")
            )
          }
          const verifiedTeam = yield* teamProjectStore
            .getTeam(principal.accountId, effectiveTeamId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (verifiedTeam === null) {
            return yield* Effect.fail(
              new TerminalError("Terminal session not found", 404, "session_not_found")
            )
          }
        }

        // Resolve execution plane: conversation metadata -> ProjectWorkspaceStore -> SessionHub live hint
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
          // Interactive shell on a personal workstation is strictly host-owner-only (never teammates)
          if (!isOwner) {
            return yield* Effect.fail(
              new TerminalError(
                "Desktop workstation terminal is only accessible to the host owner",
                403,
                "forbidden"
              )
            )
          }
          if (desktopHub === null) {
            return yield* Effect.fail(
              new TerminalError(
                "Desktop host relay is unavailable.",
                503,
                "desktop_host_offline"
              )
            )
          }
          const rawWorkspaceCwd = (conv.workspace ?? "").trim()
          const desktopCwd =
            rawWorkspaceCwd.length > 0 && !isCloudSandboxWorkspacePath(rawWorkspaceCwd)
              ? rawWorkspaceCwd
              : undefined
          return {
            plane: "desktop" as const,
            accountId: conv.account,
            sessionId: rawSessionId,
            hostId: desktopHostId,
            cwd: desktopCwd
          }
        }

        if (backend?.mode === "remote_sandbox" && backend.pty !== undefined) {
          return {
            plane: "cloud_sandbox" as const,
            sessionId: rawSessionId,
            client: backend.pty
          }
        }

        if (!isVercelProd && terminalSvc.attached) {
          return { plane: "local" as const, sessionId: rawSessionId }
        }

        return yield* Effect.fail(
          new TerminalError(
            "No interactive terminal host attached. Configure OA_SANDBOX_BRIDGE_URL or connect a Desktop Host.",
            503,
            "pty_unattached"
          )
        )
      })

    return [
      declareRoute(ROUTE_LIST, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const listed = yield* desktopHub!.invokePty<PtyTerminalListResponse>(target.accountId, {
              hostId: target.hostId,
              request: {
                action: "list",
                threadId: target.sessionId
              }
            })
            return jsonOk(listed)
          }
          if (target.plane === "cloud_sandbox") {
            const listed = yield* target.client.listTerminals(target.sessionId)
            return jsonOk(listed)
          }
          const listed = yield* terminalSvc.listTerminals(target.sessionId)
          return jsonOk(listed)
        }).pipe(Effect.catch(mapTerminalError))
      ),

      declareRoute(ROUTE_CREATE, (req) =>
        Effect.gen(function*() {
          const body = yield* readJsonObject(req)
          const rawSessionId = typeof body["sessionId"] === "string" ? body["sessionId"].trim() : ""
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          const terminalId = typeof body["terminalId"] === "string" ? body["terminalId"].trim() : undefined
          const label = typeof body["label"] === "string" ? body["label"] : undefined
          const cols = typeof body["cols"] === "number" ? body["cols"] : undefined
          const rows = typeof body["rows"] === "number" ? body["rows"] : undefined
          const splitParentId =
            typeof body["splitParentId"] === "string" ? body["splitParentId"].trim() : undefined

          if (target.plane === "desktop") {
            const created = yield* desktopHub!.invokePty<{ readonly terminal: PtyTerminalInfo }>(
              target.accountId,
              {
                hostId: target.hostId,
                request: {
                  action: "create",
                  threadId: target.sessionId,
                  ...(terminalId ? { terminalId } : {}),
                  ...(label ? { label } : {}),
                  ...(target.cwd ? { cwd: target.cwd } : {}),
                  ...(cols !== undefined ? { cols } : {}),
                  ...(rows !== undefined ? { rows } : {}),
                  ...(splitParentId ? { splitParentId } : {})
                }
              }
            )
            return jsonOk(created, 201)
          }
          if (target.plane === "cloud_sandbox") {
            const terminal = yield* target.client.createTerminal(target.sessionId, {
              terminalId,
              label,
              cols,
              rows,
              splitParentId
            })
            return jsonOk({ terminal }, 201)
          }
          const terminal = yield* terminalSvc.createTerminal({
            sessionId: target.sessionId,
            terminalId,
            label,
            cols,
            rows,
            splitParentId
          })
          return jsonOk({ terminal }, 201)
        }).pipe(Effect.catch(mapTerminalError))
      ),

      declareRoute(ROUTE_STREAM, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const terminalId = yield* readTerminalIdParam
          const afterSeq = parseAfterSeq(req, url)
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "cloud_sandbox") {
            const controller = new AbortController()
            const upstream = yield* target.client.openStream(target.sessionId, terminalId, {
              afterSeq,
              signal: controller.signal
            })
            if (!upstream.body) {
              controller.abort()
              return yield* Effect.fail(
                new TerminalError("Cloud sandbox PTY stream returned empty body", 502, "sandbox_unavailable")
              )
            }
            const reader = upstream.body.getReader()
            const bytesStream = Stream.callback<Uint8Array>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  let active = true
                  const pump = async () => {
                    try {
                      while (active) {
                        const { done, value } = await reader.read()
                        if (done) break
                        if (value && value.byteLength > 0) {
                          Queue.offerUnsafe(queue, value)
                        }
                      }
                    } catch {
                      // stream closed
                    } finally {
                      Queue.endUnsafe(queue)
                    }
                  }
                  void pump()
                  return () => {
                    active = false
                    controller.abort()
                    void reader.cancel().catch(() => undefined)
                  }
                }),
                (cleanup) => Effect.sync(cleanup)
              )
            )
            return HttpServerResponse.stream(bytesStream, {
              status: 200,
              headers: SSE_HEADERS
            })
          }

          if (target.plane === "desktop") {
            // Perform initial synchronous poll BEFORE opening SSE headers so 404/503/504 errors return proper JSON status!
            const initial = yield* desktopHub!.invokePty<PtyPollResponse>(target.accountId, {
              hostId: target.hostId,
              request: {
                action: "poll",
                threadId: target.sessionId,
                terminalId,
                afterSeq,
                waitMs: 0
              }
            })

            const initialFrames = Stream.fromIterable(
              initial.events.map((ev) => encodeTerminalSseFrame(ev))
            )

            const liveFrames = Stream.callback<Uint8Array>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  let active = true
                  let cursor = initial.seq
                  let exited = initial.terminal.status === "exited"

                  const loop = async () => {
                    while (active && !exited) {
                      try {
                        const next = await Effect.runPromise(
                          desktopHub!.invokePty<PtyPollResponse>(target.accountId, {
                            hostId: target.hostId,
                            request: {
                              action: "poll",
                              threadId: target.sessionId,
                              terminalId,
                              afterSeq: cursor,
                              waitMs: 8_000
                            },
                            timeoutMs: 14_000
                          })
                        )
                        if (!active) break
                        cursor = Math.max(cursor, next.seq)
                        for (const ev of next.events) {
                          Queue.offerUnsafe(queue, encodeTerminalSseFrame(ev))
                          if (ev.type === "exited") exited = true
                        }
                        if (next.terminal.status === "exited") {
                          exited = true
                        }
                        if (next.events.length === 0) {
                          Queue.offerUnsafe(queue, ssePingBytes)
                        }
                      } catch (err) {
                        if (!active) break
                        const te =
                          err instanceof TerminalError
                            ? err
                            : new TerminalError(String(err), 502, "upstream_error")
                        Queue.offerUnsafe(
                          queue,
                          encodeTerminalSseFrame({
                            type: "error",
                            terminalId,
                            message: te.message,
                            code: te.code
                          })
                        )
                        break
                      }
                    }
                    Queue.endUnsafe(queue)
                  }

                  void loop()
                  return () => {
                    active = false
                  }
                }),
                (cleanup) => Effect.sync(cleanup)
              )
            )

            return HttpServerResponse.stream(Stream.concat(initialFrames, liveFrames), {
              status: 200,
              headers: SSE_HEADERS
            })
          }

          // Local dev PTY direct subscription
          yield* terminalSvc.getSnapshot(target.sessionId, terminalId)

          const eventStream = Stream.callback<Uint8Array>((queue) =>
            Effect.acquireRelease(
              terminalSvc
                .subscribe(
                  target.sessionId,
                  terminalId,
                  (ev) => {
                    Queue.offerUnsafe(queue, encodeTerminalSseFrame(ev))
                  },
                  { afterSeq }
                )
                .pipe(
                  Effect.catch((err) =>
                    Effect.sync(() => {
                      Queue.offerUnsafe(
                        queue,
                        encodeTerminalSseFrame({
                          type: "error",
                          terminalId,
                          message: err.message,
                          code: err.code
                        })
                      )
                      Queue.endUnsafe(queue)
                      return () => undefined
                    })
                  )
                ),
              (unsubscribe) => Effect.sync(unsubscribe)
            )
          )
          const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
            Stream.map(() => ssePingBytes)
          )
          return HttpServerResponse.stream(Stream.merge(eventStream, pings), {
            status: 200,
            headers: SSE_HEADERS
          })
        }).pipe(Effect.catch(mapTerminalError))
      ),

      declareRoute(ROUTE_INPUT, (req) =>
        Effect.gen(function*() {
          const terminalId = yield* readTerminalIdParam
          const body = yield* readJsonObject(req)
          const rawSessionId = typeof body["sessionId"] === "string" ? body["sessionId"].trim() : ""
          const data = typeof body["data"] === "string" ? body["data"] : ""
          const encoding = body["encoding"] === "base64" ? ("base64" as const) : ("utf8" as const)
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const res = yield* desktopHub!.invokePty<{ readonly ok: true; readonly terminal: PtyTerminalInfo }>(
              target.accountId,
              {
                hostId: target.hostId,
                request: {
                  action: "input",
                  threadId: target.sessionId,
                  terminalId,
                  data,
                  encoding
                }
              }
            )
            return jsonOk(res)
          }
          if (target.plane === "cloud_sandbox") {
            const terminal = yield* target.client.writeInput(target.sessionId, terminalId, data, encoding)
            return jsonOk({ ok: true, terminal })
          }
          const terminal = yield* terminalSvc.writeInput(target.sessionId, terminalId, data, encoding)
          return jsonOk({ ok: true, terminal })
        }).pipe(Effect.catch(mapTerminalError))
      ),

      declareRoute(ROUTE_RESIZE, (req) =>
        Effect.gen(function*() {
          const terminalId = yield* readTerminalIdParam
          const body = yield* readJsonObject(req)
          const rawSessionId = typeof body["sessionId"] === "string" ? body["sessionId"].trim() : ""
          const cols = typeof body["cols"] === "number" ? body["cols"] : Number(body["cols"])
          const rows = typeof body["rows"] === "number" ? body["rows"] : Number(body["rows"])
          if (!Number.isFinite(cols) || !Number.isFinite(rows)) {
            return yield* Effect.fail(
              new TerminalError("cols and rows must be finite numbers", 400, "invalid_request")
            )
          }
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const res = yield* desktopHub!.invokePty<{ readonly ok: true; readonly terminal: PtyTerminalInfo }>(
              target.accountId,
              {
                hostId: target.hostId,
                request: {
                  action: "resize",
                  threadId: target.sessionId,
                  terminalId,
                  cols,
                  rows
                }
              }
            )
            return jsonOk(res)
          }
          if (target.plane === "cloud_sandbox") {
            const terminal = yield* target.client.resizeTerminal(target.sessionId, terminalId, cols, rows)
            return jsonOk({ ok: true, terminal })
          }
          const terminal = yield* terminalSvc.resizeTerminal(target.sessionId, terminalId, cols, rows)
          return jsonOk({ ok: true, terminal })
        }).pipe(Effect.catch(mapTerminalError))
      ),

      declareRoute(ROUTE_CLEAR, (req) =>
        Effect.gen(function*() {
          const terminalId = yield* readTerminalIdParam
          const body = yield* readJsonObject(req)
          const rawSessionId = typeof body["sessionId"] === "string" ? body["sessionId"].trim() : ""
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const res = yield* desktopHub!.invokePty<{ readonly ok: true; readonly terminal: PtyTerminalInfo }>(
              target.accountId,
              {
                hostId: target.hostId,
                request: {
                  action: "clear",
                  threadId: target.sessionId,
                  terminalId
                }
              }
            )
            return jsonOk(res)
          }
          if (target.plane === "cloud_sandbox") {
            const terminal = yield* target.client.clearTerminal(target.sessionId, terminalId)
            return jsonOk({ ok: true, terminal })
          }
          const terminal = yield* terminalSvc.clearTerminal(target.sessionId, terminalId)
          return jsonOk({ ok: true, terminal })
        }).pipe(Effect.catch(mapTerminalError))
      ),

      declareRoute(ROUTE_CLOSE, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const terminalId = yield* readTerminalIdParam
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const res = yield* desktopHub!.invokePty<{
              readonly ok: true
              readonly closed: boolean
              readonly terminalId: string
            }>(target.accountId, {
              hostId: target.hostId,
              request: {
                action: "close",
                threadId: target.sessionId,
                terminalId
              }
            })
            return jsonOk(res)
          }
          if (target.plane === "cloud_sandbox") {
            const res = yield* target.client.closeTerminal(target.sessionId, terminalId)
            return jsonOk({ ok: true, closed: res.closed, terminalId })
          }
          const res = yield* terminalSvc.closeTerminal(target.sessionId, terminalId)
          return jsonOk({ ok: true, closed: res.closed, terminalId })
        }).pipe(Effect.catch(mapTerminalError))
      )
    ]
  })
)
