// Firm reason: 6 (Qwen4 3D view: a ghost header button with a ring, a five-mode rail, the canvas, and an on-demand inspector with raw math under Details, Darklit #14433).
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  Advanced,
  InlinePair,
  InspectorCard,
  MoreMenu,
  PanelHeader,
  RingGlyph,
  type RingGlyphOptions,
  Row,
  RowList,
  Tabs
} from "@openagentsinc/ui"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, Select } from "@openagentsinc/ui/primitives"
import {
  QWEN4_ARCH_CONSTANTS,
  QWEN4_FOCUS_IDS,
  QWEN4_SUBSYSTEM_SPECS,
  describeQwen4Layer,
  isQwen4QsaLayer,
  type Qwen4FocusId
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { deriveQwen4TelemetryFrameFromAppModel } from "../../qwen4-viz/types.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { AppMsg } from "../msg.ts"
import {
  AttachQwen4Effect3dCanvas,
  isAppQwen4InferenceVizEligible,
  isQwen4PopoutWindowMode,
  syncMountedQwen4VizScene
} from "../qwen4VizHelpers.ts"
import type { AppModel } from "../schemas.ts"

/** One word for each phase, in sentence case. */
const PHASE_WORDS: Readonly<Record<string, string>> = {
  idle: "Idle",
  booting: "Starting",
  prefill: "Reading",
  reasoning: "Thinking",
  tool_call: "Tool call",
  streaming: "Writing",
  verifying: "Checking",
  error: "Failed"
}

const phaseRing = (phase: string): RingGlyphOptions =>
  phase === "error"
    ? { state: "semantic", tone: "alert", label: "Failed" }
    : phase === "idle"
      ? { state: "idle", label: "Idle" }
      : { state: "working", label: PHASE_WORDS[phase] ?? "Working" }

/**
 * Header button rendered ONLY when Qwen4 (`psionic/qwen4-35b-a3b` or a Qwen4 local session)
 * is active. Returns `null` for Inkling, Ergo, Claude, GPT, Gemini, SubQ, and Fireworks.
 * A ghost icon with a ring: a cloud on a cloud GPU, a shield when it is attested.
 */
export const renderQwen4HeaderHudPill = (h: Html.H<AppMsg>, model: AppModel) => {
  if (!isAppQwen4InferenceVizEligible(model)) {
    return null
  }
  const frame = deriveQwen4TelemetryFrameFromAppModel(
    model,
    model.qwen4VizNativeFrame,
    model.qwen4VizSeq
  )
  const isOpen = model.rightPaneMode === "qwen4_inference"
  const isStreaming =
    frame.phase === "prefill" ||
    frame.phase === "reasoning" ||
    frame.phase === "streaming" ||
    frame.phase === "tool_call" ||
    frame.phase === "verifying"
  const isCloudGpu =
    frame.inferenceLocation === "cloud_e2ee_tunnel" ||
    frame.inferenceLocation === "cloud_https_pinned"
  const isConfidentialCloud =
    isCloudGpu &&
    frame.inferenceAttestationKind !== undefined &&
    frame.inferenceAttestationKind !== "none"
  const name = isCloudGpu
    ? isConfidentialCloud
      ? "Qwen4 on a private cloud GPU"
      : "Qwen4 on a cloud GPU"
    : "Qwen4 view"

  return Button(h, {
    key: "app-header-qwen4-3d-btn",
    color: "secondary",
    variant: "ghost",
    size: "xs",
    selected: isOpen,
    className: isCloudGpu
      ? "oa-qwen4-header-pill oa-cloud-gpu-pill"
      : "oa-qwen4-header-pill",
    attrs: {
      "aria-label": name,
      "aria-pressed": isOpen ? "true" : "false",
      "data-active": isOpen ? "true" : undefined,
      "data-streaming": isStreaming ? "true" : undefined,
      "data-cloud-gpu": isCloudGpu ? frame.inferenceLocation : undefined,
      "data-zdr": frame.inferenceZdr ? "true" : undefined,
      "data-testid": "app-header-qwen4-3d-btn",
      title: isCloudGpu ? "Qwen4 on cloud GPU" : "Qwen4 view"
    },
    onClick: AppMsg.ToggledQwen4InferenceViz(),
    children: [
      Icon(h, { name: isConfidentialCloud ? "shield" : isCloudGpu ? "cloud" : "box", size: 16 }),
      RingGlyph(h, {
        ...(isStreaming ? { state: "working" as const } : isOpen ? { state: "active" as const } : {}),
        decorative: true
      }),
      frame.metrics.decodeTokPerSec > 0
        ? h.span
            .class("oa-qwen4-header-readout")
            .attrs({ "data-testid": "app-header-qwen4-3d-readout" })
            .children(`${frame.metrics.decodeTokPerSec.toFixed(1)} tok/s`)
        : null
    ]
  })
}

/** The mode rail holds five one-word modes. The other two are in the pane's ··· menu. */
const RAIL_MODES: ReadonlyArray<Qwen4FocusId> = [
  "overview",
  "hc_streams",
  "hybrid_stack",
  "moe_256",
  "vision_mmproj"
]

const MODE_WORDS: Readonly<Record<Qwen4FocusId, string>> = {
  overview: "Overview",
  hc_streams: "Streams",
  ple_ngram: "Memory",
  hybrid_stack: "Layers",
  moe_256: "Experts",
  mtp_nextn: "Draft",
  vision_mmproj: "Vision"
}

/** One line per mode, at most 12 words. */
const MODE_SUMMARIES: Readonly<Record<Qwen4FocusId, string>> = {
  overview: "Six parts of one sparse model.",
  hc_streams: "Four residual streams carry every token.",
  ple_ngram: "A 20B table streams from disk, not the GPU.",
  hybrid_stack: "Three linear layers, then one sparse attention layer.",
  moe_256: "Each token uses 8 of 256 experts, plus one shared.",
  mtp_nextn: "A draft head guesses ahead and the model checks it.",
  vision_mmproj: "A 27-layer encoder turns images into tokens."
}

const KEY_INSPECTABLE_LAYERS: ReadonlyArray<number> = [
  0, 1, 2, 3, 7, 11, 15, 19, 23, 27, 31, 35, 39, 40
]

const raw = (h: Html.H<AppMsg>, value: string, testId?: string) =>
  h.span.class("oa-qwen4-viz-raw font-mono").attrs({ "data-testid": testId }).children(value)

const kpiRow = (h: Html.H<AppMsg>, label: string, value: string, testId: string) =>
  Row(h, {
    key: testId,
    label,
    control: raw(h, value, testId)
  })

export const renderQwen4VizPane = (
  h: Html.H<AppMsg>,
  model: AppModel,
  showStandaloneControls: boolean
) => {
  const frame = deriveQwen4TelemetryFrameFromAppModel(
    model,
    model.qwen4VizNativeFrame,
    model.qwen4VizSeq
  )
  syncMountedQwen4VizScene({
    frame,
    focus: model.qwen4VizFocus,
    selectedLayer: model.qwen4VizSelectedLayer,
    accent: model.qwen4VizAccent,
    frozen: model.qwen4VizFrozen
  })

  const focus = model.qwen4VizFocus
  const activeSpec = QWEN4_SUBSYSTEM_SPECS[focus]
  const layerDesc = describeQwen4Layer(model.qwen4VizSelectedLayer)
  const isPopout = isQwen4PopoutWindowMode()
  const cachePct = Math.round(frame.metrics.cacheHitRate * 100)
  const railValue = RAIL_MODES.includes(focus) ? focus : "overview"

  const menuItems = [
    ...QWEN4_FOCUS_IDS.filter((id) => !RAIL_MODES.includes(id)).map((id) => ({
      value: `focus:${id}`,
      label: MODE_WORDS[id]
    })),
    { value: "freeze", label: model.qwen4VizFrozen ? "Resume" : "Freeze", separatorBefore: true },
    { value: "accent", label: "Switch palette" },
    ...(isElectronLocalModelHost() && !isPopout ? [{ value: "popout", label: "Pop out" }] : []),
    ...(showStandaloneControls && !isPopout
      ? [{ value: "expand", label: model.rightPaneExpanded ? "Restore width" : "Expand" }]
      : [])
  ]
  const pickMenu = (value: string) => {
    if (value.startsWith("focus:")) {
      const focusId = QWEN4_FOCUS_IDS.find((id) => `focus:${id}` === value)
      return focusId ? AppMsg.Qwen4VizSelectedFocus({ focusId }) : undefined
    }
    switch (value) {
      case "freeze":
        return AppMsg.Qwen4VizToggledFreeze()
      case "accent":
        return AppMsg.Qwen4VizToggledAccent()
      case "popout":
        return AppMsg.Qwen4VizRequestedPopout({ poppedOut: true })
      case "expand":
        return AppMsg.ToggledRightPaneExpanded()
      default:
        return undefined
    }
  }

  const details = h.div.class("oa-qwen4-viz-details").children(
    h.span
      .class("oa-qwen4-viz-details-title")
      .attrs({ "data-testid": "app-qwen4-viz-math-title" })
      .children(activeSpec.fullTitle),
    raw(h, activeSpec.headlineShape),
    h.pre
      .class("oa-qwen4-viz-math-eq font-mono")
      .attrs({ "data-testid": "app-qwen4-viz-math-eq-primary" })
      .children(`${activeSpec.equationPrimary}\n${activeSpec.equationSecondary}`),
    Row(h, {
      label: "Layer",
      control: Select(h, {
        key: "qwen4-layer-select",
        props: {
          value: String(model.qwen4VizSelectedLayer),
          items: KEY_INSPECTABLE_LAYERS.map((layerIdx) => ({
            value: String(layerIdx),
            label:
              layerIdx === 40
                ? "40 · MTP"
                : layerIdx === 1
                  ? "1 · PLE"
                  : isQwen4QsaLayer(layerIdx)
                    ? `${layerIdx} · QSA`
                    : `${layerIdx} · GDN`
          })),
          size: "xs",
          variant: "ghost",
          ariaLabel: "Layer",
          testId: "app-qwen4-viz-layer-select"
        },
        onEmit: {
          Picked: ({ value }) => AppMsg.Qwen4VizSelectedLayer({ layerIndex: Number(value) })
        }
      })
    }),
    raw(h, "10×(3 GDN → 1 QSA) + nextn"),
    raw(h, layerDesc.title, "app-qwen4-viz-layer-title"),
    h.code.class("oa-qwen4-viz-math-eq font-mono").children(layerDesc.equation),
    raw(h, layerDesc.memoryNote),
    h.p.class("oa-qwen4-viz-details-note").children(activeSpec.whyUnique),
    RowList(h, {
      label: "Live numbers",
      testId: "app-qwen4-viz-kpis",
      children: [
        kpiRow(h, "Speed", `${frame.metrics.decodeTokPerSec.toFixed(1)} tok/s · ${frame.metrics.ttftMs} ms`, "app-qwen4-viz-kpi-speed"),
        kpiRow(
          h,
          "Memory",
          `${(frame.hardware.pleMmapMb / 1024).toFixed(1)} GB · 0 MB VRAM (${frame.metrics.pleStreamedKb} KB)`,
          "app-qwen4-viz-kpi-ple"
        ),
        kpiRow(
          h,
          "Attention",
          `60 MB S_t · ${frame.metrics.qsaActiveBlocks}/512 blk (${cachePct}% cache)`,
          "app-qwen4-viz-kpi-qsa"
        ),
        kpiRow(
          h,
          "Experts",
          frame.metrics.mtpActive
            ? `8+1/256 (${QWEN4_ARCH_CONSTANTS.activeWeightsGbPerToken} GB) · K=${frame.metrics.draftK} (${frame.metrics.speculativeSpeedup.toFixed(2)}x)`
            : `8+1/256 (${QWEN4_ARCH_CONSTANTS.activeWeightsGbPerToken} GB) · MTP standby`,
          "app-qwen4-viz-kpi-mtp"
        ),
        kpiRow(
          h,
          "Tokens",
          `in ${frame.metrics.promptTokens} · think ${frame.metrics.reasoningTokens} · out ${frame.metrics.completionTokens}`,
          "app-qwen4-viz-kpi-tokens"
        ),
        kpiRow(
          h,
          "Vision",
          `${
            frame.metrics.visionTokens > 0
              ? `${frame.metrics.visionTokens} image tokens`
              : frame.metrics.visionReady
                ? "mmproj ready"
                : "text mode"
          } · ${frame.metrics.toolCallCount} tools`,
          "app-qwen4-viz-kpi-vision"
        )
      ]
    })
  )

  return h.section
    .key("app-qwen4-viz-pane")
    .class("oa-qwen4-viz-pane")
    .attrs({
      "data-testid": "app-qwen4-viz-pane",
      "data-accent": model.qwen4VizAccent,
      "data-focus": focus,
      "data-phase": frame.phase,
      "data-expanded": model.rightPaneExpanded || isPopout ? "true" : "false",
      "data-frozen": model.qwen4VizFrozen ? "true" : "false",
      "aria-label": "Qwen4 view"
    })
    .children(
      h.div.class("oa-qwen4-viz-topbar").children(
        PanelHeader(h, {
          ring: phaseRing(frame.phase),
          title: "Qwen4",
          titleId: "app-qwen4-viz-title",
          ...(!isPopout ? { onClose: AppMsg.ClosedQwen4InferenceViz() } : {}),
          testId: "app-qwen4-viz-header"
        }),
        InlinePair(h, {
          primary: PHASE_WORDS[frame.phase] ?? "Working",
          muted: "$0.00",
          testId: "app-qwen4-viz-status"
        }),
        MoreMenu(h, {
          key: "qwen4-viz-more",
          label: "More Qwen4 actions",
          items: menuItems,
          onPick: pickMenu,
          testId: "app-qwen4-viz-more"
        })
      ),
      Tabs(h, {
        key: "qwen4-viz-modes",
        value: railValue,
        tabs: RAIL_MODES.map((id) => ({ value: id, label: MODE_WORDS[id], panel: () => null })),
        onSelect: (value) => {
          const focusId = RAIL_MODES.find((id) => id === value) ?? "overview"
          return AppMsg.Qwen4VizSelectedFocus({ focusId })
        },
        size: "sm",
        className: "oa-qwen4-viz-rail",
        testId: "app-qwen4-viz-modes"
      }),
      h.div
        .key(
          isPopout ? "app-qwen4-viz-canvas-host-popout" : "app-qwen4-viz-canvas-host"
        )
        .class("oa-qwen4-viz-canvas-host")
        .attrs({ "data-testid": "app-qwen4-viz-canvas-host" })
        .onMount(
          AttachQwen4Effect3dCanvas({}).pipe(
            Mount.map((sig) => {
              if (sig.kind === "toggle_accent") return AppMsg.Qwen4VizToggledAccent()
              if (sig.kind === "toggle_freeze") return AppMsg.Qwen4VizToggledFreeze()
              return AppMsg.Qwen4VizSelectedFocus({
                focusId: sig.focusId,
                ...(sig.layerIndex !== undefined ? { layerIndex: sig.layerIndex } : {})
              })
            })
          )
        ),
      focus !== "overview"
        ? h.div.class("oa-qwen4-viz-inspector").children(
            InspectorCard(h, {
              name: MODE_WORDS[focus],
              ring: phaseRing(frame.phase),
              bullets: [
                `${frame.metrics.decodeTokPerSec.toFixed(1)} tok/s`,
                `${frame.metrics.ttftMs} ms to start`,
                `${cachePct}% cache hits`,
                `${frame.metrics.completionTokens} tokens out`
              ],
              summary: MODE_SUMMARIES[focus],
              action: {
                label: model.qwen4VizFrozen ? "Resume" : "Freeze",
                onPress: AppMsg.Qwen4VizToggledFreeze()
              },
              testId: "app-qwen4-viz-inspector"
            }),
            Advanced(h, {
              key: "qwen4-viz-details",
              label: "Details",
              open: model.qwen4VizDetailsOpen,
              onOpenChange: (open) => AppMsg.Qwen4VizToggledDetails({ open }),
              testId: "app-qwen4-viz-details",
              children: details
            })
          )
        : null
    )
}
