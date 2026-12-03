/**
 * Pure-TS deterministic 3D collision & kinematic character physics for `@openagentsinc/effect-3d/sim`.
 *
 * Supports AABB intersection/sweep, capsule-vs-AABB separation, heightfield ground contact,
 * spatial hash grid broadphase, and fixed-step kinematic capsule integration.
 * Zero DOM/GPU/Node dependencies — identical across browser, Vitest, and Cloud Run.
 */

export interface Vec3 {
  readonly x: number
  readonly y: number
  readonly z: number
}

export interface Aabb3 {
  readonly id?: string | undefined
  readonly minX: number
  readonly minY: number
  readonly minZ: number
  readonly maxX: number
  readonly maxY: number
  readonly maxZ: number
}

export interface Capsule3 {
  /** Feet / bottom center world position (y is ground contact point). */
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly height: number
}

export type HeightfieldSampler = (x: number, z: number) => number

export interface KinematicBodyState {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly vx: number
  readonly vy: number
  readonly vz: number
  readonly yaw: number
  readonly grounded: boolean
}

export interface KinematicStepInput {
  readonly moveX: number
  readonly moveZ: number
  readonly jump: boolean
  readonly yaw: number
}

export interface KinematicPhysicsConfig {
  readonly radius?: number | undefined
  readonly height?: number | undefined
  readonly gravity?: number | undefined
  readonly moveSpeed?: number | undefined
  readonly jumpVelocity?: number | undefined
  readonly stepHeight?: number | undefined
  readonly airControl?: number | undefined
  readonly worldBounds?: number | undefined
}

// Quantize physics outputs to 1e-5 precision to keep cross-runtime math rock-solid
const q5 = (v: number): number => {
  if (!Number.isFinite(v)) return 0
  const r = Math.round(v * 100000) / 100000
  return Object.is(r, -0) ? 0 : r
}

export const aabbFromCenterHalf = (
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  id?: string
): Aabb3 => ({
  id,
  minX: cx - hx,
  minY: cy - hy,
  minZ: cz - hz,
  maxX: cx + hx,
  maxY: cy + hy,
  maxZ: cz + hz
})

export const aabbIntersects = (a: Aabb3, b: Aabb3): boolean =>
  a.minX < b.maxX &&
  a.maxX > b.minX &&
  a.minY < b.maxY &&
  a.maxY > b.minY &&
  a.minZ < b.maxZ &&
  a.maxZ > b.minZ

export const pointInAabb = (x: number, y: number, z: number, box: Aabb3): boolean =>
  x >= box.minX &&
  x <= box.maxX &&
  y >= box.minY &&
  y <= box.maxY &&
  z >= box.minZ &&
  z <= box.maxZ

export interface SweepHit {
  readonly hit: boolean
  readonly t: number
  readonly normalX: number
  readonly normalY: number
  readonly normalZ: number
}

/**
 * Deterministic slab-method swept AABB vs static AABB test over motion `(dx, dy, dz)`.
 */
export const aabbSweep = (
  moving: Aabb3,
  dx: number,
  dy: number,
  dz: number,
  target: Aabb3
): SweepHit => {
  const axisRange = (
    mMin: number,
    mMax: number,
    tMin: number,
    tMax: number,
    delta: number
  ): readonly [number, number, number] => {
    if (Math.abs(delta) < 1e-9) {
      if (mMax <= tMin || mMin >= tMax) return [2, -1, 0]
      return [-Infinity, Infinity, 0]
    }
    const inv = 1 / delta
    const entry = delta > 0 ? (tMin - mMax) * inv : (tMax - mMin) * inv
    const exit = delta > 0 ? (tMax - mMin) * inv : (tMin - mMax) * inv
    return [entry, exit, delta > 0 ? -1 : 1]
  }

  const [ex, xx, nx] = axisRange(moving.minX, moving.maxX, target.minX, target.maxX, dx)
  const [ey, xy, ny] = axisRange(moving.minY, moving.maxY, target.minY, target.maxY, dy)
  const [ez, xz, nz] = axisRange(moving.minZ, moving.maxZ, target.minZ, target.maxZ, dz)

  const entryTime = Math.max(ex, ey, ez)
  const exitTime = Math.min(xx, xy, xz)

  if (entryTime > exitTime || entryTime < 0 || entryTime > 1) {
    return { hit: false, t: 1, normalX: 0, normalY: 0, normalZ: 0 }
  }

  if (entryTime === ex) return { hit: true, t: entryTime, normalX: nx, normalY: 0, normalZ: 0 }
  if (entryTime === ey) return { hit: true, t: entryTime, normalX: 0, normalY: ny, normalZ: 0 }
  return { hit: true, t: entryTime, normalX: 0, normalY: 0, normalZ: nz }
}

export interface CapsuleSeparation {
  readonly hit: boolean
  readonly pushX: number
  readonly pushY: number
  readonly pushZ: number
  readonly groundedOnBox: boolean
}

/**
 * Computes minimum separation vector pushing an upright capsule out of an AABB.
 */
export const capsuleVsAabb = (capsule: Capsule3, box: Aabb3): CapsuleSeparation => {
  const capBottom = capsule.y
  const capTop = capsule.y + capsule.height
  if (capTop <= box.minY || capBottom >= box.maxY) {
    return { hit: false, pushX: 0, pushY: 0, pushZ: 0, groundedOnBox: false }
  }

  // Clamp capsule center XZ against box XZ
  const closestX = Math.max(box.minX, Math.min(capsule.x, box.maxX))
  const closestZ = Math.max(box.minZ, Math.min(capsule.z, box.maxZ))
  const dx = capsule.x - closestX
  const dz = capsule.z - closestZ
  const distSq = dx * dx + dz * dz

  if (distSq >= capsule.radius * capsule.radius) {
    return { hit: false, pushX: 0, pushY: 0, pushZ: 0, groundedOnBox: false }
  }

  // Check if standing on top of the box is shallower than lateral push
  const penTop = box.maxY - capBottom
  const penBottom = capTop - box.minY
  const dist = Math.sqrt(distSq)
  let pushX = 0
  let pushZ = 0
  let lateralPen = 0

  if (dist > 1e-7) {
    lateralPen = capsule.radius - dist
    pushX = (dx / dist) * lateralPen
    pushZ = (dz / dist) * lateralPen
  } else {
    // Center is inside box XZ footprint: push along shallowest XZ face
    const dLeft = Math.abs(capsule.x - box.minX) + capsule.radius
    const dRight = Math.abs(box.maxX - capsule.x) + capsule.radius
    const dBack = Math.abs(capsule.z - box.minZ) + capsule.radius
    const dFront = Math.abs(box.maxZ - capsule.z) + capsule.radius
    lateralPen = Math.min(dLeft, dRight, dBack, dFront)
    if (lateralPen === dLeft) pushX = -dLeft
    else if (lateralPen === dRight) pushX = dRight
    else if (lateralPen === dBack) pushZ = -dBack
    else pushZ = dFront
  }

  if (penTop <= lateralPen + 0.08 && penTop <= penBottom) {
    return { hit: true, pushX: 0, pushY: penTop, pushZ: 0, groundedOnBox: true }
  }
  if (penBottom < lateralPen && penBottom < penTop) {
    return { hit: true, pushX: 0, pushY: -penBottom, pushZ: 0, groundedOnBox: false }
  }
  return { hit: true, pushX, pushY: 0, pushZ, groundedOnBox: false }
}

/**
 * Resolves vertical ground contact of a capsule against a deterministic terrain heightfield.
 */
export const capsuleVsHeightfield = (
  capsule: Capsule3,
  sampleHeight: HeightfieldSampler
): { readonly y: number; readonly grounded: boolean; readonly groundY: number } => {
  const groundY = sampleHeight(capsule.x, capsule.z)
  if (capsule.y <= groundY + 1e-4) {
    return { y: groundY, grounded: true, groundY }
  }
  return { y: capsule.y, grounded: false, groundY }
}

// ---- Deterministic Spatial Hash Grid ----

export class SpatialHashGrid3D<T extends Aabb3 = Aabb3> {
  readonly cellSize: number
  private readonly cells = new Map<string, Array<T>>()

  constructor(cellSize = 4) {
    this.cellSize = Math.max(0.5, cellSize)
  }

  clear(): void {
    this.cells.clear()
  }

  private cellCoord(v: number): number {
    return Math.floor(v / this.cellSize)
  }

  private key(cx: number, cy: number, cz: number): string {
    return `${cx},${cy},${cz}`
  }

  insert(item: T): void {
    const x0 = this.cellCoord(item.minX)
    const x1 = this.cellCoord(item.maxX)
    const y0 = this.cellCoord(item.minY)
    const y1 = this.cellCoord(item.maxY)
    const z0 = this.cellCoord(item.minZ)
    const z1 = this.cellCoord(item.maxZ)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cz = z0; cz <= z1; cz++) {
          const k = this.key(cx, cy, cz)
          let list = this.cells.get(k)
          if (!list) {
            list = []
            this.cells.set(k, list)
          }
          list.push(item)
        }
      }
    }
  }

  query(bounds: Aabb3): ReadonlyArray<T> {
    const seen = new Set<T>()
    const out: Array<T> = []
    const x0 = this.cellCoord(bounds.minX)
    const x1 = this.cellCoord(bounds.maxX)
    const y0 = this.cellCoord(bounds.minY)
    const y1 = this.cellCoord(bounds.maxY)
    const z0 = this.cellCoord(bounds.minZ)
    const z1 = this.cellCoord(bounds.maxZ)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cz = z0; cz <= z1; cz++) {
          const list = this.cells.get(this.key(cx, cy, cz))
          if (!list) continue
          for (let i = 0; i < list.length; i++) {
            const item = list[i]!
            if (!seen.has(item) && aabbIntersects(bounds, item)) {
              seen.add(item)
              out.push(item)
            }
          }
        }
      }
    }
    return out
  }
}

// ---- Fixed-Step Kinematic Character Stepper ----

/**
 * Deterministic fixed-step character controller moving a capsule over a heightfield
 * and static AABB colliders (placed blocks, solar panels, chests, bridges).
 */
export const stepKinematicCapsule = (
  state: KinematicBodyState,
  input: KinematicStepInput,
  dt: number,
  sampleHeight: HeightfieldSampler,
  colliders: ReadonlyArray<Aabb3>,
  config: KinematicPhysicsConfig = {}
): KinematicBodyState => {
  const radius = config.radius ?? 0.42
  const height = config.height ?? 1.75
  const gravity = config.gravity ?? -18.0
  const moveSpeed = config.moveSpeed ?? 7.5
  const jumpVelocity = config.jumpVelocity ?? 7.8
  const stepHeight = config.stepHeight ?? 0.55
  const worldBounds = config.worldBounds ?? 120

  // Normalize horizontal input vector cleanly
  let ix = Number.isFinite(input.moveX) ? Math.max(-1, Math.min(1, input.moveX)) : 0
  let iz = Number.isFinite(input.moveZ) ? Math.max(-1, Math.min(1, input.moveZ)) : 0
  const mag = Math.hypot(ix, iz)
  if (mag > 1) {
    ix /= mag
    iz /= mag
  }

  // Rotate local input by camera/character yaw (forward = -Z at yaw=0)
  const sinY = Math.sin(input.yaw)
  const cosY = Math.cos(input.yaw)
  const worldMoveX = ix * cosY + iz * sinY
  const worldMoveZ = -ix * sinY + iz * cosY

  const targetVx = worldMoveX * moveSpeed
  const targetVz = worldMoveZ * moveSpeed

  const blend = state.grounded ? 1.0 : (config.airControl ?? 0.65)
  const vx = state.vx + (targetVx - state.vx) * blend
  const vz = state.vz + (targetVz - state.vz) * blend

  let vy = state.vy
  if (state.grounded && input.jump) {
    vy = jumpVelocity
  }
  vy += gravity * dt

  let x = Math.max(-worldBounds, Math.min(worldBounds, state.x + vx * dt))
  let y = state.y + vy * dt
  let z = Math.max(-worldBounds, Math.min(worldBounds, state.z + vz * dt))
  let grounded = false

  // Resolve against static colliders (with deterministic order & step-up support)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < colliders.length; i++) {
      const box = colliders[i]!
      const sep = capsuleVsAabb({ x, y, z, radius, height }, box)
      if (!sep.hit) continue

      // Step-up check when bumping a low ledge while grounded
      const ledgeHeight = box.maxY - y
      if (
        !sep.groundedOnBox &&
        state.grounded &&
        ledgeHeight > 0 &&
        ledgeHeight <= stepHeight
      ) {
        y = box.maxY
        vy = Math.max(0, vy)
        grounded = true
        continue
      }

      x += sep.pushX
      y += sep.pushY
      z += sep.pushZ
      if (sep.groundedOnBox && vy <= 0) {
        vy = 0
        grounded = true
      } else if (sep.pushY < 0 && vy > 0) {
        vy = 0
      }
    }
  }

  // Resolve against Mars terrain heightfield (player can never fall through terrain)
  const hf = capsuleVsHeightfield({ x, y, z, radius, height }, sampleHeight)
  if (hf.grounded && vy <= 0) {
    y = hf.y
    vy = 0
    grounded = true
  } else if (y < hf.groundY) {
    y = hf.groundY
    vy = Math.max(0, vy)
    grounded = true
  }

  return {
    x: q5(x),
    y: q5(y),
    z: q5(z),
    vx: q5(vx),
    vy: q5(vy),
    vz: q5(vz),
    yaw: q5(input.yaw),
    grounded
  }
}
