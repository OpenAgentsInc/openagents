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
  type DesktopRpcPayload,
  type DesktopStreamFrame,
  type ValidatedIdeLspQueryParams
} from "../shared/ipc.ts"
import { GENERATED_DARKLIT_TOKENS } from "../shared/generatedDarklitTokens.ts"

export const CSHM_MAGIC = "CSHM" as const
export const CSHM_VERSION = 1 as const
export const CSHM_HEADER_BYTES = 32 as const
export const CSHM_MAX_SLOT_BYTES = 67_108_864 as const
const CSHM_FLAG_PAYLOAD_CRC = 4 as const

function preloadDtypeStride(dtype: number): 0 | 1 | 2 | 4 {
  if (dtype === 0) return 1
  if (dtype === 1 || dtype === 2) return 2
  if (dtype === 3 || dtype === 4 || dtype === 5) return 4
  return 0
}

function preloadFnv1a32Step(seed: number, bytes: Uint8Array): number {
  let h = seed >>> 0
  for (let i = 0; i < bytes.byteLength; i++) {
    h = Math.imul((h ^ bytes[i]!) >>> 0, 0x01000193) >>> 0
  }
  return h >>> 0
}

export function decodePreloadCoalesceShmBuffer(framed: Uint8Array): {
  readonly generation: bigint
  readonly dtype: number
  readonly flags: number
  readonly dim0: number
  readonly dim1: number
  readonly buffer: ArrayBuffer
} {
  if (
    !(framed instanceof Uint8Array) ||
    framed.byteLength < CSHM_HEADER_BYTES ||
    framed[0] !== 0x43 ||
    framed[1] !== 0x53 ||
    framed[2] !== 0x48 ||
    framed[3] !== 0x4d
  ) {
    throw Object.assign(new Error("Invalid CSHM binary slot header."), { status: 400 })
  }
  const view = new DataView(framed.buffer, framed.byteOffset, framed.byteLength)
  const version = view.getUint16(4, true)
  const dtype = view.getUint8(6)
  const stride = preloadDtypeStride(dtype)
  const flags = view.getUint8(7)
  const generation = view.getBigUint64(8, true)
  const byteLength = view.getUint32(16, true)
  const wantCrc = view.getUint32(20, true)
  const dim0 = view.getUint32(24, true)
  const dim1 = view.getUint32(28, true)
  if (
    version !== CSHM_VERSION ||
    stride === 0 ||
    flags > 7 ||
    generation === 0n ||
    byteLength > CSHM_MAX_SLOT_BYTES ||
    byteLength % stride !== 0 ||
    framed.byteLength !== CSHM_HEADER_BYTES + byteLength
  ) {
    throw Object.assign(new Error("Malformed CSHM frame bounds, dtype, flags, or alignment."), {
      status: 400
    })
  }
  const payload = framed.subarray(CSHM_HEADER_BYTES, CSHM_HEADER_BYTES + byteLength)
  let gotCrc = preloadFnv1a32Step(0x811c9dc5, framed.subarray(0, 20))
  if ((flags & CSHM_FLAG_PAYLOAD_CRC) !== 0) {
    gotCrc = preloadFnv1a32Step(gotCrc, payload)
  }
  if (gotCrc !== wantCrc) {
    throw Object.assign(new Error("CSHM fnv1a32 integrity checksum mismatch."), { status: 400 })
  }
  const out = new Uint8Array(byteLength)
  out.set(payload)
  return {
    generation,
    dtype,
    flags,
    dim0,
    dim1,
    buffer: out.buffer
  }
}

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

export interface PreloadTransferablePortLike {
  onmessage?: ((ev: { readonly data: unknown }) => void) | null | undefined
  readonly on?: ((event: "message", listener: (arg: unknown) => void) => unknown) | undefined
  readonly postMessage: (message: unknown) => void
  readonly start?: (() => void) | undefined
  readonly close?: (() => void) | undefined
}

export function attachPreloadStreamPort(
  ipc: {
    readonly on: (
      channel: string,
      listener: (ev: { readonly ports?: ReadonlyArray<PreloadTransferablePortLike> }, meta: unknown) => void
    ) => unknown
    readonly removeListener: (
      channel: string,
      listener: (ev: { readonly ports?: ReadonlyArray<PreloadTransferablePortLike> }, meta: unknown) => void
    ) => unknown
  },
  handlers: {
    readonly onEvent: (payload: Record<string, unknown>) => void
    readonly onIdeEvent: (payload: Record<string, unknown>) => void
  }
): () => void {
  let activePort: PreloadTransferablePortLike | null = null

  const handleIncomingRaw = (port: PreloadTransferablePortLike, raw: unknown): void => {
    const data =
      raw && typeof raw === "object" && "data" in raw && !("type" in raw)
        ? (raw as { readonly data: unknown }).data
        : raw
    if (!data || typeof data !== "object") return
    const frame = data as Partial<DesktopStreamFrame>
    if (frame.type !== "stream_frame" || typeof frame.seq !== "number") return
    if (frame.payload && typeof frame.payload === "object" && !Array.isArray(frame.payload)) {
      if (frame.kind === "event") {
        handlers.onEvent(frame.payload)
      } else if (frame.kind === "ide_event") {
        handlers.onIdeEvent(frame.payload)
      }
    }
    try {
      port.postMessage({ type: "ack", seq: frame.seq })
    } catch {
      // Ignore closed port ack
    }
  }

  const onPortTransfer = (
    ev: { readonly ports?: ReadonlyArray<PreloadTransferablePortLike> }
  ): void => {
    const port = ev.ports?.[0]
    if (!port) return
    if (activePort && activePort !== port) {
      try {
        activePort.close?.()
      } catch {
        // Ignore
      }
    }
    activePort = port
    if ("onmessage" in port || typeof port.on !== "function") {
      port.onmessage = (msgEv) => {
        handleIncomingRaw(port, msgEv.data)
      }
    } else {
      port.on("message", (raw) => {
        handleIncomingRaw(port, raw)
      })
    }
    port.start?.()
    port.postMessage({ type: "ready" })
  }

  ipc.on(OA_IPC.STREAM_PORT, onPortTransfer)
  return () => {
    ipc.removeListener(OA_IPC.STREAM_PORT, onPortTransfer)
    if (activePort) {
      try {
        activePort.close?.()
      } catch {
        // Ignore
      }
      activePort = null
    }
  }
}

export interface DesktopExtendedPreloadSurface extends DesktopMcpAppPreloadSurface {
  readonly ideGitDiffAll: (params?: {
    readonly cwd?: string | undefined
    readonly mode?: "working" | "staged" | undefined
  }) => Promise<Record<string, unknown>>
  readonly ideLspHover: (
    params: ValidatedIdeLspQueryParams
  ) => Promise<Record<string, unknown>>
  readonly ideLspDefinition: (
    params: ValidatedIdeLspQueryParams
  ) => Promise<Record<string, unknown>>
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
  const agentEventListeners = new Set<(data: unknown) => void>()
  const ideEventListeners = new Set<(data: unknown) => void>()

  attachPreloadStreamPort(
    ipcRenderer as unknown as Parameters<typeof attachPreloadStreamPort>[0],
    {
      onEvent: (payload) => {
        for (const fn of [...agentEventListeners]) fn(payload)
      },
      onIdeEvent: (payload) => {
        for (const fn of [...ideEventListeners]) fn(payload)
      }
    }
  )

  const openAgentsDesktop: OpenAgentsDesktopBridge & DesktopExtendedPreloadSurface = {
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
      onEvent: (listener) => {
        agentEventListeners.add(listener)
        const unsubIpc = subscribe<unknown>(OA_IPC.EVENT, listener)
        return () => {
          agentEventListeners.delete(listener)
          unsubIpc()
        }
      },
      onAck: (listener) => subscribe<DesktopAckPayload>(OA_IPC.ACK, listener),
      onRpc: (listener) => subscribe<DesktopRpcPayload>(OA_IPC.RPC, listener)
    },
    ide: {
      invoke: <T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>
      ): Promise<T> => ipcRenderer.invoke(OA_IPC.IDE_INVOKE, { method, params }) as Promise<T>,
      onEvent: (listener) => {
        ideEventListeners.add(listener)
        const unsubIpc = subscribe<unknown>(OA_IPC.IDE_EVENT, listener)
        return () => {
          ideEventListeners.delete(listener)
          unsubIpc()
        }
      }
    },
    coalesce: {
      readBinarySlot: async (slotId, expectedGen) => {
        const normalizedGen =
          expectedGen === undefined
            ? "0"
            : typeof expectedGen === "bigint"
              ? expectedGen.toString(10)
              : String(expectedGen)
        const raw = (await ipcRenderer.invoke(OA_IPC.COALESCE_SHM_READ, {
          slotId,
          expectedGen: normalizedGen
        })) as {
          readonly ok?: boolean
          readonly status?: number
          readonly activeGen?: string
          readonly framedBytes?: Uint8Array
          readonly error?: string
        }
        if (!raw?.ok || !raw.framedBytes) {
          throw Object.assign(new Error(raw?.error ?? `SHM slot ${slotId} unavailable`), {
            status: raw?.status ?? 404,
            ...(raw?.activeGen !== undefined ? { activeGen: BigInt(raw.activeGen) } : {})
          })
        }
        return decodePreloadCoalesceShmBuffer(raw.framedBytes)
      },
      writeBinarySlot: async (params) => {
        const res = (await ipcRenderer.invoke(OA_IPC.COALESCE_SHM_WRITE, params)) as {
          readonly ok: boolean
          readonly status: number
          readonly generation?: string
          readonly error?: string
        }
        return res
      }
    },
    ideGitDiffAll: (params?: {
      readonly cwd?: string | undefined
      readonly mode?: "working" | "staged" | undefined
    }) =>
      ipcRenderer.invoke(OA_IPC.IDE_INVOKE, {
        method: "ideGitDiffAll",
        params
      }) as Promise<Record<string, unknown>>,
    ideLspHover: (params: ValidatedIdeLspQueryParams) =>
      ipcRenderer.invoke(OA_IPC.IDE_INVOKE, {
        method: "ideLspHover",
        params
      }) as Promise<Record<string, unknown>>,
    ideLspDefinition: (params: ValidatedIdeLspQueryParams) =>
      ipcRenderer.invoke(OA_IPC.IDE_INVOKE, {
        method: "ideLspDefinition",
        params
      }) as Promise<Record<string, unknown>>,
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
