// Firm reason: 6 (Qwen4-35B-A3B Effect 3D Inference HUD header pill, split-pane viewer, 40-layer hybrid scrubber, and live math inspector).
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui/icons"
import { Button } from "@openagentsinc/ui/primitives"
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

const PHASE_BADGE_LABELS: Readonly<Record<string, string>> = {
  idle: "IDLE",
  booting: "BOOTING",
  prefill: "PREFILL",
  reasoning: "THINKING <think>",
  tool_call: "TOOL CALL",
  streaming: "DECODE",
  verifying: "MTP VERIFY",
  error: "FAULT"
}

/**
 * Header pill button rendered ONLY when Qwen4 (`psionic/qwen4-35b-a3b` or a Qwen4 local session)
 * is active. Returns `null` for Inkling, Ergo, Claude, GPT, Gemini, SubQ, and Fireworks.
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
  const pillLabel = isCloudGpu
    ? isConfidentialCloud
      ? "Confidential Cloud GPU"
      : frame.inferenceLocation === "cloud_https_pinned"
        ? "Cloud GPU · Pinned HTTPS"
        : "Cloud GPU · E2EE Scrubbed"
    : "3D Qwen4"
  const readout =
    frame.metrics.decodeTokPerSec > 0
      ? `${frame.metrics.decodeTokPerSec.toFixed(1)} tok/s`
      : isCloudGpu
        ? frame.inferenceZdr
          ? "ZDR"
          : "Cloud"
        : "35B·A3B"

  return Button(h, {
    key: "app-header-qwen4-3d-btn",
    color: "secondary",
    variant: "outline",
    size: "xs",
    pill: true,
    selected: isOpen,
    className: isCloudGpu
      ? "oa-subagents-header-pill oa-qwen4-header-pill oa-cloud-gpu-pill"
      : "oa-subagents-header-pill oa-qwen4-header-pill",
    attrs: {
      "data-active": isOpen ? "true" : undefined,
      "data-streaming": isStreaming ? "true" : undefined,
      "data-cloud-gpu": isCloudGpu ? frame.inferenceLocation : undefined,
      "data-zdr": frame.inferenceZdr ? "true" : undefined,
      "data-testid": "app-header-qwen4-3d-btn",
      title: isCloudGpu
        ? `${pillLabel} (${frame.inferenceGpuName || frame.inferenceHostLabel || "Remote GPU"} · ${frame.inferenceZdr ? "ZDR RAM-only" : "Standard"} · Secret Scrubbing ON)`
        : "Toggle Qwen4-35B-A3B 3D Inference & Live Math HUD (⌘⇧I)"
    },
    onClick: AppMsg.ToggledQwen4InferenceViz(),
    children: [
      isConfidentialCloud
        ? Icon(h, { name: "shield", size: 12 })
        : isCloudGpu
          ? Icon(h, { name: "cloud", size: 12 })
          : isStreaming
            ? Icon(h, { name: "activity", size: 12 })
            : Icon(h, { name: "box", size: 12 }),
      h.span(pillLabel),
      h.span
        .class("oa-qwen4-header-readout")
        .attrs({ "data-testid": "app-header-qwen4-3d-readout" })
        .children(readout)
    ]
  })
}

const KEY_INSPECTABLE_LAYERS: ReadonlyArray<number> = [
  0, 1, 2, 3, 7, 11, 15, 19, 23, 27, 31, 35, 39, 40
]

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

  const activeSpec = QWEN4_SUBSYSTEM_SPECS[model.qwen4VizFocus]
  const layerDesc = describeQwen4Layer(model.qwen4VizSelectedLayer)
  const isPopout = isQwen4PopoutWindowMode()
  const phaseLabel = PHASE_BADGE_LABELS[frame.phase] ?? frame.phase.toUpperCase()
  const cachePct = Math.round(frame.metrics.cacheHitRate * 100)

  return h.section
    .key("app-qwen4-viz-pane")
    .class("oa-qwen4-viz-pane")
    .attrs({
      "data-testid": "app-qwen4-viz-pane",
      "data-accent": model.qwen4VizAccent,
      "data-focus": model.qwen4VizFocus,
      "data-phase": frame.phase,
      "data-expanded": model.rightPaneExpanded || isPopout ? "true" : "false",
      "data-frozen": model.qwen4VizFrozen ? "true" : "false",
      "aria-label": "Qwen4-35B-A3B 3D Inference Visualizer"
    })
    .children(
      // 1. Top Header & Controls
      h.div.class("oa-qwen4-viz-topbar").children(
        h.div.class("oa-qwen4-viz-title-group").children(
          Icon(h, { name: "box", size: 13 }),
          h.span
            .class("oa-qwen4-viz-title")
            .attrs({ "data-testid": "app-qwen4-viz-title" })
            .children("Qwen4-35B-A3B · 3D Inference"),
          h.span
            .class("oa-qwen4-viz-phase-badge")
            .attrs({
              "data-phase": frame.phase,
              "data-testid": "app-qwen4-viz-phase-badge"
            })
            .children(phaseLabel),
          h.span
            .class("oa-qwen4-viz-cost-badge")
            .attrs({ "data-testid": "app-qwen4-viz-cost-badge" })
            .children("$0.00")
        ),
        h.div.class("oa-qwen4-viz-toolbar").children(
          Button(h, {
            key: "qwen4-viz-freeze",
            size: "2xs",
            variant: "ghost",
            color: "secondary",
            selected: model.qwen4VizFrozen,
            attrs: {
              "data-testid": "app-qwen4-viz-freeze-btn",
              title: "Freeze / resume 3D telemetry animation (Space)"
            },
            onClick: AppMsg.Qwen4VizToggledFreeze(),
            children: h.span(model.qwen4VizFrozen ? "Frozen" : "Live")
          }),
          Button(h, {
            key: "qwen4-viz-accent",
            size: "2xs",
            variant: "ghost",
            color: "secondary",
            attrs: {
              "data-testid": "app-qwen4-viz-accent-btn",
              title: "Switch Grid Cyan / Monochrome palette (C)"
            },
            onClick: AppMsg.Qwen4VizToggledAccent(),
            children: h.span(model.qwen4VizAccent === "cyan" ? "Cyan" : "Mono")
          }),
          isElectronLocalModelHost() && !isPopout
            ? Button(h, {
                key: "qwen4-viz-popout",
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: {
                  "aria-label": "Pop out Qwen4 3D HUD window",
                  title: "Pop out into floating window",
                  "data-testid": "app-qwen4-viz-popout-btn"
                },
                onClick: AppMsg.Qwen4VizRequestedPopout({ poppedOut: true }),
                children: Icon(h, { name: "picture-in-picture", size: 12 })
              })
            : null,
          showStandaloneControls && !isPopout
            ? Button(h, {
                key: "qwen4-viz-expand",
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: {
                  "aria-label": model.rightPaneExpanded
                    ? "Restore 3D pane width"
                    : "Expand 3D pane to 75%",
                  title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
                  "data-testid": "app-qwen4-viz-expand-btn"
                },
                onClick: AppMsg.ToggledRightPaneExpanded(),
                children: Icon(h, {
                  name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
                  size: 12
                })
              })
            : null,
          !isPopout
            ? Button(h, {
                key: "qwen4-viz-close",
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: {
                  "aria-label": "Close Qwen4 3D Inference HUD",
                  title: "Close 3D Inference HUD",
                  "data-testid": "app-qwen4-viz-close-btn"
                },
                onClick: AppMsg.ClosedQwen4InferenceViz(),
                children: Icon(h, { name: "x", size: 12 })
              })
            : null
        )
      ),

      // 2. 7 Camera Focus Bookmarks (Overview + All 6 Unique Qwen4 Subsystems)
      h.div
        .class("oa-qwen4-viz-bookmarks")
        .attrs({
          role: "tablist",
          "aria-label": "Qwen4 3D architectural subsystems",
          "data-testid": "app-qwen4-viz-bookmarks"
        })
        .children(
          ...QWEN4_FOCUS_IDS.map((focusId: Qwen4FocusId) => {
            const spec = QWEN4_SUBSYSTEM_SPECS[focusId]
            const active = model.qwen4VizFocus === focusId
            return Button(h, {
              key: `qwen4-focus-${focusId}`,
              size: "2xs",
              variant: active ? "solid" : "outline",
              color: active ? "primary" : "secondary",
              className: "oa-qwen4-viz-bookmark-btn",
              attrs: {
                role: "tab",
                "aria-selected": String(active),
                "data-active": active ? "true" : undefined,
                "data-testid": `app-qwen4-viz-focus-${focusId}`,
                title: spec.fullTitle
              },
              onClick: AppMsg.Qwen4VizSelectedFocus({ focusId }),
              children: h.span(`${spec.badge.split("·")[0]?.trim()} · ${spec.shortTitle}`)
            })
          })
        ),

      // 3. Unobstructed Effect 3D WebGPU / Canvas2D Viewport (stable key so ResizeObserver smoothly updates WebGPU aspect!)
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

      // 3b. Clean Color-Coded Subsystem Legend Strip (below viewport — zero canvas obstruction)
      h.div
        .class("oa-qwen4-viz-legend")
        .attrs({ "data-testid": "app-qwen4-viz-legend" })
        .children(
          ...(
            [
              { focusId: "hc_streams", dot: "cyan", label: "4×2048 HC Trunk" },
              { focusId: "ple_ngram", dot: "amber", label: "20B PLE (0 MB VRAM)" },
              { focusId: "hybrid_stack", dot: "cobalt", label: "30 GDN · 10 QSA 1M" },
              { focusId: "moe_256", dot: "cyan", label: "256+1 Sparse MoE" },
              { focusId: "mtp_nextn", dot: "emerald", label: "blk.40 MTP Rollback" },
              { focusId: "vision_mmproj", dot: "violet", label: "27L Vision M-RoPE" }
            ] as const
          ).map((item) =>
            Button(h, {
              key: `qwen4-legend-${item.focusId}`,
              size: "2xs",
              variant: "ghost",
              color: "secondary",
              selected: model.qwen4VizFocus === item.focusId,
              className: "oa-qwen4-viz-legend-item",
              onClick: AppMsg.Qwen4VizSelectedFocus({ focusId: item.focusId }),
              children: [
                h.span.class(`oa-qwen4-viz-dot oa-qwen4-viz-dot-${item.dot}`).attrs({
                  "aria-hidden": "true"
                }),
                h.span(item.label)
              ]
            })
          )
        ),

      // 4. Live Inference Telemetry KPI Grid
      h.div
        .class("oa-qwen4-viz-kpis")
        .attrs({ "data-testid": "app-qwen4-viz-kpis" })
        .children(
          h.div.class("oa-qwen4-viz-kpi").children(
            h.span.class("oa-qwen4-viz-kpi-label").children("DECODE / TTFT"),
            h.span
              .class("oa-qwen4-viz-kpi-value")
              .attrs({ "data-testid": "app-qwen4-viz-kpi-speed" })
              .children(
                `${frame.metrics.decodeTokPerSec.toFixed(1)} tok/s · ${frame.metrics.ttftMs} ms`
              )
          ),
          h.div.class("oa-qwen4-viz-kpi").children(
            h.span.class("oa-qwen4-viz-kpi-label").children("PLE 20B MMAP"),
            h.span
              .class("oa-qwen4-viz-kpi-value")
              .attrs({ "data-testid": "app-qwen4-viz-kpi-ple" })
              .children(
                `${(frame.hardware.pleMmapMb / 1024).toFixed(1)} GB · 0 MB VRAM (${frame.metrics.pleStreamedKb} KB)`
              )
          ),
          h.div.class("oa-qwen4-viz-kpi").children(
            h.span.class("oa-qwen4-viz-kpi-label").children("30 GDN + 10 QSA"),
            h.span
              .class("oa-qwen4-viz-kpi-value")
              .attrs({ "data-testid": "app-qwen4-viz-kpi-qsa" })
              .children(
                `60 MB S_t · ${frame.metrics.qsaActiveBlocks}/512 blk (${cachePct}% cache)`
              )
          ),
          h.div.class("oa-qwen4-viz-kpi").children(
            h.span.class("oa-qwen4-viz-kpi-label").children("256+1 MOE / MTP"),
            h.span
              .class("oa-qwen4-viz-kpi-value")
              .attrs({ "data-testid": "app-qwen4-viz-kpi-mtp" })
              .children(
                frame.metrics.mtpActive
                  ? `8+1/256 (${QWEN4_ARCH_CONSTANTS.activeWeightsGbPerToken} GB) · K=${frame.metrics.draftK} (${frame.metrics.speculativeSpeedup.toFixed(2)}x)`
                  : `8+1/256 (${QWEN4_ARCH_CONSTANTS.activeWeightsGbPerToken} GB) · MTP standby`
              )
          ),
          h.div.class("oa-qwen4-viz-kpi").children(
            h.span.class("oa-qwen4-viz-kpi-label").children("TOKENS / THINK"),
            h.span
              .class("oa-qwen4-viz-kpi-value")
              .attrs({ "data-testid": "app-qwen4-viz-kpi-tokens" })
              .children(
                `in ${frame.metrics.promptTokens} · <think> ${frame.metrics.reasoningTokens} · out ${frame.metrics.completionTokens}`
              )
          ),
          h.div.class("oa-qwen4-viz-kpi").children(
            h.span.class("oa-qwen4-viz-kpi-label").children("27L VISION / TOOLS"),
            h.span
              .class("oa-qwen4-viz-kpi-value")
              .attrs({ "data-testid": "app-qwen4-viz-kpi-vision" })
              .children(
                `${
                  frame.metrics.visionTokens > 0
                    ? `${frame.metrics.visionTokens} <|image_pad|>`
                    : frame.metrics.visionReady
                      ? "mmproj ready"
                      : "text mode"
                } · ${frame.metrics.toolCallCount} tools`
              )
          )
        ),

      // 5. Interactive 40-Layer + blk.40.nextn Hybrid Stack Selector
      h.div
        .class("oa-qwen4-viz-layer-strip")
        .attrs({ "data-testid": "app-qwen4-viz-layer-strip" })
        .children(
          h.span
            .class("oa-qwen4-viz-layer-strip-label")
            .children("10×(3 GDN → 1 QSA) + nextn:"),
          h.div.class("oa-qwen4-viz-layer-pills").children(
            ...KEY_INSPECTABLE_LAYERS.map((layerIdx) => {
              const selected = model.qwen4VizSelectedLayer === layerIdx
              const label =
                layerIdx === 40
                  ? "40·MTP"
                  : layerIdx === 1
                    ? "1·PLE"
                    : isQwen4QsaLayer(layerIdx)
                      ? `${layerIdx}·QSA`
                      : `${layerIdx}·GDN`
              return Button(h, {
                key: `qwen4-layer-${layerIdx}`,
                size: "2xs",
                variant: selected ? "solid" : "ghost",
                color: selected ? "primary" : "secondary",
                className: "oa-qwen4-viz-layer-btn",
                attrs: {
                  "data-active": selected ? "true" : undefined,
                  "data-testid": `app-qwen4-viz-layer-${layerIdx}`,
                  title: describeQwen4Layer(layerIdx).title
                },
                onClick: AppMsg.Qwen4VizSelectedLayer({ layerIndex: layerIdx }),
                children: h.span(label)
              })
            })
          )
        ),

      // 6. Live Mathematical Formula & Innovation Inspector
      h.div
        .class("oa-qwen4-viz-math-card")
        .attrs({ "data-testid": "app-qwen4-viz-math-inspector" })
        .children(
          h.div.class("oa-qwen4-viz-math-head").children(
            h.span
              .class("oa-qwen4-viz-math-title")
              .attrs({ "data-testid": "app-qwen4-viz-math-title" })
              .children(activeSpec.fullTitle),
            h.span.class("oa-qwen4-viz-math-shape").children(activeSpec.headlineShape)
          ),
          h.pre
            .class("oa-qwen4-viz-math-eq")
            .attrs({ "data-testid": "app-qwen4-viz-math-eq-primary" })
            .children(`${activeSpec.equationPrimary}\n${activeSpec.equationSecondary}`),
          h.div.class("oa-qwen4-viz-math-layer-box").children(
            h.span
              .class("oa-qwen4-viz-math-layer-title")
              .attrs({ "data-testid": "app-qwen4-viz-layer-title" })
              .children(layerDesc.title),
            h.code.class("oa-qwen4-viz-math-layer-eq").children(layerDesc.equation),
            h.span.class("oa-qwen4-viz-math-layer-note").children(layerDesc.memoryNote)
          ),
          h.p.class("oa-qwen4-viz-math-why").children(activeSpec.whyUnique)
        )
    )
}
