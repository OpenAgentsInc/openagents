# OpenAgents Earn System — Master Audit (`2023-08` → `2026-12-21`)

- **Audit Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `c5242965c5` (`2026-12-21`), `vendor/coax` @ `27c56f6b01`, `vendor/psionic` @ `df9eb332b0`
- **Historical Span:** `2023-08` (GPUtopia 1.0) → `2026-10-27` (Coax Nuke, `0b401561a0`) → `2026-12-13` (prior `docs/earn/historical-audit.md`, `5bc3465d9d`) → `2026-12-17` (Psionic Code Monorepo Refocus, `#14812`–`#14816`) → `2026-12-21` (Psionic Code `v0.5.2-rc.1` Agentic Economy)
- **Scope:** Every envisioned, specified, implemented, verified end-to-end, extracted, dormant, or retired earning subsystem across OpenAgents — spanning supply-side GPU/device **Earn Mode**, **Model Mesh** & **Pylon** inference/training/seeding, **Trajectory / Data Broker ("Dave")** trace sales, **Plugin & Capability (`PLG-06` `x402` / `NIP-MKT`)** author and upstream trace royalties, **Sovereign Agent (`NIP-SOV` / 2-of-3 FROSTR)** peer bounties, **Self-Custodial Breez Spark (`0.32.0`)** Bitcoin/Lightning/Spark settlement, and **USD Credits** (`usd_micros`) starter/promo ledgers.

---

## Document Map

| Document | Purpose |
| :--- | :--- |
| **[../master-plan/03-economy-and-bitcoin-flywheel.md](../master-plan/03-economy-and-bitcoin-flywheel.md)** ([Master Plan](../master-plan/README.md)) | Canonical Pillar-3 Master Plan synthesis covering the Two-Ledger Currency Boundary (`$0/$20/$100/$200` USD tiers + `25%` `L0` treasury), `70/20/10` plugin clearing, `<5 ms` `ComputeGovernor`, all 5 `[LIVE]` Bitcoin Earn lanes, and `/explorer` (Epic `#15128`). |
| **[README.md](README.md)** *(this file)* | Executive verdict, Generation I vs. Generation II architecture shift, 12-era master timeline, live `origin/main` status & residual seam matrix, git recovery index, and core invariants. |
| **[earn-mode-psionic-code-spec.md](earn-mode-psionic-code-spec.md)** | **Next-Gen Psionic Code "Earn Mode" (`psionic/oa-earn`) Spec:** Default-on toggleable v2 plugin (`/earn`, `psi earn`, clickable rail pill) launching an isolated, `$0.00`-cost Cloud **Gemini Helium** (`google/gemini-helium`) concierge guiding users to sell **Agent Traces** today (via Dave + `0`-fee Spark L2) and upcoming **Compute**, **GitHub Issues**, **Bug Reports**, and **Psionic Optimization**. |
| **[0.6-rc-testing-runbook.md](0.6-rc-testing-runbook.md)** | **Multi-Host & Multi-Agent `0.6.0-rc` Testing Runbook:** Step-by-step instructions for humans and autonomous agents to install `psionic-code@rc` in an isolated sandbox, test Cloud + Sovereign Earn Mode (`earn sell`, `earn ask`, `/earn`, `earn refund`), run cross-host P2P Spark L2 transfers, test authenticated proxies, and file reproducible bug reports. |
| **[../psionic/2026-12-21-earn-distributed-zealot-training-plan.md](../psionic/2026-12-21-earn-distributed-zealot-training-plan.md)** | **Unified `#14985` Earn + Distributed Zealot Training Plan (`Waves 0–4`):** Sequences Reproducible Bug Reports (`E3a`), Owner-First Compute + Tassadar `W4` Rollout/Validator/BEP-52 (`E2a`), `W5` DiLoCo Distributed Training of `Zealots` & `Dragoons` + Idle `OACI PQ2` (`E2b`), GitHub Issue Bounties (`E3b`), and `/earn optimize` `/rsi` + `PLG-06` Royalties (`E4`). |
| **[historical-audit.md](historical-audit.md)** | Complete 12-era chronological history (`2023-08` → `2026-12-21`), pre-Nuke & post-Nuke post-mortems, the Dec 13–14 split-brain unification (`#14691`–`#14694`), the Dec 17 refocus purge/extractions (`#14812`–`#14816`), the Dec 18–21 `v0.5+` rebirth, and livestream transcript synthesis (`001`–`310`). |
| **[current-system-architecture.md](current-system-architecture.md)** | Forensic file-by-file, route-by-route, Nostr-kind, valuation/conservation-math, and capability-gate audit of everything on `origin/main` today — explicitly separating live E2E-verified rails from env-gated, launch-gated, or orphaned post-refocus code. |

> **Why `docs/earn/` Was Missing on `origin/main` (`2026-12-17` – `2026-12-21`):** The earlier audit (`docs/earn/historical-audit.md`, authored `2026-12-13` in `5bc3465d9d`) captured Eras 0–9 and identified four split-brain disconnections in Wave E0 Earn Mode. Those four disconnections were closed immediately in `#14691`–`#14694` (`2026-12-13`–`2026-12-14`), after which Wave 1 of the Psionic Code monorepo refocus (`4e8ff27cb4`, `2026-12-17`, `#14813`) swept `docs/earn/` alongside 48 pre-pivot doc folders while Waves 2–4 (`#14814`–`#14816`) extracted standalone Coax runtimes and pruned 74 Confect tables. Between `2026-12-18` and `2026-12-21`, OpenAgents built and verified a clean-room **Generation II Agentic Economy** centered on **Psionic Code (`v0.5+`)**. This directory restores and updates the complete historical and live audit through `c5242965c5`.

---

## Executive Verdict: Two Generations of "Earn" in OpenAgents

Across more than three years of continuous shipping and architectural resets, OpenAgents has pursued two fundamentally different theses for how users, developers, and autonomous agents **earn**:

### Generation I (`2023-08` → `2026-12-17`, Eras 0–11): Supply-Side Device "Earn Mode" & Compute Mesh
- **Core Premise:** Turn idle consumer Macs, gaming PCs, and homelab GPUs into ambient supply — selling LLM inference (**GPUtopia**, **NIP-90 DVMs**, **Pylon**), BitTorrent v2 model seeding (**Pirate**), LoRA fine-tuning (**Wizard**), security audits (**Rogue**), reproducible builds (**Builder**), and DiLoCo outer-step training (**Tassadar**).
- **Peak Implementation (`2026-12-13` – `2026-12-16`):** Unified `~/.openagents/earn/earn.toml` (`#authority runtime/local/earn-policy.coax` + Desktop `earnConfig.ts`), 5 `NIP-XP` reputation classes, 4-tier `OACI PQ2` confidential inference (`LOCAL > TRUSTED > MESH` owner preemption), atomic 4-leg Convex USD settlement + headless Spark N-leg settlement, and `/earn` + `/mesh` Darklit v2 UI.
- **Outcome in the Dec 17, 2026 Refocus (`#14812`–`#14816`):**
  - **Repeated Empirical Bottleneck:** Supply was always easy to onboard; external third-party compute buyers were scarce relative to frontier cloud APIs, and standalone provider daemons repeatedly suffered scope creep and wallet churn.
  - **What Was Retired or Extracted:** Web `/mesh` Earn tab handlers were retired (`MeshPage.ts:294`, `normalizeMeshTab("earn") -> "network"`), Confect `meshEarnPreferences` / `meshForgeJobs` / `xpVerifiedAwards` tables and `SwarmXpRewardsService` / `PylonXpRewardsHelper` / `earn-xp.ts` were pruned (`#14816`), and standalone Coax `apps/cli/earn.coax`, `apps/daemon/host-infer.coax`, `runtime/local/earn-policy.coax`, and `runtime/pay/*` were extracted to **`OpenAgentsInc/coax-runtime`** (`#14815`).
  - **What Remains Active on `origin/main`:** Native Coax **`openagents-swarm`** (`BEP-52` + PirateFace + NostrFace `NIP-35`) model/dataset seeding (`runtime/local/torrent-swarm-*.coax`, Desktop `SwarmSeedManager` default ON), **`MeshService`** 4-plane routing & `meshSwarmPylons` announcements, **`swarmDualLedgerSettlement.ts`** exact integer `usd_micros` N-leg split (paying worker stages, coordinator, validator, and `<= 25%` surgical LoRA author royalties), and `#authority` executor/royalty/DiLoCo modules in **`vendor/psionic/psionic/lib/peer/`**.

### Generation II (`2026-12-18` → `2026-12-21`, Era 12): The Psionic Code `v0.5+` Agentic Economy
- **Core Premise (Ep. 310):** Anchor monetization on a product developers already use for hours every day for its own standalone value — **Psionic Code** (`apps/psionic-code/`, `@ 0.5.2-rc.1`) — with a built-in self-custodial **Breez Spark `0.32.0`** Bitcoin/Lightning/Spark L2 wallet unlocked by one shared BIP-39 / `NIP-06` seed (`~/.openagents/wallet/seed-v1.enc` + OS Keychain), so humans and agents earn instant, zero-fee Bitcoin sats for **high-signal engineering artifacts** (verified coding trajectories, evaluated plugins/skills, and threshold-custodied agent bounties).
- **Strict Two-Rail Product Boundary (`docs/INVARIANTS-CROSS-CUTTING.md`):**
  1. **OpenAgents v1.0 Web (`apps/web/`) & Desktop (`apps/desktop/`) UI = USD Credits Only (`$X.XX` / integer `usd_micros`):** Zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` chrome in v1.0 web/chat/account UI; `/mesh` and `/swarm` are also currently behind the `SimpleDec14Launch` allowlist (`chatAuthGuard.ts`).
  2. **Psionic Code `>= 0.5.0` (`#capabilities/wallet`, `#capabilities/trace-seller`), Plugin Clearing Backends, & Sovereign Agents = Self-Custodial Bitcoin / Lightning / Spark L2:** Compiled into `0.5.x` Cloud builds (`isPsionicVersionAtLeast05` in `build-npm.ts`; `0` bytes in `0.2` `local-psionic`, `0.3`, and `0.4` builds) with clickable sats rail badge, `/wallet` TUI modal, `psi wallet` CLI, `SpendPolicy` guardrails, and Nostr/Spark agent commerce.

```mermaid
flowchart TD
  subgraph WebV1["OpenAgents v1.0 Web & Cloud Gateway (USD Credits in UI)"]
    CL["CreditLedgerService (integer usd_micros)"]
    STARTER["Starter & Promo Grants ($10 GitHub, $5 Agent/Launch, $50 Helium)"]
    MESH["MeshService + swarmDualLedgerSettlement (N-leg worker/validator/LoRA <=25%)"]
    PLGCLR["/api/v1/plugins/clearing/* (USD hold/debit/refund <-> x402 & NIP-MKT)"]
    DBHTTP["/api/v1/data-broker/* (HTTP Broker, gated by OA_DATA_BROKER_V04_ENABLED=1)"]
  end

  subgraph PsiV05["Psionic Code >= 0.5.0 & Sovereign Agent Economy (Bitcoin / Spark L2)"]
    SEED["Shared 12/24w BIP-39 Seed (Keychain + seed-v1.enc -> NIP-06 + Spark 0.32.0)"]
    WAL["@openagentsinc/wallet (/wallet TUI, psi wallet, SpendPolicy)"]
    TS["psionic/oa-trace-seller (/dave, /sell-traces, ATIF-v2.0 Wasm scrub, kind:31920)"]
    PLG["Psionic Gym (ext-eval-v2) + AuthorRoyaltySweeper (Hamilton DAG msat fan-out)"]
    SOV["Sovereign Agents Alice/Bob/Carol/Dave (2-of-3 FROSTR + MultiRelayPool + X402)"]
  end

  subgraph P2P["Content-Addressed P2P Distribution"]
    SWARM["openagents-swarm (BEP-52 BitTorrent v2 + PirateFace + NostrFace NIP-35)"]
  end

  STARTER --> CL
  CL --> MESH
  CL --> PLGCLR
  SEED --> WAL
  WAL <-->|"0-fee Spark L2 (+25 sats live)"| SOV
  TS <-->|"NIP-44 v2 + kind:31920"| SOV
  TS -.->|"BOLT11 / Spark"| DBHTTP
  PLGCLR --> PLG
  PLG -->|"kind:3198 upstream trace & dep royalties"| WAL
  SWARM -->|"Model, dataset & plugin blobs"| PsiV05
  SWARM -->|"Plane 0/3 weight seeding"| MESH
```

---

## Master 12-Era Chronology (`2023-08` → `2026-12-21`)

| Era | Window | System / Milestone | Money & Reputation Rail | Outcome / Current Status |
| :--- | :--- | :--- | :--- | :--- |
| **0** | `2023-08` – `2025-05` | **GPUtopia 1.0 → Agent Store → GPUtopia 2.0** | Custodial Alby/LNbits sats (`+6/-8` sats), L402 (`402`), Stripe | 560 beta users, ~150k LN payments, ~200 GPUs; folded into OpenAgents due to missing external buyer demand. |
| **1** | `2025-12` – `2026-02` | **NIP-90 "Sell Compute", `crates/marketplace` & Rust `crates/pylon` v0.1** | Self-custodial BIP-39 Nostr+Spark, NIP-90 (`5050`/`5103`/`5930`+), NIP-32 | Shipped provider daemon + trajectory scorer, but `crates/pylon` grew into "seven products in one crate" and `marketplace` purchase stubs stayed unimplemented. |
| **2** | `2026-03` – `2026-05` | **Autopilot `NIP-DS` Paid Data Market & Presence-Paid Pylon** | Spark mainnet (`NIP-DS` `30404`–`30407` + `5960`), LDK/MDK (`825k sats/wk` presence pool) | `NIP-DS` proved real mainnet Spark relay-only dataset sales (`9c1394157e`); presence-paid compute miner bought idle beacons and hit treasury cap bugs. |
| **3** | `2026-06` – `2026-07` | **Multi-Earning Pylon v1.0, Tassadar Run & Khala Trace Upload** | Effect/Bun + MDK/BOLT12/Spark (`1,020 sats` Tassadar E2E); D1/R2 ATIF ingest | 33 RCs in 4 days from embedded wallet churn; Khala trace upload enforced `422` secret tripwires but paid `0` sats (`settled_trace_sale_missing`). |
| **4** | `2026-07` – `2026-09` | **Great Retirement, NIP-90 Freeze & `NIP-MKT` / `NIP-DS v2` Design** | Retired money-sites/provider mode (`f688901e72`); designed `NIP-MKT` (`3188`) & preimage `pay-to-decrypt` | Explicitly documented local-only provider stubs as retired; froze public `NIP-90` for new markets after upstream deprecation. |
| **5** | `2026-09` – `2026-10` | **`coder earn` Grammar & Pre-Nuke Pylon 1.0 + Paired Web Earn** | `~/.openagents/earn/earn.toml`, `NIP-PYLON` (`30200`)/`NIP-CJ`, wallet-free 85% Spark/LN sweeps | Cleanest pre-Nuke Earn UX: owner-first lease, battery/thermal pauses, Clef logit verification, device-room paired controls. |
| **6** | `2026-10-27` | **The Coax Nuke (`0b401561a0`)** | Full repository reset to Coax `#authority` architecture | Retired legacy Rust/TS workspaces and deprecated `/v1/earnings/*` & `/pylons/live`. |
| **7** | `2026-11` | **Executor Network, 70% Power Ceiling & v1.0 USD-Only UI Rule** | `#authority` 3-leg Spark settlement (`worker + validator + <=25% author`); USD-only v1 UI (`2026-11-27`) | Proved mutant-killed Coax payout conservation and established integer `usd_micros` across all v1.0 Web/Desktop UI. |
| **8** | `2026-12-08` – `12-09` | **Pirate XP MVP, 5-Class `NIP-XP` & Default-On Wave E0 Earn Mode** | Non-spendable `NIP-XP` (`3193`/`3194`) + Convex USD Pro Credits (`$25/mo` cap, `$5k/mo` breaker) | Shipped BEP-52 Merkle seeding challenges, 4-tier confidential multipliers (`1.0×`–`3.0×`), and default-on `both_me_first` policy (`24d270d88a`). |
| **9** | `2026-12-09` – `12-13` | **GPUtopia Reboot, Darklit Model Mesh (`/mesh`) & Dual-Ledger Settlement** | Atomic Convex N-leg `usd_micros` + headless CLI Spark N-leg / Ch 273 `K=3` survival bonus | Shipped 4-plane `oa-fleet-router`, `OACI PQ2 0x0301`, IR7 blind canaries, and `PlatformConsoleShell`; audited in `5bc3465d9d`. |
| **10** | `2026-12-13` – `12-16` | **Earn Split-Brain Closure (`#14691`–`#14694`) & FROSTR Sovereign Genesis** | Unified `earn.toml` + AC/thermal caps + Web→Desktop `mesh_earn_preferences` + `/earn` route; 2-of-3 FROST Spark | Resolved every split-brain gap from `5bc3465d9d` and proved live mainnet FROST + NIP-VAULT Spark settlement (`904441c1b6`). |
| **11** | `2026-12-17` | **Psionic Code Monorepo Refocus (`#14812`–`#14816`)** | Extracted `coax-runtime`, `coax-nostr`, `coax-bitcoin`, `mobile-archive`; pruned 74 Confect tables | Retired v1 Web `/mesh` Earn tab & XP Stipend tables; preserved `openagents-swarm`, `MeshService` routing, and `swarmDualLedgerSettlement.ts`. |
| **12** | `2026-12-18` – `12-21` | **Psionic Code `v0.5+` Wallet, Sovereign Agent "Dave" & `PLG-06` Clearing** | Breez Spark `0.32.0` (`@openagentsinc/wallet`), `kind:31920` Spark L2 trace sales, `x402`/`NIP-MKT` + `ext-eval-v2` | **Live on `origin/main` (`0.5.2-rc.1`):** 2,500-sat conserved mainnet trio + Dave genesis & first live zero-fee Psionic Code trace sale (`+25 sats`, `2026-12-21T02:03Z`). |

---

## Live `origin/main` Status & Seam Matrix (`c5242965c5`, `2026-12-21`)

| Subsystem / Capability | Status on `origin/main` | Primary Implementation Paths | Verification & Operational Notes |
| :--- | :--- | :--- | :--- |
| **1. Sovereign Agent #4 ("Dave") Nostr + Spark L2 Trace Broker** | **Shipped & Mainnet E2E Verified (`v0.5+`)** | `packages/agent/src/sovereign/daveTraceBroker.ts`, `packages/trace-seller/src/daveNostrClient.ts`, `apps/psionic-code/plugins/first-party/oa-trace-seller/` | Opt-in toggleable v2 plugin (`ZC-08`, `/dave`, `/sell-traces`). Verified on mainnet (`Log #002`): 5-relay `NIP-65` quorum (with `relay.openagents.com` blackholed), `NIP-44 v2` quote, BIP-340 `kind:31920` agreement, Share-2 `atifTraceTripwire` + `bonusBps=0` injection guard, `+25 sats` zero-fee Spark L2 transfer (`5f8747d9…`). |
| **2. Hosted HTTP Data Broker (`/api/v1/data-broker/*`)** | **Implemented & Tested; Env-Gated Off by Default** | `apps/web/src/server/routes/dataBrokerRoutes.ts`, `apps/web/src/server/dataBroker/DataBrokerService.ts`, `packages/shared/src/trace-broker.ts` | Returns `404` unless `OA_DATA_BROKER_V04_ENABLED=1`, requires `X-Psionic-Code-Version >= 0.5.0` (`403 psionic_v05_required`), and requires `OA_DATA_BROKER_SPARK_PAYOUT_URL` for live BOLT11 treasury payouts (`503 spark_treasury_unconfigured` otherwise). |
| **3. Self-Custodial Bitcoin / Lightning / Spark Wallet (`@openagentsinc/wallet`)** | **Shipped & Mainnet E2E Verified (`v0.5+`)** | `packages/wallet/src/*`, `apps/psionic-code/src/wallet/*`, `apps/psionic-code/src/tui/modals/walletModal.ts`, `packages/ui/src/wallet/*` | Breez Spark `0.32.0`, shared BIP-39 / `NIP-06` (`m/44'/1237'/0'/0/0`), Keychain + AES-256-GCM `seed-v1.enc`, `SpendPolicy` (`autoApproveMaxSats: 0`, `100k` single, `250k` 24h), TUI `/wallet` + Unicode QR + `psi wallet` CLI. Compiled out (`0` bytes) of `local-psionic` & `<0.5.0`. |
| **4. Plugin Capability Clearing (`PLG-06`: `x402`, `NIP-MKT`, Transitive Royalties)** | **Shipped & Tear-Verified** | `packages/agent/src/clearing/{capabilityReceipt,authorRoyaltySweeper,x402Broker,nipMktCodec}.ts`, `apps/web/src/server/routes/pluginClearingRoutes.ts`, `apps/psionic-code/plugins/reference/*` | Exact conservation (`price_msat === buyer_refund_msat + author_msat + dep_msat + platform_msat`), `BigInt` Hamilton DAG fan-out across `dependencies[]` (including `ATIF` `kind:3198` trace contributors), `0` royalty on `failed_before_answer`, `real_bitcoin_moved` gate, 6 paid reference plugins (`1,000`–`6,000` `usd_micros`/`msat`). |
| **5. Psionic Gym Verifier Bounties & Non-Monetary `NIP-XP` (`PLG-05`)** | **Shipped & Enforced** | `apps/psionic-code/src/plugins/eval/{extEvalV2,promotionGate,runner}.ts`, `@openagentsinc/shared/plugin-vnext.ts` | 3-stratum Reach/Restraint/Safety `ext-eval-v2` with 95% Wald CIs, `>= 3` independent trainer `NIP-RUN` checks, chronologically later 2nd suite, `confirm === dispute` bounty parity, and `monetaryValueAlwaysZero: 0` on `kind:3193` `NIP-XP`. |
| **6. Sovereign Agents (`Alice`, `Bob`, `Carol`) & `X402ComputeBroker`** | **Shipped & Mainnet E2E Verified** | `packages/agent/src/sovereign/*`, `runtime/local/sovereign/sovereign-core.coax`, `apps/psionic-code/plugins/first-party/oa-sovereign/` | Toggleable `ZC-07` plugin (`/sovereign`, `/consult-trio`, `/spawn-agent`). 2-of-3 FROSTR + Share 2 monotonic `state_version` fencing, `kind:38005` `NIP-VAULT` public-egress block, `X402ComputeBroker`, peer `kind:3191` Spark bounties, and inbound-only legacy `NIP-90` bridge. |
| **7. BEP-52 `openagents-swarm` + PirateFace / NostrFace (`NIP-35`)** | **Shipped & Protected (`#14680`)** | `runtime/local/torrent-swarm-*.coax`, `runtime/local/pirateface*.coax`, `runtime/local/nostrface-*.coax`, `apps/desktop/src/main/psionic/swarmSeedManager.ts`, `packages/agent/src/plugin/swarmFetcher.ts` | Bundled in `psionic-code` npm tarballs and Desktop (`localModelSeedSwarm = true` default). Seeds/fetches `PQ4A`, `Muse Glimmer 1.5`, `Mistral 5 Nano`, `Inkling 2 Mini`, datasets, and plugin blobs. *(Promo `NIP-XP -> USD` seeding stipends were retired in `#14816`.)* |
| **8. Dual-Ledger USD Swarm Settlement & Plane 3 Pylons** | **Backend Shipped; Web `/mesh` Launch-Gated** | `apps/web/src/server/MeshService.ts`, `apps/web/src/server/lib/swarmDualLedgerSettlement.ts`, `apps/web/confect/tables/meshSwarmPylons.ts`, `vendor/psionic/psionic/lib/peer/*` | Atomic Convex N-leg `usd_micros` split (`worker` stages + `coordinator` + `validator` + `lora_author <= 2500 bps` + `platform`, `STRIKE` withholding) and `/api/mesh/v1/pylons/announce` are live; `/mesh` and `/swarm` web pages are gated off by `isSimpleDec14AllowedPath` during `SimpleDec14Launch`. |
| **9. Web `/mesh` Earn Tab & `/earn` Route** | **Retired in v1 UI (Residual Client Shims Remain)** | `apps/web/src/client/pages/MeshPage.ts:294`, `apps/web/src/client/slices/MeshSlice.ts:93-120, 329-410`, `packages/ui/src/desktop-kit/meshWorkspaceSupplyTabs.ts:130` | `AppRoute.Earn` (`/earn`) and `/mesh/earn` normalize to `tab = "network"`; `MeshPage.ts` marks Earn handlers `// --- Earn (retired in v1) ---` no-ops; `MeshService.getOverview()` returns static `earning: false, claimableRewardMicros: 0`. Dead client commands (`FetchMeshEarnStatusCmd`, `UpdateMeshEarnPrefsCmd`, `ClaimMeshSwarmXpCmd`) and `renderEarnView` remain unreferenced in live tab flows. |
| **10. Desktop `~/.openagents/earn/earn.toml` & `mesh_earn_preferences` Listener** | **Active Locally; Remote Web Producer Pruned** | `apps/desktop/src/main/psionic/earnConfig.ts`, `desktopHostSwarmSync.ts:810-850`, `runtimeFactory.ts:120-129` | Desktop still honors `~/.openagents/earn/earn.toml` (`pirate` → `SwarmSeedManager`, `pylon` → `tailnetInferenceShareEnabled`) and polls for `kind: "mesh_earn_preferences"`, but Web `MeshService.updateEarnPreferences` and `apps/cli/earn.coax` were removed/extracted in `#14815`–`#14816`. |
| **11. USD Starter & Model-Scoped Promo Credits** | **Shipped & Live** | `packages/shared/src/credits.ts`, `apps/web/src/server/CreditLedgerService.ts` | `$10.00` GitHub Starter (`>= 30d` account age, 30d expiry), `$5.00` Agent GitHub Onboarding, `$5.00` Launch v1 Starter (90d expiry), and `$50.00` 3-day `google/gemini-helium` credits (`$1,000/day` global cap); claimable via `/claim` and Psionic Code `/credits` & `/claim`. |
| **12. Unified Psionic Code "Earn Mode" (`psionic/oa-earn`, `/earn`)** | **Specified ([earn-mode-psionic-code-spec.md](earn-mode-psionic-code-spec.md))** | `packages/shared/src/core-plugin-catalog.ts`, `apps/psionic-code/src/capabilities/earn.*`, `apps/web/src/server/routes/inferenceRoutes.ts` | Default-on toggleable v2 plugin (`defaultEnabled: true`, `0` coding-turn token overhead) opening a `$0.00`-cost Cloud `google/gemini-helium` concierge (`X-OpenAgents-Surface: earn-concierge`) to sell **Agent Traces** now and **Compute / GitHub Issues / Bug Reports / Psionic Optimization** next. |

---

## Git & Cross-Repository Recovery Index

Nothing from prior Earn iterations was lost; standalone runtimes and protocol books were split into dedicated repositories or preserved at exact commits:

| Historical / Extracted Artifact | Canonical Location / Sibling Repo | Exact Local Git Inspection Command |
| :--- | :--- | :--- |
| **Prior `docs/earn/historical-audit.md` (`2026-12-13`)** | Superseded by `[historical-audit.md](historical-audit.md)` | `git show 5bc3465d9d:docs/earn/historical-audit.md` |
| **Unified `#authority` `earn-policy.coax` + AC/Thermal Caps (`#14691`)** | `OpenAgentsInc/coax-runtime` | `git show fb89358cb6^:runtime/local/earn-policy.coax` |
| **Live-Wired `openagents earn` CLI (`#14692`)** | `OpenAgentsInc/coax-runtime` | `git show fb89358cb6^:apps/cli/earn.coax` |
| **`openagents pylon` CLI (`wakeup`, `settle`, `train`, `executor`)** | `OpenAgentsInc/coax-runtime` | `git ls-tree -r fb89358cb6^ apps/cli/` |
| **`openagents-host` Mode-S1 OACI Daemon (`host-infer.coax`)** | `OpenAgentsInc/coax-runtime` | `git show fb89358cb6^:apps/daemon/host-infer.coax` |
| **Coax `#authority` Payout & USD-Credit Policies (`runtime/pay/*`)** | `OpenAgentsInc/coax-runtime` & `OpenAgentsInc/coax-bitcoin` | `git ls-tree -r fb89358cb6^ runtime/pay/` |
| **5-Class `earn-xp.ts` & `swarm-xp.ts` Schemas (`#14586`)** | Pruned in `#14816 Phase B` (`0f3810787f`) | `git show 0f3810787f^:packages/shared/src/earn-xp.ts` |
| **Web `SwarmXpRewardsService`, `PylonXpRewardsHelper` & `meshEarnPreferences`** | Pruned in `#14816` (`27b29f2e38`, `0f3810787f`) | `git show 27b29f2e38^:apps/web/src/server/MeshService.ts` |
| **104-Ch Nostr Book & Custom NIPs (`NIP-PYLON`, `NIP-XP`, `NIP-MKT`, `NIP-SOV`)** | `OpenAgentsInc/coax-nostr` | `git ls-tree -r 7a16617b4e^ protocols/nostr/nips/openagents/` |
| **Psionic `#authority` Executor Settlement, Author Royalty & DiLoCo (`peer/*`)** | `OpenAgentsInc/psionic` (`vendor/psionic`) | `ls vendor/psionic/psionic/lib/peer/` |
| **Pre-Nuke Pylon 1.0 & Desktop Settings → Earn (`2026-10-19`)** | Pre-Nuke history (`0b401561a0^`) | `git show 0b401561a0^:docs/compute/pylon-1.0.md` |
| **March 2026 Autopilot `NIP-DS` Mainnet Spark Data Market** | Pre-Nuke history (`1e3869f710^`) | `git show 0e4e077de6:docs/audits/2026-03-22-relay-only-headless-data-market-paid-e2e-audit.md` |

---

## Seven Non-Negotiable Earn Invariants

1. **Anchor Earning on Indispensable Daily Product Usage:** Standalone compute-seller apps without organic demand become treasury drains (`GPUtopia 1.0`, April 2026 presence Pylon). Monetization works when embedded inside a daily driver (`Psionic Code`) where developers naturally produce high-value trajectories, skills, and plugins (`Ep. 310`).
2. **Never Pay Presence, Uptime, or Self-Claims:** Only cryptographically verified work settles value — `ATIF-v2.0` structural + `atifTraceTripwire` verification (`Dave` Share 2 / `DataBrokerService`), two-arm `ext-eval-v2` Reach/Restraint/Safety Wald CIs (`Psionic Gym`), active BEP-52 Merkle block proofs, or blind-canary / replay verdicts.
3. **Strict Two-Rail Currency & Reputation Separation:**
   - OpenAgents v1.0 Web & Desktop UI = **USD credits only** (`usd_micros`, `0` sats/Bitcoin/Lightning chrome).
   - Psionic Code `>= 0.5.0` & Sovereign Agents = **Bitcoin-only** (Bitcoin, Lightning, Spark L2 — never altcoins, EVM, Solana, USDC/USDT, or Cashu).
   - `NIP-XP` (`kind:3193`) = **strictly non-monetary reputation** (`monetaryValueAlwaysZero: 0` enforced by `assertXpNonConvertibleToMoney`).
4. **Exact Integer Conservation & Zero-Loss Fan-Out:** Every multi-leg settlement (`capabilityReceipt.ts`, `authorRoyaltySweeper.ts`, `swarmDualLedgerSettlement.ts`, `executor-settlement.coax`) enforces exact integer conservation (`price === refund + author + deps + platform`), `BigInt` Hamilton largest-remainder DAG fan-out, and `0` royalty accrual on `failed_before_answer` / `STRIKE`.
5. **Fail-Closed Local Redaction + Independent Server/Share-2 Tripwires:** Secret and PII scrubbing (`runtime/local/kernels/secret-scrub.coax` zero-mutant Wasm kernel + `scanAtifForSecrets` + `scrubBip39MnemonicsInText`) runs locally before upload AND fails closed (`422` / Share-2 refusal) on the buyer side; prompt-injection hits clamp discretionary bonuses (`bonusBps = 0`).
6. **Self-Custodial & Threshold-Guarded Keys, Never Custodial Hot Pots:** User wallets derive deterministically from one local OS-Keychain-wrapped BIP-39 seed (`SpendPolicy` `autoApproveMaxSats = 0` by default); autonomous Sovereign Agents use 2-of-3 FROSTR (`BifrostNode` + isolated Share 2 `PolicyTreasurySigner` with monotonic `state_version` fencing) and physically block `kind:38005` `NIP-VAULT` egress to public relays.
7. **Truthful Settlement Markers (`real_bitcoin_moved`):** No UI, CLI, or receipt may mark a payout settled unless a real cryptographic preimage, Spark `TransferId`, or ACID Convex ledger entry exists; ambiguous network timeouts persist as `payout_in_flight` / `pending_unknown` against rolling spend caps until idempotently reconciled via deterministic RFC-4122 UUIDv5 keys (`normalizeSparkTransferId`).
