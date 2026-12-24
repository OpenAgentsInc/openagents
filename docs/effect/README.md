# OpenAgents Effect v4 + `@effect/ui` Specifications

Design and execution specs for building OpenAgents' web frontend and cloud control plane with **Effect v4** and **`@effect/ui`** (no React) while keeping the compiled **Coax coder (`oa-worker` + `openagents/core/`)** as the single source of truth for agent execution across Web, Desktop, and Mobile.

## Documents

| Document | Scope |
| --- | --- |
| [`half-day-sprint.md`](half-day-sprint.md) | Time-boxed 4-hour feasibility sprint and Go/No-Go gate: wire a live `@effect/ui` streaming chat UI (`VirtualList` + `Markdown` + `Query.StreamService` + `DevTools` MCP) directly to the compiled `oa-worker` binary. |
| [`sprint-results.md`](sprint-results.md) | Completed sprint scorecard (**GO**), real measured E2E/browser/MCP/bundle results, and technical findings from [`apps/openagents-effect-spike/`](../../apps/openagents-effect-spike/README.md). |
| [`full-architecture.md`](full-architecture.md) | Target production architecture: Effect v4 control plane, long-lived Linux `oa-worker` sandbox bridge, canonical `openagents.chat.event.v2` / `mcworker-wire` schema mapping, `@effect/ui` frontend decomposition, deployment, phased rollout, and optional future Coax-to-WASM kernel. |
| [`../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md`](../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md) | **Effect in Coax, 3D-Centric Coax UI & Unified Coalesce Architecture (`2026-12-24`):** Takes the best of Effect v4 and `anomalyco/blood` (`v0.0.19`) into Coax (`#service`, `#layer`, `#provide`, `#fails` + `#transaction`, `#budget(heap_allocs = 0)`, `SimClock`, `.coax-store` `PURE` test memoization) and `coax/lib/ui_core/backend/gpu.coax` + `ui3d/*` inside [Coalesce](../mobile/coalesce-spec.md). |

## Core Decisions

1. **Keep Coax `oa-worker` as the sole agent engine.** Do not port the ~30k LOC of `#authority` permissions, compaction, prompt caching, sandboxing, subagents, or local Psionic integration into TypeScript. Run the compiled Linux `oa-worker` binary in sandboxes (and locally on Desktop) behind one framed wire contract.
2. **Use `@effect/ui` + `@effect/ui-kit` + Tailwind v4 for Web (no React).** Share one Effect v4 programming model (`Schema`, `Layer`, `Effect`, `Stream`, `HttpApi`, `Query.StreamService`) across server and browser, with deterministic `Story`/`Play` tests and agent-drivable MCP DevTools.
3. **Keep native Desktop (`apps/openagents-desktop/`) and iOS (`apps/ios/`).** Do not replace shipped native clients with `@effect/ui-native` (too early) or `expo/exact` (pre-1.0 with daily breaking changes). Web, Desktop, and iOS converge on the same cloud session protocol and event log.
4. **Defer Coax Core → WASM until earned.** A coding agent needs a Linux sandbox for `Bash`, `git`, and file edits anyway. Only extract `oa-worker`'s turn loop into a sans-I/O `wasm32` kernel if we later need zero-sandbox serverless turns.

## Pinned Baseline (as of 2026-12-02)

- **Effect:** `effect` `^4.2.0` (`effect/ui`, `effect/ui/html`, `effect/ui/kit`, `effect/ui/testing`, `effect/ui/html/testing`)
- **Effect UI DevTools:** `@effect/ui-devtools` `^4.2.0` (published on npm; `Effect-TS/ui` was archived and merged into core `effect` in v4.2.0).
- **Build & Styling:** Vite `^8`, Tailwind CSS v4 (`@tailwindcss/vite`), TypeScript `strict: true` + `exactOptionalPropertyTypes: true`.
- **Coax Coder Runtime:** `openagents/runtime/oa-worker.coax` (`mcworker-wire.coax` + `openagents.session.v1`) and `coax/web/api/account-chat-cloud-wire.coax` (`openagents.chat.event.v2`).
