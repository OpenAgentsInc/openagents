// Firm reason: 6 (Typed Electron IDE invoke handlers for Qwen4-35B-A3B 3D Inference HUD telemetry subscription, prefs, and popout).
import {
  DEFAULT_QWEN4_VIEWER_PREFS,
  QWEN4_FOCUS_IDS,
  type Qwen4FocusId,
  type Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const QWEN4_VIZ_IDE_METHODS = new Set([
  "qwen4InferenceGetState",
  "qwen4InferenceSetSubscribed",
  "qwen4InferenceSetPrefs",
  "qwen4InferenceSetPopout"
])

export function isQwen4VizIdeMethod(method: string): boolean {
  return QWEN4_VIZ_IDE_METHODS.has(method)
}

export async function handleQwen4VizIdeInvoke(
  ctx: IdeInvokeContext,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  if (method === "qwen4InferenceGetState") {
    const active = rt.qwen4TelemetryHub.isQwen4Active()
    return {
      ok: true,
      active,
      poppedOut: rt.qwen4Popout.isOpen(),
      qwen4Viewer: {
        accentMode: rt.prefs.qwen4ViewerAccent,
        defaultFocus: rt.prefs.qwen4ViewerDefaultFocus,
        widthPx: rt.prefs.qwen4ViewerWidthPx
      },
      frame: active ? rt.qwen4TelemetryHub.getLatestFrame() : null
    }
  }

  if (method === "qwen4InferenceSetSubscribed") {
    const subscribed = params["subscribed"] === true
    const frame = rt.qwen4TelemetryHub.setSubscribed(subscribed)
    return {
      ok: true,
      subscribed: rt.qwen4TelemetryHub.isSubscribed(),
      active: rt.qwen4TelemetryHub.isQwen4Active(),
      frame
    }
  }

  if (method === "qwen4InferenceSetPrefs") {
    const patch: {
      qwen4ViewerAccent?: Qwen4ViewerAccent
      qwen4ViewerDefaultFocus?: Qwen4FocusId
      qwen4ViewerWidthPx?: number
    } = {}
    if (params["accentMode"] === "cyan" || params["accentMode"] === "monochrome") {
      patch.qwen4ViewerAccent = params["accentMode"]
    }
    const rawFocus = params["defaultFocus"]
    if (
      typeof rawFocus === "string" &&
      (QWEN4_FOCUS_IDS as ReadonlyArray<string>).includes(rawFocus)
    ) {
      patch.qwen4ViewerDefaultFocus = rawFocus as Qwen4FocusId
    }
    if (typeof params["widthPx"] === "number" && Number.isFinite(params["widthPx"])) {
      patch.qwen4ViewerWidthPx = Math.max(380, Math.min(920, Math.round(params["widthPx"])))
    }
    const nextPrefs = rt.store.savePrefs(patch)
    rt.prefs = nextPrefs
    const qwen4Viewer = {
      accentMode: nextPrefs.qwen4ViewerAccent ?? DEFAULT_QWEN4_VIEWER_PREFS.accentMode,
      defaultFocus: nextPrefs.qwen4ViewerDefaultFocus ?? DEFAULT_QWEN4_VIEWER_PREFS.defaultFocus,
      widthPx: nextPrefs.qwen4ViewerWidthPx ?? DEFAULT_QWEN4_VIEWER_PREFS.widthPx
    }
    rt.windowBus.pushIdeEventToWeb({ kind: "qwen4_inference_prefs", qwen4Viewer })
    return {
      ok: true,
      qwen4Viewer
    }
  }

  if (method === "qwen4InferenceSetPopout") {
    const wantOpen = params["poppedOut"] === true
    const poppedOut = rt.qwen4Popout.setPoppedOut(wantOpen)
    return {
      ok: true,
      poppedOut
    }
  }

  return { ok: false, error: `Unknown Qwen4 viz method: ${method}` }
}
