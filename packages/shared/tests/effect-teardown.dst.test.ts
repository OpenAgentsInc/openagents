/**
 * Vitest DST suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for Effect v4 sleep, timeout, retry schedules, and timer cancellation cleanup (#14844).
 */
import { dst } from "@anomaly/tear/vitest"
import { Duration, Effect, Fiber, Option, Schedule } from "effect"
import { describe, expect, it } from "vitest"

describe("Effect teardown, timeouts, and timer cleanup under Tear DST", () => {
  it("completes multi-second Effect.sleep instantaneously via dst.advanceMs with zero leaked timers", async () => {
    const start = dst.nowMs()
    const promise = Effect.runPromise(
      Effect.sleep(Duration.seconds(15)).pipe(Effect.as("awake"))
    )
    await dst.advanceMs(15_000)
    const result = await promise
    expect(result).toBe("awake")
    expect(dst.nowMs() - start).toBe(15_000)
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("cancels losing branch timers cleanly on Effect.timeoutOption with zero leaked timers", async () => {
    const promise = Effect.runPromise(
      Effect.sleep(Duration.minutes(5)).pipe(
        Effect.as("late"),
        Effect.timeoutOption(Duration.seconds(2))
      )
    )
    await dst.advanceMs(2_000)
    const out = await promise
    expect(Option.isNone(out)).toBe(true)
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("retries Effect.retry(Schedule.spaced) deterministically and cleans up interrupted fibers", async () => {
    let attempts = 0
    const promise = Effect.runPromise(
      Effect.suspend(() => {
        attempts += 1
        return attempts < 4 ? Effect.fail("transient") : Effect.succeed(`ok-${attempts}`)
      }).pipe(Effect.retry(Schedule.spaced(Duration.seconds(3))))
    )
    await dst.runAllTimers()
    const value = await promise
    expect(value).toBe("ok-4")
    expect(attempts).toBe(4)

    // Fork a 1-hour sleeping fiber, let it start, and interrupt it before test exit -> must leak 0 timers
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(Effect.sleep(Duration.hours(1)))
        yield* Effect.yieldNow
        yield* Fiber.interrupt(fiber)
      })
    )
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("clears raw setTimeout handles cleanly before exit (failOnLeakedTimers=true)", async () => {
    const fired: string[] = []
    const done = new Promise<void>((resolve) => {
      const cancelled = setTimeout(() => fired.push("cancelled"), 10_000)
      setTimeout(() => {
        fired.push("winner")
        clearTimeout(cancelled)
        resolve()
      }, 500)
    })
    await dst.advanceMs(500)
    await done
    expect(fired).toEqual(["winner"])
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
