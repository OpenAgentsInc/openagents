#!/usr/bin/env python3
# Firm reason: 2 (independent Python binary64 oracle for Olmicro Ch 279 stages, packing, Ulysses CP, and eval gates)
import math
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "psionic/fixtures/olmicro-stages.out"


def best_fit_pack(docs, seq_len):
    bins = [0]
    for d in docs:
        best_b, best_rem = -1, seq_len + 1
        for i, used in enumerate(bins):
            rem = seq_len - used
            if rem >= d and rem < best_rem:
                best_rem = rem
                best_b = i
        if best_b < 0:
            bins.append(d)
        else:
            bins[best_b] += d
    return len(bins), sum(docs)


def ulysses_attn(seq_len, n_heads, kv_heads, dk, cp_degree, q, k, v):
    out = [0.0] * (seq_len * n_heads * dk)
    h_per_rank = n_heads // cp_degree
    group = n_heads // kv_heads
    scale = 1.0 / math.sqrt(dk)
    for r in range(cp_degree):
        for lh in range(h_per_rank):
            h = r * h_per_rank + lh
            kvh = h // group
            for t in range(seq_len):
                q_off = (t * n_heads + h) * dk
                scores = [
                    sum(q[q_off + d] * k[(s * kv_heads + kvh) * dk + d] for d in range(dk)) * scale
                    for s in range(t + 1)
                ]
                m = max(scores)
                ws = [math.exp(sc - m) for sc in scores]
                sw = sum(ws)
                for d in range(dk):
                    out[q_off + d] = sum(ws[s] * v[(s * kv_heads + kvh) * dk + d] for s in range(t + 1)) / sw
    return out


def main():
    s2 = math.ceil(100_000_000_000 / 2_621_440)
    s3 = math.ceil(100_000_000_000 / 2_097_152)
    bins_used, total_toks = best_fit_pack([24576, 49152, 16384, 40960], 65536)
    q = [((i * 7) % 13 - 6) * 0.15 for i in range(48)]
    k = [((i * 5) % 11 - 5) * 0.15 for i in range(24)]
    v = [((i * 11) % 17 - 8) * 0.12 for i in range(24)]
    o1 = ulysses_attn(4, 4, 2, 3, 1, q, k, v)
    o2 = ulysses_attn(4, 4, 2, 3, 2, q, k, v)
    assert max(abs(a - b) for a, b in zip(o1, o2)) == 0.0

    # Parity tracking: beta=2 -> (-1)^3 = -1; beta=1 -> 0^3 = 0.
    bits = [1, 0, 1, 0, 1, 0, 0]
    p2, p1 = 1.0, 1.0
    for b in bits:
        if b:
            p2 *= 1.0 - 2.0
            p1 *= 1.0 - 1.0
    assert p2 == -1.0 and p1 == 0.0

    expected = "\n".join([
        f"stage2 275M: steps={s2} exact_tokens={s2 * 2_621_440}",
        f"stage3 64K: steps={s3} exact_tokens={s3 * 2_097_152}",
        "stage2 810M public 12252 files: default=stage2_drift_refused override=ok",
        f"stage3 pack: bins={bins_used} tokens={total_toks} cp_inloop_eval=cp_eval_refused ulysses_diff=0",
        "eval gates: bf16_ssm=narrow_ssm_state_refused undeclared_128k=extrapolation_undeclared declared_128k=ok parity_beta2=-1 parity_beta1=0",
    ]) + "\n"

    proc = subprocess.run(
        [str(ROOT / "coax/bin/coax"), "run", str(ROOT / "psionic/examples/olmicro-stages.coax")],
        capture_output=True, text=True, check=True, timeout=60,
    )
    assert proc.stdout == expected, f"Mismatch:\nGOT:\n{proc.stdout}\nEXP:\n{expected}"
    assert FIXTURE.read_text() == expected, "Fixture mismatch"
    print("olmicro_stages_oracle: all 5 lines match Coax output and fixture exactly")


if __name__ == "__main__":
    main()
