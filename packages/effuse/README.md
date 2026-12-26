# `@openagentsinc/effuse`

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

Batteries-included full-stack web, SQL/ORM, durable-workflow, realtime broadcast, and provider-agnostic AI framework built strictly on Effect `4.2.0` with zero React, zero `AsyncLocalStorage`, and zero non-Effect runtime dependencies.

## Package Entrypoints

- `@openagentsinc/effuse` — Isomorphic client-safe validation, Precognition headers, channel client types, and `EffusePage` protocol helpers (`0` `node:*` imports, `0` server bytes).
- `@openagentsinc/effuse/page` — React-free `EffusePage` client protocol constants, embedded JSON reader, visit fetcher, and partial/deferred prop merge helpers (`0` `node:*` imports).
- `@openagentsinc/effuse/server` — Full-stack HTTP kernel (`EffuseApp.define`), `EffuseRouter`, security middleware, `EffusePage` SSR on `effect/ui/html`, `Db` (`sqlite` `BEGIN IMMEDIATE`, `postgres`, `mysql`), `Migrations`, `Model`, `Pagination`, `Factory`, `Auth`/`Guard`/`Policy`, IPv6 `/64` `RateLimit`, `Queue`, `Schedule`, 5-table `Workflow`, `Broadcast`, `Mail`, `Notifications`, `Storage` (`openInRoot` `O_NOFOLLOW`), `Cache`, `Events`, `Localization`, and 34-field `Telemetry`.
- `@openagentsinc/effuse/ai` — Provider-agnostic `Agent.define`, `Tool.make`, `EffuseAiProvider`, `runAgentLoop`, `streamAgentLoop` (`FinishReason::Length` truncated tool-call drop), workflow-backed `ToolApproval` (`Approval != Authorization`), `Vector`, and `AiTestLayer`.
- `@openagentsinc/effuse/testing` — Deterministic subsystem test fakes (`DbTestLayer`, `RefreshDatabase`, `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `NotificationTestLayer`, `StorageTestLayer`, `CacheTestLayer`, `EventTestLayer`, `BroadcastTestLayer`, `HttpClientTestLayer`, `AiTestLayer`, and `VirtualClock`).
