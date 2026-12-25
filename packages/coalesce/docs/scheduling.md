# Task Scheduling

Coalesce's `Schedule` registry (`schedule.ts` in `@openagentsinc/coalesce/server`) replaces brittle host crontabs with version-controlled, Effect-typed recurring schedules protected by distributed overlap locks and multi-replica single-runner isolation.

## Defining Recurring Tasks (`Schedule.define`)

Register scheduled jobs, workflows, or inline Effects in `app/schedule.ts` using standard 5-field UTC cron expressions or fluent interval builders:

```ts
import { Duration, Effect } from "effect"
import { Schedule, Workflow } from "@openagentsinc/coalesce/server"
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
- While the previous invocation still holds the lock, subsequent ticks skip cleanly and emit a structured `schedule.skipped_overlap` span event.
- If a worker process crashes mid-run (`SIGKILL`), the lease expires automatically after `maxLockTtl` so the task never wedges permanently.

## Single-Replica Cluster Isolation (`isolated: true` & `--isolated`)

When running `N` stateless horizontal replicas that each invoke `coalesce schedule:run` every minute (or run the embedded `Schedule.daemon` fiber), tasks marked `.isolated()` (`{ isolated: true }`) acquire an atomic per-minute slot claim (`schedule:slot:<taskName>:<epochMinute>`) so **exactly one replica across your entire fleet executes that tick**.

Run one-shot ticks from container cronjobs or systemd timers with:

```sh
coalesce schedule:run --isolated --json
```

## Deterministic Time-Travel Testing (`app.travel`)

Because `Schedule` reads current UTC epoch minutes exclusively through Effect's `Clock` service, you can step across midnight, month-end boundaries, and leap days deterministically in tests without `setTimeout` sleeps:

```ts
import { Effect } from "effect"
import { SimClock } from "@openagentsinc/coalesce/testing"
import { appSchedule } from "../app/schedule.js"

export const verifyNightlyPruneFiresAt0200Utc = Effect.gen(function* () {
  yield* SimClock.setUtc("2026-12-25T01:59:00.000Z")
  const before = yield* appSchedule.dueTaskNames() // []

  yield* SimClock.travel("1 minute") // 02:00:00Z
  const atTwoAm = yield* appSchedule.dueTaskNames() // ["prune-expired-workflow-tokens"]

  return { before, atTwoAm }
})
```

See [Queues](./queues.md) for offloading heavy scheduled work onto worker pools and [Cache](./cache.md) for distributed lock stores.
