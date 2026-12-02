# Ergo on Smaller Machines & Smaller Ergo Variants: Quantization, Tiered Execution, Weight Surgery, and Cloud TPU Distillation Spec

Architecture, exact byte/bandwidth math, Psionic book synthesis, Coax-first module plan, Cloud TPU calibration/training pipeline, and milestone gates for running `Amazon-FMR/Ergo` (1.1T total / 55B active MoE) on smaller workstations/clusters (**Track 1**, issue `#14245`) and creating smaller, faster Ergo variants for 16 GB – 256 GB machines and single-host Spot Cloud TPUs (**Track 2**).

Date: 2026-12-01. Grounded against `origin/main` (`941a5db1f0`), [psionic/docs/targets/ergo.md](ergo.md) (`#14246`), [psionic/docs/targets/tpu.md](tpu.md) (Milestones 1–3 zero-Python Coax → StableHLO → PJRT C API TPU stack), issue `#14245` (`Ergo-dspark` speculative decoding shipped on CUDA in `2d0f4f5ceb` / `7441f680c2`), [docs/googlecloud/2026-11-11-capacity-update.md](../../../docs/googlecloud/2026-11-11-capacity-update.md), and [books/psionic/SUMMARY.md](../../book/SUMMARY.md).

---

## 1. Executive Summary & The 5-Rung Ergo Family Ladder

No single compression trick spans from a `768 GiB` Cloud TPU slice down to a `16–32 GB` developer laptop:
- Even at **2.11 bits/weight**, `Amazon-FMR/Ergo`'s `1,082.3B` routed-expert weights + `23.2B` dense trunk occupy **`310.9 GB` (`289.6 GiB`)**, and pushing full `1.1T` weights below ~2 bits destroys multi-step coding reliability.
- Conversely, training a compact model from scratch discards the trillions of tokens of software-engineering pretraining already baked into `Amazon-FMR/Ergo`'s `64`-layer `H = 8192` trunk and `16,128` routed experts.

Combining Psionic's existing inference, quantization, caching, mesh, weight-surgery, and training chapters with our live **Cloud TPU (`v7x` / `v5p` / `v6e`)** and **CUDA (`ergo-tp16-dspark.cu`)** engines yields **two orthogonal tracks** forming a **5-Rung Ergo Family Ladder**:

1. **Track 1 — Full `1.1T` Ergo on Smaller Hardware (Zero Parameter Pruning, `#14245`):**
   - **Per-role mixed-precision quantization (`Ergo-1.1T-Maya-S`, `353.58 GiB`):** Applies Chapter 101's Maya-S recipe (`IQ2_XXS`/`IQ3_XXS` inner experts, `IQ2_S`/`IQ3_S` outer-8-layer experts, `Q8_0` dense trunk, `F32` routers/norms/residual gates) via shard-streaming block-256 Hessian-GPTQ from `Amazon-FMR/Ergo-bf16` (`< 100 GB` scratch disk), polished by **zero-overhead Cloud TPU F32 norm/router KL tuning**.
   - **Packed NoPE KV cache (`ch098` / `ch282`), tiered hot-expert caching (`ch096`), expected-gain DSpark (`ch102`), and clean stage/mesh splitting (`ch186`–`ch199`):** Puts full `1.1T` Ergo resident on **1× 512 GB Mac Studio**, **4× RTX PRO 6000 (`384 GiB`)**, **2× 256 GB / 4× 128 GB Mac Thunderbolt meshes**, **1× RTX PRO 6000 (`96 GiB`) + 384 GB DDR5 RAM** (tiered hot cache), and **2-host Spot `v6e-16` TPUs** (`~$8.8/hr`).
2. **Track 2 — Smaller Versions of Ergo via Weight Surgery, Looped Blocks, and Cloud TPU Distillation + RLVR:**
   - **Coding-pruned Sub-MoEs (`Ergo-E128` `564B` and `Ergo-E64` `294B`, keeping the full `54.7B`-active 64-layer trunk):** Retains the top `128` or `64` coding-active experts per layer from TPU routing telemetry + **4–8 hr Spot TPU router/norm/LoRA KL recovery**. **`Ergo-E64-Maya-S` (`105.44 GiB`) fits 100% resident inside the `107.5 GiB` Metal working set of a single 128 GB MacBook Pro (`M4/M5 Max`)** and on a **single-host Spot `v6e-8` TPU (`~$4.4/hr`)**.
   - **Super-block depth + expert surgery (`Ergo-32L-E64` `147B-A28B`, `79.68 GiB` MXFP4+Q8 / `54.40 GiB` Maya-S) + optional `K = 2` middle-block looping (`ch267` / `ch282`):** Drops 8 low-influence 4-layer `[3× SWA-512 + 1× Global NoPE]` super-blocks + multi-billion-token TPU hidden/logit distillation + `coax` RLVR (`ch281`), fitting **single 80–96 GB GPUs**, **64 GB Macs**, and **4-chip Spot `v6e-4` TPUs (`~$2.2/hr`)** at **2× decode tok/s**.
   - **Domain-adapted drafter (`Ergo-Dspark-OA-3.2B`) & compact Ergo-tokenizer student (`Ergo-Code-22B-A4B`, `12.26 GiB`):** Trained on offline `Ergo-1.1T` TPU coding trajectories + sparse top-128 logits + `coax check/test/mutate` GRPO RLVR (`ch281`) for **16–32 GB developer laptops and consumer RTX GPUs**.

### Master Hardware × Variant Ladder

| Rung | Artifact | Params (Total / Active) | Weight Footprint | `B=1` Active Read | Primary Target Hardware | Projected Decode (`B=1` / `+ DSpark`) | Cloud TPU Build Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **0** | `Ergo-1.1T` *(official MXFP4 + BF16)* | `1,105.6B` / `54.8B` | `625.99 GB` (`583.00 GiB`) | `59.87 GB/tok` | TPU `v7x-4` (`768 GiB`), `v5p-16` (`760 GiB`), `16× A100` (`640 GB`), `8× PRO 6000`, `2× 512 GB Mac` | `140–220` / `280–420 tok/s` (`v7x-4`); `77.4` / `187.4 tok/s` (`16× A100` live) | `$0` *(released)* |
| **1a** | `Ergo-1.1T-IQ3` *(Q8 trunk + IQ3/IQ4)* | `1,105.6B` / `54.8B` | `475.36 GB` (`442.71 GiB`) | `36.72 GB/tok` | `1× 512 GB Mac Studio` *(tight)*, `6× PRO 6000` | `16–19` / `30–36 tok/s` (M3 Ultra) | `~$25–$60` *(imatrix + GPTQ)* |
| **1b** | **`Ergo-1.1T-Maya-S`** *(Ch 101 mixed IQ2/IQ3 + Q8 trunk + TPU norm polish)* | `1,105.6B` / `54.8B` | **`379.66 GB` (`353.58 GiB`)** | **`33.73 GB/tok`** | **`1× 512 GB Mac Studio`**, **`4× RTX PRO 6000` (`384 GiB`)**, `2× 256 GB` / `4× 128 GB` Mac mesh, `1× PRO 6000 + 384 GB RAM` *(tiered)*, TPU `v6e-16` | `18–21` / **`34–42 tok/s`** (M3 Ultra); `145–175` / **`260–320 tok/s`** (`4× PRO 6000`); `22–35 tok/s` (`1× PRO 6000` tiered) | `~$60–$95` *(imatrix + GPTQ + F32 norm KL)* |
| **2a** | `Ergo-E128-Maya-S` *(128 coding experts/layer)* | `564.3B` / `54.7B` | `202.03 GB` (`188.15 GiB`) | `33.47 GB/tok` | **`1× 256 GB Mac Studio`**, `2× H200`, **single-host TPU `v6e-8`** (`256 GiB`) | `18–21` / **`35–43 tok/s`** (M3 Ultra 256G); `240–310` / **`440–580 tok/s`** (`v6e-8`) | `~$80–$140` *(Spot `v5p-16` / `v6e-32`)* |
| **2b** | **`Ergo-E64`** *(64 coding experts/layer: MXFP4+Q8 or Maya-S)* | `293.6B` / `54.7B` | `168.41 GB` (`156.85 GiB`) MXFP4 · **`113.21 GB` (`105.44 GiB`) Maya-S** | `40.24` · **`33.34 GB/tok`** | **`1× 128 GB MacBook Pro` (`M4/M5 Max`)**, `192 GB Mac`, `2× PRO 6000`, **single-host TPU `v6e-8`** | `12–15` / **`22–28 tok/s`** (M5 Max 128G); `250–330` / **`460–600 tok/s`** (`v6e-8`) | `~$90–$160` *(Spot router + LoRA KL)* |
| **3** | **`Ergo-32L-E64`** *(8 super-blocks, opt. `K=2` loop; MXFP4+Q8 or Maya-S)* | `147.0B` / `28.3B` *(`41.5B` @ `K=2`)* | `85.56 GB` (`79.68 GiB`) MXFP4 · **`58.41 GB` (`54.40 GiB`) Maya-S** | `21.33` · **`17.94 GB/tok`** | **`1× 96 GB RTX PRO 6000`**, **`1× 64 GB Mac`** *(wired limit)*, `128 GB Mac` *(MXFP4)*, **TPU `v6e-4`** (`~$2.2/hr`) | `65–80` / **`120–150 tok/s`** (`1× PRO 6000`); `22–26` / **`40–50 tok/s`** (M5 Max) | `~$350–$600` *(Spot distill + `coax` RLVR)* |
| **4** | `Ergo-Code-22B-A4B` + `Ergo-Dspark-OA-3.2B` | `21.7B` / `3.9B` + `3.24B` drafter | `13.16 GB` (`12.26 GiB`) + `3.4 GB` Q8 drafter | `3.27 GB/tok` | **`24–32 GB` Macs**, **`16–24 GB` RTX 4080/4090/5090**, OpenAgents Desktop local tier | `85–125 tok/s` (M4/M5 Pro/Max); `110–180 tok/s` (RTX 4080/5090) | `~$15` *(DSpark-OA)*; `~$400–$700` *(22B student)* |

---

## 2. Exact Tensor, Byte, and Bandwidth Anatomy of `Amazon-FMR/Ergo`

Following Chapter 33 ([ch033-measure-the-work-and-plan-the-memory.md](../../book/ch033-measure-the-work-and-plan-the-memory.md)) and Chapter 101 ([ch101-mayas-recipe-v41-flash-on-one-card.md](../../book/ch101-mayas-recipe-v41-flash-on-one-card.md)), every byte of the `1,275` tensors across the `65` shards of `Amazon-FMR/Ergo` (`5700ec7df58ec686f71aff5705e640c03aa530f9`) is accounted for with **zero residual (`Diff = 0` against `ER_TOTAL_BYTES = 625,993,710,592` in [psionic/lib/ergo/types.coax](../../lib/ergo/types.coax))**:

| Component | Shards | Shape & Released Dtype | Parameters | Exact Released Bytes | Share of Params | Share of `B=1` Decode Traffic |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `tok_embeddings.weight` | Shard 1 | `F32 [262144, 8192]` | `2,147,483,648` | `8,589,934,592` (`8.59 GB`) | `0.19%` | `~0.00%` *(1 row = 32 KB)* |
| `norm.weight` + `output.weight` | Shard 1 | `F32 [8192]` + `BF16 [262144, 8192]` | `2,147,491,840` | `4,295,000,064` (`4.30 GB`) | `0.19%` | `7.17%` (`4.30 GB`) |
| Attention + norms/gates (`× 64`) | Shards 2–65 | `wqkv BF16 [10240,8192]`, `wo BF16 [8192,8192]`, `q/k_norm F32 [128]`, 6× `F32 [8192]` | `9,666,822,144` | `19,339,997,184` (`19.34 GB`) | `0.87%` | `32.30%` (`19.34 GB`) |
| Layer 0 dense FFN (`× 1`) | Shard 2 | `up, down BF16 [32768, 8192]` | `536,870,912` | `1,073,741,824` (`1.07 GB`) | `0.05%` | `1.79%` (`1.07 GB`) |
| Shared experts + routers + expert norms (`× 63`) | Shards 3–65 | `shared_up/dn BF16 [8192,8192]`, `gate BF16 [8192,256]`, `bias F32 [256]`, `shared_norm F32 [8192]`, `expert_out_norm F32 [256,8192]` | `8,720,506,624` | `17,706,287,104` (`17.71 GB`) | `0.79%` | `28.72%` (`17.19 GB` active) |
| **Non-routed trunk subtotal** | Shards 1–65 | BF16 + F32 | **`23,219,175,168` (`23.22B`)** | **`51,004,963,840` (`51.00 GB` / `47.50 GiB`)** | **`2.10%`** | **`69.98%` (`41.90 GB/tok`)** |
| **Routed experts (`63 × 256`)** | Shards 3–65 | `up U8 [256,4096,4096]` + `UE8M0 [256,4096,256]`; `dn U8 [256,8192,2048]` + `UE8M0 [256,8192,128]` | **`1,082,331,758,592` (`1,082.33B`)** | **`574,988,746,752` (`574.99 GB` / `535.50 GiB`)** | **`97.90%`** | **`30.02%` (`17.97 GB/tok` @ `top_k=8`)** |
| **Exact Checkpoint Total** | **65 shards** | **1,275 tensors** | **`1,105,550,933,760` (`1.1056T`)** | **`625,993,710,592` (`625.99 GB` / `583.00 GiB`)** | **`100.00%`** | **`100.00%` (`59.87 GB/tok`)** |

### Four Structural Insights Directly From the Byte Table

1. **Capacity vs. bandwidth live in opposite tensors (`97.9%` vs. `70.0%`):**
   - **Memory capacity** is `91.85%` routed experts (`574.99 GB`), so fitting onto smaller RAM/VRAM requires compressing or pruning routed experts (`67,108,864` params = `35.65 MB` MXFP4 per expert).
   - **Single-stream decode latency** is **`69.98%` dense trunk** (`41.90 GB/tok` BF16/F32 vs. `17.97 GB/tok` active MXFP4 experts). Quantizing only the dense BF16 matrices (`wqkv`, `wo`, `dense0`, `shared_up/down`, `tok_embeddings`, `output`) to `Q8_0` (`34/32` B/val) or `MXFP8` (`33/32` B/val, already published in `Amazon-FMR/Ergo-mxfp8`) shrinks the dense trunk from `51.00 GB` → **`25.46 GB` (`23.71 GiB`)** and cuts `B=1` active decode reads from `59.87 GB/tok` → **`40.63 GB/tok` (`1.47×` faster decode)** before touching a single routed expert.
2. **Never drop attention below 8 bits by default (`ch269` / Locals audit lesson):**
   - In [psionic/docs/inkling-vs-locals-audit.md](../inkling-vs-locals-audit.md) (§3.2), 4-bit `Q4_0` attention dropped 1,024-token top-1 agreement against 8-bit to `79%` and degraded perplexity from `18.5 → 24.8`. Every default Ergo recipe in this spec keeps `wqkv`, `wo`, Layer 0 dense, and shared experts at **`Q8_0` or `MXFP8`**, and keeps routers (`gate_kernel`, `router_bias`), all RMSNorms, `expert_output_norm`, and `ErgoResidualGate` scales in **`F32`**.
3. **`ReLU²` introduces positive variance bias under 2–3 bit quantization — and Ergo already has the exact `F32` knobs to cancel it at zero runtime cost:**
   - Unlike `SwiGLU`, Ergo's experts apply `ReLU²(u) = max(0, u)^2` ([psionic/lib/ergo/ffn.coax](../../lib/ergo/ffn.coax)). Zero-mean quantization error $\epsilon$ on $u = W_{\text{up}} x$ produces $\mathbb{E}[(u + \epsilon)^2 \mid u > 0] = u^2 + \sigma_\epsilon^2 > u^2$, systematically inflating positive pre-`down_proj` activations and shifting per-channel output statistics.
   - Because Ergo natively includes **`expert_output_norm.scale: F32 [256, 8192]`**, **`router_bias: F32 [256]`**, and **`post_ffn_residual.scale: F32 [8192]`** (`528.5 MB` across 63 layers), running a short Cloud TPU KL-minimization pass over **only those existing `F32` vectors** after `IQ2`/`IQ3` expert quantization absorbs the `ReLU²` gain/routing shift with **zero extra weight bytes, zero extra kernels, and `0.0 ms` inference overhead**.
4. **Maya's tail-layer prompt-skip (`ch101`) is NOT lossless on Ergo (honest negative result):**
   - Applying `mr_skip` ([psionic/lib/deepseek/recipe.coax](../../lib/deepseek/recipe.coax)) to Ergo checks the last layer maintaining unbounded prefix state. Because `ER_GLOBAL_EVERY = 4` places a global NoPE layer at `layer = 63` (`(63 + 1) % 4 == 0`), `s.last = 63` and `s.after = 0`. Unlike DeepSeek V4.1 (whose last global compressor is layer 20), Ergo cannot skip tail layers during long-prompt prefill without changing exact outputs. Long-prompt prefill acceleration must instead come from chunked Flash/Tiled Prefill, `ch098` packed KV caches, and prefix snapshot caching (`inkling-serve.c` / `ergo-serve.h`).

---

## 3. Review of Approaches in the Psionic Book (What Carries Over vs. What Needs Building)

| Psionic Book Chapters & Existing Coax Modules | Core Mechanism in Repo Today | Application & Required Extension for Ergo (`#14245` + Smaller Variants) |
| --- | --- | --- |
| **Ch 48–51** (`gguf-values.coax`, `quantized.coax`, `kquant.coax`) | Exact integer-unit decoders for `Q8_0`, `Q4_0`, `Q2_K`–`Q6_K`, `IQ4_NL/XS`, `IQ3_XXS/S`, `IQ2_XXS/XS/S`; `imatrix`-weighted `Q4_0` search; `QzBound` / `QzCard` promotion gate. | **Reuse directly** for loading community GGUFs (`#14245`) and gating quality (`QzCard`). **Build:** block-256 Cholesky-GPTQ encoders for `IQ2_XXS/XS/S` + `IQ3_XXS/S`, plus fused Metal 4 / CUDA / TPU `IQ2`/`IQ3` matvec & `B=8` grouped kernels. |
| **Ch 60, 69, 266** (`mxfp4.coax`, `device/mxfp4-mma.coax`, `inkling-weights.coax`) | Exact `MXFP4` (`E2M1 + UE8M0/32`), `MXFP8`, and `NVFP4` (`E2M1 + E4M3/16 + F32`) codecs and GPU MMA tiles. | **Reuse directly** for `Ergo-Q8Trunk-MXFP4`, `Ergo-E64`, and `Ergo-32L-E64` 4-bit variants; note `NVFP4` (`4.50 bpw`) can tighten `up_proj` dynamic range over `UE8M0` power-of-two scales on sub-MoE variants if needed, though keeping `MXFP4` preserves zero-repack compatibility with `ergo-tp16-dspark.cu` and `tpu/ergo-graph.coax`. |
| **Ch 95, 100, 101** (`deepseek/recipe.coax`, `deepseek/flash-plan.coax`) | `#authority` Maya-S per-tensor mixed-precision rewriter (`mr_format`, `mr_requant`): outer 8 layers `IQ2_S` (`up`) / `IQ3_S` (`down`), inner layers `IQ2_XXS` (`up`) / `IQ3_XXS` (`down`), `Q8_0` trunk, `F32` router. | **Adapt directly as `ergo/quant-recipe.coax`:** `down_proj` gets `+1` bit over `up_proj` because `down_proj` projects directly into `expert_output_norm` and the residual stream. Heed [deepseek.md](deepseek.md)'s pre-reset lesson: **naive RTN 2–3 bit failed on token 1; 16+ stream Hessian-GPTQ worked (`91%` top-1, `0.117` KL).** |
| **Ch 98, 282** (`deepseek/cache.coax`, `olmicro-extend.coax`) | Exact grid-packed KV codecs (`FP8 E4M3 + UE8M0/32` at `33/32` B/val, `FP4 E2M1 + E4M3/16` at `9/16` B/val, `Q8_0` at `34/32` B/val) with disjoint persistent vs. chunk-scratch budgets (`dk_budget`). | **High leverage on Ergo's 16 global NoPE layers:** 48 local `W=512` layers take fixed `96 MiB` BF16 (`48 MiB` FP8). Global layers use **NoPE** (no high-frequency RoPE channels), compressing `1M`-token KV from `64.09 GiB` (BF16) → **`33.05 GiB` (`FP8`)** → **`18.05 GiB` (`Hybrid-FP4`)**. |
| **Ch 74, 96, 191** (`gptoss/device-choice.coax`, `deepseek/hot-*.coax`, `expert-stream.coax`, `inkling-cuda.c`) | `#authority` resident vs. streamed-expert device planner (`fc_plan`), decayed-frequency integer heat (`dc_seed`, `dc_plan`, `dc_install`), next-layer miss `dc_prefetch`, and immutable fixed-stride expert packets (`dc_bind`). | **Enables `1× RTX PRO 6000 (96 GiB) + 384 GB DDR5 RAM`** (`23.7 GiB` Q8 trunk + `55 GiB` hot VRAM slots + pinned DDR5 host execution/prefetch at `22–35 tok/s`). Exposes **two hard physical truths** documented in §4.3: (a) macOS `MTLDevice.maxBufferLength` forbids single-buffer binding at `353 GiB` (must bind per-shard `MTLBuffer`s), and (b) NVMe SSD miss streaming on `128 GB` Macs hits a `~1 tok/s` PCIe/SSD wall, motivating Track 2 (`Ergo-E64`). |
| **Ch 75–76, 87, 102, 284** (`draft-length.coax`, `olmicro-ship.coax`, `ergo-tp16-dspark.cu`) | Lossless `Ergo-dspark` (`B=8` block verify tapping `[1, 16, 31, 46, 61]`), `dl_choose` expected-gain dynamic draft length `E(k)/c(k)`, and mandatory `olmicro_spec_speedup_gate` (`speedup > 1.0`). | **Essential for smaller/streamed machines:** At `B=8`, 8 tokens touch `30–55` unique experts/layer (`~2.3×` verify weight bytes on resident HBM, up to `4×` cold misses on streamed VRAM). Pairing `Ergo-dspark`'s confidence head with `dl_choose` dynamically trims `k ∈ {0..7}` per step so speculation never slows down cold-cache or low-confidence steps. |
| **Ch 186–199** (`ergo/stage-run.coax`, `expert-mesh.coax`, `chonk-mesh.coax`) | Live TCP/Unix-socket PP stage runner (`er_stage_plan`), Graham LPT load-balanced expert placement (`xm_place`), and `chonk-mesh` multi-part cut contracts carrying `hidden` + draft-head tap activations. | **Ergo is cleaner than Mistral Large 4 (`ch199`):** Zero cross-layer KV or indexer sharing means a cut contract carries **only `hidden` (`16 KB` BF16/pos) + `<= 5` `Ergo-dspark` tap vectors (`<= 80 KB`/pos)**. Runs `Ergo-1.1T-Maya-S` 100% in RAM across `2× 256 GB` or `4× 128 GB` Macs over Thunderbolt 5 / 10GbE (`< 0.15 ms`/hop). |
| **Ch 253–255, 283** (`original-window.coax`, `olmicro-surgery.coax`) | SHA-256 base-digest-bound reversible weight windows (`ow_apply`), causal ablation controls, and Chapter 255's negative result on naive rank-1 readout edits. | **Guides Track 2A/2B surgery:** Avoid heuristic rank-1 weight edits; perform structured **router-saliency expert subset selection (`E = 256 → 128 → 64`)** and **4-layer super-block pruning (`64L → 32L`)** bound by base shard SHA-256 pins and followed by principled TPU KL recovery. |
| **Ch 267, 282** (`inkling-loop.coax`, `olmicro-extend.coax`) | `#authority` prelude → `K`-pass looped middle core → coda scheduler with per-`(layer, pass)` KV slots and zero-init loop identity gates (`gate_scale = 0` reproduces `K = 1` bit-for-bit). | **Optional depth recovery on `Ergo-32L-E64`:** Looping middle 4-layer super-blocks `K = 2` passes yields `48` logical layer steps from `32` physical layers (`54.4 GiB` RAM) for hard reasoning turns while keeping `K = 1` fast mode for edits. |
| **Ch 106, 114, 124, 135, 141, 272–274, 281** (`fully-sharded.coax`, `distill-mammoth.coax`, `olmicro-rlvr.coax`) | Differentiable tensor graphs, AdamW/Muon, FSDP sharding, family-disjoint KL distillation (`dm_admit` leak refusal), DiLoCo windows, Quarantine Optimizer, and zero-SFT GRPO RLVR with `coax` verifiers. | **Powers Track 2 on Cloud TPUs:** Offline teacher rollout + sparse top-128 logit capture on `v7x-4`/`v5p-16` → Spot `v6e` FSDP recovery/distillation (filtering for teacher–student disagreement per Ch 141's lesson!) → `coax check/test/mutate` GRPO RLVR → Quarantine-gated Desktop/Pylon promotion. |

---

## 4. Track 1 Specification: Running Full `1.1T` Ergo on Smaller Machines (`#14245`)

### 4.1 Exact Sub-4-Bit Mixed-Precision Recipes (`psionic/lib/ergo/quant-recipe.coax`)

All Track 1 recipes preserve **100% of Ergo's `1,105.6B` parameters** (`64` layers, `256` experts/layer, `top_k = 8`), quantize the dense BF16 trunk (`tok_embeddings`, `output`, `wqkv`, `wo`, Layer 0 `up`/`down`, `shared_up`/`shared_down`) to `Q8_0`, keep all norms, `ErgoResidualGate` scales, `expert_output_norm`, `router_bias`, and `gate_kernel` in `F32` (`63 × 8192 × 256 × 4 B = 528.5 MB` for `F32` routers, matching Chapter 101's `mr_format`), and vary only the routed-expert block types between **outer MoE layers** (`layers 1..4` and `60..63`, 8 layers) and **inner MoE layers** (`layers 5..59`, 55 layers):

| Profile ID | Outer-8 MoE (`up` / `down`) | Inner-55 MoE (`up` / `down`) | Routed Avg `bpw` | Exact Total Bytes | Size (`GB` / `GiB`) | `B=1` Active Read | Primary Fit |
| --- | --- | --- | ---: | ---: | --- | ---: | --- |
| `ergo-1t-mxfp4-official` | `MXFP4` / `MXFP4` *(BF16 trunk)* | `MXFP4` / `MXFP4` | `4.250` | `625,993,710,592` | `625.99 GB` / `583.00 GiB` | `59.87 GB/tok` | `v7x-4`, `v5p-16`, `16× A100`, `8× PRO 6000` |
| `ergo-1t-q8trunk-mxfp4` | `MXFP4` / `MXFP4` *(Q8 trunk)* | `MXFP4` / `MXFP4` | `4.250` | `600,446,204,928` | `600.45 GB` / `559.21 GiB` | `40.63 GB/tok` | Same slices, **`1.47×` faster `B=1` decode** |
| `ergo-1t-iq3s-dyn` | `IQ4_XS` / `IQ4_XS` | `IQ3_S` / `IQ3_S` | `3.541` | `504,480,529,408` | `504.48 GB` / `469.83 GiB` | `37.63 GB/tok` | `6× PRO 6000` (`576 GiB`), `2× 256 GB Mac` |
| `ergo-1t-iq3xxs-dyn` | `IQ3_S` / `IQ4_XS` | `IQ3_XXS` / `IQ3_S` | `3.325` | `475,355,282,432` | `475.36 GB` / `442.71 GiB` | `36.72 GB/tok` | `1× 512 GB Mac` *(tight, <=32K KV)* |
| `ergo-1t-maya-m` | `IQ3_XXS` / `IQ3_S` | `IQ2_S` / `IQ3_XXS` | `2.868` | `413,480,909,824` | `413.48 GB` / `385.08 GiB` | `34.79 GB/tok` | `1× 512 GB Mac` *(~60 GiB KV headroom)*, TPU `v6e-16` |
| **`ergo-1t-maya-s`** *(Primary `#14245`)* | **`IQ2_S` / `IQ3_S`** | **`IQ2_XXS` / `IQ3_XXS`** | **`2.618`** | **`379,658,042,368`** | **`379.66 GB` / `353.58 GiB`** | **`33.73 GB/tok`** | **`1× 512 GB Mac` (~94 GiB free), `4× PRO 6000` (`384 GiB`), TPU `v6e-16`** |
| `ergo-1t-iq2xs` | `IQ2_XS` / `IQ2_XS` | `IQ2_XS` / `IQ2_XS` | `2.312` | `338,318,982,144` | `338.32 GB` / `315.08 GiB` | `32.44 GB/tok` | Single-host TPU `v5p-8` (`342 GiB` 90% cap) |
| `ergo-1t-iq2xxs-floor` | `IQ2_XS` / `IQ2_S` | `IQ2_XXS` / `IQ2_XXS` | `2.110` | `310,938,565,632` | `310.94 GB` / `289.58 GiB` | `31.59 GB/tok` | Quality floor check only *(expect coding degradation without QAT)* |

### 4.2 Dual Container Contract: Community GGUF Reader + Sharded Psionic Packet Bundle

1. **GGUF v3 Multi-Shard Reader (`#14245` community quant compatibility):**
   - Extend `psionic/lib/ergo/` over `gguf-values.coax` (`ch049`), `quantized.coax` (`ch050`), and `kquant.coax` (`ch051`) to map Hugging Face / `llama.cpp` split GGUF tensor names (`blk.%d.ffn_up_exps.weight`, etc.) directly onto Ergo's 64-layer descriptor table so community dynamic quants (Unsloth / bartowski) load out-of-the-box and run through `QzCard` before any promotion.
2. **65-Shard `ergo-qpack-v1` Safetensors / Fixed-Stride Expert Bundle (Canonical Psionic Format):**
   - Monolithic `380 GB` single-file GGUFs interact poorly with stage-scoped downloads (`er_stage_plan`), NVMe `pread` alignment (`ch096`), and Metal's per-buffer allocation cap.
   - Our in-house quantizer preserves Ergo's **1-shard-per-layer (`65`-shard) layout** (`~5.7 GB/shard` in `Maya-S`), storing each layer's `256` experts as contiguous, page-aligned **`ch096` `DcBound` fixed-stride packets** (`23,068,672 B` = `22.00 MiB` per inner `Maya-S` expert: `IQ2_XXS` `up` `8,650,752 B` + `IQ3_XXS` `down` `12,845,056 B` + `F32` `expert_output_norm` `32,768 B`, padded to 4 KiB direct-I/O alignment).

### 4.3 Critical Platform & Tiering Physics (No Fake Speedups)

1. **macOS `MTLDevice.maxBufferLength` Multi-Buffer Rule (Mandatory on 256 GB – 512 GB Macs):**
   - Chapter 74's `gpt-oss` Metal planner (`fc-120b-v1`) assumes all weights reside in a single `MTLBuffer` (`w.total <= d.buffer`, `80.6 GiB` on 128 GB M5 Max and `< 256 GiB` even on 512 GB M3 Ultra). A single-buffer engine **cannot** allocate `353.6 GiB` on macOS.
   - `psionic/platform/ergo-metal.c` MUST `mmap` each of the `65` shards page-aligned and bind **65 separate zero-copy `MTLBuffer`s via `newBufferWithBytesNoCopy`** (`<= 12.9 GB` per buffer, well inside `maxBufferLength` on every Apple Silicon Mac).
2. **Packed Global NoPE KV Cache (`ch098` + `ch282`):**
   - 48 local `W = 512` layers require a fixed **`96.00 MiB`** in BF16 (`49.50 MiB` in `FP8`).
   - All context scaling lives in the **16 global NoPE layers**:
     - `32K` context: `2.09 GiB` (BF16) → **`1.08 GiB` (`FP8`)** → **`0.61 GiB` (`Hybrid-FP4`)**
     - `128K` context: `8.09 GiB` (BF16) → **`4.17 GiB` (`FP8`)** → **`2.30 GiB` (`Hybrid-FP4`)**
     - `256K` context: `16.09 GiB` (BF16) → **`8.30 GiB` (`FP8`)** → **`4.55 GiB` (`Hybrid-FP4`)**
     - `1M` context: `64.09 GiB` (BF16) → **`33.05 GiB` (`FP8`)** → **`18.05 GiB` (`Hybrid-FP4`)**
   - On a **512 GB Mac Studio** (`~448 GiB` Metal working set), `Ergo-1.1T-Maya-S` (`353.58 GiB`) + `Ergo-dspark` Q8 (`3.40 GiB`) + `1M`-token `FP8` KV (`33.05 GiB`) totals **`390.03 GiB`**, leaving `~58 GiB` headroom for OS, Desktop UI, and prefill scratch.
3. **Tiered Hot-Expert Cache on `1× RTX PRO 6000 (96 GiB) + 384–512 GB DDR5 Host RAM` (`ch096` + `ch101`):**
   - Keep `23.71 GiB` `Q8_0` trunk + `3.40 GiB` `Q8_0` `Ergo-dspark` + `8.30 GiB` `256K` `FP8` KV + `4 GiB` scratch in VRAM (`39.4 GiB`), dedicating **`52 GiB` VRAM to `2,400` `ch096` hot-expert slots** (`~38` hot experts/layer).
   - Cold misses execute directly on 48-thread AVX-512 / NEON host cores over pinned 12-channel DDR5 (`~300–400 GB/s`, Project Maya hybrid pattern from `ch101`) overlapped with GPU shared-expert + hot-expert streams, projecting **`22–35 tok/s`** without PCIe bottlenecking.
4. **Honest NVMe SSD Streaming Wall on Single `128 GB` / `256 GB` Macs:**
   - One `Ergo-1.1T-Maya-S` token activates `63 × 8 = 504` experts (`~11.08 GiB`).
   - On a **256 GB Mac Studio** (`~180 GiB` RAM available for hot experts ≈ `54%` residency, `~75%` coding hit rate), `~125` cold misses/token read `~2.75 GiB` from internal NVMe (`~7.4 GB/s`) → **`~2.5–3.2 tok/s` raw** (`~4.5–5.5 tok/s` with `ch102`-gated `Ergo-dspark`). Viable for overnight `/goal` verification, too slow for snappy interactive chat.
   - On a **128 GB MacBook Pro** (`~18%` expert residency), NVMe misses exceed `6–8 GB/tok` (**`~0.8–1.2 tok/s`**). **Do not ship SSD-streamed 1.1T as the default 128 GB Mac experience — ship Rung 2 (`Ergo-E64-Maya-S`, `105.44 GiB` 100% RAM-resident at `22–28 tok/s`) instead.**
5. **Zero-SSD Multi-Mac Stage & Expert Mesh (`ch186`–`ch199`):**
   - Specializing `ch199`'s `ck_contract` to Ergo (`CkKind.{hidden, tap}` only — zero cross-layer KV/indexer state) transfers just `16 KB` BF16 hidden state per cut (`+ <= 80 KB` for `[1, 16, 31, 46, 61]` DSpark taps on verify steps).
   - Across **2× 256 GB Macs** (`177 GiB`/node, 32 layers each) or **4× 128 GB Macs** (`89 GiB`/node, 16 layers each) over Thunderbolt 5 (`80–120 Gbps`) or 10GbE, `Ergo-1.1T-Maya-S` runs **100% RAM-resident** at **`14–28 tok/s`**.

### 4.4 In-House Cloud TPU Calibration + Shard-Streaming GPTQ + F32 Norm Polish Pipeline

```mermaid
flowchart LR
  A["Coding / Inky Corpus\n(10M–50M tokens)"] --> B["Cloud TPU v5p-16 / v7x-4\nergo_calibration_tap (BF16/MXFP4)"]
  B --> C["GCS Calibration Bundle\nimatrix (~792 MB) + Saliency (64 KB)\n+ Streaming Layer Hessians"]
  D["HF Amazon-FMR/Ergo-bf16\n(1 shard = 35 GB at a time)"] --> E["Stateless Shard Quantizer\npsionic/tools/ergo-quantize.coax\n(< 100 GB local/VM disk)"]
  C --> E
  E --> F["Raw Ergo-1.1T-Maya-S\n(65-shard qpack / GGUF, 353.6 GiB)"]
  F --> G["Cloud TPU v6e-16 Spot\nZero-Overhead F32 Norm/Gate/Router\nKL Polish (1,500 steps)"]
  G --> H["QzCard + Inky Coding Gate\nPromoted Artifact"]
```

1. **Stage A — TPU `imatrix`, Saliency & Hessian Capture (`psionic/lib/tpu/ergo-calib.coax`):**
   - Add a `prefill_calib` StableHLO mode to `psionic/lib/tpu/` that accumulates on-device F32 input-squared statistics (`[63, 256, 8192]` for `up_proj`, `[63, 256, 4096]` for `down_proj`, plus dense trunk inputs = **`~792 MB` total** across all 64 layers), per-expert routing counts & weighted output norms (`64 KB`), per-layer Block Influence `1 - cos(x_in, x_out)`, and per-layer `256×256` block-diagonal input Hessians $H_b = X_b^\top X_b + \lambda I$.
   - Running **10M–25M coding tokens** (OpenAgents repo commits, Coax/TypeScript/C11/Rust/Python code, `<ctrl1>` reasoning + `<ctrl3>` tool trajectories) on Spot `v5p-16` (`~$16/hr`) or Flex `v7x-4` (`~$24/hr`) takes **~45–90 minutes (`~$15–$35`)** and simultaneously produces all telemetry needed for **both** Track 1 (`#14245` GPTQ) and Track 2 (`Ergo-E128` / `Ergo-E64` / `Ergo-32L` pruning).
2. **Stage B — Stateless `< 100 GB`-Disk Shard-Streaming Quantizer (`psionic/tools/ergo-quantize.coax`):**
   - Downloads **one layer shard (`~35 GB`)** of `Amazon-FMR/Ergo-bf16` at a time, checks its pinned SHA-256 (`ch007`), runs multi-threaded block-256 Cholesky-GPTQ error feedback into `IQ2_XXS`/`IQ2_S`/`IQ3_XXS`/`IQ3_S` grids (`ch051` + `ch101`) weighted by Stage A's Hessians, writes the compressed `~5.7 GB` output shard + GGUF tensor segment, and unlinks the `35 GB` source shard before fetching `l + 1`.
3. **Stage C — Zero-Overhead TPU `F32` Norm, Router & Residual-Gate KL Polish:**
   - Load `Ergo-1.1T-Maya-S` onto Spot `v6e-16` (`460.8 GiB` 90% HBM cap, `~$8.8/hr`), freeze all quantized `IQ2`/`IQ3`/`Q8_0` code bytes, and run **1,500 AdamW steps (`ch124`)** updating **only** the existing `F32` vectors (`expert_output_norm.scale`, `router_bias`, `shared_expert_output_norm.scale`, `post_attn/ffn_norm`, `post_attn/ffn_residual.scale` = `0.54B` F32 params) against sparse top-128 teacher logits cached from `Ergo-1.1T`.
   - Cost: **~3–4 hours on `v6e-16` Spot (`~$30–$35`)**, zero inference overhead, directly correcting `ReLU²` 2-bit variance drift.

---

## 5. Track 2 Specification: Smaller Versions of Ergo (Surgery, Looping & Cloud TPU Training)

### 5.1 Route 2A — Coding-Pruned Sub-MoEs: `Ergo-E128` (`564B`) & `Ergo-E64` (`294B`)

Because `97.90%` of Ergo's parameters reside in `256` routed experts while only `top_k = 8` execute per token, general pretraining spreads capacity across domains (non-technical prose, trivia, low-resource languages) rarely routed during software engineering.

- **Selection rule (`psionic/lib/ergo/surgery.coax`, `#authority`, bound to base shard SHA-256 per `ch255`/`ch283`):**
  - Rank experts in each MoE layer `l ∈ 1..63` by coding contribution score $S_{l,e} = \mathbb{E}_{t \in \mathcal{D}_{\text{code}}}\!\left[\mathbb{I}(e \in \text{top}_8(t)) \cdot w_{t,e} \cdot \|\text{Expert}_{l,e}(x_t)\|_2\right]$ captured in Stage A (§4.4), subject to `ch282`'s collapse guard (`olmicro_check_moe_collapse`).
  - Retain top $M \in \{128, 64\}$ experts intact; slice `gate_kernel [8192, M]`, `router_bias [M]`, `up_proj [M, ...]`, `down_proj [M, ...]`, and `expert_output_norm [M, 8192]`.
  - **Why saliency pruning + router recovery beats naive `ReLU²` weight averaging:** Averaging two `up_proj` matrices without solving channel permutation alignment cancels opposite-sign features before `max(0, u)^2`, destroying expert sharp selectivity. If tail-expert knowledge folding is tested as an ablation, require Hungarian feature-cosine permutation alignment on `up_proj` rows (paired with inverse permutation on `down_proj` columns) and gate against pure top-$M$ pruning on held-out KL (`ch141`).
- **Cloud TPU Router + LoRA KL Recovery (`~4–8 hours` on Spot `v5p-16` or `v6e-8`):**
  - Freeze packed `MXFP4` surviving experts; train `gate_kernel`, `router_bias`, `expert_output_norm`, `ErgoResidualGate` scales, and rank-32 BF16 LoRA adapters on `wqkv`/`wo`/`shared_up`/`shared_down` (`~1.1B` trainable parameters; LoRA folded back into `Q8_0` trunk before export!) on `200M–500M` coding tokens labeled with `Ergo-1.1T` top-128 sparse logits + `[1, 16, 31, 46, 61]` hidden-state cosine/MSE targets.
- **Payoff:**
  - **`Ergo-E64` (`MXFP4 + Q8_0`, `156.85 GiB`):** Zero sub-4-bit loss, fits **192–256 GB Macs**, **2× RTX PRO 6000**, and **single-host Spot `v6e-8` TPUs (`~$4.4/hr`, `460–600 tok/s` w/ DSpark)**.
  - **`Ergo-E64-Maya-S` (`105.44 GiB`):** **Fits 100% resident on a single 128 GB MacBook Pro (`M4/M5 Max`, `107.5 GiB` Metal working set)** with `~2 GiB` left for `32K` `Hybrid-FP4` KV (`0.61 GiB`) + working buffers (or `~14 GiB` KV headroom when `iogpu.wired_limit_mb` is raised to `118 GB`), delivering **`54.7B`-active 64-layer Ergo intelligence on a laptop at `22–28 tok/s`**.

### 5.2 Route 2B — Super-Block Depth Surgery + Optional Looped Core: `Ergo-32L-E64` (`147B-A28B`)

Ergo is a stack of **16 identical 4-layer hybrid super-blocks** (`[Local SWA-512, Local SWA-512, Local SWA-512, Global NoPE]`), and every sublayer exposes a learned `ErgoResidualGate` (`branch_gate = sigmoid(w)`).

1. **Super-block selection (`16 → 8` super-blocks = `32` layers, preserving exact `3:1` local/global periodicity):**
   - Always keep super-block `0` (containing dense Layer 0 + first global layer 3) and super-block `15` (containing final global layer 63 + readout alignment).
   - Rank middle super-blocks `1..14` by combined **Block Influence** $\text{BI}_s = 1 - \mathbb{E}[\cos(x_{\text{in}}^{(s)}, x_{\text{out}}^{(s)})]$ and mean `branch_gate` norm on coding/long-context recall traces; retain the top 6 middle super-blocks (`8` total = `32` layers: `24` SWA-512 + `8` Global NoPE) with `E = 64` coding experts/layer (`147.0B` total / `28.3B` active).
   - Re-index `Ergo-dspark` taps from `[1, 16, 31, 46, 61]` to the corresponding surviving layers `[1, 8, 15, 23, 30]` and co-tune `Ergo-dspark`'s `fc` projection (`[hidden, 5 * hidden]`).
2. **Optional `K = 2` Looped Reasoning Mode (`ch267` `inkling-loop.coax` + `ch282` `olmicro-extend.coax`):**
   - Wrap middle layers `8..23` (4 super-blocks = 16 physical layers) in `ch282`'s zero-initialized recurrent residual gate (`gate_scale = 0.0` at init → exact bit-identical `32`-layer warm start!) with independent per-pass KV slots (`ch267` `inkling_logical_slot`).
   - At `K = 1` (`32` steps), `Ergo-32L-E64` runs at **2× full-Ergo decode speed** (`65–80 tok/s` raw / `120–150 tok/s` w/ DSpark on **1× 96 GB RTX PRO 6000**; `40–50 tok/s` w/ DSpark on **128 GB Mac**; fits **64 GB Mac** in `54.40 GiB` `Maya-S`; fits **4-chip Spot `v6e-4` TPU** at `~$2.2/hr`). At `K = 2` (`48` logical steps), it scales test-time depth at **zero extra weight RAM**.
3. **Required TPU Distillation + RLVR Recovery:**
   - Unlike pure expert pruning, cutting depth `64 → 32` requires **`2B–5B` tokens of TPU distillation** (hidden-state alignment at the 5 DSpark tap boundaries + top-128 sparse KL loss on Spot `v6e-32` / `v5p-32`) followed by **`300–400` steps of `ch281` GRPO RLVR** against `coax check`, `coax test`, and repository patch verifiers.

### 5.3 Route 2C — Domain Drafter (`Ergo-Dspark-OA-3.2B`) & Laptop Student (`Ergo-Code-22B-A4B`)

1. **`Ergo-Dspark-OA-3.2B` (`< $20` TPU Spot, Immediate Multiplier Across All Rungs):**
   - Fine-tune `Amazon-FMR/Ergo-dspark` (`3.24B`, 5-layer Qwen3 + rank-256 Markov head) on OpenAgents Coax, TypeScript/Effect, C11, and Inky `<ctrl1>`/`<ctrl3>` tool-call traces using real `[1, 16, 31, 46, 61]` target hidden taps exported from TPU `Ergo-1.1T`.
   - Raising mean accepted tokens per `B=8` verify cycle on OpenAgents tasks from `~3.0/7` (`2d0f4f5ceb`) to `~4.8–5.5/7` lifts net wall-clock tok/s by **`~1.3–1.45×` across every TPU, CUDA, and Mac deployment**.
2. **`Ergo-Code-22B-A4B` (`12.26 GiB` MXFP4+Q8, For `16–32 GB` Macs & Consumer GPUs):**
   - Architecture: exact miniature Ergo (`vocab = 262144` untied `Q8_0` sharing Ergo's tokenizer so **it also acts as a standalone model OR speculative drafter**, `32` layers `[3:1 SWA-512 / Global NoPE]`, `H = 3072`, `Q = 24`, `KV = 4`, `head_dim = 128`, `E = 64`, `top_k = 6`, `moe_inter = 1536`, `shared = 3072`, `ReLU²` + `ErgoResidualGate` -> **`21.7B` total / `3.9B` active**, **`13.16 GB` (`12.26 GiB`)** in `MXFP4 + Q8_0`, `3.27 GB/tok` active read).
   - Initialized via subspace SVD projection from `Ergo-32L-E64` (faster convergence than random init) or distilled into our existing `26.4B-A3.4B` `Inkling 2 Mini` backbone as an A/B control, trained on offline `Ergo-1.1T` TPU trajectories + `ch281` compiler-guided RLVR.

---

## 6. Cloud TPU Infrastructure: Admission, Decoupled Teacher Pipeline, and Budget Math

### 6.1 Exact `tpu_admit` (`90%` HBM Ceiling) Matrix Across Variants

Using [psionic/lib/tpu/admit.coax](../../lib/tpu/admit.coax)'s strict `90%` per-PJRT-device HBM rule (`weights + sharded DSpark + >= 3 GiB/dev scratch + >= 4 GiB KV <= 0.90 * HBM`):

| Cloud TPU Slice | PJRT Devs / Hosts | `90%` Admitted HBM | Est. Spot / Flex Rate | Admitted Ergo Variants (`B=1` BW Ceiling) |
| --- | --- | ---: | ---: | --- |
| **`v6e-4` (Trillium)** | `4` / **1 host** | `115.2 GiB` | **Spot `~$2.2/hr`** | `Ergo-32L-E64` MXFP4 (`308 tok/s`), `Ergo-32L-E64-Maya-S` (`366 tok/s`), `Ergo-Code-22B` (`>1,800 tok/s`) |
| **`v6e-8` (Trillium)** | `8` / **1 host** | `230.4 GiB` | **Spot `~$4.4/hr`** | **`Ergo-E128-Maya-S` (`392 tok/s`), `Ergo-E64` MXFP4 (`326 tok/s`), `Ergo-E64-Maya-S` (`394 tok/s`)**, + all `32L` |
| **`v5p-8`** | `4` / **1 host** | `342.0 GiB` | **Spot `~$8.0/hr`** | `Ergo-E128-Maya-S` (`330 tok/s`), `Ergo-E64` (`274 tok/s`) *(Note: `Ergo-1.1T-Maya-S` `353.6 GiB` exceeds `342 GiB` 90% cap; only `Ergo-1.1T-IQ2_XS` `315.1 GiB` fits `v5p-8`)* |
| **`v7x-2` (Ironwood)** | `4` (2 chips) / **1 host** | `345.6 GiB` | Flex `~$12.0/hr` | `Ergo-E128-Maya-S` (`441 tok/s`), `Ergo-E64` (`367 tok/s`), `Ergo-32L-E64` (`692 tok/s`) |
| **`v6e-16` (Trillium)** | `16` / 2 hosts | `460.8 GiB` | **Spot `~$8.8/hr`** | **`Ergo-1.1T-Maya-S` (`778 tok/s` ceil)**, `Ergo-1.1T-Maya-M` (`750 tok/s` ceil) |
| **`v5p-16`** | `8` / 2 hosts | `684.0 GiB` | **Spot `~$16.0/hr`** | **Official `Ergo-1.1T` (`369 tok/s`)** + all compressed & pruned variants |
| **`v7x-4` (Ironwood)** | `8` (4 chips) / **1 host** | `691.2 GiB` | Flex `~$24.0/hr` | **Official `Ergo-1.1T` (`493 tok/s`)** + all compressed & pruned variants |

> **Key Cloud Synergy:** Track 1 (`Ergo-1.1T-Maya-S`) unlocks 2-host Spot Trillium `v6e-16` (`~$8.8/hr` vs. `$24/hr` Flex `v7x-4`), and Track 2 (`Ergo-E64` / `Ergo-32L-E64`) unlocks **single-host Spot `v6e-8` (`~$4.4/hr`) and `v6e-4` (`~$2.2/hr`)** across our `1,536`-chip Spot Trillium quota — turning burst-only TPU capacity into affordable continuous Pylon serving within the `$1,500/mo` `openagents cloud budget` guard.

### 6.2 Decoupled Offline Teacher Pipeline (5–10× Cheaper Than Co-Resident Distillation)

Never hold the `626 GB` teacher resident in HBM while running student gradient steps:
1. **Burst Teacher Pass (`v7x-4` Flex Start or `v5p-16` Spot):** Run `psionic-ergo-tpu` (`B = 32..64` continuous-batched prefill/decode) over curated coding prompts and OpenAgents repo tasks, writing compact **GCS Distillation Shards**:
   - Token IDs (`u32`) + **Top-128 sparse teacher logits** (`128 × (i32 id + bf16 logprob) = 768 B/tok` — captures `> 99.99%` probability mass vs. `524 KB/tok` dense 262k logits, a **`682×` storage savings**!) + optional quantized `[1, 16, 31, 46, 61]` tap summaries.
   - Following Chapter 141 (`dm_admit` family split & disagreement lesson), partition prompts strictly by **repository/task family** (zero train/eval file or repo overlap, tracked in `ch247`/`ch281`'s Exposure Ledger) and prioritize prompts where the smaller student or unpolished quant disagrees with `Ergo-1.1T`.
2. **Zero-Python Coax → StableHLO Student / Recovery Trainer (`psionic/lib/tpu/ergo-train.coax`):**
   - Lower Psionic's reverse-mode autodiff (`ch106`/`ch114`), sharded AdamW/Muon (`ch124`/`ch135`), sparse-KL + tap-MSE loss (`ch141`), and clipped GRPO + Schulman `k3` KL objective (`ch281` `olmicro-rlvr.coax`) into donated-buffer PJRT `@train_step` executables running on cheap **Spot `v6e-8` / `v6e-16` / `v6e-32`** slices with checkpoint-to-GCS Spot preemption resume (`psionic/docs/serving/spot-recovery.md`).

---

## 7. Coax & Platform Module Map (Zero Duplication)

Reusing existing Psionic libraries per [docs/reuse.md](../../../docs/reuse.md):

- **`psionic/lib/ergo/quant-recipe.coax` (`#authority`):** Ergo specialization of `deepseek/recipe.coax` (`ch101`) + `gptoss/device-choice.coax` (`ch074`) + `deepseek/cache.coax` (`ch098`): exact byte verifier (`Diff == 0` on `625,993,710,592` B), `Maya-S`/`IQ3`/`Q8Trunk` manifest rewriter, multi-buffer macOS `maxBufferLength` & VRAM+DDR5/NVMe admission planner, and `QzBound` declaration.
- **`psionic/lib/ergo/gguf-map.coax` (`#authority`):** Maps GGUF v3 tensor descriptors (`gguf-values.coax`, `kquant.coax`, `quantized.coax`) and `ergo-qpack-v1` fixed-stride `ch096` packets (`deepseek/hot-weights.coax`) onto Ergo's 64-layer execution contract.
- **`psionic/lib/ergo/surgery.coax` (`#authority`):** SHA-256 base-digest-bound expert saliency pruner (`E = 256 → 128 → 64`), `ch282` collapse check, 4-layer `[3× SWA + 1× Global NoPE]` super-block selector, and `ch199`-style `ck_ergo_contract` (`hidden` + DSpark tap boundary wire contract).
- **`psionic/lib/tpu/ergo-calib.coax` & `psionic/lib/tpu/ergo-train.coax`:** StableHLO emitters for on-device `imatrix`/saliency/Hessian capture, frozen-expert F32 norm/router KL polish, LoRA/router recovery, DSpark-OA fine-tuning, and FSDP student distillation + GRPO RLVR.
- **`psionic/tools/ergo-quantize.coax`:** Stateless `< 100 GB`-scratch shard-by-shard `Ergo-bf16` → `ergo-qpack-v1` / GGUF v3 Cholesky-GPTQ quantizer & Sub-MoE packager.
- **`psionic/platform/ergo-metal.c` & `psionic/lib/ergo/metal-kernels.coax`:** Native Metal 4 runtime (65-shard `newBufferWithBytesNoCopy`, Metal 4 `matmul2d` Neural Accelerator prefill & `B=8` DSpark verify, fused 2-row/warp `IQ2`/`IQ3`/`Q8_0` decode, `ch098` `FP8`/`Hybrid-FP4` global KV cache, `ch102` `dl_choose` speculative gating).
- **`psionic/platform/ergo-tp16-dspark.cu` extensions:** Add `IQ2_XXS/S` + `IQ3_XXS/S` + `Q8_0` warp-LUT `dp4a` kernels and `inkling-cuda.c` / `ch096` pinned-host hot-expert streaming for `1×–4× RTX PRO 6000`.

---

## 8. Phased Implementation Plan & Honest Qualification Gates

Every derived checkpoint (`Maya-S`, `IQ3`, `Ergo-E64`, `Ergo-32L-E64`, `Ergo-Code-22B`) is an **explicitly named, initially unqualified profile** (`ch017`, `ch050`) that MUST pass pre-declared `QzBound` + deterministic OpenAgents coding gates (`ch239` three-digest suite, `ch241` `unverifiable` handling, `ch274` Quarantine Optimizer) before Desktop or Pylon promotion:

- **Milestone S1 — `#authority` Planners, GGUF/Packet Loader & Local 1-Layer Gate (`$0` Cloud, 2–3 days):**
  - Implement `psionic/lib/ergo/{quant-recipe,gguf-map,surgery}.coax` with `0` surviving `#authority` mutants.
  - Wire `IQ2`/`IQ3`/`Q8_0` CPU + Metal 4 kernels (`ergo-metal.c` multi-buffer `mmap`) + `ch098` `FP8` global KV cache; verify 1-layer real-weight quantization & `QzCard` KL/top-1 bounds locally on shards 1–3 (`~24 GB`) on Mac.
- **Milestone S2 — TPU Calibration + Shard-Streaming GPTQ + `Ergo-1.1T-Maya-S` Live Gate (`~$45–$75` Cloud, closes `#14245`, 3–4 days):**
  - Run `ergo_calibration_tap` on Cloud TPU (`v5p-16` Spot or `v7x-4`, after TPU M3 lands) over 15M+ coding tokens to capture GCS `imatrix` + per-expert saliency + layer Hessians.
  - Stream-quantize `Amazon-FMR/Ergo-bf16` (`< 100 GB` disk) into `Ergo-1.1T-Maya-S` (`353.58 GiB`) and run Stage C's 1,500-step TPU F32 norm/router/gate KL polish on `v6e-16` Spot.
  - **Acceptance Gate (`#14245`):** Mean held-out coding KL `<= 0.12` nats, top-1 agreement `>= 90%` vs. official `Ergo-1.1T`, non-regression inside noise floor (`ch240`) on real multi-step Inky Coax/TS coding tasks, and live end-to-end streaming + `Ergo-dspark` execution on **1× 512 GB Mac Studio** (`>= 30 tok/s`), **4× RTX PRO 6000**, or **Spot `v6e-16`**.
- **Milestone S3 — `Ergo-Dspark-OA-3.2B` + Tiered `1× RTX PRO 6000` & Multi-Mac Mesh (`~$20` TPU, 3–4 days):**
  - Fine-tune `Ergo-Dspark-OA-3.2B` on OpenAgents coding taps + wire `ch102` `dl_choose` expected-gain verification; verify `olmicro_spec_speedup_gate` (`> 1.3×` speedup over stock DSpark on Coax/TS files).
  - Ship `ch096` VRAM+DDR5 tiered execution on `1× RTX PRO 6000 + 384 GB RAM` (`>= 22 tok/s`) and `ck_ergo_contract` stage+tap mesh across `2× 256 GB` / `4× 128 GB` Macs.
- **Milestone S4 — `Ergo-E64` (`294B`) Surgery + TPU Recovery for `128 GB` MacBook Pro & Single-Host `v6e-8` (`~$120` TPU Spot, 4–5 days):**
  - Slice `E = 256 → 64` coding experts (`Ergo-E64` `156.85 GiB` MXFP4+Q8 and `Ergo-E64-Maya-S` `105.44 GiB`) using S2's saliency profile; run router + norm + LoRA sparse-KL recovery on Spot `v6e-8` / `v5p-16`.
  - **Acceptance Gate:** `Ergo-E64-Maya-S` runs **100% resident on a 128 GB MacBook Pro (`>= 22 tok/s` w/ DSpark-OA)** and **single-host Spot `v6e-8` (`>= 450 tok/s` w/ DSpark-OA)** while retaining `>= 95%` of `Ergo-1.1T`'s pass rate on the digested OpenAgents coding suite (`ch239`).
- **Milestone S5 — `Ergo-32L-E64` (`147B`, Optional `K=2` Loop) + `coax` RLVR for `64–96 GB` Machines & `v6e-4` (`~$450` TPU Spot, 1–2 weeks):**
  - Prune `16 → 8` super-blocks via Block Influence + `ErgoResidualGate` norms, run offline-teacher TPU distillation + optional `ch282` `K = 2` middle-loop gate training + 300-step `ch281` `coax check/test/mutate` GRPO RLVR; qualify on **1× 96 GB RTX PRO 6000**, **64 GB Mac**, and **Spot `v6e-4` (`~$2.2/hr`)**.
- **Milestone S6 — `Ergo-Code-22B-A4B` Distilled Desktop Specialist (`12.26 GiB`, `~$500` TPU Spot, 1–2 weeks):**
  - Distill `Ergo-1.1T` GCS coding trajectories + top-128 logits + `coax` RLVR into `Ergo-Code-22B-A4B` (benchmarking head-to-head against RLVR-post-trained `Inkling 2 Mini`); promote into OpenAgents Desktop (`ch271` / `ch284` Quarantine gate) only if it beats `Inkling 2 Mini` on held-out Inky Tier 2 + Tier 4 coding tasks at equal `24–32 GB` Mac footprint.

---

## 9. Key Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Naive RTN or plain `imatrix` at `IQ2_XXS` collapses multi-step coding (`deepseek.md` line 147) | Broken tool JSON or subtle logic bugs from token 1 | Enforce block-256 Cholesky-GPTQ + outer-8 `IQ2_S`/`IQ3_S` + `Q8_0` trunk + `F32` routers + Stage C TPU `F32` norm/router KL polish; fall back to `Ergo-1.1T-Maya-M` (`385 GiB`) if `Maya-S` misses `QzBound` |
| `ReLU²` squares positive `up_proj` quantization noise ($\mathbb{E}[(u+\epsilon)^2] = u^2 + \sigma_\epsilon^2$) | Layerwise activation norm drift in deep MoE layers | Keep `down_proj` `+1` bit higher (`IQ3_XXS`/`IQ3_S`) and tune existing `F32` `expert_output_norm` + `post_ffn_residual.scale` on TPU |
| macOS `MTLDevice.maxBufferLength` (`~80–256 GiB`) rejects monolithic `353 GiB` allocation | Engine fails to open on 512 GB Mac Studio | Bind 65 page-aligned shard `MTLBuffer`s (`<= 12.9 GB` each) via `newBufferWithBytesNoCopy` |
| `B=8` DSpark verify amplifies unique expert reads `~2.3–4×`, slowing streamed-expert / cold-cache steps | Negative speculative speedup on tiered VRAM or SSD | Enforce `ch102` `dl_choose(accept, cost)` per step + `ch284` `olmicro_spec_speedup_gate` (`k = 0` automatic fallback) |
| Expert pruning (`E = 256 → 64`) drops rare language/API experts needed on unfamiliar repos | Regression outside core Coax/TS/C11/Python languages | Seed Stage A calibration with diverse multi-language SWE repos alongside OpenAgents traces; keep `Ergo-E128-Maya-S` (`188 GiB`) for 256 GB Macs and measure held-out out-of-repo coding suites before promotion |
| GCP spend overrun during TPU distillation/RLVR (`$1,500/mo` project guard) | Budget alarm / paused cloud workflows | Decouple burst teacher logit capture (`768 B/tok` in GCS) from cheap Spot `v6e-8`/`v6e-16` student runs, enforce hard `timeout` + trap auto-delete on every TPU VM, and gate runs through `openagents cloud budget` |
