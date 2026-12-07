# 03 — Architectures, Upstream Speedrun/Slowrun Transfers, the Swarm Recipe & Exact-Math Kernels

**Primary sources:**
- Blog & Appendix: <https://wenhaochai.com/blogs/swe-pretrain.html> (`#arch`, `#kernels`, `#app-fullset`, `#app-recipe`, `#app-arch`, `#app-kernels`, `#app-temp`, `#app-noise`)
- Experiment log: <https://wenhaochai.com/exps/swe-pretrain.html> (`#tracks`, `#arch`, `#nonarch`, `#loss-ablation`, `#speedrun-kernels`, `#swebench`, `#overtrain`)
- Cloned repositories (`~/work/projects/repos/`):
  - `wenhaochai/swe-pretrain` (`baselines/arch/{inkling_2_mini_p1,gau_pp_ds,gau_pp,...}`, `baselines/qwen3_130m/`, `docs/{PORTING_32K,BASELINES}.md`)
  - `KellerJordan/modded-nanogpt` (`4ea6b93`, 93 records ported)
  - `qlabs-eng/slowrun` (`c6f0fa1`, 39 records across `tiny` / `limited` / `two_hour` ported)
  - `Interactive-Active-AI/NextTransformer` (`25138b6`, `inkling_rel`, `attnres_full_canon_abcd`, `gym/`)
  - `nanosweb/nanoswe` (`e70bf71`, `subset91`, `v483_ids`, vLLM `SSSL` + `smear` repairs)

---

## 1. The 32-Entry Iso-Parameter Architecture Ablation (`22.8M` Non-Embedding, `2.60B` Tokens)

To eliminate wall-clock and custom-kernel confounds, SWE-PreTrain locked **all 32 architecture entries** (`16` base open architectures + `16` controlled variants/ablations) to one identical trainer (`baselines/qwen3_130m/train.py`):
- **Shared vocabulary & head:** `128,256`-token Marin / Llama-3 BPE (`embed` + untied `lm_head` = `131,334,144` params at `d_model = 512`).
- **Matched trunk size:** `22.82M` dense non-embedding parameters (`±5%`); MoE architectures replace routed + shared experts with one dense FFN of the architecture's own activation type while preserving attention, norms, positional encodings, and residual routing.
- **Fixed data & optimizer:** `4,959` steps × `16` sequences × `32,768` tokens = **`2.60B` tokens** on `Flash train` (per-document causal masking reset after `EOS = 128001`), `MuonH` (`5`-step Newton-Schulz `(3.4445, -4.7750, 2.0315)`, Nesterov `0.95`, Frobenius norm-preserving) on 2-D block matrices, `AdamH` on `lm_head`, `Adam` (`0.9/0.98`, `eps=1e-20`, `wd=0`) on embeddings/norms/1-D/3-D params, `20%` constant LR + `80%` linear decay (`2 SE` noise bar = `0.0042` BPB).

### 1.1 Complete 32-Entry Results Table

| Rank | Architecture / Variant | Category | Non-Emb Params | GFLOPs / tok | Clocked (s) | Train BPB | **`Dev AgenticBPB` ↓** |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| **1** | **`Inkling 2 Mini` (3 loops, 24 visits)** | Base (looped 3×) | `22.77M` | `1.073` | 9,550 | 0.2803 | **0.1670** |
| **2** | **`Inkling varloop` (1–5× train, 3× score)** | Base (looped) | `22.77M` | `1.073` | 9,949 | 0.2857 | **0.1690** |
| **3** | **`Inkling 2` (1 pass, 12 visits) *(Swarm backbone)*** | Control (`inkling_2_mini_p1`) | **`22.77M`** | **`0.729`** | 4,329 | 0.2879 | **0.1759** |
| **4** | **`GAU++ + DualSurface`** | Control (`gau_pp_ds`) | `22.93M` | `0.730` | 845 | 0.3000 | **0.1822** |
| **5** | **`GAU++` (`MHGAU` + SwiGLU)** | Control (`gau_pp`) | `22.93M` | `0.730` | 832 | 0.2970 | **0.1863** |
| 6 | `Inkling 2 NoPE` (1 pass, no rel-bias) | Control (`inkling_2_mini_p1_nope`) | `21.98M` | — | 2,480 | 0.3026 | 0.1877 |
| 7 | `DeepSeek V4.1-Flash + SPS` (`<predict>` stream) | V4.1-Flash add-on | `23.02M` | `~5.18` | 5,850 | 0.3078 | 0.1927 |
| 8 | `SenseNova-Loop` (3:1 linear/full + mHC, 12 visits) | Base (looped) | `22.82M` | `0.907` | 2,404 | 0.3102 | 0.1935 |
| 9 | `V4.1-Flash − K-norm` | Norm ablation | `23.01M` | — | 2,853 | 0.3088 | 0.1938 |
| 10 | `V4.1-Flash + feedback + SPS` | V4.1-Flash add-on | `23.54M` | — | 7,946 | 0.3098 | 0.1938 |
| 11 | `V4.1-Flash + feedback` (1/2/3-pass latent) | V4.1-Flash add-on | `23.54M` | — | 4,050 | 0.3113 | 0.1961 |
| 12 | `DeepSeek V4.1-Flash` (CED + 2:1 CSA2 + SWA-128 + mHC) | Base | `23.01M` | `2.772` | 2,852 | 0.3096 | 0.1962 |
| 13 | `V4.1-Flash − QK-norm` | Norm ablation | `23.01M` | — | 2,851 | 0.3102 | 0.1968 |
| 14 | `Qwen3 + value embeds` (5 untied `128K×512` tables) | Speedrun component | `22.82M` | — | 984 | 0.2958 | 0.1968 |
| 15 | `Qwen3 + softcap` (`23 * sigmoid((logits+5)/7.5)`) | Speedrun component | `22.82M` | — | 967 | 0.3154 | 0.1987 |
| 16 | `Kimi K3 + GQA + QK-norm` | Attention ablation | `22.77M` | — | 2,594 | 0.3073 | 0.2000 |
| 17 | `Nemotron 3.5` (Mamba-2 hybrid) | Base | `22.78M` | `0.953` | 1,119 | 0.3203 | 0.2011 |
| 18 | `Qwen3.8` (Gated DeltaNet hybrid) | Base | `22.79M` | `0.843` | 1,893 | 0.3172 | 0.2014 |
| 19 | `Kimi K3 + GQA` (RoPE GQA replacing NoPE MLA) | Attention ablation | `22.77M` | — | 2,593 | 0.3082 | 0.2021 |
| 20 | `Qwen3 + attn gate` (per-head sigmoid gate) | Speedrun component | `22.82M` | — | 947 | 0.3216 | 0.2024 |
| 21 | `Qwen3 + U-Net skips` | Speedrun component | `22.82M` | — | 942 | 0.3197 | 0.2034 |
| **22** | **`Qwen3` *(Baseline architecture)*** | **Base (reference)** | **`22.82M`** | **`1.135`** | **946** | **0.3217** | **0.2048** |
| 23 | `Olmicro` (4:1 GDN + gated NoPE, peri-norm) | Base | `22.79M` | **`0.645`** | 1,719 | 0.3159 | 0.2050 |
| 24 | `Kimi K3` (6:2 KDA + gated NoPE MLA) | Base | `22.75M` | `0.786` | 2,691 | 0.3149 | 0.2052 |
| 25 | `Qwen3 + ReLU²` (`inter = 2,688`) | Speedrun component | `22.82M` | — | 928 | 0.3281 | 0.2061 |
| 26 | `DeepSeek V4` | Base | `22.96M` | `0.764` | 1,542 | 0.3270 | 0.2063 |
| 27 | `GPT-OSS` (SWA + attention sinks) | Base | `22.45M` | `0.833` | 755 | 0.3320 | 0.2132 |
| 28 | `GLM-5.4` (2× loop) | Base (looped) | `23.01M` | `2.192` | 1,597 | 0.3363 | 0.2163 |
| 29 | `Llama 3` (GQA, no QK-norm) | Base | `22.81M` | `1.135` | 938 | 0.3358 | 0.2203 |
| 30 | `GAU` (original single-head $\text{ReLU}^2$ GAU) | Base | `22.92M` | `2.100` | 2,280 | 0.3397 | 0.2268 |
| 31 | `Ring-2.5` (1:7 MLA + linear) | Base | `23.01M` | `0.661` | 741 | 0.3522 | 0.2401 |
| 32 | `DeepSeek-V3` (MLA) | Base | `22.72M` | `2.040` | 1,716 | 0.3622 | 0.2410 |

**Key architectural findings:**
- **Why MLA (`DeepSeek-V3`, `Ring-2.5`) struggles at small dense scale on 32K copying:** Low-rank compressed KV bottlenecks hurt exact token/identifier copying across 32K windows (`0.2410` vs `0.2048` `Qwen3`). Replacing `Kimi K3`'s 2 full-attention NoPE MLA layers with RoPE GQA + per-head QK RMSNorm drops BPB from `0.2052` to `0.2000`.
- **Per-head QK RMSNorm is huge at 32K:** `Qwen3` (`0.2048`) beats `Llama 3` (`0.2203`) by **`-0.0155` BPB** purely from QK-norm + hybrid norm stability.
- **Ai2 `Olmicro` (`0.2050`) matches `Qwen3` (`0.2048`) at 43% fewer GFLOPs/tok (`0.645` vs `1.135`)** via its 4:1 Gated DeltaNet + gated NoPE full-attention + peri-norm design.
- **Weight-shared recurrence helps inside families (`0.1759` → `0.1670` on Inkling 2),** but `Inkling 2` already leads every non-Inkling design in **1 pass (`0.1759`)** at just `0.729 GFLOPs/tok`.

---

## 2. Exact Mathematical Anatomy of the Two Winning Backbones

### 2.1 `Inkling 2 Mini` (`baselines/arch/inkling_2_mini_p1/model.py`)
Scaled from `thinkingmachines/Inkling-2-Mini` (`c9d02830`) and `NextTransformer`'s `inkling_rel`:
1. **12-Layer Hybrid 5:1 Topology:** 3 prelude (`0..2`) + 6 core (`3..8`, looped $P=3$ times in `Inkling 2 Mini` or $P=1$ in `inkling_2_mini_p1`) + 3 coda (`9..11`). Layers `5` and `11` (`(l+1) % 6 == 0`) run **full 32K per-document causal attention**; the other 10 layers run **1,024-token sliding-window causal attention**.
2. **4-Tap Document-Isolated Causal Short Convolutions (`sconv_kernel_size = 4`):**
   - Reset cleanly across `EOS = 128001` boundaries via 3-lag same-document masks (`same1, same2, same3`).
   - **Sliding layers (static `sconv` on K, V, post-attn, post-MLP):** $\text{sconv}_{\text{static}}(x) = \frac{1}{\sqrt{5}}\!\left(x_t + \sum_{\tau=0}^3 w_\tau \odot x_{t-\tau}\mathbb{I}_{\text{same\_doc}}(t, t-\tau)\right)$.
   - **Full layers (dynamic input-conditioned `sconv` on K, V):** adds per-head projected weights $W_{\text{proj}} x_{\text{in}} \in \mathbb{R}^{N \times H_{kv} \times 4}$ to static taps, scaled by $1/3 = 1/\sqrt{9}$.
3. **No RoPE — L2-Clipped Q/K + Input-Conditioned 1,024-Lag Relative Bias + Sinks:**
   - Queries: $q = \text{clip}_{L_2}(q_{\text{raw}} \odot s_q,\; 2\sqrt{d_h}=16.0)$, multiplied on full layers by logarithmic position scale $1 + 0.1 \ln\max(1, (\text{pos}+1)/8192)$.
   - Keys & Values: $k = \text{clip}_{L_2}(\text{sconv}(k_{\text{raw}}),\; 16.0)$; $v = \text{RMSNorm}_{\text{unweighted}}(\text{sconv}(v_{\text{raw}}))$.
   - **Input-conditioned relative lag bias (`d_rel = 16`, `rel_extent = 1024`):** $r_t = \text{clip}_{L_2}(W_{\text{rel}} q_{\text{in}} \odot s_{\text{rel}},\; 2\sqrt{16}=8.0)$ (times log-scale on full layers), projected via $W_{\text{proj\_rel}} \in \mathbb{R}^{16 \times 1024}$ so each query token $t$ dynamically scores lag $d = t - j \in [0, 1023]$! Removing this single term (`inkling_2_mini_p1_nope`) costs **`+0.0118` Dev AgenticBPB** (`0.1759` → `0.1877`).
   - **Per-token attention sink + sigmoid output gate:** concatenates learned sink logit $s_{\text{sink}}(q_{\text{in}}) \in \mathbb{R}^H$ into the softmax denominator (dropped after softmax), multiplies attention output by $\sigma(W_{o,\text{gate}} q_{\text{in}})$, projects via $W_o$, and applies post-attention 4-tap `static_sconv`.
4. **Block Attention Residuals (`n_layers_per_attn_res_block = 3` → 4 blocks):**
   - Instead of a flat residual sum, completed 3-layer block states $\{b_1, \dots, b_k\}$ (each unweighted-RMSNormed) plus current partial block state $p$ are dynamically weighted per token via softmax dot-product with learned query vectors (`attn_res_query` — 1 query on sliding layers, 3 separate Q/K/V queries on full layers — and `mlp_res_query`). On multi-pass loops (`pass >= 2`), rank-16 `MessageGate` blends previous-pass states via $(1 - \tanh(W_f g)) \odot h + \tanh(W_m g) \odot m$.
5. **Softcapped SwiGLU FFN:** $\text{act} = \text{softcap}(g, 4.0) \cdot \sigma(g) \cdot \text{softcap}(u, 25.0)$ where $\text{softcap}(z, c) = c \tanh(z/c)$, followed by `down_proj` and post-MLP 4-tap `static_sconv`.

### 2.2 Swarm `GAU++` & Compile-Away `DualSurface` Lexical Slice Sharing (`baselines/arch/gau_pp_ds/model.py`)
Invented organically by the 72-agent swarm (`sr-40`, `sr-51`, `sr-53`) before the Inkling 2 kernel breakthroughs:
- **`MHGAU` + SwiGLU Trunk (`0.1863` iso-param):** Combines multi-head Gated Attention Units (`2` SiLU gate groups per head), **`LexMix-V`** ($V = 2(1-s)V_0 + 2s\,\text{VE}(x_0)$ blending normalized initial token embedding $x_0$), partial RoPE (`dims 0..31`, $\theta=10^6$) with explicit linear/log recency bias written into channels `15` and `31`, **`Holo-PPM`** on `dims 32..63` (a 10-level parallel Hillis-Steele complex leaky state scan $s_t = x_t + \gamma e^{i\theta} s_{t-1}$ with 1-hop key shift `k[t] <- s[t-1]` so keys summarize local prefix hashes for exact induction-head matching!), and **`IsoCTW`** readout (modulating diagonal value bypass $\beta V$ via per-head attention output log-RMS).
- **`DualSurface` Lexical Slice Sharing (`+0.0040` at 2.6B tok; `+0.0087` in V2 6.3B-tok single-factor knockout):**
  - Splits every token's `d`-dimensional `embed` and `lm_head` row into **4 channel slices**:
    - `[0 : d/2]` (`50%`): token-private parameters
    - `[d/2 : 3d/4]` (`25%`): shared across all BPE tokens with the same **stripped lowercase stem** (`" merge"`, `"Merge"`, `"MERGE"` $\to$ same owner row)
    - `[3d/4 : 7d/8]` (`12.5%`): shared across tokens with the same **digit-masked 3-byte prefix** (`num[:3]`)
    - `[7d/8 : d]` (`12.5%`): shared across tokens with the same **digit-masked 3-byte suffix** (`num[-3:]`)
  - During training, `scatter_surface_grad_` sums slice gradients onto owner rows before `all_reduce`. **At checkpoint save, `model.fold_surface()` materializes the composed slices into standard `[V, d]` `embed` and `lm_head` matrices — adding zero parameters, zero latency, and zero custom code at inference!**

---

## 3. What Transfers (and What Fails) from `modded-nanogpt`, `slowrun`, `NextTransformer` & `nanoswe`

### 3.1 `modded-nanogpt` (93 Records Ported) & `slowrun` (39 Records Ported) under `PORTING_32K`
Every historical record was ported with sequence length, sliding windows, and scoring windows locked to `32,768` tokens while preserving global tokens/step (`docs/PORTING_32K.md`):
- **`modded-nanogpt` progression (`#01` `0.2885` → `#88` `0.1883`):** Muon / NorMuon / Polar Express, QK-norm, value embeddings (`Qwen3 + value embeds` `-0.0080` BPB), asymmetric logit softcapping (`-0.0061` BPB), MUDD skip connections (`#81` `0.1917`), and prefix-token prediction (`#88` `0.1883`) transfer cleanly.
- **Why Hashed $N$-Gram Tables (`#62`, `#83`, `#92`'s 84.6M-row / 130 GB table) FAIL at 32K (`exps/swe-pretrain.html#tracks-ngram`):**
  - Across **31 controlled 32K runs (3 seeds/arm)**, adding `#62`'s `328M` or `#83`'s `369M` bigram hash table to an intact Transformer cuts *training* loss by `0.032–0.103 nats` while moving held-out `Dev AgenticBPB` by **`-0.0001` (`95% CI [-0.0017, +0.0015]`)** on `#62 vs #61`, **`-0.0003`** on `#83`, and **`+0.0012` (worse)** on `Qwen3 130M`.
  - Record `#92` (`ANVIL2`) looks better than `#92-no-ngram` (`-0.0049`) *only* because `#92` pruned 3 of `#91`'s 10 attention layers (costing `+0.0224` BPB on novel bytes, of which the 130 GB table recovers only two-thirds, still losing to intact `#91` by `+0.0014`).
  - **Root cause:** `79.8%` of dev argument bytes lie inside $\ge 16$-byte verbatim in-session copies, where 32K causal attention already compresses tokens to **`0.095` BPB**; context-blind static $n$-gram tables cannot beat dynamic in-context copying!
- **Other upstream winners that regress on 32K agent traces:**
  - **U-Net encoder-decoder skips** hurt `slowrun tiny #03` (`+0.005`), `slowrun limited #05` (`+0.008`), and `speedrun #11` at high LR.
  - **Quantizing the 128K `lm_head` to FP8 (`nonarch #06`)** degrades `Dev AgenticBPB` by **`+0.0107` (`+8.2 SD`)** despite 14% more steps — tool-call JSON arguments require high-precision logit discrimination.
  - **Upsampling `resolved == 1` 3:1 (`nonarch #05`) or training on `resolved == 1` alone (`speedrun-data`)** *hurts* `Dev AgenticBPB` (`+0.0026` to `+0.0072` BPB) because failed trajectories still contain valid file reads, grep searches, and syntax-accurate edits that broaden repository diversity!
  - **Training on tool-argument tokens alone (`weight 0` elsewhere)** catastrophically degrades `Dev AgenticBPB` by **`+0.050 to +0.124` BPB** — supervising tool outputs, user tasks, and `<think>` builds the internal representations that subsequent copy/edit heads read from context.

### 3.2 `NextTransformer` (`25138b6`) & `nanoswe` (`e70bf71`) Connections
- **`NextTransformer`:** Provided the clean MIT reference implementation of `Inkling REL` (`configs/others/inkling_rel.json`) and `AttnRes` (`configs/residual/attnres_full_canon_abcd.json`) handed to the SWE-PreTrain swarm, plus a major cautionary diagnostic: in `inkling_rel`'s 49.152B-token run, `CORE-22` left-truncation stripped `BOS` from 6,895/10,570 SQuAD prompts; restoring `BOS` at position 0 jumped SQuAD **+15.09 percentage points (`40.13%` → `55.22%`)** — directly informing SWE-PreTrain's `BOS`-prepended sliding-window scorer (`swe_pretrain/bpb.py:38`).
- **`nanoswe`:** Fork of `karpathy/nanochat` running community `SWE-bench Verified` speedruns at `12` ($60) and `192` ($1,000) `B200-hours` (web pretrain on `FineWeb-Edu` + `37.8B`-token SFT). SWE-PreTrain adopted `nanoswe`'s **`subset91` (`eval/ids/v091_ids.json`)** — the 91 Verified tasks solved by $\ge 3$ nanochat runs — and its **offline Apptainer `swebench` grading architecture**, while demonstrating that **zero `FineWeb-Edu` pre-training** is needed at all. `nanoswe/eval/README.md` also documents how fixing `SSSL` sliding-window train/serve parity and compiled `smear`-state isolation in vLLM lifted the exact same checkpoint from `11.93%` to `15.65%` `pass@1`.

---

## 4. The Validated 4-Part Swarm Recipe & Full 4-Tier Scaling Ladder

Because swarm agents bundled multiple ideas per commit, the host re-tested candidate components one at a time and froze **Main Line v1 ("Swarm Recipe")** around four validated pillars:

1. **Backbone:** Single-pass **12-layer `Inkling 2`** (`5:1` sliding-1024 to full-32K attention, 4-tap static/dynamic causal `sconv`, input-conditioned 1,024-lag relative attention bias, attention sinks, Block Attention Residuals, Softcapped SwiGLU).
2. **Role-and-Copy Token Loss Weighting (`-0.0124` BPB / `-9.5 SD` isolated):** A streaming 9-category tagger separates copied strings, JSON keys, code bodies, wrappers, tool outputs, thinking, and prose — keeping weight `1.0` on tool arguments while annealing thinking (`0.03`) and prose (`0.042`).
3. **`CopyTikTok` 32,768-Vocab BPE + Compile-Away `DualSurface` Embeddings (`-0.0087` BPB knockout):** Shrinks embedding + head parameters **4×** vs `Llama-3` `128,256` vocab **while encoding the 254.97 GB corpus in *fewer* tokens (`62.88B` vs `64.65B`, `-2.7%`)** because BPE merges are fit directly on code/agent traces.
4. **Optimizer & Auxiliary Heads:** `ShardedInklingMuonH` pairing **`PE-NorMuonH`** (Polar-Express normalized Muon with norm preservation) on 2-D matrices and **`RowEq-AdamH`** on vector/embedding weights, **Homotopy-Conjugate cross-entropy**, detached multi-token prediction (`TF-MTP`) heads at offsets `+2` and `+3`, and `0.03` pre-head dropout (`K5` knockout showed dropping `head_drop` costs `+0.0009` BPB).

### 4.1 Complete 4-Tier Single-Pass Scaling Ladder (`254.97 GB` = `1,756,559` Sessions)

| Tier (Internal Key) | Model Family | Total Params | Non-Emb Params | Train Hours (`8×H100`) | Final `Dev AgenticBPB` ↓ | Final All-Tok BPB ↓ | **`subset91` `K=1` (`pass@1`) ↑** | `subset91` `K=5` Mean (`pass@5`) ↑ | **Full `Verified 484` `pass@1` [95% CI] ↑** | **Clean `453` `pass@1` ↑** |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **22.8M** (`130m`) | Baseline (`Qwen3`) | `154.2M` | `22.8M` | 6.6 h | 0.1730 | 0.3068 | `0 / 91` (`0.00%`) | `0.0` (`0/91`) | `0 / 484` (`0.00%`) | `0.00%` |
| **22.8M** (`130m`) | **Swarm (`Inkling 2`)** | **`56.3M`** | **`22.8M`** | 10.7 h | **0.1316** | **0.2905** | **`3 / 91` (`3.30%`)** | `1.2` (`6/91`, `6.59%`) | — | — |
| **103M** (`300m`) | Baseline (`Qwen3`) | `299.7M` | `102.7M` | 16.5 h | 0.1273 | 0.2536 | `5 / 91` (`5.49%`) | `3.6` (`13/91`, `14.29%`) | `6 / 481` (`1.25%` `[0.42, 2.29]`) | `1.33%` |
| **103M** (`300m`) | **Swarm (`Inkling 2`)** | **`152.9M`** | **`102.6M`** | **14.9 h** | **0.1061** | **0.2492** | **`8 / 91` (`8.79%`)** | **`7.2` (`23/91`, `25.27%`)** | — | — |
| **341M** (`520m`) | Baseline (`Qwen3`) | `602.5M` | `339.8M` | 39.1 h | 0.1026 | 0.2243 | `15 / 91` (`16.48%`) | `15.0` (`42/91`, `46.15%`) | `16 / 484` (`3.31%` `[1.86, 4.96]`) | `3.53%` |
| **341M** (`520m`) | **Swarm (`Inkling 2`)** | **`408.2M`** | **`341.1M`** | **36.5 h** | **0.0864** | **0.2192** | **`23 / 91` (`25.27%`)** | `23.3` (`42/91` @ `K=3`) | **`27 / 484` (`5.58%` `[3.72, 7.85]`)** | **`5.96%`** |
| **905M** (`1_2b`) | Baseline (`Qwen3`) | `1,431.4M` | `906.1M` | 60.0 h | 0.0932 | 0.2196 | `25 / 91` (`27.47%`) | — | `30 / 484` (`6.20%` `[4.13, 8.47]`) | `6.62%` |
| **905M** (`1_2b`) | **Swarm (`Inkling 2`)** | **`1,039.6M`** | **`905.4M`** | **56.5 h** | **0.0796** | **0.2079** | **`34 / 91` (`37.36%`)** | `35.0` (`45/91` @ `K=2`) | **`43 / 484` (`8.88%` `[6.40, 11.57]`)** | **`9.49%`** |

### 4.2 Epoch-Fraction `Dev AgenticBPB` Progression (`25.5 GB` Steps Across `255 GB` Corpus)

| Model | 10% (`25.5G`) | 20% (`51G`) | 30% (`76.5G`) | 40% (`102G`) | 50% (`127G`) | 60% (`153G`) | 70% (`178G`) | 80% (`204G`) | 90% (`229G`) | **100% (`255G`)** |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline `22.8M` | 0.2989 | 0.2910 | 0.2727 | 0.2608 | 0.2422 | 0.2280 | 0.2156 | 0.2011 | 0.1879 | **0.1730** |
| **Swarm `22.8M`** | **0.2357** | **0.2316** | **0.2143** | **0.1997** | **0.1865** | **0.1741** | **0.1627** | **0.1532** | **0.1427** | **0.1316** |
| Baseline `103M` | 0.2321 | 0.2200 | 0.2062 | 0.1989 | 0.1825 | 0.1673 | 0.1519 | 0.1384 | 0.1299 | **0.1273** |
| **Swarm `103M`** | **0.2044** | **0.2021** | **0.1855** | **0.1713** | **0.1576** | **0.1446** | **0.1345** | **0.1254** | **0.1158** | **0.1061** |
| Baseline `340M` | 0.2002 | 0.1788 | 0.1673 | 0.1585 | 0.1452 | 0.1332 | 0.1219 | 0.1113 | 0.1046 | **0.1026** |
| **Swarm `341M`** | **0.1785** | **0.1708** | **0.1568** | **0.1436** | **0.1307** | **0.1190** | **0.1096** | **0.1015** | **0.0937** | **0.0864** |
| Baseline `906M` | 0.1872 | 0.1706 | 0.1581 | 0.1493 | 0.1366 | 0.1238 | 0.1117 | 0.1014 | 0.0952 | **0.0932** |
| **Swarm `905M`** | **0.1551** | **0.1483** | **0.1350** | **0.1237** | **0.1131** | **0.1041** | **0.0968** | **0.0906** | **0.0846** | **0.0796** |

### 4.3 Rollout Dynamics: Stuck Rule, Temperature & Zero-Cost Harness Best-of-$N$
1. **Qualitative behavior at `22.8M` (`pydata__xarray-4629`):** In 25 tool calls, `Swarm 22.8M` inspects `xarray/core/merge.py` with `sed`/`grep`, writes `/tmp/repro.py`, edits `merge_attrs` (`return dict(variable_attrs[0])`) via `str_replace_editor`, runs `pytest xarray/tests/test_merge.py` (`32 passed`), hits 4 unrelated failures in `test_dataset.py`, **autonomously runs `git stash && pytest ... && git stash pop` to verify those failures pre-date its edit**, inspects `git diff`, and calls `finish` — passing all 33 grading tests!
2. **4-Step vs 8-Step Identical `(action, observation)` Stuck Rule (`182` paired shadow-stop episodes):** Continuing past 4 identical turns to 8 turns changed the solved count by **`0`** (`36/91` vs `36/91` on `905M`; `27/91` vs `27/91` on `905M + closing-fix`; exact `McNemar p = 1.0`), because 13/48 looped episodes already held a solving diff before looping.
3. **Sampling Temperature (`0.3` vs `0.7` vs `1.0`):** `T = 1.0` loses `6.7–7.3` tasks (`z = -3.83` to `-5.04`) as `67–82%` of episodes wander to the 100-turn cap. `T = 0.3` raises loop/no-valid-call exits (`mean 24–29 turns` vs `64–68` at `0.7`), scoring within `2 SE` of `0.7` (`28.0` vs `23.3` on `Swarm 341M`, `SE = 3.0`).
4. **Zero-Cost Harness Pick Rule (`finish` call $\succ$ non-empty patch $\succ$ valid-call exit):**
   - Episodes ending with an explicit `finish` call solve **`76–80%`** of the time (`13/17` and `12/15` on `905M`).
   - Selecting among `K = 2–3` rollouts using *only* harness exit metadata (zero test execution, zero verifier model) lifts `Swarm 905M` (`K=2`, `T=0.7`) from `35.0` → **`42.0 / 91`** (`any=45`) and `Swarm 341M` (`K=3`, `T=0.3`) from `28.0` → **`40.2 / 91`** (`any=45`).

---

## 5. Exact-Math Kernel Engineering: `1.90×` Speedup on 905M (`5.00s` → `2.63s`)

After freezing `Main Line v1`, six swarm kernel specialists (`sr-72`, `sr-71`, `sr-53`, etc.) rewrote the bottlenecks of `Inkling 2` training. Every promotion had to pass a **strict 8-GPU distributed parity gate** (`140–200` steps from identical seed-0 weights and data: step-1 loss diff `<= 7.9e-5` — bit-identical `0.0` for `gd_joint_opt` — full trajectory inside `bf16` rerun noise, and checkpoint-resume relative param diff `<= 2.7e-6`):

| Promotion Stage on `Swarm 905M` (`1.05M tok/step`, `8×H100`) | Exact-Math Techniques Added | Step Time (ms) ↓ | Cumulative Speedup ↑ |
| --- | --- | ---: | ---: |
| `v2_base` (initial ladder trainer) | Baseline Triton rel-bias attention + PyTorch `sconv` + full ZeRO-1 buffer clear | `5,001.8 ms` | `1.00×` |
| **`gd_joint_opt` (`0%` → `30%`, saved `221 H100-h` across 4 tiers)** | `sr-72` register-tiled Triton rel-bias attention + `sr-71` runtime-selected 2-pass `sconv` backward + `sr-53` tail-only ZeRO-1 grad clear | `4,429.3 ms` (`319.6 ms` @ `22.8M`, `1.26×`) | `1.13×` (`1.26×` @ `22.8M`) |
| **Stage 2 (`30%` pass promotion)** | `sr-72` Hopper **Gluon SM90 `gd_g1h128` band attention** (also cut `341M` step `2.80s` → `1.90s`, `1.58×` in smoke) | `3,690 ms` | `1.36×` |
| **Stage 3 (`50%` pass promotion)** | **`A2`** attention kernels + **`A10`** selective activation checkpointing | `2,750 ms` | `1.82×` |
| **Stage 4 (`60%` → `100%` pass promotion)** | **`A4`** fused short-convolution (`sconv`) kernels (host ABBA verified) | **`2,630.6 ms`** | **`1.90×`** |
