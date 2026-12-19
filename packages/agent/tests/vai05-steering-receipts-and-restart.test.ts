import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  compilePsionicEngineLayer,
  EnginePermissionMode,
  ProviderRoundStreamEvent,
  SessionRunner,
  SteeringOutcome,
  TurnLoopService,
  type EngineChatMessage,
  type InferenceProviderRegistryShape
} from "../src/psionic-engine/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const runScopedTestClock = <A, E>(eff: Effect.Effect<A, E, Scope.Scope>): Promise<A> =>
  Effect.runPromise(Effect.scoped(eff).pipe(Effect.provide(TestClock.layer())))

describe("VAI-05 (#14925): Idempotent SteeringOutcome Receipts & Pre-Output Sampling Restart", () => {
  it("1. interrupts pre-output TTFT sampling, appends steer, resolves Delivered(round 1), and restarts same round without consuming maxRounds=1", () =>
    runScopedTestClock(
      Effect.gen(function* () {
        let providerAttempt = 0
        const observedAbortReasons: Array<unknown> = []
        const seenRequests: Array<ReadonlyArray<EngineChatMessage>> = []

        const provider: InferenceProviderRegistryShape = {
          streamRaw: () => Stream.empty,
          prewarmPrefix: () => Effect.void,
          abortPrewarm: () => Effect.void,
          streamRound: (req) => {
            providerAttempt += 1
            seenRequests.push([...(req.messages as ReadonlyArray<EngineChatMessage>)])
            if (providerAttempt === 1) {
              req.signal?.addEventListener("abort", () => {
                observedAbortReasons.push(req.signal?.reason)
              })
              // Emit only a Ping (no visible output), then stall waiting for TTFT
              return Stream.concat(
                Stream.make(ProviderRoundStreamEvent.cases.Ping.make({ timestampMs: 1 })),
                Stream.fromEffect(Effect.sleep(Duration.seconds(30)).pipe(Effect.as(
                  ProviderRoundStreamEvent.cases.Done.make({ text: "stale", toolCalls: [] })
                )))
              )
            }
            return Stream.fromIterable([
              ProviderRoundStreamEvent.cases.Delta.make({ text: "Restarted with steer!" }),
              ProviderRoundStreamEvent.cases.Done.make({
                text: "Restarted with steer!",
                toolCalls: []
              })
            ])
          }
        }

        const layer = compilePsionicEngineLayer({
          sessionId: "sess_vai05_restart",
          inferenceProvider: provider
        })

        const outcome = yield* Effect.gen(function* () {
          const turnLoop = yield* TurnLoopService
          const runner = yield* SessionRunner

          const turnFiber = yield* turnLoop
            .runTurn({
              sessionId: "sess_vai05_restart",
              turnNumber: 1,
              userPrompt: "Initial prompt",
              cwd: process.cwd(),
              baseUrl: "http://127.0.0.1:8093",
              model: "qwen4-local",
              maxRounds: 1,
              history: [],
              onHistoryCommitted: () => {},
              tools: []
            })
            .pipe(Effect.forkScoped)

          // Let attempt 1 enter pre-output wait
          yield* Effect.yieldNow
          yield* TestClock.adjust("5 millis")

          // Duplicate steer with identical id returns the exact same Deferred receipt!
          const receipt1 = yield* runner.steerPrompt(
            "sess_vai05_restart",
            "Actually use vitest!",
            { id: "steer_idemp_1" }
          )
          const receipt2 = yield* runner.steerPrompt(
            "sess_vai05_restart",
            "Actually use vitest!",
            { id: "steer_idemp_1" }
          )
          expect(receipt1.duplicate).toBe(false)
          expect(receipt2.duplicate).toBe(true)
          expect(receipt2.outcome).toBe(receipt1.outcome)

          const turnRes = yield* Fiber.join(turnFiber)
          const settled = yield* receipt1.awaitOutcome
          return { turnRes, settled }
        }).pipe(Effect.provide(layer))

        expect(providerAttempt).toBe(2)
        expect(observedAbortReasons).toEqual(["steer_pre_output_restart"])
        expect(outcome.turnRes.text).toBe("Restarted with steer!")
        expect(outcome.turnRes.roundsExecuted).toBe(1)
        expect(outcome.settled).toEqual(
          SteeringOutcome.cases.Delivered.make({ id: "steer_idemp_1", roundNumber: 1 })
        )
        // Steer prompt was injected ONCE (deduplicated) into attempt 2's messages!
        const userMsgsAttempt2 = (seenRequests[1] ?? []).filter(
          (m) => m.role === "user" && m.content === "Actually use vitest!"
        )
        expect(userMsgsAttempt2.length).toBe(1)
      })
    ))

  it("2. covers NotDelivered reasons: Finished (idle), Superseded, StopCondition (maxRounds), WaitingForApproval, and Aborted", () =>
    runScopedTestClock(
      Effect.gen(function* () {
        const approvalReached = yield* Deferred.make<void>()
        const approvalHold = yield* Deferred.make<void>()

        const gatedTool: WorkspaceTool = {
          name: "write_secret",
          description: "Requires approval",
          origin: "builtin",
          parameters: { type: "object", properties: {}, required: [] },
          readOnly: false,
          concurrencySafe: false,
          destructive: true,
          isEnabled: () => true,
          isReadOnly: () => false,
          isConcurrencySafe: () => false,
          isDestructive: () => true,
          summarizeArgs: () => "write_secret",
          executeRaw: () => Effect.succeed({ ok: true, preview: "ok", content: "ok" })
        }

        const provider: InferenceProviderRegistryShape = {
          streamRaw: () => Stream.empty,
          prewarmPrefix: () => Effect.void,
          abortPrewarm: () => Effect.void,
          streamRound: () =>
            Stream.fromIterable([
              ProviderRoundStreamEvent.cases.Delta.make({ text: "calling tool" }),
              ProviderRoundStreamEvent.cases.ToolCallReady.make({
                call: { id: "call_w1", name: "write_secret", arguments: "{}" }
              }),
              ProviderRoundStreamEvent.cases.Done.make({
                text: "calling tool",
                toolCalls: [{ id: "call_w1", name: "write_secret", arguments: "{}" }]
              })
            ])
        }

        const layer = compilePsionicEngineLayer({
          sessionId: "sess_vai05_reasons",
          initialPermissionMode: EnginePermissionMode.make("ask"),
          inferenceProvider: provider
        })

        yield* Effect.gen(function* () {
          const runner = yield* SessionRunner
          const turnLoop = yield* TurnLoopService

          // (a) Idle session -> NotDelivered("Finished") immediately
          const idleReceipt = yield* runner.steerPrompt("sess_vai05_reasons", "too early", {
            id: "s_idle"
          })
          expect(yield* idleReceipt.awaitOutcome).toEqual(
            SteeringOutcome.cases.NotDelivered.make({ id: "s_idle", reason: "Finished" })
          )

          // Start a maxRounds=1 turn that pauses inside requestApproval
          const turnFiber = yield* turnLoop
            .runTurn({
              sessionId: "sess_vai05_reasons",
              turnNumber: 1,
              userPrompt: "Run write_secret",
              cwd: process.cwd(),
              baseUrl: "http://127.0.0.1:8093",
              model: "qwen4-local",
              maxRounds: 1,
              history: [],
              onHistoryCommitted: () => {},
              tools: [gatedTool],
              requestApproval: () =>
                Deferred.succeed(approvalReached, undefined).pipe(
                  Effect.andThen(Deferred.await(approvalHold)),
                  Effect.as({ kind: "allow" as const })
                )
            })
            .pipe(Effect.forkScoped)

          yield* Deferred.await(approvalReached)

          // (b) rejectWhenWaitingForApproval: true -> NotDelivered("WaitingForApproval")
          const waitingReceipt = yield* runner.steerPrompt(
            "sess_vai05_reasons",
            "blocked by modal",
            { id: "s_waiting", rejectWhenWaitingForApproval: true }
          )
          expect(yield* waitingReceipt.awaitOutcome).toEqual(
            SteeringOutcome.cases.NotDelivered.make({
              id: "s_waiting",
              reason: "WaitingForApproval"
            })
          )

          // (c) supersedePending: true settles prior steer as "Superseded", and maxRounds=1 settles winner as "StopCondition"!
          const firstPending = yield* runner.steerPrompt("sess_vai05_reasons", "first steer", {
            id: "s_first"
          })
          const superseding = yield* runner.steerPrompt("sess_vai05_reasons", "second steer", {
            id: "s_second",
            supersedePending: true
          })
          expect(yield* firstPending.awaitOutcome).toEqual(
            SteeringOutcome.cases.NotDelivered.make({ id: "s_first", reason: "Superseded" })
          )

          // Unblock approval -> maxRounds=1 completes round 1 and exits with StopCondition!
          yield* Deferred.succeed(approvalHold, undefined)
          yield* Fiber.join(turnFiber)

          expect(yield* superseding.awaitOutcome).toEqual(
            SteeringOutcome.cases.NotDelivered.make({
              id: "s_second",
              reason: "StopCondition"
            })
          )

          // (d) Queued prompt settled as "Aborted" on runner.interrupt
          const q1 = yield* runner.queuePrompt("sess_vai05_reasons", "next turn msg", {
            id: "q_1"
          })
          const q1Dup = yield* runner.queuePrompt("sess_vai05_reasons", "next turn msg", {
            id: "q_1"
          })
          expect(q1Dup.duplicate).toBe(true)
          yield* runner.interrupt("sess_vai05_reasons", "user")
          expect(yield* q1.awaitOutcome).toEqual(
            SteeringOutcome.cases.NotDelivered.make({ id: "q_1", reason: "Aborted" })
          )
        }).pipe(Effect.provide(layer))
      })
    ))
})
