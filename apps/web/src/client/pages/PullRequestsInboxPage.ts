import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  filterAndSortInboxPullRequests,
  InlineReviewCommentInput,
  PullRequestInboxSort,
  PullRequestInboxStateFilter,
  PullRequestReviewGuideResult,
  PullRequestReviewVerdict,
  type InboxPullRequestEntry,
  type PullRequestDetail
} from "@openagentsinc/shared/source-control.ts"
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
import { PullRequestReviewPane } from "@openagentsinc/ui/workbench"
import {
  CommandAck,
  MergePullRequestCommand
} from "../commands/SessionCommands.ts"
import {
  AddPrCommentCommand,
  GeneratePrReviewGuideCommand,
  GenerateReviewGuideAck,
  ReplyPrReviewThreadCommand,
  ResolvePrReviewThreadCommand,
  SourceControlActionAck,
  SubmitPrReviewCommand,
  UpdatePrLabelsCommand,
  UpdatePrReviewersCommand,
  WorkOnItemAck,
  WorkOnPrCommand
} from "../commands/SourceControlCommands.ts"
import {
  InboxPullRequestsQuery,
  ProjectPrDetailQuery,
  ProjectPrReviewGuideQuery
} from "../queries/SourceControlQueries.ts"
import { CloudAccessState } from "../queries/WorkspaceQueries.ts"

const ALL_PROJECTS_VALUE = "__all__"

export const PullRequestsInboxPageProps = Schema.Struct({
  projects: Schema.Array(ProjectRecord),
  cloudState: Schema.optional(CloudAccessState),
  cloudError: Schema.optional(Schema.NullOr(Schema.String))
})
export type PullRequestsInboxPageProps = typeof PullRequestsInboxPageProps.Type

export const PullRequestsInboxPageModel = Schema.Struct({
  searchQuery: Schema.String,
  stateFilter: PullRequestInboxStateFilter,
  projectFilter: Schema.String,
  sortBy: PullRequestInboxSort,
  refreshNonce: Schema.Number,
  autoFetched: Schema.Boolean,
  selectedPr: Schema.NullOr(
    Schema.Struct({
      projectId: Schema.String,
      prId: Schema.String
    })
  ),
  detailRefreshNonce: Schema.Number,
  guideGenerating: Schema.Boolean,
  guideOverride: Schema.NullOr(PullRequestReviewGuideResult),
  busyPrId: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type PullRequestsInboxPageModel = typeof PullRequestsInboxPageModel.Type

export const PullRequestsInboxPageMessage = UiSchema.TaggedEnum({
  UpdatedSearchQuery: { value: Schema.String },
  PickedStateFilter: { state: PullRequestInboxStateFilter },
  PickedProjectFilter: { projectId: Schema.String },
  PickedSort: { sort: PullRequestInboxSort },
  AutoTriggeredRefresh: {},
  ClickedRefresh: {},
  ClickedClearFilters: {},
  ClickedOpenProject: { projectId: Schema.String },
  ClickedReviewPr: { projectId: Schema.String, prId: Schema.String },
  ClearedSelectedPr: {},
  ClickedMergePr: { projectId: Schema.String, prId: Schema.String },
  SettledMergePr: { result: CommandAck, prId: Schema.String },
  RequestedWorkOnPr: { projectId: Schema.String, prId: Schema.String },
  SettledWorkOnPr: { result: WorkOnItemAck },
  SubmittedPrComment: { projectId: Schema.String, prId: Schema.String, body: Schema.String },
  SubmittedPrReview: {
    projectId: Schema.String,
    prId: Schema.String,
    verdict: PullRequestReviewVerdict,
    body: Schema.String,
    comments: Schema.Array(InlineReviewCommentInput)
  },
  RepliedPrThread: {
    projectId: Schema.String,
    prId: Schema.String,
    threadId: Schema.String,
    body: Schema.String
  },
  ToggledResolvePrThread: {
    projectId: Schema.String,
    prId: Schema.String,
    threadId: Schema.String,
    resolved: Schema.Boolean
  },
  UpdatedPrReviewers: {
    projectId: Schema.String,
    prId: Schema.String,
    add: Schema.Array(Schema.String),
    remove: Schema.Array(Schema.String)
  },
  UpdatedPrLabels: {
    projectId: Schema.String,
    prId: Schema.String,
    labels: Schema.Array(Schema.String)
  },
  RequestedGeneratePrGuide: {
    projectId: Schema.String,
    prId: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String)
  },
  SettledGeneratePrGuide: { result: GenerateReviewGuideAck },
  SettledPrAction: { result: SourceControlActionAck },
  DismissedBanner: {},
  ClickedSignIn: {},
  ClickedRetry: {}
})
export type PullRequestsInboxPageMessage = typeof PullRequestsInboxPageMessage.Type

export const PullRequestsInboxPageEmit = UiSchema.TaggedEnum({
  RequestedOpenProject: { projectId: Schema.String },
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type PullRequestsInboxPageEmit = typeof PullRequestsInboxPageEmit.Type

const SORT_OPTIONS = [
  { value: "updated", label: "Recently updated" },
  { value: "created", label: "Newest" },
  { value: "largest", label: "Largest diff" },
  { value: "smallest", label: "Smallest diff" }
] as const

const toStateFilter = (raw: string): PullRequestInboxStateFilter =>
  raw === "merged" || raw === "closed" || raw === "all" ? raw : "open"

const toSort = (raw: string): PullRequestInboxSort =>
  raw === "created" || raw === "largest" || raw === "smallest" ? raw : "updated"

const synthPullRequestDetail = (entry: InboxPullRequestEntry): PullRequestDetail => {
  const nowIso = new Date(entry.updatedAtMs || Date.now()).toISOString()
  return {
    provider: entry.provider,
    host: entry.provider === "gitlab" ? "gitlab.com" : "github.com",
    repoSlug: entry.repoSlug,
    prNumber: entry.prNumber,
    title: entry.title,
    body: "",
    url: entry.url,
    status: entry.status,
    draft: entry.status === "draft",
    author: null,
    headBranch: entry.branchName,
    baseBranch: "main",
    headSha: `pr-${entry.prNumber}-${entry.updatedAtMs}`,
    additions: entry.additions,
    deletions: entry.deletions,
    mergeable: entry.status === "open" || entry.status === "approved" ? true : null,
    mergeableState: null,
    labels: [],
    reviewers: [],
    checks: [],
    commits: [],
    comments: [],
    reviewThreads: [],
    files: [],
    ciPassed: entry.ciPassed,
    ciInProgress: entry.ciInProgress,
    ciFailed: entry.ciFailed,
    approvedByLogins: [],
    changesRequestedByLogins: [],
    createdAt: new Date(entry.createdAtMs || Date.now()).toISOString(),
    updatedAt: nowIso
  }
}

const formatRelativeUpdated = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const diff = Math.max(0, Date.now() - ms)
  if (diff < 60_000) return "just now"
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  return `${days}d ago`
}

const statusBadgeColor = (
  status: InboxPullRequestEntry["status"]
): "info" | "success" | "discovery" | "secondary" => {
  if (status === "merged") return "discovery"
  if (status === "approved") return "success"
  if (status === "open") return "info"
  return "secondary"
}

const autoFetchPullRequestsInboxSubscription = Subscription.make(
  "openagents/PullRequestsInboxAutoFetch",
  Stream.callback<typeof PullRequestsInboxPageMessage.Type>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, PullRequestsInboxPageMessage.AutoTriggeredRefresh())
    })
  )
)

export const PullRequestsInboxPage = Html.component({
  name: "PullRequestsInboxPage",
  props: PullRequestsInboxPageProps,
  model: PullRequestsInboxPageModel,
  message: PullRequestsInboxPageMessage,
  events: PullRequestsInboxPageEmit,
  queries: {
    inbox: {
      query: InboxPullRequestsQuery,
      args: ({ model }) => ({
        q: model.searchQuery,
        state: model.stateFilter,
        projectId: model.projectFilter,
        sort: model.sortBy,
        refresh: model.refreshNonce
      })
    },
    prDetail: {
      query: ProjectPrDetailQuery,
      args: ({ model }) =>
        model.selectedPr !== null
          ? {
              projectId: model.selectedPr.projectId,
              prId: model.selectedPr.prId,
              refresh: model.detailRefreshNonce
            }
          : undefined
    },
    prReviewGuide: {
      query: ProjectPrReviewGuideQuery,
      args: ({ model, queries }) =>
        model.selectedPr !== null
          ? {
              projectId: model.selectedPr.projectId,
              prId: model.selectedPr.prId,
              headSha:
                AsyncResult.isSuccess(queries.prDetail) && queries.prDetail.value.detail !== null
                  ? queries.prDetail.value.detail.headSha
                  : null,
              refresh: model.detailRefreshNonce
            }
          : undefined
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    busyPrId: null,
    guideGenerating: false
  })
}).make({
  init: () => ({
    searchQuery: "",
    stateFilter: "open" as const,
    projectFilter: "",
    sortBy: "updated" as const,
    refreshNonce: 0,
    autoFetched: false,
    selectedPr: null,
    detailRefreshNonce: 0,
    guideGenerating: false,
    guideOverride: null,
    busyPrId: null,
    notice: null,
    error: null
  }),

  subscriptions: ({ model, queries }) => {
    const res = queries.inbox
    const isEmptyPlaceholder =
      AsyncResult.isSuccess(res) &&
      res.value.items.length === 0 &&
      res.value.projects.length === 0 &&
      res.value.counts.all === 0
    return !model.autoFetched && isEmptyPlaceholder
      ? [autoFetchPullRequestsInboxSubscription]
      : []
  },

  update: {
    UpdatedSearchQuery: ($, { value }) => $.evolve({ searchQuery: value }),
    PickedStateFilter: ($, { state }) => $.evolve({ stateFilter: state }),
    PickedProjectFilter: ($, { projectId }) =>
      $.evolve({ projectFilter: projectId === ALL_PROJECTS_VALUE ? "" : projectId }),
    PickedSort: ($, { sort }) => $.evolve({ sortBy: sort }),
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({
            autoFetched: true,
            refreshNonce: $.model.refreshNonce + 1
          }),
    ClickedRefresh: ($) =>
      $.evolve({
        autoFetched: true,
        refreshNonce: $.model.refreshNonce + 1,
        detailRefreshNonce: $.model.detailRefreshNonce + 1,
        error: null
      }),
    ClickedClearFilters: ($) =>
      $.evolve({
        searchQuery: "",
        stateFilter: "open" as const,
        projectFilter: "",
        sortBy: "updated" as const
      }),
    ClickedOpenProject: ($, { projectId }) =>
      $.emit(PullRequestsInboxPageEmit.RequestedOpenProject({ projectId })),
    ClickedReviewPr: ($, { projectId, prId }) =>
      $.evolve({
        selectedPr: { projectId, prId },
        guideOverride: null,
        guideGenerating: false,
        error: null,
        notice: null
      }),
    ClearedSelectedPr: ($) =>
      $.evolve({
        selectedPr: null,
        guideOverride: null,
        guideGenerating: false
      }),
    ClickedMergePr: ($, { projectId, prId }) =>
      $.evolve({ busyPrId: prId, error: null, notice: null }).run(
        Command.map(
          MergePullRequestCommand.make({ projectId, prId }),
          (result) => PullRequestsInboxPageMessage.SettledMergePr({ result, prId })
        )
      ),
    SettledMergePr: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            busyPrId: null,
            notice: "Pull request merged.",
            error: null,
            refreshNonce: $.model.refreshNonce + 1,
            detailRefreshNonce: $.model.detailRefreshNonce + 1
          })
        : $.evolve({
            busyPrId: null,
            error: result.message
          }),
    RequestedWorkOnPr: ($, { projectId, prId }) =>
      $.evolve({ busyPrId: prId, error: null, notice: null }).run(
        Command.map(
          WorkOnPrCommand.make({ projectId, prId }),
          (result) => PullRequestsInboxPageMessage.SettledWorkOnPr({ result })
        )
      ),
    SettledWorkOnPr: ($, { result }) =>
      result._tag === "Spawned"
        ? $.evolve({
            busyPrId: null,
            notice: `Opened thread "${result.thread.title}".`
          }).emit(
            PullRequestsInboxPageEmit.RequestedOpenSession({
              conversationId: result.thread.conversationId
            })
          )
        : $.evolve({
            busyPrId: null,
            error: result.message
          }),
    SubmittedPrComment: ($, { projectId, prId, body }) =>
      $.evolve({ busyPrId: prId, error: null }).run(
        Command.map(
          AddPrCommentCommand.make({ projectId, prId, body }),
          (result) => PullRequestsInboxPageMessage.SettledPrAction({ result })
        )
      ),
    SubmittedPrReview: ($, { projectId, prId, verdict, body, comments }) =>
      $.evolve({ busyPrId: prId, error: null }).run(
        Command.map(
          SubmitPrReviewCommand.make({ projectId, prId, verdict, body, comments: [...comments] }),
          (result) => PullRequestsInboxPageMessage.SettledPrAction({ result })
        )
      ),
    RepliedPrThread: ($, { projectId, prId, threadId, body }) =>
      $.evolve({ busyPrId: prId, error: null }).run(
        Command.map(
          ReplyPrReviewThreadCommand.make({ projectId, prId, threadId, body }),
          (result) => PullRequestsInboxPageMessage.SettledPrAction({ result })
        )
      ),
    ToggledResolvePrThread: ($, { projectId, prId, threadId, resolved }) =>
      $.evolve({ busyPrId: prId, error: null }).run(
        Command.map(
          ResolvePrReviewThreadCommand.make({ projectId, prId, threadId, resolved }),
          (result) => PullRequestsInboxPageMessage.SettledPrAction({ result })
        )
      ),
    UpdatedPrReviewers: ($, { projectId, prId, add, remove }) =>
      $.evolve({ busyPrId: prId, error: null }).run(
        Command.map(
          UpdatePrReviewersCommand.make({ projectId, prId, add: [...add], remove: [...remove] }),
          (result) => PullRequestsInboxPageMessage.SettledPrAction({ result })
        )
      ),
    UpdatedPrLabels: ($, { projectId, prId, labels }) =>
      $.evolve({ busyPrId: prId, error: null }).run(
        Command.map(
          UpdatePrLabelsCommand.make({ projectId, prId, labels: [...labels] }),
          (result) => PullRequestsInboxPageMessage.SettledPrAction({ result })
        )
      ),
    RequestedGeneratePrGuide: (
      $,
      { projectId, prId, providerAccountId, provider, model, instructions }
    ) =>
      $.evolve({ guideGenerating: true, error: null }).run(
        Command.map(
          GeneratePrReviewGuideCommand.make({
            projectId,
            prId,
            ...(providerAccountId !== undefined ? { providerAccountId } : {}),
            ...(provider !== undefined ? { provider } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(instructions !== undefined ? { instructions } : {})
          }),
          (result) => PullRequestsInboxPageMessage.SettledGeneratePrGuide({ result })
        )
      ),
    SettledGeneratePrGuide: ($, { result }) =>
      result._tag === "Generated"
        ? $.evolve({
            guideGenerating: false,
            guideOverride: result.result,
            detailRefreshNonce: $.model.detailRefreshNonce + 1
          })
        : $.evolve({
            guideGenerating: false,
            error: result.message
          }),
    SettledPrAction: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            busyPrId: null,
            notice: result.message ?? "Updated pull request.",
            error: null,
            refreshNonce: $.model.refreshNonce + 1,
            detailRefreshNonce: $.model.detailRefreshNonce + 1
          })
        : $.evolve({
            busyPrId: null,
            error: result.message
          }),
    DismissedBanner: ($) => $.evolve({ notice: null, error: null }),
    ClickedSignIn: ($) => $.emit(PullRequestsInboxPageEmit.RequestedSignIn()),
    ClickedRetry: ($) =>
      $.evolve({ refreshNonce: $.model.refreshNonce + 1, error: null }).emit(
        PullRequestsInboxPageEmit.RequestedRetry()
      )
  },

  view: (h, model) => {
    const props = h.props
    const inboxRes = h.queries.inbox
    const prDetailRes = h.queries.prDetail
    const prGuideRes = h.queries.prReviewGuide

    const inboxData = AsyncResult.isSuccess(inboxRes) ? inboxRes.value : null
    const loading = AsyncResult.isInitial(inboxRes)
    const queryError = AsyncResult.isFailure(inboxRes) ? String(inboxRes.cause) : null

    // Combine projects from inbox response + App props so dropdown is always populated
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
    const visibleItems = filterAndSortInboxPullRequests(rawItems, {
      q: model.searchQuery,
      state: model.stateFilter,
      ...(model.projectFilter.length > 0 ? { projectId: model.projectFilter } : {}),
      sort: model.sortBy
    })

    const selectedEntry =
      model.selectedPr !== null
        ? (rawItems.find(
            (e) => e.projectId === model.selectedPr!.projectId && e.id === model.selectedPr!.prId
          ) ?? null)
        : null

    const hasActiveFilters =
      model.searchQuery.trim().length > 0 ||
      model.stateFilter !== "open" ||
      model.projectFilter.length > 0

    const cloudBlocked =
      props.cloudState === "unauthenticated" || props.cloudState === "offline"

    const counts = inboxData?.counts ?? { open: 0, merged: 0, closed: 0, all: 0 }

    return h.div
      .attrs({ "data-testid": "pull-requests-inbox-page" })
      .class("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface")
      .children(
        h.div.class("min-h-0 flex-1 overflow-y-auto overflow-x-hidden").children(
          h.div.class("mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-5 sm:px-6").children(
            // Header subtitle & summary counts
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex min-w-0 flex-col gap-0.5").children(
                h.h2.class("text-base font-semibold text-primary").children("Pull Requests"),
                h.p.class("text-xs text-secondary").children(
                  "Review, track CI status, and merge pull requests across all projects."
                )
              ),
              h.div
                .attrs({ "data-testid": "pr-inbox-counts" })
                .class("flex items-center gap-1.5 font-mono text-[11px] text-tertiary")
                .children(
                  `${counts.open} open · ${counts.merged} merged · ${counts.closed} closed`
                )
            ),

            // Search + Sort + Project + State + Refresh toolbar
            h.div
              .attrs({ "data-testid": "pr-inbox-toolbar" })
              .class("flex flex-wrap items-center gap-2")
              .children(
                h.div.class("min-w-0 flex-1 basis-56").children(
                  Input(h, {
                    value: model.searchQuery,
                    placeholder: "Search pull requests, or repo:owner/name…",
                    size: "sm",
                    clearable: true,
                    startAdornment: Icon(h, { name: "search", size: 14 }),
                    ariaLabel: "Search pull requests",
                    testId: "pr-inbox-search-input",
                    onInput: (value) => PullRequestsInboxPageMessage.UpdatedSearchQuery({ value }),
                    onClear: PullRequestsInboxPageMessage.UpdatedSearchQuery({ value: "" })
                  })
                ),
                Select(h, {
                  key: "pr-inbox-sort-select",
                  props: {
                    value: model.sortBy,
                    items: [...SORT_OPTIONS],
                    size: "sm",
                    ariaLabel: "Sort pull requests",
                    testId: "pr-inbox-sort-select"
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      PullRequestsInboxPageMessage.PickedSort({ sort: toSort(value) })
                  }
                }),
                Select(h, {
                  key: "pr-inbox-project-select",
                  props: {
                    value: model.projectFilter.length > 0 ? model.projectFilter : ALL_PROJECTS_VALUE,
                    items: projectSelectItems,
                    size: "sm",
                    ariaLabel: "Filter by project",
                    testId: "pr-inbox-project-select"
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      PullRequestsInboxPageMessage.PickedProjectFilter({ projectId: value })
                  }
                }),
                SegmentedControl(h, {
                  key: "pr-inbox-state-seg",
                  value: model.stateFilter,
                  size: "sm",
                  ariaLabel: "Pull request state filter",
                  testId: "pr-inbox-state-filter",
                  options: [
                    { value: "open", label: "Open" },
                    { value: "merged", label: "Merged" },
                    { value: "closed", label: "Closed" },
                    { value: "all", label: "All" }
                  ],
                  onChange: (value) =>
                    PullRequestsInboxPageMessage.PickedStateFilter({
                      state: toStateFilter(value)
                    })
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  uniform: true,
                  loading,
                  attrs: {
                    "data-testid": "pr-inbox-refresh-btn",
                    "aria-label": "Refresh pull requests"
                  },
                  onClick: PullRequestsInboxPageMessage.ClickedRefresh(),
                  children: Icon(h, { name: "refresh", size: 14 })
                })
              ),

            // Alerts
            model.error !== null
              ? Alert(h, {
                  color: "danger",
                  variant: "soft",
                  description: model.error,
                  attrs: { "data-testid": "pr-inbox-error" }
                })
              : null,
            model.notice !== null
              ? Alert(h, {
                  color: "success",
                  variant: "soft",
                  description: model.notice,
                  attrs: { "data-testid": "pr-inbox-notice" }
                })
              : null,
            queryError !== null && !cloudBlocked
              ? Alert(h, {
                  color: "danger",
                  variant: "soft",
                  title: "Could not load pull requests",
                  description: queryError
                })
              : null,

            // Inline PR Review Pane when a PR is opened for review
            selectedEntry !== null
              ? (() => {
                  const detail =
                    AsyncResult.isSuccess(prDetailRes) && prDetailRes.value.detail !== null
                      ? prDetailRes.value.detail
                      : synthPullRequestDetail(selectedEntry)
                  const activeGuide =
                    model.guideOverride ??
                    (AsyncResult.isSuccess(prGuideRes) ? prGuideRes.value : null)
                  const detailWarning =
                    AsyncResult.isSuccess(prDetailRes) ? (prDetailRes.value.warning ?? null) : null
                  return PullRequestReviewPane(h, {
                    key: `inbox-pr-review-${selectedEntry.projectId}-${selectedEntry.id}`,
                    props: {
                      detail,
                      reviewGuide: activeGuide,
                      loadingGuide: model.guideGenerating,
                      submitting: model.busyPrId === selectedEntry.id,
                      error: detailWarning
                    },
                    onEmit: {
                      RequestedBack: () => PullRequestsInboxPageMessage.ClearedSelectedPr(),
                      RequestedWorkOnPr: () =>
                        PullRequestsInboxPageMessage.RequestedWorkOnPr({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id
                        }),
                      RequestedMergePr: () =>
                        PullRequestsInboxPageMessage.ClickedMergePr({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id
                        }),
                      SubmittedComment: ({ body }) =>
                        PullRequestsInboxPageMessage.SubmittedPrComment({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          body
                        }),
                      SubmittedReview: ({ verdict, body, comments }) =>
                        PullRequestsInboxPageMessage.SubmittedPrReview({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          verdict,
                          body,
                          comments: [...comments]
                        }),
                      RepliedReviewThread: ({ threadId, body }) =>
                        PullRequestsInboxPageMessage.RepliedPrThread({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          threadId,
                          body
                        }),
                      ToggledResolveThread: ({ threadId, resolved }) =>
                        PullRequestsInboxPageMessage.ToggledResolvePrThread({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          threadId,
                          resolved
                        }),
                      UpdatedReviewers: ({ add, remove }) =>
                        PullRequestsInboxPageMessage.UpdatedPrReviewers({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          add: [...add],
                          remove: [...remove]
                        }),
                      UpdatedLabels: ({ labels }) =>
                        PullRequestsInboxPageMessage.UpdatedPrLabels({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          labels: [...labels]
                        }),
                      RequestedGenerateGuide: ({
                        providerAccountId,
                        provider,
                        model: gModel,
                        instructions
                      }) =>
                        PullRequestsInboxPageMessage.RequestedGeneratePrGuide({
                          projectId: selectedEntry.projectId,
                          prId: selectedEntry.id,
                          ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                          ...(provider !== undefined ? { provider } : {}),
                          ...(gModel !== undefined ? { model: gModel } : {}),
                          ...(instructions !== undefined ? { instructions } : {})
                        }),
                      AskedAboutGuideStop: () => undefined
                    }
                  })
                })()
              : cloudBlocked
                ? EmptyMessage(h, {
                    icon: "git-pull-request",
                    title:
                      props.cloudState === "unauthenticated"
                        ? "Sign in to view pull requests"
                        : "Unable to reach OpenAgents Cloud",
                    description:
                      props.cloudError ??
                      "Connect your OpenAgents account to aggregate pull requests across projects.",
                    actions:
                      props.cloudState === "unauthenticated"
                        ? Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "sm",
                            onClick: PullRequestsInboxPageMessage.ClickedSignIn(),
                            children: "Sign in"
                          })
                        : Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            onClick: PullRequestsInboxPageMessage.ClickedRetry(),
                            children: "Retry"
                          })
                  })
                : loading
                  ? h.div
                      .attrs({ "data-testid": "pr-inbox-loading" })
                      .class("flex items-center justify-center py-12")
                      .children(LoadingIndicator(h, { size: 18, label: "Loading pull requests" }))
                  : visibleItems.length === 0
                    ? EmptyMessage(h, {
                        icon: "git-pull-request",
                        title: hasActiveFilters
                          ? "No matching pull requests"
                          : "No pull requests yet",
                        description: hasActiveFilters
                          ? "Try adjusting your search query, state filter, or project selection."
                          : "Pull requests tracked across your projects will appear here with diff stats, CI status, and one-click review and merge.",
                        ...(hasActiveFilters
                          ? {
                              actions: Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "xs",
                                attrs: { "data-testid": "pr-inbox-clear-filters-btn" },
                                onClick: PullRequestsInboxPageMessage.ClickedClearFilters(),
                                children: "Clear filters"
                              })
                            }
                          : {})
                      })
                    : h.div
                        .attrs({ "data-testid": "pr-inbox-list" })
                        .class(
                          "flex min-w-0 flex-col divide-y divide-subtle overflow-hidden rounded-xl border border-subtle bg-surface"
                        )
                        .children(
                          ...visibleItems.map((entry) => {
                            const refPrefix = entry.provider === "gitlab" ? "!" : "#"
                            const isOpen = entry.status !== "merged" && entry.status !== "closed"
                            const isBusy = model.busyPrId === entry.id
                            const hasDiffStats = entry.additions > 0 || entry.deletions > 0
                            const hasCi =
                              entry.ciPassed > 0 || entry.ciInProgress > 0 || entry.ciFailed > 0
                            const relUpdated = formatRelativeUpdated(entry.updatedAtMs)

                            return h.div
                              .key(`${entry.projectId}:${entry.id}`)
                              .attrs({ "data-testid": `pr-inbox-row-${entry.id}` })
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
                                          entry.status === "merged"
                                            ? "check-circle"
                                            : "git-pull-request",
                                        size: 15
                                      })
                                    ),
                                  h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
                                    h.div.class("flex min-w-0 items-center gap-2").children(
                                      h.span.class(
                                        "shrink-0 font-mono text-xs text-tertiary tabular-nums"
                                      ).children(`${entry.repoSlug}${refPrefix}${entry.prNumber}`),
                                      h.span.class(
                                        "min-w-0 truncate text-xs font-medium text-primary"
                                      ).children(entry.title)
                                    ),
                                    h.div.class(
                                      "flex flex-wrap items-center gap-2 text-[11px] text-tertiary"
                                    ).children(
                                      Badge(h, {
                                        color: statusBadgeColor(entry.status),
                                        variant: "soft",
                                        size: "sm",
                                        pill: true,
                                        children: entry.status
                                      }),
                                      Badge(h, {
                                        color: "secondary",
                                        variant: "outline",
                                        size: "sm",
                                        children: entry.projectName
                                      }),
                                      entry.branchName
                                        ? h.span.class("max-w-44 truncate font-mono").children(
                                            entry.branchName
                                          )
                                        : null,
                                      hasDiffStats
                                        ? h.span
                                            .attrs({ "data-testid": `pr-inbox-diff-${entry.id}` })
                                            .class("font-mono tabular-nums text-secondary")
                                            .children(`+${entry.additions} -${entry.deletions}`)
                                        : null,
                                      hasCi
                                        ? h.span
                                            .attrs({ "data-testid": `pr-inbox-ci-${entry.id}` })
                                            .class("font-mono tabular-nums")
                                            .children(
                                              `CI ${entry.ciPassed} passed · ${entry.ciInProgress} running · ${entry.ciFailed} failed`
                                            )
                                        : null,
                                      relUpdated ? h.span(relUpdated) : null
                                    )
                                  )
                                ),
                                h.div.class("flex shrink-0 items-center gap-1.5").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "2xs",
                                    disabled: isBusy,
                                    attrs: { "data-testid": `pr-inbox-review-${entry.id}` },
                                    onClick: PullRequestsInboxPageMessage.ClickedReviewPr({
                                      projectId: entry.projectId,
                                      prId: entry.id
                                    }),
                                    children: "Review"
                                  }),
                                  isOpen
                                    ? Button(h, {
                                        color: "primary",
                                        variant: "solid",
                                        size: "2xs",
                                        loading: isBusy,
                                        disabled: isBusy,
                                        attrs: { "data-testid": `pr-inbox-merge-${entry.id}` },
                                        onClick: PullRequestsInboxPageMessage.ClickedMergePr({
                                          projectId: entry.projectId,
                                          prId: entry.id
                                        }),
                                        children: "Merge"
                                      })
                                    : null,
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "2xs",
                                    attrs: { "data-testid": `pr-inbox-open-project-${entry.id}` },
                                    onClick: PullRequestsInboxPageMessage.ClickedOpenProject({
                                      projectId: entry.projectId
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
