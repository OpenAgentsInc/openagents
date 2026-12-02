import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import type {
  DesktopBootstrapState,
  DesktopBootstrapTheme,
  DesktopNativeThemeSnapshot,
  OpenAgentsDesktopBridge
} from "@openagentsinc/shared/electron-bridge.ts"
import {
  applyColorTheme,
  isUiColorThemeId,
  readStoredColorTheme
} from "@openagentsinc/ui/Theme.ts"
import {
  dispatchBareAck,
  dispatchBareNewChat,
  dispatchBareOpenModelPicker,
  dispatchBareRpc,
  dispatchBareToggleSidebar,
  dispatchBareWorkerEvent,
  ensureNativeDispatchers,
  focusBareInput
} from "../bare/bridge.ts"
import {
  dispatchDesktopIdeShortcut,
  type IdeShortcutAction
} from "../components/DesktopIdeWorkbench.ts"

interface LegacyElectronBridgeApi {
  readonly platform: string
  readonly initialState: Promise<{
    readonly os: "macos" | "linux" | "windows"
    readonly cwd: string
    readonly recentCwds: ReadonlyArray<string>
    readonly version: string
    readonly channel: string
    readonly commit?: string | undefined
    readonly isDevBuild?: boolean | undefined
    readonly appVersionLabel?: string | undefined
    readonly colorTheme?: string | undefined
  }>
  readonly postMessage: (payload: unknown) => void
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
  readonly onEvent: (listener: (event: unknown) => void) => () => void
  readonly onAck: (listener: (payload: { readonly id: string; readonly accepted: boolean }) => void) => () => void
  readonly onRpc: (listener: (payload: { readonly id: string; readonly result: Record<string, unknown> }) => void) => () => void
  readonly onFocus: (listener: () => void) => () => void
  readonly onShortcut: (listener: (action: string) => void) => () => void
}

interface DesktopHostWindow extends Window {
  readonly OpenAgentsDesktop?: OpenAgentsDesktopBridge
  readonly electron?: LegacyElectronBridgeApi
  __oaDesktopPostMessage?: (payload: unknown) => void
}

let installed = false

export function getOpenAgentsDesktopBridge(): OpenAgentsDesktopBridge | null {
  if (typeof window === "undefined") return null
  const win = window as unknown as DesktopHostWindow
  return win.OpenAgentsDesktop ?? null
}

export function setDesktopWindowDragDisabled(disabled: boolean): void {
  if (typeof document === "undefined") return
  document.documentElement.classList.toggle("electron-disable-drag", disabled)
}

export function reportDesktopThemeChange(theme: DesktopBootstrapTheme): void {
  const bridge = getOpenAgentsDesktopBridge()
  bridge?.theme?.reportThemeChange?.(theme)
}

function applyNativeThemeAttributes(snapshot: DesktopNativeThemeSnapshot): void {
  if (typeof document === "undefined") return
  const root = document.documentElement
  root.toggleAttribute("data-high-contrast", snapshot.shouldUseHighContrastColors)
  root.toggleAttribute("data-differentiate-without-color", snapshot.shouldDifferentiateWithoutColor)
}

function handleShortcutAction(action: string): void {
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
}

function applyBootstrapStateToBareHost(state: DesktopBootstrapState): void {
  const root = document.documentElement
  root.setAttribute("data-desktop-host", "electron")
  root.setAttribute("data-desktop-os", state.os)
  applyNativeThemeAttributes(state.nativeTheme)

  const versionLabel =
    (state.appVersionLabel.trim().length > 0 ? state.appVersionLabel.trim() : null) ??
    formatAppVersionLabel({
      version: state.version,
      channel: state.channel,
      commit: state.commit,
      isDevBuild: state.isDevBuild
    })
  if (versionLabel) {
    dispatchBareWorkerEvent({ kind: "appVersion", version: versionLabel })
  }
  if (state.cwd) {
    dispatchBareWorkerEvent({ kind: "cwd", cwd: state.cwd, recentCwds: state.recentCwds })
  }
  if (isUiColorThemeId(state.theme.id)) {
    applyColorTheme(state.theme.id, { persist: true })
    dispatchBareWorkerEvent({ kind: "colorTheme", colorTheme: state.theme.id })
  }
}

/**
 * Installs the canonical Electron desktop host integration directly inside `@openagentsinc/web`.
 * Works identically whether loaded live from `https://openagents.com/app`, a Vite dev server,
 * or the packaged `openagents://app/` offline fallback.
 */
export function installDesktopHost(): boolean {
  if (installed || typeof window === "undefined" || typeof document === "undefined") {
    return installed
  }
  const win = window as unknown as DesktopHostWindow
  const bridge = win.OpenAgentsDesktop

  if (bridge) {
    installed = true
    applyBootstrapStateToBareHost(bridge.initialState)

    bridge.agent.onEvent((event) => {
      dispatchBareWorkerEvent(event)
    })
    bridge.agent.onAck(({ id, accepted }) => {
      dispatchBareAck(id, accepted)
    })
    bridge.agent.onRpc(({ id, result }) => {
      dispatchBareRpc(id, result)
    })
    bridge.window.onFocus(() => {
      focusBareInput(true)
    })
    bridge.window.onFullScreenChange((isFullScreen) => {
      document.documentElement.setAttribute(
        "data-desktop-fullscreen",
        isFullScreen ? "true" : "false"
      )
    })
    bridge.theme.onNativeThemeChange((snapshot) => {
      applyNativeThemeAttributes(snapshot)
    })
    bridge.navigation.onShortcut((action) => {
      handleShortcutAction(action)
    })
    return true
  }

  // Backward-compatible fallback for older Electron shells exposing only `window.electron`
  const legacy = win.electron
  if (legacy) {
    installed = true
    const storedStartupTheme = readStoredColorTheme()
    if (storedStartupTheme !== null) {
      applyColorTheme(storedStartupTheme, { persist: false })
    }
    const osAttr =
      legacy.platform === "darwin"
        ? "macos"
        : legacy.platform === "win32"
          ? "windows"
          : "linux"
    document.documentElement.setAttribute("data-desktop-os", osAttr)
    document.documentElement.setAttribute("data-desktop-host", "electron")

    win.__oaDesktopPostMessage = (payload: unknown) => {
      legacy.postMessage(payload)
    }

    ensureNativeDispatchers()
    legacy.onEvent((event) => dispatchBareWorkerEvent(event))
    legacy.onAck(({ id, accepted }) => dispatchBareAck(id, accepted))
    legacy.onRpc(({ id, result }) => dispatchBareRpc(id, result))
    legacy.onFocus(() => focusBareInput(true))
    legacy.onShortcut((action) => handleShortcutAction(action))

    void legacy.initialState.then((state) => {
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
        dispatchBareWorkerEvent({ kind: "appVersion", version: versionLabel })
      }
      if (state.cwd) {
        dispatchBareWorkerEvent({ kind: "cwd", cwd: state.cwd, recentCwds: state.recentCwds })
      }
      if (isUiColorThemeId(state.colorTheme)) {
        applyColorTheme(state.colorTheme, { persist: true })
        dispatchBareWorkerEvent({ kind: "colorTheme", colorTheme: state.colorTheme })
      }
    })
    return true
  }

  // Plain browser / iOS WKWebView: apply stored color theme synchronously
  const storedTheme = readStoredColorTheme()
  if (storedTheme !== null) {
    applyColorTheme(storedTheme, { persist: false })
  }
  return false
}
