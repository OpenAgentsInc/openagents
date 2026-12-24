# Effect in Coax, 3D-Centric Coax UI & the Unified Coalesce Architecture

- **Status:** Canonical Companion Language & 3D UI Specification (`2026-12-24` — Tracked in Epic [`#15083`](https://github.com/OpenAgentsInc/openagents/issues/15083): [`#15078`](https://github.com/OpenAgentsInc/openagents/issues/15078), [`#15054`](https://github.com/OpenAgentsInc/openagents/issues/15054), [`#15055`](https://github.com/OpenAgentsInc/openagents/issues/15055), [`#15079`](https://github.com/OpenAgentsInc/openagents/issues/15079), [`#15080`](https://github.com/OpenAgentsInc/openagents/issues/15080), [`#15053`](https://github.com/OpenAgentsInc/openagents/issues/15053), [`#15056`](https://github.com/OpenAgentsInc/openagents/issues/15056), [`#15081`](https://github.com/OpenAgentsInc/openagents/issues/15081), [`#15082`](https://github.com/OpenAgentsInc/openagents/issues/15082); Parallel Voice Epic [`#15077`](https://github.com/OpenAgentsInc/openagents/issues/15077))
- **Baselines:**
  - `OpenAgentsInc/openagents` `origin/main` @ `d0526563bd` (`apps/psionic-mobile` `0.7.0` TestFlight build `12` with shipped Phases 1–5 zero-WebKit Pure-GPU Metal 3D Pair HUD, `pair.openNative` + `gpu.surface.set`, **42/42** locked RPCs, `CoalesceGpuCompositor` Tier-2 underlay, and `ZealotGymHost` `#15059`; Coalesce Native Voice Epic `#15077` [`#15073`–`#15076`]; `apps/psionic-code` `v0.7.0-rc.4`)
  - `OpenAgentsInc/coax` (`vendor/coax` `v0.54.2+`: `#authority`, `#effects`, `coax.effects.v1` in `coax/lib/compiler/effects.coax`, `#transaction`, `#persisted`, `coax compat`, `Handle(T)`/`Store(T)`, `coax/lib/gpu/*`, `coax/lib/ui_core/*`, `coax c` / `coax wasm` / `coax metal` / `coax metal-compute` / `coax spirv` / `coax wgsl` / `coax cuda`)
  - `OpenAgentsInc/psionic` (`vendor/psionic`: `FeZealotQ8` `96M` + `ZCT1` cartridges, `parakeet` `.pq8` / `0.6b-v3` FastConformer-TDT + 4-nat `vocab.coax`/`rescore.coax`, `whisper` quantized `ggml`, `voice-pipeline.coax` `vp-pipeline-v1`, `qwen4-vision`, `PQ4A` decoders)
  - Reverse-Engineering Grounding (`~/work/re`): `anomalyco/blood` (`v0.0.19` @ `2d107f13`, `3.81M` LOC + 10 sibling repos + `apps/psionic-code-blood` `v0.2.0` `#15051`, `BLD-01`..`BLD-27`), `anomalyco/hex` (`v3.9.1` @ `08619739`, `HEX-01`..`HEX-22`), and `anomalyco/opencode-mobile` (`ios/v0.575.12` @ `d69d73f`, `OVGAP-01`..`OVGAP-03`)
- **Companion Specifications:**
  - [Coalesce Framework Specification](../mobile/coalesce-spec.md) (see especially §4.1–§4.4 Tier 3 `mode: "pure-gpu"`, §4.6 Effect-in-Coax, and §6 Waves `C6`–`C7`)
  - [Pure-GPU Pair HUD Specification](../mobile/pure-gpu-pair-hud-spec.md)
  - [Psionic Code Mobile — Native Voice & On-Device Dictation Specification (`#15077`)](../voice/psionic-mobile-native-voice-spec.md)
  - [Blood Mobile Suitability & Effect/Coax Absorption Assessment](../mobile/blood-language-mobile-and-effect-coax-assessment.md)
  - [Effect-3D Ecosystem Audit](../3d/2026-12-24-effect-3d-ecosystem-audit.md)

---

## 1. Strategic Convergence: 3D UI, Effect-in-Coax, Psionic & Native Voice

Three concrete engineering milestones converged on `2026-12-22`–`2026-12-24` to expand **Coax** into cross-platform 3D/GPU UI and Effect-grade service composition inside **Coalesce**:

1. **Zero-WebKit Pure-GPU 3D UI Is Proven in Production (`apps/psionic-mobile` `0.7.0` Build `12`):**
   - Rebuilding the Psionic Code Mobile Pair / Log in & `"Pair new Mac"` flow as a pure native Metal (`MTKView`) 3D HUD (`PureGpuPairViewController.swift` + `PureGpuPairShaders.metal`, `30fc1e8e02`..`3b98424649`) eliminated `com.apple.WebKit.WebContent` (`~46 MiB` observed immediately post-boot) completely until a paired workbench chat actually opens.
   - Crucially, shipping Phases 1–5 solved the exact pitfalls that sank Nov 2026's `Coax Native #13645` (`gpu-page.coax`):
     - **Keep OS text input native, not the whole WebView:** Positioning a 1:1 transparent native `UITextField` (`EditText` on Android, `<textarea>` on Web) over the projected 3D input rect preserves CJK/UTF-16 marked-text IME, dictation, AutoFill, selection loupes, and paste menus at `0 MB` WebView RAM cost.
     - **Stationary, flat-facing sculpted 3D HUD geometry:** Controls never rotate, wobble, or bob (`0ba6840b1a`). Depth comes from bevelled obsidian/glass SDF lighting (`sdRoundBox`), tactile Z-spring press depression, Fresnel `#6bc3d8` Psionic ice-blue rim glow on `#000000` OLED void, crisp `PsionicSans-Variable.ttf` / `PsionicMono-Variable.ttf` typography, zero-copy `CVMetalTextureCache` live QR camera scanning, exact 1:1 shader-camera projection for hit-testing, and mirrored `UIAccessibilityElement`s.
   - **Why Coax must own this next (`Tier 3`, `Wave C6`):** Hand-duplicating camera constants (`camPos`, `camTarget`, `camFocal`), widget 3D coordinates, springs, hit-test projection, and shaders across Swift and `.metal` makes each screen iOS-only. Moving the draw-list, 3D layout, springs, and shaders into single-source **Coax** (`coax/lib/ui_core/backend/gpu.coax` + `coax/lib/ui3d/` + `coax/lib/gpu/*`) lowers one verified `.coax` scene to **Metal (`coax metal`), Vulkan SPIR-V (`coax spirv`), and WebGPU WGSL (`coax wgsl`)** across iOS, macOS, Android, Linux, Windows, and Web.
2. **Blood (`anomalyco/blood` `v0.0.19`) Demonstrated How to Bring the Best of Effect-TS into Zero-GC Native Code:**
   - Authored by Kit Langton, Dax Raad, and `kommander` (`~/work/re/investigations/blood/` Chapters `01`–`06`), Blood brought **Effect v4's programming model** (`service`, `layer`, `provide`, `needs {}`, `fails {}`, root-only transitive `Grant { via }` chains, `Tasks.Deterministic` + `SimClock`, `PURE` `INPUTS`-tracked test memoization, and `pkg/verify` state-space/mutation checking) plus a **4-phase `@budget(max_heap_allocs: 0)` GPU/TUI `slab` engine** (`pkg/ui` `248K` LOC, `pkg/tui`, `BLOODSHOT`) into AOT native code.
   - Our live Apple M5 Max port (`apps/psionic-code-blood/` `v0.2.0`, `#15051`, `BLD-26`/`BLD-27`) measured **`195.08 MB → 3.11 MB` (`62.7×` smaller)**, **`263.31 ms → 5.07 ms` 500-turn cold open**, **`187.56 MB → 4.08 MiB` RSS**, and **`0` warm-frame heap allocations**.
   - At the same time, Blood `0.0.19` has **zero GPU compute kernel compiler** (`BLD-16`), `9.48 s` dev relink latency (`BLD-08`), pre-alpha borrow soundness holes (`f(p, g(mut p))`, `BLD-04`), `unsup:closure` limits (`BLD-03`), and unaudited `pkg/tls`/`std.crypto` (`BLD-15`).
3. **Coalesce Brings Coax (Effect + UI/3D), Psionic, and Native Voice (`#15077`) Together:**
   - Coax **already** owns `#authority` `0`-surviving-mutant proofs, `coax.effects.v1` (`lib/compiler/effects.coax`), `#transaction` rollback, `#persisted` + `coax compat`, generational `Handle(T)`/`Store(T)`, `coax/lib/gpu/*`, `coax/lib/ui_core/*`, and unified GPU shader + ML tensor compilation powering **Psionic** (`FeZealotQ8` `96M`, `PQ4A`) and **Coalesce Native Voice** (Epic `#15077`: quantized `.pq8` Parakeet 110M/0.6B, Whisper Q5_1, 4-nat `vocab.coax`/`rescore.coax`, `surface_locked` + `1.75 MB` `dictation-clean.v1.zct1`, `vp-pipeline-v1`, and `120 Hz` 3D `voice_orb`).

---

## 2. Taking the Best of Effect into Coax (`Effect-in-Coax` Deep Specification, `Wave C7`)

Building directly on `coalesce-spec.md §4.6` and Coax `0.54.2+` (`checked-state.md`, `EFFECTS.md`), **Effect-in-Coax** brings eight high-leverage Effect v4 / Blood capabilities into `vendor/coax` with zero runtime GC, zero vtable/closure heap overhead, and zero `blood 0.0.x` dependencies:

### 2.1 Complete Feature Mapping (`Effect v4` ↔ `Blood v0.0.19` ↔ `Coax Today` ↔ `Effect-in-Coax`)

| Pillar | Effect v4 (`effect` `^4.2.0`) | Blood `v0.0.19` (`~/work/re/investigations/blood/`) | Coax Today (`v0.54.2+`) | **Effect-in-Coax (`vendor/coax` Target)** |
| :--- | :--- | :--- | :--- | :--- |
| **1. Capability Rows (`R`)** | `Context.Service<Id, S>()` in `Effect<A, E, R>` | `service Clock` + `fn f() needs { Clock, std.sys.Fs }` (`BLD-05`) | Coarse `#effects(reads, writes, traps, io, foreign, clock)` + `coax.effects.v1` | **Signature-checked `#service` declarations & domain `#effects(..., Clock, Fs, AudioInput, GpuSurface, PsionicAsr)`** |
| **2. Static Layers (`Layer`)** | `Layer<ROut, E, RIn>` + `Effect.provide` | `layer Noon: Clock` + `provide { Noon, MemFs } { ... }` (compile-time specialized) | Manual struct/pointer threading or `#foreign` link seams | **Lexical `#layer` & `#provide(...) { ... }` monomorphized to direct C11/WASM calls with LIFO `defer` teardown** |
| **3. Typed Errors (`E`) & Rollback** | `Schema.TaggedError` channel | Unboxed value sum `fails { IoError }` + `?` | `Result(T, E)` / `T?` + **`#transaction { ... }` state undo** | **First-class `#fails(E)` unboxed sum return + `?` integrated natively with `#transaction` automatic rollback** |
| **4. Scoped & Linear Resources** | `Effect.acquireRelease` + `Scope` | `linear struct` (`Statement`, `Task`, `WipeGuard`, `Fd`) (`linear_not_consumed`) | `Handle(T)` / `Store(T)` + `rr_acquire`/`rr_release` (`lib/gpu/`) + `defer` | **`#must_consume` linear handles (`GpuTicket`, `AudioLease`, `SqlStmt`, `WipeGuard`) + `#scope` LIFO release** |
| **5. Root-Only `Grant` Chains** | Planned `.openagents-plugin` manifest grants | `caps: []` default + root-only `Grant { via: ["http", "tls"], caps: [.Fs] }` (`BLD-05`) | `#authority;` file gate + `#effects` export checks | **`coax.toml` zero-capability defaults + root-only transitive `grants = [{ via = [...], services = [...] }]`** |
| **6. Virtual Time & Fibers** | `Fiber`, `Stream`, `SubscriptionRef`, `TestClock` | `service Tasks` (`PoolTasks` vs `Tasks.Deterministic` + `SimClock` + `SimDisk`) | Single-threaded step machines (`vp-pipeline-v1`, `clock.coax`) | **Injectable `#service Tasks` + `Signal(T)` + `Channel(T)` with `Tasks.Deterministic`, `SimClock`, `SimDisk` & `SimGpu`** |
| **7. `PURE` Test Cache & Proofs** | `@effect/vitest` + `@anomaly/tear` (`tpbt1_`) | `PURE` `INPUTS` cache (`executed=0 cached=1`, `BLD-24`) + `std.Tape` `bt1_` + `pkg/verify` BFS (`39,648` states) | `#test`, `#forall`, `COAX_NATIVE_CHECKS`, `coax mutate --native` (`0` mutants) | **Sealed `.coax-store` `PURE` `#provide` memoization (`< 50 ms`) + 1-hop reaching tests + `ct1_` tape shrinking + `Model(S,A)` BFS + `0` mutants** |
| **8. `@budget` & Refinements** | Tear timer/alloc assertions + `Schema.brand` | `@budget(max_heap_allocs: 0)` (`BLD-13`) + `u8 where self >= 1 && self <= 12` (`BLD-06`, 1B `Option` niche) | `coax deps --stack --release` (`<= 256 KiB`) + `lib/bounded.coax` | **Compile-time & `#test` `#budget(heap_allocs = 0, copies = 0, stack_bytes <= 262144)` + `where` exhaustiveness/niche packing + iterative O(1)-stack drop** |

### 2.2 Concrete `Effect-in-Coax` Syntax & Lowering Example

```coax
#authority;

Clock :: #service {
  now_ms :: () -> i64 #effects(Clock);
};

AudioInput :: #service {
  pull_pcm16 :: (dst: []i16) -> int #fails(AudioErr) #effects(writes, AudioInput);
  zeroize_ring :: () -> void #effects(writes, AudioInput);
};

GpuSurface :: #service {
  submit_draw_list :: (slab: GpuDrawSlab) -> GpuTicket #must_consume #effects(reads, GpuSurface);
  wait_ticket :: (ticket: #move GpuTicket, max_ms: i32) -> bool #effects(GpuSurface);
};

// Domain voice + 3D HUD step: zero heap allocs, bounded C stack, transactional rollback on error
step_voice_hud :: (
  state: []VoiceHudState,
  pcm_scratch: []i16
) -> UtteranceReceipt #fails(AudioErr | PolicyErr)
  #effects(reads, writes, traps, Clock, AudioInput)
  #budget(heap_allocs = 0, stack_bytes = 32768)
{
  t0 := Clock.now_ms();
  n := try AudioInput.pull_pcm16(pcm_scratch);
  defer AudioInput.zeroize_ring();

  #transaction {
    state[0].last_updated_ms = t0;
    state[0].utterance_seq += 1;
    if n <= 0 {
      return err(PolicyErr.EmptyUtterance); // Restores state[0] automatically before returning!
    }
  }
  return ok(UtteranceReceipt.{ seq = state[0].utterance_seq, samples = n, at_ms = t0 });
}

NoonClock :: #layer Clock {
  now_ms :: () -> i64 #pure { return 1735041600000; }
};

FixtureAudio :: #layer AudioInput {
  pull_pcm16 :: (dst: []i16) -> int #fails(AudioErr) #effects(writes, traps) {
    if dst.count < 4 { return err(AudioErr.BufferTooSmall); }
    dst[0] = 1200; dst[1] = -980; dst[2] = 2100; dst[3] = -1500;
    return 4;
  }
  zeroize_ring :: () -> void #pure {}
};

// Proven PURE by compiler (#provide satisfies Clock & AudioInput with pure/local layers) -> cached in .coax-store!
#test "voice HUD commits on speech and rolls back cleanly on empty capture" {
  #provide(NoonClock, FixtureAudio) {
    s := [1]VoiceHudState.[VoiceHudState.{}];
    buf := [16]i16.[0; 16];
    r := try! step_voice_hud(s, buf);
    #assert r.seq == 1 && r.samples == 4 && r.at_ms == 1735041600000;
  }
}
```

### 2.3 Compiler Guardrails: Why Coax Avoids Blood's Pre-Alpha Traps

1. **Static Lexical Specialization (Not Stack-Switching Continuations):** `#provide(...)` topologically sorts `#layer` dependencies at compile time, emits direct C11/WASM function calls plus LIFO `defer` finalizers, and requires zero heap closures or coroutine stacks—keeping `libcoalesce_core.{a,so}` safe inside `24 MB` iOS `NotificationServiceExtension` targets and Android Critical JNI.
2. **Explicit Signature Boundaries (Zero `callee_facts` Cascade):** Unlike Blood's body-inferred `callee_facts` (`BLD-03`, where an internal field write in a leaf helper silently breaks distant callers and `f(p, g(mut p))` remains an active aliasing hole in `BLD-04`), Coax enforces explicit signature-level `#effects(...)`, `#fails(...)`, and view mutability contracts, paired with a sealed `"K2"`-style `.coax-store` packfile (`< 100 ms` `coax check`), `[.Test, .Leaf]` batch skipping, and a zero-SMT difference-bound IR prover (`Mode.Infer -> Mode.Check` `VerifiedUnit` + zero-search `witness` replay, `BLD-07`).
3. **Dual-Engine `COAX_COMPTIME_DIFF=1` & Reference-Twin Differential Fuzzing:** Absorbing `BLD-09` and the lesson of Blood's `bawk` issues (`#27`–`#38`, `BLD-17`), Coax cross-checks AST evaluation against compiled C11 under `COAX_COMPTIME_DIFF=1`, pads heap buffers with `8` zeroed `BUF_GUARD_BYTES` (`BLD-11`) for safe SIMD tail loads, and enforces `#forall` reference-twin differential fuzzing on every codec and shader math kernel.

---

## 3. Extending Coax to UI & 3D-Centric Interfaces (`coax/lib/ui_core/backend/gpu.coax` & `coax/lib/ui3d/`)

### 3.1 The 4-Phase Zero-Alloc Coax 3D `Slab` Engine (Implementing Coalesce Tier 3, `Wave C6`)

Extending `vendor/coax/coax/lib/ui_core/` (`core/{space,color,rune,text,edit,tree,markdown,syntax,arwes}`, `layout/{measure,round,font,text}`, `paint/list`, `skin/{hud,mono,skin,terminal}`, `backend/{html,terminal}`) with **`backend/gpu.coax`** and **`coax/lib/ui3d/`** adapts Blood `pkg/ui`'s 4-phase `slab` architecture (`BLD-13`) and our shipped iOS Pure-GPU Pair HUD (`PureGpuPair*`) into one cross-platform Coax engine:

```mermaid
flowchart LR
  subgraph P1["Phase 1: Coax Effect MVU & Retained Store"]
    SIG["Signal(SceneModel) + #service Intents (Pair, Voice, Session, Zealot)"]
    STORE["Store(UiNode3d) (Handle(UiNode3d), Focus, is_following_tail Intent)"]
    SIG --> STORE
  end

  subgraph P2["Phase 2: 3D Layout, Fenwick VList & Exact Camera Projection"]
    LAY["ui3d/layout.coax + ui_core/layout/* (Safe Areas, Flex/World Boxes, i64 Fenwick VList)"]
    CAM["ui3d/camera.coax (Shared camPos/camTarget/camFocal World<->Screen Projection)"]
    LAY --> CAM
  end

  subgraph P3["Phase 3: Analytical Springs, Tiled Glyph Atlas & Native Airlocks"]
    SPR["ui3d/motion.coax (Z-Press Springs, SDF Copy->Check Morph, Shimmer, TextRun.shifted)"]
    AIR["Per-OS Airlock Sync: Native Input Overlay Rect + A11y Nodes + Tiled Glyph Atlas Misses"]
    SPR --> AIR
  end

  subgraph P4["Phase 4: @repr(C) Draw-List Slab & Multi-Target Shaders"]
    SLAB["GpuDrawSlab (#budget(heap_allocs = 0), ThemeGpuGlobals, Instanced Quads + 3D SDFs)"]
    SHD["Single-Source ui3d/shaders/*.coax -> coax metal | coax spirv | coax wgsl"]
    SLAB --> SHD
  end

  STORE --> LAY
  CAM --> SPR
  AIR --> SLAB
```

1. **Exact 1:1 CPU Hit-Test ↔ GPU Shader Projection (`ui3d/camera.coax`):**
   - Both CPU touch/pointer hit-testing (including press padding and release margins) and GPU vertex/raymarching shaders import the **exact same `ui3d/camera.coax` functions**, verified by `#forall` property checks so hit rects can never drift from rendered 3D geometry.
2. **Subpixel-Stable Typography & Tiled Glyph Atlas (`TextRun.shifted`):**
   - Moving 3D cards or drawers on a spring shapes `PsionicSans-Variable.ttf` (`wght=550`) and `PsionicMono-Variable.ttf` (`wght=450`) once at resting layout via the thin per-OS shaper (CoreText on iOS/macOS, `StaticLayout`/HarfBuzz on Android/Linux/Windows, Canvas2D on Web) into a tiled `coax/lib/gpu/registry.coax` atlas and applies `TextRun.shifted` in the instanced quad batcher—eliminating whole-pixel glyph-grid snapping jitter at `120 Hz` ProMotion and scaling cleanly from focused HUDs to scrolling transcripts without full-screen texture re-uploads.
3. **Compile-Time C11 / Metal / SPIR-V / WGSL Struct ABI Gate:**
   - Mirroring Blood's `gpu_abi_tests.blood` (`03-stdlib` §2), `GpuDrawSlab`, `ThemeGpuGlobals`, and `Ui3dInstance` structs in `coax/lib/ui_core/backend/gpu.coax` enforce compile-time byte-size and field-offset parity across C11 headers, MSL, SPIR-V `std140`/`std430`, and WGSL.
4. **Separated Scroll Intent (`is_following_tail` vs. `at_bottom`) & Zero-Alloc Escape Sanitization (`has_term_hazard`):**
   - Shared across both `backend/gpu.coax` (3D/GPU virtual lists) and `backend/terminal.coax` (native Coax TUI client, following `apps/psionic-code-blood` `#15051`), preventing auto-scroll detach bugs during iOS keyboard springs and neutralizing terminal escape injection on a zero-allocation fast path.

---

## 4. Unifying Coax 3D UI, Psionic & Native Voice (`#15077`) Inside Coalesce

Coalesce binds **all three rendering tiers** (`Tier 1` In-DOM WebGPU, `Tier 2` Zero-Copy Native Underlay, and `Tier 3` Cross-Platform Pure-GPU HUD — `coalesce-spec.md §4.3`), **Coax TUI (`backend/terminal.coax`)**, **Psionic**, and **Coalesce Native Voice (`#15077`)** over one shared Coax Effect kernel:

### 4.1 Zero-JSON In-Process Voice-to-3D Pipeline (`e37c997a` + `3a6a4d0b`)

- **Shared Coax Audio, ASR & Cleanup Kernel ([psionic-mobile-native-voice-spec.md](../voice/psionic-mobile-native-voice-spec.md)):**
  - `#authority` `voice-dictation-fsm.coax` (`300 ms` hold vs. tap-to-toggle, `450 ms` pre-roll + chime blanking, `200 ms` stop-consonant tail, `60 s` cap, atomic cancel `epoch`), `dictation-cleanup.coax` (`surface_locked` CLI flag/path/identifier/negation vetoes), `vocab.coax` + `rescore.coax` (top-64 workspace symbol 4-nat TDT rescoring), and `vp-pipeline-v1` (`< 250 ms` hardware-AEC `pmc_echo_barge_in_admit` + speculative partial prefill).
  - Quantized first-party `@psionic/*` speech packs mapped `PROT_READ` (`0 B` XNU Jetsam dirty footprint, `<= 150 ms` `willResignActive` Metal drain): Day-0 `psionic-whisper-tiny-q5_1` (`31 MB`, zero-GMS GrapheneOS/AOSP + iOS `SpeechTranscriber` bootstrap), default `psionic-parakeet-tdt-110m-q8` (`118 MB`, `< 100 ms` iPhone Metal / `< 200 ms` Android 5 s decode), `psionic-whisper-small-q5_1` (`182 MB`), `psionic-parakeet-tdt-0.6b-v3-q8` (`615 MB`), `nemotron-streaming-en-q8` (`160 ms` causal chunks), plus the `1.75 MB` `oa.zealot.dictation-clean.v1.zct1` CRF head on resident `96M` `FeZealotQ8`.
- **Direct 120 Hz 3D Rendering Without WebView IPC:**
  - In Zeratul's full-screen Voice Call (`#15076`, `OVGAP-01`) and inline dictation bar (`#15073`), `pmc_voice_push_pcm_f32` writes `(rms_q15, bars_q8[16], orb_state)` directly into Coax's in-process `Signal(VoiceSceneState)`.
  - Both **Tier 2** (`CoalesceGpuCompositor` behind transparent WebView) and **Tier 3** (`mode: "pure-gpu"` zero-WebView HUD) execute the **identical `.coax`-compiled `voice_orb` and `dot_scope` shaders** at `120 Hz` ProMotion (`0%` GPU when idle/closed, `0` JSON/base64 per-frame serialization).

### 4.2 Incremental 3D UI Surface Progression & Tracked GitHub Issues (Epic [`#15083`](https://github.com/OpenAgentsInc/openagents/issues/15083))

| Phase | Tracked Issue(s) | Surface / Scope | Coalesce Tier & Coax Modules | RAM / Latency Target |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 2 (`P0`)** | [`#15078`](https://github.com/OpenAgentsInc/openagents/issues/15078) (`C7`), [`#15054`](https://github.com/OpenAgentsInc/openagents/issues/15054) (`C0`), [`#15055`](https://github.com/OpenAgentsInc/openagents/issues/15055) (`C2`) | **Effect-in-Coax Core, `psionic://shm/` Binary Slots & Mobile `PsionicService`** | `#service`/`#layer`/`#provide`, `#fails` + `#transaction`, `#budget(heap_allocs = 0)`, `SimClock`, `.coax-store` `PURE` cache, `@openagentsinc/coalesce` | `< 100 ms` warm `coax check`; `0` base64/JSON binary slot overhead. |
| **Phase 3 (`P0`)** | [`#15079`](https://github.com/OpenAgentsInc/openagents/issues/15079) (`C6`) | **Cross-Platform Pure-GPU Pair & Shared `120 Hz` Voice Scene** *(Phases 1–5 shipped on iOS `0.7.0 (12)`)* | **Tier 3 (`pure-gpu`):** `coax/lib/ui_core/backend/gpu.coax` + `ui3d/{pair_scene,voice_scene}.coax` (`coax metal` / `spirv` / `wgsl`) + 1:1 native `UITextField` / `EditText` / `<textarea>` | `0` `WebContent` processes on cold boot (`~46 MiB` saved); `<= 1.5 ms` GPU/frame @ `120 Hz`. |
| **Parallel Voice (`P0`)** | Epic [`#15077`](https://github.com/OpenAgentsInc/openagents/issues/15077) ([`#15073`](https://github.com/OpenAgentsInc/openagents/issues/15073)–[`#15076`](https://github.com/OpenAgentsInc/openagents/issues/15076)) | **Zeratul Native Voice & Full-Screen 120 Hz Voice Call** *(Owned in parallel lane)* | **Tier 2 → Tier 3 (`pure-gpu`):** `.pq8` Parakeet 110M / Whisper Q5_1, 4-nat `vocab.coax`, `1.75 MB` `FeZealotQ8` `ZCT1`, `vp-pipeline-v1`, `voice_orb` + `dot_scope` | `< 100 ms` 5 s Metal ASR; `< 250 ms` AEC barge-in; `0` WebView IPC for `120 Hz` audio reactivity. |
| **Phase 4 (`P1`)** | [`#15080`](https://github.com/OpenAgentsInc/openagents/issues/15080) | **Zeratul Mode Pure-GPU Coax 3D Workbench & Legacy Full-Mode Retirement** | **Tier 3 (`pure-gpu`) + Tiled Glyph Atlas:** `ui3d/{zeratul_scene,fenwick}.coax` virtual scroll + transparent native `UITextView` / `EditText` composer overlay | `0` `WebContent` processes in steady state; `0` warm-frame heap allocs (`#budget(heap_allocs = 0)`). |
| **Phase 5 (`P1`)** | [`#15053`](https://github.com/OpenAgentsInc/openagents/issues/15053) (`C1`), [`#15056`](https://github.com/OpenAgentsInc/openagents/issues/15056) (`C4`), [`#15081`](https://github.com/OpenAgentsInc/openagents/issues/15081) (`C5`) | **Web/Desktop `<GpuCanvas>`, 50K-Node Topologies, `PMU1` WGSL OTA & Offline `PQ4A` Decoders** | **Tier 1 (`webgpu`) & Tier 2:** `packages/ui/src/GpuCanvas.ts`, `CoalesceGpuCompositor.kt`, `GpuGraphLayer`, `ota-pmu1.coax` 2-strike rollback, `ple_mmap_bytes` | `< 0.4–2.0 ms` GPU/frame at `10,000`+ nodes; live `PMU1` 2-strike bad-shader rollback. |
| **Phase 6 (`P1`)** | [`#15082`](https://github.com/OpenAgentsInc/openagents/issues/15082) | **Zero-Alloc Coax Native TUI Thin Client (`psi` Thin Client)** | **`coax/lib/ui_core/backend/terminal.coax` + Effect-in-Coax** (porting `apps/psionic-code-blood` `#15051` invariants to Coax C11) | `< 4 MB` single binary, `< 10 ms` 500-turn cold open, `< 8 MiB` RSS, `0` warm-frame heap allocs. |
