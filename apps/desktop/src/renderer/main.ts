// Firm reason: 6 (Electron renderer bootstrap gluing preload IPC bridge to OpenAgents @effect/ui BareApp).
import "../../../../web/src/styles.bare.css"
import "./electron.css"
import {
  dispatchBareNewChat,
  dispatchBareOpenModelPicker,
  dispatchBareToggleSidebar,
  ensureNativeDispatchers
} from "../../../../web/src/client/BareApp.ts"
import {
  applyColorTheme,
  isUiColorThemeId,
  readStoredColorTheme
} from "../../../../web/src/ui/Theme.ts"
import {
  dispatchDesktopIdeShortcut,
  type IdeShortcutAction
} from "../../../../web/src/client/components/DesktopIdeWorkbench.ts"
import { formatAppVersionLabel } from "../../../../web/src/shared/app-update.ts"
import type {
  DesktopAckPayload,
  DesktopInitialState,
  DesktopRpcPayload
} from "../shared/ipc.ts"

interface ElectronBridgeApi {
  readonly platform: string
  readonly initialState: Promise<DesktopInitialState>
  readonly postMessage: (payload: unknown) => void
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
  readonly onEvent: (listener: (event: unknown) => void) => () => void
  readonly onAck: (listener: (payload: DesktopAckPayload) => void) => () => void
  readonly onRpc: (listener: (payload: DesktopRpcPayload) => void) => () => void
  readonly onFocus: (listener: () => void) => () => void
  readonly onShortcut: (listener: (action: string) => void) => () => void
}

interface ElectronRendererWindow extends Window {
  readonly electron?: ElectronBridgeApi
  __oaDesktopPostMessage?: (payload: unknown) => void
  __oaBareEvent?: (raw: unknown) => void
  __oaBareAck?: (id: string, accepted: boolean) => void
  __oaBareRpc?: (id: string, result: unknown) => void
  __oaBareFocus?: () => void
  __oaBareInitialCwd?: unknown
  __oaBareInitialAppVersion?: string
  __oaBareInitialColorTheme?: string
}

const win = window as unknown as ElectronRendererWindow
const storedStartupTheme = readStoredColorTheme()
if (storedStartupTheme !== null) {
  applyColorTheme(storedStartupTheme, { persist: false })
}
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
  electronApi.onShortcut((action) => {
    if (action === "new-chat") dispatchBareNewChat()
    else if (action === "toggle-sidebar") dispatchBareToggleSidebar()
    else if (action === "choose-model") dispatchBareOpenModelPicker()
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
    const versionLabel =
      (typeof state.appVersionLabel === "string" && state.appVersionLabel.trim().length > 0
        ? state.appVersionLabel.trim()
        : null) ??
      formatAppVersionLabel({
        version: state.version,
        channel: state.channel,
        commit: state.commit,
        isDevBuild: state.isDevBuild
      })
    if (versionLabel) {
      win.__oaBareInitialAppVersion = versionLabel
      win.__oaBareEvent?.({ kind: "appVersion", version: versionLabel })
    }
    if (state.cwd) {
      const payload = { kind: "cwd", cwd: state.cwd, recentCwds: state.recentCwds }
      win.__oaBareInitialCwd = payload
      win.__oaBareEvent?.(payload)
    }
    if (isUiColorThemeId(state.colorTheme)) {
      win.__oaBareInitialColorTheme = state.colorTheme
      applyColorTheme(state.colorTheme, { persist: true })
      win.__oaBareEvent?.({ kind: "colorTheme", colorTheme: state.colorTheme })
    }
  })
}

// Mount the canonical @effect/ui Institute Noir BareApp after the Electron bridge is installed.
void import("../../../../web/src/client/entry.bare.ts")
