# Psionic Code Mobile (Nitro UI) — Complete Specification & Roadmap

- **Package**: `@openagentsinc/psionic-mobile-nitro` (`apps/psionic-mobile-nitro`)
- **Product Identity**: `Psionic Code` (`Psi` / `psi` short prefix)
- **Unified App ID**: `com.openagents.psioniccode` (iOS & Android)
- **Apple Team / App Group / Keychain Group**: `HQWSG26L43` / `group.com.openagents.psioniccode` / `$(AppIdentifierPrefix)com.openagents.psioniccode`
- **URL Scheme & Universal Links**: `psionic://`, `applinks:app.openagents.com`
- **Default Permission Mode**: `bypassPermissions` (strictly allow-all by default across Mobile, TUI, and Daemon)
- **Baseline Commits**: `0a7a9d806d..6eed530bc5` (Waves N0–N6 completed & Release-verified)
- **Native Fingerprint (`psi-nitro-v1`)**: `740c155bf4b8e0e35b728c765dd49fcd63010c5e91c6170828a882085f30e0c6` (**268 native files**)
- **License & Attributions**: See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)

---

## 1. Architecture & Runtime Stack (Built Today)

`Psionic Code` Mobile runs directly on **Margelo Nitro UI `0.6.1`** (zero React Native bridge, zero WebView shell) with main-thread Hermes in Debug and **Static Hermes AOT (`-DSTATIC_HERMES -DNDEBUG`, `NitroUIFramework.c`)** compiled into native machine code for Release builds.

| Layer | Implementation in `apps/psionic-mobile-nitro` | Verified Status |
|---|---|---|
| **UI Runtime** | `nitro-ui@0.6.1` (`nitro-core`, `nitro-hermes`, `nitro-networking`, `nitro-ui-renderer`, `nitro-ui-navigation`, `nitro-ui-runtime`, `nitro-ui-bundler`, `nitro-ui-cli`, `nitro-ui-dev`) + 6 sanitized pnpm patches (`573 KB`) | Green (Debug + Release AOT) |
| **State & Reactivity** | `effect@4.2.0` (`effect/reactivity/Atom`) + `@effect/atom-react` (`RegistryContext`, `useAtomValue`) | Green |
| **iOS Host** | `ios/PsionicCode.xcodeproj`, `AppDelegate.swift`, `SceneDelegate.swift`, iOS `18.0+` target, compiled with **Xcode `27.3` (`Swift 6.4.4`)** | `53M` standalone Release AOT `.app` verified on iOS 26.5 Simulator (zero dev server) |
| **Android Host** | `android/` (`AGP 8.13.2`, Gradle `8.13`, Kotlin `2.2.0`, `compileSdk 36`, `targetSdk 36`, `minSdk 29`, `NDK 29.0.14206865`, JDK `17`, `arm64-v8a` + `x86_64`) | `117M` Release APK (`:app:assembleRelease`) + `lintVitalRelease` green |
| **Codebase Footprint** | **9 Nitro native packages** (`31` `.nitro.ts` HybridObject specs, `197` native source files) + **30 TypeScript files (`14,020` LOC)** + **3 iOS `.appex` targets** + **Android Share/Widget/FCM** | `0` brand leaks, `0` TS errors, `11/11` Vitest |

---

## 2. Complete Inventory of What Exists Today

### 2.1 Native Nitro Modules (`Modules/Psi*` — 9 Packages, 31 HybridObject Specs)

| Module | Specs | Files | Capabilities Implemented | Hardening Applied |
|---|---:|---:|---|---|
| **`PsiPlatform`** | 3 | 30 | **`PsiPlatform`**: durable `Documents/` sync/async file I/O, Keychain/KeyStore primitives, haptics, clipboard, app lifecycle & native background clock (`PsiAppEvents`), pre-JS startup prefetch (`PsiStartupPrefetch`), OS integrations (`PsiOSIntegrations`: Spotlight/Widget/LiveActivity snapshots).<br>**`PsiHostLink`**: Coax `#authority` C11 (`psionic_mobile_core.c` via `psi_pmc_bridge.c` / `PsiPmcJni.cpp`), `ServerLinkManager` (`_psionic._tcp` Bonjour + UDP mDNS + Tailscale `utun` probes + `OT-14` blind TLS Ed25519 host proof + `OPC-20` rotating pool), hardware `KeychainHostVault` / `KeystoreHostVault`, authenticated HTTP + native SSE streaming, `PushE2eeCrypto` (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`), Mode-2 Cloud Vault custody.<br>**`PsiWebSocket`**: native WebSocket client. | Destructive `prepareShowcaseCapture` Keychain wipe deleted; per-host Keychain entries; fail-closed Android `PsiFirebaseMessagingService` (never displays plaintext fallback). |
| **`PsiUIKit`** | 21 | 85 | Complete native UIKit & Android View component suite: `ActivityIndicatorView`, `AudioPlayer`, `ComposerEditorView`, `ContextMenuView`, `ImageGalleryView`, `KeyboardInsetView`, `MenuButton`, `ModalScreen`, `NavigationBarItems`, `PdfView`, `PsiUIKit` (system helpers), `QrScannerView`, `SecureTextFieldView`, `SegmentedControlView`, `ShimmerView`, `SwipeActionsView`, `SwitchView`, `SymbolIconView`, `UsageChartView`, `VideoPlayerView`, `WebView`. | Arbitrary loopback SOCKS5 listener & unauthenticated Tunnel WebView completely stripped; `WebView.isInspectable` gated strictly behind `#if DEBUG`; composer chip icons local-only (zero arbitrary remote fetches); strict WebView top-frame origin checks. |
| **`PsiMarkdown`** | 1 | 16 | Native rich Markdown renderer (`enriched-markdown@1.2.0`) with **RaTeX `0.1.15`** LaTeX math, **14 tree-sitter grammars**, and vendored file/link/provider icons (`vendor-sources/icons/`). | Vendored via reproducible `scripts/vendor-markdown.sh`. |
| **`PsiReviewDiff`** | 1 | 11 | Hardware-accelerated CoreGraphics (iOS) & Canvas (Android) unified/split code diff view (`PsiReviewDiffView` + `ReviewDiffCodeLayout`). | Capped token cache (LRU `512`); Android `MutableMap` mutated in-place (`O(N)` vs `O(N²)`); CSS `#RRGGBBAA` -> Android `ARGB` parser fixed; iOS `fontStyle` bold/italic honored. |
| **`PsiTerminal`** | 1 | 17 | Real **`libghostty-vt`** VT100/xterm terminal emulator (`ghostty-vt.xcframework` + Android `jniLibs`) with `"PSVT"` binary snapshot format, `TerminalAccessoryBar`, `TerminalOutputBuffer`, `TerminalSurfaceView`, and native `TerminalTextSelectionViewController`. | `session->mutex` locked during JNI `nativeDestroy`; reusable scratch buffer in `nativeSnapshot`; Android DEC modes `2027`, `1007`, `2026` enabled. |
| **`PsiHighlights`** | 1 | 9 | Cross-platform C++ (`HybridPsiHighlights`) wrapping **`wasm2c` 153-language syntax lexer** (`psi_highlights.c`) for instant zero-JS code highlighting. | Shared C/C++ implementation across iOS & Android CMake. |
| **`PsiVoice`** | 1 | 6 | Native mic permissions, recording session + Bluetooth/wired input route selector (`availableInputs`, `setPreferredInput`), keep-awake, live dBFS metering (`sampleRecording`), 16 kHz mono s16le PCM decoding (`decodeRecording`), and Apple on-device Speech (`iOS 26+` `prepareAppleSpeech` / `transcribeWithAppleSpeech`). | Guaranteed `.m4a` & `.pcm` temp file cleanup in `finally` / `releaseRecording`. |
| **`PsiLocalAI`** | 1 | 18 | Native OpenAgents on-device AI engines:<br>• **FeZealotQ8** (`pmc_zealot.c`, `pmc_zealot_metal.m`, `#authority zealot_gym_bundle.c`) on Metal / NEON / Vulkan + `ZCT1 v2` cartridges.<br>• **Dragoon-Compact-300M** (`pmc_dragoon.c`, `dragoon_dq8.c`) tool-output compaction.<br>• **Hardware Admission (`#authority mobile-hw-policy.coax`)**: `pmc_mhp_admit_model_load` (dirty RSS, headroom, thermal state).<br>• **BG/FG GPU Drain Stress**: `pmc_zealot_run_bg_fg_stress` (`<= 150 ms`, `0xdead10cc`-safe).<br>• **Apple `FoundationModels` Recap (`#authority apple-fm-inproc.coax`)**: `pmc_afmi_*` strictly gated to recap/generate ops with deterministic fallback. | Real C11/Metal/NEON/Vulkan compiled cleanly on both iOS (`arm64`/`x86_64`) and Android (`arm64-v8a`/`x86_64`) with zero symbol collisions; runtime reports live RSS/headroom (`FM READY`, `Zealot-Q8 INSTALLED`). |
| **`PsiFenix`** | 1 | 5 | **Fenix × Tassadar** deterministic offline verification & cartridge store:<br>• 4 built-in Class-E cores (`oa.wasm.ast-delim-balance.v1`, `oa.wasm.secret-entropy-luhn.v1`, `oa.wasm.conservation-check.v1`, `oa.wasm.diff-hunk-offsets.v1`) emitting SHA-256 `ExecReceiptV1` commitments.<br>• Validated `Documents/fenix/cartridges/` store (`PMW1` / `\0asm` header + SHA-256 verification, install/list/remove). | Lazy-initialized, zero-network, deterministic fuel accounting. |

### 2.2 OS Extensions & Platform Integrations

| Platform | Target / Component | Bundle ID / Entry | Capabilities |
|---|---|---|---|
| **iOS** | `PsionicNotificationExtension.appex` | `com.openagents.psioniccode.NotificationExtension` | Zero-Hermes Notification Service Extension (`NotificationService.swift`) decrypting V2 E2EE pushes (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`) directly via shared Keychain Group. |
| **iOS** | `PsionicShareExtension.appex` | `com.openagents.psioniccode.ShareExtension` | Native Share Sheet (`ShareViewController.swift`) supporting text, URLs, files, and images with **mandatory `ImageIO` EXIF GPS metadata stripping** and strict ATS (`NSAllowsLocalNetworking` only). |
| **iOS** | `PsionicWidgets.appex` | `com.openagents.psioniccode.LiveActivity` | Unified WidgetKit + ActivityKit extension hosting `PsiAgentActivityWidget`, interactive `PsiHomeWidget` (offline checkbox toggles with monotonic `rev` sync), and `PsiLiveActivityWidget` (Dynamic Island + Lock Screen). |
| **iOS** | `PsiIntents` (in main app target) | `PsiIntents.swift` + `PsiIntentsBridge.swift` | AppIntents (`CheckAgentsIntent`, quick prompt shortcuts) + Siri phrasing + **CoreSpotlight `IndexedEntity`** indexing for paired sessions/hosts. |
| **Android** | `PsiFirebaseMessagingService` | `Modules/PsiPlatform/android/...` | Fail-closed E2EE FCM decryptor backed by Android KeyStore (`KeystoreHostVault`). |
| **Android** | `PsiShareReceiverActivity` | `android/app/.../PsiShareReceiverActivity.kt` | Intent share receiver with EXIF GPS stripping and `psionic://` handoff into the app. |
| **Android** | `PsiAgentWidgetProvider` | `android/app/.../PsiAgentWidgetProvider.kt` | Native Android home screen AppWidget (`psi_agent_widget.xml` + `psi_agent_widget_info.xml`). |

### 2.3 TypeScript Runtime & State Layer (`src/runtime/`, `src/state/`, `src/platform/`)

| File | LOC | Responsibility |
|---|---:|---|
| `src/platform/globals.ts` | 70 | First-import shim capturing `platformFetch` before `effect/http` loads in unwrapped dev bundles. |
| `src/runtime/hostLink.ts` | 576 | `HostLinkClient` wrapping `PsiHostLink` with **150 ms foreground wake race**, `_psionic._tcp` LAN + Tailscale discovery, pairing preview/redeem, SSE stream dispatch, and connection doctor. |
| `src/runtime/outbox.ts` | 646 | `DurableOutboxQueue` persisted atomically to **`Documents/outbox/queue.json`** (never `Library/Caches/`). Handles all 4 mutation kinds (`new_thread`, `followup`, `steer`, `approval`) with time-sortable idempotent `clientMessageId`, 5-minute active-only retry budget (paused while backgrounded), and equal-jitter exponential backoff (`500 ms` -> `15 s`). |
| `src/runtime/daemonApi.ts` | 625 | Typed REST + SSE client for `PsionicDaemonServer` (sessions, messages, approvals, diffs, files, git status/commit/branch, PTY terminal) + attention shelf classifier (`needs_input` / `active` / `settled`). |
| `src/runtime/voiceCall.ts` | 495 | Voice capture & on-device Apple Speech transcription controller with mic route management, live metering, and composer handoff. |
| `src/runtime/localAi.ts` | 446 | Typed bridge for `PsiLocalAI` (hardware telemetry, Jetsam admission, Zealot Gym stress/probe, Dragoon compaction, Apple FM recap, model/cartridge inventory). |
| `src/runtime/cloudMirror.ts` | 321 | **Strict Mode-1 local-first default** (zero cloud traffic unless opted in) + **Mode-2 `OA3E v3`** client-encrypted Cloud Mirror vault management & sync. |
| `src/runtime/fenix.ts` | 269 | Typed bridge for `PsiFenix` Class-E core execution, `ExecReceiptV1` verification, and `.pmw1`/`.wasm` cartridge install/remove. |
| `src/runtime/preferences.ts` | 124 | Durable `Documents/preferences.json` store; enforces `permissionMode: "bypassPermissions"` by default. |
| `src/state/atoms.ts` | 392 | Effect 4.2 atoms for paired hosts, reachability, outbox queue, preferences, E2EE push status, and Mode-2 Cloud Mirror state. |
| `src/state/workbenchAtoms.ts` | 630 | Effect 4.2 atoms for Inbox sessions, active thread transcript/events, sub-tab routing (`Chat`, `Review`, `Files`, `Git`, `Terminal`), diffs, files, and SSE live updates. |
| `src/state/localAiAtoms.ts` | 237 | Effect 4.2 atoms for local AI hardware capabilities, admission verdict, Zealot Gym runs, Fenix cartridges, and voice call state. |

### 2.4 UI & Feature Screens (`src/App.tsx`, `src/ui/`, `src/features/`)

| Screen / Component | LOC | What It Renders & Does Today |
|---|---:|---|
| `src/App.tsx` | 309 | Darklit v2 pure-OLED (`#000000`) root shell, 4 primary tabs (`Inbox`, `Thread`, `Hosts`, `Gym`), quick-action header pills (`Preview :port`, `⌘K Commands`), hardware shortcut installer, wide-viewport `SplitLayout` integration. |
| `src/ui/SplitLayout.tsx` | 190 | Responsive iPad / foldable multi-column split layout (`>= 840pt` breakpoint) showing Inbox sidebar + active Thread/Workbench pane side by side. |
| `src/ui/nativeViews.tsx` | 569 | Typed Nitro UI wrappers: `NativeMarkdownView`, `NativeReviewDiffView`, `NativeTerminalView`, `KeyboardInset`, and `parseUnifiedDiffToNativeRows`. |
| `src/features/inbox/InboxScreen.tsx` | 828 | Attention-ordered shelves (**Needs Input**, **Active**, **Settled**), 9 harness filter chips (`All`, `Psionic`, `Claude`, `Codex`, `Cursor`, `Copilot`, `OpenCode`, `Kiro`, `Pi`), live search bar, `+ New` thread creation, `Hosts · N` badge, and live transport status banner. |
| `src/features/thread/ThreadScreen.tsx` + `ToolBatchCard.tsx` | 1,233 | Session transcript with `NativeMarkdownView` (+ RaTeX math), foldable `ToolBatchCard` work logs, inline diff previews, pending approval action cards, 5-way sub-tab bar (`Chat`, `Review`, `Files`, `Git`, `Terminal`), and outbox-backed prompt/steer composer. |
| `src/features/review/ReviewScreen.tsx` | 520 | File-by-file diff reviewer backed by `NativeReviewDiffView` (CoreGraphics / Canvas) with hunk stats and file switcher. |
| `src/features/files/FilesScreen.tsx` | 600 | Workspace file tree browser & syntax-highlighted source viewer powered by `PsiHighlights` (`wasm2c` 153-language lexer). |
| `src/features/git/GitScreen.tsx` | 481 | Branch/status overview, staged/unstaged file list, commit message input, and git writeback actions via `daemonApi`. |
| `src/features/terminal/TerminalScreen.tsx` | 334 | Interactive PTY terminal backed by `NativeTerminalView` (`libghostty-vt`) + mobile sticky key bar (`Ctrl`, `Esc`, `Tab`, arrows). |
| `src/features/hosts/HostsScreen.tsx` + `PairCard.tsx` | 970 | Paired host list (reading live from shared hardware Keychain/KeyStore), `_psionic._tcp` LAN + Tailscale auto-discovery, route racing, QR/URL/manual pairing preview + redeem (`PairCard`), E2EE push relay status, and Mode-1/Mode-2 Cloud Mirror controls. |
| `src/features/gym/GymScreen.tsx` | 959 | Live on-device AI telemetry (Dirty RSS, Available Headroom, Thermal State, Metal/NEON/Vulkan backend selector), `#authority` Jetsam Admission checker, BG/FG GPU drain stress runner (`<= 150 ms`), Zealot probe + Dragoon compaction + Apple FM recap testers, and Fenix Class-E core verifier (`ExecReceiptV1`). |
| `src/features/voice/VoiceCallCard.tsx` | 411 | Voice dictation / call card with mic permission flow, audio input route picker, live dBFS metering bar, Apple on-device Speech transcription, and prompt insert. |
| `src/features/commands/CommandPalette.tsx` | 787 | Hardware keyboard shortcut router (`⌘K` palette, `⌘N` new thread, `⌘1..4` tabs, `⌘P` preview) + searchable modal command palette. |
| `src/features/preview/PreviewSheet.tsx` | 773 | Hardened `Preview :port` sheet with strict port allowlist (blocking SSH `22`, SOCKS `1080`, Docker `2375`, Postgres `5432`, Redis `6379`, Metro/dev `8081`/`8082`, CDP `9222`, etc.) and signed-ticket WebView loading (zero SOCKS5 proxy). |

### 2.5 Tooling, Security Gates & Tests

- [`scripts/verify-no-t3-leaks.ts`](./scripts/verify-no-t3-leaks.ts): CI guard verifying `0` forbidden upstream brand/symbol leaks across `apps/psionic-mobile-nitro/` and `patches/nitro-ui-*`.
- [`scripts/native-fingerprint.ts`](./scripts/native-fingerprint.ts): deterministic `psi-nitro-v1` SHA-256 fingerprint across all 268 native inputs (`--json` supported for build caching).
- [`scripts/build-ios-sim.sh`](./scripts/build-ios-sim.sh): canonical Debug/Release iOS Simulator build script.
- [`scripts/vendor-markdown.sh`](./scripts/vendor-markdown.sh): syncs vendored `enriched-markdown`, icons, and `#authority` Coax C11 sources.
- [`src/__tests__/waveN6.parity.test.ts`](./src/__tests__/waveN6.parity.test.ts): 11 Vitest security & parity tests covering ATS/Android network security, stripped SOCKS5/Keychain-wipe invariants, unified bundle ID, `bypassPermissions` default, 4-kind durable outbox cold-boot restore + background pause, shelf classification, and preview port allowlist.

---

## 3. Recommended Roadmap — What We Should Add Next

Ordered by impact vs. effort, separating **capabilities already compiled in our native modules that just need UI wiring** from **OpenAgents moats still living only in legacy `apps/psionic-mobile`** and **production release engineering**.

### P0 — Ship-Blocking & Highest-Leverage Upgrades (Do First)

1. **Wire Already-Built `PsiUIKit` Native Components into TSX Screens**
   *All of these HybridObjects are already compiled and linked in `Modules/PsiUIKit` — mounting them immediately elevates UX to true native iOS 26 / Android 16 quality:*
   - **Camera QR Pairing (`QrScannerView`)**: Embed native camera QR scanning directly inside `PairCard` so pairing with `psi pair` takes 1 tap (no copy-paste).
   - **Native Rich Composer (`ComposerEditorView`)**: Replace the basic text input in `ThreadScreen` with `ComposerEditorView` supporting `@`-file/skill/branch autocomplete pills, inline image/file attachment chips, clipboard image paste, voice mic trigger, and hardware keyboard `⌘⏎` submit.
   - **Virtualized 120 Hz Lists & Swipe Triage (`List` + `SwipeActionsView`)**: Move `InboxScreen` and `ThreadScreen` from `<ScrollView>` to patched `nitro-ui-renderer` `List` (`anchorsToEnd` + `ShiftGuard` dynamic re-measurement) with `SwipeActionsView` for swipe-to-approve, pin, mute, and archive.
   - **Native Navigation Stack (`nitro-ui-navigation`)**: Replace the custom JS tab bar in `App.tsx` with `createSheetSplitNavigator` + native `NavigationBar` + `ModalScreen` sheets to unlock iOS interactive edge-swipe back, native Liquid Glass bars, and Android predictive back gestures.
   - **Rich Media Viewers**: Mount `ImageGalleryView`, `PdfView`, `VideoPlayerView`, `ContextMenuView`, and `MenuButton` for tool artifacts, screenshots, and long-press actions.

2. **Full Airplane-Mode On-Device Coding Agent (Zeratul Loop + Resumable Weight Downloader)**
   *Currently `PsiLocalAI` exposes Zealot Gym probes, Dragoon compaction, and Apple FM recap, while the full autonomous local loop still lives in legacy `apps/psionic-mobile/ios/Sources/`.*
   - Port **`PsionicRangeDownloader`** into `PsiLocalAI` for resumable, SHA-256-pinned downloads into `Documents/models/` (Zealot-Q8, Dragoon-300M, Qwen3-4B/8B GGUF, voice ASR weights) with Jetsam admission pre-checks and storage eviction UI.
   - Port **`ZeratulLocalDaemonHost`**, **`ZeratulLocalThreadStore`**, **`ZeratulMobileToolRuntime`**, **`OnDeviceQwen3Host`**, and **`RepoPackWorkspace`** (`zeratul-local-loop-bridge.c`, `zeratul-jarvis-bridge.c`) into `PsiLocalAI` so users can run real multi-step local coding turns on an airplane with zero Mac host online.

3. **True 120 Hz Full-Duplex Barge-In Voice Call & Cross-Platform Local ASR**
   *Currently `VoiceCallCard` is turn-based recording + iOS-only Apple Speech.*
   - Port **`AudioDuplexHost`** (hardware AEC, VAD, instant barge-in interrupt) and **`PsionicVoiceHost`** (`native-voice` Parakeet/Whisper local ASR for both iOS & Android) into `PsiVoice`.
   - Pipe every voice transcript through Zealot's **`oa.zealot.dictation-clean.v1.zct1`** cartridge so spoken code identifiers (`camelCase`, file paths, flags, CLI commands) clean up accurately before hitting the composer or agent turn.

4. **End-to-End Push Registration, Live Activities & `[NBR]` ZSTD Wire Framing**
   - Hook `AppDelegate.didRegisterForRemoteNotificationsWithDeviceToken` (iOS) and `FirebaseMessaging.getToken()` (Android) directly into `PsiHostLink.rotatePushDeviceToken(...)` automatically on launch and pair.
   - Drive `PsionicWidgets` ActivityKit Live Activities (iOS) and **Android 16 Promoted Live Updates** (`Notification.ProgressStyle`) directly from live SSE session events (`streaming`, `waiting_approval`, `completed`).
   - Add **`[NBR]` + ZSTD (`native-zstd`)** wire framing in `PsiHostLink` / `daemonApi` so large diffs, file trees, and 250-event session replays consume 5–10× less cellular bandwidth.

5. **Physical Device Archive, Signing & CI Pipeline (TestFlight + Play Internal)**
   - Add `scripts/build-ios-device.sh` (`xcodebuild archive` + `ExportOptions.plist` for `com.openagents.psioniccode` + `.NotificationExtension`, `.ShareExtension`, `.LiveActivity`).
   - Add Android release signing (`signingConfigs.release` via env/keystore) + `:app:bundleRelease` (`.aab` for Play Internal).
   - Wire a GitHub Actions workflow running `check` (zero-leaks + `tsc`), `fingerprint` cache key, `test` (Vitest), iOS Release AOT build, and Android Release APK/AAB build on every PR touching `apps/psionic-mobile-nitro/`.

---

### P1 — High-Value Workbench & Reliability Depth (Do Second)

6. **Full Fenix × Tassadar WASI Sandbox & HTTPFS Sync**
   - Port **`MobileWasmSandboxHost`** (general `.pmw1` / `.wasm` WASI execution with strict fuel & memory ceilings), **`FenixHttpfsSyncClient`**, and **`FenixTassadarBridge`** into `PsiFenix`, upgrading beyond the 4 built-in Class-E deterministic cores.
   - Surface cartridge import (from Share Sheet / Files), signature verification, and clickable `ExecReceiptV1` badges inline on `ThreadScreen` tool calls.

7. **Settings, Usage Telemetry & One-Tap Connection Doctor**
   - Build **`SettingsScreen`**: default harness/model/reasoning effort, permission mode override (keeping `bypassPermissions` default), Mode-1 vs Mode-2 (`OA3E v3`) Cloud Mirror opt-in + vault wipe, E2EE push relay setup, local model storage manager, and redacted diagnostic log export.
   - Mount `PsiUIKit`'s **`UsageChartView`** for token/cost/turn analytics and local Zealot/Metal tokens-per-second history.
   - Surface `PsiHostLink.diagnoseHostJson` inside `HostsScreen` as a live **Connection Doctor** sheet showing per-candidate RTT (LAN vs Tailnet vs Relay), TLS status, and Ed25519 host-proof verification.

8. **Advanced Coding Workbench Parity**
   - **Structured Agent Cards**: Dedicated interactive **Plan Approval**, **Multi-Choice Question**, and **Subagent / Prompt Queue** drawers in `ThreadScreen`.
   - **Inline Diff Review Comments & Hunk Staging**: Tap any line in `ReviewScreen` (`PsiReviewDiffView`) to attach a line-scoped review comment queued straight into the agent prompt, plus `Hide tests` / `Ignore whitespace` toggles and per-hunk stage/unstage in `GitScreen`.
   - **Share Extension Handoff Consumer**: Handle incoming `psionic://share` payloads from `PsionicShareExtension` / `PsiShareReceiverActivity` to open a pre-populated `ThreadScreen` composer (with EXIF-stripped media) or queue via `DurableOutboxQueue` ("Send Later").
   - **Offline FTS5 Search & Desktop Session Attach**: Local SQLite/FTS5 index of cached session titles/transcripts for instant offline search, plus an `ExternalSessionBanner` to seamlessly take over a session started in Psionic Code TUI/desktop.
   - **One-Tap "Continue in Cloud"**: When a paired Mac is asleep/offline (e.g., `Code=503`), offer one-tap handoff into Mode-2 `OA3E v3` Cloud Mirror for opted-in users.

---

### P2 — Polish, Benchmarks & Long-Term Moat (Do Third)

9. **Automated Simulator Layout & Performance Benchmark Gate**
   - Add an automated simulator E2E harness asserting: cold start `< 250 ms` to cached Inbox, `0` dropped frames on 250-event thread scroll at 120 Hz, `0` NitroUI runtime errors/warnings, and RSS within Jetsam budget.
10. **Coalesce Pure-GPU Metal & Edge Decoder Integration**
    - Port `coalesce-edge-bridge.c`, `coalesce-ui3d-bridge.c`, `CoalesceGpuCompositor`, and `EdgeDecoderHost` from `apps/psionic-mobile/ios/` for hardware-accelerated ambient shaders and edge decoding where desired.
11. **Biometric Vault Lock, Apple Watch Approvals & Multi-Scene iPadOS**
    - Optional Face ID / Biometric gate on Mode-2 Cloud Vault export and destructive Git force-push/reset actions.
    - Rich `UNNotificationCategory` actions (`Approve` / `Deny`) on E2EE push notifications so users can approve agent turns directly from Apple Watch or Lock Screen without opening the app.
    - Multi-window iPadOS (`UIApplicationSupportsMultipleScenes`) so two workspaces can run side by side.
12. **Optional Signed Hermes Bytecode Hot-Patching & Legacy Cutover**
    - Decide whether binary TestFlight/App Store updates suffice for Static Hermes AOT, or add a strictly Ed25519-signed `.hbc` hot-patch lane for emergency JS fixes.
    - Once P0 items 1–5 are verified on physical iPhone + Android hardware, promote `apps/psionic-mobile-nitro` to the primary TestFlight / Play Store track and deprecate the legacy WebView shell in `apps/psionic-mobile`.
