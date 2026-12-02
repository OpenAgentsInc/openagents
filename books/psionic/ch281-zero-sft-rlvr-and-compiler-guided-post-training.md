# 281. Zero-SFT RLVR and compiler-guided post-training

> **Status: partly implemented.** This chapter ships the `#authority` GRPO
> group-relative advantage normalizer (with zero-variance group skipping),
> FD-verified clipped surrogate + Schulman `k3` KL objective and gradient,
> FP32 rollout-vs-train logprob drift guard, three-way verifier admission
> (chapter 242), and anti-contamination exposure ledger (chapter 247) in
> [`psionic/lib/olmicro-rlvr.coax`](../../psionic/lib/olmicro-rlvr.coax)
> (`olmicro-rlvr-v1`, verified to `115/117` killed / `0` surviving mutants on
> CPU binary64, with `2` marked equivalents), its worked example
> [`psionic/examples/olmicro-rlvr.coax`](../../psionic/examples/olmicro-rlvr.coax)
> (including a real 20-step zero-SFT GRPO policy-improvement loop), and an
> independent Python oracle (`psionic/tests/olmicro_rlvr_oracle.py`), and a
> live 300-step NVIDIA RTX 4080 zero-SFT GRPO RLVR run
> ([`psionic/platform/olmicro-train-cuda.c`](../../psionic/platform/olmicro-train-cuda.c))
> lifting unseen held-out in-context KV recall `56.2% -> 77.1%` (peak `81.2%`)
> with `2.374e-07` FP32 rollout drift and `0.2688` Schulman `k3` KL. Running
> live 400-step GPU RLVR on `allenai/olmicro-275m-base` through `2.7b-base`
> against MATH-500, AIME 2026, and sandboxed `coax` compiler environments
> remains open work.

One of Ai2's most actionable findings on Olmicro is that **small hybrid base
models respond strongly to pure reinforcement learning without supervised
fine-tuning**. Across all five Olmicro sizes, Ai2 reports that just **400
steps of RL without SFT** doubled MATH-500 accuracy (275M: ~`3.1% -> 9.3%`,
450M: ~`9.1% -> 16.8%`, 810M: ~`10.5% -> 23.2%`, 1.4B: ~`23.5% -> 45.5%`,
2.7B: `37.4% -> 77.3%`) and lifted Olmicro 2.7B on held-out **AIME 2026**
from `1.5%` to `14.5%`.

Because Olmicro ships base models only (no chat template, no SFT, no tool
training), RLVR in Psionic serves two goals at once:
1. **Parity check:** Reproduce Ai2's 400-step zero-SFT math RL curve on
   275M through 2.7B in Psionic using [chapter 139](ch139-learn-from-rollouts.md)'s
   group-relative on-policy trainer and [chapter 242](ch242-environments-with-checkers.md)'s
   deterministic verifier environments.
2. **OpenAgents capability leap:** Train small, Apache-2.0, 64K-context
   Olmicro models directly against **verifiable engineering checkers**—`coax
   check`, `coax test`, `coax mutate`, `gBench` harnesses, and structured
   JSON/tool-schema validators—comparing pure zero-SFT RLVR against minimal
   cold-start SFT ([chapter 136](ch136-supervised-conversations-and-tools.md))
   followed by RLVR.

## Types and GRPO objective

Each RLVR step samples `G` complete trajectories per prompt with mandatory
FP32 GDN recurrent state, grades them with a deterministic binary checker,
drops degenerate zero-variance groups (all-pass or all-fail) cleanly, and
computes the clipped GRPO/PPO surrogate regularized by the non-negative
Schulman `k3` KL divergence `exp(logp_ref - logp_new) - (logp_ref - logp_new) - 1`.

<!-- source: psionic/lib/olmicro-rlvr.coax types -->
```jai
OlmicroRlvrStatus :: enum u8 {
    ok;
    shape;
    capacity;
    zero_variance_skipped;
    checker_admission_failed;
    eval_leakage;
    logprob_drift_refused;
}

OlmicroGrpoStep :: struct {
    status: OlmicroRlvrStatus;
    mean_reward: f64;
    std_reward: f64;
    loss: f64;
}

OlmicroExposureEntry :: struct {
    digest_lo: int;
    digest_hi: int;
    is_held_out: bool;
}
```

<!-- source: psionic/lib/olmicro-rlvr.coax grpo -->
```jai
// Compute group-relative advantages A_i = (r_i - mean) / sqrt(var + eps);
// drop degenerate zero-variance groups (all-fail or all-pass) cleanly.
olmicro_grpo_advantages :: (
    g: int,
    eps: f64,
    rewards: []f64,
    adv_out: []f64
) -> OlmicroGrpoStep #export_c #effects(all) {
    if g < 2 || !olmicro_f64_finite(eps) || eps < 0.0 {
        return OlmicroGrpoStep.{status = OlmicroRlvrStatus.shape};
    }
    if rewards.count < g || adv_out.count < g {
        return OlmicroGrpoStep.{status = OlmicroRlvrStatus.capacity};
    }
    if !olmicro_f64_prefix_finite(rewards, g) {
        return OlmicroGrpoStep.{status = OlmicroRlvrStatus.shape};
    }
    sum_r: f64 = 0.0;
    for i: 0..<g { sum_r += rewards[i]; }
    mean_r := sum_r / f64(g);
    var_sum: f64 = 0.0;
    for i: 0..<g {
        d := rewards[i] - mean_r;
        var_sum += d * d;
    }
    var_r := var_sum / f64(g);
    if var_r == 0.0 {
        for i: 0..<g { adv_out[i] = 0.0; }
        return OlmicroGrpoStep.{
            status = OlmicroRlvrStatus.zero_variance_skipped,
            mean_reward = mean_r,
            std_reward = 0.0,
            loss = 0.0
        };
    }
    std_r := sqrt(var_r + eps);
    for i: 0..<g { adv_out[i] = (rewards[i] - mean_r) / std_r; }
    return OlmicroGrpoStep.{
        status = OlmicroRlvrStatus.ok,
        mean_reward = mean_r,
        std_reward = std_r,
        loss = 0.0
    };
}

// Clipped GRPO/PPO surrogate + non-negative Schulman k3 KL penalty and exact d(loss)/d(logp_new).
olmicro_grpo_loss_and_grad :: (
    g: int,
    clip_eps: f64,
    beta_kl: f64,
    logp_new: []f64,
    logp_old: []f64,
    logp_ref: []f64,
    adv: []f64,
    d_logp_new: []f64
) -> OlmicroGrpoStep #export_c #effects(all) {
    if g < 1 || !olmicro_f64_finite(clip_eps) || clip_eps <= 0.0 || clip_eps >= 1.0 ||
       !olmicro_f64_finite(beta_kl) || beta_kl < 0.0 {
        return OlmicroGrpoStep.{status = OlmicroRlvrStatus.shape};
    }
    if logp_new.count < g || logp_old.count < g || logp_ref.count < g || adv.count < g || d_logp_new.count < g {
        return OlmicroGrpoStep.{status = OlmicroRlvrStatus.capacity};
    }
    if !olmicro_f64_prefix_finite(logp_new, g) || !olmicro_f64_prefix_finite(logp_old, g) ||
       !olmicro_f64_prefix_finite(logp_ref, g) || !olmicro_f64_prefix_finite(adv, g) {
        return OlmicroGrpoStep.{status = OlmicroRlvrStatus.shape};
    }
    lo := 1.0 - clip_eps;
    hi := 1.0 + clip_eps;
    inv_g := 1.0 / f64(g);
    total: f64 = 0.0;
    for i: 0..<g {
        rho := exp(logp_new[i] - logp_old[i]);
        rho_c := rho;
        if rho_c < lo { rho_c = lo; } // mutant: equivalent // continuous at rho == lo
        if rho_c > hi { rho_c = hi; } // mutant: equivalent // continuous at rho == hi
        s1 := rho * adv[i];
        s2 := rho_c * adv[i];
        surr := s1;
        d_surr := rho * adv[i];
        if s2 < s1 {
            surr = s2;
            d_surr = 0.0;
        }
        diff_ref := logp_ref[i] - logp_new[i];
        r_kl := exp(diff_ref);
        kl := r_kl - diff_ref - 1.0;
        total += -(surr - beta_kl * kl) * inv_g;
        d_logp_new[i] = (-d_surr + beta_kl * (1.0 - r_kl)) * inv_g;
    }
    return OlmicroGrpoStep.{status = OlmicroRlvrStatus.ok, loss = total};
}
```

## Rollout drift, three-way checker, and exposure guards

Three `#authority` gates prevent silent RLVR failure modes:
1. **FP32 rollout-vs-train logprob parity:** Refuses BF16 GDN rollout states
   (`ssm_state_bits < 32`) or off-policy drift exceeding `max_drift`.
2. **Three-way verifier admission (`ch242`):** Refuses any checker that awards
   non-zero credit to empty output or a near-miss hack, or fails the reference.
3. **Anti-contamination exposure ledger (`ch247`):** Refuses any training
   problem digest that collides with a locked held-out benchmark (such as
   `MATH-500` or `AIME 2026`).

<!-- source: psionic/lib/olmicro-rlvr.coax guards -->
```jai
// Enforce mandatory FP32 GDN rollout state and bounded rollout-vs-train logprob drift.
olmicro_check_rollout_drift :: (
    n: int,
    max_drift: f64,
    ssm_state_bits: int,
    logp_rollout: []f64,
    logp_train: []f64
) -> OlmicroRlvrStatus #export_c #effects(all) {
    if n < 1 || !olmicro_f64_finite(max_drift) || max_drift <= 0.0 {
        return OlmicroRlvrStatus.shape;
    }
    if logp_rollout.count < n || logp_train.count < n {
        return OlmicroRlvrStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(logp_rollout, n) || !olmicro_f64_prefix_finite(logp_train, n) {
        return OlmicroRlvrStatus.shape;
    }
    if ssm_state_bits < 32 { return OlmicroRlvrStatus.logprob_drift_refused; }
    for i: 0..<n {
        if abs(logp_rollout[i] - logp_train[i]) > max_drift {
            return OlmicroRlvrStatus.logprob_drift_refused;
        }
    }
    return OlmicroRlvrStatus.ok;
}

// Chapter 242 three-way checker admission: empty must fail (0), reference must pass (1), near-miss must fail (0).
olmicro_admit_checker :: (score_empty: f64, score_reference: f64, score_near_miss: f64) -> OlmicroRlvrStatus #export_c #effects(all) {
    if score_empty == 0.0 && score_reference == 1.0 && score_near_miss == 0.0 {
        return OlmicroRlvrStatus.ok;
    }
    return OlmicroRlvrStatus.checker_admission_failed;
}

// Chapter 247 anti-contamination exposure ledger: refuse any candidate matching a held-out digest.
olmicro_exposure_admit :: (candidate_lo: int, candidate_hi: int, ledger: []OlmicroExposureEntry) -> OlmicroRlvrStatus #export_c #effects(all) {
    for i: 0..<ledger.count {
        e := ledger[i];
        if e.is_held_out && e.digest_lo == candidate_lo && e.digest_hi == candidate_hi {
            return OlmicroRlvrStatus.eval_leakage;
        }
    }
    return OlmicroRlvrStatus.ok;
}
```

## Worked example

[`psionic/examples/olmicro-rlvr.coax`](../../psionic/examples/olmicro-rlvr.coax) computes
the hand-worked 4-rollout group advantages and degenerate skip, exercises the
near-miss checker, held-out AIME exposure, and BF16 SSM drift refusals, and
executes a real 20-step zero-SFT GRPO policy-improvement loop raising expected
verifiable reward from `0.50` to `> 0.90` without supervised demonstrations:

<!-- source: psionic/examples/olmicro-rlvr.coax example -->
```jai
main :: () {
    // 1. Hand-worked 4-rollout group advantages and degenerate zero-variance skip.
    r4 := [4]f64.[1.0, 0.0, 1.0, 0.0];
    a4: [4]f64;
    st := olmicro_grpo_advantages(4, 0.0, r4[..], a4[..]);
    #assert st.status == OlmicroRlvrStatus.ok && abs(a4[0] - 1.0) < 0.000001 && abs(a4[1] + 1.0) < 0.000001;
    r_deg := [4]f64.[0.0, 0.0, 0.0, 0.0];
    a_deg: [4]f64;
    st_deg := olmicro_grpo_advantages(4, 0.0, r_deg[..], a_deg[..]);
    print("grpo group: mixed=% (A=[+1,-1,+1,-1]) all_zero=%\n",
          rlvr_status_name(st.status), rlvr_status_name(st_deg.status));

    // 2. Three-way verifier admission (Ch 242) and held-out exposure ledger (Ch 247).
    chk_ok := olmicro_admit_checker(0.0, 1.0, 0.0);
    chk_hack := olmicro_admit_checker(0.0, 1.0, 0.5); // near-miss reward hack rejected
    led := [2]OlmicroExposureEntry.[
        OlmicroExposureEntry.{digest_lo = 101, digest_hi = 202, is_held_out = false},
        OlmicroExposureEntry.{digest_lo = 500, digest_hi = 2026, is_held_out = true}
    ];
    exp_tr := olmicro_exposure_admit(101, 202, led[..]);
    exp_ho := olmicro_exposure_admit(500, 2026, led[..]);
    print("guards: checker_ok=% near_miss=% train=% aime_held_out=%\n",
          rlvr_status_name(chk_ok), rlvr_status_name(chk_hack),
          rlvr_status_name(exp_tr), rlvr_status_name(exp_ho));

    // 3. Rollout-vs-train logprob drift guard under FP32 vs. forbidden BF16 SSM state.
    lpr := [2]f64.[-1.0, -2.0];
    lpt := [2]f64.[-1.0002, -2.0003];
    dr_fp32 := olmicro_check_rollout_drift(2, 0.001, 32, lpr[..], lpt[..]);
    dr_bf16 := olmicro_check_rollout_drift(2, 0.001, 16, lpr[..], lpt[..]);
    print("rollout drift: fp32=% bf16_ssm=%\n",
          rlvr_status_name(dr_fp32), rlvr_status_name(dr_bf16));

    // 4. Real 20-step zero-SFT GRPO policy-improvement loop (4 actions, verifier r=[1,0,1,0]).
    logits: [4]f64; // starts uniform -> initial E[r] = 0.50
    lp_ref := [4]f64.[-log(4.0), -log(4.0), -log(4.0), -log(4.0)];
    lp_new: [4]f64; lp_old: [4]f64; d_lp: [4]f64; probs: [4]f64;
    er0: f64 = 0.0;
    er_end: f64 = 0.0;
    for step: 0..<20 {
        // Softmax & log-softmax.
        m := logits[0];
        for i: 1..<4 { if logits[i] > m { m = logits[i]; } }
        s_exp: f64 = 0.0;
        for i: 0..<4 { probs[i] = exp(logits[i] - m); s_exp += probs[i]; }
        lse := m + log(s_exp);
        er: f64 = 0.0;
        for i: 0..<4 {
            probs[i] /= s_exp;
            lp_new[i] = logits[i] - lse;
            lp_old[i] = lp_new[i]; // on-policy step
            er += probs[i] * r4[i];
        }
        if step == 0 { er0 = er; }
        er_end = er;
        #assert olmicro_grpo_loss_and_grad(4, 0.2, 0.02, lp_new[..], lp_old[..], lp_ref[..], a4[..], d_lp[..]).status == OlmicroRlvrStatus.ok;
        // Chain rule through log-softmax: dL/d(logit_j) = d_lp[j] - probs[j] * sum_k d_lp[k].
        sum_dlp: f64 = 0.0;
        for i: 0..<4 { sum_dlp += d_lp[i]; }
        for i: 0..<4 { logits[i] -= 0.8 * (d_lp[i] - probs[i] * sum_dlp); }
    }
    #assert abs(er0 - 0.5) < 0.000001 && er_end > 0.90;
    print("zero-SFT 20-step GRPO: E[reward] 0.50 -> >0.90 (improved without SFT)\n");
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_rlvr_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-rlvr.coax
```

```text
grpo group: mixed=ok (A=[+1,-1,+1,-1]) all_zero=zero_variance_skipped
guards: checker_ok=ok near_miss=checker_admission_failed train=ok aime_held_out=eval_leakage
rollout drift: fp32=ok bf16_ssm=logprob_drift_refused
zero-SFT 20-step GRPO: E[reward] 0.50 -> >0.90 (improved without SFT)
```

## Live NVIDIA RTX 4080 zero-SFT GRPO RLVR receipt

Running `psionic/tests/run_olmicro_train_cuda.sh rlvr 300` on `coderos-4080`
(NVIDIA RTX 4080) trains a `288,256`-parameter 5-layer hybrid Olmicro from a
format-only random-bit prior (zero task SFT) using on-policy `G = 4` GRPO
rollouts, zero-variance group skipping, and Schulman `k3` KL (`beta = 0.05`)
for `300` steps (`169` applied updates, `27.62 s` wall): train accuracy rises
`48.4% -> 74.5%`, strictly unseen held-out KV associative recall rises
**`56.2% -> 77.1%`** (peaking at `81.2%`), FP32 rollout-vs-trainer logprob
drift stays **`2.374e-07`**, and `k3` KL stays **`0.2688`**
([receipt](../../docs/verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md)).

## Remaining work for full promotion

- Wire `olmicro-rlvr.coax` into a live GPU rollout engine with prefix-forked
  FP32 GDN states and sandboxed math + `coax check/test/mutate` verifier
  adapters (`psionic/lib/olmicro-checkers.coax`).
- Reproduce Ai2's 400-step zero-SFT MATH-500 doubling on `olmicro-275m-base`
  through `2.7b-base` (and held-out AIME 2026) and train a Coax compiler-guided
  specialist verified above chapter 240's noise floor.
