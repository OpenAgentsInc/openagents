import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  Button,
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

const DashboardToolCallSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  argumentsJson: Schema.String,
  status: Schema.Literals(["running", "done", "failed"]),
  output: Schema.String,
  expanded: Schema.Boolean
})
type DashboardToolCall = typeof DashboardToolCallSchema.Type

const DashboardTurnSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  reasoning: Schema.String,
  reasoningActive: Schema.optional(Schema.Boolean),
  toolCalls: Schema.Array(DashboardToolCallSchema),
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

interface FetchedGitHubToolsPayload {
  readonly connected: boolean
  readonly login: string | null
  readonly toolNames: ReadonlyArray<string>
  readonly toolDefinitions: ReadonlyArray<Record<string, unknown>>
}

const fetchDashboardGitHubTools = (): Effect.Effect<FetchedGitHubToolsPayload> =>
  Effect.tryPromise({
    try: async (signal): Promise<FetchedGitHubToolsPayload> => {
      const res = await defaultApiHttpBoundary.fetch("/api/integrations/github/token", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
        signal,
        timeoutMs: 10_000
      })
      if (!res.ok) {
        return { connected: false, login: null, toolNames: [], toolDefinitions: [] }
      }
      const data = (await res.json()) as Record<string, unknown>
      const connected = data["connected"] === true
      const login =
        typeof data["login"] === "string" && data["login"].trim().length > 0
          ? data["login"].trim()
          : null
      const toolNames = Array.isArray(data["toolNames"])
        ? data["toolNames"].filter((n): n is string => typeof n === "string" && n.trim().length > 0)
        : []
      const toolDefinitions = Array.isArray(data["toolDefinitions"])
        ? data["toolDefinitions"].filter(
            (d): d is Record<string, unknown> =>
              typeof d === "object" && d !== null && !Array.isArray(d)
          )
        : []
      return { connected, login, toolNames, toolDefinitions }
    },
    catch: () => ({ connected: false, login: null, toolNames: [], toolDefinitions: [] })
  }).pipe(
    Effect.orElseSucceed(
      (): FetchedGitHubToolsPayload => ({
        connected: false,
        login: null,
        toolNames: [],
        toolDefinitions: []
      })
    )
  )

const executeDashboardGitHubTool = async (
  call: { readonly id: string; readonly name: string; readonly argumentsJson: string },
  signal: AbortSignal
): Promise<{ readonly output: string; readonly isError?: boolean }> => {
  try {
    const res = await defaultApiHttpBoundary.fetch("/api/integrations/github/tools/execute", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        toolName: call.name,
        arguments: call.argumentsJson
      }),
      signal,
      timeoutMs: 30_000
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok || data["ok"] === false) {
      const msg =
        typeof data["error"] === "string" && data["error"].trim().length > 0
          ? data["error"].trim()
          : `Tool execution failed (${res.status}).`
      return { output: `Error: ${msg}`, isError: true }
    }
    const output = typeof data["output"] === "string" ? data["output"] : ""
    return { output: output.length > 0 ? output : "Done.", isError: false }
  } catch (err) {
    return {
      output: `Error: ${err instanceof Error ? err.message : String(err)}`,
      isError: true
    }
  }
}

const formatGitHubToolSummary = (name: string, argumentsJson: string): string => {
  try {
    const parsed = JSON.parse(argumentsJson) as Record<string, unknown>
    const owner = typeof parsed["owner"] === "string" ? parsed["owner"].trim() : ""
    const repo = typeof parsed["repo"] === "string" ? parsed["repo"].trim() : ""
    const path = typeof parsed["path"] === "string" ? parsed["path"].trim() : ""
    const query = typeof parsed["query"] === "string" ? parsed["query"].trim() : ""
    const pr = typeof parsed["pullNumber"] === "number" ? `#${parsed["pullNumber"]}` : ""
    const issue = typeof parsed["issueNumber"] === "number" ? `#${parsed["issueNumber"]}` : ""
    const slug = owner && repo ? `${owner}/${repo}` : owner || ""
    const target = [slug, path || pr || issue || query].filter(Boolean).join(" ")
    return target ? `${name} ${target}` : name
  } catch (err) {
    recordNonFatalError("dashboard.github_tool_summary", err)
    return name
  }
}

const buildOutgoingMessages = (
  messages: ReadonlyArray<DashboardTurn>,
  activeAssistantId: string | null,
  githubOpts: {
    readonly connected: boolean
    readonly login: string | null
    readonly toolNames: ReadonlyArray<string>
  }
): ReadonlyArray<PlaygroundChatMessage> => {
  const out: Array<PlaygroundChatMessage> = []
  if (githubOpts.connected && githubOpts.toolNames.length > 0) {
    const acct = githubOpts.login ? ` as @${githubOpts.login}` : ""
    out.push({
      role: "system",
      content: `GitHub Connector: connected${acct}. Live GitHub tools (${githubOpts.toolNames.join(", ")}) are enabled in this conversation. Call the appropriate github_* tool whenever the user asks about their GitHub connection, repositories, files, folders, issues, pull requests, or code.`
    })
  }
  for (const turn of messages) {
    if (turn.id === activeAssistantId) continue
    if (turn.role === "assistant" && turn.toolCalls.length > 0) {
      out.push({
        role: "assistant",
        content: "",
        tool_calls: turn.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.name,
            arguments: tc.argumentsJson
          }
        }))
      })
      for (const tc of turn.toolCalls) {
        out.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.name,
          content: tc.output || "Done."
        })
      }
      if (turn.text.trim().length > 0) {
        out.push({ role: "assistant", content: turn.text })
      }
      continue
    }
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
  githubConnected: Schema.optional(Schema.Boolean),
  githubLogin: Schema.optional(Schema.NullOr(Schema.String))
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
  activeAssistantId: Schema.NullOr(Schema.String),
  githubLoadedKey: Schema.NullOr(Schema.String),
  githubConnectedOverride: Schema.NullOr(Schema.Boolean),
  githubLoginOverride: Schema.NullOr(Schema.String),
  githubToolNames: Schema.Array(Schema.String),
  githubToolDefinitions: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  githubToolsExpanded: Schema.Boolean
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
  LoadedGitHubTools: {
    key: Schema.String,
    connected: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    toolNames: Schema.Array(Schema.String),
    toolDefinitions: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
  },
  ToggledGitHubToolsExpanded: {},
  OpenedConnectorsSettings: {},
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
    activeAssistantId: null,
    githubLoadedKey: null,
    githubConnectedOverride: null,
    githubLoginOverride: null,
    githubToolNames: [],
    githubToolDefinitions: [],
    githubToolsExpanded: false
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof DashboardMessage.Type>> = []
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
    const outgoing = buildOutgoingMessages(model.messages, model.activeAssistantId, {
      connected: effectiveGhConnected,
      login: effectiveGhLogin,
      toolNames: model.githubToolNames
    })
    if (outgoing.length === 0) {
      return subs
    }
    const isTeeModel = model.selectedModel === PSIONIC_QWEN4_TEE_MODEL
    const activeTools =
      effectiveGhConnected && model.githubToolDefinitions.length > 0
        ? model.githubToolDefinitions
        : undefined
    subs.push(
      Subscription.make(
        `dashboard/psionic-qwen4-stream:${runId}`,
        streamLivePlaygroundCompletion({
          model: model.selectedModel,
          messages: outgoing,
          reasoningEffort: "low",
          zdr: isTeeModel,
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
        messages: nextMessages,
        streaming: true,
        activeRunId: nextRunId,
        activeAssistantId: assistantId,
        githubToolsExpanded: false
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
    LoadedGitHubTools: ($, { key, connected, login, toolNames, toolDefinitions }) =>
      $.evolve({
        githubLoadedKey: key,
        githubConnectedOverride: connected,
        githubLoginOverride: login,
        githubToolNames: [...toolNames],
        githubToolDefinitions: [...toolDefinitions]
      }),
    ToggledGitHubToolsExpanded: ($) =>
      $.evolve({ githubToolsExpanded: !$.model.githubToolsExpanded }),
    OpenedConnectorsSettings: ($) =>
      $.evolve({ githubToolsExpanded: false }).run(
        Command.map(Router.push(AppRoute, AppRoute.SettingsConnectors()), () => Component.noop)
      ),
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
        (turn) => {
          const hasNewReasoning = msg.reasoning !== undefined && msg.reasoning.length > 0
          const hasNewContent = msg.content !== undefined && msg.content.length > 0
          return {
            ...turn,
            text: msg.content !== undefined ? turn.text + msg.content : turn.text,
            reasoning: msg.reasoning !== undefined ? turn.reasoning + msg.reasoning : turn.reasoning,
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
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: updateAssistantTurn($.model.messages, $.model.activeAssistantId, (turn) => ({
          ...turn,
          streaming: false,
          reasoningActive: false,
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
                turn.toolCalls.length === 0 &&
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
                          streaming: turn.streaming && turn.reasoningActive === true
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

    const effectiveGithubConnected =
      model.githubConnectedOverride !== null
        ? model.githubConnectedOverride
        : props.githubConnected === true
    const effectiveGithubLogin =
      model.githubConnectedOverride !== null
        ? model.githubLoginOverride
        : (props.githubLogin ?? null)
    const activeToolCount = model.githubToolNames.length || 10

    const githubToolsBar = effectiveGithubConnected
      ? h.div
          .class("flex flex-col gap-2 pb-2")
          .attrs({ "data-testid": "dashboard-github-tools-bar" })
          .children(
            h.div.class("flex items-center justify-between gap-2 px-1").children(
              Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                attrs: {
                  "aria-expanded": model.githubToolsExpanded ? "true" : "false",
                  "data-testid": "dashboard-github-tools-toggle"
                },
                onClick: DashboardMessage.ToggledGitHubToolsExpanded(),
                children: [
                  RingGlyph(h, {
                    state: "semantic",
                    tone: "ok",
                    size: 10,
                    label: "GitHub connected"
                  }),
                  h.span.class("text-primary").children("GitHub"),
                  effectiveGithubLogin ? h.span.children(`@${effectiveGithubLogin}`) : null,
                  h.span.children(`${activeToolCount} tools`)
                ]
              }),
              Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                attrs: { "data-testid": "dashboard-github-tools-manage" },
                onClick: DashboardMessage.OpenedConnectorsSettings(),
                children: "Connectors"
              })
            ),
            model.githubToolsExpanded && model.githubToolNames.length > 0
              ? h.div
                  .class("flex flex-wrap gap-1.5 px-1 pb-1")
                  .attrs({ "data-testid": "dashboard-github-tools-list" })
                  .children(
                    ...model.githubToolNames.map((toolName) =>
                      h.code
                        .key(toolName)
                        .class("rounded px-1.5 py-0.5 text-xs text-secondary border border-subtle")
                        .children(toolName)
                    )
                  )
              : null
          )
      : null

    const composerWithTools = h.div
      .class("flex flex-col w-full")
      .children(githubToolsBar, composer)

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
      composer: composerWithTools,
      standalone: true,
      testId: "dashboard-page",
      onToggleSidebar: DashboardMessage.ToggledSidebar(),
      onOpenCommandPalette: DashboardMessage.OpenedCommandPalette(),
      onNewChat: DashboardMessage.StartedNewChat(),
      onSelectNav: (nav) => DashboardMessage.SelectedNav({ nav })
    })
  }
})
