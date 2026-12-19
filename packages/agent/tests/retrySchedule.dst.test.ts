/**
 * Vitest DST suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for `@openagentsinc/agent` exponential retry schedules & KeyedMutex concurrency (#14844).
 */
import { dst } from "@anomaly/tear/vitest"
import { Duration, Effect, Schedule } from "effect"
import { describe, expect, it } from "vitest"
import { makeUnsafeKeyedMutex } from "../src/tools/keyedMutex.ts"

describe("Agent retry schedules & KeyedMutex under Tear DST", () => {
  it("executes Schedule.exponential backoff deterministically under virtual clock with zero leaked timers", async () => {
    const timestamps: number[] = []
    let attempts = 0

    const promise = Effect.runPromise(
      Effect.suspend(() => {
        attempts += 1
        timestamps.push(dst.nowMs())
        if (attempts < 4) return Effect.fail("rate_limited")
        return Effect.succeed("recovered")
      }).pipe(
        Effect.retry(Schedule.exponential(Duration.millis(250)))
      )
    )

    await dst.runAllTimers()
    const result = await promise

    expect(result).toBe("recovered")
    expect(attempts).toBe(4)
    expect(timestamps.length).toBe(4)
    // Backoffs: 250ms, 500ms, 1000ms -> total >= 1750ms of virtual time
    expect(timestamps[3]! - timestamps[0]!).toBeGreaterThanOrEqual(1750)
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("serializes same-key critical sections with Effect.sleep inside KeyedMutex without timer leaks", async () => {
    const mutex = makeUnsafeKeyedMutex()
    const events: string[] = []

    const promise = Effect.runPromise(
      Effect.all(
        [
          mutex.withLock("session_1")(
            Effect.gen(function* () {
              events.push("enter-1")
              yield* Effect.sleep(Duration.seconds(5))
              events.push("exit-1")
            })
          ),
          mutex.withLock("session_1")(
            Effect.gen(function* () {
              events.push("enter-2")
              yield* Effect.sleep(Duration.seconds(2))
              events.push("exit-2")
            })
          )
        ],
        { concurrency: "unbounded" }
      )
    )

    await dst.runAllTimers()
    await promise

    // Strict non-overlapping serialization: one completes before the other enters
    expect(
      (events[0] === "enter-1" && events[1] === "exit-1" && events[2] === "enter-2" && events[3] === "exit-2") ||
        (events[0] === "enter-2" && events[1] === "exit-2" && events[2] === "enter-1" && events[3] === "exit-1")
    ).toBe(true)
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
