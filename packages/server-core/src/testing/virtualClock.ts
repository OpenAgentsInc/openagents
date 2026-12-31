/**
 * Lean Deterministic `VirtualClock` & `DbTestLayer` (`@openagentsinc/server-core/testing`).
 */
import { Clock, Context, Deferred, Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import { Db, type DbError, makeDbService } from "../server/db.js"
import { type MigrationDefinition, Migrations } from "../server/migrations.js"

export class TestAssertionError extends Schema.TaggedError<TestAssertionError>()(
  "TestAssertionError",
  {
    assertion: Schema.String,
    message: Schema.String
  }
) {}

interface ScheduledSleepWaiter {
  readonly wakeAtMs: number
  readonly seq: number
  readonly deferred: Deferred.Deferred<void>
}

export interface VirtualClockController {
  readonly clock: Clock.Clock
  readonly nowMs: () => number
  readonly nowIso: () => string
  readonly onTick: (listener: (epochMs: number) => void) => () => void
  readonly setUtc: (utcIsoOrMs: string | number | Date) => Effect.Effect<void>
  readonly travel: (duration: Duration.Input) => Effect.Effect<void>
  readonly travelMs: (deltaMs: number) => Effect.Effect<void>
}

export function makeVirtualClock(
  initialUtc: string | number | Date = "2026-12-25T00:00:00.000Z"
): VirtualClockController {
  const initialMs =
    typeof initialUtc === "number"
      ? Math.trunc(initialUtc)
      : initialUtc instanceof Date
        ? initialUtc.getTime()
        : new Date(initialUtc).getTime()

  let currentMs = Number.isFinite(initialMs) ? initialMs : 1_798_156_800_000
  let monotonicMs = 0
  let waiterSeq = 0
  const waiters: Array<ScheduledSleepWaiter> = []
  const tickListeners = new Set<(epochMs: number) => void>()

  const notifyTick = (ms: number): void => {
    const truncated = Math.trunc(ms)
    for (const fn of tickListeners) {
      fn(truncated)
    }
  }

  const wakeDueWaiters = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      waiters.sort((a, b) => a.wakeAtMs - b.wakeAtMs || a.seq - b.seq)
      while (waiters.length > 0 && waiters[0]!.wakeAtMs <= currentMs) {
        const due = waiters.shift()!
        yield* Deferred.succeed(due.deferred, undefined)
      }
      yield* Clock.clockWith((activeClock) => {
        if (
          activeClock !== clockImpl &&
          "setTime" in activeClock &&
          typeof (activeClock as { setTime?: unknown }).setTime === "function"
        ) {
          return (activeClock as { setTime: (ts: number) => Effect.Effect<void> }).setTime(
            currentMs
          )
        }
        return Effect.void
      })
    })

  const advanceTo = (targetMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      const next = Math.trunc(targetMs)
      const delta = next - currentMs
      if (delta > 0) {
        monotonicMs += delta
      }
      currentMs = next
      notifyTick(currentMs)
      yield* wakeDueWaiters()
    })

  const clockImpl: Clock.Clock = {
    currentTimeMillisUnsafe: () => currentMs,
    currentTimeMillis: Effect.sync(() => currentMs),
    currentTimeNanosUnsafe: () => BigInt(currentMs) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(currentMs) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(monotonicMs) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(monotonicMs) * 1_000_000n),
    sleep: (duration: Duration.Duration) =>
      Effect.gen(function* () {
        const ms = Math.max(0, Math.trunc(Duration.toMillis(duration)))
        if (ms === 0) {
          yield* Effect.yieldNow
          return
        }
        const def = yield* Deferred.make<void>()
        waiterSeq += 1
        const entry: ScheduledSleepWaiter = {
          wakeAtMs: currentMs + ms,
          seq: waiterSeq,
          deferred: def
        }
        waiters.push(entry)
        return yield* Effect.onInterrupt(Deferred.await(def), () =>
          Effect.sync(() => {
            const idx = waiters.indexOf(entry)
            if (idx >= 0) waiters.splice(idx, 1)
          })
        )
      })
  }

  return {
    clock: clockImpl,
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
    onTick: (listener) => {
      tickListeners.add(listener)
      return () => {
        tickListeners.delete(listener)
      }
    },
    setUtc: (utcIsoOrMs) => {
      const parsed =
        typeof utcIsoOrMs === "number"
          ? utcIsoOrMs
          : utcIsoOrMs instanceof Date
            ? utcIsoOrMs.getTime()
            : new Date(utcIsoOrMs).getTime()
      return advanceTo(parsed)
    },
    travelMs: (deltaMs) => advanceTo(currentMs + Math.trunc(deltaMs)),
    travel: (duration) => {
      const deltaMs = Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(duration)))
      return advanceTo(currentMs + deltaMs)
    }
  }
}

export class VirtualClockService extends Context.Service<
  VirtualClockService,
  VirtualClockController
>()("@openagentsinc/server-core/testing/VirtualClock") {}

export function VirtualClockLayer(
  initialUtc?: string | number | Date | undefined
): Layer.Layer<VirtualClockService> {
  return Layer.effectContext(
    Effect.sync(() => {
      const vc = makeVirtualClock(initialUtc)
      return Context.empty().pipe(
        Context.add(VirtualClockService, vc),
        Context.add(Clock.Clock, vc.clock)
      )
    })
  )
}

export const travel = (duration: Duration.Input): Effect.Effect<void> =>
  Effect.gen(function* () {
    const opt = yield* Effect.serviceOption(VirtualClockService)
    if (Option.isSome(opt)) {
      yield* opt.value.travel(duration)
      return
    }
    yield* Clock.clockWith((activeClock) =>
      "adjust" in activeClock &&
      typeof (activeClock as { adjust?: unknown }).adjust === "function"
        ? (activeClock as { adjust: (d: Duration.Input) => Effect.Effect<void> }).adjust(duration)
        : Effect.void
    )
  })

export const VirtualClock = Object.assign(VirtualClockService, {
  make: makeVirtualClock,
  layer: VirtualClockLayer,
  setUtc: (utcIsoOrMs: string | number | Date): Effect.Effect<void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(VirtualClockService)
      if (Option.isSome(opt)) {
        yield* opt.value.setUtc(utcIsoOrMs)
        return
      }
      const ms =
        typeof utcIsoOrMs === "number"
          ? utcIsoOrMs
          : utcIsoOrMs instanceof Date
            ? utcIsoOrMs.getTime()
            : new Date(utcIsoOrMs).getTime()
      yield* Clock.clockWith((activeClock) =>
        "setTime" in activeClock &&
        typeof (activeClock as { setTime?: unknown }).setTime === "function"
          ? (activeClock as { setTime: (ts: number) => Effect.Effect<void> }).setTime(ms)
          : Effect.void
      )
    }),
  travel,
  travelMs: (deltaMs: number): Effect.Effect<void> => travel(Duration.millis(deltaMs)),
  nowMs: (): Effect.Effect<number> => Clock.currentTimeMillis,
  nowIso: (): Effect.Effect<string> =>
    Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString()),
  onTick: (listener: (epochMs: number) => void): Effect.Effect<() => void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(VirtualClockService)
      if (Option.isSome(opt)) {
        return opt.value.onTick(listener)
      }
      return () => {}
    })
})

export interface DbTestLayerOptions {
  readonly url?: string | undefined
  readonly migrations?: ReadonlyArray<MigrationDefinition> | undefined
  readonly schemaSql?: string | undefined
}

export function RefreshDatabase<A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | DbError, R | Db> {
  return Effect.gen(function* () {
    const db = yield* Db
    let result!: A
    const sentinelRollback = { _tag: "__RefreshDatabaseRollback__" } as const
    const txExit = yield* Effect.exit(
      db.transaction(
        Effect.gen(function* () {
          result = yield* effect
          return yield* Effect.fail(sentinelRollback)
        })
      )
    )
    if (Exit.isFailure(txExit)) {
      const reason = txExit.cause.reasons[0]
      if (reason?._tag === "Fail" && reason.error === sentinelRollback) {
        return result
      }
      return yield* Effect.failCause(txExit.cause) as Effect.Effect<never, E | DbError>
    }
    return result
  })
}

export function DbTestLayer(options: DbTestLayerOptions = {}): Layer.Layer<Db, DbError> {
  return Layer.effect(
    Db,
    Effect.acquireRelease(
      Effect.gen(function* () {
        const built = yield* makeDbService({
          writeUrl: options.url ?? "sqlite://:memory:"
        })
        const service = Db.of(built.api)
        if (options.schemaSql && options.schemaSql.trim().length > 0) {
          yield* built.api.exec(options.schemaSql)
        }
        if (options.migrations && options.migrations.length > 0) {
          yield* Migrations.run(options.migrations).pipe(
            Effect.provideService(Db, service),
            Effect.mapError((e) =>
              e._tag === "DbError"
                ? e
                : ({
                    _tag: "DbError",
                    code: "query_failed",
                    message: e.message
                  } as unknown as DbError)
            )
          )
        }
        return { service, closeAll: built.closeAll }
      }),
      (handle) => Effect.ignore(handle.closeAll)
    ).pipe(Effect.map((h) => h.service))
  ) as Layer.Layer<Db, DbError>
}
