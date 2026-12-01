import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  BLOOM_BLUR_WGSL,
  BLOOM_EXTRACT_WGSL,
  BoxGeometry,
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  DEFAULT_LIT_WGSL,
  DEFAULT_RENDER_GRAPH_CONFIG,
  GRID_PLANE_WGSL,
  GpuBackend,
  HUD_QUAD_WGSL,
  INSTANCED_MESH_WGSL,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  INSTANCE_STRIDE_FLOATS,
  NativeHeadlessGpuLayer,
  NativeWgpuFfiLayer,
  PICK_ID_WGSL,
  STROKE_SEGMENT_FLOATS,
  STROKE_WGSL,
  StrokeBufferWriter,
  TONEMAP_COMPOSITE_WGSL,
  World,
  applyPostProcessRgb,
  bloomMix,
  bloomShare,
  clipSegmentToNearPlane,
  clipViewSegmentToNearPlane,
  computeBloomMipChain,
  createRenderGraph,
  encodeStrokeMode,
  estimateRenderGraphVramBytes,
  evaluateHudQuadCoverage,
  evaluateStrokeCore,
  evaluateStrokeHalo,
  evaluateStrokeSdf,
  isBloomActive,
  liftBlack,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  packStrokeSegment,
  resolveRenderGraphConfig,
  stepAndRender,
  tonemapExponential,
  validateWgslSource,
  type BrowserCanvasLike,
  type StrokeSegmentInput,
  type WebGpuNavigatorLike
} from "./index.ts"

interface FullMockStats {
  readonly passes: Array<string>
  readonly drawCalls: Array<{ readonly kind: "draw" | "drawIndexed"; readonly count: number; readonly instances: number }>
  readonly createdBuffers: Set<string>
  readonly destroyedBuffers: Set<string>
  readonly createdTextures: Set<string>
  readonly destroyedTextures: Set<string>
  bindGroupCreates: number
  devicesCreated: number
  devicesDestroyed: number
  copyTextureToBufferCalls: number
  pickReadbackRawValue: number
  failPipelineCompile: boolean
}

const createFullMockWebGpu = (): {
  readonly gpu: WebGpuNavigatorLike
  readonly canvas: BrowserCanvasLike
  readonly stats: FullMockStats
} => {
  const stats: FullMockStats = {
    passes: [],
    drawCalls: [],
    createdBuffers: new Set(),
    destroyedBuffers: new Set(),
    createdTextures: new Set(),
    destroyedTextures: new Set(),
    bindGroupCreates: 0,
    devicesCreated: 0,
    devicesDestroyed: 0,
    copyTextureToBufferCalls: 0,
    pickReadbackRawValue: 0,
    failPipelineCompile: false
  }
  let bufSeq = 0
  let texSeq = 0

  const gpu: WebGpuNavigatorLike = {
    getPreferredCanvasFormat: () => "bgra8unorm",
    requestAdapter: async () => ({
      requestDevice: async () => {
        stats.devicesCreated += 1
        return {
          queue: {
            writeBuffer: () => {},
            writeTexture: () => {},
            submit: () => {}
          },
          createBuffer: (desc) => {
            const key = `${desc.label ?? "buf"}#${bufSeq++}`
            stats.createdBuffers.add(key)
            return {
              destroy: () => {
                stats.destroyedBuffers.add(key)
              },
              mapAsync: async () => {},
              getMappedRange: () => {
                const arr = new Uint32Array([stats.pickReadbackRawValue])
                return arr.buffer
              },
              unmap: () => {}
            }
          },
          createTexture: (desc) => {
            const key = `${desc.label ?? "tex"}#${texSeq++}`
            stats.createdTextures.add(key)
            return {
              createView: () => ({}),
              destroy: () => {
                stats.destroyedTextures.add(key)
              }
            }
          },
          createSampler: () => ({}),
          createShaderModule: () => ({
            getCompilationInfo: async () => ({ messages: [] })
          }),
          createRenderPipeline: () => {
            if (stats.failPipelineCompile) {
              throw new Error("simulated pipeline validation failure")
            }
            return {
              getBindGroupLayout: () => ({})
            }
          },
          createBindGroup: () => {
            stats.bindGroupCreates += 1
            return {}
          },
          createCommandEncoder: () => ({
            beginRenderPass: (desc) => {
              const label = (desc as { readonly label?: string })?.label ?? "pass"
              stats.passes.push(label)
              return {
                setPipeline: () => {},
                setBindGroup: () => {},
                setVertexBuffer: () => {},
                setIndexBuffer: () => {},
                draw: (vertexCount, instanceCount = 1) => {
                  stats.drawCalls.push({ kind: "draw", count: vertexCount, instances: instanceCount })
                },
                drawIndexed: (indexCount, instanceCount = 1) => {
                  stats.drawCalls.push({
                    kind: "drawIndexed",
                    count: indexCount,
                    instances: instanceCount
                  })
                },
                end: () => {}
              }
            },
            copyTextureToBuffer: () => {
              stats.copyTextureToBufferCalls += 1
            },
            finish: () => ({})
          }),
          destroy: () => {
            stats.devicesDestroyed += 1
          }
        }
      }
    })
  }

  const canvas: BrowserCanvasLike = {
    width: 320,
    height: 240,
    getContext: (id) =>
      id === "webgpu"
        ? {
            configure: () => {},
            unconfigure: () => {},
            getCurrentTexture: () => ({
              createView: () => ({}),
              destroy: () => {}
            })
          }
        : null
  }

  return { gpu, canvas, stats }
}

describe("RenderGraph post-processing math (post.coax parity)", () => {
  it("matches metaverse_style_bloom_share quadratic-knee formula exactly", () => {
    // Exact post.coax line 5 assertion: bloom_share(0.75, 1, 0.5) == 1 / 24
    expect(Math.abs(bloomShare(0.75, 1.0, 0.5) - 1 / 24)).toBeLessThan(1e-6)

    // Exact post.coax lines 68-74 assertions (threshold = 0.85, knee = 0.25)
    expect(bloomShare(0.0, 0.85, 0.25)).toBe(0)
    expect(bloomShare(-0.5, 0.85, 0.25)).toBe(0)
    expect(bloomShare(0.5, 0.85, 0.25)).toBe(0)
    expect(bloomShare(0.6, 0.85, 0.25)).toBe(0)
    expect(Math.abs(bloomShare(0.85, 0.85, 0.25) - 0.0625 / 0.85)).toBeLessThan(1e-5)
    expect(Math.abs(bloomShare(2.0, 0.85, 0.25) - 1.15 / 2.0)).toBeLessThan(1e-5)

    // Monotonic & continuous bloomed light across the entire knee [0.55..1.35]
    for (let i = 0; i < 200; i++) {
      const a = 0.55 + i * 0.004
      const b = a + 0.004
      const bloomedA = bloomShare(a, 0.85, 0.25) * a
      const bloomedB = bloomShare(b, 0.85, 0.25) * b
      expect(bloomedB).toBeGreaterThanOrEqual(bloomedA - 1e-7)
      expect(Math.abs(bloomedB - bloomedA)).toBeLessThan(0.01)
    }

    // Bloom mix, exponential tone curve, and black lift
    expect(bloomMix(0.5, 1.0, 0.28)).toBeCloseTo(0.78, 6)
    expect(tonemapExponential(0.0, 1.35)).toBe(0)
    expect(tonemapExponential(20.0, 1.35)).toBeGreaterThan(0.999)
    expect(tonemapExponential(0.3, 2.4)).toBeGreaterThan(tonemapExponential(0.3, 1.35))
    expect(liftBlack(0.0, 0.015)).toBeCloseTo(0.015, 6)
    expect(liftBlack(1.0, 0.015)).toBeCloseTo(1.0, 6)

    // Full post-process RGB helper disables bloom under reducedMotion or quality=low
    const withBloom = applyPostProcessRgb(0.5, 0.5, 0.5, 1.0, 1.0, 1.0, DEFAULT_RENDER_GRAPH_CONFIG)
    const reduced = applyPostProcessRgb(
      0.5,
      0.5,
      0.5,
      1.0,
      1.0,
      1.0,
      resolveRenderGraphConfig({ reducedMotion: true })
    )
    expect(withBloom[0]).toBeGreaterThan(reduced[0])
    expect(isBloomActive(resolveRenderGraphConfig({ quality: "low" }))).toBe(false)
    expect(isBloomActive(resolveRenderGraphConfig({ reducedMotion: true }))).toBe(false)
    expect(isBloomActive(DEFAULT_RENDER_GRAPH_CONFIG)).toBe(true)
  })

  it("validates all built-in WGSL shaders and declarative RenderGraph descriptors", () => {
    const shaders: ReadonlyArray<readonly [string, string]> = [
      ["DEFAULT_LIT_WGSL", DEFAULT_LIT_WGSL],
      ["STROKE_WGSL", STROKE_WGSL],
      ["INSTANCED_MESH_WGSL", INSTANCED_MESH_WGSL],
      ["GRID_PLANE_WGSL", GRID_PLANE_WGSL],
      ["BLOOM_EXTRACT_WGSL", BLOOM_EXTRACT_WGSL],
      ["BLOOM_BLUR_WGSL", BLOOM_BLUR_WGSL],
      ["TONEMAP_COMPOSITE_WGSL", TONEMAP_COMPOSITE_WGSL],
      ["HUD_QUAD_WGSL", HUD_QUAD_WGSL],
      ["PICK_ID_WGSL", PICK_ID_WGSL]
    ]
    for (const [label, wgsl] of shaders) {
      expect(validateWgslSource(label, wgsl), `${label} diagnostics`).toEqual([])
    }

    const graph = createRenderGraph()
    const passes = graph.passes()
    expect(passes.map((p) => p.id)).toEqual([
      "GridAndOpaquePass",
      "StrokeAndGlowPass",
      "BloomPass",
      "TonemapCompositePass",
      "HudOverlayPass",
      "PickPass"
    ])
    expect(passes.find((p) => p.id === "BloomPass")?.enabled).toBe(true)
    expect(computeBloomMipChain(640, 480, 4)).toHaveLength(4)

    const vramHigh = graph.estimateVramBytes(640, 480, false)
    const vramWithPick = estimateRenderGraphVramBytes(640, 480, DEFAULT_RENDER_GRAPH_CONFIG, true)
    expect(vramWithPick.pickTargetBytes).toBe(640 * 480 * 4 + 256)
    expect(vramWithPick.totalBytes).toBe(vramHigh.totalBytes + vramWithPick.pickTargetBytes)
    graph.setConfig({ quality: "low" })
    const vramLow = graph.estimateVramBytes(640, 480, false)
    expect(vramHigh.bloomPyramidBytes).toBeGreaterThan(0)
    expect(vramLow.bloomPyramidBytes).toBe(0)
    expect(vramHigh.totalBytes).toBeLessThan(64 * 1024 * 1024)
  })
})

describe("Analytical SDF Stroke clipping, packing & shading", () => {
  it("clips 3D segments cleanly against the near plane without behind-camera inversion", () => {
    const view = mat4Create()
    const proj = mat4Create()
    const vp = mat4Create()
    // Camera at (0, 0, 0) looking down -Z, near = 0.5, far = 100
    mat4LookAt(view, [0, 0, 0], [0, 0, -1], [0, 1, 0])
    mat4PerspectiveZO(proj, Math.PI / 2, 1.0, 0.5, 100)
    mat4Multiply(vp, 0, proj, 0, view, 0)

    // Both endpoints behind camera (+Z) -> culled
    const behind = clipSegmentToNearPlane(0, 0, 2, 1, 0, 5, vp)
    expect(behind.visible).toBe(false)

    // Straddling near plane: A at (1, 0, -2) in front, B at (1, 0, +2) behind camera
    // Line stays at x = +1 > 0, so both clipped NDC X values MUST remain strictly positive!
    const straddle = clipSegmentToNearPlane(1, 0, -2, 1, 0, 2, vp)
    expect(straddle.visible).toBe(true)
    expect(straddle.ta).toBe(0)
    expect(straddle.tb).toBeGreaterThan(0.3)
    expect(straddle.tb).toBeLessThan(0.45) // (-0.5 - (-2)) / (2 - (-2)) = 1.5 / 4 = 0.375
    expect(straddle.tb).toBeCloseTo(0.375, 4)
    expect(straddle.aw).toBeGreaterThan(0)
    expect(straddle.bw).toBeCloseTo(0.5, 4)
    expect(straddle.bz).toBeCloseTo(0, 5)
    expect(straddle.ax / straddle.aw).toBeGreaterThan(0)
    expect(straddle.bx / straddle.bw).toBeGreaterThan(0)

    // Reversed order (A behind camera, B in front)
    const rev = clipSegmentToNearPlane(1, 0, 2, 1, 0, -2, vp)
    expect(rev.visible).toBe(true)
    expect(rev.ta).toBeCloseTo(0.625, 4)
    expect(rev.tb).toBe(1)
    expect(rev.ax / rev.aw).toBeGreaterThan(0)
    expect(rev.bx / rev.bw).toBeGreaterThan(0)

    // View-space helper parity
    const vClip = clipViewSegmentToNearPlane(1, 0, -1, 1, 0, 3, 0.5)
    expect(vClip.visible).toBe(true)
    expect(vClip.az).toBeCloseTo(0.5, 5)
    expect(vClip.ta).toBeCloseTo(0.375, 5)
  })

  it("evaluates exact projects.wgsl core + halo SDF and packs solid/dashed/pulse strokes", () => {
    // Center of segment: d = 0 => core = 1, halo = 0.28
    expect(evaluateStrokeCore(0, 1.0)).toBeCloseTo(1.0, 5)
    expect(evaluateStrokeHalo(0, 4.0)).toBeCloseTo(0.28, 5)
    expect(evaluateStrokeCore(3.0, 1.0)).toBe(0)
    expect(evaluateStrokeHalo(4.0, 4.0)).toBeCloseTo(Math.exp(-5) * 0.28, 5)

    // Dashed mode alternates on and off along the segment
    const dashOn = evaluateStrokeSdf(3, 0, 100, 1, 4, 1, 1, "dashed", 0, 16, 0)
    const dashOff = evaluateStrokeSdf(12, 0, 100, 1, 4, 1, 1, "dashed", 0, 16, 0)
    expect(dashOn.pattern).toBeGreaterThan(0.9)
    expect(dashOff.pattern).toBeLessThan(0.05)

    // Pulse mode peaks sharply at pulsePhase
    const atPulse = evaluateStrokeSdf(50, 0, 100, 1, 4, 1, 1, "pulse", 0.5, 14, 0)
    const awayPulse = evaluateStrokeSdf(5, 0, 100, 1, 4, 1, 1, "pulse", 0.5, 14, 0)
    expect(atPulse.intensity).toBeGreaterThan(awayPulse.intensity * 3)

    // Endpoint feathering fades cleanly near endpoints
    const endSample = evaluateStrokeSdf(0.5, 0, 100, 1, 4, 1, 1, "solid", 0, 14, 8)
    const midSample = evaluateStrokeSdf(50, 0, 100, 1, 4, 1, 1, "solid", 0, 14, 8)
    expect(endSample.ends).toBeLessThan(0.05)
    expect(midSample.ends).toBeCloseTo(1.0, 5)

    // Zero-alloc StrokeBufferWriter packing
    const writer = new StrokeBufferWriter(8, "world3d")
    const seg: StrokeSegmentInput = {
      ax: -2,
      ay: 1,
      az: 0,
      bx: 2,
      by: 1,
      bz: 0,
      corePx: 1.1,
      glowPx: 5.0,
      lightA: 1.5,
      lightB: 2.2,
      rgba: [0.216, 0.851, 0.851, 1.0],
      mode: "pulse",
      pulsePhase: 0.42,
      dashPeriodPx: 18,
      featherPx: 6
    }
    expect(writer.push(seg)).toBe(true)
    expect(writer.count).toBe(1)
    expect(writer.dirtyRange()).toEqual({ startSegment: 0, segmentCount: 1 })
    expect(writer.data[14]).toBe(encodeStrokeMode("pulse"))
    expect(writer.data[15]).toBeCloseTo(0.42, 5)
    expect(writer.data[16]).toBe(18)
    expect(writer.data[17]).toBe(6)
    expect(writer.data[18]).toBe(0) // world3d

    const manual = new Float32Array(STROKE_SEGMENT_FLOATS)
    packStrokeSegment(manual, 0, seg)
    expect(Array.from(writer.usedSlice())).toEqual(Array.from(manual))
    writer.markClean()
    expect(writer.dirtyRange()).toBeNull()

    // Cut-corner HUD quad coverage
    expect(evaluateHudQuadCoverage(50, 30, 100, 60, "cut-rect", 12)).toBe(1)
    // Top-right corner (99, 1) is clipped off by 45° diagonal cut of 12 px
    expect(evaluateHudQuadCoverage(99, 1, 100, 60, "cut-rect", 12)).toBe(0)
    // Bottom-left corner (1, 59) is clipped off by 45° diagonal cut of 12 px
    expect(evaluateHudQuadCoverage(1, 59, 100, 60, "cut-rect", 12)).toBe(0)
    // Top-left corner (2, 2) stays intact
    expect(evaluateHudQuadCoverage(2, 2, 100, 60, "cut-rect", 12)).toBe(1)
  })
})

describe("Multi-pass HDR WebGPU RenderGraph, VRAM budgets & 20-cycle Scope teardown", () => {
  it("executes all 5 HDR passes + on-demand r32uint PickPass with cached bind groups and dynamic bloom reclaim", async () => {
    const { gpu, canvas, stats } = createFullMockWebGpu()
    const AppLayer = Layer.mergeAll(
      World.layer(),
      BrowserWebGpuLayer(canvas, {
        width: 320,
        height: 240,
        vramBudgetBytes: 64 * 1024 * 1024,
        gpu
      })
    )

    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const world = yield* World
          const backend = yield* GpuBackend
          const geom = yield* backend.uploadGeometry(BoxGeometry.create(1, 1, 1))
          const instGpuBuf = yield* backend.createInstanceBuffer("nodes", 16)
          const strokeGpuBuf = yield* backend.createStrokeBuffer("cage", 32)

          yield* world.registerGridPlane({ minorSpacing: 4, majorEvery: 6 })
          const entity0 = yield* world.spawnScoped({
            transform: { position: [0, 0.5, 0] },
            mesh: { geometryHandleId: geom.id, shaderHandleId: 0, tint: [1, 1, 1, 1] }
          })

          const instBatch = yield* world.createInstancedBatch({
            label: "mini-pylons",
            geometryHandleId: geom.id,
            capacity: 16,
            gpuBufferHandleId: instGpuBuf.id
          })
          instBatch.setInstanceTransform(0, -1.5, 0.5, 0, 0, 0, 0, 0.4, 1.2, 0.4)
          instBatch.setInstanceColor(0, 0.02, 0.02, 0.02, 1, 1)
          instBatch.setInstanceState(0, 1, INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT, 10)
          instBatch.setInstanceTransform(1, 1.5, 0.5, 0, 0, 0, 0, 0.4, 1.8, 0.4)
          instBatch.setInstanceState(1, 1.5, 0, 11)

          const strokeBatch = yield* world.createStrokeBatch({
            label: "conduits",
            maxSegments: 64,
            space: "world3d"
          })
          strokeBatch.writer.push3d([-2, 0.5, 0], [2, 0.5, 0], [0.216, 0.851, 0.851, 1], 1, 5, 2.2, 2.2, "pulse", 0.5)
          strokeGpuBuf.writeSegments([
            {
              ax: -1,
              ay: 0,
              az: 0,
              bx: 1,
              by: 2,
              bz: 0,
              corePx: 0.9,
              glowPx: 4,
              lightA: 1.8,
              lightB: 1.8,
              rgba: [0.94, 0.94, 0.94, 1],
              mode: "dashed"
            }
          ])
          yield* world.createStrokeBatch({
            label: "gpu-cage",
            maxSegments: 32,
            space: "world3d",
            gpuBufferHandleId: strokeGpuBuf.id
          })

          const hud = yield* world.createHudDrawList({ label: "hud-main" })
          hud.pushCutRect(12, 12, 140, 48, 10, [0, 0, 0, 0.72])
          hud.pushStroke2d(12, 12, 140, 12, [0.94, 0.94, 0.94, 1], 0.8, 2.5)

          const customStages: Array<string> = []
          yield* world.onRenderPass("opaque", (ctx) => customStages.push(ctx.stage))
          yield* world.onRenderPass("stroke", (ctx) => customStages.push(ctx.stage))
          yield* world.onRenderPass("hud", (ctx) => customStages.push(ctx.stage))

          // Frame 1 (warms bind group caches)
          const frame1 = yield* stepAndRender(1 / 60)
          const timings1 = backend.getFrameTimings()
          const bgAfterFrame1 = stats.bindGroupCreates
          const passesFrame1 = [...stats.passes]
          const customStagesFrame1 = [...customStages]
          const vramWithBloom = backend.vramAllocatedBytes()

          // Frame 2 (steady state: ZERO new GPUBindGroup allocations!)
          yield* stepAndRender(1 / 60)
          const bgAfterFrame2 = stats.bindGroupCreates

          // On-demand GPU r32uint picking: raw 1 => entityId 0, raw 0 => null
          stats.pickReadbackRawValue = entity0.id + 1
          const pickHit = yield* backend.pickEntityAt(160, 120)
          stats.pickReadbackRawValue = 0
          const pickMiss = yield* backend.pickEntityAt(4, 4)

          // Invalid pick coordinates => typed PickingError
          const pickErr = yield* backend.pickEntityAt(Number.NaN, 10).pipe(
            Effect.map(() => "ok"),
            Effect.catchTag("PickingError", (e) => Effect.succeed(`caught:${e._tag}`))
          )

          // Switch to reducedMotion => disables BloomPass and reclaims exact bloom mip VRAM
          const vramBeforeDisableBloom = backend.vramAllocatedBytes()
          yield* backend.setRenderGraphConfig({ reducedMotion: true })
          const vramNoBloom = backend.vramAllocatedBytes()
          stats.passes.length = 0
          yield* stepAndRender(1 / 60)
          const passesNoBloom = [...stats.passes]
          const timingsNoBloom = backend.getFrameTimings()

          return {
            frame1,
            timings1,
            bgAfterFrame1,
            bgAfterFrame2,
            passesFrame1,
            passesNoBloom,
            vramWithBloom,
            vramBeforeDisableBloom,
            vramNoBloom,
            timingsNoBloom,
            pickHit,
            pickMiss,
            pickErr,
            customStagesFrame1,
            totalCustomStageCalls: customStages.length,
            entity0Id: entity0.id
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(outcome.frame1.backend).toBe("webgpu")
    expect(outcome.timings1.bloomActive).toBe(true)
    expect(outcome.timings1.drawCalls).toBeLessThanOrEqual(18)
    expect(outcome.timings1.strokeSegments).toBe(3)
    expect(outcome.timings1.instanceCount).toBe(2)
    expect(outcome.timings1.hudQuads).toBe(1)

    // Verify full 5-pass RenderGraph sequence executed
    expect(outcome.passesFrame1).toContain("effect-3d.pass1.grid-and-opaque")
    expect(outcome.passesFrame1).toContain("effect-3d.pass2.stroke-and-glow")
    expect(outcome.passesFrame1).toContain("effect-3d.pass3.bloom-extract")
    expect(outcome.passesFrame1).toContain("effect-3d.pass3.bloom-down.1")
    expect(outcome.passesFrame1).toContain("effect-3d.pass3.bloom-up.1")
    expect(outcome.passesFrame1).toContain("effect-3d.pass4.tonemap-composite")
    expect(outcome.passesFrame1).toContain("effect-3d.pass5.hud-overlay")
    expect(outcome.customStagesFrame1).toEqual(["opaque", "stroke", "hud"])
    expect(outcome.totalCustomStageCalls).toBe(9)

    // Steady-state frame 2 allocated ZERO new GPUBindGroups
    expect(outcome.bgAfterFrame2).toBe(outcome.bgAfterFrame1)

    // On-demand PickPass verified
    expect(stats.copyTextureToBufferCalls).toBe(2)
    expect(outcome.pickHit.method).toBe("gpu-r32uint")
    expect(outcome.pickHit.entityId).toBe(outcome.entity0Id)
    expect(outcome.pickMiss.entityId).toBeNull()
    expect(outcome.pickErr).toBe("caught:PickingError")

    // Reduced-motion reclaimed exact 4-level Kawase bloom mip VRAM (204,000 B at 320x240) and skipped bloom passes
    expect(outcome.vramBeforeDisableBloom - outcome.vramNoBloom).toBe(204_000)
    expect(outcome.timingsNoBloom.bloomActive).toBe(false)
    expect(outcome.passesNoBloom.some((p) => p.includes("bloom"))).toBe(false)

    // Entire Scope closed cleanly with 0 leaked GPU resources
    expect(stats.destroyedBuffers.size).toBe(stats.createdBuffers.size)
    expect(stats.destroyedTextures.size).toBe(stats.createdTextures.size)
    expect(stats.devicesDestroyed).toBe(stats.devicesCreated)
  })

  it("enforces OutOfVramError across instance, stroke, and HDR/bloom render targets and PipelineCompileError on invalid pipelines", async () => {
    // 1. Render-target OutOfVramError on BrowserWebGpuLayer init (tiny budget)
    const { gpu: tinyGpu, canvas: tinyCanvas, stats: tinyStats } = createFullMockWebGpu()
    const initVramErr = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* GpuBackend
          return "ok"
        }).pipe(
          Effect.provide(
            BrowserWebGpuLayer(tinyCanvas, {
              width: 320,
              height: 240,
              vramBudgetBytes: 1024,
              gpu: tinyGpu
            })
          )
        )
      ).pipe(
        Effect.catchTag("OutOfVramError", (e) => Effect.succeed(`caught:${e._tag}:${e.label}`))
      )
    )
    expect(initVramErr).toContain("caught:OutOfVramError:")
    expect(tinyStats.destroyedBuffers.size).toBe(tinyStats.createdBuffers.size)
    expect(tinyStats.destroyedTextures.size).toBe(tinyStats.createdTextures.size)
    expect(tinyStats.devicesDestroyed).toBe(tinyStats.devicesCreated)

    // 2. Instance buffer, stroke buffer, and setRenderGraphConfig bloom OutOfVramError
    const { gpu, canvas } = createFullMockWebGpu()
    // Budget fits base depth (307 KB) + hdr (614 KB) + staging (~700 KB) without 4-level bloom + huge buffers
    const tightBudget = 3 * 1024 * 1024
    const budgetOutcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* GpuBackend
          const instErr = yield* backend.createInstanceBuffer("too-big-inst", 100_000).pipe(
            Effect.map(() => "ok"),
            Effect.catchTag("OutOfVramError", (e) => Effect.succeed(`caught:${e._tag}:${e.label}`))
          )
          const strokeErr = yield* backend.createStrokeBuffer("too-big-strokes", 65536).pipe(
            Effect.map(() => "ok"),
            Effect.catchTag("OutOfVramError", (e) => Effect.succeed(`caught:${e._tag}:${e.label}`))
          )
          return { instErr, strokeErr }
        })
      ).pipe(
        Effect.provide(
          BrowserWebGpuLayer(canvas, {
            width: 320,
            height: 240,
            vramBudgetBytes: tightBudget,
            maxStrokeSegments: 256,
            maxDynamicInstances: 64,
            maxHudQuads: 64,
            renderGraph: { bloom: { enabled: false, levels: 0 } },
            gpu
          })
        )
      )
    )
    expect(budgetOutcome.instErr).toBe("caught:OutOfVramError:too-big-inst")
    expect(budgetOutcome.strokeErr).toBe("caught:OutOfVramError:too-big-strokes")

    // 3. setRenderGraphConfig bloom target OutOfVramError on NativeHeadlessGpuLayer
    const rgVramErr = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* GpuBackend
          return yield* backend
            .setRenderGraphConfig({ hdrEnabled: true, bloom: { enabled: true, levels: 4 } })
            .pipe(
              Effect.map(() => "ok"),
              Effect.catchTag("OutOfVramError", (e) => Effect.succeed(`caught:${e._tag}`))
            )
        })
      ).pipe(Effect.provide(NativeHeadlessGpuLayer({ width: 128, height: 128, vramBudgetBytes: 512 })))
    )
    expect(rgVramErr).toBe("caught:OutOfVramError")

    // 4. PipelineCompileError recoverable via Effect.catchTag
    const { gpu: badGpu, canvas: badCanvas, stats: badStats } = createFullMockWebGpu()
    badStats.failPipelineCompile = true
    const pipeErr = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* GpuBackend
          return "ok"
        }).pipe(
          Effect.provide(BrowserWebGpuLayer(badCanvas, { width: 64, height: 64, gpu: badGpu }))
        )
      ).pipe(
        Effect.catchTag("PipelineCompileError", (e) => Effect.succeed(`caught:${e._tag}:${e.stage}`))
      )
    )
    expect(pipeErr).toContain("caught:PipelineCompileError:")
  })

  it("maintains 0 live GPU resources and 0 B VRAM across 20 consecutive Scope acquire/release cycles", async () => {
    // A. 20 full BrowserWebGpuLayer acquire/release cycles
    const { gpu, canvas, stats } = createFullMockWebGpu()
    for (let cycle = 0; cycle < 20; cycle++) {
      let backendRef: { readonly vramAllocatedBytes: () => number; readonly liveResourceCount: () => number } | null =
        null
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const world = yield* World
            const backend = yield* GpuBackend
            backendRef = backend
            const geom = yield* backend.uploadGeometry(BoxGeometry.create(1, 1, 1))
            yield* backend.compileShader(`cycle-sh-${cycle}`, DEFAULT_LIT_WGSL)
            const inst = yield* backend.createInstanceBuffer(`cycle-inst-${cycle}`, 8)
            const strk = yield* backend.createStrokeBuffer(`cycle-stroke-${cycle}`, 16)
            const batch = yield* world.createInstancedBatch({
              label: "b",
              geometryHandleId: geom.id,
              capacity: 8,
              gpuBufferHandleId: inst.id
            })
            batch.setInstanceTransform(0, 0, 0, 0)
            strk.writeSegments([
              {
                ax: -1,
                ay: 0,
                az: 0,
                bx: 1,
                by: 0,
                bz: 0,
                corePx: 1,
                glowPx: 4,
                lightA: 1.5,
                lightB: 1.5,
                rgba: [1, 1, 1, 1],
                mode: "solid"
              }
            ])
            yield* world.createStrokeBatch({
              label: "s",
              maxSegments: 16,
              gpuBufferHandleId: strk.id
            })
            yield* stepAndRender(1 / 60)
            yield* backend.pickEntityAt(160, 120)
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                World.layer(),
                BrowserWebGpuLayer(canvas, {
                  width: 160,
                  height: 120,
                  maxStrokeSegments: 256,
                  maxDynamicInstances: 64,
                  maxHudQuads: 64,
                  gpu
                })
              )
            )
          )
        )
      )
      expect(backendRef!.vramAllocatedBytes()).toBe(0)
      expect(backendRef!.liveResourceCount()).toBe(0)
    }
    expect(stats.createdBuffers.size).toBeGreaterThan(0)
    expect(stats.destroyedBuffers.size).toBe(stats.createdBuffers.size)
    expect(stats.createdTextures.size).toBeGreaterThan(0)
    expect(stats.destroyedTextures.size).toBe(stats.createdTextures.size)
    expect(stats.devicesCreated).toBe(20)
    expect(stats.devicesDestroyed).toBe(20)

    // B. 20 inner Scope acquire/release cycles on a shared NativeHeadlessGpuLayer
    const headlessLayer = Layer.mergeAll(
      World.layer(),
      NativeHeadlessGpuLayer({ width: 64, height: 48 })
    )
    await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const backend = yield* GpuBackend
        for (let cycle = 0; cycle < 20; cycle++) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const geom = yield* backend.uploadGeometry(BoxGeometry.create(1, 1, 1))
              yield* backend.compileShader(`h-${cycle}`, DEFAULT_LIT_WGSL)
              yield* backend.createInstanceBuffer(`hi-${cycle}`, 16)
              yield* backend.createStrokeBuffer(`hs-${cycle}`, 32)
              yield* world.spawnScoped({
                mesh: { geometryHandleId: geom.id, shaderHandleId: 0, tint: [1, 1, 1, 1] }
              })
              yield* world.createStrokeBatch({ label: "s", maxSegments: 16 })
              yield* world.createHudDrawList({ label: "hud" })
              yield* stepAndRender(1 / 60)
            })
          )
          expect(backend.vramAllocatedBytes()).toBe(0)
          expect(backend.liveResourceCount()).toBe(0)
          expect(world.activeEntityCount()).toBe(0)
          expect(world.activeBatchCount()).toBe(0)
        }
      }).pipe(Effect.provide(headlessLayer))
    )
  })
})

describe("Cross-backend parity (Software, Canvas2D, NativeWgpuFfi)", () => {
  it("renders GridPlane, InstancedBatch, SDF strokes, straight-alpha HUD, HDR bloom, and pixel-exact picking in software & Canvas2D", async () => {
    const runScenario = async (kind: "software" | "canvas2d") => {
      let puts = 0
      const mockCanvas: BrowserCanvasLike = {
        width: 96,
        height: 72,
        getContext: (id) =>
          id === "2d"
            ? {
                createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: () => {
                  puts += 1
                }
              }
            : null
      }
      const gpuLayer =
        kind === "software"
          ? NativeHeadlessGpuLayer({ width: 96, height: 72 })
          : BrowserCanvasLayer(mockCanvas, { width: 96, height: 72 })

      const res = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const world = yield* World
            const gpu = yield* GpuBackend
            yield* world.setClearColor([0, 0, 0, 1])
            yield* world.registerGridPlane({ minorSpacing: 4, majorEvery: 6, fogEnd: 40 })
            yield* world.spawnScoped({
              transform: { position: [0, 1.5, 4.5] },
              camera: { target: [0, 0, 0], fovYDegrees: 48 }
            })
            const geom = yield* gpu.uploadGeometry(BoxGeometry.create(1.2, 1.2, 1.2))
            const centerEntity = yield* world.spawnScoped({
              transform: { position: [0, 0, 0] },
              mesh: { geometryHandleId: geom.id, shaderHandleId: 0, tint: [0.05, 0.05, 0.05, 1] }
            })

            const inst = yield* world.createInstancedBatch({
              label: "inst-boxes",
              geometryHandleId: geom.id,
              capacity: 4
            })
            const rawInst = new Float32Array(INSTANCE_STRIDE_FLOATS)
            rawInst[0] = 0.5
            rawInst[5] = 0.5
            rawInst[10] = 0.5
            rawInst[12] = 1.8
            rawInst[15] = 1
            rawInst[16] = 0.216
            rawInst[17] = 0.851
            rawInst[18] = 0.851
            rawInst[19] = 1
            rawInst[20] = 1.4
            rawInst[21] = INSTANCE_FLAG_UNLIT
            rawInst[22] = 77
            inst.writeRange(rawInst, 0)

            // 3D glowing stroke + behind-camera straddling segment
            const strokes = yield* world.createStrokeBatch({ label: "wire", maxSegments: 16 })
            strokes.writer.push3d([-1.2, 0.6, 0.6], [1.2, 0.6, 0.6], [0.216, 0.851, 0.851, 1], 1.0, 4.5, 2.0, 2.0, "pulse", 0.5)
            strokes.writer.push3d([0, 0.4, 0], [0, 0.4, 8.0], [1, 1, 1, 1], 0.8, 3.0, 1.0, 1.0, "dashed")

            // Straight-alpha cut-corner HUD panel + 2D stroke
            const hud = yield* world.createHudDrawList({ label: "overlay" })
            hud.pushCutRect(4, 4, 26, 12, 4, [0.9, 0.9, 0.9, 0.85])
            hud.pushStroke2d(4, 18, 30, 18, [0.216, 0.851, 0.851, 1], 0.8, 2.5)

            // Enable CPU HDR bloom + tonemap
            yield* gpu.setRenderGraphConfig({
              hdrEnabled: true,
              bloom: { enabled: true, threshold: 0.85, knee: 0.25, mix: 0.28, levels: 2 }
            })
            const frame = yield* stepAndRender(1 / 60)
            const pixels = yield* gpu.readbackRgba()
            const pickCenter = yield* gpu.pickEntityAt(48, 36)
            const pickCorner = yield* gpu.pickEntityAt(1, 1)
            const timings = gpu.getFrameTimings()
            return { frame, pixels, pickCenter, pickCorner, timings, centerId: centerEntity.id }
          })
        ).pipe(Effect.provide(Layer.mergeAll(World.layer(), gpuLayer)))
      )

      expect(res.frame.backend).toBe(kind)
      expect(res.timings.strokeSegments).toBe(3)
      expect(res.timings.instanceCount).toBe(1)
      expect(res.timings.hudQuads).toBe(1)
      expect(res.pickCenter.entityId).toBe(res.centerId)
      expect(res.pickCorner.entityId).toBeNull()
      // HUD panel pixel at (12, 10) is visibly bright due to straight-alpha overlay
      const hudIdx = (10 * 96 + 12) * 4
      expect(res.pixels[hudIdx]!).toBeGreaterThan(150)
      if (kind === "canvas2d") {
        expect(puts).toBe(1)
      }
    }

    await runScenario("software")
    await runScenario("canvas2d")
  })

  it("provides full buffer, config, timings, and picking parity in NativeWgpuFfiLayer", async () => {
    const events: Array<string> = []
    let nextNative = 1
    let configApplied = false
    const layer = Layer.mergeAll(
      World.layer(),
      NativeWgpuFfiLayer({
        width: 128,
        height: 96,
        createBuffer: (label) => {
          const id = nextNative++
          events.push(`create:${label}:${id}`)
          return id
        },
        destroyBuffer: (id) => {
          events.push(`destroy:${id}`)
        },
        writeBuffer: () => {
          events.push("write")
        },
        createShaderModule: () => nextNative++,
        destroyShaderModule: () => {},
        setRenderGraphConfig: () => {
          configApplied = true
        },
        pickEntityAt: (x, y) => (x > 50 && y > 40 ? 42 : null),
        submitFrame: (snap) => ({
          drawCalls: snap.drawPackets.length + snap.strokeBatches.length,
          triangles: 12,
          strokeSegments: 2,
          instanceCount: 4,
          hudQuads: 1
        }),
        shutdown: () => {
          events.push("shutdown")
        }
      })
    )

    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gpu = yield* GpuBackend
          yield* gpu.setRenderGraphConfig({ quality: "medium" })
          const inst = yield* gpu.createInstanceBuffer("ffi-inst", 4)
          inst.writeRange(new Float32Array(INSTANCE_STRIDE_FLOATS), 0)
          const strk = yield* gpu.createStrokeBuffer("ffi-stroke", 8)
          strk.writeSegments([
            {
              ax: 0,
              ay: 0,
              az: 0,
              bx: 1,
              by: 1,
              bz: 0,
              corePx: 1,
              glowPx: 4,
              lightA: 1,
              lightB: 1,
              rgba: [1, 1, 1, 1],
              mode: "solid"
            }
          ])
          yield* stepAndRender(1 / 60)
          const pick = yield* gpu.pickEntityAt(64, 48)
          const timings = gpu.getFrameTimings()
          return { pick, timings, vramInScope: gpu.vramAllocatedBytes() }
        })
      ).pipe(Effect.provide(layer))
    )

    expect(configApplied).toBe(true)
    expect(out.pick.entityId).toBe(42)
    expect(out.timings.strokeSegments).toBe(2)
    expect(out.timings.instanceCount).toBe(4)
    expect(out.vramInScope).toBeGreaterThan(0)
    expect(events.some((e) => e.startsWith("create:ffi-inst.instances"))).toBe(true)
    expect(events.some((e) => e.startsWith("create:ffi-stroke.strokes"))).toBe(true)
    expect(events.filter((e) => e.startsWith("destroy:")).length).toBe(2)
    expect(events[events.length - 1]).toBe("shutdown")
  })
})
