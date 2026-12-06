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
import { fetchSchemaJson } from "../services/fetchSchemaJson.ts"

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

const fetchSourceControl = <A>(
  url: string,
  schema: Schema.Decoder<A, never>,
  errorFallback: string,
  cache?: RequestCache | undefined
): Effect.Effect<A, SourceControlQueryError> =>
  Effect.tryPromise({
    try: () =>
      fetchSchemaJson(url, schema, {
        credentials: "same-origin",
        ...(cache !== undefined ? { cache } : {}),
        errorFallback
      }),
    catch: toQueryError
  })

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
    fetchSourceControl(
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/detail`,
      ProjectPrDetailResponse,
      "Failed to load pull request detail"
    )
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
  static readonly layerBrowser = this.toLayer(({ projectId, prId, headSha }) => {
    const qs = headSha ? `?headSha=${encodeURIComponent(headSha)}` : ""
    return fetchSourceControl(
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/review-guide${qs}`,
      PullRequestReviewGuideResult,
      "Failed to load review guide"
    )
  })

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
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, state, query }) => {
    const params = new URLSearchParams()
    params.set("tracker", tracker)
    params.set("state", state)
    if (query.trim().length > 0) params.set("query", query.trim())
    return fetchSourceControl(
      `/api/projects/${encodeURIComponent(projectId)}/issues?${params.toString()}`,
      IssueListResult,
      "Failed to load project issues"
    )
  })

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
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, scope, key }) => {
    const qs = scope.trim().length > 0 ? `?scope=${encodeURIComponent(scope.trim())}` : ""
    return fetchSourceControl(
      `/api/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(tracker)}/${encodeURIComponent(key)}${qs}`,
      ProjectIssueDetailResponse,
      "Failed to load issue details"
    )
  })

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
  static readonly layerBrowser = this.toLayer(({ q, state, projectId, sort }) => {
    const params = new URLSearchParams()
    params.set("state", state)
    params.set("sort", sort)
    if (q.trim().length > 0) params.set("q", q.trim())
    if (projectId.trim().length > 0) params.set("projectId", projectId.trim())
    return fetchSourceControl(
      `/api/inbox/pull-requests?${params.toString()}`,
      InboxPullRequestsResponse,
      "Failed to load pull requests inbox",
      "no-store"
    )
  })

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
  static readonly layerBrowser = this.toLayer(({ q, status, tracker, projectId }) => {
    const params = new URLSearchParams()
    params.set("status", status)
    params.set("tracker", tracker)
    if (q.trim().length > 0) params.set("q", q.trim())
    if (projectId.trim().length > 0) params.set("projectId", projectId.trim())
    return fetchSourceControl(
      `/api/inbox/issues?${params.toString()}`,
      InboxIssuesResponse,
      "Failed to load issues inbox",
      "no-store"
    )
  })

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ items: [], projects: [], trackers: [] })
  )
}

import {
  InteractionQueriesBrowser,
  InteractionQueriesSsr
} from "./InteractionQueries.ts"

export const SourceControlQueriesBrowser = Layer.mergeAll(
  ProjectPrDetailQuery.layerBrowser,
  ProjectPrReviewGuideQuery.layerBrowser,
  ProjectIssuesQuery.layerBrowser,
  ProjectIssueDetailQuery.layerBrowser,
  InboxPullRequestsQuery.layerBrowser,
  InboxIssuesQuery.layerBrowser,
  InteractionQueriesBrowser
)

export const SourceControlQueriesSsr = Layer.mergeAll(
  ProjectPrDetailQuery.layerSsr,
  ProjectPrReviewGuideQuery.layerSsr,
  ProjectIssuesQuery.layerSsr,
  ProjectIssueDetailQuery.layerSsr,
  InboxPullRequestsQuery.layerSsr,
  InboxIssuesQuery.layerSsr,
  InteractionQueriesSsr
)
