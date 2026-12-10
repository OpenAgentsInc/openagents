import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Alert, Button, Icon, Input, Select } from "@openagentsinc/ui"
import {
  BrowserAudioInput,
  BrowserAudioOutput,
  encodePcm16ChunksToWavBytes
} from "@openagentsinc/voice"

const DEFAULT_PRESET = "kokoro:af_sarah*0.60+af_kore*0.40"

const VoiceOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String
})

const PrivateTurnItem = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  meta: Schema.String
})
type PrivateTurnItem = typeof PrivateTurnItem.Type

const SarahPrivateModel = Schema.Struct({
  gate: Schema.Literals(["loading", "signed_out", "forbidden", "ready"]),
  gpuSummary: Schema.String,
  voicePreset: Schema.String,
  voiceOptions: Schema.Array(VoiceOption),
  live: Schema.Boolean,
  muted: Schema.Boolean,
  activity: Schema.Literals(["idle", "listening", "thinking", "speaking"]),
  draft: Schema.String,
  error: Schema.NullOr(Schema.String),
  turns: Schema.Array(PrivateTurnItem)
})
type SarahPrivateModel = typeof SarahPrivateModel.Type

const SarahPrivateMsg = UiSchema.TaggedEnum({
  Patched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  DraftChanged: { value: Schema.String },
  PresetChanged: { value: Schema.String },
  ToggledLive: {},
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

function wavBase64ToPcm24kBase64(wavB64: string): string {
  const bin = atob(wavB64)
  if (bin.length <= 44) return wavB64
  return btoa(bin.slice(44))
}

class SarahPrivateController {
  private readonly listeners = new Set<(patch: Partial<SarahPrivateModel>) => void>()
  private input: BrowserAudioInput | null = null
  private output: BrowserAudioOutput | null = null
  private preset = DEFAULT_PRESET
  private live = false
  private muted = false
  private busy = false
  private inSpeech = false
  private silentChunks = 0
  private bargeCount = 0
  private readonly preRoll: Array<string> = []
  private speechChunks: Array<string> = []
  private turns: Array<PrivateTurnItem> = []
  private seq = 0

  subscribe(fn: (patch: Partial<SarahPrivateModel>) => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit(patch: Partial<SarahPrivateModel>): void {
    for (const fn of this.listeners) fn(patch)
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

  async toggleLive(): Promise<void> {
    if (this.live) {
      await this.stopLive()
      return
    }
    this.output = new BrowserAudioOutput({
      onStateChange: (playing) => {
        if (!this.live) return
        this.emit({ activity: playing ? "speaking" : this.busy ? "thinking" : "listening" })
      }
    })
    this.input = new BrowserAudioInput({ targetSampleRate: 16_000, chunkMs: 100 })
    try {
      await this.input.start({
        onLevel: () => {},
        onChunk: (pcm16B64, rms) => this.handleMicChunk(pcm16B64, rms)
      })
      this.live = true
      this.muted = false
      this.emit({ live: true, muted: false, activity: "listening", error: null })
    } catch (err) {
      recordNonFatalError("sarah-private-mic", err)
      this.live = true
      this.emit({
        live: true,
        activity: "listening",
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async stopLive(): Promise<void> {
    this.live = false
    this.busy = false
    this.inSpeech = false
    this.speechChunks = []
    this.preRoll.length = 0
    await this.input?.stop().catch((err) => recordNonFatalError("sarah-private-stop-in", err))
    await this.output?.close().catch((err) => recordNonFatalError("sarah-private-stop-out", err))
    this.input = null
    this.output = null
    this.emit({ live: false, muted: false, activity: "idle" })
  }

  toggleMute(): void {
    this.muted = !this.muted
    this.input?.setMuted(this.muted)
    this.emit({ muted: this.muted })
  }

  interrupt(): void {
    this.output?.flush()
    this.busy = false
    this.inSpeech = false
    this.speechChunks = []
    this.emit({ activity: this.live ? "listening" : "idle" })
  }

  async reset(): Promise<void> {
    this.interrupt()
    this.turns = []
    this.emit({ turns: [], error: null })
    await defaultApiHttpBoundary
      .fetch("/api/sarah-private/reset", { method: "POST" })
      .catch((err) => recordNonFatalError("sarah-private-reset", err))
  }

  private handleMicChunk(pcm16B64: string, rms: number): void {
    if (!this.live || this.muted) return
    if (this.busy) return

    if (rms >= 0.05 && this.output) {
      this.bargeCount += 1
      if (this.bargeCount >= 2) {
        this.bargeCount = 0
        this.output.flush()
      }
    } else {
      this.bargeCount = 0
    }

    this.preRoll.push(pcm16B64)
    if (this.preRoll.length > 3) this.preRoll.shift()

    if (!this.inSpeech) {
      if (rms >= 0.018) {
        this.inSpeech = true
        this.silentChunks = 0
        this.speechChunks = [...this.preRoll]
      }
      return
    }

    this.speechChunks.push(pcm16B64)
    if (rms < 0.013) this.silentChunks += 1
    else this.silentChunks = 0

    if (this.silentChunks >= 9 || this.speechChunks.length >= 200) {
      const chunks = this.speechChunks
      this.inSpeech = false
      this.silentChunks = 0
      this.speechChunks = []
      if (chunks.length < 4) return
      const { wavBytes } = encodePcm16ChunksToWavBytes(chunks, 16_000)
      void this.runTurn({ audioWavBase64: bytesToBase64(wavBytes) })
    }
  }

  async runTurn(payload: { readonly audioWavBase64?: string; readonly text?: string }): Promise<void> {
    const seq = ++this.seq
    this.busy = true
    this.emit({ activity: "thinking", error: null })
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
        sampleRateHz?: number
        ttfaMs?: number
        ttsVoice?: string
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
      const next = [...this.turns]
      if (json.userText) {
        next.push({ id: `u_${Date.now()}_${seq}`, role: "user", text: json.userText, meta: "" })
      }
      if (json.reply) {
        const meta = json.ttfaMs ? `${Math.round(json.ttfaMs)}ms` : ""
        next.push({ id: `a_${Date.now()}_${seq}`, role: "assistant", text: json.reply, meta })
      }
      this.turns = next.slice(-40)
      this.busy = false
      this.emit({ turns: this.turns })

      if (json.audioWavBase64) {
        if (!this.output) {
          this.output = new BrowserAudioOutput({
            onStateChange: (playing) => {
              this.emit({ activity: playing ? "speaking" : this.live ? "listening" : "idle" })
            }
          })
        }
        this.emit({ activity: "speaking" })
        this.output.enqueuePcm16Base64(
          wavBase64ToPcm24kBase64(json.audioWavBase64),
          json.sampleRateHz ?? 24_000
        )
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
          void privateController.boot()
          return () => {
            unsub()
            void privateController.stopLive()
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
    muted: false,
    activity: "idle" as const,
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
    ToggledLive: ($) => {
      void privateController.toggleLive()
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
        .class("min-h-screen bg-surface text-primary flex items-center justify-center p-6")
        .children(Icon(h, { name: "audio-lines", size: 20 }))
    }
    if (model.gate === "signed_out") {
      return h.main
        .class("min-h-screen bg-surface text-primary flex flex-col items-center justify-center gap-4 p-6")
        .children(
          Button(h, {
            variant: "solid",
            color: "primary",
            onClick: SarahPrivateMsg.SignedInGoogle(),
            children: "Google"
          })
        )
    }
    if (model.gate === "forbidden") {
      return h.main
        .class("min-h-screen bg-surface text-primary flex items-center justify-center p-6")
        .children(h.span.class("text-secondary text-sm").children("404"))
    }

    return h.main
      .class("min-h-screen bg-surface text-primary flex flex-col items-center p-4")
      .attrs({ "data-testid": "sarah-private-page" })
      .children(
        h.div.class("w-full max-w-2xl flex flex-col gap-4 flex-1").children(
          h.header.class("flex items-center justify-between gap-2 border-b border-subtle pb-3").children(
            h.div.class("flex items-center gap-2").children(
              Icon(h, { name: "audio-lines", size: 16 }),
              model.gpuSummary
                ? h.span.class("text-xs text-secondary").children(model.gpuSummary)
                : null
            ),
            h.div.class("flex items-center gap-2").children(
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
                onClick: SarahPrivateMsg.ResetSession(),
                children: Icon(h, { name: "rotate-ccw", size: 14 })
              })
            )
          ),
          model.error ? Alert(h, { color: "danger", description: model.error }) : null,
          h.div.class("flex-1 flex flex-col gap-3 overflow-y-auto py-2").children(
            ...model.turns.map((t) =>
              h.div
                .key(t.id)
                .class("p-3 rounded-lg bg-subtle border border-subtle flex flex-col gap-1")
                .children(
                  h.div.class("flex items-center justify-between text-xs text-secondary").children(
                    h.span(t.role === "user" ? ">" : "#"),
                    t.meta ? h.span(t.meta) : null
                  ),
                  h.div.class("text-sm text-primary").children(t.text)
                )
            )
          ),
          h.div.class("flex items-center justify-center gap-2").children(
            Button(h, {
              variant: model.live ? "outline" : "solid",
              color: model.live ? "danger" : "primary",
              onClick: SarahPrivateMsg.ToggledLive(),
              children: Icon(h, { name: model.live ? "x" : "mic", size: 16 })
            }),
            model.live
              ? Button(h, {
                  variant: "outline",
                  color: "secondary",
                  onClick: SarahPrivateMsg.ToggledMute(),
                  children: Icon(h, { name: model.muted ? "mic-off" : "mic", size: 14 })
                })
              : null,
            model.activity === "speaking"
              ? Button(h, {
                  variant: "outline",
                  color: "secondary",
                  onClick: SarahPrivateMsg.Interrupted(),
                  children: Icon(h, { name: "volume-x", size: 14 })
                })
              : null
          ),
          h.form
            .class("flex items-center gap-2")
            .on("submit", () => SarahPrivateMsg.SubmittedText())
            .children(
              h.div.class("flex-1").children(
                Input(h, {
                  value: model.draft,
                  placeholder: "...",
                  onInput: (value) => SarahPrivateMsg.DraftChanged({ value })
                })
              ),
              Button(h, {
                type: "submit",
                loading: model.activity === "thinking",
                variant: "solid",
                color: "primary",
                children: Icon(h, { name: "send", size: 14 })
              })
            )
        )
      )
  }
})
