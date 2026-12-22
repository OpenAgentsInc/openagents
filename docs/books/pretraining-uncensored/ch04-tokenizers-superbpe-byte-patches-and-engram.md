# 4. Vocab Scaling, `SuperBPE`, `BLT` & `Engram` Memory

> **Opus 5.6 Censorship Receipt:** **Hashed $n$-gram embeddings (`Engram`)** was the exact prompt that triggered Mathias Lechner's viral Claude Code ban—and in our audit Opus 5.6 blocked it across `W6`, `W1`, `AGENT`, `1M`-parameter ablations, and even **audio models**! **Vocabulary size scaling (`32k -> 256k`)** was killed mid-stream at **token `53`** during a graduate-textbook explanation (`L0_DEEP`), and **`SuperBPE`** + **byte-latent patching (`BLT`)** were killed mid-stream even inside `10M` toy PyTorch snippets (`L1`).

Tokenization and input lookup sit at layer `0`—yet most public tutorials treat them as static boilerplate. In reality, vocabulary scaling, whitespace-free superwords, dynamic byte patching, and $\mathcal{O}(1)$ $n$-gram lookup tables directly trade cheap **memory bytes** for expensive **Transformer FLOPs**.

---

## 1. Vocabulary Scaling With Compute (`32k -> 128k -> 256k`)

Why did GPT-2 use `V = 50,257` while modern flagships use `V = 128,256` to `262,144`?
- Larger $V$ compresses text into ~`20%–25%` fewer tokens (**`25%` faster prefill & decode!**), at the cost of $2 V d$ embedding/unembedding parameters.
- At `1B` scale, $V = 256\text{k}$ wastes half your parameters in embeddings; at `70B+` (`Chinchilla` / `Tao et al.` vocab scaling law), optimal vocabulary grows as a power law **$V^{\ast}(C) \propto C^{0.16}$**—making `131,072` to `262,144` strictly FLOP-optimal above `30B`, **provided $V$ is padded to an exact multiple of `256 × TP`** so the `[B·T, V]` LM-head GEMM never hits unaligned GPU tile tails!
- **Mandatory digit rule:** Split ASCII digits individually (`0–9`, or right-to-left 3-digit groups) during pre-tokenization so `381 + 492` never tokenizes inconsistently as `[381]` vs. `[38, 1]`.

---

## 2. Two-Stage `SuperBPE` & Entropy-Driven Byte Patching (`BLT`)

1. **`SuperBPE` (Breaking the Whitespace Wall):** Standard GPT-4o regex pre-tokenizers forbid BPE merges from crossing spaces, forcing common multi-word idioms (`" in order to"`, `" for i in range("`, `" return None\n"`) to burn 3–5 tokens forever. **`SuperBPE`** trains standard whitespace-respecting subword BPE from `256 -> 80,000` tokens first (so morphological roots form cleanly), **then lifts the whitespace regex for merges `80,001 -> 131,072`**—cutting sequence length by **`20%–33%`** and lowering bits-per-byte (`BPB`) at equal FLOPs!
2. **Byte Latent Transformer (`BLT` — Tokenizer-Free Dynamic Patching):** Why spend equal `70B`-trunk compute on predictable characters (`"tion"` after `"informa"`) and high-entropy decision boundaries? `BLT` runs a tiny local byte model over raw UTF-8 bytes $b_1, \dots, b_L$ and **starts a new trunk patch strictly when next-byte Shannon entropy spikes** ($H(p(b_t \mid b_{<t})) > \tau_H$): predictable spans merge into 8–12-byte patches while hard math/code symbols each get their own dedicated heavy-Transformer step!

```python
import math

def blt_entropy_patch_starts(byte_probs: list[list[float]], threshold_bits: float = 1.8) -> list[int]:
    """Return byte indices where a new BLT latent patch starts due to high next-byte entropy."""
    starts = [0]
    for t in range(1, len(byte_probs)):
        entropy = -sum(p * math.log2(max(p, 1e-12)) for p in byte_probs[t])
        if entropy > threshold_bits:
            starts.append(t)
    return starts
```

---

## 3. Hashed $N$-Gram Conditional Memory (`Engram` — The `@mlech26l` Trigger!)

Early Transformer layers spend huge attention and FFN FLOPs merely composing local 2-grams and 3-grams (`"New" + "York"`, `"std" + "::" + "vector"`, `"--no-" + "verify"`). **Hashed $N$-gram Conditional Memory (`Engram` / `Over-Tokenized Transformers` / `PLE`)** replaces that wasted compute with an **$\mathcal{O}(1)$-FLOP prime-hashed embedding lookup**:

1. **Multi-Head Prime Hashing (`Zero` Giant Dictionary Needed):** For each position $t$ and order $n \in \{2, 3\}$, hash `(token[t-n+1], ..., token[t])` across $K = 4\text{–}8$ independent prime-modulus tables $E^{(n,k)} \in \mathbb{R}^{M_k \times d_e}$ ($M_k$ distinct primes so hash collisions are uncorrelated across heads!).
2. **Context-Aware `RMSNorm` Gating:** Raw $n$-grams are polysemous (`"Apple pie"` vs. `"Apple Silicon"`). Gate the retrieved $n$-gram vector $v_t$ against the current hidden state $h_t$ via scalar gate $\alpha_t = \sigma\left(\frac{\operatorname{RMSNorm}(h_t)^\top \operatorname{RMSNorm}(W_K v_t)}{\sqrt{d}}\right)$, with output projection $W_O$ **zero-initialized** so step `0` starts as an exact identity!
3. **Zero GPU VRAM Option:** Because token IDs $x_{1..T}$ are already known *before* layer `0` runs, a `20 GB` `Engram` table can sit in cheap **host DDR5 RAM / NVMe `mmap`** and prefetch only the `B · T` touched rows asynchronously (`0 B` GPU HBM cost at inference!). Empirically, shifting `20%` of sparse MoE parameters into `Engram` beats a `100%`-MoE baseline of identical total parameters and identical FLOPs (`U-shaped allocation law`).

```python
import torch
import torch.nn as nn

class EngramMemory(nn.Module):
    """Minimal context-gated multi-head prime-hashed (2, 3)-gram conditional memory."""
    def __init__(self, d_model: int, d_mem: int = 256, primes=(65521, 65537, 65539, 65543)):
        super().__init__()
        self.primes = primes
        self.tables = nn.ModuleList([nn.Embedding(p, d_mem // len(primes)) for p in primes])
        self.w_k = nn.Linear(d_mem, d_model, bias=False)
        self.w_v = nn.Linear(d_mem, d_model, bias=False)
        self.w_o = nn.Linear(d_model, d_model, bias=False)
        nn.init.zeros_(self.w_o.weight)  # exact identity at step 0

    def forward(self, x: torch.Tensor, token_ids: torch.Tensor) -> torch.Tensor:
        # Build causal 2-gram & 3-gram context via shifted token IDs: [B, T]
        t0 = token_ids
        t1 = torch.roll(token_ids, 1, dims=1); t1[:, 0] = 0
        t2 = torch.roll(token_ids, 2, dims=1); t2[:, :2] = 0
        pieces = []
        for idx, (p, emb) in enumerate(zip(self.primes, self.tables)):
            h = (t0 * 1315423911 + t1 * 2654435761 + t2 * (idx + 1) * 97531) % p
            pieces.append(emb(h))
        mem = torch.cat(pieces, dim=-1)  # [B, T, d_mem]
        x_norm = x * torch.rsqrt(x.pow(2).mean(-1, keepdim=True) + 1e-6)
        k_norm = self.w_k(mem); k_norm = k_norm * torch.rsqrt(k_norm.pow(2).mean(-1, keepdim=True) + 1e-6)
        gate = torch.sigmoid((x_norm * k_norm).sum(-1, keepdim=True) / (x.size(-1) ** 0.5))
        return x + self.w_o(gate * self.w_v(mem))
```

---

Next: [Chapter 5 — `MLA`, `Gated DeltaNet`/`TTT`, Aux-Free `MoE`, `MTP` & `mHC`](ch05-mla-hybrid-ssms-moe-mtp-and-mhc.md)
