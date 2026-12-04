/**
 * Algorithmic CIE LCH surface ladder + APCA perceptual contrast theme engine.
 *
 * Inspired by Linear's Orbiter design system (docs/research/linear/01-color-schemes-and-theme-engine.md),
 * tuned to OpenAgents' ultra-deep near-black obsidian dark ground (`L* = 1.6`).
 */

export type LchTuple = readonly [l: number, c: number, h: number, a?: number]

export interface LchThemeSeed {
  readonly base: LchTuple
  readonly accent: LchTuple
  /** Contrast slider in 0..100 (normal ~28-30, high-contrast ~90). */
  readonly contrast: number
}

export interface GeneratedLchTheme {
  readonly isLight: boolean
  readonly seed: LchThemeSeed
  readonly bgSub: LchTuple
  readonly bgBase: LchTuple
  readonly bgElevated: LchTuple
  readonly bgHover: LchTuple
  readonly bgActive: LchTuple
  readonly borderFaint: LchTuple
  readonly border: LchTuple
  readonly borderStrong: LchTuple
  readonly borderFaintThin: LchTuple
  readonly borderThin: LchTuple
  readonly borderStrongThin: LchTuple
  readonly labelTitle: LchTuple
  readonly labelBase: LchTuple
  readonly labelMuted: LchTuple
  readonly labelFaint: LchTuple
}

/** OpenAgents default near-black obsidian seed (L*=2.9 -> ~#0a0a0c canvas, ~#020203 sidebar). */
export const OA_DARK_LCH_SEED: LchThemeSeed = {
  base: [2.9, 0.25, 272],
  accent: [47.92, 59.3, 288.42],
  contrast: 28
}

/** OpenAgents default clean light seed. */
export const OA_LIGHT_LCH_SEED: LchThemeSeed = {
  base: [99.2, 0.3, 282],
  accent: [50, 54, 286.91],
  contrast: 30
}

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v

const round2 = (v: number): number => Math.round(v * 100) / 100

/** Convert CIE LCH (D65) to linear sRGB [r, g, b] in [0, 1] (clamped). */
export const lchToLinearSrgb = (lch: LchTuple): readonly [number, number, number] => {
  const [L, C, H] = lch
  const hRad = (H * Math.PI) / 180
  const a = C * Math.cos(hRad)
  const b = C * Math.sin(hRad)

  // CIE Lab -> XYZ (D65)
  const fy = (L + 16) / 116
  const fx = a / 500 + fy
  const fz = fy - b / 200
  const eps = 216 / 24389
  const kappa = 24389 / 27
  const xr = fx ** 3 > eps ? fx ** 3 : (116 * fx - 16) / kappa
  const yr = L > kappa * eps ? ((L + 16) / 116) ** 3 : L / kappa
  const zr = fz ** 3 > eps ? fz ** 3 : (116 * fz - 16) / kappa

  const X = xr * 0.95047
  const Y = yr * 1.0
  const Z = zr * 1.08883

  // XYZ (D65) -> linear sRGB
  const r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z
  const g = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z
  const bl = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z

  return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(bl, 0, 1)]
}

const linearToSrgbChannel = (c: number): number =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055

export const lchToHex = (lch: LchTuple): string => {
  const [lr, lg, lb] = lchToLinearSrgb(lch)
  const toByte = (v: number): string =>
    clamp(Math.round(linearToSrgbChannel(v) * 255), 0, 255)
      .toString(16)
      .padStart(2, "0")
  return `#${toByte(lr)}${toByte(lg)}${toByte(lb)}`
}

export const lchToCss = (lch: LchTuple, format: "lch" | "hex" = "hex"): string => {
  if (format === "hex" && (lch[3] === undefined || lch[3] >= 1)) {
    return lchToHex(lch)
  }
  const [L, C, H, A] = lch
  if (A === undefined || A >= 1) {
    return `lch(${round2(L)}% ${round2(C)} ${round2(H)})`
  }
  return `lch(${round2(L)}% ${round2(C)} ${round2(H)} / ${round2(A)})`
}

/**
 * APCA W3 0.0.98G-4g perceptual lightness contrast (`Lc`, signed -108..+106).
 * Negative = light text on dark bg; Positive = dark text on light bg.
 */
export const apcaContrast = (fg: LchTuple, bg: LchTuple): number => {
  const toY = (c: LchTuple): number => {
    const [r, g, b] = lchToLinearSrgb(c)
    // sRGB encoded luminance curve used by APCA 0.0.98G
    const sr = linearToSrgbChannel(r)
    const sg = linearToSrgbChannel(g)
    const sb = linearToSrgbChannel(b)
    const y =
      0.2126729 * Math.pow(sr, 2.4) +
      0.7151522 * Math.pow(sg, 2.4) +
      0.072175 * Math.pow(sb, 2.4)
    return y > 0.022 ? y : y + Math.pow(0.022 - y, 1.414)
  }
  const yTxt = toY(fg)
  const yBg = toY(bg)
  if (Math.abs(yBg - yTxt) < 0.0005) return 0
  if (yBg > yTxt) {
    const sapc = (Math.pow(yBg, 0.56) - Math.pow(yTxt, 0.57)) * 1.14
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100
  }
  const sapc = (Math.pow(yBg, 0.65) - Math.pow(yTxt, 0.62)) * 1.14
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100
}

/**
 * Binary-search CIE L* to hit at least `minAbsLc` APCA contrast against `bg`.
 */
export const solveApcaLightness = (
  bg: LchTuple,
  minAbsLc: number,
  chroma = 0,
  hue = bg[2]
): LchTuple => {
  const isLightBg = bg[0] > 50
  let lo = isLightBg ? 0 : bg[0]
  let hi = isLightBg ? bg[0] : 100
  let best: LchTuple = [isLightBg ? 0 : 100, chroma, hue]

  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2
    const candidate: LchTuple = [mid, chroma, hue]
    const absLc = Math.abs(apcaContrast(candidate, bg))
    if (absLc >= minAbsLc) {
      best = candidate
      if (isLightBg) {
        lo = mid
      } else {
        hi = mid
      }
    } else {
      if (isLightBg) {
        hi = mid
      } else {
        lo = mid
      }
    }
  }
  return best
}

const stepL = (base: LchTuple, deltaL: number, deltaC = 0): LchTuple => [
  clamp(base[0] + deltaL, 0, 100),
  clamp(base[1] + deltaC, 0, 132),
  base[2]
]

/**
 * Deterministically derives a complete surface, hairline-border, and APCA-verified
 * typography ladder from `{ base, accent, contrast }`.
 */
export const generateLchTheme = (seed: LchThemeSeed): GeneratedLchTheme => {
  const { base, contrast } = seed
  const isLight = base[0] > 50
  const o = Math.min(contrast, 30) + Math.max(contrast - 30, 0) * 0.25
  const s = (isLight ? -1 : 1) * (o / 30)
  const f =
    (isLight ? -0.9 : 0.8) *
    ((contrast + Math.max(contrast - 30, 0) * 0.4) / 10)

  const bgSub = isLight ? stepL(base, -2.6 * Math.abs(s)) : stepL(base, -2.4 * s)
  const bgBase = base
  const bgElevated = isLight ? [100, 0, base[2]] as const : stepL(base, 3.2 * s, 0.15)
  const bgHover = isLight ? stepL(base, -4.0 * Math.abs(s)) : stepL(base, 5.4 * s, 0.25)
  const bgActive = isLight ? stepL(base, -7.0 * Math.abs(s)) : stepL(base, 8.2 * s, 0.35)

  const borderFaint = stepL(base, 2.8 * f)
  const border = stepL(base, 5.4 * f)
  const borderStrong = stepL(base, 10.5 * f)

  // Retina 0.5px compensation: contrast-bumped *Thin borders retain visual weight on >=2dppx
  const borderFaintThin = stepL(base, 4.2 * f)
  const borderThin = stepL(base, 7.6 * f)
  const borderStrongThin = stepL(base, 14.0 * f)

  const hcBoost = contrast > 50 ? 12 : 0
  const labelTitle = solveApcaLightness(bgBase, Math.min(102, 92 + hcBoost), 0, base[2])
  const labelBase = solveApcaLightness(bgBase, Math.min(95, 76 + hcBoost), 0, base[2])
  const labelMuted = solveApcaLightness(bgBase, Math.min(72, 48 + hcBoost), 0, base[2])
  const labelFaint = solveApcaLightness(bgBase, Math.min(58, 38 + hcBoost), 0, base[2])

  return {
    isLight,
    seed,
    bgSub,
    bgBase,
    bgElevated,
    bgHover,
    bgActive,
    borderFaint,
    border,
    borderStrong,
    borderFaintThin,
    borderThin,
    borderStrongThin,
    labelTitle,
    labelBase,
    labelMuted,
    labelFaint
  }
}

export const lchThemeToCssVariables = (
  theme: GeneratedLchTheme
): Readonly<Record<string, string>> => ({
  "--oa-layout-ground": lchToHex(theme.bgSub),
  "--oa-sidebar-bg": lchToHex(theme.bgSub),
  "--oa-frame-bg": lchToHex(theme.bgBase),
  "--color-surface": lchToHex(theme.bgBase),
  "--color-surface-secondary": lchToHex(theme.bgSub),
  "--color-surface-tertiary": lchToHex(theme.bgElevated),
  "--color-surface-elevated": lchToHex(theme.bgElevated),
  "--color-surface-elevated-secondary": lchToHex(theme.bgHover),
  "--oa-composer-glass-surface": lchToHex(theme.isLight ? theme.bgElevated : theme.bgHover),
  "--oa-border-divider": lchToHex(theme.borderFaint),
  "--oa-border-frame": lchToHex(theme.border),
  "--oa-border-divider-thin": lchToHex(theme.borderFaintThin),
  "--oa-border-frame-thin": lchToHex(theme.borderThin),
  "--oa-sb-text-strong": lchToHex(theme.labelTitle),
  "--oa-sb-text-primary": lchToHex(theme.labelBase),
  "--oa-sb-text-secondary": lchToHex(theme.labelMuted)
})

let adoptedLchSheet: CSSStyleSheet | null = null

/**
 * Injects the algorithmically derived LCH surface ladder into `document.adoptedStyleSheets`
 * (zero inline style attributes on DOM nodes).
 */
export const applyLchThemeToDocument = (mode: "dark" | "light"): void => {
  if (typeof document === "undefined" || typeof CSSStyleSheet === "undefined") return
  const theme = generateLchTheme(mode === "light" ? OA_LIGHT_LCH_SEED : OA_DARK_LCH_SEED)
  const vars = lchThemeToCssVariables(theme)
  const decls = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n")
  const css = `:root[data-theme="${mode}"][data-color-theme="institute-noir"], :root[data-theme="${mode}"]:not([data-color-theme]) {\n${decls}\n}\n@media (min-resolution: 2dppx) {\n  :root[data-theme="${mode}"][data-color-theme="institute-noir"], :root[data-theme="${mode}"]:not([data-color-theme]) {\n    --oa-border-divider: ${vars["--oa-border-divider-thin"]};\n    --oa-border-frame: ${vars["--oa-border-frame-thin"]};\n  }\n}`
  try {
    if (!adoptedLchSheet) {
      adoptedLchSheet = new CSSStyleSheet()
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, adoptedLchSheet]
    }
    adoptedLchSheet.replaceSync(css)
  } catch {
    // Fallback gracefully in environments without Constructable Stylesheets
  }
}
