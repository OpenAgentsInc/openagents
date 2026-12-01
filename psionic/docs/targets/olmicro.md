# Olmicro as an end-to-end training, parity, swarm and extension target

Target specification, 2026-11-30. Based on the read-only audit of
`https://github.com/allenai/olmicro` (`main` @ `7bb974d`, `testing` @
`01ecc0e`) recorded in
[Olmicro Assessment](../../../docs/research/2026-11-30-olmicro-assessment.md).
No upstream training, conversion or evaluation script was executed and no
model weights were downloaded during this specification pass.

Part XXIX of [the Psionic book](../../book/SUMMARY.md) (chapters 275–284)
makes Olmicro Psionic's end-to-end open-science hybrid language-model track:
native CPU/Metal/CUDA execution, reverse-mode differentiation of Gated
DeltaNet and NoPE attention, from-scratch 3-stage training to Ai2 parity,
decentralized swarm training on Pylons, zero-SFT and compiler-guided RLVR,
architectural extensions (depth looping, sparse MoE upcycling, ultra-long
context), exact compiled weight cores, and local OpenAgents Desktop / Pylon
deployment.

## Why Olmicro fits Psionic

1. **Five controlled Apache-2.0 hybrid scales.** Olmicro ships 275M, 450M,
   810M, 1.4B and 2.7B base models sharing one 4:1 hybrid architecture
   (80% Gated DeltaNet, 20% NoPE gated full attention), licensed Apache 2.0
   for weights and code with ODC-BY 1.0 public data on `https://olmo-data.org`.
2. **Small porting delta from Elephant and Mammoth.** Psionic already owns
   Gated DeltaNet and hybrid attention in Coax for Qwen3.5
   ([chapter 11](../../book/ch011-a-hybrid-sequence-model.md),
   [chapter 42](../../book/ch042-deltanet-in-chunks.md),
   [chapter 44](../../book/ch044-elephant-on-cuda.md),
   [chapter 47](../../book/ch047-elephant-on-metal.md)). Olmicro requires
   seven bounded extensions: 4:1 layer cadence, NoPE (skipping RoPE),
   peri-norm with standard multiplicative RMSNorm plus scaled/normalized
   embeddings, FP32 elementwise attention output gating with per-head
   QK-norm, `allow_neg_eigval` (`beta = 2 * sigmoid(b)`), rectangular
   `dk = 128, dv = 256` GDN state on device kernels, and `eps = 1e-5` on
   GDN gated output norm with the OLMo 3 pre-tokenizer.
3. **1,707 checkpoints with optimizer and data state.** Every intermediate
   checkpoint across all five sizes and three stages is published in both
   Hugging Face (`safetensors` branches) and Olmo-core (FP32 weights +
   optimizer + trainer + data-loader state) formats, alongside 5,000-step
   early-loss CSVs and `hero_runs.json` on `allenai/olmicro@testing`.
   Psionic's training stack can verify init, data order, forward loss,
   backward gradients, optimizer steps and checkpoint resume against real
   reference runs instead of synthetic toy models alone.
4. **Native Apple Silicon and consumer-hardware swarm fit.** Upstream
   `allenai/olmicro` targets Linux and NVIDIA CUDA only (Triton FLA +
   FlashAttention 2/3/4). At 0.51–5.01 GiB in BF16 (and 0.51–1.55 GiB for
   65,536-token context state), Olmicro runs across 8–16 GB Macs and
   heterogeneous Pylons once Psionic implements native Metal and CUDA
   forward/backward kernels, turning [Part XXVIII](../../book/ch272-bounded-training-windows-and-diloco.md)'s
   Byzantine-safe DiLoCo and Quarantine Optimizer into a live hybrid-LM
   swarm training network.
5. **High-leverage foundation for post-training and extensions.** Ai2 reports
   that 400 steps of pure RL without SFT double MATH-500 across all five
   sizes (2.7B: 37.4% to 77.3%) and raise AIME 2026 from 1.5% to 14.5%,
   while Stage 2 midtraining already contains 20% code (`code_fim` and
   `swallowcode`) and 20% math.

## Scale table and verified memory budgets

All five models share `head_dim = 128`, `n_kv_heads = 8`, `expand_v = 2.0`
(`head_v_dim = 256`), `linear_conv_kernel_dim = 4`, `linear_allow_neg_eigval = true`,
`FFN hidden = 8 * d_model` (SwiGLU, bias-free), untied embeddings, and
padded `vocab_size = 100,352` (`100,278` active tokens, EOS `100257`, PAD
`100277`, no BOS).

| Size | Total params | Non-embed params | `d_model` | Layers (GDN / Attn) | Attn Q / KV heads | GDN K / V heads | FFN hidden | BF16 weights | 64K context mem (Hybrid)* | Stage 1 tokens (100x Chinchilla) |
| --- | ---: | ---: | ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| 275M | 275,493,760 | 211,268,480 | 640 | 10 (8 / 2) | 8 / 8 | 8 / 8 | 5,120 | 0.51 GiB | 0.51 GiB | 422.5B |
| 450M | 454,166,976 | 377,096,640 | 768 | 15 (12 / 3) | 8 / 8 | 8 / 8 | 6,144 | 0.85 GiB | 0.76 GiB | 754.2B |
| 810M | 810,354,816 | 707,594,368 | 1,024 | 15 (12 / 3) | 16 / 8 | 16 / 16 | 8,192 | 1.51 GiB | 0.77 GiB | 1.415T |
| 1.4B | 1,422,110,720 | 1,293,660,160 | 1,280 | 20 (16 / 4) | 16 / 8 | 16 / 16 | 10,240 | 2.65 GiB | 1.03 GiB | 2.587T |
| 2.7B | 2,688,613,632 | 2,534,472,960 | 1,536 | 30 (24 / 6) | 16 / 8 | 16 / 16 | 12,288 | 5.01 GiB | 1.55 GiB | 5.069T |

*\*Computed at `T = 65,536`: BF16 KV cache on full-attention layers (`256 MiB/layer`), FP32 GDN recurrent state (`1 MiB/layer` at 8 heads, `2 MiB/layer` at 16 heads), and BF16 3-tap conv1d state (`< 1.2 MiB` total). Stages 2 and 3 add 100B tokens each, bringing total training tokens to 622.5B, 954.2B, 1.615T, 2.787T and 5.269T.*

## Mandatory parity and safety invariants

Every Part XXIX implementation must enforce four invariants learned directly
from the upstream audit:

1. **Mandatory FP32 GDN recurrent state.** Serving and evaluation must keep
   the `[heads, 128, 256]` Gated DeltaNet recurrent state in FP32. Upstream
   documents that BF16 recurrent state silently degrades benchmark scores
   without throwing an error.
2. **Exact OLMo 3 pre-tokenizer.** Training configs name
   `allenai/dolma2-tokenizer`, but training tokens used the OLMo 3
   pre-tokenizer (`allenai/Olmo-3-1025-7B`, rev `a81bae42...`), which splits
   numbers (`"2024"` as `"202" + "4"` rather than `"20" + "24"`), tabs and
   punctuation differently. Admission must verify `tokenizer.json` digest
   and refuse GPT-2/Dolma-2 pre-tokenizer drift.
3. **Explicit NoPE admission.** Full-attention layers carry zero rotary
   embeddings. Checkpoints must never silently inherit a default `rope_theta`.
4. **Sanitized `SkipStepAdamW` window.** Upstream `olmo-core 2.6.0` lets an
   infinite gradient norm enter the 128-step rolling mean/stddev window,
   causing 129 consecutive skipped steps (387 steps / 3.25B tokens dropped in
   Ai2's 2.7B pretraining). Psionic's `#authority` optimizer must reject
   non-finite steps *before* updating rolling statistics while preserving an
   explicit reproduction flag when matching upstream skip traces.

## Part XXIX delivery sequence (Chapters 275–284)

All ten chapters start as unimplemented design drafts and graduate one gate
at a time under [the four promotion rules](../../book/README.md#promoting-a-draft-to-a-teaching-chapter):

1. **Pin and execute (`ch275`–`ch276`):** Freeze pins, tokenizer contract,
   and 7-item GDN/NoPE delta; verify CPU binary64, Metal and CUDA forward
   and greedy-decode parity across all five scales.
2. **Differentiate and reproduce from scratch (`ch277`–`ch279`):** Derive
   and check exact GDN + NoPE backward passes; reproduce Stage 1 pretraining
   (V1–V7 checks against `hero_runs.json` and 5,000-step loss CSVs), Stage 2
   midtraining, Stage 3 64K long-context extension, and 9-bundle `olmo-eval`
   benchmark parity.
3. **Swarm training on Pylons (`ch280`):** Split Olmicro across heterogeneous
   Mac and NVIDIA Pylons via DiLoCo windows (`ch272`), 6-tier Byzantine
   verification (`ch273`), Quarantine Optimizer promotion (`ch274`), 5-layer
   hybrid super-block pipelines, and async branch-train-merge swarms.
4. **Post-training and extensions (`ch281`–`ch283`):** Reproduce 400-step
   zero-SFT MATH-500 / AIME 2026 RL and build Coax compiler-guided RLVR;
   extend trained trunks with Inkling-style depth looping (`ch267`),
   Branch-Train-MiX sparse MoE upcycling (`ch061`), 256K–1M hybrid context,
   1,707-checkpoint weight surgery (`ch255`), and frozen compiled exact
   cores (`ch236`–`ch237`).
5. **Ship locally (`ch284`):** Deliver quantized Metal/CUDA Olmicro FIM
   specialists, routers and exact-verified speculative drafters into
   OpenAgents Desktop and the Pylon mesh.
