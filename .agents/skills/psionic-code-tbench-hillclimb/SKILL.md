---
name: psionic-code-tbench-hillclimb
description: >-
  Use when hillclimbing, benchmarking, autopsying, or running multi-agent
  autonomous improvement loops for Psionic Code on Terminal-Bench (TB 4.1 & TB 2.0),
  recording experiment_ledger.jsonl receipts, or updating tbench-lessons-log.md.
---

# Psionic Code Terminal-Bench Scientific Hillclimbing Workflow

Read the canonical specification before running or modifying any Psionic Code Terminal-Bench experiment:
- **Master Hillclimbing Spec:** [`evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md)
- **Psionic Code TB 4.1 Strategy:** [`apps/psionic-code/docs/06-terminal-bench-41-strategy.md`](../../../apps/psionic-code/docs/06-terminal-bench-41-strategy.md)
- **Sealed Ch 247 Task Splits (`TB 4.1 v4.1.0` + `TB 2.0`):** [`evals/terminal-bench/splits/tb41-splits.json`](../../../evals/terminal-bench/splits/tb41-splits.json)
- **Append-Only Experiment Ledger:** [`evals/terminal-bench/baselines/experiment_ledger.jsonl`](../../../evals/terminal-bench/baselines/experiment_ledger.jsonl)
- **Empirical Laws & Dead-Ends Registry:** [`evals/terminal-bench/lessons/tbench-lessons-log.md`](../../../evals/terminal-bench/lessons/tbench-lessons-log.md)

## Non-Negotiable Rules (Every Shift, Every Agent)

1. **Read & Claim Before Coding:**
   - `git fetch origin main` and read the tail of `evals/terminal-bench/baselines/experiment_ledger.jsonl`, all of `evals/terminal-bench/lessons/tbench-lessons-log.md` (`LAW-TB-*` & `DEAD-TB-*`), and active `~/.openagents/tbench/claims/*.lock.json`.
   - Acquire an atomic claim lock (`~/.openagents/tbench/claims/<cluster-id>.lock.json`, 90m TTL) on **one orthogonal root-cause cluster (`F1`–`F9`) and one architectural layer (`L1`–`L5`)** before editing in an isolated worktree (`../oa-psi-climb-<topic>`).
2. **Strict Ch 247 Three-Split Firewall (`evals/terminal-bench/splits/tb41-splits.json`):**
   - **`tb41_dev` (`24` tasks, `tb41_dev_canary8` `8` tasks):** Full `ATIF-v2.0` trajectory autopsy (`first_bad_seq` + `F1`–`F10` classification) permitted; reading `solution/solve.sh` to craft heuristics is forbidden.
   - **`tb41_confirm` (`15` blind tasks × `k=3` paired trials):** Run **only** as the blind Rung 3 promotion gate. Never read `instruction.md`, container files, or reasoning traces from `tb41_confirm` or `tb41_vault` (any accidental exposure must be immediately logged in `burnedToInSample`).
   - **`tb41_vault` (`12` tasks) + `tb2_vault10_holdout` (`10` tasks):** Sealed milestone-only holdout.
3. **Ascend the Five-Rung Funnel & Respect the GPU Mutex:**
   - **Rung 0 (`< 45 s`, CPU-only):** Pass `pnpm --dir apps/psionic-code check && pnpm --dir apps/psionic-code test:dev && pnpm --dir apps/psionic-code verify:purity` + lexical/slug contamination check against `tb41-splits.json`.
   - **Pre-Warm Docker Images on CPU (`MAX_DOCKER_BUILDS = 2`)** *before* acquiring `~/.openagents/tbench/scheduler/gpu-<host>-<idx>.lock`.
   - **Rung 1 (`tb41_dev_canary8`) -> Rung 2 (`tb41_dev` + `tb2_anchor12_dev`) -> Rung 3 (`tb41_confirm` `15 × 3` paired `ABBA` + Ch 274 4-Gate Quarantine):** Run via `evals/terminal-bench/run-psionic-code-tb41.mjs` (`--conditions=psionic-dev-tbench`) or `scripts/gcp-tbench-fleet/dispatch-sweep.sh`; abort early on SPRT futility ($n_{10} - n_{01} \ge 3$).
4. **Log Both Wins and Rolled-Back Negatives:**
   - Append **every** executed Rung 1–3 experiment (including rolled-back failures!) to `evals/terminal-bench/baselines/experiment_ledger.jsonl` and distill `LAW-TB-XXX` or `DEAD-TB-XXX` into `evals/terminal-bench/lessons/tbench-lessons-log.md`. Never commit raw `.atif.jsonl` / `.tar.zst` / `.mp4` archives to git (offload to `gs://openagents-bench-artifacts/`).
5. **Published Vendor GA List Pricing ONLY (Zero Discounted Gateway Prices):**
   - Although all Google/Gemini inference routes through `https://openagents.com/api/v1`, every `apiCostUsd`, leaderboard row, target cost threshold, `experiment_ledger.jsonl` entry, lesson log, and chat/report summary MUST use **published vendor GA On-Demand list rates** (`Neon`: `$3.00/$0.15/$15.00`, `Carbon`: `$4.00/$0.20/$20.00`, `Helium`: `$1.50/$0.075/$7.50` per `1M` enforced by `isThirdPartyVendorGaModel` in `packages/agent/src/tbench/tbenchPareto.ts`). NEVER report, cite, or compare against discounted OpenAgents API / `/api/v1/models` catalog / subscription prices.
