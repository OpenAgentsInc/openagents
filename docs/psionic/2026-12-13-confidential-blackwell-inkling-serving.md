# Zero-Python Confidential Blackwell Serving: `Inkling-2-Mini` at 125–687 tok/s Live Single-User SSE (`AMD SEV + NVIDIA CC: ON`)

**Date:** 2026-12-13  
**Engine:** `psionic-inkling-serve` ([`OpenAgentsInc/psionic@08e722eb`](https://github.com/OpenAgentsInc/psionic/commit/08e722ebd5c3766a79c28e86e8b2a8b98a9fc7a3), `#1253`, zero Python)  
**Hardware:** Single `NVIDIA RTX PRO 6000 Blackwell Server Edition` (`96 GiB` GDDR7, `sm_120a`) on GCP Confidential VM (`g4-standard-48`, **`AMD SEV + NVIDIA CC: ON`**)  
**Source Code:**
- `#authority` Loop, Draft-Tree Coalescing & Speculation Policy: [`psionic/lib/inkling-loop.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/inkling-loop.coax)
- `sm_120a` (`NVFP4` + `MXFP8`) & Node-Collapsed CUDA Kernels: [`psionic/lib/inkling/kernels-cuda.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/inkling/kernels-cuda.coax)
- CUDA Megagraph, `80 MiB` L2 Persistence & `DSpark` Runtime: [`psionic/platform/inkling-cuda.c`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/platform/inkling-cuda.c)
- Native C11 OpenAI `/v1/chat/completions` & `/v1/responses` SSE Server: [`psionic/platform/inkling-serve.c`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/platform/inkling-serve.c)
- Full RC-10 Roofline & Parity Benchmark Ledger: [`psionic/docs/serving/inkling2-mini-l2-varloop-benchmarks.md`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/docs/serving/inkling2-mini-l2-varloop-benchmarks.md)

---

## 1. What Is Running

`psionic-inkling-serve` serves **`Inkling-2-Mini`** (`26.4B` total parameters, `128`-expert MoE, recurrent looped architecture with `6` entry + `3 × 12` looped middle + `6` exit = **`48` effective transformer layers**) plus its **`508 KiB` surgical `Null(U)` coding LoRA** (`Inkling-2-Mini-Surgical-L6-17.gguf`) and **`233 MiB` `DSpark` neural drafter** (`mtp.safetensors`) directly on a single **Confidential Blackwell GPU (`AMD SEV + NVIDIA CC: ON`)** with **zero Python, zero PyTorch, zero TensorRT-LLM, and zero vLLM**.

```text
Coax (.coax) ──► Verified CUDA / PTX (sm_120a, 145 kernels, 0 B spills) ──► cuGraph Megagraph (nb = 1..32)
                                                                                  ▲
Client HTTP SSE ◄── Single Native C11 Binary (psionic-inkling-serve, 1.5 MiB) ────┘
```

1. **Coax → PTX Bundle (`inkling-kernels-cuda.ptxb`, `12 MiB`):** `psionic/lib/inkling/kernels-cuda.coax` compiles `145` CUDA kernels for `sm_120a` (`ptxas` verified **`0 B` stack frame, `0 B` spill stores, `0 B` spill loads** across every kernel).
2. **Confidential Computing Hardware Isolation:** Both host CPU memory encryption (**`AMD SEV`**) and GPU TEE isolation (**`NVIDIA CC status: ON`**, **`Confidential Compute GPUs Ready state: ready`**) remain enabled throughout the live run.
3. **`#authority` Mutation-Verified Speculation Policy:** Draft-tree coalescing (`inkling_draft_tree_coalesce`), adaptive `DSpark` + N-gram budget gating, and lossless prefix-accept verification live in `#authority` Coax (`inkling-loop.coax`: `190` mutants generated, `0` survived).

---

## 2. Exploiting Looped Weights on Blackwell `sm_120a`

Because `Inkling-2-Mini` executes its `12` middle layers (`L6..L17`) **`3` times per token**, a naive decode engine pays full GDDR7 weight reads three times on every token. Psionic exploits Blackwell's `128 MiB` L2 cache and `sm_120a` Tensor Cores via four load-time transformations (total VRAM plan **`17.0 GiB / 96 GiB`**):

1. **`80.00 MiB` L2 Persistence Pin (`hitRatio = 1.0`):** Pins the `3×`-looped `L6..L17` dense `QKV+O` projections and `508 KiB` `Null(U)` LoRA matrices in Blackwell's hardware L2 persistence window (`psionic_rc10_l2_pinned_bytes = 83,886,080`), serving loops 2 and 3 directly from on-die L2 rather than off-chip GDDR7.
2. **Load-Time `sm_120a` `MXFP8` Dense & `NVFP4` Block-16 MoE Repack:**
   - Dense `Q8_0` attention projections repack to `sm_120a` `MXFP8` (`655 → 636 MiB`, Programmatic Dependent Launch `pdl=1`).
   - `128`-expert `IQ4_NL` MoE matrices repack to native `sm_120a` `NVFP4` block-16 Tensor Core layout.
   - Loop controller weights repack `F32 → BF16` (`108 → 54 MiB`, `-50%` DRAM bandwidth).
3. **Zero-Recapture Bucketed CUDA Graphs:** `15` verify graphs across `nb = 1..32` capture lazily on first encounter and replay with **`0` recapture stalls** (`psionic_rc10_graph_recapture_stalls_total = 0`).

---

## 3. Breaking the `AMD SEV + NVIDIA CC: ON` GSP Dispatch Floor (`RC-10 Box-2`)

Under `NVIDIA CC: ON`, every GPU kernel node inside `cuGraphLaunch` traverses NVIDIA's GSP SPDM AEAD command-submission path (`~14–20 µs` per node). Across `48` effective layers, an uncollapsed graph incurs a **`~9.5–11.5 ms` fixed TEE dispatch floor** even when actual `sm_120a` Tensor Core compute is only `~4.5 ms`.

In `OpenAgentsInc/psionic#1253` (`08e722eb`), Psionic collapsed per-layer launch overhead and tiled all `sm_120a` verify kernels (`ink_tc120_mxfp8_proj_nb8_sk`, `ink_tc120_mxfp8_gemm_nb8_sk`, `ink_tc_dvr_f32_nb16`, `ink_tc_ctrl_gate[_bf16w]_nb16_sk`) cleanly across `nb = 1..32`:

| Verify Batch `nb` (`AMD SEV + NVIDIA CC: ON`) | Step Latency (`ms/step`) | Marginal Compute per Extra Token | Theoretical Verify Ceiling (`tok/s`) |
|---:|---:|---:|---:|
| `1` | `10.65 ms` | — (TEE GSP floor) | `93.9 tok/s` |
| `4` | `13.43 ms` | `+0.93 ms/tok` | `297.8 tok/s` |
| `8` | `15.71 ms` | `+0.57 ms/tok` | `509.2 tok/s` |
| `16` | `20.22 ms` | `+0.56 ms/tok` | `791.4 tok/s` |
| `24` | `23.35 ms` | `+0.39 ms/tok` | `1,027.9 tok/s` |
| **`32`** | **`26.27 ms`** | **`+0.37 ms/tok`** | **`1,218.3 tok/s`** |

Verifying **`32` candidate tokens** in a single `48`-layer forward pass costs only **`2.47×`** the latency of verifying `1` token (`26.27 ms` vs `10.65 ms`), turning Confidential Blackwell into a `> 1,200 tok/s` single-stream verifier whenever the hybrid drafter (`AST N-gram` + `DSpark` neural drafter) supplies accurate candidate tokens. Every accepted token is verified against the exact full `48`-layer target model with **`100%` greedy SHA-256 parity** (`--varloop-lossless`).

---

## 4. What Is in the Live `1.00×` Wall-Clock Video

Recorded live from macOS over SSH port-forward (`POST /v1/chat/completions`, `stream: true`, `temperature: 0`, `1,379` CDP frames, `22.98 s` wall clock → `23.03 s` MP4) against a fresh ephemeral GCP Confidential Blackwell VM (`oa-conf-g4-rc10-vid`, `us-central1-c`, `batch = 1`, one single user streaming four coding tasks back-to-back):

| Run | Workload (`batch = 1`, single-user SSE) | Output Tokens | Server Prefill | Client TTFT* | Decode Wall Time | Client Live Decode `tok/s` (Server `tok/s`) | Greedy SHA-256 Parity |
|---|---|---:|---:|---:|---:|---:|---|
| **1** | **Cold Novel C11** (`ringbuf.h` lock-free SPSC ring buffer, `reasoning_effort: "none"`, Pass 1, zero overlap) | `256` | `70 ms` (`80` tok) | `884.5 ms` | `2.053 s` | **`124.7 tok/s`** (`121.1`) | `489824a89ae5` (baseline) |
| **2** | **Cold Novel TypeScript + `<think>`** (binary search + Vitest suite, `reasoning_effort: "low"`, Pass 1) | `384` (`20` think) | `80 ms` (`41` tok) | `1,648.8 ms` | `4.161 s` | **`92.3 tok/s`** (`95.4`) | `0dde9b3f1cd7` |
| **3** | **Cold Single-Turn IDE AST Patch** (`Effect` v4 `MetricsClient` retry refactor, `reasoning_effort: "none"`, Pass 1, zero prior turns) | `320` | `314 ms` (`419` tok) | `1,912.4 ms` | `0.778 s` | **`411.4 tok/s`** (`427.9`) | `1eb7d218ab37` |
| **4** | **Warm Multi-Turn Session (`Pass 2`, `nb = 32` megagraph)** (`ringbuf.h` SPSC repeated in warm session) | `256` | `67 ms` (`80` tok) | `1,611.6 ms` | `0.373 s` | **`686.9 tok/s`** (`667.9`) | **`EXACT` (`489824a89ae5` == Run 1)** |

*\*Server prefill took `67–314 ms`; the extra `~0.8–1.5 s` in Client TTFT on this cold-server recording is one-time lazy CUDA graph capture (`psionic_rc10_graph_captures_total = 15`, `0` recapture stalls across `517` replays) plus cross-country SSH RTT (`us-central1-c` ↔ macOS). Once all `15` graphs are warm, localhost TTFT is `73–257 ms` (`E2E 380–558 tok/s`).*

**Live `/metrics` & process receipt captured immediately after Run 4 (`oa-conf-g4-rc10-vid`, deleted after recording):**
- Host RSS: `17,546,116 KiB` (`16.73 GiB`), VRAM plan `17,014 MiB` (`16.62 GiB`)
- `psionic_rc10_sm120_fp4_fp8_active = 1`
- `psionic_rc10_l2_pinned_bytes = 83,886,080` (`80.00 MiB`, `hitRatio = 1.0`)
- `psionic_rc10_graph_captures_total = 15`, `psionic_rc10_graph_replays_total = 517`, **`psionic_rc10_graph_recapture_stalls_total = 0`**
- `psionic_rc10_spec_rounds_total = 142`, `psionic_rc10_spec_accepted_total = 733 / 1,543`, `psionic_rc10_ngram_proposals_total = 58` (`725` drafted)

---

## 5. Honest Audit: What the `>= 550 tok/s` (`653–687 tok/s`) Number Means

**Is it a single person coding?** **Yes.** Every number above is `batch = 1` — one user, one HTTP SSE connection, zero multi-user batching, and `100%` lossless greedy GPU verification (`Run 4` produces the exact same SHA-256 `489824a89ae5` as `Run 1` token for token).

**Does a single developer see `650+ tok/s` on brand-new code written from scratch?** **No — always separate three real coding regimes:**

1. **Brand-new novel code from scratch (`0%` prompt/session overlap, pure neural `DSpark` drafting — Runs 1 & 2):**
   - **`118–127 tok/s`** (`124.7 tok/s` live in Run 1; `92.3 tok/s` with `<think>` in Run 2) vs. `85–91 tok/s` unspeculated `T=1`.
   - When every token is genuinely novel, `DSpark` (`K = 3..4`) provides a `~1.3–1.4×` lossless speedup over the `10.65 ms` `NVIDIA CC: ON` TEE floor.
2. **Cold single-turn IDE file edit / AST refactor (`Pass 1` / `--zdr`, zero prior turns — Run 3):**
   - **`411–419 tok/s`** (`411.4 tok/s` live in Run 3; `418.95 tok/s` under strict `--zdr`), **`~4.8×`** faster than `85.6 tok/s` unspeculated `T=1`.
   - Real IDE edits include the existing file in the prompt; prompt AST N-gram + `DSpark` draft unchanged spans and signatures while the `sm_120a` megagraph verifies `8..32` tokens per pass.
3. **Warm multi-turn coding session / repeated codebase boilerplate (`Pass 2`, cross-turn session N-gram + `nb = 32` megagraph — Run 4):**
   - **`599–687 tok/s`** (`686.9 tok/s` live in Run 4; `653.37 tok/s` / `599.09 tok/s` in the Box-2 ledger).
   - When the session N-gram cache matches code patterns from earlier turns in the same session, the `nb = 32` `sm_120a` megagraph verifies `32` tokens every `26.27 ms` (`1,218 tok/s` ceiling), proving the GPU verify engine itself sustains `> 550–687 tok/s` end-to-end over live SSE even inside `AMD SEV + NVIDIA CC: ON`.

**Bottom line:** On Confidential Blackwell (`AMD SEV + NVIDIA CC: ON`), a single developer editing real files gets **`~125 tok/s`** on completely novel greenfield code, **`~411–419 tok/s`** on cold first-turn IDE edits (`--zdr` safe), and **`~600–687 tok/s`** on warm multi-turn sessions — all at `batch = 1` with `100%` bit-exact lossless greedy parity.
