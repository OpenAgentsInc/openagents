import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  CompletedVoiceTurn,
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceSessionSnapshot,
  VoiceThinkingLevel,
  VoiceTranscriptEntry
} from "@openagentsinc/voice"
import { subscribeMobileEvents, type MobileBridgeEvent } from "./MobileBridge.ts"

interface NativeVoiceBridgeLike {
  readonly invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
}

interface NativeTurnActionPayload {
  readonly id?: string
  readonly toolName?: string
  readonly title?: string
  readonly summary?: string
  readonly status?: string
  readonly startedAtMs?: number
  readonly endedAtMs?: number | null
}

function parseVoiceStatus(raw: unknown, fallback: VoiceConnectionStatus): VoiceConnectionStatus {
  if (raw === "idle" || raw === "connecting" || raw === "connected" || raw === "error") {
    return raw
  }
  return fallback
}

function parseVoiceActivity(raw: unknown, fallback: VoiceActivityState): VoiceActivityState {
  if (raw === "idle" || raw === "listening" || raw === "thinking" || raw === "speaking") {
    return raw
  }
  return fallback
}

/**
 * Native iOS Psionic Sarah voice session.
 *
 * Swift (`SarahPsionicVoiceBridge.swift`) owns 16 kHz AVAudioEngine mic capture,
 * VAD, barge-in, Tailscale HTTPS / loopback HTTP calls to Mac Psionic Sarah,
 * and 24 kHz AVAudioPlayer playback. This session mirrors native events into the
 * shared `@effect/ui` voice bar and forwards user mute/interrupt/text commands.
 */
export class IosPsionicVoiceSession {
  private readonly bridge: NativeVoiceBridgeLike
  private readonly model: string
  private readonly thinkingLevel: VoiceThinkingLevel
  private voiceName: string
  private readonly onTurnCompleted: ((turn: CompletedVoiceTurn) => void) | undefined

  private readonly listeners = new Set<(snap: VoiceSessionSnapshot) => void>()
  private unsubMobile: (() => void) | null = null

  private status: VoiceConnectionStatus = "idle"
  private activity: VoiceActivityState = "idle"
  private muted = false
  private micActive = false
  private micNotice: string | null = null
  private inputLevel = 0
  private outputLevel = 0
  private ttfaMs: number | null = null
  private connectedAtMs: number | null = null
  private error: string | null = null
  private transcripts: Array<VoiceTranscriptEntry> = []
  private actions: Array<VoiceActionRecord> = []
  private disposed = false
  private turnSeq = 0

  constructor(options: {
    readonly bridge: NativeVoiceBridgeLike
    readonly model: string
    readonly voiceName: string
    readonly thinkingLevel: VoiceThinkingLevel
    readonly initialMicActive?: boolean | undefined
    readonly initialMicNotice?: string | null | undefined
    readonly onTurnCompleted?: ((turn: CompletedVoiceTurn) => void) | undefined
  }) {
    this.bridge = options.bridge
    this.model = options.model
    this.voiceName = options.voiceName
    this.thinkingLevel = options.thinkingLevel
    this.micActive = options.initialMicActive ?? true
    this.micNotice = options.initialMicNotice ?? null
    this.onTurnCompleted = options.onTurnCompleted
  }

  subscribe(listener: (snap: VoiceSessionSnapshot) => void): () => void {
    this.listeners.add(listener)
    listener(this.getSnapshot())
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot(): VoiceSessionSnapshot {
    return {
      status: this.status,
      activity: this.activity,
      model: this.model,
      voiceName: this.voiceName,
      thinkingLevel: this.thinkingLevel,
      muted: this.muted,
      micActive: this.micActive,
      micNotice: this.micNotice,
      inputLevel: this.inputLevel,
      outputLevel: this.outputLevel,
      ttfaMs: this.ttfaMs,
      connectedAtMs: this.connectedAtMs,
      resumptionHandle: null,
      error: this.error,
      transcripts: [...this.transcripts],
      actions: [...this.actions]
    }
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }

  async connect(): Promise<void> {
    this.disposed = false
    this.unsubMobile?.()
    this.unsubMobile = subscribeMobileEvents((ev) => this.handleMobileEvent(ev))
    this.status = "connected"
    this.activity = "listening"
    this.connectedAtMs = Date.now()
    this.error = null
    this.emit()
  }

  async disconnect(): Promise<void> {
    this.disposed = true
    this.unsubMobile?.()
    this.unsubMobile = null
    await this.bridge
      .invokeIde("voiceStopSession")
      .catch((err) => recordNonFatalError("ios-psionic-voice-stop", err))
    this.status = "idle"
    this.activity = "idle"
    this.micActive = false
    this.inputLevel = 0
    this.outputLevel = 0
    this.emit()
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (muted) this.inputLevel = 0
    this.emit()
    void this.bridge
      .invokeIde("voiceSetMuted", { muted })
      .catch((err) => recordNonFatalError("ios-psionic-voice-mute", err))
  }

  interrupt(): void {
    this.outputLevel = 0
    if (this.status === "connected") {
      this.activity = "listening"
    }
    this.emit()
    void this.bridge
      .invokeIde("voiceInterruptTurn")
      .catch((err) => recordNonFatalError("ios-psionic-voice-interrupt", err))
  }

  sendText(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || this.status !== "connected" || this.disposed) return false
    this.activity = "thinking"
    this.error = null
    this.emit()
    void this.bridge
      .invokeIde("voiceSendTextTurn", { text: trimmed, voicePreset: this.voiceName })
      .catch((err) => {
        recordNonFatalError("ios-psionic-voice-text", err)
        if (!this.disposed) {
          this.error = err instanceof Error ? err.message : String(err)
          this.activity = "listening"
          this.emit()
        }
      })
    return true
  }

  sendContextUpdate(_text: string): boolean {
    return this.status === "connected"
  }

  private handleMobileEvent(ev: MobileBridgeEvent): void {
    if (this.disposed) return
    const payload =
      typeof ev.payload === "object" && ev.payload !== null
        ? (ev.payload as Record<string, unknown>)
        : null
    if (!payload) return

    if (ev.topic === "voice.level" && payload["mode"] === "psionic_ios_native") {
      const inLvl = typeof payload["inputLevel"] === "number" ? payload["inputLevel"] : 0
      const outLvl = typeof payload["outputLevel"] === "number" ? payload["outputLevel"] : 0
      this.inputLevel = this.muted ? 0 : inLvl
      this.outputLevel = outLvl
      this.emit()
      return
    }

    if (ev.topic === "voice.stateChanged" && payload["mode"] === "psionic_ios_native") {
      this.status = parseVoiceStatus(payload["status"], this.status)
      this.activity = parseVoiceActivity(payload["activity"], this.activity)
      if (typeof payload["muted"] === "boolean") this.muted = payload["muted"]
      if (typeof payload["micActive"] === "boolean") this.micActive = payload["micActive"]
      if (typeof payload["micNotice"] === "string") {
        this.micNotice = payload["micNotice"]
      } else if (payload["micActive"] === true) {
        this.micNotice = null
      }
      if (typeof payload["voiceName"] === "string" && payload["voiceName"].length > 0) {
        this.voiceName = payload["voiceName"]
      }
      this.error =
        typeof payload["error"] === "string" && payload["error"].length > 0
          ? payload["error"]
          : null
      this.emit()
      return
    }

    if (ev.topic === "voice.sarahTurn") {
      this.handleTurnPayload(payload)
    }
  }

  private handleTurnPayload(payload: Record<string, unknown>): void {
    const seq = ++this.turnSeq
    const now = Date.now()
    const userText = typeof payload["userText"] === "string" ? payload["userText"].trim() : ""
    const reply = typeof payload["reply"] === "string" ? payload["reply"].trim() : ""
    if (typeof payload["ttfaMs"] === "number") {
      this.ttfaMs = payload["ttfaMs"]
    }
    if (typeof payload["ttsVoice"] === "string" && payload["ttsVoice"].length > 0) {
      this.voiceName = payload["ttsVoice"]
    }

    if (userText.length > 0) {
      this.transcripts = [
        ...this.transcripts.slice(-40),
        {
          id: `u_${now}_${seq}`,
          role: "user",
          text: userText,
          final: true,
          timestampMs: now
        }
      ]
    }

    const rawActions = Array.isArray(payload["actions"])
      ? (payload["actions"] as ReadonlyArray<NativeTurnActionPayload>)
      : []
    const mappedActions: Array<VoiceActionRecord> = rawActions.map((a, idx) => ({
      id: typeof a.id === "string" && a.id.length > 0 ? a.id : `act_${now}_${idx}`,
      toolName: typeof a.toolName === "string" ? a.toolName : "mac_tool",
      title: typeof a.title === "string" ? a.title : "Mac tool",
      summary: typeof a.summary === "string" ? a.summary : "",
      status: a.status === "error" ? "error" : a.status === "running" ? "running" : "done",
      startedAtMs: typeof a.startedAtMs === "number" ? a.startedAtMs : now,
      endedAtMs: typeof a.endedAtMs === "number" ? a.endedAtMs : now,
      targetConversationId: null,
      targetProjectId: null,
      targetView: null
    }))
    if (mappedActions.length > 0) {
      this.actions = [...this.actions.slice(-20), ...mappedActions]
    }

    if (reply.length > 0) {
      this.transcripts = [
        ...this.transcripts.slice(-40),
        {
          id: `a_${now}_${seq}`,
          role: "assistant",
          text: reply,
          final: true,
          timestampMs: now
        }
      ]
    }

    if (this.onTurnCompleted && (userText.length > 0 || reply.length > 0 || mappedActions.length > 0)) {
      this.onTurnCompleted({
        userText,
        assistantText: reply,
        actions: mappedActions
      })
    }

    this.emit()
  }
}
