#!/usr/bin/env python3
# Firm reason: 2 (independent oracle: recomputes Chapter 277 gradients and AC budgets outside Coax)
"""Independent Python oracle for Chapter 277 (Olmicro reverse-mode differentiation)."""
import math
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def ceil_div(a: int, b: int) -> int:
    return (a + b - 1) // b


def main() -> int:
    # 1. Closed-form 2-step scalar GDN backward (decay=0.5, beta=1.5, q=k=1, v=[2,0], S_0=0).
    o0 = 3.0
    o1 = -0.75
    loss = 0.5 * (o0 * o0 + o1 * o1)
    d_beta1 = (0.0 - 1.5) * o1
    d_v1 = 1.5 * o1
    dS = 0.5 * (o1 - 1.5 * o1) + o0
    d_beta0 = 2.0 * dS
    d_v0 = 1.5 * dS
    assert abs(loss - 4.78125) < 1e-12
    assert abs(d_beta1 - 1.125) < 1e-12
    assert abs(d_v1 - (-1.125)) < 1e-12
    assert abs(d_beta0 - 6.375) < 1e-12
    assert abs(d_v0 - 4.78125) < 1e-12

    # 2. 2.7B @ 64K activation checkpointing budgets (24 GDN layers, 16 heads, 128x256 FP32 state, vocab 100352).
    mib = 1048576
    one_step_state = 24 * 16 * 128 * 256 * 4
    full_state_mb = ceil_div(65536 * one_step_state, mib)
    chunk_state_mb = ceil_div(1024 * one_step_state, mib)
    mat_logits_mb = ceil_div(65536 * 100352 * 4, mib)
    fused_logits_mb = ceil_div(64 * 100352 * 4, mib)
    assert full_state_mb == 3145728
    assert chunk_state_mb == 49152
    assert mat_logits_mb == 25088
    assert fused_logits_mb == 25

    expected = [
        f"worked 2-step scalar GDN: L={loss} d_beta1={d_beta1} d_v1={d_v1} d_beta0={d_beta0} d_v0={d_v0}",
        "GDN allow_neg_eigval d_b[0] vs central FD: err<1e-6 (missing-2x ratio=2.0)",
        "fused CE + z-loss (1e-5): status=ok ce_loss>1.0 z_loss>0",
        f"AC 2.7B@64K unchunked+mat: ac_budget (full_state={full_state_mb} MiB, mat_logits={mat_logits_mb} MiB)",
        f"AC 2.7B@64K chunk64+fused: ok (chunk_state={chunk_state_mb} MiB, fused_logits={fused_logits_mb} MiB, peak={chunk_state_mb + fused_logits_mb} MiB)",
        "refusals: nan_grad=non_finite bf16_state=narrow_ssm_state",
    ]
    out = subprocess.check_output(
        [str(ROOT / "coax/bin/coax"), "run", "psionic/examples/olmicro-gradcheck.coax"],
        cwd=ROOT,
        text=True,
    ).strip().splitlines()
    fixture = (ROOT / "psionic/fixtures/olmicro-gradcheck.out").read_text().strip().splitlines()
    assert out == expected, f"Coax output mismatch:\nGOT: {out}\nEXP: {expected}"
    assert fixture == expected, f"Fixture mismatch:\nGOT: {fixture}\nEXP: {expected}"
    print("olmicro_gradcheck_oracle: all 6 lines match Coax output and fixture exactly")
    return 0


if __name__ == "__main__":
    sys.exit(main())
