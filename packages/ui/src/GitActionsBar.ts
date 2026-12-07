import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  buildGitActionMenuItems,
  requiresDefaultBranchConfirm,
  resolveGitQuickAction,
  WorkspaceGitActionRequest,
  WorkspaceGitHookLine,
  WorkspaceGitStatus,
  type WorkspaceGitStackedAction
} from "@openagentsinc/shared/workspace.ts"
import { Alert } from "./Alert.ts"
import { Icon } from "./Icon.ts"
import { RingGlyph } from "./RingGlyph.ts"

export const GitActionsBarProps = Schema.Struct({
  status: Schema.NullOr(WorkspaceGitStatus),
  busy: Schema.optional(Schema.Boolean),
  generatingText: Schema.optional(Schema.Boolean),
  generatedCommitMessage: Schema.optional(Schema.String),
  generatedPrTitle: Schema.optional(Schema.String),
  generatedPrBody: Schema.optional(Schema.String),
  hookLines: Schema.optional(Schema.Array(WorkspaceGitHookLine)),
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
  lastPrUrl: Schema.optional(Schema.NullOr(Schema.String)),
  lastPrNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  canMutate: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type GitActionsBarProps = typeof GitActionsBarProps.Type

export const GitActionsBarEvents = UiSchema.TaggedEnum({
  RequestedAction: { request: WorkspaceGitActionRequest },
  RequestedGenerateText: {},
  RequestedRefreshStatus: {}
})
export type GitActionsBarEvents = typeof GitActionsBarEvents.Type

const PendingActionKindSchema = Schema.Literals([
  "commit",
  "push",
  "create_pr",
  "commit_push",
  "commit_push_pr"
])

const GitActionsBarModel = Schema.Struct({
  branchMenuOpen: Schema.Boolean,
  branchSearch: Schema.String,
  newBranchName: Schema.String,
  actionMenuOpen: Schema.Boolean,
  activeFormAction: Schema.NullOr(PendingActionKindSchema),
  commitMessage: Schema.String,
  prTitle: Schema.String,
  prBody: Schema.String,
  draftPr: Schema.Boolean,
  featureBranch: Schema.Boolean,
  featureBranchName: Schema.String,
  appliedGeneratedCommit: Schema.String,
  hookLogExpanded: Schema.Boolean
})

const GitActionsBarMessage = UiSchema.TaggedEnum({
  ToggledBranchMenu: {},
  UpdatedBranchSearch: { value: Schema.String },
  UpdatedNewBranchName: { value: Schema.String },
  SelectedBranch: { branch: Schema.String },
  SubmittedCreateBranch: {},
  ToggledWorktree: {},
  ToggledActionMenu: {},
  TriggeredQuickAction: {},
  OpenedActionForm: { action: PendingActionKindSchema },
  ClosedActionForm: {},
  UpdatedCommitMessage: { value: Schema.String },
  UpdatedPrTitle: { value: Schema.String },
  UpdatedPrBody: { value: Schema.String },
  ToggledDraftPr: {},
  ToggledFeatureBranch: {},
  UpdatedFeatureBranchName: { value: Schema.String },
  ClickedGenerateText: {},
  SubmittedActionForm: { forceFeatureBranch: Schema.Boolean },
  ToggledHookLog: {},
  ClickedRefresh: {}
})

export const GitActionsBar = Html.component({
  name: "GitActionsBar",
  props: GitActionsBarProps,
  model: GitActionsBarModel,
  message: GitActionsBarMessage,
  events: GitActionsBarEvents,
  restore: false
}).make({
  init: () => ({
    branchMenuOpen: false,
    branchSearch: "",
    newBranchName: "",
    actionMenuOpen: false,
    activeFormAction: null,
    commitMessage: "",
    prTitle: "",
    prBody: "",
    draftPr: false,
    featureBranch: false,
    featureBranchName: "",
    appliedGeneratedCommit: "",
    hookLogExpanded: true
  }),
  update: {
    ToggledBranchMenu: ($) =>
      $.evolve({
        branchMenuOpen: !$.model.branchMenuOpen,
        actionMenuOpen: false,
        branchSearch: ""
      }),
    UpdatedBranchSearch: ($, { value }) => $.evolve({ branchSearch: value }),
    UpdatedNewBranchName: ($, { value }) => $.evolve({ newBranchName: value }),
    SelectedBranch: ($, { branch }) =>
      $.evolve({ branchMenuOpen: false, branchSearch: "" }).emit(
        GitActionsBarEvents.RequestedAction({
          request: { action: "switch_branch", branch }
        })
      ),
    SubmittedCreateBranch: ($) => {
      const name = $.model.newBranchName.trim()
      if (!name) return $
      return $.evolve({
        branchMenuOpen: false,
        newBranchName: "",
        branchSearch: ""
      }).emit(
        GitActionsBarEvents.RequestedAction({
          request: { action: "create_branch", branch: name }
        })
      )
    },
    ToggledWorktree: ($) => {
      const currentlyWt = Boolean($.props.status?.isWorktree)
      return $.evolve({ branchMenuOpen: false, actionMenuOpen: false }).emit(
        GitActionsBarEvents.RequestedAction({
          request: { action: "toggle_worktree", useWorktree: !currentlyWt }
        })
      )
    },
    ToggledActionMenu: ($) =>
      $.evolve({ actionMenuOpen: !$.model.actionMenuOpen, branchMenuOpen: false }),
    TriggeredQuickAction: ($) => {
      const quick = resolveGitQuickAction($.props.status, Boolean($.props.busy))
      if (quick.disabled) return $
      if (quick.kind === "run_pull") {
        return $.evolve({ actionMenuOpen: false, hookLogExpanded: true }).emit(
          GitActionsBarEvents.RequestedAction({ request: { action: "pull" } })
        )
      }
      if (quick.kind === "run_action" && quick.action) {
        if (quick.action === "push" && !requiresDefaultBranchConfirm("push", $.props.status)) {
          return $.evolve({ actionMenuOpen: false, hookLogExpanded: true }).emit(
            GitActionsBarEvents.RequestedAction({ request: { action: "push" } })
          )
        }
        return $.evolve({
          actionMenuOpen: false,
          activeFormAction: quick.action,
          featureBranch: requiresDefaultBranchConfirm(quick.action, $.props.status)
        })
      }
      return $
    },
    OpenedActionForm: ($, { action }) =>
      $.evolve({
        actionMenuOpen: false,
        activeFormAction: action,
        featureBranch: requiresDefaultBranchConfirm(action, $.props.status)
      }),
    ClosedActionForm: ($) => $.evolve({ activeFormAction: null }),
    UpdatedCommitMessage: ($, { value }) => $.evolve({ commitMessage: value }),
    UpdatedPrTitle: ($, { value }) => $.evolve({ prTitle: value }),
    UpdatedPrBody: ($, { value }) => $.evolve({ prBody: value }),
    ToggledDraftPr: ($) => $.evolve({ draftPr: !$.model.draftPr }),
    ToggledFeatureBranch: ($) => $.evolve({ featureBranch: !$.model.featureBranch }),
    UpdatedFeatureBranchName: ($, { value }) => $.evolve({ featureBranchName: value }),
    ClickedGenerateText: ($) => $.emit(GitActionsBarEvents.RequestedGenerateText()),
    SubmittedActionForm: ($, { forceFeatureBranch }) => {
      const action = $.model.activeFormAction
      if (!action) return $
      const effectiveCommit = (
        $.model.commitMessage.trim() ||
        ($.props.generatedCommitMessage ?? "").trim()
      )
      const effectivePrTitle = (
        $.model.prTitle.trim() ||
        ($.props.generatedPrTitle ?? "").trim() ||
        effectiveCommit
      )
      const effectivePrBody = (
        $.model.prBody.trim() ||
        ($.props.generatedPrBody ?? "").trim()
      )
      const useFeatBranch = forceFeatureBranch || $.model.featureBranch
      const featName = $.model.featureBranchName.trim()
      return $.evolve({
        activeFormAction: null,
        hookLogExpanded: true
      }).emit(
        GitActionsBarEvents.RequestedAction({
          request: {
            action,
            ...(effectiveCommit ? { commitMessage: effectiveCommit } : {}),
            ...(effectivePrTitle ? { prTitle: effectivePrTitle } : {}),
            ...(effectivePrBody ? { prBody: effectivePrBody } : {}),
            ...(action === "create_pr" || action === "commit_push_pr"
              ? { draft: $.model.draftPr }
              : {}),
            ...(useFeatBranch ? { featureBranch: true } : {}),
            ...(useFeatBranch && featName ? { branch: featName } : {})
          }
        })
      )
    },
    ToggledHookLog: ($) => $.evolve({ hookLogExpanded: !$.model.hookLogExpanded }),
    ClickedRefresh: ($) =>
      $.evolve({ actionMenuOpen: false }).emit(GitActionsBarEvents.RequestedRefreshStatus())
  },
  view: (h, model) => {
    const props = h.props
    const status = props.status
    const busy = Boolean(props.busy)
    const canMutate = props.canMutate !== false
    const hookLines = props.hookLines ?? []

    if (!status || !status.isGitRepo) {
      return h.div.class("hidden").attrs({ "data-testid": props.testId ?? "git-actions-bar" })
    }

    const quick = resolveGitQuickAction(status, busy)
    const menuItems = buildGitActionMenuItems(status, busy)
    const needle = model.branchSearch.trim().toLowerCase()
    const filteredBranches = status.branches.filter((b) =>
      needle.length === 0 ? true : b.name.toLowerCase().includes(needle)
    )

    const activeForm = model.activeFormAction
    const needsCommitMsg =
      activeForm === "commit" || activeForm === "commit_push" || activeForm === "commit_push_pr"
    const needsPrFields = activeForm === "create_pr" || activeForm === "commit_push_pr"
    const showDefaultBranchWarn =
      activeForm !== null && requiresDefaultBranchConfirm(activeForm, status)

    const effectiveCommitInput =
      model.commitMessage.length > 0 ? model.commitMessage : (props.generatedCommitMessage ?? "")
    const effectivePrTitleInput =
      model.prTitle.length > 0 ? model.prTitle : (props.generatedPrTitle ?? "")
    const effectivePrBodyInput =
      model.prBody.length > 0 ? model.prBody : (props.generatedPrBody ?? "")

    const formatActionTitle = (a: WorkspaceGitStackedAction): string => {
      switch (a) {
        case "commit":
          return "Commit"
        case "push":
          return "Push"
        case "create_pr":
          return "Open PR"
        case "commit_push":
          return "Commit and push"
        case "commit_push_pr":
          return "Commit and PR"
      }
    }

    return h.div
      .class("oa-git-bar-wrap")
      .attrs({ "data-testid": props.testId ?? "git-actions-bar" })
      .children(
        h.div.class("oa-git-bar").children(
          // Left: Branch switcher + Worktree toggle
          h.div.class("flex min-w-0 items-center gap-1.5").children(
            h.div.class("relative").children(
              h.button
                .class("oa-diff-ctrl-btn")
                .attrs({
                  type: "button",
                  "aria-haspopup": "menu",
                  "aria-expanded": model.branchMenuOpen ? "true" : "false",
                  "data-testid": "git-branch-trigger"
                })
                .prop("disabled", busy || !canMutate)
                .on("click", () => GitActionsBarMessage.ToggledBranchMenu())
                .children(
                  h.span.class("oa-git-branch-name").children(status.branch || "HEAD"),
                  status.ahead > 0
                    ? h.span
                        .class("inline-flex items-center gap-0.5 text-tertiary")
                        .attr("aria-label", `${status.ahead} ahead`)
                        .children(Icon(h, { name: "arrow-up", size: 14 }), String(status.ahead))
                    : null,
                  status.behind > 0
                    ? h.span
                        .class("inline-flex items-center gap-0.5 text-tertiary")
                        .attr("aria-label", `${status.behind} behind`)
                        .children(Icon(h, { name: "arrow-down", size: 14 }), String(status.behind))
                    : null,
                  Icon(h, { name: "chevron-down", size: 14 })
                ),

              model.branchMenuOpen
                ? h.div
                    .class("oa-git-popover")
                    .attrs({ role: "menu", "data-testid": "git-branch-popover" })
                    .children(
                      h.input
                        .class("oa-diff-find-input")
                        .attrs({
                          type: "text",
                          placeholder: "Find branch",
                          "aria-label": "Filter branches",
                          "data-testid": "git-branch-search"
                        })
                        .value(model.branchSearch)
                        .on("input", ({ value }) =>
                          GitActionsBarMessage.UpdatedBranchSearch({ value })
                        ),
                      h.div.class("oa-git-branch-list").children(
                        ...filteredBranches.slice(0, 40).map((br) =>
                          h.button
                            .key(br.name)
                            .class("oa-git-branch-item")
                            .attrs({
                              type: "button",
                              role: "menuitem",
                              "data-current": br.current ? "true" : undefined,
                              "data-testid": `git-branch-item-${br.name}`
                            })
                            .on("click", () =>
                              GitActionsBarMessage.SelectedBranch({ branch: br.name })
                            )
                            .children(
                              h.span.class("truncate").children(br.name),
                              br.current
                                ? Icon(h, { name: "check", size: 14, className: "shrink-0" })
                                : br.isRemote
                                  ? Icon(h, { name: "cloud", size: 14, className: "shrink-0 text-tertiary" })
                                  : null
                            )
                        )
                      ),
                      h.div.class("oa-git-create-branch-row").children(
                        h.input
                          .class("oa-diff-find-input flex-1")
                          .attrs({
                            type: "text",
                            placeholder: "New branch",
                            "aria-label": "New branch name",
                            "data-testid": "git-create-branch-input"
                          })
                          .value(model.newBranchName)
                          .on("input", ({ value }) =>
                            GitActionsBarMessage.UpdatedNewBranchName({ value })
                          ),
                        h.button
                          .class("oa-diff-ctrl-btn oa-diff-ctrl-btn-primary")
                          .attrs({ type: "button", "data-testid": "git-create-branch-btn" })
                          .prop("disabled", model.newBranchName.trim().length === 0)
                          .on("click", () => GitActionsBarMessage.SubmittedCreateBranch())
                          .children("Create")
                      )
                    )
                : null
            )
          ),

          // Right: the one action, then every other action behind `···`.
          canMutate
            ? h.div.class("relative flex items-center gap-1").children(
                h.button
                  .class("oa-diff-ctrl-btn oa-diff-ctrl-btn-primary")
                  .attrs({
                    type: "button",
                    title: quick.hint ?? quick.label,
                    "data-testid": "git-quick-action-btn"
                  })
                  .prop("disabled", quick.disabled)
                  .on("click", () => GitActionsBarMessage.TriggeredQuickAction())
                  .children(
                    busy ? RingGlyph(h, { state: "working", size: 12, decorative: true }) : null,
                    h.span(quick.label)
                  ),
                h.button
                  .class("oa-diff-ctrl-icon-btn")
                  .attrs({
                    type: "button",
                    "aria-label": "More git actions",
                    "aria-haspopup": "menu",
                    "aria-expanded": model.actionMenuOpen ? "true" : "false",
                    "data-testid": "git-action-menu-trigger"
                  })
                  .prop("disabled", busy)
                  .on("click", () => GitActionsBarMessage.ToggledActionMenu())
                  .children(Icon(h, { name: "more-horizontal", size: 14 })),

                model.actionMenuOpen
                  ? h.div
                      .class("oa-git-popover oa-git-popover-right")
                      .attrs({ role: "menu", "data-testid": "git-action-menu" })
                      .children(
                        ...menuItems.map((item) =>
                          h.button
                            .key(item.id)
                            .class("oa-git-branch-item")
                            .attrs({
                              type: "button",
                              role: "menuitem",
                              title: item.disabledReason ?? item.label,
                              "data-testid": `git-action-item-${item.id}`
                            })
                            .prop("disabled", item.disabled)
                            .on("click", () =>
                              GitActionsBarMessage.OpenedActionForm({ action: item.id })
                            )
                            .children(h.span(item.label))
                        ),
                        h.button
                          .class("oa-git-branch-item")
                          .attrs({
                            type: "button",
                            role: "menuitemcheckbox",
                            "aria-checked": status.isWorktree ? "true" : "false",
                            "data-testid": "git-worktree-toggle"
                          })
                          .prop("disabled", busy)
                          .on("click", () => GitActionsBarMessage.ToggledWorktree())
                          .children(
                            h.span("Worktree"),
                            status.isWorktree ? Icon(h, { name: "check", size: 14 }) : null
                          ),
                        h.button
                          .class("oa-git-branch-item")
                          .attrs({ type: "button", role: "menuitem", "data-testid": "git-refresh" })
                          .on("click", () => GitActionsBarMessage.ClickedRefresh())
                          .children(h.span("Refresh"))
                      )
                  : null
              )
            : h.span.class("oa-git-readonly").children("Read-only")
        ),

        // Stacked action confirmation / Commit & PR compose card
        activeForm !== null
          ? h.div
              .class("oa-git-action-form")
              .attrs({ "data-testid": "git-action-form" })
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("oa-git-form-title").children(formatActionTitle(activeForm)),
                  h.div.class("flex items-center gap-1").children(
                    h.button
                      .class("oa-diff-ctrl-btn")
                      .attrs({ type: "button", "data-testid": "git-generate-text-btn" })
                      .prop("disabled", Boolean(props.generatingText))
                      .on("click", () => GitActionsBarMessage.ClickedGenerateText())
                      .children(
                        props.generatingText
                          ? RingGlyph(h, { state: "working", size: 12, decorative: true })
                          : null,
                        h.span("Generate")
                      ),
                    h.button
                      .class("oa-diff-ctrl-icon-btn")
                      .attrs({ type: "button", "aria-label": "Close form" })
                      .on("click", () => GitActionsBarMessage.ClosedActionForm())
                      .children(Icon(h, { name: "x", size: 14 }))
                  )
                ),

                showDefaultBranchWarn
                  ? h.div.class("oa-git-default-warn").children(
                      h.span.class("text-xs text-secondary").children(
                        `You are on ${status.branch}.`
                      ),
                      h.label.class("flex items-center gap-1.5 text-xs text-primary cursor-pointer").children(
                        h.input
                          .attrs({ type: "checkbox", "data-testid": "git-feature-branch-checkbox" })
                          .prop("checked", model.featureBranch)
                          .on("change", () => GitActionsBarMessage.ToggledFeatureBranch()),
                        h.span("New branch")
                      ),
                      model.featureBranch
                        ? h.input
                            .class("oa-diff-find-input")
                            .attrs({
                              type: "text",
                              placeholder: "Branch name",
                              "data-testid": "git-feature-branch-input"
                            })
                            .value(model.featureBranchName)
                            .on("input", ({ value }) =>
                              GitActionsBarMessage.UpdatedFeatureBranchName({ value })
                            )
                        : null
                    )
                  : null,

                needsCommitMsg
                  ? h.input
                      .class("oa-diff-find-input")
                      .attrs({
                        type: "text",
                        placeholder: "Commit message",
                        "aria-label": "Commit message",
                        "data-testid": "git-commit-message-input"
                      })
                      .value(effectiveCommitInput)
                      .on("input", ({ value }) =>
                        GitActionsBarMessage.UpdatedCommitMessage({ value })
                      )
                  : null,

                needsPrFields
                  ? h.div.class("flex flex-col gap-1.5").children(
                      h.input
                        .class("oa-diff-find-input")
                        .attrs({
                          type: "text",
                          placeholder: "Title",
                          "aria-label": "Pull request title",
                          "data-testid": "git-pr-title-input"
                        })
                        .value(effectivePrTitleInput)
                        .on("input", ({ value }) =>
                          GitActionsBarMessage.UpdatedPrTitle({ value })
                        ),
                      h.textarea
                        .class("oa-diff-comment-input")
                        .attrs({
                          rows: "3",
                          placeholder: "Description",
                          "aria-label": "Pull request body",
                          "data-testid": "git-pr-body-input"
                        })
                        .value(effectivePrBodyInput)
                        .on("input", ({ value }) => GitActionsBarMessage.UpdatedPrBody({ value })),
                      h.label.class("flex items-center gap-1.5 text-xs text-secondary cursor-pointer").children(
                        h.input
                          .attrs({ type: "checkbox", "data-testid": "git-pr-draft-checkbox" })
                          .prop("checked", model.draftPr)
                          .on("change", () => GitActionsBarMessage.ToggledDraftPr()),
                        h.span("Draft")
                      )
                    )
                  : null,

                h.div.class("flex items-center justify-end gap-1.5").children(
                  h.button
                    .class("oa-diff-ctrl-btn")
                    .attrs({ type: "button" })
                    .on("click", () => GitActionsBarMessage.ClosedActionForm())
                    .children("Cancel"),
                  h.button
                    .class("oa-diff-ctrl-btn oa-diff-ctrl-btn-primary")
                    .attrs({ type: "button", "data-testid": "git-action-submit-btn" })
                    .prop("disabled", busy)
                    .on("click", () =>
                      GitActionsBarMessage.SubmittedActionForm({ forceFeatureBranch: false })
                    )
                    .children("Run")
                )
              )
          : null,

        // PR link banner if created
        props.lastPrUrl
          ? h.div
              .class("oa-git-pr-banner")
              .attrs({ "data-testid": "git-pr-created" })
              .children(
                Icon(h, { name: "git-pull-request", size: 14 }),
                h.a
                  .class("text-primary underline truncate")
                  .attrs({ href: props.lastPrUrl, target: "_blank", rel: "noopener noreferrer" })
                  .children(props.lastPrNumber ? `PR #${props.lastPrNumber}` : "Pull request")
              )
          : null,

        // Error alert
        props.lastError
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: props.lastError,
              attrs: { "data-testid": "git-action-error" }
            })
          : null,

        // Live Streaming Git Hook Output Console
        hookLines.length > 0
          ? h.div
              .class("oa-git-hook-console")
              .attrs({ "data-testid": "git-hook-output" })
              .children(
                h.button
                  .class("oa-git-hook-header")
                  .attrs({ type: "button" })
                  .on("click", () => GitActionsBarMessage.ToggledHookLog())
                  .children(
                    h.span("Output"),
                    Icon(h, {
                      name: model.hookLogExpanded ? "chevron-up" : "chevron-down",
                      size: 14
                    })
                  ),
                model.hookLogExpanded
                  ? h.div.class("oa-git-hook-body").children(
                      ...hookLines.map((line, idx) =>
                        h.div
                          .key(`hl-${idx}`)
                          .class("oa-git-hook-line")
                          .attrs({ "data-stream": line.stream })
                          .children(
                            line.hookName
                              ? h.span.class("oa-git-hook-tag").children(line.hookName)
                              : null,
                            h.span.class("whitespace-pre-wrap break-words").children(line.text)
                          )
                      )
                    )
                  : null
              )
          : null
      )
  }
})
