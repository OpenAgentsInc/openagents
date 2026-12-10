import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  BrowserAudioInput,
  BrowserAudioOutput,
  encodePcm16ChunksToWavBytes,
  type CompletedVoiceTurn,
  type VoiceActionRecord,
  type VoiceActivityState,
  type VoiceConnectionStatus,
  type VoiceSessionSnapshot,
  type VoiceThinkingLevel,
  type VoiceTranscriptEntry
} from "@openagentsinc/voice"

interface ElectronVoiceBridgeLike {
  readonly invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
}

interface MainTurnResult {
  readonly ok?: boolean
  readonly error?: string
  readonly userText?: string
  readonly reply?: string
  readonly actions?: ReadonlyArray<{
    readonly id: string
    readonly toolName: string
    readonly title: string
    readonly summary: string
    readonly status: "running" | "done" | "error"
    readonly startedAtMs: number
    readonly endedAtMs: number | null
    readonly targetView: string | null
  }>
  readonly audioPcm24kBase64?: string | null
  readonly sampleRateHz?: number
  readonly ttfaMs?: number | null
  readonly ttsVoice?: string
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

/**
 * Local zero-Python Psionic Sarah voice session for OpenAgents Desktop.
 *
 * Captures 16 kHz mono PCM via BrowserAudioInput with RMS VAD + auto barge-in,
 * sends completed utterances to Electron Main (`voiceSendAudioTurn` / `voiceSendTextTurn`),
 * executes Desktop environment tools on Qwen4-35B-A3B, and plays gapless 24 kHz PCM16
 * audio via BrowserAudioOutput (Kokoro-82M 256d / psionic-csm-serve / Orpheus-3B).
 */
export class PsionicDesktopVoiceSession {
  private readonly bridge: ElectronVoiceBridgeLike
  private readonly model: string
  private readonly thinkingLevel: VoiceThinkingLevel
  private voiceName: string
  private readonly onTurnCompleted: ((turn: CompletedVoiceTurn) => void) | undefined

  private readonly listeners = new Set<(snap: VoiceSessionSnapshot) => void>()
  private input: BrowserAudioInput | null = null
  private output: BrowserAudioOutput | null = null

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

  // Hands-free VAD state (~100ms chunks from BrowserAudioInput)
  private readonly preRoll: Array<string> = []
  private speechChunks: Array<string> = []
  private inSpeech = false
  private silentChunkCount = 0
  private bargeInLoudCount = 0
  private busy = false
  private disposed = false
  private turnSeq = 0

  constructor(options: {
    readonly bridge: ElectronVoiceBridgeLike
    readonly model: string
    readonly voiceName: string
    readonly thinkingLevel: VoiceThinkingLevel
    readonly onTurnCompleted?: ((turn: CompletedVoiceTurn) => void) | undefined
  }) {
    this.bridge = options.bridge
    this.model = options.model
    this.voiceName = options.voiceName
    this.thinkingLevel = options.thinkingLevel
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
    this.status = "connecting"
    this.activity = "idle"
    this.error = null
    this.emit()

    this.output = new BrowserAudioOutput({
      onStateChange: (playing, level) => {
        if (this.disposed) return
        this.outputLevel = playing ? level : 0
        if (playing) {
          this.activity = "speaking"
        } else if (!this.busy && this.status === "connected") {
          this.activity = "listening"
        }
        this.emit()
      }
    })

    this.input = new BrowserAudioInput({ targetSampleRate: 16_000, chunkMs: 100 })
    try {
      await this.input.start({
        onLevel: (level) => {
          if (this.disposed) return
          this.inputLevel = this.muted ? 0 : level
          this.emit()
        },
        onChunk: (pcm16Base64, rmsLevel) => {
          this.handleMicChunk(pcm16Base64, rmsLevel)
        }
      })
      this.micActive = true
      this.micNotice = null
    } catch (err) {
      this.micActive = false
      this.micNotice =
        err instanceof Error ? err.message : "Microphone unavailable — type to talk to Sarah."
    }

    this.status = "connected"
    this.activity = "listening"
    this.connectedAtMs = Date.now()
    this.emit()
  }

  async disconnect(): Promise<void> {
    this.disposed = true
    this.busy = false
    this.inSpeech = false
    this.speechChunks = []
    this.preRoll.length = 0
    void this.bridge.invokeIde("voiceInterruptTurn").catch((err) => recordNonFatalError("psionic-voice-interrupt", err))
    if (this.input) {
      await this.input.stop().catch((err) => recordNonFatalError("psionic-voice-input-stop", err))
      this.input = null
    }
    if (this.output) {
      await this.output.close().catch((err) => recordNonFatalError("psionic-voice-output-close", err))
      this.output = null
    }
    this.status = "idle"
    this.activity = "idle"
    this.micActive = false
    this.inputLevel = 0
    this.outputLevel = 0
    this.emit()
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    this.input?.setMuted(muted)
    if (muted) {
      this.inputLevel = 0
      if (this.inSpeech && this.speechChunks.length >= 4 && !this.busy) {
        this.flushUtterance()
      } else {
        this.inSpeech = false
        this.speechChunks = []
      }
    }
    this.emit()
  }

  interrupt(): void {
    this.output?.flush()
    void this.bridge.invokeIde("voiceInterruptTurn").catch((err) => recordNonFatalError("psionic-voice-interrupt", err))
    this.busy = false
    this.inSpeech = false
    this.speechChunks = []
    this.outputLevel = 0
    if (this.status === "connected") {
      this.activity = "listening"
    }
    this.emit()
  }

  sendText(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || this.status !== "connected" || this.disposed) return false
    this.output?.flush()
    void this.runTurn({ text: trimmed })
    return true
  }

  sendContextUpdate(_text: string): boolean {
    return this.status === "connected"
  }

  private handleMicChunk(pcm16Base64: string, rmsLevel: number): void {
    if (this.disposed || this.muted || this.status !== "connected") return

    // Auto barge-in when user speaks clearly over Sarah's playback
    if (this.activity === "speaking") {
      if (rmsLevel >= 0.05) {
        this.bargeInLoudCount += 1
        if (this.bargeInLoudCount >= 2) {
          this.bargeInLoudCount = 0
          this.output?.flush()
          void this.bridge.invokeIde("voiceInterruptTurn").catch((err) => recordNonFatalError("psionic-voice-bargein", err))
          this.activity = "listening"
          this.inSpeech = true
          this.silentChunkCount = 0
          this.speechChunks = [...this.preRoll, pcm16Base64]
          this.emit()
        }
      } else {
        this.bargeInLoudCount = 0
      }
      return
    }

    if (this.busy) return

    // Maintain 300ms pre-roll ring buffer
    this.preRoll.push(pcm16Base64)
    if (this.preRoll.length > 3) this.preRoll.shift()

    const SPEECH_START_RMS = 0.018
    const SPEECH_CONT_RMS = 0.013
    const SILENCE_CHUNKS_END = 9 // ~900ms silence ends utterance
    const MAX_UTTERANCE_CHUNKS = 200 // ~20s cap

    if (!this.inSpeech) {
      if (rmsLevel >= SPEECH_START_RMS) {
        this.inSpeech = true
        this.silentChunkCount = 0
        this.speechChunks = [...this.preRoll]
      }
      return
    }

    this.speechChunks.push(pcm16Base64)
    if (rmsLevel < SPEECH_CONT_RMS) {
      this.silentChunkCount += 1
    } else {
      this.silentChunkCount = 0
    }

    if (this.silentChunkCount >= SILENCE_CHUNKS_END || this.speechChunks.length >= MAX_UTTERANCE_CHUNKS) {
      this.flushUtterance()
    }
  }

  private flushUtterance(): void {
    const chunks = this.speechChunks
    this.inSpeech = false
    this.silentChunkCount = 0
    this.speechChunks = []
    if (chunks.length < 4) return
    const { wavBytes } = encodePcm16ChunksToWavBytes(chunks, 16_000)
    void this.runTurn({ audioWavBase64: bytesToBase64(wavBytes) })
  }

  private async runTurn(payload: { audioWavBase64?: string; text?: string }): Promise<void> {
    if (this.disposed) return
    const seq = ++this.turnSeq
    this.busy = true
    this.activity = "thinking"
    this.error = null
    if (payload.text) {
      this.transcripts = [
        ...this.transcripts.slice(-40),
        {
          id: `u_${Date.now()}_${seq}`,
          role: "user",
          text: payload.text,
          final: true,
          timestampMs: Date.now()
        }
      ]
    }
    this.emit()

    try {
      const method = payload.audioWavBase64 ? "voiceSendAudioTurn" : "voiceSendTextTurn"
      const res = await this.bridge.invokeIde<MainTurnResult>(method, {
        ...(payload.audioWavBase64 ? { audioWavBase64: payload.audioWavBase64 } : {}),
        ...(payload.text ? { text: payload.text } : {}),
        voicePreset: this.voiceName
      })

      if (this.disposed || seq !== this.turnSeq) return

      if (!res?.ok) {
        this.error = res?.error || "Local Psionic Sarah turn failed."
        this.activity = "listening"
        this.busy = false
        this.emit()
        return
      }

      const userText = String(res.userText ?? payload.text ?? "").trim()
      const replyText = String(res.reply ?? "").trim()
      if (!userText && !replyText) {
        this.activity = "listening"
        this.busy = false
        this.emit()
        return
      }

      const now = Date.now()
      const nextTranscripts = [...this.transcripts]
      if (!payload.text && userText) {
        nextTranscripts.push({
          id: `u_${now}_${seq}`,
          role: "user",
          text: userText,
          final: true,
          timestampMs: now
        })
      }
      if (replyText) {
        nextTranscripts.push({
          id: `a_${now + 1}_${seq}`,
          role: "assistant",
          text: replyText,
          final: true,
          timestampMs: now + 1
        })
      }
      this.transcripts = nextTranscripts.slice(-40)

      const turnActions: Array<VoiceActionRecord> = (res.actions ?? []).map((a) => ({
        id: a.id,
        toolName: a.toolName,
        title: a.title,
        summary: a.summary,
        status: a.status,
        startedAtMs: a.startedAtMs,
        endedAtMs: a.endedAtMs,
        targetView: a.targetView,
        targetProjectId: null,
        targetConversationId: null
      }))
      if (turnActions.length > 0) {
        this.actions = [...this.actions, ...turnActions].slice(-30)
      }

      if (typeof res.ttfaMs === "number") {
        this.ttfaMs = res.ttfaMs
      }
      if (typeof res.ttsVoice === "string" && res.ttsVoice.length > 0) {
        this.voiceName = res.ttsVoice
      }

      this.busy = false
      if (res.audioPcm24kBase64) {
        this.activity = "speaking"
        this.emit()
        this.output?.enqueuePcm16Base64(res.audioPcm24kBase64, res.sampleRateHz ?? 24_000)
      } else {
        this.activity = "listening"
        this.emit()
      }

      this.onTurnCompleted?.({
        userText,
        assistantText: replyText,
        actions: turnActions
      })
    } catch (err) {
      if (this.disposed || seq !== this.turnSeq) return
      this.error = err instanceof Error ? err.message : String(err)
      this.activity = "listening"
      this.busy = false
      this.emit()
    }
  }
}
