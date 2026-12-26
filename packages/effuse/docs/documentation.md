# Effuse Framework Documentation

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

**Effuse** (`@openagentsinc/effuse`) is a batteries-included, React-free full-stack web, database, durable-workflow, and AI application framework built purely on **Effect `4.2.0`**. Its runtime dependency graph consists solely of `"effect"`, pairing explicit `Context.Service` + `Layer` dependency injection with Laravel-grade developer ergonomics and zero hidden globals.

Every installed copy of `@openagentsinc/effuse` bundles this exact version-matched Markdown documentation offline inside `node_modules/@openagentsinc/effuse/docs/` so developers and coding agents can inspect authoritative APIs locally via `effuse docs` or `node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs`.

## Subpath Architecture

| Package Subpath | Target Runtime | Core Exports |
| --- | --- | --- |
| `@openagentsinc/effuse` | Browser, WebView, Desktop Renderer, Server | Isomorphic schemas, page envelope contracts, client-safe helpers (`0` `node:*`, SQL, or Redis imports) |
| `@openagentsinc/effuse/page` | Browser & Client Hydration | Client-side `EffusePage` router, `X-Effuse` partial/deferred reload client, `<script id="__EFFUSE_PAGE__">` reader (`0` `node:*` imports) |
| `@openagentsinc/effuse/server` | Node / Backend Server Only | `EffuseApp`, `HttpKernel`, `EffuseRouter`, `Middleware`, `validateInput`, `precognitive`, `EffusePage`, `EffuseResponse`, `Auth`, `Guard`, `Policy`, `RateLimit`, `Telemetry`, `Db`, `Model`, `Inflector`, `Migrations`, `Pagination`, `Factory`, `Queue`, `Schedule`, `Workflow`, `Broadcast`, `Mail`, `Notifications`, `Storage`, `Cache`, `Localization`, `Events` |
| `@openagentsinc/effuse/ai` | Server & Isomorphic Edge | `Agent`, `Tool`, `EffuseAiProvider`, `runAgentLoop`, `streamAgentLoop`, `ToolApproval`, `Vector`, `AiTestLayer` |
| `@openagentsinc/effuse/testing` | Vitest & `@anomaly/tear` | `DbTestLayer` (`RefreshDatabase`), `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `NotificationTestLayer`, `StorageTestLayer`, `CacheTestLayer`, `EventTestLayer`, `BroadcastTestLayer`, `HttpClientTestLayer`, `AiTestLayer`, `VirtualClock` (`makeVirtualClock`, `VirtualClockLayer`) |

## Master Table of Contents

### 1. Foundation
- [Request & App Lifecycle (`lifecycle.md`)](./lifecycle.md) — `EffuseApp.define()`, upfront `EffuseBootValidationError` checks, HTTP kernel pipeline, and `SERVER_SHUTDOWN_TIMEOUT` graceful drain.
- [Directory Structure & Subpath Isolation (`structure.md`)](./structure.md) — Canonical project layout, strict client/server bundle boundary, and the 9 starter `.agents/skills/*` with `docs-path.mjs`.
- [Configuration & Environment (`configuration.md`)](./configuration.md) — Typed `EffuseAppOptions`, `APP_KEY`, `TRUSTED_PROXIES`, `TRUSTED_HOSTS`, body/shutdown timeouts, and aggregated boot diagnostics.
- [Services & Layers (`services.md`)](./services.md) — Effect `4.2.0` `Context.Service` + `Layer.effect` / `Layer.scoped` composition with zero ambient globals.

### 2. HTTP & Frontend
- [Routing (`routing.md`)](./routing.md) — `router.resource`, prefix/middleware groups, pre-middleware `/up` health checks, `405` + `Allow` + `OPTIONS`, scoped route-model binding, and HMAC `signedUrl`.
- [Resource Handlers & `EffusePage` SSR (`handlers.md`)](./handlers.md) — Resource-oriented handlers (`index/create/store/show/edit/update/destroy`), sub-resource extraction, `EffusePage.define` SSR on `effect/ui/html`, `X-Effuse` JSON visits, partial/deferred reloads, and `409` asset version handoff.
- [Middleware (`middleware.md`)](./middleware.md) — `global`, `web`, `api`, and `realtime` groups, `TrustProxies`, `TrustHosts`, `TrimStrings`, AES-256-GCM cookies, sessions, and CSRF protection.
- [Requests (`requests.md`)](./requests.md) — Typed params/headers/cookies, `SERVER_BODY_TIMEOUT`, JSON/form/multipart nesting (`<= 32`) and key (`<= 1,000`) caps, and trusted client IP resolution.
- [Responses (`responses.md`)](./responses.md) — JSON, `EffusePage` HTML SSR, streaming SSE, `openInRoot` / `O_NOFOLLOW` static files, and safe `back()` redirects.
- [Isomorphic Validation & Precognition (`validation.md`)](./validation.md) — Shared `Effect.Schema` validation, `validateInput`, and regex-free `precognitive(schema)` live form validation (`204` / `422`).
- [Error Handling (`errors.md`)](./errors.md) — `Schema.TaggedError` HTTP mapping, zero-leak production envelopes, and local debug rendering with caller-frame secret redaction.

### 3. Database & Models
- [Database Connections & Transactions (`database.md`)](./database.md) — SQLite (`BEGIN IMMEDIATE`), PostgreSQL (`pgvector`), MySQL, `1,000 ms` idle ping, transaction-safe retry fence, IAM password callbacks, read/write sticky replicas, and `observeTransaction`.
- [Models & Inflector (`models.md`)](./models.md) — `Model.define`, deterministic `english.tsv` `Inflector`, ISO-8601 UTC timestamps, JSON path updates, and writer-pinned `fresh()`/`refresh()`.
- [Model Relationships (`model-relationships.md`)](./model-relationships.md) — `belongsTo`, `hasOne`, `hasMany`, `belongsToMany` (`attachMissing`), `hasManyThrough`, `morphTo`/`morphMany`, and `withWhere`/`withRequiredWhere`/`loadWhere`.
- [Forward-Only Migrations (`migrations.md`)](./migrations.md) — `effuse migrate`, `effuse migrate:fresh`, `schema:dump`, advisory writer locks, and expand-and-contract rollouts.
- [Query Builder (`queries.md`)](./queries.md) — Composable predicates (`eqIfSome`, `containsIfSome`), `forUpdate` writer locks, `upsert`, and `whereVectorSimilarTo` (`pgvector` `<=>`).
- [Pagination (`pagination.md`)](./pagination.md) — Offset `paginate` and composite row-value `cursorPaginate` (`(sort_col, id) < ($1, $2)`).
- [Factories, Faker & `RefreshDatabase` (`factories.md`)](./factories.md) — `Factory.define`, seeded deterministic `Faker`, and `DbTestLayer` savepoint isolation.

### 4. Security
- [Authentication (`authentication.md`)](./authentication.md) — Session (`rememberFor`, `logoutCurrentDevice`), Passkey PRF, Personal Access Tokens (`pat`) on grouped and ungrouped routes, and `Guard.or`/`orSession`/`optional`.
- [Authorization & Policies (`authorization.md`)](./authorization.md) — `Policy.define`, `Policy.authorize`, resource scoping, and workflow/tool resume re-authorization.
- [Rate Limiting (`rate-limiting.md`)](./rate-limiting.md) — Token-bucket and sliding-window throttles with IPv6 `/64` prefix normalization (`normalizeRateLimitIp`).

### 5. Async & Platform
- [Queues, Chains & Batches (`queues.md`)](./queues.md) — `sync`, `database`, `redis`, and `sqs` drivers, chains, batches, and atomic `unique`/`uniqueFor` (`Option<JobId>`).
- [Durable 5-Table Workflows (`workflows.md`)](./workflows.md) — `workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_tokens`, and `workflow_inbox` with deterministic replay, `run.sleep`, typed tokens, signed URLs, and inboxes.
- [Task Scheduling (`scheduling.md`)](./scheduling.md) — Cron schedules, distributed overlap mutexes (`withoutOverlapping`), and single-replica `isolated: true` execution.
- [Events (`events.md`)](./events.md) — Schema-typed `Event.define`, `afterCommit` dispatch, and queued listeners.
- [Realtime Broadcasting (`broadcasting.md`)](./broadcasting.md) — `routes/channels.ts`, pre-upgrade WS/SSE middleware, authorize-before-parse, and untrusted `channel_data` drop.
- [Mail (`mail.md`)](./mail.md) — `Mailable.define`, `effect/ui/html` templates, `smtp`/`ses`/`postmark`/`log` drivers, and `MailTestLayer`.
- [Notifications (`notifications.md`)](./notifications.md) — Multi-channel `database`, `mail`, `broadcast`, and webhook/push notifications.
- [File Storage (`storage.md`)](./storage.md) — `openInRoot` / `O_NOFOLLOW` local confinement and S3/R2/MinIO object storage with presigned URLs.
- [Cache & Atomic Locks (`cache.md`)](./cache.md) — `memory`, `database`, and `redis` stores, `Cache.remember`, `Cache.flexible`, and fenced distributed locks.
- [Localization (`localization.md`)](./localization.md) — Typed message catalogs, pluralization, RTL directionality, and USD `$10.00` formatting.

### 6. AI, Observability, Testing & Operations
- [AI Agents, Tools & Vector Search (`ai.md`)](./ai.md) — Provider-agnostic `EffuseAiProvider`, `Agent.define`, `Tool.make`, P0 `FinishReason::Length` truncated tool-call drop, workflow tool approvals (`Approval != Authorization`), and `Vector`.
- [Tracing & PII Policy (`tracing.md`)](./tracing.md) — Exact `34`-field `EXPORTED_FIELDS` allowlist and `15` planted PII canaries.
- [Testing with Subsystem Layers & `VirtualClock` (`testing.md`)](./testing.md) — `@anomaly/tear` property/model tests, `*TestLayer` subsystem fakes, and instant time travel via `VirtualClock`.
- [Deployment (`deployment.md`)](./deployment.md) — Production builds, client/server purity checks, forward-only migrations, health probes, and graceful `SIGTERM` drain.
- [Upgrade Guide (`upgrade.md`)](./upgrade.md) — Offline `docs-path.mjs` verification, lockstep `effect` upgrades, and forward-only schema compatibility.
