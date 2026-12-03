import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  INITIAL_EXPOSURE_PROFILE,
  QuantumExposureScorecard,
  SARAH_SERVICE_CATALOG,
  SarahOfferId,
  TlsProbeReceipt,
  computeQuantumExposureScorecard,
  renderQuantumExposureBriefMarkdown,
  type DealEvaluationResult,
  type ExposureProfile
} from "@openagentsinc/shared/sarah-funnel.ts"
import { PQC_KNOWLEDGE_FACTS, lookupPqcKnowledge } from "@openagentsinc/shared/sarah-pqc.ts"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  GeminiLiveVoiceSession,
  SARAH_QUANTUM_FUNNEL_TOOLS,
  SARAH_QUANTUM_VOICE_CONFIG,
  VOICE_PRESETS,
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceTranscriptEntry,
  buildSarahQuantumSystemInstruction,
  type VoiceSessionSnapshot,
  type VoiceToolCall,
  type VoiceToolResult,
  type VoiceWebSocketFactory
} from "@openagentsinc/voice"
import { Icon, OpenAgentsMark } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, ButtonLink, Select } from "@openagentsinc/ui/primitives"
import {
  LiveVoiceTranscript,
  QuantumExposureScorecardView,
  SarahEmployeeCardView,
  SarahPqcKnowledgeSourcesView,
  SarahServiceCatalogView,
  VoiceActionRail,
  VoiceControlDock,
  VoiceStageOrb
} from "@openagentsinc/ui/voice"

/**
 * Public voice-first Quantum Risk Assessment & Lead-Generation Funnel at
 * `https://openagents.com/sarah` (`openagents.sarah.quantum_funnel.v1`).
 */

export const SarahCanvasTab = Schema.Literals(["scorecard", "services", "knowledge"])
export type SarahCanvasTab = typeof SarahCanvasTab.Type

export const SarahPageProps = Schema.Struct({
  sessionToken: Schema.optional(Schema.String)
})
export type SarahPageProps = typeof SarahPageProps.Type

const DealQuoteStateSchema = Schema.Struct({
  status: Schema.Literals(["approved", "free_self_serve", "escalate"]),
  currency: Schema.Literal("USD"),
  offerId: SarahOfferId,
  offerTitle: Schema.String,
  listAmountUsd: Schema.NullOr(Schema.Number),
  discountUsd: Schema.Number,
  amountUsd: Schema.NullOr(Schema.Number),
  selfCloseCeilingUsd: Schema.Number,
  quoteRef: Schema.String,
  ruleRefs: Schema.Array(Schema.String),
  summary: Schema.String,
  escalationReason: Schema.NullOr(Schema.String)
})

const SarahPageModel = Schema.Struct({
  sessionToken: Schema.NullOr(Schema.String),
  voiceConfigured: Schema.Boolean,
  activeTab: SarahCanvasTab,
  voiceStatus: VoiceConnectionStatus,
  voiceActivity: VoiceActivityState,
  voiceName: Schema.String,
  muted: Schema.Boolean,
  micActive: Schema.Boolean,
  micNotice: Schema.NullOr(Schema.String),
  inputLevel: Schema.Number,
  outputLevel: Schema.Number,
  ttfaMs: Schema.NullOr(Schema.Number),
  voiceError: Schema.NullOr(Schema.String),
  transcripts: Schema.Array(VoiceTranscriptEntry),
  actions: Schema.Array(VoiceActionRecord),
  promptDraft: Schema.String,
  textBusy: Schema.Boolean,
  domainDraft: Schema.String,
  probeBusy: Schema.Boolean,
  probes: Schema.Array(TlsProbeReceipt),
  scorecard: QuantumExposureScorecard,
  selectedOfferId: SarahOfferId,
  activeQuote: Schema.NullOr(DealQuoteStateSchema),
  paymentUrl: Schema.NullOr(Schema.String),
  paymentMode: Schema.NullOr(Schema.Literals(["live", "dry_run"])),
  leadName: Schema.String,
  leadEmail: Schema.String,
  leadCompany: Schema.String,
  leadSaved: Schema.Boolean,
  escalationSent: Schema.Boolean,
  briefSentMessage: Schema.NullOr(Schema.String),
  actionBusy: Schema.Boolean,
  actionError: Schema.NullOr(Schema.String),
  kbQuery: Schema.String
})
export type SarahPageModel = typeof SarahPageModel.Type

export const SarahPageMessage = UiSchema.TaggedEnum({
  RuntimePatched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  SelectTab: { tab: SarahCanvasTab },
  SelectVoice: { voiceName: Schema.String },
  ConnectVoice: {},
  DisconnectVoice: {},
  ToggleMute: {},
  InterruptVoice: {},
  ChangePromptDraft: { value: Schema.String },
  SendPrompt: {},
  QuickPrompt: { text: Schema.String },
  ChangeDomainDraft: { value: Schema.String },
  RunDomainProbe: {},
  SelectOffer: { offerId: SarahOfferId },
  JumpRecommendedOffer: { offerId: SarahOfferId },
  DownloadBrief: {},
  ChangeLeadName: { value: Schema.String },
  ChangeLeadEmail: { value: Schema.String },
  ChangeLeadCompany: { value: Schema.String },
  SaveLeadAndSendBrief: {},
  RequestCheckoutLink: {},
  EscalateToFounder: {}
})
export type SarahPageMessage = typeof SarahPageMessage.Type

const SARAH_QUICK_PROMPTS: ReadonlyArray<{ readonly label: string; readonly text: string }> = [
  {
    label: "SaaS on AWS + RS256 JWT cookies",
    text: "We run a B2B SaaS on AWS ALB with Go microservices, Postgres, and RS256 JWTs in browser cookies — how exposed are we?"
  },
  {
    label: "Probe openagents.com TLS live",
    text: "Please check openagents.com live for hybrid X25519MLKEM768 TLS 1.3 support."
  },
  {
    label: "Dec 2 CISA advisory vs. FUD?",
    text: "What did the December 2 CISA and NIST PQC statements actually mean versus the social media panic?"
  },
  {
    label: "Quantum Hardening packages & pricing",
    text: "Walk me through OpenAgents' Quantum Hardening packages and how fast your fleet ships a CycloneDX CBOM and hybrid TLS."
  }
]

interface ServerSessionSnapshotPayload {
  readonly sessionToken?: string
  readonly voiceConfigured?: boolean
  readonly profile?: ExposureProfile
  readonly probes?: ReadonlyArray<TlsProbeReceipt>
  readonly scorecard?: QuantumExposureScorecard
  readonly lead?: {
    readonly name: string | null
    readonly email: string | null
    readonly company: string | null
  }
  readonly activeQuote?: DealEvaluationResult | null
  readonly paymentUrl?: string | null
  readonly paymentMode?: "live" | "dry_run" | null
  readonly escalated?: boolean
  readonly transcripts?: ReadonlyArray<{
    readonly role: "user" | "assistant"
    readonly text: string
    readonly atIso: string
  }>
}

export interface SarahVoiceTestOverrides {
  readonly createWebSocket?: VoiceWebSocketFactory | undefined
  readonly enableMic?: boolean | undefined
}

let testVoiceOverrides: SarahVoiceTestOverrides | null = null
export function setSarahVoiceTestOverrides(overrides: SarahVoiceTestOverrides | null): void {
  testVoiceOverrides = overrides
}

class SarahFunnelClientController {
  private readonly listeners = new Set<(patch: Record<string, unknown>) => void>()
  private session: GeminiLiveVoiceSession | null = null
  private sessionUnsub: (() => void) | null = null
  private sessionToken: string | null = null
  private profile: ExposureProfile = INITIAL_EXPOSURE_PROFILE
  private probes: ReadonlyArray<TlsProbeReceipt> = []
  private scorecard: QuantumExposureScorecard = computeQuantumExposureScorecard(INITIAL_EXPOSURE_PROFILE, [])
  private voiceName: string = GEMINI_LIVE_DEFAULT_VOICE
  private textTurnSeq = 0

  subscribe(listener: (patch: Record<string, unknown>) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(patch: Record<string, unknown>): void {
    for (const fn of this.listeners) {
      fn(patch)
    }
  }

  private applyServerSnapshot(
    snap: ServerSessionSnapshotPayload | undefined,
    extra?: Record<string, unknown>
  ): void {
    if (!snap) {
      if (extra) this.emit(extra)
      return
    }
    if (typeof snap.sessionToken === "string") {
      this.sessionToken = snap.sessionToken
    }
    if (snap.profile) this.profile = snap.profile
    if (snap.probes) this.probes = snap.probes
    if (snap.scorecard) this.scorecard = snap.scorecard

    const patch: Record<string, unknown> = {
      ...(typeof snap.sessionToken === "string" ? { sessionToken: snap.sessionToken } : {}),
      ...(typeof snap.voiceConfigured === "boolean" ? { voiceConfigured: snap.voiceConfigured } : {}),
      ...(snap.probes ? { probes: [...snap.probes] } : {}),
      ...(snap.scorecard
        ? {
            scorecard: snap.scorecard,
            selectedOfferId: snap.activeQuote?.offerId ?? snap.scorecard.recommendedOfferId
          }
        : {}),
      ...(snap.activeQuote !== undefined ? { activeQuote: snap.activeQuote } : {}),
      ...(snap.paymentUrl !== undefined ? { paymentUrl: snap.paymentUrl } : {}),
      ...(snap.paymentMode !== undefined ? { paymentMode: snap.paymentMode } : {}),
      ...(typeof snap.escalated === "boolean" ? { escalationSent: snap.escalated } : {}),
      ...(snap.lead
        ? {
            ...(snap.lead.name ? { leadName: snap.lead.name } : {}),
            ...(snap.lead.email ? { leadEmail: snap.lead.email, leadSaved: true } : {}),
            ...(snap.lead.company ? { leadCompany: snap.lead.company } : {})
          }
        : {}),
      ...(snap.transcripts && !this.session
        ? {
            transcripts: snap.transcripts.map((t, i) => ({
              id: `srv-turn-${i}`,
              role: t.role,
              text: t.text,
              final: true,
              timestampMs: Date.parse(t.atIso) || Date.now()
            }))
          }
        : {}),
      ...(extra ?? {})
    }
    this.emit(patch)
  }

  async initialize(routeSessionToken?: string): Promise<void> {
    if (typeof window === "undefined") return
    try {
      const res = await fetch("/api/public/sarah/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(routeSessionToken ? { sessionToken: routeSessionToken } : {})
        })
      })
      const data = (await res.json()) as { readonly ok?: boolean; readonly snapshot?: ServerSessionSnapshotPayload }
      if (data.ok && data.snapshot) {
        this.applyServerSnapshot(data.snapshot)
      }
    } catch {
      // Non-fatal offline init
    }
  }

  setVoiceName(voiceName: string): void {
    this.voiceName = voiceName
  }

  private emitVoiceSnapshot(s: VoiceSessionSnapshot): void {
    this.emit({
      voiceStatus: s.status,
      voiceActivity: s.activity,
      voiceName: s.voiceName,
      muted: s.muted,
      micActive: s.micActive,
      micNotice: s.micNotice,
      inputLevel: s.inputLevel,
      outputLevel: s.outputLevel,
      ttfaMs: s.ttfaMs,
      voiceError: s.error,
      transcripts: [...s.transcripts],
      actions: [...s.actions]
    })
  }

  private async handleLiveToolCall(call: VoiceToolCall): Promise<VoiceToolResult> {
    if (call.name === "lookup_pqc_reference") {
      const query = typeof call.args["query"] === "string" ? call.args["query"] : ""
      this.emit({ kbQuery: query })
    }
    try {
      const res = await fetch("/api/public/sarah/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: call.name,
          args: call.args
        })
      })
      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly result?: Record<string, unknown>
        readonly snapshot?: ServerSessionSnapshotPayload
      }
      if (data.snapshot) {
        const switchTab =
          call.name === "create_payment_link" || call.name === "deal_rules_evaluate"
            ? { activeTab: "services" as const }
            : call.name === "lookup_pqc_reference"
              ? { activeTab: "knowledge" as const }
              : {}
        this.applyServerSnapshot(data.snapshot, switchTab)
      }
      const resultObj = data.result ?? { ok: Boolean(data.ok) }
      return {
        result: resultObj,
        status: data.ok === false ? "error" : "done",
        summary:
          typeof resultObj["summary"] === "string"
            ? resultObj["summary"]
            : typeof resultObj["error"] === "string"
              ? resultObj["error"]
              : call.name.replaceAll("_", " ")
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Tool request failed"
      return {
        result: { ok: false, error: message },
        status: "error",
        summary: message
      }
    }
  }

  async connectVoice(voiceName: string = this.voiceName): Promise<void> {
    this.voiceName = voiceName
    await this.disconnectVoice()
    this.emit({ voiceStatus: "connecting", voiceError: null })

    try {
      const res = await fetch("/api/public/sarah/voice-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          voiceName
        })
      })
      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly authToken?: string
        readonly error?: string
        readonly snapshot?: ServerSessionSnapshotPayload
      }
      if (data.snapshot) {
        this.applyServerSnapshot(data.snapshot)
      }
      if (!data.ok || typeof data.authToken !== "string") {
        this.emit({
          voiceStatus: "idle",
          voiceError:
            data.error ??
            "Live voice token unavailable — you can still ask Sarah anything in the text bar below."
        })
        return
      }

      const contextSummary = `Current overall exposure tier: ${this.scorecard.overallTier.toUpperCase()} (${this.scorecard.completenessPct}% captured). Recommended offer: ${this.scorecard.recommendedOfferId}.`
      const session = new GeminiLiveVoiceSession({
        config: {
          ...SARAH_QUANTUM_VOICE_CONFIG,
          voiceName,
          systemInstruction: buildSarahQuantumSystemInstruction({
            voiceName,
            contextSummary
          }),
          tools: SARAH_QUANTUM_FUNNEL_TOOLS
        },
        ...(testVoiceOverrides?.createWebSocket
          ? { createWebSocket: testVoiceOverrides.createWebSocket }
          : {}),
        ...(testVoiceOverrides?.enableMic !== undefined
          ? { enableMic: testVoiceOverrides.enableMic }
          : {}),
        onToolCall: (call) => this.handleLiveToolCall(call)
      })
      this.session = session
      this.sessionUnsub = session.subscribe((snap) => {
        if (this.session === session) {
          this.emitVoiceSnapshot(snap)
        }
      })
      await session.connect({ authToken: data.authToken })
    } catch (err) {
      this.emit({
        voiceStatus: "error",
        voiceError: err instanceof Error ? err.message : "Failed to connect live voice."
      })
    }
  }

  async disconnectVoice(): Promise<void> {
    const prev = this.session
    this.session = null
    this.sessionUnsub?.()
    this.sessionUnsub = null
    if (prev) {
      await prev.disconnect()
      this.emit({
        voiceStatus: "idle",
        voiceActivity: "idle",
        micActive: false,
        inputLevel: 0,
        outputLevel: 0
      })
    }
  }

  toggleMute(nextMuted: boolean): void {
    this.session?.setMuted(nextMuted)
    this.emit({ muted: nextMuted })
  }

  interruptVoice(): void {
    this.session?.interrupt()
  }

  async sendPromptText(text: string): Promise<void> {
    const trimmed = text.trim()
    if (!trimmed) return

    if (this.session && this.session.getSnapshot().status === "connected") {
      this.session.sendText(trimmed)
      return
    }

    const seq = ++this.textTurnSeq
    this.emit({ textBusy: true, actionError: null })
    try {
      const res = await fetch("/api/public/sarah/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          message: trimmed
        })
      })
      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly error?: string
        readonly snapshot?: ServerSessionSnapshotPayload
      }
      if (seq !== this.textTurnSeq) return
      if (!data.ok) {
        this.emit({
          textBusy: false,
          actionError: data.error ?? "Could not complete advisor turn."
        })
        return
      }
      this.applyServerSnapshot(data.snapshot, { textBusy: false })
    } catch (err) {
      if (seq !== this.textTurnSeq) return
      this.emit({
        textBusy: false,
        actionError: err instanceof Error ? err.message : "Network error sending message."
      })
    }
  }

  async runDomainProbe(domain: string): Promise<void> {
    const trimmed = domain.trim()
    if (!trimmed) return
    this.emit({ probeBusy: true, actionError: null })
    try {
      const res = await fetch("/api/public/sarah/tls-probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          domain: trimmed
        })
      })
      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly probe?: TlsProbeReceipt
        readonly snapshot?: ServerSessionSnapshotPayload
        readonly error?: string
      }
      if (data.snapshot) {
        this.applyServerSnapshot(data.snapshot, {
          probeBusy: false,
          domainDraft: data.ok ? "" : trimmed
        })
      } else {
        this.emit({
          probeBusy: false,
          actionError: data.error ?? data.probe?.error ?? "TLS probe failed."
        })
      }
    } catch (err) {
      this.emit({
        probeBusy: false,
        actionError: err instanceof Error ? err.message : "TLS probe failed."
      })
    }
  }

  async callServerTool(
    toolName: string,
    args: Record<string, unknown>,
    extraPatch?: Record<string, unknown>
  ): Promise<void> {
    this.emit({ actionBusy: true, actionError: null, briefSentMessage: null })
    try {
      const res = await fetch("/api/public/sarah/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName,
          args
        })
      })
      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly result?: Record<string, unknown>
        readonly snapshot?: ServerSessionSnapshotPayload
      }
      const errStr =
        data.ok === false && typeof data.result?.["error"] === "string"
          ? (data.result["error"] as string)
          : null
      this.applyServerSnapshot(data.snapshot, {
        actionBusy: false,
        actionError: errStr,
        ...(data.ok ? (extraPatch ?? {}) : {})
      })
    } catch (err) {
      this.emit({
        actionBusy: false,
        actionError: err instanceof Error ? err.message : "Request failed."
      })
    }
  }

  downloadCurrentBrief(lead: {
    readonly name: string
    readonly company: string
    readonly activeQuote: DealEvaluationResult | null
  }): void {
    if (typeof document === "undefined") return
    const md = renderQuantumExposureBriefMarkdown({
      generatedAtIso: new Date().toISOString(),
      company: lead.company || null,
      contactName: lead.name || null,
      profile: this.profile,
      probes: this.probes,
      scorecard: this.scorecard,
      quote: lead.activeQuote
    })
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "openagents-quantum-exposure-brief.md"
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }
}

export const sarahFunnelController = new SarahFunnelClientController()

const makeSarahRuntimeSubscription = (routeSessionToken: string | undefined) =>
  Subscription.make(
    "openagents/SarahFunnelRuntime",
    routeSessionToken ?? "default",
    () =>
      Stream.callback<SarahPageMessage>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (typeof window === "undefined") {
              return () => undefined
            }
            const unsub = sarahFunnelController.subscribe((patch) => {
              Queue.offerUnsafe(queue, SarahPageMessage.RuntimePatched({ patch }))
            })
            void sarahFunnelController.initialize(routeSessionToken)
            return () => {
              unsub()
              void sarahFunnelController.disconnectVoice()
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        )
      )
  )

const initialSarahModel = (props: SarahPageProps): SarahPageModel => {
  const initialScorecard = computeQuantumExposureScorecard(INITIAL_EXPOSURE_PROFILE, [])
  return {
    sessionToken: props.sessionToken ?? null,
    voiceConfigured: true,
    activeTab: "scorecard",
    voiceStatus: "idle",
    voiceActivity: "idle",
    voiceName: GEMINI_LIVE_DEFAULT_VOICE,
    muted: false,
    micActive: false,
    micNotice: null,
    inputLevel: 0,
    outputLevel: 0,
    ttfaMs: null,
    voiceError: null,
    transcripts: [],
    actions: [],
    promptDraft: "",
    textBusy: false,
    domainDraft: "",
    probeBusy: false,
    probes: [],
    scorecard: initialScorecard,
    selectedOfferId: initialScorecard.recommendedOfferId,
    activeQuote: null,
    paymentUrl: null,
    paymentMode: null,
    leadName: "",
    leadEmail: "",
    leadCompany: "",
    leadSaved: false,
    escalationSent: false,
    briefSentMessage: null,
    actionBusy: false,
    actionError: null,
    kbQuery: ""
  }
}

function sarahOrbPresentation(model: SarahPageModel): {
  readonly label: string
  readonly badgeColor: "success" | "info" | "warning" | "danger" | "secondary"
  readonly orbState: string
  readonly heading: string
  readonly subtitle: string
} {
  if (model.voiceStatus === "connecting" || model.voiceStatus === "reconnecting") {
    return {
      label: "Connecting",
      badgeColor: "info",
      orbState: "connecting",
      heading: `Connecting to Sarah (${model.voiceName})...`,
      subtitle: "Opening single-use ephemeral Gemini 4 Live session..."
    }
  }
  if (model.voiceStatus === "connected") {
    if (model.voiceActivity === "speaking") {
      return {
        label: "Speaking",
        badgeColor: "success",
        orbState: "speaking",
        heading: `Sarah (${model.voiceName})`,
        subtitle: "Speaking — interrupt anytime to ask about your stack, TLS, or pricing."
      }
    }
    if (model.muted) {
      return {
        label: "Muted",
        badgeColor: "warning",
        orbState: "idle",
        heading: `Sarah (${model.voiceName}) · Muted`,
        subtitle: "Microphone muted — unmute or type in the bar below."
      }
    }
    return {
      label: "Listening",
      badgeColor: "success",
      orbState: "listening",
      heading: `Live with Sarah (${model.voiceName})`,
      subtitle: "Describe your stack casually — your Quantum Exposure Scorecard updates live on the right."
    }
  }
  return {
    label: "Ready · No Forms",
    badgeColor: "secondary",
    orbState: "idle",
    heading: "Quantum Risk Assessment with Sarah",
    subtitle:
      "Ask how exposed your stack is to Post-Quantum & HNDL risks — by live voice or text, with zero upfront forms."
  }
}

export const SarahPage = Html.component({
  name: "SarahPage",
  props: SarahPageProps,
  model: SarahPageModel,
  message: SarahPageMessage
}).make({
  init: ({ props }) => initialSarahModel(props),
  subscriptions: ({ props }) => [makeSarahRuntimeSubscription(props.sessionToken)],
  update: {
    RuntimePatched: ($, { patch }) => $.evolve(patch as Partial<SarahPageModel>),

    SelectTab: ($, { tab }) => $.evolve({ activeTab: tab }),

    SelectVoice: ($, { voiceName }) => {
      sarahFunnelController.setVoiceName(voiceName)
      return $.evolve({ voiceName })
    },

    ConnectVoice: ($) => {
      void sarahFunnelController.connectVoice($.model.voiceName)
      return $.evolve({ voiceStatus: "connecting", voiceError: null })
    },

    DisconnectVoice: ($) => {
      void sarahFunnelController.disconnectVoice()
      return $.evolve({ voiceStatus: "idle", voiceActivity: "idle" })
    },

    ToggleMute: ($) => {
      const next = !$.model.muted
      sarahFunnelController.toggleMute(next)
      return $.evolve({ muted: next })
    },

    InterruptVoice: ($) => {
      sarahFunnelController.interruptVoice()
      return $.model
    },

    ChangePromptDraft: ($, { value }) => $.evolve({ promptDraft: value }),

    SendPrompt: ($) => {
      const text = $.model.promptDraft.trim()
      if (!text) return $.model
      void sarahFunnelController.sendPromptText(text)
      return $.evolve({ promptDraft: "" })
    },

    QuickPrompt: ($, { text }) => {
      void sarahFunnelController.sendPromptText(text)
      return $.model
    },

    ChangeDomainDraft: ($, { value }) => $.evolve({ domainDraft: value }),

    RunDomainProbe: ($) => {
      const domain = $.model.domainDraft.trim()
      if (!domain) return $.model
      void sarahFunnelController.runDomainProbe(domain)
      return $.evolve({ probeBusy: true, actionError: null })
    },

    SelectOffer: ($, { offerId }) => {
      void sarahFunnelController.callServerTool("deal_rules_evaluate", { offerId })
      return $.evolve({ selectedOfferId: offerId, paymentUrl: null })
    },

    JumpRecommendedOffer: ($, { offerId }) => {
      void sarahFunnelController.callServerTool("deal_rules_evaluate", { offerId })
      return $.evolve({
        activeTab: "services",
        selectedOfferId: offerId,
        paymentUrl: null
      })
    },

    DownloadBrief: ($) => {
      sarahFunnelController.downloadCurrentBrief({
        name: $.model.leadName,
        company: $.model.leadCompany,
        activeQuote: $.model.activeQuote
      })
      return $.model
    },

    ChangeLeadName: ($, { value }) => $.evolve({ leadName: value, actionError: null }),
    ChangeLeadEmail: ($, { value }) => $.evolve({ leadEmail: value, actionError: null }),
    ChangeLeadCompany: ($, { value }) => $.evolve({ leadCompany: value, actionError: null }),

    SaveLeadAndSendBrief: ($) => {
      const name = $.model.leadName.trim()
      const email = $.model.leadEmail.trim()
      const company = $.model.leadCompany.trim()
      void (async () => {
        await sarahFunnelController.callServerTool("save_lead", {
          name,
          email,
          company,
          notes: `Requested Quantum Exposure Brief for ${$.model.selectedOfferId}`
        })
        await sarahFunnelController.callServerTool(
          "send_exposure_brief",
          { email, company },
          {
            briefSentMessage:
              "Your tailored Quantum Exposure Brief has been recorded — click Download Brief (.md) anytime for your local copy."
          }
        )
      })()
      return $.evolve({ actionBusy: true, actionError: null })
    },

    RequestCheckoutLink: ($) => {
      const name = $.model.leadName.trim()
      const email = $.model.leadEmail.trim()
      const company = $.model.leadCompany.trim()
      const offerId = $.model.selectedOfferId
      void (async () => {
        await sarahFunnelController.callServerTool("save_lead", {
          name,
          email,
          company,
          notes: `Requested USD checkout link for ${offerId}`
        })
        await sarahFunnelController.callServerTool("deal_rules_evaluate", { offerId })
        await sarahFunnelController.callServerTool("create_payment_link", {
          offerId,
          ...(($.model.activeQuote?.offerId === offerId && $.model.activeQuote.quoteRef)
            ? { quoteRef: $.model.activeQuote.quoteRef }
            : {})
        })
      })()
      return $.evolve({ actionBusy: true, actionError: null })
    },

    EscalateToFounder: ($) => {
      const name = $.model.leadName.trim()
      const email = $.model.leadEmail.trim()
      const company = $.model.leadCompany.trim()
      const selected = SARAH_SERVICE_CATALOG.find((o) => o.id === $.model.selectedOfferId)
      void (async () => {
        await sarahFunnelController.callServerTool("save_lead", {
          name,
          email,
          company,
          notes: `Enterprise escalation for ${selected?.title ?? $.model.selectedOfferId}`
        })
        await sarahFunnelController.callServerTool("escalate_to_founder", {
          reason: `Selected ${selected?.title ?? $.model.selectedOfferId}`,
          summary: `${name} (${email}${company ? `, ${company}` : ""}) requested founder scoping for ${selected?.title ?? $.model.selectedOfferId}.`
        })
      })()
      return $.evolve({ actionBusy: true, actionError: null })
    }
  },

  view: (h, model) => {
    const pres = sarahOrbPresentation(model)
    const isConnected = model.voiceStatus === "connected"
    const isConnecting =
      model.voiceStatus === "connecting" || model.voiceStatus === "reconnecting"
    const kbFacts = model.kbQuery.trim()
      ? lookupPqcKnowledge(model.kbQuery)
      : PQC_KNOWLEDGE_FACTS

    return h.div
      .class("oa-sarah-page")
      .attrs({
        "data-testid": "sarah-funnel-page",
        "data-voice-status": model.voiceStatus
      })
      .children(
        // Top Header Bar
        h.header.class("oa-sarah-header").children(
          h.div.class("oa-sarah-brand").children(
            h.a
              .class("oa-sarah-brand-link")
              .attrs({ href: "/", "data-native-nav": "true", "data-testid": "sarah-home-link" })
              .children(
                h.span.class("inline-flex items-center gap-2").children(
                  OpenAgentsMark(h, { size: 18 }),
                  h.span("OpenAgents")
                )
              ),
            Badge(h, {
              size: "sm",
              color: "info",
              variant: "soft",
              pill: true,
              attrs: { "data-testid": "sarah-ai-disclosure-badge" },
              children: "Sarah · AI Security & Sales Advisor"
            }),
            Badge(h, {
              size: "sm",
              color: pres.badgeColor,
              variant: "soft",
              pill: true,
              attrs: { "data-testid": "sarah-voice-status-badge" },
              children: pres.label
            }),
            Badge(h, {
              size: "sm",
              color: "secondary",
              variant: "outline",
              pill: true,
              children: GEMINI_LIVE_DEFAULT_MODEL
            }),
            model.ttfaMs !== null
              ? Badge(h, {
                  size: "sm",
                  color: "info",
                  variant: "soft",
                  pill: true,
                  attrs: { "data-testid": "sarah-ttfa-badge" },
                  children: `${Math.round(model.ttfaMs)} ms TTFA`
                })
              : null
          ),
          h.div.class("oa-voice-selectors").children(
            Select(h, {
              key: "sarah-voice-preset-select",
              props: {
                value: model.voiceName,
                size: "xs",
                variant: "outline",
                ariaLabel: "Sarah voice preset",
                testId: "sarah-voice-preset-select",
                items: VOICE_PRESETS.slice(0, 2).map((preset) => ({
                  value: preset.voiceName,
                  label: `${preset.name} · ${preset.tone}`
                }))
              },
              onEmit: {
                Picked: ({ value }) => SarahPageMessage.SelectVoice({ voiceName: value })
              }
            }),
            ButtonLink(h, {
              size: "xs",
              variant: "outline",
              color: "secondary",
              href: "https://github.com/OpenAgentsInc/pqc",
              external: true,
              attrs: { "data-testid": "sarah-pqc-repo-link" },
              children: [h.span("OpenAgentsInc/pqc"), Icon(h, { name: "external-link", size: 11 })]
            })
          )
        ),

        // Full-Height 50/50 Split Shell
        h.main.class("oa-sarah-split").children(
          // Left Pane: Voice Stage, Live Transcript, Employee Authority Card & Control Dock
          h.section
            .class("oa-sarah-left")
            .attrs({ "aria-label": "Conversation with Sarah" })
            .children(
              model.voiceError
                ? h.div.class("oa-voice-banner").children(
                    Alert(h, {
                      color: "warning",
                      variant: "soft",
                      title: "Live voice notice",
                      description: model.voiceError
                    })
                  )
                : null,
              model.micNotice && !model.voiceError
                ? h.div.class("oa-voice-banner").children(
                    Alert(h, {
                      color: "info",
                      variant: "soft",
                      title: "Microphone notice",
                      description: model.micNotice
                    })
                  )
                : null,

              h.div.class("oa-sarah-left-stage").children(
                VoiceStageOrb(h, {
                  orbState: pres.orbState,
                  inputLevel: model.inputLevel,
                  outputLevel: model.outputLevel,
                  isConnecting,
                  muted: model.muted,
                  isSpeaking: model.voiceActivity === "speaking",
                  heading: pres.heading,
                  subtitle: pres.subtitle,
                  testId: "sarah-voice-orb"
                }),

                VoiceActionRail(h, {
                  actions: model.actions,
                  maxVisible: 4,
                  testIdPrefix: "sarah-voice"
                }),

                LiveVoiceTranscript(h, {
                  transcripts: model.transcripts,
                  assistantSpeakerName: "Sarah (AI · OpenAgents)",
                  emptyLabel:
                    "Start talking with Sarah or pick a starter scenario below — no signup or form required:",
                  showQuickChips: true,
                  quickChips: SARAH_QUICK_PROMPTS,
                  testIdPrefix: "sarah-voice",
                  onQuickPrompt: (text) => SarahPageMessage.QuickPrompt({ text })
                }),

                SarahEmployeeCardView(h)
              ),

              VoiceControlDock(h, {
                isConnected,
                isConnecting,
                isSpeaking: model.voiceActivity === "speaking",
                muted: model.muted,
                connectLabel: "Start Talking with Sarah",
                disconnectLabel: "End Voice Call",
                promptDraft: model.promptDraft,
                promptPlaceholder: isConnected
                  ? "Speak aloud or type your stack details..."
                  : "Or type here without mic — e.g. 'Go API on AWS + RS256 JWT cookies'",
                allowTextWhenDisconnected: true,
                textBusy: model.textBusy,
                testIdPrefix: "sarah-voice",
                onConnect: () => SarahPageMessage.ConnectVoice(),
                onDisconnect: () => SarahPageMessage.DisconnectVoice(),
                onToggleMute: () => SarahPageMessage.ToggleMute(),
                onInterrupt: () => SarahPageMessage.InterruptVoice(),
                onChangePromptDraft: (value) => SarahPageMessage.ChangePromptDraft({ value }),
                onSendPrompt: () => SarahPageMessage.SendPrompt()
              })
            ),

          // Right Pane: Interactive Assessment Scorecard, Service Offerings & Curated PQC KB
          h.section
            .class("oa-sarah-right")
            .attrs({ "aria-label": "Quantum Exposure Assessment & Service Offerings" })
            .children(
              h.div.class("oa-sarah-tabs-bar").attrs({ role: "tablist" }).children(
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "scorecard" ? "solid" : "ghost",
                  color: model.activeTab === "scorecard" ? "primary" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "sarah-tab-scorecard" },
                  onClick: () => SarahPageMessage.SelectTab({ tab: "scorecard" }),
                  children: [
                    Icon(h, { name: "shield", size: 12 }),
                    h.span(`Exposure Scorecard (${model.scorecard.completenessPct}%)`)
                  ]
                }),
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "services" ? "solid" : "ghost",
                  color: model.activeTab === "services" ? "primary" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "sarah-tab-services" },
                  onClick: () => SarahPageMessage.SelectTab({ tab: "services" }),
                  children: [
                    Icon(h, { name: "briefcase", size: 12 }),
                    h.span("Hardening & OpenAgents Services")
                  ]
                }),
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "knowledge" ? "solid" : "ghost",
                  color: model.activeTab === "knowledge" ? "primary" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "sarah-tab-knowledge" },
                  onClick: () => SarahPageMessage.SelectTab({ tab: "knowledge" }),
                  children: [
                    Icon(h, { name: "file-text", size: 12 }),
                    h.span("NIST PQC Knowledge Base")
                  ]
                })
              ),

              h.div.class("oa-sarah-canvas-scroll").children(
                model.activeTab === "scorecard"
                  ? QuantumExposureScorecardView(h, {
                      scorecard: model.scorecard,
                      domainDraft: model.domainDraft,
                      probeBusy: model.probeBusy,
                      probes: model.probes,
                      onChangeDomainDraft: (value) =>
                        SarahPageMessage.ChangeDomainDraft({ value }),
                      onRunProbe: () => SarahPageMessage.RunDomainProbe(),
                      onViewRecommendedOffer: (offerId) =>
                        SarahPageMessage.JumpRecommendedOffer({ offerId }),
                      onDownloadBrief: () => SarahPageMessage.DownloadBrief()
                    })
                  : model.activeTab === "services"
                    ? SarahServiceCatalogView(h, {
                        recommendedOfferId: model.scorecard.recommendedOfferId,
                        selectedOfferId: model.selectedOfferId,
                        activeQuote: model.activeQuote,
                        paymentUrl: model.paymentUrl,
                        paymentMode: model.paymentMode,
                        leadName: model.leadName,
                        leadEmail: model.leadEmail,
                        leadCompany: model.leadCompany,
                        leadSaved: model.leadSaved,
                        escalationSent: model.escalationSent,
                        briefSentMessage: model.briefSentMessage,
                        actionBusy: model.actionBusy,
                        actionError: model.actionError,
                        onSelectOffer: (offerId) => SarahPageMessage.SelectOffer({ offerId }),
                        onChangeLeadName: (value) => SarahPageMessage.ChangeLeadName({ value }),
                        onChangeLeadEmail: (value) => SarahPageMessage.ChangeLeadEmail({ value }),
                        onChangeLeadCompany: (value) =>
                          SarahPageMessage.ChangeLeadCompany({ value }),
                        onSaveLeadAndSendBrief: () => SarahPageMessage.SaveLeadAndSendBrief(),
                        onRequestCheckoutLink: () => SarahPageMessage.RequestCheckoutLink(),
                        onEscalateToFounder: () => SarahPageMessage.EscalateToFounder()
                      })
                    : SarahPqcKnowledgeSourcesView(h, {
                        facts: kbFacts
                      })
              )
            )
        )
      )
  }
})
