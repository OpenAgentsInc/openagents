/**
 * Exact color, surface-shading, WCAG 4.5:1 contrast clamping, and `.tmTheme` palette
 * model reproducing `codex-rs/tui/src/{color,style,style/contrast,render/model_themes}.rs`.
 */

export type RgbTuple = readonly [number, number, number]

export const CODEX_THEME_NAMES = [
  "codex-dark",
  "darklit",
  "ada",
  "curie",
  "dali",
  "codex-light",
  "babbage",
  "cushman",
  "davinci",
  "ansi16"
] as const

export type CodexThemeName = (typeof CODEX_THEME_NAMES)[number]

export interface CodexResolvedPalette {
  readonly name: CodexThemeName
  readonly isLight: boolean
  readonly isAnsi16: boolean
  readonly canvasBg: string
  readonly canvasFg: string
  readonly secondaryFg: string
  readonly dimFg: string
  /** `user_message_style` / `proposed_plan_bg` / `render_menu_surface` (12% white dark / 4% black light) */
  readonly surfaceTintBg: string
  /** `history_prompt_style` (16% white dark / 2% black light) */
  readonly historyPromptBg: string
  /** `question_surface` (15% accent over canvasBg) */
  readonly questionTintBg: string
  /** `shortcut_hud_style` (5.2% tint) */
  readonly hudTintBg: string
  /** `active_tab_style` (`RGB(76,76,76)` dark / `RGB(220,220,220)` light) */
  readonly activeTabBg: string
  readonly accent: string
  readonly selectionBg: string
  readonly selectionFg: string
  readonly green: string
  readonly red: string
  readonly yellow: string
  readonly cyan: string
  readonly magenta: string
  readonly amberWarning: string
  readonly goldLuna: string
  readonly violetUltra: string
  readonly diffAddBg: string
  readonly diffDelBg: string
  readonly diffAddGutterBg: string
  readonly diffDelGutterBg: string
  readonly diffAddFg: string
  readonly diffDelFg: string
  readonly syntaxKeyword: string
  readonly syntaxFn: string
  readonly syntaxString: string
  readonly syntaxType: string
  readonly syntaxComment: string
  readonly syntaxCodeBg: string
  readonly syntaxCodeFg: string
  readonly series: readonly [string, string, string, string]
}

const clampByte = (n: number): number => Math.max(0, Math.min(255, Math.round(n)))

export const hexToRgb = (hex: string): RgbTuple => {
  const clean = hex.trim().replace(/^#/, "")
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16)
    const g = Number.parseInt(clean.slice(2, 4), 16)
    const b = Number.parseInt(clean.slice(4, 6), 16)
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b]
    }
  }
  return [0, 0, 0]
}

export const rgbToHex = ([r, g, b]: RgbTuple): string =>
  `#${clampByte(r).toString(16).padStart(2, "0")}${clampByte(g).toString(16).padStart(2, "0")}${clampByte(b).toString(16).padStart(2, "0")}`

/** Matches `codex-rs/tui/src/color.rs:7-12`: `blend(fg, bg, alpha)` */
export const blendHex = (fgHex: string, bgHex: string, alpha: number): string => {
  const [fr, fg, fb] = hexToRgb(fgHex)
  const [br, bg, bb] = hexToRgb(bgHex)
  const t = Math.max(0, Math.min(1, alpha))
  return rgbToHex([fr * t + br * (1 - t), fg * t + bg * (1 - t), fb * t + bb * (1 - t)])
}

const srgbChannelToLinear = (c: number): number => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

const relativeLuminance = ([r, g, b]: RgbTuple): number =>
  0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b)

export const contrastRatio = (aHex: string, bHex: string): number => {
  const la = relativeLuminance(hexToRgb(aHex))
  const lb = relativeLuminance(hexToRgb(bHex))
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Matches `codex-rs/tui/src/style/contrast.rs:331-348`:
 * Walks `step in 1..=255` toward `#000000` or `#ffffff` to find the first shade >= `minRatio`.
 */
export const readableColorOn = (preferredHex: string, bgHex: string, minRatio = 4.5): string => {
  if (contrastRatio(preferredHex, bgHex) >= minRatio) return preferredHex
  const target = contrastRatio("#ffffff", bgHex) >= contrastRatio("#000000", bgHex) ? "#ffffff" : "#000000"
  for (let step = 1; step <= 255; step += 1) {
    const candidate = blendHex(target, preferredHex, step / 255)
    if (contrastRatio(candidate, bgHex) >= minRatio) return candidate
  }
  return target
}

interface BaseSeed {
  readonly canvasBg: string
  readonly canvasFg: string
  readonly accent: string
  readonly isLight: boolean
  readonly isAnsi16?: boolean | undefined
}

const SEEDS: Record<CodexThemeName, BaseSeed> = {
  "codex-dark": { canvasBg: "#11131a", canvasFg: "#cdd6f4", accent: "#63a8f8", isLight: false },
  darklit: { canvasBg: "#000000", canvasFg: "#e8eaef", accent: "#63a8f8", isLight: false },
  ada: { canvasBg: "#121417", canvasFg: "#d0d0d0", accent: "#5fafff", isLight: false },
  curie: { canvasBg: "#141310", canvasFg: "#d0d0d0", accent: "#d7af00", isLight: false },
  dali: { canvasBg: "#161412", canvasFg: "#d0d0d0", accent: "#d7af00", isLight: false },
  "codex-light": { canvasBg: "#fafafa", canvasFg: "#1f2328", accent: "#1c64c8", isLight: true },
  babbage: { canvasBg: "#f7f7f5", canvasFg: "#444444", accent: "#008700", isLight: true },
  cushman: { canvasBg: "#f6f8fa", canvasFg: "#444444", accent: "#0087ff", isLight: true },
  davinci: { canvasBg: "#faf7f2", canvasFg: "#444444", accent: "#d75f00", isLight: true },
  ansi16: { canvasBg: "#000000", canvasFg: "#ffffff", accent: "#00ffff", isLight: false, isAnsi16: true }
}

export const resolveCodexPalette = (raw?: unknown): CodexResolvedPalette => {
  const key: CodexThemeName =
    typeof raw === "string" && (CODEX_THEME_NAMES as ReadonlyArray<string>).includes(raw)
      ? (raw as CodexThemeName)
      : raw === "light" || raw === "light-daltonized" || raw === "light-ansi"
        ? "codex-light"
        : raw === "dark-ansi" || raw === "mono"
          ? "ansi16"
          : raw === "darklit"
            ? "darklit"
            : "codex-dark"

  const seed = SEEDS[key]
  const { canvasBg, canvasFg, isLight } = seed
  const isAnsi16 = seed.isAnsi16 === true
  const accent = readableColorOn(seed.accent, canvasBg, 3.8)

  const surfaceTintBg = isAnsi16
    ? canvasBg
    : isLight
      ? blendHex("#000000", canvasBg, 0.04)
      : blendHex("#ffffff", canvasBg, 0.12)

  const historyPromptBg = isAnsi16
    ? canvasBg
    : isLight
      ? blendHex("#000000", canvasBg, 0.02)
      : blendHex("#ffffff", canvasBg, 0.16)

  const questionTintBg = isAnsi16 ? canvasBg : blendHex(accent, canvasBg, 0.15)
  const hudTintBg = isAnsi16
    ? canvasBg
    : blendHex(isLight ? "#000000" : "#ffffff", canvasBg, 0.052)

  const selectionBg = isAnsi16 ? "#000080" : isLight ? "#a4cdfb" : "#254973"
  const selectionFg = isAnsi16 ? "#ffffff" : isLight ? "#00002e" : "#ffffff"

  return {
    name: key,
    isLight,
    isAnsi16,
    canvasBg,
    canvasFg,
    secondaryFg: readableColorOn(blendHex(canvasFg, canvasBg, 0.62), canvasBg, 4.5),
    dimFg: blendHex(canvasFg, canvasBg, 0.46),
    surfaceTintBg,
    historyPromptBg,
    questionTintBg,
    hudTintBg,
    activeTabBg: isAnsi16 ? "#444444" : isLight ? "#dcdcdc" : "#4c4c4c",
    accent,
    selectionBg,
    selectionFg,
    green: readableColorOn(isLight ? "#1a7f37" : "#4ade80", canvasBg, 4.2),
    red: readableColorOn(isLight ? "#cf222e" : "#f38ba8", canvasBg, 4.2),
    yellow: isLight ? canvasFg : "#f9e2af",
    cyan: readableColorOn(isLight ? "#0969da" : "#89dceb", canvasBg, 4.2),
    magenta: readableColorOn(isLight ? "#8250df" : "#cba6f7", canvasBg, 4.2),
    amberWarning: isLight ? "#8b6214" : "#c4a767",
    goldLuna: isLight ? "#9a6700" : "#f6c543",
    violetUltra: isLight ? "#6e40c9" : "#b48ead",
    diffAddBg: isAnsi16 ? canvasBg : isLight ? "#dafbe1" : "#213a2b",
    diffDelBg: isAnsi16 ? canvasBg : isLight ? "#ffebe9" : "#4a221d",
    diffAddGutterBg: isAnsi16 ? canvasBg : isLight ? "#aceebb" : "#1a2f23",
    diffDelGutterBg: isAnsi16 ? canvasBg : isLight ? "#ffcecb" : "#3b1b17",
    diffAddFg: isLight ? "#116329" : "#a6e3a1",
    diffDelFg: isLight ? "#a40e26" : "#f38ba8",
    syntaxKeyword: isLight ? "#cf222e" : "#cba6f7",
    syntaxFn: isLight ? "#8250df" : "#89b4fa",
    syntaxString: isLight ? "#116329" : "#a6e3a1",
    syntaxType: isLight ? "#0550ae" : "#f9e2af",
    syntaxComment: isLight ? "#6e7781" : "#6c7086",
    syntaxCodeBg: isAnsi16 ? canvasBg : blendHex(isLight ? "#000000" : "#ffffff", canvasBg, 0.08),
    syntaxCodeFg: isLight ? "#0550ae" : "#f5c2e7",
    series: isLight
      ? ["#1c64c8", "#1a7f37", "#9a6700", "#8250df"]
      : ["#63a8f8", "#4ade80", "#f6c543", "#cba6f7"]
  }
}
