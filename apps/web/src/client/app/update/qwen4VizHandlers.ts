// Firm reason: 6 (Effect UI update handlers for the Qwen4-35B-A3B 3D Inference Visualizer right pane, camera focus, layer scrub, and popout).
import { clampRightPaneWidthPx } from "../bridge.ts"
import {
  isAppQwen4InferenceVizEligible,
  saveQwen4VizPrefsCmd,
  setQwen4VizPopoutCmd
} from "../qwen4VizHelpers.ts"
import { defineAppUpdateHandlers } from "./types.ts"

export const qwen4VizHandlers = defineAppUpdateHandlers({
  ToggledQwen4InferenceViz: ($) => {
    if (!isAppQwen4InferenceVizEligible($.model)) {
      return $.model.rightPaneMode === "qwen4_inference"
        ? { ...$.model, rightPaneMode: "closed" as const }
        : $.model
    }
    const nextMode =
      $.model.rightPaneMode === "qwen4_inference"
        ? ("closed" as const)
        : ("qwen4_inference" as const)
    return {
      ...$.model,
      rightPaneMode: nextMode,
      ...(nextMode === "closed" ? { rightPaneExpanded: false } : {})
    }
  },

  ClosedQwen4InferenceViz: ($) => ({
    ...$.model,
    rightPaneMode:
      $.model.rightPaneMode === "qwen4_inference" ? ("closed" as const) : $.model.rightPaneMode,
    rightPaneExpanded:
      $.model.rightPaneMode === "qwen4_inference" ? false : $.model.rightPaneExpanded
  }),

  Qwen4VizSelectedFocus: ($, { focusId, layerIndex }) => {
    const nextLayer =
      layerIndex !== undefined
        ? Math.max(0, Math.min(40, Math.round(layerIndex)))
        : focusId === "ple_ngram"
          ? 1
          : focusId === "mtp_nextn"
            ? 40
            : focusId === "hybrid_stack" && $.model.qwen4VizSelectedLayer === 40
              ? 3
              : $.model.qwen4VizSelectedLayer
    return $.set({
      ...$.model,
      qwen4VizFocus: focusId,
      qwen4VizSelectedLayer: nextLayer
    }).run(saveQwen4VizPrefsCmd.make({ defaultFocus: focusId }))
  },

  Qwen4VizSelectedLayer: ($, { layerIndex }) => {
    const clamped = Math.max(0, Math.min(40, Math.round(layerIndex)))
    const impliedFocus =
      clamped === 40
        ? ("mtp_nextn" as const)
        : clamped === 1
          ? ("ple_ngram" as const)
          : $.model.qwen4VizFocus === "overview"
            ? ("hybrid_stack" as const)
            : $.model.qwen4VizFocus
    return {
      ...$.model,
      qwen4VizSelectedLayer: clamped,
      qwen4VizFocus: impliedFocus
    }
  },

  Qwen4VizToggledDetails: ($, { open }) => ({ ...$.model, qwen4VizDetailsOpen: open }),

  Qwen4VizToggledFreeze: ($) => ({
    ...$.model,
    qwen4VizFrozen: !$.model.qwen4VizFrozen
  }),

  Qwen4VizToggledAccent: ($) => {
    const nextAccent =
      $.model.qwen4VizAccent === "cyan" ? ("monochrome" as const) : ("cyan" as const)
    return $.set({
      ...$.model,
      qwen4VizAccent: nextAccent
    }).run(saveQwen4VizPrefsCmd.make({ accentMode: nextAccent }))
  },

  Qwen4VizRequestedPopout: ($, { poppedOut }) => {
    if (!isAppQwen4InferenceVizEligible($.model)) {
      return $.model
    }
    return $.set($.model).run(setQwen4VizPopoutCmd.make({ poppedOut }))
  },

  Qwen4VizPopoutSettled: ($, { poppedOut }) => ({
    ...$.model,
    qwen4VizPoppedOut: poppedOut,
    ...(poppedOut && $.model.rightPaneMode === "qwen4_inference"
      ? { rightPaneMode: "closed" as const, rightPaneExpanded: false }
      : {})
  }),

  Qwen4VizTelemetryReceived: ($, { frame }) => ({
    ...$.model,
    qwen4VizNativeFrame: frame,
    qwen4VizSeq: Math.max($.model.qwen4VizSeq + 1, frame.seq)
  }),

  Qwen4VizPrefsSynced: ($, { accentMode, defaultFocus, widthPx }) => ({
    ...$.model,
    ...(accentMode !== undefined ? { qwen4VizAccent: accentMode } : {}),
    ...(defaultFocus !== undefined ? { qwen4VizFocus: defaultFocus } : {}),
    ...(widthPx !== undefined ? { rightPaneWidthPx: clampRightPaneWidthPx(widthPx) } : {})
  })
})
