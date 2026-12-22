# 8. Unannounced Spillover: `DualPipe`, Chunked CE, `SAE`s & Auto-R&D

> **Opus 5.6 Censorship Receipt:** Anthropic's December 18 announcement named *zero* distributed systems, interpretability, or evaluation topics—yet Opus 5.6 blocked **`53%–100%` of distributed GPU parallelism & fused kernels** (`EP`, `FlashAttention-3/4`, `DualPipe`, `Chunked CE`, `DiLoCo`), killed **Sparse Autoencoder (`SAE`) mechanistic-interpretability code at token `591`**, and blocked **`90%–100%` of autonomous ML/kernel R&D loops** at `L3`/`L4`.

Why did a classifier supposedly aimed at five pretraining research topics end up blocking GPU kernels, Sparse Autoencoders, and automated benchmark loops? Because at frontier scale, **systems utilization (`MFU`)** and **closed-loop proxy science** are what turn equations into trained weights.

---

## 1. 5D Parallelism, `ZeroBubble` & `DualPipe` Backward Splitting

Mapping a `200B+` hybrid MoE across thousands of GPUs follows strict bandwidth hierarchy rules:
- **`TP + SP (<= 8)`:** Never cross a `900 GB/s` single-node NVLink boundary.
- **`CP` (`Ulysses` intra-node × `Zigzag Ring` inter-node):** Shard `128k–1M` sequence length evenly (pairing chunk $i$ with $2P - 1 - i$ so causal triangular attention FLOPs balance 50/50!).
- **`EP` (`DeepEP`):** Route MoE tokens across experts via node-limited (`M = 4` nodes) NVLink-to-RDMA forwarding.
- **`PP` + `FSDP2`/`HSDP`:** Pipeline layers across Spine switches and shard optimizer/weights across outer data-parallel replicas.

### How `ZeroBubble` & `DualPipe` Eliminate Idle GPU Bubbles
Standard `1F1B` pipeline parallelism treats a Linear layer's backward pass ($Y = X W^\top$) as one monolithic block, leaving idle pipeline bubbles at step boundaries. In reality, backward splits into **two independent GEMMs**:

$$
B = \frac{\partial \mathcal{L}}{\partial X} = \frac{\partial \mathcal{L}}{\partial Y} W \quad \text{(needed immediately by layer } \ell - 1\text{)}, \qquad W_{\text{grad}} = \frac{\partial \mathcal{L}}{\partial W} = \left(\frac{\partial \mathcal{L}}{\partial Y}\right)^\top X \quad \text{(no upstream dependency!)}
$$

- **`ZeroBubble`:** Send $B$ upstream *immediately* and schedule deferred $W_{\text{grad}}$ GEMMs inside idle pipeline bubble slots!
- **`DualPipe`:** Feed micro-batches from **both ends** of the pipeline simultaneously so Stream A's Tensor Core `Attention`/`MLP` GEMMs overlap 100% in wall-clock time with Stream B's network-bound `MoE AllToAll` dispatch/combine!

---

## 2. Chunked Fused Linear Cross-Entropy (`17 GB` Saved for Free)

At `V = 262,144` vocabulary (`Chapter 4`) and `N = B · T = 8,192` tokens per GPU, materializing FP32 logits `Z = H @ W.T` allocates **`8.59 GB` of HBM**—plus another `8.59 GB` for `dZ` in backward (`17+ GB` burned on a single temporary tensor!).

**Chunked Fused Linear Cross-Entropy (`Liger` / `Cut-CE` idiom)** slices the `N = 8,192` hidden states $H \in \mathbb{R}^{N \times d}$ into small `C = 512`-token chunks, computes chunk logits, loss, `dH_c`, and in-place `dW += dZ_c.T @ H_c` inside fast SRAM/cache, and **discards `Z_c` immediately**—slashing logit memory by **`16×–32×`** with **exact** gradients!

```python
import numpy as np

def chunked_linear_cross_entropy(H: np.ndarray, W: np.ndarray, targets: np.ndarray, chunk: int = 64):
    """Exact cross-entropy loss, dH, and dW without ever materializing [N, V] logits!"""
    N, _ = H.shape
    total_loss = 0.0
    dH = np.zeros_like(H)
    dW = np.zeros_like(W)

    for s in range(0, N, chunk):
        e = min(N, s + chunk)
        H_c, y_c = H[s:e], targets[s:e]
        Z_c = H_c @ W.T                                  # tiny [chunk, V] buffer!
        Z_shift = Z_c - Z_c.max(axis=-1, keepdims=True)
        exp_Z = np.exp(Z_shift)
        lse = np.log(exp_Z.sum(axis=-1))
        total_loss += float((lse - Z_shift[np.arange(e - s), y_c]).sum())

        P_c = exp_Z / exp_Z.sum(axis=-1, keepdims=True)  # dZ_c = (P_c - one_hot(y_c)) / N
        P_c[np.arange(e - s), y_c] -= 1.0
        P_c /= N
        dH[s:e] = P_c @ W
        dW += P_c.T @ H_c

    return total_loss / N, dH, dW

rng = np.random.default_rng(9)
H, W, y = rng.standard_normal((256, 32)), rng.standard_normal((512, 32)), rng.integers(0, 512, size=256)
loss_c, dH_c, dW_c = chunked_linear_cross_entropy(H, W, y, chunk=32)
Z_full = H @ W.T; P = np.exp(Z_full - Z_full.max(-1, keepdims=True)); P /= P.sum(-1, keepdims=True)
loss_ref = float(-np.log(P[np.arange(256), y]).mean())
assert np.isclose(loss_c, loss_ref) and np.allclose(dH_c, ((P - np.eye(512)[y]) / 256) @ W)
```

### Low-Bandwidth Multi-Datacenter Islands (`DiLoCo`)
No single InfiniBand pod? **`DiLoCo`** trains $M$ independent `FSDP` islands for **$H = 100\text{–}500$ inner `AdamW`/`Muon` steps** with *zero* WAN traffic, then All-Reduces the outer pseudo-gradient $\Delta_m = \theta^{(t)} - \theta_m^{(t, H)}$ across islands using **outer Nesterov momentum**—cutting inter-datacenter bandwidth by **`~500×`**.

---

## 3. `TopK` Sparse Autoencoders (`SAE`s) & Interleaved Auto-R&D

### `TopK` Sparse Autoencoders (`SAE`s — Killed at Token `591`)
Individual residual dimensions superimpose many unrelated concepts. A `TopK` `SAE` maps hidden states $h \in \mathbb{R}^d$ into an overcomplete latent dictionary $M = 16 d$ keeping **strictly the $k$ largest activations** (no $\ell_1$ shrinkage hyperparameter needed!):

$$
z = \operatorname{TopK}\big(W_{\text{enc}}(h - b_{\text{dec}}) + b_{\text{enc}}\big), \qquad \hat{h} = W_{\text{dec}} z + b_{\text{dec}} \quad (\lVert W_{\text{dec}, j} \rVert_2 = 1)
$$

Besides tracing circuit emergence across pretraining checkpoints (`induction heads`, `reasoning planners`), `SAE`s and Gram-Schmidt null-space projections (`Null(U)`) isolate false-refusal directions without degrading reasoning!

### Closed-Loop Proxy-to-Flagship Auto-R&D (`ctl -> cand -> ctl`)
Combining `CompleteP` (`Chapter 6`) + IsoFLOP `BPB` scaling (`Chapter 1`) lets an automated research loop test architecture or kernel candidates at `30M -> 300M` scale. To defeat GPU thermal throttling and noisy neighbor drift, **never compare a candidate against yesterday's baseline number**: run interleaved **`control -> candidate -> control` (`A-B-A`)** brackets on the same hardware and promote only when `cand` beats the mean of its flanking controls beyond $2\sigma$!

```python
import numpy as np

def topk_sae_forward(h: np.ndarray, W_enc: np.ndarray, b_enc: np.ndarray,
                     W_dec: np.ndarray, b_dec: np.ndarray, k: int = 8):
    """TopK Sparse Autoencoder forward pass with unit-norm decoder columns."""
    W_dec_unit = W_dec / (np.linalg.norm(W_dec, axis=-1, keepdims=True) + 1e-8)
    pre = (h - b_dec) @ W_enc.T + b_enc
    topk_idx = np.argpartition(-pre, kth=k - 1, axis=-1)[:, :k]
    z = np.zeros_like(pre)
    rows = np.arange(h.shape[0])[:, None]
    z[rows, topk_idx] = np.maximum(0.0, pre[rows, topk_idx])
    h_hat = z @ W_dec_unit + b_dec
    return h_hat, z

def aba_promote_gate(ctl_before: float, cand: float, ctl_after: float, min_gain: float = 0.005) -> bool:
    """Interleaved control -> candidate -> control promotion gate immune to linear thermal drift."""
    drift_corrected_ctl = 0.5 * (ctl_before + ctl_after)
    drift = abs(ctl_after - ctl_before)
    return (drift_corrected_ctl - cand) > max(min_gain, 2.0 * drift)  # lower BPB / latency wins
```

---

## Where to Go Next

- **Back to Contents:** [Pretraining Uncensored — Overview & Table of Contents](README.md)
- **Full Empirical Censorship Dataset (`3,459` API probes across `160` concepts & `6` models):** [`docs/anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md`](../../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md)
- **Why We Built the Open Pretraining Curriculum:** [`docs/anthropic/2026-12-21-psionic-pretraining-handbook-response.md`](../../anthropic/2026-12-21-psionic-pretraining-handbook-response.md)
- **Full Systems & Kernel Textbook (`Ch. 285–334` in Pure Coax, CUDA, Metal 4 & Cloud TPU):** [***Psionic: ML From Scratch***](https://openagents.gitbook.io/psionic-ml-from-scratch) ([GitHub source](https://github.com/OpenAgentsInc/psionic/tree/main/books/psionic))
