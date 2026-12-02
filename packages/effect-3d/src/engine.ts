import { Effect, Scope } from "effect"
import { World } from "./ecs.ts"
import type { GpuUnavailableError } from "./errors.ts"
import { GpuBackend, type RenderedFrame } from "./gpu.ts"

export const DEFAULT_MAX_FPS = 60
export const DEFAULT_IDLE_FPS = 15
export const DEFAULT_BUSY_DPR_CAP = 1.5
export const DEFAULT_AUTO_SHED_BLOOM_MS = 4.0
export const DEFAULT_AUTO_SHED_BLOOM_FRAMES = 10

export interface AdaptivePacingInput {
  readonly hidden: boolean
  readonly idle: boolean
  readonly maxFps?: number | undefined
  readonly idleFps?: number | undefined
}

/**
 * Pure frame pacing calculation returning the minimum inter-frame interval in milliseconds:
 * - `hidden === true` -> `Infinity` (`0 FPS`, paused)
 * - `idle === true` -> `1000 / min(idleFps, maxFps)` (default `15 FPS` = `66.67 ms`)
 * - active -> `1000 / maxFps` (default `60 FPS` = `16.67 ms`)
 */
export const computeAdaptiveFrameIntervalMs = (input: AdaptivePacingInput): number => {
  if (input.hidden) return Number.POSITIVE_INFINITY
  const maxFps = input.maxFps !== undefined && Number.isFinite(input.maxFps)
    ? Math.max(0, input.maxFps)
    : DEFAULT_MAX_FPS
  if (maxFps <= 0) return Number.POSITIVE_INFINITY

  if (input.idle) {
    const idleFps = input.idleFps !== undefined && Number.isFinite(input.idleFps)
      ? Math.max(0, input.idleFps)
      : DEFAULT_IDLE_FPS
    if (idleFps <= 0) return Number.POSITIVE_INFINITY
    return 1000 / Math.min(idleFps, maxFps)
  }
  return 1000 / maxFps
}

/**
 * Pure DPR guardrail clamping render resolution to `dprCapWhenBusy` (default `1.5x`) whenever
 * co-resident GPU compute is active (`isBusy === true`).
 */
export const computeEffectiveDpr = (
  baseDpr: number,
  isBusy: boolean,
  dprCapWhenBusy = DEFAULT_BUSY_DPR_CAP
): number => {
  const safeBase = Number.isFinite(baseDpr) ? Math.min(4, Math.max(1, baseDpr)) : 1
  if (!isBusy) return safeBase
  const safeCap = Number.isFinite(dprCapWhenBusy) ? Math.min(4, Math.max(1, dprCapWhenBusy)) : DEFAULT_BUSY_DPR_CAP
  return Math.min(safeBase, safeCap)
}

/**
 * Deterministic consecutive-slow-frame monitor that trips automatic bloom shedding after
 * `consecutiveFramesRequired` (default `10`) consecutive frames exceeding `thresholdMs`
 * (default `4.0` ms), protecting co-resident GPU compute from starvation.
 */
export class BloomShedMonitor {
  readonly thresholdMs: number
  readonly consecutiveFramesRequired: number
  private slowStreak = 0
  private shed = false

  constructor(
    thresholdMs = DEFAULT_AUTO_SHED_BLOOM_MS,
    consecutiveFramesRequired = DEFAULT_AUTO_SHED_BLOOM_FRAMES
  ) {
    this.thresholdMs = Number.isFinite(thresholdMs) && thresholdMs > 0
      ? thresholdMs
      : DEFAULT_AUTO_SHED_BLOOM_MS
    this.consecutiveFramesRequired = Math.max(
      1,
      Math.floor(
        Number.isFinite(consecutiveFramesRequired)
          ? consecutiveFramesRequired
          : DEFAULT_AUTO_SHED_BLOOM_FRAMES
      )
    )
  }

  /**
   * Records a rendered frame duration in ms. Returns `true` on the exact frame where automatic
   * bloom shedding engages (transitioning from unshed -> shed).
   */
  recordFrame(frameTimeMs: number): boolean {
    if (!Number.isFinite(frameTimeMs) || frameTimeMs <= this.thresholdMs) {
      this.slowStreak = 0
      return false
    }
    this.slowStreak += 1
    if (!this.shed && this.slowStreak >= this.consecutiveFramesRequired) {
      this.shed = true
      return true
    }
    return false
  }

  isShed(): boolean {
    return this.shed
  }

  consecutiveSlowFrames(): number {
    return this.slowStreak
  }

  reset(): void {
    this.slowStreak = 0
    this.shed = false
  }
}

export interface LoopOptions {
  readonly maxDt?: number | undefined
  readonly onFrameRendered?: ((frame: RenderedFrame) => void) | undefined
  /** Active FPS cap (default `60`). */
  readonly maxFps?: number | undefined
  /** Reduced FPS when idle (default `15`; `0` pauses while idle). */
  readonly idleFps?: number | undefined
  /** Optional inactivity timeout in ms used when `lastActivityMs` is supplied. */
  readonly idleTimeoutMs?: number | undefined
  /** Optional getter returning the last interaction/telemetry timestamp in ms. */
  readonly lastActivityMs?: (() => number) | undefined
  /** Returns `true` when hidden/minimized -> pauses rendering (`0 FPS`). */
  readonly isHidden?: (() => boolean) | undefined
  /** Returns `true` when idle -> throttles to `idleFps` (default `15 FPS`). */
  readonly isIdle?: (() => boolean) | undefined
  /** Returns `true` when co-resident compute is active -> clamps DPR to `dprCapWhenBusy`. */
  readonly isBusy?: (() => boolean) | undefined
  /** Maximum DPR while `isBusy()` is true (default `1.5`). */
  readonly dprCapWhenBusy?: number | undefined
  /** Baseline DPR when not busy (defaults to current render-graph DPR). */
  readonly baseDpr?: number | undefined
  /** Frame-time threshold in ms for automatic bloom shedding (default `4.0`; `<= 0` disables). */
  readonly autoShedBloomMs?: number | undefined
  /** Consecutive slow frames required to auto-shed bloom (default `10`). */
  readonly autoShedBloomFrames?: number | undefined
  /** Callback invoked when automatic bloom shedding disables bloom. */
  readonly onBloomShed?: ((consecutiveSlowFrames: number, lastMs: number) => void) | undefined
  /** Optional monotonic clock in ms for deterministic tests. */
  readonly nowMs?: (() => number) | undefined
}

const defaultIsHidden = (): boolean =>
  typeof document !== "undefined" && document.visibilityState === "hidden"

/**
 * Steps the ECS `World` and submits a single frame to `GpuBackend`.
 */
export const stepAndRender = (
  dt: number
): Effect.Effect<RenderedFrame, GpuUnavailableError, World | GpuBackend> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const snapshot = yield* world.stepFrame(dt, gpu.width / gpu.height)
    return yield* gpu.renderFrame(snapshot)
  }).pipe(Effect.withSpan("effect-3d.frame"))

/**
 * Deterministically advances and renders `count` frames at fixed timestep `dt` (seconds).
 * Ideal for headless CI, video/golden-frame capture, and deterministic simulation tests.
 */
export const runFrames = (
  count: number,
  dt = 1 / 60
): Effect.Effect<ReadonlyArray<RenderedFrame>, GpuUnavailableError, World | GpuBackend> =>
  Effect.gen(function* () {
    const results: Array<RenderedFrame> = []
    for (let i = 0; i < count; i++) {
      const rendered = yield* stepAndRender(dt)
      results.push(rendered)
    }
    return results
  })

/**
 * Starts a `Scope`-bound adaptive browser `requestAnimationFrame` loop that:
 * - Pauses at `0 FPS` when hidden (`isHidden()` or `document.visibilityState === "hidden"`),
 * - Throttles to `idleFps` (default `15 FPS`) when idle,
 * - Clamps DPR to `dprCapWhenBusy` (default `1.5x`) when `isBusy()` is true,
 * - Automatically sheds HDR bloom if GPU/encode frame time exceeds `autoShedBloomMs` (default `4.0` ms)
 *   for `autoShedBloomFrames` (default `10`) consecutive frames,
 * - Deterministically cancels rAF when the enclosing `Scope` closes.
 */
export const startRenderLoop = (
  options?: LoopOptions
): Effect.Effect<void, GpuUnavailableError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const maxDt = options?.maxDt ?? 0.1
    const isHiddenFn = options?.isHidden ?? defaultIsHidden
    const idleTimeoutMs = options?.idleTimeoutMs ?? 4000
    const dprCapWhenBusy = options?.dprCapWhenBusy ?? DEFAULT_BUSY_DPR_CAP
    const baseDpr = options?.baseDpr ?? gpu.getRenderGraphConfig().dpr
    const autoShedMs = options?.autoShedBloomMs ?? DEFAULT_AUTO_SHED_BLOOM_MS
    const bloomMonitor =
      autoShedMs > 0
        ? new BloomShedMonitor(autoShedMs, options?.autoShedBloomFrames ?? DEFAULT_AUTO_SHED_BLOOM_FRAMES)
        : null

    const raf = (globalThis as { requestAnimationFrame?: (cb: (ts: number) => void) => number })
      .requestAnimationFrame
    const cancelRaf = (globalThis as { cancelAnimationFrame?: (id: number) => void })
      .cancelAnimationFrame

    if (!raf || !cancelRaf) {
      return yield* stepAndRender(1 / 60).pipe(
        Effect.tap((frame) => Effect.sync(() => options?.onFrameRendered?.(frame))),
        Effect.asVoid
      )
    }

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const state = {
          active: true,
          handle: 0,
          lastRenderTs: 0,
          appliedDpr: gpu.getRenderGraphConfig().dpr
        }

        const checkIdle = (ts: number): boolean => {
          if (options?.isIdle) return options.isIdle()
          if (options?.lastActivityMs) {
            return ts - options.lastActivityMs() >= idleTimeoutMs
          }
          return false
        }

        const tick = (ts: number) => {
          if (!state.active) return
          const now = options?.nowMs ? options.nowMs() : ts

          const hidden = isHiddenFn()
          const idle = !hidden && checkIdle(now)
          const intervalMs = computeAdaptiveFrameIntervalMs({
            hidden,
            idle,
            maxFps: options?.maxFps,
            idleFps: options?.idleFps
          })

          // Skip rendering when hidden (0 FPS) or when pacing interval hasn't elapsed
          const shouldGate = hidden || idle || options?.maxFps !== undefined
          const jitterAllowance = options?.maxFps !== undefined && options.maxFps >= 60 ? 0.5 : 0.1
          if (
            !Number.isFinite(intervalMs) ||
            (shouldGate && state.lastRenderTs > 0 && now - state.lastRenderTs + jitterAllowance < intervalMs)
          ) {
            if (state.active) {
              state.handle = raf(tick)
            }
            return
          }

          // Enforce busy DPR cap without per-frame churn
          if (options?.isBusy !== undefined) {
            const targetDpr = computeEffectiveDpr(baseDpr, options.isBusy(), dprCapWhenBusy)
            if (Math.abs(targetDpr - state.appliedDpr) > 1e-3) {
              state.appliedDpr = targetDpr
              Effect.runSync(
                gpu.setRenderGraphConfig({ dpr: targetDpr }).pipe(Effect.catch(() => Effect.void))
              )
            }
          }

          const rawDt = state.lastRenderTs === 0 ? 1 / 60 : (now - state.lastRenderTs) / 1000
          state.lastRenderTs = now
          const dt = Math.min(Math.max(rawDt, 0.0001), maxDt)

          const rendered = Effect.runSync(
            world.stepFrame(dt, gpu.width / gpu.height).pipe(Effect.flatMap(gpu.renderFrame))
          )

          // Auto-shed HDR bloom if GPU/frame time exceeds threshold for N consecutive frames
          if (bloomMonitor && gpu.getRenderGraphConfig().bloom.enabled) {
            const timings = gpu.getFrameTimings()
            const frameMs = timings.gpuPassMs > 0 ? timings.gpuPassMs : timings.cpuEncodeMs
            if (bloomMonitor.recordFrame(frameMs)) {
              Effect.runSync(
                gpu
                  .setRenderGraphConfig({ bloom: { enabled: false } })
                  .pipe(Effect.catch(() => Effect.void))
              )
              options?.onBloomShed?.(bloomMonitor.consecutiveSlowFrames(), frameMs)
            }
          }

          options?.onFrameRendered?.(rendered)
          if (state.active) {
            state.handle = raf(tick)
          }
        }

        state.handle = raf(tick)
        return state
      }),
      (state) =>
        Effect.sync(() => {
          state.active = false
          cancelRaf(state.handle)
        })
    )
  })
