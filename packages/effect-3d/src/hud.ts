import type { RgbaTuple, Vec3Tuple } from "./math.ts"

/**
 * Monochrome sci-fi HUD token system, exact cut-corner geometry, eased trailing
 * vital meters (`HudTrail`), settled visibility fades (`HudSight`), 3D-to-screen
 * projection, and truthfulness-preserving metric formatting for `@openagentsinc/effect-3d`.
 *
 * All geometry constants and state-transition rules match the repository's canonical
 * references verbatim:
 *   - `metaverse/engine/ui/hud-frame.coax` (6-edge 45° cut-corner polygon, corner L-arms, greys + cyan)
 *   - `components/core/hud.coax` / `metaverse/engine/ui/hud-style.coax` (`HudTrail` 0.30s hold + catch-up)
 *   - `metaverse/engine/ui/hud.coax` (`hud_segment`, `hud_arc_point`)
 *   - `metaverse/engine/ui/hud-sight.coax` (`HUD_SIGHT_FADE = 0.15s`, `HUD_SIGHT_HOLD = 2`)
 */

// ---- Canonical HUD Constants (`hud-frame.coax`) ----

export const HUD_GREY_WHITE = 0.94
export const HUD_GREY_LIGHT = 0.78
export const HUD_GREY_MID = 0.6
export const HUD_GREY_DIM = 0.42
export const HUD_OUTLINE = 0.3

/** Arwes / Grid Cyan `hsl(180, 68.07%, 53.33%)`, strictly reserved for active focus & live signal. */
export const HUD_ACCENT_R = 0.216
export const HUD_ACCENT_G = 0.851
export const HUD_ACCENT_B = 0.851

/** Corner L-bracket primary arm length in logical points (capped at 25% of box width). */
export const HUD_ARM = 22.0
/** Corner L-bracket short return leg as a ratio of primary arm length. */
export const HUD_ARM_DOWN = 0.6

/** Standard 45° diagonal cut sizes in logical screen points. */
export const HUD_CUT_BUTTON = 7.0
export const HUD_CUT_PANEL = 10.0
export const HUD_CUT_CARD = 12.0

/** Straight-alpha translucent dark backing opacity behind dense HUD labels. */
export const HUD_PANEL_BACK_ALPHA = 0.72

// ---- Monochrome & Cyan-Accent Theme Tokens ----

export type HudThemeMode = "monochrome" | "cyan"
export type HudCutKind = "button" | "panel" | "card"

export interface HudTheme {
  readonly mode: HudThemeMode
  /** Pure void ground (`#000000`). */
  readonly void: RgbaTuple
  /** Straight-alpha translucent card backing (`rgba(0, 0, 0, 0.72)`). */
  readonly panelBack: RgbaTuple
  /** Primary geometry, active readouts, extended headings (`0.94`). */
  readonly white: RgbaTuple
  /** Secondary structure, active edges, bright corner arms (`0.78`). */
  readonly light: RgbaTuple
  /** Axis labels, dividers, nominal traces (`0.60`). */
  readonly mid: RgbaTuple
  /** Inactive slots, recessed metadata, construction lattice (`0.42`). */
  readonly dim: RgbaTuple
  /** Faint 6-edge cut-corner frame perimeter (`0.30`). */
  readonly outline: RgbaTuple
  /** Emphasis token: `WHITE (0.94)` in pure monochrome, Grid Cyan `(0.216, 0.851, 0.851)` in cyan mode. */
  readonly accent: RgbaTuple
  /** High-contrast fault/advisory banner header background (inverted white in monochrome, `#f23326` in cyan). */
  readonly faultBg: RgbaTuple
  /** High-contrast fault/advisory banner header foreground text (dark ink over `faultBg`). */
  readonly faultFg: RgbaTuple
}

/**
 * Default Institute Noir / Grid pure black-and-white HUD palette.
 * Every token has `r === g === b`; `accent` collapses cleanly to `WHITE (0.94)` so
 * meaning relies strictly on geometry, weight, dash patterns, inversion, and typography.
 */
export const GRID_MONOCHROME_THEME: HudTheme = Object.freeze<HudTheme>({
  mode: "monochrome",
  void: [0.0, 0.0, 0.0, 1.0],
  panelBack: [0.0, 0.0, 0.0, HUD_PANEL_BACK_ALPHA],
  white: [HUD_GREY_WHITE, HUD_GREY_WHITE, HUD_GREY_WHITE, 1.0],
  light: [HUD_GREY_LIGHT, HUD_GREY_LIGHT, HUD_GREY_LIGHT, 1.0],
  mid: [HUD_GREY_MID, HUD_GREY_MID, HUD_GREY_MID, 1.0],
  dim: [HUD_GREY_DIM, HUD_GREY_DIM, HUD_GREY_DIM, 1.0],
  outline: [HUD_OUTLINE, HUD_OUTLINE, HUD_OUTLINE, 1.0],
  accent: [HUD_GREY_WHITE, HUD_GREY_WHITE, HUD_GREY_WHITE, 1.0],
  faultBg: [HUD_GREY_WHITE, HUD_GREY_WHITE, HUD_GREY_WHITE, 1.0],
  faultFg: [0.02, 0.02, 0.02, 1.0]
})

/**
 * Monochrome Grid palette augmented with sparse Grid Cyan `(0.216, 0.851, 0.851)` for
 * active selection / live signal and `#f23326` fault emphasis.
 */
export const GRID_CYAN_ACCENT_THEME: HudTheme = Object.freeze<HudTheme>({
  mode: "cyan",
  void: [0.0, 0.0, 0.0, 1.0],
  panelBack: [0.0, 0.0, 0.0, HUD_PANEL_BACK_ALPHA],
  white: [HUD_GREY_WHITE, HUD_GREY_WHITE, HUD_GREY_WHITE, 1.0],
  light: [HUD_GREY_LIGHT, HUD_GREY_LIGHT, HUD_GREY_LIGHT, 1.0],
  mid: [HUD_GREY_MID, HUD_GREY_MID, HUD_GREY_MID, 1.0],
  dim: [HUD_GREY_DIM, HUD_GREY_DIM, HUD_GREY_DIM, 1.0],
  outline: [HUD_OUTLINE, HUD_OUTLINE, HUD_OUTLINE, 1.0],
  accent: [HUD_ACCENT_R, HUD_ACCENT_G, HUD_ACCENT_B, 1.0],
  faultBg: [0.949, 0.2, 0.149, 1.0],
  faultFg: [0.02, 0.02, 0.02, 1.0]
})

export const hudThemeForMode = (mode: HudThemeMode): HudTheme =>
  mode === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME

/** Returns a copy of `rgba` with its alpha multiplied by `alphaScale` (clamped to `[0, 1]`). */
export const hudAlpha = (rgba: RgbaTuple, alphaScale: number): RgbaTuple => {
  const a = Math.min(1, Math.max(0, rgba[3] * alphaScale))
  return [rgba[0], rgba[1], rgba[2], a]
}

/** Linearly interpolates two RGBA tuples by `t` in `[0, 1]`. */
export const hudMixRgba = (a: RgbaTuple, b: RgbaTuple, t: number): RgbaTuple => {
  const u = Math.min(1, Math.max(0, t))
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
    a[3] + (b[3] - a[3]) * u
  ]
}

/**
 * Matches `metaverse_hud_tone(k)` (`hud-frame.coax:36-39`):
 * `0` white, `1` light, `2` mid, `3` dim, `4..6` accent R/G/B.
 */
export const hudTone = (k: number): number => {
  switch (k) {
    case 0:
      return HUD_GREY_WHITE
    case 1:
      return HUD_GREY_LIGHT
    case 2:
      return HUD_GREY_MID
    case 3:
      return HUD_GREY_DIM
    case 4:
      return HUD_ACCENT_R
    case 5:
      return HUD_ACCENT_G
    case 6:
      return HUD_ACCENT_B
    default:
      return 0
  }
}

/**
 * Resolves a standard cut-corner size in logical screen points (`metaverse_hud_cut`).
 */
export const hudCut = (kind: HudCutKind | number): number => {
  if (typeof kind === "number") {
    if (kind === 1) return HUD_CUT_PANEL
    if (kind === 2) return HUD_CUT_CARD
    if (kind === 0) return HUD_CUT_BUTTON
    return Math.max(0, kind)
  }
  switch (kind) {
    case "button":
      return HUD_CUT_BUTTON
    case "panel":
      return HUD_CUT_PANEL
    case "card":
      return HUD_CUT_CARD
  }
}

// ---- Exact Cut-Corner Frame Geometry (`hud-frame.coax`, `hud.coax`) ----

export interface HudPoint {
  readonly x: number
  readonly y: number
}

export interface HudBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Exact 6-edge closed cut-corner frame vertex `i` in `0..6` (y-down screen coordinates),
 * matching `metaverse_hud_frame_point` (`metaverse/engine/ui/hud-frame.coax:26-30`).
 *
 * Vertex order:
 * - `0`: top-left `(x0, y0)`
 * - `1`: top edge before 45° cut `(x1 - cut, y0)`
 * - `2`: right edge after 45° cut `(x1, y0 + cut)`
 * - `3`: bottom-right `(x1, y1)`
 * - `4`: bottom edge before 45° cut `(x0 + cut, y1)`
 * - `5`: left edge after 45° cut `(x0, y1 - cut)`
 * - `6`: closes back to top-left `(x0, y0)`
 */
export const hudFramePoint = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cut: number,
  i: number
): HudPoint => {
  switch (i) {
    case 0:
    case 6:
      return { x: x0, y: y0 }
    case 1:
      return { x: x1 - cut, y: y0 }
    case 2:
      return { x: x1, y: y0 + cut }
    case 3:
      return { x: x1, y: y1 }
    case 4:
      return { x: x0 + cut, y: y1 }
    case 5:
      return { x: x0, y: y1 - cut }
    default:
      return { x: 0, y: 0 }
  }
}

/**
 * Exact corner L-bracket primary arm length matching `metaverse_hud_frame_arm`
 * (`metaverse/engine/ui/hud-frame.coax:32-34`): `min(22 * dpr, width * 0.25)`.
 */
export const hudFrameArm = (width: number, dpr = 1): number => {
  const a = HUD_ARM * dpr
  const q = width * 0.25
  return q < a ? q : a
}

/** Corner L-bracket short return leg (`0.6 * hudFrameArm(width, dpr)`). */
export const hudFrameShortArm = (width: number, dpr = 1): number =>
  hudFrameArm(width, dpr) * HUD_ARM_DOWN

/**
 * Clamps a normalized share into `[0, 1]`, mapping `NaN` and negative numbers to `0`
 * (`hud_share` in `components/core/hud.coax:19`).
 */
export const hudShare = (v: number): number => (!(v > 0) ? 0 : v > 1 ? 1 : v)

/**
 * Maps a fractional value in `[0, 1]` to a bounded whole lit-segment count (`0..total`),
 * matching `hud_segment` (`metaverse/engine/ui/hud.coax:153-159`).
 */
export const hudSegmentCount = (value: number, total: number): number => {
  if (total <= 0 || !(value > 0)) return 0
  if (value >= 1) return total
  const n = Math.floor(value * total)
  return n > total ? total : n
}

/**
 * Elliptical arc point in y-down screen coordinates, clockwise from the +X axis
 * (`hud_arc_point` in `metaverse/engine/ui/hud.coax:163-165`).
 */
export const hudArcPoint = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angleRad: number
): HudPoint => ({
  x: cx + Math.cos(angleRad) * rx,
  y: cy + Math.sin(angleRad) * ry
})

// ---- Exact `HudTrail` Vital/Meter Dynamics (`components/core/hud.coax` / `hud-style.coax`) ----

/** Fill catch-up rate (closes ~95% in 0.14s). */
export const HUD_TRAIL_FILL = 20.0
/** Seconds the pale trail holds in place after a drop before easing down. */
export const HUD_TRAIL_HOLD = 0.3
/** Exponential trail catch-up rate once hold expires. */
export const HUD_TRAIL_EASE = 4.5
/** Minimum trail drain speed per second so catch-up finishes cleanly in under 1s. */
export const HUD_TRAIL_LEAST = 0.06

export interface HudTrail {
  fill: number
  trail: number
  goal: number
  hold: number
  on: boolean
}

/**
 * Creates a caller-owned `HudTrail` state struct.
 * If `initialShare` is omitted, the first `stepHudTrail` call snaps immediately without easing.
 */
export const createHudTrail = (initialShare?: number): HudTrail => {
  if (initialShare === undefined) {
    return { fill: 0, trail: 0, goal: 0, hold: 0, on: false }
  }
  const v = hudShare(initialShare)
  return { fill: v, trail: v, goal: v, hold: 0, on: true }
}

/**
 * Snaps `trail` directly to `share` with zero easing (e.g., target switch or first frame).
 * Mutates `trail` in place for zero-allocation hot loops and returns it.
 */
export const snapHudTrail = (trail: HudTrail, share: number): HudTrail => {
  const v = hudShare(share)
  trail.fill = v
  trail.trail = v
  trail.goal = v
  trail.hold = 0
  trail.on = true
  return trail
}

/**
 * Advances `trail` by `dtSec` seconds toward `targetShare`, matching `hud_trail_step`
 * (`components/core/hud.coax:23-37`):
 * - First frame snaps immediately.
 * - Drops ease `fill` quickly while holding `trail` for `0.30s` before easing it down.
 * - A second drop during catch-up resets the `0.30s` hold timer.
 * - Rising values (`targetShare >= trail.trail`) advance `trail` immediately with zero hold.
 * - Stalled frames clamp `dtSec` to `0.1s`; `NaN`/out-of-range inputs clamp cleanly to `[0, 1]`.
 *
 * Mutates `trail` in place (zero per-frame allocations) and returns it.
 */
export const stepHudTrail = (trail: HudTrail, targetShare: number, dtSec: number): HudTrail => {
  const v = hudShare(targetShare)
  if (!trail.on) {
    return snapHudTrail(trail, v)
  }
  const d = !(dtSec > 0) ? 0 : dtSec > 0.1 ? 0.1 : dtSec
  const a = d * HUD_TRAIL_FILL > 1 ? 1 : d * HUD_TRAIL_FILL
  trail.fill += (v - trail.fill) * a
  if (trail.fill - v < 0.002 && v - trail.fill < 0.002) {
    trail.fill = v
  }
  if (v >= trail.trail) {
    trail.trail = v
    trail.hold = 0
  } else {
    if (v < trail.goal) {
      trail.hold = HUD_TRAIL_HOLD
    }
    if (trail.hold > 0) {
      trail.hold -= d
    } else {
      trail.trail -= ((trail.trail - v) * HUD_TRAIL_EASE + HUD_TRAIL_LEAST) * d
      if (trail.trail < v) {
        trail.trail = v
      }
    }
  }
  trail.goal = v
  return trail
}

/** Returns whether `trail` is still animating toward `goal` (`hud_trail_busy`). */
export const isHudTrailBusy = (trail: HudTrail): boolean =>
  trail.on && (trail.fill !== trail.goal || trail.trail !== trail.goal)

// ---- Truthfulness-Preserving Data Provenance & Metric Formatting ----

export type HudMetricStatus = "ok" | "stale" | "unknown" | "refused"

export interface HudMetricFormatOptions {
  /** Fixed decimal places when `status === "ok"` (default: integer if whole, else 1 decimal). */
  readonly decimals?: number | undefined
  /** Optional prefix such as `"$"` or `"+"`. */
  readonly prefix?: string | undefined
}

/** Explicit non-numeric status labels; never collapses unavailable readings to `"0"`. */
export const hudStatusLabel = (status: HudMetricStatus): string => {
  switch (status) {
    case "ok":
      return "OK"
    case "stale":
      return "STALE"
    case "unknown":
      return "N/A"
    case "refused":
      return "REFUSED"
  }
}

/**
 * Formats a telemetry metric while strictly upholding the zero-UI-that-lies invariant:
 * - `"stale"` -> `"STALE"`
 * - `"unknown"` -> `"N/A"`
 * - `"refused"` -> `"REFUSED"`
 * - `"ok"` with `null` / `undefined` / `NaN` / `±Infinity` -> `"N/A"` (never `"0"`)
 * - `"ok"` with finite number -> formatted value with optional prefix and unit.
 */
export const formatHudMetric = (
  value: number | null | undefined,
  status: HudMetricStatus,
  unit?: string,
  opts?: HudMetricFormatOptions
): string => {
  if (status === "stale") return "STALE"
  if (status === "unknown") return "N/A"
  if (status === "refused") return "REFUSED"
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "N/A"
  }
  const normalized = Object.is(value, -0) ? 0 : value
  const numStr =
    opts?.decimals !== undefined
      ? normalized.toFixed(Math.max(0, Math.min(8, Math.floor(opts.decimals))))
      : Number.isInteger(normalized)
        ? String(normalized)
        : normalized.toFixed(1)
  const prefixed = opts?.prefix ? `${opts.prefix}${numStr}` : numStr
  if (!unit) return prefixed
  if (unit === "%" || unit === "°" || unit.startsWith(" ")) {
    return `${prefixed}${unit}`
  }
  return `${prefixed} ${unit}`
}

// ---- 3D World-to-Screen Projection (WebGPU Zero-to-One Clip Space) ----

export interface ProjectedScreenPoint {
  /** Logical screen X in CSS px (`0` left .. `viewportWidth` right). */
  readonly x: number
  /** Logical screen Y in CSS px (`0` top .. `viewportHeight` bottom). */
  readonly y: number
  readonly ndcX: number
  readonly ndcY: number
  /** WebGPU NDC depth in `[0, 1]` when inside near/far planes. */
  readonly ndcZ: number
  readonly clipW: number
  /** True when strictly in front of the near plane and inside the far plane. */
  readonly inFront: boolean
  /** True when `inFront` and inside `[-1, 1]` horizontal & vertical NDC bounds. */
  readonly visible: boolean
}

/**
 * Projects a 3D world position through a column-major WebGPU zero-to-one `viewProj` matrix
 * into y-down logical viewport coordinates.
 */
export const projectWorldToScreen = (
  worldPos: Vec3Tuple,
  viewProj: Float32Array,
  viewportWidth: number,
  viewportHeight: number
): ProjectedScreenPoint => {
  const wx = worldPos[0]
  const wy = worldPos[1]
  const wz = worldPos[2]

  const cx = viewProj[0]! * wx + viewProj[4]! * wy + viewProj[8]! * wz + viewProj[12]!
  const cy = viewProj[1]! * wx + viewProj[5]! * wy + viewProj[9]! * wz + viewProj[13]!
  const cz = viewProj[2]! * wx + viewProj[6]! * wy + viewProj[10]! * wz + viewProj[14]!
  const cw = viewProj[3]! * wx + viewProj[7]! * wy + viewProj[11]! * wz + viewProj[15]!

  if (!(cw > 1e-5)) {
    return {
      x: 0,
      y: 0,
      ndcX: 0,
      ndcY: 0,
      ndcZ: -1,
      clipW: cw,
      inFront: false,
      visible: false
    }
  }

  const invW = 1 / cw
  const ndcX = cx * invW
  const ndcY = cy * invW
  const ndcZ = cz * invW
  const inFront = ndcZ >= 0 && ndcZ <= 1
  const visible = inFront && ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1

  return {
    x: (ndcX * 0.5 + 0.5) * viewportWidth,
    y: (0.5 - ndcY * 0.5) * viewportHeight,
    ndcX,
    ndcY,
    ndcZ,
    clipW: cw,
    inFront,
    visible
  }
}
