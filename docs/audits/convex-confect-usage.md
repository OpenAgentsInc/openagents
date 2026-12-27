# Audit: Convex / Confect Usage

Date: 2026-12-26 · Scope: OpenAgents monorepo (`apps/web` Convex + Confect backend, web/server/sandbox/desktop/agent consumers, and `~/work/openagents.com` deploy lockstep)
*(Updated from initial Zeratul pass `f77f3884e2` to fix factual errors — date, `*.spec.ts` vs Vitest tests, React hooks, full-table scans, git remote — and add missing architecture, consumer, security, and operational findings.)*

## Summary

OpenAgents runs **self-hosted Convex** (`https://convex.openagents.com`, `convex ^1.51.0`) as its realtime cloud database and synchronization backend, fronted by **Confect `10.6.0`** (`@confect/core`, `@confect/server`, `@confect/js`, `@confect/cli`, `@confect/test`) to author the schema, middleware, queries, mutations, cron jobs, and HTTP routes in Effect v4.

The web frontend is **React-free** (`@effect/ui` + Effect v4) — there are **zero** `convex/react` `useQuery`/`useMutation` hooks anywhere in the repo. Instead, Convex is consumed across **six distinct transport layers**: `@confect/js` `WebSocketClient`, raw `convex/browser` `ConvexClient`, the server-side `ConvexAdminClient` HTTP RPC + WebSocket bridge, zero-codegen Node 24 sandbox/desktop relays, desktop/agent sync plugins, and backfill scripts.

---

## Inventory

### 1. Backend Surface (`apps/web/confect/` & `apps/web/convex/`)

| Layer | Files | LOC | Role |
|---|---:|---:|---|
| `apps/web/confect/tables/*.ts` | 63 | 2,016 | Canonical Effect Schema table + index definitions |
| `apps/web/confect/*.spec.ts` | 30 | 6,628 | **Confect API contract specs** (`FunctionSpec` / `GroupSpec`), *not* Vitest unit tests |
| `apps/web/confect/*.impl.ts` | 30 | 20,737 | Effect v4 function implementations (`FunctionImpl`) |
| `apps/web/confect/shared/*.ts` | 13 | 7,178 | Shared domain logic (`credits.ts`, `schemas.ts`, `desktopExecInternal.ts`, `desktopHostsInternal.ts`, `memory.ts`, `conversationAccess.ts`, `e2eeSync.ts`, `explorerSchemas.ts`, `mesh*`, `swarmTelemetry.ts`, `teamAccess.ts`, `traces.ts`) |
| `apps/web/confect/middleware/` | 2 | ~160 | `RequireAccount.{spec,impl}.ts` (JWT + `revokedSessions` enforcement) |
| `apps/web/confect/{auth,crons,http}.ts` | 3 | ~680 | Option A1 custom RS256 JWT auth, 9 daily crons, 11 HTTP routes |
| `apps/web/confect/_generated/**/*.ts` | 101 | — | Codegen output (`convexSchema.ts`, `schema.ts`, `refs.ts`, `services.ts`, `docs.ts`, `id.ts`, `spec.ts`, `tables/*`, `registeredFunctions/*`) |
| `apps/web/convex/*.ts` | 35 | — | Thin Convex entrypoint re-exports of `../confect/_generated/registeredFunctions/*`, plus `schema.ts` (1-line re-export), `auth.config.ts`, `convex.config.ts` (`defineApp()`), `crons.ts`, `http.ts` |

### 2. Function Breakdown (348 Total Functions across 30 Modules)

- **`publicQuery`: 42** · **`publicMutation`: 54** (96 public functions; **100% protected by `RequireAccount`**)
- **`internalQuery`: 102** · **`internalMutation`: 150** (252 internal functions; server/admin/cron/HTTP-router only)
- **`publicAction`: 0** · **`internalAction`: 0** (all external I/O stays in the Effect web server rather than Convex actions)

Largest modules by function count: `snapshots` (45: 1 pubQ, 16 intQ, 28 intM), `accounts` (28), `teams` (20), `encryptionKeys` (18), `mesh` (18), `providerAccounts` (18), `explorer` (15), `conversations` (13), `traces` (13), `agentRuntimes` (12), `analytics` (12), `browserSessions` (11), `desktop` (11), `gateway` (11), `publicProjects` (11).

### 3. Schema Domains (63 Tables in `apps/web/confect/tables/`)

- **Accounts, Auth & Billing (9):** `accounts`, `accountBalances`, `creditGrants`, `creditLedger`, `referralStats`, `devices`, `revokedSessions`, `authRateLimits`, `teams` / `teamMembers` / `teamInvitations` (12 with teams).
- **Conversations, Turns & Sync (7):** `conversations`, `turns`, `turnEvents`, `streamDeltas`, `syncOperations`, `playgroundCheckpoints`, `sharedSessionSnapshots`.
- **E2EE, KMS & Cloud Mirror (6):** `accountKeyEpochs`, `deviceKeyBundles`, `tenantEncryptionKeys`, `cmkConfigurations`, `cloudMirrorKeyRings`, `cloudMirroredSessions`.
- **Desktop Fleet & Remote Exec (6):** `desktopHosts`, `desktopGrants`, `desktopExecs`, `desktopExecOps`, `desktopControlCommands`, `desktopAudit`.
- **Explorer & Settlement Ledger (7):** `explorerActors`, `explorerTransactions`, `explorerTransactionLegs`, `explorerTransactionSealedMeta`, `explorerAggregateRollups`, `explorerIngestionCursors`, `explorerRoyaltyLedger`.
- **Mesh, Fleet & Gateway v1 (8):** `meshApiKeys`, `meshCacheAffinities`, `meshSwarmPylons`, `fleetBackendHealth`, `fleetTcoWakeupState`, `gatewayAutoRecharge`, `gatewayTaskBudgets`, `gatewayUsageReceipts`.
- **Agents, Projects & Environments (5):** `agentRegistrations`, `agentRuntimes`, `agentDeviceCodes`, `publicProjects`, `environments`.
- **Vaults, Integrations & Memory/Traces (12):** `providerAccounts`, `providerAccountSecrets`, `githubStatus`, `githubTokens`, `mcpCredentials`, `browserSessions`, `webhookDeliveries`, `memoryFacts`, `memoryEvents`, `atifTraces`, `atifTraceUploads`, `atifTraceUploadChunks`, `prFixIterations`.

### 4. Authentication, HTTP Router, Crons & Storage

- **Auth (`apps/web/confect/auth.ts` & `middleware/RequireAccount.impl.ts`):** Option A1 custom `RS256` JWT (`applicationID: "openagents-sync"`, issuer `OA_SYNC_JWT_ISSUER` / `https://openagents.com`, JWKS `OA_SYNC_JWKS_URL` / `https://openagents.com/.well-known/jwks.json`) minted by `POST /api/auth/sync-token`. `RequireAccount` validates `sub` prefix (`acct_` or `wos_`), extracts `sid`/`trust`/`email`/`orgId`, and checks `revokedSessions` via `by_sid` on every query/mutation/action.
- **HTTP Router (`apps/web/confect/http.ts`, 11 routes):**
  - Public: `GET /health`
  - Internal (10 routes, guarded by constant-time `OA_CONVEX_INTERNAL_SECRET` via `x-oa-convex-secret` or `Authorization: Bearer ...`, failing closed with `503` when unconfigured):
    - `/internal/revoke-session`
    - `/internal/projections/account-balance`, `/internal/projections/referral-stats`
    - `/internal/analytics/export-turns`, `/internal/analytics/export-desktop-audit`, `/internal/analytics/stats`
    - `/internal/auth-rate-limit/magic-start`, `/internal/auth-rate-limit/magic-verify/{check,fail,reset}`
- **Scheduled Crons (`apps/web/confect/crons.ts`, 9 daily jobs, 03:00–04:50 UTC):** Expired `syncOperations`, stale `revokedSessions`, orphaned `streamDeltas`, empty draft `conversations`, expired pending provider OAuth flows, expired `webhookState`, expired `mcpCredentials`, auto-settle inactive `conversations`, and expired `sharedSessionSnapshots`. Plus 9 `Scheduler` calls for batched cascade deletes (`conversations.impl.ts`) and cron batch continuations (`maintenance.impl.ts`).
- **Convex File Storage (`Id("_storage")`):** Used for large payloads in `events` (`blobStorageId`), `shares` (`blobStorageId`), and `desktop` (`stdoutStorageId`), with offload guardrails in `apps/web/src/sandbox/convex-client.ts` (`>128 KiB` events, `>64 KiB` checkpoints, `>256 KiB` desktop stdout) and 250 ms `StreamDeltaBatcher` coalescing.

### 5. Consumer Topology Across the Monorepo (6 Transport Layers)

1. **Web Client — Confect WS (`apps/web/src/client/services/ConvexClientLayer.ts`, `SharedCloudLayers.ts`, `E2eeSecurityClient.ts`, `client/queries/{SessionStream,WorkspaceQueries,ProviderAccountQueries}.ts`):** Uses `@confect/js` `WebSocketClient` inside an Effect `Scope` with automatic `/api/auth/sync-token` JWT caching/refresh (60 s safety margin) and desktop bridge token override.
2. **Web Client — Raw `convex/browser` (`apps/web/src/client/services/AppConvexLiveConnection.ts`):** Uses `ConvexClient` from `convex/browser` with manual string `makeFunctionReference(...)` definitions (`conversations:list`, `snapshots:getSessionSnapshot`, `accounts:getCreditStatus`, `teams:list`, `desktop:listHosts`, etc.).
3. **Web Server Admin RPC (`apps/web/src/server/ConvexAdminClient.ts`):** Posts to `${CONVEX_URL}/api/{query,mutation,action}` using `Authorization: Convex <deployKey>` (or `Convex <deployKey>:<base64(identity)>` for `actingAsAccountId`), plus `@confect/js` `WebSocketClient` for reactive `watchDesktopExec`. Imported by **25+ server stores/services** (`CreditLedgerService`, `SessionEventStore`, `TeamProjectStore`, `DesktopHostHub`, `ProviderAccountService`, `GatewayV1Service`, `MeshService`, `ExplorerLedgerService`, `EncryptionKeyService`, `AgentSelfRegistrationService`, `AgentDeviceAuthService`, `AgentRuntimeStore`, `BrowserSessionVault`, `CloudMirrorStore`, `MemoryLedgerStore`, `TraceArchiveStore`, `SharedSessionStore`, `GitHubConnectionStore`, `GitHubWebhookService`, `RateLimitService`, `StatusTelemetryService`, `SessionUploadStore`, `ConversationImportUploadStore`, `apps/web/src/mcp/CredentialVault.ts`, etc.).
4. **Sandbox & Standalone Relays (`apps/web/src/sandbox/convex-client.ts`, `apps/web/src/standalone/desktop-host-bridge/relay-convex.ts`):** Zero-codegen Node 24 (`--experimental-strip-types`) clients using `convex/browser` `ConvexClient` + string function paths so `Dockerfile.sandbox` and standalone CLIs do not depend on `confect/_generated/*`.
5. **Desktop & Agent (`packages/agent/src/convexSyncPlugin.ts`, `apps/desktop/src/main/psionic/desktopHostSwarmSync.ts`, `apps/desktop/src/main/windows/csp.ts`, `packages/shared/src/openagents-mode.ts`):** `openagents.convex-sync` Effect plugin for session/turn projection, ~3 s debounced desktop host heartbeat + sanitized BEP-52 `swarmSummary` sync, CSP allowances, and local/cloud mode toggles.
6. **Backfill Scripts:** `apps/web/scripts/backfill-session-events-kms.ts` (`pnpm --dir apps/web backfill:kms`) and `scripts/explorer-backfill.ts` (`#15020` `EX-03`).

### 6. Build, Diagnostics, Tests & Deployment

- **Dependencies (`apps/web/package.json`):** `@confect/{cli,core,js,server,test}` pinned to `10.6.0`; `convex ^1.51.0`; `convex-helpers ^0.1.137`; `convex-test ^0.0.75`.
- **Typechecking & Effect Diagnostics:**
  - `pnpm --dir apps/web check` runs `NODE_OPTIONS=--max-old-space-size=6144 tsc --noEmit && tsc --noEmit -p confect/tsconfig.json && tsc --noEmit -p convex/tsconfig.json`.
  - Root `pnpm effect:diagnostics:confect` runs `@effect/language-service` over `apps/web/confect/tsconfig.json` with `ignoreEffectWarningsInTscExitCode: false` and `ignoreEffectErrorsInTscExitCode: false`.
- **Testing:** `apps/web/package.json` `test` explicitly excludes Confect specs (`--exclude 'confect/**/*.spec.ts'`). Actual backend tests live in **23 Vitest suites** under `apps/web/src/tests/*.test.ts` powered by `@confect/test` (`TestConfect`) and `convex-test` (`convexTest`).
- **Deployment (`DEPLOY.md §2`):** Self-hosted Convex is deployed from sibling repo `~/work/openagents.com` (`vendor/openagents`) using **Convex-before-Vercel lockstep**:
  `CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config" pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` before pushing `openagents.com` to `origin/main`.

---

## Findings

### Strengths
1. **Single source of truth for schema & Effect types** — all 63 tables live in `apps/web/confect/tables/`, generating both `convex/schema.ts` and typed Effect services (`DatabaseReader`, `DatabaseWriter`, `Storage`, `Scheduler`).
2. **100% auth coverage on public surface** — every single one of the 96 `publicQuery`/`publicMutation` functions enforces `RequireAccount` (RS256 JWT + `revokedSessions` check), and all 10 `/internal/*` HTTP endpoints fail closed with constant-time secret verification.
3. **Zero Convex actions** — keeping all external HTTP/KMS/Stripe/LLM calls in the Effect server eliminates Convex action timeout/retry complexity while keeping database transactions fast and deterministic.
4. **Mature payload guardrails** — `sandbox/convex-client.ts` enforces 250 ms stream-delta batching and automatic `_storage` offloading (`>128 KiB` events, `>64 KiB` checkpoints, `>256 KiB` stdout).
5. **Strong indexed read discipline overall** — 478 `.index(...)` calls, 264 `.first()`, and 99 `.take()` calls across `confect/*.impl.ts` and `shared/*.ts`, backed by 23 `@confect/test` / `convex-test` suites.

### Risks / Gaps
1. **High — Unbounded full-table `.collect()` scans (will hit Convex's 16 MiB / 32k-doc transaction read limit):**
   - `apps/web/confect/accounts.impl.ts:1177-1204, 1275-1289`: `getNetworkUsageSummary` (a **`publicQuery` callable by any logged-in user**!), `getNetworkUsageSummaryInternal`, and `getModelDailyNetworkSpendInternal` each scan the entire `creditLedger` table via `.index("by_creation_time").collect()`. `getUsageSummary` (`:1248-1256`) and `getUsageSummaryInternal` (`:1150-1157`) also `.collect()` all historical `creditLedger` rows per account without a time bound.
   - `apps/web/confect/analytics.impl.ts:283-333`: `getStats` executes **10 concurrent full-table `.index("by_creation_time").collect()` scans** (including `conversations`, `turns`, `turnEvents`, `desktopAudit`) solely to read `.length`.
   - `apps/web/confect/maintenance.impl.ts:166-184`: `cleanupEmptyDraftConversations` (daily cron `45 3 * * *`) `.collect()`s every `conversations` row and executes N+1 queries on `turns` and `turnEvents` inside the loop.
2. **Medium — Untyped string function paths & dual browser client SDKs:**
   - The browser maintains two parallel Convex client layers (`@confect/js` `WebSocketClient` in `ConvexClientLayer.ts` vs raw `convex/browser` `ConvexClient` + manual `makeFunctionReference` strings in `AppConvexLiveConnection.ts`).
   - `ConvexAdminClient.ts` (used by 25+ server stores) also passes raw string paths (`"accounts:getBalance"`) and untyped `Record<string, unknown>` args, bypassing Confect's generated `refs` and allowing silent arg/return drift until runtime or integration tests catch it.
3. **Medium — Pervasive silent in-memory fallback across 25+ server services:**
   - Not just `AgentSelfRegistrationService` — almost every server store calling `resolveConvexAdminEnv()` (`CONVEX_URL` + `CONVEX_DEPLOY_KEY`) silently degrades to `mode: "memory"` when either env var is unset or malformed. A misconfigured production deployment could silently drop writes across billing, vaults, and sessions.
4. **Medium — No `confect:codegen` drift check in `apps/web` `verify`:**
   - `pnpm --dir apps/web verify` typechecks `confect/` and `convex/`, but does not run `confect:codegen` and verify a clean `git diff --exit-code apps/web/confect/_generated apps/web/convex`.
5. **Low — Unused direct dependency & caret version ranges:**
   - `convex-helpers ^0.1.137` in `apps/web/package.json` has **zero imports** anywhere in the monorepo (and is not required as a transitive dependency of `@confect/*` in `pnpm-lock.yaml`).
   - `convex ^1.51.0` and `convex-test ^0.0.75` use caret ranges while `@confect/*` is pinned at `10.6.0`; minor Convex bumps can subtly diverge from Confect's codegen/runtime assumptions.
6. **Low — Uneven direct test coverage across the 30 modules & cross-repo deploy friction:**
   - While 23 Vitest files test Convex/Confect behavior, newer/auxiliary modules (`analytics`, `cloudMirror`, `explorer`, `maintenance`, `shares`) have thinner direct `convex-test` coverage than core accounts/conversations/desktop/e2ee modules.
   - `apps/web/{convex,confect}` lives in `openagents` while deploys execute from `~/work/openagents.com` (`DEPLOY.md §2`), requiring strict Convex-before-Vercel discipline on every schema or function change.
7. **Low — High TypeScript heap footprint (`--max-old-space-size=6144`):**
   - 63 tables + 348 Effect-typed Confect functions + `@effect/language-service` require a 6 GiB Node heap for `apps/web` `check` and root `effect:diagnostics:confect`.

---

## Recommendations

1. **Eliminate full-table `.collect()` scans (Priority 1):**
   - Replace `creditLedger` full scans in `getNetworkUsageSummary*` and `getModelDailyNetworkSpendInternal` with incremental daily/network rollup tables (updated inside `credits.ts` on grant/debit) or bounded cursor/date-indexed queries; restrict `getNetworkUsageSummary` to pre-aggregated counters.
   - Replace `analytics.getStats`'s 10-table `.collect().length` with maintained aggregate counters or bounded paginated sampling.
   - Convert `maintenance.cleanupEmptyDraftConversations` to a batched cursor query (`.take(BATCH_SIZE)` + `Scheduler` continuation, matching the other `maintenance.impl.ts` cleanup jobs) and index draft status/updated time.
2. **Add a single production fail-closed guard for Convex env wiring (Priority 1):**
   - Assert at server boot (in `createServerLayer.ts` / hosted entrypoint) that `resolveConvexAdminEnv()` is non-null whenever hosted/production mode is active, rather than relying on per-service memory fallbacks.
3. **Consolidate typed function references (Priority 2):**
   - Add a typed wrapper helper on `ConvexAdminClient` driven by `confect/_generated/refs` (or `FunctionReference` types) and evaluate migrating `AppConvexLiveConnection.ts` onto `ConvexClientLayer.ts` (`@confect/js` `WebSocketClient`) to remove duplicate browser connection management.
4. **Add `confect:codegen` drift check & dependency hygiene (Priority 2):**
   - Remove unused `convex-helpers` from `apps/web/package.json` (verify `pnpm --dir apps/web verify` still passes) and pin `convex` / `convex-test` to exact versions alongside `@confect/*`.
   - Add a `--check` codegen drift step to `apps/web` `verify` (or a dedicated `check:confect` script).
5. **Expand `convex-test` coverage for under-tested modules (Priority 3):**
   - Add targeted `@confect/test` suites for `maintenance` cron batching, `analytics` pagination/stats, `cloudMirror`, and `shares` expiry cleanup.

## Verdict

The Confect + Convex architecture is well-structured — single schema source of truth across 63 tables, 100% `RequireAccount` coverage across all 96 public functions, fail-closed internal HTTP routes, zero Convex actions, and strong client/sandbox storage-offload guardrails. The highest-leverage follow-ups are **removing the full-table `.collect()` scans in `accounts`, `analytics`, and `maintenance`** (which will hit Convex read limits as usage grows), **adding a production fail-closed guard against silent `mode: "memory"` fallbacks**, and **dropping the unused `convex-helpers` dependency + adding a `confect:codegen` drift check**.
