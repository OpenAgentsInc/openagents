# 03 · `/mesh` Web App MVP Specification

- **Date:** 2026-12-09
- **Status:** Implementation-Ready MVP Specification
- **Route:** `/mesh` (with tab deep links `/mesh/earn`, `/mesh/network`, `/mesh/playground`, `/mesh/forge`, `/mesh/api`, `/mesh/credits`, plus feature-flagged `/mesh/wallet` for our cross-platform Bitcoin/Spark Wallet)
- **UI Baseline:** Promoted from the visually verified Darklit showcase [`UiGpuTopiaShowcase.ts`](../../packages/ui/src/showcase/UiGpuTopiaShowcase.ts) (`ee135f7c9b`) and the shipped cross-platform Spark Wallet architecture ([`2026-12-08-breez-spark-coax-effect-architecture.md`](../architecture/2026-12-08-breez-spark-coax-effect-architecture.md), `#14550`–`#14554`, `#14556`)
- **Design & Policy Contracts:**
  - **Darklit (`v2`):** [`DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md) · [`01-darklit-ui.md`](../../.agents/rules/01-darklit-ui.md) · [`COMPONENT-LIBRARY.md`](../design/COMPONENT-LIBRARY.md)
  - **Two-Ledger & v1.0 UI Boundary:** [`AGENTS.md`](../../AGENTS.md) · [`docs/xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md) — Default v1.0 production UI displays **USD credits + non-spendable `NIP-XP` only** (zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` visible by default in v1.0 production). The **Bitcoin / Spark Wallet tab (`/mesh/wallet`)** mounts strictly behind [`isDevWalletUiEnabled()`](../../packages/shared/src/workspace-flags.ts) in dev/local builds today and flips on cleanly via a single post-v1.0 owner unlock — **Bitcoin-only money** (Lightning + Spark + on-chain Bitcoin + BIP-360 P2MR; never stablecoins/altcoins).
  - **Real End-to-End Working Surfaces Only:** Every button, switch, form, stream, and table on `/mesh` connects to real live Effect services, Convex persistence, and authenticated HTTP endpoints — zero synthetic stubs or fake success markers.

---

## 1. Executive Summary & Scope

`/mesh` brings OpenAgents' Darklit GPUtopia Reboot into the production web application (`apps/web/` + `@openagentsinc/ui` + `@openagentsinc/shared`) as a unified two-sided **Model Mesh** workspace:

- **Sell / Supply:** **Earn** (owner-first `both_me_first` workload switches, verified `NIP-XP` level & claims, live activity rail) and **Network** (live topology `SplineGraph` of connected workstations/Pylons, PirateFace BEP-52 Swarm models, and private/air-gapped Fleets).
- **Buy / Consume:** **Playground** (real streaming inference with privacy tier selector & copyable OpenAI SDK code), **Forge** (Behavioral Surgery Surgical LoRAs & JSONL fine-tune jobs), **API** (real OpenAI-compatible `https://openagents.com/api/v1` bearer keys with `min_tier` enforcement), and **Credits** (live USD balance, Stripe Checkout top-up, and Convex credit ledger).
- **Bitcoin / Spark Wallet (`/mesh/wallet`, Feature-Flagged for Dev & Post-v1.0 Unlock):** Restores and upgrades our already-built cross-platform Spark Wallet UI (`df581cc0fa`, `#14554`) directly inside `/mesh` behind `isDevWalletUiEnabled()` — connecting to our live `#authority` Coax `wallet-core.coax` (`wallet-policy.wasm` / C11), `@openagentsinc/wallet` (`breez-sdk-spark`), Desktop IPC (`walletIpc.ts`), iOS/Android `SparkBridgeHost`, and `pylon-settle.coax` N-leg split-stage payouts (`#14556`).

### Explicit MVP Non-Goals
- **No Bitcoin / Lightning / sats exposed in default v1.0 production UI** — `/mesh/wallet` is strictly gated behind `isDevWalletUiEnabled()` (hard `false` in production builds until explicit post-v1.0 owner unlock).
- **No browser-tab WebGPU 7B serving** (`AiWorker.ts` from 2023 GPUtopia stays retired; real local compute runs through paired OpenAgents Desktop / `openagents pylon` CLI).
- **No unbacked mock metrics:** When a user has zero paired machines or zero XP awards yet, `/mesh` renders an honest, crisp Darklit empty/connect state with a 1-click pairing action (`/api/desktop/pair/init`) or Desktop download link.

---

## 2. Existing Production Infrastructure Reused (Zero Duplication)

An audit of `origin/main` confirms that ~80% of the backend for `/mesh` is already live and tested in `apps/web/src/server/` and `apps/web/confect/`:

| `/mesh` Tab | Existing Live Backend Services & Endpoints | Reused As-Is vs. Thin New Glue |
| :--- | :--- | :--- |
| **Earn** | • [`SwarmXpRewardsService.ts`](../../apps/web/src/server/SwarmXpRewardsService.ts) & [`swarmXpRoutes.ts`](../../apps/web/src/server/routes/swarmXpRoutes.ts): `GET /api/xp/swarm/status`, `POST /api/xp/swarm/link`, `POST /api/xp/swarm/claim`, `POST /api/xp/pylon/award`<br>• Convex tables: `xpIdentityLinks`, `xpVerifiedAwards`, `xpCreditClaims`<br>• [`earn-policy.coax`](../../runtime/local/earn-policy.coax) (`enabled: true`, `both_me_first`) | **Add:** `GET /api/mesh/earn/status` + `POST /api/mesh/earn/preferences` (Convex-persisted per-account Earn Mode toggle & 5-class workload flags synced to paired hosts) + unified activity feed aggregating real `xpVerifiedAwards` and `creditLedger` events. |
| **Network (`Graph` / `Swarm` / `Fleets`)** | • [`DesktopHostHub.ts`](../../apps/web/src/server/DesktopHostHub.ts) & [`desktopHostRoutes.ts`](../../apps/web/src/server/routes/desktopHostRoutes.ts): `GET /api/desktop/hosts`, `POST /api/desktop/pair/init`, host heartbeats & telemetry<br>• [`swarmCommands.ts`](../../apps/web/src/client/app/swarmCommands.ts): PirateFace global swarm categories + Desktop local `:6970` seeder bridge | **Add:** `GET /api/mesh/topology` projecting real user hosts (`DesktopHostHub.listHosts`), hosted OpenAgents Pylons, and PirateFace swarm telemetry into `SplineGraph` nodes/edges + `POST /api/mesh/fleets/sync` dispatching manifest/delta sync to paired hosts via `DesktopHostHub`. |
| **Playground** | • [`inferenceRoutes.ts`](../../apps/web/src/server/routes/inferenceRoutes.ts): `POST /api/v1/inference` (OpenAI Chat Completions SSE streaming + non-streaming, metered by [`CreditLedgerService.ts`](../../apps/web/src/server/CreditLedgerService.ts)) | **Add:** Thin `POST /api/v1/chat/completions` OpenAI-SDK alias delegating directly to `inferenceRoutes.ts`, plus `X-OpenAgents-Min-Tier` / `@tier:*` parsing and a response telemetry footer (`tok/s`, micro-USD cost, verified tier) for the Playground client. |
| **Forge** | • [`BehavioralSurgeryMarketplaceService.ts`](../../apps/web/src/server/BehavioralSurgeryMarketplaceService.ts) (`#14548`, `#14597`)<br>• [`CompanyAlignmentLoraService.ts`](../../apps/web/src/server/CompanyAlignmentLoraService.ts) & [`companyAlignmentLoraRoutes.ts`](../../apps/web/src/server/routes/companyAlignmentLoraRoutes.ts) | **Add:** Authenticated HTTP routes `GET /api/mesh/forge/jobs`, `POST /api/mesh/forge/jobs` (Surgical LoRA spec or JSONL dataset upload), and `GET /api/mesh/forge/jobs/:id` persisted in Convex `meshForgeJobs` and wired to `BehavioralSurgeryMarketplaceService`. |
| **API** | • [`AgentDeviceAuthService.ts`](../../apps/web/src/server/AgentDeviceAuthService.ts) & [`agentDeviceAuthRoutes.ts`](../../apps/web/src/server/routes/agentDeviceAuthRoutes.ts) (scoped bearer token issuance, listing, and revocation accepted by `POST /api/v1/inference`) | **Add:** `GET /api/mesh/api-keys`, `POST /api/mesh/api-keys` (mints `oa_live_...` scoped for `mesh:inference` + `mesh:forge`, returns plaintext secret **once**, stores SHA-256 hash + prefix + `minTier` in Convex `meshApiKeys`), `PATCH /api/mesh/api-keys/:id` (update `minTier`), and `DELETE /api/mesh/api-keys/:id` (instant revoke). |
| **Credits** | • [`CreditLedgerService.ts`](../../apps/web/src/server/CreditLedgerService.ts): `GET /api/credits/status`, `POST /api/credits/checkout` (Stripe Checkout), `GET /api/v1/credits/ledger` | **Reuse 100% as-is!** Wire `/mesh/credits` directly to live Stripe checkout top-ups (`$10`, `$25`, `$100`) and live Convex ledger rows. |
| **Wallet (Gated: Dev & Post-v1.0)** | • [`packages/wallet/`](../../packages/wallet/package.json) (`@openagentsinc/wallet` + `breez-sdk-spark` + `wallet-policy.wasm` from `#authority` `runtime/pay/wallet-core.coax`)<br>• [`packages/shared/src/wallet-bridge.ts`](../../packages/shared/src/wallet-bridge.ts) (`DevWalletStatus`, `DevWalletReceiveResponse`, `DevWalletQuoteResponse`, `DevWalletPayResponse`, `DevWalletReceiptItem`, `DevWalletBackupStatus`, `DevWalletExitExport`, `DevWalletP2mrSweepResult`)<br>• Platform bridges already shipped: [`walletIpc.ts`](../../apps/desktop/src/main/ipc/walletIpc.ts) + [`desktopWalletRpcServer.ts`](../../apps/desktop/src/main/wallet/desktopWalletRpcServer.ts) (Desktop), [`SparkBridgeHost.swift`](../../apps/ios/Sources/Platform/SparkBridgeHost.swift) (iOS), [`SparkBridgeHost.kt`](../../apps/android/app/src/main/java/com/openagents/app/SparkBridgeHost.kt) (Android), and `pylon-settle.coax` (`#14556`) | **Restore & promote to Darklit:** Restore `WalletClient.ts` (from `df581cc0fa`, pruned when old Settings was retired in `#14575`), port `DevWalletSettingsPanel.ts` into a pure Darklit `MeshWalletView.ts` in `@openagentsinc/ui/desktop-kit`, mount as `/mesh/wallet` behind `isDevWalletUiEnabled()`, and add opt-in `@breeztech/breez-sdk-spark/web` WASM adapter for browser dev sessions. |

---

## 3. Data & Persistence Model (Minimal Convex / Confect Additions)

To keep schema changes tiny and strictly typed in `apps/web/confect/`:

1. **`meshEarnPreferences` table** (indexed by `by_accountId`):
   - `accountId: string`
   - `enabled: boolean` (defaults to `true`, matching `earn_default_config().enabled`)
   - `mode: "only_me" | "both_me_first" | "dedicated" | "overnight_bare"`
   - `classes: { pirate: boolean; pylon: boolean; wizard: boolean; rogue: boolean; builder: boolean }`
   - `updatedAtMs: number`
2. **`meshApiKeys` table** (indexed by `by_accountId`, `by_keyHash`):
   - `keyId: string`
   - `accountId: string`
   - `label: string`
   - `prefix: string` (e.g., `oa_live_8f4c2b`)
   - `keyHashSha256: string` (raw secret is **never** stored; returned once on creation/rotation)
   - `minTier: "auto" | "private" | "hardened-os" | "bare-metal" | "tee"`
   - `scopes: ReadonlyArray<"mesh:inference" | "mesh:forge" | "mesh:read">`
   - `createdAtMs: number`, `lastUsedAtMs: number | null`, `revokedAtMs: number | null`
3. **`meshForgeJobs` table** (indexed by `by_accountId`, `by_jobId`):
   - `jobId: string`, `accountId: string`, `name: string`, `baseModel: string`
   - `mode: "surgical_lora" | "jsonl_finetune"`
   - `status: "queued" | "running" | "done" | "failed"`
   - `trainedTokens: number`, `epochs: number`, `manifestName: string | null`, `adapterSha256: string | null`
   - `events: ReadonlyArray<{ atMs: number; stage: string; summary: string; state: "done" | "running" | "failed" | "pending" }>`
   - `createdAtMs: number`, `updatedAtMs: number`

*(All XP identities, verified awards, credit grants, and USD credit ledger entries stay in existing `xpIdentityLinks`, `xpVerifiedAwards`, `xpCreditClaims`, `accountBalances`, `creditGrants`, and `creditLedger` tables — zero duplication.)*

---

## 4. API & Security Contract (`apps/web/src/server/routes/meshRoutes.ts`)

Every new route MUST be registered in [`routeAuth.ts`](../../apps/web/src/server/routes/routeAuth.ts) with explicit static `authScope` and `Cache-Control: no-store`:

| Method & Path | `authScope` | Behavior |
| :--- | :--- | :--- |
| `GET /api/mesh/overview` | `public` (enriched when `authenticated`) | Public aggregate counts (`onlineNodes`, `seededModels`, `supportedModels`) + authenticated user summary (`balanceCents`, `claimableCents`, `earning`, `overallLevel`, `totalXp`). Enables clean logged-out preview without leaking private account state. |
| `GET /api/mesh/earn/status` | `authenticated` | Combines `meshEarnPreferences`, `SwarmXpRewardsService.getStatus`, paired Desktop host posture (`DesktopHostHub`), and unified `activity[]` feed (`xpVerifiedAwards` + `creditLedger`). |
| `POST /api/mesh/earn/preferences` | `authenticated` | Updates `enabled`, `mode`, or individual workload class toggles in Convex and pushes a non-blocking preference sync command to any online paired Desktop host. |
| `GET /api/mesh/topology` | `authenticated` | Returns live `SplineGraph` nodes/edges: user's paired hosts (`DesktopHostHub.listHosts`), hosted OpenAgents Pylons, PirateFace swarm category/model status, and private LAN fleet metadata. |
| `POST /api/v1/chat/completions` | `authenticated` (cookie, WorkOS bearer, or `meshApiKeys` `oa_live_...` bearer) | First-class OpenAI-compatible alias delegating directly to `inferenceRoutes.ts` (`POST /api/v1/inference`), enforcing the caller's `minTier` (either key-pinned or `@tier:*` suffix), streaming SSE, and debiting `CreditLedgerService` atomically. |
| `GET /api/mesh/forge/jobs` | `authenticated` | Lists account's `meshForgeJobs` filtered by optional `?status=running\|done\|failed`. |
| `POST /api/mesh/forge/jobs` | `authenticated` | Validates job spec (Surgical LoRA target or JSONL training/validation payload), persists in `meshForgeJobs`, and dispatches into `BehavioralSurgeryMarketplaceService` (or queued worker execution). |
| `GET /api/mesh/forge/jobs/:id` | `authenticated` | Returns full job inspector payload + stage event rail (`403`/`404` if not owned by principal). |
| `GET /api/mesh/api-keys` | `authenticated` | Lists non-secret key metadata (`keyId`, `label`, `prefix`, `minTier`, `lastUsedAtMs`, `revokedAtMs`). |
| `POST /api/mesh/api-keys` | `authenticated` | Mints a fresh `oa_live_...` key (optional `rotateKeyId` atomically revokes prior key), returning the plaintext token **exactly once** in the response. |
| `PATCH /api/mesh/api-keys/:id` | `authenticated` | Updates `label` or `minTier` floor. |
| `DELETE /api/mesh/api-keys/:id` | `authenticated` | Immediately revokes key (`revokedAtMs = now`), causing `Auth.ts` to refuse it fail-closed on the next request. |

### Auth Integration (`Auth.ts`)
- Extend bearer token verification in [`Auth.ts`](../../apps/web/src/server/Auth.ts) to accept `Authorization: Bearer oa_live_...` by hashing with SHA-256, looking up `meshApiKeys.by_keyHash`, rejecting revoked keys (`401`), enforcing route scope (`mesh:inference` / `mesh:forge`), and stamping `lastUsedAtMs` asynchronously.

---

## 5. Client Architecture & Darklit UI Promotion (`packages/ui` + `apps/web`)

### 5.1 Route & Navigation Integration
- **`packages/shared/src/routes.ts`:** Add production routes:
  - `Mesh: Route.make("/mesh")`
  - `MeshTab: Route.make("/mesh/:tab", { params: { tab: Schema.String } })`
- **Sidebar Entry (`apps/web/src/client/components/Sidebar.ts`):** Add one quiet Darklit destination row (`Mesh`, ring glyph) navigating to `/mesh`.
- **Unauthenticated Visitors:** Rendering `/mesh` while logged out displays a calm Darklit overview (live public network counts + model catalog preview) with a single inverted **`Log in`** button (`/login?next=/mesh`).

### 5.2 Reusable Production Component (`packages/ui/src/desktop-kit/MeshWorkspaceView.ts`)
Extract the pure presentation layer from [`UiGpuTopiaShowcase.ts`](../../packages/ui/src/showcase/UiGpuTopiaShowcase.ts) into a stateless, fully typed `MeshWorkspaceView` component in `@openagentsinc/ui/desktop-kit` accepting live server props + message callbacks:
- **Zero mock data inside `MeshWorkspaceView`** — `UiGpuTopiaShowcase` simply becomes a thin storybook/dev wrapper passing fixture props into `MeshWorkspaceView`, guaranteeing zero visual drift between `/library`, `/ui/gputopia`, and production `/mesh`.
- **Six Tabs (Matching Verified Darklit Layout):**
  1. **`Earn`:** Live `Pause`/`Start earning` toggle (`POST /api/mesh/earn/preferences`), live `Claim $X.XX` (`POST /api/xp/swarm/claim`), 3-tile KPI strip (`Today`, `Level`, `Swarm`), 5 workload switches (`Pirate`, `Pylon`, `Wizard`, `Rogue`, `Builder`), live expandable `ExecutionRail` activity feed.
  2. **`Network` (`Graph` | `Swarm` | `Fleets`):** Live radial `SplineGraph` + `InspectorCard` (`GET /api/mesh/topology`), PirateFace Swarm list (live local seed toggle inside Desktop Electron; honest read-only + "Install Desktop to seed" CTA in hosted browser), and private Fleets list (`DesktopHostHub` + pairing QR/code modal via `POST /api/desktop/pair/init`).
  3. **`Playground`:** Real SSE streaming against `POST /api/v1/chat/completions`, live token/sec & USD micro-cost display, real model & privacy-tier picker, and copyable `curl` / TypeScript SDK `CodeBlock`.
  4. **`Forge`:** Filterable live job list (`All` / `Running` / `Done` / `Failed`), job detail inspector with real `ExecutionRail` stages, and working `New job` creator (`POST /api/mesh/forge/jobs`) + `Test` jump straight into Playground with the forged adapter selected.
  5. **`API`:** Real key creation (shows plaintext `oa_live_...` once with one-click copy), `Rotate`, `Revoke`, `min_tier` selector, and copyable OpenAI SDK snippet targeting `https://openagents.com/api/v1`.
  6. **`Credits`:** Live USD balance (`GET /api/credits/status`), real Stripe Checkout top-up buttons (`+$10`, `+$25`, `+$100` via `POST /api/credits/checkout`), and live Convex credit ledger (`GET /api/v1/credits/ledger`).
  7. **`Wallet` (`/mesh/wallet`, Rendered ONLY When `isDevWalletUiEnabled()` Is True):**
     - Ported cleanly from `df581cc0fa:apps/web/src/client/components/DevWalletSettingsPanel.ts` into Darklit `packages/ui/src/desktop-kit/MeshWalletView.ts` (640 px centered measure, zero resting prose, `InlinePair` + `RowList` + `SegmentedControl` + `ExecutionRail`):
       - **Balance & Daily Policy Strip:** Live `formatSatsDual(balanceSats)` (`sats` + `BTC`), Spark address with copy button, network badge (`bitcoin` / `regtest` / `signet`), and daily spend cap / remaining budget enforced by `#authority` `wallet-policy.wasm`.
       - **Receive (`Lightning` | `Spark` | `Bitcoin`):** Rail `SegmentedControl` + optional sat amount → generates real payment request (`wallet:receive`) with copy button.
       - **Send (Two-Step Quote → Explicit Confirm):** Destination + sat amount → `wallet:quote` runs independent Coax BOLT11 second-opinion verification (`@coax/lightning/invoice.coax`) and fee/high-fee warning check → explicit user **`Send`** confirmation triggers `wallet:pay` with deterministic UUIDv5 idempotency key and single-flight semaphore.
       - **Payout & Payment History (`ExecutionRail`):** Live `wallet:history` receipts + settled `pylon-settle.coax` N-leg split-stage inference payouts (`WORKER` / `VALIDATOR` / `AUTHOR`).
       - **Layer 1 `Advanced` Fold (Closed by Default):** Custody status (`Keychain` / `Keystore` / `safeStorage`), unilateral exit export (`wallet:export-exit`), and Post-Quantum BIP-360 P2MR sweep dry-run/verification (`wallet:verify-p2mr-sweep`).
     - **Zero leakage in production v1.0:** When `isDevWalletUiEnabled()` is `false` (all default v1.0 production builds), the `Wallet` tab is omitted from navigation, `/mesh/wallet` redirects cleanly to `/mesh/credits`, and zero wallet strings/WASM chunks enter the default v1.0 UI bundle.

### 5.3 Darklit & Screen Inventory Compliance
- Add `docs/design/screens/mesh.md` and register `mesh` in [`docs/design/screens/screen-paths.json`](../design/screens/screen-paths.json) in the same commit that mounts `/mesh`.
- Strictly obey `.agents/rules/01-darklit-ui.md`: `#000000` void, centered 640 px measure on list/settings tabs, zero wide label-left/static-value-right rows, zero resting descriptions, max 1 mid-dot per line, max 1 inverted CTA per tab, `Log in` / `Log out` copy, and USD-only v1 UI.

---

## 6. Phased Implementation Plan (Fastest Path to Shipped MVP)

| Slice | Scope & Owned Files | Parallelizable? | Real E2E Verification Gate |
| :--- | :--- | :---: | :--- |
| **Slice M-A — Convex Schema + Mesh Server Routes + `/api/v1/chat/completions` Alias** | `apps/web/confect/mesh.{spec,impl}.ts` (`meshEarnPreferences`, `meshApiKeys`, `meshForgeJobs`), `apps/web/src/server/routes/meshRoutes.ts`, `routeAuth.ts`, `Auth.ts` (`oa_live_...` bearer check), `inferenceRoutes.ts` (`/api/v1/chat/completions` alias) | Yes | Vitest integration suite hitting real routes: mint `oa_live_...` key → call `POST /api/v1/chat/completions` with key → verify credit debit & revoked-key `401` refusal; toggle Earn prefs → persist round-trip; create/list/inspect Forge job; claim XP credits. |
| **Slice M-B — Pure `MeshWorkspaceView` Extraction in `@openagentsinc/ui`** | `packages/ui/src/desktop-kit/MeshWorkspaceView.ts`, refactor `UiGpuTopiaShowcase.ts` to delegate to `MeshWorkspaceView`, add unit & story tests | Yes (parallel with M-A) | `pnpm --dir packages/ui check && pnpm --dir packages/ui test` (all 600+ library/Darklit lint tests green). |
| **Slice M-C — Mount `/mesh` Page, Effect Client Slice & Sidebar Entry in `apps/web`** | `packages/shared/src/routes.ts` (`Mesh`, `MeshTab`), `apps/web/src/client/slices/MeshSlice.ts`, `apps/web/src/client/pages/MeshPage.ts`, `Sidebar.ts`, `docs/design/screens/mesh.md`, `screen-paths.json` | After M-A & M-B | Live authenticated browser E2E (`pnpm --dir apps/web verify`, `pnpm --dir apps/web check:ui`, `pnpm --dir apps/web shots` + visual review of `/mesh` across all 6 tabs at 1440×900 & 390 px mobile): real Earn toggle persistence, real Playground streaming turn + credit debit, real Forge job creation, real API key mint/revoke, real Stripe checkout initiation, and zero console/5xx errors. |
| **Slice M-D — Restore & Port Bitcoin / Spark Wallet UI (`/mesh/wallet`, Feature-Flagged)** | `apps/web/src/client/services/WalletClient.ts` (restored from `df581cc0fa` + opt-in web WASM adapter), `packages/ui/src/desktop-kit/MeshWalletView.ts` + `.stories.ts`, wire conditional 7th tab in `MeshPage.ts` strictly behind `isDevWalletUiEnabled()`, extend `DevWalletBridge.test.ts` | Yes (parallel with M-C once M-B lands) | `DevWalletBridge.test.ts` proves hard `false` & zero wallet controls in production v1.0 builds; in dev/Desktop (`OA_DEV_WALLET=1`), live E2E verifies `status` → `receive` (Lightning/Spark/Bitcoin) → `quote` → `pay` → `history` → `backup-status` / `verify-p2mr-sweep` against real `walletIpc.ts` + `wallet-policy.wasm`, plus headless Darklit screenshot review of `/mesh/wallet`. |

---

## 7. Acceptance Criteria ("Done Means the Real Thing Works")

`/mesh` MVP is complete only when every item below passes against a real running `apps/web` server and real browser session:
1. Navigating to `/mesh` (and deep links `/mesh/earn`..`/mesh/credits`) renders the Darklit workspace with zero console errors, zero resting prose, and zero Bitcoin/sats/Lightning strings.
2. Toggling Earn Mode or any workload switch persists in Convex across a hard page reload, and clicking `Claim` invokes `POST /api/xp/swarm/claim` against real `SwarmXpRewardsService`.
3. `Network` renders real paired hosts (`DesktopHostHub`) & live PirateFace swarm data in `SplineGraph` and Swarm rows (with honest empty/pair CTA when 0 hosts are paired).
4. `Playground` streams a real completion from `POST /api/v1/chat/completions`, updates live `tok/s` + micro-USD cost, and reflects the debit in `Credits` ledger.
5. `Forge` creates, lists, filters, and inspects real persisted `meshForgeJobs` records backed by `BehavioralSurgeryMarketplaceService`.
6. `API` mints a working `oa_live_...` key that succeeds on an external `curl https://<host>/api/v1/chat/completions` call and returns `401` immediately after clicking `Revoke`.
7. `Credits` displays real `CreditLedgerService` USD balance + ledger rows and initiates a real Stripe Checkout session on `Add $25`.
8. `Wallet` (`/mesh/wallet`) stays completely hidden and unreachable in default v1.0 production builds (`isDevWalletUiEnabled() === false`), and when enabled in dev/Desktop/mobile (`OA_DEV_WALLET=1`) exercises real `WalletClient` ↔ `walletIpc.ts` / `SparkBridgeHost` `status`, `receive`, `quote`, `pay`, `history`, `backup-status`, and `verify-p2mr-sweep` backed by `#authority` `wallet-policy.wasm`.
9. `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/web verify`, `pnpm --dir apps/web check:ui`, and `pnpm --dir apps/web shots` all pass with visually reviewed screenshots.
