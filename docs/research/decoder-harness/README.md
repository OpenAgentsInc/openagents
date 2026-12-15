# Your Decoder is a Harness (`LookAtMyQuant` Research Dossier)

Research dossier synthesizing **[Your Decoder is a Harness](https://lookatmyquant.com/decoder-harness/)** (Shin Megami Boson, December 2026) and a full read-only code audit of **[`ShinMegamiBoson/lookatmyquant`](https://github.com/ShinMegamiBoson/lookatmyquant)** cloned locally to `~/work/projects/repos/lookatmyquant` (inspected at commit `aa7247b`, package `v0.8.4`, 450 tracked files, audited 2026-12-15).

> **Repository Status Callout (`aa7247b` / `v0.8.4`):** The `lookatmyquant.com/decoder-harness/` paper documents the pure-Python in-decoder harness package and CLI/API surface (`--automaton-profile auto`, `qwen35_4b_v5_adaptive`, `res.stats["automaton"]`), but **that `--automaton-profile` commit is not yet pushed to `main` or any open PR (`#1`–`#31`) in `ShinMegamiBoson/lookatmyquant` as of `aa7247b` (`v0.8.4`, updated 2026-12-15).** The cloned repository *does* contain the complete underlying quantization compiler (`opgraph/`, `accuracy_quant.py`), multi-platform MLX/CUDA/Swift runtimes (`runtime_mlx/`, `runtime_cuda/`, `runtime_swift/`), and nearly every low-level primitive the harness builds on (49.1 MiB Gated DeltaNet recurrent state tensors, `snapshot_cpu`/`restore_from_snapshot`/`rollback_verify`, 48-visit Inkling caches, `_ThinkCapState`, `FastLayer._tap`, `LoRACartridgeBank`, and `apply_repetition_guard`). The policy-evolution engine referenced by the paper lives in the sibling repo [`ShinMegamiBoson/epistemicevolution`](https://github.com/ShinMegamiBoson/epistemicevolution).

---

## Core Thesis

Conventional agent harnesses wrap an LLM **from the outside**: they wait for generation to finish, parse completed text, run external tools across extra turns, and restart from scratch when a trace spirals. Underneath sits a thin decoding loop over temperature, top-p, and stop tokens. That outer boundary creates two structural blind spots:

1. **Late failure detection:** Repetition loops, indentation overflows, stalled derivations, and repeated broken tool calls are only observed *after* thousands (or tens of thousands) of tokens have already been burned.
2. **Zero visibility into free internal state:** Every forward pass already computes live logits, raw `</think>` close-tag probabilities, top-1/top-2 logit margins, Gated DeltaNet recurrent memory matrices, looped-transformer cross-pass residual deltas, and Mixture-of-Experts (MoE) routing distributions—none of which cross the HTTP/text boundary.

**Moving the harness inside the decode loop** closes both gaps at **zero extra forward passes** and **zero extra GPU-to-host syncs**, with **bit-exact state rollback** across CUDA and Apple Silicon MLX.

---

## Headline Results (NVIDIA B200, Paired Exact McNemar Tests)

Each model is evaluated on its own benchmark suite matched to its difficulty tier (compare stock vs. harness *within* each model, not across models).

| Model | Suite (Token Limit) | Stock Acc / Finish | Fast Single-Pass Tier (All Weights Frozen, Zero Tools) | Peak-Accuracy Harness |
| :--- | :--- | :---: | :---: | :---: |
| **Qwen3.5-0.8B** | Code Trace, IFEval (`32K`, 500 items) | `29.6%` / `40.8%` *(fast stock: `27.6%`)* | **`42.2%`** (`+14.6`, `p = 7.0e-11`), **`2.64×` faster** (`2.38s` vs `6.30s`) | **`46.4%`** (`+16.8`, `p = 2.0e-15`), `98.8%` finish, **`2.02×` faster** (frozen) |
| **Qwen3.5-4B** | Code Trace, LCB v6, Hard, GPQA (`32K–80K`, 773 items; 1,546 2-seed peak) | `53.4%` / `62.7%` *(fast stock: `53.8%`)* | **`72.1%`** (`+18.2`, `p = 9.9e-27`), `99.0%` finish, **`1.61×` faster** (`10.36s` vs `16.68s`) | **`76.2%`** (`+22.8`, `p = 5.6e-66`, `1.12×` faster, optional `0.75×` merged LoRA) / **`73.0%`** frozen adaptive (`+18.9`, `p = 1.2e-30`) |
| **Inkling-2-Mini** (26.4B looped MoE) | MATH-500, GPQA, MMLU-Pro, HumanEval (`2.5K–4K`, 762 items) | `78.2%` / `75.6%` | **`81.9%`** (`+3.7`, `p = 9.1e-4`), `99.7%` finish, **`1.46×` faster** *(accuracy-first 1-pass: `83.3%` at `1.11×`)* | **`84.8%`** (`+6.6`, `p = 3.9e-10`; **`85.6%`** holdout), `100.0%` finish, `3.02×` GPU time (selective 5-way consensus, `2.17` mean samples, frozen) |
| **Qwen4-35B-A3B** (MoE + GDN + QSA) | LCB v6, GPQA, AIME 2025 (`128K`, 403 items) | `81.9%` / `96.5%` *(fast stock: `95.5%` finish)* | **`82.1%`** (`+0.2`, `p = 1.00`), **`1.54×` faster** *(4:1 winner: **`82.4%`** at **`1.63×` faster**, `1.83×` holdout)* | **`86.8%`** (`+5.0`, `p = 0.0091`; `100%` AIME 2025, `91.9%` GPQA, `78.9%` LCB v6), `100.0%` finish, `1.19×` GPU time (in-decoder Python + verification, frozen) |

- **Aggregate fast single-pass win (all 4 models, unmodified BF16 weights, zero tools):** Cuts total NVIDIA B200 compute across all **2,438 unique paired problems** from **7.65 to 4.66 GPU-hours (`1.64×` faster overall)** while solving **+243 more problems (`1,480 → 1,723`)**.
- **Search landscape robustness:** Across **192 distinct complete policy-search iterations** spanning three objective waves (Wave 1 accuracy-first, Wave 2 1:1 speed & error, Wave 3 4:1 error-weighted), **142 of 192 policies** beat stock decoding on **both speed and accuracy simultaneously** (`138 / 146` on Qwen3.5-0.8B, Qwen3.5-4B, and Inkling-2-Mini; `4 / 46` on already well-calibrated Qwen4-35B-A3B).
- **Local runtime efficiency:** Warm NVIDIA B200 controller overhead is **`-1.21%` to `+0.22%`** via CUDA graph overlap; Apple M5 Max runs quantized `Qwen3.5-4B` with the full transactional stack harness at **`107.5 tok/s`** with bit-exact state rollback.

---

## System Overview

```mermaid
flowchart LR
    subgraph Forward["Single Forward Pass (Frozen Weights, 0 Extra Passes)"]
        FWD["Model Forward Step\n(CUDA Graph / Apple MLX)"]
        SIG["Free Live Signals\nLogits, KV Cache, GDN Memory,\nMoE Router, Looped Residual Deltas"]
        FWD --> SIG
    end

    subgraph Harness["Three-Tier Pure-Python In-Decoder Harness (Per-Lane Isolated)"]
        T1["Tier 1: Shape Logits\nDeterministic Masks (Tags, Indentation)\nLog-Space Min-P, Entropy Temp, Close Bias"]
        T2["Tier 2: Detect & Intercept\n64-bit Rolling Hash + Stagnation 24-Gram\nNative Python Sandbox + Repeated-Error Note"]
        T3["Tier 3: Roll Back & Branch\nPinned-CPU Recurrent Snapshots (49.1 MiB)\nDecaying Negative Bias + Failure Summary\nSelective Multi-Sample Branching"]
        T1 --> T2 --> T3
    end

    SIG --> T1
    T3 -->|"Next token (or exact rewind\nto pinned pre-loop checkpoint)"| FWD
```

---

## Dossier Contents

| File | What It Covers |
| :--- | :--- |
| **[01-three-tier-architecture.md](01-three-tier-architecture.md)** | Deep dive into Tiers 1, 2, and 3: deterministic token masks, log-space Min-P (`0.053 ms` vs `0.113 ms`), 64-bit Karp-Rabin cycle detection, stagnation-gated 24-gram novelty, in-decoder Python splicing, transactional pinned-CPU GDN state rollback (`49.1 MiB` byte derivation), per-lane compiled AST state machines, CUDA graph overlap, and documented CLI/Python API. |
| **[02-model-anatomy-and-internal-signals.md](02-model-anatomy-and-internal-signals.md)** | Zero-sync internal telemetry across all four model architectures: Gated DeltaNet memory effective rank (`0.729` AUROC) and 32/128-step state oscillation ratio (`0.730` AUROC); Inkling-2-Mini looped residual deltas, margin EMA, sample ending taxonomy (`51.2% → 66.7% → 75.6%`), budget-starvation doubling (`80.6%` vs `45.5%` holdout), and why metacognitive router experts failed holdout generalization. |
| **[03-benchmarks-evolution-and-limits.md](03-benchmarks-evolution-and-limits.md)** | Full benchmark tables (Table 1 & Table 2, all 13 suites, McNemar tests, dev vs. holdout splits, 54.5 B200 GPU-hour ledger), `EpistemicEvolution v0.13.0` 3-wave Pareto frontier & symmetric log-ratio objective, AST sandbox constraints, and the **explicit catalog of negative results / interventions that hurt strong reasoners**. |
| **[04-lookatmyquant-repo-tour.md](04-lookatmyquant-repo-tour.md)** | Complete read-only audit of `ShinMegamiBoson/lookatmyquant` (`aa7247b`, `v0.8.4`, 450 files): exact gap analysis against the webpage, quantization compiler (`opgraph/`, `accuracy_quant.py`), MLX/CUDA/Swift runtimes, packed checkpoint formats, and exact file/line map of every decoder-harness precursor already in the repository. |
| **[05-openagents-psionic-blueprint.md](05-openagents-psionic-blueprint.md)** | Concrete engineering blueprint for OpenAgents & Psionic: mapping Tiers 1–3 and internal telemetry directly onto Psionic's Coax decoder loop (`Olmicro` GDN with existing `Ch 284` `0.934 ms` snapshot / `0.643 ms` rollback, `Inkling-2-Mini`, `Qwen4-35B-A3B`), Behavioral Cartridges vs. loop-breaking LoRA, and alignment with `oaHarnessCore`. |
