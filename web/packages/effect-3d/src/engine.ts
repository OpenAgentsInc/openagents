import { Effect, Scope } from "effect"
import { World } from "./ecs.ts"
import type { GpuUnavailableError } from "./errors.ts"
import { GpuBackend, type RenderedFrame } from "./gpu.ts"

export interface LoopOptions {
  readonly maxDt?: number | undefined
  readonly onFrameRendered?: ((frame: RenderedFrame) => void) | undefined
}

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
 * Starts a `Scope`-bound browser `requestAnimationFrame` loop that automatically cancels
 * cleanly when the enclosing `Scope` closes.
 */
export const startRenderLoop = (
  options?: LoopOptions
): Effect.Effect<void, GpuUnavailableError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend
    const maxDt = options?.maxDt ?? 0.1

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
        const state = { active: true, handle: 0, lastTs: 0 }
        const tick = (ts: number) => {
          if (!state.active) return
          const rawDt = state.lastTs === 0 ? 1 / 60 : (ts - state.lastTs) / 1000
          state.lastTs = ts
          const dt = Math.min(Math.max(rawDt, 0.0001), maxDt)
          const rendered = Effect.runSync(
            world.stepFrame(dt, gpu.width / gpu.height).pipe(Effect.flatMap(gpu.renderFrame))
          )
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
