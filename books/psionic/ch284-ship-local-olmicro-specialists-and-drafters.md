# 284. Ship local Olmicro specialists, FIM and speculative drafters

> **Status: partly implemented.** This chapter ships the `#authority`
> speculative wall-clock breakeven gate (chapter 76), exact greedy verification
> with bit-exact FP32 GDN recurrent-state rollback, lossless rejection-sampling
> residual distribution `(p - q)_+ / Z` (chapter 75), 64K FIM sentinel-token
> boundary check, and Quarantine-gated Desktop/Pylon shipping manifest in
> [`psionic/lib/olmicro-ship.coax`](../../psionic/lib/olmicro-ship.coax)
> (`olmicro-ship-v1`, verified to `116/117` killed / `0` surviving mutants on
> CPU binary64, with `1` marked equivalent), its worked example
> [`psionic/examples/olmicro-ship.coax`](../../psionic/examples/olmicro-ship.coax),
> and an independent Python oracle (`psionic/tests/olmicro_ship_oracle.py`),
> plus live NVIDIA RTX 4080 `K = 4` speculative GDN state snapshot (`0.934 ms`),
> rejection at index 2, and restore (`0.643 ms`) recovering `0.000000e+00`
> bit-exact logits across all `100,352` vocab entries of real
> `allenai/olmicro-275m-base` (`OLMICRO_SPEC_CHECK=1`).
> Live quantized Metal/CUDA FIM serving, measured speculative wall-clock
> speedup receipts on 8–16 GB Macs / NVIDIA GPUs, and end-to-end OpenAgents
> Desktop / Pylon integration remain open work.

[Chapter 271](ch271-run-inkling-2-mini-in-openagents-desktop.md) shipped
Inkling 2 Mini (~20 GB, >=32 GB Macs and DGX Spark) into OpenAgents Desktop.
Olmicro fills the complementary slot that a 26B model cannot reach:
**ultra-lightweight, 64K-context, Apache-2.0 local models that run cleanly
on 8–16 GB Macs, Linux/Windows laptops, and edge Pylons**—serving three
distinct product roles once post-trained variants earn held-out receipts:

1. **Offline 64K Fill-in-the-Middle (FIM) code specialist:** Quantized
   Olmicro 810M / 1.4B (`code_fim` + `swallowcode` + RLVR) serving local
   autocomplete with three reserved OLMo 3 FIM sentinels (`<|fim_prefix|>`,
   `<|fim_suffix|>`, `<|fim_middle|>`) and mandatory FP32 GDN state.
2. **Local fast router and System-One sidekick (`ch223`, `ch225`):** A
   calibrated 275M / 450M router handling local triage and escalation at
   `$0.00` marginal cost.
3. **Exact-verified speculative drafting (`ch075`–`ch076`, `ch269`):**
   Because all five Olmicro sizes share the identical OLMo 3 tokenizer
   (`vocab_size = 100,352`), Olmicro 275M can draft `K` tokens ahead for
   Olmicro 2.7B under exact rejection sampling—enabled **only** when measured
   end-to-end latency beats target-only decode.

## Types and speculative verification with FP32 GDN rollback

<!-- source: psionic/lib/olmicro-ship.coax types -->
```jai
OlmicroShipStatus :: enum u8 {
    ok;
    shape;
    capacity;
    base_model_chat_refused;
    narrow_ssm_state_refused;
    speculation_slower;
    unquarantined_update;
    budget_exceeded;
}

OlmicroSpecVerdict :: struct {
    status: OlmicroShipStatus;
    expected_tokens: f64;
    ms_per_token: f64;
    speedup: f64;
}

OlmicroSpecVerifyResult :: struct {
    status: OlmicroShipStatus;
    accepted_count: int;
    emitted_token: int;
    rolled_back: bool;
}
```

<!-- source: psionic/lib/olmicro-ship.coax speculate -->
```jai
// Mandatory wall-clock speedup gate (Ch 76): refuse speculation whenever effective
// ms/token is not strictly faster than target-only decode.
olmicro_spec_speedup_gate :: (
    k_draft: int,
    draft_ms: f64,
    verify_ms: f64,
    target_ms: f64,
    alpha: f64
) -> OlmicroSpecVerdict #export_c #effects(all) {
    if k_draft < 1 || !olmicro_f64_finite(draft_ms) || draft_ms <= 0.0 ||
       !olmicro_f64_finite(verify_ms) || verify_ms <= 0.0 ||
       !olmicro_f64_finite(target_ms) || target_ms <= 0.0 ||
       !olmicro_f64_finite(alpha) || alpha < 0.0 || alpha >= 1.0 {
        return OlmicroSpecVerdict.{status = OlmicroShipStatus.shape};
    }
    round_ms := f64(k_draft) * draft_ms + verify_ms;
    apow := 1.0;
    for i: 0..<(k_draft + 1) { apow *= alpha; }
    exp_toks := (1.0 - apow) / (1.0 - alpha);
    ms_tok := round_ms / exp_toks;
    sp := target_ms / ms_tok;
    st := OlmicroShipStatus.ok;
    if sp <= 1.0 { st = OlmicroShipStatus.speculation_slower; }
    return OlmicroSpecVerdict.{
        status = st,
        expected_tokens = exp_toks,
        ms_per_token = ms_tok,
        speedup = sp
    };
}

// Exact greedy verification of K drafted tokens; on first rejection, restore the
// live FP32 GDN recurrent state and conv history bit-for-bit from pre_state.
olmicro_spec_verify_greedy_and_rollback :: (
    k_draft: int,
    state_len: int,
    draft_toks: []int,
    target_toks: []int,
    bonus_tok: int,
    pre_state: []f64,
    live_state: []f64
) -> OlmicroSpecVerifyResult #export_c #effects(all) {
    if k_draft < 1 || state_len < 1 {
        return OlmicroSpecVerifyResult.{status = OlmicroShipStatus.shape};
    }
    if draft_toks.count < k_draft || target_toks.count < k_draft ||
       pre_state.count < state_len || live_state.count < state_len {
        return OlmicroSpecVerifyResult.{status = OlmicroShipStatus.capacity};
    }
    for i: 0..<k_draft {
        if draft_toks[i] != target_toks[i] {
            for j: 0..<state_len { live_state[j] = pre_state[j]; }
            return OlmicroSpecVerifyResult.{
                status = OlmicroShipStatus.ok,
                accepted_count = i,
                emitted_token = target_toks[i],
                rolled_back = true
            };
        }
    }
    return OlmicroSpecVerifyResult.{
        status = OlmicroShipStatus.ok,
        accepted_count = k_draft,
        emitted_token = bonus_tok,
        rolled_back = false
    };
}

// Lossless rejection-sampling residual distribution res[v] = max(0, p[v] - q[v]) / Z (Ch 75).
olmicro_spec_residual_dist :: (vocab: int, p_target: []f64, q_draft: []f64, res_out: []f64) -> OlmicroShipStatus #export_c #effects(all) {
    if vocab < 2 { return OlmicroShipStatus.shape; }
    if p_target.count < vocab || q_draft.count < vocab || res_out.count < vocab {
        return OlmicroShipStatus.capacity;
    }
    if !olmicro_f64_prefix_finite(p_target, vocab) || !olmicro_f64_prefix_finite(q_draft, vocab) {
        return OlmicroShipStatus.shape;
    }
    z: f64 = 0.0;
    for v: 0..<vocab {
        if p_target[v] < 0.0 || q_draft[v] < 0.0 { return OlmicroShipStatus.shape; }
        diff := p_target[v] - q_draft[v];
        if diff > 0.0 { // mutant: equivalent // diff == 0.0 writes 0.0 in both branches
            res_out[v] = diff;
            z += diff;
        } else {
            res_out[v] = 0.0;
        }
    }
    if z <= 0.0 { return OlmicroShipStatus.shape; }
    for v: 0..<vocab { res_out[v] /= z; }
    return OlmicroShipStatus.ok;
}
```

## FIM boundaries and Quarantine-gated Desktop/Pylon shipping manifest

Every shipped artifact passes five hard admission checks before touching
OpenAgents Desktop or a Pylon beacon: FP32 GDN recurrent state
(`ssm_state_bits >= 32`), explicit separation of base models from interactive
chat endpoints (`base_model_chat_refused`), Quarantine Optimizer promotion
([chapter 274](ch274-the-quarantine-optimizer.md)), strictly positive
wall-clock speedup whenever speculation is enabled, and host RAM residency.

<!-- source: psionic/lib/olmicro-ship.coax shipping -->
```jai
// FIM prompt budget check reserving 3 OLMo 3 FIM sentinel tokens (<|fim_prefix|>, <|fim_suffix|>, <|fim_middle|>).
olmicro_fim_boundary_check :: (prefix_toks: int, suffix_toks: int, max_gen_toks: int, max_ctx: int) -> OlmicroShipStatus #export_c #effects(all) {
    if prefix_toks < 0 || suffix_toks < 0 || max_gen_toks < 1 || max_ctx < 4 {
        return OlmicroShipStatus.shape;
    }
    if prefix_toks + suffix_toks + 3 + max_gen_toks > max_ctx {
        return OlmicroShipStatus.budget_exceeded;
    }
    return OlmicroShipStatus.ok;
}

// Desktop & Pylon shipping manifest gate enforcing FP32 SSM state, chat-template separation,
// Quarantine Optimizer promotion (Ch 274), speculative speedup (Ch 76), and host RAM residency.
olmicro_ship_admit :: (
    is_chat_endpoint: bool,
    has_chat_template: bool,
    ssm_state_bits: int,
    quarantine_promoted: bool,
    spec_enabled: bool,
    spec_speedup: f64,
    total_mem_mb: int,
    host_ram_mb: int
) -> OlmicroShipStatus #export_c #effects(all) {
    if total_mem_mb < 1 || host_ram_mb < 1 || !olmicro_f64_finite(spec_speedup) || spec_speedup < 0.0 {
        return OlmicroShipStatus.shape;
    }
    if ssm_state_bits < 32 { return OlmicroShipStatus.narrow_ssm_state_refused; }
    if is_chat_endpoint && !has_chat_template { return OlmicroShipStatus.base_model_chat_refused; }
    if !quarantine_promoted { return OlmicroShipStatus.unquarantined_update; }
    if spec_enabled && spec_speedup <= 1.0 { return OlmicroShipStatus.speculation_slower; }
    if total_mem_mb > host_ram_mb { return OlmicroShipStatus.budget_exceeded; }
    return OlmicroShipStatus.ok;
}
```

## Worked example

[`psionic/examples/olmicro-ship.coax`](../../psionic/examples/olmicro-ship.coax) checks
the exact `K = 4` speculative breakeven (`alpha = 0.80 -> 1.82x` admitted vs.
`alpha = 0.40 -> 0.89x` refused), verifies bit-exact FP32 GDN rollback on a
rejected draft token alongside normalized residual distribution `(p - q)_+ / Z`,
checks 64K FIM boundaries, and exercises every Desktop/Pylon shipping refusal:

<!-- source: psionic/examples/olmicro-ship.coax example -->
```jai
main :: () {
    // 1. Speculative wall-clock breakeven (K=4, 275M drafting for 2.7B: t_d=1.8ms, t_v=15ms, t_t=12ms).
    v80 := olmicro_spec_speedup_gate(4, 1.8, 15.0, 12.0, 0.80);
    v40 := olmicro_spec_speedup_gate(4, 1.8, 15.0, 12.0, 0.40);
    #assert v80.status == OlmicroShipStatus.ok && abs(v80.speedup - 1.817) < 0.01;
    #assert v40.status == OlmicroShipStatus.speculation_slower && v40.speedup < 1.0;
    print("speculate K=4: alpha=0.80 % (1.82x) alpha=0.40 % (0.89x)\n",
          ship_status_name(v80.status), ship_status_name(v40.status));

    // 2. Greedy verification + bit-exact FP32 GDN state rollback on rejected draft token + residual dist.
    pre := [3]f64.[0.25, -0.5, 1.75];
    live := [3]f64.[9.0, 8.0, 7.0];
    dt := [4]int.[10, 20, 30, 40];
    tt := [4]int.[10, 20, 99, 40];
    vr := olmicro_spec_verify_greedy_and_rollback(4, 3, dt[..], tt[..], 77, pre[..], live[..]);
    #assert vr.accepted_count == 2 && vr.emitted_token == 99 && vr.rolled_back;
    for j: 0..<3 { #assert f64_bits(live[j]) == f64_bits(pre[j]); }
    pt := [3]f64.[0.5, 0.0, 0.5]; qd := [3]f64.[0.0, 0.6, 0.4]; ro: [3]f64;
    #assert olmicro_spec_residual_dist(3, pt[..], qd[..], ro[..]) == OlmicroShipStatus.ok;
    #assert abs((ro[0] + ro[1] + ro[2]) - 1.0) < 0.000001;
    print("spec rollback: accepted=% emitted=% gdn_state_bits_exact=true residual_sum=1.0\n",
          vr.accepted_count, vr.emitted_token);

    // 3. FIM 64K boundary check & Desktop/Pylon shipping manifest refusals (16 GB Mac = 16384 MB).
    fim_ok := olmicro_fim_boundary_check(40000, 20000, 5533, 65536);
    fim_ov := olmicro_fim_boundary_check(40000, 20000, 5534, 65536);
    s_fim := olmicro_ship_admit(false, false, 32, true, false, 0.0, 6369, 16384);
    s_chat := olmicro_ship_admit(true, false, 32, true, false, 0.0, 6369, 16384);
    s_ssm := olmicro_ship_admit(false, false, 16, true, false, 0.0, 6369, 16384);
    s_unq := olmicro_ship_admit(true, true, 32, false, true, 1.82, 6369, 16384);
    print("fim 64K: exact=% over=%\n", ship_status_name(fim_ok), ship_status_name(fim_ov));
    print("ship gates: base_fim=% base_chat=% bf16_ssm=% unquarantined=%\n",
          ship_status_name(s_fim), ship_status_name(s_chat),
          ship_status_name(s_ssm), ship_status_name(s_unq));
}
```

Running the example in debug and release modes reproduces the recorded fixture
byte-for-byte, and `python3 psionic/tests/olmicro_ship_oracle.py`
independently recomputes every line in Python binary64:

```shell
./coax/bin/coax run psionic/examples/olmicro-ship.coax
```

```text
speculate K=4: alpha=0.80 ok (1.82x) alpha=0.40 speculation_slower (0.89x)
spec rollback: accepted=2 emitted=99 gdn_state_bits_exact=true residual_sum=1.0
fim 64K: exact=ok over=budget_exceeded
ship gates: base_fim=ok base_chat=base_model_chat_refused bf16_ssm=narrow_ssm_state_refused unquarantined=unquarantined_update
```

## Remaining work for full promotion

- Quantize post-trained Olmicro 275M–2.7B weights (`Q8_0` / `Q4_K` / `NVFP4`)
  keeping GDN recurrent states and gates in FP32, and record real Metal and
  CUDA throughput/memory receipts on 8–16 GB Macs and NVIDIA GPUs.
- Wire live `/v1/responses` FIM + exact speculative verification (`dl_scan_state`
  snapshots) into OpenAgents Desktop and local Pylon beacons with SHA-256
  pinned artifacts and Quarantine-gated updates.
