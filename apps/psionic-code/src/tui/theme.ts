/**
 * Layer 7 — Effect Schema semantic theme tokens, perceptual OKLCH/OKLab & WCAG 2.1
 * contrast math, `RGBA.fromIndex` ANSI-256 scrollback palette quantization, and
 * zero-subprocess non-blocking terminal theme detection for Psionic Code (`@opentui/core@0.9.18`).
 *
 * Strictly enforces OpenAgents Darklit v2 (`#000000` pure black ground) across `dark`
 * and Okabe-Ito `dark-daltonized` presets while keeping all 7 theme presets available.
 */
import {
  CliRenderEvents,
  RGBA,
  SyntaxStyle,
  parseColor,
  rgbToHex as rgbaToHex,
  type CliRenderer,
  type ColorInput,
  type NativeResourceOwner,
  type StyleDefinitionInput,
  type TerminalColors
} from "@opentui/core"
import * as Schema from "effect/Schema"

const Str = Schema.NonEmptyString

export const PsionicThemeTokens = Schema.Struct({
  surface: Schema.Struct({ ground: Str, userMessage: Str, code: Str, inlineCode: Str, input: Str }),
  border: Schema.Struct({ prompt: Str, promptActive: Str, subtle: Str }),
  text: Schema.Struct({
    primary: Str, secondary: Str, muted: Str, subtle: Str, accent: Str, accentShimmer: Str, userPrompt: Str
  }),
  feedback: Schema.Struct({ info: Str, success: Str, warning: Str, error: Str }),
  syntax: Schema.Struct({
    keyword: Str, string: Str, comment: Str, heading: Str, code: Str, link: Str,
    fn: Str, type: Str, number: Str, property: Str, operator: Str, punctuation: Str
  }),
  selection: Schema.Struct({ bg: Str, fg: Str }),
  diff: Schema.Struct({
    addedText: Str, removedText: Str, contextText: Str, hunkHeader: Str,
    addedBg: Str, removedBg: Str, contextBg: Str,
    highlightAdded: Str, highlightRemoved: Str,
    lineNumberText: Str, addedLineNumberBg: Str, removedLineNumberBg: Str
  }),
  dialog: Schema.Struct({ surface: Str, border: Str, backdrop: Str, footerSurface: Str }),
  tool: Schema.Struct({ settledHeaderFg: Str, settledArgsFg: Str, panelBg: Str }),
  categorical: Schema.NonEmptyArray(Str)
})
export type PsionicThemeTokens = typeof PsionicThemeTokens.Type

const decodeTheme = Schema.decodeSync(PsionicThemeTokens)

/** Psionic Dark terminal palette (Darklit v2 `#000000` pure black ground). */
export const PSIONIC_DARK_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#000000", userMessage: "#1f1f24", code: "#000000", inlineCode: "#181820", input: "#000000" },
  border: { prompt: "#7a7a88", promptActive: "#9898a8", subtle: "#34343e" },
  text: {
    primary: "#f4f4f6", secondary: "#a4a4b2", muted: "#7a7a88", subtle: "#585866",
    accent: "#60a5fa", accentShimmer: "#93c5fd", userPrompt: "#ffffff"
  },
  feedback: { info: "#60a5fa", success: "#34d399", warning: "#fbbf24", error: "#f87171" },
  syntax: {
    keyword: "#93c5fd", string: "#86efac", comment: "#71717a", heading: "#ffffff", code: "#e2e8f0", link: "#60a5fa",
    fn: "#c4b5fd", type: "#67e8f9", number: "#fcd34d", property: "#cbd5e1", operator: "#94a3b8", punctuation: "#7a7a88"
  },
  selection: { bg: "#1e3a5f", fg: "#ffffff" },
  diff: {
    addedText: "#4ade80", removedText: "#f87171", contextText: "#a4a4b2", hunkHeader: "#7aa2c4",
    addedBg: "#081c12", removedBg: "#200b0b", contextBg: "#000000",
    highlightAdded: "#34d399", highlightRemoved: "#f06458",
    lineNumberText: "#78787e", addedLineNumberBg: "#0c291a", removedLineNumberBg: "#2c1010"
  },
  dialog: { surface: "#0e0e11", border: "#34343e", backdrop: "#000000", footerSurface: "#09090b" },
  tool: { settledHeaderFg: "#a4a4b2", settledArgsFg: "#7a7a88", panelBg: "#0d0d11" },
  categorical: ["#7aa2c4", "#34d399", "#fbbf24", "#c4b5fd", "#67e8f9", "#f472b6"]
})

/** @deprecated Renamed to {@link PSIONIC_DARK_THEME} ("Psionic Dark"). */
export const DARKLIT_PSIONIC_THEME: PsionicThemeTokens = PSIONIC_DARK_THEME

export const ThemePresetName = Schema.Literals([
  "dark", "light", "none", "dark-daltonized", "light-daltonized", "dark-ansi", "light-ansi"
])
export type ThemePresetName = typeof ThemePresetName.Type

export const ThemePreferenceName = Schema.Literals([
  "dark", "light", "none", "auto", "dark-daltonized", "light-daltonized", "dark-ansi", "light-ansi"
])
export type ThemePreferenceName = typeof ThemePreferenceName.Type

export const LIGHT_PSIONIC_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#fafafa", userMessage: "#e8e8ee", code: "#fafafa", inlineCode: "#ececf2", input: "#fafafa" },
  border: { prompt: "#888894", promptActive: "#52525c", subtle: "#c8c8d4" },
  text: {
    primary: "#111116", secondary: "#3f3f4a", muted: "#6b6b78", subtle: "#8e8e9c",
    accent: "#2563eb", accentShimmer: "#3b82f6", userPrompt: "#000000"
  },
  feedback: { info: "#2563eb", success: "#059669", warning: "#b45309", error: "#dc2626" },
  syntax: {
    keyword: "#1d4ed8", string: "#15803d", comment: "#6b7280", heading: "#000000", code: "#1e293b", link: "#2563eb",
    fn: "#6d28d9", type: "#0e7490", number: "#b45309", property: "#334155", operator: "#475569", punctuation: "#64748b"
  },
  selection: { bg: "#bfdbfe", fg: "#111116" },
  diff: {
    addedText: "#15803d", removedText: "#b91c1c", contextText: "#3f3f4a", hunkHeader: "#1d4ed8",
    addedBg: "#dcfce7", removedBg: "#fee2e2", contextBg: "#fafafa",
    highlightAdded: "#059669", highlightRemoved: "#dc2626",
    lineNumberText: "#6b6b78", addedLineNumberBg: "#bbf7d0", removedLineNumberBg: "#fecaca"
  },
  dialog: { surface: "#f4f4f8", border: "#c8c8d4", backdrop: "#e8e8ee", footerSurface: "#ececf2" },
  tool: { settledHeaderFg: "#3f3f4a", settledArgsFg: "#6b6b78", panelBg: "#f2f2f7" },
  categorical: ["#2563eb", "#059669", "#b45309", "#6d28d9", "#0e7490", "#be185d"]
})

export const MONO_PSIONIC_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#000000", userMessage: "#141414", code: "#000000", inlineCode: "#181818", input: "#000000" },
  border: { prompt: "#767676", promptActive: "#a8a8a8", subtle: "#444444" },
  text: {
    primary: "#eeeeee", secondary: "#b2b2b2", muted: "#767676", subtle: "#585858",
    accent: "#ffffff", accentShimmer: "#d0d0d0", userPrompt: "#ffffff"
  },
  feedback: { info: "#d0d0d0", success: "#eeeeee", warning: "#d0d0d0", error: "#ffffff" },
  syntax: {
    keyword: "#ffffff", string: "#d0d0d0", comment: "#767676", heading: "#ffffff", code: "#e4e4e4", link: "#ffffff",
    fn: "#e4e4e4", type: "#d0d0d0", number: "#d0d0d0", property: "#c6c6c6", operator: "#9e9e9e", punctuation: "#767676"
  },
  selection: { bg: "#444444", fg: "#ffffff" },
  diff: {
    addedText: "#eeeeee", removedText: "#b2b2b2", contextText: "#767676", hunkHeader: "#d0d0d0",
    addedBg: "#000000", removedBg: "#000000", contextBg: "#000000",
    highlightAdded: "#ffffff", highlightRemoved: "#d0d0d0",
    lineNumberText: "#767676", addedLineNumberBg: "#000000", removedLineNumberBg: "#000000"
  },
  dialog: { surface: "#0e0e0e", border: "#444444", backdrop: "#000000", footerSurface: "#080808" },
  tool: { settledHeaderFg: "#b2b2b2", settledArgsFg: "#767676", panelBg: "#000000" },
  categorical: ["#ffffff", "#e4e4e4", "#d0d0d0", "#b2b2b2"]
})

/** Colorblind-safe (Okabe-Ito) dark theme on pure `#000000` ground. */
export const DARK_DALTONIZED_PSIONIC_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#000000", userMessage: "#1c1f26", code: "#000000", inlineCode: "#161a24", input: "#000000" },
  border: { prompt: "#7a8290", promptActive: "#9aa4b4", subtle: "#343946" },
  text: {
    primary: "#f4f6fa", secondary: "#a8b0be", muted: "#7a8290", subtle: "#58606e",
    accent: "#56b4e9", accentShimmer: "#88d0f8", userPrompt: "#ffffff"
  },
  feedback: { info: "#56b4e9", success: "#009e73", warning: "#f0e442", error: "#e69f00" },
  syntax: {
    keyword: "#56b4e9", string: "#f0e442", comment: "#7a8290", heading: "#ffffff", code: "#e6ebf4", link: "#56b4e9",
    fn: "#cc79a7", type: "#88d0f8", number: "#e69f00", property: "#cfd7e6", operator: "#9aa4b4", punctuation: "#7a8290"
  },
  selection: { bg: "#004c7a", fg: "#ffffff" },
  diff: {
    addedText: "#56b4e9", removedText: "#e69f00", contextText: "#a8b0be", hunkHeader: "#88d0f8",
    addedBg: "#071b28", removedBg: "#241800", contextBg: "#000000",
    highlightAdded: "#56b4e9", highlightRemoved: "#e69f00",
    lineNumberText: "#7a8290", addedLineNumberBg: "#0c2638", removedLineNumberBg: "#332200"
  },
  dialog: { surface: "#0e1117", border: "#343946", backdrop: "#000000", footerSurface: "#090b10" },
  tool: { settledHeaderFg: "#a8b0be", settledArgsFg: "#7a8290", panelBg: "#0d1017" },
  categorical: ["#56b4e9", "#e69f00", "#009e73", "#f0e442", "#cc79a7", "#88d0f8"]
})

/** Colorblind-safe (Okabe-Ito) light theme on `#fafafa` paper ground. */
export const LIGHT_DALTONIZED_PSIONIC_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#fafafa", userMessage: "#e8ecf2", code: "#fafafa", inlineCode: "#eceff5", input: "#fafafa" },
  border: { prompt: "#7c8492", promptActive: "#48505e", subtle: "#c4cbd6" },
  text: {
    primary: "#111318", secondary: "#3c424e", muted: "#646c7a", subtle: "#88909e",
    accent: "#0072b2", accentShimmer: "#008bd9", userPrompt: "#000000"
  },
  feedback: { info: "#0072b2", success: "#007a5a", warning: "#996500", error: "#d55e00" },
  syntax: {
    keyword: "#0072b2", string: "#007a5a", comment: "#646c7a", heading: "#000000", code: "#1c2430", link: "#0072b2",
    fn: "#9d174d", type: "#0369a1", number: "#d55e00", property: "#334155", operator: "#475569", punctuation: "#64748b"
  },
  selection: { bg: "#bae6fd", fg: "#000000" },
  diff: {
    addedText: "#0072b2", removedText: "#d55e00", contextText: "#3c424e", hunkHeader: "#0369a1",
    addedBg: "#e0f2fe", removedBg: "#ffedd5", contextBg: "#fafafa",
    highlightAdded: "#0072b2", highlightRemoved: "#d55e00",
    lineNumberText: "#646c7a", addedLineNumberBg: "#bae6fd", removedLineNumberBg: "#fed7aa"
  },
  dialog: { surface: "#f2f5fa", border: "#c4cbd6", backdrop: "#e8ecf2", footerSurface: "#eceff5" },
  tool: { settledHeaderFg: "#3c424e", settledArgsFg: "#646c7a", panelBg: "#f0f3f8" },
  categorical: ["#0072b2", "#d55e00", "#007a5a", "#996500", "#9d174d", "#0369a1"]
})

/** Dark ANSI-16 safe theme on `#000000` ground. */
export const DARK_ANSI_PSIONIC_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#000000", userMessage: "#000000", code: "#000000", inlineCode: "#000000", input: "#000000" },
  border: { prompt: "#808080", promptActive: "#c0c0c0", subtle: "#808080" },
  text: {
    primary: "#ffffff", secondary: "#c0c0c0", muted: "#808080", subtle: "#808080",
    accent: "#00ffff", accentShimmer: "#0000ff", userPrompt: "#ffffff"
  },
  feedback: { info: "#00ffff", success: "#00ff00", warning: "#ffff00", error: "#ff0000" },
  syntax: {
    keyword: "#00ffff", string: "#00ff00", comment: "#808080", heading: "#ffffff", code: "#c0c0c0", link: "#00ffff",
    fn: "#ff00ff", type: "#00ffff", number: "#ffff00", property: "#c0c0c0", operator: "#c0c0c0", punctuation: "#808080"
  },
  selection: { bg: "#000080", fg: "#ffffff" },
  diff: {
    addedText: "#00ff00", removedText: "#ff0000", contextText: "#c0c0c0", hunkHeader: "#00ffff",
    addedBg: "#000000", removedBg: "#000000", contextBg: "#000000",
    highlightAdded: "#00ff00", highlightRemoved: "#ff0000",
    lineNumberText: "#808080", addedLineNumberBg: "#000000", removedLineNumberBg: "#000000"
  },
  dialog: { surface: "#000000", border: "#808080", backdrop: "#000000", footerSurface: "#000000" },
  tool: { settledHeaderFg: "#c0c0c0", settledArgsFg: "#808080", panelBg: "#000000" },
  categorical: ["#00ffff", "#00ff00", "#ffff00", "#ff00ff", "#0000ff", "#ff0000"]
})

/** Light ANSI-16 safe theme on `#ffffff` ground. */
export const LIGHT_ANSI_PSIONIC_THEME: PsionicThemeTokens = decodeTheme({
  surface: { ground: "#ffffff", userMessage: "#c0c0c0", code: "#ffffff", inlineCode: "#c0c0c0", input: "#ffffff" },
  border: { prompt: "#808080", promptActive: "#000000", subtle: "#808080" },
  text: {
    primary: "#000000", secondary: "#808080", muted: "#808080", subtle: "#808080",
    accent: "#000080", accentShimmer: "#008080", userPrompt: "#000000"
  },
  feedback: { info: "#000080", success: "#008000", warning: "#808000", error: "#800000" },
  syntax: {
    keyword: "#000080", string: "#008000", comment: "#808080", heading: "#000000", code: "#000000", link: "#000080",
    fn: "#800080", type: "#008080", number: "#800000", property: "#000000", operator: "#808080", punctuation: "#808080"
  },
  selection: { bg: "#c0c0c0", fg: "#000000" },
  diff: {
    addedText: "#008000", removedText: "#800000", contextText: "#000000", hunkHeader: "#000080",
    addedBg: "#ffffff", removedBg: "#ffffff", contextBg: "#ffffff",
    highlightAdded: "#008000", highlightRemoved: "#800000",
    lineNumberText: "#808080", addedLineNumberBg: "#ffffff", removedLineNumberBg: "#ffffff"
  },
  dialog: { surface: "#ffffff", border: "#808080", backdrop: "#c0c0c0", footerSurface: "#c0c0c0" },
  tool: { settledHeaderFg: "#808080", settledArgsFg: "#808080", panelBg: "#ffffff" },
  categorical: ["#000080", "#008000", "#808000", "#800080", "#008080", "#800000"]
})

// ---------------------------------------------------------------------------
// Perceptual OKLCH / OKLab Color Space, WCAG Contrast & ANSI-256 Quantization
// ---------------------------------------------------------------------------

export interface OklchColor { readonly l: number; readonly c: number; readonly h: number }
export interface OklabColor { readonly l: number; readonly a: number; readonly b: number }

const clampUnit = (v: number, min = 0, max = 1): number => Math.max(min, Math.min(max, v))
const normalizeHue = (v: number): number => ((v % 360) + 360) % 360
const linearToSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)
const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
const toRgba = (c: ColorInput): RGBA => (c instanceof RGBA ? c : parseColor(c))

export function rgbToOklch(red: number, green: number, blue: number): OklchColor {
  const lr = srgbToLinear(red), lg = srgbToLinear(green), lb = srgbToLinear(blue)
  const lRoot = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const mRoot = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const sRoot = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const l = 0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot
  const a = 1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot
  const b = 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot
  const angle = Math.atan2(b, a) * (180 / Math.PI)
  return { l, c: Math.sqrt(a * a + b * b), h: angle < 0 ? angle + 360 : angle }
}

export function hexToOklch(hex: string): OklchColor {
  const rgba = RGBA.fromHex(hex)
  return rgbToOklch(rgba.r, rgba.g, rgba.b)
}

function oklchToRgb(color: OklchColor): { readonly r: number; readonly g: number; readonly b: number } {
  const a = color.c * Math.cos((color.h * Math.PI) / 180)
  const b = color.c * Math.sin((color.h * Math.PI) / 180)
  const lRoot = color.l + 0.3963377774 * a + 0.2158037573 * b
  const mRoot = color.l - 0.1055613458 * a - 0.0638541728 * b
  const sRoot = color.l - 0.0894841775 * a - 1.291485548 * b
  const l = lRoot ** 3, m = mRoot ** 3, s = sRoot ** 3
  return {
    r: linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  }
}

function fitOklch(color: OklchColor): OklchColor {
  const base: OklchColor = { l: clampUnit(color.l), c: Math.max(0, color.c), h: normalizeHue(color.h) }
  const inGamut = (rgb: { readonly r: number; readonly g: number; readonly b: number }): boolean =>
    rgb.r >= 0 && rgb.r <= 1 && rgb.g >= 0 && rgb.g <= 1 && rgb.b >= 0 && rgb.b <= 1
  if (inGamut(oklchToRgb(base))) return base
  for (let i = 0; i < 24; i += 1) {
    const next: OklchColor = { ...base, c: base.c * Math.pow(0.9, i + 1) }
    if (inGamut(oklchToRgb(next))) return next
  }
  return { ...base, c: 0 }
}

export function oklchToHex(color: OklchColor): string {
  const rgb = oklchToRgb(fitOklch(color))
  const hex = (v: number): string => Math.round(clampUnit(v) * 255).toString(16).padStart(2, "0")
  return `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}`
}

export function oklab(input: ColorInput): OklabColor {
  const c = toRgba(input)
  const r = srgbToLinear(c.r), g = srgbToLinear(c.g), b = srgbToLinear(c.b)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  }
}

export function contrast(first: ColorInput, second: ColorInput): number {
  const lum = (c: RGBA): number => 0.2126 * srgbToLinear(c.r) + 0.7152 * srgbToLinear(c.g) + 0.0722 * srgbToLinear(c.b)
  const l1 = lum(toRgba(first)), l2 = lum(toRgba(second))
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

export function readableOn(
  background: ColorInput,
  candidates: ReadonlyArray<ColorInput>,
  minRatio = 4.5
): RGBA {
  const bg = toRgba(background)
  const list =
    candidates.length > 0
      ? candidates.map((item) => { const c = toRgba(item); return RGBA.fromValues(c.r, c.g, c.b, 1) })
      : [RGBA.fromInts(255, 255, 255)]
  const pickBest = (colors: ReadonlyArray<RGBA>): RGBA =>
    colors.reduce((best, color) => (contrast(color, bg) > contrast(best, bg) ? color : best))
  const chosen = pickBest(list)
  return contrast(chosen, bg) >= minRatio
    ? chosen
    : pickBest([chosen, RGBA.fromInts(0, 0, 0), RGBA.fromInts(255, 255, 255)])
}

export function readableHexOn(background: ColorInput, candidates: ReadonlyArray<ColorInput>, minRatio = 4.5): string {
  return rgbaToHex(readableOn(background, candidates, minRatio)).toLowerCase()
}

const ANSI16_HEX = [
  "#000000", "#800000", "#008000", "#808000", "#000080", "#800080", "#008080", "#c0c0c0",
  "#808080", "#ff0000", "#00ff00", "#ffff00", "#0000ff", "#ff00ff", "#00ffff", "#ffffff"
] as const

export function ansiToRgba(code: number): RGBA {
  if (code < 0 || code >= 256) return RGBA.fromInts(0, 0, 0)
  if (code < 16) return RGBA.fromHex(ANSI16_HEX[code] ?? "#000000")
  if (code < 232) {
    const idx = code - 16
    const val = (x: number): number => (x === 0 ? 0 : x * 40 + 55)
    return RGBA.fromInts(val(Math.floor(idx / 36)), val(Math.floor(idx / 6) % 6), val(idx % 6))
  }
  const gray = (code - 232) * 10 + 8
  return RGBA.fromInts(gray, gray, gray)
}

export const DEFAULT_ANSI_256_PALETTE: ReadonlyArray<RGBA> = Array.from(
  { length: 256 },
  (_, index) => RGBA.fromIndex(index, ansiToRgba(index))
)
const ANSI_XTERM_EXTENDED_PALETTE = DEFAULT_ANSI_256_PALETTE.slice(16)
const ANSI_STANDARD_16_PALETTE = DEFAULT_ANSI_256_PALETTE.slice(0, 16)

export function buildIndexedPalette(colors?: TerminalColors): ReadonlyArray<RGBA> {
  if (!colors) return DEFAULT_ANSI_256_PALETTE
  return DEFAULT_ANSI_256_PALETTE.map((fallback, idx) =>
    colors.palette[idx] ? RGBA.fromIndex(idx, colors.palette[idx]!) : fallback
  )
}

export function nearestIndexed(indexed: ReadonlyArray<RGBA>, color: ColorInput): RGBA {
  const palette = indexed.length > 0 ? indexed : DEFAULT_ANSI_256_PALETTE
  const target = oklab(color)
  let bestDist = Number.POSITIVE_INFINITY
  let bestItem = palette[0]!
  for (const item of palette) {
    const s = oklab(item)
    const dist = (s.l - target.l) ** 2 * 2 + (s.a - target.a) ** 2 + (s.b - target.b) ** 2
    if (dist < bestDist) {
      bestDist = dist
      bestItem = item
    }
  }
  return RGBA.clone(bestItem)
}

export function quantizeScrollbackColor(color: RGBA, indexed: ReadonlyArray<RGBA> = DEFAULT_ANSI_256_PALETTE): RGBA {
  return color.a === 0 || color.intent !== "rgb" ? color : nearestIndexed(indexed, color)
}

export function quantizeSyntaxStyleForScrollback(
  syntax: SyntaxStyle,
  indexed: ReadonlyArray<RGBA> = DEFAULT_ANSI_256_PALETTE
): void {
  syntax.getAllStyles().forEach((style, name) => {
    syntax.registerStyle(name, {
      ...style,
      ...(style.fg ? { fg: quantizeScrollbackColor(style.fg, indexed) } : {}),
      ...(style.bg ? { bg: quantizeScrollbackColor(style.bg, indexed) } : {})
    })
  })
}

export type TerminalColorDepth = "none" | "ansi16" | "ansi256" | "truecolor"
export interface ThemeSelectionColors { readonly selectionBg: string; readonly selectionFg: string }

export function getThemeSelectionColors(theme: PsionicThemeTokens): ThemeSelectionColors {
  return { selectionBg: theme.selection.bg, selectionFg: theme.selection.fg }
}

function parseHexRgb(hex: string): readonly [number, number, number] | undefined {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m?.[1]) return undefined
  const v = Number.parseInt(m[1], 16)
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]
}

export function clampHexToAnsi256Hex(hex: string): string {
  const lower = hex.trim().toLowerCase()
  if (lower === "#000000" || lower === "#ffffff") return lower
  if (!parseHexRgb(lower)) return hex
  return rgbaToHex(nearestIndexed(ANSI_XTERM_EXTENDED_PALETTE, RGBA.fromHex(lower))).toLowerCase()
}

export function clampHexToAnsi16Hex(hex: string): string {
  const lower = hex.trim().toLowerCase()
  if (!parseHexRgb(lower)) return hex
  return rgbaToHex(nearestIndexed(ANSI_STANDARD_16_PALETTE, RGBA.fromHex(lower))).toLowerCase()
}

const KNOWN_TRUECOLOR_TERMINALS = new Set([
  "vscode", "ghostty", "iterm.app", "iterm2", "wezterm", "alacritty", "kitty", "warpterminal", "hyper", "rio", "tabby", "zed"
])

export function detectTerminalColorDepth(
  env: Readonly<Record<string, string | undefined>> = process.env
): TerminalColorDepth {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none"
  const term = (env.TERM ?? "").trim().toLowerCase()
  if (term === "dumb") return "none"
  if (env.TMUX && env.TMUX.trim().length > 0) {
    const tc = (env.PSIONIC_TMUX_TRUECOLOR ?? "").trim().toLowerCase()
    return tc === "1" || tc === "true" || tc === "yes" ? "truecolor" : "ansi256"
  }
  const tp = (env.TERM_PROGRAM ?? "").trim().toLowerCase()
  const ct = (env.COLORTERM ?? "").trim().toLowerCase()
  if (ct === "truecolor" || ct === "24bit" || env.KITTY_WINDOW_ID || env.GHOSTTY_RESOURCES_DIR || env.WT_SESSION || KNOWN_TRUECOLOR_TERMINALS.has(tp)) {
    return "truecolor"
  }
  if (term.includes("256color") || term.includes("direct")) return "ansi256"
  if (term === "ansi" || term === "vt100" || term === "xterm" || term === "linux") return "ansi16"
  return "truecolor"
}

function mapRecord<T extends Record<string, string>>(rec: T, fn: (hex: string) => string): T {
  return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, fn(v)])) as T
}

function mapThemeColors(theme: PsionicThemeTokens, fn: (hex: string) => string): PsionicThemeTokens {
  const cat = theme.categorical.map(fn)
  return decodeTheme({
    surface: mapRecord(theme.surface, fn),
    border: mapRecord(theme.border, fn),
    text: mapRecord(theme.text, fn),
    feedback: mapRecord(theme.feedback, fn),
    syntax: mapRecord(theme.syntax, fn),
    selection: mapRecord(theme.selection, fn),
    diff: mapRecord(theme.diff, fn),
    dialog: mapRecord(theme.dialog, fn),
    tool: mapRecord(theme.tool, fn),
    categorical: [cat[0] ?? fn(theme.text.accent), ...cat.slice(1)]
  })
}

function isAchromaticHex(hex: string): boolean {
  const rgb = parseHexRgb(hex)
  return rgb !== undefined && Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]) <= 4
}

export function isMonoTheme(theme: PsionicThemeTokens): boolean {
  if (theme === MONO_PSIONIC_THEME) return true
  return isAchromaticHex(theme.feedback.success) && isAchromaticHex(theme.feedback.error)
}

export function isLightTheme(theme: PsionicThemeTokens): boolean {
  const rgb = parseHexRgb(theme.surface.ground)
  if (!rgb) return false
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 >= 0.5
}

export function clampThemeToColorDepth(theme: PsionicThemeTokens, depth: TerminalColorDepth): PsionicThemeTokens {
  if (depth === "truecolor") return theme
  if (depth === "none") return MONO_PSIONIC_THEME
  return mapThemeColors(theme, depth === "ansi256" ? clampHexToAnsi256Hex : clampHexToAnsi16Hex)
}

// ---------------------------------------------------------------------------
// Non-Blocking Terminal Theme Mode & Palette Detection (Zero Subprocesses)
// ---------------------------------------------------------------------------

export const DEC_THEME_MODE_QUERY = "\x1b[?996n"

export function parseDecThemeModeReport(sequence: string): "dark" | "light" | undefined {
  const match = /(?:\x1b\[|\x9b)\?997;([12])n/.exec(sequence)
  return match ? (match[1] === "2" ? "light" : "dark") : undefined
}

export function parseOsc11BackgroundLuminance(response: string): number | undefined {
  const rgbMatch = /rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/.exec(response)
  if (rgbMatch) {
    const norm = (hex: string): number => {
      const max = (1 << (hex.length * 4)) - 1
      return max > 0 ? Number.parseInt(hex, 16) / max : 0
    }
    return 0.2126 * norm(rgbMatch[1]!) + 0.7152 * norm(rgbMatch[2]!) + 0.0722 * norm(rgbMatch[3]!)
  }
  const hexMatch = /#([0-9a-fA-F]{6})/.exec(response)
  if (hexMatch) {
    const rgb = parseHexRgb(`#${hexMatch[1]!}`)
    return rgb ? (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 : undefined
  }
  return undefined
}

export function detectColorSchemeFromOsc11(response: string): "dark" | "light" | undefined {
  const luma = parseOsc11BackgroundLuminance(response)
  return luma === undefined ? undefined : luma > 0.5 ? "light" : "dark"
}

export function detectTerminalModeFromPalette(colors: TerminalColors): "dark" | "light" | undefined {
  if (!colors.defaultBackground) return undefined
  const { r, g, b } = RGBA.fromHex(colors.defaultBackground)
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.5 ? "light" : "dark"
}

export interface ResolvedThemePreset {
  readonly name: ThemePresetName
  readonly tokens: PsionicThemeTokens
  readonly requested?: ThemePreferenceName | undefined
  readonly colorDepth?: TerminalColorDepth | undefined
}

export interface DetectOsColorSchemeOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly probeMacOsDark?: (() => boolean | undefined) | undefined
  readonly themeMode?: "dark" | "light" | null | undefined
  readonly dec997Response?: string | undefined
  readonly osc11Response?: string | undefined
  readonly palette?: TerminalColors | undefined
}

export function detectOsColorScheme(options: DetectOsColorSchemeOptions = {}): "dark" | "light" {
  if (options.themeMode === "dark" || options.themeMode === "light") return options.themeMode
  if (options.dec997Response) {
    const dec = parseDecThemeModeReport(options.dec997Response)
    if (dec !== undefined) return dec
  }
  if (options.osc11Response) {
    const osc = detectColorSchemeFromOsc11(options.osc11Response)
    if (osc !== undefined) return osc
  }
  if (options.palette) {
    const pal = detectTerminalModeFromPalette(options.palette)
    if (pal !== undefined) return pal
  }
  const env = options.env ?? process.env
  const colorFgBg = (env.COLORFGBG ?? "").trim()
  if (colorFgBg.length > 0) {
    const parts = colorFgBg.split(";").map((p) => Number.parseInt(p.trim(), 10))
    const bg = parts[parts.length - 1]
    if (bg !== undefined && Number.isFinite(bg)) {
      return bg === 7 || (bg >= 9 && bg <= 15) ? "light" : "dark"
    }
  }
  if (options.probeMacOsDark) {
    const isDark = options.probeMacOsDark()
    if (isDark !== undefined) return isDark ? "dark" : "light"
  }
  return "dark"
}

const rendererPaletteCache = new WeakMap<CliRenderer, TerminalColors>()

export interface QueryRendererThemeOptions {
  readonly timeoutMs?: number | undefined
  readonly paletteSize?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface ResolvedRendererThemeMode {
  readonly mode: "dark" | "light"
  readonly palette?: TerminalColors | undefined
  readonly indexedPalette: ReadonlyArray<RGBA>
}

export async function queryRendererThemeMode(
  renderer: CliRenderer,
  options: QueryRendererThemeOptions = {}
): Promise<ResolvedRendererThemeMode> {
  const timeoutMs = Math.max(20, Math.floor(options.timeoutMs ?? 250))
  const size = Math.max(16, Math.min(256, Math.floor(options.paletteSize ?? 256)))
  const detected = renderer.isDestroyed
    ? undefined
    : await renderer.getPalette({ size, timeout: timeoutMs }).catch(() => undefined)
  const valid = Boolean(
    (detected?.defaultBackground ?? detected?.palette[0]) &&
      (detected?.defaultForeground ?? detected?.palette[7])
  )
  const palette = valid ? detected : rendererPaletteCache.get(renderer)
  if (palette) rendererPaletteCache.set(renderer, palette)

  const liveMode =
    renderer.themeMode ??
    (renderer.isDestroyed ? null : await renderer.waitForThemeMode(timeoutMs).catch(() => null))
  const mode =
    (detected ? detectTerminalModeFromPalette(detected) : undefined) ??
    liveMode ??
    (palette ? detectTerminalModeFromPalette(palette) : undefined) ??
    detectOsColorScheme({ env: options.env })

  return { mode, ...(palette ? { palette } : {}), indexedPalette: buildIndexedPalette(palette) }
}

export function subscribeRendererThemeChanges(
  renderer: CliRenderer,
  onChange: (update: { readonly mode: "dark" | "light"; readonly palette?: TerminalColors | undefined }) => void,
  env: Readonly<Record<string, string | undefined>> = process.env
): () => void {
  const onThemeMode = (nextMode: "dark" | "light" | null): void => {
    const cached = rendererPaletteCache.get(renderer)
    const mode = nextMode ?? (cached ? detectTerminalModeFromPalette(cached) : undefined) ?? detectOsColorScheme({ env })
    onChange({ mode, ...(cached ? { palette: cached } : {}) })
  }
  const onPalette = (palette: TerminalColors): void => {
    rendererPaletteCache.set(renderer, palette)
    const mode = detectTerminalModeFromPalette(palette) ?? renderer.themeMode ?? detectOsColorScheme({ env })
    onChange({ mode, palette })
  }
  renderer.on(CliRenderEvents.THEME_MODE, onThemeMode)
  renderer.on(CliRenderEvents.PALETTE, onPalette)
  return () => {
    renderer.off(CliRenderEvents.THEME_MODE, onThemeMode)
    renderer.off(CliRenderEvents.PALETTE, onPalette)
  }
}

export function resolveThemePreset(
  explicit?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  detectOptions?: DetectOsColorSchemeOptions
): ResolvedThemePreset {
  const depth = detectTerminalColorDepth(env)
  const clampForEnv = (tokens: PsionicThemeTokens, name: ThemePresetName): PsionicThemeTokens =>
    name === "none" || name === "dark-ansi" || name === "light-ansi"
      ? tokens
      : depth === "ansi256"
        ? clampThemeToColorDepth(tokens, "ansi256")
        : tokens

  const raw = (explicit ?? env.PSIONIC_THEME ?? env.CODER_THEME ?? "").trim().toLowerCase()
  if (raw === "light") return { name: "light", tokens: clampForEnv(LIGHT_PSIONIC_THEME, "light"), requested: "light", colorDepth: depth }
  if (raw === "none" || raw === "mono") return { name: "none", tokens: MONO_PSIONIC_THEME, requested: "none", colorDepth: depth }
  if (raw === "dark") return { name: "dark", tokens: clampForEnv(PSIONIC_DARK_THEME, "dark"), requested: "dark", colorDepth: depth }
  if (raw === "dark-daltonized") return { name: "dark-daltonized", tokens: clampForEnv(DARK_DALTONIZED_PSIONIC_THEME, "dark-daltonized"), requested: "dark-daltonized", colorDepth: depth }
  if (raw === "light-daltonized") return { name: "light-daltonized", tokens: clampForEnv(LIGHT_DALTONIZED_PSIONIC_THEME, "light-daltonized"), requested: "light-daltonized", colorDepth: depth }
  if (raw === "dark-ansi") return { name: "dark-ansi", tokens: DARK_ANSI_PSIONIC_THEME, requested: "dark-ansi", colorDepth: depth }
  if (raw === "light-ansi") return { name: "light-ansi", tokens: LIGHT_ANSI_PSIONIC_THEME, requested: "light-ansi", colorDepth: depth }
  if (raw === "auto") {
    return detectOsColorScheme({ env, ...detectOptions }) === "light"
      ? { name: "light", tokens: clampForEnv(LIGHT_PSIONIC_THEME, "light"), requested: "auto", colorDepth: depth }
      : { name: "dark", tokens: clampForEnv(PSIONIC_DARK_THEME, "dark"), requested: "auto", colorDepth: depth }
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return { name: "none", tokens: MONO_PSIONIC_THEME, requested: "none", colorDepth: depth }
  }
  return { name: "dark", tokens: clampForEnv(PSIONIC_DARK_THEME, "dark"), requested: "dark", colorDepth: depth }
}

function buildSharedSyntaxStyleMap(theme: PsionicThemeTokens, muted: boolean): Record<string, StyleDefinitionInput> {
  const headingFg = muted ? theme.text.primary : theme.syntax.heading
  return {
    default: { fg: muted ? theme.text.secondary : theme.text.primary },
    "markup.heading": { fg: headingFg, bold: true },
    "markup.heading.1": { fg: headingFg, bold: true },
    "markup.heading.2": { fg: headingFg, bold: true },
    "markup.heading.3": { fg: theme.syntax.keyword, bold: true },
    "markup.heading.4": { fg: muted ? theme.text.secondary : theme.text.primary, bold: true },
    "markup.heading.5": { fg: theme.text.secondary, bold: true },
    "markup.heading.6": { fg: muted ? theme.text.muted : theme.text.secondary, bold: true },
    "markup.strong": { fg: headingFg, bold: true },
    "markup.italic": { fg: theme.text.secondary, italic: true },
    "markup.strikethrough": { fg: theme.text.muted, dim: true },
    "markup.raw": { fg: theme.syntax.code },
    "markup.raw.inline": { fg: theme.syntax.code, bg: theme.surface.inlineCode },
    "markup.raw.block": { fg: theme.syntax.code },
    "markup.link": { fg: theme.syntax.link, underline: true },
    "markup.link.label": { fg: theme.syntax.link, underline: true },
    "markup.link.url": { fg: theme.text.muted },
    "markup.link.uri": { fg: theme.syntax.link, underline: true },
    "string.special.url": { fg: theme.syntax.link, underline: true },
    "text.uri": { fg: theme.syntax.link, underline: true },
    "markup.list": { fg: muted ? theme.text.muted : theme.text.accent },
    "markup.list.checked": { fg: theme.feedback.success },
    "markup.list.unchecked": { fg: theme.text.muted },
    "markup.quote": { fg: muted ? theme.text.muted : theme.text.secondary, italic: true },
    conceal: { fg: theme.border.subtle },
    keyword: { fg: theme.syntax.keyword, bold: true },
    "keyword.function": { fg: theme.syntax.keyword, bold: true },
    "keyword.return": { fg: theme.syntax.keyword, bold: true },
    "keyword.operator": { fg: theme.syntax.keyword },
    "keyword.import": { fg: theme.syntax.keyword },
    "keyword.control": { fg: theme.syntax.keyword, bold: true },
    string: { fg: theme.syntax.string },
    "string.escape": { fg: theme.syntax.number },
    "string.special": { fg: theme.syntax.type },
    comment: { fg: theme.syntax.comment, italic: true },
    number: { fg: theme.syntax.number },
    float: { fg: theme.syntax.number },
    boolean: { fg: theme.syntax.number, bold: true },
    constant: { fg: theme.syntax.number },
    "constant.builtin": { fg: theme.syntax.number },
    function: { fg: theme.syntax.fn },
    "function.call": { fg: theme.syntax.fn },
    "function.method": { fg: theme.syntax.fn },
    "function.builtin": { fg: theme.syntax.fn },
    type: { fg: theme.syntax.type },
    "type.builtin": { fg: theme.syntax.type },
    variable: { fg: theme.syntax.code },
    "variable.parameter": { fg: muted ? theme.text.secondary : theme.text.primary },
    "variable.member": { fg: theme.syntax.property },
    property: { fg: theme.syntax.property },
    operator: { fg: theme.syntax.operator },
    punctuation: { fg: theme.syntax.punctuation },
    "punctuation.bracket": { fg: theme.syntax.punctuation },
    "punctuation.delimiter": { fg: theme.syntax.punctuation },
    tag: { fg: theme.syntax.keyword },
    attribute: { fg: theme.syntax.type },
    module: { fg: theme.syntax.type },
    "diff.plus": { fg: theme.diff.addedText, bg: theme.diff.addedBg },
    "diff.minus": { fg: theme.diff.removedText, bg: theme.diff.removedBg },
    "diff.delta": { fg: theme.diff.contextText, bg: theme.diff.contextBg }
  }
}

export function createPsionicSyntaxStyle(
  owner: NativeResourceOwner,
  theme: PsionicThemeTokens = PSIONIC_DARK_THEME
): SyntaxStyle {
  return SyntaxStyle.fromStyles(buildSharedSyntaxStyleMap(theme, false), owner)
}

export function createPsionicThinkingSyntaxStyle(
  owner: NativeResourceOwner,
  theme: PsionicThemeTokens = PSIONIC_DARK_THEME
): SyntaxStyle {
  return SyntaxStyle.fromStyles(buildSharedSyntaxStyleMap(theme, true), owner)
}
