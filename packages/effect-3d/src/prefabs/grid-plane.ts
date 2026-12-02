import { Effect, Scope } from "effect"
import {
  DEFAULT_GRID_PLANE_STATE,
  World,
  type GridPlaneHandle,
  type GridPlanePatch,
  type GridPlaneState,
  type GridPulseRing
} from "../ecs.ts"
import type { RgbaTuple } from "../math.ts"
import { smoothstep } from "../stroke.ts"

/**
 * Canonical Grid floor spatial constants from `metaverse/worlds/grid.coax` (`ch056-the-grid.md`).
 */
export const GRID_MINOR_SPACING = 4.0
export const GRID_MAJOR_EVERY = 6
export const GRID_MAJOR_SPACING = GRID_MINOR_SPACING * GRID_MAJOR_EVERY // 24.0 world units
export const GRID_MINOR_LIGHT = 0.24
export const GRID_MAJOR_LIGHT = 0.55
export const GRID_FOG_START = 6.0
export const GRID_FOG_END = 110.0
export const GRID_EXTENT = 264.0
export const GRID_FOLLOW_REACH_BASE = 6.0
export const MAX_GRID_PULSE_RINGS = 16

export const GRID_MONOCHROME_WHITE: RgbaTuple = [0.94, 0.94, 0.94, 1.0]
export const GRID_ACCENT_CYAN: RgbaTuple = [0.216, 0.851, 0.851, 1.0]

export const GRID_DEFAULTS = {
  minorSpacing: GRID_MINOR_SPACING,
  majorEvery: GRID_MAJOR_EVERY,
  majorSpacing: GRID_MAJOR_SPACING,
  minorLight: GRID_MINOR_LIGHT,
  majorLight: GRID_MAJOR_LIGHT,
  fogStart: GRID_FOG_START,
  fogEnd: GRID_FOG_END,
  extent: GRID_EXTENT,
  yOffset: 0,
  faceShade: 0,
  color: GRID_MONOCHROME_WHITE
} as const

/**
 * Exact `metaverse/worlds/grid.coax:128` major "street" line predicate:
 * lines midway between 24m lots (`((i % 6) + 6) % 6 === 3`).
 */
export const isGridMajorLine = (lineIndex: number, majorEvery = GRID_MAJOR_EVERY): boolean => {
  const step = Math.max(1, Math.floor(majorEvery))
  const mod = ((lineIndex % step) + step) % step
  return step === GRID_MAJOR_EVERY ? mod === 3 : mod === 0
}

/**
 * Exact `metaverse/worlds/grid.coax:124,355` radial fog falloff: `1 - smoothstep(fogStart, fogEnd, d - reach)`.
 */
export const evaluateGridFog = (
  distance: number,
  fogStart = GRID_FOG_START,
  fogEnd = GRID_FOG_END,
  reach = 0
): number => 1.0 - smoothstep(fogStart, fogEnd, distance - Math.max(0, reach))

export interface GridPulseRingSpec extends GridPulseRing {
  readonly rgba?: RgbaTuple | undefined
}

export interface TriggerPulseRingOptions {
  /** Initial ring radius in world units (default `0.5`). */
  readonly startRadius?: number | undefined
  /** Final ring radius at decay completion in world units (default `1.8`). */
  readonly endRadius?: number | undefined
  /** Duration of the expansion & alpha fade in seconds (default `0.95`). */
  readonly durationSec?: number | undefined
  /** Initial alpha at `t = 0` in `[0, 1]` (default `0.85`). */
  readonly initialAlpha?: number | undefined
  /** Optional RGBA override (defaults to Grid Cyan `[0.216, 0.851, 0.851, 1.0]`). */
  readonly rgba?: RgbaTuple | undefined
}

export interface AnimatedGridPulseRing {
  readonly id: number
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly alpha: number
  readonly progress: number
  readonly startRadius: number
  readonly endRadius: number
  readonly durationSec: number
  readonly initialAlpha: number
  readonly rgba: RgbaTuple
}

export interface GridPlaneProps {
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
  readonly pulseRings?: ReadonlyArray<GridPulseRingSpec> | undefined
  /** Maximum concurrent animated pulse rings (default & max `16`). */
  readonly maxPulseRings?: number | undefined
  /** Automatically step animated pulse rings via `World.onFrame` (default `true`). */
  readonly autoAnimate?: boolean | undefined
  /** Optional ref callback invoked once the controller is created in scope. */
  readonly ref?: ((controller: GridPlaneController) => void) | undefined
}

export interface GridPlaneController {
  readonly getState: () => GridPlaneState
  readonly update: (patch: GridPlanePatch) => void
  readonly setPulseRings: (rings: ReadonlyArray<GridPulseRingSpec>) => void
  readonly triggerPulseRing: (
    x: number,
    z: number,
    rgba?: RgbaTuple,
    options?: TriggerPulseRingOptions
  ) => number
  readonly getActivePulseRings: () => ReadonlyArray<AnimatedGridPulseRing>
  readonly clearPulseRings: () => void
  readonly stepAnimation: (dt: number) => void
}

interface MutablePulseRing {
  active: boolean
  id: number
  x: number
  z: number
  elapsed: number
  durationSec: number
  startRadius: number
  endRadius: number
  initialAlpha: number
  radius: number
  alpha: number
  progress: number
  rgba: RgbaTuple
  isCustomColor: boolean
}

const isDefaultCyan = (rgba: RgbaTuple): boolean =>
  Math.abs(rgba[0] - GRID_ACCENT_CYAN[0]) < 1e-3 &&
  Math.abs(rgba[1] - GRID_ACCENT_CYAN[1]) < 1e-3 &&
  Math.abs(rgba[2] - GRID_ACCENT_CYAN[2]) < 1e-3

const SHADER_PULSE_RING_LIMIT = 8
const FLOOR_RING_SEGMENTS = 24

/**
 * Effect blueprint & Scope-managed procedural architectural Grid floor (`metaverse/worlds/grid.coax`
 * defaults: 4m minor / 24m major lines, 6m..110m radial fog, 264m extent, up to 16 animated
 * expanding floor pulse rings via `controller.triggerPulseRing(x, z, rgba?)`).
 *
 * Wraps `World.registerGridPlane` (1 draw call, 2 triangles, analytical `fwidth()` WGSL) and
 * seamlessly routes overflow (`9..16`) or custom-tinted rings into Pass 2's shared dynamic stroke batch.
 */
export const GridPlane = (
  props: GridPlaneProps = {}
): Effect.Effect<GridPlaneController, never, World | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World

    const maxRings = Math.max(
      1,
      Math.min(MAX_GRID_PULSE_RINGS, Math.floor(props.maxPulseRings ?? MAX_GRID_PULSE_RINGS))
    )

    const initialPatch: GridPlanePatch = {
      enabled: props.enabled ?? DEFAULT_GRID_PLANE_STATE.enabled,
      yOffset: props.yOffset ?? GRID_DEFAULTS.yOffset,
      minorSpacing: props.minorSpacing ?? GRID_MINOR_SPACING,
      majorEvery: props.majorEvery ?? GRID_MAJOR_EVERY,
      minorLight: props.minorLight ?? GRID_MINOR_LIGHT,
      majorLight: props.majorLight ?? GRID_MAJOR_LIGHT,
      fogStart: props.fogStart ?? GRID_FOG_START,
      fogEnd: props.fogEnd ?? GRID_FOG_END,
      extent: props.extent ?? GRID_EXTENT,
      color: props.color ?? GRID_MONOCHROME_WHITE,
      faceShade: props.faceShade ?? GRID_DEFAULTS.faceShade,
      pulseRings: props.pulseRings ?? []
    }

    const handle: GridPlaneHandle = yield* world.registerGridPlane(initialPatch)

    // Overflow & custom-colored pulse rings share Pass 2's single dynamic 3D stroke draw call
    const ringStrokes = yield* world.createStrokeBatch({
      label: "grid-plane.pulse-rings",
      maxSegments: MAX_GRID_PULSE_RINGS * FLOOR_RING_SEGMENTS,
      space: "world3d",
      visible: false
    })

    let staticRings: ReadonlyArray<GridPulseRingSpec> = props.pulseRings ? [...props.pulseRings] : []
    let nextRingId = 1

    // Fixed-capacity pool of up to 16 animated floor rings (zero allocation during stepAnimation)
    const pool: Array<MutablePulseRing> = []
    for (let i = 0; i < maxRings; i++) {
      pool.push({
        active: false,
        id: 0,
        x: 0,
        z: 0,
        elapsed: 0,
        durationSec: 0.95,
        startRadius: 0.5,
        endRadius: 1.8,
        initialAlpha: 0.85,
        radius: 0.5,
        alpha: 0,
        progress: 1,
        rgba: GRID_ACCENT_CYAN,
        isCustomColor: false
      })
    }

    const segA: [number, number, number] = [0, 0, 0]
    const segB: [number, number, number] = [0, 0, 0]

    const emitStrokeRing = (
      x: number,
      y: number,
      z: number,
      radius: number,
      alpha: number,
      rgba: RgbaTuple
    ): void => {
      if (alpha <= 0.002 || radius <= 0.001) return
      const light = Math.min(2.0, alpha * 1.15)
      for (let s = 0; s < FLOOR_RING_SEGMENTS; s++) {
        const a0 = (s * Math.PI * 2) / FLOOR_RING_SEGMENTS
        const a1 = ((s + 1) * Math.PI * 2) / FLOOR_RING_SEGMENTS
        segA[0] = x + Math.cos(a0) * radius
        segA[1] = y
        segA[2] = z + Math.sin(a0) * radius
        segB[0] = x + Math.cos(a1) * radius
        segB[1] = y
        segB[2] = z + Math.sin(a1) * radius
        ringStrokes.writer.push3d(segA, segB, rgba, 0.8, 3.8, light, light, "solid")
      }
    }

    const syncToGridHandle = (): void => {
      const combined: Array<GridPulseRing> = []
      const y = handle.getState().yOffset + 0.012
      ringStrokes.clear()
      let hasStrokeRings = false

      const pushRing = (
        x: number,
        z: number,
        radius: number,
        alpha: number,
        rgba: RgbaTuple,
        isCustomColor: boolean
      ): void => {
        if (combined.length >= MAX_GRID_PULSE_RINGS) return
        const idx = combined.length
        combined.push({ x, z, radius, alpha })
        // Shader natively renders first 8 default-cyan rings; overflow (8..15) or custom-tinted rings
        // are rendered via the shared analytical SDF stroke batch in Pass 2.
        if (idx >= SHADER_PULSE_RING_LIMIT || isCustomColor) {
          emitStrokeRing(x, y, z, radius, alpha, rgba)
          hasStrokeRings = true
        }
      }

      for (let i = 0; i < staticRings.length; i++) {
        const sr = staticRings[i]!
        const color = sr.rgba ?? GRID_ACCENT_CYAN
        pushRing(sr.x, sr.z, sr.radius, sr.alpha, color, !isDefaultCyan(color))
      }

      for (let i = 0; i < pool.length; i++) {
        const r = pool[i]!
        if (!r.active) continue
        pushRing(r.x, r.z, r.radius, r.alpha, r.rgba, r.isCustomColor)
      }

      ringStrokes.setVisible(hasStrokeRings)
      handle.setPulseRings(combined)
    }

    const stepAnimation = (dt: number): void => {
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      let changed = false
      for (let i = 0; i < pool.length; i++) {
        const r = pool[i]!
        if (!r.active) continue
        r.elapsed += safeDt
        const t = Math.min(1, r.elapsed / r.durationSec)
        if (t >= 1) {
          r.active = false
          r.progress = 1
          r.alpha = 0
          r.radius = r.endRadius
          changed = true
          continue
        }
        // Smooth ease-out expansion & quadratic alpha decay
        const inv = 1 - t
        const easeOut = 1 - inv * inv
        r.progress = t
        r.radius = r.startRadius + (r.endRadius - r.startRadius) * easeOut
        r.alpha = r.initialAlpha * inv * (1 - 0.25 * t)
        changed = true
      }
      if (changed) {
        syncToGridHandle()
      }
    }

    const triggerPulseRing: GridPlaneController["triggerPulseRing"] = (x, z, rgba, options) => {
      const color = rgba ?? options?.rgba ?? GRID_ACCENT_CYAN
      const startRadius = Math.max(0.02, options?.startRadius ?? 0.5)
      const endRadius = Math.max(startRadius + 0.05, options?.endRadius ?? 1.8)
      const durationSec = Math.max(0.05, options?.durationSec ?? 0.95)
      const initialAlpha = Math.min(1.5, Math.max(0.01, options?.initialAlpha ?? 0.85))

      // Prefer a free slot; otherwise recycle the oldest (most-progressed) slot
      let slot = pool[0]!
      let foundFree = false
      let highestProgress = -1
      for (let i = 0; i < pool.length; i++) {
        const candidate = pool[i]!
        if (!candidate.active) {
          slot = candidate
          foundFree = true
          break
        }
        if (candidate.progress > highestProgress) {
          highestProgress = candidate.progress
          slot = candidate
        }
      }
      void foundFree

      const id = nextRingId++
      slot.active = true
      slot.id = id
      slot.x = x
      slot.z = z
      slot.elapsed = 0
      slot.durationSec = durationSec
      slot.startRadius = startRadius
      slot.endRadius = endRadius
      slot.initialAlpha = initialAlpha
      slot.radius = startRadius
      slot.alpha = initialAlpha
      slot.progress = 0
      slot.rgba = color
      slot.isCustomColor = !isDefaultCyan(color)

      syncToGridHandle()
      return id
    }

    const controller: GridPlaneController = {
      getState: () => handle.getState(),
      update: (patch) => {
        if (patch.pulseRings !== undefined) {
          staticRings = [...patch.pulseRings]
        }
        handle.update(patch)
        syncToGridHandle()
      },
      setPulseRings: (rings) => {
        staticRings = [...rings]
        syncToGridHandle()
      },
      triggerPulseRing,
      getActivePulseRings: () => {
        const out: Array<AnimatedGridPulseRing> = []
        for (let i = 0; i < pool.length; i++) {
          const r = pool[i]!
          if (!r.active) continue
          out.push({
            id: r.id,
            x: r.x,
            z: r.z,
            radius: r.radius,
            alpha: r.alpha,
            progress: r.progress,
            startRadius: r.startRadius,
            endRadius: r.endRadius,
            durationSec: r.durationSec,
            initialAlpha: r.initialAlpha,
            rgba: r.rgba
          })
        }
        return out
      },
      clearPulseRings: () => {
        staticRings = []
        for (let i = 0; i < pool.length; i++) {
          pool[i]!.active = false
        }
        syncToGridHandle()
      },
      stepAnimation
    }

    syncToGridHandle()

    if (props.autoAnimate !== false) {
      yield* world.onFrame(({ dt }) => {
        stepAnimation(dt)
      })
    }

    if (props.ref !== undefined) {
      props.ref(controller)
    }

    return controller
  })
