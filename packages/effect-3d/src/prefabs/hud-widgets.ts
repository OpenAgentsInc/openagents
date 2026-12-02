import { Context, Effect, Scope } from "effect"
import { World, type FrameState, type HudDrawList, type HudDrawListInit } from "../ecs.ts"
import type { Effect3dError } from "../errors.ts"
import { GpuBackend } from "../gpu.ts"
import {
  GRID_MONOCHROME_THEME,
  HUD_ARM_DOWN,
  HUD_CUT_BUTTON,
  HUD_CUT_PANEL,
  formatHudMetric,
  hudAlpha,
  hudArcPoint,
  hudCut,
  hudFrameArm,
  hudFramePoint,
  hudSegmentCount,
  hudShare,
  hudStatusLabel,
  projectWorldToScreen,
  type HudCutKind,
  type HudMetricStatus,
  type HudTheme,
  type HudTrail
} from "../hud.ts"
import type { RgbaTuple, Vec3Tuple } from "../math.ts"
import {
  drawHudText,
  measureTextWidth,
  type HudTextOptions,
  type MsdfFontAtlas
} from "../msdf-text.ts"

/**
 * Pure data-driven monochrome sci-fi HUD widget drawers and declarative Effect/JSX blueprints
 * for `@openagentsinc/effect-3d`.
 *
 * All coordinates are logical screen points (CSS px, y-down) multiplied once by `dpr` at the
 * output boundary in `HudOverlayPass`. Zero domain-specific imports or hidden global state.
 */

// ---- Shared Internal Stroke Helpers ----

const drawDiamond = (
  drawList: HudDrawList,
  cx: number,
  cy: number,
  r: number,
  rgba: RgbaTuple,
  corePx = 0.75,
  glowPx = 2.0,
  light = 1.0
): void => {
  drawList.pushStroke2d(cx, cy - r, cx + r, cy, rgba, corePx, glowPx, light, light)
  drawList.pushStroke2d(cx + r, cy, cx, cy + r, rgba, corePx, glowPx, light, light)
  drawList.pushStroke2d(cx, cy + r, cx - r, cy, rgba, corePx, glowPx, light, light)
  drawList.pushStroke2d(cx - r, cy, cx, cy - r, rgba, corePx, glowPx, light, light)
}

const drawArc = (
  drawList: HudDrawList,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startRad: number,
  endRad: number,
  steps: number,
  rgba: RgbaTuple,
  corePx = 0.75,
  glowPx = 2.0,
  light = 0.9
): void => {
  const n = Math.max(2, Math.floor(steps))
  const span = endRad - startRad
  let prev = hudArcPoint(cx, cy, rx, ry, startRad)
  for (let i = 1; i <= n; i++) {
    const next = hudArcPoint(cx, cy, rx, ry, startRad + (span * i) / n)
    drawList.pushStroke2d(prev.x, prev.y, next.x, next.y, rgba, corePx, glowPx, light, light)
    prev = next
  }
}

// ============================================================================
// 1. HudFrame — 6-edge cut-corner panel + translucent backing + L-brackets
// ============================================================================

export type HudStatusChipTone = "normal" | "accent" | "dim" | "fault"

export interface HudFrameOptions {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Diagonal cut size in logical px or named preset (`"button"=7`, `"panel"=10`, `"card"=12`). */
  readonly cut?: HudCutKind | number | undefined
  readonly theme?: HudTheme | undefined
  /** Highlights corner L-brackets with `theme.accent` (active/focused panel). */
  readonly active?: boolean | undefined
  /** Draws straight-alpha dark backing (`rgba(0,0,0,0.72)`) behind panel contents (default `true`). */
  readonly backing?: boolean | undefined
  /** Optional extended uppercase header title (`tracking = 0.12`). */
  readonly title?: string | undefined
  readonly titleSizePx?: number | undefined
  /** Optional provenance/status chip aligned in the top-right header region. */
  readonly statusChip?: string | undefined
  readonly statusTone?: HudStatusChipTone | undefined
  /** Draws a faint separator rule beneath header when `title` or `statusChip` is present (default `true`). */
  readonly showHeaderRule?: boolean | undefined
  readonly alpha?: number | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

export interface HudFrameDrawResult {
  readonly contentX: number
  readonly contentY: number
  readonly contentWidth: number
  readonly contentHeight: number
  readonly cutPx: number
}

/**
 * Draws a 6-edge cut-corner sci-fi HUD frame (`hud-frame.coax`) into `drawList`:
 * - Translucent `0.72` dark cut-corner backing (`pushCutRect`)
 * - Faint `0.30` 6-edge closed perimeter (`hudFramePoint`)
 * - Bright L-brackets at top-left & bottom-right (`hudFrameArm`, short side `0.6 * arm`)
 * - Optional extended uppercase title (`tracking = 0.12`) & provenance status chip.
 */
export const drawHudFrame = (
  drawList: HudDrawList,
  opts: HudFrameOptions
): HudFrameDrawResult => {
  const theme = opts.theme ?? GRID_MONOCHROME_THEME
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? 1))
  const w = Math.max(0, opts.width)
  const h = Math.max(0, opts.height)
  const rawCut = opts.cut !== undefined ? hudCut(opts.cut) : HUD_CUT_PANEL
  const cutPx = Math.min(rawCut, w * 0.45, h * 0.45)

  if (w <= 0 || h <= 0 || alpha <= 0.001) {
    return { contentX: opts.x, contentY: opts.y, contentWidth: 0, contentHeight: 0, cutPx: 0 }
  }

  const x0 = opts.x
  const y0 = opts.y
  const x1 = x0 + w
  const y1 = y0 + h

  // 1. Dark straight-alpha cut-corner backing
  if (opts.backing !== false) {
    drawList.pushCutRect(x0, y0, w, h, cutPx, hudAlpha(theme.panelBack, alpha))
  }

  // 2. Faint 6-edge cut-corner perimeter
  const outlineCol = hudAlpha(theme.outline, alpha)
  for (let i = 0; i < 6; i++) {
    const a = hudFramePoint(x0, y0, x1, y1, cutPx, i)
    const b = hudFramePoint(x0, y0, x1, y1, cutPx, i + 1)
    drawList.pushStroke2d(a.x, a.y, b.x, b.y, outlineCol, 0.55, 1.4, 0.9, 0.9)
  }

  // 3. Bright L-shaped corner brackets at top-left & bottom-right
  const arm = hudFrameArm(w, 1)
  const shortArm = Math.min(arm * HUD_ARM_DOWN, Math.max(0, h - cutPx))
  const bracketCol = hudAlpha(opts.active ? theme.accent : theme.white, alpha)
  drawList.pushStroke2d(x0, y0 + shortArm, x0, y0, bracketCol, 0.9, 2.4, 1.0, 1.0)
  drawList.pushStroke2d(x0, y0, x0 + arm, y0, bracketCol, 0.9, 2.4, 1.0, 1.0)
  drawList.pushStroke2d(x1, y1 - shortArm, x1, y1, bracketCol, 0.9, 2.4, 1.0, 1.0)
  drawList.pushStroke2d(x1, y1, x1 - arm, y1, bracketCol, 0.9, 2.4, 1.0, 1.0)

  // 4. Optional extended uppercase header + provenance status chip
  const hasHeader = Boolean(opts.title || opts.statusChip)
  let headerHeight = 0
  if (hasHeader) {
    const titleSize = opts.titleSizePx ?? 10
    const padX = 10
    const padY = 8
    const chipSize = Math.max(8, titleSize - 1.5)
    let reservedRight = cutPx + padX

    if (opts.statusChip) {
      const chipText = opts.statusChip.toUpperCase()
      const chipTextW = measureTextWidth(chipText, chipSize, 0.08, opts.atlas)
      const chipPadX = 5
      const chipPadY = 2.5
      const chipW = Math.min(chipTextW + chipPadX * 2, Math.max(0, w - cutPx - padX * 2))
      const chipH = chipSize * 0.72 + chipPadY * 2
      const chipX = x1 - cutPx - 6 - chipW
      const chipY = y0 + padY - 1.5
      const tone = opts.statusTone ?? "dim"

      if (chipW > 8) {
        if (tone === "fault") {
          drawList.pushRect(chipX, chipY, chipW, chipH, hudAlpha(theme.faultBg, alpha))
          drawHudText(drawList, chipText, chipX + chipW * 0.5, chipY + chipH * 0.5, {
            sizePx: chipSize,
            tracking: 0.08,
            rgba: hudAlpha(theme.faultFg, alpha),
            align: "center",
            baseline: "middle",
            maxWidthPx: chipW - 4,
            atlas: opts.atlas
          })
        } else {
          const borderCol =
            tone === "accent"
              ? hudAlpha(theme.accent, alpha)
              : tone === "normal"
                ? hudAlpha(theme.light, alpha)
                : hudAlpha(theme.outline, alpha)
          const textCol =
            tone === "accent"
              ? hudAlpha(theme.accent, alpha)
              : tone === "normal"
                ? hudAlpha(theme.white, alpha)
                : hudAlpha(theme.mid, alpha)
          drawList.pushRect(chipX, chipY, chipW, chipH, hudAlpha(theme.void, 0.55 * alpha))
          drawList.pushStroke2d(chipX, chipY, chipX + chipW, chipY, borderCol, 0.5, 1.0, 0.85)
          drawList.pushStroke2d(
            chipX + chipW,
            chipY,
            chipX + chipW,
            chipY + chipH,
            borderCol,
            0.5,
            1.0,
            0.85
          )
          drawList.pushStroke2d(
            chipX + chipW,
            chipY + chipH,
            chipX,
            chipY + chipH,
            borderCol,
            0.5,
            1.0,
            0.85
          )
          drawList.pushStroke2d(chipX, chipY + chipH, chipX, chipY, borderCol, 0.5, 1.0, 0.85)
          drawHudText(drawList, chipText, chipX + chipW * 0.5, chipY + chipH * 0.5, {
            sizePx: chipSize,
            tracking: 0.08,
            rgba: textCol,
            align: "center",
            baseline: "middle",
            maxWidthPx: chipW - 4,
            atlas: opts.atlas
          })
        }
        reservedRight = x1 - chipX + 8
      }
    }

    if (opts.title) {
      const availTitleW = Math.max(0, w - padX - reservedRight)
      drawHudText(drawList, opts.title, x0 + padX, y0 + padY, {
        sizePx: titleSize,
        tracking: 0.12,
        uppercase: true,
        rgba: hudAlpha(opts.active ? theme.accent : theme.white, alpha),
        align: "left",
        baseline: "top",
        maxWidthPx: availTitleW,
        atlas: opts.atlas
      })
    }

    headerHeight = padY + titleSize * 0.72 + 7
    if (opts.showHeaderRule !== false && headerHeight < h - 6) {
      const ruleY = y0 + headerHeight
      drawList.pushStroke2d(
        x0 + padX,
        ruleY,
        x1 - padX,
        ruleY,
        hudAlpha(theme.outline, 0.85 * alpha),
        0.5,
        1.0,
        0.8
      )
      headerHeight += 6
    }
  }

  return {
    contentX: x0 + 10,
    contentY: y0 + (hasHeader ? headerHeight : 10),
    contentWidth: Math.max(0, w - 20),
    contentHeight: Math.max(0, h - (hasHeader ? headerHeight + 10 : 20)),
    cutPx
  }
}

// ============================================================================
// 2. Reticle — Broken 4-quadrant acquisition ring + ticks + crosshair
// ============================================================================

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

export interface ReticleOptions {
  /** Direct logical screen X (used when `worldPos` is omitted). */
  readonly x?: number | undefined
  /** Direct logical screen Y (used when `worldPos` is omitted). */
  readonly y?: number | undefined
  /** Optional 3D world anchor projected via `viewProj` + `viewport`. */
  readonly worldPos?: Vec3Tuple | undefined
  readonly viewProj?: Float32Array | undefined
  readonly viewport?: ViewportSize | undefined
  /** Outer ring radius in logical px (default `28`). */
  readonly radius?: number | undefined
  /** Angular rotation of the 4 broken quadrants in radians (default `0`). */
  readonly rotationRad?: number | undefined
  /** Emphasizes center lock diamond and quadrants with `theme.accent`. */
  readonly locked?: boolean | undefined
  /** Optional entity / track header label drawn above the reticle. */
  readonly label?: string | undefined
  /** Optional range / zoom readout drawn below the reticle. */
  readonly rangeText?: string | undefined
  readonly theme?: HudTheme | undefined
  readonly alpha?: number | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

export interface ReticleDrawResult {
  readonly drawn: boolean
  readonly screenX: number
  readonly screenY: number
}

/**
 * Draws a broken 4-quadrant tactical acquisition reticle (`hd_target` in `draw.coax`)
 * locked to either logical screen coordinates or a projected 3D world point.
 */
export const drawReticle = (
  drawList: HudDrawList,
  opts: ReticleOptions
): ReticleDrawResult => {
  const theme = opts.theme ?? GRID_MONOCHROME_THEME
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? 1))
  if (alpha <= 0.001) return { drawn: false, screenX: 0, screenY: 0 }

  let cx = opts.x ?? 0
  let cy = opts.y ?? 0
  if (opts.worldPos !== undefined) {
    if (!opts.viewProj || !opts.viewport) {
      return { drawn: false, screenX: 0, screenY: 0 }
    }
    const proj = projectWorldToScreen(
      opts.worldPos,
      opts.viewProj,
      opts.viewport.width,
      opts.viewport.height
    )
    if (!proj.inFront) {
      return { drawn: false, screenX: proj.x, screenY: proj.y }
    }
    cx = proj.x
    cy = proj.y
  }

  const r = Math.max(8, opts.radius ?? 28)
  const rot = opts.rotationRad ?? 0
  const locked = opts.locked ?? false
  const primaryCol = hudAlpha(locked ? theme.accent : theme.white, alpha)
  const dimCol = hudAlpha(theme.dim, 0.85 * alpha)
  const midCol = hudAlpha(theme.mid, alpha)

  // 1. Broken 4-quadrant outer ring (matching draw.coax hd_target angular spans)
  const spans: ReadonlyArray<readonly [number, number]> = [
    [0.16, 1.35],
    [1.74, 2.94],
    [3.3, 4.5],
    [4.89, 6.1]
  ]
  for (let i = 0; i < spans.length; i++) {
    const [a0, a1] = spans[i]!
    drawArc(drawList, cx, cy, r, r, a0 + rot, a1 + rot, 10, primaryCol, 0.85, 2.2, 0.95)
  }

  // 2. Inner faint construction ring (0.72 * r)
  drawArc(drawList, cx, cy, r * 0.72, r * 0.72, 0, Math.PI * 2, 32, dimCol, 0.5, 1.2, 0.6)

  // 3. Cardinal tick marks spanning outer ring
  const tickOut = Math.max(5, r * 0.24)
  const tickIn = Math.max(5, r * 0.28)
  drawList.pushStroke2d(cx - r - tickOut, cy, cx - r + tickIn, cy, primaryCol, 0.8, 2.0, 1.0)
  drawList.pushStroke2d(cx + r - tickIn, cy, cx + r + tickOut, cy, primaryCol, 0.8, 2.0, 1.0)
  drawList.pushStroke2d(cx, cy - r - tickOut, cx, cy - r + tickIn, primaryCol, 0.8, 2.0, 1.0)
  drawList.pushStroke2d(cx, cy + r - tickIn, cx, cy + r + tickOut, primaryCol, 0.8, 2.0, 1.0)

  // 4. Center broken crosshair + lock diamond
  const gap = 3
  const cross = Math.max(6, r * 0.28)
  drawList.pushStroke2d(cx - cross, cy, cx - gap, cy, midCol, 0.6, 1.4, 0.8)
  drawList.pushStroke2d(cx + gap, cy, cx + cross, cy, midCol, 0.6, 1.4, 0.8)
  drawList.pushStroke2d(cx, cy - cross, cx, cy - gap, midCol, 0.6, 1.4, 0.8)
  drawList.pushStroke2d(cx, cy + gap, cx, cy + cross, midCol, 0.6, 1.4, 0.8)
  drawDiamond(
    drawList,
    cx,
    cy,
    locked ? Math.max(5, r * 0.22) : Math.max(3.5, r * 0.14),
    hudAlpha(locked ? theme.accent : theme.light, alpha),
    locked ? 0.9 : 0.65,
    locked ? 2.6 : 1.6,
    1.0
  )

  // 5. Optional label & range readouts with dark translucent pills for legibility over 3D grid
  const textSize = 9
  if (opts.label) {
    const labelStr = opts.label.toUpperCase()
    const tw = measureTextWidth(labelStr, textSize, 0.08, opts.atlas)
    const py = cy - r - tickOut - 14
    drawList.pushRect(cx - tw * 0.5 - 4, py - 2, tw + 8, textSize * 0.72 + 4, hudAlpha(theme.panelBack, alpha))
    drawHudText(drawList, labelStr, cx, py, {
      sizePx: textSize,
      tracking: 0.08,
      rgba: primaryCol,
      align: "center",
      baseline: "top",
      atlas: opts.atlas
    })
  }
  if (opts.rangeText) {
    const rangeStr = opts.rangeText.toUpperCase()
    const tw = measureTextWidth(rangeStr, textSize, 0.06, opts.atlas)
    const py = cy + r + tickOut + 6
    drawList.pushRect(cx - tw * 0.5 - 4, py - 2, tw + 8, textSize * 0.72 + 4, hudAlpha(theme.panelBack, alpha))
    drawHudText(drawList, rangeStr, cx, py, {
      sizePx: textSize,
      tracking: 0.06,
      rgba: hudAlpha(theme.light, alpha),
      align: "center",
      baseline: "top",
      atlas: opts.atlas
    })
  }

  return { drawn: true, screenX: cx, screenY: cy }
}

// ============================================================================
// 3. TelemetryTrace — Scrolling dual-channel sparkline/oscilloscope
// ============================================================================

export interface TelemetryTraceOptions {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Channel 0 samples ordered oldest -> newest. */
  readonly primary: ReadonlyArray<number> | Float32Array
  /** Optional channel 1 samples ordered oldest -> newest. */
  readonly secondary?: ReadonlyArray<number> | Float32Array | undefined
  readonly minValue?: number | undefined
  readonly maxValue?: number | undefined
  readonly unit?: string | undefined
  readonly primaryLabel?: string | undefined
  readonly secondaryLabel?: string | undefined
  readonly timeSpanLabel?: string | undefined
  readonly nowLabel?: string | undefined
  /** Optional dashed horizontal threshold reference line in data units. */
  readonly threshold?: number | undefined
  /** Explicit data provenance status; never fakes a zero trace when non-`"ok"`. */
  readonly status?: HudMetricStatus | undefined
  readonly decimals?: number | undefined
  readonly theme?: HudTheme | undefined
  readonly alpha?: number | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

const findBounds = (
  primary: ReadonlyArray<number> | Float32Array,
  secondary?: ReadonlyArray<number> | Float32Array
): { readonly min: number; readonly max: number; readonly hasFinite: boolean } => {
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  const scan = (arr: ReadonlyArray<number> | Float32Array) => {
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i]!
      if (!Number.isFinite(v)) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  scan(primary)
  if (secondary) scan(secondary)
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, hasFinite: false }
  }
  return { min, max, hasFinite: true }
}

const lastFinite = (arr: ReadonlyArray<number> | Float32Array): number | null => {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i]!
    if (Number.isFinite(v)) return v
  }
  return null
}

/**
 * Draws a scrolling dual-channel telemetry oscilloscope (`hd_telemetry` in `draw.coax`)
 * on an aligned 5×9 time/value lattice with unit labels, min/max bounds, and optional threshold line.
 */
export const drawTelemetryTrace = (
  drawList: HudDrawList,
  opts: TelemetryTraceOptions
): void => {
  const theme = opts.theme ?? GRID_MONOCHROME_THEME
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? 1))
  const status = opts.status ?? "ok"
  if (opts.width <= 12 || opts.height <= 12 || alpha <= 0.001) return

  const labelSize = 8.5
  const headerH = opts.primaryLabel || opts.secondaryLabel || opts.unit ? 14 : 0
  const yAxisW = 34
  const bottomH = 14
  const plotX = opts.x + yAxisW
  const plotY = opts.y + headerH
  const plotW = Math.max(16, opts.width - yAxisW - 4)
  const plotH = Math.max(16, opts.height - headerH - bottomH)

  // Bounds calculation
  const autoBounds = findBounds(opts.primary, opts.secondary)
  const minVal = opts.minValue !== undefined && Number.isFinite(opts.minValue)
    ? opts.minValue
    : Math.min(0, autoBounds.min)
  let maxVal = opts.maxValue !== undefined && Number.isFinite(opts.maxValue)
    ? opts.maxValue
    : autoBounds.max
  if (opts.threshold !== undefined && Number.isFinite(opts.threshold) && opts.maxValue === undefined) {
    maxVal = Math.max(maxVal, opts.threshold * 1.1)
  }
  if (maxVal <= minVal + 1e-6) {
    maxVal = minVal + 1
  }
  const span = maxVal - minVal

  // 1. Optional header legend + latest formatted value
  if (headerH > 0) {
    const latestPrimary = status === "ok" ? lastFinite(opts.primary) : null
    const latestStr = formatHudMetric(latestPrimary, status, opts.unit, { decimals: opts.decimals })
    let leftText = ""
    if (opts.primaryLabel) leftText = opts.primaryLabel.toUpperCase()
    if (opts.secondaryLabel) {
      leftText = leftText ? `${leftText} / ${opts.secondaryLabel.toUpperCase()}` : opts.secondaryLabel.toUpperCase()
    }
    if (leftText) {
      drawHudText(drawList, leftText, opts.x, opts.y, {
        sizePx: labelSize,
        tracking: 0.08,
        rgba: hudAlpha(theme.light, alpha),
        maxWidthPx: Math.max(0, opts.width - 78),
        atlas: opts.atlas
      })
    }
    drawHudText(drawList, latestStr, opts.x + opts.width, opts.y, {
      sizePx: labelSize,
      tracking: 0.04,
      rgba: hudAlpha(status === "ok" ? theme.accent : theme.white, alpha),
      align: "right",
      maxWidthPx: 80,
      atlas: opts.atlas
    })
  }

  // 2. Aligned 5×9 coordinate lattice
  const hGridCol = hudAlpha(theme.outline, 0.7 * alpha)
  const vGridCol = hudAlpha(theme.outline, 0.45 * alpha)
  for (let r = 0; r < 5; r++) {
    const yy = plotY + (plotH * r) / 4
    drawList.pushStroke2d(plotX, yy, plotX + plotW, yy, hGridCol, 0.45, 0.8, 0.75)
  }
  for (let c = 0; c < 9; c++) {
    const xx = plotX + (plotW * c) / 8
    drawList.pushStroke2d(xx, plotY, xx, plotY + plotH, vGridCol, 0.45, 0.8, 0.6)
  }

  // 3. Optional dashed threshold reference line
  if (opts.threshold !== undefined && Number.isFinite(opts.threshold)) {
    const tNorm = Math.min(1, Math.max(0, (opts.threshold - minVal) / span))
    const ty = plotY + plotH * (1 - tNorm)
    drawList.pushStroke2d(
      plotX,
      ty,
      plotX + plotW,
      ty,
      hudAlpha(theme.light, 0.85 * alpha),
      0.6,
      1.4,
      0.85,
      0.85,
      "dashed",
      0,
      8
    )
  }

  // 4. Dual-channel waveforms (suppressed into explicit status badge when non-ok)
  const drawSeries = (
    samples: ReadonlyArray<number> | Float32Array,
    rgba: RgbaTuple,
    corePx: number,
    glowPx: number,
    light: number
  ): void => {
    const n = samples.length
    if (n < 2) return
    let hasPrev = false
    let prevX = 0
    let prevY = 0
    for (let i = 0; i < n; i++) {
      const v = samples[i]!
      if (!Number.isFinite(v)) {
        hasPrev = false
        continue
      }
      const norm = Math.min(1, Math.max(0, (v - minVal) / span))
      const sx = plotX + (plotW * i) / (n - 1)
      const sy = plotY + plotH * (1 - norm)
      if (hasPrev) {
        drawList.pushStroke2d(prevX, prevY, sx, sy, rgba, corePx, glowPx, light, light)
      }
      prevX = sx
      prevY = sy
      hasPrev = true
    }
  }

  if (status === "ok") {
    if (opts.secondary && opts.secondary.length >= 2) {
      drawSeries(opts.secondary, hudAlpha(theme.mid, 0.9 * alpha), 0.65, 1.4, 0.75)
    }
    if (opts.primary.length >= 2) {
      drawSeries(opts.primary, hudAlpha(theme.accent, alpha), 0.95, 2.4, 1.0)
    }
  } else {
    const badge = hudStatusLabel(status)
    const bw = Math.min(plotW - 8, measureTextWidth(badge, 9.5, 0.12, opts.atlas) + 14)
    const bh = 16
    const bx = plotX + (plotW - bw) * 0.5
    const by = plotY + (plotH - bh) * 0.5
    drawList.pushRect(bx, by, bw, bh, hudAlpha(theme.panelBack, alpha))
    drawList.pushStroke2d(bx, by, bx + bw, by, hudAlpha(theme.light, alpha), 0.6, 1.2, 0.9)
    drawList.pushStroke2d(bx, by + bh, bx + bw, by + bh, hudAlpha(theme.light, alpha), 0.6, 1.2, 0.9)
    drawHudText(drawList, badge, bx + bw * 0.5, by + bh * 0.5, {
      sizePx: 9.5,
      tracking: 0.12,
      rgba: hudAlpha(theme.white, alpha),
      align: "center",
      baseline: "middle",
      atlas: opts.atlas
    })
  }

  // 5. Y-axis min/max bounds + time axis labels
  const fmtBound = (v: number): string =>
    Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 1 : 0)
  drawHudText(drawList, fmtBound(maxVal), plotX - 4, plotY, {
    sizePx: 8,
    rgba: hudAlpha(theme.mid, alpha),
    align: "right",
    baseline: "top",
    maxWidthPx: yAxisW - 4,
    atlas: opts.atlas
  })
  drawHudText(drawList, fmtBound(minVal), plotX - 4, plotY + plotH, {
    sizePx: 8,
    rgba: hudAlpha(theme.mid, alpha),
    align: "right",
    baseline: "baseline",
    maxWidthPx: yAxisW - 4,
    atlas: opts.atlas
  })

  const axisY = plotY + plotH + 4
  drawHudText(drawList, opts.timeSpanLabel ?? "T - N", plotX, axisY, {
    sizePx: 8,
    tracking: 0.06,
    uppercase: true,
    rgba: hudAlpha(theme.mid, alpha),
    align: "left",
    baseline: "top",
    atlas: opts.atlas
  })
  drawHudText(drawList, opts.nowLabel ?? "NOW", plotX + plotW, axisY, {
    sizePx: 8,
    tracking: 0.06,
    uppercase: true,
    rgba: hudAlpha(status === "ok" ? theme.accent : theme.dim, alpha),
    align: "right",
    baseline: "top",
    atlas: opts.atlas
  })
}

// ============================================================================
// 4. SegmentedMeter — 24-segment horizontal/radial bank + HudTrail + threshold
// ============================================================================

export type SegmentedMeterOrientation = "horizontal" | "radial"

export interface SegmentedMeterOptions {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly label: string
  /** Normalized fill share in `[0, 1]`. Ignored when `status !== "ok"`. */
  readonly value: number | null | undefined
  readonly status?: HudMetricStatus | undefined
  /** Optional explicit readout string; defaults to `formatHudMetric(value * 100, status, "%")`. */
  readonly readout?: string | undefined
  /** Optional caller-owned `HudTrail` state for delayed drop catch-up segments. */
  readonly trail?: HudTrail | undefined
  /** Number of discrete segments (default `24`). */
  readonly segments?: number | undefined
  readonly orientation?: SegmentedMeterOrientation | undefined
  /** Optional threshold tick mark in `[0, 1]` (e.g. `0.65`). */
  readonly threshold?: number | undefined
  readonly theme?: HudTheme | undefined
  readonly alpha?: number | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

/**
 * Draws a 24-segment horizontal or radial instrument bank (`hd_meters`) with integrated
 * `HudTrail` trailing segments, threshold tick mark, and explicit `STALE`/`N/A`/`REFUSED` handling.
 */
export const drawSegmentedMeter = (
  drawList: HudDrawList,
  opts: SegmentedMeterOptions
): void => {
  const theme = opts.theme ?? GRID_MONOCHROME_THEME
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? 1))
  const status = opts.status ?? "ok"
  const segments = Math.max(1, Math.floor(opts.segments ?? 24))
  if (opts.width <= 8 || opts.height <= 8 || alpha <= 0.001) return

  const isHealthy =
    status === "ok" &&
    opts.value !== null &&
    opts.value !== undefined &&
    Number.isFinite(opts.value)

  const effectiveStatus: HudMetricStatus = isHealthy
    ? "ok"
    : status === "ok"
      ? "unknown"
      : status

  const fillShare = isHealthy
    ? opts.trail?.on
      ? hudShare(opts.trail.fill)
      : hudShare(opts.value!)
    : 0
  const trailShare = isHealthy && opts.trail?.on ? hudShare(opts.trail.trail) : fillShare

  const litCount = isHealthy ? hudSegmentCount(fillShare, segments) : 0
  const trailCount = isHealthy ? hudSegmentCount(trailShare, segments) : 0

  const readoutText =
    opts.readout !== undefined && effectiveStatus === "ok"
      ? opts.readout
      : formatHudMetric(isHealthy ? fillShare * 100 : null, effectiveStatus, "%", { decimals: 0 })

  const orientation = opts.orientation ?? "horizontal"

  if (orientation === "radial") {
    const cx = opts.x + opts.width * 0.5
    const cy = opts.y + opts.height * 0.52
    const outerR = Math.max(12, Math.min(opts.width, opts.height) * 0.42)
    const innerR = outerR * 0.72
    const startAngle = Math.PI * 0.75 // 135° (bottom-left)
    const sweep = Math.PI * 1.5 // 270° clockwise to bottom-right

    for (let i = 0; i < segments; i++) {
      const a = startAngle + (sweep * (i + 0.5)) / segments
      const p0 = hudArcPoint(cx, cy, innerR, innerR, a)
      const p1 = hudArcPoint(cx, cy, outerR, outerR, a)
      let col: RgbaTuple
      let corePx = 1.4
      if (i < litCount) {
        col = hudAlpha(theme.accent, alpha)
        corePx = 1.8
      } else if (i < trailCount) {
        col = hudAlpha(theme.light, 0.55 * alpha)
        corePx = 1.5
      } else {
        col = hudAlpha(theme.outline, 0.45 * alpha)
      }
      drawList.pushStroke2d(p0.x, p0.y, p1.x, p1.y, col, corePx, 1.6, i < litCount ? 1.0 : 0.65)
    }

    // Optional radial threshold tick
    if (opts.threshold !== undefined && Number.isFinite(opts.threshold)) {
      const ta = startAngle + sweep * hudShare(opts.threshold)
      const t0 = hudArcPoint(cx, cy, innerR - 4, innerR - 4, ta)
      const t1 = hudArcPoint(cx, cy, outerR + 4, outerR + 4, ta)
      drawList.pushStroke2d(t0.x, t0.y, t1.x, t1.y, hudAlpha(theme.white, alpha), 0.9, 2.0, 1.0)
    }

    drawHudText(drawList, readoutText, cx, cy - 2, {
      sizePx: Math.min(13, Math.max(8.5, outerR * 0.34)),
      rgba: hudAlpha(isHealthy ? theme.white : theme.mid, alpha),
      align: "center",
      baseline: "middle",
      maxWidthPx: innerR * 1.8,
      atlas: opts.atlas
    })
    drawHudText(drawList, opts.label, cx, cy + outerR * 0.68, {
      sizePx: 8,
      tracking: 0.08,
      uppercase: true,
      rgba: hudAlpha(theme.mid, alpha),
      align: "center",
      baseline: "top",
      maxWidthPx: opts.width,
      atlas: opts.atlas
    })
    return
  }

  // Horizontal segmented bank
  const labelSize = 9
  const headerH = 13
  const readoutW = Math.min(opts.width * 0.42, Math.max(46, measureTextWidth(readoutText, labelSize, 0.04, opts.atlas) + 4))
  drawHudText(drawList, opts.label, opts.x, opts.y, {
    sizePx: labelSize,
    tracking: 0.08,
    uppercase: true,
    rgba: hudAlpha(theme.mid, alpha),
    align: "left",
    baseline: "top",
    maxWidthPx: Math.max(0, opts.width - readoutW - 6),
    atlas: opts.atlas
  })
  drawHudText(drawList, readoutText, opts.x + opts.width, opts.y, {
    sizePx: labelSize,
    tracking: 0.04,
    rgba: hudAlpha(isHealthy ? theme.white : theme.light, alpha),
    align: "right",
    baseline: "top",
    maxWidthPx: readoutW,
    atlas: opts.atlas
  })

  const barY = opts.y + headerH
  const barH = Math.max(6, Math.min(14, opts.height - headerH - 2))
  const gapPx = opts.width >= segments * 5 ? 2 : 1
  const segW = Math.max(1, (opts.width - gapPx * (segments - 1)) / segments)

  for (let i = 0; i < segments; i++) {
    const sx = opts.x + i * (segW + gapPx)
    if (i < litCount) {
      drawList.pushRect(sx, barY, segW, barH, hudAlpha(theme.accent, alpha))
    } else if (i < trailCount) {
      drawList.pushRect(sx, barY, segW, barH, hudAlpha(theme.light, 0.5 * alpha))
    } else {
      drawList.pushRect(sx, barY, segW, barH, hudAlpha(theme.outline, 0.35 * alpha))
    }
  }

  // Optional threshold tick mark crossing the bar
  if (opts.threshold !== undefined && Number.isFinite(opts.threshold)) {
    const tx = opts.x + opts.width * hudShare(opts.threshold)
    drawList.pushStroke2d(
      tx,
      barY - 3,
      tx,
      barY + barH + 3,
      hudAlpha(theme.white, alpha),
      0.85,
      2.0,
      1.0
    )
  }
}

// ============================================================================
// 5. LeaderCallout — 3D projection, 0.15s settled fade & de-overlap layout
// ============================================================================

/** Exact fade duration in seconds matching `metaverse/engine/ui/hud-sight.coax` (`HUD_SIGHT_FADE`). */
export const HUD_SIGHT_FADE_SEC = 0.15
/** Consecutive disagreeing samples required before visibility toggles (`HUD_SIGHT_HOLD`). */
export const HUD_SIGHT_HOLD_FRAMES = 2

export interface CalloutSightState {
  shown: boolean
  disagreeCount: number
  initialized: boolean
  /** Current opacity share in `[0, 1]` faded over `HUD_SIGHT_FADE_SEC = 0.15s`. */
  alpha: number
}

/** Creates a caller-owned settled visibility state (`HudSight`). */
export const createCalloutSight = (initialVisible?: boolean): CalloutSightState => {
  if (initialVisible === undefined) {
    return { shown: false, disagreeCount: 0, initialized: false, alpha: 0 }
  }
  return {
    shown: initialVisible,
    disagreeCount: 0,
    initialized: true,
    alpha: initialVisible ? 1 : 0
  }
}

/**
 * Advances a callout's settled visibility & `0.15s` fade matching `hud-sight.coax`:
 * - First step (or `dtSec >= 1`) snaps immediately with no fade lag.
 * - Ignores single-frame stray flicker (`HUD_SIGHT_HOLD_FRAMES = 2` consecutive disagreements required).
 * - Fades `alpha` linearly toward `shown ? 1 : 0` over `0.15 s`.
 *
 * Mutates `state` in place (zero allocation) and returns it.
 */
export const stepCalloutSight = (
  state: CalloutSightState,
  visibleNow: boolean,
  dtSec: number
): CalloutSightState => {
  const holdRequired = dtSec >= 1 ? 1 : HUD_SIGHT_HOLD_FRAMES
  if (!state.initialized) {
    state.initialized = true
    state.shown = visibleNow
    state.disagreeCount = 0
    state.alpha = visibleNow ? 1 : 0
    return state
  }

  if (visibleNow === state.shown) {
    state.disagreeCount = 0
  } else {
    state.disagreeCount += 1
    if (state.disagreeCount >= holdRequired) {
      state.shown = visibleNow
      state.disagreeCount = 0
    }
  }

  const step = dtSec > 0 ? dtSec / HUD_SIGHT_FADE_SEC : 0
  const nextAlpha = state.shown ? state.alpha + step : state.alpha - step
  state.alpha = nextAlpha < 0 ? 0 : nextAlpha > 1 ? 1 : nextAlpha
  return state
}

export type LeaderCalloutSide = "left" | "right"

export interface LeaderCalloutLayoutInput {
  readonly id: string
  readonly anchorX: number
  readonly anchorY: number
  readonly width: number
  readonly height: number
  readonly priority?: number | undefined
  readonly preferredSide?: LeaderCalloutSide | "auto" | undefined
  readonly visible?: boolean | undefined
}

export interface LeaderCalloutLayoutOptions {
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly margin?: number | undefined
  readonly gap?: number | undefined
  readonly stemLength?: number | undefined
  readonly elbowLength?: number | undefined
}

export interface LeaderCalloutPlacement {
  readonly id: string
  readonly anchorX: number
  readonly anchorY: number
  readonly stemEndX: number
  readonly stemEndY: number
  readonly elbowX: number
  readonly elbowY: number
  readonly attachX: number
  readonly attachY: number
  readonly boxX: number
  readonly boxY: number
  readonly width: number
  readonly height: number
  readonly side: LeaderCalloutSide
}

interface MutablePlacement {
  readonly inputIndex: number
  readonly id: string
  readonly anchorX: number
  readonly anchorY: number
  readonly naturalY: number
  readonly width: number
  readonly height: number
  readonly priority: number
  side: LeaderCalloutSide
  boxX: number
  boxY: number
}

const clampRange = (v: number, lo: number, hi: number): number =>
  hi < lo ? lo : v < lo ? lo : v > hi ? hi : v

const computeLeaderGeometry = (
  p: MutablePlacement,
  elbowLength: number
): LeaderCalloutPlacement => {
  const boxMidX = p.boxX + p.width * 0.5
  const side: LeaderCalloutSide = boxMidX >= p.anchorX ? "right" : "left"
  const attachX = side === "right" ? p.boxX : p.boxX + p.width
  const attachY = p.boxY + p.height * 0.5

  const dx = attachX - p.anchorX
  const dy = attachY - p.anchorY
  const dirX = dx >= 0 ? 1 : -1
  const dirY = dy >= 0 ? 1 : -1
  const diag = Math.min(Math.abs(dx), Math.abs(dy), elbowLength)

  const stemEndX = p.anchorX
  const stemEndY = attachY - dirY * diag
  const elbowX = p.anchorX + dirX * diag
  const elbowY = attachY

  return {
    id: p.id,
    anchorX: p.anchorX,
    anchorY: p.anchorY,
    stemEndX,
    stemEndY,
    elbowX,
    elbowY,
    attachX,
    attachY,
    boxX: p.boxX,
    boxY: p.boxY,
    width: p.width,
    height: p.height,
    side
  }
}

/**
 * Deterministic 1D/2D de-overlap layout solver for screen-space leader callouts.
 * Computes stem + 45° elbow + cut-corner box positions while guaranteeing callout boxes
 * never overlap each other and stay cleanly within viewport margins.
 */
export const layoutLeaderCallouts = (
  items: ReadonlyArray<LeaderCalloutLayoutInput>,
  opts: LeaderCalloutLayoutOptions
): ReadonlyArray<LeaderCalloutPlacement> => {
  const margin = Math.max(0, opts.margin ?? 8)
  const gap = Math.max(1, opts.gap ?? 6)
  const stemLen = Math.max(4, opts.stemLength ?? 16)
  const elbowLen = Math.max(4, opts.elbowLength ?? 14)
  const vw = Math.max(margin * 2 + 1, opts.viewportWidth)
  const vh = Math.max(margin * 2 + 1, opts.viewportHeight)

  const nodes: Array<MutablePlacement> = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (it.visible === false) continue
    const w = Math.max(1, it.width)
    const h = Math.max(1, it.height)
    const preferRight =
      it.preferredSide === "right"
        ? true
        : it.preferredSide === "left"
          ? false
          : it.anchorX + elbowLen + 8 + w <= vw - margin
    const side: LeaderCalloutSide = preferRight ? "right" : "left"
    const rawX = side === "right" ? it.anchorX + elbowLen + 6 : it.anchorX - elbowLen - 6 - w
    const rawY = it.anchorY - stemLen - elbowLen - h * 0.5
    const clampedY = clampRange(rawY, margin, vh - margin - h)
    nodes.push({
      inputIndex: i,
      id: it.id,
      anchorX: it.anchorX,
      anchorY: it.anchorY,
      naturalY: clampedY,
      width: w,
      height: h,
      priority: it.priority ?? 0,
      side,
      boxX: clampRange(rawX, margin, vw - margin - w),
      boxY: clampedY
    })
  }

  // Deterministic ordering by vertical position, then horizontal, then priority/id
  nodes.sort(
    (a, b) =>
      a.boxY - b.boxY ||
      a.anchorX - b.anchorX ||
      b.priority - a.priority ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : a.inputIndex - b.inputIndex)
  )

  const overlapsPrior = (
    idx: number,
    candX: number,
    candY: number,
    w: number,
    h: number
  ): boolean => {
    for (let k = 0; k < idx; k++) {
      const o = nodes[k]!
      if (
        candX < o.boxX + o.width + gap - 1e-4 &&
        candX + w + gap - 1e-4 > o.boxX &&
        candY < o.boxY + o.height + gap - 1e-4 &&
        candY + h + gap - 1e-4 > o.boxY
      ) {
        return true
      }
    }
    return false
  }

  // Deterministic 1D/2D greedy placement against already-placed boxes:
  // tries vertical stacking in preferred column first, then opposite side / adjacent columns
  for (let i = 1; i < nodes.length; i++) {
    const cur = nodes[i]!
    if (!overlapsPrior(i, cur.boxX, cur.boxY, cur.width, cur.height)) {
      continue
    }

    const maxX = Math.max(margin, vw - margin - cur.width)
    const maxY = Math.max(margin, vh - margin - cur.height)
    const flipX =
      cur.side === "right"
        ? clampRange(cur.anchorX - elbowLen - 6 - cur.width, margin, maxX)
        : clampRange(cur.anchorX + elbowLen + 6, margin, maxX)

    const candidateXs: Array<number> = [cur.boxX, flipX]
    const colStep = cur.width + gap
    for (let step = 1; step <= 4; step++) {
      const rX = cur.boxX + colStep * step
      const lX = cur.boxX - colStep * step
      if (rX <= maxX) candidateXs.push(rX)
      if (lX >= margin) candidateXs.push(lX)
    }

    let placed = false
    for (let c = 0; c < candidateXs.length && !placed; c++) {
      const cx = candidateXs[c]!
      // Collect candidate Y positions in this column: naturalY, below each prior box, above each prior box, top/bottom
      const ys: Array<number> = [cur.naturalY, margin]
      for (let k = 0; k < i; k++) {
        const o = nodes[k]!
        if (cx < o.boxX + o.width + gap - 1e-4 && cx + cur.width + gap - 1e-4 > o.boxX) {
          const below = o.boxY + o.height + gap
          if (below <= maxY) ys.push(below)
          const above = o.boxY - cur.height - gap
          if (above >= margin) ys.push(above)
        }
      }
      // Pick closest non-overlapping Y to cur.naturalY
      let bestY = -1
      let bestDist = Number.POSITIVE_INFINITY
      for (let yi = 0; yi < ys.length; yi++) {
        const cy = clampRange(ys[yi]!, margin, maxY)
        if (!overlapsPrior(i, cx, cy, cur.width, cur.height)) {
          const dist = Math.abs(cy - cur.naturalY)
          if (dist < bestDist) {
            bestDist = dist
            bestY = cy
          }
        }
      }
      if (bestY >= 0) {
        cur.boxX = cx
        cur.boxY = bestY
        cur.side = cx + cur.width * 0.5 >= cur.anchorX ? "right" : "left"
        placed = true
      }
    }
  }

  // Restore caller's original input order for predictable indexing
  nodes.sort((a, b) => a.inputIndex - b.inputIndex)
  return nodes.map((n) => computeLeaderGeometry(n, elbowLen))
}

export interface LeaderCalloutOptions {
  /** Pre-resolved screen layout from `layoutLeaderCallouts`, OR omit to provide `anchorX/Y` or `worldPos`. */
  readonly placement?: LeaderCalloutPlacement | undefined
  readonly anchorX?: number | undefined
  readonly anchorY?: number | undefined
  readonly worldPos?: Vec3Tuple | undefined
  readonly viewProj?: Float32Array | undefined
  readonly viewport?: ViewportSize | undefined
  readonly title: string
  readonly subtitle?: string | undefined
  readonly valueText?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly preferredSide?: LeaderCalloutSide | "auto" | undefined
  readonly active?: boolean | undefined
  /** Opacity share from `CalloutSightState.alpha` (0..1, skips drawing if `<= 0.005`). */
  readonly alpha?: number | undefined
  readonly theme?: HudTheme | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

export interface LeaderCalloutDrawResult {
  readonly drawn: boolean
  readonly placement: LeaderCalloutPlacement | null
}

/**
 * Draws a world-anchored or screen-anchored leader callout:
 * anchor diamond + vertical stem + 45° elbow + cut-corner label card with MSDF text.
 */
export const drawLeaderCallout = (
  drawList: HudDrawList,
  opts: LeaderCalloutOptions
): LeaderCalloutDrawResult => {
  const theme = opts.theme ?? GRID_MONOCHROME_THEME
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? 1))
  if (alpha <= 0.005) return { drawn: false, placement: null }

  let placement = opts.placement ?? null
  if (!placement) {
    let ax = opts.anchorX ?? 0
    let ay = opts.anchorY ?? 0
    if (opts.worldPos !== undefined) {
      if (!opts.viewProj || !opts.viewport) {
        return { drawn: false, placement: null }
      }
      const proj = projectWorldToScreen(
        opts.worldPos,
        opts.viewProj,
        opts.viewport.width,
        opts.viewport.height
      )
      if (!proj.inFront) {
        return { drawn: false, placement: null }
      }
      ax = proj.x
      ay = proj.y
    }
    const titleW = measureTextWidth(opts.title.toUpperCase(), 9.5, 0.08, opts.atlas)
    const subW = opts.subtitle ? measureTextWidth(opts.subtitle, 8.5, 0.04, opts.atlas) : 0
    const valW = opts.valueText ? measureTextWidth(opts.valueText, 9, 0.04, opts.atlas) + 12 : 0
    const boxW = opts.width ?? Math.max(92, Math.ceil(Math.max(titleW + valW, subW) + 22))
    const boxH = opts.height ?? (opts.subtitle ? 34 : 22)
    const vw = opts.viewport?.width ?? Math.max(ax + boxW + 48, 640)
    const vh = opts.viewport?.height ?? Math.max(ay + boxH + 48, 480)
    const solved = layoutLeaderCallouts(
      [
        {
          id: "callout",
          anchorX: ax,
          anchorY: ay,
          width: boxW,
          height: boxH,
          preferredSide: opts.preferredSide
        }
      ],
      { viewportWidth: vw, viewportHeight: vh }
    )
    placement = solved[0] ?? null
  }
  if (!placement) return { drawn: false, placement: null }

  const active = opts.active ?? false
  const accentCol = hudAlpha(active ? theme.accent : theme.white, alpha)
  const lineCol = hudAlpha(active ? theme.accent : theme.light, 0.85 * alpha)
  const outlineCol = hudAlpha(theme.outline, alpha)

  // 1. Anchor diamond + vertical stem + 45° elbow + horizontal lead-in
  drawDiamond(drawList, placement.anchorX, placement.anchorY, 3.5, accentCol, 0.85, 2.2, 1.0)
  if (Math.hypot(placement.stemEndX - placement.anchorX, placement.stemEndY - placement.anchorY) > 0.5) {
    drawList.pushStroke2d(
      placement.anchorX,
      placement.anchorY,
      placement.stemEndX,
      placement.stemEndY,
      lineCol,
      0.7,
      1.6,
      0.9
    )
  }
  if (Math.hypot(placement.elbowX - placement.stemEndX, placement.elbowY - placement.stemEndY) > 0.5) {
    drawList.pushStroke2d(
      placement.stemEndX,
      placement.stemEndY,
      placement.elbowX,
      placement.elbowY,
      lineCol,
      0.7,
      1.6,
      0.9
    )
  }
  if (Math.hypot(placement.attachX - placement.elbowX, placement.attachY - placement.elbowY) > 0.5) {
    drawList.pushStroke2d(
      placement.elbowX,
      placement.elbowY,
      placement.attachX,
      placement.attachY,
      lineCol,
      0.7,
      1.6,
      0.9
    )
  }

  // 2. Cut-corner label card (`cut = HUD_CUT_BUTTON = 7`)
  const bx = placement.boxX
  const by = placement.boxY
  const bw = placement.width
  const bh = placement.height
  const cut = Math.min(HUD_CUT_BUTTON, bw * 0.35, bh * 0.4)

  drawList.pushCutRect(bx, by, bw, bh, cut, hudAlpha(theme.panelBack, alpha))
  for (let i = 0; i < 6; i++) {
    const a = hudFramePoint(bx, by, bx + bw, by + bh, cut, i)
    const b = hudFramePoint(bx, by, bx + bw, by + bh, cut, i + 1)
    drawList.pushStroke2d(a.x, a.y, b.x, b.y, active ? lineCol : outlineCol, 0.6, 1.3, 0.85)
  }

  // Bright leading edge bar on attachment side
  if (placement.side === "right") {
    drawList.pushRect(bx, by + 2, 2.5, Math.max(2, bh - cut - 2), accentCol)
  } else {
    drawList.pushRect(bx + bw - 2.5, by + cut, 2.5, Math.max(2, bh - cut - 2), accentCol)
  }

  // 3. Crisp MSDF text inside label card
  const padX = 8
  const titleY = opts.subtitle ? by + 6 : by + bh * 0.5
  const titleBaseline = opts.subtitle ? "top" : "middle"
  const valW = opts.valueText
    ? Math.min(bw * 0.42, measureTextWidth(opts.valueText, 9, 0.04, opts.atlas) + 4)
    : 0
  drawHudText(drawList, opts.title, bx + padX, titleY, {
    sizePx: 9.5,
    tracking: 0.08,
    uppercase: true,
    rgba: hudAlpha(active ? theme.accent : theme.white, alpha),
    align: "left",
    baseline: titleBaseline,
    maxWidthPx: Math.max(0, bw - padX * 2 - valW - (valW > 0 ? 6 : 0) - cut * 0.5),
    atlas: opts.atlas
  })
  if (opts.valueText) {
    drawHudText(drawList, opts.valueText, bx + bw - padX - cut * 0.4, titleY, {
      sizePx: 9,
      tracking: 0.04,
      rgba: hudAlpha(theme.white, alpha),
      align: "right",
      baseline: titleBaseline,
      maxWidthPx: valW,
      atlas: opts.atlas
    })
  }
  if (opts.subtitle) {
    drawHudText(drawList, opts.subtitle, bx + padX, by + 19, {
      sizePx: 8.5,
      tracking: 0.04,
      rgba: hudAlpha(theme.mid, alpha),
      align: "left",
      baseline: "top",
      maxWidthPx: Math.max(0, bw - padX * 2),
      atlas: opts.atlas
    })
  }

  return { drawn: true, placement }
}

// ============================================================================
// 6. AdvisoryBanner — Rocinante-style fault/refusal banner (monochrome-safe)
// ============================================================================

export type AdvisorySeverity = "fault" | "warning" | "info"

export interface AdvisoryBannerOptions {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly title: string
  readonly detail: string
  readonly severity?: AdvisorySeverity | undefined
  /** Active faults render an inverted monochrome header bar + `"ACTIVE / ACK REQUIRED"`. */
  readonly active?: boolean | undefined
  readonly statusText?: string | undefined
  readonly theme?: HudTheme | undefined
  readonly alpha?: number | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

/**
 * Draws a Rocinante-style fault/refusal advisory banner (`hd_advisory` in `draw.coax`):
 * inverted monochrome header bar (survives pure B&W), exclamation diamond (`!`),
 * fitted detail text, separator rule, and explicit status readout.
 */
export const drawAdvisoryBanner = (
  drawList: HudDrawList,
  opts: AdvisoryBannerOptions
): void => {
  const theme = opts.theme ?? GRID_MONOCHROME_THEME
  const alpha = Math.min(1, Math.max(0, opts.alpha ?? 1))
  const active = opts.active ?? true
  const severity = opts.severity ?? "fault"
  const w = Math.max(0, opts.width)
  const h = Math.max(0, opts.height)
  if (w < 32 || h < 28 || alpha <= 0.001) return

  const x0 = opts.x
  const y0 = opts.y
  const cut = Math.min(HUD_CUT_PANEL, w * 0.25, h * 0.35)

  // 1. Cut-corner outer frame
  drawHudFrame(drawList, {
    x: x0,
    y: y0,
    width: w,
    height: h,
    cut,
    theme,
    active,
    backing: true,
    alpha
  })

  // 2. Inverted monochrome (or fault-accent) header bar
  const headerH = Math.min(20, Math.max(14, h * 0.28))
  const barBg = active
    ? severity === "fault"
      ? hudAlpha(theme.faultBg, alpha)
      : severity === "warning"
        ? hudAlpha(theme.white, alpha)
        : hudAlpha(theme.light, alpha)
    : hudAlpha(theme.dim, 0.35 * alpha)
  const barFg = active ? hudAlpha(theme.faultFg, alpha) : hudAlpha(theme.light, alpha)

  drawList.pushRect(x0 + 2, y0 + 2, Math.max(0, w - cut - 4), headerH, barBg)
  drawHudText(drawList, opts.title, x0 + 10, y0 + 2 + headerH * 0.5, {
    sizePx: 9.5,
    tracking: 0.12,
    uppercase: true,
    rgba: barFg,
    align: "left",
    baseline: "middle",
    maxWidthPx: Math.max(0, w - cut - 18),
    atlas: opts.atlas
  })

  // 3. Exclamation diamond (`!`) on the left of body region
  const bodyTop = y0 + headerH + 6
  const bodyH = Math.max(16, h - headerH - 10)
  const diamondR = Math.min(11, bodyH * 0.36)
  const diamondCx = x0 + 14 + diamondR
  const diamondCy = bodyTop + bodyH * 0.45
  const iconCol = hudAlpha(active ? (severity === "fault" ? theme.faultBg : theme.accent) : theme.mid, alpha)

  drawDiamond(drawList, diamondCx, diamondCy, diamondR, iconCol, 0.9, 2.2, 1.0)
  drawHudText(drawList, "!", diamondCx, diamondCy, {
    sizePx: Math.max(9, diamondR * 1.15),
    rgba: iconCol,
    align: "center",
    baseline: "middle",
    atlas: opts.atlas
  })

  // 4. Concise detail text + divider + explicit acknowledgment/status line
  const textX = diamondCx + diamondR + 12
  const textW = Math.max(0, x0 + w - textX - 10)
  drawHudText(drawList, opts.detail, textX, bodyTop + 2, {
    sizePx: 9.5,
    rgba: hudAlpha(theme.white, alpha),
    align: "left",
    baseline: "top",
    maxWidthPx: textW,
    atlas: opts.atlas
  })

  const ruleY = y0 + h - 22
  if (ruleY > bodyTop + 13) {
    drawList.pushStroke2d(
      textX,
      ruleY,
      x0 + w - 12,
      ruleY,
      hudAlpha(theme.outline, 0.85 * alpha),
      0.55,
      1.0,
      0.8
    )
  }

  const statusLine =
    opts.statusText ?? (active ? "ACTIVE / ACK REQUIRED" : "ACKNOWLEDGED / MONITORING")
  drawHudText(drawList, statusLine, textX, Math.max(bodyTop + 15, y0 + h - 16), {
    sizePx: 8.5,
    tracking: 0.08,
    uppercase: true,
    rgba: hudAlpha(active ? theme.accent : theme.mid, alpha),
    align: "left",
    baseline: "top",
    maxWidthPx: textW,
    atlas: opts.atlas
  })
}

// ============================================================================
// Declarative Effect Blueprints & JSX Intrinsics
// ============================================================================

/**
 * Ambient `HudDrawList` provided by `<hudOverlay>` / `HudOverlay` so nested HUD widgets
 * batch automatically into a single draw list without prop drilling.
 */
export class ParentHudDrawList extends Context.Service<ParentHudDrawList, HudDrawList>()(
  "@openagentsinc/effect-3d/ParentHudDrawList"
) {}

export interface HudWidgetHandle {
  readonly drawList: HudDrawList
  readonly setVisible: (visible: boolean) => void
}

export interface HudOverlayProps extends HudDrawListInit {
  readonly children?:
    | Effect.Effect<unknown, Effect3dError, World | GpuBackend | Scope.Scope>
    | ReadonlyArray<unknown>
    | null
    | undefined
    | false
}

const flattenHudChildren = (
  input: unknown
): ReadonlyArray<Effect.Effect<unknown, Effect3dError, World | GpuBackend | Scope.Scope>> => {
  if (!input) return []
  if (Array.isArray(input)) {
    const out: Array<Effect.Effect<unknown, Effect3dError, World | GpuBackend | Scope.Scope>> = []
    for (const item of input) out.push(...flattenHudChildren(item))
    return out
  }
  return [input as Effect.Effect<unknown, Effect3dError, World | GpuBackend | Scope.Scope>]
}

const resolveHudDrawList = (
  explicit?: HudDrawList,
  init?: HudDrawListInit
): Effect.Effect<HudDrawList, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    if (explicit) return explicit
    const parent = yield* Effect.serviceOption(ParentHudDrawList)
    if (parent._tag === "Some") return parent.value
    const world = yield* World
    return yield* world.createHudDrawList(init)
  })

/**
 * Declarative container blueprint that acquires a single Scope-owned `HudDrawList`
 * and provides it via `ParentHudDrawList` to all nested HUD widgets.
 */
export const HudOverlay = (
  props: HudOverlayProps
): Effect.Effect<HudDrawList, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const list = yield* world.createHudDrawList({
      label: props.label ?? "hud-overlay",
      maxQuads: props.maxQuads ?? 1024,
      maxStrokes: props.maxStrokes ?? 2048,
      zIndex: props.zIndex ?? 0,
      visible: props.visible ?? true
    })
    for (const child of flattenHudChildren(props.children)) {
      yield* child.pipe(Effect.provideService(ParentHudDrawList, list))
    }
    return list
  })

export interface HudFrameProps extends HudFrameOptions {
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
  readonly onFrame?: ((drawList: HudDrawList, state: FrameState) => void) | undefined
}

export const HudFrame = (
  props: HudFrameProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: props.title ? `hud-frame.${props.title}` : "hud-frame",
      zIndex: props.zIndex ?? 0
    })
    drawHudFrame(list, props)
    if (props.onFrame) {
      const cb = props.onFrame
      const world = yield* World
      yield* world.onFrame((state) => cb(list, state))
    }
    return { drawList: list, setVisible: list.setVisible }
  })

export interface ReticleProps extends ReticleOptions {
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
  readonly onFrame?: ((drawList: HudDrawList, state: FrameState) => void) | undefined
}

export const Reticle = (
  props: ReticleProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: props.label ? `reticle.${props.label}` : "reticle",
      zIndex: props.zIndex ?? 10
    })
    drawReticle(list, props)
    if (props.onFrame) {
      const cb = props.onFrame
      const world = yield* World
      yield* world.onFrame((state) => cb(list, state))
    }
    return { drawList: list, setVisible: list.setVisible }
  })

export interface TelemetryTraceProps extends TelemetryTraceOptions {
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
  readonly onFrame?: ((drawList: HudDrawList, state: FrameState) => void) | undefined
}

export const TelemetryTrace = (
  props: TelemetryTraceProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: props.primaryLabel ? `trace.${props.primaryLabel}` : "telemetry-trace",
      zIndex: props.zIndex ?? 5
    })
    drawTelemetryTrace(list, props)
    if (props.onFrame) {
      const cb = props.onFrame
      const world = yield* World
      yield* world.onFrame((state) => cb(list, state))
    }
    return { drawList: list, setVisible: list.setVisible }
  })

export interface SegmentedMeterProps extends SegmentedMeterOptions {
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
  readonly onFrame?: ((drawList: HudDrawList, state: FrameState) => void) | undefined
}

export const SegmentedMeter = (
  props: SegmentedMeterProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: `meter.${props.label}`,
      zIndex: props.zIndex ?? 5
    })
    drawSegmentedMeter(list, props)
    if (props.onFrame) {
      const cb = props.onFrame
      const world = yield* World
      yield* world.onFrame((state) => cb(list, state))
    }
    return { drawList: list, setVisible: list.setVisible }
  })

export interface LeaderCalloutProps extends LeaderCalloutOptions {
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
  readonly onFrame?: ((drawList: HudDrawList, state: FrameState) => void) | undefined
}

export const LeaderCallout = (
  props: LeaderCalloutProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: `callout.${props.title}`,
      zIndex: props.zIndex ?? 15
    })
    drawLeaderCallout(list, props)
    if (props.onFrame) {
      const cb = props.onFrame
      const world = yield* World
      yield* world.onFrame((state) => cb(list, state))
    }
    return { drawList: list, setVisible: list.setVisible }
  })

export interface AdvisoryBannerProps extends AdvisoryBannerOptions {
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
  readonly onFrame?: ((drawList: HudDrawList, state: FrameState) => void) | undefined
}

export const AdvisoryBanner = (
  props: AdvisoryBannerProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: `advisory.${props.title}`,
      zIndex: props.zIndex ?? 20
    })
    drawAdvisoryBanner(list, props)
    if (props.onFrame) {
      const cb = props.onFrame
      const world = yield* World
      yield* world.onFrame((state) => cb(list, state))
    }
    return { drawList: list, setVisible: list.setVisible }
  })

export interface MsdfTextProps extends HudTextOptions {
  readonly text: string
  readonly x: number
  readonly y: number
  readonly drawList?: HudDrawList | undefined
  readonly zIndex?: number | undefined
}

export const MsdfText = (
  props: MsdfTextProps
): Effect.Effect<HudWidgetHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const list = yield* resolveHudDrawList(props.drawList, {
      label: "msdf-text",
      zIndex: props.zIndex ?? 10
    })
    drawHudText(list, props.text, props.x, props.y, props)
    return { drawList: list, setVisible: list.setVisible }
  })
