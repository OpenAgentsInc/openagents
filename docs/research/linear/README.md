# Linear 1.32 & Orbiter Design System: UI Architecture Audit

Audited **2026-12-02** against the installed macOS Electron application and its live cached production web client on disk:

- **Desktop application bundle:** `/Applications/Linear.app` version **`1.32.8`** (`com.linear`, `@linear/desktop`, built with `pnpm@12.4.1`, `app.asar` containing `out/main/index.js` `852 KiB`, `out/preload/index.js` `16.1 KiB`, `out/preload/review-preview.js` `89.0 KiB`)
- **Native macOS Electron addons (`app.asar.unpacked`):** `@linear/desktop-force-press`, `@linear/desktop-haptics`, `@linear/desktop-swipe-navigation`
- **Cached production web client (`~/Library/Application Support/Linear/Cache/Cache_Data/`):**
  - Service Worker release revision: `d4367e8dc6c92733a5b67fe9f5888f9c4fc621dc` (`sw.js`)
  - Primary React/MobX application chunk: `startup-root.De7qLLlo.js` (`7.35 MB` decompressed / `2.21 MB` Brotli)
  - Entry, Orbiter theme engine & ProseMirror schema chunk: `startup-entry.DvUyLPRT.js` (`3.39 MB` decompressed / `912 KiB` Brotli)
  - Vendor chunks: `startup-entry-vendor.-BBpTA-s.js` (`1.07 MB`), `startup-root-vendor.CLL4PI7x.js` (`895 KiB`), `startup-boot-vendor.B-_aYz27.js` (`231 KiB`)
  - Master stylesheet: `style-jc1B44gP.css` (`773 KiB` decompressed / `166 KiB` Brotli)
  - Bundled variable fonts: `InterVariable.woff2?v=4.1` (`355 KiB`), `Berkeley-Mono-Variable.woff2?v=3.2`
  - Bundler runtime: Rolldown (`rolldown-runtime.sJBDdmOt.js`) + Vite asset hashing

> [!NOTE]
> **Scope of Wave 1 (UI Focus):** This initial corpus audits Linear's **UI architecture**—its internal **Orbiter** design system, perceptual CIE LCH theme generator, StyleX + CSS Modules stylesheet, Electron desktop chrome & native macOS addons, component DOM contracts, and custom ProseMirror + Yjs rich-text editor. Subsequent waves can extend this directory with Linear's sync engine, MobX object graph, GraphQL delta protocol, and coding-agent workbench backend.

---

## Main Findings

1. **Linear's entire color system is algorithmically generated in CIE LCH from three inputs (`base`, `accent`, `contrast`)—never hand-maintained per-token hex tables.**
   Inside Linear's internal **Orbiter** design system (`startup-entry.DvUyLPRT.js`), `generateTheme({ base, accent, contrast, sidebarInput?, colorFormat })` derives **87+ semantic color tokens**, **7 APCA-verified hue families**, **Retina-compensated `*Thin` borders**, and **contrast-scaled multi-layer shadows** in CIE LCH, emitting native `lch()`, `color(display-p3 ...)`, or `#rrggbb` strings based on a one-time `CSS.supports` check. Every theme recursively generates scoped sub-themes (`.elevatedTheme()`, `.subTheme()`, `.sidebarTheme()`, `.menuTheme()`, `.selectedTheme()`, `.focusTheme()`) injected into `document.adoptedStyleSheets` via `<div className="theme-provider-<hash>" style={{ display: "contents" }}>`.

2. **Both Linear and Cursor converged on StyleX (`priority1`–`priority12` `@layer`s) + CSS Modules, but Linear rejects macOS vibrancy/glass in favor of opaque LCH precision.**
   `style-jc1B44gP.css` (`773 KiB`) layers `@layer reset, base, app.base, priority1` through `priority12` alongside `150` CSS Module files and `1,137` unique CSS custom properties. Unlike Cursor's macOS `vibrancy: "sidebar"` translucent glass shell, `/Applications/Linear.app` uses `titleBarStyle: "hidden"`, `trafficLightPosition: { x: 17, y: 12 }` (dynamically movable via `setWindowButtonPosition`), and an opaque persisted `backgroundColor` (`#090909` dark / `#ffffff` light) for zero-flicker, zero-compositor-overhead rendering.

3. **Linear's "impossibly crisp" feel comes from a stack of deliberate micro-craft primitives.**
   - **Normal body weight is `450`**, not `400` (`--font-weight-normal: 450` on `Inter Variable v4.1`) to prevent dark-mode antialiasing from looking spindly.
   - **Subpixel Retina hairlines (`thinPixel`):** `0.5px` borders on `>= 2dppx` displays paired with higher-contrast `*Thin` border LCH tokens so `0.5px` strokes stay perceptually identical to `1px` strokes.
   - **Non-Retina DPI font rounding:** `@supports (font-size: round(up, 1rem, 1px))` bumps `11px` `micro` text up to `12px` on `1x` displays.
   - **Asymmetric hover timing:** `--speed-highlightFadeIn: 0s`, `--speed-highlightFadeOut: 0.15s` (instant snap-on, smooth fade-out).
   - **Native desktop cursor discipline:** `default` arrow cursor on internal buttons/links; `pointer` reserved exclusively for external URLs (`a[href*="//"]:not([href*=linear.app])`).
   - **Native macOS Taptic Engine & trackpad integration:** rate-limited (`50ms`) `performHapticFeedback`, Force Touch shortcuts (`@linear/desktop-force-press`), and two-finger swipe history (`@linear/desktop-swipe-navigation`).

4. **Linear's custom ProseMirror + Yjs editor is a `52`-node, `12`-mark, `50`-plugin universal document, code-review, and AI-agent surface.**
   Rather than wrapping TipTap, Linear builds directly on `prosemirror-model` / `prosemirror-view` + `Y.Doc`, including forward-compatible `unsupported_block_node` / `unsupported_inline_node` fallbacks, live `docDiffPlugin` + `agentChangesHighlight` diff bands, `120` `--editor-*` CSS tokens, CSS Scroll-Driven Timelines (`scroll-timeline-name: --agent-conversation-scroll`), and an `80ch` agent conversation panel whose composer outsets symmetrically (`calc(var(--agent-panel-content-inset-inline) - 16px)`) so input text aligns pixel-for-pixel with transcript text.

---

## UI Architecture Topology

```mermaid
flowchart TD
  subgraph Electron["/Applications/Linear.app (Electron 1.32.8)"]
    Main["out/main/index.js<br/>BrowserWindow (hidden titleBar, no vibrancy)<br/>trafficLightPosition {17, 12}<br/>--linear-desktop-state= argv bootstrap"]
    Addons["Native macOS Addons<br/>desktop-haptics (50ms cooldown)<br/>desktop-force-press<br/>desktop-swipe-navigation"]
    Preload["out/preload/index.js<br/>window.ElectronBridge (88 IPC channels)"]
    Main --> Addons
    Main --> Preload
  end

  subgraph Web["Linear Web Client (Rolldown + React + MobX)"]
    Boot["startup-boot.js<br/>Theme pre-hydration"]
    Orbiter["Orbiter Design System (startup-entry.js)<br/>CIE LCH generateTheme() + APCA/WCAG<br/>adoptedStyleSheets + display:contents scopes"]
    CSS["style-jc1B44gP.css (773 KiB)<br/>@layer reset,base,app.base,priority1..12<br/>StyleX (--sx-*) + 150 CSS Modules"]
    Editor["ProseMirror + Yjs Editor<br/>52 nodes, 12 marks, 50 plugins<br/>docDiffPlugin + agentChangesHighlight"]
    App["App Shell (startup-root.js)<br/>Sidebar, Virtual Lists, Cmd+K, Agent Panel"]
    Boot --> Orbiter
    Orbiter --> CSS
    Orbiter --> App
    Editor --> App
  end

  Preload <--> App
```

---

## Reading Order

1. **[01 — Color Schemes, LCH Theme Engine & Desktop Chrome](01-color-schemes-and-theme-engine.md):** CIE LCH / Display-P3 / sRGB math, APCA (`> 38`) and WCAG (`4.5:1`) contrast solvers, all `11` built-in themes + High-Contrast twins, the `87+` generated semantic tokens, recursive `display: contents` sub-themes, and Electron `BrowserWindow` + native macOS addon architecture.
2. **[02 — CSS Design Tokens, Cascade Layers & Verbatim Rules](02-css-tokens-and-verbatim-rules.md):** `@layer` cascade contract (`reset`, `base`, `app.base`, `priority1`–`priority12`), verbatim base stylesheets, `Inter Variable v4.1` (`font-weight: 450`) & `Berkeley Mono v3.2` typography, all `12` StyleX `defineVars` groups, `18` easing curves, asymmetric hover speeds, Scroll-Driven Timelines, and verbatim `@keyframes`.
3. **[03 — UI Components, Layout Shell & Orbiter Primitives](03-ui-components-layout-and-primitives.md):** `data-*` state attribute catalog (`291` `data-menu-open` selectors, `data-agent-panel-hovered`, `data-cramped`, `data-list-row`), `150` CSS Module inventory, Icon system with blur-gradient glow, Agent Conversation Panel & Composer geometry, `ResizeObserver` row-width measurement, virtualized list overscan, scrollbars, callouts, and inline chips.
4. **[04 — Rich-Text Editor & Interaction Engine](04-rich-text-editor-and-interaction-engine.md):** Complete `52`-node / `12`-mark ProseMirror schema, all `50` named ProseMirror plugins, `120` `--editor-*` CSS tokens, `docDiffPlugin` / `agentChangesHighlight` / streaming Markdown fade-in, plus Linear's keyboard-first, Command Menu, Force Touch, and Haptics interaction model.
5. **[05 — Takeaways for OpenAgents UI (`@openagentsinc/ui` & Desktop)](05-openagents-ui-takeaways.md):** Side-by-side comparison of **Linear (Orbiter)** vs. **Cursor (`@anysphere/ui`)** vs. **OpenAgents (`web/src/ui/` & `apps/desktop/`)**, with a prioritized adoption checklist and explicit non-goals.
