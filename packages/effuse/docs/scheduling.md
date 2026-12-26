# Task Scheduling

Effuse's `Schedule` registry (`schedule.ts` in `@openagentsinc/effuse/server`) replaces brittle host crontabs with version-controlled, Effect-typed recurring schedules protected by distributed overlap locks and multi-replica single-runner isolation.

## Defining Recurring Tasks (`Schedule.define`)

Register scheduled jobs, workflows, or inline Effects using standard 5-field UTC cron expressions or fluent interval builders:

```ts
import { Duration, Effect } from "effect"
import { Schedule, Workflow } from "@openagentsinc/effuse/server"
import { SyncUsageLedgerJob } from "./jobs/SyncUsageLedgerJob.js"

export const appSchedule = Schedule.define((cron) => {
  // Dispatch a queued job every 5 minutes without overlapping runs
  cron
    .job(SyncUsageLedgerJob, { accountId: "acct_system_rollup" })
    .everyFiveMinutes()
    .withoutOverlapping(Duration.minutes(10))
    .isolated()

  // Nightly 02:00 UTC maintenance task isolated to a single cluster replica
  cron
    .effect("prune-expired-workflow-tokens", () =>
      Effect.gen(function* () {
        const workflows = yield* Workflow
        const pruned = yield* workflows.pruneExpiredTokens({ olderThan: Duration.days(14) })
        yield* Effect.logInfo(`Pruned ${pruned} expired workflow tokens.`)
      })
    )
    .cron("0 2 * * *")
    .withoutOverlapping(Duration.minutes(30))
    .isolated()
})
```

## Overlap Mutexes (`withoutOverlapping`)

If a scheduled invocation takes longer than its cron cadence, `.withoutOverlapping(maxLockTtl)` acquires an atomic lock in the configured `Cache` lock store (`database` or `redis`) keyed by task name:
- While the previous invocation still holds the lock, subsequent ticks skip cleanly and emit a structured `schedule.skipped_overlap` telemetry event.
- If a worker process crashes mid-run (`SIGKILL`), the lease expires automatically after `maxLockTtl` so the task never wedges permanently.

## Single-Replica Cluster Isolation (`isolated: true`)

When running `N` stateless horizontal replicas that each run the scheduler tick every minute, tasks marked `.isolated()` (`{ isolated: true }`) acquire an atomic per-minute slot claim (`schedule:slot:<taskName>:<epochMinute>`) so **exactly one replica across your entire fleet executes that tick**.

## Deterministic Time-Travel Testing (`VirtualClock`)

Because `Schedule` reads current UTC epoch minutes exclusively through Effect's `Clock` service, you can step across midnight, month-end boundaries, and leap days deterministically in tests without `setTimeout` sleeps:

```ts
import { Effect } from "effect"
import { VirtualClock } from "@openagentsinc/effuse/testing"
import { appSchedule } from "../src/schedule.js"

export const verifyNightlyPruneFiresAt0200Utc = Effect.gen(function* () {
  yield* VirtualClock.setUtc("2026-12-25T01:59:00.000Z")
  const before = yield* appSchedule.dueTaskNames() // []

  yield* VirtualClock.travel("1 minute") // 02:00:00Z
  const atTwoAm = yield* appSchedule.dueTaskNames() // ["prune-expired-workflow-tokens"]

  return { before, atTwoAm }
})
```

See [Queues](./queues.md) for offloading heavy scheduled work onto worker pools and [Cache & Atomic Locks](./cache.md) for distributed lock stores.
