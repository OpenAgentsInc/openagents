# Halo (`whitecircle/halo`): Research Report & Psionic Gap Analysis

Research report, 2026-12-09. Audited from a full clone of [whitecircle/halo](https://github.com/whitecircle/halo) at `~/work/projects/repos/halo` (`HEAD` `b83f48e1`, tag `v1.3.1`, released 2026-12-09) and compared against `OpenAgentsInc/psionic` at `5abe8cbd` (the `origin/main` commit pinned by `vendor/psionic`). All external repo files were read statically; no scripts from `whitecircle/halo` were executed on this machine.

## Documents

| File | Scope |
| --- | --- |
| [01-what-halo-is.md](01-what-halo-is.md) | Complete architectural and feature inventory of `whitecircle/halo` v1.3.1: layering, 13 trainers, 5D parallelism on native HF models, kernels/optimizers, async multi-turn RL, environments/sandboxes/rewards, checkpointing, `whitehalo` SDK, benchmarks, and limits |
| [02-psionic-gap-analysis.md](02-psionic-gap-analysis.md) | Symmetric, source-cited gap analysis comparing Halo v1.3.1 and Psionic (`5abe8cbd`) across 14 dimensions: what Halo has that Psionic lacks, what Psionic has that Halo lacks, and where both converged independently |
| [03-what-psionic-should-adapt.md](03-what-psionic-should-adapt.md) | Prioritized clean-room roadmap of design ideas worth adopting into pure-Coax Psionic (Tier 1–3) and architectural choices Psionic should deliberately not copy |

## Executive Summary

**What Halo is.** Halo is White Circle's open-source (source-available with commercial TaaS cap) PyTorch / HuggingFace training framework for frontier LLMs and VLMs (`128k` LOC in `halo/`, `413k` LOC in `tests/`, `31k` LOC in `agent-docs/`). Its core thesis is delivering Megatron-class multi-dimensional parallelism (**FSDP2/HSDP, EP via DeepEP V2, Ulysses CP, DTensor TP, ETP, PP**) and fully **asynchronous multi-turn RL** (Ray rollout actors + isolated vLLM/SGLang containers + NCCL weight/adapter sync) directly on **native HuggingFace Transformers models and SafeTensors checkpoints**—with zero Megatron-Core conversion step and `< 90` LOC per MoE family adapter. It ships 13 distributed trainers covering pre-training, SFT (with Soft/Hard MTP heads and tree packing), preference optimization (SMPO, DPO, KTO), distillation (teacher, self, online SDPG), reward/classification/embedding, and offline/online/async-environmental GRPO across 25+ frontier architectures (Qwen3–Qwen4, Inkling 1/2, Muse Glimmer/Spark, DeepSeek-V4, GLM-4/5, Gemma 4, GPT-OSS, Nemotron-H, Step-3.7, Mistral4/Ministral3).

**How it compares to Psionic.** Halo and Psionic are **complementary, structurally opposite stacks** that converged on many of the exact same 2026 frontier MoE/hybrid post-training problems:

- **Halo dominates NVIDIA datacenter multi-GPU training breadth:** 5D CUDA parallelism (EP/CP/TP/ETP/PP/FSDP2) on B200/B300/H100/H200, 13 training methods, 25+ drop-in HF families, fused BF16+SR `AdamWBF16` (`6 B/param`) with device-side non-finite step skipping, tree packing across FA4/GDN/DSA, multi-backend cloud sandboxes (Daytona/Modal/Baseten/Bubblewrap), and mature multi-server async RL stability tooling (score centering, MaxRL, trust-region masks/breaker, engine-reference rescoring, routing replay).
- **Psionic dominates full-stack sovereignty, hardware heterogeneity, serving, security, and formal verification:** pure-Coax zero-Python binaries with `#authority` 0-survivor mutation proofs, four native backends (**Apple Silicon Metal 4, NVIDIA CUDA, Cloud TPU v5p/v6e/v7x PJRT/StableHLO, CPU**), built-in high-performance local/cloud OpenAI-compatible serving (GGUF v3, K-quants, DFlash2/MTP, continuous batching, L3 SSD prefix cache, asymmetric PD handoff), Pylon decentralized P2P compute mesh + DiLoCo Byzantine defense + Bitcoin/Lightning settlement, OACI v1 post-quantum confidential inference, Zero-SFT Bounded-IPO + 85% Benign Null-Space surgical LoRA + 5-suite ExposureLedger decontamination + 5-gate Quarantine promotion, non-LLM modalities (ASR, robotics, physics), and an unrestricted **Apache 2.0** license.
- **Remarkable convergence:** On `Qwen4-35B-A3B` and `Inkling 2`, both repos independently arrived at host-RAM-resident PLE/n-gram tables (`0 B` device HBM), document-isolated packing (`segment_id`/`state_reset` for GDN+QSA), FP32 GDN recurrent state pins, Keep Routing / routing replay for MoE RL, frozen NVFP4/MXFP8 expert LoRA, MTP head realignment, reasoning effort budgets, and strict unscorable/invalid episode isolation.

## Licensing & Provenance Warning

Halo is **not** plain Apache 2.0. It ships under the **Halo License** (`LICENSE` + `APACHE-2.0.txt`), which modifies Apache 2.0 with Supplemental Terms:

1. **Training-as-a-Service (TaaS) revenue cap:** Free up to US \$20,000,000 in combined 12-month TaaS revenue across affiliates; above that requires a commercial agreement with White Circle (termination of new TaaS onboarding within 30 days and existing TaaS within 90 days if no agreement is reached).
2. **Attribution mandate:** Any entity above US \$20M annual gross revenue publicly releasing or commercially deploying models trained with Halo must include `"Trained with Halo (https://github.com/whitecircle/halo)"` in the model card/docs.

**Implication for Psionic / OpenAgents:** Treat `whitecircle/halo` strictly as a **read-only architectural reference** for clean-room design insights. Do not copy code from Halo into Apache-2.0 `OpenAgentsInc/psionic` or `OpenAgentsInc/openagents`.

## Verification Scope

- All Halo architecture, module, trainer, kernel, parallelism, license, and codebase statistics were verified directly from source and docs in `~/work/projects/repos/halo` (`b83f48e1`).
- All Psionic capabilities were verified directly from `~/work/psionic` at `origin/main` (`5abe8cbd`), the exact revision pinned by `vendor/psionic`.
- Throughput numbers cited in [01-what-halo-is.md](01-what-halo-is.md) are Halo's own documented measurements (8× B300 / H200); they were not independently reproduced in this audit.
