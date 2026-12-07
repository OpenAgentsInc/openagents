import { getUiStorage } from "./dom/storageAdapter.ts"
import { Command, Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { type ResolvedUiTheme, UiColorThemeId, UiThemeMode } from "./types.ts"

export type UiTheme = UiThemeMode

const THEME_STORAGE_KEY = "oa.theme.mode.v1"
export const COLOR_THEME_STORAGE_KEY = "oa.color.theme.v1"

/**
 * Darklit is the only OpenAgents theme. There is no light mode, no "system"
 * mode and no theme picker (docs/design/DESIGN-SYSTEM.md §2.5).
 */
export const DEFAULT_COLOR_THEME_ID: UiColorThemeId = "darklit"

/**
 * The Darklit token values, as plain data. `packages/ui/styles/variables-semantic.css`
 * declares the same values as `--oa-*` CSS variables, and
 * `tests/darklit-tokens.test.ts` keeps the two in step with
 * `docs/design/tokens.limit.css`. Native shells (Electron, iOS, Android) and
 * self-contained HTML documents read colours from here. Never type them by hand.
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
  ease: "cubic-bezier(0.22, 1, 0.36, 1)",
  durFastMs: 140,
  durBaseMs: 220,
  durRingMs: 1100,
  fontSans:
    '"Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontMono: '"JetBrains Mono", "Commit Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  fontFeatureSettings: '"cv02" 1, "cv03" 1, "cv04" 1, "cv11" 1'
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
  description: "Inter on black.",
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
    syntax1: "#e6b673",
    syntax2: "#7aa2c4",
    syntax3: "#a9c4dc",
    syntax4: "#f0857b",
    diffAddedBg: "#4ade8024",
    diffAddedFg: DARKLIT_TOKENS.semOk,
    diffRemovedBg: "#f0645824",
    diffRemovedFg: DARKLIT_TOKENS.semAlert
  }
}

/** The theme list has one entry. It stays a list so existing callers keep working. */
export const UI_COLOR_THEMES: ReadonlyArray<UiColorThemeSpec> = [DARKLIT_THEME]

export const isUiColorThemeId = (raw: unknown): raw is UiColorThemeId => raw === "darklit"

/**
 * Every value resolves to Darklit, including the ids of retired themes
 * (`institute-noir`, `light`, `dark-midnight`, ...) that may still be stored.
 */
export const normalizeColorThemeId = (_raw?: unknown): UiColorThemeId => DEFAULT_COLOR_THEME_ID

export const getColorThemeSpec = (_themeId?: unknown): UiColorThemeSpec => DARKLIT_THEME

/** Darklit is dark. `light` and `system` are retired and resolve to dark. */
export const resolveTheme = (_theme?: unknown): ResolvedUiTheme => "dark"

/** Any stored mode, including the retired `light` and `system`, reads back as `dark`. */
export const readStoredThemeMode = (): UiTheme | null => {
  if (typeof window === "undefined") return null
  try {
    return getUiStorage()?.getItem(THEME_STORAGE_KEY) == null ? null : "dark"
  } catch {
    // ignore storage access errors
  }
  return null
}

/** Any stored theme id, including a retired one, reads back as Darklit. */
export const readStoredColorTheme = (): UiColorThemeId | null => {
  if (typeof window === "undefined") return null
  try {
    const storage = getUiStorage()
    if (storage?.getItem(COLOR_THEME_STORAGE_KEY) != null) return DEFAULT_COLOR_THEME_ID
    if (storage?.getItem(THEME_STORAGE_KEY) != null) return DEFAULT_COLOR_THEME_ID
  } catch {
    // ignore storage access errors
  }
  return null
}

export const getActiveColorTheme = (): UiColorThemeId => DEFAULT_COLOR_THEME_ID

export const getTheme = (): UiTheme => "dark"

const syncDocumentThemeMeta = (): void => {
  if (typeof document === "undefined") return
  document
    .querySelector?.('meta[name="theme-color"]')
    ?.setAttribute("content", DARKLIT_THEME.windowBackgroundHex)
  document.querySelector?.('meta[name="color-scheme"]')?.setAttribute("content", "dark")
}

const applyDarklitToDocument = (): void => {
  if (typeof document === "undefined" || !document.documentElement) return
  const root = document.documentElement
  root.setAttribute("data-theme", "dark")
  root.setAttribute("data-theme-mode", "dark")
  root.setAttribute("data-color-theme", DARKLIT_THEME.id)
  root.style.colorScheme = "dark"
  syncDocumentThemeMeta()
}

/**
 * Applies Darklit to the document. The argument is accepted for callers that
 * still pass a stored id; whatever it is, the result is Darklit. With `persist`
 * the stored preference is rewritten to `darklit`, which migrates old values.
 */
export const applyColorTheme = (
  _themeId?: unknown,
  options?: { readonly persist?: boolean | undefined }
): UiColorThemeSpec => {
  const spec = DARKLIT_THEME
  const persist = options?.persist !== false
  applyDarklitToDocument()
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
  return spec
}

/** Applies Darklit. `light` and `system` are retired, so the mode is always stored as `dark`. */
export const applyTheme = (_theme?: unknown): void => {
  if (typeof document === "undefined") return
  applyDarklitToDocument()
  if (typeof window !== "undefined") {
    try {
      getUiStorage()?.setItem(THEME_STORAGE_KEY, "dark")
      getUiStorage()?.setItem(COLOR_THEME_STORAGE_KEY, DARKLIT_THEME.id)
    } catch {
      // ignore storage quota / privacy errors
    }
  }
}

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

export interface ThemeToggleOptions<Msg> {
  readonly theme: UiTheme
  readonly onToggle: Msg
  readonly size?: "2xs" | "xs" | "sm" | "md" | undefined
  readonly showLabel?: boolean | undefined
  readonly testId?: string | undefined
}

/**
 * Retired. Darklit is the only theme, so there is nothing to toggle and this
 * renders nothing. It stays exported until its call sites are removed.
 */
export const ThemeToggle = <Msg>(_h: Html.H<Msg>, _options: ThemeToggleOptions<Msg>): null => null

export const ThemeProvider = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly theme: UiTheme
    readonly className?: string | undefined
  }
) => {
  const el = h.div
    .class(options.className ? `oa-surface ${options.className}` : "oa-surface")
    .attr("data-theme", "dark")
    .attr("data-theme-mode", "dark")
  return el
}

export interface AppearanceThemeSectionOptions<Msg> {
  readonly selectedTheme: UiColorThemeId
  readonly previewTheme: UiColorThemeId | null
  readonly pinnedPreview?: boolean | undefined
  readonly onSelectTheme: (themeId: UiColorThemeId) => Msg
  readonly onHoverPreviewTheme: (themeId: UiColorThemeId | null) => Msg
  readonly onTogglePinPreviewTheme: (themeId: UiColorThemeId) => Msg
  readonly onClearPreview: () => Msg
  readonly testId?: string | undefined
}

/**
 * Retired. Darklit is the only theme, so Settings has no theme picker and this
 * renders nothing. It stays exported until its call sites are removed.
 */
export const AppearanceThemeSection = <Msg>(
  _h: Html.H<Msg>,
  _options: AppearanceThemeSectionOptions<Msg>
): null => null
