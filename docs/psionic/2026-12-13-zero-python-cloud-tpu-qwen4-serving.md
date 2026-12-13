# Zero-Python Cloud TPU Serving: `Qwen4-35B-A3B` at 235–277 tok/s Live HTTPS SSE via Coax StableHLO, `libtpu` PJRT & `TP=8` `DFlash2`

**Date:** 2026-12-13  
**Engine:** `psionic-qwen4-tpu-serve` ([`OpenAgentsInc/psionic` `v0.4.0`](https://github.com/OpenAgentsInc/psionic/releases/tag/v0.4.0), `"zero_python": true`)  
**Source Code:**
- StableHLO Graph Emitter: [`psionic/lib/tpu/qwen4-serve-graph.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/tpu/qwen4-serve-graph.coax)
- `TP=8` `DFlash2` Block Drafter Graph: [`psionic/lib/tpu/qwen4-dflash-graph.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/tpu/qwen4-dflash-graph.coax)
- `#authority` Routing, Overflow & Speculation Policy: [`psionic/lib/tpu/qwen4-serve-policy.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/tpu/qwen4-serve-policy.coax)
- PJRT C11/C++14 HTTP/SSE & OACI Server: [`psionic/platform/qwen4-tpu-serve.cc`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/platform/qwen4-tpu-serve.cc)

---

## 1. What Is Running

`psionic-qwen4-tpu-serve` serves **`Qwen4-35B-A3B`** (`35B` total parameters, `~3B` active per token, `40` hybrid `Gated DeltaNet` + `QSA` attention layers, `256` routed experts + shared expert, `38.15 GiB` Per-Layer Embeddings) directly on **`8`-chip Google Cloud TPU pods** (`v5litepod-8` `2×4` ICI torus and Trillium `v6e-8`) with **zero Python, zero JAX, zero PyTorch, and zero vLLM/XLA-Python runtime** in the process.

```text
Coax (.coax) ──► Verified SSA StableHLO MLIR ──► PJRT C API (libtpu.so) ──► 8× Cloud TPU MXU + ICI Ring
                                                          ▲
Client HTTPS SSE ◄── C++14 Lock-Free HTTP/OACI Server ────┘
```

1. **Coax → StableHLO → `libtpu.so` (`PJRT` C API):** Coax emits SSA-verified StableHLO MLIR modules directly in memory and hands them to `libtpu.so` through the raw C `PJRT_Api` struct (`dlopen` + persistent NVMe `pjrt_cache` serialized executables).
2. **`#authority` Mutation-Verified Policy Logic:** Admission rules, MoE bucket capacity & overflow bounds, and batch-adaptive speculative decoding switches live in `#authority` Coax (`qwen4-serve-policy.coax`: `266` mutants generated, `257` killed, `0` survived, `9` proven equivalent).
3. **Single Native Binary:** Tokenizer, Safetensors/GGUF loader, G1 HBM + G2 host-DRAM prefix cache, multi-LoRA cartridge bank, inline sandboxed `<exec_call>` VM, OpenAI `/v1/chat/completions` SSE streamer, and OACI cryptographic receipt signer all run inside a single native C11/C++14 binary.

---

## 2. Fitting `35B + 38.15 GiB PLE + 32K KV + Drafters` in `12.74 GiB / Chip`

A `v5litepod-8` slice has **`15.75 GiB` of HBM per chip** (`126 GiB` total across `8` chips). Naively loading `Qwen4-35B-A3B` plus its `38.15 GiB` Per-Layer Embedding (`PLE`) tables, `DFlash2` drafter, `MTP` head, LoRA bank, and `16` concurrent `32K`-context slots would OOM immediately.

Psionic fits the entire live serving state into **`12.74 GiB / 15.75 GiB` per chip** (`16.08 / 31.25 GiB` on Trillium `v6e-8`) via four architectural choices:

1. **`0 B` HBM Host-`mmap` Per-Layer Embeddings (`PLE`):** The `38.15 GiB` token-indexed PLE tables stay `mmap`-resident in host DRAM (`0 B` TPU HBM). Because PLE lookup depends only on input token IDs—not intermediate hidden states—the C++ scheduler gathers the exact `[B, T, L, D_ple]` rows on CPU in microseconds and transfers only active token slices over PCIe alongside token IDs.
2. **Hybrid `TP=8` Attention/GDN + `EP=8` Routed MoE over the `2×4` ICI Torus:**
   - **QSA Attention (`10` layers), GDN Projections (`30` layers), Shared Expert & Vocabulary (`248,320` tokens = `31,040` rows/chip):** Tensor-parallel (`TP=8`) column/row sharded with fused ICI `all_reduce`.
   - **`256` Routed Experts (`top-8` active/token):** Expert-parallel (`EP=8`), placing **`32` whole experts per chip** (`moe-int8` on `v5e-8`; native MXU `moe-int4` group-128 dual-axis AWQ or `f8E4M3FN` on Trillium `v6e-8`).
3. **Surgical `L11–L24` LoRA + Live `8`-Cartridge HBM Bank:** The default reasoning/coding adapter (`v15_L11_24`, `100` matrix pairs restricted strictly to middle layers `11..24`, leaving `26/40` outer layers bit-exact untouched) fuses cleanly at load, while an `8`-slot (`rank=64`) HBM cartridge bank switches adapters per request (`lora_id`) with zero weight reloads.
4. **2-Tier `64`-Token-Aligned Prefix Cache (`G1` HBM + `G2` `128 GiB` Host DRAM) & `--zdr`:** Captures both QSA KV tiles (`kv_tile = 512`) and recurrent `[32, 128, 128]` GDN states at `64`-token boundaries, with cryptographic zero-data-retention (`--zdr`) slot wiping on release when requested.

---

## 3. Breaking the `T=1` HBM Bandwidth Ceiling: `TP=8` `DFlash2` (`B=8`, `K=7`)

At batch size `B=1`, raw autoregressive (`T=1`, `K=0`) decode is strictly HBM weight-bandwidth and `40`-layer ICI latency bound at **`~71.0 tok/s` on `v5e-8`** (`14.08 ms/step`) and **`~72.5 tok/s` on `v6e-8`** (`13.79 ms/step`).

On a TPU `128×128` (`v5e`) or `256×256` (`v6e`) systolic MXU, **multiplying `8` tokens against a weight matrix costs virtually the exact same HBM weight read and MXU wave time as multiplying `1` token**. Psionic exploits that systolic slack with a three-tier speculative stack (`RC-08` + `IE-19`):

1. **On-Device `TP=8` `DFlash2` Parallel Block Drafter (`@q4s_dflash_draft` + `@q4s_verify_b1_k7`):**
   - Unlike autoregressive drafters (`MTP` / `EAGLE`) that pay `K` sequential draft steps, `DFlash2` is a **`5`-layer parallel block drafter** (`TP=8` sharded, `~95 MiB/chip`, backed by a `2048`-slot sliding-window KV ring) conditioned on multi-layer target hidden-state taps (`last_ver_dft` `[8, 10240]` `bf16` kept entirely on-device).
   - In **one** parallel forward pass, `@q4s_dflash_draft` proposes **`K = 7` future tokens simultaneously**.
   - `@q4s_verify_b1_k7` verifies the current token plus all `7` draft tokens (`8` positions total) in a **single** `40`-layer target pass—handling both `10` causal QSA attention layers and `30` Gated DeltaNet recurrent layers with exact prefix-accept state commit (`a + 1` tokens emitted per round, **`0` distribution drift / `100%` greedy parity**).
2. **Hybrid Host Seed Clamping (`AST N-Gram` + `<tool_call>` XML Scaffold → `DFlash2`):**
   - Before launching `@q4s_dflash_draft`, `TpuToolScaffoldDrafter` (JSON schema / XML `<tool_call>` structure) and `TpuSlotNgramDrafter` (rolling-hash suffix table over prompt + generated context) check for deterministic `m`-token continuations (`1 <= m <= 7`).
   - Any matched prefix slots `0..m-1` clamp directly into `DFlash2`'s input block while `DFlash2` predicts the remaining `7 - m` tokens on TPU.
3. **`#authority` Batch-Adaptive Gear Shifting (`tpu_q4_select_spec_mode_v2`):**
   - `B = 1`: `DFlash2 K=7` + host N-gram/tool seed clamping.
   - `B = 2..4`: `blk.40` `MTP K=2` + N-gram (`@q4s_verify_b2_k2` / `@q4s_verify_b4_k2`).
   - `B >= 8`: `K = 0` pure throughput mode (`0` wasted speculative FLOPs once MXU tiles are naturally filled across concurrent users).

---

## 4. Round-3 StableHLO MXU Roofline Kernels (`RC-07` & `RC-08`)

Three compiler-level StableHLO upgrades in `v0.4.0` ([`psionic@7bc5bb43`](https://github.com/OpenAgentsInc/psionic/commit/7bc5bb43704c0db4bfa48eb17c865c20b7893a39)) unlocked both fast `T=8` verification and `B=128..256` / long-prefill scaling:

### 4.1 Token-Compacted `[EL=32, Cap, D]` MoE with Zero-Drop Overflow Tail (`RC-07`)
In naive StableHLO MoE, looping over `EL = 32` local experts at `N >= 8` and multiplying all `[N, 2048]` tokens whenever `>= 1` token routes to an expert wastes up to **`32×` redundant MXU FLOPs** (and materializes `i8 → bf16` weights on the VPU).

Psionic replaces dense expert loops at `N >= 8` with **exclusive-prefix-sum token compaction** into fixed-capacity `[32, Cap, 2048]` buckets (`Cap = min(N, max(16, ceil(1.75 * N * 8 / 256)))` → **`8×` fewer MXU FLOPs at `N=128`**, **`16×` fewer at `N=256`**, **`18.3×` fewer at `pp2048`**):
- Quantized expert tensors (`i8`, Trillium `i4` group-128, or `f8E4M3FN`) feed directly as the RHS of `stablehlo.dot_general` against `bf16` activations accumulating into `f32` (`0` VPU `bf16` weight expansion).
- **Zero-Drop Adversarial Overflow Tail:** `max_expert_count = reduce_max(counts[0..31])` guards a `stablehlo.if(max_expert_count > Cap)` branch. Normal Zipfian routing takes the zero-cost `false` path; skewed or adversarial routing (`100%` of tokens hitting a single expert) runs a bounded `stablehlo.while` window `[base, base + Cap)` so **`0` routed tokens are ever dropped** (`max_abs_err <= 1.19e-7` vs `FP32` reference).

### 4.2 Chunkwise `WY-64` Parallel Gated DeltaNet Prefill (`RC-08`)
`30` of `Qwen4-35B-A3B`'s `40` layers update a `[128 × 128]` Householder-decay recurrent state per head:

$$S_t = \gamma_t S_{t-1}(I - \beta_t k_t k_t^\top) + \beta_t v_t k_t^\top$$

Stepping token-by-token during prefill starves the TPU MXU (`< 3%` utilization). `q4s_emit_gdn_fn(..., is_prefill = true)` factorizes `B_chunk = 64` tokens at a time via the **UT-transform `WY` representation**, solving the `[64 × 64]` strictly lower-triangular `(I + A)^{-1}` system on-device and advancing `[128 × 128]` states across `1,024`–`2,048` token chunks via batched MXU `stablehlo.dot_general` (`3,132 tok/s` `pp1024` on `v5e-8`; `5,008–5,934 tok/s` `pp2048` on Trillium `v6e-8`).

### 4.3 2-Stage Strided Tournament `@q4s_head` & Verifiable `OACI` `IR7` Receipts
Instead of sorting all `31,040` vocabulary logits per chip (`O(V \log^2 V)` VPU comparator network), `@q4s_head` pads `[N, 31040] → [N, 243, 128]` and runs an `O(V)` parallel `128`-lane strided tournament reduction (`argmax` + `K_local = 16` per chip = `128` global candidates across `TP=8`). Those `128` global `(token_id, logit)` pairs feed Psionic's **OACI `IR7` SHA-256 top-128 logit commitment** and **`0x0301` post-quantum (`ML-KEM-768` + `X25519` + `SHRINCS`)** sealed inference envelopes.

---

## 5. Live End-to-End Benchmarks (Real Internet HTTPS SSE vs. In-Process Microbench)

### 5.1 Live Public HTTPS SSE Stream (`v5litepod-8`, `us-south1-a` → Remote Client, `1.00×` Wall Clock)

Measured end-to-end from a remote macOS client over public TLS 1.3 (`POST /v1/chat/completions`, `stream: true`, `temperature: 0`, `Qwen4-35B-A3B` + `v15_L11_24` surgical LoRA, `DFlash2 K=7` + N-gram enabled):

| Run | Workload | Output Tokens | Client TLS TTFT | Decode Wall Time | Live Decode `tok/s` | End-to-End `tok/s` (incl. WAN TTFT) |
|---|---|---:|---:|---:|---:|---:|
| **1** | **Novel TypeScript code** (`LRU` cache + doubly-linked list + 6 unit tests, `enable_thinking: false`, zero prompt copy-paste) | `512` | `298.7 ms` | `2.175 s` | **`235.4 tok/s`** | `207.0 tok/s` |
| **2** | **Novel reasoning + code** (`<think>` enabled + TypeScript binary search + Vitest suite) | `384` | `1,284.4 ms` | `1.643 s` | **`233.7 tok/s`** | `131.2 tok/s` |
| **3** | **Code rewrite / refactor** (C `RingBuffer` rewrite adding `ring_peek`, where prompt N-gram + `DFlash2` both hit) | `256` | `569.4 ms` | `0.925 s` | **`276.7 tok/s`** (`392.7 tok/s` localhost SSE) | `171.3 tok/s` |

### 5.2 Note on In-Process `--bench` Numbers (`439 tok/s` `v5e-8` / `627 tok/s` `v6e-8`) vs. Real Prompts
In `qwen4-tpu-serve.cc`'s built-in `--bench` microbenchmark (`[bench-spec] DFlash2 K=7 B=1`), the synthetic prompt instructs the model to rewrite an existing C struct verbatim (`98.2%` draft acceptance = `7.88 / 8.00` tokens/round in-process without HTTP/SSE framing), which prints `439.4 tok/s` on `v5e-8` and `627.3 tok/s` (`12.55 ms/round`) on Trillium `v6e-8` (`moe-int4`).

**Always separate prompt-copy microbenchmarks from novel generation:**
- **Novel code / `<think>` reasoning (`0%` prompt copy, pure neural `DFlash2 K=7`):** **`234–235 tok/s`** live HTTPS SSE today on `v5e-8` (`~3.3×` over `71 tok/s` `T=1`), projecting to **`~310–335 tok/s`** over SSE on Trillium `v6e-8` (`moe-int4`, `12.55 ms/round`).
- **High-overlap file edits / refactors:** **`277–393 tok/s`** over SSE on `v5e-8` (up to `439–627 tok/s` raw device ceiling when unchanged spans copy directly from context).
- **High-concurrency throughput (`K=0`, token-compacted `[EL=32, Cap=16, D]` MoE):** **`1,138.5 agg tok/s`** at `B=128` on `v5e-8` and **`1,917–2,194 agg tok/s`** at `B=256` on Trillium `v6e-8` (`moe-int4`, `16.67 / 31.25 GiB` HBM/chip).
