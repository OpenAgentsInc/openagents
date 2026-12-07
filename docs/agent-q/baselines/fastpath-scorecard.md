# Agent Q Fast-Path — `FastPathBench v1` Live Hillclimbing Scorecard

**Harness & Commands:** [`evals/fastpath-bench/README.md`](../../../evals/fastpath-bench/README.md)  
**Sealed Ch 247 Splits:** [`../splits/fastpath-bench-v1.json`](../splits/fastpath-bench-v1.json) (`SHA-256: f6c819bbc1da686df26e43a994b35d46055463ec2bb2a4920eb8015d83e4fa10`)  
**Append-Only Receipts:** [`fastpath-experiment-ledger.jsonl`](fastpath-experiment-ledger.jsonl)  
**Distilled Laws & Dead Ends:** [`../lessons/fastpath-lessons-log.md`](../lessons/fastpath-lessons-log.md)

> **Blind Split Anti-Spoiler Rule (Ch 247):** Never record per-prompt pass/fail rows or prompt text for **`fp_confirm`** (`72` blind cases) or **`fp_vault`** (`16` sealed cases) in this scorecard — report only aggregate split/bucket rates, statistical tests, and composite loss $\mathcal{L}_{\text{FP}}(\pi)$.

---

## 1. Champion Progression Table (Rung 0 + Blind `fp_confirm` Gate)

| Gen | Date (UTC) | Commit | `fp_dev` Recall (`146`) | **Blind `fp_confirm` Recall (`72`)** | `FP Hijacks` (`dev` / `confirm`) | `R0 p99` (ms) | `R1 p95 / p99` (ms) | `Leaks / Crypto` | $\mathcal{L}_{\text{FP}}$ (`dev` / `confirm`) | Statistical Gate vs. Prev | Key Promoted Delta |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :--- |
| **Null** | `2026-12-07` | *Disabled* | `0.0%` | `0.0%` | `0 / 0` | — | — | `0 / 0` | `24,700` *(canary)* | Day-Zero Calibration (`nullOk: true`) | Pure LLM baseline (`17,700 ms` cold TTFT reference) |
| **Champion #0** | `2026-12-07` | `1e6e00ed8b` | `76.92%` (`R0 76.1% / R1 78.1%`) | `48.57%` (`R0 55.0% / R1 40.0%`) | `1 / 0` | `0.25` | `21.85 / 24.60` | `0 / 0` | `113,565 / 17,776` | Baseline (`0` hijacks across `213` real Rung 4 prompts) | Initial Waves F0–F5 catalog; exposed `FP3` bare `"status?"` mid-task hijack & `28.4 pp` dev→confirm generalization gap |
| **Champion #1** | `2026-12-07` | *Cycle 1* | **`100.0%`** (`R0 100% / R1 100%`) | **`88.57%`** (`R0 85.0% / R1 93.3%`) | **`0 / 0`** | **`0.20`** | **`33.68 / 33.68`** | **`0 / 0`** | **`8,247 / 10,582`** | **PROMOTED (Ch 274)**: blind `fp_confirm` `+40.0 pp`, `14` rescues / `0` regressions, **McNemar $p = 0.000061$**, 95% CI `[+11.11%, +29.17%]` | Eliminated `FP3` (`git_status` token duplication), generalized matchers to `intent_bag`, and added `0.08 ms` direct `.git/HEAD` reads (`R1 p99` `182 ms → 33.7 ms`) |

---

## 2. Live GPU Paired Interleaved `ABBA` Verification (`psionic-qwen4-serve`, `$0.00`)

Measured on **`m5max-128gb-metal4`** (`127.0.0.1:8093`, `Qwen4-35B-A3B-Q4_K_M`, `fp_dev_canary` `6` Turn-1 → Turn-2 live coding pairs, zero contention with `coderos-4080`'s TB 4.1 lock):

| Metric | Arm A (`Fast-Path OFF`, Cold LLM) | Arm B (`Fast-Path ON`, Champion) | Delta (`B - A`) & $B=10{,}000$ 95% CI |
| :--- | :---: | :---: | :--- |
| **Turn-1 TTFT Mean** | `10,650.5 ms` (`p50 = 10,204 ms`) | **`13.34 ms`** (`R0: 0.17–1.39 ms`, `R1: 38.1–38.8 ms`) | **`798.4×` faster**, 95% CI **`[-11,608.9 ms, -9,640.6 ms]`** |
| **Total 2-Turn Wall Time** | `37,831.8 ms` (`p50 = 31,412.6 ms`) | **`14,519.8 ms`** (`p50 = 11,725.5 ms`) | **`-23,312.0 ms` (`-61.6%`, `2.61×`)**, 95% CI **`[-32,058.5 ms, -16,891.9 ms]`** |
| **Turn-2 Live Coding `Pass@1`** | `2 / 6` | **`4 / 6`** (`2` rescues / `0` regressions) | Non-inferior (`McNemar p = 0.25`, `0` regressions) |
| **`Snapshot B` Invalidations** | `0` | **`0`** | Clean prefix preservation (`0` invalidations) |
| **Composite Loss $\mathcal{L}_{\text{FP}}(\pi)$** | `10,651` | **`13`** | **`-10,638`** |

---

## 3. Next High-Leverage Hillclimbing Targets

1. **Cycle 2 — True Byte-Identical `Snapshot A` Background Prewarm (`LAW-FP-002`):** Live `ABBA` revealed that a tiny dummy prewarm prompt does not hit OpenCode's `~3.3K`-token `Snapshot A` KV prefix, leaving a `+2.5 s` deferred prefill on Turn 2 (`~9.8 s` vs `~6.0 s` warm Turn 2). Prewarming the exact OpenCode `Snapshot A` prefix after R0/R1 will collapse Turn-2 TTFT too.
2. **Cycle 3 — Cross-Hardware Blind Rung 3 on `coderos-4080`:** Once `gpu-rtx4080-0.lock` clears from TB 4.1 Blind Judge Rung 3, run `run-live-abba.mjs --base-url http://100.74.238.61:8093` to capture Tailscale split-inference cold-GPU speedup receipts alongside Apple M5 Max.
3. **Cycle 4 — Opt-In R2 `Judgment` Micro-Classifier (`Q-Inkling`/`Olmicro`):** Close the remaining `11.43%` blind `fp_confirm` paraphrase misses (`4` cases) while enforcing `QFP_R2_MIN_CONFIDENCE_BPS >= 9200` and `0` hijacks.
