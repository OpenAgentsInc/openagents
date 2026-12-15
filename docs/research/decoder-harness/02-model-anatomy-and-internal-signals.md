# 02 — Reading Model Anatomy Inside the Decode Loop

A central empirical finding of *Your Decoder is a Harness* is that **surface tokens and output entropy miss silent reasoning failures**—models frequently emit low-entropy, confident-looking tokens while remaining conflicted inside their recurrent memory, looped residual stream, or close-tag logit trajectory.

Because modern reasoning models already compute these internal tensors during the forward pass, the decoder harness packs compact scalar summaries into the **existing single GPU-to-host sync packet per step**. During passive monitoring runs, this adds **zero extra forward passes**, **zero extra device-to-host synchronizations**, and maintains **100% bit-exact output parity** across:
- All **381 `Inkling-2-Mini`** development items, and
- All **955,730 `Qwen3.5-0.8B`** generated tokens.

---

## Signal Inventory by Model Architecture

| Architecture Class | Models in Paper | Free Internal Signals Available | Architecture-Agnostic Surface / Logit Signals |
| :--- | :--- | :--- | :--- |
| **Hybrid Gated DeltaNet + Full Attention** | `Qwen3.5-0.8B`, `Qwen3.5-4B` *(also `Qwen4` GDN layers & OpenAgents `Olmicro`)* | Sampled GDN memory matrix `S` **effective rank** (min & mean), **32-step vs. 128-step state drift / oscillation ratio**, recurrent state norm drift | Raw `</think>` close-tag probability, peak close prob & peak age, top-1/top-2 logit margin, entropy & entropy slope, hesitation-token probability mass, 8-gram novelty |
| **Looped Mixture-of-Experts (Recurrent Depth)** | `Inkling-2-Mini` (26.4B, 24 layers, 3× loop on L6–17 = 48 visits) | **Cross-pass residual deltas** across recurrent depth passes (`< 1.0` convergence), MoE router weights *(note: specific metacognitive router experts did NOT generalize on holdout!)* | Raw `<|content_text|>` / close-tag probability, per-request EMA of top-1/top-2 probability margin, entropy slope |
| **Hybrid GDN + QSA Sparse Attn + MoE + Native Tools** | `Qwen4-35B-A3B` (128K) | GDN state & QSA group routing (plus native tool-call token boundaries & subprocess exit status) | Close-tag peak age, code-fence lifetime state, soft thinking-cap progress (`0.48` schedule), sparse 96-token state polling |
| **Pure Dense Transformer (Black-Box Logits Only)** | `Qwen3-8B` (control) | None required | Close-tag trajectories, top-1 to top-2 logit margin, hesitation alarm mass, entropy |

---

## 1. Gated DeltaNet Memory Geometry (`Qwen3.5-0.8B` & `Qwen3.5-4B`)

Passive monitoring of **1.16 million thinking steps** and **36,568 memory snapshots** across 250 `Qwen3.5-0.8B` development items revealed a counterintuitive geometric signature in the Gated DeltaNet recurrent state matrix `S`:

### Finding A: Loops *Inflate* Effective Rank (They Do Not Collapse It)

- Intuition might suggest a repetitive token loop would cause the recurrent memory matrix `S` to collapse toward rank 1.
- **Empirical reality is the opposite:** When the model is confused or looping, the sampled Gated DeltaNet memory matrix distributes spectral energy across a **higher effective rank**:
  - **Clean, settled reasoning trajectories:** settle to a low minimum effective rank (**median `1.39`**).
  - **Muddled or looping trajectories:** bloat upward (**`1.77+`**).

### Finding B: Short-to-Medium State Oscillation Ratio Predicts Loops Better Than Surface Counts

- Defined as the ratio of **32-step recurrent state drift** divided by **128-step recurrent state drift**:
  $$\text{oscillation\_ratio}(t) = \frac{\lVert S_t - S_{t-32} \rVert}{\lVert S_t - S_{t-128} \rVert}$$
- When a model makes steady forward progress, 128-step drift grows proportionally larger than 32-step drift. When it oscillates in a local semantic or instruction-following loop, short-term drift remains high while net 128-step displacement stalls—spiking the oscillation ratio.

### AUROC Comparison: Internal GDN Scalars vs. Surface Decoder Signals (`Qwen3.5-0.8B`)

| Signal | Source | Prediction Target | AUROC (`0.50` = chance) |
| :--- | :--- | :--- | :---: |
| **State oscillation ratio (`32-step / 128-step drift`)** | Internal GDN memory | Instruction-following loops | **`0.730`** |
| **Minimum memory effective rank** | Internal GDN memory | Correct final answer | **`0.729`** |
| **Mean memory effective rank** | Internal GDN memory | Wrong instruction-following answer | **`0.698`** |
| Rewind count | Surface decoder | Correct final answer *(vs. IF loops)* | `0.684` *(IF loops: `0.533`)* |
| Highest close-tag probability | Surface logits | Correct final answer | `0.683` |
| Forced exit count | Surface decoder | Correct final answer | `0.663` |
| Generation length | Surface decoder | Instruction-following loops | `0.612` |

### How Evolved Qwen3.5 Policies Exploit These Two Signals

Both plateau-evolved `Qwen3.5` policies combine internal and surface signals in two complementary rules:
1. **Rollback trigger:** Condition transactional rollback on **high state oscillation ratio** paired with **low n-gram novelty** (catching loops early while avoiding false rewinds during genuinely progressing derivations).
2. **Close confirmation:** Use **low effective rank** combined with **low state drift** to confirm reasoning has genuinely converged before nudging thinking closure.

---

## 2. Looped MoE Convergence & Close-Tag Trajectories (`Inkling-2-Mini`)

`Inkling-2-Mini` is a `26.4B` (`5.4B` active) looped Mixture-of-Experts model with `24` physical layers where layers `6–17` execute **`3` recurrent depth passes** (`48` logical layer visits total). Under stock high-effort decoding (`2.5K–4K` limits), it prematurely truncates **`24.4%`** of traces mid-thought (`75.6%` finish rate, `78.2%` accuracy).

### Finding A: How a Sample Ends Strongly Predicts Correctness

On hard multi-sample `Inkling-2-Mini` development items, per-sample accuracy separates dramatically by the model's live thinking-close trajectory:

| Sample Ending Pattern | Solved / Total | Accuracy | Notes |
| :--- | :---: | :---: | :--- |
| **Cut off at token limit** | `189 / 369` | **`51.2%`** | Truncated mid-thought; stock decoding's primary failure mode |
| **Plain natural close** | `44 / 66` | **`66.7%`** | `+15.5` pts over cutoff |
| **Considered closing → double-checked → closed** | `31 / 41` | **`75.6%`** | **`8` wins, `0` losses** paired within-problem win rate (`p = 0.0078`) |

### Finding B: Budget-Starvation Doubling Replicates on Untouched Holdout

When three initial samples all stall below a **`5%` close-tag probability**, spawning **two deferred follow-up samples with `2×` the thinking budget (up to `8,192` tokens)** cleanly replicated on the untouched 381-item holdout:

| Split (2× Budget Follow-Up Samples on Stalled Items) | Natural Close Accuracy | Cut Off at 2× Limit | Separation |
| :--- | :---: | :---: | :---: |
| **Development** | **`85.1%`** (`40 / 47`) | `51.3%` (`59 / 115`) | `+33.8` pts |
| **Untouched Sealed Holdout** | **`80.6%`** (`25 / 31`) | `45.5%` (`35 / 77`) | **`+35.1` pts** |

Across the `54` stalled holdout items, budget-starvation doubling improved item-level accuracy by **`+5.6` points (`28/54 → 31/54`)**, driving Inkling's five-way consensus peak to **`84.8%` overall (`+6.6` pts, `p = 3.9e-10`)** and **`85.6%` on sealed holdout (`+6.3` pts, `p = 3.9e-5`)**.

### Finding C: Single-Pass Margin EMA + Cross-Pass Residual Stability

To get speed *and* accuracy in **one pass**, the symmetric-evolved `Inkling-2-Mini` fast controller combines three internal/logit signals:
1. Current step's **top-1 to top-2 probability margin** relative to a **per-request exponential moving average (EMA)** (prevents closing on a contested fork where margin suddenly dips below the trace's own baseline).
2. **Cross-pass residual delta (`< 1.0`)** across Inkling's looped depth passes (confirms internal iterative refinement has stabilized).
3. **Entropy slope** (prunes redundant verification tails after convergence).

Result: **`81.9%`** accuracy (`+3.7` pts, `+48/-20`, `p = 9.1e-4`; `81.9%` holdout) in **`2.98s` vs `4.35s`** (`1.46×` faster than stock, `3.73×` faster than five-way consensus).

### Crucial Negative Result: Metacognitive Router Experts Failed Holdout

An extra branching rule keyed on five previously mapped "metacognitive" MoE router experts (`L13.E73`, `L13.E126`, `L15.E56`, `L17.E84`, and `L20.E80`):
- Scored **`+4 / -0`** on the development split,
- **Failed to generalize on the sealed holdout** (`34/41 → 33/41`, **`+1 / -2`**).

**Takeaway:** Low-dimensional, invariant geometric/statistical scalars (effective rank, state drift ratio, cross-pass residual norm, margin EMA, raw close-tag probability) generalize cleanly across splits; hard-coded individual MoE expert IDs overfit to development prompts.

---

## 3. Well-Calibrated Large Models (`Qwen4-35B-A3B` & `Qwen3-8B` Control)

Internal signals only unlock large accuracy lifts when stock decoding actually leaves **finish-rate or calibration headroom**:

- **`Qwen4-35B-A3B` (128K):** Stock decoding already finishes **`95.5%–96.5%`** of traces cleanly at **`81.9%`** accuracy.
  - Pure single-pass logit/state control therefore acts primarily as a **latency compressor**: sparse `96`-token polling + `0.48` soft thinking-cap schedule + per-lane fence and close-peak-age state machine delivers **`1.54×–1.63×` speedup** (`1.83×` on sealed holdout) at matched/slightly higher accuracy (`82.1%–82.4%`, `100%` finish).
  - Lifting accuracy `+5.0` points to **`86.8%`** required external computational grounding—**in-decoder native Python execution**, the **two-error recovery note**, and a **calm follow-up verification pass** (`1.19×` GPU time).
- **Dense `Qwen3-8B` (control, 773 items, 32K):** Stock decoding already finishes **`98.5%`** cleanly. The decoder harness leaves accuracy statistically unchanged (`62.6% → 62.2%`, `+16/-19`, `p = 0.74`) while trimming mean GPU time by **`4.9%`** (`18.07s → 17.18s`).
