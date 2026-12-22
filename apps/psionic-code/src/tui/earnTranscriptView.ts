/**
 * First-class Earn Mode Chat Transcript View Controller (`psionic/oa-earn`).
 *
 * Renders the zero-cost Cloud Google Gemini Helium (`google/gemini-helium`) Earn Mode
 * concierge directly on Psionic Code's standard scrollable Markdown transcript
 * (`ScrollBoxRenderable` + `SubagentViewController` + `createPsionicMarkdownRenderable`
 * + `createPsionicThinkingBlock` + `PSIONIC_GLYPHS.pointer` user prompt bars + `●`/`⎿`
 * tool call blocks), while keeping the real bottom `TextareaRenderable` composer live
 * and focused and keeping the active coding `ChatSession` 100% isolated.
 */
import type { CliRenderer, Renderable, ScrollBoxRenderable, SyntaxStyle } from "@opentui/core"
import { EARN_CONCIERGE_MODEL_ID } from "@openagentsinc/shared/earn-concierge.ts"
import { formatSatsNumber } from "@openagentsinc/wallet"
import type { AgentId, ToolCallId } from "../contracts/ids.ts"
import type { SubagentRecordView, SubagentTranscriptEntry } from "../contracts/sessionView.ts"
import {
  EarnConciergeSession,
  type EarnConciergeSessionOptions,
  type EarnConciergeStreamCallbacks
} from "../earn/earnConciergeAgent.ts"
import type { PendingEarnRefund } from "../earn/earnRefund.ts"
import type { EarnLocalOverview, PendingEarnSaleOffer } from "../earn/earnTools.ts"
import { renderSubagentChat, SubagentViewController } from "./subagentView.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export interface EarnTurnUiCallbacks {
  readonly signal?: AbortSignal | undefined
  readonly onSpinnerVerb?: ((verb: string) => void) | undefined
  readonly onStreamTokens?: ((tokens: number) => void) | undefined
}

export interface EarnTranscriptControllerOptions extends EarnConciergeSessionOptions {
  readonly onRender?: (() => void) | undefined
  readonly onSettled?: (() => void) | undefined
}

const APPROVE_OFFER_RE = /^(?:y|yes|confirm|approve)$/i
const DECLINE_OFFER_RE = /^(?:n|no|cancel|decline)$/i

function formatEarnPurposeSummary(
  overview: EarnLocalOverview | null,
  pendingOffer: PendingEarnSaleOffer | null
): string {
  if (pendingOffer) {
    return `Offer ready: +₿ ${formatSatsNumber(pendingOffer.totalPayoutSats)} sats (${pendingOffer.traceCount} trace · ${pendingOffer.visibility}) · reply "yes" or "no"`
  }
  if (!overview) {
    return "Gemini Helium ($0.00 sponsored)"
  }
  const statusTag = overview.state.enabled ? "ON" : "PAUSED"
  const unsoldPart = overview.scanPending
    ? "Scanning local traces…"
    : overview.unsoldEligibleCount > 0
      ? `Estimate (unquoted): ~₿ ${formatSatsNumber(overview.estimatedPrivateTotalSats)}–${formatSatsNumber(overview.estimatedPublicTotalSats)} sats across ${overview.unsoldEligibleCount} trace(s) · final payout set on offer`
      : "Estimate (unquoted): 0 eligible local traces found yet"
  const walletPart = `Wallet ₿ ${formatSatsNumber(overview.walletBalanceSats)} sats`
  return `${statusTag} · ${unsoldPart} · ${walletPart} · $0.00`
}

export function formatPendingOfferMarkdownCard(offer: PendingEarnSaleOffer): string {
  return [
    `> **Dave Spark L2 Offer Ready** (\`${offer.quoteId}\`)`,
    `> - **Payout:** \`+₿ ${formatSatsNumber(offer.totalPayoutSats)} sats\` (\`0\` Spark L2 fee → \`/wallet\`)`,
    `> - **Artifacts:** \`${offer.traceCount}\` scrubbed \`ATIF-v2.0\` trace(s) (\`${offer.redactionsApplied}\` Coax Wasm redaction(s) · \`${offer.visibility}\`)`,
    `> - **Buyer Reserve:** \`₿ ${formatSatsNumber(offer.daveVerifiedBalanceSats)} sats\` verified on Sovereign Agent #4 (**Dave**)`,
    `>`,
    `> Type **\`yes\`** below to sign \`kind:31920\` and settle \`+₿ ${formatSatsNumber(offer.totalPayoutSats)} sats\`, or **\`no\`** to cancel (\`0\` bytes uploaded).`
  ].join("\n")
}

function buildSignedOutOverviewMarkdown(overview: EarnLocalOverview): string {
  const unsoldLine = overview.scanPending
    ? "- **Unsold Agent Traces:** Scanning local coding sessions…"
    : overview.unsoldEligibleCount > 0
      ? `- **Unsold Agent Traces:** \`${overview.unsoldEligibleCount}\` eligible local session(s) — **Estimate (unquoted): ~₿ ${formatSatsNumber(overview.estimatedPrivateTotalSats)}–${formatSatsNumber(overview.estimatedPublicTotalSats)} sats** (final payout set on offer)`
      : `- **Unsold Agent Traces:** \`0\` eligible local sessions right now (\`4+\` steps & \`2+\` tool calls qualify)`
  return [
    "### Earn Mode · OpenAgents Cloud Login Required",
    "",
    "Chatting with the **$0.00 Google Gemini Helium** Earn Concierge requires a free OpenAgents Cloud session.",
    "",
    unsoldLine,
    `- **Local Spark L2 Wallet:** \`₿ ${formatSatsNumber(overview.walletBalanceSats)} sats\` (${overview.walletInitialized ? "initialized" : "auto-initializes on first payout"})`,
    `- **5 Earning Lanes:** **Agent Traces** (\`ATIF-v2.0\`, live now), plus upcoming **Spare Compute**, **GitHub Issues**, **Reproducible Bug Reports**, and **Psionic Optimization**.`,
    "",
    "Run **`/login`** in the prompt below to sign in, then run **`/earn`** to start selling traces for `0`-fee Spark L2 sats."
  ].join("\n")
}

export class EarnTranscriptController {
  readonly session: EarnConciergeSession
  private readonly onRender: (() => void) | undefined
  private readonly onSettled: (() => void) | undefined
  private readonly viewController: SubagentViewController<Renderable>
  private readonly entries: Array<SubagentTranscriptEntry> = []
  private latestOverview: EarnLocalOverview | null = null
  private greetedWithCloud = false
  private showingSignedOutNotice = false
  private status: SubagentRecordView["status"] = "completed"
  private activitySummary: string | undefined
  private startTime = Date.now()
  private endTime: number | undefined = Date.now()
  private toolCount = 0
  private tokenCount = 0
  private lastOfferCardQuoteId: string | null = null

  constructor(scrollBox: ScrollBoxRenderable, opts: EarnTranscriptControllerOptions = {}) {
    this.onRender = opts.onRender
    this.onSettled = opts.onSettled
    this.viewController = new SubagentViewController<Renderable>({
      add: (node) => scrollBox.add(node),
      remove: (node) => scrollBox.remove(node),
      getChildren: () => scrollBox.getChildren()
    })
    this.session = new EarnConciergeSession({
      ...opts,
      onPendingOfferChanged: (offer) => {
        opts.onPendingOfferChanged?.(offer)
        this.emitRender()
      }
    })
  }

  getOverview(): EarnLocalOverview | null {
    return this.latestOverview
  }

  getPendingOffer(): PendingEarnSaleOffer | null {
    return this.session.getPendingOffer()
  }

  getPendingRefund(): PendingEarnRefund | null {
    return this.session.getPendingRefund()
  }

  getEntries(): ReadonlyArray<SubagentTranscriptEntry> {
    return this.entries
  }

  isRunning(): boolean {
    return this.status === "running"
  }

  getComposerPlaceholder(): string {
    const offer = this.session.getPendingOffer()
    if (offer) {
      return `Type "yes" to confirm +₿ ${formatSatsNumber(offer.totalPayoutSats)} sats, "no" to cancel, or ask a follow-up… (Esc to exit)`
    }
    const refund = this.session.getPendingRefund()
    if (refund) {
      return `Type "yes" to return ₿ ${formatSatsNumber(refund.amountSats)} sats to Dave, "no" to cancel… (Esc to exit)`
    }
    if (this.latestOverview && !this.latestOverview.cloudAuthenticated) {
      return "Run /login to chat with free Gemini Helium, or Esc to return to coding"
    }
    return "Message Earn Concierge (Gemini Helium · $0.00)… (Esc to return to coding)"
  }

  buildRecordView(): SubagentRecordView {
    return {
      id: "earn-concierge" as AgentId,
      subagentType: "Earn Mode",
      description: "Zero-cost Gemini Helium Earn Concierge",
      purposeSummary: formatEarnPurposeSummary(this.latestOverview, this.session.getPendingOffer()),
      activitySummary: this.activitySummary,
      prompt: "/earn",
      model: EARN_CONCIERGE_MODEL_ID,
      startTime: this.startTime,
      lastActivityAt: Date.now(),
      endTime: this.endTime,
      status: this.status,
      progressSummary: this.activitySummary ?? "Ready",
      toolCount: this.toolCount,
      tokenCount: this.tokenCount,
      dismissed: false,
      entries: this.entries
    }
  }

  render(
    renderer: CliRenderer,
    scrollBox: ScrollBoxRenderable,
    syntaxStyle: SyntaxStyle,
    theme: PsionicThemeTokens,
    thinkingSyntaxStyle: SyntaxStyle = syntaxStyle
  ): void {
    renderSubagentChat(
      renderer,
      scrollBox,
      syntaxStyle,
      theme,
      this.buildRecordView(),
      thinkingSyntaxStyle,
      this.viewController
    )
  }

  appendLocalMarkdownNotice(markdown: string): void {
    const trimmed = markdown.trim()
    if (!trimmed) return
    this.entries.push({ kind: "reply", text: trimmed, streaming: false })
    this.emitRender()
  }

  hydrateFastOverview(): EarnLocalOverview {
    const fast = this.session.getLocalOverviewFastSync()
    if (!this.latestOverview || this.latestOverview.scanPending || !fast.scanPending) {
      this.latestOverview = fast
    }
    return this.latestOverview
  }

  async refreshOverview(): Promise<EarnLocalOverview> {
    const overview = await this.session.getLocalOverview()
    this.latestOverview = overview
    this.emitRender()
    return overview
  }

  async enter(initialPrompt?: string, ui?: EarnTurnUiCallbacks): Promise<void> {
    const fastOverview = this.hydrateFastOverview()
    const trimmedPrompt = initialPrompt?.trim() || undefined

    if (!fastOverview.cloudAuthenticated) {
      if (trimmedPrompt) {
        this.entries.push({ kind: "prompt", text: trimmedPrompt })
      }
      let signedOutEntry:
        | Extract<SubagentTranscriptEntry, { readonly kind: "reply" }>
        | undefined
      if (!this.showingSignedOutNotice || trimmedPrompt) {
        this.showingSignedOutNotice = true
        signedOutEntry = {
          kind: "reply",
          text: buildSignedOutOverviewMarkdown(fastOverview),
          streaming: false
        }
        this.entries.push(signedOutEntry)
      }
      this.emitRender()
      if (fastOverview.scanPending) {
        void this.refreshOverview()
          .then((full) => {
            if (signedOutEntry && !full.cloudAuthenticated) {
              signedOutEntry.text = buildSignedOutOverviewMarkdown(full)
              this.emitRender()
            }
          })
          .catch(() => {})
      }
      return
    }

    if (this.showingSignedOutNotice && !this.greetedWithCloud) {
      this.entries.length = 0
      this.showingSignedOutNotice = false
    }

    if (trimmedPrompt) {
      await this.submitUserPrompt(trimmedPrompt, ui)
      return
    }

    if (!this.greetedWithCloud) {
      this.greetedWithCloud = true
      await this.runStreamingTurn(
        undefined,
        async (cbs) => {
          const overview = await (async () => {
            if (fastOverview.scanPending) {
              this.activitySummary = "Scanning local traces…"
              ui?.onSpinnerVerb?.("Earn Concierge · Scanning local traces…")
              this.emitRender()
            }
            const next = await this.refreshOverview()
            if (cbs.signal?.aborted) return next
            this.activitySummary = "Gemini Helium ($0.00)"
            ui?.onSpinnerVerb?.("Earn Concierge · Gemini Helium ($0.00)…")
            this.emitRender()
            return next
          })()
          if (cbs.signal?.aborted) {
            this.greetedWithCloud = false
            return ""
          }
          return this.session.startSession(undefined, cbs, overview)
        },
        ui
      )
      return
    }

    if (fastOverview.scanPending) {
      void this.refreshOverview().catch(() => {})
    }
  }

  async submitUserPrompt(rawText: string, ui?: EarnTurnUiCallbacks): Promise<void> {
    const trimmed = rawText.trim()
    if (!trimmed) return

    const pending = this.session.getPendingOffer()
    if (pending && APPROVE_OFFER_RE.test(trimmed)) {
      const settledQuoteId = pending.quoteId
      await this.runStreamingTurn(
        trimmed,
        (cbs) => this.session.approveAndSettlePendingOffer(cbs),
        ui
      )
      await this.refreshOverview()
      if (this.session.getPendingOffer()?.quoteId !== settledQuoteId) {
        this.onSettled?.()
      }
      return
    }

    if (pending && DECLINE_OFFER_RE.test(trimmed)) {
      this.entries.push({ kind: "prompt", text: trimmed })
      const cleared = this.session.declinePendingOffer()
      this.lastOfferCardQuoteId = null
      this.entries.push({
        kind: "reply",
        text: cleared
          ? `Cancelled staged Dave quote \`${cleared.quoteId}\` (\`+₿ ${formatSatsNumber(cleared.totalPayoutSats)} sats\`) — **0 bytes** uploaded to Dave.`
          : "No pending offer to cancel.",
        streaming: false
      })
      this.emitRender()
      return
    }

    const pendingRefund = this.session.getPendingRefund()
    if (pendingRefund && APPROVE_OFFER_RE.test(trimmed)) {
      await this.runStreamingTurn(
        trimmed,
        (cbs) => this.session.approveAndExecutePendingRefund(cbs),
        ui
      )
      await this.refreshOverview()
      this.onSettled?.()
      return
    }
    if (pendingRefund && DECLINE_OFFER_RE.test(trimmed)) {
      this.entries.push({ kind: "prompt", text: trimmed })
      const cleared = this.session.declinePendingRefund()
      this.entries.push({
        kind: "reply",
        text: cleared
          ? `Cancelled staged refund of \`₿ ${formatSatsNumber(cleared.amountSats)} sats\` to Dave — **0 sats** sent.`
          : "No pending refund to cancel.",
        streaming: false
      })
      this.emitRender()
      return
    }

    const overview = this.latestOverview ?? this.hydrateFastOverview()
    if (!overview.cloudAuthenticated) {
      const refreshed = this.session.getLocalOverviewFastSync()
      this.latestOverview = refreshed
      if (!refreshed.cloudAuthenticated) {
        this.entries.push({ kind: "prompt", text: trimmed })
        const signedOutEntry: Extract<SubagentTranscriptEntry, { readonly kind: "reply" }> = {
          kind: "reply",
          text: buildSignedOutOverviewMarkdown(refreshed),
          streaming: false
        }
        this.entries.push(signedOutEntry)
        this.emitRender()
        if (refreshed.scanPending) {
          void this.refreshOverview()
            .then((full) => {
              if (!full.cloudAuthenticated) {
                signedOutEntry.text = buildSignedOutOverviewMarkdown(full)
                this.emitRender()
              }
            })
            .catch(() => {})
        }
        return
      }
    }

    this.greetedWithCloud = true
    await this.runStreamingTurn(
      trimmed,
      async (cbs) => {
        if (!this.session.hasStarted()) {
          const freshOverview = await (async () => {
            if (overview.scanPending) {
              this.activitySummary = "Scanning local traces…"
              ui?.onSpinnerVerb?.("Earn Concierge · Scanning local traces…")
              this.emitRender()
            }
            const next = await this.refreshOverview()
            if (cbs.signal?.aborted) return next
            this.activitySummary = "Gemini Helium ($0.00)"
            ui?.onSpinnerVerb?.("Earn Concierge · Gemini Helium ($0.00)…")
            this.emitRender()
            return next
          })()
          if (cbs.signal?.aborted) return ""
          return this.session.startSession(trimmed, cbs, freshOverview)
        }
        return this.session.sendUserMessage(trimmed, cbs)
      },
      ui
    )
    void this.refreshOverview().catch(() => {})
  }

  dispose(): void {
    this.viewController.dispose()
  }

  private emitRender(): void {
    this.onRender?.()
  }

  private async runStreamingTurn(
    userPromptToDisplay: string | undefined,
    invoke: (callbacks: EarnConciergeStreamCallbacks) => Promise<string>,
    ui?: EarnTurnUiCallbacks
  ): Promise<void> {
    if (userPromptToDisplay) {
      this.entries.push({ kind: "prompt", text: userPromptToDisplay })
    }
    this.startTime = Date.now()
    this.endTime = undefined
    this.status = "running"
    this.activitySummary = "Gemini Helium ($0.00)"
    let turnChars = 0

    let activeThinking: Extract<SubagentTranscriptEntry, { readonly kind: "thinking" }> | undefined
    let activeReply: Extract<SubagentTranscriptEntry, { readonly kind: "reply" }> | undefined
    const toolEntries = new Map<
      string,
      Extract<SubagentTranscriptEntry, { readonly kind: "tool" }>
    >()

    const finalizeThinkingIfOpen = () => {
      if (activeThinking && !activeThinking.finalized) {
        activeThinking.finalized = true
        activeThinking.elapsedMs = Math.max(50, Date.now() - activeThinking.startedAt)
      }
      activeThinking = undefined
    }

    const finalizeReplyIfOpen = () => {
      if (activeReply && activeReply.streaming) {
        activeReply.streaming = false
      }
      activeReply = undefined
    }

    this.emitRender()

    try {
      await invoke({
        signal: ui?.signal,
        onReasoningDelta: (delta) => {
          finalizeReplyIfOpen()
          if (!activeThinking) {
            activeThinking = {
              kind: "thinking",
              text: delta,
              startedAt: Date.now(),
              finalized: false
            }
            this.entries.push(activeThinking)
          } else {
            activeThinking.text += delta
          }
          turnChars += delta.length
          const approxTok = Math.max(1, Math.ceil(turnChars / 4))
          this.tokenCount += Math.max(0, Math.ceil(delta.length / 4))
          ui?.onStreamTokens?.(approxTok)
          this.emitRender()
        },
        onTextDelta: (delta) => {
          finalizeThinkingIfOpen()
          this.activitySummary = "Streaming ($0.00)"
          if (!activeReply) {
            activeReply = {
              kind: "reply",
              text: delta,
              streaming: true
            }
            this.entries.push(activeReply)
          } else {
            activeReply.text += delta
          }
          turnChars += delta.length
          const approxTok = Math.max(1, Math.ceil(turnChars / 4))
          this.tokenCount += Math.max(0, Math.ceil(delta.length / 4))
          ui?.onStreamTokens?.(approxTok)
          this.emitRender()
        },
        onToolStart: (ev) => {
          finalizeThinkingIfOpen()
          finalizeReplyIfOpen()
          this.toolCount += 1
          this.activitySummary = `Running ${ev.name}`
          ui?.onSpinnerVerb?.(`Earn Concierge · ${ev.name}…`)
          const toolEntry: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }> = {
            kind: "tool",
            id: ev.id as ToolCallId,
            name: ev.name,
            summary: ev.argsSummary,
            status: "running",
            preview: "Running…"
          }
          toolEntries.set(ev.id, toolEntry)
          this.entries.push(toolEntry)
          this.emitRender()
        },
        onToolEnd: (ev) => {
          const existing = toolEntries.get(ev.id)
          if (existing) {
            existing.status = ev.ok ? "ok" : "error"
            existing.preview = ev.preview
            existing.durationMs = ev.durationMs
          }
          this.activitySummary = "Gemini Helium ($0.00)"
          ui?.onSpinnerVerb?.("Earn Concierge · Gemini Helium ($0.00)…")
          this.emitRender()
        },
        onPendingOffer: () => {
          this.emitRender()
        }
      })

      finalizeThinkingIfOpen()
      finalizeReplyIfOpen()

      const stagedOffer = this.session.getPendingOffer()
      if (stagedOffer && this.lastOfferCardQuoteId !== stagedOffer.quoteId) {
        this.lastOfferCardQuoteId = stagedOffer.quoteId
        this.entries.push({
          kind: "reply",
          text: formatPendingOfferMarkdownCard(stagedOffer),
          streaming: false
        })
      } else if (!stagedOffer) {
        this.lastOfferCardQuoteId = null
      }

      this.status = ui?.signal?.aborted ? "stopped" : "completed"
      this.activitySummary = undefined
      this.endTime = Date.now()
      this.emitRender()
    } catch (error) {
      finalizeThinkingIfOpen()
      finalizeReplyIfOpen()
      const aborted = Boolean(ui?.signal?.aborted)
      if (aborted) {
        this.status = "stopped"
        this.activitySummary = undefined
        this.endTime = Date.now()
      } else {
        this.status = "failed"
        this.activitySummary = undefined
        this.endTime = Date.now()
        const msg = error instanceof Error ? error.message : String(error)
        this.entries.push({ kind: "error", text: msg })
      }
      this.emitRender()
    }
  }
}

export function createEarnTranscriptController(
  scrollBox: ScrollBoxRenderable,
  options?: EarnTranscriptControllerOptions
): EarnTranscriptController {
  return new EarnTranscriptController(scrollBox, options)
}
