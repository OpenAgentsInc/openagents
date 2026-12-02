import { Effect, Layer } from "effect"
import type {
  PullRequestActor,
  PullRequestCheck,
  PullRequestCheckStatus,
  PullRequestComment,
  PullRequestCommit,
  PullRequestDetail,
  PullRequestDiffFile,
  PullRequestDiffFileStatus,
  PullRequestLabel,
  PullRequestReviewThread
} from "@openagentsinc/shared/source-control.ts"
import {
  GitHubPrError,
  GitHubPrService,
  type GitHubCheckRunRaw,
  type GitHubPrServiceApi,
  type GitHubPrServiceOptions,
  type GitHubPullRaw,
  type GitHubReviewRaw,
  type SyncedGitHubPr,
  derivePullRequestStatus,
  evaluatePrAutomation,
  parseGitHubRepoSlug,
  summarizeCheckRuns,
  summarizeReviews
} from "../GitHubPrService.ts"
import {
  SourceControlDriver,
  SourceControlError,
  type PullRequestDiffBundle,
  type SourceControlDriverApi,
  type SyncedPullRequest
} from "./SourceControlDriver.ts"

const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com"
const DEFAULT_TIMEOUT_MS = 10_000
const GITHUB_API_VERSION = "2022-11-28"
const GITHUB_USER_AGENT = "OpenAgents-ControlPlane/1.0"

export interface GitHubSourceControlDriverOptions extends GitHubPrServiceOptions {
  readonly githubPrService?: GitHubPrServiceApi | undefined
  readonly host?: string | undefined
}

const mapGitHubError = (err: GitHubPrError): SourceControlError =>
  new SourceControlError("github", err.code, err.message, err.status)

const toSyncedPullRequest = (host: string, pr: SyncedGitHubPr): SyncedPullRequest => ({
  provider: "github",
  host,
  ...pr
})

const mapCheckStatus = (run: GitHubCheckRunRaw): PullRequestCheckStatus => {
  const status = (run.status ?? "").trim().toLowerCase()
  if (status === "queued" || status === "waiting" || status === "pending") return "queued"
  if (status !== "completed") return "in_progress"
  const conclusion = (run.conclusion ?? "").trim().toLowerCase()
  switch (conclusion) {
    case "success":
      return "success"
    case "neutral":
      return "neutral"
    case "skipped":
      return "skipped"
    case "cancelled":
      return "cancelled"
    case "timed_out":
      return "timed_out"
    case "action_required":
      return "action_required"
    default:
      return "failure"
  }
}

const toActor = (raw: unknown): PullRequestActor | null => {
  if (typeof raw !== "object" || raw === null) return null
  const rec = raw as Record<string, unknown>
  const login = typeof rec["login"] === "string" ? rec["login"].trim() : ""
  if (login.length === 0) return null
  const name = typeof rec["name"] === "string" && rec["name"].trim().length > 0 ? rec["name"].trim() : null
  const avatarUrl =
    typeof rec["avatar_url"] === "string" && rec["avatar_url"].trim().length > 0
      ? rec["avatar_url"].trim()
      : null
  const isBot = rec["type"] === "Bot" || login.endsWith("[bot]")
  return {
    login,
    ...(name !== null ? { name } : {}),
    ...(avatarUrl !== null ? { avatarUrl } : {}),
    ...(isBot ? { isBot: true } : {})
  }
}

const mapFileStatus = (raw: string | undefined): PullRequestDiffFileStatus => {
  const s = (raw ?? "").trim().toLowerCase()
  if (s === "added") return "added"
  if (s === "removed" || s === "deleted") return "deleted"
  if (s === "renamed") return "renamed"
  return "modified"
}

const formatUnifiedPatch = (files: ReadonlyArray<PullRequestDiffFile>): string =>
  files
    .map((f) => {
      const oldPath = f.previousPath ?? f.path
      const header = `diff --git a/${oldPath} b/${f.path}\n--- a/${oldPath}\n+++ b/${f.path}`
      return f.patch.trim().length > 0 ? `${header}\n${f.patch}` : header
    })
    .join("\n")

interface RawHttpResult {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly body: unknown
}

const mapRawHttpError = (res: RawHttpResult): SourceControlError => {
  const rec =
    typeof res.body === "object" && res.body !== null
      ? (res.body as Record<string, unknown>)
      : null
  const msg = typeof rec?.["message"] === "string" ? rec["message"].trim() : ""
  if (res.status === 401) {
    return new SourceControlError("github", "no_token", msg || "GitHub authentication failed.", 401)
  }
  if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) {
    return new SourceControlError("github", "rate_limited", msg || "GitHub API rate limit exceeded.", 429)
  }
  if (res.status === 403) {
    return new SourceControlError("github", "forbidden", msg || "GitHub API access forbidden.", 403)
  }
  if (res.status === 404) {
    return new SourceControlError("github", "not_found", msg || "GitHub resource not found.", 404)
  }
  if (res.status === 409) {
    return new SourceControlError("github", "conflict", msg || "GitHub resource conflict.", 409)
  }
  if (res.status === 422) {
    return new SourceControlError("github", "validation", msg || "GitHub validation failed.", 422)
  }
  return new SourceControlError(
    "github",
    "api_error",
    msg || `GitHub API request failed (${res.status}).`,
    res.status
  )
}

/**
 * Wraps the canonical `GitHubPrService` behind the pluggable `SourceControlDriverApi` contract
 * while preserving every existing path-scope 403 pre-merge guard, `openagents/verify` commit
 * status publisher, and CI auto-fix automation evaluator, and extending it with full inline
 * PR diff review, thread replies/resolution, reviewer/label pickers, and PR detail hydration.
 */
export const makeGitHubSourceControlDriver = (
  opts?: GitHubSourceControlDriverOptions
): SourceControlDriverApi => {
  const apiBaseUrl = (opts?.apiBaseUrl ?? DEFAULT_GITHUB_API_BASE_URL).replace(/\/+$/, "")
  const host = (opts?.host ?? "github.com").trim().toLowerCase()
  const fetchFn = opts?.fetchImpl ?? fetch
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const ghPrService = opts?.githubPrService ?? GitHubPrService.make(opts)

  const requireToken = (token: string): Effect.Effect<string, SourceControlError> => {
    const clean = token.trim()
    if (clean.length === 0) {
      return Effect.fail(
        new SourceControlError("github", "no_token", "GitHub access token is required.", 401)
      )
    }
    return Effect.succeed(clean)
  }

  const requireSlug = (
    repoSlug: string
  ): Effect.Effect<{ readonly owner: string; readonly repo: string; readonly canonical: string }, SourceControlError> => {
    const parsed = parseGitHubRepoSlug(repoSlug)
    if (parsed === null) {
      return Effect.fail(
        new SourceControlError(
          "github",
          "validation",
          `Invalid GitHub repository slug: "${repoSlug}"`,
          400
        )
      )
    }
    return Effect.succeed({
      owner: parsed.owner,
      repo: parsed.repo,
      canonical: `${parsed.owner}/${parsed.repo}`
    })
  }

  const requirePrNumber = (prNumber: number): Effect.Effect<number, SourceControlError> => {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) {
      return Effect.fail(
        new SourceControlError(
          "github",
          "validation",
          `Invalid pull request number: ${String(prNumber)}`,
          400
        )
      )
    }
    return Effect.succeed(prNumber)
  }

  const requestRaw = (
    token: string,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: Record<string, unknown> | undefined
  ): Effect.Effect<RawHttpResult, SourceControlError> =>
    Effect.tryPromise({
      try: async (): Promise<RawHttpResult> => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const headers: Record<string, string> = {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": GITHUB_API_VERSION,
            "User-Agent": GITHUB_USER_AGENT,
            Authorization: `Bearer ${token}`
          }
          if (body !== undefined) {
            headers["Content-Type"] = "application/json"
          }
          const res = await fetchFn(`${apiBaseUrl}${path}`, {
            method,
            headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            signal: controller.signal
          })
          const text = await res.text()
          let parsedBody: unknown = null
          if (text.length > 0) {
            try {
              parsedBody = JSON.parse(text) as unknown
            } catch {
              parsedBody = { message: text.slice(0, 500) }
            }
          }
          return { status: res.status, ok: res.ok, headers: res.headers, body: parsedBody }
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err) => {
        if (err instanceof SourceControlError) return err
        if (err instanceof Error && err.name === "AbortError") {
          return new SourceControlError(
            "github",
            "api_error",
            `GitHub API request timed out after ${timeoutMs}ms.`,
            504
          )
        }
        const raw = err instanceof Error ? err.message : String(err)
        const safe = token.length > 0 ? raw.split(token).join("[REDACTED]") : raw
        return new SourceControlError("github", "api_error", safe || "GitHub API request failed.", 502)
      }
    })

  const fetchDiffFiles = (
    token: string,
    owner: string,
    repo: string,
    prNumber: number
  ): Effect.Effect<ReadonlyArray<PullRequestDiffFile>, SourceControlError> =>
    requestRaw(
      token,
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=100`
    ).pipe(
      Effect.flatMap((res) => {
        if (!res.ok) return Effect.fail(mapRawHttpError(res))
        if (!Array.isArray(res.body)) return Effect.succeed([])
        const files: Array<PullRequestDiffFile> = []
        for (const item of res.body) {
          if (typeof item !== "object" || item === null) continue
          const rec = item as Record<string, unknown>
          const filename = typeof rec["filename"] === "string" ? rec["filename"].trim() : ""
          if (filename.length === 0) continue
          const previousPath =
            typeof rec["previous_filename"] === "string" && rec["previous_filename"].trim().length > 0
              ? rec["previous_filename"].trim()
              : null
          const patch = typeof rec["patch"] === "string" ? rec["patch"] : ""
          files.push({
            path: filename,
            ...(previousPath !== null ? { previousPath } : {}),
            status: mapFileStatus(typeof rec["status"] === "string" ? rec["status"] : undefined),
            additions: typeof rec["additions"] === "number" ? rec["additions"] : 0,
            deletions: typeof rec["deletions"] === "number" ? rec["deletions"] : 0,
            patch,
            ...(patch.length === 0 && (rec["changes"] === 0 || rec["status"] !== "renamed")
              ? { binary: false }
              : {})
          })
        }
        return Effect.succeed(files)
      })
    )

  return {
    kind: "github",
    host,

    resolveToken: (accountId, ctx) =>
      Effect.gen(function*() {
        const explicit = ctx?.explicitToken?.trim()
        if (explicit && explicit.length > 0) return explicit
        return yield* ghPrService.resolveToken(accountId, ctx)
      }),

    createPullRequest: (token, input) =>
      ghPrService.createPullRequest(token, input).pipe(
        Effect.map((pr) => toSyncedPullRequest(host, pr)),
        Effect.mapError(mapGitHubError)
      ),

    syncPullRequest: (token, input) =>
      ghPrService.syncPullRequest(token, input).pipe(
        Effect.map((pr) => toSyncedPullRequest(host, pr)),
        Effect.mapError(mapGitHubError)
      ),

    listPullRequests: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo, canonical } = yield* requireSlug(input.repoSlug)
        const ghState = input.state === "closed" || input.state === "merged" ? "closed" : input.state === "all" ? "all" : "open"
        const perPage = Math.min(Math.max(Math.floor(input.limit ?? 30), 1), 100)
        const res = yield* requestRaw(
          cleanToken,
          "GET",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=${ghState}&per_page=${perPage}&sort=updated&direction=desc`
        )
        if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
        const rawList = Array.isArray(res.body) ? (res.body as ReadonlyArray<GitHubPullRaw>) : []
        const filtered =
          input.state === "merged"
            ? rawList.filter((pr) => pr.merged === true || Boolean(pr.merged_at))
            : rawList
        return filtered.map((pr): SyncedPullRequest => ({
          provider: "github",
          host,
          repoSlug: canonical,
          prNumber: pr.number,
          title: pr.title,
          url: pr.html_url || `https://${host}/${canonical}/pull/${pr.number}`,
          branchName: pr.head?.ref ?? "",
          baseBranch: pr.base?.ref ?? "main",
          headSha: pr.head?.sha ?? "",
          status: derivePullRequestStatus(pr, []),
          mergeable: typeof pr.mergeable === "boolean" ? pr.mergeable : null,
          mergeableState: typeof pr.mergeable_state === "string" ? pr.mergeable_state : null,
          additions: typeof pr.additions === "number" ? pr.additions : 0,
          deletions: typeof pr.deletions === "number" ? pr.deletions : 0,
          ciPassed: 0,
          ciInProgress: 0,
          ciFailed: 0,
          failedChecks: [],
          approvedByLogins: [],
          changesRequestedByLogins: []
        }))
      }),

    getPullRequestDetail: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo, canonical } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`

        const prRes = yield* requestRaw(cleanToken, "GET", `${basePath}/pulls/${prNumber}`)
        if (!prRes.ok) return yield* Effect.fail(mapRawHttpError(prRes))
        if (typeof prRes.body !== "object" || prRes.body === null) {
          return yield* Effect.fail(
            new SourceControlError("github", "api_error", "Empty pull request payload.", 502)
          )
        }
        const prRaw = prRes.body as GitHubPullRaw & Record<string, unknown>
        const headSha = prRaw.head?.sha ?? ""

        const [
          reviewsRes,
          checksRes,
          issueCommentsRes,
          reviewCommentsRes,
          commitsRes,
          files
        ] = yield* Effect.all(
          [
            requestRaw(cleanToken, "GET", `${basePath}/pulls/${prNumber}/reviews?per_page=100`).pipe(
              Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: [] }))
            ),
            headSha.length > 0
              ? requestRaw(
                  cleanToken,
                  "GET",
                  `${basePath}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100&filter=latest`
                ).pipe(
                  Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: { check_runs: [] } }))
                )
              : Effect.succeed<RawHttpResult>({ status: 200, ok: true, headers: new Headers(), body: { check_runs: [] } }),
            requestRaw(cleanToken, "GET", `${basePath}/issues/${prNumber}/comments?per_page=100`).pipe(
              Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: [] }))
            ),
            requestRaw(cleanToken, "GET", `${basePath}/pulls/${prNumber}/comments?per_page=100`).pipe(
              Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: [] }))
            ),
            requestRaw(cleanToken, "GET", `${basePath}/pulls/${prNumber}/commits?per_page=100`).pipe(
              Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: [] }))
            ),
            fetchDiffFiles(cleanToken, owner, repo, prNumber).pipe(
              Effect.orElseSucceed((): ReadonlyArray<PullRequestDiffFile> => [])
            )
          ],
          { concurrency: "unbounded" }
        )

        const rawReviews = Array.isArray(reviewsRes.body)
          ? (reviewsRes.body as ReadonlyArray<GitHubReviewRaw & Record<string, unknown>>)
          : []
        const rawCheckRuns =
          typeof checksRes.body === "object" &&
          checksRes.body !== null &&
          Array.isArray((checksRes.body as Record<string, unknown>)["check_runs"])
            ? ((checksRes.body as Record<string, unknown>)["check_runs"] as ReadonlyArray<GitHubCheckRunRaw>)
            : []

        const checkSummary = summarizeCheckRuns(rawCheckRuns)
        const reviewSummary = summarizeReviews(rawReviews)
        const status = derivePullRequestStatus(prRaw, rawReviews)

        const checks: Array<PullRequestCheck> = rawCheckRuns.map((run, idx) => ({
          id: run.id !== undefined ? String(run.id) : `chk_${idx}`,
          name: run.name,
          status: mapCheckStatus(run),
          conclusion: run.conclusion ?? null,
          url: run.html_url ?? run.details_url ?? null,
          ...(run.started_at ? { startedAt: run.started_at } : {}),
          ...(run.completed_at ? { completedAt: run.completed_at } : {})
        }))

        const labels: Array<PullRequestLabel> = Array.isArray(prRaw["labels"])
          ? (prRaw["labels"] as ReadonlyArray<Record<string, unknown>>)
              .filter((l) => typeof l === "object" && l !== null && typeof l["name"] === "string")
              .map((l) => ({
                name: String(l["name"]),
                color: typeof l["color"] === "string" ? l["color"] : null,
                description: typeof l["description"] === "string" ? l["description"] : null
              }))
          : []

        const requestedReviewers: Array<PullRequestActor> = Array.isArray(prRaw["requested_reviewers"])
          ? (prRaw["requested_reviewers"] as ReadonlyArray<unknown>)
              .map(toActor)
              .filter((a): a is PullRequestActor => a !== null)
          : []
        const reviewerMap = new Map<string, PullRequestActor>()
        for (const r of requestedReviewers) {
          reviewerMap.set(r.login.toLowerCase(), r)
        }
        for (const rev of rawReviews) {
          const actor = toActor(rev.user)
          if (actor && !reviewerMap.has(actor.login.toLowerCase())) {
            reviewerMap.set(actor.login.toLowerCase(), actor)
          }
        }

        const comments: Array<PullRequestComment> = []
        if (Array.isArray(issueCommentsRes.body)) {
          for (const item of issueCommentsRes.body as ReadonlyArray<Record<string, unknown>>) {
            if (typeof item !== "object" || item === null) continue
            comments.push({
              id: String(item["id"] ?? ""),
              kind: "comment",
              author: toActor(item["user"]),
              body: typeof item["body"] === "string" ? item["body"] : "",
              createdAt: typeof item["created_at"] === "string" ? item["created_at"] : new Date(0).toISOString(),
              ...(typeof item["updated_at"] === "string" ? { updatedAt: item["updated_at"] } : {}),
              ...(typeof item["html_url"] === "string" ? { url: item["html_url"] } : {})
            })
          }
        }
        for (const rev of rawReviews) {
          const body = typeof rev["body"] === "string" ? rev["body"].trim() : ""
          const state = typeof rev.state === "string" ? rev.state : ""
          if (body.length === 0 && state.toUpperCase() === "COMMENTED") continue
          comments.push({
            id: `review_${String(rev.id ?? comments.length)}`,
            kind: "review",
            author: toActor(rev.user),
            body,
            createdAt:
              typeof rev.submitted_at === "string" && rev.submitted_at.length > 0
                ? rev.submitted_at
                : new Date(0).toISOString(),
            reviewState: state,
            ...(typeof rev["html_url"] === "string" ? { url: rev["html_url"] } : {})
          })
        }

        // Group GitHub pull request inline review comments into threads by root comment ID
        const rawInline = Array.isArray(reviewCommentsRes.body)
          ? (reviewCommentsRes.body as ReadonlyArray<Record<string, unknown>>)
          : []
        const threadBuckets = new Map<
          string,
          {
            path: string
            line: number | null
            oldLine: number | null
            side: "old" | "new"
            isOutdated: boolean
            comments: Array<PullRequestComment>
          }
        >()
        for (const item of rawInline) {
          if (typeof item !== "object" || item === null) continue
          const id = String(item["id"] ?? "")
          const rootId =
            item["in_reply_to_id"] !== undefined && item["in_reply_to_id"] !== null
              ? String(item["in_reply_to_id"])
              : id
          const path = typeof item["path"] === "string" ? item["path"] : ""
          const line =
            typeof item["line"] === "number"
              ? item["line"]
              : typeof item["original_line"] === "number"
                ? item["original_line"]
                : null
          const oldLine =
            typeof item["original_line"] === "number" ? item["original_line"] : null
          const side = item["side"] === "LEFT" ? ("old" as const) : ("new" as const)
          const comment: PullRequestComment = {
            id,
            kind: "review_comment",
            author: toActor(item["user"]),
            body: typeof item["body"] === "string" ? item["body"] : "",
            createdAt: typeof item["created_at"] === "string" ? item["created_at"] : new Date(0).toISOString(),
            ...(typeof item["html_url"] === "string" ? { url: item["html_url"] } : {}),
            ...(path ? { path } : {}),
            ...(line !== null ? { line } : {}),
            side
          }
          const existing = threadBuckets.get(rootId)
          if (existing) {
            existing.comments.push(comment)
          } else {
            threadBuckets.set(rootId, {
              path,
              line,
              oldLine,
              side,
              isOutdated: item["position"] === null && item["line"] === null,
              comments: [comment]
            })
          }
        }

        const reviewThreads: Array<PullRequestReviewThread> = [...threadBuckets.entries()].map(
          ([threadId, bucket]) => ({
            id: threadId,
            path: bucket.path,
            line: bucket.line,
            ...(bucket.oldLine !== null ? { oldLine: bucket.oldLine } : {}),
            side: bucket.side,
            isResolved: false,
            isOutdated: bucket.isOutdated,
            comments: bucket.comments
          })
        )

        const commits: Array<PullRequestCommit> = Array.isArray(commitsRes.body)
          ? (commitsRes.body as ReadonlyArray<Record<string, unknown>>).map((c) => {
              const commitObj =
                typeof c["commit"] === "object" && c["commit"] !== null
                  ? (c["commit"] as Record<string, unknown>)
                  : {}
              const authorMeta =
                typeof commitObj["author"] === "object" && commitObj["author"] !== null
                  ? (commitObj["author"] as Record<string, unknown>)
                  : {}
              const ghAuthor = toActor(c["author"])
              return {
                oid: typeof c["sha"] === "string" ? c["sha"] : "",
                message: typeof commitObj["message"] === "string" ? commitObj["message"] : "",
                author:
                  ghAuthor ??
                  (typeof authorMeta["name"] === "string" && authorMeta["name"].trim().length > 0
                    ? { login: authorMeta["name"].trim(), name: authorMeta["name"].trim() }
                    : null),
                committedAt:
                  typeof authorMeta["date"] === "string"
                    ? authorMeta["date"]
                    : new Date(0).toISOString(),
                ...(typeof c["html_url"] === "string" ? { url: c["html_url"] } : {})
              }
            })
          : []

        const detail: PullRequestDetail = {
          provider: "github",
          host,
          repoSlug: canonical,
          prNumber: prRaw.number,
          title: prRaw.title,
          body: typeof prRaw["body"] === "string" ? prRaw["body"] : "",
          url: prRaw.html_url || `https://${host}/${canonical}/pull/${prRaw.number}`,
          status,
          draft: prRaw.draft === true,
          author: toActor(prRaw["user"]),
          headBranch: prRaw.head?.ref ?? "",
          baseBranch: prRaw.base?.ref ?? "main",
          headSha,
          additions: typeof prRaw.additions === "number" ? prRaw.additions : 0,
          deletions: typeof prRaw.deletions === "number" ? prRaw.deletions : 0,
          mergeable: typeof prRaw.mergeable === "boolean" ? prRaw.mergeable : null,
          mergeableState:
            typeof prRaw.mergeable_state === "string" && prRaw.mergeable_state.trim().length > 0
              ? prRaw.mergeable_state.trim()
              : null,
          labels,
          reviewers: [...reviewerMap.values()],
          checks,
          commits,
          comments: comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
          reviewThreads,
          files: [...files],
          ciPassed: checkSummary.ciPassed,
          ciInProgress: checkSummary.ciInProgress,
          ciFailed: checkSummary.ciFailed,
          approvedByLogins: [...reviewSummary.approvedByLogins],
          changesRequestedByLogins: [...reviewSummary.changesRequestedByLogins],
          createdAt: typeof prRaw["created_at"] === "string" ? prRaw["created_at"] : new Date(0).toISOString(),
          updatedAt: typeof prRaw["updated_at"] === "string" ? prRaw["updated_at"] : new Date(0).toISOString(),
          ...(typeof prRaw.merged_at === "string" ? { mergedAt: prRaw.merged_at } : {}),
          ...(typeof prRaw["closed_at"] === "string" ? { closedAt: prRaw["closed_at"] } : {})
        }
        return detail
      }),

    getPullRequestDiff: (token, input): Effect.Effect<PullRequestDiffBundle, SourceControlError> =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const files = yield* fetchDiffFiles(cleanToken, owner, repo, prNumber)
        return {
          files,
          unifiedPatch: formatUnifiedPatch(files)
        }
      }),

    submitReview: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const event =
          input.verdict === "approve"
            ? "APPROVE"
            : input.verdict === "request_changes"
              ? "REQUEST_CHANGES"
              : "COMMENT"
        const comments = input.comments.map((c) => ({
          path: c.path,
          line: c.line,
          side: c.side === "old" ? "LEFT" : "RIGHT",
          body: c.body
        }))
        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/reviews`,
          {
            event,
            body: input.body,
            ...(comments.length > 0 ? { comments } : {})
          }
        )
        if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
        const rec =
          typeof res.body === "object" && res.body !== null
            ? (res.body as Record<string, unknown>)
            : {}
        return {
          reviewId: rec["id"] !== undefined ? String(rec["id"]) : null,
          verdict: input.verdict,
          commentCount: comments.length
        }
      }),

    addComment: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new SourceControlError("github", "validation", "Comment body is required.", 400)
          )
        }
        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${prNumber}/comments`,
          { body }
        )
        if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
        const rec =
          typeof res.body === "object" && res.body !== null
            ? (res.body as Record<string, unknown>)
            : {}
        return {
          id: String(rec["id"] ?? ""),
          url: typeof rec["html_url"] === "string" ? rec["html_url"] : null
        }
      }),

    replyToReviewThread: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new SourceControlError("github", "validation", "Reply body is required.", 400)
          )
        }
        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/comments/${encodeURIComponent(input.threadId)}/replies`,
          { body }
        )
        if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
        const rec =
          typeof res.body === "object" && res.body !== null
            ? (res.body as Record<string, unknown>)
            : {}
        return {
          id: String(rec["id"] ?? ""),
          url: typeof rec["html_url"] === "string" ? rec["html_url"] : null
        }
      }),

    setReviewThreadResolution: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        yield* requireSlug(input.repoSlug)
        yield* requirePrNumber(input.prNumber)
        const mutation = input.resolved
          ? `mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`
          : `mutation($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`
        const res = yield* requestRaw(cleanToken, "POST", "/graphql", {
          query: mutation,
          variables: { threadId: input.threadId }
        })
        if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
        return { threadId: input.threadId, resolved: input.resolved }
      }),

    updateReviewers: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/requested_reviewers`
        const add = (input.add ?? []).map((r) => r.trim()).filter((r) => r.length > 0)
        const remove = (input.remove ?? []).map((r) => r.trim()).filter((r) => r.length > 0)
        let latestLogins: Array<string> = []
        if (add.length > 0) {
          const res = yield* requestRaw(cleanToken, "POST", path, { reviewers: add })
          if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
          const rec = (res.body ?? {}) as Record<string, unknown>
          if (Array.isArray(rec["requested_reviewers"])) {
            latestLogins = (rec["requested_reviewers"] as ReadonlyArray<unknown>)
              .map(toActor)
              .filter((a): a is PullRequestActor => a !== null)
              .map((a) => a.login)
          }
        }
        if (remove.length > 0) {
          const res = yield* requestRaw(cleanToken, "DELETE", path, { reviewers: remove })
          if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
          const rec = (res.body ?? {}) as Record<string, unknown>
          if (Array.isArray(rec["requested_reviewers"])) {
            latestLogins = (rec["requested_reviewers"] as ReadonlyArray<unknown>)
              .map(toActor)
              .filter((a): a is PullRequestActor => a !== null)
              .map((a) => a.login)
          }
        }
        return { reviewers: latestLogins }
      }),

    updateLabels: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const cleanLabels = input.labels.map((l) => l.trim()).filter((l) => l.length > 0)
        const res = yield* requestRaw(
          cleanToken,
          "PUT",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${prNumber}/labels`,
          { labels: cleanLabels }
        )
        if (!res.ok) return yield* Effect.fail(mapRawHttpError(res))
        return { labels: cleanLabels }
      }),

    // Delegates directly to GitHubPrService so path-scope 403 guards stay 100% intact.
    mergePullRequest: (token, input) =>
      ghPrService.mergePullRequest(token, input).pipe(Effect.mapError(mapGitHubError)),

    publishCommitStatus: (token, input) =>
      ghPrService.publishCommitStatus(token, input).pipe(Effect.mapError(mapGitHubError)),

    listPullRequestFiles: (token, input) =>
      ghPrService.listPullRequestFiles(token, input).pipe(Effect.mapError(mapGitHubError)),

    checkPullRequestPathPolicy: (token, input) =>
      ghPrService.checkPullRequestPathPolicy(token, input).pipe(Effect.mapError(mapGitHubError)),

    evaluatePrAutomation: (existing, synced) => evaluatePrAutomation(existing, synced)
  }
}

export const GitHubSourceControlDriverLayer: Layer.Layer<
  SourceControlDriver,
  never,
  GitHubPrService
> = Layer.effect(
  SourceControlDriver,
  Effect.gen(function*() {
    const ghPrService = yield* GitHubPrService
    return makeGitHubSourceControlDriver({ githubPrService: ghPrService })
  })
)
