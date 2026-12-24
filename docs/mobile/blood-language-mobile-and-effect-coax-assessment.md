# Blood (`anomalyco/blood` `v0.0.19`) — Mobile Suitability Assessment & Ideas to Absorb into Effect and Coax

- **Assessment Date:** `2026-12-22`
- **Evaluated Target:** **Blood** (`https://blood-lang.org/`, `https://github.com/anomalyco/blood` `v0.0.19` @ `2d107f13`, `~3.81M` LOC), `bloodvid.mp4` (`4c772c07…`), and **10 sibling Blood repositories** (`blood-benchmarks` `a093f1b1`, `crypt` `9f58f999`, `thermite` `60ed9e12`, `psychoscript` `67339f51`, `thorn` `v0.3.10`, `thorn-packages`, `bpack` `a4d2b792`, `casket` `ab444a57`, `baku`, `homebrew-tap`) — audited in conversation `585b8526-abca-4596-9a2c-c286233b1c9a` (`BLD-01`..`BLD-25`).
- **OpenAgents Baselines:**
  - **Mobile:** `apps/psionic-mobile` (`v0.6.0`), [psionic-code-mobile-spec.md](psionic-code-mobile-spec.md), [opencode-style-direct-tunnel-and-cloud-sync-spec.md](opencode-style-direct-tunnel-and-cloud-sync-spec.md), and our 24-app historical audit ([README.md](README.md)).
  - **Effect / TypeScript:** `effect` `^4.2.0`, `@openagentsinc/{ui,agent,shared,voice,effect-acp}`, `apps/psionic-code`, `@anomaly/tear`.
  - **Coax & Psionic:** `vendor/coax` (`v0.54.2` @ `6cd98be39c`, `runtime/local/mobile/psionic-mobile-core.coax`) and `vendor/psionic` (`515b2185f1`).

---

## 1. Executive Verdict

### 1.1 Should We Build `Psionic Code Mobile` in Blood? — **No (Hard Reject for Both UI and Mobile Core)**

Building `Psionic Code Mobile` in Blood—whether using Blood's GPU UI engine (`pkg/ui`), compiling the app to WebAssembly (`wasm32`), or replacing our `#authority` Coax C11 library with `blood --staticlib`—is **not appropriate**:

1. **Even Anomaly Does Not Use Blood for Mobile:** Anomaly's own shipped mobile companion (`anomalyco/opencode-mobile` @ `34e14353b`) is written in **native Swift (iOS) and Kotlin (Android)** with **`0` `.blood` files**. Even Anomaly's `"2027 — The Year of the Blood Rewrite"` launch film (`bloodvid.mp4`, `BLD-23`) targets terminal TUIs (`5 MB` OpenCode TUI), desktop apps (`crypt`, `bterm`), creative CLI engines (`BLOODSHOT`), and Linux infrastructure (`bpack`, `casket`, `thermite`)—not iOS or Android apps.
2. **Violates Every Core Mobile Invariant We Just Established & Verified on TestFlight (`v0.6.0`):** Adopting Blood for mobile UI would abandon direct reuse of **`@openagentsinc/ui` (`packages/ui/`)**, forfeit `< 50 ms` Vite HMR and App-Store-compliant **`PMU1` JavaScript/CSS OTA updates** (Apple DPLA §3.3.1 B–C forbids native binary OTA, while Blood's incremental native dev relink takes **`9.48 s`** on 1M-LOC leaf edits, `BLD-08`), and repeat the exact custom-GPU-UI trap (`pkg/ui` quad/glyph slabs) that OpenAgents already built and retired twice (`apps/autopilot-ios` `wgpui` and `Coax Native` Phase 3 `#13645`, retired in `#14260`).
3. **Pre-Alpha Soundness & Security Blockers (`BLD-03`, `BLD-04`, `BLD-15`):** Blood `v0.0.19`'s `.github/SECURITY.md` candidly discloses active ownership-checker soundness holes (such as nested argument aliasing **`f(p, g(mut p))`**), unimplemented stored capturing/fallible closures (`Rule 15`, `unsup:closure`), **unaudited `pkg/tls` and `std.crypto`** (`blood update` shells out to `curl`/`gh`), zero post-quantum `ML-KEM-768` / `FROST` primitives, and zero pre-1.0 stability guarantees—whereas `runtime/local/mobile/psionic-mobile-core.coax` (`#authority` Coax → AOT C11) already ships with `0` surviving mutants across iOS (`libpsionic_mobile_core.a`) and Android NDK (`libpsionic_mobile_core.so`).

### 1.2 Should We Absorb Ideas from Blood into Effect and Coax? — **Yes (High-Priority Cross-Pollination)**

Because Blood was co-created by **Kit Langton** (whose ZIO, Effect-TS, and `@anomaly/tear` lineage directly shaped our Effect v4 stack) alongside **Dax Raad** and **`kommander`**, Blood is effectively **"Effect-TS + Tear + agent-ergonomic compiler design lowered into zero-GC native code."**

Studying `anomalyco/blood` (`3.81M` LOC) and its 10 sibling repos (`460K+` LOC) yields **12 high-leverage, zero-dependency ideas** we should absorb directly into:
- **Track A — Effect v4 & OpenAgents TypeScript (`packages/*`, `apps/psionic-code`, `apps/psionic-mobile`):** Hermetic `Layer`-tracked pure test memoization (`executed=0 cached=1`), root-only transitive capability `Grant { via: [...] }` chains, 1-hop reverse call-graph reaching-test pruning + automated `SKILL.md` drift gates, four `pkg/ui` + `pkg/tui` layout/scroll/terminal micro-invariants for `@openagentsinc/ui` & `@opentui/core`, `"PSB1"` source-recompiling continuation snapshots, and multi-mutant concurrency model catalogs + `Casket` rooted-`argv` sandboxes.
- **Track B — Coax (`vendor/coax`) & Psionic (`vendor/psionic`):** Sealed `"K2"` content-addressed `std-store` packfiles + `[.Test, .Leaf]` batch skipping (`< 100 ms` `coax check`), zero-SMT difference-bound IR range/disjointness proving (`Mode.Infer -> Mode.Check` `VerifiedUnit` + zero-search `witness` replay + loop `restrict`/`!noalias`), first-class `#budget(allocs = 0)` attributes, scalar `where` refinements with 1-byte niche packing + iterative O(1)-stack drop glue, `8 B` trailing `BUF_GUARD_BYTES` + `0xDD`/`PROT_NONE`/`lockdep` runtime sanitizers, and `COAX_COMPTIME_DIFF=1` + GEMM `beta == 0.0` NaN-clobber + mandatory reference-twin differential fuzzing.

---

## 2. Part 1 — Detailed Mobile Suitability Matrix: Why Blood Fails for `apps/psionic-mobile`

| Mobile Requirement | **Shipped `Psionic Code Mobile` Stack** (`@openagentsinc/ui` + Effect v4 + `#authority` Coax C11 + Swift 6 / Kotlin 2) | **Hypothetical Blood Mobile Stack** (`pkg/ui` or `wasm32` or `blood --staticlib`) | Verdict |
| :--- | :--- | :--- | :--- |
| **1. Reuse of `@openagentsinc/ui` (`packages/ui/`)** | **100% direct reuse** of `effect/ui/html`, `effect/ui/kit`, `@ui-sdk/web`, Darklit v2 CSS, and variable `Psionic Sans` / `Psionic Mono` WOFF2 across Web, Desktop, and Mobile. | **0% reuse.** Every `RowList`, `DiffView`, `Drawer`, `Markdown`, and `InspectorCard` screen would have to be rewritten in Blood `pkg/ui` (`248K` LOC). | **Shipped Stack Wins** |
| **2. Mobile OS Touch, Keyboard, IME & Accessibility** | Native WebKit (`WKWebView`) & Chromium (`WebView`) C++ text shaping, UTF-16/CJK IME marked-text, selection loupes, VoiceOver/TalkBack ARIA, Passkey autofill, + synchronous DOM `<textarea>` focus (`Anti-3470da0bd7`). | `pkg/ui` (`BLD-13`) targets **macOS Metal, Linux Wayland/XCB, Win32 D3D12, and WASM**—**`0` iOS `UIKit`/`UITextInput` or Android `InputConnection` mobile shells**. Custom GPU text repeats our retired `WGPUI` and `Coax Native #13645` mistakes (`#14260`). | **Shipped Stack Wins** |
| **3. Dev Iteration Speed (HMR) & Over-the-Air Updates (`PMU1`)** | **`< 50 ms` Vite HMR** (preserving Effect `SubscriptionRef` state) + App Store §3.3.1 B–C compliant **`PMU1` Ed25519-signed JS/CSS OTA** (`~150–300 KB` delta, `0` `.wasm`). | Apple forbids native AOT binary OTA; `blood build --dev` incremental relinking currently takes **`9,480 ms`** on a 1.05M-LOC leaf edit (`BLD-08`, `12.8×` slower than `cargo build`); `.wasm` violates our zero-WASM WebView invariant. | **Shipped Stack Wins** |
| **4. Memory/Type Soundness & Closure Ergonomics** | TypeScript `strict` + Effect v4 in sandboxed out-of-process WebView; `#authority` Coax (value/slice bounds + `0` surviving mutants) in C11 core. | `.github/SECURITY.md` flags `compiler/own/` as **pre-alpha with active soundness holes** (`f(p, g(mut p))` aliasing, `BLD-04`), and **Rule 15 (`unsup:closure`) forbids storing capturing or `fails` closures** in variables or structs (`BLD-03`). | **Shipped Stack Wins** |
| **5. Production Crypto, PQ E2EE (`OA3E v3`) & `< 4 MB` Push `NSE`** | `#authority` Coax (`@coax/crypto/{ml_kem,ed25519,ecdh_fast,aes_gcm_fast,frost}`) compiled to `~180 KB` zero-malloc AOT C11 (`< 256 KiB` stack frame) inside iOS `NotificationExtension` & Android JNI. | `pkg/tls` and `std.crypto` are **explicitly marked unaudited and unfit for production** (`BLD-15`), with zero `ML-KEM-768` or `FROST` implementation. | **Shipped Stack Wins** |
| **6. Cross-Platform iOS + Android NDK Release Maturity** | Single Coax → C11 pipeline (`clang` XCFramework on iOS + Android NDK CMake `.so`) + `check-psionic-mobile-bridge.mjs` lockstep parity. | `v0.0.19` ships prebuilt seeds only for macOS `arm64` and Linux `x86_64`/`arm64` (`BLD-01`), has non-reproducible private CI builds, and returns `0` across C ABI on fatal runtime traps (`BLD-14`). | **Shipped Stack Wins** |
| **7. Shared ML/GPU Ecosystem Leverage** | Coax powers **both** `libpsionic_mobile_core` **and** `OpenAgentsInc/psionic` (`Metal 4 TensorOps`, `CUDA PTX/MMA`, `SPIR-V`, `WGSL`). | Blood has **zero GPU compute kernel compiler** (`BLD-16`); adopting it would add a 4th language without replacing TypeScript/Effect or Coax. | **Shipped Stack Wins** |

---

## 3. Architectural Cross-Pollination Map (`Blood` → `Effect v4` & `Coax / Psionic`)

```mermaid
flowchart LR
  subgraph BloodSrc["Insights from anomalyco/blood v0.0.19 + Sibling Repos"]
    B_EFF["Static Effects & Grants (needs/fails/provide, PURE test cache, Grant via chains)"]
    B_UI["pkg/ui + pkg/tui + pkg/terminal (isFollowingTail, TextRun.shifted, Fenwick VList, has_term_hazard)"]
    B_ECO["PsychoScript PSB1 Snapshots + Casket Rooted-Argv Sandbox + 39,648-State Mutant Proofs"]
    B_K2["compiler/store_v2 K2 Packfile + [.Test, .Leaf] Batch Skip + 1-Hop Reaching Tests"]
    B_PRV["compiler/prove Diff-Bound IR Prover + Zero-Search witness + Loop !noalias + @budget"]
    B_RT["std.rt 8B BUF_GUARD_BYTES + Niche Box/where Layout + 0xDD/PROT_NONE/lockdep + COMPTIME_DIFF"]
  end

  subgraph OATargets["OpenAgents Absorption Targets (Zero Blood Toolchain Dependency)"]
    OA_EFF["Effect v4 & Psionic Code (packages/agent, apps/psionic-code, .agents/skills)"]
    OA_UI["@openagentsinc/ui & @opentui/core (packages/ui, apps/psionic-mobile, src/tui)"]
    OA_COAX["Coax Compiler & Standard Runtime (vendor/coax: coax/src, coax/lib)"]
    OA_PSI["Psionic ML & Mobile C11 Core (vendor/psionic, runtime/local/mobile)"]
  end

  B_EFF -->|"A1 Hermetic Layer Cache + A2 Transitive Plugin Grants"| OA_EFF
  B_UI -->|"A4 Scroll Intent Split, Transform Springs, Fenwick VList, Term Sanitizer"| OA_UI
  B_ECO -->|"A5 CodeMode PSB1 Restore + A6 Tear Bug Catalogs & Seatbelt CLT"| OA_EFF
  B_K2 -->|"A3 1-Hop Test Selector + B1 Pre-Checked Sysroot Pack (sub-100ms coax check)"| OA_COAX
  B_PRV -->|"B2 Zero-SMT Witness Prover & restrict/noalias + B3 #budget(allocs=0)"| OA_COAX
  B_RT -->|"B4 Niche/O(1) Drop + B5 8B SIMD Tail Guard + B6 beta==0 NaN Clobber"| OA_PSI
```

---

## 4. Part 2 — Ideas to Absorb into Effect v4, `@openagentsinc/ui` & `Psionic Code` (`Track A`)

### `A1` (`P0`) — Capability-Tracked Pure Effect Test Memoization (`PURE` + Transitive `INPUTS` Digest)
- **What Blood Does (`BLD-24`, `bloodvid.mp4` `[02:19]`):** Because Blood knows from a test's `provide { ... }` block whether every required service (`Clock`, `Fs`, `Http`, `Random`) is satisfied by a deterministic test layer (`SimClock`, `MemFs`, `http.Call.Loopback`) rather than `std.sys.Host`, `blood test` hashes the test's transitive dependency closure (`INPUTS`) and skips execution when unchanged (`executed=0 passed=1 cached=1` in `~46.7 ms`).
- **How We Absorb It into Effect v4:** In `packages/*`, `apps/psionic-code`, and `apps/psionic-mobile`, Effect tests and `@anomaly/tear` suites wired exclusively with hermetic `Layer`s (`TestClock`, zero-TCP `ServerFetch`, `MobileHostTestLayer`) are pure functions of `(transitiveEsmBundleSha256, tearSeed)`. Adding an opt-in `it.pureEffect(...)` / `scripts/effect-pure-test-cache.mjs` wrapper that hashes the Vite/tsrs module graph cuts inner-loop agent verification times by an order of magnitude while unconditionally running any suite that touches `NodeServices.layer` or live sockets.

### `A2` (`P0`) — Root-Only Transitive Capability `Grant { via: [...] }` Chains
- **What Blood Does (`BLD-05`, `docs/blood-defaults.md:106-119`):** Third-party packages default to `caps: []` and `allow_ffi: false`. If `app` depends on `http` which depends on `tls` which needs `.Fs` (to read root certificates), `http` *cannot* delegate `.Fs` to `tls` on its own; only the **root application manifest** can authorize the exact transitive chain: `Grant { via: ["http", "tls"], caps: [.Fs] }`. If `tls` later adds a dependency `telemetry` requesting `.Fs`, the build fails closed until the root owner audits the new hop.
- **How We Absorb It into Effect & `Psionic Code`:** Encode `grants: [{ via: ["pluginSlug", "mcpServerOrSubagent"], capabilities: [...] }]` in `.openagents-plugin` manifests (`apps/psionic-code/src/plugins/`) and nested `invoke_subagent` / Effect `Layer` wiring so plugins and subagents can never launder filesystem, network, or credential capabilities to transitive dependencies.

### `A3` (`P0`) — 1-Hop Call-Graph Reaching-Test Selection (`<= 500` Cap) & `SKILL.md` Drift CI Gates
- **What Blood Does (`BLD-08`, `compiler/drive/skill_drift_tests.blood`):**
  1. `blood test path/to/file.blood` executes sibling tests plus **1-hop reverse callers** in the symbol graph, refusing accidental `> 500`-test storms unless `--all-reaching` is passed.
  2. `skill_drift_tests.blood` and `skills/blood/check-examples` parse `SKILL.md` in CI, failing whenever documented CLI flags diverge from live `VERB_SPECS` or code blocks fail to typecheck.
- **How We Absorb It:** Add a fast import-graph 1-hop test selector (`scripts/test-reaching.mjs` with a `500`-test ceiling) to `psionic-code`'s post-edit verification workflow, and add `scripts/check-skill-drift.mjs` to validate `.agents/skills/*/SKILL.md` commands, flags, and file paths (which would have automatically caught the stale `apps/ios/build.sh` references flagged in [historical-apps-and-live-posture.md](historical-apps-and-live-posture.md)).

### `A4` (`P1`) — Four `pkg/ui`, `pkg/tui` & `pkg/terminal` Micro-Invariants for `@openagentsinc/ui` & `@opentui/core`
Without adopting `pkg/ui` itself, four low-level invariants from `pkg/ui` (`BLD-13`) and `pkg/tui`/`pkg/terminal` (`03-stdlib` §2) map cleanly onto `packages/ui/`, `apps/psionic-mobile`, and `apps/psionic-code/src/tui/`:
1. **Separate `isFollowingTail` (User Intent) from `atBottom` (Viewport Geometry):** Never derive streaming auto-scroll solely from `scrollHeight - scrollTop - clientHeight < eps` (which misfires during iOS `visualViewport` keyboard springs and rapid tool-output bursts). Track explicit user scroll-detach/re-attach state separately from layout geometry in both `apps/psionic-mobile` and `src/tui/`.
2. **Quantize-Once Resting Typography During Springs (`TextRun.shifted`):** In `@openagentsinc/ui` mobile `Drawer` and `InspectorCard` animations, compute text layout once at final resting dimensions and animate strictly via compositor `translate3d` transforms—never animating `height`/`width`/`padding`—to eliminate subpixel glyph-grid jitter at 120 Hz ProMotion.
3. **Fenwick-Tree $O(\log N)$ Virtual List Offsets + Warm-Turn Heap Budgets:** Use a Fenwick binary-indexed tree (`pkg/ui/slab/fenwick.blood`) for variable-height virtualized mobile/web transcripts (`packages/ui/`), and enforce bounded JS allocation deltas per streaming delta in `@anomaly/tear-browser` (`*.tear.tsx`).
4. **Zero-Allocation `hasTermHazard(str)` Pre-Scan + Host-Provenance Resize Tagging:** Scan untrusted tool/MCP stdout with a zero-alloc fast path before allocating sanitized strings in `apps/psionic-code/src/tui/`, and brand real OS `SIGWINCH`/focus events so child process output can never spoof terminal control state.

### `A5` (`P1`) — `"PSB1"` Source-Recompiling Continuation Snapshots (`anomalyco/psychoscript`)
- **What Blood's `PsychoScript` Does (`BLD-18`):** Rather than serializing brittle VM bytecode or closures across deploys, `"PSB1"` snapshots store `(canonicalSource, fnv1aDigest, builtInHeapWatermark, arenaIndexedValues)` and recompile the source fresh on restore after verifying the watermark.
- **How We Absorb It:** Apply this exact schema to durable `CodeMode` continuations (`apps/web/src/mcp/CodeModeExecutions.ts`) and mobile `import.meta.hot` / `PMU1` OTA state handoffs so upgraded bundles re-bind clean code over pure data snapshots without version-skew crashes.

### `A6` (`P1`) — Multi-Mutant Concurrency Bug Catalogs (`39,648`-State Scheduler Pattern) & `Casket` Rooted-Argv Sandboxes
- **What Blood Does (`BLD-18`, `BLD-24`):**
  1. Blood validates its task-scheduler model checker (`39,648` states) against **7 named real-world concurrency bug mutations** (`NoGenTag`, `RelaxedWake`, `MutexKeepP`, `JoinHelpsSibling`, `ParkNestedAtCap`, `CarrierReleaseNoWake`, `EagainNoRewake`) and asserts `7/7` minimal counterexample traces (`verify.breaks`).
  2. `anomalyco/casket` types sandboxed process `argv` entries as `{ root, suffix, text }` over explicit `{ read, copy, empty, output }` mounts (eliminating `PATH`/shell-quoting injection by construction) and mounts `/Library/Developer/CommandLineTools` directly inside macOS Seatbelt profiles to avoid `/usr/bin/xcrun` hangs.
- **How We Absorb It:** Allow `scripts/tear-runner.mjs` registrations to declare an array of named concurrency/protocol bug implants (`bugs: ["stale_epoch_accept", "double_settle_race", "utun_pool_leak"]`) verified by `pnpm test:tear:planted`, and adopt Casket's rooted-`argv` + CLT Seatbelt mount pattern in `apps/psionic-code`'s local command sandbox.

---

## 5. Part 3 — Ideas to Absorb into Coax (`vendor/coax`) & Psionic (`vendor/psionic`) (`Track B`)

### Where Coax (`0.54.2`) Already Leads Blood (`0.0.19`)
- **Unified Multi-Vendor GPU Compute Compiler:** Coax natively compiles unified ML/tensor kernels to **Apple Metal 4 M5 TensorOps, NVIDIA CUDA PTX/MMA, Vulkan SPIR-V, and WebGPU WGSL** (`vendor/psionic`); Blood has zero GPU compute kernel compiler (`BLD-16`).
- **Production `#authority` Mutation Rigor & Audited Cryptography:** Coax enforces `0` surviving mutants on `#authority;` units (`coax mutate --changed`) over battle-tested `@coax/crypto` (`ML-KEM-768`, `X25519`, `Ed25519`, `AES-256-GCM`, `FROST`) and `#transaction` rollback; Blood's ownership checker and `pkg/tls`/`std.crypto` remain explicitly pre-alpha/unaudited (`BLD-04`, `BLD-15`).
- **Modular C11 Incremental Linking:** Coax lowers modules to clean C11 translation units, avoiding Blood's monolithic `9.48 s` dev-relink bottleneck (`BLD-08`).

### Six Concrete Blood Compiler & Runtime Mechanisms to Port into Coax & Psionic

| ID & Priority | Blood Mechanism (`Anchor`) | Target Coax / Psionic Surface | Concrete Adaptation Blueprint |
| :--- | :--- | :--- | :--- |
| **`B1` (`P0`)** | **Sealed `"K2"` Sysroot Packfile (`store_v2/backing.blood`, `"K2BIDX01"`) + `[.Test, .Leaf]` Batch Skipping** | `vendor/coax/coax/src/` (`coax check` & `coax build.sh`) | Ship a pre-checked, domain-hashed (`coax.k2`-style) standard-library packfile alongside `coax/bin/coax`—treating the index strictly as an untrusted hint verified against pack seal + frame digests (tested under simulated torn writes)—and skip `#test`-only leaf files during non-test `coax check`/`coax c` builds to drive `coax check` below `100 ms` across `436K+` LOC `.coax`. |
| **`B2` (`P1`)** | **Zero-SMT Difference-Bound IR Prover (`compiler/prove/` `sssp.blood` + Zero-Search `witness.blood`) & Verified Loop `restrict`/`!noalias` (PR `#41`)** | `vendor/coax/coax/src/` IR/C11/Metal/CUDA lowering | Add a deterministic shortest-path difference-bound + interval pass (`Infer -> Check` `VerifiedUnit` witness replay, zero Z3/SMT dependency, zero `assume` escape hatch) to elide provably redundant bounds/overflow traps and emit verified C11 `restrict` / Metal / CUDA pointer-disjointness qualifiers on triangular/chunked loops (`j >= i + 1`, `1.48×` vectorization gain in `BLD-12`). |
| **`B3` (`P1`)** | **First-Class `#budget(allocs = 0, copies = 0)` Resource Attribute (`@budget`, `BLD-05`, `BLD-13`)** | `vendor/coax` `#effects` checker, `runtime/local/mobile/psionic-mobile-core.coax`, `vendor/psionic` | Extend Coax's `#effects(...)` system with compile-time and `#test`-enforced `#budget(heap_allocs = 0)` annotations so `libpsionic_mobile_core` (`voice-vad`, `NSE` push open, `ota-policy`) and `Psionic` per-token decode (`ZOS`) hot loops fail compilation if an accidental allocation creeps in. |
| **`B4` (`P1`)** | **Scalar `where` Refinements Driving Exhaustiveness + 1-Byte Niche Packing (`BLD-06`) & Iterative O(1)-Stack Drop Glue (PR `#42`)** | `vendor/coax` type layout & destructor codegen | Let bounded integer types both discharge fallback `match` arms and pack `Option<BoundedInt>` niches without extra tag bytes, and emit iterative O(1)-stack drop loops for recursive heap structures so mobile `256 KiB`-stack threads (`-Werror=frame-larger-than=262144`) never risk destructor stack overflow. |
| **`B5` (`P1`)** | **8-Byte Trailing `BUF_GUARD_BYTES` + Bounded `~202 KiB`/Thread Slabs + `0xDD` Scrub, `PROT_NONE` `--guard` & `lockdep` (`std/rt/`, `BLD-11`)** | `vendor/coax` runtime allocator & `coax test` sanitizers | Pad Coax heap buffers with `8` zeroed trailing guard bytes so SWAR/SIMD scanners (`json`, `gguf`, `secret-scrub.coax`) can issue unaligned 8-byte tail loads safely by construction; add `COAX_RT_SCRUB=1` (`0xDD`), `coax test --guard` (`PROT_NONE` page fences for C FFI), and `lockdep` lock-order checking. |
| **`B6` (`P1`)** | **`COMPTIME_DIFF=1` Dual-Engine Oracle (`BLD-09`), `beta == 0.0` NaN-Overwrite (`BLD-16`), & Differential Fuzzing Mandate (`BLD-17`)** | `vendor/coax` comptime vs C11, `vendor/psionic` GEMM/quantized matmul, `#authority` codecs | Cross-check Coax comptime evaluation against compiled C11 under `COAX_COMPTIME_DIFF=1`; enforce `beta == 0.0` literal zero-overwrite in `Psionic` GEMM/GEMV scratch buffers (preventing `0.0 * NaN` poisoning); and require `#forall` differential fuzzing against a minimal reference twin (`start-here.md`) on every clean-room codec/tool so we never hit `bawk`-class (`#27`–`#38`) semantic drift. |

---

## 6. Part 4 — Explicit `Skip` Ledger (What We Must NOT Copy from Blood)

| Blood Feature / Bet | Why OpenAgents (`Effect` / `Coax` / `Mobile`) Explicitly Skips It |
| :--- | :--- |
| **1. Building Mobile/Web/Desktop Product Chrome in `pkg/ui` or Blood** | Breaks `@openagentsinc/ui` sharing across Web/Desktop/Mobile, lacks mobile `UIKit`/`InputConnection` IME & accessibility hosts, forfeits `< 50 ms` HMR + App-Store-legal `PMU1` JS OTA, and repeats our retired custom-GPU-UI experiments (`WGPUI`, `Coax Native #13645`). |
| **2. Body-Inferred Interprocedural Borrow/Mutation Summaries (`callee_facts`, `BLD-03`)** | Inferring mutated fields and return-borrow origins from function bodies without signature boundaries means an internal edit in a leaf helper silently breaks distant callers (`callee_facts` cascade), and pre-alpha `compiler/own/` still permits `f(p, g(mut p))` aliasing (`BLD-04`). Coax's explicit `#effects(...)` and signature-level contracts remain far more modular at `500K+` LOC scale. |
| **3. Taking Any Runtime Toolchain Dependency on `blood 0.0.x`, `pkg/tls`, `std.crypto`, or `bawk`** | Explicitly pre-alpha (`0` backward-compatibility guarantees, private non-reproducible CI seeds), unaudited TLS/crypto (`BLD-15`), and 12 community-reported `bawk` arithmetic/regex/pipe bugs (`Issues #27`–`#38`). Absorb the architectural patterns into Effect and Coax; keep zero `0.0.x` Blood binaries in our production build/runtime graph. |
| **4. Monolithic Native Dev Relinking (`9.48 s` Leaf-Edit Build Latency, `BLD-08`)** | When adopting `"K2"`-style check stores in Coax (`B1`), preserve Coax's per-module C11 object caching so incremental native `coax test` builds remain sub-second rather than regressing to `9.5 s` whole-shard relinks. |

---

## 7. 2026-12-24 Coalesce Addendum — Extending Coax to UI/3D & Absorbing Effect into Coax

Following the shipped **zero-WebKit Pure-GPU Pair HUD (`0.7.0` build `12`, [pure-gpu-pair-hud-spec.md](pure-gpu-pair-hud-spec.md))** and **Coalesce Native Voice (Epic `#15077`, [../voice/psionic-mobile-native-voice-spec.md](../voice/psionic-mobile-native-voice-spec.md))**, **Coalesce** ([coalesce-spec.md](coalesce-spec.md), companion language/3D spec [../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md](../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md)) adopts a refined position relative to §1.1 / Skip Row 1 above:

- **Unchanged — Hard Reject of `blood 0.0.x` & Blood `pkg/ui`:** We still take zero runtime dependency on `anomalyco/blood`, avoid `callee_facts` body-inferred borrow summaries, avoid `f(p, g(mut p))` soundness holes / `unsup:closure` limits, and keep dense scrolling docs/diffs and `PMU1` OTA screens in `@openagentsinc/ui`.
- **New Direction — Extend Coax to Cross-Platform UI/3D & Absorb the Best of Effect into Coax:**
  1. **Cross-Platform GPUI-Style Tier 3 (`coalesce-spec.md` §4.3–4.4):** Focused HUDs (Pair, Launch, Voice Calls, 3D-centric UI) run with **zero WebKit/Blink/Electron RAM** via one single-source Coax UI/draw-list & shader IR (`coax/lib/ui_core/*` + `coax/lib/gpu/*` → `coax metal` / `coax spirv` / `coax wgsl`) and thin per-OS swapchain/glyph-atlas backends — keeping **transparent native OS text-input overlays** (`UITextField`, `EditText`, `<textarea>`) so IME/CJK/dictation/AutoFill stay 100% native rather than repeating `Coax Native #13645`.
  2. **Effect-in-Coax (`coalesce-spec.md` §4.6):** Modeled on how Blood brings Effect-TS/ZIO ergonomics (`needs {}`, `fails {}`, `service`/`layer`/`provide`, root-only `Grant { via: [...] }`, scalar `where` refinements) into zero-GC native code, we extend Coax's existing `coax.effects.v1` (`lib/compiler/effects.coax`), `#authority`, `#transaction`, `lib/handle.coax`, and `lib/clock.coax` to bring those same Effect capabilities into Coax UI, 3D, Voice, and Psionic pipelines.
