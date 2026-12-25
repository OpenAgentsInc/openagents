/**
 * GPU-accelerated multi-theme voice & VAD waveform primitive (`#15053`,
 * `docs/mobile/coalesce-spec.md` §4.1 & §4.4, `DESIGN-BIBLE.md` §5 Composer/Voice).
 *
 * Renders anti-aliased audio capsules driven by `ThemeGpuGlobals` (`darklit`,
 * `arcade`, `psionic`) and either a live `Float32Array` / `ReadonlyArray<number>`
 * sample buffer or a zero-JSON Coalesce shared-memory slot (`psionic://shm/<slot>`).
 * Degrades cleanly to tokenized static CSS bars under `prefers-reduced-motion` or
 * non-WebGPU hosts, with zero visible words on the surface.
 */
import type { Html } from "effect/ui/html"
import { GpuCanvas, type GpuCanvasPointerHit } from "./GpuCanvas.ts"
import {
  packVoiceWaveformUniforms,
  VOICE_WAVEFORM_SHADER,
  type VoiceWaveformGpuUniforms,
  type VoiceWaveformState
} from "./gpu/VoiceWaveformShader.ts"

export type { VoiceWaveformState }

export interface VoiceWaveformCanvasOptions<Msg = never> {
  readonly key?: string | undefined
  /** Shorthand active flag (`true` -> `"listening"`, `false` -> `"idle"` when `state` is omitted). */
  readonly active?: boolean | undefined
  readonly state?: VoiceWaveformState | undefined
  /** Normalized RMS audio level (`0..1`). */
  readonly level?: number | undefined
  /** Live bar amplitudes (`0..1`) or raw PCM/envelope `Float32Array`. */
  readonly samples?: ReadonlyArray<number> | Float32Array | undefined
  /** Number of rendered capsule bars (`4..128`, default `24`). */
  readonly barCount?: number | undefined
  /** Optional zero-JSON Coalesce binary slot (`psionic://shm/<slot>`). */
  readonly binarySlotId?: string | undefined
  /** Height in px (`24..120`, default `48`). */
  readonly height?: number | undefined
  readonly dimmed?: boolean | undefined
  /** Enables Tier 1 WebGPU shader with automatic static DOM fallback. Defaults to `true`. */
  readonly gpu?: boolean | undefined
  /** Accessible label for standalone waveform surfaces (`aria-label`). */
  readonly label?: string | undefined
  readonly decorative?: boolean | undefined
  readonly onPointerSelect?: ((hit: GpuCanvasPointerHit) => Msg) | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const clampBarCount = (n: number | undefined): number =>
  Math.max(4, Math.min(128, Math.round(n !== undefined && Number.isFinite(n) ? n : 24)))

const clampHeight = (h: number | undefined): number =>
  Math.max(24, Math.min(160, Math.round(h !== undefined && Number.isFinite(h) ? h : 48)))

const clampUnit = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0

const resolveWaveformState = (
  state: VoiceWaveformState | undefined,
  active: boolean | undefined
): VoiceWaveformState => {
  if (state !== undefined) return state
  if (active === true) return "listening"
  return "idle"
}

const buildSampleFloat32 = (
  samples: ReadonlyArray<number> | Float32Array | undefined,
  barCount: number,
  level: number,
  state: VoiceWaveformState
): Float32Array => {
  if (samples instanceof Float32Array && samples.length > 0) {
    return samples
  }
  const out = new Float32Array(barCount)
  if (samples !== undefined && samples.length > 0) {
    for (let i = 0; i < barCount; i += 1) {
      const idx = Math.min(samples.length - 1, Math.floor((i * samples.length) / barCount))
      const raw = samples[idx] ?? 0
      out[i] = Number.isFinite(raw) ? Math.max(0, Math.min(1, Math.abs(raw))) : 0
    }
    return out
  }
  for (let i = 0; i < barCount; i += 1) {
    if (state === "muted") {
      out[i] = 0.06
      continue
    }
    const norm = barCount > 1 ? i / (barCount - 1) : 0.5
    const arch = 1 - 0.55 * Math.abs(norm * 2 - 1)
    const harmonic = 0.5 + 0.5 * Math.sin(norm * Math.PI * 3)
    const base = state === "idle" ? 0.1 : 0.12 + level * arch * (0.45 + 0.55 * harmonic)
    out[i] = Math.max(0.06, Math.min(0.95, base))
  }
  return out
}

export const VoiceWaveformCanvas = <Msg = never>(
  h: Html.H<Msg>,
  options?: VoiceWaveformCanvasOptions<Msg> | undefined
) => {
  const state = resolveWaveformState(options?.state, options?.active)
  const barCount = clampBarCount(options?.barCount)
  const heightPx = clampHeight(options?.height)
  const level = state === "muted" ? 0 : clampUnit(options?.level ?? (state === "idle" ? 0 : 0.45))
  const useGpu = options?.gpu !== false
  const isDecorative = options?.decorative ?? options?.label === undefined

  const sampleFloats = buildSampleFloat32(options?.samples, barCount, level, state)

  const staticBars = h.div
    .class("oa-voice-waveform-bars")
    .attr("aria-hidden", "true")
    .children(
      ...Array.from({ length: Math.min(barCount, 48) }, (_, idx) => {
        const sampleIdx = Math.min(
          sampleFloats.length - 1,
          Math.floor((idx * sampleFloats.length) / Math.min(barCount, 48))
        )
        const amp = sampleFloats[sampleIdx] ?? 0.1
        const pct = Math.max(10, Math.min(96, Math.round(amp * 100)))
        return h.span.class("oa-voice-waveform-bar").style({ "--_bar-pct": `${pct}%` })
      })
    )

  const uniforms: VoiceWaveformGpuUniforms = {
    barCount,
    level,
    state,
    dimmed: Boolean(options?.dimmed)
  }

  const root = h.div
    .class(options?.className ? `oa-voice-waveform ${options.className}` : "oa-voice-waveform")
    .style({ "--_wf-height": `${heightPx}px` })
    .attrs({
      role: isDecorative ? undefined : "img",
      "aria-label": isDecorative ? undefined : options?.label,
      "aria-hidden": isDecorative ? "true" : undefined,
      "data-state": state,
      "data-dimmed": options?.dimmed ? "true" : undefined,
      "data-testid": options?.testId
    })
    .children(
      useGpu
        ? GpuCanvas<Msg, VoiceWaveformGpuUniforms>(h, {
            decorative: true,
            mode: "webgpu",
            redraw: state === "listening" || state === "speaking" ? "animated" : "on-change",
            maxFps: 120,
            shader: VOICE_WAVEFORM_SHADER,
            uniforms,
            packUniforms: packVoiceWaveformUniforms,
            storageData:
              options?.samples !== undefined || options?.binarySlotId === undefined
                ? sampleFloats
                : undefined,
            binarySlotId: options?.binarySlotId,
            onPointerSelect: options?.onPointerSelect,
            fallback: staticBars
          })
        : staticBars
    )

  return options?.key !== undefined ? root.key(options.key) : root
}
