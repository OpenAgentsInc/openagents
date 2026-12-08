# OpenAgents RSI-as-a-Service — Master Architecture & Implementation Specification

- **Date:** 2026-12-08
- **Status:** Canonical Engineering Specification (`Phases R0–R5`)
- **Baseline:** `origin/main` @ `815501d40c`
- **Scope:** `docs/rsi`, `docs/pro`, `packages/shared`, `packages/ui`, `packages/agent`, `apps/web/src/server`, `apps/web/confect`, `apps/desktop`, `apps/ios`, `apps/android`, `apps/cli`, `runtime/cloud`, `runtime/gbench`, `runtime/pay`, `evals/*`, `vendor/psionic`, `protocols/proto`
- **Companion Documents:**
  - [`README.md`](README.md) (*Executive Overview & Index*)
  - [`ONBOARDING_AND_BENCHMARKS_GUIDE.md`](ONBOARDING_AND_BENCHMARKS_GUIDE.md) (*5-Minute Guided Onboarding & Turnkey Benchmark Templates*)
  - [`DOGFOODING_CATALOG.md`](DOGFOODING_CATALOG.md) (*OpenAgents 10-Loop Internal RSI Dogfooding Catalog*)
  - [`../pro/README.md`](../pro/README.md) & [`../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md`](../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md) (*OpenAgents Pro Primitives & Company-Aligned Operators*)
  - [`../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) (*5-Rung Statistical Hillclimbing & Ch 247 Firewall*)
  - [`../research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`](../research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md) (*Behavioral Surgery `behavioral-surgery-v1` & Gates 1–6*)
  - [`../audits/2026-12-08-ui-simplification-audit.md`](../audits/2026-12-08-ui-simplification-audit.md) (*4-Primitive Chat-Centric UI Architecture*)

> **Honesty & verification discipline (`AGENTS.md`):** Every section below explicitly distinguishes **what is already shipped and verified on `origin/main` today** from **what is in active open issues (`#14548`–`#14586`)** and **what Phases `R0–R5` assemble to ship self-serve RSI-as-a-Service**. No RSI loop claims improvement without calibrated `Null = 0.0` / `Oracle = 1.0` verifiers, physically isolated `Confirm` holdouts, `#authority` policies mutated to `0` surviving mutants, and real end-to-end verification. OpenAgents v1.0 UI displays **USD credits only** (zero sats, Bitcoin, Lightning, or Wallet UI surfaces).

---

## Table of Contents

1. [Executive Summary & Architectural Thesis](#1-executive-summary--architectural-thesis)
2. [End-to-End System Architecture (Extending OpenAgents Pro)](#2-end-to-end-system-architecture-extending-openagents-pro)
3. [What Customers Can Self-Improve: 6 Target Archetypes & 6-Lever Escalation Ladder](#3-what-customers-can-self-improve-6-target-archetypes--6-lever-escalation-ladder)
4. [Scientific Hillclimbing Engine: Non-Colluding Principals, Sealed Holdouts & 5-Rung Funnel](#4-scientific-hillclimbing-engine-non-colluding-principals-sealed-holdouts--5-rung-funnel)
5. [Dirt-Simple Onboarding & 4-Primitive Chat-Centric Product Experience](#5-dirt-simple-onboarding--4-primitive-chat-centric-product-experience)
6. [Cloud USD Credits Economics, `#authority` 4-Tripwire Spend Safety & Hybrid Compute](#6-cloud-usd-credits-economics-authority-4-tripwire-spend-safety--hybrid-compute)
7. [Canonical Schemas, Action Bus (`openagents.rsi.*`), Confect Tables & `#authority` Policy](#7-canonical-schemas-action-bus-openagentsrsi-confect-tables--authority-policy)
8. [Effect v4.2.0 Best-Practices Implementation Architecture (`effect@4.2.0`)](#8-effect-v420-best-practices-implementation-architecture-effect420)
9. [Security, Confidential Inference (`RFC-001` / `RFC-002`), Anti-Goodharting & Threat Model](#9-security-confidential-inference-rfc-001--rfc-002-anti-goodharting--threat-model)
10. [Phased Execution Roadmap (`Phases R0 -> R5`) & End-to-End Acceptance Matrix](#10-phased-execution-roadmap-phases-r0---r5--end-to-end-acceptance-matrix)

---

## 1. Executive Summary & Architectural Thesis

### 1.1 Why Recursive Self-Improvement Has Not Been a Public Cloud Service Until Now

Every engineering team, AI startup, and enterprise wants systems that **get measurably better overnight while humans sleep**: faster code, higher benchmark pass rates, sharper support resolution, cleaner docs, more reliable browser automations, and better-aligned internal operators. Yet every attempt to run naive "self-improving agent loops" in the wild hits five structural walls:

1. **The Cold-Start Benchmark Wall:** Most users have a repository, historical PRs, support threads, or a business KPI—not a clean, deterministic, containerized evaluation harness. If onboarding requires writing 2,000 lines of pytest/Docker glue upfront, 99% of users bounce before Turn 1.
2. **Goodharting & Holdout Contamination:** When the same agent principal can read the evaluation suite, inspect test assertions, and edit the codebase, it inevitably optimizes for benchmark artifacts (hardcoding edge cases, relaxing linters, or leaking future timestamps) rather than true out-of-distribution capability.
3. **Uncontrolled Multi-Variable Noise:** Bundling five prompt, tool, and code edits into a single `k = 1` trial on a noisy VM produces pure random-walk drift, regressing previously passing behaviors while masking which edit actually helped.
4. **Prompt-Only Ceilings:** SaaS "prompt optimizers" (`DSPy`-style wrapper services) can only rearrange system-prompt strings. Real compounding gains require climbing a **full-stack ladder**: prompts -> reusable skills/tools -> repository code & exact verifiers -> sovereign post-trained model weights (`LoRA`).
5. **Runaway Compute Bills & Unsafe Self-Edits:** Autonomous 24/7 loops without deterministic `#authority` spend circuit breakers, single-leader lease fencing, and unprivileged two-hop merge refineries can drain an API card overnight or push broken commits straight to `main`.

### 1.2 The OpenAgents Breakthrough: All Ten Substrate Pillars Are Now Live

Across the last 48 hours of commits on `origin/main` (`#14467`–`#14566`), OpenAgents shipped the exact programmable cloud, governance, verification, post-training, and billing primitives needed to solve all five walls simultaneously:

- **Self-Driving Execution & Scheduling:** `SubstrateSchedulerDaemon` (`#14557`) with SQLite WAL `BEGIN IMMEDIATE` single-leader leases and fencing epochs, `AutonomousSubstrateService` durable workflows & pub/sub events, elastic `WorkspaceMachineService` VMs (`#14494`), serverless `WorkspaceFunctionService` scorers, isolated `WorkspaceDatabaseService` SQL ledgers, and deterministic `WorkspaceBrowserService` replay recipes (`#14533`).
- **Cryptographic & Policy Holdout Isolation:** `WorkloadGovernanceService` (`openagents.policy.grant_protected`, `create_forbid`, `probe_boundaries`, and `1..300s` run-scoped workload credentials) physically blocks Proposer agents from reading `Confirm` or `Vault` evaluation assets, while **Two-Hop Release Refinery** (`#14498`) keeps git push credentials off verification VMs and enforces `reviewer != author`.
- **Battle-Tested Scientific Promotion Laws:** `#authority` `runtime/gbench/policy.coax` (scaffold lock, Wilson CIs, repeatability CV & cost caps), `TERMINAL_BENCH_HILLCLIMBING_SPEC.md` (ABBA paired interleaving, exact McNemar, 10,000-iteration cluster bootstrap, SPRT early futility bailout, `first_bad_seq` forensic autopsies), and `evals/company-agent-bench/` (`#14566` temporal cutoff + `SimpleChronologicalSearchHarness` regression floor).
- **Zero-Collateral Sovereign Weight Surgery:** `openagents.surgery.v1alpha1` / `behavioral-surgery-v1` (`#14548`) + Psionic `Zero-SFT Bounded-IPO / Opera-1 GRPO + 85% Benign Null-Space Projection` (`psionic#1212`, `#14567`), producing `30–100 MiB` CMEK-encrypted attention-only LoRAs hot-loaded via `--lora` at full `fast_moe_ok == 1` speed after passing **Gates 1–7**.
- **Exact USD-Micro Credit Conservation & 4-Tripwire Cutoffs:** `CreditLedgerService` (`#14229`) paired with `#authority` `runtime/cloud/workflow-cutoff-policy.coax` (`#14469`), enforcing tag-scoped USD caps (`openagents.billing.record_tag_usage`), `70%` warning / `85%` automatic cadence conservation (`conserve_double`), `100%` hard cutoffs, and reactive `billing.credit_topped_up` auto-resume.

**Thesis:** By composing these shipped primitives under one clean **`openagents.rsi.*`** contract and presenting them through OpenAgents' **4-Primitive Chat-Centric UI** (`#14578`), **Recursive Self-Improvement becomes an effortless extension of OpenAgents Pro**—dogfooded 24/7 by OpenAgents on our own stack and available to every person or organization drawing against their Cloud USD Credits balance.

---

## 2. End-to-End System Architecture (Extending OpenAgents Pro)

OpenAgents RSI does **not** introduce a parallel platform. An **RSI Loop (`rsi_<ulid>`)** is a first-class declarative resource scoped to a `Project` (`prj_`) and grouped across all underlying machines, functions, databases, workflows, schedules, skills, and billing ledgers via a canonical Substrate system tag: **`rsi:<loop-slug>`** (`openagents.tag.assign`).

```mermaid
flowchart TB
    subgraph Onboarding["1. Onboarding & Steering Surfaces (4-Primitive UI / CLI / SDK)"]
        ChatUI["Center Stream Chat + 3 Inline Cards<br/>(1. Connector Grant · 2. Calibration Receipt · 3. USD Budget Cap)"]
        InfoRail["Right ChatInfoSidebar<br/>(Champion Score · Active Rung · Tag USD Spend · Promoted PRs/LoRAs)"]
        Headless["openagents CLI · Generated TS/Py SDK (#14529/#14561) · Slack @OpenAgents"]
    end

    subgraph Control["2. RSI Orchestration Layer (apps/web/src/server/RsiLoopService.ts)"]
        Synth["BenchmarkSynthesizer<br/>(Repo/PR/ATIF/Ticket Miner + Day-Zero Null=0 / Oracle=1 Calibrator)"]
        Coord["RsiShiftCoordinator<br/>(SubstrateSchedulerDaemon RRULE + Single-Leader Fencing Epoch)"]
        LedgerDB["Per-Loop Workspace SQL Ledger (openagents.database.*)<br/>(claims · trials · discordant_pairs · lessons · pareto_frontier)"]
    end

    subgraph Principals["3. Four Non-Colluding Workload Principals (WorkloadGovernanceService)"]
        Explorer["P1: Autopsist / Explorer<br/>(Reads Dev ATIF-v1.8 traces; pinpoints first_bad_seq & F1–F10)"]
        Proposer["P2: Proposer / Builder<br/>(Edits target in isolated Machine/Worktree; FORBIDDEN from Confirm/Vault)"]
        Judge["P3: Blind Judge<br/>(Holds protected grant on Confirm/Vault; returns aggregate stats ONLY)"]
        Refinery["P4: Two-Hop Release Refinery (#14498)<br/>(Hop-1 RO Verify -> Cross-Family Review -> Hop-2 Merge/Publish)"]
    end

    subgraph Escalation["4. Full-Stack Self-Improvement Levers (L-A -> L-F)"]
        LA["L-A: Prompts, AGENTS.md & Scoped Memory Predicates"]
        LB["L-B: Reusable Skills (skill.put_bundle), Browser Recipes & Serverless Tools"]
        LC["L-C: Repo Code, Algorithms, Harnesses & UI Simplification"]
        LD["L-D: Operator Policies, Triage Thresholds & Colleague Rubric"]
        LE["L-E: Deterministic Class-E / #authority Coax Exact Modules"]
        LF["L-F: Sovereign 30–100 MiB Psionic Attention LoRAs (Gates 1–7)"]
    end

    subgraph Safety["5. #authority Safety, Billing & Confidential Execution"]
        RsiPol["runtime/cloud/rsi-loop-policy.coax (#authority, 0 mutants)<br/>(Calibration + Split Firewall + SPRT + Promotion + Δgen Freeze)"]
        CutPol["workflow-cutoff-policy.coax + CreditLedgerService<br/>(USD-Micros Conservation · 70% Warn · 85% Conserve · 4-Tripwire Halt)"]
        ConfExec["Execution Targets: Cloud Sandboxes · OACI v1 Tier 1–4 Pylons · $0.00 Enrolled Hosts"]
    end

    ChatUI --> Synth
    Headless --> Synth
    Synth --> Coord
    Coord --> RsiPol
    RsiPol --> CutPol
    CutPol --> Explorer
    Explorer --> LedgerDB
    LedgerDB --> Proposer
    Proposer --> Escalation
    Escalation --> Judge
    Judge --> RsiPol
    RsiPol --> Refinery
    Refinery --> InfoRail
    Refinery --> ChatUI
    Proposer --> ConfExec
    Judge --> ConfExec
```

### 2.1 Mapping Every RSI Capability to Shipped Pro & Substrate Primitives

| RSI Requirement | Shipped OpenAgents Primitive Used (Zero Re-Invention) |
| :--- | :--- |
| **Account, Team & Project Scoping** | WorkOS / Nostr auth (`Auth.ts`), `teams`, `projects` (`prj_`), hierarchical `Scope` (`session -> project -> user -> team`) |
| **Grouping All Loop Resources & Spend** | Cross-resource system tags (`openagents.tag.assign` with `rsi:<slug>`) + tag-scoped USD metering (`openagents.billing.summarize_tag_usage`) |
| **24/7 Autonomous Shift Ticking** | `SubstrateSchedulerDaemon` (`#14557`) + `openagents.schedule.create` (`RRULE`) + `openagents.workflow.*` durable DAGs with zero-compute `wait` |
| **Physical Holdout Protection (`Confirm` & `Vault`)** | `WorkloadGovernanceService` `openagents.policy.grant_protected` + `openagents.policy.create_forbid` + hourly `openagents.policy.probe_boundaries` (`403` verification) |
| **Isolated Candidate Coding & Execution** | `WorkspaceMachineService` (`openagents.machine.{create,exec,apply_patch,snapshot,stop}`) + enrolled `DesktopHostHub` (`openagents-host`) |
| **Fast Deterministic Custom Scorers** | `WorkspaceFunctionService` (`openagents.function.{create,build,deploy,invoke}`) + `GoalVerifier` Stage A (real OS exit code/stdout oracle) & Stage B (fresh read-only judge) |
| **Web / SaaS App Workflow Hillclimbing** | `WorkspaceBrowserService` (`openagents.browser.{acquire_lease,batch,record_recipe,replay_recipe}`) + `apps/web/eval:ade` |
| **Structured Experiment & Lesson Memory** | `WorkspaceDatabaseService` (`openagents.database.{create,migrate,query,execute}`) for trial matrices + `/workspace/rsi/<slug>/lessons.md` lease-fenced via `openagents.file.acquire_lease` + indexed in `openagents.kb.search` |
| **Zero-Secret Repo & API Access Inside Sandboxes** | `openagents.egress_policy.upsert` (`OA_PROXY_INJECTED_PLACEHOLDER`) + sealed remote MCP proxy (`openagents.connection.mcp.call_tool`, `#14528`) |
| **Safe Code Landing & Rollback** | `DogfoodSystemsService` Two-Hop Release Refinery (`openagents.dogfood.refinery_{submit,verify_hop,review,merge_hop}`) + 24-bin post-deploy span histograms (`openagents.telemetry.query_aggregate`) |
| **Human Checkpoints, Questions & Budget Approvals** | Pro `Interaction` (`ixn_`: `question | action_approval | disclosure_signoff`) delivered inline in Chat, Slack (`@OpenAgents`), Email digest, or Mobile push |
| **Live Scorecards & Shareable Leaderboards** | Inline `MCP App` (`io.modelcontextprotocol/ui`) in Chat + optional `<slug>-<team>.openagents.site/rsi` via `openagents.website.*` (`lint_public_payload` leak-gated) |
| **Sovereign Weight Improvement** | `openagents.surgery.v1alpha1` (`behavioral-surgery-v1` `#14548`) + Psionic TPU/GPU `Bounded-IPO` / `Opera-1 GRPO` + `--lora` SHA-256 verified hot-swap |

---

## 3. What Customers Can Self-Improve: 6 Target Archetypes & 6-Lever Escalation Ladder

A core product differentiator of OpenAgents RSI is that **customers define *what* outcome they want improved, not which low-level ML trick to try**. The RSI Coordinator climbs a **6-Lever Escalation Ladder**, starting with the cheapest, fastest, fully reversible levers (`$0.01–$0.50` per experiment) and escalating to deeper code or weight surgery only when shallower levers plateau on `Dev` or when failure autopsies (`F1–F10`) demand it.

### 3.1 The 6-Lever Escalation Ladder (`L-A` -> `L-F`)

| Lever | Artifact Mutated | Typical Cost / Experiment | Reversibility & Promotion Mechanism | When the RSI Coordinator Selects It |
| :--- | :--- | ---: | :--- | :--- |
| **`L-A` — Context, Prompts & Memory Predicates** | `AGENTS.md`, `SOUL.md`, role instructions, `MemoryApplicabilityPredicate` (`audience`, `surface`, `taskKind`), step-0 context selection | `$0.02 – $0.25` | Atomic `/workspace` file revision (`openagents.file.versions`) or `memoryStoreVersions` | Day-1 quick wins; fixing `F1_PREMISE_DRIFT`, over-generalized instructions, or retrieval precision |
| **`L-B` — Skills, Browser Recipes & Serverless Tools** | `.agents/skills/*/SKILL.md` (`openagents.skill.put_bundle`), deterministic `openagents.browser` recipes, typed `openagents.function.*` helper tools | `$0.10 – $1.00` | Versioned `skillv_` / `function` immutable contract + `TestTimeCapabilityService` `NIP-EVAL` gate | Recurring multi-step domain workflows (`F9_DOMAIN_TOOLCHAIN_GAP`), flaky UI selectors, slow repeated CLI/API choreography |
| **`L-C` — Repository Code, Algorithms & Harnesses** | Source files in target git repo (parsers, kernels, SQL queries, caching, retry logic, UI components, agent harness plugins) | `$0.25 – $3.00` | Git branch + **Two-Hop Release Refinery** PR (`--disable-plugin` ablation + full repo CI) | Algorithmic latency/throughput targets, codebase bug/test pass rate, bundle/LOC reduction, tool-execution reliability (`F4`, `F5`, `F6`) |
| **`L-D` — Operator Policies & Colleague Judgment** | `OperatorRoleSpec`, ambient triage thresholds, silence backoff, routing workflows (`openagents.workflow.*`), draft templates | `$0.15 – $1.50` | Revisioned `OperatorRoleSpec` / `workflow` activation gated on `Company Agent Bench` | Reducing noisy channel interjections, improving stakeholder routing, raising colleague Elo & support resolution accuracy |
| **`L-E` — Exact Deterministic Cores (`Class-E` / `#authority`)** | Pure Coax `#authority` policies (`0` surviving mutants), `exec-vm-v1` compiled weight cores, JSON Schema / AST validators | `$0.50 – $4.00` | `coax test` + `coax mutate --changed == 0 survivors` + bit-exact `Ch 234` replay | Eliminating neural arithmetic, offset, billing, permission, or config-syntax hallucinations (`F2_BLIND_MUTATION`, `F3_EXACT_CALC_CFG`) |
| **`L-F` — Sovereign Post-Training & Surgical LoRAs** | Customer-owned `30–100 MiB` rank-8 to rank-32 attention-only PEFT LoRA (`behavioral-surgery-v1` / `Opera-1` Zero-SFT GRPO + 85% Benign Null-Space) | `$5.00 – $45.00` | `quarantine-gate.coax` **Gates 1–7** + CMEK-encrypted artifact pinned by `(base_model_sha256, adapter_sha256)` | When `L-A..L-E` plateau after $\ge K$ shifts, or when internalizing implicit org judgment, tone, refusal calibration, or `$0.00` local `Agent Q` routing (`L4`) |

### 3.2 Six Turnkey Customer Target Archetypes

1. **Software Repositories, Compilers & Performance Benchmarks (`targetKind: "codebase"`):**
   - *Examples:* "Cut p95 API latency on our checkout service by 40% without breaking our 1,400 integration tests," "Raise our parser conformance suite from 82% to 99%," "Shrink client JS bundle size while keeping visual Playwright diffs at 0."
2. **Coding & Terminal Agent Harnesses (`targetKind: "coding_agent"`):**
   - *Examples:* Internal SWE/DevOps agents evaluated on Harbor/Docker tasks mined from the organization's own historical merged PRs or `ATIF-v1.8` transcripts (`evals/session-history/`).
3. **Customer Support, Sales & Ops Playbooks (`targetKind: "support_ops"`):**
   - *Examples:* Autonomous ticket/Slack/email resolution (`#14532` pattern)—optimizing verified resolution rate, time-to-first-accurate-answer, escalation precision (`>= 80%` confidence floor), and self-distilling `/workspace/docs/SUPPORT_PLAYBOOK.md`.
4. **Company-Aligned Slack & Email Operators (`targetKind: "company_operator"`):**
   - *Examples:* Hiring a Product, Infra, Finance, or CS Operator (`docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md`) and continuously hillclimbing its retrieval accuracy and Colleague Elo on `evals/company-agent-bench/`, culminating in a private sovereign `Opera-1` LoRA.
5. **Authenticated Web & Browser Automations (`targetKind: "browser_workflow"`):**
   - *Examples:* Back-office ERP, procurement, QA, or data-extraction workflows executed via `WorkspaceBrowserService`, optimizing end-to-end completion rate, selector resilience, and USD/step cost via recorded replay recipes.
6. **Sovereign Open-Model Alignment & Domain Specialization (`targetKind: "model_surgery"`):**
   - *Examples:* Commissioning a domain-specific or refusal-calibrated `Qwen4` / `Inkling 2` adapter via `behavioral-surgery-v1` (`#14548`)—verified against `ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, and the customer's custom domain benchmark, ready to run locally on OpenAgents Desktop or privately on Tier 2–4 Confidential Pylons.

---

## 4. Scientific Hillclimbing Engine: Non-Colluding Principals, Sealed Holdouts & 5-Rung Funnel

To guarantee that customer cloud credits buy **real, transferable improvements** rather than overfitted mirages, OpenAgents RSI codifies the Four Laws of Frontier-Lab Hillclimbing ([`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) §1.2) directly into Substrate runtime boundaries.

### 4.1 Four Non-Colluding Workload Principals (`WorkloadGovernanceService`)

When `openagents.rsi.create_loop` initializes a loop `rsi_<id>`, it provisions four distinct `service_account` workload principals with strictly separated capabilities:

| Principal | Allowed Reads | Allowed Writes / Actions | Hard `forbid` Boundaries (`openagents.policy.create_forbid`) |
| :--- | :--- | :--- | :--- |
| **`rsi:<slug>:explorer`** *(Autopsist)* | Target repo/artifacts, `Dev` split prompts & post-run `ATIF-v1.8` trajectories, `experiment_ledger`, `lessons.md` | Writes structured `first_bad_seq` failure autopsies (`F1–F10`) & ranked causal hypotheses to SQL `rsi_hypotheses` | **`403 FORBIDDEN`** on `protected` `Confirm` & `Vault` folders, scorer source, git push, and live production deployments |
| **`rsi:<slug>:proposer`** *(Builder)* | Same as `explorer` + claimed hypothesis | Mutates candidate branch/skill/config inside ephemeral `openagents.machine` (`0` push secrets); runs Rung 0–2 `Dev` checks; submits candidate digest to `Judge` | **`403 FORBIDDEN`** on `Confirm` & `Vault` splits, `forbiddenPathGlobs` (verifiers, split manifests, `#authority` gates, billing caps), and direct `main` merge |
| **`rsi:<slug>:judge`** *(Blind Evaluator)* | Holds explicit `openagents.policy.grant_protected` read grant on `Confirm` (and `Vault` on milestone cuts) + pinned `scorer_sha256` | Spawns clean `verifier.environment_mode = "separate"` containers (`ABBA` schedule); writes **aggregate scorecard & discordant counts only** (`n_01`, `n_10`, CI, p-value) to SQL | **`403 FORBIDDEN`** from writing raw `Confirm`/`Vault` prompts, container files, or reasoning traces into any table/folder readable by `explorer` or `proposer` (*Judge Channel-Break*) |
| **`rsi:<slug>:refinery`** *(Promoter & Archivist)* | Candidate diff, Hop-1 verification receipt, `Judge` aggregate verdict, `#authority` `rsi-loop-policy` decision | Invokes cross-family cold code/diff review (`reviewer != author`), merges/activates promoted Champion, updates `lessons.md`, or rolls back & records negative receipt | **`403 FORBIDDEN`** from merging if `admitRsiPromotion(...) != "promote"` or if any cutoff tripwire is active |

> [!IMPORTANT]
> **Continuous Boundary Verification:** Every active RSI loop schedules an hourly `openagents.policy.probe_boundaries` check asserting that `proposer` and `explorer` tokens receive deterministic HTTP `403` when attempting to `stat`, `read`, or `kb.search` any resource tagged `rsi:<slug>:holdout`. Any unexpected `200` halts the loop immediately (`cutoff_security_boundary`).

### 4.2 Day-Zero Benchmark Calibration (`Null = 0.0`, `Oracle = 1.0`, Repeatability `CV`)

Before `SubstrateSchedulerDaemon` runs a single hillclimb iteration, `openagents.rsi.calibrate` executes three mandatory sanity gates (`runtime/gbench/policy.coax` + `TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §3.1):

1. **Null / No-Op Probe (`score_null`):** Evaluates an empty/untouched or null candidate against the verifier. For task-completion benchmarks, `score_null` must equal `0` bps (refuses vacuous `exit 0` test scripts!). For continuous optimization benchmarks (e.g., latency/throughput on an existing working service), records the exact baseline anchor $S_0$ and verifies that intentionally breaking an assertion yields `failed == true`.
2. **Oracle / Baseline Health Probe (`score_oracle`):** Runs the reference solution (if provided) or Champion baseline across $k = 3$ cold trials to verify `0` harness errors (`GB_STATUS_INFRA == 0`), measure trial-to-trial coefficient of variation (`cand_cv_bps <= max_cv_bps`, e.g. `<= 500` bps / `5.0%`), and compute realistic USD-micro cost per trial.
3. **Stratified 3-Way Split Sealing (`Dev` / `Confirm` / `Vault`):**
   - For multi-case benchmarks ($N \ge 20$), deterministically stratifies cases by domain/difficulty into **`Dev` (~`45%`**, including a fast **`Canary`** subset of `8–12` cases), **`Confirm` (~`30%`**, sealed under `protected` grant for `Judge`), and **`Vault` (~`25%`**, sealed for milestone generalization audits).
   - For single-target continuous benchmarks (e.g., optimizing one kernel's throughput + correctness suite), partitions **input workload distributions & fuzz seeds** into `Dev` workloads, unseen `Confirm` workloads (preventing lookup-table cheating), and `Vault` stress workloads.

### 4.3 The Five-Rung Cost-Gated Promotion Funnel

```mermaid
flowchart TD
    C0["Claim Hypothesis (Single Causal Lever L-A..L-F)\nCheck lessons.md & falsifiedDeadEnds (Zero Duplicate Dead Ends)"] --> R0
    R0["Rung 0 — Deterministic Preflight (< 60s, ~$0.01)\nTypecheck / Build / coax mutate (0 survivors) / Lexical Contamination Scan / forbiddenPathGlobs"]
    R0 -->|"Pass"| R05["Rung 0.5 — Domain Fast Screen (< 3m, ~$0.05)\nL-F Weights: AgenticPPL + c2_bpb_full | L-A/D Memory: SimpleChronologicalSearch Floor | L-C Code: Unit Smoke"]
    R0 -->|"Fail"| NEG["Append Negative Receipt to experiment_ledger\nDistill Dead End into /workspace/rsi/<slug>/lessons.md"]
    R05 -->|"Pass"| R1["Rung 1 — Canary Split + SPRT Early Bailout (~5–10m)\nPaired Champion <-> Candidate on 8–12 Canary Cases\nAbort immediately if regressions - rescues >= 3"]
    R05 -->|"Fail"| NEG
    R1 -->|"Net >= 0 Wins OR >= 15% Cost/Latency Drop at Parity"| R2["Rung 2 — Full Dev Split + Leave-One-Out Ablation\nBeats Champion on Dev Objective L(pi) & Component Earns Its Keep"]
    R1 -->|"Futility / Regression"| NEG
    R2 -->|"Pass"| R3["Rung 3 — Blind Judge on Sealed Confirm Split (k >= 3 Paired ABBA)\nExact McNemar + 10,000-Iter Cluster Bootstrap + Non-Regression & Parity Gates 1–7"]
    R2 -->|"Fail"| NEG
    R3 -->|"All Gates Green"| HOP["Two-Hop Release Refinery (#14498)\nCross-Family Diff Review -> Merge/Activate New Champion -> Emit Chat Receipt"]
    R3 -->|"Quarantined"| NEG
    HOP -.->|"Every M Promotions / Milestone"| R4["Rung 4 — Sealed Vault Audit\nMeasure Generalization Gap Δgen = ΔDev - ΔConfirm/Vault\nFreeze Dev & De-Overfit if Δgen > +10.0 pp"]
```

### 4.4 Unified Objective Function $\mathcal{L}(\pi)$ & Promotion Criteria

Customers choose a primary metric direction (`maximize` pass rate / Elo / throughput, or `minimize` latency / error rate / cost) subject to hard non-regression floors:

1. **Expected-Total-Cost Objective:**
   $$
   \mathcal{L}(\pi) = w_{\text{cost}} \cdot C_{\text{run\_usd}}(\pi) + w_{\text{lat}} \cdot T_{\text{p95}}(\pi) + \bigl(1 - S_{\text{norm}}(\pi)\bigr) \cdot C_{\text{miss}}
   $$
2. **Paired Promotion Gate on `Confirm` (`runtime/cloud/rsi-loop-policy.coax` composing `gbench/policy.coax` + `Ch 274`):**
   - **Zero Golden/Anchor Regressions:** `golden_regressed == false` and `cand_harness_errors == 0`.
   - **Capability Win:** $\Delta S_{\text{Confirm}} > 2\hat{\sigma}_{\text{cluster}}$ (or discordant rescues minus regressions $n_{01} - n_{10} \ge 3$ with $n_{10} \le 1$ and exact one-sided McNemar $p \le 0.05$), **OR**
   - **Pareto Efficiency Win:** Strictly non-regressing score ($n_{01} \ge n_{10}, n_{10} = 0$) with $\ge 15\%$ statistically significant reduction in latency, turns, or inference cost.
   - **Lever-Specific Side-Effect Gates:**
     - If `lever == "L-A"` / `"L-D"` touches memory/RAG: must equal or beat `SimpleChronologicalSearchHarness` (`evals/company-agent-bench/`).
     - If `lever == "L-E"` touches `#authority` Coax: `0` surviving mutants (`coax mutate --changed origin/main`).
     - If `lever == "L-F"` produces a LoRA adapter: must pass **Gates 1–6** (`ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `MTP >= 0.72`, `KL <= 0.10`, `WordLoopWatch == 0`) plus **Gate 7** (surface-equalized win-rate check blocking style-hacking).

---

## 5. Dirt-Simple Onboarding & 4-Primitive Chat-Centric Product Experience

Aligned strictly with [`docs/audits/2026-12-08-ui-simplification-audit.md`](../audits/2026-12-08-ui-simplification-audit.md) (`#14578`), **OpenAgents RSI adds zero standalone pages, zero complex CRUD tables, and zero composer clutter**. Everything works across Web, Desktop, iOS, and Android inside the **four canonical UI primitives**:

### 5.1 Wireframe: Conversational Onboarding + Live `ChatInfoSidebar`

```text
┌──────────────────────┬───────────────────────────────────────────────┬──────────────────────────┐
│ + New chat       [⌕] │  [‹]  Improve Checkout API Latency       [ⓘ]  │  Chat Info               │
├──────────────────────┼───────────────────────────────────────────────┼──────────────────────────┤
│                      │  You                                          │  Project                 │
│ ▾ Acme Backend       │  Recursively improve p95 latency on           │  Acme Backend            │
│   ● Checkout RSI     │  acme/checkout-service while keeping all      │                          │
│   ○ Auth refactor    │  integration tests green. Spend up to $40.    │  RSI Loop · Active       │
│                      │                                               │  p95 Latency (Confirm)   │
│ Recent               │  Agent Q                                      │  142 ms → 89 ms (−37.3%) │
│   ○ Support Ops RSI  │  I inspected `acme/checkout-service` and      │  Baseline: 142 ms        │
│   ○ Q4 board notes   │  built a 3-split benchmark from `bench/load`  │  Promotions: 4 / 19 runs │
│                      │  + 612 integration tests (`Confirm` sealed).  │                          │
│                      │                                               │  Active Shift            │
│                      │  ┌─────────────────────────────────────────┐  │  ● Rung 3 Blind Judge    │
│                      │  │ RSI Calibration & Budget Confirmation   │  │    exp_020 (L-C: Batch  │
│                      │  │ Baseline p95: 142 ms · CV: 1.8% (PASS)  │  │    SQL preloader)        │
│                      │  │ Null/Mutation Check: Caught 3/3 (PASS)  │  │                          │
│                      │  │ Est. Rung 1–3 Cycle: ~$0.85             │  │  Cloud Credits (RSI Tag) │
│                      │  │ Cap: $40.00/mo · Reserve Floor: $5.00   │  │  ██████░░░░  $14.20/$40  │
│                      │  │                    [ Start RSI Loop ]   │  │                          │
│                      │  └─────────────────────────────────────────┘  │  Outputs & Changes       │
│                      │                                               │  • PR #418 (+31% merged) │
│                      │  ✓ Promoted exp_014 (−24% p95 via prepared    │  • PR #422 (+9% merged)  │
│                      │    statement cache, 0/612 test regressions,   │  • lessons.md (11 notes) │
│                      │    Confirm McNemar p = 0.004) → PR #418       │                          │
├──────────────────────┼───────────────────────────────────────────────┼──────────────────────────┤
│ ● Alex       $128.40 │  [ + ]  Steer goal, pause, or raise cap [🎤][↑]│                          │
└──────────────────────┴───────────────────────────────────────────────┴──────────────────────────┘
```

### 5.2 The Four-Step "Zero-to-RSI" User Journey (`<= 5 Minutes`)

1. **Sign In & Credit Balance Ready (`30s`):**
   - Sign in with GitHub, Google, or email on `openagents.com` or OpenAgents Desktop/iOS/Android. Eligible GitHub accounts claim instant starter USD credits (`CreditLedgerService.claimGitHubStarter`), or teams top up USD credits via Stripe (`$20`, `$100`, `$500`, auto-recharge optional).
2. **State the Goal in Plain English (`60s`):**
   - User opens a chat and states what they want improved—pointing to a GitHub repo, a local Desktop folder (`openagents-host`), a Slack channel, an uploaded `ATIF-v1.8` / support export (`8fb362927f`), or a URL.
3. **Guided Benchmark Synthesis & Day-Zero Calibration (`2–3m`):**
   - **Path A (User already has a benchmark/test suite):** The agent detects `package.json`, `Cargo.toml`, `pytest`, `evals/`, or Harbor `task.toml`, wraps the scorer in an isolated `verifier` function/image, seals `Confirm` & `Vault` under `protected` ACLs, and runs Day-Zero Calibration.
   - **Path B (User has NO benchmark yet):** The agent interviews the user with `1–2` crisp multiple-choice `Interaction` cards (*"Which outcome matters most: (1) Resolution accuracy on past tickets, (2) End-to-end p95 latency, (3) Colleague communication quality?"*), mines `50–300` historical cases from git commits, session transcripts, or support logs (scrubbing secrets fail-closed via `scanMemoryWriteForSecrets`), and calibrates the synthesized benchmark automatically.
4. **One-Click Inline Budget Approval & Quiet 24/7 Compounding (`15s`):**
   - User clicks **`[ Start RSI Loop ]`** on the inline Calibration & Budget Card.
   - Routine failed candidates and silent maintenance turns use `noReply` (`0` chat spam), logging cleanly into `lessons.md` and the Right `ChatInfoSidebar`. Only **verified Champion promotions**, **human PR/deployment sign-offs** (if configured as `draft_pr_only`), or **budget cap notifications** appear in the Center Stream.

---

## 6. Cloud USD Credits Economics, `#authority` 4-Tripwire Spend Safety & Hybrid Compute

### 6.1 Drawing Cleanly Against Cloud USD Credits (`CreditLedgerService`)

OpenAgents RSI uses **zero separate subscription tiers, seat minimums, or token packages**. Every RSI action draws directly from the user's or team's unified **Cloud USD Credits** balance (`accountBalances` / `teamCreditAccountId(teamId)` in `CreditLedgerService.ts`):

- **Exact Integer USD-Micro Conservation:** Every sandbox machine slice (`WorkspaceMachineService`), serverless verifier invocation (`WorkspaceFunctionService`), cloud model/judge turn (`computeInferenceCostMicros`), browser replay batch (`WorkspaceBrowserService`), and cloud TPU/GPU LoRA forge job (`behavioral-surgery-v1`) debits integer microdollars (`1 USD = 1_000_000` micros) in an ACID Convex `creditLedger` transaction **and** mirrors tag attribution via `openagents.billing.record_tag_usage({ tag: "rsi:<slug>", amount_usd_micros })`.
- **Auditable Partial & Cancelled Runs:** If SPRT early futility bailout aborts Rung 1 at task 6 of 12—saving the user 50% of Rung 1 compute—only actual consumed compute/tokens up to termination are billed, with an explicit `stopReason: "early_futility_bailout"` ledger trace (`runtime/pay/INVARIANTS.md`).
- **Marginal ROI Tracking (`costPerBasisPointMicros`):** Every promoted Champion records exact cumulative tag spend since the previous Champion, surfacing real **`$ spent per +1% gain`** in the Right `ChatInfoSidebar` so users see concrete economic return on their credits.

### 6.2 `#authority` 4-Tripwire Spend Safety (`workflow-cutoff-policy.coax` + `SubstrateSchedulerDaemon`)

Because RSI loops run unattended overnight and across weekends, OpenAgents enforces four independent, compiler-verified `#authority` tripwires (`packages/shared/src/autonomous-substrate.ts` + `SubstrateSchedulerDaemon.ts`) so **even an account with Stripe auto-recharge enabled can never suffer a runaway RSI bill**:

| Threshold / Tripwire | Trigger Condition (`evaluateFourTripwireCutoff`) | Deterministic System Behavior |
| :--- | :--- | :--- |
| **`70%` Soft Warning (`soft_tier_70_warn`)** | `tagPeriodSpendMicros >= 0.70 * tagMonthlyCapMicros` | Posts a single non-blocking status note in `ChatInfoSidebar` summarizing gains achieved so far vs. remaining tag budget. |
| **`85%` Conservation Mode (`soft_tier_85_conserve`)** | `tagPeriodSpendMicros >= 0.85 * tagMonthlyCapMicros` | `SubstrateSchedulerDaemon` switches to `conserve_double` (doubling tick intervals), disables expensive `L-F` weight-surgery escalations, and restricts Proposer to high-prior `L-A..L-C` hypotheses. |
| **Tripwire 1 — Tag Cap (`cutoff_tag_spend_cap`)** | `tagPeriodSpendMicros >= tagMonthlyCapMicros` | **Immediate hard pause** of all `rsi:<slug>` schedules, subscriptions, and candidate machines; emits inline `[ Raise Cap ]` card in chat. |
| **Tripwire 2 — Account Reserve Floor (`cutoff_balance_floor`)** | `balanceUsdMicros < minBalanceFloorMicros` *(default `$5.00`)* | **Immediate hard pause** of background RSI before touching the user's interactive chat credit reserve! |
| **Tripwire 3 — Credit Exhausted (`cutoff_credit_event`)** | `billing.credit_exhausted` event (`balanceUsdMicros <= 0`) | Halts all cloud work; **automatically resumes** when `openagents.billing.sync_credit_balance` observes `billing.credit_topped_up` above `lowFloorMicros`! |
| **Tripwire 4 — Infra Failure Breaker (`cutoff_failure_streak`)** | `consecutiveLaneFailures >= maxConsecutiveFailures` *(default `3`)* | Halts loop if Docker/build/scorer crashes 3 times in a row so broken infra never burns credits in a tight loop. |

### 6.3 Stretching Credits 10x–50x With Enrolled Hardware & `Earn Mode`

Customers choose per-loop where candidate turns execute (`executionMode`):
1. **`cloud_managed` (Default — Zero Local Hardware Needed):** 100% cloud VMs, Functions, and managed frontier/Psionic inference metered against Cloud USD Credits.
2. **`hybrid_enrolled_host` (`$0.00` Local Inference, Cloud Blind Judge):** Pair an office Mac Studio (`M4/M5 Max/Ultra`) or Linux RTX workstation via `openagents-host` (`DesktopHostHub`). Local `Agent Q` (`psionic-qwen4-serve`) executes 100% of `Explorer` and `Proposer` Rung 0–2 turns at **`$0.00` marginal token cost**, drawing Cloud USD Credits *only* for isolated Rung 3 `Confirm` cloud verifiers or occasional `L-F` TPU LoRA forging!
3. **`earn_offset` (`OpenAgents Earn Mode`, [`docs/xp/`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md)):** Users who enable `openagents earn on` (`Pirate`, `Pylon`, `Wizard`, `Rogue`, `Builder`) contribute idle bandwidth/GPU to the confidential mesh and earn Pro USD Credits directly into the same `CreditLedgerService` balance that funds their RSI loops.

---

## 7. Canonical Schemas, Action Bus (`openagents.rsi.*`), Confect Tables & `#authority` Policy

### 7.1 Shared Effect v4 Schemas (`packages/shared/src/rsi-service.ts`)

```ts
import { Schema } from "effect"

export const RsiTargetKind = Schema.Literals([
  "codebase",
  "coding_agent",
  "support_ops",
  "company_operator",
  "browser_workflow",
  "model_surgery",
  "custom"
])
export type RsiTargetKind = typeof RsiTargetKind.Type

export const RsiLeverKind = Schema.Literals([
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora"
])
export type RsiLeverKind = typeof RsiLeverKind.Type

export const RsiLoopStatus = Schema.Literals([
  "draft",
  "calibrating",
  "ready",
  "active",
  "conserving_85",
  "paused_user",
  "paused_cutoff",
  "frozen_overfit_audit",
  "archived"
])
export type RsiLoopStatus = typeof RsiLoopStatus.Type

export const RsiPromotionMode = Schema.Literals([
  "draft_pr_human_merge",     // Safe default for customer repos: opens verified PR
  "refinery_auto_merge",      // Two-Hop Release Refinery merges automatically when all gates pass
  "artifact_auto_activate"    // Auto-activates versioned skill, prompt, recipe, or --lora adapter
])

export const RsiConfidentialityTier = Schema.Literals([
  "standard_zdr",             // Tier 1: Zero-Data-Retention encrypted cloud / open Pylon
  "hardened_os",              // Tier 2: App Attest v3 / openagents-os-linux TPM2
  "measured_bare_metal",      // Tier 3: openagents-os-bare PCR 4/7 verified
  "confidential_silicon",     // Tier 4: SEV-SNP / TDX + NVIDIA CC TEE
  "local_enrolled_only"       // Zero cloud prompt egress; runs strictly on customer's openagents-host
])

export const RsiBenchmarkContract = Schema.Struct({
  benchmarkId: Schema.String,               // prefix: "rsib_"
  scaffoldId: Schema.String,                // gBench scaffold lock token (len 3..48)
  direction: Schema.Literals(["maximize", "minimize"]),
  unitLabel: Schema.String,                 // e.g., "Pass@1 (%)", "p95_ms", "Colleague Elo"
  casesSha256: Schema.String,               // 64-hex SHA-256 of split manifest
  scorerSha256: Schema.String,              // 64-hex SHA-256 of verifier container/function
  policySha256: Schema.String,              // 64-hex SHA-256 of promotion gate config
  devCaseCount: Schema.Number,
  canaryCaseCount: Schema.Number,
  confirmCaseCount: Schema.Number,          // stored under protected holdout grant
  vaultCaseCount: Schema.Number,            // stored under protected holdout grant
  confirmTrialsPerCase: Schema.Number,      // k >= 3 for stochastic benchmarks
  maxRepeatabilityCvBps: Schema.Number,     // e.g., 500 (5.00%)
  forbiddenPathGlobs: Schema.Array(Schema.String)
})

export const RsiBudgetPolicy = Schema.Struct({
  systemTag: Schema.String,                 // "rsi:<slug>"
  monthlyCapUsdMicros: Schema.Number,       // e.g., 40_000_000 ($40.00)
  minAccountFloorUsdMicros: Schema.Number,  // e.g., 5_000_000 ($5.00 reserve)
  maxExperimentUsdMicros: Schema.Number,    // per-candidate ceiling
  maxConsecutiveFailures: Schema.Number     // e.g., 3
})

export const RsiLoopSpec = Schema.Struct({
  loopId: Schema.String,                    // prefix: "rsi_"
  projectId: Schema.String,                 // prefix: "prj_"
  teamId: Schema.NullOr(Schema.String),
  ownerAccountId: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  goalStatement: Schema.String,
  targetKind: RsiTargetKind,
  allowedLevers: Schema.Array(RsiLeverKind),
  promotionMode: RsiPromotionMode,
  confidentialityTier: RsiConfidentialityTier,
  benchmark: RsiBenchmarkContract,
  budget: RsiBudgetPolicy,
  baselineScoreBps: Schema.NullOr(Schema.Number),
  championScoreBps: Schema.NullOr(Schema.Number),
  championArtifactRef: Schema.NullOr(Schema.String),
  status: RsiLoopStatus,
  revision: Schema.Number,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type RsiLoopSpec = typeof RsiLoopSpec.Type
```

### 7.2 Uniform Action Bus Endpoints (`openagents.rsi.*@v1`)

All RSI operations register on `ActionInvokeService` (`/api/v1/invoke`), automatically exposing identical contracts across HTTP, Streamable HTTP MCP (`ProgressiveGateway`), `openagents` CLI, and deterministic TS/Python SDK codegen (`#14529` / `#14561`):

| Action Name | Effect Tier | Idempotency | Description |
| :--- | :---: | :---: | :--- |
| `openagents.rsi.synthesize_benchmark` | `create` | `idempotency_key` | Mines repo tests/PRs, `ATIF-v1.8` sessions, or ticket exports into a 3-split `RsiBenchmarkContract` and seals `Confirm`/`Vault` behind `grant_protected`. |
| `openagents.rsi.create_loop` | `create` | `idempotency_key` | Creates `rsi_<id>`, assigns `rsi:<slug>` tags, provisions the 4 non-colluding principals + `forbid` rules, configures `openagents.guard.configure_cutoff`, and creates the SQL ledger. |
| `openagents.rsi.calibrate` | `write` | `idempotency_key` | Runs Day-Zero `Null`, `Oracle`/`Baseline`, and `k=3` repeatability `CV` probes; transitions loop `calibrating -> ready` (or returns actionable calibration diagnostics). |
| `openagents.rsi.start` / `pause` / `resume` | `write` | `idempotency_key` | Arms or pauses the `RRULE` shift schedule on `SubstrateSchedulerDaemon` (`expectedRevision` CAS-fenced). |
| `openagents.rsi.status` | `read` | `no_side_effects` | Returns `Baseline -> Champion` trajectory, active rung/experiment, tag USD spend vs. cap, recent promotions, and generalization gap $\Delta_{\text{gen}}$ for `ChatInfoSidebar`. |
| `openagents.rsi.claim_experiment` | `write` | `idempotency_key` | Checks `lessons.md` / `falsifiedDeadEnds` to block duplicate dead ends, reserves single-causal hypothesis `exp_<id>`, and boots an isolated candidate workspace. |
| `openagents.rsi.evaluate_rung` | `use` | `idempotency_key` | Executes Rung `0`, `0.5`, `1` (with SPRT bailout), `2` (with leave-one-out ablation), or `3` (`Judge`-only paired `ABBA` on `Confirm`). |
| `openagents.rsi.promote_or_rollback` | `write` | `idempotency_key` | Evaluates `#authority` `rsi-loop-policy.coax`; either dispatches to **Two-Hop Release Refinery** (`promote`) or rolls back and commits a distilled negative lesson (`rollback`). |
| `openagents.rsi.ledger` | `read` | `no_side_effects` | Paginated query over all promoted wins and rolled-back negatives with discordant counts, bootstrap CIs, and USD-micro cost per run. |

### 7.3 `#authority` Policy Module (`runtime/cloud/rsi-loop-policy.coax`)

Every promotion, bailout, calibration, and overfit-freeze decision lives in a pure, deterministic `#authority` Coax module verified to **zero surviving mutants** (`./vendor/coax/coax/bin/coax mutate runtime/cloud/rsi-loop-policy.coax --changed origin/main`):

1. **`rsi_admit_calibration`:** Refuses activation unless `cases_sha256`, `scorer_sha256`, and `policy_sha256` are valid 64-hex digests (`gb_valid_sha256`), `null_probe_caught_failure == true`, `baseline_harness_errors == 0`, `confirm_protected_403_verified == true`, and `baseline_cv_bps <= max_cv_bps`.
2. **`rsi_sprt_should_abort`:** Returns `true` during Rung 1/2 as soon as `completed_pairs >= 6 && (regressions_n10 - rescues_n01) >= 3` or `candidate_spend_micros > max_experiment_micros`.
3. **`rsi_evaluate_generalization_gap`:** Computes `delta_gen_bps = dev_gain_bps - confirm_gain_bps`; if `consecutive_high_gap_runs >= 3` with `delta_gen_bps > 1_000` (`+10.00%`), returns `RSI_FREEZE_OVERFIT_AUDIT` forcing an Archivist de-overfitting pass before further `Dev` mutations.
4. **`rsi_admit_promotion`:** Admits promotion **if and only if**:
   - `cutoff_decision == 0` (`ok` or soft tier, never hard cutoff),
   - `touched_forbidden_path == false` and `contamination_hits == 0`,
   - `scaffolds_match == true` and `confirm_harness_errors == 0` and `golden_regressed == false`,
   - `(capability_win_verified || pareto_efficiency_win_verified)` holds on `Confirm`,
   - Lever-specific gates pass (`retrieval_beats_simple_search` when memory touched; `authority_mutants_survived == 0` when `.coax` touched; `surgery_gates_1_to_7_passed` when LoRA touched), and
   - When `promotion_mode == refinery_auto_merge`, `hop1_unprivileged_passed && independent_review_passed && !reviewer_same_as_author`.

### 7.4 Additive Confect / Convex & Substrate SQL Persistence

- **Convex Control Plane (`apps/web/confect/tables/`, zero-downtime additive):**
  - `rsiLoops` (`by_loopId`, `by_project_status`, `by_account_status`, `by_team_status`, `by_systemTag`) — syncs live loop status, Champion metrics, and USD tag spend directly to Web, Desktop, iOS, and Android `ChatInfoSidebar`.
  - `rsiPromotions` (`by_loop_created`, `by_promotionId`) — immutable promotion receipts linking `expId`, `lever`, `confirmDeltaBps`, `pMcNemarBps`, `spentUsdMicros`, and resulting PR / `skillv_` / `adapter_sha256`.
- **Per-Loop Substrate SQL Database (`WorkspaceDatabaseService`):**
  - High-frequency experiment claims (`rsi_claims`), per-task `ABBA` trial matrices (`rsi_trial_pairs`), `first_bad_seq` autopsies (`rsi_autopsies`), and normalized dead-end signatures (`rsi_dead_ends`) live in the loop's dedicated serverless SQL database so thousands of trial rows never bloat real-time UI sync subscriptions.

---

## 8. Effect v4.2.0 Best-Practices Implementation Architecture (`effect@4.2.0`)

All TypeScript services implementing OpenAgents RSI (`RsiLoopService.ts`, `RsiBenchmarkSynthesizer.ts`, `RsiJudgeRunner.ts`) adhere strictly to the **OpenAgents Effect v4.2.0 Architecture Ratchet Gates** (`#14499`–`#14547`, `#14579`–`#14584`, `apps/web/scripts/check-architecture.mjs`):

```ts
import {
  Cache,
  Clock,
  Config,
  Context,
  Duration,
  Effect,
  FiberMap,
  Layer,
  PubSub,
  Schedule,
  Schema,
  Semaphore,
  SubscriptionRef
} from "effect"

export class RsiLoopError extends Schema.TaggedError<RsiLoopError>()("RsiLoopError", {
  code: Schema.Literals([
    "loop_not_found",
    "calibration_failed",
    "holdout_boundary_violated",
    "duplicate_dead_end_signature",
    "forbidden_path_modified",
    "cutoff_tripped",
    "promotion_gate_rejected",
    "cas_revision_conflict"
  ]),
  status: Schema.Number,
  message: Schema.String
}) {}

export const RsiServerConfig = Config.all({
  defaultReserveFloorMicros: Config.integer("OA_RSI_DEFAULT_FLOOR_MICROS").pipe(
    Config.withDefault(5_000_000)
  ),
  maxConcurrentTrialContainers: Config.integer("OA_RSI_MAX_TRIAL_CONCURRENCY").pipe(
    Config.withDefault(4)
  ),
  boundaryProbeIntervalMinutes: Config.integer("OA_RSI_BOUNDARY_PROBE_MIN").pipe(
    Config.withDefault(60)
  )
})

export class RsiLoopService extends Context.Service<
  RsiLoopService,
  {
    readonly calibrateLoop: (loopId: string) => Effect.Effect<void, RsiLoopError>
    readonly runShiftTick: (loopId: string, fencingEpoch: number) => Effect.Effect<void, RsiLoopError>
  }
>()("openagents/RsiLoopService") {
  static readonly Live = Layer.effect(
    RsiLoopService,
    Effect.gen(function* () {
      const config = yield* RsiServerConfig
      const activeShifts = yield* FiberMap.make<string>()
      const gpuEvalMutex = yield* Semaphore.make(1) // Law III: Interference-free paired ABBA timing
      const events = yield* PubSub.bounded<{ readonly loopId: string; readonly kind: string }>(256)

      const calibrateLoop = Effect.fn("RsiLoopService.calibrateLoop")(function* (loopId: string) {
        const nowMs = yield* Clock.currentTimeMillis
        yield* Effect.annotateLogs({ loopId, nowMs, maxTrials: config.maxConcurrentTrialContainers })
        yield* Effect.logInfo("Running Day-Zero Null/Oracle/CV calibration")
      })

      const runShiftTick = Effect.fn("RsiLoopService.runShiftTick")(function* (
        loopId: string,
        fencingEpoch: number
      ) {
        yield* FiberMap.run(
          activeShifts,
          loopId,
          gpuEvalMutex.withPermits(1)(
            Effect.gen(function* () {
              yield* Effect.annotateLogs({ loopId, fencingEpoch })
              yield* PubSub.publish(events, { loopId, kind: "shift_started" })
            })
          )
        )
      })

      return { calibrateLoop, runShiftTick }
    })
  )
}
```

- **Zero Raw `fetch`, `fs.*Sync`, `Date.now()`, `setInterval`, or Swallowed Catches:** Uses `ApiHttpClient`, `FileSystem.FileSystem` (`makeMemoryFileSystem` in `@effect/vitest`), `Clock.currentTimeMillis` (`TestClock.adjust` for multi-day shift & backoff tests in `< 10 ms`), `FiberMap` scoped cancellation, and `0`-warning `pnpm effect:diagnostics`.

---

## 9. Security, Confidential Inference (`RFC-001` / `RFC-002`), Anti-Goodharting & Threat Model

| Threat / Failure Mode | Concrete OpenAgents RSI Defense |
| :--- | :--- |
| **Candidate edits tests, scorer, or `#authority` policy to fake a `100%` score** | 1. Scorers & `Confirm`/`Vault` cases execute in a **separate container/Function** (`verifier.environment_mode = "separate"`) pinned by `scorer_sha256` & `cases_sha256`.<br>2. `forbiddenPathGlobs` blocks any candidate diff touching `tests/`, `evals/`, `*.coax` `#authority` gates (unless `L-E` explicitly targets a business policy with an independent external oracle), or `.github/` / hooks. |
| **Proposer reads `Confirm` tasks via Knowledge Search or tool traversal** | `Confirm` and `Vault` folders carry `WorkloadGovernanceService` `protected` visibility; `proposer` and `explorer` run with 300s workload tokens that hold `0` grants on `rsi:<slug>:holdout`, verified hourly by `openagents.policy.probe_boundaries`. |
| **Subtle multi-generation overfitting to `Confirm` aggregate scores** | Rung 4 `Vault` holdout is evaluated only at milestone cuts; `rsi_evaluate_generalization_gap` freezes `Dev` hillclimbing whenever $\Delta_{\text{Dev}} - \Delta_{\text{Confirm}} > +10.0\text{ pp}$ across 3 candidates. |
| **Sandbox exfiltrates customer GitHub/API credentials** | Candidate VMs hold **zero raw secrets** (`GH_TOKEN=oa-proxy-injected`); outbound requests pass through `agent-proxy-policy.coax` (`openagents.egress_policy`) with host-pinned header injection, and Hop-1 verify VMs hold `0` git push privileges (`#14498`). |
| **Proprietary code or internal Slack/ticket data leaks to model providers** | 1. All cloud workspace artifacts & LoRAs are encrypted at rest under `RFC-001` KMS/CMEK (`oa_v2`, ML-KEM-768 hybrid PQ).<br>2. Customers select `confidentialityTier` per loop—from `standard_zdr` up to **`OACI v1` Tier 2–4 blind hardware-attested inference** (`RFC-002`, `#14585`) or `local_enrolled_only` (`$0.00` on-prem `openagents-host`).<br>3. **Zero cross-customer trace pooling—ever.** |
| **LoRA alignment degrades general coding, honesty, or prompt-injection defense** | `behavioral-surgery-v1` enforces **85% Benign Null-Space Projection** (`A <- A - (A U) U^T`), frozen `gate_proj`, frozen MoE experts, and **Gates 1–7** (`ReasonParity`, `VoiceParity`, `SimpleQA` hallucination floor, `AgentDojo` injection ASR floor, `WordLoopWatch == 0`). |

---

## 10. Phased Execution Roadmap (`Phases R0 -> R5`) & End-to-End Acceptance Matrix

| Phase | Deliverables | Key Files / Primitives | Real E2E Acceptance Gate |
| :--- | :--- | :--- | :--- |
| **`Phase R0` — Specification, Dogfood Catalog & Registry Alignment** *(This Commit)* | Unified `docs/rsi/` specification (`README.md`, `MASTER_SPEC.md`, `ONBOARDING_AND_BENCHMARKS_GUIDE.md`, `DOGFOODING_CATALOG.md`) + cross-links from `docs/pro/` and `docs/REPO-MAP.md`. | `docs/rsi/*`, `docs/pro/README.md`, `docs/REPO-MAP.md` | `scripts/check-books.sh --check` + `./vendor/coax/coax/web/tool.sh prepush --replay HEAD` pass with `0` errors. |
| **`Phase R1` — `#authority` `rsi-loop-policy.coax` & Core `openagents.rsi.*` Action Bus** | Pure Coax `#authority` `runtime/cloud/rsi-loop-policy.coax` (`0` mutants) + `packages/shared/src/rsi-service.ts` + `RsiLoopService.ts` wiring `SubstrateSchedulerDaemon`, `WorkloadGovernanceService` (`protected` holdouts), `CreditLedgerService` tag cutoffs, and SQL `experiment_ledger`. | `runtime/cloud/rsi-loop-policy.coax`, `packages/shared/src/rsi-service.ts`, `apps/web/src/server/RsiLoopService.ts`, `confect/tables/rsiLoops.ts` | `coax mutate runtime/cloud/rsi-loop-policy.coax --changed origin/main` (`0` survivors); `@effect/vitest` `TestClock` suite proving `Null/Oracle` calibration, `403` holdout isolation, SPRT bailout, `85%` conserve, and `100%` USD cutoff + top-up resume. |
| **`Phase R2` — Guided Benchmark Synthesizer & 6 Turnkey Adapters** | Conversational `openagents.rsi.synthesize_benchmark` mining repo tests/PRs, `ATIF-v1.8` transcripts, `Company Agent Bench` threads, and browser recipes into calibrated 3-split `Dev/Confirm/Vault` contracts. | `apps/web/src/server/RsiBenchmarkSynthesizer.ts`, `evals/*` adapters | Cold E2E test: point at a raw repo + a synthetic ticket export with zero pre-existing eval config -> synthesizes 3 splits, catches a broken Null probe, passes Oracle calibration, and seals `Confirm` (`403` verified). |
| **`Phase R3` — 4-Primitive Chat Onboarding Cards & `ChatInfoSidebar` RSI Telemetry** | Inline **Calibration & USD Budget Card** in Center Stream + progressive-disclosure **RSI Loop section** in unified `ChatInfoSidebar` (`#14571` / `#14578`) across Web, Desktop, iOS, and Android (USD credits only). | `packages/ui/src/`, `apps/web/src/client/` | Headless browser + packaged Desktop & iOS WebUI E2E: create account -> start RSI loop in chat -> inspect live `Baseline -> Champion` score & `$XX.XX` spend in right sidebar -> pause/raise cap in 1 click (`apps/ios/check.sh` 0 `.wasm`). |
| **`Phase R4` — Full-Stack Escalation (`L-A..L-F`) & Sovereign Psionic LoRA Auto-Forge** | Automatic escalation from prompt/skill/code levers (`L-A..L-E`) into `behavioral-surgery-v1` / `Opera-1` LoRA forging (`L-F`, `#14548`, `#14567`) when `Dev` plateaus, hot-loading verified CMEK adapters onto Psionic `--lora` & Pylon nodes. | `RsiEscalationPlanner.ts`, `behavioral-surgery.ts`, `vendor/psionic` | Live multi-shift E2E run escalating from `L-A` prompt tuning -> `L-B` skill bundle -> `L-F` rank-32 attention LoRA passing Gates 1–7 and hot-loading into `psionic-qwen4-serve` with `0` regressions. |
| **`Phase R5` — Confidential Enterprise RSI (`OACI v1` Tiers 2–4) & `Earn Mode` Offset** | Wire `confidentialityTier` (`hardened_os`, `measured_bare_metal`, `confidential_silicon`, `#14585`) + Multi-Class `Earn Mode` (`#14586` `Wizard` / `Pylon` / `Rogue`) so decentralized attested GPUs verify & execute blind RSI trials settled in Cloud USD Credits. | `OACI v1` client transport, `EarnRewardsService`, `NIP-ATT` / `NIP-EVAL` | Client verifies `AtLevel >= hardened-os` before sealing confidential RSI trial prompts; provider settles `blind_usage` into Pro USD Credits; zero plaintext visible on relay. |
