// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 TestClock unit tests for #14539)
import { Duration, Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { qualifyLocalModelEffect } from "../src/sidecars/modelQualification.ts"
import { runStreamingCommandEffect } from "../src/tbench/tbenchRuntime.ts"

describe("Effect v4 TestClock qualification & streaming command cancellation", () => {
  it("qualifyLocalModelEffect: TestClock triggers deadline abort AND Fiber.interrupt cancels in-flight probes immediately", async () => {
    let abortedSignals = 0
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          abortedSignals += 1
          reject(new Error("aborted"))
          return
        }
        sig?.addEventListener(
          "abort",
          () => {
            abortedSignals += 1
            reject(new Error("probe_aborted"))
          },
          { once: true }
        )
      })

    const timeoutProgram = Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const fiber = yield* Effect.forkChild(
        qualifyLocalModelEffect({
          weightsSha256: "a".repeat(64),
          baseUrl: "http://127.0.0.1:19999/v1",
          timeoutMs: 600,
          visionReady: false,
          fetchFn: hangingFetch
        })
      )
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(600))
      const receipt = yield* Fiber.join(fiber)
      expect(receipt.passed).toBe(false)
      expect(receipt.failureCode).toBe("qualification_timeout_exceeded")
      expect(abortedSignals).toBeGreaterThanOrEqual(1)
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(timeoutProgram)

    let interruptedAborts = 0
    const interruptFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            interruptedAborts += 1
            reject(new Error("fiber_interrupted"))
          },
          { once: true }
        )
      })

    const interruptProgram = Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const fiber = yield* Effect.forkChild(
        qualifyLocalModelEffect({
          weightsSha256: "b".repeat(64),
          baseUrl: "http://127.0.0.1:19999/v1",
          timeoutMs: 30_000,
          fetchFn: interruptFetch
        })
      )
      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)
      expect(interruptedAborts).toBeGreaterThanOrEqual(1)
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(interruptProgram)
  })

  it("tbenchRuntime: runStreamingCommandEffect executes cleanly and cancels child cleanly on Fiber.interrupt", async () => {
    const okRes = await Effect.runPromise(
      runStreamingCommandEffect({
        bin: process.execPath,
        args: ["-e", "console.log('tbench-effect-ok')"],
        timeoutMs: 5_000
      })
    )
    expect(okRes.exitCode).toBe(0)
    expect(okRes.timedOut).toBe(false)
    expect(okRes.stdout.trim()).toBe("tbench-effect-ok")

    const interruptProgram = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        runStreamingCommandEffect({
          bin: process.execPath,
          args: ["-e", "setInterval(() => {}, 1000)"],
          timeoutMs: 30_000
        })
      )
      yield* Effect.sleep(Duration.millis(40))
      yield* Fiber.interrupt(fiber)
    })
    await Effect.runPromise(interruptProgram)
  })
})
