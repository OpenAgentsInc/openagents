# Frontend Coax & Legacy Surface Deletion Audit

**Date:** 2026-12-02  
**Baseline Commit:** `5796fff6a5` (`origin/main`)  
**Policy Rule:** **Effect UI (`effect/ui` in `web/`) owns Desktop, Mobile, Web, and the UI component library. Zero frontend Coax outside the Game Engine (`metaverse-engine/`, `metaverse/`, `everglade/`, `gamebuilder/`, and their WebGPU realm pages/panes).**

---

## Executive Summary

At `5796fff6a5`, the repository tracks **28,705 files** totaling **5,571,571 LOC** (**1,916,668 Coax LOC** across **8,913 `.coax` files**) and **507.56 MB**.

Over November 27 – December 2, OpenAgents migrated its real product surfaces onto **`effect/ui` + Electron + `@opencode/sdk/effect`** (`apps/desktop/`, `apps/openagents-ios/` WebUI, `apps/openagents-android/`, and `web/`). However, almost the entire previous generation of Coax-drawn frontends, the Coax UI component library (`components/`), the legacy Swift/Coax desktop app (`apps/openagents-desktop/`), the legacy iOS Metal GPU UI fallback (`OA_IOS_LEGACY_GPU_UI`), ~30 non-game Coax Wasm web pages (`apps/openagents-web/`), the deprecated macOS prototype (`apps/openagents-macos/`), and the old WKWebView desktop bridge inside `web/` are still checked in, compiled by CI/release scripts, registered in `proto/registry.json`, and advertised as canonical in `AGENTS.md` and `docs/REPO-MAP.md`.

### Headline Impact

| Tier | Scope | Files | Lines (LOC) | Disk | Recommendation |
| --- | --- | ---: | ---: | ---: | --- |
| **Tier 1: Definite Delete** | Legacy Coax frontends (`apps/openagents-desktop/`, `apps/openagents-macos/`, `apps/oa-browser-helper/`, `evals/openagents-desktop/`, dead `components/` + `apps/shared/` + `coax/native/`, legacy `apps/openagents-ios/` GPU/Spark UI, non-game `apps/openagents-web/` pages, `coax/web/` GPUI/DOM UI checks, legacy WKWebView desktop bridge in `web/`) | **~2,420** | **~360,000** | **~33 MB** | **Execute in Waves 0–4** (after ~65 surgical file relocations for Game Engine / iOS / CLI) |
| **Tier 2: Owner Decision** | Adjacent legacy/parallel systems (`openagents/{runtime,daemon,workers,book,examples}`, `coax/lib/agent/desktop/`, `web/packages/effect-3d/`, `apps/music-studio/` + `music/`, `coder/tui/`, `apps/openagents-web/` SSR books/changelog/NIP/labs, `web/src/client/App.ts` vs `BareApp.ts`, `os/`) | **~580+** | **~170,000+** | **~11 MB** | **Explicit go/no-go per item** (§4 Decision Matrix) |
| **Tier 3: Explicitly Keep** | New `effect/ui` apps (`apps/desktop/`, slim `apps/openagents-ios/`, `apps/openagents-android/`, `web/`), **Game Engine** (`metaverse-engine/`, `metaverse/`, `everglade/`, `gamebuilder/`, `rules/`, game worlds in `apps/metaverse-web/`), Coax core/compiler/stdlib/backend API, `psionic/`, `pay/`, `bitcoin/`, `nostr/`, `proto/`, `assets/` | **~25,700** | **~5,040,000** | **~463 MB** | **Protected — do not break** |

> [!IMPORTANT]
> **Do not run naive `rm -rf` commands.** A full transitive `#load` and cross-reference scan found **four non-obvious coupling traps** that will immediately break the Game Engine, iOS, CLI, or `pre-push` if deleted out of order:
> 1. **`components/` has 51 `.coax` files transitively loaded by the Game Engine** (`metaverse-engine/`, `metaverse/`, `gamebuilder/`, plus 6 engine overlay panes) and **8 pure non-UI utilities** loaded by `coax/lib/`, `coax/web/api/`, `psionic/lib/book-search/`, `nostr/relay/`, and `coder/tui/`. Relocate those ~59 files first, then delete all 1,018 files in `components/`.
> 2. **`apps/shared/` still holds 6 Swift files compiled by `apps/openagents-ios/project.yml`**, `apps/shared/aethyrforge/` (18 files used by the Game Engine), and `apps/shared/dictation*.coax` (used by `apps/openagents-cli/` and `coder/tui/`). Move those first, then delete `apps/shared/`.
> 3. **CI, `pre-push`, `proto/registry.json`, `counts.sh`, `web/scripts/check-native-bridges.mjs`, and `openagents/book/`** hardcode paths to `apps/openagents-desktop/`, `components/`, `apps/shared/`, `coax/native/`, and legacy `apps/openagents-web/` pages.
> 4. **Local macOS `com.openagents.desktop-update` LaunchAgent** invokes `apps/openagents-desktop/install.sh` every 15 minutes and overwrites `/Applications/OpenAgents.app`. It must be booted out before removing `apps/openagents-desktop/`.

---

## 1. Target Architecture Boundary

```mermaid
flowchart LR
  subgraph EffectUI["Product Surfaces (100% Effect UI — Zero Coax UI)"]
    Web["web/\neffect/ui Design System\nBareApp + Control Plane + Confect/Convex"]
    Desk["apps/desktop/\nElectron + @opencode/sdk/effect\n+ Psionic local inference sidecar"]
    IOS["apps/openagents-ios/\nThin SwiftUI + WKWebView (WebUI)\nZero Coax GPU / Zero Metal UI"]
    And["apps/openagents-android/\nThin Kotlin + WebView (WebUI)\nAlready 100% Effect UI"]
    Desk --> Web
    IOS --> Web
    And --> Web
  end

  subgraph GameEngine["Game Engine (Coax Frontend ALLOWED Here)"]
    ME["metaverse-engine/\nEngine Core, Render, Physics, Editor\n+ Relocated ui/ & aethyrforge/"]
    MV["metaverse/\nRealms, Splice-Bots, Voice"]
    EV["everglade/ + rules/\nEverglade II MMORPG + SRD 5.2.1"]
    GB["gamebuilder/\n3D Creation Core, CLI, Web"]
    MW["apps/metaverse-web/\n(Stripped from apps/openagents-web/)\nWebGPU Realms + Engine Panes Only"]
    MV --> ME
    EV --> ME
    GB --> ME
    MW --> ME
    MW --> MV
    MW --> EV
  end

  subgraph CoaxCore["Coax Core, ML & Protocols (Headless / Backend)"]
    Coax["coax/\nCompiler, Stdlib (+ relocated text/md/json),\nRemote Pipeline, Backend API"]
    Ps["psionic/\nMetal/CUDA/TPU ML Inference\n(Ergo, Inkling)"]
    Proto["pay/ + bitcoin/ + nostr/ + proto/\n#authority Policies & Schemas"]
    Desk -. "Local ML Sidecar" .-> Ps
  end
```

---

## 2. Tier 1 — Definite Deletions (Frontend Coax & Legacy App Cleanup)

Every count below was measured directly on `origin/main` (`5796fff6a5`).

### 2.1 `apps/openagents-desktop/` — DELETE ENTIRELY

- **Footprint:** **272 files** (119 `.coax`), **137,502 LOC** (60,033 Coax LOC), **7.02 MB**.
- **Why delete:** Completely superseded by `apps/desktop/` (Electron + `effect/ui` `BareApp` + `@opencode/sdk/effect` + staged Psionic sidecars). Keeping both `apps/openagents-desktop/` and `apps/desktop/` is the single biggest source of agent confusion in the repo right now (even `AGENTS.md` and `.agents/rules/desktop-app.md` still tell agents to build/install `apps/openagents-desktop/`).
- **Verified external Coax `#load` importers (only 3, all deprecated):**
  - `apps/shared/home/app.coax` → `apps/openagents-desktop/home/app.coax` (deleting in Wave 3)
  - `apps/shared/tester/cli.coax` → `apps/openagents-desktop/tests/tester/catalog.coax` (deleting in Wave 3)
  - `evals/openagents-desktop/tier1/replay_test.coax` → `apps/openagents-desktop/page.coax` (deleting with this wave)
- **Coupled artifacts to retire in the same wave:**
  - `evals/openagents-desktop/` (**316 files, 14,633 LOC, 4.13 MB**) — tests legacy `apps/openagents-desktop/page.coax` and old `oa-worker` replay loop.
  - `apps/oa-browser-helper/` (**3 files, 172 LOC**) — literally `#include "../openagents-desktop/br_host.h"` for the old Coax desktop Chromium OSR browser pane (`#14109`). Electron (`apps/desktop/`) already embeds Chromium.
  - `~/Library/LaunchAgents/com.openagents.desktop-update.plist` on developer Macs — runs `apps/openagents-desktop/install.sh --check` every 15 minutes and clobbers `/Applications/OpenAgents.app`. Must be unloaded (`launchctl bootout`) and removed (record in `NEEDS_OWNER.md`).
  - Stale references in `coax/remote/check.sh` (`desktop-linux`, `windows-build`, `coder` desktop evals, `page-slots.sh`), `coax/remote/after.sh`, `coax/remote/test-after.sh`, `coax/web/suites.coax`, `coax/web/components-check.coax`, `coax/web/layer-check.coax`, `coax/web/prepush.coax`, `contexts.txt`, `proto/registry.json` (11 entries + 1 for `oa-browser-helper`), `web/scripts/check-native-bridges.mjs`, `.agents/rules/desktop-app.md`, `.agents/skills/desktop-ship-verify/SKILL.md`, `AGENTS.md`, and `docs/REPO-MAP.md`.

### 2.2 `apps/openagents-macos/` — DELETE ENTIRELY

- **Footprint:** **21 files** (1 `.coax`), **4,090 LOC** (503 Coax LOC), **0.19 MB**.
- **Why delete:** Already marked deprecated in `AGENTS.md` and `docs/REPO-MAP.md` (standalone SwiftUI `MenuBarExtra` / Tailscale host prototype installing `/Applications/OpenAgentsMac.app`).
- **Verified external importers:** **Zero** Coax `#load` importers. Only referenced in `coax/web/layer-check.coax`, `proto/registry.json` (4 entries), `apps/shared/antigravity/Swift/AntigravityAuthController.swift` (also being deleted), `AGENTS.md`, and `README.md`.

### 2.3 Legacy WKWebView Desktop Bridge Inside `web/` & `apps/desktop/core.coax` — DELETE

While `apps/desktop/` (Electron) and `web/` are **KEEP**, both contain dead remnants from the transitional pre-Electron WKWebView phase:

| Path | Lines | Why dead |
| --- | ---: | --- |
| `apps/desktop/core.coax` | 89 | Leftover from the short-lived "Bare Coax + WKWebView" prototype before switching `apps/desktop/` to Electron. **Zero** build/code callers in `apps/desktop/` (only `web/src/tests/BareApp.test.ts` uses `"apps/desktop/core.coax"` as a synthetic file-viewer path string, and comments in `web/src/shared/app-update.ts` mention it; note `apps/desktop/publish-dev-release.sh` reads `OA_DEV_RELEASE_SCHEMA` from `coax/lib/agent/desktop/app-update.coax`, not `core.coax`). |
| `web/desktop.html` | 18 | HTML entrypoint for old `apps/openagents-desktop` WKWebView (`build:desktop`). Electron `apps/desktop/` uses `apps/desktop/src/renderer/index.html` → `BareApp.ts`. |
| `web/vite.desktop.config.ts` | 64 | Vite build config for old `apps/openagents-desktop` WKWebView bundle. |
| `web/scripts/build-desktop.mjs` | 59 | Emits `web/dist/desktop/manifest.json` solely for `apps/openagents-desktop/build.sh`. |
| `web/src/client/entry.desktop.ts` | 154 | Mounts `App.ts` over Swift `DesktopBridge.ts` (`oaDesktop` WKWebView message handler). |
| `web/src/client/services/DesktopBridge.ts` | 883 | Swift `WKScriptMessageHandler` (`__OA_DESKTOP_INIT__`, `oaDesktop`) bridge for `apps/openagents-desktop`. |
| `web/src/client/services/DesktopLayers.ts` | 1,628 | Effect client layers bound to legacy `DesktopBridge.ts`. |
| `web/src/shared/desktop-bridge.ts` | 558 | Schema types for legacy Swift `DesktopBridgeHost.swift` RPCs. |
| `web/src/tests/DesktopParity.play.test.ts` | 3,746 | Tests legacy `DesktopBridge.ts` + `DesktopLayers.ts` parity against `apps/openagents-desktop`. |
| `web/scripts/check-native-bridges.mjs` (desktop half) | ~55 | Reads `apps/openagents-desktop/{DesktopBridgeHost,DesktopWebWindow}.swift`. Strip the desktop WKWebView check (keep the `apps/openagents-ios` mobile bridge check; optionally add an Electron preload IPC check against `apps/desktop/src/preload/index.ts`). |
| **Subtotal** | **~7,254** | Also remove `build:desktop` from `web/package.json` `verify`, and update desktop bridge test cases in `PlatformCapabilities.test.ts`, `SessionControlBus.test.ts`, and `VoiceDuplexUi.test.ts`. |

### 2.4 `apps/openagents-ios/` — STRIP ALL LEGACY COAX/METAL GPU UI & SPARK WALLET

`apps/openagents-ios/` is **KEEP** as our iOS client — **but** right now it ships TWO complete UI stacks side by side:
1. The active **`effect/ui` static SPA** (`WebUI/`, built via `pnpm --dir web build:mobile` → `MobileWebViewController.swift` + `MobileBridgeHost.swift` + `MobileCloudSessionBridge.swift` + `ConvexSyncClient.swift`), which is already the default in `RootView.swift`.
2. A huge **legacy Coax/Metal GPU fallback** behind `OA_IOS_LEGACY_GPU_UI=1` (`OALegacyGpuUI`) PLUS an unmounted **Spark Bitcoin/Lightning Wallet** (which violates the v1.0 USD-credits-only rule anyway).

Look at `apps/openagents-android/` for the clean target state: **25 files, 4,527 LOC, 0 `.coax` files, 0 `.metal` shaders, 0 SVGs/fonts copied from `components/`**.

Exact legacy files to **delete from `apps/openagents-ios/`**:

| File(s) in `apps/openagents-ios/` | Lines | Proof of Legacy / Unmounted Status |
| --- | ---: | --- |
| `gpu-page.coax` | ~3,000 (134 KB) | Legacy Coax GPU chat/sidebar/dashboard page; only reachable via `OA_IOS_LEGACY_GPU_UI=1`. |
| `gpu-host.c`, `gpu-host.h`, `gpu-carrier.c`, `ComponentsHost.m` | ~900 | C/ObjC Metal UIKit host & glyph/SVG atlas carrier for `gpu-page.coax`. |
| `Sources/GpuRootViewController.swift` | 1,207 | Only caller of `oa_ios_*` and `KitAccess`; mounted solely when `MobileUIHostMode.useLegacyGpuUI == true`. |
| `Sources/AccountView.swift`, `LoginGateView.swift`, `EnvironmentsView.swift`, `UsageDashboardView.swift` | 1,584 | Native SwiftUI login gate & modal sheets **only** mounted inside the `if MobileUIHostMode.useLegacyGpuUI` branch of `RootView.swift` (`MobileWebRootView` renders unified WorkOS login & settings inside `effect/ui`). |
| `Sources/WalletView.swift`, `Sources/MobileWalletController.swift` | 661 | Spark Bitcoin/Lightning wallet UI & controller — **not mounted anywhere in `RootView.swift`** (only callers of `SparkWallet` and `nip06_*` from `wallet-core.h`). |
| `generate.sh` Metal + `components/` + Spark staging | ~40 | Stop compiling `components/backend/gpu-shader.coax` → `components.metal`, stop copying 818 SVGs + Geist fonts from `components/`, stop staging `SparkSDK` & `bip39-english.txt`. |
| `project.yml` legacy entries | — | Remove `KitEditor.swift`, `KitAccess.swift`, `SparkWallet.swift`, `BIP39.swift`, `BreezKey.swift`, `WalletKeychain.swift`, `SparkSDK` package, `Generated/Components`, `bip39-english.txt`, `gpu-carrier.c`, `ComponentsHost.m`. |
| `check.sh` legacy assertions | — | Remove checks requiring `Components/components.metal`, `Components/fonts/Geist.ttf`, and `bip39-english.txt`; instead assert **zero** `components.metal` / `oa_ios_` symbols! |

**Important follow-up check inside `apps/openagents-ios/`:**
- `ios-app.coax` (`Generated/gallery.c`) + `cloud-chat-bridge.{c,h}` currently export 15 non-UI `oa_cc_*` functions (`submit_write`, `stop_write`, `event_write`, `sync_write`, `tool_event_write`, `classify_prompt`, `fa_*`, `vd_*`) called by `CloudCore.swift` and `MobileCloudChat.swift`.
- Once `gpu-page.coax` and `components/raster/host-tables.coax` are removed from `ios-app.coax`, `apps/openagents-ios/` immediately has **zero dependency on `components/`**.
- **Bonus simplification:** Audit whether `MobileWebRootView` (`MobileCloudSessionBridge.swift` + `ConvexSyncClient.swift`) even needs `MobileCloudChat.swift` (2,736 LOC) and `ios-app.coax` at all (note `apps/openagents-android/` runs the exact same `web/dist/mobile` SPA with pure Kotlin + `MobileCloudSessionBridge.kt` and **zero Coax**). Eliminating `MobileCloudChat.swift` + `ios-app.coax` + `cloud-chat-bridge.{c,h}` would cut another ~4,000 LOC and remove the Coax compiler dependency from iOS builds completely.

### 2.5 `components/` (Coax Component Library) — RELOCATE ~59 ENGINE/CORE FILES, THEN DELETE ENTIRE DIRECTORY

- **Footprint:** **1,018 files** (161 `.coax`, **818 SVGs**, **14 Geist fonts**, ~25 docs/README/NOTICE), **49,316 LOC** (45,078 Coax LOC), **4.84 MB**.
- **Why delete:** The entire product component library now lives in `web/src/ui/` (`effect/ui` + Tailwind v4). Keeping a top-level `components/` directory with `AGENTS.md` saying *"Never write a second Markdown parser, line wrapper, or edit buffer outside `components/`"* and `coax/web/components-check.coax` enforcing its layer rules is actively harmful and obsolete.
- **Exact Transitive `#load` Closure Analysis (computed across all 8,913 `.coax` files):**
  - **108 of 161 `.coax` files + all 818 SVGs + 14 fonts are 100% dead** once Waves 1–4 remove legacy desktop/iOS/web/shared Coax UI:
    - `components/app/` (**46 files, 8,852 LOC** — activity, cargo, conversation, diff, followups, gallery, mention, nav, overlay, palette, pane, reader, settings, sidebar, task, toast, etc.) → **100% DEAD**
    - `components/chat/` (**14 files, 5,265 LOC** — attachments, chat-lines, chrome, composer, editor, picker, tools, etc.) → **100% DEAD**
    - `components/gallery/` (**18 files, 3,481 LOC**) → **100% DEAD**
    - `components/ui/` (**7 files, 3,971 LOC** — Coax UI Core router/runtime/virtual_list/stream_markdown/test_harness) → **100% DEAD**
    - `components/icons/` (**818 SVG files, 1.0 MB**) → **100% DEAD**
    - `components/fonts/` (**14 font files, 0.9 MB**) → **100% DEAD**
    - `components/native/` (**3 files, 132 LOC**) → **100% DEAD**
    - `components/backend/{gpu-shader,html}.coax` → **100% DEAD**
    - `components/skin/{all,arcade,conversation,everglade,institute-noir,native-chat,noir,noir-phone,terminal-pixels,zeron}.coax` → **100% DEAD** (note: severing `zeron.coax` from `skin/metaverse.coax` and `raster/host-tables.coax` also removes the last retired third-party skin file in the repo)
    - `components/kit/{apps-sdk,chip,composer,foreman_hud,markdown,stage,work}.coax`, `components/core/scroll.coax`, `components/layout/workspace.coax` → **100% DEAD**
  - **Only 51 `.coax` files are transitively reachable from the Game Engine** (`metaverse-engine/`, `metaverse/`, `gamebuilder/`, `everglade/`, plus the 6 engine overlay panes `editor-shell`, `scene-pane`, `crew-pane`, `range-pane`, `play-bar`, `view-menu`):
    - **Move into `metaverse-engine/ui/`** (or split gamebuilder-only files into `gamebuilder/ui/`):
      - Arwes & HUD core: `core/arwes/{box,frames,fx,motion}.coax`, `core/{affine,color,elements,hud,icons,keyed,number,rune,slider,spring,tree}.coax`
      - Engine layout & paint: `layout/{font,measure,round,text,wrap}.coax`, `paint/{list,sheet,surface}.coax`
      - Engine DOM & raster backend: `backend/dom.coax`, `backend/gpu.coax` *(only pulled by `raster/host-tables.coax` via `gamebuilder/core/panel.coax` — check if `panel.coax` still needs GPU raster tables or can drop it!)*, `raster/{atlas,host-tables,svg}.coax`
      - Engine kit & skin: `kit/{animated,controls,dock,form,frame,frames,hotbar,listing,plot,plot-checks,scene,settings}.coax`, `skin/{hotbar,hud,metaverse,mono,skin}.coax` (trim out the `zeron.coax` load from `skin/metaverse.coax` and `raster/host-tables.coax`)
  - **Only 8 pure non-UI `.coax` utilities are needed by non-game core/CLI/backend roots:**
    - `components/core/text.coax` (loaded by `coax/lib/microcoder`, `coax/lib/nostr/block-ingest`, `coax/web/api/account-chat-*`, `nostr/relay`) → **move to `coax/lib/text/text.coax`**
    - `components/core/space.coax` (loaded by `coax/lib/nostr/block-ingest`, `nostr/relay`) → **move to `coax/lib/text/space.coax`**
    - `components/core/markdown.coax` + `markdown-tree.coax` (loaded by `coax/lib/rlm`, `coax/lib/tui`, `coax/web/changelog-page`, `psionic/lib/book-search`) → **move to `coax/lib/markdown/`**
    - `components/core/edit.coax` (loaded by `coax/lib/tui`, `gamebuilder/core/agent-timeline`) → **move to `coax/lib/text/edit.coax`**
    - `components/adapters/json-fields.coax` (loaded by `coax/lib/project/draft.coax`) → **move to `coax/lib/json/`**
    - `components/backend/terminal.coax` + `components/skin/terminal.coax` + `components/layout/text.coax` (loaded by `coax/lib/tui/tui.coax`, `coax/lib/media/media.coax`, `coder/tui/router.coax`) → **move to `coax/lib/tui/`** (and `coax/lib/text/`)
- **Retire governance tooling tied to `components/`:**
  - Delete `coax/web/components-check.coax` (397 LOC), `coax/web/ui-core-check.coax`, `coax/web/ui-kit-check.coax`, `coax/web/ui-ssr-harness-check.coax`.
  - Remove `components-to-move` from `coax/remote/counts.sh`, `coax/remote/test-after.sh`, `coax/remote/check.sh`, `coax/web/prepush.coax`, `contexts.txt` (including `zeron-kit` context), and `AGENTS.md`.

### 2.6 `apps/shared/` — RELOCATE 3 SMALL CLUSTERS, THEN DELETE ENTIRE DIRECTORY

- **Footprint:** **322 files** (161 `.coax`), **59,151 LOC** (28,852 Coax LOC), **3.54 MB**.
- **Breakdown & Exact Fate:**

| Subdirectory / Files | Files | LOC | Fate |
| --- | ---: | ---: | --- |
| `apps/shared/app/` | 111 | 14,931 | **DELETE** — shared Coax UI core/views/history/login/settings/cases for old desktop+iOS+web (`openagents/examples/` also loads it — see Tier 2 §4.3). |
| `apps/shared/antigravity/` | 17 | 12,612 | **DELETE** (after moving/inlining `Swift/Theme.swift` into `apps/openagents-ios/Sources/`). Tailscale LAN bridge only used by deleted `apps/openagents-macos/` and `openagents/daemon/tests/host-tailnet-e2e.coax`. |
| `apps/shared/host/` | 76 | 9,489 | **EXTRACT 2 Swift files (`apple/AppAuth.swift`, `apple/DeviceKey.swift`) into `apps/openagents-ios/Sources/Platform/`, DELETE THE REST** (Linux/Windows/Apple Coax GPU hosts, CoreText atlas `ct-atlas.m`, `ui-host.m`, `focus-ring.h`, `a11y-check.sh`, and Apple `SparkWallet.swift`/`BIP39.swift`/`BreezKey.swift`/`WalletKeychain.swift`/`spark-sdk.sh`). |
| `apps/shared/native/` | 36 | 5,390 | **EXTRACT 3 Swift files (`AppAccount.swift`, `AppHTTP.swift`, `KitPasskey.swift`) into `apps/openagents-ios/Sources/Platform/`, DELETE THE REST** (including `KitEditor.swift`, `KitAccess.swift`, macOS/iOS GPU host bridges). |
| `apps/shared/tester/` | 6 | 4,496 | **DELETE** — Coax UI test runner for deleted desktop/iOS/web Coax catalogs. |
| `apps/shared/aethyrforge/` | 18 | 2,966 | **RELOCATE → `metaverse-engine/editor/aethyrforge/`** — Game Engine realm-authoring context (`contexts.txt` already puts it in `realm-authoring` alongside `metaverse-engine/editor/`). |
| `apps/shared/login/`, `chat/`, `composer/`, `home/`, `auth/` | 13 | 2,646 | **DELETE** — dead Coax UI login/chat/composer/home screens. |
| `apps/shared/dictation*.coax` | ~8 | ~2,000 | **RELOCATE → `coax/lib/dictation/`** (loaded by `apps/openagents-cli/build.sh` + `dictate.coax` and `coder/tui/dictation.coax`). |
| Root `apps/shared/*.coax` (`openagents-app.coax`, `chat-task-app.coax`, `nostr-*-view.coax`, `nostr-messenger.coax`, `browser-relay.coax`, `site-places.coax`, `microduck-*.coax`) | ~37 | ~4,600 | **DELETE** (move `microduck-files.coax` / `microduck-lab.coax` into `apps/metaverse-web/` or `metaverse/microduck/` if keeping the Microduck 3D viewer). |

### 2.7 `apps/openagents-web/` — DELETE NON-GAME COAX WEB PAGES & RE-HOME GAME ENGINE WORLDS

`apps/openagents-web/` (**2,565 files, 331,829 LOC, 65.88 MB**) is a **50/50 hybrid** of two completely different things:
1. **Legacy Non-Game Coax Web Frontends** (~441 files, **~90,827 LOC**, 14.62 MB) — old Coax-to-Wasm DOM & GPUI pages for OpenAgents Chat, Login, Settings, Account, Wallet, Pylon, Projects, Admin, Referrals, Components Gallery, Nostr Chat, Feed, Messages, Milestone, Status, and Old Homepage (`newland`/`splash`). **ALL superseded by `web/` (`effect/ui`) and `openagents.com`.**
2. **Game Engine / Metaverse / Everglade WebGPU Realms & Engine Panes** (~2,124 files, **~241,002 LOC**, 51.25 MB) — **KEEP**, because frontend Coax IS still used for the game engine!

#### A. Delete from `apps/openagents-web/` (~30 Wasm modules + subdirs + faces + shaders)

- **Chat & Coax Component Gallery:** `chat.coax`, `chat-web.coax`, `chat/`, `chat-gpu/`, `components.coax`, `components/`, `components-gpu/`, `kit.coax`, `ui*.coax`, `textkeys.coax`, `site-side.coax`
- **Auth, Account & Settings:** `login.coax`, `login-web.coax`, `login/`, `settings-web.coax`, `settings/`, `security.coax`, `life.coax`, `devices.coax`, `lightning.coax`, `wallet.coax`, `agents.coax`, `machine-web.coax`, `access.coax`
- **Projects, Pylon, Admin & Growth:** `project.coax`, `project-*.coax`, `projects.coax`, `projects/`, `private.coax`, `project-files-web.coax`, `admin.coax`, `admin/`, `og.coax`, `og/`, `pylon.coax`, `pylon-policy.coax`, `pylon-view.coax`, `pylon/`, `connect-pylon*.coax`, `connect-pylon.wgsl`, `status.coax`, `status/`, `referrals/`, `r/`, `invite/`, `download/`, `onboarding/`, `well-known/`
- **Social / Nostr / Milestone Demos:** `feed.coax`, `feed/`, `messages.coax`, `messages/`, `nostr-chat.coax`, `nostr-chat/`, `milestone.coax`, `milestone/`, `worlds-web.coax`, `carriers/`, `tests/`, `fonts/`
- **Legacy Homepage:** `index.html`, `index.md`, `404.html`, `splash.coax`, `gpu/splash.coax`, `home-capacity.coax`, `new-land/`, `newlander/`, and non-Grid homepage pieces of `newland*.coax` *(keep `/worlds/the-grid` walk only if wanted as a standalone realm; note `bitcoin/explorer/` currently loads `apps/openagents-web/splash.coax` and `gpu/nip.coax` — relocate those two small shader/palette helpers into `bitcoin/` before deleting!)*.
- **CLI decoupling prerequisite:** `apps/openagents-cli/` loads 4 files from `apps/openagents-web/` (`project-fold.coax`, `project-links.coax`, `project-names.coax`, `realm/realm-tools.coax`), and `coax/tests/nostr/project_*_adapter.coax` + `nostr/examples/projects.coax` load `project-fold.coax` / `project.coax`. Move those pure data/fold files to `coax/web/project/` (or `apps/openagents-cli/`) before deleting the web pages.
- **Note on Books / Changelog / NIP / 3D Labs in `apps/openagents-web/`:** `books-build.coax`, `books-emit.coax`, `books-mermaid.coax`, `changelog*.coax`, `nip01.coax`, `nip-guide.coax`, `nip/`, `labs/bitcoin-lab*`, `nostr-lab*`, `labs/coax-lab-walk*`, `demos/docs-starter/`, `docs/`, `cli/` are flagged in **Tier 2 (§4.4)** for explicit owner sign-off (delete vs migrate static SSR books to `web/` vs keep 3D labs with game engine).

#### B. Keep & Re-Home as `apps/metaverse-web/` (Game Engine Only)

Keep these ~55 game-engine Wasm targets, `realms/` asset/realm definitions, `gpu/` engine WGSL sources, and `build.sh` steps:
- **Core Game Worlds & Realms:** `everglade2`, `verse`, `realm` (Haunted House), `garden`, `fairy` (Fairy Forest), `villa` (Hecate's Cemetery), `memorial`, `slab`, `valleycanyon`, `valleyworld`, `importworld`, `droprealm`, `builder`, `myrealm`, `icecream`, `deadgears`, `stair` (Hold the Stair), `painted`, `watchtower`, `oneshot`, `belt` (Belt 2200), `orbitleague`, `characters`, `crew`, `splice-bots`, `splice-jam`, `microduck`, `microduck-bay`, `fixture`, `gridcrowd`, `speedrunhud`, plus engine GPU/render labs (`animationlab`, `audiolab`, `animelab`, `waterlab`, `valleylab`, `portallab`, `cullstream`, `metahumanlab`, `splatlab`, `state-lab`).
- **Engine Host Wasm Modules:** `everglade-room`, `character-host`, `script-host`, `frame-plan`, `latency-client`, `voice`, `host-audio`, `host-audio-timeline`, `host-layers`, `host-media`, `host-packs`, `host-services`, `host-sockets`.
- **Engine Canvas Overlay Panes (6):** `editor-shell`, `scene-pane`, `crew-pane`, `range-pane`, `play-bar`, `view-menu`.
- **Recommended rename:** Rename the surviving directory from `apps/openagents-web/` → **`apps/metaverse-web/`** (updating `coax/remote/pages.sh`, `coax/web/wgsl-module.coax`, `contexts.txt`, and `metaverse-engine/` test imports) so no human or agent ever confuses the Metaverse/Everglade WebGPU host with `web/` (`openagents.com`).

### 2.8 `coax/native/` — RELOCATE BACKEND WIRE CODECS, THEN DELETE DIRECTORY

- **Footprint:** **102 files** (87 `.coax`), **4,421 LOC**, **0.41 MB**.
- **What it actually is:** The old "Coax Native App" harness, GPU composition checks (`gpu-composition.coax`, `gpu-editor-check.coax`, `text-host.coax`, `workspace.coax`, `stock-style.coax`, `starter/`, `linux-build.coax`, `app-core-check.coax`, `app-input-check.coax`, `chat-task-*`), plus Nostr/account/messaging wire codecs (`account-wire.coax`, `nostr-*-wire.coax`, `messaging-*-policy.coax`) originally built for native Coax apps.
- **Verified external importers:** ONLY `apps/openagents-desktop/`, `apps/openagents-web/`, `apps/shared/`, and 7 files in `coax/web/` (mostly `coax/web/api/` checks/codecs).
- **Action:** Move the ~10 non-UI account/Nostr wire codecs still imported by `coax/web/api/` into `coax/web/api/` (or `coax/lib/nostr/`), prune the 121 `coax/native/` rows in `proto/registry.json`, delete `coax/native/`, and remove `stock-style` from `coax/remote/check.sh` and `coax/native/` from `coax/web/suites.coax` & `contexts.txt`.

### 2.9 `coax/web/` Frontend UI Hosts & Checks — SURGICAL TRIM

`coax/web/` (**331 top-level files + 13 subdirs**) is mostly **KEEP** (compiler toolchain `tool.sh`, `prepush.coax`, `wasm.sh`, `wgsl-module.coax`, `layer-check.coax`, `wire-check.coax`, `tools-check.coax`, `suites.coax`, game-engine WebGPU host `host.js`, `room/`, `voice/`, `realms.ts`, and backend `coax/web/api/`).

Delete ONLY the non-game frontend UI pieces (~2,500 LOC):

| File(s) in `coax/web/` | Lines | Action & Justification |
| --- | ---: | --- |
| `gpui.js` | 198 | **DELETE.** Zero active game-engine runtime callers (only used by deleted `apps/openagents-web/{chat,agents,components}`). Remove the `gpui.js` branch from `coax/web/host.js`. |
| `dom-hydrate.js`, `dom-hydrate.test.js` | 293 | **DELETE.** Only used by deleted `apps/openagents-web/chat/chat-cloud.coax` and `demos/docs-starter/`. |
| `dom-stream.js`, `dom-stream.test.js` | 646 | **DELETE.** Only used by deleted `apps/openagents-web/chat/chat-cloud.coax`. |
| `components-check.coax`, `ui-core-check.coax`, `ui-kit-check.coax`, `ui-ssr-harness-check.coax` | 429 | **DELETE.** Enforcers/tests for deleted `components/` and `components/ui/`. |
| `connect-pylon-page.ts`, `dev-login-check.ts`, `nostr-consumers-browser.coax` | 596 | **DELETE.** Tests/generators for deleted Coax web pages (`/connect-pylon`, `/login`, `/feed`, `/messages`). |
| `coax/web/api/api.c` (line 495) & `coax/web/api/private.c` (line 118) + `test_private.py` | ~20 | **REMOVE** the legacy `dom-host.js` HTML embeds serving `chat-web` and `project-files-web`. |
| `coax/web/dom-host.js` (598 LOC) & `coax/web/dom-wire.js` (92 LOC) | 690 | **KEEP (narrowed to Game Engine).** Still required by `metaverse-engine/editor/shell.coax` (`?edit`), `gamebuilder/web/{app.js,hud-glue.js,site-face.c}`, and the 6 engine canvas panes (`editor-shell`, `scene-pane`, `crew-pane`, `range-pane`, `play-bar`, `view-menu`). Strip dead `dom-hydrate`/`dom-stream` imports from `dom-host.js`. |

---

## 3. Infrastructure, CI, Hooks & Docs That MUST Update in Lockstep

Deleting Tier 1 without updating these 9 enforcement points will immediately turn `pre-push` and `main-green` red:

| # | Gate / File | Exact Coupling Found | Required Update |
| --- | --- | --- | --- |
| 1 | **`coax/remote/check.sh` & `coax/remote/after.sh` & `coax/remote/test-after.sh`** | Runs `desktop-linux`, `windows-build`, `desktop-core`, `components-check`, `stock-style`, `apps/openagents-desktop` unit checks, `evals/openagents-desktop/tier1/replay_test.coax`, and `page-slots.sh`! | Remove deleted modes (`desktop-linux`, `windows-build`, `components-check`, `stock-style`, legacy desktop evals) from `reports`, `coder`, and `after.sh` job matrices. Add/wire `pnpm --dir web verify` + `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test` if desired. |
| 2 | **`coax/remote/counts.sh`** | Tracks `components-to-move` by parsing `coax/web/components-check.coax`; tracks `layer-*` (`metaverse-engine/layer-allowlist.txt`), `tools-port` (`coax/tools-port.txt`), `wire-allowlist`. | Remove `components-to-move` metric from `CN_FILES`/`CN_NAMES`; prune deleted files from `metaverse-engine/layer-allowlist.txt` (2 lines) and `coax/tools-port.txt` (5 lines). (Counts only fall, so no `Rebaseline:` trailer needed!) |
| 3 | **`coax/web/prepush.coax`** | Runs `books-check` (validating `openagents/book/`), `wgsl-module --site --check` (`connect-pylon.wgsl`, `newland.wgsl`), `changelog-page --check`, `wire-check`, `layer-check`, `tools-check`, and `suites`. | Remove deleted shader/page triggers (`connect-pylon.wgsl`, `newland.wgsl`, `apps/openagents-desktop/` tests) and update `wgsl-module.coax --site` list. |
| 4 | **`coax/web/suites.coax`** | Lists `"apps/openagents-desktop/"` and `"coax/native/"` in `su_in()` root arrays and inline `#test` assertions (lines 334–343, 389, 550). | Remove `apps/openagents-desktop/` and `coax/native/` from root arrays and update `#test` blocks. |
| 5 | **`contexts.txt` & `coax/web/layer-check.coax`** | Owns `apps/openagents-desktop/`, `apps/openagents-macos/`, `components/chat/`, `zeron-kit`, `apps/shared/tester/`, `apps/shared/aethyrforge/`, `coax/native/`, `apps/openagents-web/chat.coax`. | Update folder prefixes to match relocated paths (`metaverse-engine/editor/aethyrforge/`, `metaverse-engine/ui/`, `coax/lib/{text,markdown,dictation}/`, `apps/metaverse-web/`) and drop deleted contexts (`zeron-kit`, `tester`). |
| 6 | **`proto/registry.json` & `coax/web/wire-check.coax`** | **~270+ entries** point to files being deleted (`coax/native`: 121, `apps/shared`: 78, `apps/openagents-web`: 48 [~35 legacy], `apps/openagents-desktop`: 11, `apps/openagents-ios`: 10, `components/`: 8, `apps/openagents-macos`: 4, `apps/oa-browser-helper`: 1). | Prune deleted entries from `proto/registry.json` and update relocated file paths in lockstep with each wave so `coax/web/tool.sh wire-check` stays green. |
| 7 | **`web/scripts/check-native-bridges.mjs` & `web/package.json`** | `pnpm --dir web verify` runs `check:native-bridges` (hardcoding `apps/openagents-desktop/DesktopBridgeHost.swift`) and `pnpm build:desktop`. | Remove the legacy `apps/openagents-desktop` check and `build:desktop` script; keep `apps/openagents-ios` mobile bridge parity check; add Electron IPC contract check for `apps/desktop`. |
| 8 | **`openagents/book/` (`scripts/check-books.sh`)** | `CONTRACT.md` enforces that every `source` / `adopted_by` path in `chapters.json`, `examples.json`, and `provenance.json` exists on disk — and cites `apps/openagents-desktop/`, `apps/shared/app/`, `apps/openagents-web/chat-web.coax`, and `components/`! | **Must resolve before Waves 1 & 3** (see Tier 2 §4.3): either retire/archive `openagents/book/` from `scripts/check-books.sh` or update chapters 1–11 & 75–78 to match Electron + `effect/ui`. |
| 9 | **`AGENTS.md`, `docs/REPO-MAP.md`, `apps/INVARIANTS.md`, `.agents/rules/desktop-app.md`, `.agents/skills/desktop-ship-verify/SKILL.md`** | All 5 files still present `apps/openagents-desktop/` (`--minimal`, `install.sh`, `com.openagents.desktop-update`, `v1-bundle-check`) and `components/` (`components-check`) as canonical! | Rewrite to reflect `apps/desktop/` (Electron + `effect/ui` + `@opencode/sdk/effect`), slim `apps/openagents-ios/`, `apps/openagents-android/`, `web/`, and Game-Engine-only frontend Coax. Note: keep `AGENTS.md` shrink <80% (or use `Allow-Truncate:`). |

---

## 4. Tier 2 — Owner Decision Matrix (Adjacent Legacy / Parallel Systems)

These areas are **adjacent** to the Coax frontend deletion pass (backend Coax agent runtimes, books, CLI/TUI, experimental apps, or `web/` internal duplication). Do **not** delete without an explicit owner call on each row:

| # | Area | Footprint | Current State & Active Coupling | Options & Recommendation |
| --- | --- | --- | --- | --- |
| **4.1** | **`openagents/runtime/`**, **`openagents/daemon/`**, **`openagents/workers/`**, **`openagents/core/`** | **95 files** (83 `.coax`), **63,163 LOC** | `apps/desktop/` replaced `oa-worker` with `@opencode/sdk/effect`. **HOWEVER**, `web/Dockerfile.sandbox`, `web/src/sandbox/bridge-server.ts`, `web/src/opencode/oaHarnessCore.ts`, and `web/evals/` still reference `oa-worker` / `gitguard` / `openagents/runtime`! Meanwhile `host-tailnet`, `host-phone`, `host-desktop`, `host-agy`, `agyworker`, `claudeworker`, and `workers/legacy/` are dead legacy Desktop/Tailscale code. | **Recommended:** (a) Immediately delete dead desktop/tailnet daemon/worker files (`host-tailnet`, `host-phone`, `host-desktop`, `host-agy`, `host-antigravity-ext`, `agyworker`, `claudeworker`, `workers/legacy/`); (b) decide whether Cloud Sandbox (`web/Dockerfile.sandbox`) moves fully to `@opencode/sdk/effect` so `openagents/{runtime,daemon,workers}` can be retired too. |
| **4.2** | **`coax/lib/agent/desktop/`** | **40 files** (39 `.coax`), **14,329 LOC** | ~30 files are strictly legacy `apps/openagents-desktop` runtime (`browser-policy`, `browser-route`, `spark-helper-rpc`, `local-model`, `smoke`, `flags`, `scheduled`, `update`, etc.). Only `app-update.coax` (`OA_DEV_RELEASE_SCHEMA` read by `apps/desktop/publish-dev-release.sh` & mirrored in `web/src/shared/app-update.ts`), `full-auto.coax` / `voice-duplex.coax` (used by `ios-app.coax`), and a few files used by `openagents/runtime` & `apps/openagents-cli` have external callers. | **Recommended:** Delete the ~25–30 unreferenced desktop-only modules right after Wave 1; move `app-update.coax` (or drop its Coax mirror once TypeScript is canonical) and delete the rest if 4.1 retires `openagents/runtime`. |
| **4.3** | **`openagents/book/` & `openagents/examples/`** | **173 files**, **18,431 LOC** | Documents and verifies the deleted Coax GPU/DOM desktop, mobile, and web UI (`ch001-a-text-input-on-the-gpu.md`, `ch010`, `ch011`, `ch075`–`ch077`), and `openagents/examples/` `#load`s 9 files from `apps/shared/app/`. Will block `scripts/check-books.sh` in Waves 1 & 3. | **Recommended:** Either archive/retire `openagents/book/` + `openagents/examples/` (and remove `openagents` from `scripts/check-books.sh`), OR strip chapters 1–11 & 75–78 to focus strictly on headless agent protocols. |
| **4.4** | **`apps/openagents-web/` SSR Books, Changelog, NIPs & 3D Educational Labs** | ~95 files, ~18k LOC | Static SSR book generator (`books-build.coax`), `/coax/changelog` (`changelog.coax` + `coax/web/changelog-*.coax`), `/nip/01` + `/nip-guide` (`nip01.coax`, `nip-guide.coax`, `coax/web/nip-pages.py`), and 3D WebGPU educational labs (`labs/bitcoin-lab*`, `nostr-lab*`, `labs/coax-lab-walk*`, `demos/docs-starter/`). | **Recommended:** Keep the 3D WebGPU labs inside `apps/metaverse-web/` (they are game-engine worlds); decide whether `/books`, `/coax/changelog`, and `/nip/01` move to `web/` SSR or stay as a tiny static generator script. |
| **4.5** | **`web/packages/effect-3d/`** | **48 files**, **29,727 LOC** | Commit `3e7c131439` removed the 3D Inference HUD viewer from `apps/desktop` and `web`. **Zero** app code imports `@openagentsinc/effect-3d` today (only its own tests and `web/package.json` `verify`). | **Recommended:** Confirm whether `@openagentsinc/effect-3d` is being kept as an open-source Effect WebGPU library or deleted to cut 30k LOC and speed up `pnpm --dir web verify`. |
| **4.6** | **`apps/music-studio/` & `music/`** | **20 files**, **6,689 LOC** | Standalone macOS SwiftUI DAW prototype (`AudioEngine.swift`, `PianoRollView.swift`, `StudioApp.swift`) + Coax DSP (`music/`). Zero external references outside `contexts.txt`. | **Recommended:** Delete `apps/music-studio/` (and `music/` unless used by game-engine audio) if not actively pursued. |
| **4.7** | **`coder/` (`coder/tui/` + book + plugins + golemancy) & `coax/lib/tui/`** | **179 files**, **35,271 LOC** | Coax terminal coding agent (`coder/tui/` — 17,775 LOC) and *Coder: Coding Agents From Scratch* book. Terminal UI, not GUI/web frontend. | **Recommended:** Keep if *Coder* book & Coax CLI TUI are still maintained; otherwise archive `coder/tui/` + `coax/lib/tui/`. |
| **4.8** | **`apps/openagents-cli/`** | **95 files** (86 `.coax`), **30,738 LOC** | Headless Coax CLI (`nostr`, `pylon`, `project`, `chat`, `wallet`, `transcribe`, `labs`). Not a GUI frontend, though `project-page.coax` / `commands.coax` couple to 4 files in `apps/openagents-web/`. | **Recommended:** Keep CLI (decouple the 4 `apps/openagents-web/` loads into `apps/openagents-cli/` or `coax/web/project/`), or decide if CLI is moving to TypeScript/Node alongside `web/`. |
| **4.9** | **`web/src/client/App.ts` vs `BareApp.ts`** | `App.ts`: 295 KB; `BareApp.ts`: 529 KB | Desktop (`apps/desktop/`) and Mobile (`apps/openagents-ios/`, `apps/openagents-android/`) all mount `BareApp.ts`; only Web (`entry.client.ts`) still mounts `App.ts`. | **Recommended:** Track as a separate `web/` consolidation pass after Coax frontend deletion — unify Web onto `BareApp` (or extract shared shell) so we don't maintain two `effect/ui` apps. |
| **4.10** | **`os/` (Metaverse OS / NixOS)** | **58 files**, **14,214 LOC** | Coax compositor, desk, camera, hands, NixOS image for Metaverse OS. | **Recommended:** Keep under Game Engine / Metaverse umbrella unless Metaverse OS is officially shelved. |
| **4.11** | **`docs/` historical Coax Desktop/Web audits, specs & plans** | **2,023 files**, **495,723 LOC**, 56 MB | Includes obsolete specs like `docs/v1/` (Nov 27 pre-Electron Coax-desktop/Metal-iOS launch spec), `docs/desktop/coax-desktop.md`, `docs/app-shell.md`, `docs/chat.md`, `docs/web-log-in.md`, `docs/phone-sign-in.md`, `docs/zeron/`, `docs/verification/` (753 dirs). | **Recommended:** Leave historical `docs/audits/` and `docs/transcripts/` intact as provenance; update `docs/v1/` (or mark superseded) and prune active specs that contradict Electron + `effect/ui`. |

---

## 5. Tier 3 — Explicitly Protected (DO NOT DELETE)

- **Effect UI Product Stack:**
  - `apps/desktop/` (Electron + `effect/ui` + `@opencode/sdk/effect` + Psionic sidecar staging; minus leftover `core.coax`)
  - `apps/openagents-ios/` (thin SwiftUI + `WKWebView` `effect/ui` SPA after stripping Coax GPU & Spark Wallet)
  - `apps/openagents-android/` (clean Kotlin + WebView `effect/ui` SPA)
  - `web/` (`effect/ui` component library `src/ui/`, `BareApp.ts`, `App.ts`, `packages/effect-acp/`, `src/mcp/`, `src/opencode/`, `src/server/`, `src/sandbox/`, `confect/`, `convex/`, `evals/`)
  - `scripts/oa-desktop.cjs`, `scripts/desktop-host-bridge.mjs` (active NIP-HOST Cloud↔Desktop bridge)
- **Game Engine & Worlds (Coax Frontend Permitted):**
  - `metaverse-engine/` (2,294 files, 311k LOC) — plus relocated `ui/` and `editor/aethyrforge/`
  - `metaverse/` (757 files, 154k LOC)
  - `everglade/` (330 files, 82k LOC) + `rules/` (257 files, 48k LOC)
  - `gamebuilder/` (282 files, 84k LOC)
  - Game-engine half of `apps/openagents-web/` → renamed `apps/metaverse-web/` (~2,124 files, 241k LOC)
  - `coax/web/{host.js,dom-host.js,dom-wire.js,wasm.sh,wgsl-module.coax,realms.ts,room/,voice/,serve.sh}`
  - `assets/` (shared asset registry)
- **Coax Compiler, ML, Protocols & Books:**
  - `coax/` (compiler, stdlib, tests, remote pipeline, backend `coax/web/api/`)
  - `psionic/` (7,996 files, 906k LOC — Metal 4 / CUDA / Cloud TPU ML inference & Ergo/Inkling)
  - `pay/`, `bitcoin/`, `nostr/`, `proto/`, `evals/session-history/`, `evals/terminal-bench/`, `claude-code/`

---

## 6. Phased Execution Roadmap (Green-Main Every Wave)

Execute in strict wave order. Each wave ends with a green rebase, verification pass, and single clean push to `main` (naming deleted directories in the commit message so `prepush.coax`'s stale-snapshot guard knows the deletion is intentional).

### Wave 0 — Quick Wins & Governance Alignment (~5k LOC, ~1 hour)
1. Delete `apps/openagents-macos/` (21 files, 4,090 LOC) and `apps/oa-browser-helper/` (3 files, 172 LOC); remove their 5 entries from `proto/registry.json` and 1 reference in `coax/web/layer-check.coax`.
2. Delete unused `apps/desktop/core.coax` (89 LOC); update the test string in `web/src/tests/BareApp.test.ts` and comments in `web/src/shared/app-update.ts` / `apps/desktop/src/main/updater-error.ts`.
3. Update `AGENTS.md`, `docs/REPO-MAP.md`, `.agents/rules/desktop-app.md`, and `.agents/skills/desktop-ship-verify/SKILL.md` so agents stop targeting `apps/openagents-desktop/` and `components/`.
4. **Verify:** `coax/web/tool.sh wire-check && coax/web/tool.sh layer-check && pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`.

### Wave 1 — Delete `apps/openagents-desktop/`, `evals/openagents-desktop/` & `web/` WKWebView Desktop Bridge (~160k LOC)
1. Add a `NEEDS_OWNER.md` entry (and run locally) to bootout & remove `~/Library/LaunchAgents/com.openagents.desktop-update.plist`.
2. Resolve `openagents/book/` (`scripts/check-books.sh`) per Owner Decision §4.3 so deleting `apps/openagents-desktop/` doesn't break `prepush`.
3. Delete `apps/openagents-desktop/` (272 files, 137.5k LOC) and `evals/openagents-desktop/` (316 files, 14.6k LOC).
4. Delete legacy WKWebView desktop code in `web/`: `web/desktop.html`, `web/vite.desktop.config.ts`, `web/scripts/build-desktop.mjs`, `web/src/client/entry.desktop.ts`, `web/src/client/services/{DesktopBridge,DesktopLayers}.ts`, `web/src/shared/desktop-bridge.ts`, `web/src/tests/DesktopParity.play.test.ts`; remove desktop WKWebView check from `web/scripts/check-native-bridges.mjs` and `build:desktop` from `web/package.json`; update desktop bridge assertions in `PlatformCapabilities.test.ts`, `SessionControlBus.test.ts`, and `VoiceDuplexUi.test.ts`.
5. Remove legacy desktop modes (`desktop-linux`, `windows-build`, `desktop-core`, `page-slots.sh`, desktop evals) from `coax/remote/{after,check,test-after}.sh`, `coax/web/suites.coax`, `coax/web/prepush.coax`, `contexts.txt`, and `proto/registry.json` (11 entries).
6. **Verify:** `pnpm --dir web verify && pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test && coax/web/tool.sh layer-check && coax/web/tool.sh wire-check && coax/web/tool.sh prepush --replay HEAD`.

### Wave 2 — Strip Legacy Coax/Metal GPU UI & Spark Wallet from `apps/openagents-ios/` (~7k–11k LOC)
1. Relocate the 6 Swift files actively compiled by `apps/openagents-ios/project.yml` out of `apps/shared/` into `apps/openagents-ios/Sources/Platform/`:
   - `AppAuth.swift`, `DeviceKey.swift` (from `apps/shared/host/apple/`)
   - `AppAccount.swift`, `AppHTTP.swift`, `KitPasskey.swift` (from `apps/shared/native/`)
   - `Theme.swift` (from `apps/shared/antigravity/Swift/`)
2. Delete the legacy GPU & Spark files from `apps/openagents-ios/`: `gpu-page.coax`, `gpu-host.{c,h}`, `gpu-carrier.c`, `ComponentsHost.m`, `Sources/{GpuRootViewController,AccountView,LoginGateView,EnvironmentsView,UsageDashboardView,WalletView,MobileWalletController}.swift`.
3. Simplify `RootView.swift` and `OpenAgentsApp.swift` to mount `MobileWebRootView` unconditionally (removing `MobileUIHostMode.useLegacyGpuUI`), strip `components/raster/host-tables.coax`, `pay/wallet*.coax`, `nip06.coax`, and `gpu-page.coax` from `ios-app.coax` (or remove `ios-app.coax` + `MobileCloudChat.swift` entirely if `MobileCloudSessionBridge` covers 100% of Cloud Chat), and remove `components.metal`, copied `components/{fonts,icons}`, `SparkSDK`, and `bip39-english.txt` from `generate.sh`, `project.yml`, and `check.sh`.
4. **Verify:** `apps/openagents-ios/generate.sh && apps/openagents-ios/build.sh && apps/openagents-ios/check.sh && pnpm --dir web check:native-bridges`.

### Wave 3 — Relocate Needed Engine/Core Primitives, Then Delete `components/` & `apps/shared/` (~108k LOC)
1. Relocate the **51 game-engine `.coax` files** from `components/` into `metaverse-engine/ui/` (and/or `gamebuilder/ui/`), severing the dead `skin/zeron.coax` load from `skin/metaverse.coax` and `raster/host-tables.coax`.
2. Relocate the **8 pure non-UI utilities** from `components/` into `coax/lib/{text,markdown,json,tui}/` and update `#load` paths in `coax/lib/`, `coax/web/api/`, `coder/tui/`, `nostr/relay/`, and `psionic/lib/book-search/`.
3. Relocate `apps/shared/aethyrforge/` → `metaverse-engine/editor/aethyrforge/` and `apps/shared/dictation*.coax` → `coax/lib/dictation/` (updating `apps/openagents-cli/build.sh`, `apps/openagents-cli/dictate.coax`, `coder/tui/dictation.coax`, and `contexts.txt`).
4. Delete `components/` (**1,018 files**), `apps/shared/` (**322 files**), `coax/web/components-check.coax`, `coax/web/ui-*-check.coax`, `coax/web/gpui.js`, `coax/web/dom-hydrate.*`, `coax/web/dom-stream.*`, and strip `gpui.js` / `dom-hydrate` / `dom-stream` hooks from `coax/web/host.js` and `coax/web/dom-host.js`.
5. Remove `components-to-move` from `coax/remote/counts.sh`, update `contexts.txt`, `metaverse-engine/layer-allowlist.txt`, and prune `proto/registry.json` (86 entries across `components/` + `apps/shared/`).
6. **Verify:** `coax/web/tool.sh layer-check && coax/web/tool.sh wire-check && coax/web/tool.sh everglade-parity && gamebuilder/scripts/check.sh && apps/openagents-cli/build.sh && coax/bin/coax test psionic/lib/book-search/corpus.coax`.

### Wave 4 — Prune Non-Game `apps/openagents-web/` Pages, Delete `coax/native/`, Rename to `apps/metaverse-web/` (~95k LOC)
1. Relocate the 4 CLI-used `apps/openagents-web/` files (`project-fold.coax`, `project-links.coax`, `project-names.coax`, `realm/realm-tools.coax`) into `coax/web/project/` (or `apps/openagents-cli/`), and relocate the 2 `bitcoin/explorer/` shader helpers (`splash.coax` / `gpu/nip.coax` bits) into `bitcoin/`.
2. Relocate the ~10 non-UI account/Nostr wire codecs from `coax/native/` still loaded by `coax/web/api/` into `coax/web/api/` or `coax/lib/nostr/`, then delete `coax/native/` (102 files, 4,421 LOC) and remove `stock-style` from `coax/remote/check.sh`.
3. Delete all ~30 non-game Coax Wasm web pages (~441 files, ~90.8k LOC) listed in §2.7.A, plus their `-face.c`, `.wgsl`, `wasm-budgets.txt` lines, `build.sh` steps, `wgsl-module.coax --site` entries (`connect-pylon.wgsl`, `newland.wgsl`), `coax/web/{connect-pylon-page.ts,dev-login-check.ts,nostr-consumers-browser.coax}`, and `coax/web/api/{api,private}.c` `dom-host.js` embeds.
4. Prune deleted `coax/native/` (121) and legacy `apps/openagents-web/` (~35) entries from `proto/registry.json`.
5. *(Recommended)* Rename the surviving game-engine tree `apps/openagents-web/` → `apps/metaverse-web/` and update `coax/remote/pages.sh`, `coax/web/wgsl-module.coax`, `coax/web/suites.coax`, and `contexts.txt`.
6. **Verify:** `apps/metaverse-web/build.sh` (or `COAXIAL_PAGES=live` via `coax/remote/remote.sh run --`), `coax/web/tool.sh coax/web/wgsl-module.coax --site --check`, `coax/web/tool.sh everglade-parity`, `coax/web/tool.sh layer-check`, `coax/web/tool.sh wire-check`, `coax/web/tool.sh tools-check`.

### Wave 5 — Execute Owner-Approved Tier 2 Cleanups (Up to ~170k Additional LOC)
Once decisions on §4.1–4.11 are confirmed:
- Retire dead `openagents/{daemon,workers}` tailnet/desktop code (and `oa-worker` once `web/Dockerfile.sandbox` completes OpenCode v2 cutover) + unused `coax/lib/agent/desktop/` modules.
- Resolve `openagents/book/`, `apps/openagents-web/` SSR books/changelog/NIPs, `web/packages/effect-3d/`, `apps/music-studio/` + `music/`, `coder/tui/`, and `web/src/client/App.ts` vs `BareApp.ts`.

---

## 7. Quick Sign-Off Checklist (Questions for Owner Before Execution)

Before kicking off Waves 0–5, confirm these 6 calls (Waves 0–4 do **not** block on items 1, 4, 5, or 6 — only item 2 affects Wave 1/3 `books-check` and item 3 affects Wave 4):

1. **`openagents/runtime` (`oa-worker`), `daemon`, `workers` & `coax/lib/agent/desktop/`:** Delete dead tailnet/desktop files now and keep `oa-worker` + `gitguard` until `web/Dockerfile.sandbox` finishes migrating to `@opencode/sdk/effect`, or migrate sandbox and retire all of `openagents/{runtime,daemon,workers}` now?
2. **`openagents/book/` & `openagents/examples/`:** Archive/retire the book from `scripts/check-books.sh` (recommended so Waves 1 & 3 aren't blocked by old GPU UI chapters), or rewrite chapters 1–11 & 75–78 for Electron + `effect/ui`?
3. **`apps/openagents-web/` static SSR `/books`, `/coax/changelog`, `/nip/01`:** Keep as a minimal static generator script, migrate into `web/`, or delete?
4. **Rename surviving `apps/openagents-web/` → `apps/metaverse-web/`** in Wave 4? (Recommended: yes.)
5. **Delete unused `web/packages/effect-3d/` (29.7k LOC) and `apps/music-studio/` + `music/` (6.7k LOC)?**
6. **Keep `coder/tui/` (Coax terminal coding agent + book) and `apps/openagents-cli/` (Coax CLI)?**
