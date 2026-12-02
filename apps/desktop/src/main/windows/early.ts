// Firm reason: 6 (Electron window-first early BrowserWindow creation, synchronous bootstrap state & native shell IPC).
import {
  DESKTOP_BRIDGE_VERSION,
  serializeDesktopBootstrapArg,
  type DesktopBootstrapState,
  type DesktopBootstrapTheme,
  type DesktopNativeThemeSnapshot
} from "@openagentsinc/shared/electron-bridge.ts"
import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  shell,
  systemPreferences
} from "electron"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { OA_IPC } from "../../shared/ipc.ts"
import { attachNativeContextMenu, revealInFileManager } from "../native.ts"
import { defaultDesktopHaptics } from "../native/haptics.ts"
import { loadPersistedCwdState } from "../state.ts"
import { getSharedDesktopStore } from "../storage.ts"
import { formatDesktopDisplayVersion, readStampedBuildInfo } from "../updater-error.ts"
import {
  openCommandPaletteMenu,
  registerGlobalCommandPaletteShortcut,
  unregisterGlobalCommandPaletteShortcut
} from "./commandPalette.ts"
import { installDesktopCspHeaders } from "./csp.ts"
import {
  applyColorThemeToAllWindows,
  applyColorThemeToBrowserWindow,
  currentDesktopOs,
  isValidDesktopColorTheme,
  platformWindowFrame,
  resolveDesktopThemeWindowColors
} from "./defaults.ts"
import { cancelRendererAssetsServed, registerRendererProtocol } from "./protocol.ts"
import {
  isRendererUrl,
  isTrustedIpcSender,
  loadRendererWindow,
  resolveInitialRendererOrigin
} from "./scheme.ts"
import { manageWindowState, readWindowState, resolveWindowState } from "./window-state.ts"

let earlyWindow: BrowserWindow | null = null
let earlyClosed = false
let protocolRegistered = false
let shellIpcRegistered = false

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

function readNativeThemeSnapshot(): DesktopNativeThemeSnapshot {
  return {
    shouldUseDarkColors: Boolean(nativeTheme?.shouldUseDarkColors),
    shouldUseHighContrastColors: Boolean(nativeTheme?.shouldUseHighContrastColors),
    shouldDifferentiateWithoutColor: Boolean(
      (nativeTheme as unknown as { shouldDifferentiateWithoutColor?: boolean })
        ?.shouldDifferentiateWithoutColor
    )
  }
}

function resolveInitialThemeSnapshot(): DesktopBootstrapTheme {
  const store = getSharedDesktopStore()
  const persisted = store.getThemeSnapshot?.() ?? null
  if (persisted) {
    return persisted
  }
  const colorTheme = store.getPrefs().colorTheme
  const resolved = resolveDesktopThemeWindowColors(colorTheme)
  return {
    id: resolved.id,
    isDark: resolved.polarity === "dark",
    backgroundColor: resolved.backgroundColor,
    symbolColor: resolved.symbolColor
  }
}

export function buildDesktopBootstrapState(): DesktopBootstrapState {
  const initialCwd = loadPersistedCwdState()
  const rawChannel = String(import.meta.env.OA_CHANNEL ?? "prod")
  const buildIdentity = readStampedBuildInfo(app.isPackaged ? process.resourcesPath : undefined, {
    channel: rawChannel === "dev" ? "dev" : "production",
    version: String(import.meta.env.OA_VERSION ?? "").trim() || app.getVersion(),
    build: Number.parseInt(String(import.meta.env.OA_BUILD ?? "0"), 10) || 0,
    commit: String(import.meta.env.OA_COMMIT ?? "")
  })
  const isDevBuild =
    !app.isPackaged ||
    buildIdentity.channel === "dev" ||
    String(import.meta.env.OA_IS_DEV_BUILD ?? "") === "true"
  const appVersionLabel = formatDesktopDisplayVersion(buildIdentity, isDevBuild)
  const theme = resolveInitialThemeSnapshot()
  const systemLocale = typeof app.getLocale === "function" ? app.getLocale() || "en-US" : "en-US"

  return {
    bridgeVersion: DESKTOP_BRIDGE_VERSION,
    origin: resolveInitialRendererOrigin("index.html"),
    os: currentDesktopOs(),
    version: buildIdentity.version,
    channel: buildIdentity.channel,
    commit: buildIdentity.commit,
    isDevBuild,
    appVersionLabel,
    cwd: initialCwd.cwd,
    recentCwds: initialCwd.recentCwds,
    theme,
    nativeTheme: readNativeThemeSnapshot(),
    navigation: {
      canGoBack: false,
      canGoForward: false
    },
    systemLocale
  }
}

function broadcastToTrustedWindows(channel: string, payload?: unknown): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      if (!isRendererUrl(win.webContents.getURL())) continue
      if (payload === undefined) {
        win.webContents.send(channel)
      } else {
        win.webContents.send(channel, payload)
      }
    }
  } catch {
    // ignore in unit tests
  }
}

function attachWindowChromeEvents(win: BrowserWindow): void {
  const sendNavState = () => {
    if (win.isDestroyed()) return
    const nav = win.webContents.navigationHistory
    win.webContents.send(OA_IPC.NAV_STATE_CHANGE, {
      canGoBack: Boolean(nav?.canGoBack()),
      canGoForward: Boolean(nav?.canGoForward())
    })
  }

  win.on("enter-full-screen", () => {
    if (!win.isDestroyed()) win.webContents.send(OA_IPC.FULL_SCREEN_CHANGE, true)
  })
  win.on("leave-full-screen", () => {
    if (!win.isDestroyed()) win.webContents.send(OA_IPC.FULL_SCREEN_CHANGE, false)
  })
  win.webContents.on("did-navigate", sendNavState)
  win.webContents.on("did-navigate-in-page", sendNavState)
}

function registerShellIpcHandlers(): void {
  if (shellIpcRegistered) return
  shellIpcRegistered = true

  ipcMain.on(OA_IPC.UPDATE_TRAFFIC_LIGHT_POSITION, (event, pos: unknown) => {
    if (!isTrustedIpcSender(event) || process.platform !== "darwin") return
    if (typeof pos !== "object" || pos === null) return
    const { x, y } = pos as { x?: unknown; y?: unknown }
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
      return
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed() && typeof win.setWindowButtonPosition === "function") {
      win.setWindowButtonPosition({ x: Math.round(x), y: Math.round(y) })
    }
  })

  ipcMain.on(OA_IPC.TITLEBAR_DOUBLE_CLICK, (event) => {
    if (!isTrustedIpcSender(event)) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (process.platform === "darwin") {
      const action = systemPreferences.getUserDefault("AppleActionOnDoubleClick", "string")
      if (action === "Minimize") {
        win.minimize()
        return
      }
      if (action === "None") return
    }
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })

  ipcMain.on(OA_IPC.SET_FULL_SCREEN, (event, fullScreen: unknown) => {
    if (!isTrustedIpcSender(event) || typeof fullScreen !== "boolean") return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      win.setFullScreen(fullScreen)
    }
  })

  ipcMain.on(OA_IPC.OPEN_NEW_WINDOW, (event) => {
    if (!isTrustedIpcSender(event)) return
    createAdditionalWindow()
  })

  ipcMain.on(OA_IPC.OPEN_COMMAND_MENU, (event) => {
    if (!isTrustedIpcSender(event)) return
    openCommandPaletteMenu()
  })

  ipcMain.on(OA_IPC.SET_DOCK_BADGE, (event, text: unknown) => {
    if (!isTrustedIpcSender(event) || typeof text !== "string") return
    if (process.platform === "darwin" && app.dock && typeof app.dock.setBadge === "function") {
      app.dock.setBadge(text.slice(0, 16))
    }
  })

  ipcMain.on(OA_IPC.REPORT_THEME_CHANGE, (event, raw: unknown) => {
    if (!isTrustedIpcSender(event)) return
    if (typeof raw !== "object" || raw === null) return
    const rec = raw as Record<string, unknown>
    const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
    const isDark = typeof rec["isDark"] === "boolean" ? rec["isDark"] : true
    const backgroundColor =
      typeof rec["backgroundColor"] === "string" && /^#[0-9a-f]{6}$/i.test(rec["backgroundColor"].trim())
        ? rec["backgroundColor"].trim()
        : ""
    const symbolColor =
      typeof rec["symbolColor"] === "string" && /^#[0-9a-f]{6}$/i.test(rec["symbolColor"].trim())
        ? rec["symbolColor"].trim()
        : ""
    if (!id || !backgroundColor || !symbolColor) return

    const store = getSharedDesktopStore()
    store.saveThemeSnapshot?.({ id, isDark, backgroundColor, symbolColor })
    if (isValidDesktopColorTheme(id)) {
      store.savePrefs({ colorTheme: id })
    }
    applyColorThemeToAllWindows(id, { isDark, backgroundColor, symbolColor })
  })

  ipcMain.on(OA_IPC.NAV_GO_BACK, (event) => {
    if (!isTrustedIpcSender(event)) return
    const nav = event.sender.navigationHistory
    if (nav?.canGoBack()) nav.goBack()
  })

  ipcMain.on(OA_IPC.NAV_GO_FORWARD, (event) => {
    if (!isTrustedIpcSender(event)) return
    const nav = event.sender.navigationHistory
    if (nav?.canGoForward()) nav.goForward()
  })

  ipcMain.handle(OA_IPC.REVEAL_IN_FILE_MANAGER, (event, targetPath: unknown) => {
    if (!isTrustedIpcSender(event) || typeof targetPath !== "string") return false
    return revealInFileManager(targetPath)
  })

  ipcMain.on(OA_IPC.PERFORM_HAPTIC, (event, type: unknown) => {
    if (!isTrustedIpcSender(event)) return
    defaultDesktopHaptics.perform(type)
  })

  registerGlobalCommandPaletteShortcut()
  try {
    app.on("will-quit", () => {
      unregisterGlobalCommandPaletteShortcut()
    })
  } catch {
    // ignore in headless stubs
  }

  try {
    nativeTheme.on("updated", () => {
      broadcastToTrustedWindows(OA_IPC.NATIVE_THEME_CHANGE, readNativeThemeSnapshot())
    })
  } catch {
    // ignore in headless stubs
  }

  try {
    powerMonitor.on("suspend", () => {
      broadcastToTrustedWindows(OA_IPC.SYSTEM_SUSPEND)
    })
    powerMonitor.on("resume", () => {
      broadcastToTrustedWindows(OA_IPC.SYSTEM_RESUME)
    })
  } catch {
    // ignore in headless stubs
  }
}

/**
 * Creates and displays the first OpenAgents window immediately upon `app.whenReady()`
 * with persisted background color and synchronous `--oa-desktop-state=` bootstrap so
 * frame 0 renders with zero flash before heavy services load.
 */
export function createEarlyWindow(): BrowserWindow {
  registerShellIpcHandlers()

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
  const bootstrapState = buildDesktopBootstrapState()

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
    backgroundColor: bootstrapState.theme.backgroundColor,
    ...(icon.isEmpty() ? {} : { icon }),
    ...platformWindowFrame(bootstrapState.theme.id),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      additionalArguments: [serializeDesktopBootstrapArg(bootstrapState)],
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
  applyColorThemeToBrowserWindow(win, bootstrapState.theme.id, bootstrapState.theme)
  attachNativeContextMenu(win)
  attachWindowChromeEvents(win)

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
    registerRendererProtocol(path.join(mainDir, "../renderer"))
  }
  loadRendererWindow(win, "index.html")
  return win
}

/**
 * Opens an additional independent OpenAgents window (File -> New Window / Cmd+Shift+N).
 */
export function createAdditionalWindow(): BrowserWindow {
  registerShellIpcHandlers()

  const mainDir = path.dirname(fileURLToPath(import.meta.url))
  const store = getSharedDesktopStore()
  const base = resolveWindowState(store.getWindowState(), {
    all: () => screen.getAllDisplays().map((d) => d.workArea),
    primary: () => screen.getPrimaryDisplay().workArea,
    matching: (bounds) => screen.getDisplayMatching(bounds).workArea
  })
  const icon = nativeImage.createFromPath(resolveIconPath(mainDir))
  const bootstrapState = buildDesktopBootstrapState()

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
    backgroundColor: bootstrapState.theme.backgroundColor,
    ...(icon.isEmpty() ? {} : { icon }),
    ...platformWindowFrame(bootstrapState.theme.id),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      additionalArguments: [serializeDesktopBootstrapArg(bootstrapState)],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  })
  applyColorThemeToBrowserWindow(win, bootstrapState.theme.id, bootstrapState.theme)
  attachNativeContextMenu(win)
  attachWindowChromeEvents(win)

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
