# Psionic Round-3 Roofline Closure Plan: How We `2×–6×` `tok/s` From Today (`RC-01`–`RC-12`)

**Date:** 2026-12-12  
**Status:** Canonical Round-3 Kernel, Graph & Compiler Optimization Specification  
**Master Tracking Epic:** [`openagents#14686`](https://github.com/OpenAgentsInc/openagents/issues/14686) · **Child Issues:** [`psionic#1244`–`#1254`](https://github.com/OpenAgentsInc/psionic/issues/1244), [`openagents#14685`](https://github.com/OpenAgentsInc/openagents/issues/14685)  
**Predecessor Program:** [Round-2 Inference Engineering Strategy (`IE-01`–`IE-20`)](./2026-12-11-inference-engineering-psionic-strategy.md) (`19 / 20` shipped; [`psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236) finishing on H100)  
**Audited Codebase Ground Truth:**
- `OpenAgentsInc/psionic` `origin/main` (`d4fdb351`, Dec 12, 2026): `psionic/platform/qwen4-cuda.c`, `psionic/platform/qwen4-cuda-build.sh`, `psionic/lib/qwen4/{kernels-cuda,kernels-sm90-fp8,kernels-sm120-nvfp4,dflash}.coax`, `psionic/lib/tpu/qwen4-serve-graph.coax`, `psionic/platform/qwen4-tpu-serve.cc`, and `psionic/platform/qwen4-metal.c`
- Live measured Round-2 receipts on Confidential H100 (`oa-conf-h100-us-2`), Confidential RTX PRO 6000 Blackwell (`g4-standard-48`), Cloud TPU `v5litepod-8` (`oa-serve-us`) & `v6e-8` (`oa-serve-asia`), and Apple M5 Max (`128 GB` Metal 4)

---

## 0. Executive Thesis: Why Round 2 Only Hit `11%–25%` of Silicon Roofline — and Why `2×–6×` More Is Sitting Right in the Code

Round 2 (`IE-01`–`IE-20`) solved our **architectural and fleet primitives**: `262K` `G1/G2` salted prefix pools (`24–48 ms` warm `32K` TTFT), CUDA-Graph-safe `SGMV` Multi-LoRA, zero-spill Hopper `sm_90a` `FP8` + `FA3` and Blackwell `sm_120a` `NVFP4` + `MXFP8` + `PDL` + `FA4` kernels, batch-adaptive `K(C)` + AST N-gram speculation (`306.5 tok/s` on TPU `v5e-8`, `245–256 tok/s` on H100), 4-Plane `oa-fleet-router`, and the V2 `0.0s` zero-flip `SERVE + TRAIN` TPU daemon.

**However, hardware power and bandwidth telemetry expose how far below physical silicon rooflines our kernels and dispatchers still sit:**
- On **Confidential H100 80 GB HBM3 (`3,350 GB/s`, `1,979 TFLOPS` FP8, `700 W` TDP)**, `psionic-qwen4-serve` draws only **`224–304 W` (`32%–43%` of TDP)**:
  - Unspeculated `T = 1` decode (`118.8 tok/s` = `8.42 ms/step`) moves `~3.0 GB` of active weights + state at **`~356 GB/s` — just `10.6%` of HBM3 bandwidth** (`11.9%` of measured `2,977 GB/s` CC bandwidth).
  - Continuous batch `B = 16 -> 32` **completely flatlines at `308.9 -> 307.5 tok/s`** (`264 W`).
  - Cold prefill (`3,992 tok/s` @ `2.8K`, `3,327 tok/s` @ `38.8K`) achieves **only `~1.3%–2.5%` of Hopper's `1,979 TFLOPS` FP8 compute**.
- On **Confidential RTX PRO 6000 Blackwell 96 GB (`1,792 GB/s` GDDR7, `128 MB` L2, `600 W` TDP)**, `psionic-qwen4-serve` draws **`240–283 W` (`40%–47%` of TDP)**:
  - Unspeculated `T = 1` decode (`153.3 tok/s` = `6.52 ms/step` reading `~2.15 GB` in `MXFP8`+`NVFP4`) achieves **`~330 GB/s` — `18.4%` of GDDR7 bandwidth**.
  - Continuous batch `B = 16 -> 32` plateaus at **`277.7 -> 305.1 tok/s`**.
  - Cold prefill (`3,115–4,719 tok/s`) leaves **`> 85%` of Blackwell Tensor Cores idle**.
- On **Cloud TPU (`v5e-8` `1,576 TFLOPS` BF16 / `v6e-8` `7,344 TFLOPS` BF16)**, `B = 1` speculation jumped `3.64×` to `306.5 tok/s`, **but** cold prefill (`3,333–4,894 tok/s`) and `B = 128` batched decode (`1,920` / `3,239 tok/s`) waste **`32×` redundant MXU MoE FLOPs** (`256` experts multiplied against all `N` tokens instead of `top_k = 8` compacted tokens).

A line-by-line audit of `qwen4-cuda.c`, `qwen4-cuda-build.sh`, `kernels-cuda.coax`, and `qwen4-serve-graph.coax` found **7 concrete, fixable code bottlenecks** explaining essentially 100% of this gap. Fixing them in **Round 3 (`RC-01`–`RC-12`)** delivers **`2.3×–4.8×` higher decode `tok/s`** and **`5×–12×` higher prefill `tok/s`** on the exact hardware we already run:

### Master Scorecard: Today (`2026-12-12`) vs. Physical Roofline vs. Round-3 Target

| Plane / Hardware | Workload Metric | Live Today (`2026-12-12`) | Physical 100% Roofline | **Round-3 Practical Target (`~68–78%` Roofline)** | **Gain vs. Today** |
|---|---|---:|---:|---:|---:|
| **H100 80 GB CC (`sm_90a` FP8)** | Unspeculated `T = 1` Decode | `118.8 tok/s` (`8.42 ms`) | `~900 tok/s` (`1.1 ms` BW) | **`280–340 tok/s` (`2.9–3.5 ms`)** | **`2.4×–2.9×`** |
| **H100 80 GB CC (`sm_90a` FP8)** | `C = 1` Coding Spec (`N-gram + DFlash2 B=8`) | `245–256 tok/s` | `~1,800+ tok/s` | **`550–780+ tok/s`** | **`2.2×–3.1×`** |
| **H100 80 GB CC (`sm_90a` FP8)** | Batched Aggregate Decode (`B = 32..64`) | `308.9 tok/s` (`$4.70/1M`) | `~2,400 tok/s` | **`1,050–1,550+ tok/s` (`~$0.94–$1.38/1M`)** | **`3.4×–5.0×`** |
| **H100 80 GB CC (`sm_90a` FP8)** | Cold Prefill (`4K–32K` ISL) | `3,327–3,992 tok/s` | `~55,000 tok/s` | **`22,000–32,000+ tok/s`** | **`5.5×–8.5×`** |
| **RTX PRO 6000 96 GB (`sm_120a` NVFP4)** | Unspeculated `T = 1` Decode | `153.3 tok/s` (`6.52 ms`) | `~750 tok/s` (`1.3 ms` BW) | **`350–430 tok/s` (`2.3–2.8 ms`)** | **`2.3×–2.8×`** |
| **RTX PRO 6000 96 GB (`sm_120a` NVFP4)** | `C = 1` Coding Spec (`N-gram + DFlash2 B=8..12`) | `257.4 tok/s` *(MTP `K=3`)* | `~2,200+ tok/s` | **`950–1,450+ tok/s`** | **`3.7×–5.6×`** |
| **RTX PRO 6000 96 GB (`$2.55/hr`)** | Batched Aggregate Decode (`B = 32..96`) | `305.1 tok/s` (`$2.32/1M`) | `~2,100 tok/s` | **`950–1,400+ tok/s` (`~$0.51–$0.75/1M`)** | **`3.1×–4.6×`** |
| **RTX PRO 6000 96 GB (`sm_120a` NVFP4)** | Cold Prefill (`4K–32K` ISL) | `2,361–4,719 tok/s` | `~42,000 tok/s` | **`16,000–25,000+ tok/s`** | **`5.0×–7.5×`** |
| **Cloud TPU `v5litepod-8` (`$11.33/hr`)** | `B = 1` Spec / `B = 128..256` Agg / Prefill | `306.5` / `1,920` / `3,333` | `~950` / `~8,000` / `~45K` | **`580–750` / `4,500–6,000` (`$0.52–$0.70/1M`) / `24,000+`** | **`2.0×–7.2×`** |
| **Cloud TPU `v6e-8` (`$25.92/hr`)** | `B = 1` Spec / `B = 128..256` Agg / Prefill | `~380` / `3,239` / `4,894` | `~1,400` / `~18,000` / `~110K` | **`750–1,050` / `8,500–12,000` (`$0.60–$0.85/1M`) / `50,000+`** | **`2.2×–10×`** |
| **Apple M5 Max (`128 GB` Metal 4)** | `T = 1` / Coding Spec / Cold Prefill | `~62` / `~85` / `~1,100` | `~310` / `~900` / `~12,000` | **`170–210` / `380–580+` / `5,500–8,500+ tok/s`** | **`2.8×–6.8×`** |
| **`Inkling-2-Mini` (`26.4B` Loop MoE)** | Single-Stream Coding (`PRO 6000` / `M5 Max`) | `~155` / `85.3 tok/s` | — | **`550–950+` (Blackwell) / `240–380+` (Metal 4)** | **`3.0×–5.5×`** |

---

## 1. First-Principles Silicon Roofline Model (`Qwen4-35B-A3B`)

`Qwen4-35B-A3B` (`40` layers = `30` Gated DeltaNet `GDN` + `10` Qwen Sparse Attention `QSA`; `256` routed experts `top_k = 8` + `1` shared expert, `n_embd = 2048`, `n_ff_exp = 512`, `hc = 4`, `vocab = 248,320` / `dvocab = 40,960`) activates **`~3.03B` parameters (`~6.1 GFLOPs`) per token**:

| Component (`40` Layers) | Active Params / Token (`T = 1`) | `H100` `FP8` Bytes (`T = 1`) | `PRO 6000` `MXFP8`+`NVFP4` Bytes (`T = 1`) | Active Bytes at `B = 8` (`DFlash2` w/ `2.37×` MoE Dedup) |
|---|---:|---:|---:|---:|
| `30×` GDN Dense (`QKV+Z+BA` + `Out` + `conv` + `HC`) | `~1.06B` | `1.07 GB` | `1.10 GB` (`MXFP8`) | `1.07 GB` / `1.10 GB` *(loaded once!)* |
| `10×` QSA Dense (`QKV+Gate` + `Out` + `Idx` + `HC`) | `~0.55B` | `0.56 GB` | `0.57 GB` (`MXFP8`) | `0.56 GB` / `0.57 GB` *(loaded once!)* |
| `40×` Shared Expert (`gate + up + down`) | `~0.31B` | `0.31 GB` | `0.18 GB` (`NVFP4`) | `0.31 GB` / `0.18 GB` *(loaded once!)* |
| `40×` Routed MoE (`8 / 256` @ `T=1`; `~27 / 256` @ `B=8` dedup) | `1.01B` (`T=1`) · `3.40B` (`B=8`) | `1.02 GB` (`T=1`) · `3.43 GB` (`B=8`) | `0.57 GB` (`T=1`) · `1.92 GB` (`B=8`) | `3.43 GB` (H100) / `1.92 GB` (PRO 6000) |
| `30×` GDN Recurrent State Read+Write (`32 × 128 × 128`) | `15.7M` elems (`R+W`) | `60 MB` (`BF16`) / `120 MB` (`FP32`) | `60 MB` (`BF16`) | `60 MB` *(updated across 8 tokens in SMEM!)* |
| `LMHead` (`40,960` `dvocab` vs `248,320` full vocab) | `0.084B` (`dvocab`) / `0.51B` (full) | `84 MB` (`FP8 dvocab`) | `0 MB DRAM` (`46 MB` pinned in `128 MB` L2!) | `84 MB` (`dvocab`) / `510 MB` (full verify) |
| **Total DRAM Traffic / Step** | **`~3.01B` (`dvocab`)** | **`~3.10 GB` (`T=1`) · `~5.94 GB` (`B=8`)** | **`~2.48 GB` (`T=1`) · `~4.12 GB` (`B=8`)** | — |
| **Pure Bandwidth Floor (`75%` Sustained DRAM BW)** | — | **`1.23 ms` (`T=1`) · `2.36 ms` (`B=8`)** | **`1.85 ms` (`T=1`) · `3.07 ms` (`B=8`)** | **Verify `B=8 / T=1` ratio = `1.66×–1.92×`!** |

**What the physics proves immediately:**
1. Today's `8.42 ms` (`H100`) and `6.52 ms` (`PRO 6000`) `T = 1` steps spend **`> 70%` of wall time NOT streaming weights**, but sitting in kernel-launch bubbles (`524` launches/step), unfused activation-quantization / residual passes, `FP32` GDN state traffic, and non-persistent MoE scheduling.
2. Today's `30.95 ms` `DFlash2 B=8` verify on H100 (`dflash2-vs-eagle3-h2h.md` §5) is **`13×` slower than the `2.36 ms` FP8 bandwidth floor** solely because `:8093` held half the GPU so `B=8` ran un-deduplicated `Q4_K_M` `dp4a` + host rejection sync (`+7.06 ms`). Getting `B=8` verify to **`4.8–6.0 ms` on H100 (`FP8`)** and **`3.8–4.8 ms` on PRO 6000 (`NVFP4`)** plus `< 1.5 ms` `FP8/NVFP4` draft yields **`tau = 4.8` tokens / `~6.5 ms` = `~738 tok/s` on H100** and **`4.8` tokens / `~5.0 ms` = `~960+ tok/s` on PRO 6000** (and `1,200–1,450+ tok/s` when AST N-gram hits bypass the 5-layer drafter completely).

---

## 2. Forensic Code Audit: The 7 Exact Smoking-Gun Bottlenecks in `origin/main`

Every bottleneck below was verified directly in `OpenAgentsInc/psionic` `origin/main` (`d4fdb351`):

### Bottleneck 1 — `wy_chunks = 0` + Serial Scalar Token Loop Across All `30` GDN Layers (`qwen4-cuda.c:7481–7499`, `kernels-cuda.coax:1205`)
- **Exact Code Defect:** In `qwen4-cuda.c:7497`, chunkwise `WY` prefill is disabled (`int wy_chunks = 0;`), and lines `7481–7495` dispatch `Q4K_GDN_SCAN_WARP4` (`n_vh * 8 = 256` blocks) or `q4_gdn_recurrence` (`32` blocks — leaving **`76%` of H100 SMs and `83%` of Blackwell SMs idle**), executing a **strictly sequential `for t: 0..<n_tokens` scalar FP32 loop** across all `30` GDN layers (`0%` Tensor Core usage). Compounding this, `cb_live_adaptive_chunk(0, ...)` caps cold prefill chunks at `1,024` tokens even when `0` decode streams are active, slicing a `38K` prompt into `38` sequential host chunk loops where routed `256`-expert MoE tiles average just `1024 × 8 / 256 = 32` tokens/expert.
- **Measured Symptom:** Cold prefill stalls at `3,327–3,992 tok/s` (`H100`, `301 W`) and `2,361–3,115 tok/s` (`PRO 6000`, `240–269 W`).

### Bottleneck 2 — Per-Slot `for (j = 0; j < n_slots; j++)` Fork-Join Loops & Unwired Batched `FA3`/`FA4` in `qwen4_step_slots` (`qwen4-cuda.c:12954–13115`)
- **Exact Code Defect:** `Q4K_SM90_FA3_QSA` (`qwen4-cuda.c:8080`) and `Q4K_SM120_FA4_QSA` (`qwen4-cuda.c:8054`) are **only wired into single-slot `qwen4_eval_chunk`**, NOT into `qwen4_step_slots`! During continuous batching (`B = 2..32`), `qwen4_step_slots` forks `par_k = 8` streams (`q4_fork_slots`) and loops `for (int j = 0; j < n_slots; j++)` launching `Q4K_ATTN_PREP_QKV`, `Q4K_QSA_STORE_K`, `Q4K_QSA_POOL_BLOCKS`, `Q4K_QSA_SCORE_BLOCKS`, `Q4K_QSA_SELECT_TOPK`, `Q4K_ATTN_GQA_SK`, and `Q4K_ATTN_SK_REDUCE` **separately for each slot `j`** (plus per-slot GDN state updates and CUDA event fork/joins on every layer).
- **Measured Symptom:** At `B = 32`, a single decode step balloons to **`> 3,500` tiny graph nodes**, completely saturating the CUDA command processor / L2 tags so **`B = 32` (`307.5 tok/s`) is literally `0%` faster than `B = 16` (`308.9 tok/s`)** on H100!

### Bottleneck 3 — Token-Outer Weight-Reload Bug in `q4_sm90_fp8_gemv_small` (`qwen4-cuda-build.sh:943–956`) & `524`-Launch Unfused Epilogue Storm
- **Exact Code Defect:**
  1. Look at `q4_sm90_fp8_gemv_small` (`qwen4-cuda-build.sh:943–951`):
     ```c
     for (int tk = 0; tk < (int)l_n_tokens; tk++) {
       float acc = 0.0f;
       for (int kb = 0; kb < n_kb; kb++) {
         uint32_t ww = l_w_fp8.data[r * qwords + kb * 32 + lane]; ...
     ```
     For `l_n_tokens = 2..7` (`MTP K=2..3` verify or `B = 2..7` continuous batching!), **`tk` is the outer loop** — **re-reading the entire dense weight matrix from HBM `2×` to `7×`** instead of loading `uint4` (`16 B`) weights once into registers and accumulating across `tk = 0..l_n_tokens - 1`! Moreover, each lane loads `uint32_t` (`4 B`) instead of `uint4` (`16 B`), cutting per-instruction load width `4×`.
  2. Unlike the legacy `Q4K_DP4A_Q4S4_GR_WRITE` path (`qwen4-cuda.c:13125`), the `FP8` and `NVFP4`/`MXFP8` paths launch **separate** `q4_fp8_quantize_act_128` / `q4_nvfp4_quantize_act_16` prologues before every projection, **separate** `HyperConnection` norm/combine epilogues after every projection, **separate** `q4_shexp_*` kernels for the shared expert instead of folding the shared expert as **Expert `#256` (`weight = sigmoid(gate)`)** inside the single grouped-MoE kernel, and skip `FP8`/`NVFP4` `dvocab` on `LMHead` when `T > 1`.

### Bottleneck 4 — `DFlash2 B=8` Target Verify (`30.95 ms`) + `+7.06 ms` Host Stochastic Sync (`dflash2-vs-eagle3-h2h.md` §5)
- **Exact Code Defect:** (a) `DFlash2` `B = 8` ran without `ps_wb_moe_dedup_512` + `FP8`/`NVFP4` MoE wired into `qwen4-cuda.c` (`#1236` in flight); (b) `T < 8` (`gemv_small`) vs `T >= 8` (`wgmma`) accumulation-order switch caused `~1e-4` greedy drift; (c) `DFlash2`'s own 5-layer drafter runs in `Q8S` (`~6.98 ms`) instead of `FP8`/`NVFP4` (`< 1.5 ms`); and (d) `temp > 0` copies sparse draft/target distributions to CPU for rejection sampling (`+7.06 ms/step` penalty!).

### Bottleneck 5 — Cloud TPU `@q4s_moe` `32×` Redundant Dense Expert Loop & Full-Vocab `stablehlo.sort` (`qwen4-serve-graph.coax:545–675`)
- **Exact Code Defect:**
  1. For every `N > 1` shape (`B = 4..128` decode, `MTP` verify, and `prefill`), `@q4s_moe` (`qwen4-serve-graph.coax:545`) runs a `stablehlo.while` loop over all `EL = 32` local experts per chip; whenever **even 1 token** routes to expert `ei` (which happens for `~31.5 / 32` experts at `N >= 64`), it executes `stablehlo.convert i8 -> bf16` on the VPU and multiplies **`[N, 2048] × [1024, 2048]` across ALL `N` tokens** rather than compacting only the `~N * 8 / 256` tokens routed to `ei` — burning **`32×` (`3,200%`) redundant MXU FLOPs**!
  2. `@q4s_head` (`qwen4-serve-graph.coax:665`) calls `stablehlo.sort` over the entire `[N, 31040]` per-chip vocabulary shard on every step instead of a 2-stage tiled argmax / tournament `Top-128`.
  3. TPU GDN prefill (`qwen4-serve-graph.coax:2162`) also steps token-by-token instead of chunkwise `WY` MXU matmuls, and `v6e-8` holds `s8` MoE weights (`1 B/param`) when Trillium `v6e` MXUs natively accelerate **`int4` (`s4`, `0.5 B/param` -> `2×` less HBM traffic)** and **`f8E4M3FN`**.

### Bottleneck 6 — Double-Quantized `Q4_K_M -> FP8/NVFP4` Load-Time Repacking
- **Exact Code Defect:** Both `oa-conf-h100-us-2` and `g4-standard-48` currently load `Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf` (`4.5 bpw`) and repack `Q4_K_M -> FP8 / MXFP8 / NVFP4` on GPU at startup (`KL = 0.041–0.043 nats`), rather than loading a direct `BF16 + v15_L11_24 -> FP8 / NVFP4` pre-swizzled (`CU_TENSOR_MAP_SWIZZLE_64B`) safetensors bundle (`KL < 0.003 nats`, `0` startup repack time, `0` temporary repack VRAM peak, enabling `QWEN4_SM90_FP8=1` as the unconditional production `:8093` default).

### Bottleneck 7 — Metal 4 Per-Layer Dispatch Overhead & Unported `WY` GDN / `DFlash2` / AST N-Gram (`qwen4-metal.c`)
- **Exact Code Defect:** `qwen4-metal.c` (`~85 tok/s` with `K=2` MTP on `M5 Max` `~614–800 GB/s`) leaves `~75%` of unified memory bandwidth untapped due to multi-encoder command buffer splits, serial GDN prefill, and not yet porting `IE-11` (`0.010 µs` AST N-gram + `<tool_call>`/`<exec_call>` scaffold skip) or `IE-12` (`DFlash2 B=8` + `512`-bit MoE dedup) to Metal 4 `simdgroup_matrix` + Single-ICB graphs.

---

## 3. The Round-3 Engineering Plan: 4 Waves (`RC-01`–`RC-12`) to Hit Silicon Roofline

### Wave R3.1 (Days 1–4): Immediate `2.5×–4.5×` GPU Prefill & Decode Unlocks (Zero Model Retraining)

#### `RC-01` ([`psionic#1244`](https://github.com/OpenAgentsInc/psionic/issues/1244)) — Chunkwise Parallel `WY` Gated DeltaNet Tensor-Core Kernel + `4K–8K` Idle Prefill Chunks (`psionic`)
- **Target Bottleneck:** Bottleneck #1 (`wy_chunks = 0` & `Q4K_GDN_SCAN_WARP4` serial loop across `30` GDN layers).
- **Engineering Changes:**
  1. Implement zero-spill `sm_90a` (`wgmma.mma_async` FP8/BF16) and `sm_120a` (`mma.sync` MXFP8/BF16) **Chunkwise Parallel Gated DeltaNet (`B_chunk = 64`, Yang et al. ICLR 2025 `WY` UT-transform)** in `psionic/lib/qwen4/kernels-cuda.coax` & `qwen4-cuda-build.sh`:
     - **Stage 1 (`grid = n_chunks × 32`, `100%` SM occupancy across all `132`/`188` SMs):** Compute intra-chunk `[64 × 64]` decay-masked `K K^T` on Tensor Cores, invert `(I + diag(beta) * Gamma ⊙ K K^T)^{-1}` via 6-step warp-cooperative register/SMEM forward substitution (`64 × 64` = `16 KiB` SMEM), and emit `W, U ∈ R^{64 × 128}` via Tensor Core MMA.
     - **Stage 2 (`grid = 32 × 4 = 128` CTAs, state resident in registers/SMEM across all `wy_chunks`):** Propagate `S_{c+1} = gamma_c S_c + U_c^T (V_c - W_c S_c)` and emit intra+inter-chunk output `O_c = Q_c S_c + (Q_c K_c^T ⊙ CausalDecay) (V_c - W_c S_c)` using Tensor Core `m64n64k16` MMA with **zero global `state[]` reads/writes between chunks**!
  2. Raise `cb_live_adaptive_chunk(n_dec == 0)` in `serve-batch.coax` / `qwen4-serve.c` from `1,024 -> 4,096` (up to `8,192` on H100/PRO 6000 when `active_decode_slots == 0`, shrinking instantly back to `128..256` the millisecond a decode slot enters!). At `T = 4,096`, `256`-expert grouped-MoE tiles jump from `32 -> 128` tokens/expert (`m64n128k32` `wgmma` sweet spot!).
- **Expected Gain:** Cold prefill jumps **`3,992 -> 22,000–32,000+ tok/s` on H100 (`5.5×–8×`)** and **`3,115 -> 16,000–25,000+ tok/s` on RTX PRO 6000 (`5×–7.5×`)**; `32K` uncached TTFT drops from **`11.7 s -> ~1.1 s`**.

#### `RC-02` ([`psionic#1245`](https://github.com/OpenAgentsInc/psionic/issues/1245)) — Register-Hoisted `uint4` Small-Batch GEMV, Fused ActQuant/HC Epilogues & Shared-as-Expert-`#256` (`psionic`)
- **Target Bottleneck:** Bottleneck #3 (`q4_sm90_fp8_gemv_small` outer-loop weight reload + `524` launches/step).
- **Engineering Changes:**
  1. **Rewrite `q4_sm90_fp8_gemv_small` & `q4_sm90_fp8_moe_{gu,dn}_small`:** Move `for (int tk = 0; tk < T; tk++)` **inside** the register dot-product (`T <= 8`, matching `sm_120a`), widen weight/activation loads from `uint32_t` (`4 B`) to `uint4` (`16 B` = `16` FP8 weights/lane = `512` cols/warp/iter) with `cp.async` / L2 prefetch, and align accumulation order with `dense_32` so `T = 1..8` greedy parity holds without logit boundary flips.
  2. **Fuse Activation Quantization into Producer Epilogues:** Fuse `RMSNorm + q4_fp8_quantize_act_128` (Hopper) and `RMSNorm + q4_mxfp8_quantize_act_32` / `SwiGLU + q4_nvfp4_quantize_act_16` (Blackwell) directly into the preceding `HyperConnection` pre-norm and `moe_gu` SwiGLU epilogues — deleting **80 standalone quantize kernel launches per step** and `80` HBM round-trips.
  3. **Fold Shared Expert into Grouped-MoE (`E_total = 256 + 1 = 257`):** Append `shexp` (`gate, up, down`, routed by all `T` tokens with `weight = sigmoid(shexp_gate)`) as virtual expert `256` inside the single `moe_gu` + `moe_dn` launch + fuse `HyperConnection` residual write into `moe_dn` & `attn_output`/`gdn_out` epilogues.
  4. **Native `FP8` / `NVFP4` `40,960`-Token `dvocab` + L2 Persistence (`cudaAccessPolicyWindow`):** Keep `dvocab` (`40,960 × 2048` = `84 MB` FP8 on H100 / `46 MB` NVFP4 pinned in PRO 6000's `128 MB` L2) active for `T = 1..8` (`temperature == 0` or `top_k <= 64`), falling back to full `248K` `LMHead` only when a draft token misses `dvocab`.
- **Expected Gain:** Collapses per-step launches from **`524 -> ~115`**, lifting unspeculated `T = 1` decode **`118.8 -> 280–340 tok/s` on H100 (`2.4×–2.9×`)** and **`153.3 -> 350–430 tok/s` on RTX PRO 6000 (`2.3×–2.8×`)**, while cutting `T = 2..8` speculative verify time by **`> 2.5×`**.

#### `RC-03` ([`psionic#1246`](https://github.com/OpenAgentsInc/psionic/issues/1246)) — True Vectorized Multi-Slot Batched `GDN` (`BF16` State) + Paged Split-KV `FA3`/`FA4` Decode (`psionic`)
- **Target Bottleneck:** Bottleneck #2 (`for (j = 0; j < n_slots; j++)` per-slot fork-join loops in `qwen4_step_slots`).
- **Engineering Changes:**
  1. **Delete `q4_fork_slots` / `q4_join_slots` in `qwen4_step_slots`:** Replace per-slot C loops across all `30` GDN layers and `10` QSA layers with **true 2D batched kernels**:
     - `q4_gdn_step_batched_bf16` (`grid = n_slots × 32` CTAs = `1,024` CTAs at `B=32`, indexing `d_slot_gdn_ptrs[n_slots]`): stores persistent `128 × 128` GDN state in `BF16` (`30 MiB/slot`, `FP32` in-register math), cutting state HBM traffic `2×` and collapsing `960` per-slot GDN launches into **`30` full-GPU launches**.
     - `q4_sm90_fa3_paged_decode` & `q4_sm120_fa4_paged_decode` (`grid = n_slots × n_head_kv × n_splits`, indexing `d_slot_kv_k_ptrs[n_slots]`, `d_slot_kv_v_ptrs[n_slots]`, `d_pos3d[n_slots]`): brings Hopper `FA3` and Blackwell `FA4` into multi-slot continuous batching!
     - `q4_attn_prep_qkv_batched` & `q4_qsa_index_batched` (`grid = n_slots × (n_head + n_head_kv)`).
  2. Raise `--max-slots` support from `32 -> 64` on H100 (`30 MiB` GDN + `kv_q8` fits `64` slots in `80 GiB`) and `32 -> 96` on RTX PRO 6000 (`96 GiB` GDDR7).
- **Expected Gain:** Eliminates `> 3,000` graph nodes/step and smashes the `B = 16 == B = 32` plateau, lifting aggregate decode **`308.9 -> 1,050–1,550+ tok/s` on H100 (`3.4×–5.0×`, `~$0.94–$1.38/1M`)** and **`305.1 -> 950–1,400+ tok/s` on RTX PRO 6000 (`3.1×–4.6×`, `~$0.51–$0.75/1M`)**!

---

### Wave R3.2 (Days 4–8): Persistent Megakernels, Zero-Host `DFlash2` Speculation v2 & Native FP8/NVFP4 Checkpoints

#### `RC-04` ([`psionic#1247`](https://github.com/OpenAgentsInc/psionic/issues/1247)) — Persistent Warp-Specialized Grouped-MoE (`DeepGEMM` Scheduler + Hopper TMA Multicast + CUDA Graph Conditional Nodes)
- **Engineering Changes:**
  1. Upgrade `q4_sm90_fp8_moe_{gu,dn}` and `q4_sm120_nvfp4_moe_{gu,dn}` from static `item = blockIdx.x` (`max_possible_tiles` with early-exit empty blocks) to a **Persistent `132`-CTA (H100) / `188`-CTA (PRO 6000) Tile Scheduler** pulling non-empty `(expert_id, m_tile, n_tile)` work items from `d_mma_tiles` via atomic tile counter + **2-CTA Hopper TMA cluster multicast** (`cp.async.bulk.tensor.3d.shared::cluster ... mcast_mask`) so shared expert/input tiles load from HBM once per 2-SM cluster.
  2. Enable `QWEN4_SM120_PDL=1` (`griddepcontrol.launch_dependents` / `.wait`) across the newly fused `RC-02`/`RC-03` single-stream layer chain on Blackwell (and Hopper `sm_90a`, which also supports PDL in CUDA 12.x!), overlapping `moe_dn` tail reductions of layer `L` with `GDN/QSA` `QKV` prologue loads of layer `L + 1`.
  3. Use CUDA 12.8 **Device-Side Graph Conditional `WHILE` Nodes (`cudaGraphConditionalHandleCreate`)** for multi-step `MTP` / `DFlash2` draft loops so draft + verify + state commit execute inside **one single host launch per `4–8` generated tokens** (`0` PCIe launch latency between draft and verify).

#### `RC-05` ([`psionic#1248`](https://github.com/OpenAgentsInc/psionic/issues/1248)) — Hybrid `AST N-Gram + FP8/NVFP4 DFlash2 (B=8..12)` Speculation v2 & GPU-Resident Gumbel-Max Sampling
- **Target Bottleneck:** Bottleneck #4 (`~6.98 ms` `Q8S` draft + `+7.06 ms` host stochastic rejection sync + unaligned drafter).
- **Engineering Changes:**
  1. Complete [`psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236) on-policy `v15_L11_24` `DFlash2` distillation (`tau = 4.6–5.4` on Agent Q coding & chat) AND quantize `DFlash2`'s 5-layer parallel block drafter (`754 MiB` BF16) to native **`sm_90a` FP8 `wgmma` / `sm_120a` NVFP4** — dropping fixed 5-layer parallel draft time from **`6.98 ms -> ~1.35 ms` (`5.1×` faster)**!
  2. **Zero-Host GPU Gumbel-Max / Philox Rejection Sampling (`q4_spec_reject_sample_gpu`):** Move `temp > 0, top_k, top_p` speculative verification (`p_target(x) / p_draft(x)` + residual renormalization) **100% onto GPU** using counter-based Philox-4x32 RNG — completely eliminating the **`+7.06 ms/step` PCIe download/sync cliff** at `temperature = 0.6`!
  3. **Seeded Hybrid `N-Gram -> DFlash2` Fusion:** When `q4_ngram_propose` matches `m = 2..5` prefix tokens from the prompt or `speculation_corpus_hints`, clamp slots `0..m-1` of the `DFlash2` block input to those exact N-gram tokens and let `DFlash2`'s parallel diffusion fill slots `m..7` (`B = 8`, or `B = 12` on `96 GB` Blackwell where `512`-bit warp-ballot dedup keeps verify `< 5 ms`)!
  4. Run the full live **Confidential RTX PRO 6000 Blackwell (`g4-standard-48`)** speculation benchmark sweep (preempted on Spot during `R4-L1`).
- **Expected Gain:** Pushes `C = 1` coding-agent decode to **`550–780+ tok/s` on H100** (`2.2×–3.1×` over today's `245–256 tok/s`) and **`950–1,450+ tok/s` on RTX PRO 6000 Blackwell** (`3.7×–5.6×` over today's `257.4 tok/s`), at both `temp = 0.0` AND `temp = 0.6`!

#### `RC-06` ([`psionic#1249`](https://github.com/OpenAgentsInc/psionic/issues/1249)) — Direct `BF16 -> FP8 / MXFP8 / NVFP4` Calibration, Pre-Swizzled Safetensors & Production `:8093` Default Cutover
- **Target Bottleneck:** Bottleneck #6 (double-quantized `Q4_K_M -> FP8/NVFP4` load-time repacking + `QWEN4_SM90_FP8` off by default on `:8093`).
- **Engineering Changes:**
  1. Build `psionic-quantize-safetensors` exporting direct **`BF16 + v15_L11_24` (or R13 `7/7` champion) -> (a) Hopper `FP8 E4M3FN` (`1x128` scales, `SWIZZLE_64B` TMA layout) and (b) Blackwell `MXFP8-dense + NVFP4-MoE`** with clean-room STEM activation-calibrated `ModelOpt` scales (`0` eval 6-gram overlap) + PQ-signed `psionic-tensor-manifest-v1` digests staged in regional GCS mirrors.
  2. Cut `mean_kl` `10×` (`0.043 -> < 0.004 nats`, locking `20/20` no-CoT arithmetic & `7/7` `NVFP4` `ReasonParity`), cut engine load time by `-12s` (`mmap`/DMA straight into HBM with `0` repack kernels), and flip **`QWEN4_SM90_FP8=1` + `--drafter auto` ON by default** in `scripts/gcp-confidential-gpu/` (`oa-conf-h100-us-2:8093`).

---

### Wave R3.3 (Week 2): `2×–10×` Cloud TPU Roofline Closure (`v5litepod-8`, `v6e-8` & `tpu7x`)

#### `RC-07` ([`psionic#1250`](https://github.com/OpenAgentsInc/psionic/issues/1250)) — Cloud TPU Token-Compacted Ragged/Bucketed MoE (`32×` MXU FLOP Reduction) + 2-Stage Tournament `@q4s_head`
- **Target Bottleneck:** Bottleneck #5 (`@q4s_moe` `qwen4-serve-graph.coax:545` multiplying all `N` tokens against all `32` local experts + `stablehlo.sort` over `[N, 31040]` logits).
- **Engineering Changes:**
  1. **Replace Dense `[N, D]` Masked Expert Loop with Fixed-Capacity Token Gather (`[EL, Cap, D]` Batched `dot_general` or XLA `ragged_dot`):**
     - For `N >= 8` (`B = 8..256` decode & `N = 256..2048` prefill), histogram/sort `(token, top_k)` assignments per local expert `e ∈ 0..31` into a bounded bucket `Cap = min(N, max(16, ceil(1.75 * N * 8 / 256)))` (at `N = 128`, `Cap = 8` instead of `128` — **`16×` fewer MXU FLOPs**; at `N = 1024` prefill, `Cap = 56` instead of `1024` — **`18.3×` fewer MXU FLOPs**; with exact overflow fallback loop for skewed experts so `0` tokens are ever dropped!).
     - Pass `i8` weights **directly** into `stablehlo.dot_general (%x_bf16, %w_i8) -> f32` so XLA fuses on-the-fly MXU unpack without materializing `[32, 1024, 2048] bf16` in VPU/HBM!
  2. **Replace `[N, 31040]` `stablehlo.sort` in `@q4s_head` (`qwen4-serve-graph.coax:665`)** with a 2-stage tiled reshape `[N, 242, 128]` `reduce(max)` + top-`128` gather (`25×` faster head epilogue).
- **Expected Gain:** Lifts `B = 128..256` aggregate decode **`1,920 -> 4,500–6,000+ tok/s` on `oa-serve-us` (`$1.64 -> ~$0.52–$0.70 / 1M`!)** and **`3,239 -> 8,500–12,000+ tok/s` on `oa-serve-asia` (`$2.22 -> ~$0.60–$0.85 / 1M`!)**.

#### `RC-08` ([`psionic#1251`](https://github.com/OpenAgentsInc/psionic/issues/1251)) — Cloud TPU Chunkwise `WY` GDN Prefill, Trillium `v6e` Native `INT4`/`FP8` MXU MoE & TPU `DFlash2 B=8`
- **Engineering Changes:**
  1. **Emit Chunkwise Parallel `WY` Gated DeltaNet (`B_chunk = 64` `stablehlo.dot_general`)** inside `q4s_emit_gdn_fn` (`is_prefill == true`) in `qwen4-serve-graph.coax` + raise TPU idle prefill chunk `T = 128 -> 1,024..2,048`.
  2. **Native `s4` (`INT4` channel/group-128) & `f8E4M3FN` MoE Weights on `v6e-8` (`--weight-quant moe-int4 | fp8`):** Halves routed MoE HBM footprint on `oa-serve-asia` (`5.26 -> 2.85 GiB/chip`), doubling memory-bound `B = 1..16` TPU decode speed and freeing `+19 GiB` slice HBM for larger `G1` KV rings (`B = 256`).
  3. **Compile `DFlash2 B=8` (`5`-layer parallel block drafter) as a `TP=8` StableHLO graph (`@q4s_dflash_draft` + `K = 7` `@q4s_verify_b1_k7`)** on TPU alongside `IE-19`'s `blk.40` MTP (`B = 2..4`).
- **Expected Gain:** TPU cold prefill jumps **`3,333 -> 24,000+ tok/s` (`v5e-8`)** and **`4,894 -> 50,000+ tok/s` (`v6e-8`, `10×`!)**, while `B = 1` single-stream coding decode reaches **`580–750 tok/s` (`v5e-8`)** and **`750–1,050+ tok/s` (`v6e-8`)**!

---

### Wave R3.4 (Weeks 2–3): Apple Metal 4 Megagraph, `Inkling-2` L2-Pinned Loop MoE & Two-Batch Overlap (`TBO`)

#### `RC-09` ([`psionic#1252`](https://github.com/OpenAgentsInc/psionic/issues/1252)) — Apple Metal 4 Single-ICB Megagraph, `simdgroup_matrix` `WY` GDN & Metal `DFlash2 B=8` + AST N-Gram (`psionic`)
- **Target Bottleneck:** Bottleneck #7 (`M5 Max` running at `~85 tok/s` = `~19%` of unified memory BW).
- **Engineering Changes:**
  1. Encode the entire 40-layer `Qwen4` decode / `B=8` verify step into **one Metal 4 Indirect Command Buffer (`MTLIndirectCommandBuffer`) / Compute Pass with intra-pass `memoryBarrierWithScope:MTLBarrierScopeBuffers`** (`0` CPU command-encoder transitions across 40 layers!).
  2. Port `RC-01` Chunkwise `WY` GDN (`simdgroup_multiply_accumulate` `8×8` BF16/FP32), `IE-11` (`0.010 µs` AST N-gram + `<tool_call>`/`<exec_call>` scaffold skip), and `RC-05` (`DFlash2 B=8` + `512`-bit `simd_ballot` MoE dedup + `64 MB` SLC-friendly `Q8_0`/`FP8` `dvocab`) into `qwen4-metal.c`.
- **Expected Gain:** Local Desktop `M5 Max` (`128 GB`) jumps from **`~62 -> 170–210 tok/s` (`T = 1`)**, **`~85 -> 380–580+ tok/s` (`C = 1` coding spec — `4.5×–6.8×` faster local coding!)**, and **`~1,100 -> 5,500–8,500+ tok/s` cold prefill**.

#### `RC-10` ([`psionic#1253`](https://github.com/OpenAgentsInc/psionic/issues/1253)) — `Inkling-2-Mini` (`26.4B` `loop=[6..18)×3`) L2-Pinned `NVFP4` Core + Confidence-Gated `varloop` + `dspark` (`psionic`)
- **Unique Architectural Multiplier:** Because `Inkling-2-Mini` loops the **same `12` physical layers (`L6..L17`) `3` times** (`36` of `48` effective layers!), its `12` looped dense `QKV+O` weights total **`~88 MB` in `MXFP8` (`~44 MB` in `NVFP4`)** — fitting **100% inside the RTX PRO 6000's `128 MB` L2 cache (`cudaAccessPolicyWindow`, `hitRatio = 1.0`, `~4.5 TB/s` L2 BW vs `1.8 TB/s` GDDR7!)** across all 3 loop iterations!
- Pair L2 residency with **entropy/margin-gated `varloop` early-exit (`2` loops instead of `3` on deterministic syntax/boilerplate tokens, verified lossless under `dspark` / target verifier)** + `IE-11` AST N-gram + bundled `dspark` parallel drafting.
- **Expected Gain:** Lifts `Inkling-2-Mini` single-stream coding throughput to **`550–950+ tok/s` on RTX PRO 6000** and **`240–380+ tok/s` on Apple M5 Max**.

#### `RC-11` ([`psionic#1254`](https://github.com/OpenAgentsInc/psionic/issues/1254)) — Dual-Stream Ping-Pong Two-Batch Overlap (`TBO` / `NanoFlow`) & Lock-Free Async SSE Detokenizer (`psionic`)
- **Why:** Even after `RC-03` vectorizes `B = 32..96` decode, each layer alternates between **memory-bandwidth-heavy attention/GDN state scans** and **Tensor-Core-heavy grouped-MoE GEMMs**.
- **Design (DeepSeek-V3 / NanoFlow Single-GPU TBO Pattern):** At `B >= 32`, split the active batch into two micro-batches `MB_0` (`B/2`) and `MB_1` (`B/2`) on two priority CUDA streams (`stream_a`, `stream_b`) synchronized via lightweight GPU `cudaEventRecord`/`Wait`: overlap `MB_0`'s memory-bound `FA3/FA4` / `GDN` state scan with `MB_1`'s compute-bound `wgmma`/`mma` grouped-MoE, keeping **both HBM3/GDDR7 controllers and Tensor Cores simultaneously `> 75%` busy**; decouple SSE UTF-8 detokenization + socket writes onto a lock-free ring buffer thread so `q4_batch_worker_step` never waits on userspace syscalls.
- **Expected Gain:** Adds a final **`+18%–28%` throughput multiplier at `B = 32..96`** (`1,550+ tok/s` H100, `1,400+ tok/s` PRO 6000).

#### `RC-12` ([`openagents#14685`](https://github.com/OpenAgentsInc/openagents/issues/14685)) — Multimodal `FP8 + Matryoshka` Embeddings (`W4.3.4`), Standing `g4-sev` Blackwell Cutover & Roofline CI Gate (`openagents` + `psionic`)
- Close the final un-issued Round-2 `W4.3` items and lock our Round-3 gains permanently in CI:
  1. Ship dedicated zero-Python **Psionic `FP8 + Matryoshka` (`dim ∈ {128, 256, 512, 1024}`, `>= 99%` cosine parity) Embeddings** + `Orpheus-3B`/`CSM-1B` `FP8` backbone kernels for live agent memory RAG and high-throughput repo indexing (`> 50,000 tok/s` on a single `$0.70/hr` L4 or `g4` slice).
  2. Stand up at least **1 persistent `g4-standard-48` (`$2.55/hr` RTX PRO 6000 Blackwell `96 GB` SEV+CC)** alongside `oa-conf-h100-us-2` in `oa-fleet-router` once `RC-01..RC-06` land — delivering **`~1,000+ tok/s` confidential `--zdr` coding decode at `~$0.55/1M` tokens (`12×` cheaper than our Dec 10 `$6.57/1M` baseline!)**.
  3. Add **Hard Roofline Floor Gates** to `psionic/check.sh` / `scripts/bench/psionic-bench.mjs`: fail staging promotion if `T = 1` achieved memory bandwidth drops below **`65%` of CC DRAM peak** or `pp4096` cold prefill drops below **`20,000 tok/s` (H100)** / **`15,000 tok/s` (PRO 6000)** / **`22,000 tok/s` (TPU)**.

---

## 4. Zero-Collision Parallel Execution Schedule (`RC-01`–`RC-12` · Master Epic [`openagents#14686`](https://github.com/OpenAgentsInc/openagents/issues/14686))

All 12 Round-3 issues decompose cleanly into **3 dependency-gated waves of 4 zero-overlap parallel lanes** (`0` shared write files within a wave, `0` shared accelerators):

### Batch A — Immediate 4-Way Parallel Launch (Zero Conflict With Active `#1236` on H100 or `R13` on `oa-serve-asia`!)

| Lane | Issue(s) | Exclusive File Ownership | Hardware Lock | Speedup Unlocked |
|---|---|---|---|---|
| **A-L1** | **`RC-09`** ([`psionic#1252`](https://github.com/OpenAgentsInc/psionic/issues/1252)) | `psionic/platform/qwen4-metal.c` + Metal shaders | **Local Apple M5 Max** (`port 19801`) | **M5 Max `85 -> 380–580+ tok/s` coding (`5×`), `5K+` prefill** |
| **A-L2** | **`RC-10`** ([`psionic#1253`](https://github.com/OpenAgentsInc/psionic/issues/1253)) | `psionic/platform/inkling-{cuda,cuda-build.sh,metal,serve}.*`, `psionic/lib/inkling/*` | **Dedicated `g4-standard-48` (`RTX PRO 6000`)** + M5 Max (`port 19811`) | **`Inkling-2-Mini` `550–950+ tok/s` Blackwell, `240–380+` Metal** |
| **A-L3** | **`RC-06` Phase 1** ([`psionic#1249`](https://github.com/OpenAgentsInc/psionic/issues/1249)) | `psionic/tools/psionic-quantize-safetensors.c`, `psionic/lib/{fp8,mxfp4}.coax` (`0` `qwen4-cuda.c` edits in Phase 1) | CPU / `g4` export worker + GCS mirrors | **Direct `BF16 -> FP8/NVFP4` (`KL < 0.004 nats`, `0s` repack)** |
| **A-L4** | **`RC-12` Core** ([`openagents#14685`](https://github.com/OpenAgentsInc/openagents/issues/14685)) | `psionic/platform/csm-serve.c`, `psionic-embed-serve`, `openagents` `/v1/embeddings` + `psionic-bench.mjs --assert-roofline` | Loopback + L4/G4 slice (`port 19821`) | **`FP8 + Matryoshka` `>= 50K tok/s` embeddings + `2×` WS voice + CI roofline floor** |

### Batch B — Core CUDA + Cloud TPU Roofline Blitz (Starts Immediately After `#1236` & `R13` Release H100 / `oa-serve-asia`)

| Lane | Issue(s) | Exclusive File Ownership | Hardware Lock | Speedup Unlocked |
|---|---|---|---|---|
| **B-L1** | **`RC-01` + `RC-03`** ([`psionic#1244`](https://github.com/OpenAgentsInc/psionic/issues/1244), [`#1246`](https://github.com/OpenAgentsInc/psionic/issues/1246)) | `psionic/lib/qwen4/{gdn-wy,kernels-cuda}.coax`, `psionic/lib/serve-batch.coax`, `psionic/platform/{qwen4-cuda.c,qwen4-serve.c}` | **`oa-conf-h100-us-2` (H100)** | **Prefill `4K -> 22K–32K+ tok/s` (`6×`); `B=32..64` `309 -> 1,050–1,550+ tok/s` (`4×`)** |
| **B-L2** | **`RC-02`** ([`psionic#1245`](https://github.com/OpenAgentsInc/psionic/issues/1245)) | `psionic/lib/qwen4/{kernels-sm90-fp8,kernels-sm120-nvfp4}.coax`, `psionic/platform/qwen4-cuda-build.sh` *(pure kernel/PTX layer; wires host call flags after `B-L1` or via clean trait boundary)* | **Dedicated `g4-standard-48` (`RTX PRO 6000`)** | **`524 -> ~115` launches/step; `T=1` `119 -> 280+` H100 & `153 -> 350–430` PRO 6000** |
| **B-L3** | **`RC-07`** ([`psionic#1250`](https://github.com/OpenAgentsInc/psionic/issues/1250)) | `psionic/lib/tpu/{qwen4-serve-graph,qwen4-serve-policy}.coax`, `psionic/platform/qwen4-tpu-serve.cc` | **`oa-serve-us` (`v5e-8`) + `oa-serve-asia` (`v6e-8`)** | **TPU `B=128` `1.92K -> 4.5K+` US (`$0.65/1M`) & `3.24K -> 8.5K+` Asia (`$0.80/1M`)** |

### Batch C — Apex Megakernels, Speculation v2, TPU `WY`/`INT4`/`DFlash2` & `TBO` Capstone

| Lane | Issue(s) | Exclusive File Ownership | Hardware Lock | Speedup Unlocked |
|---|---|---|---|---|
| **C-L1** | **`RC-04` + `RC-11`** ([`psionic#1247`](https://github.com/OpenAgentsInc/psionic/issues/1247), [`#1254`](https://github.com/OpenAgentsInc/psionic/issues/1254)) | Persistent MoE + `PDL` + conditional graphs + 2-stream `TBO` in `qwen4-cuda.c` / `qwen4-serve.c` + `RC-06` `:8093` cutover | **`oa-conf-h100-us-2` (H100)** | **`1,350–1,550+ tok/s` H100 (`~$0.94/1M`) + native `FP8` default on `:8093`** |
| **C-L2** | **`RC-05`** ([`psionic#1248`](https://github.com/OpenAgentsInc/psionic/issues/1248)) | `psionic/platform/psionic-dflash2.c`, `psionic/lib/qwen4/dflash.coax` (`FP8`/`NVFP4` drafter + GPU Philox + `N-gram -> DFlash2` seed) + `RC-12` standing `g4-sev` cutover | **Dedicated `g4-standard-48` (`RTX PRO 6000`)** | **`C=1` coding spec `550–780+ tok/s` H100 & `950–1,450+ tok/s` Blackwell** |
| **C-L3** | **`RC-08`** ([`psionic#1251`](https://github.com/OpenAgentsInc/psionic/issues/1251)) | `qwen4-serve-graph.coax` (`WY` GDN + `moe-int4`/`fp8` + TPU `DFlash2 B=8`) | **`oa-serve-us` + `oa-serve-asia`** | **TPU prefill `24K–50K+ tok/s` (`10×`); `B=1` `580–1,050 tok/s`** |
