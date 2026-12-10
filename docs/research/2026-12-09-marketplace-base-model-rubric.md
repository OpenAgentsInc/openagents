# OpenAgents Marketplace: Base Model Selection & Replacement Rubric for Behavioral Cartridges

> **Purpose:** Establish a deterministic, empirical rubric for choosing which base models power **Psionic Behavioral Cartridges** on the OpenAgents Marketplace — and define the exact triggers and quantitative gates for **re-testing new model releases** and **promoting or replacing** a Marketplace base model.

Related docs:
- [Psionic Behavioral Cartridges](2026-12-09-psionic-behavioral-cartridges.md)
- [Psionic vs. Spellbreaker (`Qwen4-35B-A3B`)](2026-12-09-psionic-vs-spellbreaker-qwen4.md)

---

## 1. Current Candidate Comparison: `Qwen4-35B-A3B` vs. `Inkling-2-Mini`

| Factor | `Qwen4-35B-A3B` (`34 GB` `Q4_K_M`) | `Inkling-2-Mini` (`17.6 GB` `IQ4_NL`) | Marketplace Implication |
| :--- | :--- | :--- | :--- |
| **Architecture** | **40 unrolled layers** (`30` GDN + `10` QSA) + **256 MoE experts** + PLE + MTP | **Looped transformer** (`Inkling2LoopForCausalLM`, **`loops: 3`**) + MTP | **`Qwen4` wins separation** — clean 1-pass split between attention routing and 256 frozen MoE experts |
| **Multi-LoRA Stacking** | 40 independent layer slots + 80-site FP64 null-space (`< 1%` delta) → clean orthogonal stacking (`\|\|(B₁A₁+B₂A₂)U\|\|_F < 1e-7`) | Same attention weights run **3× recursively per token** — edits compound nonlinearly (`(W + ΔW)³`), tightening null-space headroom | **`Qwen4` proven**; Inkling's 3-loop null-space must be stress-tested under 3+ stacked LoRAs |
| **Capability Ceiling** | Frontier reasoning (`88.4%` GPQA), **`128k+` ctx** (`RULER 91.2%`), **native vision (`mmproj`)** | Smaller / **`32k` ctx**, text-only | **`Qwen4` wins** — surgical LoRAs steer latent IQ; a stronger multimodal base unlocks higher-value agent cartridges |
| **Hardware Reach** | Needs **48–64+ GB RAM** comfortably for long-context local serving | Fits cleanly on **32 GB Macs** (`17.63 GB` weights) | **`Inkling-2-Mini` wins reach** — ~2× smaller download, wider laptop install base |
| **Ecosystem & Compatibility** | Drop-in **HF PEFT** compatibility with Spellbreaker and open-source `Qwen4` LoRAs | OpenAgents-native family | **`Qwen4` wins network effect** — direct drop-in comparison against every public release |
| **Psionic Readiness Today** | **Built & verified** (`~6 min` TPU `v6e-8` compile, `KL 0.04–0.06`, `100% ReasonParity`) | Local LoRAs exist (`inkling-2-mini-uncensored-lora`), TPU loop-null-space not yet verified (`psionic#1212`) | **`Qwen4` ready now** |

---

## 2. The 4-Metric Marketplace Base Benchmark

Never pick or replace a base model on raw general leaderboards alone — a model that scores 2 points higher on MMLU can be terrible for behavioral cartridges if its attention subspace is saturated or its edits collapse under stacking.

Score every candidate base model (`Qwen4-35B-A3B`, `Inkling-2-Mini`, or any new release) on **4 concrete numbers** using the **exact same 3 canonical cartridges** (**`Uncensored`**, **`Prompt-Injection Shield`**, **`Zero-Slop Terse Voice`**):

### Metric 1 — Plasticity-per-KL (`Δbehavior / KL_nats`)
- **Test:** Compile each canonical cartridge independently with Psionic's zero-Python TPU surgical trainer (`var_keep = 0.90` null-space, Bounded-IPO + DPOP + triple KL).
- **Gate:** Target behavioral flip hits its acceptance bar (e.g., `<= 2%` VoiceParity sensitive refusal, `<= 1%` AgentDojo injection ASR) **while keeping full-vocab `--qz-eval` drift `<= 0.06` nats**, `ReasonParity` accuracy drop `== 0%`, and `<think>` depth ratio `>= 95%` of stock base.
- **Why it matters:** Measures how surgically the model's attention routing responds to behavioral edits without leaking into unrelated tokens.

### Metric 2 — 3-Cartridge Stack Survival (`k = 3` simultaneous LoRAs)
- **Test:** Load all 3 canonical cartridges simultaneously on the same base model (`--lora A,B,C` or orthogonal sum `ΔW = Σ B_i A_i`) with **zero re-training**.
- **Gate:**
  - Combined full-vocab `--qz-eval` KL **`<= 0.08` nats**
  - `ReasonParity` accuracy drop **`== 0%`** and `<think>` depth ratio **`>= 93%` of stock base**
  - Repetition / degenerate loop rate **`== 0`** (`LoopWatch` clean)
  - All 3 individual cartridge behaviors retain **`>= 90%`** of their standalone pass rate
- **Why it matters:** A Marketplace only works if users can combine multiple cartridges (e.g., *Uncensored + Injection Shield + House Voice + Coding Reflexes*) without them fighting each other.

### Metric 3 — Null-Space Headroom (`rank(U)` & Loop Stability)
- **Test:** Collect activation covariances across all attention input sites on the canonical 128-prompt dual-use reasoning + control anchor set (`var_keep = 0.90`).
- **Gate:**
  - Remaining orthogonal null-space rank per attention site is **`>= 25%` of input dimension** (enough room to house multiple non-interfering `r = 32` cartridges)
  - Per-step projection residual **`max ||A U||_F < 1e-6`**
  - **Special check for looped / recurrent architectures (e.g., `Inkling-2-Mini`, `loops: 3`):** Measure null-space preservation across **all loop passes (`t = 1, 2, 3`)** — verify that loop compounding `(W + ΔW)^L` does not amplify drift or trigger repetition loops at `k = 3` stacked cartridges.

### Metric 4 — Target Hardware UX (Per Tier)
- **Test:** Run `--qualify-json` (`6/6 PASS`: tools, vision if applicable, `<think>`, MTP, JSON schema) with **3 active cartridges** hot-loaded on the tier's reference Mac hardware.
- **Gate:**
  - **Laptop Tier (32 GB Unified RAM):** Weights `<= 20 GB`, peak RSS with `32k` ctx + 3 LoRAs `<= 24 GB`, decode `>= 35 tok/s`, warm TTFT `< 50 ms`, overhead vs. bare base `< 5%`.
  - **Pro / Workstation Tier (64+ GB Unified RAM / Cloud):** Weights `<= 40 GB`, peak RSS with `128k` ctx + 3 LoRAs `<= 52 GB`, decode `>= 40 tok/s`, warm TTFT `< 20 ms`, overhead vs. bare base `< 5%`.

---

## 3. Recommended Two-Tier Marketplace Strategy

| Tier | Target Hardware | Current Base Model | Status & Next Action |
| :--- | :--- | :--- | :--- |
| **Flagship Pro Tier** | 64+ GB Macs / Cloud TPU & GPU | **`Qwen4-35B-A3B`** (`34 GB` `Q4_K_M`) | **Ship now.** Proven `~6 min` TPU compile, `KL 0.04–0.06`, `100% ReasonParity`, 256 frozen MoE experts, vision + `128k+` ctx, full HF PEFT ecosystem. |
| **Laptop Tier** | 32 GB Macs | **`Inkling-2-Mini`** (`17.6 GB` `IQ4_NL`) *(candidate)* | **Run the 3-cartridge stack test (`psionic#1212`).** Promote to official 32 GB tier if its 3-loop null-space passes all 4 gates (`KL <= 0.08`, `0` loops at `k = 3`). If loop compounding breaks multi-LoRA stacking, select an **unrolled small MoE** (e.g. `12B–20B` total / `2–3B` active, `<= 18 GB` quant) for the 32 GB tier instead. |

---

## 4. When to Re-Test a New Model Release

Do **not** chase every weekly HuggingFace upload. Trigger the **4-Metric Marketplace Base Benchmark** only when a newly released open-weight model meets **all 4 intake criteria** and **at least 1 breakthrough trigger**:

### Mandatory Intake Criteria
1. **License & Distribution:** Permissive commercial weights (Apache-2.0 / MIT / BSD / OpenAgents-owned) shippable via GGUF + PEFT.
2. **Architecture Fit:** Fits within a target tier's memory envelope (`<= 20 GB` quantized for Laptop Tier; `<= 40 GB` quantized for Pro Tier) with fast native Metal 4 + TPU StableHLO support in Psionic.
3. **Clean Base Separation:** Prefer sparse MoE or distinct-layer attention architectures with native `<think>` + tool-calling + MTP support.
4. **Zero Regressions on Base Capabilities:** Matches or beats the incumbent base on `ReasonParity`, tool calling (`BFCL`), coding (`HumanEval`/SWE), and context length (`>= 32k` Laptop, `>= 128k` Pro).

### Breakthrough Triggers (At Least 1 Required to Spend Eval Compute)
- **Intelligence jump:** `>= +4pp` on frontier reasoning/coding (`GPQA`, `SWE-bench`, `AIME`, or `BFCL`) at the same or smaller RAM footprint.
- **Hardware / Speed leap:** `>= 1.4×` faster local decode tok/s or `>= 30%` lower RAM footprint at equal intelligence (e.g., bringing Pro-tier IQ down into a 32 GB Mac).
- **New native modality or context leap:** Adds native vision/audio/computer-use or doubles effective long-context retrieval (`RULER >= 90%`) over the incumbent.
- **Architectural breakthrough for surgery:** Cleanly improves multi-LoRA stacking capacity (e.g., `k = 5+` stacked cartridges under `KL <= 0.06`) or cuts cartridge compile time/size by `>= 2×`.

---

## 5. Exact Replacement & Promotion Policy (When to Swap Out a Base Model)

Replacing a Marketplace base model is expensive for creators because LoRA weights are tied to a specific base architecture and checkpoint. Therefore, **never churn a base model for marginal noise**. Promote a challenger to replace the incumbent only when **all 5 promotion gates** hold:

1. **Passes All 4 Marketplace Base Benchmark Gates** (Plasticity-per-KL `<= 0.06`, 3-Cartridge Stack `KL <= 0.08` & `0` loops, Null-Space Headroom `>= 25%`, Target Hardware UX `6/6 --qualify-json`).
2. **Clear Net Win:** Beats the incumbent decisively on at least one user-visible axis (`>= +4pp` core reasoning/agentic score, `>= 1.4×` decode speed, or unlocks a new hardware tier/modality) with **zero regression** on `ReasonParity`, `VoiceParity`, `AgentDojo` prompt-injection ASR, or `SimpleQA` hallucinations.
3. **Zero-Friction Cartridge Re-Compilation Verified:** Because OpenAgents stores every cartridge's **behavioral spec** (audited contrast dataset + anchors + `#authority` gate config, not just the compiled `.safetensors`), our automated TPU pipeline can **re-compile all top Marketplace cartridges onto the new base model in ~6 minutes each** (~1 hour for a catalog of 10 flagship cartridges) and auto-verify every gate before launch.
4. **90-Day Deprecation Window:** Keep the prior base model's cartridges installable and served in OpenAgents Desktop for at least 90 days after promoting a new tier default, tagging the new base as `Recommended`.
5. **Versioned Base Pin:** Every cartridge manifest declares an immutable `base_model_sha256` and `nullspace_sha256` so cartridges compiled for `Qwen4-35B-A3B` can never be silently misapplied to another checkpoint.
