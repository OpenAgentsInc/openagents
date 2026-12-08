// Firm reason: 6 (Effect v4 FiberMap/Schedule.fixed heartbeat & Effect.callback waiter timeout helpers for DesktopHostHub #14525).
import { Duration, Effect, FiberMap, Option, Schedule, Scope } from "effect"

/** Effect-native sleep honoring `TestClock` (#14525). */
export const sleepHubEffect = (ms: number): Effect.Effect<void> =>
  Effect.sleep(Duration.millis(Math.max(0, ms)))

/**
 * Awaits a waiter callback registered in `waiters` with a bounded Effect timeout.
 * On timeout or fiber interruption, automatically removes the callback from `waiters`.
 */
export const awaitHubWaiterEffect = <T>(opts: {
  readonly waiters: Array<(value: T) => void>
  readonly timeoutMs: number
  readonly getReady?: () => T | null
}): Effect.Effect<Option.Option<T>> =>
  Effect.suspend(() => {
    const existing = opts.getReady?.()
    if (existing !== null && existing !== undefined) {
      return Effect.succeed(Option.some(existing))
    }
    return Effect.callback<T>((resume) => {
      const cleanup = () => {
        const idx = opts.waiters.indexOf(listener)
        if (idx >= 0) opts.waiters.splice(idx, 1)
      }
      const listener = (value: T) => {
        cleanup()
        resume(Effect.succeed(value))
      }
      opts.waiters.push(listener)
      return Effect.sync(cleanup)
    }).pipe(Effect.timeoutOption(Duration.millis(Math.max(1, opts.timeoutMs))))
  })

/**
 * Awaits a void poll wake signal registered in `pollWaiters.get(key)` with a bounded
 * Effect timeout, cleaning up the waiter automatically on wake, timeout, or interruption.
 */
export const awaitHubSignalEffect = (
  pollWaiters: Map<string, Array<() => void>>,
  key: string,
  timeoutMs: number
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const cleanup = () => {
      const list = pollWaiters.get(key)
      if (!list) return
      const idx = list.indexOf(finish)
      if (idx >= 0) list.splice(idx, 1)
      if (list.length === 0) pollWaiters.delete(key)
    }
    const finish = () => {
      cleanup()
      resume(Effect.void)
    }
    const arr = pollWaiters.get(key) ?? []
    arr.push(finish)
    pollWaiters.set(key, arr)
    return Effect.sync(cleanup)
  }).pipe(Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))), Effect.asVoid)

export interface DesktopHostHeartbeatScheduler {
  readonly startTask: (key: string, intervalMs: number, task: Effect.Effect<void>) => Effect.Effect<void>
  readonly stopTask: (key: string) => Effect.Effect<void>
}

/**
 * Scoped `FiberMap` + `Schedule.fixed` periodic heartbeat/expiry scheduler for
 * `DesktopHostHub` (#14525). All fibers interrupt cleanly on scope close.
 */
export const makeDesktopHostHeartbeatScheduler: Effect.Effect<
  DesktopHostHeartbeatScheduler,
  never,
  Scope.Scope
> = Effect.gen(function*() {
  const fibers = yield* FiberMap.make<string, unknown, never>()
  return {
    startTask: (key, intervalMs, task) =>
      FiberMap.run(
        fibers,
        key,
        task.pipe(
          Effect.ignore,
          Effect.repeat(Schedule.fixed(Duration.millis(Math.max(1, intervalMs)))),
          Effect.ignore
        )
      ),
    stopTask: (key) => FiberMap.remove(fibers, key)
  }
})
