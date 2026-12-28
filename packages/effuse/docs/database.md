# Database Connections & Transactions

The `Db` service (`@openagentsinc/effuse/server`) provides a unified, Effect `Scope`-managed connection pool across **SQLite** (`node:sqlite`), **PostgreSQL** (`pg` wire + `pgvector`), and **MySQL / MariaDB** (`mysql` wire) with strict transaction-safety invariants.

## Supported Drivers & Configuration (`DbConfig`)

```ts
import { Effect } from "effect"
import type { DbConfig } from "@openagentsinc/effuse/server"

export const productionDbConfig: DbConfig = {
  dialect: "postgres",
  writeUrl: "postgres://app@db-writer.internal:5432/effuse_prod",
  readUrls: [
    "postgres://app@db-read-1.internal:5432/effuse_prod",
    "postgres://app@db-read-2.internal:5432/effuse_prod"
  ],
  stickyWriterMs: 5_000,
  idlePingThresholdMs: 1_000, // IDLE_PING_THRESHOLD_MS = 1_000
  maxConnections: 20,
  acquireTimeoutMs: 15_000, // Fails closed with DbError(code: "pool_exhausted")
  // Short-lived Cloud SQL / RDS IAM auth token provider invoked on new socket dial
  passwordProvider: () => Effect.succeed("short-lived-iam-token")
}

// Cloud SQL / local PostgreSQL Unix domain socket connection
export const cloudSqlUnixSocketConfig: DbConfig = {
  dialect: "postgres",
  writeUrl: "postgres://app@/effuse_prod?host=/cloudsql/my-project:us-central1:pg-main",
  maxConnections: 15,
  acquireTimeoutMs: 10_000
}

export const localSqliteConfig: DbConfig = {
  dialect: "sqlite",
  writeUrl: "sqlite://database/database.sqlite",
  walMode: true,
  busyTimeoutMs: 5_000
}
```

## Core Connection & Transaction Invariants

### 1. SQLite `BEGIN IMMEDIATE` on Writable Transactions
Standard SQLite `BEGIN DEFERRED` upgrades a read lock to a write lock mid-transaction, triggering immediate `SQLITE_BUSY` deadlocks even when `busy_timeout` is configured. Effuse always opens writable SQLite transactions with `BEGIN IMMEDIATE` so concurrent writers queue cleanly on the configured `busyTimeoutMs` before reading stale snapshots.

### 2. `1,000 ms` Idle Ping & Transaction-Safe Retry Fence
Connections idle in the pool longer than `IDLE_PING_THRESHOLD_MS` (`1_000` ms) execute a lightweight health check upon checkout. If an initial top-level query fails due to a severed socket (`ECONNRESET` / `57P01`), `Db` transparently dials a fresh connection and retries **at most `1x`**.

**Strict Safety Rule:** Automatic connection retry is **strictly skipped inside active transactions (`inTransaction === true`) and open streaming cursors**, preventing half-applied mutations or duplicate non-idempotent statements from silently re-running on a new connection.

### 3. Read/Write Replica Routing & Sticky Writer
When `readUrls` are configured, pure `SELECT` queries route across read replicas while the following operations **always pin to the primary writer**:
- Any `INSERT`, `UPDATE`, `DELETE`, `UPSERT`, or `belongsToMany` pivot write.
- Explicit row locks (`forUpdate()`, `lockForShare()`).
- Model state reloads (`Model.fresh()` and `Model.refresh()`).
- All subsequent reads within the same request/session for `stickyWriterMs` after any write (`sticky writer`), eliminating read-your-own-writes replication lag.

### 4. Short-Lived IAM Password Callbacks & Unix Domain Sockets
Instead of baking static database passwords into environment strings, supply `passwordProvider: () => Effect.Effect<string, DbError>` so every newly established pool socket mints a fresh short-lived IAM token automatically without pool restarts. `PgWireClient.connect` also dials Unix domain sockets natively (`host: "/cloudsql/..."`, `socketPath`, or `postgres://user:pass@/db?host=/cloudsql/...`).

### 5. Bounded Semaphore Pool & Streaming Cursors (`withCursor`)
`checkoutConnection` is gated per role (`write` / `read`) by an Effect `Semaphore(maxConnections)` so `active + idle <= maxConnections` holds strictly under burst load, failing closed with `DbError(code: "pool_exhausted")` after `acquireTimeoutMs` (default `15_000` ms). Nested `SAVEPOINT` transactions reuse `parentTx.conn` without acquiring an extra permit. `db.withCursor(sql, params, use)` streams bounded batches via `DECLARE ... NO SCROLL CURSOR` + `FETCH FORWARD <batchSize>` inside a read transaction on PostgreSQL and `stmt.iterate()` chunks on SQLite without materializing full result sets in memory.

## Transactions, `SERIALIZABLE` Conflict Retry & `observeTransaction`

`db.transaction(effect, { readOnly, isolationLevel, maxConflictRetries })` supports `"read_committed" | "repeatable_read" | "serializable"` isolation levels on PostgreSQL and automatically retries `SQLSTATE 40001` (`serialization_failure`) and `40P01` (`deadlock_detected`) with bounded full-jitter backoff up to `maxConflictRetries`. Buffered `observeTransaction` and `CurrentTransactionBuffer` (`LiveQueryInvalidator`) callbacks execute **strictly once on the winning commit** and `0` times on retried or aborted attempts:

`db.transaction(effect)` commits on success and rolls back cleanly on Effect error or fiber interruption. Downstream services (such as queued jobs, cache invalidation, and `afterCommit` events) register lifecycle hooks via `db.observeTransaction`, receiving an exact terminal outcome `"committed" | "rolled_back" | "unknown"` (where `"unknown"` covers network drops during `COMMIT` acknowledgment so callers never assume false finality):

```ts
import { Effect } from "effect"
import { Db } from "@openagentsinc/effuse/server"

export const settleCreditPurchase = (accountId: string, cents: number) =>
  Effect.gen(function* () {
    const db = yield* Db

    return yield* db.transaction(
      Effect.gen(function* () {
        yield* db.exec(
          "UPDATE accounts SET balance_usd_cents = balance_usd_cents + $1 WHERE id = $2",
          [cents, accountId]
        )

        yield* db.observeTransaction((outcome) =>
          outcome === "committed"
            ? Effect.logInfo("Credit balance committed.")
            : Effect.logWarning(`Transaction finished with outcome=${outcome}`)
        )

        return { accountId, addedUsdCents: cents }
      }),
      {
        isolationLevel: "serializable",
        maxConflictRetries: 5
      }
    )
  })
```

See [Forward-Only Migrations](./migrations.md), [Models & Inflector](./models.md), and [Events](./events.md) for building atop `Db`.
