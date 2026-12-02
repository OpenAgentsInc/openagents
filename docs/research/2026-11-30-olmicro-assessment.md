# Olmicro Assessment (`allenai/olmicro`)

**Research date:** November 30, 2026  
**Repository audited:** `https://github.com/allenai/olmicro` (`main` @ `7bb974d`, `testing` @ `01ecc0e`)  
**Upstream links:** [Tech Report](https://allenai.org/papers/olmicro) · [Ai2 Blog](https://allenai.org/blog/olmicro) · [HF Collection](https://huggingface.co/collections/allenai/olmicro-6afa148b120d5e7cae0286e1) · [Evaluations Bucket](https://huggingface.co/buckets/allenai/olmicro-evaluations)

## Evidence Scope

| Evidence level | Scope in this assessment |
| --- | --- |
| **Directly verified in source** | Every file on `allenai/olmicro@main` (43 files) and provenance/verification artifacts on `allenai/olmicro@testing` (`docs/main-suite.md`, `docs/provenance.md`, `docs/verification.md`, `scripts/verify/reference/hero_runs.json`). Independent arithmetic checks on parameter counts and 64K context memory. No scripts from `allenai/olmicro` were executed and no model weights were downloaded. |
| **Reported by Ai2** | Benchmark scores (OlmoBaseEval, MATH-500, AIME 2026), scaling-law fit error, RL post-training gains, and training-time claims from the November 30, 2026 release announcement and tech report metadata. |

---

## 1. Executive Summary

**Olmicro** is a fully open, controlled suite of five small hybrid base language models (**275M, 450M, 810M, 1.4B, and 2.7B parameters**) released by the Allen Institute for AI (Ai2) on November 30, 2026 (*"Olmicro: Scaling Down to Accelerate the Science of Language Models"*, kicking off Ai2's "Beyond the Model" release week). Positioned as a modern 2026 successor to EleutherAI's Pythia suite, Olmicro pairs a **4:1 hybrid of Gated DeltaNet (80%) and gated NoPE full attention (20%)** with **1,707 released checkpoints** across all five sizes and three training stages—each published in both Hugging Face (`safetensors`) and full Olmo-core (weights + optimizer + trainer + data-loader state) formats.

**Bottom line for OpenAgents:**
1. **Not a drop-in coding agent today:** Olmicro ships **base models only** (no SFT/chat tuning, no chat template, no tool-calling training). They do not replace Inkling or frontier coding agents out of the box.
2. **Exceptionally close to Psionic's existing hybrid engine:** Psionic already implements Gated DeltaNet + hybrid attention in Coax for Qwen3.5 (Elephant/Mammoth) across CPU, CUDA, and Metal. Adding native Olmicro support is a small, clean architectural delta (7 specific changes, zero speculative math) and unlocks **Apache-2.0 real-weight hybrid models from 525 MiB (275M) to 5.01 GiB (2.7B) in BF16** that run comfortably on 8–16 GB Macs, CI runners, and edge/iOS targets.
3. **High-value training, RLVR, and reproducibility testbed:** Full step-0 weights, optimizer states, exact Stage 1 pretraining data order, and 5,000-step early loss reference trajectories (`testing` branch) make Olmicro a uniquely grounded reference for Psionic's Coax training stack (`ch129`+) and for cheap verifier-guided RL experiments (Ai2 reports 400 RL steps with zero SFT more than doubling MATH-500 across every size and lifting 2.7B on AIME 2026 from 1.5% to 14.5%).
4. **High-signal engineering gotchas documented in the open:** Three concrete traps directly relevant to Psionic and OpenAgents serving/training are surfaced clearly in the repo: (a) FP32 recurrent SSM state is mandatory in serving (BF16 silently degrades evals), (b) `SkipStepAdamW`'s 128-step rolling window can be poisoned by a single `inf` grad norm (dropping 3.25B tokens in 2.7B pretraining), and (c) pre-tokenizer mismatches silently corrupt numeric tokenization unless `TokenizersBackend` is enforced.

---

## 2. What Is in the Release and Repository

### 2.1 Published Artifacts

- **Code & Model Weights License:** Apache 2.0 (`LICENSE`, `THIRD_PARTY_NOTICES.md`), with Ai2's Responsible Use Guidelines note for research and educational use.
- **Training Data License:** ODC-BY 1.0, served directly from `https://olmo-data.org` (no credentials required).
- **Five Base Model Suites (1,707 total checkpoints):**

| Size | HF Model Repo (BF16 branches) | Olmo-core Bucket (FP32 + optimizer + loader state) | Checkpoints | Stage 1 Final | Stage 2 Final | Stage 3 Final (`main`) |
| --- | --- | --- | ---: | --- | --- | --- |
| **275M** | `allenai/olmicro-275m-base` | `hf://buckets/allenai/olmicro-275m-base` | 212 | `stage1-step0161186` | `stage2-step0038147` | `stage3-step0047684` |
| **450M** | `allenai/olmicro-450m-base` | `hf://buckets/allenai/olmicro-450m-base` | 230 | `stage1-step0179814` | `stage2-step0038147` | `stage3-step0047684` |
| **810M** | `allenai/olmicro-810m-base` | `hf://buckets/allenai/olmicro-810m-base` | 300 | `stage1-step0269926` | `stage2-step0023842` | `stage3-step0023842` |
| **1.4B** | `allenai/olmicro-1.4b-base` | `hf://buckets/allenai/olmicro-1.4b-base` | 327 | `stage1-step0308433` | `stage2-step0011921` | `stage3-step0023842` |
| **2.7B** | `allenai/olmicro-2.7b-base` | `hf://buckets/allenai/olmicro-2.7b-base` | 638 | `stage1-step0604266` | `stage2-step0011921` | `stage3-step0023842` |
| **Total** | | | **1,707** | | | |

- **Checkpoint cadence:** Every 1,000 steps in Stage 1 (including step 0 initialization) and Stage 2; every 5,000 steps in Stage 3 (2.7B: steps 4,000, 5,000, 7,000, and every 1,000 from 10,000 onward), plus every stage's final step. Each bucket checkpoint includes `config.json`, `model_and_optim/`, `train/rank*.pt`, `data_paths.txt`, and `SHA256SUMS`.
- **Evaluations Archive:** `https://huggingface.co/buckets/allenai/olmicro-evaluations`.

### 2.2 Repository Anatomy (`allenai/olmicro`)

The repository is compact (43 tracked files on `main`), clean, and managed via `uv` (Python `>=3.12,<3.14`, Linux-only lockfile):

- `src/olmicro/`
  - `model.py`: Complete architectural definition on `ai2-olmo-core==2.6.0` (`MODEL_SIZES`, `build_model_config`, SM-aware FlashAttention 2/3/4 / SDPA selector).
  - `recipes.py`: Unified `RECIPES` table for all 15 `(size, stage)` runs, `ExperimentConfig`, optimizer/scheduler/HSDP/Ulysses-CP/activation-checkpointing setup, and shared `torchrun` CLI with dotted overrides and `--dry-run`.
  - `data.py` + `data_lists/{pretrain.txt,midtrain.yaml}`: Stage 1 (950 files), Stage 2 (`PinnedMixtureDatasetConfig` across 61 sources / 12,252 files with per-file token prefix pins by global batch size), and Stage 3 (`NumpyPackedFSLDatasetConfig` best-fit packing into 65,536-token sequences).
  - `checkpoints.py`: Programmatic Hub/bucket checkpoint lookup and download helpers.
- `scripts/`
  - `train/{pretrain,midtrain,long_context}.py`: Thin stage entrypoints delegating to `olmicro.recipes.main`.
  - `download_checkpoint.py`: Downloads either Olmo-core bucket checkpoints or HF branches.
  - `convert/convert_olmo_core_to_hf.py`: Byte-for-byte reproducible Olmo-core → HF converter (writes BF16/FP32 `model.safetensors`, pinned Olmo 3 `TokenizersBackend` files, vendored modeling code, and `auto_map`).
  - `inference/{hf_generate,vllm_generate}.py`: Reference Transformers and vLLM generation scripts.
  - `eval/olmo_eval/{run.py,suite.yaml}`: Isolated `olmo-eval` runner pinning four specific `olmo-eval` commits across 9 evaluation bundles.
- `plugins/`
  - `transformers_plugin/`: Registers `model_type="olmicro"` with `AutoConfig`/`AutoModel`/`AutoModelForCausalLM`. Source of truth is `modular_olmicro.py` (inheriting from HF Transformers 5.12.1 `olmo_hybrid`); `configuration_olmicro.py` and `modeling_olmicro.py` are auto-generated from it. Also contains `convert_olmicro_weights_to_hf.py`.
  - `vllm_plugin/`: Standalone `vllm.general_plugins` entry-point package mapping `OlmicroForCausalLM` onto stock vLLM (`vllm>=0.25,<0.26`, also tested with `--no-deps` on `0.19.1`), reusing vLLM's `OlmoHybridGatedDeltaNetAttention` / `OlmoHybridMLP` while adding Olmicro's peri-norm, NoPE, per-head QK-norm, attention output gate, and scaled/normalized embeddings.
- `docs/`: `checkpoints.md`, `training.md`, `evaluation.md`, `inference.md`.
- **`origin/testing` branch (`01ecc0e`):** Contains the verification suite (`scripts/verify/check_{config,init,data,loss,training,conversion_parity}.py`), 15 CSVs of 5,000-step early training loss (`scripts/verify/reference/early_loss/*.csv`), `hero_runs.json` (step-1 CE losses and dataset fingerprints for all 15 runs), `docs/provenance.md`, `docs/verification.md`, and `docs/main-suite.md`.

---

## 3. Model Architecture Deep Dive

Verified directly from `src/olmicro/model.py`, `plugins/transformers_plugin/src/transformers_plugin/modular_olmicro.py`, `modeling_olmicro.py`, and `plugins/vllm_plugin/src/vllm_plugin/olmicro.py`.

### 3.1 Scale Table & Context Memory Footprint

All five models use the identical hybrid block structure, `head_dim = 128`, `n_kv_heads = 8`, `expand_v = 2.0` (`head_v_dim = 256`), `FFN hidden = 8 * d_model` (SwiGLU, bias-free), untied embeddings (`tie_word_embeddings = False`), and padded `vocab_size = 100,352` (`100,278` active tokens).

| Size | Total Params | Non-Embed Params* | `d_model` | Layers (GDN / Attn) | Attn Heads (Q / KV) | GDN Heads (K / V) | FFN Hidden | BF16 Weights | 64K Context Mem (Hybrid)** | 64K Context Mem (All-Attn) |
| --- | ---: | ---: | ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| **275M** | 275,493,760 | 211,268,480 | 640 | 10 (8 / 2) | 8 / 8 (MHA) | 8 / 8 | 5,120 | 0.51 GiB | 0.51 GiB | 2.50 GiB |
| **450M** | 454,166,976 | 377,096,640 | 768 | 15 (12 / 3) | 8 / 8 (MHA) | 8 / 8 | 6,144 | 0.85 GiB | 0.76 GiB | 3.75 GiB |
| **810M** | 810,354,816 | 707,594,368 | 1,024 | 15 (12 / 3) | 16 / 8 (GQA) | 16 / 16 | 8,192 | 1.51 GiB | 0.77 GiB | 3.75 GiB |
| **1.4B** | 1,422,110,720 | 1,293,660,160 | 1,280 | 20 (16 / 4) | 16 / 8 (GQA) | 16 / 16 | 10,240 | 2.65 GiB | 1.03 GiB | 5.00 GiB |
| **2.7B** | 2,688,613,632 | 2,534,472,960 | 1,536 | 30 (24 / 6) | 16 / 8 (GQA) | 16 / 16 | 12,288 | 5.01 GiB | 1.55 GiB | 7.50 GiB |

*\*`num_non_embedding_params` in Olmo-core subtracts input `embeddings.weight` (`100,352 * d_model`) and retains untied `lm_head.w_out.weight`.*  
*\*\*Independently verified at `T = 65,536` with BF16 KV cache on full-attention layers (`2 * 8 * 128 * 65,536 * 2 B = 256 MiB/layer`), FP32 GDN recurrent state (`n_heads * 128 * 256 * 4 B = 1 MiB` for 8 heads / `2 MiB` for 16 heads per GDN layer, O(1) in sequence length), and BF16 3-tap conv1d state (`< 1.2 MiB` total). For 2.7B: `1.500 GiB (6 attn KV) + 0.047 GiB (24 GDN states) + 0.001 GiB (conv) = 1.55 GiB` vs. `7.50 GiB` all-attention (79.4% reduction), matching Ai2's published 1.55 GiB vs. 7.50 GiB figure.*

### 3.2 Key Architectural Choices (and How Olmicro Evolves Past Olmo Hybrid)

1. **4:1 Hybrid Interleaving (`ATTENTION_EVERY = 5`):** Layers `i % 5 == 4` (4, 9, 14, 19, 24, 29) are full softmax attention; the other 80% are Gated DeltaNet (GDN).
2. **NoPE Everywhere:** Full-attention layers use **no rotary or absolute positional embeddings** (`rope=None`, `rotary_emb=None`). Positional ordering is carried through the causal GDN layers and their depthwise short convolutions. This avoids RoPE frequency/YaRN retuning when extending from 8K to 64K (and evaluating to 128K–256K). Note an implementation quirk: `convert_olmicro_weights_to_hf.py` must patch `config.json` with `"rope_parameters": {"rope_theta": null}` because Transformers 5.7+ otherwise fills in `rope_theta = 10000` when `rope_parameters` is missing or `null`.
3. **Peri-Norm on Every Sub-block:** Both GDN and full-attention decoder layers wrap every sequence mixer and SwiGLU MLP with pre-norm and post-norm:
   ```text
   x = x + post_attention_layernorm(mixer(input_layernorm(x)))
   x = x + post_feedforward_layernorm(mlp(ffn_layernorm(x)))
   ```
   All norms are bias-free multiplicative RMSNorm (`weight * rsqrt(mean(x^2) + 1e-6)`). (Contrast Olmo Hybrid: post-norm/reordered-norm on attention, pre-norm on GDN.)
4. **Scaled and Normalized Embeddings:** Input embeddings are multiplied by `sqrt(d_model)` and immediately passed through `embed_norm` (`RMSNorm`, `eps=1e-6`) before layer 0.
5. **Narrow Residual Stream, Wide Mixers and MLPs:** `d_model` stays comparatively narrow (`640` at 275M up to `1,536` at 2.7B), while SwiGLU hidden size is `8 * d_model` (wider than typical 2.67×–4× recipes) and `n_heads * head_dim` exceeds `d_model` at every size (e.g., `1,024` vs `640` at 275M; `2,048` vs `1,536` at 2.7B; GDN `value_dim = 4,096` for 810M–2.7B).
6. **Gated Full Attention with Per-Head QK-Norm:**
   - Separate bias-free `q_proj`, `k_proj`, `v_proj`, `o_proj`, plus an elementwise output gate `attn_gate: Linear(d_model, n_heads * head_dim, bias=False)`.
   - Per-head `RMSNorm(head_dim=128)` on `Q` and `K` after head reshape (unlike Olmo Hybrid's full-dim QK-norm).
   - Elementwise sigmoid gate applied before `o_proj`, computed in FP32 in Olmo-core (`full_precision=True`) and HF Transformers (`sigmoid(attn_gate(x).float()).to(dtype)`). *(Minor implementation note: `plugins/vllm_plugin/src/vllm_plugin/olmicro.py` computes `torch.sigmoid(gate)` without casting to FP32 first.)*
7. **Gated DeltaNet Details:**
   - Separate bias-free `q_proj`, `k_proj`, `v_proj`, `a_proj`, `b_proj`, `g_proj`, `o_proj` and **three separate 4-tap causal depthwise `conv1d` + SiLU** layers (`q_conv1d`, `k_conv1d`, `v_conv1d`, bias-free).
   - **Negative Eigenvalues Allowed (`linear_allow_neg_eigval = True`):** `beta = 2.0 * sigmoid(b_proj(x))` in `[0, 2]` (rather than `[0, 1]`). Allowing `beta > 1` permits negative eigenvalues in the Householder-like transition `I - beta * k k^T`, which improves state-tracking expressivity over standard DeltaNet.
   - **Decay & L2-Norm:** `g = -exp(A_log.float()) * softplus(a_proj(x).float() + dt_bias)`; `Q` and `K` are L2-normalized (`eps=1e-6`), with `Q` scaled by `1 / sqrt(128)`.
   - **Recurrent State Update (per head, shape `[128, 256]` in FP32):**
     ```text
     S = S * exp(g_t)
     kv_mem = k_t^T S
     delta = beta_t * (v_t - kv_mem)
     S = S + k_t delta^T
     out_t = q_t^T S
     ```
   - **Gated Output Norm:** `FusedRMSNormGated(head_v_dim=256, eps=1e-5)` — note `eps=1e-5` (FLA default, different from `rms_norm_eps=1e-6`) — computing `weight * rms_norm(out) * silu(g_proj(x))` before `o_proj`.
8. **Tokenizer Trap:** Every checkpoint config names `allenai/dolma2-tokenizer`, but training actually used the **OLMo 3 pre-tokenizer** (`allenai/Olmo-3-1025-7B`, rev `a81bae42...`, vocab 100,278 padded to 100,352, EOS `<|endoftext|>` = 100257, PAD `<|pad|>` = 100277, no BOS). Numbers, tabs, and punctuation split differently (`"2024"` → `"202" + "4"` instead of `"20" + "24"`). Furthermore, Transformers 5.15 loads `allenai/Olmo-3-1025-7B` as `GPT2Tokenizer` (reverting to GPT-2 pre-tokenization), so Olmicro checkpoints explicitly ship `TokenizersBackend` to preserve `tokenizer.json` verbatim.

---

## 4. Training Recipe, Data, and Reproducibility Audit

### 4.1 Three-Stage Pipeline (`src/olmicro/recipes.py`, `src/olmicro/data.py`)

Each stage starts from the previous stage's final weights with a **fresh optimizer** and reset step counter. Optimizer across all 15 runs: `SkipStepAdamW` (`betas=(0.9, 0.95)`, `weight_decay=0.1` except `0.0` on `embeddings.weight`, `max_grad_norm=1.0`, `z_loss_multiplier=1e-5`, HSDP with BF16 params / FP32 reduce, `float8` disabled, `torch.compile=True`). Global seeds are identical across all sizes: `init_seed=12536`, `model.init_seed=0`, `data_loader.seed=34521` (Stages 1 & 3) / `1337` (Stage 2), `source_mixture_config.seed=1337`, `source_permutation_seed=123`.

| Stage | Data Source (`https://olmo-data.org`) | Token Budget | Seq Len | LR Schedule | Public Exact-Order Repro? |
| --- | --- | --- | ---: | --- | --- |
| **1. Pretrain** | `OLMo-mix-0925-official` (Dolma 3, 950 `.npy` files, ~24 TB: Common Crawl domain splits, Stack-Edu, Wikipedia, etc.) | **100× Chinchilla** (`2,000 × non-embed params`): 422.5B (275M) → 5.069T (2.7B) | 8,192 | 2,000-step warmup, cosine to 10%, 2,000-step linear decay | **Yes (all 5 sizes)** — byte-identical files, order, and fingerprints; resumed loss matches to ~1e-4 / 1e-3 |
| **2. Midtrain** | `OLMo-midtraining-mix-0925-ingredient2-100B` (61 sources, 12,252 files): math ~20% (`dolminos2math` 18.3%, `megamatt` 1.7%), code 20% (`code_fim` 10%, `swallowcode` 10%), QA/instruct ~24% (`reddit`, `flan`, `nemotron-synth-qa`, `sponge`, `rcqa`), reasoning traces ~6.5% (`r1`, `qwq`, `llamanemotron`, `openthoughts2`, `gemini`), quality PDFs & web | **100B** | 8,192 | 1,000-step warmup, linear decay to 0 | **Yes for 275M, 450M, 2.7B**; **No for 810M & 1.4B** (original runs missed 55 of 128 files in one source → 0.18% token diff) |
| **3. Long-Context** | `OLMo-longmino-mix-0925` (1,000 files, best-fit packed in 8-file groups) | **100B** | 65,536 | 1,000-step warmup, linear decay to 0 | **No** — public recipe uses Olmo Hybrid's long-context mix (different sample; original pool not yet public) |

### 4.2 Per-Size Hyperparameters and Original Hardware (`recipes.py`, `testing:docs/provenance.md`)

| Size | Total Tokens (S1+S2+S3) | Stage 1 (LR / Global Batch / GPUs) | Stage 2 (LR / Global Batch / GPUs) | Stage 3 (LR / Global Batch / GPUs / Extras) |
| --- | ---: | --- | --- | --- |
| **275M** | 622.5B | `8e-3` / 2.62M / 32× H100 | `1.6e-3` / 2.62M / 8× H100 | `8e-4` / 2.10M / 8× B200 (`ac=None`) |
| **450M** | 954.2B | `8e-3` / 4.19M / 32× H100 | `1.6e-3` / 2.62M / 16× H100 | `8e-4` / 2.10M / 8× B200 (`ac=None`) |
| **810M** | 1.615T | `2e-3` / 5.24M / 64× H100 | `4e-4` / 4.19M / 8× B200 | `2e-4` / 4.19M / 8× B200 (`ac=None`) |
| **1.4B** | 2.787T | `2e-3` / 8.39M / 256× H100 | `4e-4` / 8.39M / 8× B200 → 32× H100 | `2e-4` / 4.19M / 32× H100 (Ulysses `cp=4`, `fused_linear` Liger CE) |
| **2.7B** | 5.269T | `1e-3` / 8.39M / 128× B300 | `2e-4` / 8.39M / 32× B300 | `1e-4` / 4.19M / 32→64× B300 (`ac=0.9`, `fused_linear` Liger CE) |

### 4.3 Verification Rigor & Provenance Disclosures (`testing` branch)

Ai2's `testing` branch is unusually transparent and documents real warts alongside verification results:
- **7-check reproduction harness (V1–V7):** Compares all 15 configs (V1), step-0 weight init (V2), dataset fingerprints (V3), forward loss on exact batches (V4), step-0 and step-1000 resumed training loss/LR/grad-norm against logged trajectories (V5/V6, matching within `1.4e-5` to `4.6e-4` across 275M–2.7B), and conversion parity across Olmo-core / Transformers / vLLM (V7).
- **Conversion parity:** HF matches Olmo-core top-1 next token at **99.93–99.98%** (bit-exact on A100); vLLM (`FLASH_ATTN` + `mamba_ssm_cache_dtype=float32`) matches **98.65–99.19%** top-1, **100%** top-4, loss diff ≤ `3e-4`. Re-converting released checkpoints reproduces `model.safetensors`, `tokenizer.json`, and modeling files byte-for-byte.
- **Documented `SkipStepAdamW` inf-window bug:** When loss or grad norm exceeds `6σ` over the prior 128 steps, `SkipStepAdamW` skips the optimizer step while still consuming the batch and advancing LR. In 2.7B pretraining, an `inf` gradient norm entered the 128-step rolling window three times (steps 497,785; 527,815; 556,175), turning window statistics non-finite and triggering **3 × 129 consecutive skipped steps (387 steps / 3.25B tokens dropped without weight updates)** until the `inf` aged out. `olmo-core 2.6.0` still exhibits this behavior.
- **Hardware-dependent init:** On a B300, 2.7B reproduces 520 of 568 initial tensors bit-for-bit; the remaining 48 are GDN `A_log`/`dt_bias` tensors drawn via sharded-tensor RNG (dependent on world size), and CUDA random kernel grids scale with GPU SM count across H100 vs. B300.

---

## 5. Reported Empirical Results & Evaluation Harness

### 5.1 Ai2-Reported Headline Results

*(Values below are reported by Ai2 in the November 30, 2026 announcement and charts; not independently re-run here.)*

- **Base Benchmark Scaling (OlmoBaseEval 5-cluster average):**
  - 275M: **27.6%** · 450M: **34.1%** · 810M: **41.5%** · 1.4B: **48.9%** · 2.7B: **56.5%**.
  - **Token efficiency:** Olmicro 2.7B (**56.5%** on **5.27T** total tokens) essentially matches SmolLM3 3B (**56.7%** on **11.2T** tokens) with less than half the training tokens.
  - **Predictable scaling:** A trend line fit to the four smaller models (275M–1.4B) predicts Olmicro 2.7B's 5-cluster average within **0.3 points**.
- **RL Post-Training Without SFT:**
  - Just **400 steps of RL** directly on the base models (no SFT) doubled MATH-500 accuracy at every scale (approx. 275M: 3.1% → 9.3%, 450M: 9.1% → 16.8%, 810M: 10.5% → 23.2%, 1.4B: 23.5% → 45.5%, 2.7B: 37.4% → 77.3%) and lifted 2.7B on held-out **AIME 2026** from **1.5% → 14.5%**.

### 5.2 Evaluation Harness (`scripts/eval/olmo_eval/`)

`scripts/eval/olmo_eval/run.py` + `suite.yaml` orchestrates 9 `olmo-eval` bundles across 4 pinned `olmo-eval` commits (all locking vLLM 0.19.1, torch 2.10, transformers 5.12.1):
- **Default short-context bundles:** `qa_likelihood` (ARC, MMLU, MedMCQA, SciQ, HellaSwag, LAMBADA, WinoGrande, basic skills), `qa_generation` (DROP, Jeopardy, NaturalQs, SQuAD, CoQA), `math` (GSM8K, GSM-Symbolic, Minerva MATH).
- **Code bundles (require Modal sandboxes):** `code` (`olmobase:code:v4`: HumanEval, MBPP, MultiPL-E, BigCodeBench, DS-1000, LeetCode) and `code_fim` (`olmobase:code_fim`).
- **Long-context bundles (4K to 128K, configured with `max_model_len=262144` and `VLLM_ALLOW_LONG_MAX_MODEL_LEN=1`):** `ruler` (RULER v2), `helmet` (recall, RAG, rerank, longQA, summ, ICL), `helmet_cite` (ALCE AutoAIS NLI scorer on an extra GPU), and `state_bench_v2` (under 2K to 128K state-tracking benchmark).
- **Critical serving invariant:** `mamba_ssm_cache_dtype: float32` is enforced everywhere; vLLM's default BF16 recurrent state silently alters outputs and scores without raising an error.

---

## 6. Strategic & Technical Assessment for OpenAgents and Psionic

### 6.1 Native Psionic Porting Assessment: Small Delta from Existing Qwen3.5 / Elephant Engine

Psionic already implements a Coax-native Gated DeltaNet + hybrid full-attention engine on CPU, CUDA, and Metal for Elephant (Qwen3.5-9B) and Mammoth (Qwen3.5-27B) in [delta.coax](../../psionic/lib/delta.coax), [delta-chunks.coax](../../psionic/lib/delta-chunks.coax), [qwen-linear-layer.coax](../../psionic/lib/qwen-linear-layer.coax), [qwen-full-layer.coax](../../psionic/lib/qwen-full-layer.coax), [layer.coax](../../psionic/lib/device/layer.coax), and [delta-chunks-kernels.coax](../../psionic/lib/device/delta-chunks-kernels.coax) (see [ch011-a-hybrid-sequence-model.md](../../books/psionic/ch011-a-hybrid-sequence-model.md) and [model-targets.md](../../psionic/docs/targets/model-targets.md)).

The exact architectural diff between Psionic's existing Qwen3.5 hybrid path and Olmicro is small and completely specified:

| Component | Psionic Qwen3.5 (Elephant / Mammoth) | Olmicro (`olmicro`) | Porting Effort in Psionic |
| --- | --- | --- | --- |
| **Hybrid cadence** | 3:1 (75% GDN, 25% full attn) | 4:1 (80% GDN, 20% full attn; `i % 5 == 4`) | Config table / layer schedule |
| **Positional encoding** | Partial RoPE (64 of 256 dims, base 10M) | **NoPE** (no rotary embeddings anywhere) | Simpler — skip RoPE pass |
| **Block normalization** | Pre-norm with offset RMSNorm (`1 + weight`) | **Peri-norm** (pre + post norm on both mixer & FFN) with standard RMSNorm (`weight`, `eps=1e-6`) + `embed_norm(embed * sqrt(d_model))` | Add post-norm + embed norm, standard weight scale |
| **Full attention** | Fused `q+gate` projection, per-head QK-norm (`256`), sigmoid gate | Separate `q_proj`, `k_proj`, `v_proj`, `attn_gate` (FP32 sigmoid), per-head QK-norm (`128`), `n_kv_heads=8` | Trivial loader/projection wiring |
| **GDN `beta` range** | `beta = sigmoid(b)` in `[0, 1]` | `allow_neg_eigval=True`: **`beta = 2.0 * sigmoid(b)`** in `[0, 2]` | One constant factor in `dl_gates` / `delta.coax` / `delta-chunks.coax` |
| **GDN projections & conv1d** | Fused `in_proj_qkv` + single `conv1d` over `[q\|k\|v]` | Separate `q/k/v_proj` and `q/k/v_conv1d` (kernel=4, SiLU, bias-free) | Concatenate weights at load into Psionic's existing `[q\|k\|v]` layout |
| **GDN head shape** | `dk=128, dv=128`, `n_v_heads = 2 * n_k_heads` | **`dk=128, dv=256`** (`expand_v=2.0`), `n_v_heads = n_k_heads` | CPU `delta.coax`/`delta-chunks.coax` already parameterize `dk`/`dv`; device `dl_scan` in `psionic/lib/device/layer.coax` hardcodes `dv=128` and needs `dv=256` support (e.g., two columns or parameterized `dv`) |
| **GDN output norm** | Per-head RMSNorm (`1 + weight`) + SiLU gate (`z`) | Per-head RMSNorm (`weight`, **`eps=1e-5`**) + SiLU gate (`g_proj`) | Parameterize `eps=1e-5` and standard weight |
| **GDN state precision** | FP32 recurrent state (already Psionic's default) | FP32 recurrent state (mandatory for eval parity) | Already aligned |
| **Tokenizer** | `qwen35-text-v1` (vocab 248,320) | Olmo 3 BPE (`tokenizer.json`, vocab 100,352 padded, no BOS) | Add tokenizer profile honoring Olmo 3 pre-tokenizer |

### 6.2 Concrete Opportunities for OpenAgents

1. **Fast, Apache-2.0 Real-Weight Hybrid Targets for Psionic (CPU / Metal / CUDA):**
   - Current real-weight Psionic models (Elephant 9B, Mammoth 27B, Inkling 2 Mini ~20 GB) require 32 GB+ Macs or large GPUs for full-precision/high-context execution.
   - Olmicro 275M (0.51 GiB BF16) through 2.7B (5.01 GiB BF16; ~1.5 GiB Q4) runs natively on **every Apple Silicon Mac (including 8–16 GB)**, mobile/edge targets, and fast CI harnesses while exercising the exact same Gated DeltaNet + full-attention kernel family as Elephant/Mammoth—and with 64K native context in just 0.51–1.55 GiB.
   - Because upstream `allenai/olmicro` is strictly Linux + CUDA (Triton FLA + FlashAttention 2/3/4, no Metal/MLX/GGUF path), a native Coax/Metal implementation in Psionic would immediately give Apple Silicon users fast local execution that upstream lacks.
2. **Ground-Truth Reference for Psionic's Training & Autodiff Stack:**
   - Psionic's training chapters ([ch129-train-a-whole-model-on-one-gpu.md](../../books/psionic/ch129-train-a-whole-model-on-one-gpu.md) and roadmap) currently validate GPU training on synthetic tiny decoders.
   - Olmicro's released step-0 initializations, optimizer checkpoints, exact Stage 1 data order, and `testing`-branch 5,000-step loss CSVs let Psionic verify real forward/backward/AdamW numerical parity on 275M/450M hybrid checkpoints without guessing expected loss curves.
3. **Cheap RLVR / Post-Training Base for OpenAgents Experiments (e.g., Coax & `gBench`):**
   - Ai2's pure-RL finding (400 RL steps without SFT doubling MATH-500 across 275M–2.7B and taking 2.7B from 1.5% → 14.5% on AIME 2026) demonstrates that these small hybrid bases are unusually responsive to reinforcement learning with verifiable rewards.
   - Combined with 20% code (`code_fim` + `swallowcode`) and 20% math in Stage 2 midtraining plus Apache-2.0 weights, Olmicro 810M/1.4B/2.7B is a strong candidate base for testing compiler-in-the-loop Coax RLVR, local FIM autocomplete, or speculative-decoding draft/routing experiments at a fraction of 9B–30B post-training cost.
4. **Architectural & Operational Lessons to Adopt:**
   - **NoPE + 4:1 GDN + `allow_neg_eigval`:** Cleanest open blueprint yet for long-context small models without RoPE extension gymnastics.
   - **Serving guardrails:** Enforce FP32 recurrent states in any Psionic/vLLM hybrid serving contract (silent BF16 accuracy degradation).
   - **Training guardrails:** Never allow non-finite (`inf`/`NaN`) gradient norms to enter rolling skip-step mean/variance windows; filter non-finite spikes before updating history statistics.

### 6.3 Limitations, Gaps, and Risks

- **Base models only:** No instruct, chat, or tool-calling checkpoints exist yet; deploying in OpenAgents Desktop chat/agent flows requires our own SFT/RL post-training (or waiting for community/Ai2 post-trained derivatives).
- **Not yet upstreamed in `transformers` or `vLLM`:** Requires `trust_remote_code=True` or dual bridge plugins (`olmicro-transformers-plugin` + `olmicro-vllm-plugin`), with strict/bleeding-edge version pins (`torch==2.11.0`, `transformers>=5.12,<5.16`, `vllm 0.25` on CUDA 13, `flash-linear-attention==0.5.2`, `quack-kernels==0.5.3`, `wandb<0.29`). FlashAttention 4 and vLLM cannot share a Python environment due to an `apache-tvm-ffi` conflict.
- **No macOS / Metal / GGUF path upstream:** `uv.lock` targets Linux only (`environments = ["sys_platform == 'linux'"]`); running on macOS via Transformers falls back to slow pure-PyTorch GDN loops.
- **Partial reproducibility gaps in Stages 2 & 3:** Stage 1 pretraining is fully reproducible in data order; Stage 2 differs by 0.18% of tokens on 810M/1.4B; Stage 3's exact packed long-context data pool is not public yet.
- **Unsafe deserialization in converter:** `convert_olmicro_weights_to_hf.py` unpickles PyTorch DCP `.metadata` (`pickle.load` gated by `TRUST_REMOTE_CODE=True`), so conversion must only run on trusted checkpoints.

---

## 7. Recommended Next Steps (If Adopted)

1. **Pin Olmicro 275M (and optionally 1.4B / 2.7B) as a Psionic model target** in [psionic/lib/model-pins.coax](../../psionic/lib/model-pins.coax), recording exact `main` commit SHA, `config.json`, `tokenizer.json`, and `model.safetensors` SHA-256 digests.
2. **Extend Psionic's Gated DeltaNet kernels** for `allow_neg_eigval` (`beta = 2.0 * sigmoid(b)`) and rectangular `dv = 256` in [psionic/lib/device/layer.coax](../../psionic/lib/device/layer.coax), plus a peri-norm + NoPE + FP32-gated attention block; validate token-level parity against `allenai/olmicro-275m-base@main` (and `stage1-step0000000` for init/loss checks).
3. **Evaluate Olmicro 1.4B / 2.7B for RLVR / FIM experiments** (Coax compiler-verified RL or local fill-in-the-middle) once native Psionic execution or a dedicated Linux GPU eval run is scheduled.
