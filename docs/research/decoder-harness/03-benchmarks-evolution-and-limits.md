# 03 — Benchmarks, Policy Evolution & Negative Results

This document records the complete quantitative evaluation from *Your Decoder is a Harness*, the `EpistemicEvolution v0.13.0` policy search methodology across all 192 iterations, and the explicit catalog of limits and **failed interventions** that degraded strong reasoners.

---

## 1. Evaluation Protocol

- **Paired design:** Every evaluation pairs stock decoding and the harness on **identical prompts, seeds, token limits, and continuous batch sizes** on **NVIDIA B200 GPUs**, logging per-item binary outcomes for **exact two-sided paired McNemar tests**.
- **Strict dev / sealed-holdout discipline:** All automated policy search runs strictly on each model's **development half**; each frozen winner is evaluated **once** on the untouched **sealed holdout**.
- **Weight policy:** All weights stay **100% frozen** across every fast single-pass policy and on three of four peak-accuracy winners (`Qwen3.5-0.8B`, `Inkling-2-Mini`, `Qwen4-35B-A3B`). `Qwen3.5-4B` reports both frozen-weight peaks (`73.0%` adaptive, `72.1%` fast single-pass) and an optional **`0.75×` merged loop-breaking LoRA** peak (`76.2%` across two seeds).
- **Compute ledger:** **54.5 NVIDIA B200 GPU-hours** across the four core models (excluding the 192 dev search iterations):
  - `Qwen3.5-0.8B` (500 × 32K): **3.9 B200-hours** (`0.88` matched stock, `0.33` evolved harness, `1.45` hand-built profile + stock, `0.58` internal monitoring, `0.68` 4:1 holdout + stock).
  - `Qwen3.5-4B` (773 × 32K–80K): **26.0 B200-hours** (`3.58` matched stock, `2.22` evolved harness, `6.64` 2-seed stock for LoRA, `4.40` hand-built adaptive, `5.90` 2-seed LoRA, `3.23` 4:1 holdout + stock).
  - `Inkling-2-Mini` (762 high-effort): **8.3 B200-hours** (`0.92` matched stock, `0.63` evolved harness, `1.77` accuracy-prioritized + stock, `0.78` stock for 5-way, `4.19` 5-way consensus + internal probes).
  - `Qwen4-35B-A3B` (403 × 128K): **16.3 B200-hours** (`2.27` matched stock, `1.47` evolved harness, `4.62` accuracy-prioritized + stock, `2.80` stock for native Python, `3.32` native Python mode, `1.86` 4:1 holdout + stock).

---

## 2. Table 1 — Operating Points per Model (Peak vs. Fast Single-Pass Frontier)

### Peak-Accuracy Winners (Every All-Items Row `p <= 0.0091`)

| Model & Policy | Split | Items | Stock Acc | Stock Finish | Harness Acc | Harness Finish | Gain (pts) | Won / Lost | Exact McNemar `p` | B200 Task Time vs. Stock |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | :--- |
| **Qwen3.5-0.8B** *(loop-rollback single pass, 32K, frozen)* | All items | 500 | 29.6% | 40.8% | **46.4%** | 98.8% | **+16.8** | `+102 / -18` | `2.0e-15` | **`2.02×` faster** (`3.45s` vs `6.98s`) |
| **Qwen3.5-0.8B** *(peak)* | Sealed holdout | 250 | 30.0% | 40.8% | **43.2%** | 98.8% | **+13.2** | `+43 / -10` | `5.6e-6` | **`2.07×` faster** |
| **Qwen3.5-4B** *(0.75× merged LoRA, 2 seeds, weights edited)* | All items | 1,546 | 53.4% | 62.7% | **76.2%** | 96.1% | **+22.8** | `+411 / -59` | `5.6e-66` | **`1.12×` faster** (`13.74s` vs `15.46s`) |
| **Qwen3.5-4B** *(frozen: calibrated adaptive sampling)* | All items | 773 | 54.1% | 63.0% | **73.0%** | 98.1% | **+18.9** | `+164 / -18` | `1.2e-30` | `1.36×` slower |
| **Qwen3.5-4B** *(frozen adaptive)* | Sealed holdout | 386 | 45.9% | 54.4% | **71.0%** | 97.2% | **+25.1** | `+107 / -10` | `1.2e-21` | `1.38×` slower |
| **Inkling-2-Mini** *(5-way consensus, 2.17 samples/task, frozen)* | All items | 762 | 78.2% | 75.6% | **84.8%** | 100.0% | **+6.6** | `+59 / -9` | `3.9e-10` | `3.02×` slower (`11.11s` vs `3.68s`) |
| **Inkling-2-Mini** *(5-way consensus)* | Sealed holdout | 381 | 79.3% | 74.8% | **85.6%** | 100.0% | **+6.3** | `+29 / -5` | `3.9e-5` | `2.97×` slower |
| **Qwen4-35B-A3B** *(native Python + follow-up verify, 128K, frozen)* | All items | 403 | 81.9% | 96.5% | **86.8%** | 100.0% | **+5.0** | `+37 / -17` | `0.0091` | `1.19×` slower (`29.67s` vs `24.97s`) |
| **Qwen4-35B-A3B** *(native Python + verify)* | Sealed holdout | 201 | 81.1% | 95.5% | 85.1% | 100.0% | +4.0 | `+20 / -12` | `0.22` | `1.19×` slower |

### Fast Single-Pass Frontier (All 4 Models Frozen, 1 Sample/Task, Zero Tools)

| Policy & Split | Items | Stock Acc | Stock Finish | Harness Acc | Harness Finish | Gain (pts) | Won / Lost | Exact McNemar `p` | B200 Task Time vs. Stock |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | :--- |
| **Qwen3.5-0.8B**: fast single pass (all items) | 500 | 27.6% | 40.8% | **42.2%** | 98.0% | **+14.6** | `+101 / -28` | `7.0e-11` | **`2.64×` faster** (`2.38s` vs `6.30s`) |
| **Qwen3.5-0.8B**: fast single pass (sealed holdout) | 250 | 27.2% | 39.6% | **34.8%** | 96.8% | **+7.6** | `+35 / -16` | `0.011` | **`1.96×` faster** |
| **Qwen3.5-4B**: fast single pass (all items) | 773 | 53.8% | 63.8% | **72.1%** | 99.0% | **+18.2** | `+166 / -25` | `9.9e-27` | **`1.61×` faster** (`10.36s` vs `16.68s`) |
| **Qwen3.5-4B**: fast single pass (sealed holdout) | 386 | 44.6% | 54.4% | **69.7%** | 98.5% | **+25.1** | `+106 / -9` | `3.7e-22` | **`1.54×` faster** |
| **Inkling-2-Mini**: fast single pass (all items) | 762 | 78.2% | 75.6% | **81.9%** | 99.7% | **+3.7** | `+48 / -20` | `9.1e-4` | **`1.46×` faster** (`2.98s` vs `4.35s`) |
| **Inkling-2-Mini**: fast single pass (sealed holdout) | 381 | 79.3% | 74.8% | 81.9% | 99.7% | +2.6 | `+22 / -12` | `0.12` | **`1.43×` faster** |
| **Inkling-2-Mini**: accuracy-prioritized single pass | 762 | 78.2% | 75.6% | 83.3% | 99.7% | +5.1 | `—` | `—` | **`1.11×` faster** (`3.97s`) |
| **Qwen4-35B-A3B**: fast single pass (all items) | 403 | 81.9% | 95.5% | 82.1% | 100.0% | +0.2 | `+12 / -11` | `1.00` | **`1.54×` faster** (`13.17s` vs `20.27s`) |
| **Qwen4-35B-A3B**: fast single pass (sealed holdout) | 201 | 81.1% | 95.5% | 81.1% | 100.0% | 0.0 | `+4 / -4` | `1.00` | **`1.49×` faster** (`13.30s` vs `19.87s`) |
| **Qwen4-35B-A3B**: 4:1 error-weighted single pass | 403 | 81.9% | 95.3% | 82.4% | 100.0% | +0.5 | `+16 / -14` | `0.86` | **`1.63×` faster** (`12.98s` vs `21.13s`; **`1.83×`** holdout) |
| **Qwen4-35B-A3B**: accuracy-prioritized single pass | 403 | 80.4% | 95.3% | 82.9% | 96.5% | +2.5 | `—` | `—` | `1.01×` faster |

*(Aggregate across all 2,438 unique paired problems on unmodified BF16 weights: fast single-pass cuts total B200 GPU time from **7.65 to 4.66 GPU-hours (`1.64×`)** while solving **+243 more problems**, from `1,480` to `1,723`.)*

---

## 3. Table 2 — Per-Benchmark Breakdown (All 13 Suites, Peak-Accuracy Harness)

The peak harness raises accuracy on **11 of 13 benchmarks**, ties on AIME 2025 (`100.0%` under both), and slips non-significantly on Hard Reasoning for `Qwen3.5-4B` (`-3.0`, `p = 0.19`). **7 of 13** clear `p < 0.05`.

| Model | Benchmark (Token Limit) | Items | Stock Acc | Harness Acc | Gain | Exact McNemar `p` | Stock (s/task) | Harness (s/task) | Time vs. Stock |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **Qwen3.5-0.8B** (frozen) | Code Execution Tracing (32K) | 250 | 0.0% | **24.0%** | **+24.0** | `1.7e-18` | 7.96 | 3.70 | `2.15×` faster |
| **Qwen3.5-0.8B** (frozen) | Instruction Following (32K) | 250 | 59.2% | **68.8%** | **+9.6** | `0.0027` | 6.00 | 3.19 | `1.88×` faster |
| **Qwen3.5-4B** (0.75× LoRA, 2 seeds) | Code Execution Tracing (32K) | 500 | 33.2% | **88.8%** | **+55.6** | `8.1e-76` | 14.47 | 9.06 | `1.60×` faster |
| **Qwen3.5-4B** (0.75× LoRA, 2 seeds) | LiveCodeBench v6 (80K) | 350 | 31.7% | **54.0%** | **+22.3** | `3.6e-17` | 19.37 | 21.83 | `1.13×` slower |
| **Qwen3.5-4B** (0.75× LoRA, 2 seeds) | Hard Reasoning (80K) | 300 | 80.7% | 77.7% | -3.0 | `0.19` | 18.26 | 17.97 | `1.02×` faster |
| **Qwen3.5-4B** (0.75× LoRA, 2 seeds) | GPQA Diamond (80K) | 396 | 77.5% | 78.8% | +1.3 | `0.56` | 11.13 | 9.30 | `1.20×` faster |
| **Inkling-2-Mini** (5-way, frozen) | MATH-500 (3K) | 200 | 73.5% | **82.0%** | **+8.5** | `7.6e-5` | 3.27 | 7.20 | `2.20×` slower |
| **Inkling-2-Mini** (5-way, frozen) | GPQA Diamond (4K) | 198 | 71.7% | **77.8%** | **+6.1** | `0.017` | 4.74 | 20.32 | `4.29×` slower |
| **Inkling-2-Mini** (5-way, frozen) | MMLU-Pro (3K) | 200 | 80.5% | 84.0% | +3.5 | `0.092` | 3.78 | 9.11 | `2.41×` slower |
| **Inkling-2-Mini** (5-way, frozen) | HumanEval (2.5K) | 164 | 89.0% | **97.6%** | **+8.5** | `1.2e-4` | 2.76 | 7.19 | `2.61×` slower |
| **Qwen4-35B-A3B** (Python + verify) | LiveCodeBench v6 (128K) | 175 | 71.4% | 78.9% | +7.4 | `0.066` | 35.22 | 42.74 | `1.21×` slower |
| **Qwen4-35B-A3B** (Python + verify) | GPQA Diamond (128K) | 198 | 88.4% | 91.9% | +3.5 | `0.065` | 15.13 | 18.98 | `1.25×` slower |
| **Qwen4-35B-A3B** (Python + verify) | AIME 2025 (128K) | 30 | 100.0% | 100.0% | 0.0 | `1.00` | 30.16 | 24.01 | `1.26×` faster |

---

## 4. Automated Policy Evolution (`EpistemicEvolution v0.13.0`)

To avoid hand-tuning brittle thresholds per model, the authors evolved a **compact pure-Python stateful policy** per model on each benchmark's development half using **`EpistemicEvolution v0.13.0`** (from sibling repo `ShinMegamiBoson/epistemicevolution`, featuring 4-way parallel GPU evaluation and automatic deductive stall crucibles) driven by `gpt-6.3-astra`.

### Objective Function

Wave 2 uses a **symmetric log-ratio objective** that rewards proportional error reduction and speedup equally while smoothly gating speed credit if accuracy drops below stock:

$$\text{Score} = 100 \cdot \ln\!\left(\frac{\text{stock\_error} + 1}{\text{error} + 1}\right) + 100 \cdot \ln\!\left(\min(\text{speedup},\; 8)\right)$$

To test whether the discovered fast single-pass frontier was an artifact of 1:1 weighting, the authors ran **three successive waves**:
- **Wave 1:** Accuracy-first.
- **Wave 2:** `1:1` speed & error (formula above).
- **Wave 3:** `4:1` error-weighted (valuing error reduction 4× as heavily as lost speed).

### Static-Analysis Sandbox (Anti-Overfitting Contract)

Static AST analysis strictly restricts every evolved policy to an **isolated per-request state machine** reading only **general numeric decoding signals**:
- Entropy, top-1 to top-2 probability margin, thinking-close probability peaks & peak age, n-gram novelty, hesitation alarm mass, and internal model state scalars.
- **Strictly forbidden:** prompt text access, benchmark/suite names, regex rules, keyword lists, or cross-request shared mutable state.

### 3-Wave Pareto Frontier Summary (192 Complete Search Iterations on Dev)

| Model (Dev Split & Batch) | Complete Iterations | Faster & More Accurate Than Stock | Dev Stock Acc | Notable Pareto Frontier Points (Dev Acc, Speedup) | Holdout Generalization Notes |
| :--- | ---: | :---: | ---: | :--- | :--- |
| **Qwen3.5-0.8B** (250 dev, batch 48, 32K) | 65 | **64 / 65** | 28.0% | Peak (`50.8%`, `2.99×`), 4:1 winner (`50.4%`, `4.04×`) | Dev `+21.6` narrowed to `+7.6` on holdout (`34.8%` at `1.96×` / `1.89×` under 4:1); `42.6%` all-500 (`2.56×`) |
| **Qwen3.5-4B** (387 dev, batch 32, 32K–80K) | 38 | **36 / 38** | 63.0% | 4:1 winner (`75.5%`, `1.57×`), 1:1 winner (`74.4%`, `1.70×`) | **Expanded** gain on holdout (`+11.4 → +25.1` pts, `p = 3.7e-22`), GPQA `+3.0` pts on holdout; ties `72.1%` overall |
| **Inkling-2-Mini** (381 dev, batch 32, 2.5K–4K) | 43 | **38 / 43** | 77.2% | Selective 3-way (`84.8%`, `0.38×`), Wave 1 (`82.7%`, `1.10×`), 1:1 & 4:1 winner (`81.9%`, `1.50×`), Fastest (`77.4%`, `1.75×`) | 1:1 winner stayed undefeated across 19 new 4:1 evals; traded `-1.0` GPQA (`-6.1` holdout) for `+9.1` HumanEval & `+7.0` MATH-500 |
| **Qwen4-35B-A3B** (202 dev, batch 24, 128K) | 46 | **4 / 46** | 82.7% | Native Python+verify (`85.6%`, `0.71×`), 4:1 winner (`84.2%`, `1.46×`), 1:1 winner (`83.2%`, `1.58×`), Fastest (`79.2%`, `2.46×`) | Stock already finishes `95.5%`; 4:1 winner hit `82.4%` all-403 at `1.63×` faster (`1.83×` holdout, `80.6%` vs `81.1%`) |
| **Total** | **192** | **142 / 192** | — | — | `138 / 146` on first three models; `4 / 46` on Qwen4 |

---

## 5. Limits & Negative Results Catalog (Do Not Repeat These!)

The paper transparently documents **every tempting intervention that backfired** during development before holdouts were opened. These are arguably the highest-value engineering warnings for OpenAgents:

| Tempting Intervention | What Actually Happened | Root Cause |
| :--- | :--- | :--- |
| **Early thinking cutoffs + active native Python turns (`Qwen4`)** | **Dropped accuracy by `5` to `10` points** below unclipped tool decoding | Cutting `<think>` mid-tool-loop starves the model before it can interpret Python stdout/errors |
| **Hard-masking the native tool-call token at tool limit (`Qwen4`)** | **Degraded accuracy by `> 10` points** | Abruptly zeroing a token the model expects structurally breaks its post-tool reasoning distribution; instead, **issue a native limit notice** inside the tool output |
| **Short-window repetition penalties (`Qwen3.5-0.8B`)** | **Hid loops from rewind detectors and inflated output length `6×`** | Penalizing recently seen tokens causes the model to *paraphrase* its loop endlessly, defeating verbatim/n-gram loop detection while wasting 6× more tokens |
| **Mid-trace semantic-graph rewinds (`Qwen4`, `Inkling`)** | **Broke valid derivations** | Strong reasoners revisit earlier lemmas/variables legitimately; rewinding on semantic similarity destroys valid backtracking proofs |
| **Synthetic tool-card prompts (`Qwen4`)** | **Degraded unprompted accuracy below native tool schemas** | Injecting custom prompt-level tool formatting competes with the model's post-trained native tool-calling syntax |
| **Keying branching on mapped metacognitive MoE router experts (`Inkling`)** | `+4/-0` on dev → **`+1/-2` on holdout** (`34/41 → 33/41`) | Individual MoE expert IDs (`L13.E73`, `L13.E126`, `L15.E56`, `L17.E84`, `L20.E80`) overfit dev prompt distributions |
| **Custom step controls / doubled limits under continuous batching** | `Qwen4` segmented vLLM decoding (`35–52s/task`); `Inkling` 3-way with 2× limit dropped to `0.38×` speed | Per-token Python hooks break async vLLM CUDA graphs; doubling max length halves effective CUDA batch width |
| **Expecting harness to invent missing capability (`Qwen3-8B` control)** | `62.6% → 62.2%` (`p = 0.74`), only `-4.9%` GPU time | When stock decoding already finishes `98.5%` cleanly, single-pass decoding cannot lift the model's intrinsic knowledge/reasoning ceiling |

Also note statistical noise bounds: **single-seed sampling noise sits near `±2` to `3` percentage points** on `~201`-item holdout splits.
