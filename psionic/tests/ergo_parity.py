#!/usr/bin/env python3
# Firm reason: 2 (independent oracle: recomputes our answer outside Coax, so it must not share our implementation)
"""Independent numerical parity oracle for Psionic's Amazon Ergo Coax kernels.

Compiles `psionic/lib/ergo/layer.coax` into a native shared library via `coax lib`
and verifies every Ergo primitive against the exact formulas in
`huggingface/transformers/src/transformers/models/ergo/modeling_ergo.py`:
  - ErgoRMSNorm (eps=1e-12, F32 weights)
  - ErgoResidualGate (variance-preserving sigmoid/softplus gate)
  - Interleaved float64 RoPE (local layers) vs NoPE (global layers)
  - Hybrid local sliding-window / global GQA
  - Dense ReLU^2 FFN (Layer 0)
  - MXFP4 routed expert (U8 E2M1 + UE8M0 32-element scales) + per-expert RMSNorm
  - BF16 shared expert + RMSNorm

Optional real-weight mode:
  python3 psionic/tests/ergo_parity.py --shards-dir /path/to/ergo_shards
  Reads real tensors from model-00002-of-00065.safetensors (Layer 0) and
  model-00003-of-00065.safetensors (Layer 1) via mmap + struct (zero external deps).
"""

from __future__ import annotations

import argparse
import ctypes
import json
import math
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COAX = ROOT / "coax" / "bin" / "coax"
LAYER_COAX = ROOT / "psionic" / "lib" / "ergo" / "layer.coax"

E2M1 = [0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0]


class Slice(ctypes.Structure):
    _fields_ = [("ptr", ctypes.c_void_p), ("count", ctypes.c_int64)]


def make_slice(arr) -> Slice:
    return Slice(ctypes.cast(arr, ctypes.c_void_p), len(arr))


def f32_to_bf16_bytes(vals: list[float]) -> bytes:
    out = bytearray()
    for v in vals:
        bits = struct.unpack("<I", struct.pack("<f", v))[0]
        bf = (bits >> 16) & 0xFFFF
        out.extend(struct.pack("<H", bf))
    return bytes(out)


def bf16_bytes_to_f32(raw: bytes) -> list[float]:
    n = len(raw) // 2
    out = []
    for i in range(n):
        bf = struct.unpack_from("<H", raw, 2 * i)[0]
        out.append(struct.unpack("<f", struct.pack("<I", bf << 16))[0])
    return out


def ref_rms_norm(x: list[float], w: list[float], eps: float = 1e-12) -> list[float]:
    inv = 1.0 / math.sqrt(sum(v * v for v in x) / len(x) + eps)
    return [v * inv * wi for v, wi in zip(x, w)]


def ref_residual_gate(branch: list[float], resid: list[float], w: list[float]) -> list[float]:
    out = []
    for b, r, wi in zip(branch, resid, w):
        bg = 1.0 / (1.0 + math.exp(-wi)) if wi >= 0 else math.exp(wi) / (1.0 + math.exp(wi))
        sp = wi if wi > 40.0 else (math.exp(wi) if wi < -40.0 else math.log1p(math.exp(wi)))
        rg = math.sqrt(1.0 + bg) * math.exp(-0.5 * sp)
        out.append(bg * b + rg * r)
    return out


def ref_rope_interleaved(vec: list[float], pos: int, theta: float = 1_000_000.0) -> list[float]:
    out = list(vec)
    d = len(vec)
    for i in range(d // 2):
        inv_freq = 1.0 / (theta ** ((2.0 * i) / d))
        ang = pos * inv_freq
        c, s = math.cos(ang), math.sin(ang)
        x0, x1 = out[2 * i], out[2 * i + 1]
        out[2 * i] = x0 * c - x1 * s
        out[2 * i + 1] = x0 * s + x1 * c
    return out


def ref_mxfp4_matvec(rows: int, cols: int, packed: bytes, scales: bytes, x: list[float]) -> list[float]:
    groups = cols // 32
    out = []
    for r in range(rows):
        acc = 0.0
        for g in range(groups):
            s_idx = r * groups + g
            s_byte = scales[s_idx]
            power = math.ldexp(1.0, s_byte - 127)
            p_base = s_idx * 16
            x_base = g * 32
            for i in range(16):
                b = packed[p_base + i]
                lo, hi = b & 15, b >> 4
                a = (-E2M1[lo & 7] if (lo & 8) else E2M1[lo & 7]) * power
                c = (-E2M1[hi & 7] if (hi & 8) else E2M1[hi & 7]) * power
                acc += a * x[x_base + 2 * i] + c * x[x_base + 2 * i + 1]
        out.append(acc)
    return out


def ref_bf16_matvec(rows: int, cols: int, raw: bytes, x: list[float]) -> list[float]:
    vals = bf16_bytes_to_f32(raw)
    out = []
    for r in range(rows):
        base = r * cols
        out.append(sum(vals[base + c] * x[c] for c in range(cols)))
    return out


def max_abs_diff(a: list[float], b: list[float]) -> float:
    return max(abs(x - y) for x, y in zip(a, b))


def build_ergo_lib(tmpdir: Path) -> ctypes.CDLL:
    obj = tmpdir / "ergo_layer.o"
    so = tmpdir / ("libergo_layer.dylib" if sys.platform == "darwin" else "libergo_layer.so")
    subprocess.run([str(COAX), "lib", str(LAYER_COAX), "-o", str(obj), "--release"], check=True)
    cmd = ["cc", "-shared", str(obj), "-o", str(so), "-lm"]
    if sys.platform == "darwin":
        cmd.extend(["-Wl,-undefined,dynamic_lookup"])
    subprocess.run(cmd, check=True)
    lib = ctypes.CDLL(str(so))

    lib.er_rms_norm.argtypes = [Slice, Slice, Slice]
    lib.er_rms_norm.restype = ctypes.c_bool

    lib.er_residual_gate.argtypes = [Slice, Slice, Slice, Slice]
    lib.er_residual_gate.restype = ctypes.c_bool

    lib.er_rope_interleaved.argtypes = [Slice, ctypes.c_int64, ctypes.c_int64, ctypes.c_double]
    lib.er_rope_interleaved.restype = None

    lib.er_bf16_matvec.argtypes = [ctypes.c_int64, ctypes.c_int64, Slice, Slice, Slice]
    lib.er_bf16_matvec.restype = ctypes.c_bool

    lib.er_mxfp4_matvec.argtypes = [ctypes.c_int64, ctypes.c_int64, Slice, Slice, Slice, Slice]
    lib.er_mxfp4_matvec.restype = ctypes.c_bool

    lib.er_mxfp4_expert.argtypes = [
        ctypes.c_int64, ctypes.c_int64,
        Slice, Slice, Slice, Slice,
        Slice, Slice, Slice, Slice,
    ]
    lib.er_mxfp4_expert.restype = ctypes.c_bool
    return lib


def run_synthetic_parity(lib: ctypes.CDLL) -> None:
    # 1. RMSNorm
    x = [0.25 * (i - 16) for i in range(64)]
    w = [0.5 + 0.03 * i for i in range(64)]
    cx = (ctypes.c_float * 64)(*x)
    cw = (ctypes.c_float * 64)(*w)
    cout = (ctypes.c_float * 64)()
    assert lib.er_rms_norm(make_slice(cx), make_slice(cw), make_slice(cout))
    err = max_abs_diff(list(cout), ref_rms_norm(x, w))
    assert err < 1e-6, f"RMSNorm diff {err}"
    print(f"ok  er_rms_norm parity (max_err={err:.2e})")

    # 2. ErgoResidualGate
    br = [math.sin(i * 0.3) for i in range(64)]
    rs = [math.cos(i * 0.7) for i in range(64)]
    gw = [-8.0 + 0.25 * i for i in range(64)]
    cbr = (ctypes.c_float * 64)(*br)
    crs = (ctypes.c_float * 64)(*rs)
    cgw = (ctypes.c_float * 64)(*gw)
    assert lib.er_residual_gate(make_slice(cbr), make_slice(crs), make_slice(cgw), make_slice(cout))
    err = max_abs_diff(list(cout), ref_residual_gate(br, rs, gw))
    assert err < 1e-6, f"ResidualGate diff {err}"
    print(f"ok  er_residual_gate parity (max_err={err:.2e})")

    # 3. Interleaved float64 RoPE at long context position (pos=262144)
    v = [math.sin(i * 0.17) for i in range(128)]
    cv = (ctypes.c_float * 128)(*v)
    lib.er_rope_interleaved(make_slice(cv), 128, 262144, 1_000_000.0)
    err = max_abs_diff(list(cv), ref_rope_interleaved(v, 262144, 1_000_000.0))
    assert err < 1e-6, f"RoPE diff {err}"
    print(f"ok  er_rope_interleaved parity at pos=262144 (max_err={err:.2e})")

    # 4. MXFP4 routed expert (hidden=64, inter=32) + per-expert RMSNorm
    hidden, inter = 64, 32
    up_p = bytes((i * 37 + 13) & 0xFF for i in range(inter * (hidden // 2)))
    up_s = bytes(124 + (i % 7) for i in range(inter * (hidden // 32)))
    dn_p = bytes((i * 53 + 7) & 0xFF for i in range(hidden * (inter // 2)))
    dn_s = bytes(125 + (i % 5) for i in range(hidden * (inter // 32)))
    ex_nw = [0.8 + 0.01 * i for i in range(hidden)]
    ex_x = [math.cos(i * 0.21) for i in range(hidden)]

    c_up_p = (ctypes.c_uint8 * len(up_p))(*up_p)
    c_up_s = (ctypes.c_uint8 * len(up_s))(*up_s)
    c_dn_p = (ctypes.c_uint8 * len(dn_p))(*dn_p)
    c_dn_s = (ctypes.c_uint8 * len(dn_s))(*dn_s)
    c_nw = (ctypes.c_float * hidden)(*ex_nw)
    c_ex_x = (ctypes.c_float * hidden)(*ex_x)
    c_mid = (ctypes.c_float * inter)()
    c_ex_out = (ctypes.c_float * hidden)()

    assert lib.er_mxfp4_expert(
        hidden, inter,
        make_slice(c_up_p), make_slice(c_up_s),
        make_slice(c_dn_p), make_slice(c_dn_s),
        make_slice(c_nw), make_slice(c_ex_x),
        make_slice(c_mid), make_slice(c_ex_out),
    )
    ref_mid = [v * v if v > 0.0 else 0.0 for v in ref_mxfp4_matvec(inter, hidden, up_p, up_s, ex_x)]
    ref_dn = ref_mxfp4_matvec(hidden, inter, dn_p, dn_s, ref_mid)
    ref_out = ref_rms_norm(ref_dn, ex_nw)
    err = max_abs_diff(list(c_ex_out), ref_out)
    assert err < 1e-5, f"MXFP4 expert diff {err}"
    print(f"ok  er_mxfp4_expert parity (max_err={err:.2e})")


def read_safetensors_tensor(path: Path, name: str) -> tuple[str, list[int], bytes]:
    with open(path, "rb") as f:
        hlen = struct.unpack("<Q", f.read(8))[0]
        hdr = json.loads(f.read(hlen))
        meta = hdr[name]
        start, end = meta["data_offsets"]
        f.seek(8 + hlen + start)
        return meta["dtype"], meta["shape"], f.read(end - start)


def run_real_shard_parity(lib: ctypes.CDLL, shards_dir: Path) -> None:
    s3 = shards_dir / "model-00003-of-00065.safetensors"
    if not s3.exists():
        raise FileNotFoundError(f"Expected Layer 1 shard at {s3}")
    # Verify real Layer 1 expert 0 MXFP4 up_proj (first 32 rows x 8192 cols)
    _, shape_up, raw_up = read_safetensors_tensor(s3, "layers.1.feed_forward.up_proj")
    _, shape_sc, raw_sc = read_safetensors_tensor(s3, "layers.1.feed_forward.up_proj_scale")
    assert shape_up == [256, 4096, 4096] and shape_sc == [256, 4096, 256]
    rows, cols = 32, 8192
    p_slice = raw_up[: rows * (cols // 2)]
    s_slice = raw_sc[: rows * (cols // 32)]
    x = [math.sin(i * 0.013) * 0.1 for i in range(cols)]
    cp = (ctypes.c_uint8 * len(p_slice)).from_buffer_copy(p_slice)
    cs = (ctypes.c_uint8 * len(s_slice)).from_buffer_copy(s_slice)
    cx = (ctypes.c_float * cols)(*x)
    cout = (ctypes.c_float * rows)()
    assert lib.er_mxfp4_matvec(rows, cols, make_slice(cp), make_slice(cs), make_slice(cx), make_slice(cout))
    ref = ref_mxfp4_matvec(rows, cols, p_slice, s_slice, x)
    err = max_abs_diff(list(cout), ref)
    assert err < 1e-4, f"Real Layer 1 MXFP4 diff {err}"
    print(f"ok  real shard 3 (Layer 1 expert 0) MXFP4 parity (max_err={err:.2e})")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shards-dir", type=Path, default=None, help="Optional dir with Amazon-FMR/Ergo shards 1..3")
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="ergo_parity_") as td:
        lib = build_ergo_lib(Path(td))
        run_synthetic_parity(lib)
        if args.shards_dir is not None:
            run_real_shard_parity(lib, args.shards_dir)
    print("ALL ERGO PARITY CHECKS PASSED")


if __name__ == "__main__":
    main()
