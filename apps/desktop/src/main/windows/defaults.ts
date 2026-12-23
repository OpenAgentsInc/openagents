// Firm reason: 6 (Electron BrowserWindow appearance & workspace color-theme defaults).
import * as electronNs from "electron"
import type {
  BrowserWindow as BrowserWindowInstance,
  BrowserWindowConstructorOptions
} from "electron"

const el = (): typeof import("electron") =>
  "default" in electronNs && (electronNs as { readonly default?: unknown }).default
    ? ((electronNs as { readonly default: typeof import("electron") }).default)
    : (electronNs as typeof import("electron"))
type BrowserWindow = BrowserWindowInstance
import { DEFAULT_COLOR_THEME_ID, UI_COLOR_THEMES } from "@openagentsinc/ui/tokens"
import type { UiColorThemeId } from "@openagentsinc/ui/contracts"
import type { DesktopOsName } from "../../shared/ipc.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

/**
 * Darklit native window colours (docs/design/DESIGN-BIBLE.md §3.1, Part 8).
 * Darklit is the only theme and there is no light mode, so every theme id the
 * renderer or an old prefs file names resolves to these two values.
 */
export const DARKLIT_GROUND = "#000000"
export const DARKLIT_SYMBOL = "#f5f5f7"
export const TITLEBAR_HEIGHT = 44

export type DesktopColorThemeId = UiColorThemeId

export interface DesktopThemeWindowColors {
  readonly id: DesktopColorThemeId
  readonly polarity: "dark" | "light"
  readonly backgroundColor: string
  readonly symbolColor: string
}

const DESKTOP_THEME_WINDOW_COLORS: Record<DesktopColorThemeId, DesktopThemeWindowColors> =
  Object.fromEntries(
    UI_COLOR_THEMES.map((spec) => [
      spec.id,
      {
        id: spec.id,
        polarity: "dark" as const,
        backgroundColor: spec.windowBackgroundHex,
        symbolColor: spec.windowSymbolHex
      }
    ])
  ) as Record<DesktopColorThemeId, DesktopThemeWindowColors>

export function isValidDesktopColorTheme(raw: unknown): raw is DesktopColorThemeId {
  return typeof raw === "string" && Object.prototype.hasOwnProperty.call(DESKTOP_THEME_WINDOW_COLORS, raw)
}

export function normalizeDesktopColorTheme(raw: unknown): DesktopColorThemeId {
  return isValidDesktopColorTheme(raw) ? raw : DEFAULT_COLOR_THEME_ID
}

export function resolveDesktopThemeWindowColors(raw?: unknown): DesktopThemeWindowColors {
  return DESKTOP_THEME_WINDOW_COLORS[normalizeDesktopColorTheme(raw)]
}

export function currentDesktopOs(): DesktopOsName {
  if (process.platform === "darwin") return "macos"
  if (process.platform === "win32") return "windows"
  return "linux"
}

export function titlebarOverlay(
  colorTheme?: unknown
): { color: string; symbolColor: string; height: number } {
  const themeColors = resolveDesktopThemeWindowColors(colorTheme)
  const symbolColor =
    process.platform === "win32" && el().nativeTheme.shouldUseHighContrastColors
      ? el().systemPreferences.getColor("window-text")
      : themeColors.symbolColor
  return {
    color: "#00000000",
    symbolColor,
    height: TITLEBAR_HEIGHT
  }
}

export function platformWindowFrame(colorTheme?: unknown): BrowserWindowConstructorOptions {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hidden",
      trafficLightPosition: { x: 16, y: 16 }
    }
  }
  if (process.platform === "win32") {
    return {
      frame: false,
      titleBarStyle: "hidden",
      titleBarOverlay: titlebarOverlay(colorTheme)
    }
  }
  // Linux: clean native window with hidden menu bar.
  return {
    autoHideMenuBar: true
  }
}

/** Shape older renderers still send. Accepted and ignored: native chrome is always Darklit. */
export interface DesktopThemeOverride {
  readonly isDark?: boolean
  readonly backgroundColor?: string
  readonly symbolColor?: string
}

export function applyColorThemeToBrowserWindow(
  win: BrowserWindow,
  colorTheme: unknown,
  _override?: DesktopThemeOverride
): void {
  if (win.isDestroyed()) return
  const base = resolveDesktopThemeWindowColors(colorTheme)

  try {
    el().nativeTheme.themeSource = "dark"
  } catch (err) { recordNonFatalError("desktop/window-defaults", err, "native-theme-source") }
  try {
    win.setBackgroundColor(base.backgroundColor)
  } catch (err) { recordNonFatalError("desktop/window-defaults", err, "set-background-color") }
  if (process.platform === "win32" && typeof win.setTitleBarOverlay === "function") {
    try {
      win.setTitleBarOverlay(titlebarOverlay(base.id))
    } catch (err) { recordNonFatalError("desktop/window-defaults", err, "set-titlebar-overlay") }
  }
}

export function applyColorThemeToAllWindows(
  colorTheme: unknown,
  _override?: DesktopThemeOverride
): void {
  const base = resolveDesktopThemeWindowColors(colorTheme)
  try {
    el().nativeTheme.themeSource = "dark"
  } catch (err) { recordNonFatalError("desktop/window-defaults", err, "apply-all-native-theme") }
  try {
    for (const win of el().BrowserWindow.getAllWindows()) {
      applyColorThemeToBrowserWindow(win, base.id)
    }
  } catch (err) { recordNonFatalError("desktop/window-defaults", err, "apply-all-browser-windows") }
}
