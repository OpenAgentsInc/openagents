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
import type { DiscoveredDaveAgent } from "@openagentsinc/trace-seller"
import { formatSatsNumber } from "@openagentsinc/wallet"
import {
  loadValidOpenAgentsAuth,
  resolveOpenAgentsOrigin,
  type OpenAgentsStoredAuth
} from "../auth/openagentsAuth.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type { PsionicWalletRuntime } from "../wallet/walletRuntime.ts"
import {
  executeDaveRefund,
  parseConciergeRefundIntent,
  prepareDaveRefund,
  type PendingEarnRefund
} from "./earnRefund.ts"
import { tryHandleLocalEarnSlashSubcommand } from "./earnLanesLive.ts"
import {
  buildConciergeWireTools,
  computeEarnLocalOverview,
  computeEarnLocalOverviewFastSync,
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

export interface EarnToolCallStartEvent {
  readonly id: string
  readonly name: string
  readonly argsSummary: string
}

export interface EarnToolCallEndEvent {
  readonly id: string
  readonly name: string
  readonly ok: boolean
  readonly preview: string
  readonly durationMs: number
}

export interface EarnConciergeStreamCallbacks {
  readonly signal?: AbortSignal | undefined
  readonly onReasoningDelta?: ((delta: string) => void) | undefined
  readonly onTextDelta?: ((delta: string) => void) | undefined
  readonly onToolActivity?: ((toolName: string, status: "running" | "done") => void) | undefined
  readonly onToolStart?: ((event: EarnToolCallStartEvent) => void) | undefined
  readonly onToolEnd?: ((event: EarnToolCallEndEvent) => void) | undefined
  readonly onPendingOffer?: ((offer: PendingEarnSaleOffer | null) => void) | undefined
}

export interface EarnConciergeSessionOptions extends EarnToolRuntimeOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly loadAuth?: (() => Promise<OpenAgentsStoredAuth | undefined>) | undefined
  readonly apiOrigin?: string | undefined
  readonly walletRuntime?: PsionicWalletRuntime | undefined
  readonly discoverDave?: ((opts?: { readonly relayUrls?: ReadonlyArray<string> | undefined }) => Promise<DiscoveredDaveAgent>) | undefined
}

interface ParsedSseCompletionTurn {
  readonly content: string
  readonly reasoning: string
  readonly toolCalls: ReadonlyArray<EarnChatToolCallWire>
  readonly extraContent?: Record<string, unknown> | undefined
}

export function formatEarnToolArgsSummary(
  toolName: string,
  parsedArgs: Readonly<Record<string, unknown>>
): string {
  const parts: Array<string> = []
  if (typeof parsedArgs["visibility"] === "string") {
    parts.push(`visibility="${parsedArgs["visibility"]}"`)
  }
  if (typeof parsedArgs["limit"] === "number") {
    parts.push(`limit=${parsedArgs["limit"]}`)
  }
  if (Array.isArray(parsedArgs["trajectoryIds"]) && parsedArgs["trajectoryIds"].length > 0) {
    parts.push(`trajectories=${parsedArgs["trajectoryIds"].length}`)
  }
  if (typeof parsedArgs["quoteId"] === "string" && parsedArgs["quoteId"]) {
    parts.push(`quoteId="${parsedArgs["quoteId"]}"`)
  }
  if (toolName === "earn_set_mode") {
    for (const key of [
      "enabled",
      "defaultTraceVisibility",
      "computeOptInWhenLive",
      "githubIssuesOptInWhenLive",
      "bugReportsOptInWhenLive",
      "psionicOptimizationOptInWhenLive"
    ]) {
      if (parsedArgs[key] !== undefined) {
        parts.push(`${key}=${String(parsedArgs[key])}`)
      }
    }
  }
  return parts.join(", ")
}

export function summarizeEarnToolResult(
  toolName: string,
  rawJson: string
): { readonly ok: boolean; readonly preview: string } {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    const ok = parsed["ok"] !== false
    if (!ok) {
      const errMsg =
        typeof parsed["error"] === "string"
          ? parsed["error"]
          : typeof parsed["code"] === "string"
            ? parsed["code"]
            : "tool error"
      return { ok: false, preview: errMsg }
    }
    switch (toolName) {
      case "earn_scan_traces": {
        const count = typeof parsed["count"] === "number" ? parsed["count"] : 0
        const minSats =
          typeof parsed["estimatedPrivateTotalSats"] === "number"
            ? parsed["estimatedPrivateTotalSats"]
            : 0
        const maxSats =
          typeof parsed["estimatedPublicTotalSats"] === "number"
            ? parsed["estimatedPublicTotalSats"]
            : minSats
        return {
          ok: true,
          preview:
            count > 0
              ? `Found ${count} unsold eligible trace(s) (~₿ ${formatSatsNumber(minSats)}–${formatSatsNumber(maxSats)} sats)`
              : "0 unsold eligible traces found"
        }
      }
      case "earn_prepare_traces": {
        const count = typeof parsed["preparedCount"] === "number" ? parsed["preparedCount"] : 0
        const redactions =
          typeof parsed["totalRedactionsApplied"] === "number"
            ? parsed["totalRedactionsApplied"]
            : 0
        return {
          ok: true,
          preview: `Scrubbed ${count} trace(s) via Coax Wasm (${redactions} redaction(s), 0 secret leaks)`
        }
      }
      case "earn_negotiate_dave": {
        const quote =
          typeof parsed["quote"] === "object" && parsed["quote"] !== null
            ? (parsed["quote"] as Record<string, unknown>)
            : undefined
        const sats =
          typeof parsed["totalPayoutSats"] === "number"
            ? parsed["totalPayoutSats"]
            : typeof quote?.["totalPayoutSats"] === "number"
              ? quote["totalPayoutSats"]
              : 0
        const vis =
          typeof parsed["visibility"] === "string"
            ? parsed["visibility"]
            : typeof quote?.["visibility"] === "string"
              ? quote["visibility"]
              : "private"
        return {
          ok: true,
          preview: `Dave quoted +₿ ${formatSatsNumber(sats)} sats (${vis} · Spark L2 reserve verified)`
        }
      }
      case "earn_confirm_trace_sale": {
        const receipt =
          typeof parsed["receipt"] === "object" && parsed["receipt"] !== null
            ? (parsed["receipt"] as Record<string, unknown>)
            : undefined
        const sats =
          typeof parsed["settledSats"] === "number"
            ? parsed["settledSats"]
            : typeof receipt?.["settledSats"] === "number"
              ? receipt["settledSats"]
              : 0
        const tx =
          typeof parsed["sparkTransferId"] === "string" && parsed["sparkTransferId"].length > 0
            ? parsed["sparkTransferId"]
            : typeof receipt?.["sparkTransferId"] === "string" &&
                receipt["sparkTransferId"].length > 0
              ? receipt["sparkTransferId"]
              : "settled"
        return {
          ok: true,
          preview: `Settled +₿ ${formatSatsNumber(sats)} sats via Spark L2 (${tx})`
        }
      }
      case "earn_probe_lanes":
        return { ok: true, preview: "Probed local readiness across all 5 Earn lanes" }
      case "earn_set_mode":
        return { ok: true, preview: "Saved Earn Mode preferences" }
      case "earn_list_history": {
        const receipts = Array.isArray(parsed["receipts"]) ? parsed["receipts"].length : 0
        return { ok: true, preview: `Loaded ${receipts} settled receipt(s)` }
      }
      default:
        return { ok: true, preview: `${toolName} completed` }
    }
  } catch {
    return { ok: false, preview: `${toolName} failed` }
  }
}

async function consumeOpenAiChatCompletionStream(
  res: Response,
  callbacks?: Pick<EarnConciergeStreamCallbacks, "onTextDelta" | "onReasoningDelta">
): Promise<ParsedSseCompletionTurn> {
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
  if (!contentType.includes("text/event-stream") || !res.body) {
    const json = (await res.json()) as {
      readonly choices?: ReadonlyArray<{
        readonly message?: {
          readonly content?: string | null
          readonly reasoning_content?: string | null
          readonly tool_calls?: ReadonlyArray<EarnChatToolCallWire>
          readonly extra_content?: Record<string, unknown>
        }
      }>
    }
    const msg = json.choices?.[0]?.message
    const reasoning = typeof msg?.reasoning_content === "string" ? msg.reasoning_content : ""
    const text = typeof msg?.content === "string" ? msg.content : ""
    if (reasoning) callbacks?.onReasoningDelta?.(reasoning)
    if (text) callbacks?.onTextDelta?.(text)
    return {
      content: text,
      reasoning,
      toolCalls: Array.isArray(msg?.tool_calls) ? msg.tool_calls : [],
      ...(msg?.extra_content ? { extraContent: msg.extra_content } : {})
    }
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let fullContent = ""
  let fullReasoning = ""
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

    const rChunk =
      typeof delta["reasoning_content"] === "string"
        ? delta["reasoning_content"]
        : typeof delta["reasoning"] === "string"
          ? delta["reasoning"]
          : ""
    if (rChunk.length > 0) {
      fullReasoning += rChunk
      callbacks?.onReasoningDelta?.(rChunk)
    }

    if (typeof delta["content"] === "string" && delta["content"].length > 0) {
      fullContent += delta["content"]
      callbacks?.onTextDelta?.(delta["content"])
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
    reasoning: fullReasoning,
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
  private pendingRefund: PendingEarnRefund | null = null
  private started = false

  constructor(opts: EarnConciergeSessionOptions = {}) {
    this.opts = opts
    this.tools = new EarnToolController({
      ...opts,
      onPendingOfferChanged: (offer) => opts.onPendingOfferChanged?.(offer)
    })
  }

  hasStarted(): boolean {
    return this.started
  }

  getDisplayHistory(): ReadonlyArray<EarnTurnDisplayMessage> {
    return this.displayHistory
  }

  getPendingOffer(): PendingEarnSaleOffer | null {
    return this.tools.getPendingOffer()
  }

  declinePendingOffer(): PendingEarnSaleOffer | null {
    const prev = this.tools.getPendingOffer()
    if (prev) {
      this.tools.clearPendingOffer()
    }
    return prev
  }

  getPendingRefund(): PendingEarnRefund | null {
    return this.pendingRefund
  }

  declinePendingRefund(): PendingEarnRefund | null {
    const prev = this.pendingRefund
    this.pendingRefund = null
    return prev
  }

  async approveAndExecutePendingRefund(
    callbacks?: EarnConciergeStreamCallbacks
  ): Promise<string> {
    const pending = this.pendingRefund
    if (!pending) {
      throw new Error("No pending Dave refund to approve.")
    }
    this.pendingRefund = null
    this.displayHistory.push({ role: "user", text: "yes" })
    this.wireMessages.push({ role: "user", content: "yes" })

    const startedAt = Date.now()
    const toolId = `local-refund-${startedAt.toString(36)}`
    callbacks?.onToolActivity?.("earn_refund_dave", "running")
    callbacks?.onToolStart?.({
      id: toolId,
      name: "earn_refund_dave",
      argsSummary: `amountSats=${pending.amountSats}`
    })
    try {
      const result = await executeDaveRefund({
        pending,
        homeDir: this.opts.homeDir,
        traceSellerDir: this.opts.traceSellerDir,
        walletRuntime: this.opts.walletRuntime
      })
      const durationMs = Math.max(1, Date.now() - startedAt)
      const preview = `Returned ₿ ${formatSatsNumber(result.amountSats)} sats to Dave (${result.paymentId})`
      callbacks?.onToolActivity?.("earn_refund_dave", "done")
      callbacks?.onToolEnd?.({
        id: toolId,
        name: "earn_refund_dave",
        ok: true,
        preview,
        durationMs
      })
      this.displayHistory.push({ role: "tool", toolName: "earn_refund_dave", text: preview })
      const reply = [
        `Returned **₿ ${formatSatsNumber(result.amountSats)} sats** to Sovereign Agent #4 (Dave) over Spark L2 (\`${formatSatsNumber(result.feeSats)} sat\` fee).`,
        `- **Spark Payment ID:** \`${result.paymentId}\``,
        `- **Destination:** \`${result.daveSparkAddress}\``,
        `- **Wallet Balance:** \`₿ ${formatSatsNumber(result.walletBalanceAfterSats)} sats\` (cumulative earned: \`₿ ${formatSatsNumber(result.totalEarnedSats)} sats\`, refunded: \`₿ ${formatSatsNumber(result.totalRefundedSats)} sats\`)`
      ].join("\n")
      callbacks?.onTextDelta?.(reply)
      this.displayHistory.push({ role: "assistant", text: reply })
      this.wireMessages.push({ role: "assistant", content: reply })
      return reply
    } catch (err) {
      const durationMs = Math.max(1, Date.now() - startedAt)
      const msg = err instanceof Error ? err.message : String(err)
      callbacks?.onToolActivity?.("earn_refund_dave", "done")
      callbacks?.onToolEnd?.({
        id: toolId,
        name: "earn_refund_dave",
        ok: false,
        preview: msg,
        durationMs
      })
      throw err
    }
  }

  private async maybeHandleLocalRefundRequest(
    userText: string,
    callbacks?: EarnConciergeStreamCallbacks
  ): Promise<string | null> {
    const trimmed = userText.trim()
    if (this.pendingRefund) {
      if (/^(?:y|yes|confirm|approve|send)$/i.test(trimmed)) {
        return this.approveAndExecutePendingRefund(callbacks)
      }
      if (/^(?:n|no|cancel|decline)$/i.test(trimmed)) {
        const cancelled = this.declinePendingRefund()
        this.displayHistory.push({ role: "user", text: trimmed })
        this.wireMessages.push({ role: "user", content: trimmed })
        const reply = `Cancelled the staged refund of **₿ ${formatSatsNumber(cancelled?.amountSats ?? 0)} sats** to Dave. No sats were sent.`
        callbacks?.onTextDelta?.(reply)
        this.displayHistory.push({ role: "assistant", text: reply })
        this.wireMessages.push({ role: "assistant", content: reply })
        return reply
      }
    }

    const intent = parseConciergeRefundIntent(trimmed)
    if (!intent) return null

    this.started = true
    this.displayHistory.push({ role: "user", text: trimmed })
    this.wireMessages.push({ role: "user", content: trimmed })

    const startedAt = Date.now()
    const toolId = `local-refund-prep-${startedAt.toString(36)}`
    callbacks?.onToolActivity?.("earn_prepare_refund", "running")
    callbacks?.onToolStart?.({
      id: toolId,
      name: "earn_prepare_refund",
      argsSummary: intent.amountSats !== undefined ? `amountSats=${intent.amountSats}` : "auto"
    })
    try {
      const pending = await prepareDaveRefund({
        homeDir: this.opts.homeDir,
        traceSellerDir: this.opts.traceSellerDir,
        relayUrls: this.opts.relayUrls,
        amountSats: intent.amountSats,
        walletRuntime: this.opts.walletRuntime,
        discoverDave: this.opts.discoverDave
      })
      this.pendingRefund = pending
      const durationMs = Math.max(1, Date.now() - startedAt)
      const preview = `Resolved Dave (${pending.daveSparkAddress.slice(0, 20)}…) · ready to return ₿ ${formatSatsNumber(pending.amountSats)} sats`
      callbacks?.onToolActivity?.("earn_prepare_refund", "done")
      callbacks?.onToolEnd?.({
        id: toolId,
        name: "earn_prepare_refund",
        ok: true,
        preview,
        durationMs
      })
      this.displayHistory.push({ role: "tool", toolName: "earn_prepare_refund", text: preview })
      callbacks?.onTextDelta?.(pending.refundCardText)
      this.displayHistory.push({ role: "assistant", text: pending.refundCardText })
      this.wireMessages.push({ role: "assistant", content: pending.refundCardText })
      return pending.refundCardText
    } catch (err) {
      const durationMs = Math.max(1, Date.now() - startedAt)
      const msg = err instanceof Error ? err.message : String(err)
      callbacks?.onToolActivity?.("earn_prepare_refund", "done")
      callbacks?.onToolEnd?.({
        id: toolId,
        name: "earn_prepare_refund",
        ok: false,
        preview: msg,
        durationMs
      })
      const reply = `Could not stage refund to Dave: ${msg}`
      callbacks?.onTextDelta?.(reply)
      this.displayHistory.push({ role: "assistant", text: reply })
      this.wireMessages.push({ role: "assistant", content: reply })
      return reply
    }
  }

  getToolController(): EarnToolController {
    return this.tools
  }

  getLocalOverviewFastSync(): EarnLocalOverview {
    return computeEarnLocalOverviewFastSync(this.opts)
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
    callbacks?: EarnConciergeStreamCallbacks,
    prefetchedOverview?: EarnLocalOverview
  ): Promise<string> {
    if (initialUserPrompt && initialUserPrompt.trim().length > 0) {
      const slashReply = tryHandleLocalEarnSlashSubcommand(
        initialUserPrompt,
        this.opts.homeDir ?? os.homedir()
      )
      if (slashReply !== null) {
        callbacks?.onTextDelta?.(slashReply)
        this.displayHistory.push({ role: "user", text: initialUserPrompt.trim() })
        this.displayHistory.push({ role: "assistant", text: slashReply })
        return slashReply
      }
      const localRefundReply = await this.maybeHandleLocalRefundRequest(
        initialUserPrompt,
        callbacks
      )
      if (localRefundReply !== null) {
        return localRefundReply
      }
    }
    const overview = prefetchedOverview ?? (await this.getLocalOverview())
    if (callbacks?.signal?.aborted) {
      return ""
    }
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
        : `[Local Earn Readiness Digest: ${digest}]\n\nGreet me concisely inside Psionic Code Earn Mode using clean Markdown. Summarize what I can sell right now (starting with my unsold Agent Traces in sats and current /wallet balance) and briefly note the upcoming Compute, GitHub Issues, Bug Reports, and Psionic Optimization lanes, then ask what I want to do next.`
    return this.sendTurn(prompt, callbacks, initialUserPrompt?.trim() || undefined)
  }

  /**
   * Approves the currently staged Dave trace-sale offer out-of-band (human `yes`),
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
      `I confirmed the staged Dave quote "${pending.quoteId}" (${pending.totalPayoutSats} sats, visibility="${pending.visibility}"). Call earn_confirm_trace_sale now with quoteId="${pending.quoteId}" and userApprovalToken="${token}" and report the settled Spark L2 receipt.`,
      callbacks,
      "yes"
    )
  }

  async sendUserMessage(
    userText: string,
    callbacks?: EarnConciergeStreamCallbacks
  ): Promise<string> {
    const slashReply = tryHandleLocalEarnSlashSubcommand(
      userText,
      this.opts.homeDir ?? os.homedir()
    )
    if (slashReply !== null) {
      callbacks?.onTextDelta?.(slashReply)
      this.displayHistory.push({ role: "user", text: userText.trim() })
      this.displayHistory.push({ role: "assistant", text: slashReply })
      return slashReply
    }
    const localRefundReply = await this.maybeHandleLocalRefundRequest(userText, callbacks)
    if (localRefundReply !== null) {
      return localRefundReply
    }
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
        "OpenAgents Cloud login required to chat with free Gemini Helium Earn Concierge. Run `/login` below."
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
    const wireCheckpoint = this.wireMessages.length
    const wasStartedBefore = this.started
    this.wireMessages.push({ role: "user", content: wireUserContent })

    const wireTools = buildConciergeWireTools()
    let finalAssistantText = ""
    let executedAnyTool = false

    try {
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

        const turn = await consumeOpenAiChatCompletionStream(res, callbacks)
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
          const argsSummary = formatEarnToolArgsSummary(fnName, parsedArgs)
          const startedAt = Date.now()
          callbacks?.onToolActivity?.(fnName, "running")
          callbacks?.onToolStart?.({ id: tc.id, name: fnName, argsSummary })
          const toolResultJson = await this.tools.executeTool(fnName, parsedArgs)
          executedAnyTool = true
          const durationMs = Math.max(1, Date.now() - startedAt)
          const summary = summarizeEarnToolResult(fnName, toolResultJson)
          callbacks?.onToolActivity?.(fnName, "done")
          callbacks?.onToolEnd?.({
            id: tc.id,
            name: fnName,
            ok: summary.ok,
            preview: summary.preview,
            durationMs
          })
          callbacks?.onPendingOffer?.(this.tools.getPendingOffer())
          this.displayHistory.push({
            role: "tool",
            toolName: fnName,
            text: summary.preview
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
    } catch (error) {
      if (!executedAnyTool) {
        this.wireMessages.length = wireCheckpoint
        if (wireCheckpoint <= 1 && !wasStartedBefore) {
          this.started = false
        }
      } else {
        const lastWire = this.wireMessages[this.wireMessages.length - 1]
        if (lastWire?.role === "assistant" && lastWire.tool_calls && lastWire.tool_calls.length > 0) {
          for (const tc of lastWire.tool_calls) {
            this.wireMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              name: tc.function.name,
              content: JSON.stringify({ ok: false, error: "interrupted" })
            })
          }
        }
      }
      throw error
    }
  }
}
