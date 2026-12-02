// Firm reason: 6 (Electron BrowserWindow appearance & workspace color-theme defaults).
import {
  BrowserWindow,
  nativeTheme,
  systemPreferences,
  type BrowserWindowConstructorOptions
} from "electron"
import type { DesktopOsName } from "../../shared/ipc.ts"

/** OpenAgents default dark surface (`#09090a` Institute Noir). */
export const INSTITUTE_NOIR_BG = "#09090a"
export const TITLEBAR_HEIGHT = 44

export type DesktopColorThemeId =
  | "institute-noir"
  | "dark"
  | "dark-midnight"
  | "dark-high-contrast"
  | "dark-colorblind"
  | "light"
  | "light-high-contrast"
  | "light-colorblind"

export interface DesktopThemeWindowColors {
  readonly id: DesktopColorThemeId
  readonly polarity: "dark" | "light"
  readonly backgroundColor: string
  readonly symbolColor: string
}

const DESKTOP_THEME_WINDOW_COLORS: Record<DesktopColorThemeId, DesktopThemeWindowColors> = {
  "institute-noir": {
    id: "institute-noir",
    polarity: "dark",
    backgroundColor: INSTITUTE_NOIR_BG,
    symbolColor: "#f3f2ee"
  },
  dark: {
    id: "dark",
    polarity: "dark",
    backgroundColor: "#191919",
    symbolColor: "#f5f5f5"
  },
  "dark-midnight": {
    id: "dark-midnight",
    polarity: "dark",
    backgroundColor: "#1e2127",
    symbolColor: "#d8dee9"
  },
  "dark-high-contrast": {
    id: "dark-high-contrast",
    polarity: "dark",
    backgroundColor: "#0a0a0a",
    symbolColor: "#f0f0f0"
  },
  "dark-colorblind": {
    id: "dark-colorblind",
    polarity: "dark",
    backgroundColor: "#191919",
    symbolColor: "#f5f5f5"
  },
  light: {
    id: "light",
    polarity: "light",
    backgroundColor: "#ffffff",
    symbolColor: "#1c1c1c"
  },
  "light-high-contrast": {
    id: "light-high-contrast",
    polarity: "light",
    backgroundColor: "#fcfcfc",
    symbolColor: "#0f0f0f"
  },
  "light-colorblind": {
    id: "light-colorblind",
    polarity: "light",
    backgroundColor: "#ffffff",
    symbolColor: "#1c1c1c"
  }
}

export function isValidDesktopColorTheme(raw: unknown): raw is DesktopColorThemeId {
  return typeof raw === "string" && Object.prototype.hasOwnProperty.call(DESKTOP_THEME_WINDOW_COLORS, raw)
}

export function normalizeDesktopColorTheme(raw: unknown): DesktopColorThemeId {
  return isValidDesktopColorTheme(raw) ? raw : "institute-noir"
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
    process.platform === "win32" && nativeTheme.shouldUseHighContrastColors
      ? systemPreferences.getColor("window-text")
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

export function applyColorThemeToBrowserWindow(
  win: BrowserWindow,
  colorTheme: unknown,
  override?: { readonly isDark?: boolean; readonly backgroundColor?: string; readonly symbolColor?: string }
): void {
  if (win.isDestroyed()) return
  const base = resolveDesktopThemeWindowColors(colorTheme)
  const polarity: "dark" | "light" =
    typeof override?.isDark === "boolean" ? (override.isDark ? "dark" : "light") : base.polarity
  const backgroundColor =
    typeof override?.backgroundColor === "string" && /^#[0-9a-f]{6}$/i.test(override.backgroundColor.trim())
      ? override.backgroundColor.trim()
      : base.backgroundColor
  const symbolColor =
    typeof override?.symbolColor === "string" && /^#[0-9a-f]{6}$/i.test(override.symbolColor.trim())
      ? override.symbolColor.trim()
      : base.symbolColor

  try {
    nativeTheme.themeSource = polarity
  } catch {
    // ignore in headless test stubs without nativeTheme setter
  }
  try {
    win.setBackgroundColor(backgroundColor)
  } catch {
    // ignore
  }
  if (process.platform === "win32" && typeof win.setTitleBarOverlay === "function") {
    try {
      win.setTitleBarOverlay({
        ...titlebarOverlay(base.id),
        symbolColor:
          nativeTheme.shouldUseHighContrastColors
            ? systemPreferences.getColor("window-text")
            : symbolColor
      })
    } catch {
      // ignore
    }
  }
}

export function applyColorThemeToAllWindows(
  colorTheme: unknown,
  override?: { readonly isDark?: boolean; readonly backgroundColor?: string; readonly symbolColor?: string }
): void {
  const base = resolveDesktopThemeWindowColors(colorTheme)
  const polarity: "dark" | "light" =
    typeof override?.isDark === "boolean" ? (override.isDark ? "dark" : "light") : base.polarity
  try {
    nativeTheme.themeSource = polarity
  } catch {
    // ignore
  }
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      applyColorThemeToBrowserWindow(win, base.id, override)
    }
  } catch {
    // ignore in unit tests when BrowserWindow is mocked
  }
}
