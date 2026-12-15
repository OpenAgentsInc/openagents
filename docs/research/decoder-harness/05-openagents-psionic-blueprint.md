# 05 — OpenAgents & Psionic Integration Blueprint

OpenAgents already owns the exact three ingredients that make *Your Decoder is a Harness* uniquely actionable for our stack—**in pure Coax + Metal/CUDA with zero Python runtime dependency**:

1. **First-party hybrid Gated DeltaNet + Attention runtime (`Olmicro 275M–2.7B`, Psionic Book Part XXIX Ch 275–284):** Already bit-exact (`0.000000e+00`) across CPU, Apple M5 Max Metal, and NVIDIA RTX 4080 CUDA, with **`8.38 MiB` O(1) FP32 GDN recurrent state** on `Olmicro-275M` and **already-shipped bit-exact GDN state snapshot (`0.934 ms`) and rollback (`0.643 ms`)** (`Ch 284`)!
2. **First-party local serving of the exact same model families:** `Inkling-2-Mini` (`26.4B` looped MoE) and `Qwen4-35B-A3B` (`128K` hybrid GDN + QSA + MoE + PLE + MTP) served via Psionic, plus surgical **Psionic Behavioral Cartridges** (`docs/research/2026-12-09-psionic-behavioral-cartridges.md`) that train attention-only LoRAs (`86 MiB`) on Cloud TPU `v6e-8` in `~6 minutes` with 80-site FP64 null-space projection and `<think>` trajectory KL anchors.
3. **First-party outer-loop coding-agent harness (`oaHarnessCore` / `FireLoopMonitor`):** Documented in [`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](../2026-12-01-small-model-harness-control-and-coding-agent-architecture.md), where post-mortem `7c15601e` proved how small local reasoning models spiral into 245-request loops when only outer-turn guards exist.

---

## 1. Clean Responsibility Boundary: Psionic Decoder vs. `oaHarnessCore`

Combining our existing three-layer coding-agent architecture with *Your Decoder is a Harness* gives a crisp four-layer control plane with **zero duplicated responsibility**:

```mermaid
flowchart TB
    subgraph L0["Layer 0: Inside Psionic Coax Decode Loop (Per-Token / Zero Extra Forward Passes)"]
        T1["Tier 1: Logit Shaping\nFence-aware indent cap, malformed tag mask,\nlog-space Min-P, entropy temp, smooth close bias"]
        T2["Tier 2: Streaming Cycle & Stagnation\n64-bit Karp-Rabin hash + stagnation 24-gram\n(8-gram novelty <= 0.38)"]
        T3["Tier 3: Transactional Rollback & Telemetry\nPinned-CPU GDN snapshot/restore (Ch 284),\ndecaying negative bias (-2.0 / 64 steps),\nGDN effective rank + 32/128 drift ratio + Inkling residual delta"]
        T1 --> T2 --> T3
    end

    subgraph L1["Layer 1: Deterministic Turn Control Plane (oaHarnessCore)"]
        FG["Immutable goal pinning, KV-prefix masking,\nFireLoopMonitor, tool schema gate, Git/TCC guards,\n2-error recovery note in native tool response"]
    end

    subgraph L2["Layer 2: Local Olmicro Sidecars (275M-1.4B)"]
        SC["Off-prompt RLM scouts, semantic scope-creep supervisor,\nFaithCheck receipt critic, local->frontier escalation"]
    end

    subgraph L3["Layer 3: Behavioral Cartridges (Weight-Level Reflexes)"]
        BC["Optional attention-only Psionic LoRA cartridge\n(e.g. loop-breaking / tool-discipline cartridge,\nnull-space projected, hot-swappable)"]
    end

    L3 -.->|"Frozen or hot-swapped weights"| L0
    L0 -->|"Clean, converged turns + internal telemetry JSON"| L1
    L1 -->|"Semantic drift / compaction / escalation"| L2
    L2 -->|"Grounded working set / tail cue"| L1
```

---

## 2. Direct Mapping to OpenAgents Models & Psionic Primitives

| Paper Technique | OpenAgents Target | Existing OpenAgents Asset | What to Build / Adapt |
| :--- | :--- | :--- | :--- |
| **Tier 1: Fence-aware indentation mask + log-space Min-P + smooth close bias** | All Psionic local models (`Olmicro`, `Inkling`, `Qwen4`) | Psionic Coax sampler (`#authority` policy hooks) | Implement log-space Min-P kernel, per-lane markdown code-fence tracker (` ``` `), unfenced space-run mask (`24–32` spaces), and state-gated `</think>` / `<|content_text|>` bias. **Do NOT use short-window repetition penalties** (paper showed `6×` length blowup + hides loops from rewind detectors; audit `#14226` defaults!). |
| **Tier 2: 64-bit Karp-Rabin rolling hash + stagnation-gated 24-gram (`8-gram novelty <= 0.38`)** | All Psionic local models | `FireLoopMonitor` currently operates at turn/tool level | Add `O(1)` 64-bit rolling hash + non-overlapping 8-gram novelty gate *inside* the Coax decode loop so `<think>` spirals die in `< 100` tokens instead of burning 32K tokens. |
| **Tier 2: Repeated-error recovery note (`>= 2` failed tool calls)** | `Qwen4-35B-A3B`, `Inkling-2-Mini` in OpenAgents Agent | `oaHarnessCore` tool execution middleware (`packages/agent/`) | After 2 consecutive failed shell/python/test tool calls, append a terse 1-sentence diagnostic recovery note *inside* the native tool result—and **never hard-mask the tool-call token** at tool limits (emit a native limit notice instead, avoiding the `>10`-point cliff). |
| **Tier 3: Pinned-CPU transactional GDN state rollback + decaying negative bias (`-2.0 → 0` over `64` steps)** | `Olmicro 275M–2.7B`, `Qwen4-35B-A3B` | **Psionic `Ch 284` already proved bit-exact `0.934 ms` snapshot & `0.643 ms` rollback on RTX 4080 (`8.38 MiB` on Olmicro-275M)!** | Generalize `Ch 284` snapshot/restore into a per-lane pinned-CPU checkpoint stack (progress-gated + high-entropy branch points) paired with suffix erasure, decaying `-2.0` continuation bias, and 1-line failure summary. |
| **Internal Anatomy Telemetry (Zero Extra Syncs)** | `Olmicro` (GDN), `Qwen4` (GDN), `Inkling-2-Mini` (Looped MoE) | Psionic forward pass already computes `S`, looped residuals, and raw logits | Pack into existing single device-to-host step packet: (1) **GDN min/mean effective rank** + **`32/128-step` state oscillation ratio**; (2) **Inkling cross-pass residual delta** (`< 1.0`) + **margin EMA** + **raw close-tag probability & peak age**. Expose via SSE/stats metadata so `oaHarnessCore` and `Olmicro` Layer-2 supervisors can escalate early! |
| **Budget-Starvation Doubling / Selective Branching** | `Inkling-2-Mini` high-effort local coding & math | Local daemon / `psionic-inkling-serve` | When `Inkling` hits its thinking cap with `max(p_close) < 5%`, automatically offer a single `2×`-budget retry (or selective 3-to-5-way consensus in `/boost` mode)—leveraging the verified `+35.1` pt separation (`80.6%` natural close vs `45.5%` cutoff). |
| **Optional `0.75×` Loop-Breaking LoRA vs. Behavioral Cartridges** | `Olmicro 2.7B`, `Qwen4-35B-A3B`, `Inkling-2-Mini` | **Psionic Behavioral Cartridges** (6-min TPU `v6e-8` trainer, 80-site FP64 null-space projection, `<think>` KL anchor) | Instead of ad-hoc merged LoRAs, train a dedicated **Loop-Breaking & Convergence Behavioral Cartridge** from real `opencode.db` spiral transcripts (`evals/session-history/`), keeping general KL `<= 0.04` nats and hot-swapping cleanly per mode. |
| **Accuracy-First Thinking-Trace Quantization (`accuracy_quant.py`)** | Psionic low-bit (`< 2.5 bpw`) reasoning model builds | Psionic quantization pipeline | Adopt `focused_contest_token_weights()` (`exp(-margin) * max(0, p2 - p_tail) / (p2 + p_tail)` on self-generated thinking traces) and protect `attn_k/v/o` + `ssm_out` bottlenecks whenever quantizing reasoning models below 3 bits per weight. |

---

## 3. Recommended Implementation Sequence for OpenAgents

### Phase 1 — Zero-Risk Telemetry & Tier-1/Tier-2 Foundation (1–2 Days)
1. **Passive zero-sync telemetry packet in Psionic decode:** Emit `(entropy, margin_12, p_close, close_peak_age, gdn_eff_rank, gdn_osc_32_128, loop_residual_delta)` in the existing single per-step host readback, gated by a bit-exactness test (`0` token diffs across passive runs).
2. **Tier 1 deterministic logit shaping:** Add fence-aware unfenced indentation cap (`32` spaces) and log-space Min-P in Coax (`#authority`-tested against float64 reference).
3. **Outer-harness immediate wins (`packages/agent/`):**
   - Implement the **two-consecutive-error recovery note** inside native tool results (mirroring Qwen4's `+7.1` pt gain on error-affected tasks).
   - Audit tool-limit enforcement to guarantee **native limit notices** rather than hard-masking tool-call tokens (`>10`-pt regression avoidance).
   - Audit sampler repetition penalties (`#14226`) so short-window penalties are disabled whenever Tier 2 loop detection is active (`6×` inflation avoidance).

### Phase 2 — Transactional GDN Rollback (`Olmicro` & `Qwen4`) (3–5 Days)
1. Wire Psionic `Ch 284` GDN snapshot/restore into a **per-lane pinned-CPU checkpoint stack** triggered at progress intervals and high-entropy branch forks (zero extra VRAM).
2. Connect Tier 2's **64-bit Karp-Rabin hash + stagnation-gated 24-gram (`8-gram novelty <= 0.38`) + GDN oscillation ratio** to trigger transactional rollback + **decaying `-2.0 → 0` (64-step) negative logit bias** + 1-line failure summary.
3. Verify bit-exact rollback parity on both Apple Silicon Metal and NVIDIA CUDA, plus zero cross-lane interference under continuous batching.

### Phase 3 — Fast Single-Pass Convergence & Selective `/boost` Consensus (1 Week)
1. Add **Inkling single-pass convergence controller** (per-request `margin_12` EMA + cross-pass residual delta `< 1.0` + entropy slope) to reclaim `~1.4–1.5×` local wall-clock speedup while lifting finish rate from `~75%` to `>99%`.
2. Add **strided sparse polling** (every `64–96` tokens) for already-well-calibrated large models (`Qwen4-35B-A3B`) so CUDA graphs / Metal command buffers stay unbroken.
3. Wire **budget-starvation doubling** (`max(p_close) < 5%` → `2×` thinking budget retry) and optional selective consensus into OpenAgents `/boost` local inference profiles.

### Phase 4 — Offline Policy Evolution & Behavioral Cartridge Fusion (Ongoing)
1. Build a sealed dev/holdout transcript & coding benchmark split from `evals/` + `opencode.db` and run **AST-sandboxed per-lane policy search** (using the symmetric log-ratio objective `100 * ln((stock_err + 1)/(err + 1)) + 100 * ln(min(speedup, 8))` with exact paired McNemar verification on the sealed holdout).
2. Train a **Psionic Loop-Breaking Behavioral Cartridge** (`r = 32` attention-only, FP64 null-space projected) for small local executors (`Olmicro 2.7B`, `Qwen3.5-4B`) and benchmark frozen-decoder vs. decoder+cartridge paired on the same sealed holdout.
