// The OpenAgents mark (the power symbol) as exact geometry.
// Spec: docs/design/MARK.md. Generator: scripts/generate-mark.mjs.
//
// This module mirrors the constants and path builders of the generator so the
// kit never redraws the mark by hand. `tests/openagents-mark.test.ts` checks
// that the two stay equal. Do not change a number here without changing
// docs/design/MARK.md and scripts/generate-mark.mjs in the same commit.

/** Geometry in units of a 64-unit square. Origin top left, `y` grows downward. */
export const MARK = Object.freeze({
  /** Side of the square the mark is drawn in. */
  box: 64,
  /** Horizontal centre of the ring and the bar. */
  cx: 32,
  /** Radius of the ring, measured to the centre of its stroke. */
  ringRadius: 18,
  /** Stroke width of the ring and the bar. Round caps. */
  stroke: 5,
  /** Half the chord between the ring's two ends. */
  gapHalfWidth: 10,
  /** Height of the ring's two ends. */
  gapY: 18,
  /** Top of the bar, measured to the centre of its cap. */
  barTop: 10,
  /** Bottom of the bar, measured to the centre of its cap. */
  barBottom: 32,
  /** Corner radius of the tile. */
  tileRadius: 14,
  tileFill: "#000000",
  ink: "#FFFFFF"
} as const)

const rise = Math.sqrt(MARK.ringRadius ** 2 - MARK.gapHalfWidth ** 2) // √224

/** Values that follow from `MARK`. */
export const DERIVED = Object.freeze({
  /** Ring centre. 32.96663 */
  cy: MARK.gapY + rise,
  /** 33.749 */
  gapHalfAngleDeg: (Math.asin(MARK.gapHalfWidth / MARK.ringRadius) * 180) / Math.PI,
  /** 292.502 */
  ringSweepDeg: 360 - (2 * Math.asin(MARK.gapHalfWidth / MARK.ringRadius) * 180) / Math.PI,
  /** 22 */
  barLength: MARK.barBottom - MARK.barTop,
  /** 7.5 */
  inkTop: MARK.barTop - MARK.stroke / 2,
  /** 53.46663 */
  inkBottom: MARK.gapY + rise + MARK.ringRadius + MARK.stroke / 2,
  /** 11.5 */
  inkLeft: MARK.cx - MARK.ringRadius - MARK.stroke / 2,
  /** 52.5 */
  inkRight: MARK.cx + MARK.ringRadius + MARK.stroke / 2
})

export interface MarkPaths {
  readonly ring: string
  readonly bar: string
}

const n = (v: number): string => String(Math.round(v * 1000) / 1000)

/**
 * Stroked form: two open paths, drawn with round caps. This is the canonical
 * drawing. `box` scales the paths to another square (24 for the icon set); the
 * default is the 64-unit square of the spec.
 */
export const strokePaths = (box: number = MARK.box): MarkPaths => {
  const k = box / MARK.box
  const { cx, ringRadius: r, gapHalfWidth: g, gapY, barTop, barBottom } = MARK
  return {
    ring: `M${n((cx - g) * k)} ${n(gapY * k)}a${n(r * k)} ${n(r * k)} 0 1 0 ${n(2 * g * k)} 0`,
    bar: `M${n(cx * k)} ${n(barTop * k)}v${n((barBottom - barTop) * k)}`
  }
}

/**
 * Outlined form: the same shapes as closed, filled paths, in the 64-unit
 * square. Use it where strokes aren't supported.
 */
export const outlinePaths = (stroke: number = MARK.stroke): MarkPaths => {
  const { cx, ringRadius: r, gapHalfWidth: g, gapY, barTop, barBottom } = MARK
  const cy = DERIVED.cy
  const h = stroke / 2
  const ro = r + h
  const ri = r - h
  const scale = (px: number, py: number, k: number): readonly [number, number] => [
    cx + ((px - cx) * k) / r,
    cy + ((py - cy) * k) / r
  ]
  const [aox, aoy] = scale(cx - g, gapY, ro)
  const [aix, aiy] = scale(cx - g, gapY, ri)
  const [box, boy] = scale(cx + g, gapY, ro)
  const [bix, biy] = scale(cx + g, gapY, ri)
  const ring =
    `M${n(aox)} ${n(aoy)}` +
    `A${n(ro)} ${n(ro)} 0 1 0 ${n(box)} ${n(boy)}` + // outer edge, through the bottom
    `A${n(h)} ${n(h)} 0 0 0 ${n(bix)} ${n(biy)}` + // round cap at the right end
    `A${n(ri)} ${n(ri)} 0 1 1 ${n(aix)} ${n(aiy)}` + // inner edge, back
    `A${n(h)} ${n(h)} 0 0 0 ${n(aox)} ${n(aoy)}Z` // round cap at the left end
  const bar =
    `M${n(cx - h)} ${n(barTop)}` +
    `A${n(h)} ${n(h)} 0 0 1 ${n(cx + h)} ${n(barTop)}` +
    `V${n(barBottom)}` +
    `A${n(h)} ${n(h)} 0 0 1 ${n(cx - h)} ${n(barBottom)}Z`
  return { ring, bar }
}

/**
 * The stroke, in 64-unit space, that renders at `px` when the mark is drawn at
 * `size` px. Icon weight is `strokeForPx(1.5, size)` at 14, 16 or 20 px. Above
 * 24 px always use the standard stroke (`MARK.stroke`).
 */
export const strokeForPx = (px: number, size: number): number => (px * MARK.box) / size

/**
 * The mark fitted to the 24 viewBox of the icon set. Drawn with the icon set's
 * own stroke (1.5, round caps), so it sits beside the other icons at one weight.
 */
export const markIconPaths = (): ReadonlyArray<string> => {
  const p = strokePaths(24)
  return [p.ring, p.bar]
}

export interface MarkSvgOptions {
  /** `glyph`: the symbol alone. `tile`: on the black rounded square. */
  readonly variant?: "glyph" | "tile" | undefined
  /** Rendered width and height in px. */
  readonly size?: number | undefined
  /** Ink colour. The glyph defaults to `currentColor`, the tile to white. */
  readonly color?: string | undefined
  /** Tile fill. */
  readonly background?: string | undefined
  /** Emit filled paths instead of strokes. */
  readonly outline?: boolean | undefined
  /** Stroke width in 64-unit space. Only for the icon weight. */
  readonly stroke?: number | undefined
  /** Tile corner radius in 64-unit space. 0 for a full-bleed square. */
  readonly tileRadius?: number | undefined
  /** Accessible name. Without it the SVG is decorative. */
  readonly title?: string | undefined
}

/** The mark as an SVG string. Same output as `markSvg` in the generator. */
export const markSvg = (o: MarkSvgOptions = {}): string => {
  const variant = o.variant ?? "glyph"
  const size = o.size ?? 64
  const stroke = o.stroke ?? MARK.stroke
  const ink = o.color ?? (variant === "tile" ? MARK.ink : "currentColor")
  const a11y = o.title ? ` role="img" aria-label="${o.title}"` : ` aria-hidden="true"`
  const tile =
    variant === "tile"
      ? `<rect width="${MARK.box}" height="${MARK.box}" rx="${n(o.tileRadius ?? MARK.tileRadius)}" fill="${o.background ?? MARK.tileFill}"/>`
      : ""
  let body: string
  if (o.outline) {
    const p = outlinePaths(stroke)
    body = `<path d="${p.ring}${p.bar}" fill="${ink}"/>`
  } else {
    const p = strokePaths()
    const s = `fill="none" stroke="${ink}" stroke-width="${n(stroke)}" stroke-linecap="round"`
    body = `<path d="${p.ring}" ${s}/><path d="${p.bar}" ${s}/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MARK.box} ${MARK.box}" width="${size}" height="${size}"${a11y}>${tile}${body}</svg>\n`
}
