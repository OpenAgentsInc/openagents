import { Effect, Option, Redacted, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { loadSourceControlEnvConfig, loadSourceControlEnvConfigEffect } from "../ServerEnvConfig.ts"
import {
  buildWorkOnIssuePrompt,
  defaultBranchNameForIssue,
  filterInboxIssues,
  IssueListStateFilter,
  IssueTrackerKind,
  type InboxIssueEntry,
  type InboxIssueProjectOption,
  type InboxIssuesResponse,
  type InboxIssueTrackerStatus,
  type IssueDetail,
  type IssueListResult,
  type IssueSummary
} from "@openagentsinc/shared/issue-trackers.ts"
import {
  buildWorkOnPrPrompt,
  computeInboxPullRequestCounts,
  detectSourceControlProvider,
  filterAndSortInboxPullRequests,
  parseGitLabRepoSlug,
  SubmitPullRequestReviewInput,
  type InboxProjectOption,
  type InboxPullRequestEntry,
  type InboxPullRequestsResponse,
  type PullRequestDetail,
  type PullRequestInboxSort,
  type PullRequestInboxStateFilter,
  type SourceControlProviderKind
} from "@openagentsinc/shared/source-control.ts"
import type { ProjectConnector, ProjectPullRequest, ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { Auth, AuthError } from "../Auth.ts"
import { GitHubConnectionStore } from "../GitHubConnectionStore.ts"
import { GitHubWebhookStateStore } from "../GitHubWebhookService.ts"
import {
  IssueThreadLinkStore,
  IssueTrackerError,
  IssueTrackerRegistry,
  type IssueTrackerCredential
} from "../issueTrackers/index.ts"
import { ProjectWorkspaceStore, ProjectWorkspaceStoreError } from "../ProjectWorkspaceStore.ts"
import { SessionHub } from "../SessionHub.ts"
import {
  parseGitLabWebhookEvent,
  processGitLabWebhookEvent,
  PullRequestReviewGuideError,
  PullRequestReviewGuideService,
  SourceControlError,
  SourceControlRegistry,
  verifyGitLabWebhookToken,
  type ReviewGuideLlmProvider
} from "../sourceControl/index.ts"
import { TeamProjectStore, TeamProjectStoreError } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_PR_DETAIL: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/prs/:prId/detail",
  authScope: "authenticated",
  summary: "Fetch full multi-forge pull/merge request detail, diff, checks, and review threads"
}

const ROUTE_PR_SUBMIT_REVIEW: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/reviews",
  authScope: "authenticated",
  summary: "Submit a pull/merge request review with optional inline diff line comments"
}

const ROUTE_PR_ADD_COMMENT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/comments",
  authScope: "authenticated",
  summary: "Post a top-level comment on a pull/merge request"
}

const ROUTE_PR_REPLY_THREAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/threads/:threadId/reply",
  authScope: "authenticated",
  summary: "Reply to an inline pull/merge request review thread"
}

const ROUTE_PR_RESOLVE_THREAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/threads/:threadId/resolve",
  authScope: "authenticated",
  summary: "Resolve or unresolve an inline pull/merge request review thread"
}

const ROUTE_PR_UPDATE_REVIEWERS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/reviewers",
  authScope: "authenticated",
  summary: "Add or remove reviewers on a pull/merge request"
}

const ROUTE_PR_UPDATE_LABELS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/labels",
  authScope: "authenticated",
  summary: "Update labels on a pull/merge request"
}

const ROUTE_PR_GET_REVIEW_GUIDE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/prs/:prId/review-guide",
  authScope: "authenticated",
  summary: "Fetch cached AI pull/merge request review guide and stale head status"
}

const ROUTE_PR_GENERATE_REVIEW_GUIDE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/review-guide",
  authScope: "authenticated",
  summary: "Generate an ordered AI pull/merge request review guide using connected Claude/Codex/Gemini"
}

const ROUTE_PR_WORK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/prs/:prId/work",
  authScope: "authenticated",
  summary: "Spawn an isolated project worktree thread to work on a pull/merge request"
}

const ROUTE_GITLAB_WEBHOOK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/gitlab",
  authScope: "public",
  summary: "Receive signed GitLab Merge Request, Pipeline, and Note webhooks (X-Gitlab-Token verified)"
}

const ROUTE_ISSUES_LIST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/issues",
  authScope: "authenticated",
  summary: "List unified issues across GitHub, GitLab, Linear, and Jira with bidirectional thread links"
}

const ROUTE_ISSUES_CREATE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/issues",
  authScope: "authenticated",
  summary: "Create a new issue in GitHub, GitLab, Linear, or Jira"
}

const ROUTE_ISSUE_DETAIL: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/issues/:tracker/:key",
  authScope: "authenticated",
  summary: "Fetch full issue detail, timeline, transitions, linked PRs, and linked threads"
}

const ROUTE_ISSUE_COMMENT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/issues/:tracker/:key/comments",
  authScope: "authenticated",
  summary: "Post a comment (or Jira Service Management internal note) on an issue"
}

const ROUTE_ISSUE_TRANSITION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/issues/:tracker/:key/transition",
  authScope: "authenticated",
  summary: "Transition an issue to another state in its configured tracker"
}

const ROUTE_ISSUE_WORK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/issues/:tracker/:key/work",
  authScope: "authenticated",
  summary: "One-click Work on issue: spawn a project thread and link it bidirectionally to the issue"
}

const ROUTE_ISSUE_LINK_THREAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/issues/:tracker/:key/link-thread",
  authScope: "authenticated",
  summary: "Link or unlink an existing project thread bidirectionally with an issue"
}

const ROUTE_INBOX_PULL_REQUESTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/inbox/pull-requests",
  authScope: "authenticated",
  summary: "Aggregate tracked pull/merge requests across all accessible projects with search, state, project, and sort filters"
}

const ROUTE_INBOX_ISSUES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/inbox/issues",
  authScope: "authenticated",
  summary: "Aggregate tracked issues across all accessible projects and configured trackers (GitHub, GitLab, Linear, Jira)"
}

export const SOURCE_CONTROL_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_PR_DETAIL,
  ROUTE_PR_SUBMIT_REVIEW,
  ROUTE_PR_ADD_COMMENT,
  ROUTE_PR_REPLY_THREAD,
  ROUTE_PR_RESOLVE_THREAD,
  ROUTE_PR_UPDATE_REVIEWERS,
  ROUTE_PR_UPDATE_LABELS,
  ROUTE_PR_GET_REVIEW_GUIDE,
  ROUTE_PR_GENERATE_REVIEW_GUIDE,
  ROUTE_PR_WORK,
  ROUTE_GITLAB_WEBHOOK,
  ROUTE_ISSUES_LIST,
  ROUTE_ISSUES_CREATE,
  ROUTE_ISSUE_DETAIL,
  ROUTE_ISSUE_COMMENT,
  ROUTE_ISSUE_TRANSITION,
  ROUTE_ISSUE_WORK,
  ROUTE_ISSUE_LINK_THREAD,
  ROUTE_INBOX_PULL_REQUESTS,
  ROUTE_INBOX_ISSUES
]

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const readJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, ProjectWorkspaceStoreError> =>
  req.json.pipe(
    Effect.flatMap((raw) =>
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? Effect.succeed(raw as Record<string, unknown>)
        : Effect.fail(new ProjectWorkspaceStoreError("Expected a JSON object body.", 400))
    ),
    Effect.catch(() =>
      Effect.fail(new ProjectWorkspaceStoreError("Invalid JSON request body.", 400))
    )
  )

const optionalString = (obj: Record<string, unknown>, key: string): string | undefined => {
  const val = obj[key]
  if (typeof val !== "string") return undefined
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const optionalStringArray = (
  obj: Record<string, unknown>,
  key: string
): ReadonlyArray<string> | undefined => {
  const val = obj[key]
  if (!Array.isArray(val)) return undefined
  return val
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

const parseQueryParams = (req: HttpServerRequest.HttpServerRequest): URLSearchParams => {
  try {
    const parsed = new URL(req.url, "http://openagents.local")
    return parsed.searchParams
  } catch {
    return new URLSearchParams()
  }
}

const parseConnectorConfig = (connector: ProjectConnector | undefined): Record<string, unknown> => {
  if (!connector || !connector.configJson.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(connector.configJson)
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return {}
  } catch {
    return {}
  }
}

const findConnector = (
  connectors: ReadonlyArray<ProjectConnector>,
  slug: string
): ProjectConnector | undefined =>
  connectors.find((c) => c.connectorSlug.toLowerCase() === slug.toLowerCase())

const fallbackPullRequestDetail = (
  pr: ProjectPullRequest,
  provider: SourceControlProviderKind
): PullRequestDetail => {
  const host =
    provider === "gitlab"
      ? parseGitLabRepoSlug(pr.url || pr.repoSlug)?.host ?? "gitlab.com"
      : "github.com"
  const nowIso = new Date(pr.updatedAtMs || Date.now()).toISOString()
  return {
    provider,
    host,
    repoSlug: pr.repoSlug,
    prNumber: pr.prNumber,
    title: pr.title,
    body: "",
    url: pr.url,
    status: pr.status,
    draft: pr.status === "draft",
    author: null,
    headBranch: pr.branchName,
    baseBranch: "main",
    headSha: `pr-${pr.prNumber}-${pr.updatedAtMs}`,
    additions: pr.additions,
    deletions: pr.deletions,
    mergeable: pr.status === "open" || pr.status === "approved" ? true : null,
    mergeableState: null,
    labels: [],
    reviewers: [],
    checks: [],
    commits: [],
    comments: [],
    reviewThreads: [],
    files: [],
    ciPassed: pr.ciPassed,
    ciInProgress: pr.ciInProgress,
    ciFailed: pr.ciFailed,
    approvedByLogins: [],
    changesRequestedByLogins: [],
    createdAt: new Date(pr.createdAtMs || Date.now()).toISOString(),
    updatedAt: nowIso
  }
}

const extractProjectPathPolicy = (project: ProjectRecord | null | undefined) => {
  const allowedPathGlobs = project?.allowedPathGlobs
  const forbiddenPathGlobs = project?.forbiddenPathGlobs
  return {
    ...(allowedPathGlobs && allowedPathGlobs.length > 0 ? { allowedPathGlobs } : {}),
    ...(forbiddenPathGlobs && forbiddenPathGlobs.length > 0 ? { forbiddenPathGlobs } : {})
  }
}

const resolveTrackerKind = (raw: string | undefined): IssueTrackerKind | null => {
  const clean = (raw ?? "").trim().toLowerCase()
  if (clean === "github" || clean === "gitlab" || clean === "linear" || clean === "jira") {
    return clean
  }
  return null
}

interface ResolvedTrackerConfig {
  readonly tracker: IssueTrackerKind
  readonly scope: string
  readonly host: string
  readonly credential: IssueTrackerCredential | null
}

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof ProjectWorkspaceStoreError) {
    return jsonResponse({ error: err.message, code: "workspace_error" }, err.status)
  }
  if (err instanceof TeamProjectStoreError) {
    return jsonResponse({ error: err.message, code: "project_store_error" }, err.status)
  }
  if (err instanceof SourceControlError) {
    return jsonResponse(
      { error: err.message, code: err.code, provider: err.provider },
      err.status
    )
  }
  if (err instanceof IssueTrackerError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.reason,
        tracker: err.tracker,
        operation: err.operation,
        ...(err.retryAtMs !== undefined ? { retryAtMs: err.retryAtMs } : {})
      },
      err.status
    )
  }
  if (err instanceof PullRequestReviewGuideError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal source control error.", code: "internal_error" }, 500)
}

export const SourceControlRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const projectWorkspaceStore = yield* ProjectWorkspaceStore
    const sourceControl = yield* SourceControlRegistry
    const issueTrackers = yield* IssueTrackerRegistry
    const issueLinks = yield* IssueThreadLinkStore
    const reviewGuides = yield* PullRequestReviewGuideService
    const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
    const sessionHubOpt = yield* Effect.serviceOption(SessionHub)
    const ghConnectionStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
    const webhookStateStoreOpt = yield* Effect.serviceOption(GitHubWebhookStateStore)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    const loadProjectPr = (
      accountId: string,
      projectId: string,
      prId: string
    ) =>
      Effect.gen(function*() {
        const workspace = yield* projectWorkspaceStore.getWorkspace(accountId, projectId)
        if (!workspace) {
          return yield* Effect.fail(new ProjectWorkspaceStoreError("Project not found", 404))
        }
        const pr =
          workspace.pullRequests.find((p) => p.id === prId) ??
          workspace.pullRequests.find((p) => String(p.prNumber) === prId)
        if (!pr) {
          return yield* Effect.fail(new ProjectWorkspaceStoreError("Pull request not found", 404))
        }
        return { workspace, pr }
      })

    const resolveExplicitForgeToken = (
      provider: SourceControlProviderKind,
      connectors: ReadonlyArray<ProjectConnector>
    ): string | undefined => {
      const connector = findConnector(connectors, provider)
      const cfg = parseConnectorConfig(connector)
      const tokenFromCfg =
        optionalString(cfg, "token") ?? optionalString(cfg, "accessToken")
      if (tokenFromCfg) return tokenFromCfg
      if (provider === "gitlab") {
        const scEnv = loadSourceControlEnvConfig(process.env)
        return Option.match(scEnv.gitlabToken, {
          onNone: () => undefined,
          onSome: (r) => Redacted.value(r)
        })
      }
      return undefined
    }

    const resolveTrackerConfigs = (
      accountId: string,
      project: ProjectRecord,
      connectors: ReadonlyArray<ProjectConnector>,
      explicitScope?: string | undefined
    ): Effect.Effect<ReadonlyArray<ResolvedTrackerConfig>> =>
      Effect.gen(function*() {
        const scEnv = yield* loadSourceControlEnvConfigEffect()
        const configs: Array<ResolvedTrackerConfig> = []

        // 1. GitHub Issues
        const ghConn = Option.isSome(ghConnectionStoreOpt)
          ? yield* ghConnectionStoreOpt.value
              .get(accountId)
              .pipe(Effect.orElseSucceed(() => null))
          : null
        const ghCfg = parseConnectorConfig(findConnector(connectors, "github"))
        const ghToken =
          optionalString(ghCfg, "token") ??
          (ghConn ? Redacted.value(ghConn.token).trim() : undefined) ??
          Option.match(scEnv.githubToken, { onNone: () => undefined, onSome: (r) => Redacted.value(r) })
        const ghRepo =
          explicitScope ??
          optionalString(ghCfg, "scope") ??
          optionalString(ghCfg, "repo") ??
          (project.githubRepo && detectSourceControlProvider({ repoSlug: project.githubRepo }) === "github"
            ? project.githubRepo
            : project.repos.find((r) => detectSourceControlProvider({ repoSlug: r.slug }) === "github")?.slug) ??
          ""
        if (ghRepo.trim().length > 0 || ghToken) {
          configs.push({
            tracker: "github",
            scope: ghRepo.trim(),
            host: "github.com",
            credential: ghToken ? { token: ghToken } : null
          })
        }

        // 2. GitLab Issues
        const glConnector = findConnector(connectors, "gitlab")
        const glCfg = parseConnectorConfig(glConnector)
        const glToken =
          optionalString(glCfg, "token") ??
          Option.match(scEnv.gitlabToken, { onNone: () => undefined, onSome: (r) => Redacted.value(r) })
        const glHost = optionalString(glCfg, "host") ?? scEnv.gitlabHost
        const glRepo =
          explicitScope ??
          optionalString(glCfg, "scope") ??
          optionalString(glCfg, "projectPath") ??
          (project.githubRepo && detectSourceControlProvider({ repoSlug: project.githubRepo }) === "gitlab"
            ? project.githubRepo
            : project.repos.find((r) => detectSourceControlProvider({ repoSlug: r.slug }) === "gitlab")?.slug) ??
          ""
        if (glRepo.trim().length > 0 || glToken || glConnector?.enabled) {
          configs.push({
            tracker: "gitlab",
            scope: glRepo.trim(),
            host: glHost,
            credential: glToken ? { token: glToken, host: glHost } : null
          })
        }

        // 3. Linear
        const linearConnector = findConnector(connectors, "linear")
        const linearCfg = parseConnectorConfig(linearConnector)
        const linearToken =
          optionalString(linearCfg, "token") ??
          optionalString(linearCfg, "apiKey") ??
          Option.match(scEnv.linearApiKey, { onNone: () => undefined, onSome: (r) => Redacted.value(r) })
        const linearScope =
          explicitScope ??
          optionalString(linearCfg, "scope") ??
          optionalString(linearCfg, "teamKey") ??
          scEnv.linearTeamKey
        if (linearScope.length > 0 || linearToken || linearConnector?.enabled) {
          configs.push({
            tracker: "linear",
            scope: linearScope,
            host: "linear.app",
            credential: linearToken ? { token: linearToken } : null
          })
        }

        // 4. Jira Cloud
        const jiraConnector = findConnector(connectors, "jira")
        const jiraCfg = parseConnectorConfig(jiraConnector)
        const jiraToken =
          optionalString(jiraCfg, "token") ??
          optionalString(jiraCfg, "apiToken") ??
          Option.match(scEnv.jiraApiToken, { onNone: () => undefined, onSome: (r) => Redacted.value(r) })
        const jiraEmail =
          optionalString(jiraCfg, "email") ?? Option.getOrUndefined(scEnv.jiraEmail)
        const jiraSite =
          optionalString(jiraCfg, "site") ??
          optionalString(jiraCfg, "siteUrl") ??
          Option.getOrUndefined(scEnv.jiraSite)
        const jiraScope =
          explicitScope ??
          optionalString(jiraCfg, "scope") ??
          optionalString(jiraCfg, "projectKey") ??
          scEnv.jiraProjectKey
        if (jiraScope.length > 0 || jiraToken || jiraConnector?.enabled) {
          configs.push({
            tracker: "jira",
            scope: jiraScope,
            host: jiraSite ? jiraSite.replace(/^https?:\/\//i, "").replace(/\/.*$/, "") : "atlassian.net",
            credential:
              jiraToken && jiraEmail && jiraSite
                ? { token: jiraToken, email: jiraEmail, site: jiraSite }
                : null
          })
        }

        return configs
      })

    return [
      // 1. GET /api/projects/:id/prs/:prId/detail
      declareRoute(ROUTE_PR_DETAIL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          if (!projectId || !prId) {
            return yield* jsonResponse({ error: "Missing projectId or prId." }, 400)
          }

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })

          if (!token) {
            return yield* jsonResponse({
              detail: fallbackPullRequestDetail(pr, driver.kind),
              source: "cached",
              warning: `Connect ${driver.kind === "gitlab" ? "GitLab" : "GitHub"} credentials to load live diffs, checks, and inline review threads.`
            })
          }

          const detail = yield* driver.getPullRequestDetail(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber
          })
          return yield* jsonResponse({ detail, source: "live" })
        }).pipe(Effect.catch(mapError))
      ),

      // 2. POST /api/projects/:id/prs/:prId/reviews
      declareRoute(ROUTE_PR_SUBMIT_REVIEW, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const rawBody = yield* readJsonObject(req)
          const decoded = yield* Effect.try({
            try: () => Schema.decodeUnknownSync(SubmitPullRequestReviewInput)(rawBody),
            catch: (err) =>
              new ProjectWorkspaceStoreError(`Invalid review payload: ${String(err)}`, 400)
          })

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })
          if (!token) {
            return yield* jsonResponse(
              { error: `No ${driver.kind} token configured to submit reviews.` },
              412
            )
          }

          const review = yield* driver.submitReview(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            verdict: decoded.verdict,
            body: decoded.body,
            comments: decoded.comments
          })
          if (decoded.verdict === "approve") {
            yield* projectWorkspaceStore
              .updatePullRequest(principal.accountId, projectId, pr.id, { status: "approved" })
              .pipe(Effect.ignore)
          }
          return yield* jsonResponse({ review }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 3. POST /api/projects/:id/prs/:prId/comments
      declareRoute(ROUTE_PR_ADD_COMMENT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const bodyObj = yield* readJsonObject(req)
          const body = optionalString(bodyObj, "body")
          if (!body) {
            return yield* jsonResponse({ error: "Comment body is required." }, 400)
          }

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })
          if (!token) {
            return yield* jsonResponse(
              { error: `No ${driver.kind} token configured to post comments.` },
              412
            )
          }

          const comment = yield* driver.addComment(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            body
          })
          return yield* jsonResponse({ comment }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 4. POST /api/projects/:id/prs/:prId/threads/:threadId/reply
      declareRoute(ROUTE_PR_REPLY_THREAD, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const threadId = (params["threadId"] ?? "").trim()
          const bodyObj = yield* readJsonObject(req)
          const body = optionalString(bodyObj, "body")
          if (!threadId || !body) {
            return yield* jsonResponse({ error: "threadId and reply body are required." }, 400)
          }

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })
          if (!token) {
            return yield* jsonResponse(
              { error: `No ${driver.kind} token configured to reply to review threads.` },
              412
            )
          }

          const comment = yield* driver.replyToReviewThread(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            threadId,
            body
          })
          return yield* jsonResponse({ comment }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 5. POST /api/projects/:id/prs/:prId/threads/:threadId/resolve
      declareRoute(ROUTE_PR_RESOLVE_THREAD, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const threadId = (params["threadId"] ?? "").trim()
          const bodyObj = yield* readJsonObject(req)
          const resolved = bodyObj["resolved"] !== false
          if (!threadId) {
            return yield* jsonResponse({ error: "threadId is required." }, 400)
          }

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })
          if (!token) {
            return yield* jsonResponse(
              { error: `No ${driver.kind} token configured to resolve review threads.` },
              412
            )
          }

          const result = yield* driver.setReviewThreadResolution(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            threadId,
            resolved
          })
          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      // 6. POST /api/projects/:id/prs/:prId/reviewers
      declareRoute(ROUTE_PR_UPDATE_REVIEWERS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const bodyObj = yield* readJsonObject(req)
          const add = optionalStringArray(bodyObj, "add")
          const remove = optionalStringArray(bodyObj, "remove")

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })
          if (!token) {
            return yield* jsonResponse(
              { error: `No ${driver.kind} token configured to update reviewers.` },
              412
            )
          }

          const result = yield* driver.updateReviewers(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            ...(add ? { add } : {}),
            ...(remove ? { remove } : {})
          })
          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      // 7. POST /api/projects/:id/prs/:prId/labels
      declareRoute(ROUTE_PR_UPDATE_LABELS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const bodyObj = yield* readJsonObject(req)
          const labels = optionalStringArray(bodyObj, "labels") ?? []

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })
          if (!token) {
            return yield* jsonResponse(
              { error: `No ${driver.kind} token configured to update labels.` },
              412
            )
          }

          const result = yield* driver.updateLabels(token, {
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            labels
          })
          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      // 8. GET /api/projects/:id/prs/:prId/review-guide
      declareRoute(ROUTE_PR_GET_REVIEW_GUIDE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const query = parseQueryParams(req)
          const currentHeadSha = query.get("headSha")?.trim() || null

          const { pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const provider = detectSourceControlProvider({ url: pr.url, repoSlug: pr.repoSlug })
          const result = yield* reviewGuides.get({
            provider,
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            currentHeadSha
          })
          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      // 9. POST /api/projects/:id/prs/:prId/review-guide
      declareRoute(ROUTE_PR_GENERATE_REVIEW_GUIDE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const bodyObj: Record<string, unknown> = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )

          const { workspace, pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const driver = sourceControl.resolveDriver({ url: pr.url, repoSlug: pr.repoSlug })
          const explicitToken = resolveExplicitForgeToken(driver.kind, workspace.connectors)
          const token = yield* driver.resolveToken(principal.accountId, {
            ...principal,
            ...(explicitToken ? { explicitToken } : {})
          })

          const detail = token
            ? yield* driver
                .getPullRequestDetail(token, { repoSlug: pr.repoSlug, prNumber: pr.prNumber })
                .pipe(Effect.orElseSucceed(() => fallbackPullRequestDetail(pr, driver.kind)))
            : fallbackPullRequestDetail(pr, driver.kind)

          const rawProvider = optionalString(bodyObj, "provider")
          const provider: ReviewGuideLlmProvider | undefined =
            rawProvider === "anthropic" ||
            rawProvider === "openai" ||
            rawProvider === "google" ||
            rawProvider === "heuristic"
              ? rawProvider
              : undefined
          const providerAccountId = optionalString(bodyObj, "providerAccountId")
          const model = optionalString(bodyObj, "model")
          const instructions = optionalString(bodyObj, "instructions")
          const allowHeuristicFallback =
            typeof bodyObj["allowHeuristicFallback"] === "boolean"
              ? bodyObj["allowHeuristicFallback"]
              : true

          const result = yield* reviewGuides.generate({
            accountId: principal.accountId,
            detail,
            ...(providerAccountId ? { providerAccountId } : {}),
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ...(instructions ? { instructions } : {}),
            allowHeuristicFallback
          })
          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      // 10. POST /api/projects/:id/prs/:prId/work
      declareRoute(ROUTE_PR_WORK, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const prId = (params["prId"] ?? "").trim()
          const bodyObj: Record<string, unknown> = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )

          const { pr } = yield* loadProjectPr(principal.accountId, projectId, prId)
          const provider = detectSourceControlProvider({ url: pr.url, repoSlug: pr.repoSlug })
          const refPrefix = provider === "gitlab" ? "!" : "#"
          const customInstruction = optionalString(bodyObj, "instruction")
          const basePrompt = buildWorkOnPrPrompt({
            provider,
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            title: pr.title,
            branchName: pr.branchName,
            baseBranch: optionalString(bodyObj, "baseBranch") ?? "main",
            url: pr.url
          })
          const prompt = customInstruction
            ? `${basePrompt}\n\nAdditional guidance:\n${customInstruction}`
            : basePrompt

          const thread = yield* projectWorkspaceStore.spawnThread(principal.accountId, projectId, {
            title: `PR ${refPrefix}${pr.prNumber}: ${pr.title}`.slice(0, 120),
            branchName: pr.branchName,
            triageState: "working",
            triageSummary: `Working on ${provider === "gitlab" ? "GitLab MR" : "GitHub PR"} ${refPrefix}${pr.prNumber}`
          })

          if (Option.isSome(sessionHubOpt)) {
            yield* sessionHubOpt.value
              .startTurn(
                thread.conversationId,
                { task: prompt, projectId },
                { accountId: principal.accountId, accountKind: principal.kind }
              )
              .pipe(Effect.ignore)
          }

          return yield* jsonResponse({ thread, prompt }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 11. POST /api/webhooks/gitlab
      declareRoute(ROUTE_GITLAB_WEBHOOK, (req) =>
        Effect.gen(function*() {
          const scEnv = yield* loadSourceControlEnvConfigEffect()
          const secret = Option.match(
            scEnv.gitlabWebhookSecret,
            { onNone: () => "", onSome: (r) => Redacted.value(r) }
          )
          if (secret.length === 0) {
            return yield* jsonResponse({ error: "gitlab_webhook_secret_unconfigured" }, 503)
          }
          const tokenHeader = req.headers["x-gitlab-token"]
          if (
            !verifyGitLabWebhookToken({
              tokenHeader: typeof tokenHeader === "string" ? tokenHeader : undefined,
              secret
            })
          ) {
            return yield* jsonResponse({ error: "invalid_gitlab_token" }, 401)
          }

          const rawBody = yield* req.text.pipe(
            Effect.mapError(() => new ProjectWorkspaceStoreError("Unable to read webhook body", 400))
          )
          const parsedOpt = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Unknown)
          )(rawBody).pipe(Effect.option)
          if (Option.isNone(parsedOpt)) {
            return yield* jsonResponse({ error: "invalid_json" }, 400)
          }
          const parsedJson = parsedOpt.value

          const eventHeader =
            typeof req.headers["x-gitlab-event"] === "string"
              ? req.headers["x-gitlab-event"].trim()
              : ""
          const deliveryHeader =
            typeof req.headers["x-gitlab-event-uuid"] === "string"
              ? req.headers["x-gitlab-event-uuid"].trim()
              : typeof req.headers["x-gitlab-webhook-uuid"] === "string"
                ? req.headers["x-gitlab-webhook-uuid"].trim()
                : undefined

          const parsedEvent = parseGitLabWebhookEvent(eventHeader, parsedJson)
          const gitlabDriver = sourceControl.getDriver("gitlab")
          const stateStore = Option.isSome(webhookStateStoreOpt)
            ? webhookStateStoreOpt.value
            : GitHubWebhookStateStore.makeMemory()

          const result = yield* processGitLabWebhookEvent(
            parsedEvent,
            {
              stateStore,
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
                Option.isSome(sessionHubOpt)
                  ? sessionHubOpt.value
                      .startTurn(
                        conversationId,
                        { task: prompt, projectId },
                        { accountId, accountKind: "person" }
                      )
                      .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined))
                  : Effect.void,
              tryAutoMergePr: ({ accountId, projectId, pr }) =>
                Effect.gen(function*() {
                  const token = yield* gitlabDriver.resolveToken(accountId)
                  if (!token) {
                    return { merged: false, error: "gitlab_token_unavailable" }
                  }
                  const proj = Option.isSome(teamProjectStoreOpt)
                    ? yield* teamProjectStoreOpt.value
                        .getProject(accountId, projectId)
                        .pipe(Effect.orElseSucceed(() => null))
                    : null
                  const mergeRes = yield* gitlabDriver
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
              resolveMaxFixIterationsPerPr: ({ accountId, projectId }) =>
                Option.isSome(teamProjectStoreOpt)
                  ? teamProjectStoreOpt.value
                      .getProject(accountId, projectId)
                      .pipe(
                        Effect.map((proj) => proj?.maxFixIterationsPerPr),
                        Effect.orElseSucceed(() => undefined)
                      )
                  : Effect.succeed(undefined),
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
                  .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined))
            },
            {
              ...(deliveryHeader ? { deliveryId: deliveryHeader } : {}),
              stateStore
            }
          )

          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      // 12. GET /api/projects/:id/issues
      declareRoute(ROUTE_ISSUES_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const query = parseQueryParams(req)
          const rawTracker = query.get("tracker")?.trim().toLowerCase() ?? "all"
          const filterTracker = rawTracker === "all" ? null : resolveTrackerKind(rawTracker)
          const rawState = query.get("state")?.trim().toLowerCase() ?? "open"
          const state: IssueListStateFilter =
            rawState === "closed" || rawState === "all" ? rawState : "open"
          const searchQuery = query.get("query")?.trim() || undefined
          const label = query.get("label")?.trim() || undefined
          const assignee = query.get("assignee")?.trim() || undefined
          const explicitScope = query.get("scope")?.trim() || undefined
          const cursor = query.get("cursor")?.trim() || undefined
          const limitNum = Number(query.get("limit") ?? "30")
          const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(limitNum, 100) : 30

          const resolvedConfigs = yield* resolveTrackerConfigs(
            principal.accountId,
            workspace.project,
            workspace.connectors,
            explicitScope
          )
          const selectedConfigs = filterTracker
            ? resolvedConfigs.filter((c) => c.tracker === filterTracker)
            : resolvedConfigs

          const items: Array<IssueSummary> = []
          const trackerStatuses: Array<{
            readonly tracker: IssueTrackerKind
            readonly host: string
            readonly scope: string
            readonly configured: boolean
            readonly error?: string | null
          }> = []
          let nextCursor: string | null = null

          for (const cfg of selectedConfigs) {
            if (!cfg.credential || !cfg.scope) {
              trackerStatuses.push({
                tracker: cfg.tracker,
                host: cfg.host,
                scope: cfg.scope,
                configured: false,
                error: !cfg.credential
                  ? `Connect ${cfg.tracker} credentials in Connectors to load issues.`
                  : `Configure a ${cfg.tracker} scope/repository to load issues.`
              })
              continue
            }

            const driver = issueTrackers.getTracker(cfg.tracker)
            const res = yield* driver
              .listIssues(cfg.credential, {
                scope: cfg.scope,
                state,
                ...(searchQuery ? { query: searchQuery } : {}),
                ...(label ? { labels: [label] } : {}),
                ...(assignee ? { assignee } : {}),
                limit,
                ...(cursor ? { cursor } : {})
              })
              .pipe(Effect.result)

            if (res._tag === "Failure") {
              trackerStatuses.push({
                tracker: cfg.tracker,
                host: cfg.host,
                scope: cfg.scope,
                configured: true,
                error: res.failure.message
              })
              continue
            }

            trackerStatuses.push({
              tracker: cfg.tracker,
              host: cfg.host,
              scope: cfg.scope,
              configured: true
            })
            if (res.success.nextCursor && !nextCursor) {
              nextCursor = res.success.nextCursor
            }
            for (const item of res.success.items) {
              const linkedThreads = yield* issueLinks.listThreadsForIssue({
                projectId,
                tracker: item.tracker,
                scope: item.scope,
                key: item.key
              })
              items.push({ ...item, linkedThreads: [...linkedThreads] })
            }
          }

          items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

          const payload: IssueListResult = {
            items,
            nextCursor,
            trackers: trackerStatuses
          }
          return yield* jsonResponse(payload)
        }).pipe(Effect.catch(mapError))
      ),

      // 13. POST /api/projects/:id/issues
      declareRoute(ROUTE_ISSUES_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const bodyObj = yield* readJsonObject(req)
          const tracker = resolveTrackerKind(optionalString(bodyObj, "tracker"))
          const title = optionalString(bodyObj, "title")
          if (!tracker || !title) {
            return yield* jsonResponse({ error: "tracker and title are required." }, 400)
          }

          const explicitScope = optionalString(bodyObj, "scope")
          const configs = yield* resolveTrackerConfigs(
            principal.accountId,
            workspace.project,
            workspace.connectors,
            explicitScope
          )
          const cfg = configs.find((c) => c.tracker === tracker)
          if (!cfg?.credential || !cfg.scope) {
            return yield* jsonResponse(
              { error: `${tracker} credentials and scope must be configured before creating issues.` },
              412
            )
          }

          const body = optionalString(bodyObj, "body")
          const labels = optionalStringArray(bodyObj, "labels")
          const assignees = optionalStringArray(bodyObj, "assignees")
          const created = yield* issueTrackers.getTracker(tracker).createIssue(cfg.credential, {
            scope: cfg.scope,
            title,
            ...(body ? { body } : {}),
            ...(labels ? { labels } : {}),
            ...(assignees ? { assignees } : {})
          })
          return yield* jsonResponse({ issue: created, tracker, scope: cfg.scope }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 14. GET /api/projects/:id/issues/:tracker/:key
      declareRoute(ROUTE_ISSUE_DETAIL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const tracker = resolveTrackerKind(params["tracker"])
          const key = decodeURIComponent((params["key"] ?? "").trim())
          if (!tracker || !key) {
            return yield* jsonResponse({ error: "Invalid issue tracker or key." }, 400)
          }

          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const query = parseQueryParams(req)
          const explicitScope = query.get("scope")?.trim() || undefined
          const configs = yield* resolveTrackerConfigs(
            principal.accountId,
            workspace.project,
            workspace.connectors,
            explicitScope
          )
          const cfg = configs.find((c) => c.tracker === tracker)
          if (!cfg?.credential || !cfg.scope) {
            return yield* jsonResponse(
              { error: `${tracker} credentials and scope must be configured to load issue details.` },
              412
            )
          }

          const rawDetail = yield* issueTrackers.getTracker(tracker).getIssue(cfg.credential, {
            scope: cfg.scope,
            key
          })
          const linkedThreads = yield* issueLinks.listThreadsForIssue({
            projectId,
            tracker,
            scope: rawDetail.scope,
            key: rawDetail.key
          })
          const issue: IssueDetail = {
            ...rawDetail,
            linkedThreads: [...linkedThreads]
          }
          return yield* jsonResponse({ issue })
        }).pipe(Effect.catch(mapError))
      ),

      // 15. POST /api/projects/:id/issues/:tracker/:key/comments
      declareRoute(ROUTE_ISSUE_COMMENT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const tracker = resolveTrackerKind(params["tracker"])
          const key = decodeURIComponent((params["key"] ?? "").trim())
          const bodyObj = yield* readJsonObject(req)
          const body = optionalString(bodyObj, "body")
          if (!tracker || !key || !body) {
            return yield* jsonResponse({ error: "tracker, key, and comment body are required." }, 400)
          }

          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const explicitScope = optionalString(bodyObj, "scope")
          const configs = yield* resolveTrackerConfigs(
            principal.accountId,
            workspace.project,
            workspace.connectors,
            explicitScope
          )
          const cfg = configs.find((c) => c.tracker === tracker)
          if (!cfg?.credential || !cfg.scope) {
            return yield* jsonResponse(
              { error: `${tracker} credentials and scope must be configured to comment.` },
              412
            )
          }

          const rawAudience = optionalString(bodyObj, "audience")
          const audience: "public" | "internal" | undefined =
            rawAudience === "internal" || rawAudience === "public" ? rawAudience : undefined
          const comment = yield* issueTrackers.getTracker(tracker).addComment(cfg.credential, {
            scope: cfg.scope,
            key,
            body,
            ...(audience ? { audience } : {})
          })
          return yield* jsonResponse({ comment }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 16. POST /api/projects/:id/issues/:tracker/:key/transition
      declareRoute(ROUTE_ISSUE_TRANSITION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const tracker = resolveTrackerKind(params["tracker"])
          const key = decodeURIComponent((params["key"] ?? "").trim())
          const bodyObj = yield* readJsonObject(req)
          const state = optionalString(bodyObj, "state")
          if (!tracker || !key || !state) {
            return yield* jsonResponse({ error: "tracker, key, and state are required." }, 400)
          }

          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const explicitScope = optionalString(bodyObj, "scope")
          const configs = yield* resolveTrackerConfigs(
            principal.accountId,
            workspace.project,
            workspace.connectors,
            explicitScope
          )
          const cfg = configs.find((c) => c.tracker === tracker)
          if (!cfg?.credential || !cfg.scope) {
            return yield* jsonResponse(
              { error: `${tracker} credentials and scope must be configured to transition issues.` },
              412
            )
          }

          const result = yield* issueTrackers.getTracker(tracker).transitionIssue(cfg.credential, {
            scope: cfg.scope,
            key,
            state
          })
          return yield* jsonResponse({ result })
        }).pipe(Effect.catch(mapError))
      ),

      // 17. POST /api/projects/:id/issues/:tracker/:key/work
      declareRoute(ROUTE_ISSUE_WORK, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const tracker = resolveTrackerKind(params["tracker"])
          const key = decodeURIComponent((params["key"] ?? "").trim())
          if (!tracker || !key) {
            return yield* jsonResponse({ error: "Invalid issue tracker or key." }, 400)
          }

          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const bodyObj: Record<string, unknown> = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )
          const explicitScope = optionalString(bodyObj, "scope")
          const configs = yield* resolveTrackerConfigs(
            principal.accountId,
            workspace.project,
            workspace.connectors,
            explicitScope
          )
          const cfg = configs.find((c) => c.tracker === tracker)

          const liveDetail =
            cfg?.credential && cfg.scope
              ? yield* issueTrackers
                  .getTracker(tracker)
                  .getIssue(cfg.credential, { scope: cfg.scope, key })
                  .pipe(Effect.orElseSucceed(() => null))
              : null

          const scope = liveDetail?.scope ?? cfg?.scope ?? explicitScope ?? workspace.project.githubRepo ?? "default"
          const displayKey = liveDetail?.displayKey ?? optionalString(bodyObj, "displayKey") ?? key
          const title = liveDetail?.title ?? optionalString(bodyObj, "title") ?? `Issue ${displayKey}`
          const issueUrl = liveDetail?.url ?? optionalString(bodyObj, "url") ?? ""
          const issueBody = liveDetail?.body ?? optionalString(bodyObj, "body") ?? ""
          const branchName =
            optionalString(bodyObj, "branchName") ?? defaultBranchNameForIssue(displayKey, title)

          const prompt = buildWorkOnIssuePrompt({
            tracker,
            scope,
            displayKey,
            title,
            url: issueUrl,
            body: issueBody,
            ...(liveDetail ? { labels: liveDetail.labels } : {})
          })

          const threadTitle = `${displayKey}: ${title}`.slice(0, 120)
          const thread = yield* projectWorkspaceStore.spawnThread(principal.accountId, projectId, {
            title: threadTitle,
            branchName,
            triageState: "working",
            triageSummary: `Working on ${tracker} issue ${displayKey}`
          })

          const link = yield* issueLinks.linkThread({
            projectId,
            tracker,
            scope,
            key,
            displayKey,
            issueTitle: title,
            issueUrl,
            conversationId: thread.conversationId,
            threadTitle: thread.title,
            branchName: thread.branchName,
            linkedAtMs: Date.now()
          })

          if (Option.isSome(sessionHubOpt)) {
            yield* sessionHubOpt.value
              .startTurn(
                thread.conversationId,
                { task: prompt, projectId },
                { accountId: principal.accountId, accountKind: principal.kind }
              )
              .pipe(Effect.ignore)
          }

          return yield* jsonResponse({ thread, link, prompt }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // 18. POST /api/projects/:id/issues/:tracker/:key/link-thread
      declareRoute(ROUTE_ISSUE_LINK_THREAD, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const tracker = resolveTrackerKind(params["tracker"])
          const key = decodeURIComponent((params["key"] ?? "").trim())
          const bodyObj = yield* readJsonObject(req)
          const conversationId = optionalString(bodyObj, "conversationId")
          if (!tracker || !key || !conversationId) {
            return yield* jsonResponse(
              { error: "tracker, key, and conversationId are required." },
              400
            )
          }

          const workspace = yield* projectWorkspaceStore.getWorkspace(principal.accountId, projectId)
          if (!workspace) {
            return yield* jsonResponse({ error: "Project not found" }, 404)
          }

          const scope =
            optionalString(bodyObj, "scope") ?? workspace.project.githubRepo ?? "default"
          const unlink = bodyObj["unlink"] === true

          if (unlink) {
            yield* issueLinks.unlinkThread({
              projectId,
              tracker,
              scope,
              key,
              conversationId
            })
          } else {
            const matchedThread = workspace.threads.find(
              (t) => t.conversationId === conversationId
            )
            yield* issueLinks.linkThread({
              projectId,
              tracker,
              scope,
              key,
              displayKey: optionalString(bodyObj, "displayKey") ?? key,
              issueTitle: optionalString(bodyObj, "issueTitle") ?? key,
              issueUrl: optionalString(bodyObj, "issueUrl") ?? "",
              conversationId,
              threadTitle: matchedThread?.title ?? optionalString(bodyObj, "threadTitle") ?? "Thread",
              ...(matchedThread?.branchName ? { branchName: matchedThread.branchName } : {}),
              linkedAtMs: Date.now()
            })
          }

          const linkedThreads = yield* issueLinks.listThreadsForIssue({
            projectId,
            tracker,
            scope,
            key
          })
          return yield* jsonResponse({ linkedThreads })
        }).pipe(Effect.catch(mapError))
      ),

      // 19. GET /api/inbox/pull-requests
      declareRoute(ROUTE_INBOX_PULL_REQUESTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const query = parseQueryParams(req)
          const q = (query.get("q") ?? query.get("query") ?? "").trim()
          const rawState = (query.get("state") ?? "open").trim().toLowerCase()
          const state: PullRequestInboxStateFilter =
            rawState === "merged" || rawState === "closed" || rawState === "all"
              ? rawState
              : "open"
          const projectIdFilter = (query.get("projectId") ?? "").trim()
          const rawSort = (query.get("sort") ?? "updated").trim().toLowerCase()
          const sort: PullRequestInboxSort =
            rawSort === "created" || rawSort === "largest" || rawSort === "smallest"
              ? rawSort
              : "updated"

          const listAllAccessibleProjects = (accountId: string) =>
            Effect.gen(function*() {
              if (Option.isNone(teamProjectStoreOpt)) return [] as ReadonlyArray<ProjectRecord>
              const store = teamProjectStoreOpt.value
              const personal = yield* store
                .listProjects(accountId, { includeArchived: false })
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectRecord>))
              const teamsList = yield* store
                .listTeams(accountId)
                .pipe(Effect.orElseSucceed(() => ({ teams: [], pendingInvitations: [] })))
              const seen = new Map<string, ProjectRecord>()
              for (const proj of personal) seen.set(proj.id, proj)
              for (const team of teamsList.teams) {
                const teamProjects = yield* store
                  .listProjects(accountId, { teamId: team.id, includeArchived: false })
                  .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectRecord>))
                for (const proj of teamProjects) {
                  if (!seen.has(proj.id)) seen.set(proj.id, proj)
                }
              }
              return Array.from(seen.values()).sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
                return b.updatedAtMs - a.updatedAtMs
              })
            })

          const accessibleProjects = yield* listAllAccessibleProjects(principal.accountId)

          const projectOptions: Array<InboxProjectOption> = accessibleProjects.map((proj) => ({
            id: proj.id,
            name: proj.name,
            slug: proj.slug
          }))

          const targetProjects =
            projectIdFilter.length > 0
              ? accessibleProjects.filter((proj) => proj.id === projectIdFilter)
              : accessibleProjects

          const allEntries: Array<InboxPullRequestEntry> = []
          for (const proj of targetProjects) {
            const workspace = yield* projectWorkspaceStore
              .getWorkspace(principal.accountId, proj.id)
              .pipe(Effect.orElseSucceed(() => null))
            if (!workspace) continue
            for (const pr of workspace.pullRequests) {
              allEntries.push({
                id: pr.id,
                projectId: proj.id,
                projectName: proj.name,
                conversationId: pr.conversationId,
                provider: detectSourceControlProvider({ url: pr.url, repoSlug: pr.repoSlug }),
                repoSlug: pr.repoSlug,
                prNumber: pr.prNumber,
                title: pr.title,
                url: pr.url,
                branchName: pr.branchName,
                status: pr.status,
                additions: pr.additions,
                deletions: pr.deletions,
                ciPassed: pr.ciPassed,
                ciInProgress: pr.ciInProgress,
                ciFailed: pr.ciFailed,
                autoFixCi: pr.autoFixCi,
                autoMerge: pr.autoMerge,
                createdAtMs: pr.createdAtMs,
                updatedAtMs: pr.updatedAtMs
              })
            }
          }

          const counts = computeInboxPullRequestCounts(
            filterAndSortInboxPullRequests(allEntries, {
              q,
              state: "all",
              ...(projectIdFilter.length > 0 ? { projectId: projectIdFilter } : {}),
              sort
            })
          )

          const items = filterAndSortInboxPullRequests(allEntries, {
            q,
            state,
            ...(projectIdFilter.length > 0 ? { projectId: projectIdFilter } : {}),
            sort
          })

          const payload: InboxPullRequestsResponse = {
            items,
            projects: projectOptions,
            counts
          }
          return yield* jsonResponse(payload)
        }).pipe(Effect.catch(mapError))
      ),

      // 20. GET /api/inbox/issues
      declareRoute(ROUTE_INBOX_ISSUES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const query = parseQueryParams(req)
          const q = (query.get("q") ?? query.get("query") ?? "").trim()
          const rawStatus = (query.get("status") ?? query.get("state") ?? "open")
            .trim()
            .toLowerCase()
          const status: IssueListStateFilter =
            rawStatus === "closed" || rawStatus === "all" ? rawStatus : "open"
          const rawTracker = (query.get("tracker") ?? "all").trim().toLowerCase()
          const filterTracker: "all" | IssueTrackerKind =
            rawTracker === "all" ? "all" : (resolveTrackerKind(rawTracker) ?? "all")
          const projectIdFilter = (query.get("projectId") ?? "").trim()
          const limitNum = Number(query.get("limit") ?? "30")
          const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(limitNum, 100) : 30

          // Strip local qualifiers (tracker:, label:, scope:, repo:, project:) before sending plain query to external trackers
          const upstreamQuery = q
            .split(/\s+/)
            .filter((tok) => !/^(?:tracker|label|scope|repo|project):/i.test(tok))
            .join(" ")
            .trim()

          const listAllAccessibleProjects = (accountId: string) =>
            Effect.gen(function*() {
              if (Option.isNone(teamProjectStoreOpt)) return [] as ReadonlyArray<ProjectRecord>
              const store = teamProjectStoreOpt.value
              const personal = yield* store
                .listProjects(accountId, { includeArchived: false })
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectRecord>))
              const teamsList = yield* store
                .listTeams(accountId)
                .pipe(Effect.orElseSucceed(() => ({ teams: [], pendingInvitations: [] })))
              const seen = new Map<string, ProjectRecord>()
              for (const proj of personal) seen.set(proj.id, proj)
              for (const team of teamsList.teams) {
                const teamProjects = yield* store
                  .listProjects(accountId, { teamId: team.id, includeArchived: false })
                  .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectRecord>))
                for (const proj of teamProjects) {
                  if (!seen.has(proj.id)) seen.set(proj.id, proj)
                }
              }
              return Array.from(seen.values()).sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
                return b.updatedAtMs - a.updatedAtMs
              })
            })

          const accessibleProjects = yield* listAllAccessibleProjects(principal.accountId)

          const projectOptions: Array<InboxIssueProjectOption> = accessibleProjects.map((proj) => ({
            id: proj.id,
            name: proj.name,
            slug: proj.slug
          }))

          const targetProjects =
            projectIdFilter.length > 0
              ? accessibleProjects.filter((proj) => proj.id === projectIdFilter)
              : accessibleProjects

          const collected: Array<InboxIssueEntry> = []
          const trackerStatuses: Array<InboxIssueTrackerStatus> = []

          for (const proj of targetProjects) {
            const workspace = yield* projectWorkspaceStore
              .getWorkspace(principal.accountId, proj.id)
              .pipe(Effect.orElseSucceed(() => null))
            if (!workspace) continue

            const resolvedConfigs = yield* resolveTrackerConfigs(
              principal.accountId,
              workspace.project,
              workspace.connectors
            )
            const selectedConfigs =
              filterTracker === "all"
                ? resolvedConfigs
                : resolvedConfigs.filter((c) => c.tracker === filterTracker)

            for (const cfg of selectedConfigs) {
              if (!cfg.credential || !cfg.scope) {
                trackerStatuses.push({
                  projectId: proj.id,
                  projectName: proj.name,
                  tracker: cfg.tracker,
                  host: cfg.host,
                  scope: cfg.scope,
                  configured: false,
                  error: !cfg.credential
                    ? `Connect ${cfg.tracker} credentials in Connectors to load issues.`
                    : `Configure a ${cfg.tracker} scope/repository to load issues.`
                })
                continue
              }

              const driver = issueTrackers.getTracker(cfg.tracker)
              const res = yield* driver
                .listIssues(cfg.credential, {
                  scope: cfg.scope,
                  state: status,
                  ...(upstreamQuery.length > 0 ? { query: upstreamQuery } : {}),
                  limit
                })
                .pipe(Effect.result)

              if (res._tag === "Failure") {
                trackerStatuses.push({
                  projectId: proj.id,
                  projectName: proj.name,
                  tracker: cfg.tracker,
                  host: cfg.host,
                  scope: cfg.scope,
                  configured: true,
                  error: res.failure.message
                })
                continue
              }

              trackerStatuses.push({
                projectId: proj.id,
                projectName: proj.name,
                tracker: cfg.tracker,
                host: cfg.host,
                scope: cfg.scope,
                configured: true
              })

              for (const item of res.success.items) {
                const linkedThreads = yield* issueLinks.listThreadsForIssue({
                  projectId: proj.id,
                  tracker: item.tracker,
                  scope: item.scope,
                  key: item.key
                })
                collected.push({
                  projectId: proj.id,
                  projectName: proj.name,
                  issue: { ...item, linkedThreads: [...linkedThreads] }
                })
              }
            }
          }

          const items = filterInboxIssues(collected, {
            q,
            status,
            tracker: filterTracker,
            ...(projectIdFilter.length > 0 ? { projectId: projectIdFilter } : {})
          })

          const payload: InboxIssuesResponse = {
            items,
            projects: projectOptions,
            trackers: trackerStatuses
          }
          return yield* jsonResponse(payload)
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
