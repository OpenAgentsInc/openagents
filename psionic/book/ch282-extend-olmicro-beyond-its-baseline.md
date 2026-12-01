# 282. Extend Olmicro: depth looping, MoE upcycling and ultra-long context

> **Status: unimplemented — design draft.** This chapter specifies three
> architectural extensions built on top of trained or forked Olmicro
> checkpoints: Inkling-style looped hybrid super-blocks, Branch-Train-MiX
> sparse MoE upcycling from chapter 280's swarm branches, and 256K–1M
> ultra-long context via NoPE + quantized hybrid KV caches. None of these
> extensions has been trained or qualified yet.

Once Psionic executes, differentiates, pretrains, and swarm-trains baseline
Olmicro to parity (chapters 275–281), the payoff is **experimenting beyond
the baseline at affordable compute**. Because Olmicro's 5-layer
`[4 x GDN + 1 x NoPE attention]` super-block is modular, clean, and narrow
in `d_model`, three high-leverage architectural extensions plug straight into
existing Psionic machinery without inventing a new runtime.

## Extension 1: Depth-looped hybrid super-blocks (Olmicro x Inkling)

[Chapter 267](ch267-a-looped-moe-transformer.md) implemented Inkling 2
Mini's 3-pass middle-layer transformer loop (`prelude -> L passes of middle
-> postlude`) with explicit `(layer, loop_pass)` KV-cache indexing. Applying
the same recurrence to Olmicro's middle **5-layer hybrid super-blocks** tests
a novel question neither Inkling nor Olmicro answered alone: *does looping
a Gated DeltaNet + NoPE super-block compound multi-step reasoning and state
tracking at constant weight footprint?*

- **Structure (example on Olmicro 810M, 15 layers = 3 super-blocks):**
  - Prelude: super-block 0 (layers `0..4`, 1 pass).
  - Looped core: super-block 1 (layers `5..9`, executed `L = 1, 2, 3` passes
    per token with optional lightweight per-pass RMSNorm scales and a
    zero-initialized residual gate so `L = 1` reproduces the base checkpoint
    bit-for-bit at initialization!).
  - Postlude: super-block 2 (layers `10..14`, 1 pass).
- **Per-pass state contract:** Every loop pass `p in 0..<L` owns its own
  GDN FP32 recurrent state `S[layer, p]`, conv1d history `C[layer, p]`, and
  NoPE KV cache `KV[layer, p]`—preventing cross-pass state corruption during
  prefill and single-token decode.
- **Test-time compute scaling:** Train with mixed `L in {1, 2, 3}` (like
  `TML-d24-varloop-research`) and measure accuracy vs. latency across
  `L = 1, 2, 3, 4` on `state_bench_v2`, `MATH-500`, and Coax synthesis.

## Extension 2: Branch-Train-MiX sparse MoE upcycling (`ch061`, `ch280`)

Olmicro's SwiGLU MLPs are unusually wide (`intermediate_size = 8 * d_model`),
accounting for roughly `70%+` of non-embedding FLOPs. Take `E = 4` or `8`
domain-specialized swarm branches trained asynchronously in
[chapter 280](ch280-split-olmicro-across-a-pylon-swarm.md) (e.g., general,
Coax/systems code, formal math, long-context retrieval):

1. **Average the shared 4:1 GDN + NoPE trunk** (and embeddings/LM head)
   across the `E` branches to form one shared sequence-mixing spine.
2. **Pack the `E` branch MLPs into sparse top-k experts** (`k = 2` active
   out of `E = 8`, reusing [chapter 61](ch061-a-few-experts-then-a-router.md)'s
   top-k router and load-balancing loss)—either keeping each full branch MLP
   as one expert, or splitting each `8 * d_model` MLP into fine-grained
   `2 * d_model` experts (`k = 4` active of `16`).
3. **Continue training briefly (10–25B tokens)** via DiLoCo swarm or single
   cluster so the router converges while active FLOPs per token stay near the
   base model's cost.

## Extension 3: Ultra-long context (256K–1M tokens) via NoPE + quantized KV

Because 80% of Olmicro's layers are O(1)-memory Gated DeltaNet and the
remaining 20% are **NoPE** (no RoPE wavelength collapse), scaling context
from 64K to 256K or 1M tokens requires shrinking only the 20% full-attention
KV caches:

- **Q8_0 / FP8 KV cache (`ch050`, `ch269`):** Halving KV bytes on the 6
  full-attention layers of Olmicro 2.7B cuts 256K KV memory from `6.00 GiB`
  (BF16) to **`3.00 GiB`** (Q8_0), while the 24 GDN layers remain constant
  at **`48 MiB` (FP32)**.
- **Optional hybrid SWA + global NoPE mix (`ch062`):** On 2.7B's 6
  full-attention layers (`4, 9, 14, 19, 24, 29`), test keeping layers `14`
  and `29` global NoPE while giving the other four a bounded window +
  attention sinks (`W = 32,768`), reducing 1M-token context memory on 2.7B
  from `12.05 GiB` (Q8_0 all-global) to **`4.55 GiB`**—fitting a 1M-token
  repository context inside a single 16–32 GB Apple Silicon Mac!

## Worked calculation: memory of looped + 1M hybrid extensions on 2.7B

Check the exact state budget for Olmicro 2.7B (`6` attention layers, `24`
GDN layers, `8` KV heads, `16` GDN heads) under Extension 3 at `T = 1,048,576`
(1M tokens) with Q8_0 KV (`1 B` + scale ≈ `1.0625 B/elem`), 2 global NoPE
layers + 4 SWA-32K layers, and mandatory FP32 GDN recurrent state:

```text
2 global NoPE layers (1M tokens, Q8_0):
  2 * 2 * 8 * 128 * 1,048,576 * 1.0625 B = 4,563,402,752 B = 4.25 GiB
4 SWA-32K layers (32,768 tokens, Q8_0):
  4 * 2 * 8 * 128 * 32,768 * 1.0625 B    =   285,212,672 B = 0.27 GiB
24 GDN layers (FP32 recurrent state, O(1) in T):
  24 * 16 * 128 * 256 * 4 B              =    50,331,648 B = 0.05 GiB
Total 1M-token context state             = 4.57 GiB
Weights (2.7B in Q4/NVFP4 ~1.50 GiB) + 4.57 GiB = 6.07 GiB total!
```

Compare with an all-attention 30-layer BF16 1M KV cache: `30 * 4 GiB = 120 GiB`.

## Deliberately broken cases and honest extension rules

- **Zero-init loop identity check:** A newly looped checkpoint at `L = 1`
  (or with zeroed loop-delta gates) must match the unlooped base checkpoint's
  logits bit-for-bit; any non-zero drift fails initialization before training.
- **Router collapse trap:** In MoE upcycling, dropping the auxiliary
  load-balance term and observing `> 90%` tokens routed to one expert must
  trigger the `moe_router_collapse` diagnostic and fail promotion.
- **No inherited benchmark claims:** An extended checkpoint (looped, MoE, or
  SWA-1M) is a **new model profile** with its own digest; it inherits none of
  baseline Olmicro's scores and must beat baseline at matched active FLOPs or
  context memory on held-out RULER, HELMET, StateBench v2, MATH-500, and code
  suites to pass [chapter 241](ch241-gates-that-can-say-unverifiable.md).

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-loop.coax` | Per-`(layer, loop_pass)` GDN/KV state indexing and variable-loop hybrid super-block runner |
| `psionic/lib/olmicro-moe.coax` | Branch-Train-MiX weight packer and sparse top-k MLP router over Olmicro's shared 4:1 trunk |
| `psionic/lib/olmicro-longctx.coax` | Q8_0 KV compression, global-vs-SWA NoPE layer schedule, and 256K–1M residency planner |
| `psionic/examples/olmicro-extend.coax` | Bounded CPU example checking loop-1 identity, MoE router-collapse refusal, and 1M state accounting |

Promotion requires passing the bounded CPU extension checks and qualifying at
least one real trained extension on Olmicro 275M or 810M with paired
baseline-vs-extension receipts showing measured gain beyond the noise floor
under matched compute or memory budgets.
