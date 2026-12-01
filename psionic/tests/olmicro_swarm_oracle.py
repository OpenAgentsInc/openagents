#!/usr/bin/env python3
# Firm reason: 2 (independent Python binary64 oracle for Olmicro Ch 280 Pylon swarm DiLoCo, pipeline split, and BTM quarantine)
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "psionic/fixtures/olmicro-swarm.out"


def main():
    p5_sparse = (275_493_760 * 5 // 100) * 3
    p10_sparse = (275_493_760 * 10 // 100) * 3
    assert p5_sparse <= 67_108_864 and p10_sparse > 67_108_864

    deltas = sorted([0.020, 0.024, 0.018, 0.022, -4.000])
    g_bar = sum(deltas[1:-1]) / 3.0
    v_new = 0.9 * 0.0 + g_bar
    theta_new = 1.0 - 0.7 * (0.9 * v_new + g_bar)
    assert abs(v_new - 0.020) < 1e-12 and abs(theta_new - 0.9734) < 1e-12

    boundary_bytes = 2 * 8192 * 1536 * 2
    expected = "\n".join([
        f"diloco 275M H=250: 5pct=ok ({p5_sparse} B) 10pct=upload_too_large ({p10_sparse} B)",
        "byzantine nesterov: theta=0.9734 vel=0.0200 bad_digest=digest_mismatch late_lease=lease_expired",
        f"pipeline 2.7B 3-stage: super_blocks=6 layers_per_stage=10 boundary_bytes={boundary_bytes} cut_diff=0",
        "btm quarantine: clean=ok regressed=quarantine_rejected",
    ]) + "\n"

    proc = subprocess.run(
        [str(ROOT / "coax/bin/coax"), "run", str(ROOT / "psionic/examples/olmicro-swarm.coax")],
        capture_output=True, text=True, check=True, timeout=60,
    )
    assert proc.stdout == expected, f"Mismatch:\nGOT:\n{proc.stdout}\nEXP:\n{expected}"
    assert FIXTURE.read_text() == expected, "Fixture mismatch"
    print("olmicro_swarm_oracle: all 4 lines match Coax output and fixture exactly")


if __name__ == "__main__":
    main()
