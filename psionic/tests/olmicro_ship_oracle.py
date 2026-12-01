#!/usr/bin/env python3
# Firm reason: 2 (independent Python binary64 oracle for Olmicro Ch 284 speculative decode, FIM, and shipping gates)
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "psionic/fixtures/olmicro-ship.out"


def main():
    round_ms = 4 * 1.8 + 15.0
    e80 = (1.0 - 0.80 ** 5) / (1.0 - 0.80)
    e40 = (1.0 - 0.40 ** 5) / (1.0 - 0.40)
    sp80 = 12.0 / (round_ms / e80)
    sp40 = 12.0 / (round_ms / e40)
    assert sp80 > 1.81 and sp80 < 1.83
    assert sp40 > 0.89 and sp40 < 0.90

    expected = "\n".join([
        "speculate K=4: alpha=0.80 ok (1.82x) alpha=0.40 speculation_slower (0.89x)",
        "spec rollback: accepted=2 emitted=99 gdn_state_bits_exact=true residual_sum=1.0",
        "fim 64K: exact=ok over=budget_exceeded",
        "ship gates: base_fim=ok base_chat=base_model_chat_refused bf16_ssm=narrow_ssm_state_refused unquarantined=unquarantined_update",
    ]) + "\n"

    proc = subprocess.run(
        [str(ROOT / "coax/bin/coax"), "run", str(ROOT / "psionic/examples/olmicro-ship.coax")],
        capture_output=True, text=True, check=True, timeout=60,
    )
    assert proc.stdout == expected, f"Mismatch:\nGOT:\n{proc.stdout}\nEXP:\n{expected}"
    assert FIXTURE.read_text() == expected, "Fixture mismatch"
    print("olmicro_ship_oracle: all 4 lines match Coax output and fixture exactly")


if __name__ == "__main__":
    main()
