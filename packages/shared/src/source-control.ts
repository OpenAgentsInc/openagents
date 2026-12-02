import { Schema } from "effect"
import { PullRequestStatus } from "./teams-projects.ts"

export const SourceControlProviderKind = Schema.Literals(["github", "gitlab"])
export type SourceControlProviderKind = typeof SourceControlProviderKind.Type

export const PullRequestMergeMethod = Schema.Literals(["squash", "merge", "rebase"])
export type PullRequestMergeMethod = typeof PullRequestMergeMethod.Type

export const PullRequestReviewVerdict = Schema.Literals([
  "approve",
  "request_changes",
  "comment"
])
export type PullRequestReviewVerdict = typeof PullRequestReviewVerdict.Type

export const PullRequestDiffSide = Schema.Literals(["old", "new"])
export type PullRequestDiffSide = typeof PullRequestDiffSide.Type

export const PullRequestCheckStatus = Schema.Literals([
  "queued",
  "in_progress",
  "success",
  "failure",
  "neutral",
  "skipped",
  "cancelled",
  "timed_out",
  "action_required"
])
export type PullRequestCheckStatus = typeof PullRequestCheckStatus.Type

export const PullRequestActor = Schema.Struct({
  login: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  isBot: Schema.optional(Schema.Boolean)
})
export type PullRequestActor = typeof PullRequestActor.Type

export const PullRequestLabel = Schema.Struct({
  name: Schema.String,
  color: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String))
})
export type PullRequestLabel = typeof PullRequestLabel.Type

export const PullRequestCheck = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  status: PullRequestCheckStatus,
  conclusion: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  completedAt: Schema.optional(Schema.NullOr(Schema.String))
})
export type PullRequestCheck = typeof PullRequestCheck.Type

export const PullRequestCommentKind = Schema.Literals([
  "comment",
  "review",
  "review_comment"
])
export type PullRequestCommentKind = typeof PullRequestCommentKind.Type

export const PullRequestComment = Schema.Struct({
  id: Schema.String,
  kind: PullRequestCommentKind,
  author: Schema.NullOr(PullRequestActor),
  body: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  reviewState: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.optional(Schema.NullOr(Schema.String)),
  line: Schema.optional(Schema.NullOr(Schema.Number)),
  side: Schema.optional(Schema.NullOr(PullRequestDiffSide))
})
export type PullRequestComment = typeof PullRequestComment.Type

export const PullRequestReviewThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  oldLine: Schema.optional(Schema.NullOr(Schema.Number)),
  side: PullRequestDiffSide,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  comments: Schema.Array(PullRequestComment)
})
export type PullRequestReviewThread = typeof PullRequestReviewThread.Type

export const PullRequestCommit = Schema.Struct({
  oid: Schema.String,
  message: Schema.String,
  author: Schema.optional(Schema.NullOr(PullRequestActor)),
  committedAt: Schema.String,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  additions: Schema.optional(Schema.NullOr(Schema.Number)),
  deletions: Schema.optional(Schema.NullOr(Schema.Number))
})
export type PullRequestCommit = typeof PullRequestCommit.Type

export const PullRequestDiffFileStatus = Schema.Literals([
  "added",
  "modified",
  "deleted",
  "renamed"
])
export type PullRequestDiffFileStatus = typeof PullRequestDiffFileStatus.Type

export const PullRequestDiffFile = Schema.Struct({
  path: Schema.String,
  previousPath: Schema.optional(Schema.NullOr(Schema.String)),
  status: PullRequestDiffFileStatus,
  additions: Schema.Number,
  deletions: Schema.Number,
  patch: Schema.String,
  binary: Schema.optional(Schema.Boolean)
})
export type PullRequestDiffFile = typeof PullRequestDiffFile.Type

export const PullRequestDetail = Schema.Struct({
  provider: SourceControlProviderKind,
  host: Schema.String,
  repoSlug: Schema.String,
  prNumber: Schema.Number,
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
  status: PullRequestStatus,
  draft: Schema.Boolean,
  author: Schema.NullOr(PullRequestActor),
  headBranch: Schema.String,
  baseBranch: Schema.String,
  headSha: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  mergeable: Schema.NullOr(Schema.Boolean),
  mergeableState: Schema.NullOr(Schema.String),
  labels: Schema.Array(PullRequestLabel),
  reviewers: Schema.Array(PullRequestActor),
  checks: Schema.Array(PullRequestCheck),
  commits: Schema.Array(PullRequestCommit),
  comments: Schema.Array(PullRequestComment),
  reviewThreads: Schema.Array(PullRequestReviewThread),
  files: Schema.Array(PullRequestDiffFile),
  ciPassed: Schema.Number,
  ciInProgress: Schema.Number,
  ciFailed: Schema.Number,
  approvedByLogins: Schema.Array(Schema.String),
  changesRequestedByLogins: Schema.Array(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  closedAt: Schema.optional(Schema.NullOr(Schema.String))
})
export type PullRequestDetail = typeof PullRequestDetail.Type

export const PendingReviewDraftComment = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.Number,
  side: PullRequestDiffSide,
  body: Schema.String
})
export type PendingReviewDraftComment = typeof PendingReviewDraftComment.Type

export const InlineReviewCommentInput = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  side: Schema.optional(PullRequestDiffSide),
  body: Schema.String
})
export type InlineReviewCommentInput = typeof InlineReviewCommentInput.Type

export const SubmitPullRequestReviewInput = Schema.Struct({
  verdict: PullRequestReviewVerdict,
  body: Schema.String,
  comments: Schema.Array(InlineReviewCommentInput)
})
export type SubmitPullRequestReviewInput = typeof SubmitPullRequestReviewInput.Type

// ---- AI Pull Request Review Guide Schemas ----

export const ReviewGuideAttentionKind = Schema.Literals([
  "risk",
  "tradeoff",
  "contract",
  "product",
  "accessibility"
])
export type ReviewGuideAttentionKind = typeof ReviewGuideAttentionKind.Type

export const ReviewGuideAttention = Schema.Struct({
  kind: ReviewGuideAttentionKind,
  note: Schema.String
})
export type ReviewGuideAttention = typeof ReviewGuideAttention.Type

export const ReviewGuideExcerpt = Schema.Struct({
  path: Schema.String,
  side: PullRequestDiffSide,
  start: Schema.Number,
  end: Schema.Number,
  caption: Schema.optional(Schema.String)
})
export type ReviewGuideExcerpt = typeof ReviewGuideExcerpt.Type

export const ReviewGuideFileRef = Schema.Struct({
  path: Schema.String,
  note: Schema.optional(Schema.String)
})
export type ReviewGuideFileRef = typeof ReviewGuideFileRef.Type

export const ReviewGuideNote = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  title: Schema.String,
  body: Schema.String
})
export type ReviewGuideNote = typeof ReviewGuideNote.Type

export const ReviewGuideStop = Schema.Struct({
  title: Schema.String,
  summary: Schema.String,
  attention: Schema.NullOr(ReviewGuideAttention),
  excerpts: Schema.Array(ReviewGuideExcerpt),
  files: Schema.Array(ReviewGuideFileRef),
  notes: Schema.Array(ReviewGuideNote),
  questions: Schema.Array(Schema.String)
})
export type ReviewGuideStop = typeof ReviewGuideStop.Type

export const ReviewGuideGeneratedPayload = Schema.Struct({
  overview: Schema.String,
  stops: Schema.Array(ReviewGuideStop)
})
export type ReviewGuideGeneratedPayload = typeof ReviewGuideGeneratedPayload.Type

export const PullRequestReviewGuide = Schema.Struct({
  provider: SourceControlProviderKind,
  repoSlug: Schema.String,
  prNumber: Schema.Number,
  headSha: Schema.String,
  generatedAt: Schema.String,
  modelProvider: Schema.String,
  model: Schema.String,
  overview: Schema.String,
  stops: Schema.Array(ReviewGuideStop)
})
export type PullRequestReviewGuide = typeof PullRequestReviewGuide.Type

export const PullRequestReviewGuideResult = Schema.Struct({
  guide: Schema.NullOr(PullRequestReviewGuide),
  stale: Schema.Boolean,
  currentHeadSha: Schema.NullOr(Schema.String),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type PullRequestReviewGuideResult = typeof PullRequestReviewGuideResult.Type

// ---- Forge Detection & GitLab Slug/URL Helpers ----

export interface ParsedGitLabRepoSlug {
  readonly host: string
  readonly projectPath: string
  readonly namespace: string
  readonly project: string
}

export interface ExtractedGitLabMrUrl {
  readonly host: string
  readonly repoSlug: string
  readonly mrNumber: number
  readonly url: string
}

const VALID_GITLAB_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

const isValidGitLabSegment = (seg: string): boolean =>
  seg.length > 0 &&
  seg !== "." &&
  seg !== ".." &&
  !seg.includes("..") &&
  !seg.endsWith(".atom") &&
  VALID_GITLAB_SEGMENT_RE.test(seg)

/**
 * Parses a GitLab project path (`group/repo`, `group/subgroup/repo`, HTTPS URL,
 * or SCP/SSH URL, including self-hosted GitLab instances).
 */
export const parseGitLabRepoSlug = (
  raw: string,
  defaultHost = "gitlab.com"
): ParsedGitLabRepoSlug | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  let host = defaultHost.toLowerCase()
  let candidate = trimmed

  // Reject explicit GitHub URLs so callers never confuse forges.
  if (
    /^(?:https?:\/\/|ssh:\/\/)?(?:[^@\s/]+@)?(?:www\.)?github\.com[:/]/i.test(candidate)
  ) {
    return null
  }

  const scpMatch = candidate.match(/^(?:[^@\s/]+@)?([a-z0-9.-]+\.[a-z]{2,}):(.+)$/i)
  if (scpMatch) {
    host = scpMatch[1]!.toLowerCase()
    candidate = scpMatch[2]!.trim()
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    let url: URL
    try {
      url = new URL(candidate)
    } catch {
      return null
    }
    host = url.hostname.toLowerCase()
    candidate = url.pathname
  } else if (/^(?:www\.)?gitlab\.com\//i.test(candidate)) {
    host = "gitlab.com"
    candidate = candidate.replace(/^(?:www\.)?gitlab\.com\//i, "")
  } else if (/^gitlab:/i.test(candidate)) {
    candidate = candidate.slice("gitlab:".length)
  }

  // Reject paths pointing into GitLab sub-resources like /-/merge_requests/12
  if (candidate.includes("/-/")) {
    return null
  }

  candidate = candidate.replace(/^\/+|\/+$/g, "")
  if (candidate.toLowerCase().endsWith(".git")) {
    candidate = candidate.slice(0, -4)
  }

  const segments = candidate.split("/").map((s) => s.trim())
  if (segments.length < 2 || segments.length > 20) return null
  if (!segments.every(isValidGitLabSegment)) return null

  const project = segments[segments.length - 1]!
  const namespace = segments.slice(0, -1).join("/")
  return {
    host: host.replace(/^www\./, ""),
    projectPath: `${namespace}/${project}`,
    namespace,
    project
  }
}

const GITLAB_MR_URL_RE =
  /https?:\/\/([a-z0-9.-]+)\/((?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)+[A-Za-z0-9][A-Za-z0-9_.-]*)\/-\/merge_requests\/(\d+)(?=$|[/#?\s"'`)\]>.,;:!])/gi

/**
 * Extracts and deduplicates GitLab merge request URLs from arbitrary text/logs.
 */
export const extractGitLabMrUrls = (text: string): ReadonlyArray<ExtractedGitLabMrUrl> => {
  if (!text) return []
  const seen = new Set<string>()
  const results: Array<ExtractedGitLabMrUrl> = []

  GITLAB_MR_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null = GITLAB_MR_URL_RE.exec(text)
  while (match !== null) {
    const host = match[1]!.toLowerCase().replace(/^www\./, "")
    const repoSlug = match[2]!
    const mrNumber = Number(match[3]!)
    if (
      host !== "github.com" &&
      parseGitLabRepoSlug(repoSlug, host) !== null &&
      Number.isSafeInteger(mrNumber) &&
      mrNumber >= 1
    ) {
      const dedupeKey = `${host}/${repoSlug.toLowerCase()}!${mrNumber}`
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey)
        results.push({
          host,
          repoSlug,
          mrNumber,
          url: `https://${host}/${repoSlug}/-/merge_requests/${mrNumber}`
        })
      }
    }
    match = GITLAB_MR_URL_RE.exec(text)
  }

  return results
}

/**
 * Infers the source-control forge from an explicit provider hint, PR/MR URL, or repository slug.
 */
export const detectSourceControlProvider = (input: {
  readonly provider?: SourceControlProviderKind | string | undefined
  readonly url?: string | undefined
  readonly repoSlug?: string | undefined
}): SourceControlProviderKind => {
  const explicit = (input.provider ?? "").trim().toLowerCase()
  if (explicit === "gitlab") return "gitlab"
  if (explicit === "github") return "github"

  const url = (input.url ?? "").trim().toLowerCase()
  if (url.includes("/-/merge_requests/") || url.includes("gitlab.")) {
    return "gitlab"
  }
  if (url.includes("github.com")) {
    return "github"
  }

  const slug = (input.repoSlug ?? "").trim()
  if (
    slug.toLowerCase().startsWith("gitlab:") ||
    slug.toLowerCase().includes("gitlab.")
  ) {
    return "gitlab"
  }
  // Nested subgroups (3+ segments like group/subgroup/project) are GitLab namespaces.
  const bare = slug.replace(/^\/+|\/+$/g, "")
  if (!bare.includes("://") && !bare.includes(":") && bare.split("/").length >= 3) {
    return "gitlab"
  }
  return "github"
}

// ---- Review Guide Diff Hunk Parsing & Normalization ----

interface LineRange {
  readonly start: number
  readonly end: number
}

interface FileHunkMap {
  readonly new: Array<LineRange>
  readonly old: Array<LineRange>
}

export interface ReviewGuideDiffIndex {
  readonly files: ReadonlyArray<string>
  readonly hunks: ReadonlyMap<string, FileHunkMap>
}

const MAX_EXCERPT_LINES = 25
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

const toLineRange = (startStr: string, countStr: string | undefined): LineRange | null => {
  const count = countStr === undefined ? 1 : Number(countStr)
  if (!Number.isFinite(count) || count <= 0) return null
  const start = Number(startStr)
  if (!Number.isFinite(start) || start < 0) return null
  return { start, end: start + count - 1 }
}

/**
 * Indexes hunk line ranges per changed file from structured diff files so AI review guide
 * excerpts can be clamped to real changed hunks and hallucinated paths dropped.
 */
export const indexDiffFilesForReviewGuide = (
  files: ReadonlyArray<Pick<PullRequestDiffFile, "path" | "patch">>
): ReviewGuideDiffIndex => {
  const hunks = new Map<string, FileHunkMap>()
  const paths: Array<string> = []

  for (const file of files) {
    const cleanPath = file.path.trim()
    if (cleanPath.length === 0) continue
    if (!hunks.has(cleanPath)) {
      paths.push(cleanPath)
      hunks.set(cleanPath, { new: [], old: [] })
    }
    const entry = hunks.get(cleanPath)!
    for (const line of file.patch.split("\n")) {
      const m = HUNK_HEADER_RE.exec(line)
      if (!m) continue
      const oldRange = toLineRange(m[1]!, m[2])
      const newRange = toLineRange(m[3]!, m[4])
      if (oldRange !== null) entry.old.push(oldRange)
      if (newRange !== null) entry.new.push(newRange)
    }
  }

  return { files: paths, hunks }
}

const clampExcerpt = (
  excerpt: ReviewGuideExcerpt,
  index: ReviewGuideDiffIndex
): ReviewGuideExcerpt | null => {
  const start = Math.min(excerpt.start, excerpt.end)
  const end = Math.max(excerpt.start, excerpt.end)
  const ranges = index.hunks.get(excerpt.path)?.[excerpt.side] ?? []
  const overlapping = ranges.filter((r) => r.start <= end && start <= r.end)
  const first = overlapping[0]
  const last = overlapping[overlapping.length - 1]
  if (first === undefined || last === undefined) return null
  return {
    path: excerpt.path,
    side: excerpt.side,
    start: Math.max(start, first.start),
    end: Math.min(end, last.end),
    ...(excerpt.caption && excerpt.caption.trim().length > 0
      ? { caption: excerpt.caption.trim() }
      : {})
  }
}

const mergeExcerpts = (
  excerpts: ReadonlyArray<ReviewGuideExcerpt>
): Array<ReviewGuideExcerpt> => {
  let merged: Array<ReviewGuideExcerpt> = []
  for (const excerpt of excerpts) {
    const touches = (other: ReviewGuideExcerpt) =>
      other.path === excerpt.path &&
      other.side === excerpt.side &&
      other.start <= excerpt.end + 1 &&
      excerpt.start <= other.end + 1
    const group = merged.filter(touches)
    const first = group[0]
    if (first === undefined) {
      merged.push(excerpt)
      continue
    }
    const caption = group.find((other) => other.caption)?.caption ?? excerpt.caption
    const combined: ReviewGuideExcerpt = {
      path: first.path,
      side: first.side,
      start: Math.min(excerpt.start, ...group.map((other) => other.start)),
      end: Math.max(excerpt.end, ...group.map((other) => other.end)),
      ...(caption !== undefined ? { caption } : {})
    }
    merged = merged.flatMap((other) =>
      other === first ? [combined] : touches(other) ? [] : [other]
    )
  }
  return merged.map((excerpt) => ({
    ...excerpt,
    end: Math.min(excerpt.end, excerpt.start + MAX_EXCERPT_LINES - 1)
  }))
}

const nonEmptyString = (value: string): boolean => value.trim().length > 0

/**
 * Normalizes an AI-generated PR review guide against actual changed files and diff hunks:
 * - Drops stops with empty titles and files not present in the PR diff
 * - Clamps and merges adjacent excerpts to real diff hunks (capped at 25 lines each)
 * - Drops line notes outside any kept excerpt
 * - Deduplicates files across stops and appends an "Other files" stop for any uncovered files
 */
export const normalizeReviewGuide = (
  payload: ReviewGuideGeneratedPayload,
  index: ReviewGuideDiffIndex
): ReviewGuideGeneratedPayload => {
  const changed = new Set(index.files)

  const shaped: Array<ReviewGuideStop> = payload.stops
    .filter((stop) => nonEmptyString(stop.title))
    .map((stop) => {
      const excerpts = mergeExcerpts(
        stop.excerpts.flatMap((excerpt) => {
          const clamped = changed.has(excerpt.path) ? clampExcerpt(excerpt, index) : null
          return clamped === null ? [] : [clamped]
        })
      )
      const attention =
        stop.attention !== null && nonEmptyString(stop.attention.note)
          ? { kind: stop.attention.kind, note: stop.attention.note.trim() }
          : null
      const files: Array<ReviewGuideFileRef> = stop.files
        .filter((f) => changed.has(f.path))
        .map((f) =>
          f.note !== undefined && nonEmptyString(f.note)
            ? { path: f.path, note: f.note.trim() }
            : { path: f.path }
        )
      const notes = stop.notes.filter(
        (note) =>
          nonEmptyString(note.title) &&
          excerpts.some(
            (ex) => ex.path === note.path && ex.start <= note.line && note.line <= ex.end
          )
      )
      return {
        title: stop.title.trim(),
        summary: stop.summary.trim(),
        attention,
        excerpts,
        files,
        notes,
        questions: stop.questions.map((q) => q.trim()).filter(nonEmptyString)
      }
    })

  const placed = new Set<string>(
    shaped.flatMap((stop) => stop.excerpts.map((ex) => ex.path))
  )
  const stops: Array<ReviewGuideStop> = shaped.map((stop) => {
    const uniqueFiles: Array<ReviewGuideFileRef> = []
    for (const file of stop.files) {
      if (!placed.has(file.path)) {
        placed.add(file.path)
        uniqueFiles.push(file)
      }
    }
    return { ...stop, files: uniqueFiles }
  })

  const unplaced = index.files.filter((path) => !placed.has(path))
  if (unplaced.length > 0) {
    stops.push({
      title: "Other files",
      summary: "Changed files not covered by earlier stops in the tour.",
      attention: null,
      excerpts: [],
      files: unplaced.map((path) => ({ path })),
      notes: [],
      questions: []
    })
  }

  return {
    overview: payload.overview.trim(),
    stops
  }
}

export const buildWorkOnPrPrompt = (input: {
  readonly provider: SourceControlProviderKind
  readonly repoSlug: string
  readonly prNumber: number
  readonly title: string
  readonly branchName: string
  readonly baseBranch: string
  readonly url: string
  readonly unresolvedThreadCount?: number | undefined
  readonly failedCheckNames?: ReadonlyArray<string> | undefined
}): string => {
  const refPrefix = input.provider === "gitlab" ? "!" : "#"
  const lines = [
    `Work on ${input.provider === "gitlab" ? "Merge Request" : "Pull Request"} ${refPrefix}${input.prNumber} in ${input.repoSlug}: ${input.title}`,
    `URL: ${input.url}`,
    `Branch: \`${input.branchName}\` → \`${input.baseBranch}\``
  ]
  if (input.failedCheckNames && input.failedCheckNames.length > 0) {
    lines.push(`Failing checks: ${input.failedCheckNames.join(", ")}`)
  }
  if (input.unresolvedThreadCount && input.unresolvedThreadCount > 0) {
    lines.push(`Unresolved review threads: ${input.unresolvedThreadCount}`)
  }
  lines.push(
    `Check out branch \`${input.branchName}\` in an isolated worktree, review the diff and any failing checks or unresolved review feedback, implement the needed changes, verify tests pass, and push updates.`
  )
  return lines.join("\n")
}

// ---- Cross-Project Pull Requests Inbox Schemas & Filtering ----

export const PullRequestInboxStateFilter = Schema.Literals(["open", "merged", "closed", "all"])
export type PullRequestInboxStateFilter = typeof PullRequestInboxStateFilter.Type

export const PullRequestInboxSort = Schema.Literals([
  "updated",
  "created",
  "largest",
  "smallest"
])
export type PullRequestInboxSort = typeof PullRequestInboxSort.Type

export const InboxProjectOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String
})
export type InboxProjectOption = typeof InboxProjectOption.Type

export const InboxPullRequestEntry = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  conversationId: Schema.String,
  provider: SourceControlProviderKind,
  repoSlug: Schema.String,
  prNumber: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  branchName: Schema.String,
  status: PullRequestStatus,
  additions: Schema.Number,
  deletions: Schema.Number,
  ciPassed: Schema.Number,
  ciInProgress: Schema.Number,
  ciFailed: Schema.Number,
  autoFixCi: Schema.Boolean,
  autoMerge: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type InboxPullRequestEntry = typeof InboxPullRequestEntry.Type

export const InboxPullRequestCounts = Schema.Struct({
  open: Schema.Number,
  merged: Schema.Number,
  closed: Schema.Number,
  all: Schema.Number
})
export type InboxPullRequestCounts = typeof InboxPullRequestCounts.Type

export const InboxPullRequestsResponse = Schema.Struct({
  items: Schema.Array(InboxPullRequestEntry),
  projects: Schema.Array(InboxProjectOption),
  counts: InboxPullRequestCounts
})
export type InboxPullRequestsResponse = typeof InboxPullRequestsResponse.Type

export const isPullRequestStatusOpen = (status: PullRequestStatus): boolean =>
  status === "draft" || status === "open" || status === "approved"

export const computeInboxPullRequestCounts = (
  entries: ReadonlyArray<InboxPullRequestEntry>
): InboxPullRequestCounts => {
  let open = 0
  let merged = 0
  let closed = 0
  for (const entry of entries) {
    if (entry.status === "merged") merged += 1
    else if (entry.status === "closed") closed += 1
    else open += 1
  }
  return { open, merged, closed, all: entries.length }
}

/**
 * Parses search qualifiers (`repo:owner/name`, `project:slug`, `is:draft|open|merged|closed|approved`, `status:...`)
 * alongside free-text terms, then filters and sorts cross-project PR inbox entries.
 */
export const filterAndSortInboxPullRequests = (
  entries: ReadonlyArray<InboxPullRequestEntry>,
  options: {
    readonly q?: string | undefined
    readonly state?: PullRequestInboxStateFilter | undefined
    readonly projectId?: string | undefined
    readonly sort?: PullRequestInboxSort | undefined
  }
): Array<InboxPullRequestEntry> => {
  const state = options.state ?? "open"
  const projectId = (options.projectId ?? "").trim()
  const sort = options.sort ?? "updated"
  const rawQuery = (options.q ?? "").trim()

  const repoFilters: Array<string> = []
  const projectFilters: Array<string> = []
  const statusFilters: Array<string> = []
  const textTerms: Array<string> = []

  if (rawQuery.length > 0) {
    for (const token of rawQuery.split(/\s+/)) {
      const lower = token.toLowerCase()
      if (lower.startsWith("repo:") && lower.length > 5) {
        repoFilters.push(lower.slice(5))
      } else if (lower.startsWith("project:") && lower.length > 8) {
        projectFilters.push(lower.slice(8))
      } else if (lower.startsWith("is:") && lower.length > 3) {
        statusFilters.push(lower.slice(3))
      } else if (lower.startsWith("status:") && lower.length > 7) {
        statusFilters.push(lower.slice(7))
      } else if (lower.length > 0) {
        textTerms.push(lower)
      }
    }
  }

  const filtered = entries.filter((entry) => {
    if (projectId.length > 0 && entry.projectId !== projectId) return false
    if (state === "open" && !isPullRequestStatusOpen(entry.status)) return false
    if (state === "merged" && entry.status !== "merged") return false
    if (state === "closed" && entry.status !== "closed") return false

    if (repoFilters.length > 0) {
      const repoLower = entry.repoSlug.toLowerCase()
      if (!repoFilters.every((rf) => repoLower.includes(rf))) return false
    }
    if (projectFilters.length > 0) {
      const projHay = `${entry.projectName} ${entry.projectId}`.toLowerCase()
      if (!projectFilters.every((pf) => projHay.includes(pf))) return false
    }
    if (statusFilters.length > 0) {
      const matchesStatus = statusFilters.every((sf) => {
        if (sf === "open") return isPullRequestStatusOpen(entry.status)
        return entry.status === sf
      })
      if (!matchesStatus) return false
    }
    if (textTerms.length > 0) {
      const hay =
        `${entry.repoSlug} #${entry.prNumber} !${entry.prNumber} ${entry.prNumber} ${entry.title} ${entry.branchName} ${entry.projectName} ${entry.status}`.toLowerCase()
      if (!textTerms.every((term) => hay.includes(term))) return false
    }
    return true
  })

  filtered.sort((a, b) => {
    if (sort === "created") {
      return b.createdAtMs - a.createdAtMs || b.updatedAtMs - a.updatedAtMs
    }
    if (sort === "largest") {
      const diffA = a.additions + a.deletions
      const diffB = b.additions + b.deletions
      return diffB - diffA || b.updatedAtMs - a.updatedAtMs
    }
    if (sort === "smallest") {
      const diffA = a.additions + a.deletions
      const diffB = b.additions + b.deletions
      return diffA - diffB || b.updatedAtMs - a.updatedAtMs
    }
    return b.updatedAtMs - a.updatedAtMs || b.createdAtMs - a.createdAtMs
  })

  return filtered
}
