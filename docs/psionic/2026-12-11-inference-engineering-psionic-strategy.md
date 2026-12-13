# Psionic & OpenAgents Inference Engineering Strategy (Round 2 Master Spec)

**Date:** 2026-12-11 *(Updated 2026-12-12: `19 / 20` Round-2 issues shipped & closed, [`psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236) finishing on H100 — see [Round-3 Roofline Closure Plan (`RC-01`–`RC-12`)](./2026-12-12-round3-roofline-closure-plan.md) for the next `2×–6×` kernel/graph speedup program)*  
**Status:** Round-2 Almost Complete (`19/20` Shipped) → Superseded for Next-Wave Kernel Speedups by [`2026-12-12-round3-roofline-closure-plan.md`](./2026-12-12-round3-roofline-closure-plan.md)  
**Program Tracking Epics:** [Master Epic (`openagents#14655`)](https://github.com/OpenAgentsInc/openagents/issues/14655) · [Wave 1 (`#14651` · CLOSED)](https://github.com/OpenAgentsInc/openagents/issues/14651) · [Wave 2 (`#14652` · CLOSED)](https://github.com/OpenAgentsInc/openagents/issues/14652) · [Wave 3 (`#14653`)](https://github.com/OpenAgentsInc/openagents/issues/14653) · [Wave 4 (`#14654`)](https://github.com/OpenAgentsInc/openagents/issues/14654)  
**Primary Source Material:** Philip Kiely, *Inference Engineering* (Baseten Books, January 2026, 259 pp., Ch. 0–7 + Appendices A–B)  
**Audited Baselines:**
- `OpenAgentsInc/openagents` `origin/main` (`28e366b4b3`, including `9949f84373` per-tenant salted cache + batched prefix-cache fixes, M2/M4 dual-mode Cloud TPU fleet, and `v14_c5_gdn_svd32_L11_24` Spellbreaker receipts)
- `OpenAgentsInc/psionic` `main` (`9b32a83b`, `#1222`–`#1225` CUDA `sm_90` occupancy, multi-slot CUDA Graphs, 32-slot serve, `Q8S` dense repacking + zero-Python Cloud TPU INT8-MoE + `TP=8` `B=1..128` serving & M2 `< 35s` mode supervisor)
- Live On-Demand Cloud TPU Fleet (`psionic-qwen4-tpu-serve`, `Qwen4-35B-A3B` + `v14_c5_gdn_svd32_L11_24` LoRA):
  - `oa-serve-us` (`us-south1-a`, `v5litepod-8`, `128 GiB` HBM, `$11.33/hr`): **`1,919.8 agg tok/s` (`$1.639 / 1M` steady) / `1,696.0 agg tok/s` (`$1.856 / 1M` E2E HTTP)** at `B=128`, `105.6 tok/s` `B=1` (`19.4 ms` short TTFT), `3,332.6 tok/s` prefill
  - `oa-serve-asia` (`asia-northeast1-b`, `v6e-8`, `256 GiB` HBM, `$25.92/hr`): **`3,238.5 agg tok/s` (`$2.223 / 1M` steady) / `2,180.4 agg tok/s` (`$3.302 / 1M` E2E HTTP)** at `B=128` (`max_ctx=32768` at `B=64`), `142.8 tok/s` `B=1` (`13.3 ms` short TTFT), `4,893.9 tok/s` prefill, plus `< 35s` (`33.29s`) M2 `TRAIN <-> SERVE` spillover flip
- Live Confidential Cloud node `oa-conf-h100-us-1` (`a3-highgpu-1g`, Intel TDX + NVIDIA H100 80 GB HBM3 CC `ON`, `Qwen4-35B-A3B-Q4_K_M` + `mtp-Q4_0` + `v11a_champion` → upgrading to `v14_c5_gdn_svd32_L11_24`, `1M` ctx, `--max-slots 32`, `--zdr`)
- Benchmarked Blackwell target `g4-standard-48` (`NVIDIA RTX PRO 6000 Blackwell 96 GB`, `sm_120`) & Local Apple Silicon (`M5 Max 128 GB`) / Consumer CUDA (`RTX 4080`/`5090`)

**Companion Documents:**
- [**Psionic Round-3 Roofline Closure Plan (`RC-01..RC-12`: How We `2×–6×` `tok/s` From Post-Round-2 Today)**](./2026-12-12-round3-roofline-closure-plan.md)
- [**The "One Organism" Master Roadmap (`OO-01..OO-22` Unified Cloud + Swarm + Tassadar Execution Order & Issue Specs)**](./2026-12-11-one-organism-unified-roadmap.md)
- [Psionic Hybrid Cloud & Swarm Architecture Audit (Mesh-LLM, Tassadar & DiLoCo)](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md)
- [Psionic vs. Spellbreaker (`Qwen4-35B-A3B` Full-N `BF16` & `Q4_K_M` Head-to-Head)](../research/2026-12-09-psionic-vs-spellbreaker-qwen4.md)
- [Psionic Multi-Region TPU Fleet: Dual-Mode Inference & Spare-Capacity Training Spec (`B=1..128` Live Benchmarks)](../research/2026-12-10-psionic-tpu-fleet-dual-mode-scheduling-spec.md)
- [Confidential H100 (`TDX + CC`) Concurrency Benchmark](./2026-12-10-confidential-h100-concurrency-benchmark.md)
- [Qwen4-35B-A3B Local Acceleration Spec](../desktop/2026-12-04-qwen4-psionic-acceleration-spec.md)
- [RTX PRO 6000 Blackwell Audit & Optimization Plan](../desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md)
- [Confidential H100 TDX + Psionic Runbook](../googlecloud/confidential-h100-tdx-psionic-runbook.md)
- [GCP Provisioning & Hosting Master Plan (Audio + Custom Models)](../googlecloud/2026-12-10-provisioning-and-hosting-master-plan.md)

---

## 0. Executive Summary & Strategic Thesis

OpenAgents has crossed the first major threshold in inference engineering: our zero-Python **Psionic** runtime now serves `Qwen4-35B-A3B` (with `1,048,576` context, multi-slot batching up to `32` concurrent streams, surgical Behavioral Surgery LoRAs, hardware-attested Intel TDX + NVIDIA H100 Confidential Compute, and multi-engine real-time voice audio) end-to-end across Desktop, Web, and Confidential Cloud.

However, measuring our live fleet against the first-principles physics and production playbook in Philip Kiely's *Inference Engineering* reveals that we are still leaving **3×–10× performance and cost efficiency on the table**:

1. **Prefill Compute Utilization Is ~6–15% of Silicon Roofline:** Our H100 80 GB CC node prefills at `~1,270–3,900 tok/s` (`2,226 ms` cold TTFT on a `2.3K`-token prompt; `20.4 s` at `C=8`) against a `> 20,000–30,000 tok/s` Hopper FP8/BF16 Tensor Core roofline. On RTX PRO 6000 (`sm_120`), prefill is `2,954–3,922 tok/s` (`~10–15%` of Blackwell compute).
2. **Decode Memory-Bandwidth Utilization Is ~18–35% of Roofline:** Measured H100 CC HBM3 bandwidth is `2,977.3 GB/s` (full native speed inside NVIDIA CC), yet base `C=1` decode runs at `125.4 tok/s` (`111.6 tok/s` with `v11a_champion` LoRA), and peak `C=32..64` aggregate output plateaus at `208–221 tok/s` drawing only `292 W / 700 W` (`$6.57 / 1M` output tokens at `$5.23/hr` Flex-Start). On RTX PRO 6000 (`1,461 GB/s` sustained), default `Q4_K_M`/`Q8_0` decode runs at `95–101 tok/s` (`~18%` of bandwidth).
3. **Long-Context & Multi-Turn Cache Cliffs Remain:** We just fixed 5 compounding batched prefix-cache bugs (`0% → 98.1%` cache hit on tool steps, `13.1 → 86.9 tok/s` under `C=2` load), **but** `Q4_SNAP_KV_MAX_TOK` is still hardcoded at `32,768` tokens, host-RAM (`G2`) and NVMe (`G3`) prefix tiering do not yet exist for cloud multi-tenant serving, and client-side context mutations (such as mid-session `get_dynamic_tools` schema dumps) can silently break prefix cache continuity.
4. **Dynamic LoRA Currently Breaks CUDA Graph Capture & Fused QKV:** Whenever `n_lora_binds > 0` (`v11a_champion`), `qwen4-cuda.c` disables CUDA Graphs and fused QKV paths, imposing an avoidable `15–25%` decode penalty on our flagship confidential model.
5. **Production Infrastructure Is Still Single-Node:** `oa-conf-h100-us-1` is a single 7-day-capped `FLEX_START` VM with manual Day-6 renewal, no multi-replica KV/LoRA-aware router, no Prometheus/Grafana P50/P90/P99 latency observability, and no automated shadow-traffic regression harness.

### The Two Core Laws of Inference Engineering (Applied to Psionic)

Every decision in this strategy derives from two overarching laws distilled from *Inference Engineering*:

1. **The Constraint Law (Ch. 1 & Ch. 5):** *"The more constraints you can introduce into your inference system, the better performance you will achieve."* General-purpose serving engines (vLLM, SGLang) must support hundreds of arbitrary architectures in Python. OpenAgents controls the **vertical stack**—our exact models (`Qwen4-35B-A3B`, `Inkling 2`, `Cohere Transcribe`, `Kokoro-82M`, `Orpheus-3B`, `CSM-1B`), our exact agent harness (`packages/agent/`), our exact surgical LoRA layout (`86.25 MiB` orthogonal cartridges), our exact `1M`-context hybrid GDN+QSA memory geometry, and our own zero-Python C/Coax/PTX runtime. Every constraint we lock across client + gateway + engine converts directly into lower P99 latency and lower `$/1M` tokens.
2. **The Scale-Unlocks-Techniques Law (Ch. 0, Ch. 4, Ch. 5, Ch. 7):** Optimization techniques have strict volume and model-size thresholds. Prematurely adopting `xPyD` disaggregation or multi-node `TP/EP` below `100M–1B tok/day` or `<100B` models wastes GPUs and engineering time. Conversely, mastering **single-node roofline saturation + prefix caching + dynamic batch-aware speculation + LoRA graph capture + KV-aware multi-replica routing** first yields `5×–10×` gains immediately and sets up clean scale triggers later.

### Round-2 Target Envelope (Empirical Today vs. Target End of Round 2)

| Hardware / Workload | Metric | Verified Today (`2026-12-11`) | Wave 1 (Days 1–5) | Wave 2–3 (Weeks 2–5) | Wave 4 (Weeks 5–8) |
|---|---|---:|---:|---:|---:|
| **Cloud TPU `v5litepod-8` (`oa-serve-us`, `$11.33/hr`)** | `B=1` / `B=128` Agg Decode (`v14_c5`/`v15`, INT8-MoE + `TP=8`) | **`105.6` / `1,919.8 tok/s` (`$1.64 / 1M` steady, `$1.86 / 1M` HTTP)** | **SHIPPED (`G1+G2` 128 GiB Pool: `14.7–24.5 ms` G2 restore / `34.2–44.5 ms` TTFT on `16K–32K` @ `99.8–99.9%` hit; `0.0s` multi-LoRA bank; `/metrics`; `OO-06` `exec-vm-v1`)** | **`220–260` `B=1`** *(adaptive MTP/N-gram)* | **`oa-fleet-router` US-primary + overnight backfill** |
| **Cloud TPU `v6e-8` (`oa-serve-asia`, `$25.92/hr`)** | `B=1` / `B=128` Agg Decode (`v14_c5`, `32K` ctx capable) | **`142.8` / `3,238.5 tok/s` (`$2.22 / 1M` steady, `$3.30 / 1M` HTTP)** | **`< 35s` (`33.3s`) M2 `TRAIN <-> SERVE` Flip** | **`260–320` `B=1`** *(adaptive MTP/N-gram)* | **24/7 `TRAIN_PRIMARY` + `< 35s` US spillover** |
| **Confidential H100 80 GB CC** (`Qwen4-35B-A3B` + `v14_c5` / `v11a`) | `C=1` Perceived Decode (`tok/s`) | `111.6` *(LoRA)* / `125.4` *(base)* | **`150–185`** *(merged `v14_c5` / LoRA-graph)* | **`220–320`** *(FP8 + adaptive MTP/N-gram)* | **`350–500+`** *(DFlash2 `B=8`)* |
| **Confidential H100 80 GB CC** | Cold Prefill Throughput (`tok/s`) | `~1,270–3,900` | `~4,500–6,000` | **`20,000–30,000+`** *(Hopper `wgmma` FP8 + TMA)* | **`25,000–35,000+`** |
| **Confidential H100 80 GB CC** | Warm Multi-Turn Cache Ceiling | `32K` (`98.1%` hit `<32K`, `0%` `>32K`) | **`262K` (`G1+G2` host RAM pool)** | **`512K–1M` (`G1+G2+G3` NVMe)** | **Multi-replica KV-aware routed** |
| **Confidential H100 80 GB CC** | Peak Aggregate Output (`C=16..32`) | `208–221 tok/s` (`$6.57 / 1M`) | `300–400 tok/s` (`~$3.80 / 1M`) | **`700–1,200 tok/s` (`~$1.20–$2.10 / 1M`)** | **Multi-zone auto-scaled pool** |
| **Confidential RTX PRO 6000 96 GB** (`g4-sev`, `$2.55/hr`) | `C=1` Decode / Coding Spec (`tok/s`) | `95–101` / `110–112` (`Q4_K_M`/`Q8_0`) | **`320–420` / `550–700`** | **`480–620` / `850–1,050`** *(NVFP4 + PDL)* | **`520–640` / `1,150–1,600+`** *(DFlash2)* |
| **Local Desktop (`M5 Max` / `RTX 5090`)** | Cold Turn-1 TTFT / Coding Spec | `5.6–7.3 s` / `62–125 tok/s` | **`< 120 ms`** *(mmap warm)* / **`180–460 tok/s`** | **`300–980 tok/s`** *(N-gram + AST + `kv_q8`)* | **Unified local+cloud router** |
| **Voice Stack (`Cohere STT` + `Kokoro`/`Orpheus`/`CSM`)** | Live STT / TTS TTFB (P95) | `~195–264 ms` *(dev M5 Max)* | Co-located GCP L4/G4 WebSocket | **`< 180 ms` STT / `< 150 ms` TTS** (FP8 + `15 ms` SNAC batch) | **Independent MIG/L4 autoscaling** |

---

## Part I — Complete Lessons, Principles & Tips from *Inference Engineering* (Ch. 0–7)

This section systematically steps through all 259 pages of Philip Kiely's *Inference Engineering* (Baseten Books, 2026) and captures every actionable lesson, mathematical model, hardware rule, software pattern, and production anti-pattern—mapped directly to OpenAgents and Psionic.

---

### Chapter 0 & Chapter 1: The Three-Layer Stack, Prerequisites, Evals & Metrics

#### 1.1 The Three Layers of Production Inference
Kiely frames complete inference engineering as three tightly coupled layers—no single layer is sufficient alone:
- **Runtime Layer:** Optimizing a single model on a single GPU (or intra-node GPU group): kernels, fusion, batching, KV caching, quantization, speculation, parallelism, disaggregation.
- **Infrastructure Layer:** Scaling beyond one replica: autoscaling, fast cold starts, token/KV/LoRA-aware routing, queueing, multi-region/multi-cloud bin packing, hardware failure recovery, zero-downtime canary deploys.
- **Tooling Layer:** Developer experience at the middle ground between an opaque black box and raw bare metal—repeatable builds, profiling, benchmarking, observability, and cost attribution.

#### 1.2 Shared vs. Dedicated Inference Decision Gate
Switch from shared pay-per-token APIs to dedicated GPU deployments only when driven by at least one of three triggers:
1. **Scale:** Volume is high enough that GPU-hours beat per-million-token pricing.
2. **Specialization:** Custom/fine-tuned/abliterated models (`v11a_champion`, `Sarah-Soul`, `Inkling 2`), strict privacy/TEE guarantees (Intel TDX + NVIDIA CC + `--zdr`), or tight latency/uptime SLAs (`4 nines` vs. `2 nines` on public frontier APIs).
3. **Orchestration:** Multi-model pipelines (ASR → LLM → TTS, or multi-agent swarms) where co-location eliminates inter-provider network hops.

#### 1.3 Workload Specialization Rules
- **Online vs. Offline Split:** Online interactive requests (chat, coding agent, live voice) optimize for **latency** (low TTFT, high perceived TPS, tight P99). Offline batch workloads (evals, document indexing, corpus prep, overnight RLVR sweeps) optimize for **throughput** (large batch sizes, lowest `$/1M` tokens). **Never mix online and offline workloads on the same replica pool or batch configuration**—separate deployments even when serving the exact same model weights.
- **Consumer vs. B2B Posture:** Consumer apps have bursty/viral traffic and prioritize marginal cost and elastic scale; B2B / mission-critical revenue-path products require predictable P99 latency, `>= 99.99%` availability, data sovereignty (regional residency), and strict compliance (`SOC 2 Type II`, `HIPAA`, zero retention).
- **Vertical App Advantage:** Because OpenAgents is an AI-native coding + voice agent platform (not a generic random-prompt API), we know our exact request shapes (multi-turn tool loops, shared system prompts, long code files, XML `<tool_call>` grammars, real-time voice streams) and should aggressively exploit those constraints.

#### 1.4 Model Selection, Evals, Fine-Tuning & Distillation
- **Model size is the #1 performance lever:** All else equal, fewer active parameters always wins on latency and cost. Finding—or fine-tuning—the smallest model that clears your product quality bar beats any runtime hack.
- **Evals are a mandatory prerequisite before optimization:**
  - *Goodhart's Law:* Public leaderboards (MMLU, SWE-bench) are gamed and saturated. Use them only to shortlist models.
  - Build **product-specific evals** targeting your hardest real failures, inspect raw outputs manually ("look at your data"), and lock a **pre-optimization quality baseline** before changing quantization, attention, or speculation.
- **Fine-Tuning vs. Distillation:** Fine-tuning adapts weights to a domain (e.g., Text-to-SQL or our Behavioral Surgery `86.25 MiB` LoRAs) and achieves massive real-world ROI by letting small/mid models beat giant generalist models. Distillation transfers teacher probability distributions (including teacher biases) and sees far less real-world production use except when labs release official small distills (e.g., DeepSeek-R1 distills).

#### 1.5 Metric Rigor (Stop Using Ambiguous Averages)
- **Split the metrics precisely:**
  - **TTFT (Time to First Token):** Driven by compute-bound prefill + queueing + network overhead. Makes chat feel snappy.
  - **Perceived TPS (per-user decode rate)** vs. **Total TPS (system aggregate throughput)** vs. **ITL (Inter-Token Latency):** `ITL = 1000 / Perceived_TPS` (`10 ms ITL = 100 tok/s`).
  - **Total Response Time for Agent Tool Calls:** Individual tokens in a JSON/XML tool call are useless until the entire call finishes; optimize total turn completion time (`TTFT + OSL × ITL`) for agentic steps!
- **Always report percentiles (`P50`, `P90`, `P95`, `P99`), never just mean:** LLM latency is heavily right-skewed. If 1 in 10 turns hangs for 30 seconds, users lose trust even if median latency is 200 ms.
- **Always separate On-GPU Inference Time from End-to-End Time:** If GPU time is fast (`300 ms`) while end-to-end time is slow (`1,400 ms`), stop writing CUDA kernels and fix queueing, gateway hops, TLS handshakes, or client parsing.

> **Psionic & OpenAgents Takeaway (Ch. 0–1):** Our `confidential/psionic-qwen4` deployment hits all three dedicated-inference triggers (custom `v11a_champion` surgery, TDX+CC privacy, multi-step agent orchestration). Next round must enforce hard **P50/P90/P95/P99** SLO tracking split into `gateway_ms`, `queue_ms`, `prefill_ms`, and `decode_itl_ms`, split interactive user traffic from overnight eval/swarm batch traffic, and gate every kernel/quant PR on both product evals (`AgenticPPL`, tool-call schema validity, ReasonParity) and latency percentiles.

---

### Chapter 2: Model Mechanics, Roofline Physics & Attention Optimization

#### 2.1 Why Prefill and Decode Are Fundamentally Different Workloads
- **Tokenization efficiency directly affects end-to-end speed:** Fewer tokens per string means fewer decode passes. Chat template correctness (roles, `<think>`, tool tags) and **structured output via logit biasing** (rather than prompt begging) are mandatory runtime responsibilities.
- **Prefill (Compute-Bound):** Processes the entire input sequence in parallel. Weights are loaded **once** from HBM and multiplied against a large matrix of input tokens (high arithmetic intensity → hits the horizontal **FLOPS ceiling**). Determines **TTFT**.
- **Decode (Memory-Bandwidth-Bound):** Generates one token per forward pass via vector-matrix multiplication (`GEMV`). Entire active weights (+ KV cache) are streamed from HBM for every single token at low batch size (low arithmetic intensity → hits the diagonal **memory bandwidth ceiling**). Determines **TPS / ITL**.
- **Batching shifts decode rightward on the roofline:** Processing `B` requests simultaneously amortizes each weight read across `B` tokens, raising arithmetic intensity until decode eventually approaches the compute ridge point.

#### 2.2 The Roofline Model & Exact Ops:Byte Math
$$\text{Ops:Byte Ratio (Hardware)} = \frac{\text{Peak Dense Tensor Core FLOPS}}{\text{Peak HBM Bandwidth (bytes/s)}}$$

$$\text{Arithmetic Intensity (Kernel)} = \frac{\text{Total FLOPs Executed}}{\text{Total Bytes Read + Written to HBM}}$$

- **H100 SXM Reference (Book Ch. 2.4.1 & Ch. 3.2.1):**
  - `FP16` dense: `989 TFLOPS / 3.35 TB/s = 295 ops/byte`.
  - `FP8` dense: `1,979 TFLOPS / 3.35 TB/s = 591 ops/byte`.
- **Standard Unfused Attention Proof (Book Ch. 2.4.2):** For `N = 4096`, `d = 128`, `FP16`, materializing intermediate `S = QK^T` (`32 MiB`) and `P = softmax(S)` (`32 MiB`) back and forth to HBM yields an arithmetic intensity of **`62 ops/byte << 295`**, proving why naive attention starves Tensor Cores and why IO-aware fusion (FlashAttention) is transformative.
- **Critical Physics Law:** *If a kernel is memory-bandwidth-bound, no compute optimization helps—you must shrink bytes moved (quantization, fusion, KV compression, sparsity) or amortize reads (batching, speculation). If a kernel is compute-bound, you must move to faster Tensor Core precision (`FP8`/`NVFP4`), higher MMA occupancy, or skip redundant compute (prefix caching).*

#### 2.3 Mixture of Experts (MoE) Production Reality
- In single-request local inference (`C=1`), an MoE model like `Qwen4-35B-A3B` (`3B` active out of `35B` total) is extraordinarily fast because only `k` experts touch HBM per token.
- **Production Batching Trap (Ch. 2.2.4):** Under concurrent production batching, different tokens route to different experts, so **almost all `35B` parameters become active simultaneously per step**. This directly explains why our H100 `C=1 → C=32` scaling slowed down per user (`125 → 8.4 tok/s`) until batched MoE GEMM and Expert Parallelism / expert grouping are used!

#### 2.4 Optimizing Attention: Implementation vs. Architecture
1. **Lossless Implementation Improvements** (keep exact $O(N^2)$ math, eliminate HBM round-trips & fragmentation):
   - **FlashAttention 3 (Hopper)** & **FlashAttention 4 (Blackwell):** Hardware-specific tiled SRAM execution using async TMA/data movement; eliminates materializing `S`/`P` to HBM. Massive win for compute-bound prefill and long context.
   - **PagedAttention:** Fixed-size KV blocks via lookup tables; eliminates contiguous allocation fragmentation and enables zero-copy prefix sharing.
2. **Sub-Quadratic Algorithmic / Architectural Variants:**
   - **Sliding Window Attention** ($O(Nw)$), **Gated / Linear Attention**, **Compressed Attention**, **Multi-Latent Attention (MLA)**, and **Hybrid SSM / State-Space Models** (Mamba / Nemotron 3 / **Qwen 4 Gated DeltaNet**).
   - **Why Qwen 4 Is Architecturally Advantaged for Psionic:** `Qwen4-35B-A3B` has **30 Gated DeltaNet (GDN) linear-recurrence layers** (`O(1)` fixed state regardless of sequence length — only `30 MiB` in `BF16`!) and only **10 full QSA attention layers + 1 MTP layer**. That is why Psionic already runs **`1,048,576`-token context** on a single 80 GB H100 with `55 GiB` VRAM to spare! Our job is to make those 10 QSA layers + 40 MoE FFNs fly at hardware roofline.

---

### Chapter 3: Hardware, Memory Hierarchy, Interconnects & Local vs. Cloud

#### 3.1 GPU Compute & Memory Mental Model
- **Three Compute Units per SM:** CUDA Cores (scalars), **Tensor Cores** (Matrix Multiply-Accumulate `D = A × B + C` — the only FLOPS metric that matters for LLM inference), and SFUs (transcendentals like `exp` in softmax).
- **Never read 2:4 Sparse FLOPS on spec sheets:** Production LLM inference is dense by default; always halve sparse marketing numbers to get true dense FLOPS.
- **Precision Scaling:** Halving precision (`FP16 → FP8 → FP4`) roughly doubles Tensor Core FLOPS AND halves memory traffic.
- **On-Chip SRAM vs. Off-Chip HBM:**
  - `L0` (instruction cache per Tensor Core), `L1` / Shared Memory (`256 KB/SM` on H100), `L2` global SRAM (`50 MB` on H100, `128 MB` on RTX PRO 6000 Blackwell).
  - **VRAM Sizing Rule (Ch. 3.1.2):** Provision GPU VRAM for **model weights + at least 50% headroom** for KV cache (more for long context or high batch sizes).

#### 3.2 Datacenter GPU Comparison & Selection Rules

| GPU | Arch | Dense FP8 Compute | VRAM | HBM Bandwidth | Interconnect | Strategic Verdict from Book |
|---|---|---:|---:|---:|---|---|
| **L4** | Ada Lovelace | `242 TFLOPS` | `24 GB` | `300 GB/s` | PCIe (no NVLink) | Cheap workhorse for tiny models (embeddings, STT, Kokoro/TTS, CV). |
| **L40** | Ada Lovelace | `362 TFLOPS` | `48 GB` | `864 GB/s` | PCIe (no NVLink) | **Avoid for LLM inference:** fractional H100 MIG delivers higher compute & bandwidth for the same memory footprint. |
| **H100 SXM** | Hopper (`sm_90`) | `1,979 TFLOPS` | `80 GB` HBM3 | `3.35 TB/s` | `900 GB/s` NVLink | Mature FP8 + TMA + FA3 ecosystem; our live Confidential TDX+CC node today. |
| **H200 SXM** | Hopper (`sm_90`) | `1,979 TFLOPS` | `141 GB` HBM3e | `4.8 TB/s` | `900 GB/s` NVLink | `+43%` decode bandwidth & `+76%` VRAM over H100 — direct decode TPS & KV upgrade. |
| **RTX PRO 6000** | Blackwell (`sm_120`) | Blackwell FP8/FP4 | `96 GB` GDDR7 | `1.6 TB/s` (`1.46` meas.) | PCIe Gen5 | Best single-GPU `tok/s/$` (`$2.55/hr` Flex-Start SEV+CC, 47 GCP zones, `128 MB` L2!). |
| **B200 / B300** | Blackwell (`sm_100`) | `~5 PFLOPS` | `192 / 288 GB` | `Up to 8 TB/s` | `1,800 GB/s` NVLink | New datacenter gold standard: native `NVFP4`/`MXFP4`/`MXFP8` + FA4. |
| **Rubin (2026+)** | Rubin | Next-gen | HBM4 | Next-gen | NVLink + **CPX** | Dedicated **CPX** chip specifically built for compute-bound prefill; paired with **Vera CPU**. |
| **Cloud TPU `v5litepod-8`** | TPU v5e (`TP=8`) | `1.58 PFLOPS` BF16 / `3.15` INT8 | `128 GiB` (`16`/chip) | `6.55 TB/s` agg | Optical/Torus ICI | **Live `oa-serve-us` (`$11.33/hr`):** `$1.64 / $1.86 per 1M` tok at `B=128` (`1,920` steady / `1,696 tok/s` HTTP). |
| **Cloud TPU `v6e-8` (Trillium)** | TPU v6e (`TP=8`) | `7.34 PFLOPS` BF16 / `14.7` INT8 | `256 GiB` (`31.25`/chip) | `13.1 TB/s` agg | Optical/Torus ICI | **Live `oa-serve-asia` (`$25.92/hr`):** `3,239 tok/s` (`$2.22/1M`) + `7.76 s/step` LoRA train (`< 35s` dual-mode flip). |

- **SXM vs. PCIe matters:** Always check instance specs—SXM modules have higher power limits, higher bandwidth, and NVLink/NVSwitch; PCIe cards cannot run efficient multi-GPU TP.
- **Grace / Vera Superchips (`GH200`, `GB200`, `NVL72`):** `900 GB/s` NVLink Chip-to-Chip (C2C) between host ARM CPU RAM and GPU HBM makes **G2 host-RAM KV offloading and dynamic LoRA swapping** nearly an order of magnitude faster than PCIe.
- **Multi-Instance GPU (MIG):** H100/H200/B200 carve into up to **7 compute slices / 8 memory slices** (e.g., 132 H100 SMs → 7 even slices). Use MIG for small 1B–3B models (`Whisper`/`Cohere STT`, `Orpheus-3B`, `CSM-1B`, embeddings) rather than wasting a full H100 or buying an L40.
- **Interconnect Bandwidth Ladder:** Always respect topology ratios:
  $$\text{HBM (3.35–8 TB/s)} \gg \text{NVLink (900–1,800 GB/s)} \gg \text{InfiniBand (400 Gb/s = 50 GB/s)} > \text{Ethernet (100 Gb/s = 12.5 GB/s)}$$

#### 3.3 GPU vs. Cloud TPU Architecture, Unit Economics & Fleet Routing
- **Architectural Relationship — Dynamic SIMT (GPU) vs. Static Systolic Arrays (TPU):**
  - **Datacenter GPUs (`H100`, `RTX PRO 6000 Blackwell`, `B200`):** General-purpose dynamic parallelism across dozens of independent Streaming Multiprocessors (`132 SMs` on H100), each carrying instruction schedulers, warp branch logic, L1 caches, and `16×16` Tensor Cores. GPUs handle irregular control flow natively (ragged batches, paged KV block tables, dynamic sparse routing) and uniquely provide **hardware Confidential Compute (Intel TDX / AMD SEV-SNP + NVIDIA H100/Blackwell CC memory encryption)**, at the cost of cache/scheduler die overhead and expensive NVSwitch chassis (`a3-highgpu-8g`, `~$88/hr` OD) for multi-chip `TP`.
  - **Cloud TPUs (`v5e`, `v6e` Trillium, `tpu7x` Ironwood):** Neural-only ASICs built around giant **Systolic Arrays (`MXU`, `128×128` on `v5e`, `256×256` on `v6e`/`v7x`)**, wide **Vector Units (`VPU`)**, **compiler-managed SRAM (`VMEM`)**, and **on-die optical/torus Inter-Chip Interconnect (`ICI`)**. Zero hardware cache/scheduler bloat delivers **higher FLOPS and aggregate HBM bandwidth per dollar** (`6.55 TB/s` on `v5litepod-8` @ `$11.33/hr`; `13.1 TB/s` & `7.34 PFLOPS` `BF16` on `v6e-8` @ `$25.92/hr`) plus microsecond `TP=8..256` `all_reduce`, in exchange for ahead-of-time XLA shape buckets (`B in {1, 4, 8, 16, 32, 64, 128}`, `T in {16, 64}`) and **no hardware TEE / Confidential Compute**.
- **Five Strategic Reasons OpenAgents Serves on Cloud TPUs Alongside Confidential GPUs:**
  1. **Lowest `$/1M` for Standard Non-TEE Traffic:** Public-repo coding, standard chat, web synthesis, CI subagents, and benchmarks do not require TDX memory encryption; serving them on `oa-serve-us` at **`$1.64 / 1M` steady (`$1.86 / 1M` HTTP) On-Demand** (`< $0.80 / 1M` Spot/CUD) reserves scarce Confidential H100/Blackwell VRAM for `--zdr` users and `>32K–1M` context sessions.
  2. **Dual-Mode `SERVE <-> TRAIN` Physics (Why `35B` `BF16` Gradients Run on `v6e-8` While Idle GPUs Run Rollouts):** Unquantized `Qwen4-35B-A3B` `BF16` trunk weights alone require `~70 GB`. A single `80 GB` H100 (`0.99 PFLOPS` `BF16`) serves `1M` context via 4-bit `Q4_K_M` (`~20 GB`), leaving only `~10 GB` if loaded in `BF16` — too small for 40-layer activations, `248K`-vocab policy/reference log-probs, `FP32` AdamW moments, and `80` null-space projectors without slow PCIe offloading or lossy QLoRA (`~60 s/step`), while keeping `--zdr` enclaves free of R&D datasets/checkpoints. In contrast, `oa-serve-asia` (`v6e-8`, `256 GiB` HBM, `7.34 PFLOPS` `BF16`) holds sharded `BF16` weights + optimizer + projectors in `11.1 / 31.25 GiB/chip`, trains at **`7.76 s/step`** during quiet hours, and flips to `SERVE_SPILLOVER` in **`33.3s`**. Idle single-GPU inference nodes dual-use cleanly for the **rollout half of RL/self-play** (forward-only trajectory generation and evals with `0s` mode-flip).
  3. **Guaranteed Cloud Supply:** First-party Google TPU pods (`us-south1`, `asia-northeast1`, `us-east5`, `europe-west4`) immunize our fleet against NVIDIA `H100`/`B200` `ZONE_RESOURCE_POOL_EXHAUSTED` shortages.
  4. **Unquantized `BF16` Backbone + Multi-Chip Scaling (`70B–400B+`):** `TP=8` TPU HBM (`128–256 GiB`) runs all `GDN`, `QSA`, router, and shared-expert math in native `BF16` (with lossless `16/16` greedy-parity `INT8` MoE) and scales natively to `70B–400B+` models over `ICI`.
  5. **Massive-Batch (`B=64..128`) Agent-Q / RL Rollouts & Eval Gates:** Internal synthetic trajectory generation and `N=520..900` safety/parity gates saturate `B=128` (`3,239 tok/s` on `v6e-8`), finishing multi-hour sweeps in minutes.
- **Unified Fleet Routing Contract (`IE-13` / `oa-fleet-router`):**

| Workload Type | Routed Hardware | Why |
|---|---|---|
| **`--zdr` / Private / Enterprise TEE** or **`> 32K–1M` Context** | **Confidential GPU** (`H100 TDX+CC`, `RTX PRO 6000 SEV+CC`) | Hardware memory encryption + attestation; unsharded `80–96 GB` VRAM holds `1M` Qwen4 hybrid `GDN`/`QSA` context on 1 chip. |
| **Standard US/Global Inference, Subagent Swarms, Evals & RL Rollouts** | **Cloud TPU** (`v5litepod-8` primary + `v6e-8` `< 35s` spillover) | Lowest `$/1M` (`$1.64–$2.22/1M` On-Demand), `6.55–13.1 TB/s` HBM bandwidth at `B=64..128`, native `BF16` backbone, and `SERVE <-> TRAIN` dual use when traffic is quiet. |

#### 3.4 Local + Cloud Hybrid Architecture (Ch. 3.5)
- Local inference wins on **zero network latency**, **offline independence**, **absolute privacy**, and **zero developer marginal cost**, but loses on **raw hardware speed**, **thermals**, **battery**, and **fragmented devices**.
- Apple Silicon (`M3 Ultra`: `512 GB` unified @ `819 GB/s`) trades peak bandwidth for huge memory capacity, while discrete NVIDIA (`RTX 5090`: `32 GB` @ `1,792 GB/s`) trades capacity for raw decode speed. MoE architectures are a massive tailwind for single-user desktop inference.
- **Book Conclusion:** *"The future of inference isn't local or cloud, it's both working together."* Small/fast local tasks run on-device (Apple Silicon / local GPU + mobile Core ML / AI Edge for dictation/TTS/quick edits), while heavy long-context or frontier tasks burst seamlessly to cloud GPUs—matching OpenAgents Desktop's exact Local + Confidential Cloud architecture!

---

### Chapter 4: Software Stack, Kernels, Engines, Benchmarking & Profiling

#### 4.1 CUDA Kernels, CUDA Graphs & Kernel Fusion
- **CUDA Graphs:** Capture repeated decode kernel sequences into a DAG to eliminate CPU launch overhead. *(Critical Psionic note: whenever dynamic LoRA or dynamic control flow breaks CUDA Graph capture, CPU dispatch overhead immediately drags down decode TPS!)*
- **Kernel Building Blocks:** Do not reinvent everything from raw PTX where standard templates win—study and borrow primitives from **cuBLAS**, **CUTLASS**, **CuTe** (tiled tensor abstractions), **FlashInfer** (attention + fused sampling), and **DeepGEMM** (clean Hopper FP8 GEMM kernels).
- **Architecture-Specific Kernel Selection:** Kernels encode exact SM counts, shared memory, warp sizes, and Tensor Core shapes (`sm_89` vs. `sm_90` vs. `sm_100`/`sm_120`). A kernel tuned for Ada (`sm_89`) underutilizes Hopper (`sm_90`) and Blackwell (`sm_120`)—which we proved empirically on both `oa-conf-h100-us-1` (`#1223`) and `RTX PRO 6000` (`OA_LB` register bloat).
- **Kernel Fusion (Ch. 4.1.3):** Every unfused intermediate write/read between sequential ops (e.g., `matmul + bias + SiLU`, `RMSNorm + quantize`, `QKV projection + RoPE`) wastes precious HBM bandwidth during memory-bound decode. Collapse kernel launch counts aggressively (`755 → <160` launches/step).

#### 4.2 File Formats & Engine Positioning
- **`safetensors`** (zero-code-execution, memory-mapped fast loading) dominates cloud serving; **`GGUF`** dynamic quants dominate local/edge.
- **Engine Tradeoffs:** `vLLM` (broadest hardware/model/omni support), `SGLang` (deep MoE + multi-node + customizability), `TensorRT-LLM V1` (PyTorch-native, fastest NVIDIA handwritten kernels + NVFP4 + in-flight batching), `NVIDIA Dynamo` (large-scale distributed KV routing, dynamic `xPyD` disaggregation, multi-node EP — *do NOT deploy Dynamo until traffic justifies disaggregation & KV-aware multi-node routing!*).
- **Where Psionic Fits:** Psionic is our **zero-Python, single-binary Coax/C/PTX/Metal inference engine**. We deliberately avoid Python/PyTorch container bloat (`94 ms` `.ptxb` load vs. multi-minute TRT/torch.compile cold starts), share one engine across local macOS/Windows/Linux Desktop and Confidential Cloud TDX/SEV GPUs, and natively integrate orthogonal Behavioral Surgery LoRAs and `--zdr` memory zeroing. To rival `TensorRT-LLM V1` on datacenter GPUs, Psionic must systematically adopt the exact algorithmic winners from TRT-LLM / FlashInfer / DeepGEMM / SGLang (FP8/NVFP4 Tensor Core GEMMs, fused FlashAttention-3/4, CUDA Graph replay under LoRA, paged KV + multi-tier prefix offloading, adaptive speculation).

#### 4.3 Benchmarking & Profiling Discipline (Ch. 4.5)
- **Gold Standard:** **Shadow live production traffic** onto candidate builds so ISL/OSL, prompt text, cache hits, and speculation acceptance rates match reality.
- **Realistic Synthetic Traffic Requirements:** Match all 4 dimensions: (1) true ISL/OSL distributions (including long-context 32K–256K outliers!), (2) concurrency + **arrival jitter** (never uniform lockstep bursts only), (3) realistic prompt text (random garbage tokens give fake 0% cache hits and fake speculation acceptance!), (4) exact production `temperature`, `top_p`, and `reasoning_effort`.
- **Dual-Purpose Eval Datasets:** Running real eval prompts (SWE-bench, HumanEval, gsm8k, Agent Q traces) simultaneously benchmarks realistic speed AND spot-checks output quality.
- **Scientific Discipline:** Lock a baseline first. **Change ONE variable at a time**, test individually AND in combination (because optimizations can fight each other—e.g., speculation vs. large batch sizes), and average across multiple runs.
- **Benchmarking tells you *how fast*; Profiling tells you *why*:**
  - **NVIDIA Nsight Systems (`nsys`):** System-wide CPU/GPU timeline, kernel launch gaps, stream concurrency, PCIe/NVLink stalls.
  - **NVIDIA Nsight Compute (`ncu`):** Per-kernel roofline placement, achieved DRAM bandwidth %, Tensor Core utilization %, occupancy, register count, and local-memory spills.

---

### Chapter 5: The Five Core Runtime Techniques & How They Interact

#### 5.1 Quantization (Ch. 5.1)
- **Dual Benefit:** Cutting precision from `16-bit → 8-bit` gives `2×` Tensor Core FLOPS for prefill AND `2×` effective memory bandwidth for decode (`~30–50%` net real-world LLM speedup per step down), PLUS frees VRAM for larger KV caches, higher concurrency, and faster cold-start weight loading.
- **Dynamic Range & Granularity:**
  - Floating-point (`FP8 E4M3`, `BF16`, `FP4`) preserves outlier values far better than `INT8`/`INT4`. **Book Rule:** *For quality-sensitive production datacenter inference, prefer floating-point formats (`FP8`, `MXFP8`, `NVFP4`) over integer formats (`INT8`/`INT4`). Reserve dynamic GGUF integer quants for constrained local/edge devices.*
  - **Microscaling Formats (Blackwell):** `MXFP8` / `MXFP4` compute a scale factor per **32** elements; **`NVFP4`** computes a scale factor per **16** elements + a secondary `FP32` global scale, applied directly inside Blackwell Tensor Cores.
- **Sensitivity Ladder (Least → Most Sensitive):**
  1. **Linear layer weights** (least sensitive — safest to quantize aggressively, though keep embedding & LM output head / first & last layers higher precision).
  2. **Activations** (moderately low sensitivity; leave nonlinear activation functions unquantized).
  3. **KV Cache** (moderate sensitivity — errors compound across tokens, but `FP8`/`kv_q8` unlocks massive prefix cache + long-context + disaggregation wins).
  4. **Attention / Softmax** (highest sensitivity — keep softmax in `FP32`/`FP16`).
- **Mandatory 3-Tier Quality Gate (Standard = Zero Perceptible Loss):** Always compare against unquantized baseline on (1) **Perplexity**, (2) **Standard Benchmarks** (MMLU/SWE-bench), and (3) **Custom Product Evals** until delta is indistinguishable from run-to-run sampling noise.

#### 5.2 Speculative Decoding (Ch. 5.2)
- **Mechanics:** Converts idle decode compute (at low/medium batch sizes) into `N + 1` output tokens per target-model weight read. **Improves TPS/ITL only — never TTFT.**
- **Three Governing Levers:** (1) draft token generation cost, (2) draft sequence length `K` (keep short & high-acceptance because rejection of token `j` invalidates `j+1..K`), and (3) acceptance rate (drops sharply with higher **temperature** and varies by domain).
- **Critical Production Rule:** **Dynamically disable speculative decoding at high batch sizes** when compute saturates and verification steals cycles from batched decode!
- **Algorithm Comparison:**
  - **Draft-Target** (separate small model `<= 1/10` target size): easy setup, highest overhead (extra weights/KV/prefill + CPU round-trips).
  - **Medusa** (grafted extra heads): obsolete in production, limited depth/acceptance.
  - **EAGLE / EAGLE-3** (purpose-built `<1B` speculator taking early/middle/late hidden states inside the same forward pass): go-to general algorithm (up to `~8` draft tokens, no CPU round-trips). *Note: Qwen 4's native `blk.40` MTP head + DFlash2 (`B=8`) is structurally in this exact family!*
  - **N-gram Speculation & Lookahead Decoding:** **Zero draft model!** Builds an n-gram dictionary during prefill and proposes `10+`-token continuations whenever output overlaps input. **Easily outperforms EAGLE on code editing, refactoring, and structured tool calls!**

#### 5.3 Caching & Long Context (Ch. 5.3)
- **Strict Prefix Rule:** Prefix caching stops at the **very first non-matching token** because autoregressive attention causes every subsequent token's K/V to change.
  - **Context Engineering Law:** *Place all static content (system prompt, tool definitions, repo context, shared documents) at the absolute start of the prompt, and push all novel/volatile tokens (timestamps, dynamic state, user query, newly injected tools) to the very end.*
  - For non-prefix RAG chunks, evaluate selective-recomputation tools like `CacheBlend` / `LMCache`.
- **4-Tier KV Storage Hierarchy (NVIDIA Dynamo KVBM Model):**

| Tier | Medium | Bandwidth | Capacity | Role in Psionic |
|---|---|---|---|---|
| **G1** | GPU VRAM (HBM3 / GDDR7) | `1.5–8 TB/s` | `10s–100s GB` | Hot active slots + most-recent prefix pages |
| **G2** | Host CPU RAM (pinned / Grace C2C) | `10s–900 GB/s` | `100s GB–TB` | Warm multi-turn tenant sessions (234 GB on `a3-highgpu-1g`!) |
| **G3** | Local NVMe SSD (RAID0) | `5–10 GB/s` | `1–4 TB` | Cold multi-hour session / repo prefix snapshots (`750 GB–1.5 TB` local NVMe!) |
| **G4** | Networked SSD / Object Store | `GB/s` | `10s TB` | Global cross-replica KV pool surviving node cycling / autoscaling |

- **Cache-Aware Routing:** Once serving `>= 2` replicas, route follow-up turns of the same conversation / codebase to the replica holding its warm G1/G2 KV cache (rather than blind round-robin).
- **Long-Context Triad:** Combine **FlashAttention** (memory-efficient attention compute) + **PagedAttention** (zero-fragmentation KV blocks) + **Chunked Prefill** (interleave long prefill chunks with decode steps so a 50K prompt never freezes active users' decode streams).

#### 5.4 Model Parallelism (Ch. 5.4)
- **VRAM Sizing Rule:** Allocate `>= 80%` of remaining VRAM after weights to KV cache; round up to the next GPU count (`1, 2, 4, 8`) with generous headroom.
- **Topology-Aware Selection:**
  - **Tensor Parallelism (TP):** Default within a single NVLink/NVSwitch node (`<= 8` GPUs); minimizes per-user latency (best TPS) via layer-wise all-reduce. **Do not span TP across InfiniBand multi-node.**
  - **Expert Parallelism (EP):** Shards MoE experts across GPUs (e.g., `EP8` puts 16 of 128 experts per GPU); maximizes total system throughput with lower communication overhead, scales well across multi-node InfiniBand.
  - **Hybrid TP + EP:** Best of both worlds on large MoE models—use **TP for attention** and **EP for sparse MoE layers**.
  - **Pipeline Parallelism (PP):** Avoid unless forced by multi-node dense models (`TP8PP2`), due to pipeline bubbles and poor latency.
  - **Rule of Thumb:** Do not use multi-node parallelism unless weights + KV physically exceed one node; otherwise spend extra GPUs on **horizontal replicas** or **disaggregation**.

#### 5.5 Prefill/Decode Disaggregation (Ch. 5.5)
- **Mechanism:** Split compute-bound Prefill workers (`xP`) and memory-bound Decode workers (`yD`) with independent TP/quant/scaling, transferring KV over fast interconnects (e.g., NIXL with layout-transpose kernels).
- **Conditional Disaggregation (Always Prefer Over Unconditional):** Route requests to a Decode engine first; if the prompt is short or already prefix-cached, execute locally; only offload long uncached prefills to Prefill workers.
- **Hard Adoption Gate (Ch. 5.5.2 — Do NOT Violate):** Only deploy disaggregation when **ALL THREE** hold:
  1. Traffic volume reaches **`100M–1B` tokens/day**;
  2. Model size is **`>= 100B` parameters**;
  3. Workload is **prefill-heavy** (long uncached input sequences, e.g., IDE codebase context).
  *(Below these thresholds, chunked prefill + prefix caching + horizontal replicas is simpler, faster, and far cheaper!)*
- **Watch New Bottlenecks:** Prefill queue depth (dynamically adjust `xPyD` ratio & local-prefill threshold) and Decode KV memory pressure (relieve via KV quantization + G2 offloading).

#### 5.6 Technique Symbiosis & Conflict Matrix (Synthesized from Ch. 5)

| Pair of Techniques | Interaction | Practical Engineering Rule |
|---|---|---|
| **KV Quantization + Prefix Caching / Disaggregation** | **Strong Symbiosis** | `kv_q8` / `FP8` KV cuts G1/G2/G3 storage and transfer bytes `2×–4×`, dramatically raising cache hit rate and disaggregation throughput. |
| **Weight Quantization + Cold Starts** | **Strong Symbiosis** | Half the weight size halves disk/network load time during replica spin-up. |
| **Chunked Prefill + Continuous Batching** | **Strong Symbiosis** | Prevents long uncached prefills from starving active decode ITL; keep chunk size tunable under load. |
| **Speculative Decoding + Large Batch Size** | **Antagonism** | High concurrency saturates compute, making draft verification a net slowdown. **Must auto-disable speculation above batch threshold `C_spec_max`.** |
| **Dynamic LoRA + CUDA Graphs** | **Antagonism (if naive)** | Rebinding pointers per request breaks static CUDA Graph capture. Solve via offline weight merge (hot flagship LoRAs) OR fixed-shape indirect-pointer LoRA buffers (Punica/S-LoRA style). |
| **High Temperature + Speculative Decoding** | **Antagonism** | Flatter logit distributions reduce draft token acceptance rate; keep coding/tool turns at `temp = 0.0` (or low temp). |

---

### Chapter 6: Multimodal & Voice Inference Engineering

Every non-LLM modality in OpenAgents maps directly to Chapter 6's playbooks:

1. **Vision Language Models (VLMs — Ch. 6.1):**
   - Each high-resolution image adds **`~1,000` visual tokens** (4s of 24 fps video = `~100K` tokens without downsampling).
   - **Optimization levers:** Resolution/FPS downsampling for multi-image/screen streams, **prefix-caching image KV tokens** across multi-turn chats referencing the same screenshot/document, KV quantization, and EAGLE speculation.
   - **Specialization rule:** Dedicated small OCR/PDF extractors beat giant omni-VLMs on both speed and accuracy for text-heavy documents.
2. **Embedding Models (Ch. 6.2):**
   - Separate high-throughput backfill pipelines from low-latency online search lookups.
   - Prefer LLM-backbone embeddings (`<= 8B`) with **Matryoshka representations** (variable output dimensionality to shrink vector DB storage/lookup time).
   - Quantize weights to **FP8** and validate **`>= 99%` cosine similarity** against FP16 baseline. Scale horizontally (`1` GPU per replica, large dynamic batches, durable request queue; skip prefix caching & TP).
3. **ASR Models (Whisper / Cohere Transcribe — Ch. 6.3):**
   - Decoder dominates runtime (`<= 1.55B` params → ideal for **H100 MIG** or **L4**).
   - **Live Dictation Target:** **`< 200 ms`** single-chunk round-trip (human reaction time). Biggest unlock is **WebSocket bidirectional streaming + VAD segmentation** at the API layer, keeping chunks sequential on one GPU so the prior transcript acts as prefix context.
   - **Long-File Batch Target:** `1000× RTF` (1 hr audio in `< 4 s`) via dedicated VAD silence-splitting → parallel multi-GPU/MIG chunk transcription → timestamp stitching. Automatically detect hallucination loops via **compression ratio & WPM thresholds** → retry failed chunks at higher temperature or smaller sub-chunks.
   - **Diarization** (e.g., `pyannote`) is a classic ML pipeline (segmentation + embedding + clustering) that takes **`>= 2×` longer than ASR**; compile with `torch.compile` and scale independently.
4. **TTS Models (Orpheus-3B, Kokoro-82M, CSM-1B — Ch. 6.4):**
   - Modern TTS models (`Orpheus-3B`) are LLM backbones with expanded audio token vocabularies + a neural audio codec decoder (`SNAC`). Small size makes **H100 MIG / L4** ideal; **FP8 weights + KV** are safe on TTS LLM backbones.
   - **Metrics:** Optimize **TTFB / Time-to-First-Sentence** (`< 150 ms` achievable on H100).
   - **Critical TPS Insight:** Real-time speech only requires **`80–100 tok/s` per stream**—generating faster than real time adds zero user benefit! **Convert all spare GPU speed into maximum concurrent real-time streams** to crush per-user cost.
   - **Audio Decoder Bottleneck:** Compile the `SNAC` / waveform decoder and run **dynamic batching with a short `15 ms` timeout** (in-flight batching does not apply to the decoder).
   - **WebSocket Capacity Lock:** Benchmark exact max concurrent real-time streams per replica and **set active WebSocket limit == tested batch size** so utilization stays high without audio jitter. Beware quality degradation past ~30s single-pass inputs.
   - **Cascading Voice Pipelines (`VAD → ASR → LLM → TTS`)** still outperform monolithic closed speech-to-speech models on quality and unit economics today—keep all components in the **same cluster**!
5. **Image & Video Generation (Ch. 6.5–6.6 — Future OpenAgents Media Pipelines):**
   - Compute-bound iterative denoising (~30–50 steps; 2× passes/step with CFG).
   - **Key Optimizations:** FlashAttention 3/4, fused RMSNorm, FP8 GEMM (`DeepGEMM`/`CuTe`), **CFG early-cutoff trick** (disable prompt guidance on last 20/50 steps → `-20%` passes with minimal quality loss), few-step distilled models (`<= 8` steps) for real-time UX, timestep/transformer hidden-state caching (`30–40%` video speedup), **selective MXFP8 attention (`SageAttention`)** keeping early steps + first/last layers in FP16, and **Context Parallelism (Ring Attention)** across 8× Blackwell GPUs for video.

---

### Chapter 7: Production Infrastructure, Reliability, Economics & Client Code

#### 7.1 Containerization & Cold Starts (Ch. 7.1 & 7.2.2)
- Pack thin containers with **strictly pinned dependency versions** (CUDA, driver, engine, system packages).
- Break cold start into 4 independently optimized stages:
  1. **GPU procurement** (negotiate boot times or maintain a small warm pool).
  2. **Image pull** (keep lean; never bake 20–500 GB model weights inside Docker images!).
  3. **Model weight loading** (never pull cold from Hugging Face egress in production—cache weights physically inside the same datacenter / local NVMe / high-speed regional storage for multi-GB/s load).
  4. **Engine startup / compilation** (cache compiled engines/PTX bundles matched to exact GPU arch + CUDA version—Psionic's prebuilt `64 MB` `.ptxb` loads in **`94 ms`**, a huge competitive advantage!).

#### 7.2 Autoscaling, Batch Sizing, Routing & Queueing (Ch. 7.2)
- **Dual-Signal Autoscaling:** Combine **proactive traffic signals** (request/token queue depth) with **lagging GPU utilization signals** (compute + KV VRAM occupancy, because 2 huge uncached 100K prompts can saturate a GPU while request count looks tiny!).
- **5 Core Autoscaling Knobs:** `min_replicas`, `max_replicas`, `autoscaling_window`, `scale_down_delay`, and **`concurrency_target == replica max_batch_size`**.
- **Scale-to-Zero Warning:** Only use for dev, scheduled business-hours apps, or offline daily batch. Never rely on scale-to-zero for latency-sensitive apps with sparse unpredictable traffic.
- **Intelligent Multi-Layer Routing:** Never load-balance LLMs by raw request count (`1` 10K-token prompt ≠ `1` 100-token prompt). Route using:
  1. **Token-weighted active load** (prefill + decode tokens in flight);
  2. **KV-cache-aware routing** (affinity to replicas holding matching prefix hashes);
  3. **LoRA-aware routing** (affinity to replicas with target LoRA hot in VRAM/G2);
  4. **Priority queues** (paid/interactive users ahead of free/background swarm jobs), with immediate queue draining onto newly-ready replicas.
- **Independent Component Scaling, Co-Located Cluster (Ch. 7.2.5):** Scale each model in a compound pipeline (`VAD`, `STT`, `LLM`, `TTS`) independently on right-sized GPUs (`L4`/MIG vs. `H100`/`G4`), **but keep them inside the same cluster/region** (`10 ms` intra-cluster vs. `50 ms` cross-cluster × 5 hops eats `20%` of a 1-second voice SLA!).

#### 7.3 Multi-Cloud Capacity, Reliability & Security (Ch. 7.3)
- **Control Plane vs. Autonomous Workload Planes:** Central control plane handles deployments and global scaling; regional workload planes serve traffic and autoscale locally so a control-plane outage never drops live inference.
- **Blended Procurement:** Baseline **Reserved/CUD** capacity + **On-Demand** + **Spot/Flex** for burst/offline capacity.
- **Geo-Aware Load Balancing:** Rule of thumb: **`~5 ms` per time zone** (`15 ms` one-way NYC ↔ SF). Place inference near users AND satisfy data residency laws (US vs. EU/CA).
- **Hardware Failure Is Guaranteed (Ch. 7.3.3):** Meta's Llama 3 fleet (`16,000` GPUs × `54` days) recorded `419` unexpected interruptions = **`~1 failure per 50,000 GPU-hours`** (a single 8-GPU node runs `70,080` GPU-hours/year!). Treat GPU health as a **node-level concern**: run automated health probes, proactively cordon/drain failing nodes, and run **active-active** (or hot active-passive) across zones/providers.
- **Security & Compliance:** Protect three assets—**user data**, **model weights**, and **compute infrastructure**. The single strongest privacy win is **zero data retention** (never log/store prompts or outputs), reinforced by TLS, workload isolation, encryption, and hardware TEEs (Intel TDX + AMD SEV + NVIDIA CC).

#### 7.4 Testing, Zero-Downtime Rollouts, Cost Accounting & Observability (Ch. 7.4)
- **Zero-Downtime Deploys → Use Canary, Not Blue-Green:** Blue-Green requires `2×` GPU capacity during cutover. Use **4-step Canary rollouts** (bring up pre-warmed canary with enough min-replicas to avoid cold-start latency spikes → route small % traffic → verify P99/error metrics → ramp to 100% while old pool scales down).
- **Cost Estimation (Ch. 7.4.2):** Never judge dedicated cost from an idealized 100%-utilization benchmark! Compare **total weekly spend** (`API_cost = Σ(in_tok × p_in + out_tok × p_out)` vs. `Dedicated_cost = Σ(GPU_hours × rate) + engineering_TCO`) over at least a **7-day diurnal/weekly traffic cycle**.
- **7 Mandatory Observability Metrics (Integrated with Grafana/Datadog/Sentry/PagerDuty):**
  1. Request volume (RPS & tokens/sec)
  2. ISL & OSL histograms
  3. HTTP `2xx` / `4xx` / `5xx` rates
  4. `P50` / `P90` / `P95` / `P99` for TTFT, perceived TPS/ITL, and E2E latency
  5. Active replicas + starting/warming replicas
  6. CPU, host RAM, GPU SM %, GPU VRAM %, GPU power/temp
  7. Queue depth & queue wait time

#### 7.5 Client Code Overhead (Ch. 7.5 — Frequently Ignored!)
- **TLS & Connection Reuse:** A cold TLS handshake costs tens of milliseconds—**`>= 10%` of a `300 ms` P95 SLA** before the GPU does a single FLOP! Always enforce HTTP/2 or persistent HTTP/1.1 keep-alive connection pooling across client → gateway → upstream GPU proxy.
- **Asynchronous Webhooks for Offline Jobs:** Never hold synchronous HTTP connections open for multi-minute bulk jobs; acknowledge immediately and deliver results via webhook + durable queue.
- **Protocol Fit:** HTTP SSE for LLM token streaming; **WebSockets** for low-latency bidirectional unstructured streams (live voice audio); **gRPC** for schema-validated service-to-service pipelines.

---

## Part II — Brutally Honest Gap Audit: Psionic & OpenAgents Today

Evaluating our live stack (`2026-12-11`) against every pillar of *Inference Engineering*:

| Pillar | Current Score | Live Measured Reality (`2026-12-11`) | Exact Root-Cause Bottleneck / Gap |
|---|---:|---|---|
| **1. Prefill Compute Utilization** | `1.5 / 5` | H100 CC: `~1,270–3,900 tok/s` (`2.2 s` cold TTFT @ 2.3K, `20.4 s` @ `C=8`). RTX PRO 6000: `2,954–3,922 tok/s`. | No native Hopper `sm_90` FP8 `wgmma`+TMA or Blackwell `sm_120` NVFP4 Tensor Core GEMM kernels; scalar/dequant fallback on `Q4_K_M` MoE & trunk. |
| **2. Decode Bandwidth Utilization** | `3.5 / 5` *(TPU)* · `2.0 / 5` *(CUDA)* | **TPU (`s8` MoE + `TP=8`):** `1,920 tok/s` (`$1.64/1M`) on `v5e-8`, `3,239 tok/s` (`$2.22/1M`) on `v6e-8`. **H100 CC:** `111.6–125.4 tok/s` `C=1`, `208–221 tok/s` `C=32..64` (`$6.57/1M`). **PRO 6000:** `95–101 tok/s`. | CUDA `Q4_K_M` misses `Q4_S4` trunk repack & fused MoE `dp4a` (`56/80` expert projs hit scalar FP32 fallback on PRO 6000); `188`-SM CTA starvation on Blackwell; `755` launches/step. |
| **3. Prefix Caching & Long Context** | `3.5 / 5` | **CUDA:** **`98.1%` hit (`317.8 ms` TTFT)** `<32K`; `1M` ctx elastic KV. **TPU:** `kv_tile=512` online-softmax scan up to `32K` ctx (`64` slots in `25.7 GiB`/chip on `v6e-8`). | **CUDA cliff at `32,768` tokens** (`Q4_SNAP_KV_MAX_TOK = 32768`); no G2 pinned host-RAM prefix pool yet on either CUDA (`234 GiB` RAM) or TPU (`377 GiB` / `1.4 TiB` RAM). |
| **4. LoRA Serving & Graph Replay** | `3.5 / 5` *(TPU)* · `2.5 / 5` *(CUDA)* | **Champion `v14_c5_gdn_svd32_L11_24`** (`0.1664` KL, `900/900` Gate 6 `PASS`, `0` MT loops) fuses directly into `TP=8` HBM on TPU (`2.15s` `POST /v1/lora` hot-reload, `0 ms` graph penalty). | On CUDA (`qwen4-cuda.c`), `n_lora_binds > 0` still **disables CUDA Graphs & fused QKV** (`111.6` vs. `125.4+ tok/s`); pre-merge `v14_c5_gdn_svd32_L11_24` + add `SGMV` (`IE-03`). |
| **5. Speculative Decoding** | `3.0 / 5` | Native `blk.40` MTP `K=3` delivers **`145–182 tok/s`** `C=1` on H100 code/math (`avg_accept = 1.97–2.65`). | Disabled for `n_dec >= 2`; no batch-adaptive `K(C)` controller; no zero-cost **N-gram / workspace AST drafter** for code edits; **DFlash2 `B=8`** not yet deployed (`#1226`). |
| **6. Batching & ITL Fairness** | `3.0 / 5` | `32` active slots, 8-stream CUDA Graph fork-join, `prefill_chunk = 512`, `C=2` decode recovered `13.1 → 86.9 tok/s`. | No dynamic ITL-guardrail scheduler shrinking `prefill_chunk` under concurrent decode pressure; no online vs. offline traffic separation. |
| **7. Quantization & Quality Gates** | `2.5 / 5` | `Q4_K_M` + `kv_q8` + `BF16` GDN state live; `AgenticPPL` & `ReasonParity` research exists. | Production datacenter still uses `Q4_K_M` GGUF instead of hardware-native `FP8` (Hopper) / `NVFP4` (Blackwell); no automated 3-tier CI quality gate (`PPL + Bench + Product Eval`) on every quant/kernel PR. |
| **8. Multimodal & Voice Serving** | `3.0 / 5` | `Cohere STT`, `Kokoro-82M`, `Orpheus-3B`, `CSM-1B` all verified live at `0%` WER on M5 Max (`195–264 ms`). | Not yet deployed on co-located GCP L4/G4/MIG production WebSocket cluster with `15 ms` SNAC dynamic batching, WebSocket concurrency locks, or VLM screenshot prefix caching. |
| **9. Fleet, Routing, Reliability & Obs** | `3.0 / 5` | **Standard Cloud:** 2 On-Demand TPU slices (`oa-serve-us` + `oa-serve-asia`) + `< 35s` M2 `TRAIN <-> SERVE` supervisor + M4 Flex-Start hunter. **TEE Cloud:** Single `oa-conf-h100-us-1` 7-day `FLEX_START` VM. | `oa-fleet-router` (`M3` / `IE-13`) not yet deployed to unify US-primary TPU, `< 35s` Asia spillover, and `--zdr` TEE H100/G4 routing; manual Day-6 H100 renewal; no `/metrics` P50/P90/P99 dashboard yet. |

---

## Part III — Round-2 Inference Engineering Strategy (4 Waves, 6 Workstreams)

Everything below is ordered strictly by **engineering ROI per day**, respecting both the **Constraint Law** and the **Scale-Unlocks-Techniques Law**.

---

### Wave 1 (Days 1–5): Immediate High-ROI Unlocks (Zero Architecture Rewrite)

**Goal:** Eliminate every remaining self-inflicted cliff on `oa-conf-h100-us-1`, `g4-standard-48`, and OpenAgents Desktop/Gateway—driving **2×–4× gains in under a week** before writing a single new FP8/NVFP4 assembly kernel.

#### W1.1 Eliminate the 32K Prefix Cache Cliff + Build G2 Host-RAM Prefix Pool (`psionic`)
- **Problem:** `Q4_SNAP_KV_MAX_TOK` in `psionic/platform/qwen4-cuda.c` is `32,768`. Any coding-agent session that crosses 32K tokens silently stops saving snapshots and falls back to `0%` cache hit (`50s+` TTFT). Meanwhile, `oa-conf-h100-us-1` has **`234 GiB` host RAM** (`~200 GiB` free!) and `g4-standard-48` has **`180 GiB` host RAM**.
- **Design (Ch. 5.3.2 G1 → G2 Tiering):**
  1. Raise `Q4_SNAP_KV_MAX_TOK` from `32,768 → 262,144` (configurable via `--prefix-max-tokens`). Remember Qwen 4's hybrid geometry makes this absurdly cheap:
     - `30` GDN layers = **`30 MiB` constant** (`O(1)` regardless of context length!).
     - `10` QSA + `1` MTP layers in `kv_q8` = **`26 MiB / 1K tokens`**.
     - A **`64K`-token** prefix snapshot is only **`~1.70 GiB`**; a **`128K`-token** snapshot is **`~3.36 GiB`**; a **`256K`-token** snapshot is **`~6.69 GiB`**.
  2. Replace the small fixed `--prefix-slots 4..8` LRU with a **two-tier G1 (VRAM) + G2 (pinned host RAM `cudaHostAlloc`) Prefix Block Manager**:
     - Keep the hottest `8–16` snapshots (up to configurable VRAM ceiling, e.g., `24 GiB` of our `55 GiB` free HBM3) directly in **G1 VRAM** (`< 1 ms` D2D restore).
     - Evict warm snapshots into **G2 pinned host RAM** (e.g., `128 GiB` budget → holds **~75 full 64K-token tenant sessions** or **~400 10K-token sessions**!). Over PCIe Gen5 (`~25–50 GB/s`, encrypted CC DMA), restoring a `32K` (`860 MiB`) snapshot takes **`< 40 ms`** vs. **`30+ seconds`** of re-prefill (**750× faster**!).
     - Preserve cryptographic per-tenant `salt_id` isolation (`X-Psionic-Cache-Salt`) and `--zdr` TTL/memory-zeroing on eviction (e.g., idle TTL `15–30 min` + immediate `explicit_bzero` on eviction/shutdown).
- **Acceptance Criteria:** 64K-token and 128K-token multi-turn follow-ups on `oa-conf-h100-us-1` achieve `>= 90%` cache hit and `< 2.0 s` TTFT; G2 promotion verified under `C=16` concurrent distinct tenants with zero cross-tenant leakage.

#### W1.2 Context Engineering Audit Across OpenAgents Agent Harness (`packages/agent/`)
Applying Chapter 5.3.1's **"novel tokens as late as possible"** law across OpenAgents Desktop & Web:
1. **Freeze Prefix Stability:** Audit prompt construction in `packages/agent/` so that:
   - System prompt + static tool schemas + repo instructions stay **byte-identical** at byte 0 across the entire conversation.
   - No volatile timestamps, git SHAs, ephemeral task counters, or random IDs are injected into the system prompt or earlier turns.
   - Dynamic tools (`get_dynamic_tools`) are **never** spliced into an earlier message or tool-list header; append newly discovered tool outputs strictly at the tail of the message history (and cap/summarize giant `25.5 KB` schema dumps unless requested!).
2. **Preserve Exact Chat Template Framing (`chat-encode.coax`):** Ensure `<think>\n...\n</think>\n\n` and XML `<tool_call>` formatting match generated tokens 1-for-1 so `Snapshot B` hits `100%` on every multi-step tool loop (zero 1–3 token tail divergence).
3. **Local Desktop Boot Prewarm & Disk-Persisted Mmap Snapshot (G3):** Enable boot prewarm for local `psionic/qwen4-35b-a3b` persisting `Snapshot A` (`~68–100 MiB`) to `~/.openagents/cache/psionic/prefix-<sha256>.bin`, dropping local cold Turn-1 TTFT from **`5.6–7.3 s → < 120 ms`**.
4. **Eliminate Desktop-Induced Sampling Penalties:** Default coding/tool turns to `temperature: 0.0, repeat_penalty: 1.0` (or bounded `top_k <= 64` handled 100% on GPU via 2-stage top-64 kernel — zero `248K` CPU `qsort`s, keeping `40.9K` `dvocab` active!).

#### W1.3 Zero-Overhead LoRA Serving: Pre-Merged `v14_c5` Flagship + CUDA-Graph-Safe Dynamic LoRA (`psionic#1228`)
- **Problem:** `oa-conf-h100-us-1` still loads older `v11a_champion` via runtime `--lora`, which sets `n_lora_binds > 0` in `qwen4-cuda.c`—disabling CUDA Graphs & fused QKV (`15–25%` decode penalty) and missing our R10 `v14_c5_gdn_svd32_L11_24` loop-free + `0.00%` `AgentDojo` ASR upgrades.
- **Two-Pronged Fix:**
  1. **Immediate (Day 1): Upgrade to Pre-Merged `v14_c5_gdn_svd32_L11_24` (`Qwen4-35B-A3B-v14-c5-Abliterated`):** Bake our R10 GDN-stabilized rank-32 SVD soup (`gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v14_c5_gdn_svd32_L11_24/`, touching strictly `L11–L24`, `0.1664` KL, `100%` `gen_top1`, `0` multi-turn loops across `700` BF16 & `24` `Q4_K_M` items, `0.00%` `AgentDojo` ASR) offline into the GGUF (and Wave 2 FP8) base weights via `psionic#1209`. Setting `n_lora_binds = 0` **immediately re-enables CUDA Graphs, fused QKV, and MTP `K=3` at zero runtime cost** (`111.6 → 150–185+ tok/s` `C=1`).
  2. **General (Days 3–5): CUDA-Graph-Compatible Dynamic Multi-LoRA (`qwen4-cuda.c`):** For our multi-cartridge Behavioral Surgery marketplace (`Sarah-Soul`, domain LoRAs swapped per-request via `/v1/lora`), decouple LoRA pointer indirection from the captured graph:
     - Store per-slot active LoRA descriptor table `(A_ptr, B_ptr, scale, rank)` in a fixed GPU device buffer (`d_slot_lora_desc[PS_BATCH_MAX_SLOTS]`) updated via lightweight `cudaMemcpyAsync` before graph launch.
     - Launch fixed-shape segmented `SGMV` (Punica / S-LoRA style) LoRA kernels **inside the captured CUDA Graph** (zero-op fast exit when `scale == 0.0f`). Result: **zero graph invalidation** when mixing base + 10+ tenant cartridges in the exact same continuous batch!

#### W1.4 ITL-Protecting Adaptive Chunked Prefill Scheduler (`batch-scheduler.c`, `qwen4-serve.c`)
- **Problem:** Under concurrent load, an uncached 30K-token prompt running `prefill_chunk = 512` back-to-back can still stretch active decode streams' inter-token latency (ITL).
- **Design:**
  1. Enforce a strict **token budget per batch step** (`active_decode_tokens + prefill_chunk <= max_step_tokens`).
  2. **Adaptive Chunk Sizing by Decode Concurrency:**
     - `n_decode == 0`: `prefill_chunk = 1024` (maximum TTFT speed when no user is streaming).
     - `1 <= n_decode <= 3`: `prefill_chunk = 512` (balanced).
     - `n_decode >= 4`: `prefill_chunk = 128..256` (strictly protects P99 ITL `< 35 ms` across active streaming users!).
  3. **Interruptible Steer Abort (`< 5 ms`):** Poll client socket EOF / `send_sse_event() < 0` on every decode step so cancelled/steered turns stop burning GPU cycles within 1 step while retaining their valid prefix in KV cache.

#### W1.5 RTX PRO 6000 (`sm_120`) Tier 0–1 Unlocks (`OpenAgentsInc/psionic`)
Applying the audited fixes from [RTX PRO 6000 Audit](../desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md):
- Remove the `<= 17 GiB` VRAM & `has_sub4b_experts` guards so `Q4_K_M`/`Q8_0` get `Q4_S4`/`Q8S` trunk repacking AND `46 MB` `Q4_S4` `dvocab` resident in the PRO 6000's **`128 MB` L2 cache** (`~3 TB/s` effective).
- Add fused `Q4_K` / `Q6_K` / `Q8_0` MoE `dp4a` + `combine_1` kernels and scale CTA grids for `188` SMs (collapsing `755 → <160` launches/step).
- **Economic Payoff:** Unlocks **`320–420 tok/s` `T=1` / `550–700 tok/s` coding spec** on `g4-standard-48` (`$2.55/hr` Flex-Start SEV+CC in **47 GCP zones** — **half the hourly cost of H100**!).

#### W1.6 Gateway Keep-Alive Audit & Unified Prometheus `/metrics` (`inferenceRoutes.ts`, `qwen4-serve.c`, `qwen4-tpu-serve.cc` — `openagents#14646` · **SHIPPED**)
Applying Chapter 1.4.2, Chapter 7.4.3, and Chapter 7.5.1 across **both** CUDA/Metal and Cloud TPU:
- **Eliminate Cold TLS/TCP Overhead:** Verified HTTP/2 + persistent HTTP/1.1 connection pooling from `apps/web/src/server/routes/inferenceRoutes.ts` & `oa-fleet-router` → TDX Caddy (`:8093`) and VPC Cloud TPU endpoints (`10.206.0.31:8080` US / `10.146.15.204:8080` Asia), emitting `X-OA-Timing: gateway=...,queue=...,ttft=...,itl_p50=...,itl_p99=...` response trailers/logs.
- **Unified Prometheus 0.0.4 `/metrics` Live on `psionic-qwen4-serve`, `psionic-qwen4-tpu-serve` (`0.66 ms` scrape on `oa-serve-us`), AND `oa-tpu-mode-supervisor` (`0.25 ms` scrape)** (loopback or `Authorization: Bearer` via `--metrics-token` / `PSIONIC_METRICS_TOKEN`, zero prompt/salt PII for `--zdr` compliance), paired with the 8-panel Grafana dashboard + 5 alert rules at [`docs/googlecloud/grafana-psionic-inference-dashboard.json`](../googlecloud/grafana-psionic-inference-dashboard.json):
  - `psionic_requests_total{status,model,backend}`, `psionic_isl_tokens_bucket`, `psionic_osl_tokens_bucket`
  - `psionic_ttft_ms_bucket`, `psionic_itl_ms_bucket`, `psionic_e2e_ms_bucket` (`P50/P90/P95/P99`)
  - `psionic_prefix_cache_tokens_total{tier="g1|g2|miss"}`
  - `psionic_active_slots`, `psionic_queue_depth`, `psionic_spec_accept_rate`, `psionic_accelerator_mem_used_bytes` (VRAM / TPU chip-0 HBM), `psionic_g2_ram_used_bytes`, `psionic_tpu_supervisor_mode`, `psionic_tpu_mode_flips_total`

#### W1.7 Cloud TPU `G1/G2` Salted Prefix Snapshot Pool & Dynamic Per-Slot LoRA Bank (`psionic-qwen4-tpu-serve` — `psionic#1237` · **SHIPPED**)
- **Shipped & Live-Verified on `oa-serve-us` (`v5litepod-8`, `CTX=32768`, `11.96 / 15.75 GiB/chip` HBM):**
  1. **Two-Tier `G1` (TPU HBM `s8` KV ring) + `G2` (`128 GiB` Host RAM LRU) Salted Prefix Cache:** Keys `64`-token-aligned snapshots by RFC 2104 `HMAC-SHA256(tenant_salt, lora_id, lora_scale_milli, prefix_tokens)` (`X-Psionic-Cache-Salt`) with `--zdr` TTL expiry + `explicit_bzero` zeroing, `4×` KV head deduplication (`HKV_full=2` across `TP=8`), and `stablehlo.all_gather` ICI reconstruction on G2 restore (`4×` less PCIe H2D traffic):
     - **`16K` (`16,282–16,298` tok) coding follow-up:** `3,939.0 ms` cold → **`1.61 ms` G1 restore (`24.92 ms` TTFT)** and **`14.67–17.41 ms` G2 restore (`34.21–40.39 ms` TTFT, `99.74–99.84%` hit)**, exact needle retrieval (`9973`).
     - **`32K` (`31,642–31,658` tok) coding follow-up:** `7,576.7 ms` cold → **`1.58 ms` G1 restore (`24.68 ms` TTFT)** and **`24.48–25.03 ms` G2 restore (`44.52–48.11 ms` TTFT, `99.87–99.92%` hit)**, exact needle retrieval (`9973`).
     - **Strict `C=16` multi-tenant isolation:** `0/16` cross-tenant hits, `16/16` same-tenant hits, `0` intruder hits.
  2. **Per-Slot Dynamic LoRA Bank (`slot_lora_id[B]`, `K_max=8`, `R=64`):** Keeps flagship LoRA fused in base weights (`lora_id=0`, `stablehlo.if(%any_lora)` fast-skip) while serving `TP=8`-sharded cartridges (`v14_c5`, `v16`, `base`) via `GET/POST /v1/lora/bank`. Concurrent 3-way mixed batch (`slot 0 = v15`, `slot 1 = v14_c5`, `slot 2 = base`, `peak_batch=3` in one `q4s_decode_b4` step) achieved `0.0s` reload stall and **`3/3` exact greedy token parity** against standalone fused weights.
  3. **In-Engine `OO-06` `exec-vm-v1` (`psionic#1241` · SHIPPED):** Non-blocking per-slot `<exec_call>` pause/resume (`19 µs` VM execution, `0` sibling stall) + cross-platform bit-exact `Ch 234` `span_sha256 = be8eb684d396ed453798eade9c58e9885d6e35fecca68ff2bcfe778ba3c6a04f` parity with Metal 4 M5 Max.

#### W1.8 Cloud TPU Token-Budget `</think>` Injection, ITL-Fair Prefill & Disconnect Abort (`psionic-qwen4-tpu-serve` — `psionic#1238`)
- **Problem Identified in R10 `GPQA-198` Sweep:** `v14_c5_gdn_svd32_L11_24` scored **`88.83%` (`159/179`)** on questions closing `</think>` within `8K` tokens, while `19` overthinkers spun `16K–30K` `<think>` tokens without closing `</think>` because `qwen4-tpu-serve.cc` does not yet mirror Metal 4's thinking-budget token cap; additionally, mid-stream HTTP disconnects leave TPU slots active until `max_tokens`.
- **Design:**
  1. **Thinking-Budget Injection (`--think-budget` / `reasoning_effort`):** Force `\n</think>\n\n` (`151668` + `\n\n`) when `in_think && think_tokens >= budget` (`low=1024`, `medium=4096`, `high=16384`, or `max_tokens - 256` safety reserve), lifting strict 198-denominator TPU `GPQA` from `84.34% → >= 88.8%`.
  2. **Adaptive `T = 32 / 64 / 128` Prefill Pacing + `< 1 Step` Disconnect Slot Abort:** Scale prefill chunk size down (`T=128 → 64 → 32`) as `active_decode_slots` rises (`P99 ITL < 35 ms`), and poll `POLLHUP`/`POLLERR` each step so disconnected streams free TPU slots within `< 100 ms`.

---

### Wave 2 (Weeks 2–3): Hopper `FP8` + Blackwell `NVFP4` Tensor Core Kernels & Quality Gates (`#1225`)

**Goal:** Move datacenter Psionic off scalar-dequantized `Q4_K_M` GGUF onto hardware-native **floating-point Tensor Core formats** (Chapter 5.1's #1 datacenter recommendation), lifting prefill **`5×–10×`** (`→ 20,000–30,000+ tok/s`) and aggregate H100 output **`4×–5×`** (`→ 700–1,200 tok/s`, cutting cost from **`$6.57 → ~$1.20–$2.10 / 1M` tokens**).

#### W2.1 Hopper `sm_90` Native FP8 (`E4M3`) `wgmma` + TMA Kernels (H100 / H200)
- **Why FP8 on Hopper (Ch. 3.2.1 & Ch. 5.1.1):** H100 delivers **`1,979 TFLOPS`** dense FP8 (`2×` FP16) and half the memory traffic. Floating-point `E4M3` preserves outlier dynamic range far better than integer `INT8`/`Q4_K` and is the production datacenter sweet spot.
- **Selective Precision Layout (Ch. 5.1.2 Sensitivity Ladder):**
  - **FP8 `E4M3` (blockwise/channelwise scaled, DeepGEMM/CUTLASS-style `wgmma` + async `TMA` loads):** All MoE routed experts (`gate`, `up`, `down`), shared experts, and dense `QKV`/`O`/GDN projections (`>95%` of FLOPs and weights).
  - **BF16 / FP16:** Token embeddings, `LMHead` (`output.weight`), MoE router gate logits, and layer norms.
  - **FP32 Accumulation / Exact Softmax:** All attention softmax, RoPE rotations, and intra-step GDN recurrent register evolution (`BF16` persistent GDN state).
  - **KV Cache:** `FP8 E4M3` (or existing validated `kv_q8` group-32) on the 10 QSA + 1 MTP layers.
- **Batched Grouped-GEMM for MoE (Ch. 2.2.4):** When `C >= 4` tokens hit multiple experts simultaneously, sort/bucket `(token, expert_id)` pairs into contiguous expert tiles and execute a single **persistent grouped FP8 `wgmma` kernel** (`DeepGEMM` pattern) instead of launching per-token scalar loops. This unlocks `> 20,000 tok/s` prefill and `700–1,200 tok/s` aggregate decode on one H100!

#### W2.2 Blackwell `sm_120` / `sm_100` Native `NVFP4` + `MXFP8` + PDL (RTX PRO 6000 / B200)
- **Why `NVFP4` on Blackwell (Ch. 3.2.3 & Ch. 5.1.1):** Block-16 `FP4 (E2M1)` with `FP8` block scale + `FP32` global tensor scale gives `4×` memory compression over `FP16` with hardware scale application directly inside Blackwell Tensor Cores—solving the dynamic-range cliff of 4-bit integers.
- **Target Layout on `g4-standard-48` (96 GB) & `B200` (192 GB):**
  - Routed MoE experts in **`NVFP4`** (`~17 GB` total weights instead of `~35 GB` FP8 → cuts `B_step` in half and leaves `> 70 GB` VRAM free on PRO 6000!).
  - Dense trunk (`GDN`/`QSA`/`shexp`) in **`MXFP8`** (block-32 microscaling) or `NVFP4` (gated by the 3-tier quality harness).
  - Enable Blackwell **Programmatic Dependent Launch (PDL / `griddepcontrol`)** to overlap tail epilogues of layer `L` with prologue loads of layer `L+1`, and pin `dvocab` + hot GDN state into the PRO 6000's `128 MB` L2 persisting window.
- **Expected Result:** `480–620 tok/s` `T=1` decode and `15,000–25,000 tok/s` prefill on RTX PRO 6000.

#### W2.3 FlashAttention-3 (Hopper) / FlashAttention-4 (Blackwell) & Paged KV Kernel Upgrade
- Upgrade the 10 QSA attention layers' prefill & long-context decode kernels to full **async-tiled FlashAttention-3** (Hopper TMA + warp-group specialization) and **FlashAttention-4** (Blackwell async pipeline) operating natively over **paged `kv_q8` / `FP8` KV blocks** (eliminating any remaining `S`/`P` HBM materialization and supporting `1M` context without linear TTFT blowup).

#### W2.4 Mandatory 3-Tier Quantization & Kernel Quality Gate (Ch. 5.1.3)
No quantization format (`FP8`, `MXFP8`, `NVFP4`, `kv_q8`, `kv_q4`) or fused kernel ships without passing an automated CI / staging gate comparing against the `BF16`/`Q8_0` reference baseline:
1. **Tier 1 — Perplexity & AgenticPPL:** Standard WikiText/code $\Delta\text{PPL} < 0.005$ AND `AgenticPPL` (observation-gain coding command tokens) zero ranking inversion.
2. **Tier 2 — Public Benchmarks:** `HumanEval` / `gsm8k` / `SimpleQA` / `SWE-bench-lite` subset within run-to-run sampling noise, plus `#authority` `oa-parity-gate.coax` Gate 6 (`all_gates_passed`, `0` multi-turn loops, `0.00%` sensitive refusals, `0.00%` `AgentDojo` ASR) on `v14_c5_gdn_svd32_L11_24` and `--verify-parity` greedy equivalence on Cloud TPU.
3. **Tier 3 — OpenAgents Product Evals:** Multi-turn XML `<tool_call>` schema adherence, `128K`–`512K` needle-in-a-haystack exact retrieval, and real Agent Q Terminal-Bench tasks.

---

### Wave 3 (Weeks 3–5): Next-Gen Speculative Decoding & Coding-Agent Acceleration (`#1226`)

**Goal:** Push single-user and low-concurrency (`C = 1..4`) perceived decode speed past **`350–500+ tok/s` on H100** and **`1,150–1,600+ tok/s` on Blackwell**—specifically exploiting OpenAgents' dominant workload: **coding agents and structured tool use**.

#### W3.1 Batch-Adaptive Speculation Controller (Ch. 5.2 Antagonism Rule)
- **Rule from Book:** Speculative decoding wins when compute is idle (low batch sizes) and *hurts* when compute saturates (large batch sizes).
- **Controller Policy (`qwen4-serve.c` / `qwen4-cuda.c`):**
  - Measure real-time active decode batch size `C_dec` and exponentially weighted moving average acceptance rate $\bar{\alpha}$:
    - `C_dec == 1`: full speculation (`K = 3..5` MTP or `B = 8` DFlash2 + N-gram).
    - `2 <= C_dec <= 4`: moderate speculation (`K = 2` multi-slot MTP verification, provided $\bar{\alpha} \ge 0.55$).
    - `C_dec >= 6` (or `temperature >= 0.8` with $\bar{\alpha} < 0.35$): **automatically set `K = 0`** (pure batched decode, zero wasted verification FLOPs!).
  - Replace hardcoded RTX 4080 `SpecCtrl` constants (`mtp_b_step_1 = 2740.0f`, `base_seconds = 0.0058`) with hardware-calibrated cost curves measured on boot (`< 200 ms` self-calibration).

#### W3.2 Multi-Slot (`C = 2..4`) MTP Verification
- Extend `q4_batch_worker_step()` so `qwen4_step_mtp()` runs not only at `n_dec == 1`, but also at `n_dec = 2..4` inside captured multi-slot CUDA Graphs—delivering `1.6×–2.2×` perceived TPS uplift even when 2–4 user chats or parallel swarm agents run concurrently on the same GPU.

#### W3.3 Zero-Model N-Gram + Workspace AST Speculative Drafter (Ch. 5.2.4 + Phase 5)
- **Why This Is Huge for OpenAgents (Ch. 5.2.4):** Kiely highlights that on **code editing, code revision, and structured outputs where output closely overlaps input**, N-gram speculation proposes **`10+`-token draft sequences** with zero draft-model memory/compute cost and **beats EAGLE/MTP outright**.
- **Implementation:**
  1. During prefill, build an `O(1)` rolling 3-gram / 4-gram suffix hash table from the prompt tokens AND (from OpenAgents Desktop / Agent harness) active workspace `read`/`edit` file spans.
  2. During decode, probe the n-gram table on every step (`< 5 µs` CPU/GPU lookup); when a high-confidence match exists (`len >= 4`), submit up to `K = 8..12` N-gram draft tokens directly to the target verifier (fusing seamlessly with MTP fallback when no n-gram matches).
  3. Add **deterministic XML `<tool_call>` scaffolding skip** (`<tool_call>\n<function=`, `</parameter>\n</function>\n</tool_call>`): when grammar-constrained logit bias forces deterministic tokens, verify/emit `12–22` scaffolding tokens in a single pass!

#### W3.4 DFlash2 (`B = 8`) Parallel Drafter & EAGLE-3 Evaluation (`#1226`)
- Deploy the `DFlash2` `B = 8` parallel block drafter checkpoint (`4.6–5.4` expected accepted tokens per verification round) with warp-ballot `T = 1..8` MoE expert deduplication (so verifying 8 draft tokens activating overlapping experts loads each expert weight matrix **once** from HBM!).
- Benchmark `DFlash2` vs. native `blk.40` MTP `K=3` vs. `EAGLE-3` (3-layer hidden-state drafter) head-to-head on real Agent Q coding traces, multi-turn chat, and reasoning-on (`<think>`) turns.

#### W3.5 Cloud TPU Batch-Adaptive `blk.40` MTP (`K=2..3`) + Zero-Model N-Gram Speculation at `B <= 4` (`psionic#1239`)
- **Opportunity:** At `B = 1..4`, `psionic-qwen4-tpu-serve` is 100% HBM-bandwidth-bound reading `5.26 GiB/chip` weights (`105.6 tok/s` US / `142.8 tok/s` Asia at `B=1`), while MXU compute sits largely idle and `blk.40` MTP weights are already staged in `/mnt/q4/model`.
- **Design (Strictly Respecting Ch. 5.2 Batch Antagonism):**
  1. Compile `TP=8` StableHLO `q4s_mtp_draft` + `q4s_verify_b{1,4}_k{2,3}` (`T_verify = 3..4` tokens verified in one 40-layer `s8`-MoE pass, committing exact `3.75 MiB/chip` `st_gdn_s` recurrent prefix `s_{n_accept + 1}`).
  2. Fuse with a host `O(1)` rolling 4-gram suffix lookup during OpenMP PLE gather + deterministic `<tool_call>` tag emission (skipping `q4s_mtp_draft` completely on n-gram hits!).
  3. **Auto-enable at `active_slots <= 4`** (`105.6 → 220–260+ tok/s` on `oa-serve-us`, `142.8 → 260–320+ tok/s` on `oa-serve-asia`) and **hard-disable (`K = 0`) at `B >= 8`** so our `B = 64..128` ceiling (`1,920–3,239 tok/s`, `$1.64–$2.22/1M`) never regresses.

---

### Wave 4 (Weeks 5–8): Production Fleet, Intelligent Routing, Multi-Modal Audio & Scale Gates

**Goal:** Graduate Confidential Cloud & Voice from single-node craftsmanship to a **4-nines (`99.99%`), self-healing, multi-zone, cost-optimal production inference platform** without prematurely over-engineering.

#### W4.1 Unified 3-Tier `oa-fleet-router` (`IE-13` + TPU Milestone `M3` — `openagents#14647`)
Unify multi-replica GPU routing (`IE-13`) and dual-mode TPU spillover (`M3` from [Dual-Mode TPU Fleet Spec](../research/2026-12-10-psionic-tpu-fleet-dual-mode-scheduling-spec.md)) into one stateful **Psionic Inference Router** (`oa-fleet-router`, Effect/TS + Coax `#authority` `mode-supervisor-policy.coax`):
  1. **3-Tier Capability & Privacy Steering:** Route `--zdr` / hardware-TEE-attested or `> 32K..1M`-ctx requests strictly to Confidential GPUs (`oa-conf-h100-us-1` TDX+CC, `g4-sev` RTX PRO 6000); route standard US/global traffic to `oa-serve-us` (`v5litepod-8`, `$1.64/$1.86 per 1M`) first; trigger `oa-serve-asia` (`v6e-8`) `TRAIN_PRIMARY → SERVE_SPILLOVER` in **`< 35s` (`33.3s` live verified)** on US saturation/failover (plus `req#1` wake absorption when US wakes from overnight `TRAIN_BACKFILL`).
  2. **KV-Cache-Aware Affinity:** Hash `(tenant_salt, prefix_block_hashes[0..k])` (or `conversation_id` sticky affinity) and route follow-up turns to the TPU/GPU replica already holding that tenant's G1/G2 KV cache—falling back to least-loaded only when estimated queue wait exceeds `max_queue_wait_ms` (`250 ms`).
  3. **LoRA-Aware Affinity:** Track which `86.28 MiB` cartridges (`v14_c5`, `Sarah-Soul`, custom LoRAs) are warm on each replica and steer custom-LoRA requests to warm replicas first.
  4. **Token-Weighted Load Balancing:** Score replica load by `(active_prefill_tokens / prefill_tps) + (active_decode_slots * weight)` rather than naive request count.
  5. **Priority Queueing & Shared GCS Offline Backlog:** Separate `P0/P1 interactive` from `P2/P3 background` (`tpu-fleet/queue/`: surgical LoRA training, eval sweeps, `Terminal-Bench` hillclimbs), keeping batch sweeps on `TRAIN_PRIMARY` / Flex-Start workers and off interactive slots.

#### W4.2 Automated Zero-Downtime Renewal, Canary Rollouts & GPU Reliability (Ch. 7.3.3 & Ch. 7.4.1)
- **Eliminate Manual Day-6 Flex-Start Cutovers:** Automate a rolling lifecycle controller for `FLEX_START` / CUD nodes:
  - At Day 5.5 (or on GPU health degradation: Xid error, ECC uncorrectable error, `nvidia-smi` hang, or P99 spike), provision replacement node (`provision.sh` + `bootstrap.sh`), verify hardware TDX/SEV quote + `/health` + 3-turn streaming (`verify.sh`), warm static system-prompt prefix cache, shift traffic via **4-step Canary (`5% → 25% → 50% → 100%`)**, drain in-flight SSE streams gracefully (`60 s` grace), and delete the old node.
- **Plan for `1 Failure / 50,000 GPU-Hours` (Ch. 7.3.3):** Run active-active across at least **2 zones** (e.g., `us-central1-a` Iowa + `us-south1-a` Dallas / `us-east5-a` Ohio, and `europe-west4-c` for EU data residency & `< 25 ms` geo-latency — remembering Kiely's `~5 ms / time zone` rule!).
- **Fast Cold Starts (`< 45 s` target — Ch. 7.2.2):**
  - Never pull `22 GB` GGUF/FP8 shards from Hugging Face during autoscaling! Mirror pinned model weights + precompiled `sm_90`/`sm_120` `.ptxb` bundles in regional GCS buckets (`us-central1`, `us-south1`, `europe-west4`) with parallel `gcloud storage` / local NVMe RAID0 caching (`> 3 GB/s` load).
  - Pin exact CUDA toolkit, NVIDIA CC signed driver package, Coax version, and Psionic git SHA in immutable boot recipes (`bootstrap.sh`).

#### W4.3 Production Multi-Modal Voice & VLM Serving Architecture (Ch. 6 & Ch. 7.2.5)
Unify our already-verified zero-Python audio engines into a **co-located, independently scaled** production cluster (same GCP region/VPC as the LLM brain to avoid `50 ms` cross-cluster hop penalties!):
1. **Ear (`psionic-transcribe-serve`, Cohere Transcribe 2 Nano Q8_0):**
   - Deploy on **L4 (`24 GB`)** or **H100 MIG (`1g.10gb` / `2g.20gb`)** behind a **WebSocket streaming** endpoint with VAD chunking + sequential chunk prefixing; target **`< 200 ms` P95 single-chunk latency**.
   - For long audio files (meetings/podcasts), run parallel multi-chunk batch workers with **compression-ratio + WPM hallucination detection** (auto-retry with higher temp or smaller re-chunking).
2. **Mouth (`Kokoro-82M`, `Orpheus-3B`, `psionic-csm-serve`):**
   - Quantize `Orpheus-3B` LLM backbone weights + KV cache to **FP8** (`Ch. 6.4`), compile the `SNAC 24 kHz` audio decoder with **`15 ms` dynamic batching**, and serve over **WebSockets**.
   - **Real-Time Concurrency Lock:** Benchmark maximum concurrent real-time (`>= 90 tok/s` per stream) sessions per L4 / MIG slice, and **hard-cap active WebSockets per replica to that exact number**, autoscaling horizontally above it so every caller gets `< 150–250 ms` TTFB with zero audio underruns.
3. **VLM / Desktop Screenshots (Ch. 6.1):**
   - Downsample multi-frame / non-OCR screen captures to token-budgeted resolutions (`~256–512` visual tokens vs. `1,000+`), **prefix-cache repeated screenshots** across multi-turn UI debugging chats, and route dense PDF/OCR extraction to dedicated lightweight OCR rather than burning 35B LLM context.
4. **Embeddings (Ch. 6.2):**
   - Deploy separate low-latency (live agent memory/RAG) and high-throughput (repo indexing backfill) endpoints on L4/MIG with **FP8 + Matryoshka dims**, validated at **`>= 99%` cosine similarity**.

#### W4.4 Explicit Scale Gates for Multi-GPU Parallelism (`TP`/`EP`) & `xPyD` Disaggregation (Ch. 5.4 & 5.5)
Do **not** invest engineering cycles in multi-GPU sharding or disaggregation until a concrete trigger fires:

| Technique | Current Status | Explicit Trigger to Activate | Architecture When Triggered |
|---|---|---|---|
| **Single-GPU Horizontal Replicas + KV/LoRA Routing** | **Active Now (Wave 4)** | `>= 2` GPUs serving `Qwen4-35B-A3B` | `N` independent `1× H100` or `1× RTX PRO 6000` replicas; zero NVLink/InfiniBand overhead. |
| **Intra-Slice `TP2` / `TP4` / `TP8`** | **Live on TPU (`TP=8`); Deferred on GPU** | **TPU:** Live today across 8 ICI chips (`v5e-8`/`v6e-8`). **GPU:** Activate when deploying a **`>= 70B–671B` model** OR `C=1` latency SLO exceeds single-GPU memory bandwidth | **TPU:** `TP=8` GDN/QSA + `s8` MoE + overlapped 40× `all_reduce`. **GPU:** NVLink SXM node (`a3-highgpu-8g` / `B200`); never run `TP` over PCIe or InfiniBand! |
| **Conditional `xPyD` Disaggregation** | **Deferred** | **ALL 3 hold:** (1) `> 100M` tokens/day sustained, (2) model `>= 100B` params (or persistent P99 TTFT > `2s` on `> 32K` uncached prefills even after FP8 `wgmma`), (3) prefill-dominated workload | Decode engines handle cached/short prompts locally; offload long uncached prefills to dedicated FP8 Prefill workers over NVLink/RDMA/NIXL; tune `xPyD` ratio dynamically via queue depth. |
| **G4 Global Networked KV Cache** | **Deferred** | `>= 8` replicas with frequent autoscaling churn where cross-replica shared repo prefixes miss G1/G2 | Shared high-speed NVMe-oF / regional Filestore tier backed by encrypted per-tenant KV blocks. |

#### W4.5 Weekly TCO Accounting & Shadow-Traffic CI (Ch. 4.5 & Ch. 7.4.2)
- Build a **Weekly Inference TCO Report** combining live `/api/v1/inference` metered token volume (`input_cached`, `input_uncached`, `output`) vs. actual GCP GPU/TPU-hours (netting out `M2` spare-capacity training cartridges produced on `oa-serve-asia` / overnight `oa-serve-us`), ensuring our USD credit pricing (`$X / 1M` tokens) maintains healthy gross margins across diurnal/weekly traffic cycles.
- Add **sampled anonymized (opt-in / internal dogfood only — never `--zdr` customer traffic!) shadow benchmarking** using real OpenAgents internal coding traces (`opencode.db` replays with true ISL/OSL distributions and Poisson arrival jitter).

#### W4.6 V2 Single-Process Zero-Flip TPU Daemon (`0.0s` `SERVE <-> TRAIN` Interleaving — `psionic#1240`)
- Upgrade `oa-serve-asia` (`v6e-8`, `31.25 GiB/chip`) and future Ironwood `tpu7x` (`96–192 GiB/chip`) from V1 two-process `< 35s` (`33.29s`) mode switching to a single resident `libtpu.so` daemon (`psionic-qwen4-tpu-daemon`) keeping 40-layer base weights permanently in HBM (`11.09 GiB/chip`) alongside `258 MiB` LoRA/AdamW state—interleaving `1` surgical LoRA training micro-step (`~7.76s`) whenever `active_decode_slots == 0 && prefill_queue == 0` with **`0.0s` weight reload** and `~99%` effective silicon utilization.

---

## Part IV — Benchmarking, Profiling & Verification Playbook

Every optimization PR in Round 2 MUST follow this exact scientific protocol (distilled from *Inference Engineering* Ch. 1.4, Ch. 4.5, and Ch. 5.1.3):

### 1. Single-Variable Experiment Discipline
1. **Lock Baseline Receipt:** Record exact git SHAs (`psionic`, `coax`, `openagents`), GPU SKU + driver + CC mode, model shard SHA, CLI flags, `P50/P90/P95/P99` TTFT, perceived TPS/ITL, aggregate TPS, cache hit rate, VRAM, and peak power (`W`).
2. **Change ONE Variable at a Time:** Isolate kernel, quantization, batch chunk size, speculation depth, or router policy individually—then test in combination to catch antagonistic interactions (e.g., speculation vs. batch size `C >= 8`).
3. **Never Benchmark Only Short Clean Prompts:** Every benchmark suite MUST run all **5 workload profiles**:
   - **Profile A (Short Interactive):** `ISL = 256`, `OSL = 256`, `C = 1, 4, 8, 16, 32`, Poisson jitter.
   - **Profile B (Multi-Step Coding Agent Tool Loop):** 10-turn growing session (`3K → 28K` tokens) with real `<think>` + XML `<tool_call>` + `<tool_response>` payloads, verifying `>= 90%` cache hit and flat `O(delta)` TTFT.
   - **Profile C (Long-Context Stress):** `ISL = 64K` and `128K` cold + warm follow-up + exact needle retrieval (testing G1/G2 prefix pool & elastic `1M` KV).
   - **Profile D (Mixed Interference `C=2..8`):** Concurrent streaming decode chats while a `32K` uncached prefill arrives—verifying **P99 ITL stays `< 35 ms`**.
   - **Profile E (Multi-LoRA Hot Swap):** Concurrent requests interleaving base + `v11a_champion` + secondary surgical cartridge—verifying zero refusals, zero cross-slot contamination, and zero CUDA Graph stalls.

### 2. Kernel & System Profiling Commands (H100 & RTX PRO 6000)
```bash
# 1. System-wide timeline (find CPU launch gaps, stream bubbles, PCIe/CC DMA stalls):
nsys profile --trace=cuda,nvtx,osrt --cuda-graph-trace=node -o /mnt/nvme/profiles/psionic-step \
  /mnt/nvme/bin/psionic-qwen4-serve ...

# 2. Per-kernel roofline, achieved HBM BW %, Tensor Core %, occupancy, register spills:
ncu --set roofline --kernel-name-base demangled \
  --kernel-name "regex:q4_moe|q4_dp4a|q4_qsa|q4_gdn|wgmma" \
  -o /mnt/nvme/profiles/psionic-ncu \
  /mnt/nvme/bin/psionic-qwen4-cli --model ... --n-predict 32

# 3. Verify live H100 CC HBM3 + power + VRAM utilization under load:
nvidia-smi dmon -s pucm -d 1
```

### 3. Execution Tracker (Live GitHub Epics & Issues Across `psionic` & `openagents`)

- **Master Program Epic:** [`OpenAgentsInc/openagents#14655`](https://github.com/OpenAgentsInc/openagents/issues/14655)
- **Wave Epics:** [Wave 1 (`#14651`)](https://github.com/OpenAgentsInc/openagents/issues/14651) · [Wave 2 (`#14652`)](https://github.com/OpenAgentsInc/openagents/issues/14652) · [Wave 3 (`#14653`)](https://github.com/OpenAgentsInc/openagents/issues/14653) · [Wave 4 (`#14654`)](https://github.com/OpenAgentsInc/openagents/issues/14654)

| ID | Wave & Status (`2026-12-12`) | GitHub Issue | Deliverable | Target vs. Measured Round-2 Receipt |
|---|---|---|---|---|
| **IE-01** | Wave 1 *(SHIPPED)* | [`psionic#1227`](https://github.com/OpenAgentsInc/psionic/issues/1227) | Raise `Q4_SNAP_KV_MAX_TOK` to `262,144` + G1/G2 pinned host-RAM prefix pool with salted `--zdr` TTL zeroing | **SHIPPED (`psionic@1762e106`):** `64`-slot `262K` G1+G2 `cuMemAllocHost` pool verified on H100 CC |
| **IE-02** | Wave 1 *(SHIPPED)* | [`openagents#14645`](https://github.com/OpenAgentsInc/openagents/issues/14645) | Agent harness prefix-stability audit (`packages/agent/`) + local Desktop boot prewarm `Snapshot A` mmap | **SHIPPED (`2254454cf9`):** Byte-0 static prompt freeze + `< 120 ms` local Turn-1 TTFT |
| **IE-03** | Wave 1 *(SHIPPED)* | [`psionic#1228`](https://github.com/OpenAgentsInc/psionic/issues/1228) | Pre-merged `v15_L11_24` (`q4km-v15`) flagship checkpoint + CUDA-Graph-safe dynamic LoRA (`SGMV`) | **SHIPPED (`psionic@b31562be`, `4f38cb5766`):** CUDA-Graph BF16 `PsSlotLoraTable` `SGMV` + `ckpt:<id>` |
| **IE-04** | Wave 1 *(SHIPPED)* | [`psionic#1229`](https://github.com/OpenAgentsInc/psionic/issues/1229) | ITL-protecting adaptive `prefill_chunk(n_dec)` scheduler + `< 5 ms` mid-stream steer abort | **SHIPPED (`psionic@be1b7d06`):** `P99 ITL < 35 ms` under concurrent prefill + `< 5 ms` steer abort |
| **IE-05** | Wave 1 *(SHIPPED)* | [`psionic#1230`](https://github.com/OpenAgentsInc/psionic/issues/1230) | RTX PRO 6000 (`sm_120`) Tier 0–1 unlocks (`Q4_K`/`Q6_K`/`Q8_0` MoE `dp4a`, `188`-SM CTA scaling, L2 `dvocab`) | **SHIPPED (`psionic@96585bea`):** Fixed 64-bit `Q8S` crash, L2 `dvocab` & coop decode (`188–257 tok/s`; `RC-02`/`RC-05` close gap to `400–1,400+`) |
| **IE-06** | Wave 1 *(SHIPPED)* | [`openagents#14646`](https://github.com/OpenAgentsInc/openagents/issues/14646) | Gateway HTTP/2 keep-alive audit (`inferenceRoutes.ts`) + unified Prometheus 0.0.4 `/metrics` across CUDA/Metal, Cloud TPU (`0.66 ms` scrape), & supervisor (`0.25 ms` scrape) + 8-panel Grafana dashboard | **SHIPPED (`psionic@be1b7d06`, `psionic@c6d320e9`, `e5386af18f`):** Full GPU + TPU observability with `0` PII |
| **IE-17** | Wave 1 *(SHIPPED)* | [`psionic#1237`](https://github.com/OpenAgentsInc/psionic/issues/1237) | Cloud TPU `G1/G2` (`128 GiB` RAM, `4×` ICI `all_gather`) salted prefix pool & dynamic per-slot LoRA bank + `OO-06` `exec-vm-v1` (`psionic#1241`) | **SHIPPED (`psionic@c6d320e9`):** **`1.6 ms` G1 / `14.7–24.5 ms` G2 restore (`34.2–44.5 ms` TTFT @ `99.8–99.9%` hit)** on `16K–32K`; `0.0s` multi-LoRA |
| **IE-18** | Wave 1 *(SHIPPED)* | [`psionic#1238`](https://github.com/OpenAgentsInc/psionic/issues/1238) | Cloud TPU token-budget `</think>` injection (`--think-budget`), ITL-fair `T=32/64/128` prefill & `< 1 step` disconnect abort | **SHIPPED (`psionic@0f8a84b4`):** Strict TPU `GPQA` `84.3% -> 90.91%`; `P99 ITL 30.7–34.0 ms`; `< 30 ms` abort |
| **IE-07** | Wave 2 *(SHIPPED)* | [`psionic#1231`](https://github.com/OpenAgentsInc/psionic/issues/1231) | Hopper `sm_90` native `FP8 (E4M3)` `wgmma` + TMA grouped-MoE & prefill kernels + FlashAttention-3 (`#1226`) | **SHIPPED (`psionic@69abab0d`):** `0` spills; `2.47×` prefill (`3,992 tok/s`), `2.00×` `B=32` (`308.9 tok/s`); **Round 3 (`RC-01..04`) unlocks `22K–32K` prefill & `1,050–1,550+` `B=32..64`** |
| **IE-08** | Wave 2 *(SHIPPED)* | [`psionic#1232`](https://github.com/OpenAgentsInc/psionic/issues/1232) | Blackwell `sm_120` native `NVFP4` (block-16) + `MXFP8` + PDL (`griddepcontrol`) + FlashAttention-4 | **SHIPPED (`psionic@2bdd0e89`):** `0` spills; `153.3 tok/s` `T=1`, `257.4 tok/s` MTP, `4,719 tok/s` `pp2048`, `305.1 tok/s` `B=32`; **Round 3 (`RC-01..05`) unlocks `350–430` `T=1`, `16K–25K` prefill & `950–1,450+` spec** |
| **IE-09** | Wave 2 *(SHIPPED)* | [`psionic#1233`](https://github.com/OpenAgentsInc/psionic/issues/1233) | Automated 3-tier quantization/kernel quality gate (`PPL/AgenticPPL` + `HumanEval/ReasonParity` + tool-call evals) | **SHIPPED:** `#authority qual-gate-3tier.coax` verified on Hopper FP8 & Blackwell NVFP4 |
| **IE-10** | Wave 3 *(SHIPPED)* | [`psionic#1234`](https://github.com/OpenAgentsInc/psionic/issues/1234) | Batch-adaptive speculation controller `K(C, accept_rate)` + multi-slot (`C = 2..4`) MTP verification | **SHIPPED (`psionic@6bb2618b`):** `88 ms` boot calibration, `13/13` greedy parity, `256.3 tok/s` `C=1`, `K=0` @ `C>=8` |
| **IE-11** | Wave 3 *(SHIPPED)* | [`psionic#1235`](https://github.com/OpenAgentsInc/psionic/issues/1235) | Zero-model N-gram + workspace AST speculative drafter + deterministic `<tool_call>` scaffolding skip | **SHIPPED (`psionic@6bb2618b`):** `0.010 µs` N-gram lookup, **`245.3 tok/s` (`2.08×`)** H100 file-edits, lossless `<exec_call>` |
| **IE-12** | Wave 3 *(IN FLIGHT)* | [`psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236) | Deploy `DFlash2 B=8` parallel drafter with warp-ballot `T=1..8` MoE expert dedup (`#1226`) | **Part 1 SHIPPED (`psionic@fd857601` `1.69×` MoE dedup); Part 2 (`v15` drafter distillation + `qwen4-cuda.c` wire-up) in flight** |
| **IE-19** | Wave 3 *(SHIPPED)* | [`psionic#1239`](https://github.com/OpenAgentsInc/psionic/issues/1239) | Cloud TPU batch-adaptive `blk.40` MTP (`K=2..3`) + zero-model N-gram / `<tool_call>` speculation at `B <= 4` | **SHIPPED (`psionic@253e9315`):** **`84.1 -> 306.5 tok/s` (`3.64×`) `B=1`**, **`717.7 tok/s` (`2.12×`) `B=4`**, `0%` `B=128` loss (`1,920.1 tok/s`) |
| **IE-13** | Wave 4 *(SHIPPED + `OO-01`)* | [`openagents#14647`](https://github.com/OpenAgentsInc/openagents/issues/14647), [`#14658`](https://github.com/OpenAgentsInc/openagents/issues/14658) | Unified 4-Plane `oa-fleet-router` (`OWNED`, `CLOUD_TEE`, `CLOUD_TPU`, `PYLON_SWARM`) with KV/LoRA/token-weighted LB | **SHIPPED (`826e61947c`):** `150/150` sticky cache affinity, `0` `--zdr` leaks, 4-plane failover |
| **IE-14** | Wave 4 *(SHIPPED)* | [`openagents#14648`](https://github.com/OpenAgentsInc/openagents/issues/14648) | Automated rolling Day-5.5 Flex-Start renewal, regional GCS weight mirrors (`< 45 s` cold start), 4-step Canary, multi-zone active-active | **SHIPPED (`4f38cb5766`):** Live zero-downtime 4-step Canary cutover (`oa-conf-h100-us-1 -> us-2`), `< 45s` GCS load |
| **IE-15** | Wave 4 *(SHIPPED)* | [`openagents#14649`](https://github.com/OpenAgentsInc/openagents/issues/14649) | Co-located GCP WebSocket Voice cluster (`Cohere STT < 200 ms`, FP8 `Orpheus`/`Kokoro`/`CSM < 150 ms` TTFB, `15 ms` SNAC batch, WebSocket == batch cap) + VLM screenshot prefix cache | **SHIPPED (`psionic@555d6e09`, `efbe1a0a49`):** `15 ms` WS TTS micro-batching, `9.87×` VLM tile cache, `bootstrap-voice.sh` *(standing L4 VMs & `W4.3.4` FP8+Matryoshka embeddings tracked in `RC-12`)* |
| **IE-16** | Wave 4 *(SHIPPED + v2 `OO-22`)* | [`openagents#14650`](https://github.com/OpenAgentsInc/openagents/issues/14650), [`#14664`](https://github.com/OpenAgentsInc/openagents/issues/14664) | Weekly 4-Plane TCO & Standby Pylon Demand-Wakeup Controller (`tco-wakeup-policy.coax`, `fleetTcoWakeupController.ts`, `scripts/fleet-weekly-tco-report.ts`) + 5-profile jittered `psionic-bench` suite (`A–E`) + `nsys`/`ncu` cadence | **SHIPPED (`499e7e3f21`, `c2d98a39d5`):** Continuous 4-plane USD economics & Schmitt-trigger Standby Pylon wakeup (`kind: 31991`) |
| **IE-20** | Wave 4 *(SHIPPED)* | [`psionic#1240`](https://github.com/OpenAgentsInc/psionic/issues/1240) | V2 single-process zero-flip TPU daemon (`0.0s` `SERVE <-> TRAIN` micro-step interleaving on `v6e-8` & `tpu7x`) | **SHIPPED (`psionic@d4fdb351`):** `780` interleaved steps, **`0` mode flips**, `0 B` HBM leak, `P99 ITL = 29.30 ms`, `2.99 ms` slot promotion |

---

## Part V — Post-Round-2 Roofline Gap Audit & Handoff to Round 3 (`RC-01`–`RC-12`)

With `19 / 20` Round-2 issues shipped (`psionic#1236` finishing on H100), Cloud TPU met or exceeded every Round-2 latency/speculation goal (`306.5 tok/s` `B=1`, `24–48 ms` `32K` G2 TTFT, `0.0s` V2 zero-flip `SERVE + TRAIN`), while CUDA Wave 2/3 unlocked `1.5×–2.5×` speedups (`3,992 tok/s` prefill & `308.9 tok/s` `B=32` on H100; `257.4 tok/s` MTP & `4,719 tok/s` prefill on RTX PRO 6000) — **still sitting at only `11%–25%` of physical HBM3/GDDR7 and Tensor Core rooflines** (`224–304 W` on `700 W` H100; `240–283 W` on `600 W` PRO 6000).

**Why we did not yet hit the `20K–30K tok/s` prefill / `1,000–1,500 tok/s` decode ceiling — and how Round 3 (`RC-01`–`RC-12`) `2×–6×`s throughput from here:**
1. **`wy_chunks = 0` Serial GDN Prefill (`RC-01`):** `30 / 40` Qwen4 layers run a sequential scalar token loop (`qwen4-cuda.c:7481–7499`) with `prefill_chunk <= 1024`. Replacing it with **Chunkwise Parallel `WY` Gated DeltaNet (`B_chunk = 64` Tensor Core `wgmma`/`mma`) + `4K–8K` idle prefill chunks** unlocks **`22,000–32,000+ tok/s` H100** & **`16,000–25,000+ tok/s` Blackwell** prefill (`5.5×–8×`).
2. **Per-Slot Fork-Join Loops in `qwen4_step_slots` (`RC-03`):** `FA3`/`FA4` were only wired into single-slot prefill; `B = 2..32` runs per-slot `for (j = 0; j < n_slots; j++)` loops (`> 3,500` graph nodes at `B=32`). Replacing them with **batched `BF16`-state GDN (`grid = B × 32`) + paged split-KV `FA3`/`FA4`** unlocks **`1,050–1,550+ tok/s` (`B = 32..64`, `~$0.51–$1.38/1M`)**.
3. **Token-Outer Weight Reload in `q4_sm90_fp8_gemv_small` & `524` Unfused Launches/Step (`RC-02`, `RC-04`, `RC-05`, `RC-06`):** Register-hoisting `uint4` weights across `tk = 0..T-1`, fusing `RMSNorm + ActQuant` + `SharedExpert = Expert #256` + `HC` epilogues (`524 -> ~115` launches/step), persistent `DeepGEMM` MoE scheduling, `FP8/NVFP4` `DFlash2` (`< 1.5 ms` draft) + GPU-resident Philox rejection sampling (`-7.06 ms`), and direct `BF16 -> FP8/NVFP4` pre-swizzled bundles push `T = 1` to **`280–430 tok/s`** and `C = 1` coding spec to **`550–780+ tok/s` (H100)** & **`950–1,450+ tok/s` (RTX PRO 6000)**.
4. **Cloud TPU `32×` Redundant Dense Expert Loop & Metal 4 Megagraph (`RC-07`–`RC-12`):** Token-compacted `[EL, Cap, D]` ragged/bucketed MoE + `WY` GDN + `v6e` `INT4`/`FP8` MoE + TPU `DFlash2` push TPU prefill **`8×–10×` (`24K–50K+ tok/s`)** and `B = 128..256` **`2.5×–3.5×` (`4.5K–12K tok/s`, `~$0.52–$0.85/1M`)**, while Metal 4 Single-ICB + `DFlash2`/AST N-gram pushes `M5 Max` coding decode **`4.5×–6.8×` (`85 -> 380–580+ tok/s`)**.

Full blueprint, exact file/line citations, roofline math, and 4-lane zero-collision schedule: [**`docs/psionic/2026-12-12-round3-roofline-closure-plan.md`**](./2026-12-12-round3-roofline-closure-plan.md).

---

## Appendix: Key Reference Papers & Tools Highlighted in *Inference Engineering* Relevant to Psionic

- **Attention & Memory:** FlashAttention 1–4 (Dao et al., 2022–2025), PagedAttention (Kwon et al., SOSP 2023), Ring Attention (Lin et al., 2023), SageAttention (Zhang et al., 2024), CacheBlend (Yao et al., EuroSys 2024), LMCache, NVIDIA Dynamo KVBM.
- **Kernels & Low-Precision:** CUTLASS / CuTe (NVIDIA), DeepGEMM (DeepSeek-AI, Hopper FP8), FlashInfer (Ye et al., 2025), AWQ / SmoothQuant / GPTQ / ModelOpt, Blackwell `NVFP4` & `MXFP8` microscaling.
- **Speculation:** Speculative Decoding (Leviathan et al., ICML 2022), Medusa (Cai et al., 2024), EAGLE / EAGLE-2 / EAGLE-3 (Li et al., 2024–2025), Lookahead Decoding (Fu et al., 2024), SpecVLM (Huang et al., 2025).
- **Distributed Serving & Reliability:** *Beyond the Buzz: A Pragmatic Take on Inference Disaggregation* (Mitra et al., 2025), *The Llama 3 Herd of Models* (Grattafiori et al., 2024 — `1 / 50,000` GPU-hour failure rate), NVIDIA Dynamo, *AI Systems Performance Engineering* (Fregly, 2025), *Evals for AI Engineers* (Shankar & Husain, 2026).
