import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  compilePsionicEngineLayer,
  makeDeadlineTracker,
  ProviderRoundStreamEvent,
  PsionicProviderStreamError,
  PsionicStreamTimeoutError,
  resolveConfiguredToolBudgetMs,
  TurnLoopService,
  withProviderRoundTimeouts,
  type InferenceProviderRegistryShape
} from "../src/psionic-engine/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const delayedEvent = (
  delayMs: number,
  event: ProviderRoundStreamEvent
): Stream.Stream<ProviderRoundStreamEvent> =>
  Stream.fromEffect(Effect.sleep(Duration.millis(delayMs)).pipe(Effect.as(event)))

const runTestClock = <A, E>(eff: Effect.Effect<A, E, Scope.Scope>): Promise<A> =>
  Effect.runPromise(Effect.scoped(eff).pipe(Effect.provide(TestClock.layer())))

describe("VAI-02 (#14922): 6-Dimensional TurnTimeoutPolicy Stream Engine", () => {
  it("1. Ping and Phase keepalives NEVER reset firstOutputChunk or interOutputChunk", () =>
    runTestClock(
      Effect.gen(function* () {
      // Output chunk #1 at 10ms, then Ping every 30ms forever with interOutputChunk = 50ms:
      // Must fail at t = 60ms (10ms + 50ms), NOT stay alive from Ping events!
      const pingFlood = Stream.concat(
        delayedEvent(10, ProviderRoundStreamEvent.cases.Delta.make({ text: "hello" })),
        Stream.concat(
          delayedEvent(30, ProviderRoundStreamEvent.cases.Ping.make({ timestampMs: 40 })),
          Stream.concat(
            delayedEvent(
              15,
              ProviderRoundStreamEvent.cases.Phase.make({ phase: "heartbeat" })
            ),
            Stream.fromEffect(Effect.never)
          )
        )
      )

      const timed = withProviderRoundTimeouts(pingFlood, {
        round: 1,
        policy: { firstOutputChunk: "40 millis", interOutputChunk: "50 millis" }
      })

      const fiber = yield* Stream.runCollect(timed).pipe(Effect.exit, Effect.forkScoped)
      yield* TestClock.adjust("70 millis")
      const exit = yield* Fiber.join(fiber)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const failReason = exit.cause.reasons.find((r) => r._tag === "Fail")
        expect(failReason?._tag).toBe("Fail")
        if (failReason?._tag === "Fail") {
          expect(failReason.error).toBeInstanceOf(PsionicStreamTimeoutError)
          expect((failReason.error as PsionicStreamTimeoutError).dimension).toBe(
            "interOutputChunk"
          )
          expect((failReason.error as PsionicStreamTimeoutError).budgetMs).toBe(50)
        }
      }
      })
    ))

  it("2. firstOutputChunk trips when only Ping events arrive before TTFT deadline", () =>
    runTestClock(
      Effect.gen(function* () {
      const onlyPings = Stream.concat(
        delayedEvent(20, ProviderRoundStreamEvent.cases.Ping.make({ timestampMs: 20 })),
        Stream.concat(
          delayedEvent(20, ProviderRoundStreamEvent.cases.Ping.make({ timestampMs: 40 })),
          Stream.fromEffect(Effect.never)
        )
      )

      const timed = withProviderRoundTimeouts(onlyPings, {
        round: 1,
        policy: { firstOutputChunk: "50 millis", interOutputChunk: "200 millis" }
      })

      const fiber = yield* Stream.runCollect(timed).pipe(Effect.exit, Effect.forkScoped)
      yield* TestClock.adjust("55 millis")
      const exit = yield* Fiber.join(fiber)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const failReason = exit.cause.reasons.find((r) => r._tag === "Fail")
        if (failReason?._tag === "Fail") {
          expect((failReason.error as PsionicStreamTimeoutError).dimension).toBe(
            "firstOutputChunk"
          )
        }
      }
      })
    ))

  it(
    "3. interOutputChunk disarms during long local tool execution and re-arms only after next round's first output",
    () =>
      runTestClock(
        Effect.gen(function* () {
        let roundCalls = 0
        const fakeProvider: InferenceProviderRegistryShape = {
          streamRaw: () => Stream.empty,
          streamRound: () => {
            roundCalls += 1
            if (roundCalls === 1) {
              return Stream.concat(
                delayedEvent(
                  10,
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({
                    call: { id: "call_slow_1", name: "slow_bash", arguments: "{}" }
                  })
                ),
                delayedEvent(
                  10,
                  ProviderRoundStreamEvent.cases.Done.make({
                    text: "",
                    toolCalls: [{ id: "call_slow_1", name: "slow_bash", arguments: "{}" }]
                  })
                )
              )
            }
            // Round 2 waits 80ms before first output (legal under firstOutputChunk=120ms!),
            // then emits Done within 20ms (< interOutputChunk=40ms).
            return Stream.concat(
              delayedEvent(80, ProviderRoundStreamEvent.cases.Delta.make({ text: "All done!" })),
              delayedEvent(
                20,
                ProviderRoundStreamEvent.cases.Done.make({ text: "All done!", toolCalls: [] })
              )
            )
          },
          prewarmPrefix: () => Effect.void,
          abortPrewarm: () => Effect.void
        }

        // Local tool runs for 300ms — 7.5x longer than interOutputChunk (40ms)!
        const slowBashTool: WorkspaceTool = {
          name: "slow_bash",
          description: "Runs a 300ms local build",
          origin: "builtin",
          parameters: { type: "object", properties: {}, required: [] },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          isEnabled: () => true,
          isReadOnly: () => true,
          isConcurrencySafe: () => true,
          isDestructive: () => false,
          summarizeArgs: () => "slow_bash",
          executeRaw: () =>
            Effect.sleep("300 millis").pipe(
              Effect.as({
                ok: true,
                preview: "built in 300ms",
                content: "BUILD SUCCESS"
              })
            )
        }

        const layer = compilePsionicEngineLayer({
          sessionId: "sess_vai02_disarm",
          inferenceProvider: fakeProvider
        })

        const runFiber = yield* Effect.gen(function* () {
          const turnLoop = yield* TurnLoopService
          return yield* turnLoop.runTurn({
            sessionId: "sess_vai02_disarm",
            turnNumber: 1,
            userPrompt: "Build project",
            cwd: process.cwd(),
            baseUrl: "http://127.0.0.1:8093",
            model: "qwen4-local",
            history: [],
            onHistoryCommitted: () => {},
            tools: [slowBashTool],
            timeout: {
              firstOutputChunk: "120 millis",
              interOutputChunk: "40 millis",
              perTool: { slow_bash: "500 millis" }
            }
          })
        }).pipe(Effect.provide(layer), Effect.forkScoped)

        for (let step = 0; step < 12; step += 1) {
          yield* TestClock.adjust("50 millis")
          yield* Effect.yieldNow
        }

        const result = yield* Fiber.join(runFiber)
        expect(result.text).toBe("All done!")
        expect(result.roundsExecuted).toBe(2)
        expect(result.toolsExecuted).toBe(1)
        })
      )
  )

  it("4. step budget stays cumulative across retryable provider stream retries", () =>
    runTestClock(
      Effect.gen(function* () {
      let attempts = 0
      const retryingProvider: InferenceProviderRegistryShape = {
        streamRaw: () => Stream.empty,
        streamRound: () => {
          attempts += 1
          if (attempts === 1) {
            // Attempt 1 consumes 60ms of the 100ms step budget, then fails retryably
            return Stream.fromEffect(
              Effect.sleep("60 millis").pipe(
                Effect.andThen(
                  Effect.fail(
                    new PsionicProviderStreamError({
                      provider: "test",
                      retryable: true,
                      message: "transient socket reset"
                    })
                  )
                )
              )
            )
          }
          // Attempt 2 tries to sleep 60ms — total for round 1 would be 120ms > step=100ms!
          return delayedEvent(
            60,
            ProviderRoundStreamEvent.cases.Done.make({ text: "late", toolCalls: [] })
          )
        },
        prewarmPrefix: () => Effect.void,
        abortPrewarm: () => Effect.void
      }

      const layer = compilePsionicEngineLayer({
        sessionId: "sess_vai02_step_cum",
        inferenceProvider: retryingProvider
      })

      const runFiber = yield* Effect.gen(function* () {
        const turnLoop = yield* TurnLoopService
        return yield* turnLoop.runTurn({
          sessionId: "sess_vai02_step_cum",
          turnNumber: 1,
          userPrompt: "Test cumulative step timeout",
          cwd: process.cwd(),
          baseUrl: "http://127.0.0.1:8093",
          model: "qwen4-local",
          history: [],
          onHistoryCommitted: () => {},
          tools: [],
          timeout: { step: "100 millis" }
        })
      }).pipe(Effect.provide(layer), Effect.exit, Effect.forkScoped)

      yield* TestClock.adjust("65 millis")
      yield* Effect.yieldNow
      yield* TestClock.adjust("45 millis")
      const exit = yield* Fiber.join(runFiber)

      expect(attempts).toBe(2)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const failReason = exit.cause.reasons.find((r) => r._tag === "Fail")
        if (failReason?._tag === "Fail") {
          expect(failReason.error).toBeInstanceOf(PsionicStreamTimeoutError)
          expect((failReason.error as PsionicStreamTimeoutError).dimension).toBe("step")
          expect((failReason.error as PsionicStreamTimeoutError).budgetMs).toBe(100)
        }
      }
      })
    ))

  it("5. perTool overrides default tool budget and guards Object.prototype keys via Object.hasOwn", () => {
    const policy = {
      tool: "15 seconds",
      perTool: {
        bash: "120 seconds"
      }
    } as const
    expect(resolveConfiguredToolBudgetMs(policy, "bash")).toBe(120_000)
    expect(resolveConfiguredToolBudgetMs(policy, "read")).toBe(15_000)
    // Prototype-pollution safety: "toString" / "constructor" must fall back to default `tool`, never crash!
    expect(resolveConfiguredToolBudgetMs(policy, "toString")).toBe(15_000)
    expect(resolveConfiguredToolBudgetMs(policy, "constructor")).toBe(15_000)
  })

  propTest(
    "DeadlineTracker remainingMs decreases monotonically with Clock advances",
    property(
      gen.int({ min: 10, max: 500 }),
      gen.array(gen.int({ min: 1, max: 100 }), { minLength: 1, maxLength: 6 }),
      async (budgetMs, steps) => {
        const samples = await Effect.runPromise(
          Effect.gen(function* () {
            const tracker = yield* makeDeadlineTracker("total", Duration.millis(budgetMs))
            const observed: Array<number> = []
            if (!tracker) return observed
            observed.push(yield* tracker.remainingMs)
            for (const delta of steps) {
              yield* TestClock.adjust(Duration.millis(delta))
              observed.push(yield* tracker.remainingMs)
            }
            return observed
          }).pipe(Effect.provide(TestClock.layer()))
        )

        for (let i = 1; i < samples.length; i += 1) {
          expect(samples[i]!).toBeLessThanOrEqual(samples[i - 1]!)
          expect(samples[i]!).toBeGreaterThanOrEqual(0)
        }
      }
    )
  )
})
