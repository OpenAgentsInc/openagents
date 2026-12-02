import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  IssueDetail,
  IssueListStateFilter,
  IssueSummary,
  IssueTrackerKind
} from "@openagentsinc/shared/issue-trackers.ts"
import { Alert } from "./Alert.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Icon } from "./Icon.ts"
import { LoadingIndicator } from "./Indicator.ts"
import { Input } from "./Input.ts"
import { MarkdownView } from "./Markdown.ts"
import { SegmentedControl } from "./SegmentedControl.ts"
import { Select } from "./Select.ts"
import { Switch } from "./Switch.ts"
import { Textarea } from "./Textarea.ts"

export const IssueTrackerFilterValue = Schema.Literals([
  "all",
  "github",
  "gitlab",
  "linear",
  "jira"
])
export type IssueTrackerFilterValue = typeof IssueTrackerFilterValue.Type

export const IssueTrackerStatusSummary = Schema.Struct({
  tracker: IssueTrackerKind,
  host: Schema.String,
  scope: Schema.String,
  configured: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String))
})

export const IssueLinkableThreadOption = Schema.Struct({
  conversationId: Schema.String,
  title: Schema.String
})

export const IssuesInboxPaneProps = Schema.Struct({
  issues: Schema.Array(IssueSummary),
  trackers: Schema.optional(Schema.Array(IssueTrackerStatusSummary)),
  selectedIssue: Schema.optional(Schema.NullOr(IssueDetail)),
  loading: Schema.optional(Schema.Boolean),
  busy: Schema.optional(Schema.Boolean),
  defaultScope: Schema.optional(Schema.String),
  availableThreads: Schema.optional(Schema.Array(IssueLinkableThreadOption)),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type IssuesInboxPaneProps = typeof IssuesInboxPaneProps.Type

const IssuesInboxPaneModel = Schema.Struct({
  trackerFilter: IssueTrackerFilterValue,
  stateFilter: IssueListStateFilter,
  searchQuery: Schema.String,
  // Create issue form
  createOpen: Schema.Boolean,
  createTracker: IssueTrackerKind,
  createScope: Schema.String,
  createTitle: Schema.String,
  createBody: Schema.String,
  createLabels: Schema.String,
  // Detail comment form
  commentDraft: Schema.String,
  commentInternal: Schema.Boolean,
  // Link thread picker
  linkThreadId: Schema.NullOr(Schema.String)
})

const IssuesInboxPaneMessage = UiSchema.TaggedEnum({
  PickedTrackerFilter: { tracker: IssueTrackerFilterValue },
  PickedStateFilter: { state: IssueListStateFilter },
  UpdatedSearchQuery: { value: Schema.String },
  ClickedRefresh: {},
  ClickedIssueRow: { tracker: IssueTrackerKind, scope: Schema.String, key: Schema.String },
  ClickedBackToInbox: {},
  // Create issue
  ToggledCreateForm: {},
  PickedCreateTracker: { tracker: IssueTrackerKind },
  UpdatedCreateScope: { value: Schema.String },
  UpdatedCreateTitle: { value: Schema.String },
  UpdatedCreateBody: { value: Schema.String },
  UpdatedCreateLabels: { value: Schema.String },
  SubmittedCreateIssue: {},
  // Detail actions
  UpdatedCommentDraft: { value: Schema.String },
  ToggledCommentInternal: { checked: Schema.Boolean },
  SubmittedComment: {},
  PickedTransitionState: { state: Schema.String },
  ClickedWorkOnIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    displayKey: Schema.String,
    title: Schema.String,
    url: Schema.String,
    body: Schema.String
  },
  PickedLinkThread: { conversationId: Schema.String },
  ClickedLinkSelectedThread: {},
  ClickedUnlinkThread: { conversationId: Schema.String },
  ClickedOpenThread: { conversationId: Schema.String },
  ClickedOpenPullRequest: { url: Schema.String, repoSlug: Schema.String, number: Schema.Number }
})

export const IssuesInboxPaneEvents = UiSchema.TaggedEnum({
  ChangedFilters: {
    tracker: IssueTrackerFilterValue,
    state: IssueListStateFilter,
    query: Schema.String
  },
  RequestedRefresh: {},
  SelectedIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String
  },
  ClearedSelectedIssue: {},
  SubmittedCreateIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    title: Schema.String,
    body: Schema.String,
    labels: Schema.Array(Schema.String)
  },
  SubmittedIssueComment: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    body: Schema.String,
    audience: Schema.Literals(["public", "internal"])
  },
  RequestedTransitionIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    state: Schema.String
  },
  RequestedWorkOnIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    displayKey: Schema.String,
    title: Schema.String,
    url: Schema.String,
    body: Schema.String
  },
  RequestedLinkThread: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    displayKey: Schema.String,
    issueTitle: Schema.String,
    issueUrl: Schema.String,
    conversationId: Schema.String,
    unlink: Schema.Boolean
  },
  RequestedOpenThread: { conversationId: Schema.String },
  RequestedOpenPullRequest: {
    url: Schema.String,
    repoSlug: Schema.String,
    number: Schema.Number
  }
})
export type IssuesInboxPaneEvents = typeof IssuesInboxPaneEvents.Type

const trackerDisplayLabel = (tracker: IssueTrackerKind): string => {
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

const toStateFilter = (raw: string): IssueListStateFilter =>
  raw === "closed" || raw === "all" ? raw : "open"

const toTrackerKind = (raw: string): IssueTrackerKind =>
  raw === "gitlab" || raw === "linear" || raw === "jira" ? raw : "github"

export const IssuesInboxPane = Html.component({
  name: "IssuesInboxPane",
  props: IssuesInboxPaneProps,
  model: IssuesInboxPaneModel,
  message: IssuesInboxPaneMessage,
  events: IssuesInboxPaneEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    trackerFilter: "all" as const,
    stateFilter: "open" as const,
    searchQuery: "",
    createOpen: false,
    createTracker: "github" as const,
    createScope: props.defaultScope ?? "",
    createTitle: "",
    createBody: "",
    createLabels: "",
    commentDraft: "",
    commentInternal: false,
    linkThreadId: null
  }),

  update: {
    PickedTrackerFilter: ($, { tracker }) =>
      $.evolve({ trackerFilter: tracker }).emit(
        IssuesInboxPaneEvents.ChangedFilters({
          tracker,
          state: $.model.stateFilter,
          query: $.model.searchQuery
        })
      ),
    PickedStateFilter: ($, { state }) =>
      $.evolve({ stateFilter: state }).emit(
        IssuesInboxPaneEvents.ChangedFilters({
          tracker: $.model.trackerFilter,
          state,
          query: $.model.searchQuery
        })
      ),
    UpdatedSearchQuery: ($, { value }) =>
      $.evolve({ searchQuery: value }).emit(
        IssuesInboxPaneEvents.ChangedFilters({
          tracker: $.model.trackerFilter,
          state: $.model.stateFilter,
          query: value
        })
      ),
    ClickedRefresh: ($) => $.emit(IssuesInboxPaneEvents.RequestedRefresh()),
    ClickedIssueRow: ($, { tracker, scope, key }) =>
      $.emit(IssuesInboxPaneEvents.SelectedIssue({ tracker, scope, key })),
    ClickedBackToInbox: ($) =>
      $.evolve({ commentDraft: "", commentInternal: false, linkThreadId: null }).emit(
        IssuesInboxPaneEvents.ClearedSelectedIssue()
      ),

    // Create issue
    ToggledCreateForm: ($) =>
      $.evolve({
        createOpen: !$.model.createOpen,
        createScope: $.model.createScope || $.props.defaultScope || ""
      }),
    PickedCreateTracker: ($, { tracker }) => $.evolve({ createTracker: tracker }),
    UpdatedCreateScope: ($, { value }) => $.evolve({ createScope: value }),
    UpdatedCreateTitle: ($, { value }) => $.evolve({ createTitle: value }),
    UpdatedCreateBody: ($, { value }) => $.evolve({ createBody: value }),
    UpdatedCreateLabels: ($, { value }) => $.evolve({ createLabels: value }),
    SubmittedCreateIssue: ($) => {
      const title = $.model.createTitle.trim()
      if (!title) return $
      const labels = $.model.createLabels
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      return $.evolve({
        createOpen: false,
        createTitle: "",
        createBody: "",
        createLabels: ""
      }).emit(
        IssuesInboxPaneEvents.SubmittedCreateIssue({
          tracker: $.model.createTracker,
          scope: $.model.createScope.trim() || $.props.defaultScope || "",
          title,
          body: $.model.createBody.trim(),
          labels
        })
      )
    },

    // Detail actions
    UpdatedCommentDraft: ($, { value }) => $.evolve({ commentDraft: value }),
    ToggledCommentInternal: ($, { checked }) => $.evolve({ commentInternal: checked }),
    SubmittedComment: ($) => {
      const issue = $.props.selectedIssue
      const body = $.model.commentDraft.trim()
      if (!issue || !body) return $
      const audience =
        issue.supportsInternalComments && $.model.commentInternal
          ? ("internal" as const)
          : ("public" as const)
      return $.evolve({ commentDraft: "", commentInternal: false }).emit(
        IssuesInboxPaneEvents.SubmittedIssueComment({
          tracker: issue.tracker,
          scope: issue.scope,
          key: issue.key,
          body,
          audience
        })
      )
    },
    PickedTransitionState: ($, { state }) => {
      const issue = $.props.selectedIssue
      if (!issue) return $
      return $.emit(
        IssuesInboxPaneEvents.RequestedTransitionIssue({
          tracker: issue.tracker,
          scope: issue.scope,
          key: issue.key,
          state
        })
      )
    },
    ClickedWorkOnIssue: ($, payload) =>
      $.emit(IssuesInboxPaneEvents.RequestedWorkOnIssue(payload)),
    PickedLinkThread: ($, { conversationId }) => $.evolve({ linkThreadId: conversationId }),
    ClickedLinkSelectedThread: ($) => {
      const issue = $.props.selectedIssue
      const conversationId = $.model.linkThreadId
      if (!issue || !conversationId) return $
      return $.evolve({ linkThreadId: null }).emit(
        IssuesInboxPaneEvents.RequestedLinkThread({
          tracker: issue.tracker,
          scope: issue.scope,
          key: issue.key,
          displayKey: issue.displayKey,
          issueTitle: issue.title,
          issueUrl: issue.url,
          conversationId,
          unlink: false
        })
      )
    },
    ClickedUnlinkThread: ($, { conversationId }) => {
      const issue = $.props.selectedIssue
      if (!issue) return $
      return $.emit(
        IssuesInboxPaneEvents.RequestedLinkThread({
          tracker: issue.tracker,
          scope: issue.scope,
          key: issue.key,
          displayKey: issue.displayKey,
          issueTitle: issue.title,
          issueUrl: issue.url,
          conversationId,
          unlink: true
        })
      )
    },
    ClickedOpenThread: ($, { conversationId }) =>
      $.emit(IssuesInboxPaneEvents.RequestedOpenThread({ conversationId })),
    ClickedOpenPullRequest: ($, payload) =>
      $.emit(IssuesInboxPaneEvents.RequestedOpenPullRequest(payload))
  },

  view: (h, model) => {
    const { issues, trackers, selectedIssue, loading, busy, error, availableThreads } = h.props

    // ---- Detail view ----
    if (selectedIssue) {
      const linkedIds = new Set(selectedIssue.linkedThreads.map((t) => t.conversationId))
      const linkableOptions = (availableThreads ?? [])
        .filter((t) => !linkedIds.has(t.conversationId))
        .map((t) => ({ value: t.conversationId, label: t.title }))

      return h.div
        .class("min-w-0 w-full space-y-4")
        .attrs({ "data-testid": "issue-detail-panel" })
        .children(
          // Header
          h.div.class("rounded-lg border border-default bg-surface p-3 space-y-2.5").children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex items-center gap-2").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  uniform: true,
                  attrs: { "data-testid": "issue-detail-back-btn", "aria-label": "Back to issues" },
                  onClick: IssuesInboxPaneMessage.ClickedBackToInbox(),
                  children: Icon(h, { name: "arrow-left", size: 14 })
                }),
                Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  children: trackerDisplayLabel(selectedIssue.tracker)
                }),
                h.span.class("font-mono text-xs text-tertiary").children(
                  `${selectedIssue.scope} · ${selectedIssue.displayKey}`
                ),
                Badge(h, {
                  color: selectedIssue.state.category === "closed" ? "secondary" : "info",
                  variant: "soft",
                  size: "sm",
                  children: selectedIssue.state.name
                })
              ),
              h.div.class("flex flex-wrap items-center gap-2").children(
                selectedIssue.states.length > 0
                  ? Select(h, {
                      key: `issue-transition-${selectedIssue.key}`,
                      props: {
                        value: selectedIssue.state.name,
                        items: selectedIssue.states.map((s) => ({
                          value: s.name,
                          label: s.name
                        })),
                        size: "xs",
                        disabled: Boolean(busy),
                        testId: "issue-transition-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          IssuesInboxPaneMessage.PickedTransitionState({ state: value })
                      }
                    })
                  : null,
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: Boolean(busy),
                  attrs: { "data-testid": "issue-detail-work-btn" },
                  onClick: IssuesInboxPaneMessage.ClickedWorkOnIssue({
                    tracker: selectedIssue.tracker,
                    scope: selectedIssue.scope,
                    key: selectedIssue.key,
                    displayKey: selectedIssue.displayKey,
                    title: selectedIssue.title,
                    url: selectedIssue.url,
                    body: selectedIssue.body
                  }),
                  children: "Work on issue"
                })
              )
            ),
            h.div.class("space-y-1").children(
              h.h2.class("text-base font-semibold text-primary").children(selectedIssue.title),
              h.div.class("flex flex-wrap items-center gap-2 text-xs text-tertiary").children(
                selectedIssue.author
                  ? h.span(`Opened by ${selectedIssue.author.login}`)
                  : null,
                selectedIssue.labels.length > 0
                  ? h.div.class("flex flex-wrap gap-1").children(
                      ...selectedIssue.labels.map((l) =>
                        Badge(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          children: l.name
                        }).key(`id-lbl-${l.name}`)
                      )
                    )
                  : null,
                selectedIssue.url
                  ? h.a
                      .class("inline-flex items-center gap-1 text-secondary hover:text-primary")
                      .attrs({ href: selectedIssue.url, target: "_blank", rel: "noopener noreferrer" })
                      .children(
                        h.span(`Open in ${trackerDisplayLabel(selectedIssue.tracker)}`),
                        Icon(h, { name: "external-link", size: 11 })
                      )
                  : null
              )
            )
          ),

          error ? Alert(h, { color: "danger", variant: "soft", description: error }) : null,

          // Bidirectional Linked Threads
          h.div.class("rounded-lg border border-subtle bg-surface-secondary p-3 space-y-2").children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.span.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children(
                `Linked threads (${selectedIssue.linkedThreads.length})`
              ),
              linkableOptions.length > 0
                ? h.div.class("flex items-center gap-1.5").children(
                    Select(h, {
                      key: `link-thread-select-${selectedIssue.key}`,
                      props: {
                        value: model.linkThreadId,
                        items: linkableOptions,
                        placeholder: "Link thread...",
                        size: "xs",
                        testId: "issue-link-thread-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          IssuesInboxPaneMessage.PickedLinkThread({ conversationId: value })
                      }
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: !model.linkThreadId || Boolean(busy),
                      attrs: { "data-testid": "issue-link-thread-btn" },
                      onClick: IssuesInboxPaneMessage.ClickedLinkSelectedThread(),
                      children: "Link"
                    })
                  )
                : null
            ),
            selectedIssue.linkedThreads.length === 0
              ? h.p.class("text-xs text-tertiary").children(
                  'No project threads linked yet. Click "Work on issue" to spawn and link a thread automatically.'
                )
              : h.div.class("flex flex-wrap gap-1.5").children(
                  ...selectedIssue.linkedThreads.map((lt) =>
                    h.div
                      .key(`lt-${lt.conversationId}`)
                      .class("inline-flex items-center gap-1 rounded-md border border-default bg-surface px-2 py-1 text-xs")
                      .children(
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: { "data-testid": `linked-thread-open-${lt.conversationId}` },
                          onClick: IssuesInboxPaneMessage.ClickedOpenThread({
                            conversationId: lt.conversationId
                          }),
                          children: lt.title
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          uniform: true,
                          attrs: { "aria-label": `Unlink ${lt.title}` },
                          onClick: IssuesInboxPaneMessage.ClickedUnlinkThread({
                            conversationId: lt.conversationId
                          }),
                          children: Icon(h, { name: "x", size: 11 })
                        })
                      )
                  )
                )
          ),

          // Linked PRs
          selectedIssue.linkedPullRequests.length > 0
            ? h.div.class("rounded-lg border border-subtle bg-surface-secondary p-3 space-y-1.5").children(
                h.span.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children(
                  "Linked pull requests"
                ),
                h.div.class("flex flex-wrap gap-1.5").children(
                  ...selectedIssue.linkedPullRequests.map((pr) =>
                    Button(h, {
                      key: `lpr-${pr.repoSlug}-${pr.number}`,
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      onClick: IssuesInboxPaneMessage.ClickedOpenPullRequest({
                        url: pr.url,
                        repoSlug: pr.repoSlug,
                        number: pr.number
                      }),
                      children: `${pr.provider === "gitlab" ? "!" : "#"}${pr.number} ${pr.title} (${pr.state})`
                    })
                  )
                )
              )
            : null,

          // Description
          h.div.class("rounded-lg border border-subtle bg-surface p-4 space-y-2").children(
            h.div.class("text-xs font-medium text-tertiary").children("Description"),
            selectedIssue.body.trim().length > 0
              ? MarkdownView(h, { content: selectedIssue.body, className: "text-sm" })
              : h.p.class("text-xs text-tertiary").children("No description provided.")
          ),

          // Comments & Activity
          h.div.class("space-y-2").children(
            h.div.class("text-xs font-medium text-tertiary").children(
              `Discussion (${selectedIssue.comments.length})`
            ),
            ...selectedIssue.comments.map((c) =>
              h.div
                .key(`ic-${c.id}`)
                .class("rounded-lg border border-subtle bg-surface p-3 space-y-1.5")
                .children(
                  h.div.class("flex items-center justify-between gap-2 text-xs").children(
                    h.div.class("flex items-center gap-2").children(
                      h.span.class("font-medium text-primary").children(c.author?.login ?? "User"),
                      c.internal
                        ? Badge(h, {
                            color: "warning",
                            variant: "soft",
                            size: "sm",
                            children: "Internal note"
                          })
                        : null
                    ),
                    h.span.class("text-[11px] text-tertiary").children(c.createdAt)
                  ),
                  MarkdownView(h, { content: c.body, className: "text-xs" })
                )
            ),
            ...selectedIssue.events.slice(-6).map((ev) =>
              h.div
                .key(`iev-${ev.id}`)
                .class("flex items-center justify-between gap-2 rounded border border-subtle bg-surface-secondary px-2.5 py-1.5 text-[11px] text-tertiary")
                .children(
                  h.span(`${ev.actor?.login ?? "System"} · ${ev.kind}${ev.detail ? `: ${ev.detail}` : ""}`),
                  h.span(ev.createdAt)
                )
            ),

            // Comment Composer
            h.div.class("rounded-lg border border-subtle bg-surface-secondary p-3 space-y-2").children(
              Textarea(h, {
                value: model.commentDraft,
                placeholder: "Add a comment...",
                rows: 3,
                size: "sm",
                attrs: { "data-testid": "issue-comment-input" },
                onInput: (value) => IssuesInboxPaneMessage.UpdatedCommentDraft({ value })
              }),
              h.div.class("flex items-center justify-between gap-2").children(
                selectedIssue.supportsInternalComments
                  ? Switch(h, {
                      checked: model.commentInternal,
                      label: "Internal note",
                      testId: "issue-comment-internal-switch",
                      onCheckedChange: (checked) =>
                        IssuesInboxPaneMessage.ToggledCommentInternal({ checked })
                    })
                  : h.span(),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  disabled: Boolean(busy) || model.commentDraft.trim().length === 0,
                  attrs: { "data-testid": "issue-comment-submit-btn" },
                  onClick: IssuesInboxPaneMessage.SubmittedComment(),
                  children: model.commentInternal ? "Post internal note" : "Comment"
                })
              )
            )
          )
        )
    }

    // ---- Inbox List View ----
    const needle = model.searchQuery.trim().toLowerCase()
    const visibleIssues = issues.filter((issue) => {
      if (model.trackerFilter !== "all" && issue.tracker !== model.trackerFilter) {
        return false
      }
      if (model.stateFilter !== "all" && issue.state.category !== model.stateFilter) {
        return false
      }
      if (needle.length > 0) {
        const hay = `${issue.displayKey} ${issue.title} ${issue.scope} ${issue.labels.map((l) => l.name).join(" ")}`.toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })

    const trackerFilterButtons: ReadonlyArray<{ readonly value: IssueTrackerFilterValue; readonly label: string }> = [
      { value: "all", label: "All" },
      { value: "github", label: "GitHub" },
      { value: "gitlab", label: "GitLab" },
      { value: "linear", label: "Linear" },
      { value: "jira", label: "Jira" }
    ]

    return h.div
      .class("min-w-0 w-full space-y-3")
      .attrs({ "data-testid": "issues-inbox-pane" })
      .children(
        // Filter + Action bar
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex flex-wrap items-center gap-1.5").children(
            ...trackerFilterButtons.map((btn) =>
              Button(h, {
                key: `flt-${btn.value}`,
                color: model.trackerFilter === btn.value ? "primary" : "secondary",
                variant: model.trackerFilter === btn.value ? "solid" : "outline",
                size: "xs",
                attrs: { "data-testid": `issues-filter-tracker-${btn.value}` },
                onClick: IssuesInboxPaneMessage.PickedTrackerFilter({ tracker: btn.value }),
                children: btn.label
              })
            )
          ),
          h.div.class("flex items-center gap-1.5").children(
            SegmentedControl(h, {
              size: "sm",
              ariaLabel: "Issue state filter",
              value: model.stateFilter,
              onChange: (value) =>
                IssuesInboxPaneMessage.PickedStateFilter({ state: toStateFilter(value) }),
              options: [
                { value: "open", label: "Open" },
                { value: "closed", label: "Closed" },
                { value: "all", label: "All" }
              ]
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              uniform: true,
              attrs: { "data-testid": "issues-refresh-btn", "aria-label": "Refresh issues" },
              onClick: IssuesInboxPaneMessage.ClickedRefresh(),
              children: Icon(h, { name: "refresh", size: 13 })
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "issues-new-toggle-btn" },
              onClick: IssuesInboxPaneMessage.ToggledCreateForm(),
              children: model.createOpen ? "Close" : "New issue"
            })
          )
        ),

        Input(h, {
          value: model.searchQuery,
          placeholder: "Search issues by key, title, or label...",
          size: "sm",
          startAdornment: Icon(h, { name: "search", size: 14 }),
          testId: "issues-search-input",
          onInput: (value) => IssuesInboxPaneMessage.UpdatedSearchQuery({ value })
        }),

        // Create issue collapsible card
        model.createOpen
          ? h.div
              .class("rounded-lg border border-strong bg-surface p-3 space-y-2.5")
              .attrs({ "data-testid": "issues-create-form" })
              .children(
                h.div.class("text-xs font-semibold text-primary").children("Create issue"),
                h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
                  Select(h, {
                    key: "create-issue-tracker-select",
                    props: {
                      value: model.createTracker,
                      items: [
                        { value: "github", label: "GitHub Issues" },
                        { value: "gitlab", label: "GitLab Issues" },
                        { value: "linear", label: "Linear" },
                        { value: "jira", label: "Jira Cloud" }
                      ],
                      size: "sm",
                      block: true,
                      testId: "issues-create-tracker-select"
                    },
                    onEmit: {
                      Picked: ({ value }) =>
                        IssuesInboxPaneMessage.PickedCreateTracker({
                          tracker: toTrackerKind(value)
                        })
                    }
                  }),
                  Input(h, {
                    value: model.createScope,
                    placeholder: "Scope (owner/repo, team key, or Jira project key)",
                    size: "sm",
                    testId: "issues-create-scope-input",
                    onInput: (value) => IssuesInboxPaneMessage.UpdatedCreateScope({ value })
                  })
                ),
                Input(h, {
                  value: model.createTitle,
                  placeholder: "Issue title",
                  size: "sm",
                  testId: "issues-create-title-input",
                  onInput: (value) => IssuesInboxPaneMessage.UpdatedCreateTitle({ value })
                }),
                Textarea(h, {
                  value: model.createBody,
                  placeholder: "Description (Markdown supported, converted to ADF for Jira)...",
                  rows: 3,
                  size: "sm",
                  attrs: { "data-testid": "issues-create-body-input" },
                  onInput: (value) => IssuesInboxPaneMessage.UpdatedCreateBody({ value })
                }),
                Input(h, {
                  value: model.createLabels,
                  placeholder: "Labels (comma-separated, optional)",
                  size: "sm",
                  testId: "issues-create-labels-input",
                  onInput: (value) => IssuesInboxPaneMessage.UpdatedCreateLabels({ value })
                }),
                h.div.class("flex justify-end gap-2").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    onClick: IssuesInboxPaneMessage.ToggledCreateForm(),
                    children: "Cancel"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    disabled: Boolean(busy) || model.createTitle.trim().length === 0,
                    attrs: { "data-testid": "issues-create-submit-btn" },
                    onClick: IssuesInboxPaneMessage.SubmittedCreateIssue(),
                    children: "Create issue"
                  })
                )
              )
          : null,

        error ? Alert(h, { color: "danger", variant: "soft", description: error }) : null,

        // Tracker configuration warnings (only if a configured tracker returned an error)
        ...(trackers ?? [])
          .filter((t) => t.configured && t.error)
          .map((t) =>
            Alert(h, {
              color: "warning",
              variant: "soft",
              title: `${trackerDisplayLabel(t.tracker)} (${t.scope || t.host})`,
              description: t.error ?? ""
            })
          ),

        loading
          ? h.div.class("flex items-center justify-center gap-2 py-8 text-xs text-secondary").children(
              LoadingIndicator(h, { size: 15 }),
              h.span("Loading issues...")
            )
          : visibleIssues.length === 0
            ? EmptyMessage(h, {
                icon: "inbox",
                title: "No issues found",
                description:
                  issues.length > 0
                    ? "Try adjusting your tracker, state, or search filters."
                    : "Connect GitHub, GitLab, Linear, or Jira in Connectors to triage issues here."
              })
            : h.div.class("space-y-2").children(
                ...visibleIssues.map((issue) =>
                  h.div
                    .key(`issue-${issue.tracker}-${issue.scope}-${issue.key}`)
                    .class("flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface p-3")
                    .attrs({ "data-testid": `issue-row-${issue.key}` })
                    .children(
                      h.div.class("min-w-0 flex-1 space-y-1").children(
                        h.div.class("flex flex-wrap items-center gap-1.5").children(
                          Badge(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            children: trackerDisplayLabel(issue.tracker)
                          }),
                          h.span.class("font-mono text-xs text-tertiary").children(issue.displayKey),
                          Badge(h, {
                            color: issue.state.category === "closed" ? "secondary" : "info",
                            variant: "soft",
                            size: "sm",
                            children: issue.state.name
                          }),
                          issue.linkedThreads.length > 0
                            ? Badge(h, {
                                color: "success",
                                variant: "soft",
                                size: "sm",
                                children: `${issue.linkedThreads.length} thread${issue.linkedThreads.length === 1 ? "" : "s"}`
                              })
                            : null
                        ),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          className: "px-0 font-medium text-primary hover:underline text-left",
                          attrs: { "data-testid": `issue-open-btn-${issue.key}` },
                          onClick: IssuesInboxPaneMessage.ClickedIssueRow({
                            tracker: issue.tracker,
                            scope: issue.scope,
                            key: issue.key
                          }),
                          children: issue.title
                        }),
                        h.div.class("flex flex-wrap items-center gap-1.5 text-[11px] text-tertiary").children(
                          h.span.class("font-mono").children(issue.scope),
                          ...issue.labels.map((l) =>
                            Badge(h, {
                              color: "secondary",
                              variant: "soft",
                              size: "sm",
                              children: l.name
                            }).key(`il-${issue.key}-${l.name}`)
                          )
                        )
                      ),
                      h.div.class("flex items-center gap-1.5 shrink-0").children(
                        Button(h, {
                          color: "primary",
                          variant: "outline",
                          size: "xs",
                          disabled: Boolean(busy),
                          attrs: { "data-testid": `issue-work-btn-${issue.key}` },
                          onClick: IssuesInboxPaneMessage.ClickedWorkOnIssue({
                            tracker: issue.tracker,
                            scope: issue.scope,
                            key: issue.key,
                            displayKey: issue.displayKey,
                            title: issue.title,
                            url: issue.url,
                            body: ""
                          }),
                          children: "Work on issue"
                        })
                      )
                    )
                )
              )
      )
  }
})
