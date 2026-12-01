import { Context, Effect, Layer, Scope } from "effect"
import type { CameraSpec, EntityId, WorldService } from "./ecs.ts"
import { clamp, type Vec3Tuple } from "./math.ts"

/**
 * Critically-damped spring spherical orbit camera controller, named bookmark transitions,
 * `prefers-reduced-motion` support, and `Scope`-safe DOM pointer/keyboard bindings.
 *
 * Strictly domain-agnostic and zero-allocation inside `stepCameraRig`.
 */

export const DEFAULT_CAMERA_STIFFNESS = 144 // omega = 12 rad/s (~420ms settle at critical damping)
export const DEFAULT_CAMERA_MIN_PHI = 0.08
export const DEFAULT_CAMERA_MAX_PHI = Math.PI * 0.49
export const DEFAULT_CAMERA_MIN_RADIUS = 1.2
export const DEFAULT_CAMERA_MAX_RADIUS = 160.0
export const DEFAULT_CAMERA_FOV_Y_DEGREES = 46

export interface CameraBookmark {
  readonly id: string
  readonly label: string
  /** Azimuth angle in radians around +Y (`0` lies along `+Z` looking toward `target`). */
  readonly theta: number
  /** Polar elevation angle in radians measured down from `+Y` (`(0, pi/2)` above the floor). */
  readonly phi: number
  /** Radial distance from `target` in world units. */
  readonly radius: number
  readonly target: Vec3Tuple
  readonly fovYDegrees?: number | undefined
}

export interface CameraFlyToOptions {
  /** Desired settle time in milliseconds (adjusts critically-damped angular frequency). */
  readonly durationMs?: number | undefined
  /** Snap directly to the target bookmark without spring animation. */
  readonly instant?: boolean | undefined
}

export interface CameraRigConfig {
  readonly theta?: number | undefined
  readonly phi?: number | undefined
  readonly radius?: number | undefined
  readonly target?: Vec3Tuple | undefined
  readonly fovYDegrees?: number | undefined
  readonly near?: number | undefined
  readonly far?: number | undefined
  readonly minRadius?: number | undefined
  readonly maxRadius?: number | undefined
  readonly minPhi?: number | undefined
  readonly maxPhi?: number | undefined
  /** Spring stiffness `k = omega^2` (default `144`, critically damped ~420ms settle). */
  readonly stiffness?: number | undefined
  /** Spring damping `c` (defaults to critical damping `2 * sqrt(stiffness)`). */
  readonly damping?: number | undefined
  /** Snap bookmarks immediately and disable passive idle orbit when `true`. */
  readonly prefersReducedMotion?: boolean | undefined
  /** Optional slow passive orbit velocity in rad/sec (disabled under reduced motion). */
  readonly idleOrbitRadPerSec?: number | undefined
  readonly bookmarks?: ReadonlyArray<CameraBookmark> | undefined
  readonly world?: WorldService | undefined
  readonly cameraEntityId?: EntityId | undefined
}

export interface SpringStepResult {
  readonly value: number
  readonly velocity: number
}

/**
 * Wraps an angular delta in radians to the shortest signed path `(-pi, pi]`.
 */
export const wrapAngleDelta = (deltaRad: number): number => {
  if (!Number.isFinite(deltaRad)) return 0
  let d = (deltaRad + Math.PI) % (Math.PI * 2)
  if (d < 0) d += Math.PI * 2
  return d - Math.PI
}

/**
 * Exact closed-form analytical damped harmonic oscillator step for:
 *   `x'' + damping * x' + stiffness * (x - target) = 0`
 *
 * Because this evaluates the exact analytical solution rather than Euler/RK discretization,
 * stepping at 30 Hz, 60 Hz, 120 Hz, or 144 Hz follows the identical trajectory with zero
 * frame-rate jitter and zero numerical instability.
 */
export const stepSpringScalar = (
  current: number,
  velocity: number,
  target: number,
  dtSec: number,
  stiffness = DEFAULT_CAMERA_STIFFNESS,
  damping = 2 * Math.sqrt(Math.max(1e-6, stiffness))
): SpringStepResult => {
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return { value: current, velocity }
  }
  const k = Math.max(1e-6, Number.isFinite(stiffness) ? stiffness : DEFAULT_CAMERA_STIFFNESS)
  const omega0 = Math.sqrt(k)
  const c = Math.max(0, Number.isFinite(damping) ? damping : 2 * omega0)
  const zeta = c / (2 * omega0)

  const y0 = current - target
  const v0 = Number.isFinite(velocity) ? velocity : 0

  if (Math.abs(y0) < 1e-7 && Math.abs(v0) < 1e-7) {
    return { value: target, velocity: 0 }
  }

  let y: number
  let v: number

  if (Math.abs(zeta - 1.0) < 1e-4) {
    // Critically damped: y(t) = exp(-w*t) * (y0 + (v0 + w*y0) * t)
    const exp = Math.exp(-omega0 * dtSec)
    const a = v0 + omega0 * y0
    y = exp * (y0 + a * dtSec)
    v = exp * (v0 - omega0 * a * dtSec)
  } else if (zeta < 1.0) {
    // Underdamped
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta)
    const exp = Math.exp(-zeta * omega0 * dtSec)
    const cos = Math.cos(omegaD * dtSec)
    const sin = Math.sin(omegaD * dtSec)
    const a = y0
    const b = (v0 + zeta * omega0 * y0) / omegaD
    y = exp * (a * cos + b * sin)
    v = exp * ((b * omegaD - zeta * omega0 * a) * cos - (a * omegaD + zeta * omega0 * b) * sin)
  } else {
    // Overdamped
    const disc = Math.sqrt(zeta * zeta - 1)
    const r1 = -omega0 * (zeta - disc)
    const r2 = -omega0 * (zeta + disc)
    const denom = r2 - r1
    const c2 = (v0 - r1 * y0) / denom
    const c1 = y0 - c2
    const e1 = Math.exp(r1 * dtSec)
    const e2 = Math.exp(r2 * dtSec)
    y = c1 * e1 + c2 * e2
    v = c1 * r1 * e1 + c2 * r2 * e2
  }

  if (Math.abs(y) < 1e-6 && Math.abs(v) < 1e-5) {
    return { value: target, velocity: 0 }
  }
  return { value: target + y, velocity: v }
}

/**
 * Converts spherical orbit coordinates `(theta, phi, radius)` around `target` into a world-space
 * Cartesian camera eye position.
 */
export const sphericalToCartesian = (
  theta: number,
  phi: number,
  radius: number,
  target: Vec3Tuple
): Vec3Tuple => {
  const sinPhi = Math.sin(phi)
  return [
    target[0] + radius * sinPhi * Math.sin(theta),
    target[1] + radius * Math.cos(phi),
    target[2] + radius * sinPhi * Math.cos(theta)
  ]
}

/**
 * Converts a world-space `(eye, target)` pair into spherical orbit coordinates `{ theta, phi, radius }`.
 */
export const cartesianToSpherical = (
  eye: Vec3Tuple,
  target: Vec3Tuple
): { readonly theta: number; readonly phi: number; readonly radius: number } => {
  const dx = eye[0] - target[0]
  const dy = eye[1] - target[1]
  const dz = eye[2] - target[2]
  const radius = Math.max(1e-4, Math.hypot(dx, dy, dz))
  const phi = Math.acos(clamp(dy / radius, -1, 1))
  const theta = Math.atan2(dx, dz)
  return { theta, phi, radius }
}

export interface CameraRigState {
  readonly theta: number
  readonly phi: number
  readonly radius: number
  readonly target: Vec3Tuple
  readonly eye: Vec3Tuple
  readonly fovYDegrees: number
  readonly near: number
  readonly far: number
  readonly targetTheta: number
  readonly targetPhi: number
  readonly targetRadius: number
  readonly targetFocus: Vec3Tuple
  readonly targetFovYDegrees: number
  readonly activeBookmarkId: string | null
  readonly prefersReducedMotion: boolean
  readonly isSettled: boolean
  readonly spec: CameraSpec
}

export interface CameraRigService {
  readonly getState: () => CameraRigState
  readonly getBookmarks: () => ReadonlyArray<CameraBookmark>
  readonly registerBookmarks: (bookmarks: ReadonlyArray<CameraBookmark>) => void
  readonly bindCamera: (world: WorldService, cameraEntityId: EntityId) => void
  readonly getBoundCamera: () => { readonly world: WorldService; readonly cameraEntityId: EntityId } | null
  readonly setTargetPose: (pose: {
    readonly theta?: number | undefined
    readonly phi?: number | undefined
    readonly radius?: number | undefined
    readonly target?: Vec3Tuple | undefined
    readonly fovYDegrees?: number | undefined
    readonly instant?: boolean | undefined
  }) => void
  readonly flyTo: (
    bookmark: CameraBookmark | string,
    options?: CameraFlyToOptions
  ) => CameraBookmark | null
  readonly flyToIndex: (index: number, options?: CameraFlyToOptions) => CameraBookmark | null
  readonly orbitBy: (deltaThetaRad: number, deltaPhiRad: number) => void
  readonly panByScreenDelta: (
    deltaXPx: number,
    deltaYPx: number,
    viewportWidth: number,
    viewportHeight: number
  ) => void
  readonly zoomByFactor: (
    scaleFactor: number,
    ndcX?: number,
    ndcY?: number,
    aspect?: number
  ) => void
  readonly focusPoint: (worldPos: Vec3Tuple, radius?: number, options?: CameraFlyToOptions) => void
  readonly reset: (options?: CameraFlyToOptions) => void
  readonly setPrefersReducedMotion: (enabled: boolean) => void
  readonly getPrefersReducedMotion: () => boolean
  readonly setIdleOrbitSpeed: (radPerSec: number) => void
  readonly pauseIdleOrbit: () => void
  readonly step: (
    dtSec: number,
    world?: WorldService,
    cameraEntityId?: EntityId
  ) => CameraRigState
}

/**
 * Effect `Context.Service` for the spherical spring orbit camera controller.
 */
export class CameraRig extends Context.Service<CameraRig, CameraRigService>()(
  "@openagentsinc/effect-3d/CameraRig"
) {
  static readonly make = (config?: CameraRigConfig): CameraRigService => createCameraRig(config)
  static readonly layer = (config?: CameraRigConfig): Layer.Layer<CameraRig> =>
    Layer.sync(CameraRig, () => createCameraRig(config))
}

/**
 * Creates a mutable zero-GC spherical spring `CameraRigService`.
 */
export const createCameraRig = (config: CameraRigConfig = {}): CameraRigService => {
  const minPhi = clamp(config.minPhi ?? DEFAULT_CAMERA_MIN_PHI, 0.02, Math.PI * 0.49)
  const maxPhi = clamp(config.maxPhi ?? DEFAULT_CAMERA_MAX_PHI, minPhi + 0.01, Math.PI - 0.02)
  const minRadius = Math.max(0.1, config.minRadius ?? DEFAULT_CAMERA_MIN_RADIUS)
  const maxRadius = Math.max(minRadius + 0.5, config.maxRadius ?? DEFAULT_CAMERA_MAX_RADIUS)

  const baseStiffness = Math.max(1e-3, config.stiffness ?? DEFAULT_CAMERA_STIFFNESS)
  const hasExplicitDamping = config.damping !== undefined
  const baseDamping = hasExplicitDamping
    ? Math.max(0, config.damping!)
    : 2 * Math.sqrt(baseStiffness)

  let activeStiffness = baseStiffness
  let activeDamping = baseDamping

  const near = Math.max(0.01, config.near ?? 0.1)
  const far = Math.max(near + 1, config.far ?? 320)

  let bookmarks: Array<CameraBookmark> = config.bookmarks ? [...config.bookmarks] : []
  const firstBookmark = bookmarks[0]

  const initTheta = config.theta ?? firstBookmark?.theta ?? 0.52
  const initPhi = clamp(config.phi ?? firstBookmark?.phi ?? 1.05, minPhi, maxPhi)
  const initRadius = clamp(config.radius ?? firstBookmark?.radius ?? 14.0, minRadius, maxRadius)
  const initTarget: Vec3Tuple = config.target ?? firstBookmark?.target ?? [0, 0.8, 0]
  const initFov = clamp(
    config.fovYDegrees ?? firstBookmark?.fovYDegrees ?? DEFAULT_CAMERA_FOV_Y_DEGREES,
    12,
    115
  )

  const defaultBookmark: CameraBookmark = firstBookmark ?? {
    id: "default",
    label: "DEFAULT",
    theta: initTheta,
    phi: initPhi,
    radius: initRadius,
    target: initTarget,
    fovYDegrees: initFov
  }

  // Current spring state
  let curTheta = initTheta
  let curPhi = initPhi
  let curRadius = initRadius
  let curTx = initTarget[0]
  let curTy = initTarget[1]
  let curTz = initTarget[2]
  let curFov = initFov

  // Spring velocities
  let velTheta = 0
  let velPhi = 0
  let velRadius = 0
  let velTx = 0
  let velTy = 0
  let velTz = 0
  let velFov = 0

  // Spring targets
  let dstTheta = initTheta
  let dstPhi = initPhi
  let dstRadius = initRadius
  let dstTx = initTarget[0]
  let dstTy = initTarget[1]
  let dstTz = initTarget[2]
  let dstFov = initFov

  let prefersReducedMotion = config.prefersReducedMotion ?? false
  let idleOrbitRadPerSec = config.idleOrbitRadPerSec ?? 0
  let idleOrbitPaused = false
  let activeBookmarkId: string | null = firstBookmark?.id ?? null

  let boundWorld: WorldService | null = config.world ?? null
  let boundCameraId: EntityId | null = config.cameraEntityId ?? null

  // Pre-allocated tuples & CameraSpec mutated in-place inside `step` (zero per-frame GC)
  const eyeTuple: [number, number, number] = [0, 0, 0]
  const targetTuple: [number, number, number] = [curTx, curTy, curTz]
  const dstTargetTuple: [number, number, number] = [dstTx, dstTy, dstTz]
  const mutableSpec: {
    fovYDegrees: number
    near: number
    far: number
    target: [number, number, number]
    position: [number, number, number]
  } = {
    fovYDegrees: curFov,
    near,
    far,
    target: targetTuple,
    position: eyeTuple
  }

  const updateDerivedTuples = (): void => {
    const sinPhi = Math.sin(curPhi)
    eyeTuple[0] = curTx + curRadius * sinPhi * Math.sin(curTheta)
    eyeTuple[1] = curTy + curRadius * Math.cos(curPhi)
    eyeTuple[2] = curTz + curRadius * sinPhi * Math.cos(curTheta)
    targetTuple[0] = curTx
    targetTuple[1] = curTy
    targetTuple[2] = curTz
    dstTargetTuple[0] = dstTx
    dstTargetTuple[1] = dstTy
    dstTargetTuple[2] = dstTz
    mutableSpec.fovYDegrees = curFov
  }

  updateDerivedTuples()

  const snapToTargets = (): void => {
    curTheta = dstTheta
    curPhi = dstPhi
    curRadius = dstRadius
    curTx = dstTx
    curTy = dstTy
    curTz = dstTz
    curFov = dstFov
    velTheta = 0
    velPhi = 0
    velRadius = 0
    velTx = 0
    velTy = 0
    velTz = 0
    velFov = 0
    activeStiffness = baseStiffness
    activeDamping = baseDamping
    updateDerivedTuples()
  }

  const computeIsSettled = (): boolean =>
    Math.abs(curTheta - dstTheta) < 1e-4 &&
    Math.abs(curPhi - dstPhi) < 1e-4 &&
    Math.abs(curRadius - dstRadius) < 1e-3 &&
    Math.abs(curTx - dstTx) < 1e-3 &&
    Math.abs(curTy - dstTy) < 1e-3 &&
    Math.abs(curTz - dstTz) < 1e-3 &&
    Math.abs(curFov - dstFov) < 1e-2 &&
    Math.abs(velTheta) < 1e-3 &&
    Math.abs(velPhi) < 1e-3 &&
    Math.abs(velRadius) < 1e-2

  const writeBoundCamera = (world?: WorldService, cameraEntityId?: EntityId): void => {
    const w = world ?? boundWorld
    const cid = cameraEntityId ?? boundCameraId
    if (w !== null && cid !== null) {
      w.updateCamera(cid, mutableSpec)
    }
  }

  const getState = (): CameraRigState => ({
    theta: curTheta,
    phi: curPhi,
    radius: curRadius,
    target: [curTx, curTy, curTz],
    eye: [eyeTuple[0], eyeTuple[1], eyeTuple[2]],
    fovYDegrees: curFov,
    near,
    far,
    targetTheta: dstTheta,
    targetPhi: dstPhi,
    targetRadius: dstRadius,
    targetFocus: [dstTx, dstTy, dstTz],
    targetFovYDegrees: dstFov,
    activeBookmarkId,
    prefersReducedMotion,
    isSettled: computeIsSettled(),
    spec: mutableSpec
  })

  const applySpringDuration = (durationMs?: number): void => {
    if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
      // e^(-6) * (1 + 6) = 0.0173 -> ~98.3% settled at durationMs
      const omega = 6.0 / (durationMs / 1000)
      activeStiffness = omega * omega
      activeDamping = 2 * omega
    } else {
      activeStiffness = baseStiffness
      activeDamping = baseDamping
    }
  }

  const flyToBookmarkObject = (
    bm: CameraBookmark,
    options?: CameraFlyToOptions
  ): CameraBookmark => {
    activeBookmarkId = bm.id
    // Take shortest angular path to target theta
    dstTheta = curTheta + wrapAngleDelta(bm.theta - curTheta)
    dstPhi = clamp(bm.phi, minPhi, maxPhi)
    dstRadius = clamp(bm.radius, minRadius, maxRadius)
    dstTx = bm.target[0]
    dstTy = bm.target[1]
    dstTz = bm.target[2]
    if (bm.fovYDegrees !== undefined) {
      dstFov = clamp(bm.fovYDegrees, 12, 115)
    }

    const shouldSnap =
      options?.instant === true ||
      prefersReducedMotion ||
      (options?.durationMs !== undefined && options.durationMs <= 0)

    if (shouldSnap) {
      snapToTargets()
      writeBoundCamera()
    } else {
      applySpringDuration(options?.durationMs)
    }
    return bm
  }

  const flyTo: CameraRigService["flyTo"] = (bookmarkOrId, options) => {
    const bm =
      typeof bookmarkOrId === "string"
        ? bookmarks.find((b) => b.id === bookmarkOrId)
        : bookmarkOrId
    if (!bm) return null
    return flyToBookmarkObject(bm, options)
  }

  const flyToIndex: CameraRigService["flyToIndex"] = (index, options) => {
    const bm = bookmarks[index]
    if (!bm) return null
    return flyToBookmarkObject(bm, options)
  }

  const step: CameraRigService["step"] = (dtSec, world, cameraEntityId) => {
    const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0

    if (dt > 0 && !prefersReducedMotion && !idleOrbitPaused && idleOrbitRadPerSec !== 0) {
      dstTheta += idleOrbitRadPerSec * dt
    }

    if (dt > 0) {
      if (prefersReducedMotion) {
        snapToTargets()
      } else {
        const sTheta = stepSpringScalar(curTheta, velTheta, dstTheta, dt, activeStiffness, activeDamping)
        curTheta = sTheta.value
        velTheta = sTheta.velocity

        const sPhi = stepSpringScalar(curPhi, velPhi, dstPhi, dt, activeStiffness, activeDamping)
        curPhi = clamp(sPhi.value, minPhi, maxPhi)
        velPhi = sPhi.velocity

        const sRad = stepSpringScalar(curRadius, velRadius, dstRadius, dt, activeStiffness, activeDamping)
        curRadius = clamp(sRad.value, minRadius, maxRadius)
        velRadius = sRad.velocity

        const sTx = stepSpringScalar(curTx, velTx, dstTx, dt, activeStiffness, activeDamping)
        curTx = sTx.value
        velTx = sTx.velocity

        const sTy = stepSpringScalar(curTy, velTy, dstTy, dt, activeStiffness, activeDamping)
        curTy = sTy.value
        velTy = sTy.velocity

        const sTz = stepSpringScalar(curTz, velTz, dstTz, dt, activeStiffness, activeDamping)
        curTz = sTz.value
        velTz = sTz.velocity

        const sFov = stepSpringScalar(curFov, velFov, dstFov, dt, activeStiffness, activeDamping)
        curFov = clamp(sFov.value, 12, 115)
        velFov = sFov.velocity

        updateDerivedTuples()
      }
    }

    writeBoundCamera(world, cameraEntityId)
    return getState()
  }

  return {
    getState,
    getBookmarks: () => bookmarks,
    registerBookmarks: (next) => {
      bookmarks = [...next]
    },
    bindCamera: (world, cameraEntityId) => {
      boundWorld = world
      boundCameraId = cameraEntityId
      writeBoundCamera(world, cameraEntityId)
    },
    getBoundCamera: () =>
      boundWorld !== null && boundCameraId !== null
        ? { world: boundWorld, cameraEntityId: boundCameraId }
        : null,
    setTargetPose: (pose) => {
      if (pose.theta !== undefined && Number.isFinite(pose.theta)) {
        dstTheta = pose.theta
      }
      if (pose.phi !== undefined && Number.isFinite(pose.phi)) {
        dstPhi = clamp(pose.phi, minPhi, maxPhi)
      }
      if (pose.radius !== undefined && Number.isFinite(pose.radius)) {
        dstRadius = clamp(pose.radius, minRadius, maxRadius)
      }
      if (pose.target !== undefined) {
        dstTx = pose.target[0]
        dstTy = pose.target[1]
        dstTz = pose.target[2]
      }
      if (pose.fovYDegrees !== undefined && Number.isFinite(pose.fovYDegrees)) {
        dstFov = clamp(pose.fovYDegrees, 12, 115)
      }
      if (pose.instant || prefersReducedMotion) {
        snapToTargets()
        writeBoundCamera()
      } else {
        activeStiffness = baseStiffness
        activeDamping = baseDamping
      }
    },
    flyTo,
    flyToIndex,
    orbitBy: (deltaThetaRad, deltaPhiRad) => {
      idleOrbitPaused = true
      activeBookmarkId = null
      activeStiffness = baseStiffness
      activeDamping = baseDamping
      dstTheta += Number.isFinite(deltaThetaRad) ? deltaThetaRad : 0
      dstPhi = clamp(dstPhi + (Number.isFinite(deltaPhiRad) ? deltaPhiRad : 0), minPhi, maxPhi)
      if (prefersReducedMotion) {
        snapToTargets()
        writeBoundCamera()
      }
    },
    panByScreenDelta: (deltaXPx, deltaYPx, viewportWidth, viewportHeight) => {
      idleOrbitPaused = true
      activeBookmarkId = null
      activeStiffness = baseStiffness
      activeDamping = baseDamping
      const h = Math.max(1, viewportHeight)
      void viewportWidth
      const worldPerPx = (2 * dstRadius * Math.tan((dstFov * Math.PI) / 360)) / h

      // Camera right & screen-up vectors derived from spherical azimuth/polar angles
      const sinT = Math.sin(curTheta)
      const cosT = Math.cos(curTheta)
      const cosP = Math.cos(curPhi)
      const sinP = Math.sin(curPhi)

      // right = normalize(cross(worldUp, viewBack)) = (cosT, 0, -sinT)
      const rightX = cosT
      const rightZ = -sinT

      // cameraUp = cross(viewBack, right) = (-cosP * sinT, sinP, -cosP * cosT)
      const upX = -cosP * sinT
      const upY = sinP
      const upZ = -cosP * cosT

      const panX = -deltaXPx * worldPerPx
      const panY = deltaYPx * worldPerPx

      dstTx += rightX * panX + upX * panY
      dstTy += upY * panY
      dstTz += rightZ * panX + upZ * panY

      if (prefersReducedMotion) {
        snapToTargets()
        writeBoundCamera()
      }
    },
    zoomByFactor: (scaleFactor, ndcX = 0, ndcY = 0, aspect = 1) => {
      idleOrbitPaused = true
      activeStiffness = baseStiffness
      activeDamping = baseDamping
      const factor = clamp(scaleFactor, 0.2, 5.0)
      const prevRadius = dstRadius
      const nextRadius = clamp(prevRadius * factor, minRadius, maxRadius)
      const deltaR = prevRadius - nextRadius
      dstRadius = nextRadius

      // Zoom-to-cursor target bias: nudge target along camera plane proportional to cursor offset
      if (Math.abs(deltaR) > 1e-5 && (Math.abs(ndcX) > 1e-3 || Math.abs(ndcY) > 1e-3)) {
        const halfH = Math.tan((dstFov * Math.PI) / 360)
        const halfW = halfH * Math.max(0.25, aspect)
        const shiftX = ndcX * halfW * deltaR * 0.65
        const shiftY = ndcY * halfH * deltaR * 0.65
        const sinT = Math.sin(curTheta)
        const cosT = Math.cos(curTheta)
        const cosP = Math.cos(curPhi)
        const sinP = Math.sin(curPhi)
        dstTx += cosT * shiftX + -cosP * sinT * shiftY
        dstTy += sinP * shiftY
        dstTz += -sinT * shiftX + -cosP * cosT * shiftY
      }

      if (prefersReducedMotion) {
        snapToTargets()
        writeBoundCamera()
      }
    },
    focusPoint: (worldPos, radius, options) => {
      idleOrbitPaused = true
      activeBookmarkId = null
      dstTx = worldPos[0]
      dstTy = worldPos[1]
      dstTz = worldPos[2]
      if (radius !== undefined && Number.isFinite(radius)) {
        dstRadius = clamp(radius, minRadius, maxRadius)
      }
      if (options?.instant || prefersReducedMotion) {
        snapToTargets()
        writeBoundCamera()
      } else {
        applySpringDuration(options?.durationMs ?? 380)
      }
    },
    reset: (options) => {
      idleOrbitPaused = false
      const targetBm = bookmarks[0] ?? defaultBookmark
      flyToBookmarkObject(targetBm, options)
    },
    setPrefersReducedMotion: (enabled) => {
      prefersReducedMotion = enabled
      if (enabled) {
        snapToTargets()
        writeBoundCamera()
      }
    },
    getPrefersReducedMotion: () => prefersReducedMotion,
    setIdleOrbitSpeed: (radPerSec) => {
      idleOrbitRadPerSec = Number.isFinite(radPerSec) ? radPerSec : 0
    },
    pauseIdleOrbit: () => {
      idleOrbitPaused = true
    },
    step
  }
}

/**
 * Pure step function advancing the camera rig spring by `dtSec` seconds and writing directly into
 * `World.updateCamera(cameraEntityId, spec)` whenever a camera is bound or explicitly supplied.
 */
export const stepCameraRig = (
  rig: CameraRigService,
  dtSec: number,
  world?: WorldService,
  cameraEntityId?: EntityId
): CameraRigState => rig.step(dtSec, world, cameraEntityId)

// ---- Structural DOM Event Target Interfaces (Node & Browser safe) ----

export interface DomRectLike {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface DomEventListenerOptionsLike {
  readonly passive?: boolean
  readonly capture?: boolean
}

export interface DomEventTargetLike {
  readonly addEventListener: (
    type: string,
    listener: (event: any) => void,
    options?: boolean | DomEventListenerOptionsLike
  ) => void
  readonly removeEventListener: (
    type: string,
    listener: (event: any) => void,
    options?: boolean | DomEventListenerOptionsLike
  ) => void
  readonly getBoundingClientRect?: () => DomRectLike
  readonly setPointerCapture?: (pointerId: number) => void
  readonly releasePointerCapture?: (pointerId: number) => void
  readonly clientWidth?: number
  readonly clientHeight?: number
}

export interface CameraControlsOptions {
  /** Event target for keyboard shortcuts (defaults to `window` when present, else `element`). */
  readonly keyboardTarget?: DomEventTargetLike | null | undefined
  /** Radians of orbit per dragged CSS pixel (default `0.0065`). */
  readonly orbitSensitivity?: number | undefined
  /** Zoom multiplier per wheel unit (default `0.0014`). */
  readonly zoomSensitivity?: number | undefined
  /** Default bookmark transition duration in ms (default `420`). */
  readonly flyDurationMs?: number | undefined
  /** Optional double-click hook (e.g. pick-and-focus); if omitted or returns `false`, resets camera. */
  readonly onDoubleClick?: ((xPx: number, yPx: number) => boolean | void) | undefined
  /** Optional callback for `1–9` bookmark keys. */
  readonly onBookmarkSelect?: ((bookmark: CameraBookmark, index: number) => void) | undefined
  /** Optional callback for `R` camera reset. */
  readonly onReset?: (() => void) | undefined
  /** Optional callback for `Space` freeze/resume toggle. */
  readonly onToggleFreeze?: (() => void) | undefined
  /** Optional callback for `M` monochrome/cyan accent toggle. */
  readonly onToggleAccent?: (() => void) | undefined
  /** Optional callback for `ArrowLeft`/`ArrowRight` replay scrubbing (`delta` in frames). */
  readonly onScrubDelta?: ((deltaFrames: number) => void) | undefined
  /** Invoked on any pointer, wheel, or keyboard camera interaction (wakes adaptive render loop). */
  readonly onUserInteraction?: (() => void) | undefined
}

interface PointerEventLike {
  readonly pointerId?: number
  readonly button?: number
  readonly buttons?: number
  readonly clientX?: number
  readonly clientY?: number
  readonly shiftKey?: boolean
  readonly preventDefault?: () => void
}

interface WheelEventLike {
  readonly deltaY?: number
  readonly clientX?: number
  readonly clientY?: number
  readonly preventDefault?: () => void
}

interface KeyboardEventLike {
  readonly key?: string
  readonly code?: string
  readonly shiftKey?: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
  readonly target?: unknown
  readonly preventDefault?: () => void
}

/**
 * Guard predicate preventing camera/HUD hotkeys from hijacking input inside text fields or editors.
 */
export const isEditableEventTarget = (target: unknown): boolean => {
  if (!target || typeof target !== "object") return false
  const el = target as {
    readonly tagName?: string
    readonly isContentEditable?: boolean
    readonly contentEditable?: string
    readonly getAttribute?: (name: string) => string | null
  }
  if (el.isContentEditable === true) return true
  if (typeof el.contentEditable === "string" && el.contentEditable.toLowerCase() === "true") {
    return true
  }
  if (typeof el.tagName === "string") {
    const tag = el.tagName.toUpperCase()
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  }
  if (typeof el.getAttribute === "function") {
    const role = el.getAttribute("role")
    if (role === "textbox" || role === "combobox" || role === "searchbox") return true
  }
  return false
}

/**
 * Attaches interactive pointer & keyboard controls to `element` inside an Effect `Scope`.
 *
 * - Left-drag: orbit
 * - Shift-drag / Right-drag / Middle-drag: pan
 * - Wheel: zoom-to-cursor
 * - Double-click: `onDoubleClick` focus hook or reset
 * - Keys `1–5` (up to `9`): fly to registered bookmarks
 * - Key `R`: reset camera
 * - Key `Space`: `onToggleFreeze`
 * - Key `M`: `onToggleAccent`
 * - Keys `ArrowLeft` / `ArrowRight`: `onScrubDelta` (`±1`, `±10` with Shift)
 *
 * Deterministically removes 100% of event listeners when the enclosing `Scope` closes.
 */
export const attachCameraControls = (
  element: DomEventTargetLike,
  rig: CameraRigService,
  opts: CameraControlsOptions = {}
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const orbitSens = opts.orbitSensitivity ?? 0.0065
      const zoomSens = opts.zoomSensitivity ?? 0.0014
      const flyDurationMs = opts.flyDurationMs ?? 420
      const kbTarget: DomEventTargetLike | null =
        opts.keyboardTarget !== undefined
          ? opts.keyboardTarget
          : typeof globalThis !== "undefined" &&
              typeof (globalThis as { window?: DomEventTargetLike }).window?.addEventListener === "function"
            ? (globalThis as unknown as { window: DomEventTargetLike }).window
            : element

      const drag = {
        active: false,
        mode: "orbit" as "orbit" | "pan",
        pointerId: -1,
        lastX: 0,
        lastY: 0
      }

      const getElementBounds = (): DomRectLike => {
        if (typeof element.getBoundingClientRect === "function") {
          const r = element.getBoundingClientRect()
          if (r.width > 0 && r.height > 0) return r
        }
        return {
          left: 0,
          top: 0,
          width: Math.max(1, element.clientWidth ?? 640),
          height: Math.max(1, element.clientHeight ?? 480)
        }
      }

      const onPointerDown = (raw: unknown): void => {
        const ev = raw as PointerEventLike
        const btn = ev.button ?? 0
        if (btn !== 0 && btn !== 1 && btn !== 2) return
        drag.active = true
        drag.mode = btn === 2 || btn === 1 || ev.shiftKey === true ? "pan" : "orbit"
        drag.pointerId = ev.pointerId ?? -1
        drag.lastX = ev.clientX ?? 0
        drag.lastY = ev.clientY ?? 0
        if (drag.pointerId >= 0 && typeof element.setPointerCapture === "function") {
          try {
            element.setPointerCapture(drag.pointerId)
          } catch {
            // ignore synthetic pointer events
          }
        }
        opts.onUserInteraction?.()
      }

      const onPointerMove = (raw: unknown): void => {
        if (!drag.active) return
        const ev = raw as PointerEventLike
        if (drag.pointerId >= 0 && ev.pointerId !== undefined && ev.pointerId !== drag.pointerId) {
          return
        }
        const cx = ev.clientX ?? drag.lastX
        const cy = ev.clientY ?? drag.lastY
        const dx = cx - drag.lastX
        const dy = cy - drag.lastY
        drag.lastX = cx
        drag.lastY = cy
        if (dx === 0 && dy === 0) return

        const rect = getElementBounds()
        if (drag.mode === "pan" || ev.shiftKey === true) {
          rig.panByScreenDelta(dx, dy, rect.width, rect.height)
        } else {
          rig.orbitBy(-dx * orbitSens, -dy * orbitSens)
        }
        opts.onUserInteraction?.()
      }

      const endDrag = (raw: unknown): void => {
        if (!drag.active) return
        const ev = raw as PointerEventLike
        if (drag.pointerId >= 0 && ev.pointerId !== undefined && ev.pointerId !== drag.pointerId) {
          return
        }
        if (drag.pointerId >= 0 && typeof element.releasePointerCapture === "function") {
          try {
            element.releasePointerCapture(drag.pointerId)
          } catch {
            // ignore
          }
        }
        drag.active = false
        drag.pointerId = -1
      }

      const onContextMenu = (raw: unknown): void => {
        const ev = raw as PointerEventLike
        ev.preventDefault?.()
      }

      const onWheel = (raw: unknown): void => {
        const ev = raw as WheelEventLike
        ev.preventDefault?.()
        const dy = ev.deltaY ?? 0
        if (!Number.isFinite(dy) || dy === 0) return
        const rect = getElementBounds()
        const cx = (ev.clientX ?? rect.left + rect.width * 0.5) - rect.left
        const cy = (ev.clientY ?? rect.top + rect.height * 0.5) - rect.top
        const ndcX = clamp((cx / rect.width) * 2 - 1, -1, 1)
        const ndcY = clamp(1 - (cy / rect.height) * 2, -1, 1)
        const scaleFactor = Math.exp(clamp(dy, -600, 600) * zoomSens)
        rig.zoomByFactor(scaleFactor, ndcX, ndcY, rect.width / rect.height)
        opts.onUserInteraction?.()
      }

      const onDblClick = (raw: unknown): void => {
        const ev = raw as PointerEventLike
        const rect = getElementBounds()
        const xPx = (ev.clientX ?? rect.left + rect.width * 0.5) - rect.left
        const yPx = (ev.clientY ?? rect.top + rect.height * 0.5) - rect.top
        const handled = opts.onDoubleClick?.(xPx, yPx)
        if (handled !== true) {
          rig.reset({ durationMs: flyDurationMs })
          opts.onReset?.()
        }
        opts.onUserInteraction?.()
      }

      const onKeyDown = (raw: unknown): void => {
        const ev = raw as KeyboardEventLike
        if (ev.ctrlKey || ev.metaKey || ev.altKey) return
        if (isEditableEventTarget(ev.target)) return
        const key = ev.key ?? ""

        if (key >= "1" && key <= "9") {
          const idx = Number.parseInt(key, 10) - 1
          const bm = rig.flyToIndex(idx, { durationMs: flyDurationMs })
          if (bm) {
            ev.preventDefault?.()
            opts.onBookmarkSelect?.(bm, idx)
            opts.onUserInteraction?.()
          }
          return
        }

        if (key === "r" || key === "R") {
          ev.preventDefault?.()
          rig.reset({ durationMs: flyDurationMs })
          opts.onReset?.()
          opts.onUserInteraction?.()
          return
        }

        if (key === " " || ev.code === "Space") {
          if (opts.onToggleFreeze) {
            ev.preventDefault?.()
            opts.onToggleFreeze()
            opts.onUserInteraction?.()
          }
          return
        }

        if (key === "m" || key === "M") {
          if (opts.onToggleAccent) {
            ev.preventDefault?.()
            opts.onToggleAccent()
            opts.onUserInteraction?.()
          }
          return
        }

        if (key === "ArrowLeft" || key === "ArrowRight") {
          if (opts.onScrubDelta) {
            ev.preventDefault?.()
            const step = ev.shiftKey ? 10 : 1
            opts.onScrubDelta(key === "ArrowLeft" ? -step : step)
            opts.onUserInteraction?.()
          }
        }
      }

      element.addEventListener("pointerdown", onPointerDown)
      element.addEventListener("pointermove", onPointerMove)
      element.addEventListener("pointerup", endDrag)
      element.addEventListener("pointercancel", endDrag)
      element.addEventListener("contextmenu", onContextMenu)
      element.addEventListener("wheel", onWheel, { passive: false })
      element.addEventListener("dblclick", onDblClick)
      kbTarget?.addEventListener("keydown", onKeyDown)

      return {
        onPointerDown,
        onPointerMove,
        endDrag,
        onContextMenu,
        onWheel,
        onDblClick,
        onKeyDown,
        kbTarget
      }
    }),
    (h) =>
      Effect.sync(() => {
        element.removeEventListener("pointerdown", h.onPointerDown)
        element.removeEventListener("pointermove", h.onPointerMove)
        element.removeEventListener("pointerup", h.endDrag)
        element.removeEventListener("pointercancel", h.endDrag)
        element.removeEventListener("contextmenu", h.onContextMenu)
        element.removeEventListener("wheel", h.onWheel)
        element.removeEventListener("dblclick", h.onDblClick)
        h.kbTarget?.removeEventListener("keydown", h.onKeyDown)
      })
  ).pipe(Effect.asVoid)
