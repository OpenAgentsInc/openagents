import { Effect, Scope } from "effect"
import {
  World,
  type EntityHandle,
  type EntityId,
  type FrameState,
  type InstancedBatch
} from "../ecs.ts"
import type { Effect3dError } from "../errors.ts"
import { BoxGeometry, OctahedronCapGeometry } from "../geometry.ts"
import { GpuBackend } from "../gpu.ts"
import { mat4ComposeEulerTRS, type RgbaTuple, type Vec3Tuple } from "../math.ts"
import { ParentEntity } from "../prefab.ts"
import {
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  INSTANCE_STRIDE_FLOATS
} from "../render-graph.ts"
import type { StrokeBatch, StrokeMode } from "../stroke.ts"
import { GRID_ACCENT_CYAN, GRID_MONOCHROME_WHITE } from "./grid-plane.ts"
import { MONOLITH_FACE_SHADE } from "./monolith.ts"

export const MAX_DATA_PACKETS = 4096
export const PACKET_RECORD_FLOATS = 16

export type ConduitPathKind = "bezier" | "manhattan" | "ground"
export type ConduitState = "active" | "idle" | "congested" | "error"
export type PacketShape = "diamond" | "square" | "chevron"

export const CONDUIT_IDLE_RGBA: RgbaTuple = [0.58, 0.58, 0.58, 1.0]
export const CONDUIT_CONGESTED_RGBA: RgbaTuple = [0.95, 0.78, 0.32, 1.0]
export const CONDUIT_ERROR_RGBA: RgbaTuple = [0.949, 0.2, 0.149, 1.0]

export const encodePacketShape = (shape: PacketShape): number => {
  switch (shape) {
    case "diamond":
      return 0
    case "square":
      return 1
    case "chevron":
      return 2
  }
}

export const decodePacketShape = (code: number): PacketShape => {
  if (code > 1.5) return "chevron"
  if (code > 0.5) return "square"
  return "diamond"
}

export interface ConduitPathInit {
  readonly from: Vec3Tuple
  readonly to: Vec3Tuple
  readonly kind?: ConduitPathKind | undefined
  readonly arcHeight?: number | undefined
  readonly elevationY?: number | undefined
  readonly groundY?: number | undefined
  readonly controlA?: Vec3Tuple | undefined
  readonly controlB?: Vec3Tuple | undefined
}

/**
 * Pre-baked flat path specification enabling zero-allocation evaluation inside hot packet loops.
 */
export interface ConduitPathSpec {
  readonly kind: ConduitPathKind
  readonly from: Vec3Tuple
  readonly to: Vec3Tuple
  /** Cubic Bézier control points `[p0x,p0y,p0z, p1x,p1y,p1z, p2x,p2y,p2z, p3x,p3y,p3z]`. */
  readonly bezier: Float32Array
  /** Polyline waypoints for `"manhattan"` and `"ground"` paths (`<= 5` points * 3 floats). */
  readonly waypoints: Float32Array
  readonly waypointCount: number
  /** Cumulative arc lengths at each waypoint (`length === waypointCount`). */
  readonly cumLengths: Float32Array
  readonly totalLength: number
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)

/**
 * Pre-computes a zero-GC `ConduitPathSpec` for `"bezier"`, `"manhattan"`, or `"ground"` routing.
 */
export const buildConduitPath = (init: ConduitPathInit): ConduitPathSpec => {
  const kind: ConduitPathKind = init.kind ?? "bezier"
  const [fx, fy, fz] = init.from
  const [tx, ty, tz] = init.to
  const dx = tx - fx
  const dy = ty - fy
  const dz = tz - fz
  const horizDist = Math.hypot(dx, dz)

  const bezier = new Float32Array(12)
  const waypoints = new Float32Array(15)
  const cumLengths = new Float32Array(5)

  if (kind === "bezier") {
    const arcHeight = init.arcHeight ?? Math.max(0.55, horizDist * 0.22)
    const peakY = Math.max(fy, ty) + arcHeight
    const cAx = init.controlA ? init.controlA[0] : fx + dx * 0.28
    const cAy = init.controlA ? init.controlA[1] : peakY
    const cAz = init.controlA ? init.controlA[2] : fz + dz * 0.28
    const cBx = init.controlB ? init.controlB[0] : fx + dx * 0.72
    const cBy = init.controlB ? init.controlB[1] : peakY
    const cBz = init.controlB ? init.controlB[2] : fz + dz * 0.72

    bezier[0] = fx
    bezier[1] = fy
    bezier[2] = fz
    bezier[3] = cAx
    bezier[4] = cAy
    bezier[5] = cAz
    bezier[6] = cBx
    bezier[7] = cBy
    bezier[8] = cBz
    bezier[9] = tx
    bezier[10] = ty
    bezier[11] = tz

    // Approximate arc length via 16-segment chord sum
    let approxLen = 0
    let px = fx
    let py = fy
    let pz = fz
    for (let i = 1; i <= 16; i++) {
      const t = i / 16
      const inv = 1 - t
      const b0 = inv * inv * inv
      const b1 = 3 * inv * inv * t
      const b2 = 3 * inv * t * t
      const b3 = t * t * t
      const nx = b0 * fx + b1 * cAx + b2 * cBx + b3 * tx
      const ny = b0 * fy + b1 * cAy + b2 * cBy + b3 * ty
      const nz = b0 * fz + b1 * cAz + b2 * cBz + b3 * tz
      approxLen += Math.hypot(nx - px, ny - py, nz - pz)
      px = nx
      py = ny
      pz = nz
    }

    return {
      kind,
      from: init.from,
      to: init.to,
      bezier,
      waypoints,
      waypointCount: 0,
      cumLengths,
      totalLength: Math.max(1e-5, approxLen)
    }
  }

  let wpCount = 0
  const pushWp = (x: number, y: number, z: number): void => {
    if (wpCount > 0) {
      const prevO = (wpCount - 1) * 3
      const dist = Math.hypot(
        x - waypoints[prevO + 0]!,
        y - waypoints[prevO + 1]!,
        z - waypoints[prevO + 2]!
      )
      if (dist < 1e-5) return
      if (wpCount >= 5) return
      cumLengths[wpCount] = cumLengths[wpCount - 1]! + dist
    } else {
      cumLengths[0] = 0
    }
    const o = wpCount * 3
    waypoints[o + 0] = x
    waypoints[o + 1] = y
    waypoints[o + 2] = z
    wpCount++
  }

  if (kind === "manhattan") {
    const elevY = init.elevationY ?? Math.max(fy, ty) + 0.35
    pushWp(fx, fy, fz)
    pushWp(fx, elevY, fz)
    pushWp(tx, elevY, fz)
    pushWp(tx, elevY, tz)
    pushWp(tx, ty, tz)
  } else {
    // "ground" road hugging `groundY`
    const groundY = init.groundY ?? 0.02
    pushWp(fx, fy, fz)
    pushWp(fx, groundY, fz)
    pushWp(tx, groundY, tz)
    pushWp(tx, ty, tz)
  }

  if (wpCount < 2) {
    // Degenerate zero-length endpoints fallback
    waypoints[0] = fx
    waypoints[1] = fy
    waypoints[2] = fz
    waypoints[3] = tx
    waypoints[4] = ty
    waypoints[5] = tz
    cumLengths[0] = 0
    cumLengths[1] = Math.max(1e-5, Math.hypot(dx, dy, dz))
    wpCount = 2
  }

  return {
    kind,
    from: init.from,
    to: init.to,
    bezier,
    waypoints,
    waypointCount: wpCount,
    cumLengths,
    totalLength: Math.max(1e-5, cumLengths[wpCount - 1]!)
  }
}

/**
 * Zero-allocation point + unit tangent evaluator writing `[px, py, pz, tx, ty, tz]` into `out`
 * starting at `outOffset`.
 */
export const sampleConduitInto = (
  spec: ConduitPathSpec,
  tInput: number,
  out: Float32Array,
  outOffset = 0
): void => {
  const t = clamp01(tInput)

  if (spec.kind === "bezier") {
    const b = spec.bezier
    const p0x = b[0]!, p0y = b[1]!, p0z = b[2]!
    const p1x = b[3]!, p1y = b[4]!, p1z = b[5]!
    const p2x = b[6]!, p2y = b[7]!, p2z = b[8]!
    const p3x = b[9]!, p3y = b[10]!, p3z = b[11]!
    const inv = 1 - t
    const inv2 = inv * inv
    const t2 = t * t

    const w0 = inv2 * inv
    const w1 = 3 * inv2 * t
    const w2 = 3 * inv * t2
    const w3 = t2 * t

    out[outOffset + 0] = w0 * p0x + w1 * p1x + w2 * p2x + w3 * p3x
    out[outOffset + 1] = w0 * p0y + w1 * p1y + w2 * p2y + w3 * p3y
    out[outOffset + 2] = w0 * p0z + w1 * p1z + w2 * p2z + w3 * p3z

    // Exact cubic Bézier derivative
    let dtx = 3 * inv2 * (p1x - p0x) + 6 * inv * t * (p2x - p1x) + 3 * t2 * (p3x - p2x)
    let dty = 3 * inv2 * (p1y - p0y) + 6 * inv * t * (p2y - p1y) + 3 * t2 * (p3y - p2y)
    let dtz = 3 * inv2 * (p1z - p0z) + 6 * inv * t * (p2z - p1z) + 3 * t2 * (p3z - p2z)
    let len = Math.hypot(dtx, dty, dtz)
    if (len < 1e-6) {
      dtx = p3x - p0x
      dty = p3y - p0y
      dtz = p3z - p0z
      len = Math.hypot(dtx, dty, dtz)
    }
    if (len < 1e-6) {
      out[outOffset + 3] = 0
      out[outOffset + 4] = 0
      out[outOffset + 5] = 1
    } else {
      out[outOffset + 3] = dtx / len
      out[outOffset + 4] = dty / len
      out[outOffset + 5] = dtz / len
    }
    return
  }

  // Arc-length parameterized polyline evaluation ("manhattan" | "ground")
  const wp = spec.waypoints
  const cl = spec.cumLengths
  const count = spec.waypointCount
  const targetDist = t * spec.totalLength

  let segIdx = count - 2
  for (let i = 0; i < count - 1; i++) {
    if (targetDist <= cl[i + 1]! + 1e-6) {
      segIdx = i
      break
    }
  }
  const d0 = cl[segIdx]!
  const d1 = cl[segIdx + 1]!
  const segLen = Math.max(1e-6, d1 - d0)
  const localT = clamp01((targetDist - d0) / segLen)

  const aO = segIdx * 3
  const bO = (segIdx + 1) * 3
  const ax = wp[aO + 0]!, ay = wp[aO + 1]!, az = wp[aO + 2]!
  const bx = wp[bO + 0]!, by = wp[bO + 1]!, bz = wp[bO + 2]!

  out[outOffset + 0] = ax + (bx - ax) * localT
  out[outOffset + 1] = ay + (by - ay) * localT
  out[outOffset + 2] = az + (bz - az) * localT

  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-6) {
    out[outOffset + 3] = 0
    out[outOffset + 4] = 0
    out[outOffset + 5] = 1
  } else {
    out[outOffset + 3] = dx / len
    out[outOffset + 4] = dy / len
    out[outOffset + 5] = dz / len
  }
}

const sampleScratch = new Float32Array(6)

export const sampleConduitPoint = (spec: ConduitPathSpec, t: number): Vec3Tuple => {
  sampleConduitInto(spec, t, sampleScratch, 0)
  return [sampleScratch[0]!, sampleScratch[1]!, sampleScratch[2]!]
}

export const sampleConduitTangent = (spec: ConduitPathSpec, t: number): Vec3Tuple => {
  sampleConduitInto(spec, t, sampleScratch, 0)
  return [sampleScratch[3]!, sampleScratch[4]!, sampleScratch[5]!]
}

// ---- Single-Draw Zero-GC DataPacketStream ----

export interface DataPacketEmitInput {
  /** Path index returned by `DataPacketStream.registerPath`. */
  readonly pathIndex: number
  readonly shape?: PacketShape | undefined
  /** Initial normalized progress `t in [0, 1]` (default `0`). */
  readonly initialT?: number | undefined
  /** Traversal speed in normalized path units per second (default `0.7`). */
  readonly speed?: number | undefined
  /** World-space packet scale (default `0.14`). */
  readonly size?: number | undefined
  readonly rgba?: RgbaTuple | undefined
  /** HDR emission intensity (default `1.65`, engages bloom). */
  readonly intensity?: number | undefined
  /** When `true`, packet wraps back to `t = 0` upon reaching `1`; otherwise despawns (default `false`). */
  readonly loop?: boolean | undefined
}

export interface DataPacketStreamOptions {
  /** Ring buffer capacity (default & max `4096`). */
  readonly capacity?: number | undefined
  readonly label?: string | undefined
  /** Automatically step packets via `World.onFrame` (default `true`). */
  readonly autoAnimate?: boolean | undefined
}

export interface DataPacketStreamHandle {
  readonly capacity: number
  /** Backing contiguous ring-buffer `Float32Array` (`capacity * PACKET_RECORD_FLOATS`). */
  readonly buffer: Float32Array
  /** Single GPU `InstancedBatch` rendering all active packets in 1 draw call. */
  readonly instancedBatch: InstancedBatch
  readonly registerPath: (path: ConduitPathSpec) => number
  readonly updatePath: (pathIndex: number, path: ConduitPathSpec) => void
  readonly emit: (packet: DataPacketEmitInput) => number
  readonly step: (dt: number) => number
  readonly clear: () => void
  readonly activeCount: () => number
  readonly totalEmitted: () => number
  readonly writeHead: () => number
  readonly getPacketShape: (slotIndex: number) => PacketShape
  readonly getPacketProgress: (slotIndex: number) => number
  readonly isSlotActive: (slotIndex: number) => boolean
}

const buildPacketGeometry = () =>
  OctahedronCapGeometry.create({
    radius: 0.5,
    height: 1.0,
    midFraction: 0.5,
    sides: 4,
    rotationY: Math.PI * 0.25,
    color: [1, 1, 1, 1],
    centeredY: true
  })

/**
 * Pure zero-GC ring-buffered packet engine writing directly into an `InstancedBatch` (or optional
 * raw `Float32Array` instance buffer) without any per-frame heap allocations.
 */
export const createDataPacketStream = (
  options?: DataPacketStreamOptions
): Effect.Effect<DataPacketStreamHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    const capacity = Math.max(
      1,
      Math.min(MAX_DATA_PACKETS, Math.floor(options?.capacity ?? MAX_DATA_PACKETS))
    )
    const label = options?.label ?? "data-packet-stream"

    const packetGeom = yield* gpu.uploadGeometry(buildPacketGeometry())
    const gpuInstBuf = yield* gpu.createInstanceBuffer(`${label}.gpu`, capacity)
    const instancedBatch = yield* world.createInstancedBatch({
      label,
      geometryHandleId: packetGeom.id,
      capacity,
      gpuBufferHandleId: gpuInstBuf.id,
      visible: true
    })

    // Contiguous ring buffer: 16 floats per packet
    // [0:pathIdx, 1:t, 2:speed, 3:size, 4..7:rgba, 8:intensity, 9:shapeCode, 10:active, 11:loop, 12..15:reserved]
    const buffer = new Float32Array(capacity * PACKET_RECORD_FLOATS)
    const paths: Array<ConduitPathSpec> = []
    const evalScratch = new Float32Array(6)

    let cursor = 0
    let emittedTotal = 0
    let liveCount = 0
    let highWater = 0

    const syncInstances = (): number => {
      const out = instancedBatch.data
      let outCount = 0
      const limit = highWater

      for (let slot = 0; slot < limit; slot++) {
        const ro = slot * PACKET_RECORD_FLOATS
        if (buffer[ro + 10]! < 0.5) continue
        const pathIdx = Math.floor(buffer[ro + 0]!)
        if (pathIdx < 0 || pathIdx >= paths.length) continue
        const path = paths[pathIdx]!

        const t = buffer[ro + 1]!
        sampleConduitInto(path, t, evalScratch, 0)
        const px = evalScratch[0]!
        const py = evalScratch[1]!
        const pz = evalScratch[2]!
        const tx = evalScratch[3]!
        const ty = evalScratch[4]!
        const tz = evalScratch[5]!

        const size = buffer[ro + 3]!
        const shapeCode = buffer[ro + 9]!
        // Shape-specific proportions in 1 instanced draw call:
        //   0 ("diamond"): equilateral crystal
        //   1 ("square"):  broad crisp block
        //   2 ("chevron"): elongated directional bolt aligned along tangent
        let sx = size
        let sy = size
        let sz = size
        if (shapeCode > 1.5) {
          sx = size * 0.72
          sy = size * 0.64
          sz = size * 1.85
        } else if (shapeCode > 0.5) {
          sx = size * 1.18
          sy = size * 0.72
          sz = size * 1.18
        }

        const yaw = Math.atan2(tx, tz)
        const horiz = Math.hypot(tx, tz)
        const pitch = -Math.atan2(ty, Math.max(1e-6, horiz))

        const io = outCount * INSTANCE_STRIDE_FLOATS
        mat4ComposeEulerTRS(out, io, px, py, pz, pitch, yaw, 0, sx, sy, sz)
        out[io + 16] = buffer[ro + 4]!
        out[io + 17] = buffer[ro + 5]!
        out[io + 18] = buffer[ro + 6]!
        out[io + 19] = buffer[ro + 7]!
        out[io + 20] = buffer[ro + 8]!
        out[io + 21] = INSTANCE_FLAG_UNLIT
        out[io + 22] = -1
        out[io + 23] = shapeCode
        outCount++
      }

      liveCount = outCount
      instancedBatch.setCount(outCount)
      if (outCount > 0) {
        instancedBatch.markDirty(0, outCount * INSTANCE_STRIDE_FLOATS)
      }
      return outCount
    }

    const emit = (packet: DataPacketEmitInput): number => {
      const slot = cursor
      cursor = (cursor + 1) % capacity
      emittedTotal += 1
      if (slot + 1 > highWater) {
        highWater = slot + 1
      }

      const ro = slot * PACKET_RECORD_FLOATS
      const rgba = packet.rgba ?? GRID_ACCENT_CYAN
      const wasActive = buffer[ro + 10]! >= 0.5
      buffer[ro + 0] = packet.pathIndex
      buffer[ro + 1] = clamp01(packet.initialT ?? 0)
      buffer[ro + 2] = Number.isFinite(packet.speed ?? 0.7) ? (packet.speed ?? 0.7) : 0.7
      buffer[ro + 3] = Math.max(0.01, packet.size ?? 0.14)
      buffer[ro + 4] = rgba[0]
      buffer[ro + 5] = rgba[1]
      buffer[ro + 6] = rgba[2]
      buffer[ro + 7] = rgba[3]
      buffer[ro + 8] = Math.max(0, packet.intensity ?? 1.65)
      buffer[ro + 9] = encodePacketShape(packet.shape ?? "diamond")
      buffer[ro + 10] = 1
      buffer[ro + 11] = packet.loop ? 1 : 0
      buffer[ro + 12] = 0
      buffer[ro + 13] = 0
      buffer[ro + 14] = 0
      buffer[ro + 15] = 0

      if (!wasActive) {
        liveCount += 1
      }
      return slot
    }

    const step = (dt: number): number => {
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      const limit = highWater
      for (let slot = 0; slot < limit; slot++) {
        const ro = slot * PACKET_RECORD_FLOATS
        if (buffer[ro + 10]! < 0.5) continue
        const nextT = buffer[ro + 1]! + buffer[ro + 2]! * safeDt
        if (buffer[ro + 11]! >= 0.5) {
          buffer[ro + 1] = nextT - Math.floor(nextT)
        } else if (nextT >= 1 || nextT < 0) {
          buffer[ro + 10] = 0
        } else {
          buffer[ro + 1] = nextT
        }
      }
      return syncInstances()
    }

    const handle: DataPacketStreamHandle = {
      capacity,
      buffer,
      instancedBatch,
      registerPath: (path) => {
        const idx = paths.length
        paths.push(path)
        return idx
      },
      updatePath: (pathIndex, path) => {
        if (pathIndex >= 0 && pathIndex < paths.length) {
          paths[pathIndex] = path
        }
      },
      emit,
      step,
      clear: () => {
        buffer.fill(0, 0, highWater * PACKET_RECORD_FLOATS)
        cursor = 0
        liveCount = 0
        highWater = 0
        instancedBatch.setCount(0)
      },
      activeCount: () => liveCount,
      totalEmitted: () => emittedTotal,
      writeHead: () => cursor,
      getPacketShape: (slotIndex) => {
        if (slotIndex < 0 || slotIndex >= capacity) return "diamond"
        return decodePacketShape(buffer[slotIndex * PACKET_RECORD_FLOATS + 9]!)
      },
      getPacketProgress: (slotIndex) => {
        if (slotIndex < 0 || slotIndex >= capacity) return 0
        return buffer[slotIndex * PACKET_RECORD_FLOATS + 1]!
      },
      isSlotActive: (slotIndex) => {
        if (slotIndex < 0 || slotIndex >= capacity) return false
        return buffer[slotIndex * PACKET_RECORD_FLOATS + 10]! >= 0.5
      }
    }

    if (options?.autoAnimate !== false) {
      yield* world.onFrame(({ dt }) => {
        step(dt)
      })
    }

    return handle
  })

/**
 * Class alias wrapper exposing `DataPacketStream.create(...)` alongside `createDataPacketStream`.
 */
export const DataPacketStream = {
  create: createDataPacketStream,
  MAX_PACKETS: MAX_DATA_PACKETS,
  RECORD_FLOATS: PACKET_RECORD_FLOATS
} as const

// ---- Shared Conduit Styling & Stroke Emission ----

interface ResolvedConduitStyle {
  readonly rgba: RgbaTuple
  readonly mode: StrokeMode
  readonly corePx: number
  readonly glowPx: number
  readonly light: number
  readonly dashPeriodPx: number
  readonly featherPx: number
}

const resolveConduitStyle = (
  state: ConduitState,
  overrideRgba?: RgbaTuple,
  overrideCorePx?: number,
  overrideGlowPx?: number,
  overrideLight?: number
): ResolvedConduitStyle => {
  switch (state) {
    case "active":
      return {
        rgba: overrideRgba ?? GRID_ACCENT_CYAN,
        mode: "pulse",
        corePx: overrideCorePx ?? 0.9,
        glowPx: overrideGlowPx ?? 4.6,
        light: overrideLight ?? 1.4,
        dashPeriodPx: 14,
        featherPx: 4
      }
    case "idle":
      return {
        rgba: overrideRgba ?? CONDUIT_IDLE_RGBA,
        mode: "solid",
        corePx: overrideCorePx ?? 0.68,
        glowPx: overrideGlowPx ?? 2.4,
        light: overrideLight ?? 0.36,
        dashPeriodPx: 14,
        featherPx: 2
      }
    case "congested":
      return {
        rgba: overrideRgba ?? CONDUIT_CONGESTED_RGBA,
        mode: "dashed",
        corePx: overrideCorePx ?? 1.0,
        glowPx: overrideGlowPx ?? 5.0,
        light: overrideLight ?? 1.15,
        dashPeriodPx: 10,
        featherPx: 2
      }
    case "error":
      return {
        rgba: overrideRgba ?? CONDUIT_ERROR_RGBA,
        mode: "dashed",
        corePx: overrideCorePx ?? 1.15,
        glowPx: overrideGlowPx ?? 5.6,
        light: overrideLight ?? 1.5,
        dashPeriodPx: 8,
        featherPx: 0
      }
  }
}

const emitConduitStrokes = (
  batch: StrokeBatch,
  spec: ConduitPathSpec,
  style: ResolvedConduitStyle,
  pulsePhase: number,
  bezierSegments: number,
  scratchA: [number, number, number],
  scratchB: [number, number, number],
  evalScratch: Float32Array
): void => {
  if (spec.kind === "bezier") {
    const segs = Math.max(2, Math.min(64, Math.floor(bezierSegments)))
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs
      const t1 = (i + 1) / segs
      sampleConduitInto(spec, t0, evalScratch, 0)
      scratchA[0] = evalScratch[0]!
      scratchA[1] = evalScratch[1]!
      scratchA[2] = evalScratch[2]!
      sampleConduitInto(spec, t1, evalScratch, 0)
      scratchB[0] = evalScratch[0]!
      scratchB[1] = evalScratch[1]!
      scratchB[2] = evalScratch[2]!

      let segLightA = style.light
      let segLightB = style.light
      if (style.mode === "pulse") {
        const dA = Math.abs(t0 - pulsePhase)
        const dB = Math.abs(t1 - pulsePhase)
        segLightA = style.light * (0.45 + 1.15 * Math.exp(-dA * dA * 32))
        segLightB = style.light * (0.45 + 1.15 * Math.exp(-dB * dB * 32))
      }

      batch.writer.push3d(
        scratchA,
        scratchB,
        style.rgba,
        style.corePx,
        style.glowPx,
        segLightA,
        segLightB,
        style.mode === "pulse" ? "solid" : style.mode,
        pulsePhase,
        style.dashPeriodPx,
        i === 0 || i === segs - 1 ? style.featherPx : 0
      )
    }
    return
  }

  const wp = spec.waypoints
  const count = spec.waypointCount
  for (let i = 0; i < count - 1; i++) {
    const aO = i * 3
    const bO = (i + 1) * 3
    scratchA[0] = wp[aO + 0]!
    scratchA[1] = wp[aO + 1]!
    scratchA[2] = wp[aO + 2]!
    scratchB[0] = wp[bO + 0]!
    scratchB[1] = wp[bO + 1]!
    scratchB[2] = wp[bO + 2]!
    const t0 = spec.cumLengths[i]! / spec.totalLength
    const t1 = spec.cumLengths[i + 1]! / spec.totalLength
    const localPulse =
      t1 > t0 ? clamp01((pulsePhase - t0) / (t1 - t0)) : 0
    const pulseActiveOnSeg = style.mode === "pulse" && pulsePhase >= t0 - 0.15 && pulsePhase <= t1 + 0.15
    batch.writer.push3d(
      scratchA,
      scratchB,
      style.rgba,
      style.corePx,
      style.glowPx,
      style.light,
      style.light,
      pulseActiveOnSeg ? "pulse" : style.mode === "pulse" ? "solid" : style.mode,
      localPulse,
      style.dashPeriodPx,
      i === 0 || i === count - 2 ? style.featherPx : 0
    )
  }
}

// ---- <DataConduit> Prefab ----

export interface DataConduitProps {
  readonly id?: string | undefined
  readonly from: Vec3Tuple
  readonly to: Vec3Tuple
  readonly pathKind?: ConduitPathKind | undefined
  readonly state?: ConduitState | undefined
  readonly arcHeight?: number | undefined
  readonly elevationY?: number | undefined
  readonly groundY?: number | undefined
  readonly controlA?: Vec3Tuple | undefined
  readonly controlB?: Vec3Tuple | undefined
  readonly segments?: number | undefined
  readonly rgba?: RgbaTuple | undefined
  readonly corePx?: number | undefined
  readonly glowPx?: number | undefined
  readonly light?: number | undefined
  readonly pulseSpeed?: number | undefined
  /** Optional shared `DataPacketStream` so many conduits share 1 packet draw call. */
  readonly packetStream?: DataPacketStreamHandle | undefined
  /** Auto-emission rate in packets/sec when `state === "active" | "congested"` (default `0`). */
  readonly packetRate?: number | undefined
  readonly packetShape?: PacketShape | undefined
  readonly packetSpeed?: number | undefined
  readonly packetSize?: number | undefined
  readonly autoAnimate?: boolean | undefined
  readonly onFrame?: ((self: DataConduitHandle, frame: FrameState) => void) | undefined
  readonly ref?: ((handle: DataConduitHandle) => void) | undefined
}

export interface DataConduitHandle {
  readonly id: string
  readonly pathKind: ConduitPathKind
  readonly strokeBatch: StrokeBatch
  readonly packetStream: DataPacketStreamHandle | null
  readonly getPathSpec: () => ConduitPathSpec
  readonly getState: () => ConduitState
  readonly setState: (state: ConduitState) => void
  readonly setEndpoints: (from: Vec3Tuple, to: Vec3Tuple) => void
  readonly setPulsePhase: (phase: number) => void
  readonly emitPacket: (
    shape?: PacketShape,
    rgba?: RgbaTuple,
    speed?: number,
    size?: number
  ) => number
  readonly samplePoint: (t: number) => Vec3Tuple
  readonly sampleTangent: (t: number) => Vec3Tuple
  readonly stepAnimation: (dt: number, elapsed: number) => void
}

/**
 * Glowing 3D vector conduit connecting two world-space anchors via cubic Bézier arc (`"bezier"`),
 * elevated orthogonal PCB trace (`"manhattan"`), or floor road (`"ground"`), supporting
 * `"active" | "idle" | "congested" | "error"` states and traveling packets via `DataPacketStream`.
 */
export const DataConduit = (
  props: DataConduitProps
): Effect.Effect<DataConduitHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const conduitId = props.id ?? `conduit.${Math.round(props.from[0] * 10)}_${Math.round(props.to[0] * 10)}`
    const pathKind: ConduitPathKind = props.pathKind ?? "bezier"
    const bezierSegments = Math.max(4, Math.min(64, Math.floor(props.segments ?? 20)))
    const pulseSpeed = props.pulseSpeed ?? 0.55
    const packetRate = Math.max(0, props.packetRate ?? 0)
    const defaultPacketShape: PacketShape = props.packetShape ?? "diamond"
    const defaultPacketSpeed = props.packetSpeed ?? 0.72
    const defaultPacketSize = props.packetSize ?? 0.14

    let state: ConduitState = props.state ?? "active"
    let pulsePhase = 0
    let emitAccumulator = 0
    let pathSpec = buildConduitPath({
      from: props.from,
      to: props.to,
      kind: pathKind,
      arcHeight: props.arcHeight,
      elevationY: props.elevationY,
      groundY: props.groundY,
      controlA: props.controlA,
      controlB: props.controlB
    })

    const strokeBatch = yield* world.createStrokeBatch({
      label: `${conduitId}.stroke`,
      maxSegments: Math.max(bezierSegments + 4, 12),
      space: "world3d"
    })

    // Use provided shared packet stream, or create an internal stream (0 draw calls while empty!)
    let stream: DataPacketStreamHandle | null = props.packetStream ?? null
    let ownsStream = false
    if (stream === null && packetRate > 0) {
      stream = yield* createDataPacketStream({
        capacity: 128,
        label: `${conduitId}.packets`,
        autoAnimate: false
      })
      ownsStream = true
    }
    const streamPathIndex = stream !== null ? stream.registerPath(pathSpec) : -1

    const scratchA: [number, number, number] = [0, 0, 0]
    const scratchB: [number, number, number] = [0, 0, 0]
    const evalScratch = new Float32Array(6)

    const rebuild = (): void => {
      strokeBatch.clear()
      const style = resolveConduitStyle(
        state,
        props.rgba,
        props.corePx,
        props.glowPx,
        props.light
      )
      emitConduitStrokes(
        strokeBatch,
        pathSpec,
        style,
        pulsePhase,
        bezierSegments,
        scratchA,
        scratchB,
        evalScratch
      )
    }

    const emitPacket: DataConduitHandle["emitPacket"] = (
      shape = defaultPacketShape,
      rgba,
      speed = defaultPacketSpeed,
      size = defaultPacketSize
    ) => {
      if (stream === null || streamPathIndex < 0) return -1
      const style = resolveConduitStyle(state, props.rgba)
      return stream.emit({
        pathIndex: streamPathIndex,
        shape,
        rgba: rgba ?? style.rgba,
        speed,
        size,
        intensity: state === "error" ? 2.0 : 1.65
      })
    }

    const stepAnimation = (dt: number, elapsed: number): void => {
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      if (state === "active" || state === "congested") {
        const rateMult = state === "congested" ? 0.35 : 1.0
        pulsePhase = ((elapsed * pulseSpeed * rateMult) % 1 + 1) % 1
      }
      if (stream !== null && packetRate > 0 && (state === "active" || state === "congested")) {
        const effRate = state === "congested" ? packetRate * 0.45 : packetRate
        emitAccumulator += safeDt * effRate
        while (emitAccumulator >= 1) {
          emitAccumulator -= 1
          emitPacket()
        }
      }
      if (ownsStream && stream !== null) {
        stream.step(safeDt)
      }
      rebuild()
    }

    rebuild()

    const handle: DataConduitHandle = {
      id: conduitId,
      pathKind,
      strokeBatch,
      packetStream: stream,
      getPathSpec: () => pathSpec,
      getState: () => state,
      setState: (next) => {
        state = next
        rebuild()
      },
      setEndpoints: (from, to) => {
        pathSpec = buildConduitPath({
          from,
          to,
          kind: pathKind,
          arcHeight: props.arcHeight,
          elevationY: props.elevationY,
          groundY: props.groundY,
          controlA: props.controlA,
          controlB: props.controlB
        })
        if (stream !== null && streamPathIndex >= 0) {
          stream.updatePath(streamPathIndex, pathSpec)
        }
        rebuild()
      },
      setPulsePhase: (phase) => {
        pulsePhase = ((phase % 1) + 1) % 1
        rebuild()
      },
      emitPacket,
      samplePoint: (t) => sampleConduitPoint(pathSpec, t),
      sampleTangent: (t) => sampleConduitTangent(pathSpec, t),
      stepAnimation
    }

    if (props.autoAnimate !== false) {
      yield* world.onFrame(({ dt, elapsed }) => {
        stepAnimation(dt, elapsed)
      })
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    if (props.ref !== undefined) {
      props.ref(handle)
    }

    return handle
  })

// ---- <NodeGraph> Prefab ----

export interface GraphNode {
  readonly id: string
  readonly position: Vec3Tuple
  readonly size?: Vec3Tuple | undefined
  readonly label?: string | undefined
  readonly state?: ConduitState | undefined
  readonly highlighted?: boolean | undefined
  readonly rgba?: RgbaTuple | undefined
  /** Optional explicit picking entityId stored into the instanced pick buffer. */
  readonly entityId?: EntityId | undefined
}

export interface GraphEdge {
  readonly id?: string | undefined
  readonly from: string
  readonly to: string
  readonly pathKind?: ConduitPathKind | undefined
  readonly state?: ConduitState | undefined
  readonly arcHeight?: number | undefined
  readonly elevationY?: number | undefined
  readonly groundY?: number | undefined
  readonly rgba?: RgbaTuple | undefined
  readonly packetShape?: PacketShape | undefined
  readonly packetRate?: number | undefined
  readonly packetSpeed?: number | undefined
  readonly packetSize?: number | undefined
}

export interface NodeGraphProps {
  readonly nodes: ReadonlyArray<GraphNode>
  readonly edges: ReadonlyArray<GraphEdge>
  readonly maxPackets?: number | undefined
  readonly bezierSegments?: number | undefined
  readonly autoAnimate?: boolean | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: NodeGraphHandle, frame: FrameState) => void) | undefined
  readonly ref?: ((handle: NodeGraphHandle) => void) | undefined
}

export interface NodeGraphHandle {
  readonly entityId: EntityId
  readonly entity: EntityHandle
  readonly nodeBatch: InstancedBatch
  readonly strokeBatch: StrokeBatch
  readonly packetStream: DataPacketStreamHandle
  readonly getNodeCount: () => number
  readonly getEdgeCount: () => number
  readonly setNodes: (nodes: ReadonlyArray<GraphNode>) => void
  readonly setEdges: (edges: ReadonlyArray<GraphEdge>) => void
  readonly setEdgeState: (edgeIdOrIndex: string | number, state: ConduitState) => void
  readonly setNodeHighlighted: (nodeId: string, highlighted: boolean) => void
  readonly emitPacket: (
    edgeIdOrIndex: string | number,
    options?: {
      readonly shape?: PacketShape | undefined
      readonly rgba?: RgbaTuple | undefined
      readonly speed?: number | undefined
      readonly size?: number | undefined
    }
  ) => number
  readonly stepAnimation: (dt: number, elapsed: number) => void
}

const resolveParentId = (explicitParent?: EntityId | undefined): Effect.Effect<EntityId | undefined> =>
  explicitParent !== undefined
    ? Effect.succeed(explicitParent)
    : Effect.serviceOption(ParentEntity).pipe(
        Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined))
      )

interface CompiledEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly pathKind: ConduitPathKind
  state: ConduitState
  readonly arcHeight?: number | undefined
  readonly elevationY?: number | undefined
  readonly groundY?: number | undefined
  readonly rgba?: RgbaTuple | undefined
  readonly packetShape: PacketShape
  readonly packetRate: number
  readonly packetSpeed: number
  readonly packetSize: number
  readonly pathIndex: number
  pathSpec: ConduitPathSpec
  emitAccumulator: number
}

/**
 * Instanced 3D node-and-conduit graph rendering all node dark-core bodies in 1 `InstancedBatch`,
 * all node wireframes + Bézier/Manhattan/ground conduits in Pass 2's shared stroke draw call,
 * and up to `4,096` traveling data packets in 1 single-draw zero-GC `DataPacketStream`.
 */
export const NodeGraph = (
  props: NodeGraphProps
): Effect.Effect<NodeGraphHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const label = props.label ?? "node-graph"
    const bezierSegments = Math.max(4, Math.min(32, Math.floor(props.bezierSegments ?? 16)))

    const originOffset: Vec3Tuple = props.position ?? [0, 0, 0]

    const entity = yield* world.spawnScoped({
      transform: {
        position: originOffset,
        rotation: props.rotation,
        scale: props.scale,
        parent
      }
    })

    const nodeGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const nodeCapacity = Math.max(16, props.nodes.length * 2)
    const nodeGpuBuf = yield* gpu.createInstanceBuffer(`${label}.nodes.gpu`, nodeCapacity)
    const nodeBatch = yield* world.createInstancedBatch({
      label: `${label}.nodes`,
      geometryHandleId: nodeGeom.id,
      capacity: nodeCapacity,
      gpuBufferHandleId: nodeGpuBuf.id
    })

    const strokeBatch = yield* world.createStrokeBatch({
      label: `${label}.strokes`,
      maxSegments: Math.max(256, props.nodes.length * 12 + props.edges.length * (bezierSegments + 4)),
      space: "world3d"
    })

    const packetStream = yield* createDataPacketStream({
      capacity: props.maxPackets ?? MAX_DATA_PACKETS,
      label: `${label}.packets`,
      autoAnimate: false
    })

    let currentNodes: Array<{
      id: string
      position: Vec3Tuple
      size: Vec3Tuple
      state: ConduitState
      highlighted: boolean
      rgba?: RgbaTuple | undefined
      entityId: EntityId
    }> = []
    const nodeMap = new Map<string, (typeof currentNodes)[number]>()
    let compiledEdges: Array<CompiledEdge> = []

    const scratchA: [number, number, number] = [0, 0, 0]
    const scratchB: [number, number, number] = [0, 0, 0]
    const evalScratch = new Float32Array(6)

    const syncNodes = (nodes: ReadonlyArray<GraphNode>): void => {
      currentNodes = []
      nodeMap.clear()
      const count = Math.min(nodes.length, nodeBatch.capacity)
      for (let i = 0; i < count; i++) {
        const n = nodes[i]!
        const worldPos: Vec3Tuple = [
          n.position[0] + originOffset[0],
          n.position[1] + originOffset[1],
          n.position[2] + originOffset[2]
        ]
        const rec = {
          id: n.id,
          position: worldPos,
          size: n.size ?? ([0.6, 0.6, 0.6] as Vec3Tuple),
          state: n.state ?? ("idle" as ConduitState),
          highlighted: n.highlighted ?? false,
          rgba: n.rgba,
          entityId: n.entityId ?? entity.id
        }
        currentNodes.push(rec)
        nodeMap.set(rec.id, rec)
        nodeBatch.setInstanceTransform(
          i,
          rec.position[0],
          rec.position[1],
          rec.position[2],
          0,
          0,
          0,
          rec.size[0],
          rec.size[1],
          rec.size[2]
        )
        nodeBatch.setInstanceColor(i, MONOLITH_FACE_SHADE, MONOLITH_FACE_SHADE, MONOLITH_FACE_SHADE, 1, 1.0)
        nodeBatch.setInstanceState(
          i,
          1.0,
          rec.highlighted ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
          rec.entityId
        )
      }
      nodeBatch.setCount(count)
    }

    const syncEdges = (edges: ReadonlyArray<GraphEdge>): void => {
      compiledEdges = []
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i]!
        const fromNode = nodeMap.get(e.from)
        const toNode = nodeMap.get(e.to)
        if (!fromNode || !toNode) continue
        const pathKind: ConduitPathKind = e.pathKind ?? "bezier"
        const pathSpec = buildConduitPath({
          from: fromNode.position,
          to: toNode.position,
          kind: pathKind,
          arcHeight: e.arcHeight,
          elevationY: e.elevationY,
          groundY: e.groundY
        })
        const pathIndex = packetStream.registerPath(pathSpec)
        compiledEdges.push({
          id: e.id ?? `${e.from}->${e.to}`,
          from: e.from,
          to: e.to,
          pathKind,
          state: e.state ?? "active",
          arcHeight: e.arcHeight,
          elevationY: e.elevationY,
          groundY: e.groundY,
          rgba: e.rgba,
          packetShape: e.packetShape ?? "diamond",
          packetRate: Math.max(0, e.packetRate ?? 0),
          packetSpeed: e.packetSpeed ?? 0.65,
          packetSize: e.packetSize ?? 0.14,
          pathIndex,
          pathSpec,
          emitAccumulator: 0
        })
      }
    }

    const rebuildStrokes = (elapsed: number): void => {
      strokeBatch.clear()

      // 1. Node wireframe cages
      for (let i = 0; i < currentNodes.length; i++) {
        const n = currentNodes[i]!
        const [cx, cy, cz] = n.position
        const hx = n.size[0] * 0.5
        const hy = n.size[1] * 0.5
        const hz = n.size[2] * 0.5
        const rgba = n.highlighted
          ? GRID_ACCENT_CYAN
          : n.rgba ?? (n.state === "error" ? CONDUIT_ERROR_RGBA : GRID_MONOCHROME_WHITE)
        const light = n.highlighted ? 1.4 : n.state === "active" ? 0.95 : 0.62
        const push = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
          scratchA[0] = ax
          scratchA[1] = ay
          scratchA[2] = az
          scratchB[0] = bx
          scratchB[1] = by
          scratchB[2] = bz
          strokeBatch.writer.push3d(scratchA, scratchB, rgba, 0.78, 3.2, light, light, "solid")
        }
        // Bottom, top, vertical edges
        push(cx - hx, cy - hy, cz - hz, cx + hx, cy - hy, cz - hz)
        push(cx + hx, cy - hy, cz - hz, cx + hx, cy - hy, cz + hz)
        push(cx + hx, cy - hy, cz + hz, cx - hx, cy - hy, cz + hz)
        push(cx - hx, cy - hy, cz + hz, cx - hx, cy - hy, cz - hz)

        push(cx - hx, cy + hy, cz - hz, cx + hx, cy + hy, cz - hz)
        push(cx + hx, cy + hy, cz - hz, cx + hx, cy + hy, cz + hz)
        push(cx + hx, cy + hy, cz + hz, cx - hx, cy + hy, cz + hz)
        push(cx - hx, cy + hy, cz + hz, cx - hx, cy + hy, cz - hz)

        push(cx - hx, cy - hy, cz - hz, cx - hx, cy + hy, cz - hz)
        push(cx + hx, cy - hy, cz - hz, cx + hx, cy + hy, cz - hz)
        push(cx + hx, cy - hy, cz + hz, cx + hx, cy + hy, cz + hz)
        push(cx - hx, cy - hy, cz + hz, cx - hx, cy + hy, cz + hz)
      }

      // 2. Edge conduits
      for (let i = 0; i < compiledEdges.length; i++) {
        const edge = compiledEdges[i]!
        const style = resolveConduitStyle(edge.state, edge.rgba)
        const rateMult = edge.state === "congested" ? 0.35 : 1.0
        const phase = ((elapsed * 0.55 * rateMult + i * 0.17) % 1 + 1) % 1
        emitConduitStrokes(
          strokeBatch,
          edge.pathSpec,
          style,
          phase,
          bezierSegments,
          scratchA,
          scratchB,
          evalScratch
        )
      }
    }

    const findEdge = (edgeIdOrIndex: string | number): CompiledEdge | undefined => {
      if (typeof edgeIdOrIndex === "number") {
        return compiledEdges[edgeIdOrIndex]
      }
      for (let i = 0; i < compiledEdges.length; i++) {
        if (compiledEdges[i]!.id === edgeIdOrIndex) return compiledEdges[i]
      }
      return undefined
    }

    let lastElapsed = 0

    const stepAnimation = (dt: number, elapsed: number): void => {
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      lastElapsed = Number.isFinite(elapsed) ? elapsed : lastElapsed + safeDt

      for (let i = 0; i < compiledEdges.length; i++) {
        const edge = compiledEdges[i]!
        if (edge.packetRate > 0 && (edge.state === "active" || edge.state === "congested")) {
          const effRate = edge.state === "congested" ? edge.packetRate * 0.45 : edge.packetRate
          edge.emitAccumulator += safeDt * effRate
          while (edge.emitAccumulator >= 1) {
            edge.emitAccumulator -= 1
            const style = resolveConduitStyle(edge.state, edge.rgba)
            packetStream.emit({
              pathIndex: edge.pathIndex,
              shape: edge.packetShape,
              rgba: style.rgba,
              speed: edge.packetSpeed,
              size: edge.packetSize,
              intensity: 1.65
            })
          }
        }
      }

      packetStream.step(safeDt)
      rebuildStrokes(lastElapsed)
    }

    syncNodes(props.nodes)
    syncEdges(props.edges)
    rebuildStrokes(0)

    const handle: NodeGraphHandle = {
      entityId: entity.id,
      entity,
      nodeBatch,
      strokeBatch,
      packetStream,
      getNodeCount: () => currentNodes.length,
      getEdgeCount: () => compiledEdges.length,
      setNodes: (nextNodes) => {
        syncNodes(nextNodes)
        // Re-anchor edges onto updated node positions
        for (let i = 0; i < compiledEdges.length; i++) {
          const edge = compiledEdges[i]!
          const fromNode = nodeMap.get(edge.from)
          const toNode = nodeMap.get(edge.to)
          if (!fromNode || !toNode) continue
          edge.pathSpec = buildConduitPath({
            from: fromNode.position,
            to: toNode.position,
            kind: edge.pathKind,
            arcHeight: edge.arcHeight,
            elevationY: edge.elevationY,
            groundY: edge.groundY
          })
          packetStream.updatePath(edge.pathIndex, edge.pathSpec)
        }
        rebuildStrokes(lastElapsed)
      },
      setEdges: (nextEdges) => {
        syncEdges(nextEdges)
        rebuildStrokes(lastElapsed)
      },
      setEdgeState: (edgeIdOrIndex, nextState) => {
        const edge = findEdge(edgeIdOrIndex)
        if (!edge) return
        edge.state = nextState
        rebuildStrokes(lastElapsed)
      },
      setNodeHighlighted: (nodeId, nextHighlighted) => {
        for (let i = 0; i < currentNodes.length; i++) {
          const rec = currentNodes[i]!
          if (rec.id !== nodeId) continue
          rec.highlighted = nextHighlighted
          nodeBatch.setInstanceState(
            i,
            1.0,
            nextHighlighted ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
            rec.entityId
          )
          break
        }
        rebuildStrokes(lastElapsed)
      },
      emitPacket: (edgeIdOrIndex, opts) => {
        const edge = findEdge(edgeIdOrIndex)
        if (!edge) return -1
        const style = resolveConduitStyle(edge.state, edge.rgba)
        return packetStream.emit({
          pathIndex: edge.pathIndex,
          shape: opts?.shape ?? edge.packetShape,
          rgba: opts?.rgba ?? style.rgba,
          speed: opts?.speed ?? edge.packetSpeed,
          size: opts?.size ?? edge.packetSize,
          intensity: edge.state === "error" ? 2.0 : 1.65
        })
      },
      stepAnimation
    }

    if (props.autoAnimate !== false) {
      yield* world.onFrame(({ dt, elapsed }) => {
        stepAnimation(dt, elapsed)
      })
    }

    if (props.onFrame !== undefined) {
      const cb = props.onFrame
      yield* world.onFrame((frame) => cb(handle, frame))
    }

    if (props.ref !== undefined) {
      props.ref(handle)
    }

    return handle
  })
