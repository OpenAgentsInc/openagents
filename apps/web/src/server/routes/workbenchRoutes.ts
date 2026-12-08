/**
 * Interactive Workbench HTTP routes for Issue #32:
 *   - `PUT  /api/workspace/file`              (permission-gated workspace file save)
 *   - `GET  /api/workspace/git/status`        (branch, ahead/behind, worktree, multi-repo status)
 *   - `POST /api/workspace/git/action`        (branch switch/create, worktree toggle, stacked commit/push/PR with SSE hook streaming)
 *   - `POST /api/workspace/git/generate-text` (deterministic + diff-aware commit message & PR draft generation)
 *   - `GET  /api/sessions/:id/checkpoints`    (per-turn hidden Git ref checkpoint timeline + rollback capabilities)
 *   - `POST /api/sessions/:id/checkpoints/capture` (explicit checkpoint capture + indexing)
 *   - `POST /api/sessions/:id/rewind`         (conversation-only OR conversation+files rollback with provider safety & handoff fork)
 *
 * Every route is declared via `declareRoute` from `src/server/routes/routeAuth.ts`.
 */
import { Effect, Queue, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { makeConversationId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  isProviderHarness,
  PROVIDER_HARNESS_CAPABILITIES,
  type ProviderHarness
} from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  type TurnGitCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  buildBaselineCheckpointRef,
  buildCheckpointRef,
  CHECKPOINT_BASELINE_TURN,
  isValidCheckpointSegment,
  isValidWorkspaceSessionId,
  isWorkspaceGitActionKind,
  validateWorkspaceRelativePath,
  type SessionRewindResponse,
  type WorkspaceErrorCode,
  type WorkspaceGitActionRequest,
  type WorkspaceGitActionResult,
  type WorkspaceGitHookLine,
  type WorkspaceTurnCheckpointSummary
} from "@openagentsinc/shared/workspace.ts"
import { Auth, AuthError, resolvePrincipalSessionId } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { GitHubPrService, parseGitHubRepoSlug } from "../GitHubPrService.ts"
import { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { WorkspaceError, WorkspaceService } from "../WorkspaceService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_WRITE_FILE: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/workspace/file",
  authScope: "authenticated",
  summary: "Permission-gated atomic file save across cloud sandbox, desktop host, or local workspace"
}

const ROUTE_GIT_STATUS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/workspace/git/status",
  authScope: "authenticated",
  summary: "Inspect git branch, ahead/behind, worktree state, and branches for a session workspace"
}

const ROUTE_GIT_ACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/workspace/git/action",
  authScope: "authenticated",
  summary: "Execute interactive git branch, worktree, and stacked commit/push/PR actions with streaming hook output"
}

const ROUTE_GIT_GENERATE_TEXT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/workspace/git/generate-text",
  authScope: "authenticated",
  summary: "Generate a conventional commit message and PR title/body draft from workspace changes"
}

const ROUTE_LIST_CHECKPOINTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/checkpoints",
  authScope: "authenticated",
  summary: "List per-turn hidden Git ref checkpoints and provider rollback capabilities for a session"
}

const ROUTE_CAPTURE_CHECKPOINT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/checkpoints/capture",
  authScope: "authenticated",
  summary: "Capture and index a hidden Git ref checkpoint for a session turn"
}

const ROUTE_REWIND_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/rewind",
  authScope: "authenticated",
  summary: "Rewind a session conversation (and optionally workspace files) safely with provider rollback checks and handoff fork support"
}

export const WORKBENCH_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_WRITE_FILE,
  ROUTE_GIT_STATUS,
  ROUTE_GIT_ACTION,
  ROUTE_GIT_GENERATE_TEXT,
  ROUTE_LIST_CHECKPOINTS,
  ROUTE_CAPTURE_CHECKPOINT,
  ROUTE_REWIND_SESSION
]

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const
const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store",
  connection: "keep-alive"
} as const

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
  code: WorkspaceErrorCode,
  extra?: Record<string, unknown>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.succeed(
    HttpServerResponse.jsonUnsafe(
      { error: message, code, ...(extra ?? {}) },
      { status, headers: NO_STORE_HEADERS }
    )
  )

const readJsonRecord = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, WorkspaceError> =>
  req.json.pipe(
    Effect.mapError(() => new WorkspaceError("Invalid JSON request body", 400, "invalid_path")),
    Effect.flatMap((parsed) => {
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return Effect.fail(new WorkspaceError("Expected JSON object body", 400, "invalid_path"))
      }
      return Effect.succeed(parsed as Record<string, unknown>)
    })
  )

/**
 * Determines whether a provider harness can honestly roll back conversation state:
 *   - `codex-app-server`: native thread/rollback RPC (`nativeRollback: true`)
 *   - `oa-worker`: stateless recall-reset rollback (Control Plane detaches worker and replays truncated `MWW_RECALL`)
 *   - `claude-code`, `gemini-acp`, `antigravity-acp`, `acp`: cannot roll back provider session state!
 */
export const supportsHarnessConversationRollback = (harness: ProviderHarness): boolean => {
  if (PROVIDER_HARNESS_CAPABILITIES[harness].nativeRollback) return true
  return harness === "oa-worker"
}

const mapWorkbenchError = (err: unknown) => {
  if (err instanceof AuthError) {
    return jsonErr(err.status, err.message, "forbidden")
  }
  if (err instanceof WorkspaceError) {
    return jsonErr(err.status, err.message, err.code)
  }
  if (err instanceof EventStoreError) {
    return jsonErr(err.status, err.message, "upstream_error")
  }
  return Effect.logError(`workbench_routes.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(jsonErr(500, "Workbench request failed", "upstream_error"))
  )
}

export const WorkbenchRoutes = HttpRouter.addAll(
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
    const ghPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
    const ghPrService = ghPrServiceOpt._tag === "Some" ? ghPrServiceOpt.value : null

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
      rawSessionId: string,
      opts?: { readonly requireWrite?: boolean | undefined }
    ) =>
      Effect.gen(function*() {
        const principal = yield* authenticate(req)
        const explicitSpikeCwd = (process.env["OA_SPIKE_CWD"] ?? "").trim()
        const isVercelProd = process.env["VERCEL"] === "1" && explicitSpikeCwd.length === 0
        const isRemoteSandbox = backend?.mode === "remote_sandbox"

        if (rawSessionId.length === 0) {
          if (isVercelProd || isRemoteSandbox) {
            return yield* Effect.fail(
              new WorkspaceError("sessionId is required", 400, "session_required")
            )
          }
          return {
            plane: "local" as const,
            principal,
            ownerAccountId: principal.accountId,
            sessionId: "",
            conv: null,
            canWrite: true
          }
        }

        if (!isValidWorkspaceSessionId(rawSessionId)) {
          return yield* Effect.fail(new WorkspaceError("Invalid sessionId", 400, "invalid_path"))
        }

        const conv = yield* store.getConversation(principal.accountId, rawSessionId)
        if (conv === null) {
          if (
            !isVercelProd &&
            auth.mode === "dev" &&
            principal.authMethod === "dev_local" &&
            !isRemoteSandbox
          ) {
            return {
              plane: "local" as const,
              principal,
              ownerAccountId: principal.accountId,
              sessionId: rawSessionId,
              conv: null,
              canWrite: true
            }
          }
          return yield* Effect.fail(
            new WorkspaceError("Workspace session not found", 404, "session_not_found")
          )
        }

        const isOwner = conv.account === principal.accountId
        let canWrite = isOwner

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
          const myMember = verifiedTeam.members.find((m) => m.accountId === principal.accountId)
          const role = myMember?.role ?? "viewer"
          canWrite = role === "owner" || role === "admin" || role === "member"
        }

        if (opts?.requireWrite && !canWrite) {
          return yield* Effect.fail(
            new WorkspaceError(
              "Read-only access: editing files or running mutating git actions requires write permission.",
              403,
              "read_only"
            )
          )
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
              new WorkspaceError(
                "Desktop workstation workspace is only accessible to the host owner",
                403,
                "forbidden"
              )
            )
          }
          if (desktopHub === null) {
            return yield* Effect.fail(
              new WorkspaceError("Desktop host relay is unavailable.", 503, "desktop_host_offline")
            )
          }
          const rawWorkspaceCwd = (conv.workspace ?? "").trim()
          const desktopCwd =
            rawWorkspaceCwd.length > 0 && !isCloudSandboxWorkspacePath(rawWorkspaceCwd)
              ? rawWorkspaceCwd
              : undefined
          return {
            plane: "desktop" as const,
            principal,
            ownerAccountId: conv.account,
            sessionId: rawSessionId,
            hostId: desktopHostId,
            cwd: desktopCwd,
            conv,
            canWrite: true
          }
        }

        if (backend?.mode === "remote_sandbox" && backend.workspace !== undefined) {
          return {
            plane: "cloud_sandbox" as const,
            principal,
            ownerAccountId: conv.account,
            sessionId: rawSessionId,
            client: backend.workspace,
            conv,
            canWrite
          }
        }

        if (!isVercelProd) {
          return {
            plane: "local" as const,
            principal,
            ownerAccountId: conv.account,
            sessionId: rawSessionId,
            conv,
            canWrite
          }
        }

        return yield* Effect.fail(
          new WorkspaceError(
            "No workspace sandbox attached. Configure OA_SANDBOX_BRIDGE_URL or connect a Desktop Host.",
            503,
            "workspace_unattached"
          )
        )
      })

    const maybeCreateGitHubPr = (
      accountId: string,
      convProjectId: string | undefined,
      actionReq: WorkspaceGitActionRequest,
      gitResult: WorkspaceGitActionResult
    ): Effect.Effect<WorkspaceGitActionResult, never, never> =>
      Effect.gen(function*() {
        if (
          !gitResult.ok ||
          (actionReq.action !== "create_pr" && actionReq.action !== "commit_push_pr") ||
          ghPrService === null
        ) {
          return gitResult
        }
        const token = yield* ghPrService.resolveToken(accountId)
        if (!token) return gitResult

        let repoSlug = ""
        if (convProjectId && teamProjectStore !== null) {
          const project = yield* teamProjectStore
            .getProject(accountId, convProjectId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          const candidateSlug = project?.repos?.[0]?.slug ?? ""
          if (candidateSlug && parseGitHubRepoSlug(candidateSlug) !== null) {
            repoSlug = candidateSlug
          }
        }
        if (!repoSlug) return gitResult

        const headBranch = gitResult.branch ?? gitResult.status?.branch ?? ""
        const baseBranch = actionReq.baseRef ?? gitResult.status?.defaultBranch ?? "main"
        if (!headBranch || headBranch === baseBranch) return gitResult

        const title = (actionReq.prTitle ?? gitResult.commitMessage ?? `Update from ${headBranch}`).trim()
        const body = (actionReq.prBody ?? `Automated pull request from branch \`${headBranch}\`.`).trim()

        const created = yield* ghPrService
          .createPullRequest(token, {
            repoSlug,
            head: headBranch,
            base: baseBranch,
            title,
            body,
            ...(actionReq.draft !== undefined ? { draft: actionReq.draft } : {})
          })
          .pipe(Effect.catch(() => Effect.succeed(null)))

        if (!created) return gitResult
        return {
          ...gitResult,
          prUrl: created.url,
          prNumber: created.prNumber,
          prTitle: created.title,
          outputLines: [
            ...gitResult.outputLines,
            {
              stream: "status" as const,
              text: `Pull request #${created.prNumber} ready: ${created.url}`,
              timestampMs: Date.now()
            }
          ]
        }
      })

    return [
      declareRoute(ROUTE_WRITE_FILE, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const body = yield* readJsonRecord(req)
          const rawSessionId = (
            (typeof body["sessionId"] === "string" ? body["sessionId"] : url.searchParams.get("sessionId")) ?? ""
          ).trim()
          const rawPath =
            typeof body["path"] === "string"
              ? body["path"]
              : (url.searchParams.get("path") ?? "")
          const content = body["content"]
          if (typeof content !== "string") {
            return yield* Effect.fail(new WorkspaceError("File content must be a string", 400, "invalid_path"))
          }

          const target = yield* resolveAuthorizedTarget(req, rawSessionId, { requireWrite: true })
          const validated = validateWorkspaceRelativePath(rawPath, { allowEmpty: false })
          if (!validated.ok) {
            return yield* Effect.fail(new WorkspaceError(validated.error, validated.status, validated.code))
          }

          if (target.plane === "desktop") {
            const res = yield* desktopHub!.writeWorkspaceFile(target.ownerAccountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              path: validated.path,
              content,
              cwd: target.cwd
            })
            return jsonOk(res)
          }
          if (target.plane === "cloud_sandbox") {
            const res = yield* target.client.writeFile(target.sessionId, validated.path, content)
            return jsonOk(res)
          }
          const res = yield* workspace.writeFile(validated.path, content)
          return jsonOk(res)
        }).pipe(Effect.catch(mapWorkbenchError))
      ),

      declareRoute(ROUTE_GIT_STATUS, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const rawSessionId = (url.searchParams.get("sessionId") ?? "").trim()
          const repoDir = url.searchParams.get("repoDir")?.trim() || undefined
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const status = yield* desktopHub!.readWorkspaceGitStatus(target.ownerAccountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              repoDir,
              cwd: target.cwd
            })
            return jsonOk(status)
          }
          if (target.plane === "cloud_sandbox") {
            const status = yield* target.client.getGitStatus(target.sessionId, { repoDir })
            return jsonOk(status)
          }
          const status = yield* workspace.getGitStatus({ repoDir })
          return jsonOk(status)
        }).pipe(Effect.catch(mapWorkbenchError))
      ),

      declareRoute(ROUTE_GIT_GENERATE_TEXT, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const body = yield* readJsonRecord(req)
          const rawSessionId = (
            (typeof body["sessionId"] === "string" ? body["sessionId"] : url.searchParams.get("sessionId")) ?? ""
          ).trim()
          const repoDir = typeof body["repoDir"] === "string" && body["repoDir"].trim() ? body["repoDir"].trim() : undefined
          const baseRef = typeof body["baseRef"] === "string" && body["baseRef"].trim() ? body["baseRef"].trim() : undefined
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          if (target.plane === "desktop") {
            const draft = yield* desktopHub!.generateWorkspaceGitText(target.ownerAccountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              repoDir,
              baseRef,
              cwd: target.cwd
            })
            return jsonOk(draft)
          }
          if (target.plane === "cloud_sandbox") {
            const draft = yield* target.client.generateGitText(target.sessionId, { repoDir, baseRef })
            return jsonOk(draft)
          }
          const draft = yield* workspace.generateGitText({ repoDir, baseRef })
          return jsonOk(draft)
        }).pipe(Effect.catch(mapWorkbenchError))
      ),

      declareRoute(ROUTE_GIT_ACTION, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const body = yield* readJsonRecord(req)
          const rawSessionId = (
            (typeof body["sessionId"] === "string" ? body["sessionId"] : url.searchParams.get("sessionId")) ?? ""
          ).trim()
          const action = body["action"]
          if (!isWorkspaceGitActionKind(action)) {
            return yield* Effect.fail(
              new WorkspaceError(`Unsupported git action: ${String(action ?? "")}`, 400, "invalid_path")
            )
          }
          const target = yield* resolveAuthorizedTarget(req, rawSessionId, { requireWrite: true })

          const actionReq: WorkspaceGitActionRequest = {
            action,
            ...(typeof body["repoDir"] === "string" ? { repoDir: body["repoDir"] } : {}),
            ...(typeof body["branch"] === "string" ? { branch: body["branch"] } : {}),
            ...(typeof body["baseRef"] === "string" ? { baseRef: body["baseRef"] } : {}),
            ...(typeof body["commitMessage"] === "string" ? { commitMessage: body["commitMessage"] } : {}),
            ...(typeof body["prTitle"] === "string" ? { prTitle: body["prTitle"] } : {}),
            ...(typeof body["prBody"] === "string" ? { prBody: body["prBody"] } : {}),
            ...(typeof body["draft"] === "boolean" ? { draft: body["draft"] } : {}),
            ...(Array.isArray(body["filePaths"])
              ? { filePaths: body["filePaths"].filter((p): p is string => typeof p === "string") }
              : {}),
            ...(typeof body["useWorktree"] === "boolean" ? { useWorktree: body["useWorktree"] } : {}),
            ...(typeof body["featureBranch"] === "boolean" ? { featureBranch: body["featureBranch"] } : {}),
            ...(target.sessionId ? { threadId: target.sessionId } : {})
          }

          const headers = toLowercaseHeaders(req.headers)
          const wantsSse = (headers["accept"] ?? "").includes("text/event-stream")

          const executeAction = (onOutputLine?: (line: WorkspaceGitHookLine) => void) =>
            Effect.gen(function*() {
              let result: WorkspaceGitActionResult
              if (target.plane === "desktop") {
                result = yield* desktopHub!.runWorkspaceGitAction(target.ownerAccountId, {
                  hostId: target.hostId,
                  sessionId: target.sessionId,
                  request: actionReq,
                  cwd: target.cwd
                })
                if (onOutputLine) {
                  for (const line of result.outputLines) onOutputLine(line)
                }
              } else if (target.plane === "cloud_sandbox") {
                result = yield* target.client.runGitAction(target.sessionId, actionReq, {
                  ...(onOutputLine ? { onOutputLine } : {})
                })
              } else {
                result = yield* workspace.runGitAction(actionReq, {
                  threadId: target.sessionId || undefined,
                  ...(onOutputLine ? { onOutputLine } : {})
                })
              }
              return yield* maybeCreateGitHubPr(
                target.ownerAccountId,
                target.conv?.projectId,
                actionReq,
                result
              )
            })

          if (wantsSse) {
            const encoder = new TextEncoder()
            const sseStream = Stream.callback<Uint8Array>((queue) =>
              Effect.gen(function*() {
                const ctxServices = yield* Effect.context<never>()
                const runFork = Effect.runForkWith(ctxServices)
                const pushEventEffect = (event: string, payload: unknown) =>
                  Queue.offer(
                    queue,
                    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
                  )
                yield* Effect.forkScoped(
                  executeAction((line) => {
                    runFork(pushEventEffect("line", line))
                  }).pipe(
                    Effect.tap((res) => pushEventEffect("result", res)),
                    Effect.catch((err) => {
                      const msg = err instanceof WorkspaceError ? err.message : String(err)
                      const code = err instanceof WorkspaceError ? err.code : "git_error"
                      return pushEventEffect("result", {
                        ok: false,
                        action: actionReq.action,
                        outputLines: [],
                        error: msg,
                        code
                      })
                    }),
                    Effect.ensuring(Queue.end(queue))
                  )
                )
              })
            )
            return HttpServerResponse.stream(sseStream, { status: 200, headers: SSE_HEADERS })
          }

          const finalRes = yield* executeAction()
          return jsonOk(finalRes, finalRes.ok ? 200 : 400)
        }).pipe(Effect.catch(mapWorkbenchError))
      ),

      declareRoute(ROUTE_LIST_CHECKPOINTS, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const seg = /^\/api\/sessions\/([^/]+)\/checkpoints$/.exec(url.pathname)
          const rawSessionId = seg?.[1] ? decodeURIComponent(seg[1]) : ""
          const target = yield* resolveAuthorizedTarget(req, rawSessionId)

          const indexedTurns = yield* store
            .listTurns(target.ownerAccountId, target.sessionId)
            .pipe(Effect.catch(() => Effect.succeed([])))

          let liveCheckpoints: ReadonlyArray<WorkspaceTurnCheckpointSummary> = []
          if (target.plane === "desktop") {
            liveCheckpoints = yield* desktopHub!
              .listWorkspaceCheckpoints(target.ownerAccountId, {
                hostId: target.hostId,
                sessionId: target.sessionId,
                cwd: target.cwd
              })
              .pipe(Effect.catch(() => Effect.succeed([])))
          } else if (target.plane === "cloud_sandbox") {
            liveCheckpoints = yield* target.client
              .listCheckpoints(target.sessionId)
              .pipe(Effect.catch(() => Effect.succeed([])))
          } else {
            liveCheckpoints = yield* workspace
              .listCheckpoints(target.sessionId)
              .pipe(Effect.catch(() => Effect.succeed([])))
          }

          const liveByTurn = new Map(liveCheckpoints.map((c) => [c.turnId, c] as const))
          const merged: Array<WorkspaceTurnCheckpointSummary> = []
          const seenTurns = new Set<string>()

          for (const turn of indexedTurns) {
            seenTurns.add(turn.id)
            const live = liveByTurn.get(turn.id)
            const gc = turn.snapshot.gitCheckpoint
            const firstRepo = gc?.repos?.[0] ?? live?.repos?.[0]
            const ref = turn.checkpointRef ?? gc?.ref ?? live?.ref ?? ""
            merged.push({
              turnId: turn.id,
              ordinal: turn.ordinal,
              ref,
              ...(gc?.baselineRef ?? live?.baselineRef
                ? { baselineRef: gc?.baselineRef ?? live?.baselineRef }
                : {}),
              status: live ? "ready" : (gc?.status ?? (ref ? "ready" : "missing")),
              capturedAtMs: gc?.capturedAtMs ?? live?.capturedAtMs ?? turn.updatedAtMs,
              ...(firstRepo?.branch ? { branch: firstRepo.branch } : {}),
              ...(firstRepo?.headSha ? { headSha: firstRepo.headSha } : {}),
              ...(firstRepo?.fileCount !== undefined ? { fileCount: firstRepo.fileCount } : {}),
              ...(firstRepo?.additions !== undefined ? { additions: firstRepo.additions } : {}),
              ...(firstRepo?.deletions !== undefined ? { deletions: firstRepo.deletions } : {}),
              promptPreview: turn.request.task.slice(0, 140),
              ...(gc?.repos ? { repos: gc.repos } : live?.repos ? { repos: live.repos } : {})
            })
          }

          for (const live of liveCheckpoints) {
            if (live.turnId === CHECKPOINT_BASELINE_TURN || seenTurns.has(live.turnId)) continue
            merged.push(live)
          }

          const latestTurn = indexedTurns.length > 0 ? indexedTurns[indexedTurns.length - 1] : null
          const rawHarness = latestTurn?.request.harness
          const harness: ProviderHarness = isProviderHarness(rawHarness) ? rawHarness : "oa-worker"
          const supportsConversationRollback = supportsHarnessConversationRollback(harness)

          return jsonOk({
            sessionId: target.sessionId,
            checkpoints: merged,
            harness,
            supportsConversationRollback,
            supportsPortableHandoffFork: true
          })
        }).pipe(Effect.catch(mapWorkbenchError))
      ),

      declareRoute(ROUTE_CAPTURE_CHECKPOINT, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const seg = /^\/api\/sessions\/([^/]+)\/checkpoints\/capture$/.exec(url.pathname)
          const rawSessionId = seg?.[1] ? decodeURIComponent(seg[1]) : ""
          const body = yield* readJsonRecord(req)
          const target = yield* resolveAuthorizedTarget(req, rawSessionId, { requireWrite: true })

          const isBaseline = body["isBaseline"] === true
          const rawTurnId = typeof body["turnId"] === "string" ? body["turnId"].trim() : ""
          const turnId = isBaseline ? CHECKPOINT_BASELINE_TURN : rawTurnId
          if (!isValidCheckpointSegment(turnId)) {
            return yield* Effect.fail(new WorkspaceError("Invalid turnId", 400, "invalid_path"))
          }

          let captured
          if (target.plane === "desktop") {
            captured = yield* desktopHub!.captureWorkspaceCheckpoint(target.ownerAccountId, {
              hostId: target.hostId,
              sessionId: target.sessionId,
              turnId,
              isBaseline,
              cwd: target.cwd
            })
          } else if (target.plane === "cloud_sandbox") {
            captured = yield* target.client.captureCheckpoint(target.sessionId, {
              turnId,
              isBaseline
            })
          } else {
            captured = yield* workspace.captureCheckpoint({
              threadId: target.sessionId,
              turnId,
              isBaseline
            })
          }

          if (!isBaseline && captured.status === "ready") {
            const gc: TurnGitCheckpoint = {
              ref: captured.ref,
              ...(captured.baselineRef !== undefined ? { baselineRef: captured.baselineRef } : {}),
              capturedAtMs: captured.capturedAtMs,
              status: "ready",
              source: captured.source,
              repos: captured.repos.map((r) => ({
                dir: r.dir,
                ref: r.ref,
                commitSha: r.commitSha,
                headSha: r.headSha,
                branch: r.branch,
                ...(r.fileCount !== undefined ? { fileCount: r.fileCount } : {}),
                ...(r.additions !== undefined ? { additions: r.additions } : {}),
                ...(r.deletions !== undefined ? { deletions: r.deletions } : {})
              }))
            }
            yield* store
              .saveTurnGitCheckpoint(target.ownerAccountId, turnId, captured.ref, gc)
              .pipe(Effect.catch(() => Effect.succeed(false)))
          }

          return jsonOk(captured)
        }).pipe(Effect.catch(mapWorkbenchError))
      ),

      declareRoute(ROUTE_REWIND_SESSION, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const seg = /^\/api\/sessions\/([^/]+)\/rewind$/.exec(url.pathname)
          const rawSessionId = seg?.[1] ? decodeURIComponent(seg[1]) : ""
          const body = yield* readJsonRecord(req)
          const target = yield* resolveAuthorizedTarget(req, rawSessionId, { requireWrite: true })

          const restoreFiles = body["restoreFiles"] === true
          const createHandoffFork = body["createHandoffFork"] === true
          const explicitRequireIsolated =
            typeof body["requireIsolatedWorktree"] === "boolean"
              ? body["requireIsolatedWorktree"]
              : undefined

          const turns = yield* store.listTurns(target.ownerAccountId, target.sessionId)
          const runningTurn = turns.find(
            (t) => t.state === TURN_STATE_RUNNING || t.state === TURN_STATE_WAITING_APPROVAL
          )
          if (runningTurn) {
            return yield* jsonErr(
              409,
              "Cannot rewind while a turn is still running. Stop the active turn first.",
              "turn_in_progress"
            )
          }

          // Resolve targetOrdinal from explicit targetOrdinal or targetTurnId
          let targetOrdinal: number
          if (typeof body["targetOrdinal"] === "number" && Number.isInteger(body["targetOrdinal"]) && body["targetOrdinal"] >= 0) {
            targetOrdinal = body["targetOrdinal"]
          } else if (typeof body["targetTurnId"] === "string" && body["targetTurnId"].trim().length > 0) {
            const wantId = body["targetTurnId"].trim()
            if (wantId === CHECKPOINT_BASELINE_TURN) {
              targetOrdinal = 0
            } else {
              const found = turns.find((t) => t.id === wantId)
              if (!found) {
                return yield* jsonErr(404, `Turn "${wantId}" not found in session.`, "checkpoint_not_found")
              }
              targetOrdinal = found.ordinal
            }
          } else {
            return yield* jsonErr(
              400,
              "Either targetOrdinal or targetTurnId is required.",
              "invalid_path"
            )
          }

          const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null
          const rawHarness =
            (typeof body["harness"] === "string" ? body["harness"] : undefined) ??
            latestTurn?.request.harness
          const harness: ProviderHarness = isProviderHarness(rawHarness) ? rawHarness : "oa-worker"
          const supportsRollback = supportsHarnessConversationRollback(harness)

          const targetTurn = targetOrdinal > 0 ? turns.find((t) => t.ordinal === targetOrdinal) ?? null : null
          const firstRolledBack = turns.find((t) => t.ordinal > targetOrdinal) ?? null
          const restoredPrompt = firstRolledBack?.request.task

          // Safety contract: NEVER mutate disk if the active provider/harness cannot roll back conversation state!
          if (!supportsRollback) {
            if (!createHandoffFork) {
              return yield* jsonErr(
                409,
                `Provider harness "${harness}" does not support conversation rollback. Refused to mutate workspace files out of sync with provider history. Create a portable handoff fork instead.`,
                "rollback_unsupported",
                {
                  harness,
                  supportsPortableHandoffFork: true
                }
              )
            }

            // Portable handoff fork: create a fresh conversation carrying context up to targetOrdinal without touching disk!
            const forkedSessionId = makeConversationId()
            const baseTitle = (target.conv?.title ?? "Session").trim() || "Session"
            yield* store.createConversation(target.ownerAccountId, {
              id: forkedSessionId,
              title: `${baseTitle} (Handoff @ Turn ${targetOrdinal})`,
              workspace: target.conv?.workspace ?? "",
              sourceDevice: target.conv?.sourceDevice ?? "web",
              ...(target.conv?.teamId ? { teamId: target.conv.teamId } : {}),
              ...(target.conv?.projectId ? { projectId: target.conv.projectId } : {}),
              ...(target.conv?.executionTarget ? { executionTarget: target.conv.executionTarget } : {}),
              ...(target.conv?.desktopHostId ? { desktopHostId: target.conv.desktopHostId } : {})
            })

            const keptTurnIds = new Set(turns.filter((t) => t.ordinal <= targetOrdinal).map((t) => t.id))
            const existingEvents = yield* store.listEvents(target.ownerAccountId, target.sessionId)
            for (const ev of existingEvents) {
              if (!keptTurnIds.has(ev.turn)) continue
              yield* store.appendEvent(target.ownerAccountId, {
                conversation: forkedSessionId,
                turn: ev.turn,
                event: {
                  kind: ev.kind,
                  text: ev.text,
                  toolId: ev.toolId,
                  toolName: ev.toolName,
                  toolArgs: ev.toolArgs,
                  diff: ev.diff,
                  failed: ev.failed,
                  approvalStatus: ev.approvalStatus,
                  stopReason: ev.stopReason,
                  createdAtMs: ev.createdAtMs
                },
                model: ev.model,
                workspace: ev.workspace
              })
            }

            const forkResp: SessionRewindResponse = {
              ok: true,
              sessionId: target.sessionId,
              mode: "handoff_fork",
              targetOrdinal,
              targetTurnId: targetTurn ? targetTurn.id : null,
              restoredFiles: false,
              ...(restoredPrompt !== undefined ? { restoredPrompt } : {}),
              rolledBackTurnIds: [],
              prunedRefs: [],
              forkedSessionId,
              harness,
              supportsPortableHandoffFork: true
            }
            return jsonOk(forkResp)
          }

          const rolledBackTurns = turns.filter((t) => t.ordinal > targetOrdinal)
          const refsToPrune = rolledBackTurns
            .map((t) => t.checkpointRef ?? t.snapshot.gitCheckpoint?.ref ?? buildCheckpointRef(target.sessionId, t.id))
            .filter((r) => r.length > 0)

          let checkpointRef: string | undefined = undefined
          let prunedRefs: ReadonlyArray<string> = []

          if (restoreFiles) {
            checkpointRef =
              targetOrdinal === 0
                ? buildBaselineCheckpointRef(target.sessionId)
                : targetTurn?.checkpointRef ??
                  targetTurn?.snapshot.gitCheckpoint?.ref ??
                  (targetTurn ? buildCheckpointRef(target.sessionId, targetTurn.id) : "")

            if (!checkpointRef) {
              return yield* jsonErr(
                404,
                `No git checkpoint ref is indexed for turn ordinal ${targetOrdinal}.`,
                "checkpoint_not_found"
              )
            }

            const targetTurnId = targetOrdinal === 0 ? CHECKPOINT_BASELINE_TURN : (targetTurn?.id ?? "")

            // Restore workspace files FIRST (Phase 1 pre-flight verifies ref + worktree isolation BEFORE touching disk).
            // If this fails (e.g. 409 shared_workspace or 404 checkpoint_not_found), conversation stays completely intact!
            let restoreRes
            if (target.plane === "desktop") {
              restoreRes = yield* desktopHub!.restoreWorkspaceCheckpoint(target.ownerAccountId, {
                hostId: target.hostId,
                sessionId: target.sessionId,
                turnId: targetTurnId,
                ref: checkpointRef,
                pruneRefs: refsToPrune,
                requireIsolatedWorktree: explicitRequireIsolated ?? true,
                cwd: target.cwd
              })
            } else if (target.plane === "cloud_sandbox") {
              restoreRes = yield* target.client.restoreCheckpoint(target.sessionId, {
                turnId: targetTurnId,
                ref: checkpointRef,
                pruneRefs: refsToPrune,
                requireIsolatedWorktree: explicitRequireIsolated ?? false
              })
            } else {
              restoreRes = yield* workspace.restoreCheckpoint({
                threadId: target.sessionId,
                turnId: targetTurnId,
                ref: checkpointRef,
                pruneRefs: refsToPrune,
                requireIsolatedWorktree: explicitRequireIsolated ?? false
              })
            }
            prunedRefs = restoreRes.prunedRefs
          }

          const rewindResult = yield* store.rewindConversation(
            target.ownerAccountId,
            target.sessionId,
            targetOrdinal
          )

          // Detach live worker & clear in-memory snapshot cache so next turn replays truncated recall
          if (sessionHub?.invalidateSessionCache !== undefined) {
            yield* sessionHub
              .invalidateSessionCache(target.ownerAccountId, target.sessionId)
              .pipe(Effect.ignore)
          }

          const resp: SessionRewindResponse = {
            ok: true,
            sessionId: target.sessionId,
            mode: "rewind",
            targetOrdinal,
            targetTurnId: targetTurn ? targetTurn.id : null,
            restoredFiles: restoreFiles,
            ...(restoredPrompt !== undefined ? { restoredPrompt } : {}),
            ...(checkpointRef !== undefined ? { checkpointRef } : {}),
            rolledBackTurnIds: rewindResult.rolledBackTurnIds,
            prunedRefs: prunedRefs.length > 0 ? prunedRefs : rewindResult.prunedRefs,
            harness
          }
          return jsonOk(resp)
        }).pipe(Effect.catch(mapWorkbenchError))
      )
    ]
  })
)
