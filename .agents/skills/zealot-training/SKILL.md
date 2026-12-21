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
   - Keep `Dion3` Gram Newton-Schulz $X X^\top$ in `float16`/`f32` (`t = 3` restart)—**never `bfloat16`**.
   - Handle zeroed 16-weight blocks and untouched special-token rows deterministically in `FeQ8` (`<= 100 MB` total artifact size; `FE_CARD_KL <= 0.001` vs `fe-f64-reference-v1`; `< 2.5 ms` Apple Silicon `P99` via `zealot-q8-simd-v1` or public `CoreML.framework` bucketed `.mlmodelc`—never private `AppleNeuralEngine.framework` in shipped Desktop).
3. **100% OpenAgents API Routing & Clean-Room Apache-2.0 Weight Fencing (`ZL-03`):**
   - Route 100% of cloud teacher and audit calls exclusively through `https://openagents.com/api/v1` (`verify:purity` clean; zero direct provider keys/endpoints).
   - Keep soft-logit distillation weights pumped into redistributed `OpenAgents/zealot-*` checkpoints strictly Apache-2.0/MIT-clean (`Qwen4-35B-A3B`, `DeepSeek-V4.1-Flash`, `Gemma 4`, plus deterministic verifier outcomes), using proprietary cloud models strictly as held-out `ZealotGate-Bench` calibration/disagreement judges unless ToS-cleared.
4. **Layer-1 Dominance & Full `/v1/systemone` Coverage (`ZL-05`):**
   - Deterministic Layer-1 blocks in `permissions.ts` / `decisionGatePolicies.ts` always dominate (`Zealot-Gate` can tighten `allow -> prompt/block`, never downgrade a hard Layer-1 block); chunk inputs `> 4,096` tokens with strided `2K` max-risk pooling (no silent `.slice()` truncation).
   - Support both fixed caste tokens (`<|q:route|>`, `<|q:safety|>`, `<|q:watchdog|>`, `<|q:redact|>`, `<|q:rsi|>`) and `state_sees_no_questions` `<|cand|>` spans so all 13 `manifest.ts` components work without fallback.
5. **Ascend the 5-Rung Rapid Funnel & Zero-Polling Execution:**
   - Screen every checkpoint/threshold on **Rung `-1`** (`< 2s` `Zealot-MicroBench`) and **Rung `0`** (`< 15s` `SO-09` `DecisionReplayFrame` counterfactual replay + `DEAD-TB-009` effort-bloat guard) before launching Docker **Rung `1`–`3`** (`run-psionic-code-tb41.mjs` paired `ABBA`).
   - Never poll long TPU jobs in a `sleep` loop; stream `experiment_ledger.jsonl` (including **all rolled-back negative ablations**) and push live milestone/telemetry updates to `/openagents/psionic-zealot`.
