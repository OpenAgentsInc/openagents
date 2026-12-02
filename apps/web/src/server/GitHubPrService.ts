import { Context, Effect, Layer, Redacted } from "effect"
import {
  evaluatePathScopePolicy,
  hasActivePathScopePolicy,
  type PathScopeEvaluationResult
} from "@openagentsinc/shared/path-scope-policy.ts"
import type { ProjectPullRequest, PullRequestStatus } from "@openagentsinc/shared/teams-projects.ts"
import {
  GitHubConnectionStore,
  type GitHubConnectionStoreApi
} from "./GitHubConnectionStore.ts"
import { WorkOSService, type WorkOSServiceApi } from "./WorkOSContract.ts"

const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com"
const DEFAULT_TIMEOUT_MS = 10_000
const GITHUB_API_VERSION = "2022-11-28"
const GITHUB_USER_AGENT = "OpenAgents-ControlPlane/1.0"
const GITHUB_COMMIT_STATUS_DESCRIPTION_MAX_CHARS = 140
const GITHUB_PR_FILES_PER_PAGE = 100
const GITHUB_PR_FILES_MAX_PAGES = 3
const VALID_COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i

export type GitHubPrErrorCode =
  | "no_token"
  | "not_found"
  | "conflict"
  | "forbidden"
  | "rate_limited"
  | "validation"
  | "api_error"

const defaultStatusForCode = (code: GitHubPrErrorCode): number => {
  switch (code) {
    case "no_token":
      return 401
    case "not_found":
      return 404
    case "conflict":
      return 409
    case "forbidden":
      return 403
    case "rate_limited":
      return 429
    case "validation":
      return 422
    case "api_error":
      return 502
  }
}

export class GitHubPrError {
  readonly _tag = "GitHubPrError" as const
  readonly status: number
  readonly code: GitHubPrErrorCode
  readonly message: string
  constructor(code: GitHubPrErrorCode, message: string, status?: number) {
    this.code = code
    this.message = message
    this.status = status ?? defaultStatusForCode(code)
  }
}

export interface GitHubRepoSlug {
  readonly owner: string
  readonly repo: string
}

export interface ExtractedGitHubPrUrl {
  readonly repoSlug: string
  readonly prNumber: number
  readonly url: string
}

export interface GitHubCheckRunRaw {
  readonly id?: number | undefined
  readonly name: string
  readonly status: string
  readonly conclusion?: string | null | undefined
  readonly html_url?: string | null | undefined
  readonly details_url?: string | null | undefined
  readonly started_at?: string | null | undefined
  readonly completed_at?: string | null | undefined
}

export interface FailedCheckSummary {
  readonly name: string
  readonly conclusion: string
  readonly htmlUrl: string | null
}

export interface CheckRunsSummary {
  readonly ciPassed: number
  readonly ciInProgress: number
  readonly ciFailed: number
  readonly failedChecks: ReadonlyArray<FailedCheckSummary>
}

export interface GitHubPullRaw {
  readonly number: number
  readonly title: string
  readonly html_url: string
  readonly state: string
  readonly draft?: boolean | null | undefined
  readonly merged?: boolean | null | undefined
  readonly merged_at?: string | null | undefined
  readonly mergeable?: boolean | null | undefined
  readonly mergeable_state?: string | null | undefined
  readonly additions?: number | null | undefined
  readonly deletions?: number | null | undefined
  readonly head: {
    readonly ref: string
    readonly sha: string
  }
  readonly base?: {
    readonly ref?: string | undefined
  } | null | undefined
}

export interface GitHubReviewRaw {
  readonly id?: number | undefined
  readonly user?: {
    readonly login?: string | null | undefined
  } | null | undefined
  readonly state: string
  readonly submitted_at?: string | null | undefined
}

export interface ReviewDecisionSummary {
  readonly approvedByLogins: ReadonlyArray<string>
  readonly changesRequestedByLogins: ReadonlyArray<string>
}

export interface SyncedGitHubPr {
  readonly repoSlug: string
  readonly prNumber: number
  readonly title: string
  readonly url: string
  readonly branchName: string
  readonly baseBranch: string
  readonly headSha: string
  readonly status: PullRequestStatus
  readonly mergeable: boolean | null
  readonly mergeableState: string | null
  readonly additions: number
  readonly deletions: number
  readonly ciPassed: number
  readonly ciInProgress: number
  readonly ciFailed: number
  readonly failedChecks: ReadonlyArray<FailedCheckSummary>
  readonly approvedByLogins: ReadonlyArray<string>
  readonly changesRequestedByLogins: ReadonlyArray<string>
}

export interface MergeGitHubPrResult {
  readonly merged: boolean
  readonly sha: string | null
  readonly message: string
}

export interface UpdatePullRequestBranchInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly expectedHeadSha?: string | undefined
}

export interface UpdatePullRequestBranchResult {
  readonly updated: boolean
  readonly message: string
}

export interface PrAutomationDirective {
  readonly shouldAutoFixCi: boolean
  readonly autoFixPrompt: string | null
  readonly shouldAutoMerge: boolean
}

export interface ResolveGitHubTokenContext {
  readonly workosUserId?: string | undefined
  readonly organizationId?: string | undefined
  readonly label?: string | undefined
  readonly email?: string | undefined
}

export interface CreateGitHubPrInput {
  readonly repoSlug: string
  readonly title: string
  readonly head: string
  readonly base?: string | undefined
  readonly body?: string | undefined
  readonly draft?: boolean | undefined
  readonly idempotencyKey?: string | undefined
}

export interface SyncGitHubPrInput {
  readonly repoSlug: string
  readonly prNumber: number
}

export interface MergeGitHubPrInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly mergeMethod?: "squash" | "merge" | "rebase" | undefined
  readonly commitTitle?: string | undefined
  readonly sha?: string | undefined
  readonly idempotencyKey?: string | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
}

export type GitHubCommitStatusState = "pending" | "success" | "failure" | "error"

export interface PublishCommitStatusInput {
  readonly repoSlug: string
  readonly sha: string
  readonly state: GitHubCommitStatusState
  readonly context: string
  readonly description: string
  readonly targetUrl?: string | undefined
}

export interface PublishedCommitStatus {
  readonly id: number | null
  readonly sha: string
  readonly state: GitHubCommitStatusState
  readonly context: string
  readonly description: string
  readonly targetUrl: string | null
  readonly url: string | null
}

export interface ListPullRequestFilesInput {
  readonly repoSlug: string
  readonly prNumber: number
}

export interface CheckPullRequestPathPolicyInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
}

export interface PullRequestPathPolicyReport extends PathScopeEvaluationResult {
  readonly repoSlug: string
  readonly prNumber: number
  readonly files: ReadonlyArray<string>
}

export interface GitHubPrServiceOptions {
  readonly apiBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly workos?: WorkOSServiceApi | undefined
  readonly githubConnectionStore?: GitHubConnectionStoreApi | undefined
}

export interface GitHubPrServiceApi {
  readonly resolveToken: (
    accountId: string,
    ctx?: ResolveGitHubTokenContext | undefined
  ) => Effect.Effect<string | null, never>
  readonly createPullRequest: (
    token: string,
    input: CreateGitHubPrInput
  ) => Effect.Effect<SyncedGitHubPr, GitHubPrError>
  readonly syncPullRequest: (
    token: string,
    input: SyncGitHubPrInput
  ) => Effect.Effect<SyncedGitHubPr, GitHubPrError>
  readonly mergePullRequest: (
    token: string,
    input: MergeGitHubPrInput
  ) => Effect.Effect<MergeGitHubPrResult, GitHubPrError>
  readonly updatePullRequestBranch?: (
    token: string,
    input: UpdatePullRequestBranchInput
  ) => Effect.Effect<UpdatePullRequestBranchResult, GitHubPrError>
  readonly publishCommitStatus: (
    token: string,
    input: PublishCommitStatusInput
  ) => Effect.Effect<PublishedCommitStatus, GitHubPrError>
  readonly listPullRequestFiles: (
    token: string,
    input: ListPullRequestFilesInput
  ) => Effect.Effect<ReadonlyArray<string>, GitHubPrError>
  readonly checkPullRequestPathPolicy: (
    token: string,
    input: CheckPullRequestPathPolicyInput
  ) => Effect.Effect<PullRequestPathPolicyReport, GitHubPrError>
  readonly evaluatePrAutomation: (
    existing: ProjectPullRequest,
    synced: SyncedGitHubPr
  ) => PrAutomationDirective
}

const VALID_COMMIT_STATUS_STATES = new Set<GitHubCommitStatusState>([
  "pending",
  "success",
  "failure",
  "error"
])

/**
 * Validates that a commit SHA is a pure hexadecimal git object hash (7..64 hex chars).
 */
export const isValidCommitSha = (raw: string): boolean =>
  typeof raw === "string" && VALID_COMMIT_SHA_RE.test(raw.trim())

/**
 * Normalizes whitespace and safely truncates a GitHub Commit Status description
 * to GitHub's strict 140-character limit.
 */
export const truncateCommitStatusDescription = (
  raw: string,
  maxChars = GITHUB_COMMIT_STATUS_DESCRIPTION_MAX_CHARS
): string => {
  const normalized = raw.replace(/\s+/g, " ").trim()
  if (normalized.length <= maxChars) return normalized
  if (maxChars <= 1) return normalized.slice(0, Math.max(0, maxChars))
  return `${normalized.slice(0, maxChars - 1)}…`
}

const VALID_SLUG_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

const isValidSegment = (seg: string): boolean =>
  seg.length > 0 &&
  seg !== "." &&
  seg !== ".." &&
  !seg.includes("..") &&
  VALID_SLUG_SEGMENT_RE.test(seg)

/**
 * Parses a GitHub repository identifier (`owner/repo`, HTTPS URL, or SSH URL)
 * into `{ owner, repo }`, returning `null` for invalid or non-GitHub inputs.
 */
export const parseGitHubRepoSlug = (raw: string): GitHubRepoSlug | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  let candidate = trimmed

  // Handle SCP-style SSH URLs: git@github.com:owner/repo(.git)
  const scpMatch = candidate.match(/^(?:[^@\s/]+@)?(?:www\.)?github\.com:(.+)$/i)
  if (scpMatch) {
    candidate = scpMatch[1]!.trim()
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    // Handle full URLs: https://github.com/owner/repo(.git), ssh://git@github.com/owner/repo.git
    let url: URL
    try {
      url = new URL(candidate)
    } catch {
      return null
    }
    const host = url.hostname.toLowerCase()
    if (host !== "github.com" && host !== "www.github.com") {
      return null
    }
    candidate = url.pathname
  } else if (/^(?:www\.)?github\.com\//i.test(candidate)) {
    candidate = candidate.replace(/^(?:www\.)?github\.com\//i, "")
  }

  candidate = candidate.replace(/^\/+|\/+$/g, "")
  const segments = candidate.split("/")
  if (segments.length !== 2) return null

  const owner = segments[0]!.trim()
  let repo = segments[1]!.trim()
  if (repo.toLowerCase().endsWith(".git")) {
    repo = repo.slice(0, -4)
  }

  if (!isValidSegment(owner) || !isValidSegment(repo)) {
    return null
  }
  return { owner, repo }
}

const GITHUB_PR_URL_RE =
  /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*?)\/pull\/(\d+)(?=$|[/#?\s"'`)\]>.,;:!])/gi

/**
 * Extracts and deduplicates GitHub pull request URLs from arbitrary text/logs.
 */
export const extractGitHubPrUrls = (text: string): ReadonlyArray<ExtractedGitHubPrUrl> => {
  if (!text) return []
  const seen = new Set<string>()
  const results: Array<ExtractedGitHubPrUrl> = []

  GITHUB_PR_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null = GITHUB_PR_URL_RE.exec(text)
  while (match !== null) {
    const owner = match[1]!
    const repo = match[2]!
    const prNumber = Number(match[3]!)
    if (
      isValidSegment(owner) &&
      isValidSegment(repo) &&
      Number.isSafeInteger(prNumber) &&
      prNumber >= 1
    ) {
      const repoSlug = `${owner}/${repo}`
      const dedupeKey = `${repoSlug.toLowerCase()}#${prNumber}`
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey)
        results.push({
          repoSlug,
          prNumber,
          url: `https://github.com/${repoSlug}/pull/${prNumber}`
        })
      }
    }
    match = GITHUB_PR_URL_RE.exec(text)
  }

  return results
}

/**
 * Summarizes GitHub check-runs into passed, in-progress, failed counts, and
 * structured details for every failing check.
 */
export const summarizeCheckRuns = (
  checkRuns: ReadonlyArray<GitHubCheckRunRaw>
): CheckRunsSummary => {
  let ciPassed = 0
  let ciInProgress = 0
  let ciFailed = 0
  const failedChecks: Array<FailedCheckSummary> = []

  for (const run of checkRuns) {
    const status = (run.status ?? "").trim().toLowerCase()
    if (status !== "completed") {
      ciInProgress += 1
      continue
    }

    const conclusion = (run.conclusion ?? "").trim().toLowerCase()
    if (conclusion === "success" || conclusion === "neutral" || conclusion === "skipped") {
      ciPassed += 1
    } else if (conclusion === "stale") {
      // Superseded check runs are neither passing nor failing.
      continue
    } else if (conclusion.length === 0) {
      ciInProgress += 1
    } else {
      ciFailed += 1
      const rawUrl = run.html_url ?? run.details_url ?? null
      failedChecks.push({
        name: run.name,
        conclusion,
        htmlUrl: typeof rawUrl === "string" && rawUrl.trim().length > 0 ? rawUrl.trim() : null
      })
    }
  }

  return {
    ciPassed,
    ciInProgress,
    ciFailed,
    failedChecks
  }
}

/**
 * Resolves the latest non-commented review state per reviewer login.
 */
export const summarizeReviews = (
  reviews: ReadonlyArray<GitHubReviewRaw>
): ReviewDecisionSummary => {
  const latestByUser = new Map<
    string,
    {
      readonly login: string
      readonly state: string
      readonly submittedAtMs: number | null
      readonly index: number
    }
  >()

  for (let i = 0; i < reviews.length; i++) {
    const review = reviews[i]!
    const login = review.user?.login?.trim() ?? ""
    if (login.length === 0) continue

    const state = (review.state ?? "").trim().toUpperCase()
    if (state === "COMMENTED" || state === "PENDING" || state.length === 0) {
      continue
    }

    const parsedTs =
      typeof review.submitted_at === "string" && review.submitted_at.trim().length > 0
        ? Date.parse(review.submitted_at)
        : Number.NaN
    const submittedAtMs = Number.isFinite(parsedTs) ? parsedTs : null

    const key = login.toLowerCase()
    const prev = latestByUser.get(key)
    const shouldReplace =
      prev === undefined
        ? true
        : prev.submittedAtMs !== null && submittedAtMs !== null
          ? submittedAtMs >= prev.submittedAtMs
          : i > prev.index

    if (shouldReplace) {
      latestByUser.set(key, {
        login,
        state,
        submittedAtMs,
        index: i
      })
    }
  }

  const approvedByLogins: Array<string> = []
  const changesRequestedByLogins: Array<string> = []

  for (const decision of latestByUser.values()) {
    if (decision.state === "APPROVED") {
      approvedByLogins.push(decision.login)
    } else if (decision.state === "CHANGES_REQUESTED") {
      changesRequestedByLogins.push(decision.login)
    }
  }

  return {
    approvedByLogins,
    changesRequestedByLogins
  }
}

/**
 * Derives canonical OpenAgents `PullRequestStatus` from raw GitHub PR + review payloads.
 */
export const derivePullRequestStatus = (
  pr: GitHubPullRaw,
  reviews: ReadonlyArray<GitHubReviewRaw>
): PullRequestStatus => {
  if (pr.merged === true || (typeof pr.merged_at === "string" && pr.merged_at.trim().length > 0)) {
    return "merged"
  }
  if ((pr.state ?? "").trim().toLowerCase() === "closed") {
    return "closed"
  }
  if (pr.draft === true) {
    return "draft"
  }
  const { approvedByLogins, changesRequestedByLogins } = summarizeReviews(reviews)
  if (approvedByLogins.length > 0 && changesRequestedByLogins.length === 0) {
    return "approved"
  }
  return "open"
}

/**
 * Pure automation policy evaluator deciding whether to kick off auto-fix CI
 * or trigger auto-merge based on previously persisted PR state vs freshly synced state.
 */
export const evaluatePrAutomation = (
  existing: ProjectPullRequest,
  synced: SyncedGitHubPr
): PrAutomationDirective => {
  const isFixableStatus = synced.status === "open" || synced.status === "draft"
  const failureNewlyDetectedOrIncreased =
    synced.ciFailed > existing.ciFailed || existing.ciInProgress > 0

  const shouldAutoFixCi =
    existing.autoFixCi === true &&
    isFixableStatus &&
    synced.ciFailed > 0 &&
    synced.ciInProgress === 0 &&
    failureNewlyDetectedOrIncreased

  let autoFixPrompt: string | null = null
  if (shouldAutoFixCi) {
    const checkLines =
      synced.failedChecks.length > 0
        ? synced.failedChecks.map((check) =>
          check.htmlUrl
            ? `- ${check.name} (${check.conclusion}): ${check.htmlUrl}`
            : `- ${check.name} (${check.conclusion})`
        )
        : [`- ${synced.ciFailed} check(s) failed on commit ${synced.headSha || synced.branchName}`]

    autoFixPrompt = [
      `CI checks failed on PR #${synced.prNumber} (${synced.repoSlug}, branch \`${synced.branchName}\`): ${synced.url}`,
      `Failed checks (${synced.ciFailed}):`,
      ...checkLines,
      `Investigate the failing check(s), fix the root cause on branch \`${synced.branchName}\`, and push the updated commit.`
    ].join("\n")
  }

  const shouldAutoMerge =
    existing.autoMerge === true &&
    synced.status === "approved" &&
    synced.ciFailed === 0 &&
    synced.ciInProgress === 0 &&
    synced.mergeable !== false

  return {
    shouldAutoFixCi,
    autoFixPrompt,
    shouldAutoMerge
  }
}

interface RawHttpResult {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly body: unknown
}

const extractGitHubMessage = (body: unknown): string => {
  if (typeof body !== "object" || body === null) return ""
  const rec = body as Record<string, unknown>
  return typeof rec["message"] === "string" ? rec["message"].trim() : ""
}

const extractGitHubValidationDetail = (body: unknown): string => {
  const base = extractGitHubMessage(body)
  if (typeof body !== "object" || body === null) return base
  const errors = (body as Record<string, unknown>)["errors"]
  if (Array.isArray(errors)) {
    const details = errors
      .map((item) => {
        if (typeof item === "string") return item.trim()
        if (typeof item === "object" && item !== null) {
          const msg = (item as Record<string, unknown>)["message"]
          if (typeof msg === "string" && msg.trim().length > 0) return msg.trim()
        }
        return ""
      })
      .filter((s) => s.length > 0)
    if (details.length > 0) {
      if (base.length === 0 || base.toLowerCase() === "validation failed") {
        return details.join("; ")
      }
      return `${base}: ${details.join("; ")}`
    }
  }
  return base
}

const isAlreadyExists422 = (body: unknown): boolean => {
  if (typeof body !== "object" || body === null) return false
  const rec = body as Record<string, unknown>
  const msg = typeof rec["message"] === "string" ? rec["message"] : ""
  if (/already exists/i.test(msg)) return true
  const errors = rec["errors"]
  if (Array.isArray(errors)) {
    for (const item of errors) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>)["message"] === "string" &&
        /already exists/i.test((item as Record<string, unknown>)["message"] as string)
      ) {
        return true
      }
    }
  }
  return false
}

const mapGitHubHttpError = (
  res: RawHttpResult,
  opts?: { readonly treat405AsConflict?: boolean | undefined }
): GitHubPrError => {
  const rawMessage = extractGitHubMessage(res.body)
  const rateLimitRemaining = res.headers.get("x-ratelimit-remaining")

  if (res.status === 401) {
    return new GitHubPrError(
      "no_token",
      rawMessage || "GitHub authentication failed or token expired.",
      401
    )
  }
  if (res.status === 429) {
    return new GitHubPrError(
      "rate_limited",
      rawMessage || "GitHub API rate limit exceeded.",
      429
    )
  }
  if (res.status === 403) {
    if (rateLimitRemaining === "0" || /rate limit/i.test(rawMessage)) {
      return new GitHubPrError(
        "rate_limited",
        rawMessage || "GitHub API rate limit exceeded.",
        429
      )
    }
    return new GitHubPrError(
      "forbidden",
      rawMessage || "GitHub API access forbidden.",
      403
    )
  }
  if (res.status === 404) {
    return new GitHubPrError(
      "not_found",
      rawMessage || "GitHub pull request or repository not found.",
      404
    )
  }
  if (res.status === 405 && opts?.treat405AsConflict) {
    return new GitHubPrError(
      "conflict",
      rawMessage || "Pull request is not mergeable.",
      405
    )
  }
  if (res.status === 409) {
    return new GitHubPrError(
      "conflict",
      rawMessage || "GitHub pull request conflict.",
      409
    )
  }
  if (res.status === 422) {
    return new GitHubPrError(
      "validation",
      extractGitHubValidationDetail(res.body) || "GitHub validation failed.",
      422
    )
  }
  return new GitHubPrError(
    "api_error",
    rawMessage || `GitHub API request failed (${res.status}).`,
    res.status
  )
}

const buildSyncedPr = (
  canonicalRepoSlug: string,
  pr: GitHubPullRaw,
  reviews: ReadonlyArray<GitHubReviewRaw>,
  checkRuns: ReadonlyArray<GitHubCheckRunRaw>
): SyncedGitHubPr => {
  const checkSummary = summarizeCheckRuns(checkRuns)
  const reviewSummary = summarizeReviews(reviews)
  const status = derivePullRequestStatus(pr, reviews)

  return {
    repoSlug: canonicalRepoSlug,
    prNumber: pr.number,
    title: pr.title,
    url: pr.html_url || `https://github.com/${canonicalRepoSlug}/pull/${pr.number}`,
    branchName: pr.head?.ref ?? "",
    baseBranch: pr.base?.ref ?? "main",
    headSha: pr.head?.sha ?? "",
    status,
    mergeable: typeof pr.mergeable === "boolean" ? pr.mergeable : null,
    mergeableState:
      typeof pr.mergeable_state === "string" && pr.mergeable_state.trim().length > 0
        ? pr.mergeable_state.trim()
        : null,
    additions: typeof pr.additions === "number" && Number.isFinite(pr.additions) ? pr.additions : 0,
    deletions: typeof pr.deletions === "number" && Number.isFinite(pr.deletions) ? pr.deletions : 0,
    ciPassed: checkSummary.ciPassed,
    ciInProgress: checkSummary.ciInProgress,
    ciFailed: checkSummary.ciFailed,
    failedChecks: checkSummary.failedChecks,
    approvedByLogins: reviewSummary.approvedByLogins,
    changesRequestedByLogins: reviewSummary.changesRequestedByLogins
  }
}

export class GitHubPrService extends Context.Service<
  GitHubPrService,
  GitHubPrServiceApi
>()("openagents/GitHubPrService") {
  static readonly make = (opts?: GitHubPrServiceOptions): GitHubPrServiceApi => {
    const apiBaseUrl = (opts?.apiBaseUrl ?? DEFAULT_GITHUB_API_BASE_URL).replace(/\/+$/, "")
    const fetchFn = opts?.fetchImpl ?? fetch
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const workos = opts?.workos
    const ghStore = opts?.githubConnectionStore

    const requireToken = (token: string): Effect.Effect<string, GitHubPrError> => {
      const cleaned = token.trim()
      if (cleaned.length === 0) {
        return Effect.fail(new GitHubPrError("no_token", "GitHub access token is required.", 401))
      }
      return Effect.succeed(cleaned)
    }

    const requireRepoSlug = (repoSlug: string): Effect.Effect<GitHubRepoSlug, GitHubPrError> => {
      const parsed = parseGitHubRepoSlug(repoSlug)
      if (parsed === null) {
        return Effect.fail(
          new GitHubPrError("validation", `Invalid GitHub repository slug: "${repoSlug}"`, 400)
        )
      }
      return Effect.succeed(parsed)
    }

    const requirePrNumber = (prNumber: number): Effect.Effect<number, GitHubPrError> => {
      if (!Number.isSafeInteger(prNumber) || prNumber < 1) {
        return Effect.fail(
          new GitHubPrError("validation", `Invalid pull request number: ${String(prNumber)}`, 400)
        )
      }
      return Effect.succeed(prNumber)
    }

    const requestRaw = (
      token: string,
      method: "GET" | "POST" | "PUT",
      path: string,
      body?: Record<string, unknown> | undefined,
      reqOpts?: { readonly idempotencyKey?: string | undefined }
    ): Effect.Effect<RawHttpResult, GitHubPrError> =>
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
            const idemKey = reqOpts?.idempotencyKey?.trim()
            if (method !== "GET" && idemKey && idemKey.length > 0) {
              headers["Idempotency-Key"] = idemKey
            }
            const res = await fetchFn(`${apiBaseUrl}${path}`, {
              method,
              headers,
              ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
              signal: controller.signal
            })
            let parsedBody: unknown = null
            const text = await res.text()
            if (text.length > 0) {
              try {
                parsedBody = JSON.parse(text) as unknown
              } catch {
                parsedBody = { message: text.slice(0, 500) }
              }
            }
            return {
              status: res.status,
              ok: res.ok,
              headers: res.headers,
              body: parsedBody
            }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof GitHubPrError) return err
          if (err instanceof Error && err.name === "AbortError") {
            return new GitHubPrError("api_error", `GitHub API request timed out after ${timeoutMs}ms.`, 504)
          }
          const rawMsg = err instanceof Error ? err.message : String(err)
          // Never allow the token to surface in an error message.
          const safeMsg = token.length > 0 ? rawMsg.split(token).join("[REDACTED]") : rawMsg
          return new GitHubPrError("api_error", safeMsg || "GitHub API request failed.", 502)
        }
      })

    const fetchCheckRuns = (
      token: string,
      owner: string,
      repo: string,
      headSha: string
    ): Effect.Effect<ReadonlyArray<GitHubCheckRunRaw>, GitHubPrError> => {
      const sha = headSha.trim()
      if (sha.length === 0) return Effect.succeed([])
      const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100&filter=latest`
      return requestRaw(token, "GET", path).pipe(
        Effect.flatMap((res) => {
          if (!res.ok) return Effect.fail(mapGitHubHttpError(res))
          const rec =
            typeof res.body === "object" && res.body !== null
              ? (res.body as Record<string, unknown>)
              : null
          const runs = Array.isArray(rec?.["check_runs"])
            ? (rec["check_runs"] as ReadonlyArray<GitHubCheckRunRaw>)
            : []
          return Effect.succeed(runs)
        })
      )
    }

    const fetchReviews = (
      token: string,
      owner: string,
      repo: string,
      prNumber: number
    ): Effect.Effect<ReadonlyArray<GitHubReviewRaw>, GitHubPrError> => {
      const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/reviews?per_page=100`
      return requestRaw(token, "GET", path).pipe(
        Effect.flatMap((res) => {
          if (!res.ok) return Effect.fail(mapGitHubHttpError(res))
          const reviews = Array.isArray(res.body)
            ? (res.body as ReadonlyArray<GitHubReviewRaw>)
            : []
          return Effect.succeed(reviews)
        })
      )
    }

    const fetchSinglePull = (
      token: string,
      owner: string,
      repo: string,
      prNumber: number
    ): Effect.Effect<GitHubPullRaw, GitHubPrError> => {
      const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`
      return requestRaw(token, "GET", path).pipe(
        Effect.flatMap((res) => {
          if (!res.ok) return Effect.fail(mapGitHubHttpError(res))
          if (typeof res.body !== "object" || res.body === null) {
            return Effect.fail(new GitHubPrError("api_error", "Unexpected empty pull request response from GitHub.", 502))
          }
          return Effect.succeed(res.body as GitHubPullRaw)
        })
      )
    }

    const listPullRequestFilesImpl = (
      token: string,
      input: ListPullRequestFilesInput
    ): Effect.Effect<ReadonlyArray<string>, GitHubPrError> =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)

        const seen = new Set<string>()
        const filenames: Array<string> = []

        for (let page = 1; page <= GITHUB_PR_FILES_MAX_PAGES; page += 1) {
          const query =
            page === 1
              ? `per_page=${GITHUB_PR_FILES_PER_PAGE}`
              : `per_page=${GITHUB_PR_FILES_PER_PAGE}&page=${page}`
          const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?${query}`
          const res = yield* requestRaw(cleanToken, "GET", path)
          if (!res.ok) {
            return yield* Effect.fail(mapGitHubHttpError(res))
          }
          if (!Array.isArray(res.body)) {
            return yield* Effect.fail(
              new GitHubPrError(
                "api_error",
                "Unexpected non-array response while listing GitHub pull request files.",
                502
              )
            )
          }

          for (const item of res.body) {
            if (typeof item !== "object" || item === null) continue
            const rec = item as Record<string, unknown>
            const filename = rec["filename"]
            if (typeof filename === "string" && filename.trim().length > 0 && !seen.has(filename)) {
              seen.add(filename)
              filenames.push(filename)
            }
            const previousFilename = rec["previous_filename"]
            if (
              typeof previousFilename === "string" &&
              previousFilename.trim().length > 0 &&
              !seen.has(previousFilename)
            ) {
              seen.add(previousFilename)
              filenames.push(previousFilename)
            }
          }

          if (res.body.length < GITHUB_PR_FILES_PER_PAGE) {
            break
          }
        }

        return filenames
      })

    const checkPullRequestPathPolicyImpl = (
      token: string,
      input: CheckPullRequestPathPolicyInput
    ): Effect.Effect<PullRequestPathPolicyReport, GitHubPrError> =>
      Effect.gen(function*() {
        const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
        const prNumber = yield* requirePrNumber(input.prNumber)
        const files = yield* listPullRequestFilesImpl(token, {
          repoSlug: input.repoSlug,
          prNumber
        })
        const evaluation = evaluatePathScopePolicy(files, {
          allowedPathGlobs: input.allowedPathGlobs,
          forbiddenPathGlobs: input.forbiddenPathGlobs
        })
        return {
          repoSlug: `${owner}/${repo}`,
          prNumber,
          files,
          ...evaluation
        }
      })

    const publishCommitStatusImpl = (
      token: string,
      input: PublishCommitStatusInput
    ): Effect.Effect<PublishedCommitStatus, GitHubPrError> =>
      Effect.gen(function*() {
        const cleanToken = yield* requireToken(token)
        const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
        const cleanSha = input.sha.trim()
        if (!isValidCommitSha(cleanSha)) {
          return yield* Effect.fail(
            new GitHubPrError(
              "validation",
              `Invalid GitHub commit SHA: "${input.sha}" (expected 7-64 hexadecimal characters).`,
              400
            )
          )
        }
        if (!VALID_COMMIT_STATUS_STATES.has(input.state)) {
          return yield* Effect.fail(
            new GitHubPrError(
              "validation",
              `Invalid GitHub commit status state: "${String(input.state)}".`,
              400
            )
          )
        }
        const context = input.context.trim().slice(0, 255)
        if (context.length === 0) {
          return yield* Effect.fail(
            new GitHubPrError("validation", "GitHub commit status context is required.", 400)
          )
        }
        const description = truncateCommitStatusDescription(input.description)

        let targetUrl: string | undefined
        if (input.targetUrl !== undefined && input.targetUrl.trim().length > 0) {
          const candidate = input.targetUrl.trim()
          let parsed: URL
          try {
            parsed = new URL(candidate)
          } catch {
            return yield* Effect.fail(
              new GitHubPrError("validation", `Invalid GitHub status targetUrl: "${candidate}"`, 400)
            )
          }
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return yield* Effect.fail(
              new GitHubPrError(
                "validation",
                `Invalid GitHub status targetUrl protocol: "${parsed.protocol}"`,
                400
              )
            )
          }
          targetUrl = candidate
        }

        const statusPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/statuses/${encodeURIComponent(cleanSha)}`
        const res = yield* requestRaw(cleanToken, "POST", statusPath, {
          state: input.state,
          context,
          description,
          ...(targetUrl !== undefined ? { target_url: targetUrl } : {})
        })

        if (!res.ok) {
          return yield* Effect.fail(mapGitHubHttpError(res))
        }

        const rec =
          typeof res.body === "object" && res.body !== null
            ? (res.body as Record<string, unknown>)
            : {}
        const returnedState =
          typeof rec["state"] === "string" &&
          VALID_COMMIT_STATUS_STATES.has(rec["state"] as GitHubCommitStatusState)
            ? (rec["state"] as GitHubCommitStatusState)
            : input.state

        return {
          id: typeof rec["id"] === "number" && Number.isFinite(rec["id"]) ? rec["id"] : null,
          sha: cleanSha,
          state: returnedState,
          context:
            typeof rec["context"] === "string" && rec["context"].trim().length > 0
              ? rec["context"].trim()
              : context,
          description:
            typeof rec["description"] === "string"
              ? rec["description"]
              : description,
          targetUrl:
            typeof rec["target_url"] === "string" && rec["target_url"].trim().length > 0
              ? rec["target_url"].trim()
              : (targetUrl ?? null),
          url:
            typeof rec["url"] === "string" && rec["url"].trim().length > 0
              ? rec["url"].trim()
              : null
        }
      })

    return GitHubPrService.of({
      resolveToken: (accountId, ctx) =>
        Effect.gen(function*() {
          if (workos !== undefined && workos.enabled && ctx?.workosUserId && ctx.workosUserId.trim().length > 0) {
            const creds = yield* workos
              .getGitHubCredentials({
                userId: ctx.workosUserId.trim(),
                organizationId: ctx.organizationId,
                fallbackName: ctx.label,
                fallbackEmail: ctx.email
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (creds !== null) {
              const value = Redacted.value(creds.token).trim()
              if (value.length > 0) return value
            }
          }

          if (ghStore !== undefined && accountId.trim().length > 0) {
            const stored = yield* ghStore
              .get(accountId)
              .pipe(Effect.orElseSucceed(() => null))
            if (stored !== null) {
              const value = Redacted.value(stored.token).trim()
              if (value.length > 0) return value
            }
          }

          return null
        }),

      createPullRequest: (token, input) =>
        Effect.gen(function*() {
          const cleanToken = yield* requireToken(token)
          const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
          const canonicalRepoSlug = `${owner}/${repo}`
          const title = input.title.trim()
          const head = input.head.trim()
          const base = input.base?.trim() || "main"

          if (title.length === 0 || head.length === 0) {
            return yield* Effect.fail(
              new GitHubPrError("validation", "Pull request title and head branch are required.", 400)
            )
          }

          const createPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`
          const createRes = yield* requestRaw(
            cleanToken,
            "POST",
            createPath,
            {
              title,
              head,
              base,
              ...(input.body !== undefined ? { body: input.body } : {}),
              ...(input.draft !== undefined ? { draft: input.draft } : {})
            },
            { idempotencyKey: input.idempotencyKey }
          )

          if (createRes.ok && typeof createRes.body === "object" && createRes.body !== null) {
            const pr = createRes.body as GitHubPullRaw
            const checkRuns = yield* fetchCheckRuns(
              cleanToken,
              owner,
              repo,
              pr.head?.sha ?? ""
            ).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<GitHubCheckRunRaw>))
            return buildSyncedPr(canonicalRepoSlug, pr, [], checkRuns)
          }

          if (createRes.status === 422 && isAlreadyExists422(createRes.body)) {
            const headFilter = head.includes(":") ? head : `${owner}:${head}`
            const listPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?head=${encodeURIComponent(headFilter)}&state=open`
            const listRes = yield* requestRaw(cleanToken, "GET", listPath)
            if (!listRes.ok) {
              return yield* Effect.fail(mapGitHubHttpError(listRes))
            }
            const existingList = Array.isArray(listRes.body)
              ? (listRes.body as ReadonlyArray<GitHubPullRaw>)
              : []
            const listedPr = existingList[0]
            if (listedPr !== undefined) {
              // List responses omit additions/deletions/mergeable; try hydrating full PR if needed.
              const pr =
                listedPr.additions === undefined || listedPr.deletions === undefined
                  ? yield* fetchSinglePull(cleanToken, owner, repo, listedPr.number).pipe(
                    Effect.orElseSucceed(() => listedPr)
                  )
                  : listedPr

              const [reviews, checkRuns] = yield* Effect.all(
                [
                  fetchReviews(cleanToken, owner, repo, pr.number).pipe(
                    Effect.orElseSucceed(() => [] as ReadonlyArray<GitHubReviewRaw>)
                  ),
                  fetchCheckRuns(cleanToken, owner, repo, pr.head?.sha ?? "").pipe(
                    Effect.orElseSucceed(() => [] as ReadonlyArray<GitHubCheckRunRaw>)
                  )
                ],
                { concurrency: "unbounded" }
              )
              return buildSyncedPr(canonicalRepoSlug, pr, reviews, checkRuns)
            }
          }

          return yield* Effect.fail(mapGitHubHttpError(createRes))
        }),

      syncPullRequest: (token, input) =>
        Effect.gen(function*() {
          const cleanToken = yield* requireToken(token)
          const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
          const prNumber = yield* requirePrNumber(input.prNumber)
          const canonicalRepoSlug = `${owner}/${repo}`

          const [pr, reviews] = yield* Effect.all(
            [
              fetchSinglePull(cleanToken, owner, repo, prNumber),
              fetchReviews(cleanToken, owner, repo, prNumber)
            ],
            { concurrency: "unbounded" }
          )

          const checkRuns = yield* fetchCheckRuns(
            cleanToken,
            owner,
            repo,
            pr.head?.sha ?? ""
          )

          return buildSyncedPr(canonicalRepoSlug, pr, reviews, checkRuns)
        }),

      mergePullRequest: (token, input) =>
        Effect.gen(function*() {
          const cleanToken = yield* requireToken(token)
          const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
          const prNumber = yield* requirePrNumber(input.prNumber)

          if (
            hasActivePathScopePolicy({
              allowedPathGlobs: input.allowedPathGlobs,
              forbiddenPathGlobs: input.forbiddenPathGlobs
            })
          ) {
            const policyReport = yield* checkPullRequestPathPolicyImpl(cleanToken, {
              repoSlug: input.repoSlug,
              prNumber,
              allowedPathGlobs: input.allowedPathGlobs,
              forbiddenPathGlobs: input.forbiddenPathGlobs
            })
            if (!policyReport.ok) {
              return yield* Effect.fail(
                new GitHubPrError(
                  "forbidden",
                  `Merge blocked by path-scope policy on ${owner}/${repo}#${prNumber}: ${policyReport.summary}`,
                  403
                )
              )
            }
          }

          const mergePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/merge`
          const res = yield* requestRaw(
            cleanToken,
            "PUT",
            mergePath,
            {
              merge_method: input.mergeMethod ?? "squash",
              ...(input.commitTitle !== undefined && input.commitTitle.trim().length > 0
                ? { commit_title: input.commitTitle.trim() }
                : {}),
              ...(input.sha !== undefined && input.sha.trim().length > 0
                ? { sha: input.sha.trim() }
                : {})
            },
            { idempotencyKey: input.idempotencyKey }
          )

          if (!res.ok) {
            return yield* Effect.fail(mapGitHubHttpError(res, { treat405AsConflict: true }))
          }

          const rec =
            typeof res.body === "object" && res.body !== null
              ? (res.body as Record<string, unknown>)
              : {}

          return {
            merged: Boolean(rec["merged"]),
            sha: typeof rec["sha"] === "string" && rec["sha"].length > 0 ? rec["sha"] : null,
            message:
              typeof rec["message"] === "string" && rec["message"].trim().length > 0
                ? rec["message"].trim()
                : "Pull Request successfully merged"
          }
        }),

      updatePullRequestBranch: (token, input) =>
        Effect.gen(function*() {
          const cleanToken = yield* requireToken(token)
          const { owner, repo } = yield* requireRepoSlug(input.repoSlug)
          const prNumber = yield* requirePrNumber(input.prNumber)
          const updatePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/update-branch`
          const body =
            input.expectedHeadSha !== undefined && input.expectedHeadSha.trim().length > 0
              ? { expected_head_sha: input.expectedHeadSha.trim() }
              : {}
          const res = yield* requestRaw(cleanToken, "PUT", updatePath, body)
          if (!res.ok) {
            return yield* Effect.fail(mapGitHubHttpError(res, { treat405AsConflict: true }))
          }
          const rec =
            typeof res.body === "object" && res.body !== null
              ? (res.body as Record<string, unknown>)
              : {}
          return {
            updated: true,
            message:
              typeof rec["message"] === "string" && rec["message"].trim().length > 0
                ? rec["message"].trim()
                : "Pull request branch updated"
          }
        }),

      publishCommitStatus: publishCommitStatusImpl,

      listPullRequestFiles: listPullRequestFilesImpl,

      checkPullRequestPathPolicy: checkPullRequestPathPolicyImpl,

      evaluatePrAutomation
    })
  }

  static readonly layer: Layer.Layer<GitHubPrService> = Layer.effect(
    GitHubPrService,
    Effect.gen(function*() {
      const workosOpt = yield* Effect.serviceOption(WorkOSService)
      const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
      return GitHubPrService.make({
        workos: workosOpt._tag === "Some" ? workosOpt.value : undefined,
        githubConnectionStore: ghStoreOpt._tag === "Some" ? ghStoreOpt.value : undefined
      })
    })
  )

  static readonly layerWith = (opts: GitHubPrServiceOptions): Layer.Layer<GitHubPrService> =>
    Layer.effect(
      GitHubPrService,
      Effect.gen(function*() {
        const workosOpt = yield* Effect.serviceOption(WorkOSService)
        const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
        return GitHubPrService.make({
          ...opts,
          workos: opts.workos ?? (workosOpt._tag === "Some" ? workosOpt.value : undefined),
          githubConnectionStore:
            opts.githubConnectionStore ?? (ghStoreOpt._tag === "Some" ? ghStoreOpt.value : undefined)
        })
      })
    )
}
