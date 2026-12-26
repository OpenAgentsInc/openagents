# Cache & Atomic Locks

Effuse's `Cache` service (`cache.ts` in `@openagentsinc/effuse/server`) provides `Effect.Schema`-validated caching, stampede-safe stale-while-revalidate (`Cache.flexible`), tagged group invalidation, and distributed mutex locks across **`memory`**, **`database`**, and **`redis`** stores.

## Why Schema-Validated Cache Entries Matter

Unvalidated `JSON.parse(await redis.get(key))` caches break silently after deployments when TypeScript interfaces add or rename fields. Every `Cache` read in Effuse decodes stored payloads through your `Effect.Schema`: if a deployment evolves the schema, stale incompatible entries treat decode mismatches as a clean cache miss and recompute fresh data automatically instead of crashing downstream handlers.

## `remember`, `flexible` & Tagged Invalidation

- **`cache.remember(key, schema, ttl, compute)`:** Returns a valid cached value on hit, or runs `compute` with single-flight fiber deduplication per process on miss.
- **`cache.flexible(key, schema, { freshTtl, staleTtl }, compute)`:** Returns immediately within `freshTtl`; between `freshTtl` and `staleTtl`, serves the cached value with `0 ms` tail latency while refreshing asynchronously in a background fiber.
- **`cache.tags(["account:acct_1"]).flush()`:** Atomically bumps tag version epochs so every tagged key invalidates in `O(1)` without expensive `KEYS *` / `SCAN` sweeps.

```ts
import { Duration, Effect, Schema } from "effect"
import { Cache } from "@openagentsinc/effuse/server"

export const BillingSummarySchema = Schema.Struct({
  balanceUsdCents: Schema.Number,
  activeWorkflowCount: Schema.Number
})

export const getAccountBillingSummary = (accountId: string) =>
  Effect.gen(function* () {
    const cache = yield* Cache
    return yield* cache
      .tags([`account:${accountId}`])
      .flexible(
        `billing:summary:${accountId}`,
        BillingSummarySchema,
        {
          freshTtl: Duration.seconds(30),
          staleTtl: Duration.minutes(5)
        },
        () =>
          Effect.succeed({
            balanceUsdCents: 1_000, // $10.00 USD
            activeWorkflowCount: 2
          })
      )
  })

export const invalidateAccountCache = (accountId: string) =>
  Effect.gen(function* () {
    const cache = yield* Cache
    yield* cache.tags([`account:${accountId}`]).flush()
  })
```

## Distributed Atomic Locks (`cache.withLock`)

Acquire lease-bounded mutual exclusion across multiple server replicas (`SET key token NX PX ttl` on Redis, or atomic `cache_locks` row upserts on PostgreSQL/SQLite) with owner-token fenced release so an expired holder can never accidentally unlock a newer owner's lease:

```ts
import { Duration, Effect } from "effect"
import { Cache } from "@openagentsinc/effuse/server"

export const reconcileAccountOnce = (accountId: string) =>
  Effect.gen(function* () {
    const cache = yield* Cache
    return yield* cache.withLock(
      `reconcile:${accountId}`,
      { lease: Duration.seconds(15), waitUpTo: Duration.seconds(3) },
      Effect.gen(function* () {
        yield* Effect.logInfo(`Reconciling ledger for ${accountId}`)
        return { reconciled: true as const }
      })
    )
  })
```

## Telemetry & Testing

In tests, provide `CacheTestLayer` from `@openagentsinc/effuse/testing` paired with `VirtualClock` to verify TTL expiry and lock contention deterministically. When `Cache` exports OpenTelemetry spans (`telemetry.ts`), only `store` (`"memory" | "database" | "redis"`) and sanitized `key` namespace metadata are permitted—cached values and raw Redis command arguments are never attached to spans.

See [Task Scheduling](./scheduling.md) for cron `withoutOverlapping` locks built on `Cache.withLock`.
