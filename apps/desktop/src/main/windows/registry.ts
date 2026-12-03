// Firm reason: 6 (Multi-window registry modeled on OpenCode packages/desktop/src/main/windows/registry.ts).
import type { BrowserWindow } from "electron"

export class DesktopWindowRegistry {
  private readonly windows = new Set<BrowserWindow>()
  private primary: BrowserWindow | null = null

  register(win: BrowserWindow): void {
    if (this.windows.has(win)) {
      this.primary = win
      return
    }
    this.windows.add(win)
    this.primary = win
    win.on("focus", () => {
      if (!win.isDestroyed()) {
        this.primary = win
      }
    })
    win.once("closed", () => {
      this.windows.delete(win)
      if (this.primary === win) {
        this.primary = this.all()[0] ?? null
      }
    })
  }

  all(): ReadonlyArray<BrowserWindow> {
    const live: Array<BrowserWindow> = []
    for (const win of this.windows) {
      if (!win.isDestroyed()) {
        live.push(win)
      } else {
        this.windows.delete(win)
      }
    }
    return live
  }

  getPrimary(): BrowserWindow | null {
    if (this.primary && !this.primary.isDestroyed()) return this.primary
    this.primary = this.all()[0] ?? null
    return this.primary
  }

  broadcast(channel: string, payload?: unknown): void {
    for (const win of this.all()) {
      try {
        win.webContents.send(channel, payload)
      } catch {
        // ignore destroyed webContents
      }
    }
  }
}
