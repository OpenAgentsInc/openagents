/**
 * Layer 7 — Effect Schema semantic theme tokens for Psionic Code's OpenTUI renderer.
 *
 * Preserves the Psionic Dark (`#000000` ground + Psionic blue accent) palette while
 * encoding the exact 5-tier intensity and surface hierarchy from Claude Code's
 * fullscreen TUI (`text` > `accent` > `secondary` > `muted` > `subtle`, with a
 * subtle elevated band strictly for submitted user prompts and medium-contrast
 * horizontal prompt rules).
 *
 * Components reference tokens strictly by semantic role (never raw hex literals).
 */
import { execFileSync } from "node:child_process"
import { SyntaxStyle, type NativeResourceOwner } from "@opentui/core"
import * as Schema from "effect/Schema"

export const PsionicThemeTokens = Schema.Struct({
  surface: Schema.Struct({
    ground: Schema.NonEmptyString,
    userMessage: Schema.NonEmptyString,
    code: Schema.NonEmptyString,
    inlineCode: Schema.NonEmptyString,
    input: Schema.NonEmptyString
  }),
  border: Schema.Struct({
    prompt: Schema.NonEmptyString,
    promptActive: Schema.NonEmptyString,
    subtle: Schema.NonEmptyString
  }),
  text: Schema.Struct({
    primary: Schema.NonEmptyString,
    secondary: Schema.NonEmptyString,
    muted: Schema.NonEmptyString,
    subtle: Schema.NonEmptyString,
    accent: Schema.NonEmptyString,
    accentShimmer: Schema.NonEmptyString,
    userPrompt: Schema.NonEmptyString
  }),
  feedback: Schema.Struct({
    info: Schema.NonEmptyString,
    success: Schema.NonEmptyString,
    warning: Schema.NonEmptyString,
    error: Schema.NonEmptyString
  }),
  syntax: Schema.Struct({
    keyword: Schema.NonEmptyString,
    string: Schema.NonEmptyString,
    comment: Schema.NonEmptyString,
    heading: Schema.NonEmptyString,
    code: Schema.NonEmptyString,
    link: Schema.NonEmptyString,
    fn: Schema.NonEmptyString,
    type: Schema.NonEmptyString,
    number: Schema.NonEmptyString,
    property: Schema.NonEmptyString,
    operator: Schema.NonEmptyString,
    punctuation: Schema.NonEmptyString
  }),
  selection: Schema.Struct({
    bg: Schema.NonEmptyString,
    fg: Schema.NonEmptyString
  })
})
export type PsionicThemeTokens = typeof PsionicThemeTokens.Type

/**
 * Psionic Dark terminal palette mapped onto Claude Code's 5-tier intensity hierarchy:
 * - Tier 1 (`#ffffff` / `#f4f4f6`): primary prose, bold headers/tool names, user text, `⏺` reply bullet
 * - Tier 2 (`#60a5fa` / `#93c5fd`): Psionic brand emblem, live animated spinner, running tool dot
 * - Tier 3 (`#34d399` / `#fbbf24` / `#f87171`): semantic tool success, warnings, errors
 * - Tier 4 (`#a4a4b2`): secondary args, tool results, thinking body
 * - Tier 5 (`#7a7a88` / `#585866`): prompt horizontal rules, `∴` header, `❯` history gutter, `⎿` connector, footer hints
 */
export const PSIONIC_DARK_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#000000",
    userMessage: "#1f1f24",
    code: "#000000",
    inlineCode: "#181820",
    input: "#000000"
  },
  border: {
    prompt: "#7a7a88",
    promptActive: "#9898a8",
    subtle: "#34343e"
  },
  text: {
    primary: "#f4f4f6",
    secondary: "#a4a4b2",
    muted: "#7a7a88",
    subtle: "#585866",
    accent: "#60a5fa",
    accentShimmer: "#93c5fd",
    userPrompt: "#ffffff"
  },
  feedback: {
    info: "#60a5fa",
    success: "#34d399",
    warning: "#fbbf24",
    error: "#f87171"
  },
  syntax: {
    keyword: "#93c5fd",
    string: "#86efac",
    comment: "#71717a",
    heading: "#ffffff",
    code: "#e2e8f0",
    link: "#60a5fa",
    fn: "#c4b5fd",
    type: "#67e8f9",
    number: "#fcd34d",
    property: "#cbd5e1",
    operator: "#94a3b8",
    punctuation: "#7a7a88"
  },
  selection: {
    bg: "#1e3a5f",
    fg: "#ffffff"
  }
})

/** @deprecated Renamed to {@link PSIONIC_DARK_THEME} ("Psionic Dark"). */
export const DARKLIT_PSIONIC_THEME: PsionicThemeTokens = PSIONIC_DARK_THEME

export const ThemePresetName = Schema.Literals([
  "dark",
  "light",
  "none",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
])
export type ThemePresetName = typeof ThemePresetName.Type

export const ThemePreferenceName = Schema.Literals([
  "dark",
  "light",
  "none",
  "auto",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
])
export type ThemePreferenceName = typeof ThemePreferenceName.Type

export const LIGHT_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#fafafa",
    userMessage: "#e8e8ee",
    code: "#fafafa",
    inlineCode: "#ececf2",
    input: "#fafafa"
  },
  border: {
    prompt: "#888894",
    promptActive: "#52525c",
    subtle: "#c8c8d4"
  },
  text: {
    primary: "#111116",
    secondary: "#3f3f4a",
    muted: "#6b6b78",
    subtle: "#8e8e9c",
    accent: "#2563eb",
    accentShimmer: "#3b82f6",
    userPrompt: "#000000"
  },
  feedback: {
    info: "#2563eb",
    success: "#059669",
    warning: "#b45309",
    error: "#dc2626"
  },
  syntax: {
    keyword: "#1d4ed8",
    string: "#15803d",
    comment: "#6b7280",
    heading: "#000000",
    code: "#1e293b",
    link: "#2563eb",
    fn: "#6d28d9",
    type: "#0e7490",
    number: "#b45309",
    property: "#334155",
    operator: "#475569",
    punctuation: "#64748b"
  },
  selection: {
    bg: "#bfdbfe",
    fg: "#111116"
  }
})

export const MONO_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#000000",
    userMessage: "#141414",
    code: "#000000",
    inlineCode: "#181818",
    input: "#000000"
  },
  border: {
    prompt: "#767676",
    promptActive: "#a8a8a8",
    subtle: "#444444"
  },
  text: {
    primary: "#eeeeee",
    secondary: "#b2b2b2",
    muted: "#767676",
    subtle: "#585858",
    accent: "#ffffff",
    accentShimmer: "#d0d0d0",
    userPrompt: "#ffffff"
  },
  feedback: {
    info: "#d0d0d0",
    success: "#eeeeee",
    warning: "#d0d0d0",
    error: "#ffffff"
  },
  syntax: {
    keyword: "#ffffff",
    string: "#d0d0d0",
    comment: "#767676",
    heading: "#ffffff",
    code: "#e4e4e4",
    link: "#ffffff",
    fn: "#e4e4e4",
    type: "#d0d0d0",
    number: "#d0d0d0",
    property: "#c6c6c6",
    operator: "#9e9e9e",
    punctuation: "#767676"
  },
  selection: {
    bg: "#444444",
    fg: "#ffffff"
  }
})

/**
 * Colorblind-safe (Okabe-Ito) dark theme on pure `#000000` ground:
 * replaces red/green semantic pairs with high-contrast sky-blue vs vermilion-orange
 * so diffs, tool status, and warnings remain unambiguous under protanopia/deuteranopia.
 */
export const DARK_DALTONIZED_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#000000",
    userMessage: "#1c1f26",
    code: "#000000",
    inlineCode: "#161a24",
    input: "#000000"
  },
  border: {
    prompt: "#7a8290",
    promptActive: "#9aa4b4",
    subtle: "#343946"
  },
  text: {
    primary: "#f4f6fa",
    secondary: "#a8b0be",
    muted: "#7a8290",
    subtle: "#58606e",
    accent: "#56b4e9",
    accentShimmer: "#88d0f8",
    userPrompt: "#ffffff"
  },
  feedback: {
    info: "#56b4e9",
    success: "#009e73",
    warning: "#f0e442",
    error: "#e69f00"
  },
  syntax: {
    keyword: "#56b4e9",
    string: "#f0e442",
    comment: "#7a8290",
    heading: "#ffffff",
    code: "#e6ebf4",
    link: "#56b4e9",
    fn: "#cc79a7",
    type: "#88d0f8",
    number: "#e69f00",
    property: "#cfd7e6",
    operator: "#9aa4b4",
    punctuation: "#7a8290"
  },
  selection: {
    bg: "#004c7a",
    fg: "#ffffff"
  }
})

/**
 * Colorblind-safe (Okabe-Ito) light theme on `#fafafa` paper ground.
 */
export const LIGHT_DALTONIZED_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#fafafa",
    userMessage: "#e8ecf2",
    code: "#fafafa",
    inlineCode: "#eceff5",
    input: "#fafafa"
  },
  border: {
    prompt: "#7c8492",
    promptActive: "#48505e",
    subtle: "#c4cbd6"
  },
  text: {
    primary: "#111318",
    secondary: "#3c424e",
    muted: "#646c7a",
    subtle: "#88909e",
    accent: "#0072b2",
    accentShimmer: "#008bd9",
    userPrompt: "#000000"
  },
  feedback: {
    info: "#0072b2",
    success: "#007a5a",
    warning: "#996500",
    error: "#d55e00"
  },
  syntax: {
    keyword: "#0072b2",
    string: "#007a5a",
    comment: "#646c7a",
    heading: "#000000",
    code: "#1c2430",
    link: "#0072b2",
    fn: "#9d174d",
    type: "#0369a1",
    number: "#d55e00",
    property: "#334155",
    operator: "#475569",
    punctuation: "#64748b"
  },
  selection: {
    bg: "#bae6fd",
    fg: "#000000"
  }
})

/**
 * Dark ANSI-16 safe theme using strictly standard 16-color terminal hex coordinates.
 */
export const DARK_ANSI_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#000000",
    userMessage: "#000000",
    code: "#000000",
    inlineCode: "#000000",
    input: "#000000"
  },
  border: {
    prompt: "#808080",
    promptActive: "#c0c0c0",
    subtle: "#808080"
  },
  text: {
    primary: "#ffffff",
    secondary: "#c0c0c0",
    muted: "#808080",
    subtle: "#808080",
    accent: "#00ffff",
    accentShimmer: "#0000ff",
    userPrompt: "#ffffff"
  },
  feedback: {
    info: "#00ffff",
    success: "#00ff00",
    warning: "#ffff00",
    error: "#ff0000"
  },
  syntax: {
    keyword: "#00ffff",
    string: "#00ff00",
    comment: "#808080",
    heading: "#ffffff",
    code: "#c0c0c0",
    link: "#00ffff",
    fn: "#ff00ff",
    type: "#00ffff",
    number: "#ffff00",
    property: "#c0c0c0",
    operator: "#c0c0c0",
    punctuation: "#808080"
  },
  selection: {
    bg: "#000080",
    fg: "#ffffff"
  }
})

/**
 * Light ANSI-16 safe theme using strictly dark ANSI-16 hex coordinates on `#ffffff`.
 */
export const LIGHT_ANSI_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#ffffff",
    userMessage: "#c0c0c0",
    code: "#ffffff",
    inlineCode: "#c0c0c0",
    input: "#ffffff"
  },
  border: {
    prompt: "#808080",
    promptActive: "#000000",
    subtle: "#808080"
  },
  text: {
    primary: "#000000",
    secondary: "#808080",
    muted: "#808080",
    subtle: "#808080",
    accent: "#000080",
    accentShimmer: "#008080",
    userPrompt: "#000000"
  },
  feedback: {
    info: "#000080",
    success: "#008000",
    warning: "#808000",
    error: "#800000"
  },
  syntax: {
    keyword: "#000080",
    string: "#008000",
    comment: "#808080",
    heading: "#000000",
    code: "#000000",
    link: "#000080",
    fn: "#800080",
    type: "#008080",
    number: "#800000",
    property: "#000000",
    operator: "#808080",
    punctuation: "#808080"
  },
  selection: {
    bg: "#c0c0c0",
    fg: "#000000"
  }
})

export type TerminalColorDepth = "none" | "ansi16" | "ansi256" | "truecolor"

export interface ThemeSelectionColors {
  readonly selectionBg: string
  readonly selectionFg: string
}

export function getThemeSelectionColors(theme: PsionicThemeTokens): ThemeSelectionColors {
  return {
    selectionBg: theme.selection.bg,
    selectionFg: theme.selection.fg
  }
}

const ANSI_CUBE_STEPS = [0, 95, 135, 175, 215, 255] as const

const ANSI16_RGB_PALETTE: ReadonlyArray<readonly [number, number, number, string]> = [
  [0, 0, 0, "#000000"],
  [128, 0, 0, "#800000"],
  [0, 128, 0, "#008000"],
  [128, 128, 0, "#808000"],
  [0, 0, 128, "#000080"],
  [128, 0, 128, "#800080"],
  [0, 128, 128, "#008080"],
  [192, 192, 192, "#c0c0c0"],
  [128, 128, 128, "#808080"],
  [255, 0, 0, "#ff0000"],
  [0, 255, 0, "#00ff00"],
  [255, 255, 0, "#ffff00"],
  [0, 0, 255, "#0000ff"],
  [255, 0, 255, "#ff00ff"],
  [0, 255, 255, "#00ffff"],
  [255, 255, 255, "#ffffff"]
]

function parseHexRgb(hex: string): readonly [number, number, number] | undefined {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return undefined
  const value = Number.parseInt(m[1]!, 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`
}

function nearestCubeStep(channel: number): number {
  let best: number = ANSI_CUBE_STEPS[0]
  let bestDist = Math.abs(channel - best)
  for (let i = 1; i < ANSI_CUBE_STEPS.length; i += 1) {
    const candidate = ANSI_CUBE_STEPS[i]!
    const dist = Math.abs(channel - candidate)
    if (dist < bestDist) {
      bestDist = dist
      best = candidate
    }
  }
  return best
}

/**
 * Clamp a 24-bit `#rrggbb` color to the nearest canonical xterm-256 palette
 * coordinate (6×6×6 color cube + 24-step grayscale ramp, preserving `#000000`
 * and `#ffffff` verbatim).
 */
export function clampHexToAnsi256Hex(hex: string): string {
  const lower = hex.trim().toLowerCase()
  if (lower === "#000000" || lower === "#ffffff") return lower
  const rgb = parseHexRgb(lower)
  if (!rgb) return hex
  const [r, g, b] = rgb

  // Candidate 1: nearest 6x6x6 cube point
  const cr = nearestCubeStep(r)
  const cg = nearestCubeStep(g)
  const cb = nearestCubeStep(b)
  const cubeDist = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2

  // Candidate 2: nearest xterm 24-step grayscale ramp entry (8, 18, ..., 238)
  const avg = (r + g + b) / 3
  const grayIdx = Math.max(0, Math.min(23, Math.round((avg - 8) / 10)))
  const gv = 8 + grayIdx * 10
  const grayDist = (r - gv) ** 2 + (g - gv) ** 2 + (b - gv) ** 2

  if (grayDist < cubeDist) {
    return rgbToHex(gv, gv, gv)
  }
  return rgbToHex(cr, cg, cb)
}

/**
 * Clamp a 24-bit `#rrggbb` color to the nearest standard ANSI-16 hex color.
 */
export function clampHexToAnsi16Hex(hex: string): string {
  const rgb = parseHexRgb(hex)
  if (!rgb) return hex
  const [r, g, b] = rgb
  let bestHex = "#ffffff"
  let bestDist = Number.POSITIVE_INFINITY
  for (const [pr, pg, pb, pHex] of ANSI16_RGB_PALETTE) {
    const dist = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
    if (dist < bestDist) {
      bestDist = dist
      bestHex = pHex
    }
  }
  return bestHex
}

/**
 * Detect effective terminal color depth:
 * - Honors `NO_COLOR` and `TERM=dumb` -> `"none"`
 * - Clamps `TMUX` sessions to `"ansi256"` unless `PSIONIC_TMUX_TRUECOLOR=1`
 * - Boosts `TERM_PROGRAM=vscode` and known modern terminals to `"truecolor"`
 */
export function detectTerminalColorDepth(
  env: Readonly<Record<string, string | undefined>> = process.env
): TerminalColorDepth {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return "none"
  }
  const term = (env.TERM ?? "").trim().toLowerCase()
  if (term === "dumb") {
    return "none"
  }
  const inTmux = Boolean(env.TMUX && env.TMUX.trim().length > 0)
  if (inTmux) {
    const tmuxTruecolor = (env.PSIONIC_TMUX_TRUECOLOR ?? "").trim().toLowerCase()
    if (tmuxTruecolor === "1" || tmuxTruecolor === "true" || tmuxTruecolor === "yes") {
      return "truecolor"
    }
    return "ansi256"
  }
  const tp = (env.TERM_PROGRAM ?? "").trim().toLowerCase()
  if (tp === "vscode") {
    return "truecolor"
  }
  const colorterm = (env.COLORTERM ?? "").trim().toLowerCase()
  if (colorterm === "truecolor" || colorterm === "24bit") {
    return "truecolor"
  }
  if (
    env.KITTY_WINDOW_ID ||
    env.GHOSTTY_RESOURCES_DIR ||
    env.WT_SESSION ||
    tp === "ghostty" ||
    tp === "iterm.app" ||
    tp === "iterm2" ||
    tp === "wezterm" ||
    tp === "alacritty" ||
    tp === "kitty" ||
    tp === "warpterminal" ||
    tp === "hyper" ||
    tp === "rio" ||
    tp === "tabby" ||
    tp === "zed"
  ) {
    return "truecolor"
  }
  if (term.includes("256color") || term.includes("direct")) {
    return "ansi256"
  }
  if (term.length > 0 && (term === "ansi" || term === "vt100" || term === "xterm" || term === "linux")) {
    return "ansi16"
  }
  return "truecolor"
}

function mapThemeColors(
  theme: PsionicThemeTokens,
  fn: (hex: string) => string
): PsionicThemeTokens {
  return Schema.decodeSync(PsionicThemeTokens)({
    surface: {
      ground: fn(theme.surface.ground),
      userMessage: fn(theme.surface.userMessage),
      code: fn(theme.surface.code),
      inlineCode: fn(theme.surface.inlineCode),
      input: fn(theme.surface.input)
    },
    border: {
      prompt: fn(theme.border.prompt),
      promptActive: fn(theme.border.promptActive),
      subtle: fn(theme.border.subtle)
    },
    text: {
      primary: fn(theme.text.primary),
      secondary: fn(theme.text.secondary),
      muted: fn(theme.text.muted),
      subtle: fn(theme.text.subtle),
      accent: fn(theme.text.accent),
      accentShimmer: fn(theme.text.accentShimmer),
      userPrompt: fn(theme.text.userPrompt)
    },
    feedback: {
      info: fn(theme.feedback.info),
      success: fn(theme.feedback.success),
      warning: fn(theme.feedback.warning),
      error: fn(theme.feedback.error)
    },
    syntax: {
      keyword: fn(theme.syntax.keyword),
      string: fn(theme.syntax.string),
      comment: fn(theme.syntax.comment),
      heading: fn(theme.syntax.heading),
      code: fn(theme.syntax.code),
      link: fn(theme.syntax.link),
      fn: fn(theme.syntax.fn),
      type: fn(theme.syntax.type),
      number: fn(theme.syntax.number),
      property: fn(theme.syntax.property),
      operator: fn(theme.syntax.operator),
      punctuation: fn(theme.syntax.punctuation)
    },
    selection: {
      bg: fn(theme.selection.bg),
      fg: fn(theme.selection.fg)
    }
  })
}

export function clampThemeToColorDepth(
  theme: PsionicThemeTokens,
  depth: TerminalColorDepth
): PsionicThemeTokens {
  if (depth === "truecolor") return theme
  if (depth === "none") return MONO_PSIONIC_THEME
  if (depth === "ansi256") return mapThemeColors(theme, clampHexToAnsi256Hex)
  return mapThemeColors(theme, clampHexToAnsi16Hex)
}

/**
 * Parse an OSC 11 terminal background color response (`rgb:RRRR/GGGG/BBBB` or
 * `#rrggbb`) and return its BT.709 relative luminance in `[0, 1]`.
 */
export function parseOsc11BackgroundLuminance(response: string): number | undefined {
  const rgbMatch = /rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/.exec(response)
  if (rgbMatch) {
    const norm = (hex: string): number => {
      const max = (1 << (hex.length * 4)) - 1
      return max > 0 ? Number.parseInt(hex, 16) / max : 0
    }
    const r = norm(rgbMatch[1]!)
    const g = norm(rgbMatch[2]!)
    const b = norm(rgbMatch[3]!)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const hexMatch = /#([0-9a-fA-F]{6})/.exec(response)
  if (hexMatch) {
    const rgb = parseHexRgb(`#${hexMatch[1]!}`)
    if (!rgb) return undefined
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255
  }
  return undefined
}

export function detectColorSchemeFromOsc11(response: string): "dark" | "light" | undefined {
  const luma = parseOsc11BackgroundLuminance(response)
  if (luma === undefined) return undefined
  return luma > 0.5 ? "light" : "dark"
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
  /** Optional OSC 11 terminal background response (`rgb:RRRR/GGGG/BBBB`). Takes precedence over OS theme. */
  readonly osc11Response?: string | undefined
}

function defaultProbeMacOsDark(): boolean | undefined {
  try {
    const out = execFileSync("defaults", ["read", "-g", "AppleInterfaceStyle"], {
      encoding: "utf8",
      timeout: 500,
      stdio: ["ignore", "pipe", "ignore"]
    })
    return out.trim().toLowerCase() === "dark"
  } catch {
    // macOS exits non-zero when AppleInterfaceStyle is absent (Light mode)
    return false
  }
}

/**
 * Detect OS / terminal dark vs light appearance cleanly without blocking.
 * Checks OSC 11 terminal background response first (when provided), then `COLORFGBG`,
 * then macOS `AppleInterfaceStyle`, defaulting to `"dark"`.
 */
export function detectOsColorScheme(options: DetectOsColorSchemeOptions = {}): "dark" | "light" {
  if (options.osc11Response) {
    const oscScheme = detectColorSchemeFromOsc11(options.osc11Response)
    if (oscScheme !== undefined) return oscScheme
  }
  const env = options.env ?? process.env
  const colorFgBg = (env.COLORFGBG ?? "").trim()
  if (colorFgBg.length > 0) {
    const parts = colorFgBg.split(";").map((p) => Number.parseInt(p.trim(), 10))
    const bg = parts[parts.length - 1]
    if (bg !== undefined && Number.isFinite(bg)) {
      // Standard xterm 16-color palette: 0-6 and 8 are dark backgrounds; 7 and 9-15 are light
      return bg === 7 || (bg >= 9 && bg <= 15) ? "light" : "dark"
    }
  }
  const platform = options.platform ?? process.platform
  if (platform === "darwin") {
    const isDark = (options.probeMacOsDark ?? defaultProbeMacOsDark)()
    if (isDark !== undefined) {
      return isDark ? "dark" : "light"
    }
  }
  return "dark"
}

export function resolveThemePreset(
  explicit?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  detectOptions?: DetectOsColorSchemeOptions
): ResolvedThemePreset {
  const depth = detectTerminalColorDepth(env)
  const clampForEnv = (tokens: PsionicThemeTokens, name: ThemePresetName): PsionicThemeTokens => {
    if (name === "none" || name === "dark-ansi" || name === "light-ansi") {
      return tokens
    }
    return depth === "ansi256" ? clampThemeToColorDepth(tokens, "ansi256") : tokens
  }

  const raw = (explicit ?? env.PSIONIC_THEME ?? env.CODER_THEME ?? "").trim().toLowerCase()
  if (raw === "light") {
    return { name: "light", tokens: clampForEnv(LIGHT_PSIONIC_THEME, "light"), requested: "light", colorDepth: depth }
  }
  if (raw === "none" || raw === "mono") {
    return { name: "none", tokens: MONO_PSIONIC_THEME, requested: "none", colorDepth: depth }
  }
  if (raw === "dark") {
    return { name: "dark", tokens: clampForEnv(PSIONIC_DARK_THEME, "dark"), requested: "dark", colorDepth: depth }
  }
  if (raw === "dark-daltonized") {
    return {
      name: "dark-daltonized",
      tokens: clampForEnv(DARK_DALTONIZED_PSIONIC_THEME, "dark-daltonized"),
      requested: "dark-daltonized",
      colorDepth: depth
    }
  }
  if (raw === "light-daltonized") {
    return {
      name: "light-daltonized",
      tokens: clampForEnv(LIGHT_DALTONIZED_PSIONIC_THEME, "light-daltonized"),
      requested: "light-daltonized",
      colorDepth: depth
    }
  }
  if (raw === "dark-ansi") {
    return { name: "dark-ansi", tokens: DARK_ANSI_PSIONIC_THEME, requested: "dark-ansi", colorDepth: depth }
  }
  if (raw === "light-ansi") {
    return { name: "light-ansi", tokens: LIGHT_ANSI_PSIONIC_THEME, requested: "light-ansi", colorDepth: depth }
  }
  if (raw === "auto") {
    const scheme = detectOsColorScheme({ env, ...detectOptions })
    return scheme === "light"
      ? { name: "light", tokens: clampForEnv(LIGHT_PSIONIC_THEME, "light"), requested: "auto", colorDepth: depth }
      : { name: "dark", tokens: clampForEnv(PSIONIC_DARK_THEME, "dark"), requested: "auto", colorDepth: depth }
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return { name: "none", tokens: MONO_PSIONIC_THEME, requested: "none", colorDepth: depth }
  }
  return { name: "dark", tokens: clampForEnv(PSIONIC_DARK_THEME, "dark"), requested: "dark", colorDepth: depth }
}

export function createPsionicSyntaxStyle(
  owner: NativeResourceOwner,
  theme: PsionicThemeTokens = PSIONIC_DARK_THEME
): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      default: { fg: theme.text.primary },
      // Markdown scopes
      "markup.heading": { fg: theme.syntax.heading, bold: true },
      "markup.heading.1": { fg: theme.syntax.heading, bold: true },
      "markup.heading.2": { fg: theme.syntax.heading, bold: true },
      "markup.heading.3": { fg: theme.syntax.keyword, bold: true },
      "markup.heading.4": { fg: theme.text.primary, bold: true },
      "markup.heading.5": { fg: theme.text.secondary, bold: true },
      "markup.heading.6": { fg: theme.text.secondary, bold: true },
      "markup.strong": { fg: theme.syntax.heading, bold: true },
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
      "markup.list": { fg: theme.text.accent },
      "markup.list.checked": { fg: theme.feedback.success },
      "markup.list.unchecked": { fg: theme.text.muted },
      "markup.quote": { fg: theme.text.secondary, italic: true },
      conceal: { fg: theme.border.subtle },

      // Tree-sitter code scopes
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
      "variable.parameter": { fg: theme.text.primary },
      "variable.member": { fg: theme.syntax.property },
      property: { fg: theme.syntax.property },
      operator: { fg: theme.syntax.operator },
      punctuation: { fg: theme.syntax.punctuation },
      "punctuation.bracket": { fg: theme.syntax.punctuation },
      "punctuation.delimiter": { fg: theme.syntax.punctuation },
      tag: { fg: theme.syntax.keyword },
      attribute: { fg: theme.syntax.type },
      module: { fg: theme.syntax.type },
      "diff.plus": { fg: theme.feedback.success },
      "diff.minus": { fg: theme.feedback.error }
    },
    owner
  )
}

/**
 * Muted Psionic Dark SyntaxStyle for model thinking traces.
 * Preserves full Markdown & code syntax highlighting (concealing raw `**`, `` ` ``, `#`)
 * while keeping thinking body prose visually quieter (`theme.text.secondary`) than
 * primary assistant replies (`theme.text.primary`).
 */
export function createPsionicThinkingSyntaxStyle(
  owner: NativeResourceOwner,
  theme: PsionicThemeTokens = PSIONIC_DARK_THEME
): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      default: { fg: theme.text.secondary },
      // Markdown scopes (muted hierarchy for reasoning traces)
      "markup.heading": { fg: theme.text.primary, bold: true },
      "markup.heading.1": { fg: theme.text.primary, bold: true },
      "markup.heading.2": { fg: theme.text.primary, bold: true },
      "markup.heading.3": { fg: theme.syntax.keyword, bold: true },
      "markup.heading.4": { fg: theme.text.secondary, bold: true },
      "markup.heading.5": { fg: theme.text.secondary, bold: true },
      "markup.heading.6": { fg: theme.text.muted, bold: true },
      "markup.strong": { fg: theme.text.primary, bold: true },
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
      "markup.list": { fg: theme.text.muted },
      "markup.list.checked": { fg: theme.feedback.success },
      "markup.list.unchecked": { fg: theme.text.muted },
      "markup.quote": { fg: theme.text.muted, italic: true },
      conceal: { fg: theme.border.subtle },

      // Tree-sitter code scopes inside reasoning code fences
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
      "variable.parameter": { fg: theme.text.secondary },
      "variable.member": { fg: theme.syntax.property },
      property: { fg: theme.syntax.property },
      operator: { fg: theme.syntax.operator },
      punctuation: { fg: theme.syntax.punctuation },
      "punctuation.bracket": { fg: theme.syntax.punctuation },
      "punctuation.delimiter": { fg: theme.syntax.punctuation },
      tag: { fg: theme.syntax.keyword },
      attribute: { fg: theme.syntax.type },
      module: { fg: theme.syntax.type },
      "diff.plus": { fg: theme.feedback.success },
      "diff.minus": { fg: theme.feedback.error }
    },
    owner
  )
}
