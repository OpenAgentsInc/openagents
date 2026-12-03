import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  filterInboxIssues,
  IssueListStateFilter,
  IssueTrackerKind
} from "@openagentsinc/shared/issue-trackers.ts"
import { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  EmptyMessage,
  Input,
  LoadingIndicator,
  SegmentedControl,
  Select
} from "@openagentsinc/ui/primitives"
import { IssueTrackerFilterValue } from "@openagentsinc/ui/workbench"
import {
  WorkOnIssueCommand,
  WorkOnItemAck
} from "../commands/SourceControlCommands.ts"
import { InboxIssuesQuery } from "../queries/SourceControlQueries.ts"
import { CloudAccessState } from "../queries/WorkspaceQueries.ts"

const ALL_PROJECTS_VALUE = "__all__"

export const IssuesInboxPageProps = Schema.Struct({
  projects: Schema.Array(ProjectRecord),
  cloudState: Schema.optional(CloudAccessState),
  cloudError: Schema.optional(Schema.NullOr(Schema.String))
})
export type IssuesInboxPageProps = typeof IssuesInboxPageProps.Type

export const IssuesInboxPageModel = Schema.Struct({
  searchQuery: Schema.String,
  trackerFilter: IssueTrackerFilterValue,
  statusFilter: IssueListStateFilter,
  projectFilter: Schema.String,
  refreshNonce: Schema.Number,
  autoFetched: Schema.Boolean,
  busyIssueKey: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type IssuesInboxPageModel = typeof IssuesInboxPageModel.Type

export const IssuesInboxPageMessage = UiSchema.TaggedEnum({
  UpdatedSearchQuery: { value: Schema.String },
  PickedTrackerFilter: { tracker: IssueTrackerFilterValue },
  PickedStatusFilter: { status: IssueListStateFilter },
  PickedProjectFilter: { projectId: Schema.String },
  AutoTriggeredRefresh: {},
  ClickedRefresh: {},
  ClickedClearFilters: {},
  ClickedOpenProject: { projectId: Schema.String },
  ClickedWorkWithAgent: {
    projectId: Schema.String,
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    displayKey: Schema.String,
    title: Schema.String,
    url: Schema.String
  },
  SettledWorkWithAgent: { result: WorkOnItemAck },
  ClickedOpenLinkedThread: { conversationId: Schema.String },
  ClickedSignIn: {},
  ClickedRetry: {}
})
export type IssuesInboxPageMessage = typeof IssuesInboxPageMessage.Type

export const IssuesInboxPageEmit = UiSchema.TaggedEnum({
  RequestedOpenProject: { projectId: Schema.String },
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type IssuesInboxPageEmit = typeof IssuesInboxPageEmit.Type

const TRACKER_FILTER_OPTIONS: ReadonlyArray<{
  readonly value: IssueTrackerFilterValue
  readonly label: string
}> = [
  { value: "all", label: "All" },
  { value: "github", label: "GitHub" },
  { value: "gitlab", label: "GitLab" },
  { value: "linear", label: "Linear" },
  { value: "jira", label: "Jira" }
]

const trackerLabel = (tracker: IssueTrackerKind): string => {
  switch (tracker) {
    case "github":
      return "GitHub"
    case "gitlab":
      return "GitLab"
    case "linear":
      return "Linear"
    case "jira":
      return "Jira"
  }
}

const toStatusFilter = (raw: string): IssueListStateFilter =>
  raw === "closed" || raw === "all" ? raw : "open"

const formatIsoAge = (iso: string): string => {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ""
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return "just now"
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  return `${days}d ago`
}

const autoFetchIssuesInboxSubscription = Subscription.make(
  "openagents/IssuesInboxAutoFetch",
  Stream.callback<typeof IssuesInboxPageMessage.Type>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, IssuesInboxPageMessage.AutoTriggeredRefresh())
    })
  )
)

export const IssuesInboxPage = Html.component({
  name: "IssuesInboxPage",
  props: IssuesInboxPageProps,
  model: IssuesInboxPageModel,
  message: IssuesInboxPageMessage,
  events: IssuesInboxPageEmit,
  queries: {
    inbox: {
      query: InboxIssuesQuery,
      args: ({ model }) => ({
        q: model.searchQuery,
        status: model.statusFilter,
        tracker: model.trackerFilter,
        projectId: model.projectFilter,
        refresh: model.refreshNonce
      })
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    busyIssueKey: null
  })
}).make({
  init: () => ({
    searchQuery: "",
    trackerFilter: "all" as const,
    statusFilter: "open" as const,
    projectFilter: "",
    refreshNonce: 0,
    autoFetched: false,
    busyIssueKey: null,
    notice: null,
    error: null
  }),

  subscriptions: ({ model, queries }) => {
    const res = queries.inbox
    const isEmptyPlaceholder =
      AsyncResult.isSuccess(res) &&
      res.value.items.length === 0 &&
      res.value.projects.length === 0 &&
      res.value.trackers.length === 0
    return !model.autoFetched && isEmptyPlaceholder ? [autoFetchIssuesInboxSubscription] : []
  },

  update: {
    UpdatedSearchQuery: ($, { value }) => $.evolve({ searchQuery: value }),
    PickedTrackerFilter: ($, { tracker }) => $.evolve({ trackerFilter: tracker }),
    PickedStatusFilter: ($, { status }) => $.evolve({ statusFilter: status }),
    PickedProjectFilter: ($, { projectId }) =>
      $.evolve({ projectFilter: projectId === ALL_PROJECTS_VALUE ? "" : projectId }),
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({ autoFetched: true, refreshNonce: $.model.refreshNonce + 1 }),
    ClickedRefresh: ($) =>
      $.evolve({ autoFetched: true, refreshNonce: $.model.refreshNonce + 1, error: null }),
    ClickedClearFilters: ($) =>
      $.evolve({
        searchQuery: "",
        trackerFilter: "all" as const,
        statusFilter: "open" as const,
        projectFilter: ""
      }),
    ClickedOpenProject: ($, { projectId }) =>
      $.emit(IssuesInboxPageEmit.RequestedOpenProject({ projectId })),
    ClickedWorkWithAgent: ($, { projectId, tracker, scope, key, displayKey, title, url }) =>
      $.evolve({
        busyIssueKey: `${projectId}:${tracker}:${key}`,
        error: null,
        notice: null
      }).run(
        Command.map(
          WorkOnIssueCommand.make({
            projectId,
            tracker,
            scope,
            key,
            displayKey,
            title,
            url,
            body: ""
          }),
          (result) => IssuesInboxPageMessage.SettledWorkWithAgent({ result })
        )
      ),
    SettledWorkWithAgent: ($, { result }) =>
      result._tag === "Spawned"
        ? $.evolve({
            busyIssueKey: null,
            notice: `Started thread "${result.thread.title}".`
          }).emit(
            IssuesInboxPageEmit.RequestedOpenSession({
              conversationId: result.thread.conversationId
            })
          )
        : $.evolve({
            busyIssueKey: null,
            error: result.message
          }),
    ClickedOpenLinkedThread: ($, { conversationId }) =>
      $.emit(IssuesInboxPageEmit.RequestedOpenSession({ conversationId })),
    ClickedSignIn: ($) => $.emit(IssuesInboxPageEmit.RequestedSignIn()),
    ClickedRetry: ($) =>
      $.evolve({ refreshNonce: $.model.refreshNonce + 1, error: null }).emit(
        IssuesInboxPageEmit.RequestedRetry()
      )
  },

  view: (h, model) => {
    const props = h.props
    const inboxRes = h.queries.inbox
    const inboxData = AsyncResult.isSuccess(inboxRes) ? inboxRes.value : null
    const loading = AsyncResult.isInitial(inboxRes)
    const queryError = AsyncResult.isFailure(inboxRes) ? String(inboxRes.cause) : null

    const projectOptionMap = new Map<string, string>()
    for (const p of props.projects) {
      if (!p.archived) projectOptionMap.set(p.id, p.name)
    }
    if (inboxData) {
      for (const p of inboxData.projects) {
        projectOptionMap.set(p.id, p.name)
      }
    }
    const projectSelectItems = [
      { value: ALL_PROJECTS_VALUE, label: "All projects" },
      ...[...projectOptionMap.entries()].map(([id, name]) => ({
        value: id,
        label: name
      }))
    ]

    const rawItems = inboxData?.items ?? []
    const visibleItems = filterInboxIssues(rawItems, {
      q: model.searchQuery,
      status: model.statusFilter,
      tracker: model.trackerFilter,
      ...(model.projectFilter.length > 0 ? { projectId: model.projectFilter } : {})
    })

    const trackerStatuses = inboxData?.trackers ?? []
    const trackerWarnings = trackerStatuses.filter((t) => !t.configured || Boolean(t.error))

    const hasActiveFilters =
      model.searchQuery.trim().length > 0 ||
      model.trackerFilter !== "all" ||
      model.statusFilter !== "open" ||
      model.projectFilter.length > 0

    const cloudBlocked =
      props.cloudState === "unauthenticated" || props.cloudState === "offline"

    return h.div
      .attrs({ "data-testid": "issues-inbox-page" })
      .class("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface")
      .children(
        h.div.class("min-h-0 flex-1 overflow-y-auto overflow-x-hidden").children(
          h.div.class("mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-5 sm:px-6").children(
            // Header
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex min-w-0 flex-col gap-0.5").children(
                h.h2.class("text-base font-semibold text-primary").children("Issues"),
                h.p.class("text-xs text-secondary").children(
                  "Browse GitHub, GitLab, Linear, and Jira issues across all projects and launch agent threads."
                )
              ),
              h.div
                .attrs({ "data-testid": "issues-inbox-count" })
                .class("font-mono text-[11px] text-tertiary")
                .children(
                  `${visibleItems.length} ${visibleItems.length === 1 ? "issue" : "issues"}`
                )
            ),

            // Search + Status + Project + Refresh toolbar
            h.div
              .attrs({ "data-testid": "issues-inbox-toolbar" })
              .class("flex flex-wrap items-center gap-2")
              .children(
                h.div.class("min-w-0 flex-1 basis-56").children(
                  Input(h, {
                    value: model.searchQuery,
                    placeholder: "Search issues…",
                    size: "sm",
                    clearable: true,
                    startAdornment: Icon(h, { name: "search", size: 14 }),
                    ariaLabel: "Search issues",
                    testId: "issues-inbox-search-input",
                    onInput: (value) => IssuesInboxPageMessage.UpdatedSearchQuery({ value }),
                    onClear: IssuesInboxPageMessage.UpdatedSearchQuery({ value: "" })
                  })
                ),
                SegmentedControl(h, {
                  key: "issues-inbox-status-seg",
                  value: model.statusFilter,
                  size: "sm",
                  ariaLabel: "Issue status filter",
                  testId: "issues-inbox-status-filter",
                  options: [
                    { value: "open", label: "Open" },
                    { value: "closed", label: "Closed" },
                    { value: "all", label: "All" }
                  ],
                  onChange: (value) =>
                    IssuesInboxPageMessage.PickedStatusFilter({
                      status: toStatusFilter(value)
                    })
                }),
                Select(h, {
                  key: "issues-inbox-project-select",
                  props: {
                    value: model.projectFilter.length > 0 ? model.projectFilter : ALL_PROJECTS_VALUE,
                    items: projectSelectItems,
                    size: "sm",
                    ariaLabel: "Filter issues by project",
                    testId: "issues-inbox-project-select"
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      IssuesInboxPageMessage.PickedProjectFilter({ projectId: value })
                  }
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  uniform: true,
                  loading,
                  attrs: {
                    "data-testid": "issues-inbox-refresh-btn",
                    "aria-label": "Refresh issues"
                  },
                  onClick: IssuesInboxPageMessage.ClickedRefresh(),
                  children: Icon(h, { name: "refresh", size: 14 })
                })
              ),

            // Tracker filter chips: All | GitHub | GitLab | Linear | Jira
            h.div
              .attrs({ "data-testid": "issues-inbox-tracker-bar" })
              .class("flex flex-wrap items-center gap-1.5")
              .children(
                ...TRACKER_FILTER_OPTIONS.map((opt) =>
                  Button(h, {
                    key: `tracker-flt-${opt.value}`,
                    color: model.trackerFilter === opt.value ? "primary" : "secondary",
                    variant: model.trackerFilter === opt.value ? "solid" : "outline",
                    size: "xs",
                    attrs: { "data-testid": `issues-inbox-tracker-${opt.value}` },
                    onClick: IssuesInboxPageMessage.PickedTrackerFilter({ tracker: opt.value }),
                    children: opt.label
                  })
                )
              ),

            // Alerts
            model.error !== null
              ? Alert(h, {
                  color: "danger",
                  variant: "soft",
                  description: model.error,
                  attrs: { "data-testid": "issues-inbox-error" }
                })
              : null,
            model.notice !== null
              ? Alert(h, {
                  color: "success",
                  variant: "soft",
                  description: model.notice,
                  attrs: { "data-testid": "issues-inbox-notice" }
                })
              : null,
            queryError !== null && !cloudBlocked
              ? Alert(h, {
                  color: "danger",
                  variant: "soft",
                  title: "Could not load issues",
                  description: queryError
                })
              : null,

            // Non-blocking tracker warning strip when some trackers failed or lack credentials
            !cloudBlocked && visibleItems.length > 0 && trackerWarnings.length > 0
              ? h.div
                  .attrs({ "data-testid": "issues-inbox-tracker-warnings" })
                  .class(
                    "flex flex-wrap items-center gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-[11px] text-secondary"
                  )
                  .children(
                    Icon(h, { name: "info", size: 13 }),
                    h.span(
                      `${trackerWarnings.length} tracker connection${trackerWarnings.length === 1 ? "" : "s"} need credentials or returned an error.`
                    )
                  )
              : null,

            // Main list body
            cloudBlocked
              ? EmptyMessage(h, {
                  icon: "inbox",
                  title:
                    props.cloudState === "unauthenticated"
                      ? "Sign in to view issues"
                      : "Unable to reach OpenAgents Cloud",
                  description:
                    props.cloudError ??
                    "Connect your OpenAgents account to aggregate issues across projects.",
                  actions:
                    props.cloudState === "unauthenticated"
                      ? Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          onClick: IssuesInboxPageMessage.ClickedSignIn(),
                          children: "Sign in"
                        })
                      : Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          onClick: IssuesInboxPageMessage.ClickedRetry(),
                          children: "Retry"
                        })
                })
              : loading
                ? h.div
                    .attrs({ "data-testid": "issues-inbox-loading" })
                    .class("flex items-center justify-center py-12")
                    .children(LoadingIndicator(h, { size: 18, label: "Loading issues" }))
                : visibleItems.length === 0
                  ? EmptyMessage(h, {
                      icon: "inbox",
                      title: hasActiveFilters ? "No matching issues" : "No issues found",
                      description: hasActiveFilters
                        ? "Try adjusting your search query, tracker, status, or project filter."
                        : trackerWarnings.length > 0
                          ? (trackerWarnings[0]?.error ??
                              "Configure GitHub, GitLab, Linear, or Jira connectors in a project to view tracked issues.")
                          : "Issues from GitHub, GitLab, Linear, and Jira across your projects will appear here.",
                      ...(hasActiveFilters
                        ? {
                            actions: Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "issues-inbox-clear-filters-btn" },
                              onClick: IssuesInboxPageMessage.ClickedClearFilters(),
                              children: "Clear filters"
                            })
                          }
                        : {})
                    })
                  : h.div
                      .attrs({ "data-testid": "issues-inbox-list" })
                      .class(
                        "flex min-w-0 flex-col divide-y divide-subtle overflow-hidden rounded-xl border border-subtle bg-surface"
                      )
                      .children(
                        ...visibleItems.map((entry) => {
                          const { issue, projectId, projectName } = entry
                          const rowKey = `${projectId}:${issue.tracker}:${issue.key}`
                          const isBusy = model.busyIssueKey === rowKey
                          const age = formatIsoAge(issue.updatedAt)

                          return h.div
                            .key(rowKey)
                            .attrs({
                              "data-testid": `issues-inbox-row-${issue.tracker}-${issue.key}`
                            })
                            .class(
                              "flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-surface-secondary"
                            )
                            .children(
                              h.div.class("flex min-w-0 flex-1 items-start gap-2.5").children(
                                h.span
                                  .attrs({ "aria-hidden": "true" })
                                  .class("mt-0.5 shrink-0 text-secondary")
                                  .children(
                                    Icon(h, {
                                      name:
                                        issue.state.category === "closed"
                                          ? "check-circle"
                                          : "circle",
                                      size: 14
                                    })
                                  ),
                                h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
                                  h.div.class("flex min-w-0 items-center gap-2").children(
                                    h.span.class(
                                      "shrink-0 font-mono text-xs text-tertiary tabular-nums"
                                    ).children(issue.displayKey),
                                    h.span.class(
                                      "min-w-0 truncate text-xs font-medium text-primary"
                                    ).children(issue.title)
                                  ),
                                  h.div.class(
                                    "flex flex-wrap items-center gap-1.5 text-[11px] text-tertiary"
                                  ).children(
                                    Badge(h, {
                                      color: "secondary",
                                      variant: "outline",
                                      size: "sm",
                                      children: trackerLabel(issue.tracker)
                                    }),
                                    Badge(h, {
                                      color:
                                        issue.state.category === "closed" ? "secondary" : "info",
                                      variant: "soft",
                                      size: "sm",
                                      children: issue.state.name
                                    }),
                                    Badge(h, {
                                      color: "secondary",
                                      variant: "soft",
                                      size: "sm",
                                      children: projectName
                                    }),
                                    h.span.class("max-w-44 truncate font-mono").children(
                                      issue.scope
                                    ),
                                    ...issue.labels.slice(0, 3).map((lbl) =>
                                      Badge(h, {
                                        color: "secondary",
                                        variant: "outline",
                                        size: "sm",
                                        children: lbl.name
                                      }).key(`${rowKey}-lbl-${lbl.name}`)
                                    ),
                                    issue.labels.length > 3
                                      ? h.span(`+${issue.labels.length - 3}`)
                                      : null,
                                    issue.commentCount > 0
                                      ? h.span
                                          .class("inline-flex items-center gap-0.5 tabular-nums")
                                          .children(
                                            Icon(h, { name: "message-square", size: 11 }),
                                            h.span(String(issue.commentCount))
                                          )
                                      : null,
                                    issue.linkedThreads.length > 0
                                      ? Button(h, {
                                          color: "secondary",
                                          variant: "ghost",
                                          size: "3xs",
                                          onClick: IssuesInboxPageMessage.ClickedOpenLinkedThread({
                                            conversationId:
                                              issue.linkedThreads[0]!.conversationId
                                          }),
                                          children: `${issue.linkedThreads.length} thread${issue.linkedThreads.length === 1 ? "" : "s"}`
                                        })
                                      : null,
                                    age ? h.span(age) : null
                                  )
                                )
                              ),
                              h.div.class("flex shrink-0 items-center gap-1.5").children(
                                Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "2xs",
                                  loading: isBusy,
                                  disabled: isBusy,
                                  attrs: { "data-testid": `issues-inbox-work-${issue.key}` },
                                  onClick: IssuesInboxPageMessage.ClickedWorkWithAgent({
                                    projectId,
                                    tracker: issue.tracker,
                                    scope: issue.scope,
                                    key: issue.key,
                                    displayKey: issue.displayKey,
                                    title: issue.title,
                                    url: issue.url
                                  }),
                                  children: "Work with Agent"
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "2xs",
                                  attrs: {
                                    "data-testid": `issues-inbox-open-project-${issue.key}`
                                  },
                                  onClick: IssuesInboxPageMessage.ClickedOpenProject({
                                    projectId
                                  }),
                                  children: "Open Project"
                                })
                              )
                            )
                        })
                      )
          )
        )
      )
  }
})
