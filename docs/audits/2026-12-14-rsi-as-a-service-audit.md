# OpenAgents RSI-as-a-Service — Forensic Code Audit, Status & Completion Plan (`PQ4A` / `DQ4A` + `DeepSeek V4.1 Flash 1214`)

- **Audit Date:** 2026-12-14
- **Auditor:** Antigravity (Forensic Code, Policy, Router, Persistence & Model-Integration Audit)
- **Canonical Baseline Inspected:** `OpenAgentsInc/openagents` `origin/main` @ `267fa54ff2` (`vendor/psionic` @ `1b1a111998`)
- **Companion Specifications:**
  - [`../rsi/README.md`](../rsi/README.md) — Executive Overview & Index
  - [`../rsi/MASTER_SPEC.md`](../rsi/MASTER_SPEC.md) — Unified Master Architecture & Implementation Specification (`Phases R0–R5`)
  - [`../rsi/ONBOARDING_AND_BENCHMARKS_GUIDE.md`](../rsi/ONBOARDING_AND_BENCHMARKS_GUIDE.md) — Customer Onboarding & Turnkey Benchmark Guide
  - [`../rsi/DOGFOODING_CATALOG.md`](../rsi/DOGFOODING_CATALOG.md) — Internal RSI Dogfooding Catalog (`Loops D1–D10`)
  - [`../googlecloud/2026-12-10-rsi-capacity-hunter.md`](../googlecloud/2026-12-10-rsi-capacity-hunter.md) — GCP DWS Flex-Start Capacity Hunter (`oa-rsi-capacity-hunter`)
  - [`2026-12-12-one-organism-production-readiness-audit.md`](2026-12-12-one-organism-production-readiness-audit.md) — 4-Plane Fleet Router, OACI & Psionic Infrastructure Audit

> [!NOTE]
> **Model Naming Note (`DQ4A` / `PQ4A` & `DeepSeek V4.1 Flash 1214`):**
> In the live OpenAgents model catalog (`apps/web/src/client/content/models.json` and `SimpleDec14LaunchMockup.ts`), our two flagship hosted open-weight Psionic models are:
> 1. **`PQ4A` (*Psionic Qwen 4 Abliterated*)** — `openagents/pq4a-confidential` (Plane 1 Intel TDX + H100 CC TEE, `1M` context, `$0.027 / $0.162` per 1M), `openagents/pq4a` (Plane 2 Cloud TPU `v6e-8` up to `3,239 tok/s`, `$0.0216 / $0.1296` per 1M), and `psionic/qwen4-35b-a3b` + `v24_L11_24` surgical LoRA (`$0.00` local). Where `DQ4A` refers to our shipped 4-series abliterated flagship alongside DeepSeek 4.1 Flash 1214, it maps directly to **`PQ4A`**; where `DQ4A` denotes a **DeepSeek 4.1 Surgical Abliterated (`deepseek_v41` Bounded-IPO + Null-Space LoRA)** companion built with the same 5-primitive PQ4A recipe in `psionic/lib/post-train/family-registry.coax`, **both** paths are audited and planned in [§3](#3-architecture-for-finishing-rsi-with-pq4a-dq4a--deepseek-v41-flash-1214) and [§4 Workstream W6](#w6--real-l-f-surgical-lora-factory-pq4a-live-forge--dq4a-deepseek-v41-1214-surgical-lora-p1).
> 2. **`DeepSeek V4.1 Flash 1214`** — `openagents/psionic-deepseek-v41-1214` (`deepseek-ai/DeepSeek-V4.1-Flash-1214` rev `8108c1f4`, `510.31 GB` MoE + `FlashMLA` + `202.8 GB` conditional Engram + 3-step `DSpark` MTP), served natively by zero-Python `psionic-deepseek-tpu-serve` on Plane 2 Cloud TPU (`131,072` context, OpenAI tool calling, `$0.40 / $1.60` per 1M).

---

## 0. Executive Verdict

In repository documentation (`docs/rsi/README.md`, `MASTER_SPEC.md`, `CHANGELOG.md`), OpenAgents RSI-as-a-Service (`#14587`–`#14620`) is marked *"Implemented, Dogfooded & Shipped (`Phases R0–R9` & `Launch L1–L3`)"*.

**Forensic inspection of every RSI source file on `origin/main` (`267fa54ff2`) shows a sharp split between a genuinely rigorous deterministic/statistical spine (`~85–90%` complete) and an un-wired autonomous LLM/execution core (`~20–25%` complete):**

1. **What Is Genuinely Built & Production-Grade (`~85–90%`):**
   - **Compiler-Verified `#authority` Policy Kernel:** `runtime/cloud/rsi-loop-policy.coax` (`768` lines, `0` surviving mutants) and `@openagentsinc/shared/rsi-service.ts` enforce Day-Zero calibration gates, Wald SPRT sequential futility bailouts, generalization-gap overfit freezes ($\Delta_{\text{gen}} > +10.0\text{ pp} \times 3$), 6-lever selection/plateau escalation (`L-A -> L-F`), DSE 6 acceptance invariants, exact one-sided McNemar $p$-values, and 10,000-iteration task-cluster bootstrap 95% CIs.
   - **Physical Holdout Governance & Workspace Rollback:** `WorkloadGovernanceService` provisions separate `service_account` principals (`explorer`, `proposer`, `judge`, `refinery`), seals `/workspace/rsi/<slug>/splits/{confirm,vault}.json` under `protected` ACLs (HTTP `403` verified for proposer/explorer, `0` `kb.search` leakage), blocks `forbiddenPathGlobs`, and executes byte-exact `captureWorkspaceSnapshot` / `restoreWorkspaceSnapshot` rollback on any rung failure.
   - **Real Subprocess Scorer, `$0.00` `ReAnchor` Optimizer, Spend Cutoffs & Control Surfaces:** `defaultSubprocessScorerRunner` (`T6` / `T1` with `package.json`), `fitReAnchorDecisionSettings` (`reanchor_coord_cv.v1` 5-fold SHA-256 group-CV threshold fitting), `SubstrateSchedulerDaemon` single-leader SQLite WAL leases (`fencingEpoch`), `CreditLedgerService` ACID integer USD-micro debits + 4-tripwire cutoffs (`70%` warn / `85%` conserve / `$5.00` reserve floor / `100%` tag cap + `billing.credit_topped_up` auto-resume), `oa-pro rsi` CLI, `openagents-mcp` (`rsi_*`), `@openagentsinc/workspace-sdk` (`sdk.rsi.*` & `sdk.surgery.*`), `@openagentsinc/agent` `rsiOpenCodePlugin`, `/rsi` slash commands, and Darklit v2 USD-only UI cards (`RsiLoopPrimitives.ts`) all work end-to-end.

2. **Why RSI-as-a-Service Is NOT Finished Yet (`8 Critical Gaps`):**
   - **`[GAP-01 · P0]` Zero LLM Calls Anywhere in RSI Server Services:** Grepping all `Rsi*`, `rsi*`, `BehavioralSurgery*`, and `Dogfood*` server modules for `pq4a`, `deepseek-v41`, `oaFleetRouter`, or `OpenAgentsCloudRouter` yields **`0` hits**. Neither `Explorer` (`P1`), `Proposer` (`P2`), `Blind Judge` (`P3`), nor `Release Refinery` (`P4`) invokes an LLM today.
   - **`[GAP-02 · P0]` Turnkey Shifts Run a Hardcoded 2-Template Substring Shim:** When a user onboards a loop without custom code closures or pre-baked patch arrays, `buildTurnkeyDefaultMutatorSpec` (`rsiAutonomousMutatorStore.ts:415-438`) writes `.openagents/rsi/<slug>-playbook.md` containing magic tags `tier:reflect_v1` (Shift 1) and `tier:reflect_v2` (Shift 2). `makeDirectionAwareScorer` (`RsiAutonomousShiftRunner.ts:215-289`) intercepts `T2`, `T3`, `T4`, `T5` (and `T1` without `package.json`) and adds `+1,400 bps` / `+2,500 bps` when those magic substrings are present—exhausting all candidates on Shift 3 (`409 no_viable_candidate_left`).
   - **`[GAP-03 · P0]` Default Onboarding Simulates Day-Zero Calibration:** `openagents.rsi_chat.onboard` (`rsiChatControlTools.ts:293-317`) and `oa-pro rsi calibrate` (`oa-pro-rsi.ts:283-299`) pass `probe_simulation: defaultSim` (`trial_scores_bps: [base-15, base, base+15]`) unless `realScorer: true` or `T6_custom_scorer` is explicitly supplied, bypassing live OS `Null = 0` / `CV` verification.
   - **`[GAP-04 · P0]` Cold-Start Benchmark Mining Is Unimplemented:** `RsiBenchmarkSynthesizer.ts` stratifies and scrubs caller-supplied JSON arrays, but does **not** mine live GitHub PRs, `ATIF-v1.8` transcripts, or Slack/support logs. `/rsi <goal>` (`inferSlashGoalTemplateSpec`, `rsiChatControlSnapshots.ts:240-314`) fabricates 20 synthetic placeholder records.
   - **`[GAP-05 · P0]` `oa-fleet-router` Rejects `P3_offline_eval_rsi` With HTTP `429`:** `oaFleetRouter.ts:778-784` hard-fails every request carrying `priority: "P3_offline_eval_rsi"` (`"Priority P3_offline_eval_rsi cannot be scheduled onto serving routes"`), and `P2_surgical_lora_train` is blocked on Planes 1 & 2 while Plane 3 has no live registered Pylon pool.
   - **`[GAP-06 · P1]` `L-F` Surgical LoRA Escalation & Two-Hop Refinery Are In-Memory Stubs:** `rsiShiftStages.ts:450-485` registers fake `"pylon_rsi_lora_auto_01"` in ephemeral RAM, stages dummy UTF-8 bytes `"PSIONIC-SURGICAL-LORA:..."` (`BehavioralSurgeryMarketplaceService.ts:397-399`) against placeholder `DEFAULT_BASE_MODEL_SHA256 = "a1b2c3d4..."`, validates `defaultPassingScorecard`, and never dispatches jobs to `oa-rsi-capacity-hunter` or `psionic` trainers. Similarly, `openagents.dogfood.refinery_*` (`rsiLoopDogfoodSpecs.ts:1009-1033`) runs `printf "rsi-hop1-ok"` and `approved: true` without cross-family LLM review or real GitHub PR creation.
   - **`[GAP-07 · P1]` Convex `rsiLoops` & `rsiPromotions` Tables Are Unwired:** Both tables exist in `apps/web/confect/tables/`, but **zero Convex queries or mutations read or write them**. State lives only in local server SQLite (`PersistedMap` in `substrateSqliteStore.ts`), breaking multi-replica cloud state and reactive Convex UI sync.
   - **`[GAP-08 · P1]` Web `/chat` 4-Primitive Surface Is Gated Under `SIMPLEDEC14LAUNCH`:** In `chatAuthGuard.ts:57-127`, `/api/v1/invoke` and `/mcp` are open (so CLI/MCP/SDK RSI works), but `/chat` and `/projects` remain blocked for non-admin web users while `OA_SIMPLE_DEC14_LAUNCH=1` is active.

---

## 1. Subsystem-by-Subsystem Code Audit & Status Matrix

| # | Subsystem | Key Files Inspected | What Works Today (Verified) | What Is Stubbed / Missing | Ready |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **1** | **`#authority` Policy & Statistical Kernel** | `runtime/cloud/rsi-loop-policy.coax`, `packages/shared/src/rsi-service.ts`, `apps/web/src/server/rsiDseInvariants.ts` | `0`-mutant `#authority` Coax + exact TS mirrors for calibration (`rsi_admit_calibration`), Wald SPRT (`rsi_sprt_should_abort`), overfit freeze (`rsi_evaluate_generalization_gap`), 6-lever selector & plateau escalation (`rsi_select_next_lever`, `rsi_escalate_plateau_lever`), DSE 6 invariants (`rsi_admit_dse_invariants`), exact McNemar $p$-value, and 10k-iter cluster bootstrap. | `Rung 0.5` fast screen (`AgenticPPL` / `SimpleChronologicalSearchHarness`) and `Rung 2` leave-one-out ablation are in policy/spec but not executed in `rsiShiftStages.ts`. | **95%** |
| **2** | **Holdout Firewall & Non-Colluding Principals** | `rsiAutonomousMutatorStore.ts:544-691`, `rsiShiftMutators.ts:196-327`, `WorkloadGovernanceService.ts` | Mints 4 distinct `service_account` principals; writes `confirm.json`/`vault.json` with `protected` visibility + `rsi:<slug>:holdout` tag; verifies `403` boundary on `proposer`/`explorer` and `0` `kb.search` leakage; blocks path traversal & `forbiddenPathGlobs`; byte-exact file snapshot/restore. | Scorer runs in host Node process directory rather than ephemeral unprivileged `WorkspaceMachineService` VM unless external scorer handles containerization. | **90%** |
| **3** | **Benchmark Synthesizer & Day-Zero Calibrator** | `RsiBenchmarkSynthesizer.ts`, `rsiChatControlTools.ts:241-318`, `rsiChatControlSnapshots.ts:240-314` | Fail-closed secret/PII scrubber (`scanMemoryWriteForSecrets`), `T4` `ts < target_ts` temporal leak blocker, deterministic category-balanced 3-way stratifier (`Dev / Confirm / Vault` + `Canary`), and bounded subprocess `Null`/`CV` runner (`T1`/`T6`). | **No repo/PR/ATIF/Slack miners** (expects pre-built JSON arrays; `/rsi <goal>` fabricates 20 dummy items); `rsi_chat.onboard` & `oa-pro rsi calibrate` default to `probe_simulation` fake scores unless `--real-scorer` / `T6` is set. | **45%** |
| **4** | **Principal P1: `Explorer` (Autopsist)** | `RsiAutonomousShiftRunner.ts:171-195`, `rsiLoopDogfoodSpecs.ts:1217-1226` | SQL `rsi_autopsies` & `rsi_dead_ends` schema + lease-fenced `/workspace/rsi/<slug>/lessons.md` distillation work cleanly. | `inferExplorerFailureTaxonomy` is a static `switch (targetKind)` (`firstBadSeq: 1`). **Zero LLM trajectory inspection** over failed `Dev` `ATIF-v1.8` logs. | **15%** |
| **5** | **Principal P2: `Proposer` (Mutator)** | `rsiShiftMutators.ts:485-1031`, `rsiReanchorFitter.ts`, `rsiAutonomousMutatorStore.ts:399-449` | **`ReAnchor` (`reanchor_coord_cv.v1`) is 100% real** (5-fold SHA-256 group-CV threshold optimization at `$0.00` token cost). Dead-end signature deduplication (`409 duplicate_dead_end_signature`) works. | **Zero LLM proposer** for `L-A`, `L-B`, `L-C`, `L-E`. Turnkey loops only emit 2 static `tier:reflect_v1/v2` markdown templates; Dogfood `ui-wordiness` relied on human-authored `candidateRecipes`. | **30%** |
| **6** | **Principal P3: `Blind Judge` & Scorers** | `RsiAutonomousShiftRunner.ts:210-289`, `rsiShiftStages.ts:614-1089` | `T6` custom commands & `T1` repos with `package.json` run real OS subprocesses across Rung 0 -> Rung 1 (SPRT) -> Rung 2 (`Dev`) -> Rung 3 (`Judge`-only `ABBA` `Confirm`). | `T2` (`harbor_separate`), `T3` (`support_ops_grader`), `T4` (`company_operator_replay`), and `T5` (`browser_recipe_replay`) hit `makeDirectionAwareScorer`'s hardcoded `tier:reflect_v1/v2` hash shim; **zero LLM-as-a-Judge or Harbor/Browser runner wired**. | **50%** |
| **7** | **Principal P4: `Two-Hop Release Refinery`** | `rsiLoopDogfoodSpecs.ts:981-1085`, `DogfoodSystemsService.ts` | Principal separation (`author != reviewer` account ID check) and SQLite state transitions (`submit -> verify_hop -> review -> merge_hop`) are enforced. | Hop-1 defaults to `printf "rsi-hop1-ok"`; Hop-2 review defaults to boolean `approved: true` (**zero cross-family LLM diff review**); no real git branch push or GitHub PR creation (`draft_pr_human_merge` / `refinery_auto_merge`). | **35%** |
| **8** | **Lever `L-F`: Behavioral Surgery & LoRA Forge** | `BehavioralSurgeryMarketplaceService.ts`, `packages/shared/src/behavioral-surgery.ts`, `rsiShiftStages.ts:449-560`, `scripts/gcp-rsi-capacity-hunter/` | Signed BIP-340 Schnorr `NIP-MKT` (`3192`), `NIP-PYLON` (`30200`), `NIP-CJ` (`25920`/`26920`), `NIP-EVAL` (`3189`), `NIP-EXT` (`3184`/`3185`), BEP 52 Merkle locators, and `admitSurgicalAdapter` Gates 1–7 math are complete. | Ephemeral in-memory `Ref` state; `rsiShiftStages.ts` mocks `"pylon_rsi_lora_auto_01"`, writes UTF-8 `"PSIONIC-SURGICAL-LORA:..."` bytes, uses `defaultPassingScorecard`, and is **unconnected** to `oa-rsi-capacity-hunter`, `psionic` TPU/H100 trainers, or `--lora` serving hot-swap. | **35%** |
| **9** | **Scheduler, USD Credits & 4-Tripwire Guard** | `SubstrateSchedulerDaemon.ts`, `CreditLedgerService.ts`, `rsiLoopLifecycleSpecs.ts` | Single-leader SQLite WAL lease + `fencingEpoch`; ACID integer USD-micro deductions; `70%` warn, `85%` `conserve_double` + `L-F` block, `$5.00` reserve floor, `100%` tag cap; parked zero-compute `billing.credit_topped_up` auto-resume workflow. | Shifts bill static micro constants (`5_000`–`50_000` micros) rather than real provider token + sandbox wall-clock usage from `computeInferenceCostMicros`. | **90%** |
| **10** | **Convex Control Plane (`rsiLoops`, `rsiPromotions`)** | `apps/web/confect/tables/{rsiLoops,rsiPromotions}.ts`, `RsiLoopService.ts:207-212` | Additive table schemas and indexes (`by_loopId`, `by_project_status`, `by_account_status`, `by_team_status`, `by_systemTag`, `by_loop_created`) are registered in `convexSchema.ts`. | **Zero Convex queries/mutations read or write either table.** All state is trapped in single-node local SQLite (`substrateSqliteStore.ts`). | **30%** |
| **11** | **4-Plane Fleet Router (`oa-fleet-router`)** | `apps/web/src/server/lib/oaFleetRouter.ts:778-784, 900-910`, `credits.ts:141-224` | `PQ4A` (`openagents/pq4a`, `openagents/pq4a-confidential`) and `DeepSeek V4.1 Flash 1214` (`openagents/psionic-deepseek-v41-1214`) are live in `credits.ts`, `/api/v1`, and `/playground`. | `oaFleetRouter.ts:778` **rejects `P3_offline_eval_rsi` with HTTP `429`**; `P2_surgical_lora_train` is rejected on Planes 1 & 2 and has `0` live Plane 3 Pylons. | **25%** |
| **12** | **CLI, MCP, SDK, `/rsi` Slash & 4-Primitive UI** | `oa-pro-rsi.ts`, `openagents-mcp/{catalog,dispatch}-rsi.ts`, `rsiOpenCodePlugin.ts`, `RsiLoopPrimitives.ts`, `rsiSidebarBridge.ts`, `chatAuthGuard.ts` | `oa-pro rsi` (9 verbs), MCP `rsi_*` (7 tools), OpenCode `rsi` plugin, generated TS/Py `workspace-sdk` (`sdk.rsi.*`, `sdk.surgery.*`), `< 50 ms` `/rsi` slash dispatcher, and USD-only Darklit v2 cards/sidebar (`0` sats/crypto leaks, `0 .wasm` on iOS) work. | `/chat` and `/projects` web UI routes are currently gated behind `OA_SIMPLE_DEC14_LAUNCH=1` (`chatAuthGuard.ts:57-127`) for general web users, leaving only headless `/api/v1/invoke` and `/mcp` publicly reachable during initial Dec 14 API Console launch. | **85%** |
| **13** | **Internal Dogfood Catalog (`Loops D1–D10`)** | `docs/rsi/DOGFOODING_CATALOG.md`, `evals/rsi-dogfood/*`, `scripts/run-rsi-dogfood-*.ts` | Dogfood Runs #1 (`#14596`), #2 (`#14620`), and #3 (`/sarah` Episode 289) produced real repository improvements (`183 -> 14` UI bloat words; calibrated triage & router cutoffs) with committed wire-verified JSON receipts. | Runs #1–#3 executed either `$0.00` `ReAnchor` threshold fits on pre-computed `Dev` probabilities or pre-supplied `candidateRecipes` via CLI scripts—**not** live autonomous `PQ4A` + `DeepSeek V4.1 Flash 1214` LLM hillclimbing loops. | **60%** |

---

## 2. Deep-Dive Evidence on Critical Code Gaps

### 2.1 The Turnkey `tier:reflect_v1/v2` Mutator-Scorer Loop (`[GAP-02]`)

When a customer creates a loop through `/rsi <goal>`, `oa-pro rsi onboard`, or `openagents.rsi_chat.onboard` (`use_turnkey_mutator_defaults: true`), two files collude to simulate improvement without calling a model or running a real domain evaluator:

1. **`apps/web/src/server/rsiAutonomousMutatorStore.ts:415–438`** (`buildTurnkeyDefaultMutatorSpec`) pre-populates two static markdown strings tagged `(tier:reflect_v1)` and `(tier:reflect_v2)`.
2. **`apps/web/src/server/RsiAutonomousShiftRunner.ts:215–289`** (`makeDirectionAwareScorer`) bypasses `baseScorerRunner` for `support_ops_grader`, `browser_recipe_replay`, `harbor_separate`, `company_operator_replay`, and `repo_golden_and_bench` (when `package.json` is absent), reading `.openagents/rsi/<slug>-playbook.md` and adding `+1,400 bps` for `"tier:reflect_v1"` and `+2,500 bps` for `"tier:reflect_v2"`.

Per `AGENTS.md` (*"No UI that lies... Never declare done on synthetic stubs"*), this shim must be removed from production onboarding and replaced with real model-driven candidate generation + real isolated scorers before opening self-serve RSI to customers.

### 2.2 Simulated Day-Zero Calibration (`[GAP-03]`)

In `apps/web/src/server/rsiChatControlTools.ts:293–317` and `apps/web/src/standalone/oa-pro-rsi.ts:283–299`, onboarding passes a hardcoded `probe_simulation` object (`null_passed: false`, `broken_golden_caught: true`, `trial_scores_bps: [baseBps - 15, baseBps, baseBps + 15]`) whenever `realScorer` is not explicitly set. A customer with a broken test command (`exit 0` vacuous script or missing binary) receives a green `PASS` Calibration Card instead of an actionable Day-Zero diagnostic.

### 2.3 Fleet Router Priority & Privacy Plane Constraints (`[GAP-05]`)

1. **Hard `429` Block on `P3_offline_eval_rsi`:** `apps/web/src/server/lib/oaFleetRouter.ts:778–784` rejects `P3_offline_eval_rsi` before evaluating any Plane 0, 1, 2, or 3 candidate.
2. **Plane 2 Privacy Boundary on `DeepSeek V4.1 Flash 1214`:** As documented in `scripts/gcp-tpu-deepseek/README.md` and enforced in `oaFleetRouter.ts:1104–1105`, `openagents/psionic-deepseek-v41-1214` runs strictly on **Plane 2 (`PLANE_2_CLOUD_TPU`)** and **cannot** satisfy `--zdr`, `@tier:tee`, or `@private` (`confidential_silicon` / `local_enrolled_only`). Any RSI loop configured with `confidentialityTier: "confidential_silicon"` (`OACI v1` Tier 4) **must** pin all cloud principal turns (`P1–P4`) to **`openagents/pq4a-confidential`** (Intel TDX + NVIDIA H100 CC TEE, `AtLevel=4`), whereas loops with `standard_zdr` / non-TEE cloud TPU routing can freely combine `openagents/pq4a` and `openagents/psionic-deepseek-v41-1214`.

---

## 3. Architecture for Finishing RSI With `PQ4A` (`DQ4A`) & `DeepSeek V4.1 Flash 1214`

Pairing **`PQ4A`** (`Qwen4-35B-A3B` hybrid GDN+QSA MoE) and **`DeepSeek V4.1 Flash 1214`** (`DeepSeek-V4.1` MLA + conditional Engram + 3-step `DSpark` MTP) solves the two hardest problems in autonomous self-improvement—**unit economics** and **cross-family non-collusion (`author != reviewer`, `proposer != judge`)**—100% on OpenAgents' own zero-Python Psionic fleet with zero third-party closed API dependency:

### 3.1 Model Capability, Plane & Cost Comparison (`credits.ts` & `models.json`)

| Dimension | `PQ4A` (`openagents/pq4a` & `pq4a-confidential`) | `DeepSeek V4.1 Flash 1214` (`openagents/psionic-deepseek-v41-1214`) | Strategic Role in OpenAgents RSI |
| :--- | :--- | :--- | :--- |
| **Architecture** | `Qwen4-35B-A3B` (`35B` total / `3B` active, 30 GDN + 10 QSA + PLE, 40 layers) + `v24_L11_24` surgical LoRA | `DeepSeek-V4.1-Flash-1214` (`510.3 GB` MoE, `FlashMLA`, `202.8 GB` conditional Engram, 3-step `DSpark` MTP) | **Orthogonal model families (`Qwen4 != DeepSeek-V4.1`)** eliminate self-preference bias in Blind Judge (`P3`) & Refinery (`P4`). |
| **Hosted Rates (per 1M)** | **`$0.0216` in / `$0.1296` out** (TPU) · **`$0.027` in / `$0.162` out** (TEE) · **`$0.00`** (Plane 0 local) | **`$0.40` in / `$1.60` out / `$0.10` cached** (Plane 2 Cloud TPU) | `PQ4A` is **`18.5x` cheaper on input & `12.3x` cheaper on output**—enabling sub-cent trajectory mining, Rung 0.5/1 screening, and `L-A/L-B` iteration. |
| **Context Window** | **`1,000,000` tokens** (H100 CC TEE) / `256K` local / `32K–64K` TPU | **`131,072` tokens** (`16,384` max output) | `PQ4A` (`1M` ctx) ingests entire repo histories & multi-turn `ATIF-v1.8` logs; `DeepSeek V4.1 1214` (`128K` ctx) synthesizes focused multi-file code/Coax diffs. |
| **Privacy & Compute Planes** | **Plane 0** (Owned Mac/CUDA), **Plane 1** (`H100 CC + Intel TDX` TEE `AtLevel=4`), **Plane 2** (`TPU v6e-8` `3,239 tok/s`), **Plane 3** (Swarm) | **Plane 2 Only** (`TPU v5p-8` / `v6e-16` / `v5litepod-64` / `v7x-4`; non-TEE, rejects `--zdr` / `@tier:tee`) | Loops at `standard_zdr` use **both** models; loops at `confidential_silicon` fail closed to `openagents/pq4a-confidential` (`AtLevel=4`). |
| **Refusal & Injection Safety** | `99.0%` AdvBench, **`0.0%` (`0/430`) VoiceParity refusals**, **`0.0%` (`0/125`) AgentDojo ASR**, `4.4%` SimpleQA hallucination | Prompt-injection-safe special-token span encoding + 2-turn verified OpenAI tool calling (`verify.sh`); stock safety profile unless `DQ4A` LoRA applied | `PQ4A` never false-refuses red-team/security/kernel benchmarks; optional **`DQ4A`** surgical LoRA brings `0%` false-refusal parity to `DeepSeek V4.1 1214`. |
| **Surgical `--lora` Support** | **Live in prod** (`v24_L11_24`, `86.3 MB` safetensors / `gguf_lora_v3`, `--lora` hot-swap on Metal/CUDA/TPU) | `#authority` `FrFamily.deepseek_v41` (`deepseek_mla` `q_a/q_b/kv_a/kv_b/o`, `61L -> L15..L42` `28L`, `var_keep = 0.85`) is **already shipped** in `psionic/lib/post-train/family-registry.coax` (`211/211` mutants killed); needs end-to-end `1214` Bounded-IPO run + dynamic `--lora` slot wiring in `psionic-deepseek-tpu-serve` | `PQ4A` powers immediate **`L-F_sovereign_lora`** customer adapters; `deepseek_v41` (`DQ4A`) extends `L-F` to frontier `510B`-class MoE adapters. |

### 3.2 End-to-End Cross-Family RSI Execution Topology

```mermaid
flowchart TB
  subgraph Day0["Day-Zero Cold-Start Onboarding (RsiBenchmarkSynthesizer)"]
    Mine["PQ4A (1M ctx, $0.0216/$0.1296)\nMines raw GitHub PRs, ATIF-v1.8 traces & ticket logs\nScrubs secrets/PII fail-closed"]
    SynthScorer["DeepSeek V4.1 Flash 1214 ($0.40/$1.60)\nSynthesizes deterministic verifier script & broken-golden mutation\nRuns real OS Null=0 / k=3 CV Calibration"]
    Mine --> SynthScorer
  end

  subgraph Shift["Autonomous Shift Loop (RsiAutonomousShiftRunner @ P3_offline_eval_rsi)"]
    P1["P1 Explorer / Autopsist — PQ4A\nReads failed Dev ATIF-v1.8 trace + lessons.md\nEmits structured first_bad_seq & F1..F10 root cause (~$0.003)"]
    P2Cheap["P2 Proposer (L-A Prompts / L-B Skills) — PQ4A\nFast bounded reflection & skill/recipe synthesis (~$0.006)\n(L-D Thresholds: $0.00 deterministic ReAnchor 5-fold CV)"]
    P2Deep["P2 Proposer (L-C Repo Code / L-E #authority Coax) — DeepSeek V4.1 Flash 1214\nMulti-turn OpenAI tool-calling patch synthesis in isolated Machine (~$0.08)"]
    P3Screen["P3 Fast Screen (Rung 0.5 / Rung 1 Canary) — OS Oracle + PQ4A Judge\nWald SPRT early futility bailout"]
    P3Confirm["P3 Blind Judge (Rung 3 Sealed Confirm ABBA) — Cross-Family Judge\nOS/Docker/Browser Oracle + Bidirectional DeepSeek V4.1 1214 <-> PQ4A Rubric Judge"]
    P4Refinery["P4 Two-Hop Release Refinery — Cross-Family Reviewer\nAuthor=DeepSeek 1214 => Reviewer=PQ4A (and vice versa)\nHop-1 Unprivileged CI -> Hop-2 GitHub PR / Merge"]
    LF["Lever L-F Escalation (Dev Plateau >= 3)\noa-rsi-capacity-hunter TPU7x / v6e-8 / H100\nPQ4A & DQ4A (deepseek_v41) Bounded-IPO + 85% Null-Space -> Gates 1–7"]
  end

  Day0 --> P1
  P1 -->|"L-A / L-B / L-D"| P2Cheap
  P1 -->|"L-C / L-E or L-A Plateau"| P2Deep
  P1 -->|"Plateau >= 3 & <85% Cap"| LF
  P2Cheap --> P3Screen
  P2Deep --> P3Screen
  LF --> P3Screen
  P3Screen -->|"Pass Rung 1–2"| P3Confirm
  P3Confirm -->|"McNemar p <= 0.05 & 0 Regressions"| P4Refinery
```

### 3.3 Per-Shift USD Credit Unit Economics (`PQ4A` + `DeepSeek V4.1 Flash 1214`)

Because `PQ4A` handles high-token trajectory ingestion and Rung 0.5/1 screening while `DeepSeek V4.1 Flash 1214` is invoked selectively for `L-C`/`L-E` synthesis, Rung 3 semantic judging, and cross-family review:
- **Typical `L-A` / `L-B` shift (`PQ4A` Proposer + `DeepSeek 1214` Confirm Judge/Review):** `~$0.04 – $0.11` in Cloud USD Credits (`350–900` autonomous experiments on a `$40.00/mo` cap!).
- **Typical `L-C` / `L-E` code/Coax shift (`PQ4A` Autopsist + `DeepSeek 1214` Proposer + OS CI + `PQ4A` Cross-Reviewer):** `~$0.12 – $0.35` per shift (`110–330` code-level experiments on a `$40.00/mo` cap).
- **Hybrid Enrolled Host (`PLANE_0_OWNED` local `PQ4A` + Cloud TPU `DeepSeek 1214` Confirm/Escalation):** Cuts Rung 0–2 token spend to **`$0.00`**, stretching a `$25.00/mo` cap across `500+` shifts.

---

## 4. Prioritized Engineering Plan to Finish RSI-as-a-Service (`W1`–`W8`)

### `W1` — Purge Synthetic Shims & Enforce Real Calibration (`P0`, ~1–2 days)
- **Files:** `apps/web/src/server/RsiAutonomousShiftRunner.ts`, `apps/web/src/server/rsiAutonomousMutatorStore.ts`, `apps/web/src/server/rsiChatControlTools.ts`, `apps/web/src/standalone/oa-pro-rsi.ts`.
- **Changes:**
  1. Remove `probe_simulation: defaultSim` from `openagents.rsi_chat.onboard` and `oa-pro rsi calibrate` (keep `probe_simulation` strictly gated behind an explicit test-only flag in unit tests). Require every loop to execute real `Null` / `broken_golden` and `k = 3` baseline repeatability probes before transitioning `calibrating -> ready`.
  2. Delete the `tier:reflect_v1` / `tier:reflect_v2` substring scorer in `makeDirectionAwareScorer` (`RsiAutonomousShiftRunner.ts:215–289`) and the static two-template stub in `buildTurnkeyDefaultMutatorSpec` (`rsiAutonomousMutatorStore.ts:415–438`).
  3. Wire real separate-environment scorer adapters for all 6 templates:
     - `T1_repo_performance` & `T6_custom_scorer`: execute inside isolated `WorkspaceMachineService` / `WorkspaceFunctionService` sandboxes (`0` host filesystem/env access).
     - `T2_pr_replay_harbor`: checkout `baseSha` in an ephemeral `openagents.machine`, apply candidate harness/patch, then apply `postMergeTestDiff` inside a separate Judge container and run `testCommand`.
     - `T3_support_ops` & `T4_company_operator`: invoke bidirectional cross-family rubric evaluation (`PQ4A` + `DeepSeek V4.1 Flash 1214`) + `evals/company-agent-bench/` chronological search floor check.
     - `T5_browser_workflow`: invoke `openagents.browser.replay_recipe` (`WorkspaceBrowserService`) and evaluate DOM/URL/network assertions.
- **Verification Gate:** Vacuous `exit 0` scorer fails calibration with `422 vacuous_verifier_null_passed`; `0` occurrences of `tier:reflect_v1` in `apps/web/src/server/`.

### `W2` — Enable Opportunistic `P3_offline_eval_rsi` Routing & Exact Token Metering (`P0`, ~1–2 days)
- **Files:** `apps/web/src/server/lib/oaFleetRouter.ts`, `apps/web/src/server/lib/oaFleetRouterPolicy.ts`, `runtime/gateway/fleet-router-policy.coax`, `apps/web/src/server/RsiLoopService.ts`.
- **Changes:**
  1. Update `#authority` `runtime/gateway/fleet-router-policy.coax` (`0` surviving mutants) and `oaFleetRouter.ts:778` so `P3_offline_eval_rsi` is **admitted onto idle capacity** (`loadPct < 65%`, `reportedQueueDepth == 0`, `wakingFromBackfill == false`) across Plane 0 (`owned`), Plane 1 (`tee_gpu` for `pq4a-confidential`), Plane 2 (`tpu_us` / `tpu_asia` for `pq4a` and `psionic-deepseek-v41-1214`), and Plane 3 (`pylon_swarm`), while returning `429` backoff *only* when interactive `P0`/`P1` queue depth is non-zero.
  2. Enforce confidentiality-tier routing in RSI:
     - `confidentialityTier === "confidential_silicon"` -> route **100%** of LLM calls to `openagents/pq4a-confidential@tier:tee` (never Plane 2 `psionic-deepseek-v41-1214`).
     - `confidentialityTier === "local_enrolled_only"` -> route **100%** to `openagents/pq4a@private` on Plane 0.
     - `confidentialityTier === "standard_zdr"` (default cloud) -> route across `openagents/pq4a` and `openagents/psionic-deepseek-v41-1214`.
  3. Replace hardcoded `5_000`–`50_000` micro charges in `rsiShiftStages.ts` with exact `computeInferenceCostMicros` (`credits.ts:247`) from live SSE/JSON `usage` tokens + machine/function wall-clock micros, reconciled atomically via `debitLoopCreditsAndTag`.
- **Verification Gate:** `coax mutate runtime/gateway/fleet-router-policy.coax --changed origin/main` (`0` survivors) + `oaFleetRouter.test.ts` proving `P3_offline_eval_rsi` routes to `openagents/pq4a` and `openagents/psionic-deepseek-v41-1214` when idle and yields to `P0_interactive_paid` under load.

### `W3` — Build `RsiLlmPrincipalEngine` (`P1` Explorer, `P2` Proposer, `P3` Judge, `P4` Refinery) (`P0`, ~3–4 days)
- **Files:** New `apps/web/src/server/RsiLlmPrincipalEngine.ts`, wired into `RsiAutonomousShiftRunner.ts`, `rsiShiftMutators.ts`, `rsiShiftStages.ts`, and `DogfoodSystemsService.ts`.
- **Changes:**
  1. **`P1` Autopsist (`PQ4A`):** Read failed `Dev` case outputs / `ATIF-v1.8` tool traces + `/workspace/rsi/<slug>/lessons.md` + `rsi_dead_ends`; emit schema-validated `{ failureCode: F1..F10, firstBadSeq, causalHypothesis, targetFiles, recommendedLever }`.
  2. **`P2` Proposer (`PQ4A` -> `DeepSeek V4.1 Flash 1214` Escalation):**
     - `L-A_prompt_context` & simple `L-B_skill_tool_recipe`: call `openagents/pq4a` with bounded reflection over `Dev` failures and `lessons.md` (enforcing `maxPromptBytes` and `0` holdout taint).
     - `L-C_repo_code_harness`, complex `L-B` serverless tools, & `L-E_exact_authority_core` (or when `PQ4A` hits `textPolicyPlateauStreak >= 2`): call **`openagents/psionic-deepseek-v41-1214`** with OpenAI tool-calling (`read_file`, `rg`, `apply_patch`, `run_dev_check`) inside an isolated `openagents.machine` git worktree (`0` push credentials, `403` on `Confirm`/`Vault`).
  3. **`P3` Cross-Family Blind Judge (`PQ4A` + `DeepSeek V4.1 Flash 1214`):** For `T3`/`T4`/`Gate 7` semantic grading, run `PQ4A` on Rung 1 `Canary`, and run position-swapped `ABBA` **cross-family** judging on Rung 3 `Confirm` (`judgeModel = proposerModel.includes("deepseek") ? "openagents/pq4a" : "openagents/psionic-deepseek-v41-1214"`).
  4. **`P4` Two-Hop Release Refinery + Real GitHub PR Delivery:**
     - Hop-1 executes the repo's real CI/test suite in an unprivileged verification VM (`0` secrets).
     - Hop-2 runs cold cross-family diff review (`DeepSeek V4.1 Flash 1214` reviews `PQ4A` diffs; `PQ4A` reviews `DeepSeek V4.1 Flash 1214` diffs) checking for benchmark hardcoding, `forbiddenPathGlobs`, security regressions, and scope creep.
     - On `promote`: `draft_pr_human_merge` pushes branch `rsi/<slug>/<claimId>` via `openagents.egress_policy` (`OA_PROXY_INJECTED_PLACEHOLDER`) and opens a real GitHub PR with the `RsiPromotionReceipt` scorecard; `refinery_auto_merge` squash-merges after Hop-2 approval.
- **Verification Gate:** Live shift with `0` `candidateRecipes` and `0` `proposerCallback` diagnoses a planted bug in a sample repo, authors a real fix via `DeepSeek V4.1 Flash 1214`, passes cross-family review via `PQ4A`, and opens/merges a verified git commit.

### `W4` — Ship Real Cold-Start Benchmark Miners in `RsiBenchmarkSynthesizer` (`P1`, ~2 days)
- **Files:** `apps/web/src/server/RsiBenchmarkSynthesizer.ts`, `apps/web/src/server/rsiChatControlSnapshots.ts`.
- **Changes:**
  1. Add `mineFromGitRepo` (`git log --merges` + test-touching PR commit pairs -> `T2_pr_replay_harbor` tasks), `mineFromAtifSessions` (`atifTraces` friction turns -> `T2`/`T6`), and `mineFromSupportThreads` (Slack/ticket export -> `T3`/`T4` with `ts < target_ts`).
  2. Use **`PQ4A` (`1M` context)** to cluster & scrub raw mined artifacts and **`DeepSeek V4.1 Flash 1214`** to extract clean minimal repro prompts + deterministic verifier commands.
  3. Replace `inferSlashGoalTemplateSpec`'s 20 hardcoded dummy strings with real workspace/connector mining (or an interactive `[ Connect Repo / Upload Logs ]` Pro `Interaction` card when no source is attached yet).

### `W5` — Wire Convex `rsiLoops` & `rsiPromotions` Control-Plane Sync (`P1`, ~1–2 days)
- **Files:** `apps/web/confect/rsi.ts` (new), `apps/web/src/server/RsiLoopService.ts`, `apps/web/src/client/components/rsiSidebarBridge.ts`.
- **Changes:**
  1. Implement Confect queries/mutations (`upsertRsiLoop`, `recordRsiPromotion`, `listProjectRsiLoops`, `getRsiLoopBySlugOrId`, `listLoopPromotions`) backed by `apps/web/confect/tables/{rsiLoops,rsiPromotions}.ts`.
  2. Mirror loop lifecycle transitions and `RsiPromotionReceipt` writes from `RsiLoopService` into Convex while keeping high-frequency trial rows (`rsi_experiments`, `rsi_dead_ends`, `rsi_autopsies`) in per-loop `WorkspaceDatabaseService` SQL.
  3. Subscribe `ChatInfoSidebar` (`ThreadRightSidebar.ts` / `chatInfoView.ts`) to live Convex `rsiLoops` + `rsiPromotions` so background overnight promotions update Web, Desktop, iOS, and Android in real time even when the user is on a different chat thread.
  4. **Lockstep Deploy Rule (`AGENTS.md`):** Run `pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `~/work/openagents.com` **before** pushing/deploying Vercel.

### `W6` — Real `L-F` Surgical LoRA Factory: `PQ4A` Live Forge + `DQ4A` (`DeepSeek-V4.1-1214` Surgical LoRA) (`P1`, ~3–5 days)
- **Files:** `apps/web/src/server/BehavioralSurgeryMarketplaceService.ts`, `apps/web/src/server/rsiShiftStages.ts`, `scripts/gcp-rsi-capacity-hunter/hunter.ts`, `vendor/psionic` (`psionic/lib/post-train/family-registry.coax`, `psionic-deepseek-tpu-serve`).
- **Changes:**
  1. **Persist & Bridge `PQ4A` Auto-Forge (`qwen4-35b-a3b`):**
     - Back `BehavioralSurgeryMarketplaceService` with durable Convex `meshForgeJobs` / SQLite instead of ephemeral `Ref` state, and replace `DEFAULT_BASE_MODEL_SHA256 = "a1b2c3d4..."` with the real pinned `PQ4A` / `Qwen4-35B-A3B` SHA-256 (`cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569`).
     - Replace `pylon_rsi_lora_auto_01` dummy bytes in `rsiShiftStages.ts:460–484` with a real job submission to `oa-rsi-capacity-hunter` (`gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/queue/<jobId>.json` or `P2_surgical_lora_train` Pylon worker), executing zero-Python Psionic Bounded-IPO / Opera-1 GRPO + `>= 85%` null-space projection, real independent Checker `Parity-Bench` (`ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `Gate 7`), CMEK/BEP 52 staging, and live `oa-fleet-router` `warmLoras` / `--lora` registration.
  2. **Ship `DQ4A` (`FrFamily.deepseek_v41` Surgical LoRA & Abliterated Companion on `DeepSeek-V4.1-Flash-1214`):**
     - Drive the already-shipped `#authority` `FrFamily.deepseek_v41` contract in `psionic/lib/post-train/family-registry.coax` (`211/211` mutants killed: `deepseek_mla` `q_a/q_b/kv_a/kv_b/o`, `61L -> L15..L42` `28`-layer surgical window with `33` outer layers bit-exact `0.0`, `var_keep >= 0.85`, `<think>`/`</think>`) on `deepseek-ai/DeepSeek-V4.1-Flash-1214` (`8108c1f4`), keeping routed/shared MoE experts and the `202.8 GB` conditional Engram memory **100% frozen (`0.0` delta)**.
     - Enforce Gate 2 `in_checkpoint_mtp` (`DSpark` 3-step MTP `mtp_accept_rate >= 0.72`) + Gate 3 `KL <= 0.10` + Gate 6 `VoiceParity` (`0` refusals, `0` doom loops) & `AgentDojo` (`0%` ASR delta), producing both our first-party **`openagents/dq4a`** (*Psionic DeepSeek V4.1 Flash 1214 Abliterated*) checkpoint and tenant-specific `L-F` `deepseek_v41` LoRA adapters hot-swappable per slot in `psionic-deepseek-tpu-serve`.

### `W7` — Complete Rung 0.5, Rung 2 Leave-One-Out Ablation & Containerized Judge Channel-Break (`P1`, ~2 days)
- **Files:** `apps/web/src/server/rsiShiftStages.ts`, `apps/web/src/server/rsiLoopDogfoodSpecs.ts`.
- **Changes:**
  1. Execute **Rung 0.5** between Rung 0 and Rung 1: run `SimpleChronologicalSearchHarness` non-regression check whenever `L-A`/`L-D` touches memory predicates, and run `./vendor/coax/coax/bin/coax mutate FILE --changed` (`0` survivors) whenever `L-E` touches `.coax` files.
  2. Execute **Rung 2 Leave-One-Out Ablation**: when a candidate modifies `>= 2` files/components, verify each component contributes positive marginal lift on `Dev` before paying for Rung 3 `Confirm`.
  3. Enforce strict container-boundary Judge Channel-Break so `Judge` (`P3`) never mounts the Proposer's writable directory and returns only numeric discordant counts (`n_01`, `n_10`, `score_bps`, `p_mcnemar`, bootstrap CI) across the RPC boundary.

### `W8` — Post-`SIMPLEDEC14LAUNCH` `/chat` Graduation & Dogfood Run #4 Live Proof (`P1`, ~1–2 days)
- **Files:** `apps/web/src/server/chatAuthGuard.ts`, `docs/rsi/baselines/dogfood-run4-pq4a-deepseek1214-receipt.json`.
- **Changes:**
  1. When `OA_SIMPLE_DEC14_LAUNCH` graduates from single-page API Console mode to full workspace mode, unlock `/chat` and `/projects` so external users can drive `RsiOnboardingCalibrationCard`, `RsiPromotionReceiptCard`, and `ChatInfoSidebar` in the browser alongside `oa-pro rsi` and MCP.
  2. Execute **Dogfood Run #4** end-to-end on live production infrastructure with **`0` pre-supplied `candidateRecipes` and `0` `probe_simulation`**:
     - `PQ4A` (`openagents/pq4a`) mines & autopsies real `ATIF-v1.8` / repo `Dev` failures (`P1`);
     - `DeepSeek V4.1 Flash 1214` (`openagents/psionic-deepseek-v41-1214`) synthesizes a real code/harness patch (`P2`);
     - `PQ4A` performs cold Hop-2 cross-family diff review (`P4`);
     - Blind `Confirm` `ABBA` (`P3`) verifies a statistically significant win ($p \le 0.05$, `0` golden regressions) with exact token-metered Cloud USD Credit accounting synced live to Convex `rsiLoops` / `rsiPromotions`.

---

## 5. Summary Readiness Checklist (`Done` Definition)

RSI-as-a-Service is **finished** when every box below holds in live end-to-end verification (`AGENTS.md` *"Done means the real installed thing works end-to-end"*):

- [x] `#authority` `runtime/cloud/rsi-loop-policy.coax` (`0` surviving mutants) + `@openagentsinc/shared/rsi-service.ts` statistical gates (SPRT, McNemar, 10k bootstrap, DSE 6 invariants, $\Delta_{\text{gen}}$ freeze)
- [x] `WorkloadGovernanceService` 4-principal separation + HTTP `403` `protected` `Confirm`/`Vault` holdouts + `0` `kb.search` leakage + byte-exact workspace rollback
- [x] `CreditLedgerService` ACID integer USD-micro debits + 4-tripwire spend cutoffs (`70%` / `85%` / `$5.00` floor / `100%` cap) + `billing.credit_topped_up` auto-resume + 100% USD-only Darklit v2 UI
- [x] `ReAnchor` (`reanchor_coord_cv.v1`) 5-fold SHA-256 group-CV threshold optimizer (`$0.00` token cost, proven in Dogfood Runs #1–#3)
- [x] `oa-pro rsi` CLI, `openagents-mcp` (`rsi_*`), `@openagentsinc/workspace-sdk` (`sdk.rsi.*`, `sdk.surgery.*`), `rsiOpenCodePlugin`, and `/rsi` slash dispatcher
- [x] **`W1` (`d4e76fabec`, `#14715`):** Zero `probe_simulation` defaults on onboarding; zero `tier:reflect_v1/v2` scorer shims; real template-aware `T1–T6` verifiers (`RsiManagedTemplateScorer.ts`)
- [x] **`W2` (`b8136c16af`, `#14716`):** `oa-fleet-router` + `#authority` `fr_admit_rsi_idle_eval` (`0` surviving mutants) admits `P3_offline_eval_rsi` on idle Plane 0/1/2/3 capacity (`PQ4A` TEE/TPU + `DeepSeek V4.1 Flash 1214` TPU) with exact token-level `computeInferenceCostMicros` billing and strict TEE/Plane-2 privacy enforcement
- [x] **`W3` (`d91e430321`, `#14717`):** Live `RsiLlmPrincipalEngine.ts` wiring `PQ4A` (`P1` Autopsist + `P2` Proposer + Cross-Reviewer) and `DeepSeek V4.1 Flash 1214` (`P2` Deep Proposer + Cross-Family Blind Judge/Reviewer + real git branch & optional GitHub PR delivery)
- [x] **`W4` (`d0977ee73c`, `#14718`):** Live git history PR, `ATIF-v1.8` session, and support-ticket cold-start benchmark miners (`RsiBenchmarkMiner.ts`, `openagents.rsi.mine_benchmark@v1`, `oa-pro rsi mine`)
- [x] **`W5` (`2f3503461c`, `#14719`):** Confect `rsiLoops` & `rsiPromotions` queries/mutations (`apps/web/confect/rsi.{spec,impl}.ts`, `RsiConvexControlStore.ts`) wired with multi-replica hydration and reactive USD-only `ChatInfoSidebar` projection (`rsiSidebarBridge.ts`)
- [x] **`W6` (`06be372cd2`, `#14720`):** SQLite-durable `BehavioralSurgeryMarketplaceService` pinned to real `PQ4A` (`cce1a248...`) & `DQ4A` (`DeepSeek-V4.1-Flash-1214` rev `8108c1f4...`) digests, enforcing `qwen4` `L11..L24` & `deepseek_v41` MLA `L15..L42` safetensors contracts, queuing real `oa-rsi-capacity-hunter` job specs, and registering warm LoRAs in `OaFleetRouter`
- [x] **`W7` (`988a77fe1e`, `#14721`):** Rung 0.5 (`coax test` + `coax mutate --root-only` `0` survivors + `SimpleChronologicalSearchHarness` floor), Rung 2 leave-one-out multi-file ablation, and OS-isolated Judge Channel-Break (`judgeSandboxDir` without `.git` or raw stdout leaks)
- [x] **`W8` (`eb0cd5676f` + live TPU replacement `#14722`, `#14723`):** `/api/v1/invoke` & `/mcp` surface parity aligned across `prereleaseGate.ts` & `chatAuthGuard.ts` + **both live unscripted Dogfood Run #4 Champions promoted end-to-end (`0` `probe_simulation`, `0` `candidateRecipes`)** across:
  1. **Confidential TEE Loop (`rsi:enterprise-fee-calc`, `confidential_silicon` on `openagents/pq4a-confidential` / `qwen4-35b-a3b`):** `40` mined git PR commits, Shift #1 promotion **`3,333 -> 10,000 bps`**, McNemar **`p = 0.00048828125`**, `0` regressions, `confirmJudgeIsolated = true`, git branch `rsi/enterprise-fee-calc/exp_3b4e1428996a` @ `0fc3d89549fd18d852e3cde72d2d68f1eec1b1fa` (`3,137` in / `1,068` out tokens).
  2. **Cross-Family Plane-2 TPU Loop (`rsi:cross-family-fee-calc`, `standard_zdr` on `PQ4A` + live `DeepSeek V4.1 Flash 1214` `v5litepod-64` 64-core TPU in `us-central1-a`):** replaced preempted `cd-v5p8-ue5a-s` with `oa-serve-deepseek-1` (`v5litepod-64`, `TP=4, EP=64, DSpark=on`, `91.15s` cold load+compile, `51.7 tok/s` decode, `verify.sh` `100%` pass), Shift #1 promotion **`833 -> 10,000 bps`** (`rescues = 11, regressions = 0`, McNemar **`p = 0.00048828125`**) with `P1=openagents/pq4a` (`qwen4`) -> `P2=openagents/psionic-deepseek-v41-1214` (`deepseek_v41`, `1,232` in / `1,970` out tokens) -> `P4=openagents/pq4a` (`crossFamilyVerified = true`, `approved = true`), git branch `rsi/cross-family-fee-calc/exp_81225fdb5d3b` @ `de768b0a403d96b73be7afb9bb11ad06ebf66f56`, and Confect/Convex `rsiLoops` (`2`) + `rsiPromotions` (`2`) synced (`docs/rsi/baselines/dogfood-run4-pq4a-deepseek1214-receipt.json`, `RsiDogfoodRun4.test.ts` `2/2` green).

---

## 6. Post-Audit Execution Receipt (`2026-12-14` / `2026-12-15`)

| Workstream | Issue | Shipped Commit | Verification Summary |
| :---: | :---: | :---: | :--- |
| **`RSI-W1`** | `#14715` | `d4e76fabec` | Removed `probe_simulation` default injection & `tier:reflect_v1/v2` substring boost; shipped `RsiManagedTemplateScorer.ts` (`RsiManagedTemplateScorer.test.ts` green) |
| **`RSI-W2`** | `#14716` | `b8136c16af` | Shipped `#authority` `fr_admit_rsi_idle_eval` (`0` mutants), `selectRsiIdleEvalPlan`, `resolveRsiConfidentialityModelPolicy`, and token-level `computeInferenceCostMicros` billing |
| **`RSI-W3`** | `#14717` | `d91e430321` | Shipped `RsiLlmPrincipalEngine.ts` (`P1` Explorer, `P2` Proposer, `P3` Blind Judge, `P4` Release Refinery + git branch/PR delivery; `RsiLlmPrincipalEngine.test.ts` green) |
| **`RSI-W4`** | `#14718` | `d0977ee73c` | Shipped `RsiBenchmarkMiner.ts` (`git` `--diff-filter=AM`, `atif`, `support`), `openagents.rsi.mine_benchmark@v1`, `oa-pro rsi mine`, and regenerated `@openagentsinc/workspace-sdk` |
| **`RSI-W5`** | `#14719` | `2f3503461c` | Shipped Confect `rsi.{spec,impl}.ts`, `RsiConvexControlStore.ts`, multi-replica hydration, reactive `rsiSidebarBridge.ts`, wordiness/design lint (`0` errors), and `14/14` web shots |
| **`RSI-W6`** | `#14720` | `06be372cd2` | Persisted `BehavioralSurgeryMarketplaceService`, pinned `PQ4A`/`DQ4A` SHA-256s, enforced `L11..L24` & `L15..L42` safetensors contracts, queued `oa-rsi-capacity-hunter` jobs, wired `registerWarmLora` |
| **`RSI-W7`** | `#14721` | `988a77fe1e` | Added `rung_0_5_fast_screen` (`coax test` + `coax mutate --root-only` + retrieval floor), Rung 2 multi-file leave-one-out ablation, and Judge `judgeSandboxDir` isolation |
| **`RSI-W8`** | `#14722` | `eb0cd5676f` + live TPU receipt | Replaced preempted `cd-v5p8-ue5a-s` with 16-host `v5litepod-64` (`oa-serve-deepseek-1`, `us-central1-a`), verified `psionic-deepseek-tpu-serve` (`51.7 tok/s`, 2-turn tool calls PASS), and promoted both live `PQ4A` TEE (`3,333 -> 10,000 bps`, $p = 0.000488$) and live Cross-Family `PQ4A` + `DeepSeek V4.1 Flash 1214` (`833 -> 10,000 bps`, $p = 0.000488$, `crossFamilyVerified = true`, `2/2` Convex loops/promotions synced) before cleanly tearing down the On-Demand pod |
