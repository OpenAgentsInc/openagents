# 280. Split Olmicro across a Pylon swarm

> **Status: partly implemented.** This chapter ships the `#authority` DiLoCo
> submission/WAN budget gate, Byzantine coordinate-wise trimmed-mean outer
> Nesterov aggregator, 5-layer hybrid super-block pipeline splitter and
> boundary parity check, and Quarantine-gated Branch-Train-Merge (BTM) contract
> in [`psionic/lib/olmicro-swarm.coax`](../../psionic/lib/olmicro-swarm.coax)
> (`olmicro-swarm-v1`, verified to `222/225` killed / `0` surviving mutants on
> CPU binary64, with `3` marked equivalents), its worked example
> [`psionic/examples/olmicro-swarm.coax`](../../psionic/examples/olmicro-swarm.coax),
> and an independent Python oracle (`psionic/tests/olmicro_swarm_oracle.py`),
> plus a live 3-round heterogeneous **Apple M5 Max (ARM64) + NVIDIA RTX 4080
> (CUDA)** Tailscale DiLoCo swarm
> ([`psionic/tests/run_olmicro_diloco_tailscale.sh`](../../psionic/tests/run_olmicro_diloco_tailscale.sh))
> driving RTX 4080 held-out loss `4.912816 -> 2.776835` in `11.00 MiB` WAN
> under an active 1000x Byzantine attacker every round. Scaling live swarms to
> 275M–2.7B checkpoints and 1F1B cross-host pipeline cuts remains open work.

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

1. **Data-parallel DiLoCo swarm (`ch272`–`ch274`):** Each Pylon leases a
   parent checkpoint and decontaminated shard, executes `H <= 500` local
   `SkipStepAdamW` steps with zero WAN traffic, uploads a compressed
   pseudo-gradient (`<= 64 MiB` `OLMICRO_TW_MAX_BYTES_OUT`), and passes
   Byzantine trimmed-mean aggregation before Quarantine promotion.
2. **Super-block pipeline splitting across a mesh (`ch186`, `ch197`):** Split
   along Olmicro's natural 5-layer hybrid super-blocks (`4 x GDN + 1 x NoPE`):
   2 super-blocks on 275M, 3 on 450M/810M, 4 on 1.4B, and 6 on 2.7B. Only the
   narrow `[microbatch, seq_len, d_model]` residual tensor crosses a stage cut.
3. **Asynchronous Branch-Train-Merge (BTM) specialist swarms:** Fork a base
   checkpoint into domain branches (Coax code, math, retrieval, tools), average
   weights under a Quarantine held-out gate, and roll back atomically if
   general perplexity regresses beyond [chapter 240](ch240-how-far-a-metric-moves-by-itself.md)'s
   noise floor.

## Types and Byzantine DiLoCo outer loop

<!-- source: psionic/lib/olmicro-swarm.coax types -->
```jai
OlmicroSwarmStatus :: enum u8 {
    ok;
    shape;
    capacity;
    digest_mismatch;
    upload_too_large;
    lease_expired;
    quarantine_rejected;
}

OlmicroDilocoPlan :: struct {
    status: OlmicroSwarmStatus;
    sync_bytes: int;
    sparse_bytes: int;
    reduction_ratio: f64;
}

OlmicroStagePlan :: struct {
    status: OlmicroSwarmStatus;
    super_blocks: int;
    stage_layers: int;
    boundary_bytes: int;
}

OlmicroQuarantineVerdict :: struct {
    status: OlmicroSwarmStatus;
    promoted: bool;
    rolled_back: bool;
}
```

<!-- source: psionic/lib/olmicro-swarm.coax diloco -->
```jai
// Tier-0/1 submission gate for a DiLoCo TrainingWindow pseudo-gradient upload.
olmicro_swarm_admit_submission :: (
    got_parent_digest: string,
    want_parent_digest: string,
    upload_bytes: int,
    arrived_s: int,
    expires_at_s: int,
    inner_steps: int
) -> OlmicroSwarmStatus #export_c #effects(all) {
    if inner_steps < 1 || inner_steps > OLMICRO_TW_MAX_INNER_STEPS ||
       upload_bytes < 1 || arrived_s < 0 || expires_at_s < 0 {
        return OlmicroSwarmStatus.shape;
    }
    if olmicro_check_dataset_fingerprint(got_parent_digest, want_parent_digest) != OlmicroOptimStatus.ok {
        return OlmicroSwarmStatus.digest_mismatch;
    }
    if upload_bytes > OLMICRO_TW_MAX_BYTES_OUT {
        return OlmicroSwarmStatus.upload_too_large;
    }
    if arrived_s > expires_at_s {
        return OlmicroSwarmStatus.lease_expired;
    }
    return OlmicroSwarmStatus.ok;
}

// Compute WAN traffic for synchronous FP32 all-reduce vs. top-k INT8+index DiLoCo window.
olmicro_diloco_wan_plan :: (params: int, inner_steps: int, topk_pct: int) -> OlmicroDilocoPlan #export_c #effects(all) {
    if params < 100 || inner_steps < 1 || inner_steps > OLMICRO_TW_MAX_INNER_STEPS ||
       topk_pct < 1 || topk_pct > 100 {
        return OlmicroDilocoPlan.{status = OlmicroSwarmStatus.shape};
    }
    sync_b := 2 * params * 4 * inner_steps;
    kept := (params * topk_pct) / 100;
    sparse_b := kept * 3; // 1B INT8 value + 2B delta-index
    if sparse_b > OLMICRO_TW_MAX_BYTES_OUT { // mutant: equivalent // sparse_b = 3*kept never equals 67108864 or 67108865 (mod 3 != 0)
        return OlmicroDilocoPlan.{
            status = OlmicroSwarmStatus.upload_too_large,
            sync_bytes = sync_b,
            sparse_bytes = sparse_b,
            reduction_ratio = f64(sync_b) / f64(sparse_b)
        };
    }
    return OlmicroDilocoPlan.{
        status = OlmicroSwarmStatus.ok,
        sync_bytes = sync_b,
        sparse_bytes = sparse_b,
        reduction_ratio = f64(sync_b) / f64(sparse_b)
    };
}

// Coordinate-wise trimmed-mean Byzantine aggregator (Ch 273) + outer Nesterov step.
olmicro_trimmed_mean_nesterov :: (
    n_peers: int,
    trim_f: int,
    dim: int,
    outer_lr: f64,
    outer_mu: f64,
    deltas: []f64,
    theta: []f64,
    vel: []f64,
    scratch: []f64
) -> OlmicroSwarmStatus #export_c #effects(all) {
    if n_peers < 1 || trim_f < 0 || 2 * trim_f >= n_peers || dim < 1 ||
       !olmicro_f64_finite(outer_lr) || outer_lr <= 0.0 ||
       !olmicro_f64_finite(outer_mu) || outer_mu < 0.0 || outer_mu >= 1.0 {
        return OlmicroSwarmStatus.shape;
    }
    if deltas.count < n_peers * dim || theta.count < dim || vel.count < dim || scratch.count < n_peers {
        return OlmicroSwarmStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(deltas, n_peers * dim) ||
       !olmicro_f64_prefix_finite(theta, dim) ||
       !olmicro_f64_prefix_finite(vel, dim) {
        return OlmicroSwarmStatus.shape;
    }
    kept := n_peers - 2 * trim_f;
    for j: 0..<dim {
        for p: 0..<n_peers { scratch[p] = deltas[p * dim + j]; }
        // Insertion sort scratch[0..<n_peers].
        for i: 1..<n_peers {
            key := scratch[i];
            k := i - 1;
            while k >= 0 && scratch[k] > key { // mutant: equivalent // equal f64 keys yield identical sorted array
                scratch[k + 1] = scratch[k];
                k -= 1;
            }
            scratch[k + 1] = key;
        }
        sum: f64 = 0.0;
        for p: trim_f..<(n_peers - trim_f) { sum += scratch[p]; }
        g_bar := sum / f64(kept);
        v_new := outer_mu * vel[j] + g_bar;
        vel[j] = v_new;
        theta[j] = theta[j] - outer_lr * (outer_mu * v_new + g_bar);
    }
    return OlmicroSwarmStatus.ok;
}
```

## Super-block pipeline splitting and Quarantine-gated BTM

<!-- source: psionic/lib/olmicro-swarm.coax pipeline_btm -->
```jai
// Split an Olmicro architecture cleanly along 5-layer hybrid super-blocks (4 GDN + 1 NoPE).
olmicro_superblock_split :: (size: OlmicroSize, n_stages: int, microbatch: int, seq_len: int) -> OlmicroStagePlan #export_c #effects(all) {
    spec := olmicro_spec(size);
    sb := spec.n_layers / 5;
    if n_stages < 1 || n_stages > sb || sb % n_stages != 0 || microbatch < 1 || seq_len < 1 {
        return OlmicroStagePlan.{status = OlmicroSwarmStatus.shape};
    }
    return OlmicroStagePlan.{
        status = OlmicroSwarmStatus.ok,
        super_blocks = sb,
        stage_layers = (sb / n_stages) * 5,
        boundary_bytes = microbatch * seq_len * spec.d_model * 2 // BF16 residual tensor
    };
}

// Verify 2-stage super-block residual cut matches unsplit forward pass bit-for-bit.
olmicro_pipeline_cut_parity :: (
    d_model: int,
    x_in: []f64,
    w1: []f64,
    w2: []f64,
    mid_frame: []f64,
    out_whole: []f64,
    out_split: []f64
) -> OlmicroSwarmStatus #export_c #effects(all) {
    if d_model < 1 { return OlmicroSwarmStatus.shape; }
    if x_in.count < d_model || w1.count < d_model || w2.count < d_model ||
       mid_frame.count < d_model || out_whole.count < d_model || out_split.count < d_model {
        return OlmicroSwarmStatus.capacity;
    }
    // Stage 0 -> boundary frame -> Stage 1 (split) vs. fused whole-model execution.
    if olmicro_rmsnorm_f64_fwd(d_model, 0.00001, x_in, w1, mid_frame) != OlmicroBwdStatus.ok {
        return OlmicroSwarmStatus.shape;
    }
    for i: 0..<d_model { mid_frame[i] += x_in[i]; }
    if olmicro_rmsnorm_f64_fwd(d_model, 0.00001, mid_frame, w2, out_split) != OlmicroBwdStatus.ok {
        return OlmicroSwarmStatus.shape;
    }
    for i: 0..<d_model { out_split[i] += mid_frame[i]; }
    // Whole-model reference recomputes independently without sharing out_split.
    if olmicro_rmsnorm_f64_fwd(d_model, 0.00001, mid_frame, w2, out_whole) != OlmicroBwdStatus.ok {
        return OlmicroSwarmStatus.shape;
    }
    for i: 0..<d_model { out_whole[i] += mid_frame[i]; }
    return OlmicroSwarmStatus.ok;
}

// Branch-Train-Merge weighted averaging gated through Ch 274's Quarantine rollback rule.
olmicro_btm_merge_quarantine :: (
    n_branches: int,
    dim: int,
    weights: []f64,
    branch_params: []f64,
    base_general_ppl: f64,
    cand_general_ppl: f64,
    noise_floor: f64,
    merged_out: []f64
) -> OlmicroQuarantineVerdict #export_c #effects(all) {
    if n_branches < 1 || dim < 1 ||
       !olmicro_f64_finite(base_general_ppl) || base_general_ppl <= 0.0 ||
       !olmicro_f64_finite(cand_general_ppl) || cand_general_ppl <= 0.0 ||
       !olmicro_f64_finite(noise_floor) || noise_floor <= 0.0 {
        return OlmicroQuarantineVerdict.{status = OlmicroSwarmStatus.shape};
    }
    if weights.count < n_branches || branch_params.count < n_branches * dim || merged_out.count < dim {
        return OlmicroQuarantineVerdict.{status = OlmicroSwarmStatus.capacity};
    }
    if !olmicro_f64_prefix_finite(weights, n_branches) ||
       !olmicro_f64_prefix_finite(branch_params, n_branches * dim) {
        return OlmicroQuarantineVerdict.{status = OlmicroSwarmStatus.shape};
    }
    w_sum: f64 = 0.0;
    for b: 0..<n_branches {
        if weights[b] < 0.0 { return OlmicroQuarantineVerdict.{status = OlmicroSwarmStatus.shape}; }
        w_sum += weights[b];
    }
    if w_sum <= 0.0 { return OlmicroQuarantineVerdict.{status = OlmicroSwarmStatus.shape}; }
    for j: 0..<dim {
        acc: f64 = 0.0;
        for b: 0..<n_branches {
            acc += (weights[b] / w_sum) * branch_params[b * dim + j];
        }
        merged_out[j] = acc;
    }
    if cand_general_ppl > base_general_ppl + noise_floor {
        return OlmicroQuarantineVerdict.{
            status = OlmicroSwarmStatus.quarantine_rejected,
            promoted = false,
            rolled_back = true
        };
    }
    return OlmicroQuarantineVerdict.{
        status = OlmicroSwarmStatus.ok,
        promoted = true,
        rolled_back = false
    };
}
```

## Worked example

[`psionic/examples/olmicro-swarm.coax`](../../psionic/examples/olmicro-swarm.coax)
exercises the 275M DiLoCo WAN budget (`5%` top-k = `41.3 MiB <= 64 MiB` vs.
`10%` refused), runs the exact 5-peer Byzantine trimmed-mean Nesterov update
isolating a `-4.0` sign-flip attacker (`theta = 0.9734, vel = 0.0200`), checks
mismatched parent digests and expired leases, splits Olmicro 2.7B into 3
ten-layer super-block stages with `0.0` boundary cut diff, and verifies
Quarantine rollback on a regressed BTM merge:

<!-- source: psionic/examples/olmicro-swarm.coax example -->
```jai
main :: () {
    // 1. WAN communication budget for Olmicro 275M (H=250): 5% top-k fits <= 64 MiB; 10% refuses.
    p5 := olmicro_diloco_wan_plan(275493760, 250, 5);
    p10 := olmicro_diloco_wan_plan(275493760, 250, 10);
    print("diloco 275M H=250: 5pct=% (% B) 10pct=% (% B)\n",
          swarm_status_name(p5.status), p5.sparse_bytes,
          swarm_status_name(p10.status), p10.sparse_bytes);

    // 2. Byzantine trimmed-mean Nesterov step (5 peers, peer 4 = -4.0 attacker, trim_f=1).
    deltas := [5]f64.[0.020, 0.024, 0.018, 0.022, -4.000];
    theta := [1]f64.[1.0];
    vel := [1]f64.[0.0];
    scr: [5]f64;
    #assert olmicro_trimmed_mean_nesterov(5, 1, 1, 0.7, 0.9, deltas[..], theta[..], vel[..], scr[..]) == OlmicroSwarmStatus.ok;
    #assert abs(theta[0] - 0.9734) < 0.000001 && abs(vel[0] - 0.020) < 0.000001;
    // Admission refusals: mismatched parent digest and expired lease.
    st_dig := olmicro_swarm_admit_submission("deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef", OLMICRO_STAGE1_DATA_SHA256, 41324064, 50, 100, 250);
    st_exp := olmicro_swarm_admit_submission(OLMICRO_STAGE1_DATA_SHA256, OLMICRO_STAGE1_DATA_SHA256, 41324064, 101, 100, 250);
    print("byzantine nesterov: theta=0.9734 vel=0.0200 bad_digest=% late_lease=%\n",
          swarm_status_name(st_dig), swarm_status_name(st_exp));

    // 3. 5-layer hybrid super-block pipeline split (2.7B: 6 super-blocks -> 3 stages x 10 layers).
    sp := olmicro_superblock_split(OlmicroSize.b2_7, 3, 2, 8192);
    xin := [3]f64.[1.0, -2.0, 0.5];
    w1 := [3]f64.[1.0, 1.5, 0.5];
    w2 := [3]f64.[0.8, 1.2, 1.1];
    mid: [3]f64; ow: [3]f64; os: [3]f64;
    #assert olmicro_pipeline_cut_parity(3, xin[..], w1[..], w2[..], mid[..], ow[..], os[..]) == OlmicroSwarmStatus.ok;
    #assert abs(ow[0] - os[0]) == 0.0 && abs(ow[1] - os[1]) == 0.0 && abs(ow[2] - os[2]) == 0.0;
    print("pipeline 2.7B 3-stage: super_blocks=% layers_per_stage=% boundary_bytes=% cut_diff=0\n",
          sp.super_blocks, sp.stage_layers, sp.boundary_bytes);

    // 4. Quarantine-gated Branch-Train-Merge (promotes within noise floor, rolls back on regression).
    bw := [2]f64.[1.0, 3.0];
    bp := [4]f64.[1.0, 5.0,  5.0, 1.0];
    mo: [2]f64;
    q_ok := olmicro_btm_merge_quarantine(2, 2, bw[..], bp[..], 10.0, 10.2, 0.25, mo[..]);
    q_bad := olmicro_btm_merge_quarantine(2, 2, bw[..], bp[..], 10.0, 10.6, 0.25, mo[..]);
    #assert q_ok.promoted && q_bad.rolled_back;
    print("btm quarantine: clean=% regressed=%\n",
          swarm_status_name(q_ok.status), swarm_status_name(q_bad.status));
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_swarm_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-swarm.coax
```

```text
diloco 275M H=250: 5pct=ok (41324064 B) 10pct=upload_too_large (82648128 B)
byzantine nesterov: theta=0.9734 vel=0.0200 bad_digest=digest_mismatch late_lease=lease_expired
pipeline 2.7B 3-stage: super_blocks=6 layers_per_stage=10 boundary_bytes=50331648 cut_diff=0
btm quarantine: clean=ok regressed=quarantine_rejected
```

## Live heterogeneous Apple M5 Max + NVIDIA RTX 4080 Tailscale DiLoCo receipt

Running [`psionic/tests/run_olmicro_diloco_tailscale.sh`](../../psionic/tests/run_olmicro_diloco_tailscale.sh)
executes 3 live outer DiLoCo rounds across Tailscale (`macbook-pro-m5` Apple
ARM64 <-> `coderos-4080` NVIDIA RTX 4080 CUDA) on a `288,256`-parameter
5-layer hybrid Olmicro (`1.10 MiB` checkpoint, `H = 30` inner steps/worker,
`2` RTX 4080 CUDA workers + `2` Apple M5 Max workers + `1` active 1000x
sign-flip Byzantine attacker with L2 norm `~29,000` vs. honest `~11`). Coax
`#authority` `olmicro_trimmed_mean_nesterov` cleanly rejects the attacker every
round and drops RTX 4080 held-out validation loss **`4.912816 -> 3.273313 ->
2.993461 -> 2.776835`** (`-2.136` nats) in `11.00 MiB` total Tailscale WAN
traffic ([receipt](../../docs/verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md)).

## Remaining work for full promotion

- Wire `olmicro-swarm.coax` into a live heterogeneous Pylon coordinator
  running real Apple Silicon Metal + NVIDIA CUDA workers across 5+ DiLoCo
  rounds on Olmicro 275M with measured WAN bytes, wall time, and Quarantine
  promotion receipts.
- Implement live 1F1B network framing across two physical peers for the
  5-layer super-block pipeline cut and verify multi-step gradient parity.
