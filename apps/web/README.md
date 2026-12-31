# OpenAgents `@effect/ui` Web App & Effuse Control Plane (`apps/web/`)

Part of the unified root MITNC-1.0 TypeScript / Effect v4 / `@effect/ui` / `@openagentsinc/server-core` pnpm workspace in `OpenAgentsInc/openagents` (`@openagentsinc/web`).

This package builds:
1. **OpenAgents Web & Self-Hostable Control Plane** (`pnpm --dir apps/web dev`, `pnpm build:web` -> also consumed by thin hosted shell `OpenAgentsInc/openagents.com` on Cloud Run `OpenAgentsWebBackend` + PostgreSQL 17 `khala-sync-pg`)
2. **Effuse SQL Schema, `/_effuse/ws` Live Queries & `/api/sync/*` RPCs** (`src/server/db/`, `database/schema/schema.sql`, `src/server/domains/`, `src/server/routes/effuseSyncRpcRoutes.ts` — 63 tables across SQLite and PostgreSQL 17, zero Convex/Confect dependencies)
3. **Effect MCP 2026 Server, Standalone Relays & Open Sandbox Runtime** (`src/mcp/`, `src/standalone/`, `src/sandbox/`, `Dockerfile.sandbox`)

Shared packages live at the repo root under `packages/` (`@openagentsinc/server-core`, `@openagentsinc/coalesce`, `@openagentsinc/shared`, `@openagentsinc/ui`, `@openagentsinc/agent`, `@openagentsinc/voice`, `@openagentsinc/effect-acp`, `@openagentsinc/wallet`, `@openagentsinc/trace-seller`).

## Self-Host Quickstart (Zero Cloud Accounts Required)

```sh
pnpm install               # from repository root
pnpm --dir apps/web dev    # http://127.0.0.1:5173 (local sandbox + in-memory SQLite or DATABASE_URL)
```

## Verification Gates

```sh
pnpm check:packages && pnpm test:packages
pnpm --dir apps/web verify # standalone + check + check:ui + check:arch + check:docs + check:public-boundary + test + build
pnpm --dir apps/web eval:ade
```
