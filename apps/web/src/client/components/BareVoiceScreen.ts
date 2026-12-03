import type { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  GeminiLiveVoiceSession,
  SARAH_VOICE_CONFIG,
  VOICE_PRESETS,
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceKeySource,
  VoiceThinkingLevel,
  VoiceTranscriptEntry,
  type CompletedVoiceTurn,
  type VoiceSessionSnapshot
} from "@openagentsinc/voice"
import { Alert } from "@openagentsinc/ui/primitives"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { LoadingIndicator } from "@openagentsinc/ui/primitives"
import { Input } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import {
  VOICE_AGENT_TOOLS,
  buildVoiceSystemInstruction,
  executeVoiceToolCall,
  readStoredVoicePrefs,
  type VoiceAccountContextInput,
  type VoiceAccountConversationSummary,
  type VoiceToolHostDeps
} from "../services/BareVoiceTools.ts"

export const BareVoiceState = Schema.Struct({
  status: VoiceConnectionStatus,
  activity: VoiceActivityState,
  model: Schema.String,
  voiceName: Schema.String,
  thinkingLevel: VoiceThinkingLevel,
  configured: Schema.Boolean,
  configLoaded: Schema.Boolean,
  keySource: VoiceKeySource,
  micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"]),
  muted: Schema.Boolean,
  micActive: Schema.Boolean,
  micNotice: Schema.NullOr(Schema.String),
  inputLevel: Schema.Number,
  outputLevel: Schema.Number,
  ttfaMs: Schema.NullOr(Schema.Number),
  connectedAtMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  transcripts: Schema.Array(VoiceTranscriptEntry),
  actions: Schema.Array(VoiceActionRecord),
  voiceConversationId: Schema.NullOr(Schema.String),
  savedTurnCount: Schema.Number,
  promptDraft: Schema.String,
  keyPanelOpen: Schema.Boolean,
  apiKeyDraft: Schema.String,
  keyBusy: Schema.Boolean
})
export type BareVoiceState = typeof BareVoiceState.Type

export function makeInitialBareVoiceState(): BareVoiceState {
  const prefs = readStoredVoicePrefs()
  return {
    status: "idle",
    activity: "idle",
    model: GEMINI_LIVE_DEFAULT_MODEL,
    voiceName: prefs.voiceName,
    thinkingLevel: prefs.thinkingLevel,
    configured: false,
    configLoaded: false,
    keySource: "none",
    micPermission: "unknown",
    muted: false,
    micActive: false,
    micNotice: null,
    inputLevel: 0,
    outputLevel: 0,
    ttfaMs: null,
    connectedAtMs: null,
    error: null,
    transcripts: [],
    actions: [],
    voiceConversationId: null,
    savedTurnCount: 0,
    promptDraft: "",
    keyPanelOpen: false,
    apiKeyDraft: "",
    keyBusy: false
  }
}

export const INITIAL_BARE_VOICE_STATE: BareVoiceState = makeInitialBareVoiceState()

export interface BareVoiceConfigResult {
  readonly configured: boolean
  readonly source: VoiceKeySource
  readonly model: string
  readonly voiceName: string
  readonly micPermission: "granted" | "denied" | "not-determined" | "unknown"
}

interface ElectronVoiceBridge {
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
}

function getElectronVoiceBridge(): ElectronVoiceBridge | null {
  if (typeof window === "undefined") return null
  const bridge = (window as unknown as { electron?: ElectronVoiceBridge }).electron
  return bridge && typeof bridge.invokeIde === "function" ? bridge : null
}

function parseKeySource(raw: unknown): VoiceKeySource {
  if (raw === "desktop_secret" || raw === "env" || raw === "opencode_auth") return raw
  return "none"
}

function parseMicPermission(raw: unknown): BareVoiceConfigResult["micPermission"] {
  if (raw === "granted" || raw === "denied" || raw === "not-determined") return raw
  return "unknown"
}

export interface BareVoiceSnapshotPatch {
  readonly status: VoiceConnectionStatus
  readonly activity: VoiceActivityState
  readonly model: string
  readonly voiceName: string
  readonly thinkingLevel: VoiceThinkingLevel
  readonly muted: boolean
  readonly micActive: boolean
  readonly micNotice: string | null
  readonly inputLevel: number
  readonly outputLevel: number
  readonly ttfaMs: number | null
  readonly connectedAtMs: number | null
  readonly error: string | null
  readonly transcripts: ReadonlyArray<VoiceTranscriptEntry>
  readonly actions: ReadonlyArray<VoiceActionRecord>
  readonly voiceConversationId: string | null
  readonly savedTurnCount: number
}

export interface BareVoiceHostHooks extends VoiceToolHostDeps {
  readonly saveVoiceTurn: (options: {
    readonly conversationId: string
    readonly turn: CompletedVoiceTurn
    readonly isFirstMessage: boolean
  }) => Promise<boolean>
  readonly generateConversationId: () => string
}

function toSnapshotPatch(
  s: VoiceSessionSnapshot,
  voiceConversationId: string | null,
  savedTurnCount: number
): BareVoiceSnapshotPatch {
  return {
    status: s.status,
    activity: s.activity,
    model: s.model,
    voiceName: s.voiceName,
    thinkingLevel: s.thinkingLevel,
    muted: s.muted,
    micActive: s.micActive,
    micNotice: s.micNotice,
    inputLevel: s.inputLevel,
    outputLevel: s.outputLevel,
    ttfaMs: s.ttfaMs,
    connectedAtMs: s.connectedAtMs,
    error: s.error,
    transcripts: [...s.transcripts],
    actions: [...s.actions],
    voiceConversationId,
    savedTurnCount
  }
}

class BareVoiceRuntime {
  private session: GeminiLiveVoiceSession | null = null
  private sessionUnsub: (() => void) | null = null
  private hostHooks: BareVoiceHostHooks | null = null
  private readonly listeners = new Set<(snapshot: BareVoiceSnapshotPatch) => void>()
  private connectGen = 0
  private inMemoryWebKey: string | null = null
  private voiceConversationId: string | null = null
  private savedTurnCount = 0
  private savedFirstUserTurn = false
  private lastDispatchedConversationId: string | null = null
  private recentDispatchedConversations: Array<VoiceAccountConversationSummary> = []

  setHostHooks(hooks: BareVoiceHostHooks | null): void {
    this.hostHooks = hooks
  }

  private recordDispatchedConversation(entry: VoiceAccountConversationSummary): void {
    const id = entry.id.trim()
    if (!id) return
    this.lastDispatchedConversationId = id
    this.recentDispatchedConversations = [
      { id, title: entry.title.trim() || id, cwd: entry.cwd },
      ...this.recentDispatchedConversations.filter((c) => c.id !== id)
    ].slice(0, 20)
  }

  private buildRuntimeHooks(base: BareVoiceHostHooks): BareVoiceHostHooks {
    return {
      ...base,
      getContext: () => ({
        ...base.getContext(),
        lastDispatchedConversationId: this.lastDispatchedConversationId,
        recentDispatchedConversations: [...this.recentDispatchedConversations]
      })
    }
  }

  subscribe(listener: (snapshot: BareVoiceSnapshotPatch) => void): () => void {
    this.listeners.add(listener)
    if (this.session) {
      listener(
        toSnapshotPatch(this.session.getSnapshot(), this.voiceConversationId, this.savedTurnCount)
      )
    }
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(snapshot: VoiceSessionSnapshot): void {
    const patch = toSnapshotPatch(snapshot, this.voiceConversationId, this.savedTurnCount)
    for (const listener of this.listeners) {
      listener(patch)
    }
  }

  async fetchConfig(): Promise<BareVoiceConfigResult> {
    const bridge = getElectronVoiceBridge()
    if (bridge?.invokeIde) {
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("voiceGetConfig")
        return {
          configured: Boolean(res?.["configured"]),
          source: parseKeySource(res?.["source"]),
          model:
            typeof res?.["model"] === "string" && res["model"].length > 0
              ? res["model"]
              : GEMINI_LIVE_DEFAULT_MODEL,
          voiceName:
            typeof res?.["voiceName"] === "string" && res["voiceName"].length > 0
              ? res["voiceName"]
              : GEMINI_LIVE_DEFAULT_VOICE,
          micPermission: parseMicPermission(res?.["micPermission"])
        }
      } catch {
        // fall through
      }
    }
    return {
      configured: Boolean(this.inMemoryWebKey),
      source: this.inMemoryWebKey ? "desktop_secret" : "none",
      model: GEMINI_LIVE_DEFAULT_MODEL,
      voiceName: GEMINI_LIVE_DEFAULT_VOICE,
      micPermission: "unknown"
    }
  }

  async saveApiKey(apiKey: string): Promise<BareVoiceConfigResult> {
    const trimmed = apiKey.trim()
    const bridge = getElectronVoiceBridge()
    if (bridge?.invokeIde) {
      const res = await bridge.invokeIde<Record<string, unknown>>("voiceSetApiKey", {
        apiKey: trimmed
      })
      return {
        configured: Boolean(res?.["configured"]),
        source: parseKeySource(res?.["source"]),
        model:
          typeof res?.["model"] === "string" && res["model"].length > 0
            ? res["model"]
            : GEMINI_LIVE_DEFAULT_MODEL,
        voiceName:
          typeof res?.["voiceName"] === "string" && res["voiceName"].length > 0
            ? res["voiceName"]
            : GEMINI_LIVE_DEFAULT_VOICE,
        micPermission: parseMicPermission(res?.["micPermission"])
      }
    }
    this.inMemoryWebKey = trimmed.length > 0 ? trimmed : null
    return this.fetchConfig()
  }

  async clearApiKey(): Promise<BareVoiceConfigResult> {
    const bridge = getElectronVoiceBridge()
    if (bridge?.invokeIde) {
      const res = await bridge.invokeIde<Record<string, unknown>>("voiceClearApiKey")
      return {
        configured: Boolean(res?.["configured"]),
        source: parseKeySource(res?.["source"]),
        model:
          typeof res?.["model"] === "string" && res["model"].length > 0
            ? res["model"]
            : GEMINI_LIVE_DEFAULT_MODEL,
        voiceName:
          typeof res?.["voiceName"] === "string" && res["voiceName"].length > 0
            ? res["voiceName"]
            : GEMINI_LIVE_DEFAULT_VOICE,
        micPermission: parseMicPermission(res?.["micPermission"])
      }
    }
    this.inMemoryWebKey = null
    return this.fetchConfig()
  }

  async connect(options: {
    readonly voiceName: string
    readonly thinkingLevel: VoiceThinkingLevel
    readonly preserveConversation?: boolean | undefined
  }): Promise<
    | { readonly ok: true; readonly config: BareVoiceConfigResult }
    | { readonly ok: false; readonly error: string; readonly config?: BareVoiceConfigResult }
  > {
    const gen = ++this.connectGen
    await this.disconnectInternal()
    if (!options.preserveConversation) {
      this.voiceConversationId = null
      this.savedTurnCount = 0
      this.savedFirstUserTurn = false
      this.lastDispatchedConversationId = null
      this.recentDispatchedConversations = []
    }

    const bridge = getElectronVoiceBridge()
    let authToken: string | undefined
    let apiKey: string | undefined
    let config: BareVoiceConfigResult = {
      configured: false,
      source: "none",
      model: GEMINI_LIVE_DEFAULT_MODEL,
      voiceName: options.voiceName,
      micPermission: "unknown"
    }

    if (bridge?.invokeIde) {
      const minted = await bridge.invokeIde<Record<string, unknown>>("voiceMintSessionToken", {
        requestMicPermission: true
      })
      config = {
        configured: minted?.["ok"] === true || Boolean(minted?.["configured"]),
        source: parseKeySource(minted?.["source"]),
        model:
          typeof minted?.["model"] === "string" && minted["model"].length > 0
            ? minted["model"]
            : GEMINI_LIVE_DEFAULT_MODEL,
        voiceName: options.voiceName,
        micPermission: parseMicPermission(minted?.["micPermission"])
      }
      if (minted?.["ok"] !== true || typeof minted["authToken"] !== "string") {
        return {
          ok: false,
          error:
            typeof minted?.["error"] === "string" && minted["error"].length > 0
              ? minted["error"]
              : "Could not mint Gemini Live session token.",
          config
        }
      }
      authToken = minted["authToken"]
    } else if (this.inMemoryWebKey) {
      apiKey = this.inMemoryWebKey
      config = {
        configured: true,
        source: "desktop_secret",
        model: GEMINI_LIVE_DEFAULT_MODEL,
        voiceName: options.voiceName,
        micPermission: "unknown"
      }
    } else {
      return {
        ok: false,
        error: "Enter a Gemini API key to connect directly to Sarah (Sulafat) in web preview.",
        config
      }
    }

    if (gen !== this.connectGen) {
      return { ok: true, config }
    }

    const hooks = this.hostHooks
    const contextInput: VoiceAccountContextInput | null = hooks
      ? { ...hooks.getContext(), voiceName: options.voiceName }
      : null
    const systemInstruction = contextInput
      ? buildVoiceSystemInstruction(contextInput)
      : SARAH_VOICE_CONFIG.systemInstruction

    const session = new GeminiLiveVoiceSession({
      config: {
        ...SARAH_VOICE_CONFIG,
        voiceName: options.voiceName,
        thinkingLevel: options.thinkingLevel,
        systemInstruction,
        tools: hooks ? VOICE_AGENT_TOOLS : undefined,
        enableGoogleSearch: true,
        enableSessionResumption: true
      },
      ...(hooks
        ? {
            onToolCall: async (call) => {
              const currentHooks = this.hostHooks ?? hooks
              const runtimeHooks = this.buildRuntimeHooks(currentHooks)
              const result = await executeVoiceToolCall(call, runtimeHooks)
              if (
                result.status !== "error" &&
                result.targetConversationId &&
                (call.name === "start_coding_chat" ||
                  call.name === "spawn_project_thread" ||
                  call.name === "message_project_coordinator")
              ) {
                const resTitle =
                  typeof result.result["title"] === "string" && result.result["title"].trim().length > 0
                    ? result.result["title"].trim()
                    : result.title ?? result.targetConversationId
                const resCwd =
                  typeof result.result["cwd"] === "string"
                    ? result.result["cwd"]
                    : currentHooks.getContext().cwd
                this.recordDispatchedConversation({
                  id: result.targetConversationId,
                  title: resTitle,
                  cwd: resCwd
                })
              }
              return result
            },
            onTurnCompleted: (turn) => {
              const currentHooks = this.hostHooks
              if (!currentHooks) return
              const hasUser = turn.userText.trim().length > 0
              const hasAssistant = turn.assistantText.trim().length > 0
              if (!hasUser && !hasAssistant && turn.actions.length === 0) return
              if (!this.voiceConversationId) {
                this.voiceConversationId = currentHooks.generateConversationId()
              }
              const convId = this.voiceConversationId
              const isFirst = hasUser && !this.savedFirstUserTurn
              if (isFirst) {
                this.savedFirstUserTurn = true
              }
              this.savedTurnCount += 1
              if (this.session === session) {
                this.emit(session.getSnapshot())
              }
              void currentHooks
                .saveVoiceTurn({
                  conversationId: convId,
                  turn,
                  isFirstMessage: isFirst
                })
                .catch(() => {})
            }
          }
        : {})
    })
    this.session = session
    this.sessionUnsub = session.subscribe((snap) => {
      if (this.session === session) {
        this.emit(snap)
      }
    })

    try {
      await session.connect(authToken ? { authToken } : { apiKey })
      return { ok: true, config }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        config
      }
    }
  }

  private async disconnectInternal(): Promise<void> {
    const prev = this.session
    this.session = null
    this.sessionUnsub?.()
    this.sessionUnsub = null
    if (prev) {
      await prev.disconnect()
    }
  }

  async disconnect(): Promise<void> {
    this.connectGen += 1
    await this.disconnectInternal()
  }

  setMuted(muted: boolean): void {
    this.session?.setMuted(muted)
  }

  sendText(text: string): boolean {
    return this.session?.sendText(text) ?? false
  }

  sendContextUpdate(text: string): boolean {
    return this.session?.sendContextUpdate(text) ?? false
  }

  interrupt(): void {
    this.session?.interrupt()
  }
}

export const bareVoiceRuntime = new BareVoiceRuntime()

export interface BareVoiceScreenCallbacks<Msg> {
  readonly onConnect: () => Msg
  readonly onDisconnect: () => Msg
  readonly onToggleMute: () => Msg
  readonly onInterrupt: () => Msg
  readonly onSelectVoice: (voiceName: string) => Msg
  readonly onSelectThinkingLevel: (level: VoiceThinkingLevel) => Msg
  readonly onChangePromptDraft: (value: string) => Msg
  readonly onSendPrompt: () => Msg
  readonly onQuickPrompt: (text: string) => Msg
  readonly onToggleKeyPanel: () => Msg
  readonly onChangeApiKeyDraft: (value: string) => Msg
  readonly onSaveApiKey: () => Msg
  readonly onClearApiKey: () => Msg
  readonly onOpenActionTarget: (target: {
    readonly view: string | null
    readonly projectId: string | null
    readonly conversationId: string | null
  }) => Msg
  readonly onOpenSavedConversation: (conversationId: string) => Msg
}

const DEMO_PROMPTS: ReadonlyArray<{ readonly label: string; readonly text: string }> = [
  { label: "What projects do I have?", text: "What projects do I have in my account right now?" },
  { label: "Check git status", text: "Check git status in my current local repository and summarize it." },
  { label: "Catch me up", text: "List my recent chats and catch me up on what I was working on." }
]

const THINKING_OPTIONS: ReadonlyArray<{ readonly value: VoiceThinkingLevel; readonly label: string }> = [
  { value: "MINIMAL", label: "Fast (Minimal)" },
  { value: "LOW", label: "Thinking · Low" },
  { value: "MEDIUM", label: "Thinking · Medium" },
  { value: "HIGH", label: "Thinking · High" }
]

function formatKeySourceLabel(source: VoiceKeySource): string | null {
  switch (source) {
    case "desktop_secret":
      return "Desktop Keychain"
    case "env":
      return "Env Key"
    case "opencode_auth":
      return "OpenCode Auth"
    default:
      return null
  }
}

function voiceStatusPresentation(voice: BareVoiceState): {
  readonly label: string
  readonly subtitle: string
  readonly orbState: string
  readonly badgeColor: "success" | "info" | "warning" | "danger" | "secondary"
} {
  if (voice.status === "connecting" || voice.status === "reconnecting") {
    return {
      label: "Connecting",
      subtitle: `Loading account context & opening Gemini 4 Live (${voice.voiceName})...`,
      orbState: "connecting",
      badgeColor: "info"
    }
  }
  if (voice.status === "error") {
    return {
      label: "Disconnected",
      subtitle: voice.error ?? "Connection interrupted — click Connect to retry.",
      orbState: "error",
      badgeColor: "danger"
    }
  }
  if (voice.status === "connected") {
    const runningActions = voice.actions.filter((a) => a.status === "running").length
    if (runningActions > 0) {
      return {
        label: `Working (${runningActions})`,
        subtitle: `Running ${runningActions} tool${runningActions === 1 ? "" : "s"} in parallel — keep talking anytime.`,
        orbState: "thinking",
        badgeColor: "info"
      }
    }
    if (voice.activity === "speaking") {
      return {
        label: "Speaking",
        subtitle: `${voice.voiceName} is speaking — talk anytime to barge in.`,
        orbState: "speaking",
        badgeColor: "success"
      }
    }
    if (voice.activity === "thinking") {
      return {
        label: "Thinking",
        subtitle: `Reasoning on ${voice.model}...`,
        orbState: "thinking",
        badgeColor: "info"
      }
    }
    if (voice.muted) {
      return {
        label: "Muted",
        subtitle: "Microphone muted — unmute or send a prompt below.",
        orbState: "idle",
        badgeColor: "warning"
      }
    }
    return {
      label: "Listening",
      subtitle: voice.micActive
        ? `Live with ${voice.voiceName} — talk about your projects or rattle off tasks.`
        : `Connected to ${voice.voiceName} — use the prompt bar below to talk.`,
      orbState: "listening",
      badgeColor: "success"
    }
  }
  return {
    label: "Ready",
    subtitle: `Start a live voice conversation with Sarah (${voice.voiceName}) on ${voice.model}.`,
    orbState: "idle",
    badgeColor: "secondary"
  }
}

export const renderBareVoiceMiniPill = <Msg>(
  h: Html.H<Msg>,
  voice: BareVoiceState,
  cb: {
    readonly onExpand: () => Msg
    readonly onToggleMute: () => Msg
    readonly onDisconnect: () => Msg
  }
) => {
  const pres = voiceStatusPresentation(voice)
  return h.div
    .key("bare-voice-mini-pill")
    .class("oa-voice-mini-pill")
    .attrs({
      "data-testid": "bare-voice-mini-pill",
      "data-voice-status": voice.status,
      "data-voice-activity": voice.activity
    })
    .children(
      Button(h, {
        size: "xs",
        variant: "ghost",
        color: "secondary",
        pill: true,
        className: "oa-voice-mini-pill-main",
        attrs: {
          "data-testid": "bare-voice-mini-expand",
          title: "Return to live Voice screen"
        },
        onClick: cb.onExpand,
        children: [
          h.span.class("oa-voice-mini-dot"),
          h.span(`Sarah (${voice.voiceName}) · ${pres.label}`)
        ]
      }),
      voice.status === "connected"
        ? Button(h, {
            size: "xs",
            variant: "ghost",
            color: voice.muted ? "warning" : "secondary",
            uniform: true,
            pill: true,
            attrs: {
              "data-testid": "bare-voice-mini-mute",
              "aria-label": voice.muted ? "Unmute microphone" : "Mute microphone",
              title: voice.muted ? "Unmute" : "Mute"
            },
            onClick: cb.onToggleMute,
            children: Icon(h, { name: voice.muted ? "mic-off" : "mic", size: 12 })
          })
        : null,
      Button(h, {
        size: "xs",
        variant: "ghost",
        color: "danger",
        uniform: true,
        pill: true,
        attrs: {
          "data-testid": "bare-voice-mini-end",
          "aria-label": "End voice session",
          title: "End voice"
        },
        onClick: cb.onDisconnect,
        children: Icon(h, { name: "stop", size: 11 })
      })
    )
}

export const renderBareVoiceScreen = <Msg>(
  h: Html.H<Msg>,
  voice: BareVoiceState,
  cb: BareVoiceScreenCallbacks<Msg>
) => {
  const pres = voiceStatusPresentation(voice)
  const activePreset =
    VOICE_PRESETS.find((v) => v.voiceName === voice.voiceName) ?? VOICE_PRESETS[0]!
  const keySourceLabel = formatKeySourceLabel(voice.keySource)
  const isConnected = voice.status === "connected"
  const isConnecting = voice.status === "connecting" || voice.status === "reconnecting"
  const energy = Math.max(voice.inputLevel, voice.outputLevel)
  const orbStyle = `--oa-voice-level: ${energy.toFixed(3)}; --oa-voice-in-level: ${voice.inputLevel.toFixed(3)}; --oa-voice-out-level: ${voice.outputLevel.toFixed(3)};`
  const showKeyPanel = voice.keyPanelOpen || (voice.configLoaded && !voice.configured)

  return h.section
    .key("bare-voice-screen")
    .class("oa-voice-screen")
    .attrs({
      "data-testid": "bare-voice-screen",
      "data-voice-status": voice.status,
      "data-voice-activity": voice.activity
    })
    .children(
      // Top identity & configuration strip
      h.div.class("oa-voice-topbar").children(
        h.div.class("oa-voice-identity").children(
          h.span.class("oa-voice-title").children(activePreset.name),
          Badge(h, {
            color: pres.badgeColor,
            variant: "soft",
            size: "sm",
            pill: true,
            attrs: { "data-testid": "bare-voice-status-badge" },
            children: pres.label
          }),
          Badge(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            pill: true,
            children: voice.model
          }),
          Badge(h, {
            color: "secondary",
            variant: "soft",
            size: "sm",
            pill: true,
            attrs: { "data-testid": "bare-voice-tools-badge" },
            children: `${VOICE_AGENT_TOOLS.length} tools + Search`
          }),
          voice.ttfaMs !== null
            ? Badge(h, {
                color: "info",
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-voice-ttfa-badge" },
                children: `${Math.round(voice.ttfaMs)} ms TTFA`
              })
            : null,
          keySourceLabel
            ? Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                pill: true,
                children: keySourceLabel
              })
            : null,
          voice.voiceConversationId && voice.savedTurnCount > 0
            ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                pill: true,
                attrs: {
                  "data-testid": "bare-voice-saved-chat-btn",
                  title: "Open this saved voice conversation in Chat"
                },
                onClick: () => cb.onOpenSavedConversation(voice.voiceConversationId!),
                children: [
                  Icon(h, { name: "message-square", size: 12 }),
                  h.span(`Saved (${voice.savedTurnCount})`)
                ]
              })
            : null
        ),
        h.div.class("oa-voice-selectors").children(
          Select(h, {
            key: "bare-voice-preset-select",
            props: {
              value: voice.voiceName,
              size: "xs",
              variant: "outline",
              ariaLabel: "Voice preset",
              testId: "bare-voice-preset-select",
              items: VOICE_PRESETS.map((preset) => ({
                value: preset.voiceName,
                label: `${preset.name} · ${preset.tone}`
              }))
            },
            onEmit: {
              Picked: ({ value }) => cb.onSelectVoice(value)
            }
          }),
          Select(h, {
            key: "bare-voice-thinking-select",
            props: {
              value: voice.thinkingLevel,
              size: "xs",
              variant: "outline",
              ariaLabel: "Thinking level",
              testId: "bare-voice-thinking-select",
              items: THINKING_OPTIONS.map((opt) => ({
                value: opt.value,
                label: opt.label
              }))
            },
            onEmit: {
              Picked: ({ value }) => {
                if (
                  value === "MINIMAL" ||
                  value === "LOW" ||
                  value === "MEDIUM" ||
                  value === "HIGH"
                ) {
                  return cb.onSelectThinkingLevel(value)
                }
                return undefined
              }
            }
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            attrs: { "data-testid": "bare-voice-key-toggle" },
            onClick: cb.onToggleKeyPanel,
            children: [Icon(h, { name: "key", size: 12 }), h.span("API Key")]
          })
        )
      ),

      // Optional API key card (shown only when unconfigured or explicitly toggled)
      showKeyPanel
        ? h.div.class("oa-voice-key-card").attrs({ "data-testid": "bare-voice-key-panel" }).children(
            h.div.class("oa-voice-key-header").children(
              h.span.class("oa-voice-key-title").children("Gemini Live API Key"),
              h.span.class("oa-voice-key-hint").children(
                "Stored encrypted in Desktop Keychain; Electron Main mints short-lived ephemeral tokens for the live WebSocket."
              )
            ),
            h.div.class("oa-voice-key-row").children(
              h.div.class("min-w-0 flex-1").children(
                Input(h, {
                  type: "password",
                  size: "sm",
                  value: voice.apiKeyDraft,
                  placeholder: "Paste Gemini API key (AIza...)",
                  ariaLabel: "Gemini API key",
                  testId: "bare-voice-apikey-input",
                  disabled: voice.keyBusy,
                  onInput: (value) => cb.onChangeApiKeyDraft(value),
                  onKeyDown: (ev) =>
                    ev.key === "Enter" && !ev.composing && voice.apiKeyDraft.trim().length > 0
                      ? cb.onSaveApiKey()
                      : undefined
                })
              ),
              Button(h, {
                size: "sm",
                color: "primary",
                loading: voice.keyBusy,
                disabled: voice.apiKeyDraft.trim().length === 0,
                attrs: { "data-testid": "bare-voice-apikey-save" },
                onClick: cb.onSaveApiKey,
                children: "Save & Connect"
              }),
              voice.keySource === "desktop_secret"
                ? Button(h, {
                    size: "sm",
                    variant: "outline",
                    color: "secondary",
                    disabled: voice.keyBusy,
                    attrs: { "data-testid": "bare-voice-apikey-clear" },
                    onClick: cb.onClearApiKey,
                    children: "Clear"
                  })
                : null
            )
          )
        : null,

      // Error or mic fallback notices
      voice.error
        ? h.div.class("oa-voice-banner").children(
            Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Voice connection error",
              description: voice.error
            })
          )
        : null,
      voice.micNotice && !voice.error
        ? h.div.class("oa-voice-banner").children(
            Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Microphone notice",
              description: voice.micNotice
            })
          )
        : null,

      // Center stage: reactive orb + live action cards + live transcript
      h.div.class("oa-voice-stage").children(
        h.div
          .class("oa-voice-orb-section")
          .attrs({ "data-voice-state": pres.orbState, style: orbStyle })
          .children(
            h.div.class("oa-voice-orb-wrap").children(
              h.div.class("oa-voice-orb-ring oa-voice-orb-ring-outer"),
              h.div.class("oa-voice-orb-ring oa-voice-orb-ring-inner"),
              h.div.class("oa-voice-orb").children(
                isConnecting
                  ? LoadingIndicator(h, { size: 22 })
                  : Icon(h, {
                      name: voice.muted
                        ? "mic-off"
                        : voice.activity === "speaking"
                          ? "volume-2"
                          : "radio",
                      size: 26
                    })
              )
            ),
            h.div.class("oa-voice-orb-caption").children(
              h.div.class("oa-voice-orb-heading").children(
                isConnected
                  ? activePreset.name
                  : isConnecting
                    ? `Connecting to ${voice.voiceName}...`
                    : `Talk to ${activePreset.name}`
              ),
              h.div.class("oa-voice-orb-subtitle").children(pres.subtitle)
            )
          ),

        // Live Action Cards rail (dispatched NON_BLOCKING tools & background tasks)
        voice.actions.length > 0
          ? h.div
              .class("oa-voice-actions")
              .attrs({ "data-testid": "bare-voice-actions" })
              .children(
                ...voice.actions.slice(0, 6).map((action) => {
                  const hasTarget = Boolean(
                    action.targetProjectId || action.targetConversationId || action.targetView
                  )
                  return h.div
                    .key(action.id)
                    .class("oa-voice-action-card")
                    .attrs({
                      "data-testid": `bare-voice-action-${action.id}`,
                      "data-status": action.status
                    })
                    .children(
                      h.span.class("oa-voice-action-icon").children(
                        action.status === "running"
                          ? LoadingIndicator(h, { size: 13 })
                          : Icon(h, {
                              name: action.status === "done" ? "check" : "x",
                              size: 13
                            })
                      ),
                      h.div.class("oa-voice-action-copy").children(
                        h.span.class("oa-voice-action-title").children(action.title),
                        h.span.class("oa-voice-action-summary").children(action.summary)
                      ),
                      hasTarget
                        ? Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            attrs: { "data-testid": `bare-voice-action-open-${action.id}` },
                            onClick: () =>
                              cb.onOpenActionTarget({
                                view: action.targetView,
                                projectId: action.targetProjectId,
                                conversationId: action.targetConversationId
                              }),
                            children: [
                              h.span("Open"),
                              Icon(h, { name: "arrow-right", size: 11 })
                            ]
                          })
                        : null
                    )
                })
              )
          : null,

        // Transcript log
        h.div
          .class("oa-voice-transcript")
          .attrs({ "data-testid": "bare-voice-transcript" })
          .children(
            voice.transcripts.length === 0
              ? h.div.class("oa-voice-transcript-empty").children(
                  h.div.class("oa-voice-transcript-empty-label").children(
                    isConnected
                      ? "Say what you want done across your projects, or try:"
                      : "Live conversation transcript will stream here and save to Recent chats."
                  ),
                  isConnected
                    ? h.div.class("oa-voice-chips").children(
                        ...DEMO_PROMPTS.map((item, idx) =>
                          Button(h, {
                            key: `demo-prompt-${idx}`,
                            size: "xs",
                            variant: "outline",
                            color: "secondary",
                            pill: true,
                            attrs: { "data-testid": `bare-voice-demo-chip-${idx}` },
                            onClick: () => cb.onQuickPrompt(item.text),
                            children: item.label
                          })
                        )
                      )
                    : null
                )
              : h.div.class("oa-voice-transcript-list").children(
                  ...voice.transcripts.map((entry) =>
                    h.div
                      .key(entry.id)
                      .class(`oa-voice-turn oa-voice-turn-${entry.role}`)
                      .attrs({
                        "data-role": entry.role,
                        "data-final": entry.final ? "true" : "false"
                      })
                      .children(
                        h.span.class("oa-voice-turn-speaker").children(
                          entry.role === "user"
                            ? "You"
                            : entry.role === "assistant"
                              ? activePreset.name
                              : "Session"
                        ),
                        h.p.class("oa-voice-turn-text").children(entry.text)
                      )
                  )
                )
          )
      ),

      // Bottom interactive control dock
      h.div.class("oa-voice-dock").children(
        h.div.class("oa-voice-dock-controls").children(
          isConnected
            ? Button(h, {
                size: "md",
                pill: true,
                variant: voice.muted ? "solid" : "outline",
                color: voice.muted ? "warning" : "secondary",
                attrs: { "data-testid": "bare-voice-mute-btn" },
                onClick: cb.onToggleMute,
                children: [
                  Icon(h, { name: voice.muted ? "mic-off" : "mic", size: 15 }),
                  h.span(voice.muted ? "Unmute" : "Mute")
                ]
              })
            : null,
          isConnected && voice.activity === "speaking"
            ? Button(h, {
                size: "md",
                pill: true,
                variant: "outline",
                color: "secondary",
                attrs: { "data-testid": "bare-voice-interrupt-btn" },
                onClick: cb.onInterrupt,
                children: [Icon(h, { name: "stop", size: 13 }), h.span("Interrupt")]
              })
            : null,
          isConnected || isConnecting
            ? Button(h, {
                size: "md",
                pill: true,
                color: "danger",
                variant: "solid",
                attrs: { "data-testid": "bare-voice-disconnect-btn" },
                onClick: cb.onDisconnect,
                children: [Icon(h, { name: "stop", size: 13 }), h.span("End voice")]
              })
            : Button(h, {
                size: "md",
                pill: true,
                color: "primary",
                variant: "solid",
                attrs: { "data-testid": "bare-voice-connect-btn" },
                onClick: cb.onConnect,
                children: [Icon(h, { name: "mic", size: 15 }), h.span(`Connect to ${voice.voiceName}`)]
              })
        ),
        h.div.class("oa-voice-dock-prompt").children(
          h.div.class("min-w-0 flex-1").children(
            Input(h, {
              size: "sm",
              pill: true,
              value: voice.promptDraft,
              placeholder: isConnected
                ? `Speak aloud or type a task for ${voice.voiceName}...`
                : `Connect to ${voice.voiceName} to start talking...`,
              ariaLabel: "Send a message to voice session",
              testId: "bare-voice-prompt-input",
              disabled: !isConnected,
              onInput: (value) => cb.onChangePromptDraft(value),
              onKeyDown: (ev) =>
                ev.key === "Enter" && !ev.composing && voice.promptDraft.trim().length > 0
                  ? cb.onSendPrompt()
                  : undefined
            })
          ),
          Button(h, {
            size: "sm",
            pill: true,
            color: "primary",
            disabled: !isConnected || voice.promptDraft.trim().length === 0,
            attrs: { "data-testid": "bare-voice-prompt-send" },
            onClick: cb.onSendPrompt,
            children: [Icon(h, { name: "arrow-up", size: 13 }), h.span("Send")]
          })
        )
      )
    )
}
