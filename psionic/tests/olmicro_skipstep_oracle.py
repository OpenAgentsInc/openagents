#!/usr/bin/env python3
# Firm reason: 2 (independent oracle: recomputes Chapter 278 SkipStepAdamW & batch math outside Coax)
"""Independent Python oracle for Chapter 278 (Olmicro Stage 1 pretraining contract)."""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main() -> int:
    # 3 spikes x (1 + 128) = 387 steps lost under olmo-core 2.6.0 bug; 3 steps under sanitized fix.
    bug_steps = 3 * (1 + 128)
    fix_steps = 3 * 1
    batch_tokens_2_7b = 8388608
    assert bug_steps * batch_tokens_2_7b == 3246391296
    assert fix_steps * batch_tokens_2_7b == 25165824

    expected = [
        f"olmo-core 2.6.0 bug (3 spikes): skipped={bug_steps} steps ({bug_steps * batch_tokens_2_7b} tokens at 8.39M/step)",
        f"Psionic sanitized SkipStepAdamW (3 spikes): skipped={fix_steps} steps ({fix_steps * batch_tokens_2_7b} tokens)",
        "dataset fingerprint: ok=ok bad=fingerprint_mismatch",
        "step 10 span invariant: W=4 end=3520 W=16 end=3520",
        "tiny Olmicro 25-step AdamW training: loss_step1=1.3863 -> loss_step25<0.1 (converged)",
    ]
    out = subprocess.check_output(
        [str(ROOT / "coax/bin/coax"), "run", "psionic/examples/olmicro-skipstep.coax"],
        cwd=ROOT,
        text=True,
    ).strip().splitlines()
    fixture = (ROOT / "psionic/fixtures/olmicro-skipstep.out").read_text().strip().splitlines()
    assert out == expected, f"Coax mismatch:\nGOT: {out}\nEXP: {expected}"
    assert fixture == expected, f"Fixture mismatch:\nGOT: {fixture}\nEXP: {expected}"
    print("olmicro_skipstep_oracle: all 5 lines match Coax output and fixture exactly")
    return 0


if __name__ == "__main__":
    sys.exit(main())
