# 02 — 100% Coalesce 4-Surface Continuum & Unified Onboarding (Epic `#15128`)

**Core Objective:** Deliver **one 100% open-source, Coalesce-native (`#15083`) Psionic Code experience** across Desktop, Terminal, Web, and Mobile — with zero platform-forked native UI apps, zero React, zero WebKit/Electron bloat on Desktop, `< 50 ms` zero-flash cold launch, 1-click 3-tier local Zeratul setup, and seamless remote GPU / mobile handoff.

---

## 1. What Is Coalesce?

**Coalesce (`@openagentsinc/coalesce`, [coalesce.openagents.com](https://coalesce.openagents.com/))** is OpenAgents' open-source **cross-platform GPU UI, `#authority` Coax, 3-tier Psionic ML, and native mobile/desktop application framework**, layered cleanly as **Layer 2** atop [**Effuse**](./04-infrastructure-effuse-sovereignty.md) (**Layer 1** — our standalone Effect `4.2.0` web & SQL framework).

Instead of building four separate apps (React for Web, Electron for Desktop, SwiftUI for iOS, Jetpack Compose for Android), Coalesce gives every surface **four unified pillars**:

1. **Effuse Web & Data Core (Inherited from Layer 1):** Resource routing, `CoalescePage.define` React-free SSR/SPA on `effect/ui/html`, SQLite/PostgreSQL/MySQL `Model`, realtime WebSockets, durable workflows, and auth — zero duplicated web machinery.
2. **Multi-Theme `@openagentsinc/ui` + 3-Tier GPU Surfaces:** Dark-polarity `Psionic` (default), `Darklit`, and `Arcade` themes (`Psionic Sans` + `Psionic Mono`), scaling across **Tier 1** browser WebGPU (`<GpuCanvas>`), **Tier 2** zero-copy native Metal/Vulkan underlays, and **Tier 3** `120 Hz` **Pure-GPU** native apps (`apps/psionic-desktop` — zero Electron, zero WebKit, `3` GPU draw calls per frame).
3. **Dual-Plane Native Bridge + `#authority` Coax C11:** Thin OS shells (`<= 3,000` LOC/OS for Secure Enclave/StrongBox, Passkeys, Camera, Audio, Push, and swapchain) talk to shared Effect v4 logic over a **Control Plane** (schema-typed JSON RPC admitted by 0-mutant `#authority` Coax C11) and a **Binary Plane** (`psionic://shm/<slot>` zero-copy mmap ring — `0` base64/JSON serialization overhead for PCM voice, tensors, or git diffs), plus single-source `.coax` shaders compiled to `.wgsl`, `.metal`, and `.spv`.
4. **3-Tier `PsionicService` ML:** Transparently routes inference across **`LocalOnDevice`** (`Zealot-96M`, Parakeet/Whisper voice, `PQ4A`), **`PairedHost`** (your workstation GPU over LAN/Tailscale/tunnel), and **`OpenAgentsCloud`** (`https://openagents.com/api/v1`).

---

## 2. The 100% Coalesce & Coax-First Cross-Platform Law (`#15083`)

**OpenAgents builds cross-platform products (`macOS`, `Linux`, `Windows`, `iOS`, `Android`, `Web`) — NEVER macOS-only Swift apps or Android-only Kotlin apps.** Every line of UI layout, state-machine, or feature logic written in `.swift`, `.kt`, or `.cpp` silently forks our platforms, breaks Linux/Windows/Android parity, and violates Coalesce.

### 2.1 Where Every Line of Code MUST Live

| Layer | Canonical Language & Paths | Allowed Responsibilities | Strictly Forbidden |
| :--- | :--- | :--- | :--- |
| **Shared Domain, Daemon, Plugins, CLI & Web/DOM UI** | **Effect `4.2.0` TypeScript** (`packages/@openagentsinc/*`, `apps/psionic-code/`, `apps/web/`, `apps/psionic-mobile/src/`) | `Zeratul`/`PsionicEngine`, daemon HTTP/SSE/ACP APIs (`/api/plugins`, `/api/setup`, `/api/local-models`), plugin manifests/registries/catalogs, slash-command routing, `RunBudgetLedger`, auth/billing, React-free `CoalescePage`/`@openagentsinc/ui` Web & Mobile DOM views. | React, direct Google API calls, or duplicating daemon business logic in OS shells. |
| **Cross-Platform Pure-GPU UI, FSMs & Shaders** | **Single-source Coax** (`runtime/local/ui/ui3d/*.coax`, `runtime/local/coalesce/*.coax`, `runtime/local/mobile/*.coax`, `vendor/coax/coax/lib/ui_core/*`) | **ALL** Pure-GPU Desktop & Mobile layout, geometry, popover/clip math, hit-testing, theme tokens, composer chrome, sidebar, activity tree, diff viewer, command palette, scroll/tail-follow, onboarding/approval/profile/budget FSMs, `#authority` admission kernels, and multi-target GPU shaders (`coax wgsl` / `coax metal` / `coax spirv`). | Platform-specific `#ifdef` forks or duplicating geometry in Swift/Kotlin/C++. |
| **Thin OS Host Shells (`<= 3,000` LOC/OS target)** | **`.swift` / `.kt` / `.c` / `.cpp`** (`apps/psionic-desktop/{macos,linux}`, `apps/psionic-mobile/{ios,android}`) | **Platform hardware & OS syscall plumbing ONLY:** window creation & lifecycle (`NSWindow`/SDL3/UIKit/Activity), Metal/OpenGL/Vulkan swapchain & 3-pass draw-call submission of Coax-emitted instance buffers, OS glyph rasterization (CoreText/FreeType2) into the `R8` atlas, 1:1 native IME `InputAirlock`/clipboard/`A11yAirlock`, OS Keychain/Secure Enclave/StrongBox, Passkeys, Audio/Camera/Push/BLE/file-picker syscalls. | **ZERO** product screens, **ZERO** layout/popover/clip/hit-test math, **ZERO** UI/budget/profile/routing/approval FSMs, **ZERO** plugin registries or slash-command parsers, **ZERO** markdown/diff/activity-tree layout engines, **ZERO** daemon JSON/SSE business reducers, **ZERO** SwiftUI/UIKit/AppKit/Jetpack Compose/C++ widget trees. |

### 2.2 Candid Native-Shell Debt Scorecard (`2026-12-28`) & Anti-Regression Ratchet

During rapid Pure-GPU prototyping, platform host directories accumulated **legacy fat-shell debt** far above the `<= 3,000` LOC/OS ceiling — which repeatedly tricked agents into copying the Swift/C++ pattern instead of authoring in Coax:

| Host Shell | Measured LOC (`2026-12-28`) | Target Ceiling | Action Law |
| :--- | ---: | ---: | :--- |
| `apps/psionic-desktop/macos/Sources/*.swift` (`18` files) | **`22,143` LOC** | `<= 3,000` LOC | **LEGACY DEBT — DO NOT COPY OR GROW.** Extract plugin registry, slash commands, composer/popover/activity/sidebar/onboarding controllers, and daemon reducers into `runtime/local/ui/ui3d/*.coax` + Effect daemon APIs. |
| `apps/psionic-desktop/linux/src/*.cpp` (`5` files) | **`7,257` LOC** | `<= 3,000` LOC | **LEGACY DEBT — DO NOT COPY OR GROW.** Collapse `DesktopEngine.cpp` (`4,380` LOC) & `ZeratulClient.cpp` onto the exact same Coax `ui3d` C11 kernel + daemon ABI as macOS. |
| `apps/psionic-mobile/ios/Sources/*.swift` | **`35,414` LOC** | `<= 3,000` LOC | **LEGACY DEBT — DO NOT COPY OR GROW.** Extract markdown/session/gym/tool/repo-pack logic into Coax + shared Effect TS. |
| `apps/psionic-mobile/android/.../*.kt` | **`22,301` LOC** | `<= 3,000` LOC | **LEGACY DEBT — DO NOT COPY OR GROW.** Collapse duplicated Kotlin hosts onto the same Coax C11 JNI kernel + shared Effect TS. |
| **Canonical Single-Source Coax UI (`runtime/local/ui/ui3d/*.coax`)** | **`8,468` LOC** | **Primary home** | **Author ALL new Pure-GPU UI geometry, widgets, popovers, tokens, and FSMs HERE first**, compiled once to C11 + shaders for every OS. |

> [!IMPORTANT]
> **Hard Ratchet Rule for Every Agent & PR:** Never add net-new product/UI/layout/FSM/registry/slash-command logic to `.swift`, `.kt`, or `.cpp`. Whenever you touch a Desktop or Mobile screen, put the state machine, layout/clip geometry, hit-testing, and slab emission in **single-source Coax (`runtime/local/ui/ui3d/*.coax`)** (with `#test` + `#authority` mutation checks) and put daemon/plugin/budget/business state in **Effect `4.2.0` TS** (`packages/*` / `apps/psionic-code/`), keeping native shell diffs to minimal thin C-ABI call-throughs so native LOC trends strictly downward toward `<= 3,000` LOC/OS.

```mermaid
flowchart TB
    subgraph S["4 Surfaces — One Coalesce Design & Control Plane"]
        TUI["OpenTUI CLI<br/>apps/psionic-code<br/>SSH-aware Device/Magic Auth · Live Job Attach"]
        DESK["Coalesce Tier-3 Pure-GPU Desktop<br/>apps/psionic-desktop<br/>0 WebKit/Electron · 0.0% Idle CPU/GPU · Single-Source Coax"]
        WEB["Coalesce Web & --serve<br/>apps/web + loopbackWebServe.ts<br/>React-free CoalescePage · Darklit/Psionic/Arcade · WebGPU"]
        MOB["Coalesce Mobile (iOS & Android)<br/>apps/psionic-mobile<br/>Dual-Plane Bridge (psionic://shm/) · 3-Path · 120Hz Voice"]
    end

    subgraph CP["Unified Effect 4.2.0 Daemon & Cloud Control Plane"]
        SETUP["/api/setup/* Two-Tier Readiness Gate<br/>+ /api/auth/* (PKCE, Magic Code, RFC 8628 Device, BYOK)"]
        LOCAL["/api/local-models/* (16 Endpoints)<br/>UMA Headroom · Hardlink Cache Reuse · 1-Click Zeratul Quickstart"]
        HUB["DesktopHostHub + HybridOffloadRouter<br/>Remote GPU Control · Saved $X.XX · E2EE Push (#15036)"]
    end

    TUI --> SETUP
    DESK --> SETUP
    WEB --> SETUP
    MOB --> SETUP
    SETUP --> LOCAL
    LOCAL --> HUB
```

---

## 3. The Four Surfaces Side-by-Side

| Surface | Path | Rendering & Bridge Architecture | Verified Performance & Purity Gates |
| :--- | :--- | :--- | :--- |
| **Pure-GPU Desktop** | `apps/psionic-desktop/` | **Coalesce Tier-3 Pure-GPU:** Single-source `#authority` Coax UI/3D kernel (`runtime/local/mobile/coalesce-ui3d-demo.coax` + `coax/lib/ui_core/*`), Metal 3-pass instanced slabs + Vulkan/SPIR-V Linux parity, CoreText `r8Unorm` glyph atlas, thin OS shell (`<= 3,000` LOC/OS) | **`0` WebKit / JSC / Electron linkage (`otool -L` gate)** · Returning users boot into `.minimalChat` in `< 50 ms` with `0` modal flash · **`101.0 ms` macOS / `61.1 ms` Linux TTFF**, **`1.87 ms` / `0.126 ms` key P95** (`#15119` CLOSED) · **`0.0%` idle CPU/GPU** (`6854b16d93`) |
| **OpenTUI CLI & Daemon** | `apps/psionic-code/` | Effect `4.2.0` + `@opentui/core` TUI + `PsionicDaemonServer` (ACP/HTTP/SSE), SSH-aware RFC 8628 Device / Magic-Code auth, live download attach | **`359.4 ms` prompt ready (`-35.1%`)**, **`17.83 ms` PTY key echo (`-76.1%`)** (`#15119` CLOSED) · `--local` builds pass **`verify:purity`** (`0` cloud hostnames) · Default `permissionMode = "bypassPermissions"` |
| **Coalesce Web & `--serve`** | `apps/web/` & `loopbackWebServe.ts` | React-free `CoalescePage.define` + `effect/ui/html` + `@openagentsinc/ui` (`defaultTheme: "psionic"`, runtime switching `psionic \| darklit \| arcade`, `<GpuCanvas>` Tier-1 WebGPU), `OT-20` cookie/Origin hardening | Darklit v2 wordiness & design lint gates (`<= 35` visible words/inspector, `Psionic Sans` chrome, `Psionic Mono` code-only, `"Log in"`, USD credits only in buyer UI) · Logged-in headless screenshot inspection (`pnpm --dir apps/web shots`) |
| **Coalesce Mobile (iOS/Android)** | `apps/psionic-mobile/` | **Dual-Plane Coalesce Bridge:** `CoalesceControlPort` (schema-typed JSON RPC admitted by `psionic-mobile-core.coax`) + zero-copy `CoalesceBinaryPort` (`psionic://shm/<slot>`, `0` base64/JSON overhead), `PsionicService` 3-tier routing (`LocalOnDevice` / `PairedHost` / `CloudGateway`), `#authority` `mobile-hw-policy.coax` (Jetsam `<= 45%`, thermal governor) | **`614.3 ms` TTFF**, **`6.47 ms <= 8.33 ms` key P95** (`120 Hz`, `#15119` CLOSED) · Physical **iPhone 17 Pro Max** Metal voice: Parakeet **`63.53 ms`**, Nemotron streaming **`20.19 ms` / `160 ms` chunk** (`13/13` causal parity, `c1f2cb4185`) |

---

## 4. Unified Onboarding, Local Models & Continuum Planes (`#15120`, `#15121`, `#15122`, `#15127`)

All four surfaces converge on one shared Effect `4.2.0` onboarding and hardware control plane (implemented across Epic `#15128` Waves 1–3):

### 4.1 Two-Tier Readiness Gate & Unified Auth (`#15120` — `M1a`)
- **`GET /api/setup/status` & `POST /api/setup/runtime-check`:** Separates fast instant-boot readiness from deep runtime diagnostics with exact pin-blaming and GPU contention detection (never blocks `< 50 ms` returning boot).
- **Unified `/api/auth/*`:** Supports WorkOS OAuth PKCE, Magic Code, SSH-friendly RFC 8628 Device Flow, and BYOK (`/v1/models` live probe, 7-day grant expiry warning, HTTPS host allowlist, atomic `O_EXCL 0600` credential persistence).

### 4.2 16-Endpoint Local Models & 1-Click 3-Tier Zeratul Quickstart (`#15121` — `M1b`)
- **Hardware-Aware Admission (`memoryEstimator.ts`):** Measures live Apple Silicon UMA `vm_stat` headroom and VRAM ceilings before admitting weights.
- **Zero-Duplicate Cache (`modelCacheReuse.ts`):** Hardlink-first reuse across HuggingFace / GGUF / `.pq8` / `.dq8` / `.zct1` local caches and `/sideload`.
- **1-Click Resumable Zeratul Quickstart:** Downloads and verifies the complete 3-tier local stack (`Zealot-96M + ZCT1` → `Dragoons` → `PQ4A + DFlash2`) with post-binary re-pricing, `8 s` slope ETA, Pause/Resume, and Residency v2 (`/eject` + `.stop`).

### 4.3 Zero-Flash Unified Setup Sheet (`#15122` — `M1c`)
- Single-source `#authority` Coax `ProviderSetupSheet` (`coalesce-ui3d-demo.coax`) for Desktop, mirrored in OpenTUI CLI (`apps/psionic-code/src/modes/setup/*`) and `CoalescePage` `--serve` Web (`loopbackWebServe.ts`), offering **Cloud (`$5` Starter)** and **1-Click Local Zeratul** side by side with zero modal flash for already-configured users.

### 4.4 Hosted Web Remote GPU Control & 3-Path Mobile Continuum (`#15127` — `M6`)
- **`DesktopHostHub` & `HybridOffloadRouter` (`apps/web`):** Lets users drive their own home/office Mac or Linux GPU from `openagents.com`, routing S1/local turns to the paired host while escalating S2 bursts to OpenAgents Cloud — showing transparent **`Saved $X.XX`** hybrid offload telemetry.
- **3-Path Coalesce Mobile Setup (`apps/psionic-mobile`):**
  1. **OpenAgents Cloud (`CloudGateway`):** Instant coding from a phone with zero workstation needed.
  2. **Paired Workstation (`PairedHost`):** LAN / Tailscale / blind TLS tunnel to your desktop GPU + E2EE lock-screen approval push (`#15036` via `notify.openagents.com`) + capability-granted `mobileClientMcp` (camera, dictation, location/context only when explicitly granted).
  3. **Standalone Offline (`LocalOnDevice`):** On-device `Zealot-96M` + `Fenix` `~6.1 MiB` `OARP1` repo sandbox + native `/dev/tassadar` C11 + `120 Hz` on-device Parakeet/Nemotron voice (`#15074`–`#15077`) — coding and auditing repos on an airplane with zero network bytes.

---

## 5. Voice & Spatial 3D Coalesce Direction (`#15092` CLOSED)

Already proven and closed on `origin/main`, Coalesce's Tier-3 Pure-GPU substrate extends naturally to **hands-free voice + 3D spatial workspace control**:
- **`oa.zealot.ui-nav.v1.zct1` (`98.55%` acc, `0.00%` coding false-trigger, `1.843 ms` Metal 4 p95)** instantly distinguishes workspace UI commands (*"turn on hand tracking, grab every third pane and move it left"*) from coding prompts without polluting agent turns.
- **`Dragoon-UI-Jarvis-300M v1.12` (`98.00%` state-equivalence, `269.8 MB` RSS, `150.1 ms` CPU)** compiles natural language into deterministic, schema-validated Coalesce 3D layout mutations governed by locked base-config authority rules.
- Combined with physical `iPhone 17 Pro Max` `20.19 ms` causal streaming ASR (`#15076`) and `oa.zealot.dictation-clean.v1.zct1` (`#15075`), Psionic Code supports true sub-second voice-to-code and voice-to-UI across Desktop and Mobile.
