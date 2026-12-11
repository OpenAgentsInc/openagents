# Psionic Multi-Region TPU Fleet: Dual-Mode Inference & Spare-Capacity Training Spec

**Date:** 2026-12-11  
**Status:** Production Fleet Rollout — **M1 + M2 + M4 LIVE & VERIFIED** (`oa-serve-us` `$1.639 / $1.856 per 1M` + `oa-serve-asia` `$2.223 / $3.302 per 1M` serving `v14_c5_gdn_svd32_L11_24` + `< 35s` M2 Chaos Flip + M4 Cloud Run `oa-rsi-capacity-hunter-bhqhn`)  
**Project:** `openagentsgemini` (`157437760789`)  
**Related:**  
- [`docs/research/2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md`](./2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md)  
- [`docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md`](./2026-12-09-psionic-vs-spellbreaker-qwen4.md)  
- [`docs/googlecloud/2026-12-10-rsi-capacity-hunter.md`](../googlecloud/2026-12-10-rsi-capacity-hunter.md) (`88b836d572`)

---

## 1. Objective & Core Policy

When we hold persistent, non-preemptible Cloud TPU slices across regions, **idle silicon is wasted money** (`$37.25/hr` = `$894/day` across our current two-slice fleet). At the same time, most near-term user inference traffic originates in the **United States**, where low TTFT and zero dropped requests are non-negotiable.

This specification defines a **dual-mode fleet scheduler** that maximizes **effective silicon utilization (`>= 92%`)** across live TPUs without degrading US inference SLOs:

1. **America (`oa-serve-us`) serves user inference first.** All normal US inference traffic routes directly to America for lowest RTT and predictable TTFT.
2. **Asia (`oa-serve-asia`) runs non-inference workloads (training, surgical LoRA compilation, evals, RSI loops) by default** — turning its `$25.92/hr` on-demand spend into 24/7 research and marketplace cartridge output instead of sitting idle.
3. **Asia flips to overflow inference (`SERVE_SPILLOVER`) automatically only when US inference demand overwhelms America** (or if America fails health checks), then drains and resumes training from its exact step checkpoint once US demand subsides.
4. **America itself backfills spare/overnight capacity into training (`TRAIN_BACKFILL`) whenever US inference is genuinely idle**, with sub-35-second warm flip-back (and zero dropped requests via brief spillover/edge absorption during wake).

---

## 2. Live Fleet Topology & Hardware Roles (Verified 2026-12-10)

| Node | Region / Zone | Accelerator | HBM & Host Spec | Rate (`$/hr`) | Default Role | Overflow / Backfill Role |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| **`oa-serve-us`** | `us-south1-a` (Dallas) | **`v5litepod-8`** (On-Demand) | `128 GiB` HBM (`16 GiB`/chip) · 224 vCPU · `377 GiB` RAM · `952 MiB/s` GCS | `$11.33/hr` | **`SERVE_PRIMARY`** (all normal US inference) | **`TRAIN_BACKFILL`** only during verified idle windows (`>= 15m` zero reqs, while Asia/fallback covers `req#1` wake) |
| **`oa-serve-asia`** | `asia-northeast1-b` (Tokyo) | **`v6e-8`** (On-Demand) | `256 GiB` HBM (`31.25 GiB`/chip) · 180 vCPU · `1.4 TiB` RAM · `248 MiB/s` GCS | `$25.92/hr` | **`TRAIN_PRIMARY`** (surgical LoRA, behavioral cartridges, evals, RSI — **`7.76 s/step`**!) | **`SERVE_SPILLOVER`** when US saturates or fails health check (`< 35s` mode flip!) |
| *Future US/EU Flex-Start Expansion* | `us-central1-a` (`v6e-8`), `us-east5-a` (`v5p-8`), `us-central1-c` (`tpu7x-1t/4t`) | Hunted via unified `oa-rsi-capacity-hunter-15m` | `192–768 GiB` HBM | Flex-Start | Burst `TRAIN_PRIMARY` (long-context `seq_len=1024+` & multi-cartridge runs) | Optional `SERVE_SPILLOVER` pool during launch spikes |

### Why This Assignment Matches Hardware Physics
- **`v6e-8` (`oa-serve-asia`, `256 GiB` HBM, `7.76 s/step`)** is **40% faster at full-40-layer training** than `v5litepod-8` (`10.87 s/step`) and has **2× the HBM/chip** (`31.25 GiB` vs `15.75 GiB`) for activations, gradient accumulators, and `seq_len=512..1024` runs — making Tokyo the ideal **default training workhorse** and **high-capacity spillover server**.
- **`v5litepod-8` (`oa-serve-us`, `128 GiB` HBM, `$11.33/hr`, Dallas)** sits right in the middle of the US (`~25–45 ms` RTT coast-to-coast), costs **56% less per hour** to hold dedicated to low-latency serving, and streams model shards/LoRA cartridges from `gs://openagentsgemini-psionic-ergo-us` at **`952 MiB/s`**.

### How Dual-Mode TPUs Pair With Confidential GPUs (`oa-fleet-router` Division of Labor)
- **Confidential GPUs (`oa-conf-h100-us-1` `1× H100 80 GB` TDX+CC, `g4-standard-48` `1× RTX PRO 6000 96 GB` SEV+CC) Own `--zdr` TEE & `> 32K–1M` Context:** Cloud TPUs use static XLA shape buckets and do not offer hardware memory encryption / TEE attestation. All `--zdr` / private enterprise sessions and `> 32K–1M`-token single-stream contexts route exclusively to Confidential GPUs (`1M` hybrid `GDN`/`QSA` KV fits on a single unsharded `80–96 GB` GPU via `Q4_K_M`/`FP8` weights).
- **Cloud TPUs Own Standard Inference (`$1.64–$2.22 / 1M`), High-Batch Swarms/Evals (`B=64..128`), & `BF16` `SERVE <-> TRAIN`:** Serving non-TEE traffic on `oa-serve-us` (`6.55 TB/s` HBM BW, `1,920 tok/s` steady) and `oa-serve-asia` (`13.1 TB/s` HBM BW, `3,239 tok/s` steady) protects scarce Confidential GPU capacity, avoids single-vendor GPU `ZONE_RESOURCE_POOL_EXHAUSTED` bottlenecks, and keeps `GDN`/`QSA`/router layers in exact unquantized `BF16`.
- **Why `35B` `BF16` Gradient Training Lives on `v6e-8` (While Idle Single-GPU Nodes Run Rollouts):** Unquantized `Qwen4-35B-A3B` `BF16` trunk weights occupy `~70 GB`, leaving only `~10 GB` on an `80 GB` H100 (`0.99 PFLOPS` `BF16` -> `~60 s/step`, vs. `~$88/hr` for `8×H100` NVSwitch) and muddying `--zdr` enclave isolation if R&D datasets/checkpoints are mounted. On `v6e-8` (`256 GiB` HBM, `7.34 PFLOPS` `BF16` @ `$25.92/hr`), sharded `BF16` weights + AdamW + `80` FP64 null-space projectors take `11.09 / 31.25 GiB/chip` (`7.76 s/step`). Meanwhile, idle single-GPU inference nodes contribute **zero-flip forward-only RL/Agent-Q rollouts** directly in inference mode, feeding trajectories to `v6e-8` for `BF16` gradient updates.

---

## 3. Why Sub-35-Second Mode Switching Works Uniquely Well on Zero-Python Psionic

Conventional Python/PyTorch/vLLM stacks require `5–15 minutes` to tear down a training job, re-initialize XLA/JAX, re-download weights, and warm up serving graphs — too slow for reactive spillover. **Zero-Python Psionic (`Coax -> StableHLO -> libtpu.so`) eliminates 95% of that latency by design:**

| Mode-Flip Phase (`TRAIN -> SERVE` or `SERVE -> TRAIN`) | Measured Time (2026-12-11 Live Chaos Test) | Why It's Fast |
| :--- | :---: | :--- |
| **1. Graceful step-boundary checkpoint flush (`SIGTERM` -> `exit 143`)** | **`12.03s` E2E (`1.17s` atomic `resume_state.bin` + PEFT write)** | Trainer finishes active `v6e-8` step (`~7.8s`), atomically writes `resume_state.bin` (`theta_f32`, `adam_m_f32`, `adam_v_f32`, `completed_step`) + `adapter_model.safetensors` to `/mnt/q4`, and invokes `_exit(143)` so the Linux kernel immediately releases `/dev/vfio/*` without `libtpu.so` C++ `atexit` stalls (`0` `SIGKILL`s). |
| **2. Weight staging (`70 GiB` BF16 shards -> INT8 MoE + TP8)** | **`0.0s` disk** | Permanently pinned in RAM disk `/mnt/q4/model` (`tmpfs`); **zero disk or GCS re-reads on flip**. |
| **3. StableHLO -> XLA PJRT executable load** | **`0.05–0.09s`** (measured!) | Pre-compiled `T=32/64` prefill & `B=1..128` decode PJRT binaries stay hot in `/mnt/q4/pjrt_cache`. |
| **4. 40-layer INT8-MoE + TP=8 weight upload to TPU HBM** | **`21.25s`** (`v6e-8`) / **`23.8s`** (`v5e-8`) | Halving MoE experts (`7.50 -> 3.76 GiB/chip` `s8`) + TP=8 sharding GDN/QSA (`11.04 -> 5.26 GiB/chip` total static weights) cut HBM upload bytes by **52%**, bringing full `SERVE_SPILLOVER` `/health 200` boot to **`21.255s`** on `v6e-8`. |
| **Total End-to-End Mode Flip (`TRAIN_PRIMARY -> SERVE_SPILLOVER`)** | **`33.286 seconds` (`< 35s` SLA!)** | Verified live on `oa-serve-asia` (`v6e-8`): `12.032s` step finish + checkpoint flush (`exit 143`) + `21.255s` `psionic-qwen4-tpu-serve` boot -> `4/4` concurrent HTTP `200 OK` -> `9.15s` cooldown drain -> resumed at exact `completed_step + 1` (`0` lost steps). |

> **V2 Zero-Flip Horizon (`0s` switching on `v6e-8` / `tpu7x`):** Because `v6e-8` uses only `11.09 / 31.25 GiB` HBM/chip for BF16 base weights (leaving `~20 GiB/chip` = `160 GiB` aggregate free — and `tpu7x-4t` leaves `680 GiB` free!), V2 can run **one unified resident `libtpu.so` process** (`psionic-qwen4-tpu-daemon`) that keeps the 40-layer base weights permanently loaded in HBM and interleaves `1` training micro-step whenever the inference request queue is empty (`0s` flip latency, zero weight re-upload!). V1 uses the simpler two-process supervisor (`<= 35s` flip) so serving and training remain fault-isolated today.

---

## 4. Node State Machine & Hysteresis Rules (No Thrashing)

Each TPU host runs a lightweight local supervisor (`oa-tpu-mode-supervisor`) reporting heartbeats every `5s` to the central router/coordinator (`oa-fleet-router`). **Invariant:** At most **one** process on a TPU host may hold `libtpu.so` open at any instant (enforced via `flock` on `/run/psionic-tpu.lock`).

```mermaid
stateDiagram-v2
    [*] --> SERVE_PRIMARY : oa-serve-us boot
    [*] --> TRAIN_PRIMARY : oa-serve-asia boot

    SERVE_PRIMARY --> DRAIN_TO_TRAIN : US idle >= 15m AND standby healthy
    DRAIN_TO_TRAIN --> TRAIN_BACKFILL : 0 in-flight reqs
    TRAIN_BACKFILL --> FLIP_TO_SERVE : Any US req arrives OR peak window starts
    FLIP_TO_SERVE --> SERVE_PRIMARY : /health 200 (~25s)

    TRAIN_PRIMARY --> FLIP_TO_SPILLOVER : US saturated 60s OR US unhealthy 10s
    FLIP_TO_SPILLOVER --> SERVE_SPILLOVER : /health 200 (~30s)
    SERVE_SPILLOVER --> DRAIN_TO_TRAIN_ASIA : US < 40% load & P95 < 350ms for 10m
    DRAIN_TO_TRAIN_ASIA --> TRAIN_PRIMARY : 0 in-flight reqs (grace 30s)
```

### Exact Transition Thresholds (Coax `#authority` Policy Contract)

| Transition | Trigger Condition | Guard / Hysteresis | User-Visible Impact |
| :--- | :--- | :--- | :--- |
| **Asia: `TRAIN_PRIMARY` -> `SERVE_SPILLOVER`** | ANY of on `oa-serve-us`:<br>• P95 TTFT `> 800 ms` for `60s`<br>• Active + queued slots `>= 75%` of `max_batch` for `60s`<br>• KV-cache HBM `>= 85%` for `60s`<br>• `oa-serve-us` `/health` fails `2` consecutive `5s` probes (`10s` fast failover!) | Training job saves checkpoint cleanly on `SIGTERM` (hard `15s` cap before `SIGKILL`); router routes overflow traffic to Asia the instant `/health` returns `200`. | Absorbs US surge in `~30s`; **zero lost training progress** (resumes from exact step). |
| **Asia: `SERVE_SPILLOVER` -> `TRAIN_PRIMARY`** | ALL of on `oa-serve-us` continuously for **`10 min` (`600s`)**:<br>• Active + queued slots `<= 40%`<br>• P95 TTFT `< 350 ms`<br>• KV-cache HBM `< 60%`<br>• `/health == 200` | Router removes `oa-serve-asia` from serving pool first, drains active SSE streams (`30s` grace), then resumes paused training job. | Zero dropped user streams; prevents rapid flip-flop oscillation. |
| **US: `SERVE_PRIMARY` -> `TRAIN_BACKFILL`** | ALL of:<br>• `0` inference requests on `oa-serve-us` for **`15 min` (`900s`)**<br>• At least `1` queued training/eval job exists (`P2`/`P3`)<br>• Wake absorber available (either Asia in standby OR warm fallback GPU/local endpoint) | Disabled during US business peak (`08:00–22:00 CST`) by default unless explicitly enabled (`ALLOW_DAYTIME_US_BACKFILL=1`). | Maximizes overnight US utilization (`~10 hrs/day` of extra free training on `oa-serve-us`!). |
| **US: `TRAIN_BACKFILL` -> `SERVE_PRIMARY`** | ANY of:<br>• First incoming US request arrives (`req#1`)<br>• Pre-warm schedule fires (`07:55 CST` before daytime peak)<br>• Asia fails health check | `req#1` is immediately served by fallback/Asia while `oa-serve-us` flushes step checkpoint and flips back to `SERVE_PRIMARY` in `~25s`. | **Zero dropped requests** and no `25s` cold stall on `req#1`. |

---

## 5. Unified Priority Queue & Resumable Job Contract

All non-inference workloads share one priority queue in GCS (`gs://openagentsgemini-psionic-ergo-us/tpu-fleet/queue/`) so **both** persistent nodes (`oa-serve-asia`, overnight `oa-serve-us`) and opportunistic Flex-Start grabs from **`oa-rsi-capacity-hunter-15m` (`88b836d572`)** pull from the exact same backlog without duplicating work:

| Priority | Class | Examples | Preemptible by Inference? | Checkpoint Requirement |
| :---: | :--- | :--- | :---: | :--- |
| **`P0`** | **Primary US Inference** | Live `/v1/chat/completions` (`oa-serve-us`, failover to `oa-serve-asia`) | Never | Stateless + warm `/mnt/q4/model` |
| **`P1`** | **Spillover Inference** | Burst US/global inference when `oa-serve-us >= 75%` load | Never | Same |
| **`P2`** | **Interactive Surgical LoRA & Cartridge Training** | `psionic-qwen4-tpu-train` (`v14+` Spellbreaker hillclimb, marketplace cartridges, customer org LoRAs) | Yes (`SIGTERM` step-boundary flush `<= 15s`) | Must support `--resume-dir` (`theta_f32`, `adam_m`, `adam_v`, `step` -> `~258 MiB`) |
| **`P3`** | **Continuous RSI, Eval Sweeps & Synthetic Distillation** | `D6` Sarah-Soul surgery, `D1+D9` eval benchmarks, clean-room preference harvesting, long-context ablations | Yes (`SIGTERM` immediate flush) | Idempotent JSONL append + GCS sync every `5 min` |

### Required Trainer Upgrade for Zero-Waste Preemption (`psionic-qwen4-tpu-train`)
Add two tiny, clean flags to `qwen4-full40-driver.h`:
1. **`SIGTERM` clean-stop handler (`volatile sig_atomic_t g_stop_requested = 0;`):** On `SIGTERM`, finish the current step (`<= 8–11s`), write `resume_state.bin` (`step`, `theta_f32`, `adam_m_f32`, `adam_v_f32`, `258 MiB`) + `adapter_model.safetensors` to `/mnt/q4/run/<job>/`, upload to GCS, and exit with code `143` (signaling `PREEMPTED_CLEAN` to the supervisor).
2. **`--resume-state <path>`:** Restores `step`, `theta_f32`, `adam_m_f32`, and `adam_v_f32` directly on restart so **zero training steps are ever lost** across inference spillover flips!

---

## 6. Sync With `oa-rsi-capacity-hunter` (`88b836d572`)

Our existing live Cloud Run Job + Cloud Scheduler (`scripts/gcp-rsi-capacity-hunter/`, `88b836d572`) currently hunts **Compute Engine DWS Flex-Start** (`tpu7x-1t/4t`, `g4-standard-48`, `a3-highgpu-1g`). We unify it with this persistent TPU fleet in two concrete steps:

1. **Shared GCS Work Queue (`gs://openagentsgemini-psionic-ergo-us/tpu-fleet/queue/`):**
   - Persistent `oa-serve-asia` (`TRAIN_PRIMARY`) drains `P2`/`P3` jobs continuously at zero incremental hourly cost.
   - `oa-rsi-capacity-hunter-15m` only spins up extra burst capacity (`tpu7x-1t/4t` for `seq_len=1024+` long-context surgery, `g4` for voice/CUDA benchmarks, or Cloud TPU Flex-Start profiles below) when a job requires hardware not present on the live fleet OR queue depth exceeds `2` hours of `oa-serve-asia` compute.
2. **Add Empirically Verified Cloud TPU Flex-Start Profiles (`tpu.googleapis.com/v2alpha1` `queuedResources`):**
   Based on our live 2026-12-10 zone availability sweep across 18 GCP zones:
   - **Add (verified `ACCEPTED` with project quota):**
     - `tpu-v5p8-ue5a-flex` (`us-east5-a`, `v5p-8`, `380 GiB` HBM, `v2-alpha-tpuv5`, `FLEX_START`) — highest-HBM non-Ironwood slice for long-context surgery!
     - `tpu-v6e8-uc1a-flex` (`us-central1-a`, `v6e-8`, `256 GiB` HBM, `v2-alpha-tpuv6e`, `FLEX_START`) — same region as our GCS bucket (`gs://openagentsgemini-psionic-ergo-us`)!
     - `tpu-v6e8-ue5a-flex` / `tpu-v6e8-ue5b-flex` / `tpu-v6e8-ew4a-flex` (`v6e-8`, `FLEX_START`)
     - `tpu-v6e4-uc1a-flex` / `tpu-v6e4-ue5b-flex` (`v6e-4`, `128 GiB` HBM, `FLEX_START` — lower `$/hr` US serving upgrade path!)
   - **Also expand GCE Ironwood `tpu7x` zones** beyond `us-central1-c` to check `us-central1-b`, `us-east1-b`, `us-east5-a`, and `europe-west2-a` (confirmed valid machine-type zones).
   - **Do NOT add (empirically unsupported):** `v6e` Flex-Start in `us-east1-d`, `us-central1-b`, `us-west1-c`, or `v5p-8` Flex-Start in `europe-west4-b` (`code: 3` unsupported).

---

## 7. Measured Live TPU Serving Benchmarks (R10 INT8-MoE + TP=8 + `B=1..128`, 2026-12-11)

Both live slices run the upgraded 100% zero-Python Psionic Cloud TPU inference server (`psionic-qwen4-tpu-serve`: `psionic/lib/tpu/qwen4-serve-graph.coax` + `psionic/platform/qwen4-tpu-serve.cc`) with five architectural throughput & memory breakthroughs:

1. **Symmetric INT8 (`s8`) MoE Expert Quantization + Per-Row FP32 Scales (`wt[32..33, 42..43]`):** Compresses `w_exp_gu_all` (`[40, 32, 1024, 2048]`) + `w_exp_dn_all` (`[40, 32, 2048, 512]`) from `7.50 GiB/chip` BF16 -> **`3.757 GiB/chip`** (`16/16` exact greedy token-for-token match vs. unquantized BF16 verified via `--verify-parity`).
2. **TP=8 Head-Sharded GDN (`30` layers) + QSA (`10` layers) Weights & Donated States:** Static HBM weights dropped **`52%`** (`11.04 -> 5.26 GiB/chip`), while per-slot recurrent GDN + KV state at `max_ctx = 4096` dropped **`3.0×`** (`143.1 -> 48.1 MiB/slot`), lifting `oa-serve-us` (`15.75 GiB/chip`) from an `8`-slot ceiling (`12.15 GiB`) to **`64` slots (`8.20 GiB`) and `128` concurrent slots (`11.21 GiB`)** — and enabling **`32` concurrent `16,384`-ctx slots on `oa-serve-asia` in just `10.45 / 31.25 GiB` HBM/chip**! Zero-downtime `POST /v1/lora` TP-sharded hot-reload completes in **`2.15s`**.
3. **Online-Softmax Tiled KV Scan (`kv_tile = 512`):** Replaces full-context attention materialization with bounded `512`-token VMEM tiles scanning only up to `max(pos_vec) + 1`.
4. **Overlapped 40× MoE `stablehlo.all_reduce` + Fused `[2*SF, D]` Shared SwiGLU Expert + Adaptive Sparse/Dense 3D MoE (`moe_dense_min_n = 24`):** Overlaps ICI collectives with shared-expert matmuls, uses `stablehlo.if(%any)` expert skipping for `B <= 16`, and switches to branchless 3D batched GEMM at `B >= 32` (`T = 32/64` prefill & high-batch decode).
5. **Short Prefill Bucket (`T = 32` alongside `T = 64`) + Zero-Malloc OpenMP Host PLE Gather (`B = 1..128`):** Cuts short-prompt prefill latency by **`3.05–3.37×`** (`51.46 -> 16.89 ms` on US, `37.74 -> 11.20 ms` on Asia) and closes the `B = 1` E2E HTTP overhead gap from **`23%` down to `1.4–2.1%`**.

### A. Parity & 25-Request Sequential HBM Leak Verification
- **`--verify-parity` (16-token greedy generation vs. unquantized BF16 `--no-moe-int8 --no-tp-attn` on `oa-serve-us`):** **`16 / 16` exact token match** (`' Paris. The capital of France is not London. Therefore, the capital of France'`, top-5 token IDs `11751, 3750, 1259, 31586, 7201`).
- **25-Request Sequential HBM Leak Audit:** **`+0.0000 GiB` (`0 B`) leak** on both `oa-serve-us` (`8.2150 -> 8.2150 GiB`) and `oa-serve-asia` (`8.2240 -> 8.2240 GiB`).

### B. Steady-State Engine (`--bench`) & Live End-to-End Concurrent HTTP (`POST /v1/chat/completions`) Benchmarks (`max_ctx = 4096`)

| Metric / Batch Bucket | `oa-serve-us` (`v5litepod-8`, `$11.33/hr`)<br>M1 Baseline -> **R10 Shipped** | `oa-serve-asia` (`v6e-8`, `$25.92/hr`)<br>M1 Baseline -> **R10 Shipped** |
| :--- | :---: | :---: |
| **Resident HBM / Chip** | `12.15 GiB` (`8` slots) -> **`8.20 GiB` (`64` slots) / `11.21 GiB` (`128` slots)** | `12.16 GiB` (`8` slots) -> **`8.20 GiB` (`64` slots) / `11.21 GiB` (`128` slots)** |
| **Short Prefill (`25` tok, `T = 32`)** | `51.46 ms` -> **`16.89 ms` (`3.05×` faster)** | `37.74 ms` -> **`11.20 ms` (`3.37×` faster)** |
| **Standard Prefill (`128` tok, `T = 64`)** | `51.46 ms` (`2,488/s`) -> **`38.41 ms` (`3,332.6 tok/s`)** | `37.74 ms` (`3,391/s`) -> **`26.16 ms` (`4,893.9 tok/s`)** |
| **`B = 1` Steady / E2E HTTP** | `91.5` / `83.2` (`$37.85/1M`) -> **`105.6` / `103.4 tok/s`** (`19.4 ms` TTFT, **`$29.81 / 1M`**) | `126.0` / `121.2` (`$59.39/1M`) -> **`142.8` / `140.8 tok/s`** (`13.3 ms` TTFT, **`$50.41 / 1M`**) |
| **`B = 4` Steady / E2E HTTP** | `282.8` / `239.0` (`$13.17/1M`) -> **`345.7` / `331.0 agg tok/s`** (`64.3 ms` P95 TTFT, **`$9.10 / 1M` steady**) | `392.6` / `340.1` (`$21.17/1M`) -> **`395.5 agg tok/s` HTTP** (`43.0 ms` P95 TTFT, **`$18.21 / 1M` HTTP**) |
| **`B = 8` Steady / E2E HTTP** | `518.9` / `400.9` (`$7.85/1M`) -> **`551.9` / `420.4 agg tok/s`** (`150.0 ms` P95 TTFT, **`$5.70 / 1M` steady**) | `743.9` / `579.8` (`$12.42/1M`) -> **`652.7 agg tok/s` HTTP** (`100.4 ms` P95 TTFT, **`$11.03 / 1M` HTTP**) |
| **`B = 16` Steady / E2E HTTP** | *(OOM at M1)* -> **`1,009.1` / `788.3 agg tok/s`** (**`$3.119 / 1M` steady**, `$3.992 / 1M` HTTP) | *(capped at 8)* -> **`1,249.8` / `1,171.9 agg tok/s`** (**`$5.761 / 1M` steady**, `$6.144 / 1M` HTTP) |
| **`B = 32` Steady / E2E HTTP** | *(OOM at M1)* -> **`1,336.4` / `1,250.5 agg tok/s`** (**`$2.355 / 1M` steady**, **`$2.517 / 1M` HTTP**, `634.9 ms` P95 TTFT) | *(capped at 8)* -> **`1,910.4` / `1,588.3 agg tok/s`** (**`$3.769 / 1M` steady**, `$4.533 / 1M` HTTP, `423.1 ms` P95 TTFT) |
| **`B = 64` Steady / E2E HTTP** | *(OOM at M1)* -> **`1,566.3` / `1,457.8 agg tok/s`** (**`$2.009 / 1M` steady**, **`$2.159 / 1M` HTTP**) | *(capped at 8)* -> **`2,513.5` / `1,995.1 agg tok/s`** (**`$2.865 / 1M` steady**, **`$3.609 / 1M` HTTP**) |
| **`B = 128` Steady / E2E HTTP** | *(OOM at M1)* -> **`1,919.8` / `1,696.0 agg tok/s`** (**`$1.639 / 1M` steady**, **`$1.856 / 1M` HTTP — `4.23×` cheaper!**) | *(capped at 8)* -> **`3,238.5` / `2,180.4 agg tok/s`** (**`$2.223 / 1M` steady**, **`$3.302 / 1M` HTTP — `3.76×` cheaper!**) |

**Empirical Fleet Assignment Validation:**
- **`oa-serve-us` (`v5litepod-8`, `$11.33/hr`) now serves `Qwen4-35B-A3B` at `$1.639 / 1M` steady-state and `$1.856 / 1M` full end-to-end HTTP** (`1,919.8` / `1,696.0 agg tok/s` at `B = 128`, or **`$2.009 / $2.159 per 1M` at `B = 64`**) while keeping `4.54 GiB/chip` HBM headroom — smashing the `$2.00–$2.50 / 1M` target!
- **`oa-serve-asia` (`v6e-8`, `$25.92/hr`) now reaches `3,238.5 agg tok/s` (`$2.223 / 1M` steady) and `2,180.4 agg tok/s` (`$3.302 / 1M` full E2E HTTP)** while also supporting `32` concurrent `16,384`-token long-context slots in `10.45 / 31.25 GiB` HBM/chip — smashing the `$3.00–$4.00 / 1M` target!
- **Network Security:** Both endpoints bind `0.0.0.0:8080` with external `:8080` firewall closed; access via internal VPC (`10.206.0.31:8080` US / `10.146.15.204:8080` Asia) or SSH port-forward (`-L 8080:127.0.0.1:8080`).

---

## 8. Economics & Utilization Math

| Operating Mode (`oa-serve-us` `$11.33/hr` + `oa-serve-asia` `$25.92/hr` = `$37.25/hr`) | Effective Silicon Utilization | Idle Waste (`$/day`) | Output Produced per Day |
| :--- | :---: | :---: | :--- |
| **Inference-Only (Naive 2-Region Active/Active, ~20% avg US load)** | `~10–20%` | `~$715–$805/day` | Only live US inference |
| **Dual-Mode Fleet (Asia `TRAIN_PRIMARY` + US `SERVE_PRIMARY` w/ Overnight `TRAIN_BACKFILL`)** | **`>= 92%`** | **`< $70/day`** *(flip/drain overhead only)* | **100% of US inference + ~90 full surgical LoRA cartridges/day on Asia + ~35 overnight cartridges/evals on US!** |

### Cost-Optimization Roadmap (Serving More Users per Dollar)
1. **Continuous Batching & FP8/INT8 Weight Quantization on TPU (`psionic-qwen4-tpu-serve`):** Halving `Qwen4-35B-A3B` weights from `70 GiB` BF16 -> `35 GiB` FP8/INT8 frees `+35 GiB` on `v5litepod-8` (`oa-serve-us`) and `+35 GiB` on `v6e-8` (`oa-serve-asia`) for **3–5× larger concurrent KV cache (`B = 32–64+` users)** and cuts decode HBM bandwidth demand in half (`~2×` tok/s per user, `~2×` lower `$/1M` tokens).
2. **Multi-LoRA Batched Serving (Zero Reload Cost):** Keep base weights frozen in HBM and select per-request `86 MiB` marketplace LoRA cartridges dynamically (`lora_id` per batch slot) — serving unlimited custom behavioral cartridges from the exact same `$11.33/hr` US TPU slice!
3. **Right-Sizing US Serving (`v5litepod-8` -> `v6e-4` or `tpu7x-standard-1t`):** Once `us-central1-a` `v6e-4` (`128 GiB` HBM, 2× `v5e` FLOPS/BW) or `tpu7x-standard-1t` (`1` chip, `192 GiB` HBM3E) opens via our hunter, benchmark `$/1M` output tokens at `B = 1, 8, 16, 32` and promote the winner to `SERVE_PRIMARY`.

---

## 9. Implementation Rollout Plan (4 Incremental Milestones)

| Milestone | Scope | Verification Gate |
| :--- | :--- | :--- |
| **M1 (DONE — `psionic@27a9f572`)** | Ship zero-Python `psionic-qwen4-tpu-serve` on `oa-serve-asia` (`v6e-8`) & `oa-serve-us` (`v5litepod-8`) serving `Qwen4-35B-A3B` + `v11a_L11_24_m170_o165`, benchmark `B = 1, 4, 8` TTFT, tok/s, and `$/1M` tokens. | **PASSED (2026-12-10):** Live `/health`, `/v1/models`, `/v1/chat/completions` (SSE streaming + `reasoning_effort` + `enable_thinking`), `POST /v1/lora`, `+0.0000 GiB` HBM leak over 25 seq reqs, and full `B = 1, 4, 8` benchmark tables recorded in Section 7. |
| **M2 (DONE — `psionic@9b32a83b`, Verified Live 2026-12-11)** | Shipped `#authority;` `psionic/lib/tpu/mode-supervisor-policy.coax` (`103/103` mutants killed, `0` survivors, `480`-case `#forall`) + `oa-tpu-mode-supervisor` (`flock(LOCK_EX\|LOCK_NB)` on `/run/psionic-tpu.lock`, verified second-instance `rc=2` refusal) + `SIGTERM` atomic `resume_state.bin` flush (`_exit(143)`) & `--resume-state` in `psionic-qwen4-tpu-train`. | **PASSED (2026-12-11):** Live chaos test on `oa-serve-asia` (`v6e-8`): US saturation -> Asia flushed active step + `resume_state.bin` (`12.032s`, `exit 143`), booted `SERVE_SPILLOVER` (`21.255s`, **total `33.286s < 35s` SLA**), served `4/4` concurrent HTTP `200 OK`, drained cleanly (`9.15s`), and resumed training at exact `completed_step + 1` (`step 2 -> 3` & `step 6 -> 7`, `0` lost steps). |
| **M3 (Next)** | Deploy `oa-fleet-router` (thin stateless HTTP proxy with `5s` health/metric polling, Coax `#authority` hysteresis policy, US-first routing, Asia spillover, and `req#1` wake absorption) + unified GCS job queue. | E2E load test (`0 -> 2× US capacity -> 0`) confirming `0` dropped requests, P95 TTFT within SLO, and `>= 90%` combined fleet utilization over 24h. |
| **M4 (DONE — Live `oa-rsi-capacity-hunter-bhqhn`)** | Extended `scripts/gcp-rsi-capacity-hunter/` with Cloud TPU `v2alpha1` `queuedResources` Flex-Start profiles (`v5p-8` `us-east5-a`, `v6e-8` `us-central1-a`/`us-east5-a`/`us-east5-b`/`europe-west4-a`, `v6e-4` `us-central1-a`/`us-east5-b`), expanded GCE `tpu7x` zones (`us-central1-b`, `us-east1-b`, `us-east5-a`, `europe-west2-a`), unified `tpu-fleet/queue/` depth gating, and shipped `B = 1..128` INT8-MoE + TP=8 serving. | **PASSED (2026-12-11):** `6/6` hunter unit tests passed, Cloud Build `563c5ca8-b986-4521-bb1d-a24e6f595722` deployed to Cloud Run Job `oa-rsi-capacity-hunter` + `oa-rsi-capacity-hunter-15m`, live execution `oa-rsi-capacity-hunter-bhqhn` `SUCCEEDED`, and `$/1M` output tokens dropped **`4.23×`** on US (`$7.85 -> $1.856/1M` HTTP, `$1.639/1M` steady) and **`3.76×`** on Asia (`$12.42 -> $3.302/1M` HTTP, `$2.223/1M` steady). |
