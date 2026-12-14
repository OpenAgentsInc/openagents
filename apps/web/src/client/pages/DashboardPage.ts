import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { buildOpenAgentsModelSystemPrompt } from "@openagentsinc/shared/modelIdentity.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { filterSidebarConversations } from "@openagentsinc/shared/workspace-flags.ts"
import {
  ConsoleHomeQuickstart,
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
import {
  formatSidebarRelativeAge,
  renderSidebarThreadList,
  type LiveInboxThreadItem
} from "@openagentsinc/ui/workbench"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { getComposerHandle } from "@openagentsinc/ui/composer"
import { UpdateConversationMetaCommand } from "../commands/SessionCommands.ts"
import {
  streamLivePlaygroundCompletion,
  type PlaygroundChatMessage
} from "../lib/playgroundStream.ts"
import {
  AccountBalancesQuery,
  ConversationsStreamQuery,
  ProjectsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"

import {
  fetchReadyHostedModelIds,
  HOSTED_QWEN4_MODELS as DASHBOARD_MODELS,
  PSIONIC_INKLING_2_MINI_MODEL,
  PSIONIC_QWEN4_TEE_MODEL,
  resolveReadyHostedModels
} from "./projectUiShared.ts"

const focusDashboardComposer = (): void => {
  if (typeof document === "undefined") return
  const focusNow = () => {
    const handle = getComposerHandle("dashboard-composer-input")
    if (handle !== null) {
      handle.focus()
      return
    }
    const el = document.querySelector<HTMLElement>(
      '[data-testid="dashboard-composer-input"], [data-testid="dashboard-oa-composer"] [contenteditable="true"], [data-testid="dashboard-oa-composer"] textarea'
    )
    el?.focus()
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(focusNow)
  } else {
    queueMicrotask(focusNow)
  }
}

const FocusDashboardComposerCommand = Command.make(
  "dashboard/FocusComposer",
  { args: {}, mode: "switch" },
  () =>
    Effect.sync(() => {
      focusDashboardComposer()
      return Component.noop
    })
)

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

const DEFAULT_GITHUB_TOOL_NAMES: ReadonlyArray<string> = [
  "github_list_repos",
  "github_get_repo",
  "github_view_folder",
  "github_view_file",
  "github_list_issues",
  "github_get_issue",
  "github_create_issue",
  "github_list_pull_requests",
  "github_get_pull_request",
  "github_search_code"
]

const formatDashboardToolLabel = (toolName: string): string =>
  toolName.replace(/^github_/, "").replace(/_/g, " ")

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
  selectedModel: string,
  messages: ReadonlyArray<DashboardTurn>,
  activeAssistantId: string | null,
  githubOpts: {
    readonly connected: boolean
    readonly login: string | null
    readonly toolNames: ReadonlyArray<string>
  }
): ReadonlyArray<PlaygroundChatMessage> => {
  const out: Array<PlaygroundChatMessage> = []
  out.push({
    role: "system",
    content: buildOpenAgentsModelSystemPrompt(selectedModel, {
      githubTools: githubOpts
    })
  })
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

const resolveDashboardThreadScroller = (): HTMLElement | null => {
  if (typeof document === "undefined") return null
  return (
    document.querySelector<HTMLElement>('[data-testid="dashboard-thread-stage"]') ??
    document.querySelector<HTMLElement>('[data-testid="dashboard-main"]')
  )
}

const scrollDashboardScrollerToBottom = (el: HTMLElement, force: boolean): void => {
  if (force) {
    el.dataset["pinnedBottom"] = "true"
  } else if (el.dataset["pinnedBottom"] === "false") {
    return
  } else {
    el.dataset["pinnedBottom"] = "true"
  }
  const targetTop = Math.max(0, el.scrollHeight - el.clientHeight)
  el.dataset["lastProgrammaticTop"] = String(targetTop)
  el.scrollTop = targetTop
}

const dashboardThreadScrollPinSubscription = Subscription.make(
  "dashboard/thread-scroll-pin",
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined" || typeof document === "undefined") {
          return () => {}
        }
        let rafId = 0
        let observedStage: HTMLElement | null = null
        let observedList: HTMLElement | null = null
        let lastScrollTop = 0
        let lastTouchY: number | null = null

        const onWheel = (ev: WheelEvent) => {
          if (!observedStage) return
          if (ev.deltaY < 0) {
            observedStage.dataset["pinnedBottom"] = "false"
          } else if (ev.deltaY > 0) {
            const maxTop = Math.max(0, observedStage.scrollHeight - observedStage.clientHeight)
            if (maxTop - observedStage.scrollTop <= 14) {
              observedStage.dataset["pinnedBottom"] = "true"
            }
          }
        }

        const onTouchStart = (ev: TouchEvent) => {
          const touch = ev.touches[0]
          lastTouchY = touch ? touch.clientY : null
        }

        const onTouchMove = (ev: TouchEvent) => {
          if (!observedStage) return
          const touch = ev.touches[0]
          if (!touch) return
          if (lastTouchY !== null && touch.clientY - lastTouchY > 3) {
            observedStage.dataset["pinnedBottom"] = "false"
          }
          lastTouchY = touch.clientY
        }

        const onKeyDown = (ev: KeyboardEvent) => {
          if (!observedStage) return
          const target = ev.target
          if (
            target instanceof Element &&
            target.closest('[data-testid="dashboard-composer"]') !== null
          ) {
            return
          }
          if (ev.key === "ArrowUp" || ev.key === "PageUp" || ev.key === "Home") {
            observedStage.dataset["pinnedBottom"] = "false"
          }
        }

        const onScroll = () => {
          if (!observedStage) return
          const currentTop = observedStage.scrollTop
          const maxTop = Math.max(0, observedStage.scrollHeight - observedStage.clientHeight)
          const distanceFromBottom = maxTop - currentTop
          const programmaticTop = Number(observedStage.dataset["lastProgrammaticTop"] ?? "-1")
          const isProgrammaticLanding =
            Number.isFinite(programmaticTop) &&
            programmaticTop >= 0 &&
            Math.abs(currentTop - programmaticTop) <= 2

          if (!isProgrammaticLanding) {
            if (currentTop < lastScrollTop - 1 && distanceFromBottom > 4) {
              observedStage.dataset["pinnedBottom"] = "false"
            } else if (currentTop > lastScrollTop && distanceFromBottom <= 14) {
              observedStage.dataset["pinnedBottom"] = "true"
            }
          }
          lastScrollTop = currentTop
        }

        const syncPinnedScroll = () => {
          const stage = resolveDashboardThreadScroller()
          if (!stage) return
          if (stage.dataset["pinnedBottom"] !== "false") {
            scrollDashboardScrollerToBottom(stage, false)
            lastScrollTop = stage.scrollTop
          }
        }

        const resizeObserver =
          typeof ResizeObserver === "function" ? new ResizeObserver(syncPinnedScroll) : null

        const detachStageListeners = (el: HTMLElement | null) => {
          if (!el) return
          el.removeEventListener("wheel", onWheel)
          el.removeEventListener("touchstart", onTouchStart)
          el.removeEventListener("touchmove", onTouchMove)
          el.removeEventListener("scroll", onScroll)
        }

        const attach = () => {
          const stage = resolveDashboardThreadScroller()
          const list = document.querySelector<HTMLElement>(
            '[data-testid="dashboard-thread-messages"]'
          )
          if (stage && stage !== observedStage) {
            detachStageListeners(observedStage)
            if (observedStage && resizeObserver) resizeObserver.unobserve(observedStage)
            observedStage = stage
            if (observedStage.dataset["pinnedBottom"] === undefined) {
              observedStage.dataset["pinnedBottom"] = "true"
            }
            lastScrollTop = observedStage.scrollTop
            observedStage.addEventListener("wheel", onWheel, { passive: true })
            observedStage.addEventListener("touchstart", onTouchStart, { passive: true })
            observedStage.addEventListener("touchmove", onTouchMove, { passive: true })
            observedStage.addEventListener("scroll", onScroll, { passive: true })
            resizeObserver?.observe(observedStage)
          }
          if (list && list !== observedList) {
            if (observedList && resizeObserver) resizeObserver.unobserve(observedList)
            observedList = list
            resizeObserver?.observe(observedList)
          }
          syncPinnedScroll()
        }

        window.addEventListener("keydown", onKeyDown, { passive: true })
        attach()
        if (typeof window.requestAnimationFrame === "function") {
          rafId = window.requestAnimationFrame(attach)
        }

        return () => {
          if (rafId !== 0 && typeof window.cancelAnimationFrame === "function") {
            window.cancelAnimationFrame(rafId)
          }
          window.removeEventListener("keydown", onKeyDown)
          detachStageListeners(observedStage)
          resizeObserver?.disconnect()
        }
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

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

const DashboardNavSchema = Schema.Literals([
  "home",
  "projects",
  "playground",
  "api-keys",
  "usage",
  "billing"
])

const DashboardModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeNav: DashboardNavSchema,
  localTeamId: Schema.NullOr(Schema.String),
  localTeamTouched: Schema.Boolean,
  messages: Schema.Array(DashboardTurnSchema),
  selectedModel: Schema.String,
  readyModelIds: Schema.NullOr(Schema.Array(Schema.String)),
  streaming: Schema.Boolean,
  activeRunId: Schema.Number,
  activeAssistantId: Schema.NullOr(Schema.String),
  activeBillingTeamId: Schema.NullOr(Schema.String),
  balanceRefresh: Schema.Number,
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
    messages: [],
    selectedModel: PSIONIC_QWEN4_TEE_MODEL,
    readyModelIds: null,
    streaming: false,
    activeRunId: 0,
    activeAssistantId: null,
    activeBillingTeamId: null,
    balanceRefresh: 0,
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
    SelectedConversation: ($, { id }) => $.emit(DashboardEmit.SelectedConversation({ id })),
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
    SelectedNav: ($, { nav }) => {
      if (nav === "home") {
        return $.evolve({
          activeNav: nav,
          messages: [],
          streaming: false,
          activeAssistantId: null
        }).run(FocusDashboardComposerCommand.make({}))
      }
      const target =
        nav === "playground"
          ? AppRoute.Playground()
          : nav === "api-keys"
            ? AppRoute.SettingsApiKeys()
            : nav === "usage"
              ? AppRoute.SettingsUsage()
              : nav === "billing"
                ? AppRoute.SettingsBilling()
                : AppRoute.Projects()
      return $.run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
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
        activeBillingTeamId: billingTeamId ?? null,
        disabledGitHubToolNames: disabledToolIds ? [...disabledToolIds] : []
      }).run(ScrollDashboardThreadCommand.make({ force: true }))
    },
    TypedDraft: ($) =>
      $.model.messages.length > 0
        ? $.run(ScrollDashboardThreadCommand.make({ force: false }))
        : $.model,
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
        balanceRefresh: $.model.balanceRefresh + 1,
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
      }).run(FocusDashboardComposerCommand.make({})),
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
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        balanceRefresh: $.model.balanceRefresh + 1,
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
    const effectiveBillingTeamId =
      activeTeamId !== null && teamOrActiveCreditsMicros > 0 ? activeTeamId : null
    const resolvedCreditsLabel = props.creditsLabel ?? formatUsdCredits(effectiveCreditsMicros)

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
        showToolsPicker: props.signedIn === true,
        tools: composerTools,
        connectorsHref: "/settings/connectors",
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

    const nowMs = Date.now()
    const projects = AsyncResult.isSuccess(h.queries.projects)
      ? h.queries.projects.value.projects
      : []
    const projectNameById = new Map(projects.map((p) => [p.id, p.name] as const))
    const rawConversations =
      AsyncResult.isSuccess(h.queries.conversations) &&
      Array.isArray(h.queries.conversations.value?.conversations)
        ? h.queries.conversations.value.conversations
        : []
    const sidebarThreads: Array<LiveInboxThreadItem<typeof DashboardMessage.Type>> =
      filterSidebarConversations(rawConversations).map((conv) => {
        const isSnoozed = conv.snoozedUntilMs !== undefined && conv.snoozedUntilMs > nowMs
        const isSettled = conv.settledAtMs !== undefined
        const shelf = conv.pinned
          ? ("pinned" as const)
          : isSettled
            ? ("settled" as const)
            : isSnoozed
              ? ("snoozed" as const)
              : ("working" as const)
        const isWorking =
          conv.running === true ||
          (conv.activeTurnId !== undefined && conv.activeTurnId.length > 0)
        const status = isWorking
          ? ("working" as const)
          : conv.blockedQuestion !== undefined && conv.blockedQuestion.length > 0
            ? ("waiting" as const)
            : ("idle" as const)
        const environmentKind =
          conv.executionTarget === "desktop" ? ("local" as const) : ("cloud" as const)
        const environment = environmentKind === "local" ? "Local" : "Cloud"
        const projectName = conv.projectId
          ? (projectNameById.get(conv.projectId) ?? "Personal")
          : "Personal"
        return {
          id: conv.id,
          title: conv.title || `Chat ${conv.id.slice(0, 8)}`,
          unread: conv.unread === true,
          status,
          shelf,
          timeAgo: formatSidebarRelativeAge(conv.updatedAtMs, nowMs),
          projectName,
          environment,
          environmentKind,
          branch: conv.branchName ?? null,
          parentId: conv.parentSessionId ?? null,
          onSelect: DashboardMessage.SelectedConversation({ id: conv.id }),
          onTogglePin: DashboardMessage.ToggledInboxPin({ id: conv.id, pinned: conv.pinned }),
          onToggleSnooze: DashboardMessage.ToggledInboxSnooze({ id: conv.id, snoozed: isSnoozed }),
          onToggleSettle: DashboardMessage.ToggledInboxSettle({ id: conv.id, settled: isSettled }),
          testId: `sidebar-conv-${conv.id}`
        }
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

    const welcomeFooter =
      model.messages.length === 0
        ? ConsoleHomeQuickstart(h, {
            planLabel: effectiveCreditsMicros > 0 || activeTeamId !== null ? "Pro" : "Free / Local",
            creditsMicros: effectiveCreditsMicros,
            todayTokens: usage?.todayTokens ?? 0,
            todayUsdMicros: usage?.todayUsdMicros ?? 0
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
      ...(welcomeFooter !== undefined ? { welcomeFooter } : {}),
      creditsLabel: resolvedCreditsLabel,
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
