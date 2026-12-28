# Realtime Broadcasting, WebSockets & Live Queries

Effuse's realtime stack (`broadcast.ts`, `broadcastBackplane.ts`, `websocket.ts`, and `liveQuery.ts` in `@openagentsinc/effuse/server`, plus the browser-safe `createEffuseLiveClient` in `@openagentsinc/effuse`) delivers zero-dependency RFC 6455 WebSocket + SSE channels, multi-node pub/sub fan-out, and transaction-safe reactive `LiveQuery` snapshots.

## Channel Registration (`src/routes/channels.ts`)

Effuse supports three typed channel topologies:
- **`channels.public(pattern)`:** Read-only broadcast streams open to any connected client (zero client-supplied presence state).
- **`channels.private(pattern, authorize)`:** Authenticated per-tenant or per-resource streams (`accounts.{accountId}`, `workspaces.{workspaceId}`).
- **`channels.presence(pattern, authorizeMember)`:** Authenticated rooms returning server-verified member metadata on join/leave.

```ts
import { Effect } from "effect"
import type { EffuseAppChannelSurface } from "@openagentsinc/effuse/server"

export function registerChannels(channels: EffuseAppChannelSurface): void {
  channels.public("chirps.public")

  channels.private("workspaces.{workspaceId}", (ctx, params) =>
    Effect.succeed(
      ctx.user !== null &&
        Array.isArray(ctx.user.workspaceIds) &&
        ctx.user.workspaceIds.includes(params["workspaceId"] ?? "")
    )
  )

  channels.presence("chirps.room.{roomId}", (ctx) =>
    Effect.succeed(
      ctx.user !== null
        ? { id: ctx.user.id, handle: ctx.user.handle ?? "@member" }
        : null
    )
  )
}
```

## Multi-Node Pub/Sub Backplanes (`BroadcastBackplane`)

`BroadcastHub` assigns every replica a unique `nodeId` with automatic **self-echo suppression** and supports three zero-dependency backplanes:

- **`createRedisPubSubBackplane({ redis, channel })`**: Built on Effuse's pure-TS `RedisWireClient.publish` + `RedisPubSubSubscriber` (RESP2 `SUBSCRIBE`/`UNSUBSCRIBE`).
- **`createPostgresListenNotifyBackplane({ postgres, channel, maxPayloadBytes })`**: Built on Effuse's pure-TS `PgWireClient` (`LISTEN` + `SELECT pg_notify($1, $2)` + async `'A'` `NotificationResponse` framing, enforcing `maxPayloadBytes` (`7,900` default / `8,000`-byte hard PostgreSQL ceiling) fail-closed via `BroadcastPayloadTooLargeError` diagnostics so high-frequency delta channels stay `< 4 KiB` or route over Redis).
- **`createInMemoryClusterBackplane()`**: Shared in-process cluster bus for deterministic multi-replica tests.

```ts
import { EffuseApp, createPostgresListenNotifyBackplane } from "@openagentsinc/effuse/server"

export const app = EffuseApp.define({
  channels: registerChannels,
  realtime: {
    path: "/_effuse/ws",
    backplane: createPostgresListenNotifyBackplane({
      postgres: { url: process.env["DATABASE_URL"] },
      channel: "effuse_broadcast"
    })
  }
})
```

## Native RFC 6455 WebSocket Transport & Pre-Upgrade Hardening

`app.listen()` attaches a pure-stdlib RFC 6455 WebSocket server on `realtime.path` (default `/_effuse/ws`) enforcing four mandatory transport invariants:

1. **Pre-Upgrade Middleware Gate (`realtime.preUpgradeMiddleware`):** Origin checks, proxy trust, IPv6 `/64` rate limiting, and token/session auth execute **before** `101 Switching Protocols` — rejected peers receive HTTP `401`/`403`/`429` and allocate `0` socket slots.
2. **RFC 6455 Frame Safety:** Enforces client-to-server masking (`1002` on unmasked frames), fragmentation reassembly, strict `maxFrameBytes` (`1009`), automatic `Ping -> Pong`, and `1001 Going Away` on graceful `SIGTERM` drain.
3. **Public Channel `channel_data` Drop:** Client `channel_data` on `channels.public(...)` is discarded as raw bytes without `JSON.parse`.
4. **Authorize-Before-Parse on Private & Presence Channels:** Server authorization executes before parsing optional metadata, and presence `{ id, info }` is derived exclusively from the server callback.

## Reactive `LiveQuery` & `afterCommit` Invalidation

Define typed reactive queries with `LiveQuery.define(...)` and invalidate topics via `LiveQueryInvalidator`. Inside `db.transaction(...)`, `invalidateTopics(...)` hooks `db.observeTransaction` so invalidations emit **strictly on `"committed"`** (never on `"rolled_back"` or `"unknown"`) and propagate across all replicas over the active `BroadcastBackplane`.

```ts
import { Effect, Schema } from "effect"
import { Db, LiveQuery, LiveQueryInvalidator } from "@openagentsinc/effuse/server"

export const listAccountTasks = LiveQuery.define({
  name: "tasks:list",
  argsSchema: Schema.Struct({ accountId: Schema.String }),
  resultSchema: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  topics: (args) => [`tasks:${args.accountId}`],
  run: (args) =>
    Effect.gen(function* () {
      const db = yield* Db
      return yield* db.query<{ id: string; title: string }>(
        "SELECT id, title FROM tasks WHERE account_id = ? ORDER BY id ASC",
        [args.accountId]
      )
    })
})

export const createTask = (accountId: string, title: string) =>
  Effect.gen(function* () {
    const db = yield* Db
    const invalidator = yield* LiveQueryInvalidator
    yield* db.transaction(
      Effect.gen(function* () {
        yield* db.exec("INSERT INTO tasks (id, account_id, title) VALUES (?, ?, ?)", [
          crypto.randomUUID(),
          accountId,
          title
        ])
        yield* invalidator.invalidateTopic(`tasks:${accountId}`)
      })
    )
  })
```

### Browser & Isomorphic Clients (`@openagentsinc/effuse`)

`createEffuseLiveClient` automatically reconnects with exponential backoff + jitter on unexpected disconnects (`1001`, `1006`), refreshes auth URLs via `resolveUrl`, sends optional `pingIntervalMs` keepalives, and replays active channel + `LiveQuery` subscriptions carrying `lastKnownDigest` (so unchanged server snapshots emit a lightweight `live_query.unchanged` ack instead of re-sending large payloads). Pair it with client-safe `createEffuseRpcClient` (`0` `node:*` imports) for schema-decoded `query`, idempotent `mutate` (`Idempotency-Key` preserved across `502`/`503`/`504`/network retries), and `watchQuery`:

```ts
import { Schema } from "effect"
import { createEffuseLiveClient, createEffuseRpcClient } from "@openagentsinc/effuse"

const live = createEffuseLiveClient({
  resolveUrl: async () => "wss://example.com/_effuse/ws",
  reconnect: { initialDelayMs: 250, maxDelayMs: 10_000 },
  pingIntervalMs: 25_000,
  onConnectionStateChange: (state) => console.log("ws:", state)
})
await live.connect()

const rpc = createEffuseRpcClient({
  baseUrl: "https://example.com",
  liveClient: live
})

const stopQuery = rpc.watchQuery("tasks:list", { accountId: "acct_1" }, {
  onSnapshot: (snap) => console.log("v" + snap.version, snap.digest, snap.data)
})

await rpc.mutate("/api/tasks", {
  body: { accountId: "acct_1", title: "Ship M0" },
  responseSchema: Schema.Struct({ id: Schema.String })
})
```

See [Events](./events.md) for `afterCommit` domain listeners and [Rate Limiting](./rate-limiting.md) for configuring `throttle:realtime`.
