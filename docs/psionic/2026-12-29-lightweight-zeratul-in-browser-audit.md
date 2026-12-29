# Lightweight Zeratul in the Browser — Forensic Audit & Progressive WebGPU/WASM Blueprint

- **Date:** `2026-12-29`
- **Status:** Forensic Engineering Audit & Progressive Implementation Blueprint (`Waves B1–B5`)
- **Baseline:** `OpenAgentsInc/openagents` `origin/main` (`edac355a4d`), `OpenAgentsInc/coax` (`vendor/coax`), `OpenAgentsInc/psionic` (`vendor/psionic`)
- **Reviewed Conversation:** `cb806092-1de9-49b8-a3d4-0a64f3d04a15` (shipped `07ffb87b66` & `da09a738ff`: `@openagentsinc/coalesce-zeron-gpu` WebGPU runtime + `apps/zeratul-site` UNN 3-panel Coalesce/Effuse teaser)
- **Companion Specifications & Audits:**
  - [Zeratul Constrained Tool Selection & Classifier-First Action Architecture Audit (`#15164`, `#15166`, `#15167`)](./2026-12-29-zeratul-constrained-tool-selection-audit.md)
  - [Zeratul Standalone on iOS Spec (`Waves Z1–Z6`)](../mobile/2026-12-26-zeratul-standalone-ios-spec.md)
  - [Mobile Compressed Repo Pack (`OARP1`), CoW Workspace & 1-Request GitHub Sync Spec (`Waves R1–R4`)](../mobile/2026-12-26-mobile-compressed-repo-sandbox-spec.md)
  - [Fenix × Wanix × Tassadar Unified Execution Environment (`FTE-v1`)](./2026-12-26-fenix-wanix-tassadar-execution-env-spec.md)
  - [Zeratul System-One-First Co-Designed Agent Spec (`ZRT-01` → `ZRT-06`)](./2026-12-23-zeratul-system-one-agent-spec.md)
  - [Zealot 96M On-Device iPhone vs. M5 Max Speed Receipt](./2026-12-23-zealot-96m-iphone-vs-m5-max-speed-receipt.md)
  - [Modular Models & Stackable `ZCT1` Cartridges Reference](./2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md)

---

## 1. Executive Summary & Core Verdict

**The question:** Given the Pure-GPU WebGPU Zeratul site built in `cb806092-1de9-49b8-a3d4-0a64f3d04a15` (`apps/zeratul-site`) and the real offline 3-tier standalone Zeratul shipping in `apps/psionic-mobile`, **how do we load a genuinely lightweight, real Zeratul agent directly in the browser — without a `1.44 GB` cold download, without lying UI stubs, and without abandoning our `#authority` Coax / Psionic architecture?**

### Core Verdict (Five Ground-Truth Conclusions)

1. **`apps/zeratul-site` has a real Coax WebGPU UI, but zero real Zeratul inference today.**
   In `cb806092`, `07ffb87b66` and `da09a738ff` shipped an impressive WebGPU renderer (`@openagentsinc/coalesce-zeron-gpu` executing byte-for-byte Coax-compiled `zeron_ui.wgsl` + `zeron_glyph.wgsl` with a `1024×1024` R8 Psionic Sans/Mono glyph atlas). However, its interactive Composer calls `POST /api/zeratul/route-preview`, which executes `evaluateZeratulRoutePreview()` ([`apps/zeratul-site/src/shared/pageSchema.ts:45-87`](../../apps/zeratul-site/src/shared/pageSchema.ts)) — a hardcoded 4-branch TypeScript lookup table. Likewise, `apps/psionic-mobile/src/zealotBrowserFallback.ts` is purely a Vitest/dev mock with hardcoded `2.14 ms` / `68.4 ms` numbers and regex heuristics.
2. **Mobile (`apps/psionic-mobile` iOS) already proved lightweight Zeratul works — by shrinking the *context* and *grammar*, not just the weights.**
   Shipped iOS standalone Zeratul bundles **`~1.44 GB`** directly inside the IPA (`95.17 MB` `Zealot-96M` + `~14 MB` 8× `ZCT1` cartridges + `~291 MB` `Dragoon-300M` + `1.01 GiB` `Qwen3-1.7B-Q4_0` + `~6.1 MiB` `OARP1` repo pack) and relies on POSIX read-only `mmap()` (`~0 MiB` dirty Jetsam pages). Its real breakthrough (`#15164`, `#15166`, `#15167`) is `#authority` Coax `zeratul-local-loop.coax` (`<= 4K` External Working Memory + Evidence Ring + 17-tool closed enum) paired with `#authority` `qwen4/constrained-decode.coax` (`Q4ToolTagSchema` + `JsSchema` jump-forward) — which eliminates tool hallucinations on small models.
3. **Browsers cannot copy Mobile's `1.44 GB` `mmap()` bundle verbatim — but they can adopt a *much lighter* 4-tier progressive ladder.**
   Browsers have no POSIX `mmap()`, cap default WebGPU `maxStorageBufferBindingSize` at `128 MiB`, and Jetsam-kill mobile Safari tabs around `~1.0–1.5 GiB`. Instead of a monolithic download, Browser Zeratul should boot progressively:
   - **Tier 0 (`~1.5 MB`, `< 200 ms`):** Real `#authority` `zeratul-core.wasm` (`~100 KB` gzipped: `zeratul-local-loop.coax` + `constrained-decode.coax` + `secret-scrub.coax` + `pmc_zstd.c`) + compressed `OARP1` demo repo (`~1.2 MB`) + OPFS CoW overlay + sandboxed `js_eval` Worker.
   - **Tier 1 (`~98 MB` OPFS-cached, `~75 MB` zstd wire — or `~50 MB` with future `ZQ4`):** **Real in-browser S1 `Zealot-96M` (`FeZealotQ8` + `ZCT1` cartridges) running on WebGPU Compute in a dedicated Worker (`~4–18 ms`/pass!).** Because Zealot is a `95 MB` single-pass encoder with no KV cache and `< 26 MB` max tensor size, it fits inside *every* WebGPU adapter's `128 MiB` binding floor. Paired with Cloud `openagents/pq4a` (`https://openagents.com/api/v1`) after local BIO secret scrubbing, Tier 1 gives full 35B Zeratul intelligence in the browser at `< 100 MB` one-time cache cost.
   - **Tier 2 (`+~365 MB` OPFS-cached, 100% offline):** **Real in-browser S2 `Qwen3-0.6B-Q4_0` WebGPU decoder** (with `Qwen3.5-0.8B-Q4_0` `~480 MB` and iOS-parity `Qwen3-1.7B-Q4_0` `1.01 GiB` as opt-in desktop upgrades), driven by the exact same 3-stage constrained loop (`Stage A` closed-enum logit scoring → `Stage B` `JsSchema` jump-forward → `Stage C` `forbid_tool_open` synthesis). **Skip `Dragoon-300M` (`~291 MB`) in browser v1** — S1 `Zealot-MetaAttn` (`1.75 MB` cartridge) + deterministic WASM pruning replaces it at `0.6%` of the download cost.
   - **Tier 3 (`0 B` extra):** Seamless upgrade to **OpenAgents Cloud (`openagents/pq4a`, `pq4a-confidential`, `Neon`/`Carbon`)** via `https://openagents.com/api/v1` or optional pairing to a local `psionic-code` daemon.
4. **Build custom Psionic WebGPU WGSL + Coax WASM (`@openagentsinc/psionic-webgpu`), NOT WebLLM or ONNX Runtime Web.**
   Neither WebLLM nor ONNX Runtime Web can natively load `ZQ8V0001` + superposed `ZCT1` cartridges or expose zero-copy per-step logit hooks into our `#authority` `qwen4/constrained-decode.coax` automaton without heavyweight forks (`15–25 MB` runtimes). Porting our existing `~10` `zealot-gate-metal.metal` kernels and `~9` `pmc_qwen3_metal.m` kernels directly to WGSL produces a **`< 150 KB`** zero-dependency runtime that reads the **exact same SHA-256-pinned binary weights** as iOS, Android, and Desktop.
5. **Coax already compiles the entire control plane and constrained decoder to browser `.wasm` today.**
   `runtime/local/kernels/build-wasm.sh` (`coax c --release --freestanding --library` → `clang --target=wasm32` → `wasm-opt -Oz`) and `vendor/psionic/psionic/web/book-search/` already prove zero-import browser WASM execution with byte-for-byte parity against native checks. Meanwhile, `coax wgsl --computes` (`vendor/coax/books/coax/capability-claims.json:110`) is currently scoped to bounded Everglade culling shaders (`@workgroup_size(64)` + atomics), so ML compute `.wgsl` kernels start as audited standalone WGSL files in `packages/psionic-webgpu` and migrate to single-source Coax compute emission in Wave B5.

---

## 2. Review of Conversation `cb806092-1de9-49b8-a3d4-0a64f3d04a15`

### 2.1 What `cb806092` Built and Verified

Conversation `cb806092-1de9-49b8-a3d4-0a64f3d04a15` produced two commits on `origin/main` (`07ffb87b66` and `da09a738ff`), establishing the browser GPU UI foundation for Zeratul:

| Artifact | Path | What Actually Shipped |
| :--- | :--- | :--- |
| **Zeron WebGPU Runtime** | [`packages/coalesce-zeron-gpu/src/webgpuHost.ts`](../../packages/coalesce-zeron-gpu/src/webgpuHost.ts) (`1,904` LOC) | WebGPU + Canvas2D fallback renderer with 4 painter's-order layers (`0..3`), `96 B` slab instances, `64 B` glyph quads, `192 B` `ThemeGlobals` uniform block, and a `1024×1024` shelf-packed `Psionic Sans` / `Psionic Mono` R8 glyph atlas. |
| **Coax-Compiled WGSL Shaders** | [`packages/coalesce-zeron-gpu/src/shaders.ts`](../../packages/coalesce-zeron-gpu/src/shaders.ts) (`2,010` LOC) | Exports byte-for-byte Coax-compiled `ZERON_UI_WGSL` (`zeron_ui.wgsl`) and `ZERON_GLYPH_WGSL` (`zeron_glyph.wgsl`), including glass blur, rings, effort fields, and holo sky shaders. |
| **Zeron v0.3.39 Tokens** | [`packages/coalesce-zeron-gpu/src/tokens.ts`](../../packages/coalesce-zeron-gpu/src/tokens.ts) (`509` LOC) | Theme palettes (incl. `ZK_THEME_PSIONIC_UNN`: `#03060b` obsidian navy + `#6bc3d8` ice cyan), typography specs, radii, and vector icon IDs. |
| **Zeratul Teaser App** | [`apps/zeratul-site/bootstrap/app.ts`](../../apps/zeratul-site/bootstrap/app.ts), [`src/App.ts`](../../apps/zeratul-site/src/App.ts), [`src/scene/ZeratulLandingScene.ts`](../../apps/zeratul-site/src/scene/ZeratulLandingScene.ts) (`1,732` LOC) | `CoalesceApp` + `Effuse` SSR (`effect/ui/html`, zero React) locked to UNN theme: 3-panel bento hero (floating macOS Zeratul Studio window + titanium iPhone mockup) + below-the-fold runtime picker, EffortField shader, DayToDay-24 GA chart, MemberCard, and interactive Composer. |

### 2.2 What Is Still Stubbed in `apps/zeratul-site`

Inspecting [`apps/zeratul-site/src/App.ts:59-83`](../../apps/zeratul-site/src/App.ts) and [`apps/zeratul-site/src/shared/pageSchema.ts:45-87`](../../apps/zeratul-site/src/shared/pageSchema.ts) shows that **zero real inference or agent execution happens today**:

- Clicking **"Run S1 route"** (`composer:run`, `ZeratulLandingScene.ts:1642-1652`) posts `{ runtime, profile, effortLevel, promptPreset }` to `POST /api/zeratul/route-preview`.
- The Effuse server handler (`bootstrap/app.ts:49-58`) calls `evaluateZeratulRoutePreview()`, which returns one of 4 static JSON objects based on `if (req.runtime === ...)` — no model weights, no tokenizer, no real prompt input (only 3 preset buttons), no tool calls, and no repo context.
- Additionally, `cb806092` ended with a pending visual tweak request (line 240: rename `"Meet Zeratul"` → `"Go Psionic"`, remove top-left pill, protoss psionic electricity backgrounds, real screenshots) — that visual polish is orthogonal to the browser inference runtime designed here, though both land in `apps/zeratul-site`.

### 2.3 Reusable Browser Foundations Already Proven Elsewhere in This Repo

Before building anything new, three proven browser primitives already exist in the workspace:

1. **Coax → Freestanding Zero-Import `wasm32` Pipeline** ([`runtime/local/kernels/build-wasm.sh`](../../runtime/local/kernels/build-wasm.sh)):
   Compiles `#authority` `.coax` files (`gguf-header.coax`, `secret-scrub.coax`, `fuzzy-kernel.coax`, `explorer-conservation.coax`) via:
   ```sh
   coax c FILE.coax --release --freestanding --no-float --library --header OUT.h > OUT.c
   clang --target=wasm32 -std=c11 -ffreestanding -fno-builtin -nostdlib -Os -flto \
     -Wl,--no-entry -Wl,--export-memory -Wl,--gc-sections -Wl,--strip-all ...
   wasm-opt -Oz
   ```
   Produces tiny standalone `.wasm` modules with **`0` WASI/host imports** and **`0` surviving mutants** (`apps/INVARIANTS.md:121`).
2. **Coax → Reactor `wasm32-wasip1` + Browser Bundle Admission Pattern** ([`vendor/coax/coax/web/wasm.sh`](../../vendor/coax/coax/web/wasm.sh), [`vendor/psionic/psionic/web/book-search/`](../../vendor/psionic/psionic/web/book-search/)):
   Psionic Chapter 59 (`book-search`) already demonstrates fetching a Coax-compiled `.wasm` module + binary model/index bundle (`manifest.txt`, `encoder.bin`, `index.bin`), validating SHA-256/corpus digests inside WASM before admission, running inference in the browser tab, and verifying byte-for-byte parity against native execution in headless Chrome.
3. **Pre-Built WASI Tool Cartridges** ([`runtime/local/fenix/cartridges/`](../../runtime/local/fenix/cartridges/)):
   `rg.wasm`, `jq.wasm`, `sqlite3.wasm`, `tree-sitter.wasm`, and `psionic-rc.wasm` are already checked in and tested for sandboxed browser/WebKit WASI execution (`MobileWasmSandboxHost.swift`).

---

## 3. Forensic Audit: How Psionic Code Mobile Loads Lightweight Zeratul Today

To avoid re-inventing solved problems — and to spot exactly what does *not* port cleanly to browsers — we audited the **actual shipped implementation** in `apps/psionic-mobile` at `origin/main` (`edac355a4d`), not just earlier design docs.

### 3.1 Shipped Mobile Stack Inventory (`iOS` vs. `Android` vs. `Mobile WebUI Fallback`)

| Layer | Shipped iOS (`apps/psionic-mobile/ios/`) | Shipped Android (`apps/psionic-mobile/android/`) | Mobile WebUI Fallback (`src/zealotBrowserFallback.ts`) |
| :--- | :--- | :--- | :--- |
| **Control Plane FSM & Working Memory** | **`#authority` `zeratul-local-loop.coax`** → `Generated/zeratul_local_loop.c` + `zeratul-local-loop-bridge.c` (`#15164`, `#15167`) | **Same `#authority` `zeratul-local-loop.coax`** → `Generated/zeratul_local_loop.c` + `zeratul-local-loop-jni.c` | None (not wired) |
| **Constrained Decoding** | **`#authority` `qwen4/constrained-decode.coax`** → `Generated/qwen4_constrained_decode.c` linked into `pmc_qwen3.c` (Stage A `score_choices`, Stage B `JsSchema` + jump-forward, Stage C `forbid_tool_open`) | Not yet linked (`pmc_qwen3` not yet in `CMakeLists.txt`) | None |
| **S1 System One (`Zealot-96M`)** | **Bundled in IPA** (`release.sh:185-199`): `zealot-gate-96m-q8-v1.zq8` (`95.17 MB`) + `zealot-bpe-32k.zbpe` (`130 KB`) + `config.json` (`604 B`) + **8× `ZCT1` v3.4c** (`~14 MB`). Runs via `pmc_zealot.c` + `zealot-gate-metal.metal` (`~11.1 ms` p50, `89.5 inf/s` on iPhone Metal; NEON fallback). | **On-demand HTTP `Range` download** into `noBackupFilesDir/psionic-models/` (`ZealotGymHost.kt`), verified by SHA-256 pins. Runs via `pmc_zealot.c` + `zealot-vulkan.c` (`dlopen("libvulkan.so")`) / ARM64 NEON. | **Fake mock** (`buildBrowserZealotProbe` returns hardcoded `2.14 ms` / `18.6 ms` + regexes; zero weights). |
| **S1.5 Compaction (`Dragoon-300M`)** | **Bundled in IPA** (`release.sh:201-207`): `oa.dragoon.compact-300m.v3.q8.dq8` (`~291 MB` `DQ8V0001`), validated by `#authority` `dragoon-dq8.coax`. Runs on ARM64 NEON + GCD (`pmc_dragoon.c`) with `.dq8t` mmap cache in `Library/Caches`. Triggered only when `grep`/`web_fetch`/`js_eval` output `> 2,400` chars or `> 48` lines. | Not yet linked (`pmc_dragoon` not in `CMakeLists.txt`). | None |
| **S2 On-Device Generative Reasoner** | **Bundled in IPA** (`release.sh:209-224`): `zeratul-edge.gguf` = `Qwen3-1.7B-Q4_0.gguf` (`1.01 GiB`, SHA-256 `c876f159...`). Loaded via read-only `mmap()` into `pmc_qwen3.c` + `pmc_qwen3_metal.m` (`Q4_0`/`Q4_1`/`Q6_K`/`Q8_0` Metal compute shaders, dynamic Jetsam `max_ctx` `512`/`1024`/`2048`). | `EdgeDecoderHost.kt` + `coalesce-edge-jni.c` (`PMW1` CAS + `#authority` `edge-decoder-policy.coax` Jetsam/drain admission), no full `pmc_qwen3` autoregressive Metal/Vulkan loop yet. | **Fake mock** (`edgeAction` returns static `"[qwen4-edge/PQ4A 12tok] ..."`). |
| **S2 Cloud Upgrade** | `ZeratulLocalDaemonHost.swift:263-434` streams `openagents/pq4a` (or `pq4a-confidential`) via `https://openagents.com/api/v1/chat/completions` with `strict: true` tool schemas (`fenix_tassadar_zeratul_tool_schemas_json()`). | Remote paired Mac daemon (`PureGpuZeratulHost.kt`). | None |
| **Repo Sandbox & Tools** | **Bundled `openagents-demo.oarp1.zst`** (`~6.1 MiB` Zstd `-19` → `~37.4 MiB` unpacked read-only `mmap`, `~2,100` files, symbols + 60 commits) + Fenix CoW overlay + 1-request `github_sync` + `JavaScriptCore` `js_eval` (`repo.*`) + ephemeral `1×1` CSP-locked `WKWebView` WASI runner (`MobileWasmSandboxHost.swift`). | Paired remote repo tools + `zeratul-local-loop-jni.c` parity tests. | None |

### 3.2 Exact Mobile Footprint Breakdown (`~1.44 GB` Bundled in iOS IPA)

| Bundled Artifact | Disk Size | Dirty RAM / VRAM on iOS | Why Mobile Can Afford It |
| :--- | ---: | ---: | :--- |
| `zealot-gate-96m-q8-v1.zq8` + `zbpe` + `config` | `95.30 MB` | `~112 MiB` (Metal) / `~32 MiB` (NEON `mmap`) | Single-pass encoder, `0 B` KV cache |
| 8× `ZCT1` v3.4c cartridges (`~1.75 MB` each) | `~14.00 MB` | `~14 MiB` (superposed LoRA deltas) | Loaded into shared trunk; 1 pass runs all |
| `oa.dragoon.compact-300m.v3.q8.dq8` | `~291.00 MB` | Clean `mmap` + `.dq8t` cache (`~40 MiB` dirty) | XNU evicts clean `mmap` pages under pressure |
| `zeratul-edge.gguf` (`Qwen3-1.7B-Q4_0`) | `1,034.00 MB` (`1.01 GiB`) | Clean `mmap` + GPU working set + `~56–112 MiB` KV | App Store IPA download; `mmap` avoids `2×` heap copy; `willResignActive` drains GPU in `<= 150 ms` |
| `openagents-demo.oarp1.zst` | `~6.10 MB` | `~0 MiB` dirty (`mmap` after `pmc_zstd`) | Decompressed once into `Caches/` |
| **Total Bundled iOS Zeratul** | **`~1,440 MB` (`1.44 GB`)** | Bounded by `#authority` `<= 45–50%` Jetsam cap | App Store install once; OS file-backed paging |

### 3.3 The Three Mobile Innovations We *Must* Copy Directly to the Browser

Auditing `ZeratulLocalDaemonHost.swift:518-630` and `zeratul-local-loop.coax` reveals **why** mobile Zeratul punches far above its parameter count:

1. **External Working Memory + Bounded Micro-Context (`<= 4K` tokens, `12,288 B`):**
   `zll_compile_micro_context()` (`zeratul-local-loop.coax:614-747`) **never** appends unbounded chat transcripts or raw tool logs. Every round compiles a fresh, compact ChatML prompt containing only: Goal (`<= 384 B`), Repo Summary (`<= 192 B`), up to **4 Active File Slots** (`<= 768 B` excerpt each, evicted by relevance/recency), and an **8-entry Evidence Ring** (`<= 1,024 B` digest each). That keeps S2 KV cache tiny (`~48–112 MiB` at `max_ctx=2048`) and prevents small-model context rot.
2. **Three-Stage Closed-Enum & Grammar-Locked Decoding (`#15164`):**
   - **Stage 0 (`zll_plan_round`):** Deterministic `#authority` gate forces `FORCE_ANSWER` on the final round, when `ctx_room < 256`, after `>= 2` consecutive tool errors, or on duplicate tool+args in the same `edit_epoch`. `"(No output generated)"` is mathematically unreachable.
   - **Stage A (`SELECT_ACTION`):** Either S1 `oa.zealot.action.v1` selects directly when conformal confidence `>= 0.85` Q15 (`~11 ms`), **or** S2 scores exact log-probabilities strictly over the closed legal enum `{ANSWER} ∪ legal_tools` (`pmc_qwen3_score_choices`, reusing KV prefix!). The model **cannot** invent tool names like `repo_peek` or `repo_let`.
   - **Stage B (`TOOL_ARGS`):** Jump-forwards `<tool_call>\n{"name":"<chosen>","arguments":` in `0` decode steps, then grammar-masks logits via `#authority` `JsSchema` (`qwen4_constrained_decode.c`) with `temperature = 0.0`, `repeat_penalty = 1.0`, and file-path enums grounded in observed `OARP1` + S1-selected paths.
   - **Stage C (`FORCE_ANSWER`):** Masks out `<tool_call>` and literal `<tool_` fragments (`forbid_tool_open = true`) so final prose streams cleanly.
3. **Compressed `OARP1` Repo Pack + Fenix CoW Overlay (`~6.1×` Compression):**
   Sorting files by `(extension, path)` before single-frame Zstd compression shrinks `~2,100` files (`37.4 MiB`) into `~6.1 MiB` (and a curated browser demo repo of `~300–500` files into **`~1.0–1.8 MiB`**!), with pre-extracted top-level symbols (`s[]`) and 60 commits so `repo_map` and `repo_log` execute in `< 1 ms` with zero network calls.

---

## 4. Browser Constraints & Platform Reality Check

Porting Mobile's stack blindly into a web tab fails on **six hard browser physics walls**. Every design choice in Section 5 exists specifically to clear these walls:

| Browser Constraint | Exact Limit / Reality | Impact on Naive Mobile Port | Required Mitigation |
| :--- | :--- | :--- | :--- |
| **1. Cold Network Download Budget** | Web visitors bounce if first-paint or first-interaction blocks on `> 5–10 MB`; opt-in local AI tolerates `~50–100 MB` (fast) or `~350–500 MB` (explicit local toggle) with OPFS caching. | `1.44 GB` cold download is dead on arrival (`> 2 min` on 100 Mbps). | **Progressive 4-tier boot:** Tier 0 (`~1.5 MB`) instant → Tier 1 S1 `Zealot-96M` (`~98 MB` / `~75 MB` zstd) → Tier 2 opt-in S2 `0.6B Q4_0` (`~365 MB`) → OPFS persistent cache (`0 B` on revisit). |
| **2. No POSIX `mmap()`** | Browsers have no OS file-backed `mmap(PROT_READ)`. Weights must be read from Cache API / OPFS into `ArrayBuffer` and uploaded into `GPUBuffer` or WASM linear memory (all dirty RAM/VRAM). | Holding `1 GB` JS `ArrayBuffer` + `1 GB` `GPUBuffer` peaks at `2.0+ GB` and OOM-crashes tabs! | **Streaming chunked upload:** Stream weight files from OPFS / `fetch().body.getReader()` in **`4–16 MiB` slices**, write directly via `device.queue.writeBuffer()`, and release each JS slice immediately (`1.02×` peak memory instead of `2.0×`). |
| **3. WebGPU `maxStorageBufferBindingSize` Floor** | WebGPU spec guarantees only `128 MiB` per storage buffer binding (`maxBufferSize = 256 MiB`) by default; desktop adapters often advertise `1–4 GiB`, mobile Safari/Android are tighter. | Binding one monolithic `1.01 GiB` GGUF `GPUBuffer` (as `pmc_qwen3_metal.m` does via Metal `newBufferWithBytesNoCopy`) fails validation on many browsers. | **Per-layer / `<= 64 MiB` `GPUBuffer` sharding:** Request `adapter.limits.maxStorageBufferBindingSize`, and shard weights into `b_emb`, `layers[0..L-1]`, `b_lm_head` so **no single binding ever exceeds `64 MiB`**. |
| **4. Main-Thread UI Frame Contention (`120 fps`)** | `apps/zeratul-site` renders a full-screen 120 Hz WebGPU scene (`packages/coalesce-zeron-gpu/src/webgpuHost.ts`) on the main thread. Submitting heavy inference work on the same `GPUDevice` or blocking JS stalls scroll and glass animations. | Janky frames, frozen buttons, Chrome "Page Unresponsive" warnings. | **Dedicated Inference Web Worker:** Owns its own `navigator.gpu.requestAdapter()`/`requestDevice()`, WASM instance, and OPFS handles. Chunk compute submissions (`<= 8 ms`/submit) and stream tokens/events over `postMessage`. |
| **5. Mobile Safari Tab Memory Ceiling (`~1.0–1.5 GiB`) & Feature Variance** | iOS Safari kills tabs exceeding `~1.0–1.5 GiB` total; `shader-f16` and `subgroups` are optional WebGPU extensions; older Firefox/Linux/Headless environments lack WebGPU. | Assuming `shader-f16` or loading `1.7B` crashes mobile Safari; crashing without WebGPU breaks compatibility. | **Capability probe + graceful fallback:** Feature-gate `shader-f16` & `subgroups` with universal FP32 WGSL fallback; default mobile browsers to **Tier 0/1 + Cloud PQ4A** (and `0.6B` only on `>= 8 GB` desktop/tablet); provide **WASM SIMD128** CPU fallback for `Zealot-96M`. |
| **6. COOP/COEP Headers & CORS** | `SharedArrayBuffer` (for WASM pthreads) requires `COOP: same-origin` + `COEP: require-corp`, which breaks cross-origin OAuth popups/embeds unless `credentialless` is used. | Breaking WorkOS / GitHub OAuth or external embeds on `openagents.com`. | **Zero-SAB architecture by default:** WebGPU Compute in a Web Worker needs **zero** `SharedArrayBuffer` and **zero** COOP/COEP headers! Single-thread WASM SIMD128 works everywhere without COOP/COEP. Host weights on CORS-enabled immutable CDN (`releases.openagents.com/models/` + HuggingFace mirror) with `Access-Control-Allow-Origin: *` and HTTP `Range`. |

---

## 5. Target Architecture: 4-Tier Progressive Lightweight Browser Zeratul

Instead of forcing a binary choice between "fake mock" and "1.44 GB monster," Browser Zeratul uses a **4-tier progressive ladder** sharing a single typed event stream (`turn_start`, `ReasoningDelta`, `ToolCallStart`, `ToolCallResult`, `Delta`, `Done`, `turn_complete`) — identical to `ZeratulLocalDaemonHost.swift` and `apps/psionic-code`:

```mermaid
flowchart TB
    UI["apps/zeratul-site · Coalesce + Effuse Pure-GPU UNN UI (120 fps Main-Thread WebGPU)"]
    BUS["BrowserZeratulClient (Typed Event Stream · Effect Stream)"]
    UI <--> BUS

    subgraph WORKER["Dedicated Inference Web Worker (Zero Main-Thread Jank · Zero COOP/COEP Required)"]
        WASM["Tier 0 (~100 KB gz): zeratul-core.wasm\n(#authority zeratul-local-loop.coax + qwen4/constrained-decode.coax + secret-scrub.coax + pmc_zstd)"]
        REPO["Tier 0 (~1.2 MB zst): BrowserRepoPackWorkspace\n(OARP1 Demo Pack + OPFS CoW Overlay + 1-Req GitHub Sync + Blob Worker js_eval)"]
        S1["Tier 1 (~98 MB OPFS / ~75 MB wire): BrowserZealotHost\n(Zealot-96M ZQ8 + ZCT1 Cartridges · 10 WGSL Compute Shaders · ~4-18 ms/pass · WASM SIMD Fallback)"]
        S2L["Tier 2 (+365 MB OPFS Opt-In): BrowserQwen3Host\n(Qwen3-0.6B-Q4_0 Default · 0.8B/1.7B Pro · 9 WGSL Shaders · <=64 MiB Buffer Shards)"]
        OPFS[("OPFS + Cache API\n(SHA-256 + Ed25519 Verified Weight CAS · 0 B Repeat Visits)")]

        WASM <--> REPO
        WASM <--> S1
        WASM <--> S2L
        S1 --- OPFS
        S2L --- OPFS
    end

    subgraph CLOUD["Tier 3: Optional Cloud / Local Daemon Upgrade"]
        CPQ["OpenAgents Cloud API (https://openagents.com/api/v1)\nopenagents/pq4a · pq4a-confidential (TEE) · Neon / Carbon"]
        MAC["Optional Paired Local Daemon (psionic-code on Mac)\n35B Metal PQ4A + Real Bash & Compilers"]
    end

    BUS <--> WORKER
    WORKER -. "S1-Redacted <=4K Micro-Context (When Online & Selected)" .-> CLOUD
```

### 5.1 Tier-by-Tier Specification & Byte Budgets

| Tier | Name | Wire Download (1st Visit) | OPFS Persistent Cache | Peak Browser RAM / VRAM | Boot / Per-Step Latency | What Actually Runs Locally in Tab |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| **Tier 0** | **Instant Deterministic Zeratul Sandbox** | **`~1.4 MB`** | `~10 MB` (unpacked demo repo) | **`~25 MB`** | **`< 200 ms`** boot; `< 2 ms` tools | `#authority` `zeratul-local-loop.wasm`, `secret-scrub.wasm`, `OARP1` demo repo (`repo_map`, `repo_log`, `glob`, `grep`, `read`, `edit`, `repo_diff`, `repo_reset`), sandboxed `js_eval` Worker, `rg.wasm`/`jq.wasm`. Zero fake ML scores. |
| **Tier 1** | **Real Browser S1 (`Zealot-96M` + `ZCT1`)** *(Default Recommended Upgrade)* | **`~75 MB`** (`zstd`) *(Future `ZQ4`: **`~48 MB`**)* | `~98–109 MB` | **`~120 MB`** VRAM (`~40 MB` WASM fallback) | `~1.5–4 s` cold load; **`4–18 ms`/pass** WebGPU (`150–350 ms` WASM SIMD) | **100% real `zealot-gate-96m-q8-v1` + `ZCT1` cartridges** (`route.v3.4c`, `action.v1`, `flag-sec.v3.3`, `verify.v3.4`, `select.v3`, `evidence.v3`, `meta-attn.v3`). Real BIO secret redaction, safety dominance, file ranking, and S1 routing right in `apps/zeratul-site`! |
| **Tier 2A** | **Full Offline Browser Zeratul — Compact (`Qwen3-0.6B-Q4_0`)** *(Default Offline S2)* | **`+~330 MB`** (`zstd`) | `+~365 MB` (`~465 MB` total w/ S1) | **`~640 MB`** total (`S1 + S2 + 2K KV`) | **`70–130 tok/s`** desktop WebGPU | **100% offline, airplane-mode multi-round coding agent** with Stage A closed-enum logit scoring, Stage B `JsSchema` constrained args + grounded paths, Stage C forced synthesis. |
| **Tier 2B** | **Full Offline Browser Zeratul — Pro Desktop (`Qwen3.5-0.8B-Q4_0` or `Qwen3-1.7B-Q4_0`)** | `+~440 MB` / `+~920 MB` | `+~480 MB` / `+~1.01 GB` | `~800 MB` / `~1.48 GB` | `55–100` / `35–65 tok/s` desktop WebGPU | Opt-in desktop WebGPU upgrade (`1.7B` gives exact weight parity with shipped iOS `zeratul-edge.gguf`). |
| **Tier 3** | **Hybrid Browser S1 + Cloud `PQ4A` (or Paired Mac)** | **`0 B`** extra | `0 B` extra | `~120 MB` (S1 only) | `< 1s` TTFT (`~250 tok/s` TPU) | Browser runs Tier 0 tools + Tier 1 `Zealot-96M` locally (scrubs secrets *before* egress, compiles `<= 4K` micro-context), streams S2 from `https://openagents.com/api/v1` (`openagents/pq4a`, `pq4a-confidential`, or `Neon`/`Carbon`) with `strict: true` schemas. |

### 5.2 Why **Tier 1 (`Zealot-96M` WebGPU) + Tier 3 (Cloud PQ4A)** Is the Immediate Sweet Spot, and **Tier 2A (`Qwen3-0.6B-Q4_0`)** Is the True Offline Breakthrough

1. **Why Tier 1 (`Zealot-96M`) is uniquely suited to the browser:**
   - Every tensor in `zealot-gate-96m-q8-v1.zq8` is tiny: embedding codes `[32768, 768]` = **`25.17 MB`**, per-layer QKV/FFN matrices are **`1.8–2.9 MB`** each (`16` layers × `~4.3 MB` = `~69.4 MB`). Every single buffer clears WebGPU's `128 MiB` `maxStorageBufferBindingSize` floor by **`> 5×`**!
   - No KV cache, no autoregressive token-by-token loop, and zero-copy **MatFormer half-FFN (`m_g = 640`)** cuts FFN compute in half on integrated/mobile GPUs using the *exact same* `.zq8` file.
   - Stacking `ZCT1` cartridges (`1.75 MB` each) means loading `route.v3.4c`, `action.v1`, `flag-sec.v3.3`, `evidence.v3`, `meta-attn.v3`, and `verify.v3.4` adds only `~10.5 MB` total and executes in the **same single forward pass**.
   - **Immediate product payoff on `apps/zeratul-site`:** Replaces the hardcoded `evaluateZeratulRoutePreview()` stub with a **live, real neural System-One engine running inside the visitor's browser GPU**, showing real latency, real token counts, real BIO redaction spans, real `ZCT1` cartridge toggles (toggling cartridges in `ZeratulLandingScene.ts` actually mounts/unmounts real `ZCT1` LoRA deltas!), and real SHA-256 weight verification!
2. **Why Tier 2A skips `Dragoon-300M` and defaults to `Qwen3-0.6B-Q4_0` (`~365 MB`):**
   - On iOS, `Dragoon-Compact-300M` (`~291 MB`) is nearly as big as an entire `0.6B-Q4_0` S2 reasoner (`~365 MB`), yet only compacts tool outputs over `2,400` chars. In the browser, **S1 `Zealot-MetaAttn` (`1.75 MB`) + deterministic WASM line/head-tail/error-line pruning** achieves the compaction goal with **`0.6%` of the download cost**.
   - Prior small-model failures on `0.6B`/`1.7B` were caused by **unconstrained `151,936`-vocab `<tool_call>` sampling + append-only transcripts** ([`2026-12-29-zeratul-constrained-tool-selection-audit.md`](./2026-12-29-zeratul-constrained-tool-selection-audit.md)). With `#authority` `zeratul-local-loop.wasm` (`<= 2K` micro-context) + `#authority` `qwen4_constrained_decode.wasm` (Stage A closed-enum logit scoring + Stage B `JsSchema` + Stage C `forbid_tool_open`), **`Qwen3-0.6B-Q4_0` (`~365 MB`) cannot hallucinate tool names, cannot emit malformed JSON, cannot hallucinate file paths outside the `OARP1` repo, and cannot terminate empty**.
   - Users on capable desktops (`>= 8 GB` RAM, discrete or Apple Silicon GPU) can still click **"Upgrade Local S2 → Qwen3-1.7B (1.01 GB)"** for full iOS-parity reasoning.

---

## 6. Runtime Engine Decision: Custom Psionic WGSL + Coax WASM vs. Alternatives

| Criterion | **Option A: Custom `@openagentsinc/psionic-webgpu` (WGSL + Coax WASM)** *(Recommended)* | Option B: WebLLM (`@mlc-ai/web-llm`) | Option C: ONNX Runtime Web / `transformers.js` | Option D: `llama.cpp` / `wllama` (WASM CPU) |
| :--- | :--- | :--- | :--- | :--- |
| **Native `ZQ8V0001` + superposed `ZCT1` cartridges** | **100% native** (reads exact mobile/desktop `.zq8`, `.zct1`, `.zbpe` files) | Impossible without rewriting MLC/TVM compiler | Requires exporting custom ONNX graphs; no dynamic `ZCT1` LoRA superposition | Impossible (GGUF decoder-only) |
| **Native `GGUF Q4_0`/`Q8_0`/`Q6_K` S2 parity** | **100% native** (reads exact iOS `zeratul-edge.gguf` / `Qwen3-0.6B-Q4_0.gguf`) | Requires MLC-TVM Python weight recompilation | Requires ONNX FP16/Q4 export (2× format maintenance) | Yes (CPU only) |
| **`#authority` Constrained Decoding (`Stage A/B/C`)** | **Zero-overhead direct logit hook** into `qwen4_constrained_decode.wasm` (`score_choices` + `JsSchema` + jump-forward) | Hard to wire exact `score_choices` KV-prefix reuse + custom PDA | Slow JS/WASM boundary per token; no KV-prefix `score_choices` | Possible, but CPU-bound |
| **Runtime JS + WASM Overhead** | **`< 150 KB` gzipped** (`~100 KB` Coax WASM + `~30 KB` TS/WGSL) | `~6–12 MB` (TVM runtime + compiled model wasm) | `~15–25 MB` (`ort-wasm-simd-threaded.jsep.wasm`) | `~2–4 MB` |
| **WebGPU Speed** | **Full WebGPU Compute** (`4–18 ms` Zealot; `70–130 tok/s` `0.6B` Q4_0) | Fast WebGPU | Moderate WebGPU (JSEP overhead) | **No WebGPU** (`4–10 tok/s` CPU) |
| **Fits `AGENTS.md` Stack Law** | **100% aligned** (Coax `#authority` + Effect 4.2.0 TS + WGSL) | External Python/TVM toolchain | External ONNX/C++ runtime | External C++ runtime |
| **Engineering Cost** | `~10` WGSL kernels for Zealot + `~9` WGSL kernels for Qwen3 (direct 1:1 port of our already-debugged `zealot-gate-metal.metal` & `pmc_qwen3_metal.m`!) | Lower initial S2 setup, **dead end** for S1 Zealot & `ZCT1` | Medium setup, **dead end** for `ZCT1` & constrained `score_choices` | Dead end for speed & S1 |

**Decision:** Build **`packages/psionic-webgpu`** (`@openagentsinc/psionic-webgpu`) as a lean, zero-Python, Effect-typed browser runtime pairing:
1. **`zeratul-core.wasm`** compiled directly from our canonical `#authority` Coax files, and
2. **Minimal audited WGSL compute kernels** ported 1:1 from `zealot-gate-metal.metal` and `pmc_qwen3_metal.m` (with WASM SIMD128 fallback for S1 Zealot on non-WebGPU browsers).

---

## 7. Exact Mobile → Browser Porting Map & Kernel Inventory

### 7.1 Component Porting Map

| Mobile Source (`apps/psionic-mobile` / `runtime/` / `vendor/`) | Browser Target (`packages/psionic-webgpu/`) | Port Strategy | Est. Code Size |
| :--- | :--- | :--- | ---: |
| `runtime/local/mobile/zeratul-local-loop.coax` (`1,379` LOC) | `wasm/zeratul-core.wasm` | **Direct compile** (`coax c --release --freestanding --library` → `wasm32`) | `~28 KB` gz |
| `vendor/psionic/psionic/lib/qwen4/constrained-decode.coax` + `json-schema.coax` | `wasm/zeratul-core.wasm` | **Direct compile** into same reactor `.wasm` (`q4_tt_*`, `q4_js_*`) | `~38 KB` gz |
| `runtime/local/kernels/{secret-scrub,gguf-header,fuzzy-kernel}.coax` | `wasm/zeratul-core.wasm` | **Already compiles to freestanding `wasm32`** (`build-wasm.sh`!) | `~18 KB` gz |
| `apps/psionic-mobile/native-zstd/pmc_zstd.c` | `wasm/zeratul-core.wasm` | **Direct C11 compile** (`clang --target=wasm32`) for `OARP1` + `.zq8.zst` | `~16 KB` gz |
| `apps/psionic-mobile/ios/Sources/RepoPackWorkspace.swift` | `src/repo/BrowserRepoPackWorkspace.ts` | Port to Effect TS over `Uint8Array` + OPFS CoW overlay + `github_sync` | `~12 KB` gz |
| `apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift` | `src/tools/BrowserZeratulToolRuntime.ts` | Port 16 canonical tools; `js_eval` runs in isolated `Blob` Web Worker (`connect-src 'none'`) | `~10 KB` gz |
| `vendor/psionic/psionic/platform/zealot-gate-metal.metal` + `pmc_zealot_metal.m` + `pmc_zealot_cartridge.h` | `src/zealot/{zealotWgsl.ts,zealotWebGpu.ts,zealotBpe.ts}` + `wasm/zealot-simd.wasm` | 1:1 port of 10 compute kernels to WGSL (packed `u32` INT8 weights + `ZCT1` LoRA delta add) + WASM SIMD128 fallback | `~22 KB` gz |
| `apps/psionic-mobile/native-qwen3/{pmc_qwen3.c,pmc_qwen3_metal.m}` | `src/qwen3/{qwen3Wgsl.ts,qwen3WebGpu.ts,qwen3Bpe.ts}` | 1:1 port of 9 compute kernels (`Q4_0`/`Q8_0`/`Q6_K`) to WGSL with `<= 64 MiB` per-layer `GPUBuffer` sharding | `~20 KB` gz |
| `apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift` | `src/runtime/BrowserZeratulWorker.ts` | Effect-driven Web Worker executing Stages 0/A/B/C over `zeratul-core.wasm`, S1, S2, and optional Cloud `openagents/pq4a` | `~12 KB` gz |

### 7.2 WebGPU WGSL Compute Kernel Inventory

#### A. S1 `Zealot-96M` (`ZQ8V0001` + `ZCT1` Superposition) — 10 WGSL Compute Kernels

Architecture: `D=768, L=16, H=12, HKV=2, HD=64, F=1280` (or `640` MatFormer half-FFN), symmetric per-row INT8 weights packed 4× `i8` per `u32`, `vocab=32,768`.

1. `zg_embed_norm`: Gather `emb_codes` (`[32768, 768]`, `25.17 MB`) × `emb_scales` → write `x_f32`, `x0_f32`, and Layer-0 RMSNorm.
2. `zg_rmsnorm_res`: Fused residual add + RMSNorm (`eps`, `gain[768]`) with workgroup tree reduction (`@workgroup_size(192)` or `256`).
3. `zg_gemm_i8_tiled`: Tiled `M×N×K` (`T × N × K`) matmul reading packed `u32` INT8 weights (`unpack4xI8` / `dot4I8Packed` where `packed_4x8_integer_dot_product` is present, else shift+sign-extend fallback) + per-row `scale_f32`, optional `ZCT1` low-rank LoRA `B(Ax)` accumulation.
4. `zg_qkv_rope_qknorm`: Split QKV (`H=12`, `HKV=2`, `HD=64`), QK-RMSNorm, adjacent-pair 1D RoPE, `x0` value skip (`x0_alpha`), and sigmoid attention output gate pre-activation.
5. `zg_attn_isolated`: Bidirectional sliding-window / global attention with **`state_sees_no_questions` `<|cand|>` isolation mask** (preserving exact `candPermutationMaxDelta == 0`!).
6. `zg_attn_gate_proj`: Apply sigmoid attention output gate (`o * sigmoid(g)`) before `W_o`.
7. `zg_swiglu`: Fused `silu(gate) * up` over `ffn_dim ∈ {640, 1280}` (zero-copy MatFormer toggle!).
8. `zg_zct1_lora_lowrank`: Optional separate rank-`r` (`r=8..16`) `ZCT1` cartridge projection (`A` down-proj + `B` up-proj) summed into hidden state so cartridges mount/unmount in `< 2 ms` without re-uploading the `95 MB` trunk!
9. `zg_pool_and_heads26`: Final RMSNorm + mean/CLS/candidate pooling + 26-row multi-head readout (`Zealot-Gate`, `Watchdog`, 13 `PolicyGates`, `7-tag BIO Redact`).
10. `zg_cartridge_head`: Evaluates mounted `ZCT1` heads (`route`, `action.v1` `cand_binary`, `flag-sec`, `verify`, `evidence`, `meta-attn`, `select`).

**Buffer binding math (100% `< 128 MiB` safe):**
- `b_emb_codes`: `25.17 MB` (single buffer)
- `layers[0..15]` weights: `~4.3 MB` per layer (16 separate buffers or 4 grouped buffers of `~17.3 MB`)
- `scratch`: `~18 MB` at `T_max = 2048` (`~4.5 MB` at `T_max = 512`)
- **Total VRAM:** `~115 MB` (`ZQ8`) — fits on **every** WebGPU GPU including laptops and mobile tablets.

#### B. S2 `Qwen3-0.6B` / `0.8B` / `1.7B` (`GGUF Q4_0` / `Q8_0` / `Q6_K`) — 9 WGSL Compute Kernels

1. `q3_embed_q4_0` / `q3_embed_q8_0` / `q3_embed_q6_k`: Single & batched token embedding lookup (GGUF block formats: `Q4_0` = `18 B / 32` elems, `Q8_0` = `34 B / 32` elems, `Q6_K` = `210 B / 256` elems).
2. `q3_rmsnorm`: Per-token RMSNorm (`d_model = 1024` for `0.6B`, `2048` for `1.7B`).
3. `q3_matvec_q4_0` (decode `M=1`): Bandwidth-bound quantized matvec using `subgroups` (`subgroupAdd`) when supported, or shared-memory workgroup reduction (`@workgroup_size(64)` or `128`). **Target: `>= 60%` of LPDDR5/GDDR6 memory bandwidth.**
4. `q3_matmul_q4_0` (prefill `M=8..64`): Batched tiled prefill so `1K–2K` crafted micro-context prefills in `< 400–800 ms`.
5. `q3_qk_norm_rope_kv_write`: QK-RMSNorm + RoPE + write `K, V` into FP16 (or FP32 fallback) KV cache ring (`max_ctx = 2048`).
6. `q3_gqa_attn`: Grouped-Query Attention (`n_heads / n_kv_heads`) with online softmax over `pos ∈ [0..cur_pos]`.
7. `q3_swiglu`: `silu(gate) * up`.
8. `q3_res_add`: In-place residual add.
9. `q3_lm_head`: Final RMSNorm + tied/untied output projection into `b_logits` (`vocab_size = 151,936`, `607 KB` FP32).
   - **Stage A fast-path (`score_choices`):** Only read back the `<= 17` candidate first-token logits (or full `607 KB` once per choice token via `MAP_READ` staging buffer — `< 0.15 ms` over PCIe/UMA!) and feed directly into `zeratul-core.wasm`!
   - **Stage B/C fast-path:** Copy `607 KB` `b_logits` to staging buffer → pass pointer into `zeratul-core.wasm` (`qwen4_constrained_decode.c`) → optimistic argmax check (`< 5 µs`) or masked top-k sampling → emit next token ID (`4 B` upload).

#### C. Streaming Weight Ingestion & OPFS Content-Addressed Store (Zero `2×` RAM Spike)

```text
1. Fetch signed manifest JSON (Ed25519 signature verified inside zeratul-core.wasm against pinned pubkey).
2. Check OPFS `psionic-models/cas/<sha256>.bin`:
   - HIT  -> Verify byte length (+ optional fast digest), open FileSystemSyncAccessHandle in Worker.
   - MISS -> Streaming fetch() with HTTP Range resume -> write chunks directly to OPFS `.part`
             while updating streaming SHA-256 -> atomic move to `<sha256>.bin` only on exact hash match.
3. Upload OPFS -> WebGPU GPUBuffers:
   - Parse GGUF / ZQ8 header (first 4 MiB) via zeratul-core.wasm (`gguf-header.coax` / `zq8` validator).
   - Allocate per-layer GPUBuffers (each <= 64 MiB).
   - Loop in 8 MiB slices: syncHandle.read(sliceBuf, { at: offset }) -> device.queue.writeBuffer(buf, dstOff, sliceBuf).
   - Reusable single 8 MiB transfer buffer => peak JS heap overhead is strictly <= 8 MiB even for a 1.01 GiB GGUF!
```

---

## 8. Phased Implementation Roadmap (`Waves B1–B5`) & Acceptance Gates

Every wave ships a **verifiable, honest, standalone user capability** on `apps/zeratul-site` without waiting for later waves.

| Wave | Scope & Deliverables | Key Target Files | Concrete E2E Acceptance Gate |
| :--- | :--- | :--- | :--- |
| **B1 — `#authority` WASM Control Plane & `OARP1` Browser Sandbox** *(~1.5 MB, 1–2 days)* | Compile `zeratul-local-loop.coax` + `qwen4/constrained-decode.coax` + `secret-scrub.coax` + `pmc_zstd.c` into `zeratul-core.wasm` (`< 120 KB` gz, `0` WASI imports); build `BrowserRepoPackWorkspace` (`OARP1` + OPFS CoW overlay + `js_eval` Blob Worker) + curated `openagents-web-demo.oarp1.zst` (`~1.2 MB`); wire real interactive repo tools & secret scrub into `apps/zeratul-site`. | `runtime/local/kernels/build-zeratul-wasm.sh`, `packages/psionic-webgpu/src/wasm/`, `packages/psionic-webgpu/src/repo/`, `apps/zeratul-site/src/` | Headless Chrome boots `apps/zeratul-site` in `< 500 ms`, executes `repo_map`, `grep`, `read`, `edit`, `repo_diff`, `repo_reset`, and `js_eval` 100% client-side with `0` network calls after load; `zeratul-core.wasm` matches native `coax test` vectors bit-for-bit. |
| **B2 — Real Browser S1 `Zealot-96M` WebGPU + WASM SIMD Worker** *(~98 MB OPFS, 3–5 days)* | Implement the 10 `ZQ8` + `ZCT1` WGSL compute kernels + `zealot-bpe-32k.zbpe` tokenizer + OPFS streaming CAS + WASM SIMD128 fallback in `packages/psionic-webgpu/src/zealot/`; publish CORS-enabled immutable weight mirror (`releases.openagents.com/models/zealot-gate-96m-q8-v1/` + HF fallback); **replace `evaluateZeratulRoutePreview()` stub in `apps/zeratul-site`** with live in-browser `Zealot-96M` routing, BIO redaction, safety dominance, and interactive `ZCT1` cartridge hot-mount toggles. | `packages/psionic-webgpu/src/zealot/`, `packages/psionic-webgpu/src/storage/opfsCas.ts`, `apps/zeratul-site/src/App.ts`, `apps/zeratul-site/src/scene/ZeratulLandingScene.ts` | Live WebGPU Chrome runs `zealot-gate-96m-q8-v1.zq8` + 6× `ZCT1` cartridges in `< 25 ms`/pass at `120 fps` UI; numerical parity vs. native `pmc_zealot` passes (`cosine >= 0.9999`, `0` NaN/Inf, `<|cand|>` permutation delta `== 0`); repeat reload hits OPFS with `0 B` network; non-WebGPU fallback passes on WASM SIMD128. |
| **B3 — Hybrid Browser S1 + Cloud `PQ4A` S2** *(0 B extra download, 1–2 days)* | Connect `BrowserZeratulWorker` (Local S1 Zealot + `zeratul-core.wasm` + `OARP1` tools) to `https://openagents.com/api/v1/chat/completions` (`openagents/pq4a` with `strict: true` schemas); enforce local BIO secret redaction *before* any outbound fetch; show honest backend badge (`Browser S1 + Cloud PQ4A`). | `packages/psionic-webgpu/src/runtime/BrowserZeratulWorker.ts`, `packages/psionic-webgpu/src/runtime/cloudS2Client.ts`, `apps/zeratul-site/` | Live E2E multi-round coding prompt in browser scrubs injected synthetic secret locally via `Zealot-96M` (verified `0` raw secret bytes in outbound HTTP body), executes `repo_map` → `read` → `edit` → `repo_diff` against `OARP1`, and streams Cloud `PQ4A` answer cleanly. |
| **B4 — 100% Offline Browser S2 (`Qwen3-0.6B-Q4_0` Default `~365 MB`, `1.7B` Opt-In `1.01 GB`)** *(4–6 days)* | Port the 9 `pmc_qwen3_metal.m` compute kernels (`Q4_0`/`Q8_0`/`Q6_K`) to WGSL with `<= 64 MiB` per-layer `GPUBuffer` sharding and streaming `8 MiB` OPFS→VRAM upload; wire Stage A `scoreChoices`, Stage B `JsSchema` constrained args + grounded paths, and Stage C `forbidToolOpen` forced synthesis via `zeratul-core.wasm`. | `packages/psionic-webgpu/src/qwen3/`, `packages/psionic-webgpu/src/runtime/BrowserZeratulWorker.ts`, `apps/zeratul-site/` | In DevTools **Offline** mode (`0` network egress), browser runs a real 3-round agent turn (`repo_map` → `read` → grounded synthesis / `edit` → `repo_diff`) at `>= 40 tok/s` desktop WebGPU with `0` hallucinated tool names, `0` empty replies, `< 800 MB` tab memory (`0.6B`), and unbroken `120 fps` UNN UI. |
| **B5 — Ultra-Light `ZQ4` (`~50 MB`), Single-Source Coax WGSL Compute & Local Daemon Pairing** *(Follow-on)* | Quantize `Zealot-96M` to `ZQ4` (`~50 MB` wire, `< 2 s` download); extend `coax wgsl --computes` in `vendor/coax` so Zealot & Qwen3 WGSL kernels compile from single-source Coax alongside Metal/SPIR-V; add optional localhost/Tailnet pairing from `apps/zeratul-site` to a user's Mac `psionic-code` daemon for 35B Metal + real `bash`. | `vendor/coax/`, `vendor/psionic/`, `packages/psionic-webgpu/`, `apps/zeratul-site/` | `ZQ4` S1 meets `cosine >= 0.999` & Rung `-1` gate at `<= 55 MB` wire; `coax wgsl --computes` emits validated WGSL matching native Metal/CPU parity. |

---

## 9. Non-Goals, Security Boundaries & Hard Invariants

1. **Zero Lying UI (`AGENTS.md` Contract):**
   Never present `evaluateZeratulRoutePreview()` or `zealotBrowserFallback.ts` regex mocks as real neural inference. The UI badge MUST reflect the exact active engine (`Deterministic Sandbox`, `Browser WebGPU · Zealot-96M`, `Browser WASM SIMD · Zealot-96M`, `Browser S1 + Cloud PQ4A`, or `Offline 3-Tier WebGPU · Qwen3-0.6B`).
2. **Single-Source `#authority` Control Plane — Zero TypeScript FSM Drift:**
   Do **not** hand-rewrite `zll_plan_round`, `zll_admit_tool_call`, `zll_compile_micro_context`, or `JsSchema` in TypeScript. Compile the canonical `0`-mutant `#authority` Coax files (`zeratul-local-loop.coax`, `constrained-decode.coax`) directly to `zeratul-core.wasm` so iOS, Android, Desktop, and Browser share bit-identical loop invariants.
3. **100% Cloud Inference via `https://openagents.com/api/v1` ONLY:**
   Tier 3 cloud escalation MUST route strictly through `https://openagents.com/api/v1` (or staging/local `apps/web` gateway) — never directly to `generativelanguage.googleapis.com` or any embedded browser API key.
4. **Fail-Closed Weight Integrity Before Execution:**
   Every weight file (`zq8`, `zct1`, `zbpe`, `gguf`, `oarp1.zst`) cached in OPFS MUST pass Ed25519 manifest signature verification and exact SHA-256 digest verification inside `zeratul-core.wasm` before any bytes are uploaded to WebGPU or mounted as a repo.
5. **Strict Sandbox Isolation for `js_eval` and WASI Cartridges:**
   Execute `js_eval` and `rg.wasm`/`jq.wasm` inside an opaque-origin `Blob` Web Worker (or sandboxed iframe) with `connect-src 'none'`, explicit CPU timeout (`2 s`, terminated via `worker.terminate()`), and zero access to `window`, cookies, localStorage, or OpenAgents auth tokens.
6. **Honest Browser Execution Boundaries:**
   Just as iOS Zeratul refuses to fake POSIX `bash` or `xcodebuild`, Browser Zeratul never fakes a native compiler or shell. When a user asks for `pnpm test`, `cargo build`, or `docker`, S1 `Zealot-Route` identifies `NEEDS_HOST_EXECUTION`, completes static inspection/CoW edits locally, and offers a 1-click upgrade (`Run on Paired Mac` or `Run in Cloud Sandbox`).
