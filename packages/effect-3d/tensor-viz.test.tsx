/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  AttentionArcs,
  BarSpectrum,
  BrowserCanvasLayer,
  BrowserWebGpuLayer,
  ExpertField,
  GRID_ACCENT_CYAN,
  GpuBackend,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_STRIDE_FLOATS,
  MAX_TENSOR_MATRIX_TILES,
  NativeHeadlessGpuLayer,
  RingCylinder,
  TensorMatrix,
  World,
  clamp,
  expDecay,
  lerp,
  mat4ComposeEulerTRS,
  mat4Create,
  mat4TransformPoint,
  monochromeHeatRgba,
  smoothstep,
  stepAndRender,
  wrapUnit,
  type AttentionArcsHandle,
  type BarSpectrumHandle,
  type BrowserCanvasLike,
  type ExpertFieldHandle,
  type RingCylinderHandle,
  type TensorMatrixHandle,
  type WebGpuNavigatorLike
} from "./index.ts"

interface MockWebGpuStats {
  readonly passDrawCounts: Map<string, number>
  readonly createdBuffers: Set<string>
  readonly destroyedBuffers: Set<string>
  readonly createdTextures: Set<string>
  readonly destroyedTextures: Set<string>
  bindGroupCreates: number
  devicesCreated: number
  devicesDestroyed: number
  sceneDrawCalls: number
  totalDrawCalls: number
}

const createMockWebGpu = (width = 320, height = 240): {
  readonly gpu: WebGpuNavigatorLike
  readonly canvas: BrowserCanvasLike
  readonly stats: MockWebGpuStats
} => {
  const stats: MockWebGpuStats = {
    passDrawCounts: new Map(),
    createdBuffers: new Set(),
    destroyedBuffers: new Set(),
    createdTextures: new Set(),
    destroyedTextures: new Set(),
    bindGroupCreates: 0,
    devicesCreated: 0,
    devicesDestroyed: 0,
    sceneDrawCalls: 0,
    totalDrawCalls: 0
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
              getMappedRange: () => new Uint32Array([0]).buffer,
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
          createRenderPipeline: () => ({
            getBindGroupLayout: () => ({})
          }),
          createBindGroup: () => {
            stats.bindGroupCreates += 1
            return {}
          },
          createCommandEncoder: () => ({
            beginRenderPass: (desc) => {
              const label = (desc as { readonly label?: string })?.label ?? "pass"
              const isScenePass =
                label.includes("pass1.grid-and-opaque") || label.includes("pass2.stroke-and-glow")
              const recordDraw = (): void => {
                stats.totalDrawCalls += 1
                if (isScenePass) stats.sceneDrawCalls += 1
                stats.passDrawCounts.set(label, (stats.passDrawCounts.get(label) ?? 0) + 1)
              }
              return {
                setPipeline: () => {},
                setBindGroup: () => {},
                setVertexBuffer: () => {},
                setIndexBuffer: () => {},
                draw: () => recordDraw(),
                drawIndexed: () => recordDraw(),
                end: () => {}
              }
            },
            copyTextureToBuffer: () => {},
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
    width,
    height,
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

const countLitPixels = (rgba: Uint8ClampedArray): number => {
  let lit = 0
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i]! + rgba[i + 1]! + rgba[i + 2]! > 24) lit++
  }
  return lit
}

describe("Zero-alloc math & monochrome heat helpers", () => {
  it("computes clamp, lerp, smoothstep, expDecay, wrapUnit, mat4TransformPoint, and monochromeHeatRgba", () => {
    expect(clamp(-5, 0, 1)).toBe(0)
    expect(clamp(2.5, 0, 1)).toBe(1)
    expect(clamp(0.42, 0, 1)).toBe(0.42)
    expect(clamp(Number.NaN, 0.2, 0.8)).toBe(0.2)

    expect(lerp(10, 20, 0.25)).toBeCloseTo(12.5, 6)
    expect(smoothstep(0, 1, 0)).toBe(0)
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5, 6)
    expect(smoothstep(0, 1, 1)).toBe(1)
    expect(smoothstep(0.5, 0.5, 0.6)).toBe(1)

    // Exact half-life decay
    expect(expDecay(1.0, 0.0, 500, 500)).toBeCloseTo(0.5, 6)
    expect(expDecay(1.0, 0.0, 1000, 500)).toBeCloseTo(0.25, 6)
    expect(expDecay(0.0, 1.0, 500, 500)).toBeCloseTo(0.5, 6)
    expect(expDecay(0.7, 0.0, 0, 500)).toBe(0.7)
    expect(expDecay(0.7, 0.0, 16, 0)).toBe(0.0)

    // Circular wrapUnit edge cases
    expect(wrapUnit(0)).toBe(0)
    expect(Object.is(wrapUnit(-0), -0)).toBe(false)
    expect(wrapUnit(1)).toBe(0)
    expect(wrapUnit(2.25)).toBeCloseTo(0.25, 6)
    expect(wrapUnit(-0.25)).toBeCloseTo(0.75, 6)
    expect(wrapUnit(-1.0)).toBe(0)
    expect(wrapUnit(Number.NaN)).toBe(0)

    // Zero-alloc monochrome heat mapper
    const rgba = new Float32Array(8)
    monochromeHeatRgba(rgba, 0, 0, 0, 1)
    expect(rgba[0]).toBeCloseTo(0.02, 5)
    expect(rgba[1]).toBeCloseTo(0.02, 5)
    expect(rgba[2]).toBeCloseTo(0.02, 5)
    expect(rgba[3]).toBe(1)

    monochromeHeatRgba(rgba, 0, 1.0, 0, 0.8)
    expect(rgba[0]).toBeCloseTo(0.94, 5)
    expect(rgba[1]).toBeCloseTo(0.94, 5)
    expect(rgba[2]).toBeCloseTo(0.94, 5)
    expect(rgba[3]).toBeCloseTo(0.8, 5)

    // Exact Grid Cyan at intensity = 1, accentMix = 1
    monochromeHeatRgba(rgba, 4, 1.0, 1.0, 1.0, GRID_ACCENT_CYAN)
    expect(rgba[4]).toBeCloseTo(GRID_ACCENT_CYAN[0], 5)
    expect(rgba[5]).toBeCloseTo(GRID_ACCENT_CYAN[1], 5)
    expect(rgba[6]).toBeCloseTo(GRID_ACCENT_CYAN[2], 5)
    expect(rgba[7]).toBe(1)

    // HDR bloom range (> 1.0)
    monochromeHeatRgba(rgba, 0, 1.5, 0, 1)
    expect(rgba[0]).toBeGreaterThan(1.3)

    // Zero-alloc point transform
    const m = mat4Create()
    mat4ComposeEulerTRS(m, 0, 3, 4, 5, 0, Math.PI / 2, 0, 2, 1, 1)
    const pt = new Float32Array(3)
    mat4TransformPoint(pt, 0, m, 0, 1, 2, 0)
    expect(pt[0]).toBeCloseTo(3, 4)
    expect(pt[1]).toBeCloseTo(6, 4)
    expect(pt[2]).toBeCloseTo(3, 4)
  })
})

describe("TensorMatrix primitive", () => {
  it("supports up to 4,096 tiles in 1 instanced draw call and contrasts 2D GEMM vs 1D GEMV wavefronts", async () => {
    const { gpu, canvas, stats } = createMockWebGpu()
    const AppLayer = Layer.mergeAll(
      World.layer(),
      BrowserWebGpuLayer(canvas, {
        width: 320,
        height: 240,
        renderGraph: { hdrEnabled: false },
        gpu
      })
    )

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // 64 x 64 = 4,096 tiles in 1 instanced draw call (exceeding default dynamicInstancedCapacity=2048!)
          const maxGrid = yield* TensorMatrix({
            rows: 64,
            cols: 64,
            depth: 1,
            showBorder: false
          })
          const frameMax = yield* stepAndRender(1 / 60)

          // 16 x 16 grid for GEMM vs GEMV wavefront contrast + bounds safety
          const grid = yield* TensorMatrix({
            rows: 16,
            cols: 16,
            depth: 1,
            position: [1, 0, -2],
            showBorder: false
          })

          // Out-of-bounds indices are safely ignored
          grid.setTileIntensity(-1, 1.0)
          grid.setTileIntensity(999, 1.0)
          grid.setTileIntensity(Number.NaN, 1.0)

          // Bulk writeTiles with Float32Array
          const buf = new Float32Array(256)
          for (let i = 0; i < 256; i++) buf[i] = i / 255
          grid.writeTiles(buf)
          const tile0 = grid.intensities[0]!
          const tileLast = grid.intensities[255]!

          // GEMM (2D compute-bound wavefront) vs GEMV (1D memory-bandwidth-bound vector sweep)
          grid.stepWavefront(0.62, "gemm")
          let gemmActiveRows = 0
          let gemmHighTiles = 0
          for (let r = 0; r < 16; r++) {
            let rowHasHigh = false
            for (let c = 0; c < 16; c++) {
              if (grid.intensities[r * 16 + c]! > 0.35) {
                gemmHighTiles++
                rowHasHigh = true
              }
            }
            if (rowHasHigh) gemmActiveRows++
          }

          grid.stepWavefront(0.62, "gemv")
          let gemvActiveRows = 0
          let gemvHighTiles = 0
          for (let r = 0; r < 16; r++) {
            let rowHasHigh = false
            for (let c = 0; c < 16; c++) {
              if (grid.intensities[r * 16 + c]! > 0.35) {
                gemvHighTiles++
                rowHasHigh = true
              }
            }
            if (rowHasHigh) gemvActiveRows++
          }

          const anchor = new Float32Array(3)
          const validAnchor = grid.getTileWorldPosition(0, anchor)
          const invalidAnchor = grid.getTileWorldPosition(-3, anchor)

          return {
            maxTileCount: maxGrid.tileCount,
            frameMaxDrawCalls: frameMax.drawCalls,
            frameMaxInstances: frameMax.instanceCount,
            tile0,
            tileLast,
            gemmActiveRows,
            gemmHighTiles,
            gemvActiveRows,
            gemvHighTiles,
            validAnchor,
            invalidAnchor,
            anchorY: anchor[1]!
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(result.maxTileCount).toBe(MAX_TENSOR_MATRIX_TILES)
    expect(result.frameMaxDrawCalls).toBe(1)
    expect(result.frameMaxInstances).toBe(4096)
    expect(result.tile0).toBeCloseTo(0, 5)
    expect(result.tileLast).toBeCloseTo(1, 5)

    // 2D GEMM lights many rows & tiles simultaneously; 1D GEMV concentrates into a single sweeping row vector
    expect(result.gemmActiveRows).toBeGreaterThanOrEqual(8)
    expect(result.gemmHighTiles).toBeGreaterThan(result.gemvHighTiles * 3)
    expect(result.gemvActiveRows).toBe(1)
    expect(result.gemvHighTiles).toBeGreaterThan(0)
    expect(result.gemvHighTiles).toBeLessThanOrEqual(16)

    expect(result.validAnchor).toBe(true)
    expect(result.invalidAnchor).toBe(false)
    expect(result.anchorY).toBeGreaterThan(0)

    // Scope close destroyed 100% of GPU resources
    expect(stats.destroyedBuffers.size).toBe(stats.createdBuffers.size)
    expect(stats.destroyedTextures.size).toBe(stats.createdTextures.size)
  })

  it("supports stacked 3D depth layers cleanly", async () => {
    const AppLayer = Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 64, height: 64 }))
    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stack = yield* TensorMatrix({
            rows: 4,
            cols: 4,
            depth: 3,
            layerGap: 0.5,
            showBorder: false
          })
          stack.setTileGrid(0, 0, 0.9, 0)
          stack.setTileGrid(0, 0, 0.9, 2)
          const p0 = new Float32Array(3)
          const p2 = new Float32Array(3)
          stack.getTileWorldPosition(0, p0)
          stack.getTileWorldPosition(2 * 16, p2)
          const frame = yield* stepAndRender(1 / 60)
          return {
            tileCount: stack.tileCount,
            depth: stack.depth,
            yDiff: p2[1]! - p0[1]!,
            drawCalls: frame.drawCalls
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )
    expect(out.tileCount).toBe(48)
    expect(out.depth).toBe(3)
    expect(out.yDiff).toBeCloseTo(1.0, 4)
    expect(out.drawCalls).toBe(1)
  })
})

describe("ExpertField primitive", () => {
  it("ignores out-of-range expert IDs, elevates pillars by weight, shoots cubic Bézier arcs, and decays persistence monotonically", async () => {
    const AppLayer = Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 96, height: 72 }))

    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const field = yield* ExpertField({
            rows: 16,
            cols: 8,
            decayHalfLifeMs: 1000,
            arcSegments: 8
          })

          // Mix valid IDs with negative, out-of-range, and NaN IDs
          const ids = [-10, -1, 4, 29, 128, 999, Number.NaN, 127, 4]
          const weights = [0.9, 0.5, 0.15, 0.65, 0.8, 0.7, 0.4, 0.35, 0.05]
          const applied = field.updateRouting(ids, weights, ids.length)

          const hInactive = field.pillarHeights[0]!
          const hSmall = field.pillarHeights[4]! // weight 0.15 + 0.05 = 0.20
          const hMedium = field.pillarHeights[127]! // weight 0.35
          const hLarge = field.pillarHeights[29]! // weight 0.65

          const activeRoutes = field.activeRouteCount()
          const strokeCount = field.strokeBatch.count()

          // Verify strictly monotonic persistence decay across 10 steps
          const p0 = field.persistence[29]!
          const samples: Array<number> = [p0]
          for (let step = 0; step < 10; step++) {
            field.stepDecay(100, step * 0.1)
            samples.push(field.persistence[29]!)
          }
          // After 10 x 100ms = 1000ms === decayHalfLifeMs, persistence should be exactly half
          const pAfterHalfLife = samples[samples.length - 1]!

          const frame = yield* stepAndRender(1 / 60)

          return {
            expertCount: field.expertCount,
            applied,
            activeRoutes,
            strokeCount,
            hInactive,
            hSmall,
            hMedium,
            hLarge,
            p0,
            pAfterHalfLife,
            samples,
            drawCalls: frame.drawCalls
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(out.expertCount).toBe(128)
    // Valid IDs in input: 4, 29, 127, 4 -> 4 applied entries, deduplicated into 3 unique active routes
    expect(out.applied).toBe(4)
    expect(out.activeRoutes).toBe(3)
    // 4 terminal cross markers + 3 routes * 8 segments * 2 (incoming + outgoing Bézier) = 52
    expect(out.strokeCount).toBe(4 + 3 * 8 * 2)

    // Pillar height scales strictly with weight
    expect(out.hLarge).toBeGreaterThan(out.hMedium)
    expect(out.hMedium).toBeGreaterThan(out.hSmall)
    expect(out.hSmall).toBeGreaterThan(out.hInactive)

    // Strictly monotonic persistence decay matching exact half-life
    expect(out.p0).toBeGreaterThan(0.5)
    for (let i = 1; i < out.samples.length; i++) {
      expect(out.samples[i]!).toBeLessThan(out.samples[i - 1]!)
    }
    expect(out.pAfterHalfLife).toBeCloseTo(out.p0 * 0.5, 4)

    // 2 instanced batches (dark core + glowing crowns) + 1 shared stroke batch = 3 draw calls
    expect(out.drawCalls).toBe(3)
  })
})

describe("AttentionArcs primitive", () => {
  it("renders local sliding-window arcs, tall global chords, and cached-prefix wall in 0 mesh draw calls", async () => {
    const AppLayer = Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 96, height: 72 }))

    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const arcs = yield* AttentionArcs({
            maxTokens: 8192,
            windowLen: 1024,
            slotCount: 48,
            globalStride: 6, // 40 local + 8 global
            localArcHeight: 0.6,
            globalArcHeight: 2.5,
            cachedWallBands: 6
          })

          // Zero cached fraction -> 0 wall segments
          arcs.setAttentionState(4096, 0, 0)
          const wallSegsEmpty = arcs.cachedWallSegmentCount()

          // Active position with 72% cached prefix wall
          arcs.setAttentionState(6144, 0.72, 0.35)
          const localCount = arcs.localArcCount()
          const globalCount = arcs.globalArcCount()
          const wallSegsFilled = arcs.cachedWallSegmentCount()
          const maxLocalY = arcs.maxLocalApexY()
          const maxGlobalY = arcs.maxGlobalApexY()
          const totalStrokes = arcs.strokeBatch.count()

          const frame = yield* stepAndRender(1 / 60)

          // Explicit writeArcs test with out-of-window local arc clamped safely
          const from = new Float32Array([0, 0])
          const to = new Float32Array([4000, 4000])
          const weights = new Float32Array([0.8, 0.9])
          const kinds = new Uint8Array([0, 1]) // 0 = local, 1 = global
          const emitted = arcs.writeArcs(from, to, weights, kinds, 2, 0.5, 0.2)

          return {
            wallSegsEmpty,
            wallSegsFilled,
            localCount,
            globalCount,
            maxLocalY,
            maxGlobalY,
            totalStrokes,
            drawCalls: frame.drawCalls,
            instanceCount: frame.instanceCount ?? 0,
            emitted,
            explicitLocalApex: arcs.maxLocalApexY(),
            explicitGlobalApex: arcs.maxGlobalApexY()
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(out.wallSegsEmpty).toBe(0)
    expect(out.wallSegsFilled).toBe(4 + 6) // 4 borders + 6 horizontal luminous fill bands
    expect(out.localCount).toBe(40)
    expect(out.globalCount).toBe(8)
    expect(out.maxLocalY).toBeLessThanOrEqual(0.6 + 1e-4)
    expect(out.maxGlobalY).toBeGreaterThan(out.maxLocalY * 2.5)
    expect(out.totalStrokes).toBeGreaterThan(400)
    // 0 instanced mesh draws, only the single shared StrokeBatch draw call
    expect(out.instanceCount).toBe(0)
    expect(out.drawCalls).toBe(1)

    expect(out.emitted).toBe(2)
    expect(out.explicitGlobalApex).toBeGreaterThan(out.explicitLocalApex * 2)
  })
})

describe("RingCylinder primitive", () => {
  it("wraps circular pointers accurately across 0/1 seams and distinguishes cached, active, free, and snapshot markers", async () => {
    const AppLayer = Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 96, height: 72 }))

    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ring = yield* RingCylinder({
            segments: 20,
            rings: 2, // 40 total segments
            maxSnapshots: 8,
            showRims: false
          })

          // Wrap pointer = 1.2 wraps to 0.2; fill = 0.6 straddles the 0/1 seam ([0.6..1.0) U [0.0..0.2))
          // cached = 0.35 => oldest 0.35 is cached, newest 0.25 behind ptr=0.2 is active!
          ring.updateRing(0.6, 1.2, 0.35, [-0.15, 0.25, 1.75])
          const wrappedPtr = ring.getWrapPointer()
          const snapCount = ring.getSnapshotCount()
          const snap0 = ring.getSnapshotPosition(0)
          const snap2 = ring.getSnapshotPosition(2)

          let freeCount = 0
          let cachedCount = 0
          let activeCount = 0
          for (let i = 0; i < ring.totalSegments; i++) {
            const st = ring.segmentStates[i]!
            if (st === 0) freeCount++
            else if (st === 1) cachedCount++
            else if (st === 2) activeCount++
          }

          // Slot just behind wrapPointer (u ≈ 0.1875) MUST be active; slot at u ≈ 0.7625 (wrapped) MUST be cached;
          // slot ahead of wrapPointer at u ≈ 0.4125 MUST be free!
          const stateNearHead = ring.segmentStates[7]! // (7.5 / 40 = 0.1875)
          const stateWrappedCached = ring.segmentStates[30]! // (30.5 / 40 = 0.7625, age = 0.4375 in (0.25, 0.6])
          const stateFree = ring.segmentStates[16]! // (16.5 / 40 = 0.4125, age = 0.7875 > 0.6)

          const markerCount = ring.markerBatch.count()
          const frame = yield* stepAndRender(1 / 60)

          // Negative wrapPointer wraps cleanly too
          ring.updateRing(0.5, -0.25, 0.2)
          const negWrappedPtr = ring.getWrapPointer()
          const ptrPos = new Float32Array(3)
          ring.getPointerWorldPosition(ptrPos)

          return {
            wrappedPtr,
            negWrappedPtr,
            snapCount,
            snap0,
            snap2,
            freeCount,
            cachedCount,
            activeCount,
            stateNearHead,
            stateWrappedCached,
            stateFree,
            markerCount,
            drawCalls: frame.drawCalls,
            ptrDist: Math.hypot(ptrPos[0]!, ptrPos[2]!)
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(out.wrappedPtr).toBeCloseTo(0.2, 6)
    expect(out.negWrappedPtr).toBeCloseTo(0.75, 6)
    expect(out.snapCount).toBe(3)
    expect(out.snap0).toBeCloseTo(0.85, 6)
    expect(out.snap2).toBeCloseTo(0.75, 6)

    expect(out.stateNearHead).toBe(2) // active
    expect(out.stateWrappedCached).toBe(1) // cached across seam
    expect(out.stateFree).toBe(0) // free
    expect(out.activeCount + out.cachedCount + out.freeCount).toBe(40)
    expect(out.activeCount).toBe(10) // 0.25 * 40
    expect(out.cachedCount).toBe(14) // 0.35 * 40
    expect(out.freeCount).toBe(16) // 0.40 * 40

    expect(out.markerCount).toBe(4) // 1 wrap pointer + 3 snapshot markers
    expect(out.drawCalls).toBe(2) // 2 instanced draw calls (segments + markers)
    expect(out.ptrDist).toBeGreaterThan(1.3)
  })
})

describe("BarSpectrum primitive", () => {
  it("supports semicircular and linear layouts, threshold cut-plane, chosen highlight, and zero-alloc world top anchors", async () => {
    const AppLayer = Layer.mergeAll(World.layer(), NativeHeadlessGpuLayer({ width: 96, height: 72 }))

    const out = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const semi = yield* BarSpectrum({
            maxBars: 16,
            layout: "semicircle",
            radius: 2.0,
            minBarHeight: 0.1,
            maxBarHeight: 2.1,
            position: [5, 1, -3]
          })
          const probs = new Float32Array([0.5, 0.25, 0.12, 0.08, 0.05])
          semi.updateBars(probs, 0, 0.15)

          const anchorF32 = new Float32Array(3)
          const anchorTuple: [number, number, number] = [0, 0, 0]
          const ok0 = semi.getBarTopAnchor(0, anchorF32)
          const ok2 = semi.getBarTopAnchor(2, anchorTuple)
          const badNeg = semi.getBarTopAnchor(-1, anchorF32)
          const badHigh = semi.getBarTopAnchor(5, anchorF32)

          // Bar 0 has value 0.5 => height = 0.1 + 0.5 * 2.0 = 1.1; world Y = position.y (1) + 1.1 = 2.1
          const bar0WorldY = anchorF32[1]!
          // Bar 2 is middle of semicircle (angle = 0) => local (0, h, -radius) => world (5, 1 + 0.34, -5)
          const bar2World: [number, number, number] = [anchorTuple[0], anchorTuple[1], anchorTuple[2]]
          const chosenFlags = semi.batch.data[0 * INSTANCE_STRIDE_FLOATS + 21]!
          const cutPlaneY = semi.thresholdWorldY()
          const strokesWithCut = semi.strokeBatch.count()

          // Clear threshold cut-plane -> fewer strokes & null thresholdWorldY
          semi.updateBars(probs, 0, null)
          const cutPlaneCleared = semi.thresholdWorldY()
          const strokesNoCut = semi.strokeBatch.count()

          // Linear layout verification
          const linear = yield* BarSpectrum({
            maxBars: 8,
            layout: "linear",
            barSpacing: 0.5,
            minBarHeight: 0.1,
            maxBarHeight: 1.1,
            position: [0, 0, 0]
          })
          linear.updateBars([0.2, 0.8, 0.4], 1, 0.5)
          const lin0 = new Float32Array(3)
          const lin1 = new Float32Array(3)
          const lin2 = new Float32Array(3)
          linear.getBarTopAnchor(0, lin0)
          linear.getBarTopAnchor(1, lin1)
          linear.getBarTopAnchor(2, lin2)

          return {
            ok0,
            ok2,
            badNeg,
            badHigh,
            bar0WorldY,
            bar2World,
            chosenFlags,
            cutPlaneY,
            cutPlaneCleared,
            strokesWithCut,
            strokesNoCut,
            lin0X: lin0[0]!,
            lin1X: lin1[0]!,
            lin2X: lin2[0]!,
            lin1Y: lin1[1]!,
            linearThresholdY: linear.thresholdWorldY()
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(out.ok0).toBe(true)
    expect(out.ok2).toBe(true)
    expect(out.badNeg).toBe(false)
    expect(out.badHigh).toBe(false)
    expect(out.bar0WorldY).toBeCloseTo(2.1, 4)
    expect(out.bar2World[0]).toBeCloseTo(5.0, 4)
    expect(out.bar2World[1]).toBeCloseTo(1.34, 4)
    expect(out.bar2World[2]).toBeCloseTo(-5.0, 4)
    expect(out.chosenFlags & INSTANCE_FLAG_HIGHLIGHT).toBe(INSTANCE_FLAG_HIGHLIGHT)

    expect(out.cutPlaneY).toBeCloseTo(1 + 0.1 + 0.15 * 2.0, 4)
    expect(out.cutPlaneCleared).toBeNull()
    expect(out.strokesWithCut).toBeGreaterThan(out.strokesNoCut + 20)

    expect(out.lin0X).toBeCloseTo(-0.5, 5)
    expect(out.lin1X).toBeCloseTo(0.0, 5)
    expect(out.lin2X).toBeCloseTo(0.5, 5)
    expect(out.lin1Y).toBeCloseTo(0.9, 5)
    expect(out.linearThresholdY).toBeCloseTo(0.6, 5)
  })
})

describe("Combined 5-primitive JSX scene, draw-call budget, hot-path performance & Scope VRAM safety", () => {
  it("renders all 5 JSX primitives in <= 8 draw calls on Headless, Canvas2D, and WebGPU with 0 VRAM leak on Scope close", async () => {
    const buildJsxScene = () => (
      <scene clearColor={[0.0, 0.0, 0.0, 1.0]}>
        <camera position={[0, 4.5, 11.5]} target={[0, 0.8, 0]} fovYDegrees={46} />
        <ambientLight intensity={0.22} />
        <directionalLight direction={[0.5, 0.9, 0.6]} intensity={1.0} />
        <tensor-matrix rows={16} cols={16} position={[-4.5, 0, 0]} />
        <expert-field rows={16} cols={8} position={[0, 0, -2.5]} />
        <attention-arcs
          maxTokens={4096}
          windowLen={1024}
          slotCount={48}
          initialPos={3072}
          initialCachedFraction={0.68}
          position={[0, 0.2, 2.5]}
        />
        <ring-cylinder
          segments={32}
          rings={4}
          initialFillFraction={0.75}
          initialWrapPointer={0.3}
          initialCachedFraction={0.5}
          initialSnapshots={[0.15, 0.45, 0.8]}
          position={[4.5, 0, 0]}
        />
        <bar-spectrum
          maxBars={16}
          layout="semicircle"
          initialValues={[0.62, 0.21, 0.09, 0.04, 0.02, 0.01, 0.005, 0.005]}
          initialChosenIndex={0}
          thresholdValue={0.12}
          position={[0, 0, 0.5]}
        />
      </scene>
    )

    // 1. NativeHeadlessGpuLayer verification
    const headlessLayer = Layer.mergeAll(
      World.layer(),
      NativeHeadlessGpuLayer({ width: 160, height: 120 })
    )
    const headlessRes = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend
        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* buildJsxScene()
            const frame = yield* stepAndRender(1 / 60)
            const rgba = yield* gpu.readbackRgba()
            return {
              drawCalls: frame.drawCalls,
              instanceCount: frame.instanceCount ?? 0,
              strokeSegments: frame.strokeSegments ?? 0,
              litPixels: countLitPixels(rgba),
              vramInScope: gpu.vramAllocatedBytes(),
              resourcesInScope: gpu.liveResourceCount()
            }
          })
        )
        return {
          ...inside,
          vramAfter: gpu.vramAllocatedBytes(),
          resourcesAfter: gpu.liveResourceCount(),
          entitiesAfter: world.activeEntityCount(),
          batchesAfter: world.activeBatchCount()
        }
      }).pipe(Effect.provide(headlessLayer))
    )

    expect(headlessRes.drawCalls).toBeLessThanOrEqual(8)
    expect(headlessRes.drawCalls).toBe(7) // 1 TensorMatrix + 2 ExpertField + 0 AttentionArcs + 2 RingCylinder + 1 BarSpectrum + 1 merged StrokeBatch
    expect(headlessRes.instanceCount).toBe(256 + 128 * 2 + 128 + 4 + 8)
    expect(headlessRes.strokeSegments).toBeGreaterThan(400)
    expect(headlessRes.litPixels).toBeGreaterThan(200)
    expect(headlessRes.vramInScope).toBeGreaterThan(0)
    expect(headlessRes.vramAfter).toBe(0)
    expect(headlessRes.resourcesAfter).toBe(0)
    expect(headlessRes.entitiesAfter).toBe(0)
    expect(headlessRes.batchesAfter).toBe(0)

    // 2. BrowserCanvasLayer fallback verification
    let canvasPuts = 0
    const mock2dCanvas: BrowserCanvasLike = {
      width: 120,
      height: 90,
      getContext: (id) =>
        id === "2d"
          ? {
              createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
              putImageData: () => {
                canvasPuts += 1
              }
            }
          : null
    }
    const canvasLayer = Layer.mergeAll(
      World.layer(),
      BrowserCanvasLayer(mock2dCanvas, { width: 120, height: 90 })
    )
    const canvasRes = await Effect.runPromise(
      Effect.gen(function* () {
        const gpu = yield* GpuBackend
        const frame = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* buildJsxScene()
            return yield* stepAndRender(1 / 60)
          })
        )
        return {
          backend: frame.backend,
          drawCalls: frame.drawCalls,
          vramAfter: gpu.vramAllocatedBytes(),
          resourcesAfter: gpu.liveResourceCount()
        }
      }).pipe(Effect.provide(canvasLayer))
    )
    expect(canvasRes.backend).toBe("canvas2d")
    expect(canvasRes.drawCalls).toBeLessThanOrEqual(8)
    expect(canvasPuts).toBe(1)
    expect(canvasRes.vramAfter).toBe(0)
    expect(canvasRes.resourcesAfter).toBe(0)

    // 3. BrowserWebGpuLayer verification (both HDR+Bloom and non-HDR scene draw count + 0-leak Scope teardown)
    const { gpu: mockGpu, canvas: webgpuCanvas, stats } = createMockWebGpu(320, 240)
    const webgpuLayer = Layer.mergeAll(
      World.layer(),
      BrowserWebGpuLayer(webgpuCanvas, {
        width: 320,
        height: 240,
        vramBudgetBytes: 64 * 1024 * 1024,
        gpu: mockGpu
      })
    )
    const webgpuRes = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gpu = yield* GpuBackend
          yield* buildJsxScene()
          const f1 = yield* stepAndRender(1 / 60)
          const sceneDraws1 = stats.sceneDrawCalls
          const totalDraws1 = f1.drawCalls
          const bgAfter1 = stats.bindGroupCreates
          const bufCountAfter1 = stats.createdBuffers.size

          // Frame 2: zero new GPUBuffers or GPUBindGroups allocated!
          yield* stepAndRender(1 / 60)
          const bgAfter2 = stats.bindGroupCreates
          const bufCountAfter2 = stats.createdBuffers.size

          return {
            backend: f1.backend,
            sceneDraws1,
            totalDraws1,
            bgAfter1,
            bgAfter2,
            bufCountAfter1,
            bufCountAfter2,
            vramInScope: gpu.vramAllocatedBytes()
          }
        })
      ).pipe(Effect.provide(webgpuLayer))
    )

    expect(webgpuRes.backend).toBe("webgpu")
    expect(webgpuRes.sceneDraws1).toBeLessThanOrEqual(8)
    expect(webgpuRes.sceneDraws1).toBe(7)
    expect(webgpuRes.totalDraws1).toBeLessThanOrEqual(18)
    expect(webgpuRes.bgAfter2).toBe(webgpuRes.bgAfter1)
    expect(webgpuRes.bufCountAfter2).toBe(webgpuRes.bufCountAfter1)
    expect(webgpuRes.vramInScope).toBeLessThan(64 * 1024 * 1024)
    expect(stats.destroyedBuffers.size).toBe(stats.createdBuffers.size)
    expect(stats.destroyedTextures.size).toBe(stats.createdTextures.size)
    expect(stats.devicesDestroyed).toBe(stats.devicesCreated)
  })

  it("updates all 5 primitives per frame with zero dynamic buffer re-allocations in < 2 ms/frame", async () => {
    const { gpu: mockGpu, canvas: webgpuCanvas, stats } = createMockWebGpu(320, 240)
    const AppLayer = Layer.mergeAll(
      World.layer(),
      BrowserWebGpuLayer(webgpuCanvas, {
        width: 320,
        height: 240,
        renderGraph: { hdrEnabled: false },
        gpu: mockGpu
      })
    )

    const perf = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gpu = yield* GpuBackend
          const world = yield* World

          const tensor: TensorMatrixHandle = yield* TensorMatrix({
            rows: 16,
            cols: 16,
            position: [-4, 0, 0]
          })
          const experts: ExpertFieldHandle = yield* ExpertField({
            rows: 16,
            cols: 8,
            decayHalfLifeMs: 1200,
            position: [0, 0, -2]
          })
          const attention: AttentionArcsHandle = yield* AttentionArcs({
            maxTokens: 32768,
            windowLen: 1024,
            slotCount: 48,
            globalStride: 6,
            position: [0, 0, 2.5]
          })
          const ring: RingCylinderHandle = yield* RingCylinder({
            segments: 32,
            rings: 4,
            maxSnapshots: 8,
            position: [4, 0, 0]
          })
          const bars: BarSpectrumHandle = yield* BarSpectrum({
            maxBars: 16,
            layout: "semicircle",
            position: [0, 0, 0.5]
          })

          // Snapshot typed-array buffer identities before hot loop
          const tensorDataRef = tensor.batch.data
          const expertCoreRef = experts.coreBatch.data
          const expertGlowRef = experts.glowBatch.data
          const expertStrokeRef = experts.strokeBatch.data
          const attnStrokeRef = attention.strokeBatch.data
          const ringSegRef = ring.segmentBatch.data
          const ringMarkerRef = ring.markerBatch.data
          const barDataRef = bars.batch.data
          const barStrokeRef = bars.strokeBatch.data

          // Pre-allocated caller inputs (zero GC)
          const top8Ids = new Int32Array(8)
          const top8Weights = new Float32Array(8)
          const slotWeights = new Float32Array(48).fill(0.85)
          const snapshots = new Float32Array([0.1, 0.35, 0.65, 0.9])
          const barValues = new Float32Array(16)
          const anchorOut = new Float32Array(3)

          const runHotUpdate = (frameIdx: number): void => {
            const elapsed = frameIdx * (1 / 60)
            tensor.stepWavefront(elapsed, frameIdx % 2 === 0 ? "gemm" : "gemv")

            for (let k = 0; k < 8; k++) {
              top8Ids[k] = (frameIdx * 3 + k * 13) % 128
              top8Weights[k] = 0.25 - k * 0.025
            }
            experts.updateRouting(top8Ids, top8Weights, 8)
            experts.stepDecay(16.67, elapsed)

            attention.setAttentionState(
              2048 + ((frameIdx * 64) % 24000),
              0.68,
              (frameIdx * 0.03) % 1,
              null,
              slotWeights
            )

            ring.updateRing(0.82, (frameIdx * 0.015) % 1, 0.54, snapshots, 4)

            for (let i = 0; i < 16; i++) {
              barValues[i] = Math.max(0.01, Math.exp(-i * 0.35) * (0.85 + 0.15 * Math.sin(elapsed + i)))
            }
            bars.updateBars(barValues, frameIdx % 4, 0.18, 16)
            bars.getBarTopAnchor(frameIdx % 4, anchorOut)
          }

          // Warmup frame + initial WebGPU bind group cache
          runHotUpdate(0)
          const fWarmup = yield* stepAndRender(1 / 60)
          const bufsBefore = stats.createdBuffers.size
          const bgsBefore = stats.bindGroupCreates

          // Timed 100-frame hot loop
          const frames = 100
          const t0 = performance.now()
          for (let f = 1; f <= frames; f++) {
            runHotUpdate(f)
          }
          const avgUpdateMs = (performance.now() - t0) / frames

          // Render after hot loop to verify zero WebGPU resource re-allocations
          const fEnd = yield* stepAndRender(1 / 60)
          const bufsAfter = stats.createdBuffers.size
          const bgsAfter = stats.bindGroupCreates

          const sameBuffers =
            tensor.batch.data === tensorDataRef &&
            experts.coreBatch.data === expertCoreRef &&
            experts.glowBatch.data === expertGlowRef &&
            experts.strokeBatch.data === expertStrokeRef &&
            attention.strokeBatch.data === attnStrokeRef &&
            ring.segmentBatch.data === ringSegRef &&
            ring.markerBatch.data === ringMarkerRef &&
            bars.batch.data === barDataRef &&
            bars.strokeBatch.data === barStrokeRef

          return {
            avgUpdateMs,
            sameBuffers,
            bufsBefore,
            bufsAfter,
            bgsBefore,
            bgsAfter,
            warmupDrawCalls: fWarmup.drawCalls,
            endDrawCalls: fEnd.drawCalls,
            anchorY: anchorOut[1]!,
            vramInScope: gpu.vramAllocatedBytes(),
            batchesInScope: world.activeBatchCount()
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(perf.sameBuffers).toBe(true)
    expect(perf.bufsAfter).toBe(perf.bufsBefore)
    expect(perf.bgsAfter).toBe(perf.bgsBefore)
    expect(perf.warmupDrawCalls).toBeLessThanOrEqual(8)
    expect(perf.endDrawCalls).toBeLessThanOrEqual(8)
    expect(perf.avgUpdateMs).toBeLessThan(2.0)
    expect(perf.anchorY).toBeGreaterThan(0)
    expect(perf.vramInScope).toBeGreaterThan(0)
    expect(perf.batchesInScope).toBeGreaterThan(0)
    expect(stats.destroyedBuffers.size).toBe(stats.createdBuffers.size)
    expect(stats.destroyedTextures.size).toBe(stats.createdTextures.size)
  })
})
