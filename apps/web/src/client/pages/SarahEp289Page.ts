import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  SARAH_EP289_KNOWLEDGE_FACTS,
  SarahEp289CanvasTab,
  SarahEp289RouteReceipt,
  SarahExecutionMode,
  SarahRsiLoopItem,
  SarahSynthesizedPluginItem,
  lookupSarahEp289Knowledge
} from "@openagentsinc/shared/sarah-ep289.ts"
import { GlyphTile, PresenceOrb, PresenceOrbButton, type PresenceOrbState } from "@openagentsinc/ui"
import { OpenAgentsMark } from "@openagentsinc/ui/icons"
import { Alert, Button, ButtonLink, Select } from "@openagentsinc/ui/primitives"
import {
  LiveVoiceTranscript,
  SarahEp289KnowledgeView,
  SarahEp289PluginDeckView,
  SarahEp289RouterDeckView,
  SarahEp289RsiDeckView,
  SarahRepoAuditView,
  VoiceActionRail,
  VoiceControlDock
} from "@openagentsinc/ui/voice"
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
import { SiteHeader } from "../components/SiteChrome.ts"
import {
  sarahEp289Controller,
  setSarahEp289VoiceTestOverrides,
  type SarahEp289VoiceTestOverrides
} from "./sarahEp289ClientController.ts"

export {
  sarahEp289Controller,
  setSarahEp289VoiceTestOverrides,
  type SarahEp289VoiceTestOverrides
}

/**
 * Public voice-first Composable General Agent front door at `https://openagents.com/sarah`
 * (`openagents.sarah.ep289_general.v1`), implementing Episode 289 + Unified `Local | Cloud`
 * + Native DSPy/Jev System One + Test-Time Capabilities + RSI-as-a-Service.
 *
 * At rest, `/sarah` renders only `SiteHeader` and the `PresenceOrb` (`oa-sarah-rest`).
 * Dedicated Post-Quantum Cryptographic Risk & Hardening lives at `/quantum`.
 */

export const SarahEp289PageProps = Schema.Struct({
  sessionToken: Schema.optional(Schema.String)
})
export type SarahEp289PageProps = typeof SarahEp289PageProps.Type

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

const SarahEp289PageModel = Schema.Struct({
  sessionToken: Schema.NullOr(Schema.String),
  voiceConfigured: Schema.Boolean,
  executionMode: SarahExecutionMode,
  activeTab: SarahEp289CanvasTab,
  latestReceipt: Schema.NullOr(SarahEp289RouteReceipt),
  routeHistoryCount: Schema.Number,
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
  pluginPromptDraft: Schema.String,
  positiveRuleDraft: Schema.String,
  negativeRuleDraft: Schema.String,
  sampleInputDraft: Schema.String,
  pluginBusy: Schema.Boolean,
  pluginError: Schema.NullOr(Schema.String),
  plugins: Schema.Array(SarahSynthesizedPluginItem),
  rsiGoalDraft: Schema.String,
  rsiCapUsd: Schema.Number,
  rsiBusy: Schema.Boolean,
  rsiError: Schema.NullOr(Schema.String),
  rsiLoops: Schema.Array(SarahRsiLoopItem),
  kbQuery: Schema.String,
  actionBusy: Schema.Boolean,
  actionError: Schema.NullOr(Schema.String),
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
  workbenchOpen: Schema.Boolean
})
export type SarahEp289PageModel = typeof SarahEp289PageModel.Type

export const SarahEp289PageMessage = UiSchema.TaggedEnum({
  RuntimePatched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  SelectTab: { tab: SarahEp289CanvasTab },
  SwitchMode: { mode: SarahExecutionMode },
  SelectVoice: { voiceName: Schema.String },
  ConnectVoice: {},
  DisconnectVoice: {},
  ToggleMute: {},
  InterruptVoice: {},
  ChangePromptDraft: { value: Schema.String },
  SendPrompt: {},
  QuickPrompt: { text: Schema.String },
  ChangePluginPrompt: { value: Schema.String },
  ChangePositiveRule: { value: Schema.String },
  ChangeNegativeRule: { value: Schema.String },
  ChangeSampleInput: { value: Schema.String },
  DraftPlugin: {},
  RunPluginEvals: { pluginId: Schema.String },
  PromotePlugin: { pluginId: Schema.String },
  ChangeRsiGoal: { value: Schema.String },
  SelectRsiCap: { capUsd: Schema.Number },
  LaunchRsiLoop: {},
  ChangeKbQuery: { value: Schema.String },
  DownloadBrief: {},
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
export type SarahEp289PageMessage = typeof SarahEp289PageMessage.Type

const SARAH_EP289_QUICK_PROMPTS: ReadonlyArray<{ readonly label: string; readonly text: string }> =
  [
    {
      label: "Turn meeting notes -> Linear tickets",
      text: "Turn my meeting notes into Linear tickets — build a Test-Time Plugin if OpenAgents doesn't have it yet."
    },
    {
      label: "Local (Agent Q) vs. Cloud (One Router)",
      text: "How do OpenAgents Local (Agent Q on Psionic) and OpenAgents Cloud (One Router) work together?"
    },
    {
      label: "Launch an RSI self-improvement loop ($25)",
      text: "Start an RSI loop to improve our customer support triage accuracy with a $25 monthly USD cap."
    },
    {
      label: "DSPy + Jev System One & ReAnchor",
      text: "Explain how OpenAgents uses native DSPy Signatures, Jev System One decisions, and ReAnchor calibration."
    }
  ]

const makeSarahEp289RuntimeSubscription = (routeSessionToken: string | undefined) =>
  Subscription.make(
    "openagents/SarahEp289Runtime",
    routeSessionToken ?? "default",
    () =>
      Stream.callback<SarahEp289PageMessage>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (typeof window === "undefined") {
              return () => undefined
            }
            const unsub = sarahEp289Controller.subscribe((patch) => {
              Queue.offerUnsafe(queue, SarahEp289PageMessage.RuntimePatched({ patch }))
            })
            void sarahEp289Controller.initialize(routeSessionToken)
            return () => {
              unsub()
              void sarahEp289Controller.disconnectVoice()
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        )
      )
  )

const initialSarahEp289Model = (props: SarahEp289PageProps): SarahEp289PageModel => ({
  sessionToken: props.sessionToken ?? null,
  voiceConfigured: true,
  executionMode: "cloud",
  activeTab: "router",
  latestReceipt: null,
  routeHistoryCount: 0,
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
  pluginPromptDraft: "Turn my meeting notes into Linear tickets",
  positiveRuleDraft: "Create one structured ticket per explicit action item",
  negativeRuleDraft: "Ignore casual greetings and small talk",
  sampleInputDraft: "- [ ] Ship /sarah Episode 289 front door\n- [ ] Verify Confirm holdout",
  pluginBusy: false,
  pluginError: null,
  plugins: [],
  rsiGoalDraft: "Improve customer support triage accuracy without false escalations",
  rsiCapUsd: 25,
  rsiBusy: false,
  rsiError: null,
  rsiLoops: [],
  kbQuery: "",
  actionBusy: false,
  actionError: null,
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
})

function ep289OrbPresentation(model: SarahEp289PageModel): {
  readonly label: string
  readonly sqClass: string
  readonly orbState: string
} {
  if (model.voiceStatus === "connecting" || model.voiceStatus === "reconnecting") {
    return {
      label: "CONNECTING",
      sqClass: "oa-sarah-sq oa-sarah-sq-ivory",
      orbState: "connecting"
    }
  }
  if (model.voiceStatus === "connected") {
    if (model.voiceActivity === "speaking") {
      return {
        label: "SPEAKING",
        sqClass: "oa-sarah-sq oa-sarah-sq-ok",
        orbState: "speaking"
      }
    }
    if (model.muted) {
      return {
        label: "MUTED",
        sqClass: "oa-sarah-sq oa-sarah-sq-warn",
        orbState: "idle"
      }
    }
    return {
      label: "LIVE VOICE",
      sqClass: "oa-sarah-sq oa-sarah-sq-ok",
      orbState: "listening"
    }
  }
  return {
    label: "READY · VOICE & TEXT",
    sqClass: "oa-sarah-sq oa-sarah-sq-ivory",
    orbState: "idle"
  }
}

export const SarahEp289Page = Html.component({
  name: "SarahEp289Page",
  props: SarahEp289PageProps,
  model: SarahEp289PageModel,
  message: SarahEp289PageMessage
}).make({
  init: ({ props }) => initialSarahEp289Model(props),
  subscriptions: ({ props }) => [makeSarahEp289RuntimeSubscription(props.sessionToken)],

  update: {
    RuntimePatched: ($, { patch }) => $.evolve(patch as Partial<SarahEp289PageModel>),
    SelectTab: ($, { tab }) => $.evolve({ activeTab: tab }),
    SwitchMode: ($, { mode }) => {
      void sarahEp289Controller.switchExecutionMode(mode)
      return $.evolve({ executionMode: mode })
    },
    SelectVoice: ($, { voiceName }) => $.evolve({ voiceName }),
    ConnectVoice: ($) => {
      void sarahEp289Controller.connectVoice($.model.voiceName)
      return $.evolve({ voiceStatus: "connecting", voiceError: null })
    },
    DisconnectVoice: ($) => {
      void sarahEp289Controller.disconnectVoice()
      return $.evolve({ voiceStatus: "idle", voiceActivity: "idle" })
    },
    ToggleMute: ($) => {
      const next = !$.model.muted
      sarahEp289Controller.toggleMute(next)
      return $.evolve({ muted: next })
    },
    InterruptVoice: ($) => {
      sarahEp289Controller.interruptVoice()
      return $.model
    },
    ChangePromptDraft: ($, { value }) => $.evolve({ promptDraft: value }),
    SendPrompt: ($) => {
      const text = $.model.promptDraft.trim()
      if (!text) return $.model
      void sarahEp289Controller.sendPromptText(text)
      return $.evolve({ promptDraft: "", workbenchOpen: true })
    },
    QuickPrompt: ($, { text }) => {
      void sarahEp289Controller.sendPromptText(text)
      return $.evolve({ promptDraft: "", workbenchOpen: true })
    },
    ChangePluginPrompt: ($, { value }) => $.evolve({ pluginPromptDraft: value }),
    ChangePositiveRule: ($, { value }) => $.evolve({ positiveRuleDraft: value }),
    ChangeNegativeRule: ($, { value }) => $.evolve({ negativeRuleDraft: value }),
    ChangeSampleInput: ($, { value }) => $.evolve({ sampleInputDraft: value }),
    DraftPlugin: ($) => {
      const prompt = $.model.pluginPromptDraft.trim()
      if (!prompt) return $.model
      void sarahEp289Controller.draftPlugin(
        prompt,
        $.model.positiveRuleDraft,
        $.model.negativeRuleDraft
      )
      return $.evolve({ pluginBusy: true, pluginError: null })
    },
    RunPluginEvals: ($, { pluginId }) => {
      void sarahEp289Controller.runPluginEvals(pluginId)
      return $.evolve({ pluginBusy: true, pluginError: null })
    },
    PromotePlugin: ($, { pluginId }) => {
      void sarahEp289Controller.promotePlugin(pluginId, $.model.sampleInputDraft)
      return $.evolve({ pluginBusy: true, pluginError: null })
    },
    ChangeRsiGoal: ($, { value }) => $.evolve({ rsiGoalDraft: value }),
    SelectRsiCap: ($, { capUsd }) => $.evolve({ rsiCapUsd: capUsd }),
    LaunchRsiLoop: ($) => {
      const goal = $.model.rsiGoalDraft.trim()
      if (!goal) return $.model
      void sarahEp289Controller.launchRsiLoop(goal, $.model.rsiCapUsd)
      return $.evolve({ rsiBusy: true, rsiError: null })
    },
    ChangeKbQuery: ($, { value }) => $.evolve({ kbQuery: value }),
    DownloadBrief: ($) => {
      sarahEp289Controller.downloadSessionBrief()
      return $.model
    },
    ChangeAuthEmail: ($, { value }) => $.evolve({ authEmailDraft: value, authError: null }),
    ChangeAuthCode: ($, { value }) => $.evolve({ authCodeDraft: value, authError: null }),
    StartMagicAuth: ($) => {
      void sarahEp289Controller.startMagicAuth($.model.authEmailDraft)
      return $.model
    },
    VerifyMagicAuth: ($) => {
      void sarahEp289Controller.verifyMagicAuth($.model.authEmailDraft, $.model.authCodeDraft)
      return $.model
    },
    ResetMagicAuth: ($) => {
      sarahEp289Controller.resetMagicAuth()
      return $.model
    },
    OpenOAuthPopup: ($, { provider }) => {
      sarahEp289Controller.openOAuthPopup(provider)
      return $.model
    },
    ConnectGitHub: ($) => {
      void sarahEp289Controller.connectGitHub()
      return $.model
    },
    PickConnectedRepo: ($, { fullName }) => $.evolve({ repoSlugDraft: fullName, repoError: null }),
    ChangeRepoSlug: ($, { value }) => $.evolve({ repoSlugDraft: value, repoError: null }),
    ChangeRepoBranch: ($, { value }) => $.evolve({ repoBranchDraft: value }),
    ChangeRepoNotes: ($, { value }) => $.evolve({ repoNotesDraft: value }),
    RunRepoAudit: ($) => {
      void sarahEp289Controller.analyzeRepository({
        repoSlug: $.model.repoSlugDraft,
        branch: $.model.repoBranchDraft,
        focusNotes: $.model.repoNotesDraft
      })
      return $.model
    },
    ChangeWorkspaceChatDraft: ($, { value }) => $.evolve({ workspaceChatDraft: value }),
    SendWorkspaceChat: ($) => {
      const msg = $.model.workspaceChatDraft.trim()
      if (!msg) return $.model
      void sarahEp289Controller.sendWorkspaceChat(msg)
      return $.evolve({ workspaceChatDraft: "", workspaceChatBusy: true })
    },
    OpenWorkbench: ($) => $.evolve({ workbenchOpen: true })
  },

  view: (h, model) => {
    const pres = ep289OrbPresentation(model)
    const isConnected = model.voiceStatus === "connected"
    const isConnecting =
      model.voiceStatus === "connecting" || model.voiceStatus === "reconnecting"
    const kbFacts = model.kbQuery.trim()
      ? lookupSarahEp289Knowledge(model.kbQuery)
      : SARAH_EP289_KNOWLEDGE_FACTS
    const effectiveTextCount = Math.max(model.textTurnCount, model.transcripts.length)

    // Preserve #14434 invariant: at rest, `/sarah` shows only the public header and the orb.
    const atRest =
      !model.workbenchOpen && model.transcripts.length === 0 && !isConnected && !isConnecting
    if (atRest) {
      return h.div
        .class("oa-sarah-rest")
        .attrs({
          "data-testid": "sarah-ep289-page",
          "data-voice-status": model.voiceStatus,
          "data-rest": "true"
        })
        .children(
          SiteHeader(h, "/sarah"),
          h.main.class("oa-sarah-rest-stage").children(
            PresenceOrbButton(h, {
              state: "idle",
              size: 200,
              testId: "sarah-voice-orb",
              press: {
                onPress: SarahEp289PageMessage.ConnectVoice(),
                label: "Talk to Sarah (OpenAgents AI)",
                className: "oa-sarah-rest-orb",
                testId: "sarah-voice-connect-btn"
              }
            }),
            GlyphTile(h, {
              icon: "keyboard",
              label: "Open OpenAgents Workbench",
              className: "oa-sarah-rest-type",
              testId: "sarah-open-workbench",
              onPress: SarahEp289PageMessage.OpenWorkbench()
            }),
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

    const displayVoice = formatVoiceDisplayName(model.voiceName)

    return h.div
      .class("oa-sarah-page")
      .attrs({
        "data-testid": "sarah-ep289-page",
        "data-voice-status": model.voiceStatus,
        "data-execution-mode": model.executionMode
      })
      .children(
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
                h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                h.span(`${displayVoice.toUpperCase()} · COMPOSABLE GENERAL AGENT`)
              ),
            h.span
              .class("oa-sarah-mono-tag")
              .attrs({ "data-testid": "sarah-voice-status-badge" })
              .children(h.span.class(pres.sqClass), h.span(pres.label)),
            h.span.class("oa-sarah-mono-tag").children(GEMINI_LIVE_DEFAULT_MODEL.toUpperCase())
          ),
          h.div.class("oa-voice-selectors").children(
            Select(h, {
              key: "sarah-ep289-voice-select",
              props: {
                value: model.voiceName,
                size: "xs",
                variant: "outline",
                ariaLabel: "Sarah voice tone",
                testId: "sarah-ep289-voice-select",
                disabled: isConnected || isConnecting,
                items: VOICE_PRESETS.slice(0, 2).map((preset) => ({
                  value: preset.voiceName,
                  label: `${preset.name} · ${preset.tone}`
                }))
              },
              onEmit: {
                Picked: ({ value }) => SarahEp289PageMessage.SelectVoice({ voiceName: value })
              }
            }),
            ButtonLink(h, {
              href: "/quantum",
              size: "xs",
              color: "secondary",
              variant: "outline",
              attrs: { "data-native-nav": "true", "data-testid": "sarah-header-quantum-link" },
              children: "Quantum Audit (/quantum)"
            }),
            ButtonLink(h, {
              href: model.linkedConversationId ? `/chat/${model.linkedConversationId}` : "/chat",
              size: "xs",
              color: "primary",
              variant: "solid",
              attrs: { "data-native-nav": "true", "data-testid": "sarah-open-chat-link" },
              children: "Open /chat"
            })
          )
        ),

        h.main.class("oa-sarah-split").children(
          h.section
            .class("oa-sarah-left")
            .attrs({ "aria-label": "Live Voice & Text Conversation with Sarah" })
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
              model.actionError
                ? h.div.class("oa-voice-banner").children(
                    Alert(h, {
                      color: "warning",
                      variant: "soft",
                      description: model.actionError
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
                    "Talk to OpenAgents through Sarah or try an Episode 289 workflow below:",
                  showQuickChips: true,
                  quickChips: SARAH_EP289_QUICK_PROMPTS,
                  testIdPrefix: "sarah-voice",
                  onQuickPrompt: (text) => SarahEp289PageMessage.QuickPrompt({ text })
                })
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
                  ? "Speak aloud or type any goal, plugin idea, or RSI benchmark..."
                  : "Ask OpenAgents anything, build a Test-Time Plugin, or launch an RSI loop...",
                allowTextWhenDisconnected: true,
                textBusy: model.textBusy,
                testIdPrefix: "sarah-voice",
                onConnect: () => SarahEp289PageMessage.ConnectVoice(),
                onDisconnect: () => SarahEp289PageMessage.DisconnectVoice(),
                onToggleMute: () => SarahEp289PageMessage.ToggleMute(),
                onInterrupt: () => SarahEp289PageMessage.InterruptVoice(),
                onChangePromptDraft: (value) =>
                  SarahEp289PageMessage.ChangePromptDraft({ value }),
                onSendPrompt: () => SarahEp289PageMessage.SendPrompt()
              })
            ),

          h.section
            .class("oa-sarah-right")
            .attrs({ "aria-label": "Episode 289 One Router, Test-Time Plugins & RSI Workbench" })
            .children(
              h.div
                .class("oa-sarah-telemetry-strip")
                .attrs({ "data-testid": "sarah-ep289-telemetry-strip" })
                .children(
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("EXECUTION MODE"),
                    h.span.class("oa-sarah-telemetry-val").children(
                      model.executionMode === "local" ? "LOCAL · AGENT Q" : "CLOUD · ONE ROUTER"
                    )
                  ),
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("ACTIVE ROUTE"),
                    h.span.class("oa-sarah-telemetry-val").children(
                      model.latestReceipt
                        ? model.latestReceipt.routeTitle.toUpperCase()
                        : "8-ROUTE GRAPH READY"
                    )
                  ),
                  h.div.class("oa-sarah-telemetry-cell").children(
                    h.span.class("oa-sarah-telemetry-label").children("TEST-TIME PLUGINS"),
                    h.span
                      .class("oa-sarah-telemetry-val")
                      .children(`${model.plugins.length} SYNTHESIZED`)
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

              h.div.class("oa-sarah-tabs-bar").attrs({ role: "tablist" }).children(
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "router" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "router" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-router" },
                      onClick: () => SarahEp289PageMessage.SelectTab({ tab: "router" }),
                      children: "One Router"
                    })
                  ),
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "plugins" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "plugins" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-plugins" },
                      onClick: () => SarahEp289PageMessage.SelectTab({ tab: "plugins" }),
                      children: `Plugins (${model.plugins.length})`
                    })
                  ),
                h.div
                  .class(
                    `oa-sarah-tab-item${model.activeTab === "rsi" ? " oa-sarah-tab-item-active" : ""}`
                  )
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: model.activeTab === "rsi" ? "primary" : "secondary",
                      attrs: { "data-testid": "sarah-tab-rsi" },
                      onClick: () => SarahEp289PageMessage.SelectTab({ tab: "rsi" }),
                      children: `RSI Loops (${model.rsiLoops.length})`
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
                      onClick: () => SarahEp289PageMessage.SelectTab({ tab: "knowledge" }),
                      children: "2026 Stack"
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
                      onClick: () => SarahEp289PageMessage.SelectTab({ tab: "repo" }),
                      children: model.repoAudit ? `Repo (${model.repoAudit.repoSlug})` : "Repo & Chat"
                    })
                  )
              ),

              h.div.class("oa-sarah-canvas-scroll").children(
                model.activeTab === "router"
                  ? SarahEp289RouterDeckView(h, {
                      executionMode: model.executionMode,
                      latestReceipt: model.latestReceipt,
                      routeHistoryCount: model.routeHistoryCount,
                      onSwitchMode: (mode) => SarahEp289PageMessage.SwitchMode({ mode }),
                      onOpenTab: (tab) => SarahEp289PageMessage.SelectTab({ tab }),
                      onDownloadBrief: () => SarahEp289PageMessage.DownloadBrief()
                    })
                  : model.activeTab === "plugins"
                    ? SarahEp289PluginDeckView(h, {
                        pluginPromptDraft: model.pluginPromptDraft,
                        positiveRuleDraft: model.positiveRuleDraft,
                        negativeRuleDraft: model.negativeRuleDraft,
                        sampleInputDraft: model.sampleInputDraft,
                        pluginBusy: model.pluginBusy,
                        pluginError: model.pluginError,
                        plugins: model.plugins,
                        onChangePluginPrompt: (value) =>
                          SarahEp289PageMessage.ChangePluginPrompt({ value }),
                        onChangePositiveRule: (value) =>
                          SarahEp289PageMessage.ChangePositiveRule({ value }),
                        onChangeNegativeRule: (value) =>
                          SarahEp289PageMessage.ChangeNegativeRule({ value }),
                        onChangeSampleInput: (value) =>
                          SarahEp289PageMessage.ChangeSampleInput({ value }),
                        onDraftPlugin: () => SarahEp289PageMessage.DraftPlugin(),
                        onRunEvals: (pluginId) =>
                          SarahEp289PageMessage.RunPluginEvals({ pluginId }),
                        onPromotePlugin: (pluginId) =>
                          SarahEp289PageMessage.PromotePlugin({ pluginId })
                      })
                    : model.activeTab === "rsi"
                      ? SarahEp289RsiDeckView(h, {
                          rsiGoalDraft: model.rsiGoalDraft,
                          rsiCapUsd: model.rsiCapUsd,
                          rsiBusy: model.rsiBusy,
                          rsiError: model.rsiError,
                          rsiLoops: model.rsiLoops,
                          onChangeRsiGoal: (value) =>
                            SarahEp289PageMessage.ChangeRsiGoal({ value }),
                          onSelectRsiCap: (capUsd) =>
                            SarahEp289PageMessage.SelectRsiCap({ capUsd }),
                          onLaunchRsiLoop: () => SarahEp289PageMessage.LaunchRsiLoop()
                        })
                      : model.activeTab === "knowledge"
                        ? SarahEp289KnowledgeView(h, {
                            kbQuery: model.kbQuery,
                            facts: kbFacts,
                            onChangeKbQuery: (value) =>
                              SarahEp289PageMessage.ChangeKbQuery({ value })
                          })
                        : SarahRepoAuditView(h, {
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
                              SarahEp289PageMessage.ChangeAuthEmail({ value }),
                            onChangeAuthCode: (value) =>
                              SarahEp289PageMessage.ChangeAuthCode({ value }),
                            onStartMagicAuth: () => SarahEp289PageMessage.StartMagicAuth(),
                            onVerifyMagicAuth: () => SarahEp289PageMessage.VerifyMagicAuth(),
                            onResetMagicAuth: () => SarahEp289PageMessage.ResetMagicAuth(),
                            onOpenOAuthPopup: (provider) =>
                              SarahEp289PageMessage.OpenOAuthPopup({ provider }),
                            onConnectGitHub: () => SarahEp289PageMessage.ConnectGitHub(),
                            onPickConnectedRepo: (fullName) =>
                              SarahEp289PageMessage.PickConnectedRepo({ fullName }),
                            onChangeRepoSlug: (value) =>
                              SarahEp289PageMessage.ChangeRepoSlug({ value }),
                            onChangeRepoBranch: (value) =>
                              SarahEp289PageMessage.ChangeRepoBranch({ value }),
                            onChangeRepoNotes: (value) =>
                              SarahEp289PageMessage.ChangeRepoNotes({ value }),
                            onRunRepoAudit: () => SarahEp289PageMessage.RunRepoAudit(),
                            onChangeWorkspaceChatDraft: (value) =>
                              SarahEp289PageMessage.ChangeWorkspaceChatDraft({ value }),
                            onSendWorkspaceChat: () => SarahEp289PageMessage.SendWorkspaceChat()
                          })
              )
            )
        )
      )
  }
})
