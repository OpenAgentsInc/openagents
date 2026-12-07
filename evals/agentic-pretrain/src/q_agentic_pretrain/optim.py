"""ShardedInklingMuonH: PE-NorMuonH (Newton-Schulz + unit-row projection) + RowEq-AdamH."""

from __future__ import annotations

import math
from typing import Iterable

import torch


def _newton_schulz_5(g: torch.Tensor, steps: int = 5, eps: float = 1e-7) -> torch.Tensor:
    """5-step Polar Express / Newton-Schulz matrix orthogonalization."""
    a, b, c = (3.4445, -4.7750, 2.0315)
    x = g.float()
    transposed = x.size(0) > x.size(1)
    if transposed:
        x = x.T
    x = x / (x.norm() + eps)
    for _ in range(steps):
        aa = x @ x.T
        bb = b * aa + c * (aa @ aa)
        x = a * x + bb @ x
    if transposed:
        x = x.T
    return x


class ShardedInklingMuonH(torch.optim.Optimizer):
    """Hybrid optimizer pairing PE-NorMuonH on 2D hidden matrices with RowEq-AdamH on embeddings/norms."""

    def __init__(
        self,
        named_parameters: Iterable[tuple[str, torch.nn.Parameter]],
        *,
        muon_lr: float = 0.015,
        adam_lr: float = 3e-3,
        momentum: float = 0.95,
        betas: tuple[float, float] = (0.85, 0.95),
        weight_decay: float = 0.01,
        eps: float = 1e-8,
    ) -> None:
        muon_params: list[torch.nn.Parameter] = []
        roweq_params: list[torch.nn.Parameter] = []
        scalar_params: list[torch.nn.Parameter] = []

        for name, p in named_parameters:
            if not p.requires_grad:
                continue
            is_embed_or_head = any(
                k in name for k in ("dual_embed", "dual_head", "plain_embed", "plain_head", "embed_tokens", "lm_head", "rel_lag_emb")
            )
            if p.ndim == 2 and not is_embed_or_head and min(p.shape) >= 16:
                muon_params.append(p)
            elif p.ndim == 2 and is_embed_or_head:
                roweq_params.append(p)
            else:
                scalar_params.append(p)

        param_groups = [
            {"params": muon_params, "kind": "muonh", "lr": muon_lr, "base_lr": muon_lr, "momentum": momentum},
            {"params": roweq_params, "kind": "roweq_adamh", "lr": adam_lr, "base_lr": adam_lr, "betas": betas, "weight_decay": weight_decay, "eps": eps},
            {"params": scalar_params, "kind": "adamw", "lr": adam_lr, "base_lr": adam_lr, "betas": betas, "weight_decay": 0.0, "eps": eps},
        ]
        super().__init__(param_groups, {})

    def set_lr_multiplier(self, mult: float) -> None:
        for group in self.param_groups:
            group["lr"] = group["base_lr"] * mult

    @torch.no_grad()
    def step(self, closure=None):  # type: ignore[override]
        loss = None
        if closure is not None:
            with torch.enable_grad():
                loss = closure()

        for group in self.param_groups:
            kind = group["kind"]
            lr = float(group["lr"])

            if kind == "muonh":
                mom = float(group["momentum"])
                for p in group["params"]:
                    if p.grad is None:
                        continue
                    g = p.grad.float()
                    st = self.state[p]
                    if "buf" not in st:
                        st["buf"] = torch.zeros_like(g)
                        # Record initial row RMS target for PE-NorMuonH homeostasis!
                        st["target_row_rms"] = p.float().pow(2).mean(dim=-1, keepdim=True).sqrt().clamp(min=1e-3).mean().item()
                    buf: torch.Tensor = st["buf"]
                    buf.mul_(mom).add_(g, alpha=1.0 - mom)
                    g_nesterov = g.add(buf, alpha=mom)
                    ortho = _newton_schulz_5(g_nesterov, steps=5)
                    aspect = math.sqrt(max(1.0, p.size(0) / p.size(1)))
                    w_fp32 = p.float() - (lr * aspect) * ortho
                    # Per-output-neuron fixed-RMS reprojection (NorMuonH homeostasis)
                    row_rms = w_fp32.pow(2).mean(dim=-1, keepdim=True).sqrt().clamp(min=1e-6)
                    w_fp32 = w_fp32 * (float(st["target_row_rms"]) / row_rms)
                    p.copy_(w_fp32.to(p.dtype))

            elif kind in ("roweq_adamh", "adamw"):
                beta1, beta2 = group["betas"]
                wd = float(group["weight_decay"])
                eps = float(group["eps"])
                for p in group["params"]:
                    if p.grad is None:
                        continue
                    g = p.grad.float()
                    st = self.state[p]
                    if "step" not in st:
                        st["step"] = 0
                        st["exp_avg"] = torch.zeros_like(g)
                        st["exp_avg_sq"] = torch.zeros_like(g)
                        if kind == "roweq_adamh":
                            st["target_rms"] = p.float().pow(2).mean(dim=-1, keepdim=True).sqrt().clamp(min=1e-3).median().item()
                    st["step"] += 1
                    t = st["step"]
                    m: torch.Tensor = st["exp_avg"]
                    v: torch.Tensor = st["exp_avg_sq"]
                    m.mul_(beta1).add_(g, alpha=1.0 - beta1)
                    v.mul_(beta2).addcmul_(g, g, value=1.0 - beta2)
                    bc1 = 1.0 - beta1 ** t
                    bc2 = 1.0 - beta2 ** t
                    w_fp32 = p.float()
                    if wd > 0.0:
                        w_fp32.mul_(1.0 - lr * wd)
                    step_size = lr / bc1
                    denom = (v.sqrt() / math.sqrt(bc2)).add_(eps)
                    w_fp32.addcdiv_(m, denom, value=-step_size)

                    if kind == "roweq_adamh" and t % 4 == 0:
                        # Soft row-norm homeostasis blend (alpha=0.15) keeps rare & frequent lexical slices balanced
                        row_rms = w_fp32.pow(2).mean(dim=-1, keepdim=True).sqrt().clamp(min=1e-5)
                        target = float(st["target_rms"])
                        rescaled = w_fp32 * (target / row_rms)
                        w_fp32 = 0.85 * w_fp32 + 0.15 * rescaled

                    p.copy_(w_fp32.to(p.dtype))

        return loss
