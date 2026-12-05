# Specification: Psionic Inkling 2 Mini Support in OpenAgents Electron Desktop

**Date:** 2026-11-30  
**Status:** Proposed specification & engineering evaluation  
**Baseline:** `origin/main` `41921cb6fc`  
**Scope:** `apps/desktop/`, `web/src/opencode/`, `web/src/client/BareApp.ts`, `psionic/platform/inkling-*`, `psionic/platform/cuda-host.c`, `coax/lib/agent/desktop/local-model.coax`  
**Related Docs:**
- [OpenAgents Electron Desktop README](../../apps/desktop/README.md)
- [OpenAgents v1.0 Specification (Legacy Swift/Coax Desktop)](openagents-v1-spec.md)
- [Ch. 271: Run Inkling 2 Mini in OpenAgents Desktop](../../books/psionic/ch271-run-inkling-2-mini-in-openagents-desktop.md)
- [Inkling 2 Mini Metal Engineering Report](../../psionic/docs/targets/inkling-metal-report.md)
- [Inkling 2 Mini on CUDA](../../psionic/docs/inkling-cuda.md)
- [Inky: Native Agent Harness for Inkling 2.0](../coder/inky-spec.md)
- [PirateFace Swarm Distribution Audit & Pure Coax BitTorrent v2 Roadmap (`#14370`)](../research/2026-12-04-pirateface-model-distribution-audit.md)

---

## 1. Executive Summary & Readiness Evaluation

OpenAgents Desktop has migrated from separate Swift/GTK4/Win32 Coax hosts (`apps/openagents-desktop/`) to a single cross-platform **Electron + `@effect/ui` + `@opencode/sdk/effect`** application (`apps/desktop/`). Today, `apps/desktop/` ships only cloud inference (`openagents.provider.neon` → `https://openagents.com/api/v1/inference`, hard-gated on WorkOS sign-in and cloud USD credits) and bundles zero native Psionic artifacts.

**Bottom-line engineering verdict:** Adding first-class local **Inkling 2 Mini** inference powered by **Psionic** to the Electron desktop app is **low-risk and high-leverage on Apple Silicon macOS (Phase 1)**, with a **solvable NVRTC packaging blocker on consumer Windows/Linux NVIDIA PCs (Phase 2)** and **six concrete harness/engine adaptations** required so Inkling 2 Mini performs at parity with `Inky`/`oa-worker` inside OpenCode v2's Effect runtime.

### What Already Exists vs. What Must Be Built

| Subsystem | Current State on `origin/main` (`41921cb6fc`) | Gap for Electron Desktop (`apps/desktop/`) |
| --- | --- | --- |
| **Psionic Inference Server (`psionic-inkling-serve`)** | Production-ready C11 HTTP/SSE server (`psionic/platform/inkling-serve.c`) on **Metal** (`inkling-metal.c`, Metal 4 on macOS 26 / Metal 3.1 on macOS 14–15) and **CUDA** (`inkling-cuda.c`, Linux x64/arm64 + Windows x64). Emits exact OpenAI SSE `delta.reasoning_content`, `delta.tool_calls`, `usage.{prompt,completion}_tokens_details`, supports all 21 GGML quants, GGUF LoRA, Maple Safetensors overlay, native DSpark (`mtp.safetensors`), client-disconnect abort, SWA prefix caching, and `--idle-exit-s 300`. | Needs `--probe-hw` JSON CLI mode (avoids native Node N-API GPU addons), `_NSGetExecutablePath()` fix in `default_kernels()` on macOS, and **precompiled multi-arch PTX** on CUDA so Windows/Linux users without the CUDA Toolkit do not fail with `PC_NO_NVRTC`. No Vulkan or CPU server backend exists yet. |
| **Electron Packaging & Signing** | `apps/desktop/electron-builder.config.ts` bundles JS/CSS/icons only (`out/**/*`). Hardened Runtime + Apple notarization + GCS release publishing already work (`publish-gcs-release.sh`). | Must compile/stage `psionic-inkling-serve` + kernels into `extraResources` (`psionic/`) per OS/arch, sign the macOS helper with Developer ID + Hardened Runtime before DMG/ZIP/notarization, and add `< 2–3 MB` to installer size. |
| **Local Model Manager & Server Supervisor** | Implemented only in Swift (`apps/openagents-desktop/LocalModels.swift`, `Window+Dialogs.swift`) and C (`host-main.c`), governed by `#authority coax/lib/agent/desktop/local-model.coax`. | Must build pure Node 24 TypeScript equivalents in `apps/desktop/src/main/psionic/` (zero native addons, zero `/usr/bin/curl` dependency) that share the exact `~/.openagents/models/<id>/` directory and `manifest.json` schema so existing downloads work immediately without re-downloading 17.63 GB. |
| **OpenCode v2 Provider & Agent Engine** | `web/src/opencode/OpenAgentsEngine.ts` registers only `openagents.provider.neon` (`@opencode/ai/providers/openai-compatible`). Hard-requires WorkOS auth in `desktop.ts` and `OpenAgentsEngine.ts`. | Add `openagents.provider.psionic` (`psionicProviderPlugin.ts`) with dynamic loopback URL routing, lazy server boot/prewarm, Inkling sampling (`temp=0.6`, avoiding `0.0` greedy loops), text-only multimodal stripping, `$0.00` accounting, and idle-exit restart retry. |
| **Hillclimbed Harness (`oaWorkerHarnessPlugin.ts`)** | Tuned for 1M-context cloud Gemini 4 Neon (`providerID: "openagents"`, `contextWindowTokens: 200_000`, `40 KB` tool spill cap, hardcoded `"Gemini 4 Neon"` identity, aggressive `4 KB` local obs-mask threshold). | Must extend provider scope to `"psionic"`, parameterize model identity, add a compact `< 2.2 KB` Inkling system prompt, scale spill/compaction budgets to `8K/16K/32K`, and gate obs-masking near context pressure (`> 65%`) to preserve 90–99% Psionic KV/shortconv prefix cache hits. |
| **Desktop UI (`BareApp.ts`)** | Clean full-pane Settings (`4c37fd35b8`) with `Default Model` select; corner model dropdown dropped on Electron (`0d3319c192`). Shared with Web, iOS, and Android. | Add `Inkling 2 Mini (Local · $0)` to Electron's `Default Model` list, add an Electron-only `Local Models (Psionic)` card in Settings (download/pause/resume/verify/variant/server status), warmup status chip in chat, and text-only image attachment guard—without leaking desktop UI onto Web/iOS/Android. |

---

## 2. Architecture Overview

```mermaid
flowchart TB
  subgraph Renderer["Electron Renderer (BareApp.ts · @effect/ui)"]
    Settings["Settings > Default Model & Local Models (Psionic)"]
    Chat["Chat Composer & Transcript"]
  end

  subgraph Main["Electron Main Process (apps/desktop/src/main/)"]
    IPC["desktop.ts (OA_IPC.IDE_INVOKE / MESSAGE / EVENT)"]
    Store["psionic/store.ts\n(Node fetch Range DL + SHA-256 + manifest.json)"]
    Hw["psionic/hardware.ts\n(--probe-hw + os.totalmem + statfsSync)"]
    Sup["psionic/supervisor.ts\n(port 18794..18857, prewarm, /health, quit cleanup)"]
    Engine["OpenAgentsEngine (@opencode/sdk/effect)"]
    NeonPlug["openagents.provider.neon\n(Cloud /api/v1/inference)"]
    PsioPlug["openagents.provider.psionic\n(Loopback /v1/chat/completions)"]
    Harness["openagents.worker.harness\n(32K SWA-aware local profile)"]
  end

  subgraph Sidecar["Bundled Native Sidecar (resources/psionic/)"]
    Serve["psionic-inkling-serve(.exe)\n+ inkling-kernels.{metal,ptx,cu}"]
    Weights["~/.openagents/models/<variant>/\n(*.gguf, optional --lora, mtp.safetensors)"]
  end

  Settings <--> IPC
  Chat <--> IPC
  IPC --> Store
  IPC --> Hw
  IPC --> Sup
  IPC --> Engine
  Engine --> NeonPlug
  Engine --> PsioPlug
  Engine --> Harness
  PsioPlug -- "ensureReady() -> http://127.0.0.1:<port>/v1/chat/completions" --> Sup
  PsioPlug -- "OpenAI SSE (reasoning_content + tool_calls)" --> Serve
  Sup -- "spawn / /health / SIGTERM" --> Serve
  Hw -- "--probe-hw" --> Serve
  Serve -- "mmap / ReadFile" --> Weights
```

### Design Invariants (Non-Negotiable)

1. **Zero breaking changes to Web, iOS, or Android:** `web/src/client/BareApp.ts` and `web/src/opencode/OpenAgentsEngine.ts` are shared across Desktop, Web, iOS, and Android. Psionic provider registration is opt-in via `OpenAgentsEngineOptions`, and all Local Model management UI is gated on `data-desktop-host="electron"` + capability presence.
2. **Disk & manifest compatibility with legacy Desktop:** Weights, partial downloads, and `manifest.json` MUST remain in `~/.openagents/models/<variant-id>/` (`%USERPROFILE%\.openagents\models\<variant-id>\` on Windows) using the exact `LocalModelManifest` JSON schema defined in `coax/lib/agent/desktop/local-model.coax`. Users upgrading from `apps/openagents-desktop/` never re-download 17.63 GB.
3. **Coax-emitted GPU kernels only:** Shipped inference uses only Psionic's Coax-emitted kernels (`coax metal-compute`, `coax cuda`) and Coax-emitted JSON schema FSM (`json-schema.coax`) — zero `llama-server`, zero cuBLAS/cuDNN, and zero Electron `node_modules` native GPU addons.
4. **Honest hardware gating & `$0.00` local accounting:** Unsupported hardware is refused before download with an actionable explanation and cloud fallback (`Gemini 4 Neon`). Local turns record `$0.00` USD cost and never trigger credit-claim or 402 paywall banners.
5. **No UI regression on pruned Electron chrome:** Respect commits `4c37fd35b8` and `0d3319c192` — keep `ENABLE_IDE_WORKBENCH_UI = false` and do not re-add the top-right corner model dropdown that overlapped Windows titlebar controls.

---

## 3. Platform & Hardware Support Matrix

`apps/desktop/script/utils.ts` defines six Electron packaging targets. Based on direct inspection of `psionic/platform/`, `metal-host.m`, `cuda-host.c`, and `coax/lib/agent/desktop/local-model.coax`:

| Target (`OA_TARGET`) | Psionic Backend | Bundled Sidecar Files (`resources/psionic/`) | Hardware Floor | Supported Quants & Overlays | Release Tier |
| --- | --- | --- | --- | --- | --- |
| `darwin-arm64` | **Psionic Metal** (Metal 4 on macOS 26+; Metal 3.1 on macOS 14–15) | `psionic-inkling-serve` (~260 KB) + `inkling-kernels.metal` (~1.4 MB) | Apple Silicon (`arm64`), macOS 14.0+, ≥ 32 GB RAM for Official `IQ4_NL` (down to 12 GB for `AD-IQ2_M` / 16 GB `AD-IQ3_S` / 24 GB `AD-Q4_K`) | All 21 GGML quant types via `ink_dv_ggml`, GGUF LoRA, Maple Safetensors overlay, DSpark `mtp.safetensors` | **P0 (Phase 1)** |
| `win32-x64` | **Psionic CUDA** (`nvcuda.dll` + precompiled PTX) | `psionic-inkling-serve.exe` (~300 KB) + `inkling-kernels-cuda-*.ptx` (~1.5 MB) + optional `.cu` | NVIDIA GPU, ≥ 8 GB VRAM (`sm_80+` Ampere/Ada/Hopper/Blackwell for Tensor Core MMA; `sm_70/75` falls back to scalar/table path), 16 GB+ host RAM for expert streaming | All 21 GGML types (repacked on-load to Q8_0/IQ4_NL), GGUF LoRA, Maple Safetensors, FP8 E4M3 KV auto-fit in 16 GB VRAM at 32K ctx, DSpark `mtp.safetensors` | **P1 (Phase 2)** |
| `linux-x64` | **Psionic CUDA** (`libcuda.so.1` + precompiled PTX) | `psionic-inkling-serve` (~280 KB) + `inkling-kernels-cuda-*.ptx` + optional `.cu` | Same as `win32-x64` | Same as `win32-x64` | **P1 (Phase 2)** |
| `linux-arm64` | **Psionic CUDA** (DGX Spark / Jetson / Grace Hopper) | `psionic-inkling-serve` + `inkling-kernels-cuda-*.ptx` | NVIDIA ARM64 CUDA driver, ≥ 8 GB VRAM/unified | Same as `linux-x64` | **P2 (Phase 2)** |
| `darwin-x64` | None (Intel Mac) | *None* | Unsupported (`LM_HW_INTEL_MAC`) | Cloud only (`Gemini 4 Neon`) | Graceful decline |
| `win32-arm64` | None (Qualcomm/ARM Windows) | *None* | Unsupported (`LM_HW_NO_GPU`) | Cloud only (`Gemini 4 Neon`) | Graceful decline |
| AMD / Intel GPU & CPU-only | None today (`inkling-vulkan.c` / CPU server do not exist) | *None* | Unsupported (`LM_HW_NO_GPU`) | Cloud only (`Gemini 4 Neon`) until future Vulkan/CPU server | Out of scope (Phase 5+) |

### Critical Deployment Finding: The Windows & Linux NVRTC Blocker

Inspection of `psionic/platform/cuda-host.c:183-220` and `350-402` reveals a major consumer-deployment blocker for Electron on Windows and Linux:

- `cuda-host.c` loads the CUDA Driver API (`nvcuda.dll` / `libcuda.so.1`), which **is** shipped with every NVIDIA display driver.
- However, on a cold PTX cache miss, `pc_compile()` calls `load_nvrtc()` looking for `nvrtc64_130_0.dll` / `nvrtc64_120_0.dll` (Windows) or `libnvrtc.so.13` / `libnvrtc.so.12` (Linux).
- **NVIDIA GeForce Game Ready / Studio display drivers do NOT install NVRTC.** On any consumer Windows or Ubuntu machine without the multi-gigabyte CUDA Toolkit installed, `psionic-inkling-serve` will immediately exit with `PC_NO_NVRTC: no NVRTC library: set PSIONIC_NVRTC or CUDA_PATH`.

**Recommended Solution (Zero Proprietary DLLs, ~1.5 MB):**
1. At release/build time (on our Nix/CUDA build host), compile Coax-emitted `inkling-kernels-cuda.cu` to forward-compatible **PTX** (`nvcc -ptx` or `nvrtc` offline tool) targeting key virtual architectures: `compute_75` (Turing fallback), `compute_80` (Ampere RTX 30xx / A100), `compute_89` (Ada RTX 40xx), `compute_90` (Hopper), and `compute_100`/`compute_120` (Blackwell RTX 50xx / DGX Spark) — or a compact multi-PTX bundle indexed by SM version.
2. Extend `cuda-host.c`'s `pc_compile()` to accept a `.ptx` file (or `.ptxb` multi-arch bundle) directly via `cuModuleLoadDataEx()`, bypassing `load_nvrtc()` completely! NVIDIA's driver (`nvcuda.dll` / `libcuda.so.1`) natively JIT-compiles PTX to exact GPU SASS and caches it in its own driver compute cache (`%LOCALAPPDATA%\NVIDIA\DXCache` / `~/.nv/ComputeCache`).
3. Keep `.cu` + NVRTC as the fast local-development path when developers edit `kernels-cuda.coax`.

*(Alternative rejected for GA: bundling NVIDIA's redistributable `nvrtc64_120_0.dll` + `nvrtc-builtins64_12x.dll` adds ~45–70 MB uncompressed to Windows/Linux installers and introduces NVIDIA EULA redistribution coupling inside an Apache-2.0 Electron package. It may be used only as an internal dev fallback prior to PTX precompilation.)*

---

## 4. Required Psionic Runtime Upgrades (`psionic/platform/`)

`psionic-inkling-serve` is already ~95% wire-compatible with `@opencode/ai/providers/openai-compatible`. Four small, surgical C changes make it a clean Electron sidecar across macOS, Linux, and Windows:

### 4.1 Add `--probe-hw` CLI Flag (`inkling-serve.c`, `inkling-metal.c`, `inkling-cuda.c`)

Electron main process is pure Node/TypeScript and should **not** compile or load native N-API addons just to query `MTLCreateSystemDefaultDevice()` or `nvcuda.dll`. Adding a fast (~20 ms, zero weight-loading) `--probe-hw` flag to `psionic-inkling-serve` gives Electron authoritative hardware detection using the exact driver probe the server itself uses:

```json
{
  "ok": true,
  "backend": "psionic-metal",
  "device_name": "Apple M4 Max",
  "unified_memory": true,
  "system_ram_mb": 65536,
  "working_set_mb": 49152,
  "apple_family": 9,
  "gpu_vram_total_mb": 0,
  "gpu_vram_free_mb": 0,
  "sm_major": 0,
  "sm_minor": 0,
  "has_nvrtc": false,
  "has_ptx": false,
  "recommended_ctx": 32768,
  "error": ""
}
```

On CUDA hosts without an NVIDIA driver (`pc_open` returns `PC_ABSENT`), `--probe-hw` exits `0` with `{"ok":false,"backend":"none","error":"no NVIDIA GPU: no CUDA driver library"}` so Electron cleanly maps it to `unsupported_hardware`.

### 4.2 Fix macOS Executable Path Resolution in `default_kernels()` (`inkling-serve.c:3772`)

Today `default_kernels()` uses `readlink("/proc/self/exe", ...)` on POSIX, which does not exist on macOS and falls back to `argv[0]`. Add `#ifdef __APPLE__` `_NSGetExecutablePath()` so invoking `psionic-inkling-serve` without `--kernels` reliably resolves sibling `inkling-kernels.metal` inside `Contents/Resources/psionic/` even when launched via relative path or symlink.

### 4.3 Precompiled PTX Loading in `cuda-host.c`

In `pc_compile()` (`psionic/platform/cuda-host.c:350`):
- Detect when `source` begins with PTX header (`.version ` / `//`) or a multi-arch PTX index file (`.ptxb`), select the highest SM target `<= (g.major * 10 + g.minor)` compatible with the GPU, and call `cuModuleLoadDataEx()` directly without invoking `load_nvrtc()`.
- Retain the existing `ptx-v1-*` disk cache and NVRTC fallback when given raw `.cu` source.

### 4.4 OpenCode v2 OpenAI-Compatible Wire Verification

Verified against `psionic/platform/inkling-serve.c` and `web/src/tests/OpenCodeEngine.test.ts`:

| Wire Feature | `@opencode/ai/providers/openai-compatible` Expectation | `psionic-inkling-serve` Current Status | Action Required |
| --- | --- | --- | --- |
| Endpoint | `POST <baseURL>/chat/completions` (`baseURL = http://127.0.0.1:<port>/v1`) | `POST /v1/chat/completions` (`inkling-serve.c:3756`) | **Ready** (set `baseURL` to `.../v1`) |
| Streamed reasoning | `choices[0].delta.reasoning_content` | Emitted verbatim (`inkling-serve.c:2248, 2273`) | **Ready** |
| Streamed text | `choices[0].delta.content` | Emitted verbatim (`inkling-serve.c:2249, 2273`) | **Ready** |
| Streamed tool calls | `choices[0].delta.tool_calls[{index, id, type, function:{name, arguments}}]` + `finish_reason: "tool_calls"` | Emitted incrementally (`inkling-serve.c:1988, 2037, 3162`) | **Ready** (verify multi-tool calls in 1 turn via live test) |
| Usage telemetry | Final SSE chunk with `choices: []` + `usage` (`prompt_tokens`, `completion_tokens`, `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens`) | Emitted unconditionally at end of SSE (`inkling-serve.c:3210`) | **Ready** |
| Origin / Host checks | Electron main uses Node `fetch` (no `Origin` header, `Host: 127.0.0.1:<port>`); `openagents://` also whitelisted | Allowed (`inkling-serve.c:299-335`) | **Ready** |
| Tool error channel | OpenCode sends tool errors as `role: "tool"` text; Psionic parses optional `"is_error": true` for `<|content_tool_error|>` | Supported (`inkling-serve.c:999, 1539`) | Enhance `http.request` hook to tag error tool outputs if detectable |
| Multimodal rejection | Text-only model returns HTTP 400 `unsupported_media_type` on images (`inkling-serve.c:2364`) | Hard 400 | Strip inline media in `psionicProviderPlugin` `http.request` hook + block/warn in UI |
| Max request body | Default `--max-body-mb 4` (`inkling-serve.c:3815`) | 4 MB (~1M chars, fine for 32K ctx) | Pass `--max-body-mb 8` for safety margin |
| Concurrency | Serialized via `sv->sess_mu` mutex (`inkling-serve.c:2418`); `/health` reports `"busy": true/false` | Single GPU session, queues safely | Document: background tasks (`/btw` or compaction) serialize behind active turn; cancel previous turn cleanly on abort |
| `/health` engine check | Must recognize BOTH `"psionic-metal"` and `"psionic-cuda"` | Returns `"engine": "psionic-metal"` or `"psionic-cuda"`, `"model"`, `"lora_file"`, `"ctx"`, `"busy"` | Supervisor must check `engine === "psionic-metal" \|\| engine === "psionic-cuda"` (fixing legacy Swift's hardcoded `"psionic-metal"` check) |

---

## 5. Electron Main-Process Psionic Subsystem (`apps/desktop/src/main/psionic/`)

Add a self-contained, zero-native-addon TypeScript subsystem under `apps/desktop/src/main/psionic/`:

### 5.1 File Layout

```text
apps/desktop/src/main/psionic/
  catalog.ts       # Pinned Inkling 2 Mini variant catalog + optional DSpark mtp.safetensors spec
  hardware.ts      # Hardware probe (--probe-hw + os.totalmem + fs.statfsSync) & policy verdicts
  store.ts         # ~/.openagents/models/<id>/ manager, Node fetch Range downloader, SHA-256 verifier, manifest.json
  supervisor.ts    # psionic-inkling-serve process lifecycle, port scan/reuse, /health polling, logs, quit cleanup
  index.ts         # Facade wiring store + hardware + supervisor + event emitter for desktop.ts
  psionic.test.ts  # Unit + mock-HTTP + real-file verification tests (vitest)
```

### 5.2 Model Catalog (`catalog.ts`)

Mirror the exact variant IDs, filenames, expected sizes, SHA-256 digests, RAM floors, and base-model dependencies from `apps/openagents-desktop/LocalModels.swift` and `coax/lib/agent/desktop/local-model.coax`:

| Variant ID | Display Label | Format | Size | Min Mac RAM / CUDA VRAM | Pinned SHA-256 / Notes |
| --- | --- | --- | ---: | --- | --- |
| `inkling-2-mini` | Official IQ4_NL | `IQ4_NL` GGUF | 17.63 GB (`17,627,940,768` B) | 32 GB Mac / 8 GB CUDA | `cbdf3fa9...2a81af4` (official base) |
| `inkling-2-mini-uncensored-lora` | Uncensored LoRA | GGUF LoRA overlay on `inkling-2-mini` | 43.8 MB + base | 32 GB Mac / 8 GB CUDA | `42914b85...4808f12` (auto-chains base DL) |
| `inkling-2-mini-uncensored-maple` | Uncensored (Maple) | BF16 Safetensors attn overlay (`httpRangeEnd`) | 2.29 GB + base | 32 GB Mac / 8 GB CUDA | `de1ab65c...1e03fe` (`Range: bytes=0-2287385183`) |
| `inkling-2-mini-uncensored-q4k` | Uncensored AD-Q4_K | `AD-Q4_K` GGUF | 16.53 GB | 24 GB Mac / 8 GB CUDA | `36e99f1f...8d4c955f` |
| `inkling-2-mini-uncensored-iq3s` | Uncensored AD-IQ3_S | `AD-IQ3_S` GGUF | 13.34 GB | 16 GB Mac / 8 GB CUDA | `23a8e679...159f892` |
| `inkling-2-mini-uncensored-iq2m` | Uncensored AD-IQ2_M | `AD-IQ2_M` GGUF | 8.67 GB | 12 GB Mac / 8 GB CUDA | `fca99d48...71fa2cd` |
| `inkling-2-mini-abliterated-mix16g` | Abliterated Mix-16G | `Mix-16G` GGUF (HF gated) | 15.72 GB | 24 GB Mac / 8 GB CUDA | Requires HF token |
| `inkling-2-mini-abliterated-mix12g` | Abliterated Mix-12G | `Mix-12G` GGUF (HF gated) | 11.63 GB | 16 GB Mac / 8 GB CUDA | Requires HF token |
| `inkling-2-mini-custom` | Custom Local `.gguf` | Imported GGUF v3 | User file | 12 GB Mac / 8 GB CUDA | Validates GGUF v3 magic + `inkling2_loop` arch |

**Optional Companion Artifact — DSpark Speculative Drafter (`mtp.safetensors`):**
- `psionic-inkling-serve` automatically detects `~/.openagents/models/inkling-2-mini/mtp.safetensors` (640 MB BF16 draft head from `thinkingmachines/Inkling-2-Mini`) and enables bit-exact DSpark speculative decoding (`1.81–1.93×` on Metal 4, `1.6–2.6×` on CUDA RTX 4080) with Cascade per-request gating.
- Expose a **Fast Decode (DSpark, +640 MB)** toggle in Settings (default recommended ON for ≥ 32 GB Macs and ≥ 16 GB CUDA GPUs) that downloads and SHA-256-verifies `mtp.safetensors` alongside the base checkpoint.

**Default Variant Recommendation:**
- Default to **`inkling-2-mini` (Official IQ4_NL)** on ≥ 32 GB Macs and ≥ 8 GB CUDA GPUs for clean v1 predictability (with smaller quants auto-recommended on 12–24 GB Macs: `AD-Q4_K` at 24 GB, `AD-IQ3_S` at 16 GB, `AD-IQ2_M` at 12 GB). *(See §10 Open Decision #2 regarding Official vs. Uncensored LoRA default.)*

### 5.3 Hardware Probing & Policy Parity (`hardware.ts`)

- Locate sidecar binary via resolution order:
  1. `process.env["OA_PSIONIC_BIN"]` (dev/test override)
  2. `path.join(process.resourcesPath, "psionic", exeName)` (packaged Electron app)
  3. Repo dev path (`psionic/build/<exeName>`) when `!app.isPackaged`
  4. `~/.openagents/bin/<exeName>` (manual developer install)
- Invoke `execFile(bin, ["--probe-hw"], { timeout: 5000 })` once at startup (cached, refreshable).
- Query free disk space on `~/.openagents/models/` via `fs.statfsSync()` (Node 24 native, cross-platform POSIX + Windows).
- Evaluate hardware admission and context window using the exact policy rules of `coax/lib/agent/desktop/local-model.coax`:
  - macOS: requires `arm64` + Metal + `systemRamGb >= variant.minRamGb`. Recommended `--ctx`: `32768` (≥ 32 GB), `16384` (24 GB), `8192` (12–16 GB).
  - Linux / Windows: requires CUDA + `gpuVramGb >= 8` (and warns if `systemRamGb < 24` when VRAM `< 16 GB` since MoE experts stream from host RAM). Recommended `--ctx`: `32768` (≥ 12 GB VRAM), `16384` (8–11 GB VRAM).

### 5.4 Resumable Downloader & Verified Store (`store.ts`)

Implement in pure Node 24 TypeScript (eliminating OS-specific `/usr/bin/curl` fragility on Windows):

- **Resumable HTTP Range downloads:**
  - Read existing `<file>.part` byte offset `cur`.
  - Send `Range: bytes=${cur}-${entry.httpRangeEnd ?? ""}` via Node `fetch` with `AbortController` and exponential retry (3 attempts on transient socket/5xx errors).
  - Verify server returns `206 Partial Content` (if `cur > 0`) or `200 OK` (if `cur === 0`, truncating `.part`).
  - Stream response chunks to `fs.createWriteStream(partPath, { flags: cur > 0 ? "a" : "w" })`.
  - Emit throttled progress events every 250 ms (`downloadedBytes`, `expectedBytes`, `pct`, `bytesPerSec` EMA, `etaSeconds`).
  - Support **Pause** (abort fetch, keep `.part`), **Resume**, and **Cancel** (abort fetch, delete `.part`).
  - For LoRA / Maple overlays whose `baseVariantId` (`inkling-2-mini`) is not yet verified, download and verify the base first, then automatically chain the overlay download.
- **Streaming SHA-256 verification:**
  - Compute SHA-256 asynchronously via `fs.createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })` piped into `crypto.createHash("sha256")` (never blocks Electron UI/IPC event loop; reports `verifyPct` 0..100).
  - On digest match: atomically `fs.renameSync(partPath, weightsPath)`, stat final `mtime` + `size`, and atomically write `manifest.json` matching `LocalModelManifest`:
    ```json
    {
      "model_id": "inkling-2-mini",
      "weights": "Inkling-2-Mini-IQ4_NL.gguf",
      "bytes": 17627940768,
      "sha256": "cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4",
      "mtime": 1764500000,
      "verified": true,
      "loops": 3,
      "verified_at": 1764500005
    }
    ```
  - On mismatch: delete corrupt `.part` (or refuse pre-existing corrupt file) and surface an explicit checksum mismatch error.
- **HF Token handling:** Store optional Hugging Face read token using Electron `safeStorage.encryptString()` in `desktop.db` (falling back to reading `~/.openagents/hf-token` or `~/.cache/huggingface/token` read-only for CLI interop). Never log token values or pass them via CLI `argv`.
- **Custom `.gguf` import:** Open native `dialog.showOpenDialog` (`.gguf` filter), validate GGUF v3 header magic (`GGUF`, version `3`) and architecture metadata before computing SHA-256 and writing `manifest.json` (offer symlink or copy into `~/.openagents/models/inkling-2-mini-custom/`).
- **Safe removal:** Refuse `deleteVariant()` while `engine.isTurnActive()` is true on a local model or while a download/verify is active; stop `PsionicServerSupervisor` before unlinking files.

### 5.5 Process Supervisor (`supervisor.ts`)

`PsionicServerSupervisor` manages `psionic-inkling-serve` lifecycle cleanly inside Electron's main process:

- **State machine:** `idle | starting | ready(port, engine, ctx, modelFile, loraFile) | failed(error)`.
- **Port reuse & conflict avoidance:**
  1. Check `OA_INKLING_PORT` if explicitly set.
  2. Otherwise check recorded `~/.openagents/run/inkling-serve.port` and default `18794` via `GET /health` (1 s timeout).
     - If `status === "ok"` and `engine` is `"psionic-metal"` or `"psionic-cuda"` and `(model, lora_file)` match the active variant → **reuse running server** (instant warm attach!).
     - If a different variant is running on our recorded port → cleanly terminate the recorded PID first to avoid double-allocating 17+ GB of unified memory / VRAM.
  3. Otherwise scan `18794..18857` using `net.createServer()` bind probe to pick a free `127.0.0.1` port.
- **Spawn contract:**
  ```text
  psionic-inkling-serve
    --model <activeModelPath>
    --kernels <bundledKernelsPath>
    --model-id <activeVariantId>
    --host 127.0.0.1
    --port <port>
    --ctx <ctxTokens>
    --idle-exit-s 300
    --max-body-mb 8
    [--lora <activeLoraOrMaplePath>]
  ```
  - Redirect `stdout` and `stderr` to `~/.openagents/logs/psionic-inkling-serve.log` (truncated per launch; tail exposed in Settings + `ideExportDiagnostics` bundle!).
  - On Windows: pass `windowsHide: true` so no console window flashes.
  - Record PID and port in `~/.openagents/run/inkling-serve.{pid,port}` (`0o700` dir on POSIX).
- **Readiness & crash handling:**
  - Single-flight `ensureReady()` deduplicates concurrent callers (prewarm + first prompt).
  - Poll `GET /health` every 200 ms up to 60 s (covers cold Metal shader compile / CUDA PTX JIT + 17.6 GB weight load + warmup); abort immediately if child exits early and attach last 5 lines of `psionic-inkling-serve.log` to the error state.
  - Listen for unexpected exit (`code`, `signal`): if `--idle-exit-s 300` clean exit (`code === 0`), transition cleanly to `idle` (not `failed`!) so the next prompt seamlessly re-boots the server.
- **Prewarm & Quit:**
  - On desktop boot (or when user switches `selectedModel` to local), if weights are verified and `prefs.localModelPrewarm` is true, call `prewarm()` asynchronously after `rendererAssetsServed` (never blocking Electron window first paint!).
  - On `app.on("before-quit")` in `apps/desktop/src/main/desktop.ts`: call `await psionic.stop()` (send `SIGTERM`, wait up to 3 s, escalate to `SIGKILL`; on Windows `child.kill()` / `taskkill /PID <pid> /T /F`), preventing orphaned 17 GB GPU processes after app quit.

---

## 6. OpenCode v2 Engine & Harness Integration (`web/src/opencode/`)

### 6.1 New Provider Plugin: `web/src/opencode/psionicProviderPlugin.ts`

Create `createPsionicProviderPlugin(options)` (`id: "openagents.provider.psionic"`), mirroring the architecture of `neonProviderPlugin.ts`:

```ts
export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"

export interface PsionicProviderPluginOptions {
  /** Ensures local server is running and returns live loopback base URL (e.g. http://127.0.0.1:18794/v1). */
  readonly ensureServerBaseUrl: () => Promise<string>
  /** Forces a server restart after an unexpected disconnect / idle-exit race. */
  readonly restartServer?: (() => Promise<string>) | undefined
  /** Active context limit (8192 | 16384 | 32768) matching --ctx passed to psionic-inkling-serve. */
  readonly getContextLimit: () => number
  /** Active reasoning effort ("low" | "medium" | "high") and optional thinking token cap. */
  readonly getReasoningEffort?: (() => "low" | "medium" | "high") | undefined
  /** Active variant label for UI/diagnostics (e.g. "Inkling 2 Mini (Local · Official IQ4_NL)"). */
  readonly getModelDisplayName?: (() => string) | undefined
}
```

**Key behaviors inside `createPsionicProviderPlugin`:**
1. **Provider & Model registration (`ctx.provider.transform`):**
   - `providerID = "psionic"`, `name = "Psionic Local"`, `activation = "enabled"`, `package = "@opencode/ai/providers/openai-compatible"`.
   - Placeholder `settings: { baseURL: "http://127.0.0.1:18794/v1", apiKey: "psionic-local" }` (rewritten per request in `http.request` to the live supervised port).
   - Register `inkling-2-mini` (plus active variant alias if different) with:
     - `capabilities: { tools: true, reasoning: true, input: ["text"], output: ["text"] }`
     - `limit: { context: options.getContextLimit(), output: Math.min(8192, Math.floor(options.getContextLimit() / 4)) }`
     - `cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }`
2. **`http.request` hook (`{ providerID: "psionic" }`):**
   - Call `await options.ensureServerBaseUrl()` (blocks briefly if server is warming up or waking from `--idle-exit-s 300`; rejects with clear user-facing error if weights are missing or hardware is unsupported).
   - Rewrite request URL to `${liveBaseUrl}/chat/completions`, delete `authorization` header, and keep loopback-only (`127.0.0.1`).
   - Parse and normalize JSON request body:
     - **Fix greedy repetition loops:** If `temperature` is unset or `0` (unless `OA_PSIONIC_DETERMINISTIC=1`), set `temperature: 0.6`, `top_p: 0.95`, `top_k: 40` (per `docs/coder/inky-spec.md` §2.1 — `inkling-serve.c` defaults to `temperature: 0.0`, which traps a 3.4B-active MoE in verbatim loops!).
     - **Reasoning effort:** Set `reasoning_effort` from user preference (default `"medium"` → Inkling effort `0.7`) unless explicitly set.
     - **Multimodal safety guard:** If any message contains `image_url` / `input_image` / binary media parts (e.g., after switching mid-thread from Gemini 4 Neon), replace those parts with `{ type: "text", text: "[Image attachment omitted: local Inkling 2 Mini is text-only]" }` so `inkling-serve.c` never fails the turn with HTTP 400 `unsupported_media_type`.
     - **Prefix cache stability:** Do NOT mutate tool declaration ordering or inject volatile timestamps; preserve `reasoning_content` on assistant messages so `inkling-serve.c`'s SWA prefix cache hits 90–99% across tool turns.
3. **`retry` hook (`{ providerID: "psionic" }`):**
   - Never retry HTTP `400` (`context_length_exceeded`, `unsupported_media_type`, malformed schema).
   - On connection refused / reset (`status === undefined` or `502/503`, e.g., race with `--idle-exit-s 300`), invoke `restartServer()` once and retry after 250 ms; stop after `attempt >= 2`.

### 6.2 `OpenAgentsEngine.ts` Updates

1. **`parseModelRef()` (`web/src/opencode/OpenAgentsEngine.ts:202`):**
   - Route `"local"`, `"oa:local"`, `"inkling"`, `"inkling-2-mini"`, `"inkling-2-mini-*"`, and `"psionic/*"` to `Model.Ref.make({ providerID: Provider.ID.make("psionic"), id: Model.ID.make("inkling-2-mini") })`.
2. **Optional `psionic` option on `OpenAgentsEngineOptions`:**
   - Only Electron Desktop (and local tests) pass `psionic: PsionicProviderPluginOptions`; Cloud / Vercel / Web / iOS omit it, so `OpenAgentsEngine` stays zero-overhead and unchanged in cloud sandboxes.
3. **Auth bypass for local provider (`OpenAgentsEngine.ts:916, 1257` & `desktop.ts:887`):**
   - Compute `const targetRef = parseModelRef(opts?.model ?? this.selectedModel)`.
   - Skip the `requireAuth && !this.authHeader` refusal when `targetRef.providerID === PSIONIC_PROVIDER_ID`!
   - When signed in, Convex sync continues syncing local Inkling turns to the user's conversation history seamlessly (with `$0.00` usage); when offline or signed out, local turns persist cleanly in OpenCode's local SQLite `opencode.db` and skip Convex sync without error.
4. **Provider-neutral error fallback (`OpenAgentsEngine.ts:803`):**
   - Replace hardcoded `"Gemini 4 Neon request failed."` with provider-aware `"${activeModelLabel} request failed."` and surface specific local diagnostics (e.g., context overflow, server startup failure).

### 6.3 Required `oaWorkerHarnessPlugin.ts` & `oaHarnessCore.ts` Adaptations for 32K Local Inkling

Plugging Inkling 2 Mini into the current Neon-tuned `oaWorkerHarnessPlugin` without adaptation will silently degrade coding quality and speed due to **six concrete mismatches** found in `web/src/opencode/oaWorkerHarnessPlugin.ts` and `oaHarnessCore.ts`:

| # | Current Code | Failure Mode on Inkling 2 Mini | Required Fix |
| --- | --- | --- | --- |
| 1 | `oaWorkerHarnessPlugin.ts:888-891` filters `context` and `compaction` hooks strictly to `providerID: "openagents"` | Inkling (`providerID: "psionic"`) gets **zero** system prompt, **zero** Compact-Bench compaction, and **zero** MemTrace | Accept `providerIDs?: ReadonlyArray<string>` (default `["openagents", "psionic"]`) and inspect `event.model.providerID` (or active session model) inside hooks |
| 2 | `oaHarnessCore.ts:250` hardcodes `"powered by Gemini 4 Neon."` | Model identity confusion when running Inkling 2 Mini | Parameterize `modelIdentity` (`"Inkling 2 Mini (Local · Psionic)"` vs `"Gemini 4 Neon"`) |
| 3 | Full Neon system prompt + multi-repo + git snapshot + 4 memory tools + MCP schemas + `MAX_TOOL_RESULT_CHARS_FOR_SPILL = 40_000` (`oaWorkerHarnessPlugin.ts:94`) | A single 40 KB tool output (~10K tokens) consumes > 30% of Inkling's 32K window (and > 100% of an 8K window on 16 GB Macs!) and violates Inkling's **1,024-token SWA Local Recency Law** (`docs/coder/inky-spec.md` §2.1) | Add `buildCompactLocalCodingSystemPrompt()` (`< 2.2 KB`, orthogonal, zero contradictions, modeled on `coax/lib/inky/prompt.coax`); cap local tool spill dynamically: `8,000` chars at 32K ctx (`6,000` target), `4,000` at 16K, `2,500` at 8K |
| 4 | `oaHarnessCore.ts:140` defaults `contextWindowTokens: 200_000` | `planPostCompactRestore()` restores far too many file tokens after compaction, immediately overflowing 32K | Pass live `getContextWindowTokens(providerID)` (`32_768` / `16_384` / `8_192` for `"psionic"`) |
| 5 | `oaWorkerHarnessPlugin.ts:319-322` sets `isLocal = cacheCPct >= 100` → `keepM = 2`, `epochThresh = 4096` and mutates historical tool messages in place | **KV-cache thrash trap:** mutating an old tool result invalidates Psionic's KV + shortconv prefix cache, forcing a full cold re-prefill (costing 45–170 s on 8–16 GB CUDA streaming GPUs!) | For `"psionic"`, keep message history **strictly append-only** until estimated prompt tokens exceed **65% of `activeCtxTokens`**; only then run one epoch mask (or Compact-Bench handover) to reclaim a large contiguous budget |
| 6 | `oaWorkerHarnessPlugin.ts:967` `experimental.idle` FaithCheck retry runs on every session | Acceptable if kept bounded (`faithRetries < 1`), and helpful for 3.4B-active MoE hallucination prevention; verify it never triggers spurious retries on conversational non-coding replies | Keep `evaluateFaithCheckReply` enabled; verify on conversational Inkling turns in unit tests |

---

## 7. IPC, Persistence & Renderer UI (`apps/desktop/src/` & `web/src/client/BareApp.ts`)

### 7.1 SQLite Preferences (`apps/desktop/src/main/storage.ts`)

Extend `DesktopPrefs` (persisted in `~/.config/openagents/desktop.db` under `desktop.prefs`, backward-compatible defaults):

```ts
export interface DesktopPrefs {
  // existing fields...
  readonly selectedModel: string
  // new Psionic local-model fields:
  readonly localModelVariantId: string           // "" = auto-recommended for RAM/VRAM tier
  readonly localModelContextTokens: number       // 0 = auto (8192/16384/32768), else explicit override
  readonly localModelReasoningEffort: "low" | "medium" | "high"
  readonly localModelPrewarm: boolean            // default: true
  readonly localModelDsparkEnabled: boolean      // default: true on >=32 GB Mac / >=16 GB CUDA
}
```

### 7.2 Typed IPC Contract (`apps/desktop/src/shared/ipc.ts` & `desktop.ts`)

Expose local-model control through the existing `OA_IPC.IDE_INVOKE` request/response bus and live `OA_IPC.IDE_EVENT` push stream (zero new Electron preload globals needed):

**`ideInvoke` methods:**
- `localModelGetState`: returns full `LocalModelSnapshot` (`hardware`, `activeVariantId`, `variants[]` with per-variant status/bytes/sha/minRam, `download`, `verifyPct`, `dspark`, `server: { state, port, engine, ctx, modelFile, loraFile, error }`, `logPath`, `modelsRootDir`, `hfTokenConfigured`).
- `localModelSelectVariant({ variantId })`: switches active variant, updates `prefs`, restarts server if running.
- `localModelStartDownload({ variantId?, includeDspark? })`
- `localModelPauseDownload()` / `localModelCancelDownload()`
- `localModelVerify({ variantId? })`
- `localModelImportGguf()`: opens native `.gguf` file dialog and verifies/imports.
- `localModelDelete({ variantId })`: stops server if active, refuses if a local turn is in flight.
- `localModelSetHfToken({ token })` / `localModelClearHfToken()`
- `localModelServerStart()` / `localModelServerStop()` / `localModelServerRestart()`
- `localModelRevealDir()` / `localModelOpenLog()`

**`ideGetState` enrichment:**
- Include `localModel: LocalModelSnapshot` and append `{ id: "psionic/inkling-2-mini", name: "Inkling 2 Mini (Local · $0)", contextLimit: activeCtx, outputLimit: 8192, local: true, ready: isInstalledAndSupported }` to `models[]`.

**Live push events (`OA_IPC.IDE_EVENT`):**
- `{ kind: "local_model", snapshot: LocalModelSnapshot }` — emitted on hardware probe completion, download progress tick (250 ms throttled), SHA-256 verify progress, and server state changes (`idle → starting → ready / failed`).

### 7.3 Renderer UI (`web/src/client/BareApp.ts`)

Keep the Institute Noir monochrome surface clean and strictly consistent with commits `4c37fd35b8` and `0d3319c192`:

1. **Settings → Default Model (`BareApp.ts:2821`):**
   - Populates from `availableModels` synced via `ideGetState`.
   - On Electron, `Inkling 2 Mini (Local · $0)` appears directly in the `Default Model` `Select` alongside `Gemini 4 Neon` and other cloud models.
   - Selecting `Inkling 2 Mini (Local · $0)` before weights are downloaded keeps the selection visible and scrolls/highlights the `Local Models (Psionic)` card directly below with a one-click **Download Inkling 2 Mini (17.63 GB)** button.
2. **Settings → Local Models (Psionic) section (Electron-only, hidden on Web/iOS/Android):**
   - **Hardware row:** e.g. `Apple M4 Max · 64 GB unified · Psionic Metal 4` or `NVIDIA RTX 4080 · 16 GB VRAM · Psionic CUDA`, or an honest decline banner (`Requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM. Cloud models remain available.`).
   - **Variant picker & primary action:** Variant `Select` (showing size, RAM/VRAM floor, and `Ready` badge) + primary button (**Download**, **Pause**, **Resume**, **Verify SHA-256**, or **Delete**), plus live progress bar (`8.42 / 17.63 GB · 68.4 MB/s · ETA 2m 14s` or `Verifying SHA-256… 64%`).
   - **Runtime status row:** Live pill (`Idle`, `Loading model…`, `Running · Psionic Metal · 32K ctx · :18794`, or `Error` with **Retry** & **Open Log** buttons) + **Start / Stop** toggle.
   - **Collapsible Advanced drawer:** Context length (`Auto / 8K / 16K / 32K`), Reasoning effort (`Low / Medium / High`), Fast Decode DSpark toggle (`mtp.safetensors`, +640 MB), HF Token input (shown when a gated variant is selected), **Import Local `.gguf`…**, and **Reveal Models Folder**.
3. **Chat & Composer UX (`BareApp.ts`):**
   - **Warmup banner:** When `selectedModel` is local and `server.state === "starting"`, show a subtle inline status line (`Loading Inkling 2 Mini on Psionic Metal…`) above the composer; allow submitting immediately (the request waits on `ensureServerBaseUrl()` and transitions cleanly into streaming thoughts/reply once `/health` is green).
   - **Text-only media guard:** When `selectedModel` is local, disable the image-attach button with tooltip `"Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images."` and show a non-blocking toast if the user drops/pastes an image.
   - **Zero-credit UX:** When `selectedModel` is local, suppress starter-credit / low-balance warning banners and display `$0.00 (Local)` in usage/diagnostics.
   - **Optional Offline Mode (Phase 2b / Decision #1):** On the Electron login screen, if supported local hardware is detected (or local weights are already verified), optionally offer a secondary link `"Use Inkling 2 Mini locally without signing in"` that bypasses the WorkOS login wall and enters local-only chat backed by `opencode.db`.

---

## 8. Packaging, Codesigning, Notarization & Auto-Updates (`apps/desktop/`)

### 8.1 Build Pipeline Integration

1. **New helper script `apps/desktop/script/stage-psionic.ts`** (invoked by `apps/desktop/script/build.ts` unless `OA_SKIP_PSIONIC=1` is set for fast UI-only iteration):
   - Stages platform-appropriate sidecar into `apps/desktop/resources/psionic/<os>-<cpu>/` (gitignored):
     - `darwin-arm64`: runs `psionic/platform/inkling-build.sh` (using `coax/bin/coax` or `~/.cache/coax-release`) → copies `psionic-inkling-serve` (`0755`) + `inkling-kernels.metal`.
     - `linux-x64` / `linux-arm64`: runs `psionic/platform/inkling-cuda-build.sh` + PTX precompiler → copies `psionic-inkling-serve` (`0755`) + `inkling-kernels-cuda.ptxb` (+ `.cu`).
     - `win32-x64`: runs `TARGET=windows psionic/platform/inkling-cuda-build.sh` + PTX precompiler → copies `psionic-inkling-serve.exe` + `inkling-kernels-cuda.ptxb` (+ `.cu`).
     - `darwin-x64` / `win32-arm64`: writes an empty staging directory (no Psionic sidecar shipped).
   - Verifies staged binary architecture (`file` / Mach-O / PE / ELF header check) and non-zero kernel file before `electron-builder` runs.

2. **`apps/desktop/electron-builder.config.ts` updates:**
   - Add target-scoped `extraResources` (unpacked outside `app.asar` so the OS can `exec()` `psionic-inkling-serve` and `mmap`/read kernel files):
     ```ts
     extraResources: [
       {
         from: `resources/psionic/${target.os}-${target.cpu}`,
         to: "psionic",
         filter: ["**/*"]
       }
     ]
     ```
   - **macOS Hardened Runtime & Notarization (`afterPack` + `mac` config):**
     - `psionic-inkling-serve` is a standalone Mach-O executable inside `Contents/Resources/psionic/`. Apple notarization **requires** every nested Mach-O executable to be signed with the Developer ID Application certificate, `--options runtime`, and a secure timestamp!
     - Verify `electron-builder` / `@electron/osx-sign` signs `Contents/Resources/psionic/psionic-inkling-serve` automatically (or sign it explicitly with `codesign --force --options runtime --timestamp --entitlements resources/mac/entitlements.mac.plist --sign "$CSC_NAME"` inside `afterPack` when `CSC_NAME` is set).
     - `apps/desktop/publish-gcs-release.sh` already executes `codesign --verify --deep --strict --verbose=2 "$APP_DIR"` and `xcrun notarytool submit --wait`, which will enforce valid nested signing automatically.
   - **Bundled installer size delta:**
     - `darwin-arm64`: ~260 KB binary + ~1.4 MB Metal source (~450 KB compressed in DMG/ZIP).
     - `win32-x64` / `linux-x64`: ~300 KB binary + ~1.5–2.5 MB multi-arch PTX (~600 KB compressed in NSIS/AppImage/deb/rpm).
     - **Model weights (8.6–17.6 GB) are NEVER bundled in installers or auto-updates.** They live persistently in `~/.openagents/models/` across app auto-updates (`electron-updater`).
   - **Auto-update compatibility:** When `electron-updater` installs a new Electron Desktop version, the updated `psionic-inkling-serve` + kernels ship atomically inside the new app bundle; `metal-host.m` (`metal-*.binarchive`) and `cuda-host.c` (`ptx-v1-*`) hash the kernel source automatically, so shader/PTX caches invalidate cleanly on engine upgrades without corrupting user weights.

---

## 9. Phased Implementation Plan & Acceptance Gates

### Phase 0 — Psionic Sidecar Polish (`psionic/platform/`)
**Estimate:** 0.5–1 day
- [ ] Add `--probe-hw` JSON probe mode to `psionic/platform/inkling-serve.c` (using `pm_open` / `pc_open`).
- [ ] Fix `default_kernels()` on macOS with `_NSGetExecutablePath()`.
- [ ] Add unit/CLI test verifying `--probe-hw` output schema on Metal and CUDA (and clean `ok:false` when GPU absent).

### Phase 1 — Apple Silicon macOS End-to-End Integration (`darwin-arm64`)
**Estimate:** 3–4 days
- [ ] Implement `apps/desktop/src/main/psionic/{catalog,hardware,store,supervisor,index}.ts` + comprehensive Vitest suite (`psionic.test.ts`).
- [ ] Implement `web/src/opencode/psionicProviderPlugin.ts`, update `OpenAgentsEngine.ts` (`parseModelRef`, `psionic` plugin option, local auth bypass, error formatting), and add `web/src/tests/PsionicProvider.test.ts`.
- [ ] Update `web/src/opencode/oaWorkerHarnessPlugin.ts` & `oaHarnessCore.ts` for 32K local Inkling profile (provider filter, model identity, `< 2.2 KB` compact prompt, dynamic spill/context budgets, 65%-threshold KV-preserving obs-masking).
- [ ] Wire IPC & prefs in `apps/desktop/src/main/{desktop,storage}.ts` and `apps/desktop/src/shared/ipc.ts`.
- [ ] Add Settings `Default Model` local option + Electron-only `Local Models (Psionic)` card + composer warmup/text-only guards in `web/src/client/BareApp.ts` (+ `BareApp.test.ts` coverage ensuring Web/iOS/Android show zero desktop-only local controls).
- [ ] Wire `apps/desktop/script/stage-psionic.ts`, `electron-builder.config.ts` `extraResources`, and `OA_SMOKE_EXIT=1` sidecar check.

**Phase 1 Release Gate (Real End-to-End Verification on Apple Silicon Mac):**
1. `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test` — 100% green.
2. `pnpm --dir web test -- OpenCodeEngine PsionicProvider BareApp` — 100% green.
3. Build signed macOS bundle (`apps/desktop/publish-gcs-release.sh --version ... --dry-run`): `codesign --verify --deep --strict` passes on `OpenAgents.app` including `Contents/Resources/psionic/psionic-inkling-serve`.
4. `OA_SMOKE_EXIT=1` against the real packaged `.app` passes with `psionicProbeOk: true` and `psionicSidecarPresent: true`.
5. **Real user flow on real weights (`Inkling-2-Mini-IQ4_NL.gguf`):**
   - Fresh install detects existing `~/.openagents/models/inkling-2-mini/` (or downloads + verifies SHA-256 via UI), prewarms `psionic-inkling-serve`, streams real `thought` + real file-read/edit/bash tool calls + `reply` through `OpenAgentsEngine`, handles mid-turn Cancel/Interrupt (server aborts decode immediately), survives `--idle-exit-s 300` restart transparently, reports `$0.00` cost, and terminates `psionic-inkling-serve` cleanly on app quit (0 orphaned processes).
   - Run a coding benchmark slice (e.g., Dev-9 / Tier-2 coding tasks) through Electron's `OpenAgentsEngine` on real Inkling 2 Mini weights to confirm tool calling and KV prefix hit rate (`>= 85%` on multi-step tool turns) match `oa-worker` / `Inky`.

### Phase 2 — Windows x64 & Linux x64/arm64 NVIDIA CUDA Support
**Estimate:** 3–4 days
- [ ] Add offline multi-arch PTX build target (`inkling-kernels-cuda.ptxb` / `.ptx`) in `psionic/platform/inkling-cuda-build.sh` and direct PTX loading in `psionic/platform/cuda-host.c` (eliminating runtime NVRTC dependency on consumer PCs).
- [ ] Wire `stage-psionic.ts` + `electron-builder.config.ts` for `win32-x64`, `linux-x64`, and `linux-arm64`.
- [ ] Test Windows NSIS installer and Linux AppImage/deb on real NVIDIA RTX hardware **without CUDA Toolkit installed** (driver-only `nvcuda.dll` / `libcuda.so.1`), verifying 8 GB streaming and 16 GB 32K FP8-KV resident plans.
- [ ] Verify non-NVIDIA Windows/Linux machines and Intel Macs cleanly report unsupported hardware without crashing or flashing console windows.

### Phase 3 — Offline-First Local Mode & DSpark Fast-Decode Polish
**Estimate:** 1–2 days
- [ ] Enable optional signed-out / offline local chat path from Electron login screen (if approved in Decision #1), syncing to Convex only when authenticated.
- [ ] Ship 1-click DSpark `mtp.safetensors` (+640 MB) companion download & SHA-256 verification in `Local Models (Psionic)` Settings.
- [ ] Add real-time KV cache hit rate & tok/s readout in Diagnostics (`ideExportDiagnostics`) and optional subtle turn-info tooltip.

### Phase 4 — Hybrid System-One Offloading (Future Synergy, Non-Blocking)
- Expose Electron's running `PsionicServerSupervisor` (`127.0.0.1:<port>`) to `web/src/server/HybridOffloadRouter.ts` (`psionicLocalModels: true`) so cloud Gemini 4 Neon sessions can automatically offload lightweight tasks (conversation titling, `/btw` quick lookups, grep briefings, prompt suggestions) to local Inkling 2 Mini at `$0.00`.

---

## 10. Open Decisions for Owner Sign-Off

1. **Offline / Signed-Out Local Access:** Should users be able to use local Inkling 2 Mini in Electron Desktop **without** signing into WorkOS (with a `"Continue locally without signing in"` link on the login screen), or keep WorkOS sign-in required on first launch while allowing `$0.00` credit-free and offline subsequent turns?  
   *Recommendation:* Allow `$0.00` credit-free + cached-session offline turns in Phase 1, and add `"Continue locally (no account)"` in Phase 3 so users can download and run Inkling 2 Mini completely sovereignly.
2. **Default Local Variant on ≥ 32 GB Macs & ≥ 8 GB CUDA GPUs:** Legacy `LocalModels.swift` defaulted ≥ 32 GB Macs to `inkling-2-mini-uncensored-lora` (Official `IQ4_NL` + 43.8 MB LoRA). Should Electron Desktop default to **`inkling-2-mini` (Official `IQ4_NL`)** or **`inkling-2-mini-uncensored-lora`**?  
   *Recommendation:* Default to **`inkling-2-mini` (Official `IQ4_NL`)** for clean v1 provenance and single-file download, with `Uncensored LoRA` and smaller quants one click away in the Variant dropdown.
3. **DSpark (`mtp.safetensors`, +640 MB) Default:** Bundle into the default download flow (17.63 GB + 0.64 GB = 18.27 GB total for 1.8–2.6× faster code editing) or make it an opt-in toggle?  
   *Recommendation:* Enable by default on ≥ 32 GB Macs and ≥ 16 GB CUDA GPUs with a toggle to disable/remove.
4. **Vulkan / CPU Fallback Priority:** Today Psionic has no `inkling-vulkan.c` or production CPU `psionic-inkling-serve` backend, so AMD/Intel GPUs and Intel Macs route to Cloud `Gemini 4 Neon`. Confirm whether Vulkan/CPU Psionic inference stays out-of-scope for Electron v1.0.  
   *Recommendation:* Keep out of scope for v1.0; Metal (Apple Silicon) + CUDA (NVIDIA) cover the target local-compute hardware where Inkling 2 Mini achieves interactive coding speeds (`80–230 tok/s`).
