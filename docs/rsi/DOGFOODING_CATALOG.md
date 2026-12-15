# OpenAgents Internal RSI Dogfooding Catalog (`Loops D1–D10`)

- **Date:** 2026-12-08
- **Status:** Active Production & Engineering Operations Catalog
- **Companion Documents:** [`README.md`](README.md) · [`MASTER_SPEC.md`](MASTER_SPEC.md) · [`ONBOARDING_AND_BENCHMARKS_GUIDE.md`](ONBOARDING_AND_BENCHMARKS_GUIDE.md) · [`../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md`](../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md) · [`../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md)

---

## 1. Dogfooding Principle: Zero Internal-Only Magic

OpenAgents is its own Customer Zero for **Recursive Self-Improvement as a Service**. Every loop we run internally to improve `Agent Q`, `Psionic`, `OpenAgents Web/Desktop/iOS/Android`, our documentation books, our support inbox, and our Pylon fleet runs on the **exact same Substrate primitives, `#authority` Coax policies, `SubstrateSchedulerDaemon` leases, sealed holdout firewalls, and USD tag-cutoff ledgers** specified in [`MASTER_SPEC.md`](MASTER_SPEC.md) for external customers.

Whenever an internal dogfood loop hits a friction point—a flaky container mount, a noisy judge, an unrecorded dead end, or an awkward approval card—fixing that friction directly upgrades the product every customer gets.

---

## 2. Master Matrix of OpenAgents' 10 Dogfood RSI Loops

| Loop ID | System Tag | Target Artifact Being Self-Improved | Primary Benchmark / Verifier | `#authority` Gate & Policy | Status on `origin/main` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`D1`** | `rsi:agent-q-tbench` | **Agent Q (`Qwen4-35B-A3B` + L1–L5 Stack)** | **Terminal-Bench 4.1** (`51` SHA-256 Harbor tasks: `24 Dev / 15 Confirm / 12 Vault`) + **TB 2.0** (`104` anchor/holdout tasks) | `q_authority.coax`, `quarantine-gate.coax` (`Ch 274` 4-Gate + Paired `ABBA` McNemar & Cluster Bootstrap) | **Live** (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`, `experiment_ledger.jsonl`, `tbench-lessons-log.md`) |
| **`D2`** | `system:fleet-reliability` / `rsi:cloud-router-reanchor` | **One Router (`OpenAgentsCloudRouter`), Agent Turn Reliability & Fast-Path Latency** | **`evals/rsi-dogfood/cloud-router-benchmark.ts`** (`64` Episode 289 turns across `8` routes) + Daily **`ATIF-v1.8` Transcript Friction** + `evals/fastpath-bench/` (`ABBA`) | `runtime/cloud/dogfood-reliability-policy.coax` (`122/122` mutants) + `runtime/agent/router/policy.coax` | **Dogfood Run #2 Champion Shipped (`#14620`)** (`ReAnchor` `0.50 -> 0.685`, `6,667 -> 10,000 bps`, `Confirm` `7-0`, `p = 0.0078125`, `$1.23 / $10.00`) |
| **`D3`** | `sys:release-refinery` | **Autonomous PR Verification, Cross-Family Review & Safe Deployments** | Hop-1 unprivileged full repo check suite + cross-principal review + 24-bin post-deploy `p95` / `5xx` histogram verdict | `runtime/cloud/dogfood-refinery-policy.coax` (`47/47` mutants killed, `#14498`) | **Live** (`openagents.dogfood.refinery_{submit,verify_hop,review,merge_hop}`) |
| **`D4`** | `sys:docs-maintainer` | **Repository Books (`coax`, `psionic`, `coder`, `bitcoin`, `nostr`, `claude-code`), `/AGENTS.md` & `/agents/rsi.md`** | `scripts/check-books.sh --check` + watched source tree SHA-256 drift detector + `/AGENTS.md <= 250` lines | `dogfood-refinery-policy.coax` (`evaluateDocsMaintainerPreflight`, `0`-token noop when clean, `#14498`) | **Dogfood Run #2 Synced (`#14620`)** (`7` Bitcoin book listings synced, `check-books.sh` `0` drift, `0`-LLM noop verified) |
| **`D5`** | `system:support-ops` | **Slack/Inbound Support Resolution & `/workspace/docs/SUPPORT_PLAYBOOK.md`** | Resolution rate, `<= 6` auto-reply loop cap, `>= 8000 bps` confidence floor, weekly SQL `feedback_clusters` consolidation | `runtime/cloud/dogfood-support-policy.coax` (`35/35` mutants killed, `#14532`) | **Live** (`SlackEventProcessor` PubSub -> `support_ingest_thread` + `support_distill_playbook` `#14557`) |
| **`D6`** | `rsi:behavioral-surgery` | **Uncensored, Honest & Tool-Safe Attention LoRAs (`Qwen4`, `Inkling 2`, `Ergo`)** | **`Parity-Bench`** (`ReasonParity v1.0`, `VoiceParity v1.0`, `WordLoopWatch`) + `SimpleQA` + `AgentDojo` + `KL <= 0.10` | `behavioral-surgery.ts` (`openagents.surgery.v1alpha1` Gates 1–6 `#14548`) + `quarantine-gate.coax` | **Foundation Shipped** (`4a83fa8101` `--lora` verified hot-swap; full forge/marketplace in `#14548` & `psionic#1212`) |
| **`D7`** | `rsi:company-operators` | **OpenAgents Internal Slack/Email Operators & Colleague Communication** | **`evals/company-agent-bench/`** (`Suite A` chronological replay vs `SimpleChronologicalSearchHarness` + `Suite B` Context-Bank Elo) | `operator-identity-policy.coax` + `operator-triage-policy.coax` + `Gate 7` surface-equalized Elo | **Dogfood Run #1 Champion Shipped (`#14596`)** (`ReAnchor` `0.78 -> 0.65`, `Confirm` `6-0`, `p = 0.015625`, `$0.64 / $10.00`) |
| **`D8`** | `rsi:ui-simplification` | **Unified 4-Primitive `@effect/ui` Shell (`188k -> ~50k LOC`), Darklit Tokens & Copy** | `pnpm --dir apps/web eval:ade` + `scripts/design-lint.mjs` + `scripts/wordiness-audit.mjs` + `scripts/check-screen-claims.mjs` (`#14515`) | `apps/ios/check.sh` (`0 .wasm`), `check:ui`, duplicate-action gate, Darklit chasm ban (`#14534`) | **Dogfood Run #1 & #2 Champions Shipped (`#14596`, `#14620`)** (bloat `183 -> 83 -> 14` `-92.3%`, walls `33 -> 14 -> 3`, `$0.66 / $10.00`) |
| **`D9`** | `rsi:arch-and-authority` | **Effect v4.2.0 Codebase Hygiene & Coax `#authority` Zero-Mutant Coverage** | `apps/web/scripts/check-architecture.mjs` AST ratchet + `effect-language-service` (`0` warnings) + `coax mutate` + `Rogue XP` fuzzing | `pre-push` hook + `#authority` `0`-survivor gate + `oa:rogue-scope:v1` (`docs/xp/02-*`) | **Waves 1–3, W4-P0.1/P2.1 & Earn Wave E0 Shipped** (`#14499`–`#14547`, `#14579`, `#14586`); remaining Wave 4 in `#14580`–`#14584` |
| **`D10`** | `rsi:psionic-kernels` | **Psionic Metal 4 / CUDA `.ptxb` / TPU `v6e` Kernels & Agentic Pre-Training** | `evals/agentic-pretrain/` (`AgenticPPL` `obsgain-easy` 2-bit cap, `c2_bpb_full`, close-delimiter log-odds) + `tok/s` & `MTP >= 0.72` | `vendor/psionic` 89 invariants + `Snapshot B` `0` invalidations + bit-exact `Ch 234` replay | **Live** (`docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`, `ap0-ap2` & `q0-q8` baseline receipts) |

---

## 3. Deep Dive: How the Loops Compound Into Each Other

Unlike isolated cron scripts, OpenAgents' 10 dogfood loops form a **closed, self-reinforcing flywheel**:

```mermaid
flowchart LR
    Support["D5: Support Ops & Slack\n(Clusters real user friction)"] --> Friction["D2: ATIF-v1.8 Daily Triage\n(Pinpoints rework, tool_fail, polling)"]
    Friction --> TBench["D1: Agent Q Full-Stack Lab\n(Fixes L1–L5 root causes F1–F10)"]
    Kernels["D10: Psionic Kernels & Pretrain\n(Faster tok/s, Snapshot B, AgenticPPL)"] --> TBench
    Surgery["D6: Behavioral Surgery LoRAs\n(Zero-collateral 30–100 MiB adapters)"] --> TBench
    Surgery --> Operators["D7: Company-Aligned Operators\n(Colleague Elo + Opera-1 LoRAs)"]
    UI["D8: 4-Primitive UI & ADE Eval\n(Simpler UX, 0 dead controls)"] --> Support
    Arch["D9: Effect v4 & #authority Ratchet\n(0 swallowed errors, 0 surviving mutants)"] --> Refinery["D3: Two-Hop Release Refinery\n(Unprivileged verify -> safe merge)"]
    TBench --> Refinery
    Operators --> Refinery
    UI --> Refinery
    Refinery --> Docs["D4: Docs & Books Maintainer\n(Keeps docs/ & books/ in sync)"]
```

### 3.1 Concrete Receipts Already Recorded in Git
Every dogfood loop writes auditable, machine-readable receipts in-repo or in Substrate SQL so any engineer (or external auditor) can inspect both wins and rolled-back negatives:
- **Agent Q & Terminal-Bench Receipts:** [`docs/agent-q/baselines/experiment_ledger.jsonl`](../agent-q/baselines/experiment_ledger.jsonl), [`docs/agent-q/lessons/tbench-lessons-log.md`](../agent-q/lessons/tbench-lessons-log.md), and `q0`–`q8` + `ap0-ap2` receipts under [`docs/agent-q/baselines/`](../agent-q/baselines/).
- **Fast-Path & Latency Hillclimb Receipts:** [`docs/agent-q/baselines/fastpath-experiment-ledger.jsonl`](../agent-q/baselines/fastpath-experiment-ledger.jsonl), [`docs/agent-q/baselines/fastpath-scorecard.md`](../agent-q/baselines/fastpath-scorecard.md), and [`docs/agent-q/lessons/fastpath-lessons-log.md`](../agent-q/lessons/fastpath-lessons-log.md).
- **Effect v4 Architecture Ratchet Receipts:** [`docs/audits/2026-12-08-effect-refactor-receipt.md`](../audits/2026-12-08-effect-refactor-receipt.md) (`Wave 1`), [`2026-12-08-effect-refactor-receipt-wave2.md`](../audits/2026-12-08-effect-refactor-receipt-wave2.md) (`Wave 2`), and [`2026-12-08-effect-refactor-receipt-wave3.md`](../audits/2026-12-08-effect-refactor-receipt-wave3.md) (`Wave 3` `#14547`).
- **UI Wordiness, CSS & Design Lint Baselines:** [`docs/audits/2026-12-07-ui-wordiness-baseline.json`](../audits/2026-12-07-ui-wordiness-baseline.json), [`docs/audits/css-audit-baseline.json`](../audits/css-audit-baseline.json), and [`docs/audits/design-lint-baseline.json`](../audits/design-lint-baseline.json).
- **Live Substrate Dogfood Suites (`apps/web/src/tests/`):**
  - `SubstrateSchedulerDaemon.test.ts` (`#14557` — single-leader WAL lease, failover, and USD cutoff circuit breaking)
  - `DogfoodWaveP2Foundation.test.ts` (`#14498` — Two-Hop Release Refinery & Docs Maintainer)
  - `DogfoodReliabilityFoundation.test.ts` (`#14531` — Fleet/Pylon probing & daily ATIF-v1.8 friction triage)
  - `DogfoodSupportOpsFoundation.test.ts` (`#14532` — Autonomous support ops & weekly `/workspace/docs/SUPPORT_PLAYBOOK.md` distillation)
  - `RsiDogfoodRun1.test.ts` (`#14596` — Dogfood Run #1 receipt schema, DSE 6-invariant gate, paired `ABBA` `Confirm` wins, `< $10.00` spend cap, and `0` holdout leakage)
  - `RsiDogfoodRun2.test.ts` (`#14620` — Dogfood Run #2 One Router `ReAnchor`, SQLite restart-safe `oa-pro rsi`, `< 45` UI bloat words ceiling, and `0`-LLM docs preflight)
  - `RsiDogfoodRun3Sarah.test.ts` — Dogfood Run #3 (`rsi:sarah-ep289-launch`) Episode 289 Composable General Agent `/sarah` + `/quantum` separation, 5-fold group-CV `ReAnchor` policy parity, DSE invariants, and `0` Confirm holdout leakage
  - `RsiDogfoodRun4.test.ts` (`#14722` — Dogfood Run #4 live unscripted `PQ4A` Confidential TEE promotion over 40 mined git PR commits, `0` `probe_simulation`, `0` `candidateRecipes`, Judge sandbox isolation, real git branch commit, Convex `rsiLoops`/`rsiPromotions` sync, and cross-family `PQ4A` + `DeepSeek V4.1 Flash 1214` HTTP E2E)

### 3.2 Dogfood Run #1 — Live Production Receipts (`#14596`)

Persisted in [`docs/rsi/baselines/dogfood-run1-receipt.json`](baselines/dogfood-run1-receipt.json) (`openagents.rsi.dogfood-receipt.v1`) and [`docs/rsi/baselines/company-operator-triage-policy.json`](baselines/company-operator-triage-policy.json), reproducible via `node scripts/run-rsi-dogfood-wave2.ts --dry-run`:

| Loop (`Project` System Tag) | Template & Lever | Day-Zero Calibration (`Dev / Confirm / Vault`) | Shift 1 (Recorded Dead-End & Rollback) | Shift 2 (Blind `Confirm` Paired `ABBA` Promotion) | Shipped Artifact Impact & USD Spend |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`rsi:ui-wordiness`** (`D8`) | `T1_repo_performance` · `L-C_repo_code_harness` (`code_patch.v1`) | `16 / 11 / 9` UI files · `Null = 10,000 bps` · `Baseline = 1,033 bps` · `CV = 0 bps` · `403` verified | Naive testid-stripping patch tripped Rung 0 golden check -> rolled back cleanly (`$0.03`), dead-end + `lessons.md` recorded | **`1,033 -> 309 bps`** (`-724 bps` penalty) · **`rescues = 9, regressions = 0`** · McNemar **`p = 0.001953`** · 95% CI **`[+264, +973] bps`** · all 6 DSE invariants `ok` | Repo bloat words **`183 -> 83` (`-54.6%`)**, walls **`33 -> 14`**, fillers **`27 -> 14`**, visible words **`6,376 -> 6,197` (`-179`)**, score **`990 -> 605`** across **`36` files** · **`$0.51 / $10.00`** |
| **`rsi:company-operators`** (`D7`) | `T4_company_operator` · `L-D_operator_policy` (`reanchor_coord_cv.v1`) | `20 / 14 / 11` Slack threads · `Null = 0 bps` · `Baseline = 5,833 bps` · `CV = 0 bps` · `403` verified | `silence_bias = 0.95` tripped Rung 1 Wald SPRT futility bailout (`8/12` canary pairs, `0-3`) -> rolled back cleanly (`$0.10`), `lessons.md` recorded | **`5,833 -> 10,000 bps`** (`+4,167 bps`) · **`rescues = 6, regressions = 0`** · McNemar **`p = 0.015625`** · 95% CI **`[+2,143, +7,143] bps`** · all 6 DSE invariants `ok` | `ReAnchor` 5-fold group-CV fit `slack.triage.silence_bias: 0.78 -> 0.65` at **`$0.00` LLM token cost** · Suite A **`67.1%` vs `50.6%`** (`0` leaks) · Suite B Colleague LoRA Elo **`1093.0`** · **`$0.64 / $10.00`** |

### 3.3 Dogfood Run #2 — Live One Router Calibration, UI Bloat Pass 2 & Docs Sync (`#14620`)

Persisted in [`docs/rsi/baselines/dogfood-run2-receipt.json`](baselines/dogfood-run2-receipt.json) (`openagents.rsi.dogfood-receipt.v1`) and [`docs/rsi/baselines/cloud-router-reanchor-policy.json`](baselines/cloud-router-reanchor-policy.json), reproducible via `node scripts/run-rsi-dogfood-run2.ts --dry-run`:

| Loop (`Project` System Tag) | Template & Lever | Day-Zero Calibration (`Dev / Confirm / Vault`) | Shift 1 (Recorded Dead-End & Rollback) | Shift 2 (Blind `Confirm` Paired `ABBA` Promotion) | Shipped Artifact Impact & USD Spend |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`rsi:cloud-router-reanchor`** (`D2`) | `T6_custom_scorer` · `L-D_operator_policy` (`reanchor_coord_cv.v1`) + `L-C` disambiguation | `29 / 19 / 16` Episode 289 turns (`8` routes) · `Null = 0 bps` · `Baseline = 6,667 bps` · `CV = 0 bps` · `403` verified | `sure_prob = 0.25` tripped Rung 1 Wald SPRT bailout (`12/12` canary pairs, `0-3`) -> rolled back cleanly (`$0.14`), `lessons.md` recorded | **`6,667 -> 10,000 bps`** (`+3,333 bps`) · **`rescues = 7, regressions = 0`** · McNemar **`p = 0.0078125`** · 95% CI **`[+1,579, +5,789] bps`** · all 6 DSE invariants `ok` | `ReAnchor` 5-fold group-CV fit `router.capability.sure_prob: 0.50 -> 0.685` (`$0.00` LLM tokens) across full SQLite restart via `oa-pro rsi` + Episode 289 boundary disambiguation · **`$1.23 / $10.00`** |
| **`rsi:ui-wordiness-pass2`** (`D8`) | `T1_repo_performance` · `L-C_repo_code_harness` (`code_patch.v1`) | `10 / 7 / 6` UI targets · `Null = 10,000 bps` · `Baseline = 2,010 bps` · `CV = 0 bps` · `403` verified | `swarm-pyramid-stats` anchor regression tripped Rung 0 golden check -> rolled back cleanly (`$0.03`), `lessons.md` recorded | **`2,010 -> 557 bps`** (`-1,453 bps` penalty) · **`rescues = 7, regressions = 0`** · McNemar **`p = 0.0078125`** · 95% CI **`[+200, +2,029] bps`** · all 6 DSE invariants `ok` | Repo bloat words **`83 -> 14` (`-92.3%` cumulative from `183`!)**, walls **`14 -> 3` (`0` across Web/UI-Kit/Desktop/Docs)**, fillers **`14 -> 3`**, score **`605 -> 349`** across **`23` targets** · **`$0.66 / $10.00`** |
| **`rsi:docs-onboarding-sync`** (`D4`) | `sys:docs-maintainer` · `docs_preflight_and_sync` | Watched SHA-256 preflight + `./scripts/check-books.sh --check` + `/AGENTS.md <= 250` lines | `7` drifted `<!-- source: ... -->` crypto blocks in `docs/books/bitcoin/` caught by `check-books.sh --check` | `auto_propose_patch` on watched drift -> **`noop_zero_tokens` (`0` LLM calls)** when clean · `check-books.sh --check` **`0` drift** | Synced `5` Bitcoin book chapters + `/agents/rsi.md` (`/rsi`, `oa-pro rsi`, MCP `rsi_*`, `sdk.rsi.*` & `sdk.surgery.*`) + `AGENTS.md` (`76` lines) · **`$0.00` incremental** |

### 3.4 Dogfood Run #3 — Sarah Episode 289 Composable General Agent Launch (`/sarah` & `/quantum`)

Persisted in [`docs/rsi/baselines/dogfood-run3-sarah-289-receipt.json`](baselines/dogfood-run3-sarah-289-receipt.json) (`openagents.rsi.dogfood-receipt.v1`) and [`docs/rsi/baselines/sarah-ep289-reanchor-policy.json`](baselines/sarah-ep289-reanchor-policy.json), reproducible via `node scripts/run-rsi-dogfood-run3-sarah.ts --dry-run`:

| Loop (`Project` System Tag) | Template & Lever | Day-Zero Calibration (`Dev / Confirm / Vault`) | Shift 1 (Recorded Dead-End & Rollback) | Shift 2 (Blind `Confirm` Paired `ABBA` Promotion) | Shipped Artifact Impact & USD Spend |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`rsi:sarah-ep289-launch`** (`D2`/`D9`) | `T6_custom_scorer` · `L-D_operator_policy` (`reanchor_coord_cv.v1`) | `29 / 19 / 16` Episode 289 `/sarah` turns (`8` routes + `/quantum` PQC boundary) · `Null = 0 bps` · `Baseline = 7,500 bps` · `CV = 0 bps` · `403` verified | `plugin_synthesis_prob = 0.05` tripped Rung 1 Wald SPRT bailout -> rolled back cleanly (`$0.14`), `lessons.md` recorded | **`7,500 -> 10,000 bps`** (`+2,500 bps`) · **`rescues = 8, regressions = 0`** · McNemar **`p = 0.00390625`** · 95% CI **`[+2,105, +6,316] bps`** · all 6 DSE invariants `ok` · Rung 4 Vault `passed` | Launched Episode 289 Composable General Agent Sarah at `/sarah`, moved Post-Quantum funnel cleanly to `/quantum`, calibrated 4 separated cutoffs (`route_sure: 0.67`, `plugin_synthesis: 0.44`, `rsi_launch: 0.445`, `quantum_handoff: 0.665`) at **`$0.00` LLM tokens** across SQLite cold restart · **`$1.17 / $10.00`** |

### 3.5 Dogfood Run #4 — Live Unscripted `PQ4A` Confidential TEE & Cross-Family `DeepSeek V4.1 Flash 1214` Cloud TPU Hillclimbs (`#14722`, `#14723`)

Persisted in [`docs/rsi/baselines/dogfood-run4-pq4a-deepseek1214-receipt.json`](baselines/dogfood-run4-pq4a-deepseek1214-receipt.json) (`openagents.rsi.dogfood-receipt.v1`), reproducible via `node scripts/run-rsi-dogfood-run4.ts` (live `PQ4A` TEE + `DeepSeek V4.1 Flash 1214` TPU) or `node scripts/run-rsi-dogfood-run4.ts --dry-run`:

| Loop (`Project` System Tag) | Template & Lever | Day-Zero Calibration (`Dev / Confirm / Vault`) | Unscripted Autonomous Shifts (`0` `candidateRecipes`, `0` `probe_simulation`) | Blind Judge-Isolated `Confirm` `ABBA` & `P4` Refinery | Shipped Artifact Impact & USD Spend |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`rsi:enterprise-fee-calc`** (`D3`/`D9`) | `T2_pr_replay_harbor` (`40` mined git PR commits) · `L-C_repo_code_harness` · `confidential_silicon` (`openagents/pq4a-confidential`) | `18 / 12 / 10` Harbor git cases · `Null = 0 bps` · `Baseline = 3,333 bps` · `CV = 0 bps` · `403` verified | Shift #1: Live `PQ4A` (`qwen4-35b-a3b` TEE) autopsied `F3_EXACT_CALC_CFG` and synthesized JS fix in `src/fee-calculator.mjs` (`3,137` in / `1,068` out tokens) | **`3,333 -> 10,000 bps`** (`+6,667 bps`) · **`rescues = 11, regressions = 0`** · McNemar **`p = 0.00048828125`** · 95% CI **`[+7,500, +10,000] bps`** · `confirmJudgeIsolated = true` · `P4` Refinery `approved = true` | Committed `0fc3d89549fd18d852e3cde72d2d68f1eec1b1fa` on `rsi/enterprise-fee-calc/exp_3b4e1428996a`, synced to Confect/Convex · **`$0.01` shift debit** |
| **`rsi:cross-family-fee-calc`** (`D3`/`D9`) | `T2_pr_replay_harbor` (`40` mined git PR commits) · `L-C_repo_code_harness` · `standard_zdr` (`PQ4A` + `DeepSeek V4.1 Flash 1214` `v5litepod-64` 64-core TPU) | `18 / 12 / 10` Harbor git cases · `Null = 0 bps` · `Baseline = 833 bps` · `CV = 0 bps` · `403` verified | Shift #1: `P1` (`openagents/pq4a`, `qwen4`) autopsied `F3_EXACT_CALC_CFG`; **`P2` (`openagents/psionic-deepseek-v41-1214`, `deepseek_v41`, `1,232` in / `1,970` out tokens)** synthesized JS fix in `src/fee-calculator.mjs` | **`833 -> 10,000 bps`** (`+9,167 bps`) · **`rescues = 11, regressions = 0`** · McNemar **`p = 0.00048828125`** · 95% CI **`[+7,500, +10,000] bps`** · `confirmJudgeIsolated = true` · **Cross-Family `P4` (`openagents/pq4a` reviewing `deepseek_v41`, `crossFamilyVerified = true`, `approved = true`)** | Committed `de768b0a403d96b73be7afb9bb11ad06ebf66f56` on `rsi/cross-family-fee-calc/exp_81225fdb5d3b`, synced `rsiLoops` (`2`) + `rsiPromotions` (`2`) to Confect/Convex · **`$0.01` shift debit** |

---

## 4. Operational Playbook: Bootstrapping & Inspecting Dogfood Loops

On any OpenAgents Cloud or local server instance, `SubstrateSchedulerDaemon` (`apps/web/src/server/SubstrateSchedulerDaemon.ts`) automatically acquires the SQLite WAL single-leader lease (`substrate_leader_leases`) on boot and ticks registered dogfood schedules under `#authority` `substrate-scheduler-leader-policy.coax`:

```sh
# 1. Verify all 4 Substrate dogfood systems + scheduler daemon lease & failover
pnpm --dir apps/web exec vitest run \
  src/tests/DogfoodWaveP2Foundation.test.ts \
  src/tests/DogfoodReliabilityFoundation.test.ts \
  src/tests/DogfoodSupportOpsFoundation.test.ts \
  src/tests/SubstrateSchedulerDaemon.test.ts

# 2. Verify all 4 Coax #authority dogfood & scheduler policies (0 surviving mutants)
./vendor/coax/coax/bin/coax test runtime/cloud/substrate-scheduler-leader-policy.coax --library
./vendor/coax/coax/bin/coax test runtime/cloud/dogfood-refinery-policy.coax --library
./vendor/coax/coax/bin/coax test runtime/cloud/dogfood-reliability-policy.coax --library
./vendor/coax/coax/bin/coax test runtime/cloud/dogfood-support-policy.coax --library
./vendor/coax/coax/bin/coax test runtime/gbench/policy.coax --library

# 3. Run the Company Agent Bench & Transcript Friction gates locally (< 10s)
evals/company-agent-bench/run.sh gate --fixture synthetic-acme-workspace
evals/session-history/run.sh friction
```

---

## 5. Immediate Next Steps for the OpenAgents RSI Effort

As `Phase R1–R5` (`MASTER_SPEC.md` §10) roll out on top of this specification:

1. **Migrate Loops `D1`, `D6`, `D7`, and `D8` onto the Unified `openagents.rsi.*` Action Bus (`Phase R1`):** Register our internal Terminal-Bench, Behavioral Surgery, Company Operator, and UI ADE hillclimbs as live `rsiLoops` records in our own OpenAgents workspace so every OpenAgents engineer sees live `Baseline -> Champion` scores and marginal USD ROI right inside the `ChatInfoSidebar`.
2. **Ship Turnkey Templates `T1–T6` in `RsiBenchmarkSynthesizer` (`Phase R2`):** Package our internal PR-to-Harbor task miner (`D1`/`D2`), `Company Agent Bench` miner (`D7`), and `Support Ops` clusterer (`D5`) as 1-click conversational onboarding templates for external customers.
3. **Expose the 3 Inline RSI Cards inside the 4-Primitive UI (`Phase R3`, synced with `#14574` & `#14578`):** Ensure RSI onboarding adds zero route bloat and renders natively across Web, Desktop, iOS, and Android.
4. **Close the `Earn Mode` <-> `RSI` Credit Loop (`Phase R5`, synced with `#14548`, `#14585`, `#14586`):** Allow external `Wizard` and `Pylon` nodes in `OpenAgents Earn Mode` to execute blind `OACI v1` trials and Gate 1–7 LoRA verifications, earning Pro USD Credits funded by customer RSI spend.
