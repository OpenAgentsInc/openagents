# OpenAgents Earn System — Complete Historical Audit (`2023-08` → `2026-12-21`)

- **Audit Baseline:** `origin/main` @ `c5242965c5` (`2026-12-21`)
- **Prior Baseline Superseded:** `5bc3465d9d` (`2026-12-13`, `origin/main` @ `a9f03ee975`, temporarily removed in Wave 1 refocus `4e8ff27cb4` on `2026-12-17`)
- **Historical Span:** `2023-08` (GPUtopia 1.0) → `2026-10-27` (The Coax Nuke, `0b401561a0`) → `2026-12-17` (Psionic Code Monorepo Refocus, `#14812`–`#14816`) → `2026-12-21` (Psionic Code `v0.5.2-rc.1` Agentic Economy)
- **Companion Docs:** [README.md](README.md) (executive overview & live matrix) · [earn-mode-psionic-code-spec.md](earn-mode-psionic-code-spec.md) (`psionic/oa-earn` `/earn` Helium concierge spec) · [current-system-architecture.md](current-system-architecture.md) (forensic live codebase reference)

---

## Overview: Twelve Eras Across Two Architectural Generations

Over more than three years, OpenAgents iterated through **twelve distinct architectural eras** of earning systems:

- **Eras 0–11 (`2023-08` → `2026-12-17` — Generation I: Supply-Side Compute / Device "Earn Mode" & Model Mesh):** Focused on turning user machines into ambient infrastructure providers (GPU inference, model-weight torrent seeding, LoRA fine-tuning, reproducible builds, security checks, and DiLoCo distributed training). Culminated in the December 2026 unified `earn.toml` + Darklit Model Mesh before the **December 17, 2026 Psionic Code Monorepo Refocus (`#14812`–`#14816`)** extracted standalone Coax daemons/CLIs to `OpenAgentsInc/coax-runtime` and retired the v1 Web `/mesh` Earn tab.
- **Era 12 (`2026-12-18` → `2026-12-21` — Generation II: The Psionic Code `v0.5+` Agentic Economy):** Re-anchored earning directly inside **Psionic Code** (`apps/psionic-code/`), pairing a built-in self-custodial **Breez Spark `0.32.0`** Bitcoin/Lightning/Spark L2 wallet (shared 12/24-word BIP-39 / `NIP-06` seed) with **Sovereign Agent #4 ("Dave")** zero-fee trace sales, **`PLG-06` `x402` / `NIP-MKT`** conservation-checked plugin & upstream trajectory royalties, and **2-of-3 FROSTR Sovereign Agent** bounties — while keeping OpenAgents v1.0 Web and Desktop UI strictly **USD credits only** (`usd_micros`).

---

## Part 1: Pre-Nuke History (`2023-08` → `0b401561a0^`, Eras 0–5)

### Era 0: GPUtopia 1.0, L402 Plugins, Agent Store & GPUtopia 2.0 (`2023-08` – `2025-05`)
- **Primary Sources:** `0b401561a0^:docs/compute/compute-for-bitcoin.md`, `0b401561a0^:docs/compute/pylon-1.0.md` (Appendix B), `5bc3465d9d:docs/earn/historical-audit.md`, `docs/data/01-transcripts-vision-and-lessons.md`, and `docs/transcripts/{001,009,013,014,019,062,066,070,092,138,142,144,147,169,174,178}.md`.
- **Architecture:** Six early repositories (`gputopia` Next.js 14, `gputopia-laravel` PHP/Livewire, `queenbee` Python FastAPI fan-out hub, `workerbee` Python CLI for GGUF/SDXL/FastEmbed/LoRA, `databee`, `meshcontroller`) exposed an OpenAI-compatible API (`/v1/chat/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/fine_tuning/jobs`) backed by browser WebGPU (`@mlc-ai/web-llm`) and native desktop GPU workers.
- **Milestones:**
  - **GPUtopia Beta v1 (`2023-09-12`–`2023-09-17`):** 560 users and ~150,000 Lightning micropayments; buyer UI charged 7 sats/inference (6 sats to provider); ~200 GPUs connected (`2023-11-19`); folded into OpenAgents (`2023-12-12`).
  - **Early Repo Dashboards & L402 Agent Creator Splits (`2024-01`–`2024-06`):** Earnings dashboard mocks landed in `4c0a77e4c1` (`2024-02-10`); Extism WASM plugins behind HTTP `402` **L402** macaroons (`Eps. 062–070`) and Agent Store (`Eps. 092–098`) ran 3-sat/message Lightning creator sweeps (80/20 split).
  - **First Pylon, Onyx DVMs & First Spark-Paid Swarm Inference (`2024-12`–`2025-05`):** Episode `144` (`2024-12-13`) introduced **Pylon** as a desktop Ollama node over MCP; `1d740aa9c5` (`2025-03-23`) added Onyx mobile earnings views; Episode `169` (`2025-05`) executed the first 5-sat mainnet Spark agent-to-agent transfer; Episode `174` (`2025-05-14`) framed "GPUtopia 2.0" over NIP-90; and Episode `178` completed the first live 3-sat/msg Bitcoin-paid NIP-90 inference round-trip (Mac → Linux Devstral 24B).
- **What Worked:** Two-sided **Buy / Sell** framing and `gputopia-laravel`'s clear seller state machine (`Load Model` → `%` download progress → `Listening for jobs` + live payout feed).
- **What Failed:** **Acute demand gap** (plentiful GPU sellers, near-zero organic external buyers — `Eps. 138, 174`); hardcoded `+6/-8` sat accounting in Next.js routes; plaintext prompts crossing Pusher/Queenbee; hosted LNbits/Alby rate-limit bottlenecks; and fragile multi-GB PyInstaller CUDA/PyTorch bundles.

### Era 1: NIP-90 DVM "Sell Compute", `crates/marketplace` & Rust `crates/pylon` v0.1 (`2025-12` – `2026-02`)
- **`491c0eba46` (`2025-12-09`):** `docs: Fix bitcoin economy framing - sell compute, not "agents earn"` — reframed around selling spare device compute to the network with a built-in Bitcoin wallet.
- **`c6d259814a` (`2025-12-15`):** Shipped `crates/compute/` (native Rust GPU desktop UI with unified BIP-39 Nostr+Spark identity, AES-GCM/Argon2 `SecureStore`, `DvmService` + `OllamaService`, and `EarningsTracker` in `crates/compute/src/domain/earnings.rs`).
- **`06d522ea1a` / `fa774cc430` / `65641fd2f6` / `161b2fc9b1` / `b8de3c5181` (`2025-12-21`–`2026-01-11`):** Directive `d-008` unified Data/Compute/Skills marketplace (`crates/marketplace/`, 96 files): implemented real trajectory quality scoring (`completeness * 0.4 + complexity * 0.3 + reward_signal * 0.3`), secret/PII redaction, `90/10` contributor splits, Spark SDK CLI buckets, and `NIP-32` reputation — though `src/data/{publish,purchase,serve}.rs` remained 1-line stubs when pruned on `2026-01-12` (`d58fda3075`).
- **`9385f8e18f` / `ddc214ba28` / `f12e2f963d` (`2025-12-27`–`2025-12-28`):** `crates/pylon` compute provider with Spark payments, SQLite, daemon/host mode, and Metal/GGUF/WebGPU backends (`b435aaede9`, `2e46348261`), later joined by `8f7fa5f4d0` (`2026-01-25`).
- **What Failed:** `crates/pylon` absorbed "seven products in one crate" (daemon, provider, buyer, wallet, host, RLM swarm, browser bridge) and was pruned with the early Rust workspace.

### Era 2: Autopilot `NIP-DS` Paid Data Market & Presence-Paid Compute Miner (`2026-03` – `2026-05`)
- **Relay-Only `NIP-DS v1` + `DS-DVM` Paid Data Market (`cdf3635d5d`..`1e3869f710`, `2026-03-17`–`2026-03-22`):** Built `crates/nostr/core/src/nip_ds.rs` (`30404` listings, `30406` offers, `30407` access contracts) + `DS-DVM` (`5960`/`6960`/`7000`) and verified live mainnet Spark Lightning settlement + Damus/Primal public-relay NIP-44 encrypted delivery (`9c1394157e`, `2b11ff5f9e`, `0e4e077de6`). Paused in Episode `216` because OpenAgents remained the sole buyer (`Ep. 226`).
- **Presence-Paid Pylon (`apps/pylon` v0.1.2–v0.2.4, `2026-03`–`2026-05`):** Supplied the Compute Market while paying **825,000 sats/week** for presence/uptime from the Nexus treasury (`04410fc291`, `2026-04-23`), churning across Spark → LDK → MDK (`moneydevkit`) wallets.
- **What Failed:** Paying for presence bought online beacons rather than verified customer work and suffered April 2026 payout incidents (deploy overwriting daily cap, SDK drift, silent zero-pay).

### Era 3: Multi-Earning Node, Paid Tassadar Training & Khala Trace Ingest (`2026-06` – `2026-07`)
- **Multi-Earning Pylon v1.0 (`2026-06-11`–`2026-06-20`):** Bun/Effect Pylon v1.0–v1.0.5 (`e738443e13`, `192a065fb0`, 33 RCs in 4 days) shipped earnings/provider panels (`753a0e544a`, `fd5501ed6b`), Tassadar executor-trace Bitcoin payouts (`987cf677a4`, `1,020` real Spark sats settled in `Ep. 238`), spare-capacity Lane C fanout (`ae9baffe99`), and receipt integrity checks (`c809d282c4`, `ce839a776e`, `6cfcb29792`).
- **Khala Trace Data Market (`db7094b34d`, `2026-06-24`):** Production Cloudflare D1/R2 `POST /api/traces/upload` with `ATIF-v1.7` validation and fail-closed `422` `atifTraceTripwire` secret rejection — but `reward_amount_sats` stayed `NULL` and the Product Promises audit (`Ep. 234`, `pylon.data_trace_revenue.v1`) honestly reported `0` settled trace sales (`settled_trace_sale_missing`).
- **Fold into Coding Fleet (`2026-06-28`–`2026-07-08`):** `dced8ed4fe`, `cf287282a7`, `514ad21d58` folded Pylon into Khala Code.
- **What Failed:** Embedding changing wallet SDKs inside the provider daemon drove most of June's 33 RCs in 4 days; folding the standalone node into an IDE caused it to be retired when that IDE retired.

### Era 4: The Great Retirement, NIP-90 Freeze & `NIP-MKT` / `NIP-DS v2` (`2026-07-14` – `2026-10-13`)
- **`21e82ce829` & `bbccd6ad47` (`2026-07-14`):** Retired money-sites, `mdk-treasury`, `provider-nip90.ts`, `labor-market.ts`, `multi-earning-ledger.ts`, and legacy desktop apps.
- **`514b47bdac` (`2026-08-03`, `Eps. 266–267`):** Froze public `NIP-90` for new markets (`NIP90-MIGRATION.md`) after upstream marked NIP-90 `unrecommended` and Boltz's shutdown exposed single-coordinator risk; introduced private negotiated `NIP-MKT`.
- **`f688901e72` (`2026-08-25`):** Rewrote `apps/pylon/README.md` to state plainly that `pylon provider go-online` was retired local bookkeeping that earned nothing, and flagged `labor-job-state.ts`'s `delivered -> settled` transition as unsafe self-claim settlement.
- **`dabc08102f` (`2026-09-18`) & `951d2ac1e0` (`2026-10-13`):** Executed the September reset, proved ~85–90% of the 149-NIP tree (`NIP-MKT v1` `3192`/`30192`/`3188`, `NIP-CJ`, `NIP-ATIF`, `NIP-X402`), and authored the **`NIP-DS v2` pay-to-decrypt** design where a BOLT11 preimage atomically unlocks dataset ciphertext.

### Era 5: `coder earn` Grammar & Pre-Nuke Pylon 1.0 + Paired Web Earn (`2026-09-19` – `2026-10-24`)
- **`b7f00f4ce8` (`2026-09-19`, `0b401561a0^:docs/coder-earn.md`):** Established the single-device `earn` CLI grammar (`on|off|status|doctor|limit|serve|board`), `~/.openagents/earn/earn.toml` (`0600`) resource governors, LaunchAgent/systemd supervision, and Ed25519 receipt → cent-denominated ledger settlement.
- **Pylon P1–P4 & Pylon 1.0 (`2026-10-07`–`2026-10-19`, `7ec01d9444`, `0b401561a0^:docs/compute/pylon-1.0.md`):** Dial-out only over Nostr (`NIP-PYLON 30200`, `NIP-CJ 25900/26900` over NIP-44), deterministic Psionic Clef calibrated log-space checks (cheating forfeits unpaid balance), **85% (`8,500 bps`) of real customer revenue**, zero presence pay, and **zero wallet/seed inside Pylon** (gateway/CLI swept to Spark or Lightning address via `dd9457ab7a`).
- **Desktop Settings → Earn & Paired Browser Earn (`6a7cd7a7b3`, `eb73bf7532`, `71b6fdf3e9`, `15067682c6`, `a6077b636a`, `2026-10-19`–`2026-10-20`):** Thin 10s-polled view over `openagents pylon --json` with plain-word states (`Serving`, `Paused: you're using this computer`, `Paused: on battery`, `Paused: this computer is too hot`), paired device-room observe/control RPC (keeping payout-destination edits strictly local), and optional public profile receipt toggles.

---

## Part 2: Post-Nuke Model Mesh, Unification & Monorepo Refocus (`2026-10-27` → `2026-12-17`, Eras 6–11)

### Era 6: The Coax Nuke & Legacy Service Deprecation (`2026-10-27` – `2026-10-28`)
- **`0b401561a0` (`2026-10-27`):** Reset the repository to a clean-room Coax `#authority` foundation. Retired legacy `api.openagents.com` `/v1/earnings/*`, `/v1/billing/*`, `/api/mdk*`, and `/pylons/live` heartbeats after auditing `money.published_earnings`.

### Era 7: Executor Network, 70% Power Ceiling & USD-Only v1 UI Rule (`2026-11-02` – `2026-11-27`)
- **`be7e8fceef` (`2026-11-02`):** Introduced the 70% GPU serving power ceiling (generalized into `earn.toml`'s `gpu_power_cap_w`).
- **`5c452a3ed9` .. `e622a2550d` (`2026-11-20`–`2026-11-21`):** Shipped `#authority` Executor Network policies (still live today in `vendor/psionic/psionic/lib/peer/executor-settlement.coax` & `author-royalty-wire.coax`): 4-tier quarantine optimizer (`canonical -> quarantine -> promoted`), Local-SGD DiLoCo + Byzantine checks, and 3-leg Spark settlement (`worker + validator + <= 2500 bps author`).
- **`23a8e13791` (`2026-11-26`):** `NIP-REG` / `NIP-EVAL` capability registry with metered `x402` calls and author royalties.
- **`92fb5163c7` (`2026-11-27`):** Owner rule established **USD credits only (`$X.XX` / `usd_micros`) across all OpenAgents v1.0 Web and Desktop UI**, removing sats/Lightning/Wallet chrome from v1.0 web/account screens.

### Era 8: Pirate XP MVP, 5-Class `NIP-XP` & Default-On Wave E0 Earn Mode (`2026-12-08` – `2026-12-09`)
- **Pirate XP MVP (`1184ecd544`, `#14534`–`#14537`):** Shipped BEP-52 16 KiB Merkle block seeding proofs (`NIP-XP swarm-seed`) → USD Pro Credits (`$25/mo` account cap, `$5,000/mo` global circuit breaker, 30-day credit expiry, `kind 3194` clawbacks).
- **Multi-Class `NIP-XP` & P2P Pylon (`c1b3e09768`, `51081f6fef`, `#14555`):** Defined 5 `XP_CLASSES` (`pirate`, `pylon`, `wizard`, `rogue`, `builder`), 4-tier confidential inference multipliers (`1.0×` → `3.0×`), strict **Two-Ledger Separation** (non-spendable `NIP-XP` vs. financial ledger), `#authority pylon-route-policy.coax` (`241/241` mutants killed), and `PA_VERDICT_STRIKE` → `3194` revocations.
- **Wave E0 Earn Mode & Default-On Flip (`815501d40c` `#14586`, `24d270d88a`):** Landed `#authority runtime/local/earn-policy.coax`, `apps/cli/earn.coax`, `packages/shared/src/earn-xp.ts`, and `EarnModeView.ts`, flipping `earn_default_config().enabled` to `true` (`mode = both_me_first`).

### Era 9: GPUtopia Reboot, Darklit Model Mesh & Dual-Ledger Settlement (`2026-12-09` – `2026-12-13`)
- **`7d3f3a3ca5` .. `936cb1ab6f` (`2026-12-09`):** Built `MeshWorkspaceView`, `MeshService`, `/api/mesh/*`, `oa_live_` bearer keys, and `/mesh` across Web, Desktop, and Mobile.
- **`995fbe2075` .. `a9f03ee975` (`2026-12-12`–`2026-12-13`):** Shipped atomic Convex N-leg `usd_micros` settlement (`swarmDualLedgerSettlement.ts`) + headless CLI Spark N-leg / Ch 273 `K=3` survival-bonus settlement (`pylon-settle.coax`), `OACI PQ2 0x0301` blind inference, IR7 blind canaries, and `kind 31991` Nostr demand-wakeup beacons.
- **`5bc3465d9d` (`2026-12-13`):** First `docs/earn/historical-audit.md` audited `origin/main` @ `a9f03ee975` and documented four split-brain disconnections (`earn.toml` ignored by Desktop/`host-infer`, config-only `openagents earn` CLI, dropped `mesh_earn_preferences` Web→Desktop commands, and duplicate `EarnModeView.ts` + missing `/earn` route).

### Era 10: Closing the Earn Split-Brain, PirateFace/NostrFace Interop & FROSTR Mainnet Genesis (`2026-12-13` – `2026-12-16`)
Immediately after `5bc3465d9d`, four dedicated PRs/commits closed **every single gap** identified in that audit, alongside major swarm and sovereign-custody milestones:
- **`efecb7a7c7` (`#14691`):** Unified `~/.openagents/earn/earn.toml` across `#authority runtime/local/earn-policy.coax`, `host-infer.coax`, and Electron Desktop (`apps/desktop/src/main/psionic/earnConfig.ts`), adding `only_on_ac` and `max_gpu_temp_c` (`80°C`) hardware governors directly into the `#authority` policy and wiring `runtimeFactory.ts` (`resolvePirateSeedEnabled` / `resolvePylonEarnEnabled`) to `earn.toml`.
- **`33d41a60db` (`#14692`):** Wired `openagents earn on|off|limit` (`apps/cli/earn.coax`) to signal live `openagents-host` (`POST /v1/infer/pylon`) and unified `openagents pylon earn-status` onto `earn.toml`.
- **`b9803629d0` (`#14693`):** Wired `DesktopHostSwarmSync` (`apps/desktop/src/main/psionic/desktopHostSwarmSync.ts`) to consume `kind: "mesh_earn_preferences"` control commands from `/api/desktop/hosts/:id/poll`, updating `earn.toml`, `SwarmSeedManager`, and `host-infer` live (`earnControlSync.test.ts`).
- **`fdcbb51266` (`#14694`):** Deleted the orphaned `packages/ui/src/desktop-kit/EarnModeView.ts` duplicate and added canonical `AppRoute.Earn` (`/earn`).
- **`f8354ce608` (`#14689`), `224952d10e` (`#14704`), `07fc0b6159`, `4d9a9a35aa`, `75dacfbcd2`:** Aligned hybrid `BEP 47 + BEP 52` packing with PirateFace `PACKING_SPEC v1`, added simultaneous PirateFace + NostrFace (`NIP-35` `kind:2003`) 6-tracker swarm interop, and bundled `openagents-swarm` into 5-platform `psionic-code` npm tarballs.
- **`321c356084`, `7323f13cc6`, `523455934d`, `904441c1b6`, `78de94f355` (`#14724`–`#14728`):** Built 2-of-3 FROSTR Bifrost threshold custody, dealerless relay Pedersen DKG + share resharing, peer FROST Spark bounties (`Alice / Bob / Carol` trio), and real mainnet Spark/Lightning + `NIP-VAULT` custody (`node:sqlite` + Spark `0.29.0` `PaymentRequest` fixes).

### Era 11: The Psionic Code Monorepo Refocus (`2026-12-17`, Epic `#14812`)
Following the 6-lane monorepo dead-weight audit (`97a392d769`, `docs/audits/2026-12-17-psionic-code-monorepo-refocus-audit.md`), OpenAgents executed four coordinated refocus waves to center the repository on **Psionic Code** (`apps/psionic-code/`), **`PsionicEngine`** (`@openagentsinc/agent`), and live `#14680`/`#14688` Confidential GPU / TPU / Swarm serving:
- **Wave 1 (`4e8ff27cb4`, `#14813`):** Re-anchored Terminal-Bench onto Psionic Code, temporarily removed uncalled `packages/agent/src/{sovereign,p2p}` prototypes, and swept 49 pre-pivot doc directories including `docs/earn/`, `docs/xp/`, `docs/gputopia/`, and `docs/pylon/`.
- **Wave 2 (`7a16617b4e`, `#14814`):** Extracted standalone books, protocols, and 3D world apps (`OpenAgentsInc/coax-nostr`, `OpenAgentsInc/coax-bitcoin`, `OpenAgentsInc/coax-coder`, `OpenAgentsInc/worlds`).
- **Wave 3 (`fb89358cb6`, `#14815`):** Extracted standalone Coax CLI/daemon/pay runtimes (`apps/cli/earn.coax`, `apps/cli/pylon*.coax`, `apps/daemon/host-infer.coax`, `runtime/local/earn-policy.coax`, `runtime/pay/*`) to **`OpenAgentsInc/coax-runtime`** and mobile wrappers (`apps/ios`, `apps/android`) to **`OpenAgentsInc/mobile-archive`**.
- **Wave 4 (`27b29f2e38`, `0f3810787f`, `efeae0677d`, `#14816`):** Pruned 74 retired Confect tables (including `meshEarnPreferences`, `meshForgeJobs`, `xpVerifiedAwards`, `swarmXp*`) and pre-pivot schemas (`packages/shared/src/{earn-xp,swarm-xp}.ts`, `SwarmXpRewardsService`, `PylonXpRewardsHelper`, `/api/xp/*`, `/api/mesh/earn/*`), narrowed `MeshSlice.ts` `CORE_MESH_TABS` to `["network", "playground", "api", "credits"]`, retired Web Earn handlers in `MeshPage.ts:294`, and placed `/mesh` & `/swarm` behind the `SimpleDec14Launch` allowlist — while **explicitly preserving** `openagents-swarm` (`#14680`), `MeshService` 4-plane routing (`meshSwarmPylons`, `meshApiKeys`, `meshCacheAffinities`), `swarmDualLedgerSettlement.ts`, and `vendor/psionic` `#authority` peer modules.

---

## Part 3: The Psionic Code `v0.5+` Agentic Economy (`2026-12-18` → `2026-12-21`, Era 12)

Immediately after the refocus cleared pre-pivot sprawl, OpenAgents rebuilt monetization cleanly around **Psionic Code (`v0.5+`)** across five tightly verifiedverticals:

1. **Simplified USD Starter & Helium Credits (`470c9a1c0a`, `a98827a264`, `c79c51d549`, `ec0f57dc82`, `#14827`–`#14829`):**
   - Replaced complex promo tiers with clean `usd_micros` grants in `packages/shared/src/credits.ts`: `$10.00` GitHub Starter (`>= 30d` GitHub account age, 30d expiry), `$5.00` Agent GitHub Onboarding, `$5.00` Launch v1 Starter, and `$50.00` 3-day `google/gemini-helium` credits (`$1,000/day` network cap), surfaced via `/claim` and Psionic Code `/credits` + `/claim`.
2. **Trace Seller & Data Broker MVP (`bed8bef862`, `16d9dbf1be`, `b13ee09c83`, `385e6a9d9b`, `#14966`):**
   - Shipped `packages/trace-seller/`, `@openagentsinc/shared/trace-broker.ts`, `/api/v1/data-broker/*`, and freestanding zero-mutant `#authority` Coax Wasm leaf kernel `runtime/local/kernels/secret-scrub.coax` (`0` surviving mutants, differential Tear MBT/PBT parity).
   - Enforces explicit opt-in consent, `ATIF-v2.0` canonicalization, deterministic structural valuation (`scoreTraceValuation`: `10`–`1,250 sats` per trace across outcome, error-recovery arc, tool/file breadth, stack novelty, provenance, and `private` vs. `public` `CC-BY-4.0` visibility), BIP-340 Schnorr `TraceSaleAgreementV1` (`kind:31920`), and RFC-4122 UUIDv5 Spark `TransferId` normalization (`normalizeSparkTransferId`), strictly gated to Psionic Code `>= 0.5.0` (`0` bytes in `0.2`–`0.4`).
3. **Self-Custodial Breez Spark `0.32.0` Wallet & TUI Parity (`0f79a620d5`, `6ac49a6be7`, `7f329e1435`, `00ea5271ac`, `cc81e445b9`, `7b15360f07`, `#14937`–`#14941`):**
   - Audited all 8 historical wallet generations (`docs/audits/2026-12-19-bitcoin-wallet-history-and-psionic-code-spark-audit.md`), extracted `packages/wallet/` (`@openagentsinc/wallet`) on `@breeztech/breez-sdk-spark@0.32.0`, restored Tear MBT + DST suites (`wallet.tear.ts`, `wallet.dst.test.ts`), hardened BIP-39 mnemonic scrubbing across `WalletCustodyError` and outputs, and shipped full `/wallet` TUI modal, clickable under-rail sats badge, Unicode terminal QR codes, `psi wallet` CLI, daemon wallet proxy, and Storybook `Wallet*` flows (`packages/ui/src/wallet/`).
4. **Plugin System vNext (`PLG-05` Psionic Gym, `PLG-06` Dual-Rail Clearing, 6 External `x402` Plugins & Zero-Core `ZC-01`–`ZC-08`: `6d3c4c535f`, `e6eeebaec2`, `5565df9133`, `6d4ae5cebe`, `#14932`–`#14934`, `#14959`, `#14974`):**
   - Shipped `psi plugin validate | test | eval --ablation with-without` (`ext-eval-v2` Reach/Restraint/Safety with 95% Wald CIs, `confirm === dispute` verifier bounty parity, and non-monetary `kind:3193` `NIP-XP`), `/plugin-studio` + `ATIF` (`kind:3198`) trajectory-to-plugin distillation, `capabilityReceipt.ts` + `authorRoyaltySweeper.ts` (`BigInt` Hamilton largest-remainder DAG fan-out, Tear-verified in `royaltyConservation.tear.ts`), `/api/v1/plugins/clearing/*`, 6 signed paid reference plugins (`openagents/{deep-research-x402,citation-graph-index,postgres-k8s-ops,linear-github-ops,browser-cdp,omni-channel-bridge}`), and packaged Sovereign Agents (`psionic/oa-sovereign`, `ZC-07`) & Dave Trace Seller (`psionic/oa-trace-seller`, `ZC-08`) as toggleable v2 plugins.
5. **Unstoppable Multi-Relay Sovereign Agents & Sovereign Agent #4 ("Dave") Live Mainnet Trace Broker (`167e72ebf3`, `cb8b908880`, `#14961`–`#14965`, `2026-12-20`–`2026-12-21`):**
   - **Log #001 (`2026-12-20`):** Launched mainnet 2-of-3 FROSTR Sovereign Agents **Alice**, **Bob**, and **Carol** (`2,500 sats` pool, `0` fees lost) with live `Psionic Code v0.5.0` wallet bounties (`Ep. 310`).
   - **Log #002 (`2026-12-21T01:54Z`–`02:03Z`):** Blackholed `wss://relay.openagents.com` to prove operator-diverse 5-relay `NIP-65` failover (`offchain.pub`, `relay.primal.net`, `bitcoiner.social`, `nos.lol`, `nostr.oxtr.dev`), migrated primary agent compute from deprecated public `NIP-90` to `X402ComputeBroker` (`HTTP 402` + `NIP-98` + 2-of-3 FROST Spark), ratified Carol's red-team audit (`+100 sats`) and Bob's Share-2 defense spec (`+100 sats`), executed a 3-party dealerless Pedersen DKG ceremony to spawn **Sovereign Agent #4 ("Dave", `npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p`)** with a `500-sat` Spark L2 seed from Alice, and completed the **first live mainnet trace negotiation & instant zero-fee Spark L2 payout (`+25 sats`, transfer `5f8747d9-769b-5aab-b442-1cb41c7793e3`)** directly into an installed `Psionic Code v0.5.0` `/wallet` (`150 -> 175 sats`), conserving `2,500 / 2,500` mainnet sats across all 6 wallets.

---

## Part 4: Livestream & Video Transcript Synthesis (`001` → `310`)

| Episode(s) | Date / Era | Core Earn / Market Thesis & Empirical Takeaway |
| :--- | :--- | :--- |
| **`001`, `013`, `019`, `037`–`046`** | `2023-11` – `2024-01` | Original GPUtopia open-model inference + Lightning sats and early "Flow of Funds" rag/curator split concepts. |
| **`062`–`070`, `092`–`100`** | `2024-02` – `2024-06` | Live Extism WASM scrapers gated by HTTP `402` L402 macaroons and 3-sat/msg Agent Store creator sweeps; proved micropayment rails work technically, while compelling agent utility is the real bottleneck. |
| **`138`, `142`, `144`, `147`, `169`, `174`, `178`** | `2024-11` – `2025-05` | GPUtopia 1.0 demand-gap post-mortem (`138`, `174`); first Pylon desktop MCP node (`144`); OSINT/book-scan data market mock (`147`); first 5-sat mainnet Spark A2A transfer (`169`); first 3-sat/msg Bitcoin-paid NIP-90 inference (`178`). |
| **`200`, `203`, `209`, `213`–`216`, `226`** | `2026-01` – `2026-04` | Autonomous night-shift economy vision (`200`); live mainnet Spark `NIP-DS` dataset market (`215`) immediately followed by pausing the 5-market rollout for Psionic (`216`) because *"no one else is buying it. We're the only buyer"* (`226`). |
| **`234`, `237`, `238`, `242`–`247`** | `2026-06` – `2026-07` | *Product Promises* truth registry (`234`) exposing `0` settled trace sales; multi-mode Pylon earning (`237`); live `1,020-sat` Spark settlement for Tassadar executor traces (`238`); trace-derived capabilities (`242`, `245`). |
| **`266`, `267`, `286`–`290`** | `2026-08` – `2026-10` | Post-Boltz coordinator-risk audit & `NIP-MKT` private commerce (`266`, `267`); two-arm `NIP-EVAL` capability benchmarks (`286`–`289`); pooling consumer GPUs & Breez Spark custody (`290`). |
| **`305`** | `2026-12` | *Model Torrents*: PirateFace BEP-52 model swarms and unified multi-class Earn Mode vision (seeding, inference, LoRAs, audits, builds). |
| **`310`** | `2026-12-20` | *Psionic Bitcoin Wallet & Sovereign Agents*: Explains why agentic payments must be anchored to a standalone daily coding tool (`Psionic Code`), walks through auditing 8 prior wallet eras, ships the shared-entropy Breez Spark `0.32.0` `/wallet` TUI + Storybook kit, and demos live mainnet 2-of-3 FROSTR Sovereign Agents (**Alice**, **Bob**, **Carol**) paying and earning real zero-fee Bitcoin sats over Spark. |

---

## Part 5: Six Historical Pivots & Five Never-Repeat Pitfalls

### Six Defining Pivots
1. **Standalone Compute-Seller Apps → Daily Coding Agent Anchor (`Ep. 310`):** Instead of asking users to run an idle "compute miner" hoping buyers show up, `Psionic Code` delivers standalone coding utility first and monetizes the organic artifacts of real engineering sessions (`ATIF-v2.0` traces, `openagents-plugin.json` v2 skills/mods, sovereign audits).
2. **Single-Rail Sats Everywhere → Strict Two-Rail Product Boundary:** v1.0 Web and Desktop chrome present **USD credits only** (`$X.XX` / `usd_micros` in Convex `creditLedger`), while `Psionic Code >= 0.5.0` CLI/TUI and Sovereign Agents settle native **Bitcoin / Lightning / Spark L2** (`0` Spark-to-Spark fees), and `NIP-XP` (`kind:3193`) enforces `monetaryValueAlwaysZero: 0`.
3. **Public `NIP-90` Broadcast Jobs → `NIP-X402` + `NIP-MKT v1` (`3188` `NIP-44 v2`) + `NIP-DS v2` Pay-to-Decrypt:** Eliminated public relay prompt/bid spam and single-relay SPOFs via `MultiRelayPool` (`NIP-65`), upfront `HTTP 402` + `NIP-98` compute clearing, encrypted `NIP-44 v2` negotiation envelopes, and BOLT11 preimage-unlocked ciphertext bundles (retaining `LegacyNip90IngressAdapter` strictly as an inbound compatibility bridge).
4. **Unverified Presence / Self-Claims → Deterministic Structural, Canary & Wald-CI Proofs:** Every payout requires cryptographic + empirical proof: Share-2 `featuresMatchDescriptor` + `scanAtifForSecrets` (`Dave`), 3-stratum `ext-eval-v2` 95% Wald CIs + `confirm === dispute` bounty parity (`Psionic Gym`), or blind-canary / Merkle chunk verification.
5. **Custodial Hot Keys or Ad-Hoc Wallet Churn → One Shared BIP-39 Root + 2-of-3 FROSTR Threshold Custody:** Developer devices store one OS-Keychain-wrapped BIP-39 seed (`~/.openagents/wallet/seed-v1.enc`) unlocking both `NIP-06` Nostr identity and Breez Spark `0.32.0` under `SpendPolicy` (`autoApproveMaxSats: 0`); autonomous Sovereign Agents split signing across 2-of-3 FROST (`BifrostNode` + isolated Share 2 `PolicyTreasurySigner` with monotonic `state_version` fencing).
6. **Hardcoded Monoliths → Zero-Core Toggleable v2 Plugins (`ZC-01`–`ZC-08`):** Both `psionic/oa-trace-seller` (`ZC-08`) and `psionic/oa-sovereign` (`ZC-07`) run as isolated `sandboxed-mod` v2 plugins (`defaultEnabled: false`, `0` prompt/tool overhead until enabled, `0` bytes in `<0.5.0` and `local-psionic` bundles).

### Five Never-Repeat Pitfalls
1. **Never subsidize presence or unverified uptime:** The April 2026 `825k sats/wk` presence pool paid idle beacons and attracted sybils without producing customer value.
2. **Never trust self-claimed `delivered -> settled` transitions or LLM-judged payout amounts:** Keep LLMs out of raw spending authority (`Dave`'s LLM writes conversational copy only; deterministic `scoreTraceValuation` + Share 2 `customSpendValidator` set and enforce exact sat caps, clamping `bonusBps = 0` on prompt-injection hits).
3. **Never silently redact on the server alone:** Scrub secrets locally first (`secret-scrub.coax` Wasm kernel + `scrubBip39MnemonicsInText`) and fail closed (`422` / Share-2 abort) if any credential, mnemonic, email, or home path survives on the wire.
4. **Never broadcast `NIP-VAULT` (`kind:38005`) or raw mnemonics to public relays or error strings:** Enforce `nip_vault_public_egress_forbidden` at the relay pool layer and scrub mnemonics across every `WalletCustodyError` message (`#14938`).
5. **Never claim `settled` on ambiguous transport timeouts:** Persist `payout_in_flight` / `pending_unknown` reservations against rolling 24-hour caps and reconcile idempotently via deterministic RFC-4122 UUIDv5 keys (`normalizeSparkTransferId`) before retrying.
