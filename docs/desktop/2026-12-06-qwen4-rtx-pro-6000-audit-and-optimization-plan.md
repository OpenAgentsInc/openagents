# Agent Q (`Qwen4-35B-A3B`) on NVIDIA RTX PRO 6000 Blackwell: Live Benchmark Audit & Optimization Roadmap

**Date:** 2026-12-06  
**Audited Hardware:** GCP `g4-standard-48` (`us-east5-a`, 48 vCPU, 176 GiB RAM) with **1× NVIDIA RTX PRO 6000 Blackwell Server Edition** (`sm_120`, 95.6 GiB ECC GDDR7, Driver `595.112.07`, CUDA `13.5` `nvcc`)  
**Audited Software:** `OpenAgentsInc/psionic` `main` @ `b928a2b14b` (includes Phases 6–8 CUDA `6a8db9e807`), `OpenAgentsInc/coax` @ `9ae64a0842e6`, `OpenAgentsInc/openagents` `origin/main` @ `51ade6f386` (pins `vendor/psionic` @ `9b9904118a` — **one commit behind** Phases 6–8 CUDA)  
**Companion Spec:** [2026-12-04-qwen4-psionic-acceleration-spec.md](./2026-12-04-qwen4-psionic-acceleration-spec.md) · Upstream Master Plan: `OpenAgentsInc/psionic` `psionic/docs/targets/qwen4-performance-master-plan.md`

---

## 1. Executive Verdict: Why the Pro 6000 Is Barely Faster Than (and on `Q4_K_M`/`Q8_0`, *Slower* Than) an RTX 4080

**No — Psionic is nowhere near optimized for the RTX PRO 6000 (`sm_120`).** On paper, the Pro 6000 delivers **`2.30×` more sustained memory bandwidth** (`1,461 GB/s` measured D2D vs. `~635 GB/s` on RTX 4080), **`2.47×` more SMs** (`188` vs. `76`), **`2.00×` more L2 cache** (`128 MB` vs. `64 MB`), and **`6×` more VRAM** (`96 GB` vs. `16 GB`). In live testing right now:

- **What OpenAgents Desktop auto-selects on a 96 GB Pro 6000 (`Q8_0`):** **`101.4 tok/s`** `T=1` / **`111.7 tok/s`** MTP code / **`108–115 tok/s`** live multi-turn Agent Q coding HTTP — **literally slower than our 16 GB RTX 4080 running `UD-IQ2_XS` (`147.4 tok/s` post-P1..P5, and `200–285+ tok/s` post-P6..P8)!**
- **`UD-Q4_K_M` (standard >=24 GB quality tier):** **`94.7 tok/s`** `T=1` / **`110.1 tok/s`** MTP code / **`99–131 tok/s`** live Agent Q coding HTTP (**even slower than `Q8_0`** because `UD-Q4_K_M` misses `Q4_S4` trunk repacking and falls back to scalar FP32 MoE on 56/80 expert projections!).
- **`UD-IQ2_XS` (exact 4080 fast preset, default 96 GB settings):** **`158.7 tok/s`** `T=1` / **`175.9 tok/s`** MTP code (`191.4 tok/s` with `QWEN4_REPACK_LM_HEAD=1`, `202.5 tok/s` when enabling `OA_LB` on `sm_120`, and `154–212 tok/s` in live multi-turn coding-agent HTTP) — utilizing only **`~18%` of sustained DRAM bandwidth** (`264 GB/s` effective out of `1,461 GB/s`, vs. a **`~925 tok/s` `T=1` / `1,600+ tok/s` speculative roofline**)!
- **Prefill (`pp2048`):** **`2,954–3,922 tok/s`** (`2,324–2,992 tok/s` on cold `6K–24K` coding prompts), which is **`~10–15%`** of Blackwell's Tensor Core roofline (`20,000–30,000+ tok/s`).

**Root cause in one sentence:** Every Phase 1–8 CUDA optimization in Psionic was tuned specifically for a **16 GB, 76-SM Ada RTX 4080 running `UD-IQ2_XS`** — and several hardcoded guards (`<= 17 GiB VRAM`, `has_sub4b_experts`, `__CUDA_ARCH__ == 860 || 890`, `64`/`128`/`256`-CTA grids, `IQ2_S`/`IQ3_XXS`-only fused MoE kernels, and zero Blackwell `sm_120` `NVFP4`/PDL/DFlash2 support) actively disable our best kernels or starve 66–99% of the Pro 6000's **188 SMs**.

Closing these gaps yields a clear, physics-grounded path from **`101–191 tok/s` today → `550–700 tok/s` (Tier 0–1) → `850–1,050 tok/s` (Tier 2 `NVFP4`/PDL) → `1,150–1,600+ tok/s` (Tier 3 DFlash2)** on coding-agent workloads, and **`3,900 → 18,000–30,000+ tok/s`** prefill.

---

## 2. Measured Hardware Profile (Live on GCP `g4-standard-48`)

Measured directly via `cudaGetDeviceProperties`, `cudaDeviceGetAttribute`, and a 40-iteration `1 GiB` `cudaMemcpyDeviceToDevice` microbenchmark on `oa-rtx6000-bench`:

| Hardware Property | NVIDIA RTX 4080 (`sm_89`) | NVIDIA RTX 5090 (`sm_120`) | **NVIDIA RTX PRO 6000 Blackwell (Measured)** | Pro 6000 vs. 4080 |
| :--- | ---: | ---: | ---: | ---: |
| Compute Capability | `8.9` (`sm_89`) | `12.0` (`sm_120`) | **`12.0` (`sm_120`)** | Blackwell |
| Streaming Multiprocessors (SMs) | `76` | `170` | **`188`** | **`2.47×`** |
| L2 Cache Size | `64.0 MB` | `96.0 MB` | **`128.0 MB`** | **`2.00×`** |
| VRAM Capacity | `16 GiB` GDDR6X | `32 GiB` GDDR7 | **`95.6 GiB` (`97,887 MiB`) ECC GDDR7** | **`5.97×`** |
| Memory Bus / Clock | `256`-bit | `512`-bit (`28 Gbps`) | **`512`-bit @ `12,481 MHz` (`25 Gbps` ECC)** | **`2.00×` bus** |
| Peak Theoretical DRAM BW | `716.8 GB/s` | `1,792.0 GB/s` | **`1,597.6 GB/s`** | **`2.23×`** |
| **Measured Sustained D2D BW** | `~635 GB/s` | `~1,550 GB/s` | **`1,461.3 GB/s`** (`40× 1 GiB` in `58.78 ms`) | **`2.30×`** |
| Shared Mem / Regs / Max Threads per SM | `100 KB` / `65,536` / `1,536` | `100 KB` / `65,536` / `1,536` | **`102,400 B` / `65,536` / `1,536`** | Parity/SM |
| TDP / Host Link | `320 W` / PCIe 4×16 | `575 W` / PCIe 5×16 | **`600 W` / PCIe Gen5 ×16** | — |

> [!NOTE]
> **128 MB L2 Cache Superpower:** The Pro 6000's `128 MB` L2 is **twice** the 4080's and **33% larger** than the 5090's. In our live `PC_PASS_PROF` trace, the `46 MB` `Q4S4` `dvocab` draft head already ran in **`15.41 µs` (`2,985 GB/s` — `2.04×` faster than DRAM!)** because it hit L2 cleanly. Simultaneously pinning `Q4S4` `dvocab` (`46 MB`), `BF16` GDN state (`30 MiB`), all `81` `hc_down` weights (`~44 MB` or active subset), and `Q8_0` routers (`~11 MB`) fits almost entirely inside L2!

---

## 3. Live Benchmark Receipts on the RTX PRO 6000

All runs verified `QUANT_TEST_PASS: all 20 GGML quantization formats verified` and bit-exact lossless trunk parity (`--mtp-parity-test exact_match=PASS` across `K = 1..4`).

### 3.1 Standardized `--bench-suite` Matrix (`--draft-k 3`, `--ctx-size 8192`)

| Quantization & Configuration | `T=1` Decode (tok/s) | MTP Code (tok/s · acc) | MTP Prose (tok/s · acc) | `pp512` / `pp2048` (tok/s) | VRAM (GiB) | Effective BW (% of `1,461 GB/s`) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **`Q8_0` (Desktop Auto-Default on `>= 48 GB`)** | **`101.36`** | **`111.71`** (`0.969`) | **`106.00`** (`0.817`) | `2,585` / `3,676` | `37.4` | `~31%` (`~450 GB/s`, 80/80 MoE scalar FP32) |
| **`UD-Q4_K_M` (Default — NO `Q4_S4` trunk repack)** | **`94.68`** | **`110.05`** (`1.016`) | **`101.14`** (`0.882`) | `2,125` / `2,954` | `23.9` | `~16%` (`~235 GB/s`, 56/80 MoE scalar FP32) |
| **`UD-Q4_K_M` + `FORCE_TRUNK_REPACK=1` + `REPACK_LM_HEAD=1`** | **`102.54`** | **`129.78`** (`1.224`) | **`103.02`** (`0.707`) | `2,167` / `3,007` | `23.0` | `~15%` (`~215 GB/s`, MoE still 52% of step) |
| **`UD-IQ2_XS` (Default 96 GB — `repack_lm_head` OFF)** | **`158.67`** | **`175.91`** (`1.048`) | **`157.53`** (`0.730`) | `2,953` / `3,921` | `13.7` | `~18%` (`~270 GB/s`) |
| **`UD-IQ2_XS` + `QWEN4_REPACK_LM_HEAD=1`** | **`167.17`** | **`191.39`** (`1.133`) | **`174.97`** (`0.817`) | `2,145` / `3,922` | `13.5` | `~18.1%` (`~264 GB/s`) |
| **`UD-IQ2_XS` + `REPACK_LM_HEAD=1` + `OA_LB(sm_120)` (`fmad=false`)** | **`170.07`** | **`202.51`** (`1.133`) | **`185.20`** (`0.817`) | `2,827` / `3,700` | `13.5` | `~18.4%` (`~269 GB/s`) |
| **`UD-IQ2_XS` + `REPACK_LM_HEAD=1` + `OA_LB(sm_120)` + `--fmad=true`** | **`176.34`** | **`195.37`** (`1.081`) | **`182.37`** (`0.757`) | `2,869` / `3,775` | `13.5` | `~19.1%` (`~279 GB/s`) |
| *Reference: `--mtp-parity-test` (`UD-IQ2_XS + REPACK_LM_HEAD=1`)* | `171.22` | **`215.92`** (`K=3`, `1.26×`, `PASS`) | — | — | `13.5` | — |
| *Physical Roofline (`UD-IQ2_XS` `1.58 GB` / `NVFP4` `~1.95 GB`)* | **`749–925`** | **`1,400–2,000+`** | **`1,200–1,600+`** | **`20,000–30,000+`** | — | **`100%` (`1,461 GB/s`)** |

### 3.2 Live Agent Q Multi-Turn Coding-Agent HTTP Benchmarks (`psionic-qwen4-serve`)

Measured against live `psionic-qwen4-serve` (`/v1/chat/completions`, `stream: true`, `temperature: 0.0`, `repeat_penalty: 1.0`, `preserve_thinking: true`, realistic Agent Q system prompt + 5 coding tool schemas + Snapshot-B prefix cache + `/v1/workspace-context` file ingestion + XML `<tool_call>` scaffolding skip):

| Coding-Agent Workload | `UD-IQ2_XS` (`REPACK_LM_HEAD=1`, `64K` ctx) | `UD-Q4_K_M` (Default, `32K` ctx) | `Q8_0` (Desktop Default, `32K` ctx) |
| :--- | ---: | ---: | ---: |
| **Turn 1 (Cold 915 tok → `read` tool call)** TTFT / Total | `518.7 ms` / `548.9 ms` | `713.7 ms` / `754.8 ms` | `615.9 ms` / `654.7 ms` |
| **Turn 2 (Warm Snapshot-B `949/1494` cached → `edit` tool call, ~365 tok)** TTFT / Decode | `224.2 ms` / **`212.1 tok/s`** (`187.9 e2e`) | `299.9 ms` / **`130.6 tok/s`** (`118.3 e2e`) | `137.5 e2e` *(tool-call buffered)* |
| **Turn 3 (Warm Snapshot-B `1857/2000` cached → fix failing test)** TTFT / Decode | `136.6 ms` / **`153.8 tok/s`** | `184.3 ms` / **`99.2 tok/s`** | `151.9 ms` / **`108.4 tok/s`** |
| **Turn 4 (Sustained 512-tok TypeScript codegen + unit tests)** TTFT / Decode | `261.5 ms` / **`192.1 tok/s`** | `361.7 ms` / **`108.6 tok/s`** | `290.2 ms` / **`115.1 tok/s`** |
| **Long-Context `6,006` tok Cold** Prefill / Decode | `2,992 tok/s` / **`153.8 tok/s`** | `2,392 tok/s` / **`94.5 tok/s`** | `2,827 tok/s` / **`97.4 tok/s`** |
| **Long-Context `6,289` tok Warm Follow-up (`6,262` cached)** TTFT / Decode | **`114.8 ms`** / **`139.3 tok/s`** | **`143.7 ms`** / **`95.9 tok/s`** | **`122.1 ms`** / **`101.8 tok/s`** |
| **Long-Context `24,094` tok Cold** Prefill / Decode | `2,898 tok/s` / **`146.9 tok/s`** | `2,324 tok/s` / **`92.0 tok/s`** | `2,695 tok/s` / **`92.8 tok/s`** |
| **Long-Context `24,377` tok Warm Follow-up (`24,349` cached)** TTFT / Decode | **`124.2 ms`** / **`142.5 tok/s`** | *Cache miss (`10.46 s`)* / `93.3 tok/s` | *Cache miss (`9.02 s`)* / `93.1 tok/s` |

---

## 4. Empirical Per-Kernel Anatomy (`PC_PASS_PROF=1` on Pro 6000)

### 4.1 `UD-IQ2_XS` (`REPACK_LM_HEAD=1`) `T=1` vs. `T=4` Verify vs. `blk.40` Draft (`188` SMs)

| Kernel (`UD-IQ2_XS`, Pro 6000 `sm_120`) | `T=1` Calls | `T=1` Time (ms) | `T=4` Verify (ms) | Avg CTAs | **% of 188 SMs Filled** | Exact Physical Bottleneck on Pro 6000 |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **`q4_hc_up_mix_t_128` / `t_dp4a`** | `81` | **`1.003`** (`11.3%`) | **`1.301`** | **`64`** | **`34.0%`** (124 SMs idle!) | Hardcoded `(n_embd+31)/32 = 64` CTAs; #1 single hotspot on Pro 6000! |
| **`q4_moe_gu_1_iq2_s` + `iq2_xs`** | `40` | **`1.207`** (`13.6%`) | **`2.731`** (`2.26×`!) | **`128`** / `384` | **`68.1%`** (60 SMs idle!) | Underfills 1 wave on `T=1`; zero warp-ballot dedup on `T=4` (`2.26×` blowup!). |
| **`q4_moe_dn_combine_1_iq2_s` + `iq3_xxs`** | `40` | **`0.965`** (`10.9%`) | **`1.899`** (`1.97×`!) | **`256`** / `1536` | **`1.36` waves** (54% tail!) | Worst-case wave tail (`188 + 68`); on `T>1` splits into `moe_dn` + `moe_hc_combine_ring`. |
| **`q4_dp4a_q4s4_1` / `q4s4`** | `71` | **`0.926`** (`10.5%`) | **`1.194`** | `1,230` | `6.5` waves | `OA_LB` disabled on `sm_120`; `T=4` loses `_1` specialization. |
| **`q4_dp4a_q8s`** | `121` | **`0.885`** (`10.0%`) | **`1.227`** | `259` | **`1.38` waves** (52% tail!) | `121` tiny launches (`7.3 µs/call` launch/barrier dominated). |
| **`q4_dp4a_q4s4_gr_write`** | `40` | **`0.637`** (`7.2%`) | **`1.203`** (`1.89×`!) | **`256`** | **`1.36` waves** (54% tail!) | **`119` regs on `sm_120`** (`33%` occ) + `1.36`-wave tail + no `mr4` register tiling on `T=4`! |
| **`q4_hc_norm_q8_512`** | `81` | **`0.634`** (`7.2%`) | `0.615` | **`4`** | **`2.1%`** (184 SMs idle!) | `81` standalone 4-CTA launches (`7.8 µs` each) — never fused into producer epilogue! |
| **`q4_gdn_{step_t,conv_l2,rmsnorm_gate}`** | `90` | **`0.901`** (`10.2%`) | `1.202` | `256` / `64` / **`8`** | **`4%–34%`** on 2/3 kernels | `Q4K_GDN_FUSED_1` disabled with `if (0 && ...)` (`qwen4-cuda.c:5078`)! |
| **`q4_shexp_gu_q4s4_dp4a`** | `40` | **`0.475`** (`5.4%`) | **`0.883`** (`1.86×`!) | **`16`** | **`8.5%`** (172 SMs idle!) | `16` CTAs on 188 SMs! Never merged as 9th MoE expert slot. |
| **`q4_moe_route_fast`** | `40` | **`0.311`** (`3.5%`) | `0.389` | **`1`** | **`0.5%`** (187 SMs idle!) | `Q4K_MOE_ROUTER_Q8S` exists in `.coax` (spilling 88B!) with **0 call sites**. |
| **Total Trunk Pass (`755` / `794` launches)** | **`755`** | **`8.859 ms`** *(graphed: `5.98 ms`)* | **`13.807 ms`** (`1.56×`!) | — | **~18% DRAM BW** | **~80% of step time is launch serialization, tiny-grid starvation & wave tails!** |
| **`blk.40` Draft Graph (`6` unrolled steps)** | **`175`** | **`1.655 ms`** (`1.825` span) | — | `1`–`5,120` | `dvocab` = **`2,985 GB/s`** L2! | Always unrolls `6` steps (`175` launches) even for `K=3`! |

### 4.2 Why `UD-Q4_K_M` (`94.7 tok/s`) and `Q8_0` (`101.4 tok/s`) Collapse on Pro 6000

| Top Bottleneck Kernel (`T=1`, `PC_PASS_PROF=1`) | `UD-Q4_K_M` Default (`14.66 ms`) | `UD-Q4_K_M` Force-Repack (`12.31 ms`) | `Q8_0` Default (`13.93 ms`) | Root Cause in Source Code |
| :--- | ---: | ---: | ---: | :--- |
| **`q4_moe_hc_combine_norm_down_q8s`** (`65` CTAs = 34% SMs) | **`2.202 ms`** (`39×`) | **`2.192 ms`** (`39×`) | **`2.192 ms`** (`39×`) | `q4_moe_dn_combine_1_*` ONLY exists for `IQ2_S`/`IQ3_XXS` (`qwen4-cuda.c:6466`)! |
| **`q4_moe_gu_dedup`** (SCALAR FP32 fallback!) | **`1.319 ms`** (`16×`) | **`1.318 ms`** (`16×`) | **`2.292 ms`** (`40×`) | `can_gu_dp4a` (`qwen4-cuda.c:6139`) excludes `Q8_0`, `Q6_K`, `Q5_K`, `IQ4_XS`! |
| **`q4_moe_dn_dedup`** (SCALAR FP32 fallback!) | **`1.320 ms`** (`40×`) | **`1.313 ms`** (`40×`) | **`1.290 ms`** (`40×`) | `can_dn_dp4a` (`qwen4-cuda.c:6144`) excludes `Q8_0`, `Q6_K`, `Q5_K`, `IQ4_XS`! |
| **`q4_moe_gu_q4_dp4a`** (`128` CTAs = 68% SMs) | **`1.596 ms`** (`24×`) | **`1.580 ms`** (`24×`) | — | No `T=1` specialized `q4_moe_gu_1_q4k`; underfills 188 SMs (`66 µs/call`!). |
| **`q4_shexp_gu_q8_0_dp4a`** (`16` CTAs = 8.5% SMs) | **`1.950 ms`** (`40×`) | *eliminated → `0.473 ms`* | **`1.960 ms`** (`40×`) | `qwen4-gguf.c:3711` skips `Q4_S4` trunk repack when `!has_sub4b_experts`! |
| **`q4_dp4a_q8_0`** (AoS 34B unaligned rows) | **`2.632 ms`** (`171×`) | *replaced by `Q4S4` (`1.54 ms`)* | **`2.641 ms`** (`173×`) | No planar `Q8S4` `u32x4` repack; `Q4_K_M` skips `Q4_S4` by default! |

### 4.3 Prefill `PC_PASS_PROF=1` Breakdown (`3,142` tokens = `957.4 ms` = `3,282 tok/s`)

Six kernels account for **`86.6%` (`829.3 ms`)** of all prefill GPU time:

| Kernel (`pp3142`, `UD-IQ2_XS`) | Calls | GPU Time (ms) | % Prefill | Why It Stalls at ~12% of Blackwell Tensor Core Peak |
| :--- | ---: | ---: | ---: | :--- |
| **`q4_moe_gu_mma`** | `122` | **`176.6`** | `18.4%` | Single-buffered software lattice/quant unpack every 32 K-cols; zero `cp.async`, zero `NVFP4`/`FP8` TC. |
| **`q4_mma_bf16_q4s4`** | `677` | **`164.6`** | `17.2%` | Single-buffered software `Q4S4→BF16` unpack; `16×32` warp tile, zero `cp.async`. |
| **`q4_qsa_flash_tile4`** | `22` | **`159.6`** | `16.7%` | **`7.25 ms/call`!** Uses **`168` registers** on `sm_120` (1 block/SM occupancy collapse!). |
| **`q4_gdn_scan_warp4`** | `90` | **`146.7`** | `15.3%` | **Serial token-by-token recurrence** because `int wy_chunks = 0;` hardcodes WY-GDN OFF (`qwen4-cuda.c:5164`)! |
| **`q4_mma_bf16_q8s`** | `610` | **`103.9`** | `10.9%` | Single-buffered HC `Q8S→BF16` unpack across 81 HC sublayers. |
| **`q4_moe_dn_mma`** | `122` | **`78.0`** | `8.1%` | Same single-buffered MoE MMA loop as `q4_moe_gu_mma`. |

---

## 5. Additional Bugs & Packaging Gaps Surfaced During the Audit

1. **Repo & Release Lag (`OpenAgentsInc/openagents`):** `origin/main` still pins `vendor/psionic` at `9b9904118a` (1 commit before Phases 6–8 CUDA `6a8db9e807`), and `apps/desktop/script/stage-psionic.ts` pins `v0.1.0` (published 2026-12-03, macOS-only tarball).
2. **`sm_120` Register Bloat & Local-Memory Spill (`qwen4-cuda-build.sh:215`):** `OA_LB(N, M)` is gated to `#if __CUDA_ARCH__ == 860 || __CUDA_ARCH__ == 890`, forcing `__launch_bounds__(N, 1)` on `sm_120`. PTXAS confirms `q4_dp4a_q4s4_gr_write` balloons to `119` regs, `q4_qsa_qkv_q4s4` to `108` regs, `q4_moe_dn_combine_*` to `160` regs, and `q4_moe_router_q8s` to **`255` regs + `88 B` stack / `92 B` spill stores / `108 B` spill loads**! (Note: blindly adding `1200` to `OA_LB` improved MTP `+5.8%` to `202.5 tok/s`, but caused `q4_gdn_scan_warp4` in `lb128` to spill `48 B` — so `q4_gdn_scan_warp4` belongs in `lb128_4` on `sm_120`.)
3. **Hardcoded RTX 4080 `SpecCtrl` & Cost-Model Constants (`qwen4-cuda.c:2620, 3843, 8972`):** `s->mtp_b_step_1 = 2740.0f`, `s->spec_ctrl.base_seconds = 0.0058`, and `max_mtp <= 3` ignore actual GPU bandwidth, model quantization, and L2 residency.
4. **Upstream `ggml-org` 3-Shard GGUF Breakage (2026-12-05):** `ggml-org/Qwen4-35B-A3B-GGUF` migrated `Q4_K_M`/`Q8_0` to 3-shard `split.no_tensors` (`00001-of-00003.gguf` = `11 MB` metadata-only, zero tensors) and renamed `mtp-Qwen4-35B-A3B-Q4_K_M.gguf` → `mtp-Qwen4-35B-A3B-Q4_0.gguf`. This 404s `apps/desktop/src/main/psionic/catalog.ts` AND crashes `qwen4-gguf.c` (`shard 0 contains zero tensors`).
5. **Long-Context Prefix Cache Eviction / Body Limit Edge Cases:** At `--ctx-size 32768`, `24K`-token warm follow-ups missed prefix cache (`cached_tokens: 0`) on `UD-Q4_K_M` and `Q8_0` (whereas `--ctx-size 65536` hit `24,349/24,377` cleanly on `UD-IQ2_XS`), and a `~48K`-token HTTP request under `--ctx-size 65536` returned `0` tokens — both need diagnosis in `qwen4-serve.c`.

---

## 6. Phased Optimization Plan for RTX PRO 6000 (`101–191` → `1,150–1,600+ tok/s`)

Ordered strictly by engineering ROI and backed by the physical roofline identity $\text{TPS} = (\text{BW}_{\text{sus}} / B_{\text{step}}) \times \eta_{\text{alu/mem}} \times \eta_{\text{sched}} \times S_{\text{spec}}$.

### Target Trajectory on NVIDIA RTX PRO 6000 (`188` SMs, `128 MB` L2, `1,461 GB/s` sustained)

| Stage | Target Quant | `T=1` Decode (tok/s) | Coding Agent Speculative (tok/s) | Prefill `pp2048` (tok/s) | Key Unlock |
| :--- | :--- | ---: | ---: | ---: | :--- |
| **Today (Measured)** | `Q8_0` / `UD-Q4_K_M` / `UD-IQ2_XS` | `101` / `95` / `159–167` | `112` / `110` / `176–212` | `2,954–3,922` | 4080-only fast paths + 188-SM starvation |
| **Tier 0 (1 day)** | `UD-Q4_K_M` / `UD-IQ2_XS` | `145` / `205` | `210` / `275–310` | `4,200–5,000` | `sm_120` `OA_LB`, L2 `Q4S4` `dvocab` on `>17GB`, `Q4_K_M` trunk repack, `K`-tight `draft_graph` |
| **Tier 1 (1 week)** | `Q4_K_M` / `UD-IQ2_XS` | **`320–420`** | **`550–700`** | `6,500–9,000` | `188`-SM CTA scaling, `Q4_K`/`Q6_K`/`Q8_0` MoE `dp4a` + `combine_1`, `755→<160` launch collapse |
| **Tier 2 (1.5 weeks)** | **Blackwell `NVFP4` / `FP8`** | **`480–620`** | **`850–1,050`** | **`15,000–25,000`** | Native `sm_120` `NVFP4` (`E2M1`), PTX PDL (`griddepcontrol`), `128 MB` L2 persisting window |
| **Tier 3 (1.5 weeks)** | **Blackwell `NVFP4` + DFlash2** | **`520–640`** | **`1,150–1,600+`** | **`20,000–30,000+`** | DFlash2 `B=8` parallel drafter (`4.6–5.4` acc/rd), warp-ballot `T=1..8` MoE dedup, WY-GDN + `cp.async` |

---

### Tier 0 — Immediate Zero-Architecture Fixes (`< 1 day`, `+25–50%` across all quants)

1. **Enable `sm_120` Tuned Occupancy Launch Bounds (`psionic/platform/qwen4-cuda-build.sh`):**
   - Extend `OA_LB(N, M)` to `__CUDA_ARCH__ >= 860` (explicitly including `1200`), move `q4_gdn_scan_warp4` from `lb128` to `lb128_4` on `sm_120` (eliminating the `48 B` spill), and fix `q4_moe_router_q8s`'s `255`-reg / `88 B` spill.
   - Evaluate selective `--fmad=true` on GEMV/MMA kernels while preserving strict rounding only where `--mtp-parity-test` requires it.
2. **Decouple `Q4_S4` `dvocab` Repacking from `<= 17 GiB` VRAM & `output.weight` (`qwen4-cuda.c:2961, 3053`):**
   - Always build `d_mtp_dvocab_qs` in `46 MB` `Q4_S4` (with `cu_ldg_last_u32x4` so it stays 100% resident in the Pro 6000's `128 MB` L2 at `~3 TB/s`) regardless of GPU VRAM size or whether `output.weight` stays in `Q6_K`/`Q8_0`.
   - Enable `Q4_S4` trunk repacking for `Q4_K_M` (`qwen4-gguf.c:3711`) by removing the `has_sub4b_experts`-only restriction (repack any `Q4_K`/`Q5_K`/`Q6_K`/`Q8_0` trunk into lossless planar `Q4_S4` or `Q8_S4`).
3. **Eliminate Wasted Unrolled Draft Steps & Hardcoded 4080 `SpecCtrl` Priors (`qwen4-cuda.c:2620, 3843, 8744`):**
   - Capture `draft_graph` for the exact active `K` (`1..4`) instead of always launching all `6` unrolled `blk.40` iterations (`175 → ~85` launches when `K=3`, cutting draft time in half).
   - Initialize `SpecCtrl` `base_seconds` and `mtp_b_*` from live warmup measurements and actual tensor byte sizes rather than hardcoded RTX 4080 `2740 MB` / `5.8 ms` constants.
4. **Fix Desktop Defaults, Submodule Pin & `ggml-org` 3-Shard Loader (`openagents` + `psionic`):**
   - Bump `vendor/psionic` in `OpenAgentsInc/openagents` past `6a8db9e807` (and cut a multi-arch Linux/Windows/macOS Psionic release for `stage-psionic.ts`).
   - Update `selectDefaultQwen4Variant` (`catalog.ts:378`) so `>= 48 GB` CUDA defaults to the fastest high-quality accelerated tier (`NVFP4` once Tier 2 lands; `Q4_K_M` after Tier 0/1) instead of unaccelerated `Q8_0`.
   - Support metadata-only `split.no_tensors` shard 0 in `qwen4-gguf.c` and update `catalog.ts` URLs for the split `ggml-org` shards + `mtp-Qwen4-35B-A3B-Q4_0.gguf`.

---

### Tier 1 — 188-SM Grid Scaling, `Q4_K`/`Q6_K`/`Q8_0` MoE `dp4a` & Launch Collapse (`755 → < 160` Launches)

1. **SM-Aware Grid Sizing for `170–188` SM Blackwell GPUs (`kernels-cuda.coax` + `qwen4-cuda.c`):**
   - Query `s->dev_info.sms` (`188` on Pro 6000) at load time and split output rows / K-tiles so every `T=1` GEMV launches **`>= 1×–2×` `sms` CTAs** (`188` or `376` CTAs, eliminating `1.36`-wave tail waste and 66–99% dark SMs!):
     - `q4_hc_up_mix_t`: **`64 → 256` or `376` CTAs** (`8` or `6` cols/warp instead of `32` -> eliminates `#1` `1.00 ms` hotspot!).
     - `q4_shexp_gu_q4s4_dp4a`: **`16 → 188/256` CTAs** (or fuse as 9th expert slot inside `moe_gu`, eliminating `40` launches + `0.48 ms` on `IQ2_XS` / `1.95 ms` on `Q8_0`!).
     - `q4_moe_gu_*` (`T=1`): **`128 → 376` CTAs** (split `n_ff_ex` + K-reduction or `2` rows/warp so all `188` SMs saturate!).
     - `q4_dp4a_q4s4_gr_write` & `q4_moe_dn_combine_1_*`: **`256 → 376` CTAs** (`5`–`6` rows/CTA or `512` CTAs with `block=64`, eliminating the `188 + 68` second-wave tail!).
2. **Full `dp4a` + Fused `combine_1` MoE Coverage for `Q4_K`, `Q6_K`, `IQ4_XS`, and `Q8_0` (`kernels-cuda.coax`, `qwen4-cuda.c:6139-6560`):**
   - Add `QWEN4_GGML_Q6_K`, `QWEN4_GGML_Q5_K`, `QWEN4_GGML_IQ4_XS`, and `QWEN4_GGML_Q8_0` to `can_gu_dp4a` and `can_dn_dp4a` (eliminates `100%` of scalar FP32 `q4_moe_gu_dedup` / `q4_moe_dn_dedup` fallbacks — saving **`3.58 ms`** on `Q8_0` and **`2.64 ms`** on `UD-Q4_K_M`!).
   - Build `q4_moe_dn_combine_1_{q4k,q6k,q8_0}` and `q4_moe_gu_1_{q4k,q8_0}` (eliminates the `65`-CTA **`2.20 ms`** `q4_moe_hc_combine_norm_down_q8s` bottleneck on both `UD-Q4_K_M` and `Q8_0`!).
   - Add planar 4-row `u32x4` **`Q8_S4`** repacking for `Q8_0` dense/trunk projections (replacing unaligned 34-byte `q4_dp4a_q8_0`, cutting `2.64 ms → ~1.1 ms`).
3. **Collapse `755` Launches/Token Down to `< 160` (`OutGrWrite` / `OutGrMix` + Fused GDN + Fused Router):**
   - Fuse `q4_hc_norm_q8_512` (`81` `4`-CTA launches, `0.63 ms`) directly into the preceding `OutGrWrite` / `moe_dn_combine` epilogue (`0` standalone `hc_norm` launches!).
   - Fix & re-enable single-launch **`q4_gdn_fused_1`** (`qwen4-cuda.c:5078`) scaled to **`256–376` CTAs** (`n_vh × 8` or `12`, NOT `n_kh = 16` CTAs!) with `6`-shuffle pairwise warp reduction (`90 → 30` launches, `0.90 ms → 0.30 ms`).
   - Fix register spills in **`q4_moe_router_q8s`** and wire it (eliminating all `40` `1`-CTA `q4_moe_route_fast` launches!).
   - Merge GDN `[qkv_gate; beta_alpha]` and QSA `[q; k; v; idx_q; idx_k]` projections (`-70` launches) and fuse `q4_shexp_gu`/`dn` as 9th expert slot or concurrent `aux_stream` DAG (`-80` launches).

---

### Tier 2 — Blackwell `sm_120` Hardware Superpowers: Native `NVFP4`, PDL & `128 MB` L2 Pinning

1. **Native Blackwell `sm_120` `NVFP4` (`E2M1` + `E4M3` Block-16) & `FP8` Engine (`coax/lib/compute/mma.coax` + `psionic`):**
   - `sm_120` has dedicated hardware `cvt.rn.bf16x2.e2m1x2` / `cvt.rn.f16x2.e4m3x2` conversion instructions and **`mma.sync.aligned.kind::mxf4nvf4.block_scale` (`NVFP4`)** Tensor Cores delivering **`2×` FP8 / `4×` BF16 throughput** with **zero** software lattice-table unpacking!
   - Running `Qwen4-35B-A3B-NVFP4` directly from safetensors (`~20 GB` VRAM, `~1.8–2.1 GB` active bytes/step, near-`Q4_K_M`/`Q6_K` quality) fits in `< 22%` of the Pro 6000's `96 GB` VRAM while unlocking **`500–620 tok/s` `T=1` decode** and **`15,000–25,000+ tok/s` prefill**!
2. **Programmatic Dependent Launch (`PDL`) on `sm_90+` / `sm_120`:**
   - Emit `griddepcontrol.launch_dependents` / `griddepcontrol.wait` PTX intrinsics (`cudaLaunchAttributeProgrammaticStreamSerialization = 1`) across consecutive graph nodes so the next layer's immutable weight loads and `30 MiB` GDN state prefetch begin *before* the producer kernel's final wave drains — erasing the remaining `~0.8–1.2 ms` inter-kernel tail gap on 188 SMs!
3. **Explicit `128 MB` L2 Cache Partitioning (`cudaAccessPolicyWindow` + `evict_first`/`evict_last`):**
   - Set `cuCtxSetLimit(CU_LIMIT_PERSISTING_L2_CACHE_SIZE, 88 MiB)` on `sm_120` (`128 MB` L2) and pin:
     - `46 MB` `Q4S4` (or `NVFP4`) `dvocab` draft head (`3 TB/s` L2 hit, already empirically confirmed at `2,985 GB/s`!),
     - `30 MiB` `BF16` GDN recurrent state (read+written every token across 30 layers — keeping it in L2 removes `60 MiB/tok` of DRAM traffic completely!),
     - `Q8_0` routers (`~11 MB`).
   - Stream all trunk & MoE weights exclusively through `cu_ldg_cs_u32x4` (`L2::evict_first`) so large weight reads never thrash the persistent L2 working set.

---

### Tier 3 — Multi-Token Verify (`C(8)/C(1) <= 1.35×`) & DFlash2 Block-Diffusion Speculation (`1,150–1,600+ tok/s`)

1. **Zero-Histogram Warp-Ballot `T = 1..8` MoE Deduplication + Register-Tiled `mr4`/`mr8` Verify:**
   - Today `T=4` verify takes **`13.81 ms` vs. `8.86 ms` (`1.56×`)** because `q4_dp4a_q4s4_gr_write` (`1.89×`), `q4_shexp_gu` (`1.86×`), and MoE (`2.0×`) re-stream weights instead of tiling across `T=2..8`.
   - Implement `qwengine`-style 64-bit `__ballot_sync` in-kernel expert deduplication for `M * TOPK <= 64` (`0` histogram/scan/place launches, `1` DRAM weight load per unique active expert across all `T` tokens!) + `mr4`/`mr8` register-tiled `gr_write` and `shexp_gu`, dropping $C_{\text{verify}}(8) / C_{\text{verify}}(1)$ to **`1.30×–1.40×`**.
2. **Native Coax DFlash2 (`B = 8` Parallel 5-Layer Block-Diffusion Drafter):**
   - Single-layer serial `blk.40` MTP averaged only **`1.05–1.43`** accepted tokens/round on coding prompts (`1.14×–1.26×` net speedup).
   - Replacing serial `K`-step `blk.40` drafting with **DFlash2** (`5` dense layers, `B=8` parallel Tensor Core pass proposing `7` draft tokens in `< 0.5 ms` + dynamic `512`-token prompt/workspace vocabulary supplement + `(8, 4, 2)` N-gram lookup bypass) lifts accepted tokens/round to **`4.6–5.4`**, multiplying `500 tok/s` `T=1` into **`1,150–1,600+ tok/s`** on real Agent Q coding-agent turns!
3. **Whole-Round Dual-Bank CUDA Graph + `bg_stream` State Fold:**
   - Capture the entire verify + accept + `bg_stream` (`gdn_fold` + `ple_fold` overlapped with next-round drafting) into a single `cuGraphLaunch` (`0` host round-trips per round).

---

### Tier 4 — Prefill `3,900 → 20,000–30,000+ tok/s` (`< 150 ms` Cold 4K TTFT)

1. **Enable & Verify Chunkwise-Parallel WY-GDN (`qwen4-cuda.c:5164`):**
   - Replace hardcoded `int wy_chunks = 0;` with `wy_chunks = n_tokens >> 6;` (`chunk = 64`), using `q4_gdn_wy_prep64` + `q4_gdn_wy_apply64_mma` (after reducing `wy_prep64`'s `251`-reg pressure on `sm_120`) to cut the `146.7 ms` serial `q4_gdn_scan_warp4` by **`5–8×`**.
2. **Double-Buffered `cp.async` / TMA `64×64` Tensor Core Prefill (`q4_moe_gu_mma`, `q4_mma_bf16_q4s4`, `q4_mma_bf16_q8s`):**
   - Eliminate single-buffered software dequant stalls (`523 ms` = `54.6%` of prefill!) with 2-stage `cp.async` shared-memory pipelines and native `sm_120` `NVFP4`/`FP8` Tensor Core GEMMs (`5–8×` speedup).
3. **Fix `q4_qsa_flash_tile4` Register Pressure (`168` regs → `<= 80` regs):**
   - Refactor `q4_qsa_flash_tile4` (`159.6 ms` = `16.7%` of prefill, `7.25 ms/call`!) to fit `>= 2–3` CTAs/SM on `sm_120` with warp-specialized KV staging and Hadamard Tensor Core QSA.

---

## 7. Verification Gate for Every Tier

Every optimization phase targeting `sm_120` (RTX PRO 6000 / RTX 5090) must pass before merging:
1. `psionic-qwen4-cli --test-quant-kernels` (`20/20` GGML formats `PASS`)
2. `psionic-qwen4-cli --mtp-parity-test` (`exact_match=PASS` across `K = 1..4` on `kv_q8` and `kv_bf16`)
3. Zero unintended local-memory spills in `nvcc -Xptxas=-v -arch=sm_120`
4. `psionic-qwen4-cli --bench-suite` + live multi-turn `psionic-qwen4-serve` coding-agent HTTP benchmark (Cold Turn 1, Warm Snapshot-B Turn 2–3, Sustained 512-tok Codegen, `6K`/`24K` Cold & Warm) with `PC_PASS_PROF=1` confirming bandwidth utilization (`> 65%` sustained DRAM BW at `T=1`) and SM occupancy (`>= 188` CTAs on hot kernels).
