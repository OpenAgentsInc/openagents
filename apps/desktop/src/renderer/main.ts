// Firm reason: 6 (Electron renderer bootstrap gluing preload IPC bridge to OpenAgents @effect/ui BareApp).
import "../../../../web/src/styles.bare.css"
import "./electron.css"
import {
  dispatchBareInferenceTelemetry,
  dispatchBareNewChat,
  dispatchBareOpenModelPicker,
  dispatchBareToggleInferenceHud,
  dispatchBareToggleSidebar,
  ensureNativeDispatchers
} from "../../../../web/src/client/BareApp.ts"
import {
  dispatchDesktopIdeShortcut,
  type IdeShortcutAction
} from "../../../../web/src/client/components/DesktopIdeWorkbench.ts"
import type {
  DesktopAckPayload,
  DesktopInitialState,
  DesktopRpcPayload,
  InferenceTelemetryFrame
} from "../shared/ipc.ts"

interface ElectronBridgeApi {
  readonly platform: string
  readonly initialState: Promise<DesktopInitialState>
  readonly postMessage: (payload: unknown) => void
  readonly onEvent: (listener: (event: unknown) => void) => () => void
  readonly onAck: (listener: (payload: DesktopAckPayload) => void) => () => void
  readonly onRpc: (listener: (payload: DesktopRpcPayload) => void) => () => void
  readonly onFocus: (listener: () => void) => () => void
  readonly onShortcut: (listener: (action: string) => void) => () => void
  readonly onInferenceTelemetry?: (listener: (frame: InferenceTelemetryFrame) => void) => () => void
}

interface ElectronRendererWindow extends Window {
  readonly electron?: ElectronBridgeApi
  __oaDesktopPostMessage?: (payload: unknown) => void
  __oaBareEvent?: (raw: unknown) => void
  __oaBareAck?: (id: string, accepted: boolean) => void
  __oaBareRpc?: (id: string, result: unknown) => void
  __oaBareFocus?: () => void
  __oaBareInitialCwd?: unknown
  __oaInferenceTelemetryWired?: boolean
}

const win = window as unknown as ElectronRendererWindow
const electronApi = win.electron

if (electronApi) {
  const osAttr =
    electronApi.platform === "darwin"
      ? "macos"
      : electronApi.platform === "win32"
        ? "windows"
        : "linux"
  document.documentElement.setAttribute("data-desktop-os", osAttr)
  document.documentElement.setAttribute("data-desktop-host", "electron")

  win.__oaDesktopPostMessage = (payload: unknown) => {
    electronApi.postMessage(payload)
  }

  ensureNativeDispatchers()

  electronApi.onEvent((event) => {
    win.__oaBareEvent?.(event)
  })
  electronApi.onAck(({ id, accepted }) => {
    win.__oaBareAck?.(id, accepted)
  })
  electronApi.onRpc(({ id, result }) => {
    win.__oaBareRpc?.(id, result)
  })
  electronApi.onFocus(() => {
    win.__oaBareFocus?.()
  })
  if (typeof electronApi.onInferenceTelemetry === "function") {
    win.__oaInferenceTelemetryWired = true
    electronApi.onInferenceTelemetry((frame) => {
      dispatchBareInferenceTelemetry(frame)
    })
  }
  electronApi.onShortcut((action) => {
    if (action === "new-chat") dispatchBareNewChat()
    else if (action === "toggle-sidebar") dispatchBareToggleSidebar()
    else if (action === "choose-model") dispatchBareOpenModelPicker()
    else if (action === "toggle-inference-hud") dispatchBareToggleInferenceHud()
    else if (
      action === "toggle-panel" ||
      action === "panel-files" ||
      action === "panel-review" ||
      action === "panel-terminal" ||
      action === "panel-context" ||
      action === "command-palette" ||
      action === "open-settings" ||
      action === "open-btw"
    ) {
      dispatchDesktopIdeShortcut(action as IdeShortcutAction)
    }
  })

  void electronApi.initialState.then((state) => {
    document.documentElement.setAttribute("data-desktop-os", state.os)
    if (state.cwd) {
      const payload = { kind: "cwd", cwd: state.cwd, recentCwds: state.recentCwds }
      win.__oaBareInitialCwd = payload
      win.__oaBareEvent?.(payload)
    }
  })
}

// Mount the canonical @effect/ui Institute Noir BareApp after the Electron bridge is installed.
void import("../../../../web/src/client/entry.bare.ts")
