# 01 — Three-Tier In-Decoder Harness Architecture

The core design decision in *Your Decoder is a Harness* is splitting decode-time control into **three pure-Python tiers** shared verbatim between NVIDIA CUDA and Apple Silicon MLX. Every tier operates strictly on **general token, cache, and tensor signals**—never benchmark-specific regexes, prompt heuristics, or keyword lists—and adds **zero extra forward passes** during single-pass decoding.

---

## Why Outer-Loop Harnesses Cannot Replicate This

| Dimension | Outer-Loop Agent Harness | In-Decoder Harness |
| :--- | :--- | :--- |
| **Observation granularity** | Turn boundaries (post-generation text) | Every decode step (or strided every `N` steps under async vLLM) |
| **Signals visible** | Final text, tool call strings, token count | Live logit vector, entropy, top-1/top-2 margin, raw `</think>` probability, hesitation mass, KV cache, GDN recurrent state `S`, looped cross-pass residual delta, MoE routers |
| **Loop recovery** | Wait until `max_tokens` or timeout; discard trace and restart from turn 0 | Detect cycle/stagnation mid-flight; transactionally roll back KV + recurrent state to pre-loop checkpoint; apply decaying negative logit bias + one-line failure summary; continue in place |
| **Tool execution** | Full HTTP round-trip + full prompt re-tokenization / prefix re-match | Intercept native tool-call token boundary inside decoder; execute restricted Python subprocess; splice tool output directly into live KV cache |
| **Compute overhead** | Multiple wasted turns / 10K–80K burned tokens | `-1.21%` to `+0.22%` warm B200 controller overhead (overlapped with CUDA graph replay) |

---

## Single-Step Execution Pipeline

```mermaid
flowchart TD
    A["Forward Pass (Frozen Weights, 1 Pass / Token)"] --> B["Single GPU-to-Host Telemetry Packet\n(0 Extra Syncs: Logit Scalars + Internal State Scalars)"]
    B --> C["Tier 1: Live Logit Shaping (Fused GPU Pass)\n1. Deterministic masks (control tags, unfenced indent cap)\n2. Log-space Min-P floor (0.053 ms on B200)\n3. Ambiguity-gated temperature scaling\n4. Smooth thinking-close logit bias"]
    C --> D["Sample Next Token"]
    D --> E["Tier 2: Streaming Detection & Tool Interception\n1. 64-bit Karp-Rabin rolling hash (O(1) verbatim cycles)\n2. Stagnation-gated 24-gram detector (8-gram novelty <= 0.38)\n3. Native Python tool-call boundary interception + sandbox\n4. Repeated-error recovery note after 2 consecutive failures"]
    E -->|"Normal step"| F["Tier 3: Checkpoint & Per-Lane State Machine\nProgress-gated + high-entropy pinned-CPU snapshots\nUpdate per-lane hysteresis, fence state, EMA margins"]
    E -->|"Loop / Spiral detected"| G["Tier 3: Transactional Rollback\nRestore KV len + 49.1 MiB FP32 GDN state + conv + mask\nApply decaying negative bias (-2.0 -> 0 over 64 steps)\nInject 1-line failure summary"]
    E -->|"Tool output ready"| H["Splice Python stdout/stderr + recovery note\ninto live KV cache and resume"]
    F --> A
    G --> A
    H --> A
```

---

## Tier 1: Live Logit Vector Shaping

Tier 1 mutates the live logit vector **before sampling** inside a single fused GPU pass:

1. **Deterministic structural token masks:**
   - **Malformed control-tag blocking:** Prevents broken or prematurely nested reasoning/tool control tokens.
   - **Fence-aware unfenced indentation cap (`24–32` spaces on Qwen3.5):** Caps runaway whitespace indentation in `<think>` prose while automatically disabling the cap inside fenced code blocks (` ``` `), preserving arbitrarily nested Python.
   - **Measured impact:** Eliminates **all 36 indentation overflows (up to 384 spaces)** observed across 80K GPQA Diamond and math traces with **zero code regressions**.
2. **Log-space Minimum-Probability (`Min-P`) filtering:**
   - Filters low-probability tail tokens directly in log-space (`log_p >= log(p_max) + log(min_p)`) without materializing a full softmax distribution.
   - **Measured latency:** **`0.053 ms`** on NVIDIA B200 versus **`0.113 ms`** for standard softmax Min-P (`2.13×` faster), verified **exact across 8.39M logit entries**.
3. **Ambiguity-gated temperature scaling:**
   - Dynamically adjusts sampling temperature based on live token entropy / top-1 to top-2 margin (inspired by EDT, Zhang et al., 2024, `arXiv:2403.14541`)—staying sharp on deterministic arithmetic/syntax steps and exploratory only on genuinely ambiguous branch points.
4. **Smooth thinking-close logit bias:**
   - Applies a smooth, state-conditioned positive bias to the thinking-close token (`</think>` / `<|content_text|>`) once internal convergence signals indicate reasoning has settled, nudging the model to emit its final answer without abruptly truncating high-novelty exploration.

---

## Tier 2: Streaming Loop Detection, Native Tool Execution & Error Recovery

Tier 2 watches the emitted token stream in `O(1)` amortized CPU time per step:

1. **Exact verbatim cycle detector (`O(1)` per step):**
   - Uses a **64-bit Karp–Rabin rolling hash** (1987) over token windows to catch exact periodic loops immediately without regex scans or quadratic suffix comparisons.
2. **Stagnation-gated 24-gram detector:**
   - Catches paraphrased or softly oscillating loops by pairing 24-gram recurrence with an **8-gram novelty gate (`<= 0.38` across non-overlapping spans)**.
   - **Why the novelty gate matters:** Pure n-gram repetition detectors falsely fire on valid multi-step algebra or repetitive structured derivations. Gating on 8-gram novelty achieves **`0.0%` false alarms on Hard Reasoning** and **`1.6%` on GPQA Diamond**.
3. **In-decoder native Python tool interception:**
   - For models with native tool schemas (`Qwen4-35B-A3B`), Tier 2 intercepts the native tool-call close boundary directly inside the decoding loop, executes Python in a **restricted subprocess sandbox**, and splices the serialized result back into the **live KV cache** without tearing down the decode lane.
4. **Repeated-error recovery note:**
   - When **two consecutive Python tool calls fail**, Tier 2 appends a **one-sentence recovery note** directly to the spliced tool output (prompting the model to diagnose the failing assumption rather than re-running the same broken snippet).
   - **Measured impact on Qwen4-35B-A3B:** Lifts the 56 affected development items by **`+7.1` points (`45/56 → 49/56`)**, and combined with a calm follow-up verification pass drives the **`86.8%` peak-accuracy result** (`+5.0` pts, `p = 0.0091`) at `1.19×` GPU time—with **no multi-branch voting**.

---

## Tier 3: Transactional State Rollback & Per-Lane State Machines

### Why KV Truncation Alone Fails on Hybrid Recurrent Models

In a pure Transformer, rewinding to token position `t` only requires decrementing `kv_len = t`. In a **hybrid Gated DeltaNet + Attention** architecture (`Qwen3.5-0.8B`, `Qwen3.5-4B`, `Qwen4-35B-A3B`, or OpenAgents' `Olmicro`), linear-attention layers maintain **fixed-size recurrent memory matrices `S`** and **causal 1D convolution buffers** that are mutated in place on every step. Truncating KV length without restoring `S` and the conv buffer corrupts all subsequent tokens—the model keeps "remembering" the deleted loop inside its recurrent state.

### Exact Pinned-CPU Snapshot Budget (`49.1 MiB` on `Qwen3.5-4B`)

Inspecting `runtime_cuda/turbo4/engine.py` lines 351–352 in the cloned `lookatmyquant` repo confirms the exact byte budget cited by the paper for `Qwen3.5-4B` (24 Gated DeltaNet layers, 32 value heads, `128 × 128` FP32 state, 3-step causal conv kernel):

| Tensor / State Component | Shape & Dtype (`Qwen3.5-4B`) | Exact Size |
| :--- | :--- | ---: |
| Gated DeltaNet recurrent state `S` | `24 layers × 32 heads × 128 × 128 × FP32 (4 B)` | `50,331,648 B` (**`48.00 MiB`**) |
| Causal 1D convolution buffers (`in_proj_qkv` width `8192`) | `24 layers × 8,192 × 3 × BF16 (2 B)` | `1,179,648 B` (**`1.125 MiB`**) |
| **Total recurrent snapshot** | *(plus compact seen-token mask & boundary logits)* | **`49.125 MiB` (`49.1 MiB`)** |

*(Note: `Turbo4CUDAEngine` allocates `conv_all` at `(24, 12288, 3)` = `1.69 MiB` when storing fused `qkv+z` or `(24, 8192, 3)` = `1.125 MiB` for `qkv` alone.)*

### Transactional Rollback Protocol

1. **Checkpoint placement:** Tier 3 snapshots `(S, conv_buf, seen_token_mask, boundary_logits, kv_len)` into **pinned CPU RAM** at:
   - Progress-gated intervals, and
   - High-entropy branch points.
   - Because snapshots live in pinned host memory and restore into pre-allocated static device buffers via `copy_()`, this incurs **zero extra VRAM** and **zero CUDA graph recaptures**.
2. **Spiral recovery (rewind + bias + summary):** When Tier 2 triggers a spiral:
   - Roll back KV length and copy the pre-loop pinned snapshot back onto device (**bit-exact state rollback** on both CUDA and Apple Silicon MLX).
   - Erase the looping suffix from the token stream.
   - Apply a **decaying negative logit bias** (`-2.0` linearly decaying to `0.0` over `64` steps) against the failed continuation tokens, plus inject a **one-line failure summary**.
   - **Measured impact:** Cuts repeated rewinds at the exact same checkpoint by **`4.3×` (`49.3% → 11.5%`)**.

### Per-Lane Compiled AST State Machines & Batch Scheduling

To support continuous batching (`24` to `48` concurrent lanes on B200) and automated policy evolution without cross-request contamination:

- Each evolved pure-Python policy AST is **compiled once** and instantiated as a fresh, isolated **per-request state machine** per active batch lane.
- Each lane tracks its own hysteresis windows, code-fence open/close lifetimes, EMA confidence margins, close-peak ages, and checkpoint stack with **zero cross-lane interference**.
- **CUDA graph overlap:** CPU harness logic runs overlapped with the next CUDA graph replay, keeping warm B200 overhead between **`-1.21%` and `+0.22%`** versus stock decoding.
- **Native async vLLM strided polling (Qwen4 fast tier):** Removing per-token sampling-hook overhead and polling policy state sparsely every **`96` tokens** (up to `128`-step stride) under native asynchronous vLLM scheduling avoids breaking CUDA graphs and enables `1.54×–1.63×` real wall-clock speedups on `Qwen4-35B-A3B`.

### Selective Multi-Sample Branching (Higher-Compute Peak Tier)

When a user explicitly trades latency for maximum accuracy (e.g., `Inkling-2-Mini` five-way consensus):
- Tier 3 starts with a smaller sample cohort (`3` initial samples) and only spawns extra follow-up samples (`+2`, up to `5` total, averaging **`2.17` samples per task**) when the initial samples disagree or stall below a `5%` thinking-close probability threshold—giving those deferred follow-up samples **2× the thinking token budget** (up to `8,192` tokens).

---

## Documented Local CLI & Python API (From the Paper)

The paper documents the following `lamq` interface (note: **not yet committed to `ShinMegamiBoson/lookatmyquant` `main` as of `aa7247b` / `v0.8.4`**—see [04-lookatmyquant-repo-tour.md](04-lookatmyquant-repo-tour.md)):

```sh
# Automatic profile selection on Apple Silicon (MLX) or NVIDIA CUDA (--device cuda)
lamq generate shinmegamiboson/Qwen3.5-4B-LookAtMyQuant-Turbo4-3.6GB \
    --thinking --automaton-profile auto --max-tokens 8192 \
    -p "Trace the exact stdout of this Python function step by step..." --stats

# Explicit adaptive-sampling profile override
lamq generate shinmegamiboson/Qwen3.5-4B-LookAtMyQuant-Turbo4-3.6GB \
    --thinking --automaton-profile qwen35_4b_v5_adaptive --max-tokens 8192 \
    -p "Solve the following competition math problem..." --stats
```

```python
from runtime_mlx.runtime import Runtime

rt = Runtime.load("shinmegamiboson/Qwen3.5-4B-LookAtMyQuant-Turbo4-3.6GB")
res = rt.generate(
    "Trace the exact stdout of this Python function step by step...",
    thinking=True,
    automaton_profile="auto",
    max_tokens=8192,
)
print(res.text)
print(res.stats["automaton"])
```

The paper reports the test suite backing this package as **1,077 decoder unit tests**, **248 policy-evolution harness tests**, **99 `EpistemicEvolution v0.13.0` tests**, and **46 release integration tests** (zero failures).
