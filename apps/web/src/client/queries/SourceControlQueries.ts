import { Query } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  InboxIssuesResponse,
  IssueDetail,
  IssueListResult,
  IssueListStateFilter,
  IssueTrackerKind
} from "@openagentsinc/shared/issue-trackers.ts"
import {
  InboxPullRequestsResponse,
  PullRequestDetail,
  PullRequestInboxSort,
  PullRequestInboxStateFilter,
  PullRequestReviewGuideResult
} from "@openagentsinc/shared/source-control.ts"

export const SourceControlQueryError = Schema.TaggedStruct("SourceControlQueryError", {
  message: Schema.String
})
export type SourceControlQueryError = typeof SourceControlQueryError.Type

export const ProjectPrDetailResponse = Schema.Struct({
  detail: Schema.NullOr(PullRequestDetail),
  source: Schema.optional(Schema.Literals(["live", "cached"])),
  warning: Schema.optional(Schema.NullOr(Schema.String))
})
export type ProjectPrDetailResponse = typeof ProjectPrDetailResponse.Type

export const ProjectIssueDetailResponse = Schema.Struct({
  issue: Schema.NullOr(IssueDetail)
})
export type ProjectIssueDetailResponse = typeof ProjectIssueDetailResponse.Type

const toQueryError = (err: unknown): SourceControlQueryError => ({
  _tag: "SourceControlQueryError",
  message: err instanceof Error ? err.message : String(err)
})

const parseErrorText = async (res: Response, fallback: string): Promise<string> => {
  try {
    const json = (await res.json()) as { readonly error?: unknown; readonly message?: unknown }
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error.trim()
    if (typeof json.message === "string" && json.message.trim().length > 0) return json.message.trim()
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

export class ProjectPrDetailQuery extends Query.Service<ProjectPrDetailQuery>()(
  "openagents/ProjectPrDetailQuery",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      refresh: Schema.Number
    },
    success: ProjectPrDetailResponse,
    error: SourceControlQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId }) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/detail`,
          { credentials: "same-origin", headers: { accept: "application/json" } }
        )
        if (!res.ok) {
          throw new Error(await parseErrorText(res, "Failed to load pull request detail"))
        }
        const json: unknown = await res.json()
        return Schema.decodeUnknownSync(ProjectPrDetailResponse)(json)
      },
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ detail: null })
  )
}

export class ProjectPrReviewGuideQuery extends Query.Service<ProjectPrReviewGuideQuery>()(
  "openagents/ProjectPrReviewGuideQuery",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      headSha: Schema.NullOr(Schema.String),
      refresh: Schema.Number
    },
    success: PullRequestReviewGuideResult,
    error: SourceControlQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, headSha }) =>
    Effect.tryPromise({
      try: async () => {
        const qs = headSha ? `?headSha=${encodeURIComponent(headSha)}` : ""
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/review-guide${qs}`,
          { credentials: "same-origin", headers: { accept: "application/json" } }
        )
        if (!res.ok) {
          throw new Error(await parseErrorText(res, "Failed to load review guide"))
        }
        const json: unknown = await res.json()
        return Schema.decodeUnknownSync(PullRequestReviewGuideResult)(json)
      },
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ guide: null, stale: false, currentHeadSha: null })
  )
}

export class ProjectIssuesQuery extends Query.Service<ProjectIssuesQuery>()(
  "openagents/ProjectIssuesQuery",
  {
    args: {
      projectId: Schema.String,
      tracker: Schema.Literals(["all", "github", "gitlab", "linear", "jira"]),
      state: IssueListStateFilter,
      query: Schema.String,
      refresh: Schema.Number
    },
    success: IssueListResult,
    error: SourceControlQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, state, query }) =>
    Effect.tryPromise({
      try: async () => {
        const params = new URLSearchParams()
        params.set("tracker", tracker)
        params.set("state", state)
        if (query.trim().length > 0) params.set("query", query.trim())
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/issues?${params.toString()}`,
          { credentials: "same-origin", headers: { accept: "application/json" } }
        )
        if (!res.ok) {
          throw new Error(await parseErrorText(res, "Failed to load project issues"))
        }
        const json: unknown = await res.json()
        return Schema.decodeUnknownSync(IssueListResult)(json)
      },
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ items: [], nextCursor: null, trackers: [] })
  )
}

export class ProjectIssueDetailQuery extends Query.Service<ProjectIssueDetailQuery>()(
  "openagents/ProjectIssueDetailQuery",
  {
    args: {
      projectId: Schema.String,
      tracker: IssueTrackerKind,
      scope: Schema.String,
      key: Schema.String,
      refresh: Schema.Number
    },
    success: ProjectIssueDetailResponse,
    error: SourceControlQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, scope, key }) =>
    Effect.tryPromise({
      try: async () => {
        const qs = scope.trim().length > 0 ? `?scope=${encodeURIComponent(scope.trim())}` : ""
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(tracker)}/${encodeURIComponent(key)}${qs}`,
          { credentials: "same-origin", headers: { accept: "application/json" } }
        )
        if (!res.ok) {
          throw new Error(await parseErrorText(res, "Failed to load issue details"))
        }
        const json: unknown = await res.json()
        return Schema.decodeUnknownSync(ProjectIssueDetailResponse)(json)
      },
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ issue: null })
  )
}

export class InboxPullRequestsQuery extends Query.Service<InboxPullRequestsQuery>()(
  "openagents/InboxPullRequestsQuery",
  {
    args: {
      q: Schema.String,
      state: PullRequestInboxStateFilter,
      projectId: Schema.String,
      sort: PullRequestInboxSort,
      refresh: Schema.Number
    },
    success: InboxPullRequestsResponse,
    error: SourceControlQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ q, state, projectId, sort }) =>
    Effect.tryPromise({
      try: async () => {
        const params = new URLSearchParams()
        params.set("state", state)
        params.set("sort", sort)
        if (q.trim().length > 0) params.set("q", q.trim())
        if (projectId.trim().length > 0) params.set("projectId", projectId.trim())
        const res = await fetch(`/api/inbox/pull-requests?${params.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" }
        })
        if (!res.ok) {
          throw new Error(await parseErrorText(res, "Failed to load pull requests inbox"))
        }
        const json: unknown = await res.json()
        return Schema.decodeUnknownSync(InboxPullRequestsResponse)(json)
      },
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      items: [],
      projects: [],
      counts: { open: 0, merged: 0, closed: 0, all: 0 }
    })
  )
}

export class InboxIssuesQuery extends Query.Service<InboxIssuesQuery>()(
  "openagents/InboxIssuesQuery",
  {
    args: {
      q: Schema.String,
      status: IssueListStateFilter,
      tracker: Schema.Literals(["all", "github", "gitlab", "linear", "jira"]),
      projectId: Schema.String,
      refresh: Schema.Number
    },
    success: InboxIssuesResponse,
    error: SourceControlQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ q, status, tracker, projectId }) =>
    Effect.tryPromise({
      try: async () => {
        const params = new URLSearchParams()
        params.set("status", status)
        params.set("tracker", tracker)
        if (q.trim().length > 0) params.set("q", q.trim())
        if (projectId.trim().length > 0) params.set("projectId", projectId.trim())
        const res = await fetch(`/api/inbox/issues?${params.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" }
        })
        if (!res.ok) {
          throw new Error(await parseErrorText(res, "Failed to load issues inbox"))
        }
        const json: unknown = await res.json()
        return Schema.decodeUnknownSync(InboxIssuesResponse)(json)
      },
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ items: [], projects: [], trackers: [] })
  )
}

export const SourceControlQueriesBrowser = Layer.mergeAll(
  ProjectPrDetailQuery.layerBrowser,
  ProjectPrReviewGuideQuery.layerBrowser,
  ProjectIssuesQuery.layerBrowser,
  ProjectIssueDetailQuery.layerBrowser,
  InboxPullRequestsQuery.layerBrowser,
  InboxIssuesQuery.layerBrowser
)

export const SourceControlQueriesSsr = Layer.mergeAll(
  ProjectPrDetailQuery.layerSsr,
  ProjectPrReviewGuideQuery.layerSsr,
  ProjectIssuesQuery.layerSsr,
  ProjectIssueDetailQuery.layerSsr,
  InboxPullRequestsQuery.layerSsr,
  InboxIssuesQuery.layerSsr
)
