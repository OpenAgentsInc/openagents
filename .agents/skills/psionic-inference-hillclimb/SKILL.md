---
name: psionic-inference-hillclimb
description: >-
  Scientific ceiling-first hill-climbing workflow for Psionic inference serving
  (psionic-qwen4-serve, psionic-inkling-serve, PQ4A, DFlash2, Metal 4, CUDA,
  Cloud TPU PJRT) and /rsi targetKind "psionic_inference": THEORY.md roofline
  gates, interleaved ctl -> cand -> ctl promotion, PLAN.md negative-result
  ledger, 3-strike plateau breakdown, 4-level lossless kernel verification, and
  #14680/#14688 hardware isolation.
when_to_use: >-
  When hill-climbing, benchmarking, profiling, or running autonomous /rsi
  psionic_inference shifts on Psionic decode/prefill throughput (c1/cN tok/s),
  TTFT, startup latency, speculative decoding, KV/GDN capacity, or custom
  Coax Metal/CUDA/PJRT kernels.
argument-hint: "<objective> [--url http://127.0.0.1:8093/v1]"
---

# Psionic Inference Scientific Hill-Climbing Workflow (`SYB-09`)

Read the canonical specifications before changing any Psionic launch flag, sidecar policy, or Coax kernel:
- **Forensic Audit & Adaptation Plan (`SYB-01`–`SYB-10`):** [`docs/psionic/2026-12-18-sybil-inference-optimisation-adaptation-plan.md`](../../../docs/psionic/2026-12-18-sybil-inference-optimisation-adaptation-plan.md)
- **Interleaved Benchmark & Roofline Gate (`SYB-01` / `SYB-02`):** [`apps/psionic-code/scripts/bench-pq4a-tps.ts`](../../../apps/psionic-code/scripts/bench-pq4a-tps.ts) & [`apps/psionic-code/src/chat/pq4aBench.ts`](../../../apps/psionic-code/src/chat/pq4aBench.ts)
- **`/rsi` `psionic_inference` Target Profile:** [`apps/psionic-code/src/chat/rsiMode.ts`](../../../apps/psionic-code/src/chat/rsiMode.ts) & [`packages/shared/src/rsi-service.ts`](../../../packages/shared/src/rsi-service.ts)
- **Deep Equations, Templates & 4-Level Kernel Checklist:** [`references/kernel-and-roofline-gates.md`](./references/kernel-and-roofline-gates.md)

---

## 1. Upfront Physics & Inventory Gate (`THEORY.md` First — `SYB-01` / `psionic#1282`)

Never mutate a flag or kernel before materializing **`THEORY.md`**, **`PLAN.md`**, and **`ledger.jsonl`** in the active hill-climb workspace (`/rsi` with `targetKind: "psionic_inference"` scaffolds all three automatically before Shift 1):

1. **Measure Real Device Bandwidth & Sustained FLOPS:**
   Run `psionic-qwen4-serve --probe-roofline --json` (and/or inspect `GET /server_info` `roofline` telemetry). Record **measured** device-to-device copy bandwidth (`GB/s`), peak `4096^3` GEMM `TFLOPS`, and **sustained `8192^3` GEMM `TFLOPS`** (capturing thermal/power clock droop — never copy vendor datasheet peaks).
2. **Compute Closed-Form Practical Ceilings (`roofline-ceiling.coax`):**
   Use exact checkpoint tensor byte sizes (never `params * bits`) and MoE active-expert union traffic $1 - (1 - \text{top\_k}/E)^{(k+1)N}$ to record:
   - **`c1` single-stream decode ceiling (`tok/s`)** and **`cN` concurrent aggregate ceiling (`tok/s`)**
   - **Cold unique prefill ceilings (`tok/s`)** at `4K`, `32K`, and `128K` context
   - **Max concurrent full-context `{QSA KV + GDN recurrent + conv}` hybrid slots** under `memory-budget.coax` / `metal-guard.coax`
   - **Current `% of practical ceiling`** (`observed_tok_s / ceiling_tok_s`)
3. **Refuse Physically Impossible Targets Upfront (`PHYSICS_CEILING_EXCEEDED`):**
   If the requested stretch goal exceeds `100%` of the measured practical ceiling, halt blind flag tuning immediately and report the arithmetic gap: surpassing `100%` requires reducing per-step weight bytes (quantization), increasing accepted tokens per verify step $a(k)$, or moving to higher-bandwidth silicon.

---

## 2. Cheapest-First Psionic Lever Ladder (6 Ordered Tiers)

Climb strictly in order of `(ceiling_gap * likelihood) / engineering_cost`. Do **not** jump to Tier 6 Coax kernel surgery while cheaper runtime/speculation levers remain untested:

1. **Tier 1 — Persistent Kernel Caches (`SYB-07`) & `--cache-ram` / Pinned DMA Staging (`#1280`):**
   Verify SHA-256 identity-keyed NVRTC cubin, Metal `MTLBinaryArchive`, and serialized PJRT XLA executable hits under `~/.openagents/cache/psionic-kernels/` (`cache-security.coax`, `kernel_cache_hit: true`; `1` compile worker when free host RAM `< 8 GiB`) plus `--cache-ram` / `mmap` / pinned DMA weight staging.
2. **Tier 2 — Graph & Buffer-Donation Health (`0` Fallback Launches):**
   Verify Metal 4 Single-ICB / Megagraph capture, CUDA Graph replay, or Cloud TPU PJRT StableHLO buffer donation executes with **`0` eager fallback launches** and **`0` per-step host synchronization stalls**.
3. **Tier 3 — Per-Step Speculative Decoding (`SYB-03`, `SYB-04`):**
   - **Sound Draft-Only Vocab Pruning (`SYB-03`):** Bind `DraftVocabHead` (`>= 98.5%` ATIF coding + tool-call token coverage, `<= 96 MB` inside SLC/L2) *exclusively* to `DFlash2` / `MTP` proposals while `TargetLmHead` (`248,320` rows) **unconditionally** verifies and samples full vocabulary (`0` `RC-06`-class target vocabulary truncation).
   - **Online `k(N, ctx)` Controller (`SYB-04`):** Wire `#authority` `draft-length.coax` (`dl_choose` / `dl_never`) across `(active_slots, ctx_len)` buckets (`k == 0` must bypass `DFlash2` / `blk.40` forward with `0.0 ms` tax); verify multi-query decode-style verify attention (`q4k_qsa_decode_mq`), `#authority` `512`-bit warp/simd-ballot MoE deduplication (`q4_dflash_moe_dedup_512`), `POST /v1/workspace-context` AST/n-gram feeds, and **100% GPU target argmax / Gumbel-max sampling** (never scan `248K` floats on CPU).
4. **Tier 4 — Hybrid QSA KV + GDN/Conv Slot Sizing, Prefix Cache Hits & Chunked Prefill (`#1278`):**
   Tune `{QSA KV + BF16/F32 GDN + conv}` slot geometry, verify G1/G2/L3 prefix cache hits (`cached_tokens > 0` on warm multi-turn sessions via `POST /v1/prefix-prewarm`), verify `WY-64` chunkwise GDN prefill (`gdn-wy.coax`), and balance chunked prefill size against active decode ITL stalls.
5. **Tier 5 — Opt-In `QzCard`-Isolated `fast-int8` Hadamard Prefill (`SYB-08`):**
   Only when compute-bound lossy prefill is explicitly permitted, evaluate `--prefill-profile fast-int8` (`"workstation-lossy-prefill-int8"`, isolated via `QzCard` so `"exact-qualification"` is never silently altered and `T=1..8` decode/verify stays bit-exact), gated on `mean_kl <= 0.02`, `>= 97%` top-1 agreement, `100%` `P2`/`P3` tool parity, and `100%` `P7` needle retrieval.
6. **Tier 6 — Post-Plateau Coax Kernel Surgery (`psionic/lib/*/kernels*.coax`):**
   Entered **only** after a documented 3-strike `STATUS` bottleneck breakdown in `PLAN.md`: inspect register/VGPR occupancy vs. spilling across `M = 1..64`, audit generated LLVM IR / PTX / SASS / Metal AIR, retune threadgroup/warp tiles, and verify GPU memory-model fences. Keep 100% of shipped inference in pure Coax + thin C11/Metal 4/CUDA/PJRT hosts (never adopt Python/Docker serving engines).

---

## 3. Non-Negotiable Experiment & Verification Gates

1. **One Change Per Shift & Interleaved `ctl -> cand -> ctl` (`SYB-02`, `#14880`):**
   - Mutate **exactly one causal variable** per Challenger config (`bench.coax` single-variable identity).
   - Benchmark exclusively with serialized interleaved waves (`>= 6` reps, `P50` medians, post-boot warm-up discarded):
     ```sh
     timeout 600 bun apps/psionic-code/scripts/bench-pq4a-tps.ts \
       --interleave ctl,cand,ctl --reps 6 \
       --ctl-url "$CTL_URL" --cand-url "$CAND_URL" \
       --ledger ./ledger.jsonl
     ```
   - Account tokens strictly from server `usage` stats (`decode = (outputTokens - 1) / (t_last - t_first)`, `cN = sum(outputTokens) / (max(t_end) - min(t_start))`; cold SplitMix64 `[doc seed-ns]` `4K/32K` prefill reported separately from warm `prewarmPrefix()`).
   - **Promotion Rule (`bn_promote_interleaved`):** Promote **only** if `median(cand) > max(median(ctl_pre), median(ctl_post))`, `0` failed/`LOOP`/`UNBALANCED_THINK`/`ON_BATTERY`/`ENV_DRIFT`/`THERMAL_THROTTLE` flags, and **no secondary metric (`aggregate_effective_tok_s`, `ttft_p50_ms`, `e2e_p50_ms`, `cold_prefill_4k_tok_s`, `cold_prefill_32k_tok_s`) regresses `> 3.0%`**. Otherwise revert cleanly.
2. **`PLAN.md` Persistent Negative-Result Ledger (Compaction-Proof):**
   - Log **every** rejected, rolled-back, or within-noise experiment permanently in `PLAN.md` (and `rsi_record_experiment` so `RsiSessionLoop.negativeResults` survives context compactions) with its `ctl_pre / cand / ctl_post` medians, regression/noise verdict, and falsified physical hypothesis (e.g., *"small-kernel fusion gave `0.0%` under Single-ICB graph capture"*, *"software prefetch spilled VGPRs and regressed `M=16`"*). Never re-attempt a logged dead end without a new physical mechanism.
3. **3-Strike Plateau Rule (`STATUS` Bottleneck Breakdown):**
   - Three consecutive non-promoting / within-noise shifts (`plateauStreak >= 3`) trigger a formal **plateau** and require writing a `## STATUS — 3-Strike Plateau Bottleneck Breakdown` section in `PLAN.md` attributing remaining wall-clock time (memory bus vs. GEMM pipe vs. dispatch/sync vs. draft verify amplification) before touching `psionic/lib/*/kernels*.coax`.
4. **4-Level Lossless Kernel Gate + `#authority` Mutation + `P1`–`P8` Qualification (`SYB-05`, `SYB-10`):**
   Every custom Coax kernel or serving preset change MUST pass all four levels in order before promotion:
   - **`(1)` Weights bit-identical:** Exact checkpoint & quantized tensor SHA-256 / byte parity.
   - **`(2)` Per-layer output vs. `fp64` across EVERY served row count `M` (`1..8, 16, 32, 64`):** Verifies single-token decode (`M=1`), `DFlash2` verify (`M=2..8`), concurrent decode, and prefill tiles (`M=16, 32, 64`).
   - **`(3)` Graph / Single-ICB / Megagraph replay vs. eager parity:** Bit-identical or zero-drift outputs across repeated graph replays and `(N, ctx)` bucket transitions.
   - **`(4)` Full-model KL & greedy equivalence:** Inspect full-vocab logits at the *first* divergent token to distinguish benign `< 0.02 nat` top-2 floating-point ties from real numerical bugs; plus `./vendor/coax/coax/bin/coax mutate FILE --changed origin/main --jobs 4` (**`0` surviving mutants** on `#authority` files), **`P1`–`P8` qualification** (`P7` `50%/85%` exact 3-needle passkeys + `P8` concurrent `N x ctx` soak), and clean-pin rebuild A/B parity (`SYB-10`).

---

## 4. Mandatory OpenAgents Hardware Isolation (`#14680`, `#14688`, `SYB-06`)

1. **Zero Touch on Live Production TEE / TPU Serving Units (`#14680`):**
   - **NEVER** stop, restart, compile on, or benchmark live production units (`psionic-qwen4-conf.service`, `psionic-inkling-*.service`, `psionic-csm-serve.service`, `psionic-embed-serve.service`, `psionic-transcribe-serve.service`, `psionic-qwen4-tpu-serve`) on `oa-conf-h100-us-2`, `oa-conf-h100-2`, `oa-conf-g4-us-1`, `oa-serve-us`, or `oa-serve-asia` (`10-prod-lock.conf` enforces `RefuseManualStop=yes`), and never downgrade `--zdr` / `confidential/*` traffic.
   - Run CUDA hill-climbs strictly on **`psionic-rtx6000-pylon`** or ephemeral Flex-Start/Spot benchmark VMs (`scripts/gcp-confidential-gpu/provision.sh`, torn down immediately after verification), and roll out production TEE binaries solely via `scripts/deploy-psionic-conf.sh`.
2. **Local macOS Metal Lock, Disk Headroom & Graceful Abort Drain (`#14688`, `SYB-06`):**
   - Respect `/tmp/psionic-metal-heavy.lock` (`metal-guard.coax`) and `/tmp/psionic-pq4a-bench.lock`; never bypass Metal swap/UMA admission guards and maintain **`>= 80 GiB` free disk headroom** (`scripts/mac/disk-janitor.sh`).
   - Never invoke `sudo` memory probes or mutate host OS power profiles; read in-process `gpu_resident_bytes` / `peak_footprint_bytes` from `GET /server_info` and passive `pmset -g batt` / sysfs telemetry.
   - Before stopping or reconfiguring any local `psionic-*-serve` sidecar, send `POST /v1/abort` (`{"abort_all": true}`) and wait for `/health` `in_flight == 0` (up to `10 s` bounded deadline) before `SIGTERM` so Metal/CUDA command queues never wedge mid-prefill.
