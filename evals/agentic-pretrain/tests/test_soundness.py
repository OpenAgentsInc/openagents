"""Unit & anti-cheat soundness tests for CopyTikTok, DualSurface fold_surface(), EOS-sconv causality, & decontamination."""

from __future__ import annotations

from pathlib import Path

import torch

from q_agentic_pretrain.data import SWEBENCH_VERIFIED_REPOS, check_decontamination, load_protected_tb_slugs
from q_agentic_pretrain.metrics import verify_future_causality
from q_agentic_pretrain.model import QInklingConfig, QInklingModel, _OlmicroGDNLayer
from q_agentic_pretrain.tokenizer import CopyTikTokTokenizer


def test_copytiktok_roundtrip_and_utf8_byte_offsets() -> None:
    samples = [
        '<trajectory_meta resolved="1" harness="agent-q"/>\n<think>\nCheck UTF-8 café & λ offsets.\n</think>\n'
        '<tool_call>\n<function=edit>\n<parameter=path>src/mod_12.py</parameter>\n</function>\n</tool_call>\n',
        "def Clamp_Credit_Cents(val: int) -> int:\n    return min(250, max(0, val))  # 🚀 exact bytes\n",
    ]
    tok = CopyTikTokTokenizer.train_from_iterator(samples * 8, vocab_size=512)
    for s in samples:
        rt_ok, off_ok = tok.verify_roundtrip_and_offsets(s)
        assert rt_ok, "UTF-8 byte-level BPE roundtrip failed"
        assert off_ok, "Monotonic UTF-8 byte offsets check failed"


def test_dual_surface_fold_equivalence_and_safetensors(tmp_path: Path) -> None:
    corpus = [
        "clamp_credit_cents Clamp_Credit_Cents err_404 err_500 foo.coax bar.coax </parameter> </tool_call>"
    ] * 16
    tok = CopyTikTokTokenizer.train_from_iterator(corpus, vocab_size=512)
    cfg = QInklingConfig(
        vocab_size=tok.vocab_size,
        d_model=64,
        n_layers=6,
        n_heads=4,
        n_kv_heads=2,
        head_dim=16,
        d_ff=128,
        use_dual_surface=True,
        use_mtp=True,
    )
    torch.manual_seed(42)
    model = QInklingModel(cfg, surface=tok.surface).eval()

    x = torch.randint(0, tok.vocab_size, (2, 24))
    nxt = torch.randint(0, tok.vocab_size, (2, 24))
    with torch.no_grad():
        logits_before, mtp_before = model(x, next_token_ids=nxt)
        st_bytes = model.export_folded_safetensors(tmp_path / "folded.safetensors")
        assert st_bytes > 0
        model.fold_surface_()
        logits_after, mtp_after = model(x, next_token_ids=nxt)

    max_diff = float((logits_before - logits_after).abs().max().item())
    mtp_diff = float((mtp_before - mtp_after).abs().max().item())  # type: ignore[operator]
    assert max_diff < 1e-5, f"fold_surface_() changed logits by {max_diff}"
    assert mtp_diff < 1e-5, f"fold_surface_() changed MTP logits by {mtp_diff}"


def test_eos_sconv_and_packed_doc_causality() -> None:
    corpus = ["alpha beta gamma </tool_call> delta epsilon"] * 12
    tok = CopyTikTokTokenizer.train_from_iterator(corpus, vocab_size=512)
    cfg = QInklingConfig(
        vocab_size=tok.vocab_size,
        d_model=64,
        n_layers=6,
        n_heads=4,
        n_kv_heads=2,
        head_dim=16,
        d_ff=128,
        swa_window=8,
        max_rel_lag=16,
        use_dual_surface=True,
    )
    model = QInklingModel(cfg, surface=tok.surface).eval()
    # Non-trivial sconv weights on all 4 taps to rigorously test EOS isolation & causal padding!
    with torch.no_grad():
        for blk in model.layers:
            blk.attn.sconv.weight.copy_(torch.randn_like(blk.attn.sconv.weight))

    # 1. Standard future-perturbation causality check (`<= 1e-5` in FP32)
    sample_ids = list(range(2, 42))
    diff = verify_future_causality(lambda inp: model(inp)[0], sample_ids, tok.vocab_size, "cpu")
    assert diff < 1e-5, f"Future token leaked into causal prefix: {diff}"

    # 2. Packed cross-document isolation: mutating doc 0 tokens must NOT alter doc 1 logits!
    ids_a = torch.tensor([[5, 6, 7, 8, 9, 10, 11, 12]], dtype=torch.long)
    ids_b = torch.tensor([[99, 88, 77, 66, 9, 10, 11, 12]], dtype=torch.long)
    doc_ids = torch.tensor([[0, 0, 0, 0, 1, 1, 1, 1]], dtype=torch.long)
    with torch.no_grad():
        la, _ = model(ids_a, doc_ids=doc_ids)
        lb, _ = model(ids_b, doc_ids=doc_ids)
    cross_doc_diff = float((la[0, 4:] - lb[0, 4:]).abs().max().item())
    assert cross_doc_diff < 1e-5, f"Packed doc 0 leaked across EOS boundary into doc 1: {cross_doc_diff}"


def test_ch247_and_swebench_decontamination_firewall() -> None:
    repo_root = Path(__file__).resolve().parents[3]
    tb_slugs = load_protected_tb_slugs(repo_root)
    assert len(tb_slugs) >= 60

    # Block SWE-bench Verified repo both via canonicalized metadata and prompt body
    ok1, r1 = check_decontamination("django__django", "inst_1", "Fix ORM query", tb_slugs)
    assert not ok1 and "swebench" in r1
    ok2, r2 = check_decontamination("unknown/repo", "inst_2", "In sympy/sympy we observe a bug", tb_slugs)
    assert not ok2 and "swebench" in r2
    assert len(SWEBENCH_VERIFIED_REPOS) == 12

    # Block sealed TB 4.1 confirm/vault/dev slugs
    ok3, r3 = check_decontamination("acme/app", "inst_3", "Task wal-recovery-ordering details", tb_slugs)
    assert not ok3 and "tb41_slug_blocked" in r3

    # Block DSML markup leak
    ok4, r4 = check_decontamination("acme/app", "inst_4", "Hello <｜DSML｜function_calls>", tb_slugs)
    assert not ok4 and "dsml" in r4

    # Admit clean MIT repository
    ok5, _ = check_decontamination("commit-check/commit-check", "pr60", "Add branch check option", tb_slugs)
    assert ok5


def test_olmicro_chunkwise_wy_matches_sequential_fp32_gdn() -> None:
    torch.manual_seed(123)
    gdn = _OlmicroGDNLayer(d_model=64, heads=2, dk=16, dv=32).eval()
    x = torch.randn(2, 70, 64)
    with torch.no_grad():
        y_seq = gdn.forward_sequential_ref(x)
        y_wy = gdn.forward(x, chunk_size=32)
    max_diff = float((y_seq - y_wy).abs().max().item())
    assert max_diff < 1e-4, f"Chunkwise WY GDN diverged from sequential FP32 reference: {max_diff}"


def test_kv_sconv_cached_decode_matches_full_forward() -> None:
    corpus = ["alpha beta gamma </tool_call> delta epsilon"] * 12
    tok = CopyTikTokTokenizer.train_from_iterator(corpus, vocab_size=512)
    cfg = QInklingConfig(
        vocab_size=tok.vocab_size, d_model=64, n_layers=6, n_heads=4, n_kv_heads=2, head_dim=16,
        d_ff=128, swa_window=12, max_rel_lag=16, use_dual_surface=True,
    )
    torch.manual_seed(77)
    model = QInklingModel(cfg, surface=tok.surface).eval()
    with torch.no_grad():
        for blk in model.layers:
            blk.attn.sconv.weight.copy_(torch.randn_like(blk.attn.sconv.weight))

    # Unequal-length prompts in one batch to rigorously test left-padded right-aligned RoPE + sconv + SWA!
    prompts = [[3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15, 16]]
    cached_outs = model.generate_turns_batch(prompts, max_new_tokens=6, temperature=0.0, device="cpu")

    for p, gen in zip(prompts, cached_outs):
        cur = list(p)
        ref_gen = []
        for _ in range(6):
            logits, _ = model(torch.tensor([cur], dtype=torch.long))
            nxt = int(torch.argmax(logits[0, -1]).item())
            cur.append(nxt)
            ref_gen.append(nxt)
        assert gen == ref_gen, f"Cached decode {gen} != full forward greedy {ref_gen}"


