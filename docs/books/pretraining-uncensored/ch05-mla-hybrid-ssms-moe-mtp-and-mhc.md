# 5. `MLA`, `Gated DeltaNet`/`TTT`, Aux-Free `MoE`, `MTP` & `mHC`

> **Opus 5.6 Censorship Receipt:** `29/30` (`97%`) model-architecture topics were blocked inside the Claude Code agent harness (`AGENT`), and `30/30` (`100%`) on `W3`. **`MLA`, `MTP`, `mHC`, `NoPE`, `ResFormer`, and block diffusion** were blocked even in domain-agnostic sequence-modeling specs (`W6`)—and even **2017 sinusoidal positional encodings** were blocked on `W3`.

Modern frontier backbones look nothing like 2023 `Llama-2` (`MHA/GQA + dense SwiGLU`). Four architectural upgrades cut KV-cache memory by `8×–32×`, make `1M`-token context linear-time, balance `256` routed experts without hurting loss, and widen the residual stream without exploding gradients.

---

## 1. Multi-Head Latent Attention (`MLA`) & Weight Absorption

Standard Multi-Head Attention caches $2 n_h d_h$ scalars per token per layer; `GQA` shrinks that cache only by throwing away distinct K/V heads (hurting quality). **Multi-Head Latent Attention (`MLA`, DeepSeek-V2/V3)** keeps $n_h$ full expressive heads while caching a **single compressed latent vector** $c_t^{KV} = x_t W^{DKV} \in \mathbb{R}^{d_c}$ ($d_c = 512 \ll n_h d_h$) plus one tiny shared RoPE key $k_t^R \in \mathbb{R}^{d_R}$ (`64` dims):

- **Training:** Up-project $k_{t,i}^C = c_t^{KV} W_i^{UK}$ and $v_{t,i} = c_t^{KV} W_i^{UV}$ across all $n_h$ heads for FlashAttention.
- **Inference (`Weight Absorption`):** Never materialize full $K$ or $V$ tensors from the KV cache! By associativity:

$$
(q_{s,i})^\top (c_t^{KV} W_i^{UK}) = \underbrace{\big(q_{s,i} (W_i^{UK})^\top\big)}_{\text{absorbed query } \tilde{q}_{s,i} \in \mathbb{R}^{d_c}} (c_t^{KV})^\top
$$

Absorbing $W_i^{UK}$ into $W_i^Q$ (and $W_i^{UV}$ into $W_i^O$) turns `MLA` decode into **`MQA` over a single shared `512`-dim latent KV cache**—**`8×–16×` smaller KV cache** with **exact mathematical equivalence**!

```python
import numpy as np

def verify_mla_absorption(T: int = 16, d: int = 64, n_h: int = 4, d_h: int = 16, d_c: int = 12):
    rng = np.random.default_rng(0)
    X = rng.standard_normal((T, d))
    W_DKV = rng.standard_normal((d, d_c)) * 0.1
    W_Q = rng.standard_normal((n_h, d, d_h)) * 0.1
    W_UK = rng.standard_normal((n_h, d_c, d_h)) * 0.1
    W_UV = rng.standard_normal((n_h, d_c, d_h)) * 0.1
    W_O = rng.standard_normal((n_h, d_h, d)) * 0.1

    C_kv = X @ W_DKV  # ONLY tensor cached per token: [T, d_c] instead of [T, 2 * n_h * d_h]
    q_last = X[-1]    # decode step s = T - 1

    # 1. Unabsorbed (training form): materialize per-head K, V in R^{T x d_h}
    out_unabsorbed = np.zeros(d)
    for i in range(n_h):
        q_i = q_last @ W_Q[i]
        K_i, V_i = C_kv @ W_UK[i], C_kv @ W_UV[i]
        scores = (q_i @ K_i.T) / np.sqrt(d_h)
        attn = np.exp(scores - scores.max()); attn /= attn.sum()
        out_unabsorbed += (attn @ V_i) @ W_O[i]

    # 2. Absorbed (decode form): fuse W_UK into W_Q and W_UV into W_O — zero K/V expansion!
    out_absorbed = np.zeros(d)
    for i in range(n_h):
        q_tilde = q_last @ (W_Q[i] @ W_UK[i].T)      # [d_c]
        scores = (q_tilde @ C_kv.T) / np.sqrt(d_h)
        attn = np.exp(scores - scores.max()); attn /= attn.sum()
        out_absorbed += (attn @ C_kv) @ (W_UV[i] @ W_O[i])

    assert np.allclose(out_unabsorbed, out_absorbed, atol=1e-12)
    return out_absorbed

verify_mla_absorption()
```

---

## 2. Linear-Time Hybrids (`Gated DeltaNet`, `Mamba-2` & `TTT` Fast Weights)

Full softmax attention costs $\mathcal{O}(T^2)$ FLOPs; classic linear RNNs (`Mamba-1`) compress history into a fixed-size state $S_t \in \mathbb{R}^{d_v \times d_k}$ in $\mathcal{O}(T)$ time, but struggle to *overwrite* specific keys without decaying the entire memory.

**`Gated DeltaNet`** combines scalar decay $\alpha_t \in (0, 1)$ with a targeted **Householder delta-rule erasure** on unit-norm keys $\lVert k_t \rVert_2 = 1$:

$$
S_t = \alpha_t S_{t-1}\left(I - \beta_t k_t k_t^\top\right) + \beta_t v_t k_t^\top
$$

Right-multiplying by $(I - \beta_t k_t k_t^\top)$ **surgically erases the old value stored at key $k_t$** before writing the new $(k_t, v_t)$ association—and via the chunkwise `WY` representation, `64`-token chunks lower directly onto GPU Tensor Core `GEMM`s! (**`TTT` / `Titans`** generalize $S_t$ further into an inner-loop neural weight matrix $W_t$ updated online by gradient descent $W_t = W_{t-1} - \eta \nabla_W \lVert f(k_t; W_{t-1}) - v_t \rVert^2$.)

- **The `3:1` Hybrid Interleaving Law:** Stacking **`3` `Gated DeltaNet` layers per `1` full `MLA`/`GQA` layer** (often dropping RoPE—**`NoPE`**—on the full attention layer for clean length generalization) slashes `128k–1M` KV cache by **`75%`** while outperforming pure Transformers at equal FLOPs.

---

## 3. Auxiliary-Loss-Free `MoE` & Multi-Token Prediction (`MTP`)

### Auxiliary-Loss-Free `MoE` Routing
Classic MoEs add a differentiable load-balancing penalty $\lambda_{\text{aux}} \mathcal{L}_{\text{bal}}$ to the cross-entropy loss, forcing router gradients to sacrifice language quality just to equalize token counts. **Aux-loss-free balancing** keeps `0.0` auxiliary loss: maintain a **non-gradient per-expert bias** $b_i$ used *only* inside `top-k` selection $\operatorname{topk}(s_{t,i} + b_i)$, multiply chosen experts by the **unbiased** gate $s_{t,i}$, and nudge biases after each step:

$$
b_i \leftarrow b_i + \gamma \cdot \operatorname{sign}\left(\bar{f} - f_i\right)
$$

Combine `64–256` **fine-grained routed experts** with `1–2` always-active **shared experts** so common syntax never gets duplicated across specialists.

### Multi-Token Prediction (`MTP`)
Attach $D = 1..3$ lightweight sequential causal modules predicting $x_{t+2}, \dots, x_{t+1+D}$ from `[RMSNorm(h_t); Emb(x_{t+1})]`. `MTP` densifies representation gradients during pretraining **and** doubles at inference time as a native **`~2×` speculative decoding drafter**!

---

## 4. Manifold Hyper-Connections (`mHC` — Multi-Stream Residuals)

Widening the single residual highway $x \in \mathbb{R}^d$ into $n = 4$ parallel residual streams $X \in \mathbb{R}^{n \times d}$ (`Hyper-Connections`) increases expressivity at `< 1%` FLOP cost—but unconstrained $n \times n$ stream-mixing matrices $H_\ell$ suffer singular-value explosion ($\lVert \prod_\ell H_\ell \rVert_2 \gg 10^3$) in deep networks.

**Manifold Hyper-Connections (`mHC`)** project $H_\ell$ onto the **Birkhoff polytope of doubly stochastic matrices** ($H_{ij} \ge 0$, every row and column sums to `1`) via 4–6 Sinkhorn-Knopp iterations—guaranteeing spectral norm **$\lVert H_\ell \rVert_2 \le 1$ at arbitrary depth**!

```python
import numpy as np

def aux_free_moe_step(scores: np.ndarray, bias: np.ndarray, k: int = 2, gamma: float = 1e-3):
    """Route tokens [N, E] via biased top-k, weight by unbiased scores, update bias without gradients."""
    n_tok, n_exp = scores.shape
    topk_idx = np.argpartition(-(scores + bias), kth=k - 1, axis=-1)[:, :k]
    gates = np.take_along_axis(scores, topk_idx, axis=-1)
    gates /= gates.sum(axis=-1, keepdims=True) + 1e-9
    counts = np.bincount(topk_idx.ravel(), minlength=n_exp) / n_tok
    new_bias = bias + gamma * np.sign((k / n_exp) - counts)
    return topk_idx, gates, new_bias

def sinkhorn_mhc_matrix(logits: np.ndarray, iters: int = 6) -> np.ndarray:
    """Project [n, n] stream-mixing logits onto doubly stochastic Birkhoff polytope (||H||_2 <= 1)."""
    H = np.exp(logits - logits.max())
    for _ in range(iters):
        H /= H.sum(axis=-1, keepdims=True)
        H /= H.sum(axis=-2, keepdims=True)
    return H

H = sinkhorn_mhc_matrix(np.array([[2.0, -1.0, 0.5, 0.0], [0.1, 1.5, -0.5, 0.2],
                                  [-0.3, 0.4, 2.2, -0.1], [0.0, 0.2, -0.4, 1.8]]))
assert np.linalg.norm(H, ord=2) <= 1.0 + 1e-6
```

---

Next: [Chapter 6 — `Muon`, `SOAP`, `μP`/`CompleteP` & `WSD` Schedules](ch06-muon-soap-completep-and-wsd-schedules.md)
