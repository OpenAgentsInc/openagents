/** @jsxImportSource @openagentsinc/effect-3d */
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  BrowserWebGpuLayer,
  ChamferBoxGeometry,
  DataConduit,
  DataPacketStream,
  GRID_ACCENT_CYAN,
  GRID_DEFAULTS,
  GRID_EXTENT,
  GRID_FOG_END,
  GRID_FOG_START,
  GRID_MAJOR_EVERY,
  GRID_MAJOR_LIGHT,
  GRID_MAJOR_SPACING,
  GRID_MINOR_LIGHT,
  GRID_MINOR_SPACING,
  GpuBackend,
  GridPlane,
  GridQuadGeometry,
  MAX_DATA_PACKETS,
  MAX_GRID_PULSE_RINGS,
  MONOLITH_FACE_SHADE,
  MonolithBox,
  NativeHeadlessGpuLayer,
  NodeGraph,
  OctahedronCapGeometry,
  PACKET_RECORD_FLOATS,
  PYLON_DRAINING_SEGMENTS,
  PYLON_PLINTH_HEIGHT,
  PYLON_RECEIPT_END_RADIUS,
  PYLON_RECEIPT_START_RADIUS,
  PlinthGeometry,
  PylonMesh,
  RingGeometry,
  STROKE_SEGMENT_FLOATS,
  VERTEX_FLOATS,
  World,
  buildConduitPath,
  buildPylonOccluderGeometry,
  computePylonBeamHeight,
  computePylonMachineTop,
  computeReceiptRingRadius,
  computeSparkLuminance,
  createDataPacketStream,
  decodePacketShape,
  encodePacketShape,
  evaluateGridFog,
  isGridMajorLine,
  mergeGeometryData,
  sampleConduitInto,
  sampleConduitPoint,
  sampleConduitTangent,
  stepAndRender,
  type BrowserCanvasLike,
  type DataConduitHandle,
  type GeometryData,
  type GridPlaneController,
  type MonolithHandle,
  type NodeGraphHandle,
  type PylonArchetype,
  type PylonHandle,
  type WebGpuNavigatorLike
} from "./index.ts"

const validateGeometryData = (g: GeometryData, checkClosedOutward = false): void => {
  expect(g.vertices.length).toBeGreaterThan(0)
  expect(g.vertices.length % VERTEX_FLOATS).toBe(0)
  expect(g.indices.length).toBeGreaterThan(0)
  expect(g.indices.length % 3).toBe(0)

  const vCount = g.vertices.length / VERTEX_FLOATS
  let cx = 0
  let cy = 0
  let cz = 0
  for (let i = 0; i < vCount; i++) {
    const o = i * VERTEX_FLOATS
    const px = g.vertices[o + 0]!
    const py = g.vertices[o + 1]!
    const pz = g.vertices[o + 2]!
    const nx = g.vertices[o + 3]!
    const ny = g.vertices[o + 4]!
    const nz = g.vertices[o + 5]!
    expect(Number.isFinite(px)).toBe(true)
    expect(Number.isFinite(py)).toBe(true)
    expect(Number.isFinite(pz)).toBe(true)
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4)
    cx += px
    cy += py
    cz += pz
  }
  cx /= vCount
  cy /= vCount
  cz /= vCount

  for (let i = 0; i < g.indices.length; i += 3) {
    const ia = g.indices[i + 0]!
    const ib = g.indices[i + 1]!
    const ic = g.indices[i + 2]!
    expect(ia).toBeLessThan(vCount)
    expect(ib).toBeLessThan(vCount)
    expect(ic).toBeLessThan(vCount)

    if (checkClosedOutward) {
      const ao = ia * VERTEX_FLOATS
      const bo = ib * VERTEX_FLOATS
      const co = ic * VERTEX_FLOATS
      const ax = g.vertices[ao + 0]!, ay = g.vertices[ao + 1]!, az = g.vertices[ao + 2]!
      const bx = g.vertices[bo + 0]!, by = g.vertices[bo + 1]!, bz = g.vertices[bo + 2]!
      const cxp = g.vertices[co + 0]!, cyp = g.vertices[co + 1]!, czp = g.vertices[co + 2]!
      const mx = (ax + bx + cxp) / 3 - cx
      const my = (ay + by + cyp) / 3 - cy
      const mz = (az + bz + czp) / 3 - cz
      // Verify geometric triangle winding cross-product points outward from solid center
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az
      const e2x = cxp - ax, e2y = cyp - ay, e2z = czp - az
      const fnx = e1y * e2z - e1z * e2y
      const fny = e1z * e2x - e1x * e2z
      const fnz = e1x * e2y - e1y * e2x
      const dotOut = mx * fnx + my * fny + mz * fnz
      expect(dotOut).toBeGreaterThan(-1e-6)
    }
  }
}

interface MockWebGpuMetrics {
  readonly passLabels: Array<string>
  readonly sceneDrawCalls: Array<{ readonly pass: string; readonly kind: "draw" | "drawIndexed"; readonly instances: number }>
  readonly createdBuffers: Set<string>
  readonly destroyedBuffers: Set<string>
  readonly createdTextures: Set<string>
  readonly destroyedTextures: Set<string>
  devicesDestroyed: number
}

const createMockWebGpu = (): {
  readonly gpu: WebGpuNavigatorLike
  readonly canvas: BrowserCanvasLike
  readonly metrics: MockWebGpuMetrics
} => {
  const metrics: MockWebGpuMetrics = {
    passLabels: [],
    sceneDrawCalls: [],
    createdBuffers: new Set(),
    destroyedBuffers: new Set(),
    createdTextures: new Set(),
    destroyedTextures: new Set(),
    devicesDestroyed: 0
  }
  let bufSeq = 0
  let texSeq = 0

  const gpu: WebGpuNavigatorLike = {
    getPreferredCanvasFormat: () => "bgra8unorm",
    requestAdapter: async () => ({
      requestDevice: async () => ({
        queue: {
          writeBuffer: () => {},
          writeTexture: () => {},
          submit: () => {}
        },
        createBuffer: (desc) => {
          const key = `${desc.label ?? "buf"}#${bufSeq++}`
          metrics.createdBuffers.add(key)
          return {
            destroy: () => {
              metrics.destroyedBuffers.add(key)
            },
            mapAsync: async () => {},
            getMappedRange: () => new Uint32Array([0]).buffer,
            unmap: () => {}
          }
        },
        createTexture: (desc) => {
          const key = `${desc.label ?? "tex"}#${texSeq++}`
          metrics.createdTextures.add(key)
          return {
            createView: () => ({}),
            destroy: () => {
              metrics.destroyedTextures.add(key)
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
        createBindGroup: () => ({}),
        createCommandEncoder: () => ({
          beginRenderPass: (desc) => {
            const label = (desc as { readonly label?: string } | undefined)?.label ?? "pass"
            metrics.passLabels.push(label)
            const isScenePass =
              label.includes("pass1") || label.includes("pass2")
            return {
              setPipeline: () => {},
              setBindGroup: () => {},
              setVertexBuffer: () => {},
              setIndexBuffer: () => {},
              draw: (_vertexCount, instanceCount = 1) => {
                if (isScenePass) {
                  metrics.sceneDrawCalls.push({ pass: label, kind: "draw", instances: instanceCount })
                }
              },
              drawIndexed: (_indexCount, instanceCount = 1) => {
                if (isScenePass) {
                  metrics.sceneDrawCalls.push({ pass: label, kind: "drawIndexed", instances: instanceCount })
                }
              },
              end: () => {}
            }
          },
          copyTextureToBuffer: () => {},
          finish: () => ({})
        }),
        destroy: () => {
          metrics.devicesDestroyed += 1
        }
      })
    })
  }

  const canvas: BrowserCanvasLike = {
    width: 320,
    height: 240,
    getContext: (kind) =>
      kind === "webgpu"
        ? {
            configure: () => {},
            getCurrentTexture: () => ({
              createView: () => ({})
            })
          }
        : null
  }

  return { gpu, canvas, metrics }
}

const countNonBlackPixels = (rgba: Uint8ClampedArray): number => {
  let lit = 0
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i]! + rgba[i + 1]! + rgba[i + 2]! > 18) lit++
  }
  return lit
}

describe("@openagentsinc/effect-3d — Grid, Monolith, Pylons & NodeGraph (#14211)", () => {
  it("builds valid outward-wound procedural geometries compatible with GpuBackend.uploadGeometry", async () => {
    const plinth = PlinthGeometry.create()
    const cap = OctahedronCapGeometry.create()
    const ringFlat = RingGeometry.create({ innerRadius: 0.45, outerRadius: 0.6, segments: 24 })
    const ringExtruded = RingGeometry.create({
      innerRadius: 0.45,
      outerRadius: 0.6,
      segments: 16,
      height: 0.08
    })
    const chamferBox = ChamferBoxGeometry.create({ width: 1.4, height: 2.0, depth: 1.2, chamfer: 0.2 })
    const plainChamfer = ChamferBoxGeometry.create({ width: 1, height: 1, depth: 1, chamfer: 0 })
    const gridQuad = GridQuadGeometry.create({ extent: 264, segments: 4 })
    const merged = mergeGeometryData("MergedTest", [
      { geometry: plinth },
      { geometry: cap, offset: [0, 0.95, 0] }
    ])

    validateGeometryData(plinth, true)
    validateGeometryData(cap, true)
    validateGeometryData(ringFlat, false)
    validateGeometryData(ringExtruded, false)
    validateGeometryData(chamferBox, true)
    validateGeometryData(plainChamfer, true)
    validateGeometryData(gridQuad, false)
    validateGeometryData(merged, false)

    expect(plinth.indices.length).toBe(36)
    expect(cap.indices.length).toBe(24) // 4 sides * 2 tris * 3 indices
    expect(ringFlat.indices.length).toBe(24 * 6)
    expect(ringExtruded.indices.length).toBe(16 * 4 * 6)
    // ChamferBox: 8-gon top (6 tris) + 8-gon bottom (6 tris) + 8 side quads (16 tris) = 28 tris = 84 indices
    expect(chamferBox.indices.length).toBe(84)
    expect(gridQuad.indices.length).toBe(4 * 4 * 6)

    // Verify upload & deterministic Scope disposal
    const AppLayer = Layer.mergeAll(
      World.layer(),
      NativeHeadlessGpuLayer({ width: 64, height: 64 })
    )
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const gpu = yield* GpuBackend
        const inScope = yield* Effect.scoped(
          Effect.gen(function* () {
            const handles = yield* Effect.all([
              gpu.uploadGeometry(plinth),
              gpu.uploadGeometry(cap),
              gpu.uploadGeometry(ringFlat),
              gpu.uploadGeometry(chamferBox),
              gpu.uploadGeometry(gridQuad)
            ])
            return {
              count: handles.length,
              live: gpu.liveResourceCount(),
              vram: gpu.vramAllocatedBytes()
            }
          })
        )
        return {
          inScope,
          liveAfter: gpu.liveResourceCount(),
          vramAfter: gpu.vramAllocatedBytes()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    expect(outcome.inScope.count).toBe(5)
    expect(outcome.inScope.live).toBe(5)
    expect(outcome.inScope.vram).toBeGreaterThan(0)
    expect(outcome.liveAfter).toBe(0)
    expect(outcome.vramAfter).toBe(0)
  })

  it("enforces exact metaverse/worlds/grid.coax defaults and animates up to 16 floor pulseRings cleanly", async () => {
    expect(GRID_MINOR_SPACING).toBe(4)
    expect(GRID_MAJOR_EVERY).toBe(6)
    expect(GRID_MAJOR_SPACING).toBe(24)
    expect(GRID_MINOR_LIGHT).toBeCloseTo(0.24, 5)
    expect(GRID_MAJOR_LIGHT).toBeCloseTo(0.55, 5)
    expect(GRID_FOG_START).toBe(6)
    expect(GRID_FOG_END).toBe(110)
    expect(GRID_EXTENT).toBe(264)
    expect(MAX_GRID_PULSE_RINGS).toBe(16)
    expect(GRID_DEFAULTS.majorSpacing).toBe(24)

    expect(isGridMajorLine(3)).toBe(true)
    expect(isGridMajorLine(9)).toBe(true)
    expect(isGridMajorLine(-3)).toBe(true)
    expect(isGridMajorLine(0)).toBe(false)
    expect(evaluateGridFog(4)).toBeCloseTo(1, 5)
    expect(evaluateGridFog(120)).toBeCloseTo(0, 5)
    expect(evaluateGridFog(58)).toBeCloseTo(0.5, 2)

    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      NativeHeadlessGpuLayer({ width: 96, height: 72 })
    )

    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend
        const inScope = yield* Effect.scoped(
          Effect.gen(function* () {
            let ctrl: GridPlaneController | null = null
            yield* (
              <scene clearColor={[0, 0, 0, 1]}>
                <camera position={[0, 4, 8]} target={[0, 0, 0]} />
                <grid-plane
                  ref={(c) => {
                    ctrl = c
                  }}
                />
              </scene>
            )
            const grid = ctrl!
            const defaults = grid.getState()

            // Trigger 20 rings -> capped cleanly at 16 (overflow & custom color handled cleanly)
            for (let i = 0; i < 20; i++) {
              grid.triggerPulseRing(
                i * 0.5,
                -i * 0.25,
                i % 3 === 0 ? [0.94, 0.94, 0.94, 1] : GRID_ACCENT_CYAN,
                { startRadius: 0.5, endRadius: 1.8, durationSec: 1.0, initialAlpha: 0.9 }
              )
            }
            const activeAtStart = grid.getActivePulseRings()
            const r0 = activeAtStart[0]!.radius
            const a0 = activeAtStart[0]!.alpha

            // Advance 0.4s -> radius increases smoothly and alpha decays smoothly
            yield* stepAndRender(0.4)
            const activeMid = grid.getActivePulseRings()
            const rMid = activeMid[0]!.radius
            const aMid = activeMid[0]!.alpha

            // Advance 0.7s -> all 1.0s rings expire cleanly
            yield* stepAndRender(0.7)
            const activeAfterExpiry = grid.getActivePulseRings()

            return {
              defaults,
              startCount: activeAtStart.length,
              r0,
              a0,
              rMid,
              aMid,
              expiredCount: activeAfterExpiry.length
            }
          })
        )
        return {
          ...inScope,
          batchesAfter: world.activeBatchCount(),
          systemsAfter: world.activeSystemCount(),
          vramAfter: gpu.vramAllocatedBytes()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    expect(res.defaults.minorSpacing).toBe(4)
    expect(res.defaults.majorEvery).toBe(6)
    expect(res.defaults.minorLight).toBeCloseTo(0.24, 5)
    expect(res.defaults.majorLight).toBeCloseTo(0.55, 5)
    expect(res.defaults.fogStart).toBe(6)
    expect(res.defaults.fogEnd).toBe(110)
    expect(res.defaults.extent).toBe(264)

    expect(res.startCount).toBe(16)
    expect(res.r0).toBeCloseTo(0.5, 4)
    expect(res.rMid).toBeGreaterThan(res.r0 + 0.5)
    expect(res.rMid).toBeLessThan(1.8)
    expect(res.aMid).toBeLessThan(res.a0)
    expect(res.aMid).toBeGreaterThan(0)
    expect(res.expiredCount).toBe(0)

    expect(res.batchesAfter).toBe(0)
    expect(res.systemsAfter).toBe(0)
    expect(res.vramAfter).toBe(0)
  })

  it("renders MonolithBox with FACE_SHADE=0.008 dark core, 12/24 SDF edges, interiorFill gauge, and highlight", async () => {
    expect(MONOLITH_FACE_SHADE).toBeCloseTo(0.008, 6)

    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      NativeHeadlessGpuLayer({ width: 96, height: 72 })
    )

    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend

        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            let boxMonolith: MonolithHandle | null = null
            let chamferMonolith: MonolithHandle | null = null

            yield* (
              <scene clearColor={[0, 0, 0, 1]}>
                <camera position={[0, 2.2, 5.4]} target={[0, 0.8, 0]} />
                <monolith
                  position={[-1.2, 0.9, 0]}
                  size={[1.2, 1.8, 1.2]}
                  ref={(h) => {
                    boxMonolith = h
                  }}
                />
                <monolith
                  position={[1.2, 0.9, 0]}
                  size={[1.2, 1.8, 1.2]}
                  cutCorners
                  interiorFill={0.6}
                  ref={(h) => {
                    chamferMonolith = h
                  }}
                />
              </scene>
            )

            const box = boxMonolith!
            const chamfer = chamferMonolith!

            const boxEdgesBase = box.strokeBatch.count()
            const chamferEdgesWithFill = chamfer.strokeBatch.count()

            box.setEdgeLight(1.4)
            box.setInteriorFill(0.75)
            const boxEdgesWithFill = box.strokeBatch.count()

            box.setHighlighted(true)
            const highlightedEdgeLight = box.strokeBatch.data[12]!
            const highlightedR = box.strokeBatch.data[8]!
            const highlightedG = box.strokeBatch.data[9]!

            chamfer.setInteriorFill(undefined)
            const chamferEdgesNoFill = chamfer.strokeBatch.count()

            yield* stepAndRender(1 / 60)
            const pixels = yield* gpu.readbackRgba()

            return {
              boxEntityId: box.entityId,
              chamferEntityId: chamfer.entityId,
              boxEdgesBase,
              boxEdgesWithFill,
              chamferEdgesNoFill,
              chamferEdgesWithFill,
              highlightedEdgeLight,
              highlightedR,
              highlightedG,
              litPixels: countNonBlackPixels(pixels)
            }
          })
        )

        return {
          ...inside,
          entitiesAfter: world.activeEntityCount(),
          batchesAfter: world.activeBatchCount(),
          liveAfter: gpu.liveResourceCount(),
          vramAfter: gpu.vramAllocatedBytes()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    expect(res.boxEdgesBase).toBe(12)
    expect(res.boxEdgesWithFill).toBe(12 + 4 + 4) // 12 cage + 4 waterline + 4 risers
    expect(res.chamferEdgesNoFill).toBe(24) // 8 bottom + 8 top + 8 verticals
    expect(res.chamferEdgesWithFill).toBe(24 + 8 + 4) // 24 cage + 8 waterline + 4 risers
    expect(res.highlightedEdgeLight).toBeGreaterThanOrEqual(1.35)
    expect(res.highlightedR).toBeCloseTo(GRID_ACCENT_CYAN[0], 3)
    expect(res.highlightedG).toBeCloseTo(GRID_ACCENT_CYAN[1], 3)
    expect(res.litPixels).toBeGreaterThan(80)

    expect(res.entitiesAfter).toBe(0)
    expect(res.batchesAfter).toBe(0)
    expect(res.liveAfter).toBe(0)
    expect(res.vramAfter).toBe(0)
  })

  it("enforces exact Pylon beam math, all 5 hardware archetypes, fan spin, sparks, plinth rings & receipt rings", async () => {
    expect(PYLON_PLINTH_HEIGHT).toBeCloseTo(0.12, 5)
    expect(PYLON_DRAINING_SEGMENTS).toBe(5)
    expect(PYLON_RECEIPT_START_RADIUS).toBeCloseTo(0.5, 5)
    expect(PYLON_RECEIPT_END_RADIUS).toBeCloseTo(1.8, 5)

    // Exact machine top heights (`newland.coax:878-882` + cloud/subagent)
    expect(computePylonMachineTop("unified")).toBeCloseTo(1.22, 5)
    expect(computePylonMachineTop("gpu")).toBeCloseTo(0.86, 5)
    expect(computePylonMachineTop("cpu")).toBeCloseTo(0.62, 5)
    expect(computePylonMachineTop("cloud")).toBeCloseTo(1.56, 5)
    expect(computePylonMachineTop("subagent")).toBeCloseTo(0.78, 5)

    // Exact load beam height formula
    expect(computePylonBeamHeight("offline", 0.9)).toBe(0)
    expect(computePylonBeamHeight("stale", 0.9)).toBe(0)
    expect(computePylonBeamHeight("online", 0)).toBeCloseTo(0.55, 5)
    expect(computePylonBeamHeight("online", 0.5)).toBeCloseTo(0.55, 5)
    expect(computePylonBeamHeight("busy", 0)).toBeCloseTo(1.0, 5)
    expect(computePylonBeamHeight("busy", 0.5)).toBeCloseTo(2.3, 5)
    expect(computePylonBeamHeight("busy", 1.0)).toBeCloseTo(3.6, 5)
    expect(computePylonBeamHeight("busy", -0.4)).toBeCloseTo(1.0, 5)
    expect(computePylonBeamHeight("busy", 3.0)).toBeCloseTo(3.6, 5)
    expect(computePylonBeamHeight("draining", 0.5)).toBeCloseTo(2.3, 5)
    expect(computePylonBeamHeight("draining", 0)).toBeCloseTo(0.55, 5)

    // Climbing spark sin(f * PI) luminance envelope & receipt radius
    expect(computeSparkLuminance(0)).toBeCloseTo(0, 5)
    expect(computeSparkLuminance(0.5)).toBeCloseTo(1, 5)
    expect(computeSparkLuminance(1)).toBeCloseTo(0, 5)
    expect(computeReceiptRingRadius(0)).toBeCloseTo(0.5, 5)
    expect(computeReceiptRingRadius(0.5)).toBeCloseTo(1.15, 5)
    expect(computeReceiptRingRadius(1)).toBeCloseTo(1.8, 5)

    const archetypes: ReadonlyArray<PylonArchetype> = [
      "unified",
      "gpu",
      "cpu",
      "cloud",
      "subagent"
    ]
    for (const arch of archetypes) {
      validateGeometryData(buildPylonOccluderGeometry(arch), false)
    }

    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      NativeHeadlessGpuLayer({ width: 128, height: 96 })
    )

    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend

        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            const handles: Record<PylonArchetype, PylonHandle> = {} as Record<
              PylonArchetype,
              PylonHandle
            >

            yield* (
              <scene clearColor={[0, 0, 0, 1]}>
                <camera position={[0, 3.2, 8.2]} target={[0, 1.0, 0]} />
                {archetypes.map((arch, idx) => (
                  <pylon
                    archetype={arch}
                    position={[(idx - 2) * 2.1, 0, 0]}
                    status="busy"
                    load={0.75}
                    sparkRate={2.0}
                    plinthRings={[
                      { fraction: 0.72, label: "weights", highlight: true },
                      { fraction: 0.4, label: "kv" }
                    ]}
                    autoAnimate={false}
                    ref={(h) => {
                      handles[arch] = h
                    }}
                  />
                ))}
              </scene>
            )

            // Verify GPU fan spin scales proportionally with load
            const gpuPylon = handles.gpu
            gpuPylon.setLoad(0.2)
            gpuPylon.stepAnimation(0.1, 0.1)
            const lowLoadFanDelta = gpuPylon.getFanAngle()
            gpuPylon.setLoad(0.95)
            gpuPylon.stepAnimation(0.1, 0.2)
            const highLoadFanDelta = gpuPylon.getFanAngle() - lowLoadFanDelta

            // Verify offline stops fan and drops beam height to 0
            gpuPylon.setStatus("offline")
            const offlineBeam = gpuPylon.getBeamHeight()
            const angleBeforeOffline = gpuPylon.getFanAngle()
            gpuPylon.stepAnimation(0.2, 0.4)
            const angleAfterOffline = gpuPylon.getFanAngle()

            // Verify draining emits 5 fading-up vertical beam segments
            const unified = handles.unified
            unified.setPlinthRings([])
            unified.setStatus("offline")
            const baseUnifiedStrokes = unified.strokeBatch.count()
            unified.setStatus("draining")
            unified.setLoad(0.8)
            const drainingStrokes = unified.strokeBatch.count()
            // Inspect the 5 draining beam segments right after the chassis strokes
            const drainingLights: Array<number> = []
            for (let s = 0; s < PYLON_DRAINING_SEGMENTS; s++) {
              const segIdx = baseUnifiedStrokes + s
              drainingLights.push(unified.strokeBatch.data[segIdx * STROKE_SEGMENT_FLOATS + 12]!)
            }

            // Verify receipt ring expansion r = 0.5 -> 1.8 & expiry
            const cpu = handles.cpu
            cpu.triggerReceiptRing(GRID_ACCENT_CYAN, 1.0)
            const ringAt0 = cpu.getActiveReceiptRings()[0]!.radius
            cpu.stepAnimation(0.5, 0.5)
            const ringAtHalf = cpu.getActiveReceiptRings()[0]!.radius
            cpu.stepAnimation(0.6, 1.1)
            const ringsAfterDone = cpu.getActiveReceiptRings().length

            // Verify selection highlight & plinth ring update
            const cloud = handles.cloud
            cloud.setSelected(true)
            const cloudSelected = cloud.isSelected()
            cloud.setSparkRate(3.0)
            cloud.stepAnimation(0.05, 0.25)

            yield* stepAndRender(1 / 60)
            const pixels = yield* gpu.readbackRgba()

            return {
              strokeCounts: archetypes.map((a) => handles[a].strokeBatch.count()),
              lowLoadFanDelta,
              highLoadFanDelta,
              offlineBeam,
              angleBeforeOffline,
              angleAfterOffline,
              baseUnifiedStrokes,
              drainingStrokes,
              drainingLights,
              ringAt0,
              ringAtHalf,
              ringsAfterDone,
              cloudSelected,
              litPixels: countNonBlackPixels(pixels)
            }
          })
        )

        return {
          ...inside,
          entitiesAfter: world.activeEntityCount(),
          batchesAfter: world.activeBatchCount(),
          liveAfter: gpu.liveResourceCount(),
          vramAfter: gpu.vramAllocatedBytes()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    for (const c of res.strokeCounts) {
      expect(c).toBeGreaterThan(20)
    }
    expect(res.highLoadFanDelta).toBeGreaterThan(res.lowLoadFanDelta * 2)
    expect(res.offlineBeam).toBe(0)
    expect(res.angleAfterOffline).toBeCloseTo(res.angleBeforeOffline, 6)
    // Draining adds 5 dashed segments + 8 tip diamond segments = 13 segments over offline chassis
    expect(res.drainingStrokes - res.baseUnifiedStrokes).toBe(5 + 8)
    for (let k = 0; k < 4; k++) {
      expect(res.drainingLights[k]!).toBeGreaterThan(res.drainingLights[k + 1]!)
    }
    expect(res.ringAt0).toBeCloseTo(0.5, 4)
    expect(res.ringAtHalf).toBeCloseTo(1.15, 4)
    expect(res.ringsAfterDone).toBe(0)
    expect(res.cloudSelected).toBe(true)
    expect(res.litPixels).toBeGreaterThan(150)

    expect(res.entitiesAfter).toBe(0)
    expect(res.batchesAfter).toBe(0)
    expect(res.liveAfter).toBe(0)
    expect(res.vramAfter).toBe(0)
  })

  it("samples bezier/manhattan/ground conduits accurately and runs DataPacketStream ring wrap-around at 4096 capacity with zero hot allocations", async () => {
    expect(MAX_DATA_PACKETS).toBe(4096)
    expect(PACKET_RECORD_FLOATS).toBe(16)
    expect(decodePacketShape(encodePacketShape("diamond"))).toBe("diamond")
    expect(decodePacketShape(encodePacketShape("square"))).toBe("square")
    expect(decodePacketShape(encodePacketShape("chevron"))).toBe("chevron")

    // 1. Bézier path sampling
    const bez = buildConduitPath({
      from: [-4, 0.5, 0],
      to: [4, 0.5, 0],
      kind: "bezier",
      arcHeight: 2.0
    })
    const bezStart = sampleConduitPoint(bez, 0)
    const bezMid = sampleConduitPoint(bez, 0.5)
    const bezEnd = sampleConduitPoint(bez, 1)
    const bezTan = sampleConduitTangent(bez, 0.5)
    expect(bezStart[0]).toBeCloseTo(-4, 4)
    expect(bezEnd[0]).toBeCloseTo(4, 4)
    expect(bezMid[0]).toBeCloseTo(0, 4)
    expect(bezMid[1]).toBeGreaterThan(1.8) // Elevated cubic arc peak
    expect(Math.hypot(bezTan[0], bezTan[1], bezTan[2])).toBeCloseTo(1, 4)
    expect(bezTan[0]).toBeGreaterThan(0.95)

    // 2. Manhattan PCB orthogonal path sampling
    const man = buildConduitPath({
      from: [0, 0, 0],
      to: [4, 0, 3],
      kind: "manhattan",
      elevationY: 1.0
    })
    expect(sampleConduitPoint(man, 0)).toEqual([0, 0, 0])
    expect(sampleConduitPoint(man, 1)).toEqual([4, 0, 3])
    const scratch = new Float32Array(6)
    for (let i = 1; i < 10; i++) {
      sampleConduitInto(man, i / 10, scratch, 0)
      // Every Manhattan leg tangent is strictly axis-aligned (only 1 non-zero component)
      const nonZeroAxes =
        (Math.abs(scratch[3]!) > 0.1 ? 1 : 0) +
        (Math.abs(scratch[4]!) > 0.1 ? 1 : 0) +
        (Math.abs(scratch[5]!) > 0.1 ? 1 : 0)
      expect(nonZeroAxes).toBe(1)
    }

    // 3. Ground road hugging groundY
    const gnd = buildConduitPath({
      from: [-3, 0.5, -2],
      to: [3, 0.5, 2],
      kind: "ground",
      groundY: 0.02
    })
    const gndMid = sampleConduitPoint(gnd, 0.5)
    expect(gndMid[1]).toBeCloseTo(0.02, 4)
    expect(sampleConduitPoint(gnd, 0)[1]).toBeCloseTo(0.5, 4)
    expect(sampleConduitPoint(gnd, 1)[1]).toBeCloseTo(0.5, 4)

    // 4. DataPacketStream ring wrap-around + zero-GC update loop + NodeGraph + DataConduit states
    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      NativeHeadlessGpuLayer({ width: 96, height: 72 })
    )

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend

        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            const stream = yield* createDataPacketStream({
              capacity: 4096,
              autoAnimate: false
            })
            const p0 = stream.registerPath(bez)
            const p1 = stream.registerPath(man)
            const p2 = stream.registerPath(gnd)

            const shapes = ["diamond", "square", "chevron"] as const
            const initialBufferRef = stream.buffer
            const initialInstDataRef = stream.instancedBatch.data

            // Emit 5,000 packets into 4,096-slot ring buffer to prove clean ring wrap-around
            for (let i = 0; i < 5000; i++) {
              stream.emit({
                pathIndex: i % 3 === 0 ? p0 : i % 3 === 1 ? p1 : p2,
                shape: shapes[i % 3],
                initialT: (i % 100) / 100,
                speed: 0.4,
                size: 0.12,
                loop: true
              })
            }

            const wrappedHead = stream.writeHead()
            const totalEmitted = stream.totalEmitted()
            const activeAfterWrap = stream.step(1 / 60)

            // Verify hot-loop stepping mutates in place with stable backing TypedArrays
            for (let f = 0; f < 30; f++) {
              stream.step(1 / 60)
            }
            const bufferStable = stream.buffer === initialBufferRef
            const instDataStable = stream.instancedBatch.data === initialInstDataRef
            const slot0Shape = stream.getPacketShape(0)
            const slot1Shape = stream.getPacketShape(1)
            const slot2Shape = stream.getPacketShape(2)

            // Verify DataConduit & NodeGraph JSX intrinsics + state transitions
            let conduitRef: DataConduitHandle | null = null
            let graphRef: NodeGraphHandle | null = null

            yield* (
              <scene clearColor={[0, 0, 0, 1]}>
                <camera position={[0, 4.5, 9.0]} target={[0, 0.5, 0]} />
                <data-conduit
                  from={[-4, 0.4, 0]}
                  to={[4, 0.4, 0]}
                  pathKind="bezier"
                  state="active"
                  packetStream={stream}
                  ref={(c) => {
                    conduitRef = c
                  }}
                />
                <node-graph
                  position={[0, 0, -2]}
                  nodes={[
                    { id: "n1", position: [-3, 0.4, 0], state: "active", highlighted: true },
                    { id: "n2", position: [0, 0.4, 0], state: "idle" },
                    { id: "n3", position: [3, 0.4, 0], state: "error" }
                  ]}
                  edges={[
                    { id: "e1", from: "n1", to: "n2", pathKind: "manhattan", state: "congested", packetShape: "square" },
                    { id: "e2", from: "n2", to: "n3", pathKind: "ground", state: "error", packetShape: "chevron" }
                  ]}
                  ref={(g) => {
                    graphRef = g
                  }}
                />
              </scene>
            )

            const conduit = conduitRef!
            const graph = graphRef!

            conduit.setState("congested")
            const congestedState = conduit.getState()
            conduit.setState("error")
            const errorState = conduit.getState()
            const emittedSlot = graph.emitPacket("e1", { shape: "chevron" })
            graph.setNodeHighlighted("n2", true)
            graph.stepAnimation(0.1, 0.1)

            return {
              capacity: stream.capacity,
              wrappedHead,
              totalEmitted,
              activeAfterWrap,
              instCount: stream.instancedBatch.count(),
              bufferStable,
              instDataStable,
              slot0Shape,
              slot1Shape,
              slot2Shape,
              congestedState,
              errorState,
              emittedSlot,
              graphNodes: graph.getNodeCount(),
              graphEdges: graph.getEdgeCount(),
              graphPacketsActive: graph.packetStream.activeCount()
            }
          })
        )

        return {
          ...inside,
          entitiesAfter: world.activeEntityCount(),
          batchesAfter: world.activeBatchCount(),
          liveAfter: gpu.liveResourceCount(),
          vramAfter: gpu.vramAllocatedBytes()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    expect(outcome.capacity).toBe(4096)
    expect(outcome.totalEmitted).toBe(5000)
    expect(outcome.wrappedHead).toBe(5000 % 4096)
    expect(outcome.activeAfterWrap).toBe(4096)
    expect(outcome.instCount).toBe(4096)
    expect(outcome.bufferStable).toBe(true)
    expect(outcome.instDataStable).toBe(true)
    // Slot 0 was overwritten by packet index 4096 (4096 % 3 === 1 => "square")
    expect(outcome.slot0Shape).toBe("square")
    expect(outcome.slot1Shape).toBe("chevron")
    expect(outcome.slot2Shape).toBe("diamond")
    expect(outcome.congestedState).toBe("congested")
    expect(outcome.errorState).toBe("error")
    expect(outcome.emittedSlot).toBe(0)
    expect(outcome.graphNodes).toBe(3)
    expect(outcome.graphEdges).toBe(2)
    expect(outcome.graphPacketsActive).toBe(1)

    expect(outcome.entitiesAfter).toBe(0)
    expect(outcome.batchesAfter).toBe(0)
    expect(outcome.liveAfter).toBe(0)
    expect(outcome.vramAfter).toBe(0)
  })

  it("renders GridPlane, all 5 Pylon archetypes, MonolithBox, and DataConduit on WebGPU in <= 10 scene draw calls with 0B VRAM post-scope", async () => {
    const mock = createMockWebGpu()
    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      BrowserWebGpuLayer(mock.canvas, {
        width: 320,
        height: 240,
        gpu: mock.gpu,
        renderGraph: { quality: "low", bloom: { enabled: false }, hdrEnabled: false }
      })
    )

    let gpuRef: {
      readonly liveResourceCount: () => number
      readonly vramAllocatedBytes: () => number
    } | null = null

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend
        gpuRef = gpu

        const liveBaseline = gpu.liveResourceCount()
        const vramBaseline = gpu.vramAllocatedBytes()

        const inside = yield* Effect.scoped(
          Effect.gen(function* () {
            const sharedPackets = yield* DataPacketStream.create({
              capacity: 256,
              label: "scene-packets"
            })

            let gridCtrl: GridPlaneController | null = null
            const conduits: Array<DataConduitHandle> = []

            yield* (
              <scene clearColor={[0, 0, 0, 1]}>
                <camera position={[0, 4.2, 10.5]} target={[0, 0.9, 0]} fovYDegrees={46} />
                <grid-plane
                  ref={(g) => {
                    gridCtrl = g
                  }}
                />
                <monolith
                  position={[0, 1.0, -2.5]}
                  size={[1.6, 2.0, 1.2]}
                  cutCorners
                  interiorFill={0.68}
                />
                <pylon archetype="unified" position={[-4.5, 0, 0]} status="busy" load={0.85} />
                <pylon archetype="gpu" position={[-2.2, 0, 0.6]} status="busy" load={0.72} />
                <pylon archetype="cpu" position={[0.0, 0, 1.2]} status="online" load={0} />
                <pylon archetype="cloud" position={[2.2, 0, 0.6]} status="draining" load={0.5} />
                <pylon archetype="subagent" position={[4.5, 0, 0]} status="busy" load={0.4} />
                <data-conduit
                  from={[-4.5, 0.6, 0]}
                  to={[0, 1.0, -2.5]}
                  pathKind="bezier"
                  state="active"
                  packetStream={sharedPackets}
                  ref={(c) => {
                    conduits.push(c)
                  }}
                />
                <data-conduit
                  from={[0, 1.0, -2.5]}
                  to={[2.2, 0.6, 0.6]}
                  pathKind="manhattan"
                  state="congested"
                  packetStream={sharedPackets}
                  ref={(c) => {
                    conduits.push(c)
                  }}
                />
                <data-conduit
                  from={[2.2, 0.2, 0.6]}
                  to={[4.5, 0.2, 0]}
                  pathKind="ground"
                  state="active"
                  packetStream={sharedPackets}
                  ref={(c) => {
                    conduits.push(c)
                  }}
                />
              </scene>
            )

            gridCtrl!.triggerPulseRing(0, 0)
            for (const c of conduits) {
              c.emitPacket("diamond")
              c.emitPacket("square")
              c.emitPacket("chevron")
            }

            const frame = yield* stepAndRender(1 / 60)
            const timings = gpu.getFrameTimings()

            return {
              backend: frame.backend,
              drawCalls: timings.drawCalls,
              sceneDrawCalls: mock.metrics.sceneDrawCalls.length,
              strokeSegments: timings.strokeSegments,
              instanceCount: timings.instanceCount,
              vramInScope: gpu.vramAllocatedBytes(),
              liveInScope: gpu.liveResourceCount()
            }
          })
        )

        return {
          ...inside,
          liveBaseline,
          vramBaseline,
          entitiesAfter: world.activeEntityCount(),
          batchesAfter: world.activeBatchCount(),
          systemsAfter: world.activeSystemCount(),
          liveAfterScene: gpu.liveResourceCount(),
          vramAfterScene: gpu.vramAllocatedBytes()
        }
      }).pipe(Effect.provide(AppLayer))
    )

    expect(result.backend).toBe("webgpu")
    // 1 GridPlane + 1 Monolith + 5 Pylons + 1 shared DataPacketStream + 1 merged Pass 2 StrokeBatch = 9 <= 10!
    expect(result.sceneDrawCalls).toBeLessThanOrEqual(10)
    expect(result.drawCalls).toBeLessThanOrEqual(10)
    expect(result.strokeSegments).toBeGreaterThan(200)
    expect(result.instanceCount).toBe(9)
    expect(result.vramInScope).toBeGreaterThan(result.vramBaseline)
    expect(result.liveInScope).toBeGreaterThan(result.liveBaseline)

    // Deterministic inner Scene Scope disposal (zero leaked scene entities/batches/geometries)
    expect(result.entitiesAfter).toBe(0)
    expect(result.batchesAfter).toBe(0)
    expect(result.systemsAfter).toBe(0)
    expect(result.liveAfterScene).toBe(result.liveBaseline)
    expect(result.vramAfterScene).toBe(result.vramBaseline)

    // Deterministic full Layer Scope disposal: 0B VRAM, 0 live resources, 100% GPU buffers/textures destroyed
    expect(gpuRef!.liveResourceCount()).toBe(0)
    expect(gpuRef!.vramAllocatedBytes()).toBe(0)
    expect(mock.metrics.devicesDestroyed).toBe(1)
    for (const key of mock.metrics.createdBuffers) {
      expect(mock.metrics.destroyedBuffers.has(key)).toBe(true)
    }
    for (const key of mock.metrics.createdTextures) {
      expect(mock.metrics.destroyedTextures.has(key)).toBe(true)
    }
  })

  it("supports direct Effect blueprint composition for GridPlane, MonolithBox, PylonMesh, DataConduit, and NodeGraph", async () => {
    const AppLayer = Layer.mergeAll(
      World.layer({ clearColor: [0, 0, 0, 1] }),
      NativeHeadlessGpuLayer({ width: 64, height: 64 })
    )

    const summary = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const grid = yield* GridPlane({ minorSpacing: 4, majorEvery: 6 })
          const mono = yield* MonolithBox({ size: [1, 1.5, 1], cutCorners: true, interiorFill: 0.5 })
          const pylon = yield* PylonMesh({ archetype: "unified", status: "busy", load: 0.5 })
          const conduit = yield* DataConduit({
            from: [-2, 0.5, 0],
            to: [2, 0.5, 0],
            pathKind: "bezier",
            state: "active"
          })
          const graph = yield* NodeGraph({
            nodes: [
              { id: "a", position: [-1, 0, 0] },
              { id: "b", position: [1, 0, 0] }
            ],
            edges: [{ from: "a", to: "b", pathKind: "ground" }]
          })
          yield* stepAndRender(1 / 60)
          return {
            gridExtent: grid.getState().extent,
            monoId: mono.entityId,
            pylonBeam: pylon.getBeamHeight(),
            conduitKind: conduit.pathKind,
            graphNodes: graph.getNodeCount()
          }
        })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(summary.gridExtent).toBe(264)
    expect(summary.monoId).toBeGreaterThanOrEqual(0)
    expect(summary.pylonBeam).toBeCloseTo(2.3, 5)
    expect(summary.conduitKind).toBe("bezier")
    expect(summary.graphNodes).toBe(2)
  })
})
