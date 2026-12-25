---
name: zealot-training
description: >-
  Use when implementing, pretraining, midtraining, distilling, quantizing (FeQ8),
  benchmarking, or wiring Zealot from-scratch specialist encoders (zealot-base-96m,
  zealot-gate-96m-q8-v1, Zealot-Watchdog, Zealot-Redact, Zealot-Select, Zealot-Span)
  and Phase-2 Dragoons across OpenAgentsInc/psionic and OpenAgentsInc/openagents.
---

# Zealot From-Scratch Training & TB 4.1 Evaluation Discipline

Read the canonical specifications before touching any Zealot tokenizer, corpus, `.coax` kernel/graph, teacher pipeline, or `PsionicEngine` gate:
- **Master Blueprint (`ZL-00`–`ZL-05` & `SO-09`):** [`docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md`](../../../docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md) & [`docs/psionic/delegation/zealot-v1-6lanes/README.md`](../../../docs/psionic/delegation/zealot-v1-6lanes/README.md)
- **Terminal-Bench 4.1 Hillclimbing Law & Splits:** [`evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`evals/terminal-bench/splits/tb41-splits.json`](../../../evals/terminal-bench/splits/tb41-splits.json)
- **Darklit v2 UI Contract (`ZealotEvalWorkbench`):** [`docs/design/DESIGN-BIBLE.md`](../../../docs/design/DESIGN-BIBLE.md)

## Non-Negotiable Invariants

1. **Decontaminate First (`ZL-00` / Ch 247 Firewall):**
   - Never pack or train on any shard until `contaminate.coax` (`ExposureLedger`) emits a signed `0`-leak receipt (exact SHA-256 + 13-gram MinHash `Jaccard >= 0.50` + repo/commit ancestry) against `tb41_dev`, `tb41_confirm`, `tb41_vault`, `TB 2.0`, SWE-bench Verified/Pro, LiveCodeBench, SciCode, CyberGym, and `evals/`.
   - Never read prompts, container paths, or `ATIF-v2.0` traces from `tb41_confirm` or `tb41_vault` (in code or in `ZealotEvalWorkbench` UI).
2. **Coax `#authority` & Numerical Exactness (`ZL-01` / `ZL-04`):**
   - Every touched `#authority` `.coax` file (`fast-encoder.coax`, `contaminate.coax`, `zealot-distill.coax`, `olmicro-sidecar.coax`) must pass `coax test` and `coax mutate FILE --changed origin/main` with **`0` surviving mutants**.
   - Keep `Dion3` Gram Newton-Schulz $X X^\top$ in `float16`/`f32` (`t = 3` restart, `ZEALOT_DION3_COEFFS = [(3.75, -5.25, 2.5), (1.875, -1.25, 0.375), (1.875, -1.25, 0.375)]` + `MeqMuon` row equilibration + `u*w >= 0` cautious WD)—**never `bfloat16`**.
   - **Incremental `StableHLO` Authoring (`<= 200` lines/turn):** Never emit a 1,000-line forward+VJP+`Dion3` `StableHLO` string module in one monolithic turn (triggers `5m0s` thinking-stream timeouts). Build and `#test` modular private functions (`@zealot_emb_gather`, `@zealot_emb_scatter_add`, `@zealot_apply_rope` with `@main`-precomputed `%rope_cos`/`%rope_sin`, `@zealot_layer_fwd_bwd` over a single flat `f32` master-weight vector, `@zealot_dion3_head_ns`) using the canonical 2D `stablehlo.gather` (`offset_dims=[1], collapsed_slice_dims=[0], start_index_map=[0], index_vector_dim=1`) and `stablehlo.scatter` (`update_window_dims=[1], inserted_window_dims=[0], scatter_dims_to_operand_dims=[0], index_vector_dim=1`) forms in `docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md` §5.2.
   - Handle zeroed rows/blocks deterministically in symmetric `FeZealotQ8` (`c == -128` refused, `94.57M` `GQA 12:2` = `95.19 MB <= 100 MB` disk; `FE_CARD_KL <= 0.001` vs `fe-f64-reference-v1`; `< 2.5 ms` Apple Silicon `P99` via `zealot-q8-simd-v1` or public `CoreML.framework` bucketed `.mlmodelc`—never private `AppleNeuralEngine.framework` in shipped Desktop).
3. **100% OpenAgents API Routing & Clean-Room Apache-2.0 Weight Fencing (`ZL-03`):**
   - Route 100% of cloud teacher and audit calls exclusively through `https://openagents.com/api/v1` (`verify:purity` clean; zero direct provider keys/endpoints).
   - Keep soft-logit distillation weights pumped into redistributed `OpenAgents/zealot-*` checkpoints strictly Apache-2.0/MIT-clean (`openagents/pq4a` [`Qwen4-35B-A3B`], `openagents/psionic-deepseek-v41-1214`, `Gemma 4`, plus deterministic verifier outcomes), using proprietary cloud models (`google/gemini-4-{carbon,neon}`) strictly as held-out `ZealotGate-Bench` calibration/disagreement judges. Resolve `await loadValidOpenAgentsAuth()` (`Promise`, not `Effect`) once before batch fan-out and pass `chat_template_kwargs: { thinking: false, enable_thinking: false }` on 4-item JSON teacher batches (`~4.6s`/batch).
4. **Layer-1 Dominance & Full `/v1/systemone` Coverage (`ZL-05`):**
   - Deterministic Layer-1 blocks in `permissions.ts` / `decisionGatePolicies.ts` always dominate (`Zealot-Gate` can tighten `allow -> prompt/block`, never downgrade a hard Layer-1 block); chunk inputs `> 4,096` tokens with strided `2K` max-risk pooling (no silent `.slice()` truncation).
   - Support both fixed caste tokens (`<|q:route|>`, `<|q:safety|>`, `<|q:watchdog|>`, `<|q:redact|>`, `<|q:rsi|>`) and `state_sees_no_questions` `<|cand|>` spans so all 13 `manifest.ts` components work without fallback.
5. **Ascend the 5-Rung Rapid Funnel & Zero-Polling Execution:**
   - Screen every checkpoint/threshold on **Rung `-1`** (`< 2s` `Zealot-MicroBench`) and **Rung `0`** (`< 15s` `SO-09` `DecisionReplayFrame` counterfactual replay + `DEAD-TB-009` effort-bloat guard) before launching Docker **Rung `1`–`3`** (`run-psionic-code-tb41.mjs` paired `ABBA`).
   - Never poll long TPU jobs in a `sleep` loop; stream `experiment_ledger.jsonl` (including **all rolled-back negative ablations**) and push live milestone/telemetry updates to `/openagents/psionic-zealot`.
   - Always prefix unattended `gcloud compute ssh` / `gcloud storage` commands with `CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops` (`oa-tpu-ops@openagentsgemini.iam.gserviceaccount.com`, key at `~/work/.secrets/oa-tpu-ops.json`, never print/commit) so Google Workspace OAuth expiry never interrupts multi-day Ironwood/GCS runs (see `DEPLOY.md` §3.1). On TPU VMs, invoke `gcloud` with a clean env (`env -i PATH=/snap/bin:/usr/bin:/bin HOME=/root /snap/bin/gcloud`) so Python venvs never break snap `gcloud`.

## `ZP-04` Pretraining Speedrun Funnel & One-Shot Operator Protocol (`#15029`)

Before spending full `zealot-base-96m-v2` or Phase-2 `Dragoon` (`140M–800M`) TPU/Blackwell compute on any optimizer, schedule, mixture, or architecture change, run the 3-tier `CompleteP`-matched `zealot-probe-15m` funnel (`zealot.pretrain-speedrun.v1`):

1. **Progressive `1 -> 3 -> 8` Trial Dial (`evals/zealot-gate/run-pretrain-speedrun.ts`):**
   - **Stage A (`n = 1`, seed `0xC0FFEE`):** Always execute the **complete miniature `WSD` schedule** (`warmupSteps + stableSteps + decaySteps === totalSteps`, `decaySteps > 0`) because `Dion3` cautious WD, `EMA`, and `1 - sqrt(progress)` cooldown curves cross in the final `20%` of steps. Never reject an idea on a sub-`sigma` single-trial delta (`sigma ~ 0.001–0.002` BPB).
   - **Stage B (`n = 3`, seeds `0xC0FFEE + 0..2`):** Confirm survivors across 3 seeds and compose mutually orthogonal sub-bar improvements (disjoint axes and knob keys, e.g. `+0.0008` BPB each) into a combined `stack:...` candidate branch.
   - **Stage C (`n = 8`, seeds `0xC0FFEE + 0..7`) & Frozen Verifier (`evals/zealot-gate/verify-pretrain-record.ts`):** Promotion requires passing the read-only verifier with **all 8 fixed seeds** (`0xC0FFEE + 0..7`, zero dropped or cherry-picked trials), `completedSteps === totalSteps`, `mean_8(cand_bpb) < mean_8(ctl_bpb) - 3.09 * sigma_ctl / sqrt(8)` (`one-sided p < 0.001`, unbiased `ddof = 1` sample `sigma_ctl`), and `mean_8(cand_step_ms) <= mean_8(ctl_step_ms)`:
     ```sh
     bun evals/zealot-gate/run-pretrain-speedrun.ts --manifest <campaign.json> --out-record /tmp/cand-stagec.json
     bun evals/zealot-gate/verify-pretrain-record.ts --record /tmp/cand-stagec.json
     ```
   - **Append-Only Experiment Ledger:** Every screened, stacked, rejected, and promoted run (positive **and** negative) is appended to `evals/zealot-gate/pretrain_speedrun_ledger.jsonl`.
2. **One-Shot Non-Polling Cluster Operator (`evals/zealot-gate/monitor-zealot-run.ts`):**
   - Schedule periodic check-ins every `30–60` minutes via `/schedule` cron (**never** `sleep` loops; `--watch`/`--poll` are refused).
   - Each one-shot invocation reads `{run_dir}/configs/latest/`, `{run_dir}/metrics.jsonl`, PJRT host liveness (`host-status.json` / exit codes), and GCS checkpoint sync timestamps (`gcs-sync.json` / `latest-checkpoint.txt`), classifying cluster health as `Healthy | Degraded | Down`:
     - **Goodput:** `achieved_step_tokens / wall_clock_capacity` vs `>= 90%` target.
     - **Stability & Skew:** Sequential `grad_norm` z-score spikes (`z >= 3.0`), `skipped_steps` delta, `raw` vs `ema` BPB divergence, `step0Loss` vs `ln(32768) = 10.3972 +- 0.05`, and multi-host straggler skew (`max / median <= 1.15x`).
     - **Spot Preemption Recovery:** Detects exit `130` (`spot_preempted_exit_130`), appends a non-destructive structured Markdown block (`Step`, `Health`, `Progress: raw/ema BPB`, `Stability`, `Throughput/Goodput`, `Notes`) to `{run_dir}/STATUS.md`, and resumes from the latest verified checkpoint + cached PJRT executable when `--auto-resume-preempted` is explicitly passed:
     ```sh
     bun evals/zealot-gate/monitor-zealot-run.ts --run-dir <run_dir> [--auto-resume-preempted] [--sync-project-json <project.json>]
     ```
