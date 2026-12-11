# Psionic Confidential H100 (`TDX + CC ON`) Concurrency & Throughput Benchmark

**Date:** `2026-12-10`  
**Node:** `oa-conf-h100-us-1` (`us-central1-a`, GCP `a3-highgpu-1g`, 7-day non-preemptible `FLEX_START`, `~$5.23/hr`)  
**Silicon & TEE:** 26 vCPUs, 234 GiB RAM, **Intel TDX** (`/dev/tdx_guest`, 8,000-byte DCAP Quote v4) + **1× NVIDIA H100 SXM5 80 GB HBM3** (`580.196.07` Secure-Boot signed open driver, `CC status: ON`, `CC Environment: PRODUCTION`, `ready`)  
**Engine & Model:** Zero-Python `psionic-qwen4-serve` (`OpenAgentsInc/psionic@27a9f57`, Coax `0.53.0`, CUDA `12.8.93`, prebuilt `sm_90`-only `qwen4-kernels-cuda.ptxb`), `Qwen4-35B-A3B-Q4_K_M` (3 shards, `ggml-org`) + `mtp-Qwen4-35B-A3B-Q4_0.gguf` (`--draft-k 2`), `--ctx-size 32768`, **`--zdr`** (GPU KV/activation zeroing), bound strictly to `127.0.0.1:8093`  
**Companion Runbook:** [confidential-h100-tdx-psionic-runbook.md](../googlecloud/confidential-h100-tdx-psionic-runbook.md) · [06 · Zero Data Retention (ZDR)](../encryption/06-zero-data-retention-zdr.md)

---

## 1. Executive Summary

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

## 6. Reproducing This Benchmark

On any Confidential GPU node bootstrapped via [`scripts/gcp-confidential-gpu/bootstrap.sh`](../../scripts/gcp-confidential-gpu/bootstrap.sh):

```bash
# Verify node health & basic 3-turn streaming first:
scripts/gcp-confidential-gpu/verify.sh --name oa-conf-h100-us-1 --zone us-central1-a

# Inspect active slot configuration & VRAM:
gcloud compute ssh oa-conf-h100-us-1 --zone=us-central1-a --project=openagentsgemini \
  --command='curl -fsS http://127.0.0.1:8093/health && echo "" && nvidia-smi --query-gpu=memory.used,memory.total,utilization.gpu,power.draw --format=csv'
```
