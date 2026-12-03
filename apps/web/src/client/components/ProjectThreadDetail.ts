import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  defaultHarnessForProvider,
  formatShortModelName,
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountPublic,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import {
  ProjectPullRequest,
  ProjectThreadSummary
} from "@openagentsinc/shared/teams-projects.ts"
import { McpElicitationResolvedState } from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  ControlledPopover,
  Input,
  LoadingIndicator,
  Select,
  Switch,
  Textarea
} from "@openagentsinc/ui/primitives"
import { PlanDesktopHostOption } from "@openagentsinc/ui/workbench"
import { buildComposerModelOptions } from "@openagentsinc/ui/composer"
import {
  CallMcpAppToolCommand,
  CommandAck,
  HandoffTargetCommand,
  MergePullRequestCommand,
  OpenExternalLinkCommand,
  PatchProjectThreadCommand,
  PatchPullRequestCommand,
  RespondMcpElicitationCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand,
  SwitchProviderCommand,
  UpsertPullRequestCommand
} from "../commands/SessionCommands.ts"
import { SessionStream } from "../queries/SessionStream.ts"
import { ApprovalCard } from "./ApprovalCard.ts"
import { renderTodosPanel } from "@openagentsinc/ui/ai"
import { renderTranscript } from "@openagentsinc/ui/ai"

export const ProjectThreadDetailProps = Schema.Struct({
  projectId: Schema.String,
  defaultRepoSlug: Schema.String,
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
  SwitchedThreadModel: { value: Schema.String },
  SwitchedThreadTarget: { value: Schema.String },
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
      return "info"
    case "ready_for_review":
      return "success"
    case "working":
      return "warning"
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
      return "Ready for review"
    case "working":
      return "Working"
    case "resolved":
      return "Resolved"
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
    SwitchedThreadModel: ($, { value }) => {
      const sep = value.indexOf("::")
      if (sep <= 0) return $.model
      const providerAccountId = value.slice(0, sep)
      const modelId = value.slice(sep + 2)
      if (!modelId) return $.model
      const acct = ($.props.providerAccounts ?? []).find(
        (a) => a.providerAccountId === providerAccountId
      )
      const harness = acct ? defaultHarnessForProvider(acct.provider) : "oa-worker"
      return $.evolve({ sending: true, error: null }).run(
        Command.map(
          SwitchProviderCommand.make({
            sessionId: $.props.thread.conversationId,
            model: modelId,
            providerAccountId,
            harness,
            effort: $.props.thread.effort || $.props.effort
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      )
    },
    SwitchedThreadTarget: ($, { value }) => {
      const target: "cloud" | "desktop" = value === "cloud" ? "cloud" : "desktop"
      const desktopHostId = value.startsWith("desktop::")
        ? value.slice("desktop::".length).trim()
        : undefined
      return $.evolve({ sending: true, error: null }).run(
        Command.map(
          HandoffTargetCommand.make({
            sessionId: $.props.thread.conversationId,
            target,
            ...(desktopHostId ? { desktopHostId } : {}),
            branchName: $.props.thread.branchName
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      )
    },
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
        return $.evolve({ error: "Leave PR # blank to create on GitHub, or enter a valid PR number." })
      }
      return $.evolve({ sending: true, error: null }).run(
        Command.map(
          UpsertPullRequestCommand.make({
            projectId: $.props.projectId,
            conversationId: $.props.thread.conversationId,
            repoSlug,
            ...(prNumber !== undefined ? { prNumber: Math.floor(prNumber) } : { createOnGitHub: true }),
            title,
            branchName: $.props.thread.branchName,
            status: "open"
          }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      )
    },
    DecidedMcpElicitation: (
      $,
      {
        messageId,
        requestKey,
        mode,
        action,
        contentJson,
        connectorId,
        toolName,
        requestState,
        toolArgumentsJson,
        running,
        activeTurn
      }
    ) => {
      const stateKey = `${messageId}:${requestKey}`
      const nextErrors = { ...$.model.mcpElicitationErrors }
      delete nextErrors[stateKey]
      return $.evolve({
        submittingMcpElicitationKey: stateKey,
        mcpElicitationErrors: nextErrors
      }).run(
        Command.map(
          RespondMcpElicitationCommand.make({
            sessionId: $.props.thread.conversationId,
            projectId: $.props.projectId,
            ...(connectorId !== undefined ? { connectorId } : {}),
            ...(toolName !== undefined ? { toolName } : {}),
            requestKey,
            mode,
            action,
            ...(contentJson !== undefined ? { contentJson } : {}),
            ...(requestState !== undefined ? { requestState } : {}),
            ...(toolArgumentsJson !== undefined ? { toolArgumentsJson } : {}),
            running,
            activeTurn
          }),
          (result) =>
            ProjectThreadDetailMessage.SettledMcpElicitation({
              stateKey,
              mode,
              action,
              result
            })
        )
      )
    },
    SettledMcpElicitation: ($, { stateKey, mode, action, result }) => {
      const clearSubmitting =
        $.model.submittingMcpElicitationKey === stateKey
          ? null
          : $.model.submittingMcpElicitationKey
      if (result._tag === "Ok") {
        const nextResolved: McpElicitationResolvedState =
          mode === "oauth" && action === "accept"
            ? "signed_in"
            : action === "accept"
              ? "accepted"
              : action === "decline"
                ? "declined"
                : "cancelled"
        const nextErrors = { ...$.model.mcpElicitationErrors }
        delete nextErrors[stateKey]
        return $.evolve({
          submittingMcpElicitationKey: clearSubmitting,
          resolvedMcpElicitations: {
            ...$.model.resolvedMcpElicitations,
            [stateKey]: nextResolved
          },
          mcpElicitationErrors: nextErrors
        })
      }
      return $.evolve({
        submittingMcpElicitationKey: clearSubmitting,
        mcpElicitationErrors: {
          ...$.model.mcpElicitationErrors,
          [stateKey]: result.message
        }
      })
    },
    RequestedMcpAppToolCall: ($, { connectorId, toolName, argumentsJson, running, activeTurn }) =>
      $.run(
        Command.map(
          CallMcpAppToolCommand.make({
            sessionId: $.props.thread.conversationId,
            projectId: $.props.projectId,
            ...(connectorId !== undefined ? { connectorId } : {}),
            toolName,
            argumentsJson,
            running,
            activeTurn
          }),
          () => Component.noop
        )
      ),
    SentMcpAppMessage: ($, { text, running, activeTurn }) => {
      const cleaned = text.trim()
      if (cleaned.length === 0) return $.model
      return $.run(
        Command.map(
          running
            ? SteerCommand.make({
              sessionId: $.props.thread.conversationId,
              steer: cleaned,
              turn: activeTurn > 0 ? activeTurn : 1
            })
            : StartTurnCommand.make({
              sessionId: $.props.thread.conversationId,
              task: cleaned,
              model: $.props.thread.model || $.props.model,
              effort: $.props.thread.effort || $.props.effort,
              gated: false,
              projectId: $.props.projectId
            }),
          (result) => ProjectThreadDetailMessage.SettledCommand({ result })
        )
      )
    },
    RequestedMcpAppOpenLink: ($, { url }) =>
      $.run(OpenExternalLinkCommand.make({ url }))
  },
  view: (h, model) => {
    const props = h.props
    const thread = props.thread
    const sessionRes = h.queries.session
    const snapshot = AsyncResult.isSuccess(sessionRes) ? sessionRes.value : null
    const messages = snapshot?.messages ?? []
    const running = snapshot?.status === "running" || snapshot?.status === "waiting_approval"
    const primaryPr: ProjectPullRequest | undefined = thread.prs[0]
    const catalog = buildComposerModelOptions(props.providerAccounts).filter(
      (o) => o.status !== "disconnected" && o.status !== "needs_reauth" && o.status !== "error"
    )
    const activeProviderAccountId =
      snapshot?.providerAccountId ?? thread.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID
    const activeModelId = snapshot?.model || thread.model || props.model
    const currentModelVal = `${activeProviderAccountId}::${activeModelId}`
    const modelItems = catalog.map((o) => {
      const acctId = o.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID
      const prefix = o.providerKind === "openagents" ? "Managed" : o.provider.slice(0, 18)
      return {
        value: `${acctId}::${o.id}`,
        label: `${prefix} · ${o.label}`
      }
    })
    const resolvedModelItems = modelItems.some((i) => i.value === currentModelVal)
      ? modelItems
      : [
          { value: currentModelVal, label: formatShortModelName(activeModelId) },
          ...modelItems
        ]
    const hosts = props.desktopHosts ?? []
    const activeTarget = snapshot?.executionTarget ?? thread.executionTarget
    const activeHostId = snapshot?.desktopHostId ?? thread.desktopHostId ?? null
    const currentTargetVal =
      activeTarget === "desktop" && activeHostId ? `desktop::${activeHostId}` : activeTarget
    const targetItems = [
      { value: "cloud", label: "Cloud" },
      ...(hosts.length > 0
        ? hosts.map((host) => ({
            value: `desktop::${host.id}`,
            label: host.online ? `${host.label} (Local)` : `${host.label} (offline)`,
            ...(!host.online ? { disabled: true } : {})
          }))
        : [{ value: "desktop", label: "Desktop", disabled: true }])
    ]
    const resolvedTargetItems = targetItems.some((i) => i.value === currentTargetVal)
      ? targetItems
      : [
          ...targetItems,
          { value: currentTargetVal, label: activeTarget === "desktop" ? "Desktop" : "Cloud" }
        ]

    return h.div
      .attrs({ "data-testid": `project-thread-detail-${thread.conversationId}` })
      .class("flex min-h-0 flex-1 flex-col overflow-hidden")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3.5 py-2.5").children(
          h.div.class("flex min-w-0 items-center gap-1.5").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              attrs: { "data-testid": "thread-detail-back-btn" },
              onClick: ProjectThreadDetailMessage.ClickedBack(),
              children: [Icon(h, { name: "chevron-left", size: 13 }), h.span("Threads")]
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
            Badge(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              children: thread.executionTarget === "desktop" ? "Desktop" : "Cloud"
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
              attrs: { "data-testid": "thread-open-full-btn", title: "Open full session view" },
              onClick: ProjectThreadDetailMessage.ClickedOpenFullSession(),
              children: Icon(h, { name: "external-link", size: 12 })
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
              LoadingIndicator(h, { size: 16, label: "Loading thread stream" })
            )
            : messages.length === 0
              ? h.div.class("flex flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center").children(
                thread.triageState === "working" || running
                  ? LoadingIndicator(h, { size: 16, label: "Starting thread…" })
                  : Icon(h, { name: "git-branch", size: 18, className: "text-tertiary" }),
                h.span.class("text-xs font-medium text-primary").children(thread.title),
                h.span.class("font-mono text-[11px] text-tertiary").children(thread.branchName),
                h.p.class("max-w-sm text-xs text-secondary").children(
                  thread.triageSummary.length > 0
                    ? thread.triageSummary
                    : thread.triageState === "working" || running
                      ? "Thread is starting up. Messages will appear here live."
                      : "No messages in this thread yet. Send a prompt below to start work on this branch."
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
                onMcpElicitationDecision: (payload) =>
                  ProjectThreadDetailMessage.DecidedMcpElicitation({
                    ...payload,
                    running,
                    activeTurn: snapshot?.activeTurn ?? 1
                  }),
                onMcpAppToolCall: (payload) =>
                  ProjectThreadDetailMessage.RequestedMcpAppToolCall({
                    ...(payload.connectorId !== undefined ? { connectorId: payload.connectorId } : {}),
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

        // Branch, PR & CI Monitoring Footer Bar
        h.div
          .attrs({ "data-testid": "thread-pr-footer" })
          .class("flex flex-col gap-2 border-t border-subtle bg-surface-secondary px-3.5 py-2.5")
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-2 text-xs").children(
              h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
                h.span.class("inline-flex items-center gap-1 font-mono text-[11px] text-secondary").children(
                  Icon(h, { name: "git-branch", size: 12 }),
                  h.span(snapshot?.branchName || thread.branchName)
                ),
                Select(h, {
                  key: `thread-model-${thread.conversationId}`,
                  props: {
                    value: currentModelVal,
                    items: resolvedModelItems,
                    size: "2xs",
                    variant: "outline",
                    disabled: model.sending,
                    ariaLabel: "Switch thread model with portable context handoff",
                    testId: "thread-detail-model-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => ProjectThreadDetailMessage.SwitchedThreadModel({ value })
                  }
                }),
                Select(h, {
                  key: `thread-target-${thread.conversationId}`,
                  props: {
                    value: currentTargetVal,
                    items: resolvedTargetItems,
                    size: "2xs",
                    variant: "outline",
                    disabled: model.sending,
                    ariaLabel: "Hand off thread between Cloud and Desktop",
                    testId: "thread-detail-target-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => ProjectThreadDetailMessage.SwitchedThreadTarget({ value })
                  }
                }),
                primaryPr
                  ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                    Badge(h, {
                      color: primaryPr.status === "merged" ? "discovery" : "info",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      children: `${primaryPr.repoSlug.split("/").pop()} #${primaryPr.prNumber} · ${primaryPr.status}`
                    }),
                    primaryPr.additions > 0 || primaryPr.deletions > 0
                      ? h.span.class("font-mono text-[11px] text-tertiary").children(
                        `+${primaryPr.additions} -${primaryPr.deletions}`
                      )
                      : null
                  )
                  : null
              ),

              h.div.class("flex shrink-0 items-center gap-1.5").children(
                primaryPr
                  ? ControlledPopover(h, {
                    key: `ci-popover-${primaryPr.id}`,
                    open: model.ciPopoverOpen,
                    triggerLabel: "CI monitoring",
                    triggerSize: "2xs",
                    triggerVariant: "outline",
                    title: "CI monitoring",
                    description: `${primaryPr.ciPassed} passed · ${primaryPr.ciInProgress} running · ${primaryPr.ciFailed} failed`,
                    side: "top",
                    align: "end",
                    testId: "thread-ci-monitoring-btn",
                    onOpenChange: (open) => ProjectThreadDetailMessage.ToggledCiPopover({ open }),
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
                  : null,
                !primaryPr
                  ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "2xs",
                    attrs: { "data-testid": "thread-create-pr-btn" },
                    onClick: ProjectThreadDetailMessage.ToggledCreatePrForm(),
                    children: [Icon(h, { name: "git-branch", size: 12 }), h.span("Create PR")]
                  })
                  : null
              )
            ),

            model.creatingPr
              ? h.div.class("grid grid-cols-1 gap-2 rounded-lg border border-default bg-surface p-2.5 sm:grid-cols-4").children(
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
                  placeholder: "Steer this thread…",
                  rows: 1,
                  maxRows: 4,
                  autoResize: true,
                  size: "sm",
                  attrs: {
                    "aria-label": "Steer this thread",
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
                  children: Icon(h, { name: "stop", size: 13 })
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
