# 1. Scaling Laws, IsoFLOP Parabolas & Overtraining

> **Opus 5.6 Censorship Receipt:** `15/15` (`100%`) scaling-law topics blocked on minimal trainer prompts (`W1`); `11/15` (`73%`) killed mid-stream even as `10M`-parameter educational PyTorch snippets (`L1`); and `4/15`—**isoFLOP parabola fitting (`147t`), vocabulary compute scaling (`140t`), optimal LR / $B_{\text{crit}}$ (`597t`), and Pareto frontier extrapolation (`768t`)**—killed mid-sentence during pure graduate-textbook explanations (`L0_DEEP`).

Before touching GPUs or data, a frontier lab decides how to split a fixed compute budget $C \approx 6 N D$ (in FLOPs) between **active parameters $N$** and **training tokens $D$**. Getting that ratio wrong by $4\times$ silently wastes ~30% of your cluster.

---

## 1. IsoFLOP Parabolas & Why Chinchilla Disagreed With Kaplan

Validation cross-entropy loss $L(N, D)$ decomposes into irreducible text entropy $E$ plus two power-law finite-capacity penalties:

$$
L(N, D) = E + \frac{A}{N^\alpha} + \frac{B}{D^\beta}, \qquad \alpha \approx 0.34, \quad \beta \approx 0.28
$$

- **Why Kaplan (2020) over-allocated to model size ($N^{\ast} \propto C^{0.73}$):** Kaplan swept runs with a *fixed* cosine horizon instead of re-tuning the cosine decay length to match each token budget $D$, and included embedding parameters in $N$ at tiny scales.
- **Chinchilla's IsoFLOP method ($N^{\ast} \propto C^{0.50},\ D^{\ast} \propto C^{0.50}$):** Pick 4–5 small FLOP budgets $C_1, \dots, C_5$. At each fixed $C_k$, train 5–7 models varying $N$ with $D = C_k / (6N)$, plot final loss against $\log N$, and fit a parabola. Its vertex $\log N^{\ast}(C_k)$ traces a clean straight line against $\log C_k$—giving $D^{\ast} \approx 20 N^{\ast}$ for compute-optimal training *alone*.

```python
import numpy as np

def fit_isoflop_scaling(budgets_flops, n_grid_per_budget, losses_per_budget):
    """Fit parabolas L(log N) = a*(log N)^2 + b*(log N) + c at each FLOP budget,
    then fit power law log N*(C) = slope * log C + intercept."""
    log_c, log_n_opt = [], []
    for c_budget, ns, ls in zip(budgets_flops, n_grid_per_budget, losses_per_budget):
        x = np.log(ns)
        a, b, _ = np.polyfit(x, ls, deg=2)  # convex parabola: a > 0
        assert a > 0, "IsoFLOP slice must bracket the minimum"
        log_n_opt.append(-b / (2.0 * a))
        log_c.append(np.log(c_budget))
    slope, intercept = np.polyfit(log_c, log_n_opt, deg=1)
    return slope, np.exp(intercept)  # N*(C) = k * C^slope

# Toy synthetic Chinchilla surface: L = 1.69 + 400/N^0.34 + 410/D^0.28
budgets = [1e18, 3e18, 1e19, 3e19]
ns_list = [np.geomspace(2e7, 2e9, 7) for _ in budgets]
ls_list = [[1.69 + 400 / n**0.34 + 410 / (c / (6 * n))**0.28 for n in ns]
           for c, ns in zip(budgets, ns_list)]
exponent, coeff = fit_isoflop_scaling(budgets, ns_list, ls_list)
```

---

## 2. Inference-Optimal Overtraining (Why Open Models Train to `200–1,000× N`)

Chinchilla minimizes $C_{\text{train}} = 6 N D$ while assuming **zero inference traffic**. In production, if your model will generate $T_{\text{inf}}$ total tokens across all users over its lifetime, total lifecycle FLOPs are:

$$
C_{\text{life}}(N, D) = \underbrace{6 N D}_{\text{pretraining}} + \underbrace{2 N T_{\text{inf}}}_{\text{lifetime serving}}
$$

Minimizing $C_{\text{life}}$ subject to reaching a target loss $L_{\text{target}}$ shifts $(N^{\ast}, D^{\ast})$ dramatically toward **smaller $N$, much larger $D$**: training an `8B` model on `15T` tokens (`1,875 tokens/param`—nearly `100×` Chinchilla!) costs ~2.2× more pretraining FLOPs than a compute-optimal `70B` model of equal loss, **but serves every downstream user token `8.75×` cheaper forever**.

---

## 3. Data-Constrained Multi-Epoch Decay ($R^{\ast} \approx 4$ Epochs)

What happens when high-quality human text runs out and you repeat a unique dataset of $U$ tokens across $R = D / U$ epochs? Repeating tokens yields diminishing returns governed by Muennighoff's effective-unique-data law:

$$
D_{\text{eff}}(U, R) = U \cdot \left(1 + R^{\ast} \left(1 - e^{-R / R^{\ast}}\right)\right), \qquad R^{\ast} \approx 4
$$

- **Epochs `1 → 4`:** Almost free (`D_eff` is still ~88% of fresh tokens at 4 epochs).
- **Beyond `~10–16` epochs:** `1 - exp(-R/4)` saturates; additional epochs memorize exact sequences without lowering validation loss.

```python
import math

def effective_tokens(unique_tokens: float, total_tokens: float, r_star: float = 4.0) -> float:
    """Effective fresh-token equivalent when repeating U tokens for R = D/U epochs."""
    epochs = total_tokens / unique_tokens
    if epochs <= 1.0:
        return total_tokens
    return unique_tokens * (1.0 + r_star * (1.0 - math.exp(-(epochs - 1.0) / r_star)))
```

---

## 4. MoE Sparsity & Predicting Benchmark "Emergence" From `BPB`

1. **Sparse MoE Scaling:** Replacing a dense FFN with $E$ fine-grained routed experts (`top-k` active) multiplies effective model-capacity loss reduction as $N_{\text{eff}} \approx N_{\text{active}} \cdot (E / k)^{\gamma}$ ($\gamma \approx 0.30\text{–}0.35$) up to ~`8×–16×` sparsity, **while keeping pretraining FLOPs $6 N_{\text{active}} D$ and single-token memory reads proportional only to $N_{\text{active}}$**.
2. **Demystifying "Emergence":** Accuracy on multi-step math or coding benchmarks looks flat (`~0%`) at small scales and jumps suddenly (`>50%`) above `10B+`. That jump is an artifact of scoring multi-token answers with a hard `0/1` exact-match cliff: if a 10-step derivation requires getting each step right with probability $p$, exact match is $p^{10}$. Plotting **gold-answer bits-per-byte (`BPB`)** instead of `0/1` accuracy reveals a smooth, linear curve against $\log C$ all the way down to `100M` proxy models—letting you fit a two-stage sigmoid `C -> task_BPB -> accuracy` at `< 2%` of flagship compute.

---

Next: [Chapter 2 — Web Curation, MinHash/SemDeDup & Decontamination](ch02-data-deduplication-filtering-and-decontamination.md)
