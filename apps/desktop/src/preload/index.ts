// Firm reason: 6 (Electron contextBridge preload script exposing secure typed IPC to BareApp + IDE workspace).
import { contextBridge, ipcRenderer, webUtils } from "electron"
import {
  OA_IPC,
  type DesktopAckPayload,
  type DesktopInitialState,
  type DesktopRpcPayload,
  type InferenceTelemetryFrame
} from "../shared/ipc.ts"

const initialStatePromise: Promise<DesktopInitialState> = ipcRenderer
  .invoke(OA_IPC.GET_INITIAL_STATE)
  .catch(() => ({
    os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
    cwd: "",
    recentCwds: [],
    version: "1.0.0",
    channel: "prod"
  }))

const desktopApi = {
  platform: process.platform,
  initialState: initialStatePromise,
  postMessage: (payload: unknown): void => {
    ipcRenderer.send(OA_IPC.MESSAGE, payload)
  },
  invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> => ipcRenderer.invoke(OA_IPC.IDE_INVOKE, { method, params }) as Promise<T>,
  onIdeEvent: (listener: (event: unknown) => void): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: unknown) => listener(data)
    ipcRenderer.on(OA_IPC.IDE_EVENT, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.IDE_EVENT, wrapped)
  },
  onInferenceTelemetry: (listener: (frame: InferenceTelemetryFrame) => void): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: InferenceTelemetryFrame) => listener(data)
    ipcRenderer.on(OA_IPC.INFERENCE_TELEMETRY, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.INFERENCE_TELEMETRY, wrapped)
  },
  onEvent: (listener: (event: unknown) => void): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: unknown) => listener(data)
    ipcRenderer.on(OA_IPC.EVENT, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.EVENT, wrapped)
  },
  onAck: (listener: (payload: DesktopAckPayload) => void): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: DesktopAckPayload) => listener(data)
    ipcRenderer.on(OA_IPC.ACK, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.ACK, wrapped)
  },
  onRpc: (listener: (payload: DesktopRpcPayload) => void): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: DesktopRpcPayload) => listener(data)
    ipcRenderer.on(OA_IPC.RPC, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.RPC, wrapped)
  },
  onFocus: (listener: () => void): (() => void) => {
    const wrapped = () => listener()
    ipcRenderer.on(OA_IPC.FOCUS, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.FOCUS, wrapped)
  },
  onShortcut: (listener: (action: string) => void): (() => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, action: string) => listener(action)
    ipcRenderer.on(OA_IPC.SHORTCUT, wrapped)
    return () => ipcRenderer.removeListener(OA_IPC.SHORTCUT, wrapped)
  },
  getPathForFile: (file: File): string => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld("electron", desktopApi)
