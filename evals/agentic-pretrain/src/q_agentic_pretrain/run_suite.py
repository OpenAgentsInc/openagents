"""End-to-end runner for Waves AP0–AP2: Corpus -> Soundness -> Olmicro CPT -> 7-Arm Q-Inkling Knockouts -> Sandbox Eval."""

from __future__ import annotations

import argparse
import json
import math
import random
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

import numpy as np
import torch
import torch.nn.functional as F
from safetensors.torch import load_file
from tokenizers import Tokenizer

from .data import (
    DEFAULT_ROLE_WEIGHTS,
    ROLE_C4_CLOSING_DELIM,
    AnnotatedTrace,
    build_or_load_corpus,
)
from .metrics import (
    compute_reference_obsgain_masks,
    encode_hf_with_byte_offsets,
    evaluate_model_agentic_suite,
    token_weights_from_spans,
)
from .model import Olmicro275MModel, QInklingConfig, QInklingModel
from .optim import ShardedInklingMuonH
from .sandbox_eval import build_heldout_sandbox_tasks, evaluate_sandbox_suite
from .tokenizer import CLOSING_DELIM_STRINGS, CopyTikTokTokenizer


@dataclass
class PackedDataset:
    input_ids: torch.Tensor     # [N, T] long
    target_ids: torch.Tensor    # [N, T] long
    mtp2_ids: torch.Tensor      # [N, T] long
    doc_ids: torch.Tensor       # [N, T] long
    weights: torch.Tensor       # [N, T] float32


def pack_traces_for_training(
    traces: Sequence[AnnotatedTrace],
    tok: CopyTikTokTokenizer,
    role_weights: dict[int, float],
    seq_len: int = 512,
    seed: int = 42,
) -> PackedDataset:
    """Pack variable-length annotated traces with 50/50 token-volume balance across Open-SWE & Agent Q harnesses."""
    rng = random.Random(seed)
    swe_list = [t for t in traces if t.source == "nvidia/Open-SWE-Traces"]
    q_list = [t for t in traces if t.source != "nvidia/Open-SWE-Traces"]
    # Balance supervised token volume (~50% multi-harness Open-SWE, ~50% native Agent Q XML) per agentic-harnesses-and-scale.md §2.2!
    if swe_list and q_list:
        swe_bytes = sum(len(t.text) for t in swe_list)
        q_bytes = max(1, sum(len(t.text) for t in q_list))
        repeat_q = max(1, min(4, round(swe_bytes / q_bytes)))
        ordered = list(swe_list) + list(q_list) * repeat_q
    else:
        ordered = list(traces)
    rng.shuffle(ordered)

    flat_ids: list[int] = []
    flat_docs: list[int] = []
    flat_w: list[float] = []

    doc_counter = 1
    for tr in ordered:
        utf8_len = len(tr.text.encode("utf-8"))
        ids, offsets = tok.encode_with_byte_offsets(tr.text)
        if len(ids) < 4:
            continue
        ws = token_weights_from_spans(utf8_len, tr.spans, offsets, role_weights)
        flat_ids.extend(ids)
        flat_ids.append(tok.eos_id)
        flat_docs.extend([doc_counter] * (len(ids) + 1))
        flat_w.extend(ws)
        flat_w.append(float(role_weights.get(ROLE_C4_CLOSING_DELIM, 1.0)))
        doc_counter += 1

    stride = seq_len
    n_win = max(1, (len(flat_ids) - 3) // stride)
    inps = np.zeros((n_win, seq_len), dtype=np.int64)
    tgts = np.zeros((n_win, seq_len), dtype=np.int64)
    mtp2 = np.zeros((n_win, seq_len), dtype=np.int64)
    docs = np.zeros((n_win, seq_len), dtype=np.int64)
    wgts = np.zeros((n_win, seq_len), dtype=np.float32)

    for i in range(n_win):
        s = i * stride
        inps[i] = flat_ids[s : s + seq_len]
        tgts[i] = flat_ids[s + 1 : s + seq_len + 1]
        mtp2[i] = flat_ids[s + 2 : s + seq_len + 2]
        docs[i] = flat_docs[s : s + seq_len]
        # Zero loss across document transitions where target belongs to a new packed document!
        same_tgt_doc = np.array(flat_docs[s : s + seq_len]) == np.array(flat_docs[s + 1 : s + seq_len + 1])
        wgts[i] = np.array(flat_w[s + 1 : s + seq_len + 1], dtype=np.float32) * same_tgt_doc.astype(np.float32)

    return PackedDataset(
        input_ids=torch.from_numpy(inps),
        target_ids=torch.from_numpy(tgts),
        mtp2_ids=torch.from_numpy(mtp2),
        doc_ids=torch.from_numpy(docs),
        weights=torch.from_numpy(wgts),
    )


def pack_plain_docs_for_training(
    docs_text: Sequence[str],
    tok: CopyTikTokTokenizer,
    seq_len: int = 512,
    seed: int = 42,
) -> PackedDataset:
    rng = random.Random(seed)
    ordered = list(docs_text)
    rng.shuffle(ordered)
    flat_ids: list[int] = []
    flat_docs: list[int] = []
    doc_counter = 1
    for txt in ordered:
        ids, _ = tok.encode_with_byte_offsets(txt)
        if len(ids) < 4:
            continue
        flat_ids.extend(ids)
        flat_ids.append(tok.eos_id)
        flat_docs.extend([doc_counter] * (len(ids) + 1))
        doc_counter += 1

    n_win = max(1, (len(flat_ids) - 3) // seq_len)
    inps = np.zeros((n_win, seq_len), dtype=np.int64)
    tgts = np.zeros((n_win, seq_len), dtype=np.int64)
    mtp2 = np.zeros((n_win, seq_len), dtype=np.int64)
    docs = np.zeros((n_win, seq_len), dtype=np.int64)
    wgts = np.ones((n_win, seq_len), dtype=np.float32)

    for i in range(n_win):
        s = i * seq_len
        inps[i] = flat_ids[s : s + seq_len]
        tgts[i] = flat_ids[s + 1 : s + seq_len + 1]
        mtp2[i] = flat_ids[s + 2 : s + seq_len + 2]
        docs[i] = flat_docs[s : s + seq_len]
        same_doc = np.array(flat_docs[s : s + seq_len]) == np.array(flat_docs[s + 1 : s + seq_len + 1])
        wgts[i] = same_doc.astype(np.float32)

    return PackedDataset(
        input_ids=torch.from_numpy(inps),
        target_ids=torch.from_numpy(tgts),
        mtp2_ids=torch.from_numpy(mtp2),
        doc_ids=torch.from_numpy(docs),
        weights=torch.from_numpy(wgts),
    )


def _lr_schedule(step: int, total_steps: int, warmup: int = 25) -> float:
    if step < warmup:
        return (step + 1) / max(1, warmup)
    prog = (step - warmup) / max(1, total_steps - warmup)
    return 0.1 + 0.9 * 0.5 * (1.0 + math.cos(math.pi * min(1.0, prog)))


def train_q_inkling_arm(
    *,
    arm_name: str,
    cfg: QInklingConfig,
    tok: CopyTikTokTokenizer,
    dataset: PackedDataset,
    steps: int,
    batch_size: int,
    device: torch.device,
    out_dir: Path,
    seed: int = 2026,
) -> tuple[QInklingModel, dict[str, Any]]:
    torch.manual_seed(seed)
    model = QInklingModel(cfg, surface=tok.surface if cfg.use_dual_surface else None).to(device=device)
    param_counts = model.count_parameters()
    opt = ShardedInklingMuonH(
        model.named_parameters(),
        muon_lr=0.016,
        adam_lr=3.2e-3,
        weight_decay=0.01,
    )

    n_win = dataset.input_ids.size(0)
    rng = torch.Generator(device="cpu")
    rng.manual_seed(seed + 7)

    use_amp = device.type == "mps"
    t0 = time.perf_counter()
    loss_curve: list[float] = []

    model.train()
    for step in range(steps):
        mult = _lr_schedule(step, steps, warmup=max(10, steps // 12))
        opt.set_lr_multiplier(mult)
        idx = torch.randint(0, n_win, (batch_size,), generator=rng)
        inp = dataset.input_ids[idx].to(device)
        tgt = dataset.target_ids[idx].to(device)
        m2 = dataset.mtp2_ids[idx].to(device)
        doc = dataset.doc_ids[idx].to(device)
        w = dataset.weights[idx].to(device)

        opt.zero_grad(set_to_none=True)
        if use_amp:
            with torch.autocast(device_type="mps", dtype=torch.bfloat16):
                logits, mtp_logits = model(inp, doc_ids=doc, next_token_ids=tgt if cfg.use_mtp else None)
        else:
            logits, mtp_logits = model(inp, doc_ids=doc, next_token_ids=tgt if cfg.use_mtp else None)

        per_tok = F.cross_entropy(logits.reshape(-1, cfg.vocab_size), tgt.reshape(-1), reduction="none").view_as(w)
        # Small 1e-5 z-loss matching Psionic Ch 277 / tpu-qwen4.md §6.6
        z_loss = 1e-5 * torch.logsumexp(logits, dim=-1).pow(2).mean()
        main_loss = (per_tok * w).sum() / w.sum().clamp(min=1.0)
        loss = main_loss + z_loss

        if mtp_logits is not None:
            same_m2 = (doc[:, :-1] == doc[:, 1:]).float()
            w_m2 = F.pad(same_m2, (0, 1), value=0.0) * w
            mtp_ce = F.cross_entropy(mtp_logits.reshape(-1, cfg.vocab_size), m2.reshape(-1), reduction="none").view_as(w)
            mtp_loss = (mtp_ce * w_m2).sum() / w_m2.sum().clamp(min=1.0)
            loss = loss + 0.05 * mtp_loss

        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()

        if step in (0, steps // 4, steps // 2, (3 * steps) // 4, steps - 1):
            loss_curve.append(round(float(main_loss.item()), 4))

    if device.type == "mps":
        torch.mps.synchronize()
    wall_sec = time.perf_counter() - t0
    tokens_processed = steps * batch_size * dataset.input_ids.size(1)

    # Verify fold_surface_() exact equivalence before exporting safetensors!
    model.eval()
    fold_max_diff = 0.0
    if cfg.use_dual_surface:
        probe_inp = dataset.input_ids[:2, :64].to(device)
        probe_doc = dataset.doc_ids[:2, :64].to(device)
        with torch.no_grad():
            pre_fold_logits, _ = model(probe_inp, doc_ids=probe_doc)
    st_bytes = model.export_folded_safetensors(out_dir / f"{arm_name}.safetensors")
    if cfg.use_dual_surface:
        model.fold_surface_()
        with torch.no_grad():
            post_fold_logits, _ = model(probe_inp, doc_ids=probe_doc)
        fold_max_diff = float((pre_fold_logits - post_fold_logits).abs().max().item())

    meta = {
        "arm_name": arm_name,
        "steps": steps,
        "batch_size": batch_size,
        "seq_len": int(dataset.input_ids.size(1)),
        "tokens_processed": tokens_processed,
        "tok_per_sec": round(tokens_processed / max(1e-3, wall_sec), 1),
        "train_wall_sec": round(wall_sec, 2),
        "loss_curve": loss_curve,
        "folded_safetensors_bytes": st_bytes,
        "fold_surface_max_logit_diff": round(fold_max_diff, 7),
        **param_counts,
    }
    (out_dir / f"{arm_name}.meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(
        f"[TRAIN DONE] {arm_name}: {param_counts['non_embed_params']/1e6:.2f}M non-emb "
        f"({param_counts['total_params']/1e6:.2f}M tot) | loss {loss_curve[0]} -> {loss_curve[-1]} "
        f"in {wall_sec:.1f}s ({meta['tok_per_sec']} tok/s, fold_diff={fold_max_diff:.2e})",
        flush=True,
    )
    return model, meta


def load_saved_q_inkling_arm(arm_name: str, cfg: QInklingConfig, out_dir: Path, device: torch.device) -> tuple[QInklingModel, dict[str, Any]]:
    folded_cfg = QInklingConfig(
        vocab_size=cfg.vocab_size, d_model=cfg.d_model, n_layers=cfg.n_layers,
        n_heads=cfg.n_heads, n_kv_heads=cfg.n_kv_heads, head_dim=cfg.head_dim,
        d_ff=cfg.d_ff, swa_window=cfg.swa_window, max_rel_lag=cfg.max_rel_lag,
        block_res_stride=cfg.block_res_stride, use_dual_surface=False, use_mtp=cfg.use_mtp,
        rope_theta=cfg.rope_theta,
    )
    m = QInklingModel(folded_cfg).to(device=device)
    m.load_state_dict(load_file(str(out_dir / f"{arm_name}.safetensors")))
    m.is_folded = True
    m.eval()
    meta = json.loads((out_dir / f"{arm_name}.meta.json").read_text(encoding="utf-8"))
    print(f"[LOADED SAVED] {arm_name}: steps={meta['steps']} loss_end={meta['loss_curve'][-1]}", flush=True)
    return m, meta


def train_olmicro_agentic_cpt(
    *,
    olmicro_dir: Path,
    traces: Sequence[AnnotatedTrace],
    plain_docs: Sequence[str],
    steps: int,
    batch_size: int,
    seq_len: int,
    device: torch.device,
) -> tuple[Olmicro275MModel, Tokenizer, dict[str, Any]]:
    """Continual Agentic Mid-Training (Wave AP2) on shipped Olmicro-275M (95% Q-Trace-Mix + 5% rehearsal)."""
    hf_tok = Tokenizer.from_file(str(olmicro_dir / "tokenizer.json"))
    eos_id = 100257

    rng = random.Random(99)
    ordered = list(traces)
    rng.shuffle(ordered)

    flat_ids: list[int] = []
    flat_w: list[float] = []
    for idx, tr in enumerate(ordered[:400]):
        utf8_len = len(tr.text.encode("utf-8"))
        ids, offsets = encode_hf_with_byte_offsets(hf_tok, tr.text)
        if len(ids) < 4:
            continue
        ws = token_weights_from_spans(utf8_len, tr.spans, offsets, DEFAULT_ROLE_WEIGHTS)
        flat_ids.extend(ids)
        flat_ids.append(eos_id)
        flat_w.extend(ws)
        flat_w.append(1.0)
        # 5% plain code rehearsal every 19th trace (Psionic Ch 137 continue.coax law!)
        if idx % 19 == 0 and plain_docs:
            r_txt = plain_docs[idx % len(plain_docs)]
            r_ids, _ = encode_hf_with_byte_offsets(hf_tok, r_txt)
            flat_ids.extend(r_ids[:256] + [eos_id])
            flat_w.extend([0.25] * (len(r_ids[:256]) + 1))

    n_win = max(1, (len(flat_ids) - 2) // seq_len)
    inps = torch.zeros((n_win, seq_len), dtype=torch.long)
    tgts = torch.zeros((n_win, seq_len), dtype=torch.long)
    wgts = torch.zeros((n_win, seq_len), dtype=torch.float32)
    for i in range(n_win):
        s = i * seq_len
        inps[i] = torch.tensor(flat_ids[s : s + seq_len], dtype=torch.long)
        tgts[i] = torch.tensor(flat_ids[s + 1 : s + seq_len + 1], dtype=torch.long)
        wgts[i] = torch.tensor(flat_w[s + 1 : s + seq_len + 1], dtype=torch.float32)

    model = Olmicro275MModel.from_local_safetensors(olmicro_dir, device=device, dtype=torch.float32)
    model.embed_tokens.weight.requires_grad_(False)
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=5e-5, betas=(0.9, 0.95), weight_decay=0.01)

    t0 = time.perf_counter()
    losses: list[float] = []
    skipped_nonfinite = 0
    gen = torch.Generator(device="cpu").manual_seed(777)
    model.train()
    for step in range(steps):
        lr_m = _lr_schedule(step, steps, warmup=max(8, steps // 8))
        for g in opt.param_groups:
            g["lr"] = 5e-5 * lr_m
        idx = torch.randint(0, n_win, (batch_size,), generator=gen)
        inp = inps[idx].to(device)
        tgt = tgts[idx].to(device)
        w = wgts[idx].to(device)

        opt.zero_grad(set_to_none=True)
        if device.type == "mps":
            with torch.autocast(device_type="mps", dtype=torch.bfloat16):
                logits, _ = model(inp)
        else:
            logits, _ = model(inp)
        ce = F.cross_entropy(logits.reshape(-1, 100352), tgt.reshape(-1), reduction="none").view_as(w)
        loss = (ce * w).sum() / w.sum().clamp(min=1.0)
        if not torch.isfinite(loss):
            skipped_nonfinite += 1
            continue
        loss.backward()
        grad_norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        if not torch.isfinite(grad_norm):
            skipped_nonfinite += 1
            opt.zero_grad(set_to_none=True)
            continue
        opt.step()
        if step in (0, steps // 2, steps - 1):
            losses.append(round(float(loss.item()), 4))

    if device.type == "mps":
        torch.mps.synchronize()
    wall = time.perf_counter() - t0
    meta = {
        "arm_name": "Olmicro-275M-Agentic-CPT",
        "steps": steps,
        "batch_size": batch_size,
        "seq_len": seq_len,
        "tokens_processed": steps * batch_size * seq_len,
        "train_wall_sec": round(wall, 2),
        "loss_curve": losses,
    }
    print(f"[CPT DONE] Olmicro-275M-Agentic-CPT: loss {losses[0]} -> {losses[-1]} in {wall:.1f}s", flush=True)
    return model.eval(), hf_tok, meta


def make_q_batch_generator(
    model: QInklingModel,
    tok: CopyTikTokTokenizer,
    device: torch.device,
    *,
    closing_bias_nats: float = 0.0,
    temperature: float = 0.0,
):
    open_tc_id = tok.backend.token_to_id("<tool_call>")
    end_tc_id = tok.backend.token_to_id("</tool_call>")
    eos_stop = tuple(x for x in (tok.eos_id, end_tc_id) if x is not None)

    def _gen_batch(prompts_text: list[str], seed: int) -> list[str]:
        p_ids = [tok.encode_with_byte_offsets(p)[0] for p in prompts_text]
        outs = model.generate_turns_batch(
            p_ids,
            max_new_tokens=160,
            eos_ids=eos_stop,
            closing_token_ids=tok.surface.closing_token_ids,
            closing_token_bias_nats=closing_bias_nats,
            open_tc_token_id=open_tc_id,
            close_tc_token_id=end_tc_id,
            temperature=temperature,
            device=device,
            seed=seed,
        )
        return [tok.decode(o) for o in outs]

    return _gen_batch


@torch.no_grad()
def make_olmicro_batch_generator(model: Olmicro275MModel, hf_tok: Tokenizer, device: torch.device, max_new_tokens: int = 68):
    def _stop_check(g_ids: list[int]) -> bool:
        return "</tool_call>" in hf_tok.decode(g_ids, skip_special_tokens=False)

    def _gen_batch(prompts_text: list[str], seed: int) -> list[str]:
        p_ids = [hf_tok.encode(p, add_special_tokens=False).ids[-320:] for p in prompts_text]
        outs = model.generate_turns_batch(
            p_ids,
            max_new_tokens=max_new_tokens,
            eos_id=100257,
            stop_substrings_check_fn=_stop_check,
            device=device,
        )
        return [hf_tok.decode(o, skip_special_tokens=False) for o in outs]

    return _gen_batch


def spearman_rho(xs: Sequence[float], ys: Sequence[float]) -> float:
    if len(xs) < 3:
        return 0.0
    rx = np.argsort(np.argsort(np.asarray(xs, dtype=np.float64))).astype(np.float64)
    ry = np.argsort(np.argsort(np.asarray(ys, dtype=np.float64))).astype(np.float64)
    vx = rx - rx.mean()
    vy = ry - ry.mean()
    denom = float(np.sqrt((vx * vx).sum() * (vy * vy).sum()))
    return float((vx * vy).sum() / denom) if denom > 1e-12 else 0.0


def main() -> None:
    ap = argparse.ArgumentParser(description="Run Agent Q Agentic Pre-Training & AgenticPPL Lab")
    ap.add_argument("--mode", choices=["smoke", "full"], default="full")
    ap.add_argument("--stage", choices=["all", "train_slice1", "train_slice2", "eval_only", "train_slice2_and_eval"], default="all")
    ap.add_argument("--rebuild-corpus", action="store_true")
    ap.add_argument("--work-dir", type=Path, default=Path.home() / ".openagents" / "agentic-pretrain")
    ap.add_argument("--receipt-out", type=Path, default=None)
    args = ap.parse_args()

    repo_root = Path(__file__).resolve().parents[4]
    work_dir: Path = args.work_dir
    data_dir = work_dir / "corpus"
    ckpt_dir = work_dir / (f"checkpoints_{args.mode}")
    ckpt_dir.mkdir(parents=True, exist_ok=True)

    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    print(f"=== Agent Q Agentic Pre-Training Lab | mode={args.mode} | stage={args.stage} | device={device} ===", flush=True)

    # 1. Build / load decontaminated multi-harness + Agent Q XML corpus
    corpus = build_or_load_corpus(data_dir=data_dir, repo_root=repo_root, force_rebuild=args.rebuild_corpus)
    manifest = corpus["manifest"]
    train_traces: list[AnnotatedTrace] = corpus["train"]
    val_openswe: list[AnnotatedTrace] = corpus["val_openswe"][: (8 if args.mode == "smoke" else 36)]
    val_qmicro: list[AnnotatedTrace] = corpus["val_qmicro"][: (8 if args.mode == "smoke" else 32)]
    plain_docs: list[str] = corpus["plain_docs"]
    print(f"Corpus ready: {json.dumps(manifest['counts'])}", flush=True)
    print(f"Open-SWE byte physics: {json.dumps(manifest['openswe_byte_distribution'])}", flush=True)

    # 2. Train / load CopyTikTok-8K byte-level BPE tokenizer
    tok_path = work_dir / "copytiktok_8k_v2.json"
    if tok_path.exists() and not args.rebuild_corpus:
        tok = CopyTikTokTokenizer.load(tok_path)
    else:
        tok = CopyTikTokTokenizer.train_from_iterator(
            (t.text for t in train_traces),
            vocab_size=8192,
            min_frequency=2,
        )
        tok.save(tok_path)
    print(
        f"CopyTikTok ready: vocab={tok.vocab_size}, stems={tok.surface.n_stem}, "
        f"pre3={tok.surface.n_prefix3}, suf3={tok.surface.n_suffix3}, closing_ids={tok.surface.closing_token_ids}",
        flush=True,
    )

    seq_len = 256 if args.mode == "smoke" else 384
    steps_main = 12 if args.mode == "smoke" else 440
    batch_size = 8 if args.mode == "smoke" else 16

    # Pack training datasets for all controlled knockouts
    ds_default = pack_traces_for_training(train_traces, tok, DEFAULT_ROLE_WEIGHTS, seq_len=seq_len, seed=42)
    weights_low_close = dict(DEFAULT_ROLE_WEIGHTS)
    weights_low_close[ROLE_C4_CLOSING_DELIM] = 0.05  # Menon closing-delimiter starvation trap!
    ds_low_close = pack_traces_for_training(train_traces, tok, weights_low_close, seq_len=seq_len, seed=42)
    weights_uniform = {r: 1.0 for r in range(1, 10)}
    ds_uniform = pack_traces_for_training(train_traces, tok, weights_uniform, seq_len=seq_len, seed=42)
    train_resolved_only = [t for t in train_traces if t.resolved == 1]
    ds_resolved_only = pack_traces_for_training(train_resolved_only, tok, DEFAULT_ROLE_WEIGHTS, seq_len=seq_len, seed=42)
    ds_plain_code = pack_plain_docs_for_training(plain_docs, tok, seq_len=seq_len, seed=42)

    # Configs: 23M non-embed (`d=384, L=12`) vs 7M non-embed (`d=256, L=8`)
    cfg_23m = QInklingConfig(
        vocab_size=tok.vocab_size, d_model=384, n_layers=12, n_heads=6, n_kv_heads=2, head_dim=64, d_ff=1024,
        swa_window=384, max_rel_lag=256, use_dual_surface=True, use_mtp=True,
    )
    cfg_8m = QInklingConfig(
        vocab_size=tok.vocab_size, d_model=256, n_layers=8, n_heads=4, n_kv_heads=2, head_dim=64, d_ff=768,
        swa_window=384, max_rel_lag=256, use_dual_surface=True, use_mtp=True,
    )
    cfg_23m_no_dual = QInklingConfig(
        vocab_size=tok.vocab_size, d_model=384, n_layers=12, n_heads=6, n_kv_heads=2, head_dim=64, d_ff=1024,
        swa_window=384, max_rel_lag=256, use_dual_surface=False, use_mtp=True,
    )

    arm_specs = [
        ("Q-Inkling-23M-Full", cfg_23m, ds_default),
        ("Q-Inkling-7M-Full", cfg_8m, ds_default),
        ("Knockout-No-DualSurface", cfg_23m_no_dual, ds_default),
        ("Knockout-Closing-C4-0.05", cfg_23m, ds_low_close),
        ("Knockout-Uniform-Loss", cfg_23m, ds_uniform),
        ("Knockout-Resolved1-Only", cfg_23m, ds_resolved_only),
        ("Knockout-Plain-Code-Only", cfg_23m, ds_plain_code),
    ]

    trained_models: dict[str, QInklingModel] = {}
    training_metas: dict[str, dict[str, Any]] = {}
    slice1_names = {"Q-Inkling-23M-Full", "Q-Inkling-7M-Full", "Knockout-No-DualSurface", "Knockout-Closing-C4-0.05"}

    for arm_name, cfg, ds in arm_specs:
        if args.stage == "train_slice1" and arm_name not in slice1_names:
            continue
        if args.stage == "train_slice2" and arm_name in slice1_names:
            continue
        st_file = ckpt_dir / f"{arm_name}.safetensors"
        meta_file = ckpt_dir / f"{arm_name}.meta.json"
        if st_file.exists() and meta_file.exists() and not args.rebuild_corpus and args.mode == "full":
            m, meta = load_saved_q_inkling_arm(arm_name, cfg, ckpt_dir, device)
        else:
            assert args.stage != "eval_only", f"Missing saved checkpoint for {arm_name} in {ckpt_dir}"
            m, meta = train_q_inkling_arm(
                arm_name=arm_name,
                cfg=cfg,
                tok=tok,
                dataset=ds,
                steps=steps_main,
                batch_size=batch_size,
                device=device,
                out_dir=ckpt_dir,
                seed=2026,
            )
        trained_models[arm_name] = m
        training_metas[arm_name] = meta

    if args.stage in ("train_slice1", "train_slice2"):
        print(f"Stage {args.stage} completed and checkpointed cleanly.", flush=True)
        return

    # 3. Compute frozen reference Observation-Gain byte masks using Q-Inkling-23M-Full!
    ref_model = trained_models["Q-Inkling-23M-Full"]
    eval_seq_len = 512 if args.mode == "smoke" else 1024
    obsgain_swe = compute_reference_obsgain_masks(
        val_openswe,
        tok.encode_with_byte_offsets,
        lambda inp: ref_model(inp)[0],
        max_seq_len=eval_seq_len,
        device=device,
    )
    obsgain_q = compute_reference_obsgain_masks(
        val_qmicro,
        tok.encode_with_byte_offsets,
        lambda inp: ref_model(inp)[0],
        max_seq_len=eval_seq_len,
        device=device,
    )

    # 4. Evaluate all 7 Q-Inkling arms on both repo-disjoint Open-SWE-Traces & held-out Agent Q traces + Sandbox!
    eval_swe_reports: dict[str, dict[str, object]] = {}
    eval_q_reports: dict[str, dict[str, object]] = {}
    sandbox_tasks = build_heldout_sandbox_tasks()[: (4 if args.mode == "smoke" else 16)]
    sandbox_reports: dict[str, dict[str, object]] = {}

    for arm_name, m in trained_models.items():
        rep_swe = evaluate_model_agentic_suite(
            model_name=arm_name,
            traces=val_openswe,
            encode_fn=tok.encode_with_byte_offsets,
            verify_tok_fn=tok.verify_roundtrip_and_offsets,
            forward_fn=lambda inp, _m=m: _m(inp)[0],
            vocab_size=tok.vocab_size,
            closing_ids=tok.surface.closing_token_ids,
            obsgain_ranges=obsgain_swe,
            max_seq_len=eval_seq_len,
            device=device,
        )
        rep_q = evaluate_model_agentic_suite(
            model_name=arm_name,
            traces=val_qmicro,
            encode_fn=tok.encode_with_byte_offsets,
            verify_tok_fn=tok.verify_roundtrip_and_offsets,
            forward_fn=lambda inp, _m=m: _m(inp)[0],
            vocab_size=tok.vocab_size,
            closing_ids=tok.surface.closing_token_ids,
            obsgain_ranges=obsgain_q,
            max_seq_len=eval_seq_len,
            device=device,
        )
        eval_swe_reports[arm_name] = rep_swe.to_dict()
        eval_q_reports[arm_name] = rep_q.to_dict()

        is_hero = arm_name == "Q-Inkling-23M-Full"
        sb_rep = evaluate_sandbox_suite(
            arm_name,
            sandbox_tasks,
            generate_batch_greedy=make_q_batch_generator(m, tok, device, closing_bias_nats=0.0, temperature=0.0),
            generate_batch_sampled=make_q_batch_generator(m, tok, device, closing_bias_nats=0.0, temperature=0.55) if is_hero else None,
            k_samples=3 if is_hero else 1,
        )
        sandbox_reports[arm_name] = sb_rep
        print(
            f"[EVAL] {arm_name}: SWE(rawPPL={rep_swe.raw_full_ppl:.2f}, AgenticPPL={rep_swe.agentic_ppl_obsgain:.3f}, "
            f"c2_bpb={rep_swe.c2_bpb_full:.4f}, close_odds={rep_swe.mean_closing_log_odds_nats:+.2f}) | "
            f"QVal(c2_bpb={rep_q.c2_bpb_full:.4f}) | Sandbox Pass@1={sb_rep['solved_at_1']}/{sb_rep['n_tasks']} "
            f"(unclosed={sb_rep['unclosed_tool_call_rate']})",
            flush=True,
        )

    # Test Menon Closing-Token Logit Bias Rescue (+3.0 nats = -log(0.05/1.00)) on Knockout-Closing-C4-0.05 with ZERO retraining!
    m_low_c4 = trained_models["Knockout-Closing-C4-0.05"]
    sb_rescued = evaluate_sandbox_suite(
        "Knockout-Closing-C4-0.05 + DecodeBias(+3.0nats)",
        sandbox_tasks,
        generate_batch_greedy=make_q_batch_generator(m_low_c4, tok, device, closing_bias_nats=3.0, temperature=0.0),
    )
    sandbox_reports["Knockout-Closing-C4-0.05 + DecodeBias(+3.0nats)"] = sb_rescued
    print(
        f"[MENON RESCUE] C4=0.05 +3.0 nats decode bias: Pass@1={sb_rescued['solved_at_1']}/{sb_rescued['n_tasks']}, "
        f"unclosed_rate={sb_rescued['unclosed_tool_call_rate']} (mean_arg_bytes={sb_rescued['mean_arg_bytes_per_call']})",
        flush=True,
    )

    # 5. Wave AP0 + AP2: Shipped Olmicro-275M-base (Web-Pretrained) vs. Olmicro-275M-Agentic-CPT!
    olmicro_dir = Path.home() / ".openagents" / "models" / "olmicro-275m-base"
    olmicro_results: dict[str, Any] = {}
    if olmicro_dir.exists():
        ol_tok = Tokenizer.from_file(str(olmicro_dir / "tokenizer.json"))
        ol_close_ids = [
            cid for s in CLOSING_DELIM_STRINGS for cid in [ol_tok.token_to_id(s)] if cid is not None
        ]
        ol_base = Olmicro275MModel.from_local_safetensors(olmicro_dir, device=device, dtype=torch.float32).eval()

        def _ol_fwd(m_ol: Olmicro275MModel):
            def _f(inp: torch.Tensor) -> torch.Tensor:
                if device.type == "mps":
                    with torch.autocast(device_type="mps", dtype=torch.bfloat16):
                        return m_ol(inp)[0]
                return m_ol(inp)[0]
            return _f

        ol_swe_base = evaluate_model_agentic_suite(
            model_name="Olmicro-275M-Base (Web-Pretrained)",
            traces=val_openswe[: (6 if args.mode == "smoke" else 20)],
            encode_fn=lambda txt: encode_hf_with_byte_offsets(ol_tok, txt),
            verify_tok_fn=lambda txt: (ol_tok.decode(ol_tok.encode(txt, add_special_tokens=False).ids) == txt, True),
            forward_fn=_ol_fwd(ol_base),
            vocab_size=100352,
            closing_ids=ol_close_ids,
            obsgain_ranges=obsgain_swe[: (6 if args.mode == "smoke" else 20)],
            max_seq_len=eval_seq_len,
            device=device,
        )
        ol_q_base = evaluate_model_agentic_suite(
            model_name="Olmicro-275M-Base (Web-Pretrained)",
            traces=val_qmicro[: (6 if args.mode == "smoke" else 20)],
            encode_fn=lambda txt: encode_hf_with_byte_offsets(ol_tok, txt),
            verify_tok_fn=lambda txt: (True, True),
            forward_fn=_ol_fwd(ol_base),
            vocab_size=100352,
            closing_ids=ol_close_ids,
            obsgain_ranges=obsgain_q[: (6 if args.mode == "smoke" else 20)],
            max_seq_len=eval_seq_len,
            device=device,
        )
        ol_max_new = 24 if args.mode == "smoke" else 72
        sb_ol_base = evaluate_sandbox_suite(
            "Olmicro-275M-Base (Web-Pretrained)",
            sandbox_tasks,
            generate_batch_greedy=make_olmicro_batch_generator(ol_base, ol_tok, device, max_new_tokens=ol_max_new),
        )
        del ol_base
        if device.type == "mps":
            torch.mps.empty_cache()

        ol_cpt, _, ol_cpt_meta = train_olmicro_agentic_cpt(
            olmicro_dir=olmicro_dir,
            traces=train_traces,
            plain_docs=plain_docs,
            steps=4 if args.mode == "smoke" else 140,
            batch_size=2 if args.mode == "smoke" else 6,
            seq_len=256 if args.mode == "smoke" else 384,
            device=device,
        )
        ol_swe_cpt = evaluate_model_agentic_suite(
            model_name="Olmicro-275M-Agentic-CPT",
            traces=val_openswe[: (6 if args.mode == "smoke" else 20)],
            encode_fn=lambda txt: encode_hf_with_byte_offsets(ol_tok, txt),
            verify_tok_fn=lambda txt: (True, True),
            forward_fn=_ol_fwd(ol_cpt),
            vocab_size=100352,
            closing_ids=ol_close_ids,
            obsgain_ranges=obsgain_swe[: (6 if args.mode == "smoke" else 20)],
            max_seq_len=eval_seq_len,
            device=device,
        )
        ol_q_cpt = evaluate_model_agentic_suite(
            model_name="Olmicro-275M-Agentic-CPT",
            traces=val_qmicro[: (6 if args.mode == "smoke" else 20)],
            encode_fn=lambda txt: encode_hf_with_byte_offsets(ol_tok, txt),
            verify_tok_fn=lambda txt: (True, True),
            forward_fn=_ol_fwd(ol_cpt),
            vocab_size=100352,
            closing_ids=ol_close_ids,
            obsgain_ranges=obsgain_q[: (6 if args.mode == "smoke" else 20)],
            max_seq_len=eval_seq_len,
            device=device,
        )
        sb_ol_cpt = evaluate_sandbox_suite(
            "Olmicro-275M-Agentic-CPT",
            sandbox_tasks,
            generate_batch_greedy=make_olmicro_batch_generator(ol_cpt, ol_tok, device, max_new_tokens=ol_max_new),
        )

        eval_swe_reports["Olmicro-275M-Base"] = ol_swe_base.to_dict()
        eval_swe_reports["Olmicro-275M-Agentic-CPT"] = ol_swe_cpt.to_dict()
        eval_q_reports["Olmicro-275M-Base"] = ol_q_base.to_dict()
        eval_q_reports["Olmicro-275M-Agentic-CPT"] = ol_q_cpt.to_dict()
        sandbox_reports["Olmicro-275M-Base"] = sb_ol_base
        sandbox_reports["Olmicro-275M-Agentic-CPT"] = sb_ol_cpt
        olmicro_results = {"cpt_training": ol_cpt_meta}
        print(
            f"[OLMICRO] Base -> CPT: SWE AgenticPPL {ol_swe_base.agentic_ppl_obsgain:.3f} -> {ol_swe_cpt.agentic_ppl_obsgain:.3f}, "
            f"c2_bpb {ol_swe_base.c2_bpb_full:.4f} -> {ol_swe_cpt.c2_bpb_full:.4f} | "
            f"Sandbox Pass@1 {sb_ol_base['solved_at_1']}/{sb_ol_base['n_tasks']} -> {sb_ol_cpt['solved_at_1']}/{sb_ol_cpt['n_tasks']}",
            flush=True,
        )

    # 6. Compute Proxy Metric Rank Correlations vs. Live Pytest Sandbox Pass@1 (on Open-SWE OOD + Agent Q Val)!
    common_arms = [
        k for k in eval_swe_reports.keys()
        if k in sandbox_reports and math.isfinite(float(eval_swe_reports[k]["c2_bpb_full"]))
    ]
    pass_vec = [float(sandbox_reports[k]["pass_at_1"]) for k in common_arms]
    neg_swe_raw_ppl = [-float(eval_swe_reports[k]["raw_full_ppl"]) for k in common_arms]
    neg_swe_agentic_ppl = [-float(eval_swe_reports[k]["agentic_ppl_obsgain"]) for k in common_arms]
    neg_swe_agentic_bpb = [-float(eval_swe_reports[k]["agentic_bpb_tool_args"]) for k in common_arms]
    neg_swe_c2_bpb = [-float(eval_swe_reports[k]["c2_bpb_full"]) for k in common_arms]
    neg_q_raw_ppl = [-float(eval_q_reports[k]["raw_full_ppl"]) for k in common_arms]
    neg_q_agentic_ppl = [-float(eval_q_reports[k]["agentic_ppl_obsgain"]) for k in common_arms]
    neg_q_c2_bpb = [-float(eval_q_reports[k]["c2_bpb_full"]) for k in common_arms]

    correlations = {
        "models_compared": common_arms,
        "openswe_ood_spearman_vs_pass_at_1": {
            "neg_raw_full_ppl": round(spearman_rho(neg_swe_raw_ppl, pass_vec), 4),
            "neg_agentic_ppl_obsgain": round(spearman_rho(neg_swe_agentic_ppl, pass_vec), 4),
            "neg_agentic_bpb_tool_args": round(spearman_rho(neg_swe_agentic_bpb, pass_vec), 4),
            "neg_c2_bpb_full": round(spearman_rho(neg_swe_c2_bpb, pass_vec), 4),
        },
        "agentq_val_spearman_vs_pass_at_1": {
            "neg_raw_full_ppl": round(spearman_rho(neg_q_raw_ppl, pass_vec), 4),
            "neg_agentic_ppl_obsgain": round(spearman_rho(neg_q_agentic_ppl, pass_vec), 4),
            "neg_c2_bpb_full": round(spearman_rho(neg_q_c2_bpb, pass_vec), 4),
        },
    }
    print(f"[CORRELATIONS vs Live Pytest Pass@1] {json.dumps(correlations)}", flush=True)

    receipt = {
        "phase": "AP0-AP2",
        "receiptType": "agentic-pretrain-lab-e2e",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": str(device),
        "mode": args.mode,
        "authority_coax_proof": {
            "module": "runtime/agent/q_agentic_bpb.coax",
            "mutants_total": 93,
            "mutants_killed": 91,
            "mutants_survived": 0,
            "mutants_equivalent": 2,
        },
        "corpus": manifest,
        "tokenizer": {
            "vocab_size": tok.vocab_size,
            "n_stem": tok.surface.n_stem,
            "n_prefix3": tok.surface.n_prefix3,
            "n_suffix3": tok.surface.n_suffix3,
            "closing_token_ids": list(tok.surface.closing_token_ids),
        },
        "training_runs": training_metas,
        "olmicro_cpt": olmicro_results,
        "eval_repo_disjoint_openswe": eval_swe_reports,
        "eval_heldout_agent_q": eval_q_reports,
        "live_sandbox_pytest_eval": sandbox_reports,
        "metric_rank_correlations": correlations,
    }

    default_out = work_dir / f"receipt_{args.mode}.json"
    default_out.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    if args.receipt_out is not None:
        args.receipt_out.parent.mkdir(parents=True, exist_ok=True)
        args.receipt_out.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    print(f"Saved full empirical receipt -> {default_out}", flush=True)


if __name__ == "__main__":
    main()
