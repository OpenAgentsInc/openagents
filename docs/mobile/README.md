# OpenAgents Mobile & Cross-Platform Native UI — Master Historical Audit (`2023-11` → `2026-12-22`)

- **Audit Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `e9749b90f6` (`2026-12-22`), `vendor/coax` @ `6cd98be39c` (`v0.54.2`), `vendor/psionic` @ `515b2185f1`
- **Pre-Nuke Baseline Inspected:** `0b401561a0^` (`853417f290`, `2026-10-27`, spanning `39,405` pre-Nuke commits back to `0aa2d953dd` on `2023-11-07`)
- **Historical Span:** `2023-11-07` (Initial Laravel web commit) → `2024-12-06` (**Onyx** mobile announcement, `Ep. 139`) → `2026-07-08` (**Effect Native** mandate) → `2026-10-27` (The Coax Nuke, `0b401561a0`) → `2026-11-13` (**Coax Native** & `CNU1` signed OTA) → `2026-11-28` (`@effect/ui` hybrid WebView cutover, build `1439`) → `2026-12-17` (`OpenAgentsInc/mobile-archive` extraction, `#14815`) → `2026-12-22` (**Psionic Code** `/remote-control` `OA3E` v3 & web triage inbox)
- **Scope:** Every envisioned, specified, implemented, TestFlight/APK-shipped, extracted, dormant, and retired mobile application and cross-platform UI substrate across the entire history of OpenAgents — with deep forensic focus on **`Effect Native`** (`@effect-native/*` and its precursor **`Effuse`**), **`Coax Native`** (`coax/native/`, `CNU1` OTA, `wasm2js`/`JSContext`, and compiled C11/Metal GPU UI), **`Rust Native`** (`crates/rust-native*`), all **24 mobile client incarnations**, and every live or residual mobile surface on `origin/main` today.

---

## Document Map

| Document | Purpose |
| :--- | :--- |
| **[README.md](README.md)** *(this file)* | Executive verdict, comparison of the **four in-house cross-platform UI substrates**, master **12-era / 24-app chronological ledger**, seven defining architectural pivots, six never-repeat engineering lessons, live `origin/main` summary, and git recovery index. |
| **[psionic-code-mobile-spec.md](psionic-code-mobile-spec.md)** | **Psionic Code Mobile — Clean-Room Architecture Specification:** Concrete stack & subsystem blueprint reusing `@openagentsinc/ui` (`effect/ui`) inside out-of-process `WKWebView` (WebKit `JavaScriptCore`) & Android `WebView`, with `< 50 ms` Vite HMR, `PMU1` Ed25519-signed OTA updates, a shared `#authority` Coax C11 core (`libpsionic_mobile_core.{a,so}`) across iOS & Android NDK, and thin Swift 6 / Kotlin 2 hardware hosts (`Waves M0–M5`). |
| **[computer-to-mobile-and-chat-sync-audit.md](computer-to-mobile-and-chat-sync-audit.md)** | **Computer-to-Mobile Connectivity & Multi-Harness Chat Sync Audit:** Exhaustive audit of all 14 OpenAgents computer↔mobile bridge generations (CLI daemons, Desktop apps, Pylons/Swarms, Cloud Sandboxes), 60+ external systems across `docs/teardowns/` & `~/work/re` (`t3code`, `Happy`/`Happier`, `Pine`, `Conductor`, `Claude Code Bridge`, `Codex`, `Devin`, `Hydra`/`Plurnk`/`acpx`, `Orca`, `Paseo`, `OpenChamber`, `Omnara`), live `origin/main` sync seams, and our `Options A–E` matrix + 3-tier multi-computer/multi-harness sync architecture. |
| **[opencode-style-direct-tunnel-and-cloud-sync-spec.md](opencode-style-direct-tunnel-and-cloud-sync-spec.md)** | **Direct/Blind-Tunnel Pairing & Optional Cloud Sync Specification:** Concrete multi-mode connectivity spec emulating and hardening OpenCode (`v2.6.7`) + OpenTunnel (`0.6.2`/`v0.7.0`) + `opencode-mobile`: ships **Mode 1 (`paired_host`)** first—zero-account, zero-server-chat direct pairing across 1..N computers (`PsionicDaemonServer` + `ExternalHarnessCatalog` for Claude/Codex/Cursor/Gemini/AGY/OpenCode + `ServerLink` racing `[LAN, Tailscale, Blind TLS SNI Tunnel]` + zero-DB sealed-URL E2EE push)—while coexisting cleanly with **Mode 2 (`cloud_account`)** one-login Cloud Sync & Sandboxes (`Waves D1–D5`). |
| **[blood-language-mobile-and-effect-coax-assessment.md](blood-language-mobile-and-effect-coax-assessment.md)** | **Blood (`anomalyco/blood` `v0.0.19`) Mobile Suitability & Effect/Coax Absorption Assessment:** Evaluates why Blood is the wrong substrate for `Psionic Code Mobile` (0% `@openagentsinc/ui` reuse, no iOS/Android IME shell in `pkg/ui`, `9.48s` dev relink vs `<50ms` HMR / `PMU1` OTA, pre-alpha `f(p, g(mut p))` soundness & `unsup:closure` gaps, unaudited `pkg/tls`/`std.crypto`), while specifying **12 concrete ideas (`A1–A6`, `B1–B6`)** to absorb directly into Effect v4, `@openagentsinc/ui`, `Psionic Code`, and Coax/Psionic. |
| **[effect-native-audit.md](effect-native-audit.md)** | **Forensic Audit of `Effuse` & `Effect Native` (`@effect-native/*`):** Covers `Effuse` Waves 1–3 (`2025-12`–`2026-02`), the `2026-07-08` single-day Effect Native pivot & `CV0–CV5` mandate, all 14 design docs, `OpenAgentsInc/effect-native` (`84,902` LOC) & 7 vendored packages (`v0`→`v43`), `khala-mobile` & greenfield `apps/openagents-mobile` (`62,501` LOC, Liquid Glass, Sarah, and the `2026-07-12` iOS SwiftUI `TextField` focus-drop cluster), the `2026-08-04` measured removal audit (`eada3da795`), the `#9325` deletion, and disambiguation vs. today's `@effect/ui`. |
| **[coax-native-audit.md](coax-native-audit.md)** | **Forensic Audit of `Coax Native` (`coax/native/`):** Covers pre-Nuke C/Rust phone precursors (`crates/phone-host`), `coax/native.md` (`124b14a96c`) & `coax/native-updates.md` (`d9af9af3c8` App Store §3.3.1 B–C & Ed25519 `CNU1` wire format), WebKit/Wasm OTA (`1068`–`1069`), UIKit + `JavaScriptCore` `wasm2js` OTA + Arcade grayscale Metal overlay (`1070`–`1301`, `99,036` LOC), `#13645` JS-free C11/Metal GPU UI (`1391`–`1438`), `apps/everglade-mobile`, `#14074` Coax Web rename, `#14260` Wave 2–3 deletion (`-121,907` LOC), and compiler `COAX_NATIVE_CHECKS` / `coax mutate --native` disambiguation. |
| **[historical-apps-and-live-posture.md](historical-apps-and-live-posture.md)** | **All Other Mobile Apps (`2023-11` → `2026-12-17`) & Live `origin/main` Audit (`2026-12-22`):** Complete archaeology of `Onyx`, `Tricoder`, Swift-only v0.3 `ios/`, Tauri v2 iOS, `WGPUI` `autopilot-ios`, `AutopilotRemoteControl`, `Khala` SwiftUI & Skia/Expo, plain-RN Arcade mirror, `Rust Native` `Coder Mobile` (3D Verse) & `OpenAgents Mobile 1.0`, `icecream-ios`, Zeron/Comet UniFFI (`1016` parity run), the `1439`–`1466` hybrid `@effect/ui` WebView apps (`apps/ios` & `apps/android`), the `#14815` `mobile-archive` extraction, and a file-by-file live vs. stale-drift audit of `origin/main` today. |

---

## Executive Verdict: Three Years, 24 Mobile Incarnations, and Four In-House UI Substrates

Across three years of continuous shipping and clean-slate architectural resets (`2023-11` → `2026-12`), OpenAgents built **24 distinct mobile apps, native wrappers, and mobile game runtimes** across iOS and Android, shipping hundreds of internal and external TestFlight builds (`Onyx`, `Tricoder`, `Khala` `1–13`, `OpenAgents Mobile` `105–116`, `Coder iOS` `38–53`, `OpenAgents 1.0` `1–59`, `Zeron/Grid` `1001–1029`, `Coax Native` `1046–1301` & `1391–1438`, and Hybrid `@effect/ui` `1439–1466` + Android `v1.0.0-rc1`..`rc15`).

Beneath that surface churn sits a single recurring architectural tension: **should an AI-native company own a custom, schema-checked cross-platform UI substrate so coding agents cannot write invalid UI, or should it use thin platform-idiomatic surfaces and keep formal rigor strictly inside headless state, crypto, and transport layers?**

OpenAgents tested the "own the UI substrate" hypothesis **four separate times** in twelve months (`Effuse`, `Effect Native`, `Rust Native`, and `Coax Native`)—and **all four converged on the exact same failure modes** within days to weeks:

```mermaid
flowchart TD
  subgraph Gen1["Gen I: Early Mobile & Remote Prototypes (2024-12 to 2026-06)"]
    Onyx["Onyx v1 & apps/onyx (Expo + Hyperview + Breez)"]
    ConvexMob["apps/mobile & Tricoder expo/ (Convex / Tailscale)"]
    SwiftTauri["Swift-only v0.3 ios/ (52.8kL) & Tauri v2 iOS (build 102)"]
    Effuse["Effuse Waves 1-3 (Effect v3 UITree -> deleted -46.4kL)"]
    WgpuiIos["apps/autopilot-ios (Rust WGPUI Metal -> deleted)"]
    KhalaPair["AutopilotRemoteControl -> Khala SwiftUI & Khala Mobile (Skia)"]
    Onyx --> ConvexMob --> SwiftTauri --> Effuse --> WgpuiIos --> KhalaPair
  end

  subgraph Gen2["Gen II: Custom Cross-Platform UI Substrates (2026-07 to 2026-12-02)"]
    EN["Effect Native (@effect-native/* v0-v43, 28 days, 62.5kL mobile)"]
    PlainRN["Plain RN Arcade Mirror (017ae3dedb, -58.2kL)"]
    RNat["Rust Native (Coder Verse 38-53, OA Mobile 1-59) & Zeron UniFFI (1001-1029)"]
    CN2A["Coax Native 2A: WKWebView Wasm + CNU1 Signed OTA (1068-1069)"]
    CN2B["Coax Native 2B: UIKit + JSCore wasm2js OTA + Metal Overlay (1070-1301, 99kL)"]
    CN3["Coax Native 3: JS-Free AOT C11 + Pure Metal GPU UI (1391-1438)"]
    KhalaPair --> EN --> PlainRN --> RNat --> CN2A --> CN2B --> CN3
  end

  subgraph Gen3["Gen III: @effect/ui Unification & Psionic Code Companion (2026-11-28 to 2026-12-22)"]
    Hybrid["Hybrid SwiftUI/Kotlin + @effect/ui WebView (iOS 1439-1466, Android rc1-rc17)"]
    Archive["Extracted to OpenAgentsInc/mobile-archive (2026-12-17, #14815)"]
    Live["Live origin/main: psionic-code /remote-control (OA3E v3 + ML-KEM-768) + Web Triage Inbox"]
    CN3 --> Hybrid --> Archive
    Hybrid --> Live
  end
```

### Comparison of the Four In-House UI Substrates vs. Host/Web Architectures

| Substrate / Stack | Active Window | Core Mechanism | Peak Mobile Footprint | What It Proved | Why It Was Retired |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. `Effuse`** *(Waves 1–3, Effect v3)* | `2025-12-05`–`12-10`, `2026-01-25`–`01-27`, `2026-02-06`–`02-20` | `StateCell<A>` + `DomService.swap` (no VDOM) + `dsrs` flat `UITree` catalog + `data-ez` bindings (`packages/effuse*`) | Desktop/Web + `effuse-panes` mobile docs (`46,418` LOC across 5 pkgs) | Effect `Scope`-supervised mount fibers and HMR state snapshot/restore (`__EFFUSE_HMR__`). | Twice displaced by Rust-only / GPUI mandates (`661c988d71`, `5afa49cdbc`) before reaching native mobile parity. |
| **2. `Effect Native`** *(`@effect-native/*`, Effect v4)* | `2026-07-08` – `2026-08-05` *(28 days)* | Closed 79-tag Schema `View` union + closure-free `IntentRef` lowered via `render-dom`, `render-rn` (+ internal `@expo/ui` iOS 26 Liquid Glass), and `render-canvas` | `apps/openagents-mobile`: **194 files / `62,501` LOC** (+ `84,902` LOC upstream, `35,044` LOC vendored) | Pure Effect v4 state programs with zero React hooks/JSX in app files; live iOS 26 `.glassEffect` lowering. | Upstream stalled after 8 days; async `SubscriptionRef` echo dropped iOS SwiftUI `TextField` keyboard focus on every keystroke (`3470da0bd7`..`e722c253d7`); SSR & inline rich-text broke; 3-way hunk-vendoring tax slowed velocity (`eada3da795`). |
| **3. `Rust Native`** *(`crates/rust-native*`)* | `2026-09-26` – `2026-10-27` *(31 days)* | Bounded semantic `rust_native::View<I>` / `Node<I>` trees across C/JNI FFI to SwiftUI/UIKit (`NativeChat.swift`) & Android (`NativeRenderer.kt`) | `rust-native` (`20,143`L) + `coder-mobile` (`20,172`L) + `openagents-mobile` (`46,824`L) + hosts (`>340k`L) | Fast native transcript painting, CoreText SF Pro/Mono line-break gates (`#11291`), and embedded `wgpu` 3D Verse worlds. | Superseded first by the UniFFI + `rustybuzz` Zeron fork (`#11901`, `dba20df768`), then wiped in the Oct 27 Coax Nuke (`0b401561a0`). |
| **4. `Coax Native`** *(`coax/native/`, `gpu.coax`)* | `2026-11-13` – `2026-12-02` *(19 days)* | **2A:** Coax→Wasm in `WKWebView` + Ed25519 `CNU1` OTA.<br>**2B:** Coax→`wasm2js` in `JSContext` → UIKit + Metal overlay.<br>**3:** JS-free AOT C11 → 28-float pure Metal/Vulkan GPU UI. | **2B:** 321 files / **`99,036` LOC** (`1301`).<br>**3:** `1,788` → `14,918` LOC (`1391`–`1438`); `~360k` LOC total frontend Coax. | App Store DPLA §3.3.1 B–C compliant `wasm2js` OTA (`9bf683055b`); `#authority` wallet/copy policies; sub-frame Metal UI. | Reinvented text selection, IME, OAuth, accessibility, and virtualized markdown in C/Metal (`64 MB` thread stack, `512 KB` C frame caps); doubled feature work vs. `@effect/ui` (`#14260`, `4907e4ab23`). |
| **5. Hybrid `@effect/ui` WebView** *(`apps/ios` + `apps/android`)* | `2026-11-28` – `2026-12-17` *(19 days in-repo)* | Zero-WASM `@effect/ui` SPA (`dist/mobile/`) over `openagents://app/` / `WebViewAssetLoader` + lockstep Swift/Kotlin `MobileBridgeHost` (`check-native-bridges.mjs`) | `apps/ios` (`48`f / `11,947`L) + `apps/android` (`33`f / `7,493`L) = **`81`f / `19,440` LOC** | Instant 1:1 iOS/Android/Web/Desktop workbench parity (`1439`–`1466`), Passkeys PRF, `/mesh`, and Tailscale Sarah voice. | Extracted cleanly to **`OpenAgentsInc/mobile-archive`** (`fb89358cb6`, `#14815`) during the Dec 17 **Psionic Code** monorepo refocus (`OC-03`). |
| **6. Psionic Code Remote + Responsive Web** *(Live)* | `2026-12-20` – present (`origin/main`) | `psionic-code` `/remote-control` (`X25519+ML-KEM-768` + `OA3E` v3 + `zstd`) + responsive `@effect/ui` web triage inbox (`MobileVirtualKeyboard.ts`) | `apps/psionic-code/src/remote/` (`2,438`L) + triage/keyboard (`2,056`L); **`0` native mobile wrapper LOC** | Post-quantum E2EE session pairing (`openagents://remote-control`), race-safe `SingleWinnerApprovalBroker`, `<=30s` desktop focus gate. | **Active canonical architecture on `origin/main` (`e9749b90f6`).** |

---

## Master 12-Era / 24-App Chronological Ledger (`2023-11` → `2026-12-22`)

| Era | `#` | Mobile App / Runtime | Repo Path(s) & Bundle ID | Active Window | Stack & Key Capabilities | Peak Scale & Builds | Fate & Terminal Commit |
| :--- | --: | :--- | :--- | :--- | :--- | :--- | :--- |
| **0** | **1** | **Early Responsive Web & Expo Chat Spike** | `resources/` (`#238`), `chat/app.json` (`#705`) | `2024-02` – `2025-02-15` | Responsive mobile web views (`5864e53584`) + 1-day Expo chat spike (`06a15326f3`). | Prototype | Swapped for Vite in `6a40a34a6a` (`2025-02-15`). |
| **0** | **2** | **Onyx v1** *(External Mobile Repo)* | External repo (`Eps. 139–153`) | `2024-12-06` – `2025-03` | Expo RN + nodeless Breez SDK Liquid Bitcoin wallet + MCP client to Pylon + on-device Llama 3.2 1B + Groq/Whisper voice + **Hyperview** HXML UI. | Shipped iOS/Android test builds | Succeeded by in-repo `apps/onyx` (`536f421422`). |
| **0** | **3** | **Onyx v2** *(In-Repo Monorepo)* | `apps/onyx` (`#756`) | `2025-03-22` – `2025-06-04` | Ignite RN / Expo + MobX-State-Tree (`WalletStore`, `ChatStore`, `CoderStore`) + shared `packages/ui` + AI SDK `useChat` + RxDB (`6194ba0ee7`). | 25 commits | Wiped in `2025-06-04` zero-base (`acc72ba4ca`). *(2026 `crates/onyx` was a desktop Markdown editor, retired `a8b4e8e5c5`.)* |
| **1** | **4** | **OpenAgents Convex Mobile** | `apps/mobile` (`#1173`, `Eps. 184–188`) | `2025-07-25` – `2025-09-23` | Expo SDK 53 + React 19 + RN 0.79.5 New Arch + Effect-TS/Confect service layer + OpenAuth GitHub SSO + 2-way Claude Code Convex sync & live APM (`#1225`). | EAS TestFlight submits | Wiped in `2025-09-23` zero-base (`759bae9940`). |
| **1** | **5** | **Project Tricoder** | `expo/`, `.maestro/`, `crates/expo`, `packages/tricoder` (`Eps. 191–193`) | `2025-10-21` – `2025-11-05` | Expo RN + `ts-rs` Rust types + 26 `.maestro` YAML flows + QR pairing over Tailscale/LAN to steer desktop Codex & Claude Code + self-upgrading Expo OTA (`Ep. 192`). | TestFlight + OTA | Deleted in Swift-only v0.3 cutover `0ee76be67a` (`#1414`, `2025-11-05`). |
| **1** | **6** | **OpenAgents Swift-Only v0.3** | `OpenAgents/` → `ios/` (`OpenAgents`, `OpenAgentsCore`) | `2025-11-03` – `2025-12-01` | Pure SwiftUI (`iOS 16+`/`macOS 14+`) + `nostr-sdk-ios` + `mlx-swift-examples` (BGE-small) + `swift-transformers` + Tinyvex DB + WebSocket Codex ACP bridge. | **325 files / `52,841` LOC** (`627` commits) | Wiped in `2025-12-01` Nuke (`d6b8ce1bec`). |
| **1** | **7** | **OpenAgents Tauri v2 iOS** | `tauri/`, `tauri/src-tauri/gen/apple` (`com.openagents.app`) | `2025-11-11` – `2025-12-01` | Tauri 2.x `WebviewUrl::App` + React + Tailwind + `assistant-ui` + Convex auth + Rust ACP + custom `libapp.a` static archive & dSYM pipeline. | **331 files / `17,743` LOC** · Build **`102`** (`6810f40ad7`) | Wiped in `2025-12-01` Nuke (`d6b8ce1bec`). |
| **2** | **8** | **Autopilot Expo Mobile** | `apps/expo` → `apps/mobile` (`com.openagents.autopilot`) | `2026-02-09` – `2026-02-21` | Expo dev-client + WorkOS magic-link/SSO + Convex feed (migrated `2026-02-19` in `a7b1b23f66` to Khala WS sync) + Maestro + Codex worker parity. | Local EAS iOS/Android | Deleted in `OA-RUST-058` (`c91180b88b`, `2026-02-21`). |
| **2** | **9** | **Autopilot WGPUI iOS** | `apps/autopilot-ios` | `2026-02-19` – `2026-02-24` | Pivoted (`b00da78400`, `38bff40907`) from SwiftUI to **100% Rust `wgpui` Metal GPU** Codex chat & Mission Control (`WgpuiBackgroundView.swift` + Rust `client-core`). | **53 files / `>13,000` LOC** (`74` commits) | Deleted in app surface cleanup `f7a0c222cf` (`2026-02-24`). |
| **3** | **10** | **Autopilot Remote Control** | `clients/mobile/AutopilotRemoteControl` (`com.openagents.autopilot-mobile`) | `2026-06-13` – `2026-06-26` | Expo RN operator client steering paired Pylon Autopilot Coder via `@openagentsinc/autopilot-control-protocol`, `expo-secure-store`, MMKV, & `updates.openagents.com` OTA. | **76 files / `8,264` LOC** | Retired cleanly in `d12f02c99e` (`2026-06-26`) for native SwiftUI `Khala`. |
| **3** | **11** | **Khala Voice & Chat iOS** *(+ Apple FM Bridges)* | `clients/mobile/Khala` → `clients/khala-ios` (`com.openagents.khala`) | `2026-06-26` – `2026-07-14` | Zero-Expo/zero-OTA local-Xcode native SwiftUI (`ADR-0011`): on-device push-to-talk STT, Khala SSE chat, and `"Talk to Artanis"` operator SSE (`#6363`, `#6535`). | TestFlight builds **`1`–`6`** | Retired in `9e99de2ab2` (`2026-07-14`). *(Companion `swift/lev-bridge` survived to `0b401561a0^`.)* |
| **3** | **12** | **Khala Mobile** *(Skia + Arcade Harvest + First EN)* | `clients/khala-mobile` (`KhalaCode`) | `2026-07-04` – `2026-07-14` | Expo 57 / RN 0.86 + `@shopify/react-native-skia` Arwes HUD harvest (`#8391`–`#8402`) + Postgres `khala-sync` (`expo-sqlite`) + IAP webhooks + first 2 Effect Native screens (`#8568`, `#8597`). | **373 files / `38,603` LOC** · Builds **`1`–`13`** | Frozen & retired in `9e99de2ab2` (`2026-07-14`) for greenfield `apps/openagents-mobile`. |
| **4** | **13** | **OpenAgents Mobile (Life 1: `Effect Native`)** | `apps/openagents-mobile` (`com.openagents.app`) | `2026-07-09` – `2026-07-27` | Pure `@effect-native/{core,render-rn,tokens}` (`v5`→`v43`) on Expo 57 / RN 0.86 + `@expo/ui` iOS 26 SwiftUI `.glassEffect` Liquid Glass + Sarah `/sarah/api` SSE + Android proof + ~120 intents. | **194 files / `62,501` LOC** · Builds **`105`–`116`+** | Wiped (`-58,241` LOC) in plain-RN rebuild `017ae3dedb` (`2026-07-27`). |
| **5** | **14** | **OpenAgents Mobile (Life 2: Plain RN Arcade Mirror)** | `apps/openagents-mobile` (`com.openagents.app`) | `2026-07-27` – `2026-08-28` | Zero-Effect-Native plain React Native using Arcade `$`-prefixed styles, Omega Desktop Aiur dark theme (`IBM Plex Sans` + `Lilex`), read-only `OMEGA-DELTA-0154` mirror, & Sarah voice command center. | Rebuilt from `1,134` LOC base | Deleted in Wave 3 TS package graph removal `fae80bde79` (`2026-08-28`). |
| **6** | **15** | **Coder Mobile** *(`Rust Native` + 3D Verse)* | `bins/coder-{ios,android}`, `crates/coder-mobile`, `crates/rust-native` (`com.openagents.coder`) | `2026-09-26` – `2026-10-27` | Opens into 3D **`wgpu` Metal/Vulkan Verse** (*Ruins*, *Lagrange 1*, *Gym*); tapping the in-world 3D monitor opens encrypted Nostr-paired `rust_native::View<I>` `Chats` on SwiftUI & Kotlin (`Ep. 281`). | **525 files / `144,226` LOC** · Builds **`38`–`53`** | Wiped in the Oct 27 Coax Nuke (`0b401561a0`). |
| **6** | **16** | **OpenAgents Mobile 1.0** *(`Rust Native`)* + **Mockup iOS** | `bins/openagents-{ios,android,mockup-ios}`, `crates/openagents-mobile` (`com.openagents.app`) | `2026-09-27` – `2026-10-16` | Shared Rust `openagents-mobile` (`46,824`L) + `NativeChat` / `NativeRenderer.kt`: ChatGPT shell, Breez Spark wallet, Tailnet `NIP-HOST` Computers, Robot Lab (`dd080dbf21`), Projects, custom agents (`#11904`). | **598 files / `267,900` LOC** · Builds **`1`–`59`** | Deleted in `#11901` (`c63b8bbe5c`, `2026-10-16`) when Zeron subtree landed (`mockup-ios` lingered to `0b401561a0^`). |
| **6** | **17** | **Ice Cream Man iOS** | `bins/icecream-ios` (`com.openagents.icecreamman`) | `2026-10-14` – `2026-10-27` | Thin UIKit + `WKWebView` serving bundled `crates/icecream-web` Wasm/JS offline via `icecream://game/index.html` (`GameScheme.swift`) + `PadBridge.swift` gamepads. | **34 files / `4,389` LOC** | Wiped in the Oct 27 Coax Nuke (`0b401561a0`); inspired post-Nuke `openagents://app/`. |
| **6** | **18** | **OpenAgents Zeron/Comet Subtree + `phone-host`** | `apps/openagents/apps/{ios,android}`, `crates/mobile`, `crates/phone-host` (`com.openagents.app`) | `2026-10-16` – `2026-10-27` | Subtree of `coder-desktop` (`comet`→`zeron`): UIKit/Kotlin + UniFFI `crates/mobile` + `rustybuzz`/CoreText analytic layout + `Loro` CRDT → `1016` Android/iOS parity (`9b97108335`) → `1024`–`1029` Aethyr Grid entry (`1e75fe8b4f`) + `phone-host` C ABI (`57286b8f5e`). | **1,436 files / `225,159`+ text LOC** · Builds **`1001`–`1029`** | Wiped hours after `58dab20fb5` in the Oct 27 Coax Nuke (`0b401561a0`). |
| **7** | **19** | **Post-Nuke Verse + Spark iOS** | `apps/openagents-ios`, `verse/`, `pay/` (`com.openagents.app`) | `2026-10-27` – `2026-11-12` | Clean-room `coax0` rebuild: UIKit shell + iOS 26 `WKWebView` Grid + Metal fallback + Breez Spark Keychain wallet + `verse/voice.coax` echo-learning + `verse/phone-signin.coax` (`NIP-98` QR). | **185 files / `85,782` LOC** · Builds **`1046`–`1061`** | Converted in place into the Coax Native starter (`3cf386e1ba`, `2026-11-13`). |
| **8** | **20** | **Coax Native Phase 2A** *(WebKit/Wasm + `CNU1` OTA)* | `apps/openagents-ios`, `coax/native/`, `proto/coax-native/` | `2026-11-13` | Coax → `.wasm` in `WKWebView` (`dom-host.js`), Ed25519-signed `CNU1` whole-package OTA via Cloud Run `oa-updates`, & mutant-killed read-only Spark `0.27.2` balance in `extras/app.coax`. | **212 files / `89,533` LOC** · Builds **`1068`–`1069` (OTA 5)** | Upgraded same day to `WKWebView`-free UIKit + `JavaScriptCore` (`9bf683055b`). |
| **8** | **21** | **Coax Native Phase 2B** *(UIKit + `JSContext` `wasm2js` OTA + Metal Worlds)* | `apps/openagents-ios`, `apps/shared/native/`, `coax/native/`, `components/native/` | `2026-11-13` – `2026-11-15` | Coax → Binaryen `wasm2js` → `JSContext` (32 MiB, DPLA §3.3.1 B–C) → UIKit (`NativeControls`/`NativeChrome` mono skin `#13580`), resident computer clients (`1074`), `#13607` Arcade grayscale + Metal `ArcadeScene` (`1088`), streamed Metal worlds & **Microduck** robotics (`1094`–`1301`). | **321 files / `99,036` LOC** · Builds **`1070`–`1301`** | Deleted in `#13645` (`269227265a`, `2026-11-15`, collapsing iOS to `23` files / `1,788` LOC). |
| **8** | **22** | **Everglade Mobile** *(Standalone Coax Realm App)* | `apps/everglade-mobile`, `metaverse/native` (`com.openagents.everglade`) | `2026-11-11` – `2026-11-20` | Native iOS Metal (5 Coax `.framework` realms, 512-texel phone tiers) & Android C/NDK + SPIR-V (*Golemancers' Workshop*). | **34 files** (`195–466 MB` GPU RSS) | Retired in `#13856` (`28b5c98338`, `2026-11-20`) in favor of unified engine targets. |
| **9** | **23** | **Coax Native Phase 3** *(JS-Free C11 + Pure Metal GPU UI)* | `apps/openagents-ios`, `components/backend/gpu.coax` (`com.openagents.app`) | `2026-11-15` – `2026-11-28` | Zero JS / Zero Wasm / Zero OTA: AOT C11 Coax emitting 28-float GPUI-style vertices onto one `MTKView` (`gpu-page.coax`; brief SwiftUI Tailscale detour at `1419`–`1423`), Passkeys, Cloud Chat v2, `ConvexMobile`. | `1,788` → **`14,918` LOC** · Builds **`1391`–`1438`** | Replaced as default UI in `0fc2377f4b` (`1439`, `2026-11-28`); GPU code deleted in `f24a4170b7` & `4cabeaffc4` (`#14260`, `2026-12-02`). |
| **10–11** | **24a** | **OpenAgents Hybrid `@effect/ui` Mobile** *(iOS + Android)* | `apps/openagents-{ios,android}` → `apps/{ios,android}` (`com.openagents.app`) | `2026-11-28` – `2026-12-17` | Zero-WASM `@effect/ui` `dist/mobile/` over `openagents://app/` & `WebViewAssetLoader` + lockstep `MobileBridgeHost.{swift,kt}` (`check-native-bridges.mjs`), headless `ios-app.coax` C policy lib, `/mesh` (`1465`), & Tailscale Mac Psionic Sarah voice (`1466`). | **81 files / `19,440` LOC** · iOS **`1439`–`1466`**, Android **`rc1`–`rc17`** | Extracted with full history to **`OpenAgentsInc/mobile-archive`** on `2026-12-17` (`fb89358cb6`, `#14815`). |
| **12** | **24b** | **Psionic Code Remote Companion & Web Triage** *(Current)* | `apps/psionic-code/src/remote/`, `apps/web/`, `packages/ui/` | `2026-12-20` – present (`e9749b90f6`) | `/remote-control` (`openagents://remote-control` QR + 6-char code, `X25519+ML-KEM-768`, `OA3E` v3 `AES-256-GCM` + `zstd`), `SingleWinnerApprovalBroker`, `<=30s` desktop focus gate, 3-bucket triage inbox, & `MobileVirtualKeyboard.ts`. | **`4,494` LOC** across `psionic-code`, `web`, `ui` | **LIVE & VERIFIED on `origin/main`.** |

---

## Seven Defining Architectural Pivots

1. **Standalone On-Device Mobile Agent → Remote Observation, Triage & Approval Companion:** Early Onyx experiments (`Eps. 139–153`) put local Llama 1B inference and self-custodial Lightning nodes directly on phones, hitting thermal, battery, background-execution, and App Store review friction. Every durable iteration since (`Tricoder`, `AutopilotRemoteControl`, `Coder Mobile`, `Hybrid 1446`, and today's `psionic-code` `/remote-control` `arc-08`) converged on the **single-execution-owner rule** (`74502d52b5`): heavy coding runs execute on a workstation or cloud sandbox, while the phone pairs via QR, triages `Needs input | Working | Ready for review`, approves tool calls race-safely (`SingleWinnerApprovalBroker`), and drives low-latency voice.
2. **Data-Serialized Custom UI Catalogs (`Effuse`, `Effect Native`, `Rust Native`, `Coax Native`) → Standard `@effect/ui` DOM + Native Capability Bridges:** Four separate attempts to represent UI as closed, closure-free Schema/Rust/Coax data unions hit the same wall: rich text selection, IME/CJK composition, mobile software-keyboard focus ownership, virtualized variable-height streaming markdown, and OAuth/Passkey sheets are deeply stateful OS primitives that fight declarative whole-tree re-projection.
3. **Custom GPU Triangle Chrome (`WGPUI`, `Coax Native #13645`) → GPU Reserved Strictly for 3D/Compute:** Drawing standard forms and chat transcripts onto raw Metal/WebGPU triangles (`apps/autopilot-ios`, `gpu-page.coax`, `gpui_web`) sacrificed browser/OS accessibility (`AccessKit` gaps in `eada3da795`), required `64 MB` thread stacks and `512 KB` C frame guards on iOS (`eb5b4c5e2b`), and forced every IDE view to be written twice. `#14260` eliminated Coax frontend UI permanently, reserving Metal/CUDA strictly for **Psionic** ML inference.
4. **Expo/EAS Cloud & Custom `CNU1` `wasm2js` OTA → Zero-OTA Static Bundles & Protocol Envelopes:** After swinging between Expo EAS Updates (`Tricoder`), strict no-OTA local Xcode (`ADR-0011` `Khala`), and a custom Ed25519 `CNU1` + Binaryen `wasm2js` `JavaScriptCore` OTA pipeline (`d9af9af3c8`, `9bf683055b`), OpenAgents simplified mobile updates first to deterministic in-bundle `dist/mobile/` builds (`#14168`) and ultimately to responsive web + versioned **`OA3E` v3** wire envelopes (`1ec6a28dcb`).
5. **Ad-Hoc Dual-Platform Drift → Mechanically Enforced Symmetric RPC Contracts (`check-native-bridges.mjs`):** Prior to `2026-11-30`, Android either lagged weeks behind iOS (`bins/openagents-android`, Coax NDK stubs) or diverged silently (`b46849aabe`). Introducing `check-native-bridges.mjs` (`575657a305`, `f3760fe228`) over a shared zero-WASM `@effect/ui` bundle forced 1:1 literal RPC parity across TypeScript, `MobileBridgeHost.swift`, and `MobileBridgeHost.kt`.
6. **Sats/Spark Wallets Inside iOS App Store Builds → v1.0 USD-Only Chrome (`92fb5163c7`) & Terminal/Sovereign Bitcoin:** Embedding `breez-sdk-spark` inside mobile apps repeatedly caused Keychain migration churn, App Store review risk, and `#load` coupling to `runtime/pay/*` (`OC-03`). On `2026-11-27` (`92fb5163c7`), Web/Desktop/Mobile v1.0 chrome moved strictly to integer **USD credits (`$X.XX` / `usd_micros`)**, while self-custodial Breez Spark `0.32.0` + 2-of-3 FROSTR Bitcoin custody anchored cleanly in **Psionic Code (`v0.5+`)** CLI/TUI.
7. **In-Monorepo Native Wrapper Maintenance → `OpenAgentsInc/mobile-archive` Extraction (`#14815`):** Auditing the 2.93M-LOC monorepo on `2026-12-17` (`97a392d769`, `OC-03`) showed `apps/ios` and `apps/android` (`19,440` LOC) had zero coupling to `apps/psionic-code` while blocking `coax-runtime` extraction via `ios-app.coax`. Extracting them to `OpenAgentsInc/mobile-archive` (`fb89358cb6`) freed `psionic-code` to ship clean post-quantum `OA3E` v3 remote control (`1ec6a28dcb`) three days later with zero native-wrapper tax.

---

## Six Never-Repeat Mobile Engineering Pitfalls

1. **Never put an async stream/store round-trip inside a native mobile text input's keystroke loop:** In Effect Native (`3470da0bd7`..`e722c253d7`, `2026-07-12`), routing `onTextChange` → `Intent` → `SubscriptionRef` → `controlledValue` into `@expo/ui`'s SwiftUI `TextField` rebuilt the native field and dropped UIKit first responder (dismissing the iOS keyboard) on **every single character typed**. Text editing and IME marked-text composition must stay synchronously owned by the native/DOM input control.
2. **Never ship a mobile build without simulator/emulator pixel-proof & tap-intent receipts:** Effect Native build `105` (`e08f995430`) shipped to TestFlight with its Liquid Glass island pushed completely off-screen by `height: "full"` inside `SafeAreaView` and black-on-black unreadable buttons (`8f3cfbe77a`).
3. **Never maintain a forked upstream UI vendor snapshot via manual hunk merges:** Patching `@effect-native/render-rn` locally while bumping `v5` → `v43` broke clean directory copies within 24 hours (`VENDORING.md`), consuming multi-agent cycles on 3-way merge archaeology instead of product features.
4. **Never hardcode `"cloud"` execution targets or asymmetric path allowlists in native mobile bridges:** The `2026-12-04` connected-environments audit (`b46849aabe`) caught Android `MobileCloudSessionBridge.kt` silently blocking `/api/desktop/*` and ignoring `setEnvironment` while iOS allowed it.
5. **Never collapse remote mobile agent runs to `no_ask=true` (`danger-full-access`) or poll transcripts on a foreground timer:** Diagnosed in the `2026-11-22` Tailscale mobile audit (`5e9dc70b08`) and solved permanently via `SingleWinnerApprovalBroker` (`apr:<threadId>:<key>`), monotonic `seq` SSE/WS resume, and `OA3E` v3 anti-replay windows (`1ec6a28dcb`).
6. **Never leave public download CTAs or agent verification skills pointing at extracted repositories:** Following `#14815` (`fb89358cb6`), `HomePage.ts`, `download.json` (`/download`), and `.agents/skills/desktop-ship-verify/SKILL.md` still contain residual references to TestFlight build `1466`, Android `v1.0.0-rc15`, and deleted `apps/ios/build.sh` scripts (see [historical-apps-and-live-posture.md §3](historical-apps-and-live-posture.md#part-3-forensic-audit-of-every-mobile-surface-on-originmain-today-e9749b90f6-2026-12-22)).

---

## Summary of Live Mobile Posture on `origin/main` Today (`e9749b90f6`)

- **Native iOS & Android Wrappers (`apps/ios`, `apps/android`):** **0 files in-repo** — extracted with full git history to **`OpenAgentsInc/mobile-archive`** in `fb89358cb6` (`2026-12-17`, `#14815`), with orphaned `apps/web` mobile entrypoints/push tables pruned in `27b29f2e38` & `0f3810787f` (`#14816`).
- **Psionic Code `/remote-control` & Post-Quantum E2EE Relay (`apps/psionic-code/src/remote/`, `2,438` LOC):** **LIVE & VERIFIED** (`1ec6a28dcb`, `2026-12-20`, `#14951`/`#14952`) — 6-char pairing code + `openagents://remote-control` QR URI, `X25519+ML-KEM-768` hybrid key exchange, `OA3E` v3 (`AES-256-GCM` + `zstd` `>=512B`, 64-seq replay window), and `SingleWinnerApprovalBroker`.
- **Responsive `@effect/ui` Web Triage Inbox & Mobile Viewport (`apps/web`, `packages/ui`, `2,056` LOC):** **LIVE & VERIFIED** — 3-bucket mobile/web triage (`Needs input | Working | Ready for review`), `shouldSuppressRemoteNotification` (`<= 30s` desktop focus gate), and `MobileVirtualKeyboard.ts` (`@effect/ui-kit` visual-viewport software-keyboard tracking).
- **Identified Residual / Stale Drift on `origin/main`:** Public `/` (`HomePage.ts`) and `/download` (`download.json`) still link iOS TestFlight `1466` and Android APK `v1.0.0-rc15`; `.agents/skills/desktop-ship-verify/SKILL.md`, `.agents/rules/{desktop-app,01-darklit-ui}.md`, `apps/web/README.md`, and `docs/INVARIANTS-CROSS-CUTTING.md` still mention deleted `apps/ios/` / `build:mobile` / `check:native-bridges` commands.

---

## Git & External Repository Recovery Index

Use read-only `git show <commit>:<path>` to inspect any historical mobile implementation without restoring retired trees:

```sh
# 1. Effuse (Waves 1-3) & Effect Native (@effect-native/*, OpenAgents Mobile Life 1)
git show 661c988d71^:docs/effuse/ARCHITECTURE.md
git show 5afa49cdbc^:packages/effuse/src/ui/catalog.ts
git show 0b3a74f37c^:docs/effect-native/README.md
git show 0b3a74f37c^:apps/openagents.com/packages/effect-native-core/src/index.ts
git show 017ae3dedb^:apps/openagents-mobile/package.json
git show eada3da795:docs/architecture/2026-08-04-effect-native-removal-audit.md

# 2. Pre-Nuke Mobile Lineage (Onyx, Swift-only v0.3, Tauri iOS, WGPUI, Khala, Rust Native, Zeron, phone-host)
git show acc72ba4ca^:apps/onyx/package.json
git show d6b8ce1bec^:ios/OpenAgentsCore/Package.swift
git show d6b8ce1bec^:tauri/src-tauri/tauri.ios.conf.json
git show f7a0c222cf^:docs/autopilot/wgpui-ios-cutover-log.md
git show d12f02c99e:docs/mobile/2026-06-26-autopilot-remote-control-retirement.md
git show 9e99de2ab2^:clients/khala-mobile/package.json
git show c63b8bbe5c^:crates/openagents-mobile/Cargo.toml
git show 0b401561a0^:bins/coder-ios/README.md
git show 0b401561a0^:docs/audits/2026-10-19-mobile-1.0-parity-run.md
git show 0b401561a0^:crates/phone-host/README.md

# 3. Coax Native (CNU1 Signed OTA, UIKit + JSCore wasm2js, Arcade Scene, Pure Metal GPU UI)
git show 4cabeaffc4^:coax/native.md
git show 4cabeaffc4^:coax/native-updates.md
git show openagents-ios-1301-source:apps/shared/native/NativeProgram.swift
git show 269227265a:apps/openagents-ios/App.swift
git show 4907e4ab23:docs/audits/2026-12-02-frontend-coax-and-legacy-cleanup-audit.md

# 4. Hybrid SwiftUI/Kotlin + @effect/ui WebView (Builds 1439-1466, pre-#14815 extraction)
git show fb89358cb6^:apps/ios/Sources/MobileBridgeHost.swift
git show fb89358cb6^:apps/ios/Sources/SarahPsionicVoiceBridge.swift
git show fb89358cb6^:apps/android/app/src/main/java/com/openagents/app/MobileBridgeHost.kt
git show fb89358cb6^:apps/web/scripts/check-native-bridges.mjs
```

**Extracted Companion Repositories (`OpenAgentsInc/*`):**
- **`OpenAgentsInc/mobile-archive`** — Extracted `apps/ios` & `apps/android` (`#14815`, `fb89358cb6`, `2026-12-17`).
- **`OpenAgentsInc/effect-native`** — Upstream 13-package `@effect-native/*` repository (`143` commits through `f53838e`, `2026-07-16`).
- **`OpenAgentsInc/coax-runtime`** — Extracted `runtime/{pay,cloud,convex-sync,dictation,lean,workos}` & Coax CLI/daemon trees (`#14815`).
- **`OpenAgentsInc/worlds`** — Extracted Metaverse / GameBuilder / Everglade 3D runtime trees (`#14814`, `7a16617b4e`).
