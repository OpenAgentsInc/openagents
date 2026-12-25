// Firm reason: 6 (Electron window-first early BrowserWindow creation, synchronous bootstrap state & native shell IPC).
import {
  DESKTOP_BRIDGE_VERSION,
  serializeDesktopBootstrapArg,
  type DesktopBootstrapState,
  type DesktopBootstrapTheme,
  type DesktopNativeThemeSnapshot
} from "@openagentsinc/shared/electron-bridge.ts"
import * as electronNs from "electron"
import type { BrowserWindow as BrowserWindowInstance } from "electron"

const el = (): typeof import("electron") =>
  "default" in electronNs && (electronNs as { readonly default?: unknown }).default
    ? ((electronNs as { readonly default: typeof import("electron") }).default)
    : (electronNs as typeof import("electron"))
type BrowserWindow = BrowserWindowInstance
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { fileURLToPath } from "node:url"
import {
  OA_IPC,
  validateGrantMcpSubframeGestureRequest,
  validateMcpAppBridgeInitRequest,
  validateRegisterInlineMcpAppHtmlRequest,
  validateThemeChangePayload,
  validateTrafficLightPositionPayload,
  type DesktopRegisterInlineMcpAppHtmlResult,
  type McpAppFrameProcessIdentity
} from "../../shared/ipc.ts"
import { registerArtifactProtocol } from "../artifacts/artifactProtocol.ts"
import {
  DesktopMcpAppRegistry,
  getSharedDesktopMcpAppRegistry,
  registerMcpAppProtocol
} from "../mcp/mcpAppProtocol.ts"
import {
  DesktopMcpAppWatchdog,
  findMatchingMcpSubframe,
  getSharedDesktopMcpAppWatchdog,
  isMcpAppSourceUrl,
  resetSharedDesktopMcpAppWatchdogForTests,
  type WatchdogFrameLike
} from "../mcp/mcpAppWatchdog.ts"
import { registerDesktopCoalesceBinaryIpcHandlers } from "../ipc/coalesceBinaryIpc.ts"
import { attachNativeContextMenu, revealInFileManager } from "../native.ts"
import { defaultDesktopHaptics } from "../native/haptics.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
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
const createdWindows = new Set<BrowserWindow>()
let appWindowCreatedListener: ((win: BrowserWindow) => void) | null = null

export interface CreateAppBrowserWindowOptions {
  readonly kind?: "primary" | "additional" | undefined
  readonly offsetPx?: number | undefined
  readonly entryHtml?: string | undefined
  readonly title?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly onCreated?: ((win: BrowserWindow) => void) | undefined
}

export function setAppWindowCreatedListener(
  listener: ((win: BrowserWindow) => void) | null
): void {
  appWindowCreatedListener = listener
  if (!listener) return
  for (const win of Array.from(createdWindows)) {
    if (!win.isDestroyed()) {
      listener(win)
    } else {
      createdWindows.delete(win)
    }
  }
}

export function resetEarlyWindowsForTests(): void {
  earlyWindow = null
  earlyClosed = false
  protocolRegistered = false
  shellIpcRegistered = false
  createdWindows.clear()
  appWindowCreatedListener = null
  resetSharedDesktopMcpAppWatchdogForTests()
}

export interface McpBridgeInitIpcEventLike {
  readonly senderFrame?: WatchdogFrameLike | null | undefined
  readonly sender?: {
    readonly isDestroyed?: (() => boolean) | undefined
    readonly send?: ((channel: string, ...args: Array<unknown>) => void) | undefined
    readonly getOSProcessId?: (() => number) | undefined
    readonly getProcessId?: (() => number) | undefined
    readonly mainFrame?: WatchdogFrameLike | null | undefined
  } | null | undefined
}

/**
 * Enforces `frame.processId !== appPage.processId` out-of-process verification on the
 * Desktop `OA_IPC.MCP_APP_BRIDGE_INIT` boundary before delivering MCP App bridge init.
 * When invoked from the host `mainFrame` (`window.OpenAgentsDesktop.initMcpAppBridge`),
 * resolves the target child `WebFrameMain` from `mainFrame.framesInSubtree`.
 */
export function handleMcpAppBridgeInitIpc(
  event: McpBridgeInitIpcEventLike | null | undefined,
  raw: unknown,
  watchdog: DesktopMcpAppWatchdog = getSharedDesktopMcpAppWatchdog()
):
  | {
      readonly ok: true
      readonly serialized: string
      readonly displayMode: string
      readonly availableDisplayModes: ReadonlyArray<string>
    }
  | {
      readonly ok: false
      readonly error: string
      readonly reason: string
    } {
  const mainFrame = event?.sender?.mainFrame
  if (!mainFrame || !isRendererUrl(mainFrame.url)) {
    return {
      ok: false,
      error: "Untrusted host page.",
      reason: "untrusted_host_page"
    }
  }
  const validated = validateMcpAppBridgeInitRequest(raw)
  if (!validated) {
    return {
      ok: false,
      error: "Invalid bridge init payload.",
      reason: "invalid_payload"
    }
  }

  const rawSenderFrame = event?.senderFrame
  const invokedFromMainFrame =
    !rawSenderFrame ||
    rawSenderFrame === mainFrame ||
    !isMcpAppSourceUrl(rawSenderFrame.url)

  const targetGuestFrame: WatchdogFrameLike | null = invokedFromMainFrame
    ? findMatchingMcpSubframe(mainFrame, validated.frameUrl)
    : rawSenderFrame

  if (!targetGuestFrame) {
    return {
      ok: false,
      error: "MCP guest frame missing.",
      reason: "guest_frame_not_found"
    }
  }

  const frameIdentity: McpAppFrameProcessIdentity = {
    processId: typeof targetGuestFrame.processId === "number" ? targetGuestFrame.processId : -1,
    ...(typeof targetGuestFrame.osProcessId === "number"
      ? { osProcessId: targetGuestFrame.osProcessId }
      : {}),
    url: targetGuestFrame.url ?? validated.frameUrl ?? ""
  }
  const hostOsPid =
    typeof mainFrame.osProcessId === "number"
      ? mainFrame.osProcessId
      : typeof event?.sender?.getOSProcessId === "function"
        ? event.sender.getOSProcessId()
        : undefined
  const hostProcessId =
    typeof mainFrame.processId === "number"
      ? mainFrame.processId
      : typeof event?.sender?.getProcessId === "function"
        ? event.sender.getProcessId()
        : -1
  const appPageIdentity: McpAppFrameProcessIdentity = {
    processId: hostProcessId,
    ...(typeof hostOsPid === "number" ? { osProcessId: hostOsPid } : {}),
    url: mainFrame.url ?? ""
  }

  const outcome = watchdog.verifyAndGateBridgeInit({
    frame: frameIdentity,
    appPage: appPageIdentity,
    requestId: validated.requestId,
    displayMode: validated.displayMode,
    notifyHost: (record) => {
      if (!event?.sender?.isDestroyed?.()) {
        event?.sender?.send?.(OA_IPC.MCP_APP_TERMINATED, record)
      }
    }
  })

  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error.message,
      reason: outcome.error.reason
    }
  }
  return {
    ok: true,
    serialized: outcome.serialized,
    displayMode: outcome.displayMode,
    availableDisplayModes: outcome.availableDisplayModes
  }
}

export const EARLY_WINDOW_READY_TO_SHOW_FALLBACK_MS = 300

export function handleRegisterInlineMcpAppHtmlIpc(
  event: McpBridgeInitIpcEventLike | null | undefined,
  raw: unknown,
  registry: DesktopMcpAppRegistry = getSharedDesktopMcpAppRegistry()
): DesktopRegisterInlineMcpAppHtmlResult {
  if (!isTrustedIpcSender(event as Parameters<typeof isTrustedIpcSender>[0])) {
    return {
      ok: false,
      error: "Untrusted host sender.",
      reason: "untrusted_host_sender"
    }
  }
  const validated = validateRegisterInlineMcpAppHtmlRequest(raw)
  if (!validated.ok) {
    return {
      ok: false,
      error: validated.error,
      reason: "invalid_payload"
    }
  }
  const registered = registry.registerInlineHtml(validated.value)
  return {
    ok: true,
    url: registered.url,
    frameUrl: registered.url,
    namespace: registered.namespace,
    panelId: registered.panelId
  }
}

export function handleGrantMcpSubframeGestureIpc(
  event: McpBridgeInitIpcEventLike | null | undefined,
  raw: unknown,
  watchdog: DesktopMcpAppWatchdog = getSharedDesktopMcpAppWatchdog()
): { readonly ok: boolean } {
  if (!isTrustedIpcSender(event as Parameters<typeof isTrustedIpcSender>[0])) {
    return { ok: false }
  }
  const validated = validateGrantMcpSubframeGestureRequest(raw)
  if (!validated) {
    return { ok: false }
  }
  watchdog.grantSubframeGesture(validated.appId)
  return { ok: true }
}

function resolveIconPath(mainDir: string): string {
  const iconName = process.platform === "win32" ? "icon.ico" : "icon.png"
  if (el().app.isPackaged) {
    return path.join(process.resourcesPath, "app.asar", "resources", "icons", iconName)
  }
  return path.join(mainDir, "../../resources/icons", iconName)
}

function safeOpenExternal(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
      void el().shell.openExternal(parsed.toString())
    }
  } catch (err) { recordNonFatalError("desktop/early-window", err, "open-external-url") }
}

function readNativeThemeSnapshot(): DesktopNativeThemeSnapshot {
  const nt = (el() as Partial<typeof import("electron")>).nativeTheme
  return {
    shouldUseDarkColors: Boolean(nt?.shouldUseDarkColors),
    shouldUseHighContrastColors: Boolean(nt?.shouldUseHighContrastColors),
    shouldDifferentiateWithoutColor: Boolean(
      (nt as unknown as { shouldDifferentiateWithoutColor?: boolean })
        ?.shouldDifferentiateWithoutColor
    )
  }
}

function resolveInitialThemeSnapshot(): DesktopBootstrapTheme {
  const store = getSharedDesktopStore()
  // A snapshot saved by an older build may hold a light or grey ground. Keep its id, never its colours.
  const persisted = store.getThemeSnapshot?.() ?? null
  const resolved = resolveDesktopThemeWindowColors(persisted?.id ?? store.getPrefs().colorTheme)
  return {
    id: persisted?.id ?? resolved.id,
    isDark: true,
    backgroundColor: resolved.backgroundColor,
    symbolColor: resolved.symbolColor
  }
}

export function buildDesktopBootstrapState(): DesktopBootstrapState {
  const { app } = el()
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
    for (const win of el().BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      if (!isRendererUrl(win.webContents.getURL())) continue
      if (payload === undefined) {
        win.webContents.send(channel)
      } else {
        win.webContents.send(channel, payload)
      }
    }
  } catch (err) { recordNonFatalError("desktop/early-window", err, "broadcast-trusted-windows") }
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
  const { ipcMain } = el()

  ipcMain.on(OA_IPC.UPDATE_TRAFFIC_LIGHT_POSITION, (event, pos: unknown) => {
    if (!isTrustedIpcSender(event) || process.platform !== "darwin") return
    const validatedPos = validateTrafficLightPositionPayload(pos)
    if (!validatedPos) return
    const win = el().BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed() && typeof win.setWindowButtonPosition === "function") {
      win.setWindowButtonPosition(validatedPos)
    }
  })

  ipcMain.on(OA_IPC.TITLEBAR_DOUBLE_CLICK, (event) => {
    if (!isTrustedIpcSender(event)) return
    const win = el().BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (process.platform === "darwin") {
      const action = el().systemPreferences.getUserDefault("AppleActionOnDoubleClick", "string")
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
    const win = el().BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      win.setFullScreen(fullScreen)
    }
  })

  ipcMain.on(OA_IPC.OPEN_NEW_WINDOW, (event) => {
    if (!isTrustedIpcSender(event)) return
    createAppBrowserWindow({ kind: "additional" })
  })

  ipcMain.on(OA_IPC.OPEN_COMMAND_MENU, (event) => {
    if (!isTrustedIpcSender(event)) return
    openCommandPaletteMenu()
  })

  ipcMain.on(OA_IPC.SET_DOCK_BADGE, (event, text: unknown) => {
    if (!isTrustedIpcSender(event) || typeof text !== "string") return
    const { app } = el()
    if (process.platform === "darwin" && app.dock && typeof app.dock.setBadge === "function") {
      app.dock.setBadge(text.slice(0, 16))
    }
  })

  ipcMain.on(OA_IPC.REPORT_THEME_CHANGE, (event, raw: unknown) => {
    if (!isTrustedIpcSender(event)) return
    const validatedTheme = validateThemeChangePayload(raw)
    if (!validatedTheme) return
    const { id } = validatedTheme
    // Darklit is the only theme: keep the reported id, store and apply the Darklit colours.
    const darklit = resolveDesktopThemeWindowColors(id)

    const store = getSharedDesktopStore()
    store.saveThemeSnapshot?.({
      id,
      isDark: true,
      backgroundColor: darklit.backgroundColor,
      symbolColor: darklit.symbolColor
    })
    if (isValidDesktopColorTheme(id)) {
      store.savePrefs({ colorTheme: id })
    }
    applyColorThemeToAllWindows(id)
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

  ipcMain.handle(OA_IPC.MCP_APP_BRIDGE_INIT, (event, raw: unknown) =>
    handleMcpAppBridgeInitIpc(event, raw)
  )

  ipcMain.handle(OA_IPC.REGISTER_INLINE_MCP_APP_HTML, (event, raw: unknown) =>
    handleRegisterInlineMcpAppHtmlIpc(event, raw)
  )

  ipcMain.handle(OA_IPC.MCP_APP_GRANT_SUBFRAME_GESTURE, (event, raw: unknown) =>
    handleGrantMcpSubframeGestureIpc(event, raw)
  )

  ipcMain.on(OA_IPC.PERFORM_HAPTIC, (event, type: unknown) => {
    if (!isTrustedIpcSender(event)) return
    defaultDesktopHaptics.perform(type)
  })

  registerDesktopCoalesceBinaryIpcHandlers(ipcMain)

  registerGlobalCommandPaletteShortcut()
  try {
    el().app.on("will-quit", () => {
      unregisterGlobalCommandPaletteShortcut()
    })
  } catch (err) { recordNonFatalError("desktop/early-window", err, "will-quit-shortcut-hook") }

  try {
    el().nativeTheme.on("updated", () => {
      broadcastToTrustedWindows(OA_IPC.NATIVE_THEME_CHANGE, readNativeThemeSnapshot())
    })
  } catch (err) { recordNonFatalError("desktop/early-window", err, "native-theme-updated-hook") }

  try {
    const { powerMonitor } = el()
    powerMonitor.on("suspend", () => {
      broadcastToTrustedWindows(OA_IPC.SYSTEM_SUSPEND)
    })
    powerMonitor.on("resume", () => {
      broadcastToTrustedWindows(OA_IPC.SYSTEM_RESUME)
    })
  } catch (err) { recordNonFatalError("desktop/early-window", err, "power-monitor-resume-hook") }
}

/**
 * Unified `BrowserWindow` factory for both the initial early window and additional secondary windows
 * (`OA_IPC.OPEN_NEW_WINDOW`, `ideNewWindow`, Application Menu `File -> New Window`), guaranteeing
 * consistent security preferences, protocol setup, `OA_IPC.FULL_SCREEN_CHANGE` wiring, and
 * `DesktopWindowRegistry` registration via `setAppWindowCreatedListener`.
 */
export function createAppBrowserWindow(options?: CreateAppBrowserWindowOptions): BrowserWindow {
  registerShellIpcHandlers()
  const { app, BrowserWindow, nativeImage, screen } = el()

  const kind = options?.kind ?? "primary"
  const offsetPx = options?.offsetPx ?? 28
  const mainDir = path.dirname(fileURLToPath(import.meta.url))
  const store = getSharedDesktopStore()
  const savedWindowState =
    kind === "primary"
      ? (store.getWindowState() ?? readWindowState(path.join(app.getPath("userData"), "window-state.json")))
      : store.getWindowState()
  const state = resolveWindowState(savedWindowState, {
    all: () => screen.getAllDisplays().map((d) => d.workArea),
    primary: () => screen.getPrimaryDisplay().workArea,
    matching: (bounds) => screen.getDisplayMatching(bounds).workArea
  })

  const iconPath = resolveIconPath(mainDir)
  const icon = nativeImage.createFromPath(iconPath)

  const smokeMode = isSmokeExitEnabled() || process.env["OA_HEADLESS_E2E"] === "1"
  const bootstrapState = buildDesktopBootstrapState()
  const x =
    state.x !== undefined ? (kind === "additional" ? state.x + offsetPx : state.x) : undefined
  const y =
    state.y !== undefined ? (kind === "additional" ? state.y + offsetPx : state.y) : undefined

  const win = new BrowserWindow({
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    width: options?.width ?? state.width,
    height: options?.height ?? state.height,
    minWidth: 680,
    minHeight: 500,
    show: false,
    paintWhenInitiallyHidden: true,
    autoHideMenuBar: true,
    title: options?.title ?? "OpenAgents",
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

  let revealed = false
  let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null
  const clearRevealFallbackTimer = () => {
    if (revealFallbackTimer !== null) {
      clearTimeout(revealFallbackTimer)
      revealFallbackTimer = null
    }
  }
  const revealWindowAtomically = () => {
    if (revealed) return
    revealed = true
    clearRevealFallbackTimer()
    if (smokeMode || win.isDestroyed()) return
    if (kind === "primary" && state.isMaximized && typeof win.maximize === "function") {
      win.maximize()
    }
    if (typeof win.show === "function") {
      win.show()
    }
  }

  if (kind === "primary") {
    manageWindowState(win, (next) => store.saveWindowState(next))
  }

  if (!smokeMode) {
    win.once("ready-to-show", revealWindowAtomically)
    revealFallbackTimer = setTimeout(
      revealWindowAtomically,
      EARLY_WINDOW_READY_TO_SHOW_FALLBACK_MS
    )
    revealFallbackTimer.unref?.()
  }

  applyColorThemeToBrowserWindow(win, bootstrapState.theme.id, bootstrapState.theme)
  attachNativeContextMenu(win)
  attachWindowChromeEvents(win)
  const detachMcpWatchdog = getSharedDesktopMcpAppWatchdog().attachToHostWindow(win)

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

  createdWindows.add(win)
  win.once("closed", () => {
    clearRevealFallbackTimer()
    detachMcpWatchdog()
    createdWindows.delete(win)
    if (earlyWindow === win) {
      earlyWindow = null
      earlyClosed = true
      cancelRendererAssetsServed()
    }
  })

  if (kind === "primary") {
    earlyWindow = win
    earlyClosed = false
  }

  if (!protocolRegistered) {
    protocolRegistered = true
    installDesktopCspHeaders()
    registerRendererProtocol(path.join(mainDir, "../renderer"))
    registerArtifactProtocol()
    registerMcpAppProtocol()
  }

  options?.onCreated?.(win)
  appWindowCreatedListener?.(win)

  loadRendererWindow(win, options?.entryHtml ?? "index.html")
  return win
}

/**
 * Creates and displays the first OpenAgents window immediately upon `app.whenReady()`
 * with persisted background color and synchronous `--oa-desktop-state=` bootstrap so
 * frame 0 renders with zero flash before heavy services load.
 */
export function createEarlyWindow(): BrowserWindow {
  return createAppBrowserWindow({ kind: "primary" })
}

/**
 * Opens an additional independent OpenAgents window (File -> New Window / Cmd+Shift+N).
 */
export function createAdditionalWindow(): BrowserWindow {
  return createAppBrowserWindow({ kind: "additional" })
}

export function getEarlyWindow(): BrowserWindow | null {
  return earlyWindow && !earlyWindow.isDestroyed() ? earlyWindow : null
}

export function isEarlyWindowClosed(): boolean {
  return earlyClosed
}
