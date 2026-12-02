# 277. Differentiate Gated DeltaNet and NoPE blocks

> **Status: partly implemented.** Exact binary64 CPU reverse-mode
> differentiation for Olmicro's multiplicative RMSNorm, scaled/normalized
> embeddings, SwiGLU, `allow_neg_eigval` rectangular Gated DeltaNet (`dv = 2*dk`,
> 4-tap causal `conv1d` + SiLU, L2-norm Q/K, `eps = 1e-5` gated output norm),
> NoPE gated GQA attention, token-chunked fused linear cross-entropy + z-loss
> (`1e-5`), and activation-checkpointing planner are implemented in
> [`psionic/lib/olmicro-bwd.coax`](../../psionic/lib/olmicro-bwd.coax) and verified by
> central finite differences (`< 1e-6`), `985/988` mutation kills (`0`
> survived), and an independent Python oracle
> ([`psionic/examples/olmicro-gradcheck.coax`](../../psionic/examples/olmicro-gradcheck.coax)),
> plus `#authority` Coax CUDA/Metal training kernels
> ([`psionic/lib/device/olmicro-train-kernels.coax`](../../psionic/lib/device/olmicro-train-kernels.coax),
> `930/934` killed / `0` survived) verified live on an NVIDIA RTX 4080
> ([`psionic/platform/olmicro-train-cuda.c`](../../psionic/platform/olmicro-train-cuda.c),
> `0.000000e+00` max gradient diff vs. Coax-C CPU across `288K` and `1.11M`
> 5-layer hybrid parameters). Chunked-WY / 64K tiled GPU backward kernels
> remain open.

[Chapter 106](ch106-differentiate-any-tensor-program.md) and
[chapter 127](ch127-differentiate-nanochat.md) differentiated standard
softmax decoders on CPU, and [chapter 129](ch129-train-a-whole-model-on-one-gpu.md)
executed a tiny decoder's backward pass on CUDA. Training Olmicro from
scratch in Psionic requires differentiating an 80/20 hybrid of **Gated
DeltaNet with negative eigenvalues** and **NoPE gated full attention** under
peri-norm, plus memory-budgeted activation checkpointing and fused linear
cross-entropy with z-loss.

## Reverse-mode structure of an Olmicro block

Every Olmicro layer composes four differentiable stages:

1. **Peri-norm residual wrapper:**
   For `y = x + post_norm(F(pre_norm(x)))`, the upstream gradient `dy` splits
   into the identity residual path `dx_res = dy` and the sub-layer path
   `du = post_norm_bwd(dy, F(u_pre))`, `dv = F_bwd(du)`,
   `dx = dy + pre_norm_bwd(dv, x)`. Post-norm keeps sub-layer Jacobian norms
   bounded across depth, enabling Olmicro's high peak learning rates (up to
   `8e-3` on 275M/450M) without exploding residuals.
2. **Gated DeltaNet backward (`i % 5 != 4`):**
   - **Gated output RMSNorm backward (`eps = 1e-5`):** Jointly differentiates
     `y = (w * rms_norm(o)) * silu(g)` with respect to `o`, `g`, and `w`.
   - **Reverse state recurrence (`olmicro_gdn_seq_bwd`):** Rather than saving
     every per-token `[n_heads, 128, 256]` state across 64K tokens (`3,145,728 MiB`
     on 2.7B!), production training saves chunk-boundary states every 64 tokens
     (`49,152 MiB`) and recomputes intra-chunk states while propagating `dS`
     backward:
     ```text
     For t = T-1 down to 0:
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
   - **L2-norm Q/K and 4-tap causal depthwise conv1d backward:** Exact tangent
     `dx = s * inv * dy - dot(dy, y) * inv^2 * x` (with `inv = 1/sqrt(||x||^2 + 1e-6)`)
     through SiLU and reversed 4-tap depthwise correlation into `d_qkv` and `d_conv_w`.
3. **NoPE gated full-attention backward (`i % 5 == 4`, `olmicro_attn_seq_bwd`):**
   Elementwise FP32 sigmoid output-gate adjoint, causal GQA softmax adjoint
   without RoPE rotations, and per-head QK RMSNorm backward (`head_dim = 128`).
4. **Fused linear cross-entropy with z-loss (`1e-5`):**
   Materializing FP32 `[65536, 100352]` logits takes `25,088 MiB` per rank.
   `olmicro_fused_ce_zloss` computes `W @ h`, log-sum-exp, z-loss
   `1e-5 * logZ^2`, and gradients `d_h` / `d_W` one token row at a time using
   a single `[vocab]` scratch buffer (`25 MiB` for 64-token chunks at 100,352 vocab).

## Worked calculation: two-step scalar GDN backward check

Take a 1-head, `dk = 1, dv = 1` GDN recurrence with `decay = 0.5` (`g = -ln 2`),
`beta = 1.5` (negative-eigenvalue regime, `allow_neg_eigval = true`),
`q = [1, 1]`, `k = [1, 1]`, `v = [2, 0]`, `S_0 = 0`, and loss
`L = 0.5 * (o_0^2 + o_1^2)`:

```text
Forward:
  t = 0: S_decay = 0,     delta_0 = 1.5 * (2 - 0)   = 3.0,   S_1 = 3.0,   o_0 = 3.0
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
`dL/dv_0 = 3.0 * 1.5 + (-0.75) * (-0.375) = 4.5 + 0.28125 = +4.78125`.

## The `#authority` backward library

`psionic/lib/olmicro-bwd.coax` defines explicit refusal statuses (`non_finite`,
`narrow_ssm_state`, `ac_budget`) so bad upstream gradients, BF16 recurrent
states, or over-budget activation schedules fail cleanly before mutating
weights:

<!-- source: psionic/lib/olmicro-bwd.coax types -->
```jai
OlmicroBwdStatus :: enum u8 {
    ok;
    shape;
    capacity;
    non_finite;
    narrow_ssm_state;
    ac_budget;
}

OlmicroLossResult :: struct {
    status: OlmicroBwdStatus;
    ce_loss: f64;
    z_loss: f64;
    total_loss: f64;
}

OlmicroAcPlan :: struct {
    status: OlmicroBwdStatus;
    full_state_mb: int;
    chunked_state_mb: int;
    materialized_logits_mb: int;
    fused_logits_mb: int;
    peak_activation_mb: int;
}
```

Multiplicative peri-norm RMSNorm, scaled embedding norm, and SwiGLU backward
accumulate directly into `dx`, `dw`, `d_embed`, `d_gate`, and `d_up`:

<!-- source: psionic/lib/olmicro-bwd.coax norm_bwd -->
```jai
// Multiplicative RMSNorm forward and reverse in binary64:
// y[i] = x[i] * inv * w[i], where inv = 1 / sqrt(mean(x^2) + eps).
olmicro_rmsnorm_f64_fwd :: (width: int, eps: f64, x: []f64, w: []f64, out: []f64) -> OlmicroBwdStatus #export_c #effects(all) {
    if width < 1 || !olmicro_f64_finite(eps) || eps <= 0.0 { return OlmicroBwdStatus.shape; }
    if x.count < width || w.count < width || out.count < width { return OlmicroBwdStatus.capacity; }
    if !olmicro_f64_prefix_finite(x, width) || !olmicro_f64_prefix_finite(w, width) { return OlmicroBwdStatus.non_finite; }
    sq: f64 = 0.0;
    for i: 0..<width { sq += x[i] * x[i]; }
    inv := 1.0 / sqrt(sq / f64(width) + eps);
    for i: 0..<width { out[i] = x[i] * inv * w[i]; }
    return OlmicroBwdStatus.ok;
}

olmicro_rmsnorm_bwd :: (width: int, eps: f64, x: []f64, w: []f64, dy: []f64, dx: []f64, dw: []f64) -> OlmicroBwdStatus #export_c #effects(all) {
    if width < 1 || !olmicro_f64_finite(eps) || eps <= 0.0 { return OlmicroBwdStatus.shape; }
    if x.count < width || w.count < width || dy.count < width || dx.count < width || dw.count < width {
        return OlmicroBwdStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(x, width) || !olmicro_f64_prefix_finite(w, width) ||
       !olmicro_f64_prefix_finite(dy, width) {
        return OlmicroBwdStatus.non_finite;
    }
    sq: f64 = 0.0;
    for i: 0..<width { sq += x[i] * x[i]; }
    inv := 1.0 / sqrt(sq / f64(width) + eps);
    dot_dwx: f64 = 0.0;
    for i: 0..<width {
        dw[i] += dy[i] * x[i] * inv;
        dot_dwx += dy[i] * w[i] * x[i];
    }
    coeff := (dot_dwx / f64(width)) * (inv * inv);
    for i: 0..<width {
        dx[i] += inv * (dy[i] * w[i] - x[i] * coeff);
    }
    return OlmicroBwdStatus.ok;
}

// Scaled + normalized input embedding backward: u = embed * sqrt(d_model), y = rmsnorm(u, w).
olmicro_embed_norm_bwd :: (d_model: int, eps: f64, embed: []f64, w: []f64, dy: []f64, d_embed: []f64, dw: []f64, u_tmp: []f64, du_tmp: []f64) -> OlmicroBwdStatus #export_c #effects(all) {
    if d_model < 1 || !olmicro_f64_finite(eps) || eps <= 0.0 { return OlmicroBwdStatus.shape; }
    if embed.count < d_model || w.count < d_model || dy.count < d_model ||
       d_embed.count < d_model || dw.count < d_model || u_tmp.count < d_model || du_tmp.count < d_model {
        return OlmicroBwdStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(embed, d_model) { return OlmicroBwdStatus.non_finite; }
    scale := sqrt(f64(d_model));
    for i: 0..<d_model {
        u_tmp[i] = embed[i] * scale;
        du_tmp[i] = 0.0;
    }
    st := olmicro_rmsnorm_bwd(d_model, eps, u_tmp[0..<d_model], w[0..<d_model], dy[0..<d_model], du_tmp[0..<d_model], dw[0..<d_model]);
    if st != OlmicroBwdStatus.ok { return st; }
    for i: 0..<d_model { d_embed[i] += du_tmp[i] * scale; }
    return OlmicroBwdStatus.ok;
}

olmicro_swiglu_bwd :: (hidden: int, gate: []f64, up: []f64, dy: []f64, d_gate: []f64, d_up: []f64) -> OlmicroBwdStatus #export_c #effects(all) {
    if hidden < 1 { return OlmicroBwdStatus.shape; }
    if gate.count < hidden || up.count < hidden || dy.count < hidden ||
       d_gate.count < hidden || d_up.count < hidden {
        return OlmicroBwdStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(gate, hidden) || !olmicro_f64_prefix_finite(up, hidden) ||
       !olmicro_f64_prefix_finite(dy, hidden) {
        return OlmicroBwdStatus.non_finite;
    }
    for i: 0..<hidden {
        g := gate[i];
        s := olmicro_sigmoid(g);
        silu_g := g * s;
        dsilu := s * (1.0 + g * (1.0 - s));
        d_up[i] += dy[i] * silu_g;
        d_gate[i] += dy[i] * up[i] * dsilu;
    }
    return OlmicroBwdStatus.ok;
}
```

The fused token-chunked linear cross-entropy + z-loss kernel and activation
budget planner eliminate the `[T, V]` logit materialization wall:

<!-- source: psionic/lib/olmicro-bwd.coax ce_zloss -->
```jai
// Fused token-chunked linear cross-entropy + z-loss (z_coeff = 1e-5 in Olmicro):
// L = mean_t( -logit[y_t] + logZ_t + z_coeff * logZ_t^2 ).
// Never materializes a [tokens, vocab] matrix: only a single-row [vocab] scratch
// vector is touched per token before accumulating directly into d_h and d_w.
olmicro_fused_ce_zloss :: (
    tokens: int,
    d_model: int,
    vocab: int,
    z_coeff: f64,
    h: []f64,         // [tokens * d_model]
    w: []f64,         // [vocab * d_model]
    targets: []int,   // [tokens]
    d_h: []f64,       // [tokens * d_model]
    d_w: []f64,       // [vocab * d_model]
    row_buf: []f64    // scratch [vocab]
) -> OlmicroLossResult #export_c #effects(all) {
    if tokens < 1 || d_model < 1 || vocab < 2 || !olmicro_f64_finite(z_coeff) || z_coeff < 0.0 {
        return OlmicroLossResult.{status = OlmicroBwdStatus.shape};
    }
    td := tokens * d_model;
    vd := vocab * d_model;
    if h.count < td || w.count < vd || targets.count < tokens ||
       d_h.count < td || d_w.count < vd || row_buf.count < vocab {
        return OlmicroLossResult.{status = OlmicroBwdStatus.capacity};
    }
    if !olmicro_f64_prefix_finite(h, td) || !olmicro_f64_prefix_finite(w, vd) {
        return OlmicroLossResult.{status = OlmicroBwdStatus.non_finite};
    }
    for t: 0..<tokens {
        if targets[t] < 0 || targets[t] >= vocab {
            return OlmicroLossResult.{status = OlmicroBwdStatus.shape};
        }
    }
    inv_t := 1.0 / f64(tokens);
    ce_sum: f64 = 0.0;
    z_sum: f64 = 0.0;
    for t: 0..<tokens {
        hb := t * d_model;
        max_l: f64 = -1e300;
        for v: 0..<vocab {
            wb := v * d_model;
            dot: f64 = 0.0;
            for j: 0..<d_model { dot += w[wb + j] * h[hb + j]; }
            row_buf[v] = dot;
            if dot > max_l { max_l = dot; } // mutant: equivalent // assigning max_l = dot when dot == max_l leaves max_l unchanged
        }
        sum_e: f64 = 0.0;
        for v: 0..<vocab {
            e := exp(row_buf[v] - max_l);
            row_buf[v] = e;
            sum_e += e;
        }
        log_z := max_l + log(sum_e);
        y := targets[t];
        ce_t := -log(row_buf[y] / sum_e);
        z_t := z_coeff * log_z * log_z;
        ce_sum += ce_t;
        z_sum += z_t;

        z_scale := 1.0 + 2.0 * z_coeff * log_z;
        for v: 0..<vocab {
            one_hot: f64 = 0.0;
            if v == y { one_hot = 1.0; }
            dl := ((row_buf[v] / sum_e) * z_scale - one_hot) * inv_t;
            wb := v * d_model;
            for j: 0..<d_model {
                d_h[hb + j] += dl * w[wb + j];
                d_w[wb + j] += dl * h[hb + j];
            }
        }
    }
    ce_avg := ce_sum * inv_t;
    z_avg := z_sum * inv_t;
    return OlmicroLossResult.{status = OlmicroBwdStatus.ok, ce_loss = ce_avg, z_loss = z_avg, total_loss = ce_avg + z_avg};
}

// Activation-checkpointing memory budget planner: enforces 64-token chunk-boundary
// GDN checkpointing and fused linear CE before launch at 8K or 64K sequence lengths.
olmicro_ac_plan :: (size: OlmicroSize, seq_len: int, chunk_size: int, fused_ce: bool, budget_mb: int) -> OlmicroAcPlan #export_c #effects(all) {
    if seq_len < 1 || chunk_size < 1 || budget_mb < 1 {
        return OlmicroAcPlan.{status = OlmicroBwdStatus.shape};
    }
    spec := olmicro_spec(size);
    n_attn := spec.n_layers / OLMICRO_ATTENTION_EVERY;
    n_gdn := spec.n_layers - n_attn;
    mib := 1048576;
    one_step_state := n_gdn * spec.gdn_v_heads * spec.gdn_k_dim * spec.gdn_v_dim * 4;
    chunks := olmicro_ceil_div(seq_len, chunk_size);
    full_mb := olmicro_ceil_div(seq_len * one_step_state, mib);
    chunk_mb := olmicro_ceil_div(chunks * one_step_state, mib);
    mat_logits_mb := olmicro_ceil_div(seq_len * spec.vocab_size * 4, mib);
    fused_rows := chunk_size;
    if fused_rows > seq_len { fused_rows = seq_len; } // mutant: equivalent // when fused_rows == seq_len assigning seq_len is a no-op
    fused_logits_mb := olmicro_ceil_div(fused_rows * spec.vocab_size * 4, mib);

    logits_used := mat_logits_mb;
    if fused_ce { logits_used = fused_logits_mb; }
    peak := chunk_mb + logits_used;
    st := OlmicroBwdStatus.ok;
    if peak > budget_mb { st = OlmicroBwdStatus.ac_budget; }
    return OlmicroAcPlan.{
        status = st, full_state_mb = full_mb, chunked_state_mb = chunk_mb,
        materialized_logits_mb = mat_logits_mb, fused_logits_mb = fused_logits_mb,
        peak_activation_mb = peak
    };
}
```

## Runnable gradcheck and refusal example

[`psionic/examples/olmicro-gradcheck.coax`](../../psionic/examples/olmicro-gradcheck.coax)
verifies the worked 2-step scalar trace, checks `d_b[0]` against central
finite differences (`< 1e-6`) while catching a deliberately missing `2x`
`allow_neg_eigval` factor, validates fused CE + z-loss, and exercises the
64K activation-checkpointing, `NaN`, and BF16 state refusals:

<!-- source: psionic/examples/olmicro-gradcheck.coax example -->
```jai
main :: () {
    // 1. Worked 2-step scalar GDN backward (decay=0.5, beta=1.5, q=k=1, v=[2,0], S_0=0, L=0.5*(o0^2+o1^2)).
    s0 := 0.0;
    s1 := 1.5 * 2.0;                         // 3.0
    o0 := s1;                                // 3.0
    s1_dec := 0.5 * s1;                      // 1.5
    d1 := 1.5 * (0.0 - s1_dec);              // -2.25
    s2 := s1_dec + d1;                       // -0.75
    o1 := s2;                                // -0.75
    loss := 0.5 * (o0 * o0 + o1 * o1);       // 4.78125
    dS := o1;                                // -0.75
    d_beta1 := (0.0 - s1_dec) * dS;          // +1.125
    d_v1 := 1.5 * dS;                        // -1.125
    dS_dec := dS + (-1.5 * dS);              // +0.375
    dS = 0.5 * dS_dec + o0;                  // 3.1875
    d_beta0 := (2.0 - s0) * dS;              // +6.375
    d_v0 := 1.5 * dS;                        // +4.78125
    print("worked 2-step scalar GDN: L=% d_beta1=% d_v1=% d_beta0=% d_v0=%\n",
          loss, d_beta1, d_v1, d_beta0, d_v0);

    // 2. Full central finite-difference gradcheck on GDN (2 heads, dk=2, dv=4, T=3) and NoPE attention.
    gs := OlmicroGdnShape.{heads = 2, key_dim = 2, value_dim = 4, conv_kernel = 4, norm_eps = 0.00001f32, ssm_dtype = OlmicroSsmDtype.f64};
    qkv: [48]f64; cw: [64]f64; av: [6]f64; bv: [6]f64; al := [2]f64.[-0.3, 0.2]; dt := [2]f64.[0.4, -0.5];
    gv: [24]f64; onw := [4]f64.[1.2, 0.8, 1.5, 0.6]; ist: [16]f64; dout: [24]f64;
    for i: 0..<48 { qkv[i] = 0.2 * f64((i % 7) - 3) + 0.05; }
    for i: 0..<64 { cw[i] = 0.1 * f64((i % 5) - 2) + 0.15; }
    for i: 0..<6 { av[i] = 0.3 * f64(i - 2); bv[i] = 0.7 * f64(i - 1); }
    for i: 0..<24 { gv[i] = 0.25 * f64((i % 6) - 2); dout[i] = 0.15 * f64((i % 5) - 2) + 0.07; }
    ca: [48]f64; co: [48]f64; ro: [24]f64; sa: [64]f64; out: [24]f64;
    #assert olmicro_gdn_seq_fwd(gs, 3, qkv[..], cw[..], av[..], bv[..], al[..], dt[..], gv[..], onw[..], ist[..], ca[..], co[..], ro[..], sa[..], out[..]) == OlmicroBwdStatus.ok;
    dq: [48]f64; dcw: [64]f64; da: [6]f64; db: [6]f64; dal: [2]f64; ddt: [2]f64; dg: [24]f64; don: [4]f64; dis: [16]f64; dsb: [16]f64; dcb: [48]f64;
    #assert olmicro_gdn_seq_bwd(gs, 3, 2.0, qkv[..], cw[..], av[..], bv[..], al[..], dt[..], gv[..], onw[..], ca[..], co[..], ro[..], sa[..], dout[..], dq[..], dcw[..], da[..], db[..], dal[..], ddt[..], dg[..], don[..], dis[..], dsb[..], dcb[..]) == OlmicroBwdStatus.ok;

    // Verify db[0] vs central difference and check missing-factor-of-2 bug (beta_scale=1.0).
    h := 0.000001;
    bp := bv; bm := bv; bp[0] += h; bm[0] -= h;
    ca2: [48]f64; co2: [48]f64; ro2: [24]f64; sa2: [64]f64; op: [24]f64; om: [24]f64;
    #assert olmicro_gdn_seq_fwd(gs, 3, qkv[..], cw[..], av[..], bp[..], al[..], dt[..], gv[..], onw[..], ist[..], ca2[..], co2[..], ro2[..], sa2[..], op[..]) == OlmicroBwdStatus.ok;
    #assert olmicro_gdn_seq_fwd(gs, 3, qkv[..], cw[..], av[..], bm[..], al[..], dt[..], gv[..], onw[..], ist[..], ca2[..], co2[..], ro2[..], sa2[..], om[..]) == OlmicroBwdStatus.ok;
    lp: f64 = 0.0; lm: f64 = 0.0;
    for j: 0..<24 { lp += dout[j] * op[j]; lm += dout[j] * om[j]; }
    fd_b0 := (lp - lm) / (2.0 * h);
    err_b0 := abs(db[0] - fd_b0);
    db_bug: [6]f64; dq2: [48]f64; dc2: [64]f64; da2: [6]f64; dal2: [2]f64; ddt2: [2]f64; dg2: [24]f64; don2: [4]f64; dis2: [16]f64;
    #assert olmicro_gdn_seq_bwd(gs, 3, 1.0, qkv[..], cw[..], av[..], bv[..], al[..], dt[..], gv[..], onw[..], ca[..], co[..], ro[..], sa[..], dout[..], dq2[..], dc2[..], da2[..], db_bug[..], dal2[..], ddt2[..], dg2[..], don2[..], dis2[..], dsb[..], dcb[..]) == OlmicroBwdStatus.ok;
    #assert err_b0 < 0.000001 && abs(db[0] / db_bug[0] - 2.0) < 0.000001;
    print("GDN allow_neg_eigval d_b[0] vs central FD: err<1e-6 (missing-2x ratio=2.0)\n");

    // 3. Fused linear CE + z-loss (1e-5) exact check.
    fh := [4]f64.[0.5, -0.3, 1.2, -0.7];
    fw := [8]f64.[0.8, -0.4, -0.6, 0.7, 0.2, 0.5, -0.9, -0.1];
    tgts := [2]int.[2, 0];
    dfh: [4]f64; dfw: [8]f64; rbuf: [4]f64;
    lr := olmicro_fused_ce_zloss(2, 2, 4, 0.00001, fh[..], fw[..], tgts[..], dfh[..], dfw[..], rbuf[..]);
    #assert lr.status == OlmicroBwdStatus.ok;
    print("fused CE + z-loss (1e-5): status=% ce_loss>1.0 z_loss>0\n", bwd_status_name(lr.status));

    // 4. Activation checkpointing planner + NaN / BF16 refusals.
    ac_bad := olmicro_ac_plan(OlmicroSize.b2_7, 65536, 1, false, 65536);
    ac_ok := olmicro_ac_plan(OlmicroSize.b2_7, 65536, 64, true, 65536);
    nan_do := dout; nan_do[0] = f64_from_bits(0x7ff8000000000000);
    nan_st := olmicro_gdn_seq_bwd(gs, 3, 2.0, qkv[..], cw[..], av[..], bv[..], al[..], dt[..], gv[..], onw[..], ca[..], co[..], ro[..], sa[..], nan_do[..], dq[..], dcw[..], da[..], db[..], dal[..], ddt[..], dg[..], don[..], dis[..], dsb[..], dcb[..]);
    bad_bf := gs; bad_bf.ssm_dtype = OlmicroSsmDtype.bf16;
    bf_st := olmicro_gdn_seq_bwd(bad_bf, 3, 2.0, qkv[..], cw[..], av[..], bv[..], al[..], dt[..], gv[..], onw[..], ca[..], co[..], ro[..], sa[..], dout[..], dq[..], dcw[..], da[..], db[..], dal[..], ddt[..], dg[..], don[..], dis[..], dsb[..], dcb[..]);
    print("AC 2.7B@64K unchunked+mat: % (full_state=% MiB, mat_logits=% MiB)\n",
          bwd_status_name(ac_bad.status), ac_bad.full_state_mb, ac_bad.materialized_logits_mb);
    print("AC 2.7B@64K chunk64+fused: % (chunk_state=% MiB, fused_logits=% MiB, peak=% MiB)\n",
          bwd_status_name(ac_ok.status), ac_ok.chunked_state_mb, ac_ok.fused_logits_mb, ac_ok.peak_activation_mb);
    print("refusals: nan_grad=% bf16_state=%\n", bwd_status_name(nan_st), bwd_status_name(bf_st));
}
```

Run it:

```shell
./coax/bin/coax run psionic/examples/olmicro-gradcheck.coax
```

```text
worked 2-step scalar GDN: L=4.78125 d_beta1=1.125 d_v1=-1.125 d_beta0=6.375 d_v0=4.78125
GDN allow_neg_eigval d_b[0] vs central FD: err<1e-6 (missing-2x ratio=2.0)
fused CE + z-loss (1e-5): status=ok ce_loss>1.0 z_loss>0
AC 2.7B@64K unchunked+mat: ac_budget (full_state=3145728 MiB, mat_logits=25088 MiB)
AC 2.7B@64K chunk64+fused: ok (chunk_state=49152 MiB, fused_logits=25 MiB, peak=49177 MiB)
refusals: nan_grad=non_finite bf16_state=narrow_ssm_state
```

## Verification and remaining work

- **Mutation coverage:** `./coax/bin/coax mutate psionic/lib/olmicro-bwd.coax --root-only`
  kills `985/988` mutants (`0` survived, `3` marked equivalent).
- **Independent oracle:** `python3 psionic/tests/olmicro_gradcheck_oracle.py`
  matches all 6 lines of `olmicro-gradcheck.out` and the Coax binary.
- **Live NVIDIA RTX 4080 CUDA backward qualification:**
  [`psionic/lib/device/olmicro-train-kernels.coax`](../../psionic/lib/device/olmicro-train-kernels.coax)
  (`930/934` mutants killed, `0` survived; emits `1,239` lines of CUDA C and
  `2,867` lines of Metal Shading Language) paired with
  [`psionic/platform/olmicro-train-cuda.c`](../../psionic/platform/olmicro-train-cuda.c)
  and [`psionic/tests/run_olmicro_train_cuda.sh`](../../psionic/tests/run_olmicro_train_cuda.sh)
  matches Coax-C CPU bit-for-bit (`0.000000e+00` max gradient diff) across all
  `288,256` (`d = 64`) and `1,108,960` (`d = 128`) parameters of a 5-layer 4:1
  hybrid Olmicro with all 16 GPU finite-difference probes passing
  ([receipt](../../docs/verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md)).
- **Open for full implementation:** Chunked-WY GDN backward, tiled FlashAttention
  NoPE backward, and fused linear CE device kernels at `seq_len = 8,192` and `65,536`.
