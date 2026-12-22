# Forensic Audit: `Coax Native` (`coax/native/`), Signed `CNU1` OTA, & Compiled GPU Mobile (`2026-10-27` – `2026-12-02`)

- **Parent Index:** [docs/mobile/README.md](README.md)
- **Companion Audits:** [effect-native-audit.md](effect-native-audit.md) · [historical-apps-and-live-posture.md](historical-apps-and-live-posture.md)
- **Primary Historical Commits & Tags:** `57286b8f5e`..`58dab20fb5` (pre-Nuke `phone-host`), `0b401561a0` (Nuke), `bae569cbd6` (`1061`), `124b14a96c` (`coax/native.md`), `d9af9af3c8` (`coax/native-updates.md`), `74502d52b5` & `8e167135c4` (`#13512`), `3cf386e1ba`..`dcc242e896` (`1068`–`1069`), `9bf683055b` (`1070` UIKit+`JSContext`), tags `openagents-ios-1075`..`openagents-ios-1301-source`, `ed787238c7` (`#13607` Arcade grayscale), `1caffe2e41`..`269227265a` (`#13645` pure GPU Metal `1391`), `d433d709a7` (`#14074` Coax Web), and `4907e4ab23` / `f24a4170b7` / `4cabeaffc4` (`#14260` deletion).

---

## Overview

Immediately after the **October 27, 2026 Coax Nuke (`0b401561a0`)** reset the repository around the self-hosted **Coax** language (`coax0` imported in `6329f3e0b3`), OpenAgents built **Coax Native** (`2026-11-13` → `2026-12-02`) as its clean-room Coax counterpart to React Native, GPUI, and Expo EAS Updates.

In just **19 days**, Coax Native evolved through **three distinct execution architectures** on iOS (plus macOS AppKit, Linux GTK/Vulkan, Android NDK stubs, and Coax Native Web):
- **Phase 2A (`2026-11-13`, TestFlight `1068`–`1069` OTA 5):** Coax compiled to `.wasm` inside `WKWebView` (`dom-host.js`), updated live over the air via Ed25519-signed **`CNU1`** bundles from Cloud Run `oa-updates` (`updates.openagents.com`), paired with a mutant-killed `#authority` read-only Breez Spark `0.27.2` balance screen.
- **Phase 2B (`2026-11-13` – `2026-11-15`, TestFlight `1070`–`1301`):** Eliminated `WKWebView` by compiling Coax `.wasm` through Binaryen **`wasm2js`** into Apple's built-in **`JavaScriptCore` (`JSContext`)** (satisfying App Store DPLA §3.3.1 B–C with zero authored JS), driving real UIKit controls (`NativeControls.swift`, mono-skin `NativeChrome.swift`), a hybrid Metal `ArcadeScene` overlay (`#13607`), resident computer-backed clients (`1074`), streamed Mach-O Metal worlds (*Everglade*, *Splice Bots*), and an articulated **Microduck** robotics workbench (`1094`–`1301`), peaking at **321 iOS files / `99,036` LOC**.
- **Phase 3 (`2026-11-15` – `2026-11-28`, `#13645`, TestFlight `1391`–`1438`):** Deleted `JSContext`, `WKWebView`, and `CNU1` OTA in one commit (`269227265a`, collapsing `apps/openagents-ios` from `99,036` → `1,788` LOC) to render **100% of UI as 28-float GPUI-style triangles on a single `MTKView`** from ahead-of-time C11 Coax (`gpu-page.coax`), before `#14168` (`0fc2377f4b`) and `#14260` (`f24a4170b7`, `4cabeaffc4`) replaced all Coax frontend UI with **`@effect/ui`**.

---

## 1. Pre-Nuke Baseline & Post-Nuke Pre-Coax-Native iOS (`1046`–`1061`)

### 1.1 Zero `.coax` Before `0b401561a0`
A full tree scan of `0b401561a0^` confirms **zero `.coax` files existed in `openagents` before `2026-10-27`**. `coax0` was developed in `aethyr-cpp` (`040329b`) and landed in the first post-Nuke commits (`6329f3e0b3`, `85e7706684`). However, three pre-Nuke mechanisms directly shaped Coax Native:
1. **`crates/rust-native` + `NativeRenderer.kt` / `NativeChat.swift` (`78ad35abb5`, `#11348`):** Declarative cross-FFI command trees projected into UIKit and Android controls.
2. **`bins/icecream-ios` (`80a2e3ecc1`, `2026-10-14`):** Custom `icecream://` offline `WKURLSchemeHandler` (`GameScheme.swift`).
3. **`crates/phone-host` (`57286b8f5e`, `db77723fb5`, `58dab20fb5` on `2026-10-27`):** Blocking C ABI (`openagents_phone_host_call`) bridging Swift Keychain + embedded Go/Tailscale byte streams to Rust `HOST`/`REACH` Tailnet task admission and C++ Aethyr revision fences right before the Nuke.

### 1.2 Early Post-Nuke `apps/openagents-ios` (`2026-10-27` – `2026-11-12`, Builds `1046`–`1061`)
- Imported and wired to Coax in `224ded3e84` (`2b4e98a507` build `1046`, `83c84cfb2c` build `1047`, `9422a98da2` `#12604`): **185 files / `85,782` LOC** combining a UIKit shell, iOS 26 `WKWebView` hosted Grid, Metal fallback, Breez Spark Keychain wallet, and **`verse/voice.coax`** (`bae569cbd6`, build `1061`: 200 ms acoustic echo learning + 1.5 s silence barge-in guard).
- **`verse/phone-signin.coax` & `docs/phone-sign-in.md`:** `#authority` Coax QR parser (`SIGNIN_SIGNIN` `/login#c=<64 hex>` and `SIGNIN_INVITE`) + `NIP-01`/`NIP-98` (`kind: 27235`) approval formatter keeping private keys inside Swift Keychain + `libsecp256k1` (`PhoneSignIn.swift`) to approve desktop browser logins (`0019_phone_signin.sql`). Retired as a standalone `/signin` route in `#13207` (`6026582c6a`, `2026-11-11`).

---

## 2. Coax Native Architecture (`124b14a96c`) & Signed `CNU1` OTA Spec (`d9af9af3c8`)

### 2.1 `coax/native.md` (`124b14a96c`, `2026-11-13`, `563` LOC)
Adapted principles from the internal **Exact** research (`docs/research/exact/`) into a deterministic Coax application contract:
- **Caller-Owned Static Memory & Non-Reentrant Dispatch:** Apps pre-declare bounded capacities for state, elements, text pools, realized list rows, and queues. Admission runs before host allocation; foreign C/Swift/Kotlin callbacks enqueue events and never reenter Coax mid-frame.
- **Pure Views & Generation-Fenced Outbox Effects:** Views are pure functions of committed state and display metrics (logical px, safe areas, keyboard insets, Dynamic Type); side effects emit outbox records fenced by `(app, surface, service)` generation IDs so logouts/cancellations drop stale completions and ambiguous payment writes never auto-retry.
- **Six Explicit Surface Backends:** (1) Native UIKit/AppKit/Android controls (preserving OS UTF-16 marked-text IME and VoiceOver/TalkBack), (2) `components/backend/gpu.coax` display lists, (3) `components/backend/dom.coax` + `coax/web/dom-host.js`, (4) frozen `aethyr-host-v1` 3D realms, (5) `components/backend/terminal.coax`, and (6) OS passkey/biometric/share sheets—all driven by one unified `coax drive` automation vocabulary (`seed 13096`).
- **Naming & Single Execution Owner (`74502d52b5`, `8e167135c4`, `fb45eaf887`, `#13512` / `#13516`):** Renamed public **Coaxial** → **Coax Native Web**, reordered the 78-chapter OpenAgents book so **Part I–II** began with Coax Native web/iPhone apps, and codified that every agent task has **one execution owner** (local device, paired computer, or cloud) observed by other surfaces.

### 2.2 `coax/native-updates.md` (`d9af9af3c8`, `2026-11-13`, `570` LOC) & `CNU1` Wire Format
Designed signed over-the-air updates around **four orthogonal identities** (*native build*, SHA-256 *runtime fingerprint* of ABI/capabilities/roots, SHA-256 *payload manifest*, and monotonic *deployment generation*):
- **App Store & Play Store Compliance:** Audited Apple Review Guidelines **2.5.2**, **2.5.19**, **4.7**, and **DPLA §3.3.1 B–C** (plus Google Play Device & Network Abuse). Enforced zero native JIT, zero `MAP_JIT` (`W^X`), zero downloaded Mach-O/dylib/DEX binaries, and Ed25519 (`coax/lib/crypto/ed25519.coax` / CryptoKit) signature verification over raw manifest bytes *before* parsing (`"Coax Native Package v1\0" || manifest_bytes`).
- **`CNU1` Binary Envelope (`proto/coax-native/package-v1.json`):** `4B` `"CNU1"` + `4B` LE manifest length (`<= 16 KiB`) + JSON manifest (`<= 24` files, `<= 8 MiB`/file, `<= 32 MiB` closure) + `64B` Ed25519 signature, served per runtime fingerprint (`/runtimes/<fingerprint>/latest.cnu`) from Cloud Run `oa-updates` (`coax/native/cloud-run.yaml`, `updates.openagents.com`).
- **Safe-Boundary Activation & Quarantine:** Cold launch never waited on the network; staged updates activated only outside active payments/passkeys/voice turns and required a **30-second active-foreground health window** before promotion, quarantining failed trials back to the immutable embedded bundle.

---

## 3. Phase 2A (`WKWebView`/Wasm) & Phase 2B (UIKit + `JavaScriptCore` `wasm2js` OTA)

### 3.1 Builds `1068`–`1074` (`2026-11-13`)
- **Build `1068` (`3cf386e1ba`, `12171c7480`, `1396aa2b7b`, `bef79fab54`):** Shipped `StarterApp.swift`, `NativeHost.swift`, and `NativeUpdates.swift`, proving live same-binary `CNU1` generation-1 activation, 30s health commit, and cold-relaunch persistence on TestFlight `1068`.
- **Build `1069` & OTA 5 (`2e64322e46`, `1afa7a713c`, `dcc242e896`):** Restored pinned **Breez Swift Spark SDK `0.27.2`** behind a mutant-killed (`27/27` `#authority` mutants) **read-only balance bridge** (`SparkHost.swift`, `pay/wallet-balance-policy.coax`) in `apps/openagents-ios/extras/app.coax`, plus `viewport.js` zoom suppression via live **OTA generation 5**.
- **Build `1070` — The UIKit + `JavaScriptCore` Pivot (`9bf683055b`):** Replaced `WKWebView` completely. `coax/native/compile.coax` lowered Coax `.wasm` via Binaryen `wasm-opt` + **`wasm2js --emscripten --pedantic -O`** (checked against a Node Wasm oracle `runtime-oracle.cjs`), evaluated inside a zero-network/zero-DOM **`JSContext`** (`NativeProgram.swift`, 32 MiB `ArrayBuffer`, `<= 65,536` ops/frame, `<= 4,096` nodes) that drove real UIKit `NativeControls.swift`.
- **Builds `1073`–`1074` (`791a675963`, `9ce3b27d31`, `f4af641b27`):** Added content-digest OTA deduplication (`1073`) and **resident computer-backed clients (`1074`)**, mounting shared `apps/shared/environment-app.coax` across iOS (*"Your computers"*), macOS AppKit (`EnvironmentWindow.swift`), and Linux GTK (`linux.c`).

### 3.2 Mono Skin (`#13580`), Arcade Grayscale Port (`#13607`), & Tags `1075`–`1301-source` (`2026-11-14` – `2026-11-15`)
- **Mono-Skin Enforcement (`569f03794e`, `#13580`):** Added `NativeChrome.swift` (`435`L) + `components/skin/mono-native.coax` (`#000000` ground) and CI gate **`coax/native/stock-style.coax`**, failing builds if any Swift/C host used stock UIKit button styles, system colors, literal hex colors, or unapproved rounded corners.
- **Arcade Grayscale Port & Hybrid Metal Overlay (`26baeb6c18`, `4958f3ddbb`, `ed787238c7`, `#13607`, Build `1088`):** Audited the founder's bare RN 0.71 **Arcade** Nostr app (enforcing a `146`-word mobile copy cap in `mobile-copy-checks.coax`) and ported account settings, sliding navigation (`NativeWorkspace.swift`), NIP-17/NIP-44 Nostr messaging, and **`components/native/scene.coax`** (`ArcadeScene`: `<= 512` nodes, `32,768` vertices, `gpu_monochrome`), painting animated Arwes-style brackets and switches on a Metal layer directly over UIKit bounds.
- **Streamed Metal Worlds & Microduck Robotics (`openagents-ios-1075` → `1301-source`):** Tags `1075`–`1080` streamed native Metal realm frameworks (*Everglade*, *Splice Bots* in an `18.7 MB` IPA); `1081`–`1092` added T3 mobile history, Native Projects (`home/projects.coax`), paired-computer task routing, and Schnorr-verified NIP-01 feeds (`Vendor/secp256k1`); `1094`–`1301-source` (`445f5024a1`) shipped the articulated 3D **Microduck** servo workbench (`SLR1`). At `1301-source`, Phase 2B peaked at **321 files / `99,036` LOC** in `apps/openagents-ios`, **78 files / `3,650` LOC** in `coax/native/`, and **24 files / `3,409` LOC** in `apps/shared/native/`.

---

## 4. Phase 3: JS-Free Compiled C11 + Pure Metal GPU UI (`#13645`, `2026-11-15` – `2026-11-28`)

### 4.1 Why Phase 2B Was Replaced Overnight (`1caffe2e41` & `269227265a`, Build `1391`)
`components/gpu-components.md` (`1caffe2e41`, `413`L) diagnosed that maintaining *both* `kit/frames.coax` → `JSContext` → UIKit and `kit/controls.coax` → `backend/gpu.coax` (plus build `1088`'s UIKit+Metal hybrid seam) doubled layout and widget work. Hours after `1301-source`, **`269227265a`** (*"Make the iOS app a JavaScript-free GPU chat page and delete the old iOS system (#13645)"*) deleted `StarterApp.swift`, all 17 `CoaxNative*.xcscheme`s, `NativeUpdates.swift`, `NativeControls.swift`, `worlds/`, and `cloud-run.yaml`—**collapsing `apps/openagents-ios` from 321 files (`99,036` LOC) to 23 files (`1,788` LOC)**:
- Every control rendered from ahead-of-time C11 Coax (`components/backend/gpu.coax`) as 28-float GPUI-style vertices + glyph/SVG atlases on a single `MTKView` (`CADisplayLink` sleeping when idle), using OS views *strictly* for the single active `UITextField` overlay, VoiceOver accessibility rows, and system passkey/auth sheets (`check.sh` forbade any `.js` in `.app`).
- **`082b990808` (`2026-11-16`):** Added `coax/lib/gpu/` + `coax/native/gpu-composition.coax` (`composition-v1.json`) for isolated-layer opacity and backdrop blur across Metal, WebGPU, and Linux Vulkan; **`4330b6574a` (`2026-11-17`)** added `apps/coder-desktop` (Coax Native Mac app); **`df7408beec` (`#13847`)** retired `components/zeron/` into `components/{chat,fonts,icons}/`.
- **Builds `1392`–`1438` (`2026-11-16` – `2026-11-28`):** Added zero-code Tailscale Mac pairing (`1415`–`1417`), briefly detoured into SwiftUI (`1419`–`1423`) after the `2026-11-22` Tailscale audit (`5e9dc70b08`), re-ported to `gpu-page.coax` (`5d1ea674eb`, builds `1424`–`1430`), added WorkOS Passkeys + Cloud Chat v2 + Spark Wallet (`da6ab05135`, `1431`), cut over to 100% Cloud + USD-only v1.0 (`52965b90f1`, `cca2de7b7d` `1434`, `92fb5163c7` `1435`), and wired `ConvexMobile` (`fa9119a64c`, `1437`–`1438`).

### 4.2 Android & Standalone Mobile Metaverse (`apps/everglade-mobile`) in the Coax Era
- **Coax Native Android (`apps/shared/host/android/`):** Reached 22 C/NDK host files (`ui-host.c`, `app-login.c` `#13229`, `crash-dump.coax` `#13379`) and `components/gallery/android/`, never a full chat APK; when `apps/openagents-android` shipped on `2026-11-30` (`219b6ace39`), it skipped Coax/JNI completely for pure Kotlin + `@effect/ui` `WebView`.
- **`apps/everglade-mobile` (`com.openagents.everglade`, 34 files, retired `28b5c98338` on `2026-11-20`, `#13856`) & `metaverse/native` (`37` files):** Ran 5 compiled Coax realms as `.framework`s on iOS Metal (`195–466 MB` steady RSS with 512-texel phone tiers) and *Golemancers' Workshop* via NDK/Vulkan SPIR-V on Android.

---

## 5. Rename to Coax Web (`#14074`), `#14260` Deletion, & Compiler Disambiguation

### 5.1 Rename (`d433d709a7`) & Wave 2–3 Deletion (`4907e4ab23`, `f24a4170b7`, `4cabeaffc4`)
- **`d433d709a7` (`2026-11-26`, `#14074`):** Renamed **Coax Native Web** → **Coax Web** (`coax/web/SKELETON.md`).
- **Why Coax Native UI Was Deleted (`4907e4ab23`, `2026-12-02`):** After iOS build `1439` (`0fc2377f4b`, `2026-11-28`) and Android `v1.0.0-rc1` (`219b6ace39`, `2026-11-30`) proved one `@effect/ui` TypeScript codebase could power Web, Electron Desktop, iOS `WKWebView`, and Android `WebView`, keeping `components/` (`1,018`f), `apps/shared/` (`322`f), `coax/native/` (`102`f), `apps/openagents-desktop/` (`272`f), and Coax Wasm web pages totaled **~2,420 dead files (`~360,000` LOC)**, required custom `64 MB` thread stacks and `512 KB` C frame caps on iOS (`eb5b4c5e2b`), and confused coding agents.
- **Wave 2 (`f24a4170b7`, `-7,286` LOC)** stripped `gpu-page.coax` and `GpuRootViewController.swift` from iOS; **Wave 3 (`4cabeaffc4`, `1,659` files, `-121,907` LOC)** relocated headless helpers to `coax/lib/` and **deleted `coax/native/`, `components/`, `apps/shared/`, and `gpui.js`**. Subsequent extractions moved `coax` (`0096508cbc`), `psionic` (`bfe591df1c`), `worlds` (`7a16617b4e`), `coax-runtime`, and `mobile-archive` (`fb89358cb6`) into standalone repos.

### 5.2 Surviving Artifacts vs. Compiler "Native Checks / Mutants"
- **Surviving on `origin/main`:** Headless `vendor/coax/coax/web/` governance tooling (`tool.sh`, `prepush.coax`), `vendor/coax/coax/lib/` + `vendor/psionic/`, `runtime/local/` (`openagents-swarm`), and **6 golden JSON schemas** in `protocols/proto/coax-native/` (`capability-payout-v1.json`, `capability-receipt-v1.json`, `knowledge-v1alpha1.json`, `wallet-balance-v1.json`, `wallet-rpc-v1.json`, `workspace-v1.json`).
- **Compiler Feature Disambiguation (Unrelated to Coax Native UI):**
  - **`COAX_NATIVE_CHECKS` (`#13122` `28c2936323`, default-on for `>=2` checks in `#13143` `240f4b39c9`):** Compiler subsystem (`coax/src/native_run.cpp`) compiling `#test`/`#forall` checks to temporary C11 host binaries (~6.6× faster than AST evaluation, falling back to the AST evaluator on failure).
  - **`coax mutate --native` (`#13582` `0f9d0e31f6`, `#13587` `d0a6748aeb`):** Compiler mutation accelerator (`coax/src/native_mutants.cpp`) emitting all `#authority` mutants into one `coax_nm_mutant`-switched C binary to find killer checks ~7× faster while keeping the compile-time evaluator as sole verdict authority.
