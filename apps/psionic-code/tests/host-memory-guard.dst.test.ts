/**
 * Tear DST (`failOnLeakedTimers: true`) Timer-Hygiene Suite for `makeHostMemoryGuardScoped` (`#15044`).
 */
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  makeHostMemoryGuardScoped,
  type RawHostMemorySample
} from "../src/runtime/hostMemoryGuard.ts"

describe("#15044 HostMemoryGuard Scoped Poll Fiber under Tear DST (failOnLeakedTimers: true)", () => {
  it("polls every 2s via Effect.sleep, transitions deterministically, and leaves 0 leaked timers on Scope close", async () => {
    const samples: ReadonlyArray<RawHostMemorySample> = [
      {
        rawKernelLevel: 1,
        totalMemoryBytes: 32 * 1024 ** 3,
        totalFootprintBytes: 4 * 1024 ** 3,
        processes: [{ pid: 100, physFootprintBytes: 4 * 1024 ** 3 }],
        source: "synthetic",
        sampledAtMs: 0
      },
      {
        rawKernelLevel: 2,
        totalMemoryBytes: 32 * 1024 ** 3,
        totalFootprintBytes: 24 * 1024 ** 3,
        processes: [{ pid: 100, physFootprintBytes: 24 * 1024 ** 3 }],
        source: "synthetic",
        sampledAtMs: 2_000
      },
      {
        rawKernelLevel: 4,
        totalMemoryBytes: 32 * 1024 ** 3,
        totalFootprintBytes: 30 * 1024 ** 3,
        processes: [{ pid: 100, physFootprintBytes: 30 * 1024 ** 3 }],
        source: "synthetic",
        sampledAtMs: 4_000
      }
    ]
    let idx = 0

    const program = Effect.scoped(
      Effect.gen(function* () {
        const guard = yield* makeHostMemoryGuardScoped({
          pollIntervalMs: 2_000,
          sampleFn: () => {
            const s = samples[Math.min(idx, samples.length - 1)]!
            idx += 1
            return s
          },
          unloadIdleSidecarsFn: async () => ({
            unloadedPorts: [],
            skippedPinnedPorts: [],
            skippedBusyPorts: []
          })
        })
        expect(guard.getLevel()).toBe("NORMAL")

        yield* TestClock.adjust(Duration.millis(2_000))
        expect(guard.getLevel()).toBe("WARN")

        yield* TestClock.adjust(Duration.millis(2_000))
        expect(guard.getLevel()).toBe("CRITICAL")
      })
    ).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })
})
