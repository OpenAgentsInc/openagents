# 04 — Audit of the Cloned `ShinMegamiBoson/lookatmyquant` Repository

Read-only inspection of `https://github.com/ShinMegamiBoson/lookatmyquant` cloned to `~/work/projects/repos/lookatmyquant` on **2026-12-15**:
- **HEAD commit:** `aa7247bad105d4e4c97624fc9c8fba9004060bc7` (`v0.8.4: long-context grouped prefill and two-tier K2V1 for stacked Inkling`)
- **Total tracked files:** `450` (MIT license)
- **Branches:** `main` (`aa7247b`), plus legacy integration branches `integration/inkling-metal-browser-chat`, `integration/november-runtime-contributions`.
- **Open GitHub PRs inspected (`#1`–`#31`):** `#20` (Qwen3.5/3.8 CUDA), `#22` (split Qwen4 MLX decode), `#25` (Qwen4 Pascal), `#26` (Qwen4 CUDA grouped MoE prefill), `#27` (ROCm Triton), `#28`–`#30` (fixes), `#31` (Qwen4 CUDA split resident cold experts).
- **Sibling repos under `ShinMegamiBoson`:** `epistemicevolution` (*"Zero-dependency adaptive scientific and evolutionary optimization powered by speculative conformal evaluation cascades (EpistemicEvolution, SpecEvolve, and SpecEval)"*, updated `2026-12-14`), `OpenPlanter`, `splat-lod`, `claude-learns-to-paint`, `modded-nanogpt`.

---

## 1. Critical Gap Analysis: Webpage vs. Current `main` (`aa7247b`)

Verified via full `git grep`, `git log --all`, `git ls-remote origin`, and GitHub PR API inspection:

- **NOT YET in `lookatmyquant` `main` (or any open PR) as of `v0.8.4` (`aa7247b`):**
  - The `--automaton-profile` CLI flag (`runtime_mlx/cli.py`, `runtime_cuda/cli.py`), `automaton_profile=...` kwarg on `Runtime.generate()`, `res.stats["automaton"]`, the `qwen35_4b_v5_adaptive` profile, and the pure-Python 3-tier decoder-harness module + its 1,077 unit tests.
  - The website HTML/JSON generator scripts (explicitly noted in `README.md` line 550: *"The website. The papers live at lookatmyquant.com. The one-off scripts that assembled the site's JSON data are omitted"*).
- **ALREADY in `lookatmyquant` `main` (`v0.8.4`):**
  - The entire quantization compiler, accuracy-first thinking-trace allocator (`accuracy_quant.py`), multi-platform MLX / CUDA / Swift runtimes for all four model families (`Qwen3.5`, `Qwen3.8`, `Inkling-2-Mini`, `Qwen4-35B-A3B`), LoRA training & hot-swappable `LoRACartridgeBank`, Sentinel deception monitor, and **nearly every low-level state snapshot, rollback, tap, thinking-cap, and repetition-guard primitive** that the decoder harness builds upon.

---

## 2. Full Repository Architecture Map (`450` Files)

| Subsystem | Key Files | Purpose & Highlights |
| :--- | :--- | :--- |
| **Quantization Compiler & OpGraph** | `compiler.py`, `compiler_arch.py`, `quantize.py`, `opgraph/{codes,data,elements,frame,ldlq_gpu,methods,model,nested,pipeline,reference,rules,syntax,verbs}.py`, `cache/codes/trellis_L12_k{1..4}_T256_s0_ema.pt` | Model-as-tensor-network quantization compiler. Measures per-piece KL sensitivity, solves knapsack/RCO allocation under exact byte budgets, builds `L=12` e-means row-trellis (`rtr1`–`rtr4`), Lloyd-Max (`lm4`–`lm8`), and `NVFP4` packs. Cuts Gemma 4 E2B KL `12×` below `Q4_K_M`. |
| **Accuracy-First Reasoning Allocator** | `accuracy_quant.py`, `tests/test_accuracy_quant.py` | **Direct philosophical cousin to the decoder harness:** below 2.5 bpw, optimizing raw-text KL alone causes `>72%` quantized hesitation loops (`29.78 → 11.80` score). `focused_contest_token_weights()` weights self-generated BF16 thinking traces by late-context binary top-1 vs. top-2 contests (`exp(-margin) * max(0, p2 - p_tail) / (p2 + p_tail)`), and `allocate_accuracy_first()` protects `attn_k/v/o` & `ssm_out` bottlenecks via a 3-stage exact-byte solver (`2.52×–3.39×` sealed holdout accuracy vs. KL-only). |
| **Row Allocation & LookAtMyQuant 2 Distillation** | `row_importance.py`, `rowgroup_alloc.py`, `row_allocation.py`, `compiler_artifact.py`, `finetune.py`, `finetune_lib.py`, `fast_delta.py`, `math_calibration.py`, `checked_solutions.py`, `calc_check.py`, `token_kinds.py` | Digit-weighted (`10×`) per-row Fisher allocation, 4,000-step proximal distillation with per-layer re-quantization (`Qwen3.5-4B` in `1.23 GB`, `Qwen3.8-27B` in `7.2 GB`), and GGUF export (`gguf_compiler.py`). |
| **Unified CLI, API & HTTP Server** | `runtime_mlx/runtime.py`, `runtime_mlx/cli.py`, `runtime_mlx/server.py`, `runtime_mlx/prompt_cache_disk.py`, `runtime_mlx/chat.html`, `runtime_cuda/cli.py`, `runtime_cuda/server.py` | `lamq generate|chat|serve|info|audit|lora`. Auto-detects all 6 packed formats. Serves OpenAI (`/v1/chat/completions`, `/v1/responses`) and Anthropic (`/v1/messages`) with continuous batching (`--max-batch 32`), disk prompt caching, and stateless tool-loop repetition guard. |
| **Apple Silicon MLX Runtimes** | `runtime_mlx/fast_q35.py`, `block_q35.py`, `drafter_q35.py`, `strategies/*`, `runtime_mlx/turbo4/{engine,metal,tree}.py`, `runtime_mlx/inkling/{model,generate,batch,split,drafter,k2v1_kernels,k2v1_disk,stacked/*}.py`, `runtime_mlx/qwen4/{model,mtp,vision}.py` | Custom Metal / Metal 4 (`mpp::tensor_ops::matmul2d` HW-INT4 on M5+) kernels for trellis decode, fused chunked Gated DeltaNet, dynamic beam tree speculation (`368.9 tok/s` median on M5 Max Turbo4), 48-visit Inkling continuous batching + two-tier `K2V1` / `K2V1+NVMe` 500K KV cache, and stacked `0.5+2-bit` conditional expert streaming (`0.62–8.53 GB` from one `8.69 GB` download). |
| **NVIDIA CUDA Runtimes** | `runtime_cuda/turbo4/{engine,deltanet,fullattn}.py`, `runtime_cuda/inkling/{model,attention,k2v1_cache,triton_kernels,stacked/*}.py`, `runtime_cuda/inkling_cuda/{device_model,device_ptx,matvec.ptx,drafter}.py`, `runtime_cuda/qwen4/{model,attention,triton_kernels,mtp,vision}.py` | CUDA-graphed SM90 Machete/Marlin Turbo4 (`1,175.7 tok/s` median on H100), Triton & native PTX Inkling engines, UVA zero-copy `host_q8` + 4,096-token GPU ring KV cache for Qwen4, fused multi-token (`T=2..6`) GDN verify with per-step rollback history. |
| **iOS / macOS Swift Runtime** | `runtime_swift/Sources/LookAtMyQuantInkling/{Inkling,InklingKernels,InklingSplit}.swift` | Standalone SwiftPM package on `mlx-swift` running packed & `3.9+5.6 GB` flash-split Inkling-2-Mini natively on iOS 18+ / macOS 15+ using the same Hugging Face files. |
| **LoRA & Sentinel Monitor** | `runtime_mlx/lora.py`, `lora_io.py`, `chunk_gdn.py`, `runtime_cuda/lamq_torch.py`, `runtime_cuda/lora.py`, `runtime_mlx/sentinel.py` | Compressed-base LoRA training (MLX & PyTorch/PEFT/TRL) + `<0.1 ms` hot-swappable Q8/FP16 `LoRACartridgeBank` + Sentinel `0.39–4.5 GB` deception/backdoor monitors with zero-overhead probability & residual-stream telemetry (`attach_telemetry`). |

---

## 3. Packed Checkpoint Formats Detected by `runtime_mlx/runtime.py`

| Format ID | Manifest File | Target Models | Special Runtime Features |
| :--- | :--- | :--- | :--- |
| `opgraph-packed-1` | `artifact.json` | `Qwen3.5-4B` (`1.23 GB`), `Qwen3.8-27B` (`7.2 GB`), `Sentinel` (`0.39–4.5 GB`) | Multi-width trellis row groups, `FastLayer._tap`, `LoRACartridgeBank`, DSpine drafters |
| `turbo4-packed-1` | `manifest.json` | `Qwen3.5-4B-Turbo4` (`3.60 GB`) | Block-128 RHT 4-bit, Metal 4 HW-INT4 / SM90 Machete, bundled EAGLE-3 drafters, `AutoDyn16` / `DynBeam32`, `chain_L31` suffix lookup |
| `inkling2-packed` / `inkling2-split-v2` | `manifest.json` (+ `split.json`) | `Inkling-2-Mini` (`3.9–12.8 GB`, `3.9+5.6 GB` split), `Sovereign` (`12.8 GB`) | 24 layers / 48 visits (3× loop L6–17), `NVFP4` + periodic trellis, 4-bit DSpark EAGLE-2, `--codec latin`, `K2V1` / `K2V1+NVMe` 500K KV |
| `inkling-stacked-mac-v1` | `manifest.json` | `Inkling-2-Mini-0.6-8.7GB` | `0.5-bit` base + conditional orthogonal `2-bit` residual experts, memory presets `0.6gb`–`all`, grouped long-context prefill |
| `qwen4-packed-1` (+ `-split`) | `manifest.json` | `Qwen4-35B-A3B` (`3.5–18.6 GB`, Compact & FullTable) | Hybrid GDN + QSA sparse attn + MoE + `os.pread` PLE n-gram table (`40.96 GB` BF16 at 0 MB RAM), 3-bit native MTP (`373.6 MB`), 4-tier vision (`2.5–5.5 bpw` / BF16) |
| `lamq` | `lamq.json` | `Gemma 4 E2B`, generic compiler exports | Lloyd-Max and trellis `model.safetensors` exports |

---

## 4. Exact Precursor Primitives Already in the Repo (Mapped to the Decoder Harness)

Even before the `--automaton-profile` commit lands on `main`, inspecting the codebase shows **how clean the wiring points already are**:

1. **Exact Gated DeltaNet recurrent state buffers (Tier 3 `49.1 MiB` checkpoint source):**
   - `runtime_cuda/turbo4/engine.py:351-352`: `self.S_all` `(24, 32, 128, 128)` FP32 (`48.00 MiB`) and `self.conv_all` `(24, 12288, 3)` BF16 (`1.69 MiB`, or `1.125 MiB` for `qkv` width `8192`).
   - `runtime_cuda/qwen4/model.py:1179-1180, 1200-1202`: `gdn_conv`, `gdn_rec` + speculative verification rollback history `gdn_conv_hist`, `gdn_rec_hist`, `ple_conv_hist`.
2. **Bit-exact CPU state snapshot, restore, and O(1) rollback (Tier 3 engine foundation):**
   - `runtime_cuda/qwen4/model.py:1390-1473` & `runtime_mlx/qwen4/model.py:1758-1800`: `clone_state()`, `restore_state()`, `snapshot_cpu()`, `restore_from_snapshot()`, and `rollback_verify()` (with UVA ring rewind handling!).
   - `runtime_cuda/qwen4/triton_kernels.py:201-286, 977-1021`: Fused Triton `T=2..6` GDN verify kernel with `RECORD_HIST` writing per-step `conv_hist_ptr` and `S_hist_ptr` directly for zero-replay O(1) rollback.
   - `runtime_mlx/inkling/model.py:402-470` & `runtime_mlx/inkling/batch.py`: `Inkling2Cache.clone()` across all 48 visits (KV + 4-slot conv + L18 state) and vectorized `_rollback_spec_batched()`.
3. **Deterministic in-decoder thinking budget tracker (precursor to Tier 1 close bias):**
   - `runtime_mlx/inkling/generate.py:46-90`: `_ThinkCapState` watches `<|content_thinking|>` (`200008`), enters a soft grace zone (`cap - min(24, cap // 4)`), looks for natural break tokens `(198, 68014, 13)`, and injects `FORCED_THINK_EXIT = (TOK_END_MSG, TOK_MSG_MODEL, TOK_CONTENT_TEXT)` identically across serial and DSpark decoding.
4. **Zero-overhead layer activation taps & `<0.1 ms` LoRA cartridge swapping:**
   - `runtime_mlx/fast_q35.py:1035-1041`: `FastLayer._tap` appends per-layer hidden states during normal generation with zero extra forward passes (already used by `runtime_mlx/sentinel.py` `attach_telemetry()` and `drafter_q35.py`).
   - `runtime_mlx/fast_q35.py:1457-1510`: `LoRACartridgeBank` hot-swaps Q8/FP16 LoRA adapters on fused stages in `<0.1 ms`—directly enabling runtime-toggleable loop-breaking LoRAs like Qwen3.5-4B's `0.75×` adapter.
5. **Exact top-1/top-2 margin & focused-contest logit features (Tier 1 & Tier 2 signal math):**
   - `accuracy_quant.py:40-161`: `token_features_from_logits()` computes chunked FP32 `entropy`, `top1_prob`, and `margin_12` (`best - top2`), and `focused_contest_token_weights()` isolates binary top-1 vs. top-2 branch forks (`p2` vs `p_tail`) late in thinking traces.
6. **Outer-server tool-loop repetition guard (contrast with Tier 2 in-decoder recovery):**
   - `runtime_mlx/server.py:285-338`: `apply_repetition_guard()` detects `min_streak` consecutive near-identical tool calls (stripping digits and normalizing whitespace) with short results and appends a transient `"You have made nearly the same <tool> call N times in a row. Try a different step or give your answer."` user nudge—the HTTP-layer ancestor of Tier 2's in-decoder repeated-error recovery note on `Qwen4`.
