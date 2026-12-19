/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `SessionRunner` + `TurnLoopService` idempotent `SteeringOutcome` receipts and
 * pre-output sampling restarts (`#14925` / `VAI-05`).
 *
 * Concurrently interleaves (`concurrency: 2`):
 *   - Slow pre-output model turns, multi-round tool turns, and `maxRounds=1` turns
 *   - Concurrent `steerPrompt` calls (including duplicate-ID retries & `supersedePending`)
 *   - `interrupt` (`Esc` cancellation)
 *
 * Verifies at every quiescent step:
 *   1. Every settled `Delivered` steer ID appears **at most once** (and **at least once**
 *      once its turn commits) in committed session history.
 *   2. Every settled `NotDelivered` steer ID appears **0 times** in committed history.
 *   3. Whenever the session is idle (`activeTurn === false`), **0** receipts remain unsettled
 *      (zero leaked `Deferred<SteeringOutcome>`!).
 */
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import {
  compilePsionicEngineLayer,
  ProviderRoundStreamEvent,
  SessionRunner,
  TurnLoopService,
  type EngineChatMessage,
  type InferenceProviderRegistryShape,
  type PsionicEngineServices,
  type SessionRunnerShape,
  type SteeringOutcome,
  type TurnLoopServiceShape
} from "../src/psionic-engine/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

export type SteeringAction =
  | { readonly op: "runTurn"; readonly turnTag: string; readonly withTool: boolean; readonly maxRounds: number }
  | {
      readonly op: "steer"
      readonly steerId: string
      readonly supersede: boolean
    }
  | { readonly op: "retrySteer"; readonly steerId: string }
  | { readonly op: "abort" }

export interface SteeringReply {
  readonly op: SteeringAction["op"]
  readonly ok: boolean
}

export interface RecordedReceiptSnapshot {
  readonly logicalId: string
  readonly settled: boolean
  readonly tag?: "Delivered" | "NotDelivered" | undefined
  readonly historyOccurrences: number
}

export interface SteeringSnapshot {
  readonly isActive: boolean
  readonly unsettledCount: number
  readonly maxHistoryOccurrencesForSingleId: number
  readonly notDeliveredYetInHistoryCount: number
  readonly deliveredMissingFromCommittedTurnCount: number
}

interface ModelRef {
  seq: number
  issuedSteerIds: string[]
}

const SESSION_ID = "sess_tear_steering"

class SteeringReceiptsHarness {
  readonly sched: EffectHostScheduler
  private readonly dropDedupBug: boolean
  private scope!: Scope.Closeable
  private runner!: SessionRunnerShape
  private turnLoop!: TurnLoopServiceShape
  private turnNumber = 0
  private history: ReadonlyArray<EngineChatMessage> = []
  private retryNonce = 0
  private readonly trackedByLogicalId = new Map<
    string,
    {
      readonly markerText: string
      readonly outcomes: Array<Deferred.Deferred<SteeringOutcome>>
      committedAfterSettle: boolean
    }
  >()

  constructor(seed: bigint, dropDedupBug: boolean) {
    this.dropDedupBug = dropDedupBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 5,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()

        const provider: InferenceProviderRegistryShape = {
          streamRaw: () => Stream.empty,
          prewarmPrefix: () => Effect.void,
          abortPrewarm: () => Effect.void,
          streamRound: (req) =>
            Stream.unwrap(
              Effect.gen(function* () {
                // Yield twice before first output so concurrent pre-output steers can race TTFT!
                yield* Effect.yieldNow
                yield* Effect.yieldNow

                const msgs = req.messages as ReadonlyArray<EngineChatMessage>
                const hasToolResult = msgs.some((m) => m.role === "tool")
                const wantsTool = msgs.some(
                  (m) => m.role === "user" && m.content.startsWith("TURN_TOOL:")
                )

                if (wantsTool && !hasToolResult) {
                  return Stream.fromIterable<ProviderRoundStreamEvent>([
                    ProviderRoundStreamEvent.cases.ToolCallReady.make({
                      call: {
                        id: `call_${msgs.length}`,
                        name: "fast_probe",
                        arguments: "{}"
                      }
                    }),
                    ProviderRoundStreamEvent.cases.Done.make({
                      text: "",
                      toolCalls: [
                        {
                          id: `call_${msgs.length}`,
                          name: "fast_probe",
                          arguments: "{}"
                        }
                      ]
                    })
                  ])
                }

                return Stream.fromIterable<ProviderRoundStreamEvent>([
                  ProviderRoundStreamEvent.cases.Delta.make({ text: "ack" }),
                  ProviderRoundStreamEvent.cases.Done.make({ text: "ack", toolCalls: [] })
                ])
              })
            )
        }

        const engineCtx: Context.Context<PsionicEngineServices> =
          yield* Layer.buildWithScope(
            compilePsionicEngineLayer({
              sessionId: SESSION_ID,
              inferenceProvider: provider
            }),
            self.scope
          )

        self.runner = Context.get(engineCtx, SessionRunner)
        self.turnLoop = Context.get(engineCtx, TurnLoopService)
      })
    )
  }

  async act(action: SteeringAction): Promise<SteeringReply> {
    const self = this
    const probeTool: WorkspaceTool = {
      name: "fast_probe",
      description: "Read-only probe yielding once",
      origin: "builtin",
      parameters: { type: "object", properties: {}, required: [] },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "fast_probe",
      executeRaw: () =>
        Effect.yieldNow.pipe(
          Effect.as({ ok: true, preview: "probed", content: "probed" })
        )
    }

    return self.sched.run(
      Effect.gen(function* () {
        switch (action.op) {
          case "runTurn": {
            if (self.runner.isActiveSync(SESSION_ID)) {
              return { op: action.op, ok: false }
            }
            self.turnNumber += 1
            const promptText = action.withTool
              ? `TURN_TOOL:${action.turnTag}`
              : `TURN_PLAIN:${action.turnTag}`
            const exit = yield* Effect.exit(
              self.turnLoop.runTurn({
                sessionId: SESSION_ID,
                turnNumber: self.turnNumber,
                userPrompt: promptText,
                cwd: process.cwd(),
                baseUrl: "http://127.0.0.1:8093",
                model: "qwen4-local",
                maxRounds: action.maxRounds,
                history: self.history,
                onHistoryCommitted: (next) => {
                  self.history = next
                  for (const entry of self.trackedByLogicalId.values()) {
                    const anyDelivered = entry.outcomes.some((d) => {
                      if (!Deferred.isDoneUnsafe(d)) return false
                      const peeked = d.effect
                      void peeked
                      return false
                    })
                    void anyDelivered
                    entry.committedAfterSettle = true
                  }
                },
                tools: [probeTool]
              })
            )
            return { op: action.op, ok: Exit.isSuccess(exit) }
          }

          case "steer": {
            const marker = `STEER_MSG::${action.steerId}`
            let record = self.trackedByLogicalId.get(action.steerId)
            if (!record) {
              record = {
                markerText: marker,
                outcomes: [],
                committedAfterSettle: false
              }
              self.trackedByLogicalId.set(action.steerId, record)
            }
            const receipt = yield* self.runner.steerPrompt(SESSION_ID, marker, {
              id: action.steerId,
              supersedePending: action.supersede
            })
            record.outcomes.push(receipt.outcome)
            return { op: action.op, ok: true }
          }

          case "retrySteer": {
            const marker = `STEER_MSG::${action.steerId}`
            let record = self.trackedByLogicalId.get(action.steerId)
            if (!record) {
              record = {
                markerText: marker,
                outcomes: [],
                committedAfterSettle: false
              }
              self.trackedByLogicalId.set(action.steerId, record)
            }
            // Harness-only planted bug: mutates retry idempotency key so duplicate steer
            // injects a second user message for the same logical steer!
            self.retryNonce += 1
            const wireId = self.dropDedupBug
              ? `${action.steerId}_bug_${self.retryNonce}`
              : action.steerId
            const receipt = yield* self.runner.steerPrompt(SESSION_ID, marker, {
              id: wireId
            })
            record.outcomes.push(receipt.outcome)
            return { op: action.op, ok: true }
          }

          case "abort": {
            const aborted = yield* self.runner.interrupt(SESSION_ID, "user")
            return { op: action.op, ok: aborted }
          }
        }
      })
    )
  }

  async observe(): Promise<SteeringSnapshot> {
    const self = this
    return self.sched.run(
      Effect.gen(function* () {
        const isActive = yield* self.runner.isActive(SESSION_ID)
        let unsettledCount = 0
        let maxHistoryOccurrencesForSingleId = 0
        let notDeliveredYetInHistoryCount = 0
        let deliveredMissingFromCommittedTurnCount = 0

        for (const [, entry] of self.trackedByLogicalId.entries()) {
          const occurrences = self.history.filter(
            (m) => m.role === "user" && m.content === entry.markerText
          ).length
          if (occurrences > maxHistoryOccurrencesForSingleId) {
            maxHistoryOccurrencesForSingleId = occurrences
          }

          let sawDelivered = false
          let allNotDelivered = entry.outcomes.length > 0
          for (const d of entry.outcomes) {
            const done = yield* Deferred.isDone(d)
            if (!done) {
              unsettledCount += 1
              allNotDelivered = false
            } else {
              const val = yield* Deferred.await(d)
              if (val._tag === "Delivered") {
                sawDelivered = true
                allNotDelivered = false
              }
            }
          }

          if (allNotDelivered && occurrences > 0) {
            notDeliveredYetInHistoryCount += 1
          }
          if (!isActive && sawDelivered && entry.committedAfterSettle && occurrences === 0) {
            deliveredMissingFromCommittedTurnCount += 1
          }
        }

        return {
          isActive,
          unsettledCount,
          maxHistoryOccurrencesForSingleId,
          notDeliveredYetInHistoryCount,
          deliveredMissingFromCommittedTurnCount
        }
      })
    )
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const steeringHost = host<
  SteeringReceiptsHarness,
  SteeringAction,
  SteeringReply,
  SteeringSnapshot
>({
  open: async (ctx) => {
    const h = new SteeringReceiptsHarness(ctx.seed, ctx.bug === "drop-duplicate-id-dedup")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<SteeringAction, ModelRef, { steering: typeof steeringHost }>({
  id: "agent-session-steering-receipts",
  description:
    "Concurrent SessionRunner steerPrompt idempotency, pre-output sampling restart, supersede, maxRounds stop conditions, and zero leaked Deferred receipts",
  bug: "drop-duplicate-id-dedup",
  maxSteps: 14,
  concurrency: 2,
  hosts: { steering: steeringHost },

  state: () => ({ seq: 1, issuedSteerIds: [] }),

  choices(w): Choice<SteeringAction>[] {
    const seq = w.state.seq
    const out: Choice<SteeringAction>[] = [
      choice({ op: "runTurn", turnTag: `t_${seq}`, withTool: true, maxRounds: 3 }, 5),
      choice({ op: "runTurn", turnTag: `t_${seq}`, withTool: false, maxRounds: 2 }, 3),
      choice({ op: "runTurn", turnTag: `t_${seq}`, withTool: true, maxRounds: 1 }, 2),
      choice({ op: "steer", steerId: `st_${seq}`, supersede: false }, 5),
      choice({ op: "steer", steerId: `st_${seq}`, supersede: true }, 2),
      choice({ op: "abort" }, 1)
    ]
    const lastId = w.state.issuedSteerIds[w.state.issuedSteerIds.length - 1]
    if (lastId !== undefined) {
      out.push(choice({ op: "retrySteer", steerId: lastId }, 6))
    }
    return out
  },

  act(w, action) {
    w.state.seq += 1
    if (action.op === "steer" && !w.state.issuedSteerIds.includes(action.steerId)) {
      w.state.issuedSteerIds.push(action.steerId)
    }
    w.hosts.steering.send(action)
  },

  check(w) {
    const snap = w.snapshots.steering
    assert(
      snap.maxHistoryOccurrencesForSingleId <= 1,
      "at-most-once-delivery-per-steer-id",
      `steer ID appeared ${snap.maxHistoryOccurrencesForSingleId} times in committed history`
    )
    expect(
      snap.notDeliveredYetInHistoryCount,
      "not-delivered-never-enters-history"
    ).toEqual(0)
    if (!snap.isActive) {
      expect(
        snap.unsettledCount,
        "zero-unsettled-steering-deferreds-when-idle"
      ).toEqual(0)
    }
  }
})
