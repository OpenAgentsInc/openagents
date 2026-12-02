// Firm reason: 6 (Electron window-first early BrowserWindow creation — Electron API exists only in JS/TS).
import { app, BrowserWindow, nativeImage, screen, session, shell } from "electron"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  applyColorThemeToBrowserWindow,
  platformWindowFrame,
  resolveDesktopThemeWindowColors
} from "./defaults.ts"
import { attachNativeContextMenu } from "../native.ts"
import { getSharedDesktopStore } from "../storage.ts"
import { installDesktopCspHeaders } from "./csp.ts"
import { cancelRendererAssetsServed, registerRendererProtocol } from "./protocol.ts"
import { isRendererUrl, loadRendererWindow } from "./scheme.ts"
import { manageWindowState, readWindowState, resolveWindowState } from "./window-state.ts"

let earlyWindow: BrowserWindow | null = null
let earlyClosed = false
let protocolRegistered = false
let mediaPermissionsInstalled = false

function installDesktopMediaPermissionHandlers(): void {
  if (mediaPermissionsInstalled) return
  mediaPermissionsInstalled = true
  const ses = session.defaultSession
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission === "media") {
      const origin = requestingOrigin || webContents?.getURL() || ""
      return isRendererUrl(origin)
    }
    return false
  })
  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === "media") {
      callback(isRendererUrl(webContents.getURL()))
      return
    }
    callback(false)
  })
}

function resolveIconPath(mainDir: string): string {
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
 * Creates and displays the first OpenAgents window immediately upon `app.whenReady()`
 * with Institute Noir `#09090a` background so first paint occurs before heavy services load.
 */
export function createEarlyWindow(): BrowserWindow {
  const mainDir = path.dirname(fileURLToPath(import.meta.url))
  const store = getSharedDesktopStore()
  const legacyStateFile = path.join(app.getPath("userData"), "window-state.json")
  const savedWindowState = store.getWindowState() ?? readWindowState(legacyStateFile)
  const state = resolveWindowState(savedWindowState, {
    all: () => screen.getAllDisplays().map((d) => d.workArea),
    primary: () => screen.getPrimaryDisplay().workArea,
    matching: (bounds) => screen.getDisplayMatching(bounds).workArea
  })

  const iconPath = resolveIconPath(mainDir)
  const icon = nativeImage.createFromPath(iconPath)

  const smokeMode = process.env["OA_SMOKE_EXIT"] === "1"
  const deferReveal = smokeMode || (process.platform === "win32" && state.isMaximized)
  const initialColorTheme = store.getPrefs().colorTheme
  const themeColors = resolveDesktopThemeWindowColors(initialColorTheme)

  const win = new BrowserWindow({
    ...(state.x !== undefined ? { x: state.x } : {}),
    ...(state.y !== undefined ? { y: state.y } : {}),
    width: state.width,
    height: state.height,
    minWidth: 680,
    minHeight: 500,
    show: !deferReveal,
    autoHideMenuBar: true,
    title: "OpenAgents",
    backgroundColor: themeColors.backgroundColor,
    ...(icon.isEmpty() ? {} : { icon }),
    ...platformWindowFrame(initialColorTheme),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  })

  if (state.isMaximized && !smokeMode) {
    win.maximize()
    if (deferReveal) win.show()
  }

  manageWindowState(win, (next) => store.saveWindowState(next))
  applyColorThemeToBrowserWindow(win, initialColorTheme)
  attachNativeContextMenu(win)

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

  win.once("closed", () => {
    if (earlyWindow === win) {
      earlyWindow = null
      earlyClosed = true
      cancelRendererAssetsServed()
    }
  })

  earlyWindow = win
  earlyClosed = false

  if (!protocolRegistered) {
    protocolRegistered = true
    installDesktopCspHeaders()
    installDesktopMediaPermissionHandlers()
    registerRendererProtocol(path.join(mainDir, "../renderer"))
  }
  loadRendererWindow(win, "index.html")
  return win
}

/**
 * Opens an additional independent OpenAgents window (File -> New Window / Cmd+Shift+N).
 */
export function createAdditionalWindow(): BrowserWindow {
  const mainDir = path.dirname(fileURLToPath(import.meta.url))
  const store = getSharedDesktopStore()
  const base = resolveWindowState(store.getWindowState(), {
    all: () => screen.getAllDisplays().map((d) => d.workArea),
    primary: () => screen.getPrimaryDisplay().workArea,
    matching: (bounds) => screen.getDisplayMatching(bounds).workArea
  })
  const icon = nativeImage.createFromPath(resolveIconPath(mainDir))
  const initialColorTheme = store.getPrefs().colorTheme
  const themeColors = resolveDesktopThemeWindowColors(initialColorTheme)
  const win = new BrowserWindow({
    ...(base.x !== undefined ? { x: base.x + 28 } : {}),
    ...(base.y !== undefined ? { y: base.y + 28 } : {}),
    width: base.width,
    height: base.height,
    minWidth: 680,
    minHeight: 500,
    show: process.env["OA_SMOKE_EXIT"] !== "1",
    autoHideMenuBar: true,
    title: "OpenAgents",
    backgroundColor: themeColors.backgroundColor,
    ...(icon.isEmpty() ? {} : { icon }),
    ...platformWindowFrame(initialColorTheme),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  })
  attachNativeContextMenu(win)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isRendererUrl(url)) safeOpenExternal(url)
    return { action: "deny" }
  })
  win.webContents.on("will-navigate", (event, url) => {
    if (!isRendererUrl(url)) {
      event.preventDefault()
      safeOpenExternal(url)
    }
  })
  if (!protocolRegistered) {
    protocolRegistered = true
    installDesktopCspHeaders()
    installDesktopMediaPermissionHandlers()
    registerRendererProtocol(path.join(mainDir, "../renderer"))
  }
  loadRendererWindow(win, "index.html")
  return win
}

export function getEarlyWindow(): BrowserWindow | null {
  return earlyWindow && !earlyWindow.isDestroyed() ? earlyWindow : null
}

export function isEarlyWindowClosed(): boolean {
  return earlyClosed
}
