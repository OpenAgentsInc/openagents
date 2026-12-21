/**
 * Isolated Zero-Cost Cloud Gemini Helium (`google/gemini-helium`) Earn Mode Concierge
 * Agent Loop (`#14977`).
 *
 * Invariants:
 *   1. Routes 100% through `https://openagents.com/api/v1/chat/completions` (or configured
 *      staging/local OpenAgents gateway) with `X-OpenAgents-Surface: earn-concierge` —
 *      NEVER directly to `generativelanguage.googleapis.com` or Vertex AI.
 *   2. Completely isolated from the user's active coding `ChatSession` (zero model switch,
 *      zero system-prompt/tool mutation, 100% L1 KV prefix-cache preservation).
 *   3. Transcripts are tagged `_DO_NOT_SELL: true` / `com.openagents.earn.concierge: true`
 *      so Earn Concierge sessions are never recursively scanned as sellable traces.
 */
import os from "node:os"
import {
  EARN_CONCIERGE_MAX_TOKENS,
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SURFACE_HEADER,
  EARN_CONCIERGE_SURFACE_VALUE,
  EARN_CONCIERGE_SYSTEM_PROMPT_V1
} from "@openagentsinc/shared/earn-concierge.ts"
import {
  loadValidOpenAgentsAuth,
  resolveOpenAgentsOrigin,
  type OpenAgentsStoredAuth
} from "../auth/openagentsAuth.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  buildConciergeWireTools,
  computeEarnLocalOverview,
  EarnToolController,
  type EarnLocalOverview,
  type EarnToolRuntimeOptions,
  type PendingEarnSaleOffer
} from "./earnTools.ts"

export interface EarnChatToolCallWire {
  readonly id: string
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly arguments: string
  }
  readonly extra_content?: Record<string, unknown> | undefined
}

export type EarnConciergeWireMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string }
  | {
      readonly role: "assistant"
      readonly content: string | null
      readonly tool_calls?: ReadonlyArray<EarnChatToolCallWire> | undefined
      readonly extra_content?: Record<string, unknown> | undefined
    }
  | {
      readonly role: "tool"
      readonly tool_call_id: string
      readonly name: string
      readonly content: string
    }

export interface EarnTurnDisplayMessage {
  readonly role: "user" | "assistant" | "tool"
  readonly text: string
  readonly toolName?: string | undefined
}

export interface EarnConciergeStreamCallbacks {
  readonly signal?: AbortSignal | undefined
  readonly onTextDelta?: ((delta: string) => void) | undefined
  readonly onToolActivity?: ((toolName: string, status: "running" | "done") => void) | undefined
  readonly onPendingOffer?: ((offer: PendingEarnSaleOffer | null) => void) | undefined
}

export interface EarnConciergeSessionOptions extends EarnToolRuntimeOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly loadAuth?: (() => Promise<OpenAgentsStoredAuth | undefined>) | undefined
  readonly apiOrigin?: string | undefined
}

interface ParsedSseCompletionTurn {
  readonly content: string
  readonly toolCalls: ReadonlyArray<EarnChatToolCallWire>
  readonly extraContent?: Record<string, unknown> | undefined
}

async function consumeOpenAiChatCompletionStream(
  res: Response,
  onTextDelta?: (delta: string) => void
): Promise<ParsedSseCompletionTurn> {
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
  if (!contentType.includes("text/event-stream") || !res.body) {
    const json = (await res.json()) as {
      readonly choices?: ReadonlyArray<{
        readonly message?: {
          readonly content?: string | null
          readonly tool_calls?: ReadonlyArray<EarnChatToolCallWire>
          readonly extra_content?: Record<string, unknown>
        }
      }>
    }
    const msg = json.choices?.[0]?.message
    const text = typeof msg?.content === "string" ? msg.content : ""
    if (text && onTextDelta) onTextDelta(text)
    return {
      content: text,
      toolCalls: Array.isArray(msg?.tool_calls) ? msg.tool_calls : [],
      ...(msg?.extra_content ? { extraContent: msg.extra_content } : {})
    }
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let fullContent = ""
  let messageExtraContent: Record<string, unknown> | undefined
  const toolBuilders = new Map<
    number,
    { id: string; name: string; args: string; extraContent?: Record<string, unknown> | undefined }
  >()

  const processLine = (rawLine: string) => {
    const line = rawLine.trim()
    if (!line.startsWith("data:")) return
    const payload = line.slice(5).trim()
    if (!payload || payload === "[DONE]") return
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(payload) as Record<string, unknown>
    } catch {
      return
    }
    const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : []
    const choice = choices[0] as Record<string, unknown> | undefined
    const delta =
      choice && typeof choice["delta"] === "object" && choice["delta"] !== null
        ? (choice["delta"] as Record<string, unknown>)
        : undefined
    if (!delta) return

    if (
      typeof delta["extra_content"] === "object" &&
      delta["extra_content"] !== null &&
      !Array.isArray(delta["extra_content"])
    ) {
      messageExtraContent = {
        ...(messageExtraContent ?? {}),
        ...(delta["extra_content"] as Record<string, unknown>)
      }
    }

    if (typeof delta["content"] === "string" && delta["content"].length > 0) {
      fullContent += delta["content"]
      onTextDelta?.(delta["content"])
    }

    if (Array.isArray(delta["tool_calls"])) {
      for (const rawTc of delta["tool_calls"]) {
        if (!rawTc || typeof rawTc !== "object") continue
        const tc = rawTc as Record<string, unknown>
        const idx = typeof tc["index"] === "number" ? tc["index"] : 0
        const existing = toolBuilders.get(idx) ?? {
          id: `earn_call_${idx + 1}`,
          name: "",
          args: ""
        }
        if (typeof tc["id"] === "string" && tc["id"]) {
          existing.id = tc["id"]
        }
        if (
          typeof tc["extra_content"] === "object" &&
          tc["extra_content"] !== null &&
          !Array.isArray(tc["extra_content"])
        ) {
          existing.extraContent = {
            ...(existing.extraContent ?? {}),
            ...(tc["extra_content"] as Record<string, unknown>)
          }
        }
        const fn =
          typeof tc["function"] === "object" && tc["function"] !== null
            ? (tc["function"] as Record<string, unknown>)
            : undefined
        if (typeof fn?.["name"] === "string" && fn["name"]) {
          existing.name += fn["name"]
        }
        if (typeof fn?.["arguments"] === "string" && fn["arguments"]) {
          existing.args += fn["arguments"]
        }
        toolBuilders.set(idx, existing)
      }
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let nl = buffer.indexOf("\n")
    while (nl !== -1) {
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      processLine(line)
      nl = buffer.indexOf("\n")
    }
  }
  buffer += decoder.decode()
  if (buffer.trim().length > 0) {
    for (const line of buffer.split("\n")) processLine(line)
  }

  const toolCalls: Array<EarnChatToolCallWire> = Array.from(toolBuilders.entries())
    .sort((a, b) => a[0] - b[0])
    .filter(([, v]) => v.name.trim().length > 0)
    .map(([, v]) => ({
      id: v.id,
      type: "function" as const,
      function: {
        name: v.name.trim(),
        arguments: v.args || "{}"
      },
      ...(v.extraContent ? { extra_content: v.extraContent } : {})
    }))

  return {
    content: fullContent,
    toolCalls,
    ...(messageExtraContent ? { extraContent: messageExtraContent } : {})
  }
}

export class EarnConciergeSession {
  readonly _DO_NOT_SELL = true as const
  private readonly opts: EarnConciergeSessionOptions
  private readonly tools: EarnToolController
  private readonly wireMessages: Array<EarnConciergeWireMessage> = [
    { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 }
  ]
  private readonly displayHistory: Array<EarnTurnDisplayMessage> = []
  private started = false

  constructor(opts: EarnConciergeSessionOptions = {}) {
    this.opts = opts
    this.tools = new EarnToolController({
      ...opts,
      onPendingOfferChanged: (offer) => opts.onPendingOfferChanged?.(offer)
    })
  }

  getDisplayHistory(): ReadonlyArray<EarnTurnDisplayMessage> {
    return this.displayHistory
  }

  getPendingOffer(): PendingEarnSaleOffer | null {
    return this.tools.getPendingOffer()
  }

  getToolController(): EarnToolController {
    return this.tools
  }

  async getLocalOverview(): Promise<EarnLocalOverview> {
    return computeEarnLocalOverview(this.opts)
  }

  /**
   * Starts the guided Earn Mode conversation with Cloud `google/gemini-helium`
   * seeded by a fast local read-only inventory digest (`0` raw code/secret bytes).
   */
  async startSession(
    initialUserPrompt?: string,
    callbacks?: EarnConciergeStreamCallbacks
  ): Promise<string> {
    const overview = await this.getLocalOverview()
    const digest = JSON.stringify({
      earnModeEnabled: overview.state.enabled,
      walletInitialized: overview.walletInitialized,
      walletBalanceSats: overview.walletBalanceSats,
      unsoldEligibleTraces: overview.unsoldEligibleCount,
      estimatedPrivateSats: overview.estimatedPrivateTotalSats,
      estimatedPublicSats: overview.estimatedPublicTotalSats,
      lanes: overview.lanes
    })
    this.started = true
    const prompt =
      initialUserPrompt && initialUserPrompt.trim().length > 0
        ? `[Local Earn Readiness Digest: ${digest}]\n\nUser request: ${initialUserPrompt.trim()}`
        : `[Local Earn Readiness Digest: ${digest}]\n\nGreet me concisely inside Psionic Code Earn Mode. Summarize what I can sell right now (starting with my unsold Agent Traces in sats and current /wallet balance) and briefly note the upcoming Compute, GitHub Issues, Bug Reports, and Psionic Optimization lanes, then offer clear next steps.`
    return this.sendTurn(prompt, callbacks, initialUserPrompt?.trim() || undefined)
  }

  /**
   * Approves the currently staged Dave trace-sale offer out-of-band (human keypress `[y]`),
   * minting a single-use `userApprovalToken` and completing settlement through the concierge.
   */
  async approveAndSettlePendingOffer(
    callbacks?: EarnConciergeStreamCallbacks
  ): Promise<string> {
    const pending = this.tools.getPendingOffer()
    if (!pending) {
      throw new Error("No pending trace-sale offer to approve.")
    }
    const token = this.tools.mintHumanApprovalForPendingOffer()
    if (!token) {
      throw new Error("Failed to mint approval token for pending offer.")
    }
    return this.sendTurn(
      `I confirmed the Offer Card for quoteId "${pending.quoteId}" (${pending.totalPayoutSats} sats, visibility="${pending.visibility}"). Call earn_confirm_trace_sale now with quoteId="${pending.quoteId}" and userApprovalToken="${token}" and report the settled Spark L2 receipt.`,
      callbacks,
      `[Confirmed Offer Card · ${pending.totalPayoutSats} sats (${pending.visibility})]`
    )
  }

  async sendUserMessage(
    userText: string,
    callbacks?: EarnConciergeStreamCallbacks
  ): Promise<string> {
    if (!this.started) {
      return this.startSession(userText, callbacks)
    }
    return this.sendTurn(userText.trim(), callbacks, userText.trim())
  }

  private async resolveAuth(): Promise<OpenAgentsStoredAuth> {
    const homeDir = this.opts.homeDir ?? os.homedir()
    const auth = this.opts.loadAuth
      ? await this.opts.loadAuth()
      : await loadValidOpenAgentsAuth({ homeDir })
    if (!auth || !auth.accessToken.trim()) {
      throw new Error(
        "OpenAgents Cloud login required to chat with free Gemini Helium Earn Concierge. Press [l] or run `/login`."
      )
    }
    return auth
  }

  private async sendTurn(
    wireUserContent: string,
    callbacks?: EarnConciergeStreamCallbacks,
    displayUserText?: string
  ): Promise<string> {
    const auth = await this.resolveAuth()
    const fetchFn = this.opts.fetchImpl ?? globalThis.fetch
    const origin = (this.opts.apiOrigin ?? auth.origin ?? resolveOpenAgentsOrigin()).replace(
      /\/+$/,
      ""
    )
    const endpoint = `${origin}/api/v1/chat/completions`

    if (displayUserText) {
      this.displayHistory.push({ role: "user", text: displayUserText })
    }
    this.wireMessages.push({ role: "user", content: wireUserContent })

    const wireTools = buildConciergeWireTools()
    let finalAssistantText = ""

    for (let round = 0; round < 6; round += 1) {
      if (callbacks?.signal?.aborted) {
        throw new Error("Earn Concierge turn aborted.")
      }
      const res = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
          authorization: `Bearer ${auth.accessToken}`,
          [EARN_CONCIERGE_SURFACE_HEADER]: EARN_CONCIERGE_SURFACE_VALUE,
          "x-psionic-code-version": PSIONIC_CODE_VERSION
        },
        body: JSON.stringify({
          model: EARN_CONCIERGE_MODEL_ID,
          stream: true,
          max_tokens: EARN_CONCIERGE_MAX_TOKENS,
          temperature: 0.3,
          messages: this.wireMessages,
          tools: wireTools
        }),
        ...(callbacks?.signal ? { signal: callbacks.signal } : {})
      })

      if (!res.ok) {
        const errBody = await res.text().catch(() => "")
        throw new Error(
          `Earn Concierge HTTP ${res.status}: ${errBody.slice(0, 240) || res.statusText}`
        )
      }

      const turn = await consumeOpenAiChatCompletionStream(res, callbacks?.onTextDelta)
      if (turn.toolCalls.length === 0) {
        finalAssistantText = turn.content.trim()
        this.wireMessages.push({
          role: "assistant",
          content: finalAssistantText,
          ...(turn.extraContent ? { extra_content: turn.extraContent } : {})
        })
        if (finalAssistantText) {
          this.displayHistory.push({ role: "assistant", text: finalAssistantText })
        }
        return finalAssistantText
      }

      this.wireMessages.push({
        role: "assistant",
        content: turn.content || null,
        tool_calls: turn.toolCalls,
        ...(turn.extraContent ? { extra_content: turn.extraContent } : {})
      })
      if (turn.content.trim()) {
        finalAssistantText += `${turn.content.trim()}\n`
      }

      for (const tc of turn.toolCalls) {
        const fnName = tc.function.name
        let parsedArgs: Record<string, unknown> = {}
        try {
          const raw = JSON.parse(tc.function.arguments || "{}")
          if (raw && typeof raw === "object" && !Array.isArray(raw)) {
            parsedArgs = raw as Record<string, unknown>
          }
        } catch {
          parsedArgs = {}
        }
        callbacks?.onToolActivity?.(fnName, "running")
        const toolResultJson = await this.tools.executeTool(fnName, parsedArgs)
        callbacks?.onToolActivity?.(fnName, "done")
        callbacks?.onPendingOffer?.(this.tools.getPendingOffer())
        this.displayHistory.push({
          role: "tool",
          toolName: fnName,
          text: `${fnName} completed`
        })
        this.wireMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: fnName,
          content: toolResultJson
        })
      }
    }

    return finalAssistantText.trim()
  }
}
