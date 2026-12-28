# 04 — Infrastructure Sovereignty: Retiring Convex & Confect onto Effuse + Coalesce (Epic `#15140`)

**Core Objective:** Retire **100% of self-hosted Convex (`convex ^1.51.0`, GCE `oa-convex-1`, `convex.openagents.com`) and Confect (`@confect/* 10.6.0`, `apps/web/{confect,convex}/`)** across `OpenAgentsInc/openagents` and `OpenAgentsInc/openagents.com`, consolidating onto our own pure Effect `4.2.0` stack — **`@openagentsinc/effuse` (Layer 1)** + **`@openagentsinc/coalesce` (Layer 2)** — backed directly by existing **Cloud SQL PostgreSQL 17 (`khala-sync-pg`)** in staging/prod and **`node:sqlite`** in local dev/tests.

---

## 1. What Is Effuse (and How Does It Relate to Coalesce)?

**Effuse (`@openagentsinc/effuse`, [effuse.openagents.com](https://effuse.openagents.com/))** is OpenAgents' greenfield, batteries-included **Effect `4.2.0` full-stack web framework** (*"Laravel for Effect v4"*). Its sole runtime dependency is `"effect"` — zero React, zero `AsyncLocalStorage`, zero Coax, zero Psionic, and zero native mobile/desktop code. *(It is completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in [docs/mobile/effect-native-audit.md](../mobile/effect-native-audit.md).)*

Effuse gives any TypeScript application a complete, explicit `Context.Service` + `Layer` backend & web runtime out of the box:
- **HTTP & React-free SSR/SPA:** `EffuseApp.define()`, resource routing, middleware, `Effect.Schema` validation + regex-free `precognitive(schema)`, and `EffusePage.define` SSR on `effect/ui/html`.
- **Unified SQL & ORM:** One `Db` + `Model` + forward-only `Migrations` API running on **PostgreSQL 17** in staging/prod and **`node:sqlite`** locally/in tests (plus MySQL).
- **Realtime & Background Execution:** RFC 6455 `/_effuse/ws` WebSockets, `afterCommit` `LiveQuery` + `BroadcastBackplane` (PG `LISTEN/NOTIFY` / Redis), `Queue`, `Schedule` crons, and 5-table durable `Workflow` replay.
- **Security, Storage & AI:** Unified `Auth`/`Guard`/`Policy`, IPv6 `/64` `RateLimit`, S3/GCS SigV4 `Storage` (GET + presigned PUT), 34-field PII-scrubbed `Telemetry`, provider-agnostic `@openagentsinc/effuse/ai`, and deterministic `VirtualClock` test fakes (`@openagentsinc/effuse/testing`).

**How Effuse and Coalesce fit together:** **Effuse is Layer 1** (pure web, SQL, realtime, workflows, AI — usable standalone for any backend/web app). **Coalesce is Layer 2** ([02-surfaces-and-coalesce.md](./02-surfaces-and-coalesce.md)), composing directly on top of Effuse when an app also needs Tier 1–3 GPU UI, `#authority` Coax C11/shaders, native mobile/desktop bridges, or 3-tier `PsionicService` ML.

---

## 2. Why Retiring Convex & Confect Is High-Leverage Now

Our full codebase audit (`24baa82980`, [2026-12-28-convex-confect-to-effuse-coalesce-migration-audit.md](../audits/2026-12-28-convex-confect-to-effuse-coalesce-migration-audit.md)) proved that Convex/Confect is now pure overhead standing between `OpenAgentsWebBackend` and a PostgreSQL 17 database we **already own**:

| What We Retire (`EC-M5`) | Exact Audited Footprint | What Replaces It (`Effuse` + `Coalesce`) |
| :--- | :--- | :--- |
| **Convex + Confect Backend** | `63` tables, `205` B-tree indexes (`0` vector/search), `31` modules, `348` functions (**`0` actions**), `11` `/internal/*` routes, `9` crons, `137` generated files | One unified **`@openagentsinc/effuse` SQL `Db`** (`khala-sync-pg` PG17 in staging/prod; `node:sqlite` locally) + forward-only migrations + `Model.define` + `Schedule` + `Queue` |
| **Duplicate Server Stores & Extra Hop** | `252` internal HTTP RPC wrappers + `25` bespoke `makeMemory`/`makeConvex` dual server stores | Direct zero-hop in-process Effect `4.2.0` domain services (`Context.Service` + `Layer.effect`); `0` duplicate `makeMemory` stores |
| **Fragmented Client Transports** | `292` touchpoint files across `6` transport layers (including **2 duplicate browser SDKs** `@confect/js` + `convex/browser`) | Single zero-`node:*` **`EffuseLiveClient` + `EffuseRpcClient`** over RFC 6455 `/_effuse/ws` + typed HTTP RPC |
| **Transaction & Heap Cliffs** | Convex `16 MiB` / `32k`-doc `.collect()` cliff + `6 GiB` `tsc` heaps + `7` external npm packages (`@confect/*`, `convex*`) | Streaming SQL cursors, SQL `GROUP BY` rollups (`daily_credit_rollups`), `SERIALIZABLE` `40001` retry, fast `@effect/tsgo` builds |
| **Two-Repo Deploy Lockstep & GCE VM** | GCE `oa-convex-1` Docker/LB fleet + stateless Vercel `index.func` + fragile `Convex-before-Vercel` lockstep | Single stateful **Cloud Run `OpenAgentsWebBackend`** (`900 s` timeout, `2..25` instances) serving SSR, `/api/*`, and `/_effuse/ws` directly |

---

## 3. Clean 2-Layer Target Architecture (`Coalesce → Effuse`)

```mermaid
flowchart TB
    CLIENTS["All Clients (Single SDK: EffuseLiveClient + EffuseRpcClient)<br/>Coalesce Web · Psionic Code Daemon · Electron/Pure-GPU Desktop · Linux Sandbox · Mobile"]
    CR["Stateful Cloud Run Origin (OpenAgentsWebBackend)<br/>SSR (CoalescePage) · /api/* HTTP · /_effuse/ws (RFC 6455) · Auth (Session/OA3E/PAT)"]

    subgraph L2["Layer 2: @openagentsinc/coalesce (Optional GPU / Coax / ML Layer)"]
        COAL["@openagentsinc/ui + Tier 1-3 GPU · #authority Coax C11 · 3-Tier PsionicService"]
    end

    subgraph L1["Layer 1: @openagentsinc/effuse (Zero Coax/Psionic Deps — 100% Web/Data Core)"]
        DB["Effuse Db (PG17 Unix Socket Pool Semaphore + SERIALIZABLE 40001 Retry / node:sqlite)"]
        RT["LiveQuery (afterCommit + Digest) + BroadcastBackplane (Redis/PG) + Private Stream Channels"]
        ST["Storage (GCS S3-Interop SigV4 GET & Presigned PUT + storage_blobs) + Schedule + Queue"]
    end

    PG["Cloud SQL PostgreSQL 17 (khala-sync-pg) — Legacy _id & OA3E v3 AAD Preserved 100%"]
    GCS["GCS Bucket (S3-Interop SigV4 Blobs >64-256 KiB)"]

    CLIENTS <--> CR
    CR --> L2
    CR --> L1
    DB <--> PG
    RT <--> PG
    ST <--> GCS
```

---

## 4. Seven Audited Gaps (`G1–G7`) — Hardened First Before Any Cutover

1. **`G1` (PG17 Pool & `SERIALIZABLE` Conservation):** Added connection pool semaphore, Cloud SQL Unix domain socket support, automatic `40001` serialization retry (proving exact USD credit conservation under concurrent debits via `@anomaly/tear`), and streaming SQL cursors. *(Shipped in `EC-M0` `3a8340cf8c`.)*
2. **`G2` (Resilient Single Client SDK):** Added exponential backoff + full-jitter auto-reconnect on `EffuseLiveClient`, `lastKnownDigest` live-query replay, client `Ping` keepalive, async token refresh, and shared zero-`node:*` `EffuseRpcClient`. *(Shipped in `EC-M0` `3a8340cf8c`.)*
3. **`G3` (`streamDeltas` vs `LiveQuery` Separation):** High-frequency `250 ms` token/reasoning chunks flow over `channels.private("conversations.{id}.stream")` (`< 4 KiB` frames / Redis backplane), reserving SQL `LiveQuery` re-evaluation strictly for coarse state transitions (`turn.started`, `turn.checkpoint`, `turn.completed`, `exec.completed`) so `khala-sync-pg` never suffers read amplification.
4. **`G4` (Presigned `PUT` Storage + `storage_blobs`):** Added SigV4 presigned `PUT` (`disk.temporaryUploadUrl`) + `storage_blobs` SQL table with scheduled orphan GC to replace Convex `storage.generateUploadUrl()`. *(Shipped in `EC-M0` + `EC-M1`.)*
5. **`G5` (Zero-Breakage Legacy `_id` & `OA3E` v3 `AAD` Stability):** Every migrated row retains its exact Convex base32 `_id` (`id TEXT PRIMARY KEY`) and `BIGINT` ms timestamps so **zero** post-quantum/`OA3E` v3 E2EE ciphertexts or pagination cursors break. Dual-dialect CI parity runs every migration and repository suite on **both** `node:sqlite` and **PostgreSQL 17**.
6. **`G6` (Stateful Cloud Run Sole Origin):** `openagents.com` routes SSR, `/api/*`, and `/_effuse/ws` straight to stateful Cloud Run (`OpenAgentsWebBackend`), retiring stateless Vercel serverless `index.func` and `Convex-before-Vercel` lockstep forever.
7. **`G7` (Fail-Closed Prod Boot Guard):** `CoalesceBootValidationError` refuses to boot `staging` or `production` without a verified PostgreSQL `DATABASE_URL`. *(Shipped in `EC-M0` `3a8340cf8c`.)*

---

## 5. Ordered Execution DAG (`EC-M0 → EC-M5`)

| Wave | Milestone | Issue | Scope | Status (`2026-12-28`) |
| :---: | :---: | :---: | :--- | :--- |
| **Wave 1** | **`EC-M0`** | `#15129` | Runtime & driver hardening (`Db`, `pgWire`, `LiveClient`, `RpcClient`, `Storage.temporaryUploadUrl`, boot guard) | **`CLOSED` (`3a8340cf8c`)** |
| **Wave 1** | **`EC-M1`** | `#15130` | Unified `63`-table SQL schema (`205` indexes), forward-only migrations, `storage_blobs`, `daily_credit_rollups`, Convex JSONL/blob importer | **`CLOSED` (`5748599db3`)** |
| **Wave 2** *(4× parallel)* | **`EC-M2a`** | `#15131` | Domain D1: Auth, Accounts, Teams, IPv6 `/64` rate limits & `SERIALIZABLE` USD Credit Ledger (`11` tables, `52` fns) | **READY / LAUNCHING** |
| **Wave 2** *(4× parallel)* | **`EC-M2b`** | `#15132` | Domains D2–D3: `OA3E` v3 E2EE/KMS, Cloud Mirror, Conversations, Turns, Snapshots, Sync & `psi share` (`13` tables, `114` fns) | **READY / LAUNCHING** |
| **Wave 2** *(4× parallel)* | **`EC-M2c`** | `#15133` | Domains D4–D6: Desktop Fleet & zero-hop `watchDesktopExec`, Gateway v1, Mesh/Fleet Health & Explorer Ledger (`21` tables, `55` fns) | **READY / LAUNCHING** |
| **Wave 2** *(4× parallel)* | **`EC-M2d`** | `#15134` | Domains D7–D8: Agents, Projects, Environments, Encrypted Vaults, Memory, ATIF Traces, SQL Analytics & `9` Crons (`18` tables, `127` fns) | **READY / LAUNCHING** |
| **Wave 3** *(3× parallel)* | **`EC-M3a`** | `#15135` | Web Browser realtime & query unification onto `EffuseLiveClientLayer` (`0` `@confect/js` / `convex/browser` bytes) | Queued after Wave 2 |
| **Wave 3** *(3× parallel)* | **`EC-M3b`** | `#15136` | Linux Sandbox Bridge & standalone CLI relays cutover (`cloud-sync-client.ts`, `desktop-host-bridge.mjs`, `openagents-mcp.mjs`) | Queued after Wave 2 |
| **Wave 3** *(3× parallel)* | **`EC-M3c`** | `#15137` | `PsionicEngine` (`@openagentsinc/agent`), Electron Desktop Swarm Sync, CSP & backfill scripts cutover | Queued after Wave 2 |
| **Wave 4** | **`EC-M4`** | `#15138` | `openagents.com` stateful Cloud Run sole-origin cutover + staging burn-in + `< 5 min` write-fenced zero-data-loss `khala-sync-pg` prod migration | Queued after Wave 3 |
| **Wave 5** | **`EC-M5`** | `#15139` | Full `apps/web/{confect,convex}` deletion, `@confect/*`/`convex*` npm removal & GCE `oa-convex-1` decommission | Queued after Wave 4 |
