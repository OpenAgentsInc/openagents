import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  INITIAL_EXPOSURE_PROFILE,
  QuantumExposureScorecard,
  SARAH_SERVICE_CATALOG,
  SarahOfferId,
  TlsProbeReceipt,
  computeQuantumExposureScorecard
} from "@openagentsinc/shared/sarah-funnel.ts"
import { PQC_KNOWLEDGE_FACTS, lookupPqcKnowledge } from "@openagentsinc/shared/sarah-pqc.ts"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  VOICE_PRESETS,
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceTranscriptEntry,
  formatVoiceDisplayName
} from "@openagentsinc/voice"
import { PresenceOrb, type PresenceOrbState } from "@openagentsinc/ui"
import { Icon, OpenAgentsMark } from "@openagentsinc/ui/icons"
import { Alert, Button, ButtonLink, Select } from "@openagentsinc/ui/primitives"
import {
  LiveVoiceTranscript,
  QuantumExposureScorecardView,
  SarahEmployeeCardView,
  SarahPqcKnowledgeSourcesView,
  SarahRepoAuditView,
  SarahServiceCatalogView,
  VoiceActionRail,
  VoiceControlDock,
  overallTierTag
} from "@openagentsinc/ui/voice"
import { SiteHeader } from "../components/SiteChrome.ts"
import {
  sarahFunnelController,
  setSarahVoiceTestOverrides,
  type SarahVoiceTestOverrides
} from "./sarahClientController.ts"

export { sarahFunnelController, setSarahVoiceTestOverrides, type SarahVoiceTestOverrides }

/**
 * Public voice-first Quantum Risk Assessment & Lead-Generation Funnel at
 * `https://openagents.com/sarah` (`openagents.sarah.quantum_funnel.v1`).
 */

export const SarahCanvasTab = Schema.Literals(["scorecard", "repo", "services", "knowledge"])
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

const AudioRecordingSchema = Schema.Struct({
  audioId: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  sampleRateHz: Schema.Number,
  durationMs: Schema.Number,
  byteLength: Schema.Number,
  transcriptText: Schema.String,
  atIso: Schema.String,
  audioUrl: Schema.String
})

const ConnectedRepoItemSchema = Schema.Struct({
  fullName: Schema.String,
  defaultBranch: Schema.String,
  private: Schema.Boolean,
  language: Schema.NullOr(Schema.String)
})

const RepoFindingSchema = Schema.Struct({
  severity: Schema.Literals(["urgent", "action_needed", "watch", "safe"]),
  surface: Schema.String,
  file: Schema.String,
  detail: Schema.String,
  remediation: Schema.String
})

const RepoAuditSchema = Schema.Struct({
  repoSlug: Schema.String,
  branch: Schema.String,
  privateRepo: Schema.Boolean,
  focusNotes: Schema.NullOr(Schema.String),
  scannedAtIso: Schema.String,
  totalTreeFiles: Schema.Number,
  filesInspected: Schema.Array(Schema.String),
  detectedLanguages: Schema.Array(Schema.String),
  pqcReadySignals: Schema.Array(Schema.String),
  findings: Schema.Array(RepoFindingSchema)
})

const WorkspaceMessageSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant", "tool"]),
  text: Schema.String,
  toolName: Schema.optional(Schema.String),
  atIso: Schema.String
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
  textTurnCount: Schema.Number,
  audioRecordings: Schema.Array(AudioRecordingSchema),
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
  kbQuery: Schema.String,
  accountChecked: Schema.Boolean,
  accountSignedIn: Schema.Boolean,
  accountLabel: Schema.String,
  accountEmail: Schema.NullOr(Schema.String),
  workosEnabled: Schema.Boolean,
  githubConnected: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String),
  authEmailDraft: Schema.String,
  authCodeSent: Schema.Boolean,
  authCodeDraft: Schema.String,
  authDevCodeHint: Schema.NullOr(Schema.String),
  authBusy: Schema.Boolean,
  authError: Schema.NullOr(Schema.String),
  connectedRepos: Schema.Array(ConnectedRepoItemSchema),
  repoSlugDraft: Schema.String,
  repoBranchDraft: Schema.String,
  repoNotesDraft: Schema.String,
  repoScanBusy: Schema.Boolean,
  repoError: Schema.NullOr(Schema.String),
  repoAudit: Schema.NullOr(RepoAuditSchema),
  linkedConversationId: Schema.NullOr(Schema.String),
  workspaceMessages: Schema.Array(WorkspaceMessageSchema),
  workspaceChatDraft: Schema.String,
  workspaceChatBusy: Schema.Boolean,
  /** The person opened the workspace by hand. At rest the page is the orb alone. */
  workbenchOpen: Schema.Boolean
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
  EscalateToFounder: {},
  ChangeAuthEmail: { value: Schema.String },
  ChangeAuthCode: { value: Schema.String },
  StartMagicAuth: {},
  VerifyMagicAuth: {},
  ResetMagicAuth: {},
  OpenOAuthPopup: { provider: Schema.Literals(["GitHubOAuth", "GoogleOAuth"]) },
  ConnectGitHub: {},
  PickConnectedRepo: { fullName: Schema.String },
  ChangeRepoSlug: { value: Schema.String },
  ChangeRepoBranch: { value: Schema.String },
  ChangeRepoNotes: { value: Schema.String },
  RunRepoAudit: {},
  ChangeWorkspaceChatDraft: { value: Schema.String },
  SendWorkspaceChat: {},
  OpenWorkbench: {}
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
    textTurnCount: 0,
    audioRecordings: [],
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
    kbQuery: "",
    accountChecked: false,
    accountSignedIn: false,
    accountLabel: "",
    accountEmail: null,
    workosEnabled: false,
    githubConnected: false,
    githubLogin: null,
    authEmailDraft: "",
    authCodeSent: false,
    authCodeDraft: "",
    authDevCodeHint: null,
    authBusy: false,
    authError: null,
    connectedRepos: [],
    repoSlugDraft: "",
    repoBranchDraft: "main",
    repoNotesDraft: "",
    repoScanBusy: false,
    repoError: null,
    repoAudit: null,
    linkedConversationId: null,
    workspaceMessages: [],
    workspaceChatDraft: "",
    workspaceChatBusy: false,
    workbenchOpen: false
  }
}

function sarahOrbPresentation(model: SarahPageModel): {
  readonly label: string
  readonly sqClass: string
  readonly orbState: string
  readonly heading: string
  readonly subtitle: string
} {
  const displayName = formatVoiceDisplayName(model.voiceName)
  if (model.voiceStatus === "connecting" || model.voiceStatus === "reconnecting") {
    return {
      label: "CONNECTING",
      sqClass: "oa-sarah-sq oa-sarah-sq-ivory",
      orbState: "connecting",
      heading: `Connecting to ${displayName}...`,
      subtitle: "Opening single-use ephemeral Gemini 4 Live voice session..."
    }
  }
  if (model.voiceStatus === "connected") {
    if (model.voiceActivity === "speaking") {
      return {
        label: "SPEAKING",
        sqClass: "oa-sarah-sq oa-sarah-sq-ok",
        orbState: "speaking",
        heading: displayName,
        subtitle: "Speaking — interrupt anytime to ask about your stack, TLS, repo, or pricing."
      }
    }
    if (model.muted) {
      return {
        label: "MUTED",
        sqClass: "oa-sarah-sq oa-sarah-sq-warn",
        orbState: "idle",
        heading: `${displayName} · Muted`,
        subtitle: "Microphone muted — unmute or type in the bar below."
      }
    }
    return {
      label: "LIVE VOICE",
      sqClass: "oa-sarah-sq oa-sarah-sq-ok",
      orbState: "listening",
      heading: `Live with ${displayName}`,
      subtitle:
        "Describe your stack casually — your Quantum Exposure Scorecard updates live on the right."
    }
  }
  return {
    label: "READY · NO FORMS",
    sqClass: "oa-sarah-sq oa-sarah-sq-ivory",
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
              "Your tailored Quantum Exposure Brief has been recorded — click Brief (.md) anytime for your local copy."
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
    },
    ChangeAuthEmail: ($, { value }) => $.evolve({ authEmailDraft: value, authError: null }),
    ChangeAuthCode: ($, { value }) => $.evolve({ authCodeDraft: value, authError: null }),
    StartMagicAuth: ($) => {
      void sarahFunnelController.startMagicAuth($.model.authEmailDraft)
      return $.evolve({ authBusy: true, authError: null })
    },
    VerifyMagicAuth: ($) => {
      void sarahFunnelController.verifyMagicAuth($.model.authEmailDraft, $.model.authCodeDraft)
      return $.evolve({ authBusy: true, authError: null })
    },
    ResetMagicAuth: ($) => {
      sarahFunnelController.resetMagicAuth()
      return $.evolve({ authCodeSent: false, authCodeDraft: "", authDevCodeHint: null })
    },
    OpenOAuthPopup: ($, { provider }) => {
      sarahFunnelController.openOAuthPopup(provider)
      return $.model
    },
    ConnectGitHub: ($) => {
      void sarahFunnelController.connectGitHub()
      return $.model
    },
    PickConnectedRepo: ($, { fullName }) => {
      const match = $.model.connectedRepos.find((r) => r.fullName === fullName)
      return $.evolve({
        repoSlugDraft: fullName,
        repoBranchDraft: match?.defaultBranch ?? "main",
        repoError: null
      })
    },
    ChangeRepoSlug: ($, { value }) => $.evolve({ repoSlugDraft: value, repoError: null }),
    ChangeRepoBranch: ($, { value }) => $.evolve({ repoBranchDraft: value, repoError: null }),
    ChangeRepoNotes: ($, { value }) => $.evolve({ repoNotesDraft: value, repoError: null }),
    RunRepoAudit: ($) => {
      void sarahFunnelController.runRepoAudit({
        repoSlug: $.model.repoSlugDraft,
        branch: $.model.repoBranchDraft,
        focusNotes: $.model.repoNotesDraft
      })
      return $.evolve({ repoScanBusy: true, repoError: null })
    },
    ChangeWorkspaceChatDraft: ($, { value }) => $.evolve({ workspaceChatDraft: value }),
    SendWorkspaceChat: ($) => {
      const msg = $.model.workspaceChatDraft.trim()
      if (!msg) return $.model
      void sarahFunnelController.sendWorkspaceChat(msg)
      return $.evolve({ workspaceChatDraft: "", workspaceChatBusy: true })
    },
    OpenWorkbench: ($) => $.evolve({ workbenchOpen: true })
  },

  view: (h, model) => {
    const pres = sarahOrbPresentation(model)
    const tierInfo = overallTierTag(model.scorecard.overallTier)
    const isConnected = model.voiceStatus === "connected"
    const isConnecting =
      model.voiceStatus === "connecting" || model.voiceStatus === "reconnecting"
    const kbFacts = model.kbQuery.trim()
      ? lookupPqcKnowledge(model.kbQuery)
      : PQC_KNOWLEDGE_FACTS
    const effectiveTextCount = Math.max(model.textTurnCount, model.transcripts.length)

    // At rest the page is the orb alone: no caption, no instructions, no badges.
    // The orb starts the call. Its state reaches screen readers through aria-live.
    const atRest =
      !model.workbenchOpen && model.transcripts.length === 0 && !isConnected && !isConnecting
    if (atRest) {
      return h.div
        .class("oa-sarah-rest")
        .attrs({
          "data-testid": "sarah-funnel-page",
          "data-voice-status": model.voiceStatus,
          "data-rest": "true"
        })
        .children(
          SiteHeader(h, "/sarah"),
          h.main.class("oa-sarah-rest-stage").children(
            h.button
              .class("oa-sarah-rest-orb")
              .attrs({
                type: "button",
                "aria-label": "Talk to Sarah, an AI advisor",
                "data-testid": "sarah-voice-connect-btn"
              })
              .on("click", SarahPageMessage.ConnectVoice())
              .children(PresenceOrb(h, { state: "idle", size: 200, testId: "sarah-voice-orb" })),
            h.button
              .class("oa-sarah-rest-type")
              .attrs({
                type: "button",
                "aria-label": "Type instead",
                title: "Type instead",
                "data-testid": "sarah-open-workbench"
              })
              .on("click", SarahPageMessage.OpenWorkbench())
              .children(Icon(h, { name: "keyboard", size: 16 })),
            model.voiceError
              ? Alert(h, { color: "warning", variant: "soft", description: model.voiceError })
              : null
          )
        )
    }

    const orbState: PresenceOrbState = model.muted
      ? "muted"
      : pres.orbState === "speaking"
        ? "speaking"
        : pres.orbState === "listening"
          ? "listening"
          : pres.orbState === "connecting"
            ? "thinking"
            : "idle"

    return h.div
      .class("oa-sarah-page")
      .attrs({
        "data-testid": "sarah-funnel-page",
        "data-voice-status": model.voiceStatus
      })
      .children(
        // Architectural Top Header Bar
        h.header.class("oa-sarah-header").children(
          h.div.class("oa-sarah-brand").children(
            h.a
              .class("oa-sarah-brand-link")
              .attrs({ href: "/", "data-native-nav": "true", "data-testid": "sarah-home-link" })
              .children(
                h.span.class("inline-flex items-center gap-2").children(
                  OpenAgentsMark(h, { size: 17 }),
                  h.span("OpenAgents")
                )
              ),
            h.span
              .class("oa-sarah-mono-tag")
              .attrs({ "data-testid": "sarah-ai-disclosure-badge" })
              .children(
                h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
                h.span("SARAH · AI SECURITY & SALES ADVISOR")
              ),
            h.span
              .class("oa-sarah-mono-tag")
              .attrs({ "data-testid": "sarah-voice-status-badge" })
              .children(h.span.class(pres.sqClass), h.span(pres.label)),
            h.span.class("oa-sarah-mono-tag").children(GEMINI_LIVE_DEFAULT_MODEL.toUpperCase()),
            model.ttfaMs !== null
              ? h.span
                  .class("oa-sarah-mono-tag")
                  .attrs({ "data-testid": "sarah-ttfa-badge" })
                  .children(`${Math.round(model.ttfaMs)} MS TTFA`)
              : null
          ),
          h.div.class("oa-voice-selectors").children(
            Select(h, {
              key: "sarah-voice-preset-select",
              props: {
                value: model.voiceName,
                size: "xs",
                variant: "outline",
                ariaLabel: "Sarah voice tone",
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

        // Full-Height Architectural Split Shell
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
                PresenceOrb(h, {
                  state: orbState,
                  level: Math.max(model.inputLevel, model.outputLevel),
                  size: 160,
                  testId: "sarah-voice-orb"
                }),

                VoiceActionRail(h, {
                  actions: model.actions,
                  maxVisible: 4,
                  testIdPrefix: "sarah-voice"
                }),

                LiveVoiceTranscript(h, {
                  transcripts: model.transcripts,
                  assistantSpeakerName: "Sarah · OpenAgents",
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

          // Right Pane: openagents.com Architectural Telemetry + Scorecard, Repo Audit & Synced Chat, Services, KB
          h.section
            .class("oa-sarah-right")
            .attrs({ "aria-label": "Quantum Exposure Assessment, Repo Audit & Service Offerings" })
            .children(
              // 4-Cell Telemetry Strip (openagents.com .countdown grid aesthetic)
              h.div
                .class("oa-sarah-telemetry-strip")
                .attrs({ "data-testid": "sarah-telemetry-strip" })
                .children(
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("EXPOSURE POSTURE"),
                    h.span.class("oa-sarah-telemetry-val").children(tierInfo.label)
                  ),
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("PROFILE COVERAGE"),
                    h.span
                      .class("oa-sarah-telemetry-val")
                      .children(`${model.scorecard.completenessPct}% MAPPED`)
                  ),
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("WORKSPACE & REPO"),
                    h.span.class("oa-sarah-telemetry-val").children(
                      model.repoAudit
                        ? model.repoAudit.repoSlug
                        : model.accountSignedIn
                          ? "READY · ATTACH REPO"
                          : "LOG IN · REPO GATE"
                    )
                  ),
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("SAVED ARCHIVE"),
                    h.span
                      .class("oa-sarah-telemetry-val")
                      .attrs({ "data-testid": "sarah-archive-count-val" })
                      .children(
                        `${effectiveTextCount} TXT · ${model.audioRecordings.length} WAV`
                      )
                  )
                ),

              // Architectural Zero-Radius Tabs Bar
              h.div.class("oa-sarah-tabs-bar").attrs({ role: "tablist" }).children(
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "scorecard" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "scorecard" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-scorecard" },
                      onClick: () => SarahPageMessage.SelectTab({ tab: "scorecard" }),
                      children: `01 · Exposure (${model.scorecard.completenessPct}%)`
                    })
                  ),
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "repo" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "repo" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-repo" },
                      onClick: () => SarahPageMessage.SelectTab({ tab: "repo" }),
                      children: model.repoAudit
                        ? `02 · Repo & Chat (${model.repoAudit.repoSlug})`
                        : "02 · Repo Audit & Chat"
                    })
                  ),
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "services" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "services" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-services" },
                      onClick: () => SarahPageMessage.SelectTab({ tab: "services" }),
                      children: "03 · Hardening & Services"
                    })
                  ),
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "knowledge" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "knowledge" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-knowledge" },
                      onClick: () => SarahPageMessage.SelectTab({ tab: "knowledge" }),
                      children: "04 · NIST PQC Reference"
                    })
                  )
              ),

              h.div.class("oa-sarah-canvas-scroll").children(
                model.activeTab === "scorecard"
                  ? QuantumExposureScorecardView(h, {
                      scorecard: model.scorecard,
                      domainDraft: model.domainDraft,
                      probeBusy: model.probeBusy,
                      probes: model.probes,
                      repoConnectedSlug: model.repoAudit?.repoSlug ?? null,
                      onChangeDomainDraft: (value) =>
                        SarahPageMessage.ChangeDomainDraft({ value }),
                      onRunProbe: () => SarahPageMessage.RunDomainProbe(),
                      onOpenRepoAudit: () => SarahPageMessage.SelectTab({ tab: "repo" }),
                      onViewRecommendedOffer: (offerId) =>
                        SarahPageMessage.JumpRecommendedOffer({ offerId }),
                      onDownloadBrief: () => SarahPageMessage.DownloadBrief()
                    })
                  : model.activeTab === "repo"
                    ? SarahRepoAuditView(h, {
                        accountChecked: model.accountChecked,
                        accountSignedIn: model.accountSignedIn,
                        accountLabel: model.accountLabel,
                        accountEmail: model.accountEmail,
                        workosEnabled: model.workosEnabled,
                        githubConnected: model.githubConnected,
                        githubLogin: model.githubLogin,
                        authEmailDraft: model.authEmailDraft,
                        authCodeSent: model.authCodeSent,
                        authCodeDraft: model.authCodeDraft,
                        authDevCodeHint: model.authDevCodeHint,
                        authBusy: model.authBusy,
                        authError: model.authError,
                        repos: model.connectedRepos,
                        repoSlugDraft: model.repoSlugDraft,
                        repoBranchDraft: model.repoBranchDraft,
                        repoNotesDraft: model.repoNotesDraft,
                        repoScanBusy: model.repoScanBusy,
                        repoError: model.repoError,
                        repoAudit: model.repoAudit,
                        linkedConversationId: model.linkedConversationId,
                        workspaceMessages: model.workspaceMessages,
                        workspaceChatDraft: model.workspaceChatDraft,
                        workspaceChatBusy: model.workspaceChatBusy,
                        audioRecordings: model.audioRecordings,
                        textTurnCount: effectiveTextCount,
                        onChangeAuthEmail: (value) =>
                          SarahPageMessage.ChangeAuthEmail({ value }),
                        onChangeAuthCode: (value) => SarahPageMessage.ChangeAuthCode({ value }),
                        onStartMagicAuth: () => SarahPageMessage.StartMagicAuth(),
                        onVerifyMagicAuth: () => SarahPageMessage.VerifyMagicAuth(),
                        onResetMagicAuth: () => SarahPageMessage.ResetMagicAuth(),
                        onOpenOAuthPopup: (provider) =>
                          SarahPageMessage.OpenOAuthPopup({ provider }),
                        onConnectGitHub: () => SarahPageMessage.ConnectGitHub(),
                        onPickConnectedRepo: (fullName) =>
                          SarahPageMessage.PickConnectedRepo({ fullName }),
                        onChangeRepoSlug: (value) => SarahPageMessage.ChangeRepoSlug({ value }),
                        onChangeRepoBranch: (value) =>
                          SarahPageMessage.ChangeRepoBranch({ value }),
                        onChangeRepoNotes: (value) =>
                          SarahPageMessage.ChangeRepoNotes({ value }),
                        onRunRepoAudit: () => SarahPageMessage.RunRepoAudit(),
                        onChangeWorkspaceChatDraft: (value) =>
                          SarahPageMessage.ChangeWorkspaceChatDraft({ value }),
                        onSendWorkspaceChat: () => SarahPageMessage.SendWorkspaceChat()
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
                          onChangeLeadName: (value) =>
                            SarahPageMessage.ChangeLeadName({ value }),
                          onChangeLeadEmail: (value) =>
                            SarahPageMessage.ChangeLeadEmail({ value }),
                          onChangeLeadCompany: (value) =>
                            SarahPageMessage.ChangeLeadCompany({ value }),
                          onSaveLeadAndSendBrief: () =>
                            SarahPageMessage.SaveLeadAndSendBrief(),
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
