import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  CopyButton,
  Icon,
  MarkdownView,
  Reasoning,
  RingGlyph,
  type SidebarTeamAction,
  SidebarTeamSwitcher,
  WorkspaceDashboard
} from "@openagentsinc/ui"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import {
  streamLivePlaygroundCompletion,
  type PlaygroundChatMessage
} from "../lib/playgroundStream.ts"
import { TeamsQuery } from "../queries/WorkspaceQueries.ts"

import {
  fetchReadyHostedModelIds,
  HOSTED_QWEN4_MODELS as DASHBOARD_MODELS,
  PSIONIC_QWEN4_TEE_MODEL,
  resolveReadyHostedModels
} from "./projectUiShared.ts"

const firstNameFromLabel = (label: string | undefined): string => {
  const cleaned = (label ?? "").trim()
  if (cleaned.length === 0 || cleaned.includes("@")) return ""
  const first = cleaned.split(/\s+/)[0]
  return first && first.length > 0 ? first : ""
}

const formatTtft = (ms: number | undefined): string | undefined => {
  if (ms === undefined || !Number.isFinite(ms)) return undefined
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s TTFT` : `${Math.round(ms)}ms TTFT`
}

const DashboardTurnSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  reasoning: Schema.String,
  streaming: Schema.Boolean,
  error: Schema.optional(Schema.String),
  actionLabel: Schema.optional(Schema.String),
  actionHref: Schema.optional(Schema.String),
  ttftMs: Schema.optional(Schema.Number),
  tokensPerSec: Schema.optional(Schema.Number),
  tee: Schema.optional(Schema.Boolean),
  planeLabel: Schema.optional(Schema.String)
})
type DashboardTurn = typeof DashboardTurnSchema.Type

const buildOutgoingMessages = (
  messages: ReadonlyArray<DashboardTurn>,
  activeAssistantId: string | null
): ReadonlyArray<PlaygroundChatMessage> => {
  const out: Array<PlaygroundChatMessage> = []
  for (const turn of messages) {
    if (turn.id === activeAssistantId) continue
    if (turn.text.trim().length === 0) continue
    out.push({ role: turn.role, content: turn.text })
  }
  return out
}

const ScrollDashboardThreadCommand = Command.make(
  "dashboard/ScrollThreadBottom",
  {
    args: { force: Schema.Boolean },
    mode: "switch"
  },
  ({ force }) =>
    Effect.sync(() => {
      if (typeof document === "undefined") return DashboardMessage.Noop()
      const el = document.querySelector<HTMLElement>('[data-testid="dashboard-main"]')
      if (el === null) return DashboardMessage.Noop()
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      if (force || distanceFromBottom < 160) {
        el.scrollTop = el.scrollHeight
      }
      return DashboardMessage.Noop()
    })
)

export const DashboardPageProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean),
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String),
  creditsLabel: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean)
})

const DashboardModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeNav: Schema.Literals(["home", "projects"]),
  localTeamId: Schema.NullOr(Schema.String),
  localTeamTouched: Schema.Boolean,
  messages: Schema.Array(DashboardTurnSchema),
  selectedModel: Schema.String,
  readyModelIds: Schema.NullOr(Schema.Array(Schema.String)),
  streaming: Schema.Boolean,
  activeRunId: Schema.Number,
  activeAssistantId: Schema.NullOr(Schema.String)
})

const DashboardMessage = UiSchema.TaggedEnum({
  Noop: {},
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SelectedNav: { nav: Schema.Literals(["home", "projects"]) },
  PickedTeam: { teamId: Schema.NullOr(Schema.String) },
  PickedTeamAction: { action: Schema.Literals(["settings", "teams", "sign-out"]) },
  SubmittedPrompt: { prompt: Schema.String },
  ChangedModel: { model: Schema.String },
  LoadedReadyModels: { readyIds: Schema.Array(Schema.String) },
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
    }
  }
}).make({
  init: ({ props }) => ({
    sidebarOpen: props.sidebarOpen ?? true,
    activeNav: "home" as const,
    localTeamId: props.activeTeamId ?? null,
    localTeamTouched: false,
    messages: [],
    selectedModel: PSIONIC_QWEN4_TEE_MODEL,
    readyModelIds: null,
    streaming: false,
    activeRunId: 0,
    activeAssistantId: null
  }),
  subscriptions: ({ model }) => {
    if (typeof window === "undefined") {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof DashboardMessage.Type>> = []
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
    const outgoing = buildOutgoingMessages(model.messages, model.activeAssistantId)
    if (outgoing.length === 0) {
      return subs
    }
    const isTeeModel = model.selectedModel === PSIONIC_QWEN4_TEE_MODEL
    subs.push(
      Subscription.make(
        `dashboard/psionic-qwen4-stream:${runId}`,
        streamLivePlaygroundCompletion({
          model: model.selectedModel,
          messages: outgoing,
          reasoningEffort: "low",
          zdr: isTeeModel,
          endpoint: "/api/v1/chat/completions"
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
    SelectedNav: ($, { nav }) =>
      nav === "home"
        ? $.evolve({
            activeNav: nav,
            messages: [],
            streaming: false,
            activeAssistantId: null
          })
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
    SubmittedPrompt: ($, { prompt }) => {
      const trimmed = prompt.trim()
      if (trimmed.length === 0) return $.model
      const nextRunId = $.model.activeRunId + 1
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
          streaming: false
        },
        {
          id: assistantId,
          role: "assistant",
          text: "",
          reasoning: "",
          streaming: true
        }
      ]
      return $.evolve({
        messages: nextMessages,
        streaming: true,
        activeRunId: nextRunId,
        activeAssistantId: assistantId
      }).run(ScrollDashboardThreadCommand.make({ force: true }))
    },
    ChangedModel: ($, { model }) => {
      const ready = resolveReadyHostedModels($.model.readyModelIds)
      return ready.some((m) => m.id === model) ? $.evolve({ selectedModel: model }) : $.model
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
    StoppedStream: ($) => {
      if (!$.model.streaming) return $.model
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: updateAssistantTurn($.model.messages, $.model.activeAssistantId, (turn) => ({
          ...turn,
          streaming: false
        }))
      })
    },
    StartedNewChat: ($) =>
      $.evolve({
        activeNav: "home" as const,
        messages: [],
        streaming: false,
        activeAssistantId: null
      }),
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
        (turn) => ({
          ...turn,
          text: msg.content !== undefined ? turn.text + msg.content : turn.text,
          reasoning: msg.reasoning !== undefined ? turn.reasoning + msg.reasoning : turn.reasoning,
          ...(msg.ttftMs !== undefined ? { ttftMs: msg.ttftMs } : {}),
          ...(msg.tokensPerSec !== undefined ? { tokensPerSec: msg.tokensPerSec } : {})
        })
      )
      return $.evolve({ messages: nextMessages }).run(
        ScrollDashboardThreadCommand.make({ force: false })
      )
    },
    CompletedStream: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: updateAssistantTurn($.model.messages, $.model.activeAssistantId, (turn) => ({
          ...turn,
          streaming: false,
          tee: msg.tee,
          ...(msg.planeLabel !== undefined ? { planeLabel: msg.planeLabel } : {}),
          ...(msg.ttftMs !== undefined ? { ttftMs: msg.ttftMs } : {}),
          ...(msg.tokensPerSec !== undefined ? { tokensPerSec: msg.tokensPerSec } : {})
        }))
      }).run(ScrollDashboardThreadCommand.make({ force: false }))
    },
    FailedStream: ($, msg) => {
      if (msg.runId !== $.model.activeRunId) return $.model
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: updateAssistantTurn($.model.messages, $.model.activeAssistantId, (turn) => ({
          ...turn,
          streaming: false,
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
    const activeTeamId = model.localTeamTouched
      ? model.localTeamId
      : (props.activeTeamId ?? null)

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
                turn.error === undefined

              return h.article
                .key(turn.id)
                .class("oa-dash-msg-assistant")
                .attrs({
                  "data-testid": "dashboard-msg-assistant",
                  "data-streaming": turn.streaming ? "true" : "false"
                })
                .children(
                  waitingFirstToken
                    ? h.div
                        .class("oa-dash-msg-pending")
                        .attrs({ "data-testid": "dashboard-msg-pending" })
                        .children(
                          RingGlyph(h, { state: "working", size: 10 }),
                          h.span("Thinking")
                        )
                    : null,
                  turn.reasoning.length > 0
                    ? Reasoning(h, {
                        key: `dash-reasoning-${turn.id}`,
                        props: {
                          text: turn.reasoning,
                          streaming: turn.streaming && turn.text.length === 0
                        }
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

    const availableModels = resolveReadyHostedModels(model.readyModelIds)
    const activeModelOption =
      availableModels.find((m) => m.id === model.selectedModel) ??
      availableModels[0] ??
      DASHBOARD_MODELS[0]!
    const composer = OAComposer(h, {
      key: "dashboard-prosemirror-composer",
      props: {
        editorEngine: "prosemirror",
        models: availableModels,
        model: activeModelOption.id,
        showModelPicker: availableModels.length > 0,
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
            : "What are you trying to accomplish?",
        ariaLabel: "What are you trying to accomplish?",
        textareaTestId: "dashboard-composer-input",
        sendTestId: "dashboard-composer-send",
        testId: "dashboard-oa-composer"
      },
      onEmit: {
        Submitted: ({ prompt }) => DashboardMessage.SubmittedPrompt({ prompt }),
        SubmittedMultiModel: () => DashboardMessage.Noop(),
        RequestedTargetHandoff: () => DashboardMessage.Noop(),
        ChangedDraft: () => DashboardMessage.Noop(),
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
      creditsLabel: props.creditsLabel ?? "$0.00",
      teamSwitcher,
      thread,
      composer,
      standalone: true,
      testId: "dashboard-page",
      onToggleSidebar: DashboardMessage.ToggledSidebar(),
      onOpenCommandPalette: DashboardMessage.OpenedCommandPalette(),
      onNewChat: DashboardMessage.StartedNewChat(),
      onSelectNav: (nav) => DashboardMessage.SelectedNav({ nav })
    })
  }
})
