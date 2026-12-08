/**
 * Tenant-scoped `/api/workspace/{tree,file,diff}` proxy routes.
 *
 * Eliminates the production Vercel (`VERCEL === "1"`) Inspector blind spot by
 * verifying authentication + account/team ownership of `sessionId` and routing
 * read-only workspace inspection transparently to:
 *   1. Outbound Desktop Host Bridge (`DesktopHostHub`) for desktop-targeted sessions
 *      (strictly host-owner-only: `principal.accountId === conv.account`),
 *   2. Cloud Run Sandbox Bridge (`WorkerBackend.workspace`) for cloud sessions, or
 *   3. Hardened local filesystem (`WorkspaceService`) in local `pnpm dev`.
 */
import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  isValidWorkspaceSessionId,
  isWorkspaceDiffSource,
  validateWorkspaceRelativePath,
  type WorkspaceDiffQueryOptionsCore,
  type WorkspaceErrorCode,
  type WorkspaceTurnCheckpointSummary
} from "@openagentsinc/shared/workspace.ts"
import { Auth, AuthError, resolvePrincipalSessionId } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { WorkspaceError, WorkspaceService } from "../WorkspaceService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_TREE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/workspace/tree",
  authScope: "authenticated",
  summary: "List tenant-authorized workspace directory entries across cloud sandbox, desktop host, or local dev"
}

const ROUTE_FILE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/workspace/file",
  authScope: "authenticated",
  summary: "Read bounded text file from tenant-authorized workspace across cloud sandbox, desktop host, or local dev"
}

const ROUTE_DIFF: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/workspace/diff",
  authScope: "authenticated",
  summary: "Compute unified git diff and untracked files from tenant-authorized workspace across cloud sandbox, desktop host, or local dev"
}

export const WORKSPACE_PROXY_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_TREE,
  ROUTE_FILE,
  ROUTE_DIFF
]

const isCloudSandboxWorkspacePath = (cwd: string): boolean => {
  const normalized = cwd.trim()
  return normalized === "/workspace" || normalized.startsWith("/workspace/")
}

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const jsonOk = (body: unknown) =>
  HttpServerResponse.jsonUnsafe(body, {
    status: 200,
    headers: NO_STORE_HEADERS
  })

const jsonErr = (
  status: number,
  message: string,
  code: WorkspaceErrorCode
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

const mapProxyError = (err: unknown) => {
  if (err instanceof AuthError) {
    return jsonErr(
      err.status,
      err.message,
      err.status === 401 ? "authentication_required" : "forbidden"
    )
  }
  if (err instanceof WorkspaceError) {
    return jsonErr(err.status, err.message, err.code)
  }
  if (err instanceof EventStoreError) {
    return jsonErr(err.status, err.message, "upstream_error")
  }
  return Effect.logError(`workspace_proxy.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(jsonErr(500, "Workspace request failed", "upstream_error"))
  )
}

export const WorkspaceProxyRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const store = yield* SessionEventStore
    const workspace = yield* WorkspaceService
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

    const resolveAuthorizedTarget = Effect.fn("WorkspaceProxyRoutes.resolveAuthorizedTarget")(
      function*(req: HttpServerRequest.HttpServerRequest, rawSessionId: string) {
        const principal = yield* authenticate(req)
        const explicitSpikeCwd = (process.env["OA_SPIKE_CWD"] ?? "").trim()
        const isVercelProd = process.env["VERCEL"] === "1" && explicitSpikeCwd.length === 0
        const isRemoteSandbox = backend?.mode === "remote_sandbox"

        if (rawSessionId.length === 0) {
          if (isVercelProd || isRemoteSandbox) {
            return yield* Effect.fail(
              new WorkspaceError(
                "sessionId query parameter is required",
                400,
                "session_required"
              )
            )
          }
          return { plane: "local" as const }
        }

        if (!isValidWorkspaceSessionId(rawSessionId)) {
          return yield* Effect.fail(
            new WorkspaceError("Invalid sessionId", 400, "invalid_path")
          )
        }

        const conv = yield* store.getConversation(principal.accountId, rawSessionId)

        if (conv === null) {
          // Only allow unsaved local draft /chat/<uuid> in single-user local dev
          if (
            !isVercelProd &&
            auth.mode === "dev" &&
            principal.authMethod === "dev_local" &&
            !isRemoteSandbox
          ) {
            return { plane: "local" as const }
          }
          return yield* Effect.fail(
            new WorkspaceError("Workspace session not found", 404, "session_not_found")
          )
        }

        // Strict tenant authorization:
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
              new WorkspaceError("Workspace session not found", 404, "session_not_found")
            )
          }
          const verifiedTeam = yield* teamProjectStore
            .getTeam(principal.accountId, effectiveTeamId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (verifiedTeam === null) {
            return yield* Effect.fail(
              new WorkspaceError("Workspace session not found", 404, "session_not_found")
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
          // Personal workstation files are strictly restricted to the host owner (never teammates)
          if (!isOwner) {
            return yield* Effect.fail(
              new WorkspaceError(
                "Desktop workstation workspace is only accessible to the host owner",
                403,
                "forbidden"
              )
            )
          }
          if (desktopHub === null) {
            return yield* Effect.fail(
              new WorkspaceError(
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

        if (backend?.mode === "remote_sandbox" && backend.workspace !== undefined) {
          return {
            plane: "cloud_sandbox" as const,
            sessionId: rawSessionId,
            client: backend.workspace
          }
        }

        if (!isVercelProd) {
          return { plane: "local" as const }
        }

        return yield* Effect.fail(
          new WorkspaceError(
            "No workspace sandbox attached. Configure OA_SANDBOX_BRIDGE_URL or connect a Desktop Host.",
            503,
            "workspace_unattached"
          )
        )
      }
    )

    return [
      declareRoute(
        ROUTE_TREE,
        Effect.fn("WorkspaceProxyRoutes.tree")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<HttpServerResponse.HttpServerResponse, unknown> {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const rawDir = url.searchParams.get("dir") ?? ""

          // Authenticate first, then pre-validate relative path BEFORE touching any backend
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)
          const validatedDir = validateWorkspaceRelativePath(rawDir, { allowEmpty: true })
          if (!validatedDir.ok) {
            return yield* Effect.fail(
              new WorkspaceError(validatedDir.error, validatedDir.status, validatedDir.code)
            )
          }

          if (target.plane === "desktop") {
            const tree = yield* desktopHub!.readWorkspaceTree(target.accountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              dir: validatedDir.path,
              cwd: target.cwd
            })
            return jsonOk(tree)
          }
          if (target.plane === "cloud_sandbox") {
            const tree = yield* target.client
              .listTree(target.sessionId, validatedDir.path)
              .pipe(
                Effect.catch((err) =>
                  err instanceof WorkspaceError && err.code === "session_not_found"
                    ? Effect.succeed({ cwd: "", dir: validatedDir.path, entries: [] })
                    : Effect.fail(err)
                )
              )
            return jsonOk(tree)
          }
          const tree = yield* workspace.listTree(validatedDir.path)
          return jsonOk(tree)
        }, Effect.catch(mapProxyError))
      ),

      declareRoute(
        ROUTE_FILE,
        Effect.fn("WorkspaceProxyRoutes.file")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<HttpServerResponse.HttpServerResponse, unknown> {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const rawPath = url.searchParams.get("path") ?? ""

          const target = yield* resolveAuthorizedTarget(req, rawSessionId)
          const validatedPath = validateWorkspaceRelativePath(rawPath, { allowEmpty: false })
          if (!validatedPath.ok) {
            return yield* Effect.fail(
              new WorkspaceError(validatedPath.error, validatedPath.status, validatedPath.code)
            )
          }

          if (target.plane === "desktop") {
            const file = yield* desktopHub!.readWorkspaceFile(target.accountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              path: validatedPath.path,
              cwd: target.cwd
            })
            return jsonOk(file)
          }
          if (target.plane === "cloud_sandbox") {
            const file = yield* target.client.readFile(target.sessionId, validatedPath.path)
            return jsonOk(file)
          }
          const file = yield* workspace.readFile(validatedPath.path)
          return jsonOk(file)
        }, Effect.catch(mapProxyError))
      ),

      declareRoute(
        ROUTE_DIFF,
        Effect.fn("WorkspaceProxyRoutes.diff")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<HttpServerResponse.HttpServerResponse, unknown> {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          const rawDiffSource = (url.searchParams.get("source") ?? "").trim()
          const diffOpts: WorkspaceDiffQueryOptionsCore = {
            ...(isWorkspaceDiffSource(rawDiffSource) ? { source: rawDiffSource } : {}),
            ...(url.searchParams.get("baseRef") ? { baseRef: url.searchParams.get("baseRef")!.trim() } : {}),
            ...(url.searchParams.get("commitSha") ? { commitSha: url.searchParams.get("commitSha")!.trim() } : {}),
            ...(url.searchParams.get("fromRef") ? { fromRef: url.searchParams.get("fromRef")!.trim() } : {}),
            ...(url.searchParams.get("toRef") ? { toRef: url.searchParams.get("toRef")!.trim() } : {}),
            ...(url.searchParams.get("turnId") ? { turnId: url.searchParams.get("turnId")!.trim() } : {}),
            ...(url.searchParams.get("repoDir") ? { repoDir: url.searchParams.get("repoDir")!.trim() } : {}),
            ...(url.searchParams.get("ignoreWhitespace") === "1" ||
            url.searchParams.get("ignoreWhitespace") === "true"
              ? { ignoreWhitespace: true }
              : {})
          }
          const hasDiffOpts = Object.keys(diffOpts).length > 0

          let diff
          if (target.plane === "desktop") {
            diff = yield* desktopHub!.readWorkspaceDiff(target.accountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              cwd: target.cwd,
              ...diffOpts
            })
          } else if (target.plane === "cloud_sandbox") {
            diff = yield* (hasDiffOpts
              ? target.client.getDiff(target.sessionId, diffOpts)
              : target.client.getDiff(target.sessionId))
          } else {
            diff = yield* (hasDiffOpts || rawSessionId.length > 0
              ? workspace.getDiff({
                  ...diffOpts,
                  ...(rawSessionId.length > 0 ? { threadId: rawSessionId } : {})
                })
              : workspace.getDiff())
          }

          // Enrich diff payload with indexed turn checkpoints when sessionId is present
          if (rawSessionId.length > 0 && isValidWorkspaceSessionId(rawSessionId)) {
            const acct = target.plane === "desktop" ? target.accountId : (yield* authenticate(req)).accountId
            const indexedTurns = yield* store
              .listTurns(acct, rawSessionId)
              .pipe(Effect.catch(() => Effect.succeed([])))
            if (indexedTurns.length > 0) {
              const liveByTurnId = new Map(
                (diff.turns ?? []).map((t) => [t.turnId, t] as const)
              )
              const mergedTurns: Array<WorkspaceTurnCheckpointSummary> = indexedTurns.map((t) => {
                const live = liveByTurnId.get(t.id)
                const gc = t.snapshot.gitCheckpoint
                const firstRepo = gc?.repos?.[0] ?? live?.repos?.[0]
                return {
                  turnId: t.id,
                  ordinal: t.ordinal,
                  ref: t.checkpointRef ?? gc?.ref ?? live?.ref ?? "",
                  ...(gc?.baselineRef ?? live?.baselineRef
                    ? { baselineRef: gc?.baselineRef ?? live?.baselineRef }
                    : {}),
                  status: live?.status ?? gc?.status ?? (t.checkpointRef ? "ready" : "missing"),
                  capturedAtMs: gc?.capturedAtMs ?? live?.capturedAtMs ?? t.updatedAtMs,
                  ...(firstRepo?.branch ? { branch: firstRepo.branch } : {}),
                  ...(firstRepo?.headSha ? { headSha: firstRepo.headSha } : {}),
                  ...(firstRepo?.fileCount !== undefined ? { fileCount: firstRepo.fileCount } : {}),
                  ...(firstRepo?.additions !== undefined ? { additions: firstRepo.additions } : {}),
                  ...(firstRepo?.deletions !== undefined ? { deletions: firstRepo.deletions } : {}),
                  promptPreview: t.request.task.slice(0, 140),
                  ...(gc?.repos
                    ? { repos: gc.repos }
                    : live?.repos
                      ? { repos: live.repos }
                      : {})
                }
              })
              return jsonOk({ ...diff, turns: mergedTurns })
            }
          }

          return jsonOk(diff)
        }, Effect.catch(mapProxyError))
      )
    ]
  })
)
