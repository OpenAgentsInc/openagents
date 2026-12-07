import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  InlineReviewCommentInput,
  PendingReviewDraftComment,
  PullRequestDetail,
  PullRequestDiffSide,
  PullRequestMergeMethod,
  PullRequestReviewGuideResult,
  PullRequestReviewVerdict,
  SourceControlProviderKind,
  type PullRequestCheck,
  type PullRequestDiffFile,
  type PullRequestReviewThread,
  type ReviewGuideAttentionKind,
  type ReviewGuideExcerpt
} from "@openagentsinc/shared/source-control.ts"
import { Alert } from "./Alert.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { Checkbox } from "./Checkbox.ts"
import { parseUnifiedDiffLines } from "./DiffView.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Icon } from "./Icon.ts"
import { LoadingIndicator } from "./Indicator.ts"
import { Input } from "./Input.ts"
import { MarkdownView } from "./Markdown.ts"
import { ControlledPopover } from "./Popover.ts"
import { Select } from "./Select.ts"
import { Switch } from "./Switch.ts"
import { Tabs } from "./Tabs.ts"
import { Textarea } from "./Textarea.ts"

export const PullRequestReviewTab = Schema.Literals([
  "summary",
  "timeline",
  "code",
  "guide"
])
export type PullRequestReviewTab = typeof PullRequestReviewTab.Type

export const ReviewGuideModelOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  provider: Schema.String,
  model: Schema.String
})
export type ReviewGuideModelOption = typeof ReviewGuideModelOption.Type

export const PullRequestReviewPaneProps = Schema.Struct({
  detail: PullRequestDetail,
  reviewGuide: Schema.optional(Schema.NullOr(PullRequestReviewGuideResult)),
  loadingGuide: Schema.optional(Schema.Boolean),
  submitting: Schema.optional(Schema.Boolean),
  availableReviewers: Schema.optional(Schema.Array(Schema.String)),
  availableLabels: Schema.optional(Schema.Array(Schema.String)),
  availableModels: Schema.optional(Schema.Array(ReviewGuideModelOption)),
  initialTab: Schema.optional(PullRequestReviewTab),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type PullRequestReviewPaneProps = typeof PullRequestReviewPaneProps.Type

const ActiveInlineComposerSchema = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  side: PullRequestDiffSide
})

const PullRequestReviewPaneModel = Schema.Struct({
  activeTab: PullRequestReviewTab,
  // Popovers
  checksPopoverOpen: Schema.Boolean,
  reviewersPopoverOpen: Schema.Boolean,
  labelsPopoverOpen: Schema.Boolean,
  reviewerSearch: Schema.String,
  reviewerCustom: Schema.String,
  selectedReviewers: Schema.NullOr(Schema.Array(Schema.String)),
  labelSearch: Schema.String,
  labelCustom: Schema.String,
  selectedLabels: Schema.NullOr(Schema.Array(Schema.String)),
  // Summary conversation comment
  topCommentDraft: Schema.String,
  // Timeline
  timelineNewestFirst: Schema.Boolean,
  // Code tab
  hideTestFiles: Schema.Boolean,
  collapsedPaths: Schema.Array(Schema.String),
  focusedPath: Schema.NullOr(Schema.String),
  activeInlineComposer: Schema.NullOr(ActiveInlineComposerSchema),
  inlineDraftBody: Schema.String,
  pendingComments: Schema.Array(PendingReviewDraftComment),
  reviewFormOpen: Schema.Boolean,
  reviewVerdict: PullRequestReviewVerdict,
  reviewSummaryDraft: Schema.String,
  threadReplyDrafts: Schema.Record(Schema.String, Schema.String),
  // Guide tab
  guideStopIndex: Schema.Number,
  seenGuideStops: Schema.Array(Schema.Number),
  guideModelId: Schema.NullOr(Schema.String),
  guideInstructions: Schema.String
})

const PullRequestReviewPaneMessage = UiSchema.TaggedEnum({
  SelectedTab: { tab: PullRequestReviewTab },
  ClickedBack: {},
  ClickedWorkOnPr: {},
  ClickedMergePr: { mergeMethod: PullRequestMergeMethod },
  // Popovers
  ToggledChecksPopover: { open: Schema.Boolean },
  ToggledReviewersPopover: { open: Schema.Boolean },
  UpdatedReviewerSearch: { value: Schema.String },
  UpdatedReviewerCustom: { value: Schema.String },
  ToggledReviewerLogin: { login: Schema.String, checked: Schema.Boolean },
  AddedCustomReviewer: {},
  AppliedReviewers: {},
  ToggledLabelsPopover: { open: Schema.Boolean },
  UpdatedLabelSearch: { value: Schema.String },
  UpdatedLabelCustom: { value: Schema.String },
  ToggledLabelName: { name: Schema.String, checked: Schema.Boolean },
  AddedCustomLabel: {},
  AppliedLabels: {},
  // Summary
  UpdatedTopComment: { value: Schema.String },
  SubmittedTopComment: {},
  // Timeline
  ToggledTimelineSort: {},
  JumpedToCodeFile: { path: Schema.String },
  // Code
  ToggledHideTestFiles: { checked: Schema.Boolean },
  ToggledFileCollapsed: { path: Schema.String },
  ExpandedAllFiles: {},
  CollapsedAllFiles: {},
  OpenedInlineComposer: { path: Schema.String, line: Schema.Number, side: PullRequestDiffSide },
  ClosedInlineComposer: {},
  UpdatedInlineDraft: { value: Schema.String },
  StagedInlineComment: {},
  RemovedPendingComment: { id: Schema.String },
  ToggledReviewForm: {},
  PickedReviewVerdict: { verdict: PullRequestReviewVerdict },
  UpdatedReviewSummary: { value: Schema.String },
  SubmittedDraftReview: {},
  UpdatedThreadReply: { threadId: Schema.String, value: Schema.String },
  SubmittedThreadReply: { threadId: Schema.String },
  ClickedResolveThread: { threadId: Schema.String, resolved: Schema.Boolean },
  // Guide
  SelectedGuideStop: { index: Schema.Number },
  PickedGuideModel: { id: Schema.String },
  UpdatedGuideInstructions: { value: Schema.String },
  ClickedGenerateGuide: {},
  ClickedGuideQuestion: { stopTitle: Schema.String, question: Schema.String }
})

export const PullRequestReviewPaneEvents = UiSchema.TaggedEnum({
  RequestedBack: {},
  RequestedWorkOnPr: {
    provider: SourceControlProviderKind,
    repoSlug: Schema.String,
    prNumber: Schema.Number,
    branchName: Schema.String
  },
  RequestedMergePr: { mergeMethod: PullRequestMergeMethod },
  SubmittedComment: { body: Schema.String },
  SubmittedReview: {
    verdict: PullRequestReviewVerdict,
    body: Schema.String,
    comments: Schema.Array(InlineReviewCommentInput)
  },
  RepliedReviewThread: { threadId: Schema.String, body: Schema.String },
  ToggledResolveThread: { threadId: Schema.String, resolved: Schema.Boolean },
  UpdatedReviewers: { add: Schema.Array(Schema.String), remove: Schema.Array(Schema.String) },
  UpdatedLabels: { labels: Schema.Array(Schema.String) },
  RequestedGenerateGuide: {
    providerAccountId: Schema.optional(Schema.String),
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String)
  },
  AskedAboutGuideStop: { stopTitle: Schema.String, question: Schema.String }
})
export type PullRequestReviewPaneEvents = typeof PullRequestReviewPaneEvents.Type

const isTestPath = (path: string): boolean =>
  /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path)

const isFailedCheck = (c: PullRequestCheck): boolean =>
  c.status === "failure" || c.status === "timed_out" || c.status === "action_required"

const isPendingCheck = (c: PullRequestCheck): boolean =>
  c.status === "queued" || c.status === "in_progress"

const checkBadgeColor = (status: PullRequestCheck["status"]): "success" | "danger" | "warning" | "secondary" => {
  if (status === "success") return "success"
  if (status === "failure" || status === "timed_out" || status === "action_required") return "danger"
  if (status === "queued" || status === "in_progress") return "warning"
  return "secondary"
}

const attentionLabel = (kind: ReviewGuideAttentionKind): string => {
  switch (kind) {
    case "risk":
      return "Look closely · Risk"
    case "tradeoff":
      return "Look closely · Tradeoff"
    case "contract":
      return "Look closely · Contract"
    case "product":
      return "Look closely · Product"
    case "accessibility":
      return "Look closely · Accessibility"
  }
}

const attentionAlertColor = (kind: ReviewGuideAttentionKind): "danger" | "warning" | "info" => {
  if (kind === "risk") return "danger"
  if (kind === "contract" || kind === "tradeoff") return "warning"
  return "info"
}

const extractExcerptLines = (
  files: ReadonlyArray<PullRequestDiffFile>,
  excerpt: ReviewGuideExcerpt
): ReadonlyArray<{ readonly kind: string; readonly lineNum: number | null; readonly text: string }> => {
  const file = files.find((f) => f.path === excerpt.path)
  if (!file) return []
  const parsed = parseUnifiedDiffLines(file.patch)
  const matched: Array<{ readonly kind: string; readonly lineNum: number | null; readonly text: string }> = []
  for (const line of parsed) {
    const n = excerpt.side === "old" ? line.oldNum : line.newNum
    if (n !== null && n >= excerpt.start && n <= excerpt.end) {
      matched.push({ kind: line.kind, lineNum: n, text: line.text })
    }
  }
  return matched
}

const toReviewTab = (raw: string): PullRequestReviewTab =>
  raw === "timeline" || raw === "code" || raw === "guide" ? raw : "summary"

const prStatusBadgeColor = (
  status: PullRequestDetail["status"]
): "success" | "info" | "secondary" | "warning" => {
  if (status === "merged" || status === "approved") return "success"
  if (status === "open") return "info"
  if (status === "draft") return "warning"
  return "secondary"
}

export const PullRequestReviewPane = Html.component({
  name: "PullRequestReviewPane",
  props: PullRequestReviewPaneProps,
  model: PullRequestReviewPaneModel,
  message: PullRequestReviewPaneMessage,
  events: PullRequestReviewPaneEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    activeTab: props.initialTab ?? "summary",
    checksPopoverOpen: false,
    reviewersPopoverOpen: false,
    labelsPopoverOpen: false,
    reviewerSearch: "",
    reviewerCustom: "",
    selectedReviewers: null,
    labelSearch: "",
    labelCustom: "",
    selectedLabels: null,
    topCommentDraft: "",
    timelineNewestFirst: false,
    hideTestFiles: false,
    collapsedPaths: [],
    focusedPath: null,
    activeInlineComposer: null,
    inlineDraftBody: "",
    pendingComments: [],
    reviewFormOpen: false,
    reviewVerdict: "comment" as const,
    reviewSummaryDraft: "",
    threadReplyDrafts: {},
    guideStopIndex: 0,
    seenGuideStops: [0],
    guideModelId: props.availableModels?.[0]?.id ?? null,
    guideInstructions: ""
  }),

  update: {
    SelectedTab: ($, { tab }) => $.evolve({ activeTab: tab }),
    ClickedBack: ($) => $.emit(PullRequestReviewPaneEvents.RequestedBack()),
    ClickedWorkOnPr: ($) =>
      $.emit(
        PullRequestReviewPaneEvents.RequestedWorkOnPr({
          provider: $.props.detail.provider,
          repoSlug: $.props.detail.repoSlug,
          prNumber: $.props.detail.prNumber,
          branchName: $.props.detail.headBranch
        })
      ),
    ClickedMergePr: ($, { mergeMethod }) =>
      $.emit(PullRequestReviewPaneEvents.RequestedMergePr({ mergeMethod })),

    // Checks Popover
    ToggledChecksPopover: ($, { open }) =>
      $.evolve({
        checksPopoverOpen: open,
        ...(open ? { reviewersPopoverOpen: false, labelsPopoverOpen: false } : {})
      }),

    // Reviewers Popover
    ToggledReviewersPopover: ($, { open }) =>
      $.evolve({
        reviewersPopoverOpen: open,
        ...(open
          ? {
              checksPopoverOpen: false,
              labelsPopoverOpen: false,
              selectedReviewers: $.props.detail.reviewers.map((r) => r.login)
            }
          : {})
      }),
    UpdatedReviewerSearch: ($, { value }) => $.evolve({ reviewerSearch: value }),
    UpdatedReviewerCustom: ($, { value }) => $.evolve({ reviewerCustom: value }),
    ToggledReviewerLogin: ($, { login, checked }) => {
      const current = new Set(
        $.model.selectedReviewers ?? $.props.detail.reviewers.map((r) => r.login)
      )
      if (checked) current.add(login)
      else current.delete(login)
      return $.evolve({ selectedReviewers: [...current] })
    },
    AddedCustomReviewer: ($) => {
      const clean = $.model.reviewerCustom.trim().replace(/^@/, "")
      if (!clean) return $
      const current = new Set(
        $.model.selectedReviewers ?? $.props.detail.reviewers.map((r) => r.login)
      )
      current.add(clean)
      return $.evolve({ selectedReviewers: [...current], reviewerCustom: "" })
    },
    AppliedReviewers: ($) => {
      const original = new Set($.props.detail.reviewers.map((r) => r.login))
      const next = new Set($.model.selectedReviewers ?? [...original])
      const add = [...next].filter((login) => !original.has(login))
      const remove = [...original].filter((login) => !next.has(login))
      return $.evolve({ reviewersPopoverOpen: false, selectedReviewers: null }).emit(
        PullRequestReviewPaneEvents.UpdatedReviewers({ add, remove })
      )
    },

    // Labels Popover
    ToggledLabelsPopover: ($, { open }) =>
      $.evolve({
        labelsPopoverOpen: open,
        ...(open
          ? {
              checksPopoverOpen: false,
              reviewersPopoverOpen: false,
              selectedLabels: $.props.detail.labels.map((l) => l.name)
            }
          : {})
      }),
    UpdatedLabelSearch: ($, { value }) => $.evolve({ labelSearch: value }),
    UpdatedLabelCustom: ($, { value }) => $.evolve({ labelCustom: value }),
    ToggledLabelName: ($, { name, checked }) => {
      const current = new Set(
        $.model.selectedLabels ?? $.props.detail.labels.map((l) => l.name)
      )
      if (checked) current.add(name)
      else current.delete(name)
      return $.evolve({ selectedLabels: [...current] })
    },
    AddedCustomLabel: ($) => {
      const clean = $.model.labelCustom.trim()
      if (!clean) return $
      const current = new Set(
        $.model.selectedLabels ?? $.props.detail.labels.map((l) => l.name)
      )
      current.add(clean)
      return $.evolve({ selectedLabels: [...current], labelCustom: "" })
    },
    AppliedLabels: ($) => {
      const next = $.model.selectedLabels ?? $.props.detail.labels.map((l) => l.name)
      return $.evolve({ labelsPopoverOpen: false, selectedLabels: null }).emit(
        PullRequestReviewPaneEvents.UpdatedLabels({ labels: [...next] })
      )
    },

    // Summary Comment
    UpdatedTopComment: ($, { value }) => $.evolve({ topCommentDraft: value }),
    SubmittedTopComment: ($) => {
      const body = $.model.topCommentDraft.trim()
      if (!body) return $
      return $.evolve({ topCommentDraft: "" }).emit(
        PullRequestReviewPaneEvents.SubmittedComment({ body })
      )
    },

    // Timeline
    ToggledTimelineSort: ($) =>
      $.evolve({ timelineNewestFirst: !$.model.timelineNewestFirst }),
    JumpedToCodeFile: ($, { path }) =>
      $.evolve({
        activeTab: "code" as const,
        focusedPath: path,
        collapsedPaths: $.model.collapsedPaths.filter((p) => p !== path)
      }),

    // Code
    ToggledHideTestFiles: ($, { checked }) => $.evolve({ hideTestFiles: checked }),
    ToggledFileCollapsed: ($, { path }) => {
      const exists = $.model.collapsedPaths.includes(path)
      return $.evolve({
        collapsedPaths: exists
          ? $.model.collapsedPaths.filter((p) => p !== path)
          : [...$.model.collapsedPaths, path]
      })
    },
    ExpandedAllFiles: ($) => $.evolve({ collapsedPaths: [] }),
    CollapsedAllFiles: ($) =>
      $.evolve({ collapsedPaths: $.props.detail.files.map((f) => f.path) }),
    OpenedInlineComposer: ($, { path, line, side }) =>
      $.evolve({
        activeInlineComposer: { path, line, side },
        inlineDraftBody: ""
      }),
    ClosedInlineComposer: ($) =>
      $.evolve({ activeInlineComposer: null, inlineDraftBody: "" }),
    UpdatedInlineDraft: ($, { value }) => $.evolve({ inlineDraftBody: value }),
    StagedInlineComment: ($) => {
      const target = $.model.activeInlineComposer
      const body = $.model.inlineDraftBody.trim()
      if (!target || !body) return $
      const id = `draft-${target.path}-${target.side}-${target.line}-${$.model.pendingComments.length + 1}`
      return $.evolve({
        pendingComments: [
          ...$.model.pendingComments,
          { id, path: target.path, line: target.line, side: target.side, body }
        ],
        activeInlineComposer: null,
        inlineDraftBody: "",
        reviewFormOpen: true
      })
    },
    RemovedPendingComment: ($, { id }) =>
      $.evolve({
        pendingComments: $.model.pendingComments.filter((c) => c.id !== id)
      }),
    ToggledReviewForm: ($) => $.evolve({ reviewFormOpen: !$.model.reviewFormOpen }),
    PickedReviewVerdict: ($, { verdict }) => $.evolve({ reviewVerdict: verdict }),
    UpdatedReviewSummary: ($, { value }) => $.evolve({ reviewSummaryDraft: value }),
    SubmittedDraftReview: ($) => {
      const body = $.model.reviewSummaryDraft.trim()
      const comments = $.model.pendingComments.map((c) => ({
        path: c.path,
        line: c.line,
        side: c.side,
        body: c.body
      }))
      if ($.model.reviewVerdict === "comment" && body.length === 0 && comments.length === 0) {
        return $
      }
      return $.evolve({
        pendingComments: [],
        reviewSummaryDraft: "",
        reviewFormOpen: false
      }).emit(
        PullRequestReviewPaneEvents.SubmittedReview({
          verdict: $.model.reviewVerdict,
          body,
          comments
        })
      )
    },
    UpdatedThreadReply: ($, { threadId, value }) =>
      $.evolve({
        threadReplyDrafts: { ...$.model.threadReplyDrafts, [threadId]: value }
      }),
    SubmittedThreadReply: ($, { threadId }) => {
      const body = ($.model.threadReplyDrafts[threadId] ?? "").trim()
      if (!body) return $
      const nextDrafts = { ...$.model.threadReplyDrafts }
      delete nextDrafts[threadId]
      return $.evolve({ threadReplyDrafts: nextDrafts }).emit(
        PullRequestReviewPaneEvents.RepliedReviewThread({ threadId, body })
      )
    },
    ClickedResolveThread: ($, { threadId, resolved }) =>
      $.emit(PullRequestReviewPaneEvents.ToggledResolveThread({ threadId, resolved })),

    // Guide
    SelectedGuideStop: ($, { index }) => {
      const seen = $.model.seenGuideStops.includes(index)
        ? $.model.seenGuideStops
        : [...$.model.seenGuideStops, index]
      return $.evolve({ guideStopIndex: index, seenGuideStops: seen })
    },
    PickedGuideModel: ($, { id }) => $.evolve({ guideModelId: id }),
    UpdatedGuideInstructions: ($, { value }) => $.evolve({ guideInstructions: value }),
    ClickedGenerateGuide: ($) => {
      const chosen = $.props.availableModels?.find((m) => m.id === $.model.guideModelId)
      const instructions = $.model.guideInstructions.trim()
      return $.evolve({ guideStopIndex: 0, seenGuideStops: [0] }).emit(
        PullRequestReviewPaneEvents.RequestedGenerateGuide({
          ...(chosen ? { providerAccountId: chosen.id, provider: chosen.provider, model: chosen.model } : {}),
          ...(instructions.length > 0 ? { instructions } : {})
        })
      )
    },
    ClickedGuideQuestion: ($, { stopTitle, question }) =>
      $.emit(PullRequestReviewPaneEvents.AskedAboutGuideStop({ stopTitle, question }))
  },

  view: (h, model) => {
    const { detail, reviewGuide, loadingGuide, submitting, error } = h.props
    const refPrefix = detail.provider === "gitlab" ? "!" : "#"
    const forgeLabel = detail.provider === "gitlab" ? "GitLab" : "GitHub"

    const failedChecks = detail.checks.filter(isFailedCheck)
    const pendingChecks = detail.checks.filter(isPendingCheck)
    const passedChecks = detail.checks.filter(
      (c) => !isFailedCheck(c) && !isPendingCheck(c)
    )
    const checksTriggerLabel =
      detail.checks.length === 0
        ? "Checks (0)"
        : failedChecks.length > 0
          ? `Checks (${failedChecks.length} failed)`
          : pendingChecks.length > 0
            ? `Checks (${pendingChecks.length} running)`
            : `Checks (${passedChecks.length} passed)`

    const allReviewerCandidates = Array.from(
      new Set([
        ...detail.reviewers.map((r) => r.login),
        ...(h.props.availableReviewers ?? []),
        ...(model.selectedReviewers ?? [])
      ])
    ).filter((login) =>
      model.reviewerSearch.trim().length === 0 ||
      login.toLowerCase().includes(model.reviewerSearch.trim().toLowerCase())
    )
    const currentReviewerSet = new Set(
      model.selectedReviewers ?? detail.reviewers.map((r) => r.login)
    )

    const allLabelCandidates = Array.from(
      new Set([
        ...detail.labels.map((l) => l.name),
        ...(h.props.availableLabels ?? []),
        ...(model.selectedLabels ?? [])
      ])
    ).filter((name) =>
      model.labelSearch.trim().length === 0 ||
      name.toLowerCase().includes(model.labelSearch.trim().toLowerCase())
    )
    const currentLabelSet = new Set(
      model.selectedLabels ?? detail.labels.map((l) => l.name)
    )

    const renderReviewThreadCard = (thread: PullRequestReviewThread) => {
      const replyValue = model.threadReplyDrafts[thread.id] ?? ""
      return h.div
        .key(`thread-${thread.id}`)
        .class("my-2 rounded-lg border border-default bg-surface p-3 space-y-2")
        .attrs({ "data-testid": `pr-review-thread-${thread.id}` })
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.div.class("flex items-center gap-2 text-xs").children(
              Badge(h, {
                color: thread.isResolved ? "secondary" : "warning",
                variant: "soft",
                size: "sm",
                children: thread.isResolved ? "Resolved" : "Open thread"
              }),
              thread.line !== null
                ? h.span.class("font-mono text-tertiary").children(`L${thread.line}`)
                : null,
              thread.isOutdated
                ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: "Outdated" })
                : null
            ),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "2xs",
              disabled: Boolean(submitting),
              attrs: { "data-testid": `review-thread-resolve-${thread.id}` },
              onClick: PullRequestReviewPaneMessage.ClickedResolveThread({
                threadId: thread.id,
                resolved: !thread.isResolved
              }),
              children: thread.isResolved ? "Unresolve" : "Resolve"
            })
          ),
          ...thread.comments.map((c) =>
            h.div
              .key(`tc-${c.id}`)
              .class("rounded-md border border-subtle bg-surface-secondary px-2.5 py-2 space-y-1")
              .children(
                h.div.class("flex items-center justify-between gap-2 text-[11px] text-tertiary").children(
                  h.span.class("font-medium text-primary").children(c.author?.login ?? "Reviewer"),
                  h.span(c.createdAt)
                ),
                MarkdownView(h, { content: c.body, className: "text-xs" })
              )
          ),
          h.div.class("flex items-center gap-2 pt-1").children(
            Input(h, {
              value: replyValue,
              placeholder: "Reply to thread...",
              size: "sm",
              testId: `review-thread-reply-input-${thread.id}`,
              className: "flex-1",
              onInput: (value) =>
                PullRequestReviewPaneMessage.UpdatedThreadReply({ threadId: thread.id, value })
            }),
            Button(h, {
              color: "primary",
              variant: "soft",
              size: "sm",
              disabled: Boolean(submitting) || replyValue.trim().length === 0,
              attrs: { "data-testid": `review-thread-reply-submit-${thread.id}` },
              onClick: PullRequestReviewPaneMessage.SubmittedThreadReply({ threadId: thread.id }),
              children: "Reply"
            })
          )
        )
    }

    const renderSummaryTab = () =>
      h.div.class("space-y-4 pt-3").attrs({ "data-testid": "pr-summary-panel" }).children(
        // Metadata strip
        h.div.class("grid grid-cols-1 gap-3 rounded-lg border border-subtle bg-surface-secondary p-3 md:grid-cols-3").children(
          h.div.class("space-y-1").children(
            h.div.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children("Reviewers"),
            h.div.class("flex flex-wrap gap-1").children(
              ...(detail.reviewers.length > 0
                ? detail.reviewers.map((r) =>
                    Badge(h, {
                      color: detail.approvedByLogins.includes(r.login)
                        ? "success"
                        : detail.changesRequestedByLogins.includes(r.login)
                          ? "danger"
                          : "secondary",
                      variant: "soft",
                      size: "sm",
                      children: r.login
                    }).key(`rev-${r.login}`)
                  )
                : [h.span.class("text-xs text-tertiary").children("None assigned")])
            )
          ),
          h.div.class("space-y-1").children(
            h.div.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children("Labels"),
            h.div.class("flex flex-wrap gap-1").children(
              ...(detail.labels.length > 0
                ? detail.labels.map((l) =>
                    Badge(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      children: l.name
                    }).key(`lbl-${l.name}`)
                  )
                : [h.span.class("text-xs text-tertiary").children("No labels")])
            )
          ),
          h.div.class("space-y-1").children(
            h.div.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children("Checks"),
            h.div.class("flex flex-wrap items-center gap-1.5 text-xs text-secondary").children(
              Badge(h, { color: "success", variant: "soft", size: "sm", children: `${detail.ciPassed} passed` }),
              detail.ciInProgress > 0
                ? Badge(h, { color: "warning", variant: "soft", size: "sm", children: `${detail.ciInProgress} running` })
                : null,
              detail.ciFailed > 0
                ? Badge(h, { color: "danger", variant: "soft", size: "sm", children: `${detail.ciFailed} failed` })
                : null
            )
          )
        ),
        // Description
        h.div.class("rounded-lg border border-subtle bg-surface p-4 space-y-2").children(
          h.div.class("text-xs font-medium text-tertiary").children("Description"),
          detail.body.trim().length > 0
            ? MarkdownView(h, { content: detail.body, className: "text-sm" })
            : h.p.class("text-xs text-tertiary").children("No pull request description provided.")
        ),
        // Conversation comments
        h.div.class("space-y-2").children(
          h.div.class("text-xs font-medium text-tertiary").children(
            `Conversation (${detail.comments.length})`
          ),
          ...(detail.comments.length === 0
            ? [h.p.class("text-xs text-tertiary").children("No conversation comments yet.")]
            : detail.comments.map((c) =>
                h.div
                  .key(`comment-${c.id}`)
                  .class("rounded-lg border border-subtle bg-surface p-3 space-y-1.5")
                  .children(
                    h.div.class("flex items-center justify-between gap-2 text-xs").children(
                      h.div.class("flex items-center gap-2").children(
                        h.span.class("font-medium text-primary").children(c.author?.login ?? "User"),
                        c.reviewState
                          ? Badge(h, {
                              color: c.reviewState === "APPROVED" ? "success" : c.reviewState === "CHANGES_REQUESTED" ? "danger" : "secondary",
                              variant: "soft",
                              size: "sm",
                              children: c.reviewState.toLowerCase().replace(/_/g, " ")
                            })
                          : null
                      ),
                      h.span.class("text-[11px] text-tertiary").children(c.createdAt)
                    ),
                    MarkdownView(h, { content: c.body, className: "text-xs" })
                  )
              )),
          // Add comment composer
          h.div.class("rounded-lg border border-subtle bg-surface-secondary p-3 space-y-2").children(
            Textarea(h, {
              value: model.topCommentDraft,
              placeholder: "Leave a comment on this pull request...",
              rows: 3,
              size: "sm",
              attrs: { "data-testid": "pr-comment-input" },
              onInput: (value) => PullRequestReviewPaneMessage.UpdatedTopComment({ value })
            }),
            h.div.class("flex justify-end").children(
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                disabled: Boolean(submitting) || model.topCommentDraft.trim().length === 0,
                attrs: { "data-testid": "pr-comment-submit-btn" },
                onClick: PullRequestReviewPaneMessage.SubmittedTopComment(),
                children: "Comment"
              })
            )
          )
        )
      )

    const renderTimelineTab = () => {
      type TimelineItem =
        | { readonly kind: "lifecycle"; readonly id: string; readonly at: string; readonly label: string }
        | { readonly kind: "commit"; readonly id: string; readonly at: string; readonly oid: string; readonly message: string; readonly author: string }
        | { readonly kind: "comment"; readonly id: string; readonly at: string; readonly author: string; readonly body: string; readonly state?: string | undefined }
        | { readonly kind: "thread"; readonly id: string; readonly at: string; readonly thread: PullRequestReviewThread }

      const items: Array<TimelineItem> = [
        {
          kind: "lifecycle",
          id: "opened",
          at: detail.createdAt,
          label: `${detail.author?.login ?? "Author"} opened ${refPrefix}${detail.prNumber} (${detail.headBranch} → ${detail.baseBranch})`
        },
        ...detail.commits.map((c) => ({
          kind: "commit" as const,
          id: `commit-${c.oid}`,
          at: c.committedAt,
          oid: c.oid,
          message: c.message,
          author: c.author?.login ?? c.author?.name ?? "committer"
        })),
        ...detail.comments.map((c) => ({
          kind: "comment" as const,
          id: `tl-comment-${c.id}`,
          at: c.createdAt,
          author: c.author?.login ?? "reviewer",
          body: c.body,
          ...(c.reviewState ? { state: c.reviewState } : {})
        })),
        ...detail.reviewThreads.map((t) => ({
          kind: "thread" as const,
          id: `tl-thread-${t.id}`,
          at: t.comments[0]?.createdAt ?? detail.updatedAt,
          thread: t
        }))
      ]
      if (detail.mergedAt) {
        items.push({ kind: "lifecycle", id: "merged", at: detail.mergedAt, label: "Pull request merged" })
      } else if (detail.closedAt) {
        items.push({ kind: "lifecycle", id: "closed", at: detail.closedAt, label: "Pull request closed" })
      }
      items.sort((a, b) =>
        model.timelineNewestFirst ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)
      )

      return h.div.class("space-y-3 pt-3").attrs({ "data-testid": "pr-timeline-panel" }).children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.span.class("text-xs text-tertiary").children(`${items.length} timeline events`),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "pr-timeline-sort-btn" },
            onClick: PullRequestReviewPaneMessage.ToggledTimelineSort(),
            children: model.timelineNewestFirst ? "Newest first" : "Oldest first"
          })
        ),
        ...items.map((item) => {
          if (item.kind === "lifecycle") {
            return h.div
              .key(item.id)
              .class("flex items-center justify-between gap-2 rounded-md border border-subtle bg-surface-secondary px-3 py-2 text-xs")
              .children(
                h.div.class("flex items-center gap-2 text-primary").children(
                  Icon(h, { name: "git-branch", size: 13 }),
                  h.span(item.label)
                ),
                h.span.class("text-[11px] text-tertiary").children(item.at)
              )
          }
          if (item.kind === "commit") {
            return h.div
              .key(item.id)
              .class("flex items-center justify-between gap-2 rounded-md border border-subtle bg-surface px-3 py-2 text-xs")
              .children(
                h.div.class("min-w-0 flex items-center gap-2").children(
                  Badge(h, { color: "secondary", variant: "soft", size: "sm", className: "font-mono", children: item.oid.slice(0, 7) }),
                  h.span.class("truncate text-primary").children(item.message.split("\n")[0] ?? ""),
                  h.span.class("text-tertiary").children(item.author)
                ),
                h.span.class("shrink-0 text-[11px] text-tertiary").children(item.at)
              )
          }
          if (item.kind === "comment") {
            return h.div
              .key(item.id)
              .class("rounded-md border border-subtle bg-surface p-3 space-y-1")
              .children(
                h.div.class("flex items-center justify-between gap-2 text-xs").children(
                  h.div.class("flex items-center gap-2").children(
                    h.span.class("font-medium text-primary").children(item.author),
                    item.state
                      ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: item.state })
                      : null
                  ),
                  h.span.class("text-[11px] text-tertiary").children(item.at)
                ),
                MarkdownView(h, { content: item.body, className: "text-xs" })
              )
          }
          return h.div
            .key(item.id)
            .class("rounded-md border border-subtle bg-surface p-3 space-y-2")
            .children(
              h.div.class("flex items-center justify-between gap-2 text-xs").children(
                h.div.class("flex items-center gap-2").children(
                  h.span.class("font-mono text-primary").children(
                    `${item.thread.path}${item.thread.line !== null ? `:${item.thread.line}` : ""}`
                  ),
                  Badge(h, {
                    color: item.thread.isResolved ? "secondary" : "warning",
                    variant: "soft",
                    size: "sm",
                    children: item.thread.isResolved ? "Resolved" : "Unresolved"
                  })
                ),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  onClick: PullRequestReviewPaneMessage.JumpedToCodeFile({ path: item.thread.path }),
                  children: "View in Code"
                })
              ),
              item.thread.comments[0]
                ? MarkdownView(h, { content: item.thread.comments[0].body, className: "text-xs" })
                : null
            )
        })
      )
    }

    const renderCodeTab = () => {
      const visibleFiles = model.hideTestFiles
        ? detail.files.filter((f) => !isTestPath(f.path))
        : detail.files

      return h.div.class("space-y-3 pt-3").attrs({ "data-testid": "pr-code-panel" }).children(
        // Code Toolbar
        h.div.class("flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2").children(
          h.div.class("flex flex-wrap items-center gap-3").children(
            h.span.class("text-xs text-secondary").children(
              `${visibleFiles.length} of ${detail.files.length} files`
            ),
            Switch(h, {
              checked: model.hideTestFiles,
              label: "Hide test files",
              testId: "pr-code-hide-tests-switch",
              onCheckedChange: (checked) =>
                PullRequestReviewPaneMessage.ToggledHideTestFiles({ checked })
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              onClick: PullRequestReviewPaneMessage.ExpandedAllFiles(),
              children: "Expand all"
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              onClick: PullRequestReviewPaneMessage.CollapsedAllFiles(),
              children: "Collapse all"
            })
          ),
          Button(h, {
            color: model.pendingComments.length > 0 ? "primary" : "secondary",
            variant: model.pendingComments.length > 0 ? "solid" : "outline",
            size: "xs",
            attrs: { "data-testid": "pr-draft-review-toggle-btn" },
            onClick: PullRequestReviewPaneMessage.ToggledReviewForm(),
            children:
              model.pendingComments.length > 0
                ? `Finish review (${model.pendingComments.length} pending)`
                : "Review changes"
          })
        ),

        // Draft review submission card
        model.reviewFormOpen
          ? h.div
              .class("rounded-lg border border-strong bg-surface p-3 space-y-3")
              .attrs({ "data-testid": "pr-draft-review-form" })
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.span.class("text-xs font-semibold text-primary").children("Submit review"),
                  h.div.class("flex items-center gap-1.5").children(
                    Button(h, {
                      color: model.reviewVerdict === "comment" ? "primary" : "secondary",
                      variant: model.reviewVerdict === "comment" ? "solid" : "outline",
                      size: "2xs",
                      attrs: { "data-testid": "pr-review-verdict-comment" },
                      onClick: PullRequestReviewPaneMessage.PickedReviewVerdict({ verdict: "comment" }),
                      children: "Comment"
                    }),
                    Button(h, {
                      color: model.reviewVerdict === "approve" ? "success" : "secondary",
                      variant: model.reviewVerdict === "approve" ? "solid" : "outline",
                      size: "2xs",
                      attrs: { "data-testid": "pr-review-verdict-approve" },
                      onClick: PullRequestReviewPaneMessage.PickedReviewVerdict({ verdict: "approve" }),
                      children: "Approve"
                    }),
                    Button(h, {
                      color: model.reviewVerdict === "request_changes" ? "danger" : "secondary",
                      variant: model.reviewVerdict === "request_changes" ? "solid" : "outline",
                      size: "2xs",
                      attrs: { "data-testid": "pr-review-verdict-request_changes" },
                      onClick: PullRequestReviewPaneMessage.PickedReviewVerdict({ verdict: "request_changes" }),
                      children: "Request changes"
                    })
                  )
                ),
                Textarea(h, {
                  value: model.reviewSummaryDraft,
                  placeholder: "Overall review summary (optional when approving or attaching inline comments)...",
                  rows: 3,
                  size: "sm",
                  attrs: { "data-testid": "pr-review-body-input" },
                  onInput: (value) => PullRequestReviewPaneMessage.UpdatedReviewSummary({ value })
                }),
                model.pendingComments.length > 0
                  ? h.div.class("space-y-1.5").children(
                      h.div.class("text-[11px] font-medium text-tertiary").children(
                        `Staged inline comments (${model.pendingComments.length})`
                      ),
                      ...model.pendingComments.map((pc) =>
                        h.div
                          .key(pc.id)
                          .class("flex items-center justify-between gap-2 rounded border border-subtle bg-surface-secondary px-2.5 py-1.5 text-xs")
                          .children(
                            h.div.class("min-w-0 truncate").children(
                              h.span.class("font-mono text-tertiary mr-2").children(`${pc.path}:${pc.line}`),
                              h.span.class("text-primary").children(pc.body)
                            ),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "2xs",
                              uniform: true,
                              onClick: PullRequestReviewPaneMessage.RemovedPendingComment({ id: pc.id }),
                              children: Icon(h, { name: "x", size: 12 })
                            })
                          )
                      )
                    )
                  : null,
                h.div.class("flex justify-end gap-2").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    onClick: PullRequestReviewPaneMessage.ToggledReviewForm(),
                    children: "Cancel"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    disabled: Boolean(submitting),
                    attrs: { "data-testid": "pr-review-submit-btn" },
                    onClick: PullRequestReviewPaneMessage.SubmittedDraftReview(),
                    children: "Submit review"
                  })
                )
              )
          : null,

        // Diff files list
        ...(visibleFiles.length === 0
          ? [
              EmptyMessage(h, {
                icon: "git-diff",
                title: "No diff files to display",
                description:
                  detail.files.length > 0
                    ? "All changed files are hidden by the test-file filter."
                    : "Connect forge credentials or push commits to view unified file diffs."
              })
            ]
          : visibleFiles.map((file) => {
              const collapsed = model.collapsedPaths.includes(file.path)
              const lines = parseUnifiedDiffLines(file.patch)
              const fileThreads = detail.reviewThreads.filter((t) => t.path === file.path)
              const unanchoredThreads = fileThreads.filter((t) => t.line === null)

              return h.div
                .key(`file-${file.path}`)
                .class(
                  model.focusedPath === file.path
                    ? "oa-diff ring-1 ring-border-strong"
                    : "oa-diff"
                )
                .attrs({ "data-testid": `pr-diff-file-${file.path}` })
                .children(
                  h.div.class("oa-diff-header").children(
                    h.div.class("oa-diff-path").children(
                      Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "2xs",
                        uniform: true,
                        onClick: PullRequestReviewPaneMessage.ToggledFileCollapsed({ path: file.path }),
                        children: Icon(h, { name: collapsed ? "chevron-right" : "chevron-down", size: 13 })
                      }),
                      Icon(h, { name: "file-text", size: 13 }),
                      h.span.class("truncate font-mono text-xs text-primary").children(file.path)
                    ),
                    h.div.class("oa-diff-stats").children(
                      fileThreads.length > 0
                        ? Badge(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            children: `${fileThreads.length} thread${fileThreads.length === 1 ? "" : "s"}`
                          })
                        : null,
                      Badge(h, {
                        color: file.status === "added" ? "success" : file.status === "deleted" ? "danger" : "info",
                        variant: "soft",
                        size: "sm",
                        children: file.status
                      }),
                      file.additions > 0
                        ? Badge(h, { color: "success", variant: "soft", size: "sm", className: "font-mono", children: `+${file.additions}` })
                        : null,
                      file.deletions > 0
                        ? Badge(h, { color: "danger", variant: "soft", size: "sm", className: "font-mono", children: `-${file.deletions}` })
                        : null
                    )
                  ),
                  !collapsed
                    ? h.div.class("oa-diff-body").children(
                        ...unanchoredThreads.map((t) =>
                          h.div.key(`unanchored-${t.id}`).class("px-3").children(renderReviewThreadCard(t))
                        ),
                        ...lines.flatMap((line, idx) => {
                          const canComment =
                            (line.kind === "add" || line.kind === "del" || line.kind === "ctx") &&
                            (line.newNum !== null || line.oldNum !== null)
                          const targetSide: PullRequestDiffSide =
                            line.kind === "del" ? "old" : "new"
                          const targetLine =
                            targetSide === "old" ? line.oldNum : line.newNum

                          const isComposerOpen =
                            canComment &&
                            targetLine !== null &&
                            model.activeInlineComposer !== null &&
                            model.activeInlineComposer.path === file.path &&
                            model.activeInlineComposer.line === targetLine &&
                            model.activeInlineComposer.side === targetSide

                          const linePending =
                            targetLine !== null
                              ? model.pendingComments.filter(
                                  (pc) =>
                                    pc.path === file.path &&
                                    pc.line === targetLine &&
                                    pc.side === targetSide
                                )
                              : []

                          const lineThreads =
                            targetLine !== null
                              ? fileThreads.filter(
                                  (t) => t.line === targetLine && t.side === targetSide
                                )
                              : []

                          const row = h.div
                            .key(`line-${idx}`)
                            .class("oa-diff-line group")
                            .attrs({ "data-kind": line.kind })
                            .children(
                              h.span.class("oa-diff-ln").children(line.oldNum !== null ? String(line.oldNum) : ""),
                              h.span.class("oa-diff-ln").children(line.newNum !== null ? String(line.newNum) : ""),
                              canComment && targetLine !== null
                                ? h.span.class("inline-flex items-center px-1").children(
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      uniform: true,
                                      attrs: {
                                        "data-testid": `diff-line-comment-${file.path}-${targetSide}-${targetLine}`,
                                        "aria-label": `Comment on ${file.path} line ${targetLine}`
                                      },
                                      onClick: PullRequestReviewPaneMessage.OpenedInlineComposer({
                                        path: file.path,
                                        line: targetLine,
                                        side: targetSide
                                      }),
                                      children: Icon(h, { name: "plus", size: 11 })
                                    })
                                  )
                                : h.span.class("w-6 shrink-0"),
                              h.span.class("oa-diff-code").children(line.text)
                            )

                          const extras = [
                            ...lineThreads.map((t) =>
                              h.div.key(`inline-thread-${t.id}`).class("px-3").children(renderReviewThreadCard(t))
                            ),
                            ...linePending.map((pc) =>
                              h.div
                                .key(`inline-pending-${pc.id}`)
                                .class("mx-3 my-1.5 flex items-center justify-between gap-2 rounded-md border border-strong bg-surface-secondary px-3 py-2 text-xs")
                                .attrs({ "data-testid": `pending-inline-comment-${pc.id}` })
                                .children(
                                  h.div.class("space-y-0.5").children(
                                    Badge(h, { color: "secondary", variant: "soft", size: "sm", children: "Pending draft comment" }),
                                    h.p.class("text-primary").children(pc.body)
                                  ),
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "2xs",
                                    onClick: PullRequestReviewPaneMessage.RemovedPendingComment({ id: pc.id }),
                                    children: "Remove"
                                  })
                                )
                            ),
                            ...(isComposerOpen
                              ? [
                                  h.div
                                    .key(`composer-${file.path}-${targetSide}-${targetLine}`)
                                    .class("mx-3 my-2 rounded-lg border border-strong bg-surface p-3 space-y-2")
                                    .attrs({ "data-testid": "inline-comment-composer" })
                                    .children(
                                      h.div.class("text-[11px] font-mono text-tertiary").children(
                                        `Inline comment on ${file.path}:${targetLine} (${targetSide})`
                                      ),
                                      Textarea(h, {
                                        value: model.inlineDraftBody,
                                        placeholder: "Write an inline review comment...",
                                        rows: 2,
                                        size: "sm",
                                        attrs: { "data-testid": "inline-comment-textarea" },
                                        onInput: (value) =>
                                          PullRequestReviewPaneMessage.UpdatedInlineDraft({ value })
                                      }),
                                      h.div.class("flex justify-end gap-2").children(
                                        Button(h, {
                                          color: "secondary",
                                          variant: "ghost",
                                          size: "xs",
                                          onClick: PullRequestReviewPaneMessage.ClosedInlineComposer(),
                                          children: "Cancel"
                                        }),
                                        Button(h, {
                                          color: "primary",
                                          variant: "solid",
                                          size: "xs",
                                          disabled: model.inlineDraftBody.trim().length === 0,
                                          attrs: { "data-testid": "inline-comment-stage-btn" },
                                          onClick: PullRequestReviewPaneMessage.StagedInlineComment(),
                                          children: "Add to review"
                                        })
                                      )
                                    )
                                ]
                              : [])
                          ]

                          return [row, ...extras]
                        })
                      )
                    : null
                )
            }))
      )
    }

    const renderGuideTab = () => {
      const guide = reviewGuide?.guide ?? null
      const stops = guide?.stops ?? []
      const clampedIdx = stops.length > 0 ? Math.min(model.guideStopIndex, stops.length - 1) : 0
      const activeStop = stops[clampedIdx] ?? null
      const modelOptions = (h.props.availableModels ?? []).map((m) => ({
        value: m.id,
        label: m.label
      }))

      if (loadingGuide) {
        return h.div
          .class("flex items-center justify-center gap-2 py-12 text-xs text-secondary")
          .attrs({ "data-testid": "pr-guide-loading" })
          .children(LoadingIndicator(h, { size: 16 }), h.span("Generating AI review tour..."))
      }

      if (!guide) {
        return h.div
          .class("space-y-4 pt-3")
          .attrs({ "data-testid": "pr-guide-empty" })
          .children(
            EmptyMessage(h, {
              icon: "sparkles",
              title: "AI Pull Request Review Guide",
              description:
                "Build a structured, stop-by-stop review tour grouping related files, highlighting risk areas to inspect closely, and anchoring key diff excerpts.",
              actions: h.div.class("flex flex-col items-center gap-2 w-full max-w-md").children(
                modelOptions.length > 0
                  ? Select(h, {
                      key: "guide-model-select",
                      props: {
                        value: model.guideModelId,
                        items: modelOptions,
                        placeholder: "Select model...",
                        size: "sm",
                        block: true,
                        testId: "pr-guide-model-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          PullRequestReviewPaneMessage.PickedGuideModel({ id: value })
                      }
                    })
                  : null,
                Input(h, {
                  value: model.guideInstructions,
                  placeholder: "Optional focus (e.g. security boundaries, SQL migrations)...",
                  size: "sm",
                  testId: "pr-guide-instructions-input",
                  className: "w-full",
                  onInput: (value) =>
                    PullRequestReviewPaneMessage.UpdatedGuideInstructions({ value })
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  attrs: { "data-testid": "pr-guide-generate-btn" },
                  onClick: PullRequestReviewPaneMessage.ClickedGenerateGuide(),
                  children: h.span.class("inline-flex items-center gap-1.5").children(
                    Icon(h, { name: "sparkles", size: 13 }),
                    h.span("Generate review guide")
                  )
                })
              )
            })
          )
      }

      return h.div.class("space-y-3 pt-3").attrs({ "data-testid": "pr-guide-panel" }).children(
        reviewGuide?.stale
          ? Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Guide written before the latest push",
              description: `Generated at ${guide.headSha.slice(0, 7)}; current head is ${(reviewGuide.currentHeadSha ?? "").slice(0, 7)}.`,
              actions: Button(h, {
                color: "primary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "pr-guide-regenerate-btn" },
                onClick: PullRequestReviewPaneMessage.ClickedGenerateGuide(),
                children: "Regenerate"
              })
            })
          : null,

        // Tour overview header
        h.div.class("flex flex-wrap items-start justify-between gap-3 rounded-lg border border-subtle bg-surface-secondary p-3").children(
          h.div.class("space-y-1 max-w-2xl").children(
            h.div.class("flex items-center gap-2 text-xs text-tertiary").children(
              Icon(h, { name: "sparkles", size: 13 }),
              h.span(`${stops.length} stops`),
              h.span("·"),
              h.span.class("font-mono").children(`${guide.modelProvider}/${guide.model}`)
            ),
            h.p.class("text-xs text-primary").children(guide.overview)
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "pr-guide-refresh-btn" },
            onClick: PullRequestReviewPaneMessage.ClickedGenerateGuide(),
            children: "Regenerate"
          })
        ),

        // Tour layout: Stop Rail + Active Stop
        h.div.class("grid grid-cols-1 gap-4 lg:grid-cols-12").children(
          // Left stop rail
          h.div.class("space-y-1 lg:col-span-4").attrs({ "data-testid": "pr-guide-rail" }).children(
            ...stops.map((stop, idx) => {
              const isActive = idx === clampedIdx
              const seen = model.seenGuideStops.includes(idx)
              return Button(h, {
                key: `guide-stop-btn-${idx}`,
                color: isActive ? "primary" : "secondary",
                variant: isActive ? "soft" : "ghost",
                size: "sm",
                block: true,
                className: "justify-start text-left",
                attrs: { "data-testid": `pr-guide-stop-btn-${idx}` },
                onClick: PullRequestReviewPaneMessage.SelectedGuideStop({ index: idx }),
                children: h.div.class("flex w-full items-center justify-between gap-2").children(
                  h.div.class("min-w-0 flex items-center gap-2").children(
                    h.span.class("font-mono text-[11px] text-tertiary").children(`${idx + 1}.`),
                    h.span.class("truncate text-xs").children(stop.title)
                  ),
                  h.div.class("flex items-center gap-1 shrink-0").children(
                    stop.attention !== null
                      ? Icon(h, { name: "warning", size: 12 })
                      : null,
                    seen ? Icon(h, { name: "check", size: 12 }) : null
                  )
                )
              })
            })
          ),

          // Right active stop content
          h.div.class("space-y-3 lg:col-span-8").attrs({ "data-testid": "pr-guide-active-stop" }).children(
            activeStop
              ? h.div.class("rounded-lg border border-subtle bg-surface p-4 space-y-3").children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("text-[11px] font-mono uppercase tracking-wide text-tertiary").children(
                      `Stop ${clampedIdx + 1} of ${stops.length}`
                    ),
                    h.div.class("flex items-center gap-1.5").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "2xs",
                        disabled: clampedIdx <= 0,
                        attrs: { "data-testid": "pr-guide-prev-btn" },
                        onClick: PullRequestReviewPaneMessage.SelectedGuideStop({
                          index: Math.max(0, clampedIdx - 1)
                        }),
                        children: "Previous"
                      }),
                      Button(h, {
                        color: "primary",
                        variant: "outline",
                        size: "2xs",
                        disabled: clampedIdx >= stops.length - 1,
                        attrs: { "data-testid": "pr-guide-next-btn" },
                        onClick: PullRequestReviewPaneMessage.SelectedGuideStop({
                          index: Math.min(stops.length - 1, clampedIdx + 1)
                        }),
                        children: "Next stop"
                      })
                    )
                  ),
                  h.h3.class("text-sm font-semibold text-primary").children(activeStop.title),
                  h.p.class("text-xs text-secondary").children(activeStop.summary),

                  // "Look closely" attention callout
                  activeStop.attention !== null
                    ? Alert(h, {
                        color: attentionAlertColor(activeStop.attention.kind),
                        variant: "soft",
                        title: attentionLabel(activeStop.attention.kind),
                        description: activeStop.attention.note,
                        attrs: { "data-testid": "pr-guide-attention-callout" }
                      })
                    : null,

                  // Anchored excerpts
                  ...(activeStop.excerpts.length > 0
                    ? [
                        h.div.class("space-y-2").children(
                          ...activeStop.excerpts.map((ex, exIdx) => {
                            const excerptLines = extractExcerptLines(detail.files, ex)
                            const matchingNotes = activeStop.notes.filter(
                              (n) => n.path === ex.path && n.line >= ex.start && n.line <= ex.end
                            )
                            return h.div
                              .key(`ex-${ex.path}-${exIdx}`)
                              .class("rounded-md border border-default bg-surface-secondary overflow-hidden")
                              .children(
                                h.div.class("flex items-center justify-between gap-2 border-b border-subtle px-3 py-1.5 text-xs").children(
                                  h.div.class("min-w-0 flex items-center gap-2").children(
                                    h.span.class("truncate font-mono text-primary").children(ex.path),
                                    h.span.class("font-mono text-[11px] text-tertiary").children(
                                      `L${ex.start}–L${ex.end}`
                                    )
                                  ),
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "2xs",
                                    onClick: PullRequestReviewPaneMessage.JumpedToCodeFile({
                                      path: ex.path
                                    }),
                                    children: "Open in Code"
                                  })
                                ),
                                ex.caption
                                  ? h.div.class("px-3 py-1 text-[11px] text-secondary border-b border-subtle").children(ex.caption)
                                  : null,
                                excerptLines.length > 0
                                  ? h.div.class("oa-diff-body").children(
                                      ...excerptLines.map((ln, lIdx) =>
                                        h.div
                                          .key(`exl-${lIdx}`)
                                          .class("oa-diff-line")
                                          .attrs({ "data-kind": ln.kind })
                                          .children(
                                            h.span.class("oa-diff-ln").children(
                                              ln.lineNum !== null ? String(ln.lineNum) : ""
                                            ),
                                            h.span.class("oa-diff-code").children(ln.text)
                                          )
                                      )
                                    )
                                  : null,
                                ...matchingNotes.map((note, nIdx) =>
                                  h.div
                                    .key(`note-${nIdx}`)
                                    .class("border-t border-subtle bg-surface px-3 py-2 text-xs")
                                    .children(
                                      h.div.class("font-medium text-primary").children(
                                        `L${note.line}: ${note.title}`
                                      ),
                                      h.p.class("text-secondary").children(note.body)
                                    )
                                )
                              )
                          })
                        )
                      ]
                    : []),

                  // Files in this stop
                  activeStop.files.length > 0
                    ? h.div.class("space-y-1").children(
                        h.div.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children(
                          "Files in this stop"
                        ),
                        ...activeStop.files.map((f) =>
                          h.div
                            .key(`gf-${f.path}`)
                            .class("flex items-center justify-between gap-2 rounded border border-subtle px-2.5 py-1.5 text-xs")
                            .children(
                              h.div.class("min-w-0 truncate").children(
                                h.span.class("font-mono text-primary").children(f.path),
                                f.note
                                  ? h.span.class("ml-2 text-tertiary").children(f.note)
                                  : null
                              ),
                              Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                onClick: PullRequestReviewPaneMessage.JumpedToCodeFile({
                                  path: f.path
                                }),
                                children: "Inspect"
                              })
                            )
                        )
                      )
                    : null,

                  // Questions to consider
                  activeStop.questions.length > 0
                    ? h.div.class("space-y-1.5 pt-1").children(
                        h.div.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children(
                          "Questions to consider"
                        ),
                        ...activeStop.questions.map((q, qIdx) =>
                          Button(h, {
                            key: `gq-${qIdx}`,
                            color: "secondary",
                            variant: "outline",
                            size: "xs",
                            block: true,
                            className: "justify-start text-left",
                            onClick: PullRequestReviewPaneMessage.ClickedGuideQuestion({
                              stopTitle: activeStop.title,
                              question: q
                            }),
                            children: q
                          })
                        )
                      )
                    : null
                )
              : null
          )
        )
      )
    }

    return h.div
      .class("min-w-0 w-full space-y-3")
      .attrs({ "data-testid": "pr-review-pane" })
      .children(
        // Top header bar
        h.div.class("rounded-lg border border-default bg-surface p-3 space-y-2.5").children(
          h.div.class("flex flex-wrap items-center justify-between gap-2").children(
            h.div.class("min-w-0 flex items-center gap-2").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                uniform: true,
                attrs: { "data-testid": "pr-review-back-btn", "aria-label": "Back to pull requests" },
                onClick: PullRequestReviewPaneMessage.ClickedBack(),
                children: Icon(h, { name: "arrow-left", size: 14 })
              }),
              Badge(h, { color: "secondary", variant: "outline", size: "sm", children: forgeLabel }),
              Badge(h, { color: prStatusBadgeColor(detail.status), variant: "soft", size: "sm", children: detail.status }),
              h.span.class("font-mono text-xs text-tertiary").children(
                `${detail.repoSlug}${refPrefix}${detail.prNumber}`
              )
            ),
            h.div.class("flex flex-wrap items-center gap-1.5").children(
              // Checks Popover
              ControlledPopover(h, {
                key: "pr-checks-popover",
                open: model.checksPopoverOpen,
                triggerLabel: checksTriggerLabel,
                triggerSize: "xs",
                title: "Checks & Pipelines",
                testId: "pr-checks-popover-trigger",
                onOpenChange: (open) =>
                  PullRequestReviewPaneMessage.ToggledChecksPopover({ open }),
                children: h.div
                  .class("w-72 max-h-64 overflow-y-auto space-y-2")
                  .attrs({ "data-testid": "pr-checks-popover-body" })
                  .children(
                    ...(detail.checks.length === 0
                      ? [h.p.class("text-xs text-tertiary").children("No checks reported yet.")]
                      : detail.checks.map((c, idx) =>
                          h.div
                            .key(`chk-${c.id ?? c.name}-${idx}`)
                            .class("flex items-center justify-between gap-2 rounded border border-subtle px-2 py-1.5 text-xs")
                            .children(
                              h.span.class("truncate text-primary").children(c.name),
                              h.div.class("flex items-center gap-1.5 shrink-0").children(
                                Badge(h, {
                                  color: checkBadgeColor(c.status),
                                  variant: "soft",
                                  size: "sm",
                                  children: c.status
                                }),
                                c.url
                                  ? h.a
                                      .class("text-tertiary hover:text-primary")
                                      .attrs({ href: c.url, target: "_blank", rel: "noopener noreferrer" })
                                      .children(Icon(h, { name: "external-link", size: 12 }))
                                  : null
                              )
                            )
                        ))
                  )
              }),

              // Reviewer Picker Popover
              ControlledPopover(h, {
                key: "pr-reviewers-popover",
                open: model.reviewersPopoverOpen,
                triggerLabel: `Reviewers (${detail.reviewers.length})`,
                triggerSize: "xs",
                title: "Assign reviewers",
                testId: "pr-reviewer-picker-trigger",
                onOpenChange: (open) =>
                  PullRequestReviewPaneMessage.ToggledReviewersPopover({ open }),
                children: h.div
                  .class("w-64 space-y-2")
                  .attrs({ "data-testid": "pr-reviewer-picker-body" })
                  .children(
                    Input(h, {
                      value: model.reviewerSearch,
                      placeholder: "Filter reviewers...",
                      size: "sm",
                      onInput: (value) =>
                        PullRequestReviewPaneMessage.UpdatedReviewerSearch({ value })
                    }),
                    h.div.class("max-h-40 overflow-y-auto space-y-1").children(
                      ...allReviewerCandidates.map((login) =>
                        Checkbox(h, {
                          key: `pick-rev-${login}`,
                          checked: currentReviewerSet.has(login),
                          label: login,
                          testId: `reviewer-checkbox-${login}`,
                          onCheckedChange: (checked) =>
                            PullRequestReviewPaneMessage.ToggledReviewerLogin({ login, checked })
                        })
                      )
                    ),
                    h.div.class("flex items-center gap-1.5").children(
                      Input(h, {
                        value: model.reviewerCustom,
                        placeholder: "Add @username",
                        size: "sm",
                        testId: "reviewer-custom-input",
                        className: "flex-1",
                        onInput: (value) =>
                          PullRequestReviewPaneMessage.UpdatedReviewerCustom({ value })
                      }),
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        onClick: PullRequestReviewPaneMessage.AddedCustomReviewer(),
                        children: "Add"
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      block: true,
                      attrs: { "data-testid": "pr-reviewer-apply-btn" },
                      onClick: PullRequestReviewPaneMessage.AppliedReviewers(),
                      children: "Apply reviewers"
                    })
                  )
              }),

              // Label Picker Popover
              ControlledPopover(h, {
                key: "pr-labels-popover",
                open: model.labelsPopoverOpen,
                triggerLabel: `Labels (${detail.labels.length})`,
                triggerSize: "xs",
                title: "Manage labels",
                testId: "pr-label-picker-trigger",
                onOpenChange: (open) =>
                  PullRequestReviewPaneMessage.ToggledLabelsPopover({ open }),
                children: h.div
                  .class("w-64 space-y-2")
                  .attrs({ "data-testid": "pr-label-picker-body" })
                  .children(
                    Input(h, {
                      value: model.labelSearch,
                      placeholder: "Filter labels...",
                      size: "sm",
                      onInput: (value) =>
                        PullRequestReviewPaneMessage.UpdatedLabelSearch({ value })
                    }),
                    h.div.class("max-h-40 overflow-y-auto space-y-1").children(
                      ...allLabelCandidates.map((name) =>
                        Checkbox(h, {
                          key: `pick-lbl-${name}`,
                          checked: currentLabelSet.has(name),
                          label: name,
                          testId: `label-checkbox-${name}`,
                          onCheckedChange: (checked) =>
                            PullRequestReviewPaneMessage.ToggledLabelName({ name, checked })
                        })
                      )
                    ),
                    h.div.class("flex items-center gap-1.5").children(
                      Input(h, {
                        value: model.labelCustom,
                        placeholder: "Add label",
                        size: "sm",
                        testId: "label-custom-input",
                        className: "flex-1",
                        onInput: (value) =>
                          PullRequestReviewPaneMessage.UpdatedLabelCustom({ value })
                      }),
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        onClick: PullRequestReviewPaneMessage.AddedCustomLabel(),
                        children: "Add"
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      block: true,
                      attrs: { "data-testid": "pr-label-apply-btn" },
                      onClick: PullRequestReviewPaneMessage.AppliedLabels(),
                      children: "Apply labels"
                    })
                  )
              }),

              Button(h, {
                color: "primary",
                variant: "outline",
                size: "xs",
                disabled: Boolean(submitting),
                attrs: { "data-testid": "pr-work-on-btn" },
                onClick: PullRequestReviewPaneMessage.ClickedWorkOnPr(),
                children: "Work on PR"
              }),

              detail.status !== "merged" && detail.status !== "closed"
                ? Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    disabled: Boolean(submitting),
                    attrs: { "data-testid": "pr-merge-btn" },
                    onClick: PullRequestReviewPaneMessage.ClickedMergePr({ mergeMethod: "squash" }),
                    children: "Merge"
                  })
                : null
            )
          ),

          h.div.class("space-y-1").children(
            h.h2.class("text-base font-semibold text-primary").children(detail.title),
            h.div.class("flex flex-wrap items-center gap-2 text-xs text-tertiary").children(
              h.span
                .class("inline-flex items-center gap-1 font-mono")
                .attr("aria-label", `${detail.headBranch} into ${detail.baseBranch}`)
                .children(
                  detail.headBranch,
                  Icon(h, { name: "arrow-right", size: 14 }),
                  detail.baseBranch
                ),
              h.span("·"),
              h.span.class("font-mono").children(`+${detail.additions} / -${detail.deletions}`),
              detail.url
                ? h.a
                    .class("inline-flex items-center gap-1 text-secondary hover:text-primary")
                    .attrs({ href: detail.url, target: "_blank", rel: "noopener noreferrer" })
                    .children(h.span(`Open on ${forgeLabel}`), Icon(h, { name: "external-link", size: 11 }))
                : null
            )
          )
        ),

        error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: error
            })
          : null,

        // 4-tab view: Summary | Timeline | Code | Guide
        Tabs(h, {
          key: "pr-review-tabs",
          value: model.activeTab,
          testId: "pr-review-tabs",
          onSelect: (tab) =>
            PullRequestReviewPaneMessage.SelectedTab({ tab: toReviewTab(tab) }),
          tabs: [
            {
              value: "summary",
              label: "Summary",
              icon: "file-text",
              panel: renderSummaryTab
            },
            {
              value: "timeline",
              label: "Timeline",
              icon: "clock",
              badge: detail.commits.length + detail.comments.length + detail.reviewThreads.length,
              panel: renderTimelineTab
            },
            {
              value: "code",
              label: "Code",
              icon: "git-diff",
              badge: detail.files.length,
              panel: renderCodeTab
            },
            {
              value: "guide",
              label: "Guide",
              icon: "sparkles",
              ...(reviewGuide?.guide ? { badge: reviewGuide.guide.stops.length } : {}),
              panel: renderGuideTab
            }
          ]
        })
      )
  }
})
