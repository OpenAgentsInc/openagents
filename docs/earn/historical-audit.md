# Earn Mode — Full Codebase & Historical Audit

- **Audit Baseline:** `origin/main` @ `a9f03ee975` (`2026-12-13`)
- **Historical Range:** `2023-08` (GPUtopia 1.0) → `2026-10-27` (The Nuke, `0b401561a0`) → `2026-12-13` (`a9f03ee975`)
- **Scope:** Every code path, `#authority` policy, CLI command, daemon, Convex table, HTTP route, Desktop/Web/iOS surface, protocol spec, transcript, and retired historical implementation relevant to **Earn Mode** (supply-side compute, inference, model seeding, training, validation, and security/reproducible-build earning).

---

## Executive Summary

"Earn Mode" has been reinvented across **nine distinct architectural eras** over three years—starting as **GPUtopia 1.0** (browser WebGPU + Lightning sats in 2023), evolving through **NIP-90 DVM "Sell Compute"**, **Presence-Paid Pylon**, **Multi-Earning Node / Tassadar**, **Pre-Nuke Pylon 1.0 + Desktop/Web Earn**, and re-emerging post-Nuke as a **Unified Multi-Class Earn Mode + Darklit Model Mesh** backed by Coax `#authority` policies, BEP-52 PirateFace seeding, 4-tier confidential inference (`OACI PQ2 0x0301`), and dual-ledger settlement (Convex ACID USD credits in v1.0 UI + headless Spark N-leg rails on CLI/protocol).

### Current State Verdict (`origin/main` @ `a9f03ee975`)

Several major vertical slices are **shipped and working end-to-end**, while the **unified "Earn Mode" control plane is currently split across three disconnected configs/surfaces**:

1. **Working end-to-end today:**
   - **Pirate (BEP-52 torrent seeding → NIP-XP → USD Pro credits):** `SwarmSeedManager` (default ON in Desktop via `localModelSeedSwarm = true`), `swarmXpResponder`, `/api/xp/swarm/*`, `SwarmXpRewardsService`, and `/mesh` Earn tab claims.
   - **Pylon Mode-S1 OACI inference + owner preemption + `kind 31991` wakeup:** `#authority runtime/agent/q_split_routing.coax`, `apps/daemon/host-infer.coax`, `apps/desktop/src/main/psionic/host-infer-local.ts`, `apps/cli/pylon-wakeup.coax`, and `POST /api/mesh/v1/pylons/announce`.
   - **Dual-ledger Swarm settlement:** `#authority runtime/pay/{usd-credit,payout}-policy.coax`, atomic Convex 4-leg USD settlement (`settleSwarmTurnAtomicInternal`), and headless Spark N-leg + Ch 273 K=3 settlement (`apps/cli/pylon-settle.coax` + `DesktopWalletRpcServer`).
2. **Implemented, tested, but disconnected / split-brain:**
   - **Three conflicting enable flags:** `runtime/local/earn-policy.coax` (`earn.toml`, default `enabled = true`), `apps/daemon/host-infer.coax` (`pylon_earn_enabled`, default `false`), and Electron Desktop (`tailnetInferenceShareEnabled`, default `false`, vs `localModelSeedSwarm`, default `true`).
   - **`openagents earn` CLI (`apps/cli/earn.coax`) is config-only:** It reads/writes `~/.openagents/earn/earn.toml` and runs host probes, but never starts, stops, drains, or signals `openagents-host` or `openagents-swarm`. Neither `host-infer.coax` nor Desktop reads `earn.toml` or calls `earn_admit_job()`.
   - **Web → Desktop preference sync is dropped:** `MeshService.updateEarnPreferences()` persists to Convex `meshEarnPreferences` and dispatches a `mesh_earn_preferences` control command to online Desktop hosts, but `apps/desktop/` does not handle `kind: "mesh_earn_preferences"`.
   - **Duplicate / orphaned UI:** `packages/ui/src/desktop-kit/EarnModeView.ts` is exported and tested, but **not mounted anywhere** in `apps/web/` or `apps/desktop/`. `/mesh` renders its own inline `renderEarnView` inside `meshWorkspaceSupplyTabs.ts`, and `/earn` does not exist as a route or redirect.
3. **Spec-only / partial:**
   - Autonomous idle-GPU schedulers for **Wizard** (Behavioral Surgery LoRAs), **Rogue** (`oa:rogue-scope:v1` whitehat audits), and **Builder** (reproducible rebuilds) are not yet wired to `earn-policy.coax`; `/api/mesh/earn/status` uses a `forgeJobs.length * 100` heuristic for Wizard XP and static labels for Rogue/Builder.
   - Thermal throttling is spec-only; AC-power gating (`only_on_ac`) exists in `host-infer.coax` but not in `earn-policy.coax`.

---

## Part 1: Historical Chronology (`2023-08` → `2026-12-13`)

| Era | Dates | Name / Concept | Stack & Settlement | Outcome / Pivot |
| :--- | :--- | :--- | :--- | :--- |
| **0. GPUtopia 1.0 → 2.0** | `2023-08` – `2025-05` | GPUtopia / Agent Store / OpenAgents Compute | Next.js + Laravel + Python (`queenbee`/`workerbee`) + WebGPU; Alby LN sats + Stripe | 560 users, ~150k LN payments, ~200 GPUs; folded into OpenAgents (`2023-12-12`) due to **demand gap** (plentiful sellers, no real buyers). |
| **1. Sell Compute & Pylon v0** | `2025-12` – `2026-02` | `crates/compute` (NIP-90 DVM) + `crates/pylon` v0.1 + `apps/autopilot-desktop` | Rust (`wgpui`/`winit`, Ollama/llama.cpp/Metal), Nostr NIP-90/NIP-89, Spark wallet | Grew into "seven products in one crate" (daemon, buyer, provider, wallet, host, RLM swarm, bridge); pruned with the Rust workspace. |
| **2. Compute Market & Presence Pylon** | `2026-03` – `2026-05` | `apps/pylon` v0.1.2–v0.2.4, Nexus treasury | TS/Bun, LDK → MDK Lightning wallets | Paid **825k sats/week** for presence/uptime; suffered payout incidents (cap overwrite, SDK drift, silent zero-pay) + demand gap. |
| **3. Multi-Earning Node & Tassadar Run** | `2026-06` – `2026-07` | Pylon v1.0.0–v1.0.5 ("earning node") + Khala coding fleet | Bun/Effect + Autopilot Desktop + MDK/BOLT12/Spark | 33 RCs in 4 days (mostly wallet bugs); paid Tassadar training run (`2026-06-18`, Ep. 238); folded into IDE. |
| **4. The Great Retirement** | `2026-07-14` – `2026-09-18` | Money-site & Provider Mode retirement | Deleted `apps/autopilot-desktop`, `provider-nip90.ts`, `multi-earning-ledger.ts`, wallet stack, TS roots | Explicitly documented as retired (`f688901e72`); preceded by `dabc08102f` (Sep 18 Nuke). |
| **5. `coder earn` & Pre-Nuke Pylon 1.0 Earn UI** | `2026-09-19` – `2026-10-24` | `coder earn` grammar + Rust GPUI `apps/openagents` Settings → Earn + Paired Web Earn | Rust GPUI + `openagents pylon` CLI + Psionic + NIP-PYLON (`30200`)/NIP-CJ (`25900`/`26900`) + Spark/LN sweeps (85% split) | Cleanest pre-Nuke Earn UX: thin CLI view, owner-first lease, battery/hot pauses, deterministic Clef/text checks, wallet-free provider. |
| **6. The Nuke** | `2026-10-27` | `0b401561a0` ("Nuke") | Full repo reset to Coax-first architecture | Retired old Rust/TS workspaces; deprecated legacy `/v1/earnings/*` and `/pylons/live` heartbeats (`docs/2026-10-28-coder-service-deprecation.md`). |
| **7. Post-Nuke Executor & Power Ceilings** | `2026-11-02` – `2026-11-26` | Verse OS 70% GPU power ceiling + Executor Network + NIP-REG/x402 | Coax `#authority` + Spark 2/3-leg settlement | `be7e8fceef` (70% GPU serving ceiling), `ed2efdc890` / `0365aaa96e` / `e622a2550d` (Spark mainnet settlement & external Pylon onboarding), `23a8e13791` (x402 author payouts). |
| **8. Pirate XP & Unified Multi-Class Earn Mode** | `2026-12-08` – `2026-12-09` | Torrent Seeding XP MVP → Multi-Class NIP-XP → Wave E0 Earn Mode → Default-On | Coax `#authority` (`earn-policy.coax`, `apps/cli/earn.coax`) + Effect/TS + Convex ACID USD credits + Darklit v2 (`EarnModeView`) | Strict **Two-Ledger Separation** (non-spendable `NIP-XP` + USD-only v1 UI credits); 5 XP classes; 4-tier confidential inference; flipped to **default-on** (`24d270d88a`). |
| **9. GPUtopia Reboot & Darklit Model Mesh** | `2026-12-09` – `2026-12-13` | `/mesh`, `/swarm`, `/playground`, Dual-Ledger Settlement, 4-Plane One Organism | Shared `PlatformConsoleShell`, `MeshWorkspaceView`, Convex `mesh*` tables, `OACI PQ2 0x0301`, IR7 canaries, USD v1 + headless Spark N-leg | Complete two-sided Buy/Sell Model Mesh reboot with atomic 4-leg USD settlement + headless Spark/Ch 273 K=3 rails. |

---

## Part 2: Pre-Nuke History Deep Dive (`2023-08` → `0b401561a0^`)

### Era 0: GPUtopia 1.0, Agent Store & GPUtopia 2.0 (`2023-08` – `2025-05`)
- **Sources:** `docs/gputopia/01-repo-audit.md`, `0b401561a0^:docs/compute/compute-for-bitcoin.md`, `0b401561a0^:docs/compute/pylon-1.0.md` (Appendix B), `docs/transcripts/{001,009,013,014,019,138,144,174}.md`.
- **Architecture:** Six historical repos (`gputopia` Next.js 14, `gputopia-laravel` PHP/Livewire, `queenbee` Python FastAPI fan-out hub, `workerbee` Python CLI for GGUF/SDXL/FastEmbed/LoRA, `databee`, `meshcontroller`). Offered an OpenAI-compatible API (`/v1/chat/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/fine_tuning/jobs`) backed by browser WebGPU (`@mlc-ai/web-llm`) and native GPU workers.
- **Milestones:** Beta v1 (`2023-09-12`) closed with 560 users and ~150,000 Lightning payments (`2023-09-17`); buyer UI charged 7 sats/inference (6 to provider); ~200 GPUs connected (`2023-11-19`); folded into OpenAgents (`2023-12-12`). Early earnings dashboard mocks landed in this repo in `4c0a77e4c1` (`2024-02-10`) and `1d740aa9c5` (`2025-03-23`, Onyx). In `2024-12-13` (Ep. 144) **Pylon** was first introduced as a Tauri desktop Ollama node over MCP; in `2025-05-14` (Ep. 174) "GPUtopia 2.0" rebooted the concept as OpenAgents Compute over NIP-90.
- **What worked:** The two-sided **Buy / Sell** top navigation and `gputopia-laravel`'s seller state machine (`Load Model` → `%` progress → `Listening for jobs` + live payout timeline).
- **What failed:** Plentiful sellers, almost zero real buy-side demand (Ep. 138, Ep. 174); hardcoded flat `+6/-8` sat accounting in Next.js routes; plaintext prompts crossing Pusher/Queenbee; Alby OAuth friction; fragile multi-GB PyInstaller CUDA/PyTorch bundles.

### Era 1: NIP-90 DVM "Sell Compute" & Rust `crates/pylon` v0.1 (`2025-12` – `2026-02`)
- **`491c0eba46` (`2025-12-09`):** `docs: Fix bitcoin economy framing - sell compute, not "agents earn"`—reframed around selling spare/stranded compute to the swarm network with a built-in Bitcoin wallet.
- **`c6d259814a` (`2025-12-15`):** `feat(compute): add NIP-90 DVM desktop app for selling compute` (`crates/compute/`): Rust `wgpui`/`winit` desktop app with BIP39 unified Nostr+Spark identity, AES-GCM/Argon2 `SecureStore`, `DvmService` + `OllamaService`, and `EarningsTracker` (`crates/compute/src/domain/earnings.rs`, `ui/earnings_panel.rs`).
- **`06d522ea1a` / `fa774cc430` / `65641fd2f6` / `161b2fc9b1` (`2025-12-21`–`2025-12-24`):** Directive `d-008` unified Data/Compute/Skills marketplace, provider & earnings CLI, Spark SDK integration, minute-level earnings buckets, NIP-32 reputation.
- **`9385f8e18f` / `ddc214ba28` / `f12e2f963d` (`2025-12-27`–`2025-12-28`):** `crates/pylon` compute provider with Spark payments, daemon, SQLite, host mode, and payments enabled by default; integrated into Autopilot (`3721747e5d`) and neobank (`92112b8e28`), plus Metal/GGUF/WebGPU backends (`b435aaede9`, `2e46348261`). `8f7fa5f4d0` (`2026-01-25`) moved `apps/autopilot-desktop/` into the monorepo.
- **What failed:** `crates/pylon` absorbed seven products in one crate (daemon, provider, buyer, wallet, host, RLM swarm, browser bridge) and was pruned with the Rust workspace.

### Era 2–3: Compute Market, Presence-Paid Pylon, Multi-Earning Node & Khala Fleet (`2026-03` – `2026-07`)
- **`2026-03`–`2026-05`:** `apps/pylon` (v0.1.2–v0.2.4) supplied the Compute Market; April 2026 presence-paid "compute miner" paid **825,000 sats/week** from the Nexus treasury (`04410fc291`, `2026-04-23`). Wallet rails churned across Spark → LDK → MDK (`moneydevkit`).
- **`2026-06-11`–`2026-06-20`:** Bun/Effect Pylon v1.0 ("multi-earning node", 33 RCs in 4 days → `e738443e13` v1.0.0, `192a065fb0` v1.0.5) shipped with `autopilot-ui` earnings/provider panels (`753a0e544a`, `fd5501ed6b`), Tassadar executor-trace Bitcoin payouts (`987cf677a4`, `2026-06-14`), spare-capacity owner default policy + Lane C fanout (`ae9baffe99`), and multi-earning receipt integrity checks (`c809d282c4`, `ce839a776e`, `6cfcb29792`).
- **`2026-06-28`–`2026-07-08`:** Pylon pivoted to routing Khala's coding fleet (`dced8ed4fe`, `cf287282a7`, `514ad21d58` `fold Pylon into Khala Code`).
- **What failed:** Presence payouts bought beacons instead of real work; April payout incidents (deploy overwrote daily cap, SDK drift, silent zero-pay); wallet-in-provider drove most of June's 33 RCs; demand remained thin outside treasury-funded runs.

### Era 4: The Great Retirement (`2026-07-14` – `2026-09-18`)
- **`21e82ce829` (`2026-07-14`):** `feat(vp1): retire money sites and wallet authority` deleted `mdk-sidecar`, `mdk-tips-buffer`, `mdk-treasury`, `provider-nip90.ts`, `labor-market.ts`, `multi-earning-ledger.ts`, and the wallet stack.
- **`bbccd6ad47` (`2026-07-14`):** Deleted `apps/autopilot-desktop`.
- **`f688901e72` (`2026-08-25`):** `Say that provider mode is retired, not implemented`—rewrote `apps/pylon/README.md` and provider-loop docs to admit honestly that `pylon provider go-online/go-offline` was local bookkeeping that opened no socket and earned nothing, and flagged `labor-job-state.ts`'s `settle: { delivered: "settled" }` edge as naively paying a provider's own self-claim.
- **`d613b8ea22`–`a098b3e29f` (`2026-08-28`) & `dabc08102f` (`2026-09-18`):** Deleted legacy TypeScript roots/packages and executed an earlier Nuke.

### Era 5: `coder earn` Grammar & Pre-Nuke Pylon 1.0 + Desktop/Web Earn Mode (`2026-09-19` – `2026-10-24`)
This era produced the **cleanest pre-Nuke Earn Mode design**, directly informing post-Nuke Wave E0:
- **`b7f00f4ce8` (`2026-09-19`, `0b401561a0^:docs/coder-earn.md`):** Defined the single-device `earn` CLI grammar (`on|off|status|doctor|limit|serve|board`), `~/.openagents/earn/earn.toml` (`0600`) with memory/disk/hours/`idle_only` governors, LaunchAgent/systemd supervision, and Ed25519 receipt → cent-denominated ledger settlement.
- **Pylon P1–P4 (`2026-10-07`–`2026-10-15`):** Free Nostr Pylon jobs on Psionic (`a6eb9acadc`), background lease + NIP-OA owner tags (`a54746f1c3`), check verdicts + `pylon-check` XP (`13ecbcd965`), paid jobs + NIP-X402 (`d372bd11f6`, `8be7056144`), gateway Pylon upstreams (`9b627e9d3b`), `NIP-ATT` Confidential Space attestation (`0ed067c373`), Psionic Clef calibrated decision checks (`98b88697cc`), and private payment proofs (`70c22c223b`).
- **Pylon 1.0 (`7ec01d9444`, `0b401561a0^:docs/compute/pylon-1.0.md`, `7dbbc57073`–`40add3218e`, `2026-10-19`):** `openagents pylon up|down|status|id|setup|plan|verify|logs|mcp|earnings|payout set`. Rules: dial-out only over Nostr (`NIP-PYLON 30200`, `NIP-CJ 25900/26900` over NIP-44), deterministic self-check before serving, sampled re-checks in centred-log space (cheating forfeits unpaid balance), **85% (8,500 bps) of real customer revenue**, zero presence pay, and **no wallet/seed inside Pylon** (CLI/gateway swept to Spark or Lightning address via `dd9457ab7a`).
- **Desktop Settings → Earn (`6a7cd7a7b3`, `2026-10-19`):** `0b401561a0^:apps/openagents/crates/ui/src/settings/earn.rs` (1,318 lines, Rust GPUI): thin view over `openagents pylon --json` polling every 10s, single Earn switch (`pylon up --yes`/`down`), plain-word statuses (`Serving`, `Paused: you're using this computer`, `Paused: on battery`, `Paused: this computer is too hot`, `Setting up: downloading the model`), today's checked decisions + earned/paid sats, Spark balance or Lightning payout destination, and battery/heat pause toggles.
- **Paired Browser Web Earn (`eb73bf7532`, `71b6fdf3e9`, `15067682c6`, `2026-10-20`):** `apps/openagents/crates/chat-view/src/earn.rs`, `settings_forms/earn.rs`, `web/client/src/earn.rs`, `web/pylon-card/src/app.rs`—exposed `PylonStatus`/`PylonEarnings`/`PylonSettings` (observe) and `PylonUp`/`PylonDown`/`PylonSetPause` (run) over device-room RPC while keeping payout-destination edits strictly local to the physical machine.
- **Public Earnings Receipts (`a6077b636a`, `2026-10-20`):** `apps/openagents/crates/account/src/public/earnings.rs`—per-receipt Show/Hide on public profiles for Pylon, Plugin sales, and Tips.

---

## Part 3: Post-Nuke Evolution (`0b401561a0`, `2026-10-27` → `a9f03ee975`, `2026-12-13`)

1. **The Nuke & Legacy Deprecation (`2026-10-27`–`2026-10-28`):** `0b401561a0` reset the repo to Coax-first. `docs/2026-10-28-coder-service-deprecation.md` documented retiring legacy `api.openagents.com` `/v1/earnings/*`, `/v1/billing/*`, `/api/mdk*`, and `/pylons/live` heartbeats after auditing `money.published_earnings`.
2. **Power Ceilings, Executor Network & USD-Only v1 UI Rule (`2026-11-02`–`2026-11-27`):**
   - `be7e8fceef` (`2026-11-02`): Verse OS V5 introduced a **70% GPU serving power ceiling** (later generalized into `earn.toml`'s `gpu_power_cap_w`; `os/` was retired in `569d19be97`).
   - `5c452a3ed9` / `b862525f3e` / `2469e41bec` / `0121277a65` / `ed2efdc890` / `0365aaa96e` / `e622a2550d` (`2026-11-20`–`2026-11-21`): Executor Network master spec, 4-tier quarantine audit policy, `NIP-PYLON` executor/validator/training lanes, Local-SGD DiLoCo + Byzantine checks, 2/3-leg Spark mainnet settlement, and External Pylon onboarding CLI.
   - `23a8e13791` (`2026-11-26`): `NIP-REG`/`NIP-EVAL` registry with metered x402 calls and Lightning/Spark author payouts.
   - `2026-11-27` (`docs/business/2026-11-27-referrals-and-promo-credit-spec.md`): Owner rule established **USD credits only in OpenAgents v1.0 UI** (zero sats/Bitcoin/Lightning in web/chat/account UI).
3. **Pirate XP MVP (`1184ecd544`, `2026-12-08`, `#14534`–`#14537`):** Shipped Torrent Seeding XP (`NIP-XP swarm-seed`) → Pro USD Credits end-to-end: `NIP-XP.md`, BEP-52 16 KiB Merkle block proofs, `packages/shared/src/swarm-xp.ts`, `SwarmXpRewardsService.ts`, `/api/xp/swarm/*`, Desktop `swarmXpResponder.ts`, `$25/mo` per-account cap, `$5,000/mo` global circuit breaker, 30-day credit expiry, and `kind 3194` clawbacks.
4. **Unified Multi-Class Earn Mode & 4-Tier Confidential Inference (`c1b3e09768`, `278577fb27`, `732d89c29e`, `2026-12-08`):** Unified Pirate, Pylon, Wizard, Rogue, and Builder XP classes with 4-tier `RFC-002` confidential inference (`1.0×` → `3.0×`), strict **Two-Ledger Separation**, and Mesh-LLM shared serving (`LOCAL > TRUSTED > MESH`).
5. **P2P Pylon & Pylon XP (`51081f6fef`, `2026-12-08`, `#14555`):** Shipped `#authority runtime/local/pylon-route-policy.coax` (241 mutants, 0 survived), origin-signed gossip, `@private`/`@incognito`/`@tier` routing, `pylon-xp.ts`, `PylonXpRewardsHelper.ts`, Convex `xpVerifiedAwards`, and `PA_VERDICT_STRIKE` → `3194` revocations.
6. **Wave E0 Earn Mode (`815501d40c`, `2026-12-08`, `#14586`) & Default-On Flip (`24d270d88a`, `2026-12-09`):** Landed `#authority runtime/local/earn-policy.coax` (0 surviving mutants), `apps/cli/earn.coax`, `packages/shared/src/earn-xp.ts`, and Darklit v2 `EarnModeView.ts`. `24d270d88a` flipped `earn_default_config().enabled` from `false` → `true` (defaulting to owner-first `both_me_first`).
7. **GPUtopia Reboot & Darklit Model Mesh (`7d3f3a3ca5`, `ee135f7c9b`, `e8e44681af`, `370fb209c3`, `a64e6f3531`, `936cb1ab6f`, `2026-12-09`):** Audited all six historical GPUtopia repos (`docs/gputopia/01-repo-audit.md`), extracted `MeshWorkspaceView`, added Convex `meshEarnPreferences`/`meshApiKeys`/`meshForgeJobs`, `MeshService`, `/api/mesh/*`, `oa_live_` auth, and OpenAI-compatible `/api/v1/chat/completions`, mounting `/mesh` across Web, Desktop, and Mobile.
8. **Dual-Ledger Settlement, Shared Console Shell & P0 Seams (`995fbe2075`, `78a88585d0`, `3dbca1db2e`, `a9f03ee975`, `2026-12-12`–`2026-12-13`):** Shipped live USD-micro + headless Spark N-leg/Ch 273 K=3 dual-ledger settlement, shared Darklit v2 `PlatformConsoleShell` across `/playground` and `/mesh`, unified `/mesh` + `/swarm`, and closed P0 cross-process seams (`OACI PQ2 0x0301`, SHRINCS receipts, IR7 SSE, `dynamicSwarmPylons`, `POST /api/mesh/v1/pylons/announce`, Electron `openagents-host` supervision, `pylon train` DiLoCo, and `pylon watch-wakeup`).

### Supporting Transcripts
- **Ep. 001 / 013 / 019 (`2023-11`):** Original GPUtopia open-model + Bitcoin integration.
- **Ep. 138 & Ep. 174 (`GPUtopia 2.0`):** Post-mortem of GPUtopia 1.0's demand gap; proposed autonomous agents as the missing buy-side demand.
- **Ep. 200 (`2026-01-02`):** Network economy where idle machines sell verified jobs while you sleep, skills earn per-invocation royalties, and underwriters police market honesty.
- **Ep. 237 (`2026-06`):** Multi-mode Pylon earning (inference, Tassadar training, forum tips) embedded in Autopilot and standalone.
- **Ep. 290:** Pooling consumer gaming GPUs into ambient compute.
- **Ep. 305 (`Model Torrents`):** Previewed **Earn Mode** as the unified way installing OpenAgents Desktop monetizes a computer across seeding, inference, fine-tuning, embedding, and agent labor (XP → credits → Bitcoin).

---

## Part 4: Current Codebase Audit (`origin/main` @ `a9f03ee975`)

### 4.1 Coax `#authority` Policy & Runtime

#### `runtime/local/earn-policy.coax` & `runtime/local/tests/earn-policy-checks.coax`
- **Status:** Implemented (`#authority`, 0 surviving mutants) and tested, **but only loaded by `apps/cli/earn.coax`** (unused by `host-infer.coax` and Desktop).
- **Schema (`EarnConfig`):** `enabled: bool`, `mode: int` (`only_me=1`, `both_me_first=2`, `dedicated=3`, `overnight_bare=4`), `disk_max_gib` (`[1..65536]`, default `100`), `upload_mbps` (`[1..100000]`, default `50`), `gpu_idle_after_sec` (`[0..86400]`, default `120`), `gpu_power_cap_w` (`[0..1500]`, default `250`), `hours_start_utc`/`hours_end_utc` (default `00-24`), `min_tier`/`max_tier` (`open`..`tee-cloud`), and 5 class toggles (`pirate=true`, `pylon=true`, `builder=true`, `wizard=false`, `rogue=false`).
- **Default (`earn_default_config()`):** `enabled = true`, `mode = both_me_first` (flipped in `24d270d88a`).
- **Admission (`earn_admit_job`):** Enforces valid config, `enabled`, `mode != only_me`, class toggle, fail-closed `oa:rogue-scope:v1` validation for `rogue` (`earn_validate_rogue_scope`), UTC wraparound schedule window (`earn_hour_in_window`), owner-first preemption in `both_me_first` (denies when `owner_active` or when `pylon`/`wizard` has `idle_sec < gpu_idle_after_sec`), tier bounds (`open` `1.0×` → `hardened-os` `1.5×` → `measured-bare-metal` `2.25×` → `tee*` `3.0×`), and disk/upload/GPU power caps. Also provides `earn_overnight_bare_plan` for `bootctl set-oneshot openagents-os-bare.conf`.
- **Gap:** Contains **no battery or thermal guard** (`only_on_ac` lives separately in `host-infer.coax`; thermal cap is unimplemented), and **`earn_admit_job()` is never invoked by any live runtime or daemon**.

#### `runtime/agent/q_split_routing.coax`, `apps/daemon/host-infer.coax`, `apps/daemon/host-providers.coax`
- **Status:** **Shipped & wired** for Mode-S1 Pylon (`OO-03`), using a **separate config schema** from `earn-policy.coax`.
- **`q_split_routing.coax` (`#authority`):** Enforces `QS_TIER_LOCAL > QS_TIER_TRUSTED > QS_TIER_MESH (0)`. Admits unauthenticated `QS_TIER_MESH` peers only when `pylon_earn_enabled == true` AND route is `/v1/oaci/*` (refuses cleartext `/v1/chat/completions` with `mesh_cleartext_refused`). Enforces `pylon_paused` (`503 pylon_paused`), `only_on_ac && !on_ac` (`503 pylon_on_battery`), owner preemption (`< 5 ms` abort of active MESH turns), and `503 pylon_owner_busy`.
- **`apps/daemon/host-infer.coax`:** Owns JSON config fields `pylon_earn_enabled` (**default `false`**, conflicting with `earn-policy.coax`'s `true`), `pylon_paused` (`false`), `only_on_ac` (`true`), `local_kv_reserve_pct` (`35`), plus CLI flags (`--pylon-earn`/`--earn-mode-s1`, `--disable-pylon-earn`, `--pylon-paused`) and HTTP endpoints (`GET /v1/infer/info`, `POST /v1/infer/pylon`, `GET /v1/oaci/keys`, `POST /v1/oaci/chat/completions`, `POST /v1/oaci/completions`).
- **`apps/daemon/host-providers.coax`:** No Earn/Pylon/OACI references.

#### Settlement Policies (`runtime/pay/`)
- **Status:** **Shipped & wired** across both ledgers (`995fbe2075`):
  - `runtime/pay/usd-credit-policy.coax`: USD-micro N-leg split across 1..8 weighted stages + coordinator + validator + Surgical LoRA author (`<= 2500 bps`) + platform fee, deterministic dust to `stage_0`, STRIKE withholding.
  - `runtime/pay/payout-policy.coax`: Ch 273 K=3 DiLoCo survival bonus + sub-sat msat epoch dust conservation (`paid + held == earned`).

---

### 4.2 CLI (`apps/cli/`)

- **`apps/cli/main.coax`:** Dispatches both `openagents earn` (`earn_main`) and `openagents pylon` (`pylon_main`).
- **`apps/cli/earn.coax` (`openagents earn`):**
  - Subcommands: `on [--mode both|dedicated|overnight-bare]`, `off [--drain]`, `status [--json]`, `doctor [--json]`, `limit <field> <value> [--json]`, `overnight-bare [--json]`.
  - Reads/writes `~/.openagents/earn/earn.toml` (`0600`).
  - **Gap:** Pure config editor + host probe. Never starts, stops, drains, or signals `openagents-host`, `openagents-swarm`, or `scripts/join-pylon.sh`. `--drain` is only echoed back in JSON output.
- **`apps/cli/pylon*.coax` (`openagents pylon`):**
  - `pylon.coax`: `onboard`, `verify-relay`, `start`, `status`, `routes`, `sync-model`, `earn-status`, `train`, `watch-wakeup`, `stop`, `logs`, `claim`, `unclaim`, `list`, `executor`, `validate`, `settle`, `pool-feed`. `start/stop/status/logs` wrap `scripts/join-pylon.sh`; `earn-status` checks `join_pid(model)` and returns static tier multipliers without reading `earn.toml`.
  - `pylon-wakeup.coax`: Subscribes over WSS to Nostr `kind 31991` (`oa:pylon:wakeup:v1`) beacons, verifies BIP-340 signatures, wakes local `openagents-host` via signed `POST /v1/infer/pylon` + `POST /v1/infer/ensure`, and posts to `--announce-url` (`/api/mesh/v1/pylons/announce`).
  - `pylon-onboard.coax`: `wasm-exec-v1` digest self-test, NIP-06 key inspection, `~/.openagents/modules/`, settled ledger rows.
  - `pylon-executor.coax`: Runs `wasm-exec-v1` benchmarks, emits `kind 30210` receipts, replays and emits `kind 30211` verdicts + `kind 1985` NIP-32 labels.
  - `pylon-train.coax`: DiLoCo W5 `outer` (`psionic-qwen4-tpu-train --mode diloco-outer`) & `worker` (`openagents-host p2p psionic-mesh --role worker`).
  - `pylon-settle.coax`: Headless N-leg Spark settlement (`--wallet-bridge dry-run|spark-helper|desktop-rpc`), persisted `epoch-dust.jsonl` & `survival-bonuses.jsonl`, `--verify-relay` for `kind 30210/30211`; tested end-to-end in `apps/desktop/src/main/wallet/pylonSettleDesktopRpc.test.ts` and `apps/cli/tests/pylon_settle_e2e.sh`.

---

### 4.3 Shared Packages (`packages/shared/`, `packages/ui/`, `packages/agent/`)

- **`packages/shared/src/earn-xp.ts` (`tests/earn-xp.test.ts`):** Re-exports `swarm-xp.ts`; defines the 5 `XP_CLASSES` (`pirate`, `pylon`, `wizard`, `rogue`, `builder`), 6 `AT_LEVELS` (`open` `1.0×` → `tee*` `3.0×`), 12 `EARN_XP_RULES`, canonical anti-farming uniqueness keys for 7 rules, `oa:rogue-scope:v1` (`kind 30195`) fail-closed validator + BIP-340 signer, and `kind 3193`/`3194` ledger derivation (`deriveEarnXpLedgerFromEvents`).
- **`packages/shared/src/swarm-xp.ts`:** `trainer-curve-v1` (`floor(100 * level^1.5)`), seeding tiers (`S >= 25 GB`, `A >= 8 GB`, `B < 8 GB` + scarcity bonus when `< 5` seeders), USD Pro Credit conversions (Ledger 2, 30-day expiry, `$25/mo` account cap, `$5,000/mo` global circuit breaker: one-time milestones `40 XP -> $2.00`, `300 XP -> $5.00`, `1,100 XP -> $15.00`; weekly stipends `40 XP -> $1.00`, `120 XP -> $3.00`, `300 XP -> $6.25`), and HTTPS tracker transport guard.
- **`packages/shared/src/mesh.ts`:** Effect Schema contracts for `/api/mesh/*`, `MeshPrivacyTier`, and `@tier:<tier>` / `X-OpenAgents-Min-Tier` parsing.
- **`packages/ui/src/desktop-kit/EarnModeView.ts` (`EarnModeView.stories.ts`, `tests/earn-mode-view.test.ts`):** **Implemented but orphaned**—exported from `desktop-kit/index.ts`, never mounted in `apps/web/` or `apps/desktop/`.
- **`packages/ui/src/desktop-kit/MeshWorkspaceView.ts`, `meshWorkspaceSupplyTabs.ts`, `meshWorkspaceTypes.ts`:** **Shipped & wired** on `/mesh`. Renders its own inline `renderEarnView` (toggle earning, claim rewards, 5 class switches, activity feed) alongside `network`, `playground`, `forge`, `api`, `credits`, and optional `wallet`. Also wrapped by `UiGpuTopiaShowcase.ts` at `/ui/gputopia` with mock data.
- **`packages/agent/`:** Ships OACI client (`src/q/oaciClient.ts`, `remoteQwen4Client.ts`, `stepAlgebraDispatcher.ts`), P2P pylon routing (`src/p2p/client.ts`), `openagentsOsBridge.ts`, and `sidecars/swarmOperations.ts` + `swarmXpResponder.ts`.

---

### 4.4 Web & Convex Backend (`apps/web/`)

- **Convex Tables (`apps/web/confect/tables/`):**
  - `meshEarnPreferences.ts`: Per-account `enabled`, `mode` (`only_me | both_me_first | dedicated | overnight_bare`), `classes` (`pirate`, `pylon`, `wizard`, `rogue`, `builder`), `updatedAtMs`.
  - `meshSwarmPylons.ts`: `PLANE_3` Pylon announcements (`pylonId`, `ownerAccountId`, `pylonPubkey`, `endpointUrl`, `oaciKeysUrl`, `oaciEnabled`, `atLevel` 1..4, `zdrCapable`, `pylonXpLevel`, `strikes`, `swarmMode` `S1_whole|S2_split|S3_moa`, `modelMerkleRoot`, `warmLoras`, `beaconEventJson`, `expiresAtMs`).
  - `shared/meshSettlementAndPylons.ts`: Atomic `settleSwarmTurnAtomicInternal` (idempotent buyer debit + N-leg USD credit grants + balance check) and Pylon upsert/list/remove.
- **Server Services (`apps/web/src/server/`):**
  - `MeshService.ts`: `getEarnPreferences`, `updateEarnPreferences`, `getEarnStatus`, `upsertSwarmPylon`, `removeSwarmPylon`, `resolveSwarmSettlementParticipants`, `settleSwarmTurn`, `getSwarmEarningsSummary`. Uses real data for `pirate` (`SwarmXpRewardsService`) and `pylon` (`pylonXp` + `swarmEarnings.workerEarnedMicros`), `forgeJobs.length * 100` heuristic + LoRA royalties for `wizard`, and `validatorEarnedMicros`/static labels for `rogue` & `builder`.
  - **Unwired Seam:** `updateEarnPreferences()` dispatches `desktopHostHub.dispatchControlCommand(..., { action: "resume"|"drain", manifest: { kind: "mesh_earn_preferences", preferences: nextPrefs }, reason: "mesh_earn_preferences_sync" })`, which Desktop does not consume.
  - `PylonXpRewardsHelper.ts`: Verifies `pylon-serve` / `pylon-split-stage` / `pylon-check` awards, HMAC-SHA256 blind canary adjudication, 7-day strike cooldowns (`>= 2` checkers), and `kind 3194` revocations.
  - `lib/swarmDualLedgerSettlement.ts` & `lib/meshSwarmPylonStore.ts`: Live USD-micro settlement and Pylon HTTP/Convex normalization.
- **HTTP Routes:** `/api/mesh/{overview,earn/status,earn/preferences,topology,swarm/control,v1/pylons/announce,v1/pylons/:id,v1/pylons/cache-affinity,v1/chat/completions,v1/rollouts/*,forge/jobs*,api-keys*,pirateface/*}` and `/api/xp/{swarm/*,pylon/*,canary/epochs}`.
- **Web Client Routes:**
  - `/mesh` & `/mesh/:tab` (`MeshPage.ts`, `MeshSlice.ts`): **Shipped & wired**; defaults to `tab = "earn"` when logged in (falls back to `SwarmShowcasePage` when logged out). Embedded in `mainShellView.ts` when `activeView === "mesh"`.
  - `/swarm` (`SwarmShowcasePage.ts`): Public showcase for compute planes + PirateFace BEP-52 swarm pyramid.
  - `/ui/gputopia` (`UiGpuTopiaShowcase.ts`): Design-system showcase with mock data.
  - `/earn`: **Does not exist** (no route or redirect in `packages/shared/src/routes.ts`).

---

### 4.5 Desktop (`apps/desktop/`) & iOS (`apps/ios/`)

- **Electron Desktop (`apps/desktop/`):**
  - **Wired:** `SwarmSeedManager` in `runtimeFactory.ts` (Pirate seeding ON by default via `prefs.localModelSeedSwarm = true`), `desktopHostControlBackend.ts` Swarm MCP tools, `desktopHostSwarmSync.ts` syncing `swarm-summary.json` to Convex and subscribing to Nostr `kind 31991` wakeup beacons (`p0DesktopSeams.test.ts`), `HostInferLocalSupervisor` (`src/main/psionic/host-infer-local.ts`) toggling `POST /v1/infer/pylon` from `prefs.tailnetInferenceShareEnabled` (default **`false`**), and `DesktopWalletRpcServer` for headless CLI settlement (`pylonSettleDesktopRpc.test.ts`).
  - **Missing / Unwired:** Zero unified Earn Mode UI (`EarnModeView` is not mounted); never reads/writes `~/.openagents/earn/earn.toml`; never handles `kind: "mesh_earn_preferences"` control commands dispatched by `/mesh`.
- **iOS (`apps/ios/`):**
  - `MobileCloudSessionBridge.swift` allowlists `/api/mesh` and `/api/xp/swarm` (`MobileCoreTests.swift:701-710`) for viewing `/mesh?tab=earn` and claiming USD Pro credits in WKWebView. No local device earning.

---

### 4.6 Protocols, NIPs & Canonical Docs

- `protocols/nostr/nips/openagents/NIP-PYLON.md` (draft, "Partly implemented": `30200` beacons, `3201` receipts, `30201` pool aggregates, `1985` check labels), `NIP-XP.md`, `NIP-SOV.md`, `README.md`.
- `docs/encryption/RFC-002-confidential-inference.md`: Normative draft for 4-tier `OACI v1` blind inference & zero-`.wasm` `att.v2` verification.
- `docs/xp/01-torrent-seeding-xp-and-pro-credits-spec.md`, `docs/xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md`, `docs/xp/README.md`.
- `docs/gputopia/{README,01-repo-audit,02-darklit-model-mesh-ux-spec,03-mesh-web-mvp-spec}.md`.
- `docs/psionic/{2026-12-11-distributed-inference-training-mesh-tassadar-audit,2026-12-11-one-organism-unified-roadmap,2026-12-12-swarm-pirateface-gputopia-sleek-web-ui-plan}.md`.
- `docs/research/2026-12-08-mesh-llm-spec-psionic-xp-bitcoin-integration.md` & `docs/design/screens/mesh.md`.

---

## Part 5: End-to-End Wiring & Gap Matrix

| Capability | Status | Where Implemented | Exact Gap / Disconnection |
| :--- | :--- | :--- | :--- |
| **Unified `earn.toml` `#authority` policy** | Implemented, **Unwired** | `runtime/local/earn-policy.coax`, `apps/cli/earn.coax` | Only read/written by `openagents earn` CLI. `host-infer.coax`, `openagents-swarm`, and Electron Desktop ignore `earn.toml` and never call `earn_admit_job()`. |
| **CLI `openagents earn on/off/limit`** | Config-only (**Unwired**) | `apps/cli/earn.coax` | Edits `~/.openagents/earn/earn.toml` only; never starts/stops/drains `openagents-host` or `openagents-swarm`. |
| **Mode-S1 Pylon OACI inference + preemption** | **Shipped & Wired** | `q_split_routing.coax`, `apps/daemon/host-infer.coax`, `host-infer-local.ts` | Uses separate `pylon_earn_enabled` (default `false`) and Desktop `tailnetInferenceShareEnabled` (default `false`), conflicting with `earn.toml` (default `true`). |
| **Pylon `kind 31991` demand-wakeup** | **Shipped & Wired** | `apps/cli/pylon-wakeup.coax`, `desktopHostSwarmSync.ts` | Works end-to-end against `POST /v1/infer/pylon` and `/api/mesh/v1/pylons/announce`. |
| **Pirate (BEP-52 seeding + XP + USD claims)** | **Shipped & Wired** | `SwarmSeedManager`, `swarm-xp.ts`, `SwarmXpRewardsService`, `/api/xp/swarm/*` | Live end-to-end; default ON in Desktop (`localModelSeedSwarm: true`). |
| **Dual-ledger Swarm settlement (USD + Spark)** | **Shipped & Wired** | `runtime/pay/{usd-credit,payout}-policy.coax`, `swarmDualLedgerSettlement.ts`, `pylon-settle.coax` | Live atomic USD settlement in `MeshService` + Convex; live headless Spark N-leg settlement in CLI + `DesktopWalletRpcServer`. |
| **Web `/mesh` Earn tab & Convex prefs** | **Partially Wired** | `MeshPage.ts`, `MeshSlice.ts`, `MeshService.ts`, `meshEarnPreferences.ts` | Persists to Convex and shows real Pirate/Pylon data, **but** dispatched `mesh_earn_preferences` control command is unhandled by Desktop. |
| **`EarnModeView` component** | Implemented, **Orphaned** | `packages/ui/src/desktop-kit/EarnModeView.ts` | Not mounted in `apps/web/` or `apps/desktop/`; `/mesh` uses `meshWorkspaceSupplyTabs.ts:renderEarnView` instead. |
| **`/earn` web route** | **Missing** | N/A | No route or redirect to `/mesh?tab=earn`. |
| **Wizard / Rogue / Builder earn daemons** | **Spec / Partial** | `earn-xp.ts`, `pylon-train.coax`, `MeshService.ts` | No autonomous idle-GPU scheduler wired to `earn-policy.coax`; `getEarnStatus` uses `forgeJobs.length * 100` for Wizard and static labels for Rogue/Builder. |
| **Battery / Thermal governors** | **Partial** | `host-infer.coax` (`only_on_ac`) | AC-power guard exists in `host-infer.coax` only (not in `earn-policy.coax`); thermal throttling is spec-only. |
| **iOS Earn surface** | **Read/Claim Only** | `MobileCloudSessionBridge.swift` | Allowlists `/api/mesh` and `/api/xp/swarm` in WKWebView; no local device earning. |

---

## Part 6: Design Pivots, Hard-Won Lessons & Unification Priorities

### Five Major Historical Pivots
1. **Currency & Accounting:** Sats/Lightning everywhere (GPUtopia, Pylon v0–v1.0) → **USD credits only in v1.0 UI** (`$X.XX` via Convex ACID ledger) + **Two-Ledger Separation** (`NIP-XP` non-spendable reputation vs financial ledger) + **Dual-Ledger Settlement** (USD v1 on web/desktop + headless Spark N-leg on CLI/protocol).
2. **Activation Posture:** Manual opt-in (`Load Model`, `pylon up`, Wave E0 `enabled = false`) → **Default-on** (`24d270d88a`, `enabled = true` with owner-first `both_me_first` preemption).
3. **Workload Scope:** Single-purpose GPU inference selling (GPUtopia, NIP-90 DVM) → **Multi-class unified device monetization** (Pirate seeding, Pylon 4-tier confidential inference, Wizard LoRA forging, Rogue authorized audits, Builder reproducible rebuilds, plus DiLoCo training).
4. **Confidentiality & Verification:** Plaintext prompts to centralized `queenbee`/Pusher + flat unverified billing → **Blind `OACI` PQ2 (`0x0301`) confidential inference**, 4-tier `NIP-ATT` attestation, active BEP-52 Merkle challenges, and blind-canary / IR7 top-128 verification with `STRIKE` → `3194` clawbacks.
5. **Implementation Stack:** Next.js/Laravel/Python → Rust GPUI & Bun/Effect → **Coax `#authority`** (0 surviving mutants) + **unified Effect v4 / `@effect/ui` Darklit v2** across Web, Desktop, and Mobile.

### Five Recurring Pitfalls (Never Repeat)
1. **Supply is easy; demand is the product:** GPUtopia (2023) and the March 2026 Compute Market both attracted plentiful sellers who drained buyer budgets. Pay metered earnings only from real buyer revenue (anchored by OpenAgents' own agent/Playground/API demand) and cap promo XP stipends tightly (`$25/mo` account, `$5k/mo` pool breaker).
2. **Never pay for presence or uptime:** The April 2026 presence-paid miner spent 825k sats/week buying beacons, not useful work. Never pay self-claimed `delivered -> settled` transitions (`f688901e72`); only cryptographically verified third-party work earns XP or payouts.
3. **Wallets inside the provider breed release churn:** Wallet rails changed six times (Cashu, Spark, Nexus treasury, LDK, MDK, Spark) and caused most of June 2026's 33 RCs in 4 days. Keep provider nodes stateless/seedless and isolate settlement in `#authority` ledger/payout modules.
4. **Scope creep kills standalone providers:** Both 2025-12 Rust `crates/pylon` ("seven products in one crate") and 2026-07 TS `apps/pylon` (~94k lines) absorbed adjacent systems and were deleted whole; folding Pylon into an IDE caused it to die with the IDE. Keep `openagents earn` / `openagents pylon` as a lean CLI + `#authority` core with thin Web/Desktop views.
5. **Owner's machine comes first & docs must not lie:** Remote jobs freezing the user's machine (`workerbee`) or docs promising retired commands (`f688901e72`) destroy trust. Enforce `LOCAL > TRUSTED > MESH` preemption, hardware governors, and real E2E checks.

### Recommended Unification Priorities (Closing the Split-Brain)
1. **Single source of truth for Earn config:** Have `host-infer.coax` and Electron Desktop (`HostInferLocalSupervisor`, `SwarmSeedManager`) read/write `~/.openagents/earn/earn.toml` through `runtime/local/earn-policy.coax` (reconciling `earn.toml` default `enabled = true` vs `pylon_earn_enabled = false` / `tailnetInferenceShareEnabled = false`), and move `only_on_ac` + thermal caps into `earn-policy.coax`.
2. **Wire `openagents earn` CLI to live processes:** Make `openagents earn on|off|limit` signal/reload `openagents-host` (`POST /v1/infer/pylon`) and `openagents-swarm` (including real graceful drain for `--drain`).
3. **Close the Web `/mesh` → Desktop control seam:** Handle `manifest.kind === "mesh_earn_preferences"` in `apps/desktop/` so toggling Earn or any of the 5 classes in `/mesh` updates `earn.toml`, `localModelSeedSwarm`, and `host-infer` live.
4. **Unify the Earn UI surface:** Either mount `EarnModeView.ts` inside `MeshWorkspaceView` (eliminating the duplicate `renderEarnView` in `meshWorkspaceSupplyTabs.ts`) or retire `EarnModeView.ts`, and add a `/earn` → `/mesh?tab=earn` redirect so links and mental models converge.
