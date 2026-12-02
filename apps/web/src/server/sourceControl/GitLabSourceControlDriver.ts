import { Effect, Layer } from "effect"
import {
  evaluatePathScopePolicy,
  hasActivePathScopePolicy
} from "@openagentsinc/shared/path-scope-policy.ts"
import {
  parseGitLabRepoSlug,
  type PullRequestActor,
  type PullRequestCheck,
  type PullRequestCheckStatus,
  type PullRequestComment,
  type PullRequestCommit,
  type PullRequestDetail,
  type PullRequestDiffFile,
  type PullRequestDiffFileStatus,
  type PullRequestLabel,
  type PullRequestReviewThread
} from "@openagentsinc/shared/source-control.ts"
import type { PullRequestStatus } from "@openagentsinc/shared/teams-projects.ts"
import {
  evaluatePrAutomation,
  isValidCommitSha,
  truncateCommitStatusDescription,
  type FailedCheckSummary,
  type GitHubCommitStatusState
} from "../GitHubPrService.ts"
import {
  SourceControlDriver,
  SourceControlError,
  type PullRequestDiffBundle,
  type SourceControlDriverApi,
  type SyncedPullRequest
} from "./SourceControlDriver.ts"

const DEFAULT_GITLAB_API_BASE_URL = "https://gitlab.com/api/v4"
const DEFAULT_GITLAB_HOST = "gitlab.com"
const DEFAULT_TIMEOUT_MS = 10_000
const GITLAB_USER_AGENT = "OpenAgents-ControlPlane/1.0"

export interface GitLabSourceControlDriverOptions {
  readonly apiBaseUrl?: string | undefined
  readonly host?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly resolveStoredToken?: ((accountId: string) => Effect.Effect<string | null, never>) | undefined
}

interface RawHttpResult {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly body: unknown
}

export interface GitLabMergeRequestRaw {
  readonly iid: number
  readonly title: string
  readonly description?: string | null | undefined
  readonly web_url?: string | undefined
  readonly state: string
  readonly draft?: boolean | null | undefined
  readonly work_in_progress?: boolean | null | undefined
  readonly source_branch: string
  readonly target_branch: string
  readonly sha?: string | null | undefined
  readonly merge_status?: string | null | undefined
  readonly detailed_merge_status?: string | null | undefined
  readonly has_conflicts?: boolean | null | undefined
  readonly author?: Record<string, unknown> | null | undefined
  readonly reviewers?: ReadonlyArray<Record<string, unknown>> | null | undefined
  readonly labels?: ReadonlyArray<string | Record<string, unknown>> | null | undefined
  readonly diff_refs?: {
    readonly base_sha?: string | null | undefined
    readonly start_sha?: string | null | undefined
    readonly head_sha?: string | null | undefined
  } | null | undefined
  readonly head_pipeline?: {
    readonly id?: number | undefined
    readonly status?: string | undefined
    readonly web_url?: string | undefined
  } | null | undefined
  readonly created_at?: string | undefined
  readonly updated_at?: string | undefined
  readonly merged_at?: string | null | undefined
  readonly closed_at?: string | null | undefined
}

export interface GitLabPipelineJobRaw {
  readonly id?: number | undefined
  readonly name: string
  readonly stage?: string | undefined
  readonly status: string
  readonly web_url?: string | null | undefined
  readonly started_at?: string | null | undefined
  readonly finished_at?: string | null | undefined
  readonly allow_failure?: boolean | undefined
}

const mapGitLabHttpError = (res: RawHttpResult): SourceControlError => {
  const rec =
    typeof res.body === "object" && res.body !== null
      ? (res.body as Record<string, unknown>)
      : null
  const rawMsg =
    typeof rec?.["message"] === "string"
      ? rec["message"].trim()
      : Array.isArray(rec?.["message"])
        ? (rec["message"] as ReadonlyArray<unknown>).map(String).join("; ")
        : typeof rec?.["error"] === "string"
          ? rec["error"].trim()
          : ""

  if (res.status === 401) {
    return new SourceControlError("gitlab", "no_token", rawMsg || "GitLab authentication failed.", 401)
  }
  if (res.status === 429) {
    return new SourceControlError("gitlab", "rate_limited", rawMsg || "GitLab API rate limit exceeded.", 429)
  }
  if (res.status === 403) {
    return new SourceControlError("gitlab", "forbidden", rawMsg || "GitLab API access forbidden.", 403)
  }
  if (res.status === 404) {
    return new SourceControlError("gitlab", "not_found", rawMsg || "GitLab merge request or project not found.", 404)
  }
  if (res.status === 405 || res.status === 406 || res.status === 409) {
    return new SourceControlError("gitlab", "conflict", rawMsg || "GitLab merge request conflict.", res.status)
  }
  if (res.status === 422) {
    return new SourceControlError("gitlab", "validation", rawMsg || "GitLab validation failed.", 422)
  }
  return new SourceControlError(
    "gitlab",
    "api_error",
    rawMsg || `GitLab API request failed (${res.status}).`,
    res.status
  )
}

const toGitLabActor = (raw: unknown): PullRequestActor | null => {
  if (typeof raw !== "object" || raw === null) return null
  const rec = raw as Record<string, unknown>
  const login =
    typeof rec["username"] === "string" && rec["username"].trim().length > 0
      ? rec["username"].trim()
      : typeof rec["login"] === "string" && rec["login"].trim().length > 0
        ? rec["login"].trim()
        : ""
  if (login.length === 0) return null
  const name = typeof rec["name"] === "string" && rec["name"].trim().length > 0 ? rec["name"].trim() : null
  const avatarUrl =
    typeof rec["avatar_url"] === "string" && rec["avatar_url"].trim().length > 0
      ? rec["avatar_url"].trim()
      : null
  const isBot = rec["bot"] === true || login.endsWith("_bot")
  return {
    login,
    ...(name !== null ? { name } : {}),
    ...(avatarUrl !== null ? { avatarUrl } : {}),
    ...(isBot ? { isBot: true } : {})
  }
}

export const mapGitLabJobStatus = (status: string): PullRequestCheckStatus => {
  switch (status.trim().toLowerCase()) {
    case "success":
      return "success"
    case "failed":
      return "failure"
    case "canceled":
    case "cancelled":
      return "cancelled"
    case "skipped":
      return "skipped"
    case "manual":
      return "action_required"
    case "created":
    case "pending":
    case "waiting_for_resource":
    case "preparing":
    case "scheduled":
      return "queued"
    case "running":
      return "in_progress"
    default:
      return "neutral"
  }
}

export const summarizeGitLabPipelineJobs = (
  jobs: ReadonlyArray<GitLabPipelineJobRaw>
): {
  readonly ciPassed: number
  readonly ciInProgress: number
  readonly ciFailed: number
  readonly failedChecks: ReadonlyArray<FailedCheckSummary>
  readonly checks: ReadonlyArray<PullRequestCheck>
} => {
  let ciPassed = 0
  let ciInProgress = 0
  let ciFailed = 0
  const failedChecks: Array<FailedCheckSummary> = []
  const checks: Array<PullRequestCheck> = []

  for (let idx = 0; idx < jobs.length; idx++) {
    const job = jobs[idx]!
    const mapped = mapGitLabJobStatus(job.status)
    checks.push({
      id: job.id !== undefined ? String(job.id) : `job_${idx}`,
      name: job.stage ? `${job.stage}: ${job.name}` : job.name,
      status: mapped,
      conclusion: job.status,
      url: job.web_url ?? null,
      ...(job.started_at ? { startedAt: job.started_at } : {}),
      ...(job.finished_at ? { completedAt: job.finished_at } : {})
    })
    if (mapped === "success" || mapped === "skipped" || mapped === "neutral") {
      ciPassed += 1
    } else if (mapped === "queued" || mapped === "in_progress") {
      ciInProgress += 1
    } else if (job.allow_failure === true) {
      ciPassed += 1
    } else {
      ciFailed += 1
      failedChecks.push({
        name: job.name,
        conclusion: job.status,
        htmlUrl: job.web_url ?? null
      })
    }
  }

  return { ciPassed, ciInProgress, ciFailed, failedChecks, checks }
}

const countPatchLines = (patch: string): { readonly additions: number; readonly deletions: number } => {
  let additions = 0
  let deletions = 0
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1
  }
  return { additions, deletions }
}

const parseGitLabDiffFiles = (rawChanges: unknown): ReadonlyArray<PullRequestDiffFile> => {
  if (!Array.isArray(rawChanges)) return []
  const files: Array<PullRequestDiffFile> = []
  for (const item of rawChanges) {
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const newPath = typeof rec["new_path"] === "string" ? rec["new_path"].trim() : ""
    const oldPath = typeof rec["old_path"] === "string" ? rec["old_path"].trim() : ""
    const path = newPath || oldPath
    if (path.length === 0) continue
    const status: PullRequestDiffFileStatus =
      rec["new_file"] === true
        ? "added"
        : rec["deleted_file"] === true
          ? "deleted"
          : rec["renamed_file"] === true
            ? "renamed"
            : "modified"
    const patch = typeof rec["diff"] === "string" ? rec["diff"] : ""
    const counts = countPatchLines(patch)
    files.push({
      path,
      ...(status === "renamed" && oldPath.length > 0 && oldPath !== path
        ? { previousPath: oldPath }
        : {}),
      status,
      additions: counts.additions,
      deletions: counts.deletions,
      patch
    })
  }
  return files
}

const formatUnifiedPatch = (files: ReadonlyArray<PullRequestDiffFile>): string =>
  files
    .map((f) => {
      const oldPath = f.previousPath ?? f.path
      const header = `diff --git a/${oldPath} b/${f.path}\n--- a/${oldPath}\n+++ b/${f.path}`
      return f.patch.trim().length > 0 ? `${header}\n${f.patch}` : header
    })
    .join("\n")

export const deriveGitLabMrStatus = (
  mr: GitLabMergeRequestRaw,
  approvedByLogins: ReadonlyArray<string>
): PullRequestStatus => {
  const st = (mr.state ?? "").trim().toLowerCase()
  if (st === "merged" || Boolean(mr.merged_at)) return "merged"
  if (st === "closed") return "closed"
  if (mr.draft === true || mr.work_in_progress === true || /^draft:/i.test(mr.title)) {
    return "draft"
  }
  if (approvedByLogins.length > 0) return "approved"
  return "open"
}

const mapCommitStatusToGitLabState = (
  state: GitHubCommitStatusState
): "pending" | "success" | "failed" => {
  if (state === "success") return "success"
  if (state === "pending") return "pending"
  return "failed"
}

const mapGitLabStateToCommitStatus = (state: string): GitHubCommitStatusState => {
  switch (state.trim().toLowerCase()) {
    case "success":
      return "success"
    case "pending":
    case "running":
      return "pending"
    case "failed":
    case "canceled":
      return "failure"
    default:
      return "error"
  }
}

export const makeGitLabSourceControlDriver = (
  opts?: GitLabSourceControlDriverOptions
): SourceControlDriverApi => {
  const apiBaseUrl = (
    opts?.apiBaseUrl ??
    process.env["GITLAB_API_BASE_URL"] ??
    DEFAULT_GITLAB_API_BASE_URL
  ).replace(/\/+$/, "")
  const host = (opts?.host ?? process.env["GITLAB_HOST"] ?? DEFAULT_GITLAB_HOST)
    .trim()
    .toLowerCase()
  const fetchFn = opts?.fetchImpl ?? fetch
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const resolveStoredToken = opts?.resolveStoredToken

  const requireToken = (token: string): Effect.Effect<string, SourceControlError> => {
    const clean = token.trim()
    if (clean.length === 0) {
      return Effect.fail(
        new SourceControlError("gitlab", "no_token", "GitLab access token is required.", 401)
      )
    }
    return Effect.succeed(clean)
  }

  const requireProject = (
    repoSlug: string
  ): Effect.Effect<{ readonly projectPath: string; readonly encoded: string; readonly host: string }, SourceControlError> => {
    const parsed = parseGitLabRepoSlug(repoSlug, host)
    if (parsed === null) {
      return Effect.fail(
        new SourceControlError(
          "gitlab",
          "validation",
          `Invalid GitLab project path: "${repoSlug}"`,
          400
        )
      )
    }
    return Effect.succeed({
      projectPath: parsed.projectPath,
      encoded: encodeURIComponent(parsed.projectPath),
      host: parsed.host
    })
  }

  const requireIid = (iid: number): Effect.Effect<number, SourceControlError> => {
    if (!Number.isSafeInteger(iid) || iid < 1) {
      return Effect.fail(
        new SourceControlError(
          "gitlab",
          "validation",
          `Invalid merge request IID: ${String(iid)}`,
          400
        )
      )
    }
    return Effect.succeed(iid)
  }

  const requestRaw = (
    token: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: Record<string, unknown> | undefined
  ): Effect.Effect<RawHttpResult, SourceControlError> =>
    Effect.tryPromise({
      try: async (): Promise<RawHttpResult> => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const headers: Record<string, string> = {
            Accept: "application/json",
            "User-Agent": GITLAB_USER_AGENT,
            "PRIVATE-TOKEN": token,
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
            "gitlab",
            "api_error",
            `GitLab API request timed out after ${timeoutMs}ms.`,
            504
          )
        }
        const raw = err instanceof Error ? err.message : String(err)
        const safe = token.length > 0 ? raw.split(token).join("[REDACTED]") : raw
        return new SourceControlError("gitlab", "api_error", safe || "GitLab API request failed.", 502)
      }
    })

  const fetchApprovals = (
    token: string,
    encodedProject: string,
    iid: number
  ): Effect.Effect<ReadonlyArray<string>, SourceControlError> =>
    requestRaw(token, "GET", `/projects/${encodedProject}/merge_requests/${iid}/approvals`).pipe(
      Effect.map((res) => {
        if (!res.ok || typeof res.body !== "object" || res.body === null) return []
        const rec = res.body as Record<string, unknown>
        const approvedBy = Array.isArray(rec["approved_by"])
          ? (rec["approved_by"] as ReadonlyArray<Record<string, unknown>>)
          : []
        const logins: Array<string> = []
        for (const entry of approvedBy) {
          const actor = toGitLabActor(entry["user"] ?? entry)
          if (actor) logins.push(actor.login)
        }
        return logins
      }),
      Effect.orElseSucceed(() => [])
    )

  const fetchPipelineJobs = (
    token: string,
    encodedProject: string,
    pipelineId: number | undefined
  ): Effect.Effect<ReadonlyArray<GitLabPipelineJobRaw>, SourceControlError> => {
    if (pipelineId === undefined || !Number.isFinite(pipelineId)) {
      return Effect.succeed([])
    }
    return requestRaw(
      token,
      "GET",
      `/projects/${encodedProject}/pipelines/${pipelineId}/jobs?per_page=100`
    ).pipe(
      Effect.map((res) =>
        res.ok && Array.isArray(res.body)
          ? (res.body as ReadonlyArray<GitLabPipelineJobRaw>)
          : []
      ),
      Effect.orElseSucceed(() => [])
    )
  }

  const fetchDiffFiles = (
    token: string,
    encodedProject: string,
    iid: number
  ): Effect.Effect<ReadonlyArray<PullRequestDiffFile>, SourceControlError> =>
    requestRaw(
      token,
      "GET",
      `/projects/${encodedProject}/merge_requests/${iid}/diffs?per_page=100`
    ).pipe(
      Effect.flatMap((res) => {
        if (res.ok && Array.isArray(res.body)) {
          return Effect.succeed(parseGitLabDiffFiles(res.body))
        }
        // Fallback to `/changes` on older GitLab versions
        return requestRaw(
          token,
          "GET",
          `/projects/${encodedProject}/merge_requests/${iid}/changes`
        ).pipe(
          Effect.flatMap((fallback) => {
            if (!fallback.ok) return Effect.fail(mapGitLabHttpError(fallback))
            const rec =
              typeof fallback.body === "object" && fallback.body !== null
                ? (fallback.body as Record<string, unknown>)
                : {}
            return Effect.succeed(parseGitLabDiffFiles(rec["changes"]))
          })
        )
      })
    )

  const listPullRequestFilesImpl = (
    token: string,
    input: { readonly repoSlug: string; readonly prNumber: number }
  ): Effect.Effect<ReadonlyArray<string>, SourceControlError> =>
    Effect.gen(function*() {
      const cleanToken = yield* requireToken(token)
      const { encoded } = yield* requireProject(input.repoSlug)
      const iid = yield* requireIid(input.prNumber)
      const diffs = yield* fetchDiffFiles(cleanToken, encoded, iid)
      const seen = new Set<string>()
      const filenames: Array<string> = []
      for (const file of diffs) {
        if (!seen.has(file.path)) {
          seen.add(file.path)
          filenames.push(file.path)
        }
        if (file.previousPath && !seen.has(file.previousPath)) {
          seen.add(file.previousPath)
          filenames.push(file.previousPath)
        }
      }
      return filenames
    })

  const checkPullRequestPathPolicyImpl = (
    token: string,
    input: {
      readonly repoSlug: string
      readonly prNumber: number
      readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
      readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
    }
  ) =>
    Effect.gen(function*() {
      const { projectPath } = yield* requireProject(input.repoSlug)
      const iid = yield* requireIid(input.prNumber)
      const files = yield* listPullRequestFilesImpl(token, {
        repoSlug: input.repoSlug,
        prNumber: iid
      })
      const evaluation = evaluatePathScopePolicy(files, {
        allowedPathGlobs: input.allowedPathGlobs,
        forbiddenPathGlobs: input.forbiddenPathGlobs
      })
      return {
        repoSlug: projectPath,
        prNumber: iid,
        files,
        ...evaluation
      }
    })

  const buildSyncedMr = (
    mrHost: string,
    projectPath: string,
    mr: GitLabMergeRequestRaw,
    approvedByLogins: ReadonlyArray<string>,
    jobs: ReadonlyArray<GitLabPipelineJobRaw>,
    diffs: ReadonlyArray<PullRequestDiffFile>
  ): SyncedPullRequest => {
    const jobSummary = summarizeGitLabPipelineJobs(jobs)
    const additions = diffs.reduce((acc, f) => acc + f.additions, 0)
    const deletions = diffs.reduce((acc, f) => acc + f.deletions, 0)
    const status = deriveGitLabMrStatus(mr, approvedByLogins)
    const mergeable =
      mr.has_conflicts === true
        ? false
        : mr.detailed_merge_status === "mergeable" || mr.merge_status === "can_be_merged"
          ? true
          : mr.detailed_merge_status === "cannot_be_merged" || mr.merge_status === "cannot_be_merged"
            ? false
            : null

    return {
      provider: "gitlab",
      host: mrHost,
      repoSlug: projectPath,
      prNumber: mr.iid,
      title: mr.title,
      url: mr.web_url || `https://${mrHost}/${projectPath}/-/merge_requests/${mr.iid}`,
      branchName: mr.source_branch ?? "",
      baseBranch: mr.target_branch ?? "main",
      headSha: mr.sha ?? mr.diff_refs?.head_sha ?? "",
      status,
      mergeable,
      mergeableState: mr.detailed_merge_status ?? mr.merge_status ?? null,
      additions,
      deletions,
      ciPassed: jobSummary.ciPassed,
      ciInProgress: jobSummary.ciInProgress,
      ciFailed: jobSummary.ciFailed,
      failedChecks: jobSummary.failedChecks,
      approvedByLogins,
      changesRequestedByLogins: []
    }
  }

  return {
    kind: "gitlab",
    host,

    resolveToken: (accountId, ctx) =>
      Effect.gen(function*() {
        const explicit = ctx?.explicitToken?.trim()
        if (explicit && explicit.length > 0) return explicit
        if (resolveStoredToken !== undefined) {
          const stored = yield* resolveStoredToken(accountId)
          if (stored && stored.trim().length > 0) return stored.trim()
        }
        const envToken = (process.env["GITLAB_TOKEN"] ?? process.env["OA_GITLAB_TOKEN"] ?? "").trim()
        return envToken.length > 0 ? envToken : null
      }),

    createPullRequest: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded, host: mrHost } = yield* requireProject(input.repoSlug)
        const title = input.title.trim()
        const sourceBranch = input.head.trim()
        const targetBranch = input.base?.trim() || "main"
        if (title.length === 0 || sourceBranch.length === 0) {
          return yield* Effect.fail(
            new SourceControlError(
              "gitlab",
              "validation",
              "Merge request title and source branch are required.",
              400
            )
          )
        }
        const effectiveTitle =
          input.draft === true && !/^draft:/i.test(title) ? `Draft: ${title}` : title

        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/projects/${encoded}/merge_requests`,
          {
            source_branch: sourceBranch,
            target_branch: targetBranch,
            title: effectiveTitle,
            ...(input.body !== undefined ? { description: input.body } : {})
          }
        )

        if (res.ok && typeof res.body === "object" && res.body !== null) {
          const mr = res.body as GitLabMergeRequestRaw
          const [jobs, diffs] = yield* Effect.all(
            [
              fetchPipelineJobs(cleanToken, encoded, mr.head_pipeline?.id),
              fetchDiffFiles(cleanToken, encoded, mr.iid).pipe(Effect.orElseSucceed(() => []))
            ],
            { concurrency: 2 }
          )
          return buildSyncedMr(mrHost, projectPath, mr, [], jobs, diffs)
        }

        // Idempotent recovery on HTTP 409 (already exists for source_branch)
        if (res.status === 409) {
          const existingRes = yield* requestRaw(
            cleanToken,
            "GET",
            `/projects/${encoded}/merge_requests?state=opened&source_branch=${encodeURIComponent(sourceBranch)}`
          )
          if (existingRes.ok && Array.isArray(existingRes.body) && existingRes.body.length > 0) {
            const mr = existingRes.body[0] as GitLabMergeRequestRaw
            const [approvals, jobs, diffs] = yield* Effect.all(
              [
                fetchApprovals(cleanToken, encoded, mr.iid),
                fetchPipelineJobs(cleanToken, encoded, mr.head_pipeline?.id),
                fetchDiffFiles(cleanToken, encoded, mr.iid).pipe(Effect.orElseSucceed(() => []))
              ],
              { concurrency: 3 }
            )
            return buildSyncedMr(mrHost, projectPath, mr, approvals, jobs, diffs)
          }
        }

        return yield* Effect.fail(mapGitLabHttpError(res))
      }),

    syncPullRequest: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded, host: mrHost } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)

        const mrRes = yield* requestRaw(cleanToken, "GET", `/projects/${encoded}/merge_requests/${iid}`)
        if (!mrRes.ok) return yield* Effect.fail(mapGitLabHttpError(mrRes))
        const mr = mrRes.body as GitLabMergeRequestRaw

        const [approvals, jobs, diffs] = yield* Effect.all(
          [
            fetchApprovals(cleanToken, encoded, iid),
            fetchPipelineJobs(cleanToken, encoded, mr.head_pipeline?.id),
            fetchDiffFiles(cleanToken, encoded, iid).pipe(Effect.orElseSucceed(() => []))
          ],
          { concurrency: 3 }
        )
        return buildSyncedMr(mrHost, projectPath, mr, approvals, jobs, diffs)
      }),

    listPullRequests: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded, host: mrHost } = yield* requireProject(input.repoSlug)
        const glState =
          input.state === "open"
            ? "opened"
            : input.state === "closed"
              ? "closed"
              : input.state === "merged"
                ? "merged"
                : "all"
        const perPage = Math.min(Math.max(Math.floor(input.limit ?? 30), 1), 100)
        const res = yield* requestRaw(
          cleanToken,
          "GET",
          `/projects/${encoded}/merge_requests?state=${glState}&per_page=${perPage}&order_by=updated_at&sort=desc`
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        const list = Array.isArray(res.body) ? (res.body as ReadonlyArray<GitLabMergeRequestRaw>) : []
        return list.map((mr) => buildSyncedMr(mrHost, projectPath, mr, [], [], []))
      }),

    getPullRequestDetail: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded, host: mrHost } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)

        const mrRes = yield* requestRaw(cleanToken, "GET", `/projects/${encoded}/merge_requests/${iid}`)
        if (!mrRes.ok) return yield* Effect.fail(mapGitLabHttpError(mrRes))
        const mr = mrRes.body as GitLabMergeRequestRaw

        const [approvals, jobs, diffs, discussionsRes, commitsRes] = yield* Effect.all(
          [
            fetchApprovals(cleanToken, encoded, iid),
            fetchPipelineJobs(cleanToken, encoded, mr.head_pipeline?.id),
            fetchDiffFiles(cleanToken, encoded, iid).pipe(Effect.orElseSucceed(() => [])),
            requestRaw(
              cleanToken,
              "GET",
              `/projects/${encoded}/merge_requests/${iid}/discussions?per_page=100`
            ).pipe(
              Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: [] }))
            ),
            requestRaw(
              cleanToken,
              "GET",
              `/projects/${encoded}/merge_requests/${iid}/commits?per_page=100`
            ).pipe(
              Effect.orElseSucceed((): RawHttpResult => ({ status: 200, ok: true, headers: new Headers(), body: [] }))
            )
          ],
          { concurrency: "unbounded" }
        )

        const jobSummary = summarizeGitLabPipelineJobs(jobs)
        const additions = diffs.reduce((acc, f) => acc + f.additions, 0)
        const deletions = diffs.reduce((acc, f) => acc + f.deletions, 0)
        const status = deriveGitLabMrStatus(mr, approvals)
        const mrUrl = mr.web_url || `https://${mrHost}/${projectPath}/-/merge_requests/${iid}`

        const comments: Array<PullRequestComment> = []
        const reviewThreads: Array<PullRequestReviewThread> = []
        const rawDiscussions = Array.isArray(discussionsRes.body)
          ? (discussionsRes.body as ReadonlyArray<Record<string, unknown>>)
          : []
        for (const disc of rawDiscussions) {
          if (typeof disc !== "object" || disc === null) continue
          const discId = String(disc["id"] ?? "")
          const notes = Array.isArray(disc["notes"])
            ? (disc["notes"] as ReadonlyArray<Record<string, unknown>>).filter(
                (n) => n["system"] !== true
              )
            : []
          if (notes.length === 0) continue
          const firstNote = notes[0]!
          const pos =
            typeof firstNote["position"] === "object" && firstNote["position"] !== null
              ? (firstNote["position"] as Record<string, unknown>)
              : null
          const posPath =
            typeof pos?.["new_path"] === "string"
              ? pos["new_path"]
              : typeof pos?.["old_path"] === "string"
                ? pos["old_path"]
                : null

          if (posPath !== null && posPath.trim().length > 0) {
            const newLine = typeof pos?.["new_line"] === "number" ? pos["new_line"] : null
            const oldLine = typeof pos?.["old_line"] === "number" ? pos["old_line"] : null
            const side = newLine === null && oldLine !== null ? ("old" as const) : ("new" as const)
            const threadComments: Array<PullRequestComment> = notes.map((n) => ({
              id: String(n["id"] ?? ""),
              kind: "review_comment",
              author: toGitLabActor(n["author"]),
              body: typeof n["body"] === "string" ? n["body"] : "",
              createdAt: typeof n["created_at"] === "string" ? n["created_at"] : new Date(0).toISOString(),
              url: `${mrUrl}#note_${String(n["id"] ?? "")}`,
              path: posPath,
              ...(newLine !== null ? { line: newLine } : oldLine !== null ? { line: oldLine } : {}),
              side
            }))
            const isResolved = notes.every((n) => n["resolvable"] !== true || n["resolved"] === true) &&
              notes.some((n) => n["resolvable"] === true)
            reviewThreads.push({
              id: discId,
              path: posPath,
              line: newLine ?? oldLine,
              ...(oldLine !== null ? { oldLine } : {}),
              side,
              isResolved,
              isOutdated:
                typeof pos?.["head_sha"] === "string" &&
                typeof mr.diff_refs?.head_sha === "string" &&
                pos["head_sha"] !== mr.diff_refs.head_sha,
              comments: threadComments
            })
          } else {
            for (const n of notes) {
              comments.push({
                id: String(n["id"] ?? ""),
                kind: "comment",
                author: toGitLabActor(n["author"]),
                body: typeof n["body"] === "string" ? n["body"] : "",
                createdAt: typeof n["created_at"] === "string" ? n["created_at"] : new Date(0).toISOString(),
                url: `${mrUrl}#note_${String(n["id"] ?? "")}`
              })
            }
          }
        }

        const commits: Array<PullRequestCommit> = Array.isArray(commitsRes.body)
          ? (commitsRes.body as ReadonlyArray<Record<string, unknown>>).map((c) => ({
              oid: typeof c["id"] === "string" ? c["id"] : "",
              message:
                typeof c["message"] === "string"
                  ? c["message"]
                  : typeof c["title"] === "string"
                    ? c["title"]
                    : "",
              author:
                typeof c["author_name"] === "string" && c["author_name"].trim().length > 0
                  ? { login: c["author_name"].trim(), name: c["author_name"].trim() }
                  : null,
              committedAt:
                typeof c["committed_date"] === "string"
                  ? c["committed_date"]
                  : typeof c["created_at"] === "string"
                    ? c["created_at"]
                    : new Date(0).toISOString(),
              ...(typeof c["web_url"] === "string" ? { url: c["web_url"] } : {})
            }))
          : []

        const labels: Array<PullRequestLabel> = Array.isArray(mr.labels)
          ? mr.labels
              .map((l): PullRequestLabel | null => {
                if (typeof l === "string" && l.trim().length > 0) return { name: l.trim() }
                if (typeof l === "object" && l !== null && typeof l["name"] === "string") {
                  return {
                    name: String(l["name"]),
                    color: typeof l["color"] === "string" ? l["color"] : null,
                    description: typeof l["description"] === "string" ? l["description"] : null
                  }
                }
                return null
              })
              .filter((x): x is PullRequestLabel => x !== null)
          : []

        const reviewers: Array<PullRequestActor> = Array.isArray(mr.reviewers)
          ? mr.reviewers.map(toGitLabActor).filter((a): a is PullRequestActor => a !== null)
          : []

        const detail: PullRequestDetail = {
          provider: "gitlab",
          host: mrHost,
          repoSlug: projectPath,
          prNumber: mr.iid,
          title: mr.title,
          body: typeof mr.description === "string" ? mr.description : "",
          url: mrUrl,
          status,
          draft: mr.draft === true || mr.work_in_progress === true,
          author: toGitLabActor(mr.author),
          headBranch: mr.source_branch ?? "",
          baseBranch: mr.target_branch ?? "main",
          headSha: mr.sha ?? mr.diff_refs?.head_sha ?? "",
          additions,
          deletions,
          mergeable:
            mr.has_conflicts === true
              ? false
              : mr.detailed_merge_status === "mergeable" || mr.merge_status === "can_be_merged"
                ? true
                : null,
          mergeableState: mr.detailed_merge_status ?? mr.merge_status ?? null,
          labels,
          reviewers,
          checks: [...jobSummary.checks],
          commits,
          comments: comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
          reviewThreads,
          files: [...diffs],
          ciPassed: jobSummary.ciPassed,
          ciInProgress: jobSummary.ciInProgress,
          ciFailed: jobSummary.ciFailed,
          approvedByLogins: [...approvals],
          changesRequestedByLogins: [],
          createdAt: mr.created_at ?? new Date(0).toISOString(),
          updatedAt: mr.updated_at ?? new Date(0).toISOString(),
          ...(mr.merged_at ? { mergedAt: mr.merged_at } : {}),
          ...(mr.closed_at ? { closedAt: mr.closed_at } : {})
        }
        return detail
      }),

    getPullRequestDiff: (token, input): Effect.Effect<PullRequestDiffBundle, SourceControlError> =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { encoded } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)
        const files = yield* fetchDiffFiles(cleanToken, encoded, iid)
        return {
          files,
          unifiedPatch: formatUnifiedPatch(files)
        }
      }),

    submitReview: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { encoded } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)

        // Read diff_refs so inline discussions bind to exact commit SHAs
        const mrRes = yield* requestRaw(cleanToken, "GET", `/projects/${encoded}/merge_requests/${iid}`)
        if (!mrRes.ok) return yield* Effect.fail(mapGitLabHttpError(mrRes))
        const mr = mrRes.body as GitLabMergeRequestRaw
        const diffRefs = mr.diff_refs

        for (const comment of input.comments) {
          const position: Record<string, unknown> = {
            position_type: "text",
            base_sha: diffRefs?.base_sha ?? "",
            start_sha: diffRefs?.start_sha ?? diffRefs?.base_sha ?? "",
            head_sha: diffRefs?.head_sha ?? mr.sha ?? "",
            old_path: comment.path,
            new_path: comment.path,
            ...(comment.side === "old" ? { old_line: comment.line } : { new_line: comment.line })
          }
          const discRes = yield* requestRaw(
            cleanToken,
            "POST",
            `/projects/${encoded}/merge_requests/${iid}/discussions`,
            {
              body: comment.body,
              position
            }
          )
          if (!discRes.ok) return yield* Effect.fail(mapGitLabHttpError(discRes))
        }

        let reviewId: string | null = null
        const trimmedBody = input.body.trim()
        const noteText =
          input.verdict === "request_changes" && trimmedBody.length > 0
            ? `[Changes requested]\n\n${trimmedBody}`
            : input.verdict === "request_changes"
              ? "[Changes requested]"
              : trimmedBody

        if (noteText.length > 0) {
          const noteRes = yield* requestRaw(
            cleanToken,
            "POST",
            `/projects/${encoded}/merge_requests/${iid}/notes`,
            { body: noteText }
          )
          if (!noteRes.ok) return yield* Effect.fail(mapGitLabHttpError(noteRes))
          const rec = (noteRes.body ?? {}) as Record<string, unknown>
          reviewId = rec["id"] !== undefined ? String(rec["id"]) : null
        }

        if (input.verdict === "approve") {
          const approveRes = yield* requestRaw(
            cleanToken,
            "POST",
            `/projects/${encoded}/merge_requests/${iid}/approve`,
            mr.sha ? { sha: mr.sha } : {}
          )
          if (!approveRes.ok) return yield* Effect.fail(mapGitLabHttpError(approveRes))
        }

        return {
          reviewId,
          verdict: input.verdict,
          commentCount: input.comments.length
        }
      }),

    addComment: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded, host: mrHost } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new SourceControlError("gitlab", "validation", "Comment body is required.", 400)
          )
        }
        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/projects/${encoded}/merge_requests/${iid}/notes`,
          { body }
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        const rec = (res.body ?? {}) as Record<string, unknown>
        const id = String(rec["id"] ?? "")
        return {
          id,
          url: id ? `https://${mrHost}/${projectPath}/-/merge_requests/${iid}#note_${id}` : null
        }
      }),

    replyToReviewThread: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded, host: mrHost } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new SourceControlError("gitlab", "validation", "Reply body is required.", 400)
          )
        }
        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/projects/${encoded}/merge_requests/${iid}/discussions/${encodeURIComponent(input.threadId)}/notes`,
          { body }
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        const rec = (res.body ?? {}) as Record<string, unknown>
        const id = String(rec["id"] ?? "")
        return {
          id,
          url: id ? `https://${mrHost}/${projectPath}/-/merge_requests/${iid}#note_${id}` : null
        }
      }),

    setReviewThreadResolution: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { encoded } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)
        const res = yield* requestRaw(
          cleanToken,
          "PUT",
          `/projects/${encoded}/merge_requests/${iid}/discussions/${encodeURIComponent(input.threadId)}`,
          { resolved: input.resolved }
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        return { threadId: input.threadId, resolved: input.resolved }
      }),

    updateReviewers: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { encoded } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)
        const mrRes = yield* requestRaw(cleanToken, "GET", `/projects/${encoded}/merge_requests/${iid}`)
        if (!mrRes.ok) return yield* Effect.fail(mapGitLabHttpError(mrRes))
        const mr = mrRes.body as GitLabMergeRequestRaw
        const current = new Map<string, number>()
        for (const r of mr.reviewers ?? []) {
          const username = typeof r["username"] === "string" ? r["username"].trim() : ""
          const id = typeof r["id"] === "number" ? r["id"] : null
          if (username && id !== null) current.set(username.toLowerCase(), id)
        }
        for (const rem of input.remove ?? []) {
          current.delete(rem.trim().toLowerCase())
        }
        for (const addLogin of input.add ?? []) {
          const clean = addLogin.trim()
          if (clean.length === 0 || current.has(clean.toLowerCase())) continue
          const uRes = yield* requestRaw(
            cleanToken,
            "GET",
            `/users?username=${encodeURIComponent(clean)}`
          )
          if (uRes.ok && Array.isArray(uRes.body) && uRes.body.length > 0) {
            const first = uRes.body[0] as Record<string, unknown>
            if (typeof first["id"] === "number") {
              current.set(clean.toLowerCase(), first["id"])
            }
          }
        }
        const putRes = yield* requestRaw(
          cleanToken,
          "PUT",
          `/projects/${encoded}/merge_requests/${iid}`,
          { reviewer_ids: [...current.values()] }
        )
        if (!putRes.ok) return yield* Effect.fail(mapGitLabHttpError(putRes))
        return { reviewers: [...current.keys()] }
      }),

    updateLabels: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { encoded } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)
        const cleanLabels = input.labels.map((l) => l.trim()).filter((l) => l.length > 0)
        const res = yield* requestRaw(
          cleanToken,
          "PUT",
          `/projects/${encoded}/merge_requests/${iid}`,
          { labels: cleanLabels.join(",") }
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        return { labels: cleanLabels }
      }),

    mergePullRequest: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { projectPath, encoded } = yield* requireProject(input.repoSlug)
        const iid = yield* requireIid(input.prNumber)

        // Preserve OpenAgents' fail-closed path-scope pre-merge 403 guardrail on GitLab!
        if (
          hasActivePathScopePolicy({
            allowedPathGlobs: input.allowedPathGlobs,
            forbiddenPathGlobs: input.forbiddenPathGlobs
          })
        ) {
          const report = yield* checkPullRequestPathPolicyImpl(cleanToken, {
            repoSlug: input.repoSlug,
            prNumber: iid,
            allowedPathGlobs: input.allowedPathGlobs,
            forbiddenPathGlobs: input.forbiddenPathGlobs
          })
          if (!report.ok) {
            return yield* Effect.fail(
              new SourceControlError(
                "gitlab",
                "forbidden",
                `Merge blocked by path-scope policy on ${projectPath}!${iid}: ${report.summary}`,
                403
              )
            )
          }
        }

        const mergeBody: Record<string, unknown> = {
          ...(input.mergeMethod === "squash" ? { squash: true } : {}),
          ...(input.commitTitle && input.commitTitle.trim().length > 0
            ? { merge_commit_message: input.commitTitle.trim() }
            : {}),
          ...(input.sha && input.sha.trim().length > 0 ? { sha: input.sha.trim() } : {})
        }

        const res = yield* requestRaw(
          cleanToken,
          "PUT",
          `/projects/${encoded}/merge_requests/${iid}/merge`,
          mergeBody
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        const rec = (res.body ?? {}) as Record<string, unknown>
        return {
          merged: rec["state"] === "merged" || Boolean(rec["merge_commit_sha"]),
          sha:
            typeof rec["merge_commit_sha"] === "string" && rec["merge_commit_sha"].length > 0
              ? rec["merge_commit_sha"]
              : typeof rec["squash_commit_sha"] === "string" && rec["squash_commit_sha"].length > 0
                ? rec["squash_commit_sha"]
                : null,
          message: "Merge Request successfully merged"
        }
      }),

    publishCommitStatus: (token, input) =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { encoded } = yield* requireProject(input.repoSlug)
        const cleanSha = input.sha.trim()
        if (!isValidCommitSha(cleanSha)) {
          return yield* Effect.fail(
            new SourceControlError(
              "gitlab",
              "validation",
              `Invalid GitLab commit SHA: "${input.sha}"`,
              400
            )
          )
        }
        const context = input.context.trim().slice(0, 255)
        if (context.length === 0) {
          return yield* Effect.fail(
            new SourceControlError("gitlab", "validation", "Commit status context is required.", 400)
          )
        }
        const description = truncateCommitStatusDescription(input.description)
        const glState = mapCommitStatusToGitLabState(input.state)
        const res = yield* requestRaw(
          cleanToken,
          "POST",
          `/projects/${encoded}/statuses/${encodeURIComponent(cleanSha)}`,
          {
            state: glState,
            name: context,
            description,
            ...(input.targetUrl && input.targetUrl.trim().length > 0
              ? { target_url: input.targetUrl.trim() }
              : {})
          }
        )
        if (!res.ok) return yield* Effect.fail(mapGitLabHttpError(res))
        const rec = (res.body ?? {}) as Record<string, unknown>
        return {
          id: typeof rec["id"] === "number" ? rec["id"] : null,
          sha: cleanSha,
          state:
            typeof rec["status"] === "string"
              ? mapGitLabStateToCommitStatus(rec["status"])
              : input.state,
          context: typeof rec["name"] === "string" && rec["name"].trim().length > 0 ? rec["name"] : context,
          description: typeof rec["description"] === "string" ? rec["description"] : description,
          targetUrl:
            typeof rec["target_url"] === "string" && rec["target_url"].trim().length > 0
              ? rec["target_url"]
              : (input.targetUrl ?? null),
          url: typeof rec["url"] === "string" ? rec["url"] : null
        }
      }),

    listPullRequestFiles: listPullRequestFilesImpl,

    checkPullRequestPathPolicy: checkPullRequestPathPolicyImpl,

    evaluatePrAutomation: (existing, synced) => evaluatePrAutomation(existing, synced)
  }
}

export const GitLabSourceControlDriverLayer = (
  opts?: GitLabSourceControlDriverOptions
): Layer.Layer<SourceControlDriver> =>
  Layer.sync(SourceControlDriver, () => makeGitLabSourceControlDriver(opts))
