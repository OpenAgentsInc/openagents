import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  Alert,
  Button,
  Icon,
  PresenceOrbButton,
  Select,
  type PresenceOrbState
} from "@openagentsinc/ui"
import { LiveVoiceTranscript, VoiceControlDock } from "@openagentsinc/ui/voice"
import {
  BrowserAudioInput,
  encodePcm16ChunksToWavBytes
} from "@openagentsinc/voice"

const DEFAULT_PRESET = "kokoro:af_sarah*0.60+af_kore*0.40"

// Minimal 44-byte silent PCM WAV used synchronously inside click gestures to unlock browser audio playback.
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA"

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
  inputLevel: Schema.Number,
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
  OrbPressed: {},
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

function base64ToBlobUrl(wavB64: string): string {
  const bin = atob(wavB64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }))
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
  private turns: Array<PrivateTurnItem> = []
  private seq = 0
  private lastLevelEmitMs = 0

  subscribe(fn: (patch: Partial<SarahPrivateModel>) => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit(patch: Partial<SarahPrivateModel>): void {
    for (const fn of this.listeners) fn(patch)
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
          this.revokeAudioUrl()
          this.emit({ activity: this.live ? "listening" : "idle" })
        }
        el.onerror = () => {
          this.speaking = false
          this.revokeAudioUrl()
          this.emit({ activity: this.live ? "listening" : "idle" })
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

  /**
   * Clicking the big Presence Orb:
   * - If idle: starts microphone listening immediately.
   * - If speaking: interrupts Sarah and listens again.
   * - If listening with recorded speech: immediately sends recorded audio to Sarah.
   * - If listening with no speech yet: stops listening cleanly.
   */
  async handleOrbPress(): Promise<void> {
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
          const now = Date.now()
          if (now - this.lastLevelEmitMs >= 75) {
            this.lastLevelEmitMs = now
            this.emit({ inputLevel: this.muted || this.busy || this.speaking ? 0 : level })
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
      this.emit({
        connecting: false,
        live: true,
        muted: false,
        activity: "listening",
        inputLevel: 0,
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
        inputLevel: 0,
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
      this.emit({ live: false, connecting: false, muted: false, inputLevel: 0, recordedChunksCount: 0 })
      const { wavBytes } = encodePcm16ChunksToWavBytes(pending, 16_000)
      void this.runTurn({ audioWavBase64: bytesToBase64(wavBytes) })
      return
    }

    this.stopAudioPlayback()
    this.busy = false
    this.emit({
      live: false,
      connecting: false,
      muted: false,
      activity: "idle",
      inputLevel: 0,
      recordedChunksCount: 0
    })
  }

  toggleMute(): void {
    this.muted = !this.muted
    this.input?.setMuted(this.muted)
    this.emit(this.muted ? { muted: true, inputLevel: 0 } : { muted: false })
  }

  private stopAudioPlayback(): void {
    this.speaking = false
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
    this.emit({ activity: this.live ? "listening" : "idle", recordedChunksCount: 0 })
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
    this.emit({ recordedChunksCount: 0, inputLevel: 0 })
    if (copy.length < 3) return
    const { wavBytes } = encodePcm16ChunksToWavBytes(copy, 16_000)
    void this.runTurn({ audioWavBase64: bytesToBase64(wavBytes) })
  }

  /**
   * `BrowserAudioInput` delivers perceptually boosted RMS in `[0, 1]` via
   * `Math.pow(rawRms * 3.8, 0.72)` where quiet room noise is ~0.03-0.07
   * and normal speech is ~0.18-0.75. We track an adaptive noise floor for
   * hands-free VAD AND retain `manualChunks` so tapping the orb or End
   * immediately sends recorded audio without ever discarding speech.
   */
  private handleMicChunk(pcm16B64: string, level: number): void {
    if (!this.live || this.muted || this.busy) return

    // Avoid self-echo while Sarah is speaking; user can tap orb or Interrupt to cut in.
    if (this.speaking) return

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

    // Auto-send after ~1.1s of pause or 20s max utterance
    if (this.silentChunks >= 11 || this.speechChunks.length >= 200) {
      this.flushAndSend(this.speechChunks)
    }
  }

  async runTurn(payload: { readonly audioWavBase64?: string; readonly text?: string }): Promise<void> {
    this.unlockAudio()
    const seq = ++this.seq
    this.busy = true
    this.emit({ activity: "thinking", inputLevel: 0, error: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/sarah-private/turn", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ ...payload, voicePreset: this.preset })
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        userText?: string
        reply?: string
        audioWavBase64?: string | null
        ttfaMs?: number
      }
      if (seq !== this.seq) return
      if (!res.ok || !json.ok) {
        this.busy = false
        this.emit({
          activity: this.live ? "listening" : "idle",
          error: json.error ?? `HTTP ${res.status}`
        })
        return
      }
      const now = Date.now()
      const next = [...this.turns]
      if (json.userText) {
        next.push({
          id: `u_${now}_${seq}`,
          role: "user",
          text: json.userText,
          final: true,
          timestampMs: now
        })
      }
      if (json.reply) {
        next.push({
          id: `a_${now}_${seq}`,
          role: "assistant",
          text: json.reply,
          final: true,
          timestampMs: now + 1
        })
      }
      this.turns = next.slice(-40)
      this.busy = false
      this.emit({ turns: this.turns })

      if (json.audioWavBase64 && typeof window !== "undefined") {
        await this.playWavBase64(json.audioWavBase64)
      } else {
        this.emit({ activity: this.live ? "listening" : "idle" })
      }
    } catch (err) {
      recordNonFatalError("sarah-private-turn", err)
      this.busy = false
      this.emit({
        activity: this.live ? "listening" : "idle",
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  private async playWavBase64(wavB64: string): Promise<void> {
    try {
      this.stopAudioPlayback()
      const url = base64ToBlobUrl(wavB64)
      this.activeAudioUrl = url
      if (!this.audioEl) {
        this.unlockAudio()
      }
      const el = this.audioEl
      if (!el) {
        this.emit({ activity: this.live ? "listening" : "idle" })
        return
      }
      this.speaking = true
      this.emit({ activity: "speaking" })
      el.src = url
      el.currentTime = 0
      await el.play()
    } catch (err) {
      recordNonFatalError("sarah-private-play", err)
      this.speaking = false
      this.revokeAudioUrl()
      this.emit({
        activity: this.live ? "listening" : "idle",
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
            void privateController.handleOrbPress()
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
    inputLevel: 0,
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
    OrbPressed: ($) => {
      void privateController.handleOrbPress()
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
      void privateController.runTurn({ text })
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

    const orbState: PresenceOrbState = model.muted ? "muted" : model.activity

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
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              padding: "12px 0"
            })
            .children(
              PresenceOrbButton(h, {
                state: orbState,
                level: model.inputLevel,
                size: 168,
                press: {
                  onPress: SarahPrivateMsg.OrbPressed(),
                  label: "Sarah",
                  testId: "sarah-private-orb-btn"
                }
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
