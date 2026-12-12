# `thinkingmachines/Inkling-2-Mini-Base`: Technical Study, Existing Inkling Inventory & OpenAgents / Psionic Action Plan

**Date:** 2026-12-12  
**Status:** Technical Study & Execution Roadmap  
**Upstream Artifact Studied:** [`thinkingmachines/Inkling-2-Mini-Base`](https://huggingface.co/thinkingmachines/Inkling-2-Mini-Base) (released 2026-12-11, Hugging Face commit `b733a3f3232b24bf3f8015d80ca16705d972d40a`, Apache 2.0)  
**Comparison Baseline:** [`thinkingmachines/Inkling-2-Mini`](https://huggingface.co/thinkingmachines/Inkling-2-Mini) (`5703cc202c340ac1bfcaa761345d5fd4cfc1d21c`)  
**Repository Baselines Audited:** `OpenAgentsInc/openagents` `origin/main` (`2776e3d743`) · `vendor/psionic` submodule (`9b32a83bd5`, `OpenAgentsInc/psionic` `main` @ `96585bea6b`)  
**Related Specifications:**
- [Unified Zero-Python Psionic Serving (`Qwen4` + `Inkling`) & Hosted Playground Spec](./2026-12-12-unified-psionic-inkling-qwen-serving-and-playground-spec.md)
- [Electron Psionic Inkling 2 Mini Spec](../desktop/2026-11-30-electron-psionic-inkling-2-mini-spec.md)
- [Inkling 2 Mini 32K Loop Audit](../audits/2026-12-01-inkling-2-mini-loop-audit.md)
- [The "One Organism" Master Roadmap (`OO-01`–`OO-22`)](./2026-12-11-one-organism-unified-roadmap.md)
- [Psionic & OpenAgents Inference Engineering Strategy (Round 2)](./2026-12-11-inference-engineering-psionic-strategy.md)
- [Psionic Hybrid Cloud & Swarm Architecture Audit (Pylon Mesh, Tassadar & DiLoCo)](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md)
- [Agent Q — Agentic Pre-Training Specification](../agent-q/AGENTIC_PRETRAINING_SPEC.md) & [SWE-PreTrain / Architecture Shootout](../research/swe-pretrain/03-architectures-recipes-and-kernels.md)
- [Company-Aligned Operators Specification](../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md)
- [Sarah GCP Hosting & Surgical Post-Training Plan](../research/sarah/06-gcp-hosting-and-training-plan.md)

---

## 1. Executive Summary

On December 11, 2026, Thinking Machines Lab released **`thinkingmachines/Inkling-2-Mini-Base`** under **Apache 2.0**: the raw pretrained multimodal base checkpoint behind `Inkling-2-Mini`, captured *prior to all SFT, reasoning RL, refusal tuning, assistant persona shaping, and DSpark MTP distillation*.

Programmatic diffing of the Hugging Face metadata, `config.json`, `hf_quant_config.json`, `tokenizer_config.json`, and `model.safetensors.index.json` against `thinkingmachines/Inkling-2-Mini` reveals a critical engineering fact: **the two checkpoints have 100% identical tensor topology (`1,244` tensors, `19,525,870,752` bytes, `26,388,646,440` parameters, identical mixed NVFP4 + MXFP8 quantization groups, identical 23-layer ViT, and identical 15 reserved chat/tool/thinking special tokens)**.

Combined with what OpenAgents already built for Inkling and Psionic — our zero-Python Metal 4 and CUDA inference engine (`psionic-inkling-serve`, beating `llama.cpp` on Apple Silicon and hitting `634 tok/s` prefill on RTX 4080), our `#authority` `family-registry.coax` entry for `inkling2_loop`, our `SWE-PreTrain` proof that looped `Inkling 2` ranks **#1 out of 32 architectures** on `AgenticBPB`, our `#authority q_agentic_bpb.coax` zero-rollout scorer, and our Cloud TPU `v6e-8` / `64×` Ironwood `tpu7x` post-training factory — this base checkpoint unlocks **seven concrete opportunities** that post-trained `Inkling-2-Mini` cannot cleanly deliver:

1. **Exact Base-vs-Instruct Weight Diff (`ΔW`) & Subspace Forensics:** Because all `1,244` tensors match name-for-name and shape-for-shape, we can immediately measure where Thinking Machines' post-training moved weights across prelude (`0..5`), looped core (`6..17`), coda (`18..23`), `attn_res`, and `middle_cycle_cross_pass` queries — directly calibrating Psionic's `loop_lr_scale`, Maple attention overlays, and null-space SVD projectors.
2. **Sovereign "Agent Q-Inkling 26B" Mid-Training & Zero-SFT RLVR:** Clean agentic continual pre-training (CPT) directly on our decontaminated `Open-SWE-Traces` + native Agent Q `ATIF-v1.8` + Tassadar `<exec_call>` + Coax `#authority` corpus (`docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`) without fighting Thinking Machines' assistant/verbosity prior or verbatim loop attractors (`2026-12-01-inkling-2-mini-loop-audit.md`).
3. **Clean Non-Assistant Persona & Voice Models (`Sarah-Inkling-26B`):** Direct persona/voice-cadence post-training from an unaligned multimodal base — replacing fragile post-hoc refusal abliteration (`-uncensored-lora`, `-AD-Q4_K`, `-maple`) with native character/spoken-cadence models free of sycophancy and refusal scar tissue.
4. **Colleague-Mode Base for Company-Aligned Operators:** Eliminates the RLHF "helpful assistant" prior before training tenant-sovereign `30–100 MiB` customer LoRAs (`COMPANY_ALIGNED_OPERATORS_SPEC.md`).
5. **Variable-Loop (`K = 1..4`) Adaptive Compute & Custom Agent Q Speculative Draft Head:** Mid-training `is_varloop` compute elasticity (`K = 1` at `3.4B` active for fast boilerplate, `K = 3..4` for hard reasoning) and distilling a custom Agent Q / Coax `mtp.safetensors` drafter via Psionic's `#1217` Soft-MTP KL pipeline.
6. **Tinker Day-1 Prototyping → Zero-Python Sovereign Psionic TPU/Swarm Production:** Validate recipes on Tinker today while building `tpu-inkling-loader.c` + `inkling2-loop-train-graph.coax` for our `v6e-8` Spot and `64×` `tpu7x` Flex-Start quota — where `Inkling-2-Mini-Base`'s `~52.8 GiB` BF16 footprint (no `41 GB` Qwen4 PLE table!) fits comfortably on a **single `tpu7x-standard-1t` chip (`192 GiB` HBM3E)** with `> 100 GiB` headroom for `8K–32K` sequence lengths.
7. **Native NVFP4/MXFP8 Direct Serving (`OO-09` Synergy) & Multimodal ViT Wiring:** Both Base and Instruct share the exact native NVFP4 (L0–19) + MXFP8 (L20–23) format and 23-layer ViT; wiring direct Safetensors loading and `inkling2_vision` into `psionic-inkling-serve` eliminates lossy `IQ4_NL` GGUF re-quantization and unlocks local multimodal fine-tunes (Desktop/iOS UI grounding, Sarah vision) on 32 GB Macs and 24–48 GB GPUs.

> [!IMPORTANT]
> **Strategic Sequencing Guardrail:** `Inkling-2-Mini-Base` is a **high-leverage parallel track**, **not** a reason to reset `One Organism` Stage 1–2 (`Qwen4-35B-A3B` `v15_L11_24`, which already has live TPU `B=128` serving, full 40-layer TPU training, `mmproj` vision, `1M` G1/G2 prefix pool, and Blackwell `sm_120` coop decode). Never expose raw `Inkling-2-Mini-Base` as a default user-facing Desktop chat model; use it strictly via developer `/v1/completions` / scoring endpoints and as the clean upstream parent for our eval-gated (`Quarantine Gates 1–7`) post-trained releases.

---

## 2. Deep Technical Analysis of `thinkingmachines/Inkling-2-Mini-Base`

All figures below were verified directly from the Hugging Face Hub API and raw checkpoint JSON manifests at commit `b733a3f3232b24bf3f8015d80ca16705d972d40a` on 2026-12-12.

### 2.1 Architecture & Parameter Geometry

| Property | Verified Value | Architectural Significance for Psionic |
| --- | --- | --- |
| **Model Class / Type** | `Inkling2LoopForConditionalGeneration` (`inkling2_loop`) | Exact match with `psionic/lib/post-train/family-registry.coax` (`FrFamily.inkling2_mini`) and `psionic-inkling-serve` |
| **Total Parameters** | **`26,388,646,440` (`26.39B`)** | `F32: 247,848` · `BF16: 1,927,217,664` · `F8_E4M3: 4,076,863,488` · `U8 (packed NVFP4): 20,384,317,440` |
| **Active Parameters / Token** | **`3.4B`** (1 pass) / **`5.4B`** (3 passes) | Each extra middle-core loop adds `~1.0B` active weight applications with zero extra weight memory |
| **Checkpoint Payload Size** | **`19,525,870,752` B** (`19.53 GB` / `18.18 GiB`) | Single `model-00001-of-00001.safetensors` shard (`19.56 GB` repo storage incl. tokenizer); fits on 1× DGX Spark or 32 GB+ VRAM / unified memory |
| **Physical / Logical Depth** | **`24` physical → `48` logical layers** | Prelude `0..5` (6×1) + Looped Core `6..17` (12×3, `gate_rank=64`, `is_varloop=false`) + Coda `18..23` (6×1) |
| **Hidden / Vocab Geometry** | `d_model = 2304`, `vocab = 201,024` (`200,058` unpadded) | `2304 = 9 × 256` — aligns **100% cleanly** with TPU `256×256` MXUs and CUDA Tensor Core tiles |
| **Hybrid Attention (5:1)** | `20` Local SWA (`W = 1024`) + `4` Global Full (`[5, 11, 17, 23]`) | `24` Q heads, `8` KV heads (`head_dim = 128`), `d_rel = 16` (`rel_extent = 1024`), `sconv_kernel_size = 4`, value norm (`no_gamma`), `qk_l2_clip = 16√2`, `rel_l2_clip = 8.0`, log-scaling (`n_floor = 8192, α = 0.1`), `AttnRes` (`6` layers/block, normalized values), `final_logit_softcap = 30.0` |
| **Sparse MoE FFN** | **`128` routed experts, `top_k = 8`, `0` shared** | `intermediate_size = 1152`, `route_scale = 8.0`, `use_gate_bias = true`, `mlp_gate_softcap = 4.0`, `mlp_up_softcap = 25.0`. `128` experts shard cleanly across `EP = 8, 16, 32` on TPU/GPU! |
| **Multimodal Vision Encoder** | `inkling2_vision` (**23-layer ViT**, `d = 1024`, `16` heads) | `native_patch_size = 20`, `temporal_patch_size = 2`, `adapter_merge_size = 2`, `mlp_ratio = 4.0`, `posemb_grid_size = 32`, `4096 → 2304` projector (`projector_bias = false`). Pretrained on **text, images, and video** (`40px..4096px`). |
| **Context Window** | **`524,288` (`512K`) tokens** | Pretrained at 512K; only 4 global layers per physical stack (`10` logical global slots across 3 loops) keep long-context KV cache compact |

### 2.2 Native Mixed-Precision Storage Map (`hf_quant_config.json`)

Thinking Machines trains and distributes `Inkling-2-Mini-Base` natively in **ModelOpt mixed NVFP4 + MXFP8** (no post-hoc GGUF conversion). Both Base and Mini share the exact same 5 parameter groups across `1,116` weight tensors (plus `128` accompanying block/global scale tensors = `1,244` safetensors entries total):

| Group | Compute / Storage Format | Tensors | Target Layers / Submodules | Quantization Mechanics |
| ---: | --- | ---: | --- | --- |
| **0** | `float32` → `float32` | `74` | `attn_res.{attn,mlp}_queries`, `attn_res.output_query`, `mlp.gate.bias` (L0–23), `middle_cycle_cross_pass_{,kv_}queries` | Exact FP32 routing & cross-pass recurrence control |
| **1** | `bfloat16` → `bfloat16` | `993` | `embed`, norms, attention (`q/k/v/r/o`, `attn_sink_proj`, `gate_attn`, `k_sconv`, clip scales), router weights, entire 23-layer ViT + projector | Unquantized BF16 attention, vision & embeddings |
| **2** | **`nvfp4`** → packed `uint8` | `40` | `layers.{0..19}.mlp.experts.{w13,w2}_weight` | E2M1 nibbles, `[1, 16]` block shape, E4M3 block scale (`fouroversix_mae`), per-token activation quant (`nvfp4_nearest`) |
| **3** | **`mxfp8`** → `float8_e4m3fn` | `8` | `layers.{20..23}.mlp.experts.{w13,w2}_weight` | E4M3 weights, `[32, 32]` block shape, UE8M0 power-of-two scale (`mxfp8_nearest`) |
| **4** | `bfloat16` → `bfloat16` | `1` | `model.llm.unembed.weight` | Unquantized BF16 LM head |

> **Training Numerics Implication:** When dequantized to full `BF16` for TPU/GPU continual pre-training or full-weight post-training, `26.39B` parameters occupy **`~52.78 GB` (`~49.15 GiB`)** — **less than half** of `Qwen4-35B-A3B`'s `113.67 GB` BF16 footprint (because Inkling has **no `40.96 GB` `per_layer_token_embd` PLE table**). For LoRA/QLoRA fine-tuning, frozen native NVFP4/MXFP8 base weights take only **`18.18 GiB`**, fitting comfortably alongside `BF16/FP32` adapters and optimizer states on a single `48–96 GB` GPU (`RTX PRO 6000` / `H100`) or `1× tpu7x-standard-1t` (`192 GiB` HBM3E).

### 2.3 Exact Diff: `Inkling-2-Mini-Base` vs. `Inkling-2-Mini`

| Dimension | `Inkling-2-Mini-Base` (`b733a3f3`) | `Inkling-2-Mini` (`5703cc20`) | Practical Takeaway |
| --- | --- | --- | --- |
| **Tensor Inventory & Size** | `1,244` tensors · `19,525,870,752` B | `1,244` tensors · `19,525,870,752` B | **0 missing / 0 extra tensors** — exact 1:1 `ΔW` diff & identical loader graph |
| **Post-Training / Alignment** | **None** (raw pretrained next-token predictor) | Full SFT + reasoning RL + safety/refusal/anti-sycophancy tuning | Clean slate for Agent Q, Sarah, Colleague-Mode, and controlled RL experiments |
| **`text_config.model_max_length`** | **`524,288` (`512K`)** | **`1,048,576` (`1M`)** | Mini underwent a post-pretraining 512K→1M extension; Base still natively supports 512K |
| **Speculative Draft Head (`mtp_config`)** | **Absent** (no `mtp.safetensors`) | Present (`3`-layer `block_size=8` `rnn_hidden` Markov DSpark, `~640 MB`) | Must train/distill our own MTP/DSpark head (via `#1217` Soft-MTP KL) after post-training Base |
| **`eos_token_id` / `pad_token`** | `199999` (`<|endoftext|>`) / `<|unused|>` (`199998`) | `200006` (`<|content_model_end_sampling|>`) / `<|endoftext|>` | Base stops only on `<|endoftext|>` unless post-trained on chat/turn stop tokens |
| **Chat Template / `response_template`** | **None** | `chat_template.jinja` (`reasoning_effort` `0.0..0.99`) + `response_template` | We are free to use either Thinking Machines' reserved tokens **or** Agent Q's native XML wire format |
| **`extra_special_tokens` (15 tokens)** | **100% identical** (`<|message_user|>`, `<|message_model|>`, `<|message_system|>`, `<|message_tool|>`, `<|content_text|>`, `<|content_image|>`, `<|content_thinking|>`, `<|content_invoke_tool_json|>`, `<|content_invoke_tool_text|>`, `<|content_tool_error|>`, `<|content_xml|>`, `<|content_model_end_sampling|>`, `<|end_message|>`, `<|begin_of_text|>`, `<|endoftext|>`) | **100% identical** | Zero vocab resizing needed if we adopt Inkling's native role/tool/thinking delimiters during SFT/CPT! |

---

## 3. Audit of Existing Inkling Infrastructure Across `openagents` & `vendor/psionic`

Before proposing new work, we audited every Inkling runtime, compiler library, book chapter, post-training contract, desktop integration, and research study already present in `origin/main` and `OpenAgentsInc/psionic`.

### 3.1 What Is Already Shipped & Verified

| Layer | Existing Artifacts | Verified Capabilities |
| --- | --- | --- |
| **Zero-Python Inference Server (`psionic-inkling-serve`)** | `psionic/platform/inkling-{serve,metal,cuda,gguf,cli}.c`, `psionic/lib/inkling/{kernels,kernels-cuda,json-schema}.coax`, `books/psionic/ch266–271` | Beats `llama.cpp` on Apple Silicon Metal 4 (**`44.3 tok/s` decode**, **`613–792 tok/s` prefill**, `0.22–0.40 s` warm start, `3.3×–8.5×` lower RSS). Hits **`634.3 tok/s` prefill** and **`83.1 tok/s` warm decode** on RTX 4080 (`sm_89`) with **0 PTXAS local-memory spills** across 47 Coax-emitted CUDA kernels + PTX disk cache. Supports `--zdr`, `--lora`, `--verify-signer` / `--verify-pq-signer` fail-closed manifests, SWA prefix caching, JSON-schema constrained decoding, DSpark `mtp.safetensors`, and `/v1/telemetry/stream`. |
| **Native NVFP4/MXFP8 & Looped-MoE Reference (`Coax`)** | `psionic/lib/inkling-{weights,loop,cpu,metal,responses,desktop,budget}.coax`, `books/psionic/ch266`, `ch267` | Exact bounded CPU dequantization for Inkling's exact NVFP4 (`E2M1` + `E4M3` `[1,16]` + FP32 global) and MXFP8 (`E4M3` + `UE8M0` `[32,32]`) formats, `layer >= total_layers - 4` admission check, and **configurable `K >= 1` looped-MoE execution** (`ch267`: `K=1` → 24 slots, `K=3` → 48 slots, generalizable to `varloop`). |
| **OpenAgents Desktop & CLI Integration** | `apps/desktop/src/main/psionic/localModelController.ts`, `apps/cli/models.coax`, `apps/web/src/client/content/models.json` | Ships `inkling-2-mini` (`IQ4_NL`, `17.6 GB`), uncensored re-quants (`AD-Q4_K` `16.5 GB`, `AD-IQ3_S` `13.3 GB`, `AD-IQ2_M` `8.7 GB`), `+44 MB` uncensored LoRA, and `+2.3 GB` Maple attention overlay inside Electron Desktop & CLI with BitTorrent v2 (`btmh`/pieces-root) support. |
| **Declarative Post-Training Family Contract** | `psionic/lib/post-train/family-registry.coax` (`#1211`) | **`FrFamily.inkling2_mini` (`inkling2_loop`) is already registered** with `attn_kind = looped_gqa`, `is_looped = true`, **`loop_lr_scale = 0.5`** (critical stability scaling because middle layers accumulate `3×` gradients per token!), `require_b1_microbatch = true`, `exclude_gate_default = true`, `default_rank = 32`. |
| **Zero-Python Post-Training & Quarantine Stack** | `psionic/lib/post-train/{bounded-ipo,gspo-mopd,distill,nullspace,pack-doc,quarantine-gate,contaminate,loop-watch}.coax` | Shipped `#authority` implementations of Bounded-IPO, GSPO/MOPD (`#1218`), Soft-MTP KL (`#1217`), 80-site FP64 null-space projection (`var_keep = 0.85`), shared-prefix tree packing (`#1219`), 6 B/param BF16+SR AdamW (`#1220`), 3-tier quant/kernel quality gate (`#1233`), and Gates 1–6 quarantine verification. |
| **Agentic Pre-Training Lab & Architecture Proof** | `docs/research/swe-pretrain/03-architectures-recipes-and-kernels.md`, `docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`, `runtime/agent/q_agentic_bpb.coax` | `SWE-PreTrain` empirically ranked **3-loop `Inkling 2 Mini` #1 out of 32 architectures** (`0.1670` Dev `AgenticBPB` vs `0.2048` Qwen3, `0.2050` Olmicro, `0.1962` DeepSeek V4.1-Flash). Our `#authority q_agentic_bpb.coax` (93/93 mutants killed) and decontaminated `Open-SWE-Traces` + Agent Q XML pipeline (`Waves AP0–AP2`) are already verified live. |
| **Cloud TPU Silicon Fleet** | `docs/research/sarah/06-gcp-hosting-and-training-plan.md`, `psionic/docs/post-training/tpu-qwen4.md` | Live `v6e-8` Spot (`asia-northeast1-b`, `~$10.42/run`, `~90s` provisioning) for interactive hillclimbing + **`64×` Ironwood `tpu7x` DWS Flex-Start quota (`us-central1-c`, `192 GiB/chip` HBM3E)** for overnight long-context (`seq_len = 4K–32K`) and multi-cartridge runs. |

### 3.2 Honest Gap Analysis: What Is Missing Specifically for `Inkling-2-Mini-Base`

| Gap | Current Reality | Impact on `Inkling-2-Mini-Base` Workflows |
| --- | --- | --- |
| **1. No `POST /v1/completions` or Logprob Scoring in `psionic-inkling-serve`** | `inkling-serve.c` exposes only `/health`, `/v1/models`, `/v1/telemetry/stream`, `/v1/chat/completions`, and `/v1/responses`. | Cannot run raw base-model completion sampling, few-shot base prompting, or zero-rollout `AgenticPPL` / `c2_bpb_full` / Menon closing-prior evaluation locally on `psionic-inkling-serve` yet. |
| **2. GGUF-Only Serving (No Direct NVFP4/MXFP8 Safetensors Runtime)** | `ch266` proves CPU NVFP4/MXFP8 decoding in Coax, but `psionic-inkling-serve` loads GGUF v3 (`IQ4_NL`, `Q8_0`) rather than `mmap`-ing upstream `model-00001-of-00001.safetensors`. | Re-quantizing Base to `IQ4_NL` introduces unnecessary quantization error for evals and blocks zero-conversion drop-in serving on Blackwell (`sm_120`, native NVFP4) and Apple Silicon Metal. |
| **3. Narrow LoRA Target Binding in `inkling-gguf.c`** | `bind_lora_tensor` (`inkling-gguf.c:1851–1862`) currently binds only `token_embd`, `attn_output`, and `ffn_down_exps`. | Insufficient for full post-training, Tinker-exported LoRAs, or Company-Aligned / Sarah cartridges that target `q/k/v/r/o`, `gate_attn`, MoE `w13/w2`, and `attn_res` / cross-pass queries. |
| **4. No `inkling2_loop` TPU Trainer Graph Yet** | `psionic/lib/tpu/` ships `qwen4-train-graph.coax`, `qwen4-full40-graph.coax`, `deepseek-v41-graph.coax`, and `ergo-graph.coax` — **no `inkling2-loop-train-graph.coax` or `tpu-inkling-loader.c` yet**. | Sovereign zero-Python TPU CPT/SFT/RLVR on `Inkling-2-Mini-Base` requires implementing the `inkling2_loop` StableHLO graph (with 3-pass gradient checkpointing + `sconv` + `AttnRes` + NVFP4/MXFP8→BF16 loader). |
| **5. Vision Encoder (`inkling2_vision`) Not Wired in `psionic-inkling-serve`** | `psionic-inkling-serve` runs text-only (whereas `psionic-qwen4-serve` already supports `mmproj` vision). | Leaves `Inkling-2-Mini-Base`'s already-pretrained 23-layer ViT unused locally until we wire the ViT + `2×2` merger + projector into Metal/CUDA. |

---

## 4. What We Can Do With `Inkling-2-Mini-Base` (Seven Concrete Opportunities)

### Opportunity 1 — Exact `ΔW` Post-Training Forensics (`Inkling-2-Mini − Inkling-2-Mini-Base`)
**Effort:** 1–2 days · **Cost:** `$0` (CPU / 1 local Mac or Linux host) · **Immediate Value:** Very High

Because all `1,244` tensors match 1:1 between Base and Instruct, we can dequantize both checkpoints via `psionic/lib/inkling-weights.coax` (or a scratch verification script) and compute exact per-layer, per-module `ΔW = W_instruct − W_base` norms, singular value spectra, and effective ranks:
- **Validate `loop_lr_scale = 0.5` in `family-registry.coax`:** Measure whether Thinking Machines' post-training moved looped core layers (`6..17`) less or more than prelude (`0..5`) and coda (`18..23`), and how much `attn_res` and `middle_cycle_cross_pass` queries shifted.
- **Map Attention vs. MoE Sensitivity:** Quantify exactly how much of Instruct's capability came from attention (`q/k/v/r/o`, `sconv`, `gate_attn`) vs. routed MoE experts (`L0–19` NVFP4 vs. `L20–23` MXFP8) vs. router gates — directly guiding which sites to include in Psionic's Surgical LoRA and Maple overlay loaders.
- **Extract Thinking Machines' Effective Alignment Subspace:** SVD of `ΔW` on attention projections yields an empirical prior for separating *instruction/reasoning skill* from *refusal/sycophancy directions* without guessing.

### Opportunity 2 — Sovereign "Agent Q-Inkling 26B": Clean Agentic Mid-Training & Zero-SFT RLVR
**Effort:** Phase 1 (Tinker prototype, 1 week) → Phase 2 (Psionic TPU/Swarm, 2–3 weeks) · **Strategic Fit:** Core Agent Q (`docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`)

`SWE-PreTrain` already proved that 3-loop `Inkling 2` is the **highest-scoring open architecture (`0.1670` Dev `AgenticBPB`) for coding agents**, and our `2026-12-01-inkling-2-mini-loop-audit.md` showed that post-trained `Inkling-2-Mini` suffers from verbatim reasoning fixed points and tool-call loops inside local 32K harnesses. Starting from **`Inkling-2-Mini-Base`** solves both problems at once:
- **Skip the 905M from-scratch ceiling:** Instead of spending massive compute pre-training a 26B model from scratch to recover world knowledge, coding fluency, and vision, we start from an Apache-2.0 26.4B/3.4B(5.4B) pretrained multimodal base with native 512K context.
- **Clean Agentic Continual Pre-Training (CPT):** Feed our strictly decontaminated `S1–S5` corpus (`Open-SWE-Traces`, `Nemotron-SFT-Agentic-v4`, `Terminal-Lego`, native Agent Q `ATIF-v1.8` traces, and Coax `#authority` compiler/mutation traces — retaining `resolved=0` and `resolved=1` trajectories with outcome conditioning per `AGENTIC_PRETRAINING_SPEC.md` §3.2).
- **Native Agent Q Wire Grammar + Tassadar `<exec_call>`:** Train directly on either Inkling's reserved special tokens (`<|content_thinking|>`, `<|content_invoke_tool_json|>`) or Agent Q's `<step_zero_briefing>` / `<epoch_ledger>` / `<exec_call>` contract so the model needs **zero prompt-engineering contortions** and emits short, decisive, non-looping trajectories.
- **Zero-Rollout Gate Before Docker:** Score every checkpoint with `#authority runtime/agent/q_agentic_bpb.coax` (`AgenticPPL`, `c2_bpb_full`, Menon `-150` mnat closing-prior gate) before spending a single second on `Terminal-Bench 4.1` or `SWE-bench` Docker rollouts, then promote via Pylon Swarm rollouts (`OO-15`) + TPU GSPO/RLVR + Quarantine Gates 1–6.

### Opportunity 3 — Clean Non-Assistant Personas: `Sarah-Inkling-26B` & Uncensored Local Models Without Abliteration Scars
**Effort:** 1–2 weeks · **Strategic Fit:** Sarah (`docs/research/sarah/06-gcp-hosting-and-training-plan.md`) & OpenAgents Desktop Local Models

Thinking Machines' own model card highlights *"character and non-assistant persona training"* as a primary use case of `Inkling-2-Mini-Base`. Today, OpenAgents ships four separate abliterated/uncensored variants of post-trained `Inkling-2-Mini` (`AD-Q4_K`, `AD-IQ3_S`, `AD-IQ2_M`, `+44 MB` LoRA, `+2.3 GB` Maple overlay) and runs Spellbreaker null-space surgery to strip refusal circuits and corporate assistant phrasing out of aligned models.
- **Direct Persona Post-Training (`Sarah-Inkling-26B`):** Train Sarah's spoken-cadence, concise prosody, emotional continuity, and multimodal awareness directly on top of `Inkling-2-Mini-Base` using curated dialogue + voice-transcript SFT and Bounded-IPO. Because there is zero pre-existing RLHF sycophancy or refusal conditioning, the resulting model sounds natural at much lower LoRA rank / KL shift and pairs cleanly with Psionic's local `Kokoro-82M` / `Orpheus-3B` / `CSM-1B` voice stack (`IE-20`).
- **Sovereign Local Uncensored Variant:** Replace third-party `OBLITERATED` GGUFs (`apps/cli/models.coax`) with our own cleanly post-trained, Apache-2.0, eval-verified, signed-manifest (`--verify-signer`) OpenAgents local checkpoint with full provenance.

### Opportunity 4 — "Colleague-Mode Base" for Company-Aligned Operators
**Effort:** 1–2 weeks (shared pipeline with Opportunity 3) · **Strategic Fit:** `docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md`

`COMPANY_ALIGNED_OPERATORS_SPEC.md` explicitly fights the "over-eager AI assistant" habit (verbose disclaimers, sycophantic agreement, jumping into Slack threads when silence is correct). Fine-tuning a tenant's sovereign `30–100 MiB` Company-Alignment LoRA directly on an instruct assistant forces the small adapter to spend capacity *unlearning* assistant priors before learning the company's taste.
- **Two-Stage Composition:** Build a shared Apache-2.0 **"Colleague-Mode" mid-trained checkpoint** from `Inkling-2-Mini-Base` trained on silence-biased triage, concise executive prose, promise-ledger updates, and anti-assistant rubrics — then train each customer's CMEK-encrypted `30–100 MiB` sovereign LoRA (`Gate 7` surface-equalized Elo) on top of *that* base. Every customer gets sharper colleague behavior in fewer pairwise votes (`300–500` votes) and lower KL drift.

### Opportunity 5 — Variable-Loop (`K = 1..4`) Compute-Adaptive Serving & Custom Agent Q DSpark Drafter
**Effort:** 2–3 weeks · **Strategic Fit:** Inference Engineering Round 2 (`IE-10..IE-12`) & Local Desktop Latency

Look at `config.json`: `loop_config = { core_start: 6, core_end: 18, num_passes: 3, gate_rank: 64, is_varloop: false }`.
- **Adaptive Depth (`varloop`) Mid-Training:** `SWE-PreTrain` showed `Inkling varloop (1–5× train, 3× score)` retains `99%` of fixed-3-pass accuracy (`0.1690` vs. `0.1670` Dev `AgenticBPB`), and `books/psionic/ch267` already implements configurable `K >= 1` slot indexing! Mid-training `Inkling-2-Mini-Base` with randomized `K ∈ {1, 2, 3, 4}` lets `psionic-inkling-serve` run **`K = 1` (`3.4B` active — ~2× faster decode!)** for boilerplate/file-copy/JSON-schema tokens and **`K = 3..4` (`5.4B–6.4B` active)** for complex planning/debugging — or even use **`K = 1` as a zero-extra-memory self-drafter** verified by `K = 3`!
- **Custom Agent Q `mtp.safetensors` (Soft-MTP KL):** Because Base omits `mtp.safetensors`, any custom post-trained `Agent Q-Inkling` or `Sarah-Inkling` checkpoint needs a matched speculative drafter. Using Psionic's already-shipped Stage-6 Soft-MTP KL distillation (`psionic/lib/post-train/distill.coax`, `#1217`), we can train a lightweight `~640 MB` `mtp.safetensors` tuned specifically to Agent Q's XML tool syntax and Coax code patterns — immediately hot-loaded by `psionic-inkling-serve`'s existing DSpark Metal 4 engine (`inkling-metal.c:3418`).

### Opportunity 6 — Dual-Track Training: Tinker Day-1 Prototyping → Sovereign Psionic TPU + Pylon Swarm Production
**Effort:** Day 1 (Tinker) / 2–4 weeks (Psionic TPU + Swarm) · **Strategic Fit:** `One Organism` (`OO-04`, `OO-15`, `OO-16`) & `64× tpu7x` Quota

```mermaid
flowchart LR
    Base["thinkingmachines/Inkling-2-Mini-Base<br/>(Apache 2.0 · 26.4B / 3.4B–5.4B active<br/>1,244 tensors · NVFP4 + MXFP8 · 512K · ViT)"]

    subgraph TrackA["Track A: Immediate Validation (Week 1)"]
        Diff["ΔW Forensics<br/>(Mini − Base 1,244-tensor diff)"]
        Tinker["Tinker API / Cookbook<br/>(Fast LoRA SFT & RLVR sweeps)"]
        Bridge["Tinker LoRA → Psionic GGUF<br/>(Expanded inkling-gguf.c bindings)"]
    end

    subgraph TrackB["Track B: Sovereign Zero-Python Psionic (Weeks 2–5)"]
        Loader["tpu-inkling-loader.c<br/>(NVFP4/MXFP8 → BF16 via ch266)"]
        Graph["inkling2-loop-train-graph.coax<br/>(3-pass checkpointed StableHLO<br/>loop_lr_scale=0.5 · EP=8..32)"]
        TPU["Cloud TPU Fleet<br/>(v6e-8 Spot interactive +<br/>1× tpu7x-1t 192 GiB overnight 32K)"]
        Swarm["Pylon Swarm Rollouts + DiLoCo<br/>(OO-15 / OO-16)"]
    end

    subgraph Ship["Eval-Gated Production Artifacts"]
        Gate["#authority Quarantine Gates 1–7<br/>(q_agentic_bpb + QzCard + TB 4.1)"]
        Serve["psionic-inkling-serve<br/>(Metal 4 + CUDA + Blackwell NVFP4<br/>+ /v1/completions + ViT + DSpark)"]
    end

    Base --> Diff --> Graph
    Base --> Tinker --> Bridge --> Gate
    Base --> Loader --> Graph --> TPU
    Swarm --> TPU --> Gate --> Serve
```

- **Why `Inkling-2-Mini-Base` Is Unusually TPU-Friendly:**
  - `26.39B` params in `BF16` = **`~52.8 GB`**, vs. `113.67 GB` for `Qwen4-35B-A3B` (no `41 GB` PLE table!).
  - **`1× tpu7x-standard-1t` (`192 GiB` HBM3E, 2 PJRT cores)** holds the *entire* BF16 model + activations + `6 B/param` BF16+SR AdamW (`#1220`) or LoRA states on **one single Ironwood chip with zero inter-chip ICI overhead** and `> 100 GiB` headroom for `8K–32K` agentic trajectories!
  - On interactive **`v6e-8` Spot (`256 GiB` HBM across 8 chips, `~$8.80/hr`)**, `128` experts shard evenly at `EP = 8` (`16` experts/chip), `d_model = 2304` (`9 × 256`) and `intermediate_size = 1152` (`4.5 × 256`) pack cleanly onto `256×256` MXUs, and `loop_lr_scale = 0.5` is already codified in `family-registry.coax`.
- **No Vendor Lock-In via Tinker Bridge:** Using Tinker on Day 1 to rapidly validate Agent Q / Sarah / Colleague LoRA recipes costs minimal engineering time; because weights are Apache 2.0, exporting trained LoRA adapters straight into `psionic-inkling-serve` lets us verify real local M5 Max / RTX performance immediately before committing TPU engineering hours.

### Opportunity 7 — Native Multimodal UI / Vision-Agent Fine-Tuning & Direct NVFP4/MXFP8 Serving
**Effort:** 2–3 weeks · **Strategic Fit:** Desktop/iOS UI Agents, Sarah Live Vision, and `OO-09` (Blackwell NVFP4)

- **Zero-Requantization Direct Serving:** Both `Inkling-2-Mini-Base` and `Inkling-2-Mini` ship natively in NVFP4 (`L0–19`) + MXFP8 (`L20–23`). Extending `psionic-inkling-serve` (using `ch266` reference tests + `OO-09` Blackwell `sm_120` NVFP4 kernels + Metal NVFP4 dequant) to `mmap` upstream `.safetensors` directly eliminates GGUF conversion latency, preserves Thinking Machines' exact `fouroversix_mae` quantization fidelity, and cuts disk/RAM footprint to native `18.18 GiB`.
- **Multimodal Base Fine-Tunes:** Wiring the already-pretrained 23-layer `inkling2_vision` encoder (`d=1024`, patch `20`, `2×2` merge) into `psionic-inkling-serve` enables local vision-language fine-tunes straight from `Inkling-2-Mini-Base` for OpenAgents Desktop/Web/iOS screenshot grounding, automated UI testing, and Sarah live-camera companionship — all running locally at `$0.00` on 32 GB Macs or single 24–48 GB NVIDIA GPUs.

---

## 5. Phased Execution Roadmap (`IB-01`–`IB-07`)

Designed for **zero collision** with active `One Organism` Wave 1 / Stage 2A lanes (`Qwen4-35B-A3B` remains the primary production spine until `Agent Q-Inkling 26B` beats it on `Quarantine Gates 1–6`).

| ID | Milestone | Repo / Primary Touchpoints | Prerequisites | Acceptance Criteria (Real E2E) |
| --- | --- | --- | --- | --- |
| **`IB-01`** | **1,244-Tensor `ΔW` Forensics & Base Parity Report** | `evals/agentic-pretrain/` (scratch analysis) + `docs/psionic/` receipt | None (starts immediately) | Exact per-layer/per-module `‖ΔW‖_F`, relative norm, and SVD rank report for `Inkling-2-Mini − Inkling-2-Mini-Base`; verified update to `loop_lr_scale` / target sites in `family-registry.coax` if data warrants. |
| **`IB-02`** | **Base Serving Primitives in `psionic-inkling-serve` (`/v1/completions` + Logprobs + Full LoRA Targets)** | `psionic/platform/inkling-{serve,gguf,metal,cuda}.c` | None | `POST /v1/completions` with `echo`, `logprobs`, and `eos_token_id=199999` support; `inkling-gguf.c` LoRA loader expanded from 3 sites to full attention (`q/k/v/r/o`, `gate_attn`) + MoE (`w13`, `w2`) + `attn_res`; live `AgenticPPL` / `c2_bpb_full` scoring verified on Apple M5 Max & CUDA. |
| **`IB-03`** | **Tinker Day-1 LoRA Bridge & Pilot Recipes (Agent Q + Sarah + Colleague)** | `scripts/` converter + `evals/agentic-pretrain/` + `evals/company-agent-bench/` | `IB-02` | Train 3 pilot LoRAs on `Inkling-2-Mini-Base` via Tinker (`Agent Q XML`, `Sarah spoken-cadence`, `Colleague triage`), convert to signed Psionic GGUF LoRA (`--verify-signer`), run locally on `psionic-inkling-serve` at `$0.00`, and record real `AgenticPPL`, `QzCard`, and `Gate 7` Elo receipts. |
| **`IB-04`** | **Native NVFP4 + MXFP8 Direct Safetensors Loader in `psionic-inkling-serve`** | `psionic/lib/inkling-weights.coax`, `psionic/platform/inkling-{metal,cuda}.c` (`OO-09` synergy) | `OO-09` NVFP4 primitives | Boot upstream `thinkingmachines/Inkling-2-Mini-Base/model-00001-of-00001.safetensors` directly (zero GGUF conversion) on Blackwell `sm_120` and Metal 4 with `< 5e-3` max logit parity against `ch266` CPU reference and `>=` current `IQ4_NL` throughput. |
| **`IB-05`** | **Zero-Python Sovereign TPU Trainer (`tpu-inkling-loader.c` + `inkling2-loop-train-graph.coax`)** | `psionic/lib/tpu/inkling2-loop-train-graph.coax`, `psionic/platform/tpu-inkling-loader.c` | `IB-01` | Pure C11 + StableHLO/PJRT loader dequantizing NVFP4/MXFP8 → BF16 (`M0` parity `<= 5e-3` on 16 golden prompts); 3-pass gradient-checkpointed training live on `v6e-8` Spot (`EP=8`) and single-chip `tpu7x-standard-1t` (`192 GiB`, `seq_len >= 8192`). |
| **`IB-06`** | **`Agent Q-Inkling 26B` CPT/RLVR + `varloop` + Custom Soft-MTP DSpark Head** | `psionic/lib/post-train/{gspo-mopd,distill}.coax`, `docs/agent-q/` | `IB-05` + Pylon `OO-15` | Full decontaminated `S1–S5` CPT + RLVR run on `tpu7x` Flex-Start + Pylon Swarm rollouts; `varloop` (`K=1..3`) speedup receipt; `#1217` Soft-MTP `mtp.safetensors` achieving `>= 1.4×` Metal/CUDA decode speedup; **PASS on `#authority` Quarantine Gates 1–6**. |
| **`IB-07`** | **Wire `inkling2_vision` (23-Layer ViT) Into `psionic-inkling-serve` + Multimodal Fine-Tune** | `psionic/platform/inkling-{metal,cuda,serve}.c` | `IB-04` | Native local image input (`40px..4096px`) in `psionic-inkling-serve` (Metal 4 + CUDA) + verified Desktop/iOS UI grounding & Sarah live-vision evals. |

---

## 6. Guardrails & What Not to Do

1. **Never expose raw `Inkling-2-Mini-Base` to end users in Desktop chat.** Without post-training it will autocomplete prompts rather than follow instructions, ignores conversational turn boundaries (`eos_token_id = 199999`), and carries zero safety/refusal alignment. Gate base-model access behind explicit developer/eval flags (`--raw-completions`, `/v1/completions`) until a checkpoint passes `#authority` Quarantine Gates 1–7.
2. **Never train on re-quantized `IQ4_NL` GGUF weights.** Continual pre-training, SFT, and RLVR must load upstream NVFP4/MXFP8 Safetensors and dequantize cleanly to `BF16` master weights (or run QLoRA over native NVFP4/MXFP8) so post-hoc GGUF quantization noise never compounds into gradients.
3. **Never skip `loop_lr_scale` or `sconv` boundary resets.** Because middle layers (`6..17`) execute `3×` per token, gradients accumulate across all three passes — enforce `family-registry.coax`'s `loop_lr_scale = 0.5` (refined by `IB-01` `ΔW` findings), `require_b1_microbatch = true`, and explicit `sconv` (`k=4`) state zeroing at every packed `doc_id` / `EOS` boundary.
4. **Never drop `Qwen4-35B-A3B` (`v15`) mid-flight.** Keep `Qwen4` shipping through `One Organism` Stages 1–2 while `IB-01..IB-03` run cleanly in parallel with zero file contention; let empirical `Quarantine Gates 1–7` + `Terminal-Bench 4.1` + `$/1M` TCO numbers decide when `Agent Q-Inkling 26B` graduates to a default tier.
