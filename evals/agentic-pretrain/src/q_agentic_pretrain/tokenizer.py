"""CopyTikTok byte-level BPE tokenizer + DualSurface lexical slice indexers."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence

import torch
from tokenizers import Tokenizer, decoders, models, pre_tokenizers, trainers

SPECIAL_TOKENS: list[str] = [
    "<|pad|>",
    "<|eos|>",
    "<trajectory_meta",
    "<step_zero_briefing>",
    "</step_zero_briefing>",
    "<user_prompt>",
    "</user_prompt>",
    "<think>",
    "</think>",
    "<tool_call>",
    "</tool_call>",
    "<function=",
    "</function>",
    "<parameter=",
    "</parameter>",
    "<exec_call",
    "</exec_call>",
    "<exec_return>",
    "</exec_return>",
    "<tool_response>",
    "</tool_response>",
]

CLOSING_DELIM_STRINGS: tuple[str, ...] = (
    "</parameter>",
    "</function>",
    "</tool_call>",
    "</exec_call>",
)

_DIGIT_RE = re.compile(r"\d")


@dataclass(frozen=True)
class LexicalSurfaceMaps:
    """Deterministic DualSurface group IDs per vocabulary token."""

    vocab_size: int
    n_stem: int
    n_prefix3: int
    n_suffix3: int
    stem_ids: torch.Tensor      # [V] int64
    prefix3_ids: torch.Tensor   # [V] int64
    suffix3_ids: torch.Tensor   # [V] int64
    closing_token_ids: tuple[int, ...]


class CopyTikTokTokenizer:
    """Byte-level BPE tokenizer with UTF-8 lossless round-trip, byte offsets, and DualSurface maps."""

    def __init__(self, backend: Tokenizer) -> None:
        self.backend = backend
        self.pad_id = int(backend.token_to_id("<|pad|>") or 0)
        self.eos_id = int(backend.token_to_id("<|eos|>") or 1)
        self.vocab_size = int(backend.get_vocab_size())
        self.surface = self._build_surface_maps()

    @classmethod
    def train_from_iterator(
        cls,
        texts: Iterable[str],
        vocab_size: int = 8192,
        min_frequency: int = 2,
    ) -> "CopyTikTokTokenizer":
        tok = Tokenizer(models.BPE(byte_fallback=False))
        tok.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False, use_regex=True)
        tok.decoder = decoders.ByteLevel()
        trainer = trainers.BpeTrainer(
            vocab_size=vocab_size,
            min_frequency=min_frequency,
            special_tokens=SPECIAL_TOKENS,
            initial_alphabet=pre_tokenizers.ByteLevel.alphabet(),
            show_progress=False,
        )
        tok.train_from_iterator(texts, trainer=trainer)
        return cls(tok)

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.backend.save(str(path))

    @classmethod
    def load(cls, path: Path) -> "CopyTikTokTokenizer":
        return cls(Tokenizer.from_file(str(path)))

    def encode_with_byte_offsets(self, text: str) -> tuple[list[int], list[tuple[int, int]]]:
        """Return (token_ids, utf8_byte_offsets) for exact byte-span loss weighting & BPB."""
        enc = self.backend.encode(text, add_special_tokens=False)
        if text.isascii():
            return list(enc.ids), list(enc.offsets)
        char_to_byte = [0] * (len(text) + 1)
        b_cursor = 0
        for idx, ch in enumerate(text):
            char_to_byte[idx] = b_cursor
            b_cursor += 1 if ord(ch) < 128 else len(ch.encode("utf-8"))
        char_to_byte[len(text)] = b_cursor
        byte_offsets = [(char_to_byte[c0], char_to_byte[c1]) for (c0, c1) in enc.offsets]
        return list(enc.ids), byte_offsets

    def decode(self, ids: Sequence[int]) -> str:
        return self.backend.decode(list(ids), skip_special_tokens=False)

    def verify_roundtrip_and_offsets(self, text: str) -> tuple[bool, bool]:
        """Anti-cheat checks mirroring #authority runtime/agent/q_agentic_bpb.coax."""
        ids, offsets = self.encode_with_byte_offsets(text)
        decoded = self.decode(ids)
        roundtrip_ok = decoded == text
        total_bytes = len(text.encode("utf-8"))
        offsets_ok = True
        prev_start = 0
        for b0, b1 in offsets:
            # Sub-codepoint byte-level BPE tokens on multi-byte UTF-8 chars share the same (b0, b1) char span.
            if b0 < prev_start or b1 < b0 or b1 > total_bytes:
                offsets_ok = False
                break
            prev_start = b0
        return roundtrip_ok, offsets_ok

    def _build_surface_maps(self) -> LexicalSurfaceMaps:
        stem_map: dict[str, int] = {}
        pre_map: dict[str, int] = {}
        suf_map: dict[str, int] = {}
        stem_ids = [0] * self.vocab_size
        pre_ids = [0] * self.vocab_size
        suf_ids = [0] * self.vocab_size
        closing_ids: list[int] = []

        for vid in range(self.vocab_size):
            piece = self.decode([vid])
            if piece in CLOSING_DELIM_STRINGS:
                closing_ids.append(vid)
            norm = _DIGIT_RE.sub("#", piece.lower().strip())
            if not norm:
                norm = f"<ws:{len(piece)}>"
            stem_key = norm
            pre_key = norm[:3]
            suf_key = norm[-3:]
            stem_ids[vid] = stem_map.setdefault(stem_key, len(stem_map))
            pre_ids[vid] = pre_map.setdefault(pre_key, len(pre_map))
            suf_ids[vid] = suf_map.setdefault(suf_key, len(suf_map))

        return LexicalSurfaceMaps(
            vocab_size=self.vocab_size,
            n_stem=max(1, len(stem_map)),
            n_prefix3=max(1, len(pre_map)),
            n_suffix3=max(1, len(suf_map)),
            stem_ids=torch.tensor(stem_ids, dtype=torch.long),
            prefix3_ids=torch.tensor(pre_ids, dtype=torch.long),
            suffix3_ids=torch.tensor(suf_ids, dtype=torch.long),
            closing_token_ids=tuple(sorted(set(closing_ids))),
        )
