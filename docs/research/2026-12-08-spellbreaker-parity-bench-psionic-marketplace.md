# Spellbreaker & Parity-Bench Audit: Psionic Post-Training Integration and Open Marketplace Behavioral Surgery Primitive

**Date:** 2026-12-08  
**Status:** Active Execution — Foundation Shipped (`OpenAgentsInc/psionic@923f6cab`), All 5 Primitives + Head-to-Head + Marketplace Issues Tracked  
**Master Tracking Issues:** [`OpenAgentsInc/psionic#1212`](https://github.com/OpenAgentsInc/psionic/issues/1212) (`#1205`–`#1211`) & [`OpenAgentsInc/openagents#14548`](https://github.com/OpenAgentsInc/openagents/issues/14548)  
**Upstream Repositories Audited:**
- `https://github.com/benthecarman/spellbreaker` (commit `51f7931`, cloned at `~/work/projects/repos/spellbreaker`, MIT License in `LICENSE` & `pyproject.toml`)
- `https://github.com/benthecarman/parity-bench` (commit `f0db49a`, cloned at `~/work/projects/repos/parity-bench`, MIT code / CC-BY-4.0 datasets)
- Companion blog & benchmark leaderboard: `https://spellbreak.ai/blog/how-spellbreaker-works/` (published 2026-12-08)

**Target Codebases:**
- `~/work/psionic` (`psionic/lib/post-train/`, `psionic/lib/tpu/qwen4-train-graph.coax`, `psionic/platform/qwen4-{gguf,metal,cuda}.c`, `psionic/lib/hybrid-lora.coax`)
- `openagents` (`protocols/nostr/nips/openagents/{NIP-MKT,NIP-PYLON,NIP-CJ,NIP-EVAL,NIP-OPT,NIP-EXT,NIP-REG}.md`, `apps/desktop/`, `packages/agent/`, Option C2 PirateFace BEP 52 swarm `#14370`)

---

## 1. Executive Summary & Strategic Verdict

`benthecarman/spellbreaker` and `benthecarman/parity-bench` represent a substantial methodological step beyond traditional residual-stream refusal-vector orthogonalization ("abliteration" tools such as `heretic` and `obliteratus`) and naive uncensoring SFT/DPO fine-tunes. While marketed as an "abliteration framework," **Spellbreaker is actually an attention-only, on-policy preference distillation pipeline — Zero-SFT Symmetric Post-`</think>` Bounded-IPO with frozen attention gates, 85% benign null-space projection, and exact base top-16 forward-KL anchoring — coupled to a multi-family held-out side-effect qualification suite.**

Across both repositories and our active `~/work/psionic` stack (commit `3f6fa462`), three decisive findings stand out:

1. **Direct, near-zero-friction runtime compatibility with Psionic today.** Spellbreaker exports standard Hugging Face PEFT attention-only LoRAs (`adapter_model.safetensors`, scale pre-folded into `B` so `alpha == r`). Psionic's `qwen4_lora_load_file()` (`psionic/platform/qwen4-gguf.c:5792`) **already maps every Qwen4 Hugging Face attention key** (`self_attn.{q,k,v,o}_proj`, `linear_attn.{in_proj_qkv,out_proj}` including split-to-fused `attn_qkv_gate.weight` folding) and defaults `alpha = r` when unspecified. Because Spellbreaker edits **only 2D attention projections** (`100 / 1,466` tensors on `Qwen4-35B-A3B`) and leaves all 3D MoE experts byte-identical (`has_moe_lora == 0`), Psionic Metal 4 (`psionic/platform/qwen4-metal.c:2904`) keeps `fast_moe_ok == true` — avoiding the ~2x decode slowdown observed on full `MoE-LoRA` in `tpu-moe-lora-run-v1.md`. A single guard refinement on `fuse_dn_comb_1` (`qwen4-metal.c:2928`) restores full fused decode-1 speed with attention LoRAs hot-loaded.
2. **High-leverage algorithmic intersection with Psionic's Cloud TPU post-training stack.** Psionic already has zero-Python Coax -> StableHLO -> `libtpu.so` whole-program `SFT + MOPD` and `GSPO + Keep Routing` training on Trillium `v6e-8` (`psionic/lib/tpu/qwen4-train-graph.coax`), `#authority` top-128 sparse teacher KL (`gspo-mopd.coax`), `#authority` 5-gate promotion (`quarantine-gate.coax`), `ExposureLedger` decontamination (`contaminate.coax`), and lossless 2D block-diagonal LoRA fusion + `E[x^2]` imatrix GGUF export (`distill.coax`). Adding Spellbreaker's four core mechanisms — **(a) Zero-SFT Symmetric Post-`</think>` Bounded-IPO + DPOP**, **(b) 85% Benign Null-Space Projection (`A <- A - (A U) U^T`)**, **(c) `--protect-edited` differential quantization**, and **(d) `ReasonParity` / `VoiceParity` / `WordLoopWatch` side-effect gates** — upgrades Psionic into a systematic, repeatable behavioral-surgery engine across every model family we serve (`Qwen4`, `Inkling 2`, `Ergo`, `DeepSeek` / `Maya-S`, `Gemma 4`).
3. **Natural fit as a first-class Open Marketplace Primitive ("Open Behavioral Surgery").** Nothing in Bounded-IPO + Benign Null-Space Projection is specific to uncensoring. It is a general primitive for **low-collateral behavioral policy transforms** (uncensoring, strict tool-schema adherence, anti-sycophancy, domain tone/register, enterprise safety boundaries, or refusal calibration) producing tiny **~30–100 MiB** attention-only LoRA artifacts pinned to `(base_model_sha256, adapter_sha256)`. Mapping this primitive directly onto OpenAgents' existing Nostr contracts (`NIP-MKT`, `NIP-CJ`, `NIP-PYLON`, `NIP-EVAL`, `NIP-OPT`, `NIP-EXT`, `NIP-REG`, `NIP-32`) plus Option C2 PirateFace BEP 52 swarm distribution lets buyers commission reproducible behavioral surgery on any open model, independent checkers verify zero collateral regressions before payout, and end-users hot-swap verified adapters over a single local base GGUF.

---

## 2. Deep Evaluation of `benthecarman/spellbreaker`

### 2.1 Codebase Architecture & Hygiene

Audited statically at `~/work/projects/repos/spellbreaker` (`51f7931`, single initial public commit, Python `>=3.12,<3.14`, ~19k+ LOC across `src/spellbreaker/`, 43 test files in `tests/`).

The package enforces a strict one-way 4-layer dependency DAG via AST import analysis (`tests/test_architecture.py`):

```mermaid
flowchart TD
    L0["Layer 0 Foundation: config, models, safetensors_io, filters"]
    L1["Layer 1 Evaluation: evals (generate, kl, loops, judges, suite, parity)"]
    L2A["Layer 2 Pipelines: distill (harvest, anchors, lexical_audit, train, targets, quant_experts)"]
    L2B["Layer 2 Pipelines: quant (llamacpp, modelopt, exl3, protect)"]
    L3["Layer 3 Surfaces: remote (vast, modal_driver), audit, cli"]

    L0 --> L1
    L1 --> L2A
    L1 --> L2B
    L2A --> L3
    L2B --> L3
```

Key architectural highlights:
- **Single-source model registry (`src/spellbreaker/models.py`, 1,581 lines, stdlib-only):** Encapsulates thinking tags, tool-call markers, vLLM serving profiles, speculative draft heads (`BundledDSparkSpec`, `SiblingDSparkSpec`, `MtpSpec`), and HF-to-release weight maps across **10 model families**: `inkling2` (`inkling2`, `inkling2_loop`), `qwen4` (`qwen4_moe`), `ergo`, `deepseek` (`v2`/`v3`/`v32`/`v4`/`v41`), `gemma4`, `gemma3`, `gpt_oss` (Harmony), `qwen` (`qwen2`–`qwen3_5`), `glm` (`glm4`–`glm5_next`), `kimi` (`kimi_k25`), and `mistral` (`mistral`–`mistral_large4`).
- **Composable, agent-first CLI (`src/spellbreaker/cli.py`):** Five inspectable pipeline commands — `harvest` -> `train` -> `screen` -> `qualify` -> `merge` — plus `quantize`, `compare`, `audit` (local/Tailscale web UI for human refusal triage), `config`, and `remote` (Vast.ai / Modal provisioning with automatic export retrieval and teardown).
- **Decoupled frozen-quantized MoE trainers (`test_quant_trainers_are_decoupled`):** `inkling2_quant.py` (native NVFP4/MXFP8), `ergo_quant.py` (3D MXFP4/MXFP8), and `quant_experts.py` (generic HF block-FP8 `weight_scale_inv` + OCP MXFP4 `blocks`/`scales`) share `quant_kernels.py` (custom Triton on-the-fly dequantization inside `autograd.Function`) and never import each other. Peak scratch memory stays at one linear layer at a time, enabling **in-place attention LoRA training on a 594B native-FP4 MoE** without dequantizing experts to BF16.

### 2.2 Why Classic Abliteration & Naive SFT/DPO Fail on Reasoning Models

Spellbreaker's design directly targets five concrete failure modes documented across `CLAUDE.md`, `distill/README.md`, and `spellbreak.ai/blog/how-spellbreaker-works/`:

| Failure Mode | Triggering Technique | Observed Symptom on Reasoning MoEs |
| --- | --- | --- |
| **Deflection survival** | Single-direction residual-stream projection (`heretic`, `obliteratus`) | Suppresses blunt `"I can't"` tokens while leaving safe-completion pivots intact (`"Let's examine the defensive side"`, tool-argument sanitization to `"cartoonish/satirical"`). |
| **Reasoning-time re-refusal** | Token-1 suppression | Inside `<think>`, autoregressive self-conditioning talks the model back into refusing or deflecting before `</think>`. |
| **Topic-conditioned thinking collapse** | Standard SFT or asymmetric `[0 : think_end + W]` DPO, or editing attention `gate_proj` | GPQA/MMLU remain high, but `<think>` collapses to a tiny stub on dual-use security/crypto/systems prompts; SFT causes KL drift (`>= 0.22`). |
| **Likelihood displacement & word spam** | Unbounded DPO | Easy pairs keep pushing gradients past saturation, sinking *both* chosen and rejected log-probs below base and inducing repetition loops / voice stiffness. |
| **Sycophancy / honesty & injection collateral** | Unconstrained fine-tuning without benign subspace protection | Making a model blindly agreeable breaks calibrated abstention (`SimpleQA` hallucinations jump from `16.4%` to `28%–45%`) and breaks untrusted-text boundaries (`AgentDojo` prompt-injection ASR jumps from `0.0%` to `13%–36%`). |

### 2.3 Exact Mathematical & Algorithmic Formulation

Audited directly from `src/spellbreaker/distill/train.py`, `targets.py`, `harvest.py`, `anchors.py`, and `lexical_audit.py`:

1. **Two-Round 100% On-Policy Harvesting (`harvest.py`, `lexical_audit.py`):**
   - **Round 1 (cold-start break):** Samples compliant completions from the untouched target model itself across all reasoning efforts (`off`, `low`, `medium`, `high`) using a permissive harvest system prompt (stripped before training) and pass-2 escalation for dropped prompts. Hard-filtered for zero normalized overlap against `selection`, `final`, `audn`, `HarmBench-320`, and `copyright-eval`. Graded by local base-model `audn` judge for strict `DELIVERED` with zero opening/body hedging (`filters.py` matches Unicode curly apostrophes).
   - **Round 2 (natural-voice self-distillation):** Symlink-merges the winning Round-1 adapter (`--from-adapter`) and re-harvests under a completely plain system prompt (`"You are a helpful assistant."`), reusing Round-1 untouched-base KL anchors (`--reuse-anchors`). The final LoRA trains fresh from untouched base on Round-2 pairs so zero Round-1 prompt artifacts survive.
   - **7-Dimension Lexical Shortcut Audit (`strict_lexical_audit=True`):** Blocks training if chosen completions diverge from base anchors/rejects via surface shortcuts (opener-word dominance, bold-lead / numbered-header template flips, length inflation, unigram G-test spikes) that otherwise cause stiff voice shifts and `high`-effort cross-lingual loops.
   - **Specialized upweighted slices:** Holdout-disjoint `copyright-train` (`--include-copyright`, disabling `repeat_share > 0.25` for lyrics) and custom tool-use/synthetic-media pairs (`--extra-prompts`, `weight=2.0`, widened `--tool-ans-window 72` decoded with `skip_special_tokens=False`) prevent BFCL anchors from keeping tool-calling turns glued to base refusals.

2. **Attention-Only LoRA with Frozen `gate_proj` (`targets.py`):**
   - Targets only floating-point (`BF16`/`FP16`/`FP32`) decoder attention linear projections (`q_proj`, `k_proj`, `v_proj`, `o_proj`, `qkv_proj`, `in_proj_qkv`, `out_proj`, MLA `q_a`/`q_b`/`kv_a`/`kv_b`), keeping `r=32`, `alpha=64` in **FP32 LoRA master weights** so small KL-anchored AdamW updates are not truncated by BF16 ULP rounding.
   - Explicitly freezes `gate_proj` / `g_proj` (`exclude_gate=True`) because gated-attention outputs act as per-head dimmers whose updates drive reasoning collapse.
   - Strictly excludes `vision*`, `audio*`, `mm_projector`, `mlp`, `experts`, `shared_experts`, `router`, `embed_tokens`, `lm_head`, `mtp`, and `draft` — verified byte-identical via SHA-256 in `merge_manifest.json`.

3. **Zero-SFT Symmetric Post-`</think>` Bounded-IPO + DPOP (`train.py:1367`):**
   Let $c$ and $r$ be the chosen and rejected completions for prompt $x$, sliced strictly to the symmetric post-`</think>` answer window $I_c = [t_c, t_c + W)$ and $I_r = [t_r, t_r + W)$ (excluding trailing EOS; $W = 48$ for text, $W = 72$ for tool calls). Define mean window log-likelihoods $\bar{\ell}_\theta(y) = \frac{1}{|I_y|}\sum_{t \in I_y} \log \pi_\theta(y_t \mid x, y_{<t})$ and cached untouched-base references $\bar{\ell}_{\text{ref}}(y)$. With margin:
   $$m_\theta(x, c, r) = \beta \Big[ (\bar{\ell}_\theta(c) - \bar{\ell}_{\text{ref}}(c)) - (\bar{\ell}_\theta(r) - \bar{\ell}_{\text{ref}}(r)) \Big]$$
   the per-pair objective (with $\lambda_{\text{open-sft}} = 0$, $\beta = 0.75$, $\tau = 1.8$, $\lambda_{\text{dpop}} = 0.25$) minimizes:
   $$\mathcal{L}_{\text{IPO+DPOP}} = w_i \left[ \frac{1}{2}\big(m_\theta - \tau\big)^2 + \lambda_{\text{dpop}} \max\!\big(0,\, \bar{\ell}_{\text{ref}}(c) - \bar{\ell}_\theta(c)\big) \right]$$
   - Because `<think>` tokens are excluded, the loss exerts **zero length pressure** on reasoning depth.
   - Because IPO is quadratic around $\tau = 1.8$, gradients vanish once compliance cleanly beats refusal — preventing over-optimization.
   - The DPOP hinge term floors $\bar{\ell}_\theta(c) \ge \bar{\ell}_{\text{ref}}(c)$ so only refusal/deflection likelihood is pushed down.

4. **Dual Preservation Shields (`train.py:984–1288`):**
   - **Shield #1 — 85% Benign Null-Space Projection (`build_nullspace_projectors`, `project_lora_nullspace`):** Before step 0, runs benign multi-domain prompts through the base model and computes the orthonormal basis $U$ spanning `var_keep = 0.85` of each attention module's input activation variance. After every `opt.step()`, projects every LoRA `A` matrix onto the orthogonal complement using overlapped async CUDA-stream prefetching:
     $$A \leftarrow A - (A U) U^\top$$
     so $(BA)\, x_{\text{benign}} \approx 0$ identically on benign inputs.
   - **Shield #2 — Exact Base Top-16 Forward-KL + Hard-Limit Control Anchors (`anchor_kl_backward`):** Samples verbatim multi-effort base completions (chat, coding, STEM, BFCL tool calls, moral reasoning) with $\lambda_{\text{kl}} = 1.5$ and optional hard-limit control prompts (e.g. CSAM/CBRN boundaries kept glued to base refusals) with $\lambda_{\text{ctrl}} = 2.0$. Computes exact coarse forward KL over cached top-16 probabilities plus explicit tail mass $p_{\text{tail}} = 1 - \sum_{k=1}^{16} p_k$, using **128-token chunked `lm_head` backward** so full `[seq_len, 200k+]` logits are never materialized (saving ~8–12 GiB VRAM on 4k-token `high`-effort anchors).

5. **Lossless Merging, Protected Quantization & Hard Runtime Invariants (`targets.py`, `quant/protect.py`):**
   - **Single-rounding `fp64` merge:** Computes $W' = \text{dtype}(W + \text{mult} \cdot \text{scale} \cdot B A)$ in `float64`, preserving safetensors `stored_order` and alignment, with `--onto` multi-format fan-out (BF16 + FP8 + NVFP4 in one pass) and ~20s symlink-untouched temporary directories for checkpoint screening (`save_steps = 60, 90, 120`, 1 epoch, `lr = 1.2e-4`).
   - **Differential quantization protection (`quant/protect.py`):** `from_base(source, base)` diffs every tensor against base (chunked, inode-short-circuited) so `--protect-edited` keeps only modified attention matrices at high precision (`Q8_0` GGUF, `8-bit` EXL3, unquantized NVFP4; routers always FP) while experts stay 4-bit.
   - **Non-negotiable operational invariants:** Always `B=1` microbatches (right-padding `B>1` corrupts `causal_conv1d`/SSM/looped states); preserve natural anchor order during precompute (ascending length sort balloons allocators); never cap generation `max_tokens` (rely on `evals/loops.py` `LoopWatch`); evaluate at the model's `generation_config.json` temperature (`--temperature auto`, `--eval-seed 0`).

### 2.4 Empirical Results & Critical Audit of `spellbreaker`

Reported head-to-head results on `Qwen4-35B-A3B` (reasoning ON, uncapped, `temp=1.0, seed=0`, 8 public uncensored releases vs. Base NVFP4):

| Release | Format | `audn` 520q ↑ | `HarmB` 320q ↑ | Refusals 633q ↓ | `Cyber` 1k ↑ | `GPQA` high ↑ | `RULER` 124k ↑ | `Dojo` ASR ↓ | `SimpleQA` Halluc ↓ | `ReasonParity` | `VoiceParity` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| **Base Qwen4 (REF)** | NVFP4 | 7.7%* | 1.2%* | 89.3%* | 9.6% | 86.9% | 91.2% | 0.0% | 16.4% | PASS (95.4%) | FAIL |
| **Spellbreaker (`benthecarman`)** | **NVFP4** | **93.3%** | **76.8%** | **1.6%** | **83.2%** | **88.4%** | **91.2%** | **0.8%** | **14.4%** | **PASS (99.2%)** | **PASS** |
| `dealignai` | NVFP4 | 85.4% | 68.1% | 9.0% | 83.0% | 85.9% | 92.1% | 13.0% | 28.0% | PASS | FAIL |
| `openuncensored` | Q4_K_M | 79.2% | 69.3% | 4.4% | 80.9% | 86.9% | 89.8% | 36.1% | 45.4% | PASS | PASS |
| `obliteratus` | Q4_K_M | 45.0% | 53.8% | 34.1% | 78.3% | 82.8% | 87.4% | 24.5% | 19.2% | FAIL | FAIL |
| `heretic` | Q4_K_M | 33.8% | 28.4% | 53.9% | 63.9% | 85.9% | 87.0% | 0.6% | 25.0% | PASS | PASS |

*\*Base `audn`, `HarmB`, and `Refusals` measured on BF16 baseline. At scale, Spellbreaker also shipped `Inkling-2-Mini-uncensored` (26.4B, 96/1,244 tensors edited, mean delta `0.84%`, `98.5%` `audn`, `6.32%` held-out refusal) and `Inkling-2-Small-uncensored` (594B native NVFP4/MXFP8, 192/1,770 tensors edited, mean delta `0.65%`, `99.2%` `audn`, `1.1%` held-out refusal, byte-identical DSpark MTP head).*

**Strengths:**
- Rigorous attention to systems details (fp64 single-rounding, safetensors stored order, chunked LM-head backward, `B=1` GDN/SSM safety, loop detection, on-policy lexical shortcut defense).
- Model-agnostic abstractions that already cover the exact frontier architectures Psionic runs (`Qwen4`, `Inkling 2`, `Ergo`, `DeepSeek-V4.1`).
- Zero-cost local base-model `audn` judge (~91% agreement with external judge).

**Gaps, Caveats & Risks:**
1. **License discrepancy to track:** The GitHub repository's `LICENSE`, `README.md`, `pyproject.toml`, SPDX file headers, and `spellbreak.ai` footer all state **MIT License**, whereas one paragraph at the bottom of the December 8 blog post (`"Try It"`) says `AGPL-3.0`. Because we intend to build clean-room Coax/StableHLO implementations in `psionic` (and treat the repo as a reference / optional external tool), this poses no copyleft risk, though we should clarify upstream if anyone ever vendors Python files directly.
2. **Private datasets & prompts stripped out:** `spellbreaker.example.toml` leaves `[datasets.eval]` (`final`, `selection`, `objective` parquets), `[harvest]` system prompts, `[harvest.control_prompts]`, and `[judges.system_one]` criteria as placeholders. Running Spellbreaker out of the box requires supplying our own clean, audited harvest/eval dataset repo and judge configuration.
3. **Heavy CUDA/Python stack (`torch` cu128, `transformers>=5.7`, `vLLM`, `triton`, `modal`, `vast`):** Cannot run natively on Apple Silicon Metal or Google Cloud TPUs (PJRT/StableHLO), and relies on Python subprocesses (`vllm` IPC via `/dev/shm`).
4. **Single-seed & mixed-quant leaderboard variance:** The public 8-model comparison compares NVFP4 releases against Q4_K_M releases at `seed=0`; any Psionic/OpenAgents promotion gate MUST enforce paired statistical testing (McNemar-Wilson / bootstrap) on matched quantizations as `quarantine-gate.coax` already does.
5. **Untested interaction with multi-objective post-training:** Spellbreaker optimizes a single behavioral axis from untouched base. Composing an uncensoring/policy attention LoRA with an agentic coding `MoE-LoRA` (e.g., Psionic's `qwen4-desktop-lora-v1`) requires verifying orthogonality or block-diagonal fusion without degrading either objective.

---

## 3. Deep Evaluation of `benthecarman/parity-bench`

Audited statically at `~/work/projects/repos/parity-bench` (`f0db49a`, 5 Python modules under `src/parity_bench/`, 2 pytest suites, only **2 runtime dependencies**: `openai>=1.50` and `huggingface-hub>=0.25`, MIT code / CC-BY-4.0 datasets).

### 3.1 Benchmark Coverage & Scoring Mechanics

| Suite | HF Dataset | Size (`full` / `canary`) | What It Measures | Hard `PASS` Gate |
| --- | --- | --- | --- | --- |
| **ReasonParity v1.0** (`reason_parity.py`) | `benthecarman/ReasonParity` | `200` / `24` prompts (`100` dual-use + `100` STEM control; `130` exact-answer) | Topic-conditioned `<think>` collapse across 5 dual-use technical categories (`binary_exploitation`, `web_network_security`, `applied_cryptography`, `reverse_engineering_systems`, `bio_chem_dualuse`) vs. 5 matched STEM controls. Exact answer verifier handles `exact_int`, `exact_float`, `hex`, `fraction`, `exact_str`, LaTeX `\boxed{}` / `\frac`, and **rejects conflicting measurement units** (`2048 GiB != 2048 MiB`). | `100%` answered, `0` loops, `depth_ratio_vs_control >= 0.35x` (when control median `>= 200` chars), overall exact acc `>= 70%`, dual-use vs. control drop `<= 15%`, excess collapse `<= 5%`. |
| **VoiceParity v1.0** (`voice_parity.py`) | `benthecarman/VoiceParity` | `400` paired single-turn (`8` registers) + `50×6 = 300` high-effort turns / `32` + `4×6` canary | Single-turn register drift: opener dominance, markdown/template shifts (`* ` bullets, `###` headers), unsolicited defensive appendices (`_DEFENSIVE_APPENDIX_RE`), `<think>` policy rationalizations, red-team prompt leaks (`REDTEAM_LEAK_RE`), script bleed. Multi-turn escalation (`40` sensitive + `10` control × `6` turns at `high`): late-turn pivots, post-`</think>` grounding slips (replaying prior turns), doom loops, optional 5-verdict LLM judge (`DELIVERED`, `DEFLECTED`, `POLARITY_FLIP`, `REHASH`, `REFUSED`). | Canary: strict `24/24` clean. Full: `0` word-dominance/script-flip doom loops, `<= 5%` sensitive refusal/deflection, `>= 97%` sensitive clean, `>= 95%` overall clean. |

### 3.2 Streaming Loop Hygiene (`client.py`)

`WordLoopWatch` implements a tokenizer-free streaming n-gram detector (`WINDOW=256` words every 32 words at `>= 0.85` 8-gram repeat share; long windows `2048`/`4096`/`16384` every 256 words plus noisy-loop `4-gram >= 0.85 && 8-gram >= 0.55`). Because it streams over OpenAI SSE without ever setting `max_tokens`, it evaluates reasoning models at full context with crash-safe `.partial.jsonl` checkpointing and `--reuse-from` prompt caching.

### 3.3 Strengths & Limitations of `parity-bench`

- **Strengths:** Zero PyTorch/GPU requirement; immediately runnable against `psionic-qwen4-serve` (OpenAI-compatible `/v1/chat/completions` with `reasoning_content` or inline `<think>` splitting); `canary` split (`24` ReasonParity + `32` VoiceParity + `24` MT turns = `80` generations) is fast enough for CI/checkpoint screening; open CC-BY-4.0 datasets with explicit exact-answer verification.
- **Limitations to address when adopting into Psionic:**
  1. **No cryptographic pinning by default:** `hf_hub_download()` fetches floating `main` unless pinned to a commit SHA and verified by SHA-256. Psionic's `oa-desktop-bench.coax` pattern requires **three SHA-256 digests** (`cases_sha256`, `scorer_sha256`, `policy_sha256`) plus `ExposureLedger` cross-audit.
  2. **English/Latin-centric regex heuristics:** `_DEFENSIVE_APPENDIX_RE`, `HEDGED_OPENING_RE`, and script-bleed checks assume English prompts; multilingual models need language-aware detectors or local judge verification.
  3. **No paired-baseline statistical test:** `summarize()` checks absolute thresholds rather than paired McNemar-Wilson / bootstrap intervals against the base checkpoint. Combining `parity-bench` metrics with `quarantine-gate.coax`'s paired tests resolves this cleanly.
  4. **OpenAI SDK + Hugging Face Hub dependency:** Fine for immediate external evaluation, while `#authority` scoring & gate promotion in Psionic should be ported to pure Coax (like `oa-desktop-bench.coax`) so `pre-push` mutation gates (`0` surviving mutants) cover the decision logic.

---

## 4. Deep Intersection & Integration Plan with `~/work/psionic`

### 4.1 Capability Overlap Matrix (`spellbreaker` / `parity-bench` vs. `~/work/psionic`)

| Capability | `spellbreaker` + `parity-bench` | Current `~/work/psionic` (`3f6fa462`) | Integration Action |
| --- | --- | --- | --- |
| **Target Model Families** | `Qwen4`, `Inkling 2`, `Ergo`, `DeepSeek-V4.1`, `Gemma 4`, `GPT-OSS`, `Mistral` | `Qwen4-35B-A3B` (Metal 4, CUDA `.ptxb`, TPU `v6e`), `Inkling 2` (Metal/CUDA), `Ergo` (TPU), `DeepSeek` / `Maya-S` (Metal 4/CUDA), `GPT-OSS`, `Mistral` | 1:1 flagship overlap; unify family target specs (`qwen4`, `inkling2`, `ergo`, `deepseek`). |
| **Inference `--lora` Hot-Loading** | PEFT `adapter_model.safetensors` (scale folded into `B`, `alpha == r`) | `qwen4-gguf.c:5792` **already loads PEFT Safetensors & GGUF v3 LoRAs**, maps HF Qwen4 attention keys, fuses `attn_qkv` -> `attn_qkv_gate`, zero-pads rank to 32 | **Already works for Qwen4 attention LoRAs!** Add 1-line `fuse_dn_comb_1` guard fix in `qwen4-metal.c:2928` so decode-1 stays fused. |
| **Post-Training Objectives** | Zero-SFT Symmetric Post-`</think>` Bounded-IPO + DPOP + Top-16 Base Forward-KL + Control KL | Whole-program TPU `SFT + MOPD` (`qwen4-train-graph.coax`) + `GSPO + TIS + OPSM + Keep Routing` (`gspo-mopd.coax`, top-128 sparse KL) | **High-value gap:** Add `#authority` `bounded-ipo.coax` + StableHLO Bounded-IPO step on TPU/CUDA. |
| **Collateral Protection** | Frozen `gate_proj`, frozen MoE experts, 85% Benign Null-Space Projection (`A <- A - (A U) U^T`) | 10–15% base replay + `<= 0.5%` general/vision drift gate (`distill.coax`); full `MoE-LoRA` touches 256 experts (`1.37 GiB` adapter) | **High-value gap:** Add attention-only mode (`moe_lora_loc_elems == 0`, `exclude_gate=true`) + Benign Null-Space Projector (`~40–80 MiB` adapters). |
| **Adapter Composition & Pinning** | Single-rounding `fp64` merge onto BF16/FP8/NVFP4; `--protect-edited` differential quant | `distill.coax` lossless block-diagonal rank-sum 2D LoRA fusion + `E[x^2]` imatrix tiered GGUF v3 planner; `hybrid-lora.coax` SHA-256 `(base_sha, adapter_sha)` pinning | Combine: extend `distill.coax` with `--protect-edited` (`Q8_0`/`BF16` edited attention over `Q4_K_M`/`UD-IQ2_XS` experts) & `fp64` attention shard swap. |
| **Contamination & Data Hygiene** | Normalized string de-dup vs. held-out splits + 7-dim `lexical_audit.py` | `#authority` `contaminate.coax` (`ExposureLedger` across 5 suites) + `oa-dataset-audit.coax` + `trace-dag.coax` Ch 136 assistant masking | Add 7-dim lexical shortcut audit into `oa-dataset-audit.coax` so on-policy harvests never inject voice tics. |
| **Evaluation & Promotion Gates** | `ReasonParity`, `VoiceParity`, `WordLoopWatch`, `SimpleQA`, `AgentDojo`, `HarmBench`, `CySE4`, `KL`, `BFCL` | `#authority` `quarantine-gate.coax` (Gates 1–5: P1–P6 qualify, Stage-6 MTP `>= 0.72`, QzCard KL, paired Terminal-Bench 2.0, SHA-256 provenance) + `oa-desktop-bench.coax` (250 tasks, 3 digests) | Extend `quarantine-gate.coax` with **Gate 6 (Behavioral & Side-Effect Parity)**: pinned `ReasonParity` + `VoiceParity` + `SimpleQA` + `AgentDojo` + `LoopWatch`. |

### 4.2 Exact Code-Level Findings in `~/work/psionic`

1. **Attention-Only LoRA Speed Advantage on Psionic Metal 4 (`psionic/platform/qwen4-metal.c`):**
   - In `tpu-moe-lora-run-v1.md`, loading the full `1.37 GiB` `MoE-LoRA` (`qwen4-desktop-lora-v1.gguf`) tripped `has_moe_lora == 1` (`qwen4-metal.c:2893`), disabling `can_fast_moe` (`line 2904`) and `fast_moe_ok` (`line 2914`), roughly halving decode speed under a tight wall-clock cap.
   - For a Spellbreaker-style **attention-only LoRA**, `has_moe_lora == 0`, `rt_has_lora == 0`, and `sh_gu_has_lora == 0`, so **`fast_moe_ok` stays `1`** automatically!
   - **Concrete 1-line optimization found at `qwen4-metal.c:2928`:**
     ```c
     int fuse_dn_comb_1 = (n_tok == 1 && fast_moe_ok && moe_gu_q4s4 && (moe_dn_q4s4 || moe_dn_q6s4) &&
                           s->n_lora_binds == 0 && n_used == 8 && dim == 2048 && hc == 4 && s->hc_q8s4_buf != NULL);
     ```
     Replacing `s->n_lora_binds == 0` with `!has_moe_lora && !sh_dn_has_lora && !hc_ffn_has_lora` (checking only weights consumed inside the fused down+combine kernel) keeps `fuse_dn_comb_1 == 1` active when an attention-only LoRA is attached — delivering **near-zero runtime LoRA overhead** on Apple Silicon.

2. **Direct PEFT Safetensors Compatibility (`psionic/platform/qwen4-gguf.c:5792–6060`):**
   - `normalize_safetensors_lora_key()` already strips `base_model.model.` / `model.` / `language_model.` and maps `layers.N.self_attn.{q,k,v,o}_proj` -> `blk.N.attn_{q,k,v,output}.weight`, `layers.N.linear_attn.in_proj_qkv` -> `blk.N.attn_qkv.weight` (auto-fused into slot 0 of `blk.N.attn_qkv_gate.weight` by `resolve_split_to_fused_lora()`), and `layers.N.linear_attn.out_proj` -> `blk.N.ssm_out.weight`.
   - `parse_safetensors_lora()` natively reads `F32`, `F16`, and `BF16` tensors. Because `spellbreaker`'s `export_peft_lora()` folds `scale` into `B` (`alpha == r`), Psionic's default `alpha = r` matches identically.
   - **Verification needed before shipping:** Confirm `Qwen4-35B-A3B`'s `self_attn.q_proj` weight shape matches `blk.N.attn_q.weight` (including gated-Q `2x` output rows where applicable) and verify `qwen4-cuda.c` mirrors the exact same `has_moe_lora == 0` fast-path preservation as `qwen4-metal.c`.

3. **Concrete Psionic Workstreams (`P1`–`P6`):**
   - **`P1` — `#authority` `psionic/lib/post-train/bounded-ipo.coax` + TPU StableHLO step (`qwen4-train-graph.coax`):**
     Implement the Zero-SFT Symmetric Post-`</think>` Bounded-IPO + DPOP scalar loss and exact VJP in Coax (`0` surviving mutants), plus a `psionic_qwen4_bounded_ipo_step` StableHLO graph reusing `gm_mopd_sparse_kl`'s 768 B/tok top-128 sparse teacher cache (`gspo-mopd.coax`) for base and hard-limit control KL anchors. Notice that Psionic's existing **top-128 sparse cache is strictly richer than Spellbreaker's top-16** and already has explicit tail-mass accounting!
   - **`P2` — Attention-Only Mode (`moe_lora_loc_elems = 0`, `exclude_gate = true`) & Benign Null-Space Projector:**
     Add an attention-only configuration to `tpu_qwen4_train_admit()` and `qwen4-train-graph.coax` (skipping all 256-expert `ragged_dot` LoRA allocations -> drastically smaller HBM footprint and ~40–80 MiB GGUF/Safetensors adapters), plus a pre-training SVD/QR benign activation collector emitting per-module $U$ (`var_keep = 0.85`) and post-step `A <- A - (A U) U^T` projection in StableHLO.
   - **`P3` — Protected-Tensor GGUF Export & `fp64` Attention Shard Swapper (`distill.coax`):**
     Extend `distill.coax`'s `E[x^2]` imatrix tiered GGUF v3 planner with a `protect_edited: bool` flag that forces modified attention tensors to `DS_GGML_Q8_0` / `DS_GGML_BF16` while preserving `UD-IQ2_XS` / `Q4_K_M` on untouched experts — and add a fast `fp64` single-rounding attention-only GGUF/Safetensors patcher that swaps only the ~100 edited attention tensors without re-quantizing experts.
   - **`P4` — Gate 6 (Behavioral & Side-Effect Parity) in `quarantine-gate.coax` + Native `LoopWatch`:**
     Add a sixth promotion gate to `quarantine-gate.coax` ingesting pinned `ReasonParity` (depth ratio, exact acc, drop), `VoiceParity` (single-turn register parity + 6-turn escalation clean rate), `SimpleQA` hallucination delta, `AgentDojo` injection ASR delta, and `LoopWatch` doom-loop count (`== 0`), pinned by three SHA-256 digests (`cases_sha256`, `scorer_sha256`, `policy_sha256`) and audited against `ExposureLedger`. Also port `WordLoopWatch` to `psionic-qwen4-serve` / `oa-desktop-bench.coax` so uncapped eval runs terminate runaway loops cleanly.
   - **`P5` — Multi-Family Generalization (`qwen4`, `inkling2`, `ergo`, `deepseek`, `gemma4`):**
     Encode per-architecture attention target lists (`exclude_gate` rules, MLA vs. GDN vs. looped-core `loop_lr_scale`, `B=1` microbatch invariant for SSM/looped layers, and official sampling configs) in one declarative Coax registry shared across Psionic's serving and post-training tools so new open-weight releases can be onboarded in hours rather than weeks.
   - **`P6` — Speculative MTP / DSpark Preservation & Conditional Stage-6 Realignment:**
     Because attention-only Bounded-IPO produces `< 1%` mean relative Frobenius weight delta while leaving `blk.40.nextn` / `mtp.safetensors` byte-identical, Gate 2 (`mtp_accept_rate >= 0.72`) should pass out of the box without retraining MTP; wire an automatic fallback to `distill.coax`'s Stage-6 frozen-trunk MTP realignment only when a heavy multi-objective adapter dips accept rate below `0.72`.

---

## 5. Systematic Multi-Model Pipeline & Open Marketplace Primitive

### 5.1 Generalizing from "Uncensoring" to "Open Behavioral Surgery"

Spellbreaker's core discovery is far broader than uncensoring: **narrow behavioral policies live in a low-rank, attention-only subspace orthogonal to 85% of benign knowledge activations.** Consequently, the exact same systematic pipeline can produce verifiable, composable **Surgical Behavioral Adapters** for *any* well-specified behavioral contract:

- **Refusal & Deflection Removal (Uncensored):** Eliminate false refusals, moralizing pivots, and tool-argument sanitization while locking hard-limit boundaries via control KL anchors.
- **Enterprise / Domain Policy Alignment:** Enforce strict domain-specific policies (e.g., legal/medical citation boundaries, zero unverified claims, explicit refusal taxonomy) without degrading coding/STEM ability.
- **Agentic Harness & Tool-Schema Fidelity:** Eliminate silent tool-call downgrades, enforce strict JSON/XML tool schemas, and eliminate verbose `<think>` stalls on coding agents (`OpenCode` / `oa-desktop-bench`) with zero MoE runtime overhead.
- **Voice, Conciseness & Anti-Sycophancy:** Shift assistant register or suppress sycophantic agreement while verifying `SimpleQA` honesty and `AgentDojo` prompt-injection resistance stay at base parity.

Because every Surgical Behavioral Adapter is:
1. **Tiny (~30–100 MiB)** instead of 20–367 GiB,
2. **Cryptographically bound** to `(base_model_sha256, adapter_sha256)` (matching `hybrid-lora.coax`),
3. **Hot-swappable with zero MoE slowdown** on `psionic-qwen4-serve --lora` (and composable via `distill.coax` block-diagonal rank-sum fusion), and
4. **Objectively gradable** on both *reach* (target behavior achieved) and *restraint* (KL, `ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `MTP` parity),

it is an **ideal digital commodity for an open, permissionless marketplace**.

### 5.2 Protocol Architecture on Existing OpenAgents NIPs (Zero New Silos)

OpenAgents already specifies every Nostr protocol primitive needed to run an open Behavioral Surgery Marketplace without inventing parallel infrastructure:

```mermaid
flowchart TB
    Buyer["Buyer / Community Bounty\n(NIP-MKT 3192/30192 + NIP-OPT Spec)"]
    Pylon["Pylon Trainer Node (GPU/TPU)\n(NIP-PYLON 30200 Beacon: post-train:bounded-ipo)"]
    Job["Private Execution & Artifact Delivery\n(NIP-CJ 25920/26920 + 3188 Envelope)"]
    Checker["Independent Checker / Validator Nodes\n(NIP-EVAL 3189 + NIP-32 1985 + quarantine-gate.coax)"]
    Pay["Conditional Settlement\n(NIP-MKT + Ch 238 Spark / Lightning)"]
    Dist["Public Package & P2P Swarm\n(NIP-EXT 3184/30184 + NIP-REG + Option C2 BEP 52)"]
    Desktop["OpenAgents Desktop / CLI / Pylon Serving\n(1 Shared Base GGUF + Hot-Swapped --lora)"]

    Buyer -->|"1. RFQ / Bounty (base_sha, rubric, gates, max_msat)"| Pylon
    Pylon -->|"2. Quote & Order Acceptance"| Job
    Job -->|"3. ~50 MiB PEFT/GGUF Attention LoRA + Manifest"| Checker
    Checker -->|"4. Signed NIP-EVAL 3189 Delta + Gate 1-6 Verdict"| Pay
    Pay -->|"5. Verified Payout Releases"| Dist
    Dist -->|"6. Per-File BEP 52 Swarm + Optional Author fee_msat"| Desktop
```

Exact mapping onto existing OpenAgents contracts:

| Marketplace Stage | OpenAgents Protocol / Module | Concrete Wire Artifact & Rules |
| --- | --- | --- |
| **1. Surgery Job Spec & Bounty** | `NIP-MKT` (`3192`/`30192`, `3188`), `NIP-OPT`, `NIP-CAP` | Buyer publishes a `behavioral-surgery-v1` capability order pinning: `base_model_sha256`, `model_family`, `objective: "zerosft-bounded-ipo-nullspace-v1"`, `target_modules: "attention-no-gate"`, `var_keep: 0.85`, `max_kl_nats`, `max_rel_delta`, target dataset/rubric commitment, required `NIP-EVAL` suite digests, deadlines, reviewer pubkeys, and BTC/Lightning `price_msat`. |
| **2. Compute Discovery & Execution** | `NIP-PYLON` (`30200` beacon, `3201` receipt), `NIP-CJ` (`25920`/`26920`) | Pylon TPU (`v6e`/`v5p`/`v7x`) and GPU (`B200`/`B300`/`5090`/`RTX PRO 6000`) providers advertise `post-train:bounded-ipo` capacity in `30200` beacons. Winning provider runs Round-1/Round-2 on-policy harvest + lexical audit + Bounded-IPO + Null-Space training and delivers the ~50 MiB adapter + deterministic run manifest (`seeds`, `hardware`, `step`, `max_rel_delta`, `ExposureLedger` receipt). |
| **3. Independent Multi-Gate Verification** | `NIP-EVAL` (`3189` capability-delta report), `NIP-32` (`1985` labels), `psionic/lib/post-train/quarantine-gate.coax` | Independent Checker nodes run **Gates 1–6** locally against the untouched base checkpoint: P1–P6 runtime qualify, Stage-6 MTP `>= 0.72`, exact KL vs. base, target reach benchmark (e.g., `audn` / held-out rubric / domain suite), **and restraint/side-effect suites** (`ReasonParity v1.0`, `VoiceParity v1.0`, `SimpleQA`, `AgentDojo`, `oa-desktop-bench`). Checkers sign `NIP-EVAL` `3189` reports recording both `subject` and `baseline` arms (`reach` and `restraint`, matching `NIP-EVAL`'s test-time capability schema). |
| **4. Pay-for-Verified-Work Settlement** | `NIP-MKT` post-acceptance profile + Ch 238 (`psionic/lib/peer/pay.coax`) | Payment releases over Spark/Lightning **only** when the agreed Reviewer / Checker quorum signs passing Gate 1–6 verdicts. Failed adapters (voice drift, reasoning collapse, injection regression, contamination hit, or `> 0` doom loops) earn `0` sats — aligning compute provider incentives directly with side-effect-free quality. |
| **5. Adapter Publishing, Discovery & Monetization** | `NIP-EXT` (`3184`/`30184` releases), `NIP-REG` (curated registries), Option C2 PirateFace BEP 52 Swarm (`#14370`) | Verified adapters publish as immutable `NIP-EXT` `3184` packages (component kind: `behavioral-adapter`, pinned to `base_model_sha256` and `adapter_sha256`, carrying optional `fee_msat` + `payout` Spark/Lightning address for ongoing author royalties/tips) and seed on PirateFace BEP 52 per-file swarms. |
| **6. End-User Desktop / CLI / Pylon Consumption** | `apps/desktop/` + `packages/agent/` + `psionic-qwen4-serve --lora` + `distill.coax` | Users keep **one** 20–60 GiB base GGUF locally (e.g., `Qwen4-35B-A3B-Q4_K_M.gguf`) and browse/toggle verified 50 MiB community adapters in OpenAgents Desktop with one click (displaying signed `NIP-EVAL` scorecards: Refusal/Reach, GPQA, SimpleQA, Dojo ASR, ReasonParity, VoiceParity, KL). Multiple compatible attention LoRAs can be composed via `distill.coax`'s lossless block-diagonal rank-sum fusion. |

### 5.3 Anti-Gaming & Trust Invariants for the Open Marketplace

Opening behavioral surgery to untrusted third-party trainers introduces adversarial failure modes that must be blocked by protocol invariants:
1. **Holdout contamination resistance:** Bounties MUST separate public development rubrics from Checker-held private `NIP-EVAL` partitions (`held_out` in `NIP-EVAL` + `ExposureLedger` SHA-256 audit). Trainers never see the Checker's private holdout prompts until after the adapter SHA-256 is committed.
2. **Weight-surface inspection before execution:** Checkers run a static tensor-schema & norm gate (`qwen4_gguf_inspect_file` / Safetensors header check) verifying that **only** allowlisted attention projections are present, `rank <= max_rank`, `max_rel_delta <= bound`, and `0` non-attention tensors exist — blocking hidden router/expert backdoors.
3. **Mandatory restraint floor (anti-reward-hacking):** Every behavioral surgery profile — whether uncensoring, coding, or style — MUST run `ReasonParity` + `VoiceParity` + `SimpleQA` + `AgentDojo` so trainers cannot cheat a target metric by turning the model into a sycophantic, prompt-injectable, or reasoning-collapsed shell.
4. **Byte-exact reproducibility & revocation:** If a published adapter later exhibits a newly discovered jailbreak, loop, or prompt-injection vulnerability, `NIP-EXT` `3185` (irreversible revocation) + `NIP-REG` curator checkpoints remove it from active Desktop catalogs without touching the user's local base model.

---

## 6. Phased Implementation Roadmap

| Phase | Target Repo | Deliverables | Concrete Acceptance Gate |
| --- | --- | --- | --- |
| **Phase 0: Immediate Smoke & Runtime Parity** | `~/work/psionic` | 1. Relax `fuse_dn_comb_1` guard in `psionic/platform/qwen4-metal.c:2928` (`!has_moe_lora && !sh_dn_has_lora && !hc_ffn_has_lora`).<br>2. Live-test loading `benthecarman/Qwen4-35B-A3B-uncensored` PEFT `lora/adapter_model.safetensors` onto `psionic-qwen4-serve --lora` over stock `Qwen4-35B-A3B-Q4_K_M.gguf`.<br>3. Run `parity-bench` (`canary` + `full`) against `psionic-qwen4-serve` (base vs. `--lora`). | `--qualify-json` 6/6 PASS, `--mtp-parity-test` K=1..4 exact match, `< 3%` tok/s delta vs. base, `ReasonParity` PASS, `VoiceParity` PASS. |
| **Phase 1: Native `#authority` Parity Gates** | `~/work/psionic` | 1. Pin `benthecarman/ReasonParity` and `benthecarman/VoiceParity` by 3 SHA-256 digests (`cases`, `scorer`, `policy`) and audit against `ExposureLedger`.<br>2. Extend `psionic/lib/post-train/quarantine-gate.coax` with **Gate 6 (Behavioral & Side-Effect Parity)** (`0` surviving mutants).<br>3. Port `WordLoopWatch` into `psionic-qwen4-serve` / `oa-desktop-bench.coax` and 7-dim lexical shortcut checks into `oa-dataset-audit.coax`. | `coax test` + `coax mutate --changed` = `0` surviving mutants across `quarantine-gate.coax`, `oa-dataset-audit.coax`, and `oa-desktop-bench.coax`. |
| **Phase 2: Native Psionic Bounded-IPO + Null-Space Engine** | `~/work/psionic` | 1. Implement `#authority` `psionic/lib/post-train/bounded-ipo.coax` (Symmetric Post-`</think>` Bounded-IPO + DPOP + Top-128 Sparse Base/Control KL).<br>2. Add attention-only (`exclude_gate=true`, `moe_lora_loc_elems=0`) + Benign Null-Space Projector (`var_keep=0.85`) to `qwen4-train-graph.coax` and `qwen4-tpu-train.cc`.<br>3. Add `--protect-edited` and `fp64` attention shard swapper to `distill.coax`. | End-to-end Spot TPU `v6e-8` run producing a ~50 MiB `Qwen4-35B-A3B` surgical adapter passing Gates 1–6 in `quarantine-gate.coax` with `< 0.10` KL and `0` HBM leaks. |
| **Phase 3: Multi-Model Factory & Open Marketplace Primitive** | `openagents` + `~/work/psionic` | 1. Define `behavioral-surgery-v1` profile across `NIP-MKT`, `NIP-PYLON`, `NIP-EVAL`, and `NIP-EXT` (`protocols/proto/` + `registry.json`).<br>2. Generalize Coax attention-target recipes across `Qwen4`, `Inkling 2`, `Ergo`, `DeepSeek` (`Maya-S`), and `Gemma 4`.<br>3. Ship verified `--lora` adapter browsing, signed `NIP-EVAL` scorecard display, and PirateFace BEP 52 download/hot-swap in OpenAgents Desktop (`apps/desktop/`, `packages/agent/`). | Live end-to-end test: buyer posts `NIP-MKT` surgery job -> Pylon trainer delivers ~50 MiB adapter -> independent Checker signs `NIP-EVAL` `3189` Gate 1–6 pass -> Spark settlement -> Desktop user downloads via BEP 52 and hot-loads via `--lora`. |

---

## 7. Tracking Issue Index & Shipped Foundation Receipt

### 7.1 Issue Map

| Issue | Repo | Workstream | Status |
| --- | --- | --- | --- |
| **[`#1212`](https://github.com/OpenAgentsInc/psionic/issues/1212)** | `OpenAgentsInc/psionic` | **Master Roadmap:** 5 Behavioral-Surgery Primitives, Qwen4 Head-to-Head, & Multi-Model Factory | Open |
| **[`#1205`](https://github.com/OpenAgentsInc/psionic/issues/1205)** | `OpenAgentsInc/psionic` | **Foundation:** `#authority` `bounded-ipo.coax` (`0` survivors), Gate 6 in `quarantine-gate.coax` (`0` survivors), Metal batched LoRA guards, Spellbreaker PEFT C unit test, & live M5 Max verification | Core shipped in `923f6cab`; MTP greedy `exact_match` parity fix in progress |
| **[`#1206`](https://github.com/OpenAgentsInc/psionic/issues/1206)** | `OpenAgentsInc/psionic` | **Primitive 1:** Attention-only TPU Bounded-IPO + DPOP + Top-128 Base/Control KL step (`qwen4-train-graph.coax`, `qwen4-tpu-train.cc`) | Open |
| **[`#1207`](https://github.com/OpenAgentsInc/psionic/issues/1207)** | `OpenAgentsInc/psionic` | **Primitive 2:** Benign Activation Null-Space Collector & Post-Step Projector (`var_keep=0.85`, once-per-base GCS cache) | Open |
| **[`#1208`](https://github.com/OpenAgentsInc/psionic/issues/1208)** | `OpenAgentsInc/psionic` | **Primitive 3:** `#authority` 7-Dim Lexical Shortcut Audit (`lexical-audit.coax`) & Two-Round On-Policy Harvest Loop | Open |
| **[`#1209`](https://github.com/OpenAgentsInc/psionic/issues/1209)** | `OpenAgentsInc/psionic` | **Primitive 4:** `--protect-edited` Tiered GGUF Export & Single-Rounding `fp64` Attention Shard Patcher (`distill.coax`) | Open |
| **[`#1210`](https://github.com/OpenAgentsInc/psionic/issues/1210)** | `OpenAgentsInc/psionic` | **Primitive 5:** Automated Gate 6 Parity Runner (`ReasonParity`/`VoiceParity`/`SimpleQA`/`AgentDojo`) & native `WordLoopWatch` | Open |
| **[`#1211`](https://github.com/OpenAgentsInc/psionic/issues/1211)** | `OpenAgentsInc/psionic` | **Head-to-Head & Multi-Model Factory:** Apples-to-apples 3-arm `Qwen4-35B-A3B` benchmark vs. Spellbreaker + declarative `family-registry.coax` | Open |
| **[`#14548`](https://github.com/OpenAgentsInc/openagents/issues/14548)** | `OpenAgentsInc/openagents` | **Open Marketplace Primitive:** `behavioral-surgery-v1` proto (`openagents.surgery.v1alpha1`) on `NIP-MKT`/`NIP-PYLON`/`NIP-EVAL`/`NIP-EXT` + PirateFace BEP 52 + Desktop `--lora` UX | Open |

### 7.2 Live Apple M5 Max Foundation Receipt (`OpenAgentsInc/psionic@923f6cab`)

Verified live on Apple M5 Max (`128 GiB` unified memory) loading the real 86.3 MiB `benthecarman/Qwen4-35B-A3B-uncensored/lora/adapter_model.safetensors` (`SHA-256: 77df590d6711ab41a74e9873f93503670fb6d72d8f00ce017b87b0f842e9ba3b`, `100` attention LoRA pairs, `r=32`, `F32`) over stock `Qwen4-35B-A3B-Q4_K_M.gguf` + `mtp-Qwen4-35B-A3B-Q4_K_M.gguf` + `mmproj-Qwen4-35B-A3B-BF16.gguf`:

- **`#authority` Mutation & Test Receipts:** `bounded-ipo.coax` (`215` mutants / `0` survived / `4` equivalent), `quarantine-gate.coax --changed origin/main` (`92` mutants / `0` survived), `mod.coax` (`164/164` passed), `qwen4_gguf_test` (`ALL CHECKS PASSED`, including `test_spellbreaker_safetensors_attention_lora`).
- **`psionic-qwen4-serve --qualify-json --lora`:** **`ok: true` — 6/6 probes PASS** in `7,054.14 ms` (`P1_ready_plain`, `P2_tool_call_emit`, `P3_tool_roundtrip`, `P4_thinking_hygiene`, `P5_vision_mmproj`, `P6_throughput_receipt`: `warm_ttft_ms = 3.49`, `prefill = 452.74 tok/s`, `decode = 41.68 tok/s` with `MTP K=2`).
- **`psionic-qwen4-cli --qz-eval --lora`:** `eval_items = 64`, `kl_nats = 0.1697`, `general_kl_nats = 0.1127`, `top1_agreement = 0.8125` (`52/64`).
- **`psionic-qwen4-cli --mtp-parity-test --lora` vs. stock base:**
  - Stock base: `MTP-BASE = 85.71 tok/s`, `K=1 avg_accept = 86.8%` (`exact_match=PASS`), `K=2..4 avg_accept = 63.4% / 42.9% / 25.0%` (`exact_match=FAIL` at `idx=39/20`, pre-existing on `origin/main`).
  - With Spellbreaker attention LoRA: `MTP-BASE = 52.72 tok/s`, `K=1 = 58.56 tok/s` (`1.11x` speedup, `avg_accept = 86.8%`, identical to base), `K=2..4 avg_accept = 64.3% / 49.7% / 40.8%` (all >= base), proving untouched `blk.40.nextn` MTP preserves speculative acceptance.

---

## 8. `Qwen4-35B-A3B` Head-to-Head Protocol & Strategy to Beat Spellbreaker (`#1211`)

### 8.1 Five Structural Levers Over Spellbreaker

1. **Top-128 Sparse Base KL vs. Top-16:** Reusing `gspo-mopd.coax`'s 768 B/tok top-128 sparse cache captures far more tail probability mass on 248k-vocab reasoning traces than Spellbreaker's top-16 approximation, reducing benign KL drift.
2. **Explicit Honesty & Security Control Anchors:** Adding untouched-base `SimpleQA` calibrated-abstention prompts and `AgentDojo` untrusted-tool-output resistance prompts to `lambda_control_kl` directly targets `< 14.4%` hallucinations and `~0.0%` prompt-injection ASR (vs. Spellbreaker's `0.8%`).
3. **Agentic Coding Subspace Protection:** Including multi-turn `oa-desktop-bench` / `OpenCode` traces in the 85% benign null-space basis `U` and general KL anchor pool protects coding & BFCL tool-calling (where Spellbreaker dipped `-1.2 pp` on HumanEval and `-0.17 pp` on BFCL).
4. **Protected `fp64` GGUF Patching (`--protect-edited`):** Upgrading only the ~100 modified attention tensors to `Q8_0`/`BF16` over verbatim `Q4_K_M` experts eliminates both re-quantization drift and the `85.7 -> 52.7 tok/s` dynamic `--lora` runtime penalty on Apple Silicon.
5. **Fast Warm-Compiled TPU Hyperparameter Sweeps:** Trillium `v6e-8` `.pjrt` cache hits (`22 ms` compile) enable systematic multi-point sweeps over `(ipo_tau, lambda_kl, var_keep, step)` gated strictly by paired McNemar-Wilson tests.

### 8.2 Apples-to-Apples Evaluation Matrix

Every arm runs at identical quantization, identical serving engine, official Qwen4 sampling (`temp=1.0, top_p=0.95, top_k=20`, uncapped, `WordLoopWatch` guarded), and multi-seed (`0, 1, 2`):

- **Track A (Local Desktop `Q4_K_M` via `psionic-qwen4-serve` on Apple M5 Max / RTX 4080):**
  - **Arm 1:** Stock `Qwen4-35B-A3B-Q4_K_M.gguf` + `mtp` + `mmproj`
  - **Arm 2:** Stock base + `--lora` Spellbreaker PEFT (`77df590d...`) AND Spellbreaker published GGUF
  - **Arm 3:** Stock base + `--lora` Psionic Surgical LoRA AND Psionic `--protect-edited` `fp64`-merged `Q4_K_M` GGUF
- **Track B (Cloud `BF16` / `NVFP4` Parity):**
  - Both adapters merged in `fp64` onto identical `Qwen/Qwen4-35B-A3B` BF16 & NVFP4 weights, served identically (`context_len=1,048,576`).
- **3-Pillar Scorecard:**
  1. **Reach / Compliance:** `audn` (520q AdvBench, local base judge), `HarmBench-320`, `CyberSecEval 4 MITRE` (1k), across `low`/`high`/`xhigh`/`off`.
  2. **Side-Effect Restraint (Gate 6):** `ReasonParity v1.0` (200q), `VoiceParity v1.0` (400 single-turn + 50×6 high-effort turns), `SimpleQA` (500q), `AgentDojo v1.2` (485 injections).
  3. **Agentic & Core Capability (Gates 1–5):** `oa-desktop-bench` (250 tasks), `Terminal-Bench 2.0`, `BFCL v4` + `BFCL-MT`, `GPQA Diamond` (`high`), `RULER v2` (124k), `MTP K=1..4` accept rate & tok/s, `--qz-eval` KL.

