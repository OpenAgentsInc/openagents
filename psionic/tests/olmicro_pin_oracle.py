#!/usr/bin/env python3
# Firm reason: 2 (independent oracle: recomputes Olmicro parameter counts, 64K context memory, and stage steps outside Coax)
"""Independent oracle for Chapter 275 (Olmicro pins, architecture accounting, and OLMo 3 tokenizer canary)."""
import math
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VOCAB = 100352
HEAD_DIM = 128
KV_HEADS = 8
CONV_K = 4

SIZES = [
    # name, d_model, n_layers, n_heads, s1_batch, s2_batch, s3_batch, ckpts
    ("275M", 640, 10, 8, 2621440, 2621440, 2097152, 212),
    ("450M", 768, 15, 8, 4194304, 2621440, 2097152, 230),
    ("810M", 1024, 15, 16, 5242880, 4194304, 4194304, 300),
    ("1.4B", 1280, 20, 16, 8388608, 8388608, 4194304, 327),
    ("2.7B", 1536, 30, 16, 8388608, 8388608, 4194304, 638),
]


def expected_lines() -> list[str]:
    lines = []
    total_ckpts = 0
    for name, d, layers, heads, s1_b, s2_b, s3_b, ckpts in SIZES:
        n_attn = layers // 5
        n_gdn = layers - n_attn
        dv = 2 * HEAD_DIM
        ffn = 8 * d
        embed = VOCAB * d
        total = (
            2 * embed + 2 * d
            + layers * (3 * d * ffn + 4 * d)
            + n_attn * (d * (3 * heads + 2 * KV_HEADS) * HEAD_DIM + 2 * HEAD_DIM)
            + n_gdn * (d * heads * (2 * HEAD_DIM + 3 * dv + 2) + CONV_K * heads * (2 * HEAD_DIM + dv) + 2 * heads + dv)
        )
        non_embed = total - embed
        tensors = 4 + 20 * n_gdn + 14 * n_attn
        kv_per = 2 * KV_HEADS * HEAD_DIM * 65536 * 2
        ctx = n_attn * kv_per + n_gdn * heads * HEAD_DIM * dv * 4 + n_gdn * (CONV_K - 1) * heads * (2 * HEAD_DIM + dv) * 2
        all_attn = layers * kv_per
        s1_steps = math.ceil((non_embed * 2000) / s1_b)
        s2_steps = math.ceil(100_000_000_000 / s2_b)
        s3_steps = math.ceil(100_000_000_000 / s3_b)
        total_ckpts += ckpts
        lines.append(
            f"Olmicro {name}: params={total} non_embed={non_embed} tensors={tensors} "
            f"ctx64k={ctx} B (all_attn={all_attn} B) steps={s1_steps}/{s2_steps}/{s3_steps} ckpts={ckpts}"
        )
    lines.append(f"total released checkpoints across 5 sizes x 3 stages: {total_ckpts}")
    lines.append('tokenizer olmo3 canary: ok ("2024" digit chunks: 2 -> [3, 1])')
    lines.append("tokenizer gpt2 refusal: pretokenizer_mismatch")
    lines.append("refusals: rope=rope ssm_bf16=ssm_dtype cadence12=cadence neg_eigval=neg_eigval stage2_step0=branch")
    return lines


def main() -> int:
    coax = ROOT / "coax/bin/coax"
    out = subprocess.check_output([str(coax), "run", str(ROOT / "psionic/examples/olmicro-pin.coax")], text=True)
    got = out.splitlines()
    want = expected_lines()
    if got != want:
        print("MISMATCH between Coax olmicro-pin.coax and independent Python oracle:", file=sys.stderr)
        for i, (g, w) in enumerate(zip(got, want)):
            if g != w:
                print(f"  line {i}:\n    got:  {g}\n    want: {w}", file=sys.stderr)
        return 1
    fixture = (ROOT / "psionic/fixtures/olmicro-pin.out").read_text()
    if out != fixture:
        print("MISMATCH between runtime output and psionic/fixtures/olmicro-pin.out", file=sys.stderr)
        return 1
    print(f"olmicro_pin_oracle: all {len(want)} lines match Coax output and fixture exactly")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
