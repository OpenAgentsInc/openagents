import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountPublic,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import {
  ProjectPullRequest,
  ProjectThreadSummary
} from "@openagentsinc/shared/teams-projects.ts"
import {
  McpElicitationResolvedState,
  renderTodosPanel,
  renderTranscript
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  ControlledPopover,
  Input,
  LoadingIndicator,
  Switch,
  Textarea
} from "@openagentsinc/ui/primitives"
import { PlanDesktopHostOption } from "@openagentsinc/ui/workbench"
import {
  CallMcpAppToolCommand,
  CommandAck,
  MergePullRequestCommand,
  OpenExternalLinkCommand,
  PatchProjectThreadCommand,
  PatchPullRequestCommand,
  RespondMcpElicitationCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand,
  UpsertPullRequestCommand
} from "../commands/SessionCommands.ts"
import { SessionStream } from "../queries/SessionStream.ts"
import { ApprovalCard } from "./ApprovalCard.ts"

export const ProjectThreadDetailProps = Schema.Struct({
  projectId: Schema.String,
  defaultRepoSlug: Schema.String,
  hasRepos: Schema.optional(Schema.Boolean),
  thread: ProjectThreadSummary,
  model: Schema.String,
  effort: Schema.String,
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  desktopHosts: Schema.optional(Schema.Array(PlanDesktopHostOption))
})
export type ProjectThreadDetailProps = typeof ProjectThreadDetailProps.Type

export const ProjectThreadDetailModel = Schema.Struct({
  steerText: Schema.String,
  sending: Schema.Boolean,
  ciPopoverOpen: Schema.Boolean,
  creatingPr: Schema.Boolean,
  prRepoSlug: Schema.String,
  prNumber: Schema.String,
  prTitle: Schema.String,
  error: Schema.NullOr(Schema.String),
  resolvedMcpElicitations: Schema.Record(Schema.String, McpElicitationResolvedState),
  submittingMcpElicitationKey: Schema.NullOr(Schema.String),
  mcpElicitationErrors: Schema.Record(Schema.String, Schema.String)
})
export type ProjectThreadDetailModel = typeof ProjectThreadDetailModel.Type

export const ProjectThreadDetailMessage = UiSchema.TaggedEnum({
  ClickedBack: {},
  ClickedOpenFullSession: {},
  SelectedSubagent: { id: Schema.String },
  UpdatedSteerText: { value: Schema.String },
  SubmittedSteer: {},
  ClickedStop: {},
  SettledCommand: { result: CommandAck },
  ToggledCiPopover: { open: Schema.Boolean },
  ToggledAutoFixCi: { prId: Schema.String, checked: Schema.Boolean },
  ToggledAutoMerge: { prId: Schema.String, checked: Schema.Boolean },
  ClickedMergePr: { prId: Schema.String },
  ClickedResolveThread: {},
  ToggledCreatePrForm: {},
  UpdatedPrRepo: { value: Schema.String },
  UpdatedPrNumber: { value: Schema.String },
  UpdatedPrTitle: { value: Schema.String },
  SubmittedCreatePr: {},
  DecidedMcpElicitation: {
    messageId: Schema.String,
    requestKey: Schema.String,
    mode: Schema.Literals(["form", "url", "oauth"]),
    action: Schema.Literals(["accept", "decline", "cancel"]),
    contentJson: Schema.optional(Schema.String),
    connectorId: Schema.optional(Schema.String),
    toolName: Schema.optional(Schema.String),
    requestState: Schema.optional(Schema.String),
    toolArgumentsJson: Schema.optional(Schema.String),
    running: Schema.Boolean,
    activeTurn: Schema.Number
  },
  SettledMcpElicitation: {
    stateKey: Schema.String,
    mode: Schema.Literals(["form", "url", "oauth"]),
    action: Schema.Literals(["accept", "decline", "cancel"]),
    result: CommandAck
  },
  RequestedMcpAppToolCall: {
    connectorId: Schema.optional(Schema.String),
    toolName: Schema.String,
    argumentsJson: Schema.String,
    running: Schema.Boolean,
    activeTurn: Schema.Number
  },
  SentMcpAppMessage: {
    text: Schema.String,
    running: Schema.Boolean,
    activeTurn: Schema.Number
  },
  RequestedMcpAppOpenLink: {
    url: Schema.String
  }
})
export type ProjectThreadDetailMessage = typeof ProjectThreadDetailMessage.Type

export const ProjectThreadDetailEmit = UiSchema.TaggedEnum({
  RequestedBack: {},
  RequestedOpenSession: { conversationId: Schema.String },
  ChangedWorkspace: {}
})
export type ProjectThreadDetailEmit = typeof ProjectThreadDetailEmit.Type

const triageBadgeColor = (
  state: ProjectThreadSummary["triageState"]
): "info" | "success" | "warning" | "secondary" | "discovery" => {
  switch (state) {
    case "waiting_on_user":
      return "warning"
    case "ready_for_review":
      return "success"
    case "working":
      return "info"
    case "resolved":
      return "discovery"
    default:
      return "secondary"
  }
}

const triageLabel = (state: ProjectThreadSummary["triageState"]): string => {
  switch (state) {
    case "waiting_on_user":
      return "Waiting on you"
    case "ready_for_review":
      return "Waiting on you"
    case "working":
      return "Working"
    case "resolved":
      return "Idle"
    default:
      return "Idle"
  }
}

export const ProjectThreadDetail = Html.component({
  name: "ProjectThreadDetail",
  props: ProjectThreadDetailProps,
  model: ProjectThreadDetailModel,
  message: ProjectThreadDetailMessage,
  events: ProjectThreadDetailEmit,
  queries: {
    session: {
      query: SessionStream,
      dropPrevious: true,
      args: ({ props }) => ({ sessionId: props.thread.conversationId })
    }
  }
}).make({
  init: ($) => ({
    steerText: "",
    sending: false,
    ciPopoverOpen: false,
    creatingPr: false,
    prRepoSlug: $.props.defaultRepoSlug,
    prNumber: "",
    prTitle: $.props.thread.title,
    error: null,
    resolvedMcpElicitations: {},
    submittingMcpElicitationKey: null,
    mcpElicitationErrors: {}
  }),
  update: {
    ClickedBack: ($) => $.emit(ProjectThreadDetailEmit.RequestedBack()),
    ClickedOpenFullSession: ($) =>
      $.emit(
        ProjectThreadDetailEmit.RequestedOpenSession({
          conversationId: $.props.thread.conversationId
        })
      ),
    SelectedSubagent: ($, { id }) =>
      $.emit(ProjectThreadDetailEmit.RequestedOpenSession({ conversationId: id })),
    UpdatedSteerText: ($, { value }) => $.evolve({ steerText: value, error: null }),
    SubmittedSteer: ($) => {
      const text = $.model.steerText.trim()
      if (text.length === 0 || $.model.sending) return $.model
      const isWorking = $.props.thread.triageState === "working"
      return $.evolve({ steerText: "", sending: true, error: null }).run(
        Command.map(
          isWorking
            ? SteerCommand.make({
                sessionId: $.props.thread.conversationId,
                steer: text,
                turn: 1
              })
            : StartTurnCommand.make({
                sessionId: $.props.thread.conversationId,
                task: text,
                model: $.props.thread.model || $.props.model,
                effort: $.props.thread.effort || $.props.effort,
                ...($.props.thread.providerAccountId
                  ? { providerAccountId: $.props.thread.providerAccountId }
                  : {}),
                ...($.props.thread.harness !== undefined ? { harness: $.props.thread.harness } : {}),
                executionTarget: $.props.thread.executionTarget,
                ...($.props.thread.desktopHostId
                  ? { desktopHostId: $.props.thread.desktopHostId }
                  : {}),
                gated: false,
                projectId: $.props.projectId
              }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      )
    },
    ClickedStop: ($) =>
      $.run(
        Command.map(
          StopCommand.make({ sessionId: $.props.thread.conversationId }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    SettledCommand: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ sending: false, creatingPr: false, error: result.message })
        : $.evolve({ sending: false, creatingPr: false, error: null }).emit(
            ProjectThreadDetailEmit.ChangedWorkspace()
          ),
    ToggledCiPopover: ($, { open }) => $.evolve({ ciPopoverOpen: open }),
    ToggledAutoFixCi: ($, { prId, checked }) =>
      $.run(
        Command.map(
          PatchPullRequestCommand.make({
            projectId: $.props.projectId,
            prId,
            autoFixCi: checked
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    ToggledAutoMerge: ($, { prId, checked }) =>
      $.run(
        Command.map(
          PatchPullRequestCommand.make({
            projectId: $.props.projectId,
            prId,
            autoMerge: checked
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    ClickedMergePr: ($, { prId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          MergePullRequestCommand.make({
            projectId: $.props.projectId,
            prId
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    ClickedResolveThread: ($) =>
      $.run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: $.props.thread.conversationId,
            triageState: "resolved",
            unread: false
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    ToggledCreatePrForm: ($) =>
      $.evolve({
        creatingPr: !$.model.creatingPr,
        prRepoSlug: $.model.prRepoSlug || $.props.defaultRepoSlug,
        prTitle: $.model.prTitle || $.props.thread.title,
        error: null
      }),
    UpdatedPrRepo: ($, { value }) => $.evolve({ prRepoSlug: value, error: null }),
    UpdatedPrNumber: ($, { value }) => $.evolve({ prNumber: value, error: null }),
    UpdatedPrTitle: ($, { value }) => $.evolve({ prTitle: value, error: null }),
    SubmittedCreatePr: ($) => {
      const repoSlug = $.model.prRepoSlug.trim() || $.props.defaultRepoSlug.trim()
      const rawPrNum = $.model.prNumber.trim()
      const prNumber = rawPrNum.length > 0 ? Number(rawPrNum) : undefined
      const title = $.model.prTitle.trim() || $.props.thread.title
      if (repoSlug.length === 0) {
        return $.evolve({ error: "Enter a repository slug (owner/repo)." })
      }
      if (prNumber !== undefined && (!Number.isFinite(prNumber) || prNumber <= 0)) {
        return $.evolve({ error: "PR number must be a positive integer." })
      }
      return $.evolve({ sending: true, error: null }).run(
        Command.map(
          UpsertPullRequestCommand.make({
            projectId: $.props.projectId,
            conversationId: $.props.thread.conversationId,
            repoSlug,
            ...(prNumber !== undefined ? { prNumber: Math.floor(prNumber) } : {}),
            createOnGitHub: prNumber === undefined,
            branchName: $.props.thread.branchName,
            title,
            status: "open"
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      )
    },
    DecidedMcpElicitation: ($, payload) => {
      const stateKey = `${payload.messageId}:${payload.requestKey}`
      const nextErrors = { ...$.model.mcpElicitationErrors }
      delete nextErrors[stateKey]
      return $.evolve({
        submittingMcpElicitationKey: stateKey,
        mcpElicitationErrors: nextErrors,
        error: null
      }).run(
        Command.map(
          RespondMcpElicitationCommand.make({
            sessionId: $.props.thread.conversationId,
            projectId: $.props.projectId,
            requestKey: payload.requestKey,
            mode: payload.mode,
            action: payload.action,
            ...(payload.contentJson !== undefined ? { contentJson: payload.contentJson } : {}),
            ...(payload.connectorId !== undefined ? { connectorId: payload.connectorId } : {}),
            ...(payload.toolName !== undefined ? { toolName: payload.toolName } : {}),
            ...(payload.requestState !== undefined ? { requestState: payload.requestState } : {}),
            ...(payload.toolArgumentsJson !== undefined
              ? { toolArgumentsJson: payload.toolArgumentsJson }
              : {}),
            running: payload.running,
            activeTurn: payload.activeTurn > 0 ? payload.activeTurn : 1
          }),
          (result) =>
            ProjectThreadDetailMessage.SettledMcpElicitation({
              stateKey,
              mode: payload.mode,
              action: payload.action,
              result
            })
        )
      )
    },
    SettledMcpElicitation: ($, { stateKey, mode, action, result }) => {
      const nextErrors = { ...$.model.mcpElicitationErrors }
      if (result._tag === "Ok") {
        delete nextErrors[stateKey]
        const nextResolved: McpElicitationResolvedState =
          action === "accept"
            ? mode === "oauth"
              ? "signed_in"
              : "accepted"
            : action === "decline"
              ? "declined"
              : "cancelled"
        return $.evolve({
          submittingMcpElicitationKey: null,
          resolvedMcpElicitations: {
            ...$.model.resolvedMcpElicitations,
            [stateKey]: nextResolved
          },
          mcpElicitationErrors: nextErrors
        })
      }
      return $.evolve({
        submittingMcpElicitationKey: null,
        mcpElicitationErrors: { ...nextErrors, [stateKey]: result.message }
      })
    },
    RequestedMcpAppToolCall: ($, payload) =>
      $.evolve({ error: null }).run(
        Command.map(
          CallMcpAppToolCommand.make({
            sessionId: $.props.thread.conversationId,
            projectId: $.props.projectId,
            ...(payload.connectorId !== undefined ? { connectorId: payload.connectorId } : {}),
            toolName: payload.toolName,
            argumentsJson: payload.argumentsJson,
            running: payload.running,
            activeTurn: payload.activeTurn > 0 ? payload.activeTurn : 1
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    SentMcpAppMessage: ($, payload) =>
      $.evolve({ error: null }).run(
        Command.map(
          payload.running
            ? SteerCommand.make({
                sessionId: $.props.thread.conversationId,
                steer: payload.text,
                turn: payload.activeTurn > 0 ? payload.activeTurn : 1
              })
            : StartTurnCommand.make({
                sessionId: $.props.thread.conversationId,
                task: payload.text,
                model: $.props.thread.model || $.props.model,
                effort: $.props.thread.effort || $.props.effort,
                gated: false,
                projectId: $.props.projectId
              }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      ),
    RequestedMcpAppOpenLink: ($, { url }) =>
      $.run(
        Command.map(OpenExternalLinkCommand.make({ url }), () => Component.noop)
      )
  },
  view: (h, model) => {
    const props = h.props
    const thread = props.thread
    const sessionRes = h.queries.session
    const snapshot = AsyncResult.isSuccess(sessionRes) ? sessionRes.value : null
    const messages = snapshot?.messages ?? []
    const running = snapshot?.status === "running" || snapshot?.status === "waiting_approval"
    const primaryPr: ProjectPullRequest | undefined = thread.prs[0]
    const showRepoBar =
      props.hasRepos === true ||
      props.defaultRepoSlug.trim().length > 0 ||
      primaryPr !== undefined

    return h.div
      .attrs({ "data-testid": `project-thread-detail-${thread.conversationId}` })
      .class("flex min-h-0 flex-1 flex-col overflow-hidden")
      .children(
        h.div
          .class("flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3.5 py-2.5")
          .children(
            h.div.class("flex min-w-0 items-center gap-1.5").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: { "data-testid": "thread-detail-back-btn" },
                onClick: ProjectThreadDetailMessage.ClickedBack(),
                children: [Icon(h, { name: "chevron-left", size: 14 }), h.span("Threads")]
              }),
              h.span.class("text-xs text-tertiary").children("/"),
              h.span.class("truncate text-xs font-medium text-primary").children(thread.title)
            ),
            h.div.class("flex shrink-0 items-center gap-1.5").children(
              Badge(h, {
                color: triageBadgeColor(thread.triageState),
                variant: "soft",
                size: "sm",
                pill: true,
                children: triageLabel(thread.triageState)
              }),
              thread.triageState !== "resolved"
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    onClick: ProjectThreadDetailMessage.ClickedResolveThread(),
                    children: "Resolve"
                  })
                : null,
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: { "data-testid": "thread-open-full-btn", title: "Open full chat" },
                onClick: ProjectThreadDetailMessage.ClickedOpenFullSession(),
                children: Icon(h, { name: "external-link", size: 14 })
              })
            )
          ),

        model.error !== null
          ? h.div.class("px-3.5 pt-2").children(
              Alert(h, { color: "danger", variant: "soft", description: model.error })
            )
          : null,

        h.div.class("relative flex min-h-0 flex-1 flex-col overflow-hidden").children(
          AsyncResult.isInitial(sessionRes)
            ? h.div.class("flex flex-1 items-center justify-center py-8").children(
                LoadingIndicator(h, { size: 16, label: "Loading thread" })
              )
            : messages.length === 0
              ? h.div
                  .class("flex flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center")
                  .children(
                    thread.triageState === "working" || running
                      ? LoadingIndicator(h, { size: 16, label: "Working" })
                      : null,
                    h.span.class("text-xs font-medium text-primary").children(thread.title),
                    h.p.class("max-w-sm text-xs text-secondary").children(
                      thread.triageSummary.length > 0
                        ? thread.triageSummary
                        : "Send a message to continue this thread."
                    )
                  )
              : renderTranscript(h, messages, {
                  sessionId: thread.conversationId,
                  projectId: props.projectId,
                  multiplayer: Boolean(snapshot?.teamId || snapshot?.isShared),
                  running,
                  providerLabel:
                    snapshot?.providerLabel ??
                    (() => {
                      const acctId = thread.providerAccountId
                      if (!acctId || acctId === MANAGED_PROVIDER_ACCOUNT_ID) return undefined
                      const acct = (props.providerAccounts ?? []).find(
                        (a) => a.providerAccountId === acctId
                      )
                      return acct ? providerDisplayName(acct.provider) : undefined
                    })(),
                  modelLabel: thread.model || props.model,
                  lastStats: snapshot?.stats ?? null,
                  phase: snapshot?.phase ?? undefined,
                  phaseDetail: snapshot?.phaseDetail ?? undefined,
                  resolvedMcpElicitations: model.resolvedMcpElicitations,
                  submittingMcpElicitationKey: model.submittingMcpElicitationKey,
                  mcpElicitationErrors: model.mcpElicitationErrors,
                  onSelectSubagent: (id) => ProjectThreadDetailMessage.SelectedSubagent({ id }),
                  onMcpElicitationDecision: (payload) =>
                    ProjectThreadDetailMessage.DecidedMcpElicitation({
                      ...payload,
                      running,
                      activeTurn: snapshot?.activeTurn ?? 1
                    }),
                  onMcpAppToolCall: (payload) =>
                    ProjectThreadDetailMessage.RequestedMcpAppToolCall({
                      ...(payload.connectorId !== undefined
                        ? { connectorId: payload.connectorId }
                        : {}),
                      toolName: payload.toolName,
                      argumentsJson: payload.argumentsJson,
                      running,
                      activeTurn: snapshot?.activeTurn ?? 1
                    }),
                  onMcpAppMessage: ({ text }) =>
                    ProjectThreadDetailMessage.SentMcpAppMessage({
                      text,
                      running,
                      activeTurn: snapshot?.activeTurn ?? 1
                    }),
                  onMcpAppOpenLink: ({ url }) =>
                    ProjectThreadDetailMessage.RequestedMcpAppOpenLink({ url })
                })
        ),

        renderTodosPanel(h, snapshot?.todos ?? []),

        snapshot?.pendingPermit
          ? h.div.class("px-3.5 pb-2").children(
              ApprovalCard(h, {
                key: `thread-permit-${snapshot.pendingPermit.ticket}`,
                props: {
                  sessionId: thread.conversationId,
                  permit: snapshot.pendingPermit
                }
              })
            )
          : null,

        h.div
          .attrs({ "data-testid": "thread-pr-footer" })
          .class("flex flex-col gap-2 border-t border-subtle bg-surface-secondary px-3.5 py-2.5")
          .children(
            showRepoBar
              ? h.div.class("flex flex-wrap items-center justify-between gap-2 text-xs").children(
                  h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
                    (snapshot?.branchName || thread.branchName)
                      ? h.span.class("inline-flex items-center gap-1 text-xs text-secondary").children(
                          Icon(h, { name: "git-branch", size: 14 }),
                          h.span(snapshot?.branchName || thread.branchName)
                        )
                      : null,
                    primaryPr
                      ? Badge(h, {
                          color: primaryPr.status === "merged" ? "discovery" : "info",
                          variant: "soft",
                          size: "sm",
                          pill: true,
                          children: `${primaryPr.repoSlug.split("/").pop()} #${primaryPr.prNumber} · ${primaryPr.status}`
                        })
                      : null
                  ),
                  h.div.class("flex shrink-0 items-center gap-1.5").children(
                    primaryPr
                      ? ControlledPopover(h, {
                          key: `ci-popover-${primaryPr.id}`,
                          open: model.ciPopoverOpen,
                          triggerLabel: "CI",
                          triggerSize: "2xs",
                          triggerVariant: "outline",
                          title: "CI monitoring",
                          description: `${primaryPr.ciPassed} passed · ${primaryPr.ciInProgress} running · ${primaryPr.ciFailed} failed`,
                          side: "top",
                          align: "end",
                          testId: "thread-ci-monitoring-btn",
                          onOpenChange: (open) =>
                            ProjectThreadDetailMessage.ToggledCiPopover({ open }),
                          children: h.div.class("flex min-w-56 flex-col gap-2.5 pt-1").children(
                            Switch(h, {
                              checked: primaryPr.autoFixCi,
                              label: "Auto-fix CI & address comments",
                              testId: "ci-autofix-switch",
                              onCheckedChange: (checked) =>
                                ProjectThreadDetailMessage.ToggledAutoFixCi({
                                  prId: primaryPr.id,
                                  checked
                                })
                            }),
                            Switch(h, {
                              checked: primaryPr.autoMerge,
                              label: "Auto-merge when ready",
                              testId: "ci-automerge-switch",
                              onCheckedChange: (checked) =>
                                ProjectThreadDetailMessage.ToggledAutoMerge({
                                  prId: primaryPr.id,
                                  checked
                                })
                            })
                          )
                        })
                      : null,
                    primaryPr && primaryPr.status !== "merged" && primaryPr.status !== "closed"
                      ? Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "2xs",
                          attrs: { "data-testid": "thread-merge-pr-btn" },
                          onClick: ProjectThreadDetailMessage.ClickedMergePr({ prId: primaryPr.id }),
                          children: "Merge PR"
                        })
                      : !primaryPr
                        ? Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "2xs",
                            attrs: { "data-testid": "thread-create-pr-btn" },
                            onClick: ProjectThreadDetailMessage.ToggledCreatePrForm(),
                            children: [Icon(h, { name: "git-branch", size: 14 }), h.span("Create PR")]
                          })
                        : null
                  )
                )
              : null,

            showRepoBar && model.creatingPr
              ? h.div
                  .class("grid grid-cols-1 gap-2 rounded-lg border border-default bg-surface p-2.5 sm:grid-cols-4")
                  .children(
                    Input(h, {
                      value: model.prRepoSlug,
                      placeholder: "owner/repo",
                      size: "xs",
                      ariaLabel: "PR repository",
                      onInput: (value) => ProjectThreadDetailMessage.UpdatedPrRepo({ value })
                    }),
                    Input(h, {
                      value: model.prNumber,
                      placeholder: "PR # (blank = create)",
                      size: "xs",
                      ariaLabel: "PR number",
                      onInput: (value) => ProjectThreadDetailMessage.UpdatedPrNumber({ value })
                    }),
                    Input(h, {
                      value: model.prTitle,
                      placeholder: "PR title",
                      size: "xs",
                      ariaLabel: "PR title",
                      onInput: (value) => ProjectThreadDetailMessage.UpdatedPrTitle({ value })
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      loading: model.sending,
                      onClick: ProjectThreadDetailMessage.SubmittedCreatePr(),
                      children: model.prNumber.trim().length > 0 ? "Track PR" : "Create PR"
                    })
                  )
              : null,

            h.div.class("flex items-end gap-2").children(
              h.div.class("flex-1").children(
                Textarea(h, {
                  value: model.steerText,
                  placeholder: "Ask anything",
                  rows: 1,
                  maxRows: 4,
                  autoResize: true,
                  size: "sm",
                  attrs: {
                    "aria-label": "Message this thread",
                    "data-testid": "thread-steer-input"
                  },
                  onInput: (value) => ProjectThreadDetailMessage.UpdatedSteerText({ value }),
                  onKeyDown: ({ key, shift }) =>
                    key === "Enter" && !shift
                      ? ProjectThreadDetailMessage.SubmittedSteer()
                      : undefined
                })
              ),
              running
                ? Button(h, {
                    color: "danger",
                    variant: "soft",
                    size: "sm",
                    uniform: true,
                    attrs: { "aria-label": "Stop thread" },
                    onClick: ProjectThreadDetailMessage.ClickedStop(),
                    children: Icon(h, { name: "stop", size: 14 })
                  })
                : null,
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                loading: model.sending,
                disabled: model.steerText.trim().length === 0,
                attrs: { "data-testid": "thread-steer-send-btn" },
                onClick: ProjectThreadDetailMessage.SubmittedSteer(),
                children: Icon(h, { name: "arrow-up", size: 14 })
              })
            )
          )
      )
  }
})
