---
path: /docs/psionic-code/rsi-mode
mdPath: /docs/psionic-code/rsi-mode.md
title: /rsi Mode — Recursive Self-Improvement — Psionic Code
navLabel: /rsi Mode (Self-Improvement)
group: Psionic Code
order: 45
description: "Run autonomous Recursive Self-Improvement (RSI) hillclimbing loops in Psionic Code with Champion/Challenger discipline, F1-F8 failure autopsies, L-A..L-F lever escalation, exact McNemar + bootstrap statistical promotion gates, and OpenAgents Cloud RSI-as-a-Service."
schemaType: TechArticle
keywords: psionic code rsi, recursive self-improvement, champion challenger, mcnemar, bootstrap ci, dev confirm vault, benchmark mining, openagents rsi
---
# `/rsi` Mode — Recursive Self-Improvement

**`/rsi` mode** brings OpenAgents' **Recursive Self-Improvement (RSI)** architecture directly into **Psionic Code** (`psionic-code` / `psi`). Like [`/goal` and `/persistent`]({{origin}}/docs/psionic-code/goal-and-persistent), `/rsi` drives autonomous multi-turn execution with hard budget guards — but wraps every iteration in OpenAgents' **anti-Goodhart scientific hillclimbing spine**:

- **3-split holdout hygiene (`Dev / Confirm / Vault`)** — never memorize or overfit to holdout tasks.
- **5-stage bounded RSI shifts** — *Budget Gate → Explorer Autopsy → Proposer Single-Causal Mutation → Paired Scorer/Judge → Promote Champion or Rollback*.
- **Failure-mode taxonomy (`F1..F8`) & `first_bad_seq` autopsy** — locate the earliest failing step before touching code.
- **6-lever escalation ladder (`L-A..L-F`)** — escalate systematically from prompt/context to code, policy, authority core, and sovereign LoRA when plateaus occur.
- **Exact statistical promotion gating** — exact one-sided McNemar binomial `p <= 0.05` and paired task-cluster bootstrap 95% confidence intervals (shared directly with `packages/shared/src/rsi-shift-policy.ts`).
- **Dual Local + OpenAgents Cloud execution** — run autonomous local hillclimbing on any repository (even offline on Apple Silicon Metal), or drive **OpenAgents Cloud RSI-as-a-Service** (`openagents.rsi.*` / `openagents.rsi_chat.*`) with USD credit caps and a `$5.00` account reserve floor.

## Quickstart

### Start an autonomous local RSI loop

```text
/rsi --bench "pnpm test" --cap $25 --budget 200k Cut checkout p95 latency by 35% while keeping tests green
```

Psionic Code immediately:

1. Creates and persists the loop state under `~/.openagents/psionic-code/rsi/<session-id>.json`.
2. Enables persistent multi-turn execution and injects the `<rsi_loop>` scientific hillclimbing contract into the system prompt.
3. Runs the benchmark command to establish and record the **Baseline** (`rsi_record_experiment(is_baseline: true)`).
4. Loops through bounded **5-stage RSI shifts**, recording an auditable receipt for every Challenger trial, keeping promoted Champions, and reverting regressions cleanly.
5. Displays live progress in the footer (`rsi:active 50.00%→90.00% (+40.00% · 1✓ · L-C)`).

### Guided RSI onboarding

Running bare `/rsi` with no active loop starts guided Day-Zero RSI onboarding: Psionic Code inspects your workspace, proposes a 3-split `Dev / Confirm / Vault` benchmark and reproducible verification command, and confirms your USD credit cap (`$25.00` default, `$5.00` reserve floor).

### Launch from the CLI (interactive or headless CI)

```sh
# Interactive TUI
psi --rsi "Raise eval pass rate above 90%" --rsi-bench "pnpm eval" --rsi-cap $25

# Headless NDJSON stream
psi --rsi "Cut parser latency by 30%" --rsi-bench "pnpm bench" --goal-budget 200k --headless --json

# Onboard directly to OpenAgents Cloud RSI-as-a-Service
psi --rsi "Improve support triage accuracy" --rsi-cap $40 --rsi-cloud
```

## Slash command reference

| Command | Action |
|---|---|
| `/rsi` | Show active RSI loop status, or start guided Day-Zero onboarding if none is active |
| `/rsi <objective> [flags]` | Start an autonomous local (or `--cloud`) RSI loop (`--bench "<cmd>"`, `--cap $25`, `--budget 200k`, `--lever L-C`, `--minimize`, `--cloud`) |
| `/rsi status [loop-id\|slug]` | Inspect local RSI trajectory and receipts, or query live OpenAgents Cloud status (`openagents.rsi_chat.status`) |
| `/rsi scorecard [loop-id\|slug]` | Render the auditable Markdown scorecard table (Baseline → Champion, Lever, Delta, McNemar `p`, Regressions, Hypothesis) |
| `/rsi run-shift [loop-id\|slug]` | Execute one bounded 5-stage RSI shift locally or on a Cloud loop (alias: `/rsi shift`) |
| `/rsi pause [loop-id\|slug]` | Pause autonomous shifts cleanly (also triggered automatically by `Esc`) |
| `/rsi resume [loop-id\|slug]` | Resume a paused local or Cloud RSI loop (alias: `/rsi start`) |
| `/rsi cap <$USD> [loop-id\|slug]` | Update the monthly Cloud USD credit cap (`$5.00` reserve floor preserved; USD credits only) |
| `/rsi mine [git\|atif\|support] [--path DIR] [--cloud]` | Cold-start mine a stratified 3-split `Dev / Confirm / Vault` benchmark from git commits, `ATIF-v1.8` traces, or support logs |
| `/rsi clear` | Clear the active local RSI loop for this session |

## The 5-stage shift protocol

Every autonomous shift follows the same verifiable loop:

1. **Budget & Champion Gate:** Inspect active loop state (`rsi_loop_state`), verify token budget and USD credit cap (`$5.00` reserve floor), and confirm the workspace matches the verified Champion.
2. **Explorer Autopsy (`first_bad_seq` + `F1..F8`):** Inspect real failing cases before making edits. Identify the earliest failure step (`first_bad_seq`) and classify its failure mode:
   - `F1_premise_drift` · `F2_blind_mutation` · `F3_exact_calc_cfg` · `F4_tool_grammar_trunc`
   - `F5_epoch_memory_loss` · `F6_premature_finish` · `F7_dead_end_thrash` · `F8_thinking_timeout_burn`
3. **Proposer Single-Causal Mutation (`L-A..L-F`):** Make **one** targeted, reversible change on the active lever:
   - `L-A_prompt_context` — prompts and workspace instructions
   - `L-B_skill_tool_recipe` — skills and tool recipes
   - `L-C_repo_code_harness` — repository code and harness logic (default)
   - `L-D_operator_policy` — operator policies and routing rules
   - `L-E_exact_authority_core` — `#authority` policy cores
   - `L-F_sovereign_lora` — sovereign `PQ4A` / `DQ4A` surgical LoRA adapters
4. **Paired Statistical Gate (`rsi_record_experiment`):** Evaluate the Challenger against the exact same benchmark and compute:
   - Exact one-sided McNemar binomial `p`-value (`rescuesN01` vs `regressionsN10`)
   - 10,000-iteration deterministic paired task-cluster bootstrap 95% confidence interval (when per-task `task_base_bps` / `task_cand_bps` arrays are provided)
   - Zero golden regressions and zero harness errors
5. **Promote or Roll Back:** If `verdict === "promoted"`, the Challenger becomes the new Champion and `plateauStreak` resets to `0`. Otherwise the change is rolled back cleanly and `plateauStreak` increments; after **3 consecutive plateaus**, Psionic Code recommends escalating to the next lever on the ladder.

## Built-in RSI workspace tools

Psionic Code registers four built-in tools on depth-0 sessions:

| Tool | Role |
|---|---|
| `rsi_loop_state` | Read active loop status, Baseline → Champion trajectory, lever, USD cap, and scorecard |
| `rsi_record_experiment` | Record a Baseline or Challenger trial, run the statistical Confirm gate, update Champion/plateau, and persist the receipt |
| `rsi_update_loop` | Transition status (`active`, `paused`, `blocked`, `complete`), update `benchmark_cmd`, `active_lever`, `champion_ref`, or `cloud_loop_id` |
| `rsi_cloud` | Dispatch authenticated OpenAgents Cloud RSI actions (`onboard`, `start`, `run_shift`, `status`, `pause`, `resume`, `set_cap`, `scorecard`, `mine_benchmark`) via `POST /api/v1/invoke` |

## Combining `/rsi` with `/export` ATIF traces

Every Psionic Code session can be exported as a validated, secret-redacted `ATIF-v1.8` trajectory via `/export` (saved in `~/.openagents/exports/*.atif.json` or `--jsonl` for `.atif.jsonl`), and you can feed exported ATIF traces directly into `/rsi mine atif --path ~/.openagents/exports` to cold-start new 3-split benchmarks from real coding friction.

## Next steps

- [CLI, Commands & Shortcuts]({{origin}}/docs/psionic-code/cli-and-tui-reference) — Full `/rsi`, `/export`, `/goal`, and CLI reference
- [`/goal` & `/persistent` Modes]({{origin}}/docs/psionic-code/goal-and-persistent) — General-purpose autonomous goal pursuit
- [Subagents & Delegation]({{origin}}/docs/psionic-code/subagents) — Pair `/rsi` with parallel `explore` / `plan` / `general` subagents
