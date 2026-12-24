# Coalesce — The Unified Effect + Coax + Psionic Application, Mobile ML & GPU Graphics Framework

- **Status:** Canonical Framework Specification (`2026-12-23`)
- **Baselines:**
  - `OpenAgentsInc/openagents` `origin/main` (`apps/psionic-mobile` `v0.6.0` shipped on iOS TestFlight build `4` & Android `10+` NDK JNI; `apps/psionic-code` `v0.6.0`; `packages/ui` multi-theme `@openagentsinc/ui` — `Darklit` + `Arcade`)
  - `OpenAgentsInc/coax` (`vendor/coax` `v0.54.2` @ `6cd98be39c`: `coax c`, `coax wgsl`, `coax metal`, `coax metal-compute`, `coax spirv`, `coax cuda`, `coax/lib/gpu/*`)
  - `OpenAgentsInc/psionic` (`vendor/psionic` / `~/work/psionic`: `psionic/platform/metal-host.h`, `parakeet-metal.h`, `olmicro-metal.c`, `inkling-metal.c`, `qwen4-metal.c`, `psionic/lib/{inkling-budget,tensor-device-host,voice-pipeline,conformer,tdt,apple-fm}.coax`, `psionic/lib/qwen4/{hw-policy,memory-budget,ple,vision}.coax`, `psionic/lib/whisper/*`, `FeZealotQ8`)
- **Lineage & Companion Docs:** Synthesizes and generalizes [README.md](README.md), [psionic-code-mobile-spec.md](psionic-code-mobile-spec.md), [opencode-style-direct-tunnel-and-cloud-sync-spec.md](opencode-style-direct-tunnel-and-cloud-sync-spec.md), [blood-language-mobile-and-effect-coax-assessment.md](blood-language-mobile-and-effect-coax-assessment.md), [effect-native-audit.md](effect-native-audit.md), and [coax-native-audit.md](coax-native-audit.md).

---

## 1. Why Coalesce Exists: Ending the Three-Year Substrate Pendulum

Between `2023-11` and `2026-12`, OpenAgents built **24 mobile apps** and tested **four separate in-house cross-platform UI substrates** (`Effuse`, `Effect Native`, `Rust Native`, and `Coax Native`, plus evaluating `anomalyco/blood` `pkg/ui`). Every iteration exposed one half of the same underlying truth:

1. **Pure native/GPU custom UI substrates fail on rich text, accessibility, and iteration speed:** Rendering chat prose, code diffs, inspectors, and IME inputs as closed schema unions (`Effect Native` `62.5k` LOC) or raw 28-float Metal triangles (`WGPUI`, `Coax Native #13645` `99k` → `14.9k` LOC) repeatedly broke iOS/Android UTF-16/CJK marked-text IME, selection loupes, keyboard focus (`3470da0bd7`), VoiceOver/TalkBack ARIA navigation, and App-Store-legal over-the-air updates—forcing every workbench feature to be written twice (`#14260`).
2. **Conventional JS-only WebView wrappers (`Capacitor`, `Cordova`, plain Swift/Kotlin shells) fail on authority rigor, zero-copy binary throughput, on-device ML, and 120 Hz GPU graphics:** Standard hybrid shells serialize everything to JSON over `postMessage`, lack `0`-mutant `#authority` cryptographic/admission proofs, cannot run inside a `24 MB` iOS Notification Service Extension (`NSE`), cannot execute **Psionic** tensors in unified mobile GPU memory without blowing Jetsam limits, and offer no unified path for high-frame-rate shaders or zero-copy native GPU viewports inside `@openagentsinc/ui`.

**Coalesce** is the permanent OpenAgents application framework formed by **coalescing Effect v4, Coax, Psionic, and thin native OS hardware shells into one strict four-pillar stack** spanning **iOS (`18+`), Android (`10+ / API 29+`), Desktop (`macOS / Linux / Windows`), and Web**:

| Pillar | Canonical Owner | What It Owns Exclusively | What It Must NEVER Own |
| :--- | :--- | :--- | :--- |
| **1. Reactive UI, Multi-Theme Chrome, Accessibility & OTA** | **Effect v4 + `@openagentsinc/ui`** (`effect/ui/html`, `@ui-sdk/web`, multi-theme `Theme.ts` [`Darklit`, `Arcade`, ...], `SciFiFrame`) inside WebKit `WKWebView` (OS-JIT `JavaScriptCore`), Blink `WebView` (`V8`), Electron, or Browser | MVU state (`SubscriptionRef`, `Stream`), theme-tokenized CSS & typography, IME text editing, ARIA/VoiceOver, `< 50 ms` Vite HMR, **`GpuCanvas` mount orchestration**, and **`PMU1` signed JS/CSS/WGSL OTA updates** | Raw key storage, unchecked URL/path routing, JSON-base64 copying of megabyte tensors, or re-implementing crypto/DSP on the JS thread |
| **2. Authority Kernel, Crypto, Codecs & Shaders** | **Coax (`vendor/coax`)** (`#authority;` + `0` surviving mutants, compiled via `coax c`, `coax wgsl`, `coax metal`, `coax metal-compute`, `coax spirv`) | `OA3E` v3 PQ E2EE (`X25519 + ML-KEM-768`), `PMU1` Ed25519 OTA admission & 2-strike rollback, RPC/path confinement, secret scrubbing, fuzzy ranking, real-time VAD, GPU frame/upload admission (`coax/lib/gpu/*`), and **single-source visual/compute shaders** | General DOM/text/form UI (`#14260`), unbounded heap allocations on audio/NSE threads, or platform-specific UIKit/Compose widget trees |
| **3. Unified ML, Speech, Vision & Decision Engine** | **Psionic (`vendor/psionic`)** (`@psionic/*` Coax libraries + `psionic/platform/*` Metal 3/4, Vulkan, CoreML/SIMD, CUDA, TPU backends) | **On-device mobile `FeZealotQ8` 96M specialists**, Whisper / Parakeet Conformer-TDT ASR + `vp-pipeline-v1` voice turn machine, local embeddings/vision cache, compact offline `PQ4A`/`IQ4_NL` edge decoders, mobile Jetsam/thermal budgets, and seamless routing to Paired Workstation (`Mode 1`) or OpenAgents Cloud `/api/v1` (`Mode 2`) | Calling `generativelanguage.googleapis.com` / `GEMINI_API_KEY` directly, holding dirty wired GPU buffers when backgrounded on iOS, or overriding Layer-1 deterministic blocks |
| **4. Thin Hardware & Compositor Host** | **Native OS Shell** (`Swift 6` on iOS `18+`, `Kotlin 2` + NDK C11 on Android `10+`, Electron/C-ObjC on Desktop; `<= 3,000` LOC/OS) | Zero-port asset & shared-memory schemes, Secure Enclave / StrongBox non-exportable keys, FaceID / BiometricPrompt, Passkeys (`PRF`), Camera QR/vision capture, `NSE`/FCM push wake, Live Activities, hardware-AEC audio I/O, and **zero-copy `CAMetalLayer` / Vulkan `SurfaceView` GPU underlays** | Product business logic, session reducers, duplicated per-OS security policy, or un-themed stock UIKit/Material controls (`#13580`) |

---

## 2. End-to-End Coalesce System Architecture

```mermaid
flowchart TB
  subgraph Surface["Layer 1: Effect v4 + @openagentsinc/ui Surface (WKWebView JSC JIT / Blink V8 / Browser)"]
    DOM["Multi-Theme @openagentsinc/ui DOM Chrome (Darklit | Arcade | ..., RowList, InspectorCard, SciFiFrame, DiffView)"]
    GPU_DOM["GpuCanvas Component (packages/ui/src/GpuCanvas.ts: WebGPU <canvas> OR Transparent Native Cutout)"]
    EFF["Effect v4 Runtime (CoalesceHostPort, ThemeService, PsionicService, GpuDeviceService, SubscriptionRef)"]
    DOM <--> EFF
    GPU_DOM <--> EFF
  end

  subgraph Bridge["Layer 2: Coalesce Dual-Plane Bridge (1:1 Verified Across TS, Coax, Swift, Kotlin)"]
    CTRL["Control Plane: Schema-Typed JSON RPC + Lifecycle Events (oa.psionic.mobile.v1)"]
    DATA["Zero-Copy Binary Plane: psionic://shm/<slot> & appassets/__shm/<slot> (Mmap Ring / ArrayBuffer, 0 Base64)"]
  end

  subgraph CoaxCore["Layer 3: #authority Coax Core & Multi-Target Shader Compiler (0 Surviving Mutants)"]
    C_ADM["Coax C11 Authority (ota-policy, oa3e-mobile, bridge-admit, voice-vad, scrub-and-rank)"]
    C_GPU["Coax GPU Ledger & Shaders (coax/lib/gpu/* -> coax wgsl | coax metal | coax spirv)"]
  end

  subgraph PsionicLayer["Layer 3B: Psionic Engine (On-Device Mobile + Paired Host + Cloud /api/v1)"]
    P_MOB["On-Device Mobile Psionic: FeZealotQ8 96M (Gate/Redact/Select/Watchdog), Parakeet/Whisper ASR, Embeddings, Compact PQ4A/IQ4, Apple FM Recaps"]
    P_HW["Mobile Admission & Lifecycle: mobile-hw-policy.coax (Jetsam <=45%, Clean Mmap Weights, Thermal Governor, iOS Bg GPU Drain)"]
    P_REM["Remote Execution Escalation: Paired Workstation PsionicDaemonServer (Mode 1) & OpenAgents Cloud /api/v1 (Mode 2)"]
    P_MOB <--> P_HW
  end

  subgraph NativeHost["Layer 4: Thin Native Hardware & GPU Compositor Host (Swift 6 / Kotlin 2 / Desktop)"]
    OS_CAP["Secure Enclave / StrongBox, Camera, Passkeys, Hardware-AEC Audio, APNs NSE / FCM, Live Activities"]
    UNDERLAY["Zero-Copy Native GPU Compositor (iOS CAMetalLayer + IOSurface / Android SurfaceView + AHardwareBuffer Vulkan)"]
  end

  EFF <-->|"Typed Intents & Streams"| CTRL
  EFF <-->|"Binary Tensors, PCM & Vertex Buffers"| DATA
  GPU_DOM -->|"Tier 1: Bundled/OTA .wgsl"| C_GPU
  GPU_DOM -.->|"Tier 2: Layout/Clip Sync"| UNDERLAY
  CTRL <--> C_ADM
  CTRL <--> OS_CAP
  DATA <--> P_MOB
  C_ADM <--> OS_CAP
  C_GPU -->|"Compiled MSL / SPIR-V"| UNDERLAY
  P_MOB <-->|"Zero-Copy Shared MTLBuffer / VkBuffer"| UNDERLAY
  CTRL <-->|"LAN / Tailscale / Blind TLS Tunnel / Cloud"| P_REM
```

### 2.1 Dual-Plane Bridge: Solving the Hybrid Serialization Bottleneck

Traditional WebView bridges collapse control messages and bulk payloads onto one UTF-16 JSON `postMessage` pipe. That works for button taps (`< 1 KiB`), but stalls frame pacing when moving `Float32`/`Float16` **Psionic** embeddings, `16 kHz` PCM voice frames, large unified git diffs, or dynamic `<GpuCanvas>` instance buffers.

Coalesce splits host communication into **two specialized planes**:

1. **Control Plane (`CoalesceControlPort` — Schema-Typed JSON RPC):**
   - Carries low-frequency, strongly-typed commands and state transitions (`boot.*`, `auth.*`, `hosts.*`, `pair.*`, `approval.*`, `psionic.control.*`, `gpu.surface.*`).
   - Every method name, parameter struct, and error code is defined once in `packages/shared/src/` (Effect `Schema`), admitted first by `#authority` Coax (`pmc_admit_rpc` in `runtime/local/mobile/psionic-mobile-core.coax`), and mechanically verified 1:1 across TypeScript, C11, Swift 6, and Kotlin 2.
2. **Binary Slot & Stream Plane (`CoalesceBinaryPort` — Zero-Base64, Zero-JSON):**
   - Native Coax and Psionic write binary outputs (tensor views validated by `td_export_commit` in `psionic/lib/tensor-device-host.coax`, PCM rings, `zstd`-decompressed transcript snapshots, or packed GPU instance arrays) into bounded, generation-tagged shared slots (`CoalesceShmSlot`).
   - Inside `WKWebView` (`WKURLSchemeHandler` at `psionic://shm/<slotId>?gen=<u64>`) and Android `WebView` (`WebViewAssetLoader` path handler at `https://appassets.psionic.openagents.com/__shm/<slotId>?gen=<u64>`), `fetch(...).then(r => r.arrayBuffer())` streams raw bytes straight from native memory into a JS `ArrayBuffer` / WebGPU `device.queue.writeBuffer(...)` with **zero base64 expansion (`0%` size overhead) and zero JSON parsing**.
   - On Electron Desktop, `CoalesceBinaryPort` maps directly over preload `Uint8Array` / `SharedArrayBuffer` transferables; in `@anomaly/tear` tests, `CoalesceTearTestLayer` backs slots with deterministic seeded `Uint8Array` arenas.

### 2.2 Capability Grants, Stack Bounds & Continuation Snapshots

Incorporating the proven compiler and runtime mechanisms audited in [blood-language-mobile-and-effect-coax-assessment.md](blood-language-mobile-and-effect-coax-assessment.md):
- **Root-Only Transitive Capability Grants (`Grant { via: [...] }`):** Coalesce plugins and sub-surfaces cannot silently request sensitive native capabilities (`camera`, `biometrics`, `psionic.weights.download`, `gpu.nativeUnderlay`). Only the root app manifest declares explicit `grants` chains, enforced by both Effect `Layer` construction and Coax `bridge-admit`.
- **Compile-Time Stack & Zero-Alloc Proofs (`coax deps --stack` & `#budget`):** Every Coax C11 entrypoint invoked from real-time audio taps (`AVAudioEngine` / `AudioRecord`), Android Critical JNI, or iOS `NotificationServiceExtension` (`24 MB` process cap) is verified via `./vendor/coax/coax/bin/coax deps FILE.coax --stack --release` (`coax.stack.v1`) and `-Werror=frame-larger-than=262144` (`<= 256 KiB` total call-DAG stack, `0` heap allocations).
- **`"PSB1"`-Style Data-Only State Handoff Across HMR & `PMU1` OTA:** Both `< 50 ms` Vite `import.meta.hot` reloads and production `PMU1` safe-boundary OTA bundle swaps serialize strictly pure, schema-versioned `SubscriptionRef` state + `runtimeFingerprint` watermarks—re-mounting fresh Effect fibers and `<GpuCanvas>` pipelines cleanly without closure skew or dropped composer drafts.

### 2.3 Multi-Theme `@openagentsinc/ui` Architecture (`Darklit`, `Arcade`, and Future Themes)

Coalesce separates **structural Effect UI behavior** from **visual theme skinning** so multiple distinct OpenAgents aesthetics coexist cleanly inside `packages/ui` (`@openagentsinc/ui`) without duplicating a single component or reducer:

- **100% Shared Effect v4 MVU & Accessibility Substrate:** Every theme mounts the exact same `Html.H<Msg>` components (`RowList`, `InspectorCard`, `Drawer`, `DiffView`, `Markdown`, `SplineGraph`, `DataflowGraph`, `PresenceOrb`, `SciFiFrame`, `GpuCanvas`), `@ui-sdk/web` ARIA/keyboard primitives, `SubscriptionRef` state machines, and `@anomaly/tear-browser` model tests.
- **Registry-Driven Theme Switching (`packages/ui/src/Theme.ts`):** `UI_COLOR_THEMES` (`UiColorThemeId`: `"darklit" | "arcade" | ...`) sets `document.documentElement.dataset.colorTheme` (`[data-color-theme="darklit"]`, `[data-color-theme="arcade"]`), swaps `--oa-*` and `--oa-frame-*` CSS custom properties, updates `<GpuCanvas>` uniform buffers (`ThemeGpuGlobals`), and notifies the native host (`windowBackgroundHex`, `windowSymbolHex`, status-bar style) in a single synchronous frame:

| Theme ID | Visual Lineage & Palette (`--oa-*`) | Typography (`--oa-font-*`) | Frame, Motion & `<GpuCanvas>` Character |
| :--- | :--- | :--- | :--- |
| **`darklit`** *(Default)* | Pure `#000000` void ground (`--oa-void`), `#09090B`–`#1C1C21` surfaces, `5–16%` white hairlines, `#F5F5F7` / `#A1A1A6` luminance hierarchy, semantic ring strokes only (`#4ADE80`, `#F06458`, `#F59E0B`, `#7AA2C4`) | `Psionic Sans` (`PsionicSans-Variable.woff2`) chrome + `Psionic Mono` (`PsionicMono-Variable.woff2`) code/diffs | Austere `1px` hairlines (`SciFiFrame` dormant/minimal), `140–220 ms` `cubic-bezier(0.22, 1, 0.36, 1)`, monochrome liquid-obsidian `PresenceOrb`. |
| **`arcade`** *(From `OpenAgentsInc/arcade`)* | `#000000` / `#030303` (`almostBlack`) ground, electric cyan HUD strokes (`#5BC6E0` tint, `cyan400` `#22d3ee`, `cyan500` `#06b6d4`, `cyan900` `#164e63` separators), translucent tactical fills (`rgba(69, 210, 255, 0.11)` / `0.05`), `#FFBB50` amber & `#C76542` warm accents, `#FFFFFF` / `#F4F2F1` ink | `Psionic Sans` (`PsionicSans-Variable.woff2`) chrome & body + `Psionic Mono` (`PsionicMono-Variable.woff2`) code/diffs + `Protomolecule` strictly for occasional display accents | Crisp `0px` tactical geometry activating `@openagentsinc/ui`'s **`SciFiFrame`** (`kranox`, `octagon`, `nefrex`, `nero`, `corners`, `lines` via `--oa-frame-*`) + `OpenAgentsInc/arcade` `FrameSquare` corner brackets & `300 ms` center-origin `scaleX`/`scaleY` border reveals, paired with cyan/amber HUD `<GpuCanvas>` `PresenceOrb` / `Faerie` shaders. |
| **Future Themes** | Registered in `UI_COLOR_THEMES` (`UiColorThemeSpec`) and CSS `@layer themes` token maps (`0` hardcoded hex values in components or shaders) | Tokenized via `--oa-font-sans`, `--oa-font-display`, `--oa-font-mono` (bundled in CAS `PMU1` slots) | Opts declaratively into `RingGlyph` / `SciFiFrame` / `<GpuCanvas>` `ThemeGpuGlobals` parameters without forking component trees. |

---

## 3. Psionic on Coalesce: Cloud, Paired Workstation, and On-Device Mobile ML

Coalesce treats **Psionic (`OpenAgentsInc/psionic`)** as a first-class, omnipresent runtime service (`PsionicService` in Effect v4)—never a bolted-on HTTP client. Because Psionic is authored in pure `#authority` Coax (`vendor/psionic/psionic/lib/`) over thin C/Metal/Vulkan/SIMD platform adapters (`vendor/psionic/psionic/platform/`), the **exact same Coax model admission, tokenization, quantization, and decision logic** compiles natively into Coalesce mobile and desktop binaries.

### 3.1 Three-Tier Psionic Execution Routing

Coalesce routes every ML workload across three execution tiers under a single `PsionicService` Effect interface, governed by latency, privacy, battery/thermal state, and model scale:

| Tier | Execution Locus | Concrete Psionic Models & Modules (`~/work/psionic`) | Latency & Privacy Posture |
| :--- | :--- | :--- | :--- |
| **Tier A: On-Device Mobile & Edge (`LocalOnDevice`)** | iPhone / iPad (`Metal 3/4` + `AMX/SIMD` + `CoreML`), Android (`Vulkan 1.1+` + `ARMv8.2+ dotprod/i8mm`), or Local Mac (`ergo-metal` / `inkling-metal`) | • **`FeZealotQ8` 96M Specialists** (`zealot-base-96m`, `94.57M` `GQA 12:2`, `95.19 MB` disk, `fast-encoder.coax`)<br>• **Speech & Turn Machine:** `psionic/lib/whisper/*`, `conformer.coax` + `tdt.coax` (`parakeet-metal.{h,c}`), `voice-pipeline.coax` (`vp-pipeline-v1`)<br>• **Embeddings & Vision Cache:** `vision-cache.coax`, `qwen4-vision.c`<br>• **Compact Offline Decoders (`0.6B`–`4B`):** `olmicro-metal.c`, `granite-metal.c`, `inkling-metal.c`, `qwen4-metal.c` (`PQ4A`/`IQ4_NL` + CPU-mmap PLE `ple.coax`)<br>• **OS Recap Helper (iOS/macOS 26+):** `psionic/lib/apple-fm.coax` (`FoundationModels`) | **`2–15 ms`** System-1 decisions; works **100% offline / airplane mode**; sensitive text is redacted **before** leaving the device. |
| **Tier B: Paired Workstation / Pylon (`PairedHost`, Mode 1)** | User's Mac Studio, Linux RTX workstation, or private Pylon paired via `psi pair` (`LAN` / `Tailscale` / `Blind TLS SNI Tunnel`) | • Resident `psionic-qwen4-serve` (`Qwen4-35B-A3B` hybrid Gated DeltaNet + QSA + MTP)<br>• Resident `psionic-inkling-serve` (`Inkling 2 Mini/Base`, `inkling-budget.coax`)<br>• Resident `gpt-oss-20b` (`gptoss.coax`) or `DeepSeek V4.1` (`deepseek-metal.c` / `deepseek-cuda.c`) | Local LAN/Tailnet speed; **zero chat payloads traverse OpenAgents servers**; full workstation repo/shell access. |
| **Tier C: OpenAgents Cloud (`CloudGateway`, Mode 2)** | `https://openagents.com/api/v1` Confidential H100 / Cloud TPU fleet | • Confidential TEE `psionic-qwen4-conf`, `psionic-inkling-serve`, `psionic-{csm,embed,transcribe}-serve`<br>• **100% of Google/Gemini calls** (`google/gemini-4-{neon,carbon,hydrogen}`, `google/gemini-3.8-flash`) strictly via `/api/v1` | Always reachable when workstation is asleep; **strictly obeys OpenAgents governance** (zero direct `generativelanguage.googleapis.com` or `GEMINI_API_KEY` calls). |

### 3.2 Five Concrete On-Device Mobile Psionic Workloads

Why run Psionic directly on a phone when heavy coding turns run on a paired workstation or cloud sandbox? Because **five high-frequency mobile loops are strictly better—faster, private, offline-capable, and zero-cost—when executed on-device**:

1. **On-Device `FeZealotQ8` System-1 Specialist Suite (`95.19 MB` Total Weight Footprint):**
   - **`Zealot-Redact` (`<|q:redact|>`):** Scans clipboard pastes, camera OCR snippets, voice transcripts, and `ATIF-v2.0` share exports on-device in `< 5 ms`, combining deterministic `secret-scrub.coax` with learned span redaction before a single byte hits the network.
   - **`Zealot-Gate` (`<|q:safety|>`):** Evaluates incoming remote tool/shell approval cards (`Needs input`) locally on the phone. Per `ZL-05` Layer-1 dominance, deterministic blocks in `approval-policy.coax` always win, while `Zealot-Gate` can tighten `allow → prompt/block` and surface risk rationales on the mobile approval sheet even if the remote harness is untrusted or third-party (`ExternalHarnessCatalog`). Inputs `> 4,096` tokens use strided `2K` max-risk pooling—never silent prefix truncation.
   - **`Zealot-Select` (`<|q:route|>`):** Powers `< 5 ms` offline intent classification in the mobile command bar—routing prompts to the right paired machine, repo worktree, or slash skill without waiting on a cellular round trip.
   - **`Zealot-Watchdog` (`<|q:watchdog|>`):** Scores streaming remote agent trajectories locally to badge stalled/looping sessions in the Triage Inbox without burning cloud judge tokens.
2. **Low-Latency Full-Duplex Speech (`Whisper` / `Parakeet-TDT` + `voice-pipeline.coax`):**
   - Connects native hardware-AEC (`AVAudioEngine.setVoiceProcessingEnabled(true)` on iOS; `AudioRecord` `VOICE_COMMUNICATION` + `AcousticEchoCanceler` on Android) into `psionic/lib/voice-pipeline.coax` (`vp-pipeline-v1` `10 ms` tick state machine) and `psionic/platform/parakeet-metal.c` / `psionic/lib/whisper/engine.coax`.
   - Supports **speculative partial-transcript prefill** (`VpConfig.quiet`): when the user pauses briefly, Psionic begins preparing the request on stable partial words and either commits seamlessly on `eot` confirmation or cleanly discards `wasted` speculative state if the user keeps speaking (`vp_until` / `vp_stop` barge-in verified across `400M` `#forall` steps).
3. **Zero-Copy Camera Vision & Screenshot Pre-Encoding (`qwen4-vision.c` & `vision-cache.coax`):**
   - When capturing whiteboard diagrams, UI bugs, or physical hardware from the mobile camera, on-device Psionic preprocesses and caches vision patch embeddings (`vision-cache.coax`) directly from the camera `CVPixelBuffer` / `AHardwareBuffer`, transmitting compact feature tokens or cropped regions rather than raw multi-megabyte burst photos over cellular links.
4. **Compact Offline Edge Generation (`0.6B`–`4B` `PQ4A` / `IQ4_NL` + CPU-Lazy-Mmap `PLE`):**
   - Using `psionic/lib/qwen4/{memory-budget.coax,ple.coax}` and `psionic/platform/{olmicro-metal.c,qwen4-metal.c,inkling-metal.c}`, users can opt into downloading a compact edge pack (`~450 MB`–`2.2 GB`) for offline diff review, note drafting, and local semantic search.
   - Crucially, **Per-Layer Embeddings (`ple_mmap_bytes` in `memory-budget.coax`) stay CPU lazy-`mmap()`ed** rather than resident in wired GPU memory—slashing active mobile GPU working-set pressure while keeping decode fluid on 8 GB iPhones and mid-tier Android phones.
5. **Calibrated Optional `apple-fm.coax` Recaps (`FoundationModels` on iOS/macOS 26+):**
   - On Apple Intelligence–eligible devices, Coalesce exposes `psionic/lib/apple-fm.coax` in-process via Swift `FoundationModels` for **zero-download thread title & status-bar recaps** (`op: "generate"`). Per Psionic's `2026-09-19` calibration invariant (`psionic/apple-fm/README.md`), `apple-fm` is **never** used as a calibrated probability/safety decision gate (`Zealot-Gate` owns calibrated System-1 decisions).

### 3.3 Mobile GPU & SIMD Backend Matrix for Psionic

| Platform | Primary Compute Backend | Secondary / Specialist Backend | Weight Memory Binding |
| :--- | :--- | :--- | :--- |
| **iOS / iPadOS `18+` (`arm64`)** | **`psionic/platform/metal-host.m`** (`coax metal-compute` MSL; Apple GPU Family 7–10 / Metal 3 & Metal 4 `pm_submit_async` double-buffered tickets) | `zealot-q8-simd-v1` (ARM NEON `dotprod`/`i8mm` + Accelerate) & optional public **`CoreML.framework`** bucketed `.mlmodelc` (**zero** private `AppleNeuralEngine.framework` symbols for App Store safety) | **`pm_wrap(mmap_ptr, page_aligned_len)` + `pm_mark_readonly` (`MTLResourceUsageRead`)**: zero-copy unified memory over clean file-backed pages. |
| **Android `10+` (`arm64-v8a`)** | **`psionic/platform/vulkan-host.c`** (`coax spirv --kernel` Vulkan `1.1+` compute pipelines with `VK_KHR_16bit_storage` / subgroup ops) | Checked Coax ARMv8.2+ `dotprod` / ARMv8.6 `i8mm` CPU SIMD (`PsionicHwDiag` automatic fallback on older Adreno/Mali drivers) | Read-only `mmap()` over `noBackupFilesDir` pack files imported via `VK_EXT_external_memory_host` or staged host-visible coherent SoC heaps. |
| **Desktop (`macOS` / `Linux` / `Windows`)** | Apple Silicon Metal 4 (`metal-host.m` respecting `/tmp/psionic-metal-heavy.lock` `#14688`) or NVIDIA CUDA (`cuda-host.c`) | Multi-core SIMD CPU (`CPU-f32-wide-v1` / `FeZealotQ8`) | Shared `~/.openagents/models/` CAS store across Desktop, `psionic-code` CLI, and local sidecars. |

### 3.4 Mobile Jetsam, Thermal & Background-GPU Survival Contract (`mobile-hw-policy.coax`)

Server and desktop inference engines assume stable power and swap space; **iOS and Android have zero user-space swap for dirty anonymous GPU pages and kill misbehaving apps instantly**. Coalesce enforces four hardware survival laws in `#authority` Coax (`runtime/local/coalesce/mobile-hw-policy.coax`, extending `psionic/lib/inkling-budget.coax` and `psionic/lib/qwen4/{hw-policy,memory-budget}.coax`):

```mermaid
stateDiagram-v2
  [*] --> ForegroundNominal: App Active (Thermal <= Fair, Jetsam >= 600 MiB)
  ForegroundNominal --> ForegroundThrottled: Thermal == Serious OR Low Power Mode
  ForegroundThrottled --> ForegroundCritical: Thermal == Critical OR os_proc_available_memory < 300 MiB
  ForegroundCritical --> ForegroundNominal: Thermal & Headroom Recovered

  ForegroundNominal --> BackgroundDraining: willResignActive / onStop
  ForegroundThrottled --> BackgroundDraining: willResignActive / onStop
  ForegroundCritical --> BackgroundDraining: willResignActive / onStop

  BackgroundDraining --> BackgroundSuspended: pm_wait(<=150ms) + Free Scratchpad + Close GPU Gate
  BackgroundSuspended --> ForegroundNominal: willEnterForeground (Re-admit Headroom & Reopen Gate)
```

1. **Pre-Allocation Jetsam Headroom Gate (`mhp_admit_model_load`):**
   - Before allocating any KV cache (`kv_cache_gpu_bytes`), SSM state (`recurrent_gpu_bytes`), or scratchpad (`scratchpad_gpu_bytes`), the native host samples iOS `os_proc_available_memory()` (or Android `ActivityManager.MemoryInfo.availMem`) and passes `(available_bytes, working_set_bytes, model_spec)` into `#authority mhp_admit_model_load`:

     $$
     B_{\text{dirty}} \le \min\bigl(B_{\text{workingSet}},\ \lfloor 0.45 \cdot B_{\text{jetsam}} \rfloor\bigr) - 256\ \text{MiB}
     $$

   - Here $B_{\text{dirty}}$ is `planned_dirty_bytes`, $B_{\text{workingSet}}$ is Metal/Vulkan `working_set_bytes`, and $B_{\text{jetsam}}$ is real-time `os_proc_available_memory()`. If capacity is insufficient, `mhp_admit_model_load` returns `MobileMemVerdict.refused` with `max_safe_ctx` (mirroring `inkling_vram_plan` in `psionic/lib/inkling-budget.coax`) and `PsionicService` transparently routes generation to `PairedHost` or `CloudGateway`—**never crashing the app**.
2. **Clean-Page `mmap` Invariant for Model Weights:**
   - Model `.safetensors` / `.gguf` / `.pq4a` / `.feq8` files are **never** `malloc`+`fread` copied into dirty anonymous RAM on mobile. They are `mmap(..., PROT_READ, MAP_PRIVATE, fd, 0)`ed and wrapped via `pm_wrap` + `pm_mark_readonly` (`psionic/platform/metal-host.h:76-78`) with `POSIX_FADV_RANDOM` / `madvise(MADV_FREE_REUSABLE)` on scratch arenas so XNU/Linux can reclaim clean weight pages instantaneously under OS memory pressure.
3. **Mandatory iOS Background GPU Drain (`0xdead10cc` / `gpusReturnNotPermittedKillClient` Immunity):**
   - iOS kills any process that encodes or leaves active `MTLCommandBuffer` work running after transitioning to the background (`gpusReturnNotPermittedKillClient`).
   - On `UIScene.willDeactivateNotification` / `didEnterBackgroundNotification`, Coalesce atomically flips `gpuSubmissionGate = CLOSED` (affecting **both** Psionic Metal kernels and Tier 2 `<GpuCanvas>` native underlays), signals active generation fibers to checkpoint/cancel, waits up to `150 ms` for in-flight `PmBatch` tickets (`pm_wait_ticket`), and frees transient `scratchpad_gpu_bytes`. Background push decryption in `NotificationServiceExtension` uses strictly pure CPU C11 (`libcoalesce_core.a`, `0` Metal symbols).
4. **Signed Content-Addressed Weight Store (`PMW1`):**
   - Downloaded mobile model packs live in `Application Support/OpenAgents/Models/blobs/<sha256>` with `NSURLIsExcludedFromBackupKey = true` (preventing multi-hundred-MB iCloud backup bloat) and Android `Context.noBackupFilesDir`, admitted via `psionic/lib/model-io/` streaming SHA-256 + Ed25519 manifest checks before `mmap`.

---

## 4. GPU Graphics in Coalesce: Where `<GpuCanvas>` Belongs

A central design question for Coalesce is: **when `@openagentsinc/ui` wants to draw real GPU graphics—fluid shaders, high-density graphs, spectrograms, live Psionic tensor/vision views, or 3D scenes—where does that capability live, and how does it avoid repeating `WGPUI` / `Coax Native #13645`?**

### 4.1 The Boundary Law: DOM Owns Chrome & Prose; `<GpuCanvas>` Owns Continuous Fields, Topologies & Tensors

Coalesce draws a crisp, permanent line inside **`packages/ui` (`@openagentsinc/ui`)**:

- **Never render text inputs, buttons, prose, diffs, or inspectors inside a GPU canvas:** Typography (`--oa-font-sans`, `--oa-font-display`, `--oa-font-mono`), `RowList`, `InspectorCard`, `Drawer`, `DiffView`, `Markdown`, `SciFiFrame` HUD chrome, IME composition, selection handles, and VoiceOver/TalkBack remain 100% standard `@openagentsinc/ui` HTML/CSS/SVG elements across every theme (`darklit`, `arcade`, etc.).
- **Use `<GpuCanvas>` (`packages/ui/src/GpuCanvas.ts`) as a composable slot *inside* `@openagentsinc/ui` whenever DOM/CSS/SVG hits a visual or throughput ceiling:**
  1. **Procedural & Audio-Reactive Presence (`PresenceOrb` 2.0 & `Arcade` `Faerie`):** Upgrades `packages/ui/src/PresenceOrb.ts` from 3 CSS blurred `<span>` blobs to an optional 120 Hz raymarched SDF + harmonic voice-level rim shader driven by `ThemeGpuGlobals` (rendering liquid monochrome obsidian under `darklit` and cyan/amber holographic `Faerie`/HUD energy fields under `arcade`), while keeping the exact same `<button>` wrapper, `aria-live="polite"` status node, and `prefers-reduced-motion` static fallback!
  2. **Large-Scale Topologies (`SplineGraph`, `DataflowGraph`, `EnvironmentsTopologyMap` at `250`–`50,000` Nodes):** Below `~200` nodes, `SplineGraph.ts` and `DataflowGraph.ts` render crisp `<svg>` paths. Above `200` nodes (multi-agent `/teamwork` swarms, memory/citation graphs, compiler dependency DAGs), `<GpuCanvas>` renders instanced analytic anti-aliased cubic Béziers and SDF rings in `< 0.4 ms`/frame while projecting focused/hovered node labels and ARIA keyboard focus (`splineGraphKey` / `dataflowGraphKey`) as a synchronized DOM overlay.
  3. **Live Voice & Signal Telemetry (`VoiceWaveformCanvas`, Token-Entropy & Calibration Scatterfields):** `60/120 Hz` scrolling VAD/AEC waveforms fed from Coax `voice-vad` binary slots and `ZealotEvalWorkbench` / `ZealotTrainingExplorer` million-point loss/calibration plots.
  4. **Zero-Copy Psionic Vision, Tensor & 3D Viewports (`mode: "native-underlay"`):** Live camera + `qwen4-vision` feature heatmaps, articulated robotics kinematics (`psionic/examples/panda-kinematics.coax`), and embedded 3D `OpenAgentsInc/worlds` scenes sharing `MTLBuffer` / `IOSurface` / `AHardwareBuffer` memory directly with native Coax & Psionic.

### 4.2 Exact Ownership Map Across the Monorepo

Every piece of the GPU stack has **one canonical home** within the 8-root-directory repository layout (`#14812`):

| Concern | Canonical Location | Why It Belongs Here |
| :--- | :--- | :--- |
| **`<GpuCanvas>` Component, `GpuDeviceService` & Built-In Visuals** | `packages/ui/src/GpuCanvas.ts` & `packages/ui/src/gpu/{GpuDeviceService.ts,ThemeUniforms.ts,GpuGraphLayer.ts,OrbShader.ts}` | Lives alongside `Theme.ts`, `SciFiFrame.ts`, `PresenceOrb.ts`, and `SplineGraph.ts` so **Web, Desktop, and Mobile consume one identical, multi-theme `@openagentsinc/ui` component API** with Effect `Scope` resource safety and `@anomaly/tear-browser` testability. |
| **Single-Source Checked Shaders & Frame Admission** | `vendor/coax/coax/lib/gpu/{types,frame,formats,registry}.coax` + `packages/ui/src/gpu/shaders/*.coax` | Coax `0.54.2+` **already compiles one `.coax` shader/kernel file to WebGPU WGSL (`coax wgsl`), Metal (`coax metal` / `coax metal-compute`), and Vulkan SPIR-V (`coax spirv`)**—allowing SDF/curve/color math to pass CPU `#test`/`#forall` NaN & bounds proofs before lowering to GPU bytecode! |
| **Zero-Copy Native Underlay Compositor (Tier 2)** | `apps/<app>/ios/Sources/CoalesceGpuCompositor.swift` (`CAMetalLayer` + `IOSurface`) & `apps/<app>/android/.../CoalesceGpuCompositor.kt` + JNI (`SurfaceView` + `AHardwareBuffer` Vulkan) | Only the native OS window server can composite a zero-copy `MTLTexture` / `VkImage` produced by in-process **Psionic** (`metal-host.m` / `vulkan-host.c`) or Camera hardware without copying pixels through WebKit/Blink IPC. |
| **GPU-Resident ML Tensors & Compute Kernels** | `vendor/psionic/psionic/{lib,kernels,platform}/` | Keeps ML tensor lifetimes, `PmBuffer` unified-memory wrapping, and compute dispatches owned cleanly by Psionic, exporting read-only `GpuTextureHandle` / `CoalesceShmSlot` descriptors to Coalesce. |

### 4.3 One `<GpuCanvas>` Component, Two Execution Tiers

```mermaid
flowchart LR
  subgraph UI["@openagentsinc/ui: GpuCanvas(h, options)"]
    API["Declarative Props: mode ('webgpu' | 'native-underlay' | 'auto'), shader, uniforms, binarySlot, reducedMotionFallback, overlaySlot"]
  end

  subgraph Tier1["Tier 1: In-DOM WebGPU (Default — 90% of UI Graphics)"]
    WGPU["HTML <canvas> + navigator.gpu (WebKit WebGPU->Metal on iOS/macOS, Blink Dawn->Vulkan on Android/Desktop/Web)"]
    WGSL["Compiled via 'coax wgsl' (or raw WGSL): <50ms Vite HMR & Full PMU1 OTA Updates!"]
    SHM["Optional Zero-JSON Binary Input via psionic://shm/<slot> -> device.queue.writeBuffer"]
    SHM --> WGPU
    WGSL --> WGPU
  end

  subgraph Tier2["Tier 2: Zero-Copy Native Underlay (For GPU-Resident Psionic Tensors, Camera & 3D Worlds)"]
    CUTOUT["Transparent DOM Cutout (background: transparent; webView.isOpaque = false over Theme Window Ground)"]
    SYNC["ResizeObserver + Scroll Clip -> gpu.surface.syncRect ({id, rect, clipRect, dpr, visible})"]
    METAL_VK["Native CAMetalLayer (IOSurface / PmBuffer) on iOS/macOS & SurfaceView (AHardwareBuffer Vulkan) on Android"]
    CUTOUT --> SYNC --> METAL_VK
  end

  API -->|"mode: 'webgpu'"| Tier1
  API -->|"mode: 'native-underlay'"| Tier2
```

#### Tier 1: In-DOM WebGPU (`mode: "webgpu"`, Default)
- **Supported Where WebGPU Is Exposed:** Safari / `WKWebView` on **iOS `26.0+`** & macOS (requires a **Secure Context** — custom schemes like `psionic:` do *not* expose `navigator.gpu` without a loopback/HTTPS origin; on iOS `18–25` and custom schemes, use Tier 2 native Metal below), Android `WebView` / Chrome `121+` (device/driver dependent), and Electron Desktop (Blink Dawn backed by Vulkan / D3D12 / Metal).
- **Why It Is Default:** Participates naturally in CSS Flexbox/Grid, `ScrollArea` clipping, `Drawer` z-index stacking, and `15%` focus dimming (`DESIGN-BIBLE.md` Principle 12). Best of all, **new `.coax → .wgsl` shaders hot-reload in `< 50 ms` during `vp dev` and ship over `PMU1` signed OTA in seconds without an App Store or Play Store binary submission**.
- **Shared Singleton `GPUDevice` (`GpuDeviceService`):** Browsers and `WKWebView` cap active `GPUAdapter`/`GPUDevice` instances per page. `GpuDeviceService` acquires **one** Effect `Scope`-managed `GPUDevice` lazily when the first `<GpuCanvas>` mounts, multiplexes per-canvas `GPUCanvasContext` configurations (`bgra8unorm` / `rgba16float`, `alphaMode: "premultiplied"`), and automatically rebuilds pipelines from CPU-retained descriptors if `device.lost` fires after an OS sleep/wake cycle (`coax/lib/gpu/README.md`).

#### Tier 2: Zero-Copy Native GPU Underlay (`mode: "native-underlay"`, Peak iOS `18+` Path)
- **When to Use It:** Whenever you want **peak 120 Hz ProMotion iOS `18+` 3D graphics without WebGPU OS-floor or Secure Context constraints** (procedural raymarched backdrops, orbs, volumetric grids), **or** whenever pixel/vertex data already resides in native device memory (`PmBuffer` / `MTLTexture` in `psionic/platform/metal-host.m`, `CVPixelBuffer` from `AVCaptureSession`, `AHardwareBuffer` from Android `CameraX`/Vulkan) where copying `3840×2160×4` bytes (`33 MB`/frame = `4 GB/s` at `120 Hz`) into WebView JS memory would be physically prohibitive.
- **Shipped iOS Reference Implementation (Pair / Login Screen Backdrop):**
  - **Control RPC (`gpu.surface.set`, 41st `oa.psionic.mobile.v1` RPC):** Declared in `packages/shared/src/mobile-bridge.ts`, admitted by `#authority` Coax (`pmc_admit_rpc` in `runtime/local/mobile/psionic-mobile-core.coax`), routed in `apps/psionic-mobile/ios/Sources/MobileBridgeHost.swift`, and safely stubbed (`gpuBackend: "none"`) on Web/Android fallback.
  - **Native Compositor & Shader:** `apps/psionic-mobile/ios/Sources/CoalesceGpuCompositor.swift` (`MTKView` inserted beneath transparent `WKWebView` in `MobileWebViewController.swift`, `CoreMotion` tilt parallax, `120 Hz` ProMotion cap, automatic pause on background/hidden/reduced-motion) + `apps/psionic-mobile/ios/Sources/PsionicBackdropShaders.metal` (clean Psionic `#6bc3d8` receding 3D perspective horizon grid on `#000000` OLED void with radial pulse waves, cool blue horizon glow, parallax micro-motes, and anti-banding dither).
  - **WebUI Integration:** `apps/psionic-mobile/src/coalesceBackdrop.ts` activates `data-coalesce-underlay="active"` on `<html>` strictly when the host confirms `gpuBackend: "metal"` and `visible: true`, enabling transparent shell backgrounds + frosted `backdrop-filter: blur(...)` glass over the live 3D scene on both `renderZeratulPairScreen()` and `renderPairingGate()`, then pausing the GPU (`visible: false`) immediately on exiting Pair.
- **How Punch-Through Compositing Works Cleanly Across Themes (`Darklit`, `Arcade`, ...):**
  1. The native OS root window background tracks `UiColorThemeSpec.windowBackgroundHex` (`#000000` in `darklit`, `#030303`/`#000000` in `arcade`), `CoalesceGpuCompositor` renders `CAMetalLayer` / `SurfaceView` views directly above the root window, and `WKWebView` (`isOpaque = false`, `underPageBackgroundColor = .clear`) / Android `WebView` (`Color.TRANSPARENT`) sits above the GPU layer.
  2. `<GpuCanvas mode="native-underlay">` marks its bounding box with `data-coalesce-underlay="<surfaceId>"` and transparent CSS background while rendering any optional `overlay` slot (`RingGlyph`, `SciFiFrame` HUD brackets, `InspectorCard`, axis ticks, accessible `<button>` hit regions) directly in crisp HTML **above** the live native GPU pixels!
  3. On mount, resize, and scroll, `GpuSurfaceController` posts `{ surfaceId, x, y, width, height, clipX, clipY, clipW, clipH, dpr, visible }` to `CoalesceGpuCompositor`, which updates the native layer's `frame` and Metal/Vulkan scissor rect in lockstep and automatically halts rendering whenever `visible == false` or `gpuSubmissionGate == CLOSED` (backgrounded).

### 4.4 Concrete TypeScript + Coax `<GpuCanvas>` API Contract

Following the exact `Mount`-based component pattern of `packages/ui/src/SciFiFrame.ts`:

```ts
// packages/ui/src/GpuCanvas.ts (@openagentsinc/ui)
import type { Stream } from "effect"
import type { Html } from "effect/ui/html"
import type { UiColorThemeId, UiSlot } from "./types.ts"

export type GpuCanvasMode = "webgpu" | "native-underlay" | "auto"
export type GpuRedrawPolicy = "on-change" | "animated"

export interface ThemeGpuGlobals {
  readonly widthPhysical: number
  readonly heightPhysical: number
  readonly dpr: number
  readonly timeSec: number
  readonly deltaSec: number
  readonly reducedMotion: boolean
  readonly themeId: UiColorThemeId
  /** Numeric shader discriminant (0 = darklit, 1 = arcade, ...). */
  readonly themeCode: number
  /** Resolved RGBA [0..1] values from active theme CSS custom properties (--oa-* & --oa-frame-*). */
  readonly canvasGround: readonly [number, number, number, number]
  readonly inkPrimary: readonly [number, number, number, number]
  readonly inkMuted: readonly [number, number, number, number]
  readonly accentTint: readonly [number, number, number, number]
  readonly frameLine: readonly [number, number, number, number]
  readonly semOk: readonly [number, number, number, number]
  readonly semAlert: readonly [number, number, number, number]
  readonly semWarn: readonly [number, number, number, number]
  readonly semInfo: readonly [number, number, number, number]
}

export interface CoaxWgslArtifact {
  readonly kind: "coax-wgsl-v1"
  readonly moduleId: string
  readonly wgsl: string
  readonly vertexEntry: string
  readonly fragmentEntry: string
  readonly computeEntry?: string | undefined
  readonly uniformBytes: number
}

export interface GpuCanvasPointerHit {
  readonly logicalX: number
  readonly logicalY: number
  readonly normalizedX: number
  readonly normalizedY: number
}

export interface GpuCanvasOptions<Msg, U = Uint8Array, R = never> {
  readonly key?: string | undefined
  /** Required accessible label (or set `decorative: true` when paired with adjacent ARIA state). */
  readonly label?: string | undefined
  readonly decorative?: boolean | undefined
  /** Defaults to `"webgpu"`. Use `"native-underlay"` for zero-copy Psionic/Camera/Worlds surfaces. */
  readonly mode?: GpuCanvasMode | undefined
  /** `"on-change"` renders 0 idle frames (0 watts); `"animated"` runs at ProMotion/60Hz while visible. */
  readonly redraw?: GpuRedrawPolicy | undefined
  /** Cap frame rate on battery/thermal-constrained surfaces (e.g. 30, 60, 120). */
  readonly maxFps?: 30 | 60 | 120 | undefined
  /** Tier 1 shader compiled via `coax wgsl` (hot-swappable via Vite HMR & PMU1 OTA). */
  readonly shader?: CoaxWgslArtifact | undefined
  /** Packed uniform payload or Effect Stream of high-frequency uniform/instance updates. */
  readonly uniforms?: U | Stream.Stream<U> | undefined
  readonly packUniforms?: ((u: U, globals: ThemeGpuGlobals, out: DataView) => void) | undefined
  /** Optional zero-JSON Coalesce binary slot (`psionic://shm/<slot>`) bound as a storage buffer. */
  readonly binarySlotId?: string | undefined
  /** Tier 2 native surface identifier (e.g. `"psionic.visionPreview"`, `"worlds.viewport"`). */
  readonly nativeSurfaceKind?: string | undefined
  /** Mandatory theme-aware DOM fallback rendered when WebGPU is unavailable or `prefers-reduced-motion` demands a static glyph. */
  readonly fallback: UiSlot<Msg, R>
  /** Crisp HTML/ARIA overlay rendered directly above the canvas (labels, RingGlyphs, SciFiFrames, InspectorCards). */
  readonly overlay?: UiSlot<Msg, R> | undefined
  readonly onPointerSelect?: ((hit: GpuCanvasPointerHit) => Msg) | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export declare const GpuCanvas: <Msg, U = Uint8Array, R = never>(
  h: Html.H<Msg>,
  options: GpuCanvasOptions<Msg, U, R>
) => Html.Html<Msg, R>
```

And the matching **single-source `.coax` shader workflow** compiled at build/HMR time:

```sh
# 1. Run CPU #test / #forall numerical & bounds proofs on the shader math first:
./vendor/coax/coax/bin/coax test packages/ui/src/gpu/shaders/presence-orb.coax

# 2. Emit WebGPU WGSL for Tier 1 (<GpuCanvas mode="webgpu"> — HMR + PMU1 OTA):
./vendor/coax/coax/bin/coax wgsl packages/ui/src/gpu/shaders/presence-orb.coax \
  --vertices orb_vs --fragments orb_fs --bindings orb_bindings \
  -o packages/ui/src/gpu/generated/presence-orb.wgsl

# 3. Emit Metal MSL & Vulkan SPIR-V when shared with Tier 2 native underlays:
./vendor/coax/coax/bin/coax metal packages/ui/src/gpu/shaders/presence-orb.coax \
  --vertex orb_vs --fragment orb_fs -o runtime/local/coalesce/generated/presence-orb.metal
./vendor/coax/coax/bin/coax spirv packages/ui/src/gpu/shaders/presence-orb.coax \
  --vertex orb_vs --fragment orb_fs -o runtime/local/coalesce/generated/presence-orb.spv
```

### 4.5 Multi-Theme Token Sync, Power Efficiency & `@anomaly/tear` Verification Rules for `<GpuCanvas>`

1. **Zero Idle Battery Drain:** `redraw: "on-change"` is the default—a static `SplineGraph` or `TensorHeatmapCanvas` draws **exactly 1 frame** on data/theme/resize change and then consumes `0%` CPU/GPU. Even `redraw: "animated"` (`PresenceOrb` while `listening`/`thinking`/`speaking`) automatically pauses its `requestAnimationFrame` / `CADisplayLink` loop within `1` frame whenever `IntersectionObserver` reports `isIntersecting == false` or `document.visibilityState == "hidden"`.
2. **Live Multi-Theme Token Fidelity (`0` Hardcoded Shader Colors):** `GpuSurfaceController` subscribes to `Theme.ts` (`data-color-theme` changes across `darklit`, `arcade`, and future themes) and resolves live CSS custom properties (`--oa-void`, `--oa-ink-primary`, `--oa-frame-line`, `--oa-sem-*`) into `ThemeGpuGlobals`—so switching between `Darklit` and `Arcade` updates every mounted WebGPU and native-underlay surface instantaneously with zero hardcoded hex literals in `.coax` / `.wgsl` shaders.
3. **Deterministic Headless Testing (`@anomaly/tear-browser`):** Under Vitest and `*.tear.tsx` model tests, `GpuDeviceTestLayer` records every lifecycle transition (`mounted`, `resized`, `uniformSeq`, `binarySlotRead`, `pausedOffscreen`, `deviceLostRecovered`, `reducedMotionFallbackActive`) and runs the `.coax` shader reference functions on CPU so CI verifies visual state invariants without requiring physical GPU drivers.

---

## 5. Repository Layout & Migration Path from `apps/psionic-mobile`

Coalesce introduces **zero new root directories** (`#14812` 8-root-directory invariant) and **zero bloat** to `apps/psionic-code` (`verify:purity`). Instead, it cleanly extracts the reusable bridge, binary-slot, Psionic mobile runtime, and OTA machinery already proven in `apps/psionic-mobile` (`v0.6.0`) into shared workspace & runtime modules:

```text
packages/
  ui/                                    # @openagentsinc/ui — Multi-theme Effect UI (Darklit + Arcade + ...) & GPU Canvas
    src/
      Theme.ts                           # Pluggable UiColorThemeSpec registry (darklit, arcade, ...) & CSS/host sync
      GpuCanvas.ts                       # Declarative Tier 1 (WebGPU) + Tier 2 (Native Underlay) component
      gpu/
        GpuDeviceService.ts              # Scope-managed singleton GPUDevice + device-lost recovery
        GpuSurfaceController.ts          # DPR ResizeObserver, IntersectionObserver 0-watt pause, underlay sync
        ThemeUniforms.ts                 # Resolves active theme --oa-* & --oa-frame-* tokens into GPU uniforms
        shaders/                         # Checked .coax visual/compute shaders -> generated/*.wgsl
  coalesce/                              # @openagentsinc/coalesce — Cross-platform Effect v4 host & ML SDK
    src/
      CoalesceHostPort.ts                # Control RPC + zero-copy CoalesceBinaryPort (shm/ArrayBuffer)
      CoalesceHmrAndOta.ts               # PSB1-style data snapshot handoff + PMU1 safe-boundary supervisor
      PsionicService.ts                  # Unified 3-tier Psionic Effect service (OnDevice / PairedHost / Cloud)
      testing/CoalesceTearTestLayer.ts   # Deterministic @anomaly/tear host, network, OTA & GPU simulator

runtime/local/
  mobile/                                # Existing shipped libpsionic_mobile_core.coax (v0.6.0)
  coalesce/                              # Generalized #authority Coax C11 core (libcoalesce_core.{a,so,dylib})
    coalesce-core.coax                   # Root #export_c unit (RPC/scheme/shm admission, 0 surviving mutants)
    ota-pmu1.coax                        # #authority Ed25519 PMU1 verify, runtimeFingerprint, 2-strike quarantine
    oa3e-transport.coax                  # #authority X25519+ML-KEM-768, AES-256-GCM, replay fence
    mobile-hw-policy.coax                # #authority Jetsam <=45% admission, thermal governor, bg GPU gate
    psionic-mobile-bridge.coax           # #authority C11 glue into vendor/psionic (FeZealotQ8, Parakeet/Whisper, mmap)

apps/
  psionic-mobile/                        # First flagship Coalesce app (iOS 18+ TestFlight & Android 10+ NDK)
  desktop/                               # Desktop consumer of @openagentsinc/{ui,coalesce} + staged Psionic
  web/                                   # Browser consumer of @openagentsinc/ui (Tier 1 WebGPU GpuCanvas)

scripts/
  check-coalesce-bridge.mjs              # Enforces 1:1 TS <-> Coax <-> Swift <-> Kotlin RPC/SHM parity & runtimeFingerprint
  vite-plugin-coax-wgsl.mjs              # Compiles .coax shaders to .wgsl on save for <50ms GpuCanvas HMR
```

---

## 6. Sequenced Rollout Plan & E2E Verification Gates (`Waves C0–C5`)

Every wave follows OpenAgents' non-negotiable completion rule (**"Done = real installed thing works E2E"** across real Simulator/Emulator/Desktop/Web builds, `#authority` `0`-mutant proofs, and `@anomaly/tear` model suites):

| Wave | Scope & Deliverable | Mandatory Verification Gates |
| :--- | :--- | :--- |
| **`C0`** | **Extract `@openagentsinc/coalesce` & Binary Slot Plane (`psionic://shm/`):** Promote `apps/psionic-mobile/src/bridge.ts` + `runtime/local/mobile/psionic-mobile-core.coax` into `@openagentsinc/coalesce` + `runtime/local/coalesce/` with zero-base64 binary slot reads on iOS `WKURLSchemeHandler` & Android `WebViewAssetLoader`, plus `check-coalesce-bridge.mjs`. | `coax test` + `coax mutate --changed origin/main` (`0` mutants); `coax deps --stack --release` (`<= 256 KiB`); Tear differential binary-slot throughput & bounds PBT (`coalesceBinarySlot.pbt.test.ts`); iOS + Android E2E `Float32Array` round-trip (`0` JSON/base64). |
| **`C1`** | **`<GpuCanvas>` Tier 1 (`mode: "webgpu"`) + `coax wgsl` HMR in `@openagentsinc/ui`:** Ship `packages/ui/src/GpuCanvas.ts`, `GpuDeviceService`, `vite-plugin-coax-wgsl.mjs`, GPU-upgraded `PresenceOrb`, and `VoiceWaveformCanvas` with automatic `prefers-reduced-motion` & off-screen `0`-watt pause. | `pnpm check:packages && pnpm test:packages`; `pnpm audit:wordiness:check && pnpm design:lint:check`; `gpuCanvasLifecycle.tear.tsx` registered in `scripts/tear-runner.mjs` (`--fixed` + `test:tear:planted`); live `tool.sh shot --keep` + iOS Simulator & Android Emulator WebGPU frame receipts. |
| **`C2`** | **On-Device Mobile Psionic Foundation (`FeZealotQ8` 96M + `mobile-hw-policy.coax` + `PMW1` Weight Store):** Wire `PsionicService` Tier A on iOS (`metal-host.m` `pm_wrap` clean `mmap` + `zealot-q8-simd-v1`) and Android (`vulkan-host.c` / ARM `dotprod`/`i8mm`), shipping on-device `Zealot-Redact`, `Zealot-Gate`, and `Zealot-Select` + iOS `willResignActive` GPU-drain guard. | `coax mutate runtime/local/coalesce/mobile-hw-policy.coax` (`0` mutants); `FE_CARD_KL <= 0.001` parity vs `fe-f64-reference-v1`; simulated background/foreground stress loop on iOS (`100` cycles, `0` `0xdead10cc`/GPU kills, Jetsam `<= 45%` verified); airplane-mode mobile `Zealot-Redact` + `Zealot-Gate` E2E test. |
| **`C3`** | **On-Device Psionic Speech (`Parakeet-TDT` / `Whisper` + `vp-pipeline-v1` Full-Duplex Voice):** Connect iOS `AVAudioEngine` & Android `AudioRecord` hardware-AEC streams into `voice-pipeline.coax` + `parakeet-metal.c` / `whisper/engine.coax` and render live spectrograms on `<GpuCanvas>`. | `< 250 ms` acoustic barge-in latency receipt; airplane-mode dictation E2E on iOS & Android; `voicePipelineMobile.tear.ts` verifying speculative partial-transcript commit & discard parity with `psionic/lib/voice-pipeline.coax`. |
| **`C4`** | **`<GpuCanvas>` Tier 2 Zero-Copy Native Underlay (`CAMetalLayer` + `SurfaceView` Vulkan) & `GpuGraphLayer`:** Ship `CoalesceGpuCompositor.{swift,kt}` transparent punch-through compositing for zero-copy Psionic `qwen4-vision` camera overlays & `10,000`-node `SplineGraph` / `DataflowGraph` GPU instancing with DOM ARIA overlays. | `60/120 Hz` frame-time budget check (`< 2 ms` CPU/frame at `10,000` nodes); zero-copy `CVPixelBuffer` / `AHardwareBuffer` → Psionic → underlay render receipt with crisp HTML `InspectorCard` overlaid on `#000000` ground; VoiceOver/keyboard graph traversal parity check. |
| **`C5`** | **`PMU1` Signed JS/CSS/WGSL OTA + Compact Offline Decoders (`PQ4A`/`IQ4_NL` + `apple-fm.coax`):** Enable hot-shipping updated `@openagentsinc/ui` screens and `coax wgsl` `<GpuCanvas>` shaders via `PMU1` Ed25519 CAS deltas (`30s` health window + 2-strike rollback), plus opt-in compact offline decoders (`ple_mmap_bytes` CPU-lazy-mmap) & `apple-fm.coax` recaps. | Live `PMU1` OTA promotion + simulated bad-shader/throw 2-strike rollback E2E on TestFlight-configured iOS & Android builds; offline compact-model turn completion under thermal/Jetsam caps. |
