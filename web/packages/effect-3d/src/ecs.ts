import { Context, Effect, Layer, Scope } from "effect"
import {
  mat4ComposeEulerTRS,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  vec3Normalize,
  type RgbaTuple,
  type Vec3Tuple
} from "./math.ts"
import {
  HUD_QUAD_FLOATS,
  INSTANCE_STRIDE_FLOATS,
  MAX_HUD_QUADS,
  packHudQuad,
  type HudQuadInput
} from "./render-graph.ts"
import {
  MAX_STROKE_SEGMENTS,
  StrokeBufferWriter,
  type DirtySegmentRange,
  type StrokeBatch,
  type StrokeMode,
  type StrokeSegmentInput,
  type StrokeSpace
} from "./stroke.ts"

export type EntityId = number

export interface TransformInit {
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
}

export interface MeshComponent {
  readonly geometryHandleId: number
  readonly shaderHandleId: number
  readonly tint: RgbaTuple
}

export interface CameraSpec {
  readonly fovYDegrees?: number | undefined
  readonly near?: number | undefined
  readonly far?: number | undefined
  readonly target?: Vec3Tuple | undefined
  readonly position?: Vec3Tuple | undefined
}

export interface FrameState {
  readonly frame: number
  readonly dt: number
  readonly elapsed: number
}

export type FrameCallback = (state: FrameState) => void

export interface EntityHandle {
  readonly id: EntityId
  readonly setPosition: (x: number, y: number, z: number) => void
  readonly setRotation: (rx: number, ry: number, rz: number) => void
  readonly rotateBy: (drx: number, dry: number, drz: number) => void
  readonly setScale: (sx: number, sy: number, sz: number) => void
  readonly setTint: (r: number, g: number, b: number, a?: number) => void
  readonly getPosition: () => Vec3Tuple
  readonly getRotation: () => Vec3Tuple
}

export interface DrawPacket {
  readonly entityId: EntityId
  readonly geometryHandleId: number
  readonly shaderHandleId: number
  readonly matrixOffset: number
  readonly tintOffset: number
}

// ---- Zero-Alloc InstancedBatch SoA Storage ----

export interface DirtyFloatRange {
  readonly offsetFloats: number
  readonly floatCount: number
}

export interface InstancedBatchInit {
  readonly label: string
  readonly geometryHandleId: number
  readonly capacity: number
  readonly strideFloats?: number | undefined
  readonly gpuBufferHandleId?: number | undefined
  readonly visible?: boolean | undefined
}

export interface InstancedBatch {
  readonly id: number
  readonly label: string
  readonly geometryHandleId: number
  readonly capacity: number
  readonly strideFloats: number
  readonly gpuBufferHandleId?: number | undefined
  readonly data: Float32Array
  readonly count: () => number
  readonly setCount: (count: number) => void
  readonly isVisible: () => boolean
  readonly setVisible: (visible: boolean) => void
  readonly setInstanceTransform: (
    index: number,
    px: number,
    py: number,
    pz: number,
    rx?: number,
    ry?: number,
    rz?: number,
    sx?: number,
    sy?: number,
    sz?: number
  ) => void
  readonly setInstanceMatrix: (index: number, matrix: Float32Array, matrixOffset?: number) => void
  readonly setInstanceColor: (
    index: number,
    r: number,
    g: number,
    b: number,
    a?: number,
    intensity?: number
  ) => void
  readonly setInstanceState: (
    index: number,
    intensity: number,
    stateFlags: number,
    entityId?: EntityId
  ) => void
  readonly writeRange: (src: Float32Array, offsetFloats?: number) => void
  readonly markDirty: (offsetFloats?: number, floatCount?: number) => void
  readonly consumeDirty: () => DirtyFloatRange | null
}

// ---- Zero-Alloc StrokeBatch Init ----

export interface StrokeBatchInit {
  readonly label: string
  readonly maxSegments?: number | undefined
  readonly space?: StrokeSpace | undefined
  readonly entityId?: EntityId | undefined
  readonly modelMatrix?: Float32Array | undefined
  readonly gpuBufferHandleId?: number | undefined
  readonly visible?: boolean | undefined
}

// ---- Zero-Alloc HudDrawList Storage ----

export interface HudDrawListInit {
  readonly label?: string | undefined
  readonly maxQuads?: number | undefined
  readonly maxStrokes?: number | undefined
  readonly zIndex?: number | undefined
  readonly visible?: boolean | undefined
}

export interface HudDrawList {
  readonly id: number
  readonly label: string
  readonly zIndex: number
  readonly maxQuads: number
  readonly maxStrokes: number
  readonly quadData: Float32Array
  readonly strokeWriter: StrokeBufferWriter
  readonly quadCount: () => number
  readonly strokeCount: () => number
  readonly quadSlice: () => Float32Array
  readonly strokeSlice: () => Float32Array
  readonly isVisible: () => boolean
  readonly setVisible: (visible: boolean) => void
  readonly clear: () => void
  readonly pushQuad: (quad: HudQuadInput) => boolean
  readonly pushRect: (x: number, y: number, width: number, height: number, rgba: RgbaTuple) => boolean
  readonly pushCutRect: (
    x: number,
    y: number,
    width: number,
    height: number,
    cutPx: number,
    rgba: RgbaTuple
  ) => boolean
  readonly pushRoundedRect: (
    x: number,
    y: number,
    width: number,
    height: number,
    radiusPx: number,
    rgba: RgbaTuple
  ) => boolean
  readonly pushGlyphQuad: (
    x: number,
    y: number,
    width: number,
    height: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    rgba: RgbaTuple,
    msdfPxRange?: number
  ) => boolean
  readonly pushStroke: (segment: StrokeSegmentInput) => boolean
  readonly pushStroke2d: (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    rgba: RgbaTuple,
    corePx?: number,
    glowPx?: number,
    lightA?: number,
    lightB?: number,
    mode?: StrokeMode,
    pulsePhase?: number,
    dashPeriodPx?: number,
    featherPx?: number
  ) => boolean
}

// ---- Procedural GridPlane & CustomPass RenderGraph Hooks ----

export interface GridPulseRing {
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly alpha: number
}

export interface GridPlaneState {
  readonly enabled: boolean
  readonly yOffset: number
  readonly minorSpacing: number
  readonly majorEvery: number
  readonly minorLight: number
  readonly majorLight: number
  readonly fogStart: number
  readonly fogEnd: number
  readonly extent: number
  readonly color: RgbaTuple
  readonly faceShade: number
  readonly pulseRings: ReadonlyArray<GridPulseRing>
}

export interface GridPlanePatch {
  readonly enabled?: boolean | undefined
  readonly yOffset?: number | undefined
  readonly minorSpacing?: number | undefined
  readonly majorEvery?: number | undefined
  readonly minorLight?: number | undefined
  readonly majorLight?: number | undefined
  readonly fogStart?: number | undefined
  readonly fogEnd?: number | undefined
  readonly extent?: number | undefined
  readonly color?: RgbaTuple | undefined
  readonly faceShade?: number | undefined
  readonly pulseRings?: ReadonlyArray<GridPulseRing> | undefined
}

export interface GridPlaneHandle {
  readonly getState: () => GridPlaneState
  readonly update: (patch: GridPlanePatch) => void
  readonly setPulseRings: (rings: ReadonlyArray<GridPulseRing>) => void
}

export const DEFAULT_GRID_PLANE_STATE: GridPlaneState = {
  enabled: true,
  yOffset: 0,
  minorSpacing: 4.0,
  majorEvery: 6,
  minorLight: 0.24,
  majorLight: 0.55,
  fogStart: 6.0,
  fogEnd: 110.0,
  extent: 264.0,
  color: [0.94, 0.94, 0.94, 1.0],
  faceShade: 0.0,
  pulseRings: []
}

export const resolveGridPlaneState = (
  patch?: GridPlanePatch,
  base: GridPlaneState = DEFAULT_GRID_PLANE_STATE
): GridPlaneState => {
  if (!patch) return base
  return {
    enabled: patch.enabled ?? base.enabled,
    yOffset: patch.yOffset ?? base.yOffset,
    minorSpacing: Math.max(0.05, patch.minorSpacing ?? base.minorSpacing),
    majorEvery: Math.max(1, Math.floor(patch.majorEvery ?? base.majorEvery)),
    minorLight: Math.max(0, patch.minorLight ?? base.minorLight),
    majorLight: Math.max(0, patch.majorLight ?? base.majorLight),
    fogStart: Math.max(0, patch.fogStart ?? base.fogStart),
    fogEnd: Math.max(1, patch.fogEnd ?? base.fogEnd),
    extent: Math.max(1, patch.extent ?? base.extent),
    color: patch.color ?? base.color,
    faceShade: Math.max(0, patch.faceShade ?? base.faceShade),
    pulseRings: patch.pulseRings ?? base.pulseRings
  }
}

export type CustomPassStage = "opaque" | "stroke" | "hud" | "pick"

export interface CustomPassContext {
  readonly stage: CustomPassStage
  readonly backend: "webgpu" | "canvas2d" | "software" | "native-wgpu"
  readonly width: number
  readonly height: number
  readonly snapshot: SceneSnapshot
  readonly passEncoder?: unknown | undefined
  readonly device?: unknown | undefined
}

export type CustomPassCallback = (ctx: CustomPassContext) => void

export interface RegisteredCustomPass {
  readonly id: number
  readonly stage: CustomPassStage
  readonly callback: CustomPassCallback
}

export interface SceneSnapshot {
  readonly frame: number
  readonly elapsed: number
  readonly clearColor: RgbaTuple
  readonly ambientIntensity: number
  readonly lightDirection: Vec3Tuple
  readonly lightColor: RgbaTuple
  readonly viewProjMatrix: Float32Array
  readonly viewMatrix: Float32Array
  readonly projMatrix: Float32Array
  readonly cameraEye: Vec3Tuple
  readonly cameraTarget: Vec3Tuple
  readonly cameraNear: number
  readonly cameraFar: number
  readonly worldMatrices: Float32Array
  readonly tints: Float32Array
  readonly drawPackets: ReadonlyArray<DrawPacket>
  readonly instancedBatches: ReadonlyArray<InstancedBatch>
  readonly strokeBatches: ReadonlyArray<StrokeBatch>
  readonly hudDrawLists: ReadonlyArray<HudDrawList>
  readonly gridPlane: GridPlaneState | null
  readonly customPasses: ReadonlyArray<RegisteredCustomPass>
}

export interface WorldConfig {
  readonly maxEntities?: number | undefined
  readonly clearColor?: RgbaTuple | undefined
}

export interface WorldService {
  readonly capacity: number
  readonly activeEntityCount: () => number
  readonly activeSystemCount: () => number
  readonly activeBatchCount: () => number
  readonly setClearColor: (color: RgbaTuple) => Effect.Effect<void>
  readonly setAmbientLight: (intensity: number) => Effect.Effect<void>
  readonly setDirectionalLight: (opts: {
    readonly direction: Vec3Tuple
    readonly color?: RgbaTuple | undefined
    readonly intensity?: number | undefined
  }) => Effect.Effect<void>
  readonly spawnScoped: (opts?: {
    readonly transform?: TransformInit | undefined
    readonly mesh?: MeshComponent | undefined
    readonly camera?: CameraSpec | undefined
  }) => Effect.Effect<EntityHandle, never, Scope.Scope>
  readonly updateCamera: (entityId: EntityId, spec: CameraSpec) => void
  readonly createInstancedBatch: (
    opts: InstancedBatchInit
  ) => Effect.Effect<InstancedBatch, never, Scope.Scope>
  readonly createStrokeBatch: (
    opts: StrokeBatchInit
  ) => Effect.Effect<StrokeBatch, never, Scope.Scope>
  readonly createHudDrawList: (
    opts?: HudDrawListInit
  ) => Effect.Effect<HudDrawList, never, Scope.Scope>
  readonly setGridPlane: (state: GridPlaneState | null) => Effect.Effect<void>
  readonly registerGridPlane: (
    initial?: GridPlanePatch
  ) => Effect.Effect<GridPlaneHandle, never, Scope.Scope>
  readonly onRenderPass: (
    stage: CustomPassStage,
    callback: CustomPassCallback
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly onFrame: (callback: FrameCallback) => Effect.Effect<void, never, Scope.Scope>
  readonly stepFrame: (dt: number, aspect?: number) => Effect.Effect<SceneSnapshot>
  readonly getLastSnapshot: () => SceneSnapshot | null
}

const makeInstancedBatch = (id: number, opts: InstancedBatchInit): InstancedBatch => {
  const capacity = Math.max(1, Math.floor(opts.capacity))
  const strideFloats = Math.max(INSTANCE_STRIDE_FLOATS, Math.floor(opts.strideFloats ?? INSTANCE_STRIDE_FLOATS))
  const data = new Float32Array(capacity * strideFloats)
  // Initialize each instance with identity matrix, white rgba, intensity=1, flags=0
  for (let i = 0; i < capacity; i++) {
    const o = i * strideFloats
    data[o + 0] = 1
    data[o + 5] = 1
    data[o + 10] = 1
    data[o + 15] = 1
    data[o + 16] = 1
    data[o + 17] = 1
    data[o + 18] = 1
    data[o + 19] = 1
    data[o + 20] = 1
    data[o + 21] = 0
    data[o + 22] = 0
    data[o + 23] = 0
  }

  let activeCount = 0
  let visible = opts.visible ?? true
  let dirtyStart = 0
  let dirtyEnd = 0

  const expandDirty = (start: number, end: number): void => {
    if (end <= start) return
    if (dirtyEnd <= dirtyStart) {
      dirtyStart = start
      dirtyEnd = end
    } else {
      if (start < dirtyStart) dirtyStart = start
      if (end > dirtyEnd) dirtyEnd = end
    }
  }

  return {
    id,
    label: opts.label,
    geometryHandleId: opts.geometryHandleId,
    capacity,
    strideFloats,
    gpuBufferHandleId: opts.gpuBufferHandleId,
    data,
    count: () => activeCount,
    setCount: (count) => {
      activeCount = Math.max(0, Math.min(capacity, Math.floor(count)))
    },
    isVisible: () => visible,
    setVisible: (v) => {
      visible = v
    },
    setInstanceTransform: (
      index,
      px,
      py,
      pz,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1
    ) => {
      if (index < 0 || index >= capacity) return
      const o = index * strideFloats
      mat4ComposeEulerTRS(data, o, px, py, pz, rx, ry, rz, sx, sy, sz)
      const expanded = index + 1 > activeCount
      if (expanded) activeCount = index + 1
      expandDirty(o, o + (expanded ? strideFloats : 16))
    },
    setInstanceMatrix: (index, matrix, matrixOffset = 0) => {
      if (index < 0 || index >= capacity) return
      const o = index * strideFloats
      data.set(matrix.subarray(matrixOffset, matrixOffset + 16), o)
      const expanded = index + 1 > activeCount
      if (expanded) activeCount = index + 1
      expandDirty(o, o + (expanded ? strideFloats : 16))
    },
    setInstanceColor: (index, r, g, b, a = 1, intensity) => {
      if (index < 0 || index >= capacity) return
      const o = index * strideFloats
      data[o + 16] = r
      data[o + 17] = g
      data[o + 18] = b
      data[o + 19] = a
      if (intensity !== undefined) {
        data[o + 20] = intensity
      }
      const expanded = index + 1 > activeCount
      if (expanded) activeCount = index + 1
      expandDirty(expanded ? o : o + 16, o + (expanded ? strideFloats : intensity !== undefined ? 21 : 20))
    },
    setInstanceState: (index, intensity, stateFlags, entityId) => {
      if (index < 0 || index >= capacity) return
      const o = index * strideFloats
      data[o + 20] = intensity
      data[o + 21] = stateFlags
      if (entityId !== undefined) {
        data[o + 22] = entityId
      }
      const expanded = index + 1 > activeCount
      if (expanded) activeCount = index + 1
      expandDirty(expanded ? o : o + 20, o + (expanded ? strideFloats : 24))
    },
    writeRange: (src, offsetFloats = 0) => {
      const start = Math.max(0, Math.min(data.length, Math.floor(offsetFloats)))
      const len = Math.min(src.length, data.length - start)
      if (len <= 0) return
      data.set(src.subarray(0, len), start)
      const end = start + len
      const touchedInstances = Math.ceil(end / strideFloats)
      if (touchedInstances > activeCount) {
        activeCount = Math.min(capacity, touchedInstances)
      }
      expandDirty(start, end)
    },
    markDirty: (offsetFloats = 0, floatCount = activeCount * strideFloats) => {
      const start = Math.max(0, Math.min(data.length, Math.floor(offsetFloats)))
      const end = Math.max(start, Math.min(data.length, start + Math.floor(floatCount)))
      expandDirty(start, end)
    },
    consumeDirty: () => {
      if (dirtyEnd <= dirtyStart) return null
      const range: DirtyFloatRange = {
        offsetFloats: dirtyStart,
        floatCount: dirtyEnd - dirtyStart
      }
      dirtyStart = 0
      dirtyEnd = 0
      return range
    }
  }
}

const makeStrokeBatch = (id: number, opts: StrokeBatchInit): StrokeBatch => {
  const space = opts.space ?? "world3d"
  const capacity = Math.max(1, Math.min(MAX_STROKE_SEGMENTS, Math.floor(opts.maxSegments ?? 4096)))
  const writer = new StrokeBufferWriter(capacity, space)
  let visible = opts.visible ?? true

  return {
    id,
    label: opts.label,
    space,
    capacity,
    entityId: opts.entityId,
    modelMatrix: opts.modelMatrix,
    gpuBufferHandleId: opts.gpuBufferHandleId,
    data: writer.data,
    writer,
    count: () => writer.count,
    isVisible: () => visible,
    setVisible: (v) => {
      visible = v
    },
    clear: () => {
      writer.reset()
    },
    push: (seg) => writer.push(seg),
    setSegments: (segments) => {
      writer.reset()
      let added = 0
      for (let i = 0; i < segments.length; i++) {
        if (!writer.push(segments[i]!)) break
        added++
      }
      return added
    },
    markDirty: (startSegment, segmentCount) => {
      writer.markDirty(startSegment, segmentCount)
    },
    consumeDirty: (): DirtySegmentRange | null => {
      const range = writer.dirtyRange()
      writer.markClean()
      return range
    }
  }
}

const makeHudDrawList = (id: number, opts?: HudDrawListInit): HudDrawList => {
  const maxQuads = Math.max(1, Math.min(MAX_HUD_QUADS, Math.floor(opts?.maxQuads ?? 512)))
  const maxStrokes = Math.max(1, Math.min(MAX_STROKE_SEGMENTS, Math.floor(opts?.maxStrokes ?? 1024)))
  const quadData = new Float32Array(maxQuads * HUD_QUAD_FLOATS)
  const strokeWriter = new StrokeBufferWriter(maxStrokes, "screen2d")
  let qCount = 0
  let visible = opts?.visible ?? true

  const pushQuad = (quad: HudQuadInput): boolean => {
    if (qCount >= maxQuads) return false
    packHudQuad(quadData, qCount++, quad)
    return true
  }

  return {
    id,
    label: opts?.label ?? `hud.${id}`,
    zIndex: opts?.zIndex ?? 0,
    maxQuads,
    maxStrokes,
    quadData,
    strokeWriter,
    quadCount: () => qCount,
    strokeCount: () => strokeWriter.count,
    quadSlice: () => quadData.subarray(0, qCount * HUD_QUAD_FLOATS),
    strokeSlice: () => strokeWriter.usedSlice(),
    isVisible: () => visible,
    setVisible: (v) => {
      visible = v
    },
    clear: () => {
      qCount = 0
      strokeWriter.reset()
    },
    pushQuad,
    pushRect: (x, y, width, height, rgba) =>
      pushQuad({ x, y, width, height, rgba, kind: "rect" }),
    pushCutRect: (x, y, width, height, cutPx, rgba) =>
      pushQuad({ x, y, width, height, rgba, kind: "cut-rect", cutOrRadiusPx: cutPx }),
    pushRoundedRect: (x, y, width, height, radiusPx, rgba) =>
      pushQuad({ x, y, width, height, rgba, kind: "rounded-rect", cutOrRadiusPx: radiusPx }),
    pushGlyphQuad: (x, y, width, height, u0, v0, u1, v1, rgba, msdfPxRange = 0) =>
      pushQuad({
        x,
        y,
        width,
        height,
        rgba,
        kind: "glyph",
        uvRect: [u0, v0, u1, v1],
        msdfPxRange
      }),
    pushStroke: (seg) =>
      strokeWriter.push({
        ...seg,
        space: "screen2d"
      }),
    pushStroke2d: (
      ax,
      ay,
      bx,
      by,
      rgba,
      corePx = 0.75,
      glowPx = 2.6,
      lightA = 1.0,
      lightB = lightA,
      mode = "solid",
      pulsePhase = 0,
      dashPeriodPx = 12,
      featherPx = 0
    ) =>
      strokeWriter.push2d(
        ax,
        ay,
        bx,
        by,
        rgba,
        corePx,
        glowPx,
        lightA,
        lightB,
        mode,
        pulsePhase,
        dashPeriodPx,
        featherPx
      )
  }
}

/**
 * Structure-of-Arrays (SoA) ECS World with deterministic `Scope`-managed entity, batch, HUD,
 * custom pass, and system lifetimes.
 */
export class World extends Context.Service<World, WorldService>()(
  "@openagentsinc/effect-3d/World"
) {
  static readonly make = (config?: WorldConfig): WorldService => {
    const capacity = config?.maxEntities ?? 4096
    const alive = new Uint8Array(capacity)
    const parentIds = new Int32Array(capacity).fill(-1)

    // Contiguous SoA TypedArrays for zero-GC hot loops
    const positions = new Float32Array(capacity * 3)
    const rotations = new Float32Array(capacity * 3)
    const scales = new Float32Array(capacity * 3)
    const localMatrices = new Float32Array(capacity * 16)
    const worldMatrices = new Float32Array(capacity * 16)
    const tints = new Float32Array(capacity * 4)

    interface ResolvedCameraSpec {
      fovYDegrees: number
      near: number
      far: number
      target: Vec3Tuple
    }

    const meshGeomIds = new Int32Array(capacity).fill(-1)
    const meshShaderIds = new Int32Array(capacity).fill(-1)
    const cameras = new Map<EntityId, ResolvedCameraSpec>()

    const instancedBatchesMap = new Map<number, InstancedBatch>()
    const strokeBatchesMap = new Map<number, StrokeBatch>()
    const hudDrawListsMap = new Map<number, HudDrawList>()
    const customPassesMap = new Map<number, RegisteredCustomPass>()
    let gridPlaneState: GridPlaneState | null = null

    const freeIds: Array<EntityId> = []
    let nextId = 0
    let nextBatchId = 1
    let activeCount = 0

    let frameCounter = 0
    let elapsedSeconds = 0

    let clearColor: RgbaTuple = config?.clearColor ?? [0.05, 0.07, 0.11, 1.0]
    let ambientIntensity = 0.28
    let lightDirection: Vec3Tuple = vec3Normalize([0.6, 0.85, 0.75])
    let lightColor: RgbaTuple = [1.0, 0.98, 0.94, 1.0]

    const frameSystems = new Set<FrameCallback>()

    const viewMatrix = mat4Create()
    const projMatrix = mat4Create()
    const viewProjMatrix = mat4Create()

    const allocateSlot = (): EntityId => {
      const recycled = freeIds.pop()
      const id = recycled !== undefined ? recycled : nextId++
      if (id >= capacity) {
        throw new RangeError(`World capacity (${capacity}) exceeded`)
      }
      alive[id] = 1
      activeCount++
      return id
    }

    const releaseSlot = (id: EntityId): void => {
      if (alive[id] === 0) return
      alive[id] = 0
      parentIds[id] = -1
      meshGeomIds[id] = -1
      meshShaderIds[id] = -1
      cameras.delete(id)
      activeCount--
      freeIds.push(id)
    }

    const createHandle = (id: EntityId): EntityHandle => {
      const base3 = id * 3
      const base4 = id * 4
      return {
        id,
        setPosition: (x, y, z) => {
          positions[base3 + 0] = x
          positions[base3 + 1] = y
          positions[base3 + 2] = z
        },
        setRotation: (rx, ry, rz) => {
          rotations[base3 + 0] = rx
          rotations[base3 + 1] = ry
          rotations[base3 + 2] = rz
        },
        rotateBy: (drx, dry, drz) => {
          rotations[base3 + 0] += drx
          rotations[base3 + 1] += dry
          rotations[base3 + 2] += drz
        },
        setScale: (sx, sy, sz) => {
          scales[base3 + 0] = sx
          scales[base3 + 1] = sy
          scales[base3 + 2] = sz
        },
        setTint: (r, g, b, a = 1) => {
          tints[base4 + 0] = r
          tints[base4 + 1] = g
          tints[base4 + 2] = b
          tints[base4 + 3] = a
        },
        getPosition: () => [
          positions[base3 + 0]!,
          positions[base3 + 1]!,
          positions[base3 + 2]!
        ],
        getRotation: () => [
          rotations[base3 + 0]!,
          rotations[base3 + 1]!,
          rotations[base3 + 2]!
        ]
      }
    }

    const spawnScoped: WorldService["spawnScoped"] = (opts) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = allocateSlot()
          const base3 = id * 3
          const base4 = id * 4
          const pos = opts?.transform?.position ?? [0, 0, 0]
          const rot = opts?.transform?.rotation ?? [0, 0, 0]
          const scl = opts?.transform?.scale ?? [1, 1, 1]

          positions[base3 + 0] = pos[0]
          positions[base3 + 1] = pos[1]
          positions[base3 + 2] = pos[2]

          rotations[base3 + 0] = rot[0]
          rotations[base3 + 1] = rot[1]
          rotations[base3 + 2] = rot[2]

          scales[base3 + 0] = scl[0]
          scales[base3 + 1] = scl[1]
          scales[base3 + 2] = scl[2]

          parentIds[id] = opts?.transform?.parent ?? -1

          if (opts?.mesh !== undefined) {
            meshGeomIds[id] = opts.mesh.geometryHandleId
            meshShaderIds[id] = opts.mesh.shaderHandleId
            tints[base4 + 0] = opts.mesh.tint[0]
            tints[base4 + 1] = opts.mesh.tint[1]
            tints[base4 + 2] = opts.mesh.tint[2]
            tints[base4 + 3] = opts.mesh.tint[3]
          } else {
            tints[base4 + 0] = 1
            tints[base4 + 1] = 1
            tints[base4 + 2] = 1
            tints[base4 + 3] = 1
          }

          if (opts?.camera !== undefined) {
            cameras.set(id, {
              fovYDegrees: opts.camera.fovYDegrees ?? 50,
              near: opts.camera.near ?? 0.1,
              far: opts.camera.far ?? 100,
              target: opts.camera.target ?? [0, 0, 0]
            })
          }

          return createHandle(id)
        }),
        (handle) =>
          Effect.sync(() => {
            releaseSlot(handle.id)
          })
      )

    const updateCamera: WorldService["updateCamera"] = (entityId, spec) => {
      const existing = cameras.get(entityId)
      if (!existing) return
      if (spec.fovYDegrees !== undefined) existing.fovYDegrees = spec.fovYDegrees
      if (spec.near !== undefined) existing.near = spec.near
      if (spec.far !== undefined) existing.far = spec.far
      if (spec.target !== undefined) existing.target = spec.target
      if (spec.position !== undefined && alive[entityId] === 1) {
        const base3 = entityId * 3
        positions[base3 + 0] = spec.position[0]
        positions[base3 + 1] = spec.position[1]
        positions[base3 + 2] = spec.position[2]
      }
    }

    const createInstancedBatch: WorldService["createInstancedBatch"] = (opts) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = nextBatchId++
          const batch = makeInstancedBatch(id, opts)
          instancedBatchesMap.set(id, batch)
          return batch
        }),
        (batch) =>
          Effect.sync(() => {
            instancedBatchesMap.delete(batch.id)
          })
      )

    const createStrokeBatch: WorldService["createStrokeBatch"] = (opts) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = nextBatchId++
          const batch = makeStrokeBatch(id, opts)
          strokeBatchesMap.set(id, batch)
          return batch
        }),
        (batch) =>
          Effect.sync(() => {
            strokeBatchesMap.delete(batch.id)
          })
      )

    const createHudDrawList: WorldService["createHudDrawList"] = (opts) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = nextBatchId++
          const list = makeHudDrawList(id, opts)
          hudDrawListsMap.set(id, list)
          return list
        }),
        (list) =>
          Effect.sync(() => {
            hudDrawListsMap.delete(list.id)
          })
      )

    const registerGridPlane: WorldService["registerGridPlane"] = (initial) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          gridPlaneState = resolveGridPlaneState(initial, DEFAULT_GRID_PLANE_STATE)
          const ownedRef = { active: true }
          const handle: GridPlaneHandle = {
            getState: () => gridPlaneState ?? DEFAULT_GRID_PLANE_STATE,
            update: (patch) => {
              if (!ownedRef.active) return
              gridPlaneState = resolveGridPlaneState(patch, gridPlaneState ?? DEFAULT_GRID_PLANE_STATE)
            },
            setPulseRings: (rings) => {
              if (!ownedRef.active || !gridPlaneState) return
              gridPlaneState = { ...gridPlaneState, pulseRings: rings }
            }
          }
          return { handle, ownedRef }
        }),
        ({ ownedRef }) =>
          Effect.sync(() => {
            ownedRef.active = false
            gridPlaneState = null
          })
      ).pipe(Effect.map(({ handle }) => handle))

    const onRenderPass: WorldService["onRenderPass"] = (stage, callback) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = nextBatchId++
          const reg: RegisteredCustomPass = { id, stage, callback }
          customPassesMap.set(id, reg)
          return reg
        }),
        (reg) =>
          Effect.sync(() => {
            customPassesMap.delete(reg.id)
          })
      ).pipe(Effect.asVoid)

    const onFrame: WorldService["onFrame"] = (callback) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          frameSystems.add(callback)
        }),
        () =>
          Effect.sync(() => {
            frameSystems.delete(callback)
          })
      )

    const worldComputed = new Uint8Array(capacity)

    const resolveWorldMatrix = (id: EntityId, depth = 0): void => {
      if (worldComputed[id] === 1) return
      const matOffset = id * 16
      const parent = parentIds[id]!
      if (parent >= 0 && parent !== id && alive[parent] === 1 && depth < 64) {
        resolveWorldMatrix(parent, depth + 1)
        mat4Multiply(
          worldMatrices,
          matOffset,
          worldMatrices,
          parent * 16,
          localMatrices,
          matOffset
        )
      } else {
        worldMatrices.set(
          localMatrices.subarray(matOffset, matOffset + 16),
          matOffset
        )
      }
      worldComputed[id] = 1
    }

    const computeSnapshot = (aspect: number): SceneSnapshot => {
      const highWater = nextId
      const drawPackets: Array<DrawPacket> = []
      const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
      worldComputed.fill(0, 0, highWater)

      for (let id = 0; id < highWater; id++) {
        if (alive[id] === 0) continue
        const base3 = id * 3
        const matOffset = id * 16
        mat4ComposeEulerTRS(
          localMatrices,
          matOffset,
          positions[base3 + 0]!,
          positions[base3 + 1]!,
          positions[base3 + 2]!,
          rotations[base3 + 0]!,
          rotations[base3 + 1]!,
          rotations[base3 + 2]!,
          scales[base3 + 0]!,
          scales[base3 + 1]!,
          scales[base3 + 2]!
        )
      }

      for (let id = 0; id < highWater; id++) {
        if (alive[id] === 0) continue
        resolveWorldMatrix(id)
        const geomId = meshGeomIds[id]!
        if (geomId >= 0) {
          drawPackets.push({
            entityId: id,
            geometryHandleId: geomId,
            shaderHandleId: meshShaderIds[id]!,
            matrixOffset: id * 16,
            tintOffset: id * 4
          })
        }
      }

      // Compute camera viewProj
      let cameraEntry: [EntityId, ResolvedCameraSpec] | undefined
      for (const entry of cameras.entries()) {
        if (alive[entry[0]] === 1) {
          cameraEntry = entry
          break
        }
      }

      let cameraEye: Vec3Tuple = [0, 1.8, 4.2]
      let cameraTarget: Vec3Tuple = [0, 0, 0]
      let cameraNear = 0.1
      let cameraFar = 100

      if (cameraEntry !== undefined) {
        const [camId, cam] = cameraEntry
        const camMat = camId * 16
        cameraEye = [
          worldMatrices[camMat + 12]!,
          worldMatrices[camMat + 13]!,
          worldMatrices[camMat + 14]!
        ]
        cameraTarget = cam.target
        cameraNear = cam.near
        cameraFar = cam.far
        mat4LookAt(viewMatrix, cameraEye, cam.target, [0, 1, 0])
        mat4PerspectiveZO(
          projMatrix,
          (cam.fovYDegrees * Math.PI) / 180,
          safeAspect,
          cam.near,
          cam.far
        )
      } else {
        mat4LookAt(viewMatrix, cameraEye, cameraTarget, [0, 1, 0])
        mat4PerspectiveZO(projMatrix, (50 * Math.PI) / 180, safeAspect, cameraNear, cameraFar)
      }
      mat4Multiply(viewProjMatrix, 0, projMatrix, 0, viewMatrix, 0)

      const instancedBatches: Array<InstancedBatch> = []
      for (const b of instancedBatchesMap.values()) {
        if (b.isVisible() && b.count() > 0) instancedBatches.push(b)
      }

      const strokeBatches: Array<StrokeBatch> = []
      for (const b of strokeBatchesMap.values()) {
        if (b.isVisible() && (b.count() > 0 || b.gpuBufferHandleId !== undefined)) {
          strokeBatches.push(b)
        }
      }

      const hudDrawLists: Array<HudDrawList> = []
      for (const list of hudDrawListsMap.values()) {
        if (list.isVisible() && (list.quadCount() > 0 || list.strokeCount() > 0)) {
          hudDrawLists.push(list)
        }
      }
      if (hudDrawLists.length > 1) {
        hudDrawLists.sort((a, b) => a.zIndex - b.zIndex)
      }

      const customPasses = customPassesMap.size > 0 ? Array.from(customPassesMap.values()) : []

      return {
        frame: frameCounter,
        elapsed: elapsedSeconds,
        clearColor,
        ambientIntensity,
        lightDirection,
        lightColor,
        viewProjMatrix,
        viewMatrix,
        projMatrix,
        cameraEye,
        cameraTarget,
        cameraNear,
        cameraFar,
        worldMatrices,
        tints,
        drawPackets,
        instancedBatches,
        strokeBatches,
        hudDrawLists,
        gridPlane: gridPlaneState && gridPlaneState.enabled ? gridPlaneState : null,
        customPasses
      }
    }

    let lastSnapshot: SceneSnapshot | null = null

    const stepFrame: WorldService["stepFrame"] = (dt, aspect = 1) =>
      Effect.sync(() => {
        frameCounter += 1
        elapsedSeconds += dt
        const state: FrameState = {
          frame: frameCounter,
          dt,
          elapsed: elapsedSeconds
        }
        for (const cb of frameSystems) {
          cb(state)
        }
        lastSnapshot = computeSnapshot(aspect)
        return lastSnapshot
      })

    return World.of({
      capacity,
      activeEntityCount: () => activeCount,
      activeSystemCount: () => frameSystems.size,
      activeBatchCount: () =>
        instancedBatchesMap.size + strokeBatchesMap.size + hudDrawListsMap.size,
      setClearColor: (color) =>
        Effect.sync(() => {
          clearColor = color
        }),
      setAmbientLight: (intensity) =>
        Effect.sync(() => {
          ambientIntensity = intensity
        }),
      setDirectionalLight: (opts) =>
        Effect.sync(() => {
          const intensity = opts.intensity ?? 1.0
          const base = opts.color ?? [1.0, 0.98, 0.94, 1.0]
          lightDirection = vec3Normalize(opts.direction)
          lightColor = [
            base[0] * intensity,
            base[1] * intensity,
            base[2] * intensity,
            base[3]
          ]
        }),
      spawnScoped,
      updateCamera,
      createInstancedBatch,
      createStrokeBatch,
      createHudDrawList,
      setGridPlane: (state) =>
        Effect.sync(() => {
          gridPlaneState = state
        }),
      registerGridPlane,
      onRenderPass,
      onFrame,
      stepFrame,
      getLastSnapshot: () => lastSnapshot
    })
  }

  static readonly layer = (config?: WorldConfig): Layer.Layer<World> =>
    Layer.sync(World, () => World.make(config))
}
