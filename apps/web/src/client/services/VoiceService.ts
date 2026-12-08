import { Context, Effect, Layer, Option, Schema } from "effect"
import {
  DEFAULT_VOICE_SETTINGS,
  StreamingSpeechChunker,
  cleanVoiceTranscript,
  normalizeVoiceSettings,
  normalizeVoiceState,
  sanitizeTextForSpeech,
  type VoiceHostKind,
  type VoiceModeState,
  type VoiceSettings,
  type VoiceSnapshot
} from "@openagentsinc/shared/voice.ts"
import { BrowserStorage } from "./BrowserStorage.ts"
import { invokeDesktopRpc, isDesktopHost, subscribeDesktopEvents } from "./DesktopBridge.ts"
import {
  invokeMobileRpc,
  isMobileHost,
  subscribeMobileEvents,
  triggerMobileHaptic
} from "./MobileBridge.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export type VoiceEvent =
  | { readonly kind: "snapshot"; readonly snapshot: VoiceSnapshot }
  | { readonly kind: "partial"; readonly text: string }
  | { readonly kind: "final"; readonly text: string }
  | { readonly kind: "autoSubmit"; readonly text: string }
  | { readonly kind: "bargeIn" }

export interface VoiceTestAdapter {
  readonly host?: VoiceHostKind | undefined
  readonly supported?: boolean | undefined
  readonly startDictation?: () => Promise<void> | void
  readonly stopDictation?: () => Promise<void> | void
  readonly startDuplex?: () => Promise<void> | void
  readonly stopDuplex?: () => Promise<void> | void
  readonly speakText?: (text: string, messageId?: string) => Promise<void> | void
  readonly feedAssistantStream?: (itemId: string, fullText: string, complete: boolean) => void
  readonly stopSpeaking?: () => Promise<void> | void
  readonly saveSettings?: (settings: VoiceSettings) => Promise<void> | void
}

interface SpeechRecognitionResultItem {
  readonly transcript: string
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean
  readonly 0?: SpeechRecognitionResultItem
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number
  readonly results: {
    readonly length: number
    readonly [index: number]: SpeechRecognitionResult | undefined
  }
}

interface SpeechRecognitionErrorEventLike {
  readonly error?: string
  readonly message?: string
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onstart: (() => void) | null
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike
}

const STORAGE_KEY = "oa.voice.settings.v1"

const StoredVoiceSettingsWireSchema = Schema.Record(Schema.String, Schema.Unknown)

const PersistedVoiceSettingsSchema = Schema.Struct({
  autoSpeak: Schema.Boolean,
  speechRate: Schema.Number,
  vadSilenceCommitMs: Schema.Number,
  bargeInSensitivity: Schema.Literals(["low", "normal", "high"]),
  microphoneDeviceId: Schema.String,
  silenceFiltering: Schema.Boolean,
  removeFillerWords: Schema.Boolean,
  customDictionary: Schema.Array(Schema.String)
})

const loadPersistedSettings = (): VoiceSettings => {
  const parsedOpt = BrowserStorage.getSchemaItem(STORAGE_KEY, StoredVoiceSettingsWireSchema)
  if (Option.isNone(parsedOpt)) return DEFAULT_VOICE_SETTINGS
  return normalizeVoiceSettings(parsedOpt.value as Partial<VoiceSettings>)
}

const persistSettings = (settings: VoiceSettings): void => {
  BrowserStorage.setSchemaItem(STORAGE_KEY, PersistedVoiceSettingsSchema, settings)
}

const getSpeechRecognitionCtor = (): SpeechRecognitionCtor | null => {
  if (typeof window === "undefined") return null
  const g = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null
}

const hasWebSpeechSynthesis = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.speechSynthesis !== "undefined" &&
  typeof SpeechSynthesisUtterance !== "undefined"

class VoiceController {
  private testAdapter: VoiceTestAdapter | null = null
  private listeners = new Set<(ev: VoiceEvent) => void>()
  private bridgeUnsub: (() => void) | null = null
  private bridgeKind: VoiceHostKind | null = null
  private settings: VoiceSettings = loadPersistedSettings()
  private state: VoiceModeState = "off"
  private duplexActive = false
  private level = 0
  private partial = ""
  private error: string | null = null
  private speakingMessageId: string | null = null

  // Web Speech API state
  private recognition: SpeechRecognitionLike | null = null
  private webAccumulatedFinal = ""
  private webVadTimer: ReturnType<typeof setTimeout> | null = null
  private chunker = new StreamingSpeechChunker()
  private speechQueue: Array<string> = []
  private webSpeaking = false
  private lastFedItemId: string | null = null
  private lastFedLength = -1
  private lastFedComplete = false

  setTestAdapter(adapter: VoiceTestAdapter | null): void {
    this.testAdapter = adapter
    if (adapter === null) {
      this.resetInternalState()
    } else {
      this.emitSnapshot()
    }
  }

  /** Helper for deterministic unit & UI tests to simulate incoming voice events. */
  emitTestEvent(ev: VoiceEvent): void {
    if (ev.kind === "snapshot") {
      this.state = ev.snapshot.state
      this.duplexActive = ev.snapshot.duplexActive
      this.level = ev.snapshot.level
      this.partial = ev.snapshot.partial
      this.error = ev.snapshot.error
      this.speakingMessageId = ev.snapshot.speakingMessageId
      this.settings = normalizeVoiceSettings(ev.snapshot.settings)
    } else if (ev.kind === "partial") {
      this.partial = ev.text
    } else if (ev.kind === "final") {
      this.partial = ""
    } else if (ev.kind === "autoSubmit") {
      this.partial = ""
      this.state = this.duplexActive ? "thinking" : "off"
    } else if (ev.kind === "bargeIn") {
      this.speakingMessageId = null
      this.state = this.duplexActive ? "listening" : "off"
    }
    this.emit(ev)
    if (ev.kind !== "snapshot") {
      this.emitSnapshot()
    }
  }

  private resetInternalState(): void {
    this.clearWebVadTimer()
    try {
      this.recognition?.abort()
    } catch (err) { recordNonFatalError("VoiceService", err) }
    this.recognition = null
    this.webAccumulatedFinal = ""
    this.speechQueue = []
    this.webSpeaking = false
    this.chunker.reset()
    this.lastFedItemId = null
    this.lastFedLength = -1
    this.lastFedComplete = false
    this.state = "off"
    this.duplexActive = false
    this.level = 0
    this.partial = ""
    this.error = null
    this.speakingMessageId = null
    this.settings = loadPersistedSettings()
  }

  detectHost(): VoiceHostKind {
    if (this.testAdapter?.host) return this.testAdapter.host
    if (isDesktopHost()) return "desktop"
    if (isMobileHost()) return "mobile"
    return "web"
  }

  isSupported(): boolean {
    if (this.testAdapter?.supported !== undefined) return this.testAdapter.supported
    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") return true
    return getSpeechRecognitionCtor() !== null || hasWebSpeechSynthesis()
  }

  getSettings(): VoiceSettings {
    return this.settings
  }

  getSnapshot(): VoiceSnapshot {
    return {
      state: this.state,
      duplexActive: this.duplexActive,
      level: this.level,
      partial: this.partial,
      error: this.error,
      speakingMessageId: this.speakingMessageId,
      host: this.detectHost(),
      supported: this.isSupported(),
      settings: this.settings
    }
  }

  private emit(ev: VoiceEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(ev)
      } catch (err) { recordNonFatalError("VoiceService", err) }
    }
  }

  private emitSnapshot(): void {
    this.emit({ kind: "snapshot", snapshot: this.getSnapshot() })
  }

  private ensureNativeBridgeSubscription(): void {
    const host = this.detectHost()
    if (this.testAdapter !== null || host === "web") {
      if (this.bridgeUnsub) {
        this.bridgeUnsub()
        this.bridgeUnsub = null
        this.bridgeKind = null
      }
      return
    }
    if (this.bridgeUnsub && this.bridgeKind === host) return
    this.bridgeUnsub?.()
    this.bridgeKind = host
    const handler = (ev: { readonly topic: string; readonly payload: unknown }) => {
      if (!ev.topic.startsWith("voice.")) return
      const payload =
        typeof ev.payload === "object" && ev.payload !== null
          ? (ev.payload as Record<string, unknown>)
          : {}
      if (ev.topic === "voice.stateChanged") {
        this.state = normalizeVoiceState(payload["state"])
        if (typeof payload["duplexActive"] === "boolean") {
          this.duplexActive = payload["duplexActive"]
        }
        if (typeof payload["error"] === "string" && payload["error"].length > 0) {
          this.error = payload["error"]
        } else if (this.state !== "error") {
          this.error = null
        }
        if (this.state !== "speaking") {
          this.speakingMessageId = null
        }
        if (this.state === "off") {
          this.partial = ""
          this.level = 0
        }
        this.emitSnapshot()
        return
      }
      if (ev.topic === "voice.level") {
        const lvl = typeof payload["level"] === "number" ? payload["level"] : 0
        this.level = Math.min(1, Math.max(0, lvl))
        this.emitSnapshot()
        return
      }
      if (ev.topic === "voice.partialTranscript") {
        const text = typeof payload["text"] === "string" ? payload["text"] : ""
        this.partial = text
        this.emit({ kind: "partial", text })
        this.emitSnapshot()
        return
      }
      if (ev.topic === "voice.finalTranscript") {
        const text = typeof payload["text"] === "string" ? payload["text"].trim() : ""
        this.partial = ""
        if (text.length > 0) {
          this.emit({ kind: "final", text })
        }
        this.emitSnapshot()
        return
      }
      if (ev.topic === "voice.autoSubmit") {
        const text = typeof payload["text"] === "string" ? payload["text"].trim() : ""
        this.partial = ""
        if (text.length > 0) {
          this.state = "thinking"
          this.emit({ kind: "autoSubmit", text })
        }
        this.emitSnapshot()
        return
      }
      if (ev.topic === "voice.bargeIn") {
        this.speakingMessageId = null
        this.state = this.duplexActive ? "listening" : "off"
        this.emit({ kind: "bargeIn" })
        this.emitSnapshot()
      }
    }
    this.bridgeUnsub =
      host === "desktop" ? subscribeDesktopEvents(handler) : subscribeMobileEvents(handler)
  }

  subscribe(listener: (ev: VoiceEvent) => void): () => void {
    this.ensureNativeBridgeSubscription()
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private async invokeHostRpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const host = this.detectHost()
    if (host === "desktop") {
      return invokeDesktopRpc<T>(method, params, 15_000)
    }
    return invokeMobileRpc<T>(method, params, 15_000)
  }

  async syncFromHost(): Promise<VoiceSnapshot> {
    this.ensureNativeBridgeSubscription()
    if (this.testAdapter !== null || this.detectHost() === "web") {
      return this.getSnapshot()
    }
    try {
      const res = await this.invokeHostRpc<Record<string, unknown>>("voice.getState", {})
      if (res && typeof res === "object") {
        this.state = normalizeVoiceState(res["state"])
        if (typeof res["duplexActive"] === "boolean") {
          this.duplexActive = res["duplexActive"]
        }
        if (typeof res["error"] === "string" && res["error"].length > 0) {
          this.error = res["error"]
        }
        if (typeof res["settings"] === "object" && res["settings"] !== null) {
          this.settings = normalizeVoiceSettings(res["settings"] as Partial<VoiceSettings>)
          persistSettings(this.settings)
        }
      }
      this.emitSnapshot()
    } catch (err) { recordNonFatalError("VoiceService", err) }
    return this.getSnapshot()
  }

  async toggleDictation(): Promise<VoiceSnapshot> {
    this.ensureNativeBridgeSubscription()
    if (this.state === "dictating") {
      return this.stopDictation()
    }
    return this.startDictation()
  }

  async startDictation(): Promise<VoiceSnapshot> {
    this.ensureNativeBridgeSubscription()
    this.error = null
    this.partial = ""
    if (this.duplexActive) {
      await this.stopDuplex()
    }
    if (this.testAdapter !== null) {
      this.state = "dictating"
      this.level = 0.35
      this.emitSnapshot()
      await this.testAdapter.startDictation?.()
      return this.getSnapshot()
    }
    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      if (host === "mobile") triggerMobileHaptic("light")
      try {
        await this.invokeHostRpc("voice.startDictation", {})
        this.state = "dictating"
        this.emitSnapshot()
      } catch (err) {
        this.state = "error"
        this.error = err instanceof Error ? err.message : String(err)
        this.emitSnapshot()
      }
      return this.getSnapshot()
    }
    this.startWebRecognition(false)
    return this.getSnapshot()
  }

  async stopDictation(): Promise<VoiceSnapshot> {
    if (this.testAdapter !== null) {
      this.state = "off"
      this.level = 0
      this.partial = ""
      this.emitSnapshot()
      await this.testAdapter.stopDictation?.()
      return this.getSnapshot()
    }
    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      try {
        await this.invokeHostRpc("voice.stopDictation", {})
      } catch (err) { recordNonFatalError("VoiceService", err) }
      this.state = "off"
      this.level = 0
      this.partial = ""
      this.emitSnapshot()
      return this.getSnapshot()
    }
    this.stopWebRecognition(true)
    return this.getSnapshot()
  }

  async toggleDuplex(): Promise<VoiceSnapshot> {
    this.ensureNativeBridgeSubscription()
    if (this.duplexActive) {
      return this.stopDuplex()
    }
    return this.startDuplex()
  }

  async startDuplex(): Promise<VoiceSnapshot> {
    this.ensureNativeBridgeSubscription()
    this.error = null
    this.partial = ""
    if (this.testAdapter !== null) {
      this.duplexActive = true
      this.state = "listening"
      this.level = 0.25
      this.emitSnapshot()
      await this.testAdapter.startDuplex?.()
      return this.getSnapshot()
    }
    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      if (host === "mobile") triggerMobileHaptic("medium")
      try {
        await this.invokeHostRpc("voice.startDuplex", {
          speechRate: this.settings.speechRate,
          vadSilenceCommitMs: this.settings.vadSilenceCommitMs
        })
        this.duplexActive = true
        this.state = "listening"
        this.emitSnapshot()
      } catch (err) {
        this.duplexActive = false
        this.state = "error"
        this.error = err instanceof Error ? err.message : String(err)
        this.emitSnapshot()
      }
      return this.getSnapshot()
    }
    this.duplexActive = true
    this.startWebRecognition(true)
    return this.getSnapshot()
  }

  async stopDuplex(): Promise<VoiceSnapshot> {
    this.duplexActive = false
    await this.stopSpeaking()
    if (this.testAdapter !== null) {
      this.state = "off"
      this.level = 0
      this.partial = ""
      this.emitSnapshot()
      await this.testAdapter.stopDuplex?.()
      return this.getSnapshot()
    }
    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      try {
        await this.invokeHostRpc("voice.stopDuplex", {})
      } catch (err) { recordNonFatalError("VoiceService", err) }
      this.state = "off"
      this.level = 0
      this.partial = ""
      this.emitSnapshot()
      return this.getSnapshot()
    }
    this.stopWebRecognition(false)
    this.state = "off"
    this.level = 0
    this.partial = ""
    this.emitSnapshot()
    return this.getSnapshot()
  }

  async speakText(text: string, messageId?: string): Promise<void> {
    const cleaned = sanitizeTextForSpeech(text)
    if (cleaned.length === 0) return

    // Toggle off if clicking the same currently speaking message
    if (messageId && this.speakingMessageId === messageId && this.state === "speaking") {
      await this.stopSpeaking()
      return
    }

    await this.stopSpeaking()
    this.speakingMessageId = messageId ?? null
    this.state = "speaking"
    this.error = null
    this.emitSnapshot()

    if (this.testAdapter !== null) {
      await this.testAdapter.speakText?.(cleaned, messageId)
      return
    }

    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      try {
        await this.invokeHostRpc("voice.speakText", {
          text: cleaned,
          rate: this.settings.speechRate,
          ...(messageId ? { messageId } : {})
        })
      } catch (err) {
        this.speakingMessageId = null
        this.state = this.duplexActive ? "listening" : "error"
        this.error = err instanceof Error ? err.message : String(err)
        this.emitSnapshot()
      }
      return
    }

    if (!hasWebSpeechSynthesis()) {
      this.speakingMessageId = null
      this.state = "error"
      this.error = "Browser speech synthesis is unavailable in this environment."
      this.emitSnapshot()
      return
    }

    this.enqueueWebSpeech([cleaned], messageId ?? null)
  }

  /**
   * Streams assistant reply deltas into TTS when Live Voice Duplex or Auto-Speak
   * is active. Deduplicated by `(itemId, fullText.length, complete)` so calling
   * from reactive renders is safe and zero-overhead.
   */
  feedAssistantStream(itemId: string, fullText: string, complete: boolean): void {
    if (!this.duplexActive && !this.settings.autoSpeak) return
    if (
      this.lastFedItemId === itemId &&
      this.lastFedLength === fullText.length &&
      this.lastFedComplete === complete
    ) {
      return
    }
    this.lastFedItemId = itemId
    this.lastFedLength = fullText.length
    this.lastFedComplete = complete

    if (this.testAdapter !== null) {
      this.testAdapter.feedAssistantStream?.(itemId, fullText, complete)
      return
    }

    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      void this.invokeHostRpc("voice.feedAssistantStream", {
        itemId,
        fullText,
        complete
      }).catch((err) => { recordNonFatalError("VoiceService", err) })
      return
    }

    const sentences = this.chunker.feedFullText(itemId, fullText, complete)
    if (sentences.length > 0) {
      this.enqueueWebSpeech(sentences, itemId)
    }
  }

  async stopSpeaking(): Promise<void> {
    this.speechQueue = []
    this.webSpeaking = false
    this.speakingMessageId = null

    if (this.testAdapter !== null) {
      this.state = this.duplexActive ? "listening" : this.state === "speaking" ? "off" : this.state
      this.emitSnapshot()
      await this.testAdapter.stopSpeaking?.()
      return
    }

    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      try {
        await this.invokeHostRpc("voice.stopSpeaking", {})
      } catch (err) { recordNonFatalError("VoiceService", err) }
      if (this.state === "speaking") {
        this.state = this.duplexActive ? "listening" : "off"
        this.emitSnapshot()
      }
      return
    }

    if (hasWebSpeechSynthesis()) {
      try {
        window.speechSynthesis.cancel()
      } catch (err) { recordNonFatalError("VoiceService", err) }
    }
    if (this.state === "speaking") {
      this.state = this.duplexActive ? "listening" : "off"
      this.emitSnapshot()
    }
  }

  async stopAll(): Promise<VoiceSnapshot> {
    if (this.duplexActive) {
      return this.stopDuplex()
    }
    if (this.state === "dictating") {
      return this.stopDictation()
    }
    await this.stopSpeaking()
    this.state = "off"
    this.error = null
    this.partial = ""
    this.level = 0
    this.emitSnapshot()
    return this.getSnapshot()
  }

  async saveSettings(patch: Partial<VoiceSettings>): Promise<VoiceSettings> {
    this.settings = normalizeVoiceSettings({ ...this.settings, ...patch })
    persistSettings(this.settings)
    this.emitSnapshot()
    if (this.testAdapter !== null) {
      await this.testAdapter.saveSettings?.(this.settings)
      return this.settings
    }
    const host = this.detectHost()
    if (host === "desktop" || host === "mobile") {
      void this.invokeHostRpc("voice.saveSettings", { ...this.settings }).catch((err) => { recordNonFatalError("VoiceService", err) })
    }
    return this.settings
  }

  private clearWebVadTimer(): void {
    if (this.webVadTimer !== null) {
      clearTimeout(this.webVadTimer)
      this.webVadTimer = null
    }
  }

  private startWebRecognition(duplex: boolean): void {
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      this.duplexActive = false
      this.state = "error"
      this.error = "Speech recognition requires Chrome, Safari, or OpenAgents Desktop / iOS."
      this.emitSnapshot()
      return
    }

    this.stopWebRecognition(false)
    this.webAccumulatedFinal = ""
    this.partial = ""
    this.error = null

    try {
      const rec = new Ctor()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US"

      rec.onstart = () => {
        this.state = duplex ? "listening" : "dictating"
        this.level = 0.25
        this.emitSnapshot()
      }

      rec.onresult = (ev) => {
        let interim = ""
        let gotFinal = ""
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const res = ev.results[i]
          const transcript = res?.[0]?.transcript ?? ""
          if (!transcript) continue
          if (res?.isFinal) {
            gotFinal += `${transcript} `
          } else {
            interim += transcript
          }
        }

        // Barge-in: if user speaks while assistant TTS is playing in duplex mode, cut TTS immediately!
        if (duplex && (this.webSpeaking || this.state === "speaking")) {
          if (interim.trim().length > 0 || gotFinal.trim().length > 0) {
            void this.stopSpeaking()
            this.emit({ kind: "bargeIn" })
          }
        }

        if (gotFinal.trim().length > 0) {
          this.webAccumulatedFinal = [this.webAccumulatedFinal, gotFinal.trim()]
            .filter((s) => s.length > 0)
            .join(" ")
        }
        const combined = [this.webAccumulatedFinal, interim.trim()]
          .filter((s) => s.length > 0)
          .join(" ")
        this.partial = combined
        this.level = combined.length > 0 ? 0.65 : 0.25
        this.emit({ kind: "partial", text: combined })
        this.emitSnapshot()

        if (duplex && combined.length > 0) {
          this.clearWebVadTimer()
          this.webVadTimer = setTimeout(() => {
            const committed = cleanVoiceTranscript(this.partial, this.settings)
            this.webAccumulatedFinal = ""
            this.partial = ""
            if (committed.length > 0 && this.duplexActive) {
              this.state = "thinking"
              this.level = 0.1
              this.emit({ kind: "autoSubmit", text: committed })
              this.emitSnapshot()
            }
          }, this.settings.vadSilenceCommitMs)
        }
      }

      rec.onerror = (ev) => {
        const code = ev.error ?? "voice-error"
        if (code === "no-speech" && duplex && this.duplexActive) {
          return
        }
        this.clearWebVadTimer()
        this.duplexActive = false
        this.state = "error"
        this.level = 0
        this.error =
          code === "not-allowed" || code === "service-not-allowed"
            ? "Microphone permission was denied."
            : ev.message || `Speech recognition error (${code}).`
        this.emitSnapshot()
      }

      rec.onend = () => {
        this.clearWebVadTimer()
        if (duplex && this.duplexActive && this.state !== "error") {
          // Keep Live Voice session alive across browser recognition timeouts
          try {
            rec.start()
            return
          } catch (err) { recordNonFatalError("VoiceService", err) }
        }
        if (!duplex && this.state === "dictating") {
          const rawCommitted = [this.webAccumulatedFinal, this.partial].find((s) => s.trim().length > 0) ?? ""
          const committed = cleanVoiceTranscript(rawCommitted, this.settings)
          this.webAccumulatedFinal = ""
          this.partial = ""
          this.state = "off"
          this.level = 0
          if (committed.length > 0) {
            this.emit({ kind: "final", text: committed })
          }
          this.emitSnapshot()
        }
      }

      this.recognition = rec
      this.state = duplex ? "listening" : "dictating"
      this.level = 0.2
      this.emitSnapshot()
      rec.start()
    } catch (err) {
      this.duplexActive = false
      this.state = "error"
      this.error = err instanceof Error ? err.message : String(err)
      this.emitSnapshot()
    }
  }

  private stopWebRecognition(emitFinal: boolean): void {
    this.clearWebVadTimer()
    const committed = cleanVoiceTranscript(
      this.partial || this.webAccumulatedFinal,
      this.settings
    )
    const rec = this.recognition
    this.recognition = null
    if (rec) {
      rec.onend = null
      rec.onerror = null
      rec.onresult = null
      try {
        rec.stop()
      } catch (err) { recordNonFatalError("VoiceService", err) }
    }
    this.webAccumulatedFinal = ""
    this.partial = ""
    this.level = 0
    if (!this.duplexActive) {
      this.state = this.webSpeaking ? "speaking" : "off"
    }
    if (emitFinal && committed.length > 0) {
      this.emit({ kind: "final", text: committed })
    }
    this.emitSnapshot()
  }

  private enqueueWebSpeech(sentences: ReadonlyArray<string>, messageId: string | null): void {
    if (!hasWebSpeechSynthesis() || sentences.length === 0) return
    this.speechQueue.push(...sentences)
    if (messageId) {
      this.speakingMessageId = messageId
    }
    if (!this.webSpeaking) {
      this.pumpWebSpeechQueue()
    }
  }

  private pumpWebSpeechQueue(): void {
    if (!hasWebSpeechSynthesis()) {
      this.speechQueue = []
      this.webSpeaking = false
      return
    }
    const next = this.speechQueue.shift()
    if (!next) {
      this.webSpeaking = false
      this.speakingMessageId = null
      this.state = this.duplexActive ? "listening" : "off"
      this.level = this.duplexActive ? 0.2 : 0
      this.emitSnapshot()
      return
    }
    this.webSpeaking = true
    this.state = "speaking"
    this.level = 0.5
    this.emitSnapshot()

    try {
      const utter = new SpeechSynthesisUtterance(next)
      utter.rate = this.settings.speechRate
      utter.onend = () => {
        this.pumpWebSpeechQueue()
      }
      utter.onerror = () => {
        this.pumpWebSpeechQueue()
      }
      window.speechSynthesis.speak(utter)
    } catch {
      this.webSpeaking = false
      this.speechQueue = []
      this.speakingMessageId = null
      this.state = this.duplexActive ? "listening" : "off"
      this.emitSnapshot()
    }
  }
}

export const voiceService = new VoiceController()
export const setVoiceTestAdapter = (adapter: VoiceTestAdapter | null): void => {
  voiceService.setTestAdapter(adapter)
}

export class VoiceControllerService extends Context.Service<
  VoiceControllerService,
  VoiceController
>()("@openagentsinc/web/VoiceControllerService") {}

export const makeVoiceControllerLayer = (
  controller?: VoiceController
): Layer.Layer<VoiceControllerService> =>
  Layer.effect(
    VoiceControllerService,
    Effect.acquireRelease(
      Effect.sync(() => controller ?? new VoiceController()),
      (ctrl) =>
        Effect.tryPromise({
          try: () => ctrl.stopAll(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )
