# OpenAgents RSI — Dirt-Simple Customer Onboarding & Turnkey Benchmark Authoring Guide

- **Date:** 2026-12-08
- **Status:** Canonical Product & Onboarding Playbook
- **Companion Documents:** [`README.md`](README.md) · [`MASTER_SPEC.md`](MASTER_SPEC.md) · [`DOGFOODING_CATALOG.md`](DOGFOODING_CATALOG.md) · [`../pro/README.md`](../pro/README.md) · [`../audits/2026-12-08-ui-simplification-audit.md`](../audits/2026-12-08-ui-simplification-audit.md)

---

## 1. Onboarding Philosophy: "Don't Make the User Build an Eval Cluster"

The #1 reason individuals and organizations fail to adopt autonomous self-improvement is **onboarding friction**. Traditional ML/eval platforms assume the customer arrives with a Dockerized benchmark dataset, deterministic pytest scorers, statistical power scripts, and Kubernetes runners already built.

OpenAgents RSI flips that burden completely:
1. **Any person or organization can start with a single sentence in Chat**—even if all they have today is a GitHub repository, a folder of historical chats/tickets, a slow API endpoint, or a Slack channel.
2. **Our Onboarding Agent walks them through every step conversationally** inside OpenAgents' **4-Primitive Chat-Centric UI** (zero multi-page setup wizards, zero YAML walls), synthesizing and calibrating a tamper-proof benchmark *with* them in under 5 minutes.
3. **One Cloud USD Credits balance powers everything**—from `$0.50` Day-Zero calibration to `$20/month` personal repo hillclimbing or `$500/month` enterprise Operator + Sovereign LoRA alignment, protected by `#authority` 4-tripwire spend cutoffs.

---

## 2. The 5-Minute Conversational Onboarding Flow (Step by Step)

Every onboarding session follows a deterministic **4-Beat Guided Protocol** (`Detect -> Define & Synthesize -> Calibrate & Seal -> Budget & Launch`) executed inside a normal OpenAgents chat:

```mermaid
sequenceDiagram
    participant U as User (Web / Desktop / iOS / Android)
    participant A as Onboarding Agent (Center Stream)
    participant S as RsiBenchmarkSynthesizer + Substrate
    participant R as Right ChatInfoSidebar

    U->>A: "Improve our support bot resolution rate & docs, spend up to $50/mo"
    A->>U: Asks 1–2 crisp clarifying choices + renders Inline Connector Card (Slack / GitHub / Upload)
    U->>A: Approves read-only connector / uploads chunked export (8fb362927f)
    A->>S: openagents.rsi.synthesize_benchmark (scrub secrets, stratify Dev/Confirm/Vault, seal Confirm -> 403)
    S->>S: openagents.rsi.calibrate (Null probe, Baseline k=3 CV check, per-cycle USD estimate)
    S-->>A: CalibrationReceipt (Baseline: 64.2%, CV: 2.1%, Est. Rung 1–3: $0.65)
    A->>U: Renders Inline Calibration & USD Budget Card ($50.00/mo cap, $5.00 reserve floor)
    U->>A: Clicks [ Start RSI Loop ]
    A->>S: openagents.rsi.start (arms SubstrateSchedulerDaemon RRULE)
    S-->>R: Populates live RSI Loop card (Baseline -> Champion, Active Rung, $0.65 / $50.00 USD)
```

### Beat 1 — Account & Cloud USD Credits (`30 seconds`)
- Sign in on `openagents.com` or OpenAgents Desktop / Mobile (`WorkOS` SSO, GitHub, Google, or email).
- **Instant Credits:** Eligible developers claim starter USD credits in one click via `CreditLedgerService.claimGitHubStarter`; teams or individuals add USD credits via Stripe (`$10`, `$50`, `$250`, `$1,000`) visible in the Left Sidebar footer (`$XX.XX` — **USD credits only**, never crypto/sats).
- *(Optional `$0.00` Local Boost):* If the user is on OpenAgents Desktop with Apple Silicon or an NVIDIA GPU, local `Agent Q` (`psionic-qwen4-serve`) is automatically detected (`oa-desktop doctor --json`), letting Rung 0–2 candidate turns run at `$0.00` marginal token cost!

### Beat 2 — Guided Goal Discovery & Connector Grant (`60–90 seconds`)
When a user says *"I want to recursively improve X"*, the Onboarding Agent never dumps a 20-field form. Instead, it inspects what is already attached to the chat/project and asks **at most 2 structured multiple-choice questions** (`Interaction` `kind: "question"`):

1. **Target & Access:**
   - *GitHub / GitLab Repo:* Renders an **Inline Connector Card** granting Zero-Secret Egress Proxy access (`GH_TOKEN=oa-proxy-injected`; raw tokens never enter sandbox VMs) and asks whether promotions should open **Verified Draft PRs** (`draft_pr_human_merge`, recommended default) or **Auto-Merge via Two-Hop Refinery** (`refinery_auto_merge`).
   - *Past Sessions / Support / Slack History:* Accepts drag-and-drop `.jsonl` / `.gz` multi-part conversation imports (`8fb362927f` `ConversationImportService`) or connects Slack/Gmail/Zendesk read-only via `ScopedConnectorService`.
   - *Live Web Workflow:* Opens an authenticated `BrowserSessionVault` sign-in card (`openagents.browser.open_signin`) so the user logs in once in a browser trust boundary and records or describes the target workflow.
2. **Primary Metric & Non-Regression Guardrails:**
   - Offers concrete, domain-appropriate metric choices with a `(Recommended)` default—for example:
     - *(Recommended)* **Maximize held-out task pass rate (`Pass@1`)** while keeping p95 latency `<= baseline`
     - **Minimize p95 latency / memory / bundle size** while keeping `100%` of existing tests green
     - **Maximize Colleague Elo & resolution accuracy** while keeping escalation precision `>= 85%`

### Beat 3 — Automatic Benchmark Synthesis, Sealing & Day-Zero Calibration (`2 minutes`)
Behind the scenes, `openagents.rsi.synthesize_benchmark` and `openagents.rsi.calibrate` execute four safety steps automatically—explaining any issue in plain English if a check fails:

1. **Fail-Closed Secret & PII Scrubbing:** Every mined prompt, commit diff, or ticket runs through `scanMemoryWriteForSecrets` and email/token scrubbers (`evals/company-agent-bench/tools/types.ts`).
2. **Stratified `Dev / Confirm / Vault` Split & Physical `403` Sealing:** Partitions cases (`45% Dev` + `30% Confirm` + `25% Vault`), writes `Confirm` and `Vault` into `protected` Knowledge folders (`openagents.policy.grant_protected`), and runs a live negative probe confirming the Proposer principal gets `403 Forbidden`.
3. **Vacuous-Benchmark Check (`Null` & Mutation Probe):**
   - Runs a no-op / broken candidate against the scorer. If the scorer still returns `PASS` (a classic broken regex or `exit 0` script trap!), the Onboarding Agent catches it immediately: *"Heads up: your test command exited 0 even when I broke the return value. Shall I tighten the verifier assertion to check the JSON response body?"*
4. **Baseline & Flake Check (`k = 3` Cold Trials):**
   - Measures the starting **Baseline Score**, verifies `0` container/infra crashes, checks that trial-to-trial variance (`CV`) is within bounds, and calculates the exact **estimated Cloud USD Credit cost per Rung 1–3 cycle**.

### Beat 4 — One-Click Budget Card & Hands-Free Operation (`15 seconds`)
The agent presents one compact **Inline Calibration & Budget Card** in the Center Stream:
- **Verified Baseline:** e.g., `64.2% Pass@1` (`CV: 1.4%`, `Confirm` sealed `403 OK`)
- **Monthly USD Cap:** Preset pills (`$10` · `$25` · `$50` · `$200` · Custom) + **Account Reserve Floor** (default `$5.00` untouched for normal chats)
- **Confidentiality Posture:** `Standard ZDR` · `Hardened OS (Tier 2)` · `Confidential Silicon TEE (Tier 4)` · `Local Host Only`
- Primary CTA: **`[ Start RSI Loop ]`**

Once clicked, the user can close their laptop. Progress updates live in the **Right `ChatInfoSidebar`**, and the Center Stream posts concise, high-signal receipts whenever a new Champion promotes.

---

## 3. Six Turnkey Benchmark Templates ("Even If You Start From Zero")

Customers do not need to invent evaluation schemas. OpenAgents RSI ships six turnkey templates covering `> 95%` of real-world individual and enterprise self-improvement goals:

| # | Turnkey Template | What the User Brings | How OpenAgents Synthesizes & Grades the Benchmark | Active Levers Unlocked |
| :--- | :--- | :--- | :--- | :--- |
| **T1** | **Repo Performance, Footprint & Test Hillclimber** | A GitHub repo URL + existing test command (`pnpm test`, `cargo test`, `pytest`) + target metric (latency, ops/sec, bundle KB, LOC) | Locks existing test suite as a `100%` non-regression golden gate (`gb_golden_passes`); generates `Dev / Confirm / Vault` workload/input seeds inside an isolated `openagents.machine` image; scores paired `ABBA` p50/p95/throughput improvements. | `L-B`, `L-C`, `L-E` |
| **T2** | **Internal Coding Agent & PR Replay Bench** | GitHub repo with `>= 30` merged bugfix/feature PRs (or `ATIF-v1.8` coding transcripts) | Mines historical `(pre-merge base SHA, issue/PR description, post-merge test diff)` triples into Harbor-compatible `verifier.environment_mode = "separate"` tasks (agent container gets `base SHA` only; verifier applies the PR's test diff post-run!). | `L-A`, `L-B`, `L-C`, `L-E`, `L-F` |
| **T3** | **Customer Support & Ops Resolution Engine** | Historical resolved tickets / Slack threads / emails + docs folder | Mines `Suite A` factual resolution accuracy + escalation precision (`should_escalate` on billing/security/low-confidence) + citation grounding; hillclimbs `/workspace/docs/SUPPORT_PLAYBOOK.md`, retrieval predicates, and tool wrappers (`#14532`). | `L-A`, `L-B`, `L-D`, `L-F` |
| **T4** | **Company-Aligned Slack/Email Operator (`Company Agent Bench`)** | Slack export or connected team channels (`>= 150` threads) + optional 15-min Blind Team Voting sprint (`300` votes) | Runs `evals/company-agent-bench/run.sh` (`ts < target_ts` strict temporal cutoff, `SimpleChronologicalSearchHarness` floor, surface-equalized Context-Bank Colleague Elo, anti-assistant behavior grader); escalates to a `30–100 MiB` private `Opera-1` LoRA (`#14566`, `#14567`). | `L-A`, `L-D`, `L-F` |
| **T5** | **Browser & Web Workflow Reliability Optimizer** | Target web app URL + authenticated `BrowserSessionVault` profile + goal description (or 1 recorded walkthrough) | Uses `openagents.browser.record_recipe` & `replay_recipe` (`#14533`) across `Dev / Confirm` fixture cases; hillclimbs completion rate, DOM selector resilience, step count, and execution latency. | `L-A`, `L-B` |
| **T6** | **Custom Scorer (`Bring Your Own Command / Function / SQL`)** | Any Docker command, HTTP endpoint, or TypeScript/Python `openagents.function` returning `{ "score_bps": 0..10000, "passed": bool }` | Wraps the user's scorer in an immutable digest-pinned Function/VM (`scorer_sha256`), enforces `Null` & `CV` calibration, seals `Confirm` inputs behind `grant_protected`, and runs the standard 5-rung paired promotion loop. | `L-A` .. `L-F` |

---

## 4. Writing a Custom Scorer (`Template T6` Contract)

For power users and ML/quant/systems teams bringing bespoke domain benchmarks (e.g., financial backtests, Verilog synthesis area/delay, Lean 4 theorem proving, protein folding scores, or custom RAG judges), any script or serverless function that emits one JSON line on stdout works out of the box:

```json
{
  "schema": "openagents.rsi.score.v1",
  "passed": true,
  "score_bps": 8450,
  "golden_regressed": false,
  "harness_errors": 0,
  "metrics": {
    "p95_latency_ms": 41.2,
    "exact_match_pct": 84.5
  }
}
```

### Four Golden Rules Enforced Automatically at Calibration
1. **Deterministic Exit Semantics (`runtime/gbench/policy.coax`):** Exit `0` when grading succeeded (even if the candidate scored low: `passed: false`, `score_bps: 1200`), exit `1` for capability/assertion failure, and exit `2` (`GB_EXIT_HARNESS_ERR`) **only** for transient infrastructure faults (network timeout, disk full) so infra blips are requeued once rather than miscounted as candidate regressions.
2. **Zero Verifier Secrets Inside the Candidate Container:** Candidate execution runs first with network/filesystem scoped strictly to candidate inputs; the scorer runs **after** the candidate container stops, mounting `Confirm` ground-truth assertions read-only.
3. **Bounded Wall-Clock Timeout:** Every trial and scorer carries an explicit hard OS timeout (`timeout_seconds <= 900`, matching `AGENTS.md`'s 15-minute command ceiling).
4. **Repeatability `CV <= 5%`:** If a custom latency or LLM-judge scorer exhibits `> 5%` variance across identical `Champion` runs on shared hardware, the Calibrator automatically recommends increasing `confirmTrialsPerCase` (`k = 3 -> 5`) or pinning deterministic seeds/CPU affinity before starting the loop.

---

## 5. Headless CLI (`oa-pro rsi`), MCP (`rsi_*`), Slash (`/rsi`) & SDK Quickstart

Every RSI surface invokes the exact same `/api/v1/invoke` Action Bus endpoints and persists restart-safe `StoredRsiLoopRecord.autonomousMutatorSpec` in SQLite/Confect:

### 5.1 Terminal CLI (`oa-pro rsi <onboard|calibrate|start|run-shift|status|pause|resume|cap|scorecard>`)
```sh
oa-pro rsi onboard --goal "Improve checkout p95 latency" --template T1_repo_performance \
  --repo acme/checkout-service --golden "pnpm test" --bench "pnpm bench:json" \
  --cap-usd 40 --workspace "$PWD" --json
oa-pro rsi calibrate --loop rsi_01JXYZ --real-scorer --workspace "$PWD" --json
oa-pro rsi start     --loop rsi_01JXYZ --json
oa-pro rsi run-shift --loop rsi_01JXYZ --workspace "$PWD" --json
oa-pro rsi status    --loop rsi_01JXYZ --json
oa-pro rsi cap       --loop rsi_01JXYZ --usd 50 --json
oa-pro rsi pause     --loop rsi_01JXYZ --json
oa-pro rsi resume    --loop rsi_01JXYZ --json
oa-pro rsi scorecard --loop rsi_01JXYZ --json
```

### 5.2 In-Chat Deterministic `/rsi` Slash Commands & MCP Tools (`openagents-mcp` / `'rsi'` Toolset)
- **In-chat `/rsi` (`< 50 ms`, zero LLM tokens):** `/rsi [<goal> | status | pause | resume | run-shift | cap $<usd>]`
- **MCP tools (`openagents-mcp` & `OpenAgentsEngine` `'rsi'` namespace):** `rsi_onboard`, `rsi_start`, `rsi_run_shift`, `rsi_status`, `rsi_pause`, `rsi_resume`, `rsi_set_cap`
- **TypeScript & Python `@openagentsinc/workspace-sdk`:** `sdk.rsi.{synthesizeBenchmark,createLoop,calibrate,start,runShift,status,pause,resume,setBudgetCap,ledger}` and `sdk.surgery.{createJob,listJobs,submitCandidate,verifyGate,promoteAdapter}`

### 5.3 Direct Action Bus (`openagents invoke`)
```sh
# 1. Synthesize & seal a 3-split benchmark from a repo + test suite
openagents invoke openagents.rsi.synthesize_benchmark \
  --scope project --scope-id prj_01JXYZ \
  --input '{
    "slug": "checkout-latency",
    "template": "T1_repo_performance",
    "repo_slug": "acme/checkout-service",
    "golden_test_cmd": "pnpm test",
    "bench_cmd": "pnpm bench:json",
    "direction": "minimize",
    "unit_label": "p95_ms"
  }'

# 2. Create & calibrate the RSI loop with a $40/mo Cloud USD Credit cap & $5 reserve floor
openagents invoke openagents.rsi.create_loop \
  --scope project --scope-id prj_01JXYZ \
  --input '{
    "slug": "checkout-latency",
    "benchmark_id": "rsib_01JXYZ",
    "allowed_levers": ["L-B_skill_tool_recipe", "L-C_repo_code_harness", "L-E_exact_authority_core"],
    "promotion_mode": "draft_pr_human_merge",
    "confidentiality_tier": "hardened_os",
    "monthly_cap_usd_micros": 40000000,
    "min_account_floor_usd_micros": 5000000
  }'

# 3. Calibrate (Null/Baseline/403 check) and start 24/7 autonomous shifts
openagents invoke openagents.rsi.calibrate --scope project --scope-id prj_01JXYZ --input '{"loop_id":"rsi_01JXYZ"}'
openagents invoke openagents.rsi.start     --scope project --scope-id prj_01JXYZ --input '{"loop_id":"rsi_01JXYZ"}'
```

And inspect live ROI and promoted wins anytime from terminal, Slack (`@OpenAgents status checkout-latency`), or mobile:

```sh
openagents invoke openagents.rsi.status --scope project --scope-id prj_01JXYZ --input '{"loop_id":"rsi_01JXYZ"}'
openagents invoke openagents.billing.summarize_tag_usage --scope project --scope-id prj_01JXYZ --input '{"tag":"rsi:checkout-latency"}'
```

---

## 6. Steering, Pausing & Human-in-the-Loop Controls

Once an RSI loop is running, the user stays effortlessly in charge **through normal chat**:
- **"Focus on SQL indexing before touching caching"** -> Appends a prioritized hypothesis hint to `rsi_hypotheses` without breaking `Confirm` isolation.
- **"Pause RSI until Monday"** or clicking **`[ Pause ]`** in `ChatInfoSidebar` -> Calls `openagents.rsi.pause`, draining any in-flight Rung trial cleanly and halting USD spend immediately.
- **"Raise the monthly cap to $100"** -> Renders a 1-click inline confirmation card updating `tagMonthlyCapMicros = 100_000_000` and clearing `cutoff_tag_spend_cap` if previously paused.
- **"Why didn't you try Redis pipelining?"** -> The agent queries `openagents.rsi.ledger` + `/workspace/rsi/checkout-latency/lessons.md` and cites the exact rolled-back experiment receipt (`exp_009`: *"Tested in `exp_009` on 2026-12-08; reduced p50 by 4 ms on Dev but regressed tail p99 under connection pool saturation; rolled back at Rung 2"*).
