---
name: agent-q-tbench-hillclimb
description: >-
  Use when hillclimbing, benchmarking, autopsying, or running multi-agent
  autonomous improvement loops for Agent Q on Terminal-Bench (TB 4.1 & TB 2.0),
  recording experiment_ledger.jsonl receipts, or updating tbench-lessons-log.md.
---

# Agent Q Terminal-Bench Scientific Hillclimbing Workflow

Read the canonical specification before running or modifying any Agent Q Terminal-Bench experiment:
- **Master Hillclimbing Spec:** [`docs/agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../../docs/agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md)
- **Sealed Ch 247 Task Splits (`TB 4.1 v4.1.0` + `TB 2.0`):** [`docs/agent-q/splits/tb41-splits.json`](../../../docs/agent-q/splits/tb41-splits.json)
- **Append-Only Experiment Ledger:** [`docs/agent-q/baselines/experiment_ledger.jsonl`](../../../docs/agent-q/baselines/experiment_ledger.jsonl)
- **Empirical Laws & Dead-Ends Registry:** [`docs/agent-q/lessons/tbench-lessons-log.md`](../../../docs/agent-q/lessons/tbench-lessons-log.md)

## Non-Negotiable Rules (Every Shift, Every Agent)

1. **Read & Claim Before Coding:**
   - `git fetch origin main` and read the tail of `docs/agent-q/baselines/experiment_ledger.jsonl`, all of `docs/agent-q/lessons/tbench-lessons-log.md` (`LAW-TB-*` & `DEAD-TB-*`), and active `~/.openagents/tbench/claims/*.lock.json`.
   - Acquire an atomic claim lock (`~/.openagents/tbench/claims/<cluster-id>.lock.json`, 90m TTL) on **one orthogonal root-cause cluster (`F1`–`F9`) and one architectural layer (`L1`–`L5`)** before editing in an isolated worktree (`../oa-q-climb-<topic>`).
2. **Strict Ch 247 Three-Split Firewall (`splits/tb41-splits.json`):**
   - **`tb41_dev` (`24` tasks, `tb41_dev_canary8` `8` tasks):** Full `ATIF-v1.8` trajectory autopsy (`first_bad_seq` + `F1`–`F10` classification) permitted; reading `solution/solve.sh` to craft heuristics is forbidden.
   - **`tb41_confirm` (`15` blind tasks × `k=3` paired trials):** Run **only** as the blind Rung 3 promotion gate. Never read `instruction.md`, container files, or reasoning traces from `tb41_confirm` or `tb41_vault` (any accidental exposure must be immediately logged in `burnedToInSample`).
   - **`tb41_vault` (`12` tasks) + `tb2_vault10_holdout` (`10` tasks):** Sealed milestone-only holdout.
3. **Ascend the Five-Rung Funnel & Respect the GPU Mutex:**
   - **Rung 0 (`< 45 s`, CPU-only):** Pass unit tests + `replayFixture.ts` + `coax mutate` (`0` surviving `#authority` mutants) + lexical/slug contamination check against `tb41-splits.json`.
   - **Pre-Warm Docker Images on CPU (`MAX_DOCKER_BUILDS = 2`)** *before* acquiring `~/.openagents/tbench/scheduler/gpu-<host>-<idx>.lock`.
   - **Rung 1 (`tb41_dev_canary8`) -> Rung 2 (`tb41_dev` + `tb2_anchor12_dev` + `--disable-plugin` ablation) -> Rung 3 (`tb41_confirm` `15 × 3` paired `ABBA` + Ch 274 4-Gate Quarantine):** Abort early on SPRT futility ($n_{10} - n_{01} \ge 3$). Separate `Infra Faults` and `gpus=1` host-routing (`coderos-4080` for `jax-speedrun-gpu`, `math-eval-grader`) from `agent_failure`.
4. **Log Both Wins and Rolled-Back Negatives:**
   - Append **every** executed Rung 1–3 experiment (including rolled-back failures!) to `docs/agent-q/baselines/experiment_ledger.jsonl` and distill `LAW-TB-XXX` or `DEAD-TB-XXX` into `docs/agent-q/lessons/tbench-lessons-log.md`. Never commit raw `.atif.jsonl` / `.tar.zst` / `.mp4` archives to git (offload to `gs://openagents-bench-artifacts/`).
