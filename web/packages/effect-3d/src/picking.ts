import { Context, Effect, Layer, Queue, Scope, Stream } from "effect"
import type { DomEventTargetLike } from "./camera.ts"
import { World, type EntityId, type SceneSnapshot, type WorldService } from "./ecs.ts"
import { PickingError } from "./errors.ts"
import { GpuBackend, type GpuBackendService } from "./gpu.ts"
import {
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4PerspectiveZO,
  type Vec3Tuple
} from "./math.ts"
import { INSTANCE_FLAG_HIDDEN } from "./render-graph.ts"

/**
 * Hybrid GPU (`r32uint`) + CPU ray-AABB entity picking service for `@openagentsinc/effect-3d`.
 *
 * - Hover picks are strictly throttled (`<= 15 Hz`, default `67 ms` min interval) and guarded
 *   against concurrent GPU staging readbacks so interactive scenes never stall the GPU queue.
 * - Click & double-click picks run immediately, combining GPU `pickEntityAt` with exact CPU
 *   ray-AABB `worldPos` computation and deterministic headless/Canvas2D fallback.
 */

export const DEFAULT_HOVER_THROTTLE_MS = 67 // <= 15 Hz (1000 / 67 = 14.92 Hz)
export const DEFAULT_CLICK_DRAG_THRESHOLD_PX = 5

export type PickEventKind = "hover" | "select" | "double_click"

export interface PickEvent {
  readonly kind: PickEventKind
  readonly entityId: EntityId | null
  readonly xPx: number
  readonly yPx: number
  readonly worldPos?: Vec3Tuple | undefined
  readonly method: string
}

export interface PickableBounds {
  readonly entityId: EntityId
  readonly min: Vec3Tuple
  readonly max: Vec3Tuple
  readonly label?: string | undefined
}

export interface Ray3 {
  readonly origin: Vec3Tuple
  readonly direction: Vec3Tuple
}

export interface RayHit {
  readonly entityId: EntityId
  readonly distance: number
  readonly worldPos: Vec3Tuple
}

export type CameraRaySource =
  | SceneSnapshot
  | {
      readonly viewProjMatrix: Float32Array
      readonly cameraEye?: Vec3Tuple | undefined
    }
  | {
      readonly eye: Vec3Tuple
      readonly target: Vec3Tuple
      readonly fovYDegrees: number
      readonly near?: number | undefined
      readonly far?: number | undefined
      readonly up?: Vec3Tuple | undefined
    }

const nowMsDefault = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()

/**
 * Inverts a column-major 4x4 matrix into `out`. Returns `false` if the matrix is singular.
 */
export const mat4Invert = (out: Float32Array, m: Float32Array): boolean => {
  const m00 = m[0]!, m01 = m[1]!, m02 = m[2]!, m03 = m[3]!
  const m10 = m[4]!, m11 = m[5]!, m12 = m[6]!, m13 = m[7]!
  const m20 = m[8]!, m21 = m[9]!, m22 = m[10]!, m23 = m[11]!
  const m30 = m[12]!, m31 = m[13]!, m32 = m[14]!, m33 = m[15]!

  const b00 = m00 * m11 - m01 * m10
  const b01 = m00 * m12 - m02 * m10
  const b02 = m00 * m13 - m03 * m10
  const b03 = m01 * m12 - m02 * m11
  const b04 = m01 * m13 - m03 * m11
  const b05 = m02 * m13 - m03 * m12
  const b06 = m20 * m31 - m21 * m30
  const b07 = m20 * m32 - m22 * m30
  const b08 = m20 * m33 - m23 * m30
  const b09 = m21 * m32 - m22 * m31
  const b10 = m21 * m33 - m23 * m31
  const b11 = m22 * m33 - m23 * m32

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return false
  }
  det = 1.0 / det

  out[0] = (m11 * b11 - m12 * b10 + m13 * b09) * det
  out[1] = (m02 * b10 - m01 * b11 - m03 * b09) * det
  out[2] = (m31 * b05 - m32 * b04 + m33 * b03) * det
  out[3] = (m22 * b04 - m21 * b05 - m23 * b03) * det
  out[4] = (m12 * b08 - m10 * b11 - m13 * b07) * det
  out[5] = (m00 * b11 - m02 * b08 + m03 * b07) * det
  out[6] = (m32 * b02 - m30 * b05 - m33 * b01) * det
  out[7] = (m20 * b05 - m22 * b02 + m23 * b01) * det
  out[8] = (m10 * b10 - m11 * b08 + m13 * b06) * det
  out[9] = (m01 * b08 - m00 * b10 - m03 * b06) * det
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * det
  out[11] = (m21 * b02 - m20 * b04 - m23 * b00) * det
  out[12] = (m11 * b07 - m10 * b09 - m12 * b06) * det
  out[13] = (m00 * b09 - m01 * b07 + m02 * b06) * det
  out[14] = (m31 * b01 - m30 * b03 - m32 * b00) * det
  out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * det
  return true
}

const unprojectPoint = (
  invVp: Float32Array,
  ndcX: number,
  ndcY: number,
  ndcZ: number
): Vec3Tuple | null => {
  const x = invVp[0]! * ndcX + invVp[4]! * ndcY + invVp[8]! * ndcZ + invVp[12]!
  const y = invVp[1]! * ndcX + invVp[5]! * ndcY + invVp[9]! * ndcZ + invVp[13]!
  const z = invVp[2]! * ndcX + invVp[6]! * ndcY + invVp[10]! * ndcZ + invVp[14]!
  const w = invVp[3]! * ndcX + invVp[7]! * ndcY + invVp[11]! * ndcZ + invVp[15]!
  if (!Number.isFinite(w) || Math.abs(w) < 1e-10) return null
  const invW = 1 / w
  return [x * invW, y * invW, z * invW]
}

const rayViewScratch = mat4Create()
const rayProjScratch = mat4Create()
const rayVpScratch = mat4Create()
const rayInvScratch = mat4Create()

/**
 * Constructs a normalized world-space picking ray passing through viewport pixel `(xPx, yPx)`
 * (y-down in `[0, width] x [0, height]`) for WebGPU `[0, 1]` NDC projection.
 */
export const screenPointToRay = (
  camera: CameraRaySource,
  xPx: number,
  yPx: number,
  width: number,
  height: number
): Ray3 | null => {
  if (!Number.isFinite(xPx) || !Number.isFinite(yPx) || width <= 0 || height <= 0) {
    return null
  }
  const ndcX = (xPx / width) * 2 - 1
  const ndcY = 1 - (yPx / height) * 2

  let vp: Float32Array
  let eyeHint: Vec3Tuple | undefined

  if ("viewProjMatrix" in camera) {
    vp = camera.viewProjMatrix
    eyeHint = camera.cameraEye
  } else {
    mat4LookAt(rayViewScratch, camera.eye, camera.target, camera.up ?? [0, 1, 0])
    mat4PerspectiveZO(
      rayProjScratch,
      (camera.fovYDegrees * Math.PI) / 180,
      width / height,
      camera.near ?? 0.1,
      camera.far ?? 320
    )
    mat4Multiply(rayVpScratch, 0, rayProjScratch, 0, rayViewScratch, 0)
    vp = rayVpScratch
    eyeHint = camera.eye
  }

  if (!mat4Invert(rayInvScratch, vp)) return null
  const pNear = unprojectPoint(rayInvScratch, ndcX, ndcY, 0.0)
  const pFar = unprojectPoint(rayInvScratch, ndcX, ndcY, 1.0)
  if (!pNear || !pFar) return null

  const dx = pFar[0] - pNear[0]
  const dy = pFar[1] - pNear[1]
  const dz = pFar[2] - pNear[2]
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-8) return null

  return {
    origin: eyeHint ?? pNear,
    direction: [dx / len, dy / len, dz / len]
  }
}

/**
 * Exact Kay-Kajiya slab ray-AABB intersection. Returns distance `t >= 0` along `ray`, or `null`.
 */
export const intersectRayAabb = (
  ray: Ray3,
  min: Vec3Tuple,
  max: Vec3Tuple
): number | null => {
  let tMin = Number.NEGATIVE_INFINITY
  let tMax = Number.POSITIVE_INFINITY

  for (let axis = 0; axis < 3; axis++) {
    const o = ray.origin[axis]!
    const d = ray.direction[axis]!
    const lo = min[axis]!
    const hi = max[axis]!

    if (Math.abs(d) < 1e-10) {
      if (o < lo || o > hi) return null
      continue
    }
    const invD = 1 / d
    let t0 = (lo - o) * invD
    let t1 = (hi - o) * invD
    if (t0 > t1) {
      const tmp = t0
      t0 = t1
      t1 = tmp
    }
    if (t0 > tMin) tMin = t0
    if (t1 < tMax) tMax = t1
    if (tMax < tMin) return null
  }

  if (tMax < 0) return null
  return tMin >= 0 ? tMin : tMax
}

const computeTransformedUnitBoxAabb = (
  matrices: Float32Array,
  offset: number
): { readonly min: Vec3Tuple; readonly max: Vec3Tuple } => {
  const m0 = matrices[offset + 0]!
  const m1 = matrices[offset + 1]!
  const m2 = matrices[offset + 2]!
  const m4 = matrices[offset + 4]!
  const m5 = matrices[offset + 5]!
  const m6 = matrices[offset + 6]!
  const m8 = matrices[offset + 8]!
  const m9 = matrices[offset + 9]!
  const m10 = matrices[offset + 10]!
  const tx = matrices[offset + 12]!
  const ty = matrices[offset + 13]!
  const tz = matrices[offset + 14]!

  // Half-extents of unit cube [-0.5, 0.5]^3 under linear part M: sum of |col_i| * 0.5
  const ex = (Math.abs(m0) + Math.abs(m4) + Math.abs(m8)) * 0.5
  const ey = (Math.abs(m1) + Math.abs(m5) + Math.abs(m9)) * 0.5
  const ez = (Math.abs(m2) + Math.abs(m6) + Math.abs(m10)) * 0.5

  return {
    min: [tx - ex, ty - ey, tz - ez],
    max: [tx + ex, ty + ey, tz + ez]
  }
}

const isSceneSnapshot = (value: unknown): value is SceneSnapshot =>
  typeof value === "object" &&
  value !== null &&
  "drawPackets" in value &&
  "viewProjMatrix" in value

/**
 * Pure CPU ray-AABB intersection helper across all entities in `world` (or a `SceneSnapshot`)
 * plus optional explicit `extraBounds` (such as composite Pylon / Monolith / Tensor bounds).
 *
 * Returns all hits sorted by ascending distance from the camera.
 */
export const raycastAllWorldEntities = (
  worldOrSnapshot: WorldService | SceneSnapshot | null,
  camera: CameraRaySource | null,
  xPx: number,
  yPx: number,
  width: number,
  height: number,
  extraBounds?: ReadonlyArray<PickableBounds>
): ReadonlyArray<RayHit> => {
  const snapshot: SceneSnapshot | null =
    worldOrSnapshot === null
      ? null
      : isSceneSnapshot(worldOrSnapshot)
        ? worldOrSnapshot
        : worldOrSnapshot.getLastSnapshot()

  const camSource: CameraRaySource | null = camera ?? snapshot
  if (!camSource) return []

  const ray = screenPointToRay(camSource, xPx, yPx, width, height)
  if (!ray) return []

  const hits: Array<RayHit> = []
  const overridden = new Set<EntityId>()

  if (extraBounds) {
    for (let i = 0; i < extraBounds.length; i++) {
      const b = extraBounds[i]!
      overridden.add(b.entityId)
      const dist = intersectRayAabb(ray, b.min, b.max)
      if (dist !== null) {
        hits.push({
          entityId: b.entityId,
          distance: dist,
          worldPos: [
            ray.origin[0] + ray.direction[0] * dist,
            ray.origin[1] + ray.direction[1] * dist,
            ray.origin[2] + ray.direction[2] * dist
          ]
        })
      }
    }
  }

  if (snapshot) {
    for (let i = 0; i < snapshot.drawPackets.length; i++) {
      const pkt = snapshot.drawPackets[i]!
      if (overridden.has(pkt.entityId)) continue
      const aabb = computeTransformedUnitBoxAabb(snapshot.worldMatrices, pkt.matrixOffset)
      const dist = intersectRayAabb(ray, aabb.min, aabb.max)
      if (dist !== null) {
        hits.push({
          entityId: pkt.entityId,
          distance: dist,
          worldPos: [
            ray.origin[0] + ray.direction[0] * dist,
            ray.origin[1] + ray.direction[1] * dist,
            ray.origin[2] + ray.direction[2] * dist
          ]
        })
      }
    }

    for (let b = 0; b < snapshot.instancedBatches.length; b++) {
      const batch = snapshot.instancedBatches[b]!
      if (!batch.isVisible()) continue
      const count = batch.count()
      const stride = batch.strideFloats
      const data = batch.data
      for (let i = 0; i < count; i++) {
        const o = i * stride
        const flags = Math.round(data[o + 21]!)
        if ((flags & INSTANCE_FLAG_HIDDEN) !== 0) continue
        const entId = Math.round(data[o + 22]!)
        if (entId < 0 || overridden.has(entId)) continue
        const aabb = computeTransformedUnitBoxAabb(data, o)
        const dist = intersectRayAabb(ray, aabb.min, aabb.max)
        if (dist !== null) {
          hits.push({
            entityId: entId,
            distance: dist,
            worldPos: [
              ray.origin[0] + ray.direction[0] * dist,
              ray.origin[1] + ray.direction[1] * dist,
              ray.origin[2] + ray.direction[2] * dist
            ]
          })
        }
      }
    }
  }

  hits.sort((a, b) => a.distance - b.distance)
  return hits
}

/**
 * Pure CPU ray-AABB intersection helper returning the closest entity hit (with exact `worldPos`).
 */
export const raycastWorldEntities = (
  worldOrSnapshot: WorldService | SceneSnapshot | null,
  camera: CameraRaySource | null,
  xPx: number,
  yPx: number,
  width: number,
  height: number,
  extraBounds?: ReadonlyArray<PickableBounds>
): RayHit | null => {
  const hits = raycastAllWorldEntities(
    worldOrSnapshot,
    camera,
    xPx,
    yPx,
    width,
    height,
    extraBounds
  )
  return hits[0] ?? null
}

// ---- Scope-Managed PickService ----

export interface PickServiceOptions {
  /** Minimum interval between hover GPU picks in ms (default `67` ms -> `<= 15 Hz`). */
  readonly hoverThrottleMs?: number | undefined
  /** Maximum pointer travel in CSS px that still counts as a click vs orbit drag (default `5`). */
  readonly clickDragThresholdPx?: number | undefined
  /** Fall back to CPU ray-AABB hit when GPU pick returns `null` (default `true`). */
  readonly cpuFallback?: boolean | undefined
  /** Initial explicit entity bounding boxes for composite prefabs. */
  readonly bounds?: ReadonlyArray<PickableBounds> | undefined
  /** Optional clock override in ms for deterministic throttle unit tests. */
  readonly nowMs?: (() => number) | undefined
}

export interface DomPickingOptions {
  readonly enableHover?: boolean | undefined
  readonly clickDragThresholdPx?: number | undefined
  readonly onPickEvent?: ((event: PickEvent) => void) | undefined
}

export interface PickServiceApi {
  readonly events: Stream.Stream<PickEvent>
  readonly pickClick: (xPx: number, yPx: number) => Effect.Effect<PickEvent, PickingError>
  readonly pickDoubleClick: (xPx: number, yPx: number) => Effect.Effect<PickEvent, PickingError>
  readonly pickHover: (xPx: number, yPx: number) => Effect.Effect<PickEvent | null, PickingError>
  readonly registerBounds: (bounds: PickableBounds) => Effect.Effect<void, never, Scope.Scope>
  readonly setBounds: (bounds: ReadonlyArray<PickableBounds>) => void
  readonly getBounds: () => ReadonlyArray<PickableBounds>
  readonly attachDomPicking: (
    element: DomEventTargetLike,
    options?: DomPickingOptions
  ) => Effect.Effect<void, never, Scope.Scope>
}

export class PickService extends Context.Service<PickService, PickServiceApi>()(
  "@openagentsinc/effect-3d/PickService"
) {
  static readonly layer = (
    options?: PickServiceOptions
  ): Layer.Layer<PickService, never, World | GpuBackend> =>
    Layer.effect(
      PickService,
      Effect.gen(function* () {
        const world = yield* World
        const gpu = yield* GpuBackend
        return yield* createPickService(world, gpu, options)
      })
    )
}

interface PointerEventPickLike {
  readonly button?: number
  readonly clientX?: number
  readonly clientY?: number
}

/**
 * Creates a `Scope`-managed `PickServiceApi` combining throttled GPU `pickEntityAt` (`<= 15 Hz`
 * hover, immediate click/double-click) with pure CPU ray-AABB `worldPos` calculation and fallback.
 */
export const createPickService = (
  world: WorldService,
  gpu: GpuBackendService,
  opts: PickServiceOptions = {}
): Effect.Effect<PickServiceApi, never, Scope.Scope> =>
  Effect.gen(function* () {
    const hoverThrottleMs = Math.max(0, opts.hoverThrottleMs ?? DEFAULT_HOVER_THROTTLE_MS)
    const defaultDragThreshold = Math.max(
      0,
      opts.clickDragThresholdPx ?? DEFAULT_CLICK_DRAG_THRESHOLD_PX
    )
    const cpuFallback = opts.cpuFallback ?? true
    const clock = opts.nowMs ?? nowMsDefault

    const boundsMap = new Map<EntityId, PickableBounds>()
    if (opts.bounds) {
      for (const b of opts.bounds) {
        boundsMap.set(b.entityId, b)
      }
    }

    const subscribers = new Set<(event: PickEvent) => void>()
    const enders = new Set<() => void>()
    let closed = false
    let lastHoverTs = Number.NEGATIVE_INFINITY
    let gpuPickInFlight = false

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true
        for (const end of enders) end()
        enders.clear()
        subscribers.clear()
        boundsMap.clear()
      })
    )

    const emitEvent = (event: PickEvent): void => {
      if (closed) return
      for (const sub of subscribers) {
        sub(event)
      }
    }

    const events: Stream.Stream<PickEvent> = Stream.callback<PickEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (closed) {
            Queue.endUnsafe(queue)
            return null
          }
          const listener = (ev: PickEvent) => {
            Queue.offerUnsafe(queue, ev)
          }
          const ender = () => {
            Queue.endUnsafe(queue)
          }
          subscribers.add(listener)
          enders.add(ender)
          return { listener, ender }
        }),
        (handle) =>
          Effect.sync(() => {
            if (!handle) return
            subscribers.delete(handle.listener)
            enders.delete(handle.ender)
          })
      )
    )

    const getBoundsArray = (): ReadonlyArray<PickableBounds> =>
      boundsMap.size > 0 ? Array.from(boundsMap.values()) : []

    const performPick = (
      kind: PickEventKind,
      xPx: number,
      yPx: number
    ): Effect.Effect<PickEvent, PickingError> =>
      Effect.gen(function* () {
        if (!Number.isFinite(xPx) || !Number.isFinite(yPx)) {
          return yield* new PickingError({
            backend: gpu.kind,
            reason: `Non-finite pick coordinates (${xPx}, ${yPx})`
          })
        }

        const boundsList = getBoundsArray()
        const rayHits = raycastAllWorldEntities(
          world,
          null,
          xPx,
          yPx,
          gpu.width,
          gpu.height,
          boundsList.length > 0 ? boundsList : undefined
        )

        let gpuHitId: EntityId | null = null
        let method = "cpu-ray-aabb"

        if (!gpuPickInFlight) {
          gpuPickInFlight = true
          const gpuRes = yield* gpu.pickEntityAt(xPx, yPx).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                gpuPickInFlight = false
              })
            )
          )
          gpuHitId = gpuRes.entityId
          method = gpuRes.method
        }

        let entityId: EntityId | null = gpuHitId
        let worldPos: Vec3Tuple | undefined

        if (entityId !== null) {
          const matched = rayHits.find((h) => h.entityId === entityId)
          worldPos = matched?.worldPos ?? rayHits[0]?.worldPos
        } else if (cpuFallback && rayHits.length > 0) {
          const closest = rayHits[0]!
          entityId = closest.entityId
          worldPos = closest.worldPos
          method = "cpu-ray-aabb"
        }

        const event: PickEvent = {
          kind,
          entityId,
          xPx,
          yPx,
          ...(worldPos !== undefined ? { worldPos } : {}),
          method
        }
        emitEvent(event)
        return event
      })

    const pickClick: PickServiceApi["pickClick"] = (xPx, yPx) => performPick("select", xPx, yPx)

    const pickDoubleClick: PickServiceApi["pickDoubleClick"] = (xPx, yPx) =>
      performPick("double_click", xPx, yPx)

    const pickHover: PickServiceApi["pickHover"] = (xPx, yPx) =>
      Effect.suspend(() => {
        if (!Number.isFinite(xPx) || !Number.isFinite(yPx)) {
          return Effect.fail(
            new PickingError({
              backend: gpu.kind,
              reason: `Non-finite pick coordinates (${xPx}, ${yPx})`
            })
          )
        }
        const now = clock()
        if (gpuPickInFlight || now - lastHoverTs < hoverThrottleMs) {
          return Effect.succeed<PickEvent | null>(null)
        }
        lastHoverTs = now
        return performPick("hover", xPx, yPx)
      })

    const registerBounds: PickServiceApi["registerBounds"] = (bounds) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          boundsMap.set(bounds.entityId, bounds)
          return bounds.entityId
        }),
        (id) =>
          Effect.sync(() => {
            boundsMap.delete(id)
          })
      ).pipe(Effect.asVoid)

    const setBounds: PickServiceApi["setBounds"] = (bounds) => {
      boundsMap.clear()
      for (const b of bounds) {
        boundsMap.set(b.entityId, b)
      }
    }

    const attachDomPicking: PickServiceApi["attachDomPicking"] = (element, domOpts = {}) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const dragThresh = domOpts.clickDragThresholdPx ?? defaultDragThreshold
          const enableHover = domOpts.enableHover ?? true
          let downX = 0
          let downY = 0
          let trackingClick = false

          const toGpuPixel = (ev: PointerEventPickLike): readonly [number, number] => {
            const rect =
              typeof element.getBoundingClientRect === "function"
                ? element.getBoundingClientRect()
                : {
                    left: 0,
                    top: 0,
                    width: Math.max(1, element.clientWidth ?? gpu.width),
                    height: Math.max(1, element.clientHeight ?? gpu.height)
                  }
            const w = Math.max(1, rect.width)
            const h = Math.max(1, rect.height)
            const lx = (ev.clientX ?? rect.left) - rect.left
            const ly = (ev.clientY ?? rect.top) - rect.top
            return [(lx / w) * gpu.width, (ly / h) * gpu.height]
          }

          const runPick = (effect: Effect.Effect<PickEvent | null, PickingError>) => {
            void Effect.runPromise(
              effect.pipe(
                Effect.tap((ev) =>
                  Effect.sync(() => {
                    if (ev) domOpts.onPickEvent?.(ev)
                  })
                ),
                Effect.catch(() => Effect.void)
              )
            )
          }

          const onPointerDown = (raw: unknown): void => {
            const ev = raw as PointerEventPickLike
            if ((ev.button ?? 0) !== 0) return
            downX = ev.clientX ?? 0
            downY = ev.clientY ?? 0
            trackingClick = true
          }

          const onPointerUp = (raw: unknown): void => {
            if (!trackingClick) return
            trackingClick = false
            const ev = raw as PointerEventPickLike
            const dx = (ev.clientX ?? downX) - downX
            const dy = (ev.clientY ?? downY) - downY
            if (Math.hypot(dx, dy) > dragThresh) return
            const [gx, gy] = toGpuPixel(ev)
            runPick(pickClick(gx, gy))
          }

          const onPointerMove = (raw: unknown): void => {
            if (!enableHover || trackingClick) return
            const ev = raw as PointerEventPickLike
            const [gx, gy] = toGpuPixel(ev)
            runPick(pickHover(gx, gy))
          }

          const onDblClick = (raw: unknown): void => {
            const ev = raw as PointerEventPickLike
            const [gx, gy] = toGpuPixel(ev)
            runPick(pickDoubleClick(gx, gy))
          }

          element.addEventListener("pointerdown", onPointerDown)
          element.addEventListener("pointerup", onPointerUp)
          element.addEventListener("pointermove", onPointerMove)
          element.addEventListener("dblclick", onDblClick)

          return { onPointerDown, onPointerUp, onPointerMove, onDblClick }
        }),
        (h) =>
          Effect.sync(() => {
            element.removeEventListener("pointerdown", h.onPointerDown)
            element.removeEventListener("pointerup", h.onPointerUp)
            element.removeEventListener("pointermove", h.onPointerMove)
            element.removeEventListener("dblclick", h.onDblClick)
          })
      ).pipe(Effect.asVoid)

    return {
      events,
      pickClick,
      pickDoubleClick,
      pickHover,
      registerBounds,
      setBounds,
      getBounds: getBoundsArray,
      attachDomPicking
    }
  })
