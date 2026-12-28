import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { Duration, Effect, Exit, Fiber, Ref } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  fetchPreviewWithTimeoutEffect,
  sleepPreviewEffect,
  startPreviewSsePingEffect
} from "../sandbox/preview-manager.ts"
import {
  fetchBridgeWithTimeoutEffect,
  runBridgeStreamLifecycleEffect,
  runPeriodicBridgeEffect
} from "../sandbox/bridge-state.ts"
import { runStartupRecoveryLoopEffect } from "../sandbox/bridge-turn-recovery.ts"
import {
  CloudSyncBridgeError,
  watchDesktopExecSubscriptionEffect
} from "../sandbox/cloud-sync-client.ts"
import {
  createJsonRpcLineTransport,
  killChildGracefullyEffect
} from "../sandbox/provider-drivers.ts"

describe("Sandbox & SandboxBridge fiber-native TestClock semantics (#14538)", () => {
  it("preview-manager sleepPreviewEffect and startPreviewSsePingEffect honor TestClock and Fiber.interrupt", async () => {
    const program = Effect.gen(function*() {
      const doneSleep = yield* Ref.make(false)
      const sleepFiber = yield* Effect.forkChild(
        sleepPreviewEffect(250).pipe(Effect.andThen(Ref.set(doneSleep, true)))
      )
      yield* Effect.yieldNow
      expect(yield* Ref.get(doneSleep)).toBe(false)
      yield* TestClock.adjust(Duration.millis(250))
      yield* Fiber.join(sleepFiber)
      expect(yield* Ref.get(doneSleep)).toBe(true)

      const pings = yield* Ref.make(0)
      const pingFiber = yield* Effect.forkChild(
        startPreviewSsePingEffect(() => {
          Effect.runSync(Ref.update(pings, (n) => n + 1))
          return true
        }, 15_000)
      )
      yield* Effect.yieldNow
      expect(yield* Ref.get(pings)).toBe(0)
      yield* TestClock.adjust(Duration.millis(15_000))
      expect(yield* Ref.get(pings)).toBe(1)
      yield* TestClock.adjust(Duration.millis(30_000))
      expect(yield* Ref.get(pings)).toBe(3)
      yield* Fiber.interrupt(pingFiber)
      yield* TestClock.adjust(Duration.millis(60_000))
      expect(yield* Ref.get(pings)).toBe(3)
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })

  it("fetchPreviewWithTimeoutEffect and fetchBridgeWithTimeoutEffect abort on TestClock timeout", async () => {
    const origFetch = globalThis.fetch
    const abortedSignals: Array<boolean> = []
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        sig?.addEventListener("abort", () => {
          abortedSignals.push(true)
          reject(new Error("aborted"))
        })
      })) as typeof fetch

    try {
      const program = Effect.gen(function*() {
        const previewFiber = yield* Effect.forkChild(
          fetchPreviewWithTimeoutEffect("http://127.0.0.1:9999/", { method: "GET" }, 500)
        )
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.millis(500))
        const previewExit = yield* Fiber.await(previewFiber)
        expect(Exit.isFailure(previewExit)).toBe(true)

        const bridgeFiber = yield* Effect.forkChild(
          fetchBridgeWithTimeoutEffect("http://127.0.0.1:9999/", { method: "POST" }, 1_000)
        )
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.millis(1_000))
        const bridgeExit = yield* Fiber.await(bridgeFiber)
        expect(Exit.isFailure(bridgeExit)).toBe(true)
      }).pipe(Effect.provide(TestClock.layer()))

      await Effect.runPromise(program)
      expect(abortedSignals).toEqual([true, true])
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it("runBridgeStreamLifecycleEffect emits periodic pings, triggers maxDuration rollover, and cancels on interrupt", async () => {
    const program = Effect.gen(function*() {
      let pings = 0
      let rolledOver = 0
      const fiber = yield* Effect.forkChild(
        runBridgeStreamLifecycleEffect({
          pingIntervalMs: 20_000,
          maxDurationMs: 55_000,
          onPing: () => {
            pings += 1
            return true
          },
          onMaxDuration: () => {
            rolledOver += 1
          }
        })
      )
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(40_000))
      expect(pings).toBe(2)
      expect(rolledOver).toBe(0)
      yield* TestClock.adjust(Duration.millis(20_000))
      yield* Fiber.join(fiber)
      expect(rolledOver).toBe(1)
      // Ping loop was canceled when maxDuration won the race
      yield* TestClock.adjust(Duration.millis(60_000))
      expect(pings).toBe(2)

      // Interrupt cancels both timers cleanly
      let ticks = 0
      const periodicFiber = yield* Effect.forkChild(
        runPeriodicBridgeEffect(
          10_000,
          Effect.sync(() => {
            ticks += 1
          })
        )
      )
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(25_000))
      expect(ticks).toBe(2)
      yield* Fiber.interrupt(periodicFiber)
      yield* TestClock.adjust(Duration.millis(60_000))
      expect(ticks).toBe(2)
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })

  it("runStartupRecoveryLoopEffect backs off exponentially and stops on shutdown or success", async () => {
    const program = Effect.gen(function*() {
      const attempts: Array<number> = []
      const fiber = yield* Effect.forkChild(
        runStartupRecoveryLoopEffect({
          initialDelayMs: 1_000,
          maxDelayMs: 4_000,
          maxAttempts: 5,
          isStopping: () => false,
          attempt: (n) =>
            Effect.sync(() => {
              attempts.push(n)
              return n >= 3 ? ("done" as const) : ("retry" as const)
            })
        })
      )
      yield* Effect.yieldNow
      expect(attempts).toEqual([])
      yield* TestClock.adjust(Duration.millis(1_000))
      expect(attempts).toEqual([1])
      yield* TestClock.adjust(Duration.millis(1_999))
      expect(attempts).toEqual([1])
      yield* TestClock.adjust(Duration.millis(1))
      expect(attempts).toEqual([1, 2])
      yield* TestClock.adjust(Duration.millis(4_000))
      yield* Fiber.join(fiber)
      expect(attempts).toEqual([1, 2, 3])

      // Stops immediately when isStopping() becomes true during sleep
      let stopping = false
      const stoppedAttempts: Array<number> = []
      const stopFiber = yield* Effect.forkChild(
        runStartupRecoveryLoopEffect({
          initialDelayMs: 1_000,
          maxAttempts: 5,
          isStopping: () => stopping,
          attempt: (n) =>
            Effect.sync(() => {
              stoppedAttempts.push(n)
              return "retry" as const
            })
        })
      )
      yield* Effect.yieldNow
      stopping = true
      yield* TestClock.adjust(Duration.millis(1_000))
      yield* Fiber.join(stopFiber)
      expect(stoppedAttempts).toEqual([])
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })

  it("watchDesktopExecSubscriptionEffect unsubscribes on timeout, interrupt, and terminal completion", async () => {
    const program = Effect.gen(function*() {
      // 1. Timeout path cleans up subscription
      let unsubTimeoutCalls = 0
      const timeoutFiber = yield* Effect.forkChild(
        watchDesktopExecSubscriptionEffect(
          {
            onUpdate: () => () => {
              unsubTimeoutCalls += 1
            }
          },
          "desktop:watchExec",
          "exec_timeout",
          5_000
        )
      )
      yield* Effect.yieldNow
      expect(unsubTimeoutCalls).toBe(0)
      yield* TestClock.adjust(Duration.millis(5_000))
      const timeoutExit = yield* Fiber.await(timeoutFiber)
      expect(Exit.isFailure(timeoutExit)).toBe(true)
      expect(unsubTimeoutCalls).toBe(1)

      // 2. Interrupt path cleans up subscription
      let unsubInterruptCalls = 0
      const intFiber = yield* Effect.forkChild(
        watchDesktopExecSubscriptionEffect(
          {
            onUpdate: () => () => {
              unsubInterruptCalls += 1
            }
          },
          "desktop:watchExec",
          "exec_int",
          30_000
        )
      )
      yield* Effect.yieldNow
      yield* Fiber.interrupt(intFiber)
      expect(unsubInterruptCalls).toBe(1)

      // 3. Terminal status wakes immediately and unsubscribes via Effuse watchQuery
      let unsubDoneCalls = 0
      const emitSnapRef: {
        fn: ((snap: {
          readonly type: "live_query.snapshot"
          readonly subscriptionId: string
          readonly query: string
          readonly version: number
          readonly digest: string
          readonly data: unknown
          readonly sentAtIso: string
        }) => void) | null
      } = { fn: null }
      const doneFiber = yield* Effect.forkChild(
        watchDesktopExecSubscriptionEffect(
          {
            watchQuery: <Data = unknown>(
              _q: string,
              _args: Readonly<Record<string, unknown>>,
              opts: {
                readonly onSnapshot: (snap: {
                  readonly type: "live_query.snapshot"
                  readonly subscriptionId: string
                  readonly query: string
                  readonly version: number
                  readonly digest: string
                  readonly data: Data
                  readonly sentAtIso: string
                }) => void
              }
            ) => {
              emitSnapRef.fn = opts.onSnapshot as typeof emitSnapRef.fn
              return () => {
                unsubDoneCalls += 1
              }
            }
          },
          "desktop:watchExec",
          "exec_done",
          30_000,
          "acct_fiber_test"
        )
      )
      yield* Effect.yieldNow
      emitSnapRef.fn?.({
        type: "live_query.snapshot",
        subscriptionId: "lq_1",
        query: "desktop:watchExec",
        version: 1,
        digest: "d1",
        data: { execId: "exec_done", status: "claimed" },
        sentAtIso: new Date(0).toISOString()
      })
      emitSnapRef.fn?.({
        type: "live_query.snapshot",
        subscriptionId: "lq_1",
        query: "desktop:watchExec",
        version: 2,
        digest: "d2",
        data: { execId: "exec_done", status: "completed", stdout: "ok" },
        sentAtIso: new Date(0).toISOString()
      })
      const doc = yield* Fiber.join(doneFiber)
      expect(doc.status).toBe("completed")
      expect(doc.stdout).toBe("ok")
      expect(unsubDoneCalls).toBe(1)
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
    expect(CloudSyncBridgeError).toBeDefined()
  })

  it("killChildGracefullyEffect escalates SIGINT -> SIGTERM -> SIGKILL under TestClock and short-circuits on close", async () => {
    const makeFakeChild = () => {
      const emitter = new EventEmitter()
      const signals: Array<string> = []
      const fake = Object.assign(emitter, {
        pid: 4242,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: (sig?: NodeJS.Signals | number) => {
          signals.push(String(sig ?? "SIGTERM"))
          return true
        }
      }) as unknown as ChildProcessWithoutNullStreams
      return { fake, signals }
    }

    const program = Effect.gen(function*() {
      // Full escalation when process ignores signals
      const { fake: stubborn, signals: stubbornSignals } = makeFakeChild()
      const f1 = yield* Effect.forkChild(
        killChildGracefullyEffect(stubborn, {
          termDelayMs: 250,
          killDelayMs: 1_500,
          postCloseDelayMs: 500
        })
      )
      yield* Effect.yieldNow
      expect(stubbornSignals).toEqual(["SIGINT"])
      yield* TestClock.adjust(Duration.millis(250))
      expect(stubbornSignals).toEqual(["SIGINT", "SIGTERM"])
      yield* TestClock.adjust(Duration.millis(1_250))
      expect(stubbornSignals).toEqual(["SIGINT", "SIGTERM", "SIGKILL"])
      yield* TestClock.adjust(Duration.millis(500))
      yield* Fiber.join(f1)

      // Immediate close short-circuits before SIGTERM
      const { fake: fast, signals: fastSignals } = makeFakeChild()
      const f2 = yield* Effect.forkChild(
        killChildGracefullyEffect(fast, {
          termDelayMs: 250,
          killDelayMs: 1_500,
          postCloseDelayMs: 500
        })
      )
      yield* Effect.yieldNow
      expect(fastSignals).toEqual(["SIGINT"])
      fast.emit("close", 0, null)
      yield* Fiber.join(f2)
      yield* TestClock.adjust(Duration.millis(2_000))
      expect(fastSignals).toEqual(["SIGINT"])
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })

  it("createJsonRpcLineTransport sendRequestEffect honors TestClock timeout and responds to matching id", async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const fakeChild = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr: new PassThrough(),
      killed: false,
      exitCode: null
    }) as unknown as ChildProcessWithoutNullStreams

    const transport = createJsonRpcLineTransport(fakeChild, () => {}, 2_000)

    const program = Effect.gen(function*() {
      // Response arrives before timeout
      const req1 = yield* Effect.forkChild(transport.sendRequestEffect("ping", { a: 1 }))
      yield* Effect.yieldNow
      stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { pong: true } })}\n`)
      const res1 = yield* Fiber.join(req1)
      expect(res1["result"]).toEqual({ pong: true })

      // Timeout expires deterministically via TestClock
      const req2 = yield* Effect.forkChild(transport.sendRequestEffect("slowMethod"))
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(2_000))
      const exit2 = yield* Fiber.await(req2)
      expect(Exit.isFailure(exit2)).toBe(true)
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })
})
