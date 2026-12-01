#!/usr/bin/env python3
# Firm reason: 2 (thin CLI wrapper around tokenizer.json + psionic-ergo-infer to encode prompts and decode generated Ergo token IDs)
"""Encode a prompt with Amazon-FMR/Ergo's tokenizer.json, run psionic-ergo-infer,
and stream decoded text live."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def load_vocab(tokenizer_json: Path) -> tuple[dict[str, int], dict[int, str]]:
    data = json.loads(tokenizer_json.read_text(encoding="utf-8"))
    vocab = dict(data["model"]["vocab"])
    for tok in data.get("added_tokens", []):
        vocab[tok["content"]] = tok["id"]
    id_to_tok = {i: t for t, i in vocab.items()}
    return vocab, id_to_tok


def decode_token(tok: str) -> str:
    # SentencePiece / Metaspace uses U+2581 (▁) for leading space; byte tokens <0xXX>
    if tok.startswith("<0x") and tok.endswith(">") and len(tok) == 6:
        return bytes([int(tok[3:5], 16)]).decode("utf-8", errors="replace")
    return tok.replace("\u2581", " ").replace("Ġ", " ").replace("Ċ", "\n")


def greedy_encode(text: str, vocab: dict[str, int]) -> list[int]:
    # Minimal greedy longest-match encoder (works with zero external deps)
    ids = [2]  # <bos>
    norm = text.replace(" ", "\u2581")
    if "\u2581" not in vocab and "Ġ" in vocab:
        norm = text.replace(" ", "Ġ").replace("\n", "Ċ")
    i = 0
    n = len(norm)
    while i < n:
        matched = None
        for end in range(min(n, i + 32), i, -1):
            sub = norm[i:end]
            if sub in vocab:
                matched = vocab[sub]
                i = end
                break
        if matched is not None:
            ids.append(matched)
        else:
            b = norm[i].encode("utf-8")
            for byte in b:
                bt = f"<0x{byte:02X}>"
                if bt in vocab:
                    ids.append(vocab[bt])
            i += 1
    return ids


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", required=True, help="Path to psionic-ergo-infer binary")
    ap.add_argument("--model-dir", required=True, help="Path to Amazon-FMR/Ergo directory")
    ap.add_argument("--prompt", default="User<ctrl0>Write a concise Python function fib(n) that returns the nth Fibonacci number.<ctrl100>\nAssistant<ctrl0>")
    ap.add_argument("--tokens", default=None, help="Optional explicit comma-separated token IDs")
    ap.add_argument("--max-new", type=int, default=32)
    ap.add_argument("--threads", type=int, default=128)
    args = ap.parse_args()

    model_dir = Path(args.model_dir)
    hf_tok = None
    try:
        from tokenizers import Tokenizer  # type: ignore
        hf_tok = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
    except Exception:
        hf_tok = None

    vocab, id_to_tok = ({}, {}) if hf_tok is not None else load_vocab(model_dir / "tokenizer.json")
    if args.tokens:
        tok_str = args.tokens
    else:
        ids = hf_tok.encode(args.prompt).ids if hf_tok is not None else greedy_encode(args.prompt, vocab)
        tok_str = ",".join(str(x) for x in ids)
        print(f"[ergo_chat] encoded {len(ids)} tokens: {ids}", file=sys.stderr)

    proc = subprocess.Popen(
        [args.bin, "--model-dir", str(model_dir), "--tokens", tok_str, "--max-new", str(args.max_new), "--threads", str(args.threads)],
        stdout=subprocess.PIPE,
        stderr=sys.stderr,
        text=True,
    )
    assert proc.stdout is not None
    out_ids = []
    for line in proc.stdout:
        line = line.strip()
        if line.startswith("TOKEN "):
            parts = line.split()
            tid = int(parts[1])
            out_ids.append(tid)
            if hf_tok is not None:
                piece = hf_tok.decode([tid], skip_special_tokens=False)
            else:
                piece = decode_token(id_to_tok.get(tid, f"<{tid}>"))
            sys.stdout.write(piece)
            sys.stdout.flush()
    proc.wait()
    print(f"\n[ergo_chat] output token IDs: {out_ids}", file=sys.stderr)
    sys.exit(proc.returncode)


if __name__ == "__main__":
    main()
