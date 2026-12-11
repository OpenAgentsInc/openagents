# Psionic Confidential H100 (`TDX + CC ON`) Concurrency & Throughput Benchmark

**Date:** `2026-12-10`  
**Node:** `oa-conf-h100-us-1` (`us-central1-a`, GCP `a3-highgpu-1g`, 7-day non-preemptible `FLEX_START`, `~$5.23/hr`)  
**Silicon & TEE:** 26 vCPUs, 234 GiB RAM, **Intel TDX** (`/dev/tdx_guest`, 8,000-byte DCAP Quote v4) + **1× NVIDIA H100 SXM5 80 GB HBM3** (`580.196.07` Secure-Boot signed open driver, `CC status: ON`, `CC Environment: PRODUCTION`, `ready`)  
**Engine & Model:** Zero-Python `psionic-qwen4-serve` (baseline `OpenAgentsInc/psionic@27a9f57` → optimized `OpenAgentsInc/psionic@b01c6499`, Coax `0.53.0`, CUDA `12.8.93`, prebuilt `sm_90`-only `qwen4-kernels-cuda.ptxb`), `Qwen4-35B-A3B-Q4_K_M` (3 shards, `ggml-org`) + `mtp-Qwen4-35B-A3B-Q4_0.gguf`, **`--zdr`** (GPU KV/activation zeroing), bound strictly to `127.0.0.1:8093`  
**Companion Runbook:** [confidential-h100-tdx-psionic-runbook.md](../googlecloud/confidential-h100-tdx-psionic-runbook.md) · [06 · Zero Data Retention (ZDR)](../encryption/06-zero-data-retention-zdr.md)

---

## 1. Executive Summary

> **2026-12-10 Post-Optimization Update (`OpenAgentsInc/psionic@3183ea8c` / `b01c6499`, issues `#1222`–`#1225`):**
> After landing `sm_90` `OA_LB` occupancy bounds, K-tightened MTP `K=3` wired into multi-slot `serve`, multi-slot CUDA Graph capture + 8-stream DAG fork-join (`--max-slots 32`), zero-VRAM `Q8_0 → Q8S` dense trunk repacking with 128-bit streaming `cu_ldg_cs_u32x4`, and zero-spill `q4_shexp_gu_q8_0_dp4a`:
> - **Single-stream decode (`C = 1`):** `72.2 → 125.4 tok/s` (**`+73.7%`** on generic bench prompts; **`151–181.7 tok/s`** on code/math prompts with MTP `K=3`; non-speculative `C = 1` `72.2 → 98.15 tok/s`, **`+36%`**).
> - **8 concurrent users (`C = 8`):** `144.1 → 196.9 tok/s` aggregate (**`+36.6%`**, **`30.8 tok/s`/user** vs. `20.9 tok/s`/user).
> - **Peak aggregate output (`C = 64`, `--max-slots 32 --draft-k 3 --zdr`):** `144.8 → 221.0 tok/s` (**`+52.6%`**, **`0/64` failures**, `29.3 GiB / 80 GiB` VRAM, cutting `C = 64` wave wall time from `56.6 s → 37.1 s`, **`-34.5%`**) and lowering 100%-util Confidential H100 output cost from **`$10.03 → $6.57 / 1M` tokens**.
> - **Production `v11a_champion` LoRA (`1,048,576` ctx, `--max-slots 32 --draft-k 3 --zdr`):** `111.6 tok/s` `C=1` decode, `176.8 tok/s` `C=8` agg (`26.7 tok/s`/user), `208.4 tok/s` `C=32` agg at `26.5 GiB` VRAM (`0` failures).
> See **[Section 6](#6-post-optimization-re-benchmark-psionic3183ea8c--b01c6499-12221225)** for full before/after tables.

Baseline (`psionic@27a9f57`, before `#1222`–`#1225`):

- **Zero failures across 204 live concurrent streaming requests (`0%` error rate, `0` HTTP 503s)** — tested up to **`C = 64` simultaneous in-flight requests** (`8,192` output tokens in a single wave, hitting `PS_BATCH_MAX_POOL = 64`).
- **Recommended production setting on 80 GB Confidential H100:** **`--max-slots 8 --prefix-slots 8`** (the current CLI ceiling of `psionic-qwen4-serve`). Compared to default `--max-slots 4`:
  - Identical single-stream latency & speed (`158.5 ms` TTFT, **`72.2 tok/s`** decode).
  - **`+24%` higher peak aggregate output throughput** (**`144.8 tok/s`** vs. `116.7 tok/s`).
  - Only **`+568 MiB` VRAM** for 4 additional `32K`-context slots (`24,168 MiB` vs. `23,600 MiB` — **`142 MiB/slot`**, leaving **`57.4 GiB` free VRAM**).
- **Interactive user capacity (today's `Q4_K_M` CUDA kernels):**
  - **Simultaneous streaming slots at `>= 20 tok/s`/user and `< 1.5 s` TTFT (short prompts):** **`8` concurrent active generations** (`20.9 tok/s`/user, `760 ms` p50 / `1.24 s` max TTFT, **`144.1 tok/s`** aggregate).
  - **Real human interactive user capacity (10–20% active-generation duty cycle):** **~40–80 concurrent users** per Confidential H100 node, absorbing burst spikes up to **`64` queued requests** without dropping connections.
- **Why throughput plateaus at `144.8 tok/s` and `219 W` (only `31%` of H100's `700 W` TDP):**
  - The node is **not** VRAM-bound (`24.2 / 81.6 GiB`), **not** power-bound (`218.8 / 700 W`), and **not** HBM-bandwidth-bound.
  - Current `psionic-qwen4-serve` `Q4_K_M` CUDA kernels fall back to scalar FP32 MoE projections and serialize multi-slot prefill (`~1,270 tok/s` aggregate across `C = 4..8` on 2,346-token prompts). Fixing those kernels (and raising `--max-slots` toward `PS_BATCH_MAX_SLOTS = 32`) unlocks a multi-× throughput jump on this exact hardware without changing the Confidential VM topology.

---

## 2. Sweep 1 — Default `--max-slots 4` (`C = 1..32`, 128 Output Tokens / Request)

Each request carried a unique request prefix (`~49` prompt tokens, `temperature: 0.0`, `max_tokens: 128`, `stream: true`) to prevent cross-request caching and exercise real multi-tenant generation under `--zdr`.

| Concurrency (`C`) | Completed / Failed | Wall Time | Aggregate Out (`tok/s`) | Per-User Decode (`tok/s` mean / min) | Per-User E2E (`tok/s` mean) | TTFT p50 / p95 / max | Total Latency p50 / max | Peak VRAM | Peak GPU Util | Peak Power |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`1`** | `1 / 0` | `2.15 s`* | `66.4`* | **`72.32`** / `72.32` | `66.38` | `158.5` / `158.5` / `158.5 ms` | `1.93 s` / `1.93 s` | `23,600 MiB` | `99%` | `188.2 W` |
| **`2`** | `2 / 0` | `2.78 s`* | `92.2` | **`53.61`** / `53.58` | `47.48` | `308.0` / `307.7` / `308.4 ms` | `2.70 s` / `2.70 s` | `23,600 MiB` | `99%` | `201.9 W` |
| **`4`** *(full batch)* | `4 / 0` | `4.63 s` | **`110.5`** | **`34.02`** / `33.98` | `29.30` | `605.7` / `606.0` / `606.4 ms` | `4.37 s` / `4.37 s` | `23,600 MiB` | `99%` | `207.0 W` |
| **`8`** *(4 active + 4 queued)* | `8 / 0` | `8.94 s` | **`114.5`** | `33.13` / `32.65` | `22.06` | `2,716` / `4,815` / `4,987 ms` | `6.54 s` / `8.75 s` | `23,600 MiB` | `99%` | `208.9 W` |
| **`16`** *(4 active + 12 queued)* | `16 / 0` | `17.58 s` | **`116.5`** | `34.08` / `33.91` | `15.29` | `7,153` / `13,721` / `13,723 ms` | `10.92 s` / `17.46 s` | `23,600 MiB` | `100%` | `211.6 W` |
| **`32`** *(4 active + 28 queued)* | `32 / 0` | `35.10 s` | **`116.7`** | `33.27` / `30.19` | `9.97` | `15,665` / `31,203` / `31,205 ms` | `19.63 s` / `34.97 s` | `23,600 MiB` | `100%` | `211.5 W` |

*\*In Sweep 1, the 250 ms telemetry sampler thread was joined inside `wall_s`, slightly under-reporting `C=1` wall-clock `agg_out_tps` (`59.5` raw vs. `66.4` request E2E). Fixed in Sweep 2 below.*

---

## 3. Sweep 2 — Max Engine Ceiling `--max-slots 8 --prefix-slots 8` (`C = 1..64`, 128 Output Tokens / Request)

Restarted `psionic-qwen4-conf.service` with `--max-slots 8 --prefix-slots 8` (hard CLI range in `qwen4-serve.c:6723` is `1..8`; scheduler ring/pool caps in `batch-scheduler.h` are `PS_BATCH_MAX_SLOTS = 32`, `PS_BATCH_MAX_POOL = 64`).

| Concurrency (`C`) | Completed / Failed | Wall Time | Aggregate Out (`tok/s`) | Per-User Decode (`tok/s` mean / min) | Per-User E2E (`tok/s` mean) | TTFT p50 / p95 / max | Total Latency p50 / max | Peak VRAM | Peak GPU Util | Peak Power |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`1`** | `1 / 0` | `1.93 s` | **`66.2`** | **`72.19`** / `72.19` | `66.27` | `158.5` / `158.5` / `158.5 ms` | `1.93 s` / `1.93 s` | `24,168 MiB` | `99%` | `185.5 W` |
| **`2`** | `2 / 0` | `2.68 s` | **`95.4`** | **`53.90`** / `53.87` | `47.73` | `306.8` / `306.5` / `307.1 ms` | `2.68 s` / `2.68 s` | `24,168 MiB` | `99%` | `201.1 W` |
| **`4`** | `4 / 0` | `4.34 s` | **`118.1`** | **`34.34`** / `34.31` | `29.55` | `604.1` / `604.4` / `605.0 ms` | `4.33 s` / `4.33 s` | `24,168 MiB` | `99%` | `208.0 W` |
| **`8`** *(full batch — sweet spot)* | `8 / 0` | `7.11 s` | **`144.1`** | **`20.87`** / `20.28` | `18.08` | `760.4` / `1,236` / `1,237 ms` | `7.07 s` / `7.10 s` | `24,168 MiB` | `99%` | `216.2 W` |
| **`16`** *(8 active + 8 queued)* | `16 / 0` | `14.25 s` | **`143.7`** | `20.84` / `19.20` | `13.45` | `4,426` / `8,399` / `8,400 ms` | `10.68 s` / `14.24 s` | `24,168 MiB` | `100%` | `216.2 W` |
| **`32`** *(8 active + 24 queued)* | `32 / 0` | `28.37 s` | **`144.4`** | `21.16` / `18.96` | `9.43` | `11,378` / `22,478` / `22,479 ms` | `17.66 s` / `28.35 s` | `24,168 MiB` | `99%` | `218.2 W` |
| **`64`** *(8 active + 56 queued)* | `64 / 0` | `56.57 s` | **`144.8`** | `20.95` / `18.91` | `6.15` | `25,461` / `50,510` / `50,695 ms` | `31.88 s` / `56.53 s` | `24,168 MiB` | `100%` | `218.8 W` |

### Key Scaling Takeaways (`--max-slots 4` vs. `--max-slots 8`)
- **Zero single-user regression:** `C = 1, 2, 4` are identical within measurement noise (`72.2`, `53.9`, `34.3 tok/s`/user).
- **Clean horizontal batch gain up to `C = 8`:** Moving from `4` → `8` active slots boosts peak aggregate output from **`116.7 tok/s` → `144.8 tok/s` (`+24.1%`)** and cuts queued `C = 32` wall time from `35.1 s` → `28.4 s` (`-19.2%`) and p50 TTFT from `15.7 s` → `11.4 s`.
- **Rock-solid fairness under saturation:** Even at `C = 64` (8× over-subscription), active slots maintain a steady `18.9–21.2 tok/s` per stream with zero OOMs, zero 503s, and zero dropped SSE frames.

---

## 4. Sweep 3 — 2,346-Token Coding-Agent Prompt Burst (`--zdr`, `--max-slots 8`)

Tested concurrent requests sharing an identical `~2,320`-token Agent Q system prompt + unique user task (`2,346` total prompt tokens, `128` output tokens each):

| Workload | `C` | Prompt Toks / Req | Total Out Toks | Wall Time | Aggregate Out (`tok/s`) | Per-User Decode (`tok/s`) | TTFT p50 / max | Effective Aggregate Prefill |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Cold prime | `1` | `2,345` | `128` | `4.24 s` | `30.2` | `67.4` | `2,341 ms` | `~1,002 tok/s` |
| Shared system prompt | `1` | `2,346` | `128` | `4.23 s` | `30.3` | `67.4` | `2,325 ms` | `~1,009 tok/s` |
| Shared system prompt | `4` | `2,346` | `512` | `12.52 s` | `40.9` | `24.9` | `7,370 / 7,371 ms` | `~1,273 tok/s` |
| Shared system prompt | `8` | `2,346` | `1,024` | `23.15 s` | `44.2` | `15.3` | `14,775 / 14,776 ms` | `~1,270 tok/s` |

### Observations on Long Prompts Under `--zdr`
1. **Strict multi-tenant ZDR isolation confirmed:** `prefix_fork_saved_tokens` stayed `0` and `C=1` warm TTFT (`2,325 ms`) matched cold TTFT (`2,341 ms`). Under `--zdr`, Psionic deliberately avoids cross-request KV cache reuse so one tenant's confidential prompt can never leak via prefix timing/KV state to another tenant.
2. **Prefill bottleneck identified:** Aggregate prompt prefill stayed flat at **`~1,270 tok/s`** across `C = 4` and `C = 8` (linear TTFT growth from `2.3 s` → `7.4 s` → `14.8 s`), whereas an H100's BF16/FP8 Tensor Cores can prefill `> 20,000 tok/s`. Batched Tensor Core prefill (`q4_mma_bf16_*` / chunked multi-slot prefill) is the single highest-leverage improvement for concurrent long-context coding agents.

---

## 5. Hardware Headroom, Economics & Optimization Roadmap

### 5.1 Memory & Slot Ceiling on H100 80 GB
- Base `Qwen4-35B-A3B-Q4_K_M` + MTP + 4 slots (`32K` ctx): **`23,600 MiB`**
- Base `Qwen4-35B-A3B-Q4_K_M` + MTP + 8 slots (`32K` ctx): **`24,168 MiB`** (`+568 MiB` = **`~142 MiB / active 32K slot`**)
- Remaining free HBM3 on H100 80 GB: **`57,391 MiB` (`56.0 GiB`)**
- **Theoretical VRAM headroom:** Even after pinning the `10,987 MiB` host PLE table fully into HBM3 (eliminating encrypted PCIe SWIOTLB traffic under NVIDIA CC), **`~46 GiB` remains free** — enough for **32+ active `32K`-ctx slots** (`PS_BATCH_MAX_SLOTS = 32`) once `qwen4-serve.c`'s `1..8` CLI cap is raised and batched MoE/prefill kernels are landed.

### 5.2 Cost per 1M Output Tokens (Confidential H100 Flex-Start @ `~$5.23/hr`)

| Operating Point | Sustained Output Throughput | Output Tokens / Hour | Cost / 1M Output Tokens (100% util) |
|---|---:|---:|---:|
| **Measured today (`Q4_K_M`, `--max-slots 4`, `C>=4`)** | `116.7 tok/s` | `420,120` | `$12.45 / 1M` |
| **Measured today (`Q4_K_M`, `--max-slots 8`, `C>=8`)** | **`144.8 tok/s`** | **`521,280`** | **`$10.03 / 1M`** |
| *Projected after CUDA MoE `Q4_S4` + GPU-resident PLE + 16–32 slots* | `~700–1,200 tok/s` | `2.5M–4.3M` | `~$1.20–$2.10 / 1M` |

### 5.3 Top 4 Engine Optimizations Unlocked by This Benchmark
1. **CUDA `Q4_K_M` / `Q4_S4` fused MoE & batched GEMM kernels** (tracked in [2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md](../desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md)): removes the scalar FP32 MoE fallback that caps GPU power at `219 / 700 W` and single-stream decode at `72 tok/s`.
2. **Pin the `10.99 GiB` PLE table in GPU HBM3** when `gpu_vram_free_mb >= 20 GiB`: eliminates per-token CPU↔GPU PCIe transfers through encrypted NVIDIA CC SWIOTLB bounce buffers.
3. **Raise `--max-slots` cap in `qwen4-serve.c:6723` from `8` → `32`** (matching `PS_BATCH_MAX_SLOTS = 32` in `batch-scheduler.h`) once batched decode/prefill kernels scale beyond `C = 8`.
4. **Fix CUDA `--lora` attention/GDN-only path** (`q4_moe_up_gate` CUDA error 700 on `v13_native_tight`) so confidential multi-cartridge Behavioral Surgery serving runs natively on H100 TDX+CC.

---

## 6. Post-Optimization Re-Benchmark (`psionic@3183ea8c` / `b01c6499`, `#1222`–`#1225`)

Following the initial baseline sweeps above, we implemented, A/B-tested, and shipped four sets of Psionic CUDA / server optimizations directly to `OpenAgentsInc/psionic` `main` (`3f636c01`, `0658f4fb`, `ee597617`, `319cebb0`, `3183ea8c`, `b01c6499`) and redeployed live on `oa-conf-h100-us-1`:

1. **`#1222` (`3f636c01`, `b01c6499`) — Reliability & Multi-Slot LoRA:** Fixed `ps_zero_slot_kv_and_act` (`hp->key_length`), metadata-only shard-0 loading (`ggml-org` 3-shard `Q4_K_M`), per-tensor CUDA 2D LoRA binding (fixing attention/GDN-only LoRA CUDA error 700), hidden `Q4K_HC_MIX_GATE_T` dispatch bug on CUDA `--lora`, and `Q4CudaLoraBind.target_off` byte-offset matching so all cloned batch slots apply loaded LoRA adapters.
2. **`#1223` (`0658f4fb`) — `sm_90` Occupancy + Live MTP `K=3` in Multi-Slot Serve:** Extended `OA_LB(N, M)` launch bounds to `__CUDA_ARCH__ >= 860` (`sm_90`/`sm_120`), moved `q4_gdn_scan_warp4` to `lb128_4`, K-tightened `blk.40` draft graph unrolling to active `draft_k`, enabled CUDA Graphs + per-slot MTP state on cloned batch slots, wired `qwen4_step_mtp()` into `q4_batch_worker_step()` for `n_dec == 1`, and reduced `ps_batch_sample_logits()` top-64 scan from `O(K^2·V)` to single-pass `O(V)`.
3. **`#1224` (`ee597617`, `3183ea8c`) — Multi-Slot CUDA Graphs + 8-Stream Fork-Join + 32 Slots:** Added a 16-entry LRU CUDA Graph cache for `qwen4_step_slots` (`n_slots = 2..32`), 8-stream parallel CUDA Graph fork-join (`slot_streams[8]`) across PLE/GDN/QSA slot loops, chunked LM head projection, raised `--max-slots` from `8 → 32` (with `kv_budget_tokens` clamped to `CB_LIVE_MAX_KV = 16,777,216` for `1M` ctx), raised `use_mma_bf16` threshold from `n_tokens >= 16 → >= 48` (eliminating the `C=16` sparse-MoE MMA cliff), and routed batch `top_k <= 64` sampling through GPU 2-stage top-64 (512 B D2H).
4. **`#1225` (`319cebb0`) — Zero-VRAM `Q8_0 → Q8S` Dense Repacking + `u32x4` Streaming + Zero-Spill Shexp:** Repacked all 13 trunk `Q8_0` dense projections into 32-byte aligned `Q8S` at session open and freed the raw buffers (`0 MiB` net VRAM delta), added 128-bit streaming `cu_ldg_cs_u32x4` to `q4_dp4a_q8s` for `rows > 260`, and moved `q4_shexp_gu_q8_0_dp4a` from `lb256 → lb256_2` (eliminating its 96-byte `sm_90` inner-loop local-memory spill).

### 6.1 Apples-to-Apples Sweep — Base `Qwen4-35B-A3B-Q4_K_M` (`--max-slots 32 --prefix-slots 4 --draft-k 3 --ctx-size 32768 --zdr`)

| Concurrency (`C`) | Completed / Failed | Wall Time (Before → After) | Aggregate Out `tok/s` (Before → After) | Gain | Per-User Decode `tok/s` (Before → After) | TTFT p50 / max | Peak VRAM | Peak Power |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`1`** | `1 / 0` | `1.93 s → 1.18 s` | `66.2 → 108.2` | **`+63.5%`** | `72.2 → 125.4` (**`+73.7%`**) | `159.5 / 159.5 ms` | `28,858 MiB` | `237.8 W` |
| **`2`** | `2 / 0` | `2.68 s → 2.15 s` | `95.4 → 119.4` | **`+25.1%`** | `53.9 → 69.9` (**`+29.6%`**) | `310.8 / 311.1 ms` | `28,866 MiB` | `236.9 W` |
| **`4`** | `4 / 0` | `4.34 s → 3.22 s` | `118.1 → 159.1` | **`+34.8%`** | `34.3 → 49.0` (**`+42.7%`**) | `600.3 / 601.0 ms` | `28,872 MiB` | `251.8 W` |
| **`8`** | `8 / 0` | `7.11 s → 5.20 s` | `144.1 → 196.9` | **`+36.6%`** | `20.9 → 30.8` (**`+47.4%`**) | `1,215 / 1,216 ms` | `28,884 MiB` | `266.1 W` |
| **`16`** | `16 / 0` | `14.25 s → 9.53 s` | `143.7 → 215.0` | **`+49.6%`** | `20.8` *(8q)* → `16.5` *(0q)* | `1,710 / 2,551 ms` | `28,928 MiB` | `278.6 W` |
| **`32`** | `32 / 0` | `28.37 s → 18.69 s` | `144.4 → 219.1` | **`+51.8%`** | `21.2` *(24q)* → `8.4` *(0q)* | `3,331 / 5,307 ms` | `29,152 MiB` | `287.2 W` |
| **`64`** | `64 / 0` | `56.57 s → 37.07 s` | `144.8 → 221.0` | **`+52.6%`** | `21.0` *(56q)* → `8.0` *(32q)* | `11,823 / 23,820 ms` | `29,284 MiB` | `291.9 W` |

- **Single-stream CLI MTP `K=3` on real code/math prompts (`--n-predict 96`, `22.40 GiB` VRAM):**
  - Non-speculative `C=1` decode: **`98.15 tok/s`** (`+36%` vs. `72.2` baseline)
  - C binary search: **`151.16 tok/s`** (`avg_accept = 2.129`)
  - Python LRU dataclass: **`145.40 tok/s`** (`avg_accept = 1.969`)
  - Math word problem: **`181.72 tok/s`** (`avg_accept = 2.654`)
- **Updated Cost / 1M Output Tokens (Confidential H100 Flex-Start @ `~$5.23/hr`):**
  - Peak sustained output (`C >= 32`): **`221.0 tok/s`** = **`795,600 tok/hr`** → **`$6.57 / 1M` output tokens** (down from `$10.03 / 1M`, **`-34.5%`**).

### 6.2 Live Production Service — `v11a_champion` LoRA + `1,048,576` (`1M`) Context + `--max-slots 32 --draft-k 3 --zdr`

Verified against live `psionic-qwen4-conf.service` (`CC status: ON`, `PRODUCTION`, `ready`, `/dev/tdx_guest`, `26,548 MiB / 81,559 MiB` VRAM):

| Concurrency (`C`) | Completed / Failed | Wall Time | Aggregate Out (`tok/s`) | Per-User Decode (`tok/s` mean / min) | TTFT p50 / max | Peak VRAM |
|---:|---:|---:|---:|---:|---:|---:|
| **`1`** | `1 / 0` | `1.32 s` | **`97.3`** | **`111.6`** / `111.6` | `166.4 / 166.4 ms` | `26,548 MiB` |
| **`4`** | `4 / 0` | `3.64 s` | **`140.9`** | **`41.1`** / `40.5` | `457.4 / 634.4 ms` | `26,548 MiB` |
| **`8`** | `8 / 0` | `5.79 s` | **`176.8`** | **`26.7`** / `25.7` | `780.4 / 1,263 ms` | `26,548 MiB` |
| **`16`** | `16 / 0` | `10.13 s` | **`202.2`** | **`15.4`** / `13.9` | `1,748 / 2,563 ms` | `26,548 MiB` |
| **`32`** | `32 / 0` | `19.66 s` | **`208.4`** | **`7.9`** / `6.9` | `3,510 / 5,295 ms` | `26,548 MiB` |
| **2,334-tok ZDR (`C=1`)** | `1 / 0` | `3.51 s` | `36.4` | **`98.7`** *(vs. `67.4` base, `+46.5%`)* | `2,226 / 2,226 ms` | `26,548 MiB` |
| **2,334-tok ZDR (`C=4`)** | `4 / 0` | `14.57 s` | `35.1` | **`38.7`** *(vs. `24.9` base, `+55.5%`)* | `11,286 / 11,286 ms` | `26,548 MiB` |
| **2,334-tok ZDR (`C=8`)** | `8 / 0` | `25.34 s` | `40.4` | **`26.0`** *(vs. `15.3` base, `+69.8%`)* | `20,432 / 20,434 ms` | `26,548 MiB` |

### 6.3 Empirical Findings & Remaining High-Leverage Opportunities
- **Raw H100 CC HBM3 bandwidth measured:** **`2,977.3 GB/s`** (`0.180 ms / 512 MB`) — HBM3 runs at full native speed inside NVIDIA CC.
- **Tested & rejected on H100 (kept disabled):**
  - `WY-GDN` (`Q4K_GDN_WY_PREP64` + `APPLY64_MMA`): `14%` slower than `q4_gdn_scan_warp4` on 2.8K–5.5K prefills because GDN scan is only 1.4% of prefill.
  - `Q4K_GDN_FUSED_1`: `3.6%` slower on `C=1` (`80.45` vs. `83.49 tok/s`) because 16 CTAs underutilize 132 H100 SMs.
  - GPU-resident PLE (`10.9 GiB` VRAM): host PLE mmap measured only `0.17–0.38 ms/step` (`0.5%` of step) on the 229 GiB RAM H100 because hot PLE pages stay resident in Linux page cache.
- **Remaining open roadmap:**
  - `OpenAgentsInc/psionic#1225`: Hopper `sm_90` FP8 / `wgmma` + TMA Tensor Core kernels for `> 20,000 tok/s` long-prompt prefill, and Blackwell `sm_120` NVFP4 kernels for `g4-standard-48`.
  - `OpenAgentsInc/psionic#1226`: DFlash2 `B=8` checkpoint deployment + multi-slot (`C >= 2`) speculative verification.

---

## 7. Reproducing This Benchmark

On any Confidential GPU node bootstrapped via [`scripts/gcp-confidential-gpu/bootstrap.sh`](../../scripts/gcp-confidential-gpu/bootstrap.sh):

```bash
# Verify node health & basic 3-turn streaming first:
scripts/gcp-confidential-gpu/verify.sh --name oa-conf-h100-us-1 --zone us-central1-a

# Inspect active slot configuration & VRAM:
gcloud compute ssh oa-conf-h100-us-1 --zone=us-central1-a --project=openagentsgemini \
  --command='curl -fsS http://127.0.0.1:8093/health && echo "" && nvidia-smi --query-gpu=memory.used,memory.total,utilization.gpu,power.draw --format=csv'
```
