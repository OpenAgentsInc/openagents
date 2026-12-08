import type { Html } from "effect/ui/html"
import { Context, Effect, Layer, Schema } from "effect"
import {
  formatVoiceDisplayName,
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
import { Advanced, GlyphTile, InlinePair, Row, RowList, type PresenceOrbState } from "@openagentsinc/ui"
import { Alert } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { Input } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import {
  LiveVoiceTranscript,
  VoiceActionRail,
  VoicePanel,
  VoiceStage
} from "@openagentsinc/ui/voice"
import {
  VOICE_AGENT_TOOLS,
  buildVoiceSystemInstruction,
  executeVoiceToolCall,
  readStoredVoicePrefs,
  type VoiceAccountContextInput,
  type VoiceAccountConversationSummary,
  type VoiceToolHostDeps
} from "../services/AppVoiceTools.ts"

export const AppVoiceState = Schema.Struct({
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
  moreOpen: Schema.Boolean,
  keyPanelOpen: Schema.Boolean,
  apiKeyDraft: Schema.String,
  keyBusy: Schema.Boolean
})
export type AppVoiceState = typeof AppVoiceState.Type

export function makeInitialAppVoiceState(): AppVoiceState {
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
    moreOpen: false,
    keyPanelOpen: false,
    apiKeyDraft: "",
    keyBusy: false
  }
}

export const INITIAL_APP_VOICE_STATE: AppVoiceState = makeInitialAppVoiceState()

export interface AppVoiceConfigResult {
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
  if (
    raw === "desktop_secret" ||
    raw === "env" ||
    raw === "opencode_auth" ||
    raw === "hosted_broker" ||
    raw === "ai_gateway"
  ) {
    return raw
  }
  return "none"
}

function parseMicPermission(raw: unknown): AppVoiceConfigResult["micPermission"] {
  if (raw === "granted" || raw === "denied" || raw === "not-determined") return raw
  return "unknown"
}

export interface AppVoiceSnapshotPatch {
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

export interface AppVoiceHostHooks extends VoiceToolHostDeps {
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
): AppVoiceSnapshotPatch {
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

class AppVoiceRuntime {
  private session: GeminiLiveVoiceSession | null = null
  private sessionUnsub: (() => void) | null = null
  private hostHooks: AppVoiceHostHooks | null = null
  private readonly listeners = new Set<(snapshot: AppVoiceSnapshotPatch) => void>()
  private connectGen = 0
  private inMemoryWebKey: string | null = null
  private voiceConversationId: string | null = null
  private savedTurnCount = 0
  private savedFirstUserTurn = false
  private lastDispatchedConversationId: string | null = null
  private recentDispatchedConversations: Array<VoiceAccountConversationSummary> = []

  setHostHooks(hooks: AppVoiceHostHooks | null): void {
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

  private buildRuntimeHooks(base: AppVoiceHostHooks): AppVoiceHostHooks {
    return {
      ...base,
      getContext: () => ({
        ...base.getContext(),
        lastDispatchedConversationId: this.lastDispatchedConversationId,
        recentDispatchedConversations: [...this.recentDispatchedConversations]
      })
    }
  }

  subscribe(listener: (snapshot: AppVoiceSnapshotPatch) => void): () => void {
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

  async fetchConfig(): Promise<AppVoiceConfigResult> {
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

  async saveApiKey(apiKey: string): Promise<AppVoiceConfigResult> {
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

  async clearApiKey(): Promise<AppVoiceConfigResult> {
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
    | { readonly ok: true; readonly config: AppVoiceConfigResult }
    | { readonly ok: false; readonly error: string; readonly config?: AppVoiceConfigResult }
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
    let config: AppVoiceConfigResult = {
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
        error: "Enter a Gemini API key to connect.",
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

export const bareVoiceRuntime = new AppVoiceRuntime()

export class AppVoiceRuntimeService extends Context.Service<
  AppVoiceRuntimeService,
  AppVoiceRuntime
>()("@openagentsinc/web/AppVoiceRuntimeService") {}

export const makeAppVoiceRuntimeLayer = (
  runtime?: AppVoiceRuntime
): Layer.Layer<AppVoiceRuntimeService> =>
  Layer.effect(
    AppVoiceRuntimeService,
    Effect.acquireRelease(
      Effect.sync(() => runtime ?? new AppVoiceRuntime()),
      (rt) =>
        Effect.tryPromise({
          try: () => rt.disconnect(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )

export interface AppVoiceScreenCallbacks<Msg> {
  readonly onConnect: () => Msg
  readonly onDisconnect: () => Msg
  readonly onToggleMute: () => Msg
  readonly onInterrupt: () => Msg
  readonly onSelectVoice: (voiceName: string) => Msg
  readonly onSelectThinkingLevel: (level: VoiceThinkingLevel) => Msg
  readonly onChangePromptDraft: (value: string) => Msg
  readonly onSendPrompt: () => Msg
  readonly onQuickPrompt: (text: string) => Msg
  readonly onToggleMore: () => Msg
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
  { value: "MINIMAL", label: "Fast" },
  { value: "LOW", label: "Low" },
  { value: "MEDIUM", label: "Medium" },
  { value: "HIGH", label: "High" }
]

function formatKeySourceLabel(source: VoiceKeySource): string | null {
  switch (source) {
    case "desktop_secret":
      return "Desktop Keychain"
    case "env":
      return "Env Key"
    case "opencode_auth":
      return "OpenCode Auth"
    case "hosted_broker":
      return "Hosted Broker"
    default:
      return null
  }
}

/**
 * The voice state as the orb shows it and as a screen reader hears it. The
 * screen shows no words: the label is announced, and the mini pill reads it.
 */
export function voiceStatusPresentation(voice: AppVoiceState): {
  readonly label: string
  readonly orbState: PresenceOrbState
  readonly level: number
} {
  if (voice.status === "connecting" || voice.status === "reconnecting") {
    return { label: "Connecting", orbState: "thinking", level: 0 }
  }
  if (voice.status === "error") {
    return { label: "Disconnected", orbState: "muted", level: 0 }
  }
  if (voice.status === "connected") {
    if (voice.actions.some((a) => a.status === "running")) {
      return { label: "Working", orbState: "thinking", level: 0 }
    }
    if (voice.activity === "speaking") {
      return { label: "Speaking", orbState: "speaking", level: voice.outputLevel }
    }
    if (voice.activity === "thinking") {
      return { label: "Thinking", orbState: "thinking", level: 0 }
    }
    if (voice.muted) {
      return { label: "Muted", orbState: "muted", level: 0 }
    }
    return { label: "Listening", orbState: "listening", level: voice.inputLevel }
  }
  return { label: "Ready", orbState: "idle", level: 0 }
}

export const renderAppVoiceMiniPill = <Msg>(
  h: Html.H<Msg>,
  voice: AppVoiceState,
  cb: {
    readonly onExpand: () => Msg
    readonly onToggleMute: () => Msg
    readonly onDisconnect: () => Msg
  }
) => {
  const pres = voiceStatusPresentation(voice)
  return h.div
    .key("app-voice-mini-pill")
    .class("oa-voice-mini-pill")
    .attrs({
      "data-testid": "app-voice-mini-pill",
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
          "data-testid": "app-voice-mini-expand",
          title: "Return to live Voice screen"
        },
        onClick: cb.onExpand,
        children: [
          h.span.class("oa-voice-mini-dot"),
          h.span(`${formatVoiceDisplayName(voice.voiceName)} · ${pres.label}`)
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
              "data-testid": "app-voice-mini-mute",
              "aria-label": voice.muted ? "Unmute microphone" : "Mute microphone",
              title: voice.muted ? "Unmute" : "Mute"
            },
            onClick: cb.onToggleMute,
            children: Icon(h, { name: voice.muted ? "mic-off" : "mic", size: 14 })
          })
        : null,
      Button(h, {
        size: "xs",
        variant: "ghost",
        color: "danger",
        uniform: true,
        pill: true,
        attrs: {
          "data-testid": "app-voice-mini-end",
          "aria-label": "End voice session",
          title: "End voice"
        },
        onClick: cb.onDisconnect,
        children: Icon(h, { name: "stop", size: 14 })
      })
    )
}

export const renderAppVoiceScreen = <Msg>(
  h: Html.H<Msg>,
  voice: AppVoiceState,
  cb: AppVoiceScreenCallbacks<Msg>
) => {
  const pres = voiceStatusPresentation(voice)
  const activePreset =
    VOICE_PRESETS.find((v) => v.voiceName === voice.voiceName) ?? VOICE_PRESETS[0]!
  const keySourceLabel = formatKeySourceLabel(voice.keySource)
  const isConnected = voice.status === "connected"
  const isConnecting = voice.status === "connecting" || voice.status === "reconnecting"
  const canSend = isConnected && voice.promptDraft.trim().length > 0

  // One line under the orb, and only when something is wrong.
  const notice = voice.error
    ? Alert(h, {
        color: "danger",
        description: voice.error,
        attrs: { "data-testid": "app-voice-error" }
      })
    : voice.micNotice
      ? Alert(h, {
          color: "warning",
          description: voice.micNotice,
          attrs: { "data-testid": "app-voice-mic-notice" }
        })
      : undefined

  const panel = VoicePanel(h, {
    onClose: cb.onToggleMore(),
    testId: "app-voice-panel",
    children: [
      RowList(h, {
        label: "Voice options",
        dividers: true,
        children: [
          Row(h, {
            key: "voice",
            label: "Voice",
            size: "settings",
            control: Select(h, {
              key: "app-voice-preset-select",
              props: {
                value: voice.voiceName,
                size: "xs",
                variant: "outline",
                ariaLabel: "Voice preset",
                testId: "app-voice-preset-select",
                items: VOICE_PRESETS.map((preset) => ({
                  value: preset.voiceName,
                  label: `${preset.name} · ${preset.tone}`
                }))
              },
              onEmit: {
                Picked: ({ value }) => cb.onSelectVoice(value)
              }
            })
          }),
          Row(h, {
            key: "thinking",
            label: "Thinking",
            size: "settings",
            control: Select(h, {
              key: "app-voice-thinking-select",
              props: {
                value: voice.thinkingLevel,
                size: "xs",
                variant: "outline",
                ariaLabel: "Thinking level",
                testId: "app-voice-thinking-select",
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
            })
          }),
          voice.voiceConversationId && voice.savedTurnCount > 0
            ? Row(h, {
                key: "saved",
                label: "Saved chat",
                size: "settings",
                control: Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  attrs: { "data-testid": "app-voice-saved-chat-btn" },
                  onClick: () => cb.onOpenSavedConversation(voice.voiceConversationId!),
                  children: "Open"
                })
              })
            : null,
          isConnected || isConnecting
            ? Row(h, {
                key: "session",
                pair: { primary: activePreset.name, muted: pres.label },
                size: "settings",
                control: h.span.class("oa-voice-panel-session").children(
                  isConnected && voice.activity === "speaking"
                    ? Button(h, {
                        size: "xs",
                        variant: "ghost",
                        color: "secondary",
                        attrs: { "data-testid": "app-voice-interrupt-btn" },
                        onClick: cb.onInterrupt,
                        children: "Interrupt"
                      })
                    : null,
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    attrs: { "data-testid": "app-voice-disconnect-btn" },
                    onClick: cb.onDisconnect,
                    children: "End"
                  })
                )
              })
            : null
        ]
      }),
      VoiceActionRail(h, {
        actions: voice.actions,
        maxVisible: 6,
        testIdPrefix: "app-voice",
        onOpenTarget: (target) => cb.onOpenActionTarget(target)
      }),
      LiveVoiceTranscript(h, {
        transcripts: voice.transcripts,
        assistantSpeakerName: activePreset.name,
        emptyLabel: "No transcript",
        showQuickChips: isConnected,
        quickChips: DEMO_PROMPTS,
        testIdPrefix: "app-voice",
        onQuickPrompt: (text) => cb.onQuickPrompt(text)
      }),
      isConnected
        ? h.div.class("oa-voice-panel-prompt").children(
            h.div.class("min-w-0 flex-1").children(
              Input(h, {
                size: "sm",
                value: voice.promptDraft,
                placeholder: "Ask anything",
                ariaLabel: `Send a message to ${activePreset.name}`,
                testId: "app-voice-prompt-input",
                onInput: (value) => cb.onChangePromptDraft(value),
                onKeyDown: (ev) =>
                  ev.key === "Enter" && !ev.composing && canSend ? cb.onSendPrompt() : undefined
              })
            ),
            GlyphTile(h, {
              icon: "arrow-up",
              label: "Send",
              activeAs: "current",
              disabled: !canSend,
              onPress: cb.onSendPrompt(),
              testId: "app-voice-prompt-send"
            })
          )
        : null,
      Advanced(h, {
        key: "app-voice-advanced",
        open: voice.keyPanelOpen,
        onOpenChange: (open) => (open !== voice.keyPanelOpen ? cb.onToggleKeyPanel() : undefined),
        testId: "app-voice-key-panel",
        children: h.div.class("oa-voice-panel-advanced").children(
          h.div.class("oa-voice-panel-prompt").children(
            h.div.class("min-w-0 flex-1").children(
              Input(h, {
                type: "password",
                size: "sm",
                value: voice.apiKeyDraft,
                placeholder: "Gemini API key",
                ariaLabel: "Gemini API key",
                testId: "app-voice-apikey-input",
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
              variant: "outline",
              color: "secondary",
              loading: voice.keyBusy,
              disabled: voice.apiKeyDraft.trim().length === 0,
              attrs: { "data-testid": "app-voice-apikey-save" },
              onClick: cb.onSaveApiKey,
              children: "Save"
            }),
            voice.keySource === "desktop_secret"
              ? Button(h, {
                  size: "sm",
                  variant: "ghost",
                  color: "secondary",
                  disabled: voice.keyBusy,
                  attrs: { "data-testid": "app-voice-apikey-clear" },
                  onClick: cb.onClearApiKey,
                  children: "Clear"
                })
              : null
          ),
          InlinePair(h, { primary: "Model", muted: voice.model }),
          keySourceLabel ? InlinePair(h, { primary: "Key", muted: keySourceLabel }) : null,
          voice.ttfaMs !== null
            ? InlinePair(h, {
                primary: "First reply",
                muted: `${Math.round(voice.ttfaMs)} ms`,
                testId: "app-voice-ttfa-badge"
              })
            : null
        )
      })
    ]
  })

  return VoiceStage(h, {
    key: "app-voice-screen",
    state: pres.orbState,
    level: pres.level,
    stateLabel: pres.label,
    moreOpen: voice.moreOpen,
    onToggleMore: cb.onToggleMore(),
    voiceTile: isConnected
      ? {
          icon: voice.muted ? "mic-off" : "audio-lines",
          label: voice.muted ? "Unmute" : "Mute",
          onPress: cb.onToggleMute(),
          testId: "app-voice-mute-btn"
        }
      : {
          icon: "audio-lines",
          label: "Start voice",
          disabled: isConnecting,
          onPress: cb.onConnect(),
          testId: "app-voice-connect-btn"
        },
    notice,
    panel,
    testIdPrefix: "app-voice",
    attrs: {
      "data-voice-status": voice.status,
      "data-voice-activity": voice.activity
    }
  })
}
