# Muse Glimmer 1.5 Integration Plan (`P0 GGUF → P1 NVFP4 → P2 INT4 → P3 BF16`)

**Date:** 2026-12-18
**Tracking Issues:** Epic [#14846](https://github.com/OpenAgentsInc/openagents/issues/14846) · P0 [#14847](https://github.com/OpenAgentsInc/openagents/issues/14847) · P1 [#14848](https://github.com/OpenAgentsInc/openagents/issues/14848) · P2 [#14849](https://github.com/OpenAgentsInc/openagents/issues/14849) · P3 [#14850](https://github.com/OpenAgentsInc/openagents/issues/14850)
**Scope:** `OpenAgentsInc/psionic` (`vendor/psionic`), `@openagentsinc/agent` (`packages/agent`), `apps/psionic-code`, `apps/desktop`, and OpenAgents Cloud (`/api/v1`)
**Source Collection:** [https://huggingface.co/collections/meta-models/muse-glimmer-15](https://huggingface.co/collections/meta-models/muse-glimmer-15) (Apache-2.0)

---

## 1. Executive Summary & Product Positioning

Meta Superintelligence Labs released **Muse Glimmer 1.5** (`30B`, Apache-2.0): a `29.6B`-parameter multimodal dense causal Transformer (`27.8B` text trunk + `1.8B` ViT-G/14 perception encoder) paired with `2.8B` 5-layer **DFlash-2** (`block_size = 16`) block-diffusion speculative drafters and quantization-aware-distilled (`QAD`) 4-bit checkpoints (`INT4` and `NVFP4`).

Across agentic coding and terminal benchmarks, Muse Glimmer 1.5 (`xhigh`) delivers a major step-up at consumer local memory footprints (`~18 GiB` weights + drafter):

| Benchmark | Muse Glimmer 1.5 (`xhigh`) | Qwen4-35B-A3B (`xhigh`) | Inkling 2 Mini (`xhigh`) | Muse Glimmer 1.0 (`high`) |
| :--- | ---: | ---: | ---: | ---: |
| **Terminal-Bench 4.1 (AA)** | **34.9%** | 21.2% | 5.6% | 0.5% |
| **DeepSWE v1.1 (`mini_swe_agent_v2`)** | **74.1%** | 63.0% | 48.2% | 4.4% |
| **FrontierCode-AA 2.0 (AA)** | **26.2%** | 16.1% | 15.1% | 1.3% |
| **Agent's Last Exam (`ALE v1.1`)** | **39.7%** | 28.9% | 20.7% | 13.2% |
| **OSWorld v2.1** | **32.1%** | 17.2% | 10.0% | 1.9% |
| **AA Intelligence Index (`v5.0.2`)** | **34** | 25 | 20 | 6 |
| **Avg Output Tokens / Task (AA)** | **66.2K** | 205.1K | 151.8K | 26.1K |

### Local Lineup in Psionic Code (`v0.3+`)

Muse Glimmer 1.5 joins our two existing first-party local Psionic models as the third managed local model (`local/muse-glimmer-1.5`), while keeping `PQ4A` (`local/pq4a`) as the `#1` startup default:

| Model ID | Display Name | Serving Binary & Port | Architecture & Quantization | Disk Footprint | Hardware Floor |
| :--- | :--- | :--- | :--- | ---: | :--- |
| `local/pq4a` *(default)* | PQ4A 1217 — Psionic Qwen 4 Abliterated | `psionic-qwen4-serve` (`127.0.0.1:8093`) | `Qwen4-35B-A3B` MoE + `v35_L11_24` LoRA + `DFlash2 B=8` | `22.4–46.4 GiB` | ≥24 GB Mac / ≥16 GB CUDA |
| `local/mistral-5-nano` | Mistral 5 Nano — NemoChonk 95B-A7B | `psionic-nemochonk-serve` (`127.0.0.1:8095`) | `95B-A7B` Shortcut MoE (`MXFP4` + 32 GDP + 8 MQA) | `54.2 GiB` | ≥64 GB Mac / ≥16 GB CUDA + 64 GB RAM |
| `local/muse-glimmer-1.5` *(new)* | Muse Glimmer 1.5 — 30B + DFlash2 | `psionic-glimmer-serve` (`127.0.0.1:8096`) | `29.6B` Dense Hybrid SWA/Global (`QAD Q4_K` + `DFlash2 B=16`) | `16.36 GiB` (`17.91 GiB` w/ `mmproj`) | ≥24 GB Mac / ≥20 GB CUDA |

Because Muse Glimmer 1.5 is a **dense** `27.8B` text trunk (reading ~14.6 GiB per forward pass in 4-bit, vs ~3B active parameters in `PQ4A`), single-token autoregressive decode is strictly memory-bandwidth-bound (~35–50 tok/s unspeculated on M5 Max). **Pairing every Muse Glimmer 1.5 base checkpoint with its matching 5-layer DFlash-2 speculative drafter (`B = 16`, `K = 15` draft slots) is mandatory** so amortised coding decode reaches `100–160+ tok/s`.

---

## 2. Canonical Collection Inventory (`meta-models/muse-glimmer-15`)

All 8 repositories in the official Hugging Face collection (captured 2026-12-18, Apache-2.0):

### 2.1 `meta-models/Muse-Glimmer-1.5-30B-GGUF` (P0 — Local Mac & Consumer GPU)
- **Pinned Revision:** `916bf4e6737f6e99751310a7d4c569f21da516aa`
- **Artifacts (Base + DFlash-2 Drafter + Vision Projector bundled in one repo):**

| File | Bytes | GiB | SHA-256 | Role |
| :--- | ---: | ---: | :--- | :--- |
| `Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` | `15,686,273,440` | `14.61` | `ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91` | Lossless `Q4_K` repack of QAD `INT4` (`gs=256`) text trunk (`731` tensors) |
| `dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` | `1,883,980,192` | `1.75` | `f60ab6dee1087d830cea161e8b9aa0190fe4e1dd857a78caa892aa2664f461d2` | 5-layer `DFlash2` (`B=16`) speculative drafter (`81` tensors) |
| `mmproj-Muse-Glimmer-1.5-30B-INT4.gguf` | `1,664,293,760` | `1.55` | `7b7ccaf0d05732d42c6c41add16616086cffdf426c7c55b9460db82429da2827` | 50-layer ViT-G/14 (`Q4_1`/`Q8_0`) + `BF16` 3-layer vision adapter (`810` tensors) |

### 2.2 `meta-models/Muse-Glimmer-1.5-30B-NVFP4` + `-NVFP4-assistant` (P1 — Blackwell & Cloud)
- **Trunk Revision:** `10be8b0abc62ea899ac715f7d9ad29517b203604` (`5` shards, `17,401,429,896` B / `16.21 GiB` weights + `tokenizer.json` `28,129,897` B `c9dbee66967b58f31a7c27f723c3760da3526ccd0427578e8905b0abb0031c4d`)
  - `model-00001-of-00005.safetensors`: `4,453,729,620` B (`577b775ce43d7b3d25bc5e4ee0e7d816ec7ad5c0c9228e1381c6c8bb4c426ebc`)
  - `model-00002-of-00005.safetensors`: `4,486,716,256` B (`902df414111bb503977d1f9b37543d4bd4e97790344dfe4729e61f0952cb383d`)
  - `model-00003-of-00005.safetensors`: `4,486,716,240` B (`e7f1b594a42bf44e5777fd34736b5825ce87b7625dbc70d1577d95623d8dfddd`)
  - `model-00004-of-00005.safetensors`: `2,243,357,852` B (`8d18a0b35eaf0d2d4a0cb6d1bc4a5b5642e4659ae7e1e5b275006110d1aa8b4b`)
  - `model-00005-of-00005.safetensors`: `1,730,909,928` B (`331a47e37b049a1bc10e1c37bcc30ae8558046618ec048a491d5fac7f3fad32b`)
- **Assistant Revision:** `29586efd3008f8df8f0c6fd573ec283e3cd85e43`
  - `model.safetensors`: `1,870,223,840` B / `1.74 GiB` (`afc273ea55477d3a64e32082ad3b06f4b55004146d4f7e96e4f990eef0a07cfe`)

### 2.3 `meta-models/Muse-Glimmer-1.5-30B-INT4` + `-INT4-assistant` (P2 — Native `fractional_q4` `W4A8`)
- **Trunk Revision:** `a40eef960bfbb0afd41ced4ba1fc168f46d968bf` (`4` shards, `16,020,236,592` B / `14.92 GiB`)
  - `model-00001-of-00004.safetensors`: `5,365,367,904` B (`86f1da0b23f94cb766313474d805bf10638b0e6fe5506bc3a3562404023b84c5`)
  - `model-00002-of-00004.safetensors`: `5,325,425,088` B (`2c2ada974242d0d6b67197770fcbe385422a58d6cd1aaa1277f98f2827b3d926`)
  - `model-00003-of-00004.safetensors`: `3,674,087,016` B (`f2e095e0014e501e72918e99f9c3dbd87198326778285f4b4df0ee9c051a0b03`)
  - `model-00004-of-00004.safetensors`: `1,655,356,584` B (`6508c18bc571cbda27c20d9108741641b9ac0cf4bc180efc1cf032512650acd5`)
- **Assistant Revision:** `1966a87abdb368b106ae19d1382667ecf6d0b928`
  - `model.safetensors`: `1,750,416,504` B / `1.63 GiB` (`65247c973f2469b9766c89d3792a57f58977aef0231b0509dab86810ba5d962e`)

### 2.4 `meta-models/Muse-Glimmer-1.5-30B` + `-assistant` (P3 — Fleet Parity & Surgical LoRA)
- **Trunk Revision:** `4bc2b4050e6e7ea0d989131dbe55d7eb5b1a72aa` (`12` `BF16` shards, `59,553,432,752` B / `55.46 GiB`)
- **Assistant Revision:** `f8417c127ef82fd30337acd210ea2a89c9f9f65c` (`model.safetensors`, `5,544,328,424` B / `5.16 GiB`, `8efd4ed1bdafd9f0b606a58a5c6d7fe36ae56cc0b64989140a0c5f1a8cbeecfa`)

### 2.5 `meta-models/Muse-Glimmer-1.5-30B-ExecuTorch` (Reference Only — Not Shipped)
- **Revision:** `07516b672ef4b9a08400ced2d10454b0a2e1e584` (`.pte` / `.ptd` / `.ptn` artifacts for Meta's Python/ExecuTorch `muse-inference` wrapper; useful only as a Helion kernel tile reference in `metal-int4-text/provenance/helion/m5/helion_8da4w_kernels.json`). Psionic ships zero Python/ExecuTorch dependencies.

---

## 3. Exact Architecture, Forward-Pass & Protocol Specification

### 3.1 Text Trunk (`general.architecture = "muse-glimmer"`)
- **Dimensions:** `n_layer = 52`, `n_embd = 6656`, `n_ff = 19968`, `n_head = 32`, `n_head_kv = 2` (`16:1` GQA), `head_dim = 128` (`Q = 4096`, `K = 256`, `V = 256`), `vocab_size = 202,048` (untied `token_embd.weight` and `output.weight`, both `Q4_K` `[6656, 202048]`).
- **Hybrid Attention & Position Encoding (`[SWA, SWA, SWA, Global] × 13`):**
  - Layers where `il % 4 != 3` (`39` layers): **Sliding-Window Causal Attention** (`sliding_window = 2048`) with **interleaved (`NORM`) RoPE** (`freq_base = 500,000.0`, `dim = 128`, consecutive pairs `(2i, 2i+1)` — `conversion/muse_glimmer.py` unpermutes HF's half-split Q/K rows at GGUF export time).
  - Layers where `il % 4 == 3` (`13` layers: `3, 7, 11, ..., 51`): **Full Global Causal Attention (`1M+` context)** with **NoPE (`layer_rope_theta = 0`)** — zero RoPE applied to Q or K.
- **Exact Layer Equations (GGUF Tensor Conventions):**
  1. **Input Embedding + Unweighted RMSNorm:**
     $$h_0 = \text{RMSNorm}_{\text{unweighted}}(\text{Embed}(x), \epsilon = 10^{-5})$$
  2. **Per-Layer Tap & Pre-Attention Norm** (`weight + 1` already folded in GGUF `attn_norm.weight`):
     - Record `layer_inp[il] = h_{il}` (tapped at `il ∈ {2, 14, 26, 38, 50}` — i.e., output of layers `{1, 13, 25, 37, 49}` — for DFlash-2).
     - $u = \text{RMSNorm}(h_{il}, \epsilon = 10^{-5}) \odot W_{\text{attn\_norm}}^{(il)}$
  3. **QKV, Synthesized QK-Norm, Conditional SWA RoPE & Pre-`wo` Sigmoid Output Gate:**
     - $Q = W_q u \in \mathbb{R}^{32 \times 128}$, $K = W_k u \in \mathbb{R}^{2 \times 128}$, $V = W_v u \in \mathbb{R}^{2 \times 128}$
     - Per-head RMSNorm ($\epsilon = 10^{-5}$): $Q \leftarrow \text{RMSNorm}_{128}(Q) \odot w_{q\_\text{norm}}$ (where $w_{q\_\text{norm}} = 3.87$ absorbed `qk_scale_factor`), $K \leftarrow \text{RMSNorm}_{128}(K) \odot w_{k\_\text{norm}}$ ($1.0$).
     - If `il % 4 != 3`: apply `NORM` RoPE ($\theta = 500{,}000$) to $Q$ and $K$.
     - $A = \text{SDPA}(Q, K, V, \text{scale} = 1/\sqrt{128}, \text{window} = \text{is\_swa}(il) ? 2048 : \infty) \in \mathbb{R}^{4096}$
     - $G = \sigma(W_{\text{attn\_gate}} u) \in \mathbb{R}^{4096}$
     - $o = W_o (A \odot G) \in \mathbb{R}^{6656}$
  4. **Post-Attention RMSNorm ($\epsilon_{\text{post}} = 10^{-8}$, distinct from $10^{-5}$!):**
     - $h'_{il} = h_{il} + \text{RMSNorm}(o, \epsilon = 10^{-8}) \odot W_{\text{post\_attention\_norm}}^{(il)}$
  5. **SwiGLU FFN + Post-FFN RMSNorm ($\epsilon_{\text{post}} = 10^{-8}$):**
     - $v = \text{RMSNorm}(h'_{il}, \epsilon = 10^{-5}) \odot W_{\text{ffn\_norm}}^{(il)}$
     - $f = W_{\text{down}} (\text{SiLU}(W_{\text{gate}} v) \odot (W_{\text{up}} v))$
     - $h_{il+1} = h'_{il} + \text{RMSNorm}(f, \epsilon = 10^{-8}) \odot W_{\text{post\_ffw\_norm}}^{(il)}$
  6. **Final Norm, Scaled LM Head & Gemma-Style Tanh Softcap:**
     - $z = (W_{\text{output}} (\text{RMSNorm}(h_{52}, \epsilon = 10^{-5}) \odot W_{\text{output\_norm}})) \cdot s_{\text{logit}}$ where $s_{\text{logit}} = 0.1961161345243454 = 1/\sqrt{26}$
     - $\text{logits} = 20.0 \cdot \tanh(z / 20.0)$

### 3.2 DFlash-2 Speculative Drafter (`general.architecture = "dflash"`, `B = 16`)
- **Dimensions:** `n_layer = 5`, `n_embd = 6656`, `n_ff = 19968`, `n_head = 32`, `n_head_kv = 8` (`4:1` GQA), `head_dim = 128`, `sliding_window = 2048` on all 5 layers, **NeoX half-split RoPE (`(i, i+64)`, $\theta = 500{,}000$)** — note this differs from the trunk's `NORM` RoPE!
- **Shared Target Tensors:** Shares `token_embd.weight` and `output.weight` directly with the trunk (zero duplicate embedding/head VRAM!), plus target `logit_scale = 0.1961161345243454` and `final_logit_softcapping = 20.0`.
- **Dual-Mode Execution:**
  1. **Context KV Injection (`build_inject`):** Concatenates the 5 tapped trunk hidden vectors `[layer_inp[2], layer_inp[14], layer_inp[26], layer_inp[38], layer_inp[50]]` (`33,280` dims), projects via `fc.weight` (`[33280 -> 6656]`, `Q4_K`) + `enc.output_norm.weight` (`eps = 1e-5`), and for each of the 5 draft layers projects `wk`, `wv`, applies `attn_k_norm` + NeoX RoPE to `K`, and writes `(K, V)` into the 2048-slot SWA KV cache at the committed context positions.
  2. **16-Token Block Diffusion + 2-Tap Grouped Conv + Pairwise Selector (`build_layers` + `build_dflash2_selector`):**
     - Input block of `B = 16` tokens: `[anchor_tok, MASK (201818) × 15]` embedded via trunk `token_embd.weight` (no input RMSNorm on DFlash).
     - Each layer `0..4`:
       - `u = RMSNorm(inpL, attn_norm, 1e-5)`
       - Dynamic 2-tap grouped conv (`conv_kernel_size = 2`, `conv_group_size = 16` → `416` groups, `proj = 1664` `BF16`, `base = [6656, 2, 2]` `F32`): compute `dyn = attn_conv_proj @ u`; apply `conv(u, dyn, base, side=0)` before QKV; run **bidirectional-within-block** SWA attention (`Q` attends to cached context K/V inside window `2048` + all `16` tokens in the current draft block) with `attn_q_norm`, `attn_k_norm`, and NeoX RoPE; project `wo`; apply `conv(attn_out, dyn, base, side=1)` after `wo`; residual `ffn_inp = cur + inpL`.
       - Same pre/post 2-tap grouped conv (`ffn_conv_proj`, `ffn_conv_base` `side=0` before SwiGLU and `side=1` after `ffn_down`) around SwiGLU FFN; residual `inpL = cur + ffn_inp`.
     - Final `cur = RMSNorm(inpL, output_norm, 1e-5)`, logits via shared trunk `output.weight` + `logit_scale` + `softcap = 20`.
     - **Bilinear `rank = 256, top_k = 16` Candidate Selector Walk:**
       - Extract `top_k = 16` candidate IDs $C_p$ and unary logits $U_p$ at each draft slot $p \in \{1..15\}$, plus hidden gate $g_p = W_{\text{selector\_hidden}} h_p \in \mathbb{R}^{256}$.
       - Transition score from predecessor token $u$ (at $p-1$, with $p=1$ anchored at `anchor_tok`) to candidate $v \in C_p$:
         $$S_p(u, v) = U_p(v) + \langle E_{\text{succ}}[v], E_{\text{pred}}[u] \odot g_p \rangle$$
       - Select greedy/Viterbi path across $p = 1..15$ (`K` configurable `1..15`, default `K = 7` or `15`), verify `[anchor_tok, d_1, ..., d_K]` in a **single batched trunk forward pass**, accept lossless greedy / rejection-sampled prefix, inject accepted trunk `layer_inp` taps into DFlash KV cache in one batch, and emit `1 .. K+1` tokens per step.

### 3.3 Tokenizer & ATEM Multi-Channel Chat / Tool Protocol
- **Tokenizer:** `o200k` / `inkling2` GPT-4o pre-tokenizer (`ignore_merges = true` direct token lookup before rank-based BPE merges), `200,000` BPE tokens + `2,048` special tokens (`200000..202047`):
  - `<|begin_of_text|> = 200000`, `<|end_of_text|> = 200001`, `<|eom|> = 200007`, `<|eot|> = 200008`, `<|finetune_right_pad|> = 200018`, `<|start|> = 200022`, `<|message|> = 200023`, `<|image_start|> = 200080`, `<|image_end|> = 200081`, `<|image|> = 200090`, `<|video|> = 200091`, `<|patch|> = 200092`, `mask_token_id = 201818`.
- **Reasoning Effort Mapping:** `low -> 8`, `medium -> 32`, `high -> 256`, `xhigh -> 512` (`Reasoning strength: <N>.` in `<|start|>system<|message|>...<|eot|>`).
- **ATEM Channel Envelope:**
  - Generation prompt ends with `<|start|>assistant`; model emits ` to=<recipient><|message|>...` terminated by `<|eom|>` (turn continues) or `<|eot|>` (turn ends):
    - ` to=self<|message|>{thinking}<|eom|>` → streamed as `reasoning_content` (`ReasoningDelta` in Psionic Code) and replayed verbatim in multi-turn history so KV prefix cache stays 100% intact.
    - ` to=commentary<|message|>{preamble}<|eom|>` → streamed as user-visible `content` (`Delta`) prior to tool calls.
    - ` to=<tool_name><|message|><atem:function_calls>\n<atem:invoke name="<tool_name>">\n<atem:parameter name="<k>"><v></atem:parameter>\n</atem:invoke>\n</atem:function_calls>(<|eom|>|<|eot|>)` → parsed with schema-aware scalar/JSON coercion (like `qwen4XmlToolCalls.ts`) and emitted as OpenAI `tool_calls` deltas (`ToolCallDraft` / `ToolCallReady`).
    - ` to=user<|message|>{final_answer}<|eot|>` → streamed as final `content` (`Delta`) with `finish_reason: "stop"`.
  - Tool results serialize back as `<|start|>tool <name><|message|><tool_output name="<name>">\n{content}\n</tool_output><|eot|>`.

---

## 4. Phased Implementation Plan (`P0 → P1 → P2 → P3`)

### Phase P0 — Native Local GGUF + DFlash-2 (`local/muse-glimmer-1.5` on `:8096`) *(Shipping First)*
1. **`OpenAgentsInc/psionic` (`psionic-glimmer-serve` + `glimmer-kernels.metal`):**
   - `#authority` Coax module `psionic/lib/glimmer/config.coax`: GGUF hyperparameter/shape admission (`52L`, `[SWA×3, Global]×13`, `post_norm_eps = 1e-8`, `logit_scale`, `softcap = 20`), `DFlash2` (`B=16`) tap/window/selector config validation, and `ReasoningEffort -> {8, 32, 256, 512}` mapping with zero surviving mutants.
   - Coax Metal 4 compute kernels `psionic/lib/glimmer/metal-kernels.coax` (`glimmer-kernels.metal`): zero-copy `mmap` (`pm_wrap`) `Q4_K` SIMD-group GEMV (`T=1`) & tiled `B=16` verify/prefill GEMM, unweighted & weighted `RMSNorm` (`1e-5` and `1e-8`), per-head QK-norm + conditional `NORM` RoPE (trunk) / `NEOX` RoPE (DFlash-2), `32Q/2KV` SWA-2048 & full-context GQA SDPA + pre-`wo` sigmoid gate, SwiGLU, `DFlash2` 2-tap grouped conv + `rank=256, top-16` selector lattice, and softcapped LM head + GPU argmax.
   - `psionic/platform/glimmer-{metal.h,metal.c,serve.h,build.sh}`: `o200k`/`inkling2` BPE tokenizer (`ignore_merges = true`), exact ATEM Jinja prompt renderer & streaming `<atem:function_calls>` / `to=self` / `to=commentary` / `to=user` state-machine parser, KV + DFlash-2 prefix-cache snapshot/restore for instant multi-turn coding TTFT, `/tmp/psionic-metal-heavy.lock` single-slot Metal admission via `metal-host.m`, and OpenAI-compatible HTTP SSE server (`/health`, `/props`, `/server_info`, `/v1/models`, `/v1/chat/completions` with `: oa-status` prefill heartbeats and `psionic_metrics`).
2. **`@openagentsinc/agent` (`packages/agent/src/sidecars/`):**
   - Add `"muse-glimmer-1.5"` to `PsionicModelFamily` in `catalog.ts`, pinning `MUSE_GLIMMER_1_5_Q4K_VARIANT` (`15,686,273,440` B, SHA-256 `ded20b3b...`), `MUSE_GLIMMER_1_5_DFLASH2_COMPANION` (`1,883,980,192` B, SHA-256 `f60ab6de...`), and optional `MUSE_GLIMMER_1_5_MMPROJ_COMPANION` (`1,664,293,760` B, SHA-256 `7b7ccaf0...`).
   - Add `MUSE_GLIMMER_1_5_MODEL_PACK` (`engineBinary: "psionic-glimmer-serve"`, default companion `dflash`, optional `mmproj`) in `modelPacks.ts`, and recognize `muse-glimmer` / `dflash` architectures in `ggufInspector.ts`.
3. **`apps/psionic-code` Parity with `PQ4A` & `Mistral 5 Nano`:**
   - Extend `ManagedModelId` (`"local/pq4a" | "local/mistral-5-nano" | "local/muse-glimmer-1.5"`), `discoverInstalledLocalPsionicModels`, `ensureLocalPsionicServer` (`--dflash2`, `--max-slots 1`), and `/models` lifecycle management (download, `.part` resume, pause, verify, load, unload, delete) on port `:8096`.
   - Wire `local/muse-glimmer-1.5` (aliases `muse-glimmer-1.5`, `muse-glimmer`, `glimmer-1.5`, `glimmer`, `local/glimmer`) across `provider.ts`, `/model` picker (`[auto-boot]` / `[download]`), `Shift+Tab` primary model cycle, single-slot Metal handoff (`:8093 <-> :8095 <-> :8096`), `turnLoop.ts` `reasoning_content` prefix-cache preservation, compaction, subagents, and `$0.00` local cost ledger.
4. **BEP-52 Swarm Indexing:**
   - Compute BEP-52 Merkle roots & v2 infohashes for the 3 pinned GGUF files via `openagents-swarm` and attach `swarm` locators in `catalog.ts`.

### Phase P1 — Blackwell `NVFP4` Local & OpenAgents Cloud `/api/v1`
1. **Blackwell `SM120` CUDA Runtime (`psionic-glimmer-serve` Linux CUDA):**
   - Load `meta-models/Muse-Glimmer-1.5-30B-NVFP4` + `Muse-Glimmer-1.5-30B-NVFP4-assistant` (`1x16` block `NVFP4` weights + FP8 block scales + FP32 tensor scale, `NVFP4` FFN activations, `BF16` attention/head activations, and `NVFP4` global KV cache without global scale on the 13 global layers + `BF16` on the 39 `SWA-2048` layers) reusing `psionic/lib/qwen4/kernels-sm120-nvfp4.coax` primitives; benchmark on `psionic-rtx6000-pylon`.
2. **Multimodal ViT-G/14 Vision & Video (`mmproj` / `vision_tower`):**
   - Implement the 50-layer ViT-G/14 (`patch_size = 14`, `merge_size = 2`, `use_ij_pos_encoding = true`, `Conv3d(kt=2)` slab sum for images and `4x` temporal compression for video) + 3-layer GELU adapter (`1536 -> 4096 -> 6656`), enabling `isVisionCapableEndpoint` for `muse-glimmer` in `providerCloud.ts` / `provider.ts`.
3. **OpenAgents Cloud (`openagents/muse-glimmer-1.5`):**
   - Expose `openagents/muse-glimmer-1.5` through `https://openagents.com/api/v1` (`providerCloud.ts` + `apps/web` model catalog + `pnpm --dir apps/web check:docs`) backed by TEE/Blackwell `NVFP4 + DFlash2 B=16` replicas deployed strictly via `scripts/deploy-psionic-conf.sh`.

### Phase P2 — Native `fractional_q4` (`INT4w / INT8a`) Engine Track
1. **Direct `packed_quant_config.json` Safetensors Unpacker & `W4A8` Kernels:**
   - Implement `fractional_q4` (`group_size = 256` packed 4-bit codes + FP16 scale + FP16 fractional offset `fp16(low / scale)`) + dynamic per-token symmetric `INT8` (`[-127, 127]`) linear activations + `group_size = 32` `fractional_q4` global KV cache in `vendor/psionic`.
   - Target Apple M5 Neural Accelerators (`psionic/lib/qwen4/kernels-m5-tensorops.coax`) and pre-Blackwell NVIDIA `INT8` Tensor Cores (`SM80`/`SM89`) to unlock the `W4A8` prefill & batch-verify compute speedup that `Q4_K` GGUF (`W4A16`) leaves unused, shrinking disk/RAM footprint to `14.92 + 1.63 GiB`.

### Phase P3 — `BF16` Golden Parity & Psionic Surgical LoRA (`PG15A`)
1. **Golden Reference & `oa-parity-gate.coax`:**
   - Stage `meta-models/Muse-Glimmer-1.5-30B` (`BF16`) + `-assistant` on fleet training/bench storage (never in end-user `/models`) to run top-1/KL parity gates across `Q4_K`, `NVFP4`, and `fractional_q4` kernels.
2. **Psionic Glimmer 1.5 Surgical LoRA (`PG15A`):**
   - Stock Muse Glimmer 1.5 carries a `98.3%` cyber refusal rate that can over-refuse legitimate binary auditing, fuzzing, and reverse-engineering workflows. Run `psionic/tools/oa-surgical-harvest.coax` + mid-layer rank-surgical LoRA training (mirroring `PQ4A v35_L11_24`) and verify zero regression on Terminal-Bench 4.1 before shipping an optional `~80 MB` `PG15A` adapter companion.
