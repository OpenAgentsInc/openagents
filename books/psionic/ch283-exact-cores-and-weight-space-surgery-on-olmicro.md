# 283. Exact compiled cores and weight-space surgery on Olmicro

> **Status: partly implemented.** This chapter ships the `#authority`
> `beta > 1` negative-eigenvalue emergence scanner, base-digest-bound
> reversible head-clamping patch (enforcing paired control patches and exact
> rollback), range-checked exact compiled-core dispatch seam (`2^24` binary32 /
> `2^26` binary64), and `H2_ROUTING_ONLY` 1-ULP frozen-core tamper guard in
> [`psionic/lib/olmicro-surgery.coax`](../../psionic/lib/olmicro-surgery.coax)
> (`olmicro-surgery-v1`, verified to `95/104` killed / `0` surviving mutants
> on CPU binary64, with `9` marked equivalents), its worked example
> [`psionic/examples/olmicro-surgery.coax`](../../psionic/examples/olmicro-surgery.coax),
> and an independent Python oracle (`psionic/tests/olmicro_surgery_oracle.py`).
> Scanning Ai2's 1,707 released checkpoints live and training a grafted
> Olmicro + frozen compiled exact core end-to-end remain open work.

Most open-weight models give you only a single final checkpoint, forcing
interpretability and weight-space engineering to reverse-engineer finished
weights in the dark. Olmicro gives you **1,707 checkpoints across five sizes
and three stages**, complete with step-0 initializations and exact Stage 1
batch order. That unlocks two experiments that tie Part XXIX directly back
into Psionic's core thesis ([Part XXIII](ch226-a-machine-whose-state-is-a-trace.md)
and [Part XXV](ch253-read-and-repair-a-models-weights.md)):

1. **Reversible causal weight surgery across checkpoints (`ch119`, `ch253`,
   `ch255`):** Scan `beta = 2 * sigmoid(b_logit)` across GDN heads to locate
   negative-eigenvalue (`beta > 1`) parity/state-tracking circuits, clamp
   them reversibly to `beta <= 1` (`b_logit = 0`) only when bound to the exact
   base checkpoint SHA-256 digest and paired with a control patch, and prove
   exact bit-for-bit restoration.
2. **Grafting frozen compiled exact cores (`ch228`, `ch234`, `ch236`–`ch237`):**
   Fence operands at the seam (`<= 2^24` binary32 / `<= 2^26` binary64) with
   zero interference outside the routed domain, mask frozen core gradients to
   zero under `H2_ROUTING_ONLY`, and abort atomically if a single ULP of any
   frozen core parameter changes.

## Types and reversible `beta > 1` head surgery

<!-- source: psionic/lib/olmicro-surgery.coax types -->
```jai
OlmicroSurgeryStatus :: enum u8 {
    ok;
    shape;
    capacity;
    base_digest_mismatch;
    core_range_exceeded;
    frozen_core_digest_changed;
    control_missing;
}

OlmicroBetaStats :: struct {
    status: OlmicroSurgeryStatus;
    neg_eig_heads: int;
    max_beta: f64;
}

OlmicroCoreResult :: struct {
    status: OlmicroSurgeryStatus;
    product: int;
    routed: bool;
}
```

<!-- source: psionic/lib/olmicro-surgery.coax surgery -->
```jai
// Scan GDN beta = 2 * sigmoid(b_logit) across heads to track negative-eigenvalue (beta > 1) emergence.
olmicro_beta_emergence_scan :: (n_heads: int, b_logits: []f64, betas_out: []f64) -> OlmicroBetaStats #export_c #effects(all) {
    if n_heads < 1 { return OlmicroBetaStats.{status = OlmicroSurgeryStatus.shape}; }
    if b_logits.count < n_heads || betas_out.count < n_heads {
        return OlmicroBetaStats.{status = OlmicroSurgeryStatus.capacity};
    }
    if !olmicro_f64_prefix_finite(b_logits, n_heads) {
        return OlmicroBetaStats.{status = OlmicroSurgeryStatus.shape};
    }
    neg_cnt := 0;
    max_b: f64 = 0.0;
    for h: 0..<n_heads {
        b := 2.0 / (1.0 + exp(-b_logits[h]));
        betas_out[h] = b;
        if b > 1.0 { neg_cnt += 1; }
        if b > max_b { max_b = b; } // mutant: equivalent // equal beta keeps identical max_b
    }
    return OlmicroBetaStats.{
        status = OlmicroSurgeryStatus.ok,
        neg_eig_heads = neg_cnt,
        max_beta = max_b
    };
}

// Apply a reversible, base-digest-bound clamp of beta > 1 heads down to beta = 1 (b_logit = 0),
// refusing any causal surgery that lacks a paired control patch or mismatched base digest.
olmicro_clamp_neg_eig_patch :: (
    got_base_digest: string,
    want_base_digest: string,
    n_heads: int,
    b_logits: []f64,
    backup_out: []f64,
    has_control_patch: bool
) -> OlmicroSurgeryStatus #export_c #effects(all) {
    if n_heads < 1 { return OlmicroSurgeryStatus.shape; }
    if b_logits.count < n_heads || backup_out.count < n_heads { return OlmicroSurgeryStatus.capacity; }
    if !olmicro_f64_prefix_finite(b_logits, n_heads) { return OlmicroSurgeryStatus.shape; }
    if !has_control_patch { return OlmicroSurgeryStatus.control_missing; }
    if olmicro_check_dataset_fingerprint(got_base_digest, want_base_digest) != OlmicroOptimStatus.ok {
        return OlmicroSurgeryStatus.base_digest_mismatch;
    }
    for h: 0..<n_heads {
        backup_out[h] = b_logits[h];
        if b_logits[h] > 0.0 { b_logits[h] = 0.0; } // mutant: equivalent // b_logits[h] == 0.0 writes 0.0 unchanged
    }
    return OlmicroSurgeryStatus.ok;
}

// Restore patched head logits bit-for-bit from the immutable backup snapshot.
olmicro_restore_patch :: (n_heads: int, backup_in: []f64, b_logits: []f64) -> OlmicroSurgeryStatus #export_c #effects(all) {
    if n_heads < 1 { return OlmicroSurgeryStatus.shape; }
    if backup_in.count < n_heads || b_logits.count < n_heads { return OlmicroSurgeryStatus.capacity; }
    for h: 0..<n_heads { b_logits[h] = backup_in[h]; }
    return OlmicroSurgeryStatus.ok;
}
```

## Range-checked exact-core seam and `H2_ROUTING_ONLY` guard

<!-- source: psionic/lib/olmicro-surgery.coax exact_seam -->
```jai
// Range-checked exact compiled-core dispatch (Ch 228 / Ch 236):
// zero interference when route_gate=false; refuses operands whose exact product exceeds limit.
olmicro_exact_core_dispatch :: (a: int, b: int, is_f64_core: bool, route_gate: bool) -> OlmicroCoreResult #export_c #effects(all) {
    if !route_gate {
        return OlmicroCoreResult.{status = OlmicroSurgeryStatus.ok, product = 0, routed = false};
    }
    limit := OLMICRO_CORE_F32_LIMIT;
    if is_f64_core { limit = OLMICRO_CORE_F64_LIMIT; }
    abs_a := a;
    if abs_a < 0 { abs_a = -abs_a; } // mutant: equivalent // -0 == 0
    abs_b := b;
    if abs_b < 0 { abs_b = -abs_b; } // mutant: equivalent // -0 == 0
    if abs_a > limit || abs_b > limit {
        return OlmicroCoreResult.{status = OlmicroSurgeryStatus.core_range_exceeded, product = 0, routed = false};
    }
    if abs_a > 0 && abs_b > limit / abs_a { // mutant: equivalent // abs_a == 1 already caught by abs_b > limit above
        return OlmicroCoreResult.{status = OlmicroSurgeryStatus.core_range_exceeded, product = 0, routed = false};
    }
    return OlmicroCoreResult.{status = OlmicroSurgeryStatus.ok, product = a * b, routed = true};
}

// H2_ROUTING_ONLY training step (Ch 236-237): refuse atomically if any bit of the frozen compiled
// core changed; mask core gradients to 0 and update only the learned routing interface [core_len..<n_total].
olmicro_h2_routing_step :: (
    n_total: int,
    core_len: int,
    lr: f64,
    params: []f64,
    grads: []f64,
    frozen_snapshot: []f64
) -> OlmicroSurgeryStatus #export_c #effects(all) {
    if n_total < 2 || core_len < 1 || core_len >= n_total || !olmicro_f64_finite(lr) || lr <= 0.0 {
        return OlmicroSurgeryStatus.shape;
    }
    if params.count < n_total || grads.count < n_total || frozen_snapshot.count < core_len {
        return OlmicroSurgeryStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(params, n_total) || !olmicro_f64_prefix_finite(grads, n_total) {
        return OlmicroSurgeryStatus.shape;
    }
    for i: 0..<core_len {
        if f64_bits(params[i]) != f64_bits(frozen_snapshot[i]) {
            return OlmicroSurgeryStatus.frozen_core_digest_changed;
        }
    }
    for i: 0..<core_len { grads[i] = 0.0; }
    for i: core_len..<n_total { params[i] -= lr * grads[i]; }
    return OlmicroSurgeryStatus.ok;
}
```

## Worked example

[`psionic/examples/olmicro-surgery.coax`](../../psionic/examples/olmicro-surgery.coax)
tracks `beta = 1.90` parity over three flips (`S_3 = -0.729`), demonstrates
causal erasure to `0.000` under a base-bound reversible clamp and exact
restoration back to `-0.729`, verifies missing-control and mismatched-base
refusals, dispatches `(12345, 678) -> 8,369,910` through the range-checked
exact seam while refusing `(100000, 100000)`, and catches a 1-ULP tamper
against a frozen compiled core under `H2_ROUTING_ONLY`:

<!-- source: psionic/examples/olmicro-surgery.coax example -->
```jai
main :: () {
    // 1. Beta > 1 emergence scan, reversible causal clamping (parity -0.729 -> 0.0 -> -0.729), and guards.
    logits := [4]f64.[2.9444389791664403, -1.0, 0.0, 1.5]; // head 0 beta=1.90, head 3 beta>1
    betas: [4]f64; bk: [4]f64;
    flips := [3]int.[1, 1, 1];
    sc0 := olmicro_beta_emergence_scan(4, logits[..], betas[..]);
    p_unpatched := olmicro_state_bench_parity(flips[..], betas[0]);
    #assert abs(p_unpatched + 0.729) < 0.0001;
    st_noctrl := olmicro_clamp_neg_eig_patch(OLMICRO_STAGE1_DATA_SHA256, OLMICRO_STAGE1_DATA_SHA256, 4, logits[..], bk[..], false);
    st_baddig := olmicro_clamp_neg_eig_patch("deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef", OLMICRO_STAGE1_DATA_SHA256, 4, logits[..], bk[..], true);
    #assert olmicro_clamp_neg_eig_patch(OLMICRO_STAGE1_DATA_SHA256, OLMICRO_STAGE1_DATA_SHA256, 4, logits[..], bk[..], true) == OlmicroSurgeryStatus.ok;
    sc1 := olmicro_beta_emergence_scan(4, logits[..], betas[..]);
    p_clamped := olmicro_state_bench_parity(flips[..], betas[0]);
    #assert p_clamped == 0.0;
    #assert olmicro_restore_patch(4, bk[..], logits[..]) == OlmicroSurgeryStatus.ok;
    sc2 := olmicro_beta_emergence_scan(4, logits[..], betas[..]);
    p_restored := olmicro_state_bench_parity(flips[..], betas[0]);
    #assert abs(p_restored + 0.729) < 0.0001;
    print("beta surgery: neg_heads %->%->% parity -0.729->0.000->-0.729 no_ctrl=% bad_base=%\n",
          sc0.neg_eig_heads, sc1.neg_eig_heads, sc2.neg_eig_heads,
          surg_status_name(st_noctrl), surg_status_name(st_baddig));

    // 2. Range-checked exact compiled-core dispatch (Ch 228 / Ch 236).
    r_in := olmicro_exact_core_dispatch(12345, 678, false, true);
    r_out := olmicro_exact_core_dispatch(100000, 100000, false, true);
    r_off := olmicro_exact_core_dispatch(100000, 100000, false, false);
    print("exact core seam: in_range=% (prod=%) overflow=% unrouted=%\n",
          surg_status_name(r_in.status), r_in.product,
          surg_status_name(r_out.status), surg_status_name(r_off.status));

    // 3. H2_ROUTING_ONLY: frozen core bit-preserved across step; 1-ULP core tamper refuses atomically.
    params := [4]f64.[3.14, -2.71, 1.0, 2.0];
    snap := [2]f64.[3.14, -2.71];
    grads := [4]f64.[5.0, -5.0, 0.5, -1.0];
    st_h2 := olmicro_h2_routing_step(4, 2, 0.5, params[..], grads[..], snap[..]);
    #assert f64_bits(params[0]) == f64_bits(snap[0]) && abs(params[2] - 0.75) < 0.000001;
    params[0] = f64_from_bits(f64_bits(params[0]) + 1); // 1-ULP tamper
    st_tamp := olmicro_h2_routing_step(4, 2, 0.5, params[..], grads[..], snap[..]);
    print("H2_ROUTING_ONLY: clean=% (core_bits_exact) tampered_1ulp=%\n",
          surg_status_name(st_h2), surg_status_name(st_tamp));
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_surgery_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-surgery.coax
```

```text
beta surgery: neg_heads 2->0->2 parity -0.729->0.000->-0.729 no_ctrl=control_missing bad_base=base_digest_mismatch
exact core seam: in_range=ok (prod=8369910) overflow=core_range_exceeded unrouted=ok
H2_ROUTING_ONLY: clean=ok (core_bits_exact) tampered_1ulp=frozen_core_digest_changed
```

## Remaining work for full promotion

- Run `olmicro_beta_emergence_scan` and paired causal clamping across sampled
  checkpoints from Ai2's 1,707-checkpoint `allenai/olmicro-275m-base` lineage
  with random-head control receipts and held-out retention tasks.
- Train a live `H2_ROUTING_ONLY` interface grafting a compiled exact core
  ([chapters 229–237](ch237-composable-weight-modules.md)) onto an Olmicro
  trunk and verify exact replay ([chapter 234](ch234-exact-replay-as-a-verification-class.md))
  on held-out arithmetic/VM workloads.
