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
import { CURRENT_PROTOCOL_VERSION } from "@openagentsinc/worlds"
import { contextBridge, ipcRenderer, webUtils } from "electron"
import {
  OA_IPC,
  type DesktopAckPayload,
  type DesktopInitialState,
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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function resolveTrustedBootstrapState(): DesktopBootstrapState | null {
  if (!process.isMainFrame) return null
  const parsed = parseDesktopBootstrapArg(process.argv)
  const href = typeof window !== "undefined" ? window.location.href : ""
  const isLocalGameBuilderFile =
    Boolean(parsed?.isDevBuild) &&
    href.startsWith("file://") &&
    href.includes("/gamebuilder/dist/web/index.html")
  const isTrusted =
    isLocalGameBuilderFile ||
    isTrustedAppUrl(href, {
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

  const openAgentsDesktop: OpenAgentsDesktopBridge = {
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
    }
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

  const gameBuilderHost = {
    platform: "desktop" as const,
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    openWindow: (options?: { url?: string; worldId?: string; inviteCode?: string }) =>
      ipcRenderer.invoke(OA_IPC.GAMEBUILDER_OPEN, options),
    shareInvite: (payload: { title: string; text: string; url: string }) =>
      ipcRenderer.invoke(OA_IPC.GAMEBUILDER_SHARE_INVITE, payload),
    exportWorldZip: (filename: string, bytes: Uint8Array) =>
      ipcRenderer.invoke(OA_IPC.GAMEBUILDER_EXPORT_ZIP, {
        filename,
        bytesBase64: bytesToBase64(bytes)
      }),
    importWorldZip: async () => {
      const res = (await ipcRenderer.invoke(OA_IPC.GAMEBUILDER_IMPORT_ZIP)) as {
        ok?: boolean
        cancelled?: boolean
        filename?: string
        bytesBase64?: string
      } | null
      if (!res || !res.ok || !res.bytesBase64) return null
      return {
        filename: res.filename || "world.e3dworld.zip",
        bytes: base64ToBytes(res.bytesBase64)
      }
    },
    storage: {
      readWorld: (worldId: string) =>
        ipcRenderer.invoke(OA_IPC.GAMEBUILDER_STORAGE_READ, worldId) as Promise<string | null>,
      writeWorld: async (worldId: string, json: string) => {
        await ipcRenderer.invoke(OA_IPC.GAMEBUILDER_STORAGE_WRITE, { worldId, json })
      },
      listWorldIds: () =>
        ipcRenderer.invoke(OA_IPC.GAMEBUILDER_STORAGE_LIST) as Promise<ReadonlyArray<string>>,
      deleteWorld: (worldId: string) =>
        ipcRenderer.invoke(OA_IPC.GAMEBUILDER_STORAGE_DELETE, worldId) as Promise<boolean>,
      readMeta: (key: string) =>
        ipcRenderer.invoke(OA_IPC.GAMEBUILDER_STORAGE_READ_META, key) as Promise<string | null>,
      writeMeta: async (key: string, value: string) => {
        await ipcRenderer.invoke(OA_IPC.GAMEBUILDER_STORAGE_WRITE_META, { key, value })
      }
    }
  }

  contextBridge.exposeInMainWorld("OpenAgentsDesktop", openAgentsDesktop)
  contextBridge.exposeInMainWorld("electron", legacyDesktopApi)
  contextBridge.exposeInMainWorld("__OPENAGENTS_GAMEBUILDER_HOST__", gameBuilderHost)
}
