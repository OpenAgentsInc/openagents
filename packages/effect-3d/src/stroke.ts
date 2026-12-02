import type { RgbaTuple, Vec3Tuple } from "./math.ts"

/**
 * Analytical SDF glowing stroke & wireframe renderer primitives for `@openagentsinc/effect-3d`.
 *
 * Mirrors the exact capsule SDF core + Gaussian halo formulas from `metaverse/web/projects.wgsl`
 * (`core = 1 - smoothstep(coreR - 0.5, coreR + 0.6, d)`, `halo = exp(-5 * (d/glowR)^2) * 0.28`)
 * and near-plane clipping (`z >= near`) from `metaverse/worlds/grid.coax`, generalized for GPU-instanced
 * 3D world strokes and 2D HUD strokes (up to 65,536 segments in a single instanced draw call).
 */

/**
 * Packed float stride per segment in GPU storage buffers (5 x vec4<f32> = 20 floats = 80 bytes):
 *   - floats  0..3 : p0            = (ax, ay, az, corePx)
 *   - floats  4..7 : p1            = (bx, by, bz, glowPx)
 *   - floats  8..11: color         = (r, g, b, a)
 *   - floats 12..15: lightAndStyle = (lightA, lightB, modeCode, pulsePhase)
 *   - floats 16..19: params        = (dashPeriodPx, featherPx, spaceCode, modelIndex)
 */
export const STROKE_SEGMENT_FLOATS = 20
export const STROKE_SEGMENT_BYTES = STROKE_SEGMENT_FLOATS * 4
export const MAX_STROKE_SEGMENTS = 65536

export type StrokeMode = "solid" | "dashed" | "pulse"
export type StrokeSpace = "world3d" | "screen2d"

export interface StrokeSegmentInput {
  readonly ax: number
  readonly ay: number
  readonly az: number
  readonly bx: number
  readonly by: number
  readonly bz: number
  /** Crisp inner half-width in logical CSS px (e.g. 0.5..1.4). */
  readonly corePx: number
  /** Outer Gaussian halo radius in logical CSS px (e.g. 2.4..6.5). */
  readonly glowPx: number
  /** HDR luminance multiplier at endpoint A (0..3.0+, values > 1 trigger bloom). */
  readonly lightA: number
  /** HDR luminance multiplier at endpoint B (0..3.0+, values > 1 trigger bloom). */
  readonly lightB: number
  /** Linear RGBA tint (monochrome white/grey or sparse Grid Cyan). */
  readonly rgba: RgbaTuple
  readonly mode: StrokeMode
  /** Traveling highlight packet position along [0, 1] when `mode === "pulse"`. */
  readonly pulsePhase?: number | undefined
  /** Dash repeat period in logical CSS px when `mode === "dashed"` (default 14). */
  readonly dashPeriodPx?: number | undefined
  /** Endpoint fade distance in logical CSS px (0 = crisp caps, e.g. 8 = soft link fade). */
  readonly featherPx?: number | undefined
  /** Coordinate space: `"world3d"` (default) or `"screen2d"` logical px. */
  readonly space?: StrokeSpace | undefined
  /** Optional index into per-frame model matrix storage array (0 = identity). */
  readonly modelIndex?: number | undefined
}

export interface ClippedClipSegment {
  readonly visible: boolean
  readonly ax: number
  readonly ay: number
  readonly az: number
  readonly aw: number
  readonly bx: number
  readonly by: number
  readonly bz: number
  readonly bw: number
  /** Parametric start [0..1] along original segment after near-plane clipping. */
  readonly ta: number
  /** Parametric end [0..1] along original segment after near-plane clipping. */
  readonly tb: number
}

export interface ClippedViewSegment {
  readonly visible: boolean
  readonly ax: number
  readonly ay: number
  readonly az: number
  readonly bx: number
  readonly by: number
  readonly bz: number
  readonly ta: number
  readonly tb: number
}

export interface StrokeSdfSample {
  readonly d: number
  readonly core: number
  readonly halo: number
  readonly ends: number
  readonly pattern: number
  readonly pulseBoost: number
  readonly intensity: number
}

export interface DirtySegmentRange {
  readonly startSegment: number
  readonly segmentCount: number
}

export interface StrokeBatch {
  readonly id: number
  readonly label: string
  readonly space: StrokeSpace
  readonly capacity: number
  /** Optional entity ID whose world matrix transforms this batch on-GPU. */
  readonly entityId?: number | undefined
  /** Optional custom column-major 4x4 model matrix (used when `entityId` is unset). */
  readonly modelMatrix?: Float32Array | undefined
  /** Optional GPU-resident stroke buffer handle ID (created via `GpuBackend.createStrokeBuffer`). */
  readonly gpuBufferHandleId?: number | undefined
  readonly data: Float32Array
  readonly writer: StrokeBufferWriter
  readonly count: () => number
  readonly isVisible: () => boolean
  readonly setVisible: (visible: boolean) => void
  readonly clear: () => void
  readonly push: (segment: StrokeSegmentInput) => boolean
  readonly setSegments: (segments: ReadonlyArray<StrokeSegmentInput>) => number
  readonly markDirty: (startSegment?: number, segmentCount?: number) => void
  readonly consumeDirty: () => DirtySegmentRange | null
}

export const encodeStrokeMode = (mode: StrokeMode): number => {
  switch (mode) {
    case "solid":
      return 0
    case "dashed":
      return 1
    case "pulse":
      return 2
  }
}

export const decodeStrokeMode = (code: number): StrokeMode => {
  if (code > 1.5) return "pulse"
  if (code > 0.5) return "dashed"
  return "solid"
}

export const encodeStrokeSpace = (space: StrokeSpace): number => (space === "screen2d" ? 1 : 0)

export const decodeStrokeSpace = (code: number): StrokeSpace =>
  code > 0.5 ? "screen2d" : "world3d"

export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const denom = edge1 - edge0
  if (Math.abs(denom) < 1e-12) return x >= edge1 ? 1 : 0
  const t = Math.min(1, Math.max(0, (x - edge0) / denom))
  return t * t * (3 - 2 * t)
}

/**
 * Exact `projects.wgsl` analytical stroke core profile:
 * `1 - smoothstep(coreR - 0.5, coreR + 0.6, d)`
 */
export const evaluateStrokeCore = (d: number, coreR: number): number =>
  1.0 - smoothstep(coreR - 0.5, coreR + 0.6, d)

/**
 * Exact `projects.wgsl` Gaussian glow halo profile:
 * `exp(-5 * (d / max(glowR, 1))^2) * 0.28`
 */
export const evaluateStrokeHalo = (d: number, glowR: number): number => {
  const g = d / Math.max(glowR, 1.0)
  return Math.exp(-5.0 * g * g) * 0.28
}

/**
 * Pure CPU analytical SDF stroke evaluation matching `STROKE_WGSL` fragment shader exactly.
 * Shared across Canvas2D, NativeHeadless software rasterization, and deterministic unit tests.
 */
export const evaluateStrokeSdf = (
  alongPx: number,
  acrossPx: number,
  segLenPx: number,
  coreR: number,
  glowR: number,
  lightA: number,
  lightB: number,
  mode: StrokeMode,
  pulsePhase = 0,
  dashPeriodPx = 14,
  featherR = 0,
  ta = 0,
  tb = 1
): StrokeSdfSample => {
  const alongExcess = Math.max(Math.max(-alongPx, alongPx - segLenPx), 0)
  const d = Math.hypot(alongExcess, acrossPx)
  const core = evaluateStrokeCore(d, coreR)
  const halo = evaluateStrokeHalo(d, glowR)

  const u = segLenPx > 0.001 ? Math.min(1, Math.max(0, alongPx / segLenPx)) : 0.5
  const light = lightA + (lightB - lightA) * u

  let ends = 1.0
  if (featherR > 0.01 && segLenPx > 0.01) {
    ends = smoothstep(0, featherR, alongPx) * smoothstep(0, featherR, segLenPx - alongPx)
  }

  let pattern = 1.0
  let pulseBoost = 0.0
  if (mode === "dashed") {
    const period = Math.max(dashPeriodPx, 4.0)
    const raw = alongPx / period
    const phase = raw - Math.floor(raw)
    pattern = (1.0 - smoothstep(0.52, 0.58, phase)) * smoothstep(0.0, 0.06, phase)
  } else if (mode === "pulse") {
    const tOrig = ta + (tb - ta) * u
    const distToPulse = Math.abs(tOrig - pulsePhase)
    const packet = Math.exp(-distToPulse * distToPulse * 48.0)
    pattern = 0.35 + 0.65 * packet
    pulseBoost = packet * 1.45
  }

  const intensity =
    ((core + halo) * pattern + (core * 0.9 + halo * 1.6) * pulseBoost) * ends * light

  return { d, core, halo, ends, pattern, pulseBoost, intensity }
}

/**
 * Clips a 3D world-space segment against the WebGPU zero-to-one camera near plane (`clip.z >= 0`
 * and `clip.w >= minClipW`) in homogeneous clip space so lines passing behind the camera never invert.
 *
 * Matches the on-GPU vertex shader in `STROKE_WGSL` identically.
 */
export const clipSegmentToNearPlane = (
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  viewProj: Float32Array,
  minClipW = 1e-4
): ClippedClipSegment => {
  let cAx = viewProj[0]! * ax + viewProj[4]! * ay + viewProj[8]! * az + viewProj[12]!
  let cAy = viewProj[1]! * ax + viewProj[5]! * ay + viewProj[9]! * az + viewProj[13]!
  let cAz = viewProj[2]! * ax + viewProj[6]! * ay + viewProj[10]! * az + viewProj[14]!
  let cAw = viewProj[3]! * ax + viewProj[7]! * ay + viewProj[11]! * az + viewProj[15]!

  let cBx = viewProj[0]! * bx + viewProj[4]! * by + viewProj[8]! * bz + viewProj[12]!
  let cBy = viewProj[1]! * bx + viewProj[5]! * by + viewProj[9]! * bz + viewProj[13]!
  let cBz = viewProj[2]! * bx + viewProj[6]! * by + viewProj[10]! * bz + viewProj[14]!
  let cBw = viewProj[3]! * bx + viewProj[7]! * by + viewProj[11]! * bz + viewProj[15]!

  let ta = 0
  let tb = 1

  if (cAz < 0 && cBz < 0) {
    return { visible: false, ax: 0, ay: 0, az: 0, aw: 1, bx: 0, by: 0, bz: 0, bw: 1, ta: 0, tb: 0 }
  }

  if (cAz < 0) {
    const denom = cAz - cBz
    const t = Math.abs(denom) > 1e-12 ? Math.min(1, Math.max(0, cAz / denom)) : 0
    cAx = cAx + (cBx - cAx) * t
    cAy = cAy + (cBy - cAy) * t
    cAz = 0
    cAw = cAw + (cBw - cAw) * t
    ta = t
  } else if (cBz < 0) {
    const denom = cAz - cBz
    const t = Math.abs(denom) > 1e-12 ? Math.min(1, Math.max(0, cAz / denom)) : 1
    cBx = cAx + (cBx - cAx) * t
    cBy = cAy + (cBy - cAy) * t
    cBz = 0
    cBw = cAw + (cBw - cAw) * t
    tb = t
  }

  if (cAw < minClipW && cBw < minClipW) {
    return { visible: false, ax: 0, ay: 0, az: 0, aw: 1, bx: 0, by: 0, bz: 0, bw: 1, ta: 0, tb: 0 }
  }

  if (cAw < minClipW) {
    const denom = cBw - cAw
    const s = Math.abs(denom) > 1e-12 ? Math.min(1, Math.max(0, (minClipW - cAw) / denom)) : 0
    cAx = cAx + (cBx - cAx) * s
    cAy = cAy + (cBy - cAy) * s
    cAz = cAz + (cBz - cAz) * s
    cAw = minClipW
    ta = ta + (tb - ta) * s
  } else if (cBw < minClipW) {
    const denom = cBw - cAw
    const s = Math.abs(denom) > 1e-12 ? Math.min(1, Math.max(0, (minClipW - cAw) / denom)) : 1
    cBx = cAx + (cBx - cAx) * s
    cBy = cAy + (cBy - cAy) * s
    cBz = cAz + (cBz - cAz) * s
    cBw = minClipW
    tb = ta + (tb - ta) * s
  }

  return {
    visible: true,
    ax: cAx,
    ay: cAy,
    az: cAz,
    aw: cAw,
    bx: cBx,
    by: cBy,
    bz: cBz,
    bw: cBw,
    ta,
    tb
  }
}

/**
 * View-space near-plane clipper (`z >= near` where `+z` is forward depth, matching `metaverse/worlds/grid.coax`).
 */
export const clipViewSegmentToNearPlane = (
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  near: number
): ClippedViewSegment => {
  if (az < near && bz < near) {
    return { visible: false, ax: 0, ay: 0, az: near, bx: 0, by: 0, bz: near, ta: 0, tb: 0 }
  }
  let outAx = ax
  let outAy = ay
  let outAz = az
  let outBx = bx
  let outBy = by
  let outBz = bz
  let ta = 0
  let tb = 1

  if (az < near) {
    const t = Math.min(1, Math.max(0, (near - az) / (bz - az)))
    outAx = ax + (bx - ax) * t
    outAy = ay + (by - ay) * t
    outAz = near
    ta = t
  } else if (bz < near) {
    const t = Math.min(1, Math.max(0, (near - az) / (bz - az)))
    outBx = ax + (bx - ax) * t
    outBy = ay + (by - ay) * t
    outBz = near
    tb = t
  }

  return { visible: true, ax: outAx, ay: outAy, az: outAz, bx: outBx, by: outBy, bz: outBz, ta, tb }
}

/**
 * Packs a single `StrokeSegmentInput` directly into a `Float32Array` at `segmentIndex * STROKE_SEGMENT_FLOATS`.
 */
export const packStrokeSegment = (
  out: Float32Array,
  segmentIndex: number,
  seg: StrokeSegmentInput,
  defaultSpace: StrokeSpace = "world3d"
): void => {
  const o = segmentIndex * STROKE_SEGMENT_FLOATS
  out[o + 0] = seg.ax
  out[o + 1] = seg.ay
  out[o + 2] = seg.az
  out[o + 3] = seg.corePx

  out[o + 4] = seg.bx
  out[o + 5] = seg.by
  out[o + 6] = seg.bz
  out[o + 7] = seg.glowPx

  out[o + 8] = seg.rgba[0]
  out[o + 9] = seg.rgba[1]
  out[o + 10] = seg.rgba[2]
  out[o + 11] = seg.rgba[3]

  out[o + 12] = seg.lightA
  out[o + 13] = seg.lightB
  out[o + 14] = encodeStrokeMode(seg.mode)
  out[o + 15] = seg.pulsePhase ?? 0

  out[o + 16] = seg.dashPeriodPx ?? 14
  out[o + 17] = seg.featherPx ?? 0
  out[o + 18] = encodeStrokeSpace(seg.space ?? defaultSpace)
  out[o + 19] = seg.modelIndex ?? 0
}

/**
 * Zero-allocation cursor writer for building GPU-ready stroke buffers in hot render loops.
 */
export class StrokeBufferWriter {
  readonly data: Float32Array
  readonly capacity: number
  readonly defaultSpace: StrokeSpace
  private segmentCount: number
  private dirtyStart: number
  private dirtyEnd: number

  constructor(
    capacityOrBuffer: number | Float32Array,
    defaultSpace: StrokeSpace = "world3d"
  ) {
    if (typeof capacityOrBuffer === "number") {
      const clamped = Math.max(1, Math.min(MAX_STROKE_SEGMENTS, Math.floor(capacityOrBuffer)))
      this.capacity = clamped
      this.data = new Float32Array(clamped * STROKE_SEGMENT_FLOATS)
    } else {
      this.data = capacityOrBuffer
      this.capacity = Math.min(
        MAX_STROKE_SEGMENTS,
        Math.floor(capacityOrBuffer.length / STROKE_SEGMENT_FLOATS)
      )
    }
    this.defaultSpace = defaultSpace
    this.segmentCount = 0
    this.dirtyStart = 0
    this.dirtyEnd = 0
  }

  get count(): number {
    return this.segmentCount
  }

  reset(): void {
    if (this.segmentCount > 0) {
      this.dirtyStart = 0
      this.dirtyEnd = Math.max(this.dirtyEnd, 0)
    }
    this.segmentCount = 0
  }

  push(seg: StrokeSegmentInput): boolean {
    if (this.segmentCount >= this.capacity) return false
    const idx = this.segmentCount++
    packStrokeSegment(this.data, idx, seg, this.defaultSpace)
    this.expandDirty(idx, idx + 1)
    return true
  }

  push3d(
    a: Vec3Tuple,
    b: Vec3Tuple,
    rgba: RgbaTuple,
    corePx = 0.85,
    glowPx = 4.0,
    lightA = 1.0,
    lightB = lightA,
    mode: StrokeMode = "solid",
    pulsePhase = 0,
    dashPeriodPx = 14,
    featherPx = 0
  ): boolean {
    if (this.segmentCount >= this.capacity) return false
    const idx = this.segmentCount++
    const o = idx * STROKE_SEGMENT_FLOATS
    this.data[o + 0] = a[0]
    this.data[o + 1] = a[1]
    this.data[o + 2] = a[2]
    this.data[o + 3] = corePx
    this.data[o + 4] = b[0]
    this.data[o + 5] = b[1]
    this.data[o + 6] = b[2]
    this.data[o + 7] = glowPx
    this.data[o + 8] = rgba[0]
    this.data[o + 9] = rgba[1]
    this.data[o + 10] = rgba[2]
    this.data[o + 11] = rgba[3]
    this.data[o + 12] = lightA
    this.data[o + 13] = lightB
    this.data[o + 14] = encodeStrokeMode(mode)
    this.data[o + 15] = pulsePhase
    this.data[o + 16] = dashPeriodPx
    this.data[o + 17] = featherPx
    this.data[o + 18] = 0
    this.data[o + 19] = 0
    this.expandDirty(idx, idx + 1)
    return true
  }

  push2d(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    rgba: RgbaTuple,
    corePx = 0.75,
    glowPx = 2.6,
    lightA = 1.0,
    lightB = lightA,
    mode: StrokeMode = "solid",
    pulsePhase = 0,
    dashPeriodPx = 12,
    featherPx = 0
  ): boolean {
    if (this.segmentCount >= this.capacity) return false
    const idx = this.segmentCount++
    const o = idx * STROKE_SEGMENT_FLOATS
    this.data[o + 0] = ax
    this.data[o + 1] = ay
    this.data[o + 2] = 0
    this.data[o + 3] = corePx
    this.data[o + 4] = bx
    this.data[o + 5] = by
    this.data[o + 6] = 0
    this.data[o + 7] = glowPx
    this.data[o + 8] = rgba[0]
    this.data[o + 9] = rgba[1]
    this.data[o + 10] = rgba[2]
    this.data[o + 11] = rgba[3]
    this.data[o + 12] = lightA
    this.data[o + 13] = lightB
    this.data[o + 14] = encodeStrokeMode(mode)
    this.data[o + 15] = pulsePhase
    this.data[o + 16] = dashPeriodPx
    this.data[o + 17] = featherPx
    this.data[o + 18] = 1
    this.data[o + 19] = 0
    this.expandDirty(idx, idx + 1)
    return true
  }

  pushPolyline3d(
    points: ReadonlyArray<Vec3Tuple>,
    rgba: RgbaTuple,
    opts?: {
      readonly closed?: boolean | undefined
      readonly corePx?: number | undefined
      readonly glowPx?: number | undefined
      readonly light?: number | undefined
      readonly mode?: StrokeMode | undefined
      readonly pulsePhase?: number | undefined
      readonly dashPeriodPx?: number | undefined
      readonly featherPx?: number | undefined
    }
  ): number {
    if (points.length < 2) return 0
    const corePx = opts?.corePx ?? 0.85
    const glowPx = opts?.glowPx ?? 4.0
    const light = opts?.light ?? 1.0
    const mode = opts?.mode ?? "solid"
    const pulsePhase = opts?.pulsePhase ?? 0
    const dashPeriodPx = opts?.dashPeriodPx ?? 14
    const featherPx = opts?.featherPx ?? 0
    let added = 0
    for (let i = 0; i < points.length - 1; i++) {
      if (
        !this.push3d(
          points[i]!,
          points[i + 1]!,
          rgba,
          corePx,
          glowPx,
          light,
          light,
          mode,
          pulsePhase,
          dashPeriodPx,
          featherPx
        )
      ) {
        return added
      }
      added++
    }
    if (opts?.closed && points.length >= 3) {
      if (
        this.push3d(
          points[points.length - 1]!,
          points[0]!,
          rgba,
          corePx,
          glowPx,
          light,
          light,
          mode,
          pulsePhase,
          dashPeriodPx,
          featherPx
        )
      ) {
        added++
      }
    }
    return added
  }

  writeRaw(src: Float32Array, offsetSegments = 0): number {
    const startSeg = Math.max(0, Math.min(this.capacity, Math.floor(offsetSegments)))
    const srcSegs = Math.floor(src.length / STROKE_SEGMENT_FLOATS)
    const count = Math.min(srcSegs, this.capacity - startSeg)
    if (count <= 0) return 0
    this.data.set(
      src.subarray(0, count * STROKE_SEGMENT_FLOATS),
      startSeg * STROKE_SEGMENT_FLOATS
    )
    const endSeg = startSeg + count
    if (endSeg > this.segmentCount) {
      this.segmentCount = endSeg
    }
    this.expandDirty(startSeg, endSeg)
    return count
  }

  setCount(count: number): void {
    this.segmentCount = Math.max(0, Math.min(this.capacity, Math.floor(count)))
  }

  usedSlice(): Float32Array {
    return this.data.subarray(0, this.segmentCount * STROKE_SEGMENT_FLOATS)
  }

  markDirty(startSegment = 0, segmentCount = this.segmentCount): void {
    const s = Math.max(0, Math.min(this.capacity, Math.floor(startSegment)))
    const e = Math.max(s, Math.min(this.capacity, s + Math.floor(segmentCount)))
    this.expandDirty(s, e)
  }

  dirtyRange(): DirtySegmentRange | null {
    if (this.dirtyEnd <= this.dirtyStart) return null
    return {
      startSegment: this.dirtyStart,
      segmentCount: this.dirtyEnd - this.dirtyStart
    }
  }

  markClean(): void {
    this.dirtyStart = 0
    this.dirtyEnd = 0
  }

  private expandDirty(start: number, end: number): void {
    if (end <= start) return
    if (this.dirtyEnd <= this.dirtyStart) {
      this.dirtyStart = start
      this.dirtyEnd = end
    } else {
      if (start < this.dirtyStart) this.dirtyStart = start
      if (end > this.dirtyEnd) this.dirtyEnd = end
    }
  }
}

/**
 * GPU-instanced analytical SDF glowing stroke shader (6 vertices = 2 triangles per segment,
 * up to 65,536 segments in a single instanced draw call).
 *
 * Entry points:
 *   - `@vertex fn vs_main`: 3D projection with homogeneous ZO near-plane clipping (`z >= 0`, `w >= 1e-4`)
 *     or 2D logical-px HUD space, expanding each capsule segment into a screen-aligned quad padded by
 *     `(corePx + glowPx) * dpr`.
 *   - `@fragment fn fs_main`: HDR additive emission for Pass 2 (`StrokeAndGlowPass`, blend `src-alpha`, `one`).
 *   - `@fragment fn fs_hud`: Straight-alpha 2D HUD output for Pass 5 (`HudOverlayPass`, blend `src-alpha`, `one-minus-src-alpha`).
 */
export const STROKE_WGSL = /* wgsl */ `
struct StrokeUniforms {
  viewProj: mat4x4<f32>,
  model: mat4x4<f32>,
  viewport: vec4<f32>, // widthPx, heightPx, dpr, timeSec
}

struct StrokeSegment {
  p0: vec4<f32>,            // ax, ay, az, corePx
  p1: vec4<f32>,            // bx, by, bz, glowPx
  color: vec4<f32>,         // r, g, b, a
  lightAndStyle: vec4<f32>, // lightA, lightB, mode (0=solid, 1=dashed, 2=pulse), pulsePhase
  params: vec4<f32>,        // dashPeriodPx, featherPx, space (0=world3d, 1=screen2d), modelIdx
}

@group(0) @binding(0) var<uniform> strokeU: StrokeUniforms;
@group(0) @binding(1) var<storage, read> strokeModels: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> segments: array<StrokeSegment>;

struct StrokeVertexOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) place: vec2<f32>,          // alongPx, acrossPx
  @location(1) shape: vec4<f32>,          // segLenPx, coreR, glowR, featherR
  @location(2) color: vec4<f32>,          // r, g, b, a
  @location(3) lightAndStyle: vec4<f32>,  // clippedLightA, clippedLightB, mode, pulsePhase
  @location(4) extra: vec4<f32>,          // dashPeriodPx, ta, tb, timeSec
}

fn stroke_culled_vertex() -> StrokeVertexOut {
  var out: StrokeVertexOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.place = vec2<f32>(0.0, 0.0);
  out.shape = vec4<f32>(0.0, 1.0, 1.0, 0.0);
  out.color = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  out.lightAndStyle = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  out.extra = vec4<f32>(14.0, 0.0, 1.0, 0.0);
  return out;
}

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32
) -> StrokeVertexOut {
  let seg = segments[iid];
  let width = max(strokeU.viewport.x, 1.0);
  let height = max(strokeU.viewport.y, 1.0);
  let dpr = max(strokeU.viewport.z, 1.0);
  let is2d = seg.params.z > 0.5;

  var scrA = vec2<f32>(0.0, 0.0);
  var scrB = vec2<f32>(0.0, 0.0);
  var zA = 0.0;
  var zB = 0.0;
  var ta = 0.0;
  var tb = 1.0;

  if (is2d) {
    scrA = seg.p0.xy * dpr;
    scrB = seg.p1.xy * dpr;
  } else {
    let modelCount = max(arrayLength(&strokeModels), 1u);
    let mIdx = min(u32(max(seg.params.w, 0.0)), modelCount - 1u);
    let modelMat = strokeU.model * strokeModels[mIdx];
    let worldA = modelMat * vec4<f32>(seg.p0.xyz, 1.0);
    let worldB = modelMat * vec4<f32>(seg.p1.xyz, 1.0);
    var ca = strokeU.viewProj * worldA;
    var cb = strokeU.viewProj * worldB;

    // On-GPU WebGPU [0, 1] near-plane clipping (z >= 0 and w >= 1e-4) to prevent behind-camera inversion.
    if (ca.z < 0.0 && cb.z < 0.0) {
      return stroke_culled_vertex();
    }
    if (ca.z < 0.0) {
      let t = clamp(ca.z / (ca.z - cb.z), 0.0, 1.0);
      ca = mix(ca, cb, t);
      ca.z = 0.0;
      ta = t;
    } else if (cb.z < 0.0) {
      let t = clamp(ca.z / (ca.z - cb.z), 0.0, 1.0);
      cb = mix(ca, cb, t);
      cb.z = 0.0;
      tb = t;
    }

    let minW = 0.0001;
    if (ca.w < minW && cb.w < minW) {
      return stroke_culled_vertex();
    }
    if (ca.w < minW) {
      let s = clamp((minW - ca.w) / (cb.w - ca.w), 0.0, 1.0);
      ca = mix(ca, cb, s);
      ca.w = minW;
      ta = mix(ta, tb, s);
    } else if (cb.w < minW) {
      let s = clamp((minW - ca.w) / (cb.w - ca.w), 0.0, 1.0);
      cb = mix(ca, cb, s);
      cb.w = minW;
      tb = mix(ta, tb, s);
    }

    let ndcA = ca.xyz / ca.w;
    let ndcB = cb.xyz / cb.w;
    scrA = vec2<f32>((ndcA.x * 0.5 + 0.5) * width, (0.5 - ndcA.y * 0.5) * height);
    scrB = vec2<f32>((ndcB.x * 0.5 + 0.5) * width, (0.5 - ndcB.y * 0.5) * height);
    zA = clamp(ndcA.z, 0.0, 1.0);
    zB = clamp(ndcB.z, 0.0, 1.0);
  }

  let coreR = max(0.25, seg.p0.w * dpr);
  let glowR = max(1.0, seg.p1.w * dpr);
  let pad = coreR + glowR + 1.5;

  // Coarse off-screen cull
  if (
    (scrA.x < -pad && scrB.x < -pad) ||
    (scrA.x > width + pad && scrB.x > width + pad) ||
    (scrA.y < -pad && scrB.y < -pad) ||
    (scrA.y > height + pad && scrB.y > height + pad)
  ) {
    return stroke_culled_vertex();
  }

  let delta = scrB - scrA;
  let segLen = length(delta);
  let dir = select(vec2<f32>(1.0, 0.0), delta / segLen, segLen > 0.0001);
  let perp = vec2<f32>(-dir.y, dir.x);

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, -1.0),
    vec2<f32>(0.0,  1.0),
    vec2<f32>(1.0,  1.0),
    vec2<f32>(0.0, -1.0),
    vec2<f32>(1.0,  1.0),
    vec2<f32>(1.0, -1.0)
  );
  let corner = corners[vid % 6u];
  let along = select(-pad, segLen + pad, corner.x > 0.5);
  let across = corner.y * pad;

  let posPx = scrA + dir * along + perp * across;
  let outNdcX = (posPx.x / width) * 2.0 - 1.0;
  let outNdcY = 1.0 - (posPx.y / height) * 2.0;
  let segT = clamp(along / max(segLen, 1.0), 0.0, 1.0);
  let depthBias = 0.00015;
  let outZ = select(max(0.0, mix(zA, zB, segT) - depthBias), 0.0, is2d);

  let lightA = mix(seg.lightAndStyle.x, seg.lightAndStyle.y, ta);
  let lightB = mix(seg.lightAndStyle.x, seg.lightAndStyle.y, tb);

  var out: StrokeVertexOut;
  out.clipPos = vec4<f32>(outNdcX, outNdcY, outZ, 1.0);
  out.place = vec2<f32>(along, across);
  out.shape = vec4<f32>(segLen, coreR, glowR, max(seg.params.y, 0.0) * dpr);
  out.color = seg.color;
  out.lightAndStyle = vec4<f32>(lightA, lightB, seg.lightAndStyle.z, seg.lightAndStyle.w);
  out.extra = vec4<f32>(max(seg.params.x, 4.0) * dpr, ta, tb, strokeU.viewport.w);
  return out;
}

struct StrokeEval {
  intensity: f32,
  coverage: f32,
  light: f32,
}

fn eval_stroke_sdf(in: StrokeVertexOut) -> StrokeEval {
  let segLen = in.shape.x;
  let coreR = in.shape.y;
  let glowR = max(in.shape.z, 1.0);
  let featherR = in.shape.w;

  let alongExcess = max(max(-in.place.x, in.place.x - segLen), 0.0);
  let d = length(vec2<f32>(alongExcess, in.place.y));

  // Exact projects.wgsl analytical capsule core + Gaussian halo
  let core = 1.0 - smoothstep(coreR - 0.5, coreR + 0.6, d);
  let g = d / glowR;
  let halo = exp(-5.0 * g * g) * 0.28;

  let u = select(0.5, clamp(in.place.x / segLen, 0.0, 1.0), segLen > 0.001);
  let light = mix(in.lightAndStyle.x, in.lightAndStyle.y, u);
  let mode = in.lightAndStyle.z;
  let pulsePhase = in.lightAndStyle.w;

  var ends = 1.0;
  if (featherR > 0.01 && segLen > 0.01) {
    ends = smoothstep(0.0, featherR, in.place.x) * smoothstep(0.0, featherR, segLen - in.place.x);
  }

  var pattern = 1.0;
  var pulseBoost = 0.0;
  if (mode > 0.5 && mode < 1.5) {
    let period = max(in.extra.x, 4.0);
    let phase = fract(in.place.x / period);
    pattern = (1.0 - smoothstep(0.52, 0.58, phase)) * smoothstep(0.0, 0.06, phase);
  } else if (mode > 1.5) {
    let tOrig = mix(in.extra.y, in.extra.z, u);
    let distToPulse = abs(tOrig - pulsePhase);
    let packet = exp(-distToPulse * distToPulse * 48.0);
    pattern = 0.35 + 0.65 * packet;
    pulseBoost = packet * 1.45;
  }

  let base = (core + halo) * pattern + (core * 0.9 + halo * 1.6) * pulseBoost;
  var out: StrokeEval;
  out.intensity = base * ends * light;
  out.coverage = clamp(base * ends, 0.0, 1.0);
  out.light = light;
  return out;
}

@fragment
fn fs_main(in: StrokeVertexOut) -> @location(0) vec4<f32> {
  let ev = eval_stroke_sdf(in);
  if (ev.intensity <= 0.0005 || in.color.a <= 0.0005) {
    discard;
  }
  return vec4<f32>(in.color.rgb * ev.intensity, in.color.a);
}

@fragment
fn fs_hud(in: StrokeVertexOut) -> @location(0) vec4<f32> {
  let ev = eval_stroke_sdf(in);
  let alpha = clamp(ev.coverage * in.color.a, 0.0, 1.0);
  if (alpha <= 0.001) {
    discard;
  }
  let rgb = clamp(in.color.rgb * ev.light, vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(rgb, alpha);
}
`
