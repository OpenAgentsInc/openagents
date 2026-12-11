import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Alert, Button, Icon, Select } from "@openagentsinc/ui"
import { LiveVoiceTranscript, VoiceControlDock } from "@openagentsinc/ui/voice"
import {
  BrowserAudioInput,
  encodePcm16ChunksToWavBytes
} from "@openagentsinc/voice"

const DEFAULT_PRESET = "kokoro:af_sarah*0.60+af_kore*0.40"
const WAVEFORM_BAR_COUNT = 32

// Minimal 44-byte silent PCM WAV used synchronously inside click gestures to unlock browser audio playback.
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA"

const IDLE_WAVEFORM_BARS: ReadonlyArray<number> = Array.from(
  { length: WAVEFORM_BAR_COUNT },
  (_, i) => {
    const center = (WAVEFORM_BAR_COUNT - 1) / 2
    const dist = Math.abs(i - center) / center
    return Number((0.08 + (1 - dist * dist) * 0.1).toFixed(3))
  }
)

const VoiceOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String
})

const PrivateTurnItem = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  final: Schema.Boolean,
  timestampMs: Schema.Number
})
type PrivateTurnItem = typeof PrivateTurnItem.Type

const SarahPrivateModel = Schema.Struct({
  gate: Schema.Literals(["loading", "signed_out", "forbidden", "ready"]),
  gpuSummary: Schema.String,
  voicePreset: Schema.String,
  voiceOptions: Schema.Array(VoiceOption),
  live: Schema.Boolean,
  connecting: Schema.Boolean,
  muted: Schema.Boolean,
  activity: Schema.Literals(["idle", "listening", "thinking", "speaking"]),
  waveformBars: Schema.Array(Schema.Number),
  recordedChunksCount: Schema.Number,
  draft: Schema.String,
  error: Schema.NullOr(Schema.String),
  turns: Schema.Array(PrivateTurnItem)
})
type SarahPrivateModel = typeof SarahPrivateModel.Type

const SarahPrivateMsg = UiSchema.TaggedEnum({
  Patched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  DraftChanged: { value: Schema.String },
  PresetChanged: { value: Schema.String },
  WaveformPressed: {},
  ConnectVoice: {},
  DisconnectVoice: {},
  ToggledMute: {},
  Interrupted: {},
  ResetSession: {},
  SubmittedText: {},
  SignedInGoogle: {}
})
type SarahPrivateMsg = typeof SarahPrivateMsg.Type

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ""
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(bin)
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return bytes
}

/**
 * Extracts a 50ms-bucketed normalized RMS envelope `[0, 1]` directly from a
 * 16-bit mono PCM WAV buffer so the speaking waveform follows Sarah's exact
 * voice amplitude with zero AudioContext routing interference.
 */
function extractWavEnvelope(wavBytes: Uint8Array, bucketMs = 50): {
  readonly buckets: Array<number>
  readonly bucketMs: number
} {
  if (wavBytes.length <= 44) return { buckets: [], bucketMs }
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
  const sampleRate = view.getUint32(24, true) || 24_000
  const dataBytes = wavBytes.length - 44
  const totalSamples = Math.floor(dataBytes / 2)
  const samplesPerBucket = Math.max(120, Math.round((sampleRate * bucketMs) / 1000))
  const buckets: Array<number> = []
  for (let off = 0; off < totalSamples; off += samplesPerBucket) {
    const end = Math.min(totalSamples, off + samplesPerBucket)
    let sumSq = 0
    for (let i = off; i < end; i++) {
      const s = view.getInt16(44 + i * 2, true) / 32768
      sumSq += s * s
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - off))
    const boosted = Math.max(0.08, Math.min(1, Math.pow(rms * 4.4, 0.72)))
    buckets.push(Number(boosted.toFixed(3)))
  }
  return { buckets, bucketMs }
}

function buildSymmetricWave(history: ReadonlyArray<number>): Array<number> {
  const half = Math.floor(WAVEFORM_BAR_COUNT / 2)
  const out = new Array<number>(WAVEFORM_BAR_COUNT)
  for (let i = 0; i < half; i++) {
    // Center bars show newest audio, tapering smoothly toward the edges
    const sample = history[history.length - 1 - i] ?? 0.08
    const taper = 1 - (i / half) * 0.35
    const v = Number(Math.max(0.08, Math.min(1, sample * taper)).toFixed(3))
    out[half - 1 - i] = v
    out[half + i] = v
  }
  return out
}

class SarahPrivateController {
  private readonly listeners = new Set<(patch: Partial<SarahPrivateModel>) => void>()
  private input: BrowserAudioInput | null = null
  private audioEl: HTMLAudioElement | null = null
  private activeAudioUrl: string | null = null
  private preset = DEFAULT_PRESET
  private live = false
  private connecting = false
  private muted = false
  private busy = false
  private speaking = false
  private inSpeech = false
  private silentChunks = 0
  private noiseFloor = 0.04
  private readonly preRoll: Array<string> = []
  private speechChunks: Array<string> = []
  private manualChunks: Array<string> = []
  private micHistory: Array<number> = new Array<number>(16).fill(0.08)
  private turns: Array<PrivateTurnItem> = []
  private seq = 0
  private lastLevelEmitMs = 0
  private animRafId: number | null = null
  private lastAnimFrameMs = 0
  private animPhase = 0
  private speakEnvelope: Array<number> = []
  private speakBucketMs = 50

  subscribe(fn: (patch: Partial<SarahPrivateModel>) => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit(patch: Partial<SarahPrivateModel>): void {
    for (const fn of this.listeners) fn(patch)
  }

  private clearAnimTimer(): void {
    if (this.animRafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.animRafId)
      this.animRafId = null
    }
  }

  private startThinkingWave(): void {
    this.clearAnimTimer()
    if (typeof window === "undefined") return
    this.animPhase = 0
    this.lastAnimFrameMs = 0
    const tick = (ts: number) => {
      if (!this.busy) {
        this.animRafId = null
        return
      }
      if (ts - this.lastAnimFrameMs >= 75) {
        this.lastAnimFrameMs = ts
        this.animPhase += 0.38
        const bars = Array.from({ length: WAVEFORM_BAR_COUNT }, (_, i) => {
          const center = (WAVEFORM_BAR_COUNT - 1) / 2
          const dist = Math.abs(i - center) / center
          const envelope = 1 - dist * dist * 0.65
          const ripple = 0.5 + 0.5 * Math.sin(this.animPhase - i * 0.42)
          return Number((0.1 + envelope * ripple * 0.42).toFixed(3))
        })
        this.emit({ waveformBars: bars })
      }
      this.animRafId = window.requestAnimationFrame(tick)
    }
    this.animRafId = window.requestAnimationFrame(tick)
  }

  private startSpeakingWave(): void {
    this.clearAnimTimer()
    if (typeof window === "undefined") return
    this.lastAnimFrameMs = 0
    const tick = (ts: number) => {
      if (!this.speaking || !this.audioEl) {
        this.animRafId = null
        return
      }
      if (ts - this.lastAnimFrameMs >= 50) {
        this.lastAnimFrameMs = ts
        const idx = Math.floor((this.audioEl.currentTime * 1000) / this.speakBucketMs)
        const half = Math.floor(WAVEFORM_BAR_COUNT / 2)
        const bars = new Array<number>(WAVEFORM_BAR_COUNT)
        for (let i = 0; i < half; i++) {
          const amp = this.speakEnvelope[Math.max(0, idx - i)] ?? 0.08
          const taper = 1 - (i / half) * 0.3
          const v = Number(Math.max(0.08, Math.min(1, amp * taper)).toFixed(3))
          bars[half - 1 - i] = v
          bars[half + i] = v
        }
        this.emit({ waveformBars: bars })
      }
      this.animRafId = window.requestAnimationFrame(tick)
    }
    this.animRafId = window.requestAnimationFrame(tick)
  }

  /**
   * Synchronously unlocks an HTMLAudioElement inside a user click/key gesture
   * so Chrome & Safari never block Sarah's spoken reply after an async fetch.
   */
  unlockAudio(): void {
    if (typeof window === "undefined" || typeof Audio === "undefined") return
    try {
      if (!this.audioEl) {
        const el = new Audio()
        el.preload = "auto"
        el.onended = () => {
          this.speaking = false
          this.clearAnimTimer()
          this.revokeAudioUrl()
          this.emit({
            activity: this.live ? "listening" : "idle",
            waveformBars: [...IDLE_WAVEFORM_BARS]
          })
        }
        el.onerror = () => {
          this.speaking = false
          this.clearAnimTimer()
          this.revokeAudioUrl()
          this.emit({
            activity: this.live ? "listening" : "idle",
            waveformBars: [...IDLE_WAVEFORM_BARS]
          })
        }
        this.audioEl = el
      }
      if (!this.speaking) {
        this.audioEl.src = SILENT_WAV_DATA_URI
        void this.audioEl.play().catch((err) => {
          recordNonFatalError("sarah-private-unlock", err)
        })
      }
    } catch (err) {
      recordNonFatalError("sarah-private-audio-init", err)
    }
  }

  private revokeAudioUrl(): void {
    if (this.activeAudioUrl) {
      URL.revokeObjectURL(this.activeAudioUrl)
      this.activeAudioUrl = null
    }
  }

  async boot(): Promise<void> {
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/sarah-private/health", {
        method: "GET",
        headers: { accept: "application/json" }
      })
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        const meRes = await defaultApiHttpBoundary.fetch("/api/auth/me", {
          method: "GET",
          headers: { accept: "application/json" }
        })
        const me = (await meRes.json().catch((err) => {
          recordNonFatalError("sarah-private-me", err)
          return null
        })) as { signedIn?: boolean } | null
        this.emit({ gate: me?.signedIn ? "forbidden" : "signed_out" })
        return
      }
      const data = (await res.json()) as {
        ok?: boolean
        gpu?: string
        model?: string
        error?: string
        voicePresets?: ReadonlyArray<{ readonly id: string; readonly label: string }>
      }
      const opts = (data.voicePresets ?? []).map((v) => ({ value: v.id, label: v.label }))
      this.emit({
        gate: "ready",
        gpuSummary: data.gpu && data.gpu !== "unknown" ? data.gpu : (data.model ?? ""),
        ...(opts.length > 0 ? { voiceOptions: opts } : {}),
        error: data.ok === false ? (data.error ?? "503") : null
      })
    } catch (err) {
      recordNonFatalError("sarah-private-boot", err)
      this.emit({ gate: "ready", error: err instanceof Error ? err.message : String(err) })
    }
  }

  setPreset(value: string): void {
    this.preset = value
    this.emit({ voicePreset: value })
  }

  async handleWaveformPress(): Promise<void> {
    this.unlockAudio()
    if (this.speaking) {
      this.interrupt()
      return
    }
    if (this.busy || this.connecting) return
    if (!this.live) {
      await this.startLive()
      return
    }
    const pending = this.speechChunks.length >= 3 ? this.speechChunks : this.manualChunks
    if (pending.length >= 3) {
      this.flushAndSend(pending)
      return
    }
    await this.stopLive(false)
  }

  async startLive(): Promise<void> {
    this.unlockAudio()
    if (this.live || this.connecting) return
    this.connecting = true
    this.emit({ connecting: true, error: null })
    const input = new BrowserAudioInput({ targetSampleRate: 16_000, chunkMs: 100 })
    this.input = input
    try {
      await input.start({
        onLevel: (level) => {
          if (this.muted || this.busy || this.speaking) return
          const now = Date.now()
          if (now - this.lastLevelEmitMs >= 55) {
            this.lastLevelEmitMs = now
            this.micHistory.push(Math.max(0.08, Math.min(1, level * 1.15)))
            if (this.micHistory.length > 16) this.micHistory.shift()
            this.emit({ waveformBars: buildSymmetricWave(this.micHistory) })
          }
        },
        onChunk: (pcm16B64, level) => this.handleMicChunk(pcm16B64, level)
      })
      this.connecting = false
      this.live = true
      this.muted = false
      this.noiseFloor = 0.04
      this.inSpeech = false
      this.silentChunks = 0
      this.preRoll.length = 0
      this.speechChunks = []
      this.manualChunks = []
      this.micHistory = new Array<number>(16).fill(0.08)
      this.emit({
        connecting: false,
        live: true,
        muted: false,
        activity: "listening",
        waveformBars: [...IDLE_WAVEFORM_BARS],
        recordedChunksCount: 0,
        error: null
      })
    } catch (err) {
      recordNonFatalError("sarah-private-mic", err)
      this.connecting = false
      this.live = false
      this.input = null
      this.emit({
        connecting: false,
        live: false,
        activity: "idle",
        waveformBars: [...IDLE_WAVEFORM_BARS],
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async stopLive(sendPending = true): Promise<void> {
    const pending = sendPending
      ? this.speechChunks.length >= 4
        ? [...this.speechChunks]
        : this.manualChunks.length >= 5
          ? [...this.manualChunks]
          : []
      : []

    this.live = false
    this.connecting = false
    this.inSpeech = false
    this.silentChunks = 0
    this.speechChunks = []
    this.manualChunks = []
    this.preRoll.length = 0
    await this.input?.stop().catch((err) => recordNonFatalError("sarah-private-stop-in", err))
    this.input = null

    if (pending.length > 0 && !this.busy) {
      this.emit({ live: false, connecting: false, muted: false, recordedChunksCount: 0 })
      const { wavBytes } = encodePcm16ChunksToWavBytes(pending, 16_000)
      void this.runAudioTurn(bytesToBase64(wavBytes))
      return
    }

    this.stopAudioPlayback()
    this.busy = false
    this.clearAnimTimer()
    this.emit({
      live: false,
      connecting: false,
      muted: false,
      activity: "idle",
      waveformBars: [...IDLE_WAVEFORM_BARS],
      recordedChunksCount: 0
    })
  }

  toggleMute(): void {
    this.muted = !this.muted
    this.input?.setMuted(this.muted)
    this.emit(
      this.muted
        ? { muted: true, waveformBars: [...IDLE_WAVEFORM_BARS] }
        : { muted: false }
    )
  }

  private stopAudioPlayback(): void {
    this.speaking = false
    this.clearAnimTimer()
    if (this.audioEl) {
      this.audioEl.pause()
      this.audioEl.currentTime = 0
    }
    this.revokeAudioUrl()
  }

  interrupt(): void {
    this.stopAudioPlayback()
    this.busy = false
    this.inSpeech = false
    this.silentChunks = 0
    this.speechChunks = []
    this.manualChunks = []
    this.emit({
      activity: this.live ? "listening" : "idle",
      waveformBars: [...IDLE_WAVEFORM_BARS],
      recordedChunksCount: 0
    })
  }

  async reset(): Promise<void> {
    this.interrupt()
    this.turns = []
    this.emit({ turns: [], error: null })
    await defaultApiHttpBoundary
      .fetch("/api/sarah-private/reset", { method: "POST" })
      .catch((err) => recordNonFatalError("sarah-private-reset", err))
  }

  private flushAndSend(chunks: ReadonlyArray<string>): void {
    const copy = [...chunks]
    this.inSpeech = false
    this.silentChunks = 0
    this.speechChunks = []
    this.manualChunks = []
    this.preRoll.length = 0
    this.emit({ recordedChunksCount: 0 })
    if (copy.length < 3) return
    const { wavBytes } = encodePcm16ChunksToWavBytes(copy, 16_000)
    void this.runAudioTurn(bytesToBase64(wavBytes))
  }

  private handleMicChunk(pcm16B64: string, level: number): void {
    if (!this.live || this.muted || this.busy || this.speaking) return

    this.manualChunks.push(pcm16B64)
    if (this.manualChunks.length > 300) {
      this.manualChunks.shift()
    }

    this.preRoll.push(pcm16B64)
    if (this.preRoll.length > 4) this.preRoll.shift()

    const speechStartThresh = Math.max(0.14, this.noiseFloor * 2.2)
    const speechKeepThresh = Math.max(0.09, this.noiseFloor * 1.45)

    if (!this.inSpeech) {
      this.noiseFloor = Math.max(0.02, Math.min(0.18, this.noiseFloor * 0.92 + level * 0.08))
      if (level >= speechStartThresh) {
        this.inSpeech = true
        this.silentChunks = 0
        this.speechChunks = [...this.preRoll]
        this.emit({ recordedChunksCount: this.speechChunks.length })
      }
      return
    }

    this.speechChunks.push(pcm16B64)
    if (level < speechKeepThresh) this.silentChunks += 1
    else this.silentChunks = 0

    if (this.speechChunks.length % 5 === 0) {
      this.emit({ recordedChunksCount: this.speechChunks.length })
    }

    if (this.silentChunks >= 11 || this.speechChunks.length >= 200) {
      this.flushAndSend(this.speechChunks)
    }
  }

  private appendTurn(role: "user" | "assistant", text: string, seq: number): void {
    const clean = text.trim()
    if (!clean) return
    const now = Date.now()
    this.turns = [
      ...this.turns,
      {
        id: `${role === "user" ? "u" : "a"}_${now}_${seq}`,
        role,
        text: clean,
        final: true,
        timestampMs: now
      }
    ].slice(-40)
    this.emit({ turns: this.turns })
  }

  /**
   * Two-stage voice turn:
   * 1. Fast CUDA Whisper STT (`sttOnly: true`, ~50-150ms) -> immediately displays the user's
   *    spoken transcription in the transcript before Brain + TTS even start.
   * 2. Brain + 256d Tactical Sarah TTS (`text: userText`) -> displays reply & plays WAV.
   */
  async runAudioTurn(audioWavBase64: string): Promise<void> {
    this.unlockAudio()
    const seq = ++this.seq
    this.busy = true
    this.emit({ activity: "thinking", error: null })
    this.startThinkingWave()
    try {
      const sttRes = await defaultApiHttpBoundary.fetch("/api/sarah-private/turn", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ audioWavBase64, sttOnly: true })
      })
      const sttJson = (await sttRes.json()) as {
        ok?: boolean
        error?: string
        userText?: string
      }
      if (seq !== this.seq) return
      if (!sttRes.ok || !sttJson.ok) {
        this.busy = false
        this.clearAnimTimer()
        this.emit({
          activity: this.live ? "listening" : "idle",
          waveformBars: [...IDLE_WAVEFORM_BARS],
          error: sttJson.error ?? `HTTP ${sttRes.status}`
        })
        return
      }
      const userText = (sttJson.userText ?? "").trim()
      if (!userText) {
        this.busy = false
        this.clearAnimTimer()
        this.emit({
          activity: this.live ? "listening" : "idle",
          waveformBars: [...IDLE_WAVEFORM_BARS]
        })
        return
      }
      // Show user transcription IMMEDIATELY before running Brain + TTS
      this.appendTurn("user", userText, seq)
      await this.completeTextTurn(userText, seq)
    } catch (err) {
      recordNonFatalError("sarah-private-stt", err)
      this.busy = false
      this.clearAnimTimer()
      this.emit({
        activity: this.live ? "listening" : "idle",
        waveformBars: [...IDLE_WAVEFORM_BARS],
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async runTextTurn(text: string): Promise<void> {
    const clean = text.trim()
    if (!clean) return
    this.unlockAudio()
    const seq = ++this.seq
    this.busy = true
    this.appendTurn("user", clean, seq)
    this.emit({ activity: "thinking", error: null })
    this.startThinkingWave()
    await this.completeTextTurn(clean, seq)
  }

  private async completeTextTurn(text: string, seq: number): Promise<void> {
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/sarah-private/turn", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ text, voicePreset: this.preset })
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        reply?: string
        audioWavBase64?: string | null
      }
      if (seq !== this.seq) return
      if (!res.ok || !json.ok) {
        this.busy = false
        this.clearAnimTimer()
        this.emit({
          activity: this.live ? "listening" : "idle",
          waveformBars: [...IDLE_WAVEFORM_BARS],
          error: json.error ?? `HTTP ${res.status}`
        })
        return
      }
      this.busy = false
      this.clearAnimTimer()
      if (json.reply) {
        this.appendTurn("assistant", json.reply, seq)
      }
      if (json.audioWavBase64 && typeof window !== "undefined") {
        await this.playWavBase64(json.audioWavBase64)
      } else {
        this.emit({
          activity: this.live ? "listening" : "idle",
          waveformBars: [...IDLE_WAVEFORM_BARS]
        })
      }
    } catch (err) {
      recordNonFatalError("sarah-private-turn", err)
      this.busy = false
      this.clearAnimTimer()
      this.emit({
        activity: this.live ? "listening" : "idle",
        waveformBars: [...IDLE_WAVEFORM_BARS],
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  private async playWavBase64(wavB64: string): Promise<void> {
    try {
      this.stopAudioPlayback()
      const wavBytes = decodeBase64Bytes(wavB64)
      const env = extractWavEnvelope(wavBytes, 50)
      this.speakEnvelope = env.buckets
      this.speakBucketMs = env.bucketMs
      const url = URL.createObjectURL(new Blob([new Uint8Array(wavBytes)], { type: "audio/wav" }))
      this.activeAudioUrl = url
      if (!this.audioEl) {
        this.unlockAudio()
      }
      const el = this.audioEl
      if (!el) {
        this.emit({
          activity: this.live ? "listening" : "idle",
          waveformBars: [...IDLE_WAVEFORM_BARS]
        })
        return
      }
      this.speaking = true
      this.emit({ activity: "speaking" })
      this.startSpeakingWave()
      el.src = url
      el.currentTime = 0
      await el.play()
    } catch (err) {
      recordNonFatalError("sarah-private-play", err)
      this.speaking = false
      this.clearAnimTimer()
      this.revokeAudioUrl()
      this.emit({
        activity: this.live ? "listening" : "idle",
        waveformBars: [...IDLE_WAVEFORM_BARS],
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
}

const privateController = new SarahPrivateController()

const makeSarahPrivateSubscription = () =>
  Subscription.make("openagents/SarahPrivateRuntime", "owner", () =>
    Stream.callback<SarahPrivateMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => undefined
          const unsub = privateController.subscribe((patch) => {
            Queue.offerUnsafe(queue, SarahPrivateMsg.Patched({ patch }))
          })
          const onKeyDown = (ev: KeyboardEvent) => {
            if (ev.code !== "Space" || ev.repeat) return
            const tag = (ev.target as HTMLElement | null)?.tagName?.toLowerCase()
            if (tag === "input" || tag === "textarea" || tag === "select") return
            ev.preventDefault()
            void privateController.handleWaveformPress()
          }
          window.addEventListener("keydown", onKeyDown)
          void privateController.boot()
          return () => {
            window.removeEventListener("keydown", onKeyDown)
            unsub()
            void privateController.stopLive(false)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const SarahPrivatePageProps = Schema.Struct({})

export const SarahPrivatePage = Html.component({
  name: "SarahPrivatePage",
  props: SarahPrivatePageProps,
  model: SarahPrivateModel,
  message: SarahPrivateMsg
}).make({
  init: () => ({
    gate: "loading" as const,
    gpuSummary: "",
    voicePreset: DEFAULT_PRESET,
    voiceOptions: [{ value: DEFAULT_PRESET, label: "60/40" }],
    live: false,
    connecting: false,
    muted: false,
    activity: "idle" as const,
    waveformBars: [...IDLE_WAVEFORM_BARS],
    recordedChunksCount: 0,
    draft: "",
    error: null,
    turns: []
  }),
  subscriptions: () => [makeSarahPrivateSubscription()],
  update: {
    Patched: ($, { patch }) => $.evolve(patch as Partial<SarahPrivateModel>),
    DraftChanged: ($, { value }) => $.evolve({ draft: value }),
    PresetChanged: ($, { value }) => {
      privateController.setPreset(value)
      return $.evolve({ voicePreset: value })
    },
    WaveformPressed: ($) => {
      void privateController.handleWaveformPress()
      return $.model
    },
    ConnectVoice: ($) => {
      void privateController.startLive()
      return $.model
    },
    DisconnectVoice: ($) => {
      void privateController.stopLive(true)
      return $.model
    },
    ToggledMute: ($) => {
      privateController.toggleMute()
      return $.model
    },
    Interrupted: ($) => {
      privateController.interrupt()
      return $.model
    },
    ResetSession: ($) => {
      void privateController.reset()
      return $.model
    },
    SubmittedText: ($) => {
      const text = $.model.draft.trim()
      if (!text) return $.model
      void privateController.runTextTurn(text)
      return $.evolve({ draft: "" })
    },
    SignedInGoogle: ($) => {
      if (typeof window !== "undefined") {
        window.location.href = "/api/auth/workos/oauth/start?provider=GoogleOAuth&next=%2Fsarah-private"
      }
      return $.model
    }
  },
  view: (h, model) => {
    if (model.gate === "loading") {
      return h.main
        .class("oa-sarah-chat-only")
        .children(
          h.div
            .class("oa-sarah-chat-column")
            .style({ alignItems: "center", justifyContent: "center" })
            .children(Icon(h, { name: "audio-lines", size: 20 }))
        )
    }
    if (model.gate === "signed_out") {
      return h.main
        .class("oa-sarah-chat-only")
        .children(
          h.div
            .class("oa-sarah-chat-column")
            .style({ alignItems: "center", justifyContent: "center" })
            .children(
              Button(h, {
                variant: "solid",
                color: "primary",
                onClick: SarahPrivateMsg.SignedInGoogle(),
                children: "Google"
              })
            )
        )
    }
    if (model.gate === "forbidden") {
      return h.main
        .class("oa-sarah-chat-only")
        .children(
          h.div
            .class("oa-sarah-chat-column")
            .style({ alignItems: "center", justifyContent: "center" })
            .children(h.span("404"))
        )
    }

    const barColor =
      model.muted
        ? "var(--oa-text-tertiary, currentColor)"
        : model.activity === "speaking" || model.activity === "listening"
          ? "var(--oa-text-primary, currentColor)"
          : "var(--oa-text-secondary, currentColor)"

    return h.main
      .class("oa-sarah-chat-only")
      .attrs({ "data-testid": "sarah-private-page" })
      .children(
        h.div.class("oa-sarah-chat-column").children(
          h.header
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              paddingBottom: "8px"
            })
            .children(
              h.div
                .style({ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", opacity: "0.7" })
                .children(
                  Icon(h, { name: "audio-lines", size: 16 }),
                  model.gpuSummary ? h.span(model.gpuSummary) : null
                ),
              h.div
                .style({ display: "flex", alignItems: "center", gap: "6px" })
                .children(
                  Select(h, {
                    key: "sarah-private-voice-select",
                    props: {
                      value: model.voicePreset,
                      items: [...model.voiceOptions],
                      size: "sm"
                    },
                    onEmit: {
                      Picked: ({ value }) => SarahPrivateMsg.PresetChanged({ value })
                    }
                  }),
                  Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "sm",
                    attrs: { "data-testid": "sarah-private-reset-btn" },
                    onClick: SarahPrivateMsg.ResetSession(),
                    children: Icon(h, { name: "rotate-ccw", size: 14 })
                  })
                )
            ),
          model.error ? Alert(h, { color: "danger", variant: "soft", description: model.error }) : null,
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "14px 0"
            })
            .children(
              Button(h, {
                variant: "ghost",
                color: "secondary",
                attrs: {
                  "data-testid": "sarah-private-waveform-btn",
                  "data-state": model.muted ? "muted" : model.activity,
                  "aria-label": "Sarah"
                },
                onClick: SarahPrivateMsg.WaveformPressed(),
                children: h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "4px",
                    height: "64px",
                    padding: "0 12px"
                  })
                  .children(
                    ...model.waveformBars.map((bar, idx) =>
                      h.span
                        .key(`wf_${idx}`)
                        .style({
                          display: "block",
                          width: "3px",
                          height: `${Math.round(Math.max(4, Math.min(58, bar * 58)))}px`,
                          borderRadius: "9999px",
                          background: barColor,
                          opacity: model.activity === "idle" && !model.live ? "0.35" : "0.95",
                          transition: "height 70ms linear, opacity 120ms ease"
                        })
                    )
                  )
              })
            ),
          LiveVoiceTranscript(h, {
            transcripts: model.turns,
            assistantSpeakerName: "Sarah",
            emptyLabel: "",
            testIdPrefix: "sarah-private"
          }),
          VoiceControlDock(h, {
            isConnected: model.live,
            isConnecting: model.connecting,
            isSpeaking: model.activity === "speaking",
            muted: model.muted,
            connectLabel: model.connecting ? "..." : "Talk",
            disconnectLabel: model.recordedChunksCount >= 4 ? "Send" : "End",
            promptDraft: model.draft,
            promptPlaceholder: "...",
            allowTextWhenDisconnected: true,
            textBusy: model.activity === "thinking",
            testIdPrefix: "sarah-private",
            onConnect: () => SarahPrivateMsg.ConnectVoice(),
            onDisconnect: () => SarahPrivateMsg.DisconnectVoice(),
            onToggleMute: () => SarahPrivateMsg.ToggledMute(),
            onInterrupt: () => SarahPrivateMsg.Interrupted(),
            onChangePromptDraft: (value) => SarahPrivateMsg.DraftChanged({ value }),
            onSendPrompt: () => SarahPrivateMsg.SubmittedText()
          })
        )
      )
  }
})
