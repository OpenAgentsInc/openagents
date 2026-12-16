/**
 * Layer 7 — Animated 8-level Waveform Cursor & Recording/Processing HUD for `/voice`.
 *
 * Implements R2-24 / S2-43:
 * - 8-level Unicode block waveform (`▁▂▃▄▅▆▇█`) with rolling RMS history buffer & EMA smoothing
 * - Live recording elapsed timer (`0.0s`, `12.4s`, `1m 05s`)
 * - Warmup ("keep holding…"), recording ("listening…"), processing spinner ("Voice: processing…"),
 *   and error HUD render states
 * - Reduced-motion static indicator fallback (`prefersReducedMotion`)
 * - Both plain-text and `@opentui/core` `StyledText` outputs themed via `PsionicThemeTokens`
 */
import { StyledText, bold, dim, fg, type TextChunk } from "@opentui/core"
import { DARKLIT_PSIONIC_THEME, type PsionicThemeTokens } from "../tui/theme.ts"

export const WAVEFORM_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const
export type WaveformBlockGlyph = (typeof WAVEFORM_BLOCKS)[number]

export const VOICE_SPINNER_FRAMES = ["·", "✢", "✳", "✶", "✻", "✽"] as const

export const DEFAULT_WAVEFORM_BAR_COUNT = 8
export const DEFAULT_WAVEFORM_EMA_ALPHA = 0.4

export type VoiceHudPhase = "idle" | "warmup" | "recording" | "processing" | "error"

export interface VoiceHudRenderInput {
  readonly phase: VoiceHudPhase
  /** Rolling RMS bars (`0..1`), oldest -> newest. */
  readonly levels?: ReadonlyArray<number> | undefined
  /** Latest smoothed RMS (`0..1`) for single-cell waveform cursor. */
  readonly currentLevel?: number | undefined
  readonly elapsedMs?: number | undefined
  readonly language?: string | undefined
  readonly backendLabel?: string | undefined
  readonly mode?: "hold" | "toggle" | undefined
  readonly spinnerIndex?: number | undefined
  readonly errorMessage?: string | undefined
  readonly interimPreview?: string | undefined
  readonly prefersReducedMotion?: boolean | undefined
}

export interface VoiceHudSnapshot {
  readonly phase: VoiceHudPhase
  readonly visible: boolean
  readonly waveform: string
  readonly cursorGlyph: string
  readonly text: string
  readonly elapsedLabel: string
  readonly prefersReducedMotion: boolean
}

export interface WaveformMeterOptions {
  readonly barCount?: number | undefined
  readonly emaAlpha?: number | undefined
  readonly noiseFloor?: number | undefined
  readonly decayFactor?: number | undefined
}

export interface VoiceWaveformHudOptions extends WaveformMeterOptions {
  readonly prefersReducedMotion?: boolean | undefined
  readonly now?: (() => number) | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

/**
 * Resolves reduced-motion preference from explicit override or environment variables.
 */
export function resolvePrefersReducedMotion(
  explicit?: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (explicit !== undefined) return explicit
  const raw =
    env["PSIONIC_REDUCED_MOTION"] ??
    env["REDUCED_MOTION"] ??
    env["PREFERS_REDUCED_MOTION"] ??
    ""
  const normalized = raw.trim().toLowerCase()
  return normalized === "1" || normalized === "true" || normalized === "yes"
}

/**
 * Maps a normalized RMS level in `[0, 1]` to one of the 8 Unicode block glyphs (`▁`..`█`).
 */
export function levelToWaveformGlyph(level: number): WaveformBlockGlyph {
  if (!Number.isFinite(level) || level <= 0) return WAVEFORM_BLOCKS[0]
  const clamped = Math.max(0, Math.min(1, level))
  const idx = Math.min(
    WAVEFORM_BLOCKS.length - 1,
    Math.floor(clamped * WAVEFORM_BLOCKS.length)
  )
  return WAVEFORM_BLOCKS[idx] ?? WAVEFORM_BLOCKS[0]
}

/**
 * Formats recording/processing elapsed milliseconds cleanly for the compact voice HUD.
 */
export function formatVoiceElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s"
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`
  }
  const totalSec = Math.floor(ms / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}m ${String(secs).padStart(2, "0")}s`
}

/**
 * Rolling RMS history buffer with EMA smoothing and 8-level block rendering.
 */
export class WaveformMeter {
  private readonly barCount: number
  private readonly emaAlpha: number
  private readonly noiseFloor: number
  private readonly decayFactor: number
  private readonly history: Array<number>
  private smoothed = 0

  constructor(options: WaveformMeterOptions = {}) {
    this.barCount = Math.max(1, Math.min(64, Math.floor(options.barCount ?? DEFAULT_WAVEFORM_BAR_COUNT)))
    this.emaAlpha = Math.max(0.05, Math.min(1, options.emaAlpha ?? DEFAULT_WAVEFORM_EMA_ALPHA))
    this.noiseFloor = Math.max(0, Math.min(0.5, options.noiseFloor ?? 0.02))
    this.decayFactor = Math.max(0.1, Math.min(0.99, options.decayFactor ?? 0.82))
    this.history = new Array<number>(this.barCount).fill(0)
  }

  /**
   * Pushes a raw or perceptually scaled RMS sample in `[0, 1]` and returns the smoothed level.
   */
  pushRms(rawLevel: number): number {
    const finite = Number.isFinite(rawLevel) ? Math.max(0, Math.min(1, rawLevel)) : 0
    const gated = finite <= this.noiseFloor ? 0 : (finite - this.noiseFloor) / (1 - this.noiseFloor)
    this.smoothed = this.emaAlpha * gated + (1 - this.emaAlpha) * this.smoothed
    this.history.shift()
    this.history.push(this.smoothed)
    return this.smoothed
  }

  /**
   * Advances the rolling buffer by one silent/decay tick so bars smoothly relax between chunks.
   */
  decayTick(): number {
    this.smoothed = this.smoothed * this.decayFactor
    if (this.smoothed < 0.005) this.smoothed = 0
    this.history.shift()
    this.history.push(this.smoothed)
    return this.smoothed
  }

  getCurrentLevel(): number {
    return this.smoothed
  }

  getLevels(): ReadonlyArray<number> {
    return [...this.history]
  }

  renderBars(options?: { readonly prefersReducedMotion?: boolean | undefined }): string {
    if (options?.prefersReducedMotion) {
      return "●"
    }
    return this.history.map((v) => levelToWaveformGlyph(v)).join("")
  }

  renderCursorGlyph(options?: {
    readonly phase?: VoiceHudPhase | undefined
    readonly prefersReducedMotion?: boolean | undefined
  }): string {
    const phase = options?.phase ?? "recording"
    if (phase === "idle") return ""
    if (options?.prefersReducedMotion) {
      if (phase === "recording") return "●"
      if (phase === "processing") return "…"
      if (phase === "warmup") return "○"
      return "!"
    }
    if (phase === "recording") {
      return levelToWaveformGlyph(this.smoothed)
    }
    if (phase === "warmup") return WAVEFORM_BLOCKS[0]
    if (phase === "processing") return "…"
    return "!"
  }

  reset(): void {
    this.smoothed = 0
    this.history.fill(0)
  }
}

/**
 * Formats an array of RMS levels directly into an 8-level waveform string (or static fallback).
 */
export function renderWaveformString(
  levels: ReadonlyArray<number>,
  options?: {
    readonly barCount?: number | undefined
    readonly prefersReducedMotion?: boolean | undefined
  }
): string {
  if (options?.prefersReducedMotion) {
    return "●"
  }
  const barCount = Math.max(1, Math.floor(options?.barCount ?? (levels.length || DEFAULT_WAVEFORM_BAR_COUNT)))
  const padded: Array<number> = []
  if (levels.length >= barCount) {
    const slice = levels.slice(levels.length - barCount)
    for (const v of slice) padded.push(v)
  } else {
    const missing = barCount - levels.length
    for (let i = 0; i < missing; i += 1) padded.push(0)
    for (const v of levels) padded.push(v)
  }
  return padded.map((v) => levelToWaveformGlyph(v)).join("")
}

/**
 * Formats the voice HUD into a compact single-line plain-text summary (or `""` when idle).
 */
export function formatVoiceHudText(input: VoiceHudRenderInput): string {
  const reduced = resolvePrefersReducedMotion(input.prefersReducedMotion)
  if (input.phase === "idle") return ""

  const elapsed = formatVoiceElapsed(input.elapsedMs ?? 0)
  const langTag =
    input.language && input.language !== "auto" ? ` [${input.language}]` : ""
  const backendTag = input.backendLabel ? ` · ${input.backendLabel}` : ""

  switch (input.phase) {
    case "warmup": {
      const glyph = reduced ? "○" : WAVEFORM_BLOCKS[0]
      return `${glyph} Voice: keep holding…`
    }
    case "recording": {
      const bars = reduced
        ? "[REC]"
        : renderWaveformString(input.levels ?? [input.currentLevel ?? 0])
      const stopHint =
        input.mode === "toggle" ? "/voice to stop · Esc cancel" : "release to send · Esc cancel"
      return `${bars} listening… ${elapsed}${langTag}${backendTag} · ${stopHint}`
    }
    case "processing": {
      const frameIdx = Math.abs(Math.floor(input.spinnerIndex ?? 0)) % VOICE_SPINNER_FRAMES.length
      const spinner = reduced ? "…" : (VOICE_SPINNER_FRAMES[frameIdx] ?? "·")
      return `${spinner} Voice: processing… ${elapsed}${langTag}${backendTag} · Esc cancel`
    }
    case "error": {
      const msg = input.errorMessage?.trim() || "Voice dictation error"
      return `! Voice: ${msg}`
    }
  }
}

/**
 * Formats the voice HUD as an OpenTUI `StyledText` using semantic Darklit v2 theme tokens.
 */
export function formatVoiceHudStyledText(
  input: VoiceHudRenderInput,
  theme: PsionicThemeTokens = DARKLIT_PSIONIC_THEME
): StyledText {
  if (input.phase === "idle") {
    return new StyledText([])
  }

  const reduced = resolvePrefersReducedMotion(input.prefersReducedMotion)
  const elapsed = formatVoiceElapsed(input.elapsedMs ?? 0)
  const langTag =
    input.language && input.language !== "auto" ? ` [${input.language}]` : ""
  const backendTag = input.backendLabel ? ` · ${input.backendLabel}` : ""
  const chunks: Array<TextChunk> = []

  switch (input.phase) {
    case "warmup": {
      const glyph = reduced ? "○" : WAVEFORM_BLOCKS[0]
      chunks.push(fg(theme.text.accent)(`${glyph} `))
      chunks.push(fg(theme.text.secondary)("Voice: keep holding…"))
      break
    }
    case "recording": {
      const bars = reduced
        ? "[REC]"
        : renderWaveformString(input.levels ?? [input.currentLevel ?? 0])
      const stopHint =
        input.mode === "toggle" ? "/voice to stop · Esc cancel" : "release to send · Esc cancel"
      chunks.push(bold(fg(theme.feedback.error)(bars)))
      chunks.push(fg(theme.text.primary)(" listening… "))
      chunks.push(fg(theme.text.accent)(elapsed))
      if (langTag) chunks.push(fg(theme.text.muted)(langTag))
      if (backendTag) chunks.push(dim(fg(theme.text.muted)(backendTag)))
      chunks.push(dim(fg(theme.text.muted)(` · ${stopHint}`)))
      break
    }
    case "processing": {
      const frameIdx = Math.abs(Math.floor(input.spinnerIndex ?? 0)) % VOICE_SPINNER_FRAMES.length
      const spinner = reduced ? "…" : (VOICE_SPINNER_FRAMES[frameIdx] ?? "·")
      chunks.push(bold(fg(theme.text.accent)(`${spinner} `)))
      chunks.push(fg(theme.text.primary)("Voice: processing… "))
      chunks.push(fg(theme.text.secondary)(elapsed))
      if (langTag) chunks.push(fg(theme.text.muted)(langTag))
      if (backendTag) chunks.push(dim(fg(theme.text.muted)(backendTag)))
      chunks.push(dim(fg(theme.text.muted)(" · Esc cancel")))
      break
    }
    case "error": {
      const msg = input.errorMessage?.trim() || "Voice dictation error"
      chunks.push(bold(fg(theme.feedback.error)("! Voice: ")))
      chunks.push(fg(theme.feedback.error)(msg))
      break
    }
  }

  return new StyledText(chunks)
}

/**
 * Stateful Voice HUD controller tracking rolling RMS history, recording/processing timers,
 * spinner frame index, and reduced-motion rendering.
 */
export class VoiceWaveformHudController {
  private readonly meter: WaveformMeter
  private readonly now: () => number
  private prefersReducedMotion: boolean
  private phase: VoiceHudPhase = "idle"
  private mode: "hold" | "toggle" = "hold"
  private phaseStartedAt = 0
  private spinnerIndex = 0
  private language = "auto"
  private backendLabel: string | undefined
  private errorMessage: string | undefined
  private disposed = false

  constructor(options: VoiceWaveformHudOptions = {}) {
    this.meter = new WaveformMeter(options)
    this.now = options.now ?? (() => Date.now())
    this.prefersReducedMotion = resolvePrefersReducedMotion(
      options.prefersReducedMotion,
      options.env
    )
  }

  setPhase(
    phase: VoiceHudPhase,
    details?: {
      readonly mode?: "hold" | "toggle" | undefined
      readonly language?: string | undefined
      readonly backendLabel?: string | undefined
      readonly errorMessage?: string | undefined
    }
  ): void {
    if (this.disposed) return
    if (phase !== this.phase) {
      this.phase = phase
      this.phaseStartedAt = this.now()
      this.spinnerIndex = 0
      if (phase === "idle" || phase === "error") {
        this.meter.reset()
      }
    }
    if (details?.mode !== undefined) this.mode = details.mode
    if (details?.language !== undefined) this.language = details.language
    if (details?.backendLabel !== undefined) this.backendLabel = details.backendLabel
    if (details?.errorMessage !== undefined) {
      this.errorMessage = details.errorMessage
    } else if (phase !== "error") {
      this.errorMessage = undefined
    }
  }

  setPrefersReducedMotion(value: boolean): void {
    this.prefersReducedMotion = value
  }

  pushRms(level: number): number {
    if (this.disposed) return 0
    return this.meter.pushRms(level)
  }

  tick(): void {
    if (this.disposed) return
    if (this.phase === "processing" && !this.prefersReducedMotion) {
      this.spinnerIndex = (this.spinnerIndex + 1) % VOICE_SPINNER_FRAMES.length
    } else if (this.phase === "recording") {
      this.meter.decayTick()
    }
  }

  getElapsedMs(): number {
    if (this.phase === "idle" || this.phaseStartedAt <= 0) return 0
    return Math.max(0, this.now() - this.phaseStartedAt)
  }

  getRenderInput(): VoiceHudRenderInput {
    return {
      phase: this.phase,
      levels: this.meter.getLevels(),
      currentLevel: this.meter.getCurrentLevel(),
      elapsedMs: this.getElapsedMs(),
      language: this.language,
      backendLabel: this.backendLabel,
      mode: this.mode,
      spinnerIndex: this.spinnerIndex,
      errorMessage: this.errorMessage,
      prefersReducedMotion: this.prefersReducedMotion
    }
  }

  getSnapshot(): VoiceHudSnapshot {
    const input = this.getRenderInput()
    const waveform = this.meter.renderBars({
      prefersReducedMotion: this.prefersReducedMotion
    })
    const cursorGlyph = this.meter.renderCursorGlyph({
      phase: this.phase,
      prefersReducedMotion: this.prefersReducedMotion
    })
    return {
      phase: this.phase,
      visible: this.phase !== "idle",
      waveform,
      cursorGlyph,
      text: formatVoiceHudText(input),
      elapsedLabel: formatVoiceElapsed(input.elapsedMs ?? 0),
      prefersReducedMotion: this.prefersReducedMotion
    }
  }

  renderStyledText(theme: PsionicThemeTokens = DARKLIT_PSIONIC_THEME): StyledText {
    return formatVoiceHudStyledText(this.getRenderInput(), theme)
  }

  reset(): void {
    this.phase = "idle"
    this.phaseStartedAt = 0
    this.spinnerIndex = 0
    this.errorMessage = undefined
    this.meter.reset()
  }

  dispose(): void {
    this.reset()
    this.disposed = true
  }
}
