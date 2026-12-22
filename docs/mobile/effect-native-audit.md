# Forensic Audit: `Effuse` (`2025-12` – `2026-02`) & `Effect Native` (`@effect-native/*`, `2026-07-08` – `2026-08-05`)

- **Parent Index:** [docs/mobile/README.md](README.md)
- **Companion Audits:** [coax-native-audit.md](coax-native-audit.md) · [historical-apps-and-live-posture.md](historical-apps-and-live-posture.md)
- **Primary Historical Commits:** `afb19b4e6e`..`661c988d71` (`Effuse` Wave 1), `4e98d6b464`..`5d0885b468` (`Effuse` Wave 2), `c740934534`..`5afa49cdbc` (`Effuse` Wave 3), `d11078507c`..`cb09c2c66d`..`e0a807b850` (`Effect Native` buildout), `017ae3dedb` & `9155af5bb4` (mobile removal), and `eada3da795`..`583a54a54d` (`#9325` measured removal audit & repo-wide retirement).

---

## Overview

Before converging on first-party **`effect/ui` (`@effect/ui`)** in **`packages/ui` (`@openagentsinc/ui`)** post-Nuke, OpenAgents built and retired **two** custom TypeScript/Effect UI substrates in pre-Nuke history (`0b401561a0^`):

1. **`Effuse` (`2025-12` → `2026-02`, three short waves):** Started as an Effect v3 HTML-template + `StateCell<A>` + no-VDOM `DomService.swap` runtime (`src/effuse`, 5 days in Dec 2025), revived as a DSPy/`dsrs` signature-driven closed `UITree` catalog (2 days in Jan 2026), and revived a third time as a 5-package `@openagentsinc/effuse*` web/pane/DAG suite (`46,418` LOC, 14 days in Feb 2026) before deletion under a Rust-only mandate (`5afa49cdbc`).
2. **`Effect Native` (`@effect-native/*`, `2026-07-08` → `2026-08-05`, 28-day lifespan):** Pitched as *"a framework for building native applications using Effect"* on Effect v4 (`4.0.0-beta.94`), defining a closed 79-tag Schema-validated `View` union with closure-free `IntentRef`s lowered across `render-dom`, `render-rn` (including internal `@expo/ui` iOS 26 SwiftUI Liquid Glass lowering), and `render-canvas`. Upstream `OpenAgentsInc/effect-native` grew to **143 commits / 13 packages / 84,902 LOC** in **8 days** before stalling at `f53838e` (`2026-07-16`). Mobile abandoned it after 18 days (`017ae3dedb`, `-58,241` LOC) for plain React Native; Electron Desktop (`apps/openagents-desktop`, `353,544` LOC) was deleted on `2026-08-05` (`a299a2ef43`); and the 5-packet `#9325` sequence (`eada3da795` → `583a54a54d`) deleted every vendored `@effect-native/*` package (`-37,111` LOC) and withdrew the mandate.

---

## 1. Precursor — `Effuse` (`src/effuse`, `packages/effuse*`, `docs/effuse*`)

`Effuse` established the exact architectural instincts—`Effect.Scope`-supervised component mounts, no-VDOM state streams, and LLM/Schema-constrained flat `UITree` catalogs—that resurfaced five months later as `Effect Native`.

### 1.1 Wave 1: `src/effuse/` — Desktop/Webview Effect UI + HMR (`2025-12-05` → `2025-12-10`, 5 Days)

- **Birth (`afb19b4e6e` & `f3ccf0a70d`, `2025-12-05`):** Initial `src/effuse/` commit (`19 files, +1,442/-4 LOC`), expanded the same day with mainview widgets (`5816102a23`), `Effect.runFork` event handlers (`7966f6f813`), and Happy-DOM E2E testing (`49558a6875`).
- **Documentation (`e6f5b176f5`, `2025-12-06`):** Added `docs/effuse/{README.md,ARCHITECTURE.md,TESTING.md}` (`3 files, +1,395 LOC`).
- **Core Runtime Design:**
  - **Reactive State (`src/effuse/state/cell.ts`):** `StateCell<A>` paired an `Effect.Ref<A>` with an unbounded `Effect.Queue<A>` (shut down by `Scope` finalizer) exposed via `changes: Stream.fromQueue(queue)`.
  - **Supervised Mount (`src/effuse/component/mount.ts`):** Opened an `Effect.Scope`, forked an event-processing fiber and re-render fiber (`handleEvent` → `state.update` → `changes` → escaped HTML template `src/effuse/template/{html,escape}.ts` → `DomService`), and tore down all fibers deterministically on unmount.
  - **Hot Reload with State Preservation (`73a00cda8d`, `2025-12-07`, `+454/-7 LOC`; fixed `cf039df4dd`):** Watched files in `server-worker.ts` (100ms debounce), emitted `DevReloadMessage` over the HUD socket, and hooked `mountWidget` into `window.__EFFUSE_HMR__` (`src/effuse/hmr/registry.ts`) to snapshot and rehydrate state across reloads.
  - **Surfaces Built (`2025-12-08`):** Renamed `widget` → `component` (`bc9888d9ab`, `f67561483c`), added Three.js background support (`908c7132dd`), and built Terminal-Bench Command Center (`tbcc-*`), ATIF trajectory viewers (`atif-*`, `hf-trajectory-*`), `agent-graph`, `testgen-graph`, `commander`, `apm-widget`, `category-tree`, and `mc-tasks`.
- **First Deletion (`661c988d71`, `2025-12-10`):** *"Delete src/effuse/ - all components ported to Rust GPUI"* (`93 files, +238/-27,820 LOC`), followed immediately by `3bd3998c06` (*"Delete all TypeScript, go 100% Rust"*).

### 1.2 Wave 2: Signature-Driven `Effuse` + Rust `dsrs` (`2026-01-25` → `2026-01-27`, 2 Days)

- **`dsrs` Dynamic UI Plan (`4e98d6b464`, `2026-01-25`, `#1537`):** Added `docs/dsrs-effuse-ui-plan.md` (`+210 LOC`). Modeled on `json-render`, it coupled **Rust `dsrs` (`MetaSignature` JSON schemas)** to a closed Effuse catalog: flat `UITree` (`{ root, elements: Record<string, UIElement> }`), `DynamicValue` (`{ path: "/data/path" }`), `visible` auth/boolean gates, `JsonPatch` streaming, `DomService.swap`, `data-ez` hypermedia actions, and `generateCatalogPrompt` for LLM-synthesized UI.
- **Implementation & Immediate Pivot:** Landed in `57aff56159` (`2026-01-25`, `71 files, +3,921/-1,363 LOC`) with Storybook + `ai-elements` (`cd9fa3ca03`, `06ac7a6723`..`48432d10c3`). On `2026-01-27`, `5d0885b468` rewrote the plan into an *Effuse-to-WGPUI migration plan* and `31ae5e9e98` marked Effuse legacy.

### 1.3 Wave 3: The 5-Package `@openagentsinc/effuse*` Suite (`2026-02-06` → `2026-02-20`, 14 Days)

Revived on Effect v3 (`^3.19.16`) to remove React from `apps/web` (`bd9784ec7d`, `2026-02-06`) and drive desktop/web overlay panes (`625c011d2a`):

| Package | Key Commits | Responsibilities at Peak (`bb40b22b51`, `2026-02-17`) |
| :--- | :--- | :--- |
| `@openagentsinc/effuse` (`packages/effuse`) | `c740934534` (`+4,002`L), `126e993399`, `cc36d01f2b`, `696ea8c142`, `16994dfefe` | Core framework: `RouterService`, SSR `renderToString` + hydration, `ez/{registry,runtime}.ts` (`data-ez`), `state/cell.ts`, `ui/{catalog,renderer,patch,actions,data,validation,visibility}.ts`, and 22 ADR/architecture docs (`adr-0022-effuse-uitree-ipc.md`). |
| `@openagentsinc/effuse-ui` (`packages/effuse-ui`) | `1cd2aa7970`, `156cfce151`, `9c623e281e` (`2026-02-06`) | Shared Tailwind-styled primitive kit (`hatcheryButton.ts` with Square721 typography). |
| `@openagentsinc/effuse-panes` (`packages/effuse-panes`) | `625c011d2a`, `426053dcf6` (`2026-02-11`) | Tiling/floating pane manager (`paneStore.ts`, `paneSystemDom.ts`, `resizablePane.ts`, `hotbar.ts`) + 11 docs including `docs/MOBILE.md`. |
| `@openagentsinc/effuse-flow` (`packages/effuse-flow`) | `6b94cd7c2b`, `819c527e51` (`2026-02-08`) | SVG tree/DAG canvas & layout engine (`InfiniteCanvas.ts`, `layout-engine.ts` `414`L, `TreeLayout.ts`). |
| `@openagentsinc/effuse-test` (`packages/effuse-test`) | `432409ab41`, `3b89f7cc12`, `bb40b22b51` (`2026-02-08`–`02-17`) | Effect CLI (`effuse-test`) + Chrome DevTools Protocol (`browser/cdp.ts`), `ProbeService`, and `pixelmatch` visual snapshot runner. |

- **Final Deletion (`5afa49cdbc`, `2026-02-20`):** *"chore(rust): delete packages and enforce rust-only architecture mandate"* (`329 files, +15/-46,418 LOC`), removing all five `packages/effuse*` packages alongside `packages/dse` (stale docs purged in `179355c610`, `2026-02-21`).

---

## 2. Birth & Mandate of `Effect Native` (`2026-07-08`)

After returning to TypeScript/Bun/Effect on `2026-06-09` (`f5919c7669`), OpenAgents accumulated a Foldkit (Elm/MVU) web app (`apps/openagents.com/apps/web`), an Expo/Skia mobile app (`clients/khala-mobile`, 94 `.tsx` screens), and a `2026-07-04` *"one UI ecosystem — React + Tailwind"* rule. Four days later, on **`2026-07-08`**, Effect Native launched in a single-day architectural blitz.

### 2.1 Complete Design & Policy Dossier (`docs/effect-native/` & `docs/fable/` — 14 Docs, `4,571`+ LOC)

| `#` | Commit SHA | Date | Document Path | Core Thesis & Decision |
| --: | :--- | :--- | :--- | :--- |
| **1** | `d11078507c` | `2026-07-08` | `docs/effect-native/2026-07-08-effect-native-one-ui-substrate-analysis.md` (`+250`L) | Triggered by revisiting **Hyperview** (HXML for RN, used in 2025 Onyx). Separated *multi-target rendering* from *server-driven UI*; initially recommended a modest research spike. |
| **2** | `f841430ab8` | `2026-07-08` | *(Updated above, `+293/-244`L)* — **OWNER DECISION Pivot** | Overruled caution: AI agents making *"thousands of changes/day"* needed one Effect Schema-validated component set where invalid UI is unrepresentable, not *"React slop on React slop."* Greenfield pivots immediately; shipping RN migrates on-touch. |
| **3** | `7ece0e5732` & `5ea343c583` | `2026-07-08` | `2026-07-08-full-conversion-roadmap.md` (`+107`L) + `MASTER_ROADMAP rev 6` (`#8566`) | Revoked "migrate-on-touch" hours later: mandated **100% repo-wide Effect Native conversion ASAP** across phases **`EN-0..EN-9`** and parallel execution waves **`CV0–CV5`** (`#8567`–`#8575`). |
| **4** | `3d67ab1983` | `2026-07-08` | `docs/effect-native/README.md` (`+91`L) | General-purpose introduction to the 3-layer Catalog / Effect Runtime / Thin Renderer substrate. |
| **5** | `90ecb341fc` | `2026-07-08` | `2026-07-08-foldkit-vs-effect-native.md` (`+228`L) | Kept Foldkit's *interactions-as-data* (zero callbacks), *impossible states via Schema*, `Command/Subscription/Mount/ManagedResource` taxonomy, and `Ports` seam; rejected its Snabbdom DOM lock-in. |
| **6** | `14f14ccd4e` | `2026-07-08` | `2026-07-08-react-native-vs-effect-native.md` (`+217`L) | *"Use the renderer, leave the model."* Used RN's native Fabric/Yoga/JSI host engine as mobile adapter #1 while banning JSX, React hooks, callbacks, and React state from app code. |
| **7** | `2a8edbdb62` | `2026-07-08` | `2026-07-08-three-effect-vs-effect-native.md` (`+193`L) | *"Split, don't choose."* Kept `three-effect`'s ~24k-LOC Three.js domain library standalone, folded its ~600-LOC reconciler/clock kernel into `@effect-native/render-canvas`, and retired `three-effect-foldkit`. |
| **8** | `e4d5c0c843` | `2026-07-08` | `2026-07-08-styling-tailwind-stylex-effect-native.md` (`+203`L) | Rejected Tailwind class strings (requiring NativeWind + heuristic `tailwind-merge`); adopted **StyleX-style typed style objects** + semantic token scales in `@effect-native/tokens`. |
| **9** | `c0c7eb19cb` | `2026-07-08` | `2026-07-08-effect-native-is-a-framework-for-native-apps-using-effect.md` (`+198`L) | Reframed Effect Native on **Effect v4 (`effect-smol` `4.0.0-beta.94`, ~6.3 KB)**: React → `Effect.gen`, Fiber reconciler → Effect `Fiber`/`Scheduler`, `useState` → `SubscriptionRef`, `Context` → `Layer`/`Service`, `useEffect` → `Scope`/`acquireRelease`. |
| **10** | `2b3d055ff3` | `2026-07-08` | `docs/fable/2026-07-08-multi-harness-parallelization-effect-native-analysis.md` (`+250`L) | Proposed `MH-0..9` (`#8581`–`#8588`) multi-harness parallelization, unifying Khala Sync mutators and Effect Native `Intent` schemas. |
| **11** | `c1dc081c4d` | `2026-07-08` | `2026-07-09-effect-native-swiftui-renderer-audit.md` (`+420`L) | Audited an owned SwiftUI renderer vs. `<Host>` Expo UI; kept the Schema `View` tree authoritative with a typed `Host` foreign-view escape hatch. |
| **12** | `dba2b55a38` | `2026-07-08` | `2026-07-09-web-absorption-burndown.md` | Sequenced `EN-4` (`#8573`) route conversions across TanStack Start `apps/start` vs. live Foldkit `apps/web`. |
| **13** | `655263f645` | `2026-07-09` | `docs/fable/2026-07-09-swiftui-expo-ui-and-the-effect-native-stdlib.md` (`+594`L) | Showed `@expo/ui` (`56.0.14`) splits into 3 incompatible trees (`universal`, `swift-ui`, `jetpack-compose`); decided to consume `@expo/ui/swift-ui` **privately inside `@effect-native/render-rn`** for iOS 26 `.glassEffect` lowering while keeping app code 100% `@expo/ui`-free. |
| **14** | `dc09a2af3e` | `2026-07-14` | `2026-07-14-react-web-renderer-harmonization-gap-analysis.md` (`+727`L) | Addressed SSR and rich-widget friction on Web/Desktop by adding `@effect-native/render-dom/react` (`makeReactDomRenderer`, `useSyncExternalStore` over `Stream<View>`). |

### 2.2 Core Three-Layer Architecture & Demand Register Loop

1. **Closed Schema Catalog (`@effect-native/core`):** Versioned union (`CatalogVersion`, peaking at **79 component tags** and **101 `IconName`s**), serializable `View` data trees, `ComponentValueBinding`, and closure-free `IntentRef` / `defineIntent` / `makeIntentRegistry` / `makeViewProgramFromState`.
2. **Effect v4 Runtime (`4.0.0-beta.94`):** `SubscriptionRef` state → `Stream<View>` → `Scope`-supervised intent fibers (`FiberSet`, `#8637`), bridged into repo `effect@beta.70` consumers through `@effect-native/core/effect`.
3. **Renderers & Closed `HostDriver` Seam:** `@effect-native/render-dom` (imperative DOM + `./react`), `@effect-native/render-rn` (`createEffectNativeSurface` + internal `@expo/ui/swift-ui` Liquid Glass lowering), and `@effect-native/render-canvas` (Three.js scene reconciler). Foreign imperative surfaces (`media-video`, native islands, editors) entered strictly through closed `hostKinds` backed by `Scope`-bound `HostDriver` registries (`makeMediaVideoDriver`, `ReactNativeHostDriver` + `makeReactNativeHostRuntime`) that Schema-decoded props, failed closed to `en-host-error`, and dispatched typed `onEvent` intents.
4. **Demand Register Governance (`EN-2 #8572`, `docs/effect-native/DEMAND_REGISTER.md`, `9e49cc4c42`):** App PRs could not invent local UI widgets; missing primitives required filing `D-MB-*` / `D-DESK-*` / `D-WEB-*` → upstream `OpenAgentsInc/effect-native` commit → catalog bump → vendor pin bump → convert-and-delete local workaround.

---

## 3. Vendoring, Catalog Progression (`v0` → `v43`), and Ecosystem Spikes

### 3.1 Upstream Repo vs. Monorepo Vendoring (`0b3a74f37c^`)

`@effect-native/*` was never published to npm. Unbuilt TypeScript sources from **`OpenAgentsInc/effect-native`** (**143 commits, 13 packages, 394 TS files, `84,902` LOC**, stalled after `f53838e` on `2026-07-16`) were vendored under `apps/openagents.com/packages/effect-native-*`, pinned by `effect-native-vendor.json` (`8583611dde`) and enforced by `check-effect-native-vendor.{mjs,test.ts}` + `check-effect-native-vendor-freshness.ts` (`e8cd598709`).

- **7 Packages Vendored in Monorepo (`38` `src/` files, `35,044` `src/` LOC; `55` total files / `37,111` LOC deleted in `0b3a74f37c`):**
  1. `@effect-native/core` — 4 `src` files, **`7,838` LOC** (`src/index.ts` = `7,452` LOC + 1-line `src/effect.ts` alias)
  2. `@effect-native/render-rn` — 2 `src` files, **`8,324` LOC** (`6,945`-LOC `index.ts` + `1,379`-LOC `index.test.ts` + `203`-line `VENDORING.md`)
  3. `@effect-native/render-dom` — 6 `src` + 2 test files, **`7,520` `src` LOC** (`8,322` w/ tests: `6,720`-LOC `index.ts` + `icons.ts`, `khala-static.ts`, `react.ts`, `react-lowering.ts`, `react-store.ts`)
  4. `@effect-native/gallery` — 5 `src` files, **`4,810` LOC** (catalog stories + `khala-ui-{contract,effects-gallery,parity}.ts`)
  5. `@effect-native/render-canvas` — 11 `src` files, **`2,791` LOC** (`three-backend.ts`, `scene-node-reconciler.ts`, `graph-figure.ts`, `headless.ts`)
  6. `@effect-native/tokens` — 3 `src` files, **`2,510` LOC** (`index.ts` `1,415`L + `khala-ui.ts` `796`L + `tokens.test.ts`)
  7. `@effect-native/khala-ui` — 7 `src` files, **`1,251` LOC** (`choreography.ts`, `illumination.ts`, `motion.ts`, `dom-motion.ts`, `text.ts`)
- **6 Upstream-Only Packages (never vendored):** `@effect-native/{devtools,platform-desktop,platform-electron,platform-mobile,site,testkit}`.
- **Vendor Divergence Tax:** Because monorepo lanes patched `render-rn` and `render-dom` locally (`#8637` `FiberSet` supervision, desktop atomic CSS, `@expo/ui` composer focus fixes), clean directory copies broke by `2026-07-09` (`8f3cfbe77a`), forcing manual 3-way hunk merges documented in `effect-native-render-rn/VENDORING.md`.

### 3.2 Complete Catalog Progression (`v0` → `v43`, `2026-07-08` – `2026-07-16`)

| Catalog | Monorepo SHA | Date | Upstream Pin | Capabilities Added |
| :--- | :--- | :--- | :--- | :--- |
| **`v0`** | `02a28d49a5` | `2026-07-08` | initial `EN-1` | Initial vendoring of `core`, `tokens`, `render-dom` (`24 files, +3,534 LOC`) for `/stage1`. |
| **`v5`** | `fe3d5fc1af` | `2026-07-08` | `e32b97e` | Added `@effect-native/render-rn`; 12 tags (`Stack`, `Text`, `Button`, `Image`, `TextField`, `List`, `SectionList`, `Card`, `Spacer`, `Link`, `Modal`, `Sheet`); `exactStruct` (`#44`). |
| **`v19`** | `8583611dde` | `2026-07-08` | `1aa6e364` | **48 components** (`+7,082/-276 LOC`); `effect-native-vendor.json` single-source manifest; consumers updated in `90715dfec0`. |
| **`v25`** | `623add3411` | `2026-07-08` | `eb9685b` | Marketing catalog (`Section`, `Hero`, `CTASection`, `Footer`, `NavBar`, `Accordion`, `PricingTable`, `LogoRow`, `StatsBand`, `Glow`, `Mockup`) + mobile `Pager`/swipeable parity (`+2,945`L). |
| **`v26`** | `0e26a048a2` | `2026-07-09` | `941acc8` | `SQ-7 #8624`: `media-video` foreign `Host` kind (`MediaVideo` + `makeMediaVideoDriver`) + streaming `Transcript` for Sarah (`fd1ccc5` in `8f3cfbe77a` fixed black-on-black RN `Button`). |
| **`v27`** | `66d2f7544b` | `2026-07-09` | `2918c277` | `GL-1 #8647` **Glass Set**: `IconButton`, `Toolbar`, `surface: "glass"`, `Sheet` `presentationDetents`. |
| **`v28`** | `6aaeea5ded` | `2026-07-10` | `effect-native#71` | Markdown link `href` lowering across renderers (deleting `/forum*` origin workaround, `#8635`). |
| **`v29`** | `17ae9fca0c` | `2026-07-10` | `effect-native#72` | Typed chat message chrome (`Transcript` roles/status) + controlled `Composer` with `clearOnSubmit` (`#8574`). |
| **`v30`** | `1cdd028da2` | `2026-07-10` | `68893b3` (`+83f1bde`) | Hunk re-vendor (`+896`L): **`ReactNativeHostDriver` seam** (`effect-native#70`) + **internal `@expo/ui/swift-ui` Liquid Glass lowering** inside `render-rn`. Point bumps (`10e4675049`, `b62a19b8e6`, `3f49c75164`) added `NavRail`, `Timeline`, & subagent rows. |
| **`v39`** | `cb09c2c66d` | `2026-07-14` | `9d811394` → `ec04d1a0` | `#8811` (`+3,975`L): **79 component tags**, tier-1 token ramps, `tone × variant × state` matrix, **101 `IconName`s**, and `@effect-native/render-dom/react` (`52f88574b7`..`d9016366bb`). |
| **`v42`** | `4d7857de37` | `2026-07-15` | `712c112f` | Static Khala project home primitives for Desktop. |
| **`v43`** | `c6e6e6fac9` / `e0a807b850` | `2026-07-15`–`16` | `f7f7fe6e` → **`467bde07`** | Expanded vendored set from **4 → 7 packages** (`khala-ui`, `render-canvas`, `gallery`) and switched surfaces to `autopilotTheme`. Final pin before retirement. |

### 3.3 Ecosystem & Native-Host Spikes

- **`apps/effect-native-gallery` (`#8570`, `a1dbba5777`, `2026-07-09`, `+186`L)** & **`apps/effectnative-org` (`#8571`, `0af99b75c2`, `2026-07-09`, `+181`L):** Cloud Run nginx containers serving `dist/gallery/` and `effectnative.org` (`effectnative-org-00001-58r`). Standalone dirs consolidated in `6bbe34bee4` (`2026-07-14`).
- **`apps/native-sdk-effect-native-spike` (`9c65c7a81d` → `bbb450df1c`, `2026-07-14`, 9 commits in 1 day):** Zig (`src/main.zig`, `231`L) + OS WebView (Vercel Native SDK evaluation) hosting Vite/Effect Native desktop panes (`+1,156`L), retired the **same evening** (`bbb450df1c`, `-8,317` LOC).
- **Effect Native Storybook (`ed9dfc7c76`, `2026-07-15`, `+498`L):** Mounted `@effect-native/gallery` + Khala visual-effects stories at `/components/*` inside `apps/start`; retired in `044d07cca2` (`2026-08-05`).

---

## 4. Mobile Applications Built on `Effect Native`

### 4.1 `clients/khala-mobile` — RN Adapter #1 & Convert-and-Delete (`2026-07-08`)

- **`fe3d5fc1af` (`EN-3 #8568`, `2026-07-08`):** Wired `@effect-native/{core,tokens,render-rn}` (`v5`) into `clients/khala-mobile` (`effect-native-host.tsx`, `about-effect-native-{core.ts,screen.tsx}` at `khala://about-effect-native`), proving `tap → Intent → SubscriptionRef → render-rn` with 465 tests green.
- **`1e52729b43` (`MB-EN #8597`, `2026-07-08`):** First live data-driven screen conversion (`credits-history-effect-native-core.ts`, `+327`L on `v25`).
- **`79a27c3ed9` (`MASTER_ROADMAP rev 6.9`, `#8597`):** Escalated `CV3` to a full mobile rewrite, leading the next day to a clean-room app rather than in-place migration of `khala-mobile` (which was frozen and deleted in `9e99de2ab2` on `2026-07-14`).

### 4.2 Greenfield `apps/openagents-mobile` (`bcc505a83c`, `2026-07-09` → `017ae3dedb^`, `2026-07-27`)

Created in `bcc505a83c` (`17 files, +844/-61 LOC`, bundle ID `com.openagents.app`) on `expo@57.0.2`, `react@19.2.7`, `react-native@0.86.0`, and `@effect-native/{core,render-rn,tokens}` with zero Tailwind/NativeWind:

- **`e08f995430` (`2026-07-09`, `0.4.2` build `105`):** Added `modules/openagents-liquid-glass/OpenAgentsLiquidGlassView.swift` (`109`L) — a `UIHostingController` SwiftUI island calling iOS 26 `.glassEffect` (`D-MB-02`).
- **`8f3cfbe77a` (`2026-07-09`, `0.4.3` build `106`, P0 owner escalation):** Build `105` failed on the owner's iPhone: root `height: "full"` inside `SafeAreaView` pushed the glass island completely off-screen, and `render-rn` `Button` rendered black text on a black background. Fixed and established a mandatory **simulator pixel-proof PNG + tap-intent receipt gate** before every TestFlight upload.
- **`9c5adff015` (`2026-07-09`, `0.5.0` build `107`, `GL-2 #8648`):** Rebuilt Home as a **ChatGPT-style Liquid Glass shell** projecting two `View` trees (`content` + flyout `drawer`) from one `SubscriptionRef` with 8 typed intents and floating glass chrome.
- **`adcf0cca5d` (`2026-07-10`, `0.5.2` build `112`):** Fixed TestFlight `111` P0 where ending background video auto-dismissed the Buy Minerals sheet (`AskVideoEnded` decoupled from `MineralsSheetDismissed`).
- **`6647d998ad` (`2026-07-10`, `0.5.2` build `113`, `GL-3 #8649`):** Shipped the live **Sarah conversation surface** (`sarah-core.ts` `384`L + `sarah-client.ts` `298`L) over `/sarah/api` SSE with a 40s heartbeat watchdog and `expo-file-system` persistence.
- **`1cdd028da2` & `5202a2665a` (`2026-07-10`, `#8647`):** Vendored `v30`'s internal `@expo/ui/swift-ui` glass lowering and **deleted `modules/openagents-liquid-glass` (`-555` LOC)**, expressing all glass chrome as pure `home-core.ts` catalog data.
- **`da890eea8a` (`2026-07-10`, `effect-native#64`):** Proved Android emulator rendering, fixing `renderTranscript` flex-row collapse (`minWidth: 0`, `flexShrink: 1`).
- **`bab737f565` (`2026-07-11`, `CUT-01 #8681`):** Lowered `Composer` itself through `@expo/ui` SwiftUI `TextField` inside a `.glassEffect` capsule on iOS 26+ (RN `TextInput` fallback elsewhere).
- **`55fea7e4f5` (`CUT-12`) & `ff8cc0699b` (`CUT-14`, `2026-07-12`):** Added inline `openagents.live_agent_graph.v1` multi-agent token attribution and loss-accounted offline coding cache state.

### 4.3 Post-Mortem: The Chronic iOS SwiftUI `TextField` Focus-Drop Cluster (`2026-07-12`)

Four emergency commits in four hours on `effect-native-render-rn/src/index.ts` exposed the fundamental impedance mismatch between Effect Native's async `Stream<View>` loop and native mobile text editing:

1. **`3470da0bd7` (`17:28`):** `ExpoUiNativeComposer` had been declared *inside* `renderExpoUiComposer`, minting a fresh React component constructor on every emitted `View` frame — unmounting the SwiftUI `TextField` and **dismissing the iOS keyboard after every single character typed**. Hoisted to module scope.
2. **`dff1b14a68` (`18:39`):** Because `runReportedIntent` forked an async Effect fiber, submitting cleared local text, but an intermediate React render copied the stale pre-submit `controlledValue` back into the field. Added `pendingClearValue` suppression.
3. **`648fce37d1`:** `@expo/ui`'s `ObservableState.set("")` failed to clear the underlying SwiftUI `TextField` synchronously; replaced with a mutable `pendingClear` ref box + imperative `textFieldRef.current?.clear()`.
4. **`e722c253d7` (`21:35`):** Even at module scope, typing fired `onTextChange` → `Intent` → `SubscriptionRef` → emitted the *identical* string back as `controlledValue` → `ObservableState.set(controlledValue)`, which **rebuilt the SwiftUI `TextField` and dropped UIKit first responder on every character again**. Required `nativeEdit.current` echo suppression.

By **`3e79a76d71` (`2026-07-17`, `#8980` Full Auto live thread simulator verification)**, `apps/openagents-mobile` peaked at **194 total files (`89` `src/` files, `62,501` LOC)**—led by a monolithic **`6,396`-LOC `home-core.ts`**, `1,706`-LOC `mobile-issue31-workroom-view.ts`, `1,236`-LOC `khala-core.ts`, and **~120 typed intents**.

*(Desktop & Web in parallel: `apps/openagents-desktop` grew from `7313b0934e` to `832` `src` files / `247,362` `src` LOC [`353,544` total LOC], of which only `66` files / `52,405` LOC used real Effect Native `View` trees alongside a hybrid React 19 + Tailwind 4 + Lexical + xterm shell; `apps/start` converted ~10 of 72 web routes [`31` files / `12,401` LOC], requiring `\u00a0` `Stack` hacks on `/privacy` because `Text` lacked inline rich markup.)*

---

## 5. Measured Removal Audit (`eada3da795`) & 5-Packet Retirement (`#9325`)

### 5.1 Mobile Blank-Slate Elimination (`017ae3dedb` & `9155af5bb4`, `2026-07-27`)

Eight days before the repo-wide audit, the owner ordered Effect Native stripped from mobile:
- **`017ae3dedb` (`2026-07-27`, `184 files, +1,134/-58,241 LOC`):** Deleted all `@effect-native/*` dependencies, `EffectNativeHost`, the `6,396`-LOC `home-core.ts`, and ~120 intents (*"Effect Native is gone from this app… no view is described as data any more"*), rebuilding a clean read-only Omega desktop mirror in plain React Native using Arcade `$`-prefixed style constants (`9155af5bb4` added Omega's Aiur dark palette + `IBM Plex Sans` & `Lilex`).

### 5.2 The `2026-08-04` Removal Audit (`eada3da795`) & `#9325` Execution (`2026-08-04` – `2026-08-05`)

Commit **`eada3da795`** (`docs/architecture/2026-08-04-effect-native-removal-audit.md`, `526` LOC) measured the exact state of Effect Native 27 days after its birth:
- **Upstream stalled:** `OpenAgentsInc/effect-native` (`84,902` LOC) had **0 commits for 19 days** (`2026-07-16` → `2026-08-04`).
- **Cross-platform premise collapsed:** Mobile was already at **`0` EN files**; Desktop (`apps/openagents-desktop`) was slated for replacement by Rust/GPUI Omega; Web (`apps/start`) used EN on only **10 of 72 routes** (defeating SSR on `/portal` and `/forum`), while plain `effect@4.0.0-beta.94` (`498`+ backend/service files) had zero dependency on `@effect-native/*`.
- **GPUI-on-Web Reality Check (§5–§6):** Also audited `omega/crates/gpui_web` (`11.8–16.1 MB` Wasm), documenting **zero web AccessKit accessibility**, opaque `<canvas>` (no SEO/Ctrl-F/copy), broken CJK IME, `"us"`-only keyboard mapping, and **zero `TouchEvent` / mobile-web support**.

Hours after `eada3da795` recommended freezing EN inside Electron Desktop until Omega landed, the owner ordered Electron Desktop deleted immediately (**`a299a2ef43`**, `2026-08-05`, **`-353,544` LOC across `1,090` files**), unlocking **100% zero-holdover removal** across five `#9325` commits:
1. **`eada3da795` (`2026-08-04`):** Landed the 526-line measured audit.
2. **`0008acf110` (`2026-08-04`):** Repointed `packages/omega-effectd`, `apps/aiur`, and `packages/ui` off `@effect-native/*` onto `effect` and framework-free `@openagentsinc/design-tokens`.
3. **`044d07cca2` (`2026-08-05`):** Converted `/portal`, `/forum*`, `/privacy`, `/tassadar`, `/khala`, and `/swap` back to server-rendered React on TanStack Start and retired `/stage1`, `/landing-en`, and `/components/*` EN galleries.
4. **`0b3a74f37c` (`2026-08-05`, `-37,111` LOC):** Deleted all 7 vendored `@effect-native/*` packages, `effect-native-vendor.json`, and vendor-freshness scripts (`0` `@effect-native` imports remaining repo-wide).
5. **`583a54a54d` (`2026-08-05`, closes `#9325`):** Withdrew the Effect Native UI mandate from `AGENTS.md`, `INVARIANTS.md`, `DESIGN.md`, and `MASTER_ROADMAP.md`, adding retirement banners to `docs/effect-native/`.

---

## 6. Disambiguation: Retired `"Effect Native"` vs. Current `"Effect-native"` + `@effect/ui`

| Dimension | Pre-Nuke **`Effect Native`** *(Retired `2026-08-05`)* | Post-Nuke **`Effect-native`** + **`@effect/ui`** *(Current `origin/main`)* |
| :--- | :--- | :--- |
| **Namespace & Source** | `@effect-native/*` vendored from `OpenAgentsInc/effect-native` (`effect@4.0.0-beta.94`). | First-party **`effect` `4.2.0`** (`effect/ui`, `effect/ui/html`, `effect/ui/kit`) + `@ui-sdk/{core,web}` wrapped in **`packages/ui` (`@openagentsinc/ui`)**. |
| **Meaning in Commits/Docs** | Proper-noun cross-platform native/DOM/canvas UI framework. | Lowercase adjective (*"Effect-native runner/services"*, e.g. `#14580` `161f2ca7a9`) meaning idiomatic Effect v4 `ServiceMap`/`Layer`/`Fiber`/`Stream` code. |
| **DOM & Input Model** | Closed 79-tag data `View` union lowered through heavy DOM/RN/`@expo/ui` adapters. | Direct zero-React HTML/DOM `Component`, `Html`, `HtmlServer`, `Mount`, and headless `effect/ui/kit` primitives styled with Darklit v2 CSS (`Psionic Sans`/`Mono`). |
| **Platform Strategy** | One abstract data tree lowered to iOS/Android RN, SwiftUI glass, DOM, and Three.js. | Honest platform boundaries: `@effect/ui` HTML/CSS on Web & Electron Desktop, `@opentui/core` in `apps/psionic-code` TUI, and E2EE `OA3E` remote protocol for mobile. |
