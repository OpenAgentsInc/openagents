# 276. Execute Olmicro on CPU, Metal and CUDA

> **Status: unimplemented — design draft.** This chapter specifies native
> forward execution and greedy/sampled decoding for Olmicro (275M–2.7B) in
> Psionic on CPU, Apple Silicon Metal, and NVIDIA CUDA, reusing and extending
> the Gated DeltaNet kernels of chapters 11, 42, 44 and 47. No Olmicro
> inference kernels or real-weight parity runs are implemented yet.

Psionic already runs Gated DeltaNet and hybrid full-attention layers in Coax
for Elephant (Qwen3.5-9B) and Mammoth (Qwen3.5-27B) across CPU
([chapter 11](ch011-a-hybrid-sequence-model.md),
[chapter 42](ch042-deltanet-in-chunks.md)), CUDA
([chapter 44](ch044-elephant-on-cuda.md)), and Metal
([chapter 47](ch047-elephant-on-metal.md)). Upstream `allenai/olmicro` runs
only on Linux and NVIDIA CUDA (Triton `flash-linear-attention` +
FlashAttention 2/3/4); on macOS it falls back to slow pure-PyTorch loops.
This chapter extends Psionic's shared hybrid kernels with Olmicro's exact
seven-item delta so all five Olmicro sizes execute natively on CPU, Metal,
and CUDA with verified logit parity.

## The seven-item delta from Qwen3.5 in Psionic

Every difference from [chapter 11](ch011-a-hybrid-sequence-model.md)'s
Qwen3.5 hybrid stack is bounded and explicit:

1. **4:1 layer cadence:** Schedule full attention on `layer_idx % 5 == 4`
   instead of `3:1`.
2. **NoPE full attention:** Skip rotary embedding generation and application
   entirely.
3. **Peri-norm and embedding norm:** Apply standard multiplicative RMSNorm
   (`weight * norm`, `eps = 1e-6`, never Qwen3.5's `1 + weight`) before and
   after every mixer and MLP sub-layer, plus `embed_norm(embed * sqrt(d_model))`
   before layer 0.
4. **Separate full-attention projections and FP32 output gate:** Compute
   `gate = sigmoid(f32(attn_gate(x_norm)))` and multiply elementwise against
   concatenated attention head outputs before `o_proj`, with per-head QK
   RMSNorm of width `128`.
5. **Negative eigenvalues (`allow_neg_eigval = true`):** Scale the delta-rule
   step size by two: `beta = 2.0 * sigmoid(b_proj(x_norm))` in `[0, 2]`.
6. **Rectangular GDN state (`dk = 128, dv = 256`) and split conv1d load:**
   Concatenate `q_conv1d`, `k_conv1d`, and `v_conv1d` weights at load into
   Psionic's contiguous `[q | k | v]` depthwise convolution layout (width 4,
   SiLU), and generalize `dl_scan` / `dl_scan_state` in
   [`psionic/lib/device/layer.coax`](../lib/device/layer.coax) and chunked WY
   prefill in [`psionic/lib/device/delta-chunks-kernels.coax`](../lib/device/delta-chunks-kernels.coax)
   from square `128 x 128` to parameterized `dk = 128, dv = 256`.
7. **GDN gated output norm `eps = 1e-5`:** Apply standard multiplicative
   `RMSNorm(dv = 256, eps = 1e-5)` followed by `* silu(g_proj(x_norm))`.

## Worked calculation: negative-eigenvalue GDN step vs. standard DeltaNet

Why does `beta = 2.0 * sigmoid(b)` change the recurrence qualitatively? Trace
one scalar head (`dk = 1, dv = 1`, `k_t = 1`, `q_t = 1`, `g_t = 0` so
`decay = exp(0) = 1`) starting from state `S_0 = +1.0` with incoming value
`v_1 = 0.0` and pre-sigmoid gate `b_1 = +4.0` (`sigmoid(4.0) = 0.982014`):

```text
Standard Qwen3.5 (beta in [0, 1]):
  beta = 0.982014
  S_1  = (1 - beta) * S_0 + beta * v_1 = +0.017986  (cannot flip sign)

Olmicro allow_neg_eigval (beta in [0, 2]):
  beta = 2 * 0.982014 = 1.964028
  S_1  = (1 - beta) * S_0 + beta * v_1 = -0.964028  (Householder reflection!)
```

When `beta -> 2` on a unit key `k`, the transition matrix
`I - beta * k k^T` approaches a reflection with eigenvalue `-1`, allowing a
single GDN layer to track parity and alternating finite-state automata over
long sequences—which is why Olmicro evaluates on `state_bench_v2` out to
128K tokens.

## Mandatory FP32 recurrent state and deliberate refusal cases

Upstream `allenai/olmicro` documents that storing the GDN recurrent matrix
`S` in BF16 (vLLM's default) silently degrades evaluation scores without
error. Psionic's Olmicro runtime makes FP32 recurrent state a hard
`#authority` invariant:

- **Refuse narrow recurrent state:** Passing `ssm_state_dtype = bf16` or
  `f16` to the Olmicro cache allocator refuses with `narrow_ssm_state_refused`.
  Only `f32` (and `f64` for CPU reference verification) is admitted.
- **Refuse split-prefill / single-step drift:** Chunked WY prefill
  (`chunk_size = 64`) over a prompt followed by single-token decode must
  match token-by-token CPU binary64 recurrence within `1e-4` max absolute
  hidden-state error on tiny fixtures; violating the tolerance fails the
  self-check gate before serving.
- **Residency budgeting on 8–16 GB Macs:** Before allocating a 64K context
  window on Metal, the planner checks `weights + 64K_context + scratch + os_reserve <= device_ram`
  (reusing the residency pattern from [chapter 269](ch269-inkling-2-mini-on-metal.md)):
  - Olmicro 275M BF16 (`0.51 GiB` weights + `0.51 GiB` 64K state) fits on
    8 GB Macs with >`5 GiB` headroom.
  - Olmicro 2.7B BF16 (`5.01 GiB` weights + `1.55 GiB` 64K state) fits on
    16 GB Macs with >`5 GiB` headroom, whereas an all-attention 2.7B
    (`5.01 + 7.50 = 12.51 GiB`) would exhaust memory under OS reserve.

## Parity gates and proposed source owners

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-layer.coax` | CPU binary64 reference for Olmicro GDN (`beta = 2*sigmoid`, `dv = 256`, `eps = 1e-5`) and NoPE gated attention with peri-norm |
| `psionic/lib/device/olmicro-kernels.coax` | Coax-generated CUDA and Metal kernels extending `layer.coax` and `delta-chunks-kernels.coax` for `dv = 256` and `allow_neg_eigval` |
| `psionic/lib/olmicro-model.coax` | Full 5-size model runner, residency planner, and FP32-state cache contract |
| `psionic/examples/olmicro-forward.coax` | Bounded CPU tiny-Olmicro forward, chunked-vs-recurrent equivalence, and BF16-state refusal example |

Promotion requires: (1) tiny CPU binary64 forward + chunked-vs-recurrent
agreement against an independent Python reference of `modeling_olmicro.py`,
(2) real-weight parity on `allenai/olmicro-275m-base@main` across CPU, Metal,
and CUDA matching upstream top-1 agreement (`>= 99.9%` vs. Olmo-core / HF
and cross-entropy loss within `3e-4`, mirroring Ai2's V7 verification check),
and (3) recorded Metal and CUDA throughput and 64K memory receipts on real
hardware for 275M, 1.4B and 2.7B.
