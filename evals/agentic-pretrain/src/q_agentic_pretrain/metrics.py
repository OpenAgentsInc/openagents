"""q-agentic-eval: Raw PPL vs. AgenticPPL (obsgain-easy 2-bit cap), AgenticBPB, c2_bpb_full & Closing Log-Odds."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable, Sequence

import numpy as np
import torch
import torch.nn.functional as F

from .data import (
    ROLE_C1_UNSEEN_ARG,
    ROLE_C2_COPIED_ARG,
    ROLE_C3_EXEC_CALL,
    ROLE_C4_CLOSING_DELIM,
    ROLE_C6_THINK,
    ROLE_C9_STDOUT,
    AnnotatedTrace,
)

LN2 = math.log(2.0)


@dataclass
class AgenticEvalReport:
    model_name: str
    n_traces: int
    raw_full_bpb: float
    raw_full_ppl: float
    stdout_c9_bpb: float
    agentic_ppl_obsgain: float
    agentic_bpb_tool_args: float
    copied_arg_bpb: float
    unseen_arg_bpb: float
    c2_bpb_full: float
    mean_closing_log_odds_nats: float
    obs_gain_selected_byte_share: float
    causal_max_diff: float
    roundtrip_ok: bool
    offsets_ok: bool

    def to_dict(self) -> dict[str, object]:
        return {
            "model_name": self.model_name,
            "n_traces": self.n_traces,
            "raw_full_bpb": round(self.raw_full_bpb, 4),
            "raw_full_ppl": round(self.raw_full_ppl, 3),
            "stdout_c9_bpb": round(self.stdout_c9_bpb, 4),
            "agentic_ppl_obsgain": round(self.agentic_ppl_obsgain, 3),
            "agentic_bpb_tool_args": round(self.agentic_bpb_tool_args, 4),
            "copied_arg_bpb": round(self.copied_arg_bpb, 4),
            "unseen_arg_bpb": round(self.unseen_arg_bpb, 4),
            "c2_bpb_full": round(self.c2_bpb_full, 4),
            "mean_closing_log_odds_nats": round(self.mean_closing_log_odds_nats, 3),
            "obs_gain_selected_byte_share": round(self.obs_gain_selected_byte_share, 4),
            "causal_max_diff": round(self.causal_max_diff, 6),
            "roundtrip_ok": self.roundtrip_ok,
            "offsets_ok": self.offsets_ok,
        }


def encode_hf_with_byte_offsets(hf_tok, text: str) -> tuple[list[int], list[tuple[int, int]]]:
    """Encode using any HuggingFace `tokenizers.Tokenizer` with exact UTF-8 byte offsets."""
    enc = hf_tok.encode(text, add_special_tokens=False)
    if text.isascii():
        return list(enc.ids), list(enc.offsets)
    char_to_byte = [0] * (len(text) + 1)
    b_cur = 0
    for idx, ch in enumerate(text):
        char_to_byte[idx] = b_cur
        b_cur += 1 if ord(ch) < 128 else len(ch.encode("utf-8"))
    char_to_byte[len(text)] = b_cur
    offsets = [(char_to_byte[c0], char_to_byte[c1]) for (c0, c1) in enc.offsets]
    return list(enc.ids), offsets


def _byte_role_array(total_bytes: int, spans: list[tuple[int, int, int]]) -> np.ndarray:
    roles = np.zeros(total_bytes, dtype=np.int16)
    for b0, b1, r in spans:
        b0_c = max(0, min(total_bytes, b0))
        b1_c = max(b0_c, min(total_bytes, b1))
        roles[b0_c:b1_c] = r
    return roles


def token_weights_from_spans(
    total_bytes: int,
    spans: list[tuple[int, int, int]],
    offsets: list[tuple[int, int]],
    role_weights: dict[int, float],
) -> list[float]:
    """Vectorized O(N) prefix-sum computation of exact byte-overlap-averaged role weights."""
    if not offsets or total_bytes <= 0:
        return [0.0] * len(offsets)
    roles = _byte_role_array(total_bytes, spans)
    lut = np.full(16, 0.05, dtype=np.float64)
    for k, v in role_weights.items():
        if 0 <= int(k) < 16:
            lut[int(k)] = float(v)
    byte_w = lut[roles]
    prefix = np.empty(total_bytes + 1, dtype=np.float64)
    prefix[0] = 0.0
    np.cumsum(byte_w, out=prefix[1:])

    off_arr = np.asarray(offsets, dtype=np.int64)
    b0 = np.clip(off_arr[:, 0], 0, total_bytes)
    b1 = np.clip(off_arr[:, 1], 0, total_bytes)
    lens = b1 - b0
    sums = prefix[b1] - prefix[b0]
    out = np.where(lens > 0, sums / np.maximum(1, lens), 0.0)
    return out.tolist()


@torch.no_grad()
def _score_token_bits_and_closing_odds(
    forward_fn: Callable[[torch.Tensor], torch.Tensor],
    ids: list[int],
    offsets: list[tuple[int, int]],
    total_bytes: int,
    closing_ids: Sequence[int],
    max_seq_len: int,
    device: torch.device | str,
) -> tuple[np.ndarray, list[tuple[int, float]]]:
    """Return per-UTF8-byte bit loss array and list of (byte_pos, closing_log_odds_nats)."""
    byte_bits = np.zeros(total_bytes, dtype=np.float64)
    closing_records: list[tuple[int, float]] = []
    if len(ids) < 2:
        return byte_bits, closing_records

    ids_trunc = ids[:max_seq_len]
    off_trunc = offsets[:max_seq_len]
    inp = torch.tensor([ids_trunc[:-1]], dtype=torch.long, device=device)
    tgt = torch.tensor(ids_trunc[1:], dtype=torch.long, device=device)
    logits = forward_fn(inp)[0]  # [T-1, V] fp32
    nll_nats = F.cross_entropy(logits.float(), tgt, reduction="none").cpu().numpy()

    closing_set = set(int(c) for c in closing_ids)
    close_idx_tensor = torch.tensor(sorted(closing_set), dtype=torch.long, device=logits.device) if closing_set else None

    for pos, (tok_id, nats) in enumerate(zip(ids_trunc[1:], nll_nats)):
        b0, b1 = off_trunc[pos + 1]
        bits = float(nats) / LN2
        if b1 > b0 and b1 <= total_bytes:
            # Uniformly distribute token bits across its UTF-8 bytes so capped & uncapped sums stay byte-invariant.
            byte_bits[b0:b1] += bits / (b1 - b0)
        if close_idx_tensor is not None and int(tok_id) in closing_set:
            row = logits[pos].float()
            z_close = float(torch.logsumexp(row[close_idx_tensor], dim=0).item())
            mask = torch.ones_like(row, dtype=torch.bool)
            mask[close_idx_tensor] = False
            z_other = float(row[mask].max().item())
            closing_records.append((b0, z_close - z_other))

    return byte_bits, closing_records


@torch.no_grad()
def verify_future_causality(
    forward_fn: Callable[[torch.Tensor], torch.Tensor],
    sample_ids: list[int],
    vocab_size: int,
    device: torch.device | str,
) -> float:
    """Anti-cheat `causal_check`: perturbing future tokens > pivot must leave prefix logits <= pivot invariant."""
    seq = sample_ids[: min(len(sample_ids), 128)]
    if len(seq) < 16:
        seq = list(range(2, 34))
    pivot = len(seq) // 2
    a = torch.tensor([seq], dtype=torch.long, device=device)
    b_seq = list(seq)
    for j in range(pivot + 1, len(b_seq)):
        b_seq[j] = (b_seq[j] + 17) % max(8, vocab_size - 4) + 2
    b = torch.tensor([b_seq], dtype=torch.long, device=device)
    logits_a = forward_fn(a)[0, :pivot].float()
    logits_b = forward_fn(b)[0, :pivot].float()
    return float((logits_a - logits_b).abs().max().item())


def compute_reference_obsgain_masks(
    traces: Sequence[AnnotatedTrace],
    encode_fn: Callable[[str], tuple[list[int], list[tuple[int, int]]]],
    ref_forward_fn: Callable[[torch.Tensor], torch.Tensor],
    max_seq_len: int,
    device: torch.device | str,
) -> list[list[tuple[int, int]]]:
    """Compute frozen reference observation-gain byte ranges (gain > 0.5 bits & full <= 4.0 bits) on tool args."""
    selected_ranges_per_trace: list[list[tuple[int, int]]] = []
    arg_roles = {ROLE_C1_UNSEEN_ARG, ROLE_C2_COPIED_ARG, ROLE_C3_EXEC_CALL}

    for tr in traces:
        full_utf8 = tr.text.encode("utf-8")
        mask_utf8 = tr.masked_text.encode("utf-8")
        f_ids, f_off = encode_fn(tr.text)
        m_ids, m_off = encode_fn(tr.masked_text)

        f_bits, _ = _score_token_bits_and_closing_odds(
            ref_forward_fn, f_ids, f_off, len(full_utf8), (), max_seq_len, device
        )
        m_bits, _ = _score_token_bits_and_closing_odds(
            ref_forward_fn, m_ids, m_off, len(mask_utf8), (), max_seq_len, device
        )

        # Align matching tool-arg spans in order between full_spans and masked_spans
        f_arg_spans = [(b0, b1) for b0, b1, r in tr.spans if r in arg_roles]
        m_arg_spans = [(b0, b1) for b0, b1, r in tr.masked_spans if r in arg_roles]
        trace_sel: list[tuple[int, int]] = []

        max_covered_byte = f_off[min(len(f_off) - 1, max_seq_len - 1)][1] if f_off else 0
        for (fb0, fb1), (mb0, mb1) in zip(f_arg_spans, m_arg_spans):
            if fb1 > max_covered_byte or (fb1 - fb0) != (mb1 - mb0) or (fb1 - fb0) < 2:
                continue
            full_sl = f_bits[fb0:fb1]
            mask_sl = m_bits[mb0:mb1]
            # Smooth in 4-byte chunks so BPE boundary differences average cleanly
            chunk = 4
            cur_start: int | None = None
            for off in range(0, fb1 - fb0, chunk):
                end_off = min(fb1 - fb0, off + chunk)
                f_mean = float(full_sl[off:end_off].mean())
                m_mean = float(mask_sl[off:end_off].mean())
                # Exact #authority q_agentic_obs_gain_admit rule: full <= 4.0 bits & (masked - full) > 0.5 bits
                admit = (0.0 <= f_mean <= 4.0) and ((m_mean - f_mean) > 0.5)
                if admit and cur_start is None:
                    cur_start = fb0 + off
                elif not admit and cur_start is not None:
                    trace_sel.append((cur_start, fb0 + off))
                    cur_start = None
            if cur_start is not None:
                trace_sel.append((cur_start, fb1))

        # Fallback if reference model is untrained/flat on a short trace: use copied-arg spans (`ROLE_C2_COPIED_ARG`)
        if not trace_sel:
            trace_sel = [
                (b0, b1)
                for b0, b1, r in tr.spans
                if r == ROLE_C2_COPIED_ARG and b1 <= max_covered_byte and (b1 - b0) >= 2
            ]
        selected_ranges_per_trace.append(trace_sel)

    return selected_ranges_per_trace


def evaluate_model_agentic_suite(
    *,
    model_name: str,
    traces: Sequence[AnnotatedTrace],
    encode_fn: Callable[[str], tuple[list[int], list[tuple[int, int]]]],
    verify_tok_fn: Callable[[str], tuple[bool, bool]],
    forward_fn: Callable[[torch.Tensor], torch.Tensor],
    vocab_size: int,
    closing_ids: Sequence[int],
    obsgain_ranges: Sequence[Sequence[tuple[int, int]]],
    max_seq_len: int = 1024,
    device: torch.device | str = "cpu",
) -> AgenticEvalReport:
    """Run full q-agentic-eval over held-out multi-turn traces."""
    raw_bits_sum = 0.0
    raw_bytes_sum = 0
    stdout_bits_sum = 0.0
    stdout_bytes_sum = 0
    arg_bits_sum = 0.0
    arg_bytes_sum = 0
    copied_bits_sum = 0.0
    copied_bytes_sum = 0
    unseen_bits_sum = 0.0
    unseen_bytes_sum = 0
    think_bits_sum = 0.0
    think_bytes_sum = 0
    obsgain_sel_bytes = 0

    traj_capped_losses: list[float] = []
    closing_odds_list: list[float] = []
    all_roundtrip_ok = True
    all_offsets_ok = True

    sample_ids_for_causal: list[int] = []

    for idx, tr in enumerate(traces):
        if idx < 8:
            rt_ok, off_ok = verify_tok_fn(tr.text)
            all_roundtrip_ok = all_roundtrip_ok and rt_ok
            all_offsets_ok = all_offsets_ok and off_ok

        utf8_bytes = tr.text.encode("utf-8")
        ids, offsets = encode_fn(tr.text)
        if not sample_ids_for_causal and len(ids) >= 32:
            sample_ids_for_causal = ids

        covered_bytes = offsets[min(len(offsets) - 1, max_seq_len - 1)][1] if len(offsets) >= 2 else 0
        if covered_bytes <= 16:
            continue

        byte_bits, close_recs = _score_token_bits_and_closing_odds(
            forward_fn, ids, offsets, len(utf8_bytes), closing_ids, max_seq_len, device
        )
        roles = _byte_role_array(len(utf8_bytes), tr.spans)[:covered_bytes]
        b_bits = byte_bits[:covered_bytes]

        # Skip position 0 token bytes which have no causal prediction
        first_pred_b0 = offsets[1][0] if len(offsets) > 1 else 0
        roles = roles[first_pred_b0:]
        b_bits = b_bits[first_pred_b0:]

        raw_bits_sum += float(b_bits.sum())
        raw_bytes_sum += len(b_bits)

        m_stdout = roles == ROLE_C9_STDOUT
        stdout_bits_sum += float(b_bits[m_stdout].sum())
        stdout_bytes_sum += int(m_stdout.sum())

        m_copied = roles == ROLE_C2_COPIED_ARG
        copied_bits_sum += float(b_bits[m_copied].sum())
        copied_bytes_sum += int(m_copied.sum())

        m_unseen = roles == ROLE_C1_UNSEEN_ARG
        unseen_bits_sum += float(b_bits[m_unseen].sum())
        unseen_bytes_sum += int(m_unseen.sum())

        m_args = m_copied | m_unseen | (roles == ROLE_C3_EXEC_CALL)
        arg_bits_sum += float(b_bits[m_args].sum())
        arg_bytes_sum += int(m_args.sum())

        m_think = roles == ROLE_C6_THINK
        think_bits_sum += float(b_bits[m_think].sum())
        think_bytes_sum += int(m_think.sum())

        for b_pos, log_odds in close_recs:
            if b_pos < covered_bytes and roles[max(0, b_pos - first_pred_b0)] == ROLE_C4_CLOSING_DELIM:
                closing_odds_list.append(log_odds)

        # AgenticPPL 2.0-bit byte/token & 2.0-bit range cap (matching #authority q_agentic_capped_span_bpb_mb)
        span_means: list[float] = []
        for sb0, sb1 in obsgain_ranges[idx]:
            if sb1 <= covered_bytes and sb0 >= first_pred_b0 and sb1 > sb0:
                sl = np.minimum(byte_bits[sb0:sb1], 2.0)
                span_means.append(min(2.0, float(sl.mean())))
                obsgain_sel_bytes += sb1 - sb0
        if span_means:
            traj_capped_losses.append(float(np.mean(span_means)))

    causal_diff = verify_future_causality(forward_fn, sample_ids_for_causal, vocab_size, device)
    raw_bpb = raw_bits_sum / max(1, raw_bytes_sum)
    mean_obsgain_bits = float(np.mean(traj_capped_losses)) if traj_capped_losses else 2.0
    c2_num = arg_bits_sum + 0.1 * think_bits_sum
    c2_den = max(1.0, arg_bytes_sum + 0.1 * think_bytes_sum)

    return AgenticEvalReport(
        model_name=model_name,
        n_traces=len(traces),
        raw_full_bpb=raw_bpb,
        raw_full_ppl=2.0 ** min(12.0, raw_bpb),
        stdout_c9_bpb=stdout_bits_sum / max(1, stdout_bytes_sum),
        agentic_ppl_obsgain=2.0 ** mean_obsgain_bits,
        agentic_bpb_tool_args=arg_bits_sum / max(1, arg_bytes_sum),
        copied_arg_bpb=copied_bits_sum / max(1, copied_bytes_sum),
        unseen_arg_bpb=unseen_bits_sum / max(1, unseen_bytes_sum),
        c2_bpb_full=c2_num / c2_den,
        mean_closing_log_odds_nats=float(np.mean(closing_odds_list)) if closing_odds_list else 0.0,
        obs_gain_selected_byte_share=obsgain_sel_bytes / max(1, arg_bytes_sum),
        causal_max_diff=causal_diff,
        roundtrip_ok=all_roundtrip_ok,
        offsets_ok=all_offsets_ok,
    )
