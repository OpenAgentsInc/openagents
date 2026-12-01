# 277. Differentiate Gated DeltaNet and NoPE blocks

> **Status: unimplemented — design draft.** This chapter specifies exact
> reverse-mode differentiation of Olmicro's Gated DeltaNet, NoPE gated
> attention, peri-norm, embedding norm, and fused cross-entropy + z-loss
> blocks on CPU and GPU. No GDN backward kernels or hybrid training backward
> passes are implemented yet.

[Chapter 106](ch106-differentiate-any-tensor-program.md) and
[chapter 127](ch127-differentiate-nanochat.md) differentiated standard
softmax decoders on CPU, and [chapter 129](ch129-train-a-whole-model-on-one-gpu.md)
executed a tiny decoder's backward pass on CUDA. Training Olmicro from
scratch in Psionic requires differentiating a much richer—and much more
useful—block: an 80/20 hybrid of **chunked Gated DeltaNet with negative
eigenvalues** and **NoPE gated full attention** under peri-norm, plus
memory-budgeted activation checkpointing and fused linear cross-entropy.

## Reverse-mode structure of an Olmicro block

Every Olmicro layer composes four differentiable stages:

1. **Peri-norm residual wrapper:**
   For `y = x + post_norm(F(pre_norm(x)))`, the upstream gradient `dy` splits
   cleanly into the identity residual path `dx_res = dy` and the sub-layer
   path `du = post_norm_bwd(dy, F(u_pre))`, `dv = F_bwd(du)`,
   `dx = dy + pre_norm_bwd(dv, x)`. Post-norm keeps sub-layer Jacobian norms
   bounded across depth, which is why Olmicro trains stably at peak LRs up to
   `8e-3` (275M/450M) without exploding residuals.
2. **Gated DeltaNet backward (`i % 5 != 4`):**
   - **Gated output RMSNorm backward (`eps = 1e-5`):** Jointly differentiates
     `y = (w * rms_norm(o)) * silu(g)` with respect to `o`, `g`, and `w`.
   - **Chunked WY reverse pass (64-token chunks):** Rather than storing every
     per-token `[n_heads, 128, 256]` state matrix across `T = 8,192` or
     `65,536` tokens (which would cost `16 GiB` per layer at 64K!), store
     only the **chunk-boundary states** `S_0, S_64, S_128, ...` during
     forward (`256 MiB` at 64K across 16 heads) and recompute intra-chunk
     intermediates during backward. Propagate `dS` backward across chunks:
     ```text
     For t = T-1 down to 0 inside chunk:
       d_q_t     = S_t * d_o_t
       dS        = dS + outer(q_t, d_o_t)
       d_delta_t = k_t^T dS
       d_k_t    += dS * delta_t
       d_beta_t  = dot(v_t - kv_mem_t, d_delta_t)
       d_v_t     = beta_t * d_delta_t
       d_kv_mem  = -beta_t * d_delta_t
       d_k_t    += S_decay_t * d_kv_mem
       dS_decay  = dS + outer(k_t, d_kv_mem)
       d_g_t     = exp(g_t) * sum(S_{t-1} * dS_decay)
       dS        = exp(g_t) * dS_decay
     ```
   - **Negative-eigenvalue beta and decay gate backward:**
     `d_b = d_beta * 2.0 * sigmoid(b) * (1 - sigmoid(b))` (carrying the
     exact factor of `2.0` from `allow_neg_eigval`), and
     `d_a = d_g * (-exp(A_log) * sigmoid(a + dt_bias))`,
     `d_dt_bias = sum_t d_a`, `d_A_log = sum_t d_g * g_t`.
   - **L2-norm Q/K and 4-tap causal depthwise conv1d backward:** Standard
     projected tangent `d_x = (d_y - dot(y, d_y) * y) / norm(x)` through the
     SiLU activation and reversed 4-tap depthwise correlation, accumulating
     weight gradients into `q_conv1d`, `k_conv1d`, and `v_conv1d`.
3. **NoPE gated full-attention backward (`i % 5 == 4`):**
   Tiled FlashAttention backward without RoPE rotations, preceded by FP32
   sigmoid gate backward (`d_gate_pre = (d_out * attn_out) * s * (1 - s)`)
   and per-head QK RMSNorm backward (`head_dim = 128`).
4. **Fused linear cross-entropy with z-loss (`1e-5`):**
   For `vocab_size = 100,352` at `65,536` tokens, materializing the full
   FP32 logit matrix `[65536, 100352]` takes `24.5 GiB` on one rank. Mirroring
   Olmicro's `LMLossImplementation.fused_linear` (Liger kernel on 1.4B/2.7B
   Stage 3), Psionic computes chunked-token `lm_head` matmul + log-sum-exp +
   z-loss `1e-5 * logZ^2` + gradient accumulation directly into `d_hidden` and
   `d_lm_head` without materializing `[T, V]`.

## Worked calculation: two-step scalar GDN backward check

Take a 1-head, `dk = 1, dv = 1` GDN recurrence with `decay = 0.5` (`g = -ln 2`),
`beta = 1.5` (negative-eigenvalue regime, `allow_neg_eigval = true`),
`q = [1, 1]`, `k = [1, 1]`, `v = [2, 0]`, `S_0 = 0`, and loss
`L = 0.5 * (o_0^2 + o_1^2)`:

```text
Forward:
  t = 0: S_decay = 0,     delta_0 = 1.5 * (2 - 0)   = 3.0,  S_1 = 3.0,   o_0 = 3.0
  t = 1: S_decay = 1.5,   delta_1 = 1.5 * (0 - 1.5) = -2.25, S_2 = -0.75, o_1 = -0.75
  Loss L = 0.5 * (9.0 + 0.5625) = 4.78125

Backward:
  t = 1: d_o_1 = -0.75, dS = -0.75, d_delta_1 = -0.75
         d_beta_1 = (0 - 1.5) * (-0.75) = +1.125
         d_v_1    = 1.5 * (-0.75)       = -1.125
         dS_decay = -0.75 + (-1.5 * -0.75) = +0.375
         dS       = 0.5 * (+0.375)         = +0.1875
  t = 0: d_o_0 = 3.0, dS = 3.0 + 0.1875 = 3.1875, d_delta_0 = 3.1875
         d_beta_0 = (2 - 0) * 3.1875 = +6.375
         d_v_0    = 1.5 * 3.1875     = +4.78125
```

Check `dL/dv_0` directly: `o_0 = 1.5 * v_0` and
`o_1 = (1 - 1.5) * 0.5 * (1.5 * v_0) = -0.375 * v_0`, so
`dL/dv_0 = o_0 * 1.5 + o_1 * (-0.375) = 3.0 * 1.5 + (-0.75) * (-0.375) = 4.5 + 0.28125 = +4.78125`. Exact match!

## Deliberately broken checks and activation-budget refusals

- **Missing factor-of-2 beta derivative:** Omitting the `2.0` chain-rule
  factor on `d_b` breaks central finite differences (`eps = 1e-6` in f64) by
  exactly `2x`; the gradient checker refuses any parameter whose relative
  error exceeds `1e-5` (f64 CPU) or `5e-3` (BF16/FP32 mixed GPU).
- **Non-finite gradient trap:** Injecting a `NaN` or `Inf` upstream logit
  must return a typed `non_finite_gradient` status without corrupting saved
  chunk states or weight buffers.
- **Activation memory budget (`ac_budget`):** Computing a 64K forward pass
  without chunk-boundary recomputation exceeds single-GPU memory; the planner
  enforces explicit chunk-boundary checkpointing and fused cross-entropy
  before launch.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-bwd.coax` | Binary64 CPU reference backward for GDN (chunked + recurrent), NoPE gated attention, peri-norm, embed norm, and z-loss |
| `psionic/lib/device/olmicro-bwd-kernels.coax` | Coax-generated CUDA and Metal chunked-WY GDN backward, tiled NoPE attention backward, and fused linear CE kernels |
| `psionic/examples/olmicro-gradcheck.coax` | Worked 2-step scalar + tiny 5-layer hybrid finite-difference and PyTorch/FLA oracle parity check |

Promotion requires zero-error finite-difference checks on CPU binary64 for
every Olmicro parameter tensor, PyTorch/FLA gradient agreement on a 5-layer
mini-Olmicro block (4 GDN + 1 NoPE attention) on CUDA and Metal, and a
measured single-step peak-memory receipt proving fused cross-entropy stays
within budget at `seq_len = 8,192` and `65,536`.
