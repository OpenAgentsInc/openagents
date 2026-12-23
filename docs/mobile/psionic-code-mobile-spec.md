# Psionic Code Mobile — Clean-Room Architecture & Engineering Specification

- **Status:** Shipped Foundation (`apps/psionic-mobile` `v0.6.0` on iOS TestFlight build `4` & Android `10+` NDK JNI) — Generalized into the **[Coalesce Framework Specification](coalesce-spec.md)** (`2026-12-23`)
- **Baseline:** `OpenAgentsInc/openagents` `origin/main`, `apps/psionic-code` `v0.6.0`, `vendor/coax` `v0.54.2` (`6cd98be39c`), `vendor/psionic` @ `515b2185f1`
- **Canonical Framework Evolution (`Coalesce`):** See **[coalesce-spec.md](coalesce-spec.md)** for the expanded **Coalesce** framework specification that elevates this `Effect v4 + @openagentsinc/ui + #authority Coax + Thin Native Host` architecture across iOS, Android, Desktop, and Web—adding **first-class on-device mobile Psionic** (`FeZealotQ8` 96M specialists, Parakeet/Whisper speech, Jetsam/thermal/background-GPU guards), a zero-copy binary shared-memory bridge (`psionic://shm/`), and **`<GpuCanvas>` in `@openagentsinc/ui`** (`coax wgsl` WebGPU + zero-copy `CAMetalLayer`/Vulkan native underlays).
- **Historical Grounding:** Incorporates every structural lesson from [README.md](README.md), [effect-native-audit.md](effect-native-audit.md), [coax-native-audit.md](coax-native-audit.md), and [historical-apps-and-live-posture.md](historical-apps-and-live-posture.md).
- **Companion Sync & Pairing Specification:** See [opencode-style-direct-tunnel-and-cloud-sync-spec.md](opencode-style-direct-tunnel-and-cloud-sync-spec.md) for the multi-mode `MobileWorkspacePort` connectivity architecture (Phase 1 zero-server-chat direct/blind-TLS-tunnel computer pairing + local multi-harness sync + stateless sealed-URL E2EE push, and Phase 2 opt-in one-login OpenAgents Cloud Sync), and [blood-language-mobile-and-effect-coax-assessment.md](blood-language-mobile-and-effect-coax-assessment.md) for why we reject `anomalyco/blood` (`v0.0.19`) as a mobile substrate while absorbing 12 of its compiler, test-memoization, capability-grant, and UI micro-invariants into Effect v4 and Coax.

---

## 1. Design Invariants & Executive Recommendations

Psionic Code Mobile is a clean-slate mobile companion and cloud session client for **Psionic Code (`apps/psionic-code`)** built around five non-negotiable invariants:

1. **100% Direct Reuse of `@openagentsinc/ui` (`packages/ui/`) Across Multiple Pluggable Themes:** Every screen renders the real Effect v4 UI library (`effect/ui`, `effect/ui/html`, `effect/ui/kit`, `@ui-sdk/web`, `@openagentsinc/ui/styles/mobile.css`) with **zero** custom `View`-as-data translation layer or React/React-Native dependencies—sharing one Effect MVU component tree across **`Darklit`** (`#000000` void ground, `Psionic Sans` & `Psionic Mono`), **`Arcade`** (derived from `OpenAgentsInc/arcade`: `#000000`/`#030303` ground, `#5BC6E0` cyan HUD strokes, `Psionic Sans` chrome + `Psionic Mono` code + `Protomolecule` strictly for occasional accents, and `SciFiFrame` Arwes corner/border geometry), and future registered `Theme.ts` themes.
2. **Instant Dev Hot Reloading (HMR) & Expo-Updates-Style Signed OTA (`PMU1`):** Frontend TypeScript and Darklit CSS hot-reload in `< 50 ms` over Vite HMR during development (preserving live Effect `SubscriptionRef` state) and ship to production devices in seconds via **`PMU1` (Psionic Mobile Update v1)** — a self-hosted, Ed25519-signed, content-addressed OTA bundle system with 30-second health verification and automatic 2-strike rollback.
3. **Maximum High-Leverage `#authority` Coax (`libpsionic_mobile_core`):** All cryptography (`X25519 + ML-KEM-768`, `AES-256-GCM`, `Ed25519`, `HKDF`, `SHA-256`, optional `FROST`), `OA3E` v3 wire framing, `PMU1` OTA admission/quarantine state machines, `ATIF-v2.0` secret scrubbing, fuzzy file/command ranking, RPC path/origin confinement, and real-time audio VAD/echo-barge-in math live in **one shared `#authority` Coax library (`runtime/mobile/`)** compiled to native C11 (`libpsionic_mobile_core.a` on iOS, `libpsionic_mobile_core.so` via NDK JNI on Android) and mutated to **0 surviving mutants**.
4. **Owned Thin Native OS Shells (`Swift 6` on iOS `18+`, `Kotlin 2` on Android `10+ / API 29+`):** Native platform code (`~2,500–3,000` LOC per OS, zero third-party wrapper frameworks) owns strictly what the OS kernel and hardware uniquely provide: WebView hosting, Secure Enclave / StrongBox non-exportable keys, FaceID / BiometricPrompt, Passkeys (`PRF`), Camera QR scanning, Notification Service Extensions (`OA3E` push decryption), ActivityKit Live Activities / Android Live Updates, and hardware-AEC audio.
5. **Strict OpenAgents Governance Compliance:**
   - **100% of Google/Gemini inference & voice calls** (`google/gemini-4-{neon,carbon,hydrogen}`, `google/gemini-3.8-flash`) route strictly through `https://openagents.com/api/v1` (or an attached `psionic-code` workstation daemon that routes through `/api/v1`) — never calling `generativelanguage.googleapis.com` or `GEMINI_API_KEY` directly.
   - **v1.0 Cloud/Account UI is USD credits only (`$X.XX` / `usd_micros`):** Default mobile chrome exposes zero `sats`/Lightning/Wallet UI; hardware-gated **FROSTR Share 3 / CLI spend co-signing** activates strictly as an opt-in companion sheet when paired with a `psionic-code >= 0.5.0` session that has `psionic/oa-wallet` or `psionic/oa-sovereign` enabled.
   - **8-Root-Directory Repo Invariant (`#14812`):** All mobile frontend, iOS, Android, and OTA bundler files live inside **`apps/psionic-mobile/`**, `#authority` Coax sources live in **`runtime/mobile/`**, and wire schemas live in **`protocols/proto/mobile/`** — adding **zero** new root directories and **zero** bytes to the standalone `psionic-code` CLI bundle (`verify:purity`).

### Summary Stack Decision Matrix

| Layer | Recommended Choice | Rejected Alternatives & Historical Reason |
| :--- | :--- | :--- |
| **UI & State** | **`@openagentsinc/ui`** (`effect/ui/html` + `effect/ui/kit` + `@ui-sdk/web` + `styles/mobile.css`) + **Effect v4** (`ServiceMap`, `Layer`, `SubscriptionRef`, `Stream`, `Schema`) | • *Effect Native / Rust Native / Coax Native 2B:* Closed data-view unions required 35k–99k LOC adapters, broke inline prose, and caused the `3470da0bd7` iOS keyboard focus-drop cluster.<br>• *Pure Metal GPU UI (`#13645`, `WGPUI`):* Needed `64 MB` thread stacks, `512 KB` C frame caps, custom IME/VoiceOver, and doubled every workbench feature. |
| **JS + DOM Engine** | **iOS `WKWebView`** (out-of-process WebKit **`JavaScriptCore` with OS JIT** + WebCore C++ DOM/CSS) & **Android System `WebView`** (Evergreen Chromium Blink + V8), zero `.wasm` | • *Bare DOM-less `JSContext`:* Has no DOM, CSS `@layer`, WOFF2 shaper, or `@floating-ui/dom` (`@openagentsinc/ui` cannot mount); runs un-JITed in-process.<br>• *Expo / React Native:* Pulls React 19 + Metro + Fabric + Yoga (~40 MB) while still unable to render `@openagentsinc/ui` without a WebView. |
| **Native Wrapper** | **Owned Thin Swift + Kotlin Host** (`apps/psionic-mobile/{ios,android}/`) + `check-psionic-mobile-bridge.mjs` lockstep CI gate | • *Tauri v2 Mobile (`2025-11` build `102`):* Re-introduces Rust/Cargo/`wry`, fought `libapp.a` archiving (`9e84da3da6`), and lacks Coax `#authority` OTA.<br>• *Capacitor:* Generic plugin bloat and no shared Coax C11 ABI. |
| **Dev HMR & Prod OTA** | **Vite Plus (`vp`) HMR** (`import.meta.hot` state handoff) + **`PMU1` Signed OTA** (`Ed25519` + `zstd` + CAS blob dedup + 30s health window) | • *Expo EAS Updates:* Third-party cloud lock-in (`ADR-0011`).<br>• *`CNU1` `wasm2js` (`9bf683055b`):* Unnecessary when shipping TypeScript ESM directly into WebKit JSC / V8 while keeping `#authority` logic in AOT C11. |
| **Low-Level Core** | **`#authority` Coax → C11 (`libpsionic_mobile_core.{a,so}`)** across **both** iOS and Android NDK (`0` surviving mutants) | • *iOS-only `ios-app.coax` (`fb89358cb6^`):* Left Android rewriting session/bridge logic in ad-hoc Kotlin (`b46849aabe` drift) and coupled to `runtime/pay/*`. |

---

## 2. End-to-End System Topology

```mermaid
flowchart TB
  subgraph Phone["Psionic Code Mobile (iOS 18+ & Android 10+)"]
    subgraph WV["Isolated WebView Sandbox (iOS WebKit JavaScriptCore / Android Blink V8)"]
      UI["@openagentsinc/ui (Darklit v2 HTML/CSS, Psionic Sans/Mono, <=35w)"]
      ERT["Effect v4 Client Runtime (SubscriptionRef, Stream, SingleWinnerApproval)"]
      BR_TS["PsionicMobileBridge TS Layer (Schema-typed RPC + Events + HMR Hook)"]
      UI <--> ERT
      ERT <--> BR_TS
    end

    subgraph HOST["Thin Native OS Host (Swift 6 / Kotlin 2)"]
      SCHEME["Zero-Port Asset Loader (psionic://app/ | WebViewAssetLoader)"]
      BR_NAT["MobileBridgeHost.{swift,kt} (1:1 Lockstep Checked)"]
      OSAPI["Native OS Services: Secure Enclave / StrongBox, Passkeys PRF, Camera QR, Hardware-AEC Audio, Live Activities / Live Updates"]
      NSE["APNs Notification Service Ext / FCM Receiver (Background Process)"]
    end

    subgraph COAX["libpsionic_mobile_core.{a,so} (#authority Coax -> AOT C11, 0 Mutants)"]
      C_OTA["ota-policy.coax + @coax/crypto/ed25519 (PMU1 Verify, CAS Dedup, 2-Strike Quarantine)"]
      C_OA3E["oa3e-mobile.coax + @coax/crypto/{ml_kem,ecdh_fast,aes_gcm_fast} (X25519+ML-KEM-768 & Replay Fence)"]
      C_KERN["secret-scrub.coax + fuzzy-kernel.coax + voice-vad.coax + bridge-admit.coax"]
      C_SOV["Opt-in sovereign-core.coax (Biometric FROSTR Share 3 Co-Signer)"]
    end

    BR_TS <-->|"postMessage / JSInterface"| BR_NAT
    SCHEME -->|"Serves Active PMU1 Slot or Vite HMR"| WV
    BR_NAT <--> OSAPI
    BR_NAT <-->|"Zero-Copy C ABI / Critical JNI"| COAX
    NSE -->|"Decrypts OA3E Push (<4 MB RAM)"| C_OA3E
  end

  subgraph Targets["Execution & Update Backends"]
    WS["Workstation psionic-code (SessionHost Daemon #14967 + RemoteControlBridge #14951)"]
    RELAY["OpenAgents Cloud (https://openagents.com/api/v1 + Zero-Knowledge OA3E Relay)"]
    OTA_CDN["Signed PMU1 Update Feed (updates.openagents.com / Cloud Run)"]
  end

  BR_NAT <-->|"Direct LAN mDNS / Tailscale HTTPS (OA3E v3 + zstd)"| WS
  BR_NAT <-->|"Cellular Fallback Relay (OA3E v3) & Cloud Sessions / Gemini /api/v1"| RELAY
  WS <-->|"Outbound Relay Tunnel"| RELAY
  OTA_CDN -->|"HTTPS GET latest.pmu + CAS Blobs"| C_OTA
```

---

## 3. Resolving the `JavaScriptCore` + `@openagentsinc/ui` Boundary

A natural question when combining *"swap TypeScript frontend logic OTA via JavaScriptCore like Expo Updates"* with *"reuse `@openagentsinc/ui`"* is whether the TypeScript bundle should run inside a **bare headless `JSContext` (`JavaScriptCore.framework`)** or inside **`WKWebView` (on iOS) + `android.webkit.WebView` (on Android)**.

### 3.1 Why `WKWebView` IS the Right `JavaScriptCore` Host for `@openagentsinc/ui`

Inspection of `packages/ui/` (`Button.ts`, `Drawer.ts`, `DiffView.ts`, `styles/mobile.css`) establishes four hard mechanical facts:
1. **`@openagentsinc/ui` is an HTML/DOM + CSS Cascade Layer library:** Every component takes `h: Html.H<Msg>` (`effect/ui/html`), mounts headless behaviors from `@ui-sdk/web` and `@floating-ui/dom`, and styles layout via `@layer` CSS (`@openagentsinc/ui/styles/mobile.css`) and self-hosted variable WOFF2 fonts (`PsionicSans-Variable.woff2`, `PsionicMono-Variable.woff2`).
2. **Bare `JSContext` has zero DOM, zero CSS engine, and zero JIT:** Running TypeScript in a raw `JSContext` cannot execute `@openagentsinc/ui` at all—it would force inventing a 5th custom `JSContext → UIKit / Android View` command bridge, repeating the exact failure mode of `Effect Native` (`62,501` LOC) and `Coax Native` Phase 2B (`99,036` LOC). Worse, Apple denies `MAP_JIT` to in-process `JSContext` in App Store apps, forcing interpreted JS, whereas **`WKWebView` runs Apple's `JavaScriptCore` inside Apple's signed out-of-process `WKWebContent` entitlement with full FTL/DFG JIT, native C++ WebCore layout, Metal-composited 120 Hz ProMotion scrolling, native UTF-16/CJK IME text selection, and native VoiceOver ARIA mapping**.
3. **App Store & Play Store OTA Legality:** Apple Developer Program License Agreement **§3.3.1 B–C** explicitly authorizes downloading and executing JavaScript/HTML/CSS inside Apple's built-in `WebKit` / `JavaScriptCore` framework (and Google Play permits updating bundled WebView JS/CSS assets), provided zero native Mach-O/dylib/DEX code is downloaded and the app's primary purpose remains unchanged.
4. **Where Headless Background Execution Belongs — Pure Coax C11, Not Background JS:** The one place a WebView cannot run cheaply is inside an iOS **APNs Notification Service Extension (`NSE`)** (capped at `24 MB` RAM and `30s` wall time) or an Android background `BroadcastReceiver`. Instead of booting a second headless `JSContext` / `QuickJS` VM just to decrypt a push payload, `NSE` links our `~180 KB` AOT C11 **`libpsionic_mobile_core.a`** directly and decrypts `OA3E` v3 envelopes in `< 1 ms` and `< 2 MB` RAM.

### 3.2 Native-Feel Hardening Inside the WebView (Anti-Web-Slop Rules)

To guarantee the `@openagentsinc/ui` surface feels indistinguishable from a pure native app while avoiding every historical WebView/RN bug:
- **DOM Input Owns Keystrokes Synchronously (Anti-`3470da0bd7` Invariant):** The composer `<textarea>` owns cursor selection, autocorrect, dictation, and `compositionstart..compositionend` IME state locally. `SubscriptionRef` receives non-echoing `DraftChanged` intents and only mutates `<textarea>.value` imperatively on atomic `DraftCleared` (post-submit) or explicit session switch—never echoing `controlledValue` back on keystrokes.
- **Software Keyboard & Safe Areas:** Reuses live `MobileVirtualKeyboard.ts` (`@effect/ui-kit`) bound to `window.visualViewport` + native `keyboardWillChangeFrame` / `WindowInsetsAnimationCompat` bridge frames so the floating composer tracks the iOS/Android keyboard spring frame-for-frame with zero document scroll-jump.
- **OLED `#000000` Ground & Gesture Lock:** `WKWebView.isOpaque = false` + `backgroundColor = .black` (`#000000` in Android `windowBackground`), `overscroll-behavior: none`, `-webkit-tap-highlight-color: transparent`, `user-select: none` on chrome (`user-select: text` strictly on assistant prose, code blocks, and diffs), and disabled pinch/double-tap zoom (`viewport-fit=cover, maximum-scale=1`).

---

## 4. Repository Layout & Bounded Contexts

All new code fits inside the existing **8 root directories (`#14812`)** with zero impact on `apps/psionic-code`'s local/cloud CLI bundle size (`check-thin-core.mjs` & `verify-local-bundle.ts`):

```text
apps/psionic-mobile/                     # @openagentsinc/psionic-mobile workspace package
  package.json                           # Depends on @openagentsinc/{ui,shared,voice}, effect
  vite.config.ts                         # Zero-WASM ESM build + :5184 HMR dev server
  index.html                             # Strict CSP shell importing @openagentsinc/ui/styles/mobile.css
  src/
    entry.ts                             # Mounts PsionicMobileApp + import.meta.hot state handoff
    app/                                 # Effect v4 state (TriageInbox, SessionView, Pairing, Voice, Settings)
    bridge/                              # MobileHostPort ServiceMap tag + WebView & InMemory test layers
    transport/                           # Dual-path SessionClient (Direct LAN/Tailscale <-> OA3E Relay)
  ios/                                   # XcodeGen project (Swift 6, iOS 18+, ~2.6k LOC)
    project.yml
    Sources/                             # App, MobileWebViewHost, MobileBridgeHost, Auth/Passkey,
                                         # SecureEnclaveVault, QrScanner, AudioDuplex, OtaSupervisor
    NotificationExtension/               # Decrypts OA3E v3 push via libpsionic_mobile_core.a
    LiveActivityExtension/               # Dynamic Island / Lock Screen turn progress & Approve/Deny
  android/                               # Gradle / Kotlin 2 + NDK CMake (~2.8k LOC, minSdk 29)
    app/src/main/java/com/openagents/psionic/
    app/src/main/cpp/                    # Thin JNI glue (<250 LOC C) over libpsionic_mobile_core
  scripts/
    bundle-ota.mjs                       # Deterministic Vite build -> zstd blobs -> Ed25519 PMU1 package
    publish-ota.mjs                      # Uploads CAS blobs + atomic latest.pmu pointer to Cloud Run/GCS

runtime/mobile/                          # Shared #authority Coax mobile core (0 UI, 0 Spark SDK coupling)
  psionic-mobile-core.coax               # Root C11 library unit (#export_c pmc_*)
  ota-policy.coax                        # #authority PMU1 verify, runtime match, CAS dedup, 2-strike health
  oa3e-mobile.coax                       # #authority X25519+ML-KEM-768 handshake + OA3E v3 seal/open/replay
  pairing-qr.coax                        # #authority openagents://remote-control URI parser & validator
  bridge-admit.coax                      # #authority RPC allowlist, URL/path traversal & dev-origin guard
  approval-policy.coax                   # #authority SingleWinner token fencing & biometric action gates
  voice-vad.coax                         # #authority RMS VAD, 120-250ms echo-reference guard, sentence cuts
  guardian-frost.coax                    # #authority Opt-in Share 3 FROSTR co-signing wrapper

packages/shared/src/mobile-bridge.ts     # Single source of truth Effect Schemas for oa.psionic.mobile.v1
protocols/proto/mobile/                  # Registered in protocols/proto/registry.json (wire-check)
  pmu1-manifest-v1.json                  # Signed OTA manifest schema
  mobile-bridge-rpc-v1.json              # Host <-> WebView RPC & event envelope schema
scripts/
  build-psionic-mobile-core.sh           # Builds iOS XCFramework + Android NDK .so + host pmc-parity binary
  check-psionic-mobile-bridge.mjs        # Verifies 1:1 TS <-> Swift <-> Kotlin RPCs & stamps runtimeFingerprint
```

---

## 5. Dev Hot Reloading (HMR) & `PMU1` Signed Over-The-Air Updates

### 5.1 Sub-50ms State-Preserving Dev HMR

During development (`pnpm --dir apps/psionic-mobile dev`), Vite serves `apps/psionic-mobile` and workspace-linked `packages/ui/src` on port `5184`:
- **Transport:** Loopback `http://127.0.0.1:5184` on iOS Simulator, `adb reverse tcp:5184 tcp:5184` on Android Emulator/USB, or `https://<workstation>.<tailnet>.ts.net:5184` on a physical phone.
- **Security Gate:** `pmc_admit_dev_origin(is_debug_build, url)` in `#authority bridge-admit.coax` unconditionally returns `false` when `is_debug_build == false`, making it impossible for a Release TestFlight/Play build to load a remote HTTP/WS origin.
- **State Preservation Across Edits:** `apps/psionic-mobile/src/entry.ts` holds the root Effect `SubscriptionRef<AppModel>` on `import.meta.hot.data.modelRef`. Editing any component in `packages/ui/src/*` or screen in `apps/psionic-mobile/src/*` swaps the view function in `< 50 ms` and re-projects the existing `AppModel` (live streaming turn, open drawer, scroll anchor, and draft text intact) without restarting Xcode or Gradle.

### 5.2 Production `PMU1` Signed OTA Architecture ("Coax-Verified Expo Updates")

`PMU1` adapts the proven 4-identity design of `coax/native-updates.md` (`CNU1`) specifically for `@openagentsinc/ui` TypeScript/CSS bundles:

1. **Deterministic `runtimeFingerprint` (`32-byte SHA-256`):**
   Computed at build time by `scripts/check-psionic-mobile-bridge.mjs` over:

   $$
   \mathrm{runtimeFingerprint} = \mathrm{SHA256}\bigl(\mathrm{canonicalJson}(\mathrm{BridgeRpcSchema}) \mathbin{\Vert} \mathrm{SHA256}(\mathrm{CoreHeader}) \mathbin{\Vert} \mathrm{nativeAbiVersion}\bigr)
   $$

   Stamped into `GeneratedRuntime.swift`, `GeneratedRuntime.kt`, and every `PMU1` manifest (`CoreHeader` = `psionic_mobile_core.h`). Any PR that changes a native Swift/Kotlin bridge method or Coax `#export_c` signature automatically produces a **new** `runtimeFingerprint`, guaranteeing older installed App Store binaries keep serving their own compatible OTA stream (`/v1/pmu/<platform>/<channel>/<runtimeFingerprint>/latest.pmu`) and never download an incompatible JS bundle.
2. **`PMU1` Binary Envelope & Content-Addressed Delta Caching:**
   - Wire header: `4B` ASCII `"PMU1"` + `4B` LE `manifestBytesLen` (`<= 32,768`) + raw UTF-8 `manifestBytes` + `64B` Ed25519 signature over `"Psionic Mobile Update v1\0" || manifestBytes` (verified in `#authority ota-policy.coax` via `@coax/crypto/ed25519.coax` **before** JSON parsing, using an offline-root-signed release key).
   - Manifest lists `{ path, sha256, bytes, zstdSha256, zstdBytes }` (`<= 48` files, `<= 16 MiB` uncompressed ceiling; **`.wasm`, `.dylib`, `.so`, `.dex` extensions hard-refused by `ota-policy.coax`**).
   - Local storage uses a content-addressed blob store (`PsionicUpdates/blobs/<sha256>`). Because `PsionicSans-Variable.woff2`, `PsionicMono-Variable.woff2`, and unchanged vendor chunks keep identical SHA-256 hashes across builds, `pmc_ota_missing_blobs` downloads **only changed `zstd`-compressed JS/CSS chunks (`~150–300 KB` per update)**, verifies both compressed and decompressed SHA-256 digests, and materializes an immutable directory `slots/<generation>/` via APFS `clonefile` / POSIX hardlinks.
3. **Zero-Wait Boot, Safe-Boundary Reload, & Two-Strike Rollback Quarantine:**

```mermaid
stateDiagram-v2
  [*] --> BootSelect: Cold Launch (0ms Network Wait)
  BootSelect --> ActiveCommitted: Healthy Committed Slot Exists
  BootSelect --> TrialLaunch: Staged Slot Promoted at Safe Boundary
  BootSelect --> EmbeddedBundle: No Slot or Trial Failed Twice

  TrialLaunch --> ActiveCommitted: markInteractive + 30s Foreground Health Pass
  TrialLaunch --> EmbeddedBundle: Crash, Watchdog Timeout, or Boot Error

  ActiveCommitted --> BackgroundCheck: App Foreground or Poll Timer
  EmbeddedBundle --> BackgroundCheck: App Foreground or Poll Timer
  BackgroundCheck --> StagedReady: Ed25519 + runtimeFingerprint + SHA256 Pass
  StagedReady --> TrialLaunch: Safe Boundary or User Taps Reload Pill
```

- **Safe-Boundary Rule:** A staged update **never** reloads the WebView while `voiceState != "idle"`, a tool/spend approval is in flight, or the composer has unsent text (`hasUnsavedDraft == true`).

---

## 6. `#authority` Coax Native Core (`runtime/mobile/` → `libpsionic_mobile_core`)

Every security-, money-, crypto-, and real-time-critical operation runs in **one shared `#authority` Coax library** compiled to C11 and linked into **both** iOS and Android (plus the iOS `NSE` background push extension):

| Coax Module (`runtime/mobile/`) | Reused `@coax/*` / `runtime/*` Dependencies | Exported C11 Surface (`#export_c`) & Responsibility |
| :--- | :--- | :--- |
| **`ota-policy.coax`** | `@coax/crypto/{ed25519,sha256}`, `@coax/json` | `pmc_ota_verify_and_admit`, `pmc_ota_offer_action`, `pmc_ota_select_boot_slot`, `pmc_ota_record_health`: Ed25519 signature verification before parse, `runtimeFingerprint` match, monotonic `generation` high-water fence, path-traversal/extension refusal, CAS delta diffing, and 2-strike trial quarantine. |
| **`oa3e-mobile.coax`** | `@coax/crypto/{ml_kem,ecdh_fast,hkdf,aes_gcm_fast}`, `@coax/p2p/handshake_pqc_kem` | `pmc_oa3e_client_handshake`, `pmc_oa3e_seal`, `pmc_oa3e_open`: Exact bit-compatible peer implementation of `apps/psionic-code/src/remote/{pairing,oa3eEnvelope}.ts` (`X25519 + ML-KEM-768`, `HKDF-SHA256` `"openagents.oa3e.v3.aes-256-gcm"`, 16B header, `AES-256-GCM`, and 64-seq anti-replay bitmap). |
| **`pairing-qr.coax`** | `@coax/qr`, `@coax/encoding` | `pmc_parse_pairing_uri`: Bounded, zero-alloc parser & validator for `openagents://remote-control?sid=...&code=...&x25519=...&kem=ml-kem-768&relay=...` QR URIs and 6-char `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` codes. |
| **`bridge-admit.coax`** | `@coax/bounded` | `pmc_admit_rpc`, `pmc_admit_api_path`, `pmc_admit_dev_origin`: Enforces closed WebView RPC names, path-canonicalized `/api/v1/*` and workstation `SessionHost` routes (blocking `..`, `%`, `\`, and non-`/api/v1` Google endpoints), and Release-mode `false` lock on dev HMR origins. |
| **`approval-policy.coax`** | `@coax/clock` | `pmc_approval_fence`, `pmc_requires_biometric`: Deterministic `apr:<sessionId>:<approvalId>` single-winner token validation, monotonic `seq` / `keyEpoch` fencing (`stale_epoch` rejection), and mandatory FaceID/BiometricPrompt classification for high-risk actions. |
| **`voice-vad.coax`** | `vendor/psionic` audio math | `pmc_vad_step`, `pmc_echo_barge_in_guard`, `pmc_next_tts_sentence`: Lock-free, zero-malloc integer RMS VAD + `120–250 ms` speaker playback lookback (`EchoReferenceBargeInGuard` parity) running directly on the real-time `AVAudioEngine` / `AudioRecord` tap thread, plus streaming TTS sentence splitter. |
| **`scrub-and-rank.coax`** | `runtime/local/kernels/{secret-scrub,fuzzy-kernel}.coax` | `pmc_scrub_secrets`, `pmc_scan_injection`, `pmc_fuzzy_rank`: Scrubs BIP-39 mnemonics, API keys, and credentials locally before outbound transmission and scores `@file` / `/command` candidates in microseconds. |
| **`guardian-frost.coax`** *(Opt-in)* | `runtime/local/sovereign/sovereign-core.coax`, `@coax/crypto/frost` | `pmc_frost_round1_commit`, `pmc_frost_round2_sign`: Stateless 2-of-3 FROSTR Share 3 co-signer — decrypted from Secure Enclave / StrongBox into caller-owned stack scratch strictly for the duration of one FaceID/Biometric-approved signature, then zeroized (`aead_cleanup.coax`). |

**Memory & Stack Discipline (Learned from `#13747` `eb5b4c5e2b`):**
- Every `pmc_*` procedure operates on caller-provided `(in_ptr, in_len, out_ptr, out_cap)` slices with **zero internal heap allocation** and is compiled in CI with `-Werror=frame-larger-than=262144` (`256 KiB` max C stack frame under both `-O2` and `-Os -fno-inline`) so iOS `NSE` threads and Android JNI threads never risk stack overflow.
- `scripts/build-psionic-mobile-core.sh` produces: (1) `PsionicMobileCore.xcframework` (`ios-arm64` + `ios-arm64_x86_64-simulator`), (2) Android JNI `.so` (`arm64-v8a`, `x86_64`) linked with `libzstd` (`>= 512B` `OA3E` batch compression), and (3) host `pmc-parity` binary verified bit-for-bit against `apps/psionic-code/src/remote/oa3eEnvelope.ts` in Vitest + `@anomaly/tear` differential PBTs.

---

## 7. Native iOS (`Swift 6`) & Android (`Kotlin 2`) Host Layer & Symmetric RPC Contract

### 7.1 Symmetric Platform Capability Map

| Capability Domain | iOS `18+` (`apps/psionic-mobile/ios/`) | Android `10+ / API 29+` (`apps/psionic-mobile/android/`) | Coax C11 Role (`libpsionic_mobile_core`) |
| :--- | :--- | :--- | :--- |
| **WebView & Local Scheme** | `WKWebView` + `WKURLSchemeHandler` (`psionic://app/`) | `WebView` + `WebViewAssetLoader` (`https://appassets.psionic.openagents.com/app/`) | `pmc_ota_select_boot_slot` picks verified active slot or embedded fallback at `0 ms` launch. |
| **Auth & Passkeys** | `ASWebAuthenticationSession` (WorkOS PKCE) + `ASAuthorizationPlatformPublicKeyCredentialProvider` (`PRF`) | `CustomTabsIntent` (WorkOS PKCE) + `androidx.credentials.CredentialManager` (`PRF`) | `pmc_admit_api_path` confines auth/token endpoints. |
| **Hardware Key Vault & Biometrics** | Keychain (`AfterFirstUnlockThisDeviceOnly`) wrapped by non-exportable **Secure Enclave** P-256 key (`LAContext` FaceID/TouchID) | **Android Keystore / StrongBox** AES-256-GCM master key (`BiometricPrompt` `AUTH_BIOMETRIC_STRONG`) | Seals `OA3E` session keys & opt-in FROSTR Share 3; zeroizes plaintext buffers immediately after C call. |
| **QR Workstation Pairing** | `AVCaptureSession` (`AVMetadataObject.ObjectType.qr`) bottom sheet | `CameraX` (`ImageAnalysis`) + bundled barcode scanner | `pmc_parse_pairing_uri` + `pmc_oa3e_client_handshake` (`X25519+ML-KEM-768`). |
| **Opaque Push & Live Status** | APNs `NotificationServiceExtension` + **ActivityKit Live Activities / Dynamic Island** (`Approve` / `Deny` `AppIntent`s) | `FirebaseMessagingService` data push + **Android 16 `ProgressStyle` Live Updates** & Notification Actions | `pmc_oa3e_open` decrypts zero-plaintext push wake inside `NSE`/FCM service; `pmc_approval_fence` signs `apr:` token. |
| **Full-Duplex Voice** | `AVAudioEngine` (`setVoiceProcessingEnabled(true)` hardware AEC) + `SFSpeechRecognizer` + `AVAudioPlayerNode` | `AudioRecord` (`VOICE_COMMUNICATION` + `AcousticEchoCanceler`) + `SpeechRecognizer` + `AudioTrack` | `pmc_vad_step` + `pmc_echo_barge_in_guard` on real-time audio callback + `pmc_next_tts_sentence`. |
| **Network & Relay Transport** | `NWPathMonitor` + `URLSession` (WebSocket + HTTP/2 SSE + Bonjour `_psionic-code._tcp`) | `ConnectivityManager.NetworkCallback` + `OkHttp` (WebSocket + SSE + `NsdManager` `_psionic-code._tcp`) | Every frame sealed/opened as `OA3E` v3 (`AES-256-GCM` + `zstd`) so LAN ↔ Tailscale ↔ 5G switches seamlessly. |
| **Haptics, Share & Links** | `UIImpactFeedbackGenerator`, `UIActivityViewController`, Universal Links | `VibrationEffect`, `Intent.ACTION_SEND`, Android App Links | `pmc_scrub_secrets` before optional `ATIF-v2.0` share export. |

### 7.2 Single-Source Typed Bridge (`oa.psionic.mobile.v1`)

All WebView ↔ Native communication flows through **one** Effect Schema contract in `packages/shared/src/mobile-bridge.ts`, exposed to the frontend as an Effect v4 `Context.Service` (`MobileHostPort`):
- **6 RPC Namespaces (22 total methods, enforced 1:1 across TS, Swift, and Kotlin by `scripts/check-psionic-mobile-bridge.mjs`):**
  1. `boot.{getInitSnapshot, markInteractive, getOtaStatus, applyStagedOta}`
  2. `auth.{loginOAuth, loginPasskey, getSession, logout}`
  3. `pair.{scanQr, pairWithCode, listWorkstations, unpairWorkstation}`
  4. `transport.{sendEnvelope, openSessionStream, closeSessionStream, cloudApiRequest}`
  5. `approval.{settleToolApproval, cosignBiometricAction}`
  6. `device.{haptic, shareText, openExternal, voiceStart, voiceStop, voiceConfigure}`
- **Effect Testability:** In Vitest and `@anomaly/tear-browser` (`*.tear.tsx`), `MobileHostTestLayer` replaces `WebViewMobileHostLive` with a deterministic seeded host model (simulating Wi-Fi → 5G drops, race-competing desktop TUI approvals, keyboard resizes, and 2-strike corrupt OTA rollbacks) without needing a simulator for fast unit loops.

---

## 8. Product Flows & `@openagentsinc/ui` Screen Architecture

Psionic Code Mobile ships **four focused `@openagentsinc/ui` surfaces**—defaulting to `Darklit` (`#000000` ground, `0` ALL-CAPS chrome, `0` rest descriptions, `<= 35` words per inspector) while supporting seamless theme switching into `Arcade` (`OpenAgentsInc/arcade` cyan HUD + `SciFiFrame` chrome) and future `Theme.ts` skins over the exact same Effect v4 MVU components:

1. **Triage Inbox (`ThreadInboxSidebar` + `RowList`):** Defaults to the 3-bucket priority lens from `arc-08` (`#14951`): **`Needs input`** (amber `RingGlyph`, 1-tap `Approve` / `Deny` wired to `SingleWinnerApprovalBroker` so simultaneous TUI + mobile taps resolve idempotently), **`Working`** (live step counter + elapsed timer), and **`Ready for review`** (green `RingGlyph`, diff summary `+lines / -lines`, PR/commit badge). Respects `shouldSuppressRemoteNotification` (`<= 30s` desktop input focus gate) so your pocket stays silent while you are actively typing at your workstation.
2. **Session Transcript, Diff Inspector & Composer (`Markdown`, `DiffView`, `CodeBlock`, `SplitRoutingPills`):** Streams `DaemonSessionEvent` deltas with monotonic `seq` resume; tapping a file edit opens `@openagentsinc/ui`'s unified/split `DiffView` bottom `Drawer`; `/` and `@` invoke `pmc_fuzzy_rank` over workstation skills, slash commands, and repo paths.
3. **2-Tap Workstation Pairing & Execution Target Switcher (`InspectorCard`):** Run `psi remote` on any Mac/Linux workstation → scan the `openagents://remote-control` QR code (or enter the 6-char code) → `X25519+ML-KEM-768` handshake completes in `< 150 ms`. Switch per-chat between **Paired Workstation** (direct LAN/Tailscale raced against zero-knowledge `OA3E` relay) and **OpenAgents Cloud** (`https://openagents.com/api/v1` against connected GitHub repos when your workstation is offline, attachable later via `psi attach <id>`).
4. **Full-Duplex Voice Walkie-Talkie (`Voice*` primitives):** Hardware-AEC + Coax `pmc_vad_step` / `pmc_echo_barge_in_guard` hands-free voice loop against either a paired workstation session or Cloud `/api/v1` voice (`< 250 ms` barge-in cutoff, streaming sentence TTS).

---

## 9. Verification Gates & Phased Build Plan (`Waves M0–M5`)

Per repository rules (*"Done = real installed thing works E2E"*), no wave is complete until verified on real iOS Simulator + Android Emulator builds alongside `#authority` mutation and Tear model checks:

| Wave | Deliverable | Required Verification Gates |
| :--- | :--- | :--- |
| **`M0`** | **`runtime/mobile/` `#authority` Coax Core & Build Pipeline:** Implement `ota-policy`, `oa3e-mobile`, `pairing-qr`, `bridge-admit`, `approval-policy`, `voice-vad`, and `scrub-and-rank`; wire `scripts/build-psionic-mobile-core.sh` (XCFramework + NDK `.so` + `pmc-parity`). | `./vendor/coax/coax/bin/coax test runtime/mobile/psionic-mobile-core.coax`; `coax mutate ... --changed origin/main` (**`0` surviving mutants**); `-Werror=frame-larger-than=262144`; Tear differential PBT (`oa3eMobileParity.pbt.test.ts` vs `apps/psionic-code/src/remote/oa3eEnvelope.ts`). |
| **`M1`** | **`apps/psionic-mobile` `@openagentsinc/ui` SPA + Typed Bridge + Vite HMR:** Build the 4 Darklit v2 surfaces on `packages/ui`, `MobileHostPort` Effect layers, `import.meta.hot` state preservation, and `check-psionic-mobile-bridge.mjs`. | `pnpm audit:wordiness:check && pnpm design:lint:check`; `@anomaly/tear-browser` UI model suite (`psionicMobileApp.tear.tsx` registered in `scripts/tear-runner.mjs` with planted-bug check); headless browser shots (`tool.sh shot --keep`) inspected against `DESIGN-BIBLE.md` §5. |
| **`M2`** | **iOS `18+` Host (`WKWebView` + Secure Enclave + Camera QR + `psi remote` E2E):** Ship `apps/psionic-mobile/ios/` (`psionic://app/` scheme, `MobileBridgeHost.swift`, Keychain/Secure Enclave, WorkOS PKCE + Passkeys, QR scanner, dual-path LAN/Relay `OA3E` transport). | Real XCUITest on booted iOS Simulator paired against a live local `psionic-code` `SessionHost` + `RemoteControlBridge`: pair via `openagents://remote-control`, stream a multi-tool coding turn, settle a `SingleWinnerApprovalBroker` Bash approval, and verify composer focus retention across 50 rapid keystrokes. |
| **`M3`** | **Android `10+` Host (`WebViewAssetLoader` + StrongBox + NDK JNI 1:1 Parity):** Ship `apps/psionic-mobile/android/` linking `libpsionic_mobile_core.so`, passing `check-psionic-mobile-bridge.mjs` with zero unimplemented RPCs. | `node scripts/check-psionic-mobile-bridge.mjs`; Gradle APK build (`0` `.wasm` check) + Espresso/emulator E2E run against the same live `psionic-code` workstation session + side-by-side iOS/Android sync parity check. |
| **`M4`** | **`PMU1` Signed OTA Pipeline & 2-Strike Quarantine E2E:** Ship `bundle-ota.mjs`, `publish-ota.mjs`, Cloud Run `oa-updates` `/v1/pmu/*` feed, CAS blob store, safe-boundary reload pill, and 30s health promotion. | Tear stateful model test (`otaLifecycle.tear.ts`) + live Simulator/Emulator E2E proving: (1) valid gen `N+1` stages ~200 KB delta and promotes after `markInteractive` + 30s, (2) tampered signature/wrong `runtimeFingerprint` is rejected by `pmc_ota_verify_and_admit`, and (3) a deliberately throwing gen `N+2` bundle auto-quarantines back to gen `N+1` after 2 launches. |
| **`M5`** | **Zero-Plaintext `OA3E` Push (`NSE`/FCM), Live Activities & Full-Duplex Voice:** Ship iOS `NotificationServiceExtension` + Dynamic Island Live Activity (`Approve`/`Deny`), Android Live Updates, hardware-AEC `AVAudioEngine`/`AudioRecord` voice loop, and stale `/` + `/download` + `.agents/` doc cleanup. | Live push decryption receipt (`NSE` `< 4 MB` RSS), Dynamic Island / Android notification 1-tap approval race test against TUI, `< 250 ms` hardware-AEC barge-in verification, and cleanup of residual `1466` / `apps/ios` drift identified in [historical-apps-and-live-posture.md §3](historical-apps-and-live-posture.md#part-3-forensic-audit-of-every-mobile-surface-on-originmain-today-e9749b90f6-2026-12-22). |
