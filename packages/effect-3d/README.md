# `@openagentsinc/effect-3d`

Cross-platform declarative 3D & game engine foundation built on **Effect v4** — zero React, zero VDOM diffing, `Scope`-managed GPU resources, Structure-of-Arrays (SoA) ECS, R3F-style colocated prefabs, optional one-shot JSX, and swappable WebGPU / Canvas2D / Native-Headless / `wgpu-native` FFI layers.

## Architecture

- **Control Plane (Effect v4):** `Context.Service` (`World`, `GpuBackend`, `ParentEntity`), `Layer` backend swapping, `Scope` + `Effect.acquireRelease` deterministic VRAM/entity/system disposal, typed `Schema.TaggedError` recovery (`GpuUnavailableError`, `ShaderCompileError`, `OutOfVramError`, `AssetLoadError`).
- **Data Plane (Zero-GC TypedArrays + WGSL):** Contiguous `Float32Array` transforms/matrices/tints, column-major `[0, 1]` WebGPU depth math, interleaved 40-byte vertices, canonical `DEFAULT_LIT_WGSL` shader.
- **Swappable Backends:**
  - `BrowserWebGpuLayer` — native `navigator.gpu` WebGPU buffers, depth texture, WGSL compilation info diagnostics, and `GPURenderPipeline`.
  - `BrowserCanvasLayer` — WebGPU-first with automatic Canvas2D 3D software rasterizer fallback.
  - `NativeHeadlessGpuLayer` — zero-DOM 3D perspective z-buffered rasterizer for Node/CI with `.ppm` export and ASCII terminal preview.
  - `NativeWgpuFfiLayer` — `Scope`-safe FFI adapter seam for native `wgpu-native` / Dawn bindings.

## Quickstart

```sh
# Run the headless 3D spinning-cube hello world (ASCII preview + zero-leak proof)
pnpm --dir web/packages/effect-3d hello

# Typecheck, build, and run tests
pnpm --dir web/packages/effect-3d check
pnpm --dir web/packages/effect-3d test

# Launch the interactive WebGPU/Canvas browser hello world
pnpm --dir web/packages/effect-3d dev
```

## Example (Zero-VDOM JSX)

```tsx
/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Layer } from "effect"
import { NativeHeadlessGpuLayer, World, runFrames } from "@openagentsinc/effect-3d"

const AppLayer = Layer.mergeAll(
  World.layer(),
  NativeHeadlessGpuLayer({ width: 320, height: 240 })
)

const program = Effect.scoped(
  Effect.gen(function* () {
    yield* (
      <scene clearColor={[0.04, 0.06, 0.1, 1.0]}>
        <camera position={[0, 1.7, 4.4]} target={[0, 0, 0]} />
        <directionalLight direction={[0.65, 0.9, 0.7]} />
        <box
          size={[1.35, 1.35, 1.35]}
          onFrame={(self, { dt }) => self.rotateBy(dt * 0.65, dt * 1.15, 0)}
        />
      </scene>
    )
    return yield* runFrames(30, 1 / 60)
  })
)

await Effect.runPromise(program.pipe(Effect.provide(AppLayer)))
```
