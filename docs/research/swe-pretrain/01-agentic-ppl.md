# 01 — AgenticPPL: Why Trajectory Perplexity Ranks Agents Backwards & How 0.30% of Bytes Recover Capability

**Primary sources:**
- Blog (Nov 25, 2026): <https://wenhaochai.com/blogs/agentic-ppl.html>
- Experiment log (Nov 21–29, 2026): <https://wenhaochai.com/exps/pretrain-ppl-eval.html>
- Toolkit repository: <https://github.com/wenhaochai/AgenticPPL> (`~/work/projects/repos/AgenticPPL` @ `f6b5ee6`, `v0.3.0`, Apache-2.0)
- Dataset: <https://huggingface.co/datasets/wchai/AgenticPPL> (Apache-2.0)

---

## 1. The Perplexity Inversion Paradox on Agent Trajectories

In general pre-training, lower cross-entropy / bits-per-byte (compression) tracks downstream benchmark capability nearly linearly across model families ([Huang et al., COLM 2024](https://arxiv.org/abs/2404.09937)). Evaluating coding and CLI agents via trajectory perplexity — a single teacher-forced forward pass with zero Docker sandboxes and zero multi-turn rollouts — therefore looks like the ideal cheap proxy metric.

When tested against [**Terminal-Bench 2.1**](https://www.tbench.ai/) ([Merrill et al., 2026](https://arxiv.org/abs/2601.11868)) across **40 open-weight instruct models**, **plain full-trajectory perplexity ranks models backwards**:

| Target Score Mode | Dev Models Scored | Dev Spearman $\rho$ (lower PPL vs higher TB2.1) | Held-Out Models Scored (`21–37B` band) | Held-Out Spearman $\rho$ |
| --- | ---: | ---: | ---: | ---: |
| **Non-reasoning (`N`, primary)** | 20 (`2–14B` & `59–128B`) | **$-0.289$** | 9 (`21–37B`) | **$-0.883$** |
| **Reasoning (`R`, max effort)** | 25 (`2–14B` & `59–128B`) | **$-0.292$** | 15 (`21–37B`) | **$-0.495$** |

*(Sign convention note: the blog negates `AgenticPPL` so positive $\rho$ means "better metric aligns with higher TB2.1 score", whereas the `v0.3.0` CLI reports positive capped bits where lower is better and negative $\rho$ means right order. Throughout these tables, positive $\rho$ denotes alignment in the **correct capability direction** and negative $\rho$ denotes **inverted** ranking.)*

Within a single model family, larger models still achieve lower perplexity and higher TB2.1 scores. **Across families, the ordering flips:** for example, `IFM/K2-Horizon-7B` resolves **44.2%** of Terminal-Bench 2.1 vs **4.1%** for `mistralai/Ministral-3-8B`, yet `K2-Horizon-7B` has **higher plain perplexity on every single trajectory**.

---

## 2. Trajectory Dataset & Span Decomposition

### 2.1 Probe Construction (`wchai/AgenticPPL`)
All 2,361 trajectories run inside the **Terminus-2** CLI harness, where Turn 0 supplies the **task**, each assistant turn emits **thought**, **command** (`action`), and chat-template **formatting** (`markup`), and the shell replies with **terminal output** (`observation`). Any task sharing a 13-gram with a `Terminal-Bench 2.1` instruction was stripped prior to splitting, and every trajectory is truncated to a fixed message prefix ($\le 16\text{K}$ tokens across all tested tokenizers). No teacher model appears among the 40 evaluated open-weight models:

| Upstream Source (Apache-2.0) | Tasks (`dev` / `heldout`) | Teacher Models | Trajectories (`dev` / `heldout`) |
| --- | --- | --- | --- |
| [`Lego-X/Terminal-Lego-Traj-8k`](https://huggingface.co/datasets/Lego-X/Terminal-Lego-Traj-8k) (`02279e0`, StackOverflow → Docker tasks) | 292 / 288 | Claude Opus 4.6, GLM-5, DeepSeek-V3.2 | 876 / 864 |
| [`few-sh/terminal-wrench`](https://huggingface.co/datasets/few-sh/terminal-wrench) (`6ab64c4`, non-hack baseline runs on `camel-ai/seta-env`) | 175 / 54 | Claude Opus 4.6, Gemini 3.1 Pro, GPT-5.4 | 525 / 96 |
| **Total (`trajectories.jsonl.gz`, 15.4 MB)** | **467 / 342** | 5 frontier teachers | **1,401 (`~9.3M` tok) / 960 (`~6.2M` tok)** |

*(Data quirk documented in `MANIFEST.json`: 42 task pairs in `dev` and 42 in `heldout` have identical messages between the `GLM-5` and `DeepSeek-V3.2` `Terminal-Lego` exports; trajectory IDs hash `(source, teacher, messages)` so both copies are retained identically to the pre-registered runs.)*

### 2.2 Why Plain Perplexity Flips: Terminal Output Dominates Variance
Partitioning the 1,401 `dev` trajectories by typed byte span exposes the exact culprit:

| Byte Subset | Share of Bytes | Share of Perplexity | Spearman $\rho$ (`N` 20 models / `R` 25 models) |
| --- | ---: | ---: | ---: |
| All bytes (plain perplexity) | 100.0% | 100.0% | $-0.29$ / $-0.29$ |
| **Terminal output (`observation`)** | **35.7%** | **58.9%** | **$-0.42$ / $-0.37$** |
| All bytes except terminal output | 64.3% | 41.1% | $+0.56$ / $+0.40$ |
| Task (first user message) | 24.6% | 27.2% | $+0.52$ / $+0.33$ |
| Chat-template formatting (`markup`) | 5.9% | 0.7% | $+0.50$ / $+0.39$ |
| Assistant `Thought` | 15.8% | 9.1% | $+0.72$ / $+0.59$ |
| **Assistant `Commands` (`action`)** | **18.0%** | **4.1%** | **$+0.87$ / $+0.67$** |

**Mechanistic root cause (top-20 next-token inspection):**
- Terminal output accounts for **58.9% of total bits** and **87% of cross-model perplexity variance**.
- Inside terminal output (e.g., at a repeated shell prompt or multi-line log), **weak models (`Ministral-3-8B`) act as passive surface-text predictors**, copying the container hostname or repeating earlier log lines with high probability.
- **Strong agentic models (`K2-Horizon-7B`) put probability mass on starting their own next turn** (e.g., predicting their `<think>` tag or next shell command) whenever an observation line looks complete, incurring huge surprise spikes (`10–40 bits`) when the shell keeps printing output.

---

## 3. Strict Two-Agent Auto-Research Discovery Protocol

Searching for a token-selection rule directly on the evaluated models' per-token losses would trivially overfit 20–25 data points. Chai therefore designed a **strictly partitioned two-agent search** (executed on `Pumpkin`, see [Chapter 04](./04-pumpkin-and-72-agent-git-swarm.md)) where **neither agent ever sees any ranked model's per-token losses, model names, or held-out models**:

```mermaid
sequenceDiagram
    participant Outer as Outer Agent<br/>(Claude Code on Gemini 4 Carbon)
    participant Ref as Reference Evaluators<br/>(Flint & Inkling 2 Mini ~26B)
    participant Inner as Inner Agent<br/>(Claude Code on Gemini 4 Carbon)
    participant Harness as Dev Harness<br/>(20 N / 25 R Research Models)
    participant Holdout as Pre-Registered Vault<br/>(960 New Trajs × 15 Models 21-37B)

    Outer->>Ref: Code trajectory perturbations (e.g. hide output, strip thoughts, mask task)
    Ref-->>Inner: Per-token cross-entropy features on 1,401 dev trajectories (up to 31 features)
    Inner->>Harness: Submit pure Python (pick(ref_features), combine(model_bits_at_picks))
    Harness-->>Inner: Scalar dev Spearman ρ ONLY (no model names, no per-token losses)
    Inner-->>Outer: Dev ρ feedback for next perturbation
    Note over Inner,Holdout: Best program frozen by SHA-256 (commit 8392775) -> run ONCE on Holdout
```

### 3.1 Convergence of Three Independent Searches
Three unsteered two-agent runs (`f2f139bd`, `05dc517c`, `c684eadc`) ran in parallel for ~2.5 hours (~30–40 dev evaluations each), reaching $+0.96$ to $+0.97$ on `N` ($+0.84$ to $+0.90$ on `R`). Every single run converged on **the exact same physical signal** — **command tokens after Turn 0 whose `Flint` (`RecursiveSI/flint`, Apache-2.0) loss drops by $>0.5\text{ bits}$ once earlier terminal output is visible** ("observation gain"):

| Run ID | Frozen Program SHA-256 |Toolkit Pick Name | Share of All Bytes | Share of Asst Bytes | Share of Cmd Bytes | Exact `pick` & `combine` Rule Discovered |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `05dc517c` | `1152f4c8` | **`obsgain-easy` (default)** | **0.30%** (`94.7 KB`) | **0.88%** | **1.66%** | Turns $\ge 1$ command tokens where `Flint` loss drops $>0.5\text{ bits}$ with output visible **and** full-context `Flint` loss $<4.0\text{ bits}$. Combine: `capped_bits` at `2.0 bits`. |
| `f2f139bd` | `466edc35` | `obsgain-nothought` | 0.73% | 2.17% | 4.07% | Command tokens where `Flint` loss drops $>0.5\text{ bits}$ with output visible when **thoughts are stripped on both sides** (so a thought quoting the output doesn't mask the gain). Combine: `prob_mean` ($2^{-\text{bits}}$). |
| `c684eadc` | `b7f43f6c` | `obsgain-taskgain` | 0.51% | 1.50% | 2.81% | Turns $\ge 1$ `Flint` output gain $>0.5\text{ bits}$; if none in trajectory, Turn 0 command tokens where **task description** lowers `Flint` loss $>1.0\text{ bit}$. Combine: rank in top-20 capped at `1.5`. |

Concrete example of what `obsgain-easy` selects: after `ls` prints `deadsnakes-ppa.list` in terminal output, `AgenticPPL` skips generic syntax flags and selects the tokens of `deadsnakes-ppa.list` inside the agent's next `cat` command — directly testing whether the model **reads terminal observations and acts on them**.

---

## 4. Why 2-Bit Capping Beats Plain Mean Perplexity

Holding the picked token positions (`1152f4c8` and `466edc35`) fixed and varying only the reducer over those positions reveals a critical statistical property of action-token log-probabilities:

| Reducer over Picked Positions (`1152f4c8`) | Dev Spearman $\rho$ (`N` 20 models / `R` 25 models) | Why It Behaves This Way |
| --- | ---: | --- |
| **Mean perplexity capped at 4 bits** | **$+0.965$ / $+0.831$** | Bounds outlier misses while retaining moderate confidence gradations. |
| **Mean probability of actual token ($2^{-\text{bits}}$)** | **$+0.937$ / $+0.894$** | Naturally bounded in $[0, 1]$; a `40-bit` miss contributes $0$ instead of $-40$. |
| **Mean perplexity capped at 2 bits (default)** | **$+0.920$ / $+0.888$** | Balanced joint performance across both non-reasoning and reasoning rankings. |
| Plain mean perplexity (unbounded) | $+0.880$ / $+0.679$ | **No ceiling:** one confident bet on an equally valid shell flag (`grep -E` vs `awk`) costs `10–40 bits`, erasing dozens of `0.3-bit` wins. |
| Plain mean perplexity weighted by bytes | $+0.880$ / $+0.679$ | Identical vulnerability to unbounded outlier tokens. |
| Mean perplexity capped at 1 bit | $+0.797$ / $+0.785$ | Too aggressive: collapses differences between `p = 0.45` (`1.15 bits`) and `p = 10^-6` (`20 bits`). |

---

## 5. Pre-Registered Held-Out Generalization & Second-Evaluator Check

### 5.1 Held-Out Trajectories × Held-Out Models (`21–37B` Band)
The 25 development models spanned `2–14B` and `59–128B` total parameters, intentionally leaving a **size gap at `21–37B`**. Fifteen open instruct models inside that narrow `21–37B` band (where parameter count explains almost none of the ranking) plus 960 trajectories on unseen tasks were locked in pre-registration commit `8392775` and evaluated **once**:

| Measure / Frozen Program | Dev Trajs × Dev Models (`N` / `R`) | Held-Out Trajs × Dev Models (`N` / `R`) | **Held-Out Trajs × Held-Out Models (`N` 9 / `R` 15)** | Paired Bootstrap $\Delta\rho$ vs Plain PPL (`N` [95% CI]) | Paired Bootstrap $\Delta\rho$ vs Plain PPL (`R` [95% CI]) |
| --- | ---: | ---: | ---: | ---: | ---: |
| **`obsgain-easy` (`1152f4c8`, default)** | $+0.920$ / $+0.890$ | $+0.876$ / $+0.854$ | **$+0.733$ / $+0.788$** | **$+1.61$** $[+0.67, +1.98]$ | **$+1.28$** $[+0.57, +1.79]$ |
| `obsgain-nothought` (`466edc35`) | $+0.938$ / $+0.903$ | $+0.923$ / $+0.869$ | $+0.700$ / $+0.695$ | $+1.56$ $[+0.68, +1.95]$ | $+1.19$ $[+0.43, +1.78]$ |
| `obsgain-taskgain` (`b7f43f6c`) | $+0.966$ / $+0.839$ | $+0.934$ / $+0.797$ | **$+0.833$** / $+0.683$ | $+1.68$ $[+0.95, +1.98]$ | $+1.18$ $[+0.40, +1.77]$ |
| All command tokens (unfiltered) | $+0.867$ / $+0.674$ | $+0.871$ / $+0.678$ | $+0.767$ / $+0.561$ | $+1.61$ $[+0.88, +1.95]$ | $+1.05$ $[+0.29, +1.66]$ |
| Plain full-trajectory perplexity | $-0.289$ / $-0.292$ | $-0.289$ / $-0.288$ | **$-0.883$ / $-0.495$** | — | — |

### 5.2 Evaluator Independence: `Inkling 2 Mini`-Only Searches (`Q8` & `Q9`)
In the dual-evaluator runs above, agents had access to both `Flint` and `Inkling 2 Mini` (~26B open-weight MoE, not on the TB2.1 leaderboard) and dropped `Inkling` because at a raw `0.5-bit` cutoff `Flint`'s picks scored slightly higher on `R` (`+0.890` vs `+0.861`; byte Jaccard `0.21`).

To verify the principle was not an artifact of `Flint`, Chai ran three fresh two-agent searches (`bdac9297` with `Carbon`; `a4860126` and `9d54743b` with `GPT-6.2 Astra` after a Carbon API outage) restricted **exclusively to `Inkling 2 Mini`** (`task.star --arg ev=inkling`):
- All three Inkling-only searches converged on the **exact same structural rule** and matched or beat the Flint searches on the held-out `21–37B` models:
  - `fd002450` (`Carbon`): Dev $+0.920 / +0.889$, Held-out models **$+0.800 / +0.763$**
  - `672050d5` (`GPT-6.2 Astra`): Dev $+0.940 / +0.865$, Held-out models **$+0.800 / +0.740$**
  - `04efc617` (`GPT-6.2 Astra`): Dev $+0.955 / +0.886$, Held-out models **$+0.850 / +0.795$**
- Although `fd002450` picks `6.6×` more raw bytes than `1152f4c8` (`1.98%` vs `0.30%`, byte Jaccard `0.065`), its learned contrastive token weights place **43% of total weight** on command substrings seen in earlier terminal output (vs `Flint`'s **49%**) and **90% of weight** on turns $\ge 1$. For instance, on `dpkg -s data-processor-toolkit | grep Status`, `Flint` picks `|` alone while `Inkling` picks `dp`, ` -`, `s`, and `|` with weights `3.32, 2.01, 0.57, 8.94` — concentrating 60% of weight on the exact same pipe token.

---

## 6. Toolkit Implementation Anatomy (`wenhaochai/AgenticPPL`)

The open-source package (`~/work/projects/repos/AgenticPPL`, 17 files, pure `numpy` + `transformers` + `vllm` for GPU scoring) solves a subtle cross-tokenizer engineering problem in ~300 lines of Python:

1. **Template-Invariant Span Mapping (`agenticppl/render.py`):**
   - Every evaluated model must be scored under **its own native chat template** (with `enable_thinking=False` if supported, an empty `reasoning_content: ""` fallback for templates like `K2-Horizon` that require one, `fix_mistral_regex=True` for `mistralai/*`, and `datetime.now()` monkey-patched to `2025-08-05` so `strftime_now` templates stay deterministic).
   - `render()` runs `tok.apply_chat_template()` **twice**: once with private-use Unicode placeholders `"\ue000{i}\ue001"` for each message body to isolate exact inter-message markup bytes, and once with real message contents. It splices the real contents into the placeholder frame and asserts **character-for-character equality** (`text == real`), raising immediately if a Jinja template mutates message content.
   - It also verifies `docs_with_special_tokens_in_content == 0` (catching tokenizers that silently turn literal strings like `<image>` inside terminal logs into special control tokens).
2. **Canonical-to-Model Byte Coordinate Projection (`agenticppl/measure.py`):**
   - Precomputed pick files (`picks/obsgain-easy.json`, `23,175` dev + `10,568` held-out byte ranges) store `[byte_start, byte_end)` offsets into `Flint`'s canonical rendering.
   - Because all valid chat renderings preserve the exact non-markup spans `(task, thought, action, observation)` in identical UTF-8 byte order, `range_rows()` maps each canonical byte range `(span_idx, relative_byte_offset)` onto the target model's rendered byte offsets and selects overlapping tokens via `np.searchsorted`.
3. **Range-Capped Aggregation (`capped_bits` vs `prob_mean`):**
   - In `v0.3.0`, `capped_bits(bits, rid, n)` caps **both** each covering token's bits at `CAP = 2.0` **and** each picked range's summed bits at `CAP = 2.0`:
     $$\text{AgenticPPL}_{\text{capped}} = \frac{1}{|R|} \sum_{r \in R} \min\!\left(2,\; \sum_{t \in \text{rows}(r)} \min(2, b_t)\right)$$
     *(Making the score invariant to how finely a model's BPE splits a multi-token filename inside range $r$.)*
   - `prob_mean` computes the byte-proportioned arithmetic mean probability:
     $$\text{AgenticPPL}_{\text{prob}} = \frac{1}{|R|} \sum_{r \in R} 2^{-\text{clip}\!\left(\left(\sum_{t \in \text{rows}(r)} b_t\right) \cdot \frac{\text{bytes}(r)}{\sum_{t \in \text{rows}(r)} \text{bytes}(t)},\; 0,\; 60\right)}$$
4. **Throughput & Determinism:** Scoring all 1,401 `dev` (`~9.3M` tok) or 960 `heldout` (`~6.2M` tok) trajectories takes **2–9 minutes on a single H100** (`22–110K tok/s` via vLLM prompt log-probs), matching stored reference passes within `1.4e-4` bf16 noise (`<= 1e-9` on CPU unit tests).

---

## 7. Where `AgenticPPL` Breaks Down: RL Post-Training Checkpoints

In Section *"Post-training raises the score but not AgenticPPL"* (`agentic-ppl.html#post-training`), Chai evaluates intermediate reinforcement-learning (RL) checkpoints across three model scales (**9B, 35B, and 122B**):

- Across RL training, `Terminal-Bench 2.1` resolution climbs by **+10 to +17 percentage points** on each model.
- Over those exact same checkpoints, **`AgenticPPL` stays flat or slightly worsens** (moves slightly toward higher bits).

**Why this happens and why it matters:**
- Teacher-forced perplexity on external teacher trajectories (`Claude Opus 4.6`, `GPT-5.4`, `GLM-5`, `DeepSeek-V3.2`) measures **pre-training / SFT representational capacity and off-policy action prior** — i.e., whether the base/instruct model extracts state from terminal observations and assigns non-negligible mass to the right command edits.
- On-policy RL sharpens the model's **own** multi-turn exploration, recovery, verification, and stopping policy (often increasing entropy collapse / KL divergence relative to external teachers' phrasing), lifting rollout solve rate without lowering cross-entropy on another model's trace.
- This directly motivates **SWE-PreTrain**: use byte-normalized tool-argument cross-entropy (`AgenticBPB`) where teacher-forced likelihood *is* the objective — **selecting architectures, tokenizers, loss schedules, and optimizers during pre-training from scratch** — and validate the resulting checkpoints end-to-end inside closed-loop `SWE-bench Verified` containers.
