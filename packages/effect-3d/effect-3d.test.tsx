/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  BoxGeometry,
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  DEFAULT_LIT_WGSL,
  GpuBackend,
  NativeHeadlessGpuLayer,
  NativeWgpuFfiLayer,
  World,
  encodePpm,
  mat4ComposeEulerTRS,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  renderAsciiPreview,
  runFrames,
  stepAndRender,
  type BrowserCanvasLike,
  type WebGpuNavigatorLike
} from "./index.ts"

const countNonBackgroundPixels = (
  rgba: Uint8ClampedArray,
  bg: readonly [number, number, number]
): number => {
  let count = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const dr = Math.abs(rgba[i]! - bg[0])
    const dg = Math.abs(rgba[i + 1]! - bg[1])
    const db = Math.abs(rgba[i + 2]! - bg[2])
    if (dr + dg + db > 18) count++
  }
  return count
}

describe("@openagentsinc/effect-3d", () => {
  it("computes zero-to-one WebGPU perspective, lookAt, TRS, and matrix multiplication", () => {
    const proj = mat4Create()
    mat4PerspectiveZO(proj, Math.PI / 2, 16 / 9, 0.1, 100)
    expect(proj[0]).toBeCloseTo(9 / 16, 5)
    expect(proj[5]).toBeCloseTo(1, 5)
    expect(proj[11]).toBe(-1)

    const view = mat4Create()
    mat4LookAt(view, [0, 0, 5], [0, 0, 0], [0, 1, 0])
    expect(view[14]).toBeCloseTo(-5, 5)

    const trs = mat4Create()
    mat4ComposeEulerTRS(trs, 0, 3, 4, 5, 0, 0, 0, 2, 2, 2)
    expect(trs[0]).toBeCloseTo(2, 5)
    expect(trs[5]).toBeCloseTo(2, 5)
    expect(trs[10]).toBeCloseTo(2, 5)
    expect(trs[12]).toBe(3)
    expect(trs[13]).toBe(4)
    expect(trs[14]).toBe(5)

    const vp = mat4Create()
    mat4Multiply(vp, 0, proj, 0, view, 0)
    expect(Number.isFinite(vp[0])).toBe(true)
    expect(Number.isFinite(vp[14])).toBe(true)
  })

  it("renders a real lit spinning 3D cube via zero-VDOM JSX and deterministically frees VRAM + entities on Scope close", async () => {
    const AppLayer = Layer.mergeAll(
      World.layer(),
      NativeHeadlessGpuLayer({ width: 96, height: 72 })
    )

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend

        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (
              <scene clearColor={[0.04, 0.06, 0.1, 1.0]}>
                <camera position={[0, 1.5, 4.0]} target={[0, 0, 0]} fovYDegrees={48} />
                <ambientLight intensity={0.25} />
                <directionalLight direction={[0.6, 0.9, 0.7]} intensity={1.1} />
                <group
                  position={[0, 0, 0]}
                  onFrame={(self, { dt }) => {
                    self.rotateBy(dt * 0.7, dt * 1.2, 0)
                  }}
                >
                  <box size={[1.4, 1.4, 1.4]} />
                  <box size={[0.4, 0.4, 0.4]} position={[1.5, 0.3, 0]} />
                </group>
              </scene>
            )

            const entitiesInScope = world.activeEntityCount()
            const systemsInScope = world.activeSystemCount()
            const vramInScope = gpu.vramAllocatedBytes()
            const resourcesInScope = gpu.liveResourceCount()

            const frame1 = yield* stepAndRender(1 / 60)
            const pixels1 = yield* gpu.readbackRgba()
            const more = yield* runFrames(15, 1 / 30)
            const pixels16 = yield* gpu.readbackRgba()
            const ppm = encodePpm(frame1.width, frame1.height, pixels16)
            const ascii = renderAsciiPreview(frame1.width, frame1.height, pixels16, 24, 12)

            return {
              entitiesInScope,
              systemsInScope,
              vramInScope,
              resourcesInScope,
              frame1,
              lastFrame: more[more.length - 1]!,
              pixels1,
              pixels16,
              ppm,
              ascii
            }
          })
        )

        return {
          ...inside,
          entitiesAfter: world.activeEntityCount(),
          systemsAfter: world.activeSystemCount(),
          vramAfter: gpu.vramAllocatedBytes(),
          resourcesAfter: gpu.liveResourceCount()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    // In-scope invariants
    expect(result.entitiesInScope).toBe(4) // camera + group + 2 boxes
    expect(result.systemsInScope).toBe(1) // group onFrame
    expect(result.vramInScope).toBeGreaterThan(0)
    expect(result.resourcesInScope).toBe(4) // 2 geometries + 2 shaders
    expect(result.frame1.drawCalls).toBe(2)
    expect(result.frame1.triangles).toBeGreaterThan(0)

    // Real rendered 3D cube pixels (non-blank and changes as cube rotates)
    const lit1 = countNonBackgroundPixels(result.pixels1, [10, 15, 26])
    const lit16 = countNonBackgroundPixels(result.pixels16, [10, 15, 26])
    expect(lit1).toBeGreaterThan(150)
    expect(lit16).toBeGreaterThan(150)
    let diffBytes = 0
    for (let i = 0; i < result.pixels1.length; i++) {
      if (result.pixels1[i] !== result.pixels16[i]) diffBytes++
    }
    expect(diffBytes).toBeGreaterThan(200)

    // PPM + ASCII output verification
    expect(new TextDecoder().decode(result.ppm.subarray(0, 9))).toBe("P6\n96 72\n")
    expect(result.ppm.byteLength).toBeGreaterThan(96 * 72 * 3)
    expect(result.ascii.split("\n")).toHaveLength(12)

    // Deterministic zero-leak disposal after Scope closes
    expect(result.entitiesAfter).toBe(0)
    expect(result.systemsAfter).toBe(0)
    expect(result.vramAfter).toBe(0)
    expect(result.resourcesAfter).toBe(0)
  })

  it("propagates parent-child world matrices cleanly even when entity slots are recycled out of order", async () => {
    const AppLayer = World.layer()
    const snapshot = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        // Spawn and release slot 0 so child can occupy slot 0 while parent occupies slot 1
        yield* Effect.scoped(world.spawnScoped({ transform: { position: [99, 0, 0] } }))
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const placeholder = yield* world.spawnScoped({ transform: { position: [0, 0, 0] } })
            const parent = yield* world.spawnScoped({ transform: { position: [10, 2, 0] } })
            // Verify placeholder took slot 0 and parent took slot 1
            expect(placeholder.id).toBe(0)
            expect(parent.id).toBe(1)
            const child = yield* world.spawnScoped({
              transform: { position: [1, 3, -2], parent: parent.id }
            })
            const snap = yield* world.stepFrame(1 / 60, 16 / 9)
            const co = child.id * 16
            return [snap.worldMatrices[co + 12], snap.worldMatrices[co + 13], snap.worldMatrices[co + 14]]
          })
        )
      }).pipe(Effect.provide(AppLayer))
    )
    expect(snapshot[0]).toBeCloseTo(11, 5)
    expect(snapshot[1]).toBeCloseTo(5, 5)
    expect(snapshot[2]).toBeCloseTo(-2, 5)
  })

  it("surfaces typed OutOfVramError and ShaderCompileError recoverable via Effect.catchTag", async () => {
    const tinyVramLayer = Layer.mergeAll(
      World.layer(),
      NativeHeadlessGpuLayer({ width: 32, height: 32, vramBudgetBytes: 64 })
    )

    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gpu = yield* GpuBackend
          const vramRecovered = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1)).pipe(
            Effect.map(() => "uploaded"),
            Effect.catchTag("OutOfVramError", (err) =>
              Effect.succeed(`caught:${err._tag}:${err.requestedBytes}>${err.budgetBytes}`)
            )
          )
          const shaderRecovered = yield* gpu.compileShader("broken", "fn oops() {").pipe(
            Effect.map(() => "compiled"),
            Effect.catchTag("ShaderCompileError", (err) =>
              Effect.succeed(`caught:${err._tag}:${err.diagnostics.length}`)
            )
          )
          const validShader = yield* gpu.compileShader("lit", DEFAULT_LIT_WGSL)
          return { vramRecovered, shaderRecovered, validShaderLabel: validShader.label }
        })
      ).pipe(Effect.provide(tinyVramLayer))
    )

    expect(outcome.vramRecovered).toContain("caught:OutOfVramError:")
    expect(outcome.shaderRecovered).toContain("caught:ShaderCompileError:")
    expect(outcome.validShaderLabel).toBe("lit")
  })

  it("executes real WebGPU command encoding, drawIndexed, and Scope buffer/texture/device destroy via BrowserWebGpuLayer", async () => {
    const destroyed: Array<string> = []
    let drawIndexedCalls = 0
    let submitCalls = 0
    let configured = false
    let unconfigured = false

    const mockGpu: WebGpuNavigatorLike = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      requestAdapter: async () => ({
        requestDevice: async () => ({
          queue: {
            writeBuffer: () => {},
            submit: () => {
              submitCalls += 1
            }
          },
          createBuffer: (desc) => ({
            destroy: () => {
              destroyed.push(desc.label ?? "buffer")
            }
          }),
          createTexture: (desc) => ({
            createView: () => ({}),
            destroy: () => {
              destroyed.push(desc.label ?? "texture")
            }
          }),
          createShaderModule: () => ({
            getCompilationInfo: async () => ({ messages: [] })
          }),
          createRenderPipeline: () => ({
            getBindGroupLayout: () => ({})
          }),
          createBindGroup: () => ({}),
          createCommandEncoder: () => ({
            beginRenderPass: () => ({
              setPipeline: () => {},
              setBindGroup: () => {},
              setVertexBuffer: () => {},
              setIndexBuffer: () => {},
              drawIndexed: () => {
                drawIndexedCalls += 1
              },
              end: () => {}
            }),
            finish: () => ({})
          }),
          destroy: () => {
            destroyed.push("device")
          }
        })
      })
    }

    const mockCanvas: BrowserCanvasLike = {
      width: 320,
      height: 240,
      getContext: (id) =>
        id === "webgpu"
          ? {
              configure: () => {
                configured = true
              },
              unconfigure: () => {
                unconfigured = true
              },
              getCurrentTexture: () => ({
                createView: () => ({}),
                destroy: () => {}
              })
            }
          : null
    }

    const AppLayer = Layer.mergeAll(
      World.layer(),
      BrowserWebGpuLayer(mockCanvas, { width: 320, height: 240, gpu: mockGpu })
    )

    const frame = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* (
            <scene>
              <camera position={[0, 1.5, 4]} />
              <box size={[1, 1, 1]} />
            </scene>
          )
          return yield* stepAndRender(1 / 60)
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(configured).toBe(true)
    expect(unconfigured).toBe(true)
    expect(frame.backend).toBe("webgpu")
    expect(frame.drawCalls).toBe(1)
    expect(frame.triangles).toBe(12)
    expect(drawIndexedCalls).toBe(1)
    expect(submitCalls).toBe(1)
    expect(destroyed).toContain("BoxGeometry(1x1x1).vb")
    expect(destroyed).toContain("BoxGeometry(1x1x1).ib")
    expect(destroyed).toContain("effect-3d.depth")
    expect(destroyed).toContain("effect-3d.frame-uniforms")
    expect(destroyed).toContain("effect-3d.object-storage")
    expect(destroyed).toContain("device")
  })

  it("falls back cleanly from WebGPU to Canvas2D in BrowserCanvasLayer when navigator.gpu is absent", async () => {
    let putCount = 0
    const mockCanvas: BrowserCanvasLike = {
      width: 64,
      height: 48,
      getContext: (id) =>
        id === "2d"
          ? {
              createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
              putImageData: () => {
                putCount += 1
              }
            }
          : null
    }

    const AppLayer = Layer.mergeAll(
      World.layer(),
      BrowserCanvasLayer(mockCanvas, { width: 64, height: 48 })
    )

    const frame = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* (
            <scene>
              <box size={[1.2, 1.2, 1.2]} />
            </scene>
          )
          return yield* stepAndRender(1 / 60)
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(frame.backend).toBe("canvas2d")
    expect(frame.drawCalls).toBe(1)
    expect(putCount).toBe(1)
  })

  it("manages native wgpu FFI resources deterministically via NativeWgpuFfiLayer", async () => {
    const events: Array<string> = []
    let nextNative = 1
    const layer = Layer.mergeAll(
      World.layer(),
      NativeWgpuFfiLayer({
        width: 128,
        height: 128,
        createBuffer: (label) => {
          const id = nextNative++
          events.push(`createBuf:${label}:${id}`)
          return id
        },
        destroyBuffer: (id) => {
          events.push(`destroyBuf:${id}`)
        },
        createShaderModule: (label) => {
          const id = nextNative++
          events.push(`createShader:${label}:${id}`)
          return id
        },
        destroyShaderModule: (id) => {
          events.push(`destroyShader:${id}`)
        },
        submitFrame: (snap) => ({
          drawCalls: snap.drawPackets.length,
          triangles: snap.drawPackets.length * 12
        }),
        shutdown: () => {
          events.push("shutdown")
        }
      })
    )

    const frame = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* (
            <scene>
              <box size={[1, 1, 1]} />
            </scene>
          )
          return yield* stepAndRender(1 / 60)
        })
      ).pipe(Effect.provide(layer))
    )

    expect(frame.backend).toBe("native-wgpu")
    expect(frame.drawCalls).toBe(1)
    expect(events.some((e) => e.startsWith("createBuf:BoxGeometry"))).toBe(true)
    expect(events.some((e) => e.startsWith("destroyBuf:"))).toBe(true)
    expect(events.some((e) => e.startsWith("destroyShader:"))).toBe(true)
    expect(events[events.length - 1]).toBe("shutdown")
  })

  it("composes JSX scenes with GridPlane, glowing 3D StrokeBatch, straight-alpha HudDrawList, frame timings, and picking", async () => {
    const AppLayer = Layer.mergeAll(
      World.layer(),
      NativeHeadlessGpuLayer({ width: 96, height: 72 })
    )

    const out = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend

        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (
              <scene clearColor={[0.0, 0.0, 0.0, 1.0]}>
                <camera position={[0, 1.8, 4.4]} target={[0, 0, 0]} fovYDegrees={48} />
                <ambientLight intensity={0.2} />
                <directionalLight direction={[0.6, 0.9, 0.7]} intensity={1.0} />
                <box size={[1.3, 1.3, 1.3]} tint={[0.04, 0.04, 0.04, 1.0]} />
              </scene>
            )
            yield* world.registerGridPlane({ minorSpacing: 4, majorEvery: 6, fogEnd: 60 })
            const strokes = yield* world.createStrokeBatch({ label: "cage", maxSegments: 32 })
            strokes.writer.push3d([-0.65, 0.65, 0.65], [0.65, 0.65, 0.65], [0.216, 0.851, 0.851, 1], 0.9, 4.0, 1.8, 1.8, "solid")
            strokes.writer.push3d([-0.65, -0.65, 0.65], [0.65, -0.65, 0.65], [0.94, 0.94, 0.94, 1], 0.9, 4.0, 1.4, 1.4, "pulse", 0.5)
            const hud = yield* world.createHudDrawList({ label: "frame" })
            hud.pushCutRect(4, 4, 24, 10, 4, [0, 0, 0, 0.72])
            hud.pushStroke2d(4, 4, 24, 4, [0.94, 0.94, 0.94, 1], 0.75, 2.2)

            const frame = yield* stepAndRender(1 / 60)
            const timings = gpu.getFrameTimings()
            const pick = yield* gpu.pickEntityAt(48, 36)
            return { frame, timings, pick }
          })
        )

        return {
          ...inside,
          postEntities: world.activeEntityCount(),
          postBatches: world.activeBatchCount(),
          postVram: gpu.vramAllocatedBytes(),
          postResources: gpu.liveResourceCount()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    expect(out.frame.drawCalls).toBeGreaterThanOrEqual(4)
    expect(out.timings.strokeSegments).toBe(3)
    expect(out.timings.hudQuads).toBe(1)
    expect(out.pick.entityId).not.toBeNull()
    expect(out.postEntities).toBe(0)
    expect(out.postBatches).toBe(0)
    expect(out.postVram).toBe(0)
    expect(out.postResources).toBe(0)
  })
})
