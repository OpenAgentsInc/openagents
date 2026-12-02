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
  computeChamferFootprintXZ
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

/** Exact `metaverse/worlds/grid.coax:236-237` matte dark-core and base edge linear shades. */
export const MONOLITH_FACE_SHADE = 0.008
export const MONOLITH_EDGE_SHADE_MIN = 0.35
export const MONOLITH_EDGE_SHADE_DEFAULT = 0.72
export const MONOLITH_EDGE_SHADE_MAX = 0.94

export interface MonolithBoxProps {
  /** Box dimensions `[width, height, depth]` in world units (default `[1, 1, 1]`). */
  readonly size?: Vec3Tuple | undefined
  readonly position?: Vec3Tuple | undefined
  readonly rotation?: Vec3Tuple | undefined
  readonly scale?: Vec3Tuple | undefined
  readonly parent?: EntityId | undefined
  /** Linear dark-core matte face luminance (default `0.008`, matching `metaverse/worlds/grid.coax`). */
  readonly faceShade?: number | undefined
  /** Wireframe edge color (default monochrome white `[0.94, 0.94, 0.94, 1.0]`). */
  readonly edgeRgba?: RgbaTuple | undefined
  /** Wireframe edge HDR light multiplier (default `0.72`; values `> 0.85` engage bloom). */
  readonly edgeLight?: number | undefined
  /** Analytical SDF edge core half-width in logical px (default `0.85`). */
  readonly edgeCorePx?: number | undefined
  /** Analytical SDF edge halo radius in logical px (default `3.8`). */
  readonly edgeGlowPx?: number | undefined
  /** When `true`, renders a 45-degree chamfered octagonal prism silhouette + 24-edge cage. */
  readonly cutCorners?: boolean | undefined
  /** Explicit 45-degree corner chamfer inset (defaults to `min(width, depth) * 0.14`). */
  readonly chamferSize?: number | undefined
  /** Optional vertical interior fill gauge in `[0, 1]`. */
  readonly interiorFill?: number | undefined
  /** Fill gauge accent color (default Grid Cyan `[0.216, 0.851, 0.851, 1.0]`). */
  readonly fillRgba?: RgbaTuple | undefined
  /** Active focus / selection highlight (tints cage to Grid Cyan + boosts HDR light). */
  readonly highlighted?: boolean | undefined
  readonly label?: string | undefined
  readonly onFrame?: ((self: MonolithHandle, frame: FrameState) => void) | undefined
  readonly ref?: ((handle: MonolithHandle) => void) | undefined
  readonly children?: BlueprintChild | ReadonlyArray<BlueprintChild> | undefined
}

export interface MonolithHandle {
  readonly entityId: EntityId
  readonly entity: EntityHandle
  readonly strokeBatch: StrokeBatch
  readonly size: Vec3Tuple
  readonly cutCorners: boolean
  readonly setEdgeLight: (light: number) => void
  readonly getEdgeLight: () => number
  readonly setEdgeRgba: (rgba: RgbaTuple) => void
  readonly setInteriorFill: (fill: number | undefined) => void
  readonly getInteriorFill: () => number | undefined
  readonly setHighlighted: (highlighted: boolean) => void
  readonly isHighlighted: () => boolean
  readonly setPosition: (x: number, y: number, z: number) => void
  readonly setRotation: (rx: number, ry: number, rz: number) => void
  readonly setScale: (sx: number, sy: number, sz: number) => void
}

const resolveParentId = (explicitParent?: EntityId | undefined): Effect.Effect<EntityId | undefined> =>
  explicitParent !== undefined
    ? Effect.succeed(explicitParent)
    : Effect.serviceOption(ParentEntity).pipe(
        Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined))
      )

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)

/**
 * Dark-core, bright-edge architectural monolith (`metaverse/worlds/grid.coax` `FACE_SHADE = 0.008`
 * depth-writing occluder + crisp analytical SDF wireframe cage + optional 45-degree chamfered
 * silhouette and vertical `interiorFill` gauge).
 */
export const MonolithBox = (
  props: MonolithBoxProps = {}
): Effect.Effect<MonolithHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const parent = yield* resolveParentId(props.parent)

    const [rawW, rawH, rawD] = props.size ?? [1, 1, 1]
    const w = Math.max(1e-3, rawW)
    const h = Math.max(1e-3, rawH)
    const d = Math.max(1e-3, rawD)
    const hy = h * 0.5

    const faceShade = Math.max(0, props.faceShade ?? MONOLITH_FACE_SHADE)
    const cutCorners = props.cutCorners ?? false
    const chamfer = cutCorners ? (props.chamferSize ?? Math.min(w, d) * 0.14) : 0
    const edgeCorePx = Math.max(0.25, props.edgeCorePx ?? 0.85)
    const edgeGlowPx = Math.max(1.0, props.edgeGlowPx ?? 3.8)
    const fillRgba: RgbaTuple = props.fillRgba ?? GRID_ACCENT_CYAN

    // Upload white geometry and modulate exact linear faceShade via entity tint (0 extra shaders!)
    const geometry = cutCorners
      ? ChamferBoxGeometry.create({
          width: w,
          height: h,
          depth: d,
          chamfer,
          color: [1, 1, 1, 1]
        })
      : BoxGeometry.create(w, h, d, [[1, 1, 1, 1]])

    const geomHandle = yield* gpu.uploadGeometry(geometry)

    let edgeLight = Math.max(0, props.edgeLight ?? MONOLITH_EDGE_SHADE_DEFAULT)
    let edgeRgba: RgbaTuple = props.edgeRgba ?? GRID_MONOCHROME_WHITE
    let interiorFill: number | undefined =
      props.interiorFill !== undefined ? clamp01(props.interiorFill) : undefined
    let highlighted = props.highlighted ?? false

    const applyTint = (entity: EntityHandle): void => {
      if (highlighted) {
        entity.setTint(faceShade + 0.014, faceShade + 0.052, faceShade + 0.052, 1)
      } else {
        entity.setTint(faceShade, faceShade, faceShade, 1)
      }
    }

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
        tint: highlighted
          ? [faceShade + 0.014, faceShade + 0.052, faceShade + 0.052, 1]
          : [faceShade, faceShade, faceShade, 1]
      }
    })

    // Pre-compute exact footprint polygon shared with geometry (4 corners for box, 8 for chamfered)
    const footprint = computeChamferFootprintXZ(w, d, chamfer)
    const polyN = footprint.length
    // Capacity: 3*polyN cage edges + up to 2*polyN + 4 interior fill gauge edges
    const maxSegments = polyN * 5 + 8

    const strokeBatch = yield* world.createStrokeBatch({
      label: props.label ?? `monolith.${entity.id}.cage`,
      maxSegments,
      space: "world3d",
      entityId: entity.id
    })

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

    const rebuildCage = (): void => {
      strokeBatch.clear()
      const activeRgba = highlighted ? GRID_ACCENT_CYAN : edgeRgba
      const activeLight = highlighted ? Math.max(edgeLight * 1.45, 1.35) : edgeLight
      const activeCore = highlighted ? edgeCorePx * 1.15 : edgeCorePx
      const activeGlow = highlighted ? edgeGlowPx * 1.25 : edgeGlowPx

      // 1. Structural wireframe cage (12 edges for standard box, 24 for chamfered box)
      for (let i = 0; i < polyN; i++) {
        const [x0, z0] = footprint[i]!
        const [x1, z1] = footprint[(i + 1) % polyN]!
        // Bottom perimeter edge
        pushSeg(x0, -hy, z0, x1, -hy, z1, activeRgba, activeCore, activeGlow, activeLight)
        // Top perimeter edge
        pushSeg(x0, hy, z0, x1, hy, z1, activeRgba, activeCore, activeGlow, activeLight)
        // Vertical edge
        pushSeg(x0, -hy, z0, x0, hy, z0, activeRgba, activeCore, activeGlow, activeLight)
      }

      // 2. Optional interior vertical fill gauge (waterline perimeter + illuminated vertical risers)
      if (interiorFill !== undefined && interiorFill > 0.001) {
        const fillTopY = -hy + h * interiorFill
        const inflate = 1.004
        const fillLight = highlighted ? 1.55 : 1.15
        for (let i = 0; i < polyN; i++) {
          const [x0, z0] = footprint[i]!
          const [x1, z1] = footprint[(i + 1) % polyN]!
          // Waterline perimeter collar at y = fillTopY (nudged slightly outside dark core for crisp depth pass)
          pushSeg(
            x0 * inflate,
            fillTopY,
            z0 * inflate,
            x1 * inflate,
            fillTopY,
            z1 * inflate,
            fillRgba,
            edgeCorePx * 1.05,
            edgeGlowPx * 1.2,
            fillLight
          )
        }
        // Illuminated vertical fill risers at corner indices (4 risers evenly distributed)
        const riserStep = polyN === 8 ? 2 : 1
        for (let i = 0; i < polyN; i += riserStep) {
          const [x0, z0] = footprint[i]!
          pushSeg(
            x0 * inflate,
            -hy,
            z0 * inflate,
            x0 * inflate,
            fillTopY,
            z0 * inflate,
            fillRgba,
            edgeCorePx * 1.15,
            edgeGlowPx * 1.35,
            fillLight * 0.75,
            fillLight * 1.2
          )
        }
      }
    }

    rebuildCage()

    const handle: MonolithHandle = {
      entityId: entity.id,
      entity,
      strokeBatch,
      size: [w, h, d],
      cutCorners,
      setEdgeLight: (light) => {
        edgeLight = Math.max(0, Number.isFinite(light) ? light : MONOLITH_EDGE_SHADE_DEFAULT)
        rebuildCage()
      },
      getEdgeLight: () => edgeLight,
      setEdgeRgba: (rgba) => {
        edgeRgba = rgba
        rebuildCage()
      },
      setInteriorFill: (fill) => {
        interiorFill = fill !== undefined ? clamp01(fill) : undefined
        rebuildCage()
      },
      getInteriorFill: () => interiorFill,
      setHighlighted: (next) => {
        highlighted = next
        applyTint(entity)
        rebuildCage()
      },
      isHighlighted: () => highlighted,
      setPosition: (x, y, z) => entity.setPosition(x, y, z),
      setRotation: (rx, ry, rz) => entity.setRotation(rx, ry, rz),
      setScale: (sx, sy, sz) => entity.setScale(sx, sy, sz)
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
