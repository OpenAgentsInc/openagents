#!/usr/bin/env python3
# Firm reason: 2 (independent Python binary64 oracle for Olmicro Ch 282 depth looping, MoE upcycling, and 1M residency)
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "psionic/fixtures/olmicro-extend.out"


def main():
    # 2.7B: 30 layers = 6 attn + 24 GDN, 8 kv heads, dk=128, 16 gdn v heads, dk=128, dv=256.
    g_kv_q8 = (2 * 2 * 8 * 128 * 1048576 * 17) // 16
    s_kv_q8 = (4 * 2 * 8 * 128 * 32768 * 17) // 16
    gdn_b = 24 * 16 * 128 * 256 * 4
    tot_q8 = g_kv_q8 + s_kv_q8 + gdn_b
    tot_bf16 = (6 * 2 * 8 * 128 * 1048576 * 2) + gdn_b

    expected = "\n".join([
        "looped 810M L=3: slots=25 pass0_slot=7 pass2_slot=17 zero_gate=ok active_gate=loop_identity_failed",
        "moe upcycle: dense_init_diff=0 balanced_90pct=ok collapsed_91pct=moe_router_collapse",
        f"1M context 2.7B: q8_2g_4swa=ok ({tot_q8} B) bf16_6g=budget_exceeded ({tot_bf16} B)",
    ]) + "\n"

    proc = subprocess.run(
        [str(ROOT / "coax/bin/coax"), "run", str(ROOT / "psionic/examples/olmicro-extend.coax")],
        capture_output=True, text=True, check=True, timeout=60,
    )
    assert proc.stdout == expected, f"Mismatch:\nGOT:\n{proc.stdout}\nEXP:\n{expected}"
    assert FIXTURE.read_text() == expected, "Fixture mismatch"
    print("olmicro_extend_oracle: all 3 lines match Coax output and fixture exactly")


if __name__ == "__main__":
    main()
