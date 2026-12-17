import { Duration, Effect, Fiber, Option, Ref } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  awaitHubSignalEffect,
  awaitHubWaiterEffect,
  makeDesktopHostHeartbeatScheduler
} from "../server/DesktopHostHubTimers.ts"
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

  it("persists and reads LocalCache account state in memory", async () => {
    const acct = await Effect.runPromise(
      Effect.gen(function*() {
        const cache = yield* LocalCache
        yield* cache.setLastAccountId("acct_1")
        return yield* cache.getLastAccountId()
      }).pipe(Effect.provide(LocalCache.layerMemory))
    )

    expect(acct).toBe("acct_1")
  })
})
