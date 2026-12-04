// Firm reason: 6 (Minimal Pass 5 GPU HUD overlay for Qwen4-35B-A3B 3D Inference Visualizer — unobstructed viewport with reticle on selection & optional labels).
import { Effect, Scope } from "effect"
import {
  GRID_CYAN_ACCENT_THEME,
  GRID_MONOCHROME_THEME,
  World,
  createCalloutSight,
  drawLeaderCallout,
  drawReticle,
  layoutLeaderCallouts,
  projectWorldToScreen,
  stepCalloutSight,
  type CalloutSightState,
  type FrameTimings,
  type GpuBackendKind,
  type HudDrawList,
  type HudTheme,
  type Vec3Tuple
} from "@openagentsinc/effect-3d"
import type {
  Qwen4FocusId,
  Qwen4InferenceTelemetryFrame,
  Qwen4ViewerAccent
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
  readonly showLabels: boolean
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

/**
 * Clean, unobstructed Pass 5 GPU HUD overlay:
 * - Zero permanent overlay boxes covering the 3D sculpture (all KPIs & formulas live cleanly below the viewport).
 * - Renders ONLY a crisp targeting reticle when the user clicks a 3D subsystem, plus at most 1 compact
 *   edge-tucked callout when `showLabels` is explicitly enabled.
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
      maxQuads: 1024,
      maxStrokes: 2048
    })

    const sight: CalloutSightState = createCalloutSight(true)

    const render = (input: Qwen4HudOverlayInput): void => {
      const {
        viewportWidth: vw,
        viewportHeight: vh,
        elapsed,
        dt,
        accentMode,
        showLabels,
        frame,
        selectedEntity,
        calloutCandidates,
        viewProj
      } = input

      drawList.clear()
      if (!viewProj || vw < 220 || vh < 180) return

      const theme: HudTheme =
        accentMode === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME

      // Render a crisp targeting reticle only when a specific 3D entity is selected
      if (selectedEntity) {
        const pt = projectWorldToScreen(selectedEntity.anchor, viewProj, vw, vh)
        if (pt.inFront && pt.x >= 20 && pt.x <= vw - 20 && pt.y >= 20 && pt.y <= vh - 20) {
          drawReticle(drawList, {
            x: pt.x,
            y: pt.y,
            radius: 15,
            rotationRad: elapsed * 0.55,
            locked: true,
            theme
          })
        }
      }

      // Only draw a single compact callout when labels are explicitly toggled on
      if (!showLabels) return
      const targetEntity = selectedEntity ?? calloutCandidates[0] ?? null
      if (!targetEntity) return

      const pt = projectWorldToScreen(targetEntity.anchor, viewProj, vw, vh)
      if (!pt.inFront || pt.x < 24 || pt.x > vw - 24 || pt.y < 32 || pt.y > vh - 32) return

      const summary = targetEntity.summarize(frame)
      const cardWidth = Math.min(252, Math.max(176, Math.floor(vw * 0.36)))
      const placements = layoutLeaderCallouts(
        [
          {
            id: targetEntity.key,
            anchorX: pt.x,
            anchorY: pt.y,
            width: cardWidth,
            height: 48,
            preferredSide: pt.x < vw * 0.5 ? "left" : "right"
          }
        ],
        {
          viewportWidth: vw,
          viewportHeight: vh,
          margin: 12,
          gap: 8
        }
      )
      const pl = placements[0]
      if (!pl) return
      stepCalloutSight(sight, true, dt)
      drawLeaderCallout(drawList, {
        placement: pl,
        title: targetEntity.label,
        subtitle: summary.subtitle,
        valueText: summary.line1,
        alpha: sight.alpha,
        active: true,
        theme
      })
    }

    return {
      drawList,
      render
    }
  })
