// Firm reason: 6 (Electron BrowserWindow appearance & Institute Noir theme defaults).
import { nativeTheme, systemPreferences, type BrowserWindowConstructorOptions } from "electron"
import type { DesktopOsName } from "../../shared/ipc.ts"

/** OpenAgents Institute Noir primary dark surface (`web/bare.html` theme-color). */
export const INSTITUTE_NOIR_BG = "#09090a"
export const TITLEBAR_HEIGHT = 44

export function currentDesktopOs(): DesktopOsName {
  if (process.platform === "darwin") return "macos"
  if (process.platform === "win32") return "windows"
  return "linux"
}

export function titlebarOverlay(): NonNullable<BrowserWindowConstructorOptions["titleBarOverlay"]> {
  const symbolColor =
    process.platform === "win32" && nativeTheme.shouldUseHighContrastColors
      ? systemPreferences.getColor("window-text")
      : "#d4d4d8"
  return {
    color: "#00000000",
    symbolColor,
    height: TITLEBAR_HEIGHT
  }
}

export function platformWindowFrame(): BrowserWindowConstructorOptions {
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
      titleBarOverlay: titlebarOverlay()
    }
  }
  // Linux: clean native window with hidden menu bar.
  return {
    autoHideMenuBar: true
  }
}
