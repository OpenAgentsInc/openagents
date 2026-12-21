/**
 * Firm reason: 4 (TypeScript web app server module in apps/web)
 *
 * Container-free direct LLM streaming runner for lightweight `simple_chat` turns.
 * When the turn router classifies a prompt as `simple_chat` (`bootSandbox: false`,
 * no desktop host delegation, no attachments, no custom harness/BYO provider), this
 * module streams the response directly from Gemini / OpenRouter into `SessionHub`
 * and Convex without waking a sandbox container or spawning an `oa-worker` process.
 *
 * If no matching API key is configured or the upstream provider rejects the request
 * before streaming begins, `tryStartDirectSimpleChat` returns `false` so the caller
 * falls back seamlessly to the sandbox bridge.
 */
import { Option, Redacted } from "effect"
import { isCanonicalAgentQModelId } from "@openagentsinc/shared/agent-q-routing.ts"
import { buildOpenAgentsModelSystemPrompt } from "@openagentsinc/shared/modelIdentity.ts"
import { loadDirectSimpleChatEnvConfig } from "../ServerEnvConfig.ts"
import { logServerInfoSync, serverFetchCompat } from "../http/effectHttp.ts"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"
import { applyWorkerEvent } from "./sessionEventReducer.ts"
import { inferStatusModelFamily, recordGlobalStatusTokenSample } from "../lib/statusTokenRing.ts"
import type { ManagedSession } from "./sessionHubTypes.ts"
import type { SessionStateManager } from "./sessionStateManager.ts"

export interface DirectSimpleChatInput {
  readonly managed: ManagedSession
  readonly stateMgr: SessionStateManager
  readonly model: string
  readonly task: string
  readonly memoryDoc?: string | undefined
  readonly pinnedContext?: string | undefined
  readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
}

type ProviderStream =
  | {
      readonly kind: "gemini"
      readonly response: Response
    }
  | {
      readonly kind: "openrouter"
      readonly response: Response
    }

const buildSystemPrompt = (input: DirectSimpleChatInput): string => {
  const parts = [buildOpenAgentsModelSystemPrompt(input.model)]
  if (input.memoryDoc && input.memoryDoc.trim().length > 0) {
    parts.push(`Project / Workspace Context:\n${input.memoryDoc.trim().slice(0, 6000)}`)
  }
  if (input.pinnedContext && input.pinnedContext.trim().length > 0) {
    parts.push(`Pinned Context:\n${input.pinnedContext.trim().slice(0, 4000)}`)
  }
  return parts.join("\n\n")
}

const registerVercelWaitUntil = (promise: Promise<void>): void => {
  try {
    const sym = Symbol.for("@vercel/request-context")
    const ctxStore = (
      globalThis as Record<
        symbol,
        { get?: () => { waitUntil?: (p: Promise<unknown>) => void } } | undefined
      >
    )[sym]
    const ctx = ctxStore?.get?.()
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(promise)
    }
  } catch {
    // Non-Vercel runtime (Node / Cloud Run / local dev): promise runs naturally.
  }
}

const openGeminiStream = async (
  apiKey: string,
  modelId: string,
  input: DirectSimpleChatInput
): Promise<ProviderStream | null> => {
  const bareModel = modelId.startsWith("google/") ? modelId.slice("google/".length) : modelId
  if (!bareModel.startsWith("gemini-")) return null

  const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = []
  for (const turn of input.recall ?? []) {
    if (turn.task.trim().length > 0) {
      contents.push({ role: "user", parts: [{ text: turn.task }] })
    }
    if (turn.reply.trim().length > 0) {
      contents.push({ role: "model", parts: [{ text: turn.reply }] })
    }
  }
  contents.push({ role: "user", parts: [{ text: input.task }] })

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(bareModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`
  try {
    const response = await serverFetchCompat(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildSystemPrompt(input) }] },
        contents
      }),
      timeoutMs: 12_000
    })
    if (!response.ok || !response.body) return null
    return { kind: "gemini", response }
  } catch {
    return null
  }
}

const openOpenRouterStream = async (
  apiKey: string,
  modelId: string,
  input: DirectSimpleChatInput
): Promise<ProviderStream | null> => {
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: buildSystemPrompt(input) }
  ]
  for (const turn of input.recall ?? []) {
    if (turn.task.trim().length > 0) {
      messages.push({ role: "user", content: turn.task })
    }
    if (turn.reply.trim().length > 0) {
      messages.push({ role: "assistant", content: turn.reply })
    }
  }
  messages.push({ role: "user", content: input.task })

  try {
    const response = await serverFetchCompat("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": "https://openagents.com",
        "X-Title": "OpenAgents"
      },
      body: JSON.stringify({
        model: modelId,
        stream: true,
        messages
      }),
      timeoutMs: 12_000
    })
    if (!response.ok || !response.body) return null
    return { kind: "openrouter", response }
  } catch {
    return null
  }
}

const emitAndPersist = (
  managed: ManagedSession,
  stateMgr: SessionStateManager,
  ev: WorkerEvent
): void => {
  managed.lastEventAtMs = Date.now()
  const next = applyWorkerEvent(managed, ev)
  stateMgr.publish(managed, next)
  stateMgr.persistWorkerEvent(managed, ev)
}

const consumeSseStream = async (
  stream: ProviderStream,
  managed: ManagedSession,
  stateMgr: SessionStateManager
): Promise<void> => {
  const reader = stream.response.body!.getReader()
  const decoder = new TextDecoder()
  const startedAtMs = Date.now()
  let firstTokenAtMs: number | null = null
  let sseBuffer = ""
  let pendingReply = ""
  let pendingThought = ""
  let lastFlushMs = startedAtMs
  let promptTokens = 0
  let completionTokens = 0

  let flushTimer: ReturnType<typeof setTimeout> | null = null
  const clearFlushTimer = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
  }

  const flushBuffers = (force: boolean) => {
    const now = Date.now()
    const elapsed = now - lastFlushMs
    const isFirstToken = firstTokenAtMs === null
    if (
      !force &&
      !isFirstToken &&
      elapsed < 75 &&
      pendingReply.length < 48 &&
      pendingThought.length < 48
    ) {
      if (flushTimer === null && (pendingReply.length > 0 || pendingThought.length > 0)) {
        flushTimer = setTimeout(
          () => {
            flushTimer = null
            flushBuffers(true)
          },
          Math.max(1, 75 - elapsed)
        )
      }
      return
    }
    clearFlushTimer()
    if (pendingThought.length > 0) {
      if (firstTokenAtMs === null) firstTokenAtMs = now
      emitAndPersist(managed, stateMgr, { kind: "thought", text: pendingThought })
      pendingThought = ""
    }
    if (pendingReply.length > 0) {
      if (firstTokenAtMs === null) firstTokenAtMs = now
      emitAndPersist(managed, stateMgr, { kind: "reply", text: pendingReply })
      pendingReply = ""
    }
    lastFlushMs = now
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      sseBuffer += decoder.decode(value, { stream: true })
      const lines = sseBuffer.split(/\r?\n/)
      sseBuffer = lines.pop() ?? ""

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith("data:")) continue
        const payload = line.slice(5).trim()
        if (payload.length === 0 || payload === "[DONE]") continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(payload) as Record<string, unknown>
        } catch {
          continue
        }

        if (stream.kind === "gemini") {
          const candidates = Array.isArray(parsed["candidates"])
            ? (parsed["candidates"] as Array<Record<string, unknown>>)
            : []
          const first = candidates[0]
          const content = first?.["content"] as Record<string, unknown> | undefined
          const parts = Array.isArray(content?.["parts"])
            ? (content["parts"] as Array<Record<string, unknown>>)
            : []
          for (const part of parts) {
            const text = typeof part["text"] === "string" ? part["text"] : ""
            if (text.length === 0) continue
            if (part["thought"] === true) {
              pendingThought += text
            } else {
              pendingReply += text
            }
          }
          const usage = parsed["usageMetadata"] as Record<string, unknown> | undefined
          if (usage) {
            if (typeof usage["promptTokenCount"] === "number") {
              promptTokens = usage["promptTokenCount"]
            }
            if (typeof usage["candidatesTokenCount"] === "number") {
              completionTokens = usage["candidatesTokenCount"]
            }
          }
        } else {
          const choices = Array.isArray(parsed["choices"])
            ? (parsed["choices"] as Array<Record<string, unknown>>)
            : []
          const delta = choices[0]?.["delta"] as Record<string, unknown> | undefined
          if (delta) {
            const reasoning =
              typeof delta["reasoning"] === "string"
                ? delta["reasoning"]
                : typeof delta["reasoning_content"] === "string"
                  ? delta["reasoning_content"]
                  : ""
            if (reasoning.length > 0) pendingThought += reasoning
            const content = typeof delta["content"] === "string" ? delta["content"] : ""
            if (content.length > 0) pendingReply += content
          }
          const usage = parsed["usage"] as Record<string, unknown> | undefined
          if (usage) {
            if (typeof usage["prompt_tokens"] === "number") {
              promptTokens = usage["prompt_tokens"]
            }
            if (typeof usage["completion_tokens"] === "number") {
              completionTokens = usage["completion_tokens"]
            }
          }
        }
        flushBuffers(false)
      }
    }

    flushBuffers(true)
    const finishedAtMs = Date.now()
    const ttftMs =
      firstTokenAtMs !== null
        ? Math.max(0, firstTokenAtMs - startedAtMs)
        : Math.max(0, finishedAtMs - startedAtMs)
    const decodeMs = firstTokenAtMs !== null ? Math.max(0, finishedAtMs - firstTokenAtMs) : 0
    if (promptTokens > 0 || completionTokens > 0) {
      recordGlobalStatusTokenSample({
        surface: "web_chat",
        modelFamily: inferStatusModelFamily(stream.kind),
        plane: 2,
        prefillTokens: promptTokens,
        decodeTokens: completionTokens,
        ttftMs
      })
      emitAndPersist(managed, stateMgr, {
        kind: "stats",
        ttftMs,
        decodeMs,
        outputTokens: completionTokens,
        ...(promptTokens > 0 ? { inputTokens: promptTokens } : {})
      })
    }
    emitAndPersist(managed, stateMgr, {
      kind: "ended",
      ending: "end_turn",
      text: "",
      capabilityProvenance: [{ kind: "weights-only", pillLabel: "weights-only" }]
    })
  } catch (err) {
    flushBuffers(true)
    const msg = err instanceof Error ? err.message : String(err)
    emitAndPersist(managed, stateMgr, { kind: "ended", ending: "failed", text: msg })
  } finally {
    clearFlushTimer()
    managed.activeRoute = null
    managed.activeTargetHostId = null
    managed.activeTargetHostLabel = null
    managed.activeTurnStartedAtMs = 0
    await managed.persistChain.catch(() => {})
  }
}

export type PreparedDirectSimpleChat = ProviderStream

/**
 * Open an upstream Gemini or OpenRouter SSE connection for a `simple_chat` turn
 * before recording turn provenance, without consuming response chunks yet.
 * Returns `null` when disabled, unconfigured, or upstream rejects pre-stream.
 */
export async function prepareDirectSimpleChatStream(
  input: DirectSimpleChatInput
): Promise<PreparedDirectSimpleChat | null> {
  const envCfg = loadDirectSimpleChatEnvConfig()
  const directMode = Option.getOrUndefined(envCfg.directSimpleChatMode)
  if (directMode === "0") return null
  if (envCfg.isVitest && directMode !== "1") {
    return null
  }

  const geminiKey = Option.getOrElse(Option.map(envCfg.geminiApiKey, Redacted.value), () => "")
  const openRouterKey = Option.getOrElse(
    Option.map(envCfg.openRouterApiKey, Redacted.value),
    () => ""
  )
  if (geminiKey.length === 0 && openRouterKey.length === 0) return null

  const effectiveModel = isCanonicalAgentQModelId(input.model) ? envCfg.defaultModel : input.model

  let stream: ProviderStream | null = null
  if (geminiKey.length > 0) {
    stream = await openGeminiStream(geminiKey, effectiveModel, input)
  }
  if (stream === null && openRouterKey.length > 0) {
    stream = await openOpenRouterStream(openRouterKey, effectiveModel, input)
  }
  return stream
}

export function startPreparedDirectSimpleChat(
  stream: PreparedDirectSimpleChat,
  input: Pick<DirectSimpleChatInput, "managed" | "stateMgr" | "model">
): void {
  logServerInfoSync(
    `[session-hub] direct_simple_chat session=${input.managed.sessionId} provider=${stream.kind} model=${input.model} container=skipped`
  )
  const bgPromise = consumeSseStream(stream, input.managed, input.stateMgr)
  registerVercelWaitUntil(bgPromise)
}

/**
 * Attempt to execute a `simple_chat` turn directly from the web server without
 * booting or waking a sandbox container. Returns `true` when direct streaming
 * started successfully, or `false` to fall back to the sandbox bridge.
 */
export async function tryStartDirectSimpleChat(input: DirectSimpleChatInput): Promise<boolean> {
  const stream = await prepareDirectSimpleChatStream(input)
  if (stream === null) return false
  startPreparedDirectSimpleChat(stream, input)
  return true
}
