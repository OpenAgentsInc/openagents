/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Fiber, Layer } from "effect"
import {
  BrowserCanvasLayer,
  GpuBackend,
  World,
  startRenderLoop,
  stepAndRender,
  type RenderedFrame
} from "@openagentsinc/effect-3d"

const SpinningCubeScene = () => (
  <scene clearColor={[0.04, 0.06, 0.1, 1.0]}>
    <camera position={[0, 1.7, 4.4]} target={[0, 0, 0]} fovYDegrees={48} />
    <ambientLight intensity={0.25} />
    <directionalLight direction={[0.65, 0.9, 0.7]} intensity={1.1} />
    <group
      position={[0, 0, 0]}
      onFrame={(self, { dt }) => {
        self.rotateBy(dt * 0.65, dt * 1.15, dt * 0.25)
      }}
    >
      <box size={[1.35, 1.35, 1.35]} />
      <box
        size={[0.42, 0.42, 0.42]}
        position={[1.55, 0.35, 0]}
        tint={[1.0, 0.92, 0.65, 1.0]}
        onFrame={(self, { dt }) => {
          self.rotateBy(dt * 2.1, dt * 1.4, 0)
        }}
      />
    </group>
  </scene>
)

const canvas = document.getElementById("viewport") as HTMLCanvasElement | null
const hud = document.getElementById("hud")

if (canvas) {
  const AppLayer = Layer.mergeAll(
    World.layer(),
    BrowserCanvasLayer(canvas, { width: 640, height: 480 })
  )

  const program = Effect.scoped(
    Effect.gen(function* () {
      const gpu = yield* GpuBackend
      const world = yield* World
      yield* SpinningCubeScene()

      const reportFrame = (frame: RenderedFrame) => {
        if (hud) {
          hud.textContent = `backend=${frame.backend} frame=${frame.frame} draws=${frame.drawCalls} tris=${frame.triangles} entities=${world.activeEntityCount()} vram=${gpu.vramAllocatedBytes()}B`
        }
        ;(globalThis as Record<string, unknown>)["__EFFECT_3D_STATUS__"] = {
          ready: true,
          backend: frame.backend,
          frame: frame.frame,
          drawCalls: frame.drawCalls,
          triangles: frame.triangles,
          entities: world.activeEntityCount(),
          vramBytes: gpu.vramAllocatedBytes()
        }
      }

      // Render an immediate initial frame, then sustain the rAF loop until scope interruption
      const first = yield* stepAndRender(1 / 60)
      reportFrame(first)
      yield* startRenderLoop({ onFrameRendered: reportFrame })
      return yield* Effect.never
    })
  ).pipe(
    Effect.provide(AppLayer),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        const msg = String(cause)
        if (hud) hud.textContent = `error: ${msg}`
        ;(globalThis as Record<string, unknown>)["__EFFECT_3D_ERROR__"] = msg
      })
    )
  )

  const fiber = Effect.runFork(program)

  window.addEventListener("beforeunload", () => {
    void Effect.runPromise(Fiber.interrupt(fiber))
  })
}
