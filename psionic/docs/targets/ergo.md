# Amazon Ergo as an inference target

Read-only survey and implementation spec, 2026-12-01. Metadata, configs,
safetensors headers (via HTTP range reads), model cards and license were read
from Hugging Face. No full weight shards were downloaded and no upstream code
was run.

## Collection overview

[Amazon Ergo](https://huggingface.co/collections/Amazon-FMR/amazon-ergo)
(released December 1, 2026 by Amazon Frontier Model Research) is a 1.1T-total /
55B-active Mixture-of-Experts causal language model tuned for software
engineering and long-horizon agentic coding with a 1M-token context window.

| Repository (revision) | Precision | Disk size | Shards | Role |
| --- | --- | --- | --- | --- |
| [`Amazon-FMR/Ergo`](https://huggingface.co/Amazon-FMR/Ergo) (`5700ec7df58ec686f71aff5705e640c03aa530f9`) | MXFP4 (routed experts) + BF16/F32 | 626 GB (`625,993,710,592` B) | 65 | Primary Psionic target |
| [`Amazon-FMR/Ergo-mxfp8`](https://huggingface.co/Amazon-FMR/Ergo-mxfp8) | MXFP8 | 1.17 TB | 65 | Higher-precision 8-bit |
| [`Amazon-FMR/Ergo-bf16`](https://huggingface.co/Amazon-FMR/Ergo-bf16) | BF16 | 2.22 TB | 65 | Reference & quantization source |
| [`Amazon-FMR/Ergo-dspark`](https://huggingface.co/Amazon-FMR/Ergo-dspark) | BF16 (3B) | ~6 GB | — | Speculative decoding draft model (`DSparkDraftModel`, 5-layer Qwen3, taps Ergo layers `[1, 16, 31, 46, 61]`, `block_size=8`) |

## Architecture as configured

From `config.json`, `tokenizer_config.json`, and safetensors headers of shards
1–3 of `Amazon-FMR/Ergo`:

- **Shape.** 64 layers (`num_hidden_layers = 64`), `hidden_size = 8192`,
  `vocab_size = 262144` (untied `tok_embeddings.weight` and `output.weight`),
  `max_position_embeddings = 1048576`, `rms_norm_eps = 1e-12`,
  `rope_theta = 1000000.0`.
- **Hybrid Local/Global GQA.** 64 query heads, 8 KV heads, `head_dim = 128`,
  fused QKV projection (`wqkv.weight: [10240, 8192]`), per-head QK-Norm
  (`q_norm.weight: [128]`, `k_norm.weight: [128]`).
  - `global_attention_every_n_layers = 4`: 16 global attention layers (using
    **NoPE** — no rotary position embeddings) and 48 local sliding-window layers
    (`local_attention_window = 512`, using **interleaved float64 RoPE** after
    QK-Norm).
  - No MLA and no cross-layer KV sharing.
- **Pre- and post-norms with variance-preserving residual gates.** Every layer
  has `attention_norm.weight`, `post_attention_norm.weight`,
  `post_attention_residual.scale`, `ffn_norm.weight`, `post_ffn_norm.weight`,
  and `post_ffn_residual.scale` (all `F32 [8192]`). Each residual gate computes
  `branch_gate = sigmoid(w)`,
  `residual_gate = sqrt(1 + branch_gate) * exp(-0.5 * softplus(w))`
  (preserving `branch_gate^2 + residual_gate^2 == 1`).
- **Layer 0 (dense FFN).** `num_dense_blocks = 1`,
  `first_dense_intermediate_size = 32768`, non-gated **ReLU²**
  (`max(0, x)^2`) with `up.weight: [32768, 8192]` and
  `down.weight: [8192, 32768]` (BF16).
- **Layers 1–63 (MoE).**
  - **256 routed experts**, `top_k = 8` active per token,
    `moe_intermediate_size = 4096`.
  - **Routing.** `moe_routing_method = "sigmoid_topk"`,
    `moe_load_balance_strategy = "deepseek"`, `router_bias: F32 [256]`,
    `gate_kernel: BF16 [8192, 256]`,
    `moe_routed_scaling_factor = 2.8284271247461903` ($\sqrt{8}$). Matches
    `psionic/lib/deepseek/router.coax` (`DrProfile.v3`) semantics.
  - **Per-expert output norm.** `moe_expert_output_rms_norm = true` with
    `expert_output_norm.scale: F32 [256, 8192]`.
  - **Shared expert.** 1 dense shared expert (`shared_intermediate_size = 8192`,
    `shared_up_proj: BF16 [8192, 8192]` stored `[in, out]`,
    `shared_down_proj: BF16 [8192, 8192]` stored `[in, out]`,
    `shared_expert_output_norm.scale: F32 [8192]`).
- **MXFP4 expert packing.** Only the routed MoE experts (`up_proj`, `down_proj`)
  are quantized in `Amazon-FMR/Ergo`; all attention, shared expert, dense layer
  0, norms, gate, embeddings, and LM head remain BF16 or F32:
  - `up_proj`: `U8 [256, 4096, 4096]` (packed 2× FP4 E2M1 per byte → logical
    `[256, 4096, 8192]`), `up_proj_scale`: `U8 [256, 4096, 256]` (UE8M0, 1 scale
    per 32 values).
  - `down_proj`: `U8 [256, 8192, 2048]` (logical `[256, 8192, 4096]`),
    `down_proj_scale`: `U8 [256, 8192, 128]`.
  - This matches `psionic/lib/mxfp4.coax` and `psionic/lib/gptoss/types.coax`
    (`GEncoding.mxfp4`).
- **Shard layout (1 shard per layer).** 65 shards total, 1,275 tensors:
  - `model-00001-of-00065.safetensors` (12.9 GB): `tok_embeddings.weight`
    (`F32 [262144, 8192]`), `norm.weight` (`F32 [8192]`), `output.weight`
    (`BF16 [262144, 8192]`).
  - `model-00002-of-00065.safetensors` (1.38 GB): Layer 0 (12 tensors).
  - `model-00003`..`00065-of-00065.safetensors` (~9.71 GB each): Layers 1–63
    (20 tensors each).
- **Tokenizer & response format.** `ErgoTokenizer`, `bos_token = "<bos>"` (2),
  `eos_token = "<ctrl100>"` (1), `pad_token = "<pad>"` (0). Structured response
  tags: `Assistant<ctrl0>`, reasoning `<ctrl1>...</ctrl2>`, tool calls
  `<ctrl3>...</ctrl4>` (JSON), content terminated by `<ctrl100>` or `<eos>`.

## License boundary

`Amazon Ergo Open-Weights License` permits commercial use, modification,
fine-tuning, quantization, and redistribution subject to:
1. Including the license and adhering to Exhibit A (Acceptable Use Policy).
2. **Model-as-a-Service revenue threshold (Section 3):** Offering Ergo via API
   or hosted endpoint where third parties control inputs and receive outputs
   requires a separate written agreement with Amazon **only if** aggregate gross
   revenue of Licensee and affiliates exceeds **US$20,000,000** in any
   consecutive 12-month period. Internal use, research, and embedding Ergo to
   power features of OpenAgents' own products are exempt.
3. No reverse-engineering or reconstruction of Amazon's training data.

## Hardware, splitting, and GCloud deployment

- **Single consumer Mac / workstation:** Too large to hold resident (626 GB
  weights; ~30 GB active weights/token). Local development works cleanly using
  only shards 1–3 (~24 GB) for 1-layer parity, or **2× 512 GB Mac Studios**
  pipeline-split (~32 layers each) for full resident inference.
- **NVIDIA GPUs (primary):** Native MXFP4 on Blackwell (`8× B200` / `8× B300` /
  `8× RTX PRO 6000` 768 GB) or software MXFP4 dequant on Hopper (`8× H200`
  1.13 TB). `8× H100` (640 GB) is too tight for 626 GB + KV cache.
- **AWS Trainium3 / Google TPUs:** Psionic has no Neuron or XLA/TPU backend;
  target CUDA and Metal.
- **Pipeline splitting across Psionic instances:** Because Ergo has no
  cross-layer KV sharing and ships 1 shard per layer, pipeline parallelism (PP)
  is the cleanest first distributed mode. Each stage hop transmits only one
  residual vector (`8192 × 2 B = 16 KB` BF16 or `32 KB` F32 per token), and each
  worker only downloads its assigned shards (~78 GB/worker for an 8-way split).
- **GCP testing:** Do **not** disturb the live `psionic-rtx6000-pylon` VM (1×
  RTX PRO 6000 at 96/98 GiB VRAM running 5 Pylons). Provision a dedicated
  on-demand/Spot 8-GPU VM (`a3-ultragpu-8g`, `a4-highgpu-8g`, or 8× RTX PRO 6000
  `g4`) in `openagentsgemini` only for Milestone C after Milestone A & B pass
  locally.

## Quantization feasibility (sub-4-bit)

Because Amazon released `Amazon-FMR/Ergo-bf16` (2.22 TB) alongside MXFP4
(626 GB), sub-4-bit quantization is feasible:

| Target format (routed experts; attn/shared/emb BF16 or Q8_0) | Est. total size | Fits on |
| --- | --- | --- |
| Official MXFP4 (`Amazon-FMR/Ergo`) | 626 GB | 8× RTX PRO 6000 / 8× H200 / 2× 512 GB Mac |
| Dynamic `IQ3_XS` / `Q3_K` (~3.2 bpw) | ~460–490 GB | 1× 512 GB Mac Studio (tight) / 6× RTX PRO 6000 |
| Dynamic `IQ2_XS` / `Q2_K` (~2.2–2.5 bpw) | ~320–380 GB | 1× 512 GB Mac Studio / 4× RTX PRO 6000 |
| Dynamic `IQ1_M` (~1.75 bpw) | ~250–275 GB | 1× 384–512 GB Mac (high coding quality risk) |

**Psionic readiness & recommended approach:**
- Psionic already implements GGUF decoders (`psionic/lib/quantized.coax`,
  `psionic/lib/kquant.coax` covering `Q2_K`–`Q6_K`, `IQ4_NL/XS`, `IQ3_XXS/S`,
  `IQ2_XXS/XS/S`) plus an importance-weighted quantizer and `QzCard` quality
  gate.
- Producing a high-quality 2–3 bit quant from scratch requires an **importance
  matrix (`imatrix`)** calibration pass over coding/agentic prompts on the full
  model, followed by quantization. Because Ergo is 1 safetensors shard per
  layer (~35 GB in BF16), the quantization step itself can run **shard-by-shard
  streaming** with <100 GB scratch disk once an `imatrix` exists.
- **Recommendation:** Prioritize native MXFP4 (Milestones A–C) and GGUF loading
  for community dynamic quants (Unsloth/bartowski) via `kquant.coax`; see
  [ergo-small.md](ergo-small.md) for the full `#14245` mixed-precision
  (`Ergo-1.1T-Maya-S`), tiered-cache, expert-pruning (`Ergo-E64` / `Ergo-32L`),
  and Cloud TPU calibration/distillation/RLVR specification.

## Milestones

- **Milestone A (Local, $0 cloud):** Pin `Amazon-FMR/Ergo`, implement
  `psionic/lib/ergo/` (types, manifest, stage-scoped shard planner, 256/8
  `sigmoid_topk` router, hybrid local/global GQA with QK-Norm, dense layer 0,
  MXFP4 MoE layer with `expert_output_norm` + shared expert), and verify 1-layer
  real-weight parity (shards 1–3, ~24 GB) against reference outputs.
- **Milestone B (Multi-instance Pipeline):** Add live TCP / Unix-socket
  pipeline-stage transport to `psionic/lib/stage-run.coax` +
  `psionic/platform/`, and prove bit-identical logits between an unsplit run and
  a 2-stage multi-process split.
- **Milestone C (Full 1.1T on GCP):** Provision an 8-GPU GCP VM in
  `openagentsgemini`, run 8 Psionic stage workers (8 layers/GPU, ~78 GB/GPU),
  benchmark TTFT / decode tok/s, and wire optional Pylon serving.
- **Follow-up (Quantization & DSpark):** GGUF dynamic quant loading (`IQ2`/`IQ3`
  for single 512 GB Mac) and `Amazon-FMR/Ergo-dspark` 3B speculative decoding.
