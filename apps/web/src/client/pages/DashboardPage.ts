import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  CopyButton,
  ExecutionRail,
  Icon,
  MarkdownView,
  Reasoning,
  RingGlyph,
  type SidebarTeamAction,
  SidebarTeamSwitcher,
  WorkspaceDashboard
} from "@openagentsinc/ui"
import { renderSidebarThreadList } from "@openagentsinc/ui/workbench"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { buildWorkspaceSidebarThreads } from "../app/sidebarHelpers.ts"
import { UpdateConversationMetaCommand } from "../commands/SessionCommands.ts"
import { streamLivePlaygroundCompletion } from "../lib/playgroundStream.ts"
import {
  AccountBalancesQuery,
  ConversationsStreamQuery,
  ProjectsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"
import {
  buildOutgoingMessages,
  DashboardSyncEventSchema,
  DashboardTurnSchema,
  dashboardThreadScrollPinSubscription,
  DEFAULT_GITHUB_TOOL_NAMES,
  deriveDashboardConversationTitle,
  executeDashboardGitHubTool,
  fetchDashboardCreditsBalanceMicros,
  fetchDashboardGitHubTools,
  firstNameFromLabel,
  FocusDashboardComposerCommand,
  formatDashboardToolLabel,
  formatGitHubToolSummary,
  formatTtft,
  loadDashboardConversation,
  mintDashboardConversationId,
  persistDashboardTurnToCloud,
  resolveDashboardThreadScroller,
  scrollDashboardScrollerToBottom,
  type DashboardSyncEvent,
  type DashboardToolCall,
  type DashboardTurn
} from "./dashboardHelpers.ts"
import {
  fetchReadyHostedModelIds,
  HOSTED_QWEN4_MODELS as DASHBOARD_MODELS,
  PSIONIC_INKLING_2_MINI_MODEL,
  PSIONIC_QWEN4_TEE_MODEL,
  resolveReadyHostedModels
} from "./projectUiShared.ts"

const ScrollDashboardThreadCommand = Command.make(
  "dashboard/ScrollThreadBottom",
  {
    args: { force: Schema.Boolean },
    mode: "switch"
  },
  ({ force }) =>
    Effect.gen(function* () {
      let pendingForce = force
      const immediate = resolveDashboardThreadScroller()
      if (immediate !== null) {
        scrollDashboardScrollerToBottom(immediate, pendingForce)
        pendingForce = false
      }
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        yield* Effect.callback<void>((resume) => {
          let frame2 = 0
          const frame1 = window.requestAnimationFrame(() => {
            const afterFrame1 = resolveDashboardThreadScroller()
            if (afterFrame1 !== null) {
              scrollDashboardScrollerToBottom(afterFrame1, pendingForce)
              pendingForce = false
            }
            frame2 = window.requestAnimationFrame(() => {
              const afterFrame2 = resolveDashboardThreadScroller()
              if (afterFrame2 !== null) {
                scrollDashboardScrollerToBottom(afterFrame2, pendingForce)
              }
              resume(Effect.void)
            })
          })
          return Effect.sync(() => {
            window.cancelAnimationFrame(frame1)
            if (frame2 !== 0) window.cancelAnimationFrame(frame2)
          })
        })
      }
      return DashboardMessage.Noop()
    })
)

const PersistDashboardTurnCommand = Command.make(
  "dashboard/PersistTurn",
  {
    args: {
      operation: Schema.String,
      conversationId: Schema.String,
      turnId: Schema.String,
      title: Schema.String,
      model: Schema.String,
      teamId: Schema.NullOr(Schema.String),
      events: Schema.Array(DashboardSyncEventSchema)
    },
    mode: "queue"
  },
  (args) =>
    persistDashboardTurnToCloud({
      operation: args.operation,
      conversationId: args.conversationId,
      turnId: args.turnId,
      title: args.title,
      model: args.model,
      teamId: args.teamId,
      events: args.events
    }).pipe(
      Effect.map((ok) => (ok ? DashboardMessage.RefreshedSidebar() : DashboardMessage.Noop()))
    )
)

const buildAssistantSyncEvents = (
  turn: DashboardTurn | undefined,
  stopped: boolean
): Array<DashboardSyncEvent> => {
  if (turn === undefined) return []
  const events: Array<DashboardSyncEvent> = []
  if (turn.reasoning.trim().length > 0) {
    events.push({ kind: "thinking_delta", text: turn.reasoning })
  }
  for (const tc of turn.toolCalls) {
    events.push({
      kind: "tool_call",
      toolId: tc.id,
      toolName: tc.name,
      toolArgs: tc.argumentsJson
    })
    if (tc.status === "done" || tc.status === "failed") {
      events.push({
        kind: "tool_result",
        toolId: tc.id,
        toolName: tc.name,
        text: tc.output,
        failed: tc.status === "failed"
      })
    }
  }
  if (turn.text.length > 0) {
    events.push({ kind: "text_delta", text: turn.text })
  }
  if (turn.error !== undefined && turn.error.trim().length > 0) {
    events.push({ kind: "failed", text: turn.error.trim() })
  } else {
    events.push({ kind: stopped ? "cancelled" : "completed", stopReason: stopped ? "cancelled" : "end_turn" })
  }
  return events
}

export const DashboardPageProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean),
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String),
  creditsLabel: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean),
  githubLogin: Schema.optional(Schema.NullOr(Schema.String)),
  simpleDec14Launch: Schema.optional(Schema.Boolean),
  initialConversationId: Schema.optional(Schema.NullOr(Schema.String))
})

const DashboardNavSchema = Schema.Literals(["home", "projects"])

const DashboardModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeNav: DashboardNavSchema,
  localTeamId: Schema.NullOr(Schema.String),
  localTeamTouched: Schema.Boolean,
  conversationId: Schema.NullOr(Schema.String),
  syncedRouteConvId: Schema.NullOr(Schema.String),
  conversationTitle: Schema.String,
  loadedConversationId: Schema.NullOr(Schema.String),
  messages: Schema.Array(DashboardTurnSchema),
  selectedModel: Schema.String,
  readyModelIds: Schema.NullOr(Schema.Array(Schema.String)),
  streaming: Schema.Boolean,
  activeRunId: Schema.Number,
  activeAssistantId: Schema.NullOr(Schema.String),
  activeBillingTeamId: Schema.NullOr(Schema.String),
  balanceRefresh: Schema.Number,
  fetchedCreditsMicros: Schema.NullOr(Schema.Number),
  githubLoadedKey: Schema.NullOr(Schema.String),
  githubConnectedOverride: Schema.NullOr(Schema.Boolean),
  githubLoginOverride: Schema.NullOr(Schema.String),
  githubToolNames: Schema.Array(Schema.String),
  githubToolDefinitions: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  disabledGitHubToolNames: Schema.Array(Schema.String),
  sidebarRefresh: Schema.Number,
  collapsedInboxShelves: Schema.Array(Schema.String)
})

const DashboardMessage = UiSchema.TaggedEnum({
  Noop: {},
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SelectedNav: { nav: DashboardNavSchema },
  SelectedConversation: { id: Schema.String },
  SyncedRouteConversation: { id: Schema.NullOr(Schema.String) },
  LoadedConversation: {
    id: Schema.String,
    title: Schema.String,
    model: Schema.NullOr(Schema.String),
    turns: Schema.Array(DashboardTurnSchema)
  },
  LoadedCreditsBalance: { balanceUsdMicros: Schema.NullOr(Schema.Number) },
  ToggledInboxShelf: { shelf: Schema.String },
  ToggledInboxPin: { id: Schema.String, pinned: Schema.Boolean },
  ToggledInboxSnooze: { id: Schema.String, snoozed: Schema.Boolean },
  ToggledInboxSettle: { id: Schema.String, settled: Schema.Boolean },
  RefreshedSidebar: {},
  PickedTeam: { teamId: Schema.NullOr(Schema.String) },
  PickedTeamAction: { action: Schema.Literals(["settings", "teams", "sign-out"]) },
  SubmittedPrompt: {
    prompt: Schema.String,
    disabledToolIds: Schema.optional(Schema.Array(Schema.String)),
    billingTeamId: Schema.optional(Schema.NullOr(Schema.String))
  },
  TypedDraft: {},
  ChangedModel: { model: Schema.String },
  LoadedReadyModels: { readyIds: Schema.Array(Schema.String) },
  LoadedGitHubTools: {
    key: Schema.String,
    connected: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    toolNames: Schema.Array(Schema.String),
    toolDefinitions: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
  },
  ToggledToolCallDetails: {
    turnId: Schema.String,
    callId: Schema.String,
    expanded: Schema.Boolean
  },
  StoppedStream: {},
  StartedNewChat: {},
  ReceivedHeaders: {
    runId: Schema.Number,
    tee: Schema.Boolean,
    planeLabel: Schema.optional(Schema.String)
  },
  ReceivedDelta: {
    runId: Schema.Number,
    content: Schema.optional(Schema.String),
    reasoning: Schema.optional(Schema.String),
    ttftMs: Schema.optional(Schema.Number),
    tokensPerSec: Schema.optional(Schema.Number)
  },
  ReceivedToolCallStarted: {
    runId: Schema.Number,
    callId: Schema.String,
    name: Schema.String,
    argumentsJson: Schema.String
  },
  ReceivedToolCallCompleted: {
    runId: Schema.Number,
    callId: Schema.String,
    name: Schema.String,
    argumentsJson: Schema.String,
    output: Schema.String,
    isError: Schema.Boolean
  },
  CompletedStream: {
    runId: Schema.Number,
    ttftMs: Schema.optional(Schema.Number),
    tokensPerSec: Schema.optional(Schema.Number),
    tee: Schema.Boolean,
    planeLabel: Schema.optional(Schema.String)
  },
  FailedStream: {
    runId: Schema.Number,
    message: Schema.String,
    actionLabel: Schema.optional(Schema.String),
    actionHref: Schema.optional(Schema.String)
  }
})

const DashboardEmit = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SubmittedPrompt: { prompt: Schema.String },
  SelectedConversation: { id: Schema.String },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  OpenedTeams: {},
  OpenedSettings: {},
  RequestedSignOut: {}
})

const updateAssistantTurn = (
  messages: ReadonlyArray<DashboardTurn>,
  assistantId: string | null,
  fn: (turn: DashboardTurn) => DashboardTurn
): Array<DashboardTurn> =>
  messages.map((turn) => (turn.id === assistantId ? fn(turn) : turn))

export const DashboardPage = Html.component({
  name: "DashboardPage",
  props: DashboardPageProps,
  model: DashboardModel,
  message: DashboardMessage,
  events: DashboardEmit,
  queries: {
    teams: {
      query: TeamsQuery,
      args: ({ props }) => (props.signedIn === true ? { refresh: 0 } : undefined)
    },
    projects: {
      query: ProjectsQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              refresh: model.sidebarRefresh,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null)
            }
          : undefined
    },
    conversations: {
      query: ConversationsStreamQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              archived: false,
              refresh: model.sidebarRefresh,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null),
              projectId: null
            }
          : undefined
    },
    balance: {
      query: AccountBalancesQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              refresh: model.balanceRefresh,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null)
            }
          : undefined
    },
    personalBalance: {
      query: AccountBalancesQuery,
      args: ({ model, props }) => {
        if (props.signedIn !== true) return undefined
        const activeTeam = model.localTeamTouched
          ? model.localTeamId
          : (props.activeTeamId ?? null)
        return activeTeam !== null ? { refresh: model.balanceRefresh, teamId: null } : undefined
      }
    },
    usage: {
      query: UsageSummaryQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              refresh: model.balanceRefresh,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null)
            }
          : undefined
    }
  }
}).make({
  init: ({ props }) => ({
    sidebarOpen: props.sidebarOpen ?? true,
    activeNav: "home" as const,
    localTeamId: props.activeTeamId ?? null,
    localTeamTouched: false,
    conversationId: props.initialConversationId ?? null,
    syncedRouteConvId: props.initialConversationId ?? null,
    conversationTitle: "",
    loadedConversationId: null,
    messages: [],
    selectedModel: PSIONIC_QWEN4_TEE_MODEL,
    readyModelIds: null,
    streaming: false,
    activeRunId: 0,
    activeAssistantId: null,
    activeBillingTeamId: null,
    balanceRefresh: 0,
    fetchedCreditsMicros: null,
    githubLoadedKey: null,
    githubConnectedOverride: null,
    githubLoginOverride: null,
    githubToolNames: [],
    githubToolDefinitions: [],
    disabledGitHubToolNames: [],
    sidebarRefresh: 0,
    collapsedInboxShelves: []
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof DashboardMessage.Type>> = []
    if (model.messages.length > 0) {
      subs.push(dashboardThreadScrollPinSubscription)
    }
    const routeConvId = props.initialConversationId ?? null
    if (
      props.simpleDec14Launch === true &&
      !model.streaming &&
      routeConvId !== model.syncedRouteConvId
    ) {
      subs.push(
        Subscription.make(
          `dashboard/sync-route-conv:${routeConvId ?? "new"}`,
          Stream.succeed(DashboardMessage.SyncedRouteConversation({ id: routeConvId }))
        )
      )
    }
    if (
      props.signedIn === true &&
      model.conversationId !== null &&
      model.loadedConversationId !== model.conversationId &&
      !model.streaming
    ) {
      const targetId = model.conversationId
      subs.push(
        Subscription.make(
          `dashboard/load-conv:${targetId}`,
          Stream.fromEffect(loadDashboardConversation(targetId)).pipe(
            Stream.map((loaded) =>
              DashboardMessage.LoadedConversation({
                id: loaded.id,
                title: loaded.title,
                model: loaded.model,
                turns: [...loaded.turns]
              })
            )
          )
        )
      )
    }
    if (props.signedIn === true) {
      subs.push(
        Subscription.make(
          `dashboard/credits-status:${model.balanceRefresh}`,
          Stream.fromEffect(fetchDashboardCreditsBalanceMicros()).pipe(
            Stream.map((balanceUsdMicros) =>
              DashboardMessage.LoadedCreditsBalance({ balanceUsdMicros })
            )
          )
        )
      )
    }
    const ghKey = `${props.signedIn === true ? "authed" : "anon"}:${props.githubConnected === true ? "1" : "0"}:${props.githubLogin ?? ""}`
    if (props.signedIn === true && model.githubLoadedKey !== ghKey) {
      subs.push(
        Subscription.make(
          `dashboard/github-tools:${ghKey}`,
          Stream.fromEffect(fetchDashboardGitHubTools()).pipe(
            Stream.map((res) =>
              DashboardMessage.LoadedGitHubTools({
                key: ghKey,
                connected: res.connected,
                login: res.login,
                toolNames: [...res.toolNames],
                toolDefinitions: [...res.toolDefinitions]
              })
            )
          )
        )
      )
    }
    if (model.readyModelIds === null) {
      subs.push(
        Subscription.make(
          "dashboard/ready-models",
          Stream.fromEffect(fetchReadyHostedModelIds()).pipe(
            Stream.map((readyIds) => DashboardMessage.LoadedReadyModels({ readyIds: [...readyIds] }))
          )
        )
      )
    }
    if (!model.streaming || model.activeRunId <= 0) {
      return subs
    }
    const runId = model.activeRunId
    const effectiveGhConnected =
      model.githubConnectedOverride !== null
        ? model.githubConnectedOverride
        : props.githubConnected === true
    const effectiveGhLogin =
      model.githubConnectedOverride !== null
        ? model.githubLoginOverride
        : (props.githubLogin ?? null)
    const disabledSet = new Set(model.disabledGitHubToolNames)
    const enabledToolNames = model.githubToolNames.filter((n) => !disabledSet.has(n))
    const outgoing = buildOutgoingMessages(
      model.selectedModel,
      model.messages,
      model.activeAssistantId,
      {
        connected: effectiveGhConnected,
        login: effectiveGhLogin,
        toolNames: enabledToolNames
      }
    )
    if (!outgoing.some((m) => m.role !== "system")) {
      return subs
    }
    const isTeeModel =
      model.selectedModel === PSIONIC_QWEN4_TEE_MODEL ||
      model.selectedModel === PSIONIC_INKLING_2_MINI_MODEL
    const filteredDefs = model.githubToolDefinitions.filter((def) => {
      const fn = def["function"]
      const fnName =
        typeof fn === "object" && fn !== null && !Array.isArray(fn)
          ? (fn as Record<string, unknown>)["name"]
          : undefined
      return typeof fnName !== "string" || !disabledSet.has(fnName)
    })
    const activeTools =
      effectiveGhConnected && filteredDefs.length > 0
        ? filteredDefs
        : undefined
    subs.push(
      Subscription.make(
        `dashboard/psionic-qwen4-stream:${runId}`,
        streamLivePlaygroundCompletion({
          model: model.selectedModel,
          messages: outgoing,
          reasoningEffort: "low",
          zdr: isTeeModel,
          ...(model.activeBillingTeamId !== null ? { teamId: model.activeBillingTeamId } : {}),
          endpoint: "/api/v1/chat/completions",
          ...(activeTools !== undefined
            ? {
                tools: activeTools,
                executeToolCall: executeDashboardGitHubTool
              }
            : {})
        }).pipe(
          Stream.map((ev) => {
            if (ev._tag === "Headers") {
              return DashboardMessage.ReceivedHeaders({
                runId,
                tee: ev.tee,
                planeLabel: ev.planeLabel
              })
            }
            if (ev._tag === "Delta") {
              return DashboardMessage.ReceivedDelta({
                runId,
                content: ev.content,
                reasoning: ev.reasoning,
                ttftMs: ev.ttftMs,
                tokensPerSec: ev.tokensPerSec
              })
            }
            if (ev._tag === "ToolCallStarted") {
              return DashboardMessage.ReceivedToolCallStarted({
                runId,
                callId: ev.callId,
                name: ev.name,
                argumentsJson: ev.argumentsJson
              })
            }
            if (ev._tag === "ToolCallCompleted") {
              return DashboardMessage.ReceivedToolCallCompleted({
                runId,
                callId: ev.callId,
                name: ev.name,
                argumentsJson: ev.argumentsJson,
                output: ev.output,
                isError: ev.isError
              })
            }
            if (ev._tag === "Done") {
              return DashboardMessage.CompletedStream({
                runId,
                ttftMs: ev.ttftMs,
                tokensPerSec: ev.tokensPerSec,
                tee: ev.tee,
                planeLabel: ev.planeLabel
              })
            }
            if (ev._tag === "Failed") {
              return DashboardMessage.FailedStream({
                runId,
                message: ev.message,
                actionLabel: ev.actionLabel,
                actionHref: ev.actionHref
              })
            }
            return DashboardMessage.Noop()
          })
        )
      )
    )
    return subs
  },
  update: {
    Noop: ($) => $.model,
    ToggledSidebar: ($) =>
      $.evolve({ sidebarOpen: !$.model.sidebarOpen }).emit(DashboardEmit.ToggledSidebar()),
    OpenedCommandPalette: ($) => $.emit(DashboardEmit.OpenedCommandPalette()),
    SelectedConversation: ($, { id }) =>
      $.props.simpleDec14Launch === true
        ? $.evolve({
            activeNav: "home" as const,
            conversationId: id,
            conversationTitle: "",
            loadedConversationId: null,
            messages: [],
            streaming: false,
            activeAssistantId: null
          }).run(
            Command.map(
              Router.push(AppRoute, AppRoute.Conversation({ params: { id } })),
              () => Component.noop
            )
          )
        : $.emit(DashboardEmit.SelectedConversation({ id })),
    SyncedRouteConversation: ($, { id }) =>
      id === $.model.conversationId
        ? $.evolve({ syncedRouteConvId: id })
        : $.evolve({
            activeNav: "home" as const,
            conversationId: id,
            syncedRouteConvId: id,
            conversationTitle: "",
            loadedConversationId: null,
            messages: [],
            streaming: false,
            activeAssistantId: null
          }),
    LoadedConversation: ($, { id, title, model: savedModel, turns }) => {
      if ($.model.conversationId !== id || $.model.streaming) return $.model
      const nextModel =
        savedModel !== null && DASHBOARD_MODELS.some((m) => m.id === savedModel)
          ? savedModel
          : $.model.selectedModel
      return $.evolve({
        loadedConversationId: id,
        conversationTitle: title || $.model.conversationTitle,
        selectedModel: nextModel,
        messages: [...turns]
      }).run(ScrollDashboardThreadCommand.make({ force: true }))
    },
    LoadedCreditsBalance: ($, { balanceUsdMicros }) =>
      balanceUsdMicros !== null
        ? $.evolve({ fetchedCreditsMicros: balanceUsdMicros })
        : $.model,
    ToggledInboxShelf: ($, { shelf }) => {
      const prev = $.model.collapsedInboxShelves
      const next = prev.includes(shelf) ? prev.filter((s) => s !== shelf) : [...prev, shelf]
      return $.evolve({ collapsedInboxShelves: next })
    },
    ToggledInboxPin: ($, { id, pinned }) =>
      $.run(
        Command.map(
          UpdateConversationMetaCommand.make({ id, pinned: !pinned }),
          () => DashboardMessage.RefreshedSidebar()
        )
      ),
    ToggledInboxSnooze: ($, { id, snoozed }) =>
      $.run(
        Command.map(
          UpdateConversationMetaCommand.make({
            id,
            snoozedUntilMs: snoozed ? null : Date.now() + 2 * 60 * 60 * 1000
          }),
          () => DashboardMessage.RefreshedSidebar()
        )
      ),
    ToggledInboxSettle: ($, { id, settled }) =>
      $.run(
        Command.map(
          UpdateConversationMetaCommand.make({
            id,
            settledAtMs: settled ? null : Date.now()
          }),
          () => DashboardMessage.RefreshedSidebar()
        )
      ),
    RefreshedSidebar: ($) => $.evolve({ sidebarRefresh: $.model.sidebarRefresh + 1 }),
    SelectedNav: ($, { nav }) =>
      nav === "home"
        ? $.evolve({
            activeNav: nav,
            conversationId: null,
            conversationTitle: "",
            loadedConversationId: null,
            messages: [],
            streaming: false,
            activeAssistantId: null
          }).run(
            FocusDashboardComposerCommand.make({}),
            ...($.props.simpleDec14Launch === true
              ? [Command.map(Router.push(AppRoute, AppRoute.ChatIndex()), () => Component.noop)]
              : [])
          )
        : $.run(Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)),
    PickedTeam: ($, { teamId }) =>
      $.evolve({ localTeamId: teamId, localTeamTouched: true }).emit(
        DashboardEmit.SelectedTeam({ teamId })
      ),
    PickedTeamAction: ($, { action }) => {
      if (action === "teams") return $.emit(DashboardEmit.OpenedTeams())
      if (action === "settings") return $.emit(DashboardEmit.OpenedSettings())
      return $.emit(DashboardEmit.RequestedSignOut())
    },
    SubmittedPrompt: ($, { billingTeamId, disabledToolIds, prompt }) => {
      const trimmed = prompt.trim()
      if (trimmed.length === 0) return $.model
      const nextRunId = $.model.activeRunId + 1
      const isNewConversation = $.model.conversationId === null
      const convId = $.model.conversationId ?? mintDashboardConversationId()
      const title =
        $.model.conversationTitle.trim().length > 0
          ? $.model.conversationTitle
          : deriveDashboardConversationTitle(trimmed)
      const activeTeamId = $.model.localTeamTouched
        ? $.model.localTeamId
        : ($.props.activeTeamId ?? null)
      const userId = `dash-user-${nextRunId}`
      const assistantId = `dash-asst-${nextRunId}`
      const settledPrev = $.model.messages.map((turn) =>
        turn.streaming ? { ...turn, streaming: false } : turn
      )
      const nextMessages: Array<DashboardTurn> = [
        ...settledPrev,
        {
          id: userId,
          role: "user",
          text: trimmed,
          reasoning: "",
          toolCalls: [],
          streaming: false
        },
        {
          id: assistantId,
          role: "assistant",
          text: "",
          reasoning: "",
          toolCalls: [],
          streaming: true
        }
      ]
      return $.evolve({
        conversationId: convId,
        conversationTitle: title,
        loadedConversationId: convId,
        messages: nextMessages,
        streaming: true,
        activeRunId: nextRunId,
        activeAssistantId: assistantId,
        activeBillingTeamId: billingTeamId ?? null,
        disabledGitHubToolNames: disabledToolIds ? [...disabledToolIds] : []
      }).run(
        ScrollDashboardThreadCommand.make({ force: true }),
        ...($.props.signedIn === true
          ? [
              PersistDashboardTurnCommand.make({
                operation: `dash-u-${convId}-${nextRunId}`,
                conversationId: convId,
                turnId: `turn-${nextRunId}`,
                title,
                model: $.model.selectedModel,
                teamId: activeTeamId,
                events: [
                  { kind: "started" as const },
                  { kind: "user_message" as const, text: trimmed }
                ]
              })
            ]
          : []),
        ...($.props.simpleDec14Launch === true && isNewConversation
          ? [
              Command.map(
                Router.replace(AppRoute, AppRoute.Conversation({ params: { id: convId } })),
                () => Component.noop
              )
            ]
          : [])
      )
    },
    TypedDraft: ($) =>
      $.model.messages.length > 0
        ? $.run(ScrollDashboardThreadCommand.make({ force: false }))
        : $.model,
    ChangedModel: ($, { model }) => {
      const ready = resolveReadyHostedModels($.model.readyModelIds)
      const allowed = ready.length > 0 ? ready : DASHBOARD_MODELS
      return allowed.some((m) => m.id === model) ? $.evolve({ selectedModel: model }) : $.model
    },
    LoadedReadyModels: ($, { readyIds }) => {
      const nextSelected =
        readyIds.length > 0 && !readyIds.includes($.model.selectedModel)
          ? readyIds[0]!
          : $.model.selectedModel
      return $.evolve({
        readyModelIds: readyIds,
        selectedModel: nextSelected
      })
    },
    LoadedGitHubTools: ($, { key, connected, login, toolNames, toolDefinitions }) =>
      $.evolve({
        githubLoadedKey: key,
        githubConnectedOverride: connected,
        githubLoginOverride: login,
        githubToolNames: [...toolNames],
        githubToolDefinitions: [...toolDefinitions]
      }),
    ToggledToolCallDetails: ($, { turnId, callId, expanded }) =>
      $.evolve({
        messages: $.model.messages.map((turn) =>
          turn.id === turnId
            ? {
                ...turn,
                toolCalls: turn.toolCalls.map((tc) =>
                  tc.id === callId ? { ...tc, expanded } : tc
                )
              }
            : turn
        )
      }),
    StoppedStream: ($) => {
      if (!$.model.streaming) return $.model
      const updatedMessages = updateAssistantTurn(
        $.model.messages,
        $.model.activeAssistantId,
        (turn) => ({
          ...turn,
          streaming: false
        })
      )
      const finishedTurn = updatedMessages.find((t) => t.id === $.model.activeAssistantId)
      const syncEvents = buildAssistantSyncEvents(finishedTurn, true)
      const activeTeamId = $.model.localTeamTouched
        ? $.model.localTeamId
        : ($.props.activeTeamId ?? null)
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        balanceRefresh: $.model.balanceRefresh + 1,
        messages: updatedMessages
      }).run(
        ...($.props.signedIn === true && $.model.conversationId !== null && syncEvents.length > 0
          ? [
              PersistDashboardTurnCommand.make({
                operation: `dash-a-${$.model.conversationId}-${$.model.activeRunId}`,
                conversationId: $.model.conversationId,
                turnId: `turn-${$.model.activeRunId}`,
                title: $.model.conversationTitle,
                model: $.model.selectedModel,
                teamId: activeTeamId,
                events: syncEvents
              })
            ]
          : [])
      )
    },
    StartedNewChat: ($) =>
      $.evolve({
        activeNav: "home" as const,
        conversationId: null,
        conversationTitle: "",
        loadedConversationId: null,
        messages: [],
        streaming: false,
        activeAssistantId: null
      }).run(
        FocusDashboardComposerCommand.make({}),
        ...($.props.simpleDec14Launch === true
          ? [Command.map(Router.push(AppRoute, AppRoute.ChatIndex()), () => Component.noop)]
          : [])
      ),
    ReceivedHeaders: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      return $.evolve({
        messages: updateAssistantTurn($.model.messages, $.model.activeAssistantId, (turn) => ({
          ...turn,
          tee: msg.tee,
          ...(msg.planeLabel !== undefined ? { planeLabel: msg.planeLabel } : {})
        }))
      })
    },
    ReceivedDelta: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      const nextMessages = updateAssistantTurn(
        $.model.messages,
        $.model.activeAssistantId,
        (turn) => {
          const hasNewReasoning = msg.reasoning !== undefined && msg.reasoning.length > 0
          const hasNewContent = msg.content !== undefined && msg.content.length > 0
          const needsReasoningGap =
            hasNewReasoning &&
            turn.reasoning.trim().length > 0 &&
            turn.reasoningActive === false &&
            !turn.reasoning.endsWith("\n") &&
            !(msg.reasoning ?? "").startsWith("\n")
          const nextReasoning =
            msg.reasoning !== undefined
              ? `${turn.reasoning}${needsReasoningGap ? "\n\n" : ""}${msg.reasoning}`
              : turn.reasoning
          return {
            ...turn,
            text: msg.content !== undefined ? turn.text + msg.content : turn.text,
            reasoning: nextReasoning,
            reasoningActive: hasNewContent
              ? false
              : hasNewReasoning
                ? true
                : (turn.reasoningActive ?? false),
            ...(msg.ttftMs !== undefined ? { ttftMs: msg.ttftMs } : {}),
            ...(msg.tokensPerSec !== undefined ? { tokensPerSec: msg.tokensPerSec } : {})
          }
        }
      )
      return $.evolve({ messages: nextMessages }).run(
        ScrollDashboardThreadCommand.make({ force: false })
      )
    },
    ReceivedToolCallStarted: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      const nextMessages = updateAssistantTurn(
        $.model.messages,
        $.model.activeAssistantId,
        (turn) => {
          const exists = turn.toolCalls.some((tc) => tc.id === msg.callId)
          const nextCalls: Array<DashboardToolCall> = exists
            ? turn.toolCalls.map((tc) =>
                tc.id === msg.callId
                  ? { ...tc, name: msg.name, argumentsJson: msg.argumentsJson, status: "running" as const }
                  : tc
              )
            : [
                ...turn.toolCalls,
                {
                  id: msg.callId,
                  name: msg.name,
                  argumentsJson: msg.argumentsJson,
                  status: "running" as const,
                  output: "",
                  expanded: false
                }
              ]
          return { ...turn, reasoningActive: false, toolCalls: nextCalls }
        }
      )
      return $.evolve({ messages: nextMessages }).run(
        ScrollDashboardThreadCommand.make({ force: false })
      )
    },
    ReceivedToolCallCompleted: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      const nextMessages = updateAssistantTurn(
        $.model.messages,
        $.model.activeAssistantId,
        (turn) => ({
          ...turn,
          toolCalls: turn.toolCalls.map((tc) =>
            tc.id === msg.callId
              ? {
                  ...tc,
                  name: msg.name,
                  argumentsJson: msg.argumentsJson,
                  status: msg.isError ? ("failed" as const) : ("done" as const),
                  output: msg.output
                }
              : tc
          )
        })
      )
      return $.evolve({ messages: nextMessages }).run(
        ScrollDashboardThreadCommand.make({ force: false })
      )
    },
    CompletedStream: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      const updatedMessages = updateAssistantTurn(
        $.model.messages,
        $.model.activeAssistantId,
        (turn) => ({
          ...turn,
          streaming: false,
          reasoningActive: false,
          tee: msg.tee,
          ...(msg.planeLabel !== undefined ? { planeLabel: msg.planeLabel } : {}),
          ...(msg.ttftMs !== undefined ? { ttftMs: msg.ttftMs } : {}),
          ...(msg.tokensPerSec !== undefined ? { tokensPerSec: msg.tokensPerSec } : {})
        })
      )
      const finishedTurn = updatedMessages.find((t) => t.id === $.model.activeAssistantId)
      const syncEvents = buildAssistantSyncEvents(finishedTurn, false)
      const activeTeamId = $.model.localTeamTouched
        ? $.model.localTeamId
        : ($.props.activeTeamId ?? null)
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        balanceRefresh: $.model.balanceRefresh + 1,
        messages: updatedMessages
      }).run(
        ScrollDashboardThreadCommand.make({ force: false }),
        ...($.props.signedIn === true && $.model.conversationId !== null && syncEvents.length > 0
          ? [
              PersistDashboardTurnCommand.make({
                operation: `dash-a-${$.model.conversationId}-${msg.runId}`,
                conversationId: $.model.conversationId,
                turnId: `turn-${msg.runId}`,
                title: $.model.conversationTitle,
                model: $.model.selectedModel,
                teamId: activeTeamId,
                events: syncEvents
              })
            ]
          : [])
      )
    },
    FailedStream: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        balanceRefresh: $.model.balanceRefresh + 1,
        messages: updateAssistantTurn($.model.messages, $.model.activeAssistantId, (turn) => ({
          ...turn,
          streaming: false,
          reasoningActive: false,
          error: msg.message,
          ...(msg.actionLabel !== undefined ? { actionLabel: msg.actionLabel } : {}),
          ...(msg.actionHref !== undefined ? { actionHref: msg.actionHref } : {})
        }))
      })
    }
  },
  view: (h, model) => {
    const props = h.props
    const firstName = firstNameFromLabel(props.userName)
    const teamsResult = h.queries.teams
    const teams = AsyncResult.isSuccess(teamsResult)
      ? teamsResult.value.teams.map((t) => ({ id: t.id, label: t.name }))
      : []
    const rawActiveTeamId = model.localTeamTouched
      ? model.localTeamId
      : (props.activeTeamId ?? null)
    const activeTeamId =
      rawActiveTeamId !== null &&
      AsyncResult.isSuccess(teamsResult) &&
      teamsResult.value.confirmed !== false &&
      !teams.some((t) => t.id === rawActiveTeamId)
        ? null
        : rawActiveTeamId

    const balance = AsyncResult.isSuccess(h.queries.balance) ? h.queries.balance.value.balance : null
    const personalBalance = AsyncResult.isSuccess(h.queries.personalBalance)
      ? h.queries.personalBalance.value.balance
      : null
    const usage = AsyncResult.isSuccess(h.queries.usage) ? h.queries.usage.value : null
    const { creditsMicros: teamOrActiveCreditsMicros } = resolveEffectiveCredits({
      accountBalance: balance,
      usageSummary: usage,
      nowMs: Date.now()
    })
    const { creditsMicros: personalCreditsMicros } = resolveEffectiveCredits({
      accountBalance: personalBalance,
      usageSummary: activeTeamId === null ? usage : null,
      nowMs: Date.now()
    })
    const effectiveCreditsMicros =
      activeTeamId !== null && teamOrActiveCreditsMicros <= 0 && personalCreditsMicros > 0
        ? personalCreditsMicros
        : teamOrActiveCreditsMicros
    const displayCreditsMicros =
      activeTeamId === null && model.fetchedCreditsMicros !== null
        ? model.fetchedCreditsMicros
        : effectiveCreditsMicros > 0
          ? effectiveCreditsMicros
          : (model.fetchedCreditsMicros ?? 0)
    const effectiveBillingTeamId =
      activeTeamId !== null && teamOrActiveCreditsMicros > 0 ? activeTeamId : null
    const resolvedCreditsLabel = props.creditsLabel ?? formatUsdCredits(displayCreditsMicros)

    const teamSwitcher = SidebarTeamSwitcher(h, {
      key: "dashboard-team-switcher",
      teams,
      activeTeamId,
      onPickTeam: (teamId) => DashboardMessage.PickedTeam({ teamId }),
      onAction: (action: SidebarTeamAction) => DashboardMessage.PickedTeamAction({ action }),
      testId: "dashboard-team-switcher"
    })

    const thread =
      model.messages.length > 0
        ? h.div
            .class("oa-dash-thread-list")
            .attrs({ "data-testid": "dashboard-thread-messages" })
            .children(
            ...model.messages.map((turn) => {
              if (turn.role === "user") {
                return h.div
                  .key(turn.id)
                  .class("oa-dash-msg-user")
                  .attrs({ "data-testid": "dashboard-msg-user" })
                  .children(turn.text)
              }
              const activeMetaModel =
                DASHBOARD_MODELS.find((m) => m.id === model.selectedModel) ?? DASHBOARD_MODELS[0]!
              const runtimeBadge =
                turn.tee === true
                  ? "Confidential TEE"
                  : turn.tee === false
                    ? "Cloud TPU"
                    : undefined
              const metaParts: Array<string> = [activeMetaModel.label]
              if (runtimeBadge !== undefined) {
                metaParts.push(runtimeBadge)
              }
              if (turn.tokensPerSec !== undefined && Number.isFinite(turn.tokensPerSec)) {
                metaParts.push(`${turn.tokensPerSec.toFixed(1)} tok/s`)
              }
              const ttft = formatTtft(turn.ttftMs)
              if (ttft !== undefined) {
                metaParts.push(ttft)
              }
              const waitingFirstToken =
                turn.streaming &&
                turn.text.length === 0 &&
                turn.reasoning.length === 0 &&
                turn.toolCalls.length === 0 &&
                turn.error === undefined

              const showReasoning = waitingFirstToken || turn.reasoning.length > 0
              const reasoningStreaming =
                turn.streaming && (turn.reasoningActive === true || waitingFirstToken)

              return h.article
                .key(turn.id)
                .class("oa-dash-msg-assistant")
                .attrs({
                  "data-testid": "dashboard-msg-assistant",
                  "data-streaming": turn.streaming ? "true" : "false"
                })
                .children(
                  showReasoning
                    ? Reasoning(h, {
                        key: `dash-reasoning-${turn.id}`,
                        props: {
                          text: turn.reasoning,
                          streaming: reasoningStreaming
                        }
                      })
                    : null,
                  turn.toolCalls.length > 0
                    ? ExecutionRail(h, {
                        label: "Tool calls",
                        testId: `dashboard-tools-${turn.id}`,
                        items: turn.toolCalls.map((tc) => ({
                          id: tc.id,
                          title: "GitHub",
                          summary: formatGitHubToolSummary(tc.name, tc.argumentsJson),
                          state: tc.status,
                          expanded: tc.expanded,
                          details: h.pre
                            .class("text-xs overflow-x-auto whitespace-pre-wrap pt-1 pb-2 text-secondary")
                            .children(
                              h.code.children(
                                tc.output
                                  ? `${tc.name}(${tc.argumentsJson})\n\n${tc.output}`
                                  : `${tc.name}(${tc.argumentsJson})`
                              )
                            )
                        })),
                        onToggle: (callId, expanded) =>
                          DashboardMessage.ToggledToolCallDetails({
                            turnId: turn.id,
                            callId,
                            expanded
                          })
                      })
                    : null,
                  turn.text.length > 0
                    ? MarkdownView(h, {
                        content: turn.text,
                        streaming: turn.streaming,
                        copyKey: turn.id,
                        className: "oa-dash-msg-prose"
                      })
                    : null,
                  turn.error !== undefined
                    ? h.div
                        .class("oa-dash-msg-error")
                        .attrs({ role: "alert", "data-testid": "dashboard-msg-error" })
                        .children(
                          RingGlyph(h, { state: "semantic", tone: "alert", size: 10 }),
                          h.span(turn.error),
                          turn.actionLabel !== undefined && turn.actionHref !== undefined
                            ? h.a
                                .class("oa-dash-msg-error-link")
                                .attrs({ href: turn.actionHref })
                                .children(turn.actionLabel)
                            : null
                        )
                    : null,
                  !turn.streaming && turn.text.length > 0
                    ? h.div
                        .class("oa-dash-msg-meta")
                        .attrs({ "data-testid": "dashboard-msg-meta" })
                        .children(
                          turn.tee === true ? Icon(h, { name: "lock", size: 14 }) : null,
                          h.span(metaParts.join(" · ")),
                          CopyButton(h, {
                            key: `dash-copy-${turn.id}`,
                            props: {
                              copyValue: turn.text,
                              size: "xs",
                              variant: "ghost",
                              color: "secondary",
                              ariaLabel: "Copy response"
                            }
                          })
                        )
                    : null
                )
            })
          )
        : undefined

    const effectiveGithubConnected =
      model.githubConnectedOverride !== null
        ? model.githubConnectedOverride
        : props.githubConnected === true
    const resolvedToolNames = effectiveGithubConnected
      ? model.githubToolNames.length > 0
        ? model.githubToolNames
        : DEFAULT_GITHUB_TOOL_NAMES
      : []
    const composerTools = resolvedToolNames.map((toolName) => ({
      id: toolName,
      label: formatDashboardToolLabel(toolName),
      source: "GitHub"
    }))

    const readyModels = resolveReadyHostedModels(model.readyModelIds)
    const availableModels = readyModels.length > 0 ? readyModels : DASHBOARD_MODELS
    const activeModelOption =
      availableModels.find((m) => m.id === model.selectedModel) ??
      availableModels[0] ??
      DASHBOARD_MODELS[0]!
    const emptyPromptPlaceholder = "What are you trying to accomplish?"
    const simpleDec14 = props.simpleDec14Launch === true
    const composer = OAComposer(h, {
      key: "dashboard-prosemirror-composer",
      props: {
        editorEngine: "prosemirror",
        models: availableModels,
        model: activeModelOption.id,
        showModelPicker: availableModels.length > 0,
        showToolsPicker: props.signedIn === true,
        tools: composerTools,
        connectorsHref: simpleDec14 ? "/" : "/settings/connectors",
        running: model.streaming,
        showModeSwitcher: false,
        showVoice: false,
        openagentsMode: "cloud",
        controlSize: "sm",
        showContextStrip: false,
        allowMultiModel: false,
        autoFocus: true,
        placeholder:
          model.messages.length > 0
            ? `Message ${activeModelOption.label}…`
            : emptyPromptPlaceholder,
        ariaLabel: emptyPromptPlaceholder,
        textareaTestId: "dashboard-composer-input",
        sendTestId: "dashboard-composer-send",
        testId: "dashboard-oa-composer"
      },
      onEmit: {
        Submitted: ({ prompt, disabledToolIds }) =>
          DashboardMessage.SubmittedPrompt({
            prompt,
            billingTeamId: effectiveBillingTeamId,
            ...(disabledToolIds !== undefined ? { disabledToolIds: [...disabledToolIds] } : {})
          }),
        SubmittedMultiModel: () => DashboardMessage.Noop(),
        RequestedTargetHandoff: () => DashboardMessage.Noop(),
        ChangedDraft: ({ prompt }) =>
          prompt.length > 0 ? DashboardMessage.TypedDraft() : DashboardMessage.Noop(),
        Stopped: () => DashboardMessage.StoppedStream(),
        ChangedModel: ({ model: nextModel }) =>
          DashboardMessage.ChangedModel({ model: nextModel }),
        ChangedEffort: () => DashboardMessage.Noop(),
        ChangedRuntimeMode: () => DashboardMessage.Noop(),
        ChangedOpenAgentsMode: () => DashboardMessage.Noop(),
        ChangedDispatchMode: () => DashboardMessage.Noop(),
        RequestedSendQueuedNow: () => DashboardMessage.Noop(),
        RequestedRemoveQueued: () => DashboardMessage.Noop(),
        SavedQueuedEdit: () => DashboardMessage.Noop(),
        ExecutedSlashCommand: () => DashboardMessage.Noop(),
        UpdatedStashEntries: () => DashboardMessage.Noop(),
        RequestedOpenEnvironments: () => DashboardMessage.Noop(),
        RequestedIngestUrl: () => DashboardMessage.Noop(),
        ToggledDictation: () => DashboardMessage.Noop(),
        ToggledLiveVoice: () => DashboardMessage.Noop(),
        StoppedVoice: () => DashboardMessage.Noop()
      }
    })

    const projects = AsyncResult.isSuccess(h.queries.projects)
      ? h.queries.projects.value.projects
      : []
    const rawConversations =
      AsyncResult.isSuccess(h.queries.conversations) &&
      Array.isArray(h.queries.conversations.value?.conversations)
        ? h.queries.conversations.value.conversations
        : []
    const sidebarThreads = buildWorkspaceSidebarThreads<typeof DashboardMessage.Type>({
      conversations: rawConversations,
      projects,
      nowMs: Date.now(),
      ...(model.conversationId !== null ? { activeSessionId: model.conversationId } : {}),
      activeSessionRunning: model.streaming,
      ...(model.conversationTitle.trim().length > 0
        ? { activeSessionTitle: model.conversationTitle }
        : {}),
      activeSessionHasMessages: model.messages.length > 0,
      activeTeamId,
      activeSessionTeamId: activeTeamId,
      onSelect: (id) => DashboardMessage.SelectedConversation({ id }),
      onTogglePin: (id, pinned) => DashboardMessage.ToggledInboxPin({ id, pinned }),
      onToggleSnooze: (id, snoozed) => DashboardMessage.ToggledInboxSnooze({ id, snoozed }),
      onToggleSettle: (id, settled) => DashboardMessage.ToggledInboxSettle({ id, settled })
    })
    const sidebarBody =
      sidebarThreads.length > 0
        ? renderSidebarThreadList(h, {
            threads: sidebarThreads,
            collapsedShelves: model.collapsedInboxShelves,
            onToggleShelf: (shelf) => DashboardMessage.ToggledInboxShelf({ shelf }),
            testId: "dashboard-sidebar-inbox"
          })
        : undefined

    return WorkspaceDashboard(h, {
      layout: "welcome",
      greetingLead: "Welcome",
      greetingName: firstName,
      summaryLead: "Let's get started.",
      summaryCountLine: "",
      sidebarOpen: props.sidebarOpen ?? model.sidebarOpen,
      activeNav: model.activeNav,
      queueItems: [],
      projects: [],
      ...(sidebarBody !== undefined ? { sidebarBody } : {}),
      creditsLabel: resolvedCreditsLabel,
      teamSwitcher,
      thread,
      composer,
      standalone: true,
      ...(simpleDec14
        ? {
            newChatHref: "/chat",
            homeHref: "/chat",
            hideProjectsNav: true,
            settingsHref: "/",
            creditsHref: "/"
          }
        : {}),
      testId: "dashboard-page",
      onToggleSidebar: DashboardMessage.ToggledSidebar(),
      onOpenCommandPalette: DashboardMessage.OpenedCommandPalette(),
      onNewChat: DashboardMessage.StartedNewChat(),
      onSelectNav: (nav) => DashboardMessage.SelectedNav({ nav })
    })
  }
})
