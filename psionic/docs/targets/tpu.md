# Psionic Cloud TPU Backend & Amazon Ergo 1.1T Target Spec

Architecture, hardware sizing, Coax-first compiler/host boundary, PJRT C API runtime contract, and milestone roadmap for executing Psionic models — beginning with `Amazon-FMR/Ergo` (1.1T total / 55B active MoE) + `Amazon-FMR/Ergo-dspark` (3.24B speculative drafter) and Psionic's smaller models (`Inkling 2 Mini`, `Clef`, `gpt-oss-20b`) — natively on Google Cloud TPUs with zero shipped Python.

Date: 2026-12-01. Grounded against `origin/main` (`865e717aa5`), live GCP quota/accelerator queries in project `openagentsgemini` (`157437760789`), and [docs/googlecloud/2026-11-11-capacity-update.md](../../../docs/googlecloud/2026-11-11-capacity-update.md).

---

## 1. Repository Baseline & Gaps

Today, Psionic targets strictly `{cpu, cuda, metal}`:

- **Backend & placement enums reject TPU:**
  - `TdDevice :: {cpu; cuda; metal}` ([psionic/lib/tensor-placement.coax](../../lib/tensor-placement.coax))
  - `TiPlacement :: {target; cpu; cuda; metal}` ([psionic/lib/tensor-ir.coax](../../lib/tensor-ir.coax))
  - `CpBackend :: {none; cpu; cuda; metal}` ([psionic/lib/serve-capability.coax](../../lib/serve-capability.coax))
  - `PaDevice :: {cpu; cuda; metal}` ([psionic/lib/pytorch-audit.coax](../../lib/pytorch-audit.coax))
  - `pb_tier("tpu", ...)` returns `""` ([psionic/lib/pylon/beacon.coax](../../lib/pylon/beacon.coax))
- **Coax compiler targets:** `coax` emits C11 (`coax c`), CUDA C (`coax cuda` → NVRTC/PTX), Metal compute (`coax metal-compute` → MSL), SPIR-V/Vulkan (`coax spirv`), and WGSL (`coax wgsl`) via [coax/src/emit_c.cpp](../../../coax/src/emit_c.cpp) and [coax/lib/compiler/](../../../coax/lib/compiler/). There is no StableHLO / MLIR emitter or PJRT C host yet.
- **Ergo reference & live CUDA baseline:**
  - `#authority` math, shard planner, PP wire codec, and GPU kernels live in [psionic/lib/ergo/](../../lib/ergo/) and [psionic/docs/targets/ergo.md](ergo.md).
  - Live 64-layer 1.1T inference baseline on 16× A100-SXM4-40GB (`a2-megagpu-16g`, 640 GB HBM2e @ 24.88 TB/s): `0.51 tok/s` (128-vCPU CPU) → `2.70 tok/s` (PP=16) → `9.77 tok/s` (NCCL TP=16/EP=16) → `15.73 tok/s` (NCCL TP=8/EP=8×PP=2) → `29.34 tok/s` (single-process NV12 direct-P2P TP=16 + CUDA Graph, work in progress toward 100+ tok/s with DSpark).

---

## 2. Live GCP TPU Quota & Hardware Sizing (`openagentsgemini`)

`tpu.googleapis.com` is already enabled in project `openagentsgemini` (`157437760789`). Live quotas verified on 2026-12-01:

| TPU Family | Live Quota (`openagentsgemini`) | HBM / Chip | HBM BW / Chip | Native Matrix Precision | Interconnect |
| --- | --- | --- | --- | --- | --- |
| **TPU v7x (Ironwood)** | **64 chips** (`us-central1-c`, DWS Flex Start; see [2026-11-11-capacity-update.md](../../../docs/googlecloud/2026-11-11-capacity-update.md)) | **192 GiB** HBM3E | **7.38 TB/s** | BF16 (2.31 PFLOPS), **FP8** (4.61 PFLOPS) | 3D ICI torus |
| **TPU v5p** | **384 on-demand / 1,024 Spot** TensorCores per zone (10 zones) | **95 GB** HBM2e | **2.76 TB/s** | BF16 / INT8 (2 TensorCores/chip) | 3D ICI torus (4,800 Gbps/chip) |
| **TPU v6e (Trillium)** | **512 on-demand / 1,536 Spot** chips per zone (37 zones; verify earlier permission check on `us-central1-b`/`us-east1-d`) | **32 GB** HBM2e | **1.64 TB/s** | BF16 (918 TFLOPS) / INT8 (1 TensorCore/chip) | 2D ICI torus |
| **TPU v5e (`v5litepod`)** | **512 on-demand / 1,536 Spot** chips per zone (44 zones); 8/32 serving | **16 GB** HBM2e | **0.82 TB/s** | BF16 / INT8 | 2D ICI torus |

### Sizing for `Amazon-FMR/Ergo` (1.1T Total / 55B Active)

Checkpoint footprint ([psionic/docs/targets/ergo.md](ergo.md)):
- **Base checkpoint (`Amazon-FMR/Ergo`):** `625,993,710,592` B (**626 GB** / **583 GiB**) — MXFP4 routed experts + BF16/F32 attention, dense layer 0, shared experts, router, norms, embeddings, and 262k LM head.
- **Active weights read per single token (`B=1`):** `~55.5 GB` across 64 layers + `4.3 GB` LM head = **`~59.8 GB/token`**.
- **Speculative drafter (`Amazon-FMR/Ergo-dspark`):** `6.48 GB` BF16 (5-layer Qwen3, `block_size = 8`, taps layers `[1, 16, 31, 46, 61]`, rank-256 vanilla Markov head + confidence head).

| Recommended Slice | Chips / Hosts | Total HBM | Agg. HBM BW | Free HBM (after 583 GiB + DSpark) | `B=1` BW Ceiling | Projected Real `B=1` / With DSpark (`block=8`) |
| --- | --- | --- | --- | --- | --- | --- |
| **TPU v7x-4 (Ironwood)** *(best overall)* | **4 chips / 1 host** | **768 GiB** | **29.5 TB/s** | **~175 GiB** | ~493 tok/s | **140–220 tok/s** / **350–500+ tok/s** |
| **TPU v7x-8 (Ironwood)** | 8 chips / 2 hosts | **1.54 TiB** | **59.0 TB/s** | **~950 GiB** | ~986 tok/s | **250–380 tok/s** / **600+ tok/s** |
| **TPU v5p-16** *(best immediate on-demand/Spot)* | 8 chips (16 cores) / 2 hosts | **760 GB** (~708 GiB) | **22.1 TB/s** | **~115 GiB** | ~370 tok/s | **100–160 tok/s** / **250–350+ tok/s** |
| **TPU v5p-32** | 16 chips (32 cores) / 4 hosts | **1,520 GB** | **44.2 TB/s** | **~820 GiB** | ~739 tok/s | **180–280 tok/s** / **450+ tok/s** |
| **TPU v6e-32 (Trillium)** | 32 chips / 4–8 hosts | **1,024 GB** (~954 GiB) | **52.4 TB/s** | **~360 GiB** | ~876 tok/s | **180–280 tok/s** / **450+ tok/s** |

**Key sizing insight:** A single-host **`v7x-4` (4 Ironwood chips)** holds the entire 1.1T Ergo checkpoint + DSpark + massive 1M-context KV cache with **zero multi-host networking** and **higher HBM bandwidth (`29.5 TB/s`) than a 16× A100-40GB megagpu VM (`24.9 TB/s`)**. For immediate non-Flex-Start bring-up, **`v5p-16`** (8 chips, 2 hosts) is the smallest on-demand/Spot slice that holds 626 GB Ergo cleanly.

**Budget discipline:** Per [docs/googlecloud/2026-11-11-capacity-update.md](../../../docs/googlecloud/2026-11-11-capacity-update.md), the standing project limit is under `$1,500/month`. Always confirm DWS Flex Start / Spot chip-hour rates before launching >8-chip slices, use bounded benchmark runs, and delete/stop TPU VMs immediately after measurement.

---

## 3. Architectural Design: Coax-First Native TPU Stack (Zero Shipped Python)

Cloud TPUs do not expose an imperative per-kernel launch API like CUDA or Metal. They are **whole-program XLA/SPMD machines** accessed via `libtpu.so`'s **OpenXLA PJRT C API** (`pjrt_c_api.h`), which compiles **StableHLO MLIR** (with optional **Mosaic TPU** custom calls) into compiled TPU executables and runs them over ICI.

This maps cleanly onto Psionic's Coax-first rule (`AGENTS.md`): **Coax owns the IR, sharding plan, admission policy, and StableHLO emission; a thin C11 host owns only `dlopen("libtpu.so")` and PJRT buffer/execute calls.** Zero Python or JAX is shipped in production.

```text
  psionic/lib/ergo/*.coax        (#authority model math, sharding plan, KV layout)
            │
            ▼
  psionic/lib/tpu/
    ├── types.coax               (TpTopology, TpMesh, TpSharding, TpDtype, TpBudget)
    ├── admit.coax               (#authority HBM/chip & host-count admission)
    ├── stablehlo.coax           (deterministic StableHLO MLIR text/bytecode emitter)
    └── ergo-graph.coax          (whole-program 64-layer B=1 & B=8 verify + DSpark graph)
            │   emits pure StableHLO MLIR (+ Mosaic custom_call ops for MXFP4/MoE)
            ▼
  psionic/platform/tpu-host.{h,c}  (Firm reason: 5 — thin C11 dlopen("libtpu.so") PJRT wrapper)
            │   GetPjrtApi() -> PJRT_Client_Create -> PJRT_Client_Compile -> Execute
            ▼
  libtpu.so  ──►  XLA / GSPMD / Mosaic TPU compiler  ──►  TPU HBM + MXU/VPU + ICI Torus
```

### 3.1 Coax & Psionic Type / Placement Extensions

1. **Extend backend enums** (explicit refusal when `libtpu.so` is absent — no silent CPU fallback, matching `PC_ABSENT`/`PM_ABSENT` in [psionic/INVARIANTS.md](../../INVARIANTS.md)):
   - `TdDevice :: {cpu; cuda; metal; tpu}` in `psionic/lib/tensor-placement.coax`
   - `TiPlacement :: {target; cpu; cuda; metal; tpu}` in `psionic/lib/tensor-ir.coax`
   - `CpBackend :: {none; cpu; cuda; metal; tpu}` in `psionic/lib/serve-capability.coax`
   - `psionic/lib/pylon/beacon.coax`: add verified TPU hardware tiers (`v5e`, `v5p`, `v6e`, `v7x`) with explicit HBM-per-chip capability reporting.
2. **Admission (`psionic/lib/tpu/admit.coax`, `#authority`):**
   - Given `(chip_family, chip_count, hbm_per_chip_bytes, model_weight_bytes, kv_budget_bytes, dspark_bytes)`, prove that sharded weight + KV + XLA compilation scratch fits within `<= 90%` of per-chip HBM, verify `tp_ways` divides `num_q_heads=64`, `num_kv_heads=8` (or replicates KV pairs cleanly), `moe_inter=4096`, `hidden=8192`, and `vocab=262144`, and refuse misconfigured slices cleanly before allocating TPU memory.

### 3.2 Thin C11 PJRT Host (`psionic/platform/tpu-host.{h,c}`)

Directly mirrors `psionic/platform/cuda-host.{h,c}` (`dlopen` driver, zero build-time vendor SDK link requirement):

- **Library discovery:** `dlopen` search order: `OA_LIBTPU_PATH` → `TPU_LIBRARY_PATH` → `/lib/libtpu.so` → `libtpu.so` (standard on Cloud TPU VM images). If missing, return `PT_ABSENT` cleanly.
- **ABI safety:** Vendor only the single Apache-2.0 OpenXLA header `pjrt_c_api.h` (+ `pjrt_c_api_tpu_topology_extension.h` if needed) under `psionic/platform/vendor/`, always populating `struct_size = *_STRUCT_SIZE`.
- **Lifecycle calls:**
  1. `GetPjrtApi()` → verify `pjrt_api_version.major_version == 0` and minimum minor version.
  2. `PJRT_Client_Create` (on multi-host slices `v5p-16`, `v6e-32`, pass `TPU_WORKER_HOSTNAMES`, `TPU_WORKER_ID`, and `TPU_CHIPS_PER_HOST_BOUNDS` from environment; `libtpu.so` initializes the ICI collective mesh internally).
  3. `PJRT_Client_AddressableDevices` → enumerate local chips (`4` on `v7x-4` / `v5p-16` per host, `4` or `8` on `v6e`).
  4. **Zero-copy / streaming shard upload:** `mmap` each safetensors shard on the host, slice only the local chips' TP shards in host RAM, and call `PJRT_Client_BufferFromHostBuffer` with `PJRT_HostBufferSemantics_ImmutableOnlyDuringCall` so host RAM never buffers the full 626 GB model twice.
  5. **Compile once (with persistent disk cache):** Call `PJRT_Client_Compile` with `PJRT_Program { .format = "mlir", .code = stablehlo_text, .code_size = len }` and serialized `CompileOptionsProto` (`num_replicas=1`, `num_partitions=N`, `use_spmd_partitioning=true`). Cache the serialized executable via `PJRT_Executable_Serialize` / `PJRT_Client_DeserializeAndLoad` under `~/.openagents/cache/tpu-xla/<model_sha>_<topology>_<graph_sha>.pjrt` so warm restarts load in seconds instead of waiting 1–3 minutes for XLA compilation.
  6. **Execution loop:** Each decode/verify step passes only tiny dynamic buffers (`token_ids[B]`, `pos[1]`) + persistent donated device buffers (`kv_cache`, `weights`) to `PJRT_LoadedExecutable_Execute` (non-blocking, with `PJRT_Event_Await` only on the final `next_tokens[B]` host copy). Donate KV cache buffers (`tf.aliasing_output`) so XLA mutates KV caches **in place** in HBM with zero copy!

### 3.3 Whole-Program StableHLO + GSPMD Graph (`psionic/lib/tpu/stablehlo.coax`)

Emit **three compiled executables** (all sharing the same persistent HBM weight & KV buffers via PJRT buffer donation):

1. **`prefill_chunk` (`B = 128` or `256` tokens):** Fills all 64 layers' KV caches + captures the 5 DSpark tap tensors (`layers [1, 16, 31, 46, 61]`) for prompt tokens at full MXU utilization.
2. **`decode_step_b1` (`B = 1` token):** Single-token lossless greedy/sampled decode across all 64 layers + sharded 262k LM head + global `argmax` in **one single PJRT execute call** (zero host round-trips between layers, zero barrier launch latency — XLA schedules ICI `all_reduce` / `all_gather` inside the single compiled HLO program!).
3. **`verify_step_b8` (`B = 8` tokens) + `dspark_draft_b8`:** Batched 8-token verification pass of Ergo 1.1T (amortizes HBM weight reads across 8 tokens and raises MXU utilization 8×!) paired with the 5-layer `Ergo-dspark` draft + rank-256 Markov head executable.

#### Exact Sharding Layout (Full TP across All Chips — Zero EP Straggler Imbalance)

Proven on our 16× A100 NVSwitch run (`ergo-tp16-fast.cu`), **full TP sharding across all 256 routed experts eliminates the ~2.7× binomial EP straggler bottleneck** during low-batch decode:

- **Mesh:** 1D SPMD mesh `["tp": N]` (`N = 4` on `v7x-4`, `N = 8` on `v7x-8` / `v5p-16`, `N = 16` or `32` on `v5p-32` / `v6e-32`).
- **Attention:** `wqkv` row-sharded by Q/KV heads (`64/N` Q heads + replicated/sharded KV heads), `wo` column-sharded → `stablehlo.all_reduce` (16 KB BF16 over ICI, ~3–5 µs!).
- **Norms & `ErgoResidualGate`:** Precompute `branch_gate = sigmoid(w)` and `residual_gate = sqrt(1 + bg) * exp(-0.5 * softplus(w))` at weight-load time (`float32` constants) so XLA lowers the gate to a single fused VPU FMA (`bg * post + rg * x`).
- **Hybrid NoPE / Local RoPE Attention:**
  - Every 4th layer (`(l + 1) % 4 == 0`, 16 layers): global NoPE GQA over full sequence (`dynamic_update_slice` into per-layer KV buffer).
  - Remaining 48 layers: local sliding-window (`W = 512`) ring-buffer KV cache + precomputed interleaved RoPE `(cos, sin)` table (`f32` table precomputed from `f64` `theta = 1e6`).
- **MoE (`256` experts, `top_k = 8`, `moe_inter = 4096`):**
  - Router: `gate_kernel` (`[8192, 256]` BF16) + `router_bias` (`[256]` F32) → `sigmoid` + bias-only `top_k=8` + normalized weights × `sqrt(8)`.
  - **`up_proj` (`[256, 4096, 8192]` MXFP4):** Shard `4096` along `tp` (`4096 / N` rows per chip) → select 8 active experts via dynamic slice/gather → `ReLU²` → `stablehlo.all_gather` (`8 × 4096 × 2B = 64 KB` over ICI).
  - **`down_proj` (`[256, 8192, 4096]` MXFP4) & `shared_down_proj`:** Row-shard `8192` along `tp` (`8192 / N` output rows per chip) alongside `expert_output_norm [256, 8192/N]` and `shared_expert_output_norm [8192/N]` → compute local partial sum-of-squares (`[9]` F32) → `stablehlo.all_reduce` of **36 bytes** → exact per-expert + shared RMSNorm and weighted combine locally → `stablehlo.all_gather` of `8192/N` output slice (`16 KB` total) fused into `post_ffn_norm` + `ErgoResidualGate`.
- **LM Head:** `output.weight [262144, 8192]` BF16 sharded by rows (`262144 / N` per chip) → local `argmax` → `all_gather` of `N` `(val, idx)` pairs → global `argmax`.

---

## 4. The Two Hard TPU Kernel Problems (and Concrete Solutions)

### Problem A: MXFP4 (`E2M1` + `UE8M0` block=32) on TPUs Without Native FP4 MXUs

- **Hardware reality:** TPU v5p, v6e (Trillium), and v7x (Ironwood) do **not** have native FP4 MXU instructions (v5p/v6e have BF16/INT8 MXUs; v7x Ironwood adds native **FP8** MXUs; native FP4 arrives in TPU v8).
- **Why storing unpacked BF16 in HBM does not work:** Unpacking `626 GB` MXFP4 to BF16 would expand the model to `~2.22 TB` (3.5× larger, 3.5× slower decode!). Weights **must stay packed as `U8` (`[256, rows, cols/2]`) + `UE8M0` `U8` scales (`[256, rows, cols/32]`) in HBM**.
- **Two-stage implementation path:**
  1. **Stage 1 — Pure StableHLO VPU Unpack (Bring-up & Bit-Exact Oracle):**
     - Load packed `U8` weight tiles and `U8` `UE8M0` scales in HBM; unpack nibbles via `stablehlo.and` / `stablehlo.shift_right_logical` + 16-entry BF16/F32 LUT `stablehlo.gather` (or branchless bit-exp conversion), multiply by `bitcast_convert(u32(scale) << 23)`, and feed directly into `stablehlo.dot_general` (`bf16 × bf16 → f32`, or `fp8 × fp8` on Ironwood).
     - XLA's multi-output fusion attempts to fuse nibble unpack into VPU registers feeding the MXU, though naive StableHLO `gather` over `[256, ...]` can spill intermediate BF16 tiles to HBM if tile sizes exceed VMEM (`16–64 MiB` per core).
  2. **Stage 2 — Mosaic TPU Fused MXFP4-to-BF16/FP8 Kernel (`tpu.custom_call`):**
     - Emit a **Mosaic TPU** (`tpu` MLIR dialect) custom call inside the StableHLO module that uses async DMA (`tpu.enqueue_dma`) to double-buffer packed `U8` + `UE8M0` weight blocks `[BM=128, BK=256]` directly into **VMEM**, unpacks nibbles on the **VPU** using 256-entry LUT / bit-ops straight into MXU operand registers (`bf16` on v5p/v6e, `e4m3fn` or `bf16` on v7x), and accumulates `f32` in MXU tiles without **ever** writing dequantized weights to HBM.
     - On `v7x-4` (Ironwood, 7.38 TB/s/chip), this sustains **>75–85% of HBM3E bandwidth**, unlocking ~5.5–6.3 TB/s effective per chip (~22–25 TB/s across 4 chips).

### Problem B: Sparse MoE (`256` Experts, `top_k = 8`) & Systolic Array (`128×128`) Efficiency

- On TPU, iterating over 256 experts with masks wastes 32× HBM bandwidth. The graph **must** index only the 8 active expert IDs (`dynamic_slice` / `gather` on expert dimension 0 for `B=1`, or sorted token-grouped `gmm` / `ragged_dot` Mosaic kernel for `B=8` DSpark verification and multi-user batching).
- **Why `Ergo-dspark` (`block_size = 8`) is even more valuable on TPU than on GPU:**
  - A `128×128` (v5p/v7x) or `256×256` (v6e) systolic MXU does the same number of cycles for `B=1` as for `B=8` (and up to `B=128`!).
  - Verifying 8 draft tokens in one batched `verify_step_b8` pass touches the exact same attention, shared-expert, and LM-head weights **once** and achieves **3–5× higher net tok/s** with 100% lossless greedy parity.

---

## 5. Phased Implementation Plan & Acceptance Gates

### Milestone 0 — Capacity & Oracle Check (0.5–1 day, optional validation)
- Confirm with Google Cloud account team (or `gcloud alpha compute tpus queued-resources`):
  - Exact DWS Flex Start chip-hour rate and minimum slice size (`v7x-4` vs `v7x-8`) against our 64-chip Ironwood quota in `us-central1-c`.
  - Whether `v6e` permission in `us-central1` / `us-east5` is cleared, and confirm Spot `v5p-16` availability.
- Optional sanity baseline: run a bounded (<30 min) `v5p-16` or `v7x-4` test to measure raw host-to-HBM upload speed and `libtpu.so` PJRT C API version (`GetPjrtApi` minor version, available Mosaic custom calls).

### Milestone 1 — Coax Placement + Thin PJRT C Host (`psionic/platform/tpu-host.{h,c}`, 3–5 days)
- Add `tpu` to `TdDevice`, `TiPlacement`, `CpBackend`, and `psionic/lib/tpu/{types,admit}.coax` with `#authority` admission tests + `coax mutate` zero surviving mutants.
- Implement `psionic/platform/tpu-host.{h,c}` (`dlopen("libtpu.so")`, `GetPjrtApi`, client create, host-to-device buffer upload, StableHLO `format="mlir"` compile + serialization cache, async execute, buffer donation).
- Implement `psionic/lib/tpu/stablehlo.coax` emitting valid textual StableHLO MLIR for `bf16` matmul, `rms_norm`, `ErgoResidualGate`, `mxfp4` unpack, and `all_reduce`.
- **Gate:** Execute a 1-layer Ergo forward pass (Layer 0 dense + Layer 1 MoE) via `tpu-host.c` on a live TPU VM (even `v5litepod-1` / `v6e-1`!) and verify max abs error `< 1e-2` vs `psionic/lib/ergo/layer.coax` CPU golden oracle.

### Milestone 2 — Full 64-Layer Amazon Ergo 1.1T on TPU via StableHLO/SPMD (1–2 weeks)
- Implement `psionic/lib/tpu/ergo-graph.coax` emitting the full 64-layer SPMD `prefill_chunk` + `decode_step_b1` StableHLO graphs with in-place donated KV caches and direct safetensors streaming shard loader.
- Verify multi-host SPMD launch (if running on `v5p-16` 2-host or `v6e-32` 4-host) or single-host launch on `v7x-4`.
- **Gate:** Generate 150 tokens on `Amazon-FMR/Ergo` (626 GB, 64 layers) live on `v7x-4` or `v5p-16` with **exact token-for-token greedy parity** against `psionic/platform/ergo-tp8pp2.cu` / `ergo-tp16-fast.cu` (20/20 Fibonacci prompt tokens exact match) and record live `tok/s` + compile time + cold/warm load time.

### Milestone 3 — Mosaic MXFP4 Kernel + `Ergo-dspark` (`B=8`) Speculative Decoding (1–2 weeks)
- Replace StableHLO nibble-unpack with a fused **Mosaic TPU (`tpu.custom_call`) MXFP4-to-BF16/FP8** VMEM-pipelined matmul kernel (`up_proj` & `down_proj` for active experts) to eliminate VMEM/HBM dequant spills and reach >75% of HBM bandwidth.
- Compile `verify_step_b8` (tapping layers `[1, 16, 31, 46, 61]`) + `dspark_draft_b8` (5-layer Qwen3 + rank-256 vanilla Markov head `markov_w1`/`markov_w2` + confidence head) into persistent PJRT executables sharing the LM head and embeddings.
- **Gate:** Live verified **>= 250 tok/s on `v5p-16`** or **>= 350–500+ tok/s on `v7x-4` (Ironwood)** on full 64-layer 1.1T `Amazon-FMR/Ergo` with 100% lossless greedy parity and zero Python in the serving runtime.

### Milestone 4 — Fleet & Pylon Integration (3–5 days)
- Wire `psionic-ergo-tpu` behind Psionic's OpenAI-compatible `/v1/chat/completions` serving layer (`psionic/lib/serve-*`) and register `tpu` capability beacons in `psionic/lib/pylon/beacon.coax` with spend-guard telemetry (`openagents cloud budget`).

---

## 6. Key Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| XLA fails to fuse naive StableHLO MXFP4 nibble-unpack into VPU registers, spilling BF16 to HBM | Decode bandwidth drops ~3.5× | Milestone 3 Mosaic TPU `tpu.custom_call` keeps packed U8 in HBM and unpacks exclusively in VMEM/VPU |
| XLA compilation time for 64 unrolled layers | 2–5 min cold start | Use `stablehlo.while` scanned layers (1 body compiled for 63 MoE layers!) + `PJRT_Executable_Serialize` disk cache |
| Multi-host coordination overhead (`v5p-16`, `v6e-32`) | Extra host sync complexity | Prefer single-host **`v7x-4` (Ironwood)** for primary production target; keep multi-host bootstrap thin via standard `TPU_WORKER_HOSTNAMES` env |
| Cloud TPU hourly spend vs `$1,500/mo` cap | Accidental budget overrun | Enforce hard auto-delete TTL / `openagents cloud budget` guard on every TPU VM; develop/verify Milestone 1 on cheap 1-chip `v5litepod-1` / Spot `v6e-1` before booting `v5p-16` / `v7x-4` |
| PJRT C API minor-version drift across `libtpu.so` releases | ABI mismatch on new TPU VM images | Strict `struct_size` negotiation and version check in `tpu-host.c`, pinned `libtpu` version receipts in `psionic/docs/` |
