// Firm reason: 6 (Electron IPC channel definitions shared across main, preload, and renderer).
export const OA_IPC = {
  MESSAGE: "oa:desktop:message",
  EVENT: "oa:desktop:event",
  ACK: "oa:desktop:ack",
  RPC: "oa:desktop:rpc",
  FOCUS: "oa:desktop:focus",
  SHORTCUT: "oa:desktop:shortcut",
  GET_INITIAL_STATE: "oa:desktop:initial-state",
  IDE_INVOKE: "oa:desktop:ide-invoke",
  IDE_EVENT: "oa:desktop:ide-event"
} as const

export type DesktopOsName = "macos" | "linux" | "windows"

export type DesktopIdeTab = "files" | "review" | "terminal" | "context"

export interface DesktopInitialState {
  readonly os: DesktopOsName
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
  readonly version: string
  readonly channel: string
}

export interface DesktopAckPayload {
  readonly id: string
  readonly accepted: boolean
}

export interface DesktopRpcPayload {
  readonly id: string
  readonly result: Record<string, unknown>
}

export interface DesktopIdeInvokeRequest {
  readonly method: string
  readonly params?: Record<string, unknown> | undefined
}
