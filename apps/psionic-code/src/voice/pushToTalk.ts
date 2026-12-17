/**
 * Layer 2 — Hold-Spacebar Push-to-Talk & `/voice` Toggle State Machine.
 *
 * Implements R2-24 (S2-41, S2-44):
 * - Hold-spacebar push-to-talk supporting BOTH:
 *   1. Native Kitty keyboard protocol press/repeat/release events, AND
 *   2. Auto-repeat release timeout fallback (default 650ms) with warmup-space stripping
 *      for terminals without Kitty key-release reporting.
 * - Toggle mode (`/voice` start/stop) and `/voice` subcommand parser (`on|off|status|lang <code>`)
 * - States: `idle` -> `warmup` -> `recording` -> `processing` -> `idle` (plus `error`)
 * - Immediate cancellation (`Esc`, `cancel()`, terminal blur) with monotonic ticket gating
 *   so late async capture or STT completions can never leak into the composer
 * - Max recording duration cutoff (default 60s, matching `runtime/dictation/dictation-policy.coax`)
 * - Clean idempotent `dispose()` with zero leaked timers or open mic handles
 */
import {
  createLocalAudioCaptureAdapter,
  type AudioCaptureAdapter,
  type AudioCaptureError,
  type AudioCaptureHandle,
  type CapturedAudioClip,
  type LocalAudioCaptureOptions,
  type MicPreflightResult
} from "./audioCapture.ts"
import {
  LocalMetalSttClient,
  joinDictatedTranscript,
  normalizeVoiceLanguage,
  type LocalSttStreamSession,
  type NormalizedVoiceLanguage,
  type SttErrorEvent,
  type SttFinalEvent,
  type SttPartialEvent
} from "./streamStt.ts"
import {
  VoiceWaveformHudController,
  type VoiceHudSnapshot
} from "./waveformHud.ts"

export type PushToTalkState = "idle" | "warmup" | "recording" | "processing" | "error"
export type PushToTalkMode = "hold" | "toggle"

export type PushToTalkKeyEventType = "press" | "repeat" | "release"

export interface PushToTalkKeyEvent {
  readonly name: string
  readonly sequence?: string | undefined
  readonly eventType?: PushToTalkKeyEventType | undefined
  readonly repeat?: boolean | undefined
  readonly ctrl?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly alt?: boolean | undefined
  readonly shift?: boolean | undefined
  /** Override whether this terminal emits Kitty key-release events. */
  readonly supportsKittyRelease?: boolean | undefined
}

export type PushToTalkKeyAction =
  | "none"
  | "warmup-started"
  | "recording-started"
  | "hold-continued"
  | "released-tap"
  | "released-commit"
  | "cancelled"

export interface PushToTalkKeyResult {
  readonly consumed: boolean
  readonly action: PushToTalkKeyAction
  /** Number of warmup spacebar characters the composer should strip when hold confirms. */
  readonly stripWarmupSpaces: number
}

export interface VoiceTranscriptEvent {
  readonly kind: "partial" | "final" | "clear"
  readonly ticket: number
  readonly text: string
  readonly rawText?: string | undefined
  readonly language: string
}

export interface PushToTalkSnapshot {
  readonly state: PushToTalkState
  readonly mode: PushToTalkMode
  readonly enabled: boolean
  readonly language: NormalizedVoiceLanguage
  readonly ticket: number
  readonly elapsedMs: number
  readonly rms: number
  readonly interimText: string
  readonly lastTranscript: string | undefined
  readonly lastError: string | undefined
  readonly hud: VoiceHudSnapshot
  readonly disposed: boolean
}

export interface PushToTalkTimerScheduler {
  readonly setTimeout: (fn: () => void, ms: number) => unknown
  readonly clearTimeout: (handle: unknown) => void
}

export const DEFAULT_WARMUP_MS = 250
export const DEFAULT_AUTO_RELEASE_MS = 650

export interface PushToTalkOptions {
  /** Whether hold-spacebar push-to-talk is armed (default: `true`). */
  readonly enabled?: boolean | undefined
  /** Whether the terminal supports Kitty key-release events (default: `false`). */
  readonly supportsKittyRelease?: boolean | undefined
  /** Minimum hold duration before warmup promotes to recording (default: `250ms`). */
  readonly warmupMs?: number | undefined
  /** Auto-release timeout when Kitty key-release is unavailable (default: `650ms`). */
  readonly autoReleaseMs?: number | undefined
  /** Number of space repeats in fallback mode that also confirms a hold (default: `2`). */
  readonly minRepeatsForHold?: number | undefined
  /** Maximum recording length before auto-finalizing (default: `60_000ms`). */
  readonly maxDurationMs?: number | undefined
  /** Initial language code or BCP-47 tag (default: `"auto"`). */
  readonly language?: string | undefined
  /** Code-aware normalization toggle (default: `true`). */
  readonly codeAware?: boolean | undefined
  /** Optional audio capture adapter (defaults to `createLocalAudioCaptureAdapter()`). */
  readonly captureAdapter?: AudioCaptureAdapter | undefined
  /** Optional local capture options forwarded when `captureAdapter` defaults to `createLocalAudioCaptureAdapter()`. */
  readonly captureOptions?: LocalAudioCaptureOptions | undefined
  /** Optional local Metal STT client. */
  readonly sttClient?: LocalMetalSttClient | undefined
  /** Optional HUD controller (created automatically if omitted). */
  readonly hudController?: VoiceWaveformHudController | undefined
  readonly prefersReducedMotion?: boolean | undefined
  /** Require speech activity before calling STT on final clip (default: `false` when mock clip has no samples). */
  readonly requireSpeechActivity?: boolean | undefined
  readonly now?: (() => number) | undefined
  readonly timers?: PushToTalkTimerScheduler | undefined
  readonly onStateChange?: ((snapshot: PushToTalkSnapshot) => void) | undefined
  readonly onTranscript?: ((event: VoiceTranscriptEvent) => void) | undefined
  /** Invoked when `"warmup" -> "recording"` confirms a hold gesture and warmup space(s) should be removed from composer. */
  readonly onStripWarmupSpaces?: ((count: number) => void) | undefined
  readonly onError?: ((message: string, code?: string) => void) | undefined
}

export type VoiceSlashCommand =
  | { readonly action: "toggle" }
  | { readonly action: "enable" }
  | { readonly action: "disable" }
  | { readonly action: "stop" }
  | { readonly action: "cancel" }
  | { readonly action: "status" }
  | { readonly action: "languages" }
  | { readonly action: "set-language"; readonly language: NormalizedVoiceLanguage; readonly rawInput: string }
  | { readonly action: "invalid"; readonly message: string }

/**
 * Parses `/voice` slash command arguments for `4A` command registry wiring.
 */
export function parseVoiceSlashArgs(rawArgs?: string | undefined): VoiceSlashCommand {
  const trimmed = (rawArgs ?? "").trim()
  if (!trimmed) return { action: "toggle" }
  const parts = trimmed.split(/\s+/)
  const first = (parts[0] ?? "").toLowerCase()
  const rest = parts.slice(1).join(" ").trim()

  switch (first) {
    case "on":
    case "enable":
    case "start":
      return { action: "enable" }
    case "off":
    case "disable":
      return { action: "disable" }
    case "toggle":
      return { action: "toggle" }
    case "stop":
    case "done":
      return { action: "stop" }
    case "cancel":
    case "abort":
      return { action: "cancel" }
    case "status":
    case "info":
      return { action: "status" }
    case "langs":
    case "languages":
      return { action: "languages" }
    case "lang":
    case "language": {
      if (!rest) {
        return {
          action: "invalid",
          message: "Usage: /voice lang <code|auto> (e.g. /voice lang en-US, /voice lang ja, /voice lang auto)"
        }
      }
      const normalized = normalizeVoiceLanguage(rest)
      if (!normalized.supported) {
        return {
          action: "invalid",
          message: `Unsupported voice language '${rest}'. Run '/voice languages' to see all 23 supported languages.`
        }
      }
      return { action: "set-language", language: normalized, rawInput: rest }
    }
    default: {
      // Allow `/voice en` or `/voice ja-JP` shorthand when it matches a known language.
      const maybeLang = normalizeVoiceLanguage(trimmed)
      if (maybeLang.supported && !maybeLang.isAuto) {
        return { action: "set-language", language: maybeLang, rawInput: trimmed }
      }
      return {
        action: "invalid",
        message: `Unknown /voice subcommand '${first}'. Try: /voice [on|off|stop|cancel|status|lang <code>|languages]`
      }
    }
  }
}

export interface VoiceComposerAnchor {
  readonly baseBefore: string
  readonly baseAfter: string
  readonly active: boolean
}

/**
 * Helper for cursor-anchored live interim & final transcript splicing into a composer draft.
 */
export function applyVoiceDraftUpdate(
  anchor: VoiceComposerAnchor,
  transcriptText: string
): { readonly text: string; readonly cursorOffset: number } {
  const joined = joinDictatedTranscript(anchor.baseBefore, transcriptText, anchor.baseAfter)
  return {
    text: joined.text,
    cursorOffset: joined.cursorOffset
  }
}

/**
 * Removes up to `count` trailing warmup space characters immediately before `cursorOffset`
 * (or from the end of `text` when `cursorOffset` is omitted) when hold-spacebar promotes
 * `"warmup" -> "recording"`.
 */
export function stripTrailingWarmupSpaces(
  text: string,
  count: number,
  cursorOffset = text.length
): { readonly text: string; readonly cursorOffset: number; readonly stripped: number } {
  const target = Math.max(0, Math.floor(count))
  const clampedCursor = Math.max(0, Math.min(text.length, Math.floor(cursorOffset)))
  if (target === 0 || text.length === 0) {
    return { text, cursorOffset: clampedCursor, stripped: 0 }
  }
  let removeStart = clampedCursor
  let stripped = 0
  while (stripped < target && removeStart > 0 && text[removeStart - 1] === " ") {
    removeStart -= 1
    stripped += 1
  }
  if (stripped === 0) {
    return { text, cursorOffset: clampedCursor, stripped: 0 }
  }
  return {
    text: `${text.slice(0, removeStart)}${text.slice(clampedCursor)}`,
    cursorOffset: removeStart,
    stripped
  }
}

function isSpaceKey(key: PushToTalkKeyEvent): boolean {
  const name = key.name.toLowerCase()
  return name === "space" || name === " " || key.sequence === " "
}

function isEscapeKey(key: PushToTalkKeyEvent): boolean {
  const name = key.name.toLowerCase()
  return name === "escape" || name === "esc" || key.sequence === "\x1b"
}

export class PushToTalkController {
  private readonly warmupMs: number
  private readonly autoReleaseMs: number
  private readonly minRepeatsForHold: number
  private readonly maxDurationMs: number
  private readonly codeAware: boolean
  private readonly requireSpeechActivity: boolean
  private readonly captureAdapter: AudioCaptureAdapter
  private readonly sttClient: LocalMetalSttClient | undefined
  private readonly hud: VoiceWaveformHudController
  private readonly now: () => number
  private readonly timers: PushToTalkTimerScheduler
  private readonly listeners = new Set<(snapshot: PushToTalkSnapshot) => void>()
  private readonly onTranscript: ((event: VoiceTranscriptEvent) => void) | undefined
  private readonly onStripWarmupSpaces: ((count: number) => void) | undefined
  private readonly onError: ((message: string, code?: string) => void) | undefined

  private supportsKittyRelease: boolean
  private enabled: boolean
  private state: PushToTalkState = "idle"
  private mode: PushToTalkMode = "hold"
  private language: NormalizedVoiceLanguage
  private ticket = 0
  private stateStartedAt = 0
  private warmupStartedAt = 0
  private warmupRepeatCount = 0
  private warmupSpacesInserted = 0
  private rms = 0
  private interimText = ""
  private lastTranscript: string | undefined
  private lastCapturedClip: CapturedAudioClip | undefined
  private lastError: string | undefined
  private disposed = false

  private warmupTimer: unknown | undefined
  private autoReleaseTimer: unknown | undefined
  private maxDurationTimer: unknown | undefined

  private captureHandle: AudioCaptureHandle | undefined
  private sttSession: LocalSttStreamSession | undefined
  private pendingStartPromise: Promise<void> | undefined
  private pendingFinalizePromise: Promise<SttFinalEvent | undefined> | undefined

  constructor(options: PushToTalkOptions = {}) {
    this.enabled = options.enabled ?? true
    this.supportsKittyRelease = options.supportsKittyRelease ?? false
    this.warmupMs = Math.max(50, Math.floor(options.warmupMs ?? DEFAULT_WARMUP_MS))
    this.autoReleaseMs = Math.max(50, Math.floor(options.autoReleaseMs ?? DEFAULT_AUTO_RELEASE_MS))
    this.minRepeatsForHold = Math.max(1, Math.floor(options.minRepeatsForHold ?? 2))
    this.maxDurationMs = Math.max(1_000, Math.floor(options.maxDurationMs ?? 60_000))
    this.codeAware = options.codeAware ?? true
    this.requireSpeechActivity = options.requireSpeechActivity ?? false
    this.language = normalizeVoiceLanguage(options.language)
    this.now = options.now ?? (() => Date.now())
    this.captureAdapter =
      options.captureAdapter ??
      createLocalAudioCaptureAdapter({
        maxDurationMs: this.maxDurationMs,
        now: this.now,
        ...options.captureOptions
      })
    this.sttClient = options.sttClient
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => {
        const t = setTimeout(fn, ms)
        t.unref?.()
        return t
      },
      clearTimeout: (handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>)
      }
    }
    this.hud =
      options.hudController ??
      new VoiceWaveformHudController({
        prefersReducedMotion: options.prefersReducedMotion,
        now: this.now
      })
    if (options.onStateChange) {
      this.listeners.add(options.onStateChange)
    }
    this.onTranscript = options.onTranscript
    this.onStripWarmupSpaces = options.onStripWarmupSpaces
    this.onError = options.onError
  }

  subscribe(listener: (snapshot: PushToTalkSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState(): PushToTalkState {
    return this.state
  }

  getMode(): PushToTalkMode {
    return this.mode
  }

  isEnabled(): boolean {
    return this.enabled
  }

  isDisposed(): boolean {
    return this.disposed
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) return
    this.enabled = enabled
    if (!enabled && this.state !== "idle") {
      this.cancel("disabled")
      return
    }
    this.emitSnapshot()
  }

  setSupportsKittyRelease(supported: boolean): void {
    if (this.disposed) return
    this.supportsKittyRelease = supported
  }

  setLanguage(input: string): NormalizedVoiceLanguage {
    const normalized = normalizeVoiceLanguage(input)
    if (normalized.supported) {
      this.language = normalized
      this.hud.setPhase(this.state, { language: normalized.code })
      this.emitSnapshot()
    }
    return normalized
  }

  getLanguage(): NormalizedVoiceLanguage {
    return this.language
  }

  getCaptureAdapter(): AudioCaptureAdapter {
    return this.captureAdapter
  }

  getAutoReleaseMs(): number {
    return this.autoReleaseMs
  }

  getWarmupSpacesInserted(): number {
    return this.warmupSpacesInserted
  }

  getLastCapturedClip(): CapturedAudioClip | undefined {
    return this.lastCapturedClip
  }

  /**
   * Returns `true` while an active hold-spacebar gesture is in `warmup` or `recording`.
   */
  isHoldSpaceActive(): boolean {
    return (
      !this.disposed &&
      this.enabled &&
      (this.state === "warmup" || (this.state === "recording" && this.mode === "hold"))
    )
  }

  /**
   * Determines whether `chatApp.ts` should route a composer spacebar key event into
   * `PushToTalkController.handleKey(...)`.
   *
   * Unlike checking `composerPlainText.length === 0` alone (which deadlocks after
   * fallback press #1 inserts a single warmup space), this stays `true` throughout
   * `warmup` and `recording` as well as when the composer contains only the warmup
   * space(s) inserted during the current hold gesture.
   */
  shouldRouteComposerKey(keyName: string, composerPlainText = ""): boolean {
    if (this.disposed || !this.enabled) return false
    const lower = keyName.toLowerCase()
    const isSpace = lower === "space" || keyName === " "
    if (!isSpace) return false
    if (
      composerPlainText.length === 0 ||
      this.state === "warmup" ||
      this.state === "recording"
    ) {
      return true
    }
    if (
      this.warmupSpacesInserted > 0 &&
      composerPlainText.length <= this.warmupSpacesInserted &&
      /^ +$/.test(composerPlainText)
    ) {
      return true
    }
    return false
  }

  async runPreflight(): Promise<MicPreflightResult> {
    return this.captureAdapter.preflight()
  }

  getSnapshot(): PushToTalkSnapshot {
    const elapsedMs =
      this.state === "idle" || this.stateStartedAt <= 0
        ? 0
        : Math.max(0, this.now() - this.stateStartedAt)
    return {
      state: this.state,
      mode: this.mode,
      enabled: this.enabled,
      language: this.language,
      ticket: this.ticket,
      elapsedMs,
      rms: this.rms,
      interimText: this.interimText,
      lastTranscript: this.lastTranscript,
      lastError: this.lastError,
      hud: this.hud.getSnapshot(),
      disposed: this.disposed
    }
  }

  /**
   * Advances HUD animations (processing spinner or gentle waveform decay).
   */
  tickHud(): VoiceHudSnapshot {
    this.hud.tick()
    return this.hud.getSnapshot()
  }

  /**
   * Primary keyboard entry point for hold-spacebar push-to-talk and `Esc` cancellation.
   */
  handleKey(key: PushToTalkKeyEvent): PushToTalkKeyResult {
    if (this.disposed) {
      return { consumed: false, action: "none", stripWarmupSpaces: 0 }
    }

    if (isEscapeKey(key) && this.state !== "idle") {
      this.cancel("escape")
      return { consumed: true, action: "cancelled", stripWarmupSpaces: 0 }
    }

    if (!this.enabled) {
      return { consumed: false, action: "none", stripWarmupSpaces: 0 }
    }

    if (key.ctrl || key.meta || key.alt || !isSpaceKey(key)) {
      return { consumed: false, action: "none", stripWarmupSpaces: 0 }
    }

    const kitty = key.supportsKittyRelease ?? this.supportsKittyRelease
    const eventType: PushToTalkKeyEventType =
      key.eventType ?? (key.repeat ? "repeat" : "press")

    if (kitty) {
      return this.handleKittySpaceKey(eventType)
    }
    return this.handleFallbackSpaceKey(eventType)
  }

  private handleKittySpaceKey(eventType: PushToTalkKeyEventType): PushToTalkKeyResult {
    if (eventType === "press") {
      if (this.state === "idle" || this.state === "error") {
        this.beginWarmup(true)
        return { consumed: true, action: "warmup-started", stripWarmupSpaces: 0 }
      }
      if (this.state === "warmup" || (this.state === "recording" && this.mode === "hold")) {
        return { consumed: true, action: "hold-continued", stripWarmupSpaces: 0 }
      }
      return { consumed: false, action: "none", stripWarmupSpaces: 0 }
    }

    if (eventType === "repeat") {
      if (this.state === "warmup") {
        this.warmupRepeatCount += 1
        if (this.now() - this.warmupStartedAt >= this.warmupMs) {
          this.promoteWarmupToRecording("hold")
          return { consumed: true, action: "recording-started", stripWarmupSpaces: 0 }
        }
        return { consumed: true, action: "hold-continued", stripWarmupSpaces: 0 }
      }
      if (this.state === "recording" && this.mode === "hold") {
        return { consumed: true, action: "hold-continued", stripWarmupSpaces: 0 }
      }
      return { consumed: false, action: "none", stripWarmupSpaces: 0 }
    }

    // eventType === "release"
    if (this.state === "warmup") {
      this.warmupSpacesInserted = 0
      this.clearAllTimers()
      this.transitionTo("idle", { clearError: true })
      return { consumed: false, action: "released-tap", stripWarmupSpaces: 0 }
    }

    if (this.state === "recording" && this.mode === "hold") {
      void this.finishRecording()
      return { consumed: true, action: "released-commit", stripWarmupSpaces: 0 }
    }

    return { consumed: false, action: "none", stripWarmupSpaces: 0 }
  }

  private handleFallbackSpaceKey(eventType: PushToTalkKeyEventType): PushToTalkKeyResult {
    if (eventType === "release") {
      if (this.state === "warmup") {
        this.warmupSpacesInserted = 0
        this.clearAllTimers()
        this.transitionTo("idle", { clearError: true })
        return { consumed: false, action: "released-tap", stripWarmupSpaces: 0 }
      }
      if (this.state === "recording" && this.mode === "hold") {
        void this.finishRecording()
        return { consumed: true, action: "released-commit", stripWarmupSpaces: 0 }
      }
      return { consumed: false, action: "none", stripWarmupSpaces: 0 }
    }

    if (this.state === "idle" || this.state === "error") {
      this.beginWarmup(false)
      // Composer keeps the single space if it turns out to be a short tap; if hold confirms,
      // `stripWarmupSpaces` and `onStripWarmupSpaces` remove the initial warmup space.
      return { consumed: false, action: "warmup-started", stripWarmupSpaces: 0 }
    }

    if (this.state === "warmup") {
      this.warmupRepeatCount += 1
      this.armAutoReleaseTimer()
      const elapsed = this.now() - this.warmupStartedAt
      if (elapsed >= this.warmupMs || this.warmupRepeatCount >= this.minRepeatsForHold) {
        const toStrip = Math.max(1, this.warmupSpacesInserted)
        this.promoteWarmupToRecording("hold")
        return { consumed: true, action: "recording-started", stripWarmupSpaces: toStrip }
      }
      return { consumed: true, action: "hold-continued", stripWarmupSpaces: 0 }
    }

    if (this.state === "recording" && this.mode === "hold") {
      this.armAutoReleaseTimer()
      return { consumed: true, action: "hold-continued", stripWarmupSpaces: 0 }
    }

    return { consumed: false, action: "none", stripWarmupSpaces: 0 }
  }

  /**
   * Toggle `/voice` dictation mode:
   * - If `idle` or `error`: starts recording immediately in `"toggle"` mode.
   * - If `recording`: finishes recording and transcribes.
   * - If `warmup`: promotes immediately to `"toggle"` recording.
   */
  async toggle(): Promise<PushToTalkState> {
    if (this.disposed) return this.state
    if (this.state === "idle" || this.state === "error") {
      this.promoteWarmupToRecording("toggle")
      await this.pendingStartPromise
      return this.state
    }
    if (this.state === "warmup") {
      this.promoteWarmupToRecording("toggle")
      await this.pendingStartPromise
      return this.state
    }
    if (this.state === "recording") {
      await this.finishRecording()
      return this.state
    }
    return this.state
  }

  /**
   * Explicitly stops an active recording (both hold and toggle modes) and waits for transcription.
   */
  async stop(): Promise<SttFinalEvent | undefined> {
    if (this.disposed) return undefined
    if (this.state === "warmup") {
      this.warmupSpacesInserted = 0
      this.clearAllTimers()
      this.transitionTo("idle", { clearError: true })
      return undefined
    }
    if (this.state === "recording") {
      return this.finishRecording()
    }
    if (this.state === "processing" && this.pendingFinalizePromise) {
      return this.pendingFinalizePromise
    }
    return undefined
  }

  /**
   * Cancels any active warmup, recording, or in-flight STT processing and returns cleanly to `idle`.
   */
  cancel(_reason = "cancelled"): void {
    if (this.disposed) return
    this.ticket += 1
    this.warmupSpacesInserted = 0
    this.clearAllTimers()
    const hadInterim = this.interimText.length > 0
    this.interimText = ""
    this.rms = 0

    const session = this.sttSession
    this.sttSession = undefined
    session?.cancel()

    const handle = this.captureHandle
    this.captureHandle = undefined
    if (handle) {
      void handle.abort().catch(() => {
        // ignore abort errors during cancellation
      })
    }

    this.pendingStartPromise = undefined
    this.pendingFinalizePromise = undefined

    if (hadInterim) {
      this.onTranscript?.({
        kind: "clear",
        ticket: this.ticket,
        text: "",
        language: this.language.code
      })
    }

    this.transitionTo("idle", { clearError: true })
  }

  /**
   * Handles terminal focus loss cleanly so a held key cannot stick the microphone open.
   */
  onBlur(): void {
    if (this.disposed) return
    if (this.state === "warmup") {
      this.cancel("blur")
      return
    }
    if (this.state === "recording" && this.mode === "hold") {
      void this.finishRecording()
    }
  }

  /**
   * Allows manual injection of an RMS level when driving the controller without an internal adapter.
   */
  pushRms(level: number): void {
    if (this.disposed || this.state !== "recording") return
    this.rms = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0))
    this.hud.pushRms(this.rms)
    this.emitSnapshot()
  }

  /**
   * Awaits any in-flight start or finalize promises (handy for deterministic tests and shutdown).
   */
  async flushPending(): Promise<void> {
    if (this.pendingStartPromise) {
      await this.pendingStartPromise
    }
    if (this.pendingFinalizePromise) {
      await this.pendingFinalizePromise
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.cancel("dispose")
    this.hud.dispose()
    this.listeners.clear()
    this.disposed = true
  }

  // -------------------------------------------------------------------------
  // Internal state transitions & capture/STT orchestration
  // -------------------------------------------------------------------------

  private beginWarmup(isKitty: boolean): void {
    this.clearAllTimers()
    this.mode = "hold"
    this.warmupStartedAt = this.now()
    this.warmupRepeatCount = 0
    this.warmupSpacesInserted = isKitty ? 0 : 1
    this.rms = 0
    this.interimText = ""
    this.transitionTo("warmup", { clearError: true })

    if (isKitty) {
      this.warmupTimer = this.timers.setTimeout(() => {
        this.warmupTimer = undefined
        if (this.disposed || this.state !== "warmup") return
        this.promoteWarmupToRecording("hold")
      }, this.warmupMs)
    } else {
      // Fallback: if no repeat arrives within autoReleaseMs, treat initial space as a normal tap.
      this.armAutoReleaseTimer()
    }
  }

  private armAutoReleaseTimer(): void {
    if (this.autoReleaseTimer !== undefined) {
      this.timers.clearTimeout(this.autoReleaseTimer)
      this.autoReleaseTimer = undefined
    }
    this.autoReleaseTimer = this.timers.setTimeout(() => {
      this.autoReleaseTimer = undefined
      if (this.disposed) return
      if (this.state === "warmup") {
        // Single short space tap — no repeat arrived; leave the single space in composer.
        this.warmupSpacesInserted = 0
        this.transitionTo("idle", { clearError: true })
        return
      }
      if (this.state === "recording" && this.mode === "hold") {
        void this.finishRecording()
      }
    }, this.autoReleaseMs)
  }

  private promoteWarmupToRecording(mode: PushToTalkMode): void {
    if (this.disposed) return
    this.clearAllTimers()
    const spacesToStrip = this.warmupSpacesInserted
    this.warmupSpacesInserted = 0
    this.ticket += 1
    const activeTicket = this.ticket
    this.mode = mode
    this.rms = 0
    this.interimText = ""
    if (spacesToStrip > 0) {
      this.onStripWarmupSpaces?.(spacesToStrip)
    }
    this.transitionTo("recording", { clearError: true })

    if (mode === "hold" && !this.supportsKittyRelease) {
      this.armAutoReleaseTimer()
    }

    this.maxDurationTimer = this.timers.setTimeout(() => {
      this.maxDurationTimer = undefined
      if (this.disposed || this.ticket !== activeTicket || this.state !== "recording") return
      void this.finishRecording()
    }, this.maxDurationMs)

    this.pendingStartPromise = this.startCaptureAndStt(activeTicket)
  }

  private async startCaptureAndStt(activeTicket: number): Promise<void> {
    let sttSession: LocalSttStreamSession | undefined
    if (this.sttClient) {
      sttSession = this.sttClient.startStream(
        {
          onPartial: (ev: SttPartialEvent) => {
            if (this.disposed || this.ticket !== activeTicket) return
            this.interimText = ev.normalizedText
            this.onTranscript?.({
              kind: "partial",
              ticket: activeTicket,
              text: ev.normalizedText,
              rawText: ev.text,
              language: ev.language
            })
            this.emitSnapshot()
          },
          onError: (ev: SttErrorEvent) => {
            if (this.disposed || this.ticket !== activeTicket) return
            this.enterError(ev.message, ev.code)
          }
        },
        {
          language: this.language.code,
          codeAware: this.codeAware
        }
      )
      this.sttSession = sttSession
    }

    try {
      const handle = await this.captureAdapter.start({
        onChunk: (chunk) => {
          if (this.disposed || this.ticket !== activeTicket) return
          this.rms = chunk.rms
          this.hud.pushRms(chunk.rms)
          sttSession?.pushAudioChunk(chunk)
          this.emitSnapshot()
        },
        onError: (err: AudioCaptureError) => {
          if (this.disposed || this.ticket !== activeTicket) return
          const msg = err.remediation ? `${err.message} ${err.remediation}` : err.message
          this.enterError(msg, err.code)
        }
      })

      if (this.disposed || this.ticket !== activeTicket || this.state !== "recording") {
        // Cancelled or superseded while capture was starting
        sttSession?.cancel()
        await handle.abort().catch(() => {})
        return
      }
      this.captureHandle = handle
    } catch (err) {
      if (this.disposed || this.ticket !== activeTicket) return
      sttSession?.cancel()
      this.sttSession = undefined
      const captureErr = err as Partial<AudioCaptureError>
      const baseMsg = err instanceof Error ? err.message : String(err)
      const fullMsg = captureErr.remediation ? `${baseMsg} ${captureErr.remediation}` : baseMsg
      this.enterError(fullMsg, captureErr.code)
    }
  }

  private async finishRecording(): Promise<SttFinalEvent | undefined> {
    if (this.disposed || this.state !== "recording") return undefined
    const activeTicket = this.ticket
    this.clearAllTimers()
    this.transitionTo("processing", { clearError: true })

    const run = async (): Promise<SttFinalEvent | undefined> => {
      if (this.pendingStartPromise) {
        await this.pendingStartPromise
      }
      if (this.disposed || this.ticket !== activeTicket) return undefined

      const handle = this.captureHandle
      this.captureHandle = undefined

      let clip: CapturedAudioClip | undefined
      if (handle) {
        try {
          clip = await handle.stop()
          this.lastCapturedClip = clip
        } catch (err) {
          if (this.disposed || this.ticket !== activeTicket) return undefined
          this.enterError(err instanceof Error ? err.message : String(err), "CAPTURE_STOP_ERROR")
          return undefined
        }
      }

      if (this.disposed || this.ticket !== activeTicket) return undefined

      if (this.requireSpeechActivity && clip && !clip.speechDetected) {
        const session = this.sttSession
        this.sttSession = undefined
        session?.cancel()
        this.interimText = ""
        this.transitionTo("idle", { clearError: true })
        return undefined
      }

      const session = this.sttSession
      this.sttSession = undefined
      if (!session) {
        this.transitionTo("idle", { clearError: true })
        return undefined
      }

      const finalEvent = await session.finalize(clip)
      if (this.disposed || this.ticket !== activeTicket) return undefined

      if (finalEvent) {
        this.lastTranscript = finalEvent.normalizedText
        this.interimText = ""
        this.onTranscript?.({
          kind: "final",
          ticket: activeTicket,
          text: finalEvent.normalizedText,
          rawText: finalEvent.rawText,
          language: finalEvent.language
        })
        this.transitionTo("idle", { clearError: true })
        return finalEvent
      }

      // If `onError` already moved state to `"error"`, keep that error visible; otherwise return to idle.
      if (this.state === "processing") {
        this.transitionTo("idle", { clearError: false })
      }
      return undefined
    }

    const promise = run()
    this.pendingFinalizePromise = promise
    try {
      return await promise
    } finally {
      if (this.pendingFinalizePromise === promise) {
        this.pendingFinalizePromise = undefined
      }
    }
  }

  private enterError(message: string, code?: string): void {
    this.clearAllTimers()
    const handle = this.captureHandle
    this.captureHandle = undefined
    if (handle) {
      void handle.abort().catch(() => {})
    }
    const session = this.sttSession
    this.sttSession = undefined
    session?.cancel()

    this.lastError = message
    this.rms = 0
    this.interimText = ""
    this.transitionTo("error", { errorMessage: message })
    this.onError?.(message, code)
  }

  private transitionTo(
    next: PushToTalkState,
    opts?: {
      readonly clearError?: boolean | undefined
      readonly errorMessage?: string | undefined
    }
  ): void {
    this.state = next
    this.stateStartedAt = next === "idle" ? 0 : this.now()
    if (opts?.clearError) {
      this.lastError = undefined
    }
    const backendLabel = this.sttClient ? `local ${this.sttClient.getEngine()}` : "local"
    this.hud.setPhase(next, {
      mode: this.mode,
      language: this.language.code,
      backendLabel,
      errorMessage: opts?.errorMessage ?? this.lastError
    })
    this.emitSnapshot()
  }

  private clearAllTimers(): void {
    if (this.warmupTimer !== undefined) {
      this.timers.clearTimeout(this.warmupTimer)
      this.warmupTimer = undefined
    }
    if (this.autoReleaseTimer !== undefined) {
      this.timers.clearTimeout(this.autoReleaseTimer)
      this.autoReleaseTimer = undefined
    }
    if (this.maxDurationTimer !== undefined) {
      this.timers.clearTimeout(this.maxDurationTimer)
      this.maxDurationTimer = undefined
    }
  }

  private emitSnapshot(): void {
    if (this.disposed) return
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }
}
