# 276. Execute Olmicro on CPU, Metal and CUDA

Psionic already runs Gated DeltaNet and hybrid full-attention layers in Coax
for Elephant (Qwen3.5-9B) and Mammoth (Qwen3.5-27B) across CPU
([chapter 11](ch011-a-hybrid-sequence-model.md),
[chapter 42](ch042-deltanet-in-chunks.md)), CUDA
([chapter 44](ch044-elephant-on-cuda.md)), and Metal
([chapter 47](ch047-elephant-on-metal.md)). Upstream `allenai/olmicro` runs
only on Linux and NVIDIA CUDA (Triton `flash-linear-attention` +
FlashAttention 2/3/4); on macOS it falls back to slow pure-PyTorch loops.
This chapter implements Olmicro's exact seven-item delta in Coax so Olmicro
executes natively across CPU, Apple Silicon Metal, and NVIDIA CUDA from the
exact same Coax compute kernels.

## The seven-item delta from Qwen3.5 in Psionic

Every difference from [chapter 11](ch011-a-hybrid-sequence-model.md)'s
Qwen3.5 hybrid stack is bounded and explicit:

1. **4:1 layer cadence:** Schedule full attention on `layer_idx % 5 == 4`
   instead of `3:1`.
2. **NoPE full attention:** Skip rotary embedding generation and application
   entirely.
3. **Peri-norm and embedding norm:** Apply standard multiplicative RMSNorm
   (`weight * x / sqrt(mean(x^2) + 1e-6)`, never Qwen3.5's `1 + weight`)
   before and after every mixer and MLP sub-layer, plus
   `embed_norm(embed * sqrt(d_model))` before layer 0.
4. **Separate full-attention projections and FP32 output gate:** Compute
   `gate = sigmoid(f32(attn_gate(x_norm)))` and multiply elementwise against
   concatenated attention head outputs before `o_proj`, with per-head QK
   RMSNorm of width `128`.
5. **Negative eigenvalues (`allow_neg_eigval = true`):** Scale the delta-rule
   step size by two: `beta = 2.0 * sigmoid(b_proj(x_norm))` in `[0, 2]`.
6. **Rectangular GDN state (`dk = 128, dv = 256`) and fused load:**
   Fuse `q_proj`, `k_proj`, and `v_proj` into `[4096, d_model]` and
   concatenate `q_conv1d`, `k_conv1d`, and `v_conv1d` weights into
   `[4096, 4]` at load time so Psionic's existing `dv_matvec` / `dv_project`
   (`psionic/lib/device/project.coax`) and `dl_conv_state`
   (`psionic/lib/device/layer.coax`) run unchanged while `om_gdn_scan_state`
   holds each `128`-row column of the `128 x 256` FP32 state in registers.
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

## Bounded CPU binary64 reference and residency planner

`psionic/lib/olmicro-layer.coax` implements the `#authority` binary64 CPU
reference for every Olmicro operator and the unified-memory residency planner.
Storing the GDN recurrent matrix in BF16 (as vLLM defaults to) silently
degrades accuracy; here `OlmicroExecStatus.narrow_ssm_state` refuses BF16 or
FP16 state before mutating a single element:

<!-- source: psionic/lib/olmicro-layer.coax types -->
```jai
OlmicroExecStatus :: enum u8 {
    ok;
    shape;
    capacity;
    alias;
    number;
    narrow_ssm_state;
    oom;
    context_limit;
}

OlmicroGdnShape :: struct {
    heads: int;
    key_dim: int;
    value_dim: int;
    conv_kernel: int;
    norm_eps: f32;
    ssm_dtype: OlmicroSsmDtype;
}

OlmicroAttnShape :: struct {
    n_heads: int;
    n_kv_heads: int;
    head_dim: int;
    norm_eps: f32;
    max_seq: int;
}

OlmicroResidencySpec :: struct {
    size: OlmicroSize;
    device_ram_mb: int;
    os_reserve_mb: int;
    context_len: int;
    scratch_mb: int;
    ssm_dtype: OlmicroSsmDtype;
}

OlmicroResidencyPlan :: struct {
    status: OlmicroExecStatus;
    weights_mb: int;
    context_mb: int;
    all_attn_context_mb: int;
    total_mb: int;
    headroom_mb: int;
}
```

The normalization, embedding, and SwiGLU primitives accumulate in compensated
`PsionicAccumulator` precision (`psionic/lib/ops.coax`):

<!-- source: psionic/lib/olmicro-layer.coax norm -->
```jai
// Standard multiplicative RMSNorm (weight * x / sqrt(mean(x^2) + eps)).
// Unlike Qwen3.5's (1 + weight) offset norm, Olmicro multiplies directly by weight.
olmicro_rmsnorm :: (width: int, eps: f32, x: []f32, weight: []f32, out: []f32) -> OlmicroExecStatus #export_c #effects(all) {
    if width < 1 || !psionic_tensor_finite_bits(f32_bits(eps)) || eps <= 0.0f32 { return OlmicroExecStatus.shape; }
    if x.count < width || weight.count < width || out.count < width { return OlmicroExecStatus.capacity; }
    if !olmicro_finite_slice(x[0..<width]) || !olmicro_finite_slice(weight[0..<width]) { return OlmicroExecStatus.number; }
    sq: PsionicAccumulator;
    for i: 0..<width {
        v := f64(x[i]);
        sq = psionic_ops_accumulate(sq, v * v);
    }
    denom := sqrt(psionic_ops_total(sq) / f64(width) + f64(eps));
    for i: 0..<width {
        out[i] = f32(f64(x[i]) / denom * f64(weight[i]));
    }
    return OlmicroExecStatus.ok;
}

// Scaled + normalized input embedding: embed_norm(embed_row * sqrt(d_model)).
olmicro_embed_step :: (d_model: int, eps: f32, embed_row: []f32, embed_norm_w: []f32, out: []f32) -> OlmicroExecStatus #export_c #effects(all) {
    if d_model < 1 || !psionic_tensor_finite_bits(f32_bits(eps)) || eps <= 0.0f32 { return OlmicroExecStatus.shape; }
    if embed_row.count < d_model || embed_norm_w.count < d_model || out.count < d_model { return OlmicroExecStatus.capacity; }
    if !olmicro_finite_slice(embed_row[0..<d_model]) || !olmicro_finite_slice(embed_norm_w[0..<d_model]) { return OlmicroExecStatus.number; }
    scale := sqrt(f64(d_model));
    sq: PsionicAccumulator;
    for i: 0..<d_model {
        v := f64(embed_row[i]) * scale;
        sq = psionic_ops_accumulate(sq, v * v);
    }
    denom := sqrt(psionic_ops_total(sq) / f64(d_model) + f64(eps));
    for i: 0..<d_model {
        out[i] = f32((f64(embed_row[i]) * scale) / denom * f64(embed_norm_w[i]));
    }
    return OlmicroExecStatus.ok;
}

olmicro_swiglu :: (hidden: int, gate: []f32, up: []f32, out: []f32) -> OlmicroExecStatus #export_c #effects(all) {
    if hidden < 1 { return OlmicroExecStatus.shape; }
    if gate.count < hidden || up.count < hidden || out.count < hidden { return OlmicroExecStatus.capacity; }
    for i: 0..<hidden {
        out[i] = f32(olmicro_silu(f64(gate[i])) * f64(up[i]));
    }
    return OlmicroExecStatus.ok;
}
```

The single-token GDN step and NoPE gated full-attention step:

<!-- source: psionic/lib/olmicro-layer.coax gdn -->
```jai
olmicro_gdn_valid :: (s: OlmicroGdnShape) -> OlmicroExecStatus #export_c #effects(all) {
    if s.ssm_dtype != OlmicroSsmDtype.f32 && s.ssm_dtype != OlmicroSsmDtype.f64 {
        return OlmicroExecStatus.narrow_ssm_state;
    }
    if s.heads < 1 || s.key_dim < 1 || s.value_dim != s.key_dim * 2 || s.conv_kernel != 4 ||
       !psionic_tensor_finite_bits(f32_bits(s.norm_eps)) || s.norm_eps <= 0.0f32 {
        return OlmicroExecStatus.shape;
    }
    return OlmicroExecStatus.ok;
}

olmicro_gdn_channels :: (s: OlmicroGdnShape) -> int #effects(all) {
    return s.heads * (2 * s.key_dim + s.value_dim);
}

olmicro_gdn_state_count :: (s: OlmicroGdnShape) -> int #effects(all) {
    return s.heads * s.key_dim * s.value_dim;
}

// Single-token Olmicro Gated DeltaNet step with allow_neg_eigval (beta = 2 * sigmoid(b)),
// rectangular [heads, key_dim, value_dim=2*key_dim] FP32 recurrent state, 4-tap depthwise
// causal conv1d + SiLU over concatenated [q | k | v], and gated output RMSNorm (eps = 1e-5).
olmicro_gdn_step :: (
    s: OlmicroGdnShape,
    qkv: []f32,          // [channels] = [q (h*dk) | k (h*dk) | v (h*dv)]
    conv_w: []f32,       // [channels * 4]
    a_val: []f32,        // [heads]
    b_val: []f32,        // [heads]
    a_log: []f32,        // [heads]
    dt_bias: []f32,      // [heads]
    g_val: []f32,        // [heads * dv]
    o_norm_w: []f32,     // [dv]
    history: []f32,      // [channels * 3] oldest-to-newest
    state: []f32,        // [heads * dk * dv]
    out: []f32,          // [heads * dv]
    conv_tmp: []f32,     // [channels]
    overlap: bool
) -> OlmicroExecStatus #export_c #effects(all) {
    st := olmicro_gdn_valid(s);
    if st != OlmicroExecStatus.ok { return st; }
    if overlap { return OlmicroExecStatus.alias; }
    c := olmicro_gdn_channels(s);
    n := olmicro_gdn_state_count(s);
    v_total := s.heads * s.value_dim;
    if qkv.count < c || conv_w.count < 4 * c || a_val.count < s.heads || b_val.count < s.heads ||
       a_log.count < s.heads || dt_bias.count < s.heads || g_val.count < v_total ||
       o_norm_w.count < s.value_dim || history.count < 3 * c || state.count < n ||
       out.count < v_total || conv_tmp.count < c {
        return OlmicroExecStatus.capacity;
    }
    if !olmicro_finite_slice(qkv[0..<c]) || !olmicro_finite_slice(state[0..<n]) {
        return OlmicroExecStatus.number;
    }
    // 1. 4-tap causal depthwise conv1d + SiLU over [q | k | v].
    for ch: 0..<c {
        acc: PsionicAccumulator;
        h0 := history[ch * 3];
        h1 := history[ch * 3 + 1];
        h2 := history[ch * 3 + 2];
        cur := qkv[ch];
        acc = psionic_ops_accumulate(acc, f64(h0) * f64(conv_w[ch * 4]));
        acc = psionic_ops_accumulate(acc, f64(h1) * f64(conv_w[ch * 4 + 1]));
        acc = psionic_ops_accumulate(acc, f64(h2) * f64(conv_w[ch * 4 + 2]));
        acc = psionic_ops_accumulate(acc, f64(cur) * f64(conv_w[ch * 4 + 3]));
        conv_tmp[ch] = f32(olmicro_silu(psionic_ops_total(acc)));
        history[ch * 3] = h1;
        history[ch * 3 + 1] = h2;
        history[ch * 3 + 2] = cur;
    }
    // 2. Per-head L2-norm Q/K, allow_neg_eigval beta = 2 * sigmoid(b), rectangular state update.
    k_offset := s.heads * s.key_dim;
    v_offset := 2 * s.heads * s.key_dim;
    inv_sqrt_dk := 1.0 / sqrt(f64(s.key_dim));
    for h: 0..<s.heads {
        qb := h * s.key_dim;
        kb := k_offset + h * s.key_dim;
        vb := v_offset + h * s.value_dim;
        qsq: PsionicAccumulator;
        ksq: PsionicAccumulator;
        for r: 0..<s.key_dim {
            qv := f64(conv_tmp[qb + r]);
            kv := f64(conv_tmp[kb + r]);
            qsq = psionic_ops_accumulate(qsq, qv * qv);
            ksq = psionic_ops_accumulate(ksq, kv * kv);
        }
        qdiv := sqrt(psionic_ops_total(qsq) + 0.000001);
        kdiv := sqrt(psionic_ops_total(ksq) + 0.000001);

        // allow_neg_eigval = true: beta in [0, 2] allows Householder reflections.
        beta := 2.0 * olmicro_sigmoid(f64(b_val[h]));
        decay := exp(-exp(f64(a_log[h])) * olmicro_softplus(f64(a_val[h]) + f64(dt_bias[h])));

        sq_out: PsionicAccumulator;
        for col: 0..<s.value_dim {
            mem: PsionicAccumulator;
            for r: 0..<s.key_dim {
                idx := (h * s.key_dim + r) * s.value_dim + col;
                sd := f64(state[idx]) * decay;
                kn := f64(conv_tmp[kb + r]) / kdiv;
                mem = psionic_ops_accumulate(mem, sd * kn);
            }
            delta := (f64(conv_tmp[vb + col]) - psionic_ops_total(mem)) * beta;
            read_acc: PsionicAccumulator;
            for r: 0..<s.key_dim {
                idx := (h * s.key_dim + r) * s.value_dim + col;
                kn := f64(conv_tmp[kb + r]) / kdiv;
                qn := (f64(conv_tmp[qb + r]) / qdiv) * inv_sqrt_dk;
                s_new := f32(f64(state[idx]) * decay + kn * delta);
                state[idx] = s_new;
                read_acc = psionic_ops_accumulate(read_acc, qn * f64(s_new));
            }
            raw_o := f32(psionic_ops_total(read_acc));
            out[h * s.value_dim + col] = raw_o;
            sq_out = psionic_ops_accumulate(sq_out, f64(raw_o) * f64(raw_o));
        }
        // 3. Per-head gated output RMSNorm (eps = 1e-5) * silu(g).
        denom := sqrt(psionic_ops_total(sq_out) / f64(s.value_dim) + f64(s.norm_eps));
        for col: 0..<s.value_dim {
            idx := h * s.value_dim + col;
            normed := f64(out[idx]) / denom * f64(o_norm_w[col]);
            out[idx] = f32(normed * olmicro_silu(f64(g_val[idx])));
        }
    }
    return OlmicroExecStatus.ok;
}
```

<!-- source: psionic/lib/olmicro-layer.coax attn -->
```jai
// Single-token NoPE gated full-attention step: per-head QK RMSNorm (head_dim),
// zero RoPE, causal KV cache append + GQA softmax, and FP32 elementwise sigmoid gate.
olmicro_attn_step :: (
    s: OlmicroAttnShape,
    pos: int,
    q_in: []f32,        // [n_heads * head_dim]
    k_in: []f32,        // [n_kv_heads * head_dim]
    v_in: []f32,        // [n_kv_heads * head_dim]
    gate_in: []f32,     // [n_heads * head_dim]
    q_norm_w: []f32,    // [head_dim]
    k_norm_w: []f32,    // [head_dim]
    k_cache: []f32,     // [max_seq * n_kv_heads * head_dim]
    v_cache: []f32,     // [max_seq * n_kv_heads * head_dim]
    out: []f32,         // [n_heads * head_dim]
    scores: []f64,      // [max_seq]
    q_normed: []f32     // [n_heads * head_dim]
) -> OlmicroExecStatus #export_c #effects(all) {
    if s.n_heads < 1 || s.n_kv_heads < 1 || s.n_heads % s.n_kv_heads != 0 ||
       s.head_dim < 1 || s.max_seq < 1 || !psionic_tensor_finite_bits(f32_bits(s.norm_eps)) || s.norm_eps <= 0.0f32 {
        return OlmicroExecStatus.shape;
    }
    if pos < 0 || pos >= s.max_seq { return OlmicroExecStatus.capacity; }
    q_size := s.n_heads * s.head_dim;
    kv_size := s.n_kv_heads * s.head_dim;
    if q_in.count < q_size || k_in.count < kv_size || v_in.count < kv_size || gate_in.count < q_size ||
       q_norm_w.count < s.head_dim || k_norm_w.count < s.head_dim ||
       k_cache.count < s.max_seq * kv_size || v_cache.count < s.max_seq * kv_size ||
       out.count < q_size || scores.count < s.max_seq || q_normed.count < q_size {
        return OlmicroExecStatus.capacity;
    }
    // 1. Per-head QK RMSNorm (NoPE: no rotary transformation).
    for h: 0..<s.n_heads {
        base := h * s.head_dim;
        st := olmicro_rmsnorm(s.head_dim, s.norm_eps, q_in[base..<base + s.head_dim], q_norm_w[0..<s.head_dim], q_normed[base..<base + s.head_dim]);
        if st != OlmicroExecStatus.ok { return st; }
    }
    for kh: 0..<s.n_kv_heads {
        src_b := kh * s.head_dim;
        dst_b := (pos * s.n_kv_heads + kh) * s.head_dim;
        st := olmicro_rmsnorm(s.head_dim, s.norm_eps, k_in[src_b..<src_b + s.head_dim], k_norm_w[0..<s.head_dim], k_cache[dst_b..<dst_b + s.head_dim]);
        if st != OlmicroExecStatus.ok { return st; }
        for i: 0..<s.head_dim { v_cache[dst_b + i] = v_in[src_b + i]; }
    }
    // 2. Causal GQA softmax over 0..=pos + elementwise FP32 sigmoid output gate.
    scale := 1.0 / sqrt(f64(s.head_dim));
    groups := s.n_heads / s.n_kv_heads;
    seq_len := pos + 1;
    for h: 0..<s.n_heads {
        kh := h / groups;
        qb := h * s.head_dim;
        max_sc: f64 = -1e300;
        for t: 0..<seq_len {
            kb := (t * s.n_kv_heads + kh) * s.head_dim;
            dot: PsionicAccumulator;
            for i: 0..<s.head_dim {
                dot = psionic_ops_accumulate(dot, f64(q_normed[qb + i]) * f64(k_cache[kb + i]));
            }
            sc := psionic_ops_total(dot) * scale;
            scores[t] = sc;
            if sc > max_sc { max_sc = sc; } // mutant: equivalent // assigning max_sc = sc when sc == max_sc leaves max_sc unchanged
        }
        sum_exp: f64 = 0.0;
        for t: 0..<seq_len {
            e := exp(scores[t] - max_sc);
            scores[t] = e;
            sum_exp += e;
        }
        for i: 0..<s.head_dim {
            acc: PsionicAccumulator;
            for t: 0..<seq_len {
                vb := (t * s.n_kv_heads + kh) * s.head_dim;
                acc = psionic_ops_accumulate(acc, (scores[t] / sum_exp) * f64(v_cache[vb + i]));
            }
            g := olmicro_sigmoid(f64(gate_in[qb + i]));
            out[qb + i] = f32(psionic_ops_total(acc) * g);
        }
    }
    return OlmicroExecStatus.ok;
}
```

Residency planning refuses OOM weights, context-window overflow, and BF16 SSM
state before touching Metal buffers:

<!-- source: psionic/lib/olmicro-layer.coax residency -->
```jai
olmicro_residency_plan :: (r: OlmicroResidencySpec) -> OlmicroResidencyPlan #export_c #effects(all) {
    if r.ssm_dtype != OlmicroSsmDtype.f32 && r.ssm_dtype != OlmicroSsmDtype.f64 {
        return OlmicroResidencyPlan.{status = OlmicroExecStatus.narrow_ssm_state};
    }
    if r.device_ram_mb < 1 || r.os_reserve_mb < 0 || r.context_len < 1 || r.scratch_mb < 0 {
        return OlmicroResidencyPlan.{status = OlmicroExecStatus.shape};
    }
    spec := olmicro_spec(r.size);
    pin := olmicro_pin(r.size);
    spec.ssm_dtype = r.ssm_dtype;
    acc := olmicro_account(spec, r.context_len, pin.s1_batch_tokens, pin.s2_batch_tokens, pin.s3_batch_tokens);
    mib := 1048576;
    w_mb := olmicro_ceil_div(acc.bf16_weight_bytes, mib);
    ctx_mb := olmicro_ceil_div(acc.total_context_bytes, mib);
    all_attn_mb := olmicro_ceil_div(acc.all_attn_context_bytes, mib);
    avail := r.device_ram_mb - r.os_reserve_mb;
    if w_mb + r.scratch_mb > avail {
        return OlmicroResidencyPlan.{
            status = OlmicroExecStatus.oom, weights_mb = w_mb, context_mb = ctx_mb,
            all_attn_context_mb = all_attn_mb, total_mb = r.os_reserve_mb + w_mb + ctx_mb + r.scratch_mb,
            headroom_mb = avail - (w_mb + ctx_mb + r.scratch_mb)
        };
    }
    total := r.os_reserve_mb + w_mb + ctx_mb + r.scratch_mb;
    if total > r.device_ram_mb {
        return OlmicroResidencyPlan.{
            status = OlmicroExecStatus.context_limit, weights_mb = w_mb, context_mb = ctx_mb,
            all_attn_context_mb = all_attn_mb, total_mb = total, headroom_mb = r.device_ram_mb - total
        };
    }
    return OlmicroResidencyPlan.{
        status = OlmicroExecStatus.ok, weights_mb = w_mb, context_mb = ctx_mb,
        all_attn_context_mb = all_attn_mb, total_mb = total, headroom_mb = r.device_ram_mb - total
    };
}
```

## Coax Metal and CUDA compute kernels

`psionic/lib/device/olmicro-kernels.coax` writes all eight Olmicro-specific
kernels once in the Coax compute subset ([chapter 37](ch037-a-coax-compute-subset.md)).
The exact same file lowers via `./coax/bin/coax metal-compute` (`1,211` lines
of Metal Shading Language using `APPLE-FF-v1` float-float `f64`), via
`./coax/bin/coax cuda` (`515` lines of CUDA C), and via `./coax/bin/coax c`
(native CPU oracle). Every matrix projection (`qkv_proj`, `g_proj`, `a_proj`,
`b_proj`, `o_proj`, `gate_proj`, `up_proj`, `down_proj`, `lm_head`) has
`rows % 4 == 0` and `cols % 64 == 0`, so it reuses `dv_matvec`, `dv_reduce`,
and `dv_project` in `psionic/lib/device/project.coax` verbatim, and the 4-tap
causal depthwise convolution, residual add, and SwiGLU reuse `dl_conv_state`,
`dl_add`, and `dl_swiglu` in `psionic/lib/device/layer.coax`:

<!-- source: psionic/lib/device/olmicro-kernels.coax kernels -->
```jai
// Item row: scaled + multiplicative RMS-normalized input embedding:
// out[row, i] = (embed[row, i] * sqrt(d_model)) / rms * embed_norm_w[i].
om_embed_norm :: (item: int, d_model: int, epsilon: f32, embed: []f32, norm_w: []f32, out: []f32) #export_c #effects(all) {
    base := item * d_model;
    scale := sqrt(f64(d_model));
    sq: f64 = 0.0;
    for i: 0..<d_model {
        v := f64(embed[base + i]) * scale;
        sq += v * v;
    }
    denom := sqrt(sq / f64(d_model) + f64(epsilon));
    for i: 0..<d_model {
        out[base + i] = f32((f64(embed[base + i]) * scale) / denom * f64(norm_w[i]));
    }
}

// Item row: standard multiplicative RMSNorm (weight * x / sqrt(mean(x^2) + eps)).
// Used for Olmicro peri-norm (4 norms per layer) and final model.norm.
om_rmsnorm :: (item: int, width: int, epsilon: f32, x: []f32, weight: []f32, out: []f32) #export_c #effects(all) {
    base := item * width;
    sq: f64 = 0.0;
    for i: 0..<width {
        v := f64(x[base + i]);
        sq += v * v;
    }
    denom := sqrt(sq / f64(width) + f64(epsilon));
    for i: 0..<width {
        out[base + i] = f32(f64(x[base + i]) / denom * f64(weight[i]));
    }
}

// Item t*heads+h: Olmicro GDN gates with allow_neg_eigval = true:
// beta = 2.0 * sigmoid(b), decay = exp(-exp(A_log) * softplus(a + dt_bias)).
om_gdn_gates :: (item: int, heads: int, a: []f32, b: []f32, a_log: []f32, dt: []f32, beta: []f32, decay: []f32) #export_c #effects(all) {
    h := item % heads;
    beta[item] = f32(2.0 * om_sigmoid(f64(b[item])));
    decay[item] = f32(exp(-exp(f64(a_log[h])) * om_softplus(f64(a[item]) + f64(dt[h]))));
}

// Item t*heads+h: L2-normalized Q (scaled by 1/sqrt(128)) and K (eps = 1e-6)
// from convolved channels [q (heads*128) | k (heads*128) | v (heads*256)].
om_gdn_qk :: (item: int, heads: int, channels: int, conv: []f32, q: []f32, k: []f32) #export_c #effects(all) {
    t := item / heads;
    h := item % heads;
    qb := t * channels + h * 128;
    kb := qb + heads * 128;
    qsq: f64 = 0.0;
    ksq: f64 = 0.0;
    for i: 0..<128 {
        xv := f64(conv[qb + i]);
        yv := f64(conv[kb + i]);
        qsq += xv * xv;
        ksq += yv * yv;
    }
    qdiv := sqrt(qsq + 0.000001) * sqrt(128.0);
    kdiv := sqrt(ksq + 0.000001);
    for i: 0..<128 {
        q[item * 128 + i] = f32(f64(conv[qb + i]) / qdiv);
        k[item * 128 + i] = f32(f64(conv[kb + i]) / kdiv);
    }
}

// Item h*256+c: rectangular dk=128, dv=256 Gated DeltaNet FP32 recurrent state scan.
// mode bit 0 restores kept state (else zero); mode bit 1 stores updated FP32 state.
// State column [128]f32 stays in registers across all tokens.
om_gdn_scan_state :: (item: int, tokens: int, heads: int, channels: int, conv: []f32, q: []f32, k: []f32, beta: []f32, decay: []f32, out: []f32, kept: []f32, mode: int) #export_c #effects(all) {
    h := item / 256;
    c := item % 256;
    vbase := heads * 256 + h * 256 + c;
    state: [128]f32;
    if (mode & 1) != 0 {
        for r: 0..<128 { state[r] = kept[item * 128 + r]; }
    }
    for t: 0..<tokens {
        kb := (t * heads + h) * 128;
        kr := k[kb..<kb + 128];
        qr := q[kb..<kb + 128];
        g := decay[t * heads + h];
        mem: f32 = 0.0f32;
        for r: 0..<128 {
            state[r] = state[r] * g;
            mem += state[r] * kr[r];
        }
        delta := (conv[t * channels + vbase] - mem) * beta[t * heads + h];
        res: f32 = 0.0f32;
        for r: 0..<128 {
            state[r] += kr[r] * delta;
            res += qr[r] * state[r];
        }
        out[(t * heads + h) * 256 + c] = res;
    }
    if (mode & 2) != 0 {
        for r: 0..<128 { kept[item * 128 + r] = state[r]; }
    }
}

// Item t*heads+h: Olmicro GDN output gated RMSNorm (dv = 256, eps = 1e-5, multiplicative weight * silu(g)).
om_gdn_gate_norm :: (item: int, epsilon: f32, draft: []f32, weight: []f32, g_in: []f32, out: []f32) #export_c #effects(all) {
    base := item * 256;
    sq: f64 = 0.0;
    for i: 0..<256 {
        x := f64(draft[base + i]);
        sq += x * x;
    }
    denom := sqrt(sq / 256.0 + f64(epsilon));
    for i: 0..<256 {
        gv := f64(g_in[base + i]);
        out[base + i] = f32(f64(draft[base + i]) / denom * f64(weight[i]) * (gv * om_sigmoid(gv)));
    }
}

// Item t*(n_heads+n_kv_heads)+h: per-head multiplicative RMSNorm of width 128 (NoPE: zero RoPE).
om_qk_norm_nope :: (item: int, n_heads: int, n_kv_heads: int, epsilon: f32, q_in: []f32, k_in: []f32, q_w: []f32, k_w: []f32, q_out: []f32, k_out: []f32) #export_c #effects(all) {
    n := n_heads + n_kv_heads;
    t := item / n;
    h := item % n;
    if h < n_heads {
        base := (t * n_heads + h) * 128;
        sq: f64 = 0.0;
        for i: 0..<128 { v := f64(q_in[base + i]); sq += v * v; }
        denom := sqrt(sq / 128.0 + f64(epsilon));
        for i: 0..<128 { q_out[base + i] = f32(f64(q_in[base + i]) / denom * f64(q_w[i])); }
    } else {
        kh := h - n_heads;
        base := (t * n_kv_heads + kh) * 128;
        sq: f64 = 0.0;
        for i: 0..<128 { v := f64(k_in[base + i]); sq += v * v; }
        denom := sqrt(sq / 128.0 + f64(epsilon));
        for i: 0..<128 { k_out[base + i] = f32(f64(k_in[base + i]) / denom * f64(k_w[i])); }
    }
}

// Item t*n_heads+h: causal NoPE GQA attention for token `start_pos + t` attending over
// cached KV positions `0 ..= start_pos + t`, followed by FP32 elementwise sigmoid gate.
om_attn_causal_gated :: (item: int, start_pos: int, n_heads: int, n_kv_heads: int, q: []f32, k_cache: []f32, v_cache: []f32, gate: []f32, out: []f32) #export_c #effects(all) {
    t := item / n_heads;
    h := item % n_heads;
    kh := h / (n_heads / n_kv_heads);
    pos := start_pos + t;
    seq_len := pos + 1;
    qb := (t * n_heads + h) * 128;
    scale := 1.0 / sqrt(128.0);

    // Online softmax (two-pass max then weighted sum in f64) for exact causal attention.
    max_sc: f64 = -1e300;
    for s: 0..<seq_len {
        kb := (s * n_kv_heads + kh) * 128;
        dot: f64 = 0.0;
        for i: 0..<128 { dot += f64(q[qb + i]) * f64(k_cache[kb + i]); }
        sc := dot * scale;
        if sc > max_sc { max_sc = sc; } // mutant: equivalent // assigning max_sc = sc when sc == max_sc leaves max_sc unchanged
    }
    sum_exp: f64 = 0.0;
    acc: [128]f64;
    for s: 0..<seq_len {
        kb := (s * n_kv_heads + kh) * 128;
        dot: f64 = 0.0;
        for i: 0..<128 { dot += f64(q[qb + i]) * f64(k_cache[kb + i]); }
        w := exp(dot * scale - max_sc);
        sum_exp += w;
        for i: 0..<128 { acc[i] += w * f64(v_cache[kb + i]); }
    }
    for i: 0..<128 {
        gv := om_sigmoid(f64(gate[qb + i]));
        out[qb + i] = f32((acc[i] / sum_exp) * gv);
    }
}
```

## Runnable offline example

[`psionic/examples/olmicro-forward.coax`](../../psionic/examples/olmicro-forward.coax) demonstrates the Householder sign
flip, BF16 recurrent-state refusal, NoPE gated attention at `pos = 0`, and
8 GB / 16 GB Mac residency planning (showing that 2.7B at 64K still fits in
16 GB with `5,061 MiB` headroom while 512K trips `context_limit`):

<!-- source: psionic/examples/olmicro-forward.coax example -->
```jai
main :: () {
    // 1. Worked negative-eigenvalue Householder reflection check:
    //    b = 4.0 -> beta = 2 * sigmoid(4.0) = 1.964028, S_0 = +1.0 -> S_1 = -0.964028.
    s := OlmicroGdnShape.{heads = 1, key_dim = 1, value_dim = 2, conv_kernel = 4, norm_eps = 0.00001f32, ssm_dtype = OlmicroSsmDtype.f32};
    qkv := [4]f32.[2.0f32, 2.0f32, 0.0f32, 0.0f32];
    conv_w := [16]f32.[0,0,0,1, 0,0,0,1, 0,0,0,1, 0,0,0,1];
    a_val := [1]f32.[0.0f32];
    b_val := [1]f32.[4.0f32];
    a_log := [1]f32.[-80.0f32];
    dt_bias := [1]f32.[0.0f32];
    g_val := [2]f32.[1.0f32, 1.0f32];
    o_norm_w := [2]f32.[1.0f32, 1.0f32];
    history: [12]f32;
    state := [2]f32.[1.0f32, -1.0f32];
    out: [2]f32;
    tmp: [4]f32;
    st := olmicro_gdn_step(s, qkv[..], conv_w[..], a_val[..], b_val[..], a_log[..], dt_bias[..], g_val[..], o_norm_w[..], history[..], state[..], out[..], tmp[..], false);
    #assert st == OlmicroExecStatus.ok;
    print("GDN allow_neg_eigval reflection: S_0=(1, -1) -> S_1=(%, %)\n", state[0], state[1]);

    // 2. Deliberately broken BF16 SSM state admission.
    bad_s := s; bad_s.ssm_dtype = OlmicroSsmDtype.bf16;
    refused := olmicro_gdn_step(bad_s, qkv[..], conv_w[..], a_val[..], b_val[..], a_log[..], dt_bias[..], g_val[..], o_norm_w[..], history[..], state[..], out[..], tmp[..], false);
    print("GDN BF16 state refusal: %\n", exec_status_name(refused));

    // 3. NoPE gated full attention (GQA 2:1, zero RoPE, FP32 sigmoid gate=0 -> 0.5x).
    as := OlmicroAttnShape.{n_heads = 2, n_kv_heads = 1, head_dim = 2, norm_eps = 0.000001f32, max_seq = 4};
    qn := [2]f32.[1.0f32, 1.0f32]; kn := [2]f32.[1.0f32, 1.0f32];
    kc: [8]f32; vc: [8]f32; ao: [4]f32; sc: [4]f64; qbuf: [4]f32;
    q0 := [4]f32.[1.0f32, 0.0f32, 0.0f32, 1.0f32];
    k0 := [2]f32.[1.0f32, 0.0f32]; v0 := [2]f32.[2.0f32, -4.0f32]; g0: [4]f32;
    ast := olmicro_attn_step(as, 0, q0[..], k0[..], v0[..], g0[..], qn[..], kn[..], kc[..], vc[..], ao[..], sc[..], qbuf[..]);
    #assert ast == OlmicroExecStatus.ok;
    print("NoPE gated attention pos=0 (gate=0 -> 0.5*v0): head0=(%, %) head1=(%, %)\n", ao[0], ao[1], ao[2], ao[3]);

    // 4. Apple Silicon 8GB / 16GB residency planning at 64K context.
    p275 := olmicro_residency_plan(OlmicroResidencySpec.{
        size = OlmicroSize.m275, device_ram_mb = 8192, os_reserve_mb = 2048,
        context_len = 65536, scratch_mb = 256, ssm_dtype = OlmicroSsmDtype.f32
    });
    p27b := olmicro_residency_plan(OlmicroResidencySpec.{
        size = OlmicroSize.b2_7, device_ram_mb = 16384, os_reserve_mb = 4096,
        context_len = 65536, scratch_mb = 512, ssm_dtype = OlmicroSsmDtype.f32
    });
    p27b_512k := olmicro_residency_plan(OlmicroResidencySpec.{
        size = OlmicroSize.b2_7, device_ram_mb = 16384, os_reserve_mb = 4096,
        context_len = 524288, scratch_mb = 512, ssm_dtype = OlmicroSsmDtype.f32
    });
    print("residency 275M@8GB/64K: % (weights=% MiB, ctx=% MiB vs all_attn=% MiB, headroom=% MiB)\n",
        exec_status_name(p275.status), p275.weights_mb, p275.context_mb, p275.all_attn_context_mb, p275.headroom_mb);
    print("residency 2.7B@16GB/64K: % (weights=% MiB, ctx=% MiB vs all_attn=% MiB, headroom=% MiB)\n",
        exec_status_name(p27b.status), p27b.weights_mb, p27b.context_mb, p27b.all_attn_context_mb, p27b.headroom_mb);
    print("residency 2.7B@16GB/512K: % (total=% MiB)\n",
        exec_status_name(p27b_512k.status), p27b_512k.total_mb);
}
```

Run it:

```shell
./coax/bin/coax run psionic/examples/olmicro-forward.coax
```

```text
GDN allow_neg_eigval reflection: S_0=(1, -1) -> S_1=(-0.9640269, 0.9640269)
GDN BF16 state refusal: narrow_ssm_state
NoPE gated attention pos=0 (gate=0 -> 0.5*v0): head0=(1.0, -2.0) head1=(1.0, -2.0)
residency 275M@8GB/64K: ok (weights=526 MiB, ctx=521 MiB vs all_attn=2560 MiB, headroom=4841 MiB)
residency 2.7B@16GB/64K: ok (weights=5129 MiB, ctx=1586 MiB vs all_attn=7680 MiB, headroom=5061 MiB)
residency 2.7B@16GB/512K: context_limit (total=22075 MiB)
```

## Real `allenai/olmicro-275m-base` execution on Apple M5 Max Metal

[`psionic/platform/olmicro-metal.c`](../../psionic/platform/olmicro-metal.c) and [`psionic/tests/run_olmicro_metal.sh`](../../psionic/tests/run_olmicro_metal.sh)
load the real `allenai/olmicro-275m-base` checkpoint (`192` BF16 tensors,
`275,493,760` parameters, SHA-256 `bb77306893c6...`), compile `project.coax`,
`layer.coax`, and `olmicro-kernels.coax` to Metal Shading Language (fast math
off via `psionic/platform/metal-host.m`) and C, and compare four full
10-layer forward passes over all `100,352` final logits:

1. Apple M5 Max Metal GPU token-by-token (`dv_matvec` + `dv_reduce` + stateful `mode = 3`).
2. Apple M5 Max Metal GPU single-batch multi-token prefill (`dv_project` + multi-token conv/scan/attention).
3. Coax-generated C CPU executing the exact same Coax kernels.
4. An independent pure-C IEEE-754 binary64 oracle sharing zero Coax code.

```shell
psionic/tests/run_olmicro_metal.sh
```

Recorded results on Apple M5 Max (128 GiB unified memory, `MTLGPUFamilyApple10`,
full receipt in [docs/verification/psionic-ch276-olmicro-2026-11-30.md](../../docs/verification/psionic-ch276-olmicro-2026-11-30.md)):

- **Prompt `"Paris is the capital of"` (`[60704, 374, 279, 6864, 315]`):**
  - Top-5 logits identical across all four runs: `9822 (" France") = 10.7240`,
    `279 (" the") = 8.8085`, `264 (" a") = 7.6320`, `4606 (" Europe") = 6.8006`,
    `8753 = 6.7576`.
  - Max abs diff across all `100,352` logits: Metal GPU vs. Coax-C CPU =
    **`0.000000e+00`** (bit-for-bit identical); Metal step vs. single-batch
    prefill = `1.096725e-05`; Metal GPU vs. independent binary64 oracle =
    `7.525745e-06`.
  - 16-token greedy Metal continuation:
    `" France, and the largest city in the country. It is the seat of the"`.
  - Throughput (scalar `dv_matvec`, fast math off, single command buffer per
    token): `19.36 ms/tok` GPU (`51.6 tok/s`), `19.86 ms/tok` wall
    (`50.4 tok/s`).
- **Prompt `"The capital of France is"` (`[791, 6864, 315, 9822, 374]`):**
  - Top-5 logits: `279 (" the") = 9.0724`, `12366 (" Paris") = 8.5090`,
    `264 (" a") = 8.1538`, `198 ("\n") = 8.0531`, `271 ("\n\n") = 8.0394`.
  - Max abs diff across all `100,352` logits: Metal GPU vs. Coax-C CPU =
    **`0.000000e+00`**; Metal step vs. single-batch prefill = `8.106232e-06`;
    Metal GPU vs. independent binary64 oracle = `4.724020e-06`.
  - 16-token greedy Metal continuation:
    `" the city of ___, which is located in the ___ region of France.\nA"`.
- **Mutation checks (`#authority;`):** `./coax/bin/coax mutate psionic/lib/olmicro-layer.coax --root-only`
  kills `396/397` mutants (`0` survived, `1` marked equivalent);
  `./coax/bin/coax mutate psionic/lib/device/olmicro-kernels.coax --root-only`
  kills `270/271` mutants (`0` survived, `1` marked equivalent).

## Real `allenai/olmicro-275m-base` execution on NVIDIA RTX 4080 CUDA

[`psionic/platform/olmicro-cuda.c`](../../psionic/platform/olmicro-cuda.c) and [`psionic/tests/run_olmicro_cuda.sh`](../../psionic/tests/run_olmicro_cuda.sh) lower
the exact same three Coax modules (`project.coax`, `layer.coax`, and
`olmicro-kernels.coax`) via `./coax/bin/coax cuda --release`, compile them with
NVRTC (`--fmad=false --prec-div=true --prec-sqrt=true --ftz=false` through
`psionic/platform/cuda-host.c`), and verify all `100,352` logits of
`allenai/olmicro-275m-base` on live NVIDIA hardware:

```shell
psionic/tests/run_olmicro_cuda.sh
```

Recorded results on an NVIDIA GeForce RTX 4080 (`sm_89`, `76` SMs, `15,937 MiB`
VRAM, CUDA Driver `13020`, NVRTC `13.2.51`, full receipt in
[docs/verification/psionic-ch276-olmicro-cuda-2026-11-30.md](../../docs/verification/psionic-ch276-olmicro-cuda-2026-11-30.md)):

- **VRAM footprint:** `428.00 MiB` total device delta at `max_seq = 256`
  (`402.66 MiB` BF16 weight arena); `1,456.00 MiB` (`1.42 GiB`) at full
  `65,536`-token residency (`1,024.00 MiB` FP32 KV cache across the 2 NoPE
  attention layers and `8.38 MiB` constant `O(1)` FP32 state across all 8 GDN
  layers).
- **Prompt `"Paris is the capital of"` (`[60704, 374, 279, 6864, 315]`):**
  - Top-5 logits identical across RTX 4080 CUDA, Apple M5 Max Metal, Coax-C CPU,
    and the independent binary64 oracle (`9822 (" France") = 10.7240`,
    `279 = 8.8085`, `264 = 7.6320`, `4606 = 6.8006`, `8753 = 6.7576`).
  - Max abs diff across all `100,352` logits: RTX 4080 CUDA vs. Coax-C CPU =
    **`0.000000e+00`** (bit-for-bit identical); CUDA step vs. single-batch
    prefill = `1.049042e-05`; CUDA vs. binary64 oracle = `7.525745e-06`.
  - Greedy 16-token continuation matches Apple M5 Max Metal token-for-token:
    `" France, and the largest city in the country. It is the seat of the"`.
  - Throughput: `16.65 ms/tok` GPU (`60.0 tok/s`), `16.90 ms/tok` wall
    (`59.2 tok/s`), `39.51 ms` 5-token batched prefill, and `301.4 tok/s`
    chunked prefill over `4,096` tokens.
- **Prompt `"The capital of France is"` (`[791, 6864, 315, 9822, 374]`):**
  - Max abs diff across all `100,352` logits: RTX 4080 CUDA vs. Coax-C CPU =
    **`0.000000e+00`**; CUDA step vs. batch = `8.106232e-06`; CUDA vs. binary64
    oracle = `4.724020e-06`; decode `16.43 ms/tok` GPU (`60.9 tok/s`).
- **Live speculative GDN rollback (`OLMICRO_SPEC_CHECK=1`):** Snapshotting all
  8 FP32 GDN states (`0.934 ms`), verifying a `K = 4` draft with an injected
  rejection at index 2, and restoring the snapshot (`0.643 ms`) recovers
  **`0.000000e+00`** bit-exact logits across all `100,352` vocabulary entries.

## Performance notes and follow-on scale work

- **Strict reference kernels vs. tiled/split-K acceleration:** Both
  `olmicro-metal.c` and `olmicro-cuda.c` intentionally prioritize exact IEEE
  FP32 reproducibility (`dv_matvec` / `dv_project`, fast math off, and
  1-thread-per-head `om_attn_causal_gated`). Upgrading to simdgroup/tensor-core
  GEMM tiles ([chapter 47](ch047-elephant-on-metal.md)) and split-K
  FlashDecoding (for fast single-token decode at 4K–64K context) plus recording
  optional `1.4B`/`2.7B` checkpoint receipts are performance follow-ons rather
  than correctness gaps.
