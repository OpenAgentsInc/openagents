import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Context, Effect, Layer, Schema } from "effect"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  GeminiLiveVoiceSession,
  SARAH_VOICE_CONFIG,
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceKeySource,
  VoiceThinkingLevel,
  VoiceTranscriptEntry,
  type CompletedVoiceTurn,
  type VoiceSessionSnapshot
} from "@openagentsinc/voice"
import {
  VOICE_AGENT_TOOLS,
  buildVoiceSystemInstruction,
  executeVoiceToolCall,
  readStoredVoicePrefs,
  type VoiceAccountContextInput,
  type VoiceAccountConversationSummary,
  type VoiceToolHostDeps
} from "./AppVoiceTools.ts"
import { PsionicDesktopVoiceSession } from "./PsionicDesktopVoiceSession.ts"
import { IosPsionicVoiceSession } from "./IosPsionicVoiceSession.ts"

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
  const win = window as unknown as {
    electron?: ElectronVoiceBridge
    __oaIdeBridge?: ElectronVoiceBridge
  }
  if (win.electron && typeof win.electron.invokeIde === "function") {
    return win.electron
  }
  if (win.__oaIdeBridge && typeof win.__oaIdeBridge.invokeIde === "function") {
    return win.__oaIdeBridge
  }
  return null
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
  private session: GeminiLiveVoiceSession | PsionicDesktopVoiceSession | IosPsionicVoiceSession | null = null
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

  getStatus(): VoiceConnectionStatus {
    return this.session?.getSnapshot().status ?? "idle"
  }

  isPsionicSession(): boolean {
    return (
      this.session instanceof PsionicDesktopVoiceSession ||
      this.session instanceof IosPsionicVoiceSession
    )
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
    let isPsionicLocal = false
    let isPsionicIosNative = false
    let iosInitialMicActive: boolean | undefined
    let iosInitialMicNotice: string | null = null
    let config: AppVoiceConfigResult = {
      configured: false,
      source: "none",
      model: GEMINI_LIVE_DEFAULT_MODEL,
      voiceName: options.voiceName,
      micPermission: "unknown"
    }

    if (bridge?.invokeIde) {
      const minted = await bridge.invokeIde<Record<string, unknown>>("voiceMintSessionToken", {
        requestMicPermission: true,
        preserveConversation: options.preserveConversation === true
      })
      isPsionicLocal = minted?.["mode"] === "psionic_local"
      isPsionicIosNative = minted?.["mode"] === "psionic_ios_native"
      const isPsionicAny = isPsionicLocal || isPsionicIosNative
      if (isPsionicIosNative) {
        iosInitialMicActive =
          typeof minted?.["micActive"] === "boolean" ? minted["micActive"] : true
        iosInitialMicNotice =
          typeof minted?.["micNotice"] === "string" ? minted["micNotice"] : null
      }
      config = {
        configured: minted?.["ok"] === true || Boolean(minted?.["configured"]),
        source: parseKeySource(minted?.["source"]),
        model:
          typeof minted?.["model"] === "string" && minted["model"].length > 0
            ? minted["model"]
            : GEMINI_LIVE_DEFAULT_MODEL,
        voiceName:
          isPsionicAny && typeof minted?.["voiceName"] === "string" && minted["voiceName"].length > 0
            ? minted["voiceName"]
            : options.voiceName,
        micPermission: parseMicPermission(minted?.["micPermission"])
      }
      if (minted?.["ok"] !== true || (!isPsionicAny && typeof minted["authToken"] !== "string")) {
        return {
          ok: false,
          error:
            typeof minted?.["error"] === "string" && minted["error"].length > 0
              ? minted["error"]
              : "Could not start voice session.",
          config
        }
      }
      if (typeof minted["authToken"] === "string") {
        authToken = minted["authToken"]
      }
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

    if ((isPsionicLocal || isPsionicIosNative) && bridge?.invokeIde) {
      const hooks = this.hostHooks
      const handleTurnCompleted = hooks
        ? (turn: CompletedVoiceTurn) => {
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
            if (isFirst) this.savedFirstUserTurn = true
            this.savedTurnCount += 1
            if (this.session === psionicSession) {
              this.emit(psionicSession.getSnapshot())
            }
            void currentHooks
              .saveVoiceTurn({
                conversationId: convId,
                turn,
                isFirstMessage: isFirst
              })
              .catch((err) => recordNonFatalError("psionic-voice-save-turn", err))
          }
        : undefined
      const psionicSession = isPsionicIosNative
        ? new IosPsionicVoiceSession({
            bridge: { invokeIde: bridge.invokeIde },
            model: config.model,
            voiceName: config.voiceName,
            thinkingLevel: options.thinkingLevel,
            initialMicActive: iosInitialMicActive,
            initialMicNotice: iosInitialMicNotice,
            ...(handleTurnCompleted ? { onTurnCompleted: handleTurnCompleted } : {})
          })
        : new PsionicDesktopVoiceSession({
            bridge: { invokeIde: bridge.invokeIde },
            model: config.model,
            voiceName: config.voiceName,
            thinkingLevel: options.thinkingLevel,
            ...(handleTurnCompleted ? { onTurnCompleted: handleTurnCompleted } : {})
          })
      this.session = psionicSession
      let awaitingConnecting = true
      this.sessionUnsub = psionicSession.subscribe((snap) => {
        if (awaitingConnecting && snap.status === "idle") return
        if (snap.status !== "idle") awaitingConnecting = false
        if (this.session === psionicSession) {
          this.emit(snap)
        }
      })
      try {
        await psionicSession.connect()
        awaitingConnecting = false
        return { ok: true, config }
      } catch (err) {
        awaitingConnecting = false
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          config
        }
      }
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
    let awaitingConnecting = true
    this.sessionUnsub = session.subscribe((snap) => {
      if (awaitingConnecting && snap.status === "idle") return
      if (snap.status !== "idle") awaitingConnecting = false
      if (this.session === session) {
        this.emit(snap)
      }
    })

    try {
      await session.connect(authToken ? { authToken } : { apiKey })
      awaitingConnecting = false
      return { ok: true, config }
    } catch (err) {
      awaitingConnecting = false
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
