/** @jsxImportSource @openagentsinc/effect-3d */
import { Cause, Effect, Fiber, Layer } from "effect"
import {
  BoxGeometry,
  BrowserCanvasLayer,
  GpuBackend,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  World,
  startRenderLoop,
  stepAndRender,
  type RenderedFrame,
  type Vec3Tuple
} from "@openagentsinc/effect-3d"

const params = new URLSearchParams(window.location.search)
const forceCanvasFallback = params.get("fallback") === "canvas2d"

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
      const gridHandle = yield* world.registerGridPlane({
        minorSpacing: 4,
        majorEvery: 6,
        minorLight: 0.24,
        majorLight: 0.55,
        fogStart: 6,
        fogEnd: 90,
        extent: 240,
        color: [0.94, 0.94, 0.94, 1],
        pulseRings: [{ x: 0, z: 0, radius: 2.2, alpha: 0.85 }]
      })

      yield* (
        <scene clearColor={[0, 0, 0, 1]}>
          <camera position={[0, 3.6, 8.2]} target={[0, 0.8, 0]} fovYDegrees={46} />
          <ambientLight intensity={0.18} />
          <directionalLight direction={[0.5, 0.9, 0.6]} intensity={0.9} />
        </scene>
      )

      // Dark-core monolith occluders + instanced mini-pylons
      const boxGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
      const monolithEntity = yield* world.spawnScoped({
        transform: { position: [0, 1.1, 0], scale: [1.6, 2.2, 1.6] },
        mesh: { geometryHandleId: boxGeom.id, shaderHandleId: 0, tint: [0.008, 0.008, 0.008, 1] }
      })

      const instGpu = yield* gpu.createInstanceBuffer("pylons", 16)
      const instBatch = yield* world.createInstancedBatch({
        label: "satellite-pylons",
        geometryHandleId: boxGeom.id,
        capacity: 16,
        gpuBufferHandleId: instGpu.id
      })
      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2
        const r = 3.2
        const h = 0.6 + (i % 3) * 0.45
        instBatch.setInstanceTransform(i, Math.cos(angle) * r, h * 0.5, Math.sin(angle) * r, 0, angle, 0, 0.45, h, 0.45)
        instBatch.setInstanceColor(i, 0.015, 0.015, 0.015, 1, 1.0)
        instBatch.setInstanceState(
          i,
          1.0,
          i === 0 ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
          100 + i
        )
      }

      // Glowing 3D SDF wireframe cage + dashed vertical beam + pulse conduits
      const strokeBatch = yield* world.createStrokeBatch({
        label: "grid-strokes",
        maxSegments: 512,
        space: "world3d"
      })

      const rebuildStrokes = (elapsed: number) => {
        strokeBatch.clear()
        const white: readonly [number, number, number, number] = [0.94, 0.94, 0.94, 1]
        const cyan: readonly [number, number, number, number] = [0.216, 0.851, 0.851, 1]

        // Central monolith glowing wireframe cage (HDR light = 1.6 triggers quadratic-knee bloom)
        pushBoxWireframe(
          (a, b) => {
            strokeBatch.writer.push3d(a, b, white, 0.9, 4.2, 1.6, 1.6, "solid")
          },
          0,
          1.1,
          0,
          0.8,
          1.1,
          0.8
        )

        // Vertical HDR cyan load beam rising from central monolith
        strokeBatch.writer.push3d([0, 2.2, 0], [0, 4.8, 0], cyan, 1.2, 6.2, 2.4, 1.2, "solid")
        // Dashed draining beacon beside it
        strokeBatch.writer.push3d([-3.2, 0.8, 0], [-3.2, 3.6, 0], white, 0.9, 4.0, 1.4, 0.4, "dashed", 0, 14, 0)

        // Pulse conduits linking satellites to central monolith
        const phase = (elapsed * 0.55) % 1
        for (let i = 0; i < 6; i++) {
          const angle = (i / 6) * Math.PI * 2
          const sx = Math.cos(angle) * 3.2
          const sz = Math.sin(angle) * 3.2
          strokeBatch.writer.push3d(
            [sx, 0.25, sz],
            [0, 0.25, 0],
            i % 2 === 0 ? cyan : white,
            0.95,
            5.0,
            1.8,
            1.8,
            "pulse",
            (phase + i * 0.16) % 1,
            14,
            6
          )
          // Satellite wireframe top ring
          pushBoxWireframe(
            (a, b) => {
              strokeBatch.writer.push3d(a, b, i === 0 ? cyan : white, 0.7, 3.2, 1.2, 1.2, "solid")
            },
            sx,
            (0.6 + (i % 3) * 0.45) * 0.5,
            sz,
            0.23,
            (0.6 + (i % 3) * 0.45) * 0.5,
            0.23
          )
        }
      }

      // Straight-alpha post-tonemap cut-corner HUD frame + L-brackets
      const hudList = yield* world.createHudDrawList({ label: "hud-chrome" })
      const buildHud = () => {
        hudList.clear()
        const x = 16
        const y = 16
        const w = 188
        const h = 54
        const cut = 10
        // Translucent dark cut-corner panel backing
        hudList.pushCutRect(x, y, w, h, cut, [0, 0, 0, 0.76])
        // Faint 6-edge cut-corner perimeter
        const outline: readonly [number, number, number, number] = [0.45, 0.45, 0.45, 0.85]
        const bright: readonly [number, number, number, number] = [0.94, 0.94, 0.94, 1.0]
        const cyan: readonly [number, number, number, number] = [0.216, 0.851, 0.851, 1.0]
        hudList.pushStroke2d(x, y, x + w - cut, y, outline, 0.65, 1.6)
        hudList.pushStroke2d(x + w - cut, y, x + w, y + cut, outline, 0.65, 1.6)
        hudList.pushStroke2d(x + w, y + cut, x + w, y + h, outline, 0.65, 1.6)
        hudList.pushStroke2d(x + w, y + h, x + cut, y + h, outline, 0.65, 1.6)
        hudList.pushStroke2d(x + cut, y + h, x, y + h - cut, outline, 0.65, 1.6)
        hudList.pushStroke2d(x, y + h - cut, x, y, outline, 0.65, 1.6)
        // Bright corner bracket arms (top-left & bottom-right)
        hudList.pushStroke2d(x, y, x + 22, y, bright, 1.1, 2.2)
        hudList.pushStroke2d(x, y, x, y + 14, bright, 1.1, 2.2)
        hudList.pushStroke2d(x + w, y + h, x + w - 22, y + h, cyan, 1.1, 2.8)
        hudList.pushStroke2d(x + w, y + h, x + w, y + h - 14, cyan, 1.1, 2.8)
        // Bottom-right cut-corner reticle meter backing
        hudList.pushCutRect(width - 160, height - 48, 144, 32, 8, [0, 0, 0, 0.76])
        hudList.pushStroke2d(width - 150, height - 28, width - 30, height - 28, cyan, 1.2, 3.4, 1.2, 1.2, "dashed", 0, 10)
      }

      rebuildStrokes(0)
      buildHud()

      yield* world.onFrame(({ elapsed }) => {
        rebuildStrokes(elapsed)
        const ringR = 0.8 + ((elapsed * 1.4) % 4.2)
        const ringA = Math.max(0, 1 - ringR / 5.0)
        gridHandle.setPulseRings([{ x: 0, z: 0, radius: ringR, alpha: ringA }])
      })

      const first = yield* stepAndRender(1 / 60)
      const pickCenter = yield* gpu.pickEntityAt(width * 0.5, height * 0.5)

      const reportFrame = (frame: RenderedFrame) => {
        const t = gpu.getFrameTimings()
        if (hudEl) {
          hudEl.textContent =
            `backend=${frame.backend} bloom=${t.bloomActive} frame=${frame.frame} draws=${t.drawCalls} strokes=${t.strokeSegments} instances=${t.instanceCount} hudQuads=${t.hudQuads} pickCenter=${pickCenter.entityId} (${pickCenter.method}) vram=${t.vramAllocatedBytes}B/${t.vramBudgetBytes}B`
        }
        ;(globalThis as Record<string, unknown>)["__EFFECT_3D_RG_STATUS__"] = {
          ready: true,
          backend: frame.backend,
          bloomActive: t.bloomActive,
          frame: frame.frame,
          drawCalls: t.drawCalls,
          triangles: t.triangles,
          strokeSegments: t.strokeSegments,
          instanceCount: t.instanceCount,
          hudQuads: t.hudQuads,
          vramBytes: t.vramAllocatedBytes,
          vramBudgetBytes: t.vramBudgetBytes,
          liveResources: gpu.liveResourceCount(),
          monolithEntityId: monolithEntity.id,
          pickCenterEntityId: pickCenter.entityId,
          pickMethod: pickCenter.method
        }
      }

      reportFrame(first)
      yield* startRenderLoop({ onFrameRendered: reportFrame })
      return yield* Effect.never
    })
  ).pipe(
    Effect.provide(AppLayer),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        const squashed = Cause.squash(cause)
        const details =
          typeof squashed === "object" && squashed !== null
            ? JSON.stringify(squashed)
            : String(squashed)
        const msg = `${Cause.pretty(cause)} | details=${details}`
        if (hudEl) hudEl.textContent = `error: ${details}`
        ;(globalThis as Record<string, unknown>)["__EFFECT_3D_RG_ERROR__"] = msg
      })
    )
  )

  const fiber = Effect.runFork(program)

  window.addEventListener("beforeunload", () => {
    void Effect.runPromise(Fiber.interrupt(fiber))
  })
}
