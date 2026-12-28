/**
 * Tear Effect 4 DST Model Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/agent` `RunBudgetLedger` (`Wave DD-1` / `IC-1`).
 *
 * Drives 16 concurrent simulated subagents (`w0..w15`) racing on a `$500`
 * (`500_000_000 usd_micros`) cap with overlapping reserve/settle/release/expire rounds,
 * proving:
 *   1. 0 overspend (`spentUsdMicros + reservedUsdMicros <= capUsdMicros`)
 *   2. Exact integer `usd_micros` conservation (`spent + reserved + remaining === cap`)
 *   3. Exact `70%` / `85%` / `100%` band transitions and `max-speed -> frugal` swap at `>= 85%`
 *   4. Wall-clock expiry refunds unused lease microdollars
 *   5. 0 leaked timers (`activeTimerCount === 0` after teardown/settlement)
 */
import * as Effect from "effect/Effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  RunBudgetLedger,
  USD_MICROS_PER_DOLLAR,
  type RunBudgetStatus
} from "../src/harness/runBudgetLedger.ts"

const RUN_ID = "epic-500-dst"
const CAP_USD_MICROS = 500 * USD_MICROS_PER_DOLLAR // $500.00 exact
const WORKER_IDS = Array.from({ length: 16 }, (_, i) => `w${i}`) as ReadonlyArray<string>

export type BudgetAction =
  | {
      readonly op: "burst16"
      readonly estimateUsdMicros: number
      readonly settleRatioBps: number
      readonly wallMs: number
    }
  | {
      readonly op: "reserve"
      readonly workerIdx: number
      readonly estimateUsdMicros: number
      readonly wallMs: number
    }
  | {
      readonly op: "settleOldest"
      readonly settleRatioBps: number
    }
  | {
      readonly op: "releaseOldest"
    }
  | {
      readonly op: "advanceClock"
      readonly deltaMs: number
    }

export interface BudgetReply {
  readonly op: BudgetAction["op"]
  readonly ok: boolean
  readonly grantedCount?: number | undefined
  readonly rejectedCount?: number | undefined
  readonly settledUsdMicros?: number | undefined
}

export interface BudgetSnapshot {
  readonly status: RunBudgetStatus
  readonly activeTimerCount: number
  readonly maxObservedUsedUsdMicros: number
  readonly conservationViolations: number
  readonly bandErrors: number
  readonly autoConserveViolations: number
  readonly totalSettledFromHarness: number
}

interface BudgetTestState {
  activeLeaseCountHint: number
  seq: number
}

class RunBudgetLedgerHarness {
  readonly sched: EffectHostScheduler
  private readonly buggyRace: boolean
  private readonly ledger: RunBudgetLedger
  private clockMs = 1_700_000_000_000
  private readonly openLeaseIds: Array<string> = []
  private maxObservedUsedUsdMicros = 0
  private conservationViolations = 0
  private bandErrors = 0
  private autoConserveViolations = 0
  private totalSettledFromHarness = 0
  // Harness-only shadow counter used ONLY when `ctx.bug === "unserialized-reserve-race"`
  private buggyRemaining = CAP_USD_MICROS
  private buggyReserved = 0
  private buggySpent = 0

  constructor(seed: bigint, buggyRace: boolean) {
    this.buggyRace = buggyRace
    this.ledger = new RunBudgetLedger({ now: () => this.clockMs })
    this.ledger.createRun({
      runId: RUN_ID,
      capUsdMicros: CAP_USD_MICROS,
      initialProfile: "max-speed",
      defaultMaxWallMs: 30_000
    })
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 3,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: this.clockMs
      }
    })
  }

  private auditStatus(st: RunBudgetStatus): void {
    const used = st.spentUsdMicros + st.reservedUsdMicros
    if (used > this.maxObservedUsedUsdMicros) {
      this.maxObservedUsedUsdMicros = used
    }
    if (!st.conservationOk || used > st.capUsdMicros) {
      this.conservationViolations += 1
    }
    const expectedBand =
      used >= st.capUsdMicros
        ? "HARD_100_STOP"
        : st.utilizationBps >= 8_500
          ? "SOFT_85_CONSERVE"
          : st.utilizationBps >= 7_000
            ? "SOFT_70_WARN"
            : "OK"
    if (st.band !== expectedBand) {
      this.bandErrors += 1
    }
    if (
      st.configuredProfile === "max-speed" &&
      (st.band === "SOFT_85_CONSERVE" || st.band === "HARD_100_STOP") &&
      st.effectiveProfile !== "frugal"
    ) {
      this.autoConserveViolations += 1
    }
  }

  async act(action: BudgetAction): Promise<BudgetReply> {
    const self = this
    switch (action.op) {
      case "burst16": {
        // 16 concurrent simulated subagents racing on the shared $500 cap.
        return self.sched.run(
          labelTask(
            `budget:burst16:${action.estimateUsdMicros}`,
            Effect.gen(function* () {
              let granted = 0
              let rejected = 0
              let settledTotal = 0

              const workers = WORKER_IDS.map((workerId) =>
                Effect.gen(function* () {
                  if (self.buggyRace) {
                    // Harness-only planted bug: check-then-yield-then-act race without mutex!
                    const seenRemaining = self.buggyRemaining
                    yield* Effect.yieldNow
                    if (seenRemaining >= action.estimateUsdMicros) {
                      self.buggyRemaining -= action.estimateUsdMicros
                      self.buggyReserved += action.estimateUsdMicros
                      granted += 1
                      const used = self.buggySpent + self.buggyReserved
                      if (used > self.maxObservedUsedUsdMicros) {
                        self.maxObservedUsedUsdMicros = used
                      }
                      if (used > CAP_USD_MICROS || self.buggyRemaining < 0) {
                        self.conservationViolations += 1
                      }
                      yield* Effect.yieldNow
                      const actual = Math.floor(
                        (action.estimateUsdMicros * action.settleRatioBps) / 10_000
                      )
                      self.buggyReserved -= action.estimateUsdMicros
                      self.buggyRemaining += action.estimateUsdMicros - actual
                      self.buggySpent += actual
                      settledTotal += actual
                      self.totalSettledFromHarness += actual
                    } else {
                      rejected += 1
                    }
                    return
                  }

                  yield* Effect.yieldNow
                  const resOpt = yield* self.ledger
                    .reserveEffect(RUN_ID, workerId, action.estimateUsdMicros, {
                      maxWallMs: action.wallMs,
                      nowMs: self.clockMs
                    })
                    .pipe(Effect.option)

                  if (resOpt._tag === "None") {
                    rejected += 1
                    return
                  }
                  granted += 1
                  self.auditStatus(resOpt.value.status)

                  yield* Effect.yieldNow
                  const actual = Math.floor(
                    (action.estimateUsdMicros * action.settleRatioBps) / 10_000
                  )
                  const settled = yield* self.ledger.settleEffect(
                    resOpt.value.lease.leaseId,
                    actual,
                    { nowMs: self.clockMs, model: "google/gemini-4-neon" }
                  )
                  settledTotal += settled.lease.settledUsdMicros
                  self.totalSettledFromHarness += settled.lease.settledUsdMicros
                  self.auditStatus(settled.status)
                })
              )

              yield* Effect.all(workers, { concurrency: "unbounded" })
              return {
                op: "burst16" as const,
                ok: true,
                grantedCount: granted,
                rejectedCount: rejected,
                settledUsdMicros: settledTotal
              }
            })
          )
        )
      }

      case "reserve": {
        const workerId = WORKER_IDS[action.workerIdx % WORKER_IDS.length]!
        return self.sched.run(
          labelTask(
            `budget:reserve:${workerId}`,
            Effect.gen(function* () {
              const resOpt = yield* self.ledger
                .reserveEffect(RUN_ID, workerId, action.estimateUsdMicros, {
                  maxWallMs: action.wallMs,
                  nowMs: self.clockMs
                })
                .pipe(Effect.option)
              if (resOpt._tag === "None") {
                return { op: "reserve" as const, ok: false, rejectedCount: 1 }
              }
              self.openLeaseIds.push(resOpt.value.lease.leaseId)
              self.auditStatus(resOpt.value.status)
              return { op: "reserve" as const, ok: true, grantedCount: 1 }
            })
          )
        )
      }

      case "settleOldest": {
        return self.sched.run(
          labelTask(
            "budget:settleOldest",
            Effect.gen(function* () {
              const lid = self.openLeaseIds.shift()
              if (!lid) {
                return { op: "settleOldest" as const, ok: false }
              }
              const lease = self.ledger.listLeases(RUN_ID).find((l) => l.leaseId === lid)
              if (!lease || lease.status !== "active") {
                return { op: "settleOldest" as const, ok: false }
              }
              const actual = Math.floor((lease.reservedUsdMicros * action.settleRatioBps) / 10_000)
              const settled = yield* self.ledger.settleEffect(lid, actual, {
                nowMs: self.clockMs,
                model: "google/gemini-4-carbon"
              })
              self.totalSettledFromHarness += settled.lease.settledUsdMicros
              self.auditStatus(settled.status)
              return {
                op: "settleOldest" as const,
                ok: true,
                settledUsdMicros: settled.lease.settledUsdMicros
              }
            })
          )
        )
      }

      case "releaseOldest": {
        return self.sched.run(
          labelTask(
            "budget:releaseOldest",
            Effect.gen(function* () {
              const lid = self.openLeaseIds.shift()
              if (!lid) {
                return { op: "releaseOldest" as const, ok: false }
              }
              const released = yield* self.ledger.releaseEffect(lid, self.clockMs)
              self.auditStatus(released.status)
              return { op: "releaseOldest" as const, ok: true }
            })
          )
        )
      }

      case "advanceClock": {
        return self.sched.run(
          labelTask(
            `budget:clock:${action.deltaMs}`,
            Effect.gen(function* () {
              self.clockMs += action.deltaMs
              const st = yield* self.ledger.statusEffect(RUN_ID, self.clockMs)
              self.auditStatus(st)
              // Prune expired IDs from openLeaseIds
              const activeSet = new Set(
                self.ledger
                  .listLeases(RUN_ID)
                  .filter((l) => l.status === "active")
                  .map((l) => l.leaseId)
              )
              for (let i = self.openLeaseIds.length - 1; i >= 0; i -= 1) {
                if (!activeSet.has(self.openLeaseIds[i]!)) {
                  self.openLeaseIds.splice(i, 1)
                }
              }
              return { op: "advanceClock" as const, ok: true }
            })
          )
        )
      }
    }
  }

  observe(): BudgetSnapshot {
    const status = this.ledger.status(RUN_ID, this.clockMs)
    return {
      status,
      activeTimerCount: this.ledger.activeTimerCount,
      maxObservedUsedUsdMicros: this.maxObservedUsedUsdMicros,
      conservationViolations: this.conservationViolations,
      bandErrors: this.bandErrors,
      autoConserveViolations: this.autoConserveViolations,
      totalSettledFromHarness: this.totalSettledFromHarness
    }
  }

  close(): void {
    this.ledger.dispose()
  }
}

const budgetHost = host<RunBudgetLedgerHarness, BudgetAction, BudgetReply, BudgetSnapshot>({
  open: (ctx) => new RunBudgetLedgerHarness(ctx.seed, ctx.bug === "unserialized-reserve-race"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
  scheduler: (app) => app.sched
})

export default test<BudgetAction, BudgetTestState, { ledger: typeof budgetHost }>({
  id: "agent-run-budget-ledger-dst",
  description:
    "16 concurrent subagents racing on a $500 RunBudgetLedger cap: 0 overspend, exact usd_micros conservation, 70%/85%/100% bands, max-speed->frugal swap, and 0 leaked timers",
  bug: "unserialized-reserve-race",
  maxSteps: 14,
  concurrency: 3,
  hosts: { ledger: budgetHost },

  state: () => ({ activeLeaseCountHint: 0, seq: 1 }),

  choices(): Choice<BudgetAction>[] {
    return [
      choice(
        {
          op: "burst16",
          estimateUsdMicros: 45 * USD_MICROS_PER_DOLLAR,
          settleRatioBps: 7_500,
          wallMs: 20_000
        },
        4
      ),
      choice(
        {
          op: "burst16",
          estimateUsdMicros: 25 * USD_MICROS_PER_DOLLAR,
          settleRatioBps: 9_000,
          wallMs: 15_000
        },
        3
      ),
      choice(
        {
          op: "reserve",
          workerIdx: 3,
          estimateUsdMicros: 60 * USD_MICROS_PER_DOLLAR,
          wallMs: 10_000
        },
        2
      ),
      choice(
        {
          op: "reserve",
          workerIdx: 11,
          estimateUsdMicros: 35 * USD_MICROS_PER_DOLLAR,
          wallMs: 5_000
        },
        2
      ),
      choice({ op: "settleOldest", settleRatioBps: 5_000 }, 2),
      choice({ op: "releaseOldest" }, 1),
      choice({ op: "advanceClock", deltaMs: 12_000 }, 2)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.ledger.send(action)
  },

  check(w) {
    const snap = w.snapshots.ledger
    const st = snap.status
    assert(
      snap.maxObservedUsedUsdMicros <= CAP_USD_MICROS,
      "zero-overspend-on-500-cap",
      `observed peak ${snap.maxObservedUsedUsdMicros} > cap ${CAP_USD_MICROS}`
    )
    expect(snap.conservationViolations, "exact-usd-micros-conservation").toEqual(0)
    expect(st.conservationOk, "final-status-conservation-ok").toEqual(true)
    expect(
      st.spentUsdMicros + st.reservedUsdMicros + st.remainingUsdMicros,
      "sum-equals-cap-usd-micros"
    ).toEqual(CAP_USD_MICROS)
    expect(snap.bandErrors, "exact-70-85-100-band-verdicts").toEqual(0)
    expect(snap.autoConserveViolations, "max-speed-auto-swaps-to-frugal-at-85pct").toEqual(0)
    expect(snap.activeTimerCount, "zero-leaked-timers").toEqual(0)
  }
})
