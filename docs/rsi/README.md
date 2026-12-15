# OpenAgents RSI — Recursive Self-Improvement as a Service

- **Date:** 2026-12-09 (Audited & Shipped `W1–W8` 2026-12-14)
- **Status:** Deterministic Spine, `#authority` Policy, CLI/MCP/SDK, 4-Primitive UI, Real `T1–T6` Scorers (`W1` `#14715`), `oa-fleet-router` `P3_offline_eval_rsi` Admission & Token Billing (`W2` `#14716`), Live `RsiLlmPrincipalEngine` (`W3` `#14717`), Git/ATIF/Support Benchmark Miners (`W4` `#14718`), Confect `rsiLoops`/`rsiPromotions` Multi-Replica Sync (`W5` `#14719`), Durable `PQ4A`/`DQ4A` Surgical LoRA Factory (`W6` `#14720`), Rung 0.5 + Rung 2 Ablation + Isolated Judge Sandbox (`W7` `#14721`), and Unscripted Live `PQ4A` Confidential TEE Dogfood Run #4 Promotion (`W8` `#14722`, [`baselines/dogfood-run4-pq4a-deepseek1214-receipt.json`](baselines/dogfood-run4-pq4a-deepseek1214-receipt.json)) Shipped; Live `OA_TPU_DEEPSEEK_URL` Rerun Pending `cd-v5p8-ue5a-s` TPU Preemption Recovery (`#14722` / `#14723`)
- **Scope:** `docs/rsi`, `docs/pro`, `packages/shared`, `packages/ui`, `packages/agent`, `apps/web/src/server`, `apps/web/confect`, `apps/desktop`, `apps/ios`, `apps/android`, `apps/cli`, `runtime/cloud`, `runtime/gbench`, `runtime/pay`, `evals/*`, `vendor/psionic`, `protocols/proto`
- **Companion Specifications:**
  - [`MASTER_SPEC.md`](MASTER_SPEC.md) — **Unified Master Architecture & Implementation Specification (`Phases R0–R5`)**
  - [`ONBOARDING_AND_BENCHMARKS_GUIDE.md`](ONBOARDING_AND_BENCHMARKS_GUIDE.md) — **Dirt-Simple Customer Onboarding & Turnkey Benchmark Authoring Guide**
  - [`DOGFOODING_CATALOG.md`](DOGFOODING_CATALOG.md) — **OpenAgents Internal 24/7 RSI Dogfooding Catalog (`Loops D1–D10`)**
  - [`../audits/2026-12-14-rsi-as-a-service-audit.md`](../audits/2026-12-14-rsi-as-a-service-audit.md) — **2026-12-14 Forensic Code Audit & `PQ4A` (`DQ4A`) + `DeepSeek V4.1 Flash 1214` Completion Plan (`Workstreams W1–W8`)**
  - [`../pro/README.md`](../pro/README.md) · [`../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md`](../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md) · [`../pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md) (*OpenAgents Pro & Company-Aligned Operators*)
  - [`../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`../agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) (*Agent Q Scientific Hillclimbing & 5-Layer Full-Stack Co-Design*)
  - [`../audits/2026-12-08-ui-simplification-audit.md`](../audits/2026-12-08-ui-simplification-audit.md) (*4-Primitive Chat-Centric UI Architecture*)
  - [`../encryption/RFC-001-openagents-encryption-and-pqc.md`](../encryption/RFC-001-openagents-encryption-and-pqc.md) · [`../encryption/RFC-002-confidential-inference.md`](../encryption/RFC-002-confidential-inference.md) (*Post-Quantum E2EE, CMEK & 4-Tier `OACI v1` Confidential Inference*)
  - [`../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md) (*Unified `Earn Mode` Supply Flywheel*)

---

## 1. What OpenAgents RSI Is

**OpenAgents RSI** offers **Recursive Self-Improvement as a Service**—making frontier-grade, statistically rigorous, non-Goodharting autonomous self-improvement **dirt simple** for any individual developer, startup, or enterprise.

Historically, running an autonomous self-improvement loop required an internal frontier-lab team to wire together container sandboxes, sealed holdout vaults, paired statistical graders, anti-contamination scanners, git merge queues, post-training LoRA clusters, and spend circuit breakers. Without those guardrails, naive "self-improving agents" immediately memorize test cases, regress adjacent capabilities, corrupt production state, or burn thousands of dollars in runaway retry loops.

Over the past 48 hours on `origin/main`, OpenAgents completed the underlying infrastructure required to offer **safe, verifiable Recursive Self-Improvement as a first-class extension of [OpenAgents Pro](../pro/README.md)**:

1. **Create an account & fund Cloud USD Credits** (or claim starter credits / earn Pro USD credits via `OpenAgents Earn Mode`).
2. **Say what you want to recursively self-improve right in Chat**—a codebase, an agent harness, a customer-support or sales operator, a web/browser workflow, a kernel/compiler, or a sovereign model behavior.
3. **Walk through conversational Day-Zero Onboarding (`<= 5 minutes`)**—if you already have a benchmark, we import and calibrate it (`Null = 0.0`, `Oracle = 1.0`); if you do not have a benchmark yet, our Onboarding Agent mines your merged PRs, `ATIF-v1.8` transcripts, Slack history, or ticket logs to build and seal a 3-split (`Dev / Confirm / Vault`) benchmark *with* you.
4. **Set a hard USD Credit budget cap & let `SubstrateSchedulerDaemon` hillclimb 24/7**—isolated Proposer, Explorer, Blind Judge, and Two-Hop Release Refinery principals propose single-causal improvements across prompts, skills, tools, code, `#authority` policies, and sovereign `30–100 MiB` Psionic LoRAs, promoting **only** changes that pass paired blind `Confirm` gates while drawing cleanly against your Cloud USD Credits balance.

---

## 2. How RSI Extends OpenAgents Pro (Zero New Silos)

Following the core design law of [`docs/pro/README.md`](../pro/README.md)—*compose inside `Project` & `Scope`, never invent parallel SaaS silos*—OpenAgents RSI introduces **zero standalone admin dashboards** and **zero parallel billing systems**. Every RSI loop is a tagged system (`tag = "rsi:<slug>"`) inside a `Project` (`prj_`) composing six shipped OpenAgents layers:

```mermaid
flowchart TB
  subgraph UX["1. 4-Primitive Chat-Centric UX (@openagentsinc/ui)"]
    Chat["Center Stream: Guided Onboarding + Quiet Promotion Receipts + [ASK] Cards"]
    Rail["Right ChatInfoSidebar: Baseline -> Champion Score, Active Rung, Tag USD Spend, PRs/LoRAs"]
  end

  subgraph Pro["2. OpenAgents Pro Primitives (Confect / Convex)"]
    Prj["Project (prj_) + Work Graph (workItems) + Interactions (ixn_)"]
    Mem["Scoped MemoryLedger + Versioned /workspace Knowledge Tree (CAS Leases)"]
    Vault["Zero-Secret Egress Proxy + Vaults (vlt_) + Team CMEK (oa_v2)"]
  end

  subgraph Substrate["3. Self-Driving Autonomous Substrate (apps/web/src/server)"]
    Sched["SubstrateSchedulerDaemon (SQLite WAL Single-Leader Lease + Fencing Epoch)"]
    Bus["Uniform Action Bus (/api/v1/invoke) + Durable Workflows + Pub/Sub Events"]
    Compute["Elastic Machines (openagents.machine.*) + Serverless Functions + SQL DBs + Cloud Browsers"]
    Gov["WorkloadGovernanceService: protected Holdout Vaults + forbid Rules + 300s Workload Tokens"]
  end

  subgraph Science["4. Scientific Hillclimbing & Quarantine Engine"]
    Splits["Sealed 3-Way Partition: Dev (Inspectable) | Confirm (Judge-Only) | Vault (Milestone)"]
    Ladder["5-Rung Funnel: Rung 0 Smoke -> Rung 1 Canary/SPRT -> Rung 2 Dev+Ablation -> Rung 3 Blind ABBA"]
    Refinery["Two-Hop Release Refinery (Hop-1 Unprivileged Verify -> Cross-Model Review -> Hop-2 Merge)"]
  end

  subgraph Levers["5. Full-Stack Self-Improvement Levers"]
    Soft["Prompts · Skills (skill.put_bundle) · Browser Recipes · Serverless Tools"]
    Code["Repo Code · Agent Harnesses · Class-E / #authority Coax Exact Modules"]
    Weights["Sovereign 30–100 MiB Attention LoRAs (behavioral-surgery-v1 + Opera-1 GRPO + 85% Null-Space)"]
  end

  subgraph Credits["6. Cloud USD Credits & Confidential Supply"]
    Ledger["CreditLedgerService (ACID USD-Micros) + 4-Tripwire USD Cutoff (70% Warn / 85% Conserve / 100% Halt)"]
    Exec["Cloud Sandboxes · OACI v1 Confidential Inference (Tiers 1–4) · $0.00 Enrolled Host Agent Q"]
  end

  UX <--> Pro
  Pro <--> Substrate
  Substrate --> Science
  Science --> Levers
  Levers --> Science
  Substrate <--> Credits
```

---

## 3. Infrastructure Readiness Snapshot (`origin/main`)

| Layer / Subsystem | Shipped & Verified on `origin/main` Today | RSI Service Implementation (`Phases R0–R5` — Shipped `#14587`–`#14592`) |
| :--- | :--- | :--- |
| **Self-Driving Scheduler & Substrate** | `SubstrateSchedulerDaemon.ts` (`#14557`), `substrate-scheduler-leader-policy.coax` (`0` mutants), `AutonomousSubstrateService.ts`, `WorkspaceMachineService.ts` (`#14494`), `WorkspaceFunctionService.ts`, `WorkspaceDatabaseService.ts`, `WorkspaceBrowserService.ts` (`#14533`, `#14558`), `WorkspaceKnowledgeAndTelemetryService.ts` (`#14496`), `WorkspaceArchAndSkillsService.ts` (`#14530`), `WorkspaceWebsiteService.ts` (`#14495`) | **Shipped (`4dd52001f7` `#14590`):** `RsiLoopService.ts` (`rsiLoopState.ts`, `rsiLoopLifecycleSpecs.ts`, `rsiLoopDogfoodSpecs.ts`), additive Confect `rsiLoops`/`rsiPromotions` tables, 12 `openagents.rsi.*@v1` Action Bus handlers, and generated TS & Python `@openagentsinc/workspace-sdk` `sdk.rsi.*` methods (`299` actions) |
| **Holdout Isolation & Safe Code Promotion** | `WorkloadGovernanceService.ts` (`openagents.policy.grant_protected`, `create_forbid`, `probe_boundaries`, `1..300s` run-scoped tokens), `DogfoodSystemsService.ts` Two-Hop Release Refinery (`#14498`), `AutonomousOrchestrator.ts` & `GoalVerifier.ts` (Stage A OS oracle + Stage B read-only verifier) | **Shipped (`9c90cc80aa` `#14587`, `4dd52001f7` `#14590`):** `#authority` `runtime/cloud/rsi-loop-policy.coax` (`171/171` mutants killed, `0` survivors), `@openagentsinc/shared/rsi-service.ts`, and `403` `protected` `Confirm`/`Vault` holdout isolation (`0` `kb.search` leakage) |
| **Benchmark & Evaluation Engines** | `runtime/gbench/policy.coax` (`#authority` scaffold lock, Wilson CIs, CV & cost gates), `evals/company-agent-bench/` (`#14566`), `evals/session-history/` (`ATIF-v1.8` friction `#14531`), `evals/agentic-pretrain/`, `evals/fastpath-bench/`, `evals/paper-lab/`, `apps/web/eval:ade`, `TERMINAL_BENCH_HILLCLIMBING_SPEC.md` | **Shipped (`9d117b0c19` `#14588`):** `RsiBenchmarkSynthesizer.ts` implementing Turnkey Templates `T1–T6`, fail-closed secret & PII scrubber, strict `ts < target_ts` temporal cutoff, 3-way `Dev/Confirm/Vault` stratifier, and Day-Zero `Null`/`Baseline`/`CV` OS subprocess calibrator |
| **Sovereign Post-Training & Surgical LoRAs** | `protocols/proto/openagents/surgery/v1alpha1/surgery.proto` & `packages/shared/src/behavioral-surgery.ts` (`#14548` Gates 1–6), Sovereign Company-Alignment LoRA pipeline (`#14567` `5192bf5ec1` Gate 7), Desktop `--lora` SHA-256 verified hot-swap (`qwen4-local.ts`), Psionic TPU `GSPO` + `quarantine-gate.coax` | **Shipped (`9c90cc80aa` `#14587`, `4dd52001f7` `#14590`):** Deterministic 6-lever escalation (`rsi_select_next_lever`: `L-A -> L-F`) escalating automatically to `L-F_sovereign_lora` on `Dev` plateaus while blocking `L-F` under `85%` conservation |
| **Cloud USD Credits & Spend Cutoffs** | `CreditLedgerService.ts` (ACID integer USD-micros), `autonomousBillingAndCutoffSpecs.ts` & `workflow-cutoff-policy.coax` (`4-Tripwire` hard cutoffs + `70%` warn / `85%` conserve soft tiers + reactive `billing.credit_topped_up`), Pirate XP (`#14534`–`#14537`), Pylon XP (`#14555`), Multi-Class `Earn Mode` (`#14586`) | **Shipped (`a355bd1acb` `#14589`, `4dd52001f7` `#14590`):** Per-experiment marginal ROI (`computeMarginalRoiMicrosPerBps`), `$5.00` account reserve floor, reactive `sync_credit_balance` auto-resume, and Darklit USD-only budget cards |
| **Confidentiality & UI Experience** | `RFC-001` KMS/CMEK `oa_v2` (`#14504`), `RFC-002` `OACI v1` blind client transport (`#14585` `1d6689432f`), Unified 4-Primitive `ChatAppShell` & `ChatInfoSidebar` (`#14569`–`#14578` `3eda92752c`) | **Shipped (`a355bd1acb` `#14589`, `e4e29aa712` `#14591`):** `RsiLoopPrimitives.ts`, inline `MessageRow` RSI calibration & promotion cards, `/rsi` slash command, `/agents/rsi.md` playbook, and progressive-disclosure `ChatInfoSidebar` wiring across `ChatAppShell`, `ThreadRightSidebar`, and `chatInfoView` (`apps/ios/check.sh` `0 .wasm`) |

---

## 4. Document Map (`docs/rsi/`)

| Document | Purpose & Audience |
| :--- | :--- |
| **[`MASTER_SPEC.md`](MASTER_SPEC.md)** | **Authoritative engineering specification:** system architecture, 6-lever escalation ladder, non-colluding principal topology, 5-rung statistical promotion funnel, Cloud USD credit & cutoff math, `openagents.rsi.*` Action Bus & Confect schemas, `#authority` `rsi-loop-policy.coax` rules, Effect v4.2.0 service blueprint, threat model, and `Phases R0–R5` execution roadmap. |
| **[`ONBOARDING_AND_BENCHMARKS_GUIDE.md`](ONBOARDING_AND_BENCHMARKS_GUIDE.md)** | **Product & onboarding playbook:** step-by-step conversational onboarding in the 4-primitive UI, how we synthesize benchmarks for users starting from raw repos/tickets/chats, 6 turnkey benchmark templates, inline OAuth/calibration/budget cards, and CLI/SDK/`/v1` API headless quickstart. |
| **[`DOGFOODING_CATALOG.md`](DOGFOODING_CATALOG.md)** | **Internal operations & dogfood reference:** how OpenAgents runs 10 continuous RSI loops (`D1–D10`) on its own codebase, models, docs, UI, support inbox, and fleet—dogfooding the exact customer service in production. |
| **[`../audits/2026-12-14-rsi-as-a-service-audit.md`](../audits/2026-12-14-rsi-as-a-service-audit.md)** | **Forensic code audit & completion roadmap (`2026-12-14`):** subsystem-by-subsystem readiness matrix (`origin/main` @ `267fa54ff2`), shims vs. real verification paths, and `W1–W8` engineering plan to finish RSI-as-a-Service on `PQ4A` (`DQ4A`) and `DeepSeek V4.1 Flash 1214`. |

---

## 5. Non-Negotiable RSI Invariants

1. **USD Credits Only in Product UI (`docs/INVARIANTS-CROSS-CUTTING.md`):** Every RSI budget slider, per-rung cost estimate, experiment receipt, and account balance across Web, Desktop, iOS, and Android displays **USD credits only** (e.g., `$25.00`, backed by integer USD-micros in `creditLedger`). Zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` labels ever appear in v1 UI.
2. **Physical Holdout Isolation Over Prompt Honor Systems:** Proposer/Builder agents never rely on system-prompt instructions to "avoid peeking at tests." `Confirm` and `Vault` splits live behind `WorkloadGovernanceService` `protected` visibility (`openagents.policy.grant_protected`) and separate verifier containers (`verifier.environment_mode = "separate"`), audited hourly by negative `403` boundary probes (`openagents.policy.probe_boundaries`).
3. **Immutable Judge, Policy & Budget Kernel:** No RSI candidate may modify its own benchmark scorer, split manifest, `#authority` admission policy, or USD spend cutoff (`forbiddenPathGlobs` + SHA-256 `scorer_sha256` / `cases_sha256` / `policy_sha256` pins enforced by Hop-1 of the Two-Hop Release Refinery).
4. **Negative Results Are Persisted First-Class Assets:** Rolled-back experiments are never silently discarded; every failed hypothesis, `first_bad_seq` autopsy, and falsified dead end is recorded in the loop's append-only `experiment_ledger` and distilled into `/workspace/rsi/<slug>/lessons.md` so subsequent shifts never pay twice for the same dead end.
5. **Sovereign Tenant Data & Weights:** Customer repositories, transcripts, benchmarks, and post-trained `30–100 MiB` LoRAs are tenant-isolated (`oa_v2` KMS/CMEK + optional `OACI v1` Tier 2–4 confidential inference) with **zero cross-customer trace pooling**.
6. **4-Primitive Chat-Centric UX:** Onboarding, steering, approvals, and progress inspection happen inside OpenAgents' unified 4-primitive chat shell (`Left Sidebar`, `Center Stream`, `Input Bar`, `Right ChatInfoSidebar`)—never a sprawling multi-route SaaS admin console.

---

## 6. Dogfood Run #1 — Live Production Receipts (`#14596`)

OpenAgents executed multi-shift autonomous hillclimbs against its own shipped codebase and operator policies via `RsiAutonomousShiftRunner`, `SubstrateSchedulerDaemon`, `RsiBenchmarkSynthesizer`, and `DogfoodSystemsService` Two-Hop Release Refinery, persisting wire-verified receipts in [`baselines/dogfood-run1-receipt.json`](baselines/dogfood-run1-receipt.json) (`openagents.rsi.dogfood-receipt.v1`) and [`baselines/company-operator-triage-policy.json`](baselines/company-operator-triage-policy.json):

- **`rsi:ui-wordiness` (`T1_repo_performance`, `$0.51 / $10.00` monthly cap):** Day-Zero calibrated across `36` real UI files (`16 Dev / 11 Confirm / 9 Vault`, `CV = 0 bps`, `403` `Confirm` verified). Shift 1 caught and cleanly rolled back a golden-regressing candidate (`$0.03`, negative lesson distilled into `lessons.md` with `0` `Confirm` leakage). Shift 2 compacted generalizable UI microcopy patterns (`code_patch.v1`), ascending Rungs `0 -> 3` (`rescues = 9, regressions = 0`, one-sided McNemar `p = 0.001953`, 95% bootstrap CI `[+264, +973] bps`, all 6 DSE Acceptance Invariants `ok`) and cutting repo-wide UI bloat words **`183 -> 83` (`-54.6%`)**, multi-sentence walls **`33 -> 14`**, filler hits **`27 -> 14`**, visible words **`6,376 -> 6,197` (`-179`)**, and wordiness score **`990 -> 605`** across `36` files.
- **`rsi:company-operators` (`T4_company_operator`, `$0.64 / $10.00` monthly cap):** Day-Zero calibrated across `45` Slack triage threads (`20 Dev / 14 Confirm / 11 Vault`, `CV = 0 bps`). Shift 1 bailed out early via Rung 1 Wald SPRT on an over-conservative `0.95` threshold (`8/12` canary pairs, `$0.10`, rolled back cleanly). Shift 2 fit `slack.triage.silence_bias: 0.78 -> 0.65` via native `ReAnchor` (`reanchor_coord_cv.v1`) 5-fold SHA-256 group-CV on `Dev` probabilities at **`$0.00` LLM token cost**, promoting Champion `#1` (`5,833 -> 10,000 bps`, `rescues = 6, regressions = 0`, `p = 0.015625`, 95% CI `[+2,143, +7,143] bps`, all 6 DSE invariants `ok`) while passing `evals/company-agent-bench/run.sh gate` (`Suite A` `67.1%` vs `50.6%`, `Suite B` Colleague LoRA Elo `1093.0`).
- **Reproduce & Verify:** `node scripts/run-rsi-dogfood-wave2.ts --dry-run` and `pnpm --dir apps/web exec vitest run src/tests/RsiDogfoodRun1.test.ts`.

---

## 7. Dogfood Run #2 — Live One Router Calibration, UI Bloat Pass 2 & Docs Sync (`#14620`)

Exercising the full launched control surface (`oa-pro rsi`, deterministic `/rsi`, MCP `rsi_*`, SQLite restart-safe `StoredRsiLoopRecord.autonomousMutatorSpec`, and `openagents.dogfood.docs_preflight_and_sync`), Dogfood Run #2 persisted wire-verified receipts in [`baselines/dogfood-run2-receipt.json`](baselines/dogfood-run2-receipt.json) (`openagents.rsi.dogfood-receipt.v1`) and [`baselines/cloud-router-reanchor-policy.json`](baselines/cloud-router-reanchor-policy.json) (`$1.89` total Cloud USD Credit spend across both loops):

- **`rsi:cloud-router-reanchor` (`D2` One Router Calibration & Disambiguation, `T6_custom_scorer`, `$1.23 / $10.00` monthly cap):** Calibrated via `oa-pro rsi calibrate --real-scorer` across `64` Episode 289 turns (`29 Dev / 19 Confirm / 16 Vault` spanning all `8` capability routes: `knowledge_rag`, `coder_repos`, `pro_projects`, `company_operator`, `eval_authoring`, `rsi_service`, `registered_plugin`, `missing_capability`; `CV = 0 bps`, `403` `Confirm` verified). Shift 1 caught and rolled back an overly broad `sure_prob = 0.25` threshold via Rung 1 Wald SPRT (`$0.14`, dead-end distilled into `lessons.md`). After tearing down and rebooting the server on the same SQLite database (`0` in-memory target registration), Shift 2 (`oa-pro rsi run-shift`) fit `router.capability.sure_prob: 0.50 -> 0.685` via 5-fold SHA-256 group-CV `ReAnchor` at **`$0.00` LLM token cost** alongside Episode 289 boundary disambiguation (`packages/shared/src/test-time-capabilities.ts`), promoting Champion `#1` on blind `Confirm` paired `ABBA` (**`6,667 -> 10,000 bps`**, `rescues = 7, regressions = 0`, one-sided McNemar **`p = 0.0078125`**, 95% CI **`[+1,579, +5,789] bps`**, all 6 DSE Acceptance Invariants `ok`).
- **`rsi:ui-wordiness-pass2` (`D8` Second-Pass Autonomous UI Copy Compaction, `T1_repo_performance`, `$0.66 / $10.00` monthly cap):** Stratified `23` remaining wordy surfaces (`10 Dev / 7 Confirm / 6 Vault` across `apps/desktop/src/main/**`, `apps/web/src/server/AgentReadyData.ts`, `packages/ui/src/**`, `apps/web/src/client/**`, and `apps/gamebuilder/**`). Shift 1 caught and rolled back a `swarm-pyramid-stats` test-anchor regression at Rung 0 (`$0.03`). Shift 2 promoted generalizable microcopy compaction (**`2,010 -> 557 bps`**, `rescues = 7, regressions = 0`, **`p = 0.0078125`**, all 6 DSE invariants `ok`), driving repository UI bloat words from **`83 -> 14` (`-92.3%` cumulative drop from the original `183`!)**, multi-sentence walls **`14 -> 3` (`0` across Web, UI-Kit, Desktop & Docs)**, filler hits **`14 -> 3`**, and wordiness score **`605 -> 349`**.
- **`rsi:docs-onboarding-sync` (`D4` Docs, Books & `/agents/rsi.md` Sync):** Verified `openagents.dogfood.docs_preflight_and_sync` (`auto_propose_patch` on watched drift -> `noop_zero_tokens` with `0` LLM calls when clean), synced 7 drifted crypto listings in `docs/books/bitcoin/` so `./scripts/check-books.sh --check` exits `0`, and synced `/agents/rsi.md` + `GET /AGENTS.md` (`76 <= 250` lines) across `/rsi`, `oa-pro rsi`, MCP `rsi_*`, and `@openagentsinc/workspace-sdk`.
- **Reproduce & Verify:** `node scripts/run-rsi-dogfood-run2.ts --dry-run` and `pnpm --dir apps/web exec vitest run src/tests/RsiDogfoodRun2.test.ts`.
