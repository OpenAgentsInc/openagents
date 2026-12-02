# 282. Extend Olmicro: depth looping, MoE upcycling and ultra-long context

> **Status: partly implemented.** This chapter ships the `#authority`
> per-`(layer, loop_pass)` super-block state indexer and zero-init loop
> identity gate, Branch-Train-MiX top-k sparse MoE upcycler (proving exact
> dense-clone equivalence at init) and `> 90%` router-collapse diagnostic,
> symmetric Q8_0 KV block quantizer, and 256K–1M hybrid SWA/global NoPE
> residency planner in [`psionic/lib/olmicro-extend.coax`](../../psionic/lib/olmicro-extend.coax)
> (`olmicro-extend-v1`, verified to `235/248` killed / `0` surviving mutants
> on CPU binary64, with `13` marked equivalents), its worked example
> [`psionic/examples/olmicro-extend.coax`](../../psionic/examples/olmicro-extend.coax),
> and an independent Python oracle (`psionic/tests/olmicro_extend_oracle.py`).
> Training and qualifying live looped, MoE-upcycled, or 1M-context Olmicro
> checkpoints against baseline receipts remains open work.

Once Psionic executes, differentiates, pretrains, and swarm-trains baseline
Olmicro to parity (chapters 275–281), the payoff is **experimenting beyond
the baseline at affordable compute**. Because Olmicro's 5-layer
`[4 x GDN + 1 x NoPE attention]` super-block is modular, clean, and narrow
in `d_model`, three high-leverage architectural extensions plug straight into
existing Psionic machinery without inventing a new runtime:

1. **Depth-looped hybrid super-blocks (`ch267`):** Loop middle 5-layer
   super-blocks `L` passes with independent `(layer, pass)` GDN/KV state slots
   and a zero-initialized loop-delta gate so `L = 1` or `gate_scale = 0.0`
   reproduces the unlooped base checkpoint bit-for-bit.
2. **Branch-Train-MiX sparse MoE upcycling (`ch061`, `ch280`):** Pack
   specialist swarm branch MLPs into sparse top-k experts over a shared 4:1
   trunk, preserving exact dense equivalence at initialization and rejecting
   `> 90%` single-expert router collapse.
3. **256K–1M ultra-long context (`ch050`, `ch062`, `ch269`):** Apply symmetric
   Q8_0 KV quantization (`17/16 = 1.0625 B/elem`) and a hybrid global +
   SWA-32K NoPE attention schedule so a 1M-token context on Olmicro 2.7B fits
   in `4.56 GiB` (`4,898,947,072 B`) alongside mandatory O(1) FP32 GDN states.

## Types and depth-looped hybrid super-blocks

<!-- source: psionic/lib/olmicro-extend.coax types -->
```jai
OlmicroExtendStatus :: enum u8 {
    ok;
    shape;
    capacity;
    loop_identity_failed;
    moe_router_collapse;
    budget_exceeded;
}

OlmicroLoopSlot :: struct {
    status: OlmicroExtendStatus;
    slot_index: int;
    total_slots: int;
}

OlmicroLongCtxPlan :: struct {
    status: OlmicroExtendStatus;
    global_kv_bytes: int;
    swa_kv_bytes: int;
    gdn_state_bytes: int;
    total_bytes: int;
}
```

<!-- source: psionic/lib/olmicro-extend.coax looping -->
```jai
// Per-(layer, loop_pass) state slot index across prelude -> L-looped core -> postlude
// 5-layer hybrid super-blocks, preventing cross-pass GDN/KV cache aliasing.
olmicro_loop_state_slot :: (
    n_prelude_sb: int,
    n_core_sb: int,
    n_postlude_sb: int,
    loops: int,
    layer_in_core: int,
    pass_idx: int
) -> OlmicroLoopSlot #export_c #effects(all) {
    if n_prelude_sb < 0 || n_core_sb < 1 || n_postlude_sb < 0 || loops < 1 {
        return OlmicroLoopSlot.{status = OlmicroExtendStatus.shape};
    }
    core_layers := n_core_sb * 5;
    if layer_in_core < 0 || layer_in_core >= core_layers || pass_idx < 0 || pass_idx >= loops {
        return OlmicroLoopSlot.{status = OlmicroExtendStatus.shape};
    }
    return OlmicroLoopSlot.{
        status = OlmicroExtendStatus.ok,
        slot_index = n_prelude_sb * 5 + pass_idx * core_layers + layer_in_core,
        total_slots = (n_prelude_sb + loops * n_core_sb + n_postlude_sb) * 5
    };
}

// Execute base pass 0 + (loops - 1) gated recurrent passes; gate_scale = 0.0 or loops = 1
// reproduces the unlooped base checkpoint bit-for-bit at initialization.
olmicro_loop_residual_fwd :: (
    d_model: int,
    loops: int,
    gate_scale: f64,
    x_in: []f64,
    w_block: []f64,
    out: []f64
) -> OlmicroExtendStatus #export_c #effects(all) {
    if d_model < 1 || loops < 1 || !olmicro_f64_finite(gate_scale) {
        return OlmicroExtendStatus.shape;
    }
    if x_in.count < d_model || w_block.count < d_model || out.count < d_model {
        return OlmicroExtendStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(x_in, d_model) || !olmicro_f64_prefix_finite(w_block, d_model) {
        return OlmicroExtendStatus.shape;
    }
    for i: 0..<d_model { out[i] = x_in[i] + w_block[i] * x_in[i]; }
    for p: 1..<loops {
        for i: 0..<d_model { out[i] += gate_scale * (w_block[i] * out[i]); }
    }
    return OlmicroExtendStatus.ok;
}

// Strict zero-drift loop-1 identity verification gate before training a looped fork.
olmicro_verify_loop_identity :: (d_model: int, base_out: []f64, loop_out: []f64) -> OlmicroExtendStatus #export_c #effects(all) {
    if d_model < 1 { return OlmicroExtendStatus.shape; }
    if base_out.count < d_model || loop_out.count < d_model { return OlmicroExtendStatus.capacity; }
    for i: 0..<d_model {
        if abs(base_out[i] - loop_out[i]) > 0.0 { return OlmicroExtendStatus.loop_identity_failed; }
    }
    return OlmicroExtendStatus.ok;
}
```

## Branch-Train-MiX MoE upcycling and collapse guard

<!-- source: psionic/lib/olmicro-extend.coax moe_upcycle -->
```jai
// Branch-Train-MiX top-k sparse MoE combine (lowest-index tie-break, selected-only softmax).
// When all experts clone the dense FFN at init, selected weights sum to 1 -> exact dense parity.
olmicro_moe_topk_upcycle_fwd :: (
    n_experts: int,
    top_k: int,
    d_model: int,
    router_logits: []f64,
    expert_outs: []f64,
    sel_idx: []int,
    sel_w: []f64,
    out: []f64
) -> OlmicroExtendStatus #export_c #effects(all) {
    if n_experts < 2 || top_k < 1 || top_k > n_experts || d_model < 1 {
        return OlmicroExtendStatus.shape;
    }
    if router_logits.count < n_experts || expert_outs.count < n_experts * d_model ||
       sel_idx.count < top_k || sel_w.count < top_k || out.count < d_model {
        return OlmicroExtendStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(router_logits, n_experts) ||
       !olmicro_f64_prefix_finite(expert_outs, n_experts * d_model) {
        return OlmicroExtendStatus.shape;
    }
    for s: 0..<top_k {
        best_e := -1;
        best_v: f64 = 0.0;
        for e: 0..<n_experts {
            used := false;
            for p: 0..<s { if sel_idx[p] == e { used = true; } }
            if !used && (best_e < 0 || router_logits[e] > best_v) {
                best_e = e;
                best_v = router_logits[e];
            }
        }
        sel_idx[s] = best_e;
        sel_w[s] = best_v;
    }
    max_l := sel_w[0]; // top-k selection places maximum logit at index 0
    sum_w: f64 = 0.0;
    for s: 0..<top_k {
        sel_w[s] = exp(sel_w[s] - max_l);
        sum_w += sel_w[s];
    }
    for s: 0..<top_k { sel_w[s] /= sum_w; }
    for j: 0..<d_model {
        acc: f64 = 0.0;
        for s: 0..<top_k { acc += sel_w[s] * expert_outs[sel_idx[s] * d_model + j]; }
        out[j] = acc;
    }
    return OlmicroExtendStatus.ok;
}

// Refuse MoE router collapse when any single expert absorbs > 90% of routed tokens.
olmicro_check_moe_collapse :: (n_experts: int, token_counts: []int) -> OlmicroExtendStatus #export_c #effects(all) {
    if n_experts < 2 { return OlmicroExtendStatus.shape; }
    if token_counts.count < n_experts { return OlmicroExtendStatus.capacity; }
    total := 0;
    max_c := 0; // mutant: equivalent // total >= 1 integer counts guarantees max_c >= 1
    for e: 0..<n_experts {
        c := token_counts[e];
        if c < 0 { return OlmicroExtendStatus.shape; }
        total += c;
        if c > max_c { max_c = c; } // mutant: equivalent // equal max count keeps identical max_c
    }
    if total < 1 { return OlmicroExtendStatus.shape; }
    if max_c * 10 > total * 9 { return OlmicroExtendStatus.moe_router_collapse; }
    return OlmicroExtendStatus.ok;
}
```

## Q8_0 KV quantization and 1M-token residency planning

<!-- source: psionic/lib/olmicro-extend.coax long_ctx -->
```jai
// Symmetric Q8_0 block quantizer/dequantizer (max_abs / 127.0) with bounded <= 0.5*scale error.
olmicro_q8_0_roundtrip :: (n: int, x_in: []f64, q_out: []int, x_dequant: []f64) -> f64 #export_c #effects(all) {
    if n < 1 || x_in.count < n || q_out.count < n || x_dequant.count < n ||
       !olmicro_f64_prefix_finite(x_in, n) {
        return -1.0;
    }
    max_a: f64 = 0.0;
    for i: 0..<n {
        a := abs(x_in[i]);
        if a > max_a { max_a = a; } // mutant: equivalent // equal abs keeps identical max_a
    }
    if max_a == 0.0 {
        for i: 0..<n { q_out[i] = 0; x_dequant[i] = 0.0; }
        return 0.0;
    }
    scale := max_a / 127.0;
    for i: 0..<n {
        scaled := x_in[i] / scale;
        q := int(scaled + 0.5);
        if scaled < 0.0 { q = int(scaled - 0.5); } // mutant: equivalent // int(+0.5) == int(-0.5) == 0 at scaled == 0.0
        if q > 127 { q = 127; }   // mutant: equivalent // |x_in[i]| <= max_a implies |scaled| <= 127.0
        if q < -127 { q = -127; } // mutant: equivalent // |x_in[i]| <= max_a implies |scaled| <= 127.0
        q_out[i] = q;
        x_dequant[i] = f64(q) * scale;
    }
    return scale;
}

// 256K-1M context residency planner: global NoPE + SWA-W NoPE KV (Q8_0 or BF16) + FP32 GDN state.
olmicro_longctx_plan :: (
    size: OlmicroSize,
    seq_len: int,
    global_attn_layers: int,
    swa_window: int,
    q8_kv: bool,
    budget_bytes: int
) -> OlmicroLongCtxPlan #export_c #effects(all) {
    spec := olmicro_spec(size);
    n_attn := spec.n_layers / 5;
    n_gdn := spec.n_layers - n_attn;
    if seq_len < 1 || global_attn_layers < 0 || global_attn_layers > n_attn ||
       swa_window < 1 || budget_bytes < 1 {
        return OlmicroLongCtxPlan.{status = OlmicroExtendStatus.shape};
    }
    swa_layers := n_attn - global_attn_layers;
    swa_len := swa_window;
    if seq_len < swa_window { swa_len = seq_len; } // mutant: equivalent // equal seq_len and swa_window give identical swa_len
    kv_num := 2;
    kv_den := 1;
    if q8_kv {
        kv_num = 17; // 32 int8 + 2B fp16 scale = 34 B / 32 = 17/16 = 1.0625 B/elem
        kv_den = 16;
    }
    g_kv := (global_attn_layers * 2 * spec.n_kv_heads * spec.head_dim * seq_len * kv_num) / kv_den;
    s_kv := (swa_layers * 2 * spec.n_kv_heads * spec.head_dim * swa_len * kv_num) / kv_den;
    gdn_b := n_gdn * spec.gdn_v_heads * spec.gdn_k_dim * spec.gdn_v_dim * 4;
    tot := g_kv + s_kv + gdn_b;
    st := OlmicroExtendStatus.ok;
    if tot > budget_bytes { st = OlmicroExtendStatus.budget_exceeded; }
    return OlmicroLongCtxPlan.{
        status = st,
        global_kv_bytes = g_kv,
        swa_kv_bytes = s_kv,
        gdn_state_bytes = gdn_b,
        total_bytes = tot
    };
}
```

## Worked example

[`psionic/examples/olmicro-extend.coax`](../../psionic/examples/olmicro-extend.coax)
verifies 3-pass looped 810M state slots and zero-gate identity, Branch-Train-MiX
dense-clone init equivalence and `91%` router-collapse refusal, symmetric Q8_0
quantization, and exact 1M-token context budgeting on Olmicro 2.7B (`4.56 GiB`
hybrid Q8_0 vs. `24.05 GiB` BF16 all-global):

<!-- source: psionic/examples/olmicro-extend.coax example -->
```jai
main :: () {
    // 1. Looped 5-layer super-block (810M: 1 prelude + 3x core + 1 postlude = 25 slots) + zero-init identity.
    s0 := olmicro_loop_state_slot(1, 1, 1, 3, 2, 0);
    s2 := olmicro_loop_state_slot(1, 1, 1, 3, 2, 2);
    x := [3]f64.[1.0, -2.0, 0.5];
    w := [3]f64.[0.2, 0.5, -0.4];
    ob: [3]f64; oz: [3]f64; oa: [3]f64;
    #assert olmicro_loop_residual_fwd(3, 1, 0.5, x[..], w[..], ob[..]) == OlmicroExtendStatus.ok;
    #assert olmicro_loop_residual_fwd(3, 3, 0.0, x[..], w[..], oz[..]) == OlmicroExtendStatus.ok;
    #assert olmicro_loop_residual_fwd(3, 3, 0.5, x[..], w[..], oa[..]) == OlmicroExtendStatus.ok;
    id_ok := olmicro_verify_loop_identity(3, ob[..], oz[..]);
    id_bad := olmicro_verify_loop_identity(3, ob[..], oa[..]);
    print("looped 810M L=3: slots=% pass0_slot=% pass2_slot=% zero_gate=% active_gate=%\n",
          s0.total_slots, s0.slot_index, s2.slot_index, ext_status_name(id_ok), ext_status_name(id_bad));

    // 2. Branch-Train-MiX MoE upcycling (dense-clone equivalence + >90% router collapse refusal).
    rl := [4]f64.[0.2, 1.8, 1.8, -0.5];
    ec := [8]f64.[1.5, -0.75,  1.5, -0.75,  1.5, -0.75,  1.5, -0.75];
    sidx: [2]int; sw: [2]f64; mout: [2]f64;
    #assert olmicro_moe_topk_upcycle_fwd(4, 2, 2, rl[..], ec[..], sidx[..], sw[..], mout[..]) == OlmicroExtendStatus.ok;
    #assert abs(mout[0] - 1.5) < 0.000000000001 && abs(mout[1] + 0.75) < 0.000000000001;
    c_bal := [4]int.[90, 5, 3, 2];
    c_col := [4]int.[91, 4, 3, 2];
    print("moe upcycle: dense_init_diff=0 balanced_90pct=% collapsed_91pct=%\n",
          ext_status_name(olmicro_check_moe_collapse(4, c_bal[..])),
          ext_status_name(olmicro_check_moe_collapse(4, c_col[..])));

    // 3. Symmetric Q8_0 KV roundtrip and 2.7B 1M hybrid SWA/global residency plan.
    kv_x := [4]f64.[1.27, -0.634, 0.006, -1.27];
    kv_q: [4]int; kv_d: [4]f64;
    sc := olmicro_q8_0_roundtrip(4, kv_x[..], kv_q[..], kv_d[..]);
    #assert abs(sc - 0.01) < 0.0000001 && kv_q[0] == 127 && kv_q[1] == -63;
    p1m := olmicro_longctx_plan(OlmicroSize.b2_7, 1048576, 2, 32768, true, 6442450944);
    pbf := olmicro_longctx_plan(OlmicroSize.b2_7, 1048576, 6, 32768, false, 17179869184);
    print("1M context 2.7B: q8_2g_4swa=% (% B) bf16_6g=% (% B)\n",
          ext_status_name(p1m.status), p1m.total_bytes,
          ext_status_name(pbf.status), pbf.total_bytes);
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_extend_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-extend.coax
```

```text
looped 810M L=3: slots=25 pass0_slot=7 pass2_slot=17 zero_gate=ok active_gate=loop_identity_failed
moe upcycle: dense_init_diff=0 balanced_90pct=ok collapsed_91pct=moe_router_collapse
1M context 2.7B: q8_2g_4swa=ok (4898947072 B) bf16_6g=budget_exceeded (25820135424 B)
```

## Remaining work for full promotion

- Wire `olmicro-extend.coax` into Metal/CUDA kernels for live looped
  super-block execution, Branch-Train-MiX MoE routing, and Q8_0 SWA+global
  NoPE KV caches.
- Train and qualify at least one real extended checkpoint on Olmicro 275M or
  810M with paired baseline-vs-extension receipts demonstrating a statistically
  significant gain beyond chapter 240's noise floor under matched active FLOPs
  or memory budgets.
