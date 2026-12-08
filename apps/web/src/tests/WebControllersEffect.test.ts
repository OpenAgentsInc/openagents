import { Duration, Effect, Fiber, Layer, Option, Ref } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  awaitHubSignalEffect,
  awaitHubWaiterEffect,
  makeDesktopHostHeartbeatScheduler
} from "../server/DesktopHostHubTimers.ts"
import {
  makePersistedMapEffect,
  makeSubstratePersistenceLayer,
  SubstratePersistenceService
} from "../server/substrateSqliteStore.ts"
import {
  makeSarahFunnelClientControllerLayer,
  SarahFunnelClientControllerService
} from "../client/pages/sarahClientController.ts"
import {
  LocalMicLoopbackService,
  makeLocalMicLoopbackLayer
} from "../client/pages/SettingsPage.ts"
import { LocalCache } from "../client/services/LocalCache.ts"

describe("apps/web Wave 2 controllers, timers, LocalCache & substrate services (#14525)", () => {
  it("DesktopHostHubTimers honors TestClock timeouts, wakes waiters, and runs Schedule.fixed heartbeats", async () => {
    const program = Effect.gen(function*() {
      const waiters: Array<(v: string) => void> = []
      const waiterFiber = yield* Effect.forkChild(
        awaitHubWaiterEffect({ waiters, timeoutMs: 200 })
      )
      yield* Effect.yieldNow
      expect(waiters).toHaveLength(1)
      yield* TestClock.adjust(Duration.millis(250))
      const timedOut = yield* Fiber.join(waiterFiber)
      expect(Option.isNone(timedOut)).toBe(true)
      expect(waiters).toHaveLength(0)

      // Signal wake
      const pollWaiters = new Map<string, Array<() => void>>()
      const sigFiber = yield* Effect.forkChild(awaitHubSignalEffect(pollWaiters, "host-1", 500))
      yield* Effect.yieldNow
      expect(pollWaiters.get("host-1")).toHaveLength(1)
      pollWaiters.get("host-1")?.[0]?.()
      yield* Fiber.join(sigFiber)
      expect(pollWaiters.has("host-1")).toBe(false)

      // FiberMap + Schedule.fixed periodic heartbeat
      const ticks = yield* Ref.make(0)
      yield* Effect.scoped(
        Effect.gen(function*() {
          const sched = yield* makeDesktopHostHeartbeatScheduler
          yield* sched.startTask(
            "hb",
            100,
            Ref.update(ticks, (n) => n + 1)
          )
          yield* TestClock.adjust(Duration.millis(250))
          yield* sched.stopTask("hb")
        })
      )
      expect(yield* Ref.get(ticks)).toBeGreaterThanOrEqual(2)
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })

  it("composes SubstratePersistenceService, makePersistedMapEffect, SarahFunnelClientControllerService, and LocalCache", async () => {
    const res = await Effect.runPromise(
      Effect.gen(function*() {
        const persistence = yield* SubstratePersistenceService
        const map = yield* makePersistedMapEffect<{ readonly name: string }>(
          persistence,
          "test-ns"
        )
        yield* map.set("k1", { name: "Alpha" })
        const got = yield* map.get("k1")

        const sarah = yield* SarahFunnelClientControllerService
        const mic = yield* LocalMicLoopbackService
        const cache = yield* LocalCache
        yield* cache.setLastAccountId("acct_1")
        const acct = yield* cache.getLastAccountId()
        return { got, hasSarah: Boolean(sarah), micPhase: mic.discard().phase, acct }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            makeSubstratePersistenceLayer({ dbPath: ":memory:" }),
            makeSarahFunnelClientControllerLayer(),
            makeLocalMicLoopbackLayer(),
            LocalCache.layerMemory
          )
        )
      )
    )

    expect(Option.getOrUndefined(res.got)).toEqual({ name: "Alpha" })
    expect(res.hasSarah).toBe(true)
    expect(res.micPhase).toBe("idle")
    expect(res.acct).toBe("acct_1")
  })
})
