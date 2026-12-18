# `actual-cpp` vs. `Psionic` — Forensic Architecture & Gap Analysis (`2026-12-18`)

> **Audited Repositories & Pinned Revisions**
> - **Tracking Epic & Issues:** Master Epic [`OpenAgentsInc/openagents#14854`](https://github.com/OpenAgentsInc/openagents/issues/14854) · `OpenAgentsInc/psionic` [`#1275`–`#1281`](https://github.com/OpenAgentsInc/psionic/issues/1275) · `OpenAgentsInc/openagents` [`#14851`–`#14853`](https://github.com/OpenAgentsInc/openagents/issues/14851)
> - **`actual-computer/actual-cpp`:** `f142862f4` (`master`, cloned at `~/work/projects/repos/actual-cpp`), diffed directly against its merged upstream `ggml-org/llama.cpp` baseline `ce045362e` (`2026-12-17`, 3,172 upstream commits merged in `6b577a1de`). License: MIT (`vendor/toks` v0.3.4 at `9bdb818c` under Apache-2.0).
> - **`OpenAgentsInc/psionic` (`~/work/psionic`):** `origin/main` at `12366d22` (`vendor/psionic` submodule in `openagents` at `48da79b1`; shipped prebuilt sidecar bundle `v0.4.5`). License: Apache-2.0.
> - **`OpenAgentsInc/openagents` (`Psionic Code` & `@openagentsinc/agent`):** `origin/main` at `299c5b384b` (`psionic-code` `v0.3.0`).

---

## Executive Summary

`actual-cpp` (formerly `aci-cpp`) is Actual Computer's (`actual.inc`) production fork of `llama.cpp`, built to serve as the managed child inference engine (`actual-server`) inside the Actual desktop/cluster client across Apple Silicon Macs (`M1`–`M5`), NVIDIA DGX Spark (`GB10`, `sm_121`), and consumer/workstation RTX Blackwell GPUs (`sm_120`).

Comparing `actual-cpp` against `~/work/psionic` and `Psionic Code` (`apps/psionic-code/` + `packages/agent/`) compares **two fundamentally different architectural bets**:

1. **`actual-cpp` is a high-craftsmanship, narrow-delta C++/CUDA/Metal fork of `llama.cpp`:** Excluding its vendored C11 tokenizer (`vendor/toks`, `61,764` lines), `actual-cpp` adds **`+24,637` lines across 182 fork-only files** and modifies **`225` upstream files (`+23,826 / -6,313` lines)**. It inherits `llama.cpp`'s `60+` model architectures and cross-vendor `ggml` backends while surgically replacing hot prefill GEMMs on `sm_120`/`sm_121` and `M5`, extending `M1`–`M4` parallel decode MMA tiles, adding per-sequence KV block skipping, vendoring an SIMD/parallel HF-exact C tokenizer (`toks`), and hardening `llama-server` into a parent-supervised continuous-batching daemon (`actual-server`).
2. **`Psionic` is a clean-room, zero-Python, vertically integrated Coax `#authority` + Metal 4 / CUDA PTX / Cloud TPU / Confidential TEE stack:** Rather than carrying `ggml`'s general tensor-graph abstraction across 60 legacy architectures, `Psionic` compiles formally checked, zero-surviving-mutant `#authority` Coax policies and kernels directly into specialized per-family engines (`psionic-qwen4-serve`, `psionic-inkling-serve`, `psionic-nemochonk-serve`, `psionic-decision-serve`, `deepseek-serve`, `qwen4-tpu-serve`, `deepseek-tpu-serve`) spanning local laptops, Confidential H100/Blackwell TEEs, Cloud TPU `v5e`/`v6e` pods, surgical `L11–L24` post-training, and `Psionic Code`'s coding-agent harness.

### Executive Scorecard Across 14 Subsystems

| Dimension | `actual-cpp` (`f142862f4`) | `Psionic` (`12366d22`) + `Psionic Code` (`299c5b384b`) | Lead & Strategic Takeaway |
| :--- | :--- | :--- | :--- |
| **Core Policy & Numerical Rigor** | Handwritten C++17; strong CTest & `test-backend-ops` gates | `#authority` Coax (`#test`, `#forall`, `0` surviving mutants) + CTest/GPU suites | **Psionic leads** — keep `#authority` Coax for all schedulers, quantizers, and guards |
| **Blackwell `sm_120` Discrete GPU (`RTX 5090` / `PRO 6000`)** | In-place `Q4_K` `int8` & SoA `Q8_0` `int8` `mbarrier` rings; `kqf16` `f16` GEMM; **missing `NVFP4`/`FP8`/`BF16` few-row paths** | Native `sm_120a` block-scaled `NVFP4` (`mxf4nvf4`) + dense `MXFP8` (`mxf8f6f4`, `1,622×` lower KL), PDL (`griddepcontrol`), FA4, `SGMV` Multi-LoRA | **Psionic leads on `sm_120a` native FP4/FP8**, **Take:** `actual-cpp`'s zero-repack `Q4_K` `int8` GEMM & static-smem `mbarrier` ring pattern |
| **NVIDIA `GB10` / DGX Spark (`sm_121`, 24 MB L2 unified)** | First-class target: L2-aware tile gates (`gemm-ring-gate.h`), `kqf16` + SoA `Q8_0`, integrated-GPU backend selection | Tuned for `sm_89` (Ada), `sm_90` (H100), and `sm_120a` (128 MB L2); no dedicated `sm_121` 24 MB L2 tile/ring policy | **`actual-cpp` leads on `GB10` (`sm_121`)** — **Take (`AC-02`):** port `sm_121` 24 MB L2 thresholds & integrated-CUDA admission |
| **Hopper `sm_90` & Cloud TPU (`v5e` / `v6e`)** | Upstream `llama.cpp` CUDA only; **zero TPU support** | H100 FP8 `wgmma`/FA3 (`20.97k tok/s` `pp4096`, `267.5 tok/s` `T=1`) + zero-Python PJRT StableHLO TPU (`1M` ctx MLA, `TP=8`/`EP=8`) | **Psionic leads outright** |
| **Apple Silicon Metal 4 (`M5`) Tensor Ops** | Power-of-two row-scaled `tf32`-exact `f16` `matmul2d` (`mul_mm_q4kt.metal`) + lazy compile + **startup on-device self-test** | Native `MTL4CommandQueue` + `8 MiB` arg rings + M5 `int4b_format` (`Q4S4`/`Q8S4`), **but `QWEN4_M4_VERIFY_MM=0` off by default due to BF16 router flips** | **Complementary — High-value `P0` take (`AC-01`):** port power-of-two `tf32->f16` exact row scaling + startup self-tests to unlock `35.9 ms` M5 verify |
| **Apple Silicon `M1`–`M4` & `M3 Ultra` Long Context** | Few-row MMA extended to `17..64` rows (`GGML_METAL_MMA_ROWS_MAX`); `M3 Ultra` row-list KV gather (`head_dim=256`); command-buffer error recovery | Strong single-slot `T=1..8` decode/verify + `WY-64` GDN + `175×` MMA QSA scoring; lacks `17..64` MMA verify/batch tiles & queue recovery | **`actual-cpp` leads on wide `17..64` M1–M4 batches & CB recovery** — **Take (`AC-07`, `AC-09`)** |
| **Multi-Slot Continuous Batching & QoS** | Token-budgeted prefill, `min_chunk` recurrent floor, **tail-first prompt finishing**, parallel multi-slot sampling | `#authority` STFQ virtual-time fairness (`serve-batch.coax`) + adaptive `4096->512->256->128` TPOT chunking | **Complementary — Take (`AC-06`):** add tail-first prompt finishing, `min_chunk` `WY-GDN` guard, and parallel multi-slot sampling |
| **Load-Adaptive Speculative Decoding** | Online ridge-regression verify/draft timer + **bounded `<0.5%` probe-share exploration** + `N=1` clock-invariance + `>=12` stream cutoff | 4-tier coding drafters (`tool_scaffold`, workspace `AST/n-gram`, `DFlash2 B=8`, `MTP`) + `#authority` `spec-control.coax` NLMS controller | **Psionic leads on drafters; `actual-cpp` has better exploration hygiene** — **Take (`AC-06`):** add bounded neighbor probing to `spec-control.coax` |
| **KV Cache, Prefix Cache & Hybrid State** | Per-sequence KV block maps in unified caches; partial-tile mask skip; exact recurrent rollback; capped pinned DMA staging | Salted G1/G2 prefix pool + skip-DRAM L3 encrypted SSD (`PSQ4ENC2`) + `38 GiB` host-`mmap` PLE + QSA sparse masks | **Psionic leads on tiered/encrypted prefix & PLE**, **Take (`AC-07`):** per-seq block masks in multi-slot shared KV & partial query-tile mask skip |
| **Tokenization** | Vendored `toks` v0.3.4 (NEON/AVX2 C11, 32 KiB stream cuts, 16 HF-fingerprinted families + load-time canary probes) | Verified per-family Coax/C tokenizers (`qwen4`, `nemotron`, `deepseek`, `harmony`); manual per-family bringup | **`actual-cpp` leads on multi-family breadth & SIMD BPE** — **Take (`AC-05`):** GGUF FNV-1a vocab fingerprint + canary gate & SIMD pre-tokenizer patterns |
| **Non-Autoregressive Decision Runtime** | `LLM_ARCH_LAYA` (`mmBERT-base` F16-only, `1–4` questions, `2–20` options, `1,024` tok/question) | `psionic-decision-serve` (`Nemotron-3.5-Decision-8B`, `<150 ms` Metal 4 W8A8 INT8, CUDA NVFP4/FP8, 3 layouts, `512` questions, `256` options) | **Psionic leads decisively** — do **not** port `laya` |
| **Stateful `/v1/responses` & Compaction** | Bounded in-memory `/v1/responses` store (`64 MiB`, `1,024` entries, `1h` TTL, `previous_response_id`) + `/v1/responses/compact` | Stateless `/v1/responses` (`store:false`; refuses `previous_response_id`); client re-sends full history every turn | **`actual-cpp` leads on stateful local `/v1/responses`** — **Take (`AC-08`):** add `--zdr`-gated bounded response store + `/v1/responses/compact` |
| **Sidecar Supervision & Linux Portability** | `--parent-pid` watchdog (POSIX/Win32); `-DACI_PORTABLE_LINUX=ON` (`glibc 2.35` `__isoc23_*` / `arc4random` / `fmod@GLIBC_2.2.5` shim) | Detached `:8093`/`:8095` PID/port probing + Desktop `--idle-exit-s 300`; Nix ELF interpreter patcher (**lacks `glibc 2.35` symbol shim!**) | **`actual-cpp` leads on both** — **High-value `P0`/`P1` takes (`AC-03`, `AC-04`)** |
| **Confidential Computing, Fleet & Post-Training** | None (local/LAN RPC engine only; dropped custom ring RPC in `254fac65a`) | Full `TDX`/`SEV`/`NVIDIA CC`, RA-TLS `PP=4`, OACI PQ2/PQ3, `--zdr`, BEP-52 swarm, SFT->GSPO/MOPD & surgical `L11–L24` LoRA | **Psionic leads outright** |

---

## Part I — Forensic Anatomy of `actual-cpp`

### 1.1 Exact Quantitative Delta Against Upstream `llama.cpp` (`ce045362e`)

Because `actual-cpp` preserves upstream `ggml-org/llama.cpp` commit hashes verbatim and merged upstream through `ce045362e` on `2026-12-17`, `git diff --numstat --no-renames ce045362e HEAD` yields the exact line-for-line surface of the fork:

| Top-Level Directory | Fork-Only Files (`A`) | Fork-Only Lines | Modified Upstream Files (`M`) | Modified Lines (`+ / -`) | Primary Fork Scope |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `vendor/toks/` | `91` | `+61,764` | `0` | `0` | Vendored `actual-computer/toks` v0.3.4 (`~35k` generated Unicode/BERT/dict tables + C11 NEON/AVX2 core) |
| `ggml/` | `13` | `+4,195` | `74` | `+8,771 / -1,291` | Blackwell `Q4_K`/`Q8_0` `int8` & `kqf16` GEMMs, Metal 4 `q4kt`/`q8i` tensor GEMMs, masked FA, fusions, `ggml-apple-memory.h` |
| `src/` & `include/` | `2` | `+743` | `62` | `+1,604 / -277` | `llama-toks.*`, per-sequence KV block maps, exact recurrent state rollback, pinned DMA host buffer types, `LLM_ARCH_LAYA` |
| `common/` | `0` | `0` | `19` | `+1,498 / -100` | Multi-slot parallel sampling, `--fit-strict` / `--fit-host-target` unified-memory fit, DFlash/DSpark/MTP speculator glue |
| `tools/` | `23` | `+4,694` | `33` | `+3,049 / -4,090` | `actual-server` (`actual-policy`, `actual-responses`, `actual-parent`, `actual-glibc-compat`, prefill budget, spec policy) + `tools/laya/` |
| `tests/` | `125` | `+14,050` | `9` | `+7,583 / -487` | `35+` fork C++ tests, `+5,898` lines in `test-backend-ops.cpp`, `toks` HF challenge fixtures, `laya` golden parity vectors |
| `conversion/` & `gguf-py/` | `2` | `+257` | `7` | `+329 / -70` | `conversion/laya.py`, DeepSeek/Qwen/Gemma4/Nemotron vocab & tensor mapping updates |
| Root, `docs/`, `scripts/`, `.github/` | `17` | `+701` | `21` | `+992 / -598` | `fork-delta.sh`, Metal/upstream comparison bench scripts, `cuda-qwen-prefill.md`, 3 public GitHub workflows (82 upstream workflows removed) |
| **Total (All Files)** | **`273`** | **`+86,401`** | **`225`** | **`+23,826 / -6,313`** | *(Plus `100` deleted upstream CI & Python server test files)* |
| **Total (Excl. `vendor/toks`)** | **`182`** | **`+24,637`** | **`225`** | **`+23,826 / -6,313`** | **Core engine, kernels, server, decision runtime, and regression suite** |

### 1.2 Upstream Hygiene Discipline Worth Noting

Two recent commits in `actual-cpp`'s `2026-12-17` merge cycle illustrate strong fork discipline:
- **`553fca73e` (`cuda: remove what was left of the fork GDN and conv-state paths`):** Once upstream `llama.cpp` landed competitive chunked Gated DeltaNet kernels, Actual deleted its divergent GDN CUDA kernels rather than maintaining two implementations.
- **`254fac65a` (`rpc: take upstream's RPC and drop the ring topology`):** Dropped a custom ring-RPC transport in favor of upstream `ggml-rpc` plus a surgical 256 MiB message-size cap (`2cd088689`).
- **Rejected experiments are documented in-tree:** `docs/development/cuda-qwen-prefill.md` explicitly records *why* persistent packed CUDA weight layouts were rejected (`27.8 GiB -> 52.3 GiB` peak VRAM on `Qwen3.8-27B Q8_0` for only `+7.3%` prefill over in-kernel tile changes, while a cache-free kernel retained `+21–22%` faster prefill at zero extra weight memory).

---

## Part II — How `Psionic Code` & `@openagentsinc/agent` Use `Psionic` Today

Before evaluating what to adopt from `actual-cpp`, we ground how `Psionic Code` (`apps/psionic-code/`) and `@openagentsinc/agent` (`packages/agent/`) drive `Psionic` across local and cloud execution modes in this repository.

```mermaid
flowchart LR
    subgraph CLI["Psionic Code (apps/psionic-code) & Desktop (apps/desktop)"]
        TUI["ChatSession / TurnLoop\n(turnLoop.ts, turnSystemOne.ts)"]
        LP["Local Sidecar Launcher\n(localPsionic.ts, binaryResolver.ts)"]
        SUP["Desktop Sidecar Supervisor\n(psionicManager.ts, supervisor.ts)"]
        DG["System One Gate\n(decisionGate.ts, 11 policies)"]
        CH["Psionic Cloud Harness\n(psionicCloudHarness.ts, providerCloud.ts)"]
    end

    subgraph LocalHost["Local Workstation (127.0.0.1 / Verified Tailnet)"]
        Q4["psionic-qwen4-serve (:8093)\nPQ4A v35_L11_24 + DFlash2 B=8\nMetal 4 / CUDA + PLE mmap"]
        NC["psionic-nemochonk-serve (:8095)\nMistral 5 Nano 95B-A7B"]
        DEC["psionic-decision-serve (:8094)\nNemotron-3.5-Decision-8B\nPOST /v1/systemone"]
        INK["psionic-inkling-serve (:18794)\nInkling-2-Mini + DSpark"]
        SW["openagents-swarm\nBEP-52 BitTorrent v2 + HF Range"]
    end

    subgraph Cloud["OpenAgents Cloud (https://openagents.com/api/v1)"]
        FR["oa-fleet-router\n(#authority dlb-route.coax)"]
        TEE["Confidential GPU Fleet\nH100 TDX+CC / Blackwell SEV+CC\n(--zdr, OACI PQ2/PQ3, <exec_call>)"]
        TPU["Cloud TPU Fleet\nv5litepod-8 / v6e-8\n(Coax -> StableHLO -> libtpu.so)"]
    end

    LP -->|"detached spawn, PID/port probe,\nELF Nix patch, QWEN4_LORA_VRAM_MB"| Q4
    LP -->|"detached spawn (:8095)"| NC
    LP -->|"downloadLocalModelPack"| SW
    SUP -->|"HttpSidecarSupervisor\n--idle-exit-s 300"| INK
    TUI -->|"SSE /v1/chat/completions & /v1/responses\n/v1/prefix-prewarm, /v1/workspace-context"| Q4
    DG -->|"POST /v1/systemone\nchoice / noul / score"| DEC
    CH -->|"Bearer OA token + USD credits"| FR
    FR --> TEE
    FR --> TPU
```

### Concrete Integration Seams in `openagents`

1. **Binary Provisioning, Nix ELF Patching & BEP-52 Swarm Model Store (`apps/psionic-code/src/chat/localPsionic.ts`, `packages/agent/src/sidecars/binaryResolver.ts`):**
   - `Psionic Code` resolves native sidecars (`psionic-qwen4-serve`, `psionic-nemochonk-serve`, `psionic-decision-serve`, `openagents-swarm`) via env overrides -> npm platform `optionalDependencies` (`@openagentsinc/psionic-code-<os>-<arch>/bin/`) -> `~/.openagents/bin/` -> SHA-256-verified fallback download from `OpenAgentsInc/psionic` release `v0.4.5`.
   - If `~/.openagents/bin/psionic-qwen4-serve --help` predates `--dflash2`, `ensureLocalPsionicServer` auto-upgrades `~/.openagents/bin/` from the pinned release (`localPsionic.ts#L1379-L1397`).
   - On Linux, `sanitizeLinuxElfFileInPlace` (`binaryResolver.ts#L151-L290`) rewrites Nix store `PT_INTERP` paths (`/nix/store/.../ld-linux-x86-64.so.2`) in-place to `/lib64/ld-linux-x86-64.so.2` and clears `/nix/store` `DT_RPATH`/`DT_RUNPATH` entries. *(As detailed in Gap `AC-03` below, it rewrites the ELF interpreter path but does **not** yet shim `glibc >= 2.38` symbol versions like `__isoc23_strtol` or `fmod@GLIBC_2.38`.)*
   - Base multi-shard GGUFs and companions (`PQ4A v35_L11_24` `86.28 MiB` surgical LoRA `sha256: 8872c9f5...`, `DFlash2`, `MTP`, `MMPROJ`) are fetched via `PsionicModelStore` + `openagents-swarm` (PirateFace/NostrFace 6-tracker BEP-52 swarm with zero-copy local Ollama/HF blob reuse).

2. **Detached CLI Sidecar Lifecycle vs. Desktop Idle-Exit Supervision (`localPsionic.ts#L1157-L1550`, `packages/agent/src/sidecars/supervisor.ts`):**
   - `Psionic Code` builds 4 ordered fallback launch plans (`optimal`: `--dflash2 <dir> --max-slots 1 --mmproj <f> --lora <f> --auto-prefix-cache` -> `compat` -> `minimal` -> `bare`), computes `QWEN4_LORA_VRAM_MB` (`>= 128 MiB` so tight `<4 GiB` free-VRAM hosts never fall back to a `64 MiB` SGMV pool and reject the `86.3 MiB` PQ4A adapter), stops any sibling heavy model on `:8093`/`:8095` to respect `/tmp/psionic-metal-heavy.lock`, and spawns `psionic-qwen4-serve` **detached (`detached: true`, `child.unref()`)** so the `24+ GiB` model stays warm across `psi` invocations.
   - To recover from stale or upgraded binaries on `:8093`, `localPsionic.ts` runs an external `lsof`/`ss` + `/proc/<pid>/exe` + `ps` inspection (`probeListeningProcessExecutable`), sends `SIGTERM` followed by a dummy `GET /health` to wake `accept()` under `SA_RESTART`, and escalates to `SIGKILL` after `2.5 s`.
   - Conversely, OpenAgents Desktop (`PsionicProcessSupervisor` in `supervisor.ts#L250-L277`) launches `psionic-inkling-serve` with `--idle-exit-s 300`, relying on idle timeout rather than parent-process death notification (`--parent-pid`).

3. **Prefix-Stable Prompting, Workspace AST Drafter & XML Tool Streaming (`apps/psionic-code/src/chat/provider.ts`, `packages/agent/src/providers/qwen4WorkspaceContext.ts`, `qwen4XmlToolCalls.ts`):**
   - System prompts split static instructions from per-workspace metadata at `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY` (`provider.ts#L155-L219`) to pin G1/G2/L3 prefix cache hits inside `psionic-qwen4-serve`.
   - Before/between turns, the harness posts to `psionic-qwen4-serve` sideband routes: `POST /v1/prefix-prewarm` and `POST /v1/workspace-context` (`<= 64 KiB` of stripped active `read`/`edit`/`write` files + Coax symbol tables `buildPsionicCoaxSymbols`), feeding `psionic-qwen4-serve`'s $O(1)$ 3/4-gram + AST speculative drafter and constrained decoder.
   - Streaming turns parse `psionic-qwen4-serve` prefill progress SSE frames (`prefill_done`, `prefill_total`, `prefill_tps`, `cached_tokens`) and normalize `<think>` + XML `<tool_call>` batches (`parallel_tool_calls=true`).
   - `provider.ts` and `responsesWire.ts` also support OpenAI `/v1/responses` SSE state machines, but against local `psionic-qwen4-serve` every turn currently replays full message history statelessly (`store: false`).

4. **System One Structured Control Plane (`apps/psionic-code/src/chat/decisionGate.ts`, `turnSystemOne.ts`, `packages/agent/src/providers/systemOneDecision.ts`):**
   - `Psionic Code` offloads 11 single-pass structured control decisions (`turn_briefing`, `tool_select`, `tool_safety`, `task_route`, `escalation`, `skill_select`, `compaction`, `goal_audit`, `verify_judge`, `monitor_signal`, `rsi_classify`) to `psionic-decision-serve` (`127.0.0.1:8094`, `NVIDIA-Nemotron-3.5-Decision-8B` via `POST /v1/systemone`), keeping PQ4A's `:8093` KV/prefix cache completely unperturbed and recording calibrated probabilities in `DecisionAuditStore` (`ATIF-v1.8`).

5. **PLE-Aware Memory Estimation & macOS Unified Memory Admission (`packages/agent/src/sidecars/hardwarePolicy.ts`, `memoryEstimator.ts`, `psionic/lib/qwen4/memory-budget.coax`, `psionic/lib/metal-guard.coax`):**
   - TypeScript sidecar planning mirrors `#authority` `memory-budget.coax`, separating GPU-resident trunk + QSA KV + recurrent GDN state + turbo tables from `38.15 GiB` CPU lazy-`mmap` Per-Layer Embeddings (PLE), while `metal-host.m` enforces `#authority` `metal-guard.coax` (`78%` unified RAM watermark, `35 GiB` `/System/Volumes/Data` swap cushion, `60%` `MTLResidencySet` pin cap, `/tmp/psionic-metal-heavy.lock`).

6. **Cloud Subagents & Confidential/TPU Fleet (`apps/psionic-code/src/chat/harnesses/psionicCloudHarness.ts`, `providerCloud.ts`):**
   - Cloud sessions and parallel subagents route exclusively through `https://openagents.com/api/v1` (enforcing OpenAgents USD credit budgets in `psionicCloudHarness.ts`), backed by `psionic-qwen4-conf.service` (`H100` TDX+CC & `RTX PRO 6000 Blackwell` SEV+CC with `--zdr`, salted prefix isolation, OACI PQ2/PQ3, and Seam-2 `<exec_call>`) and `psionic-qwen4-tpu-serve` / `deepseek-tpu-serve` on Cloud TPU `v5litepod-8` / `v6e-8`.

---

## Part III — Deep Technical Gap Analysis: `actual-cpp` vs. `~/work/psionic`

### 3.1 Apple Silicon Metal Backend (`ggml-metal` vs. `psionic/lib/qwen4/kernels*.coax` + `metal-host.m`)

- **Where `Psionic` is ahead:**
  - `metal-host.m` uses native macOS 26 **Metal 4 command submission** (`MTL4CommandQueue`, double-buffered `MTL4CommandAllocator`, `MTL4ArgumentTable`, `8 MiB` zero-copy shared argument rings, and `MTLResidencySet` bounded by `metal-guard.coax`), eliminating Metal 3 per-dispatch Objective-C encoder overhead (`ImpSetPSO` / `ImpM4SetAddr` cached IMPs).
  - On M5 (`kernels-m5-tensorops.coax`, `kernels-m5-decode.coax`), Psionic repacks `Q4_K` and `Q8_0` weights on GPU at load time into M5's native `int4b_format` (`q4k_repack_q4k_i4b`, `Q4S4`/`Q8S4`), selectively keeps the `14` edited `L11–L24` surgical LoRA layers in lossless `Q8S + Q8S4` while compressing the `26` unedited outer trunk layers to `Q4S4` (`-33.3%` trunk RAM, `madvise(MADV_DONTNEED)`), runs `WY-64` `simdgroup_half8x8` GDN prefill, and accelerates QSA block scoring by **`175×`** (`300 ms -> 1.6 ms` on `pp4096`).
- **Where `actual-cpp` exposes a `P0` opportunity for `Psionic`:**
  1. **Bitwise-Exact Power-of-Two Row-Scaled `f16` `matmul2d` (`mul_mm_q4kt.metal`):**
     - In `psionic-qwen4-serve` (`psionic/docs/serving/metal4-megagraph-wy-dflash2-benchmarks.md` §5.1), Psionic's M5 cooperative-tensor verify path (`QWEN4_M4_VERIFY_MM=2`) reaches **`35.94 ms/verify`**, **but is disabled by default (`QWEN4_M4_VERIFY_MM=0`, `41.26–42.33 ms/verify`)** because `BF16` vs. `Q8_1` activation rounding occasionally flips close 256-expert MoE router decisions across 40 layers.
     - `actual-cpp` (`mul_mm_q4kt.metal#L9-L95`) solved this exact numerical problem on M5: it measured that M5's relaxed-precision `matmul2d` truncates `f32` operands to `tf32` (`10`-bit mantissa, round-toward-zero: `as_type<uint4>(v) & 0xFFFFE000u`). Because `half` (`f16`) *also* has a `10`-bit mantissa, scaling an entire token row by $2^s$ (`s = clamp(16 - frexp_exp(amax), -100, 100)`) maps every normal `tf32` value **losslessly** into `f16` normal range `[2^15, 2^16)` (provided the row has no tiny nonzero values below $\text{amax} \cdot 2^{-30}$ or $2^{-100}$, and $\text{amax} < 2^{40}$). Multiplying the output row by $2^{-s}$ undoes the power-of-two factor with **zero mantissa rounding**, and if a 128-token tile contains an outlier dynamic-range row (`xf[m] = 1`), only that tile falls back to `f32`. Under `GGML_METAL_Q4KT_EXACT=1`, it halves activation bandwidth while remaining **100% bitwise identical** to the `f32` tensor op.
  2. **Lazy Compilation + On-Device Startup Self-Tests (`ggml_metal_device_init_q4kt` / `q8i` / `fa_tensor`):**
     - Rather than trusting Metal 4 beta shader compiler revisions blindly, `actual-cpp` compiles `mul_mm_q4kt.metal` and `mul_mm_q8i.metal` (including `kernel_mul_mm_q8i_map` checking `cD.get_capacity()` cooperative-tensor destination lane mappings!) lazily at device init and compares their output against the reference kernel on-device before flipping the dispatch flag on.
  3. **Wide `17..64`-Row Few-Row MMA on `M1`–`M4` & Command-Buffer Recovery:**
     - `actual-cpp` extends pre-M5 few-row MMA kernels from `16` up to `64` rows (`GGML_METAL_MMA_ROWS_MAX`) — directly relevant when `psionic-qwen4-serve` runs multi-slot (`4..8` slots × `8` `DFlash2` verify tokens = `32..64` rows) on M1–M4 Macs — and recovers cleanly from transient `MTLCommandBufferStatusError` (`test-metal-recover.cpp`).

### 3.2 NVIDIA CUDA Backend (`ggml-cuda` vs. `psionic/lib/qwen4/kernels-cuda.coax` + `kernels-sm120-nvfp4.coax`)

- **Where `Psionic` is ahead:**
  - On **RTX Blackwell `sm_120a`** (`RTX PRO 6000` / `RTX 5090`), Psionic natively executes Blackwell's 5th-gen Tensor Core block-scaled PTX instructions (`mma.sync.aligned.kind::mxf4nvf4.block_scale.scale_vec::4X.m16n8k64` for `4.5 bpw` `NVFP4` routed MoE experts + `mxf8f6f4` `8.25 bpw` `MXFP8` dense trunk projections with `0.00047 nats` KL), hardware `cvt.rn.satfinite.e2m1x2.f32`, Programmatic Dependent Launch (`griddepcontrol.wait` / `launch_dependents`), FlashAttention-4, `T=1..7` register-hoisted `nvfp4_gemv_small` / `moe_gu_small`, and bit-exact `SGMV` Multi-LoRA (`max_abs_err = 2e-6`). `actual-cpp` explicitly lacks `NVFP4`, `F8_E4M3`, and `BF16` in its few-row CUDA kernels (`README.md#L36-L38`).
  - On **Hopper `sm_90`** (`H100`), Psionic ships Round-8 `wgmma` + FA3 + `4-CTA/SM` cooperative `T=1` kernels (`20.97k tok/s` `pp4096`, `267.5 tok/s` `T=1`, `0 B` register spills).
- **Where `actual-cpp` exposes `P0`/`P1` opportunities for `Psionic`:**
  1. **First-Class NVIDIA `GB10` / DGX Spark (`sm_121`) Tuning (`gemm-ring-gate.h`, `tests/laya/README.md`):**
     - `GB10` (`sm_121`) is an integratedGrace-Blackwell desktop superchip sharing unified LPDDR5X with only a **24 MB L2 cache** (vs. `128 MB` L2 on discrete `sm_120`). `actual-cpp` (`gemm-ring-gate.h#L12-L67`) proved empirically that `sm_120`'s 256-token `mbarrier` ring threshold *loses* on `GB10` below `1,024` tokens (`Q8_0` SoA) / `512` tokens (`Q4_K`) because token-tile sweeps evict weight tiles from the 24 MB L2, and switches tile raster order (`weight-tile-fastest` for `K <= 8192`, `token-tile-fastest` above). It also handles `GB10` reporting as an *integrated* GPU (`GGML_BACKEND_DEVICE_TYPE_IGPU`) rather than discrete.
  2. **Zero-Repack In-Place `Q4_K` `int8` Prefill GEMM (`mmq-q4k-gemm.cu`):**
     - When running `Q4_K_M` GGUFs on Ampere/Ada (`sm_80`–`sm_89`) or on `sm_120`/`sm_121` in strict GGUF-parity mode (without `Q4_K -> NVFP4` requantization), `mmq-q4k-gemm.cu` streams 144-byte `Q4_K` superblocks (`9 × 16 B`, naturally 16-byte aligned!) straight via `cp.async.cg`, extracts both 32-element sub-block `m16n8k32` `A` fragments from a single `ldmatrix.x4` via nibble mask+shift, and evaluates the superblock min-term once per 256 K via a single `f16` `m16n8k8` MMA (`acc = RN(-dmin * t + acc)`).
  3. **CTA-Barrier-Free `mbarrier` Warp-Drifting Ring + Sanitizer-Clean Static Smem + Synthetic Warp-Stall Race Gate (`mmq-soa-gemm.cu#L82-L98`):**
     - Every thread signals `cp.async.mbarrier.arrive.noinc` on stage fill and releases its own reads at the next loop backedge (`empty` barrier), letting warps drift up to one stage apart without `__syncthreads()` or `ptxas`-elided `__syncwarp()`.
     - **Crucial PTX/tooling lesson:** `compute-sanitizer --tool racecheck` (CUDA 12.8–13.0) falsely flags RAW hazards if `mbarrier` objects live inside dynamic shared memory alongside `cp.async` payload bytes; placing the `2 × NS` `mbarrier`s in **static `__shared__`** memory eliminates all false positives. Furthermore, `GGML_CUDA_RING_DEBUG_STALL=1` injects deliberate single-warp `nanosleep`s before refill and after wait to deterministically catch any barrier-ordering bug in tests!

### 3.3 Continuous Batching, Speculative Policy & Multi-Slot KV Cache

- **Where `Psionic` is ahead:**
  - `#authority` `psionic/lib/serve-batch.coax` proves Start-Time Fair Queueing (`vt[c]` virtual time with exact integer `840` common-multiple weights) against a brute-force simulator, and `psionic/lib/spec-control.coax` (`ScController`) jointly selects `(source, K*)` across **5 heterogeneous drafters** (`none`, `ngram_lookup`, `mtp`, `dspark`, `dflash2`) over 6 concurrency buckets `N in 1..32`, keeping zero-compute `ngram_lookup` active even when GPU concurrency throttles neural drafters to `K* = 0`.
  - On Qwen4/TPU (`IE-18`), Psionic already ships `--think-budget` `\n</think>\n\n` graceful injection and `<30 ms` `POLLHUP` disconnect slot reclamation.
- **Where `actual-cpp` has sharper serving mechanics to fold into `serve-batch.coax` & `spec-control.coax`:**
  1. **Tail-First Prompt Finishing + Split Batch Views (`server-prefill-budget.h#L56-L71`):**
     - When a prefilling slot has `<= min(max(n_ubatch / 8, 4), 64)` prompt tokens remaining, `actual-server` places those tail tokens immediately after active decode tokens in `[0, n_head)` and runs a split view over `[0, n_head)` *before* long prompt chunks. Short prompts and nearly-done prefills emit their first token without waiting behind a `512`- or `2,048`-token prefill chunk of another request.
  2. **`min_chunk` Threshold Guard for Hybrid Recurrent Kernels (`server-prefill-budget.h#L12-L44`):**
     - On hybrid GDN/Mamba models (`Qwen4`, `Nemotron`), if remaining step budget `avail < min_chunk` (e.g. `< 64` tokens, the `WY-64` chunk size) and `remaining > avail`, slicing a tiny partial chunk forces the hybrid layer off its tensor-core chunked `WY-64` kernel onto the sequential recurrent path. `server_prefill_budget::grant()` defers that slot to the next step unless it is the *first* prompt chunk of the step (guaranteeing forward progress).
  3. **Exploration-Bounded Neighbor Probing + `N=1` Clock-Invariance (`server-spec-policy.h#L17-L54`):**
     - `Psionic`'s `spec-control.coax` updates `accept` and timing EMAs only for the currently chosen `K*`. If code density shifts (e.g., prose reasoning -> repetitive JSON/boilerplate), shorter or longer `K` values are never re-sampled unless `K*` degrades below their stale estimate. `actual-cpp` probes a neighboring `K` every `probe_every = 8` steps (and shorter `K` every `4`th probe), **capping cumulative expected token loss from probes at `probe_share = 0.005` (`0.5%` of total emitted tokens)**. Equally important: for **`N = 1` lone requests, `actual-cpp` pins draft length to the configured `K`** rather than letting wall-clock jitter alter batch sizes (which would make greedy single-stream outputs non-deterministic across runs due to batch-size-dependent FP rounding!).
  4. **Parallel Multi-Slot Sampling (`common/sampling.cpp`, `test-sampler-multi.cpp`):**
     - Runs top-k/top-p/min-p/grammar/draft-verification across all active decode slots in parallel worker threads while preserving bit-exact per-slot sampler RNG state (`smpl_save` rollback clones).
  5. **Per-Sequence KV Block Ownership & Partial Query-Tile Mask Skipping (`src/llama-kv-cache.cpp`, `fattn-common.cuh`, `fa_aux.metal`):**
     - In multi-slot unified KV pools, `actual-cpp` tracks per-sequence block occupancy and scans only the active rows of partial query tiles (`GGML_METAL_FA_BLK_PART=1`), skipping KV blocks belonging purely to other slots or causal future positions.

### 3.4 Tokenization (`vendor/toks` + `llama-toks.cpp` vs. `psionic/lib/text/tokenizer.coax` + `qwen4-tokenizer.c`)

- **Where `Psionic` is ahead:**
  - `psionic/lib/text/tokenizer.coax` and `chat-encode.coax` / `tool-parse.coax` carry `#authority` `#test` and `#forall` proofs over segment-gated special-token isolation (ordinary user/tool text can *never* inject `<|im_start|>`, Harmony controls, or XML tool boundaries) and streaming `<think>` / `<tool_call>` state machines.
- **Where `actual-cpp` (`toks` v0.3.4) is ahead:**
  - `actual-computer/toks` (`vendor/toks/`, Apache-2.0) is a tour-de-force C11 tokenizer library: **zero heap allocations, syscalls, locks, or recursion after load**, thread-local bounded scratch (`t_scratch`), certified `32 KiB` streaming cut-points (`ACI_TOKS_CHUNK_BYTES`) so arbitrarily huge files encode in bounded L1/L2 memory without quadratic blowup (compare commit `2e004207` where `psionic-decision-serve` had to add `ND_BPE_PIECE_CHUNK = 512`), and hand-written NEON/AVX2 kernels (`src/arch/`, `src/core/k1_c.c`..`k6_c.c`, `tiktoken.c`, `unigram.c`, `wp_scan.c`).
  - `src/llama-toks.cpp` adds a **two-key safety lock** before trusting a fast tokenizer on any GGUF:
    1. **64-bit FNV-1a metadata fingerprint (`llama_toks_fingerprint`):** hashes `pre` name + every token's byte string + every token's `llama_token_attr` class + every BPE merge rule in order (`k_verified[]`).
    2. **Load-time canary probe check:** tokenizes tricky probe strings (contractions `'ll 've 'Smore`, CRLF/tabs/indented C++, floats/URLs, special-token literals) through *both* `toks` and the reference/golden ids at model load, silently falling back if a single ID diverges.

### 3.5 Decision Models (`LLM_ARCH_LAYA` vs. `psionic-decision-serve`)

- **`actual-cpp` (`tools/laya/`, `tests/laya/README.md`):** Adapts `convaiinnovations/laya-multilingual` (`mmBERT-base` encoder + transformer decision/scorer/action heads, `F16` only because `Q8_0` exceeded `0.1` scorer-logit tolerance, capped at `1–4` questions, `2–20` options, `1,024` tokens/question, `64 KiB` body), mapping requests awkwardly onto `/v1/chat/completions` JSON strings.
- **`Psionic` (`psionic-decision-serve`, `psionic/lib/decision-*.coax`, `systemOneDecision.ts`):** Runs `NVIDIA-Nemotron-3.5-Decision-8B` natively in zero-Python C11 + `#authority` Coax on Metal 4 (`W8A8 INT8` `matmul2d` + FlashAttention in **`< 150 ms`**), CUDA (`NVFP4` / `FP8`), and CPU, supporting `POST /v1/systemone` natively with 3 attention-mask layouts (`state_sees_no_questions`, `state_sees_own_question`, `state_sees_all_questions`), up to `512` questions and `256` options per pass, `Q8_0`/`Q4_0`/`NVFP4` quantization, and integrated `Psionic Code` `DecisionAuditStore` receipts.
- **Verdict:** `Psionic` is a full generation ahead here. The only `laya` practice worth keeping (which `Psionic` already mirrors in `decision-calibration.coax`) is explicit dual reporting of type-specific `confidence` alongside raw `max_option_probability` (`answer_confidence`) and strict rejection of uncalibrated quantization recipes.

### 3.6 Server Contract, `/v1/responses` Statefulness & OS Lifecycle

1. **Linux Sidecar `glibc` Symbol Compatibility (`actual-glibc-compat.c` vs. `binaryResolver.ts`):**
   - `Psionic Code` ships prebuilt Linux x64 sidecars (`psionic-sidecar-v0.4.5-linux-x64.tar.gz`) built in Nix environments and patches the ELF `PT_INTERP` via `sanitizeLinuxElfFileInPlace`.
   - **Critical gap:** When GCC/Clang compiles against `glibc >= 2.38` headers (standard in recent Nixpkgs and Ubuntu 24.04), `_GNU_SOURCE` silently redirects `strtol`/`strtoll`/`strtoul`/`strtoull`/`sscanf` to `__isoc23_*` symbols, links `fmod`/`fmodf` against `@GLIBC_2.38`, and may reference `arc4random@GLIBC_2.36`. Running that patched ELF on **Ubuntu 22.04 LTS (`glibc 2.35`)** or enterprise RHEL 9 (`glibc 2.34`) fails immediately at launch with `version 'GLIBC_2.38' not found`. `actual-cpp` solves this cleanly in `121` lines of C (`tools/server/actual-glibc-compat.c` + `-Wl,--wrap=fmod,--wrap=fmodf`).
2. **Parent-PID Lifecycle Supervision (`actual-parent.cpp` vs. `localPsionic.ts` / `supervisor.ts`):**
   - `actual-server --parent-pid <PID>` watches its spawning daemon and exits immediately if the daemon crashes or is `SIGKILL`ed, preventing orphaned `30+ GiB` GPU allocations.
   - In `openagents`, CLI `psi` intentionally detaches `:8093` across invocations, **but** Desktop (`OpenAgents.app` -> `psionic-inkling-serve` / `psionic-qwen4-serve`), `psi` background daemon (`src/daemon/server.ts`), `psi acp` (`src/modes/acp.ts`), and `psionic-decision-serve` (`:8094`) all benefit directly from `--parent-pid` so a `SIGKILL`ed parent immediately releases `/tmp/psionic-metal-heavy.lock` and VRAM instead of stranding `24–40 GiB` for up to `300 s`.
3. **Bounded Stateful `/v1/responses` & `/v1/responses/compact` (`actual-responses.cpp`):**
   - `psionic-qwen4-serve` currently treats `/v1/responses` as a stateless request translator (`convert_responses_request` in `qwen4-serve.c#L2336`), forcing `Psionic Code` (`responsesWire.ts`) to re-serialize and transmit the entire multi-turn conversation + tool outputs + reasoning items on every round-trip. Over Tailscale split-inference (`tailnet_direct` / `e2ee_tunnel` in `qwen4WorkspaceContext.ts`), a 60-step coding trajectory re-transmits tens of megabytes of redundant JSON.
   - `actual-cpp` implements a clean **bounded in-memory response store** (`--responses-store-mib 64`, max `1,024` entries, `1 h` idle TTL, expanding `previous_response_id` and `item_reference` server-side) plus `/v1/responses/compact`.

---

## Part IV — What We Should Take & Learn: Prioritized Engineering Plan

We should **never** replace `Psionic`'s Coax `#authority` architecture or import `ggml` C++ abstractions. Instead, we should harvest the following **10 concrete algorithms and systems mechanisms** into `~/work/psionic` and `openagents`, ordered by ROI:

### Tier `P0` — Immediate Speed, Accuracy & Portability Wins

#### `AC-01` ([`psionic#1275`](https://github.com/OpenAgentsInc/psionic/issues/1275)) — Bit-Exact Power-of-Two Row-Scaled `f16` `matmul2d` + Startup Self-Test on Apple M5
- **Where:** `psionic/lib/qwen4/kernels-m5-tensorops.coax`, `psionic/platform/qwen4-metal.c`, `psionic/platform/inkling-metal.c`.
- **What to build:**
  1. Implement `q4k_cvt_tf32_scaled_f16` (`#authority`-checked scalar math in Coax + Metal 4 kernel): per token row $m$, compute $\text{amax} = \max_j |x_{m,j}|$, choose $s = \text{clamp}(16 - e, -100, 100)$ where $\text{amax} \in [2^{e-1}, 2^e)$, mask `f32` to `tf32` (`bits & 0xFFFFE000u`), write `half(ldexp(tf32(x), s))`, store row undo factor $2^{-s}$, and set `row_fallback_f32[m] = 1` iff non-finite, $e > 40$, or any nonzero $|x| < \max(\text{amax} \cdot 2^{-30}, 2^{-100})$.
  2. Multiply `matmul2d` `f32` accumulators by $2^{-s}$ in the epilogue (falling back per-tile to `f32` when `any(row_fallback_f32)`).
  3. Run a `<= 2 ms` **on-device startup self-test** at `qwen4_metal` init comparing `matmul2d` (`f16` row-scaled and `int8`/`int4b`) against the reference simdgroup kernel, enabling `QWEN4_M4_VERIFY_MM` **by default** whenever bit-exactness holds (`~41.8 ms -> ~35.9 ms/verify`, **`+16%` faster local `DFlash2` coding decode** with `0` MoE router flips).

#### `AC-02` ([`psionic#1276`](https://github.com/OpenAgentsInc/psionic/issues/1276)) — NVIDIA `GB10` (`sm_121`, DGX Spark) Hardware Profile & In-Place `Q4_K` `int8` `mbarrier` Ring
- **Where:** `psionic/lib/qwen4/hw-policy.coax`, `psionic/lib/qwen4/kernels-cuda.coax`, `psionic/platform/qwen4-cuda.c`, `packages/agent/src/sidecars/hardwarePolicy.ts`.
- **What to build:**
  1. Detect `cc == 1210` (`sm_121`, `GB10`) and unified/integrated CUDA memory (`cuDeviceGetAttribute(CU_DEVICE_ATTRIBUTE_INTEGRATED)`): treat host+GPU RAM as unified in `memory-budget.coax` / `hardwarePolicy.ts` (just like Apple Silicon, never double-counting host margins or pretending CPU layer offload frees unified LPDDR5X).
  2. Add L2-size-aware tile rasterization and `mbarrier`-ring minimum-token gates in `hw-policy.coax` (`>= 1,024` tokens for `Q8_0` / `>= 512` for `Q4_K` on `GB10`'s `24 MiB` L2 vs. `>= 256` on `sm_120`'s `128 MiB` L2).
  3. For non-`NVFP4` (`sm_80`–`sm_89` Ada/Ampere and `GB10` strict-`Q4_K_M` mode), adopt the zero-repack `144 B` `cp.async.cg` + single-`ldmatrix.x4` nibble-mask/shift `m16n8k32` `int8` GEMM + superblock `f16` min-MMA epilogue, placing `mbarrier`s in **static `__shared__` memory** and adding a `PSIONIC_CUDA_RING_DEBUG_STALL=1` warp-sleep race check to `qwen4-cuda` tests.

#### `AC-03` ([`openagents#14851`](https://github.com/OpenAgentsInc/openagents/issues/14851)) — Portable Linux `glibc >= 2.34` Sidecar Compatibility Shim
- **Where:** `psionic/platform/linux-glibc-compat.c`, linked into `qwen4-cuda-build.sh`, `inkling-cuda-build.sh`, `nemochonk-cuda-build.sh`, `decision-build.sh`, and `runtime/local/swarm-build.sh`.
- **What to build:**
  1. Compile a tiny clean-room C17 TU with `-U_GNU_SOURCE` providing weak C99-forwarding definitions for `__isoc23_strtol`, `__isoc23_strtoll`, `__isoc23_strtoul`, `__isoc23_strtoull`, and `__isoc23_sscanf`, plus a `getrandom(2)`-backed weak `arc4random` and `.symver` + `-Wl,--wrap=fmod,--wrap=fmodf` bound to `GLIBC_2.2.5` (`x86_64`) / `GLIBC_2.17` (`aarch64`).
  2. Add an ELF symbol-version audit (`objdump -T <bin> | rg 'GLIBC_2\.(3[6-9]|[4-9])'`) to the `psionic-sidecar-*-linux-x64.tar.gz` release gate alongside `sanitizeLinuxElfFileInPlace`, guaranteeing `npx psionic-code` works out-of-the-box on Ubuntu 22.04 LTS, Debian 12, RHEL 9, and Arch alike.

---

### Tier `P1` — High-Leverage Serving, Supervision, Tokenizer & Wire Upgrades

#### `AC-04` ([`openagents#14852`](https://github.com/OpenAgentsInc/openagents/issues/14852)) — `--parent-pid <PID>` Zero-Orphan Watchdog Across All Psionic Sidecars
- **Where:** `psionic/platform/` (`qwen4-serve.c`, `inkling-serve.c`, `nemochonk-serve.c`, `decision-serve.c`), `packages/agent/src/sidecars/supervisor.ts`, `apps/psionic-code/src/modes/acp.ts`, `apps/psionic-code/src/daemon/server.ts`.
- **What to build:**
  - Add `--parent-pid <PID>` using `kqueue` (`EVFILT_PROC`, `NOTE_EXIT`) on macOS, `pidfd_open` / `poll` (with `kill(pid, 0)` fallback) on Linux, and `OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject` on Windows so parent death triggers immediate clean shutdown, releasing `/tmp/psionic-metal-heavy.lock` and multi-GiB GPU allocations in `< 50 ms`.
  - Pass `--parent-pid ${process.pid}` whenever Desktop (`OpenAgents.app`), `psi` daemon, `psi acp`, or `psionic-decision-serve` spawns a child sidecar, while preserving detached persistence (`no --parent-pid`) for standalone interactive `psi` TUI restarts.

#### `AC-05` ([`psionic#1277`](https://github.com/OpenAgentsInc/psionic/issues/1277)) — `#authority` GGUF Tokenizer Fingerprinting, Load-Time Canary Gate & Bounded-Chunk SIMD BPE
- **Where:** `psionic/lib/qwen4/gguf-admit.coax`, `psionic/lib/tokenizer-families.coax`, `psionic/platform/qwen4-tokenizer.c`, `psionic/platform/decision-serve.c`.
- **What to build:**
  1. Add `gguf_vocab_fingerprint` (`64`-bit FNV-1a over `tokenizer.ggml.pre`, all token bytes, token attribute classes, and merge list) + a 6-string load-time canary self-check to `gguf-admit.coax` so fine-tuned or community-repacked GGUFs with subtle normalizer/added-token drift (`space_to_metaspace`, NFC vs. raw) are caught immediately at load rather than silently corrupting tool-call tokens.
  2. Adopt `toks`'s certified `32 KiB` pre-tokenizer boundary chunking + thread-local zero-alloc scratch arena across `qwen4-tokenizer.c` and `decision-serve.c`, eliminating heap churn and worst-case long-file tokenization latency when `Psionic Code` ingests large tool outputs or repo diffs. *(Note: `actual-computer/toks` is Apache-2.0 — compatible with `OpenAgentsInc/psionic`'s Apache-2.0 license with `NOTICE` attribution if we ever want broad 16-family GGUF vocabulary coverage, though keeping Coax `#authority` special-token segment isolation on top remains mandatory.)*

#### `AC-06` ([`psionic#1278`](https://github.com/OpenAgentsInc/psionic/issues/1278)) — Tail-First Prompt Finishing, `WY-GDN` `min_chunk` Guard, Bounded Speculation Probing & `N=1` Clock-Invariance
- **Where:** `psionic/lib/serve-batch.coax`, `psionic/lib/spec-control.coax`, `psionic/platform/batch-scheduler.c`, `psionic/platform/qwen4-serve.c`.
- **What to build (with `0` surviving Coax mutants):**
  1. **`serve-batch.coax`:** Prioritize prompts with `remaining <= min(max(ubatch / 8, 4), 64)` into a leading sub-view right after active decode tokens so short/finishing turns emit TTFT immediately ahead of long background prefills; enforce `min_chunk = 64` when `used > 0` on hybrid `WY-64` GDN models so partial tail slices never accidentally drop onto sequential recurrent kernels.
  2. **`spec-control.coax`:** Add periodic neighbor/short-`K` probing (`probe_every = 8`) gated by a cumulative `probe_share <= 0.005` (`0.5%`) token-cost budget so unvisited draft lengths stay calibrated across prose-to-code phase transitions, **and** lock `N = 1` single-slot neural draft length to a clock-invariant deterministic schedule so `temperature = 0` single-user runs remain bit-reproducible regardless of system load jitter.
  3. **`qwen4-serve.c` / `batch-scheduler.c`:** Parallelize multi-slot CPU sampler + grammar mask application across slots on `C >= 4` cloud TEE serving (`oa-conf-h100-*`, `oa-conf-g4-*`).

#### `AC-07` ([`psionic#1279`](https://github.com/OpenAgentsInc/psionic/issues/1279)) — Multi-Slot Shared KV Per-Sequence Block Masks & Wide `17..64`-Row Metal MMA Verify
- **Where:** `psionic/lib/qwen4/attention.coax`, `psionic/lib/qwen4/kernels.coax`, `psionic/platform/qwen4-metal.c`, `psionic/platform/qwen4-cuda.c`.
- **What to build:**
  1. Track per-slot KV block ownership bitmaps in multi-slot mode (`--max-slots > 1`) and scan active query rows in partial attention tiles so FlashAttention / QSA skips blocks owned by other slots or masked causal tails.
  2. Extend M1–M4 Metal few-row simdgroup MMA tiles from `<= 16` up to `64` rows (and add row-list KV gather for `head_dim = 256` long caches on M3 Ultra workstations).

#### `AC-08` ([`openagents#14853`](https://github.com/OpenAgentsInc/openagents/issues/14853)) — `--zdr`-Safe Bounded `/v1/responses` Chaining (`previous_response_id`) & `/v1/responses/compact`
- **Where:** `psionic/lib/responses/`, `psionic/platform/qwen4-serve.c`, `apps/psionic-code/src/chat/responsesWire.ts`, `apps/psionic-code/src/chat/provider.ts`.
- **What to build:**
  1. Add an opt-in bounded in-memory response ring (`--responses-store-mib 64`, `<= 1,024` entries, `1 h` TTL, **automatically forced to `0` / disabled whenever `--zdr` is set**) to `psionic-qwen4-serve`, supporting `previous_response_id` delta appends and `/v1/responses/compact` coupled directly to `psionic-qwen4-serve`'s G1/G2 prefix cache slots.
  2. Update `Psionic Code`'s `responsesWire.ts` to chain `previous_response_id` when connected to a local or Tailscale `psionic-qwen4-serve` instance that advertises `responses_store: true` in `/props`, cutting multi-turn JSON wire payloads over Tailscale/loopback from $O(T \cdot L)$ to $O(\Delta L)$ per tool step.

---

### Tier `P2` — Resilience & Lifecycle Hardening

#### `AC-09` ([`psionic#1280`](https://github.com/OpenAgentsInc/psionic/issues/1280)) — Metal Command-Queue Fault Recovery & Capped Pinned-Host DMA Staging
- **Where:** `psionic/platform/metal-host.m`, `psionic/platform/cuda-cc-worker.c`, `psionic/platform/l3-cache.c`.
- **What to build:**
  1. In `metal-host.m`, when `MTLCommandBufferStatusError` occurs (e.g., macOS background GPU watchdog timeout under heavy desktop compositing), tear down and recreate `m4_queue` / `m4_alloc` / `m4_cb` cleanly, fail only the in-flight HTTP request, and keep the `24+ GiB` resident weight buffers alive instead of aborting the server process.
  2. Pre-fault host state buffers before device-to-host copies and account bounded page-locked staging buffers strictly inside `--cache-ram` / host memory budgets (`44ab838eb`, `70517057`).

#### `AC-10` ([`psionic#1281`](https://github.com/OpenAgentsInc/psionic/issues/1281)) — GPU Weight-Lifecycle & Mutation Stress Harness (`test-cuda-weight-lifecycle` Pattern)
- **Where:** `psionic/tests/` & `psionic/tools/oa-qual-gate.coax`.
- **What to build:**
  - Add a standalone `--pressure` lifecycle gate modeled on `actual-cpp`'s `test-cuda-weight-lifecycle.cpp`: exercise CUDA graph / Metal 4 argument-ring replay across dynamic `SGMV` LoRA hot-swaps, width transitions (`T=1` decode <-> `T=8` `DFlash2` verify <-> `T=4096` prefill), slot clones, and near-ceiling VRAM pressure with zero numerical drift and `0 B` leaks.

---

## Part V — Explicit Non-Goals (What NOT to Copy from `actual-cpp`)

1. **Do NOT adopt `ggml` or C++ runtime layers:** `Psionic`'s competitive moat is zero-Python `#authority` Coax -> C/Metal 4/PTX/StableHLO with formal mutation coverage (`0` surviving mutants) and zero runtime graph-builder bloat.
2. **Do NOT port `LLM_ARCH_LAYA` (`tools/laya/`):** `Psionic`'s `psionic-decision-serve` (`NVIDIA-Nemotron-3.5-Decision-8B`, `<150 ms` Metal 4 W8A8 INT8, CUDA NVFP4, 3 attention layouts, 512 questions) strictly dominates `laya`'s F16-only `mmBERT-base` encoder (`1–4` questions, `1,024` tokens).
3. **Do NOT replace `sm_120a` `NVFP4`/`MXFP8` with `actual-cpp`'s `mmq-few.cu`:** `actual-cpp` explicitly lacks `NVFP4`, `FP8`, and `BF16` few-row kernels on CUDA; `Psionic`'s `kernels-sm120-nvfp4.coax` (`mxf4nvf4` + `mxf8f6f4` + PDL + `SGMV`) is substantially faster and higher-capacity (`18.67 GiB` repacked 35B weights) on discrete RTX Blackwell GPUs. Use `AC-02`'s in-place `Q4_K` `int8` path strictly as the non-`NVFP4` (`sm_80`–`sm_89` / `GB10` / zero-repack) complement.
4. **Do NOT turn `Psionic` into a 60-model legacy zoo:** Keep `Psionic` ruthlessly focused on roofline-optimal execution, surgical post-training, and confidential/TPU serving for the frontier open-weight families that power `Psionic Code`, OpenAgents Desktop, and the OpenAgents Cloud/Swarm network.
