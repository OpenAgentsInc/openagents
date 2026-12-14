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
