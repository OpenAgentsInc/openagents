import { Effect, Scope } from "effect"
import {
  GRID_CYAN_ACCENT_THEME,
  GRID_MONOCHROME_THEME,
  World,
  clamp,
  createCalloutSight,
  createHudTrail,
  drawAdvisoryBanner,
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
} from "../../../packages/effect-3d/index.ts"
import type {
  InferenceTelemetryFrame,
  InferenceViewerAccent,
  InferenceViewerTier
} from "../../shared/inference-telemetry.ts"
import {
  PHASE_LABELS,
  formatGpuFrozenLabel,
  formatModelHeadline,
  resolveInferenceProvenance,
  type InferenceHudStore,
  type SelectableEntityDescriptor
} from "./store.ts"

export interface HudChromeRenderInput {
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly topInsetPx?: number | undefined
  readonly bottomInsetPx?: number | undefined
  readonly elapsed: number
  readonly dt: number
  readonly tier: InferenceViewerTier
  readonly accentMode: InferenceViewerAccent
  readonly reducedMotion: boolean
  readonly store: InferenceHudStore
  readonly frame: InferenceTelemetryFrame | null
  readonly selectedEntity: SelectableEntityDescriptor | null
  readonly tierCalloutEntities: ReadonlyArray<SelectableEntityDescriptor>
  readonly viewProj: Float32Array | null
  readonly cameraEye: Vec3Tuple
  readonly backendKind: GpuBackendKind
  readonly timings: FrameTimings
}

export interface HudChromeHandle {
  readonly drawList: HudDrawList
  readonly render: (input: HudChromeRenderInput) => void
}

const MAX_CALLOUTS = 3

/**
 * Pass 5 GPU-rendered 2D sci-fi HUD overlay powered by `@openagentsinc/effect-3d`'s
 * `HudDrawList`, `HudFrame`, `Reticle`, `TelemetryTrace`, `SegmentedMeter`,
 * `LeaderCallout`, `AdvisoryBanner`, and `MsdfText`.
 *
 * Positioned cleanly inside the open canvas region between the compact interactive top/bottom
 * DOM rails so GPU typography and DOM buttons never overlap.
 */
export const buildHudChrome = (): Effect.Effect<HudChromeHandle, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const drawList = yield* world.createHudDrawList({
      label: "ihud.pass5.overlay",
      maxQuads: 4096,
      maxStrokes: 6144
    })

    const kvTrail = createHudTrail(0)
    const ctxTrail = createHudTrail(0)
    const memTrail = createHudTrail(0)
    const dsparkTrail = createHudTrail(0)
    const calloutSights: Array<CalloutSightState> = [
      createCalloutSight(true),
      createCalloutSight(true),
      createCalloutSight(true)
    ]

    const render = (input: HudChromeRenderInput): void => {
      const {
        viewportWidth: vw,
        viewportHeight: vh,
        elapsed,
        dt,
        tier,
        accentMode,
        reducedMotion,
        store,
        frame,
        selectedEntity,
        tierCalloutEntities,
        viewProj,
        cameraEye,
        backendKind,
        timings
      } = input

      drawList.clear()
      if (vw < 160 || vh < 160) return

      const theme: HudTheme =
        accentMode === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME
      const provenance = resolveInferenceProvenance(frame, tier)
      const phase = frame?.phase ?? "idle"
      const compact = vw < 520

      // 1. Top-left GPU cut-corner telemetry header card (positioned cleanly below top DOM rail)
      const topY = Math.max(compact ? 108 : 100, input.topInsetPx ?? 0)
      const headerW = Math.min(compact ? vw - 24 : 316, vw - 24)
      const headerH = 44
      if (vh >= 310) {
        const tlFrame = drawHudFrame(drawList, {
          x: 12,
          y: topY,
          width: headerW,
          height: headerH,
          cut: "button",
          title: formatModelHeadline(frame).slice(0, 26),
          statusChip: provenance.kind === "probe" ? "PROBE" : PHASE_LABELS[phase],
          statusTone:
            phase === "error"
              ? "fault"
              : provenance.kind === "probe" || phase !== "idle"
                ? "accent"
                : "dim",
          active: phase !== "idle",
          theme
        })
        const vramMb = (timings.vramAllocatedBytes / (1024 * 1024)).toFixed(1)
        const modeTag = formatGpuFrozenLabel(frame, store.latestFrame(), store.isFrozen())
        drawHudText(
          drawList,
          `${backendKind.toUpperCase()} · ${timings.drawCalls} DRW · ${vramMb}MB · ${modeTag}`,
          tlFrame.contentX,
          tlFrame.contentY,
          {
            sizePx: 8,
            tracking: 0.05,
            rgba: store.isFrozen() ? theme.accent : theme.light,
            maxWidthPx: tlFrame.contentWidth
          }
        )
      }

      // 2. Centered Advisory Banner for cloud-only Tiers 2/3, error fault, or 65% obs-mask gate
      const showCloudAdvisory = provenance.kind === "cloud_advisory"
      const showErrorAdvisory = phase === "error"
      const showObsMaskAdvisory = frame?.pipeline.harnessObsMaskTriggered === true
      if ((showCloudAdvisory || showErrorAdvisory || showObsMaskAdvisory) && vh >= 300) {
        const bannerW = Math.min(340, vw - 28)
        const bannerH = 56
        const bannerX = Math.max(14, (vw - bannerW) * 0.5)
        const bannerY = Math.min(topY + headerH + 10, vh * 0.38)
        const title = showErrorAdvisory
          ? "INFERENCE FAULT"
          : showCloudAdvisory
            ? "CLOUD SESSION ADVISORY"
            : "65% OBS-MASK COMPACTION"
        const detail = showErrorAdvisory
          ? `PHASE ERROR · ${frame?.providerId.toUpperCase() ?? "RUNTIME"}`
          : showCloudAdvisory
            ? "LOCAL PSIONIC GPU REQUIRED FOR LIVE TENSOR PROBE"
            : "KV-PRESERVING HARNESS GATE ENGAGED"
        drawAdvisoryBanner(drawList, {
          x: bannerX,
          y: bannerY,
          width: bannerW,
          height: bannerH,
          title,
          detail,
          severity: showErrorAdvisory ? "fault" : showCloudAdvisory ? "info" : "warning",
          active: true,
          statusText: showCloudAdvisory ? "SCHEMATIC ONLY" : undefined,
          theme
        })
      }

      // 3. Lower-left live tok/s & ITL TelemetryTrace + 4 SegmentedMeter bars
      // Positioned cleanly above the bottom DOM strip using live measured DOM inset.
      // Reserve >= 20px per horizontal meter row (13px label header + 6px bar + 2px gap).
      const bottomReserve = Math.max(compact ? 196 : 186, input.bottomInsetPx ?? 0)
      const instrH = compact ? 116 : 128
      const instrY = vh - bottomReserve - instrH
      if (instrY > topY + headerH + 12) {
        const instrW = Math.min(compact ? vw - 24 : 420, vw - 24)
        const blFrame = drawHudFrame(drawList, {
          x: 12,
          y: instrY,
          width: instrW,
          height: instrH,
          cut: "button",
          title: "LIVE TELEMETRY",
          statusChip: store.isFrozen()
            ? `FROZEN -${store.frozenOffsetSeconds().toFixed(1)}s`
            : provenance.kind === "probe"
              ? "PROBE"
              : "STREAM",
          statusTone: store.isFrozen() ? "fault" : "accent",
          theme
        })

        const sampleCount = store.fillTraceBuffers()
        let peakTok = 30
        for (let i = 0; i < store.tokHistory.length; i++) {
          const v = store.tokHistory[i]!
          if (v > peakTok) peakTok = v
        }

        const traceW = Math.max(108, Math.floor(blFrame.contentWidth * 0.46))
        drawTelemetryTrace(drawList, {
          x: blFrame.contentX,
          y: blFrame.contentY,
          width: traceW,
          height: blFrame.contentHeight,
          primary: store.tokHistory,
          secondary: store.itlHistory,
          minValue: 0,
          maxValue: Math.ceil(peakTok / 10) * 10,
          unit: "t/s",
          primaryLabel: "TOK",
          secondaryLabel: "ITL",
          status: sampleCount > 0 ? "ok" : "unknown",
          nowLabel: store.isFrozen() ? "HOLD" : "NOW",
          theme
        })

        // Compute normalized meter values
        const kvFrac = frame ? clamp(frame.runtime.cacheHitRate, 0, 1) : 0
        const ctxFrac = frame
          ? frame.runtime.ctxLimit > 0
            ? clamp(frame.runtime.promptTokens / frame.runtime.ctxLimit, 0, 1)
            : clamp(frame.pipeline.harnessCtxFraction, 0, 1)
          : 0
        const memUsedMb = frame
          ? frame.hardware.weightsMb + frame.hardware.kvCacheMb + frame.hardware.scratchMb
          : 0
        const memFrac =
          frame && frame.hardware.totalMb > 0 ? clamp(memUsedMb / frame.hardware.totalMb, 0, 1) : 0
        const dsparkStep = frame?.tensorProbe?.dsparkStep
        const dsparkFrac = dsparkStep
          ? clamp(dsparkStep.acceptedCount / Math.max(1, dsparkStep.draftedIds.length), 0, 1)
          : frame?.runtime.dsparkActive
            ? 0.72
            : 0

        stepHudTrail(kvTrail, kvFrac, dt)
        stepHudTrail(ctxTrail, ctxFrac, dt)
        stepHudTrail(memTrail, memFrac, dt)
        stepHudTrail(dsparkTrail, dsparkFrac, dt)

        const metersX = blFrame.contentX + traceW + 8
        const metersW = Math.max(84, blFrame.contentWidth - traceW - 8)
        const metricStatus = frame ? "ok" : "unknown"
        const rowH = Math.max(14, Math.floor((blFrame.contentHeight - 6) / 4))

        drawSegmentedMeter(drawList, {
          x: metersX,
          y: blFrame.contentY,
          width: metersW,
          height: rowH,
          label: "KV HIT",
          value: frame ? kvFrac : null,
          status: metricStatus,
          trail: kvTrail,
          segments: 18,
          theme
        })
        drawSegmentedMeter(drawList, {
          x: metersX,
          y: blFrame.contentY + rowH + 2,
          width: metersW,
          height: rowH,
          label: "CTX 65%",
          value: frame ? ctxFrac : null,
          status: metricStatus,
          trail: ctxTrail,
          threshold: 0.65,
          segments: 18,
          theme
        })
        drawSegmentedMeter(drawList, {
          x: metersX,
          y: blFrame.contentY + (rowH + 2) * 2,
          width: metersW,
          height: rowH,
          label: "MEM",
          value: frame && frame.hardware.totalMb > 0 ? memFrac : null,
          status: frame && frame.hardware.totalMb > 0 ? "ok" : "unknown",
          trail: memTrail,
          segments: 18,
          theme
        })
        drawSegmentedMeter(drawList, {
          x: metersX,
          y: blFrame.contentY + (rowH + 2) * 3,
          width: metersW,
          height: rowH,
          label: "DSPARK",
          value: frame?.runtime.dsparkActive || dsparkStep ? dsparkFrac : null,
          status: frame?.runtime.dsparkActive || dsparkStep ? "ok" : "unknown",
          trail: dsparkTrail,
          segments: 18,
          theme
        })
      }

      // 4. World-projected Reticle + De-Overlapped Leader Callouts
      if (viewProj) {
        if (selectedEntity) {
          const a = selectedEntity.anchor
          const dist = Math.hypot(
            a[0] - cameraEye[0],
            a[1] - cameraEye[1],
            a[2] - cameraEye[2]
          )
          drawReticle(drawList, {
            worldPos: a,
            viewProj,
            viewport: { width: vw, height: vh },
            radius: compact ? 20 : 25,
            rotationRad: reducedMotion ? 0 : elapsed * 0.45,
            locked: true,
            label: selectedEntity.label,
            rangeText: `RNG ${dist.toFixed(1)} M`,
            theme
          })
        }

        // Project up to 3 de-overlapped callouts for the current tier
        const count = Math.min(MAX_CALLOUTS, tierCalloutEntities.length)
        const layoutInputs: Array<{
          readonly id: string
          readonly anchorX: number
          readonly anchorY: number
          readonly width: number
          readonly height: number
          readonly preferredSide: "left" | "right"
        }> = []
        const visibleMeta: Array<{
          readonly entity: SelectableEntityDescriptor
          readonly sightIdx: number
        }> = []

        const minY = topY + headerH + 8
        const maxY = Math.max(minY + 40, instrY - 8)

        for (let i = 0; i < count; i++) {
          const ent = tierCalloutEntities[i]!
          const proj = projectWorldToScreen(ent.anchor, viewProj, vw, vh)
          const inBounds =
            proj.inFront &&
            proj.x > 28 &&
            proj.x < vw - 28 &&
            proj.y > minY &&
            proj.y < maxY
          stepCalloutSight(calloutSights[i]!, inBounds, dt)
          if (calloutSights[i]!.alpha > 0.05 && proj.inFront) {
            layoutInputs.push({
              id: ent.key,
              anchorX: proj.x,
              anchorY: proj.y,
              width: compact ? 116 : 142,
              height: 28,
              preferredSide: proj.x < vw * 0.5 ? "left" : "right"
            })
            visibleMeta.push({ entity: ent, sightIdx: i })
          }
        }

        if (layoutInputs.length > 0) {
          const placements = layoutLeaderCallouts(layoutInputs, {
            viewportWidth: vw,
            viewportHeight: vh,
            margin: 18
          })
          for (let i = 0; i < placements.length; i++) {
            const place = placements[i]!
            const meta = visibleMeta[i]!
            const summary = meta.entity.summarize(frame)
            drawLeaderCallout(drawList, {
              placement: place,
              title: meta.entity.label,
              subtitle: summary.line1,
              active: selectedEntity?.key === meta.entity.key,
              alpha: calloutSights[meta.sightIdx]!.alpha,
              theme
            })
          }
        }
      }
    }

    return {
      drawList,
      render
    }
  })
