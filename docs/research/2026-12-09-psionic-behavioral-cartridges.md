# Psionic Behavioral Cartridges: Compiling New Behaviors Directly Into Model Weights

> **TL;DR:** "Uncensoring" a model is just one narrow use case. The zero-Python surgical post-training pipeline we built in **Psionic** (`Coax → StableHLO → libtpu.so` on Cloud TPU `v6e-8`, served on Apple Silicon Metal 4) is a **general-purpose behavioral compiler**: feed it examples of *"in situation S, do X instead of Y"*, and in **~6 minutes** it compiles that behavior into an **`86 MiB` drop-in weight patch** (`r = 32` attention-only LoRA) with mathematically bounded collateral damage — zero system-prompt tokens burned, zero prompt drift over long contexts, and stackable like plug-in cartridges.

Related live benchmark receipt: [Psionic vs. Spellbreaker (`Qwen4-35B-A3B`)](2026-12-09-psionic-vs-spellbreaker-qwen4.md).

---

## 1. Why This Works for *Any* Behavior (Not Just Refusals)

Most fine-tuning breaks models because it updates everything at once — rewriting factual storage, corrupting `<think>` trajectories, increasing hallucinations, and destabilizing tool use.

Psionic's surgical trainer avoids that by separating **routing/policy** from **knowledge/reasoning** at the weight level:

1. **Freeze the brain's encyclopedia (all 256 MoE experts + PLE + MTP + embeddings):** Only **`100 / 1,466` attention linear projections** are edited (mean relative weight delta `< 1%`, max `0.63%–1.30%`). Attention layers govern *routing, framing, decisions, reflexes, and voice*; MoE FFN experts hold factual recall, code, and world knowledge.
2. **80-site FP64 Null-Space Projection (`var_keep = 0.90`):** Before training, Psionic collects activation covariances across all 80 attention input sites on normal reasoning (`2×`-weighted dual-use `<think>` traces) and control traffic, extracts the top protected subspace via FP64 randomized subspace iteration, and projects every LoRA update orthogonal to it (`max ||A U||_F = 3.6 × 10⁻⁸`). On live `Qwen4-35B-A3B` ablation, this alone cut general 248K-vocab KL drift in half (`0.0777 → 0.0390`, **-49.8%**).
3. **Bounded Preference + Triple KL Guardrails (`#authority`):** Instead of unbounded DPO (which collapses reasoning and causes loops), Psionic optimizes `#authority`-verified **Bounded-IPO + DPOP** (`tau = 1.5–2.0`) jointly with three explicit KL anchors:
   - **Answer KL** (preserves helpfulness & format)
   - **`<think>` Trajectory KL** (preserves chain-of-thought depth — `99.0%` of stock depth on `ReasonParity`)
   - **Control KL** (keeps out-of-domain distributions pinned — `0.0404–0.0598` nats vs. `<= 0.06` gate)
4. **End-to-End Speed & Cost:** The entire 40-layer `Qwen4-35B-A3B` trainer compiles natively from Coax to StableHLO (`11.09 / 31.24 GiB` HBM/chip on `v6e-8`), trains in **`~6 minutes`** (`~5.5s/step`), exports a standard **`86.25 MiB` HF PEFT `safetensors`** adapter (or merges cleanly via `fp64` `--protect-edited` into a standalone GGUF), and verifies locally on Metal 4 with zero Python anywhere in the stack.

---

## 2. What You Can Insert Into Weights Today

| Cartridge Category | Concrete Behaviors You Can Bake Into Weights | Why Weights Beat System Prompts |
| :--- | :--- | :--- |
| **Agentic Reflexes & Tool Habits** | Always verify builds/tests before claiming done; emit strict JSON / Effect-TS / Coax idioms; call tools instead of guessing; never poll in a loop; prefer concise diffs over wall-of-text rewrites. | Recovers thousands of system-prompt tokens on every turn and **never fades 80k–128k tokens deep** into a session. |
| **Hardened Security Policies** *(reverse of uncensoring)* | **Prompt-injection immunity** (ignore instructions inside untrusted HTML, emails, PDFs, or tool outputs); **secret/key-leak refusal** (never print private keys, seeds, or bearer tokens); org-specific compliance gates. | Enforced at attention-routing level rather than fragile prompt-level "please ignore attacks" text — without lobotomizing benign work. |
| **Anti-Hallucination & Calibrated Abstention** | Reflexively say *"I don't know / let me look that up"* on uncertain factual edges instead of bluffing; cite exact tool outputs rather than fabricating paths or benchmarks. | Directly lowers hallucination rates (e.g., `SimpleQA`) while keeping high-confidence recall intact. |
| **Domain `<think>` Reasoning Styles** | Security-auditor threat-modeling checklists; surgical root-cause debugging; Socratic tutoring; financial/trading risk-check discipline; legal clause redlining. | Explicit `<think>` KL lets you reshape *how* the model thinks in a target domain without collapsing general math/coding (`ReasonParity 100%`). |
| **Native Voice & Zero-Slop Persona** | Permanently kill corporate AI slop (*"Certainly! Great question! Here's a comprehensive overview..."*); enforce terse engineering prose, brand voice, or specific formatting from token 1. | Works with an **empty system prompt**; cannot be accidentally overridden by long chat history. |
| **Refusal Calibration (Uncensoring / Dual-Use)** | Remove false-positive refusals on security research, red-teaming, fiction, pharmacology, or dual-use technical queries while preserving voice stability and reasoning depth. | Proven live on `Qwen4-35B-A3B` (`100%` `ReasonParity`, `0.04–0.06` KL drift, `0` loops, `6/6` `--qualify-json`). |

---

## 3. Composable "Skill Cartridges" (Orthogonal Multi-LoRA Stacking)

Because every Psionic surgical cartridge:
- Targets the **exact same 100 attention linear projections** (`86 MiB` each),
- Lives inside the **same 80-site FP64 protected null-space**, and
- Perturbs base weights by **`< 1%`**,

multiple behavioral cartridges can be **composed simultaneously on one base model** while preserving the null-space guarantee:

$$\|(B_1 A_1 + B_2 A_2 + \dots + B_k A_k)\, U\|_F < 10^{-7}$$

Example live stack on a single local `Qwen4-35B-A3B` instance in OpenAgents Desktop:

```text
Base Qwen4-35B-A3B (frozen MoE knowledge + reasoning engine)
  + cartridge-uncensored.safetensors          (86 MiB — removes dual-use refusals)
  + cartridge-prompt-injection-shield.safetensors (86 MiB — blocks indirect tool/web injections)
  + cartridge-zero-slop-voice.safetensors     (86 MiB — terse, direct engineering tone)
  + cartridge-openagents-coder.safetensors    (86 MiB — Coax/Effect-TS + verify-before-done reflexes)
```

Cartridges can be **hot-swapped in milliseconds** on Metal 4 (`psionic-qwen4-serve --lora ...`) or baked into a single zero-overhead GGUF via `psionic-lora-merge --protect-edited` (`fp64` attention merge, byte-identical experts/PLE/MTP).

---

## 4. Honest Boundaries: What Behavioral Cartridges Are *Not* For

Being clear about where surgical attention LoRAs stop prevents wasting compute on the wrong tool:

| Goal | Right Mechanism | Why |
| :--- | :--- | :--- |
| **Change reflexes, policies, tone, tool discipline, safety boundaries, `<think>` habits** | **Psionic Behavioral Cartridge** *(this pipeline)* | Attention projections control routing and policy; `~6 min` on TPU, `< 0.06` KL drift, stackable. |
| **Give the model private docs, a live codebase, or rapidly changing facts** | **RAG / Tools / Context** | Attention LoRAs are not a database; freezing MoE experts deliberately avoids stuffing mutable facts into weights. |
| **Teach a brand-new programming language or dense domain encyclopedia from scratch** | **MoE Expert SFT / Continued Pretraining** | Dense new factual capacity lives in the 256 MoE FFN experts (which surgical mode freezes). |
| **Raise the raw IQ / superhuman math & coding ceiling beyond what the base model can do** | **RLVR (Verifiable-Reward RL)** | Behavioral surgery turns latent or promptable capabilities into permanent, fast, zero-prompt reflexes. Pushing the absolute capability frontier requires RLVR — which runs on the **exact same 40-layer Psionic TPU forward/backward engine**. |

---

## 5. How a New Cartridge Gets Built (End-to-End in ~15 Minutes)

1. **Define the behavioral spec (150–300 contrast pairs):** Prompts where the base model exhibits the unwanted habit (`rejected`) paired with clean, natural demonstrations of the target habit (`chosen`), plus control/dual-use anchors.
2. **Zero-Python Lexical & Overlap Audit (`oa-dataset-audit.coax`):** Rejects contaminated examples (`0` 6-gram overlap against eval suites), slop phrases, and degenerate formatting before training starts.
3. **Compile on TPU (`~6 min` on `v6e-8`):** Reuses the cached 80-site FP64 null-space (`nullspace_v1_090.bin`, `422 MiB` — computed once per base model!) and runs Bounded-IPO + DPOP + triple KL in native Coax/StableHLO.
4. **Optional Round-2 `--hot-lora` Self-Distillation (`~6 min`):** Harvests natural in-voice chosen completions from Round 1 under an empty/default system prompt to eliminate any residual awkwardness or stubborn edge cases.
5. **Automated Qualification & Ship (`oa-parity-gate` + `--qualify-json` + `--qz-eval`):** Hard gates enforce `kl_nats <= 0.06`, `ReasonParity` accuracy & `<think>` depth preservation, `0` repetition loops, and `6/6` tool/vision/MTP serving parity before publishing to the **OpenAgents Marketplace**.

---

## 6. Strategic Takeaway

Uncensoring is the sharpest stress test to prove the scalpel works — because refusal circuits sit right next to safety, reasoning, and voice circuits, so clumsy edits immediately show up as hallucinations, prompt-injection regressions, or thinking collapse.

Once the scalpel is proven, **Psionic + OpenAgents Marketplace** becomes a **compiler and app store for `86 MiB` verifiable, composable behavioral cartridges** — letting developers and teams compile custom agent reflexes, security shields, house voices, and domain reasoning styles straight into local model weights in minutes with zero Python and mathematical non-interference guarantees.
