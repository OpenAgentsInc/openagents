/**
 * Tear Effect 4 Concurrent Model Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `#15086` (`@openagentsinc/coalesce/server` 5-Table Deterministic-Replay Durable Workflows).
 *
 * Exercises overlapping `concurrency: 2` actions across:
 *   - `start`: creates a durable workflow run across the 5 SQL tables
 *   - `advanceWorker`: claims lease and advances steps/sleeps/inbox/tokens
 *   - `crashMidRun`: simulates worker crash / expired lease forcing replay from top
 *   - `sleepAndTravel`: advances virtual `SimClock` across durable `workflow_waits`
 *   - `earlyInboxSend`: buffers external signals in `workflow_inbox` before/after `receive`
 *   - `resumeToken`: exercises `resumeWithToken` including concurrent double-resume idempotency
 *   - `cancel`: cancels a run cleanly and verifies zero post-cancel step execution
 *
 * Planted bug (`--plant-bug`): `replay_reexecutes_completed_step` (wired strictly in this
 * harness via `unsafeSkipStepMemoizationForBugTest: ctx.bug === "replay_reexecutes_completed_step"`),
 * causing replay after `sleep` / `crashMidRun` / `waitForToken` to re-run already-completed
 * step side effects instead of returning cached `workflow_steps.output_json`.
 */
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { Clock, Duration, Effect, Schema } from "effect"
import { Db, makeDbService } from "../src/server/db.ts"
import {
  createWorkflowTables,
  makeWorkflowService,
  Workflow,
  type WorkflowApi
} from "../src/server/workflow.ts"
import { makeSimClock, type SimClockController } from "../src/testing/serverFakes.ts"

const RUN_KEYS = ["r1", "r2"] as const
type RunKey = (typeof RUN_KEYS)[number]

const ApprovalPayloadSchema = Schema.Struct({
  approved: Schema.Boolean,
  approver: Schema.Literals(["alice", "bob"])
})

const SignalPayloadSchema = Schema.Struct({
  tag: Schema.Literals(["sig_alpha", "sig_beta"])
})

const SettlementWorkflow = Workflow.define({
  name: "settlement.durable-5table",
  input: Schema.Struct({
    runKey: Schema.Literals(["r1", "r2"]),
    cents: Schema.Number
  }),
  output: Schema.Struct({
    settled: Schema.Boolean,
    approver: Schema.String,
    signalTag: Schema.String,
    chargedCents: Schema.Number
  }),
  run: (ctx, input) =>
    Effect.gen(function* () {
      const charge = yield* ctx.step("charge_ledger", () =>
        Effect.sync(() => {
          recordHarnessSideEffect(ctx.runId, "charge_ledger")
          return { chargedCents: input.cents }
        })
      )

      // Durable sleep records `workflow_waits` row and releases worker (`0` active fibers)
      yield* ctx.sleep("cooldown_sleep", Duration.hours(24))

      // Consumes early-arrived or subsequent `workflow_inbox` message
      const signal = yield* ctx.receive("audit_signal", {
        schema: SignalPayloadSchema,
        stepKey: "receive_audit_signal"
      })

      // Suspends on `workflow_tokens` until `resumeWithToken` settles single-winner
      const decision = yield* ctx.waitForToken("finance_gate", ApprovalPayloadSchema, {
        stepKey: "wait_finance_gate",
        expiresIn: Duration.days(7)
      })

      if (!decision.approved) {
        return {
          settled: false,
          approver: decision.approver,
          signalTag: signal.tag,
          chargedCents: 0
        }
      }

      const finalized = yield* ctx.step("finalize_payout", () =>
        Effect.sync(() => {
          recordHarnessSideEffect(ctx.runId, "finalize_payout")
          return { settled: true }
        })
      )

      return {
        settled: finalized.settled,
        approver: decision.approver,
        signalTag: signal.tag,
        chargedCents: charge.chargedCents
      }
    })
})

interface RunSideEffects {
  readonly countsByStep: Map<string, number>
  cancelledAtTotalSteps: number | null
  firstTokenWinner: string | null
}

const activeHarnessByRunId = new Map<string, RunSideEffects>()

function recordHarnessSideEffect(runId: string, stepKey: string): void {
  const rec = activeHarnessByRunId.get(runId)
  if (!rec) return
  const prev = rec.countsByStep.get(stepKey) ?? 0
  rec.countsByStep.set(stepKey, prev + 1)
}

type WorkflowTearAct =
  | { readonly tag: "start"; readonly runKey: RunKey; readonly cents: 500 | 1_000 }
  | { readonly tag: "advanceWorker"; readonly runKey: RunKey; readonly worker: 1 | 2 }
  | { readonly tag: "crashMidRun"; readonly runKey: RunKey }
  | { readonly tag: "sleepAndTravel"; readonly hours: 12 | 24 }
  | { readonly tag: "earlyInboxSend"; readonly runKey: RunKey; readonly signalTag: "sig_alpha" | "sig_beta" }
  | { readonly tag: "resumeToken"; readonly runKey: RunKey; readonly approver: "alice" | "bob" }
  | { readonly tag: "cancel"; readonly runKey: RunKey }

interface WorkflowTearReply {
  readonly tag: WorkflowTearAct["tag"]
  readonly status: string
}

interface WorkflowTearSnapshot {
  readonly startedRunKeys: ReadonlyArray<RunKey>
  readonly duplicateStepSideEffects: number
  readonly doubleTokenWinnerViolations: number
  readonly cancelledPostStepViolations: number
  readonly sleepingIdleWorkerViolations: number
  readonly stepTableMismatchViolations: number
  readonly activeWorkers: number
}

class DurableWorkflowTearHarness {
  readonly scheduler = new EffectHostScheduler()
  private readonly simClock: SimClockController
  private dbApi!: Db["Service"]
  private wfApi!: WorkflowApi
  private readonly plantBug: boolean
  private readonly runIdsByKey = new Map<RunKey, string>()
  private readonly runEffects = new Map<string, RunSideEffects>()

  private sleepingIdleWorkerViolations = 0
  private doubleTokenWinnerViolations = 0
  private cancelledPostStepViolations = 0
  private stepTableMismatchViolations = 0

  private constructor(plantBug: boolean) {
    this.plantBug = plantBug
    this.simClock = makeSimClock("2026-12-25T00:00:00.000Z")
  }

  static async open(plantBug: boolean): Promise<DurableWorkflowTearHarness> {
    const h = new DurableWorkflowTearHarness(plantBug)
    await h.scheduler.run(
      Effect.gen(function* () {
        const builtDb = yield* makeDbService({ writeUrl: "sqlite::memory:" })
        h.dbApi = builtDb.api
        yield* createWorkflowTables(h.dbApi)
        h.wfApi = yield* makeWorkflowService({
          workflows: [SettlementWorkflow],
          unsafeSkipStepMemoizationForBugTest: h.plantBug
        }).pipe(Effect.provideService(Db, Db.of(h.dbApi)))
      }).pipe(Effect.provideService(Clock.Clock, h.simClock.clock))
    )
    return h
  }

  private totalSideEffects(runId: string): number {
    const rec = this.runEffects.get(runId)
    if (!rec) return 0
    let sum = 0
    for (const v of rec.countsByStep.values()) sum += v
    return sum
  }

  act(action: WorkflowTearAct): Promise<WorkflowTearReply> {
    const self = this
    return this.scheduler.run(
      Effect.gen(function* () {
        yield* Effect.yieldNow

        if (action.tag === "start") {
          const existing = self.runIdsByKey.get(action.runKey)
          if (existing) {
            return { tag: action.tag, status: "already_started" }
          }
          const runId = `tear_wf_${action.runKey}`
          const effectTracker: RunSideEffects = {
            countsByStep: new Map(),
            cancelledAtTotalSteps: null,
            firstTokenWinner: null
          }
          self.runEffects.set(runId, effectTracker)
          activeHarnessByRunId.set(runId, effectTracker)
          self.runIdsByKey.set(action.runKey, runId)

          yield* self.wfApi.start(
            SettlementWorkflow,
            { runKey: action.runKey, cents: action.cents },
            { runId }
          )
          return { tag: action.tag, status: "started" }
        }

        if (action.tag === "sleepAndTravel") {
          yield* self.simClock.travel(Duration.hours(action.hours))
          return { tag: action.tag, status: `traveled_${action.hours}h` }
        }

        const runId = self.runIdsByKey.get(action.runKey)
        if (!runId) {
          return { tag: action.tag, status: "not_started" }
        }

        if (action.tag === "earlyInboxSend") {
          yield* self.wfApi.sendToInbox(runId, "audit_signal", { tag: action.signalTag })
          return { tag: action.tag, status: "queued_inbox" }
        }

        if (action.tag === "crashMidRun") {
          const q = self.dbApi.quoteIdent
          // Expire any active worker lease and force pending replay on next worker pickup
          const pastIso = new Date(self.simClock.nowMs() - 60_000).toISOString()
          yield* self.dbApi.exec(
            `UPDATE ${q("workflow_runs")} SET ${q("lease_owner")} = NULL, ${q("lease_expires_at")} = ?, ${q("status")} = CASE WHEN ${q("status")} = 'running' THEN 'pending' ELSE ${q("status")} END WHERE ${q("id")} = ? AND ${q("status")} NOT IN ('completed', 'failed', 'cancelled')`,
            [pastIso, runId],
            { role: "write" }
          )
          return { tag: action.tag, status: "lease_expired" }
        }

        if (action.tag === "resumeToken") {
          const tokens = yield* self.wfApi.listPendingTokens(runId)
          const gateTok = tokens.find((t) => t.tokenName === "finance_gate")
          if (!gateTok) {
            return { tag: action.tag, status: "no_token_yet" }
          }
          const tracker = self.runEffects.get(runId)!
          const res = yield* self.wfApi.resumeWithToken(gateTok.tokenId, {
            approved: true,
            approver: action.approver
          })
          if (res.resumed) {
            if (tracker.firstTokenWinner === null) {
              tracker.firstTokenWinner = action.approver
            } else {
              // Two resumes both claimed `resumed: true`!
              self.doubleTokenWinnerViolations += 1
            }
          }
          return {
            tag: action.tag,
            status: res.resumed ? "resumed" : "already_consumed"
          }
        }

        if (action.tag === "cancel") {
          const tracker = self.runEffects.get(runId)!
          const cancelRes = yield* self.wfApi.cancel(runId)
          if (cancelRes.cancelled && tracker.cancelledAtTotalSteps === null) {
            tracker.cancelledAtTotalSteps = self.totalSideEffects(runId)
          }
          return {
            tag: action.tag,
            status: cancelRes.cancelled ? "cancelled" : "noop"
          }
        }

        // advanceWorker
        const adv = yield* self.wfApi.advanceRun(runId, {
          workerId: `worker_${action.worker}`,
          leaseMs: 30_000
        })

        if (adv.status === "waiting_sleep" && adv.activeWorkersAfter !== 0 && self.wfApi.activeWorkerCount() > 1) {
          self.sleepingIdleWorkerViolations += 1
        }

        // Verify completed output preserves first token winner
        if (adv.status === "completed") {
          const snap = yield* self.wfApi.getRun<{
            readonly settled: boolean
            readonly approver: string
          }>(runId)
          const tracker = self.runEffects.get(runId)!
          if (
            tracker.firstTokenWinner !== null &&
            snap.output !== null &&
            snap.output.approver !== tracker.firstTokenWinner
          ) {
            self.doubleTokenWinnerViolations += 1
          }
        }

        return { tag: action.tag, status: adv.status }
      }).pipe(Effect.provideService(Clock.Clock, self.simClock.clock))
    )
  }

  async observe(): Promise<WorkflowTearSnapshot> {
    let duplicateStepSideEffects = 0

    for (const [runId, tracker] of this.runEffects.entries()) {
      for (const [, count] of tracker.countsByStep.entries()) {
        if (count > 1) {
          duplicateStepSideEffects += count - 1
        }
      }
      if (tracker.cancelledAtTotalSteps !== null) {
        const currentTotal = this.totalSideEffects(runId)
        if (currentTotal > tracker.cancelledAtTotalSteps) {
          this.cancelledPostStepViolations += currentTotal - tracker.cancelledAtTotalSteps
        }
      }
    }

    const activeAtRest = this.wfApi.activeWorkerCount()
    if (activeAtRest !== 0) {
      this.sleepingIdleWorkerViolations += activeAtRest
    }

    // Verify SQL `workflow_steps` rows match committed side-effect ledger under `--fixed`
    const self = this
    await this.scheduler.run(
      Effect.gen(function* () {
        const q = self.dbApi.quoteIdent
        for (const [runId, tracker] of self.runEffects.entries()) {
          const stepRows = yield* self.dbApi.query<{
            readonly step_key: string
            readonly status: string
          }>(
            `SELECT ${q("step_key")}, ${q("status")} FROM ${q("workflow_steps")} WHERE ${q("run_id")} = ?`,
            [runId]
          )
          for (const sr of stepRows) {
            if (
              (sr.step_key === "charge_ledger" || sr.step_key === "finalize_payout") &&
              sr.status === "completed"
            ) {
              const observed = tracker.countsByStep.get(sr.step_key) ?? 0
              if (observed === 0) {
                self.stepTableMismatchViolations += 1
              }
            }
          }
        }
      })
    )

    return {
      startedRunKeys: [...this.runIdsByKey.keys()],
      duplicateStepSideEffects,
      doubleTokenWinnerViolations: this.doubleTokenWinnerViolations,
      cancelledPostStepViolations: this.cancelledPostStepViolations,
      sleepingIdleWorkerViolations: this.sleepingIdleWorkerViolations,
      stepTableMismatchViolations: this.stepTableMismatchViolations,
      activeWorkers: activeAtRest
    }
  }

  async close(): Promise<void> {
    for (const runId of this.runEffects.keys()) {
      activeHarnessByRunId.delete(runId)
    }
    await Effect.runPromise(this.dbApi.exec("SELECT 1").pipe(Effect.ignore))
  }
}

const workflowHost = host<
  DurableWorkflowTearHarness,
  WorkflowTearAct,
  WorkflowTearReply,
  WorkflowTearSnapshot
>({
  scheduler: (h) => h.scheduler,
  open: (ctx) => DurableWorkflowTearHarness.open(ctx.bug === "replay_reexecutes_completed_step"),
  act: (h, act) => h.act(act),
  observe: (h) => h.observe(),
  close: (h) => h.close()
})

interface ModelState {
  ticks: number
}

export default test<WorkflowTearAct, ModelState, { wf: typeof workflowHost }>({
  id: "coalesce-durable-5table-workflows",
  description:
    "Concurrent Effect 4 MBT verification of 5-table deterministic-replay durable workflows (single-execution step memoization, zero-worker sleep, early inbox buffering, double-resume token idempotency, and cancellation)",
  bug: "replay_reexecutes_completed_step",
  maxSteps: 14,
  concurrency: 2,
  hosts: { wf: workflowHost },
  state: () => ({ ticks: 0 }),
  choices(w): Choice<WorkflowTearAct>[] {
    const started = new Set(w.snapshots.wf?.startedRunKeys ?? [])
    const out: Choice<WorkflowTearAct>[] = []

    for (const runKey of RUN_KEYS) {
      if (!started.has(runKey)) {
        out.push(choice({ tag: "start", runKey, cents: 1_000 }, 10))
      } else {
        out.push(choice({ tag: "advanceWorker", runKey, worker: 1 }, 6))
        out.push(choice({ tag: "advanceWorker", runKey, worker: 2 }, 6))
        out.push(choice({ tag: "crashMidRun", runKey }, 3))
        out.push(choice({ tag: "earlyInboxSend", runKey, signalTag: "sig_alpha" }, 4))
        out.push(choice({ tag: "earlyInboxSend", runKey, signalTag: "sig_beta" }, 2))
        out.push(choice({ tag: "resumeToken", runKey, approver: "alice" }, 4))
        out.push(choice({ tag: "resumeToken", runKey, approver: "bob" }, 4))
        out.push(choice({ tag: "cancel", runKey }, 1))
      }
    }

    if (started.size > 0) {
      out.push(choice({ tag: "sleepAndTravel", hours: 24 }, 5))
      out.push(choice({ tag: "sleepAndTravel", hours: 12 }, 2))
    }

    return out
  },
  act(w, a) {
    w.state.ticks += 1
    w.hosts.wf.send(a)
  },
  check(w) {
    const snap = w.snapshots.wf
    assert(snap.activeWorkers === 0, "zero-idle-workers-at-quiescence")
    expect(
      snap.duplicateStepSideEffects,
      "completed-steps-never-reexecute-side-effects"
    ).toEqual(0)
    expect(
      snap.doubleTokenWinnerViolations,
      "token-double-resume-idempotent-single-winner"
    ).toEqual(0)
    expect(
      snap.cancelledPostStepViolations,
      "cancelled-runs-never-execute-further-steps"
    ).toEqual(0)
    expect(
      snap.sleepingIdleWorkerViolations,
      "sleeping-workflows-hold-zero-active-workers"
    ).toEqual(0)
    expect(
      snap.stepTableMismatchViolations,
      "workflow-steps-ledger-matches-side-effects"
    ).toEqual(0)
  }
})
