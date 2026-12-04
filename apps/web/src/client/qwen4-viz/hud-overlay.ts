// Firm reason: 6 (Pass 5 GPU HUD overlay for Qwen4-35B-A3B 3D Inference Visualizer using @openagentsinc/effect-3d HudDrawList).
import { Effect, Scope } from "effect"
import {
  GRID_CYAN_ACCENT_THEME,
  GRID_MONOCHROME_THEME,
  World,
  clamp,
  createCalloutSight,
  createHudTrail,
  drawHudFrame,
  drawHudText,
  drawLeaderCallout,
  drawReticle,
  drawSegmentedMeter,
  drawTelemetryTrace,
  layoutLeaderCallouts,
  projectWorldToScreen,
  stepCalloutSight,
  stepHudTrail,
  type CalloutSightState,
  type FrameTimings,
  type GpuBackendKind,
  type HudDrawList,
  type HudTheme,
  type Vec3Tuple
} from "@openagentsinc/effect-3d"
import {
  QWEN4_ARCH_CONSTANTS,
  type Qwen4FocusId,
  type Qwen4InferenceTelemetryFrame,
  type Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import type { Qwen4SelectableEntity } from "./types.ts"

export interface Qwen4HudOverlayInput {
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly elapsed: number
  readonly dt: number
  readonly focusId: Qwen4FocusId
  readonly accentMode: Qwen4ViewerAccent
  readonly frozen: boolean
  readonly frame: Qwen4InferenceTelemetryFrame
  readonly tokHistory: Float32Array
  readonly tokHistoryCount: number
  readonly selectedEntity: Qwen4SelectableEntity | null
  readonly calloutCandidates: ReadonlyArray<Qwen4SelectableEntity>
  readonly viewProj: Float32Array | null
  readonly cameraEye: Vec3Tuple
  readonly backendKind: GpuBackendKind
  readonly timings: FrameTimings
}

export interface Qwen4HudOverlayHandle {
  readonly drawList: HudDrawList
  readonly render: (input: Qwen4HudOverlayInput) => void
}

const MAX_LEADER_CALLOUTS = 3

/**
 * Pass 5 GPU-rendered 2D sci-fi HUD overlay powered by `@openagentsinc/effect-3d`:
 * - Projected 3D `LeaderCallout`s & `Reticle` anchored directly onto Qwen4's 3D subsystems
 * - Live `SegmentedMeter`s for `0 MB PLE VRAM`, `QSA Top-512 Budget`, and `MTP Turbo`
 * - Live `TelemetryTrace` sparkline for `decodeTokPerSec`.
 */
export const buildQwen4HudOverlay = (): Effect.Effect<
  Qwen4HudOverlayHandle,
  never,
  World | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const drawList = yield* world.createHudDrawList({
      label: "qwen4.pass5.hud",
      maxQuads: 4096,
      maxStrokes: 6144
    })

    const qsaTrail = createHudTrail(0)
    const moeTrail = createHudTrail(9 / 256)
    const mtpTrail = createHudTrail(0)
    const sights: Array<CalloutSightState> = [
      createCalloutSight(true),
      createCalloutSight(true),
      createCalloutSight(true)
    ]

    const render = (input: Qwen4HudOverlayInput): void => {
      const {
        viewportWidth: vw,
        viewportHeight: vh,
        elapsed,
        dt,
        accentMode,
        frozen,
        frame,
        tokHistory,
        tokHistoryCount,
        selectedEntity,
        calloutCandidates,
        viewProj,
        backendKind,
        timings
      } = input

      drawList.clear()
      if (vw < 200 || vh < 180) return

      const theme: HudTheme =
        accentMode === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME
      const isBusy =
        frame.phase !== "idle" && frame.phase !== "error" && frame.phase !== "booting"

      // Top-right compact GPU engine telemetry frame
      const gpuCardW = Math.min(284, vw - 24)
      const gpuCardX = Math.max(12, vw - gpuCardW - 12)
      const shortStatus = frozen
        ? "FRZN"
        : frame.phase === "streaming"
          ? "LIVE"
          : frame.phase === "reasoning"
            ? "THINK"
            : frame.phase === "verifying"
              ? "MTP"
              : frame.phase === "tool_call"
                ? "TOOL"
                : frame.phase.slice(0, 5).toUpperCase()
      const gpuFrame = drawHudFrame(drawList, {
        x: gpuCardX,
        y: 10,
        width: gpuCardW,
        height: 44,
        cut: "button",
        title: `QWEN4-35B-A3B · ${frame.hardware.quantization}`,
        statusChip: shortStatus,
        statusTone: frame.phase === "error" ? "fault" : isBusy ? "accent" : "dim",
        active: isBusy,
        theme
      })
      const vramMb = (timings.vramAllocatedBytes / (1024 * 1024)).toFixed(1)
      drawHudText(
        drawList,
        `${backendKind.toUpperCase()} · ${timings.drawCalls} DRW · ${vramMb}MB · $0.00`,
        gpuFrame.contentX,
        gpuFrame.contentY,
        {
          sizePx: 8.5,
          rgba: [0.76, 0.8, 0.84, 0.92]
        }
      )

      // Bottom-right live tok/s sparkline + Qwen4 architectural meters
      if (vh >= 270 && vw >= 340) {
        const meterW = Math.min(248, vw - 24)
        const meterX = Math.max(12, vw - meterW - 12)
        const traceY = vh - 142

        if (tokHistoryCount >= 2) {
          drawTelemetryTrace(drawList, {
            x: meterX,
            y: traceY,
            width: meterW,
            height: 32,
            primary: tokHistory.subarray(0, tokHistoryCount),
            maxValue: Math.max(40, frame.metrics.decodeTokPerSec * 1.35),
            primaryLabel: `DECODE ${frame.metrics.decodeTokPerSec.toFixed(1)} TOK/S`,
            theme
          })
        }

        const qsaShare = clamp(
          frame.metrics.qsaActiveBlocks / QWEN4_ARCH_CONSTANTS.topKvBlocks,
          0.04,
          1
        )
        const moeShare = (8 + 1) / 256
        const mtpShare = frame.metrics.mtpActive
          ? clamp(frame.metrics.avgAccept / Math.max(1, frame.metrics.draftK), 0.12, 1)
          : 0.04

        stepHudTrail(qsaTrail, qsaShare, dt)
        stepHudTrail(moeTrail, moeShare, dt)
        stepHudTrail(mtpTrail, mtpShare, dt)

        drawSegmentedMeter(drawList, {
          x: meterX,
          y: traceY + 66,
          width: meterW,
          height: 14,
          segments: 16,
          value: qsaShare,
          trail: qsaTrail,
          label: `QSA ${frame.metrics.qsaActiveBlocks}/512 BLK`,
          theme
        })
        drawSegmentedMeter(drawList, {
          x: meterX,
          y: traceY + 96,
          width: meterW,
          height: 14,
          segments: 16,
          value: mtpShare,
          trail: mtpTrail,
          label: frame.metrics.mtpActive
            ? `MTP ${frame.metrics.speculativeSpeedup.toFixed(2)}X · PLE 0MB VRAM`
            : `MTP OFF · PLE 0MB VRAM`,
          theme
        })
      }

      // 3D-projected Reticle + non-overlapping LeaderCallouts on active Qwen4 subsystems
      if (!viewProj || vh < 250) return

      if (selectedEntity) {
        const pt = projectWorldToScreen(selectedEntity.anchor, viewProj, vw, vh)
        if (pt.inFront && pt.x >= 16 && pt.x <= vw - 16 && pt.y >= 16 && pt.y <= vh - 16) {
          drawReticle(drawList, {
            x: pt.x,
            y: pt.y,
            radius: 17,
            rotationRad: elapsed * 0.65,
            locked: true,
            theme
          })
        }
      }

      const cardWidth = Math.min(264, Math.max(180, Math.floor(vw * 0.44)))
      const cardHeight = 52
      const layoutInputs = []
      const summaries: Array<{ readonly title: string; readonly subtitle: string; readonly valueText: string }> = []
      const matchedEntities: Array<Qwen4SelectableEntity> = []
      for (let i = 0; i < calloutCandidates.length && matchedEntities.length < MAX_LEADER_CALLOUTS; i += 1) {
        const ent = calloutCandidates[i]!
        const pt = projectWorldToScreen(ent.anchor, viewProj, vw, vh)
        if (!pt.inFront || pt.x < 24 || pt.x > vw - 24 || pt.y < 54 || pt.y > vh - 54) continue
        const summary = ent.summarize(frame)
        layoutInputs.push({
          id: ent.key,
          anchorX: pt.x,
          anchorY: pt.y,
          width: cardWidth,
          height: cardHeight,
          preferredSide: (pt.x < vw * 0.5 ? "left" : "right") as "left" | "right"
        })
        summaries.push({
          title: ent.label,
          subtitle: summary.subtitle,
          valueText: summary.line1
        })
        matchedEntities.push(ent)
      }

      if (layoutInputs.length > 0) {
        const placements = layoutLeaderCallouts(layoutInputs, {
          viewportWidth: vw,
          viewportHeight: vh,
          margin: 12,
          gap: 8
        })
        for (let i = 0; i < placements.length; i += 1) {
          const pl = placements[i]!
          const sum = summaries[i]!
          const sight = sights[i] ?? sights[0]!
          stepCalloutSight(sight, true, dt)
          drawLeaderCallout(drawList, {
            placement: pl,
            title: sum.title,
            subtitle: sum.subtitle,
            valueText: sum.valueText,
            alpha: sight.alpha,
            active: matchedEntities[i]?.key === selectedEntity?.key,
            theme
          })
        }
      }
    }

    return {
      drawList,
      render
    }
  })
