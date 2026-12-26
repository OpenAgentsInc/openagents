# Events

Effuse's `Events` bus (`events.ts` in `@openagentsinc/effuse/server`) decouples domain side effects (audit logs, webhook fan-out, realtime broadcasts, and notifications) from resource handlers using `Effect.Schema`-validated domain events and transaction-aware `afterCommit` delivery.

## Defining Typed Events (`Event.define`)

```ts
import { Schema } from "effect"
import { Event } from "@openagentsinc/effuse/server"

export const CreditsPurchased = Event.define("billing.credits.purchased", {
  schema: Schema.Struct({
    accountId: Schema.String,
    invoiceId: Schema.String,
    amountUsdCents: Schema.Number,
    newBalanceUsdCents: Schema.Number
  })
})

export type CreditsPurchasedPayload = Event.Payload<typeof CreditsPurchased>
```

## Synchronous vs. Queued Listeners (`Listener.define`)

Listeners declare whether they execute inline within the current fiber or asynchronously on a named `Queue` worker pool, and whether they wait for surrounding SQL transactions to commit:

```ts
import { Effect } from "effect"
import { Broadcast, Listener } from "@openagentsinc/effuse/server"
import { CreditsPurchased } from "./CreditsPurchased.js"

// Queued listener: runs asynchronously on "realtime" queue ONLY after DB commit
export const broadcastBalanceUpdate = Listener.define(CreditsPurchased, {
  name: "billing.broadcast-balance-update",
  queued: { queue: "realtime", tries: 3 },
  afterCommit: true,
  handle: (event) =>
    Effect.gen(function* () {
      const broadcast = yield* Broadcast
      yield* broadcast.toPrivate(`accounts.${event.accountId}`, "balance.updated", {
        balanceFormatted: `$${(event.newBalanceUsdCents / 100).toFixed(2)}`
      })
    })
})
```

## Transaction-Safe `afterCommit` Dispatch

When `events.dispatch(CreditsPurchased, payload)` is called inside `db.transaction(...)`, listeners marked `afterCommit: true` attach to `db.observeTransaction`:
- If the transaction finishes with `"committed"`, queued and `afterCommit` listeners fire immediately after commit.
- If the transaction finishes with `"rolled_back"` or `"unknown"`, buffered `afterCommit` events are discarded so external webhooks and WebSocket clients never observe uncommitted phantom state.

```ts
import { Effect } from "effect"
import { Db, Events } from "@openagentsinc/effuse/server"
import { CreditsPurchased } from "../events/CreditsPurchased.js"

export const recordTopUp = (accountId: string, invoiceId: string, cents: number) =>
  Effect.gen(function* () {
    const db = yield* Db
    const events = yield* Events

    return yield* db.transaction(
      Effect.gen(function* () {
        yield* db.exec(
          "UPDATE accounts SET balance_usd_cents = balance_usd_cents + $1 WHERE id = $2",
          [cents, accountId]
        )
        const newBalanceUsdCents = yield* db.scalar<number>(
          "SELECT balance_usd_cents FROM accounts WHERE id = $1",
          [accountId]
        )
        yield* events.dispatch(CreditsPurchased, {
          accountId,
          invoiceId,
          amountUsdCents: cents,
          newBalanceUsdCents
        })
        return { newBalanceUsdCents }
      })
    )
  })
```

## Framework Lifecycle Events & Inspection (`effuse event:list`)

Effuse emits built-in typed events you can subscribe to with `Listener.define`:
- **Auth:** `Authenticated`, `LoginFailed`, `Logout`, `CurrentDeviceLogout`, `TokenAuthenticated`.
- **Queue & Workflow:** `JobProcessed`, `JobFailed`, `BatchCompleted`, `WorkflowCompleted`, `WorkflowFailed`.

Run `effuse event:list` (or `effuse event:list --json`) to inspect all built-in and application-registered events and their attached listeners. In tests, provide `EventTestLayer` from `@openagentsinc/effuse/testing` to assert dispatched events without running side-effecting listeners.

See [Realtime Broadcasting](./broadcasting.md) for streaming events over authorized WebSocket and SSE channels.
