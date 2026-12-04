// Firm reason: 6 (Electron dock badge and unfocused window attention helpers).
import { app, type BrowserWindow } from "electron"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"

export function setDesktopBadgeCount(count: number): void {
  const safe = Math.max(0, Math.floor(count))
  try {
    if (process.platform === "darwin" && app.dock) {
      app.dock.setBadge(safe > 0 ? String(safe) : "")
    } else if (process.platform === "linux") {
      app.setBadgeCount(safe)
    }
  } catch {
    // ignore unsupported platform badge calls
  }
}

export function requestWindowAttention(win: BrowserWindow | null): void {
  if (isSmokeExitEnabled()) return
  if (win && !win.isDestroyed() && win.isFocused()) return
  try {
    if (process.platform === "darwin" && app.dock) {
      app.dock.bounce("informational")
    } else if (win && !win.isDestroyed()) {
      win.flashFrame(true)
    }
  } catch {
    // ignore
  }
}
