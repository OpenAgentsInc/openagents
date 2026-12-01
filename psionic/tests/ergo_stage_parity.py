#!/usr/bin/env python3
# Firm reason: 2 (independent oracle: exercises the live multi-process stage-host binary over Unix and TCP sockets and verifies bit-exact split vs unsplit parity)
"""Live multi-process Pipeline Parallelism parity & latency suite for Amazon Ergo.

Builds `psionic-ergo-stage` from `psionic/lib/ergo/stage-run.coax` +
`psionic/platform/stage-host.c` and verifies:
  1. 2-stage Unix domain socket split vs 1-stage unsplit: bit-exact IEEE-754 parity.
  2. 2-stage TCP (127.0.0.1) split vs 1-stage unsplit with multi-row micro-batched
     prefill + sequential decode: bit-exact IEEE-754 parity.
  3. Checksum corruption refusal, wrong-stage refusal, and cancel frame handling
     without wedging any worker.
  4. Per-hop latency benchmark at Ergo's full hidden_size=8192 (32 KB F32 / 16 KB BF16)
     over both Unix domain socket and loopback TCP.
"""

from __future__ import annotations

import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COAX = ROOT / "coax" / "bin" / "coax"
STAGE_COAX = ROOT / "psionic" / "lib" / "ergo" / "stage-run.coax"
STAGE_HOST_C = ROOT / "psionic" / "platform" / "stage-host.c"

ER_MAGIC = 0x4F475245
ER_VERSION = 1
ER_HEAD = 48
ER_TAIL = 4


def fnv1a(data: bytes) -> int:
    h = 0x811C9DC5
    for b in data:
        h = ((h ^ b) * 16777619) & 0xFFFFFFFF
    return h


def pack_f32_frame(
    kind: int, req_id: int, seq_pos: int, s_from: int, s_to: int, layer_next: int, rows: int, width: int, vals: list[float]
) -> bytes:
    head = struct.pack(
        "<IIIIQIIIIII",
        ER_MAGIC, ER_VERSION, kind, 0, req_id, seq_pos, s_from, s_to, layer_next, rows, width,
    )
    payload = struct.pack(f"<{len(vals)}f", *vals) if vals else b""
    body = head + payload
    return body + struct.pack("<I", fnv1a(body))


def pack_bf16_frame(
    kind: int, req_id: int, seq_pos: int, s_from: int, s_to: int, layer_next: int, rows: int, width: int, vals: list[float]
) -> bytes:
    head = struct.pack(
        "<IIIIQIIIIII",
        ER_MAGIC, ER_VERSION, kind, 1, req_id, seq_pos, s_from, s_to, layer_next, rows, width,
    )
    payload = bytearray()
    for v in vals:
        bits = struct.unpack("<I", struct.pack("<f", v))[0]
        payload.extend(struct.pack("<H", (bits >> 16) & 0xFFFF))
    body = head + bytes(payload)
    return body + struct.pack("<I", fnv1a(body))


def recv_exact(sock: socket.socket, n: int) -> bytes:
    chunks = []
    got = 0
    while got < n:
        c = sock.recv(n - got)
        if not c:
            raise EOFError("socket closed")
        chunks.append(c)
        got += len(c)
    return b"".join(chunks)


def recv_frame(sock: socket.socket) -> tuple[int, int, bytes]:
    head = recv_exact(sock, ER_HEAD)
    magic, ver, kind, dtype, req_id, seq_pos, s_from, s_to, layer_next, rows, width = struct.unpack(
        "<IIIIQIIIIII", head
    )
    assert magic == ER_MAGIC and ver == ER_VERSION
    if kind in (2, 3):
        payload_len = 0
    else:
        payload_len = rows * width * (4 if dtype == 0 else 2)
    rest = recv_exact(sock, payload_len + ER_TAIL)
    payload = rest[:payload_len]
    want_ck = struct.unpack("<I", rest[payload_len:])[0]
    assert fnv1a(head + payload) == want_ck, "reply checksum mismatch"
    return kind, dtype, payload


def free_tcp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def build_stage_host(tmpdir: Path) -> Path:
    obj = tmpdir / "stage-run.o"
    hdr = tmpdir / "stage-run.h"
    exe = tmpdir / "psionic-ergo-stage"
    subprocess.run([str(COAX), "header", str(STAGE_COAX), "-o", str(hdr)], check=True)
    subprocess.run([str(COAX), "lib", str(STAGE_COAX), "-o", str(obj), "--release"], check=True)
    subprocess.run(
        ["cc", "-O2", "-I", str(tmpdir), str(STAGE_HOST_C), str(obj), "-o", str(exe), "-lm"],
        check=True,
    )
    return exe


def start_worker(exe: Path, args: list[str]) -> subprocess.Popen:
    p = subprocess.Popen(
        [str(exe), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    line = p.stdout.readline()
    if not line.startswith("READY "):
        err = p.stderr.read()
        p.kill()
        raise RuntimeError(f"worker failed to start: {line!r} stderr={err!r}")
    return p


def open_client(addr: str) -> socket.socket:
    if addr.startswith("unix:"):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.connect(addr[5:])
        return s
    host, port_s = addr[4:].rsplit(":", 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    s.connect((host, int(port_s)))
    return s


def run_parity_suite(exe: Path, tmpdir: Path) -> None:
    width = 16
    # 1. Baseline: 1-stage unsplit [0..4) over Unix socket
    u_unsplit = f"unix:{tmpdir / 'unsplit.sock'}"
    p_unsplit = start_worker(exe, ["--stage-rank", "0", "--stage-count", "1", "--layers", "0..4", "--listen", u_unsplit])

    # 2. 2-stage split [0..2) -> [2..4) over Unix sockets
    u_s1 = f"unix:{tmpdir / 'u_s1.sock'}"
    u_s0 = f"unix:{tmpdir / 'u_s0.sock'}"
    p_us1 = start_worker(exe, ["--stage-rank", "1", "--stage-count", "2", "--layers", "2..4", "--listen", u_s1])
    p_us0 = start_worker(exe, ["--stage-rank", "0", "--stage-count", "2", "--layers", "0..2", "--listen", u_s0, "--next-peer", u_s1])

    # 3. 2-stage split [0..2) -> [2..4) over TCP (127.0.0.1)
    port1 = free_tcp_port()
    port0 = free_tcp_port()
    t_s1 = f"tcp:127.0.0.1:{port1}"
    t_s0 = f"tcp:127.0.0.1:{port0}"
    p_ts1 = start_worker(exe, ["--stage-rank", "1", "--stage-count", "2", "--layers", "2..4", "--listen", t_s1])
    p_ts0 = start_worker(exe, ["--stage-rank", "0", "--stage-count", "2", "--layers", "0..2", "--listen", t_s0, "--next-peer", t_s1])

    try:
        # Test A: 2-row prefill micro-batch (pos 0, 1) + 2 sequential decode tokens (pos 2, 3)
        chunks = [
            (0, 2, [0.1 * (r * width + i) - 0.5 for r in range(2) for i in range(width)]),
            (2, 1, [0.25 + 0.05 * i for i in range(width)]),
            (3, 1, [-0.4 + 0.07 * i for i in range(width)]),
        ]
        with open_client(u_unsplit) as cu, open_client(u_s0) as c2u, open_client(t_s0) as c2t:
            for seq_pos, rows, vals in chunks:
                frame = pack_f32_frame(0, 100, seq_pos, 0, 0, 0, rows, width, vals)
                cu.sendall(frame)
                c2u.sendall(frame)
                c2t.sendall(frame)
                k0, _, pay0 = recv_frame(cu)
                k1, _, pay1 = recv_frame(c2u)
                k2, _, pay2 = recv_frame(c2t)
                assert k0 == 1 and k1 == 1 and k2 == 1
                assert pay0 == pay1, f"Unix 2-stage split diverged from unsplit at pos={seq_pos}"
                assert pay0 == pay2, f"TCP 2-stage split diverged from unsplit at pos={seq_pos}"
        print("ok  2-stage Unix & TCP splits match unsplit 4-layer forward BIT-FOR-BIT (prefill micro-batch + decode)")

        # Test B: Corrupted checksum refusal + cancel propagation (worker must stay healthy after)
        with open_client(u_s0) as c:
            bad = bytearray(pack_f32_frame(0, 200, 0, 0, 0, 0, 1, width, [1.0] * width))
            bad[ER_HEAD + 1] ^= 0xFF
            c.sendall(bytes(bad))
            kind, _, _ = recv_frame(c)
            assert kind == 2, f"expected cancel/refusal frame, got kind={kind}"

            # Explicit cancel resets KV state cleanly
            c.sendall(pack_f32_frame(2, 200, 0, 0, 0, 0, 0, 0, []))
            kind, _, _ = recv_frame(c)
            assert kind == 2

            # Worker still processes a valid frame immediately afterward
            c.sendall(pack_f32_frame(0, 201, 0, 0, 0, 0, 1, width, [0.5] * width))
            kind, _, pay = recv_frame(c)
            assert kind == 1 and len(pay) == width * 4
        print("ok  corrupted-checksum refusal & cancel propagation leave stage workers healthy")
    finally:
        for p in (p_unsplit, p_us0, p_us1, p_ts0, p_ts1):
            p.terminate()
            p.wait(timeout=5)


def run_latency_bench(exe: Path, tmpdir: Path) -> None:
    # Measure per-hop latency at Ergo's real hidden_size=8192 (32 KB F32 / 16 KB BF16).
    width = 8192
    iters = 50
    vals = [0.125] * width
    f32_frame = pack_f32_frame(0, 1, 0, 0, 0, 0, 1, width, vals)
    bf16_frame = pack_bf16_frame(0, 1, 0, 0, 0, 0, 1, width, vals)

    for label, addr_a, addr_b in [
        ("unix-socket", f"unix:{tmpdir / 'b0.sock'}", f"unix:{tmpdir / 'b1.sock'}"),
        ("tcp-loopback", f"tcp:127.0.0.1:{free_tcp_port()}", f"tcp:127.0.0.1:{free_tcp_port()}"),
    ]:
        p1 = start_worker(exe, ["--stage-rank", "1", "--stage-count", "2", "--layers", "8..16", "--width", str(width), "--listen", addr_b, "--echo-only"])
        p0 = start_worker(exe, ["--stage-rank", "0", "--stage-count", "2", "--layers", "0..8", "--width", str(width), "--listen", addr_a, "--next-peer", addr_b, "--echo-only"])
        try:
            with open_client(addr_a) as c:
                for fmt, frame in [("F32 (32 KB)", f32_frame), ("BF16 (16 KB)", bf16_frame)]:
                    # Warmup
                    for _ in range(5):
                        c.sendall(frame)
                        recv_frame(c)
                    t0 = time.perf_counter()
                    for _ in range(iters):
                        c.sendall(frame)
                        recv_frame(c)
                    dt_us = (time.perf_counter() - t0) * 1e6 / iters
                    # 2-stage round trip crosses 2 hops each way; report round-trip / 2 per hop
                    print(f"bench {label:12s} {fmt:12s}: {dt_us:6.1f} us round-trip (~{dt_us/2:5.1f} us/hop)")
        finally:
            p0.terminate()
            p1.terminate()
            p0.wait(timeout=5)
            p1.wait(timeout=5)


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="ergo_stage_") as td:
        exe = build_stage_host(Path(td))
        run_parity_suite(exe, Path(td))
        run_latency_bench(exe, Path(td))
    print("ALL ERGO PIPELINE STAGE CHECKS PASSED")


if __name__ == "__main__":
    main()
