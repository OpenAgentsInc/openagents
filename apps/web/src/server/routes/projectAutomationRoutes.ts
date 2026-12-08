/**
 * Project Pull Requests, CI Verification, Autonomous Merge Queue, Post-Deploy Health, and GitHub Webhook HTTP routes.
 */
import { timingSafeEqual } from "node:crypto"
import { Effect, Layer, Option, Schema } from "effect"
import { HttpRouter } from "effect/http"
import { detectSourceControlProvider } from "@openagentsinc/shared/source-control.ts"
import {
  PatchPullRequestRequest,
  UpsertPullRequestRequest
} from "@openagentsinc/shared/teams-projects.ts"
import type { MergeQueuePrItem } from "../AutonomousOrchestrator.ts"
import { GitHubPrError } from "../GitHubPrService.ts"
import {
  parseGitHubWebhookPayload,
  processGitHubWebhookEvent,
  verifyGitHubWebhookSignature
} from "../GitHubWebhookService.ts"
import {
  extractProjectPathPolicy,
  postWebhookCoordinatorRollup
} from "../ProjectLifecycle.ts"
import { ProjectWorkspaceStoreError } from "../ProjectWorkspaceStore.ts"
import { executeWithSideEffectOutbox } from "../SideEffectOutbox.ts"
import { SourceControlError } from "../sourceControl/index.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  readSessionId,
  resolveSandboxCallbackUrl
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_UPSERT_PR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs",
  authScope: "team_member",
  summary: "Create a GitHub pull request or link/sync an existing pull request to a project"
}

const ROUTE_SYNC_PRS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/sync",
  authScope: "team_member",
  summary: "Sync open pull request CI/review status and trigger auto-merge or CI auto-fix turns"
}

const ROUTE_MERGE_PR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/merge",
  authScope: "team_member",
  summary: "Merge a tracked GitHub or GitLab pull request with outbox idempotency and auto-settle"
}

const ROUTE_PATCH_PR: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/projects/:id/prs/:prId",
  authScope: "team_member",
  summary: "Update tracked pull request status or automation flags"
}

const ROUTE_VERIFY_PR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/verify",
  authScope: "team_member",
  summary: "Spawn an independent verifier agent run for a project pull request"
}

const ROUTE_PROCESS_MERGE_QUEUE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/merge-queue/process",
  authScope: "team_member",
  summary: "Process the autonomous merge queue for a project"
}

const ROUTE_VERIFY_HEALTH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/health/verify",
  authScope: "team_member",
  summary: "Run a post-deploy health smoke check and pause project on consecutive breaks"
}

const ROUTE_INTERNAL_MERGE_QUEUE_TICK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/projects/merge-queue/tick",
  authScope: "internal_secret",
  summary: "Process autonomous merge queues across active projects from Convex cron tick"
}

const ROUTE_GITHUB_WEBHOOK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/github",
  authScope: "public",
  summary: "Verify HMAC-SHA256 GitHub webhook deliveries and drive PR CI/review/merge automation"
}

export const PROJECT_AUTOMATION_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_UPSERT_PR,
  ROUTE_SYNC_PRS,
  ROUTE_MERGE_PR,
  ROUTE_PATCH_PR,
  ROUTE_VERIFY_PR,
  ROUTE_PROCESS_MERGE_QUEUE,
  ROUTE_VERIFY_HEALTH,
  ROUTE_INTERNAL_MERGE_QUEUE_TICK,
  ROUTE_GITHUB_WEBHOOK
]

export const ProjectAutomationRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      store,
      hub,
      teamProjectStore,
      projectWorkspaceStore,
      ghPrService,
      autonomousOrchestrator,
      projectCoordinator,
      sourceControlRegistryOpt,
      webhookStateStore,
      authenticate
    } = yield* ApiRouteSharedContext

    return [
      declareRoute(
        ROUTE_UPSERT_PR,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpsertPullRequestRequest, req)

            if (payload.createOnGitHub === true) {
              const branchName = (payload.branchName ?? "").trim()
              if (branchName.length === 0) {
                return yield* jsonError(
                  400,
                  "branchName is required to create a GitHub pull request."
                )
              }
              const token = yield* ghPrService.resolveToken(principal.accountId, principal)
              if (!token) {
                return yield* jsonError(
                  412,
                  "Connect GitHub in Environments to create pull requests on GitHub."
                )
              }
              const headerIdemKey =
                typeof req.headers["idempotency-key"] === "string" &&
                req.headers["idempotency-key"].trim().length > 0
                  ? req.headers["idempotency-key"].trim()
                  : undefined
              const prCreateArgs = {
                repoSlug: payload.repoSlug,
                title: payload.title,
                head: branchName,
                ...(payload.baseBranch !== undefined ? { base: payload.baseBranch } : {}),
                ...(payload.body !== undefined ? { body: payload.body } : {}),
                ...(payload.draft !== undefined ? { draft: payload.draft } : {})
              }
              const latestTurn = payload.conversationId
                ? yield* store
                    .getLatestTurn(principal.accountId, payload.conversationId)
                    .pipe(Effect.orElseSucceed(() => null))
                : null
              const created = latestTurn
                ? yield* executeWithSideEffectOutbox(store, {
                    ctx: {
                      accountId: principal.accountId,
                      conversationId: payload.conversationId,
                      turnId: latestTurn.id,
                      ...(headerIdemKey !== undefined ? { idempotencyKey: headerIdemKey } : {}),
                      sourceDevice: "control_plane"
                    },
                    target: "github",
                    toolName: "github.create_pull_request",
                    args: prCreateArgs,
                    summary: `Create PR ${payload.repoSlug} (${branchName})`,
                    execute: (idempotencyKey) =>
                      ghPrService.createPullRequest(token, { ...prCreateArgs, idempotencyKey }),
                    extractReceipt: (prDoc) => ({
                      status: "committed",
                      externalId: `${prDoc.repoSlug}#${prDoc.prNumber}`,
                      ...(prDoc.headSha ? { commitSha: prDoc.headSha } : {}),
                      httpStatus: 201
                    })
                  })
                : yield* ghPrService.createPullRequest(token, {
                    ...prCreateArgs,
                    ...(headerIdemKey !== undefined ? { idempotencyKey: headerIdemKey } : {})
                  })
              const pr = yield* projectWorkspaceStore.upsertPullRequest(principal.accountId, id, {
                conversationId: payload.conversationId,
                repoSlug: created.repoSlug,
                prNumber: created.prNumber,
                title: created.title,
                url: created.url,
                branchName: created.branchName,
                status: created.status,
                additions: created.additions,
                deletions: created.deletions,
                ciPassed: created.ciPassed,
                ciInProgress: created.ciInProgress,
                ciFailed: created.ciFailed,
                ...(payload.autoFixCi !== undefined ? { autoFixCi: payload.autoFixCi } : {}),
                ...(payload.autoMerge !== undefined ? { autoMerge: payload.autoMerge } : {})
              })
              return yield* jsonResponse({ pr, githubCreated: true }, 201)
            }

            if (
              payload.prNumber === undefined ||
              !Number.isFinite(payload.prNumber) ||
              payload.prNumber <= 0
            ) {
              return yield* jsonError(
                400,
                "Provide a valid prNumber or set createOnGitHub: true with branchName."
              )
            }

            let mergedPayload = payload
            const token = yield* ghPrService.resolveToken(principal.accountId, principal)
            if (token) {
              const synced = yield* ghPrService
                .syncPullRequest(token, {
                  repoSlug: payload.repoSlug,
                  prNumber: Math.floor(payload.prNumber)
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (synced) {
                mergedPayload = {
                  ...payload,
                  repoSlug: synced.repoSlug,
                  prNumber: synced.prNumber,
                  title: payload.title.trim().length > 0 ? payload.title : synced.title,
                  url: synced.url,
                  branchName: synced.branchName || payload.branchName,
                  status: synced.status,
                  additions: synced.additions,
                  deletions: synced.deletions,
                  ciPassed: synced.ciPassed,
                  ciInProgress: synced.ciInProgress,
                  ciFailed: synced.ciFailed
                }
              }
            }
            const pr = yield* projectWorkspaceStore.upsertPullRequest(
              principal.accountId,
              id,
              mergedPayload
            )
            return yield* jsonResponse({ pr }, 201)
          }).pipe(
            Effect.catch((err) =>
              err instanceof GitHubPrError ? jsonError(err.status, err.message) : mapAnyError(err)
            )
          )
      ),

      declareRoute(
        ROUTE_SYNC_PRS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            const token = yield* ghPrService.resolveToken(principal.accountId, principal)
            if (!token) {
              return yield* jsonError(
                412,
                "Connect GitHub in Environments to sync pull request status and CI checks."
              )
            }
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const openPrs = workspaceData.pullRequests.filter(
              (p) => p.status !== "merged" && p.status !== "closed"
            )
            const updatedPrs = []
            const autoFixedPrIds: Array<string> = []
            const autoMergedPrIds: Array<string> = []
            const errors: Array<{ readonly prId: string; readonly message: string }> = []

            for (const pr of openPrs) {
              const syncRes = yield* ghPrService
                .syncPullRequest(token, { repoSlug: pr.repoSlug, prNumber: pr.prNumber })
                .pipe(Effect.result)
              if (syncRes._tag === "Failure") {
                errors.push({ prId: pr.id, message: syncRes.failure.message })
                continue
              }
              const synced = syncRes.success
              const directive = ghPrService.evaluatePrAutomation(pr, synced)
              let nextStatus = synced.status

              if (directive.shouldAutoMerge) {
                const autoMergeArgs = {
                  repoSlug: pr.repoSlug,
                  prNumber: pr.prNumber,
                  ...extractProjectPathPolicy(workspaceData.project)
                }
                const latestPrTurn = pr.conversationId
                  ? yield* store
                      .getLatestTurn(principal.accountId, pr.conversationId)
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
                const mergeRes = yield* (
                  latestPrTurn
                    ? executeWithSideEffectOutbox(store, {
                        ctx: {
                          accountId: principal.accountId,
                          conversationId: pr.conversationId,
                          turnId: latestPrTurn.id,
                          sourceDevice: "control_plane"
                        },
                        target: "github",
                        toolName: "github.merge_pull_request",
                        args: autoMergeArgs,
                        summary: `Auto-merge ${pr.repoSlug}#${pr.prNumber}`,
                        execute: (idempotencyKey) =>
                          ghPrService.mergePullRequest(token, { ...autoMergeArgs, idempotencyKey }),
                        extractReceipt: (m) => ({
                          status: "committed",
                          externalId: `${pr.repoSlug}#${pr.prNumber}`,
                          ...(m.sha ? { commitSha: m.sha } : {}),
                          httpStatus: 200
                        })
                      })
                    : ghPrService.mergePullRequest(token, autoMergeArgs)
                ).pipe(Effect.result)
                if (mergeRes._tag === "Success") {
                  nextStatus = "merged"
                  autoMergedPrIds.push(pr.id)
                } else {
                  errors.push({ prId: pr.id, message: mergeRes.failure.message })
                }
              }

              const patched = yield* projectWorkspaceStore
                .updatePullRequest(principal.accountId, id, pr.id, {
                  status: nextStatus,
                  title: synced.title,
                  additions: synced.additions,
                  deletions: synced.deletions,
                  ciPassed: synced.ciPassed,
                  ciInProgress: synced.ciInProgress,
                  ciFailed: synced.ciFailed
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (patched) updatedPrs.push(patched)

              if (directive.shouldAutoFixCi && directive.autoFixPrompt) {
                yield* hub
                  .startTurn(
                    pr.conversationId,
                    { task: directive.autoFixPrompt, projectId: id },
                    {
                      accountId: principal.accountId,
                      accountKind: principal.kind,
                      workosUserId: principal.workosUserId,
                      organizationId: principal.organizationId,
                      label: principal.label,
                      email: principal.email,
                      callbackUrl
                    }
                  )
                  .pipe(Effect.ignore)
                autoFixedPrIds.push(pr.id)
              }
            }

            return yield* jsonResponse(
              {
                prs: updatedPrs,
                syncedCount: updatedPrs.length,
                autoFixedPrIds,
                autoMergedPrIds,
                errors
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_MERGE_PR,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const prId = (params["prId"] ?? "").trim()
            if (prId.length === 0) return yield* jsonError(400, "Invalid PR id")

            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            const targetPr = workspaceData.pullRequests.find((p) => p.id === prId)
            if (!targetPr) return yield* jsonError(404, "Pull request not found")

            const prProvider = detectSourceControlProvider({
              url: targetPr.url,
              repoSlug: targetPr.repoSlug
            })
            const gitlabDriver =
              prProvider === "gitlab" && sourceControlRegistryOpt._tag === "Some"
                ? sourceControlRegistryOpt.value.getDriver("gitlab")
                : null

            const token = gitlabDriver
              ? yield* gitlabDriver.resolveToken(principal.accountId, principal)
              : yield* ghPrService.resolveToken(principal.accountId, principal)
            if (!token) {
              return yield* jsonError(
                412,
                gitlabDriver
                  ? "Connect GitLab credentials to merge merge requests directly on GitLab."
                  : "Connect GitHub in Environments to merge pull requests directly on GitHub."
              )
            }

            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const bodyRec =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const rawMethod = bodyRec["mergeMethod"]
            const mergeMethod: "squash" | "merge" | "rebase" | undefined =
              rawMethod === "squash" || rawMethod === "merge" || rawMethod === "rebase"
                ? rawMethod
                : undefined
            const commitTitle =
              typeof bodyRec["commitTitle"] === "string" && bodyRec["commitTitle"].trim().length > 0
                ? bodyRec["commitTitle"].trim()
                : undefined

            const headerIdemKey =
              typeof req.headers["idempotency-key"] === "string" &&
              req.headers["idempotency-key"].trim().length > 0
                ? req.headers["idempotency-key"].trim()
                : undefined
            const pathPolicy = extractProjectPathPolicy(workspaceData.project)
            const mergeArgs = {
              repoSlug: targetPr.repoSlug,
              prNumber: targetPr.prNumber,
              ...(mergeMethod !== undefined ? { mergeMethod } : {}),
              ...(commitTitle !== undefined ? { commitTitle } : {}),
              ...pathPolicy
            }
            const latestPrTurn = targetPr.conversationId
              ? yield* store
                  .getLatestTurn(principal.accountId, targetPr.conversationId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null
            const executeMerge = (
              idempotencyKey?: string
            ): Effect.Effect<
              { readonly merged: boolean; readonly sha: string | null; readonly message: string },
              GitHubPrError | SourceControlError
            > =>
              gitlabDriver
                ? gitlabDriver.mergePullRequest(token, {
                    ...mergeArgs,
                    ...(idempotencyKey !== undefined ? { idempotencyKey } : {})
                  })
                : ghPrService.mergePullRequest(token, {
                    ...mergeArgs,
                    ...(idempotencyKey !== undefined ? { idempotencyKey } : {})
                  })
            const merged = latestPrTurn
              ? yield* executeWithSideEffectOutbox(store, {
                  ctx: {
                    accountId: principal.accountId,
                    conversationId: targetPr.conversationId,
                    turnId: latestPrTurn.id,
                    ...(headerIdemKey !== undefined ? { idempotencyKey: headerIdemKey } : {}),
                    sourceDevice: "control_plane"
                  },
                  target: gitlabDriver ? "gitlab" : "github",
                  toolName: gitlabDriver
                    ? "gitlab.merge_pull_request"
                    : "github.merge_pull_request",
                  args: mergeArgs,
                  summary: `Merge ${targetPr.repoSlug}${gitlabDriver ? "!" : "#"}${targetPr.prNumber}`,
                  execute: (idempotencyKey) => executeMerge(idempotencyKey),
                  extractReceipt: (m) => ({
                    status: "committed",
                    externalId: `${targetPr.repoSlug}${gitlabDriver ? "!" : "#"}${targetPr.prNumber}`,
                    ...(m.sha ? { commitSha: m.sha } : {}),
                    httpStatus: 200
                  })
                })
              : yield* executeMerge(headerIdemKey)
            const updated = yield* projectWorkspaceStore.updatePullRequest(
              principal.accountId,
              id,
              prId,
              { status: "merged" }
            )
            yield* store
              .autoSettleByPrMerge(principal.accountId, {
                ...(targetPr.conversationId ? { conversationId: targetPr.conversationId } : {}),
                ...(targetPr.branchName ? { branchName: targetPr.branchName } : {}),
                projectId: id
              })
              .pipe(Effect.catch(() => Effect.void))
            return yield* jsonResponse(
              {
                pr: updated,
                sha: merged.sha,
                message: merged.message
              },
              200
            )
          }).pipe(
            Effect.catch((err) =>
              err instanceof GitHubPrError || err instanceof SourceControlError
                ? jsonError(err.status, err.message)
                : mapAnyError(err)
            )
          )
      ),

      declareRoute(
        ROUTE_PATCH_PR,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const prId = (params["prId"] ?? "").trim()
            if (prId.length === 0) return yield* jsonError(400, "Invalid PR id")
            const payload = yield* decodeJsonBody(PatchPullRequestRequest, req)
            const pr = yield* projectWorkspaceStore.updatePullRequest(
              principal.accountId,
              id,
              prId,
              payload
            )
            if (!pr) return yield* jsonError(404, "Pull request not found")
            return yield* jsonResponse({ pr }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_VERIFY_PR,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const prId = (params["prId"] ?? "").trim()
            if (prId.length === 0) return yield* jsonError(400, "Invalid PR id")
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const bodyRec =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const headSha =
              typeof bodyRec["headSha"] === "string" && bodyRec["headSha"].trim().length > 0
                ? bodyRec["headSha"].trim()
                : undefined
            const verificationCommands = Array.isArray(bodyRec["verificationCommands"])
              ? bodyRec["verificationCommands"].filter((c): c is string => typeof c === "string")
              : undefined
            const res = yield* projectCoordinator.spawnIndependentVerifierForPr(
              principal.accountId,
              id,
              prId,
              {
                ...(headSha !== undefined ? { headSha } : {}),
                ...(verificationCommands !== undefined ? { verificationCommands } : {})
              }
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PROCESS_MERGE_QUEUE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const bodyRec =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const postDeployBaseUrl =
              typeof bodyRec["postDeployBaseUrl"] === "string" &&
              bodyRec["postDeployBaseUrl"].trim().length > 0
                ? bodyRec["postDeployBaseUrl"].trim()
                : undefined
            const res = yield* projectCoordinator.processProjectMergeQueue(principal.accountId, id, {
              ...(postDeployBaseUrl !== undefined ? { postDeployBaseUrl } : {})
            })
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_VERIFY_HEALTH,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(
              Schema.Struct({
                baseUrl: Schema.String,
                conversationId: Schema.optional(Schema.NullOr(Schema.String)),
                prNumber: Schema.optional(Schema.Number),
                repoSlug: Schema.optional(Schema.String),
                mergeSha: Schema.optional(Schema.NullOr(Schema.String)),
                timeoutMs: Schema.optional(Schema.Number),
                pauseThreshold: Schema.optional(Schema.Number)
              }),
              req
            )
            const res = yield* projectCoordinator.runPostDeployHealthCheck(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_MERGE_QUEUE_TICK,
        (req) =>
          Effect.gen(function*() {
            const expectedSecret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim()
            if (expectedSecret.length === 0) {
              return yield* jsonError(503, "internal_secret_unconfigured")
            }
            const direct = (req.headers["x-oa-convex-secret"] ?? "").trim()
            const authHeader = (req.headers["authorization"] ?? "").trim()
            const presented =
              direct.length > 0
                ? direct
                : /^bearer\s+/i.test(authHeader)
                  ? authHeader.replace(/^bearer\s+/i, "").trim()
                  : ""
            const expectedBuf = Buffer.from(expectedSecret, "utf8")
            const presentedBuf = Buffer.from(presented, "utf8")
            if (
              presentedBuf.length !== expectedBuf.length ||
              !timingSafeEqual(presentedBuf, expectedBuf)
            ) {
              return yield* jsonError(401, "unauthorized")
            }

            const payload = yield* decodeJsonBody(
              Schema.Struct({
                projects: Schema.Array(
                  Schema.Struct({
                    projectId: Schema.String,
                    accountId: Schema.String
                  })
                ),
                postDeployBaseUrl: Schema.optional(Schema.String)
              }),
              req
            )

            let mergedCount = 0
            const results: Array<{
              readonly projectId: string
              readonly status: string
              readonly mergedPrNumber: number | null
              readonly notifiedSiblings: number
              readonly escalatedCount: number
              readonly postDeployHealthy?: boolean | undefined
              readonly error?: string | undefined
            }> = []

            for (const item of payload.projects) {
              const res = yield* projectCoordinator
                .processProjectMergeQueue(item.accountId, item.projectId, {
                  ...(payload.postDeployBaseUrl !== undefined
                    ? { postDeployBaseUrl: payload.postDeployBaseUrl }
                    : {})
                })
                .pipe(Effect.result)
              if (res._tag === "Success") {
                if (res.success.queue.status === "merged") {
                  mergedCount += 1
                }
                results.push({
                  projectId: item.projectId,
                  status: res.success.queue.status,
                  mergedPrNumber: res.success.queue.mergedPr?.prNumber ?? null,
                  notifiedSiblings: res.success.queue.notifiedSiblings.length,
                  escalatedCount: res.success.queue.escalatedPrs.length,
                  ...(res.success.postDeployHealth !== undefined
                    ? { postDeployHealthy: res.success.postDeployHealth.report.healthy }
                    : {})
                })
              } else {
                results.push({
                  projectId: item.projectId,
                  status: "error",
                  mergedPrNumber: null,
                  notifiedSiblings: 0,
                  escalatedCount: 0,
                  error: res.failure.message
                })
              }
            }

            return yield* jsonResponse(
              {
                ok: true,
                processedProjects: payload.projects.length,
                mergedCount,
                results
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GITHUB_WEBHOOK,
        (req) =>
          Effect.gen(function*() {
            const secret = (process.env["OA_GITHUB_WEBHOOK_SECRET"] ?? "").trim()
            if (secret.length === 0) {
              return yield* jsonError(503, "github_webhook_secret_unconfigured")
            }
            const rawBody = yield* req.text.pipe(
              Effect.mapError(
                () => new ProjectWorkspaceStoreError("Unable to read webhook body", 400)
              )
            )
            const signature256 = req.headers["x-hub-signature-256"]
            if (
              !verifyGitHubWebhookSignature({
                rawBody,
                signature256Header: signature256,
                secret
              })
            ) {
              return yield* jsonError(401, "invalid_github_signature")
            }
            const parsedOpt = yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(Schema.Unknown)
            )(rawBody).pipe(Effect.option)
            if (Option.isNone(parsedOpt)) {
              return yield* jsonError(400, "invalid_json")
            }
            const parsedJson = parsedOpt.value
            const eventName = (req.headers["x-github-event"] ?? "").trim()
            const deliveryId = (req.headers["x-github-delivery"] ?? "").trim() || undefined
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const parsedEvent = parseGitHubWebhookPayload(eventName, parsedJson)
            const result = yield* processGitHubWebhookEvent(
              {
                findTrackedPullRequests: (query) =>
                  projectWorkspaceStore.findPullRequestsByRepo
                    ? projectWorkspaceStore
                        .findPullRequestsByRepo(query)
                        .pipe(Effect.orElseSucceed(() => []))
                    : Effect.succeed([]),
                updatePullRequest: (accountId, projectId, prId, patch) =>
                  projectWorkspaceStore
                    .updatePullRequest(accountId, projectId, prId, patch)
                    .pipe(Effect.orElseSucceed(() => null)),
                dispatchThreadTurn: ({ accountId, projectId, conversationId, prompt }) =>
                  hub
                    .startTurn(
                      conversationId,
                      { task: prompt, projectId },
                      { accountId, accountKind: "person", callbackUrl }
                    )
                    .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                tryAutoMergePr: ({ accountId, projectId, pr }) =>
                  Effect.gen(function*() {
                    const token = yield* ghPrService.resolveToken(accountId)
                    if (!token) {
                      return { merged: false, error: "github_token_unavailable" }
                    }
                    const proj = yield* teamProjectStore
                      .getProject(accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    const mergeRes = yield* ghPrService
                      .mergePullRequest(token, {
                        repoSlug: pr.repoSlug,
                        prNumber: pr.prNumber,
                        ...extractProjectPathPolicy(proj)
                      })
                      .pipe(Effect.result)
                    if (mergeRes._tag === "Success") {
                      return { merged: true }
                    }
                    return { merged: false, error: mergeRes.failure.message }
                  }),
                spawnIndependentVerifier: ({ accountId, projectId, pr, headSha }) =>
                  Effect.gen(function*() {
                    const ws = yield* projectWorkspaceStore
                      .getWorkspace(accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    if (!ws || ws.project.paused === true || ws.project.archived === true) {
                      return { status: "skipped_paused" }
                    }
                    const res = yield* autonomousOrchestrator
                      .spawnIndependentVerifier({
                        accountId,
                        projectId,
                        projectName: ws.project.name,
                        repoSlug: pr.repoSlug,
                        prId: pr.id,
                        prNumber: pr.prNumber,
                        prTitle: pr.title,
                        branchName: pr.branchName,
                        ...(headSha !== null ? { headSha } : {}),
                        ...(pr.conversationId ? { authorConversationId: pr.conversationId } : {}),
                        ...(ws.project.allowedPathGlobs !== undefined
                          ? { allowedPathGlobs: ws.project.allowedPathGlobs }
                          : {}),
                        ...(ws.project.forbiddenPathGlobs !== undefined
                          ? { forbiddenPathGlobs: ws.project.forbiddenPathGlobs }
                          : {}),
                        ...(ws.project.threadModel || ws.project.defaultModel
                          ? {
                              model:
                                (ws.project.threadModel ?? ws.project.defaultModel) || undefined
                            }
                          : {}),
                        ...(ws.project.threadEffort ? { effort: ws.project.threadEffort } : {})
                      })
                      .pipe(
                        Effect.map((r) => ({
                          status: r.status,
                          runId: r.run?.runId ?? null,
                          verifierConversationId: r.run?.verifierConversationId ?? null
                        })),
                        Effect.orElseSucceed(() => ({
                          status: "error",
                          runId: null,
                          verifierConversationId: null
                        }))
                      )
                    return res
                  }),
                processMergeQueue: ({ accountId, projectId, triggerPr }) =>
                  Effect.gen(function*() {
                    const ws = yield* projectWorkspaceStore
                      .getWorkspace(accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    if (!ws || ws.project.paused === true || ws.project.archived === true) {
                      return {
                        status: "idle",
                        merged: false,
                        error: "project_paused_or_missing"
                      }
                    }
                    const byId = new Map<string, MergeQueuePrItem>()
                    for (const item of ws.pullRequests) {
                      byId.set(item.id, {
                        prId: item.id,
                        prNumber: item.prNumber,
                        repoSlug: item.repoSlug,
                        branchName: item.branchName,
                        status: item.status,
                        ciPassed: item.ciPassed,
                        ciFailed: item.ciFailed,
                        ciInProgress: item.ciInProgress,
                        autoMerge: item.autoMerge,
                        updatedAtMs: item.updatedAtMs,
                        projectId: item.projectId,
                        accountId,
                        conversationId: item.conversationId,
                        title: item.title,
                        url: item.url
                      })
                    }
                    byId.set(triggerPr.id, {
                      prId: triggerPr.id,
                      prNumber: triggerPr.prNumber,
                      repoSlug: triggerPr.repoSlug,
                      branchName: triggerPr.branchName,
                      status: triggerPr.status,
                      ciPassed: triggerPr.ciPassed,
                      ciFailed: triggerPr.ciFailed,
                      ciInProgress: triggerPr.ciInProgress,
                      autoMerge: triggerPr.autoMerge,
                      updatedAtMs: triggerPr.updatedAtMs,
                      projectId: triggerPr.projectId,
                      accountId,
                      conversationId: triggerPr.conversationId,
                      title: triggerPr.title,
                      url: triggerPr.url
                    })
                    const consecutiveMainBreaks =
                      yield* autonomousOrchestrator.getPostDeployConsecutiveFailures(projectId)
                    const queueRes = yield* autonomousOrchestrator
                      .processMergeQueue({
                        accountId,
                        projectId,
                        candidates: Array.from(byId.values()),
                        budgetState: {
                          consecutiveMainBreaks,
                          ...(ws.project.dailyBudgetUsd !== undefined
                            ? { dailyBudgetUsd: ws.project.dailyBudgetUsd }
                            : {})
                        }
                      })
                      .pipe(Effect.result)
                    if (queueRes._tag === "Failure") {
                      return {
                        status: "merge_failed",
                        merged: false,
                        error: queueRes.failure.message
                      }
                    }
                    const q = queueRes.success
                    return {
                      status: q.status,
                      merged: q.status === "merged",
                      mergedPrId: q.mergedPr?.prId ?? null,
                      mergedPrNumber: q.mergedPr?.prNumber ?? null,
                      mergeSha: q.mergeSha,
                      notifiedSiblingCount: q.notifiedSiblings.length,
                      escalatedCount: q.escalatedPrs.length,
                      ...(q.reason !== undefined ? { error: q.reason } : {})
                    }
                  }),
                verifyPostDeployHealth: ({ accountId, projectId, pr, mergeSha }) =>
                  Effect.gen(function*() {
                    const healthBaseUrl = (process.env["OA_POST_DEPLOY_HEALTH_URL"] ?? "").trim()
                    if (healthBaseUrl.length === 0) return null
                    const smoke = yield* autonomousOrchestrator.runPostDeploySmokeGate({
                      accountId,
                      projectId,
                      baseUrl: healthBaseUrl,
                      conversationId: pr.conversationId,
                      prNumber: pr.prNumber,
                      repoSlug: pr.repoSlug,
                      mergeSha
                    })
                    return {
                      healthy: smoke.report.healthy,
                      consecutiveFailures: smoke.report.consecutiveFailures,
                      shouldPauseProject: smoke.report.shouldPauseProject,
                      escalatedToUser: smoke.escalatedToUser,
                      projectPaused: smoke.projectPaused,
                      summary: smoke.report.summary
                    }
                  }),
                resolveMaxFixIterationsPerPr: ({ accountId, projectId }) =>
                  teamProjectStore
                    .getProject(accountId, projectId)
                    .pipe(
                      Effect.map((proj) => proj?.maxFixIterationsPerPr),
                      Effect.orElseSucceed(() => undefined)
                    ),
                updateThreadState: ({
                  accountId,
                  projectId,
                  conversationId,
                  triageState,
                  triageSummary,
                  blockedQuestion
                }) =>
                  projectWorkspaceStore
                    .updateThreadState(accountId, projectId, conversationId, {
                      triageState,
                      triageSummary,
                      blockedQuestion
                    })
                    .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                onPrMergedAutoSettle: ({
                  accountId,
                  projectId,
                  conversationId,
                  branchName
                }) =>
                  store
                    .autoSettleByPrMerge(accountId, {
                      ...(conversationId ? { conversationId } : {}),
                      ...(branchName ? { branchName } : {}),
                      projectId
                    })
                    .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                onCoordinatorRollup: ({
                  accountId,
                  projectId,
                  kind,
                  repoSlug,
                  prNumber,
                  summary,
                  conversationId
                }) =>
                  postWebhookCoordinatorRollup(
                    { workspaceStore: projectWorkspaceStore, eventStore: store },
                    {
                      accountId,
                      projectId,
                      kind,
                      repoSlug,
                      prNumber,
                      summary,
                      conversationId
                    }
                  ).pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                stateStore: webhookStateStore
              },
              parsedEvent,
              { ...(deliveryId !== undefined ? { deliveryId } : {}) }
            )
            return yield* jsonResponse(
              {
                ok: true,
                event: parsedEvent.kind,
                matchedPrCount: result.matchedPrCount,
                duplicate: result.duplicate,
                actions: result.actions
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
