// Firm reason: 6 (Electron dock badge, taskbar progress, and unfocused window attention helpers).
import { app, type BrowserWindow } from "electron"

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

export function setDesktopStreamingProgress(
  windows: ReadonlyArray<BrowserWindow>,
  active: boolean
): void {
  for (const win of windows) {
    if (win.isDestroyed()) continue
    try {
      // mode: "indeterminate" renders a clean OS progress shimmer while streaming; -1 clears it.
      win.setProgressBar(active ? 2 : -1, active ? { mode: "indeterminate" } : undefined)
    } catch {
      // ignore unsupported window manager progress bars
    }
  }
}

export function requestWindowAttention(win: BrowserWindow | null): void {
  if (process.env["OA_SMOKE_EXIT"] === "1") return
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
