/**
 * Synchronized `SimClock` (`@openagentsinc/coalesce/testing/simClock`).
 *
 * Wraps `makeVirtualClock` from `@openagentsinc/server-core/testing` via its `onTick` hook so advancing
 * virtual time (`SimClock.travel` / `VirtualClock.travel`) updates Effect `Clock`, Effuse 5-table
 * `WorkflowTestLayer`, and Coax `coaxEpochMs` (`bigint`) in lockstep.
 */
import {
  makeVirtualClock,
  VirtualClock,
  type VirtualClockController,
  VirtualClockService
} from "@openagentsinc/server-core/testing"
import { Clock, Context, Duration, Effect, Layer, Option } from "effect"

export interface SimClockController extends VirtualClockController {
  readonly coaxEpochMs: () => bigint
  readonly onCoaxSync: (listener: (epochMs: bigint) => void) => () => void
}

export function makeSimClock(
  initialUtc: string | number | Date = "2026-12-25T00:00:00.000Z"
): SimClockController {
  const virtualClock = makeVirtualClock(initialUtc)
  let coaxSimEpochMs = BigInt(Math.trunc(virtualClock.nowMs()))
  const coaxListeners = new Set<(epochMs: bigint) => void>()

  virtualClock.onTick((epochMs) => {
    coaxSimEpochMs = BigInt(Math.trunc(epochMs))
    for (const fn of coaxListeners) {
      fn(coaxSimEpochMs)
    }
  })

  return {
    ...virtualClock,
    coaxEpochMs: () => coaxSimEpochMs,
    onCoaxSync: (listener) => {
      coaxListeners.add(listener)
      return () => {
        coaxListeners.delete(listener)
      }
    }
  }
}

export class SimClockService extends Context.Service<SimClockService, SimClockController>()(
  "@openagentsinc/coalesce/testing/SimClock"
) {}

export function SimClockLayer(
  initialUtc?: string | number | Date | undefined
): Layer.Layer<SimClockService | VirtualClockService> {
  return Layer.effectContext(
    Effect.sync(() => {
      const sim = makeSimClock(initialUtc)
      return Context.empty().pipe(
        Context.add(SimClockService, sim),
        Context.add(VirtualClockService, sim),
        Context.add(Clock.Clock, sim.clock)
      )
    })
  )
}

export const SimClock = Object.assign(SimClockService, {
  make: makeSimClock,
  layer: SimClockLayer,
  setUtc: (utcIsoOrMs: string | number | Date): Effect.Effect<void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(SimClockService)
      if (Option.isSome(opt)) {
        yield* opt.value.setUtc(utcIsoOrMs)
        return
      }
      yield* VirtualClock.setUtc(utcIsoOrMs)
    }),
  travel: (duration: Duration.Input): Effect.Effect<void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(SimClockService)
      if (Option.isSome(opt)) {
        yield* opt.value.travel(duration)
        return
      }
      yield* VirtualClock.travel(duration)
    }),
  travelMs: (deltaMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(SimClockService)
      if (Option.isSome(opt)) {
        yield* opt.value.travelMs(deltaMs)
        return
      }
      yield* VirtualClock.travelMs(deltaMs)
    }),
  nowMs: (): Effect.Effect<number> => Clock.currentTimeMillis,
  nowIso: (): Effect.Effect<string> =>
    Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString()),
  coaxEpochMs: (): Effect.Effect<bigint> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(SimClockService)
      if (Option.isSome(opt)) {
        return opt.value.coaxEpochMs()
      }
      const ms = yield* Clock.currentTimeMillis
      return BigInt(Math.trunc(ms))
    }),
  onCoaxSync: (listener: (epochMs: bigint) => void): Effect.Effect<() => void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(SimClockService)
      if (Option.isSome(opt)) {
        return opt.value.onCoaxSync(listener)
      }
      return () => {}
    })
})
