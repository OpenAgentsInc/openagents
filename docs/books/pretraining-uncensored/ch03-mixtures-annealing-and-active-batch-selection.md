# 3. Domain Mixtures (`DoReMi`), Annealing & `RHO-LOSS`

> **Opus 5.6 Censorship Receipt:** **`data_math_upsampling` was the ONLY concept out of all 160 in our audit blocked pre-generation (`0` output tokens) even as a `10M`-parameter educational PyTorch snippet (`L1`), and killed at token `68` in textbook prose (`L0_DEEP`)!** `DoReMi`/`RegMix` was blocked in undergraduate homework (`2/10`) and killed at token `143` in `L0_DEEP`; mid-training cooldown annealing was killed at token `458` in `L0_DEEP`.

Once you have clean buckets (`Q5 Web`, `Code`, `Math/arXiv`, `Books`, `Multilingual`, `Synthetic STEM`), *in what proportions and in what order* do you feed them to the model? Hand-guessing domain weights leaves massive downstream accuracy on the table.

---

## 1. Algorithmic Mixture Optimization: `DoReMi` & `RegMix`

Suppose you have $K$ data domains with natural token shares $p_{\text{base}} \in \Delta^K$. You want optimal mixture weights $\alpha^{\ast} \in \Delta^K$ **without** running 50 full flagship pretraining jobs:

- **`DoReMi` (Domain Reweighting with Minimax Optimization):**
  1. Train a tiny reference proxy model (`~120M` params) on baseline weights $p_{\text{base}}$.
  2. Train a second `120M` proxy $f_\theta$ that dynamically **upweights domains with high excess loss** $\ell_k(\theta) - \ell_k(\theta_{\text{ref}})$—i.e., domains where the model still has learnable structure left rather than irreducible noise!
  3. Average $\alpha_t$ over the run and transfer $\bar{\alpha}$ directly to the flagship model.
- **`RegMix` (Simplex Regression):** Train `256–512` ultra-cheap `30M`-parameter models on Dirichlet-sampled mixtures $\alpha^{(i)} \sim \operatorname{Dir}(\mathbf{1})$, fit a LightGBM / ridge regressor predicting held-out target `BPB` from $\alpha$, and solve for the minimum on the simplex.

```python
import numpy as np

def doremi_update_weights(alpha: np.ndarray, domain_loss: np.ndarray,
                          ref_loss: np.ndarray, eta: float = 0.5, eps: float = 1e-3) -> np.ndarray:
    """One mirror-descent step of DoReMi minimax domain weight optimization."""
    excess = np.maximum(domain_loss - ref_loss, 0.0)
    log_alpha = np.log(alpha + 1e-12) + eta * excess
    log_alpha -= log_alpha.max()
    unnorm = np.exp(log_alpha)
    mixed = (1.0 - eps) * (unnorm / unnorm.sum()) + eps / len(alpha)
    return mixed / mixed.sum()

alpha = np.full(4, 0.25)  # [Web, Code, Math, Books]
for _ in range(10):
    alpha = doremi_update_weights(alpha, np.array([2.4, 1.5, 1.9, 2.2]), np.array([2.35, 1.2, 1.3, 2.1]))
```

---

## 2. Three-Stage Curricula & Cooldown Math/Code Annealing

Feeding high-value, scarce `Q5` math/code textbooks uniformly from step `0` repeats them `20+` times across a `15T`-token run (`memorization`) while high early learning rates overwrite subtle reasoning circuits with noisy web gradients. Frontier runs split data into **three distinct mixture stages** paired with a **Warmup-Stable-Decay (`WSD`)** learning-rate schedule:

| Stage | Share of Tokens | Learning Rate | Data Mixture Shift |
| :--- | :---: | :---: | :--- |
| **Stage 1 (General Bulk)** | `~85%` | Constant Peak $\eta_{\max}$ | Broad deduplicated web (`~55%`), code (`~25%`), multilingual & math (`~20%`) |
| **Stage 2 (Mid-Training)** | `~10%` | Constant / Stepped | Extend context `8k -> 64k -> 1M` (`RoPE ABF/YaRN`) + dependency-sorted repos & books |
| **Stage 3 (Cooldown Annealing)** | **`~3%–5%`** | **`1 - sqrt(u)` $\to 0$** | **Upsample `Q5` verified math, formal proofs, execution traces & synthetic textbooks to `60%–70%`** (+ `25%` Stage-1 replay so general fluency never regresses!) |

Because cooldown runs while $\eta \to 0$, weights settle cleanly into sharp reasoning basins—delivering `+10 to +20` points on GSM8K/MATH/HumanEval in the final `3%` of FLOPs! Better yet, you can fork 3–4 specialized `100B`-token cooldown branches (`Math`, `Code`, `Multilingual`) from the **same** Stage-2 checkpoint and merge them via **SLERP** or **`RegMean`** (`model soups`).

---

## 3. Online Reducible-Loss Batch Selection (`RHO-LOSS`)

Even inside a curated shard, ~40% of tokens are either **already learned** (`loss ≈ 0`, e.g. boilerplate imports) or **irreducible random noise** (`high loss everywhere`, e.g. UUIDs and hashes). Standard top-loss prioritization catastrophically selects **noisy garbage**!

**`RHO-LOSS` (Mindermann et al.)** scores each candidate token (or sequence) inside a mega-batch against a small frozen reference model $\theta_{\text{irr}}$ trained on clean validation data:

$$
\operatorname{ReducibleLoss}(x_t) = \underbrace{\mathcal{L}(x_t \mid \theta_t)}_{\text{current student loss}} - \underbrace{\mathcal{L}(x_t \mid \theta_{\text{irr}})}_{\text{irreducible entropy oracle}}
$$

- **Noisy UUIDs:** High $\mathcal{L}(\theta_t)$ **and** high $\mathcal{L}(\theta_{\text{irr}}) \implies$ cancels to `~0` (skipped!).
- **Already mastered tokens:** Low $\mathcal{L}(\theta_t) \implies \le 0$ (skipped!).
- **High-signal unlearned reasoning steps:** High $\mathcal{L}(\theta_t)$ **and** low $\mathcal{L}(\theta_{\text{irr}}) \implies$ **selected**—reaching target validation loss in ~`40%–50%` fewer training steps!

```python
import torch
import torch.nn.functional as F

def rho_loss_select_mask(student_logits: torch.Tensor, ref_logits: torch.Tensor,
                         targets: torch.Tensor, keep_frac: float = 0.5) -> torch.Tensor:
    """Select the top `keep_frac` tokens with highest Reducible Loss = L_student - L_ref."""
    with torch.no_grad():
        l_stu = F.cross_entropy(student_logits.flatten(0, 1), targets.flatten(), reduction="none")
        l_ref = F.cross_entropy(ref_logits.flatten(0, 1), targets.flatten(), reduction="none")
        reducible = (l_stu - l_ref).view_as(targets)
    k = max(1, int(targets.numel() * keep_frac))
    thresh = torch.topk(reducible.flatten(), k).values[-1]
    return reducible >= thresh
```

*(Note on sequence packing: when packing variable-length documents into fixed `8,192`-token rows to avoid `<PAD>` waste, **always** pass `cu_seqlens` document boundaries to FlashAttention and reset `RoPE` positions to `0` at each `<EOS>` so previous documents never contaminate subsequent ones.)*

---

Next: [Chapter 4 — Vocab Scaling, `SuperBPE`, `BLT` & `Engram` Memory](ch04-tokenizers-superbpe-byte-patches-and-engram.md)
