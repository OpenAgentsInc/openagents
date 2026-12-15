import { Effect, Schema, Stream } from "effect"
import { Command, Component, Subscription } from "effect/ui"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { buildOpenAgentsModelSystemPrompt } from "@openagentsinc/shared/modelIdentity.ts"
import { getComposerHandle } from "@openagentsinc/ui/composer"
import type { PlaygroundChatMessage } from "../lib/playgroundStream.ts"

export const focusDashboardComposer = (): void => {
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

export const FocusDashboardComposerCommand = Command.make(
  "dashboard/FocusComposer",
  { args: {}, mode: "switch" },
  () =>
    Effect.sync(() => {
      focusDashboardComposer()
      return Component.noop
    })
)

export const firstNameFromLabel = (label: string | undefined): string => {
  const cleaned = (label ?? "").trim()
  if (cleaned.length === 0 || cleaned.includes("@")) return ""
  const first = cleaned.split(/\s+/)[0]
  return first && first.length > 0 ? first : ""
}

export const formatTtft = (ms: number | undefined): string | undefined => {
  if (ms === undefined || !Number.isFinite(ms)) return undefined
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s TTFT` : `${Math.round(ms)}ms TTFT`
}

export const DashboardToolCallSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  argumentsJson: Schema.String,
  status: Schema.Literals(["running", "done", "failed"]),
  output: Schema.String,
  expanded: Schema.Boolean
})
export type DashboardToolCall = typeof DashboardToolCallSchema.Type

export const DashboardTurnSchema = Schema.Struct({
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
export type DashboardTurn = typeof DashboardTurnSchema.Type

export const DEFAULT_GITHUB_TOOL_NAMES: ReadonlyArray<string> = [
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

export const formatDashboardToolLabel = (toolName: string): string =>
  toolName.replace(/^github_/, "").replace(/_/g, " ")

export interface FetchedGitHubToolsPayload {
  readonly connected: boolean
  readonly login: string | null
  readonly toolNames: ReadonlyArray<string>
  readonly toolDefinitions: ReadonlyArray<Record<string, unknown>>
}

export const fetchDashboardGitHubTools = (): Effect.Effect<FetchedGitHubToolsPayload> =>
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

export const executeDashboardGitHubTool = async (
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

export const formatGitHubToolSummary = (name: string, argumentsJson: string): string => {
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

export const buildOutgoingMessages = (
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

export const resolveDashboardThreadScroller = (): HTMLElement | null => {
  if (typeof document === "undefined") return null
  return (
    document.querySelector<HTMLElement>('[data-testid="dashboard-thread-stage"]') ??
    document.querySelector<HTMLElement>('[data-testid="dashboard-main"]')
  )
}

export const scrollDashboardScrollerToBottom = (el: HTMLElement, force: boolean): void => {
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

export const dashboardThreadScrollPinSubscription = Subscription.make(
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

export const mintDashboardConversationId = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const deriveDashboardConversationTitle = (prompt: string): string => {
  const clean = prompt.trim().replace(/\s+/g, " ")
  if (clean.length === 0) return "New Session"
  return clean.length > 72 ? `${clean.slice(0, 71)}…` : clean
}

export const DashboardSyncEventSchema = Schema.Struct({
  kind: Schema.Literals([
    "started",
    "user_message",
    "text_delta",
    "thinking_delta",
    "tool_call",
    "tool_result",
    "completed",
    "failed",
    "cancelled"
  ]),
  text: Schema.optional(Schema.String),
  toolId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  stopReason: Schema.optional(Schema.String)
})
export type DashboardSyncEvent = typeof DashboardSyncEventSchema.Type

export const persistDashboardTurnToCloud = (input: {
  readonly operation: string
  readonly conversationId: string
  readonly turnId: string
  readonly title: string
  readonly model: string
  readonly teamId?: string | null | undefined
  readonly events: ReadonlyArray<DashboardSyncEvent>
}): Effect.Effect<boolean> =>
  Effect.tryPromise({
    try: async (signal) => {
      if (typeof fetch !== "function" || input.events.length === 0) return false
      const res = await defaultApiHttpBoundary.fetch("/api/v1/sync", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({
          operation: input.operation,
          conversation: input.conversationId,
          turn: input.turnId,
          title: input.title,
          compute: "cloud",
          model: input.model,
          sourceDevice: "web",
          ...(input.teamId && input.teamId.trim().length > 0
            ? { teamId: input.teamId.trim() }
            : {}),
          events: input.events
        }),
        signal,
        timeoutMs: 15_000
      })
      return res.ok
    },
    catch: () => false
  }).pipe(Effect.orElseSucceed(() => false))

export const reconstructDashboardTurnsFromEvents = (
  rawEvents: ReadonlyArray<Record<string, unknown>>
): Array<DashboardTurn> => {
  const turns: Array<DashboardTurn> = []
  let activeAssistant: {
    id: string
    text: string
    reasoning: string
    toolCalls: Array<DashboardToolCall>
    error?: string
  } | null = null
  let seq = 0

  const flushAssistant = () => {
    if (activeAssistant === null) return
    if (
      activeAssistant.text.length > 0 ||
      activeAssistant.reasoning.length > 0 ||
      activeAssistant.toolCalls.length > 0 ||
      activeAssistant.error !== undefined
    ) {
      turns.push({
        id: activeAssistant.id,
        role: "assistant",
        text: activeAssistant.text,
        reasoning: activeAssistant.reasoning,
        reasoningActive: false,
        toolCalls: activeAssistant.toolCalls,
        streaming: false,
        ...(activeAssistant.error !== undefined ? { error: activeAssistant.error } : {})
      })
    }
    activeAssistant = null
  }

  const ensureAssistant = () => {
    if (activeAssistant === null) {
      seq += 1
      activeAssistant = {
        id: `loaded-asst-${seq}`,
        text: "",
        reasoning: "",
        toolCalls: []
      }
    }
    return activeAssistant
  }

  for (const ev of rawEvents) {
    const kind = typeof ev["kind"] === "string" ? ev["kind"] : ""
    const text = typeof ev["text"] === "string" ? ev["text"] : ""
    if (kind === "user_message") {
      flushAssistant()
      if (text.trim().length > 0) {
        seq += 1
        turns.push({
          id: `loaded-user-${seq}`,
          role: "user",
          text,
          reasoning: "",
          toolCalls: [],
          streaming: false
        })
      }
    } else if (kind === "thinking_delta") {
      if (text.length > 0) {
        const asst = ensureAssistant()
        asst.reasoning += text
      }
    } else if (kind === "text_delta") {
      if (text.length > 0) {
        const asst = ensureAssistant()
        asst.text += text
      }
    } else if (kind === "tool_call") {
      const asst = ensureAssistant()
      const callId =
        typeof ev["toolId"] === "string" && ev["toolId"].trim().length > 0
          ? ev["toolId"].trim()
          : `tc-${asst.toolCalls.length + 1}`
      const name = typeof ev["toolName"] === "string" ? ev["toolName"] : "tool"
      const argumentsJson = typeof ev["toolArgs"] === "string" ? ev["toolArgs"] : "{}"
      asst.toolCalls.push({
        id: callId,
        name,
        argumentsJson,
        status: "done",
        output: "",
        expanded: false
      })
    } else if (kind === "tool_result") {
      const asst = ensureAssistant()
      const callId = typeof ev["toolId"] === "string" ? ev["toolId"].trim() : ""
      const failed = ev["failed"] === true
      const existingIdx =
        callId.length > 0 ? asst.toolCalls.findIndex((tc) => tc.id === callId) : -1
      if (existingIdx >= 0) {
        const existing = asst.toolCalls[existingIdx]!
        asst.toolCalls[existingIdx] = {
          ...existing,
          output: text,
          status: failed ? "failed" : "done"
        }
      }
    } else if (kind === "failed") {
      if (text.trim().length > 0) {
        const asst = ensureAssistant()
        asst.error = text.trim()
      }
      flushAssistant()
    } else if (kind === "completed" || kind === "cancelled") {
      flushAssistant()
    }
  }
  flushAssistant()
  return turns
}

export interface LoadedDashboardConversationPayload {
  readonly id: string
  readonly title: string
  readonly model: string | null
  readonly turns: ReadonlyArray<DashboardTurn>
}

export const loadDashboardConversation = (
  conversationId: string
): Effect.Effect<LoadedDashboardConversationPayload> =>
  Effect.tryPromise({
    try: async (signal): Promise<LoadedDashboardConversationPayload> => {
      const encoded = encodeURIComponent(conversationId)
      const [convRes, eventsRes] = await Promise.all([
        defaultApiHttpBoundary.fetch(`/api/v1/conversations/${encoded}`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" },
          signal,
          timeoutMs: 10_000
        }),
        defaultApiHttpBoundary.fetch(`/api/v1/conversations/${encoded}/events?after=0`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" },
          signal,
          timeoutMs: 10_000
        })
      ])
      let title = ""
      let model: string | null = null
      if (convRes.ok) {
        const convJson = (await convRes.json().catch(() => null)) as Record<string, unknown> | null
        const conv =
          convJson !== null && typeof convJson["conversation"] === "object" && convJson["conversation"] !== null
            ? (convJson["conversation"] as Record<string, unknown>)
            : convJson
        if (conv !== null) {
          if (typeof conv["title"] === "string") title = conv["title"].trim()
          if (typeof conv["model"] === "string" && conv["model"].trim().length > 0) {
            model = conv["model"].trim()
          }
        }
      }
      let rawEvents: Array<Record<string, unknown>> = []
      if (eventsRes.ok) {
        const evJson = (await eventsRes.json().catch(() => null)) as Record<string, unknown> | null
        if (evJson !== null && Array.isArray(evJson["events"])) {
          rawEvents = evJson["events"].filter(
            (item): item is Record<string, unknown> =>
              typeof item === "object" && item !== null && !Array.isArray(item)
          )
        }
      }
      const turns = reconstructDashboardTurnsFromEvents(rawEvents)
      if (title.length === 0) {
        const firstUser = turns.find((t) => t.role === "user")
        if (firstUser !== undefined) {
          title = deriveDashboardConversationTitle(firstUser.text)
        }
      }
      return { id: conversationId, title, model, turns }
    },
    catch: () => ({ id: conversationId, title: "", model: null, turns: [] })
  }).pipe(
    Effect.orElseSucceed(
      (): LoadedDashboardConversationPayload => ({
        id: conversationId,
        title: "",
        model: null,
        turns: []
      })
    )
  )

export const fetchDashboardCreditsBalanceMicros = (): Effect.Effect<number | null> =>
  Effect.tryPromise({
    try: async (signal): Promise<number | null> => {
      if (typeof fetch !== "function") return null
      const res = await defaultApiHttpBoundary.fetch("/api/credits/status", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
        signal,
        timeoutMs: 10_000
      })
      if (!res.ok) return null
      const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const bal = raw !== null ? raw["balanceUsdMicros"] : null
      return typeof bal === "number" && Number.isFinite(bal) ? Math.max(0, Math.trunc(bal)) : null
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))
