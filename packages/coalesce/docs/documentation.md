# Coalesce Framework Documentation

**Coalesce** (`@openagentsinc/coalesce`) is the full-stack application, on-device ML, and GPU graphics framework built on **Effect 4.2.0**, **Effect-in-Coax** (`#authority` `0`-mutant C11 + multi-target shaders), **Psionic** (3-tier local, paired workstation, and `https://openagents.com/api/v1` cloud inference), and **`@openagentsinc/ui`**.

Every installed copy of `@openagentsinc/coalesce` and `@openagentsinc/ui` bundles this exact version-matched Markdown documentation offline inside `node_modules/@openagentsinc/coalesce/docs/` and `node_modules/@openagentsinc/ui/docs/` so developers and coding agents never rely on stale training cutoffs.

## Subpath Architecture

| Package Subpath | Target Runtime | Core Exports |
| --- | --- | --- |
| `@openagentsinc/coalesce` | Browser, iOS `WKWebView`, Android `WebView`, Desktop, Server | `PsionicService`, `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort`, `ZeratulWorkbenchModel`, `CoalesceTearTestLayer` (`0` `node:*`, SQL, or Redis imports) |
| `@openagentsinc/coalesce/server` | Node / Backend Server Only | `CoalesceApp`, `HttpKernel`, `CoalesceRouter`, `Middleware`, `validateInput`, `precognitive`, `CoalescePage`, `Auth`, `Policy`, `RateLimit`, `Telemetry`, `Db`, `Model`, `Inflector`, `Migrations`, `Pagination`, `Factory`, `Queue`, `Schedule`, `Workflow`, `Broadcast`, `Mail`, `Notifications`, `Storage`, `Cache`, `Localization`, `Events` |
| `@openagentsinc/coalesce/ai` | Server, Paired Host & Edge | `Agent`, `Tool`, `runAgentLoop`, `streamAgentLoop`, `ToolApproval`, `Vector`, `AiTestLayer` |
| `@openagentsinc/coalesce/testing` | Vitest & `@anomaly/tear` | `CoalesceTearTestLayer`, `DbTestLayer` (`RefreshDatabase`), `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `HttpClientTestLayer`, `AiTestLayer`, `SimClock` (`app.travel`) |
| `@openagentsinc/ui` | SSR HTML & Client Hydration | `ThemeSwitcher`, `applyColorTheme`, `RingGlyph`, `InlinePair`, `Row`, `RowList`, `InspectorCard`, `Advanced`, `SciFiFrame`, `WordSwitcher`, `CodeBlock`, `GpuCanvas`, `PresenceOrb`, `VoiceWaveformCanvas` |

## Master Table of Contents

### 1. Foundation
- [Request & App Lifecycle (`lifecycle.md`)](./lifecycle.md) — `CoalesceApp.define()`, upfront `CoalesceBootValidationError` checks, HTTP kernel pipeline, `SERVER_SHUTDOWN_TIMEOUT` drain, and mobile `150 ms` GPU suspension.
- [Directory Structure & Subpath Isolation (`structure.md`)](./structure.md) — Canonical project layout, strict client/server bundle boundary, and the 9 starter `.agents/skills/*` with `docs-path.mjs`.
- [Configuration & Environment (`configuration.md`)](./configuration.md) — Typed `CoalesceAppOptions`, `APP_KEY`, `TRUSTED_PROXIES`, `TRUSTED_HOSTS`, body/shutdown timeouts, and aggregated boot diagnostics.
- [Services, Layers & Effect-in-Coax (`services.md`)](./services.md) — Effect `4.2.0` `Context.Service` + `Layer` in TypeScript, `Effect-in-Coax` `#service`/`#layer`/`#provide` in C11, and root-only `Grant { via }` capability chains.

### 2. HTTP & Frontend
- [Routing (`routing.md`)](./routing.md) — `router.resource`, prefix/middleware groups, pre-middleware `/up` health checks, `405` + `Allow` + `OPTIONS`, scoped route-model binding, and HMAC `signedUrl`.
- [Resource Handlers & `CoalescePage` SSR (`handlers.md`)](./handlers.md) — Resource-oriented handlers (`index/create/store/show/edit/update/destroy`), sub-resource extraction, `CoalescePage.define` SSR, `X-Coalesce` JSON visits, partial/deferred reloads, and `409` version handoff.
- [Middleware (`middleware.md`)](./middleware.md) — `global`, `web`, `api`, and `realtime` groups, `TrustHosts`, `TrimStrings`, encrypted cookies, sessions, and CSRF protection.
- [Requests (`requests.md`)](./requests.md) — Typed params/headers/cookies, `SERVER_BODY_TIMEOUT`, JSON/form/multipart nesting (`<= 32`) and key (`<= 1,000`) caps, and trusted client IP resolution.
- [Responses (`responses.md`)](./responses.md) — JSON, `CoalescePage` HTML (`data-color-theme="psionic"`), streaming SSE, `openInRoot` / `O_NOFOLLOW` static files, and safe `back()` redirects.
- [Isomorphic Validation & Precognition (`validation.md`)](./validation.md) — Shared `Effect.Schema` validation, `validateInput`, and regex-free `precognitive(schema)` live form validation (`204` / `422`).
- [Error Handling (`errors.md`)](./errors.md) — `Schema.TaggedError` HTTP mapping, zero-leak production envelopes, and the `Psionic`/`Darklit`/`Arcade` debug renderer with caller-frame redaction.

### 3. Database & Models
- [Database Connections & Transactions (`database.md`)](./database.md) — SQLite (`BEGIN IMMEDIATE`), PostgreSQL (`pgvector`), MySQL, `1,000 ms` idle ping, transaction-safe retry fence, IAM auth callbacks, read/write sticky replicas, and `observeTransaction`.
- [Models & Inflector (`models.md`)](./models.md) — `Model.define`, deterministic `english.tsv` `Inflector`, ISO-8601 UTC timestamps, JSON path updates, and writer-pinned `fresh()`/`refresh()`.
- [Model Relationships (`model-relationships.md`)](./model-relationships.md) — `belongsTo`, `hasOne`, `hasMany`, `belongsToMany` (`attachMissing`), `hasManyThrough`, `morphTo`/`morphMany`, and `withWhere`/`withRequiredWhere`/`loadWhere`.
- [Forward-Only Migrations & `coax compat` (`migrations.md`)](./migrations.md) — `migrate`, `migrate:fresh`, `schema:dump`, and `verifyCoaxPersistedCompat` persisted struct verification.
- [Query Builder (`queries.md`)](./queries.md) — Composable predicates (`eqIfSome`, `containsIfSome`), `forUpdate` writer locks, `upsert`, and `whereVectorSimilarTo` (`pgvector` `<=>`).
- [Pagination (`pagination.md`)](./pagination.md) — Offset `paginate` and composite row-value `cursorPaginate` (`(sort_col, id) > ($1, $2)`).
- [Factories, Faker & `RefreshDatabase` (`factories.md`)](./factories.md) — `Factory.define`, seeded deterministic `Faker`, and `DbTestLayer` savepoint isolation.

### 4. Security
- [Authentication (`authentication.md`)](./authentication.md) — Session (`rememberFor`, `logoutCurrentDevice`), Passkey PRF, `OA3E` `pss1.*` `400`-day HMAC, PATs on grouped and ungrouped routes, and `Guard.or`/`orSession`/`optional`.
- [Authorization & Policies (`authorization.md`)](./authorization.md) — `Policy.define`, `Policy.authorize`, resource scoping, and workflow resume re-authorization.
- [Rate Limiting (`rate-limiting.md`)](./rate-limiting.md) — Token-bucket and sliding-window throttles with IPv6 `/64` prefix normalization (`normalizeRateLimitIp`).

### 5. Async & Platform
- [Queues, Chains & Batches (`queues.md`)](./queues.md) — `sync`, `database`, `redis`, and `sqs` drivers, chains, batches, and atomic `unique`/`uniqueFor` (`Option<JobId>`).
- [Durable 5-Table Workflows (`workflows.md`)](./workflows.md) — `workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_tokens`, and `workflow_inbox` with deterministic replay, `run.sleep`, typed tokens, signed URLs, and inboxes.
- [Task Scheduling (`scheduling.md`)](./scheduling.md) — Cron schedules, distributed overlap mutexes, and single-replica `isolated: true` execution.
- [Events (`events.md`)](./events.md) — Schema-typed `Event.define`, `afterCommit` dispatch, and queued listeners.
- [Realtime Broadcasting (`broadcasting.md`)](./broadcasting.md) — `routes/channels.ts`, pre-upgrade WS/SSE middleware, untrusted `channel_data` drop, and Mode 1/Mode 2 seams.
- [Mail (`mail.md`)](./mail.md) — `Mailable.define`, `effect/ui/html` templates, `smtp`/`ses`/`postmark`/`log` drivers, and `MailTestLayer`.
- [Notifications (`notifications.md`)](./notifications.md) — Multi-channel `database`, `mail`, `broadcast`, and pure-C11 `24 MB` NSE E2EE push notifications.
- [File Storage (`storage.md`)](./storage.md) — `openInRoot` / `O_NOFOLLOW` local confinement and S3/R2/MinIO object storage with presigned URLs.
- [Cache (`cache.md`)](./cache.md) — `memory`, `database`, and `redis` stores, `Cache.remember`, `Cache.flexible`, and distributed locks.
- [Localization (`localization.md`)](./localization.md) — Typed message catalogs, pluralization, CJK/RTL airlock safety, and USD `$10.00` formatting.

### 6. AI, GPU, Native Bridge & Operations
- [3-Tier Psionic AI & Agents (`psionic-ai.md`)](./psionic-ai.md) — `PsionicService` (`LocalOnDevice`, `PairedHost`, `OpenAgentsCloud` via `https://openagents.com/api/v1`), `Agent.define`, `Tool.make`, P0 `FinishReason::Length` truncated tool-call drop, workflow tool approvals, and `whereVectorSimilarTo`.
- [GPU & 3D Architecture (`gpu-and-3d.md`)](./gpu-and-3d.md) — Tiers 1–3 `<GpuCanvas>`, `PureGpuSceneWebHost`, and single-source `.coax` -> `.wgsl`/`.metal`/`.spv` compilation.
- [Native Host Bridge & OTA (`native-bridge.md`)](./native-bridge.md) — `CoalesceHostPort` (`49` RPCs), `psionic://shm/` `CSHM` binary slots, `OA3E` v3 PQ transport, `PSB1` continuation snapshots, and `PMU1` 2-strike OTA.
- [Tracing & PII Policy (`tracing.md`)](./tracing.md) — Exact `34`-field `EXPORTED_FIELDS` allowlist and `15` planted PII canaries.
- [Testing with Tear & SimClock (`testing.md`)](./testing.md) — `@anomaly/tear` property/model tests, `CoalesceTearTestLayer`, `*TestLayer` subsystem fakes, and `app.travel`.
- [Deployment (`deployment.md`)](./deployment.md) — Production builds, forward-only migrations, health probes, TEE/Cloud routing, and `PMU1` signing.
- [Upgrade Guide (`upgrade.md`)](./upgrade.md) — Offline `docs-path.mjs` verification, `coax compat`, `PSB1` watermarks, and `0.1.x` -> Full-Stack migration.

### 7. Bundled UI & GPU Guides (`@openagentsinc/ui`)
- [`@openagentsinc/ui` Overview (`../../ui/docs/documentation.md`)](../../ui/docs/documentation.md)
- [Themes & Typography (`../../ui/docs/themes.md`)](../../ui/docs/themes.md)
- [Components & Word Budgets (`../../ui/docs/components.md`)](../../ui/docs/components.md)
- [Tier 1 & Tier 2 `<GpuCanvas>` (`../../ui/docs/gpu-canvas.md`)](../../ui/docs/gpu-canvas.md)
- [Tier 3 Pure-GPU 3D Scenes (`../../ui/docs/pure-gpu-3d.md`)](../../ui/docs/pure-gpu-3d.md)
