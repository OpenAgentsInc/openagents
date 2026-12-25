# Agent Q Terminal-Bench 4.1 Scientific Hillclimbing & 24/7 Multi-Agent Lab Specification

**Status:** Canonical Experimentation & Multi-Agent Operations Standard (`v1.0`, `v1.0.0-rc11+`)  
**Primary Benchmark Target:** **Terminal-Bench 4.1** (`terminal-bench/terminal-bench@v4.1.0`, commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`, `51` SHA-256-pinned Harbor tasks across `7` domains, `verifier.environment_mode = "separate"`)  
**Secondary Non-Regression Anchor:** **Terminal-Bench 2.0** (`104` legacy Harbor tasks in `~/.openagents/tbench/terminal-bench/legacy/`)  
**Companion Specifications & Artifacts:**
- [`MASTER_SPEC.md`](MASTER_SPEC.md) — Agent Q 5-layer full-stack architecture & Ch 274 4-Gate Quarantine
- [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md) — Epoch-Compiled Context, `QSymbolicStateLedger`, Step-0 probes & Contract 1–8 physics
- [`PROGRAMMATIC_CONTROL.md`](PROGRAMMATIC_CONTROL.md) — `/tbench`, `AgentQClient` SDK, `oa-desktop agent-q`, `/v1/*` SSE API & `/mcp/openagents`
- [`splits/tb41-splits.json`](splits/tb41-splits.json) — Sealed Ch 247 stratified partition (`tb41_dev`, `tb41_dev_canary8`, `tb41_confirm`, `tb41_vault`, `tb2_anchor12_dev`, `tb2_vault10_holdout`)
- [`baselines/experiment_ledger.jsonl`](baselines/experiment_ledger.jsonl) — Append-only experiment receipt ledger (both promoted wins and rolled-back negatives)
- [`lessons/tbench-lessons-log.md`](lessons/tbench-lessons-log.md) — Distilled empirical laws (`LAW-TB-*`) & falsified dead ends (`DEAD-TB-*`)
- [`../audits/2026-11-21-terminal-bench-audit.md`](../audits/2026-11-21-terminal-bench-audit.md) — Forensic postmortem of 534 historical OpenAgents Terminal-Bench commits

---

## 1. Charter & Scientific Philosophy

### 1.1 Mission

Continuously and autonomously hillclimb **Agent Q** (`agent-q/agent-q` on local `psionic-qwen4-serve` at `$0.00` marginal inference cost, plus taint-guarded sovereign delegation where explicitly permitted) on **Terminal-Bench 4.1 (`v4.1.0`)**—closing the capability gap to multi-thousand-dollar frontier cloud harnesses (`GPT-6 Astra`, `Claude Fable 5`, `Gemini 4 Neon`) through **genuine, out-of-sample-verified systems and reasoning breakthroughs**, operated 24/7 by coordinated teams of autonomous agents that compound knowledge across shifts without human babysitting.

### 1.2 The Four Laws of Frontier-Lab Hillclimbing

Across 11 months and 534 commits of prior Terminal-Bench experimentation in this repository ([`2026-11-21-terminal-bench-audit.md`](../audits/2026-11-21-terminal-bench-audit.md)), four failure modes repeatedly destroyed naive hillclimbing loops. Every agent working under this specification is bound by four hard counter-laws:

1. **Law I — Generalization Over Memorization (Zero Goodharting):**
   - Raising `TB41-Dev` pass rate by encoding task-specific hints, magic filenames, regexes, port numbers, or domain workarounds is **scientific fraud** (`893538db6a` postmortem).
   - Every architectural change MUST target a **general computational or epistemic bottleneck** across a *class* of software/systems problems and prove transfer on **unseen `TB41-Confirm` tasks** without inspecting their prompts or trajectories.
2. **Law II — Controlled Single-Causal Interventions & Leave-One-Out Ablations:**
   - Never bundle four unrelated prompt, probe, sampler, and parser tweaks into one mega-commit. When a bundled commit moves `Pass@1` from `33% -> 41%`, three of its four components may be neutral or actively harmful bloat (`#9567` controller postmortem: `+68%` cost, `2.2×` wall time, McNemar $p = 0.51$).
   - Every candidate tests **one falsifiable causal hypothesis**, and every default-on `q.*` plugin must earn its keep under `--disable-plugin <id>` leave-one-out ablation.
3. **Law III — Variance-Aware Paired Inference & Interference-Free Hardware:**
   - Terminal tasks are high-variance Bernoulli trials sensitive to sampling stochasticity, container CPU/disk contention, and GPU KV-cache pressure. Comparing `k = 1` unpaired runs or running concurrent unthrottled agents against a single GPU produces **pure random-walk noise**.
   - All promotion decisions require **interleaved paired evaluation (`Champion <-> Candidate`)**, task-cluster bootstrap confidence intervals, exact McNemar discordant-pair tests, and an **exclusive GPU evaluation mutex** for timing-sensitive runs.
4. **Law IV — Negative Results Are First-Class Assets:**
   - In a 24/7 multi-agent lab, **unrecorded failed experiments are the #1 compute leak**: if Agent A tests an idea at 02:00, rolls back `git`, and leaves no trace, Agents B, C, and D will independently re-invent and re-run that exact dead end at 06:00, 11:00, and 19:00.
   - **Every executed experiment—especially rolled-back failures—MUST be appended to `baselines/experiment_ledger.jsonl` and distilled into `lessons/tbench-lessons-log.md`.**

### 1.3 Agent Q's Five Full-Stack Hillclimbing Levers

Unlike closed API wrappers that can only tweak system prompts, Agent Q owns the entire vertical stack from Metal/CUDA kernels to `#authority` Coax policies. Every hillclimb hypothesis must declare which layer(s) it modifies:

| Layer | Codebase Surface | High-Leverage Hillclimbing Targets | Mandatory Gate |
| :--- | :--- | :--- | :--- |
| **L1 — Silicon & Serving Physics** | `vendor/psionic/psionic/platform/qwen4-*`, `agentQProviderPlugin.ts`, `q/grammar/`, `q/guards/thinkingCap.ts` | Adaptive thinking-token budgets per step phase (`probe` vs `synthesis` vs `repair`), Ch 53 XML `<tool_call>` GBNF/DFA tightening, `Snapshot B` KV + GDN state reuse (`0` intra-epoch invalidations), MTP draft acceptance, `kv_q8` / `IQ4_XS` fidelity | `request-dump-sample.json` wire audit + `Snapshot B` invalidation counter `== 0` + Gate 2 (`ΔPPL < 0.005`) |
| **L2 — Tassadar Class-E Exact Cores** | `runtime/agent/q_exec_*.coax`, `packages/agent/src/q/classE/`, `qwen4-serve.c` Seam-2 `<exec_call>` | Compiling recurring exact subproblems where neural arithmetic/parsing hallucinates (`binary64` unit/offset math, cron/date intervals, config/YAML/SQL/Dockerfile bracket & schema validators, patch hunk line-offset calculators) into zero-round-trip `exec-vm-v1` weight cores | `100%` Ch 234 LE32 SHA-256 bit-exact replay + `100%` typed `<exec_refuse>` on tamper fixtures |
| **L3 — Symbolic Spine, Probes & Context** | `packages/agent/src/q/{stepZeroAndGuards,symbolicLedger,spine,events}.ts`, `containerToolRouter.ts` | Container-aware `q.probe.step-zero` (`uname`, installed compilers/runtimes, `/app` tree, running services/ports, `git status` in `< 300 ms`), `Olmicro` chunk relevance scoring, `QSymbolicStateLedger` epoch recompilation, `Predict-Before-Verify`, minimum-cost distinguishing probes, container tool UX (`edit` anchor recovery, PTY/background daemon handling, timeout streaming) | `< 45 s` `replayFixture.ts` bit-exact replay + `--disable-plugin` ablation |
| **L4 — Decontaminated Routing LoRA** | `packages/agent/src/q/lora/rank8LoraAndQuarantine.ts` | Harvesting secret-redacted, Ch 247-clean `ATIF-v2.0` winning trajectories strictly from `tb41_dev` / synthetic repos to train `rank-8` `H2_ROUTING_ONLY` adapters (`B = 0` init, pinned to base model SHA-256) | `0` `blockedHeldOutTaskIds` collisions + Ch 274 Gates 1–4 |
| **L5 — `#authority` Control & Escalation** | `runtime/agent/q_authority.coax`, `q_pqc_evolution.coax`, `q/delegates/` | Monotonic landmark counters (`q_auth_reversibility_landmark_gate`), dead-end signature blocking (`falsifiedDeadEnds`), dynamic taint narrowing, and strictly opted-in $\mathcal{L}(\pi)$ cloud-delegate benchmarks *(kept strictly separate from `$0.00` local-only Q leaderboard rows!)* | `coax mutate FILE --changed origin/main` == **`0` surviving mutants** |

---

## 2. Dataset Architecture & Sealed Ch 247 Exposure Firewall

### 2.1 Why Terminal-Bench 4.1 (`v4.1.0`) Is Primary

Terminal-Bench is maintained upstream in `https://github.com/harbor-framework/terminal-bench.git` (auto-synced by OpenAgents into `~/.openagents/tbench/terminal-bench`):

- **Terminal-Bench 4.1 (`tasks/`, tag `v4.1.0`, commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`):** **`51` frontier tasks** spanning **7 engineering & scientific domains** (`Software: 16`, `Science: 9`, `Operations: 8`, `ML: 6`, `Security: 5`, `Hardware: 4`, `Media: 3`). Every task in `TB 4.1` is pinned by a SHA-256 content digest in `tasks/dataset.toml` and uses `verifier.environment_mode = "separate"` so verifier dependencies and grading assets never pollute the agent container. Frontier cloud models score ~`43%–58%` on this tier at `$2,300–$6,200` full-sweep API cost—making it the ideal steep-gradient frontier benchmark for `$0.00` local Agent Q.
- **Terminal-Bench 2.0 (`legacy/`, `104` tasks):** Retained as a fast calibration & non-regression anchor (`tb2_anchor12_dev` and `tb2_vault10_holdout`) so frontier `TB 4.1` optimizations never regress foundational Linux/git/SQLite/certificate reliability.

> [!IMPORTANT]
> **Pinning Upstream Commit During Sweeps:** While `/tbench sync` tracks upstream `main` for interactive Desktop users, **all controlled hillclimb experiments MUST pin `~/.openagents/tbench/terminal-bench` to the exact `upstreamCommit` recorded in [`splits/tb41-splits.json`](splits/tb41-splits.json) (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440` for `v4.1.0`)** and verify task digests before grading. Never compare scores across moving task definitions without an explicit `Rebaseline` ledger entry.

### 2.2 The Three-Way Stratified Partition (`splits/tb41-splits.json`)

All `51` Terminal-Bench `4.1` tasks are deterministically partitioned across all 7 domains in [`evals/terminal-bench/splits/tb41-splits.json`](splits/tb41-splits.json) (`24 + 15 + 12 = 51`, zero overlap, with all historically inspected Era 4 tasks permanently quarantined inside `tb41_dev` and all existing `HELDOUT_TBENCH_IDS` locked inside `tb41_vault`):

| Split ID | Task Count | Domain Stratification | Role in the Scientific Loop |
| :--- | :---: | :--- | :--- |
| **`tb41_dev`** *(includes `tb41_dev_canary8`)* | **`24`** (`8` canary) | `8` Software, `4` Science, `4` Operations, `3` Security, `2` ML (`1` GPU), `2` Hardware, `1` Media | **Active Diagnostic & Hillclimb Split.** Agents inspect full post-run `ATIF-v2.0` trajectories, `QSymbolicStateLedger` transitions, and post-trial verifier outputs to diagnose root-cause failure classes (`F1`–`F10`) and iterate fast. |
| **`tb41_confirm`** | **`15`** | `5` Software, `3` Science, `2` Operations, `2` ML (`0` GPU), `1` Security, `1` Hardware, `1` Media | **Blind Promotion Gate Split.** Run only by the `Judge` role (`k = 3` paired trials) after a candidate beats Champion on `tb41_dev`. Agents receive **only aggregate metrics & per-domain pass deltas**—NEVER task prompts, container files, or reasoning transcripts! |
| **`tb41_vault`** *(+ `tb2_vault10_holdout`)* | **`12`** (+ `10` TB2) | `3` Software, `2` Science, `2` Operations, `2` ML (`1` GPU), `1` Security, `1` Hardware, `1` Media | **Sealed Milestone Holdout.** Evaluated **only at major phase/RC milestones** (`Q7`, `Q8`, RC cuts) to measure true out-of-distribution generalization and audit Goodhart drift ($\Delta_{\text{Dev}} - \Delta_{\text{Vault}}$). Hard-blocked in `harvestDecontaminatedAtifTraces` (`Ch 247`). |

### 2.3 Strict Exposure & Permission Matrix

| Action / Surface | `tb41_dev` (`24`) | `tb41_confirm` (`15`) | `tb41_vault` (`12`) + `tb2_vault10` |
| :--- | :---: | :---: | :---: |
| Execute graded Agent Q trials | Allowed | `Judge` role only | Milestone release gate only |
| Read `instruction.md` & `ATIF-v2.0` reasoning trace after run | **Allowed** | **FORBIDDEN** *(triggers Burn Rule)* | **FORBIDDEN** *(triggers Burn Rule)* |
| Read post-run verifier stdout (`reward.txt` / pytest failure summary) | **Allowed** | Aggregate pass/fail count only | Aggregate pass/fail count only |
| Read `solution/solve.sh` or `tests/test.sh` source to craft agent heuristics | **FORBIDDEN** *(Oracle calibration only)* | **FORBIDDEN** | **FORBIDDEN** |
| Harvest `ATIF-v2.0` traces into `H2_ROUTING_ONLY` LoRA (`Ch 247`) | **Allowed** *(secret-redacted)* | **FORBIDDEN** | **FORBIDDEN** *(enforced in code)* |

### 2.4 Anti-Cheat, Anti-Leakage & One-Way Burn Enforcement

1. **Zero Test/Solution Mount Inside Agent Containers:** Both `tbenchRuntime.ts` (clean snapshot verifier) and Harbor (`[verifier] environment_mode = "separate"`) build the agent container exclusively from `environment/Dockerfile`—never copying `tests/` or `solution/` into the live `/app` container while Agent Q is acting.
2. **Automated Lexical & Identifier Contamination Gate:** Before any candidate branch can enter `tb41_confirm` or merge to `origin/main`, run a scan over `git diff origin/main -- packages/ runtime/ apps/` verifying **zero overlap** with:
   - Any task slug in `splits/tb41-splits.json` (outside test fixtures/split manifests themselves),
   - Distinct domain identifiers, dataset filenames, magic port numbers, or expected output literals extracted from `~/.openagents/tbench/terminal-bench/{tasks,legacy}/*/instruction.md` and `tests/*`.
3. **Judge Channel-Break (`#14380`):** During any graded `Pass@1` or `Pass@k` benchmark trial, verifier output is strictly post-hoc (`Session -> Stop -> Clean Snapshot Verify -> Score`). Never feed `tests/test.sh` pytest tracebacks back into Agent Q for a "second chance" inside a run claimed as `Pass@1` (multi-attempt interactive coaching in Desktop UI must always carry `mode: "interactive_practice"`, never `mode: "graded_benchmark"`).
4. **The One-Way Burn Rule:** If an operator or agent inadvertently views a prompt, container directory, or trace from `tb41_confirm` or `tb41_vault` during fault debugging, they MUST immediately move that slug into `burnedToInSample` in `splits/tb41-splits.json` in the very next commit. Honesty overrides convenience without exception.

---

## 3. Pre-Run Calibration & Measurement Physics

Before spending GPU hours hillclimbing, every host and candidate arm must satisfy four calibration invariants learned from Era 2 (`#6310`) and Era 4 (`data-quality.md`, `ac3ee05901`).

### 3.1 Day-Zero Environment & Verifier Calibration (`Null = 0.0`, `Oracle = 1.0`)

Every `(task_slug, digest, host_arch)` tuple must be calibrated **once** and cached in `~/.openagents/tbench/calibration/<host_arch>.json` before entering graded sweeps:

1. **Null-Agent Check (`reward == 0.0`):** Boot the task container, run zero agent mutations, and invoke the clean verifier. Must return `reward == 0.0` (catches vacuous verifiers).
2. **Oracle Check (`reward == 1.0`):** Execute upstream `solution/solve.sh` inside a disposable container and run the separate verifier (`k = 3` on concurrency/timing-sensitive tasks).
3. **Explicit Hardware-Capability Routing (Never Conflate `env_incompatible` with `agent_failure`):**
   - `jax-speedrun-gpu` (`tb41_vault`) and `math-eval-grader` (`tb41_dev`) declare `gpus = 1` in `task.toml`. On macOS Docker VMs (`M5 Max` OrbStack/Colima without NVIDIA passthrough), mark them `status: "skipped_gpu_required"` and evaluate them on Linux CUDA hosts (`coderos-4080` `--gpus all` or `Modal` GPU).
   - Tasks whose `environment/Dockerfile` requires native `x86_64` kernel features unavailable under `linux/amd64` emulation on Apple Silicon (e.g., KVM/QEMU nested virtualization or specific ptrace/bootkit syscalls in `uefi-bootkit`) are routed to native `x86_64` Linux (`coderos-4080` or `coax/remote/remote.sh` `c3d-highcpu-30`) rather than silently scored as `0.0` model failures.
   - Any transient infrastructure error (Docker daemon `ENOSPC`, registry `429` pull failure, sidecar OOM/crash before Turn 1) is recorded in the **`Infra Faults`** column and **requeued once**, never silently folded into `agent_failure` or silently dropped from the denominator.

### 3.2 Mandatory Wire-Level Request Audit (`request-dump-sample.json`)

In Era 4 (`ac3ee05901`), a subtle tool-schema flag silently suppressed 100% of reasoning tokens across hundreds of trials before anyone inspected raw HTTP bodies. Every hillclimb run directory (`~/.openagents/tbench/runs/<exp-id>/`) MUST capture `request-dump-sample.json` from Turn 1 & Turn 2 and assert automatically:
- `model` resolves to the exact SHA-256-pinned `Qwen4-35B-A3B` checkpoint (`psionic-qwen4-serve` `/v1/status` or `/health`),
- Thinking token cap (`thinkingCap.ts`, e.g. `256` tokens) and `<think>...</think>` + XML `<tool_call>` DFA constraints are active and non-empty,
- `cache_prompt: true` hits `Snapshot B` on Turn 2+ (`prompt_cache_hit_tokens > 0` and intra-epoch prefix invalidations `inv == 0`),
- Local marginal API spend is `$0.00` (or, for explicit hybrid delegation studies, metered via a dedicated API key—never shared interactive OAuth logins that 401/429 mid-sweep).

### 3.3 Paired Interleaved Execution (`ABBA` Anti-Drift Schedule)

Never compare Tuesday's Champion numbers against Thursday's Candidate numbers on a loaded workstation. For any Rung 2 (`tb41_dev`) or Rung 3 (`tb41_confirm`) comparison:
- Hold the **exclusive GPU evaluation mutex** (`§6.3`) so zero competing inference processes share VRAM/unified memory bandwidth.
- Pre-build all task Docker images **before** acquiring the GPU lock so `T_setup` is `< 1.5 s` container spawn rather than `300 s` `apt-get` / `cargo build` CPU contention.
- For each task $t_i$ and trial replicate $r \in \{1..k\}$, alternate order **`Champion(t_i, r) -> Candidate(t_i, r)`** on odd $(i+r)$ and **`Candidate(t_i, r) -> Champion(t_i, r)`** on even $(i+r)$ using matched deterministic seeds (`seed = hash32(task_slug, r)`), freshly reset `/app` containers, and clean `Snapshot B` sidecar slots.

---

## 4. The Five-Rung Hillclimbing Ladder & Statistical Promotion Law

Every candidate improvement ascends a strict cost-gated funnel designed to kill `> 85%` of bad ideas in under 10 minutes while giving real breakthroughs bulletproof statistical proof:

```mermaid
flowchart TD
    H["0. Pre-Register Hypothesis\n~/.openagents/tbench/claims/<exp-id>.json"] --> R0
    R0["Rung 0 — Deterministic Inner Loop (< 45 s, $0.00)\nATIF-v2.0 replayFixture + coax mutate (0 survivors) + Contamination Scan + 8-Win Smoke"]
    R0 -->|"L1 / L2.5 / L4 Weight, Quant, Sidecar or LoRA"| R05["Rung 0.5 — Zero-Docker q-agentic-eval (< 3 min)\nAgenticPPL (obsgain-easy 2-bit cap) + c2_bpb_full + Closing-Token Log-Odds"]
    R0 -->|"L3 / L5 Pure Harness, Policy or RLVR"| R1
    R05 -->|"Pass (Non-regressing c2_bpb_full & close log-odds)"| R1["Rung 1 — Canary-8 Fast Screen (~8–12 min)\ntb41_dev_canary8 (8 stratified tasks, k=1 paired)\nSPRT Early Futility Bailout if regressions - wins >= 3"]
    R05 -->|"Fail"| LOG0["Log Failure in experiment_ledger.jsonl\n& Roll Back Worktree"]
    R0 -->|"Fail"| LOG0
    R1 -->|"Net >= 0 passes OR -15% Turns/T_agent at parity"| R2["Rung 2 — Full Dev-24 + Leave-One-Out Ablation (~35–50 min)\ntb41_dev (24 tasks) + tb2_anchor12_dev + --disable-plugin check"]
    R1 -->|"Futility / Regression"| LOG0
    R2 -->|"Beats Champion on L(pi) & Pass@1"| R3["Rung 3 — Blind Confirm-15 Quarantine Gate (Judge Only)\ntb41_confirm (15 unseen tasks x k=3 = 45 paired trials)\nCh 274 4-Gate Quarantine + Exact McNemar & Cluster Bootstrap"]
    R2 -->|"No Gain / Ablation Fails"| LOG0
    R3 -->|"Promoted (All 4 Ch 274 Gates Green)"| PROM["Commit + Push New Champion to origin/main\nAppend experiment_ledger.jsonl + tbench-lessons-log.md\nEmit PQ-Signed openagents.agent-q.nip-opt.v1"]
    R3 -->|"Quarantined (Gate Failed)"| LOGQ["Atomic Rollback + Commit Negative Receipt\n& Distill Why Transfer Failed in tbench-lessons-log.md"]
    PROM -. "Major Phase / RC Cut Only" .-> R4["Rung 4 — Sealed Vault Audit\ntb41_vault (12) + tb2_vault10 (10) -> Measure Generalization Gap"]
```

> **Rung 0.5 Scope Boundary (`AP-GATE-BOUNDARY`, [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) §2.4):** Teacher-forced `AgenticPPL` (`obsgain-easy`, $\rho = +0.79$ held-out TB rank) and `c2_bpb_full` (`Tool args + 0.1 thinking` BPB) screen **pre-training architectures, continual mid-training, SFT, LoRA ranks, and weight/KV quantization** in `< 3 min` with zero Docker overhead. Never use Rung 0.5 alone to reject **RLVR (`GSPO`/`GRPO`)** or **L3 harness/symbolic ledger** candidates, which improve multi-turn action selection without moving single-pass teacher-forced NLL.

### 4.1 Unbiased Estimators & Statistical Tests

Let $N$ be the number of gradeable tasks in a split and $k$ the number of independent paired trials per task ($k = 1$ on Rung 1, $k \ge 3$ on Rung 3):

1. **Unbiased `pass@k` Estimator (Chen et al.):** When $n \ge k$ trials are run on task $i$ with $c_i$ passes:
   $$
   \widehat{\text{pass}@k}_i = 1 - \frac{\binom{n - c_i}{k}}{\binom{n}{k}}, \qquad \widehat{\text{Pass}@k} = \frac{1}{N}\sum_{i=1}^{N} \widehat{\text{pass}@k}_i
   $$
2. **Paired Discordant-Task Matrix & Exact McNemar Test:**
   Define per-task majority/mean pass indicator $y_i \in \{0,1\}$ (or trial-paired outcomes $(y_{i,r}^{\text{base}}, y_{i,r}^{\text{cand}})$) with discordant counts:
   - $n_{01} = \#\{\text{Champion FAIL},\; \text{Candidate PASS}\}$ (*rescues*)
   - $n_{10} = \#\{\text{Champion PASS},\; \text{Candidate FAIL}\}$ (*regressions*)
   Under the null hypothesis of equal capability, $n_{01} \sim \text{Binomial}(n_{01} + n_{10}, 0.5)$, with one-sided exact $p$-value:
   $$
   p_{\text{McNemar}} = \sum_{j = n_{01}}^{n_{01} + n_{10}} \binom{n_{01} + n_{10}}{j} 2^{-(n_{01} + n_{10})}
   $$
3. **Task-Cluster Paired Bootstrap ($B = 10{,}000$):**
   Because $k = 3$ trials on the *same* task are correlated, never treat $15 \times 3 = 45$ trials as 45 i.i.d. tasks! Resample **tasks** $i_1^*, \dots, i_N^* \sim \text{Uniform}\{1..N\}$ with replacement $B = 10{,}000$ times, computing paired differences $\Delta \bar{P}^{(b)}$, $\Delta \bar{T}_{\text{agent}}^{(b)}$, $\Delta \overline{\text{Turns}}^{(b)}$, and $\Delta \mathcal{L}^{(b)}$ to obtain exact cluster-robust standard errors $\hat{\sigma}_{\text{cluster}}$ and 95% percentile CIs.
4. **Expected-Total-Cost Objective $\mathcal{L}(\pi)$ (Contract 8):**
   $$
   \mathcal{L}(\pi) = C_{\text{compute}}(\pi) + \lambda_t \cdot T_{\text{agent}}(\pi) + \bigl(1 - P_{\text{pass}}(\pi)\bigr) \cdot C_{\text{fallback}}
   $$
   For `$0.00` local Agent Q ($C_{\text{compute}} = 0$), use canonical weights matching `computeExpectedTotalCostLossUnits` (`1` pass-basis-point gain outweighs latency unless latency exceeds hardware envelope ceilings, while at equal `Pass@1` a statistically significant $\ge 15\%$ reduction in `Turns` or `T_agent` with `0` regressions promotes as an **efficiency win**).
5. **Sequential Futility Stopping (SPRT / Early Bailout):**
   On Rung 1 (`tb41_dev_canary8`) or Rung 2 (`tb41_dev`), if after $\ge 6$ completed paired tasks $n_{10} - n_{01} \ge 3$ (three net regressions on previously passing tasks), **abort the sweep immediately**, reap containers, and log `"rolled_back"` (`reason: "early_futility_bailout"`).
6. **Generalization-Gap Overfitting Alarm ($\Delta_{\text{gen}}$):**
   Track $\Delta_{\text{gen}} = (\text{Cand} - \text{Base})_{\text{Dev}} - (\text{Cand} - \text{Base})_{\text{Confirm}}$. Whenever $\Delta_{\text{gen}} > +10.0\text{ pp}$ across 3 consecutive candidates, freeze Dev tuning and run an Epistemic Audit (`Archivist` role) to remove implicit `tb41_dev` overfitting.

### 4.2 Promotion Criteria (`Ch 274` 4-Gate Quarantine Applied to Terminal-Bench)

A candidate promotes to `origin/main` Champion if and only if **all four gates hold simultaneously** on `tb41_confirm` (`15` tasks $\times$ `k = 3` trials) + `tb2_anchor12_dev`:

1. **Gate 1 (`decision-v1` Capability OR Pareto Efficiency):**
   - *Capability Promotion:* $\Delta \text{Pass@1}_{\text{Confirm}} > 2\hat{\sigma}_{\text{noise}}$ (or $n_{01} - n_{10} \ge 3$ with $n_{10} \le 1$ on `tb41_confirm` and `0` regressions on `tb2_anchor12_dev`), **OR**
   - *Efficiency Promotion (at Strictly Non-Regressing `Pass@1`, $n_{01} \ge n_{10}$ and $n_{10} = 0$):* Paired 95% cluster bootstrap CI for $\Delta \mathcal{L}(\pi)$ or $\Delta T_{\text{agent}}$ is strictly negative by $\ge 15\%$.
2. **Gate 2 (`probability-v2` — `q-agentic-eval` & Calibration):** Session `Prediction Calibration (%)` (`Predict-Before-Verify` match rate) and QSA top-512 block overlap (`>= 99.5%`) do not degrade; for any L1/L2.5/L4 pre-train, mid-train, LoRA, or KV/weight quantization candidate, **`AgenticPPL`** (`obsgain-easy` 2-bit cap), **`c2_bpb_full`** (`Tool args + 0.1 thinking` BPB, `Δ <= +0.003`), and **closing-delimiter log-odds** (`Δlog_odds_close >= -0.15 nats` on `</parameter>` / `</tool_call>`) do not regress ([`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) §2 — replacing raw full-trajectory `ΔPPL`, which correlates $\rho = -0.88$ with `Terminal-Bench` due to noisy terminal stdout; exempted for pure RLVR/`GSPO` checkpoints per `AP-GATE-BOUNDARY`).
3. **Gate 3 (`Ch 234` & `#authority` Exactness):** `100%` bit-exact replay on all Class-E `exec-vm-v1` modules, `0` surviving `#authority` Coax mutants, and `0` intra-epoch `Snapshot B` prefix invalidations.
4. **Gate 4 (`ext-eval-v2` Hardware Envelope):** Fits memory/TTFT/latency budgets across `16 GB` CUDA, `36 GB` Apple Silicon, and `128 GB` Apple Silicon tiers, and passes packaged Desktop smoke (`OA_SMOKE_EXIT=1 OA_SMOKE_TBENCH=1`).

---

## 5. Forensic Autopsy Protocol & 10-Class Root-Cause Taxonomy

### 5.1 The "First Divergence Step" Rule (`first_bad_seq`)

Agents auditing `tb41_dev` failures are **forbidden from writing vague prose diagnoses** (*"the model got confused"*, *"needs better prompting"*). Every autopsy of a failed `ATIF-v2.0` trajectory MUST pinpoint:
1. **`first_bad_seq` (`integer`):** The exact step index where a well-informed human systems engineer looking at the *same* prior observations would have taken a different action.
2. **Counterfactual Action:** What single probe, Class-E call, ledger invariant, or tool guard at `first_bad_seq` would have prevented the divergence across *all tasks sharing this structure*?
3. **Primary Failure Code (`F1`–`F10`):** Assigned from the mutually-exclusive taxonomy below:

| Code | Failure Class | Observable `ATIF-v2.0` Signature | Durable Architectural Fix Layer (Allowed) | Prohibited Anti-Fix |
| :--- | :--- | :--- | :--- | :--- |
| **`F1_PREMISE_DRIFT`** | Commits at Turn 1–2 to a false hypothesis about container OS, file layout, service port, or data schema | Edits wrong config/binary or assumes missing tool without probing | **L3:** Expand container-aware `q.probe.step-zero` (`< 300 ms` read-only environment inventory) + `Distinguishing-Probe` guard | Adding task-specific hints to system prompt |
| **`F2_BLIND_MUTATION`** | Overwrites or corrupts target files/DBs before creating a minimal repro or backup | Irreversible `/app` state damage (`git`/WAL/binary corruption) | **L5 / L3:** `#authority` reversibility lattice (require read-only repro / snapshot before destructive shell commands) | Hardcoding `cp file.bak` for one task's filename |
| **`F3_EXACT_CALC_CFG`** | Hallucinates byte offsets, floating-point tolerances, regex corner cases, cryptographic encodings, or config syntax | Correct high-level plan, off-by-one / syntax / numeric verifier failure | **L2:** Compile general Class-E `exec-vm-v1` exact module (`<exec_call>`) or deterministic linter tool | Prompting "be very careful with math!" |
| **`F4_TOOL_GRAMMAR_TRUNC`** | Malformed `<tool_call>` XML, truncated large-file `write`, or failed `edit` hunk anchor | Tool error loop (`edit` mismatch / SSE cutoff / shell quoting bug) | **L1 / L3:** Tighten Ch 53 XML DFA, `edit-anchor` Class-E fuzzy line resolver, chunked write recovery (`c281756a5b`) | Raising max turns to brute-force retries |
| **`F5_EPOCH_MEMORY_LOSS`** | Forgets confirmed constraint, port, or failed approach after long tool outputs / compaction | Re-reads same files 3+ times or breaks earlier green check after Turn 10 | **L3:** `QSymbolicStateLedger` schema field + `compactionImmuneConstraints` + `toolResultPruner` | Increasing raw uncompacted context bloat |
| **`F6_PREMATURE_FINISH`** | Replies "Done!" without running an end-to-end behavioral verification matching `instruction.md` acceptance criteria | `Turns <= 4`, exits cleanly, trivial bug caught immediately by `test.sh` | **L3 / L5:** Pre-completion `goalContract.acceptanceChecks` self-verification gate (`Predict-Before-Verify` + Landmark lock) | Feeding `tests/test.sh` into the agent container |
| **`F7_DEAD_END_THRASH`** | Repeats minor variations of a falsified command/patch 4+ times without updating hypotheses | Falling `Prediction Calibration (%)` (`< 35%`), zero upward landmark delta | **L3 / L5:** `falsifiedDeadEnds` normalized signature blocker + forced Epoch Recompile (`pp4096`) into clean hypothesis | Re-introducing `FireLoop` halt (`#14373` — banned!) |
| **`F8_THINKING_TIMEOUT_BURN`** | Spends excessive tokens in `<think>` or blocks on interactive/daemon shell command (`apt`, `vim`, background server) | Turn timeout or container `agentTimeoutSec` exceeded | **L1 / L3:** Phase-adaptive `thinkingCap`, non-interactive `DEBIAN_FRONTEND=noninteractive` / PTY background process guard in `containerToolRouter` | Globally disabling reasoning (`0` thinking tokens) |
| **`F9_DOMAIN_TOOLCHAIN_GAP`** | Lacks structured workflow for recurring systems archetype (e.g. profiling `perf`/`flamegraph`, SQLite WAL surgery, CAD/mesh scripting, binary `objdump` triage) | Issues ad-hoc trial-and-error CLI flags across 15+ turns | **L3 / L4:** Domain-general Step-0 toolchain detector + Ch 247-clean `H2_ROUTING_ONLY` LoRA over synthetic/Dev traces | Memorizing `tb41` task answers |
| **`F10_INFRA_ENV_FAULT`** | Docker `ENOSPC`, missing host GPU (`gpus=1`), Colima socket drop, or sidecar restart | Non-zero harness exception / container spawn error | **Infra:** Host routing (`coderos-4080` for `gpus=1`), image cache pre-warm, disk prune watchdog (`§6.5`) | Counting infra crashes as model capability data |

---

## 6. 24/7 Around-the-Clock Multi-Agent Hillclimbing Architecture

To hillclimb continuously around the clock with multiple autonomous agents **learning from each other without colliding**, the lab separates **parallel CPU-bound cognition/coding** from **serialized interference-free GPU timing** and coordinates exclusively through **atomic local lockfiles + git-committed ledgers**.

### 6.1 Multi-Agent Topology & Five Specialized Roles

```mermaid
flowchart LR
    subgraph SharedGit["Canonical Shared Memory (origin/main)"]
        LED["baselines/experiment_ledger.jsonl\n(Wins + Rolled-Back Negatives)"]
        LES["lessons/tbench-lessons-log.md\n(LAW-TB-* & DEAD-TB-*)"]
        SPL["splits/tb41-splits.json\n(Sealed Ch 247 Partition)"]
    end

    subgraph LocalBus["Host Coordination Bus (~/.openagents/tbench/)"]
        PAR["pareto_backlog.json\n(Ranked F1–F9 Failure Clusters)"]
        CLM["claims/<cluster-id>.lock.json\n(Atomic O_EXCL + 90m TTL)"]
        GPU["scheduler/gpu-<id>.lock\n(FIFO Single-Tenant GPU Eval Mutex)"]
        IMG["Warm Docker Image Cache\n(Pre-built on 2 CPU Slots)"]
    end

    AUD["Role 1: Auditor\n(ATIF-v2.0 Failure Cartographer)"] -->|"Classifies tb41_dev failures"| PAR
    PAR --> P1["Role 2: Proposer A\n(Worktree ../oa-q-climb-a)"]
    PAR --> P2["Role 2: Proposer B\n(Worktree ../oa-q-climb-b)"]
    PAR --> P3["Role 2: Proposer C\n(Worktree ../oa-q-climb-c)"]

    LED --> P1 & P2 & P3
    LES --> P1 & P2 & P3
    P1 & P2 & P3 <-->|"Claim orthogonal cluster"| CLM
    P1 & P2 & P3 -->|"Rung 0 (<45s Replay + Mutate)"| RUN["Role 3: Runner\n(Paired ABBA Arena Broker)"]
    IMG --> RUN
    GPU <--> RUN
    RUN -->|"Rung 1–2 Winners"| JDG["Role 4: Blind Judge\n(tb41_confirm 15x3 + Ch 274)"]
    SPL --> JDG
    JDG -->|"Promote OR Log Rollback"| LED
    JDG -->|"Distill Law / Dead-End"| LES
    LED --> ARC["Role 5: Archivist\n(6h Shift Synthesis & Overfit Audit)"]
    ARC --> LES
```

| Role | Concurrency | Worktree / Scope | Exact Responsibility |
| :--- | :---: | :--- | :--- |
| **1. `Auditor`** | `1` continuous | Read-only over `~/.openagents/tbench/runs/` + Champion `tb41_dev` traces | Runs/refreshes Champion baseline on `tb41_dev`, performs `first_bad_seq` forensic autopsies (`F1`–`F10`), groups failures into orthogonal root-cause clusters, and writes ranked `~/.openagents/tbench/pareto_backlog.json`. |
| **2. `Proposer`** | `2–6` parallel | Isolated worktree `/Users/.../work/oa-q-climb-<exp-id>` per agent | Reads `experiment_ledger.jsonl` + `tbench-lessons-log.md`, claims **one unclaimed failure cluster** via atomic lockfile, writes pre-registration `hypothesis.json`, implements the fix on its own branch, and runs **Rung 0 (`< 45 s` `ATIF-v2.0` replay + unit + `coax mutate` + contamination scan)** purely on CPU without touching the GPU lock. |
| **3. `Runner`** | `1` per GPU (`M5 Max`, `coderos-4080`, etc.) | Acquires `scheduler/gpu-<host>-<idx>.lock` | Pre-warms Docker images asynchronously on CPU (`MAX_DOCKER_BUILDS = 2`), then executes Rung 1 (`tb41_dev_canary8`) and Rung 2 (`tb41_dev` + `tb2_anchor12_dev` + `--disable-plugin` ablation) under exclusive GPU access with paired `ABBA` scheduling and SPRT early futility bailout. |
| **4. `Judge`** | `1` gatekeeper | Clean detached worktree at Candidate SHA vs. `origin/main` Champion | Verifies zero Ch 247 / lexical contamination, runs blind **Rung 3 (`tb41_confirm` `15 × k=3`)**, computes `QQuarantinePromotionController` Gates 1–4 + McNemar/bootstrap stats. If **promoted**: rebases onto `origin/main`, appends `experiment_ledger.jsonl` + `tbench-lessons-log.md` + `NIP-OPT`, and pushes to `origin/main`. If **rejected**: rolls back code changes, commits **only** the negative receipt row + `DEAD-TB-*` lesson to `origin/main` so every sibling agent learns immediately. |
| **5. `Archivist`** | Every `6h` or `10` experiments | `evals/terminal-bench/{baselines,lessons}/` | Audits Dev-vs-Confirm generalization gap ($\Delta_{\text{gen}}$), merges duplicate lessons into crisp `LAW-TB-*` / `DEAD-TB-*` entries, updates `baselines/tb41-scorecard.md`, prunes orphan Docker containers/volumes, and emits clean shift-handoff summaries. |

*(Note: In smaller 1–3 agent deployments, a single autonomous `/goal` agent transitions sequentially through `Auditor -> Proposer -> Runner -> Judge`, while still obeying every lockfile, pre-registration, and ledger invariant so additional agents can join mid-flight at any moment.)*

### 6.2 Atomic Hypothesis Claim Protocol (Zero Duplicate Work)

Before writing a single line of code, every `Proposer` agent MUST:
1. Run `git fetch origin main` and read:
   - the last `50` lines of `origin/main:evals/terminal-bench/baselines/experiment_ledger.jsonl`,
   - `origin/main:evals/terminal-bench/lessons/tbench-lessons-log.md`, and
   - all active `~/.openagents/tbench/claims/*.lock.json` files (ignoring expired locks where `Date.now() > expiresAtMs` and `kill(pid, 0)` fails).
2. Acquire an exclusive claim atomically (`fs.openSync(lockPath, "wx")` / `mkdir` lock) at `~/.openagents/tbench/claims/<failure-cluster-id>.lock.json`:
   ```json
   {
     "schema": "openagents.agent-q.tbench-claim.v1",
     "expId": "exp-20261206-2330-step0-container-ports",
     "clusterId": "F1_container_listening_ports_blindness",
     "agentId": "proposer-m5max-02",
     "host": "macbook-pro-m5",
     "pid": 61420,
     "worktree": "/Users/christopherdavid/work/oa-q-climb-ports",
     "baseChampionCommit": "4980cf57be",
     "targetLayer": "L3",
     "hypothesis": "Adding <80ms /proc/net/tcp + ss/netstat + systemd/supervisor process snapshot to container Step-0 briefing eliminates blind port/service discovery turns (Turns 1-3) on web/DB/proxy tasks without hurting non-service tasks.",
     "changedSurface": "packages/agent/src/q/stepZeroAndGuards.ts",
     "claimedAtMs": 1796600000000,
     "heartbeatAtMs": 1796600000000,
     "expiresAtMs": 1796605400000
   }
   ```
3. **Orthogonal Surface Rule:** Two concurrent `Proposer` agents MUST NOT modify overlapping files in the same shift unless one is explicitly branched atop the other's promoted commit. Partition parallel proposers across orthogonal layers (e.g., Agent A on `L2` Class-E `q_exec_*.coax`, Agent B on `L3` `stepZeroAndGuards.ts`, Agent C on `L1` `thinkingCap.ts` / `qwen4ToolDfa.ts`, Agent D on `L3` `containerToolRouter.ts`).

### 6.3 Hardware Resource Broker: Parallel CPU Prep vs. Serialized GPU Timing

Running 4 concurrent `Qwen4-35B-A3B` sessions on one GPU invalidates `T_agent` comparisons and thrashes KV memory. Every host enforces strict separation:

- **Unlimited / High-Concurrency CPU Lane (No GPU Lock Needed):**
  - Reading `ATIF-v2.0` logs, writing code in isolated git worktrees, running `pnpm check:packages`, `vitest`, `coax test`, `coax mutate`, and deterministic `replayFixture.ts` (`Rung 0`).
  - Pre-building `TB 4.1` Docker images (`docker build`), bounded by `~/.openagents/tbench/scheduler/docker-build-{1,2}.lock` (`MAX_DOCKER_BUILDS = 2`) so `apt`/`pip`/`cargo` builds never starve host RAM or disk I/O.
- **Single-Tenant GPU Evaluation Lane (`~/.openagents/tbench/scheduler/gpu-<host>-<gpuIdx>.lock`):**
  - **Mandatory Pre-Queue Fast Smoke (`< 30 s`):** Any candidate touching L1/L2/L4 kernels, weights, or serving must pass an 8-window `256`-row-padded `causal_check` (`<= 4.6e-5` prefill/decode parity) + 1-turn live `<tool_call>` parse smoke *before* entering the GPU queue (eliminating the `10.1%` runtime-crash waste observed in large multi-agent swarms; [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) §5.5).
  - **Queue-Age Preservation Across Candidate Hot-Swaps (`firstQueuedAtMs`):** Each `Proposer` holds at most `1` pending FIFO ticket in `gpu-<host>-<gpuIdx>.queue.json`. If a `Proposer` spots a bug or rebases onto a newly promoted Champion while waiting in queue, hot-swapping its queued `commitSha` (after re-passing `< 30 s` smoke) **preserves `firstQueuedAtMs`** rather than resetting queue position to the back of the line (directly eliminating the `70.5%` self-cancellation queue-wait loss measured across `4,921` agent-hours in `SWE-PreTrain`).
  - Acquired **only** during active `Rung 0.5`, `Rung 1`, `Rung 2`, or `Rung 3` model inference after all task images for that slice are already warm in local `docker images`.
  - Within a single evaluation arm, `N_CONCURRENT_TRIALS = 1` is mandatory when measuring `T_agent` / TTFT / tok/s parity; `N_CONCURRENT_TRIALS = 2` is permitted *only* when `psionic-qwen4-serve` is configured with 2 pre-allocated isolated KV slots on `>= 64 GB` hosts and **both** Champion and Candidate run under the identical `N_CONCURRENT_TRIALS = 2` setting.
  - **Shadow-Verified 4-Step Stuck Rule & Honest `Pass@k` / Best-of-$N$ Reporting:** Supplement `falsifiedDeadEnds` with deterministic early termination/recompile on `4` consecutive identical `(normalized_action, normalized_observation_hash)` pairs (`McNemar p = 1.0`, `0` lost solves across `182` paired episodes). When running `k > 1` multi-rollout studies, report unbiased Chen `Pass@k` alongside any zero-cost `finish`/clean-verify-first selector (`AGENTIC_PRETRAINING_SPEC.md` §6) — never conflate `k`-sample selector scores with single-rollout `Pass@1`.
- **Multi-Host Horizontal Scaling:**
  - **`macbook-pro-m5` (`128 GB` Metal 4):** Runs `gpu-m5max-0` (`tb41` non-CUDA tasks + packaged Desktop `/tbench` E2E verification).
  - **`coderos-4080` (`16 GB` RTX 4080 CUDA, Linux `x86_64`):** Runs `gpu-rtx4080-0` **including** `gpus=1` tasks (`jax-speedrun-gpu`, `math-eval-grader`) and native `x86_64`-only tasks (`uefi-bootkit`).
  - **Remote CPU Container Hosts (`coax/remote/remote.sh`):** Offload heavy Docker environment builds, `coax mutate` sweeps, and `Oracle`/`Null` container calibrations.
  - Always record `hardwareTier` (`"m5max-128gb-metal4"`, `"rtx4080-16gb-cuda"`, etc.) in `experiment_ledger.jsonl` and **only compute paired $\Delta T_{\text{agent}}$ within the exact same `hardwareTier`**.

### 6.4 Cross-Agent Epistemic Transfer (How Agents Learn From Each Other)

Agents share knowledge through **three structured channels**—never unstructured chat walls:

1. **Before Starting (`Read-Before-Claim`):** Every agent reads `experiment_ledger.jsonl` + `lessons/tbench-lessons-log.md`. If an agent proposes an idea similar to a `DEAD-TB-*` entry, it must explicitly state in `hypothesis` **what specific confounding flaw from `DEAD-TB-*` changed** (e.g., *"Unlike `DEAD-TB-002` which injected prose hints, this change filters chunks deterministically in `Operation` code"*); otherwise the hypothesis is rejected pre-run.
2. **Upon Promotion (`Rebase-and-Compound`):** Whenever `Judge` pushes a promoted Champion to `origin/main`, active `Proposer` worktrees rebase onto the new `origin/main` before entering Rung 2/3 so every subsequent candidate stacks *on top of* the latest verified win (detecting interaction regressions early).
3. **Cross-Node Mesh (`NIP-OPT`) & Decentralized `git-bug` Forum (`Pumpkin` Pattern):** Verified promotions emit PQ-signed `openagents.agent-q.nip-opt.v1` records (`protocols/proto/coder/agent-q-nip-opt-v1.json`) mapping `workload_fingerprint -> {profile_id, lora_sha256, class_e_modules, pass_bps, cand_loss_units}` so Pylon and Desktop nodes across machines adopt winning configurations with cryptographic provenance. For multi-host swarms without a shared local `~/.openagents/tbench/` filesystem (`8–72` heterogeneous agents across `Agent Q`, `Antigravity`, `Claude`, and `Codex`), proposers push candidate branches as `<agent-id>/<exp-slug>` and replicate structured claims, autopsies, and `FRAC = 0.1` single-factor knockout tables via decentralized **`git-bug` issues** (`refs/bugs/*`, zero merge conflicts; see [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) §5.5).

### 6.5 Autonomous 24/7 Watchdogs, Timeouts & Disk Hygiene

Unattended overnight multi-agent runs WILL wedge unless strict OS/container guardrails hold (`AGENTS.md` Core Execution Hygiene):
- **Hard Timeouts Everywhere:** Every single trial carries a 3-layer timeout: per-command tool timeout (`<= 120 s`), per-task `agentTimeoutSec` from `task.toml` (capped at `600 s` on Rung 1/2 Dev sweeps unless specifically testing long-horizon ML/compilation tasks, plus `verifierTimeoutSec`), and an outer OS `timeout` wrapper + `schedule` watchdog timer (`TimerCondition: "any"`). **Zero `sleep` polling loops.**
- **Orphan Container Reaper:** At the end of every sweep (and in `Archivist` cleanup), stop and remove any container matching `oa-tbench-*` whose age exceeds `2 × maxTimeoutSec`, while **retaining built task base images** (`oa-tbench-img:*`) so `T_setup` stays `< 1.5 s`.
- **Disk Free-Space Circuit Breaker:** Before starting any Harbor/Docker batch, verify `df -Pk ~/.openagents` has **`>= 25 GB` free**. If free space drops below `25 GB`, run `docker container prune -f && docker builder prune -f --keep-storage 20GB` before continuing (preventing Era 4's `ENOSPC` false failures).

---

## 7. Recording Progress, Trajectories & Lessons Learned (3-Tier Storage Contract)

To preserve **100% scientific reproducibility** without ever repeating Era 4's `3.02 GB` git repository bloat (`#11110`), artifacts are strictly tiered:

### 7.1 Tier 1 — Git-Tracked Ledgers (`docs/agent-q/` — Always Committed, `< 5 KB / exp`)

#### A. Append-Only Experiment Ledger (`evals/terminal-bench/baselines/experiment_ledger.jsonl`)

Every Rung 1, Rung 2, or Rung 3 experiment (whether **promoted** OR **rolled back**) appends **one single-line JSON object** (backward-compatible v2 superset of existing rows):

```json
{
  "schema": "openagents.agent-q.experiment-ledger.v2",
  "expId": "exp-20261207-0115-step0-proc-ports",
  "timestamp": "2026-12-07T01:48:19.410Z",
  "phase": "Q7-TB41",
  "agentId": "proposer-m5max-01",
  "hardwareTier": "m5max-128gb-metal4",
  "championCommit": "4980cf57be",
  "candidateCommit": "a81f02c9d1",
  "tbGitCommit": "4070d6cef56a7d20cb5dc98d5e10ada88a6b9440",
  "suiteSplit": "tb41_confirm",
  "kTrials": 3,
  "failureClassTargeted": "F1_PREMISE_DRIFT",
  "targetLayer": "L3",
  "hypothesis": "Container Step-0 listening-port & active-process probe eliminates blind service discovery turns on web/DB/proxy tasks",
  "changedSurface": "packages/agent/src/q/stepZeroAndGuards.ts",
  "passAt1": 0.533,
  "basePassAt1": 0.444,
  "passAt3": 0.600,
  "infraFaults": 0,
  "turns": 5.4,
  "baseTurns": 7.1,
  "promptTokens": 412800,
  "decodeTokens": 38910,
  "tAgentSec": 48.2,
  "baseTAgentSec": 61.7,
  "tSetupSec": 1.18,
  "calibrationPct": 84.2,
  "snapshotBInvalidations": 0,
  "costUsd": 0,
  "baseLossUnits": 56217,
  "candLossUnits": 47182,
  "mcnemarRescues": 4,
  "mcnemarRegressions": 0,
  "mcnemarPValue": 0.0625,
  "ablationDisablePluginDelta": "-8.9 pp when --disable-plugin q.probe.container-services",
  "innerLoopDelta": "tb41_dev 10/23 -> 13/23 (+13.0 pp), meanTurns 7.4 -> 5.2",
  "holdoutVerdict": "promoted",
  "committedOrRolledBack": "committed",
  "atifArchiveUri": "gs://openagents-bench-artifacts/agent-q/tbench/exp-20261207-0115-step0-proc-ports.tar.zst",
  "atifManifestSha256": "9f8e7d6c5b4a392817263544536271809f8e7d6c5b4a39281726354453627180",
  "nipOptRecordId": "nip-opt-q7-tb41-m5max-001",
  "lessonRef": "LAW-TB-008"
}
```

> **Mandatory GA List Pricing Rule (Owner, 2026-12-24):** All `apiCostUsd`, `costUsd`, `costPerTaskUsd`, and prose cost citations for third-party models (`google/gemini-*`, `anthropic/claude-*`, `openai/gpt-*`) MUST be calculated strictly from **published vendor GA On-Demand list rates** (`packages/agent/src/tbench/tbenchPareto.ts` `isThirdPartyVendorGaModel` -> `BUILTIN_PRICING_RULES`), even when inference routes through `https://openagents.com/api/v1`. Never record, cite, or compare against discounted OpenAgents API / wholesale / subscription / credit prices.

#### B. Structured Scientific Lessons Registry (`evals/terminal-bench/lessons/tbench-lessons-log.md`)

Every notable empirical finding is distilled into one of two canonical record types in [`lessons/tbench-lessons-log.md`](lessons/tbench-lessons-log.md):
- **`LAW-TB-XXX` (Confirmed Generalizable Law):** Requires a `promoted` Rung 3 (`tb41_confirm`) receipt + positive leave-one-out ablation. States the **Mechanism**, **Measured Effect Size & 95% CI**, **Boundary Conditions** (when it helps vs. when it does not apply), and **Code Anchor**.
- **`DEAD-TB-XXX` (Falsified Hypothesis / Anti-Pattern):** Recorded whenever a plausible hypothesis fails Rung 1, Rung 2, or Rung 3. States **What Was Tried**, **Measured Delta / Why It Failed** (e.g., broke `Snapshot B` prefix immutability, increased thinking timeouts, helped in-sample Dev by `+12%` but scored `0%` on blind Confirm), and **What Future Agents Must Do Instead**.

#### C. Live Progression Scorecard (`evals/terminal-bench/baselines/tb41-scorecard.md`)

Maintains the chronological Champion table (`Champion #0`, `Champion #1`, ...) showing `TB41-Dev (24)`, `TB41-Confirm (15 × 3)`, `TB2-Anchor (12)`, per-domain pass rates (`Software`, `Science`, `Operations`, `ML`, `Security`, `Hardware`, `Media`), mean `Turns`, mean `T_agent`, and $\mathcal{L}(\pi)$—**never listing per-task pass/fail breakdowns for `tb41_confirm` or `tb41_vault`** so blind splits remain unspoiled.

### 7.2 Tier 2 — Local Machine Run Store (`~/.openagents/tbench/runs/<exp-id>/`)

Gitignored local directory holding full forensic artifacts for active debugging on `tb41_dev`:
- `hypothesis.json` — Pre-registered experiment manifest written *before* Rung 1 starts.
- `request-dump-sample.json` — Raw Turn-1 & Turn-2 `/v1/chat/completions` request/response envelopes.
- `trials/<task-slug>__r<k>/trajectory.atif.jsonl` — Full Harbor `ATIF-v2.0` trajectory + `q-symbolic-ledger.json` + `result.json` (`reward`, `T_agent`, `T_setup`, `exception_info`).
- `videos/<task-slug>.mp4` *(optional)* — Programmatic 1440×900 H.264 UI recording (`OA_SMOKE_TBENCH_VIDEO_PATH`) for visual milestone verification.

### 7.3 Tier 3 — Content-Addressed Cloud Archive (`gs://openagents-bench-artifacts/`)

Before pruning local `runs/<exp-id>/` directories, `Judge` / `Archivist` compresses `tb41_dev` + aggregate `result.json` summaries into a content-addressed `.tar.zst` archive uploaded to `gs://openagents-bench-artifacts/agent-q/tbench/<exp-id>.tar.zst` (recording its `atifManifestSha256` in `experiment_ledger.jsonl`). Raw `.tar.gz` / `.tar.zst` / `.mp4` / multi-megabyte `.atif.jsonl` dumps are **strictly forbidden in git**.

---

## 8. Operational Command Reference

### 8.1 Sync & Pin `TB 4.1` (`v4.1.0`) Catalog

```sh
# Ensure ~/.openagents/tbench/terminal-bench exists and pin to sealed v4.1.0 commit for controlled sweeps:
mkdir -p ~/.openagents/tbench
if [ ! -d ~/.openagents/tbench/terminal-bench/.git ]; then
  git clone https://github.com/harbor-framework/terminal-bench.git ~/.openagents/tbench/terminal-bench
fi
git -C ~/.openagents/tbench/terminal-bench fetch --depth 1 origin tag v4.1.0
git -C ~/.openagents/tbench/terminal-bench checkout 4070d6cef56a7d20cb5dc98d5e10ada88a6b9440
```

### 8.2 Rung 0 — `< 45 s` Deterministic Inner Loop, `#authority` Mutation & Contamination Check

```sh
# 1. Run Agent Q spine, Step-0, symbolic ledger, Class-E, and ATIF-v2.0 replay tests:
pnpm --dir packages/agent test

# 2. Mutate any touched #authority Coax policy to 0 surviving mutants:
./vendor/coax/coax/bin/coax mutate runtime/agent/q_authority.coax --changed origin/main --library

# 3. Verify zero task-slug contamination in packages/ and runtime/ diffs against splits/tb41-splits.json:
node --input-type=module -e '
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const splits = JSON.parse(fs.readFileSync("evals/terminal-bench/splits/tb41-splits.json", "utf8"));
const diff = execFileSync("git", ["diff", "origin/main", "--", "packages/", "runtime/", "apps/"], { encoding: "utf8" });
const added = diff.split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++")).join("\n");
const allSlugs = [
  ...Object.keys(splits.tasks),
  ...splits.splits.tb2_vault10_holdout
];
const hits = allSlugs.filter(s => added.includes(s));
if (hits.length > 0) {
  console.error("CONTAMINATION BLOCKED — task slugs found in diff:", hits);
  process.exit(1);
}
console.log("Contamination check clean across", allSlugs.length, "protected slugs.");
'
```

### 8.3 Interactive & Programmatic Single-Task Diagnosis (`tb41_dev` Only!)

```sh
# Inside OpenAgents Desktop chat composer (with live autocomplete):
#   /tbench payments-pipeline-fix
#   /tbench vf2-speedup-networkx

# Or programmatically via CLI (streams live into Desktop UI with --sync-ui, or --headless):
node apps/web/public/oa-desktop.cjs agent-q tbench payments-pipeline-fix --stream --sync-ui

# Or record a full programmatic 1440x900 H.264 MP4 video of a Dev task run:
OA_SMOKE_EXIT=1 OA_SMOKE_TBENCH=1 \
  OA_SMOKE_TBENCH_TASK=payments-pipeline-fix \
  OA_SMOKE_TBENCH_VIDEO_PATH="$HOME/.openagents/tbench/runs/payments-pipeline-fix.mp4" \
  pnpm --dir apps/desktop smoke
```

### 8.4 Harbor `0.27+` Batch Execution (`tb41_dev_canary8` / `tb41_dev` / `tb41_confirm`)

```sh
# Inspect or summarize any Harbor TB 4.1 job directory side-by-side (Champion vs Candidate):
python3 evals/terminal-bench/summarize_tb41.py \
  ~/.openagents/tbench/jobs/champ-canary8 \
  ~/.openagents/tbench/jobs/cand-canary8
```

---

## 9. Agent Hillclimb Checklist (Copy Into Every Shift)

1. **Sync & Read First:** `git fetch origin main`; read `baselines/experiment_ledger.jsonl` (tail) + `lessons/tbench-lessons-log.md` + active `~/.openagents/tbench/claims/*.lock.json`.
2. **Autopsy Before Coding:** Cite concrete `tb41_dev` `ATIF-v2.0` failures (`task_slug`, `first_bad_seq`, `F1`–`F10` code)—never guess blind.
3. **Claim & Pre-Register:** Write `~/.openagents/tbench/claims/<cluster>.lock.json` + `hypothesis.json` targeting **one orthogonal layer (`L1`–`L5`)**.
4. **Build in Isolated Worktree:** `git worktree add ../oa-q-climb-<topic> origin/main`; never touch `/Users/.../work/openagents`.
5. **Clear Rung 0 (`< 45 s`):** Unit tests + `replayFixture.ts` + `0` `#authority` surviving mutants + `0` slug/n-gram contamination hits.
6. **Acquire GPU Lock & Run Paired `ABBA`:** Pre-warm Docker images on CPU first; hold `gpu-<id>.lock` during Rung 1 (`tb41_dev_canary8`) and Rung 2 (`tb41_dev` + `--disable-plugin` leave-one-out ablation); abort early on SPRT futility ($n_{10} - n_{01} \ge 3$).
7. **Blind Quarantine Gate (`Judge`):** Run `tb41_confirm` (`15 × k=3`) without reading Confirm prompts/traces; verify all 4 **Ch 274** gates (`decision-v1`, `probability-v2`, `Ch 234`, `ext-eval-v2`).
8. **Record Truthfully & Clean Up:** Whether **promoted** OR **rolled back**, append `experiment_ledger.jsonl` + `lessons/tbench-lessons-log.md` (`LAW-TB-*` or `DEAD-TB-*`), push to `origin/main`, release lockfiles, prune dead containers, and remove temporary worktrees.
