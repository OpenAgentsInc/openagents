import {
  BrowserAudioInput,
  BrowserAudioOutput,
  type AudioInputAdapter,
  type AudioOutputAdapter
} from "./audio.ts"
import {
  INITIAL_VOICE_SESSION_SNAPSHOT,
  SARAH_VOICE_CONFIG,
  type VoiceAuthGrant,
  type VoiceSessionConfig,
  type VoiceSessionSnapshot,
  type VoiceTranscriptEntry
} from "./contracts.ts"
import {
  buildAudioInputMessage,
  buildAudioStreamEndMessage,
  buildGeminiLiveWebSocketUrl,
  buildSetupMessage,
  buildTextInputMessage,
  parseServerMessage
} from "./protocol.ts"

export interface VoiceWebSocketLike {
  readonly readyState: number
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  addEventListener: (type: string, listener: (event: unknown) => void) => void
}

export type VoiceWebSocketFactory = (url: string) => VoiceWebSocketLike

export interface GeminiLiveVoiceSessionOptions {
  readonly config?: Partial<VoiceSessionConfig> | undefined
  readonly createWebSocket?: VoiceWebSocketFactory | undefined
  readonly audioInput?: AudioInputAdapter | undefined
  readonly audioOutput?: AudioOutputAdapter | undefined
  readonly enableMic?: boolean | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onSnapshot?: ((snapshot: VoiceSessionSnapshot) => void) | undefined
}

const WS_OPEN = 1
const MAX_TRANSCRIPTS = 80

function mergeTranscriptText(prev: string, nextChunk: string, interim: boolean): string {
  if (interim) return nextChunk
  if (!prev) return nextChunk
  if (nextChunk.startsWith(prev)) return nextChunk
  return `${prev}${nextChunk}`
}

/**
 * Bidirectional Gemini 4 Live session controller managing WebSocket lifecycle,
 * Sulafat (or chosen preset) setup, mic capture, gapless 24 kHz playback,
 * instant barge-in flush, TTFA telemetry, and dual input/output transcripts.
 */
export class GeminiLiveVoiceSession {
  private readonly config: VoiceSessionConfig
  private readonly createWebSocket: VoiceWebSocketFactory
  private readonly nowMs: () => number
  private readonly enableMic: boolean
  private readonly listeners = new Set<(snapshot: VoiceSessionSnapshot) => void>()

  private audioInput: AudioInputAdapter | null
  private audioOutput: AudioOutputAdapter | null
  private readonly injectedAudioOutput: boolean
  private ws: VoiceWebSocketLike | null = null
  private snapshot: VoiceSessionSnapshot
  private turnSeq = 0
  private pendingTurnStartMs: number | null = null
  private activeUserEntryId: string | null = null
  private activeAssistantEntryId: string | null = null
  private lastLevelEmitMs = 0
  private closedByClient = false

  constructor(options: GeminiLiveVoiceSessionOptions = {}) {
    this.config = {
      ...SARAH_VOICE_CONFIG,
      ...(options.config ?? {})
    }
    this.createWebSocket = options.createWebSocket ?? ((url) => new WebSocket(url))
    this.nowMs = options.nowMs ?? (() => Date.now())
    this.enableMic = options.enableMic !== false
    this.audioInput = options.audioInput ?? null
    this.audioOutput = options.audioOutput ?? null
    this.injectedAudioOutput = options.audioOutput !== undefined
    if (options.onSnapshot) {
      this.listeners.add(options.onSnapshot)
    }

    this.snapshot = {
      ...INITIAL_VOICE_SESSION_SNAPSHOT,
      model: this.config.model,
      voiceName: this.config.voiceName,
      thinkingLevel: this.config.thinkingLevel
    }
  }

  getSnapshot(): VoiceSessionSnapshot {
    return this.snapshot
  }

  subscribe(listener: (snapshot: VoiceSessionSnapshot) => void): () => void {
    this.listeners.add(listener)
    listener(this.snapshot)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(patch: Partial<VoiceSessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) {
      listener(this.snapshot)
    }
  }

  private upsertTranscript(role: "user" | "assistant" | "system", text: string, final: boolean): void {
    const clean = text
    if (!clean.trim()) return
    const currentId =
      role === "user"
        ? this.activeUserEntryId
        : role === "assistant"
          ? this.activeAssistantEntryId
          : null

    const list = [...this.snapshot.transcripts]
    if (currentId) {
      const idx = list.findIndex((e) => e.id === currentId)
      if (idx >= 0) {
        const prev = list[idx]!
        list[idx] = {
          ...prev,
          text: mergeTranscriptText(prev.text, clean, !final && role === "user"),
          final
        }
        this.update({ transcripts: list.slice(-MAX_TRANSCRIPTS) })
        return
      }
    }

    const id = `vt_${++this.turnSeq}`
    const entry: VoiceTranscriptEntry = {
      id,
      role,
      text: clean,
      final,
      timestampMs: this.nowMs()
    }
    if (role === "user") this.activeUserEntryId = id
    if (role === "assistant") this.activeAssistantEntryId = id
    list.push(entry)
    this.update({ transcripts: list.slice(-MAX_TRANSCRIPTS) })
  }

  private finalizeTranscript(role: "user" | "assistant"): void {
    const targetId = role === "user" ? this.activeUserEntryId : this.activeAssistantEntryId
    if (!targetId) return
    const list = this.snapshot.transcripts.map((entry) =>
      entry.id === targetId ? { ...entry, final: true } : entry
    )
    if (role === "user") this.activeUserEntryId = null
    if (role === "assistant") this.activeAssistantEntryId = null
    this.update({ transcripts: list })
  }

  async connect(grant: VoiceAuthGrant): Promise<void> {
    await this.disconnect()
    this.closedByClient = false
    this.activeUserEntryId = null
    this.activeAssistantEntryId = null
    this.pendingTurnStartMs = null

    this.update({
      status: "connecting",
      activity: "idle",
      error: null,
      micNotice: null,
      ttfaMs: null,
      connectedAtMs: null,
      inputLevel: 0,
      outputLevel: 0
    })

    if (!this.audioOutput) {
      this.audioOutput = new BrowserAudioOutput({
        onStateChange: (playing, level) => {
          if (this.snapshot.status !== "connected") return
          this.update({
            outputLevel: playing ? level : 0,
            activity: playing
              ? "speaking"
              : this.snapshot.activity === "speaking"
                ? "listening"
                : this.snapshot.activity
          })
        }
      })
    }

    const wsUrl = buildGeminiLiveWebSocketUrl(grant)
    const ws = this.createWebSocket(wsUrl)
    this.ws = ws

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settleOk = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const settleErr = (err: Error) => {
        if (settled) return
        settled = true
        reject(err)
      }

      ws.addEventListener("open", () => {
        if (this.ws !== ws) return
        const setup = buildSetupMessage(this.config)
        ws.send(JSON.stringify(setup))
      })

      ws.addEventListener("message", (rawEvent: unknown) => {
        if (this.ws !== ws) return
        void this.handleIncomingMessage(rawEvent, settleOk)
      })

      ws.addEventListener("error", () => {
        if (this.ws !== ws) return
        const message = "Gemini Live WebSocket connection failed."
        this.update({ status: "error", activity: "idle", error: message })
        settleErr(new Error(message))
      })

      ws.addEventListener("close", (rawEvent: unknown) => {
        if (this.ws !== ws) return
        this.ws = null
        void this.stopMic()
        const rec =
          rawEvent && typeof rawEvent === "object"
            ? (rawEvent as { code?: number; reason?: string })
            : {}
        const reason = typeof rec.reason === "string" && rec.reason.trim().length > 0
          ? rec.reason.trim()
          : null
        const unexpected = !this.closedByClient && rec.code !== 1000 && rec.code !== 1005
        if (unexpected) {
          const errText = reason
            ? `Voice session closed (${rec.code ?? "error"}): ${reason}`
            : `Voice session disconnected unexpectedly (code ${rec.code ?? "unknown"}).`
          this.update({
            status: "error",
            activity: "idle",
            micActive: false,
            inputLevel: 0,
            outputLevel: 0,
            error: errText
          })
          settleErr(new Error(errText))
        } else {
          this.update({
            status: "idle",
            activity: "idle",
            micActive: false,
            inputLevel: 0,
            outputLevel: 0
          })
          settleOk()
        }
      })
    })
  }

  private async handleIncomingMessage(rawEvent: unknown, onSetupReady: () => void): Promise<void> {
    const data =
      rawEvent && typeof rawEvent === "object" && "data" in rawEvent
        ? (rawEvent as { data: unknown }).data
        : rawEvent

    let text = ""
    if (typeof data === "string") {
      text = data
    } else if (data instanceof ArrayBuffer) {
      text = new TextDecoder().decode(new Uint8Array(data))
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      text = await data.text()
    } else if (ArrayBuffer.isView(data)) {
      text = new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    } else {
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }

    for (const ev of parseServerMessage(parsed)) {
      switch (ev.kind) {
        case "setup_complete": {
          this.update({
            status: "connected",
            activity: "listening",
            connectedAtMs: this.nowMs(),
            error: null
          })
          onSetupReady()
          if (this.enableMic) {
            void this.startMic()
          }
          break
        }
        case "input_transcription": {
          if (this.pendingTurnStartMs === null) {
            this.pendingTurnStartMs = this.nowMs()
          }
          this.upsertTranscript("user", ev.text, !ev.interim)
          break
        }
        case "output_transcription": {
          this.finalizeTranscript("user")
          this.upsertTranscript("assistant", ev.text, false)
          break
        }
        case "model_text": {
          this.finalizeTranscript("user")
          this.upsertTranscript("assistant", ev.text, false)
          break
        }
        case "audio_chunk": {
          this.finalizeTranscript("user")
          if (this.pendingTurnStartMs !== null) {
            const elapsed = Math.max(0, this.nowMs() - this.pendingTurnStartMs)
            this.pendingTurnStartMs = null
            this.update({ ttfaMs: elapsed, activity: "speaking" })
          } else if (this.snapshot.activity !== "speaking") {
            this.update({ activity: "speaking" })
          }
          this.audioOutput?.enqueuePcm16Base64(ev.base64, ev.sampleRate)
          break
        }
        case "interrupted": {
          this.audioOutput?.flush()
          this.finalizeTranscript("assistant")
          this.pendingTurnStartMs = this.nowMs()
          this.update({ activity: "listening", outputLevel: 0 })
          break
        }
        case "interaction_status": {
          const upper = ev.status.toUpperCase()
          if (upper.includes("THINK") || upper.includes("WORK") || upper.includes("RUN")) {
            this.update({ activity: "thinking" })
          }
          break
        }
        case "generation_complete":
        case "turn_complete": {
          this.finalizeTranscript("user")
          this.finalizeTranscript("assistant")
          this.pendingTurnStartMs = null
          if (this.snapshot.status === "connected") {
            this.update({ activity: "listening" })
          }
          break
        }
        case "go_away": {
          this.upsertTranscript(
            "system",
            `Session rotation notice${ev.timeLeft ? ` (${ev.timeLeft} remaining)` : ""}.`,
            true
          )
          break
        }
      }
    }
  }

  private async startMic(): Promise<void> {
    if (!this.audioInput) {
      this.audioInput = new BrowserAudioInput()
    }
    try {
      await this.audioInput.start({
        onChunk: (pcm16Base64, rmsLevel) => {
          if (this.ws && this.ws.readyState === WS_OPEN && !this.snapshot.muted) {
            if (rmsLevel > 0.08 && this.pendingTurnStartMs === null && this.snapshot.activity !== "speaking") {
              this.pendingTurnStartMs = this.nowMs()
            }
            this.ws.send(JSON.stringify(buildAudioInputMessage(pcm16Base64)))
          }
        },
        onLevel: (rmsLevel) => {
          const now = this.nowMs()
          if (now - this.lastLevelEmitMs < 55) return
          this.lastLevelEmitMs = now
          if (this.snapshot.status === "connected") {
            this.update({ inputLevel: this.snapshot.muted ? 0 : rmsLevel })
          }
        }
      })
      this.audioInput.setMuted(this.snapshot.muted)
      this.update({ micActive: true, micNotice: null })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.update({
        micActive: false,
        micNotice: `Mic unavailable (${msg}) — you can still type prompts below to talk with ${this.config.voiceName}.`
      })
    }
  }

  private async stopMic(): Promise<void> {
    if (!this.audioInput) return
    try {
      await this.audioInput.stop()
    } catch {
      // ignore stop errors
    }
  }

  setMuted(muted: boolean): void {
    this.audioInput?.setMuted(muted)
    if (muted && this.ws && this.ws.readyState === WS_OPEN) {
      try {
        this.ws.send(JSON.stringify(buildAudioStreamEndMessage()))
      } catch {
        // ignore
      }
    }
    this.update({ muted, inputLevel: muted ? 0 : this.snapshot.inputLevel })
  }

  sendText(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || !this.ws || this.ws.readyState !== WS_OPEN) return false
    this.audioOutput?.flush()
    this.finalizeTranscript("assistant")
    this.activeUserEntryId = null
    this.upsertTranscript("user", trimmed, true)
    this.activeUserEntryId = null
    this.pendingTurnStartMs = this.nowMs()
    this.update({ activity: "thinking" })
    this.ws.send(JSON.stringify(buildTextInputMessage(trimmed)))
    return true
  }

  interrupt(): void {
    this.audioOutput?.flush()
    this.finalizeTranscript("assistant")
    if (this.snapshot.status === "connected") {
      this.update({ activity: "listening", outputLevel: 0 })
    }
  }

  async disconnect(): Promise<void> {
    this.closedByClient = true
    await this.stopMic()
    if (this.audioOutput) {
      await this.audioOutput.close()
      if (!this.injectedAudioOutput) {
        this.audioOutput = null
      }
    }
    if (this.ws) {
      const socket = this.ws
      this.ws = null
      try {
        socket.close(1000, "client_disconnect")
      } catch {
        // ignore
      }
    }
    this.pendingTurnStartMs = null
    this.activeUserEntryId = null
    this.activeAssistantEntryId = null
    this.update({
      status: "idle",
      activity: "idle",
      micActive: false,
      inputLevel: 0,
      outputLevel: 0
    })
  }
}

export function createVoiceSession(
  options?: GeminiLiveVoiceSessionOptions
): GeminiLiveVoiceSession {
  return new GeminiLiveVoiceSession(options)
}
