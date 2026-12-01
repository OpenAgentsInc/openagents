#!/usr/bin/env python3
# Firm reason: 2 (independent Python binary64 oracle for Olmicro Ch 281 zero-SFT RLVR GRPO and guards)
import math
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "psionic/fixtures/olmicro-rlvr.out"


def main():
    r4 = [1.0, 0.0, 1.0, 0.0]
    mean_r = sum(r4) / 4.0
    std_r = math.sqrt(sum((x - mean_r) ** 2 for x in r4) / 4.0)
    a4 = [(x - mean_r) / std_r for x in r4]
    assert a4 == [1.0, -1.0, 1.0, -1.0]

    # Mirror 20-step zero-SFT GRPO policy-improvement loop.
    logits = [0.0, 0.0, 0.0, 0.0]
    lp_ref = [-math.log(4.0)] * 4
    er0 = er_end = 0.0
    for step in range(20):
        m = max(logits)
        ex = [math.exp(z - m) for z in logits]
        s = sum(ex)
        probs = [e / s for e in ex]
        lse = m + math.log(s)
        lp = [z - lse for z in logits]
        er = sum(p * r for p, r in zip(probs, r4))
        if step == 0:
            er0 = er
        er_end = er
        d_lp = [(-a4[i] + 0.02 * (1.0 - math.exp(lp_ref[i] - lp[i]))) / 4.0 for i in range(4)]
        sum_dlp = sum(d_lp)
        logits = [logits[i] - 0.8 * (d_lp[i] - probs[i] * sum_dlp) for i in range(4)]
    assert abs(er0 - 0.5) < 1e-12 and er_end > 0.90

    expected = "\n".join([
        "grpo group: mixed=ok (A=[+1,-1,+1,-1]) all_zero=zero_variance_skipped",
        "guards: checker_ok=ok near_miss=checker_admission_failed train=ok aime_held_out=eval_leakage",
        "rollout drift: fp32=ok bf16_ssm=logprob_drift_refused",
        "zero-SFT 20-step GRPO: E[reward] 0.50 -> >0.90 (improved without SFT)",
    ]) + "\n"

    proc = subprocess.run(
        [str(ROOT / "coax/bin/coax"), "run", str(ROOT / "psionic/examples/olmicro-rlvr.coax")],
        capture_output=True, text=True, check=True, timeout=60,
    )
    assert proc.stdout == expected, f"Mismatch:\nGOT:\n{proc.stdout}\nEXP:\n{expected}"
    assert FIXTURE.read_text() == expected, "Fixture mismatch"
    print("olmicro_rlvr_oracle: all 4 lines match Coax output and fixture exactly")


if __name__ == "__main__":
    main()
