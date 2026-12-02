import type { HudDrawList } from "./ecs.ts"
import { HUD_GREY_WHITE } from "./hud.ts"
import type { RgbaTuple } from "./math.ts"

/**
 * Resolution-independent geometric/monospace SDF/MSDF glyph atlas and zero-dependency
 * HUD text layout engine for `@openagentsinc/effect-3d`.
 *
 * Procedurally bakes ASCII 32–126 + technical instrumentation symbols
 * (`→ ← ↑ ↓ · • Δ ‖ × ≥ ≤ ± ° … – — ÷ ≠ ≈ ∞ µ □`) from compact geometric polylines
 * into a deterministic `512 × 256` (`16 × 8` cells, `32 × 32` texels/cell) RGBA8 SDF atlas
 * on first access (~4 ms once per process, zero external fetches, zero binary bloat).
 *
 * Works identically across WebGPU (`HUD_QUAD_WGSL`), Canvas2D (`BrowserCanvasLayer`),
 * and headless software (`NativeHeadlessGpuLayer`).
 */

export const MSDF_ATLAS_COLS = 16
export const MSDF_ATLAS_ROWS = 8
export const MSDF_CELL_SIZE = 32
export const MSDF_ATLAS_WIDTH = MSDF_ATLAS_COLS * MSDF_CELL_SIZE // 512
export const MSDF_ATLAS_HEIGHT = MSDF_ATLAS_ROWS * MSDF_CELL_SIZE // 256

/** Full signed-distance range in atlas texels (`[-pxRange/2, +pxRange/2]` mapped to `[0, 1]`). */
export const MSDF_ATLAS_PX_RANGE = 6.0

/** Design-space mapping inside each 32×32 cell (leaves >= 4.5 texels SDF padding on all 4 sides). */
const CELL_OX = 10.0
const CELL_SX = 1.5
const CELL_OY = 5.5
const CELL_SY = 1.75
const STROKE_HALF_TEXELS = 1.45

/** Monospace metrics normalized to nominal `sizePx` (CSS px). */
export const MSDF_ADVANCE_EM = 0.64
export const MSDF_CAP_HEIGHT_EM = 0.72
export const MSDF_LINE_HEIGHT_EM = 1.25
const TEXELS_PER_CAP = 10.0 * CELL_SY // 17.5 texels for design y 0..10
const EM_PER_TEXEL = MSDF_CAP_HEIGHT_EM / TEXELS_PER_CAP
const UV_INSET = 0.5
const QUAD_SPAN_TEXELS = MSDF_CELL_SIZE - UV_INSET * 2 // 31 texels
const QUAD_SIZE_EM = QUAD_SPAN_TEXELS * EM_PER_TEXEL
const CAP_TOP_OFFSET_EM = (CELL_OY - UV_INSET) * EM_PER_TEXEL
const BASELINE_OFFSET_EM = (CELL_OY + TEXELS_PER_CAP - UV_INSET) * EM_PER_TEXEL
const BOTTOM_OFFSET_EM = (CELL_OY + 12.0 * CELL_SY - UV_INSET) * EM_PER_TEXEL
const CELL_CENTER_X_OFFSET_EM = (CELL_OX + 4.0 * CELL_SX - UV_INSET) * EM_PER_TEXEL

export interface MsdfGlyphMetrics {
  readonly codePoint: number
  readonly char: string
  readonly col: number
  readonly row: number
  readonly u0: number
  readonly v0: number
  readonly u1: number
  readonly v1: number
  /** Normalized horizontal advance width relative to `sizePx`. */
  readonly advanceEm: number
  /** Normalized quad top-left offset from `(penX, capTopY)` relative to `sizePx`. */
  readonly quadOffsetXEm: number
  readonly quadOffsetYEm: number
  readonly quadWidthEm: number
  readonly quadHeightEm: number
  readonly hasInk: boolean
}

export interface MsdfFontAtlas {
  readonly width: number
  readonly height: number
  readonly cellSize: number
  readonly pxRange: number
  readonly advanceEm: number
  readonly capHeightEm: number
  readonly lineHeightEm: number
  readonly baselineEm: number
  /** RGBA8 atlas pixel buffer (`width * height * 4` bytes; RGB = SDF, A = antialiased alpha). */
  readonly pixels: Uint8Array
  readonly glyphs: ReadonlyMap<number, MsdfGlyphMetrics>
  readonly fallbackGlyph: MsdfGlyphMetrics
}

/**
 * Compact geometric polyline definitions on an `8 × 12` design grid:
 *   - `x`: `0..8` (nominal ink width `0.5..7.5`)
 *   - `y`: `0` cap top, `3.5` x-height, `10` baseline, `12` descender bottom
 *
 * Each entry is an array of polylines `[x0, y0, x1, y1, ...]`. A 2-number array `[x, y]`
 * draws a circular dot of radius `STROKE_HALF_TEXELS`.
 */
type GlyphPaths = ReadonlyArray<ReadonlyArray<number>>

const GLYPH_VECTORS: Readonly<Record<string, GlyphPaths>> = {
  " ": [],
  "!": [[4, 0, 4, 6.8], [4, 9.6]],
  '"': [[2.5, 0, 2.5, 2.8], [5.5, 0, 5.5, 2.8]],
  "#": [[2.5, 0.5, 1.8, 9.5], [6.2, 0.5, 5.5, 9.5], [0.5, 3.5, 7.5, 3.5], [0.3, 6.8, 7.3, 6.8]],
  "$": [[7, 2.2, 5.8, 1.2, 2.2, 1.2, 1, 2.4, 1, 3.8, 2.2, 4.9, 5.8, 5.3, 7, 6.5, 7, 7.8, 5.8, 9, 2.2, 9, 1, 7.8], [4, 0, 4, 10.2]],
  "%": [[1, 9.5, 7, 0.5], [1.2, 1, 2.6, 1, 2.6, 2.6, 1.2, 2.6, 1.2, 1], [5.4, 7.4, 6.8, 7.4, 6.8, 9, 5.4, 9, 5.4, 7.4]],
  "&": [[7.2, 9.8, 1.5, 3.6, 1.5, 1.6, 2.8, 0.4, 4.6, 0.4, 5.6, 1.6, 5.6, 2.8, 1.2, 6.5, 1.2, 8.6, 2.5, 9.8, 4.8, 9.8, 7.2, 6.2]],
  "'": [[4, 0, 4, 2.8]],
  "(": [[5.5, 0, 3.5, 2, 3.5, 8.2, 5.5, 10.2]],
  ")": [[2.5, 0, 4.5, 2, 4.5, 8.2, 2.5, 10.2]],
  "*": [[4, 2, 4, 7.6], [1.4, 3.4, 6.6, 6.2], [6.6, 3.4, 1.4, 6.2]],
  "+": [[1, 5, 7, 5], [4, 2, 4, 8]],
  ",": [[4.2, 9.2, 3.2, 11.4]],
  "-": [[1.4, 5, 6.6, 5]],
  ".": [[4, 9.6]],
  "/": [[1.5, 10, 6.5, 0]],

  // Tabular monospace digits (chamfered Grid style, dotted zero)
  "0": [[2.2, 0, 5.8, 0, 7.2, 1.6, 7.2, 8.4, 5.8, 10, 2.2, 10, 0.8, 8.4, 0.8, 1.6, 2.2, 0], [4, 5]],
  "1": [[2.2, 1.8, 4.4, 0, 4.4, 10], [2, 10, 6.6, 10]],
  "2": [[1, 2, 2.4, 0, 5.8, 0, 7.2, 1.6, 7.2, 3.4, 0.8, 10, 7.2, 10]],
  "3": [[1, 0, 7, 0, 4, 4.4, 5.8, 4.4, 7.2, 5.8, 7.2, 8.4, 5.8, 10, 2.2, 10, 0.8, 8.6]],
  "4": [[5.8, 10, 5.8, 0, 0.8, 6.6, 7.4, 6.6]],
  "5": [[7, 0, 1.2, 0, 1.2, 4.4, 5.8, 4.4, 7.2, 5.8, 7.2, 8.4, 5.8, 10, 2.2, 10, 0.8, 8.6]],
  "6": [[6.8, 1.4, 5.6, 0, 2.4, 0, 0.8, 1.8, 0.8, 8.4, 2.2, 10, 5.8, 10, 7.2, 8.4, 7.2, 6, 5.8, 4.6, 0.8, 4.6]],
  "7": [[0.8, 0, 7.2, 0, 3, 10]],
  "8": [[2.2, 0, 5.8, 0, 7.1, 1.4, 7.1, 3.4, 5.8, 4.8, 2.2, 4.8, 0.9, 3.4, 0.9, 1.4, 2.2, 0], [2.2, 4.8, 0.8, 6.2, 0.8, 8.4, 2.2, 10, 5.8, 10, 7.2, 8.4, 7.2, 6.2, 5.8, 4.8]],
  "9": [[1.2, 8.6, 2.4, 10, 5.6, 10, 7.2, 8.2, 7.2, 1.6, 5.8, 0, 2.2, 0, 0.8, 1.6, 0.8, 4, 2.2, 5.4, 7.2, 5.4]],

  ":": [[4, 3.2], [4, 9.4]],
  ";": [[4, 3.2], [4.2, 9.2, 3.2, 11.4]],
  "<": [[6.5, 1.8, 1.5, 5, 6.5, 8.2]],
  "=": [[1, 3.5, 7, 3.5], [1, 6.8, 7, 6.8]],
  ">": [[1.5, 1.8, 6.5, 5, 1.5, 8.2]],
  "?": [[1, 2, 2.4, 0, 5.6, 0, 7, 1.6, 7, 3.4, 4, 5.6, 4, 6.8], [4, 9.6]],
  "@": [[5.6, 6.4, 5.6, 3.6, 2.8, 3.6, 2.8, 6.4, 5.6, 6.4, 7.4, 6.4, 7.4, 1.8, 5.8, 0, 2.2, 0, 0.6, 1.8, 0.6, 8.2, 2.2, 10, 6.8, 10]],

  // Uppercase A-Z (45° chamfered geometric technical sans / Filament heritage)
  A: [[0.8, 10, 0.8, 1.8, 2.4, 0, 5.6, 0, 7.2, 1.8, 7.2, 10], [0.8, 5.6, 7.2, 5.6]],
  B: [[1, 10, 1, 0, 5.6, 0, 7, 1.4, 7, 3.4, 5.6, 4.8, 1, 4.8], [5.6, 4.8, 7.2, 6.2, 7.2, 8.6, 5.8, 10, 1, 10]],
  C: [[7.2, 1.8, 5.6, 0, 2.4, 0, 0.8, 1.8, 0.8, 8.2, 2.4, 10, 5.6, 10, 7.2, 8.2]],
  D: [[1, 10, 1, 0, 5.4, 0, 7.2, 1.8, 7.2, 8.2, 5.4, 10, 1, 10]],
  E: [[7, 0, 1, 0, 1, 10, 7, 10], [1, 4.8, 5.8, 4.8]],
  F: [[7, 0, 1, 0, 1, 10], [1, 4.8, 5.8, 4.8]],
  G: [[7.2, 1.8, 5.6, 0, 2.4, 0, 0.8, 1.8, 0.8, 8.2, 2.4, 10, 5.8, 10, 7.2, 8.4, 7.2, 5.2, 4.2, 5.2]],
  H: [[1, 0, 1, 10], [7, 0, 7, 10], [1, 4.8, 7, 4.8]],
  I: [[2.2, 0, 5.8, 0], [4, 0, 4, 10], [2.2, 10, 5.8, 10]],
  J: [[6.8, 0, 6.8, 8.2, 5.2, 10, 2.4, 10, 0.8, 8.2]],
  K: [[1, 0, 1, 10], [7.2, 0, 1, 5.4], [3.2, 3.6, 7.2, 10]],
  L: [[1, 0, 1, 10, 7, 10]],
  M: [[0.8, 10, 0.8, 0, 4, 5.4, 7.2, 0, 7.2, 10]],
  N: [[1, 10, 1, 0, 7, 10, 7, 0]],
  O: [[2.4, 0, 5.6, 0, 7.2, 1.8, 7.2, 8.2, 5.6, 10, 2.4, 10, 0.8, 8.2, 0.8, 1.8, 2.4, 0]],
  P: [[1, 10, 1, 0, 5.8, 0, 7.2, 1.6, 7.2, 3.8, 5.8, 5.4, 1, 5.4]],
  Q: [[2.4, 0, 5.6, 0, 7.2, 1.8, 7.2, 8.2, 5.6, 10, 2.4, 10, 0.8, 8.2, 0.8, 1.8, 2.4, 0], [4.6, 7.2, 7.4, 10.6]],
  R: [[1, 10, 1, 0, 5.8, 0, 7.2, 1.6, 7.2, 3.8, 5.8, 5.2, 1, 5.2], [4.2, 5.2, 7.2, 10]],
  S: [[7.2, 1.6, 5.8, 0, 2.2, 0, 0.8, 1.6, 0.8, 3.4, 2.2, 4.8, 5.8, 5.2, 7.2, 6.6, 7.2, 8.4, 5.8, 10, 2.2, 10, 0.8, 8.4]],
  T: [[0.6, 0, 7.4, 0], [4, 0, 4, 10]],
  U: [[0.8, 0, 0.8, 8.2, 2.4, 10, 5.6, 10, 7.2, 8.2, 7.2, 0]],
  V: [[0.8, 0, 4, 10, 7.2, 0]],
  W: [[0.6, 0, 2, 10, 4, 4.4, 6, 10, 7.4, 0]],
  X: [[0.8, 0, 7.2, 10], [7.2, 0, 0.8, 10]],
  Y: [[0.8, 0, 4, 4.8, 7.2, 0], [4, 4.8, 4, 10]],
  Z: [[0.8, 0, 7.2, 0, 0.8, 10, 7.2, 10]],

  "[": [[5.6, 0, 2.8, 0, 2.8, 10.4, 5.6, 10.4]],
  "\\": [[1.5, 0, 6.5, 10]],
  "]": [[2.4, 0, 5.2, 0, 5.2, 10.4, 2.4, 10.4]],
  "^": [[1.4, 4.2, 4, 0.8, 6.6, 4.2]],
  _: [[0.6, 11, 7.4, 11]],
  "`": [[2.8, 0.2, 4.8, 2.2]],

  // Lowercase a-z (distinct geometric x-height 3.4..10, ascenders 0, descenders 12)
  a: [[1.6, 4.2, 3, 3.4, 5.6, 3.4, 6.8, 4.6, 6.8, 10], [6.8, 6.4, 2.4, 6.4, 1.2, 7.4, 1.2, 8.8, 2.4, 10, 5.6, 10, 6.8, 8.8]],
  b: [[1.2, 0, 1.2, 10], [1.2, 4.8, 2.6, 3.4, 5.6, 3.4, 6.8, 4.8, 6.8, 8.6, 5.6, 10, 2.6, 10, 1.2, 8.6]],
  c: [[6.8, 4.8, 5.6, 3.4, 2.6, 3.4, 1.2, 4.8, 1.2, 8.6, 2.6, 10, 5.6, 10, 6.8, 8.6]],
  d: [[6.8, 0, 6.8, 10], [6.8, 4.8, 5.4, 3.4, 2.4, 3.4, 1.2, 4.8, 1.2, 8.6, 2.4, 10, 5.4, 10, 6.8, 8.6]],
  e: [[1.2, 6.6, 6.8, 6.6, 6.8, 4.8, 5.6, 3.4, 2.4, 3.4, 1.2, 4.8, 1.2, 8.6, 2.6, 10, 6.4, 10]],
  f: [[6.2, 0.4, 4.4, 0.4, 3.4, 1.4, 3.4, 10], [1.6, 4, 6, 4]],
  g: [[6.8, 3.4, 6.8, 10.8, 5.4, 12, 2.2, 12, 1.2, 11.2], [6.8, 4.8, 5.4, 3.4, 2.4, 3.4, 1.2, 4.8, 1.2, 8.4, 2.4, 9.6, 5.4, 9.6, 6.8, 8.4]],
  h: [[1.2, 0, 1.2, 10], [1.2, 4.8, 2.6, 3.4, 5.6, 3.4, 6.8, 4.8, 6.8, 10]],
  i: [[4, 1], [3, 3.6, 4.2, 3.6, 4.2, 10], [2.4, 10, 6, 10]],
  j: [[4.8, 1], [3.6, 3.6, 4.8, 3.6, 4.8, 10.8, 3.6, 12, 1.8, 12]],
  k: [[1.4, 0, 1.4, 10], [6.8, 3.4, 1.4, 7.2], [3.4, 5.8, 6.8, 10]],
  l: [[2.8, 0, 4.2, 0, 4.2, 10], [2.4, 10, 6, 10]],
  m: [[0.8, 10, 0.8, 3.4, 3.2, 3.4, 4, 4.4, 4, 10], [4, 4.4, 5, 3.4, 6.4, 3.4, 7.2, 4.4, 7.2, 10]],
  n: [[1.2, 10, 1.2, 3.4], [1.2, 4.8, 2.6, 3.4, 5.6, 3.4, 6.8, 4.8, 6.8, 10]],
  o: [[2.6, 3.4, 5.4, 3.4, 6.8, 4.8, 6.8, 8.6, 5.4, 10, 2.6, 10, 1.2, 8.6, 1.2, 4.8, 2.6, 3.4]],
  p: [[1.2, 3.4, 1.2, 12], [1.2, 4.8, 2.6, 3.4, 5.6, 3.4, 6.8, 4.8, 6.8, 8.4, 5.6, 9.8, 2.6, 9.8, 1.2, 8.4]],
  q: [[6.8, 3.4, 6.8, 12], [6.8, 4.8, 5.4, 3.4, 2.4, 3.4, 1.2, 4.8, 1.2, 8.4, 2.4, 9.8, 5.4, 9.8, 6.8, 8.4]],
  r: [[1.6, 10, 1.6, 3.4], [1.6, 5, 3.2, 3.4, 6.4, 3.4]],
  s: [[6.8, 4.4, 5.6, 3.4, 2.4, 3.4, 1.2, 4.4, 1.2, 5.6, 2.4, 6.4, 5.6, 6.8, 6.8, 7.8, 6.8, 9, 5.6, 10, 2.4, 10, 1.2, 9]],
  t: [[3.6, 1.2, 3.6, 8.8, 4.8, 10, 6.4, 10], [1.6, 3.8, 6, 3.8]],
  u: [[1.2, 3.4, 1.2, 8.6, 2.6, 10, 5.4, 10, 6.8, 8.6, 6.8, 3.4]],
  v: [[1, 3.4, 4, 10, 7, 3.4]],
  w: [[0.6, 3.4, 2, 10, 4, 5.6, 6, 10, 7.4, 3.4]],
  x: [[1.2, 3.4, 6.8, 10], [6.8, 3.4, 1.2, 10]],
  y: [[1.2, 3.4, 4, 9.4], [6.8, 3.4, 2.4, 12]],
  z: [[1.2, 3.4, 6.8, 3.4, 1.2, 10, 6.8, 10]],

  "{": [[5.8, 0, 4.2, 1, 4.2, 4, 2.4, 5, 4.2, 6, 4.2, 9.2, 5.8, 10.2]],
  "|": [[4, 0, 4, 10.4]],
  "}": [[2.2, 0, 3.8, 1, 3.8, 4, 5.6, 5, 3.8, 6, 3.8, 9.2, 2.2, 10.2]],
  "~": [[0.8, 5.4, 2.4, 3.8, 5.6, 6.2, 7.2, 4.6]],

  // Technical & instrumentation symbols
  "→": [[0.6, 5, 7.4, 5], [4.8, 2.4, 7.4, 5, 4.8, 7.6]],
  "←": [[7.4, 5, 0.6, 5], [3.2, 2.4, 0.6, 5, 3.2, 7.6]],
  "↑": [[4, 9.4, 4, 0.8], [1.4, 3.4, 4, 0.8, 6.6, 3.4]],
  "↓": [[4, 0.8, 4, 9.4], [1.4, 6.8, 4, 9.4, 6.6, 6.8]],
  "·": [[4, 5]],
  "•": [[3.4, 4.4, 4.6, 4.4, 4.6, 5.6, 3.4, 5.6, 3.4, 4.4]],
  Δ: [[4, 0.4, 7.4, 9.8, 0.6, 9.8, 4, 0.4]],
  "‖": [[2.6, 0, 2.6, 10.4], [5.4, 0, 5.4, 10.4]],
  "×": [[1.4, 2.4, 6.6, 7.6], [6.6, 2.4, 1.4, 7.6]],
  "≥": [[1.4, 1.4, 6.6, 4, 1.4, 6.6], [1.4, 9, 6.6, 9]],
  "≤": [[6.6, 1.4, 1.4, 4, 6.6, 6.6], [1.4, 9, 6.6, 9]],
  "±": [[1.4, 4, 6.6, 4], [4, 1.4, 4, 6.6], [1.4, 9, 6.6, 9]],
  "°": [[3.2, 0.4, 4.8, 0.4, 5.6, 1.2, 5.6, 2.8, 4.8, 3.6, 3.2, 3.6, 2.4, 2.8, 2.4, 1.2, 3.2, 0.4]],
  "…": [[1.2, 9.6], [4, 9.6], [6.8, 9.6]],
  "–": [[1, 5, 7, 5]],
  "—": [[0.2, 5, 7.8, 5]],
  "÷": [[1.2, 5, 6.8, 5], [4, 2.2], [4, 7.8]],
  "≠": [[1, 3.6, 7, 3.6], [1, 6.6, 7, 6.6], [2, 9, 6, 1.2]],
  "≈": [[1, 3.8, 2.6, 2.6, 5.4, 4.4, 7, 3.2], [1, 6.8, 2.6, 5.6, 5.4, 7.4, 7, 6.2]],
  "∞": [[4, 5, 2.4, 3.2, 1.2, 3.2, 0.4, 4.2, 0.4, 5.8, 1.2, 6.8, 2.4, 6.8, 4, 5, 5.6, 3.2, 6.8, 3.2, 7.6, 4.2, 7.6, 5.8, 6.8, 6.8, 5.6, 6.8, 4, 5]],
  µ: [[1.6, 3.4, 1.6, 12], [1.6, 8.4, 3, 9.8, 5.4, 9.8, 6.8, 8.4, 6.8, 3.4], [6.8, 8.4, 7.4, 9.8]],
  "□": [[1, 0.6, 7, 0.6, 7, 9.6, 1, 9.6, 1, 0.6]]
}

/** Exact ordered list of supported characters baked into the 16×8 atlas. */
export const MSDF_SUPPORTED_CHARS: ReadonlyArray<string> = Object.keys(GLYPH_VECTORS)

const pointToSegmentDistSq = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number => {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-8) {
    const ex = px - ax
    const ey = py - ay
    return ex * ex + ey * ey
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const cx = ax + dx * t
  const cy = ay + dy * t
  const ex = px - cx
  const ey = py - cy
  return ex * ex + ey * ey
}

/**
 * Bakes a deterministic SDF/MSDF RGBA8 glyph atlas from `GLYPH_VECTORS`.
 * RGB channels carry normalized signed distance (`0.5 + sd / pxRange`, compatible with
 * median-of-3 MSDF shaders) and A carries pre-antialiased coverage for alpha fallback.
 */
export const bakeDefaultMsdfAtlas = (): MsdfFontAtlas => {
  const width = MSDF_ATLAS_WIDTH
  const height = MSDF_ATLAS_HEIGHT
  const cell = MSDF_CELL_SIZE
  const pxRange = MSDF_ATLAS_PX_RANGE
  const invRange = 1.0 / pxRange
  const pixels = new Uint8Array(width * height * 4)
  const glyphs = new Map<number, MsdfGlyphMetrics>()

  // Flatten each glyph's polylines into flat segment tuples (ax, ay, bx, by) in cell texel space
  const segScratch = new Float32Array(256)

  for (let idx = 0; idx < MSDF_SUPPORTED_CHARS.length; idx++) {
    const ch = MSDF_SUPPORTED_CHARS[idx]!
    const codePoint = ch.codePointAt(0)!
    const paths = GLYPH_VECTORS[ch]!
    const col = idx % MSDF_ATLAS_COLS
    const row = Math.floor(idx / MSDF_ATLAS_COLS)
    const ox = col * cell
    const oy = row * cell

    let segCount = 0
    for (let p = 0; p < paths.length; p++) {
      const poly = paths[p]!
      if (poly.length === 2) {
        const ax = CELL_OX + poly[0]! * CELL_SX
        const ay = CELL_OY + poly[1]! * CELL_SY
        const base = segCount * 4
        segScratch[base + 0] = ax
        segScratch[base + 1] = ay
        segScratch[base + 2] = ax
        segScratch[base + 3] = ay
        segCount++
      } else {
        for (let k = 0; k + 3 < poly.length; k += 2) {
          const base = segCount * 4
          segScratch[base + 0] = CELL_OX + poly[k + 0]! * CELL_SX
          segScratch[base + 1] = CELL_OY + poly[k + 1]! * CELL_SY
          segScratch[base + 2] = CELL_OX + poly[k + 2]! * CELL_SX
          segScratch[base + 3] = CELL_OY + poly[k + 3]! * CELL_SY
          segCount++
        }
      }
    }

    if (segCount > 0) {
      for (let ty = 0; ty < cell; ty++) {
        const py = ty + 0.5
        const rowOffset = (oy + ty) * width
        for (let tx = 0; tx < cell; tx++) {
          const px = tx + 0.5
          let minDistSq = 1e9
          for (let s = 0; s < segCount; s++) {
            const sb = s * 4
            const dSq = pointToSegmentDistSq(
              px,
              py,
              segScratch[sb + 0]!,
              segScratch[sb + 1]!,
              segScratch[sb + 2]!,
              segScratch[sb + 3]!
            )
            if (dSq < minDistSq) minDistSq = dSq
          }
          const sd = STROKE_HALF_TEXELS - Math.sqrt(minDistSq)
          let sdNorm = 0.5 + sd * invRange
          if (sdNorm < 0) sdNorm = 0
          else if (sdNorm > 1) sdNorm = 1
          const sdByte = Math.round(sdNorm * 255)

          let alpha = 0.5 + sd * 1.25
          if (alpha < 0) alpha = 0
          else if (alpha > 1) alpha = 1
          const aByte = Math.round(alpha * 255)

          const dst = (rowOffset + ox + tx) * 4
          pixels[dst + 0] = sdByte
          pixels[dst + 1] = sdByte
          pixels[dst + 2] = sdByte
          pixels[dst + 3] = aByte
        }
      }
    }

    const u0 = (ox + UV_INSET) / width
    const v0 = (oy + UV_INSET) / height
    const u1 = (ox + cell - UV_INSET) / width
    const v1 = (oy + cell - UV_INSET) / height

    glyphs.set(codePoint, {
      codePoint,
      char: ch,
      col,
      row,
      u0,
      v0,
      u1,
      v1,
      advanceEm: MSDF_ADVANCE_EM,
      quadOffsetXEm: MSDF_ADVANCE_EM * 0.5 - CELL_CENTER_X_OFFSET_EM,
      quadOffsetYEm: -CAP_TOP_OFFSET_EM,
      quadWidthEm: QUAD_SIZE_EM,
      quadHeightEm: QUAD_SIZE_EM,
      hasInk: segCount > 0
    })
  }

  const fallbackGlyph = glyphs.get("□".codePointAt(0)!) ?? glyphs.get("?".codePointAt(0)!)!

  return {
    width,
    height,
    cellSize: cell,
    pxRange,
    advanceEm: MSDF_ADVANCE_EM,
    capHeightEm: MSDF_CAP_HEIGHT_EM,
    lineHeightEm: MSDF_LINE_HEIGHT_EM,
    baselineEm: MSDF_CAP_HEIGHT_EM,
    pixels,
    glyphs,
    fallbackGlyph
  }
}

let cachedDefaultAtlas: MsdfFontAtlas | null = null

/** Lazily bakes and returns the singleton default SDF/MSDF glyph atlas. */
export const getDefaultMsdfAtlas = (): MsdfFontAtlas => {
  if (!cachedDefaultAtlas) {
    cachedDefaultAtlas = bakeDefaultMsdfAtlas()
  }
  return cachedDefaultAtlas
}

const median3 = (a: number, b: number, c: number): number =>
  Math.max(Math.min(a, b), Math.min(Math.max(a, b), c))

/**
 * Pure CPU bilinear SDF/MSDF glyph coverage evaluator matching `HUD_QUAD_WGSL` exactly.
 * Shared by `NativeHeadlessGpuLayer` and `BrowserCanvasLayer` (Canvas2D fallback).
 */
export const sampleMsdfAtlasCoverage = (
  atlas: MsdfFontAtlas,
  u: number,
  v: number,
  screenPxRange: number
): number => {
  const w = atlas.width
  const h = atlas.height
  const px = Math.min(Math.max(u * w - 0.5, 0), w - 1)
  const py = Math.min(Math.max(v * h - 0.5, 0), h - 1)
  const x0 = Math.floor(px)
  const y0 = Math.floor(py)
  const x1 = x0 + 1 < w ? x0 + 1 : x0
  const y1 = y0 + 1 < h ? y0 + 1 : y0
  const fx = px - x0
  const fy = py - y0

  const data = atlas.pixels
  const i00 = (y0 * w + x0) * 4
  const i10 = (y0 * w + x1) * 4
  const i01 = (y1 * w + x0) * 4
  const i11 = (y1 * w + x1) * 4

  const w00 = (1 - fx) * (1 - fy)
  const w10 = fx * (1 - fy)
  const w01 = (1 - fx) * fy
  const w11 = fx * fy

  if (screenPxRange > 0.5) {
    const r = (data[i00]! * w00 + data[i10]! * w10 + data[i01]! * w01 + data[i11]! * w11) / 255
    const g =
      (data[i00 + 1]! * w00 + data[i10 + 1]! * w10 + data[i01 + 1]! * w01 + data[i11 + 1]! * w11) /
      255
    const b =
      (data[i00 + 2]! * w00 + data[i10 + 2]! * w10 + data[i01 + 2]! * w01 + data[i11 + 2]! * w11) /
      255
    const sd = median3(r, g, b)
    const dist = screenPxRange * (sd - 0.5)
    return dist <= -0.5 ? 0 : dist >= 0.5 ? 1 : dist + 0.5
  }

  const a =
    (data[i00 + 3]! * w00 + data[i10 + 3]! * w10 + data[i01 + 3]! * w01 + data[i11 + 3]! * w11) /
    255
  return a < 0 ? 0 : a > 1 ? 1 : a
}

// ---- Text Measurement, Ellipsis Fitting (`hd_text_fit`) & Batch Emission ----

export interface TextMetrics {
  /** Total logical width in CSS px (excluding trailing tracking). */
  readonly width: number
  /** Nominal line height (`sizePx * atlas.lineHeightEm`). */
  readonly height: number
  /** Cap height (`sizePx * atlas.capHeightEm`). */
  readonly capHeight: number
  /** Number of Unicode code points measured. */
  readonly glyphCount: number
}

const lookupGlyph = (atlas: MsdfFontAtlas, cp: number): MsdfGlyphMetrics =>
  atlas.glyphs.get(cp) ?? atlas.fallbackGlyph

/**
 * Measures a single-line string in logical CSS pixels using the SDF/MSDF glyph metrics.
 * `tracking` is extra inter-character spacing in `em` units (e.g. `0.12` for extended headers).
 */
export const measureText = (
  text: string,
  sizePx: number,
  tracking = 0,
  atlas: MsdfFontAtlas = getDefaultMsdfAtlas()
): TextMetrics => {
  const safeSize = sizePx > 0 ? sizePx : 0
  if (text.length === 0 || safeSize === 0) {
    return {
      width: 0,
      height: safeSize * atlas.lineHeightEm,
      capHeight: safeSize * atlas.capHeightEm,
      glyphCount: 0
    }
  }
  const trackPx = tracking * safeSize
  let width = 0
  let glyphCount = 0
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    i += step
    const g = lookupGlyph(atlas, cp)
    if (glyphCount > 0) width += trackPx
    width += g.advanceEm * safeSize
    glyphCount++
  }
  return {
    width,
    height: safeSize * atlas.lineHeightEm,
    capHeight: safeSize * atlas.capHeightEm,
    glyphCount
  }
}

/** Convenience helper returning only the measured width in logical CSS px. */
export const measureTextWidth = (
  text: string,
  sizePx: number,
  tracking = 0,
  atlas: MsdfFontAtlas = getDefaultMsdfAtlas()
): number => measureText(text, sizePx, tracking, atlas).width

/**
 * Fits `text` inside `maxWidthPx` using the exact same glyph metrics as rendering,
 * appending `"..."` when truncated (`hd_text_fit` from `metaverse/engine/ui/draw.coax:106-120`).
 */
export const fitTextWithEllipsis = (
  text: string,
  maxWidthPx: number,
  sizePx: number,
  tracking = 0,
  atlas: MsdfFontAtlas = getDefaultMsdfAtlas()
): string => {
  if (!(maxWidthPx > 0) || !(sizePx > 0) || text.length === 0) return ""
  if (measureTextWidth(text, sizePx, tracking, atlas) <= maxWidthPx + 1e-4) {
    return text
  }
  const ellipsis = "..."
  const dotsW = measureTextWidth(ellipsis, sizePx, tracking, atlas)
  if (dotsW > maxWidthPx + 1e-4) {
    return ""
  }
  const trackPx = tracking * sizePx
  let prefixW = 0
  let stopIdx = 0
  let count = 0
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    const g = lookupGlyph(atlas, cp)
    const nextPrefixW = prefixW + (count > 0 ? trackPx : 0) + g.advanceEm * sizePx
    // Total width of prefix + ellipsis includes 1 inter-character tracking gap when prefix is non-empty
    const totalWithDots = nextPrefixW + trackPx + dotsW
    if (totalWithDots > maxWidthPx + 1e-4) {
      break
    }
    prefixW = nextPrefixW
    stopIdx = i + step
    count++
    i += step
  }
  return `${text.slice(0, stopIdx)}${ellipsis}`
}

export type HudTextAlign = "left" | "center" | "right"
export type HudTextBaseline = "top" | "middle" | "baseline" | "bottom"

export interface HudTextOptions {
  /** Nominal font size in logical CSS px (default `11`). */
  readonly sizePx?: number | undefined
  /** Straight-alpha RGBA tint (default `WHITE 0.94`). */
  readonly rgba?: RgbaTuple | undefined
  /** Extra letter spacing in `em` units (default `0`; use `0.12` for extended uppercase headings). */
  readonly tracking?: number | undefined
  readonly align?: HudTextAlign | undefined
  readonly baseline?: HudTextBaseline | undefined
  /** Optional column width cap; truncates cleanly with `"..."` via `fitTextWithEllipsis`. */
  readonly maxWidthPx?: number | undefined
  /** When `true`, transforms text to uppercase before layout & emission. */
  readonly uppercase?: boolean | undefined
  readonly atlas?: MsdfFontAtlas | undefined
}

export interface HudTextDrawResult {
  readonly width: number
  readonly height: number
  readonly quadsEmitted: number
  readonly renderedText: string
}

const DEFAULT_TEXT_RGBA: RgbaTuple = [HUD_GREY_WHITE, HUD_GREY_WHITE, HUD_GREY_WHITE, 1.0]

/**
 * Emits resolution-independent SDF/MSDF glyph quads into `drawList` (`HudQuadKind = "glyph"`)
 * in logical screen coordinates (multiplied once by `dpr` in `HudOverlayPass`).
 */
export const drawHudText = (
  drawList: HudDrawList,
  text: string,
  x: number,
  y: number,
  opts?: HudTextOptions
): HudTextDrawResult => {
  const atlas = opts?.atlas ?? getDefaultMsdfAtlas()
  const sizePx = opts?.sizePx ?? 11
  const tracking = opts?.tracking ?? 0
  const rgba = opts?.rgba ?? DEFAULT_TEXT_RGBA
  const align = opts?.align ?? "left"
  const baseline = opts?.baseline ?? "top"

  if (!(sizePx > 0) || rgba[3] <= 0.001 || text.length === 0) {
    return { width: 0, height: 0, quadsEmitted: 0, renderedText: "" }
  }

  const normalized = opts?.uppercase ? text.toUpperCase() : text
  const renderedText =
    opts?.maxWidthPx !== undefined
      ? fitTextWithEllipsis(normalized, opts.maxWidthPx, sizePx, tracking, atlas)
      : normalized

  if (renderedText.length === 0) {
    return { width: 0, height: sizePx * atlas.lineHeightEm, quadsEmitted: 0, renderedText: "" }
  }

  const metrics = measureText(renderedText, sizePx, tracking, atlas)
  let penX = x
  if (align === "center") penX -= metrics.width * 0.5
  else if (align === "right") penX -= metrics.width

  // Resolve cap-top Y from baseline anchor
  let capTopY = y
  if (baseline === "middle") {
    capTopY = y - metrics.capHeight * 0.5
  } else if (baseline === "baseline") {
    capTopY = y - metrics.capHeight
  } else if (baseline === "bottom") {
    capTopY = y - (BOTTOM_OFFSET_EM - CAP_TOP_OFFSET_EM) * sizePx
  }

  const trackPx = tracking * sizePx
  let quadsEmitted = 0
  let idx = 0
  for (let i = 0; i < renderedText.length; ) {
    const cp = renderedText.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    i += step
    const g = lookupGlyph(atlas, cp)
    if (idx > 0) penX += trackPx
    if (g.hasInk) {
      const gx = penX + g.quadOffsetXEm * sizePx
      const gy = capTopY + g.quadOffsetYEm * sizePx
      const gw = g.quadWidthEm * sizePx
      const gh = g.quadHeightEm * sizePx
      if (
        drawList.pushGlyphQuad(
          gx,
          gy,
          gw,
          gh,
          g.u0,
          g.v0,
          g.u1,
          g.v1,
          rgba,
          atlas.pxRange
        )
      ) {
        quadsEmitted++
      }
    }
    penX += g.advanceEm * sizePx
    idx++
  }

  return {
    width: metrics.width,
    height: metrics.height,
    quadsEmitted,
    renderedText
  }
}

/** Ensures `BASELINE_OFFSET_EM` is exported for callers needing exact baseline offset math. */
export const MSDF_BASELINE_OFFSET_EM = BASELINE_OFFSET_EM - CAP_TOP_OFFSET_EM
