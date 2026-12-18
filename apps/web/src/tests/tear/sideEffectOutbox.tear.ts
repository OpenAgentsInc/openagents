/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `apps/web` `executeWithSideEffectOutbox` + `SessionEventStore.makeMemoryEffect()`.
 *
 * Proves that durable `side_effect_intent` + `side_effect_receipt` reconciliation guarantees
 * committed external side effects execute at most once and duplicate dispatches fail closed
 * with `SideEffectBlockedError` (HTTP 409).
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  loadAllConversationEvents,
  SessionEventStore,
  type SessionEventStoreApi
} from "../../server/SessionEventStore.ts"
import { executeWithSideEffectOutbox } from "../../server/SideEffectOutbox.ts"

const TOOL_KEYS = ["tc_push", "tc_pr", "tc_deploy"] as const
type ToolKey = (typeof TOOL_KEYS)[number]

export type OutboxAction =
  | { readonly op: "dispatch"; readonly toolCallId: ToolKey; readonly shouldFail: boolean; readonly verifiedRetry: boolean }

export interface OutboxReply {
  readonly toolCallId: ToolKey
  readonly outcome: "committed" | "failed" | "blocked_409"
}

export interface OutboxSnapshot {
  readonly committedExecutionsByKey: Readonly<Record<string, number>>
  readonly blockedCount: number
  readonly totalEventsPersisted: number
}

interface OutboxRef {
  seq: number
}

class SideEffectOutboxHarness {
  readonly sched: EffectHostScheduler
  private readonly skipOutboxCheck: boolean
  private store!: SessionEventStoreApi
  private readonly committedExecs: Record<string, number> = {}
  private blockedCount = 0
  private totalEventsPersisted = 0

  constructor(seed: bigint, skipOutboxCheck: boolean) {
    this.skipOutboxCheck = skipOutboxCheck
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_750_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.store = yield* SessionEventStore.makeMemoryEffect()
      })
    )
  }

  async act(action: OutboxAction): Promise<OutboxReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `outbox:${action.toolCallId}`,
        Effect.gen(function* () {
          if (self.skipOutboxCheck) {
            if (!action.shouldFail) {
              self.committedExecs[action.toolCallId] =
                (self.committedExecs[action.toolCallId] ?? 0) + 1
              return { toolCallId: action.toolCallId, outcome: "committed" as const }
            }
            return { toolCallId: action.toolCallId, outcome: "failed" as const }
          }

          const exit = yield* Effect.exit(
            executeWithSideEffectOutbox(self.store, {
              ctx: {
                accountId: "acct_tear",
                conversationId: "conv_tear",
                turnId: "turn_1",
                toolCallId: action.toolCallId,
                verifiedRetry: action.verifiedRetry
              },
              target: "github",
              toolName: "github_create_pr",
              args: { key: action.toolCallId },
              execute: () =>
                action.shouldFail
                  ? Effect.fail(new Error("upstream_502"))
                  : Effect.sync(() => {
                      self.committedExecs[action.toolCallId] =
                        (self.committedExecs[action.toolCallId] ?? 0) + 1
                      return { externalId: `ext_${action.toolCallId}` }
                    })
            })
          )
          const allEvents = yield* loadAllConversationEvents(self.store, "acct_tear", "conv_tear")
          self.totalEventsPersisted = allEvents.length

          if (Exit.isSuccess(exit)) {
            return { toolCallId: action.toolCallId, outcome: "committed" as const }
          }
          const causeStr = String(exit.cause)
          if (causeStr.includes("SideEffectBlockedError")) {
            self.blockedCount += 1
            return { toolCallId: action.toolCallId, outcome: "blocked_409" as const }
          }
          return { toolCallId: action.toolCallId, outcome: "failed" as const }
        })
      )
    )
  }

  observe(): OutboxSnapshot {
    return {
      committedExecutionsByKey: { ...this.committedExecs },
      blockedCount: this.blockedCount,
      totalEventsPersisted: this.totalEventsPersisted
    }
  }
}

const outboxHost = host<SideEffectOutboxHarness, OutboxAction, OutboxReply, OutboxSnapshot>({
  open: async (ctx) => {
    const h = new SideEffectOutboxHarness(ctx.seed, ctx.bug === "skip-intent-check")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<OutboxAction, OutboxRef, { outbox: typeof outboxHost }>({
  id: "web-side-effect-outbox",
  description:
    "SideEffectOutbox durable intent/receipt deduplication guaranteeing at-most-once committed side effects",
  bug: "skip-intent-check",
  maxSteps: 12,
  hosts: { outbox: outboxHost },

  state: () => ({ seq: 1 }),

  choices(): Choice<OutboxAction>[] {
    return [
      choice({ op: "dispatch", toolCallId: "tc_push", shouldFail: false, verifiedRetry: false }, 4),
      choice({ op: "dispatch", toolCallId: "tc_push", shouldFail: false, verifiedRetry: true }, 2),
      choice({ op: "dispatch", toolCallId: "tc_pr", shouldFail: true, verifiedRetry: false }, 2),
      choice({ op: "dispatch", toolCallId: "tc_pr", shouldFail: false, verifiedRetry: true }, 3),
      choice({ op: "dispatch", toolCallId: "tc_deploy", shouldFail: false, verifiedRetry: false }, 3)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.outbox.send(action)
  },

  check(w) {
    const snap = w.snapshots.outbox
    for (const [key, count] of Object.entries(snap.committedExecutionsByKey)) {
      assert(
        count <= 1,
        "at-most-once-committed-side-effect",
        `side effect ${key} committed ${count} times`
      )
    }
    const totalCommitted = Object.values(snap.committedExecutionsByKey).reduce((a, b) => a + b, 0)
    if (totalCommitted > 0) {
      expect(snap.totalEventsPersisted >= totalCommitted * 2, "intent-and-receipt-persisted").toEqual(true)
    }
  }
})
