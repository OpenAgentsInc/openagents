# Agent Q Fast-Path Benchmark Suite (`FastPathBench v1`)

Scientific evaluation and hillclimbing harness for the Agent Q Fast-Path & Reflex Response Engine (`docs/agent-q/FAST_PATH_RESPONSE_SPEC.md`), modeled on `docs/agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md` (`Ch 247` Exposure Firewall + `Ch 274` 4-Gate Quarantine + Paired Interleaved `ABBA` + Exact McNemar & $B=10{,}000$ Cluster Bootstrap).

## Sealed Splits (`docs/agent-q/splits/fastpath-bench-v1.json`)

- **`fp_dev_canary`** (open): Fast Rung 1 paired `ABBA` smoke (`6` Turn-1→2 live pairs) + `64` prompts across all 8 buckets.
- **`fp_dev`** (open): Full `156`-prompt dev evaluation + `FP1`–`FP8` Pareto autopsy.
- **`fp_confirm`** (**blind**, `--blind` firewall): `72` unseen prompts — only aggregate recall/hijack/latency/loss metrics are ever emitted.
- **`fp_vault`** (**sealed**): Quarterly holdout for anti-overfitting milestone audits.

## Commands

```bash
# Rung 0 (< 5s, 0 GPU): SHA-256 verification, Null calibration, fp_dev Pareto + blind fp_confirm
node --experimental-strip-types evals/fastpath-bench/run-rung0.mjs \
  --splits fp_dev_canary fp_dev fp_confirm --blind \
  --out /tmp/fp-rung0.json

# Rung 0 paired comparison (McNemar + B=10,000 bootstrap + Ch 274 gate) vs Champion JSON
node --experimental-strip-types evals/fastpath-bench/run-rung0.mjs \
  --splits fp_dev fp_confirm --blind \
  --compare /tmp/fp-champ0-rung0.json \
  --out /tmp/fp-cand-rung0.json

# Rung 1/2 Live GPU Paired Interleaved ABBA (Fast-Path OFF vs ON) on local Apple M5 Max
node --experimental-strip-types evals/fastpath-bench/run-live-abba.mjs \
  --mode fastpath_abba --split fp_dev_canary --max-pairs 6 \
  --base-url http://127.0.0.1:8093 \
  --out /tmp/fp-live-abba.json

# Leave-One-Out Prewarm Ablation (Fast-Path ON + Prewarm OFF vs ON)
node --experimental-strip-types evals/fastpath-bench/run-live-abba.mjs \
  --mode prewarm_ablation --split fp_dev_canary --max-pairs 6 \
  --base-url http://127.0.0.1:8093 \
  --out /tmp/fp-prewarm-ablation.json

# Rung 4 Real Local Transcript Replay (privacy-preserving aggregate stats only)
node --experimental-strip-types evals/fastpath-bench/run-rung4-replay.mjs \
  --max-conversations 80
```
