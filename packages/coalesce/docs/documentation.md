# Coalesce Framework Documentation

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

**Coalesce** (`@openagentsinc/coalesce`) is OpenAgents' cross-platform GPU UI, `#authority` Coax, 3-tier **Psionic** ML, and native mobile/desktop host framework composed cleanly as **Layer 2** atop **`@openagentsinc/effuse`** (**Layer 1**).

Every installed copy of `@openagentsinc/coalesce`, `@openagentsinc/effuse`, and `@openagentsinc/ui` bundles version-matched Markdown documentation offline inside `node_modules/@openagentsinc/{coalesce,effuse,ui}/docs/` so engineers and coding agents resolve authoritative APIs locally via `coalesce docs` or `node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs`.

## 2-Layer Subpath Architecture (`Coalesce -> Effuse`)

| Package Subpath | Layer | Target Runtime | Core Exports |
| --- | --- | --- | --- |
| `@openagentsinc/coalesce` | Layer 2 (Client-Safe Root) | Browser, iOS `WKWebView`, Android `WebView`, Desktop, Server | `PsionicService`, `AppleFmRecap`, `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort`, `ZeratulWorkbenchModel`, `readEmbeddedCoalescePage`, `fetchCoalescePageVisit`, `buildPrecognitionHeaders` (`0` `node:*` or server bytes) |
| `@openagentsinc/coalesce/server` | Layer 2 -> `@openagentsinc/effuse/server` | Node / Backend Server Only | `CoalesceApp.define`, `CoalescePage.define` (`__COALESCE_PAGE__` + `X-Coalesce`), `verifyCoaxPersistedCompat`, plus 100% of `@openagentsinc/effuse/server` |
| `@openagentsinc/coalesce/ai` | Layer 2 -> `@openagentsinc/effuse/ai` | Server, Paired Host & Edge | `makePsionicEffuseAiLayer`, `embedWithPsionic`, `classifyOrCompleteWithZealot`, plus 100% of `@openagentsinc/effuse/ai` (`Agent`, `Tool`, `runAgentLoop`, `streamAgentLoop`, `ToolApproval`, `Vector`) |
| `@openagentsinc/coalesce/testing` | Layer 2 -> `@openagentsinc/effuse/testing` | Vitest & `@anomaly/tear` | `CoalesceTearTestLayer`, Coax-synchronized `SimClock` (`makeSimClock`, `SimClockLayer`), plus all `@openagentsinc/effuse/testing` `*TestLayer` fakes |
| `@openagentsinc/ui` | Companion UI & GPU Kit | SSR HTML & Client Hydration | `ThemeSwitcher`, `applyColorTheme`, `RingGlyph`, `InlinePair`, `Row`, `RowList`, `InspectorCard`, `Advanced`, `SciFiFrame`, `GpuCanvas`, `PureGpuSceneWebHost` |

## Coalesce Core Guides (`@openagentsinc/coalesce/docs`)

1. [2-Layer Architecture (`architecture.md`)](./architecture.md) — Acyclic `CoalesceApp.define` -> `EffuseApp.define` composition, the 4 Coalesce pillars, and `0` server bytes in client and `PMU1` OTA bundles.
2. [GPU & 3D Architecture (`gpu-and-3d.md`)](./gpu-and-3d.md) — Tier 1 WebGPU `<GpuCanvas>`, Tier 2 zero-copy native Metal/Vulkan underlays, Tier 3 `PureGpuSceneWebHost`, and single-source `.coax` shaders.
3. [`#authority` Coax & `Effect-in-Coax` (`coax-authority.md`)](./coax-authority.md) — `0`-surviving-mutant `#authority` admission kernels, `#service`/`#layer`/`#provide`, `verifyCoaxPersistedCompat`, `<= 256 KiB` thread stack safety, and `OA3E` v3 PQ E2EE.
4. [3-Tier Psionic AI & Agents (`psionic-ai.md`)](./psionic-ai.md) — `PsionicService` (`LocalOnDevice` `FeZealotQ8`/Parakeet/`PQ4A` -> `PairedHost` -> `OpenAgentsCloud` `https://openagents.com/api/v1`) and `makePsionicEffuseAiLayer` over `@openagentsinc/effuse/ai`.
5. [Native Host Bridge (`native-bridge.md`)](./native-bridge.md) — `CoalesceHostPort` (`49` locked RPCs) and zero-base64 `psionic://shm/<slot>?gen=<u64>` `CSHM` binary slots across Swift 6, Kotlin 2 JNI, and Electron Desktop.
6. [`PMU1` Signed OTA & `PSB1` State Handoff (`ota-pmu1.md`)](./ota-pmu1.md) — Ed25519 `PMU1` content-addressed JS/CSS/WGSL bundles, `PSB1` continuation snapshots, and 2-strike `30 s` automatic rollback.
7. [Testing Coalesce Apps (`testing-coalesce.md`)](./testing-coalesce.md) — `CoalesceTearTestLayer`, Coax-synchronized `SimClock`, and `@anomaly/tear` GPU/SHM/OTA model tests.
8. [Upgrade & 2-Layer Migration Guide (`upgrade.md`)](./upgrade.md) — Upgrading from `0.1.0` to the `0.2.0` `Effuse <- Coalesce` 2-layer architecture, `coax compat`, and `PSB1` rollout rules.

## Layer-1 Full-Stack Web Guides (`@openagentsinc/effuse/docs`)

Coalesce inherits its HTTP kernel, SQLite/PostgreSQL/MySQL ORM, forward-only SQL migrations, 5-table durable workflows, auth guards, realtime broadcasting, and 34-field PII-scrubbed telemetry directly from `@openagentsinc/effuse`:

- [Effuse Master TOC (`../../effuse/docs/documentation.md`)](../../effuse/docs/documentation.md)
- [Lifecycle & Boot Validation (`../../effuse/docs/lifecycle.md`)](../../effuse/docs/lifecycle.md) · [Structure (`../../effuse/docs/structure.md`)](../../effuse/docs/structure.md) · [Configuration (`../../effuse/docs/configuration.md`)](../../effuse/docs/configuration.md) · [Services & Layers (`../../effuse/docs/services.md`)](../../effuse/docs/services.md)
- [Routing (`../../effuse/docs/routing.md`)](../../effuse/docs/routing.md) · [Resource Handlers & SSR (`../../effuse/docs/handlers.md`)](../../effuse/docs/handlers.md) · [Middleware (`../../effuse/docs/middleware.md`)](../../effuse/docs/middleware.md) · [Requests (`../../effuse/docs/requests.md`)](../../effuse/docs/requests.md) · [Responses (`../../effuse/docs/responses.md`)](../../effuse/docs/responses.md) · [Validation & Precognition (`../../effuse/docs/validation.md`)](../../effuse/docs/validation.md) · [Errors (`../../effuse/docs/errors.md`)](../../effuse/docs/errors.md)
- [Database (`../../effuse/docs/database.md`)](../../effuse/docs/database.md) · [Models (`../../effuse/docs/models.md`)](../../effuse/docs/models.md) · [Relationships (`../../effuse/docs/model-relationships.md`)](../../effuse/docs/model-relationships.md) · [SQL Migrations (`../../effuse/docs/migrations.md`)](../../effuse/docs/migrations.md) · [Queries (`../../effuse/docs/queries.md`)](../../effuse/docs/queries.md) · [Pagination (`../../effuse/docs/pagination.md`)](../../effuse/docs/pagination.md) · [Factories (`../../effuse/docs/factories.md`)](../../effuse/docs/factories.md)
- [Authentication (`../../effuse/docs/authentication.md`)](../../effuse/docs/authentication.md) · [Authorization (`../../effuse/docs/authorization.md`)](../../effuse/docs/authorization.md) · [Rate Limiting (`../../effuse/docs/rate-limiting.md`)](../../effuse/docs/rate-limiting.md)
- [Queues (`../../effuse/docs/queues.md`)](../../effuse/docs/queues.md) · [Durable 5-Table Workflows (`../../effuse/docs/workflows.md`)](../../effuse/docs/workflows.md) · [Scheduling (`../../effuse/docs/scheduling.md`)](../../effuse/docs/scheduling.md) · [Events (`../../effuse/docs/events.md`)](../../effuse/docs/events.md) · [Broadcasting (`../../effuse/docs/broadcasting.md`)](../../effuse/docs/broadcasting.md) · [Mail (`../../effuse/docs/mail.md`)](../../effuse/docs/mail.md) · [Notifications (`../../effuse/docs/notifications.md`)](../../effuse/docs/notifications.md) · [Storage (`../../effuse/docs/storage.md`)](../../effuse/docs/storage.md) · [Cache (`../../effuse/docs/cache.md`)](../../effuse/docs/cache.md) · [Localization (`../../effuse/docs/localization.md`)](../../effuse/docs/localization.md)
- [Provider-Agnostic AI Loop (`../../effuse/docs/ai.md`)](../../effuse/docs/ai.md) · [34-Field Tracing Policy (`../../effuse/docs/tracing.md`)](../../effuse/docs/tracing.md) · [Effuse Testing & `VirtualClock` (`../../effuse/docs/testing.md`)](../../effuse/docs/testing.md) · [Deployment (`../../effuse/docs/deployment.md`)](../../effuse/docs/deployment.md)

## Bundled UI & GPU Guides (`@openagentsinc/ui/docs`)

- [`@openagentsinc/ui` Overview (`../../ui/docs/documentation.md`)](../../ui/docs/documentation.md)
- [Themes & Typography (`../../ui/docs/themes.md`)](../../ui/docs/themes.md)
- [Components & Word Budgets (`../../ui/docs/components.md`)](../../ui/docs/components.md)
- [Tier 1 & Tier 2 `<GpuCanvas>` (`../../ui/docs/gpu-canvas.md`)](../../ui/docs/gpu-canvas.md)
- [Tier 3 Pure-GPU 3D Scenes (`../../ui/docs/pure-gpu-3d.md`)](../../ui/docs/pure-gpu-3d.md)
