import { getUiStorage } from "./dom/storageAdapter.ts"
import { Command, Component, Subscription } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { type ResolvedUiTheme, UiColorThemeId, UiThemeMode } from "./types.ts"

export type UiTheme = UiThemeMode

const THEME_STORAGE_KEY = "oa.theme.mode.v1"
export const COLOR_THEME_STORAGE_KEY = "oa.color.theme.v1"
export const COLOR_THEME_CHANGE_EVENT = "oa:color-theme-change"

export const DEFAULT_COLOR_THEME_ID: UiColorThemeId = "darklit"

/**
 * The Darklit token values, as plain data. `packages/ui/styles/variables-semantic.css`
 * declares the same values as `--oa-*` CSS variables, and
 * `tests/darklit-tokens.test.ts` keeps the two in step with
 * `docs/design/tokens.limit.css`. Native shells (Electron, iOS, Android) and
 * self-contained HTML documents read colors from here. Never type them by hand.
 */
export const DARKLIT_TOKENS = {
  void: "#000000",
  surface0: "#09090b",
  surface1: "#0e0e11",
  surface2: "#141418",
  surface3: "#1c1c21",
  hairlineSubtle: "rgba(255, 255, 255, 0.05)",
  hairline: "rgba(255, 255, 255, 0.08)",
  hairlineStrong: "rgba(255, 255, 255, 0.16)",
  inkPrimary: "#f5f5f7",
  inkBody: "#a1a1a6",
  /** Raised from the reference `#6e6e73` so muted text passes WCAG AA on `#000000`. */
  inkMuted: "#78787e",
  inkFaint: "#48484d",
  inkInverse: "#09090b",
  semOk: "#4ade80",
  semAlert: "#f06458",
  semInfo: "#7aa2c4",
  semWarn: "#f59e0b",
  synKeyword: "#c4a7e7",
  synString: "#86d4a4",
  synNumber: "#e6b673",
  synType: "#7aa2c4",
  synFn: "#a9c4dc",
  synProperty: "#d4d4dc",
  synVariable: "#f0857b",
  synOperator: "#8e8e98",
  synComment: "#78787e",
  ease: "cubic-bezier(0.22, 1, 0.36, 1)",
  durFastMs: 140,
  durBaseMs: 220,
  durRingMs: 1100,
  fontSans: '"Psionic Sans", sans-serif',
  fontMono: '"Psionic Mono", monospace',
  fontAccent: '"Psionic Sans", sans-serif',
  fontFeatureSettings: '"kern" 1'
} as const

/**
 * Arcade HUD token values ported from `OpenAgentsInc/arcade/app/theme/colors.ts`.
 * Uses `Psionic Sans` for all chrome, `Psionic Mono` strictly for code/terminals,
 * and self-hosted `Protomolecule` exclusively for occasional display/wordmark accents.
 */
export const ARCADE_TOKENS = {
  void: "#030303",
  black: "#000000",
  surface0: "#07141a",
  surface1: "#0a2029",
  surface2: "#0e2c38",
  surface3: "#164e63",
  hairlineSubtle: "rgba(69, 210, 255, 0.11)",
  hairline: "#164e63",
  hairlineStrong: "#5bc6e0",
  inkPrimary: "#f4f2f1",
  inkWhite: "#ffffff",
  inkBody: "#d7cec9",
  /** `neutral500` (`#978f8a`, 6.5:1 contrast on `#030303`) passes WCAG AA. */
  inkMuted: "#978f8a",
  inkGray: "#7b7c7f",
  inkFaint: "#564e4a",
  inkInverse: "#030303",
  semOk: "#22d3ee",
  semAlert: "#f06458",
  semInfo: "#5bc6e0",
  semWarn: "#ffbb50",
  tint: "#5bc6e0",
  cyan100: "#cffafe",
  cyan200: "#a5f3fc",
  cyan300: "#67e8f9",
  cyan400: "#22d3ee",
  cyan500: "#06b6d4",
  cyan600: "#0891b2",
  cyan700: "#0e7490",
  cyan800: "#155e75",
  cyan900: "#164e63",
  cyan950: "#083344",
  terracotta: "#c76542",
  amber: "#ffbb50",
  angry100: "#f2d6cd",
  angry500: "#c03403",
  neutral800: "#191015",
  neutral700: "#3c3836",
  secondary500: "#41476e",
  overlay20: "rgba(69, 210, 255, 0.11)",
  overlay50: "rgba(69, 210, 255, 0.05)",
  overlay75: "rgba(0, 0, 0, 0.75)",
  spotlightCore: "rgba(0, 42, 59, 0.7)",
  conicCyan: "#00ffff",
  conicAqua: "rgb(0, 248, 248)",
  typingCursor: "#8ea960",
  faerieBubble: "#1c1c1d",
  popupBg: "rgba(255, 255, 255, 0.78)",
  popupFg: "#030303",
  sendBg: "#0891b2",
  sendFg: "#cffafe",
  btnHudBg: "rgba(0, 0, 0, 0.5)",
  donutSwipe: "rgba(255, 255, 255, 0.5)",
  synKeyword: "#67e8f9",
  synString: "#86d4a4",
  synNumber: "#ffbb50",
  synType: "#22d3ee",
  synFn: "#5bc6e0",
  synProperty: "#f4f2f1",
  synVariable: "#c76542",
  synOperator: "#978f8a",
  synComment: "#7b7c7f",
  ease: "cubic-bezier(0.22, 1, 0.36, 1)",
  durFastMs: 140,
  durBaseMs: 220,
  durQuickMs: 300,
  durRingMs: 1100,
  fontSans: '"Psionic Sans", sans-serif',
  fontMono: '"Psionic Mono", monospace',
  fontAccent: '"Protomolecule", "Psionic Sans", sans-serif',
  fontFeatureSettings: '"kern" 1'
} as const

/**
 * Psionic theme tokens: a refined cross between Darklit grayscale (80%+)
 * and surgical Arcade ice-cyan HUD geometry.
 * Uses `Psionic Sans` for chrome/prose, `Psionic Mono` for code/diffs,
 * and self-hosted `Protomolecule` strictly for `--oa-font-accent` wordmarks.
 */
export const PSIONIC_TOKENS = {
  void: "#000000",
  black: "#000000",
  surface0: "#050506",
  surface1: "#0a0a0c",
  surface2: "#101013",
  surface3: "#17171b",
  hairlineSubtle: "rgba(255, 255, 255, 0.05)",
  hairline: "rgba(255, 255, 255, 0.09)",
  hairlineStrong: "rgba(255, 255, 255, 0.16)",
  inkPrimary: "#f5f5f7",
  inkWhite: "#f5f5f7",
  inkBody: "#a3a3ab",
  inkMuted: "#76767e",
  inkFaint: "#494951",
  inkInverse: "#060607",
  semOk: "#4ade80",
  semAlert: "#f06458",
  semInfo: "#6bc3d8",
  semWarn: "#e5a94c",
  tint: "#6bc3d8",
  border: "rgba(107, 195, 216, 0.24)",
  corner: "#6bc3d8",
  separator: "rgba(255, 255, 255, 0.08)",
  wash: "rgba(255, 255, 255, 0.03)",
  washSubtle: "rgba(255, 255, 255, 0.02)",
  chipBg: "#111316",
  spotlightCore: "#000000",
  conicStart: "#6bc3d8",
  conicMid: "rgba(107, 195, 216, 0.26)",
  accentWarm: "#e5a94c",
  terracotta: "#f06458",
  cursor: "#6bc3d8",
  faerieBubble: "#101013",
  popupBg: "rgba(16, 16, 19, 0.96)",
  popupFg: "#f5f5f7",
  popupHover: "rgba(107, 195, 216, 0.10)",
  popupSep: "rgba(255, 255, 255, 0.08)",
  sendBg: "#0d1a1f",
  sendFg: "#9fdbed",
  btnHudBg: "rgba(10, 10, 12, 0.92)",
  donutSwipe: "rgba(255, 255, 255, 0.45)",
  synKeyword: "#c4a7e7",
  synString: "#86d4a4",
  synNumber: "#e8b054",
  synType: "#72cfe4",
  synFn: "#a8d5e5",
  synProperty: "#e4e4e9",
  synVariable: "#f0857b",
  synOperator: "#8e8e98",
  synComment: "#7d7d85",
  ease: "cubic-bezier(0.22, 1, 0.36, 1)",
  durFastMs: 140,
  durBaseMs: 220,
  durQuickMs: 300,
  durRingMs: 1100,
  fontSans: '"Psionic Sans", sans-serif',
  fontMono: '"Psionic Mono", monospace',
  fontAccent: '"Protomolecule", "Psionic Sans", sans-serif',
  fontFeatureSettings: '"kern" 1'
} as const

export interface UiColorThemeSwatch {
  readonly canvasBg: string
  readonly sidebarBg: string
  readonly fg: string
  readonly mutedFg: string
  readonly border: string
  readonly accentBg: string
  readonly accentFg: string
  readonly syntax1: string
  readonly syntax2: string
  readonly syntax3: string
  readonly syntax4: string
  readonly diffAddedBg: string
  readonly diffAddedFg: string
  readonly diffRemovedBg: string
  readonly diffRemovedFg: string
}

export interface UiColorThemeSpec {
  readonly id: UiColorThemeId
  readonly label: string
  readonly polarity: ResolvedUiTheme
  readonly description: string
  readonly windowBackgroundHex: string
  readonly windowSymbolHex: string
  readonly swatch: UiColorThemeSwatch
}

export const DARKLIT_THEME: UiColorThemeSpec = {
  id: "darklit",
  label: "Darklit",
  polarity: "dark",
  description: "Psionic Sans on black.",
  windowBackgroundHex: DARKLIT_TOKENS.void,
  windowSymbolHex: DARKLIT_TOKENS.inkPrimary,
  swatch: {
    canvasBg: DARKLIT_TOKENS.void,
    sidebarBg: DARKLIT_TOKENS.surface0,
    fg: DARKLIT_TOKENS.inkPrimary,
    mutedFg: DARKLIT_TOKENS.inkMuted,
    border: DARKLIT_TOKENS.hairline,
    accentBg: DARKLIT_TOKENS.inkPrimary,
    accentFg: DARKLIT_TOKENS.inkInverse,
    syntax1: DARKLIT_TOKENS.synNumber,
    syntax2: DARKLIT_TOKENS.synType,
    syntax3: DARKLIT_TOKENS.synFn,
    syntax4: DARKLIT_TOKENS.synVariable,
    diffAddedBg: "#4ade8024",
    diffAddedFg: DARKLIT_TOKENS.semOk,
    diffRemovedBg: "#f0645824",
    diffRemovedFg: DARKLIT_TOKENS.semAlert
  }
}

export const ARCADE_THEME: UiColorThemeSpec = {
  id: "arcade",
  label: "Arcade",
  polarity: "dark",
  description: "Cyan HUD on black.",
  windowBackgroundHex: ARCADE_TOKENS.void,
  windowSymbolHex: ARCADE_TOKENS.inkPrimary,
  swatch: {
    canvasBg: ARCADE_TOKENS.void,
    sidebarBg: ARCADE_TOKENS.surface0,
    fg: ARCADE_TOKENS.inkPrimary,
    mutedFg: ARCADE_TOKENS.inkMuted,
    border: ARCADE_TOKENS.hairline,
    accentBg: ARCADE_TOKENS.tint,
    accentFg: ARCADE_TOKENS.inkInverse,
    syntax1: ARCADE_TOKENS.synNumber,
    syntax2: ARCADE_TOKENS.synType,
    syntax3: ARCADE_TOKENS.synFn,
    syntax4: ARCADE_TOKENS.synVariable,
    diffAddedBg: "#22d3ee24",
    diffAddedFg: ARCADE_TOKENS.semOk,
    diffRemovedBg: "#f0645824",
    diffRemovedFg: ARCADE_TOKENS.semAlert
  }
}

export const PSIONIC_THEME: UiColorThemeSpec = {
  id: "psionic",
  label: "Psionic",
  polarity: "dark",
  description: "Darklit graphite with ice-cyan HUD geometry.",
  windowBackgroundHex: PSIONIC_TOKENS.void,
  windowSymbolHex: PSIONIC_TOKENS.inkPrimary,
  swatch: {
    canvasBg: PSIONIC_TOKENS.void,
    sidebarBg: PSIONIC_TOKENS.surface0,
    fg: PSIONIC_TOKENS.inkPrimary,
    mutedFg: PSIONIC_TOKENS.inkMuted,
    border: PSIONIC_TOKENS.hairline,
    accentBg: PSIONIC_TOKENS.tint,
    accentFg: PSIONIC_TOKENS.inkInverse,
    syntax1: PSIONIC_TOKENS.synNumber,
    syntax2: PSIONIC_TOKENS.synType,
    syntax3: PSIONIC_TOKENS.synFn,
    syntax4: PSIONIC_TOKENS.synVariable,
    diffAddedBg: "#4ade8024",
    diffAddedFg: PSIONIC_TOKENS.semOk,
    diffRemovedBg: "#f0645824",
    diffRemovedFg: PSIONIC_TOKENS.semAlert
  }
}

export const UI_COLOR_THEMES: ReadonlyArray<UiColorThemeSpec> = [
  DARKLIT_THEME,
  ARCADE_THEME,
  PSIONIC_THEME
]

export const isUiColorThemeId = (raw: unknown): raw is UiColorThemeId =>
  raw === "darklit" || raw === "arcade" || raw === "psionic"

/**
 * Valid theme ids (`darklit`, `arcade`, and `psionic`) stay intact; retired or
 * unknown values (`institute-noir`, `light`, `dark-midnight`, `system`, ...)
 * normalize safely to `darklit` without throwing.
 */
export const normalizeColorThemeId = (raw?: unknown): UiColorThemeId =>
  raw === "arcade" ? "arcade" : raw === "psionic" ? "psionic" : DEFAULT_COLOR_THEME_ID

export const getColorThemeSpec = (themeId?: unknown): UiColorThemeSpec => {
  const id = normalizeColorThemeId(themeId)
  if (id === "arcade") return ARCADE_THEME
  if (id === "psionic") return PSIONIC_THEME
  return DARKLIT_THEME
}

/** All supported themes (Darklit, Arcade, Psionic) are dark. `light` and `system` resolve to dark. */
export const resolveTheme = (_theme?: unknown): ResolvedUiTheme => "dark"

/** Any stored mode, including retired `light` and `system`, reads back as `dark`. */
export const readStoredThemeMode = (): UiTheme | null => {
  if (typeof window === "undefined") return null
  try {
    return getUiStorage()?.getItem(THEME_STORAGE_KEY) == null ? null : "dark"
  } catch {
    // ignore storage access errors
  }
  return null
}

/** Reads stored color theme (`darklit` or `arcade`), normalizing retired ids to `darklit`. */
export const readStoredColorTheme = (): UiColorThemeId | null => {
  if (typeof window === "undefined") return null
  try {
    const storage = getUiStorage()
    const rawColor = storage?.getItem(COLOR_THEME_STORAGE_KEY)
    if (rawColor != null) return normalizeColorThemeId(rawColor)
    if (storage?.getItem(THEME_STORAGE_KEY) != null) return DEFAULT_COLOR_THEME_ID
  } catch {
    // ignore storage access errors
  }
  return null
}

export const getActiveColorTheme = (): UiColorThemeId => {
  if (typeof document !== "undefined" && document.documentElement) {
    const attr = document.documentElement.getAttribute("data-color-theme")
    if (isUiColorThemeId(attr)) return attr
  }
  return readStoredColorTheme() ?? DEFAULT_COLOR_THEME_ID
}

export const getTheme = (): UiTheme => "dark"

const syncDocumentThemeMeta = (spec: UiColorThemeSpec): void => {
  if (typeof document === "undefined") return
  document
    .querySelector?.('meta[name="theme-color"]')
    ?.setAttribute("content", spec.windowBackgroundHex)
  document.querySelector?.('meta[name="color-scheme"]')?.setAttribute("content", "dark")
}

const applySpecToDocument = (spec: UiColorThemeSpec): void => {
  if (typeof document === "undefined" || !document.documentElement) return
  const root = document.documentElement
  root.setAttribute("data-theme", "dark")
  root.setAttribute("data-theme-mode", "dark")
  root.setAttribute("data-color-theme", spec.id)
  root.style.colorScheme = "dark"
  syncDocumentThemeMeta(spec)
}

const dispatchColorThemeChangeEvent = (spec: UiColorThemeSpec): void => {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return
  try {
    if (typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent(COLOR_THEME_CHANGE_EVENT, { detail: spec }))
    }
  } catch {
    // ignore environments without CustomEvent dispatch support
  }
}

/**
 * Applies `darklit` or `arcade` to the document (normalizing retired ids to
 * `darklit`), updates `<meta name="theme-color">`, persists to storage when
 * `persist !== false`, notifies Desktop window chrome, and dispatches
 * `oa:color-theme-change` for live Effect `Mount` animations.
 */
export const applyColorTheme = (
  themeId?: unknown,
  options?: { readonly persist?: boolean | undefined }
): UiColorThemeSpec => {
  const spec = getColorThemeSpec(themeId)
  const persist = options?.persist !== false
  applySpecToDocument(spec)
  if (persist && typeof window !== "undefined") {
    try {
      getUiStorage()?.setItem(COLOR_THEME_STORAGE_KEY, spec.id)
      getUiStorage()?.setItem(THEME_STORAGE_KEY, spec.polarity)
    } catch {
      // ignore storage quota / privacy errors
    }
    try {
      const desktopBridge = (
        window as unknown as {
          readonly OpenAgentsDesktop?: {
            readonly theme?: {
              readonly reportThemeChange?: (theme: {
                readonly id: string
                readonly isDark: boolean
                readonly backgroundColor: string
                readonly symbolColor: string
              }) => void
            }
          }
        }
      ).OpenAgentsDesktop
      desktopBridge?.theme?.reportThemeChange?.({
        id: spec.id,
        isDark: true,
        backgroundColor: spec.windowBackgroundHex,
        symbolColor: spec.windowSymbolHex
      })
    } catch {
      // ignore desktop bridge errors
    }
  }
  dispatchColorThemeChangeEvent(spec)
  return spec
}

/** Applies dark polarity while preserving `arcade` if passed or active, migrating retired modes to `dark`. */
export const applyTheme = (theme?: unknown): void => {
  if (typeof document === "undefined") return
  const colorId = isUiColorThemeId(theme) ? theme : getActiveColorTheme()
  const spec = getColorThemeSpec(colorId)
  applySpecToDocument(spec)
  if (typeof window !== "undefined") {
    try {
      getUiStorage()?.setItem(THEME_STORAGE_KEY, "dark")
      getUiStorage()?.setItem(COLOR_THEME_STORAGE_KEY, spec.id)
    } catch {
      // ignore storage quota / privacy errors
    }
  }
  dispatchColorThemeChangeEvent(spec)
}

/**
 * Imperative DOM listener helper for Canvas2D / SVG `Mount` animations that
 * re-read CSS variables on live theme switches.
 */
export const subscribeColorThemeChanges = (
  listener: (spec: UiColorThemeSpec) => void
): (() => void) => {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {}
  }
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<UiColorThemeSpec | undefined>).detail
    listener(detail ?? getColorThemeSpec(getActiveColorTheme()))
  }
  window.addEventListener(COLOR_THEME_CHANGE_EVENT, handler)
  return () => {
    window.removeEventListener(COLOR_THEME_CHANGE_EVENT, handler)
  }
}

/**
 * Effect UI `Subscription` emitting whenever `applyColorTheme` switches between
 * `darklit` and `arcade`.
 */
export const ColorThemeSubscription = <Msg>(
  onChange: (spec: UiColorThemeSpec) => Msg
) =>
  Subscription.make(
    "ui/ColorThemeSubscription",
    Stream.callback<Msg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          subscribeColorThemeChanges((spec) => {
            Queue.offerUnsafe(queue, onChange(spec))
          })
        ),
        (unsubscribe) => Effect.sync(unsubscribe)
      )
    )
  )

export const ApplyThemeCommand = Command.make(
  "ui/ApplyTheme",
  { args: { theme: UiThemeMode }, mode: "switch" },
  ({ theme }) =>
    Effect.sync(() => {
      applyTheme(theme)
      return Component.noop
    })
)

export const ApplyColorThemeCommand = Command.make(
  "ui/ApplyColorTheme",
  {
    args: {
      themeId: UiColorThemeId,
      persist: Schema.Boolean
    },
    mode: "switch"
  },
  ({ themeId, persist }) =>
    Effect.sync(() => {
      applyColorTheme(themeId, { persist })
      return Component.noop
    })
)

export const ThemeProvider = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly theme: UiTheme
    readonly colorTheme?: UiColorThemeId | undefined
    readonly className?: string | undefined
  }
) => {
  const colorTheme = options.colorTheme ? normalizeColorThemeId(options.colorTheme) : undefined
  let el = h.div
    .class(options.className ? `oa-surface ${options.className}` : "oa-surface")
    .attr("data-theme", "dark")
    .attr("data-theme-mode", "dark")
  if (colorTheme !== undefined) {
    el = el.attr("data-color-theme", colorTheme)
  }
  return el
}
