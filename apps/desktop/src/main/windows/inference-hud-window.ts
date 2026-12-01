// Firm reason: 6 (Electron detached BrowserWindow lifecycle manager for popped-out 3D Inference HUD — Electron API exists only in JS/TS).
import { app, BrowserWindow, nativeImage, shell } from "electron"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { INSTITUTE_NOIR_BG } from "./defaults.ts"
import { isRendererUrl, loadRendererWindow } from "./scheme.ts"

export const INFERENCE_HUD_POPOUT_TITLE = "OpenAgents — 3D Inference HUD"
export const INFERENCE_HUD_POPOUT_HTML = "index.html?mode=inference-hud-popout"

export interface InferenceHudPopoutWindowLike {
  isDestroyed(): boolean
  show(): void
  focus(): void
  close(): void
  send(channel: string, payload?: unknown): void
  onClosed(listener: () => void): void
}

export interface InferenceHudPopoutChangeEvent {
  readonly poppedOut: boolean
  readonly redock: boolean
}

export interface InferenceHudWindowManagerOptions {
  readonly createWindow: () => InferenceHudPopoutWindowLike
  readonly onPopoutStateChanged?: ((event: InferenceHudPopoutChangeEvent) => void) | undefined
}

/**
 * Deterministic, testable manager for the detached 3D Inference HUD pop-out window.
 *
 * Enforces the Single Active WebGPU Canvas invariant:
 * - Opening pop-out notifies listeners `{ poppedOut: true, redock: false }` so the main window
 *   immediately collapses its docked `.oa-right-pane` and destroys its WebGPU context.
 * - Closing pop-out notifies `{ poppedOut: false, redock }` so the main window either re-docks
 *   cleanly (`redock: true`) or leaves both closed (`redock: false`), dropping telemetry
 *   subscribers immediately to `0`.
 */
export class InferenceHudWindowManager {
  private readonly createWindowFn: () => InferenceHudPopoutWindowLike
  private readonly onPopoutStateChanged: ((event: InferenceHudPopoutChangeEvent) => void) | undefined
  private popoutWindow: InferenceHudPopoutWindowLike | null = null
  private pendingRedockOnClose = false
  private disposed = false

  constructor(options: InferenceHudWindowManagerOptions) {
    this.createWindowFn = options.createWindow
    this.onPopoutStateChanged = options.onPopoutStateChanged
  }

  isPoppedOut(): boolean {
    return this.popoutWindow !== null && !this.popoutWindow.isDestroyed()
  }

  openPopout(): { readonly poppedOut: true; readonly alreadyOpen: boolean } {
    if (this.disposed) {
      return { poppedOut: true, alreadyOpen: false }
    }
    if (this.isPoppedOut()) {
      this.popoutWindow!.show()
      this.popoutWindow!.focus()
      return { poppedOut: true, alreadyOpen: true }
    }

    this.pendingRedockOnClose = false
    // Notify main window first so it collapses its docked WebGPU canvas before pop-out paints.
    this.onPopoutStateChanged?.({ poppedOut: true, redock: false })

    const win = this.createWindowFn()
    this.popoutWindow = win
    win.onClosed(() => {
      if (this.popoutWindow === win) {
        this.popoutWindow = null
      }
      const shouldRedock = this.pendingRedockOnClose
      this.pendingRedockOnClose = false
      if (!this.disposed) {
        this.onPopoutStateChanged?.({ poppedOut: false, redock: shouldRedock })
      }
    })

    return { poppedOut: true, alreadyOpen: false }
  }

  closePopout(options?: { readonly redock?: boolean | undefined }): {
    readonly poppedOut: false
    readonly redock: boolean
  } {
    const redock = options?.redock === true
    const win = this.popoutWindow
    if (!win || win.isDestroyed()) {
      this.popoutWindow = null
      this.pendingRedockOnClose = false
      if (!this.disposed) {
        this.onPopoutStateChanged?.({ poppedOut: false, redock })
      }
      return { poppedOut: false, redock }
    }

    this.pendingRedockOnClose = redock
    win.close()
    return { poppedOut: false, redock }
  }

  togglePopout(): { readonly poppedOut: boolean; readonly redock: boolean } {
    if (this.isPoppedOut()) {
      return this.closePopout({ redock: true })
    }
    const res = this.openPopout()
    return { poppedOut: res.poppedOut, redock: false }
  }

  sendTelemetry(channel: string, payload?: unknown): boolean {
    if (!this.isPoppedOut()) return false
    try {
      this.popoutWindow!.send(channel, payload)
      return true
    } catch {
      return false
    }
  }

  dispose(): void {
    this.disposed = true
    this.pendingRedockOnClose = false
    const win = this.popoutWindow
    this.popoutWindow = null
    if (win && !win.isDestroyed()) {
      try {
        win.close()
      } catch {
        // ignore close errors during app teardown
      }
    }
  }
}

function resolvePopoutIconPath(mainDir: string): string {
  const iconName = process.platform === "win32" ? "icon.ico" : "icon.png"
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app.asar", "resources", "icons", iconName)
  }
  return path.join(mainDir, "../../resources/icons", iconName)
}

function safeOpenExternal(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
      void shell.openExternal(parsed.toString())
    }
  } catch {
    // ignore malformed URLs
  }
}

/**
 * Production Electron `BrowserWindow` factory for the detached 3D Inference HUD window.
 * Loads the canonical renderer URL with `?mode=inference-hud-popout` inside a strictly
 * sandboxed, context-isolated window with Institute Noir `#09090a` background.
 */
export function createElectronInferenceHudPopoutWindow(): InferenceHudPopoutWindowLike {
  const mainDir = path.dirname(fileURLToPath(import.meta.url))
  const icon = nativeImage.createFromPath(resolvePopoutIconPath(mainDir))
  const smokeMode = process.env["OA_SMOKE_EXIT"] === "1"

  const win = new BrowserWindow({
    width: 960,
    height: 680,
    minWidth: 460,
    minHeight: 360,
    show: !smokeMode,
    autoHideMenuBar: true,
    title: INFERENCE_HUD_POPOUT_TITLE,
    backgroundColor: INSTITUTE_NOIR_BG,
    ...(icon.isEmpty() ? {} : { icon }),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isRendererUrl(url)) {
      safeOpenExternal(url)
    }
    return { action: "deny" }
  })

  win.webContents.on("will-navigate", (event, url) => {
    if (!isRendererUrl(url)) {
      event.preventDefault()
      safeOpenExternal(url)
    }
  })

  loadRendererWindow(win, INFERENCE_HUD_POPOUT_HTML)

  return {
    isDestroyed: () => win.isDestroyed(),
    show: () => {
      if (!win.isDestroyed()) {
        if (win.isMinimized()) win.restore()
        win.show()
      }
    },
    focus: () => {
      if (!win.isDestroyed()) win.focus()
    },
    close: () => {
      if (!win.isDestroyed()) win.close()
    },
    send: (channel, payload) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload)
      }
    },
    onClosed: (listener) => {
      win.once("closed", listener)
    }
  }
}
