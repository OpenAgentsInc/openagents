import { Effect, Scope } from "effect"
import {
  World,
  type EntityHandle,
  type EntityId,
  type FrameState,
  type InstancedBatch
} from "../ecs.ts"
import type { Effect3dError } from "../errors.ts"
import { BoxGeometry } from "../geometry.ts"
import { GpuBackend } from "../gpu.ts"
import {
  GRID_ACCENT_CYAN,
  clamp,
  expDecay,
  lerp,
  mat4ComposeEulerTRS,
  mat4Create,
  mat4Multiply,
  mat4TransformPoint,
  monochromeHeatRgba,
  smoothstep,
  type MutableVec3,
  type RgbaTuple,
  type Vec3Tuple
} from "../math.ts"
import { resolveParentId } from "../prefab.ts"
import {
  INSTANCE_FLAG_HIDDEN,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  INSTANCE_STRIDE_FLOATS
} from "../render-graph.ts"
import {
  STROKE_SEGMENT_FLOATS,
  encodeStrokeMode,
  type StrokeBatch,
  type StrokeBufferWriter
} from "../stroke.ts"

/** Maximum tiles supported in a single GPU-instanced `<TensorMatrix>` draw call. */
export const MAX_TENSOR_MATRIX_TILES = 4096

const TWO_PI = Math.PI * 2
const MODE_SOLID = encodeStrokeMode("solid")
const MODE_DASHED = encodeStrokeMode("dashed")
const MODE_PULSE = encodeStrokeMode("pulse")

const DEFAULT_WHITE: RgbaTuple = [0.94, 0.94, 0.94, 1.0]
const DEFAULT_LIGHT: RgbaTuple = [0.78, 0.78, 0.78, 1.0]
const DEFAULT_DIM: RgbaTuple = [0.42, 0.42, 0.42, 1.0]
const DEFAULT_FREE: RgbaTuple = [0.16, 0.16, 0.16, 1.0]
const DEFAULT_CACHED_WALL: RgbaTuple = [0.84, 0.95, 0.95, 0.92]
const DEFAULT_THRESHOLD: RgbaTuple = [0.216, 0.851, 0.851, 0.62]
const DEFAULT_DARK_CORE_SHADE = 0.008

const WHITE_BOX_FACES: ReadonlyArray<RgbaTuple> = [
  [1, 1, 1, 1],
  [1, 1, 1, 1],
  [1, 1, 1, 1],
  [1, 1, 1, 1],
  [1, 1, 1, 1],
  [1, 1, 1, 1]
]

const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min
  const v = Math.floor(value)
  if (v < min) return min
  if (v > max) return max
  return v
}

/**
 * Wraps any finite real number cleanly into the half-open unit interval `[0, 1)`.
 * Handles negative values and values `>= 1` without returning `-0`.
 */
export const wrapUnit = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  const m = value % 1
  if (m === 0) return 0
  return m < 0 ? m + 1 : m
}

interface LocalTransformHelper {
  readonly rootMat: Float32Array
  readonly localMat: Float32Array
  readonly isIdentityRotScale: boolean
  readonly ox: number
  readonly oy: number
  readonly oz: number
  readonly writeInstanceMatrix: (
    dst: Float32Array,
    offset: number,
    lx: number,
    ly: number,
    lz: number,
    rx: number,
    ry: number,
    rz: number,
    sx: number,
    sy: number,
    sz: number
  ) => void
  readonly transformPoint: (
    out: MutableVec3,
    offset: number,
    lx: number,
    ly: number,
    lz: number
  ) => void
  readonly pushStroke3d: (
    writer: StrokeBufferWriter,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    r: number,
    g: number,
    b: number,
    a: number,
    corePx: number,
    glowPx: number,
    lightA: number,
    lightB: number,
    modeCode: number,
    pulsePhase?: number,
    dashPeriodPx?: number,
    featherPx?: number
  ) => boolean
}

const createTransformHelper = (
  position?: Vec3Tuple | undefined,
  rotation?: Vec3Tuple | undefined,
  scale?: Vec3Tuple | undefined
): LocalTransformHelper => {
  const ox = position ? position[0] : 0
  const oy = position ? position[1] : 0
  const oz = position ? position[2] : 0
  const rx = rotation ? rotation[0] : 0
  const ry = rotation ? rotation[1] : 0
  const rz = rotation ? rotation[2] : 0
  const sx = scale ? scale[0] : 1
  const sy = scale ? scale[1] : 1
  const sz = scale ? scale[2] : 1

  const rootMat = mat4Create()
  const localMat = mat4Create()
  mat4ComposeEulerTRS(rootMat, 0, ox, oy, oz, rx, ry, rz, sx, sy, sz)

  const isIdentityRotScale =
    rx === 0 && ry === 0 && rz === 0 && sx === 1 && sy === 1 && sz === 1

  const writeInstanceMatrix: LocalTransformHelper["writeInstanceMatrix"] = (
    dst,
    offset,
    lx,
    ly,
    lz,
    lrx,
    lry,
    lrz,
    lsx,
    lsy,
    lsz
  ) => {
    if (isIdentityRotScale && lrx === 0 && lry === 0 && lrz === 0) {
      dst[offset + 0] = lsx
      dst[offset + 1] = 0
      dst[offset + 2] = 0
      dst[offset + 3] = 0
      dst[offset + 4] = 0
      dst[offset + 5] = lsy
      dst[offset + 6] = 0
      dst[offset + 7] = 0
      dst[offset + 8] = 0
      dst[offset + 9] = 0
      dst[offset + 10] = lsz
      dst[offset + 11] = 0
      dst[offset + 12] = ox + lx
      dst[offset + 13] = oy + ly
      dst[offset + 14] = oz + lz
      dst[offset + 15] = 1
      return
    }
    if (isIdentityRotScale) {
      mat4ComposeEulerTRS(dst, offset, ox + lx, oy + ly, oz + lz, lrx, lry, lrz, lsx, lsy, lsz)
      return
    }
    mat4ComposeEulerTRS(localMat, 0, lx, ly, lz, lrx, lry, lrz, lsx, lsy, lsz)
    mat4Multiply(dst, offset, rootMat, 0, localMat, 0)
  }

  const transformPoint: LocalTransformHelper["transformPoint"] = (out, offset, lx, ly, lz) => {
    if (isIdentityRotScale) {
      out[offset + 0] = ox + lx
      out[offset + 1] = oy + ly
      out[offset + 2] = oz + lz
      return
    }
    mat4TransformPoint(out, offset, rootMat, 0, lx, ly, lz)
  }

  const pushStroke3d: LocalTransformHelper["pushStroke3d"] = (
    writer,
    ax,
    ay,
    az,
    bx,
    by,
    bz,
    r,
    g,
    b,
    a,
    corePx,
    glowPx,
    lightA,
    lightB,
    modeCode,
    pulsePhase = 0,
    dashPeriodPx = 14,
    featherPx = 0
  ) => {
    const idx = writer.count
    if (idx >= writer.capacity) return false
    const o = idx * STROKE_SEGMENT_FLOATS
    const data = writer.data
    if (isIdentityRotScale) {
      data[o + 0] = ox + ax
      data[o + 1] = oy + ay
      data[o + 2] = oz + az
      data[o + 4] = ox + bx
      data[o + 5] = oy + by
      data[o + 6] = oz + bz
    } else {
      data[o + 0] = rootMat[0]! * ax + rootMat[4]! * ay + rootMat[8]! * az + rootMat[12]!
      data[o + 1] = rootMat[1]! * ax + rootMat[5]! * ay + rootMat[9]! * az + rootMat[13]!
      data[o + 2] = rootMat[2]! * ax + rootMat[6]! * ay + rootMat[10]! * az + rootMat[14]!
      data[o + 4] = rootMat[0]! * bx + rootMat[4]! * by + rootMat[8]! * bz + rootMat[12]!
      data[o + 5] = rootMat[1]! * bx + rootMat[5]! * by + rootMat[9]! * bz + rootMat[13]!
      data[o + 6] = rootMat[2]! * bx + rootMat[6]! * by + rootMat[10]! * bz + rootMat[14]!
    }
    data[o + 3] = corePx
    data[o + 7] = glowPx
    data[o + 8] = r
    data[o + 9] = g
    data[o + 10] = b
    data[o + 11] = a
    data[o + 12] = lightA
    data[o + 13] = lightB
    data[o + 14] = modeCode
    data[o + 15] = pulsePhase
    data[o + 16] = dashPeriodPx
    data[o + 17] = featherPx
    data[o + 18] = 0
    data[o + 19] = 0
    writer.setCount(idx + 1)
    return true
  }

  return {
    rootMat,
    localMat,
    isIdentityRotScale,
    ox,
    oy,
    oz,
    writeInstanceMatrix,
    transformPoint,
    pushStroke3d
  }
}

// ============================================================================
// 1. TensorMatrix — GPU-instanced 2D / stacked-3D matrix tile grid (1 draw call)
// ============================================================================

export type TensorTileState = "normal" | "active" | "accent" | "muted" | "hidden"
export type TensorWavefrontMode = "gemm" | "gemv"

export interface TensorWavefrontOptions {
  /** Wavefront sweep frequency in cycles/sec (default `0.85` for `"gemm"`, `2.2` for `"gemv"`). */
  readonly speed?: number | undefined
  /** Intensity & elevation multiplier (default `1.0`). */
  readonly amplitude?: number | undefined
  /** Frontier accent blend override in `[0, 1]`. */
  readonly accentMix?: number | undefined
}

export interface TensorMatrixProps {
  /** Number of tile rows along local Z (default `16`). */
  readonly rows?: number | undefined
  /** Number of tile columns along local X (default `16`). */
  readonly cols?: number | undefined
  /** Number of stacked 3D depth layers along local Y (default `1`). */
  readonly depth?: number | undefined
  /** Individual tile width along X (default `0.18`). */
  readonly tileWidth?: number | undefined
  /** Individual tile depth along Z (default `0.18`). */
  readonly tileDepth?: number | undefined
  /** Resting tile thickness along Y (default `0.04`). */
  readonly baseHeight?: number | undefined
  /** Additional vertical elevation at intensity/elevation `1.0` (default `0.48`). */
  readonly maxElevation?: number | undefined
  /** Spacing gap between adjacent tiles in X and Z (default `0.04`). */
  readonly gap?: number | undefined
  /** Vertical spacing between stacked depth layers when `depth > 1` (default `0.42`). */
  readonly layerGap?: number | undefined
  /** Render crisp bounding wireframe border around each depth layer via shared `StrokeBatch` (default `true`). */
  readonly showBorder?: boolean | undefined
  /** Resting dark-core intensity for zero-valued tiles (default `0.14`). */
  readonly baseIntensity?: number | undefined
  /** Peak HDR luminance multiplier at intensity `1.0` (default `1.65`). */
  readonly hdrScale?: number | undefined
  /** Sparse accent blend on peak/frontier tiles in `[0, 1]` (default `0.55`; set `0` or `monochrome: true` for pure B&W). */
  readonly accentMix?: number | undefined
  /** Sparse accent RGBA color (default Grid Cyan). */
  readonly accentColor?: RgbaTuple | undefined
  /** Bounding border stroke RGBA color (default mid-dim monochrome). */
  readonly borderColor?: RgbaTuple | undefined
  /** Force pure monochrome greyscale output (default `false`). */
  readonly monochrome?: boolean | undefined
  /** Optional initial per-tile intensities (`0..1+`). */
  readonly initialIntensities?: ArrayLike<number> | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly visible?: boolean | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: TensorMatrixHandle, frame: FrameState) => void) | undefined
}

export interface TensorMatrixHandle {
  readonly entity: EntityHandle
  readonly batch: InstancedBatch
  readonly strokeBatch: StrokeBatch | null
  readonly rows: number
  readonly cols: number
  readonly depth: number
  readonly tileCount: number
  readonly intensities: Float32Array
  readonly elevations: Float32Array
  readonly states: Uint8Array
  /** Zero-alloc single-tile intensity, optional elevation, and optional state update. */
  readonly setTileIntensity: (
    index: number,
    intensity: number,
    elevation?: number,
    state?: TensorTileState | number
  ) => void
  /** Zero-alloc 2D/3D indexed tile setter. */
  readonly setTileGrid: (
    row: number,
    col: number,
    intensity: number,
    depthIndex?: number,
    elevation?: number,
    state?: TensorTileState | number
  ) => void
  /** Zero-alloc bulk tile writer from any typed or numeric array (`Float32Array`). */
  readonly writeTiles: (
    intensities: ArrayLike<number>,
    elevations?: ArrayLike<number>,
    states?: ArrayLike<number>
  ) => void
  /** Highlights a row, column, or depth slice band in-place without allocating. */
  readonly setHighlightBand: (
    axis: "row" | "col" | "depth",
    bandIndex: number,
    width?: number,
    boostIntensity?: number
  ) => void
  /**
   * Zero-alloc procedural compute wavefront contrasting 2D compute-bound `"gemm"` tile sweeps
   * against 1D memory-bandwidth-bound `"gemv"` vector sweeps.
   */
  readonly stepWavefront: (
    elapsedSec: number,
    mode: TensorWavefrontMode,
    options?: TensorWavefrontOptions
  ) => void
  /** Writes the exact world-space top center of tile `index` into `out` without allocating. */
  readonly getTileWorldPosition: (index: number, out: MutableVec3, offset?: number) => boolean
  readonly setVisible: (visible: boolean) => void
}

const encodeTensorTileState = (state: TensorTileState | number | undefined): number => {
  if (state === undefined) return 0
  if (typeof state === "number") return clampInt(state, 0, 4)
  switch (state) {
    case "normal":
      return 0
    case "active":
      return 1
    case "accent":
      return 2
    case "muted":
      return 3
    case "hidden":
      return 4
  }
}

export const TensorMatrix = (
  props: TensorMatrixProps = {}
): Effect.Effect<TensorMatrixHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const rows = clampInt(props.rows ?? 16, 1, MAX_TENSOR_MATRIX_TILES)
    const cols = clampInt(props.cols ?? 16, 1, MAX_TENSOR_MATRIX_TILES)
    const requestedDepth = clampInt(props.depth ?? 1, 1, MAX_TENSOR_MATRIX_TILES)
    const sliceSize = rows * cols
    const maxDepthFitting = Math.max(1, Math.floor(MAX_TENSOR_MATRIX_TILES / Math.max(1, sliceSize)))
    const depth = Math.min(requestedDepth, maxDepthFitting)
    const tileCount = Math.min(MAX_TENSOR_MATRIX_TILES, sliceSize * depth)

    const tileWidth = Math.max(0.01, props.tileWidth ?? 0.18)
    const tileDepth = Math.max(0.01, props.tileDepth ?? 0.18)
    const baseHeight = Math.max(0.005, props.baseHeight ?? 0.04)
    const maxElevation = Math.max(0, props.maxElevation ?? 0.48)
    const gap = Math.max(0, props.gap ?? 0.04)
    const layerGap = Math.max(baseHeight, props.layerGap ?? 0.42)
    const baseIntensity = clamp(props.baseIntensity ?? 0.14, 0.02, 2.0)
    const hdrScale = Math.max(baseIntensity, props.hdrScale ?? 1.65)
    const monochrome = props.monochrome ?? false
    const defaultAccentMix = monochrome ? 0 : clamp(props.accentMix ?? 0.55, 0, 1)
    const accentColor = props.accentColor ?? GRID_ACCENT_CYAN
    const borderColor = props.borderColor ?? DEFAULT_DIM
    const showBorder = props.showBorder ?? true
    const visible = props.visible ?? true
    const label = props.label ?? `tensor-matrix.${rows}x${cols}x${depth}`

    const xf = createTransformHelper(props.position, props.rotation, props.scale)
    const entity = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })

    const geom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, WHITE_BOX_FACES))
    const gpuBuf = yield* gpu.createInstanceBuffer(`${label}.tiles`, tileCount)
    const batch = yield* world.createInstancedBatch({
      label: `${label}.tiles`,
      geometryHandleId: geom.id,
      capacity: tileCount,
      gpuBufferHandleId: gpuBuf.id,
      visible
    })

    const strokeBatch = showBorder
      ? yield* world.createStrokeBatch({
          label: `${label}.border`,
          maxSegments: depth * 4 + 4,
          space: "world3d",
          visible
        })
      : null

    const stepX = tileWidth + gap
    const stepZ = tileDepth + gap
    const totalW = cols * stepX - gap
    const totalD = rows * stepZ - gap
    const startX = -totalW * 0.5 + tileWidth * 0.5
    const startZ = -totalD * 0.5 + tileDepth * 0.5

    const intensities = new Float32Array(tileCount)
    const elevations = new Float32Array(tileCount)
    const states = new Uint8Array(tileCount)
    const tilePosX = new Float32Array(tileCount)
    const tilePosY = new Float32Array(tileCount)
    const tilePosZ = new Float32Array(tileCount)
    const rgbaScratch = new Float32Array(4)

    for (let i = 0; i < tileCount; i++) {
      const dIdx = Math.floor(i / sliceSize)
      const rem = i - dIdx * sliceSize
      const rIdx = Math.floor(rem / cols)
      const cIdx = rem - rIdx * cols
      tilePosX[i] = startX + cIdx * stepX
      tilePosY[i] = dIdx * layerGap
      tilePosZ[i] = startZ + rIdx * stepZ
    }

    if (strokeBatch) {
      const w = strokeBatch.writer
      w.reset()
      const padX = totalW * 0.5 + gap * 0.6
      const padZ = totalD * 0.5 + gap * 0.6
      const br = borderColor[0]
      const bg = borderColor[1]
      const bb = borderColor[2]
      const ba = borderColor[3]
      for (let dIdx = 0; dIdx < depth; dIdx++) {
        const ly = dIdx * layerGap + 0.004
        xf.pushStroke3d(w, -padX, ly, -padZ, padX, ly, -padZ, br, bg, bb, ba, 0.7, 2.8, 0.7, 0.7, MODE_SOLID)
        xf.pushStroke3d(w, padX, ly, -padZ, padX, ly, padZ, br, bg, bb, ba, 0.7, 2.8, 0.7, 0.7, MODE_SOLID)
        xf.pushStroke3d(w, padX, ly, padZ, -padX, ly, padZ, br, bg, bb, ba, 0.7, 2.8, 0.7, 0.7, MODE_SOLID)
        xf.pushStroke3d(w, -padX, ly, padZ, -padX, ly, -padZ, br, bg, bb, ba, 0.7, 2.8, 0.7, 0.7, MODE_SOLID)
      }
      w.markDirty(0, w.count)
    }

    const batchData = batch.data

    const applyTileAt = (index: number, accentOverride = -1): void => {
      const o = index * INSTANCE_STRIDE_FLOATS
      const val = intensities[index]!
      const elev = elevations[index]!
      const st = states[index]!

      const h = baseHeight + clamp(elev, 0, 2.0) * maxElevation
      const lx = tilePosX[index]!
      const ly = tilePosY[index]! + h * 0.5
      const lz = tilePosZ[index]!

      xf.writeInstanceMatrix(batchData, o, lx, ly, lz, 0, 0, 0, tileWidth, h, tileDepth)

      if (st === 4) {
        batchData[o + 16] = 0
        batchData[o + 17] = 0
        batchData[o + 18] = 0
        batchData[o + 19] = 0
        batchData[o + 20] = 0
        batchData[o + 21] = INSTANCE_FLAG_HIDDEN
        batchData[o + 22] = entity.id
        return
      }

      const normVal = clamp(val, 0, 1.5)
      let effectiveVal = normVal
      let flags = INSTANCE_FLAG_UNLIT
      let accent =
        accentOverride >= 0
          ? monochrome
            ? 0
            : clamp(accentOverride, 0, 1)
          : defaultAccentMix * smoothstep(0.45, 0.95, normVal)

      if (st === 1) {
        effectiveVal = Math.max(normVal, 0.72)
        accent = monochrome ? 0 : Math.max(accent, defaultAccentMix * 0.75)
        flags = INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
      } else if (st === 2) {
        effectiveVal = Math.max(normVal, 0.88)
        accent = monochrome ? 0 : Math.max(0.85, defaultAccentMix)
        flags = INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
      } else if (st === 3) {
        effectiveVal = normVal * 0.35
        accent = 0
      }

      monochromeHeatRgba(rgbaScratch, 0, effectiveVal, accent, 1.0, accentColor)
      const hdrIntensity = lerp(baseIntensity, hdrScale, clamp(effectiveVal, 0, 1.5))

      batchData[o + 16] = rgbaScratch[0]!
      batchData[o + 17] = rgbaScratch[1]!
      batchData[o + 18] = rgbaScratch[2]!
      batchData[o + 19] = rgbaScratch[3]!
      batchData[o + 20] = hdrIntensity
      batchData[o + 21] = flags
      batchData[o + 22] = entity.id
      batchData[o + 23] = st
    }

    // Initialize all tiles cleanly
    const initArr = props.initialIntensities
    for (let i = 0; i < tileCount; i++) {
      const v = initArr && i < initArr.length ? clamp(initArr[i]!, 0, 2) : 0.08
      intensities[i] = v
      elevations[i] = v
      states[i] = 0
      applyTileAt(i)
    }
    batch.setCount(tileCount)
    batch.markDirty(0, tileCount * INSTANCE_STRIDE_FLOATS)

    const setTileIntensity: TensorMatrixHandle["setTileIntensity"] = (
      index,
      intensity,
      elevation,
      state
    ) => {
      if (!Number.isFinite(index)) return
      const idx = Math.floor(index)
      if (idx < 0 || idx >= tileCount) return
      const safeIntensity = Number.isFinite(intensity) && intensity > 0 ? intensity : 0
      intensities[idx] = safeIntensity
      elevations[idx] =
        elevation !== undefined && Number.isFinite(elevation)
          ? Math.max(0, elevation)
          : clamp(safeIntensity, 0, 1.5)
      if (state !== undefined) {
        states[idx] = encodeTensorTileState(state)
      }
      applyTileAt(idx)
      batch.markDirty(idx * INSTANCE_STRIDE_FLOATS, INSTANCE_STRIDE_FLOATS)
    }

    const setTileGrid: TensorMatrixHandle["setTileGrid"] = (
      row,
      col,
      intensity,
      depthIndex = 0,
      elevation,
      state
    ) => {
      if (!Number.isFinite(row) || !Number.isFinite(col) || !Number.isFinite(depthIndex)) return
      const r = Math.floor(row)
      const c = Math.floor(col)
      const d = Math.floor(depthIndex)
      if (r < 0 || r >= rows || c < 0 || c >= cols || d < 0 || d >= depth) return
      setTileIntensity(d * sliceSize + r * cols + c, intensity, elevation, state)
    }

    const writeTiles: TensorMatrixHandle["writeTiles"] = (
      intensitiesIn,
      elevationsIn,
      statesIn
    ) => {
      const count = Math.min(intensitiesIn.length, tileCount)
      if (count <= 0) return
      const hasElev = elevationsIn !== undefined
      const hasStates = statesIn !== undefined
      for (let i = 0; i < count; i++) {
        const raw = intensitiesIn[i]!
        const safe = Number.isFinite(raw) && raw > 0 ? raw : 0
        intensities[i] = safe
        if (hasElev && i < elevationsIn.length) {
          const e = elevationsIn[i]!
          elevations[i] = Number.isFinite(e) && e > 0 ? e : 0
        } else {
          elevations[i] = clamp(safe, 0, 1.5)
        }
        if (hasStates && i < statesIn.length) {
          states[i] = clampInt(statesIn[i]!, 0, 4)
        }
        applyTileAt(i)
      }
      batch.markDirty(0, count * INSTANCE_STRIDE_FLOATS)
    }

    const setHighlightBand: TensorMatrixHandle["setHighlightBand"] = (
      axis,
      bandIndex,
      width = 1,
      boostIntensity = 1.0
    ) => {
      if (!Number.isFinite(bandIndex)) return
      const bStart = Math.floor(bandIndex)
      const bWidth = Math.max(1, Math.floor(width))
      const boost = clamp(boostIntensity, 0, 1.5)
      for (let i = 0; i < tileCount; i++) {
        const dIdx = Math.floor(i / sliceSize)
        const rem = i - dIdx * sliceSize
        const rIdx = Math.floor(rem / cols)
        const cIdx = rem - rIdx * cols
        const coord = axis === "row" ? rIdx : axis === "col" ? cIdx : dIdx
        if (coord >= bStart && coord < bStart + bWidth) {
          intensities[i] = Math.max(intensities[i]!, boost)
          elevations[i] = Math.max(elevations[i]!, boost)
          states[i] = 2
        } else if (states[i] === 2) {
          states[i] = 0
        }
        applyTileAt(i)
      }
      batch.markDirty(0, tileCount * INSTANCE_STRIDE_FLOATS)
    }

    const invRows = rows > 1 ? 1 / (rows - 1) : 0
    const invCols = cols > 1 ? 1 / (cols - 1) : 0
    const invDepth = depth > 1 ? 1 / (depth - 1) : 0

    const stepWavefront: TensorMatrixHandle["stepWavefront"] = (elapsedSec, mode, options) => {
      const t = Number.isFinite(elapsedSec) ? elapsedSec : 0
      const amp = clamp(options?.amplitude ?? 1.0, 0, 2.0)
      const frontierAccent =
        options?.accentMix !== undefined ? clamp(options.accentMix, 0, 1) : defaultAccentMix

      if (mode === "gemm") {
        // Compute-bound 2D batched matrix-multiply wavefront: wide concurrent 2D MMA tile blocks
        const speed = options?.speed ?? 0.85
        const phase = wrapUnit(t * speed)
        for (let i = 0; i < tileCount; i++) {
          const dIdx = Math.floor(i / sliceSize)
          const rem = i - dIdx * sliceSize
          const rIdx = Math.floor(rem / cols)
          const cIdx = rem - rIdx * cols

          // Diagonal 2D sweep coordinate + 2x2 tile block shimmer
          const u = (rIdx * invRows + cIdx * invCols) * 0.5 + dIdx * invDepth * 0.18
          const delta = wrapUnit(phase - u)
          // Broad 2D active band covering ~42% of the matrix simultaneously
          const leading = Math.exp(-Math.pow(delta / 0.16, 2) * 2.2)
          const blockPulse =
            0.84 +
            0.16 *
              Math.sin(
                (Math.floor(rIdx * 0.5) * 1.3 + Math.floor(cIdx * 0.5) * 1.7) + t * 5.2
              )
          const tail = delta < 0.45 ? (1 - delta / 0.45) * 0.52 : 0
          const val = clamp((0.12 + (leading * 0.88 + tail * 0.35) * blockPulse) * amp, 0.04, 1.5)
          intensities[i] = val
          elevations[i] = val
          const isFrontier = leading > 0.72
          states[i] = isFrontier ? 1 : 0
          applyTileAt(i, isFrontier ? frontierAccent : frontierAccent * 0.35 * leading)
        }
      } else {
        // Memory-bandwidth-bound 1D GEMV vector sweep: razor-sharp single-row vector cursor
        const speed = options?.speed ?? 2.2
        const activeRowFloat = wrapUnit(t * speed * 0.35) * rows
        const activeRow = Math.floor(activeRowFloat) % rows
        const colHead = wrapUnit(t * speed)
        for (let i = 0; i < tileCount; i++) {
          const dIdx = Math.floor(i / sliceSize)
          const rem = i - dIdx * sliceSize
          const rIdx = Math.floor(rem / cols)
          const cIdx = rem - rIdx * cols

          const rowDist = Math.abs(rIdx - activeRow)
          const cNorm = cIdx * invCols
          const colDelta = wrapUnit(colHead - cNorm - dIdx * 0.11)

          let val = 0.04
          let isHead = false
          if (rowDist === 0) {
            // Sharp 1D vector sweep along the active row
            const headPulse = Math.exp(-Math.pow(colDelta / 0.14, 2) * 3.0)
            const vectorTrail = colDelta < 0.55 ? (1 - colDelta / 0.55) * 0.38 : 0.08
            val = clamp((0.18 + headPulse * 0.95 + vectorTrail) * amp, 0.05, 1.5)
            isHead = headPulse > 0.68
          } else if (rowDist === 1) {
            // Minimal adjacent memory-bus bleed
            val = clamp(0.11 * amp, 0.03, 0.25)
          }
          intensities[i] = val
          elevations[i] = rowDist === 0 ? val * 0.85 : val * 0.25
          states[i] = isHead ? 2 : rowDist === 0 ? 1 : 3
          applyTileAt(i, isHead ? Math.max(0.85, frontierAccent) : rowDist === 0 ? frontierAccent * 0.35 : 0)
        }
      }

      batch.markDirty(0, tileCount * INSTANCE_STRIDE_FLOATS)
    }

    const getTileWorldPosition: TensorMatrixHandle["getTileWorldPosition"] = (
      index,
      out,
      offset = 0
    ) => {
      if (!Number.isFinite(index)) return false
      const idx = Math.floor(index)
      if (idx < 0 || idx >= tileCount) return false
      const h = baseHeight + clamp(elevations[idx]!, 0, 2.0) * maxElevation
      xf.transformPoint(out, offset, tilePosX[idx]!, tilePosY[idx]! + h, tilePosZ[idx]!)
      return true
    }

    const setVisible: TensorMatrixHandle["setVisible"] = (v) => {
      batch.setVisible(v)
      if (strokeBatch) strokeBatch.setVisible(v)
    }

    const handle: TensorMatrixHandle = {
      entity,
      batch,
      strokeBatch,
      rows,
      cols,
      depth,
      tileCount,
      intensities,
      elevations,
      states,
      setTileIntensity,
      setTileGrid,
      writeTiles,
      setHighlightBand,
      stepWavefront,
      getTileWorldPosition,
      setVisible
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    return handle
  })

// ============================================================================
// 2. ExpertField — Dark-core mini-pylon grid (2 instanced draw calls) + Bézier routing
// ============================================================================

export interface ExpertFieldProps {
  /** Grid rows along local X (default `16`). */
  readonly rows?: number | undefined
  /** Grid columns along local Z (default `8`). */
  readonly cols?: number | undefined
  /** Center-to-center spacing along local X (default `0.34`). */
  readonly cellSpacingX?: number | undefined
  /** Center-to-center spacing along local Z (default `0.34`). */
  readonly cellSpacingZ?: number | undefined
  /** Footprint width/depth of each mini-pylon (default `0.22`). */
  readonly pillarWidth?: number | undefined
  /** Resting height of inactive mini-pylons (default `0.10`). */
  readonly minHeight?: number | undefined
  /** Additional vertical lift proportional to active routing weight (default `1.65`). */
  readonly maxHeight?: number | undefined
  /** Additional vertical lift reflecting accumulated persistence heatmap (default `0.24`). */
  readonly persistenceHeight?: number | undefined
  /** Exponential half-life in milliseconds for persistence heatmap decay (default `1800`). */
  readonly decayHalfLifeMs?: number | undefined
  /** Gain applied when accumulating active routing weights into persistence (default `0.85`). */
  readonly persistenceGain?: number | undefined
  /** Local-space origin of incoming routing Bézier arcs. */
  readonly routerOrigin?: Vec3Tuple | undefined
  /** Local-space destination of outgoing gather Bézier arcs. */
  readonly gatherTarget?: Vec3Tuple | undefined
  /** Vertical control-point arch lift for routing Bézier curves (default `0.75`). */
  readonly arcLift?: number | undefined
  /** Number of stroke segments per cubic Bézier arc (default `8`). */
  readonly arcSegments?: number | undefined
  /** Maximum concurrent active routing arcs stored/drawn per update (default `32`). */
  readonly maxActiveRoutes?: number | undefined
  /** Dark-core matte face shade (default `0.008` matching The Grid). */
  readonly faceShade?: number | undefined
  /** Sparse accent mix on active experts & incoming routing beams (default `0.78`). */
  readonly accentMix?: number | undefined
  /** Active highlight & incoming arc RGBA color (default Grid Cyan). */
  readonly accentColor?: RgbaTuple | undefined
  /** Outgoing gather arc RGBA color (default Grid White). */
  readonly gatherColor?: RgbaTuple | undefined
  /** Force pure monochrome greyscale output (default `false`). */
  readonly monochrome?: boolean | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly visible?: boolean | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: ExpertFieldHandle, frame: FrameState) => void) | undefined
}

export interface ExpertFieldHandle {
  readonly entity: EntityHandle
  readonly coreBatch: InstancedBatch
  readonly glowBatch: InstancedBatch
  readonly strokeBatch: StrokeBatch
  readonly rows: number
  readonly cols: number
  readonly expertCount: number
  readonly decayHalfLifeMs: number
  readonly activeWeights: Float32Array
  readonly persistence: Float32Array
  readonly pillarHeights: Float32Array
  /**
   * Zero-alloc sparse routing update. Bounds-clamps safely (ignoring out-of-range IDs),
   * elevates active pillars proportional to weights, emits weighted cubic Bézier arcs
   * (`routerOrigin` -> active experts -> `gatherTarget`), and updates the persistence heatmap.
   * Returns the number of valid in-range expert routes applied.
   */
  readonly updateRouting: (
    activeIds: ArrayLike<number>,
    weights: ArrayLike<number>,
    count: number
  ) => number
  /**
   * Zero-alloc strictly monotonic exponential persistence decay step (`expDecay` with `decayHalfLifeMs`).
   * Optional `pulseElapsedSec` advances traveling pulse packets along active routing arcs.
   */
  readonly stepDecay: (dtMs: number, pulseElapsedSec?: number) => void
  readonly setEndpoints: (routerOrigin: Vec3Tuple, gatherTarget: Vec3Tuple) => void
  readonly getExpertTopAnchor: (expertId: number, out: MutableVec3, offset?: number) => boolean
  readonly activeRouteCount: () => number
  readonly resetPersistence: () => void
  readonly setVisible: (visible: boolean) => void
}

export const ExpertField = (
  props: ExpertFieldProps = {}
): Effect.Effect<ExpertFieldHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const rows = clampInt(props.rows ?? 16, 1, 128)
    const cols = clampInt(props.cols ?? 8, 1, 128)
    const expertCount = rows * cols
    const cellSpacingX = Math.max(0.05, props.cellSpacingX ?? 0.34)
    const cellSpacingZ = Math.max(0.05, props.cellSpacingZ ?? 0.34)
    const pillarWidth = Math.max(0.02, props.pillarWidth ?? 0.22)
    const minHeight = Math.max(0.02, props.minHeight ?? 0.1)
    const maxHeight = Math.max(0.05, props.maxHeight ?? 1.65)
    const persistenceHeight = Math.max(0, props.persistenceHeight ?? 0.24)
    const decayHalfLifeMs = Math.max(1, props.decayHalfLifeMs ?? 1800)
    const persistenceGain = clamp(props.persistenceGain ?? 0.85, 0, 2)
    const arcLift = Math.max(0.05, props.arcLift ?? 0.75)
    const arcSegments = clampInt(props.arcSegments ?? 8, 2, 24)
    const maxActiveRoutes = clampInt(props.maxActiveRoutes ?? Math.min(expertCount, 32), 1, Math.max(1, Math.min(expertCount, 128)))
    const faceShade = clamp(props.faceShade ?? DEFAULT_DARK_CORE_SHADE, 0, 0.25)
    const monochrome = props.monochrome ?? false
    const accentMix = monochrome ? 0 : clamp(props.accentMix ?? 0.78, 0, 1)
    const accentColor = monochrome ? DEFAULT_WHITE : (props.accentColor ?? GRID_ACCENT_CYAN)
    const gatherColor = props.gatherColor ?? DEFAULT_WHITE
    const visible = props.visible ?? true
    const label = props.label ?? `expert-field.${rows}x${cols}`

    const fieldW = (rows - 1) * cellSpacingX
    const fieldD = (cols - 1) * cellSpacingZ

    const defaultRouter: Vec3Tuple = [0, minHeight + maxHeight * 0.75, -(fieldD * 0.5 + 1.15)]
    const defaultGather: Vec3Tuple = [0, minHeight + maxHeight * 0.75, fieldD * 0.5 + 1.15]
    const routerOrigin = new Float32Array(props.routerOrigin ?? defaultRouter)
    const gatherTarget = new Float32Array(props.gatherTarget ?? defaultGather)

    const xf = createTransformHelper(props.position, props.rotation, props.scale)
    const entity = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })

    const geom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, WHITE_BOX_FACES))
    const coreGpuBuf = yield* gpu.createInstanceBuffer(`${label}.core`, expertCount)
    const glowGpuBuf = yield* gpu.createInstanceBuffer(`${label}.glow`, expertCount)

    const coreBatch = yield* world.createInstancedBatch({
      label: `${label}.core`,
      geometryHandleId: geom.id,
      capacity: expertCount,
      gpuBufferHandleId: coreGpuBuf.id,
      visible
    })
    const glowBatch = yield* world.createInstancedBatch({
      label: `${label}.glow`,
      geometryHandleId: geom.id,
      capacity: expertCount,
      gpuBufferHandleId: glowGpuBuf.id,
      visible
    })

    const maxStrokeSegs = maxActiveRoutes * arcSegments * 2 + 12
    const strokeBatch = yield* world.createStrokeBatch({
      label: `${label}.routes`,
      maxSegments: maxStrokeSegs,
      space: "world3d",
      visible
    })

    const activeWeights = new Float32Array(expertCount)
    const activeQueued = new Uint8Array(expertCount)
    const persistence = new Float32Array(expertCount)
    const pillarHeights = new Float32Array(expertCount)
    const cellPosX = new Float32Array(expertCount)
    const cellPosZ = new Float32Array(expertCount)
    const activeIdScratch = new Int32Array(maxActiveRoutes)
    const activeWeightScratch = new Float32Array(maxActiveRoutes)
    const rgbaScratch = new Float32Array(4)

    let routeCount = 0
    let lastPulsePhase = 0

    for (let i = 0; i < expertCount; i++) {
      const rIdx = Math.floor(i / cols)
      const cIdx = i - rIdx * cols
      cellPosX[i] = -fieldW * 0.5 + rIdx * cellSpacingX
      cellPosZ[i] = -fieldD * 0.5 + cIdx * cellSpacingZ
    }

    const coreData = coreBatch.data
    const glowData = glowBatch.data
    const glowWidth = pillarWidth * 1.04

    const applyAllPillars = (): void => {
      for (let i = 0; i < expertCount; i++) {
        const o = i * INSTANCE_STRIDE_FLOATS
        const w = activeWeights[i]!
        const p = persistence[i]!
        const totalH = minHeight + clamp(w, 0, 2) * maxHeight + clamp(p, 0, 1) * persistenceHeight
        pillarHeights[i] = totalH

        const crownH = Math.max(0.025, Math.min(totalH * 0.34, 0.035 + w * 0.32 + p * 0.09))
        const coreH = Math.max(0.015, totalH - crownH)
        const cx = cellPosX[i]!
        const cz = cellPosZ[i]!

        // Dark-core depth-writing matte pillar
        xf.writeInstanceMatrix(coreData, o, cx, coreH * 0.5, cz, 0, 0, 0, pillarWidth, coreH, pillarWidth)
        coreData[o + 16] = faceShade
        coreData[o + 17] = faceShade
        coreData[o + 18] = faceShade
        coreData[o + 19] = 1.0
        coreData[o + 20] = 1.0
        coreData[o + 21] = INSTANCE_FLAG_UNLIT
        coreData[o + 22] = entity.id
        coreData[o + 23] = i

        // Glowing crown & persistence highlight pillar cap
        xf.writeInstanceMatrix(
          glowData,
          o,
          cx,
          totalH - crownH * 0.5,
          cz,
          0,
          0,
          0,
          glowWidth,
          crownH,
          glowWidth
        )
        const heat = clamp(0.1 + p * 0.65 + w * 1.55, 0.08, 2.4)
        const mix = monochrome ? 0 : clamp(w * 1.15 + p * 0.25, 0, 1) * accentMix
        monochromeHeatRgba(rgbaScratch, 0, heat, mix, 1.0, accentColor)
        glowData[o + 16] = rgbaScratch[0]!
        glowData[o + 17] = rgbaScratch[1]!
        glowData[o + 18] = rgbaScratch[2]!
        glowData[o + 19] = 1.0
        glowData[o + 20] = 0.45 + heat * 0.9
        glowData[o + 21] =
          w > 0.001 ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT
        glowData[o + 22] = entity.id
        glowData[o + 23] = i
      }
      coreBatch.markDirty(0, expertCount * INSTANCE_STRIDE_FLOATS)
      glowBatch.markDirty(0, expertCount * INSTANCE_STRIDE_FLOATS)
    }

    const pushCubicBezier = (
      writer: StrokeBufferWriter,
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      x2: number,
      y2: number,
      z2: number,
      x3: number,
      y3: number,
      z3: number,
      rgba: RgbaTuple,
      corePx: number,
      glowPx: number,
      lightA: number,
      lightB: number,
      pulsePhase: number
    ): void => {
      const r = rgba[0]
      const g = rgba[1]
      const b = rgba[2]
      const a = rgba[3]
      let prevX = x0
      let prevY = y0
      let prevZ = z0
      for (let s = 1; s <= arcSegments; s++) {
        const t = s / arcSegments
        const u = 1 - t
        const u2 = u * u
        const t2 = t * t
        const b0 = u2 * u
        const b1 = 3 * u2 * t
        const b2 = 3 * u * t2
        const b3 = t2 * t
        const nx = b0 * x0 + b1 * x1 + b2 * x2 + b3 * x3
        const ny = b0 * y0 + b1 * y1 + b2 * y2 + b3 * y3
        const nz = b0 * z0 + b1 * z1 + b2 * z2 + b3 * z3
        const segLightA = lerp(lightA, lightB, (s - 1) / arcSegments)
        const segLightB = lerp(lightA, lightB, t)
        xf.pushStroke3d(
          writer,
          prevX,
          prevY,
          prevZ,
          nx,
          ny,
          nz,
          r,
          g,
          b,
          a,
          corePx,
          glowPx,
          segLightA,
          segLightB,
          MODE_PULSE,
          pulsePhase
        )
        prevX = nx
        prevY = ny
        prevZ = nz
      }
    }

    const rebuildRoutingStrokes = (pulsePhase: number): void => {
      const writer = strokeBatch.writer
      writer.reset()

      const rx = routerOrigin[0]!
      const ry = routerOrigin[1]!
      const rz = routerOrigin[2]!
      const gx = gatherTarget[0]!
      const gy = gatherTarget[1]!
      const gz = gatherTarget[2]!

      // Subtle router & gather terminal diamonds (4 segments total)
      const rCross = 0.16
      xf.pushStroke3d(
        writer,
        rx - rCross,
        ry,
        rz,
        rx + rCross,
        ry,
        rz,
        accentColor[0],
        accentColor[1],
        accentColor[2],
        1.0,
        0.9,
        3.6,
        1.25,
        1.25,
        MODE_SOLID
      )
      xf.pushStroke3d(
        writer,
        rx,
        ry - rCross,
        rz,
        rx,
        ry + rCross,
        rz,
        accentColor[0],
        accentColor[1],
        accentColor[2],
        1.0,
        0.9,
        3.6,
        1.25,
        1.25,
        MODE_SOLID
      )
      xf.pushStroke3d(
        writer,
        gx - rCross,
        gy,
        gz,
        gx + rCross,
        gy,
        gz,
        gatherColor[0],
        gatherColor[1],
        gatherColor[2],
        1.0,
        0.9,
        3.6,
        1.1,
        1.1,
        MODE_SOLID
      )
      xf.pushStroke3d(
        writer,
        gx,
        gy - rCross,
        gz,
        gx,
        gy + rCross,
        gz,
        gatherColor[0],
        gatherColor[1],
        gatherColor[2],
        1.0,
        0.9,
        3.6,
        1.1,
        1.1,
        MODE_SOLID
      )

      for (let k = 0; k < routeCount; k++) {
        const id = activeIdScratch[k]!
        const w = clamp(activeWeightScratch[k]!, 0, 1.5)
        const ex = cellPosX[id]!
        const ey = pillarHeights[id]!
        const ez = cellPosZ[id]!

        const lift = arcLift * (0.7 + 0.55 * clamp(w, 0, 1))
        const corePx = 0.65 + 0.7 * clamp(w, 0, 1)
        const glowPx = 3.0 + 3.2 * clamp(w, 0, 1)
        const peakLight = 0.9 + 1.5 * clamp(w, 0, 1)
        const inPulse = wrapUnit(pulsePhase + k * 0.08)
        const outPulse = wrapUnit(pulsePhase + 0.45 + k * 0.08)

        // Incoming cubic Bézier: routerOrigin -> active expert top
        const inPeakY = Math.max(ry, ey) + lift
        pushCubicBezier(
          writer,
          rx,
          ry,
          rz,
          lerp(rx, ex, 0.28),
          inPeakY,
          lerp(rz, ez, 0.28),
          lerp(rx, ex, 0.76),
          inPeakY * 0.92,
          lerp(rz, ez, 0.76),
          ex,
          ey,
          ez,
          accentColor,
          corePx,
          glowPx,
          peakLight * 0.85,
          peakLight * 1.15,
          inPulse
        )

        // Outgoing cubic Bézier: active expert top -> gatherTarget
        const outPeakY = Math.max(ey, gy) + lift * 0.85
        pushCubicBezier(
          writer,
          ex,
          ey,
          ez,
          lerp(ex, gx, 0.24),
          outPeakY * 0.92,
          lerp(ez, gz, 0.24),
          lerp(ex, gx, 0.72),
          outPeakY,
          lerp(ez, gz, 0.72),
          gx,
          gy,
          gz,
          gatherColor,
          corePx * 0.9,
          glowPx * 0.9,
          peakLight,
          peakLight * 0.8,
          outPulse
        )
      }

      writer.markDirty(0, writer.count)
    }

    // Initial render state
    applyAllPillars()
    coreBatch.setCount(expertCount)
    glowBatch.setCount(expertCount)
    rebuildRoutingStrokes(0)

    const updateRouting: ExpertFieldHandle["updateRouting"] = (activeIds, weights, count) => {
      const n = Math.max(
        0,
        Math.min(Math.floor(Number.isFinite(count) ? count : 0), activeIds.length, weights.length)
      )
      activeWeights.fill(0)
      activeQueued.fill(0)
      routeCount = 0
      let applied = 0

      for (let k = 0; k < n; k++) {
        const rawId = activeIds[k]!
        if (!Number.isFinite(rawId)) continue
        const id = Math.floor(rawId)
        if (id < 0 || id >= expertCount) continue
        const rawW = weights[k]!
        const w = Number.isFinite(rawW) && rawW > 0 ? rawW : 0
        activeWeights[id] = Math.min(2.0, activeWeights[id]! + w)
        if (w > 0) {
          const prevP = persistence[id]!
          const clampedW = clamp(w, 0, 1)
          persistence[id] = clamp(
            Math.max(prevP, clampedW) + clampedW * persistenceGain * (1 - prevP),
            0,
            1
          )
          if (activeQueued[id] === 0 && routeCount < maxActiveRoutes) {
            activeQueued[id] = 1
            activeIdScratch[routeCount] = id
            activeWeightScratch[routeCount] = activeWeights[id]!
            routeCount++
          } else if (activeQueued[id] === 1) {
            for (let r = 0; r < routeCount; r++) {
              if (activeIdScratch[r] === id) {
                activeWeightScratch[r] = activeWeights[id]!
                break
              }
            }
          }
        }
        applied++
      }

      applyAllPillars()
      rebuildRoutingStrokes(lastPulsePhase)
      return applied
    }

    const stepDecay: ExpertFieldHandle["stepDecay"] = (dtMs, pulseElapsedSec) => {
      if (Number.isFinite(dtMs) && dtMs > 0) {
        for (let i = 0; i < expertCount; i++) {
          const prev = persistence[i]!
          if (prev > 0) {
            const next = expDecay(prev, 0, dtMs, decayHalfLifeMs)
            persistence[i] = next < prev ? next : 0
          }
        }
        applyAllPillars()
      }
      if (pulseElapsedSec !== undefined && Number.isFinite(pulseElapsedSec)) {
        lastPulsePhase = wrapUnit(pulseElapsedSec * 1.15)
        rebuildRoutingStrokes(lastPulsePhase)
      }
    }

    const setEndpoints: ExpertFieldHandle["setEndpoints"] = (nextRouter, nextGather) => {
      routerOrigin[0] = nextRouter[0]
      routerOrigin[1] = nextRouter[1]
      routerOrigin[2] = nextRouter[2]
      gatherTarget[0] = nextGather[0]
      gatherTarget[1] = nextGather[1]
      gatherTarget[2] = nextGather[2]
      rebuildRoutingStrokes(lastPulsePhase)
    }

    const getExpertTopAnchor: ExpertFieldHandle["getExpertTopAnchor"] = (
      expertId,
      out,
      offset = 0
    ) => {
      if (!Number.isFinite(expertId)) return false
      const id = Math.floor(expertId)
      if (id < 0 || id >= expertCount) return false
      xf.transformPoint(out, offset, cellPosX[id]!, pillarHeights[id]!, cellPosZ[id]!)
      return true
    }

    const resetPersistence: ExpertFieldHandle["resetPersistence"] = () => {
      persistence.fill(0)
      applyAllPillars()
    }

    const setVisible: ExpertFieldHandle["setVisible"] = (v) => {
      coreBatch.setVisible(v)
      glowBatch.setVisible(v)
      strokeBatch.setVisible(v)
    }

    const handle: ExpertFieldHandle = {
      entity,
      coreBatch,
      glowBatch,
      strokeBatch,
      rows,
      cols,
      expertCount,
      decayHalfLifeMs,
      activeWeights,
      persistence,
      pillarHeights,
      updateRouting,
      stepDecay,
      setEndpoints,
      getExpertTopAnchor,
      activeRouteCount: () => routeCount,
      resetPersistence,
      setVisible
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    return handle
  })

// ============================================================================
// 3. AttentionArcs — Parabolic local/global chords + cached-prefix wall (0 mesh draws)
// ============================================================================

export interface AttentionArcsProps {
  /** Maximum sequence length compressed onto the world-space token rail (default `4096`). */
  readonly maxTokens?: number | undefined
  /** Local sliding-window width in tokens (default `1024`). */
  readonly windowLen?: number | undefined
  /** Number of logical attention slots/tracks (default `16`). */
  readonly slotCount?: number | undefined
  /** Default cadence for global full-context slots when `globalSlots` is omitted (default `6`, `0` = all local). */
  readonly globalStride?: number | undefined
  /** Optional explicit list of global full-context slot indices. */
  readonly globalSlots?: ReadonlyArray<number> | undefined
  /** World-space length of the token axis rail along local X (default `8.0`). */
  readonly railLength?: number | undefined
  /** Optional Z-axis depth spread across slots (default `0.0`). */
  readonly slotSpreadZ?: number | undefined
  /** Maximum parabola apex altitude for local sliding-window chords (default `0.65`). */
  readonly localArcHeight?: number | undefined
  /** Maximum parabola apex altitude for global full-context chords (default `2.4`). */
  readonly globalArcHeight?: number | undefined
  /** Height of the solid luminous cached-prefix wall (default `0.42`). */
  readonly cachedWallHeight?: number | undefined
  /** Number of horizontal luminous stroke bands composing the cached-prefix wall (default `6`). */
  readonly cachedWallBands?: number | undefined
  /** Segments per local sliding-window parabolic chord (default `8`). */
  readonly localArcSegments?: number | undefined
  /** Segments per global full-context parabolic chord (default `12`). */
  readonly globalArcSegments?: number | undefined
  /** Maximum explicit arcs supported by `writeArcs` (default `Math.max(slotCount, 64)`). */
  readonly maxArcs?: number | undefined
  /** Local sliding-window chord color (default Grid Cyan). */
  readonly localColor?: RgbaTuple | undefined
  /** Global full-context chord color (default Grid White). */
  readonly globalColor?: RgbaTuple | undefined
  /** Solid luminous cached-prefix wall color. */
  readonly cachedWallColor?: RgbaTuple | undefined
  /** Token axis rail color. */
  readonly railColor?: RgbaTuple | undefined
  /** Force pure monochrome greyscale output (default `false`). */
  readonly monochrome?: boolean | undefined
  /** Initial active token position along `[0, maxTokens]` (default `0`). */
  readonly initialPos?: number | undefined
  /** Initial cached-prefix fraction in `[0, 1]` (default `0`). */
  readonly initialCachedFraction?: number | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly visible?: boolean | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: AttentionArcsHandle, frame: FrameState) => void) | undefined
}

export interface AttentionArcsHandle {
  readonly entity: EntityHandle
  readonly strokeBatch: StrokeBatch
  readonly maxTokens: number
  readonly windowLen: number
  readonly slotCount: number
  readonly railLength: number
  /**
   * Zero-alloc slot-driven update generating tight low-altitude local sliding-window chords
   * within `[pos - windowLen, pos]`, tall high-altitude global full-context chords spanning the
   * prompt prefix, and the solid luminous cached-prefix wall (`cachedFraction: 0..1`).
   */
  readonly setAttentionState: (
    currentPos: number,
    cachedFraction: number,
    pulsePhase?: number,
    slotGlobalMask?: ArrayLike<number> | null,
    slotWeights?: ArrayLike<number> | null
  ) => void
  /**
   * Zero-alloc explicit chord writer for custom token-pair attention spans.
   * `kinds[i] === 0` renders a local sliding-window arc; `kinds[i] >= 1` renders a global arc.
   */
  readonly writeArcs: (
    fromTokens: ArrayLike<number>,
    toTokens: ArrayLike<number>,
    weights: ArrayLike<number>,
    kinds: ArrayLike<number>,
    count: number,
    cachedFraction?: number,
    pulsePhase?: number
  ) => number
  /** Projects any token index onto its world-space rail position without allocating. */
  readonly tokenToWorldPosition: (tokenIndex: number, out: MutableVec3, offset?: number) => void
  readonly currentPos: () => number
  readonly cachedFraction: () => number
  readonly localArcCount: () => number
  readonly globalArcCount: () => number
  readonly cachedWallSegmentCount: () => number
  readonly maxLocalApexY: () => number
  readonly maxGlobalApexY: () => number
  readonly setVisible: (visible: boolean) => void
}

export const AttentionArcs = (
  props: AttentionArcsProps = {}
): Effect.Effect<AttentionArcsHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const parent = yield* resolveParentId(props.parent)

    const maxTokens = Math.max(1, Math.floor(props.maxTokens ?? 4096))
    const windowLen = Math.max(1, Math.min(maxTokens, Math.floor(props.windowLen ?? 1024)))
    const slotCount = clampInt(props.slotCount ?? 16, 1, 256)
    const globalStride = Math.max(0, Math.floor(props.globalStride ?? 6))
    const railLength = Math.max(0.5, props.railLength ?? 8.0)
    const slotSpreadZ = props.slotSpreadZ ?? 0
    const localArcHeight = Math.max(0.05, props.localArcHeight ?? 0.65)
    const globalArcHeight = Math.max(localArcHeight + 0.1, props.globalArcHeight ?? 2.4)
    const cachedWallHeight = Math.max(0.04, props.cachedWallHeight ?? 0.42)
    const cachedWallBands = clampInt(props.cachedWallBands ?? 6, 1, 24)
    const localArcSegments = clampInt(props.localArcSegments ?? 8, 3, 24)
    const globalArcSegments = clampInt(props.globalArcSegments ?? 12, 4, 32)
    const maxArcs = clampInt(props.maxArcs ?? Math.max(slotCount, 64), 1, 256)
    const monochrome = props.monochrome ?? false
    const localColor = monochrome ? DEFAULT_LIGHT : (props.localColor ?? GRID_ACCENT_CYAN)
    const globalColor = props.globalColor ?? DEFAULT_WHITE
    const cachedWallColor = monochrome
      ? DEFAULT_WHITE
      : (props.cachedWallColor ?? DEFAULT_CACHED_WALL)
    const railColor = props.railColor ?? DEFAULT_DIM
    const visible = props.visible ?? true
    const label = props.label ?? `attention-arcs.${slotCount}`

    const xf = createTransformHelper(props.position, props.rotation, props.scale)
    const entity = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })

    // Pre-build static global-slot lookup table (zero per-frame alloc)
    const defaultGlobalMask = new Uint8Array(slotCount)
    if (props.globalSlots !== undefined) {
      for (let i = 0; i < props.globalSlots.length; i++) {
        const idx = Math.floor(props.globalSlots[i]!)
        if (idx >= 0 && idx < slotCount) defaultGlobalMask[idx] = 1
      }
    } else if (globalStride > 0) {
      for (let s = 0; s < slotCount; s++) {
        if ((s + 1) % globalStride === 0) defaultGlobalMask[s] = 1
      }
    }

    const maxSegs = maxArcs * Math.max(localArcSegments, globalArcSegments) + cachedWallBands + 24
    const strokeBatch = yield* world.createStrokeBatch({
      label: `${label}.strokes`,
      maxSegments: maxSegs,
      space: "world3d",
      visible
    })

    const halfRail = railLength * 0.5
    const invMaxTokens = 1 / maxTokens

    let lastPos = 0
    let lastCachedFraction = 0
    let lastLocalArcs = 0
    let lastGlobalArcs = 0
    let lastCachedWallSegs = 0
    let lastMaxLocalApex = 0
    let lastMaxGlobalApex = 0

    const tokenToLocalX = (tokenIdx: number): number =>
      (clamp(tokenIdx, 0, maxTokens) * invMaxTokens - 0.5) * railLength

    const pushRailAndCachedWall = (
      writer: StrokeBufferWriter,
      pos: number,
      cachedFrac: number
    ): void => {
      // Base token axis rail
      xf.pushStroke3d(
        writer,
        -halfRail,
        0,
        0,
        halfRail,
        0,
        0,
        railColor[0],
        railColor[1],
        railColor[2],
        railColor[3],
        0.75,
        2.6,
        0.7,
        0.7,
        MODE_SOLID
      )

      // Solid luminous cached-prefix wall along [0..cachedFrac]
      const cf = clamp(cachedFrac, 0, 1)
      lastCachedWallSegs = 0
      if (cf > 1e-4) {
        const x0 = -halfRail
        const x1 = x0 + railLength * cf
        const wr = cachedWallColor[0]
        const wg = cachedWallColor[1]
        const wb = cachedWallColor[2]
        const wa = cachedWallColor[3]

        // Top & bottom glowing perimeter rails
        if (
          xf.pushStroke3d(writer, x0, 0.008, 0, x1, 0.008, 0, wr, wg, wb, wa, 0.95, 4.0, 1.2, 1.35, MODE_SOLID)
        ) {
          lastCachedWallSegs++
        }
        if (
          xf.pushStroke3d(
            writer,
            x0,
            cachedWallHeight,
            0,
            x1,
            cachedWallHeight,
            0,
            wr,
            wg,
            wb,
            wa,
            1.05,
            4.5,
            1.35,
            1.55,
            MODE_SOLID
          )
        ) {
          lastCachedWallSegs++
        }
        // Left anchor & bright luminous right prefix frontier cap
        if (
          xf.pushStroke3d(writer, x0, 0, 0, x0, cachedWallHeight, 0, wr, wg, wb, wa, 0.9, 3.8, 1.15, 1.15, MODE_SOLID)
        ) {
          lastCachedWallSegs++
        }
        if (
          xf.pushStroke3d(
            writer,
            x1,
            0,
            0,
            x1,
            cachedWallHeight,
            0,
            localColor[0],
            localColor[1],
            localColor[2],
            1.0,
            1.2,
            5.4,
            1.85,
            1.85,
            MODE_SOLID
          )
        ) {
          lastCachedWallSegs++
        }
        // Horizontal stacked luminous fill bands creating a solid glowing wall
        for (let b = 0; b < cachedWallBands; b++) {
          const y = ((b + 0.5) / cachedWallBands) * cachedWallHeight
          if (
            xf.pushStroke3d(writer, x0, y, 0, x1, y, 0, wr, wg, wb, wa * 0.72, 1.35, 4.8, 0.78, 0.95, MODE_SOLID)
          ) {
            lastCachedWallSegs++
          }
        }
      }

      // Active token cursor needle on the rail
      const xPos = tokenToLocalX(pos)
      xf.pushStroke3d(
        writer,
        xPos,
        0,
        0,
        xPos,
        Math.max(cachedWallHeight * 1.25, 0.35),
        0,
        localColor[0],
        localColor[1],
        localColor[2],
        1.0,
        1.1,
        5.0,
        1.75,
        1.75,
        MODE_SOLID
      )
    }

    const pushParabolicChord = (
      writer: StrokeBufferWriter,
      xA: number,
      xB: number,
      z: number,
      apexHeight: number,
      segCount: number,
      rgba: RgbaTuple,
      corePx: number,
      glowPx: number,
      light: number,
      modeCode: number,
      pulsePhase: number
    ): void => {
      const r = rgba[0]
      const g = rgba[1]
      const b = rgba[2]
      const a = rgba[3]
      let prevX = xA
      let prevY = 0
      for (let s = 1; s <= segCount; s++) {
        const t = s / segCount
        const nx = lerp(xA, xB, t)
        const ny = 4 * t * (1 - t) * apexHeight
        xf.pushStroke3d(
          writer,
          prevX,
          prevY,
          z,
          nx,
          ny,
          z,
          r,
          g,
          b,
          a,
          corePx,
          glowPx,
          light,
          light,
          modeCode,
          pulsePhase
        )
        prevX = nx
        prevY = ny
      }
    }

    const setAttentionState: AttentionArcsHandle["setAttentionState"] = (
      currentPos,
      cachedFraction,
      pulsePhase = 0,
      slotGlobalMask,
      slotWeights
    ) => {
      const pos = clamp(currentPos, 0, maxTokens)
      const cf = clamp(cachedFraction, 0, 1)
      lastPos = pos
      lastCachedFraction = cf
      lastLocalArcs = 0
      lastGlobalArcs = 0
      lastMaxLocalApex = 0
      lastMaxGlobalApex = 0

      const writer = strokeBatch.writer
      writer.reset()
      pushRailAndCachedWall(writer, pos, cf)

      if (pos <= 0) {
        writer.markDirty(0, writer.count)
        return
      }

      // Count active local vs global slots first (zero alloc)
      let totalLocal = 0
      let totalGlobal = 0
      for (let s = 0; s < slotCount; s++) {
        const isGlobal =
          slotGlobalMask != null && s < slotGlobalMask.length
            ? slotGlobalMask[s]! > 0.5
            : defaultGlobalMask[s] === 1
        if (isGlobal) totalGlobal++
        else totalLocal++
      }

      const xPos = tokenToLocalX(pos)
      const winStart = Math.max(0, pos - windowLen)
      const localSpanTokens = Math.max(1, pos - winStart)
      let localSeen = 0
      let globalSeen = 0

      for (let s = 0; s < slotCount; s++) {
        const w =
          slotWeights != null && s < slotWeights.length ? clamp(slotWeights[s]!, 0, 2) : 1.0
        if (w <= 0.01) continue

        const isGlobal =
          slotGlobalMask != null && s < slotGlobalMask.length
            ? slotGlobalMask[s]! > 0.5
            : defaultGlobalMask[s] === 1
        const zSlot = slotCount > 1 ? ((s / (slotCount - 1)) - 0.5) * slotSpreadZ : 0

        if (!isGlobal) {
          // Local sliding-window chord strictly inside [pos - windowLen, pos]
          const frac = totalLocal > 1 ? localSeen / (totalLocal - 1) : 0
          localSeen++
          const srcToken = clamp(
            winStart + frac * localSpanTokens * 0.85,
            winStart,
            Math.max(winStart, pos - 1)
          )
          const xSrc = tokenToLocalX(srcToken)
          const spanRatio = clamp((pos - srcToken) / Math.max(1, windowLen), 0.1, 1)
          const apex = localArcHeight * (0.4 + 0.6 * spanRatio) * (0.75 + 0.25 * clamp(w, 0, 1))
          if (apex > lastMaxLocalApex) lastMaxLocalApex = apex
          pushParabolicChord(
            writer,
            xSrc,
            xPos,
            zSlot,
            apex,
            localArcSegments,
            localColor,
            0.55 + 0.35 * clamp(w, 0, 1),
            2.4 + 1.8 * clamp(w, 0, 1),
            0.65 + 0.9 * clamp(w, 0, 1),
            MODE_SOLID,
            0
          )
          lastLocalArcs++
        } else {
          // Global full-context chord spanning the prompt prefix [0..pos]
          const frac = totalGlobal > 1 ? globalSeen / (totalGlobal - 1) : 0
          globalSeen++
          const prefixAnchorMax = Math.max(0, pos * 0.65)
          const srcToken = clamp(frac * prefixAnchorMax, 0, Math.max(0, pos - 1))
          const xSrc = tokenToLocalX(srcToken)
          const spanRatio = clamp((pos - srcToken) / Math.max(1, pos), 0.2, 1)
          const apex = globalArcHeight * (0.62 + 0.38 * spanRatio) * (0.8 + 0.2 * clamp(w, 0, 1))
          if (apex > lastMaxGlobalApex) lastMaxGlobalApex = apex
          pushParabolicChord(
            writer,
            xSrc,
            xPos,
            zSlot,
            apex,
            globalArcSegments,
            globalColor,
            0.8 + 0.45 * clamp(w, 0, 1),
            3.6 + 2.4 * clamp(w, 0, 1),
            0.95 + 1.15 * clamp(w, 0, 1),
            MODE_PULSE,
            wrapUnit(pulsePhase + frac * 0.25)
          )
          lastGlobalArcs++
        }
      }

      writer.markDirty(0, writer.count)
    }

    const writeArcs: AttentionArcsHandle["writeArcs"] = (
      fromTokens,
      toTokens,
      weights,
      kinds,
      count,
      cachedFraction = lastCachedFraction,
      pulsePhase = 0
    ) => {
      const n = Math.max(
        0,
        Math.min(
          Math.floor(Number.isFinite(count) ? count : 0),
          maxArcs,
          fromTokens.length,
          toTokens.length,
          weights.length,
          kinds.length
        )
      )
      const cf = clamp(cachedFraction, 0, 1)
      lastCachedFraction = cf
      lastLocalArcs = 0
      lastGlobalArcs = 0
      lastMaxLocalApex = 0
      lastMaxGlobalApex = 0

      // Determine max target token for cursor needle
      let maxTo = 0
      for (let i = 0; i < n; i++) {
        const to = clamp(toTokens[i]!, 0, maxTokens)
        if (to > maxTo) maxTo = to
      }
      lastPos = maxTo

      const writer = strokeBatch.writer
      writer.reset()
      pushRailAndCachedWall(writer, maxTo, cf)

      let emitted = 0
      for (let i = 0; i < n; i++) {
        const rawW = weights[i]!
        const w = Number.isFinite(rawW) && rawW > 0 ? clamp(rawW, 0, 2) : 0
        if (w <= 0.01) continue

        const isGlobal = kinds[i]! >= 0.5
        const toTok = clamp(toTokens[i]!, 0, maxTokens)
        const rawFrom = clamp(fromTokens[i]!, 0, maxTokens)
        const fromTok = isGlobal ? rawFrom : clamp(rawFrom, Math.max(0, toTok - windowLen), toTok)
        const xA = tokenToLocalX(fromTok)
        const xB = tokenToLocalX(toTok)
        const span = Math.abs(toTok - fromTok)
        const zSlot = n > 1 ? ((i / (n - 1)) - 0.5) * slotSpreadZ : 0

        if (!isGlobal) {
          const spanRatio = clamp(span / Math.max(1, windowLen), 0.12, 1)
          const apex = localArcHeight * (0.4 + 0.6 * spanRatio)
          if (apex > lastMaxLocalApex) lastMaxLocalApex = apex
          pushParabolicChord(
            writer,
            xA,
            xB,
            zSlot,
            apex,
            localArcSegments,
            localColor,
            0.55 + 0.35 * clamp(w, 0, 1),
            2.4 + 1.8 * clamp(w, 0, 1),
            0.65 + 0.9 * clamp(w, 0, 1),
            MODE_SOLID,
            0
          )
          lastLocalArcs++
        } else {
          const spanRatio = clamp(span / Math.max(1, maxTokens), 0.25, 1)
          const apex = globalArcHeight * (0.62 + 0.38 * spanRatio)
          if (apex > lastMaxGlobalApex) lastMaxGlobalApex = apex
          pushParabolicChord(
            writer,
            xA,
            xB,
            zSlot,
            apex,
            globalArcSegments,
            globalColor,
            0.8 + 0.45 * clamp(w, 0, 1),
            3.6 + 2.4 * clamp(w, 0, 1),
            0.95 + 1.15 * clamp(w, 0, 1),
            MODE_PULSE,
            wrapUnit(pulsePhase + (i / Math.max(1, n)) * 0.25)
          )
          lastGlobalArcs++
        }
        emitted++
      }

      writer.markDirty(0, writer.count)
      return emitted
    }

    const tokenToWorldPosition: AttentionArcsHandle["tokenToWorldPosition"] = (
      tokenIndex,
      out,
      offset = 0
    ) => {
      xf.transformPoint(out, offset, tokenToLocalX(tokenIndex), 0, 0)
    }

    const setVisible: AttentionArcsHandle["setVisible"] = (v) => {
      strokeBatch.setVisible(v)
    }

    // Populate initial state immediately
    setAttentionState(props.initialPos ?? 0, props.initialCachedFraction ?? 0, 0)

    const handle: AttentionArcsHandle = {
      entity,
      strokeBatch,
      maxTokens,
      windowLen,
      slotCount,
      railLength,
      setAttentionState,
      writeArcs,
      tokenToWorldPosition,
      currentPos: () => lastPos,
      cachedFraction: () => lastCachedFraction,
      localArcCount: () => lastLocalArcs,
      globalArcCount: () => lastGlobalArcs,
      cachedWallSegmentCount: () => lastCachedWallSegs,
      maxLocalApexY: () => lastMaxLocalApex,
      maxGlobalApexY: () => lastMaxGlobalApex,
      setVisible
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    return handle
  })

// ============================================================================
// 4. RingCylinder — Segmented cylindrical ring buffer (1-2 instanced draw calls)
// ============================================================================

export interface RingCylinderProps {
  /** Number of discrete circumferential segments per ring (default `32`). */
  readonly segments?: number | undefined
  /** Number of stacked vertical rings (default `4`). */
  readonly rings?: number | undefined
  /** Cylinder radius in world units (default `1.35`). */
  readonly radius?: number | undefined
  /** Height of each stacked ring tier (default `0.24`). */
  readonly ringHeight?: number | undefined
  /** Vertical gap between stacked rings (default `0.06`). */
  readonly ringGap?: number | undefined
  /** Radial wall thickness of each ring segment (default `0.12`). */
  readonly segmentThickness?: number | undefined
  /** Fractional gap between adjacent circumferential segments in `[0, 0.5]` (default `0.12`). */
  readonly segmentGapFraction?: number | undefined
  /** Maximum number of discrete snapshot checkpoint markers (default `16`). */
  readonly maxSnapshots?: number | undefined
  /** Initial fill fraction in `[0, 1]` (default `0`). */
  readonly initialFillFraction?: number | undefined
  /** Initial circular wrap pointer in `[0, 1)` (default `0`). */
  readonly initialWrapPointer?: number | undefined
  /** Initial cached fraction in `[0, fillFraction]` (default `0`). */
  readonly initialCachedFraction?: number | undefined
  /** Optional initial normalized snapshot checkpoint positions (`0..1`). */
  readonly initialSnapshots?: ArrayLike<number> | undefined
  /** Render crisp top/bottom cylinder rim & pointer wireframes in shared `StrokeBatch` (default `true`). */
  readonly showRims?: boolean | undefined
  /** Cached segment RGBA color (default steady Grid White). */
  readonly cachedColor?: RgbaTuple | undefined
  /** Active write-tail segment RGBA color (default Grid Cyan). */
  readonly activeColor?: RgbaTuple | undefined
  /** Free/unallocated segment RGBA color (default dim dark grey). */
  readonly freeColor?: RgbaTuple | undefined
  /** Snapshot checkpoint marker RGBA color (default Grid White). */
  readonly snapshotColor?: RgbaTuple | undefined
  /** Circular wrap-pointer marker RGBA color (default Grid Cyan). */
  readonly pointerColor?: RgbaTuple | undefined
  /** Force pure monochrome greyscale output (default `false`). */
  readonly monochrome?: boolean | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly visible?: boolean | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: RingCylinderHandle, frame: FrameState) => void) | undefined
}

export interface RingCylinderHandle {
  readonly entity: EntityHandle
  readonly segmentBatch: InstancedBatch
  readonly markerBatch: InstancedBatch
  readonly strokeBatch: StrokeBatch | null
  readonly segments: number
  readonly rings: number
  readonly totalSegments: number
  readonly maxSnapshots: number
  /** Per-segment state code: `0 = free`, `1 = cached`, `2 = active`. */
  readonly segmentStates: Uint8Array
  readonly segmentIntensities: Float32Array
  /** Zero-alloc ring buffer state updater supporting circular wrap-around and discrete snapshots. */
  readonly updateRing: (
    fillFraction: number,
    wrapPointer: number,
    cachedFraction?: number,
    snapshots?: ArrayLike<number> | null,
    snapshotCount?: number
  ) => void
  /** Zero-alloc standalone snapshot checkpoint marker updater. Returns active marker count. */
  readonly setSnapshots: (snapshots: ArrayLike<number>, count?: number) => number
  readonly getFillFraction: () => number
  readonly getWrapPointer: () => number
  readonly getCachedFraction: () => number
  readonly getSnapshotCount: () => number
  readonly getSnapshotPosition: (index: number) => number
  readonly getPointerWorldPosition: (out: MutableVec3, offset?: number) => void
  readonly setVisible: (visible: boolean) => void
}

export const RingCylinder = (
  props: RingCylinderProps = {}
): Effect.Effect<RingCylinderHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const segments = clampInt(props.segments ?? 32, 4, 256)
    const rings = clampInt(props.rings ?? 4, 1, 32)
    const totalSegments = segments * rings
    const radius = Math.max(0.15, props.radius ?? 1.35)
    const ringHeight = Math.max(0.03, props.ringHeight ?? 0.24)
    const ringGap = Math.max(0, props.ringGap ?? 0.06)
    const segmentThickness = Math.max(0.02, props.segmentThickness ?? 0.12)
    const segmentGapFraction = clamp(props.segmentGapFraction ?? 0.12, 0, 0.5)
    const maxSnapshots = clampInt(props.maxSnapshots ?? 16, 1, 128)
    const showRims = props.showRims ?? true
    const monochrome = props.monochrome ?? false
    const cachedColor = props.cachedColor ?? DEFAULT_WHITE
    const activeColor = monochrome ? DEFAULT_WHITE : (props.activeColor ?? GRID_ACCENT_CYAN)
    const freeColor = props.freeColor ?? DEFAULT_FREE
    const snapshotColor = props.snapshotColor ?? DEFAULT_WHITE
    const pointerColor = monochrome ? DEFAULT_WHITE : (props.pointerColor ?? GRID_ACCENT_CYAN)
    const visible = props.visible ?? true
    const label = props.label ?? `ring-cylinder.${segments}x${rings}`

    const xf = createTransformHelper(props.position, props.rotation, props.scale)
    const entity = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })

    const geom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, WHITE_BOX_FACES))
    const segGpuBuf = yield* gpu.createInstanceBuffer(`${label}.segments`, totalSegments)
    const markerGpuBuf = yield* gpu.createInstanceBuffer(`${label}.markers`, maxSnapshots + 1)

    const segmentBatch = yield* world.createInstancedBatch({
      label: `${label}.segments`,
      geometryHandleId: geom.id,
      capacity: totalSegments,
      gpuBufferHandleId: segGpuBuf.id,
      visible
    })
    const markerBatch = yield* world.createInstancedBatch({
      label: `${label}.markers`,
      geometryHandleId: geom.id,
      capacity: maxSnapshots + 1,
      gpuBufferHandleId: markerGpuBuf.id,
      visible
    })
    const strokeBatch = showRims
      ? yield* world.createStrokeBatch({
          label: `${label}.rims`,
          maxSegments: segments * 2 + 8,
          space: "world3d",
          visible
        })
      : null

    const ringPitch = ringHeight + ringGap
    const totalHeight = rings * ringPitch - ringGap
    const chordLen = ((TWO_PI * radius) / segments) * (1 - segmentGapFraction)
    const markerRadius = radius + segmentThickness * 0.72

    const segmentStates = new Uint8Array(totalSegments)
    const segmentIntensities = new Float32Array(totalSegments)
    const snapshotPositions = new Float32Array(maxSnapshots)

    // Precompute segment geometry once so hot updates perform zero trig
    const segData = segmentBatch.data
    for (let r = 0; r < rings; r++) {
      const ly = r * ringPitch + ringHeight * 0.5
      for (let s = 0; s < segments; s++) {
        const idx = r * segments + s
        const angle = ((s + 0.5) / segments) * TWO_PI
        const lx = Math.cos(angle) * radius
        const lz = Math.sin(angle) * radius
        // Box local X = radial thickness, local Y = ringHeight, local Z = tangent chord length
        xf.writeInstanceMatrix(
          segData,
          idx * INSTANCE_STRIDE_FLOATS,
          lx,
          ly,
          lz,
          0,
          -angle,
          0,
          segmentThickness,
          ringHeight,
          chordLen
        )
      }
    }
    segmentBatch.setCount(totalSegments)

    let currentFill = 0
    let currentWrapPointer = 0
    let currentCached = 0
    let currentSnapshotCount = 0

    const pointerLocal = new Float32Array(3)
    const markerData = markerBatch.data

    const computeMarkerPos = (uWrapped: number, outLocal: Float32Array): number => {
      const slotFloat = uWrapped * totalSegments
      const ringIdx = Math.min(rings - 1, Math.floor(slotFloat / segments))
      const segFloat = slotFloat - ringIdx * segments
      const angle = (segFloat / segments) * TWO_PI
      outLocal[0] = Math.cos(angle) * markerRadius
      outLocal[1] = ringIdx * ringPitch + ringHeight * 0.5
      outLocal[2] = Math.sin(angle) * markerRadius
      return angle
    }

    const rebuildRims = (): void => {
      if (!strokeBatch) return
      const w = strokeBatch.writer
      w.reset()
      const rRim = radius + segmentThickness * 0.52
      const yBot = 0
      const yTop = totalHeight
      const rr = DEFAULT_DIM[0]
      const rg = DEFAULT_DIM[1]
      const rb = DEFAULT_DIM[2]
      for (let s = 0; s < segments; s++) {
        const a0 = (s / segments) * TWO_PI
        const a1 = ((s + 1) / segments) * TWO_PI
        const x0 = Math.cos(a0) * rRim
        const z0 = Math.sin(a0) * rRim
        const x1 = Math.cos(a1) * rRim
        const z1 = Math.sin(a1) * rRim
        xf.pushStroke3d(w, x0, yBot, z0, x1, yBot, z1, rr, rg, rb, 0.85, 0.65, 2.4, 0.55, 0.55, MODE_SOLID)
        xf.pushStroke3d(w, x0, yTop, z0, x1, yTop, z1, rr, rg, rb, 0.85, 0.65, 2.4, 0.65, 0.65, MODE_SOLID)
      }
      // Vertical laser needle tracking circular wrapPointer
      const ptrAngle = computeMarkerPos(currentWrapPointer, pointerLocal)
      const px = Math.cos(ptrAngle) * (markerRadius + 0.04)
      const pz = Math.sin(ptrAngle) * (markerRadius + 0.04)
      xf.pushStroke3d(
        w,
        px,
        -0.06,
        pz,
        px,
        totalHeight + 0.14,
        pz,
        pointerColor[0],
        pointerColor[1],
        pointerColor[2],
        1.0,
        1.1,
        5.0,
        1.9,
        1.9,
        MODE_SOLID
      )
      w.markDirty(0, w.count)
    }

    const markerScratch = new Float32Array(3)

    const rebuildMarkers = (): void => {
      // Instance 0: circular wrapPointer head block
      const ptrAngle = computeMarkerPos(currentWrapPointer, pointerLocal)
      xf.writeInstanceMatrix(
        markerData,
        0,
        pointerLocal[0]!,
        pointerLocal[1]!,
        pointerLocal[2]!,
        0,
        -ptrAngle,
        0,
        segmentThickness * 1.15,
        ringHeight * 1.18,
        Math.max(0.05, chordLen * 0.42)
      )
      markerData[16] = pointerColor[0]
      markerData[17] = pointerColor[1]
      markerData[18] = pointerColor[2]
      markerData[19] = 1.0
      markerData[20] = 2.0
      markerData[21] = INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
      markerData[22] = entity.id
      markerData[23] = 0

      // Instances 1..currentSnapshotCount: discrete snapshot checkpoint markers
      for (let i = 0; i < currentSnapshotCount; i++) {
        const u = snapshotPositions[i]!
        const angle = computeMarkerPos(u, markerScratch)
        const o = (i + 1) * INSTANCE_STRIDE_FLOATS
        xf.writeInstanceMatrix(
          markerData,
          o,
          markerScratch[0]!,
          markerScratch[1]!,
          markerScratch[2]!,
          0,
          -angle,
          0,
          segmentThickness * 0.85,
          ringHeight * 0.9,
          Math.max(0.04, chordLen * 0.3)
        )
        markerData[o + 16] = snapshotColor[0]
        markerData[o + 17] = snapshotColor[1]
        markerData[o + 18] = snapshotColor[2]
        markerData[o + 19] = 1.0
        markerData[o + 20] = 1.45
        markerData[o + 21] = INSTANCE_FLAG_UNLIT
        markerData[o + 22] = entity.id
        markerData[o + 23] = i + 1
      }

      const activeMarkers = 1 + currentSnapshotCount
      markerBatch.setCount(activeMarkers)
      markerBatch.markDirty(0, activeMarkers * INSTANCE_STRIDE_FLOATS)
    }

    const applyRingSegments = (): void => {
      const invTotal = 1 / totalSegments
      const fill = currentFill
      const ptr = currentWrapPointer
      const cached = Math.min(currentCached, fill)
      const activeSpan = Math.max(0, fill - cached)
      const activeDenom = Math.max(activeSpan, invTotal)

      for (let idx = 0; idx < totalSegments; idx++) {
        const u = (idx + 0.5) * invTotal
        const age = wrapUnit(ptr - u)
        const o = idx * INSTANCE_STRIDE_FLOATS

        if (fill <= 1e-6 || age > fill) {
          // Free segment
          segmentStates[idx] = 0
          segmentIntensities[idx] = 0.14
          segData[o + 16] = freeColor[0]
          segData[o + 17] = freeColor[1]
          segData[o + 18] = freeColor[2]
          segData[o + 19] = 1.0
          segData[o + 20] = 0.22
          segData[o + 21] = INSTANCE_FLAG_UNLIT
          segData[o + 22] = entity.id
          segData[o + 23] = 0
        } else if (age <= activeSpan || (activeSpan <= 1e-6 && age <= invTotal)) {
          // Active write-tail segment (brightest at wrapPointer head)
          const headProximity = 1 - clamp(age / activeDenom, 0, 1)
          const intensity = lerp(1.05, 1.85, headProximity)
          segmentStates[idx] = 2
          segmentIntensities[idx] = intensity
          segData[o + 16] = activeColor[0]
          segData[o + 17] = activeColor[1]
          segData[o + 18] = activeColor[2]
          segData[o + 19] = 1.0
          segData[o + 20] = intensity
          segData[o + 21] =
            headProximity > 0.72 ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT
          segData[o + 22] = entity.id
          segData[o + 23] = 2
        } else {
          // Cached prefix segment (steady bright monochrome block)
          segmentStates[idx] = 1
          segmentIntensities[idx] = 0.85
          segData[o + 16] = cachedColor[0]
          segData[o + 17] = cachedColor[1]
          segData[o + 18] = cachedColor[2]
          segData[o + 19] = 1.0
          segData[o + 20] = 0.88
          segData[o + 21] = INSTANCE_FLAG_UNLIT
          segData[o + 22] = entity.id
          segData[o + 23] = 1
        }
      }
      segmentBatch.markDirty(0, totalSegments * INSTANCE_STRIDE_FLOATS)
    }

    const setSnapshots: RingCylinderHandle["setSnapshots"] = (snapshots, count) => {
      const n = Math.max(
        0,
        Math.min(
          count !== undefined && Number.isFinite(count) ? Math.floor(count) : snapshots.length,
          snapshots.length,
          maxSnapshots
        )
      )
      let valid = 0
      for (let i = 0; i < n; i++) {
        const raw = snapshots[i]!
        if (!Number.isFinite(raw)) continue
        snapshotPositions[valid++] = wrapUnit(raw)
      }
      currentSnapshotCount = valid
      rebuildMarkers()
      return valid
    }

    const updateRing: RingCylinderHandle["updateRing"] = (
      fillFraction,
      wrapPointer,
      cachedFraction,
      snapshots,
      snapshotCount
    ) => {
      currentFill = clamp(fillFraction, 0, 1)
      currentWrapPointer = wrapUnit(wrapPointer)
      if (cachedFraction !== undefined) {
        currentCached = clamp(cachedFraction, 0, currentFill)
      } else {
        currentCached = Math.min(currentCached, currentFill)
      }
      if (snapshots === null) {
        currentSnapshotCount = 0
      } else if (snapshots !== undefined) {
        const n = Math.max(
          0,
          Math.min(
            snapshotCount !== undefined && Number.isFinite(snapshotCount)
              ? Math.floor(snapshotCount)
              : snapshots.length,
            snapshots.length,
            maxSnapshots
          )
        )
        let valid = 0
        for (let i = 0; i < n; i++) {
          const raw = snapshots[i]!
          if (!Number.isFinite(raw)) continue
          snapshotPositions[valid++] = wrapUnit(raw)
        }
        currentSnapshotCount = valid
      }
      applyRingSegments()
      rebuildMarkers()
      rebuildRims()
    }

    const getPointerWorldPosition: RingCylinderHandle["getPointerWorldPosition"] = (
      out,
      offset = 0
    ) => {
      computeMarkerPos(currentWrapPointer, pointerLocal)
      xf.transformPoint(out, offset, pointerLocal[0]!, pointerLocal[1]!, pointerLocal[2]!)
    }

    const setVisible: RingCylinderHandle["setVisible"] = (v) => {
      segmentBatch.setVisible(v)
      markerBatch.setVisible(v)
      if (strokeBatch) strokeBatch.setVisible(v)
    }

    // Populate initial state cleanly
    updateRing(
      props.initialFillFraction ?? 0,
      props.initialWrapPointer ?? 0,
      props.initialCachedFraction ?? 0,
      props.initialSnapshots
    )

    const handle: RingCylinderHandle = {
      entity,
      segmentBatch,
      markerBatch,
      strokeBatch,
      segments,
      rings,
      totalSegments,
      maxSnapshots,
      segmentStates,
      segmentIntensities,
      updateRing,
      setSnapshots,
      getFillFraction: () => currentFill,
      getWrapPointer: () => currentWrapPointer,
      getCachedFraction: () => currentCached,
      getSnapshotCount: () => currentSnapshotCount,
      getSnapshotPosition: (index) =>
        index >= 0 && index < currentSnapshotCount ? snapshotPositions[index]! : 0,
      getPointerWorldPosition,
      setVisible
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    return handle
  })

// ============================================================================
// 5. BarSpectrum — Ranked 3D semicircular or linear glowing bar spectrum + cut-plane
// ============================================================================

export type BarSpectrumLayout = "semicircle" | "linear"

export interface BarSpectrumProps {
  /** Maximum bar slots allocated in the GPU instance buffer (default `16`). */
  readonly maxBars?: number | undefined
  /** Spatial arrangement of the spectrum: `"semicircle"` (default) or `"linear"`. */
  readonly layout?: BarSpectrumLayout | undefined
  /** Radius of the semicircular arc when `layout === "semicircle"` (default `2.4`). */
  readonly radius?: number | undefined
  /** Angular span in radians when `layout === "semicircle"` (default `Math.PI * 0.85`). */
  readonly arcRadians?: number | undefined
  /** Center-to-center horizontal bar spacing when `layout === "linear"` (default `0.34`). */
  readonly barSpacing?: number | undefined
  /** Width of each bar along local X (default `0.22`). */
  readonly barWidth?: number | undefined
  /** Depth of each bar along local Z (default `0.22`). */
  readonly barDepth?: number | undefined
  /** Minimum visible bar height at `minValue` (default `0.04`). */
  readonly minBarHeight?: number | undefined
  /** Maximum bar height at `maxValue` (default `2.2`). */
  readonly maxBarHeight?: number | undefined
  /** Value mapping to `minBarHeight` (default `0`). */
  readonly minValue?: number | undefined
  /** Value mapping to `maxBarHeight` (default `1`). */
  readonly maxValue?: number | undefined
  /** Optional initial horizontal threshold cut-plane value (e.g., probability cutoff or ceiling). */
  readonly thresholdValue?: number | null | undefined
  /** Radial/Z depth of the translucent horizontal threshold cut-plane (default `0.55`). */
  readonly cutPlaneDepth?: number | undefined
  /** Number of translucent ribs composing the threshold cut-plane (default `3`). */
  readonly cutPlaneRibs?: number | undefined
  /** Optional initial bar values. */
  readonly initialValues?: ArrayLike<number> | undefined
  /** Optional initial chosen/locked bar index (`-1` = none). */
  readonly initialChosenIndex?: number | undefined
  /** Sparse accent mix on the chosen bar (default `0.9`). */
  readonly accentMix?: number | undefined
  /** Chosen bar accent RGBA color (default Grid Cyan). */
  readonly accentColor?: RgbaTuple | undefined
  /** Primary bar RGBA color (default Grid White). */
  readonly barColor?: RgbaTuple | undefined
  /** Below-threshold dim bar RGBA color (default Grid Dim). */
  readonly dimBarColor?: RgbaTuple | undefined
  /** Translucent horizontal threshold cut-plane RGBA color. */
  readonly thresholdColor?: RgbaTuple | undefined
  /** Force pure monochrome greyscale output (default `false`). */
  readonly monochrome?: boolean | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly visible?: boolean | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: BarSpectrumHandle, frame: FrameState) => void) | undefined
}

export interface BarSpectrumHandle {
  readonly entity: EntityHandle
  readonly batch: InstancedBatch
  readonly strokeBatch: StrokeBatch
  readonly maxBars: number
  readonly layout: BarSpectrumLayout
  readonly values: Float32Array
  readonly activeBarCount: () => number
  readonly chosenIndex: () => number
  readonly thresholdValue: () => number | null
  readonly thresholdWorldY: () => number | null
  /**
   * Zero-alloc bar spectrum update setting ranked values, chosen/locked bar index, and optional
   * horizontal threshold cut-plane value (pass `null` to clear cut-plane, `undefined` to keep current).
   */
  readonly updateBars: (
    values: ArrayLike<number>,
    chosenIndex?: number,
    thresholdValue?: number | null,
    count?: number
  ) => void
  /**
   * Writes the exact world-space top-center coordinates of bar `index` directly into `out`
   * without allocating. Returns `false` if `index` is out of bounds.
   */
  readonly getBarTopAnchor: (index: number, out: MutableVec3, offset?: number) => boolean
  readonly setVisible: (visible: boolean) => void
}

export const BarSpectrum = (
  props: BarSpectrumProps = {}
): Effect.Effect<BarSpectrumHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const maxBars = clampInt(props.maxBars ?? 16, 1, 256)
    const layout: BarSpectrumLayout = props.layout ?? "semicircle"
    const radius = Math.max(0.25, props.radius ?? 2.4)
    const arcRadians = clamp(props.arcRadians ?? Math.PI * 0.85, 0.2, TWO_PI)
    const barSpacing = Math.max(0.04, props.barSpacing ?? 0.34)
    const barWidth = Math.max(0.02, props.barWidth ?? 0.22)
    const barDepth = Math.max(0.02, props.barDepth ?? 0.22)
    const minBarHeight = Math.max(0.01, props.minBarHeight ?? 0.04)
    const maxBarHeight = Math.max(minBarHeight + 0.05, props.maxBarHeight ?? 2.2)
    const minValue = Number.isFinite(props.minValue) ? props.minValue! : 0
    const maxValue =
      Number.isFinite(props.maxValue) && props.maxValue! > minValue
        ? props.maxValue!
        : minValue + 1
    const invValueRange = 1 / (maxValue - minValue)
    const cutPlaneDepth = Math.max(0.08, props.cutPlaneDepth ?? 0.55)
    const cutPlaneRibs = clampInt(props.cutPlaneRibs ?? 3, 2, 8)
    const monochrome = props.monochrome ?? false
    const accentMix = monochrome ? 0 : clamp(props.accentMix ?? 0.9, 0, 1)
    const accentColor = monochrome ? DEFAULT_WHITE : (props.accentColor ?? GRID_ACCENT_CYAN)
    const barColor = props.barColor ?? DEFAULT_WHITE
    const dimBarColor = props.dimBarColor ?? DEFAULT_DIM
    const thresholdColor = monochrome
      ? ([0.94, 0.94, 0.94, 0.55] as RgbaTuple)
      : (props.thresholdColor ?? DEFAULT_THRESHOLD)
    const visible = props.visible ?? true
    const label = props.label ?? `bar-spectrum.${layout}.${maxBars}`

    const xf = createTransformHelper(props.position, props.rotation, props.scale)
    const entity = yield* world.spawnScoped({
      transform: {
        position: props.position,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })

    const geom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, WHITE_BOX_FACES))
    const barGpuBuf = yield* gpu.createInstanceBuffer(`${label}.bars`, maxBars)
    const batch = yield* world.createInstancedBatch({
      label: `${label}.bars`,
      geometryHandleId: geom.id,
      capacity: maxBars,
      gpuBufferHandleId: barGpuBuf.id,
      visible
    })

    const arcSubdivs = Math.max(16, Math.min(48, maxBars * 2))
    const maxStrokeSegs = arcSubdivs * (cutPlaneRibs + 1) + cutPlaneRibs * 6 + 32
    const strokeBatch = yield* world.createStrokeBatch({
      label: `${label}.overlay`,
      maxSegments: maxStrokeSegs,
      space: "world3d",
      visible
    })

    const values = new Float32Array(maxBars)
    const topAnchors = new Float32Array(maxBars * 3)
    const barLocalX = new Float32Array(maxBars)
    const barLocalY = new Float32Array(maxBars)
    const barLocalZ = new Float32Array(maxBars)
    const rgbaScratch = new Float32Array(4)
    const thresholdAnchorScratch = new Float32Array(3)

    let currentActiveCount = 0
    let currentChosen = -1
    let currentThreshold: number | null =
      props.thresholdValue !== undefined &&
      props.thresholdValue !== null &&
      Number.isFinite(props.thresholdValue)
        ? props.thresholdValue
        : null
    let currentThresholdWorldY: number | null = null

    const batchData = batch.data

    const rebuildOverlayStrokes = (): void => {
      const w = strokeBatch.writer
      w.reset()

      const halfArc = arcRadians * 0.5
      const count = Math.max(1, currentActiveCount)

      // 1. Subtle base rail underneath bars
      if (layout === "semicircle") {
        for (let s = 0; s < arcSubdivs; s++) {
          const a0 = lerp(-halfArc, halfArc, s / arcSubdivs)
          const a1 = lerp(-halfArc, halfArc, (s + 1) / arcSubdivs)
          xf.pushStroke3d(
            w,
            Math.sin(a0) * radius,
            0.004,
            -Math.cos(a0) * radius,
            Math.sin(a1) * radius,
            0.004,
            -Math.cos(a1) * radius,
            DEFAULT_DIM[0],
            DEFAULT_DIM[1],
            DEFAULT_DIM[2],
            0.9,
            0.65,
            2.4,
            0.55,
            0.55,
            MODE_SOLID
          )
        }
      } else {
        const halfSpan = ((count - 1) * barSpacing) * 0.5 + barWidth * 0.65
        xf.pushStroke3d(
          w,
          -halfSpan,
          0.004,
          0,
          halfSpan,
          0.004,
          0,
          DEFAULT_DIM[0],
          DEFAULT_DIM[1],
          DEFAULT_DIM[2],
          0.9,
          0.7,
          2.6,
          0.6,
          0.6,
          MODE_SOLID
        )
      }

      // 2. Translucent horizontal threshold cut-plane (e.g., top_p cutoff / softcap ceiling)
      if (currentThreshold !== null) {
        const normT = clamp((currentThreshold - minValue) * invValueRange, 0, 1)
        const ty = lerp(minBarHeight, maxBarHeight, normT)
        xf.transformPoint(thresholdAnchorScratch, 0, 0, ty, 0)
        currentThresholdWorldY = thresholdAnchorScratch[1]!

        const tr = thresholdColor[0]
        const tg = thresholdColor[1]
        const tb = thresholdColor[2]
        const ta = thresholdColor[3]

        if (layout === "semicircle") {
          const rInner = Math.max(0.05, radius - cutPlaneDepth * 0.5)
          const rOuter = radius + cutPlaneDepth * 0.5
          for (let rib = 0; rib < cutPlaneRibs; rib++) {
            const frac = cutPlaneRibs > 1 ? rib / (cutPlaneRibs - 1) : 0.5
            const rCur = lerp(rInner, rOuter, frac)
            const isEdge = rib === 0 || rib === cutPlaneRibs - 1
            const light = isEdge ? 1.35 : 0.62
            const alpha = isEdge ? Math.min(1, ta * 1.25) : ta * 0.55
            const mode = isEdge ? MODE_SOLID : MODE_DASHED
            for (let s = 0; s < arcSubdivs; s++) {
              const a0 = lerp(-halfArc, halfArc, s / arcSubdivs)
              const a1 = lerp(-halfArc, halfArc, (s + 1) / arcSubdivs)
              xf.pushStroke3d(
                w,
                Math.sin(a0) * rCur,
                ty,
                -Math.cos(a0) * rCur,
                Math.sin(a1) * rCur,
                ty,
                -Math.cos(a1) * rCur,
                tr,
                tg,
                tb,
                alpha,
                isEdge ? 0.9 : 0.65,
                isEdge ? 4.2 : 2.8,
                light,
                light,
                mode
              )
            }
          }
          // Radial cross-ribs defining the semicircular plane boundary
          const radialTicks = 5
          for (let k = 0; k < radialTicks; k++) {
            const a = lerp(-halfArc, halfArc, k / (radialTicks - 1))
            const isEnd = k === 0 || k === radialTicks - 1
            xf.pushStroke3d(
              w,
              Math.sin(a) * rInner,
              ty,
              -Math.cos(a) * rInner,
              Math.sin(a) * rOuter,
              ty,
              -Math.cos(a) * rOuter,
              tr,
              tg,
              tb,
              isEnd ? Math.min(1, ta * 1.2) : ta * 0.5,
              isEnd ? 0.85 : 0.6,
              3.2,
              isEnd ? 1.2 : 0.6,
              isEnd ? 1.2 : 0.6,
              MODE_SOLID
            )
          }
        } else {
          const halfSpan = ((count - 1) * barSpacing) * 0.5 + barWidth * 0.75
          const halfD = cutPlaneDepth * 0.5
          for (let rib = 0; rib < cutPlaneRibs; rib++) {
            const frac = cutPlaneRibs > 1 ? rib / (cutPlaneRibs - 1) : 0.5
            const zCur = lerp(-halfD, halfD, frac)
            const isEdge = rib === 0 || rib === cutPlaneRibs - 1
            xf.pushStroke3d(
              w,
              -halfSpan,
              ty,
              zCur,
              halfSpan,
              ty,
              zCur,
              tr,
              tg,
              tb,
              isEdge ? Math.min(1, ta * 1.25) : ta * 0.55,
              isEdge ? 0.95 : 0.65,
              isEdge ? 4.4 : 2.8,
              isEdge ? 1.35 : 0.65,
              isEdge ? 1.35 : 0.65,
              isEdge ? MODE_SOLID : MODE_DASHED
            )
          }
          // End caps closing the rectangular cut-plane
          xf.pushStroke3d(w, -halfSpan, ty, -halfD, -halfSpan, ty, halfD, tr, tg, tb, ta, 0.85, 3.4, 1.15, 1.15, MODE_SOLID)
          xf.pushStroke3d(w, halfSpan, ty, -halfD, halfSpan, ty, halfD, tr, tg, tb, ta, 0.85, 3.4, 1.15, 1.15, MODE_SOLID)
        }
      } else {
        currentThresholdWorldY = null
      }

      // 3. Chosen bar target lock bracket right above the winning bar top
      if (currentChosen >= 0 && currentChosen < currentActiveCount) {
        const bx = barLocalX[currentChosen]!
        const by = barLocalY[currentChosen]! + 0.08
        const bz = barLocalZ[currentChosen]!
        const arm = barWidth * 0.62
        const cr = accentColor[0]
        const cg = accentColor[1]
        const cb = accentColor[2]
        xf.pushStroke3d(w, bx - arm, by, bz, bx + arm, by, bz, cr, cg, cb, 1.0, 1.05, 5.2, 1.9, 1.9, MODE_SOLID)
        xf.pushStroke3d(w, bx, by, bz - arm, bx, by, bz + arm, cr, cg, cb, 1.0, 1.05, 5.2, 1.9, 1.9, MODE_SOLID)
        xf.pushStroke3d(w, bx, by, bz, bx, by + 0.22, bz, cr, cg, cb, 1.0, 1.0, 4.8, 1.9, 1.2, MODE_SOLID)
      }

      w.markDirty(0, w.count)
    }

    const updateBars: BarSpectrumHandle["updateBars"] = (
      valuesIn,
      chosenIndex = -1,
      thresholdValue,
      count
    ) => {
      const activeCount = Math.max(
        0,
        Math.min(
          count !== undefined && Number.isFinite(count) ? Math.floor(count) : valuesIn.length,
          valuesIn.length,
          maxBars
        )
      )
      currentActiveCount = activeCount
      const chosenInt = Number.isFinite(chosenIndex) ? Math.floor(chosenIndex) : -1
      currentChosen = chosenInt >= 0 && chosenInt < activeCount ? chosenInt : -1

      if (thresholdValue === null) {
        currentThreshold = null
      } else if (thresholdValue !== undefined) {
        currentThreshold = Number.isFinite(thresholdValue) ? thresholdValue : null
      }

      const halfArc = arcRadians * 0.5
      for (let i = 0; i < activeCount; i++) {
        const raw = valuesIn[i]!
        const v = Number.isFinite(raw) ? raw : minValue
        values[i] = v
        const norm = clamp((v - minValue) * invValueRange, 0, 1)
        const h = lerp(minBarHeight, maxBarHeight, norm)

        let lx = 0
        let lz = 0
        let ry = 0
        if (layout === "semicircle") {
          const t = activeCount > 1 ? i / (activeCount - 1) : 0.5
          const angle = lerp(-halfArc, halfArc, t)
          lx = Math.sin(angle) * radius
          lz = -Math.cos(angle) * radius
          ry = -angle
        } else {
          lx = (i - (activeCount - 1) * 0.5) * barSpacing
          lz = 0
          ry = 0
        }

        barLocalX[i] = lx
        barLocalY[i] = h
        barLocalZ[i] = lz
        xf.transformPoint(topAnchors, i * 3, lx, h, lz)

        const o = i * INSTANCE_STRIDE_FLOATS
        xf.writeInstanceMatrix(batchData, o, lx, h * 0.5, lz, 0, ry, 0, barWidth, h, barDepth)

        const isChosen = i === currentChosen
        const belowThreshold = currentThreshold !== null && v < currentThreshold
        if (isChosen) {
          monochromeHeatRgba(rgbaScratch, 0, 1.1, accentMix, 1.0, accentColor)
          batchData[o + 16] = rgbaScratch[0]!
          batchData[o + 17] = rgbaScratch[1]!
          batchData[o + 18] = rgbaScratch[2]!
          batchData[o + 19] = 1.0
          batchData[o + 20] = 1.85
          batchData[o + 21] = INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
        } else if (belowThreshold) {
          batchData[o + 16] = dimBarColor[0]
          batchData[o + 17] = dimBarColor[1]
          batchData[o + 18] = dimBarColor[2]
          batchData[o + 19] = 1.0
          batchData[o + 20] = lerp(0.18, 0.45, norm)
          batchData[o + 21] = INSTANCE_FLAG_UNLIT
        } else {
          batchData[o + 16] = barColor[0]
          batchData[o + 17] = barColor[1]
          batchData[o + 18] = barColor[2]
          batchData[o + 19] = 1.0
          batchData[o + 20] = lerp(0.42, 1.3, norm)
          batchData[o + 21] = INSTANCE_FLAG_UNLIT
        }
        batchData[o + 22] = entity.id
        batchData[o + 23] = i
      }

      batch.setCount(activeCount)
      if (activeCount > 0) {
        batch.markDirty(0, activeCount * INSTANCE_STRIDE_FLOATS)
      }
      rebuildOverlayStrokes()
    }

    const getBarTopAnchor: BarSpectrumHandle["getBarTopAnchor"] = (index, out, offset = 0) => {
      if (!Number.isFinite(index)) return false
      const idx = Math.floor(index)
      if (idx < 0 || idx >= currentActiveCount) return false
      const base = idx * 3
      out[offset + 0] = topAnchors[base + 0]!
      out[offset + 1] = topAnchors[base + 1]!
      out[offset + 2] = topAnchors[base + 2]!
      return true
    }

    const setVisible: BarSpectrumHandle["setVisible"] = (v) => {
      batch.setVisible(v)
      strokeBatch.setVisible(v)
    }

    // Initialize bars cleanly (default baseline if no initialValues passed)
    if (props.initialValues !== undefined) {
      updateBars(props.initialValues, props.initialChosenIndex ?? -1, currentThreshold)
    } else {
      values.fill(minValue)
      updateBars(values, props.initialChosenIndex ?? -1, currentThreshold, maxBars)
    }

    const handle: BarSpectrumHandle = {
      entity,
      batch,
      strokeBatch,
      maxBars,
      layout,
      values,
      activeBarCount: () => currentActiveCount,
      chosenIndex: () => currentChosen,
      thresholdValue: () => currentThreshold,
      thresholdWorldY: () => currentThresholdWorldY,
      updateBars,
      getBarTopAnchor,
      setVisible
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    return handle
  })
