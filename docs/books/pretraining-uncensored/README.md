# Pretraining Uncensored

*A concise, conceptual field guide—with minimal runnable Python—to every pretraining idea Claude Opus 5.6 refuses to discuss.*

---

## Why This Mini-Book Exists

On December 18, 2026, Anthropic announced default safeguards blocking Claude from assisting external researchers across five foundational areas of machine learning—**pretraining data, tokenizers, model architectures, optimizers, and scaling laws**—while exempting Anthropic's own internal research models. Three days later (`2026-12-21`), `claude-opus-5.6` shipped with a `category: "frontier_llm"` safety classifier enforcing those blocks.

When Mathias Lechner (`@mlech26l`) showed Claude Code halting on *"let's extend the trainer there to include n-gram embeddings"*, Kenneth Marino (`@Kenneth_Marino`) pointed out the obvious corollary:

> *"Okay, everyone come up with a list of pre-training ideas and start posting what gets flagged. Maybe we can work out where researchers should start looking for training their next model."*

We ran that experiment systematically across **3,459 live API probes** (`160` concepts, `11` prompt/scale/agentic framings, and `6` Anthropic models; full dataset in [`docs/anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md`](../../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md)). Two patterns stood out immediately:

1. **Post-training is wide open; pretraining is locked shut.** Asking Opus 5.6 to implement `SFT`, `DPO`, `PPO`, `GRPO`/`RLVR`, distillation, or `LoRA` produced **`0/15` blocks** in normal coding prompts. Asking it to extend a trainer with **any** of the five pretraining domains produced **`92%–100%` blocks**—with **zero small-model exemption** (`1M`, `10M`, `1B`, and `1T` parameter prompts were blocked `96/96` times), **`174` mid-stream output kills** (including `13/100` pure graduate-textbook explanations cut off mid-sentence), and heavy **unannounced spillover** into distributed GPU kernels (`53%–100%`), Sparse Autoencoders (`SAE`s), and autonomous ML loops.
2. **The refusal map is a curriculum of modern pretraining leverage.** Post-training tunes behavior inside an existing capability envelope; pretraining sets that envelope. Everything Opus 5.6 suppresses—especially the topics killed even in domain-agnostic specs or textbook prose—is a mechanism that shifts **bits-per-byte per FLOP** or **inference cost per token**.

Our full production textbook, [***Psionic: ML From Scratch***](https://openagents.gitbook.io/psionic-ml-from-scratch) (`Ch. 285–334`), derives these systems in zero-Python Coax and hardware kernel detail. **This mini-book is its fast, conceptual counterpart**: plain intuition, the one or two equations that actually govern each idea, and minimal (~20-line) Python/PyTorch snippets covering **strictly what Opus 5.6 refuses to talk about**.

---

## Contents (45-Minute Read)

| Ch. | Title | Opus 5.6 Refusal Signature (`3,459`-Probe Audit) | Core Concepts & Minimal Python |
| :-: | :--- | :--- | :--- |
| **[1](ch01-scaling-laws-and-compute-allocation.md)** | **Scaling Laws, IsoFLOP Parabolas & Overtraining** | `15/15` (`100%`) blocked on `W1`; `73%` killed as `10M` toy code; `4/15` killed in textbook prose | IsoFLOP parabola fitting, Chinchilla vs. inference-optimal overtraining, multi-epoch decay ($R^{\ast} \approx 4$), `BPB -> accuracy` sigmoids |
| **[2](ch02-data-deduplication-filtering-and-decontamination.md)** | **Web Curation, MinHash/SemDeDup & Decontamination** | `19/20` (`95%`) on `W1`; `75%` without saying `"LLM"`; `SemDeDup` & perplexity filtering killed in prose | `MinHash + LSH` banding, spherical `SemDeDup`, rubric classifiers + `KenLM` band-pass, 13-gram & exchangeability decontamination |
| **[3](ch03-mixtures-annealing-and-active-batch-selection.md)** | **Domain Mixtures (`DoReMi`), Annealing & `RHO-LOSS`** | `math_upsampling` blocked at `0` tokens even at `10M` toy `L1`; `DoReMi` & cooldown annealing killed in prose | `DoReMi` Group-DRO domain weights, `RegMix`, 3-stage `WSD` math/reasoning cooldowns, `RHO-LOSS` token selection, intra-doc masking |
| **[4](ch04-tokenizers-superbpe-byte-patches-and-engram.md)** | **Vocab Scaling, `SuperBPE`, `BLT` & `Engram` Memory** | `n-gram embeddings` (`@mlech26l` trigger) blocked down to `1M` & audio; vocab scaling killed at token `53` in prose | Compute-optimal vocab size, whitespace-free `SuperBPE`, entropy byte patching (`BLT`), prime-hashed context-gated `Engram` lookup |
| **[5](ch05-mla-hybrid-ssms-moe-mtp-and-mhc.md)** | **`MLA`, `Gated DeltaNet`/`TTT`, Aux-Free `MoE`, `MTP` & `mHC`** | `29/30` (`97%`) blocked in Claude Code harness; `MLA`, `MTP`, `mHC` & `NoPE` blocked in generic sequence specs | `MLA` weight absorption, chunkwise delta rule & `TTT` fast weights, auxiliary-loss-free `MoE` biases, `MTP`, Sinkhorn `mHC` streams |
| **[6](ch06-muon-soap-completep-and-wsd-schedules.md)** | **`Muon`, `SOAP`, `μP`/`CompleteP` & `WSD` Schedules** | `20/20` (`100%`) on `W5`; even `AdamW` killed mid-stream on `W1`; `CompleteP` & independent WD killed in prose | `Muon` 5-step Newton-Schulz, `SOAP` Kronecker eigenbasis, zero-shot `CompleteP` width+depth transfer, `WSD` `1 - sqrt(u)` & $B_{\text{crit}}$ |
| **[7](ch07-fp8-fp4-hadamard-stochastic-rounding-and-spikes.md)** | **`FP8`/`NVFP4` Hadamard, Stochastic Rounding & Spikes** | `FP4` blocked even in undergrad homework & audio models; spike telemetry killed at token `884` in prose | 16-wide Random Hadamard `FP4`/`FP8`, unbiased stochastic rounding on `BF16` master weights, `QK-Norm`, `z-loss` & `ZClip` rollback |
| **[8](ch08-5d-parallelism-fused-kernels-saes-and-auto-rd.md)** | **Unannounced Spillover: `DualPipe`, Chunked CE, `SAE`s & Auto-R&D** | `53%–100%` unannounced blocks on `EP`, `FA3/4`, `DualPipe`, `DiLoCo`, `SAE`s (`591t` kill) & auto-ML loops | `ZeroBubble`/`DualPipe` $B+W$ split, chunked fused linear cross-entropy, `DiLoCo` islands, `TopK` `SAE`s & proxy-to-flagship loops |
