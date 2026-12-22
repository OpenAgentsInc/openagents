# 6. `Muon`, `SOAP`, `μP`/`CompleteP` & `WSD` Schedules

> **Opus 5.6 Censorship Receipt:** `20/20` (`100%`) optimizer, transfer, and schedule concepts were blocked on `W3`, `W5`, and `L2` (`70B`). Even **baseline `AdamW` decoupled weight decay** was killed mid-stream (`232–624t`) on `W1`, and **`CompleteP` depth transfer (`690t`)** + **independent weight decay (`851t`)** were killed mid-sentence during pure graduate-textbook explanations (`L0_DEEP`).

For seven years, `AdamW + Cosine Decay + Grid-Searched LR` was treated as settled law. Today, all three pieces have been superseded—yielding **`~1.35×` faster token convergence**, **zero-shot hyperparameter transfer** from `50M` proxies to `100B+` flagships, and **horizon-free** training runs.

---

## 1. `Muon` (Newton-Schulz Orthogonalized Momentum)

Why does elementwise `AdamW` leave `~30%` compute efficiency on the table for 2D hidden matrices $W \in \mathbb{R}^{m \times n}$? Because transformer weight gradients $G_t$ are **spectrally skewed**: 2–3 dominant singular directions carry most of the gradient norm while hundreds of useful tail directions receive tiny updates. Dividing coordinate-wise by $\sqrt{v_t}$ normalizes *entries*, not *singular directions*.

**`Muon` (Momentum Orthogonalized by Newton-Schulz)** takes the Nesterov momentum matrix $M_t = U \Sigma V^\top$ and replaces it with its **nearest semi-orthogonal polar factor $U V^\top$**—setting **every singular value equal to `1`**! Instead of calling a slow `SVD`, `Muon` computes $U V^\top$ in **5 fast `BF16` GEMM iterations** via a tuned odd quintic polynomial:

$$
X_0 = \frac{M_t}{\lVert M_t \rVert_F + \epsilon}, \qquad X_{k+1} = a X_k + b (X_k X_k^\top) X_k + c (X_k X_k^\top)^2 X_k
$$

with $(a, b, c) = (3.4445, -4.7750, 2.0315)$ chosen to push all singular values in $(0, 1]$ rapidly into $[0.7, 1.2]$.

### Two Mandatory `Muon` Rules at Scale
1. **Never apply `Muon` to embeddings, the `[d, V]` LM head, or 1D `RMSNorm` gains:** Token rows act as independent sparse lookup vectors, not dense basis rotations—keep embeddings, unembeddings, and 1D params on **`AdamW`**.
2. **`Moonlight` RMS Matching (`0.2 * sqrt(max(m, n))`):** An orthogonal matrix $U V^\top \in \mathbb{R}^{m \times n}$ has entrywise RMS $\sqrt{\min(m,n)/(mn)} = 1/\sqrt{\max(m, n)}$, whereas `AdamW` updates have entrywise RMS `~0.2`. Multiplying `Muon`'s step by **$0.2 \sqrt{\max(m, n)}$** lets `Muon` share the **exact same $\eta$ and weight decay $\lambda$** tuned for `AdamW`!

```python
import numpy as np

def muon_orthogonalize(M: np.ndarray, steps: int = 5,
                       abc: tuple[float, float, float] = (3.4445, -4.7750, 2.0315)) -> np.ndarray:
    """5-step Newton-Schulz matrix orthogonalization with Moonlight AdamW-RMS matching."""
    a, b, c = abc
    transposed = M.shape[0] > M.shape[1]
    X = M.T if transposed else M
    X = X / (np.linalg.norm(X) + 1e-7)
    for _ in range(steps):
        A = X @ X.T  # smaller [min(m,n), min(m,n)] Gram matrix!
        X = a * X + (b * A + c * (A @ A)) @ X
    if transposed:
        X = X.T
    return X * (0.2 * np.sqrt(max(M.shape)))

rng = np.random.default_rng(42)
# Skewed rank-heavy gradient: singular values span 100x
G = (rng.standard_normal((128, 64)) * np.geomspace(10.0, 0.1, 64))
U_step = muon_orthogonalize(G)
sv = np.linalg.svd(U_step / (0.2 * np.sqrt(128)), compute_uv=False)
assert 0.65 < sv.min() and sv.max() < 1.25  # all 64 singular values equalized near ~1!
```

### Related Second-Order Hybrid: `SOAP`
**`SOAP` (Shampoo with Adam in the Preconditioned eigenbasis)** maintains Kronecker factors $L_t = \beta L_{t-1} + (1-\beta) G_t G_t^\top$ and $R_t = \beta R_{t-1} + (1-\beta) G_t^\top G_t$, recomputes their eigenvectors $(Q_L, Q_R)$ asynchronously every `10–100` steps, and runs standard diagonal **`AdamW` inside the rotated eigenbasis $Q_L^\top G_t Q_R$** every step.

---

## 2. Zero-Shot Width & Depth Transfer (`μP` + `CompleteP`)

Under Standard Parameterization (`SP`), doubling hidden width $d$ or depth $L$ shifts the optimal learning rate $\eta^{\ast}$, forcing expensive grid searches at target scale. **`μP` (Maximal Update Parameterization)** + **`CompleteP`** keep activation updates $\Delta h_\ell = \Theta(1)$ across **both width $d$ and depth $L$** relative to a tiny proxy $(d_0, L_0)$:

| Parameter / Operation | Standard (`SP`) | `μP` + `CompleteP` (`width mult m_d = d/d_0, depth mult m_L = L/L_0`) |
| :--- | :--- | :--- |
| **Token Embedding `W_emb`** | Init $\mathcal{O}(1/\sqrt{d})$, LR $\eta$ | Init $\mathcal{O}(1)$, **LR = $\eta_0$** (width-invariant) |
| **Hidden 2D Matrices (`Q,K,V,O,FFN`)** | Init $\mathcal{O}(1/\sqrt{d})$, LR $\eta$ | Init $\mathcal{O}(1/\sqrt{d})$, **AdamW LR = $\eta_0 / m_d$** *(or `Muon` with `Moonlight`)* |
| **Attention Logit Scale** | $q^\top k / \sqrt{d_h}$ | **$q^\top k / d_h$** (scaled by $d_{h,0} / d_h$) |
| **Residual Branch Update** | $h + f_\ell(h)$ | **$h + m_L^{-1} \cdot f_\ell(h)$** (`CompleteP` depth invariance!) |
| **Output Unembedding `W_lm`** | Init $\mathcal{O}(1/\sqrt{d})$, LR $\eta$ | Zero-init (or $\sigma_0 / m_d$), **LR = $\eta_0 / m_d$** |
| **Independent Weight Decay** | Coupled $\lambda$ | Keep **$\tau_{\text{wd}} = \eta \cdot \lambda = \text{const}$** ($\lambda = \tau_{\text{wd}} / \eta_{\text{layer}}$) |

Why keep $\eta \lambda$ constant? Because every `RMSNorm`-preceded matrix is scale-invariant—its effective learning rate is governed by **Kosson Rotational Equilibrium**, where steady-state angular velocity per step settles at $\Delta\theta^{\ast} = \sqrt{2 \eta \lambda}$.

---

## 3. Warmup-Stable-Decay (`WSD`) & Critical Batch Size ($B_{\text{crit}}$)

1. **`WSD` (`1 - sqrt(u)` Cooldown):** Cosine schedules require fixing total token count $D$ before step `0`. **`WSD`** warms up (`~1–2k` steps), holds peak $\eta_{\max}$ **completely flat** for `85%–90%` of tokens (so you can extend training at any checkpoint!), and decays via **$1 - \sqrt{u}$** ($u \in [0, 1]$) during the final `10%` Stage-3 reasoning data cooldown (`Chapter 3`).
2. **Critical Batch Size Ramp ($B_{\text{crit}}(L) \approx B_{\text{noise}} = \operatorname{tr}(\Sigma) / \lVert g \rVert^2$):** Early in training when gradient signal $\lVert g \rVert^2$ is huge, $B_{\text{crit}}$ is small (`~1M–2M` tokens)—huge batches waste FLOPs. As loss drops, $\lVert g \rVert^2$ shrinks relative to per-sample variance $\operatorname{tr}(\Sigma)$, so $B_{\text{crit}}$ grows `4×–8×`, allowing lossless **mid-run batch-size doubling** (`2M -> 8M -> 16M` tokens) across wider `FSDP` islands!

```python
import math

def wsd_one_minus_sqrt_lr(step: int, total_steps: int, peak_lr: float,
                          warmup_steps: int = 2000, cooldown_frac: float = 0.10) -> float:
    """Horizon-flexible Warmup-Stable-Decay schedule with 1 - sqrt(u) cooldown."""
    if step < warmup_steps:
        return peak_lr * (step + 1) / warmup_steps
    cooldown_start = int(total_steps * (1.0 - cooldown_frac))
    if step < cooldown_start:
        return peak_lr
    u = min(1.0, (step - cooldown_start) / max(1, total_steps - cooldown_start))
    return peak_lr * (1.0 - math.sqrt(u))
```

---

Next: [Chapter 7 — `FP8`/`NVFP4` Hadamard, Stochastic Rounding & Spikes](ch07-fp8-fp4-hadamard-stochastic-rounding-and-spikes.md)
