import type { Html } from "effect/ui/html"
import { GpuCanvas } from "./GpuCanvas.ts"
import {
  packPresenceOrbUniforms,
  PRESENCE_ORB_SHADER,
  type PresenceOrbGpuUniforms
} from "./gpu/OrbShader.ts"

/**
 * The presence orb (docs/design/DESIGN-SYSTEM.md §5.2 and §4.2,
 * docs/design/COMPONENT-LIBRARY.md §4.24, upgraded in #15053).
 *
 * A liquid obsidian form in black space. Presence is motion: the orb breathes
 * when idle, follows the input level when listening, draws inward when
 * thinking, follows the output level when speaking, and holds still and dim
 * when muted. It has no icon and no caption.
 *
 * When WebGPU is available (`gpu !== false`), `<GpuCanvas>` renders a 120 Hz
 * checked Coax SDF + harmonic rim shader driven by `ThemeGpuGlobals` (`darklit`
 * monochrome obsidian, `arcade` cyan/amber holographic energy, `psionic`
 * ice-cyan rim). Under `prefers-reduced-motion: reduce` or without WebGPU it
 * degrades seamlessly to its CSS / still-ring form. Every state change is
 * announced to screen readers.
 */

export type PresenceOrbState = "idle" | "listening" | "thinking" | "speaking" | "muted"

export interface PresenceOrbOptions {
  /** Defaults to `idle`. */
  readonly state?: PresenceOrbState | undefined
  /**
   * The audio level, 0 to 1: the input level while listening and the output
   * level while speaking. Other states ignore it.
   */
  readonly level?: number | undefined
  /** Diameter in px, 160 to 240. Defaults to 200. */
  readonly size?: number | undefined
  /** Lowers the orb to 15% while a menu or tree is open. */
  readonly dimmed?: boolean | undefined
  /** Enables Tier 1 WebGPU SDF shader with automatic CSS/reduced-motion fallback. Defaults to `true`. */
  readonly gpu?: boolean | undefined
  /** What a screen reader hears for each state. */
  readonly labels?: Partial<Record<PresenceOrbState, string>> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/** What pressing the orb does. The orb is then the content of one button. */
export interface PresenceOrbPress<Msg> {
  readonly onPress: Msg
  /** The accessible name. Required: the orb shows no words. */
  readonly label: string
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PRESENCE_ORB_MIN_SIZE = 160
export const PRESENCE_ORB_MAX_SIZE = 240

const stateLabels: Record<PresenceOrbState, string> = {
  idle: "Ready",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  muted: "Muted"
}

/** What a screen reader hears for a state. */
export const presenceOrbLabel = (
  state: PresenceOrbState,
  labels?: Partial<Record<PresenceOrbState, string>> | undefined
): string => labels?.[state] ?? stateLabels[state]

/** The level the orb moves to: 0 to 1, and 0 in states that ignore the level. */
export const presenceOrbLevel = (state: PresenceOrbState, level: number | undefined): number => {
  if (state !== "listening" && state !== "speaking") return 0
  if (level === undefined || !Number.isFinite(level)) return 0
  return Math.max(0, Math.min(1, level))
}

const clampSize = (size: number | undefined): number =>
  Math.max(
    PRESENCE_ORB_MIN_SIZE,
    Math.min(PRESENCE_ORB_MAX_SIZE, Math.round(size !== undefined && Number.isFinite(size) ? size : 200))
  )

export const PresenceOrb = <Msg>(
  h: Html.H<Msg>,
  options?: PresenceOrbOptions | undefined
) => {
  const state = options?.state ?? "idle"
  const sizePx = clampSize(options?.size)
  const level = presenceOrbLevel(state, options?.level)
  const useGpu = options?.gpu !== false

  // The moving CSS form. Hidden under reduced motion or when WebGPU canvas is active.
  const cssMovingForm = h.span.class("oa-orb-form").attr("aria-hidden", "true").children(
    h.span.class("oa-orb-body").children(
      h.span.class("oa-orb-blobs").children(
        h.span.class("oa-orb-blob oa-orb-blob-a"),
        h.span.class("oa-orb-blob oa-orb-blob-b"),
        h.span.class("oa-orb-blob oa-orb-blob-core")
      )
    )
  )

  // The still form: a ring whose brightness carries the state.
  const cssStillRing = h.span.class("oa-orb-ring").attr("aria-hidden", "true")

  const politeStatus = h.span
    .class("oa-sr-only")
    .attrs({ role: "status", "aria-live": "polite", "aria-atomic": "true" })
    .children(presenceOrbLabel(state, options?.labels))

  const uniforms: PresenceOrbGpuUniforms = {
    state,
    level,
    dimmed: Boolean(options?.dimmed),
    sizePx
  }

  return h.div
    .class(options?.className ? `oa-orb ${options.className}` : "oa-orb")
    .style({
      "--oa-orb-size": `${sizePx}px`,
      "--oa-orb-level": level.toFixed(3)
    })
    .attrs({
      "data-state": state,
      "data-dimmed": options?.dimmed ? "true" : undefined,
      "data-testid": options?.testId
    })
    .children(
      useGpu
        ? GpuCanvas<Msg, PresenceOrbGpuUniforms>(h, {
            decorative: true,
            mode: "webgpu",
            redraw: state === "muted" ? "on-change" : "animated",
            maxFps: 120,
            shader: PRESENCE_ORB_SHADER,
            uniforms,
            packUniforms: packPresenceOrbUniforms,
            className: "oa-orb-gpu",
            fallback: h.span
              .class("oa-orb-fallback")
              .attr("aria-hidden", "true")
              .children(cssMovingForm, cssStillRing)
          })
        : cssMovingForm,
      useGpu ? null : cssStillRing,
      politeStatus
    )
}

/** The orb as a target: one button whose only content is the orb. */
export const PresenceOrbButton = <Msg>(
  h: Html.H<Msg>,
  options: PresenceOrbOptions & { readonly press: PresenceOrbPress<Msg> }
) =>
  h.button
    .class(options.press.className ? `oa-orb-button ${options.press.className}` : "oa-orb-button")
    .attrs({
      type: "button",
      "aria-label": options.press.label,
      "data-testid": options.press.testId
    })
    .on("click", options.press.onPress)
    .children(PresenceOrb(h, options))
