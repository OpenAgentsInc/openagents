import { getUiStorage } from "./dom/storageAdapter.ts"
import { applyLchThemeToDocument } from "./tokens/lchTheme.ts"
import { Command, Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { type ResolvedUiTheme, UiColorThemeId, UiThemeMode } from "./types.ts"

export type UiTheme = UiThemeMode

const THEME_STORAGE_KEY = "oa.theme.mode.v1"
export const COLOR_THEME_STORAGE_KEY = "oa.color.theme.v1"
export const DEFAULT_COLOR_THEME_ID: UiColorThemeId = "institute-noir"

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
  readonly categoryBadge?: "Default" | "High Contrast" | "Colorblind" | undefined
  readonly description: string
  readonly windowBackgroundHex: string
  readonly windowSymbolHex: string
  readonly swatch: UiColorThemeSwatch
}

export const UI_COLOR_THEMES: ReadonlyArray<UiColorThemeSpec> = [
  {
    id: "institute-noir",
    label: "Institute Noir",
    polarity: "dark",
    categoryBadge: "Default",
    description:
      "Signature #09090A obsidian ground with warm #F3F2EE bone ink, monochrome #F1EFE8 controls, and emerald status.",
    windowBackgroundHex: "#09090a",
    windowSymbolHex: "#f3f2ee",
    swatch: {
      canvasBg: "#09090a",
      sidebarBg: "#0b0b0c",
      fg: "#f3f2ee",
      mutedFg: "#ffffff8f",
      border: "#222222",
      accentBg: "#f1efe8",
      accentFg: "#09090a",
      syntax1: "#ffa657",
      syntax2: "#79c0ff",
      syntax3: "#a5d6ff",
      syntax4: "#ff7b72",
      diffAddedBg: "#228c6433",
      diffAddedFg: "#34d399",
      diffRemovedBg: "#ef444433",
      diffRemovedFg: "#f87171"
    }
  },
  {
    id: "dark",
    label: "Dark",
    polarity: "dark",
    description: "Neutral charcoal surfaces with warm-white ink and crisp hairline contrast.",
    windowBackgroundHex: "#191919",
    windowSymbolHex: "#f5f5f5",
    swatch: {
      canvasBg: "#191919",
      sidebarBg: "#141414",
      fg: "#f5f5f5",
      mutedFg: "#f5f5f599",
      border: "#f5f5f51f",
      accentBg: "#1372da",
      accentFg: "#ffffff",
      syntax1: "#ff8750",
      syntax2: "#71aeff",
      syntax3: "#ad90ff",
      syntax4: "#ffa27a",
      diffAddedBg: "#14c16f24",
      diffAddedFg: "#41cb7e",
      diffRemovedBg: "#fe324138",
      diffRemovedFg: "#ff7f7a"
    }
  },
  {
    id: "dark-midnight",
    label: "Dark Midnight",
    polarity: "dark",
    description: "Cool slate surfaces with frost-cyan accents and balanced low-glare contrast.",
    windowBackgroundHex: "#1e2127",
    windowSymbolHex: "#d8dee9",
    swatch: {
      canvasBg: "#1e2127",
      sidebarBg: "#191c22",
      fg: "#d8dee9",
      mutedFg: "#7b88a1",
      border: "#272c36",
      accentBg: "#88c0d0",
      accentFg: "#191c22",
      syntax1: "#88c0d0",
      syntax2: "#8fbcbb",
      syntax3: "#a3be8c",
      syntax4: "#81a1c1",
      diffAddedBg: "#a3be8c22",
      diffAddedFg: "#a3be8c",
      diffRemovedBg: "#bf616a22",
      diffRemovedFg: "#bf616a"
    }
  },
  {
    id: "dark-high-contrast",
    label: "Dark High Contrast",
    polarity: "dark",
    categoryBadge: "High Contrast",
    description: "Deep #0A0A0A obsidian ground with crisp #F0F0F0 ink and high-visibility borders.",
    windowBackgroundHex: "#0a0a0a",
    windowSymbolHex: "#f0f0f0",
    swatch: {
      canvasBg: "#0a0a0a",
      sidebarBg: "#0a0a0a",
      fg: "#f0f0f0",
      mutedFg: "#f0f0f0b3",
      border: "#747474",
      accentBg: "#88c0d0",
      accentFg: "#000000",
      syntax1: "#d6d6dd",
      syntax2: "#88c0d0",
      syntax3: "#e394dc",
      syntax4: "#f8c762",
      diffAddedBg: "#a3be8c2b",
      diffAddedFg: "#b8d89e",
      diffRemovedBg: "#bf616a2b",
      diffRemovedFg: "#ff8080"
    }
  },
  {
    id: "dark-colorblind",
    label: "Dark v2 Colorblind (Beta)",
    polarity: "dark",
    categoryBadge: "Colorblind",
    description: "Dark neutral palette with accessible blue/orange diff and status polarity.",
    windowBackgroundHex: "#191919",
    windowSymbolHex: "#f5f5f5",
    swatch: {
      canvasBg: "#191919",
      sidebarBg: "#141414",
      fg: "#f5f5f5",
      mutedFg: "#f5f5f599",
      border: "#f5f5f51f",
      accentBg: "#1372da",
      accentFg: "#ffffff",
      syntax1: "#fb8c3e",
      syntax2: "#71aeff",
      syntax3: "#cf83e6",
      syntax4: "#fca570",
      diffAddedBg: "#1f87fc24",
      diffAddedFg: "#71aeff",
      diffRemovedBg: "#fc680e38",
      diffRemovedFg: "#fca570"
    }
  },
  {
    id: "light",
    label: "Light",
    polarity: "light",
    description: "Pure #FFFFFF canvas with #FCFCFC sidebar chrome and crisp #1C1C1C ink.",
    windowBackgroundHex: "#ffffff",
    windowSymbolHex: "#1c1c1c",
    swatch: {
      canvasBg: "#ffffff",
      sidebarBg: "#fcfcfc",
      fg: "#1c1c1c",
      mutedFg: "#1c1c1c99",
      border: "#1c1c1c1f",
      accentBg: "#1680f3",
      accentFg: "#ffffff",
      syntax1: "#c14c00",
      syntax2: "#054991",
      syntax3: "#7547d0",
      syntax4: "#8e1921",
      diffAddedBg: "#14c16f24",
      diffAddedFg: "#00723e",
      diffRemovedBg: "#fb2b3e24",
      diffRemovedFg: "#ad1f2a"
    }
  },
  {
    id: "light-high-contrast",
    label: "Light High Contrast",
    polarity: "light",
    categoryBadge: "High Contrast",
    description: "Unified #FCFCFC daylight surface with solid #747474 borders and #0C56A8 focus rings.",
    windowBackgroundHex: "#fcfcfc",
    windowSymbolHex: "#0f0f0f",
    swatch: {
      canvasBg: "#fcfcfc",
      sidebarBg: "#fcfcfc",
      fg: "#0f0f0f",
      mutedFg: "#0f0f0fb3",
      border: "#747474",
      accentBg: "#0c56a8",
      accentFg: "#fcfcfc",
      syntax1: "#973a00",
      syntax2: "#054c97",
      syntax3: "#673db6",
      syntax4: "#883300",
      diffAddedBg: "#05653724",
      diffAddedFg: "#005d32",
      diffRemovedBg: "#ab1a2738",
      diffRemovedFg: "#961a23"
    }
  },
  {
    id: "light-colorblind",
    label: "Light Colorblind",
    polarity: "light",
    categoryBadge: "Colorblind",
    description: "Daylight #FFFFFF / #FCFCFC palette with accessible blue/orange diff polarity.",
    windowBackgroundHex: "#ffffff",
    windowSymbolHex: "#1c1c1c",
    swatch: {
      canvasBg: "#ffffff",
      sidebarBg: "#fcfcfc",
      fg: "#1c1c1c",
      mutedFg: "#1c1c1c99",
      border: "#1c1c1c1f",
      accentBg: "#1680f3",
      accentFg: "#ffffff",
      syntax1: "#b65700",
      syntax2: "#085ab2",
      syntax3: "#9836b3",
      syntax4: "#994900",
      diffAddedBg: "#1e86fc24",
      diffAddedFg: "#085ab2",
      diffRemovedBg: "#fd690f38",
      diffRemovedFg: "#b65700"
    }
  }
]

const COLOR_THEME_MAP = new Map<UiColorThemeId, UiColorThemeSpec>(
  UI_COLOR_THEMES.map((spec) => [spec.id, spec])
)

export const isUiColorThemeId = (raw: unknown): raw is UiColorThemeId =>
  typeof raw === "string" && COLOR_THEME_MAP.has(raw as UiColorThemeId)

export const normalizeColorThemeId = (
  raw: unknown,
  fallback: UiColorThemeId = DEFAULT_COLOR_THEME_ID
): UiColorThemeId => (isUiColorThemeId(raw) ? raw : fallback)

export const getColorThemeSpec = (themeId: UiColorThemeId): UiColorThemeSpec =>
  COLOR_THEME_MAP.get(themeId) ?? UI_COLOR_THEMES[0]!

export const resolveTheme = (theme: UiTheme): ResolvedUiTheme => {
  if (theme === "light") return "light"
  if (theme === "dark") return "dark"
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  ) {
    return "light"
  }
  return "dark"
}

export const readStoredThemeMode = (): UiTheme | null => {
  if (typeof window === "undefined") return null
  try {
    const raw = getUiStorage()?.getItem(THEME_STORAGE_KEY)
    if (raw === "system" || raw === "light" || raw === "dark") {
      return raw
    }
  } catch {
    // ignore storage access errors
  }
  return null
}

export const readStoredColorTheme = (): UiColorThemeId | null => {
  if (typeof window === "undefined") return null
  try {
    const raw = getUiStorage()?.getItem(COLOR_THEME_STORAGE_KEY)
    if (isUiColorThemeId(raw)) {
      return raw
    }
    const legacyMode = getUiStorage()?.getItem(THEME_STORAGE_KEY)
    if (legacyMode === "light") return "light"
    if (legacyMode === "dark") return DEFAULT_COLOR_THEME_ID
  } catch {
    // ignore storage access errors
  }
  return null
}

export const getActiveColorTheme = (): UiColorThemeId => {
  if (typeof document !== "undefined") {
    const attr = document.documentElement?.getAttribute("data-color-theme")
    if (isUiColorThemeId(attr)) return attr
  }
  const stored = readStoredColorTheme()
  if (stored !== null) return stored
  if (typeof document !== "undefined") {
    return document.documentElement?.getAttribute("data-theme") === "light"
      ? "light"
      : DEFAULT_COLOR_THEME_ID
  }
  return DEFAULT_COLOR_THEME_ID
}

export const getTheme = (): UiTheme => {
  if (typeof document === "undefined") return "dark"
  const modeAttr = document.documentElement.getAttribute("data-theme-mode")
  if (modeAttr === "system" || modeAttr === "light" || modeAttr === "dark") {
    return modeAttr
  }
  const attr = document.documentElement.getAttribute("data-theme")
  return attr === "light" ? "light" : "dark"
}

const syncDocumentThemeMeta = (polarity: ResolvedUiTheme, bgHex: string): void => {
  if (typeof document === "undefined") return
  const themeMeta = document.querySelector?.('meta[name="theme-color"]')
  if (themeMeta) {
    themeMeta.setAttribute("content", bgHex)
  }
  const schemeMeta = document.querySelector?.('meta[name="color-scheme"]')
  if (schemeMeta) {
    schemeMeta.setAttribute("content", polarity)
  }
}

export const applyColorTheme = (
  themeId: UiColorThemeId,
  options?: { readonly persist?: boolean | undefined }
): UiColorThemeSpec => {
  const spec = getColorThemeSpec(themeId)
  const persist = options?.persist !== false
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.setAttribute("data-theme", spec.polarity)
    document.documentElement.setAttribute("data-theme-mode", spec.polarity)
    document.documentElement.setAttribute("data-color-theme", spec.id)
    document.documentElement.style.colorScheme = spec.polarity
    syncDocumentThemeMeta(spec.polarity, spec.windowBackgroundHex)
  }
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
        isDark: spec.polarity === "dark",
        backgroundColor: spec.windowBackgroundHex,
        symbolColor: spec.windowSymbolHex
      })
    } catch {
      // ignore desktop bridge errors
    }
  }
  return spec
}

export const applyTheme = (theme: UiTheme): void => {
  if (typeof document === "undefined") return
  const resolved = resolveTheme(theme)
  document.documentElement.setAttribute("data-theme", resolved)
  document.documentElement.setAttribute("data-theme-mode", theme)
  document.documentElement.style.colorScheme = resolved
  applyLchThemeToDocument(resolved)
  if (theme === "light" || theme === "dark") {
    const currentColorTheme = document.documentElement.getAttribute("data-color-theme")
    const fallbackForPolarity: UiColorThemeId =
      resolved === "light" ? "light" : DEFAULT_COLOR_THEME_ID
    if (isUiColorThemeId(currentColorTheme)) {
      const currentSpec = getColorThemeSpec(currentColorTheme)
      if (currentSpec.polarity !== resolved) {
        document.documentElement.setAttribute("data-color-theme", fallbackForPolarity)
      }
    } else {
      document.documentElement.setAttribute("data-color-theme", fallbackForPolarity)
    }
  } else {
    document.documentElement.removeAttribute("data-color-theme")
  }
  if (typeof window !== "undefined") {
    try {
      getUiStorage()?.setItem(THEME_STORAGE_KEY, theme)
      if (theme === "system") {
        getUiStorage()?.removeItem?.(COLOR_THEME_STORAGE_KEY)
      }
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

export const ThemeToggle = <Msg>(h: Html.H<Msg>, options: ThemeToggleOptions<Msg>) => {
  const isDark = resolveTheme(options.theme) === "dark"
  const nextLabel = isDark ? "Switch to light theme" : "Switch to dark theme"
  return Button(h, {
    color: "secondary",
    variant: "outline",
    size: options.size ?? "sm",
    uniform: !options.showLabel,
    pill: true,
    onClick: options.onToggle,
    attrs: {
      "aria-label": nextLabel,
      title: nextLabel,
      "data-testid": options.testId ?? "theme-toggle"
    },
    children: options.showLabel
      ? [
          Icon(h, { name: isDark ? "sun" : "moon", size: 14 }),
          h.span(isDark ? "Light" : "Dark")
        ]
      : Icon(h, { name: isDark ? "sun" : "moon", size: 15 })
  })
}

export const ThemeProvider = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly theme: UiTheme
    readonly className?: string | undefined
  }
) => {
  const resolved = resolveTheme(options.theme)
  const el = h.div
    .class(options.className ? `oa-surface ${options.className}` : "oa-surface")
    .attr("data-theme", resolved)
    .attr("data-theme-mode", options.theme)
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

const renderThemeSwatch = <Msg>(h: Html.H<Msg>, spec: UiColorThemeSpec) => {
  const s = spec.swatch
  return h.div
    .class("oa-theme-swatch")
    .attrs({ "aria-hidden": "true" })
    .style({ borderColor: s.border })
    .children(
      h.div
        .class("oa-theme-swatch-sidebar")
        .style({ backgroundColor: s.sidebarBg, borderRightColor: s.border })
        .children(
          h.div.class("oa-theme-swatch-dots").children(
            h.span.class("oa-theme-swatch-dot").style({ backgroundColor: s.mutedFg }),
            h.span.class("oa-theme-swatch-dot").style({ backgroundColor: s.mutedFg }),
            h.span.class("oa-theme-swatch-dot").style({ backgroundColor: s.mutedFg })
          ),
          h.span
            .class("oa-theme-swatch-nav-line")
            .style({ width: "82%", backgroundColor: s.fg, opacity: "0.75" }),
          h.span
            .class("oa-theme-swatch-nav-line")
            .style({ width: "64%", backgroundColor: s.mutedFg }),
          h.span
            .class("oa-theme-swatch-nav-line")
            .style({ width: "72%", backgroundColor: s.mutedFg })
        ),
      h.div
        .class("oa-theme-swatch-main")
        .style({ backgroundColor: s.canvasBg })
        .children(
          h.div.class("oa-theme-swatch-code").children(
            h.span
              .class("oa-theme-swatch-token")
              .style({ width: "22%", backgroundColor: s.syntax4 }),
            h.span
              .class("oa-theme-swatch-token")
              .style({ width: "30%", backgroundColor: s.syntax1 }),
            h.span
              .class("oa-theme-swatch-token")
              .style({ width: "26%", backgroundColor: s.syntax3 }),
            h.span
              .class("oa-theme-swatch-token")
              .style({ width: "18%", backgroundColor: s.syntax2 })
          ),
          h.div.class("oa-theme-swatch-diffs").children(
            h.div
              .class("oa-theme-swatch-diff-row")
              .style({ backgroundColor: s.diffAddedBg })
              .children(
                h.span
                  .class("oa-theme-swatch-diff-bar")
                  .style({ width: "68%", backgroundColor: s.diffAddedFg })
              ),
            h.div
              .class("oa-theme-swatch-diff-row")
              .style({ backgroundColor: s.diffRemovedBg })
              .children(
                h.span
                  .class("oa-theme-swatch-diff-bar")
                  .style({ width: "52%", backgroundColor: s.diffRemovedFg })
              )
          ),
          h.div.class("oa-theme-swatch-footer").children(
            h.span
              .class("oa-theme-swatch-token")
              .style({ width: "44%", backgroundColor: s.mutedFg }),
            h.span
              .class("oa-theme-swatch-pill")
              .style({ backgroundColor: s.accentBg })
          )
        )
    )
}

export const AppearanceThemeSection = <Msg>(
  h: Html.H<Msg>,
  options: AppearanceThemeSectionOptions<Msg>
) => {
  const effectiveId = options.previewTheme ?? options.selectedTheme
  const effectiveSpec = getColorThemeSpec(effectiveId)
  const selectedSpec = getColorThemeSpec(options.selectedTheme)
  const isPreviewingOther =
    options.previewTheme !== null && options.previewTheme !== options.selectedTheme

  return h.section
    .key("oa-appearance-theme-section")
    .class("oa-appearance-section")
    .attrs({
      "data-testid": options.testId ?? "appearance-settings-section",
      "data-selected-theme": options.selectedTheme,
      "data-effective-theme": effectiveId,
      "aria-label": "Appearance"
    })
    .children(
      h.div.class("oa-appearance-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.h3.class("text-sm font-semibold text-primary").children("Appearance"),
            Badge(h, {
              color: isPreviewingOther ? "info" : "secondary",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "appearance-active-badge" },
              children: isPreviewingOther
                ? `Previewing: ${effectiveSpec.label}`
                : selectedSpec.label
            })
          ),
          h.p
            .class("text-xs text-secondary")
            .children(
              "Choose a workspace color theme. Hover or click Preview on any theme to test it live across OpenAgents."
            )
        )
      ),

      isPreviewingOther
        ? h.div
            .class("oa-appearance-preview-banner")
            .attrs({ "data-testid": "appearance-preview-banner" })
            .children(
              h.span.class("truncate").children(
                `Previewing ${effectiveSpec.label} (saved: ${selectedSpec.label})`
              ),
              h.div.class("flex items-center gap-1.5 shrink-0").children(
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: { "data-testid": "appearance-preview-apply-btn" },
                  onClick: options.onSelectTheme(effectiveSpec.id),
                  children: `Apply ${effectiveSpec.label}`
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": "appearance-preview-reset-btn" },
                  onClick: options.onClearPreview(),
                  children: "Revert"
                })
              )
            )
        : null,

      h.div
        .class("oa-appearance-grid")
        .attrs({
          role: "radiogroup",
          "aria-label": "Color themes",
          "data-testid": "appearance-theme-grid"
        })
        .children(
          ...UI_COLOR_THEMES.map((spec) => {
            const isSelected = spec.id === options.selectedTheme
            const isPreviewing = options.previewTheme === spec.id
            const isPinnedPreview = Boolean(options.pinnedPreview && isPreviewing)
            return h.div
              .key(`theme-card-${spec.id}`)
              .class("oa-theme-card")
              .attrs({
                "data-testid": `appearance-theme-card-${spec.id}`,
                "data-selected": isSelected ? "true" : "false",
                "data-previewing": isPreviewing ? "true" : "false"
              })
              .on("pointerenter", () => options.onHoverPreviewTheme(spec.id))
              .on("pointerleave", () => options.onHoverPreviewTheme(null))
              .children(
                h.button
                  .class("oa-theme-card-select")
                  .attrs({
                    type: "button",
                    role: "radio",
                    "aria-checked": isSelected ? "true" : "false",
                    "aria-label": spec.label,
                    title: `${spec.label} — ${spec.description}`,
                    "data-testid": `appearance-theme-select-${spec.id}`
                  })
                  .on("click", () => options.onSelectTheme(spec.id))
                  .children(
                    renderThemeSwatch(h, spec),
                    h.div.class("oa-theme-card-meta").children(
                      h.span
                        .class("oa-theme-card-title")
                        .attrs({ "data-testid": `appearance-theme-label-${spec.id}` })
                        .children(spec.label),
                      isSelected
                        ? Icon(h, { name: "check", size: 13 })
                        : null
                    )
                  ),
                h.div.class("oa-theme-card-footer").children(
                  h.span.class("oa-theme-card-polarity").children(
                    spec.categoryBadge
                      ? `${spec.polarity === "dark" ? "Dark" : "Light"} · ${spec.categoryBadge}`
                      : spec.polarity === "dark"
                        ? "Dark"
                        : "Light"
                  ),
                  isSelected
                    ? h.span
                        .class("text-[10.5px] font-medium text-secondary")
                        .attrs({ "data-testid": `appearance-theme-active-${spec.id}` })
                        .children("Active")
                    : h.button
                        .class("oa-theme-preview-btn")
                        .attrs({
                          type: "button",
                          "data-active": isPinnedPreview ? "true" : "false",
                          "aria-pressed": isPinnedPreview ? "true" : "false",
                          "aria-label": `Preview ${spec.label}`,
                          "data-testid": `appearance-theme-preview-${spec.id}`
                        })
                        .on("click", () => options.onTogglePinPreviewTheme(spec.id))
                        .children(
                          Icon(h, { name: "eye", size: 11 }),
                          h.span(isPinnedPreview ? "Previewing" : "Preview")
                        )
                )
              )
          })
        ),

      h.div
        .class("oa-theme-specimen")
        .attrs({
          "data-testid": "appearance-theme-specimen",
          "data-specimen-theme": effectiveId
        })
        .children(
          h.div.class("oa-theme-specimen-top").children(
            h.span.class("font-medium text-primary").children(
              `Live Preview · ${effectiveSpec.label}`
            ),
            h.span.class("text-tertiary").children(effectiveSpec.description)
          ),
          h.div.class("oa-theme-specimen-bubble").children(
            "Verify syntax tokens and diff contrast across surfaces."
          ),
          h.div.class("oa-theme-specimen-code").children(
            h.span.style({ color: "var(--codeblock-syntax-4)" }).children("export function "),
            h.span.style({ color: "var(--codeblock-syntax-1)" }).children("applyTheme"),
            h.span.children("(mode: "),
            h.span.style({ color: "var(--codeblock-syntax-2)" }).children("ThemeId"),
            h.span.children(" = "),
            h.span.style({ color: "var(--codeblock-syntax-3)" }).children(`"${effectiveSpec.id}"`),
            h.span.children(") { "),
            h.span.style({ color: "var(--codeblock-syntax-4)" }).children("return "),
            h.span.style({ color: "var(--codeblock-syntax-5)" }).children("200"),
            h.span.children(" }")
          ),
          h.div.class("oa-theme-specimen-diffs").children(
            h.div
              .class("oa-theme-specimen-diff-add")
              .attrs({ "data-testid": "appearance-specimen-diff-add" })
              .children(`+ theme: "${effectiveSpec.label}" (${effectiveSpec.windowBackgroundHex})`),
            h.div
              .class("oa-theme-specimen-diff-rem")
              .attrs({ "data-testid": "appearance-specimen-diff-rem" })
              .children("- legacy hardcoded surface override removed")
          )
        )
    )
}
