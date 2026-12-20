// Firm reason: 6 (Electron contextBridge preload script exposing origin-gated OpenAgentsDesktop bridge + legacy electron alias).
import {
  DESKTOP_BRIDGE_VERSION,
  isTrustedAppUrl,
  parseDesktopBootstrapArg,
  type DesktopBootstrapState,
  type DesktopBootstrapTheme,
  type DesktopHapticType,
  type DesktopNativeThemeSnapshot,
  type DesktopNavigationSnapshot,
  type OpenAgentsDesktopBridge
} from "@openagentsinc/shared/electron-bridge.ts"
import { contextBridge, ipcRenderer, webUtils } from "electron"
import {
  OA_IPC,
  type DesktopAckPayload,
  type DesktopInitialState,
  type DesktopMcpAppBridgeInitParams,
  type DesktopMcpAppBridgeInitResult,
  type DesktopMcpAppTerminatedEvent,
  type DesktopRegisterInlineMcpAppHtmlParams,
  type DesktopRegisterInlineMcpAppHtmlResult,
  type DesktopRpcPayload
} from "../shared/ipc.ts"
import { GENERATED_DARKLIT_TOKENS } from "../shared/generatedDarklitTokens.ts"

const fallbackBootstrapState: DesktopBootstrapState = {
  bridgeVersion: DESKTOP_BRIDGE_VERSION,
  origin: "openagents://app",
  os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
  version: "1.0.0",
  channel: "prod",
  commit: "",
  isDevBuild: false,
  appVersionLabel: "1.0.0",
  cwd: "",
  recentCwds: [],
  theme: {
    id: "darklit",
    isDark: true,
    backgroundColor: GENERATED_DARKLIT_TOKENS.void,
    symbolColor: GENERATED_DARKLIT_TOKENS.inkPrimary
  },
  nativeTheme: {
    shouldUseDarkColors: true,
    shouldUseHighContrastColors: false,
    shouldDifferentiateWithoutColor: false
  },
  navigation: {
    canGoBack: false,
    canGoForward: false
  },
  systemLocale: "en-US"
}

function resolveTrustedBootstrapState(): DesktopBootstrapState | null {
  if (!process.isMainFrame) return null
  const parsed = parseDesktopBootstrapArg(process.argv)
  const href = typeof window !== "undefined" ? window.location.href : ""
  const isTrusted = isTrustedAppUrl(href, {
      isPackaged: parsed ? !parsed.isDevBuild : true,
      channel: parsed?.channel ?? "prod",
      devOrigin: parsed && parsed.isDevBuild ? parsed.origin : undefined
    })
  if (!isTrusted) return null
  if (parsed) {
    // Allow fallback to openagents://app even if initial target origin was live https://
    const originMatches =
      window.origin === parsed.origin || window.origin === "openagents://app"
    if (originMatches) return parsed
  }
  return fallbackBootstrapState
}

export interface DesktopMcpAppPreloadSurface {
  readonly initMcpAppBridge: (
    params: DesktopMcpAppBridgeInitParams
  ) => Promise<DesktopMcpAppBridgeInitResult>
  readonly registerInlineMcpAppHtml: (
    params: DesktopRegisterInlineMcpAppHtmlParams
  ) => Promise<DesktopRegisterInlineMcpAppHtmlResult>
  readonly grantMcpSubframeGesture: (
    appId: string
  ) => Promise<{ readonly ok: boolean }>
  readonly onMcpAppTerminated: (
    listener: (record: DesktopMcpAppTerminatedEvent) => void
  ) => () => void
}

export function createDesktopMcpAppPreloadSurface(ipc: {
  readonly invoke: (channel: string, ...args: Array<unknown>) => Promise<unknown>
  readonly on: (
    channel: string,
    listener: (_ev: Electron.IpcRendererEvent, data: DesktopMcpAppTerminatedEvent) => void
  ) => unknown
  readonly removeListener: (
    channel: string,
    listener: (_ev: Electron.IpcRendererEvent, data: DesktopMcpAppTerminatedEvent) => void
  ) => unknown
}): DesktopMcpAppPreloadSurface {
  return {
    initMcpAppBridge: (params: DesktopMcpAppBridgeInitParams) =>
      ipc.invoke(OA_IPC.MCP_APP_BRIDGE_INIT, params) as Promise<DesktopMcpAppBridgeInitResult>,
    registerInlineMcpAppHtml: (params: DesktopRegisterInlineMcpAppHtmlParams) =>
      ipc.invoke(
        OA_IPC.REGISTER_INLINE_MCP_APP_HTML,
        params
      ) as Promise<DesktopRegisterInlineMcpAppHtmlResult>,
    grantMcpSubframeGesture: (appId: string) =>
      ipc.invoke(OA_IPC.MCP_APP_GRANT_SUBFRAME_GESTURE, appId) as Promise<{
        readonly ok: boolean
      }>,
    onMcpAppTerminated: (listener) => {
      const wrapped = (_ev: Electron.IpcRendererEvent, data: DesktopMcpAppTerminatedEvent) =>
        listener(data)
      ipc.on(OA_IPC.MCP_APP_TERMINATED, wrapped)
      return () => {
        ipc.removeListener(OA_IPC.MCP_APP_TERMINATED, wrapped)
      }
    }
  }
}

const trustedBootstrap = resolveTrustedBootstrapState()

if (trustedBootstrap) {
  const subscribe = <T>(
    channel: string,
    listener: (data: T) => void
  ): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: T) => listener(data)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  }

  const subscribeVoid = (channel: string, listener: () => void): (() => void) => {
    const wrapped = () => listener()
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  }

  const mcpAppSurface = createDesktopMcpAppPreloadSurface(ipcRenderer)

  const openAgentsDesktop: OpenAgentsDesktopBridge & DesktopMcpAppPreloadSurface = {
    bridgeVersion: DESKTOP_BRIDGE_VERSION,
    initialState: trustedBootstrap,
    capabilities: {
      localAgent: true,
      localIde: true,
      localPsionic: true,
      haptics: process.platform === "darwin",
      autoUpdater: true
    },
    window: {
      updateTrafficLightPosition: (pos) => {
        ipcRenderer.send(OA_IPC.UPDATE_TRAFFIC_LIGHT_POSITION, pos)
      },
      titlebarDoubleClick: () => {
        ipcRenderer.send(OA_IPC.TITLEBAR_DOUBLE_CLICK)
      },
      setFullScreen: (fullScreen) => {
        ipcRenderer.send(OA_IPC.SET_FULL_SCREEN, fullScreen)
      },
      openNewWindow: () => {
        ipcRenderer.send(OA_IPC.OPEN_NEW_WINDOW)
      },
      openCommandMenu: () => {
        ipcRenderer.send(OA_IPC.OPEN_COMMAND_MENU)
      },
      setDockBadge: (text) => {
        ipcRenderer.send(OA_IPC.SET_DOCK_BADGE, text)
      },
      onFocus: (listener) => subscribeVoid(OA_IPC.FOCUS, listener),
      onFullScreenChange: (listener) => subscribe<boolean>(OA_IPC.FULL_SCREEN_CHANGE, listener)
    },
    theme: {
      reportThemeChange: (theme: DesktopBootstrapTheme) => {
        ipcRenderer.send(OA_IPC.REPORT_THEME_CHANGE, theme)
      },
      onNativeThemeChange: (listener) =>
        subscribe<DesktopNativeThemeSnapshot>(OA_IPC.NATIVE_THEME_CHANGE, listener)
    },
    navigation: {
      goBack: () => {
        ipcRenderer.send(OA_IPC.NAV_GO_BACK)
      },
      goForward: () => {
        ipcRenderer.send(OA_IPC.NAV_GO_FORWARD)
      },
      onNavigationStateChange: (listener) =>
        subscribe<DesktopNavigationSnapshot>(OA_IPC.NAV_STATE_CHANGE, listener),
      onShortcut: (listener) => subscribe<string>(OA_IPC.SHORTCUT, listener),
      onDeepLink: (listener) => subscribe<string>(OA_IPC.DEEP_LINK, listener)
    },
    native: {
      revealInFileManager: (targetPath: string) =>
        ipcRenderer.invoke(OA_IPC.REVEAL_IN_FILE_MANAGER, targetPath) as Promise<boolean>,
      getPathForFile: (file: File): string => webUtils.getPathForFile(file),
      performHaptic: (type: DesktopHapticType) => {
        ipcRenderer.send(OA_IPC.PERFORM_HAPTIC, type)
      },
      onSystemSuspend: (listener) => subscribeVoid(OA_IPC.SYSTEM_SUSPEND, listener),
      onSystemResume: (listener) => subscribeVoid(OA_IPC.SYSTEM_RESUME, listener)
    },
    agent: {
      postMessage: (payload: unknown) => {
        ipcRenderer.send(OA_IPC.MESSAGE, payload)
      },
      onEvent: (listener) => subscribe<unknown>(OA_IPC.EVENT, listener),
      onAck: (listener) => subscribe<DesktopAckPayload>(OA_IPC.ACK, listener),
      onRpc: (listener) => subscribe<DesktopRpcPayload>(OA_IPC.RPC, listener)
    },
    ide: {
      invoke: <T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>
      ): Promise<T> => ipcRenderer.invoke(OA_IPC.IDE_INVOKE, { method, params }) as Promise<T>,
      onEvent: (listener) => subscribe<unknown>(OA_IPC.IDE_EVENT, listener)
    },
    initMcpAppBridge: mcpAppSurface.initMcpAppBridge,
    registerInlineMcpAppHtml: mcpAppSurface.registerInlineMcpAppHtml,
    grantMcpSubframeGesture: mcpAppSurface.grantMcpSubframeGesture,
    onMcpAppTerminated: mcpAppSurface.onMcpAppTerminated
  }

  // Backward-compatible `window.electron` alias backed by synchronous initialState
  const legacyInitialState: Promise<DesktopInitialState> = Promise.resolve({
    os: trustedBootstrap.os,
    cwd: trustedBootstrap.cwd,
    recentCwds: trustedBootstrap.recentCwds,
    version: trustedBootstrap.version,
    channel: trustedBootstrap.channel,
    commit: trustedBootstrap.commit,
    isDevBuild: trustedBootstrap.isDevBuild,
    appVersionLabel: trustedBootstrap.appVersionLabel,
    colorTheme: trustedBootstrap.theme.id
  })

  const legacyDesktopApi = {
    platform: process.platform,
    initialState: legacyInitialState,
    postMessage: openAgentsDesktop.agent.postMessage,
    invokeIde: openAgentsDesktop.ide.invoke,
    onIdeEvent: openAgentsDesktop.ide.onEvent,
    onEvent: openAgentsDesktop.agent.onEvent,
    onAck: openAgentsDesktop.agent.onAck,
    onRpc: openAgentsDesktop.agent.onRpc,
    onFocus: openAgentsDesktop.window.onFocus,
    onShortcut: openAgentsDesktop.navigation.onShortcut,
    getPathForFile: openAgentsDesktop.native.getPathForFile
  }

  contextBridge.exposeInMainWorld("OpenAgentsDesktop", openAgentsDesktop)
  contextBridge.exposeInMainWorld("electron", legacyDesktopApi)
}
