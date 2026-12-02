# 279. Midtraining, 64K long context and evaluation parity

> **Status: partly implemented.** This chapter ships the `#authority` Stage 2/3
> budgeting, documented 810M/1.4B drift gate, 64K best-fit document packer,
> Ulysses context-parallel NoPE attention verification, and 9-bundle evaluation
> / `state_bench_v2` parity-tracking contract in
> [`psionic/lib/olmicro-midtrain.coax`](../../psionic/lib/olmicro-midtrain.coax)
> (`olmicro-midtrain-v1`, verified to `226/228` killed / `0` surviving mutants
> on CPU binary64, with `2` marked equivalents), its worked example
> [`psionic/examples/olmicro-stages.coax`](../../psionic/examples/olmicro-stages.coax),
> and an independent Python oracle (`psionic/tests/olmicro_stages_oracle.py`),
> plus live NVIDIA RTX 4080 64K-context residency and long-context decode
> verification on real `allenai/olmicro-275m-base` (`1,456.00 MiB` total VRAM
> at `max_seq = 65,536`, `8.38 MiB` O(1) FP32 GDN state, `301.4 tok/s` over
> `4,096`-token prefill, finite decode at `pos = 65,535`).
> Executing live 100B-token Stage 2/3 GPU runs and full 9-bundle `olmo-eval`
> suites on released Olmicro weights remain open work.

Stage 1 pretraining ([chapter 278](ch278-pretrain-olmicro-from-scratch-to-parity.md))
builds a broad 8K base model. Olmicro's sharp token efficiency—matching
SmolLM3 3B on OlmoBaseEval with less than half the tokens—and its 64K–128K
long-context capability come from two subsequent 100B-token stages that each
load **weights only** from the previous stage's final checkpoint and start at
step `0` with a fresh optimizer (`1,000`-step linear warmup, linear decay to
`0`).

## Stage 2: 61-source midtraining (100B tokens, 8K sequences)

Stage 2 shifts the data distribution heavily toward reasoning, math, code,
and high-signal instruction/QA using `OLMo-midtraining-mix-0925-ingredient2-100B`
(61 sources across 12,252 files):

- **Math (~20.0%):** `dolminos2math` (`18.27%`), `megamatt` (`1.73%`), plus
  `math_meta` (`0.38%`).
- **Code (~20.5%):** `code_fim` (`10.0%`), `swallowcode` (`10.0%`), plus
  `code_meta` (`0.46%`).
- **QA & instruction (~24.0%):** `reddit` (`5.9%`), `flan` (`5.0%`),
  `nemotron-synth-qa` (`5.0%`), `sponge` (`5.0%`), `rcqa` (`3.0%`),
  `instruction-new-format` (`1.1%`).
- **Reasoning traces (~6.7%):** `r1_reasoning` (`1.875%`), `qwq_reasoning`
  (`1.875%`), `openthoughts2` (`1.254%`), `llamanemotron_reasoning` (`1.25%`),
  `gemini_reasoning` (`0.246%`), `verifiable_41` and `verifiable_o4`.
- **Curated PDFs and web (~28.8%):** Domain-filtered quality PDFs and
  `all-dressed-snazzy2` web splits.

**Honest provenance boundary:** For 275M, 450M, and 2.7B, the public
12,252-file mixture matches Ai2's released fingerprints bit-for-bit. For
810M and 1.4B, Ai2's original cluster copy lacked 55 of 128 files in one
source directory (`12,197` files, a `0.18%` token difference). Resuming Ai2's
released 810M/1.4B Stage 2 checkpoints on the public files therefore requires
an explicit `allow_documented_drift = true` override rather than silently
bypassing file-count verification.

## Types, Stage 2/3 budgeting, and 64K best-fit packing

Stage 3 extends sequence length 8x from `8,192` to `65,536` tokens without
changing a single positional-encoding parameter (because Olmicro is NoPE
everywhere), using best-fit packing with an intra-document causal mask that
prevents cross-document attention leakage.

<!-- source: psionic/lib/olmicro-midtrain.coax types -->
```jai
OlmicroMidStatus :: enum u8 {
    ok;
    shape;
    capacity;
    stage2_drift_refused;
    cp_eval_refused;
    narrow_ssm_state_refused;
    extrapolation_undeclared;
    parity_failed;
}

OlmicroStageBudget :: struct {
    status: OlmicroMidStatus;
    steps: int;
    exact_tokens: int;
}

OlmicroPackResult :: struct {
    status: OlmicroMidStatus;
    bins_used: int;
    total_doc_tokens: int;
    efficiency: f64;
}
```

<!-- source: psionic/lib/olmicro-midtrain.coax stages_pack -->
```jai
// Exact ceil-rounded Stage 2 / Stage 3 step and token budget.
olmicro_stage_budget :: (target_tokens: int, global_batch_tokens: int) -> OlmicroStageBudget #export_c #effects(all) {
    if target_tokens < 1 || global_batch_tokens < 1 {
        return OlmicroStageBudget.{status = OlmicroMidStatus.shape};
    }
    steps := (target_tokens + global_batch_tokens - 1) / global_batch_tokens;
    return OlmicroStageBudget.{
        status = OlmicroMidStatus.ok,
        steps = steps,
        exact_tokens = steps * global_batch_tokens
    };
}

// Admit Stage 2 file count against Ai2's documented 810M/1.4B 55-file cluster drift.
olmicro_stage2_check_files :: (size: OlmicroSize, file_count: int, allow_documented_drift: bool) -> OlmicroMidStatus #export_c #effects(all) {
    is_drift_size := size == OlmicroSize.m810 || size == OlmicroSize.b1_4;
    if is_drift_size {
        if file_count == OLMICRO_STAGE2_DRIFT_FILES { return OlmicroMidStatus.ok; }
        if file_count == OLMICRO_STAGE2_PUBLIC_FILES && allow_documented_drift { return OlmicroMidStatus.ok; }
        return OlmicroMidStatus.stage2_drift_refused;
    }
    if file_count == OLMICRO_STAGE2_PUBLIC_FILES { return OlmicroMidStatus.ok; }
    return OlmicroMidStatus.stage2_drift_refused;
}

// Best-fit decreasing/online document packing into seq_len bins with zero cross-doc leakage.
olmicro_bestfit_pack :: (
    n_docs: int,
    seq_len: int,
    max_bins: int,
    doc_lens: []int,
    bin_of: []int,
    bin_used: []int
) -> OlmicroPackResult #export_c #effects(all) {
    if n_docs < 1 || seq_len < 1 || max_bins < 1 {
        return OlmicroPackResult.{status = OlmicroMidStatus.shape};
    }
    if doc_lens.count < n_docs || bin_of.count < n_docs || bin_used.count < max_bins {
        return OlmicroPackResult.{status = OlmicroMidStatus.capacity};
    }
    for b: 0..<max_bins { bin_used[b] = 0; }
    bins := 1;
    total_toks := 0;
    for d: 0..<n_docs {
        dl := doc_lens[d];
        if dl < 1 || dl > seq_len { return OlmicroPackResult.{status = OlmicroMidStatus.shape}; }
        best_b := -1;
        best_rem := seq_len + 1; // mutant: equivalent // any rem <= seq_len < seq_len + 1 < seq_len + 2
        for b: 0..<bins {
            rem := seq_len - bin_used[b];
            if rem >= dl && rem < best_rem {
                best_rem = rem;
                best_b = b;
            }
        }
        if best_b < 0 {
            if bins >= max_bins { return OlmicroPackResult.{status = OlmicroMidStatus.capacity}; }
            best_b = bins;
            bins += 1;
        }
        bin_of[d] = best_b;
        bin_used[best_b] += dl;
        total_toks += dl;
    }
    eff := f64(total_toks) / f64(bins * seq_len);
    return OlmicroPackResult.{
        status = OlmicroMidStatus.ok,
        bins_used = bins,
        total_doc_tokens = total_toks,
        efficiency = eff
    };
}

// Intra-document causal attention mask for packed Stage 3 sequences.
olmicro_doc_causal_allowed :: (pos_q: int, pos_k: int, doc_ids: []int) -> bool #export_c #effects(all) {
    if pos_q < 0 || pos_k < 0 || pos_q >= doc_ids.count || pos_k > pos_q { return false; }
    return doc_ids[pos_q] == doc_ids[pos_k];
}
```

## Ulysses context parallelism and nine-bundle evaluation guards

For 1.4B and 2.7B at 64K tokens, Ulysses context parallelism (`cp_degree = 4`)
shards attention heads across ranks over the full gathered sequence, and
mirroring `recipes.py`, refuses full-logit in-loop evaluation whenever
`cp_degree > 1`. Meanwhile, the evaluation verdict gate enforces three hard
contracts from [chapters 239–241](ch241-gates-that-can-say-unverifiable.md):
mandatory FP32 SSM recurrent state (`ssm_state_bits >= 32`), explicit
disclosure whenever `eval_len > train_max_pos` (such as 128K evaluation on a
64K Stage 3 checkpoint), and comparison against the task-bootstrap noise floor.
Finally, `olmicro_state_bench_parity` directly demonstrates why
`allow_neg_eigval` (`beta = 2 * sigmoid`, reaching `beta = 2.0`) enables exact
long-horizon state tracking on `state_bench_v2` (`1 - beta = -1` flips sign on
every `1`-bit), whereas standard `beta <= 1.0` collapses to `0.0`:

<!-- source: psionic/lib/olmicro-midtrain.coax ulysses_eval -->
```jai
// Admit Ulysses context-parallel training config; refuse full-logit in-loop eval when cp_degree > 1.
olmicro_cp_config_admit :: (
    seq_len: int,
    n_heads: int,
    kv_heads: int,
    cp_degree: int,
    in_loop_full_logit_eval: bool
) -> OlmicroMidStatus #export_c #effects(all) {
    if seq_len < 1 || n_heads < 1 || kv_heads < 1 || cp_degree < 1 ||
       n_heads % kv_heads != 0 || seq_len % cp_degree != 0 ||
       n_heads % cp_degree != 0 || kv_heads % cp_degree != 0 {
        return OlmicroMidStatus.shape;
    }
    if cp_degree > 1 && in_loop_full_logit_eval {
        return OlmicroMidStatus.cp_eval_refused;
    }
    return OlmicroMidStatus.ok;
}

// Ulysses context-parallel NoPE GQA attention: each CP rank r owns a disjoint head shard
// over the full gathered sequence, reproducing single-rank attention bit-for-bit.
olmicro_ulysses_nope_attn :: (
    seq_len: int,
    n_heads: int,
    kv_heads: int,
    dk: int,
    cp_degree: int,
    q: []f64,
    k: []f64,
    v: []f64,
    out: []f64
) -> OlmicroMidStatus #export_c #effects(all) {
    if dk < 1 || olmicro_cp_config_admit(seq_len, n_heads, kv_heads, cp_degree, false) != OlmicroMidStatus.ok {
        return OlmicroMidStatus.shape;
    }
    q_need := seq_len * n_heads * dk;
    kv_need := seq_len * kv_heads * dk;
    if q.count < q_need || k.count < kv_need || v.count < kv_need || out.count < q_need {
        return OlmicroMidStatus.capacity;
    }
    h_per_rank := n_heads / cp_degree;
    group := n_heads / kv_heads;
    scale := 1.0 / sqrt(f64(dk));
    for r: 0..<cp_degree {
        h_start := r * h_per_rank;
        for lh: 0..<h_per_rank {
            h := h_start + lh;
            kvh := h / group;
            for t: 0..<seq_len {
                q_off := (t * n_heads + h) * dk;
                max_s: f64 = -1e300;
                for s: 0..<(t + 1) {
                    k_off := (s * kv_heads + kvh) * dk;
                    dot: f64 = 0.0;
                    for d: 0..<dk { dot += q[q_off + d] * k[k_off + d]; }
                    sc := dot * scale;
                    if sc > max_s { max_s = sc; } // mutant: equivalent // equal score keeps identical max_s
                }
                sum_w: f64 = 0.0;
                for d: 0..<dk { out[q_off + d] = 0.0; }
                for s: 0..<(t + 1) {
                    k_off := (s * kv_heads + kvh) * dk;
                    dot: f64 = 0.0;
                    for d: 0..<dk { dot += q[q_off + d] * k[k_off + d]; }
                    w := exp(dot * scale - max_s);
                    sum_w += w;
                    for d: 0..<dk { out[q_off + d] += w * v[k_off + d]; }
                }
                for d: 0..<dk { out[q_off + d] /= sum_w; }
            }
        }
    }
    return OlmicroMidStatus.ok;
}

// 9-bundle evaluation parity verdict gate enforcing FP32 SSM state, extrapolation disclosure, and noise floor.
olmicro_eval_verdict :: (
    candidate: f64,
    reference: f64,
    noise_floor: f64,
    eval_len: int,
    train_max_pos: int,
    declared_extrapolation: bool,
    ssm_state_bits: int
) -> OlmicroMidStatus #export_c #effects(all) {
    if !olmicro_f64_finite(candidate) || !olmicro_f64_finite(reference) ||
       !olmicro_f64_finite(noise_floor) || noise_floor <= 0.0 ||
       eval_len < 1 || train_max_pos < 1 {
        return OlmicroMidStatus.shape;
    }
    if ssm_state_bits < 32 { return OlmicroMidStatus.narrow_ssm_state_refused; }
    if eval_len > train_max_pos && !declared_extrapolation {
        return OlmicroMidStatus.extrapolation_undeclared;
    }
    if abs(candidate - reference) <= noise_floor { return OlmicroMidStatus.ok; }
    return OlmicroMidStatus.parity_failed;
}

// State-tracking parity probe (state_bench_v2 mechanism):
// With allow_neg_eigval (beta = 2.0), state update S_t = (1 - beta * bit) * S_{t-1}
// flips sign cleanly on every 1-bit (+1 <-> -1); without it (beta = 1.0), S collapses to 0.
olmicro_state_bench_parity :: (bits: []int, beta: f64) -> f64 #export_c #effects(all) {
    if !olmicro_f64_finite(beta) || beta <= 0.0 || beta > 2.0 { return 0.0; }
    s: f64 = 1.0;
    for i: 0..<bits.count {
        if bits[i] != 0 {
            s = (1.0 - beta) * s;
        }
    }
    return s;
}
```

## Worked example

[`psionic/examples/olmicro-stages.coax`](../../psionic/examples/olmicro-stages.coax)
computes the exact Stage 2 (`38,147` steps) and Stage 3 (`47,684` steps)
budgets, verifies the 810M Stage 2 drift refusal and override, runs 64K
best-fit packing and bit-exact Ulysses CP=2 vs. CP=1 NoPE attention, and
checks the FP32 SSM, 128K extrapolation, and `state_bench_v2` parity gates:

<!-- source: psionic/examples/olmicro-stages.coax example -->
```jai
main :: () {
    // 1. Exact Stage 2 (275M) and Stage 3 (64K) batch-rounded budgets.
    b2 := olmicro_stage_budget(100000000000, 2621440);
    b3 := olmicro_stage_budget(100000000000, 2097152);
    print("stage2 275M: steps=% exact_tokens=%\n", b2.steps, b2.exact_tokens);
    print("stage3 64K: steps=% exact_tokens=%\n", b3.steps, b3.exact_tokens);

    // 2. Documented 810M/1.4B 55-file Stage 2 drift gate.
    d_ref := olmicro_stage2_check_files(OlmicroSize.m810, 12252, false);
    d_ok := olmicro_stage2_check_files(OlmicroSize.m810, 12252, true);
    print("stage2 810M public 12252 files: default=% override=%\n",
          mid_status_name(d_ref), mid_status_name(d_ok));

    // 3. Best-fit 64K document packing and Ulysses CP=2 bit-exact NoPE attention parity.
    docs := [4]int.[24576, 49152, 16384, 40960];
    bin_of: [4]int; bin_used: [4]int;
    pk := olmicro_bestfit_pack(4, 65536, 4, docs[..], bin_of[..], bin_used[..]);
    #assert pk.status == OlmicroMidStatus.ok && pk.bins_used == 2 && pk.total_doc_tokens == 131072;
    cp_bad := olmicro_cp_config_admit(65536, 16, 4, 4, true);
    q: [48]f64; k: [24]f64; v: [24]f64; out1: [48]f64; out2: [48]f64;
    for i: 0..<48 { q[i] = f64((i * 7) % 13 - 6) * 0.15; }
    for i: 0..<24 { k[i] = f64((i * 5) % 11 - 5) * 0.15; v[i] = f64((i * 11) % 17 - 8) * 0.12; }
    #assert olmicro_ulysses_nope_attn(4, 4, 2, 3, 1, q[..], k[..], v[..], out1[..]) == OlmicroMidStatus.ok;
    #assert olmicro_ulysses_nope_attn(4, 4, 2, 3, 2, q[..], k[..], v[..], out2[..]) == OlmicroMidStatus.ok;
    max_diff: f64 = 0.0;
    for i: 0..<48 {
        d := abs(out1[i] - out2[i]);
        if d > max_diff { max_diff = d; }
    }
    #assert max_diff == 0.0;
    print("stage3 pack: bins=% tokens=% cp_inloop_eval=% ulysses_diff=0\n",
          pk.bins_used, pk.total_doc_tokens, mid_status_name(cp_bad));

    // 4. 9-bundle eval guards (FP32 SSM + 128K extrapolation) & state_bench_v2 parity probe.
    v_narrow := olmicro_eval_verdict(56.5, 56.5, 0.3, 65536, 65536, false, 16);
    v_extrap := olmicro_eval_verdict(56.5, 56.5, 0.3, 131072, 65536, false, 32);
    v_pass := olmicro_eval_verdict(56.3, 56.5, 0.3, 131072, 65536, true, 32);
    bits := [7]int.[1, 0, 1, 0, 1, 0, 0]; // 3 ones (odd parity)
    p_neg := olmicro_state_bench_parity(bits[..], 2.0);
    p_std := olmicro_state_bench_parity(bits[..], 1.0);
    #assert p_neg == -1.0 && p_std == 0.0;
    print("eval gates: bf16_ssm=% undeclared_128k=% declared_128k=% parity_beta2=-1 parity_beta1=0\n",
          mid_status_name(v_narrow), mid_status_name(v_extrap), mid_status_name(v_pass));
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_stages_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-stages.coax
```

```text
stage2 275M: steps=38147 exact_tokens=100000071680
stage3 64K: steps=47684 exact_tokens=100000595968
stage2 810M public 12252 files: default=stage2_drift_refused override=ok
stage3 pack: bins=2 tokens=131072 cp_inloop_eval=cp_eval_refused ulysses_diff=0
eval gates: bf16_ssm=narrow_ssm_state_refused undeclared_128k=extrapolation_undeclared declared_128k=ok parity_beta2=-1 parity_beta1=0
```

## Remaining work for full promotion

- Connect `olmicro-midtrain.coax` to a live `.npy` 61-source Stage 2 mixture
  loader and `OLMo-longmino-mix-0925` Stage 3 streaming packer.
- Execute real multi-GPU Ulysses CP (`cp_degree = 4`) Stage 3 runs and full
  9-bundle `olmo-eval` parity runs (`qa_likelihood`, `qa_generation`, `math`,
  `code`, `code_fim`, `ruler`, `helmet`, `helmet_cite`, `state_bench_v2`) on
  `allenai/olmicro-275m-base@main` and `2.7b-base@main`, recording full
  bootstrap receipts.
