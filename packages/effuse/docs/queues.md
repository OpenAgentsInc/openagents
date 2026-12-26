# Queues, Chains & Batches

Effuse's `Queue` service (`queue.ts` in `@openagentsinc/effuse/server`) executes schema-validated background jobs across **`sync`**, **`database`**, **`redis`**, and **`sqs`** drivers with atomic uniqueness locks, sequential chains, fan-out batches, and transaction-safe dispatch.

## Supported Queue Drivers

| Driver | Backing Store | Best For |
| --- | --- | --- |
| `sync` | Immediate in-fiber execution | Local smoke scripts & isolated unit checks |
| `database` | `jobs` + `failed_jobs` + `job_batches` SQL tables (`FOR UPDATE SKIP LOCKED` / `BEGIN IMMEDIATE`) | Zero-extra-infra deployments on PostgreSQL or SQLite |
| `redis` | Atomic Redis streams/sorted sets | High-throughput sub-millisecond dispatch & delayed scheduling |
| `sqs` | AWS SQS / ElasticMQ with **isolated per-queue IAM role credentials** (`roleArn` / credential provider) | Multi-account cloud isolation without global `AWS_SECRET_ACCESS_KEY` sharing |

## Defining a Job (`Job.define`)

Every job validates its payload through `Effect.Schema` on both enqueue and worker decode:

```ts
import { Duration, Effect, Schema } from "effect"
import { Job, Mail } from "@openagentsinc/effuse/server"

export const SendReceiptJob = Job.define({
  name: "billing.send-receipt",
  queue: "billing",
  tries: 4,
  backoff: [Duration.seconds(5), Duration.seconds(30), Duration.minutes(2)],
  timeout: Duration.seconds(30),
  afterCommit: true,
  schema: Schema.Struct({
    invoiceId: Schema.String,
    recipientEmail: Schema.String,
    amountUsdCents: Schema.Number
  }),
  handle: (payload) =>
    Effect.gen(function* () {
      const mail = yield* Mail
      const formatted = `$${(payload.amountUsdCents / 100).toFixed(2)}`
      yield* mail.sendRaw({
        to: payload.recipientEmail,
        subject: `Receipt for ${formatted} USD credit top-up`,
        text: `Invoice ${payload.invoiceId} settled for ${formatted}.`
      })
    })
})
```

Setting `afterCommit: true` hooks `db.observeTransaction` automatically so a job dispatched inside `db.transaction(...)` is published **only after the SQL transaction commits**—workers never wake up before the row exists or process rolled-back work.

## Unique Jobs (`uniqueKey` & `uniqueFor` -> `Option<JobId>`)

Prevent duplicate concurrent or window-throttled dispatches with `uniqueKey: (payload) => key` and `uniqueFor: Duration`. Because a duplicate dispatch is an expected business outcome rather than an exception, `queue.dispatchUnique` returns `Effect.Effect<Option.Option<JobId>, QueueError>`:
- `Option.some(jobId)` when the lock was acquired and the job was enqueued.
- `Option.none()` when an identical unique key is already queued or within its `uniqueFor` window.

```ts
import { Duration, Effect, Option, Schema } from "effect"
import { Job, Queue, type JobId } from "@openagentsinc/effuse/server"

export const SyncUsageLedgerJob = Job.define({
  name: "billing.sync-usage-ledger",
  uniqueKey: (p: { readonly accountId: string }) => `sync:${p.accountId}`,
  uniqueFor: Duration.minutes(5),
  schema: Schema.Struct({ accountId: Schema.String }),
  handle: (_payload) => Effect.void
})

export const triggerAccountSync = (accountId: string) =>
  Effect.gen(function* () {
    const queue = yield* Queue
    const maybeId: Option.Option<JobId> = yield* queue.dispatchUnique(SyncUsageLedgerJob, {
      accountId
    })
    return Option.match(maybeId, {
      onNone: () => ({ queued: false as const }),
      onSome: (jobId) => ({ queued: true as const, jobId })
    })
  })
```

## Job Chains & Fan-Out Batches

- **`queue.chain(steps)`:** Executes an ordered pipeline of jobs sequentially; if any step exhausts its retries, downstream steps abort and `catch` runs.
- **`queue.batch(options)`:** Fans out `N` jobs in parallel, tracks atomic completion counters in `job_batches`, and invokes `then`, `catch`, and `finally` callbacks cleanly.

```ts
import { Effect } from "effect"
import { Queue } from "@openagentsinc/effuse/server"
import { SendReceiptJob } from "../jobs/SendReceiptJob.js"

export const dispatchMonthlyReceipts = (
  recipients: ReadonlyArray<{ readonly invoiceId: string; readonly email: string }>
) =>
  Effect.gen(function* () {
    const queue = yield* Queue
    return yield* queue.batch({
      name: "monthly-receipts",
      allowFailures: false,
      jobs: recipients.map((r) =>
        SendReceiptJob.make({
          invoiceId: r.invoiceId,
          recipientEmail: r.email,
          amountUsdCents: 1_000
        })
      )
    })
  })
```

## Graceful Worker Shutdown & Testing

Workers honor `SERVER_SHUTDOWN_TIMEOUT` (`20,000` ms), finishing in-flight step execution before releasing leases. In tests, provide `QueueTestLayer` from `@openagentsinc/effuse/testing` to assert `assertDispatched`, `assertBatchedJob`, and `assertNothingDispatched` deterministically in memory.

See [Durable 5-Table Workflows](./workflows.md) when multi-step orchestration needs durable state replay, sleeps, or external webhook tokens.
