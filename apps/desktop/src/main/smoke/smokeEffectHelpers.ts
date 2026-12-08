// Firm reason: 6 (Effect v4 Schedule.spaced & Effect.timeoutOption polling/event helpers for desktop smoke runners #14520).
import { Duration, Effect, Fiber, Layer, ManagedRuntime, Option, Schedule } from "effect"

export interface EventTargetLike {
  once(event: string, listener: () => void): unknown
  removeListener?(event: string, listener: () => void): unknown
}

/**
 * Waits for a single Node/Electron event once with a bounded `Effect.timeoutOption`.
 * Returns `true` when the event fired before timeout, `false` on timeout.
 */
export const waitForEventOnceEffect = (
  target: EventTargetLike,
  eventName: string,
  timeoutMs = 30_000
): Effect.Effect<boolean> =>
  Effect.callback<void>((resume) => {
    const onEvent = () => {
      resume(Effect.void)
    }
    target.once(eventName, onEvent)
    return Effect.sync(() => {
      target.removeListener?.(eventName, onEvent)
    })
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
    Effect.map(Option.isSome)
  )

/**
 * Polls `check` on a `Schedule.spaced` cadence until it returns a `Some` value
 * or `timeoutMs` elapses. Honors `TestClock` in unit tests (#14520).
 */
export const pollUntilEffect = <A>(
  check: Effect.Effect<Option.Option<A>>,
  opts: {
    readonly intervalMs: number
    readonly timeoutMs: number
  }
): Effect.Effect<Option.Option<A>> => {
  const intervalMs = Math.max(1, opts.intervalMs)
  const timeoutMs = Math.max(1, opts.timeoutMs)
  return check.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(intervalMs)),
      until: (opt) => Option.isSome(opt)
    }),
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.map((outer) => (Option.isSome(outer) ? outer.value : Option.none<A>()))
  )
}

export interface SmokePollerHandle {
  readonly stop: () => Promise<void>
}

/**
 * Runs `task` repeatedly on an Effect `Schedule.spaced` fiber inside a dedicated
 * `ManagedRuntime`, replacing raw `setInterval` loops in smoke runners (#14520).
 */
export const startEffectSmokePoller = (
  task: Effect.Effect<void>,
  intervalMs: number
): SmokePollerHandle => {
  const rt = ManagedRuntime.make(Layer.empty)
  const loop = task.pipe(
    Effect.ignore,
    Effect.repeat(Schedule.spaced(Duration.millis(Math.max(1, intervalMs)))),
    Effect.ignore
  )
  const fiber = rt.runFork(loop)
  let stopped = false
  return {
    stop: async () => {
      if (stopped) return
      stopped = true
      await rt.runPromise(Fiber.interrupt(fiber).pipe(Effect.ignore))
      await rt.dispose()
    }
  }
}

export const sleepSmokeEffect = (ms: number): Effect.Effect<void> =>
  Effect.sleep(Duration.millis(Math.max(0, ms)))

export const runSmokeBoundaryEffect = <A>(effect: Effect.Effect<A>): Promise<A> => {
  const rt = ManagedRuntime.make(Layer.empty)
  return rt.runPromise(effect).finally(() => void rt.dispose())
}
