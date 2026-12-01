import { Effect, Scope } from "effect"
import {
  World,
  type EntityHandle,
  type EntityId,
  type FrameState
} from "../ecs.ts"
import type { Effect3dError } from "../errors.ts"
import {
  BoxGeometry,
  ChamferBoxGeometry,
  OctahedronCapGeometry,
  PlinthGeometry,
  computeChamferFootprintXZ,
  mergeGeometryData,
  type GeometryData
} from "../geometry.ts"
import { GpuBackend } from "../gpu.ts"
import type { RgbaTuple, Vec3Tuple } from "../math.ts"
import {
  ParentEntity,
  flattenChildren,
  type BlueprintChild
} from "../prefab.ts"
import type { StrokeBatch } from "../stroke.ts"
import { GRID_ACCENT_CYAN, GRID_MONOCHROME_WHITE } from "./grid-plane.ts"
import { MONOLITH_FACE_SHADE } from "./monolith.ts"

/** Exact plinth height constant from `apps/openagents-web/newland.coax:876`. */
export const PYLON_PLINTH_HEIGHT = 0.12
export const PYLON_RECEIPT_START_RADIUS = 0.5
export const PYLON_RECEIPT_END_RADIUS = 1.8
export const PYLON_DRAINING_SEGMENTS = 5

export type PylonArchetype = "unified" | "gpu" | "cpu" | "cloud" | "subagent"
export type PylonStatus = "online" | "busy" | "draining" | "stale" | "offline"

export interface PylonPlinthRing {
  /** Filled share of the ring perimeter in `[0, 1]`. */
  readonly fraction: number
  /** Domain-agnostic ring label (e.g. memory pool or capacity slot name). */
  readonly label: string
  /** Highlights this perimeter ring in Grid Cyan when `true`. */
  readonly highlight?: boolean | undefined
  /** Optional RGBA override. */
  readonly rgba?: RgbaTuple | undefined
}

export interface PylonReceiptRingState {
  readonly radius: number
  readonly progress: number
  readonly alpha: number
  readonly rgba: RgbaTuple
}

export interface PylonMeshProps {
  readonly archetype: PylonArchetype
  readonly status?: PylonStatus | undefined
  /** Normalized utilization / load in `[0, 1]`. */
  readonly load?: number | undefined
  /** Climbing data spark cadence in sparks/sec when `status === "busy"` (default `1.2`). */
  readonly sparkRate?: number | undefined
  readonly plinthRings?: ReadonlyArray<PylonPlinthRing> | undefined
  readonly selected?: boolean | undefined
  readonly label?: string | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  /** Optional phase seed to stagger oscillation across multiple pylons. */
  readonly phaseSeed?: number | undefined
  /** Automatically advance fan spin, halo pulse, sparks & receipt rings via `World.onFrame` (default `true`). */
  readonly autoAnimate?: boolean | undefined
  readonly onFrame?: ((self: PylonHandle, frame: FrameState) => void) | undefined
  readonly ref?: ((handle: PylonHandle) => void) | undefined
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}

export interface PylonHandle {
  readonly entityId: EntityId
  readonly entity: EntityHandle
  readonly archetype: PylonArchetype
  readonly machineTop: number
  readonly strokeBatch: StrokeBatch
  readonly setStatus: (status: PylonStatus) => void
  readonly getStatus: () => PylonStatus
  readonly setLoad: (load: number) => void
  readonly getLoad: () => number
  readonly getBeamHeight: () => number
  readonly setSparkRate: (sparkRate: number) => void
  readonly getSparkRate: () => number
  readonly setPlinthRings: (rings: ReadonlyArray<PylonPlinthRing>) => void
  readonly getPlinthRings: () => ReadonlyArray<PylonPlinthRing>
  readonly setSelected: (selected: boolean) => void
  readonly isSelected: () => boolean
  readonly triggerReceiptRing: (rgba?: RgbaTuple, durationSec?: number) => void
  readonly getActiveReceiptRings: () => ReadonlyArray<PylonReceiptRingState>
  readonly getFanAngle: () => number
  readonly stepAnimation: (dt: number, elapsed: number) => void
  readonly setPosition: (x: number, y: number, z: number) => void
  readonly setRotation: (rx: number, ry: number, rz: number) => void
  readonly setScale: (sx: number, sy: number, sz: number) => void
}

const PYLON_DIM_RGBA: RgbaTuple = [0.42, 0.42, 0.42, 1.0]
const PYLON_PALE_RGBA: RgbaTuple = [0.78, 0.92, 0.94, 1.0]
const MAX_RECEIPT_RINGS = 8
const FAN_SEGMENTS = 14
const RING_SEGMENTS = 24
const RECEIPT_SEGMENTS = 24

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)

/**
 * Exact machine crown top height per hardware archetype (matching `newland.coax:878-882` for
 * `unified` / `gpu` / `cpu`, plus the extended `cloud` spire and `subagent` satellite).
 */
export const computePylonMachineTop = (archetype: PylonArchetype): number => {
  switch (archetype) {
    case "unified":
      return 1.22
    case "gpu":
      return 0.86
    case "cpu":
      return 0.62
    case "cloud":
      return 1.56
    case "subagent":
      return 0.78
  }
}

/**
 * Exact `newland.coax:884-889` load beam height calculation:
 *   - `0` when `"offline"` or `"stale"`
 *   - `0.55` when `"online"` (idle)
 *   - `1.0 + 2.6 * clamp(load, 0, 1)` when `"busy"`
 *   - `1.0 + 2.6 * clamp(load, 0, 1)` (if `load > 0`) or `0.55` when `"draining"`
 */
export const computePylonBeamHeight = (status: PylonStatus, load: number): number => {
  if (status === "offline" || status === "stale") return 0
  const clamped = clamp01(load)
  if (status === "online") return 0.55
  if (status === "draining") {
    return clamped > 0 ? 1.0 + 2.6 * clamped : 0.55
  }
  return 1.0 + 2.6 * clamped
}

/**
 * Exact `newland.coax:991` climbing spark luminance envelope `sin(f * PI)` over `f in [0, 1]`.
 */
export const computeSparkLuminance = (f: number): number => Math.sin(clamp01(f) * Math.PI)

/**
 * Exact `newland.coax:999` expanding floor receipt ring radius `0.5 + 1.3 * g` (`0.5 -> 1.8`).
 */
export const computeReceiptRingRadius = (progress: number): number =>
  PYLON_RECEIPT_START_RADIUS + (PYLON_RECEIPT_END_RADIUS - PYLON_RECEIPT_START_RADIUS) * clamp01(progress)

const isStatusActive = (status: PylonStatus): boolean =>
  status !== "offline" && status !== "stale"

const resolveParentId = (explicitParent?: EntityId | undefined): Effect.Effect<EntityId | undefined> =>
  explicitParent !== undefined
    ? Effect.succeed(explicitParent)
    : Effect.serviceOption(ParentEntity).pipe(
        Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined))
      )

/**
 * Builds a single merged dark-core occluder geometry for the requested archetype so the entire
 * pylon (plinth + hardware chassis + crown) renders in 1 opaque draw call and participates as a
 * unified hit volume in GPU `r32uint` picking.
 */
export const buildPylonOccluderGeometry = (archetype: PylonArchetype): GeometryData => {
  const white: RgbaTuple = [1, 1, 1, 1]

  if (archetype === "unified") {
    const plinth = PlinthGeometry.create({
      bottomWidth: 0.88,
      bottomDepth: 0.88,
      topWidth: 0.72,
      topDepth: 0.72,
      height: PYLON_PLINTH_HEIGHT,
      color: white
    })
    const towerH = 0.95 - PYLON_PLINTH_HEIGHT
    const tower = BoxGeometry.create(0.28, towerH, 0.28, [white])
    const cap = OctahedronCapGeometry.create({
      radius: 0.13,
      height: 1.22 - 0.95,
      midFraction: (1.06 - 0.95) / (1.22 - 0.95),
      sides: 4,
      rotationY: Math.PI * 0.25,
      color: white
    })
    return mergeGeometryData("PylonOccluder(unified)", [
      { geometry: plinth },
      { geometry: tower, offset: [0, PYLON_PLINTH_HEIGHT + towerH * 0.5, 0] },
      { geometry: cap, offset: [0, 0.95, 0] }
    ])
  }

  if (archetype === "gpu") {
    const plinth = PlinthGeometry.create({
      bottomWidth: 0.88,
      bottomDepth: 0.88,
      topWidth: 0.72,
      topDepth: 0.72,
      height: PYLON_PLINTH_HEIGHT,
      color: white
    })
    const rackH = 0.86 - PYLON_PLINTH_HEIGHT
    const rack = BoxGeometry.create(0.6, rackH, 0.44, [white])
    return mergeGeometryData("PylonOccluder(gpu)", [
      { geometry: plinth },
      { geometry: rack, offset: [0, PYLON_PLINTH_HEIGHT + rackH * 0.5, 0] }
    ])
  }

  if (archetype === "cpu") {
    const plinth = PlinthGeometry.create({
      bottomWidth: 0.88,
      bottomDepth: 0.88,
      topWidth: 0.72,
      topDepth: 0.72,
      height: PYLON_PLINTH_HEIGHT,
      color: white
    })
    const bodyH = 0.52 - PYLON_PLINTH_HEIGHT
    const body = BoxGeometry.create(0.64, bodyH, 0.6, [white])
    return mergeGeometryData("PylonOccluder(cpu)", [
      { geometry: plinth },
      { geometry: body, offset: [0, PYLON_PLINTH_HEIGHT + bodyH * 0.5, 0] }
    ])
  }

  if (archetype === "cloud") {
    const plinth = PlinthGeometry.create({
      bottomWidth: 0.88,
      bottomDepth: 0.88,
      topWidth: 0.72,
      topDepth: 0.72,
      height: PYLON_PLINTH_HEIGHT,
      color: white
    })
    const spire = OctahedronCapGeometry.create({
      radius: 0.24,
      height: 1.56 - 0.3,
      midFraction: (0.86 - 0.3) / (1.56 - 0.3),
      sides: 6,
      rotationY: Math.PI / 6,
      color: white
    })
    return mergeGeometryData("PylonOccluder(cloud)", [
      { geometry: plinth },
      { geometry: spire, offset: [0, 0.3, 0] }
    ])
  }

  // "subagent": compact octagonal prism satellite over compact sloped plinth
  const plinth = PlinthGeometry.create({
    bottomWidth: 0.56,
    bottomDepth: 0.56,
    topWidth: 0.44,
    topDepth: 0.44,
    height: PYLON_PLINTH_HEIGHT,
    color: white
  })
  const prismH = 0.62 - 0.18
  const prism = ChamferBoxGeometry.create({
    width: 0.36,
    height: prismH,
    depth: 0.36,
    chamfer: 0.1,
    color: white
  })
  return mergeGeometryData("PylonOccluder(subagent)", [
    { geometry: plinth },
    { geometry: prism, offset: [0, 0.18 + prismH * 0.5, 0] }
  ])
}

interface MutableReceiptRing {
  active: boolean
  elapsed: number
  durationSec: number
  progress: number
  radius: number
  alpha: number
  rgba: RgbaTuple
}

const SUBAGENT_FOOTPRINT = computeChamferFootprintXZ(0.36, 0.36, 0.1)

/**
 * Canonical 3D Compute Pylon prefab implementing all 5 hardware archetypes from
 * `apps/openagents-web/newland.coax:844-1015` (`"unified"`, `"gpu"`, `"cpu"`, `"cloud"`, `"subagent"`),
 * exact load beam height & 5-segment dashed draining semantics, climbing data sparks (`sin(f * PI)`),
 * concentric memory/capacity plinth rings, and expanding floor receipt rings (`r = 0.5 -> 1.8`).
 */
export const PylonMesh = (
  props: PylonMeshProps
): Effect.Effect<PylonHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const archetype = props.archetype
    const machineTop = computePylonMachineTop(archetype)
    const phaseSeed = props.phaseSeed ?? 0

    let status: PylonStatus = props.status ?? "online"
    let load = clamp01(props.load ?? 0)
    let sparkRate = Math.max(0, Number.isFinite(props.sparkRate ?? 1.2) ? (props.sparkRate ?? 1.2) : 0)
    let plinthRings: ReadonlyArray<PylonPlinthRing> = props.plinthRings ? [...props.plinthRings] : []
    let selected = props.selected ?? false
    let fanAngle = 0
    let lastElapsed = 0

    const geomHandle = yield* gpu.uploadGeometry(buildPylonOccluderGeometry(archetype))

    const entity = yield* world.spawnScoped({
      transform: {
        position: props.position ?? [0, 0, 0],
        rotation: props.rotation,
        scale: props.scale,
        parent
      },
      mesh: {
        geometryHandleId: geomHandle.id,
        shaderHandleId: 0,
        tint: selected
          ? [MONOLITH_FACE_SHADE + 0.014, MONOLITH_FACE_SHADE + 0.052, MONOLITH_FACE_SHADE + 0.052, 1]
          : [MONOLITH_FACE_SHADE, MONOLITH_FACE_SHADE, MONOLITH_FACE_SHADE, 1]
      }
    })

    // Generous fixed-capacity stroke batch covering archetype wireframe + 8 plinth rings + beam + sparks + 8 receipt rings
    const strokeBatch = yield* world.createStrokeBatch({
      label: props.label ?? `pylon.${archetype}.${entity.id}`,
      maxSegments: 768,
      space: "world3d",
      entityId: entity.id
    })

    // Zero-GC pre-allocated floor receipt ring pool
    const receiptPool: Array<MutableReceiptRing> = []
    for (let i = 0; i < MAX_RECEIPT_RINGS; i++) {
      receiptPool.push({
        active: false,
        elapsed: 0,
        durationSec: 0.9,
        progress: 1,
        radius: PYLON_RECEIPT_START_RADIUS,
        alpha: 0,
        rgba: GRID_ACCENT_CYAN
      })
    }

    // Reusable scratch vectors to avoid per-frame tuple allocations in hot stroke emission
    const segA: [number, number, number] = [0, 0, 0]
    const segB: [number, number, number] = [0, 0, 0]

    const pushSeg = (
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      rgba: RgbaTuple,
      corePx: number,
      glowPx: number,
      lightA: number,
      lightB = lightA
    ): void => {
      segA[0] = ax
      segA[1] = ay
      segA[2] = az
      segB[0] = bx
      segB[1] = by
      segB[2] = bz
      strokeBatch.writer.push3d(segA, segB, rgba, corePx, glowPx, lightA, lightB, "solid")
    }

    const pushBoxWire = (
      hx: number,
      hz: number,
      y0: number,
      y1: number,
      rgba: RgbaTuple,
      light: number,
      corePx = 0.78,
      glowPx = 3.2
    ): void => {
      // Bottom 4 edges
      pushSeg(-hx, y0, -hz, hx, y0, -hz, rgba, corePx, glowPx, light)
      pushSeg(hx, y0, -hz, hx, y0, hz, rgba, corePx, glowPx, light)
      pushSeg(hx, y0, hz, -hx, y0, hz, rgba, corePx, glowPx, light)
      pushSeg(-hx, y0, hz, -hx, y0, -hz, rgba, corePx, glowPx, light)
      // Top 4 edges
      pushSeg(-hx, y1, -hz, hx, y1, -hz, rgba, corePx, glowPx, light)
      pushSeg(hx, y1, -hz, hx, y1, hz, rgba, corePx, glowPx, light)
      pushSeg(hx, y1, hz, -hx, y1, hz, rgba, corePx, glowPx, light)
      pushSeg(-hx, y1, hz, -hx, y1, -hz, rgba, corePx, glowPx, light)
      // Vertical 4 uprights
      pushSeg(-hx, y0, -hz, -hx, y1, -hz, rgba, corePx, glowPx, light)
      pushSeg(hx, y0, -hz, hx, y1, -hz, rgba, corePx, glowPx, light)
      pushSeg(hx, y0, hz, hx, y1, hz, rgba, corePx, glowPx, light)
      pushSeg(-hx, y0, hz, -hx, y1, hz, rgba, corePx, glowPx, light)
    }

    const pushPlinthWire = (
      bh: number,
      th: number,
      rgba: RgbaTuple,
      light: number
    ): void => {
      const y0 = 0.002
      const y1 = PYLON_PLINTH_HEIGHT
      // Base perimeter
      pushSeg(-bh, y0, -bh, bh, y0, -bh, rgba, 0.7, 2.8, light)
      pushSeg(bh, y0, -bh, bh, y0, bh, rgba, 0.7, 2.8, light)
      pushSeg(bh, y0, bh, -bh, y0, bh, rgba, 0.7, 2.8, light)
      pushSeg(-bh, y0, bh, -bh, y0, -bh, rgba, 0.7, 2.8, light)
      // Top perimeter
      pushSeg(-th, y1, -th, th, y1, -th, rgba, 0.7, 2.8, light)
      pushSeg(th, y1, -th, th, y1, th, rgba, 0.7, 2.8, light)
      pushSeg(th, y1, th, -th, y1, th, rgba, 0.7, 2.8, light)
      pushSeg(-th, y1, th, -th, y1, -th, rgba, 0.7, 2.8, light)
      // 4 sloped corner ribs
      pushSeg(-bh, y0, -bh, -th, y1, -th, rgba, 0.65, 2.6, light * 0.9)
      pushSeg(bh, y0, -bh, th, y1, -th, rgba, 0.65, 2.6, light * 0.9)
      pushSeg(bh, y0, bh, th, y1, th, rgba, 0.65, 2.6, light * 0.9)
      pushSeg(-bh, y0, bh, -th, y1, th, rgba, 0.65, 2.6, light * 0.9)
    }

    const pushLoopXZ = (
      cx: number,
      cy: number,
      cz: number,
      radius: number,
      segments: number,
      rgba: RgbaTuple,
      light: number,
      corePx = 0.72,
      glowPx = 3.0,
      arcFraction = 1.0
    ): void => {
      const frac = clamp01(arcFraction)
      if (frac <= 0.001 || radius <= 0.001 || light <= 0.001) return
      const steps = Math.max(1, Math.round(segments * frac))
      const totalAngle = Math.PI * 2 * frac
      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * totalAngle
        const a1 = ((i + 1) / steps) * totalAngle
        pushSeg(
          cx + Math.cos(a0) * radius,
          cy,
          cz + Math.sin(a0) * radius,
          cx + Math.cos(a1) * radius,
          cy,
          cz + Math.sin(a1) * radius,
          rgba,
          corePx,
          glowPx,
          light
        )
      }
    }

    const pushDiamond3d = (
      cx: number,
      cy: number,
      cz: number,
      radius: number,
      rgba: RgbaTuple,
      light: number,
      corePx = 0.9,
      glowPx = 4.6
    ): void => {
      if (light <= 0.002) return
      // Two orthogonal vertical diamond loops (XY + ZY) for view-independent 3D crispness
      pushSeg(cx, cy + radius, cz, cx + radius, cy, cz, rgba, corePx, glowPx, light)
      pushSeg(cx + radius, cy, cz, cx, cy - radius, cz, rgba, corePx, glowPx, light)
      pushSeg(cx, cy - radius, cz, cx - radius, cy, cz, rgba, corePx, glowPx, light)
      pushSeg(cx - radius, cy, cz, cx, cy + radius, cz, rgba, corePx, glowPx, light)

      pushSeg(cx, cy + radius, cz, cx, cy, cz + radius, rgba, corePx, glowPx, light)
      pushSeg(cx, cy, cz + radius, cx, cy - radius, cz, rgba, corePx, glowPx, light)
      pushSeg(cx, cy - radius, cz, cx, cy, cz - radius, rgba, corePx, glowPx, light)
      pushSeg(cx, cy, cz - radius, cx, cy + radius, cz, rgba, corePx, glowPx, light)
    }

    const updateEntityTint = (): void => {
      if (selected) {
        entity.setTint(
          MONOLITH_FACE_SHADE + 0.014,
          MONOLITH_FACE_SHADE + 0.052,
          MONOLITH_FACE_SHADE + 0.052,
          1
        )
      } else {
        entity.setTint(MONOLITH_FACE_SHADE, MONOLITH_FACE_SHADE, MONOLITH_FACE_SHADE, 1)
      }
    }

    const rebuildStrokes = (elapsed: number): void => {
      strokeBatch.clear()

      const active = isStatusActive(status)
      const isBusy = status === "busy"
      const isDraining = status === "draining"
      const bodyLight = (active ? 0.72 : 0.28) * (selected ? 1.45 : 1.0)
      const bodyRgba = selected ? GRID_ACCENT_CYAN : GRID_MONOCHROME_WHITE
      const plinthRgba = selected ? GRID_ACCENT_CYAN : PYLON_DIM_RGBA
      const plinthLight = selected ? 0.78 : 0.5
      const lampRgba = isBusy ? PYLON_PALE_RGBA : selected ? GRID_ACCENT_CYAN : PYLON_DIM_RGBA
      const lampLight = isBusy
        ? 0.65 + 0.3 * Math.sin(elapsed * 4.0 + phaseSeed)
        : active
          ? 0.34
          : 0.16

      // 1. Sloped Plinth
      if (archetype === "subagent") {
        pushPlinthWire(0.28, 0.22, plinthRgba, plinthLight)
      } else {
        pushPlinthWire(0.44, 0.36, plinthRgba, plinthLight)
      }

      // 2. Concentric Perimeter Capacity Rings (`plinthRings`)
      const baseRingR = archetype === "subagent" ? 0.4 : 0.56
      for (let i = 0; i < plinthRings.length; i++) {
        const ring = plinthRings[i]!
        const r = baseRingR + i * 0.1
        const ringColor = ring.rgba ?? (ring.highlight ? GRID_ACCENT_CYAN : GRID_MONOCHROME_WHITE)
        // Faint track ring
        pushLoopXZ(0, 0.012, 0, r, RING_SEGMENTS, PYLON_DIM_RGBA, 0.2, 0.55, 2.0, 1.0)
        // Active filled arc
        if (ring.fraction > 0.001) {
          pushLoopXZ(
            0,
            0.015,
            0,
            r,
            RING_SEGMENTS,
            ringColor,
            ring.highlight ? 1.2 : 0.85,
            ring.highlight ? 0.95 : 0.78,
            ring.highlight ? 4.4 : 3.2,
            ring.fraction
          )
        }
      }

      // 3. Hardware Archetype Silhouette (`newland.coax:913-963` + `cloud` & `subagent`)
      if (archetype === "unified") {
        // Slim vertical tower (hx=0.14, hz=0.14, y=0.12..0.95)
        pushBoxWire(0.14, 0.14, PYLON_PLINTH_HEIGHT, 0.95, bodyRgba, bodyLight)
        // Octahedral crystal cap (top=1.22, equator y=1.06 r=0.13 rotated pi/4, bot=0.95)
        for (let k = 0; k < 4; k++) {
          const a0 = k * Math.PI * 0.5 + 0.78539816
          const a1 = a0 + Math.PI * 0.5
          const m0x = 0.13 * Math.cos(a0)
          const m0z = 0.13 * Math.sin(a0)
          const m1x = 0.13 * Math.cos(a1)
          const m1z = 0.13 * Math.sin(a1)
          pushSeg(m0x, 1.06, m0z, m1x, 1.06, m1z, bodyRgba, 0.8, 3.6, bodyLight)
          pushSeg(m0x, 1.06, m0z, 0, 1.22, 0, bodyRgba, 0.82, 3.8, bodyLight * 1.1)
          pushSeg(m0x, 1.06, m0z, 0, 0.95, 0, bodyRgba, 0.7, 2.8, bodyLight * 0.6)
        }
        // Glowing front vertical status seam
        pushSeg(0.04, 0.3, 0.142, 0.04, 0.85, 0.142, lampRgba, 0.95, 4.6, lampLight * 1.25)
      } else if (archetype === "gpu") {
        // Blade rack chassis (hx=0.30, hz=0.22, y=0.12..0.86)
        pushBoxWire(0.3, 0.22, PYLON_PLINTH_HEIGHT, 0.86, bodyRgba, bodyLight)
        // 5 illuminated blade bars on front (+Z) and right (+X) faces
        for (let b = 0; b < 5; b++) {
          const y = 0.24 + b * 0.12
          pushSeg(-0.25, y, 0.222, 0.25, y, 0.222, lampRgba, 0.85, 4.0, lampLight)
          pushSeg(0.302, y, -0.17, 0.302, y, 0.17, lampRgba, 0.78, 3.4, lampLight * 0.7)
        }
        // Twin wireframe cooling fans on top spinning proportional to load
        for (let f = 0; f < 2; f++) {
          const fx = -0.14 + f * 0.28
          pushLoopXZ(fx, 0.862, 0, 0.11, FAN_SEGMENTS, bodyRgba, bodyLight * 0.65, 0.68, 2.8, 1.0)
          for (let b = 0; b < 2; b++) {
            const a = fanAngle + b * Math.PI * 0.5 + f
            const dx = 0.09 * Math.cos(a)
            const dz = 0.09 * Math.sin(a)
            pushSeg(fx - dx, 0.864, -dz, fx + dx, 0.864, dz, lampRgba, 0.75, 3.2, lampLight * 0.85)
          }
        }
      } else if (archetype === "cpu") {
        // Squat chassis (hx=0.32, hz=0.30, y=0.12..0.52)
        pushBoxWire(0.32, 0.3, PYLON_PLINTH_HEIGHT, 0.52, bodyRgba, bodyLight)
        // Front IC chip outline + 6 side pins (3 left, 3 right)
        const cz = 0.302
        pushSeg(-0.1, 0.22, cz, 0.1, 0.22, cz, lampRgba, 0.85, 3.8, lampLight)
        pushSeg(0.1, 0.22, cz, 0.1, 0.42, cz, lampRgba, 0.85, 3.8, lampLight)
        pushSeg(0.1, 0.42, cz, -0.1, 0.42, cz, lampRgba, 0.85, 3.8, lampLight)
        pushSeg(-0.1, 0.42, cz, -0.1, 0.22, cz, lampRgba, 0.85, 3.8, lampLight)
        for (let k = 0; k < 3; k++) {
          const py = 0.26 + k * 0.06
          pushSeg(-0.15, py, cz, -0.1, py, cz, lampRgba, 0.72, 3.0, lampLight * 0.75)
          pushSeg(0.1, py, cz, 0.15, py, cz, lampRgba, 0.72, 3.0, lampLight * 0.75)
        }
        // 5 top heatsink fins
        for (let k = 0; k < 5; k++) {
          const fz = -0.22 + k * 0.11
          pushSeg(-0.26, 0.52, fz, -0.26, 0.6, fz, bodyRgba, 0.72, 2.8, bodyLight * 0.65)
          pushSeg(-0.26, 0.6, fz, 0.26, 0.6, fz, bodyRgba, 0.72, 2.8, bodyLight * 0.65)
          pushSeg(0.26, 0.52, fz, 0.26, 0.6, fz, bodyRgba, 0.72, 2.8, bodyLight * 0.65)
        }
      } else if (archetype === "cloud") {
        // Floating plinth ring suspended at y=0.22 over sloped base
        const hoverY = 0.22 + (active ? 0.015 * Math.sin(elapsed * 2.2 + phaseSeed) : 0)
        pushLoopXZ(0, hoverY, 0, 0.34, 16, lampRgba, Math.max(0.45, lampLight), 0.85, 3.8, 1.0)
        // 4 subtle hover tether ticks from plinth top to floating ring
        for (let k = 0; k < 4; k++) {
          const a = k * Math.PI * 0.5 + Math.PI * 0.25
          pushSeg(
            0.3 * Math.cos(a),
            PYLON_PLINTH_HEIGHT,
            0.3 * Math.sin(a),
            0.34 * Math.cos(a),
            hoverY,
            0.34 * Math.sin(a),
            plinthRgba,
            0.6,
            2.4,
            0.4
          )
        }
        // Tall faceted 6-sided diamond lattice spire (bot=0.30, eq=0.86 r=0.24, crown=1.24 r=0.14, top=1.56)
        const sides = 6
        for (let k = 0; k < sides; k++) {
          const a0 = Math.PI / 6 + (k * Math.PI * 2) / sides
          const a1 = Math.PI / 6 + ((k + 1) * Math.PI * 2) / sides
          const e0x = 0.24 * Math.cos(a0)
          const e0z = 0.24 * Math.sin(a0)
          const e1x = 0.24 * Math.cos(a1)
          const e1z = 0.24 * Math.sin(a1)
          const c0x = 0.14 * Math.cos(a0)
          const c0z = 0.14 * Math.sin(a0)
          const c1x = 0.14 * Math.cos(a1)
          const c1z = 0.14 * Math.sin(a1)
          // Lower pyramid ribs
          pushSeg(0, 0.3, 0, e0x, 0.86, e0z, bodyRgba, 0.78, 3.4, bodyLight * 0.85)
          // Equatorial hexagon
          pushSeg(e0x, 0.86, e0z, e1x, 0.86, e1z, bodyRgba, 0.84, 3.8, bodyLight)
          // Mid lattice struts & cross-diagonals
          pushSeg(e0x, 0.86, e0z, c0x, 1.24, c0z, bodyRgba, 0.8, 3.6, bodyLight)
          pushSeg(e0x, 0.86, e0z, c1x, 1.24, c1z, lampRgba, 0.65, 2.8, lampLight * 0.7)
          // Upper crown hexagon & apex ribs
          pushSeg(c0x, 1.24, c0z, c1x, 1.24, c1z, bodyRgba, 0.78, 3.4, bodyLight * 0.95)
          pushSeg(c0x, 1.24, c0z, 0, 1.56, 0, bodyRgba, 0.82, 3.8, bodyLight * 1.1)
        }
        // Central glowing lattice spine
        pushSeg(0, 0.38, 0, 0, 1.48, 0, lampRgba, 0.95, 4.8, lampLight * 1.2)
      } else {
        // "subagent": compact octagonal prism satellite (y=0.18..0.62) + beacon spine (0.12..0.78)
        const n = SUBAGENT_FOOTPRINT.length
        for (let i = 0; i < n; i++) {
          const [x0, z0] = SUBAGENT_FOOTPRINT[i]!
          const [x1, z1] = SUBAGENT_FOOTPRINT[(i + 1) % n]!
          pushSeg(x0, 0.18, z0, x1, 0.18, z1, bodyRgba, 0.72, 3.0, bodyLight * 0.9)
          pushSeg(x0, 0.62, z0, x1, 0.62, z1, bodyRgba, 0.78, 3.4, bodyLight)
          pushSeg(x0, 0.18, z0, x0, 0.62, z0, bodyRgba, 0.72, 3.0, bodyLight * 0.85)
        }
        // Central beacon spine & diamond collar
        pushSeg(0, PYLON_PLINTH_HEIGHT, 0, 0, 0.78, 0, lampRgba, 0.95, 4.6, lampLight * 1.2)
        pushDiamond3d(0, 0.72, 0, 0.075, selected ? GRID_ACCENT_CYAN : lampRgba, Math.max(0.5, lampLight * 1.1), 0.8, 3.8)
      }

      // 4. Vertical Load Beam, Tip Diamond, Pulsing Outer Halo & Climbing Sparks
      const beamH = computePylonBeamHeight(status, load)
      if (beamH > 0) {
        const beamLight = isBusy
          ? 0.7 + 0.75 * load
          : isDraining
            ? (load > 0 ? 0.6 + 0.55 * load : 0.42)
            : 0.32
        const beamRgba = selected ? GRID_ACCENT_CYAN : GRID_MONOCHROME_WHITE

        if (isDraining) {
          // 5 broken segments with gaps, strictly fading upward (`newland.coax:973-976`)
          for (let k = 0; k < PYLON_DRAINING_SEGMENTS; k++) {
            const f0 = k / PYLON_DRAINING_SEGMENTS
            const f1 = f0 + 0.12
            const segLight = beamLight * (1.0 - 0.15 * k) * 0.8
            pushSeg(
              0,
              machineTop + beamH * f0,
              0,
              0,
              machineTop + beamH * f1,
              0,
              beamRgba,
              0.9,
              6.0,
              segLight,
              segLight * 0.92
            )
          }
        } else {
          // Solid vertical load beam
          pushSeg(
            0,
            machineTop,
            0,
            0,
            machineTop + beamH,
            0,
            beamRgba,
            0.9,
            6.0,
            beamLight,
            beamLight * 0.92
          )
        }

        // Beam tip white diamond
        const tipY = machineTop + beamH
        pushDiamond3d(0, tipY, 0, 0.075, GRID_MONOCHROME_WHITE, 1.05, 0.9, 4.4)

        // Pulsing outer cyan halo when busy
        if (isBusy) {
          const haloR = 0.13 + 0.035 * Math.sin(elapsed * 2.0 + phaseSeed)
          pushDiamond3d(0, tipY, 0, haloR, GRID_ACCENT_CYAN, 0.95, 0.85, 5.2)

          // Climbing data sparks (`sin(f * PI)` luminance envelope)
          if (sparkRate > 0) {
            const sparkCount = Math.max(1, Math.min(6, Math.ceil(sparkRate * 0.6)))
            const speed = 0.35 + sparkRate * 0.2
            for (let s = 0; s < sparkCount; s++) {
              const raw = elapsed * speed + phaseSeed * 0.37 + s / sparkCount
              const f = raw - Math.floor(raw)
              const lum = computeSparkLuminance(f)
              if (lum > 0.02) {
                pushDiamond3d(
                  0,
                  machineTop + beamH * f,
                  0,
                  0.055,
                  GRID_ACCENT_CYAN,
                  1.35 * lum,
                  0.9,
                  5.0
                )
              }
            }
          }
        }
      }

      // 5. Expanding Floor Receipt Rings (`r = 0.5 -> 1.8`, fading alpha)
      for (let i = 0; i < receiptPool.length; i++) {
        const rr = receiptPool[i]!
        if (!rr.active || rr.alpha <= 0.005) continue
        pushLoopXZ(
          0,
          0.014,
          0,
          rr.radius,
          RECEIPT_SEGMENTS,
          rr.rgba,
          rr.alpha * 1.15,
          0.85,
          4.2,
          1.0
        )
      }
    }

    const stepAnimation = (dt: number, elapsed: number): void => {
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      lastElapsed = Number.isFinite(elapsed) ? elapsed : lastElapsed + safeDt

      // GPU cooling fan spin proportional to load
      if (archetype === "gpu" && isStatusActive(status)) {
        const angularVel =
          status === "busy"
            ? 2.0 + 10.0 * load
            : status === "draining"
              ? 1.0 + 4.0 * load
              : 0.6
        fanAngle = (fanAngle + safeDt * angularVel) % (Math.PI * 2)
      }

      // Advance floor receipt rings (`r = 0.5 -> 1.8`)
      for (let i = 0; i < receiptPool.length; i++) {
        const rr = receiptPool[i]!
        if (!rr.active) continue
        rr.elapsed += safeDt
        const g = rr.elapsed / rr.durationSec
        if (g >= 1) {
          rr.active = false
          rr.progress = 1
          rr.radius = PYLON_RECEIPT_END_RADIUS
          rr.alpha = 0
        } else {
          rr.progress = g
          rr.radius = computeReceiptRingRadius(g)
          rr.alpha = 0.55 * (1 - g)
        }
      }

      rebuildStrokes(lastElapsed)
    }

    const triggerReceiptRing: PylonHandle["triggerReceiptRing"] = (
      rgba = GRID_ACCENT_CYAN,
      durationSec = 0.9
    ) => {
      let slot = receiptPool[0]!
      let highestProgress = -1
      for (let i = 0; i < receiptPool.length; i++) {
        const cand = receiptPool[i]!
        if (!cand.active) {
          slot = cand
          break
        }
        if (cand.progress > highestProgress) {
          highestProgress = cand.progress
          slot = cand
        }
      }
      slot.active = true
      slot.elapsed = 0
      slot.durationSec = Math.max(0.1, durationSec)
      slot.progress = 0
      slot.radius = PYLON_RECEIPT_START_RADIUS
      slot.alpha = 0.55
      slot.rgba = rgba
      rebuildStrokes(lastElapsed)
    }

    // Initial emission
    rebuildStrokes(0)

    const handle: PylonHandle = {
      entityId: entity.id,
      entity,
      archetype,
      machineTop,
      strokeBatch,
      setStatus: (next) => {
        status = next
        rebuildStrokes(lastElapsed)
      },
      getStatus: () => status,
      setLoad: (next) => {
        load = clamp01(next)
        rebuildStrokes(lastElapsed)
      },
      getLoad: () => load,
      getBeamHeight: () => computePylonBeamHeight(status, load),
      setSparkRate: (next) => {
        sparkRate = Math.max(0, Number.isFinite(next) ? next : 0)
        rebuildStrokes(lastElapsed)
      },
      getSparkRate: () => sparkRate,
      setPlinthRings: (rings) => {
        plinthRings = [...rings]
        rebuildStrokes(lastElapsed)
      },
      getPlinthRings: () => plinthRings,
      setSelected: (next) => {
        selected = next
        updateEntityTint()
        rebuildStrokes(lastElapsed)
      },
      isSelected: () => selected,
      triggerReceiptRing,
      getActiveReceiptRings: () => {
        const out: Array<PylonReceiptRingState> = []
        for (let i = 0; i < receiptPool.length; i++) {
          const rr = receiptPool[i]!
          if (!rr.active) continue
          out.push({
            radius: rr.radius,
            progress: rr.progress,
            alpha: rr.alpha,
            rgba: rr.rgba
          })
        }
        return out
      },
      getFanAngle: () => fanAngle,
      stepAnimation,
      setPosition: (x, y, z) => entity.setPosition(x, y, z),
      setRotation: (rx, ry, rz) => entity.setRotation(rx, ry, rz),
      setScale: (sx, sy, sz) => entity.setScale(sx, sy, sz)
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

    for (const child of flattenChildren(props.children)) {
      yield* child.pipe(Effect.provideService(ParentEntity, entity.id))
    }

    if (props.ref !== undefined) {
      props.ref(handle)
    }

    return handle
  })
