# `@openagentsinc/ui` Package & Monorepo UI Surface Adoption Audit

- **Date:** 2026-12-02
- **Baseline Commit:** `701655bd35` (`origin/main`)
- **Reference Specs:**
  - [docs/web/2026-12-02-openagentsinc-ui-package-spec.md](../web/2026-12-02-openagentsinc-ui-package-spec.md)
  - [docs/desktop/2026-12-02-thin-electron-web-wrapper-spec.md](../desktop/2026-12-02-thin-electron-web-wrapper-spec.md)
  - [docs/audits/2026-12-02-frontend-coax-and-legacy-cleanup-audit.md](2026-12-02-frontend-coax-and-legacy-cleanup-audit.md)
- **Architectural Policy (`AGENTS.md`, `#14260`, `#14277`):**
  - **100% of OpenAgents product UI** (Web, Electron Desktop, iOS, Android) runs on **`@openagentsinc/ui`** (Effect v4 / `effect/ui`) in the unified root pnpm workspace.
  - **Frontend Coax/WebGPU UI is permitted strictly inside the Game Engine** (`metaverse/{engine,worlds,everglade,gamebuilder,rules,web,assets}/`).

---

## 1. Executive Summary

OpenAgents has completed the heavy structural consolidation into a single root pnpm workspace (`packages/{shared,ui,agent,voice,effect-acp,effect-3d}` + `apps/{web,desktop,ios,android,cli}`) and retired legacy Coax desktop/mobile UI shells (`#14260`, `#14277`, `#14278`). All four product targets — **Web**, **Electron Desktop**, **iOS**, and **Android** — now render through `apps/web/` backed by `@openagentsinc/ui`, and `apps/web/src/client/` passes `check:ui` with **zero raw HTML form controls (`h.button`/`h.input`/`h.textarea`/`h.select`), zero forbidden Tailwind palettes, and zero third-party branding leaks** across all `107` client files.

However, an empirical audit of `packages/ui/` and every UI surface across the monorepo shows that **true 100% `@openagentsinc/ui` adoption is ~60% complete** across product surfaces (and has significant unfinished internal architecture inside `packages/ui/` itself).

### Live Verification Run on Baseline (`701655bd35`)

| Command | Result |
| --- | --- |
| `pnpm --dir packages/ui check` (`tsc --noEmit -p tsconfig.json`) | **PASS** (0 errors) |
| `pnpm --dir packages/ui test` (`vitest run`) | **PASS** (`2` files, `9` tests, `342 ms`) |
| `(cd apps/web && node scripts/check-ui-only.mjs)` | **PASS** (`107` client files audited, `0` raw controls, `0` forbidden palettes, `0` branding leaks) |

### Headline Monorepo UI Surface Scorecard

| Surface / Directory | Target Policy | Current `@openagentsinc/ui` Adoption | Status | Primary Gaps Blocking 100% |
| --- | --- | --- | --- | --- |
| **`packages/ui/` (`@openagentsinc/ui`)** | Canonical standalone design system | **Core extracted (`148` TS files / `47,996`L, `21` CSS / `18,005`L)** | **Partial (~55% of spec)** | Empty `@layer oa.*` cascade, `3` route CSS files still inside package, `31` `@openagentsinc/shared` imports (`66` refs), `6` `fetch()` calls, `218` raw HTML controls outside `primitives/`, ProseMirror leaked into root & `ai` barrels, `4` dead `dom/` utilities, no `dist/` build/showcase, only `2` local test files. |
| **`apps/web/` — Full Web App (`App.ts` + `pages/` + `components/`)** | 100% `@openagentsinc/ui` | **High (~80%)** | **Partial** | `0` raw HTML controls in `107` files, **but** `0` clean subpath imports (`54` root barrel + `148` deep `*.ts` wildcard imports), `styles.css` bypasses `@openagentsinc/ui/styles/index.css` & references deleted `apps/desktop/src/renderer`, `12` pure components + `4` showcase pages (`6,527`L) still in `apps/web/src/client/`, duplicated SVG brand marks in `LoginPage.ts`. |
| **`apps/web/` — Bare / Desktop / Mobile App (`BareApp.ts` + `bare/`)** | Converge into unified `@openagentsinc/ui` shell | **Medium (~65%)** | **Partial** | Separate `5,672`L view tree + **`2,985`L** bespoke `styles.bare.css` outside `packages/ui/`; bypasses `OAComposer` (uses raw `Textarea`), `Transcript`, and `MessageRow`; `styles.mobile-bare.css` imports full `styles.bare.css` (leaking `ide-workbench.css` + `desktop-chrome.css` + `login.css` into mobile instead of `@openagentsinc/ui/styles/mobile.css`); duplicated SVG brand marks in `authAndHomeViews.ts`. |
| **`apps/desktop/` (Electron)** | Thin wrapper around `apps/web` + shared `@openagentsinc/ui` tokens | **High via `apps/web/dist/bare` (~85%)** | **Partial** | `apps/desktop/src/renderer/` cleanly retired (`#14278`), **but** `apps/desktop/package.json` keeps unused `@openagentsinc/ui` dep, `defaults.ts` manually duplicates all `8` theme colors from `Theme.ts`, `auth.ts` / `mcpAppProtocol.ts` / `artifactProtocol.ts` emit `3` bespoke inline HTML templates with drifted colors (`#0b0b0c` vs `#09090a`), and live-web loading (`OA_DESKTOP_LIVE_WEB=1`) is still opt-in rather than default. |
| **`apps/ios/` (iOS)** | Thin SwiftUI + WKWebView hosting `apps/web/dist/mobile` | **High via `build:mobile` (~90%)** | **Near-complete** | Zero Coax GPU/Metal UI; `RootView.swift` hosts `MobileWebRootView` cleanly. **Gaps:** dead legacy `Sources/Platform/Theme.swift` (`#000000` `OATheme` + unused `AntigravityMark` view), redundant double `.background()` in `RootView.swift`, and mobile CSS bundle bloat from `styles.mobile-bare.css` importing `styles.bare.css`. |
| **`apps/android/` (Android)** | Thin Kotlin + WebView hosting `apps/web/dist/mobile` | **High via `build:mobile` (~95%)** | **Near-complete** | Clean single-activity WebView (`MainActivity.kt`) with Institute Noir `#09090A` (`colors.xml`) and zero `.wasm` enforcement in `build.sh`. **Gap:** inherits mobile CSS bloat from `apps/web/src/styles.mobile-bare.css`. |
| **Server & Shared Inline HTML (`apps/web/src/server/`, `packages/shared/`)** | Shared token-backed HTML shell helper | **0%** | **Unmigrated** | `apps/web/src/server/apiRoutes.ts` (GitHub OAuth return page, `#000`/`#0a0a0a`) and `packages/shared/src/mcp-apps.ts` (`CONTROL_PLANE_STATUS_APP_HTML`) emit hand-written HTML/CSS without `@openagentsinc/ui` tokens. |
| **`apps/cli/` & `apps/daemon/`** | Headless CLI / daemon (no web UI) | **N/A** | **Clean** | Zero HTML/CSS/web UI files. |
| **`packages/{agent,voice,effect-acp,shared}`** | Headless TypeScript libraries | **N/A** (except `mcp-apps.ts`) | **Mostly clean** | Only `packages/shared/src/mcp-apps.ts` contains inline UI HTML/CSS. |
| **`packages/effect-3d/examples/`** | Standalone 3D HUD demos (`4` HTML + `6` TSX) | **0%** | **Unmigrated (Examples)** | Hand-rolled dark `#000000` / `#303034` inline styles (`grid-hud.html`, `hud-showcase.html`, `render-graph.html`, `index.html`). |
| **`apps/web/examples/mcp/react-app/`** | External React 19 MCP example app | **0%** | **Intentional External Example (Needs Tokens or Scoping)** | Uses React 19 + `249`L bespoke `styles.css` (`34` hardcoded hexes). Decide whether to style via `@openagentsinc/ui/styles/tokens.css` or keep explicitly scoped as an external React sample. |
| **Non-Game Coax Web Pages (`metaverse/web/{nip,projects,docs,coax}`, `bitcoin/explorer`, `psionic/web`, `coax/web/{unlock,project}`)** | Decide: migrate to `@openagentsinc/ui` or retire/archive | **0%** | **Unmigrated / Policy Overlap** | `45` non-game HTML pages in `metaverse/web/` (`23` `nip/*`, `13` `projects/*`, `2` `docs/*`, `1` `coax/changelog`, `6` misc), `bitcoin/explorer/index.html`, `psionic/web/book-search/index.html` (unstyled `#fff` page), `coax/web/unlock/experimental/index.html`, and `coax/web/project/`. |
| **Game Engine (`metaverse/{engine,worlds,everglade,gamebuilder,rules}` + `58` game pages in `metaverse/web/{realms,demos,metaverse}`)** | **Explicitly Exempt (Coax/WebGPU Game Engine)** | **Exempt by Policy** | **Compliant** | Intentionally Coax/WebGPU per `AGENTS.md` (`#14260`, `#14277`). Only stale `docs/gamebuilder/claude-ui-spec/tokens.css` should be cleaned up/reconciled if obsolete. |

---

## 2. Deep Audit of `packages/ui/` (`@openagentsinc/ui`)

### 2.1 Current Inventory (`701655bd35`)

- **Source (`packages/ui/src/`):** `148` files, **`47,996` lines**
  - `66` files still sit **flat** in `packages/ui/src/*.ts` (`Button.ts`, `Input.ts`, `DiffView.ts`, `Sidebar.ts`, `Theme.ts`, `Icon.ts`, `TerminalWorkspace.ts`, etc.).
  - `11` subpath barrel files (`contracts/`, `tokens/`, `icons/`, `dom/`, `primitives/`, `ai/`, `composer/`, `composer/prosemirror/`, `workbench/`, `desktop-kit/`, `terminal/`) re-export from the flat files (except `ai/`, `desktop-kit/`, `dom/`, and `terminal/ghostty/`).
- **Stylesheets (`packages/ui/styles/`):** `21` files, **`18,005` lines**
- **Tests (`packages/ui/tests/`):** `2` files, **`215` lines** (`bundle-boundaries.test.ts`, `dom-utilities.test.ts`)

### 2.2 Spec vs. Reality Gap Matrix (`docs/web/2026-12-02-openagentsinc-ui-package-spec.md`)

| Spec Requirement | Current State in `packages/ui/` | Gap Severity |
| --- | --- | --- |
| **1. Zero ProseMirror in `@openagentsinc/ui`, `/ai`, `/primitives`, `/composer`** | `packages/ui/src/ai/index.ts:16` exports `OAComposer.ts`, which statically imports `renderProseMirrorEditor` (`./composer/prosemirror/mount.ts:60`). Root `src/index.ts:59` re-exports `./ai/index.ts`. `tests/bundle-boundaries.test.ts` explicitly skips both `src/index.ts` and `src/ai/index.ts` in its ProseMirror assertion! | **Critical (P0)** |
| **2. Zero upward / shared app coupling (`@openagentsinc/ui/contracts` owns view schemas)** | `packages/ui/src/` still has **`66` imports across `31` `@openagentsinc/shared/*.ts` modules** (including app feature flag `ENABLE_WEB_EXTENDED_WORKSPACE_UI` in `ai/composer/controlsBar.ts`, `i18n.ts`, `workflows.ts`, `source-control.ts`, `consumer-oauth.ts`, `mcp-apps.ts`). `src/contracts/index.ts` is only a `19`-line re-export wrapper around `@openagentsinc/shared/*`. | **High (P1)** |
| **3. Zero network (`fetch`) or storage singletons inside `@openagentsinc/ui`** | **`6` files call `fetch()` directly** (`TerminalWorkspace.ts` ×5, `TerminalMount.ts` ×2, `PreviewPane.ts` ×3, `ai/McpAppFrame.ts` ×1, `ai/OAComposer.ts` ×2 hitting `/api/sessions/:id/uploads` & `/api/web/fetch`, plus expected WASM fetch in `terminal/ghostty/runtime.ts`), and **`2` files read/write `localStorage`** (`ModelPicker.ts`, `Theme.ts`). | **High (P1)** |
| **4. Zero raw HTML controls outside `primitives/` & `composer` adapters** | **`37` non-primitive files** in `packages/ui/src/` contain **`218` raw `h.button`/`h.input`/`h.textarea`/`h.select`** calls (top offenders: `ai/composer/controlsBar.ts` 23, `DiffView.ts` 20, `GitActionsBar.ts` 20, `ThreadDetailsCard.ts` 13, `FileEditor.ts` 12, `RightPanelTabs.ts` 11, `ai/composer/attachmentsTray.ts` 10, `Sidebar.ts` 9, `KeybindingsEditor.ts` 8, `desktop-kit/*` 28 across 6 files — `DesktopPrimitives.ts` even defines parallel raw buttons). | **High (P1)** |
| **5. Deterministic 9-layer `@layer oa.*` CSS cascade** | `styles/layers.css` declares `@layer oa.reset, oa.tokens, oa.themes, oa.primitives, oa.ai, oa.composer, oa.workbench, oa.utilities, oa.overrides;`, **but zero stylesheets put rules inside any `oa.*` layer!** Only `7` files use `@layer` at all — and they use Tailwind's `@layer base`, `@layer theme`, and `@layer components`. The other `12` stylesheets (`ai-elements.css`, `color-themes.css`, `desktop-kit.css`, `ide-workbench.css`, `oa-composer.css`, `sidebar.css`, `tailwind-utilities.css`, etc.) are completely unlayered, and `ide-workbench.css` relies on `10` `!important` overrides. | **High (P0)** |
| **6. Route-only CSS stays in `apps/web/`, not `packages/ui/`** | **`3` route-only stylesheets (`1,909` lines)** remain inside `packages/ui/styles/`: `home-countdown.css` (`544`L), `login.css` (`346`L), and `public-projects.css` (`1,016`L). | **Medium (P1)** |
| **7. Wire `@openagentsinc/ui/dom` polish guards (`outsidePressGuard`, `spinnerEpoch`, `scrollFadeMask`, `codeTokenizerPort`)** | Implemented and unit-tested (`dom-utilities.test.ts`), **but have `0` call sites** anywhere in `packages/ui/src/` or `apps/`. `Popover`, `Menu`, `Dialog`, `ModelPicker`, `Indicator`, `CodeBlock`, and `DiffView` do not use them yet. | **Medium (P2)** |
| **8. `@openagentsinc/ui/icons` includes `file-icons.ts` & `brand-marks.ts`** | Only `Icon.ts` exists (`src/icons/index.ts` is 1 line). OpenAgents & Google SVG marks are copy-pasted in `apps/web/src/client/pages/LoginPage.ts` and `apps/web/src/client/bare/views/authAndHomeViews.ts`. | **Medium (P2)** |
| **9. Strict subpath encapsulation (no wildcard deep imports)** | `packages/ui/package.json` still exposes `"./*.ts": "./src/*.ts"`, `"./*": "./src/*.ts"`, and `"./styles/*": "./styles/*.css"`, allowing `apps/web/` to bypass every subpath barrel (`148` deep imports). | **High (P0)** |
| **10. Standalone build, packaging, showcase, and package-local test suite** | `package.json` is `"private": true` with no `build`/`pack:check`/`dev` scripts, no `tsconfig.build.json`, no `vite.config.ts`, no `LICENSE`, no `showcase/` (all `4` `Ui*.ts` pages remain in `apps/web/src/client/pages/`), and only `2` test files (`215`L) while `38+` UI/Play tests remain in `apps/web/src/tests/`. | **Medium (P2)** |

### 2.3 Detailed CSS Audit of `packages/ui/styles/`

| Stylesheet | Lines | Hardcoded Hex Literals | `!important` | Current `@layer` | Audit Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| `layers.css` | 2 | 0 | 0 | `oa.reset..oa.overrides` | Declared, **unused by any file** |
| `base.css` | 108 | 0 | 0 | `@layer base` | Migrate to `@layer oa.reset` |
| `globals.css` | 49 | 0 | 0 | `@layer base` | Migrate to `@layer oa.reset` |
| `variables-primitive.css` | 314 | 155 | 0 | `@layer theme` | Expected raw palette ramp; move to `@layer oa.tokens` |
| `variables-semantic.css` | 624 | 37 | 0 | `@layer theme` | Move to `@layer oa.tokens` |
| `variables-components.css` | 253 | 28 | 0 | `@layer theme` | Move to `@layer oa.tokens` |
| `color-themes.css` | 1,008 | 501 | 0 | **None (unlayered)** | Expected theme definitions; wrap in `@layer oa.themes` |
| `components.css` | 5,079 | 2 | 0 | `@layer components` | Wrap in `@layer oa.primitives`, eliminate 2 stray hexes |
| `ai-elements.css` | 1,652 | 53 | 0 | **None (unlayered)** | Wrap in `@layer oa.ai`, replace 53 hardcoded hexes with semantic tokens |
| `oa-composer.css` | 2,226 | 15 | 0 | **None (unlayered)** | Wrap in `@layer oa.composer`, replace 15 hexes |
| `sidebar.css` | 938 | 20 | 0 | **None (unlayered)** | Wrap in `@layer oa.workbench`, replace 20 hexes |
| `ide-workbench.css` | 462 | 1 | 10 | **None (unlayered)** | Wrap in `@layer oa.workbench`, eliminate `10` `!important` |
| `desktop-kit.css` | 2,008 | 177 | 0 | **None (unlayered)** | Wrap in `@layer oa.workbench`, replace `177` hardcoded hexes (currently drifts from non-default themes!) |
| `desktop-chrome.css` | 65 | 0 | 0 | `@layer base` + unlayered | Wrap in `@layer oa.workbench` |
| `tailwind-utilities.css` | 1,267 | 0 | 0 | **None (unlayered)** | Wrap in `@layer oa.utilities` |
| `home-countdown.css` | 544 | 32 | 0 | **None** | **Move out** to `apps/web/src/styles/` (`@layer oa.overrides`) |
| `login.css` | 346 | 51 | 0 | **None** | **Move out** to `apps/web/src/styles/` (`@layer oa.overrides`) |
| `public-projects.css` | 1,016 | 44 | 0 | **None** | **Move out** to `apps/web/src/styles/` (`@layer oa.overrides`) |
| `index.css` / `bare.css` / `mobile.css` | 44 | 0 | 0 | — | Entry bundles exist, **imported by zero apps** today! |

> [!WARNING]
> **`desktop-kit.css` (`177` hex literals) and `ai-elements.css` (`53` hex literals)** still hardcode raw colors outside `@layer oa.themes`. Switching workspace themes (e.g., `light`, `light-high-contrast`, `dark-midnight`) can exhibit contrast regressions in Desktop Kit and AI element surfaces until those literals are tokenized.

### 2.4 Direct `fetch()` Calls Inside `packages/ui/src/`

These `5` component files currently bake concrete OpenAgents HTTP routes into `@openagentsinc/ui` instead of accepting typed Effect `Command` / port callbacks:

1. `packages/ui/src/TerminalWorkspace.ts` (`L140`, `L162`, `L207`, `L251`, `L267` → `/api/terminal/sessions*`)
2. `packages/ui/src/TerminalMount.ts` (`L109`, `L181` → `/api/terminal/sessions/:id/stream`)
3. `packages/ui/src/PreviewPane.ts` (`L153`, `L196`, `L243` → `/api/preview/*`)
4. `packages/ui/src/ai/McpAppFrame.ts` (`L117` → `fetch(fetchUrl)`)
5. `packages/ui/src/ai/OAComposer.ts` (`L347` → `/api/sessions/:id/uploads`, `L454` → `/api/web/fetch`)

*(Note: `packages/ui/src/terminal/ghostty/runtime.ts:50-51` fetches its own bundled `.wasm` asset URLs, which is acceptable inside the isolated `@openagentsinc/ui/terminal` subpath.)*

---

## 3. Exhaustive Monorepo UI Surface Audit

### 3.1 `apps/web/` — Full Web App (`App.ts`), BareApp (`BareApp.ts`), & Mobile (`entry.mobile.ts`)

#### What Is Already Working Well
- **`107/107` files in `apps/web/src/client/` pass `check-ui-only.mjs`** with **`0` raw `h.button`/`h.input`/`h.textarea`/`h.select` controls**, **`0` forbidden Tailwind palettes**, and **`0` third-party brand leaks**.
- **`30/31` files in `apps/web/src/client/components/`** and **`15/15` files in `apps/web/src/client/pages/`** import from `@openagentsinc/ui`. (The sole exception, `PublicProjectGraph3d.ts` `716`L, is intentionally a `@openagentsinc/effect-3d` WebGPU canvas widget.)
- All `3` HTML entrypoints (`apps/web/index.html`, `apps/web/bare.html`, `apps/web/mobile.html`) correctly initialize `data-theme="dark" data-color-theme="institute-noir"` and `#09090a`.

#### Concrete Gaps Blocking 100% Adoption in `apps/web/`

1. **Zero Subpath Barrel Adoption (`202` imports bypass clean subpaths):**
   - `54` imports use the monolithic root barrel `from "@openagentsinc/ui"` (pulling `OAComposer` + ProseMirror + Workbench + Desktop Kit).
   - `148` imports reach directly into private file paths via the wildcard export (`@openagentsinc/ui/Button.ts` ×10, `Theme.ts` ×10, `Icon.ts` ×9, `ai/OAComposer.ts` ×8, `Select.ts` ×7, `terminal/ghostty/*.ts` ×4, `ai/composer/prosemirror/plugins/*.ts` ×10, etc.).
   - **`0` files in `apps/web/`** import `@openagentsinc/ui/primitives`, `/ai`, `/contracts`, `/tokens`, `/icons`, `/dom`, `/composer`, `/composer/prosemirror`, `/workbench`, or `/terminal`.
2. **All `3` CSS Entrypoints Bypass `@openagentsinc/ui/styles/{index,bare,mobile}.css` & Leak Desktop Styles Into Mobile:**
   - `apps/web/src/styles.css` (`20`L) manually imports `17` individual `@openagentsinc/ui/styles/*.css` files instead of `@openagentsinc/ui/styles/index.css` (skipping `layers.css`) and still carries a stale `@source "../../../apps/desktop/src/renderer";` directive (directory was deleted in `#14278`).
   - `apps/web/src/styles.bare.css` (`2,985`L) manually imports `13` individual CSS files, carries the same stale `@source "../../../apps/desktop/src/renderer";`, skips `layers.css`, and holds **`2,960+` lines of bespoke BareApp layout/component CSS** outside `packages/ui/`.
   - `apps/web/src/styles.mobile-bare.css` (`175`L) starts with **`@import "./styles.bare.css";`** — completely bypassing `@openagentsinc/ui/styles/mobile.css` and shipping `ide-workbench.css`, `desktop-chrome.css`, `login.css`, and `2,985` lines of desktop bare CSS into every iOS and Android APK/IPA bundle!
3. **`12` Pure Components + `4` Showcase Pages (`6,527` LOC) Still Live in `apps/web/src/client/` Instead of `packages/ui/`:**
   - Pure AI components still in `apps/web/src/client/components/`: `ApprovalCard.ts` (`246`L), `ErrorBanner.ts` (`129`L), `MessageRow.ts` (`560`L), `TodosPanel.ts` (`24`L), `Transcript.ts` (`264`L), `UsageStrip.ts` (`207`L).
   - Pure Workbench components still in `apps/web/src/client/components/`: `MruThreadSwitcher.ts` (`182`L), `ProjectArtifactViewer.ts` (`360`L), `ProjectConnectorsPanel.ts` (`909`L), `ProjectTriageCard.ts` (`504`L), plus pure dock chrome inside `DesktopIdeWorkbench.ts` (`3,747`L).
   - All `4` design-system showcase pages still in `apps/web/src/client/pages/`: `UiShowcase.ts` (`857`L), `UiComposerPage.ts` (`305`L), `UiDesktopKitPage.ts` (`1,113`L), `UiSidebarShowcase.ts` (`606`L).
4. **Two Divergent Client Shells (`App.ts` vs. `BareApp.ts`):**
   - `App.ts` (`7,339`L) powers Web, while `BareApp.ts` (`345`L) + `bare/views/*` (`5,327`L across `6` view files) powers Desktop & Mobile.
   - `BareApp`'s `mainShellView.ts` (`1,269`L) does **not** use `@openagentsinc/ui/composer` (`OAComposer` + `textareaAdapter`), `Transcript`, `MessageRow`, or `ApprovalCard` — it hand-assembles a separate composer on raw `Textarea` (`L1113`), duplicating composer UX, attachment tray logic, and message rendering.
5. **Duplicated Inline Brand SVGs & Inline Styles:**
   - `LoginPage.ts` (`L160-L210`) and `bare/views/authAndHomeViews.ts` (`L39-L89`) copy-paste identical OpenAgents mark & Google OAuth SVG markup with `7` hardcoded hex colors each.
   - `11` files in `apps/web/src/client/` contain `15` inline `.style()` / `style:` directives (mostly dynamic width/height/progress bars in `SettingsPage.ts` ×4 and `bare/views/localModelsView.ts` ×2; should use CSS custom properties where feasible).
6. **Server-Emitted Inline HTML (`apps/web/src/server/apiRoutes.ts` & `packages/shared/src/mcp-apps.ts`):**
   - `apps/web/src/server/apiRoutes.ts:1162-1190` renders a hand-coded GitHub OAuth return HTML page using hardcoded `#000` / `#0a0a0a` / `#262626` / `#ededed` instead of Institute Noir `#09090a` tokens.
   - `packages/shared/src/mcp-apps.ts:176-218` embeds `CONTROL_PLANE_STATUS_APP_HTML` with inline CSS instead of sharing a token-backed MCP app document wrapper from `@openagentsinc/ui`.

---

### 3.2 `apps/desktop/` — Electron Desktop

#### What Is Already Working Well
- **Thin-wrapper renderer cleanup landed (`#14278`):** `apps/desktop/src/renderer/` (old `main.ts` + `electron.css`) is **completely deleted**. `apps/desktop/electron.vite.config.ts` builds only `main` and `preload`, and `apps/desktop/script/build.ts` copies `apps/web/dist/bare` directly as the offline `openagents://app/` snapshot (zero duplicate Vite/Tailwind renderer build).
- Synchronous `--oa-desktop-state=` bootstrap, `window.OpenAgentsDesktop` bridge (`packages/shared/src/electron-bridge.ts`), `DesktopHost.ts` in `apps/web/`, and `packages/ui/styles/desktop-chrome.css` are in place.
- Global Command Palette (`apps/desktop/src/main/windows/commandPalette.ts`) cleanly delegates to the in-app `@openagentsinc/ui` Command Palette via `OA_IPC.SHORTCUT` (`"command-palette"`).

#### Concrete Gaps Blocking 100% Adoption in `apps/desktop/`
1. **Duplicated Theme Color Table in `apps/desktop/src/main/windows/defaults.ts:28-75`:** Manually duplicates all `8` theme `{ id, polarity, backgroundColor, symbolColor }` records that already live in `packages/ui/src/Theme.ts` (`UI_COLOR_THEMES`). Any theme palette edit requires updating two places. (Should import a pure zero-DOM theme token table from `@openagentsinc/ui/tokens` or `@openagentsinc/shared`.)
2. **Unused Workspace Dependency:** `apps/desktop/package.json:30` declares `"@openagentsinc/ui": "workspace:*"` with **zero imports** in `apps/desktop/src/` — either wire `defaults.ts` + sandboxed HTML shells to `@openagentsinc/ui/tokens` (recommended) or remove the dead dependency.
3. **Three Hand-Coded Inline HTML Templates with Drifted Surface Tokens:**
   - `apps/desktop/src/main/auth.ts:62-70` (`OAUTH_HTML_DONE`: `#09090a` / `#f4f4f5` / `#a1a1aa` inline styles)
   - `apps/desktop/src/main/mcp/mcpAppProtocol.ts:91-102` (`buildMcpAppFrameDocument`: hardcoded `#0b0b0c` / `#f3f2ee` instead of syncing active theme tokens)
   - `apps/desktop/src/main/artifacts/artifactProtocol.ts:141-155` (`ARTIFACT_REWRITER_WORKER_SOURCE`: hardcoded `#0b0b0c` / `#f3f2ee`)
4. **Live-Web Default & Unified Shell Not Yet Flipped:** `apps/desktop/src/main/windows/scheme.ts:60` gates live `https://openagents.com/app` behind `OA_DESKTOP_LIVE_WEB=1` and still boots the legacy `BareApp` snapshot (`openagents://app/index.html`) by default, keeping Desktop on the split `BareApp` UI instead of a unified `App` shell.

---

### 3.3 `apps/ios/` — iOS App

#### What Is Already Working Well
- **100% of user-facing product UI renders through `apps/web/dist/mobile` (`@openagentsinc/ui`)** inside `MobileWebViewController.swift` (`WKWebView` over `openagents://app/`), verified by `apps/ios/check.sh` (zero `.wasm`, zero `.metal`, zero legacy Coax GPU symbols).
- `apps/ios/Sources/RootView.swift` is a clean `23`-line wrapper around `MobileWebRootView`, and `MobileWebViewController.swift` matches Institute Noir `#09090a` (`surfaceNoirColor`).

#### Concrete Gaps Blocking 100% Adoption in `apps/ios/`
1. **Dead Legacy SwiftUI Theme & Third-Party Brand Mark (`apps/ios/Sources/Platform/Theme.swift`):** Defines `OATheme` with drifted pure-black `#000000` / `#0D0D0D` / `#161616` tokens AND an `AntigravityMark` SwiftUI `View` — **zero call sites anywhere in `apps/ios/Sources/`**. Delete `Theme.swift` (or trim to any needed non-UI utilities after verifying Xcode project references).
2. **Redundant Double `.background()` in `apps/ios/Sources/RootView.swift:18-19`:** Stacks `.background(Color.black.ignoresSafeArea())` right after Institute Noir `#09090a`. Remove the redundant `.background(Color.black...)`.
3. **Hardcoded Fallback Error Label (`MobileWebViewController.swift:343`):** Bare `UILabel` `"OpenAgents WebUI bundle missing."` (acceptable fatal-bundle fallback, just ensure it uses `surfaceNoirColor` + `#f3f2ee` ink).
4. **Mobile CSS Bundle Bloat:** `apps/ios/generate.sh` runs `pnpm --dir apps/web build:mobile`, which currently bundles `apps/web/src/styles.mobile-bare.css` → `./styles.bare.css` (including desktop `ide-workbench.css` + `desktop-chrome.css` + `login.css`) instead of `@openagentsinc/ui/styles/mobile.css`.

---

### 3.4 `apps/android/` — Android App

#### What Is Already Working Well
- **100% of user-facing product UI renders through `apps/web/dist/mobile` (`@openagentsinc/ui`)** inside `MainActivity.kt`'s full-screen `WebView` (`assets/WebUI/index.html`).
- `apps/android/app/src/main/res/values/colors.xml` matches Institute Noir (`oa_surface_noir = #09090A`, `oa_ink_primary = #F4F4F5`).
- `apps/android/build.sh` builds `pnpm --dir apps/web build:mobile`, stages into `assets/WebUI/`, and hard-fails if any `.wasm` file is present.

#### Concrete Gaps Blocking 100% Adoption in `apps/android/`
1. **Inherits Mobile CSS Bloat & Split `BareApp` Shell:** Same as iOS — migrating `apps/web/src/styles.mobile-bare.css` onto `@openagentsinc/ui/styles/mobile.css` and converging `BareApp` onto `@openagentsinc/ui/composer` + unified shell fixes both mobile platforms simultaneously.
2. **Minor Ink Token Drift (`colors.xml`):** `oa_ink_primary` is `#F4F4F5` while Institute Noir canonical ink in `packages/ui/src/Theme.ts` is `#F3F2EE`.

---

### 3.5 Auxiliary, Example, & Non-Game Coax Web Surfaces Across the Monorepo

Beyond the 4 core apps, our full repo scan for `.html`, `.css`, `.tsx`, `.jsx`, `.swift`, and `.kt` files identified every remaining UI surface in the repository:

| Surface | Files | Current Stack | `@openagentsinc/ui` Usage | Disposition Recommendation |
| --- | --- | --- | --- | --- |
| **`apps/web/examples/mcp/react-app/`** | `8` files (`App.tsx` `387`L, `styles.css` `249`L with `34` hexes) | React 19 + Vite + bespoke CSS | **0%** | **Explicit External-Framework Sample:** Document clearly as an external React MCP host example (not an OpenAgents product surface), OR import `@openagentsinc/ui/styles/tokens.css` so its visual tokens match Institute Noir. |
| **`packages/effect-3d/examples/`** | `4` `.html` + `6` `.tsx` (`grid-hud`, `hud-showcase`, `render-graph`, `index`) | `@openagentsinc/effect-3d` JSX + inline `<style>` (`#000000`, `#303034`) | **0%** | **Token-Align Examples:** Import `@openagentsinc/ui/styles/tokens.css` / `base.css` (or `Button`/`Surface` for `controlsHostEl` in `grid-hud.tsx`) so 3D demos share OpenAgents typography & tokens. |
| **`metaverse/web/` — Non-Game Pages (`45` HTML files)** | `23` `nip/*`, `13` `projects/*`, `2` `docs/*`, `1` `coax/changelog`, `2` root/`404`, `1` `create-world`, `1` `og`, `1` `.dev/nostr`, `1` `render-fixtures` | Coax WebGPU `<canvas id="coaxial">` + `/coaxial/host.js` + inline `#000` fallback CSS | **0%** | **Policy Decision Needed (from `2026-12-02-frontend-coax-and-legacy-cleanup-audit.md`):** These `45` non-game pages (`coax/changelog`, `docs/connect-a-pylon`, `docs/limits`, `nip/*`, `projects/*`) sit under `metaverse/web/` despite not being Game Engine worlds. To hit 100% `@openagentsinc/ui` outside the Game Engine, migrate active documentation/changelog/NIP/project pages to `apps/web/` (using `@openagentsinc/ui`) or retire/move static content to `openagents.com` / `docs/`. |
| **`bitcoin/explorer/index.html`** | `1` HTML (+ Coax Wasm host) | Coax WebGPU `<canvas id="coaxial">` (`#040507`) | **0%** | **Migrate or Scope:** If Bitcoin Explorer remains a standalone developer/node tool, either rebuild its UI in `apps/web/` using `@openagentsinc/ui` (over `/api/v1/tip`) or explicitly mark it as a Coax protocol showcase outside the product UI scope. |
| **`psionic/web/book-search/index.html`** | `1` HTML (`#fff` / `#111` unstyled `<form>`) | Vanilla HTML + `search.wasm` | **0%** | **Minimal Token Alignment or Archive:** Test harness for Psionic Ch. 59. Either style with `@openagentsinc/ui/styles/tokens.css` (or convert to an `apps/web/` route) or keep explicitly marked as a book chapter fixture. |
| **`coax/web/unlock/experimental/index.html` & `coax/web/project/`** | `1` HTML + Coax/TS unlock gate & landing scripts | Vanilla HTML/CSS (`#090a0b`) + Coax Wasm | **0%** | **Retire or Migrate:** Legacy Coax public gate / landing experiments. Verify if still deployed; if active, port the UI shell onto `@openagentsinc/ui`, otherwise archive/remove. |
| **`metaverse/{engine,worlds,everglade,gamebuilder,rules}` + `58` game HTML files in `metaverse/web/{realms,demos,metaverse}` + `metaverse/gamebuilder/web/` (`8` HTML)** | Game Engine + WebGPU worlds | Coax / WebGPU | **Exempt by Policy** | **Keep on Coax/WebGPU (`#14260`, `#14277`).** Clean up stale `docs/gamebuilder/claude-ui-spec/tokens.css` if unused. |
| **Test Fixtures (`coax/tests/*.html`, `nostr/coax-nostr/*/*.html`, `metaverse/*/tests/*.html`)** | `13` HTML files | Minimal harness fixtures | **N/A** | **Keep as headless test fixtures.** |

---

## 4. Guardrail & CI Enforcement Gaps

Right now, automated checks give a **false green** on several `@openagentsinc/ui` invariants:

1. **`apps/web/scripts/check-ui-only.mjs` gaps:**
   - Only audits `apps/web/src/client/**/*.ts` — does **not** audit `packages/ui/src/ai/`, `packages/ui/src/workbench/`, or `packages/ui/src/desktop-kit/` (missing all `218` raw HTML control calls outside `primitives/`).
   - Audits `["index.html", "desktop.html", "mobile.html"]` — **`desktop.html` does not exist** while **`bare.html` is completely unaudited**!
   - Does not check `apps/desktop/src/` or `apps/ios/Sources/` for branding leaks (`AntigravityMark` in `apps/ios/Sources/Platform/Theme.swift` went undetected).
   - Does not enforce subpath imports (`@openagentsinc/ui/primitives`, etc.) or forbid deep `@openagentsinc/ui/*.ts` wildcard imports.
2. **`packages/ui/tests/bundle-boundaries.test.ts` blind spots:**
   - Excludes `src/index.ts` and `src/ai/index.ts` from the ProseMirror boundary assertion because `ai/index.ts` currently leaks `OAComposer.ts` → `prosemirror-*`.
   - Does not assert zero `fetch()` / `localStorage` calls outside allowed ports.
   - Does not assert that every CSS file imported by `index.css`/`bare.css`/`mobile.css` wraps its rules in a declared `@layer oa.*` layer.
3. **`apps/web/scripts/check-architecture.mjs`:**
   - Resolves `@openagentsinc/ui/*` straight into `packages/ui/src/*` rather than validating against `packages/ui/package.json` explicit `exports`.
   - Still allows `packages/ui/src/` to import arbitrary `@openagentsinc/shared/*` modules (including `workspace-flags.ts`).

---

## 5. Actionable Roadmap to 100% `@openagentsinc/ui` Adoption

To reach **100% `@openagentsinc/ui` adoption across all product UI surfaces** (and make `@openagentsinc/ui` a genuinely clean, publishable, zero-leak design system), execute these 5 ordered waves:

### Wave P0 — Lock Package Boundaries, CSS Cascade Layers, & Mobile Bundle Budget (Highest Impact)
1. **Isolate ProseMirror cleanly:** Remove `export * from "./OAComposer.ts"` from `packages/ui/src/ai/index.ts` (and root `src/index.ts`), or split `OAComposer` into a textarea-default core in `@openagentsinc/ui/composer` and a ProseMirror adapter in `@openagentsinc/ui/composer/prosemirror`. Add `src/index.ts` and `src/ai/index.ts` to the zero-ProseMirror test in `packages/ui/tests/bundle-boundaries.test.ts`.
2. **Actually wrap stylesheets in `@layer oa.*`:** Move every stylesheet in `packages/ui/styles/` into its designated `@layer oa.{reset,tokens,themes,primitives,ai,composer,workbench,utilities}` block, eliminate the `10` `!important` rules in `ide-workbench.css`, and tokenize the `177` hardcoded hexes in `desktop-kit.css` and `53` in `ai-elements.css`.
3. **Move route-only CSS out of `packages/ui/`:** Move `home-countdown.css`, `login.css`, and `public-projects.css` (`1,909`L) into `apps/web/src/styles/` under `@layer oa.overrides`.
4. **Wire `apps/web/` CSS entrypoints to `@openagentsinc/ui/styles/{index,bare,mobile}.css`:**
   - Replace manual `@import` lists in `apps/web/src/styles.css`, `styles.bare.css`, and `styles.mobile-bare.css` with the canonical `@openagentsinc/ui/styles/{index,bare,mobile}.css` entrypoints.
   - Remove the stale `@source "../../../apps/desktop/src/renderer";` line from `styles.css` and `styles.bare.css`.
   - Break `styles.mobile-bare.css`'s `@import "./styles.bare.css"` dependency so iOS and Android stop shipping desktop `ide-workbench.css` and `desktop-chrome.css`.
5. **Migrate `apps/web/` imports to clean subpaths & remove wildcard exports:** Rewrite all `54` root barrel imports and `148` deep `@openagentsinc/ui/*.ts` imports across `apps/web/` to explicit subpaths (`@openagentsinc/ui/{contracts,tokens,icons,dom,primitives,ai,composer,composer/prosemirror,workbench,desktop-kit,terminal}`), then remove `"./*": "./src/*.ts"` and `"./*.ts": "./src/*.ts"` from `packages/ui/package.json`.

### Wave P1 — Complete `packages/ui/` Internal Purity & Promote the `12` Pure Components
1. **Eliminate `218` raw HTML controls outside `primitives/`:** Refactor the `37` non-primitive files in `packages/ui/src/` (`ai/`, `workbench/`, `desktop-kit/`) to compose `Button`, `Input`, `Textarea`, `Select`, `Switch`, and `Checkbox` from `primitives/` (retire duplicate `DesktopPrimitives.ts` raw buttons). Extend `check-ui-only.mjs` to enforce this across `packages/ui/src/{ai,workbench,desktop-kit}/` and fix `bare.html` scanning.
2. **Invert `fetch()` & `localStorage` into typed ports/callbacks:** Remove direct `/api/*` `fetch()` calls from `TerminalWorkspace.ts`, `TerminalMount.ts`, `PreviewPane.ts`, `ai/McpAppFrame.ts`, and `ai/OAComposer.ts` (`5` files); pass Effect `Command` / callback props from `apps/web/`. Make `Theme.ts` and `ModelPicker.ts` accept optional storage adapters.
3. **Invert `@openagentsinc/shared` UI contracts (`31` modules → `@openagentsinc/ui/contracts`):** Move pure UI view-model schemas and string helpers into `packages/ui/src/contracts/*` (re-exporting from `packages/shared/src/*` for backward compatibility) and replace `ENABLE_WEB_EXTENDED_WORKSPACE_UI` in `controlsBar.ts` with an explicit prop.
4. **Promote the `12` pure components (`4,500+`L) from `apps/web/src/client/components/` into `packages/ui/`:**
   - To `@openagentsinc/ui/ai`: `ApprovalCard`, `ErrorBanner`, `MessageRow`, `TodosPanel`, `Transcript`, `UsageStrip`.
   - To `@openagentsinc/ui/workbench`: `MruThreadSwitcher`, `ProjectArtifactViewer`, `ProjectConnectorsPanel`, `ProjectTriageCard`, and pure `IdeDockChrome` extracted from `DesktopIdeWorkbench`.
5. **Add `@openagentsinc/ui/icons/brand-marks.ts`:** Extract the duplicated OpenAgents logo & Google OAuth SVG marks from `LoginPage.ts` and `bare/views/authAndHomeViews.ts`.

### Wave P2 — Unify `App.ts` + `BareApp.ts` & Eliminate `2,985`L Bespoke `styles.bare.css`
1. **Adopt `@openagentsinc/ui/composer` (`OAComposer` + `textareaAdapter`), `Transcript`, `MessageRow`, and `ApprovalCard` in `BareApp`** (`apps/web/src/client/bare/views/mainShellView.ts`), retiring the parallel raw-`Textarea` composer.
2. **Extract reusable bare-layout styles into `packages/ui/styles/`** (`@layer oa.workbench`) and shrink `apps/web/src/styles.bare.css` from `2,985`L down to thin host overrides (`< 200`L).
3. **Converge `App.ts` and `BareApp.ts`** into one canonical Effect UI client shell adapting to `browser`, `electron`, `ios`, and `android` via `DesktopHost` / `MobileHost` layers (Phase 3 of [docs/desktop/2026-12-02-thin-electron-web-wrapper-spec.md](../desktop/2026-12-02-thin-electron-web-wrapper-spec.md)), enabling live `https://openagents.com/app` wrapping with `openagents://app/` offline fallback by default in Electron.

### Wave P3 — Close Desktop, Mobile, & Server Native-Chrome Token Drift
1. **Single source of truth for theme window chrome (`apps/desktop/`):** Replace hardcoded `DESKTOP_THEME_WINDOW_COLORS` in `apps/desktop/src/main/windows/defaults.ts` with an import of `UI_COLOR_THEMES` (pure zero-DOM data) from `@openagentsinc/ui/tokens`.
2. **Shared token-backed HTML document wrapper (`@openagentsinc/ui/contracts` or `/tokens`):** Replace the `5` hand-coded inline HTML templates in `apps/desktop/src/main/{auth.ts,mcp/mcpAppProtocol.ts,artifacts/artifactProtocol.ts}`, `apps/web/src/server/apiRoutes.ts`, and `packages/shared/src/mcp-apps.ts` with one helper emitting canonical Institute Noir / active-theme CSS variables.
3. **Clean up iOS & Android shell drift:**
   - Delete dead `apps/ios/Sources/Platform/Theme.swift` (unused `#000000` `OATheme` + `AntigravityMark`) and redundant `.background(Color.black)` in `apps/ios/Sources/RootView.swift`.
   - Align `oa_ink_primary` in `apps/android/app/src/main/res/values/colors.xml` from `#F4F4F5` to `#F3F2EE`.
4. **Wire up the `4` unused `@openagentsinc/ui/dom` utilities:**
   - `outsidePressGuard` into `Popover`, `Menu`, `Dialog`, `ContextMenu`, `ModelPicker`.
   - `spinnerEpoch` into `App`/`BareApp` bootstrap + `Indicator` CSS animation delay.
   - `scrollFadeMask` into `ScrollArea`, `Sidebar`, `Tabs`, and `Transcript`.
   - `CodeTokenizerPort` into `CodeBlock`, `DiffView`, and `ai/composer/syntaxTokenizer.ts`.

### Wave P4 — Package Polish, Showcase, Tests, & Non-Game Web Surface Cleanup
1. **Make `@openagentsinc/ui` independently buildable & testable:** Add `tsconfig.build.json`, `vite.config.ts`, `LICENSE`, `build` + `pack:check` scripts, and move the `4` `Ui*.ts` showcase pages (`2,881`L) + pure component tests from `apps/web/` into `packages/ui/{showcase,tests}/`.
2. **Resolve auxiliary & non-game web surfaces:**
   - Token-align `packages/effect-3d/examples/` (and optionally `apps/web/examples/mcp/react-app/`) via `@openagentsinc/ui/styles/tokens.css`.
   - Execute owner disposition on the `45` non-game Coax HTML pages in `metaverse/web/{nip,projects,docs,coax}` plus `bitcoin/explorer/index.html`, `psionic/web/book-search/index.html`, and `coax/web/{unlock,project}/` — migrate active user-facing pages onto `@openagentsinc/ui` in `apps/web/` and archive/retire legacy fixtures so **100% of non-game UI in the monorepo runs on `@openagentsinc/ui`**.

---

## 6. Definition of "100% `@openagentsinc/ui`" (Verification Checklist)

We can declare **100% monorepo product UI adoption** when every check below passes simultaneously:

- [ ] `pnpm --dir packages/ui check && pnpm --dir packages/ui test && pnpm --dir packages/ui build` passes with zero warnings, and `bundle-boundaries.test.ts` covers `src/index.ts` and `src/ai/index.ts` for zero `.wasm` and zero `prosemirror-*`.
- [ ] `rg 'from "@openagentsinc/ui/[^"]+\.ts"' apps/` returns **0 matches** (100% subpath barrel imports; wildcard `"./*"` export removed from `packages/ui/package.json`).
- [ ] `rg '\bh\.(button|input|textarea|select)\b' apps/web/src/client packages/ui/src/ai packages/ui/src/desktop-kit packages/ui/src/workbench` returns **0 matches** (enforced by `check-ui-only.mjs` including `bare.html`).
- [ ] `rg '\bfetch\s*\(' packages/ui/src/ --glob '!terminal/ghostty/**'` returns **0 matches**.
- [ ] Every stylesheet in `packages/ui/styles/` belongs to a declared `@layer oa.*` layer (`0` unlayered rules, `0` `!important`, `0` route-only stylesheets inside `packages/ui/styles/`), and `apps/web/src/styles{,.bare,.mobile-bare}.css` import `@openagentsinc/ui/styles/{index,bare,mobile}.css` directly.
- [ ] `apps/web/src/client/` contains **0** of the `12` promoted pure components or `4` showcase pages, and `BareApp` shares `OAComposer`, `Transcript`, and `MessageRow` with `App`.
- [ ] `apps/desktop/src/main/windows/defaults.ts` imports `UI_COLOR_THEMES` directly (zero duplicated theme table); `apps/ios/Sources/Platform/Theme.swift` is deleted; all `5` inline HTML templates use the shared `@openagentsinc/ui` token shell helper.
- [ ] All `45` non-game pages under `metaverse/web/` plus `bitcoin/explorer`, `psionic/web/book-search`, and `coax/web/{unlock,project}` are either migrated to `apps/web/` (`@openagentsinc/ui`) or explicitly retired/archived, leaving Coax UI strictly inside the Game Engine (`metaverse/`).
