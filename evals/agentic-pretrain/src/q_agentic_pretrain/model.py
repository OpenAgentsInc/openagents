"""Single-pass Q-Inkling (DualSurface + 5:1 SWA/Full + EOS-sconv + RelBias + BlockAttnRes + MTP) & Olmicro-275M."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import torch
import torch.nn as nn
import torch.nn.functional as F
from safetensors import safe_open
from safetensors.torch import save_file

from .tokenizer import LexicalSurfaceMaps


class RMSNorm(nn.Module):
    def __init__(self, dim: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.eps = eps
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        orig_dtype = x.dtype
        xf = x.float()
        normed = xf * torch.rsqrt(xf.pow(2).mean(dim=-1, keepdim=True) + self.eps)
        return (normed * self.weight.float()).to(orig_dtype)


class DualSurfaceEmbedding(nn.Module):
    """Compile-away lexical slice sharing: [0:d/2] private, [d/2:3d/4] stem, [3d/4:7d/8] pre3, [7d/8:d] suf3."""

    def __init__(self, d_model: int, surface: LexicalSurfaceMaps, init_std: float = 0.02) -> None:
        super().__init__()
        assert d_model % 8 == 0, "d_model must be divisible by 8 for DualSurface slices"
        self.d_model = d_model
        self.vocab_size = surface.vocab_size
        d_priv = d_model // 2
        d_stem = d_model // 4
        d_aff = d_model // 8

        self.private_w = nn.Parameter(torch.randn(surface.vocab_size, d_priv) * init_std)
        self.stem_w = nn.Parameter(torch.randn(surface.n_stem, d_stem) * init_std)
        self.pre3_w = nn.Parameter(torch.randn(surface.n_prefix3, d_aff) * init_std)
        self.suf3_w = nn.Parameter(torch.randn(surface.n_suffix3, d_aff) * init_std)

        self.register_buffer("stem_ids", surface.stem_ids.clone(), persistent=True)
        self.register_buffer("pre3_ids", surface.prefix3_ids.clone(), persistent=True)
        self.register_buffer("suf3_ids", surface.suffix3_ids.clone(), persistent=True)

    def fold_weight(self) -> torch.Tensor:
        """Materialize dense [V, d_model] matrix with zero runtime slice overhead."""
        return torch.cat(
            [
                self.private_w,
                self.stem_w[self.stem_ids],
                self.pre3_w[self.pre3_ids],
                self.suf3_w[self.suf3_ids],
            ],
            dim=-1,
        )

    def forward_embed(self, input_ids: torch.Tensor) -> torch.Tensor:
        return torch.cat(
            [
                self.private_w[input_ids],
                self.stem_w[self.stem_ids[input_ids]],
                self.pre3_w[self.pre3_ids[input_ids]],
                self.suf3_w[self.suf3_ids[input_ids]],
            ],
            dim=-1,
        )

    def forward_logits(self, hidden: torch.Tensor) -> torch.Tensor:
        w = self.fold_weight().to(hidden.dtype)
        return F.linear(hidden, w)


class EOSIsolatedCausalSConv(nn.Module):
    """4-tap depthwise causal shortconv strictly zeroed across packed document (EOS) boundaries."""

    def __init__(self, d_model: int, kernel_size: int = 4) -> None:
        super().__init__()
        assert kernel_size == 4
        self.d_model = d_model
        # Tap weights [4, d_model] initialized near identity on lag 0 (tap 3 = current token)
        w = torch.zeros(4, d_model)
        w[3] = 1.0
        self.weight = nn.Parameter(w)

    def forward(self, x: torch.Tensor, doc_ids: torch.Tensor) -> torch.Tensor:
        # x: [B, T, D], doc_ids: [B, T]
        orig_dtype = x.dtype
        xf = x.float()
        w = self.weight.float()  # [4, D]
        out = xf * w[3].view(1, 1, -1)
        for lag in (1, 2, 3):
            tap_idx = 3 - lag
            if xf.size(1) > lag:
                shifted = F.pad(xf[:, :-lag, :], (0, 0, lag, 0))
                same_doc = torch.zeros_like(doc_ids, dtype=torch.float32)
                same_doc[:, lag:] = (doc_ids[:, lag:] == doc_ids[:, :-lag]).float()
                out = out + shifted * same_doc.unsqueeze(-1) * w[tap_idx].view(1, 1, -1)
        return out.to(orig_dtype)


def _compute_doc_pos_ids(doc_ids: torch.Tensor) -> torch.Tensor:
    """Compute within-document token position IDs (resets to 0 at every packed document boundary)."""
    t = doc_ids.size(1)
    col = torch.arange(t, device=doc_ids.device)
    causal = (col.view(t, 1) >= col.view(1, t)).unsqueeze(0)  # [1, T, T]
    same_doc = doc_ids.unsqueeze(2) == doc_ids.unsqueeze(1)   # [B, T, T]
    return (causal & same_doc).sum(dim=-1) - 1


def _apply_rope_pos(x: torch.Tensor, pos_ids: torch.Tensor, theta: float) -> torch.Tensor:
    """Apply RoPE with explicit per-batch-row position indices `pos_ids` ([B, T])."""
    # x: [B, H, T, Dh]
    d2 = x.size(-1) // 2
    inv_freq = 1.0 / (theta ** (torch.arange(0, d2, device=x.device, dtype=torch.float32) / d2))
    freqs = pos_ids.float().unsqueeze(-1) * inv_freq.view(1, 1, d2)  # [B, T, d2]
    cos = freqs.cos().unsqueeze(1).to(x.dtype)  # [B, 1, T, d2]
    sin = freqs.sin().unsqueeze(1).to(x.dtype)
    x1, x2 = x[..., :d2], x[..., d2:]
    return torch.cat([x1 * cos - x2 * sin, x1 * sin + x2 * cos], dim=-1)


def _apply_rope(x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor) -> torch.Tensor:
    # x: [B, H, T, Dh], cos/sin: [1, 1, T, Dh//2]
    d2 = x.size(-1) // 2
    x1, x2 = x[..., :d2], x[..., d2:]
    return torch.cat([x1 * cos - x2 * sin, x1 * sin + x2 * cos], dim=-1)


class QInklingAttention(nn.Module):
    """Causal GQA with EOS-isolated 4-tap sconv, QK-RMSNorm, RoPE, SWA/Full mask, & input-conditioned RelBias."""

    def __init__(
        self,
        d_model: int,
        n_heads: int,
        n_kv_heads: int,
        head_dim: int,
        window_size: int | None,
        max_rel_lag: int = 256,
        d_rel: int = 16,
    ) -> None:
        super().__init__()
        self.d_model = d_model
        self.n_heads = n_heads
        self.n_kv_heads = n_kv_heads
        self.head_dim = head_dim
        self.window_size = window_size
        self.max_rel_lag = max_rel_lag
        self.d_rel = d_rel

        self.sconv = EOSIsolatedCausalSConv(d_model, kernel_size=4)
        self.q_proj = nn.Linear(d_model, n_heads * head_dim, bias=False)
        self.k_proj = nn.Linear(d_model, n_kv_heads * head_dim, bias=False)
        self.v_proj = nn.Linear(d_model, n_kv_heads * head_dim, bias=False)
        self.o_proj = nn.Linear(n_heads * head_dim, d_model, bias=False)

        self.q_norm = RMSNorm(head_dim)
        self.k_norm = RMSNorm(head_dim)

        # Input-conditioned low-rank relative lag bias: q_rel [B, H, T, d_rel] @ rel_table [d_rel, max_rel_lag]
        self.q_rel_proj = nn.Linear(d_model, n_heads * d_rel, bias=False)
        self.rel_lag_emb = nn.Parameter(torch.randn(d_rel, max_rel_lag) * (0.02 / math.sqrt(d_rel)))

    def forward(
        self,
        x: torch.Tensor,
        doc_ids: torch.Tensor,
        pos_ids: torch.Tensor,
        rope_theta: float,
    ) -> torch.Tensor:
        b, t, _ = x.shape
        x_conv = self.sconv(x, doc_ids)

        q = self.q_proj(x_conv).view(b, t, self.n_heads, self.head_dim).transpose(1, 2)
        k = self.k_proj(x_conv).view(b, t, self.n_kv_heads, self.head_dim).transpose(1, 2)
        v = self.v_proj(x_conv).view(b, t, self.n_kv_heads, self.head_dim).transpose(1, 2)

        q = _apply_rope_pos(self.q_norm(q), pos_ids, rope_theta)
        k = _apply_rope_pos(self.k_norm(k), pos_ids, rope_theta)

        if self.n_heads != self.n_kv_heads:
            rep = self.n_heads // self.n_kv_heads
            k = k.repeat_interleave(rep, dim=1)
            v = v.repeat_interleave(rep, dim=1)

        pos = torch.arange(t, device=x.device)
        dist = (pos.view(t, 1) - pos.view(1, t)).clamp(min=0, max=self.max_rel_lag - 1)
        q_rel = self.q_rel_proj(x_conv).view(b, t, self.n_heads, self.d_rel).permute(0, 2, 1, 3).float()
        lag_scores = torch.matmul(q_rel, self.rel_lag_emb.float())
        rel_bias = lag_scores.gather(dim=-1, index=dist.view(1, 1, t, t).expand(b, self.n_heads, t, t))

        causal_ok = pos.view(t, 1) >= pos.view(1, t)
        if self.window_size is not None:
            causal_ok = causal_ok & ((pos.view(t, 1) - pos.view(1, t)) < self.window_size)
        same_doc = doc_ids.unsqueeze(2) == doc_ids.unsqueeze(1)
        valid_mask = causal_ok.unsqueeze(0) & same_doc
        attn_bias = rel_bias.masked_fill(~valid_mask.unsqueeze(1), -1e9).to(q.dtype)

        attn_out = F.scaled_dot_product_attention(q, k, v, attn_mask=attn_bias)
        attn_out = attn_out.transpose(1, 2).contiguous().view(b, t, self.n_heads * self.head_dim)
        return self.o_proj(attn_out)

    def prefill_with_cache(
        self,
        x: torch.Tensor,
        valid_mask: torch.Tensor,
        pos_ids: torch.Tensor,
        rope_theta: float,
    ) -> tuple[torch.Tensor, dict[str, torch.Tensor]]:
        """Left-padded prefill (valid tokens right-aligned at tail) returning output & KV+sconv cache."""
        b, t, _ = x.shape
        doc_ids = valid_mask.long()
        x_conv = self.sconv(x, doc_ids)

        q = self.q_proj(x_conv).view(b, t, self.n_heads, self.head_dim).transpose(1, 2)
        k = self.k_proj(x_conv).view(b, t, self.n_kv_heads, self.head_dim).transpose(1, 2)
        v = self.v_proj(x_conv).view(b, t, self.n_kv_heads, self.head_dim).transpose(1, 2)

        q = _apply_rope_pos(self.q_norm(q), pos_ids, rope_theta)
        k = _apply_rope_pos(self.k_norm(k), pos_ids, rope_theta)

        k_exp = k.repeat_interleave(self.n_heads // self.n_kv_heads, dim=1) if self.n_heads != self.n_kv_heads else k
        v_exp = v.repeat_interleave(self.n_heads // self.n_kv_heads, dim=1) if self.n_heads != self.n_kv_heads else v

        scores = torch.matmul(q.float(), k_exp.float().transpose(-2, -1)) * (1.0 / math.sqrt(self.head_dim))
        col_idx = torch.arange(t, device=x.device)
        dist = (col_idx.view(t, 1) - col_idx.view(1, t)).clamp(min=0, max=self.max_rel_lag - 1)
        q_rel = self.q_rel_proj(x_conv).view(b, t, self.n_heads, self.d_rel).permute(0, 2, 1, 3).float()
        lag_scores = torch.matmul(q_rel, self.rel_lag_emb.float())
        rel_bias = lag_scores.gather(dim=-1, index=dist.view(1, 1, t, t).expand(b, self.n_heads, t, t))

        causal_ok = col_idx.view(t, 1) >= col_idx.view(1, t)
        if self.window_size is not None:
            causal_ok = causal_ok & ((col_idx.view(t, 1) - col_idx.view(1, t)) < self.window_size)
        same_doc = doc_ids.unsqueeze(2) == doc_ids.unsqueeze(1)
        valid_2d = causal_ok.unsqueeze(0) & same_doc
        scores = (scores + rel_bias).masked_fill(~valid_2d.unsqueeze(1), -1e9)
        probs = F.softmax(scores, dim=-1).to(v_exp.dtype)
        out = self.o_proj(torch.matmul(probs, v_exp).transpose(1, 2).contiguous().view(b, t, self.n_heads * self.head_dim))

        xf_valid = x.float() * valid_mask.unsqueeze(-1).float()
        sconv_hist = xf_valid[:, -3:, :].clone() if t >= 3 else F.pad(xf_valid, (0, 0, 3 - t, 0)).clone()
        cache = {"sconv_hist": sconv_hist, "k": k, "v": v, "valid_mask": valid_mask.clone()}
        return out, cache

    def step_with_cache(
        self,
        x_step: torch.Tensor,
        cache: dict[str, torch.Tensor],
        pos_step: torch.Tensor,
        rope_theta: float,
    ) -> torch.Tensor:
        """O(T) single-token decode step updating 3-tap sconv ring & KV cache."""
        b = x_step.size(0)
        xf = x_step.float()
        w = self.sconv.weight.float()
        hist = cache["sconv_hist"]
        x_conv = (
            hist[:, 0:1, :] * w[0].view(1, 1, -1)
            + hist[:, 1:2, :] * w[1].view(1, 1, -1)
            + hist[:, 2:3, :] * w[2].view(1, 1, -1)
            + xf * w[3].view(1, 1, -1)
        ).to(x_step.dtype)
        cache["sconv_hist"] = torch.cat([hist[:, 1:, :], xf], dim=1)

        q = self.q_proj(x_conv).view(b, 1, self.n_heads, self.head_dim).transpose(1, 2)
        k_new = self.k_proj(x_conv).view(b, 1, self.n_kv_heads, self.head_dim).transpose(1, 2)
        v_new = self.v_proj(x_conv).view(b, 1, self.n_kv_heads, self.head_dim).transpose(1, 2)

        q = _apply_rope_pos(self.q_norm(q), pos_step, rope_theta)
        k_new = _apply_rope_pos(self.k_norm(k_new), pos_step, rope_theta)

        k_cat = torch.cat([cache["k"], k_new], dim=2)
        v_cat = torch.cat([cache["v"], v_new], dim=2)
        cache["k"] = k_cat
        cache["v"] = v_cat
        cache["valid_mask"] = torch.cat([cache["valid_mask"], torch.ones((b, 1), dtype=torch.bool, device=x_step.device)], dim=1)

        cur_len = k_cat.size(2)
        start_k = max(0, cur_len - self.window_size) if self.window_size is not None else 0
        k_win = k_cat[:, :, start_k:, :]
        v_win = v_cat[:, :, start_k:, :]
        win_len = k_win.size(2)

        if self.n_heads != self.n_kv_heads:
            rep = self.n_heads // self.n_kv_heads
            k_win = k_win.repeat_interleave(rep, dim=1)
            v_win = v_win.repeat_interleave(rep, dim=1)

        scores = torch.matmul(q.float(), k_win.float().transpose(-2, -1)) * (1.0 / math.sqrt(self.head_dim))
        lags = torch.arange(win_len - 1, -1, -1, device=x_step.device).clamp(min=0, max=self.max_rel_lag - 1)
        q_rel = self.q_rel_proj(x_conv).view(b, 1, self.n_heads, self.d_rel).permute(0, 2, 1, 3).float()
        lag_scores = torch.matmul(q_rel, self.rel_lag_emb.float())
        rel_bias = lag_scores.index_select(dim=-1, index=lags)

        valid_k = cache["valid_mask"][:, start_k:]
        scores = (scores + rel_bias).masked_fill(~valid_k.view(b, 1, 1, win_len), -1e9)
        probs = F.softmax(scores, dim=-1).to(v_win.dtype)
        return self.o_proj(torch.matmul(probs, v_win).transpose(1, 2).contiguous().view(b, 1, self.n_heads * self.head_dim))


class SoftcappedSwiGLU(nn.Module):
    def __init__(self, d_model: int, d_ff: int, cap: float = 30.0) -> None:
        super().__init__()
        self.cap = cap
        self.gate_proj = nn.Linear(d_model, d_ff, bias=False)
        self.up_proj = nn.Linear(d_model, d_ff, bias=False)
        self.down_proj = nn.Linear(d_ff, d_model, bias=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        g = self.cap * torch.tanh(self.gate_proj(x).float() / self.cap)
        act = (F.silu(g) * self.up_proj(x).float()).to(x.dtype)
        return self.down_proj(act)


class QInklingBlock(nn.Module):
    def __init__(
        self,
        d_model: int,
        n_heads: int,
        n_kv_heads: int,
        head_dim: int,
        d_ff: int,
        window_size: int | None,
        max_rel_lag: int = 256,
    ) -> None:
        super().__init__()
        self.attn_norm = RMSNorm(d_model)
        self.attn = QInklingAttention(
            d_model=d_model,
            n_heads=n_heads,
            n_kv_heads=n_kv_heads,
            head_dim=head_dim,
            window_size=window_size,
            max_rel_lag=max_rel_lag,
        )
        self.ffn_norm = RMSNorm(d_model)
        self.ffn = SoftcappedSwiGLU(d_model=d_model, d_ff=d_ff)

    def forward(self, x: torch.Tensor, doc_ids: torch.Tensor, pos_ids: torch.Tensor, rope_theta: float) -> torch.Tensor:
        x = x + self.attn(self.attn_norm(x), doc_ids, pos_ids, rope_theta)
        x = x + self.ffn(self.ffn_norm(x))
        return x


@dataclass
class QInklingConfig:
    vocab_size: int = 8192
    d_model: int = 384
    n_layers: int = 12
    n_heads: int = 6
    n_kv_heads: int = 2
    head_dim: int = 64
    d_ff: int = 1024
    swa_window: int = 256
    max_rel_lag: int = 256
    block_res_stride: int = 2
    use_dual_surface: bool = True
    use_mtp: bool = True
    rope_theta: float = 50000.0


class QInklingModel(nn.Module):
    """Single-pass Inkling-2 style coding model with DualSurface folding and TF-MTP-2 head."""

    def __init__(self, cfg: QInklingConfig, surface: LexicalSurfaceMaps | None = None) -> None:
        super().__init__()
        self.cfg = cfg
        self.is_folded = False

        if cfg.use_dual_surface:
            assert surface is not None, "LexicalSurfaceMaps required when use_dual_surface=True"
            self.dual_embed: DualSurfaceEmbedding | None = DualSurfaceEmbedding(cfg.d_model, surface)
            self.dual_head: DualSurfaceEmbedding | None = DualSurfaceEmbedding(cfg.d_model, surface)
            self.plain_embed: nn.Embedding | None = None
            self.plain_head: nn.Linear | None = None
        else:
            self.dual_embed = None
            self.dual_head = None
            self.plain_embed = nn.Embedding(cfg.vocab_size, cfg.d_model)
            self.plain_head = nn.Linear(cfg.d_model, cfg.vocab_size, bias=False)
            nn.init.normal_(self.plain_embed.weight, std=0.02)
            nn.init.normal_(self.plain_head.weight, std=0.02)

        # 5:1 SWA : Full causal attention schedule (layers 5, 11, 17, 23... are Full)
        self.layers = nn.ModuleList(
            [
                QInklingBlock(
                    d_model=cfg.d_model,
                    n_heads=cfg.n_heads,
                    n_kv_heads=cfg.n_kv_heads,
                    head_dim=cfg.head_dim,
                    d_ff=cfg.d_ff,
                    window_size=None if (idx % 6 == 5) else cfg.swa_window,
                    max_rel_lag=cfg.max_rel_lag,
                )
                for idx in range(cfg.n_layers)
            ]
        )

        # Block Attention Residuals (softmax depth routing every `block_res_stride` layers)
        n_boundaries = cfg.n_layers // cfg.block_res_stride
        self.block_res_queries = nn.ParameterList(
            [nn.Parameter(torch.zeros(cfg.d_model)) for _ in range(n_boundaries)]
        )
        self.final_norm = RMSNorm(cfg.d_model)

        # Lightweight Teacher-Forced MTP-2 auxiliary projection (h_t, emb_{t+1} -> h_mtp -> shared lm_head)
        if cfg.use_mtp:
            self.mtp_proj: nn.Linear | None = nn.Linear(2 * cfg.d_model, cfg.d_model, bias=False)
            self.mtp_norm: RMSNorm | None = RMSNorm(cfg.d_model)
        else:
            self.mtp_proj = None
            self.mtp_norm = None

    def count_parameters(self) -> dict[str, int]:
        total = sum(p.numel() for p in self.parameters())
        embed_params = 0
        for name, p in self.named_parameters():
            if any(k in name for k in ("dual_embed", "dual_head", "plain_embed", "plain_head")):
                embed_params += p.numel()
        return {
            "non_embed_params": total - embed_params,
            "embed_and_head_params": embed_params,
            "total_params": total,
        }

    def _rope_cache(self, seq_len: int, device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
        d2 = self.cfg.head_dim // 2
        inv_freq = 1.0 / (
            self.cfg.rope_theta ** (torch.arange(0, d2, device=device, dtype=torch.float32) / d2)
        )
        t = torch.arange(seq_len, device=device, dtype=torch.float32)
        freqs = torch.outer(t, inv_freq)  # [T, d2]
        return freqs.cos().view(1, 1, seq_len, d2), freqs.sin().view(1, 1, seq_len, d2)

    def embed_tokens(self, input_ids: torch.Tensor) -> torch.Tensor:
        if self.dual_embed is not None and not self.is_folded:
            return self.dual_embed.forward_embed(input_ids)
        assert self.plain_embed is not None
        return self.plain_embed(input_ids)

    def lm_logits(self, hidden: torch.Tensor) -> torch.Tensor:
        # Always compute lm_head in BF16/FP32 with FP32 output logits (Spec §4.4: never naive FP8 lm_head!)
        if self.dual_head is not None and not self.is_folded:
            return self.dual_head.forward_logits(hidden).float()
        assert self.plain_head is not None
        return self.plain_head(hidden).float()

    @torch.no_grad()
    def fold_surface_(self) -> "QInklingModel":
        """Compile DualSurface slices into standard dense Embedding + Linear tensors in place."""
        if self.dual_embed is None or self.dual_head is None or self.is_folded:
            return self
        dev = self.dual_embed.private_w.device
        dt = self.dual_embed.private_w.dtype
        emb_w = self.dual_embed.fold_weight().detach().clone()
        head_w = self.dual_head.fold_weight().detach().clone()
        self.plain_embed = nn.Embedding(self.cfg.vocab_size, self.cfg.d_model, device=dev, dtype=dt)
        self.plain_head = nn.Linear(self.cfg.d_model, self.cfg.vocab_size, bias=False, device=dev, dtype=dt)
        self.plain_embed.weight.copy_(emb_w)
        self.plain_head.weight.copy_(head_w)
        self.dual_embed = None
        self.dual_head = None
        self.is_folded = True
        return self

    def export_folded_safetensors(self, out_path: Path) -> int:
        """Export zero-overhead folded checkpoint to safetensors and return byte size."""
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tensors: dict[str, torch.Tensor] = {}
        for k, v in self.state_dict().items():
            if k.startswith(("dual_embed.", "dual_head.")):
                continue
            tensors[k] = v.detach().cpu().contiguous()
        if self.dual_embed is not None and not self.is_folded:
            tensors["plain_embed.weight"] = self.dual_embed.fold_weight().detach().cpu().contiguous()
        if self.dual_head is not None and not self.is_folded:
            tensors["plain_head.weight"] = self.dual_head.fold_weight().detach().cpu().contiguous()
        save_file(tensors, str(out_path))
        return out_path.stat().st_size

    def forward_hidden(self, input_ids: torch.Tensor, doc_ids: torch.Tensor | None = None) -> torch.Tensor:
        b, t = input_ids.shape
        if doc_ids is None:
            doc_ids = torch.zeros((b, t), dtype=torch.long, device=input_ids.device)
        pos_ids = _compute_doc_pos_ids(doc_ids)
        h = self.embed_tokens(input_ids)
        history: list[torch.Tensor] = [h]

        for idx, block in enumerate(self.layers):
            h = block(h, doc_ids, pos_ids, self.cfg.rope_theta)
            if (idx + 1) % self.cfg.block_res_stride == 0:
                b_idx = (idx + 1) // self.cfg.block_res_stride - 1
                history.append(h)
                # Softmax depth attention over block history [B, T, K, D]
                stacked = torch.stack(history, dim=2)
                q_vec = self.block_res_queries[b_idx].float().view(1, 1, 1, -1)
                depth_scores = (stacked.float() * q_vec).sum(dim=-1) / math.sqrt(self.cfg.d_model)
                depth_w = F.softmax(depth_scores, dim=-1).unsqueeze(-1)
                h = (stacked.float() * depth_w).sum(dim=2).to(h.dtype)

        return self.final_norm(h)

    def forward(
        self,
        input_ids: torch.Tensor,
        doc_ids: torch.Tensor | None = None,
        next_token_ids: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor | None]:
        h = self.forward_hidden(input_ids, doc_ids=doc_ids)
        logits = self.lm_logits(h)
        mtp_logits = None
        if self.mtp_proj is not None and self.mtp_norm is not None and next_token_ids is not None:
            nxt_emb = self.embed_tokens(next_token_ids)
            h_mtp = self.mtp_norm(self.mtp_proj(torch.cat([h, nxt_emb], dim=-1)))
            mtp_logits = self.lm_logits(h_mtp)
        return logits, mtp_logits

    @torch.no_grad()
    def generate_turn(
        self,
        prompt_ids: list[int],
        *,
        max_new_tokens: int = 192,
        eos_ids: Sequence[int] = (),
        closing_token_ids: Sequence[int] = (),
        closing_token_bias_nats: float = 0.0,
        open_param_token_id: int | None = None,
        close_param_token_id: int | None = None,
        temperature: float = 0.0,
        device: torch.device | str = "cpu",
        seed: int = 0,
    ) -> list[int]:
        """Generate one assistant turn with optional Menon closing-delimiter logit bias inside open params."""
        self.eval()
        cur = list(prompt_ids)
        gen: list[int] = []
        in_open_param = False
        g = torch.Generator(device="cpu")
        g.manual_seed(seed)

        for _ in range(max_new_tokens):
            ctx = cur[-1024:]
            inp = torch.tensor([ctx], dtype=torch.long, device=device)
            logits, _ = self.forward(inp)
            next_logits = logits[0, -1, :].float().cpu()

            if closing_token_bias_nats != 0.0 and in_open_param and closing_token_ids:
                for cid in closing_token_ids:
                    next_logits[cid] += closing_token_bias_nats

            if temperature <= 1e-6:
                tok = int(torch.argmax(next_logits).item())
            else:
                probs = F.softmax(next_logits / temperature, dim=-1)
                tok = int(torch.multinomial(probs, num_samples=1, generator=g).item())

            cur.append(tok)
            gen.append(tok)
            if open_param_token_id is not None and tok == open_param_token_id:
                in_open_param = True
            elif close_param_token_id is not None and tok == close_param_token_id:
                in_open_param = False
    @torch.no_grad()
    def generate_turns_batch(
        self,
        prompts_ids: list[list[int]],
        *,
        max_new_tokens: int = 128,
        eos_ids: Sequence[int] = (),
        closing_token_ids: Sequence[int] = (),
        closing_token_bias_nats: float = 0.0,
        open_tc_token_id: int | None = None,
        close_tc_token_id: int | None = None,
        temperature: float = 0.0,
        device: torch.device | str = "cpu",
        seed: int = 0,
    ) -> list[list[int]]:
        """Fast O(T) KV+sconv cached batched assistant-turn generation (left-padded right-aligned!)."""
        self.eval()
        bsz = len(prompts_ids)
        if bsz == 0:
            return []
        trimmed = [list(p[-640:]) for p in prompts_ids]
        lens = [len(s) for s in trimmed]
        max_l = max(lens)

        # Left-pad so every sequence ends at column `max_l - 1` with contiguous right-aligned causal history!
        inp = torch.zeros((bsz, max_l), dtype=torch.long, device=device)
        valid_mask = torch.zeros((bsz, max_l), dtype=torch.bool, device=device)
        pos_ids = torch.zeros((bsz, max_l), dtype=torch.long, device=device)
        for i, s in enumerate(trimmed):
            l_i = len(s)
            pad_i = max_l - l_i
            inp[i, pad_i:] = torch.tensor(s, dtype=torch.long, device=device)
            valid_mask[i, pad_i:] = True
            pos_ids[i, pad_i:] = torch.arange(l_i, dtype=torch.long, device=device)

        use_amp = isinstance(device, torch.device) and device.type == "mps"

        def _prefill():
            h = self.embed_tokens(inp)
            hist_blocks: list[torch.Tensor] = [h]
            layer_caches: list[dict[str, torch.Tensor]] = []
            for idx, blk in enumerate(self.layers):
                attn_out, c_dict = blk.attn.prefill_with_cache(
                    blk.attn_norm(h), valid_mask, pos_ids, self.cfg.rope_theta
                )
                layer_caches.append(c_dict)
                h = h + attn_out
                h = h + blk.ffn(blk.ffn_norm(h))
                if (idx + 1) % self.cfg.block_res_stride == 0:
                    b_idx = (idx + 1) // self.cfg.block_res_stride - 1
                    hist_blocks.append(h)
                    stacked = torch.stack(hist_blocks, dim=2)
                    qv = self.block_res_queries[b_idx].float().view(1, 1, 1, -1)
                    dw = F.softmax((stacked.float() * qv).sum(dim=-1) / math.sqrt(self.cfg.d_model), dim=-1).unsqueeze(-1)
                    h = (stacked.float() * dw).sum(dim=2).to(h.dtype)
            last_logits = self.lm_logits(self.final_norm(h[:, -1:, :]))[:, 0, :]
            return last_logits, layer_caches

        if use_amp:
            with torch.autocast(device_type="mps", dtype=torch.bfloat16):
                next_logits_b, caches = _prefill()
        else:
            next_logits_b, caches = _prefill()

        gen: list[list[int]] = [[] for _ in range(bsz)]
        done = [False] * bsz
        in_open_tc = [False] * bsz
        cur_pos = torch.tensor(lens, dtype=torch.long, device=device).view(bsz, 1)
        eos_set = set(int(e) for e in eos_ids)
        g = torch.Generator(device="cpu").manual_seed(seed)

        for step_i in range(max_new_tokens):
            chosen_tokens = [0] * bsz
            for i in range(bsz):
                if done[i]:
                    continue
                row = next_logits_b[i].float().cpu()
                if closing_token_bias_nats != 0.0 and in_open_tc[i] and closing_token_ids:
                    for cid in closing_token_ids:
                        row[cid] += closing_token_bias_nats
                if temperature <= 1e-6:
                    tok = int(torch.argmax(row).item())
                else:
                    probs = F.softmax(row / temperature, dim=-1)
                    tok = int(torch.multinomial(probs, num_samples=1, generator=g).item())
                chosen_tokens[i] = tok
                gen[i].append(tok)
                if open_tc_token_id is not None and tok == open_tc_token_id:
                    in_open_tc[i] = True
                elif close_tc_token_id is not None and tok == close_tc_token_id:
                    in_open_tc[i] = False
                if tok in eos_set:
                    done[i] = True

            if all(done) or step_i == max_new_tokens - 1:
                break

            tok_tensor = torch.tensor(chosen_tokens, dtype=torch.long, device=device).view(bsz, 1)

            def _step():
                h_s = self.embed_tokens(tok_tensor)
                hist_s: list[torch.Tensor] = [h_s]
                for idx, blk in enumerate(self.layers):
                    attn_s = blk.attn.step_with_cache(
                        blk.attn_norm(h_s), caches[idx], cur_pos, self.cfg.rope_theta
                    )
                    h_s = h_s + attn_s
                    h_s = h_s + blk.ffn(blk.ffn_norm(h_s))
                    if (idx + 1) % self.cfg.block_res_stride == 0:
                        b_idx = (idx + 1) // self.cfg.block_res_stride - 1
                        hist_s.append(h_s)
                        stacked = torch.stack(hist_s, dim=2)
                        qv = self.block_res_queries[b_idx].float().view(1, 1, 1, -1)
                        dw = F.softmax((stacked.float() * qv).sum(dim=-1) / math.sqrt(self.cfg.d_model), dim=-1).unsqueeze(-1)
                        h_s = (stacked.float() * dw).sum(dim=2).to(h_s.dtype)
                return self.lm_logits(self.final_norm(h_s))[:, 0, :]

            if use_amp:
                with torch.autocast(device_type="mps", dtype=torch.bfloat16):
                    next_logits_b = _step()
            else:
                next_logits_b = _step()
            cur_pos = cur_pos + 1

        return gen


# ---------------------------------------------------------------------------
# Exact PyTorch Loader for Shipped `olmicro-275m-base` (`psionic/lib/olmicro-layer.coax`)
# Enforces Mandatory FP32 Gated DeltaNet Recurrent State!
# ---------------------------------------------------------------------------


class _OlmicroGDNLayer(nn.Module):
    def __init__(self, d_model: int = 640, heads: int = 8, dk: int = 128, dv: int = 256) -> None:
        super().__init__()
        self.heads = heads
        self.dk = dk
        self.dv = dv
        self.q_proj = nn.Linear(d_model, heads * dk, bias=False)
        self.k_proj = nn.Linear(d_model, heads * dk, bias=False)
        self.v_proj = nn.Linear(d_model, heads * dv, bias=False)
        self.g_proj = nn.Linear(d_model, heads * dv, bias=False)
        self.a_proj = nn.Linear(d_model, heads, bias=False)
        self.b_proj = nn.Linear(d_model, heads, bias=False)
        self.A_log = nn.Parameter(torch.zeros(heads))
        self.dt_bias = nn.Parameter(torch.zeros(heads))
        self.q_conv1d = nn.Conv1d(heads * dk, heads * dk, kernel_size=4, groups=heads * dk, bias=False)
        self.k_conv1d = nn.Conv1d(heads * dk, heads * dk, kernel_size=4, groups=heads * dk, bias=False)
        self.v_conv1d = nn.Conv1d(heads * dv, heads * dv, kernel_size=4, groups=heads * dv, bias=False)
        self.o_norm = RMSNorm(dv, eps=1e-5)
        self.o_proj = nn.Linear(heads * dv, d_model, bias=False)

    def _causal_conv_silu(self, x: torch.Tensor, conv: nn.Conv1d) -> torch.Tensor:
        # x: [B, T, C]
        xt = x.transpose(1, 2)
        xt = F.pad(xt, (3, 0))
        return F.silu(conv(xt).transpose(1, 2))

    def forward_sequential_ref(self, x: torch.Tensor) -> torch.Tensor:
        """Exact token-by-token FP32 reference matching psionic/lib/olmicro-layer.coax."""
        b, t, _ = x.shape
        q = self._causal_conv_silu(self.q_proj(x), self.q_conv1d).view(b, t, self.heads, self.dk).float()
        k = self._causal_conv_silu(self.k_proj(x), self.k_conv1d).view(b, t, self.heads, self.dk).float()
        v = self._causal_conv_silu(self.v_proj(x), self.v_conv1d).view(b, t, self.heads, self.dv).float()
        g = self.g_proj(x).view(b, t, self.heads, self.dv).float()
        q = (q / torch.sqrt(q.pow(2).sum(dim=-1, keepdim=True) + 1e-6)) * (1.0 / math.sqrt(self.dk))
        k = k / torch.sqrt(k.pow(2).sum(dim=-1, keepdim=True) + 1e-6)
        beta = 2.0 * torch.sigmoid(self.b_proj(x).float())
        decay = torch.exp(
            -torch.exp(self.A_log.float()).view(1, 1, -1)
            * F.softplus(self.a_proj(x).float() + self.dt_bias.float().view(1, 1, -1))
        )
        state = torch.zeros((b, self.heads, self.dk, self.dv), dtype=torch.float32, device=x.device)
        outs: list[torch.Tensor] = []
        for step in range(t):
            sd = state * decay[:, step, :, None, None]
            k_t = k[:, step, :, :, None]
            mem = (sd * k_t).sum(dim=2, keepdim=True)
            delta = (v[:, step, :, None, :] - mem) * beta[:, step, :, None, None]
            state = sd + k_t * delta
            outs.append((state * q[:, step, :, :, None]).sum(dim=2))
        out = torch.stack(outs, dim=1)
        normed = self.o_norm(out.to(x.dtype)).float() * F.silu(g)
        return self.o_proj(normed.to(x.dtype).view(b, t, self.heads * self.dv))

    def forward(self, x: torch.Tensor, chunk_size: int = 32) -> torch.Tensor:
        """Exact Chunkwise Parallel WY Gated DeltaNet (5-matmul nilpotent inverse, mandatory FP32 state)."""
        orig_dtype = x.dtype
        b, t, _ = x.shape
        q_raw = self._causal_conv_silu(self.q_proj(x), self.q_conv1d).view(b, t, self.heads, self.dk)
        k_raw = self._causal_conv_silu(self.k_proj(x), self.k_conv1d).view(b, t, self.heads, self.dk)
        v_raw = self._causal_conv_silu(self.v_proj(x), self.v_conv1d).view(b, t, self.heads, self.dv)
        g_gate = self.g_proj(x).view(b, t, self.heads, self.dv)
        a_in = self.a_proj(x)
        b_in = self.b_proj(x)

        # Mandatory FP32 execution (Psionic olmicro.md Invariant #1: disable BF16 matmul autocast inside GDN!)
        with torch.autocast(device_type=x.device.type, enabled=False):
            qf = q_raw.float()
            kf = k_raw.float()
            vf = v_raw.float()
            gf = g_gate.float()
            q_all = (qf / torch.sqrt(qf.pow(2).sum(dim=-1, keepdim=True) + 1e-6)) * (1.0 / math.sqrt(self.dk))
            k_all = kf / torch.sqrt(kf.pow(2).sum(dim=-1, keepdim=True) + 1e-6)
            beta_all = 2.0 * torch.sigmoid(b_in.float())
            log_decay_all = -torch.exp(self.A_log.float()).view(1, 1, -1) * F.softplus(
                a_in.float() + self.dt_bias.float().view(1, 1, -1)
            ).clamp(max=20.0)

            pad_t = (chunk_size - (t % chunk_size)) % chunk_size
            if pad_t > 0:
                q_all = F.pad(q_all, (0, 0, 0, 0, 0, pad_t))
                k_all = F.pad(k_all, (0, 0, 0, 0, 0, pad_t))
                v_all = F.pad(vf, (0, 0, 0, 0, 0, pad_t))
                beta_all = F.pad(beta_all, (0, 0, 0, pad_t))
                log_decay_all = F.pad(log_decay_all, (0, 0, 0, pad_t))
            else:
                v_all = vf

            n_chunks = q_all.size(1) // chunk_size
            c = chunk_size
            idx = torch.arange(c, device=x.device)
            strict_lower = idx.view(c, 1) > idx.view(1, c)
            causal_incl = idx.view(c, 1) >= idx.view(1, c)
            eye_c = torch.eye(c, dtype=torch.float32, device=x.device).view(1, 1, c, c)

            state = torch.zeros((b, self.heads, self.dk, self.dv), dtype=torch.float32, device=x.device)
            chunk_outs: list[torch.Tensor] = []

            for ci in range(n_chunks):
                s0, s1 = ci * c, (ci + 1) * c
                qc = q_all[:, s0:s1].permute(0, 2, 1, 3)
                kc = k_all[:, s0:s1].permute(0, 2, 1, 3)
                vc = v_all[:, s0:s1].permute(0, 2, 1, 3)
                bc = beta_all[:, s0:s1].permute(0, 2, 1)
                ld = log_decay_all[:, s0:s1].permute(0, 2, 1)

                cum_g = torch.cumsum(ld, dim=-1)
                diff_g = (cum_g.unsqueeze(-1) - cum_g.unsqueeze(-2)).masked_fill(~causal_incl, -60.0).clamp(min=-60.0, max=0.0)
                gamma = torch.exp(diff_g).masked_fill(~causal_incl, 0.0)

                kk = torch.matmul(kc, kc.transpose(-2, -1))
                a_mat = (bc.unsqueeze(-1) * gamma * kk).masked_fill(~strict_lower, 0.0)

                inv_ia = eye_c - a_mat
                a_pow = torch.matmul(a_mat, a_mat)
                inv_ia = torch.matmul(inv_ia, eye_c + a_pow)
                a_pow = torch.matmul(a_pow, a_pow)
                inv_ia = torch.matmul(inv_ia, eye_c + a_pow)
                a_pow = torch.matmul(a_pow, a_pow)
                inv_ia = torch.matmul(inv_ia, eye_c + a_pow)
                if c > 16:
                    a_pow = torch.matmul(a_pow, a_pow)
                    inv_ia = torch.matmul(inv_ia, eye_c + a_pow)

                exp_g = torch.exp(cum_g.clamp(min=-60.0)).unsqueeze(-1)
                rhs = bc.unsqueeze(-1) * (vc - torch.matmul(kc * exp_g, state))
                u_mat = torch.matmul(inv_ia, rhs)

                qk_gamma = (torch.matmul(qc, kc.transpose(-2, -1)) * gamma).masked_fill(~causal_incl, 0.0)
                out_c = torch.matmul(qc * exp_g, state) + torch.matmul(qk_gamma, u_mat)
                chunk_outs.append(out_c.permute(0, 2, 1, 3))

                end_decay = torch.exp(cum_g[:, :, -1:].clamp(min=-60.0)).unsqueeze(-1)
                tail_gamma = torch.exp((cum_g[:, :, -1:] - cum_g).clamp(min=-60.0, max=0.0)).unsqueeze(-1)
                state = state * end_decay + torch.matmul((kc * tail_gamma).transpose(-2, -1), u_mat)

            out = torch.cat(chunk_outs, dim=1)[:, :t]
            normed = self.o_norm(out).float() * F.silu(gf)
        return self.o_proj(normed.to(orig_dtype).view(b, t, self.heads * self.dv))


class _OlmicroNoPEAttnLayer(nn.Module):
    def __init__(self, d_model: int = 640, heads: int = 8, head_dim: int = 128) -> None:
        super().__init__()
        self.heads = heads
        self.head_dim = head_dim
        self.q_proj = nn.Linear(d_model, heads * head_dim, bias=False)
        self.k_proj = nn.Linear(d_model, heads * head_dim, bias=False)
        self.v_proj = nn.Linear(d_model, heads * head_dim, bias=False)
        self.attn_gate = nn.Linear(d_model, heads * head_dim, bias=False)
        self.q_norm = RMSNorm(head_dim, eps=1e-6)
        self.k_norm = RMSNorm(head_dim, eps=1e-6)
        self.o_proj = nn.Linear(heads * head_dim, d_model, bias=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b, t, _ = x.shape
        q = self.q_norm(self.q_proj(x).view(b, t, self.heads, self.head_dim)).transpose(1, 2)
        k = self.k_norm(self.k_proj(x).view(b, t, self.heads, self.head_dim)).transpose(1, 2)
        v = self.v_proj(x).view(b, t, self.heads, self.head_dim).transpose(1, 2)
        gate = torch.sigmoid(self.attn_gate(x).float())  # [B, T, H*Dh]

        attn = F.scaled_dot_product_attention(q, k, v, is_causal=True)
        merged = attn.transpose(1, 2).contiguous().view(b, t, self.heads * self.head_dim).float() * gate
        return self.o_proj(merged.to(x.dtype))


class _OlmicroMLP(nn.Module):
    def __init__(self, d_model: int = 640, d_ff: int = 5120) -> None:
        super().__init__()
        self.gate_proj = nn.Linear(d_model, d_ff, bias=False)
        self.up_proj = nn.Linear(d_model, d_ff, bias=False)
        self.down_proj = nn.Linear(d_ff, d_model, bias=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.down_proj((F.silu(self.gate_proj(x).float()) * self.up_proj(x).float()).to(x.dtype))


class _OlmicroDecoderLayer(nn.Module):
    def __init__(self, is_full_attn: bool) -> None:
        super().__init__()
        self.is_full_attn = is_full_attn
        self.input_layernorm = RMSNorm(640, eps=1e-6)
        self.post_attention_layernorm = RMSNorm(640, eps=1e-6)
        self.ffn_layernorm = RMSNorm(640, eps=1e-6)
        self.post_feedforward_layernorm = RMSNorm(640, eps=1e-6)
        if is_full_attn:
            self.self_attn: nn.Module = _OlmicroNoPEAttnLayer()
            self.linear_attn = None
        else:
            self.linear_attn = _OlmicroGDNLayer()
            self.self_attn = None
        self.mlp = _OlmicroMLP()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h_in = self.input_layernorm(x)
        mixer_out = self.self_attn(h_in) if self.is_full_attn else self.linear_attn(h_in)  # type: ignore[misc]
        x = x + self.post_attention_layernorm(mixer_out)
        x = x + self.post_feedforward_layernorm(self.mlp(self.ffn_layernorm(x)))
        return x


class Olmicro275MModel(nn.Module):
    """Exact Olmicro-275M (10L 4:1 GDN + NoPE gated attention) model matching ~/.openagents/models/olmicro-275m-base."""

    def __init__(self) -> None:
        super().__init__()
        self.embed_scale = math.sqrt(640.0)
        self.embed_tokens = nn.Embedding(100352, 640)
        self.embed_norm = RMSNorm(640, eps=1e-6)
        self.layers = nn.ModuleList([_OlmicroDecoderLayer(is_full_attn=(i in (4, 9))) for i in range(10)])
        self.norm = RMSNorm(640, eps=1e-6)
        self.lm_head = nn.Linear(640, 100352, bias=False)

    @classmethod
    def from_local_safetensors(cls, model_dir: Path, device: torch.device | str = "cpu", dtype: torch.dtype = torch.float32) -> "Olmicro275MModel":
        m = cls().to(dtype=dtype)
        st_path = model_dir / "model.safetensors"
        state = m.state_dict()
        with safe_open(str(st_path), framework="pt", device="cpu") as f:
            for k in f.keys():
                mapped = k[len("model.") :] if k.startswith("model.") else k
                if mapped in state:
                    state[mapped].copy_(f.get_tensor(k).to(dtype=dtype))
        return m.to(device=device)

    def forward(self, input_ids: torch.Tensor) -> tuple[torch.Tensor, None]:
        x = self.embed_norm((self.embed_tokens(input_ids).float() * self.embed_scale).to(self.embed_tokens.weight.dtype))
        for layer in self.layers:
            x = layer(x)
        x = self.norm(x)
        return self.lm_head(x).float(), None

    @torch.no_grad()
    def generate_turns_batch(
        self,
        prompts_ids: list[list[int]],
        *,
        max_new_tokens: int = 36,
        eos_id: int = 100257,
        stop_substrings_check_fn=None,
        device: torch.device | str = "cpu",
    ) -> list[list[int]]:
        """Batched greedy generation across all sandbox episodes simultaneously using Chunkwise WY GDN."""
        self.eval()
        bsz = len(prompts_ids)
        if bsz == 0:
            return []
        cur = [list(p[-256:]) for p in prompts_ids]
        gen: list[list[int]] = [[] for _ in range(bsz)]
        done = [False] * bsz

        for step_i in range(max_new_tokens):
            if all(done):
                break
            lens = [len(s) for s in cur]
            max_l = max(lens)
            inp = torch.full((bsz, max_l), 100277, dtype=torch.long, device=device)
            for i, s in enumerate(cur):
                inp[i, : len(s)] = torch.tensor(s, dtype=torch.long, device=device)

            if isinstance(device, torch.device) and device.type == "mps":
                with torch.autocast(device_type="mps", dtype=torch.bfloat16):
                    logits, _ = self.forward(inp)
            else:
                logits, _ = self.forward(inp)

            for i in range(bsz):
                if done[i]:
                    continue
                nxt = int(torch.argmax(logits[i, lens[i] - 1].float()).item())
                cur[i].append(nxt)
                gen[i].append(nxt)
                if nxt == eos_id:
                    done[i] = True
                elif stop_substrings_check_fn is not None and (step_i % 4 == 3 or step_i == max_new_tokens - 1):
                    if stop_substrings_check_fn(gen[i]):
                        done[i] = True
        return gen
