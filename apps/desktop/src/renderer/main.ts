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
import { Option } from "effect"
import { formatAppVersionLabel } from "../../../../web/src/shared/app-update.ts"
import {
  DEFAULT_INFERENCE_VIEWER_PREFS,
  decodeInferenceTelemetryFrameOption,
  parseInferenceViewerPrefs,
  type InferenceViewerPrefs
} from "../../../../web/src/shared/inference-telemetry.ts"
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
  __oaBareInitialAppVersion?: string
  __oaInferenceTelemetryWired?: boolean
}

const win = window as unknown as ElectronRendererWindow
const electronApi = win.electron
const isInferenceHudPopout =
  new URLSearchParams(window.location.search).get("mode") === "inference-hud-popout"

async function bootInferenceHudPopout(): Promise<void> {
  document.documentElement.setAttribute("data-desktop-host", "electron")
  document.documentElement.setAttribute("data-inference-hud-popout", "true")
  document.title = "OpenAgents — 3D Inference HUD"

  if (electronApi) {
    const osAttr =
      electronApi.platform === "darwin"
        ? "macos"
        : electronApi.platform === "win32"
          ? "windows"
          : "linux"
    document.documentElement.setAttribute("data-desktop-os", osAttr)
  }

  const hostEl = document.getElementById("app") ?? document.body
  hostEl.replaceChildren()

  let latestFrame: InferenceTelemetryFrame | null = null
  let currentPrefs: InferenceViewerPrefs = { ...DEFAULT_INFERENCE_VIEWER_PREFS }
  const frameListeners = new Set<(frame: InferenceTelemetryFrame) => void>()

  const publishFrame = (frame: InferenceTelemetryFrame): void => {
    latestFrame = frame
    for (const listener of frameListeners) {
      listener(frame)
    }
  }

  const unsubTelemetry = electronApi?.onInferenceTelemetry?.((frame) => {
    publishFrame(frame)
  })

  const unsubIde = electronApi?.onIdeEvent?.((raw) => {
    if (typeof raw !== "object" || raw === null) return
    const ev = raw as Record<string, unknown>
    if (ev["kind"] === "inference_viewer_prefs") {
      const parsed = parseInferenceViewerPrefs(ev["inferenceViewer"], currentPrefs)
      if (parsed) currentPrefs = parsed
    }
  })

  if (electronApi?.invokeIde) {
    try {
      const state = await electronApi.invokeIde<Record<string, unknown>>("ideGetState")
      const parsed =
        parseInferenceViewerPrefs(state?.["inferenceViewer"], currentPrefs) ??
        parseInferenceViewerPrefs(state?.["prefs"], currentPrefs)
      if (parsed) currentPrefs = parsed
    } catch {
      // keep defaults
    }

    try {
      const subRes = await electronApi.invokeIde<Record<string, unknown>>(
        "inferenceViewerSetSubscribed",
        {
          subscribed: true,
          wantTensorProbe: true,
          owner: "popout"
        }
      )
      const decoded = decodeInferenceTelemetryFrameOption(subRes?.["frame"])
      if (Option.isSome(decoded)) {
        publishFrame(decoded.value)
      }
    } catch {
      // live frames will arrive via IPC
    }
  }

  // Lazy dynamic import keeps inference-hud + effect-3d out of the main cold-boot chunk.
  const { mountInferenceHud } = await import("../../../../web/src/client/inference-hud/index.ts")
  const mounted = await mountInferenceHud(hostEl, {
    getLatestFrame: () => latestFrame,
    subscribeFrames: (listener) => {
      frameListeners.add(listener)
      return () => {
        frameListeners.delete(listener)
      }
    },
    getPrefs: () => currentPrefs,
    updatePrefs: (patch) => {
      currentPrefs = { ...currentPrefs, ...patch }
      void electronApi?.invokeIde?.("inferenceViewerSetPrefs", patch).catch(() => undefined)
    },
    onExportTrace: async (frames) => {
      if (electronApi?.invokeIde) {
        await electronApi.invokeIde("inferenceViewerExportTrace", { frames })
      }
    },
    onTogglePopout: async () => {
      if (electronApi?.invokeIde) {
        await electronApi.invokeIde("inferenceViewerSetPopout", {
          poppedOut: false,
          redock: true
        })
      }
    },
    isPoppedOut: () => true
  })

  window.addEventListener("beforeunload", () => {
    unsubTelemetry?.()
    unsubIde?.()
    void mounted.dispose()
    void electronApi
      ?.invokeIde?.("inferenceViewerSetSubscribed", {
        subscribed: false,
        wantTensorProbe: false,
        owner: "popout"
      })
      .catch(() => undefined)
  })
}

if (isInferenceHudPopout) {
  void bootInferenceHudPopout()
} else {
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
    })
  }

  // Mount the canonical @effect/ui Institute Noir BareApp after the Electron bridge is installed.
  void import("../../../../web/src/client/entry.bare.ts")
}
