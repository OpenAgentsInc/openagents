/** @jsxImportSource @openagentsinc/effect-3d */
import { Cause, Effect, Layer } from "effect"
import {
  BoxGeometry,
  BrowserCanvasLayer,
  GRID_CYAN_ACCENT_THEME,
  GRID_MONOCHROME_THEME,
  GpuBackend,
  HUD_QUAD_WGSL,
  World,
  createCalloutSight,
  createHudTrail,
  drawAdvisoryBanner,
  drawHudFrame,
  drawLeaderCallout,
  drawReticle,
  drawSegmentedMeter,
  drawTelemetryTrace,
  layoutLeaderCallouts,
  projectWorldToScreen,
  startRenderLoop,
  stepAndRender,
  stepCalloutSight,
  stepHudTrail,
  type RenderedFrame,
  type Vec3Tuple
} from "@openagentsinc/effect-3d"

const params = new URLSearchParams(window.location.search)
const forceCanvasFallback = params.get("fallback") === "canvas2d"
const modeParam = params.get("mode") === "cyan" ? "cyan" : "monochrome"
const theme = modeParam === "cyan" ? GRID_CYAN_ACCENT_THEME : GRID_MONOCHROME_THEME

if (forceCanvasFallback) {
  try {
    Object.defineProperty(navigator, "gpu", {
      value: undefined,
      configurable: true
    })
  } catch {
    // ignore if non-configurable
  }
}

const canvas = document.getElementById("viewport") as HTMLCanvasElement | null
const hudEl = document.getElementById("hud")

const pushBoxWireframe = (
  push: (a: Vec3Tuple, b: Vec3Tuple) => void,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number
): void => {
  const c000: Vec3Tuple = [cx - hx, cy - hy, cz - hz]
  const c100: Vec3Tuple = [cx + hx, cy - hy, cz - hz]
  const c110: Vec3Tuple = [cx + hx, cy + hy, cz - hz]
  const c010: Vec3Tuple = [cx - hx, cy + hy, cz - hz]
  const c001: Vec3Tuple = [cx - hx, cy - hy, cz + hz]
  const c101: Vec3Tuple = [cx + hx, cy - hy, cz + hz]
  const c111: Vec3Tuple = [cx + hx, cy + hy, cz + hz]
  const c011: Vec3Tuple = [cx - hx, cy + hy, cz + hz]
  push(c000, c100)
  push(c100, c110)
  push(c110, c010)
  push(c010, c000)
  push(c001, c101)
  push(c101, c111)
  push(c111, c011)
  push(c011, c001)
  push(c000, c001)
  push(c100, c101)
  push(c110, c111)
  push(c010, c011)
}

if (canvas) {
  const width = 640
  const height = 480
  const AppLayer = Layer.mergeAll(
    World.layer({ clearColor: [0, 0, 0, 1] }),
    BrowserCanvasLayer(canvas, {
      width,
      height,
      vramBudgetBytes: 64 * 1024 * 1024,
      ...(forceCanvasFallback ? { gpu: undefined } : {})
    })
  )

  const program = Effect.scoped(
    Effect.gen(function* () {
      const world = yield* World
      const gpu = yield* GpuBackend

      yield* world.setClearColor([0, 0, 0, 1])
      yield* world.registerGridPlane({
        minorSpacing: 4,
        majorEvery: 6,
        minorLight: 0.24,
        majorLight: 0.55,
        fogStart: 6,
        fogEnd: 95,
        extent: 240,
        color: [0.94, 0.94, 0.94, 1],
        pulseRings: modeParam === "cyan" ? [{ x: 0, z: 0, radius: 2.4, alpha: 0.75 }] : []
      })

      yield* (
        <scene clearColor={[0, 0, 0, 1]}>
          <camera position={[0, 3.4, 8.0]} target={[0, 0.9, 0]} fovYDegrees={46} />
          <ambientLight intensity={0.18} />
          <directionalLight direction={[0.5, 0.9, 0.6]} intensity={0.9} />
        </scene>
      )

      const boxGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
      yield* world.spawnScoped({
        transform: { position: [0, 1.1, 0], scale: [1.5, 2.2, 1.5] },
        mesh: { geometryHandleId: boxGeom.id, shaderHandleId: 0, tint: [0.008, 0.008, 0.008, 1] }
      })

      const strokes = yield* world.createStrokeBatch({
        label: "world-wire",
        maxSegments: 256,
        space: "world3d"
      })
      const hud = yield* world.createHudDrawList({
        label: "hud-showcase",
        maxQuads: 2048,
        maxStrokes: 4096
      })

      const primarySamples = new Float32Array(48)
      const secondarySamples = new Float32Array(48)
      for (let i = 0; i < 48; i++) {
        primarySamples[i] = 44 + 14 * Math.sin(i * 0.28) + 4 * Math.cos(i * 0.65)
        secondarySamples[i] = 18 + 6 * Math.cos(i * 0.22)
      }

      const meterTrail = createHudTrail(0.84)
      const sightA = createCalloutSight(true)
      const sightB = createCalloutSight(true)

      // Verify WebGPU HUD_QUAD_WGSL shader compilation directly when WebGPU is active
      let wgslCompileErrorCount = 0
      if (!forceCanvasFallback && typeof navigator !== "undefined" && "gpu" in navigator) {
        const navGpu = (navigator as unknown as {
          gpu?: {
            requestAdapter: () => Promise<{
              requestDevice: () => Promise<{
                createShaderModule: (d: { label: string; code: string }) => {
                  getCompilationInfo: () => Promise<{
                    messages: ReadonlyArray<{ type: string; message: string }>
                  }>
                }
                destroy: () => void
              }>
            } | null>
          }
        }).gpu
        if (navGpu) {
          wgslCompileErrorCount = yield* Effect.promise(async () => {
            const adapter = await navGpu.requestAdapter()
            if (!adapter) return -1
            const dev = await adapter.requestDevice()
            try {
              const mod = dev.createShaderModule({ label: "hud-quad-check", code: HUD_QUAD_WGSL })
              const info = await mod.getCompilationInfo()
              return info.messages.filter((m) => m.type === "error").length
            } finally {
              dev.destroy()
            }
          })
        }
      }

      let lastViewProj: Float32Array | null = null
      yield* world.onRenderPass("opaque", (ctx) => {
        lastViewProj = ctx.snapshot.viewProjMatrix
      })

      const rebuildScene = (elapsed: number, dt: number) => {
        strokes.clear()
        const white = theme.white
        const accent = theme.accent
        pushBoxWireframe(
          (a, b) => {
            strokes.writer.push3d(a, b, white, 0.9, 4.4, 1.8, 1.8, "solid")
          },
          0,
          1.1,
          0,
          0.75,
          1.1,
          0.75
        )
        strokes.writer.push3d([0, 2.2, 0], [0, 4.4, 0], accent, 1.1, 5.6, 2.2, 1.0, "solid")
        strokes.writer.push3d([-2.4, 0.3, 0], [0, 0.3, 0], accent, 0.9, 4.5, 1.8, 1.8, "pulse", (elapsed * 0.6) % 1)
        strokes.writer.push3d([2.4, 0.3, 0], [0, 0.3, 0], white, 0.9, 4.0, 1.5, 1.5, "dashed")

        stepHudTrail(meterTrail, 0.58, dt)
        stepCalloutSight(sightA, true, dt)
        stepCalloutSight(sightB, true, dt)

        hud.clear()
        // 1. Top-left Cut-Corner HudFrame
        drawHudFrame(hud, {
          x: 14,
          y: 14,
          width: 232,
          height: 58,
          title: "SIGNAL MONITOR",
          statusChip: modeParam === "cyan" ? "CYAN" : "MONO",
          statusTone: "accent",
          active: true,
          theme
        })

        // 2. Top-right Rocinante AdvisoryBanner
        drawAdvisoryBanner(hud, {
          x: width - 238,
          y: 14,
          width: 224,
          height: 76,
          title: "FAULT ADVISORY",
          detail: "Node 02 latency ≥ 65 ms",
          active: true,
          theme
        })

        // 3. Bottom-left TelemetryTrace inside a HudFrame
        const traceFrame = drawHudFrame(hud, {
          x: 14,
          y: height - 150,
          width: 248,
          height: 136,
          title: "WAVEFORM · Δ 0.02",
          statusChip: "LIVE",
          theme
        })
        drawTelemetryTrace(hud, {
          x: traceFrame.contentX,
          y: traceFrame.contentY,
          width: traceFrame.contentWidth,
          height: traceFrame.contentHeight,
          primary: primarySamples,
          secondary: secondarySamples,
          unit: "tok/s",
          primaryLabel: "CH0",
          secondaryLabel: "CH1",
          threshold: 52,
          timeSpanLabel: "T - 20 S",
          theme
        })

        // 4. Bottom-right SegmentedMeters (horizontal with HudTrail + stale status + radial)
        const meterFrame = drawHudFrame(hud, {
          x: width - 252,
          y: height - 150,
          width: 238,
          height: 136,
          title: "INSTRUMENT BANKS",
          theme
        })
        drawSegmentedMeter(hud, {
          x: meterFrame.contentX,
          y: meterFrame.contentY,
          width: meterFrame.contentWidth - 68,
          height: 30,
          label: "LOAD",
          value: 0.58,
          trail: meterTrail,
          threshold: 0.65,
          theme
        })
        drawSegmentedMeter(hud, {
          x: meterFrame.contentX,
          y: meterFrame.contentY + 38,
          width: meterFrame.contentWidth - 68,
          height: 30,
          label: "CACHE",
          value: 0,
          status: "stale",
          theme
        })
        drawSegmentedMeter(hud, {
          x: meterFrame.contentX + meterFrame.contentWidth - 62,
          y: meterFrame.contentY + 2,
          width: 62,
          height: 68,
          label: "UTIL",
          value: 0.72,
          orientation: "radial",
          threshold: 0.8,
          theme
        })

        // 5 & 6. World-projected Reticle + De-overlapped LeaderCallouts
        const vp = lastViewProj
        if (vp) {
          drawReticle(hud, {
            worldPos: [0, 1.1, 0],
            viewProj: vp,
            viewport: { width, height },
            radius: 26,
            rotationRad: elapsed * 0.35,
            locked: true,
            label: "CORE 01",
            rangeText: "RNG 8.0 M",
            theme
          })
          const pA = projectWorldToScreen([-1.1, 1.8, 0], vp, width, height)
          const pB = projectWorldToScreen([0.9, 1.7, 0], vp, width, height)
          const placements = layoutLeaderCallouts(
            [
              { id: "a", anchorX: pA.x, anchorY: pA.y, width: 118, height: 32, preferredSide: "left" },
              { id: "b", anchorX: pB.x, anchorY: pB.y, width: 118, height: 32, preferredSide: "right" }
            ],
            { viewportWidth: width, viewportHeight: height }
          )
          if (placements[0]) {
            drawLeaderCallout(hud, {
              placement: placements[0],
              title: "BUS A",
              subtitle: "SYNC → NOMINAL",
              valueText: "58%",
              alpha: sightA.alpha,
              theme
            })
          }
          if (placements[1]) {
            drawLeaderCallout(hud, {
              placement: placements[1],
              title: "CORE B",
              subtitle: "TEMP 41° ±1",
              valueText: "OK",
              active: true,
              alpha: sightB.alpha,
              theme
            })
          }
        }
      }

      // First step populates lastViewProj; second step renders full projected HUD
      yield* stepAndRender(1 / 60)
      rebuildScene(0.2, 1 / 60)
      const frame = yield* stepAndRender(1 / 60)

      yield* world.onFrame(({ elapsed, dt }) => {
        rebuildScene(elapsed, dt)
      })

      const reportFrame = (f: RenderedFrame) => {
        const t = gpu.getFrameTimings()
        if (hudEl) {
          hudEl.textContent =
            `backend=${f.backend} mode=${modeParam} frame=${f.frame} totalDraws=${t.drawCalls} hudQuads=${t.hudQuads} strokes=${t.strokeSegments} wgslErrors=${wgslCompileErrorCount} vram=${t.vramAllocatedBytes}B`
        }
        ;(globalThis as Record<string, unknown>)["__EFFECT_3D_HUD_STATUS__"] = {
          ready: true,
          backend: f.backend,
          mode: modeParam,
          frame: f.frame,
          drawCalls: t.drawCalls,
          // Pass 5 emits at most 2 draw calls (1 instanced HUD quad batch + 1 instanced 2D stroke batch)
          hudPassDrawCalls: (t.hudQuads > 0 ? 1 : 0) + (hud.strokeCount() > 0 ? 1 : 0),
          hudQuads: t.hudQuads,
          hudStrokes: hud.strokeCount(),
          strokeSegments: t.strokeSegments,
          wgslCompileErrorCount,
          vramBytes: t.vramAllocatedBytes,
          liveResources: gpu.liveResourceCount()
        }
      }

      reportFrame(frame)
      yield* startRenderLoop({ onFrameRendered: reportFrame })
      return yield* Effect.never
    })
  ).pipe(
    Effect.provide(AppLayer),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        const msg = Cause.pretty(cause)
        if (hudEl) hudEl.textContent = `ERROR: ${msg}`
        ;(globalThis as Record<string, unknown>)["__EFFECT_3D_HUD_STATUS__"] = {
          ready: false,
          error: msg
        }
      })
    )
  )

  void Effect.runPromise(program)
}
