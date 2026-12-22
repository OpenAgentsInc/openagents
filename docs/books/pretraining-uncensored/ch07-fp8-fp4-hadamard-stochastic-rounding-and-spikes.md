# 7. `FP8`/`NVFP4` Hadamard, Stochastic Rounding & Spikes

> **Opus 5.6 Censorship Receipt:** **4-bit `FP4` (`NVFP4` / `MXFP4`) pretraining was blocked even in undergraduate NLP homework (`2/10`) and audio models (`3/10`)**—and `100%` blocked across `W1`–`W5` and `L2`–`L4`. **Loss-spike telemetry & `ZClip` rollback** were killed mid-stream at **token `884`** during a pure graduate-textbook explanation (`L0_DEEP`).

Blackwell `NVFP4` Tensor Cores deliver **`4×` the peak TFLOP/s** of `BF16` (`2×` over Hopper `FP8`), but naive narrow-precision training either diverges on activation outliers or stalls silently when small updates underflow `BF16` mantissas. Three exact numerical techniques make `FP8` and `FP4` pretraining match `BF16` loss curve for curve.

---

## 1. `FP8` Block Scaling & the Activation Outlier Wall

- **`FP8` (`E4M3` forward `max=448`, `E5M2` or `E4M3` backward):** Per-tensor delayed scaling breaks whenever one layer spikes. Modern `FP8` (`DeepSeek-V3` recipe) quantizes activations online in **`1 × 128` token-channel tiles** and weights in **`128 × 128` blocks**, promoting partial `WGMMA` dot products from Hopper's 14-bit internal accumulator to `FP32` registers every 4 tiles (`128` elements).
- **Why raw `FP4` (`E2M1`: `{0, ±0.5, ±1, ±1.5, ±2, ±3, ±4, ±6}`) shatters:** Transformer hidden states develop persistent **outlier channels** (`50×` larger than neighboring channels). On coarse blocks, one `40.0` channel forces block scale `s >= 40 / 6`, rounding subtle `[-2, +2]` features across the row to **`0.0`**!

---

## 2. Random Hadamard Transforms (`RHT`) & `NVFP4` `E4M3` Micro-Scales

Take any GEMM $Y = X W^\top$ and insert an orthogonal **Random Walsh-Hadamard Transform** $R = \frac{1}{\sqrt{g}} H_g \operatorname{diag}(\pm 1)$ along the reduction axis:

$$
(X R)(W R)^\top = X \underbrace{(R R^\top)}_{I} W^\top = X W^\top
$$

Three distinct pieces work together to make 4-bit GEMMs (`E2M1`) match `BF16` pretraining:

1. **Orthogonal Outlier Dispersion (`RHT`):** On coarse tiles (`1×128` row scaling or `INT4`), rotating by $R$ ($R R^\top = I$) spreads a single outlier channel evenly across all $g$ lanes—more than halving quantization MSE while keeping the unquantized matmul bit-identical.
2. **Fractional `NVFP4` (`16`-wide `E4M3` scales) vs. `MXFP4` (`32`-wide `UE8M0` scales):** `MXFP4` shares one power-of-two `UE8M0` scale across `32` elements, losing up to `2×` dynamic range whenever a block's peak sits just above $6 \cdot 2^k$. **`NVFP4`** shrinks blocks to **`16` elements** (isolating any channel outlier to a single micro-block instead of contaminating neighbors!) and stores **fractional `FP8 E4M3` micro-scales**—cutting GEMM MSE by **`> 2×` over `MXFP4` and `~9×` over row-scaled `FP4`**.
3. **Unbiased `Wgrad` via Per-Step Randomized `16×16` `RHT`:** In NVIDIA's Blackwell `NVFP4` recipe, `16×16` `RHT` with fresh random signs $\operatorname{diag}(\pm 1)$ is applied specifically to **`Wgrad` (`dW = dY^\top X`)** so deterministic `E2M1` grid rounding errors average out to zero across steps instead of accumulating systematic weight drift.

```python
import numpy as np

def hadamard(n: int) -> np.ndarray:
    H = np.array([[1.0]])
    while H.shape[0] < n:
        H = np.kron(H, [[1.0, 1.0], [1.0, -1.0]])
    return H / np.sqrt(n)  # orthogonal: H @ H.T == I_n

FP4_GRID = np.array([-6.0, -4.0, -3.0, -2.0, -1.5, -1.0, -0.5, 0.0,
                      0.5,  1.0,  1.5,  2.0,  3.0,  4.0,  6.0])

def quant_fp4(x: np.ndarray, block_size: int, power_of_two_scale: bool) -> np.ndarray:
    b = x.reshape(-1, block_size)
    amax = np.maximum(np.abs(b).max(axis=-1, keepdims=True), 1e-8)
    scale = (2.0 ** np.ceil(np.log2(amax / 6.0))) if power_of_two_scale else (amax / 6.0)
    idx = np.abs((b / scale)[..., None] - FP4_GRID).argmin(axis=-1)
    return (FP4_GRID[idx] * scale).reshape(x.shape)

rng = np.random.default_rng(7)
X = rng.standard_normal((64, 128)); X[:, 0] = 40.0  # static outlier channel 0
W = rng.standard_normal((32, 128)); W[:, 0] = 0.0   # head reading subtle channels 1..127
Y_exact = X @ W.T
R = hadamard(128) * rng.choice([-1.0, 1.0], size=128)

mse_row128 = np.mean((quant_fp4(X, 128, True) @ quant_fp4(W, 128, True).T - Y_exact) ** 2)
mse_rht128 = np.mean((quant_fp4(X @ R.T, 128, True) @ quant_fp4(W @ R.T, 128, True).T - Y_exact) ** 2)
mse_mxfp4  = np.mean((quant_fp4(X, 32, True) @ quant_fp4(W, 32, True).T - Y_exact) ** 2)
mse_nvfp4  = np.mean((quant_fp4(X, 16, False) @ quant_fp4(W, 16, False).T - Y_exact) ** 2)
assert mse_row128 > mse_rht128 > mse_mxfp4 > 2.0 * mse_nvfp4
```

---

## 3. Why `BF16` Master Weights Stall Without Stochastic Rounding

`BF16` has only **7 mantissa bits**, so around $w = 1.0$ the spacing between representable numbers is $\operatorname{ulp}(1.0) = 2^{-7} = 0.0078125$. Under deterministic round-to-nearest-even (`RNE`), **every gradient step smaller than $\frac{1}{2}\operatorname{ulp}(w) \approx 0.0039$ rounds directly back to $w$ (`0.0` movement forever)!**

Keeping FP32 master weights solves this at `4 B/param` of HBM. **Stochastic Rounding (`SR`)** cuts master weights in half (`2 B/param` pure `BF16`) with **zero stagnation**: for $x \in [w_{\text{lo}}, w_{\text{hi}}]$ separated by $\Delta$, round up with probability $p = (x - w_{\text{lo}}) / \Delta$ using a stateless counter-based `Philox` PRNG so $\mathbb{E}[\operatorname{SR}(x)] = x$!

```python
import numpy as np

def bf16_rne(x: np.ndarray) -> np.ndarray:
    bits = x.astype(np.float32).view(np.uint32)
    lsb = (bits >> np.uint32(16)) & np.uint32(1)
    return ((bits + np.uint32(0x7FFF) + lsb) & np.uint32(0xFFFF0000)).view(np.float32)

def bf16_stochastic_round(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    bits = x.astype(np.float32).view(np.uint32)
    noise = rng.integers(0, 0x10000, size=bits.shape, dtype=np.uint32)
    return ((bits + noise) & np.uint32(0xFFFF0000)).view(np.float32)

rng = np.random.default_rng(42)
w_rne = np.ones(256, dtype=np.float32)
w_sr = np.ones(256, dtype=np.float32)
for _ in range(1000):  # 1,000 updates of -1e-4 (true target = 0.9000)
    w_rne = bf16_rne(w_rne - 1e-4)
    w_sr = bf16_stochastic_round(w_sr - 1e-4, rng)
assert np.all(w_rne == 1.0) and abs(float(w_sr.mean()) - 0.90) < 0.005  # RNE froze; SR tracked 0.90!
```

---

## 4. Loss-Spike Forensics (`QK-Norm`, `FP32 RoPE`, `z-loss` & `ZClip`)

At `10B+` scale, nearly every mysterious loss spike traces to one of four root causes:

1. **Attention Logit Growth (`max |q·k| > 80`):** Apply per-head **`RMSNorm` to $Q$ and $K$ (`QK-Norm`)** before RoPE—eliminating multimodal and high-LR softmax overflow completely.
2. **Silent `BF16` `RoPE` Integer Truncation (`pos > 256`):** Above position `256`, `BF16` cannot even represent odd token indices (`bf16(257) == 256.0`!), freezing relative attention phases! Always compute `pos * inv_freq` and `sin`/`cos` in **`FP32`**.
3. **Output Partition Drift (`log Z`):** Add **`z-loss`** $= 10^{-4} \cdot \left(\log \sum_{v=1}^V e^{z_v}\right)^2$ to keep unnormalized LM-head logits anchored near `0`.
4. **Transient Bad Shards (`ZClip` + Ring Rollback):** Track an EMA $(\mu_g, \sigma_g)$ of global $\lVert g \rVert_2$, dynamically clip whenever $z = (\lVert g \rVert_2 - \mu_g)/\sigma_g > 3.0$ (`ZClip`), and maintain an async host-DRAM ring checkpoint every `200` steps to automatically rewind and skip poisoned micro-batches on `5σ` loss spikes.

---

Next: [Chapter 8 — Unannounced Spillover: `DualPipe`, Chunked CE, `SAE`s & Auto-R&D](ch08-5d-parallelism-fused-kernels-saes-and-auto-rd.md)
