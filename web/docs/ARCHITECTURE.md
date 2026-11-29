# Architecture (`openagents.com`)

`openagents.com` is the Web UI and Cloud Control Plane for OpenAgents, built on **Effect v4**, **`@effect/ui`** (no React), and **Confect v10** on **self-hosted GCP Convex**, driving compiled **Coax `oa-worker`** binaries from `OpenAgentsInc/openagents`.

---

## 1. Boundary: What Lives Here vs. `OpenAgentsInc/openagents`

| Concern | Repository | Runtime |
| --- | --- | --- |
| Agent loop, tools, `#authority` permissions, compaction, prompt caching, subagents, `gitguard`, local Psionic Inkling, Lightning/referral ACID ledger (`oa_analytics`), native Desktop & iOS | `OpenAgentsInc/openagents` | Compiled Coax native (`oa-worker`, `oa-api`, `OpenAgents.app`, iOS) |
| Web UI (`@effect/ui` + `@effect/ui-kit` + Tailwind v4), SSR, Option A1 RS256 sync-token auth, Confect v1 operational schema & sync API, SSE/WebSocket fan-out, Cloud Run sandbox bridge (`oa-sandbox-bridge`) | **`OpenAgentsInc/openagents.com` (this repo)** | Effect v4 on Vercel (Web/SSR/API) + Self-Hosted GCP Convex (`oa-convex-1`) + Cloud Run `oa-sandbox-bridge` |

## 2. Deployment & Data Split

- **Vercel (`.vercel/output/` built by `scripts/build-vercel.mjs`):**
  - Static client assets (`/assets/*`) served from Vercel CDN.
  - SSR HTML + stateless Effect `HttpRouter` API routes served by `dist/server/index.js` (`HttpRouter.toWebHandler`) inside a streaming Node.js Function (Fluid Compute enabled).
  - Mints short-lived **Option A1 RS256 sync JWTs** (`SyncTokenService`, verified by Convex via `GET /.well-known/jwks.json`) and communicates with self-hosted Convex via `ConvexAdminClient` (`CONVEX_URL` + `CONVEX_DEPLOY_KEY`). When Convex env vars are unset (local dev or unprovisioned previews), server stores cleanly fall back to in-memory mode (`storageMode: "memory"`).
  - Routes live agent commands (`turn`, `approve`, `steer`, `stop`) to Cloud Run `oa-sandbox-bridge` (`OA_SANDBOX_BRIDGE_URL`).
- **Self-Hosted GCP Convex + Confect v1 (`oa-convex-1` in `us-central1`):**
  - Runs pinned `ghcr.io/convex/convex-backend` + `cloud-sql-proxy` backed by isolated Cloud SQL databases (`convex_prod` / `convex_staging`) and GCS S3-Interop buckets (`deploy/convex/`).
  - Canonical reactive operational store (`confect/tables/*`): `accounts`, `devices`, `revokedSessions`, `projects`, `conversations`, `turns`, `turnEvents`, `streamDeltas`, `syncOperations`, `environments`, `githubStatus`, `githubTokens`, `desktopHosts`, `desktopGrants`, `desktopExecs`, `desktopAudit`, and read-only HUD projections (`accountBalances`, `referralStats`).
  - Instant session revocation (`POST /internal/revoke-session`), monotonic timestamp-guarded balance/referral projections (`POST /internal/projections/{account-balance,referral-stats}`), and incremental analytics export (`GET /internal/analytics/{export-turns,export-desktop-audit,stats}`), all guarded by constant-time `OA_CONVEX_INTERNAL_SECRET`.
  - Daily encrypted `npx convex export` backups to `gs://openagentsgemini-db-backups/convex/production/` (`deploy/convex/backup-convex.sh`) and monthly automated restore drills into `oa-convex@staging` (`deploy/convex/restore-drill-staging.sh`, `oa-convex-restore-drill.timer`).
- **Cloud Run Sandbox Bridge (`oa-sandbox-bridge` — `src/sandbox/bridge-server.ts`):**
  - Runs the pinned Linux `oa-worker` + `gitguard` binary inside an isolated repo worktree.
  - Ephemeral provider credentials are injected via `0600` env files and unlinked immediately before any user command runs (matching `coax/lib/boat/sandbox-policy.coax`).
  - Persists canonical `openagents.chat.event.v2` events and durable turn checkpoints directly into Convex (`src/sandbox/convex-client.ts`) so Web, Desktop, and iOS share live reactive conversations with zero polling.
- **Cloud SQL `oa_analytics` Split (Money/Referral Authority & SQL Warehouse):**
  - Strict ACID financial settlement (`inference.credit`, `inference.promo_credit`, `referral.*`) remains authoritative in `OpenAgentsInc/openagents` + Cloud SQL `oa_analytics`.
  - `scripts/sync-oa-analytics-to-convex.mjs` projects monotonic balance & referral snapshots from `oa_analytics` into Convex (`accountBalances`, `referralStats`) for real-time HUD updates.
  - `scripts/export-convex-analytics.mjs` incrementally exports completed turns and desktop audit logs from Convex into `oa_analytics` (`analytics.convex_turn_summaries`, `analytics.convex_desktop_audit`, `analytics.convex_export_watermarks` — `deploy/convex/oa-analytics-tables.sql`).
  - `openagents.com` runtime has zero Postgres client dependencies; operational data lives exclusively in Convex (with in-memory dev fallback).
- **Local Development:**
  - `src/server/OaWorkerProcess.ts` spawns the local `oa-worker` binary (`OA_WORKER_BIN`, defaulting to `/Applications/OpenAgents.app/Contents/Resources/oa-worker`) with `OA_AGENT_PERMISSION_MODE=default` and `SSH_CONNECTION=1`, folded by `SessionHub` and streamed over SSE/WebSocket.

## 3. Wire Protocol Mapping (`mcworker-wire` ↔ `openagents.chat.event.v2`)

| Direction | `mcworker-wire.coax` Frame | Canonical Cloud Event / HTTP Endpoint |
| --- | --- | --- |
| Owner → Worker | `MWW_TASK` (`task`, `session`, `cwd`, `gated`, `model`, `effort`, `mode`) | `POST /api/sessions/:id/turn` → `CC_EV_STARTED` + `CC_EV_USER_MESSAGE` |
| Owner → Worker | `MWW_ANSWER` (`answer`, `ticket`, `option?`, `why?`) | `POST /api/sessions/:id/approve` → `CC_EV_APPROVAL` |
| Owner → Worker | `MWW_STEER` (`steer`, `id`, `turn?`) | `POST /api/sessions/:id/steer` |
| Owner → Worker | `MWW_STOP` / `MWW_INTERRUPT` | `POST /api/sessions/:id/stop` → `CC_EV_CANCELLED` |
| Owner → Worker | `MWW_RECALL` (`recall: [{task, reply}]`) | Rehydrates a fresh sandbox `oa-worker` from Convex turn history |
| Worker → Owner | `MWW_THOUGHT` / `MWW_REPLY` | `CC_EV_THINKING_DELTA` / `CC_EV_TEXT_DELTA` (`streamDeltas` + `turnEvents`) |
| Worker → Owner | `MWW_COMMAND` / `MWW_VIEW` | `CC_EV_TOOL_CALL` + `CC_EV_TOOL_RESULT` |
| Worker → Owner | `MWW_ASK` | Non-blocking command-started progress notice (NOT an approval gate) |
| Worker → Owner | `MWW_PERMIT` (`ticket`, `question`, `title`, `command`, `options`) | Blocking `CC_EV_APPROVAL` (`pending`) rendered by `ApprovalCard` |
| Worker → Owner | `MWW_TODOS` / `MWW_META` / `MWW_STATS` | `TodosPanel`, session title, `CC_EV_USAGE` (TTFT + tok/s) |
| Worker → Owner | `MWW_ENDED` (`ending`, `text`) | `CC_EV_COMPLETED` / `CC_EV_FAILED` / `CC_EV_CANCELLED` |

## 4. Frontend Decomposition (`@effect/ui`)

- `App` subscribes to `SessionStream` (`Query.StreamService`, backed by Convex WebSocket subscriptions + `LocalCache` cold-boot hydration) and never copies streamed chunks into its own Model.
- `Transcript` renders `@effect/ui-kit`'s `VirtualList` (`contentAlignment: "end"`, `followEnd: true`) with `h.lazy` on completed rows so streaming tokens only re-render the live tail row.
- `Composer`, `ApprovalCard`, `ThinkingBlock`, and `ToolCallPill` are isolated `Html.component`s so keystrokes and disclosure toggles never re-render the transcript.
- Heavy imperative IDE widgets (syntax-highlighted diffs, CodeMirror, xterm.js) are added via `@effect/ui` `Mount` wrappers or `Html.customElement` inside `Component.lazy` chunks.

## 5. Completed Phases

1. **Phase 0:** Local `oa-worker` Effect bridge, `@effect/ui` streaming chat UI, `Story.explore` + `Play` + SSR tests, Vercel Build Output API v3 adapter.
2. **Phase 1–2:** Multi-tenant WorkOS + bearer auth, lazy-loaded IDE panes (`DiffTab`, `FileViewerTab`, `TerminalTab`, `SubagentsTab`), checkpoints, Environments, GitHub OAuth, Desktop Host Relay, Cloud Run `oa-sandbox-bridge`.
3. **Phase 3–4:** Self-hosted GCP Convex (`oa-convex-1`), Confect v10 domain schema & functions, Option A1 RS256 sync-token auth, reactive WebSocket subscriptions, direct sandbox-to-Convex streaming.
4. **Phase 5A (Data & Ops):** Monotonic balance/referral projections (`oa_analytics` → Convex), incremental analytics export (Convex → `oa_analytics`), idempotent historical backfill CLI, automated monthly staging restore drill, and complete retirement of legacy Postgres runtime dependencies from `openagents.com`.
