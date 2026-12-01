#!/usr/bin/env python3
# Firm reason: 2 (independent Python binary64 oracle for Olmicro Ch 283 beta surgery and H2_ROUTING_ONLY exact core seam)
import math
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "psionic/fixtures/olmicro-surgery.out"


def main():
    beta0 = 2.0 / (1.0 + math.exp(-2.9444389791664403))
    assert abs(beta0 - 1.90) < 1e-12
    assert abs((1.0 - beta0) ** 3 + 0.729) < 1e-12
    assert 12345 * 678 == 8369910 < (1 << 24)
    assert 100000 * 100000 > (1 << 24)

    expected = "\n".join([
        "beta surgery: neg_heads 2->0->2 parity -0.729->0.000->-0.729 no_ctrl=control_missing bad_base=base_digest_mismatch",
        "exact core seam: in_range=ok (prod=8369910) overflow=core_range_exceeded unrouted=ok",
        "H2_ROUTING_ONLY: clean=ok (core_bits_exact) tampered_1ulp=frozen_core_digest_changed",
    ]) + "\n"

    proc = subprocess.run(
        [str(ROOT / "coax/bin/coax"), "run", str(ROOT / "psionic/examples/olmicro-surgery.coax")],
        capture_output=True, text=True, check=True, timeout=60,
    )
    assert proc.stdout == expected, f"Mismatch:\nGOT:\n{proc.stdout}\nEXP:\n{expected}"
    assert FIXTURE.read_text() == expected, "Fixture mismatch"
    print("olmicro_surgery_oracle: all 3 lines match Coax output and fixture exactly")


if __name__ == "__main__":
    main()
