import fs from "node:fs"
import { Effect, Layer } from "effect"
import {
  AmbientLight,
  Box,
  Camera,
  DirectionalLight,
  GpuBackend,
  Group,
  NativeHeadlessGpuLayer,
  Scene,
  World,
  encodePpm,
  renderAsciiPreview,
  runFrames
} from "../index.ts"

const args = process.argv.slice(2)
const outFlagIdx = args.indexOf("--out")
const outPath = outFlagIdx >= 0 ? args[outFlagIdx + 1] : undefined

const HelloWorldScene = Scene({
  clearColor: [0.04, 0.06, 0.1, 1.0],
  children: [
    Camera({ position: [0, 1.7, 4.4], target: [0, 0, 0], fovYDegrees: 48 }),
    AmbientLight({ intensity: 0.25 }),
    DirectionalLight({ direction: [0.65, 0.9, 0.7], intensity: 1.1 }),
    Group({
      position: [0, 0, 0],
      onFrame: (self, { dt }) => {
        self.rotateBy(dt * 0.65, dt * 1.15, dt * 0.25)
      },
      children: [
        Box({ size: [1.35, 1.35, 1.35] }),
        Box({
          size: [0.42, 0.42, 0.42],
          position: [1.55, 0.35, 0],
          tint: [1.0, 0.92, 0.65, 1.0],
          onFrame: (self, { dt }) => {
            self.rotateBy(dt * 2.1, dt * 1.4, 0)
          }
        })
      ]
    })
  ]
})

const program = Effect.gen(function* () {
  const gpu = yield* GpuBackend
  const world = yield* World

  const frames = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* HelloWorldScene
      const activeDuringScene = world.activeEntityCount()
      const vramDuringScene = gpu.vramAllocatedBytes()
      const rendered = yield* runFrames(24, 1 / 30)
      return { rendered, activeDuringScene, vramDuringScene }
    })
  )

  const last = frames.rendered[frames.rendered.length - 1]!
  const rgba = yield* gpu.readbackRgba()

  if (outPath) {
    fs.writeFileSync(outPath, encodePpm(last.width, last.height, rgba))
  }

  console.log(
    `@openagentsinc/effect-3d hello-world (${last.backend}, ${last.width}x${last.height}, ${frames.rendered.length} frames)`
  )
  console.log(
    `  in-scope: entities=${frames.activeDuringScene}, vram=${frames.vramDuringScene}B, drawCalls=${last.drawCalls}, triangles=${last.triangles}`
  )
  console.log(
    `  post-scope: entities=${world.activeEntityCount()}, systems=${world.activeSystemCount()}, vram=${gpu.vramAllocatedBytes()}B, liveResources=${gpu.liveResourceCount()}`
  )
  if (outPath) {
    console.log(`  wrote PPM frame: ${outPath}`)
  }
  console.log("")
  console.log(renderAsciiPreview(last.width, last.height, rgba, 52, 24))
})

const AppLayer = Layer.mergeAll(
  World.layer(),
  NativeHeadlessGpuLayer({ width: 240, height: 180 })
)

await Effect.runPromise(program.pipe(Effect.provide(AppLayer)))
