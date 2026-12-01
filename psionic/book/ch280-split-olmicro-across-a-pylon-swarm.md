# 280. Split Olmicro across a Pylon swarm

> **Status: unimplemented — design draft.** This chapter specifies three
> ways to split Olmicro training and specialization across a decentralized
> swarm of heterogeneous consumer Macs and NVIDIA Pylons, composing Part
> XXVIII's DiLoCo windows, Byzantine verifier and Quarantine Optimizer
> (chapters 272–274) with Part XX's stage splitting (chapter 186). No
> distributed Olmicro swarm run has been executed yet.

Ai2 trained Olmicro 275M on 32 H100s and Olmicro 2.7B on 128 B300s using
tight InfiniBand HSDP. Independent researchers and the OpenAgents Pylon
network rarely hold 128 colocated B300s—they hold dozens or hundreds of
heterogeneous Apple Silicon Macs and consumer NVIDIA GPUs over WAN links.
Olmicro's compact weights (`0.51–5.01 GiB` BF16), clean 5-layer hybrid
super-blocks, and **1,707 forkable checkpoints** make it the ideal live
workload for [Part XXVIII](ch272-bounded-training-windows-and-diloco.md)'s
Byzantine-safe decentralized training stack.

## Three swarm-splitting architectures for Olmicro

Psionic supports three distinct swarm topologies over the same checkpoint
and shard authorities, chosen by model size, memory per peer, and goal:

### 1. Data-parallel DiLoCo swarm (`ch272`–`ch274`)

Every Pylon holds a full replica of Olmicro 275M, 450M, 810M, or 1.4B (or
a quantized/LoRA replica of 2.7B) and executes bounded **`TrainingWindow`**
leases from [chapter 272](ch272-bounded-training-windows-and-diloco.md):

1. **Shard & parent lease:** Each worker leases an immutable, decontaminated
   data shard (Dolma 3 Stage 1 slice, Stage 2 midtrain slice, or verified
   trajectory shard) and a pinned parent Olmicro checkpoint `theta_t`
   (either step `0` or any of the 1,707 released intermediate checkpoints).
2. **Local inner loop (`H` steps):** Each worker runs `H = 100..500` inner
   `SkipStepAdamW` steps locally (`<= TW_MAX_INNER_STEPS = 500`), needing
   **zero WAN communication** during the inner loop.
3. **Compressed pseudo-gradient upload (`<= 64 MiB`):** At window end, the
   worker forms `delta_k = theta_t - theta_t^{(k)}`, compresses it under
   `TW_MAX_BYTES_OUT` (via block-quantized INT8/FP8 residuals, top-k sparse
   deltas with error feedback, or low-rank / subspace projection for 1.4B–2.7B),
   and submits a signed receipt.
4. **6-tier Byzantine verification (`ch273`) & Quarantine promotion (`ch274`):**
   Every submitted `delta_k` passes [chapter 273](ch273-byzantine-verification-for-public-training.md)'s
   Tiers 0–5 ladder (schema/bounds, digest binding, L2 norm fence, cosine
   alignment against honest anchors, sampled replay on a trusted validator,
   and coordinate-wise trimmed mean) before the outer Nesterov optimizer
   produces a quarantined candidate `theta_{t+1}` promoted only if it clears
   [chapter 274](ch274-the-quarantine-optimizer.md)'s held-out gates—rolling
   back atomically with suspect-window exclusion if any gate regresses.

### 2. Super-block pipeline splitting across a mesh (`ch186`, `ch197`)

When a single peer's memory cannot hold a full 1.4B/2.7B training state
(weights + FP32 master copy + AdamW first/second moments + activations at
64K), split along Olmicro's natural **5-layer hybrid super-blocks**
(`[4 x GDN + 1 x NoPE attention]`):

- **275M:** 2 super-blocks (layers `0..4`, `5..9`).
- **450M / 810M:** 3 super-blocks (`0..4`, `5..9`, `10..14`).
- **1.4B:** 4 super-blocks (`0..4`, ..., `15..19`).
- **2.7B:** 6 super-blocks (`0..4`, ..., `25..29`).

Each stage boundary carries only the `[microbatch, seq_len, d_model]`
residual tensor (e.g., `d_model = 1,536` for 2.7B—narrower than standard 3B
transformers because Olmicro keeps a narrow residual stream and wide
`8 * d_model` MLPs!). Activations and backward `d_hidden` travel inside
[chapter 186](ch186-split-a-model-into-stages.md)'s versioned,
checksummed boundary frames with microbatch 1F1B scheduling and explicit
stage-failure timeouts.

### 3. Asynchronous Branch-Train-Merge (BTM) specialist swarms

Fork a shared Olmicro checkpoint (e.g. `stage1-final` or `stage2-final`)
into `M` independent specialist swarms training asynchronously on distinct
domain shards (systems/Coax code, formal math, long-context retrieval,
structured tool calling). Each branch evolves independently via DiLoCo,
publishes held-out domain and retention receipts, and either:

- **Merges back into one dense trunk** (uniform / Fisher-weighted / TIES /
  DARE weight averaging gated through the Quarantine Optimizer), or
- **Feeds into Chapter 282's Branch-Train-MiX sparse MoE upcycling**,
  turning specialist MLP branches into routed experts without losing domain
  sharpness.

## Worked calculation: WAN bandwidth and outer-step Nesterov update

Verify both the communication budget and one outer DiLoCo step by hand:

1. **WAN communication savings for Olmicro 275M (`275.5M` params, `H = 250`
   inner steps, `global_batch = 2.62M` tokens/step):**
   - Synchronous FP32 all-reduce every step: `2 * 275.5M * 4 B = 2.20 GB`
     every step -> **`550 GB` over 250 steps** (`~655M` tokens).
   - DiLoCo window (`H = 250`, 10% top-k INT8 sparse delta with error
     feedback): `27.55M * (1 B value + 2 B delta-index) ≈ 82.7 MB` (or
     two `42 MiB` chunked windows, or `5%` top-k = `41.3 MiB <= 64 MiB`
     `TW_MAX_BYTES_OUT`) once per 250 steps — a **`> 6,000x` reduction**
     in WAN traffic, feasible on a `100 Mbit/s` home uplink in `3.5 s`.
2. **Byzantine-safe outer Nesterov update on 1 coordinate (`K = 5` peers,
   trim `f = 1` from each tail, outer LR `eta = 0.7`, momentum `mu = 0.9`):**
   ```text
   Submitted pseudo-gradients from 5 Pylons (peer 4 is a sign-flip attacker):
     deltas = [+0.020, +0.024, +0.018, +0.022, -4.000]
   Sorted:  [-4.000, +0.018, +0.020, +0.022, +0.024]
   Trimmed mean (drop 1 low, 1 high):
     g_bar = (0.018 + 0.020 + 0.022) / 3 = +0.020
   Outer Nesterov step from theta = 1.000, prev_v = 0.000:
     v_new     = 0.9 * 0.000 + 0.020 = 0.020
     theta_new = 1.000 - 0.7 * (0.9 * 0.020 + 0.020) = 1.000 - 0.0266 = 0.9734
   ```
   Without trimming, the attacker shifts `g_bar` to `-0.783` and explodes
   `theta_new` to `+2.042`; the trimmed-mean aggregator and Tier-2 norm fence
   isolate the poisoning completely.

## Deliberately broken cases and refusal rules

- **Mixed-architecture or mixed-tokenizer peer submission:** A worker that
  trains on GPT-2 pre-tokenized shards or a different parent digest is
  refused at Tier 1 (`parent_digest_mismatch` / `shard_authority_refused`).
- **Stale window replay or oversized upload:** Any `delta_k` exceeding
  `TW_MAX_BYTES_OUT` or arriving after `lease.expires_at_s` is rejected
  atomically before entering aggregation.
- **Silent degradation on a BTM merge:** A merged candidate whose held-out
  general perplexity regresses beyond [chapter 240](ch240-how-far-a-metric-moves-by-itself.md)'s
  noise floor (even if domain perplexity improves) is blocked by
  [chapter 274](ch274-the-quarantine-optimizer.md)'s Quarantine Optimizer
  and rolled back atomically.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-swarm.coax` | `#authority` DiLoCo outer Nesterov loop, error-feedback top-k/INT8 delta codec, and BTM merger bound to `ch272`–`ch274` |
| `psionic/lib/olmicro-pipeline.coax` | 5-layer hybrid super-block stage splitter and 1F1B activation/gradient boundary framing |
| `psionic/tools/olmicro-swarm-round.coax` | End-to-end swarm coordinator driving heterogeneous Metal + CUDA Pylons over `diloco-round` |
| `psionic/examples/olmicro-swarm.coax` | Bounded CPU multi-peer DiLoCo + 1-attacker trimmed-mean + Quarantine rollback example |

Promotion requires: (1) a verified multi-peer CPU simulation showing DiLoCo
matches centralized Stage 1 / Stage 2 loss trajectory on a mini-Olmicro
model within declared tolerance while blocking all 7 planted attacks from
[chapter 273](ch273-byzantine-verification-for-public-training.md), (2) a
real heterogeneous multi-node run (at least one Apple Silicon Metal Pylon
plus one NVIDIA CUDA Pylon) training/forking Olmicro 275M across 5+ DiLoCo
rounds with measured WAN bytes, wall time, and Quarantine promotion receipts,
and (3) a verified 2-stage super-block pipeline parity run matching unsplit
gradients within FP32 tolerance.
