# `@openagentsinc/effuse`

> **Phase 2 Deprecation Notice — Transitional Compatibility Shim (Scheduled for Full Phase 4 Retirement):**
> `@openagentsinc/effuse` is frozen as a **transitional compatibility shim** for existing `apps/web` and sibling package call sites during OpenAgents monorepo consolidation. **Do not author new endpoints, services, or packages on Effuse.** Author all new cloud, local bridge, and serverless endpoints directly on standard boutique **Effect `4.2.0`** (`effect/http` `HttpRouter`/`HttpApi`, `@effect/sql-pg` / `@effect/sql-sqlite-node`, `effect/Schema`, and `Context.Service` + `Layer`, as demonstrated in `apps/web/src/server/cloudAgentVercel/`).

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework**, completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

## Phase 2 Step 1 Slim-Down (Completed)

Dead and non-Vercel legacy drivers/modules with zero external callers were removed in Phase 2 Wave 2C:
- Removed `src/server/drivers/mysqlWire.ts` (MySQL wire driver — OpenAgents standardizes on PostgreSQL 17 + `node:sqlite`)
- Removed `src/server/drivers/redisWire.ts` (Redis RESP2 wire driver, Redis backplane/queue/schedule branches)
- Removed `src/server/drivers/awsSigV4.ts` (unused AWS SigV4 SQS queue driver)
- Removed `src/server/lang.ts` (unused server localization module)

## Phase 4 Complete Retirement Path

Remaining external compatibility-shim consumers to migrate onto standard boutique Effect `4.2.0` before deleting `packages/effuse/`, `packages/effuse-cli/`, and `apps/effuse-site/` in Phase 4:
- **`apps/web` SQL & Migrations (`server/db`, `server/migrations`, `server/inflector`):** Migrate `Db` / `Migrations` call sites in `apps/web/src/server/domains/*` and `apps/web/src/server/db/*` to `@effect/sql-pg` + `@effect/sql-sqlite-node` + forward-only SQL migrations.
- **`apps/web` Realtime & Storage (`server/liveQuery`, `server/broadcast`, `server/websocket`, `server/storage`, `liveClient`, `rpcClient`):** Complete cutover to 100% Vercel Fluid Compute HTTP SSE + LWW `?since=` delta sync + `@vercel/blob`.
- **`apps/web` HTTP/SSR & Cron (`server/middleware`, `server/router`, `server/page`, `server/policy`, `server/schedule`, `server/telemetry`):** Migrate remaining handlers to standard `effect/http` `HttpRouter` + Vercel Cron.
- **Sibling framework sites/packages (`packages/coalesce`, `packages/effuse-cli`, `apps/effuse-site`):** Retire or decouple alongside final Phase 4 deletion.

## Package Entrypoints (Transitional Shim)

- `@openagentsinc/effuse` — Isomorphic client-safe validation, Precognition headers, channel client types, and `EffusePage` protocol helpers (`0` `node:*` imports, `0` server bytes).
- `@openagentsinc/effuse/page` — React-free `EffusePage` client protocol constants, embedded JSON reader, visit fetcher, and partial/deferred prop merge helpers (`0` `node:*` imports).
- `@openagentsinc/effuse/server` — Transitional compatibility shim (`EffuseApp.define`, `EffuseRouter`, security middleware, `EffusePage` SSR, `Db` for `sqlite`/`postgres`, `Migrations`, `Model`, `Auth`/`Guard`/`Policy`, `RateLimit`, `Queue` `sync`/`database`, `Schedule`, `Workflow`, `Broadcast`, `Mail`, `Notifications`, `Storage`, `Cache`, `Events`, and `Telemetry`).
- `@openagentsinc/effuse/ai` — Provider-agnostic `Agent.define`, `Tool.make`, `EffuseAiProvider`, `runAgentLoop`, `streamAgentLoop`, `ToolApproval`, `Vector`, and `AiTestLayer`.
- `@openagentsinc/effuse/testing` — Deterministic subsystem test fakes (`DbTestLayer`, `RefreshDatabase`, `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `NotificationTestLayer`, `StorageTestLayer`, `CacheTestLayer`, `EventTestLayer`, `BroadcastTestLayer`, `HttpClientTestLayer`, `AiTestLayer`, and `VirtualClock`).
