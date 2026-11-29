import { Schema } from "effect"
import { SourceControlProviderKind } from "./source-control.ts"

export const IssueTrackerKind = Schema.Literals(["github", "gitlab", "linear", "jira"])
export type IssueTrackerKind = typeof IssueTrackerKind.Type

export const IssueStateCategory = Schema.Literals(["open", "closed"])
export type IssueStateCategory = typeof IssueStateCategory.Type

export const IssueListStateFilter = Schema.Literals(["open", "closed", "all"])
export type IssueListStateFilter = typeof IssueListStateFilter.Type

export const IssueState = Schema.Struct({
  category: IssueStateCategory,
  name: Schema.String,
  closeReason: Schema.optional(Schema.String)
})
export type IssueState = typeof IssueState.Type

export const IssueActor = Schema.Struct({
  login: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  isBot: Schema.optional(Schema.Boolean)
})
export type IssueActor = typeof IssueActor.Type

export const IssueLabel = Schema.Struct({
  name: Schema.String,
  color: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String))
})
export type IssueLabel = typeof IssueLabel.Type

export const IssueComment = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(IssueActor),
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  internal: Schema.optional(Schema.Boolean)
})
export type IssueComment = typeof IssueComment.Type

export const IssueEventKind = Schema.Literals([
  "state-changed",
  "closed",
  "reopened",
  "labeled",
  "unlabeled",
  "assigned",
  "unassigned",
  "renamed",
  "mentioned"
])
export type IssueEventKind = typeof IssueEventKind.Type

export const IssueEvent = Schema.Struct({
  id: Schema.String,
  kind: IssueEventKind,
  actor: Schema.NullOr(IssueActor),
  createdAt: Schema.String,
  detail: Schema.NullOr(Schema.String)
})
export type IssueEvent = typeof IssueEvent.Type

export const IssueLinkedPullRequest = Schema.Struct({
  provider: SourceControlProviderKind,
  repoSlug: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  state: Schema.Literals(["open", "merged", "closed"]),
  isDraft: Schema.optional(Schema.Boolean),
  closesIssue: Schema.optional(Schema.Boolean)
})
export type IssueLinkedPullRequest = typeof IssueLinkedPullRequest.Type

export const IssueLinkedThread = Schema.Struct({
  projectId: Schema.String,
  conversationId: Schema.String,
  title: Schema.String,
  branchName: Schema.optional(Schema.String),
  linkedAtMs: Schema.Number
})
export type IssueLinkedThread = typeof IssueLinkedThread.Type

export const IssueSummary = Schema.Struct({
  tracker: IssueTrackerKind,
  host: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  displayKey: Schema.String,
  title: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(IssueActor),
  state: IssueState,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
  assignees: Schema.Array(IssueActor),
  labels: Schema.Array(IssueLabel),
  commentCount: Schema.Number,
  linkedThreads: Schema.Array(IssueLinkedThread)
})
export type IssueSummary = typeof IssueSummary.Type

export const IssueDetail = Schema.Struct({
  tracker: IssueTrackerKind,
  host: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  displayKey: Schema.String,
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(IssueActor),
  state: IssueState,
  states: Schema.Array(IssueState),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
  assignees: Schema.Array(IssueActor),
  labels: Schema.Array(IssueLabel),
  commentCount: Schema.Number,
  comments: Schema.Array(IssueComment),
  events: Schema.Array(IssueEvent),
  linkedPullRequests: Schema.Array(IssueLinkedPullRequest),
  linkedThreads: Schema.Array(IssueLinkedThread),
  supportsInternalComments: Schema.optional(Schema.Boolean)
})
export type IssueDetail = typeof IssueDetail.Type

export const IssueListResult = Schema.Struct({
  items: Schema.Array(IssueSummary),
  nextCursor: Schema.NullOr(Schema.String),
  trackers: Schema.Array(
    Schema.Struct({
      tracker: IssueTrackerKind,
      host: Schema.String,
      scope: Schema.String,
      configured: Schema.Boolean,
      error: Schema.optional(Schema.NullOr(Schema.String))
    })
  )
})
export type IssueListResult = typeof IssueListResult.Type

export const IssueThreadLinkKey = (input: {
  readonly projectId: string
  readonly tracker: IssueTrackerKind
  readonly scope: string
  readonly key: string
}): string =>
  `${input.projectId.trim()}::${input.tracker}::${input.scope.trim().toLowerCase()}::${input.key.trim().toUpperCase()}`

export const buildWorkOnIssuePrompt = (issue: {
  readonly tracker: IssueTrackerKind
  readonly scope: string
  readonly displayKey: string
  readonly title: string
  readonly url: string
  readonly body?: string | undefined
  readonly labels?: ReadonlyArray<{ readonly name: string }> | undefined
}): string => {
  const trackerLabel =
    issue.tracker === "github"
      ? "GitHub"
      : issue.tracker === "gitlab"
        ? "GitLab"
        : issue.tracker === "linear"
          ? "Linear"
          : "Jira"
  const lines = [
    `Work on ${trackerLabel} issue ${issue.displayKey} (${issue.scope}): ${issue.title}`,
    `URL: ${issue.url}`
  ]
  if (issue.labels && issue.labels.length > 0) {
    lines.push(`Labels: ${issue.labels.map((l) => l.name).join(", ")}`)
  }
  const cleanBody = (issue.body ?? "").trim()
  if (cleanBody.length > 0) {
    lines.push("", "Issue description:", cleanBody.slice(0, 4000))
  }
  lines.push(
    "",
    `Create an isolated branch/worktree, investigate and implement the fix or feature for ${issue.displayKey}, add verification tests, and open a pull/merge request referencing ${issue.displayKey}.`
  )
  return lines.join("\n")
}

export const defaultBranchNameForIssue = (displayKey: string, title: string): string => {
  const cleanKey = displayKey
    .replace(/^#/, "issue-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  return `oa/${cleanKey || "issue"}${slug ? `-${slug}` : ""}`
}

// ---- Cross-Project Issues Inbox Schemas & Filtering ----

export const InboxIssueProjectOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String
})
export type InboxIssueProjectOption = typeof InboxIssueProjectOption.Type

export const InboxIssueEntry = Schema.Struct({
  projectId: Schema.String,
  projectName: Schema.String,
  issue: IssueSummary
})
export type InboxIssueEntry = typeof InboxIssueEntry.Type

export const InboxIssueTrackerStatus = Schema.Struct({
  projectId: Schema.String,
  projectName: Schema.String,
  tracker: IssueTrackerKind,
  host: Schema.String,
  scope: Schema.String,
  configured: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type InboxIssueTrackerStatus = typeof InboxIssueTrackerStatus.Type

export const InboxIssuesResponse = Schema.Struct({
  items: Schema.Array(InboxIssueEntry),
  projects: Schema.Array(InboxIssueProjectOption),
  trackers: Schema.Array(InboxIssueTrackerStatus)
})
export type InboxIssuesResponse = typeof InboxIssuesResponse.Type

export const filterInboxIssues = (
  entries: ReadonlyArray<InboxIssueEntry>,
  options: {
    readonly q?: string | undefined
    readonly status?: IssueListStateFilter | undefined
    readonly tracker?: "all" | IssueTrackerKind | undefined
    readonly projectId?: string | undefined
  }
): Array<InboxIssueEntry> => {
  const status = options.status ?? "open"
  const tracker = options.tracker ?? "all"
  const projectId = (options.projectId ?? "").trim()
  const rawQuery = (options.q ?? "").trim()

  const trackerQualifiers: Array<string> = []
  const labelQualifiers: Array<string> = []
  const scopeQualifiers: Array<string> = []
  const projectQualifiers: Array<string> = []
  const textTerms: Array<string> = []

  if (rawQuery.length > 0) {
    for (const token of rawQuery.split(/\s+/)) {
      const lower = token.toLowerCase()
      if (lower.startsWith("tracker:") && lower.length > 8) {
        trackerQualifiers.push(lower.slice(8))
      } else if (lower.startsWith("label:") && lower.length > 6) {
        labelQualifiers.push(lower.slice(6))
      } else if ((lower.startsWith("repo:") || lower.startsWith("scope:")) && lower.includes(":")) {
        const val = lower.slice(lower.indexOf(":") + 1)
        if (val.length > 0) scopeQualifiers.push(val)
      } else if (lower.startsWith("project:") && lower.length > 8) {
        projectQualifiers.push(lower.slice(8))
      } else if (lower.length > 0) {
        textTerms.push(lower)
      }
    }
  }

  const filtered = entries.filter((entry) => {
    const issue = entry.issue
    if (projectId.length > 0 && entry.projectId !== projectId) return false
    if (tracker !== "all" && issue.tracker !== tracker) return false
    if (status !== "all" && issue.state.category !== status) return false

    if (trackerQualifiers.length > 0 && !trackerQualifiers.includes(issue.tracker)) {
      return false
    }
    if (scopeQualifiers.length > 0) {
      const scopeLower = issue.scope.toLowerCase()
      if (!scopeQualifiers.every((sq) => scopeLower.includes(sq))) return false
    }
    if (projectQualifiers.length > 0) {
      const projHay = `${entry.projectName} ${entry.projectId}`.toLowerCase()
      if (!projectQualifiers.every((pq) => projHay.includes(pq))) return false
    }
    if (labelQualifiers.length > 0) {
      const labelNames = issue.labels.map((l) => l.name.toLowerCase())
      if (!labelQualifiers.every((lq) => labelNames.some((n) => n.includes(lq)))) return false
    }
    if (textTerms.length > 0) {
      const hay =
        `${issue.displayKey} ${issue.key} ${issue.title} ${issue.scope} ${issue.tracker} ${entry.projectName} ${issue.labels.map((l) => l.name).join(" ")} ${issue.author?.login ?? ""}`.toLowerCase()
      if (!textTerms.every((term) => hay.includes(term))) return false
    }
    return true
  })

  filtered.sort((a, b) => b.issue.updatedAt.localeCompare(a.issue.updatedAt))
  return filtered
}
