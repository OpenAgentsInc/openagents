# 05 — Takeaways for OpenAgents UI (`@openagentsinc/ui` & Desktop)

Having audited both **Cursor `3.31.15` (`@anysphere/ui`)** (see [docs/research/cursor/](../cursor/README.md)) and **Linear `1.32.8` (`Orbiter`)**, we now have a crystal-clear side-by-side blueprint for evolving OpenAgents' shared `@effect/ui` frontend (`web/src/ui/` → `@openagentsinc/ui` per [2026-12-02-openagentsinc-ui-package-spec.md](../../web/2026-12-02-openagentsinc-ui-package-spec.md)) and Electron Desktop shell (`apps/desktop/`).

---

## 1. Three-Way Architecture Comparison: Linear vs. Cursor vs. OpenAgents

| Dimension | Linear `1.32.8` (**Orbiter**) | Cursor `3.31.15` (**`@anysphere/ui`**) | OpenAgents (**`@effect/ui`** / `web/`) |
| --- | --- | --- | --- |
| **Theme Model** | **Algorithmic CIE LCH** (`generateTheme(base, accent, contrast)`) + APCA (`> 38`) & WCAG (`4.5:1`) contrast solvers; `11` presets + `contrast: 90` HC twins; recursive `display: contents` sub-themes via `adoptedStyleSheets`. | Hybrid: static VS Code JSONs + `@anysphere/tokens` OKLCH palette & `color-mix()` ladders. | Static CSS custom property themes (Institute Noir default + Cursor-inspired themes). **Huge win to adopt algorithmic LCH/OKLCH derivation + APCA checks.** |
| **Styling System** | **StyleX** (`@layer reset, base, app.base, priority1..12`) + `150` CSS Modules; `1,137` `--*` tokens. | **StyleX** (`classPrefix: "ui-"`) + SCSS `@layer`s + `uiPackageCss`. | Pure CSS custom properties + modular CSS in `web/src/ui/`. **Keep zero-compiler CSS, adopt `@layer` discipline + `data-*` state contracts.** |
| **Electron Chrome** | `titleBarStyle: "hidden"`, `trafficLightPosition: {17, 12}`, **zero vibrancy** (opaque `#090909`/`#fff`), `--linear-desktop-state=` synchronous `argv` bootstrap, native macOS `haptics`/`force-press`/`swipe-navigation`. | macOS `vibrancy: "sidebar"` + translucent RGBA Glass washes + double-inset hairline rings. | Electron `apps/desktop/` (`electron-vite` + `electron-builder`). **Linear's opaque LCH + zero-flash `argv` state bootstrap + dynamic traffic light IPC is faster and cleaner than vibrancy.** |
| **Typography Micro-Craft** | `Inter Variable v4.1` with **`--font-weight-normal: 450`**, `Berkeley Mono v3.2`, non-Retina `round(up, .6875rem, 2px)` micro-font guard, `U+2B1C` emoji exclusion, `Linear Upright Emoji`. | Inter / SF Pro + optical tracking scale. | **Adopt `--font-weight-normal: 450` on variable sans + non-Retina `round(up)` micro-font guard immediately.** |
| **Hairline Precision** | `thinPixel` (`0.5px` on `>= 2dppx`, `1px` on `1x`) paired with contrast-bumped `*Thin` border tokens. | Double-inset `0.5px` / `1px` hairline rings. | **Adopt `thinPixel` + contrast-bumped Retina hairline tokens.** |
| **Hover & Cursor Feel** | Asymmetric hover (`0s` in / `0.15s` out), `18` Penner easing curves, native desktop `default` cursor on internal controls (`pointer` external links only). | Standard transitions + Glass hover halos. | **Adopt `0s` fade-in / `0.15s` fade-out and desktop cursor discipline.** |
| **Rich-Text Editor** | Direct **ProseMirror + Yjs** (`52` nodes, `12` marks, `50` plugins, `unsupported_*_node` fallbacks, `docDiffPlugin`, `agentChangesHighlight`). | **TipTap v3 + ProseMirror** (`18` extensions, `keeper` `EditorView` pooling, `< 1ms` history swap). | Direct **ProseMirror** (`web/src/ui/ai/composer/`). **We already share Linear's direct-ProseMirror foundation!** |
| **Agent Panel & Scroll** | `80ch` max-width, composer `8px` optical outset (`calc(inset - 16px)`), CSS Scroll-Driven Timelines (`scroll-timeline-name`), `data-agent-panel-hovered` isolation, `_mdStreamFadeIn`. | Dynamic Island `PromptInput`, hunk-backed diffs, `ContextUsageTray`, queued/steered trays. | **Combine Linear's `80ch` + composer outset + CSS Scroll Timelines with Cursor's `PromptInput` / diff / steering primitives.** |

---

## 2. Ten High-Leverage Linear Patterns to Adopt in OpenAgents

1. **Perceptual LCH/OKLCH Theme Derivation + APCA Contrast Guard (`web/src/ui/theme/`):**
   Instead of hand-maintaining 80+ hex values per theme (Institute Noir, Light, Midnight, High Contrast), generate elevation surfaces, borders, alpha borders, status tints, and shadows from `{ base, accent, contrast }` with an APCA `> 38` / WCAG `4.5:1` contrast solver—and auto-generate a `contrast: 90` High-Contrast twin for every theme.
2. **Retina `0.5px` `thinPixel` + Contrast-Bumped `*Thin` Borders:**
   On `>= 2dppx` displays, set `--thin-pixel: 0.5px` and bump border lightness slightly (`+2L` to `+5L` in dark mode) so hairlines look razor-sharp without disappearing.
3. **`--font-weight-normal: 450` + Non-Retina `round(up, 0.6875rem, 2px)` Guard:**
   Use weight `450` for normal body copy in variable sans-serif fonts on dark themes so antialiased glyphs have crisp optical stroke weight, and round `11px` micro labels up to `12px` on `1x` monitors via CSS `round(up, ...)`.
4. **Asymmetric Hover Transitions (`0s` In / `150ms` Out) & Native Desktop Cursors:**
   Instant snap-on hover (`--speed-highlight-fade-in: 0s`) with smooth `150ms` decay (`--speed-highlight-fade-out: 0.15s`) makes lists and toolbars feel noticeably faster; using `cursor: default` for internal app controls (and `cursor: pointer` only for external links) makes Electron Desktop feel genuinely native.
5. **Optical Composer Outset Alignment (`80ch` + `calc(inset - 16px)`):**
   Keep agent transcript prose at `max-width: 80ch` and outset the composer card by `calc(var(--panel-inset) - var(--composer-padding))` so the composer's text cursor aligns vertically with transcript messages above it.
6. **Native CSS Scroll-Driven Timelines for Fade Masks:**
   Replace JS `onScroll` shadow/fade state with `scroll-timeline-name` + `timeline-scope` for both the chat transcript viewport and horizontally scrollable tables/code blocks.
7. **`display: contents` Scoped Sub-Themes via `adoptedStyleSheets`:**
   For nested surfaces (Sidebar, Popovers, Menus, Selected Cards), inject scoped `.theme-scope-<hash>` rules into a shared `CSSStyleSheet` and wrap children in `<div style="display: contents">`—zero extra layout boxes, zero inline-style DOM bloat.
8. **Declarative `data-*` State Contracts (`data-menu-open`, `data-selected` vs. `data-focused`, `data-cramped`, `data-list-row`):**
   Separate `data-selected` from `data-focused` in virtualized thread/session lists, stamp `data-menu-open` on menu triggers for `:has()` parent coordination, and use `ResizeObserver` over `[data-list-row]` for jitter-free popover widths.
9. **ProseMirror Craft Upgrades (`atomic-node-fake-cursor`, `codeTripleClick`, `unsupported_*_node`, `agentChangesHighlight`):**
   Add forward-compatible unknown-node placeholders for persisted rich transcripts, line-scoped triple-click in code blocks, and live inline agent-edit highlights with `box-decoration-break: clone`.
10. **Electron Zero-Flash `--desktop-state=` `argv` Bootstrap & Rate-Limited Haptics (`apps/desktop/`):**
    Pass initial `nativeTheme` (`shouldUseHighContrastColors`, dark mode, persisted `backgroundColor`) synchronously via Electron `additionalArguments` (`process.argv`) to eliminate first-frame white/dark flashes, and expose dynamic `setWindowButtonPosition` IPC when toggling titlebar/tab chrome.

---

## 3. Four Parts of Linear's Stack to Explicitly Skip

1. **Skip StyleX build-time compiler & `priority1`–`priority12` hashed class generation:** OpenAgents' `@effect/ui` runs cleanly without a Babel/StyleX compiler pipeline; standard `@layer reset, tokens, base, components, utilities` + CSS custom properties delivers the same cascade guarantees with zero build-tool lock-in.
2. **Skip MobX (`observable.box` / `makeObservable`):** OpenAgents already standardizes on **Effect v4** (`SubscriptionRef`, `Stream`, `@effect/ui` reactive primitives) and `@opencode/sdk/effect`.
3. **Skip custom native C++/ObjC addons for Force Touch & Swipe Navigation in v1:** Focus Electron Desktop native polish on zero-flash startup, crisp opaque surfaces, dynamic traffic-light positioning, and keyboard-first speed before maintaining per-arch native `.node` binaries.
4. **Skip Yjs multi-user CRDT document collaboration in the coding-agent composer:** Single-author local/agent turns do not need CRDT overhead; keep our lightweight direct-ProseMirror composer fast and deterministic.
