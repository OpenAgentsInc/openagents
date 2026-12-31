# Architecture (`apps/web` & `openagents.com`)

`apps/web` is the Web UI and Cloud Control Plane for OpenAgents, built on **Effect `4.2.0`**, **`@openagentsinc/server-core`**, **`@openagentsinc/coalesce`**, and **`@effect/ui`** (zero React, zero Convex/Confect), backed by **PostgreSQL 17** (`khala-sync-pg` in production/staging) and **SQLite** (`sqlite://` in local/self-hosted dev).

---

## 1. Boundary: What Lives Here vs. `OpenAgentsInc/openagents.com`

| Concern | Repository | Runtime |
| --- | --- | --- |
| Agent loop (`PsionicEngine`, `Zeratul`), tools, `#authority` permissions, compaction, prompt caching, subagents, Effuse SQL catalog (`63` tables), `/_effuse/ws` live queries, `/api/sync/*` RPCs, Pure-GPU Desktop & Mobile | **`OpenAgentsInc/openagents` (this repo)** | Effect v4 + Effuse + Coalesce (`apps/psionic-code`, `apps/psionic-desktop`, `apps/psionic-mobile`, `apps/web`) |
| Hosted WorkOS adapter, Cloud Run `OpenAgentsWebBackend` + `oa-sandbox-bridge` deployment manifests, Cloud SQL `khala-sync-pg` operations, Vercel CDN edge routing | `OpenAgentsInc/openagents.com` | Cloud Run (`OpenAgentsWebBackend`, `oa-sandbox-bridge`) + Cloud SQL PostgreSQL 17 (`khala-sync-pg`) + Vercel |

## 2. Deployment & Data Architecture (`#15139`)

- **Vercel Edge + Cloud Run `OpenAgentsWebBackend`:**
  - Static client assets (`/assets/*`) served from Vercel CDN; SSR HTML, Effect `HttpRouter` API routes (`/api/*`), `/api/sync/{query,mutate,blobs/*}`, and RFC 6455 `/_effuse/ws` live-query WebSockets served by `OpenAgentsWebBackend` (`createEffuseWebSyncRuntime`).
  - Mints short-lived pure-Node **RS256/EdDSA sync JWTs** (`SyncTokenService`, verified via `GET /.well-known/jwks.json` and SQL `revoked_sessions` checks). When `DATABASE_URL` is unset in local dev, server stores cleanly run on in-memory SQLite (`sqlite://:memory:`); production and staging fail closed unless a persistent PostgreSQL `DATABASE_URL` is configured.
  - Routes live cloud sandbox turns (`turn`, `approve`, `steer`, `stop`) to Cloud Run `oa-sandbox-bridge` (`OA_SANDBOX_BRIDGE_URL`).
- **Effuse SQL (`apps/web/src/server/db/` + `apps/web/database/schema/schema.sql`):**
  - 63 canonical SQL tables (`987` columns, `205` indexes) across Domains D1–D8: `accounts`, `account_balances`, `credit_grants`, `credit_ledger`, `daily_credit_rollups`, `referral_stats`, `teams`, `team_members`, `projects`, `public_projects`, `devices`, `revoked_sessions`, `conversations`, `turns`, `turn_events`, `stream_deltas`, `sync_operations`, `environments`, `github_status`, `github_tokens`, `mcp_credentials`, `browser_sessions`, `desktop_hosts`, `desktop_grants`, `desktop_execs`, `desktop_audit`, `storage_blobs`, and scheduled `Schedule` maintenance crons (`03:00–04:55 UTC`).
  - Forward-only SQL migrations (`effuse migrate --json`) with `afterCommit` `LiveQueryInvalidator` fan-out (`PostgresListenNotifyBackplane` / `InMemoryClusterBackplane`) and `BlobRegistryService` (`Storage` disk/GCS blobs).
- **Cloud Run Sandbox Bridge (`oa-sandbox-bridge` — `src/sandbox/bridge-server.ts`):**
  - Runs `PsionicEngine` inside an isolated Linux container (`Dockerfile.sandbox`).
  - Persists canonical `openagents.chat.event.v2` events, coalesced stream deltas, and durable turn checkpoints via `src/sandbox/cloud-sync-client.ts` (`/api/sync/query`, `/api/sync/mutate`, `/_effuse/ws`) with zero external sync SDKs.
- **Standalone Desktop Relay (`src/standalone/desktop-host-bridge/relay-effuse.ts`):**
  - Pure Node 24 single-file bundle (`public/desktop-host-bridge.mjs`) pairing local machines over `/api/sync/*` and `/_effuse/ws`.

## 3. Frontend & Realtime Sync (`@effect/ui` + `EffuseLiveClient`)

- `App` subscribes to `SessionStream` (`Query.StreamService`, backed by `createEffuseLiveClient` WebSocket subscriptions + IndexedDB `LocalCache` cold-boot hydration) and never copies streamed chunks into its own Model.
- `Transcript` renders virtualized rows with `h.lazy` on completed turns so streaming tokens only re-render the live tail row.
- `Composer`, `ApprovalCard`, `ThinkingBlock`, and `ToolCallPill` are isolated `@effect/ui` components so keystrokes and disclosure toggles never re-render the transcript.
