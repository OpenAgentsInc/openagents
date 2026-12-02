# 278. Pretrain Olmicro from scratch to parity

> **Status: partly implemented.** This chapter ships the `#authority` Stage 1
> optimization, schedule, dataset-fingerprint, and world-size-independent
> batching contract in [`psionic/lib/olmicro-optim.coax`](../../psionic/lib/olmicro-optim.coax)
> (`olmicro-optim-v1`, verified to `212/215` killed / `0` surviving mutants on
> CPU binary64, with `3` continuous-boundary equivalents), its worked example
> [`psionic/examples/olmicro-skipstep.coax`](../../psionic/examples/olmicro-skipstep.coax),
> and an independent Python oracle (`psionic/tests/olmicro_skipstep_oracle.py`),
> plus live RTX 4080 CUDA from-scratch hybrid pretraining
> ([`psionic/platform/olmicro-train-cuda.c`](../../psionic/platform/olmicro-train-cuda.c):
> `288K` and `1.11M` 5-layer models converging on real Coax source code with
> live NaN-spike recovery and `0.000000e+00` checkpoint resume).
> Streaming the 24 TB Dolma 3 `.npy` shards, running multi-GPU HSDP Stage 1
> pretraining, and closing gates V2–V8 against Ai2's released checkpoints
> remain open work.

[Chapter 128](ch128-a-complete-pretraining-run.md) and
[chapters 134–135](ch135-fully-sharded-training.md) established Psionic's
pretraining, checkpoint-resume, and sharded-training architecture on tiny
decoders. Olmicro gives Psionic a real, fully open, multi-scale pretraining
target where **every ingredient of Stage 1 is public and reproducible**:

- **Exact corpus and order:** 950 `.npy` token files (`OLMo-mix-0925-official`,
  ~24 TB on `https://olmo-data.org`, ODC-BY 1.0), pinned in exact sequence
  by `pretrain.txt` so the global SHA-256 dataset fingerprint matches Ai2's
  `37e1ae62dccee1f0cb5c3e416572e6e48218a6c644580fa5034f575880e08c11`.
- **Exact seeds and schedule:** `init_seed = 12536`, `model.init_seed = 0`,
  `data_loader.seed = 34521`, sequence length `8,192`, `100x` Chinchilla
  budget (`2,000` tokens per non-embedding parameter: `422.5B` for 275M up
  to `5.069T` for 2.7B), 2,000-step linear warmup, cosine decay to `10%`,
  and a 2,000-step final linear decay.
- **Exact ground-truth reference trajectories:** Ai2's `testing` branch
  ships step-1 cross-entropy losses in `hero_runs.json` (`11.5987`–`11.7664`
  at init), 5,000-step early-loss CSVs for all five sizes, and step-0 plus
  every-1,000-step Olmo-core checkpoints with full optimizer and data state.

## Types and admission contract

Every Stage 1 optimization decision is typed and refused loudly on non-finite
values, invalid hyperparameters, short buffers, or mismatched dataset
fingerprints.

<!-- source: psionic/lib/olmicro-optim.coax types -->
```jai
OlmicroOptimStatus :: enum u8 {
    ok;
    skipped_non_finite;
    skipped_spike;
    shape;
    fingerprint_mismatch;
    capacity;
}

OlmicroSkipWindow :: struct {
    count: int;
    head: int;
    non_finite_skips: int;
    spike_skips: int;
    applied_steps: int;
    compat_bug_2_6: bool;
}

OlmicroSkipOutcome :: struct {
    status: OlmicroOptimStatus;
    win: OlmicroSkipWindow;
}

OlmicroLrSchedule :: struct {
    peak_lr: f64;
    min_ratio: f64;
    warmup_steps: int;
    final_decay_steps: int;
    total_steps: int;
}

OlmicroBatchSlice :: struct {
    status: OlmicroOptimStatus;
    global_start: int;
    rank_start: int;
    rank_count: int;
}
```

## Worked calculation: fixing the `SkipStepAdamW` inf-window bug

All 15 Olmicro runs used `SkipStepAdamW` (`betas = (0.9, 0.95)`,
`weight_decay = 0.1` except `0.0` on `embeddings.weight`, `max_grad_norm = 1.0`,
`z_loss = 1e-5`): a step is skipped (consuming the batch and advancing LR
without updating weights) whenever loss or gradient norm exceeds
`mean + 6 * stddev` over the preceding `128` steps.

Upstream `docs/provenance.md` documents a subtle bug in `olmo-core 2.6.0`
that dropped **387 steps (`3.25B` tokens)** in Olmicro 2.7B pretraining
across three runs of 129 consecutive skips (steps `497,785`, `527,815`, and
`556,175`):

```text
Rolling window W of length 128 (finite norms around 0.80, stddev 0.05):
  Step k:     grad_norm = +inf -> skipped (exceeds threshold).
              BUG: olmo-core pushes +inf into W!
  Steps k+1 .. k+128:
              mean(W) = +inf, var(W) = NaN -> threshold = NaN.
              Every finite step (grad_norm = 0.78) fails the finiteness
              comparison and is skipped for 128 more steps until +inf
              ages out of W!
              Total wasted updates per single spike: 1 + 128 = 129 steps.
              At 8,388,608 tokens/step * 3 events = 3,246,391,296 tokens lost.

Psionic #authority fix (olmicro_skip_admit):
  Step k:     !is_finite(loss) || !is_finite(grad_norm) -> skip update AND
              do NOT insert into W; increment non_finite_skips counter.
  Step k+1:   grad_norm = 0.78 <= mean(W) + 6 * stddev(W) = 1.10 -> APPLIED.
              Wasted updates: 1 (only the corrupt step), not 129.
```

Psionic keeps an explicit `compat_bug_2_6` flag (default `false`) so parity
replay against Ai2's exact 2.7B trajectory can be audited while every fresh
Psionic pretraining run uses the sanitized `#authority` window. Alongside the
admission gate, `olmicro_adamw_step` implements bias-corrected AdamW with
global L2 gradient-norm clipping and Olmicro's `0.0` embedding weight-decay
override:

<!-- source: psionic/lib/olmicro-optim.coax skipstep -->
```jai
// Admit a training step under SkipStepAdamW (threshold = mean + sigma * stddev over last 128 steps).
// Default (compat_bug_2_6 = false): non-finite loss or grad_norm is NEVER pushed into the rolling
// window, preventing the 129-step poisoning bug from olmo-core 2.6.0 (which lost 3.25B tokens on 2.7B).
olmicro_skip_admit :: (w_in: OlmicroSkipWindow, buf: []f64, loss: f64, grad_norm: f64, sigma: f64) -> OlmicroSkipOutcome #export_c #effects(all) {
    w := w_in;
    if !olmicro_f64_finite(sigma) || sigma <= 0.0 { return OlmicroSkipOutcome.{status = OlmicroOptimStatus.shape, win = w}; }
    if buf.count < OLMICRO_SKIP_WIN { return OlmicroSkipOutcome.{status = OlmicroOptimStatus.capacity, win = w}; }
    finite_step := olmicro_f64_finite(loss) && olmicro_f64_finite(grad_norm) && grad_norm >= 0.0;
    if !finite_step {
        w.non_finite_skips += 1;
        if w.compat_bug_2_6 {
            buf[w.head] = grad_norm;
            w.head = (w.head + 1) % OLMICRO_SKIP_WIN;
            if w.count < OLMICRO_SKIP_WIN { w.count += 1; }
        }
        return OlmicroSkipOutcome.{status = OlmicroOptimStatus.skipped_non_finite, win = w};
    }
    if w.count >= 8 {
        sum: f64 = 0.0;
        for i: 0..<w.count { sum += buf[i]; }
        if !olmicro_f64_finite(sum) {
            w.spike_skips += 1;
            if w.compat_bug_2_6 {
                buf[w.head] = grad_norm;
                w.head = (w.head + 1) % OLMICRO_SKIP_WIN;
            }
            return OlmicroSkipOutcome.{status = OlmicroOptimStatus.skipped_spike, win = w};
        }
        mean := sum / f64(w.count);
        var_sum: f64 = 0.0;
        for i: 0..<w.count {
            d := buf[i] - mean;
            var_sum += d * d;
        }
        std := sqrt(var_sum / f64(w.count));
        thresh := mean + sigma * std;
        if grad_norm > thresh {
            w.spike_skips += 1;
            return OlmicroSkipOutcome.{status = OlmicroOptimStatus.skipped_spike, win = w};
        }
    }
    buf[w.head] = grad_norm;
    w.head = (w.head + 1) % OLMICRO_SKIP_WIN;
    if w.count < OLMICRO_SKIP_WIN { w.count += 1; }
    w.applied_steps += 1;
    return OlmicroSkipOutcome.{status = OlmicroOptimStatus.ok, win = w};
}

// Compute L2 norm of a gradient slice and apply bias-corrected AdamW with Olmicro's
// decoupled weight decay (0.1 for weights, 0.0 for embeddings) and global norm clipping.
olmicro_adamw_step :: (
    n: int,
    step: int,
    lr: f64,
    beta1: f64,
    beta2: f64,
    eps: f64,
    weight_decay: f64,
    max_grad_norm: f64,
    is_embed: bool,
    params: []f64,
    grads: []f64,
    m: []f64,
    v: []f64
) -> OlmicroOptimStatus #export_c #effects(all) {
    if n < 1 || step < 1 || !olmicro_f64_finite(lr) || lr < 0.0 ||
       beta1 <= 0.0 || beta1 >= 1.0 || beta2 <= 0.0 || beta2 >= 1.0 ||
       !olmicro_f64_finite(eps) || eps <= 0.0 || weight_decay < 0.0 || max_grad_norm <= 0.0 {
        return OlmicroOptimStatus.shape;
    }
    if params.count < n || grads.count < n || m.count < n || v.count < n {
        return OlmicroOptimStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(grads, n) || !olmicro_f64_prefix_finite(params, n) {
        return OlmicroOptimStatus.skipped_non_finite;
    }
    sq: f64 = 0.0;
    for i: 0..<n { sq += grads[i] * grads[i]; }
    gnorm := sqrt(sq);
    clip := 1.0;
    if gnorm > max_grad_norm { clip = max_grad_norm / gnorm; } // mutant: equivalent // when gnorm == max_grad_norm ratio is 1.0

    b1_pow := 1.0;
    b2_pow := 1.0;
    for k: 0..<step {
        b1_pow *= beta1;
        b2_pow *= beta2;
    }
    bc1 := 1.0 - b1_pow;
    bc2 := 1.0 - b2_pow;
    wd := weight_decay;
    if is_embed { wd = 0.0; }
    for i: 0..<n {
        g := grads[i] * clip;
        m[i] = beta1 * m[i] + (1.0 - beta1) * g;
        v[i] = beta2 * v[i] + (1.0 - beta2) * (g * g);
        m_hat := m[i] / bc1;
        v_hat := v[i] / bc2;
        params[i] = params[i] * (1.0 - lr * wd) - lr * m_hat / (sqrt(v_hat) + eps);
    }
    return OlmicroOptimStatus.ok;
}
```

## Three-phase schedule and world-size-independent data order

Psionic's Stage 1 data and learning-rate contract mirrors Ai2's
GPU-count-independent batching invariant (verified in
`allenai/olmicro@testing:docs/verification.md`):

1. Hash `(filename, token_count)` of all 950 files in order; refuse to start
   or resume if the dataset fingerprint differs from
   `OLMICRO_STAGE1_DATA_SHA256`.
2. Permute all 8,192-token instance indices once using `data_loader.seed = 34521`
   and slice the permutation into contiguous global batches of
   `global_batch_size` tokens (`2.62M` / `320` sequences for 275M up to
   `8.39M` / `1,024` sequences for 1.4B/2.7B).
3. Partition each global step cleanly across `world_size` data-parallel ranks so
   the union of sequences across ranks at step `k` is invariant to `world_size`.
4. Follow the 3-phase schedule: linear warmup (`2,000` steps), cosine decay to
   `10%` of `peak_lr`, and a `2,000`-step final linear decay to `0.0`.

<!-- source: psionic/lib/olmicro-optim.coax schedule_data -->
```jai
// Olmicro 3-phase Stage 1 LR schedule: linear warmup -> cosine decay to min_ratio -> final linear decay to 0.
olmicro_lr_at_step :: (sc: OlmicroLrSchedule, step: int) -> f64 #export_c #effects(all) {
    if sc.peak_lr <= 0.0 || sc.min_ratio <= 0.0 || sc.min_ratio >= 1.0 ||
       sc.warmup_steps < 1 || sc.final_decay_steps < 1 ||
       sc.total_steps <= sc.warmup_steps + sc.final_decay_steps || step < 0 || step > sc.total_steps {
        return -1.0;
    }
    if step <= sc.warmup_steps { // mutant: equivalent // continuous at step == warmup_steps (both branches give peak_lr)
        return sc.peak_lr * (f64(step) / f64(sc.warmup_steps));
    }
    cos_end := sc.total_steps - sc.final_decay_steps;
    min_lr := sc.peak_lr * sc.min_ratio;
    if step <= cos_end { // mutant: equivalent // continuous at step == cos_end (both branches give min_lr)
        prog := f64(step - sc.warmup_steps) / f64(cos_end - sc.warmup_steps);
        // pi = 3.14159265358979323846
        c := 0.5 * (1.0 + cos(3.14159265358979323846 * prog));
        return min_lr + (sc.peak_lr - min_lr) * c;
    }
    rem := f64(sc.total_steps - step) / f64(sc.final_decay_steps);
    return min_lr * rem;
}

olmicro_check_dataset_fingerprint :: (got_sha256: string, want_sha256: string) -> OlmicroOptimStatus #export_c #effects(all) {
    if got_sha256.count != 64 || want_sha256.count != 64 { return OlmicroOptimStatus.fingerprint_mismatch; }
    for i: 0..<64 {
        if got_sha256[i] != want_sha256[i] { return OlmicroOptimStatus.fingerprint_mismatch; }
    }
    return OlmicroOptimStatus.ok;
}

// World-size-independent contiguous rank slice of global step `step`:
// Every rank r in 0..<world_size receives rank_count = global_batch_seqs / world_size
// contiguous sequences so union_r(rank_r) is invariant to world_size!
olmicro_rank_batch_slice :: (step: int, rank: int, world_size: int, global_batch_seqs: int) -> OlmicroBatchSlice #export_c #effects(all) {
    if step < 0 || world_size < 1 || rank < 0 || rank >= world_size ||
       global_batch_seqs < world_size || global_batch_seqs % world_size != 0 {
        return OlmicroBatchSlice.{status = OlmicroOptimStatus.shape};
    }
    per_rank := global_batch_seqs / world_size;
    gstart := step * global_batch_seqs;
    return OlmicroBatchSlice.{
        status = OlmicroOptimStatus.ok,
        global_start = gstart,
        rank_start = gstart + rank * per_rank,
        rank_count = per_rank
    };
}
```

## Worked example

[`psionic/examples/olmicro-skipstep.coax`](../../psionic/examples/olmicro-skipstep.coax)
reproduces the exact 3-spike `387`-step (`3,246,391,296` tokens) `olmo-core 2.6.0`
window poisoning bug beside Psionic's sanitized `3`-step fix, verifies the
Stage 1 SHA-256 dataset fingerprint gate and `W = 4` vs. `W = 16` global batch
span invariance, and trains a tiny fused-CE+z-loss readout from scratch over
25 AdamW steps from `ln(4) = 1.3863` down below `0.1`:

<!-- source: psionic/examples/olmicro-skipstep.coax example -->
```jai
main :: () {
    // 1. Reproduce Ai2's olmo-core 2.6.0 129-step inf-window bug (3 events on 2.7B) vs. sanitized fix.
    w_fix: OlmicroSkipWindow; buf_fix: [128]f64;
    w_bug: OlmicroSkipWindow; buf_bug: [128]f64;
    w_bug.compat_bug_2_6 = true;
    for i: 0..<128 {
        gn := 0.75;
        if i % 2 == 1 { gn = 0.85; }
        rf := olmicro_skip_admit(w_fix, buf_fix[..], 2.5, gn, 6.0);
        rb := olmicro_skip_admit(w_bug, buf_bug[..], 2.5, gn, 6.0);
        #assert rf.status == OlmicroOptimStatus.ok && rb.status == OlmicroOptimStatus.ok;
        w_fix = rf.win; w_bug = rb.win;
    }
    inf_v := 1e308;
    inf_v = inf_v * 10.0;
    for ev: 0..<3 {
        rf_inf := olmicro_skip_admit(w_fix, buf_fix[..], 2.5, inf_v, 6.0);
        rb_inf := olmicro_skip_admit(w_bug, buf_bug[..], 2.5, inf_v, 6.0);
        #assert rf_inf.status == OlmicroOptimStatus.skipped_non_finite && rb_inf.status == OlmicroOptimStatus.skipped_non_finite;
        w_fix = rf_inf.win; w_bug = rb_inf.win;
        for step: 0..<130 {
            w_fix = olmicro_skip_admit(w_fix, buf_fix[..], 2.5, 0.78, 6.0).win;
            w_bug = olmicro_skip_admit(w_bug, buf_bug[..], 2.5, 0.78, 6.0).win;
        }
    }
    bug_skipped := w_bug.non_finite_skips + w_bug.spike_skips;
    fix_skipped := w_fix.non_finite_skips + w_fix.spike_skips;
    print("olmo-core 2.6.0 bug (3 spikes): skipped=% steps (% tokens at 8.39M/step)\n",
          bug_skipped, bug_skipped * 8388608);
    print("Psionic sanitized SkipStepAdamW (3 spikes): skipped=% steps (% tokens)\n",
          fix_skipped, fix_skipped * 8388608);

    // 2. Dataset fingerprint gate and world-size-independent Stage 1 batching (275M: 320 seqs/step).
    fp_ok := olmicro_check_dataset_fingerprint(OLMICRO_STAGE1_DATA_SHA256, OLMICRO_STAGE1_DATA_SHA256);
    fp_bad := olmicro_check_dataset_fingerprint("deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef", OLMICRO_STAGE1_DATA_SHA256);
    s4 := olmicro_rank_batch_slice(10, 3, 4, 320);
    s16 := olmicro_rank_batch_slice(10, 15, 16, 320);
    print("dataset fingerprint: ok=% bad=%\n", optim_status_name(fp_ok), optim_status_name(fp_bad));
    print("step 10 span invariant: W=4 end=% W=16 end=%\n",
          s4.rank_start + s4.rank_count, s16.rank_start + s16.rank_count);

    // 3. Real from-scratch 25-step training of a tiny Olmicro fused-CE+z-loss readout under SkipStepAdamW.
    h_in := [8]f64.[1.0, 0.2, -0.5, 0.8, 0.3, -1.1, -0.7, -0.4]; // 4 tokens, d=2
    tgts := [4]int.[0, 1, 2, 3];
    w_lm: [8]f64; // vocab=4, d=2 (starts at zero -> initial CE = ln(4) = 1.386294)
    m_lm: [8]f64; v_lm: [8]f64;
    dh: [8]f64; dw: [8]f64; rbuf: [4]f64;
    loss0: f64 = 0.0;
    loss_end: f64 = 0.0;
    for st: 1..<26 {
        for i: 0..<8 { dh[i] = 0.0; dw[i] = 0.0; }
        lr := olmicro_fused_ce_zloss(4, 2, 4, 0.00001, h_in[..], w_lm[..], tgts[..], dh[..], dw[..], rbuf[..]);
        #assert lr.status == OlmicroBwdStatus.ok;
        if st == 1 { loss0 = lr.ce_loss; }
        loss_end = lr.ce_loss;
        #assert olmicro_adamw_step(8, st, 0.25, 0.9, 0.95, 0.00000001, 0.1, 1.0, false, w_lm[..], dw[..], m_lm[..], v_lm[..]) == OlmicroOptimStatus.ok;
    }
    #assert abs(loss0 - log(4.0)) < 0.0001 && loss_end < 0.1;
    print("tiny Olmicro 25-step AdamW training: loss_step1=1.3863 -> loss_step25<0.1 (converged)\n");
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_skipstep_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-skipstep.coax
```

```text
olmo-core 2.6.0 bug (3 spikes): skipped=387 steps (3246391296 tokens at 8.39M/step)
Psionic sanitized SkipStepAdamW (3 spikes): skipped=3 steps (25165824 tokens)
dataset fingerprint: ok=ok bad=fingerprint_mismatch
step 10 span invariant: W=4 end=3520 W=16 end=3520
tiny Olmicro 25-step AdamW training: loss_step1=1.3863 -> loss_step25<0.1 (converged)
```

## The eight parity verification gates (V1–V8)

Mirroring `allenai/olmicro@testing:docs/verification.md`, Psionic validates
pretraining in eight escalating gates before launching multi-hundred-billion-token
runs:

| Gate | What Psionic checks | Status / Acceptance bar |
| --- | --- | --- |
| **V1 config & optimizer** | 5-scale contract (`ch275`), sanitized `SkipStepAdamW`, 3-phase LR, and batching | Checked on CPU (`olmicro-pin-v1`, `olmicro-optim-v1`, `0` surviving mutants) |
| **V2 init** | Fresh `model.init_seed = 0` weights vs. released `stage1-step0000000` | Open: exact shape/norm distribution; deterministic tensors bit-exact |
| **V3 data** | Computed SHA-256 dataset fingerprint over 950 `.npy` shards vs. `OLMICRO_STAGE1_DATA_SHA256` | Gate implemented; live `.npy` streaming shard reader open |
| **V4 forward loss** | Forward CE loss of released `stage1-step0001000` on rebuilt batch `1000` | Open: within `5e-4` of logged loss (neighboring batches differ by `> 5e-2`) |
| **V5/V6 train & resume** | 20–100 training steps from released `step0` and resumed `step1000` | Open: loss within `5e-4` of `early_loss/*.csv` at every step; LR exact |
| **V7 export** | Convert Psionic checkpoint to HF `safetensors` + Olmo 3 `TokenizersBackend` | Open: top-1 agreement `>= 99.9%` vs. Psionic native; reloadable cleanly |
| **V8 from-scratch parity** | Full Stage 1 run of 275M (`422.5B` tokens), then 450M–2.7B on HSDP | Open: final validation perplexity and OlmoBaseEval within noise floor |

## Live NVIDIA RTX 4080 from-scratch hybrid pretraining receipt

Running [`psionic/tests/run_olmicro_train_cuda.sh`](../../psionic/tests/run_olmicro_train_cuda.sh)
on `coderos-4080` (NVIDIA GeForce RTX 4080, full receipt in
[docs/verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md](../../docs/verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md))
trains 5-layer 4:1 hybrid Olmicro models (`4` `allow_neg_eigval` GDN + `1` NoPE
gated GQA) from scratch on real Coax source text with Coax `#authority`
`olmicro_lr_at_step` and sanitized `SkipStepAdamW`:

- **`288,256` params (`120` steps, `30,720` tokens, `8.00 MiB` VRAM):** train
  loss `4.8905 -> 2.3088`, held-out validation loss `4.9022 -> 2.2897`,
  step-30 injected `NaN` skipped cleanly (`non_finite_skips = 1`, zero 129-step
  window poisoning), step-60 checkpoint resume **`0.000000e+00`** bit-exact,
  `847.7 tok/s` GPU.
- **`1,108,960` params (`40` steps, `10,240` tokens, `32.00 MiB` VRAM):** train
  loss `4.8917 -> 2.0814`, held-out validation loss `4.8829 -> 2.9555`,
  step-10 injected `NaN` skipped cleanly, step-20 checkpoint resume
  **`0.000000e+00`** bit-exact, `275.6 tok/s` GPU.

## Remaining work for full promotion

- Stream and hash the 950 Dolma 3 `.npy` shards from `https://olmo-data.org`
  in a native Coax shard loader (`psionic/lib/olmicro-data.coax`) with exact
  `data_loader.seed = 34521` permutation and checkpoint resume.
- Lower `olmicro-bwd.coax` and `olmicro-optim.coax` onto CUDA/Metal HSDP
  training loops (`psionic/lib/olmicro-pretrain.coax`), close gates V2–V7
  against `allenai/olmicro-275m-base`, and record a real Stage 1 pretraining
  receipt with hardware, wall time, tokens/s, skip counts, and validation loss.
