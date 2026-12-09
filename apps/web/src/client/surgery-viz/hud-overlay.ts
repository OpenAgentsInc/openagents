// Firm reason: 6 (Minimal Pass 5 GPU HUD overlay for Behavioral Surgery 3D Studio — unobstructed viewport with targeting reticle on selection and optional single edge-tucked callout).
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
  type HudDrawList,
  type HudTheme
} from "@openagentsinc/effect-3d"
import type {
  SurgeryStudioSnapshot,
  SurgeryViewerAccent
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import type { SurgerySelectableEntity } from "./types.ts"

export interface SurgeryHudOverlayInput {
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly elapsed: number
  readonly dt: number
  readonly accentMode: SurgeryViewerAccent
  readonly showLabels: boolean
  readonly snapshot: SurgeryStudioSnapshot
  readonly selectedEntity: SurgerySelectableEntity | null
  readonly calloutCandidates: ReadonlyArray<SurgerySelectableEntity>
  readonly viewProj: Float32Array | null
}

export interface SurgeryHudOverlayHandle {
  readonly drawList: HudDrawList
  readonly render: (input: SurgeryHudOverlayInput) => void
}

export const buildSurgeryHudOverlay = (): Effect.Effect<
  SurgeryHudOverlayHandle,
  never,
  World | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const drawList = yield* world.createHudDrawList({
      label: "surgery.pass5.hud",
      maxQuads: 1024,
      maxStrokes: 2048
    })

    const sight: CalloutSightState = createCalloutSight(true)

    const render = (input: SurgeryHudOverlayInput): void => {
      const {
        viewportWidth: vw,
        viewportHeight: vh,
        elapsed,
        dt,
        accentMode,
        showLabels,
        snapshot,
        selectedEntity,
        calloutCandidates,
        viewProj
      } = input

      drawList.clear()
      if (!viewProj || vw < 200 || vh < 160) return

      const theme: HudTheme =
        accentMode === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME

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

      if (!showLabels) return
      const targetEntity = selectedEntity ?? calloutCandidates[0] ?? null
      if (!targetEntity) return

      const pt = projectWorldToScreen(targetEntity.anchor, viewProj, vw, vh)
      if (!pt.inFront || pt.x < 24 || pt.x > vw - 24 || pt.y < 32 || pt.y > vh - 32) return

      const summary = targetEntity.summarize(snapshot)
      const cardWidth = Math.min(264, Math.max(180, Math.floor(vw * 0.36)))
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

    return { drawList, render }
  })
