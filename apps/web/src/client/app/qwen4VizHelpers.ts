// Firm reason: 6 (Strict Qwen4-only gating helpers, Effect 3D canvas Mount.makeStream bridge, and Electron IPC commands for Qwen4 3D Visualizer).
import { Command, Mount } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  QWEN4_FOCUS_IDS,
  isQwen4InferenceVizEligible,
  type Qwen4FocusId,
  type Qwen4InferenceTelemetryFrame,
  type Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import type {
  MountedQwen4VizScene,
  MountQwen4VizOptions,
  Qwen4VizSceneCallbacks
} from "../qwen4-viz/index.ts"
import { getAppIdeBridge, isElectronLocalModelHost } from "./bridge.ts"
import { isAgentQModel } from "./helpers.ts"
import { AppMsg } from "./msg.ts"
import type { AppModel } from "./schemas.ts"

export type Qwen4VizModule = {
  readonly mountQwen4VizScene: (
    container: HTMLElement,
    callbacks?: Qwen4VizSceneCallbacks,
    options?: MountQwen4VizOptions
  ) => Promise<MountedQwen4VizScene>
}

const defaultLoadQwen4VizModule = (): Promise<Qwen4VizModule> =>
  import("../qwen4-viz/index.ts")

let activeLoadQwen4VizModule: () => Promise<Qwen4VizModule> = defaultLoadQwen4VizModule
let activeMountedScene: MountedQwen4VizScene | null = null
let pendingLatestState: {
  readonly frame: Qwen4InferenceTelemetryFrame
  readonly focus: Qwen4FocusId
  readonly selectedLayer: number
  readonly accent: Qwen4ViewerAccent
  readonly frozen: boolean
} | null = null

export const __setQwen4VizLoaderForTests = (
  loader: (() => Promise<Qwen4VizModule>) | null
): void => {
  activeLoadQwen4VizModule = loader ?? defaultLoadQwen4VizModule
}

export const getActiveMountedQwen4VizScene = (): MountedQwen4VizScene | null =>
  activeMountedScene

export const syncMountedQwen4VizScene = (state: {
  readonly frame: Qwen4InferenceTelemetryFrame
  readonly focus: Qwen4FocusId
  readonly selectedLayer: number
  readonly accent: Qwen4ViewerAccent
  readonly frozen: boolean
}): void => {
  pendingLatestState = state
  if (!activeMountedScene) return
  activeMountedScene.setFrame(state.frame)
  activeMountedScene.setFocus(state.focus)
  activeMountedScene.setSelectedLayer(state.selectedLayer)
  activeMountedScene.setAccentMode(state.accent)
  activeMountedScene.setFrozen(state.frozen)
}

export const isQwen4PopoutWindowMode = (): boolean => {
  if (typeof window === "undefined") return false
  try {
    return new URLSearchParams(window.location.search).get("mode") === "qwen4-3d-popout"
  } catch {
    return false
  }
}

/**
 * Strict Qwen4-only gating check evaluated against `AppModel`:
 * Returns `true` ONLY when `psionic/qwen4-35b-a3b` is selected, an in-flight streaming
 * turn is running Qwen4, or viewing a Qwen4 local turn/session without having switched
 * `selectedModel` away to a non-Qwen4 model (Inkling, Ergo, Claude, GPT, Gemini, etc.).
 */
export const isAppQwen4InferenceVizEligible = (model: AppModel): boolean => {
  if (isQwen4PopoutWindowMode()) {
    return true
  }
  if (isAgentQModel(model.selectedModel) && Boolean(model.localModel?.qwen4?.installed)) {
    return true
  }
  let latestAssistantModel: string | null = null
  let activeStreamingModel: string | null = null
  for (let i = model.messages.length - 1; i >= 0; i -= 1) {
    const m = model.messages[i]!
    if (m.role !== "assistant") continue
    const candidate = (m.stats?.model || m.model || "").trim()
    if (latestAssistantModel === null && candidate.length > 0) {
      latestAssistantModel = candidate
    }
    if (m.streaming && candidate.length > 0) {
      activeStreamingModel = candidate
      break
    }
  }
  return isQwen4InferenceVizEligible({
    selectedModel: model.selectedModel,
    sessionModelExplicitlyChanged: model.sessionModelExplicitlyChanged,
    activeStreamingModel,
    latestAssistantTurnModel: latestAssistantModel
  })
}

export type Qwen4CanvasSignal =
  | { readonly kind: "focus"; readonly focusId: Qwen4FocusId; readonly layerIndex?: number }
  | { readonly kind: "toggle_accent" }
  | { readonly kind: "toggle_freeze" }

export const AttachQwen4Effect3dCanvas = Mount.makeStream(
  "openagents/AttachQwen4Effect3dCanvas",
  {},
  (hostEl: HTMLElement) =>
    Stream.callback<Qwen4CanvasSignal>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let cancelled = false
          let mounted: MountedQwen4VizScene | null = null

          const bridge = isElectronLocalModelHost() ? getAppIdeBridge() : null
          if (bridge?.invokeIde) {
            void bridge
              .invokeIde<Record<string, unknown>>("qwen4InferenceSetSubscribed", {
                subscribed: true
              })
              .catch(() => undefined)
          }

          void activeLoadQwen4VizModule()
            .then(async (mod) => {
              if (cancelled) return
              const init = pendingLatestState
              const scene = await mod.mountQwen4VizScene(
                hostEl,
                {
                  onSelectFocus: (focusId, layerIndex) => {
                    if (cancelled) return
                    Queue.offerUnsafe(queue, {
                      kind: "focus",
                      focusId,
                      ...(layerIndex !== undefined ? { layerIndex } : {})
                    })
                  },
                  onToggleAccent: () => {
                    if (!cancelled) Queue.offerUnsafe(queue, { kind: "toggle_accent" })
                  },
                  onToggleFreeze: () => {
                    if (!cancelled) Queue.offerUnsafe(queue, { kind: "toggle_freeze" })
                  }
                },
                init
                  ? {
                      initialFrame: init.frame,
                      initialFocus: init.focus,
                      initialLayer: init.selectedLayer,
                      initialAccent: init.accent
                    }
                  : undefined
              )
              if (cancelled) {
                await scene.dispose()
                return
              }
              mounted = scene
              activeMountedScene = scene
              if (pendingLatestState) {
                syncMountedQwen4VizScene(pendingLatestState)
              }
            })
            .catch(() => undefined)

          return () => {
            cancelled = true
            if (activeMountedScene === mounted) {
              activeMountedScene = null
            }
            if (mounted) {
              const toDispose = mounted
              mounted = null
              void toDispose.dispose().catch(() => undefined)
            }
            if (bridge?.invokeIde) {
              void bridge
                .invokeIde<Record<string, unknown>>("qwen4InferenceSetSubscribed", {
                  subscribed: false
                })
                .catch(() => undefined)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const saveQwen4VizPrefsCmd = Command.make(
  "openagents/SaveQwen4VizPrefs",
  {
    args: {
      accentMode: Schema.optional(Schema.Literals(["cyan", "monochrome"])),
      defaultFocus: Schema.optional(Schema.String),
      widthPx: Schema.optional(Schema.Number)
    }
  },
  ({ accentMode, defaultFocus, widthPx }) =>
    Effect.promise<AppMsg>(async () => {
      const validFocus =
        typeof defaultFocus === "string" &&
        (QWEN4_FOCUS_IDS as ReadonlyArray<string>).includes(defaultFocus)
          ? (defaultFocus as Qwen4FocusId)
          : undefined
      const fallbackMsg = AppMsg.Qwen4VizPrefsSynced({
        ...(accentMode !== undefined ? { accentMode } : {}),
        ...(validFocus !== undefined ? { defaultFocus: validFocus } : {}),
        ...(widthPx !== undefined ? { widthPx } : {})
      })
      if (!isElectronLocalModelHost()) {
        return fallbackMsg
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return fallbackMsg
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("qwen4InferenceSetPrefs", {
          ...(accentMode !== undefined ? { accentMode } : {}),
          ...(validFocus !== undefined ? { defaultFocus: validFocus } : {}),
          ...(widthPx !== undefined ? { widthPx } : {})
        })
        const rawViewer = res?.["qwen4Viewer"]
        if (typeof rawViewer !== "object" || rawViewer === null || Array.isArray(rawViewer)) {
          return fallbackMsg
        }
        const v = rawViewer as Record<string, unknown>
        const nextAccent =
          v["accentMode"] === "cyan" || v["accentMode"] === "monochrome"
            ? v["accentMode"]
            : accentMode
        const nextFocus =
          typeof v["defaultFocus"] === "string" &&
          (QWEN4_FOCUS_IDS as ReadonlyArray<string>).includes(v["defaultFocus"])
            ? (v["defaultFocus"] as Qwen4FocusId)
            : validFocus
        const nextWidth =
          typeof v["widthPx"] === "number" && Number.isFinite(v["widthPx"])
            ? v["widthPx"]
            : widthPx
        return AppMsg.Qwen4VizPrefsSynced({
          ...(nextAccent !== undefined ? { accentMode: nextAccent } : {}),
          ...(nextFocus !== undefined ? { defaultFocus: nextFocus } : {}),
          ...(nextWidth !== undefined ? { widthPx: nextWidth } : {})
        })
      } catch {
        return fallbackMsg
      }
    })
)

export const setQwen4VizPopoutCmd = Command.make(
  "openagents/SetQwen4VizPopout",
  { args: { poppedOut: Schema.Boolean } },
  ({ poppedOut }) =>
    Effect.promise<AppMsg>(async () => {
      if (!isElectronLocalModelHost()) {
        return AppMsg.Qwen4VizPopoutSettled({ poppedOut: false })
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.Qwen4VizPopoutSettled({ poppedOut: false })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("qwen4InferenceSetPopout", {
          poppedOut
        })
        return AppMsg.Qwen4VizPopoutSettled({
          poppedOut: res?.["poppedOut"] === true
        })
      } catch {
        return AppMsg.Qwen4VizPopoutSettled({ poppedOut: false })
      }
    })
)
