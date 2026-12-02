# 12 — `@anysphere/ui` Package Audit: Complete Inventory, On-Disk Locations, Architecture & Exports

Audited directly against installed macOS `/Applications/Cursor.app` **`3.31.15`** (commit `3eb8c13390837371c7c2f2013dc57fdbc802c750`, built `2026-11-20T19:25:18.309Z`, VS Code base `1.128.0`, distro `d5c0e77a0214208f36b56d42e8e787de88d02ea4`).

> [!IMPORTANT]
> **How `@anysphere/ui` is packaged on disk:** Unlike native Node addons (such as `@anysphere/policy-watcher`, `@anysphere/file-service`, or `@anysphere/tree-chunk-napi`), **`@anysphere/ui` (`packages/ui/` in Anysphere's monorepo) is NOT shipped as a loose directory under `Resources/app/node_modules/@anysphere/ui`**. Instead, its `729` React-compiled TypeScript/TSX modules (`1,528` React Compiler functions), StyleX atomic stylesheets, SCSS layers, and TipTap/ProseMirror plugins are compiled into **two distinct renderer pipelines** inside `/Applications/Cursor.app/Contents/Resources/app/`:
> 1. **The Molten standalone multi-agent app (`molten/dist/`):** Vite/Rolldown ESM code-split chunks in `molten/dist/renderer/assets/*` + `molten/dist/build-meta/compiler-coverage.json` (which preserves every original `packages/ui/src/...` path).
> 2. **The VS Code / Glass / Classic Desktop workbenches (`out/vs/workbench/`):** Monolithic ES module bundles (`workbench.glass.main.js`, `workbench.desktop.main.js`, `workbench.anysphere-ui-automations.js`, `workbench.xai-commerce-prepaid.js`) wired to a shared React 19 Compiler runtime (`out/vs/workbench/react-runtime/`) and a SolidJS ↔ React 19 island bridge (`react-bridge.js`).

---

## 1. Executive Summary & Package Family Boundaries

Cursor's modern frontend is split across five cooperating internal UI packages in Anysphere's monorepo (`packages/*`), plus the `dune` state-synchronization runtime and the `cursor/canvas` generative UI SDK:

| Monorepo Package | Import Specifier(s) | React-Compiled Files | React Compiler Fns | Architectural Responsibility |
| --- | --- | ---: | ---: | --- |
| **`packages/ui`** | `@anysphere/ui`, `@anysphere/ui/*` (`54` subpaths) | **`729`** | **`1,528`** | Core design-system primitives (`52` primitive families on Base UI + Floating UI + StyleX), `PromptInput` (TipTap v3 + ProseMirror), `RichTextEditor` (Plan/Markdown/Mermaid/KaTeX/DataFence), `AgentConversation` & `TranscriptCard` (`115` files), `Automations` (`128` files), `Tray` (`44` files), `Project` (`31` files), `Plugins` (`29` files), `ModelPicker` (`18` files), `VoiceCall` (`14` files), `TabSystem` & `TilingSystem`, `DefaultDiff` & `DefaultCode`, `20` hooks, and `30` brand/product SVG icons. |
| **`packages/cursor-ui`** | `@anysphere/cursor-ui` | **`229`** | **`685`** | Cursor-specific product feature surfaces built *on top of* `@anysphere/ui`: `Bugbot` (`42` files), `DeployedAgents` (`22` files), `Customize` (`20` files), `EnvSetup` (`13` files), `AppPublish` (`16` files), `Rollouts` (`11` files), `SecurityAgents` (`10` files), `AppSecrets` (`8` files), `Secrets` & `SecretsTable` (`10` files), `ManagedAgentsOnboarding` (`6` files), `ManagedAgentEditor` (`6` files), `ComposerSlashMenu` (`5` files), `ContextUsageTray`, and `PlanExecutionCard`. |
| **`packages/tokens`** | `@anysphere/tokens`, `@anysphere/ui/stylex/tokens.stylex` | *(pure TS/CSS)* | — | Perceptually uniform OKLCH core ramps, `--cursor-*` semantic tokens (`bg`, `text`, `stroke`, `icon`, `syntax`, `spacing`, `radius`, `height`), runtime `<style id="anysphere-ui-tokens">` generator (`HSw` / `Wk1`), and StyleX token var bindings (`ui-tokens.stylex.js`). |
| **`packages/cursor-icons`** | `@anysphere/cursor-icons`, `@anysphere/ui/icons/cursor-icon-drawings` | *(factory `cd()`)* | — | Dual-grid (`16×16` default + `24×24` optical variant) React SVG icon components (`XIcon`, `FileIcon`, `SparklesIcon`, etc.) + preloaded `cursor-icons-16` `.woff2` icon font (`font-display: block`) + `.cursor-icon` / `.ui-icon` SCSS layer. |
| **`packages/virtual`** | `@anysphere/virtual`, `@anysphere/virtual/{browser,text,react,verify}` | **`2`** *(+ core TS)* | **`4`** | Off-DOM text/height virtualization plane (`plane.tsx`, `use-virtual-plane.ts`) backed by `@chenglou/pretext` (`packages/virtual/node_modules/@chenglou/pretext/dist/layout.js`) for zero-reflow transcript & diff measurement. |
| **`dune`** | `dune/src/{internal,react}/*` | **`18`** | **`39`** |Synchronized presenter/store coupling layer (`store-binding.ts`, `pane-transition.tsx`, `entrypoint-boundary.tsx`) + standalone Electron inspector (`molten/dist/dune-devtools/`). |
| **`cursor/canvas` SDK** | `cursor/canvas`, `cursor/pages` | *(ESM + `.d.ts`)* | — | Sandboxed (`mg-canvas:`) UI & visualization runtime (`molten/dist/canvas/canvas-runtime.esm.js`) exposing flat-token `@anysphere/ui`-aligned primitives (`Stack`, `Row`, `Grid`, `Card`, `DiffView`, `UsageBar`, `TodoList`, charts, DAGs) to agent-authored interactive pages. |

```mermaid
flowchart TB
    subgraph Foundation["Token, Icon & Compiler Foundation"]
        TOK["@anysphere/tokens\n(--cursor-* OKLCH + StyleX vars)"]
        ICO["@anysphere/cursor-icons\n(16px/24px SVG factory + cursor-icons-16.woff2)"]
        RC["React 19 + AOT React Compiler\n(.anysphere-react / esm-compiler-runtime)"]
        BUI["@base-ui/react + @floating-ui/react-dom + @stylexjs/stylex"]
    end

    subgraph UI["@anysphere/ui (packages/ui — 729 files, 1,528 compiled fns)"]
        PRIM["52 Primitives\nButton, Dialog, Menu, SearchMenu, Select, Combobox,\nPopover, Tooltip, Tabs, DefaultCode, DefaultDiff,\nMarkdown, RichTextEditor, VoiceWaveform, ..."]
        COMP["35 Composite Systems\nPromptInput (TipTap v3), AgentConversation & TranscriptCard,\nTray, ModelPicker, Automations, Project & Kanban,\nSidebar, TabSystem, TilingSystem, Lightbox, VoiceCall, Plugins"]
        HOOKS["20 Hooks + 30 Brand Logos + Shiki/Monaco CodeTokenizer"]
        TOK --> PRIM
        ICO --> PRIM
        RC --> PRIM
        BUI --> PRIM
        PRIM --> COMP
        HOOKS --> COMP
    end

    subgraph Product["Product & Host Targets"]
        CUI["@anysphere/cursor-ui (229 files)\nBugbot, DeployedAgents, Rollouts, EnvSetup,\nContextUsageTray, ComposerSlashMenu, PlanExecutionCard"]
        MOLT["Molten Renderer\nmolten/dist/renderer/assets/*\n(Vite code-split ESM + boot-BgHb-WMS.css)"]
        GLASS["Glass Workbench\nout/vs/workbench/workbench.glass.main.js\n(48.74 MB bundle + inline STYLES_CSS)"]
        DESK["Classic VS Code Workbench\nout/vs/workbench/workbench.desktop.main.js\n(SolidJS + react-bridge.js sharedRoot islands)"]
        AUTO["Lazy Automations Bundle\nout/vs/workbench/workbench.anysphere-ui-automations.js\n(9.10 MB, 519 named exports)"]
    end

    UI --> CUI
    UI --> MOLT
    CUI --> MOLT
    UI --> GLASS
    CUI --> GLASS
    UI --> DESK
    UI --> AUTO
    AUTO -.->|"dynamic import"| GLASS
    AUTO -.->|"dynamic import"| DESK
```

---

## 2. Where to Find Everything on Disk (Exact File Paths & Byte Offsets)

Every file path below is verified on macOS against `/Applications/Cursor.app/Contents/Resources/app/`:

### 2.1 Primary Manifests, Bootstrap Loaders & Runtime Directories

| File Path on Disk | Exact Size | What Lives Inside |
| --- | ---: | --- |
| [compiler-coverage.json](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/build-meta/compiler-coverage.json) | `164,272 B` (`160.4 KiB`) | **Master source-tree manifest:** JSON `{ compiled: 5452, files: Record<string, number> }` listing every original monorepo path in `packages/ui/src/*` (`729` files), `packages/cursor-ui/src/*` (`229` files), `molten-glass/*` (`1,235` files), `dune/*` (`18` files), and `packages/virtual/*` (`2` files) with per-file compiled function counts. |
| [workbench.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/code/electron-sandbox/workbench/workbench.js) | `39,109 B` (`38.2 KiB`) | **Import-map & dev/prod module table (`setupCSSImportMaps`, line 49):** Declares all `54` `@anysphere/ui*` subpath specifiers, maps `.anysphere-react/*`, `@stylexjs/stylex`, `@base-ui/react/*`, `@floating-ui/*`, sets `__ANYSPHERE_UI_DISABLE_SHIKI_FALLBACK__`, and switches between `workbench.desktop.main` and `workbench.glass.main`. |
| [workbench.html](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/code/electron-sandbox/workbench/workbench.html) | `1,843 B` (`1.8 KiB`) | **CSP & Trusted Types allowlist (lines 59–90):** Registers `require-trusted-types-for 'script'` and explicitly whitelists `anysphereUiPolicy`, `dompurify#anysphere-ui`, `ProseMirrorClipboard`, `shikiWorkerFactory`, and `solidjs`. |
| [esm-compiler-runtime-production.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/react-runtime/react/esm-compiler-runtime-production.js) | `712 B` | React 19 Compiler memo-cache runtime (`c(size)` allocating `Array(size)` filled with `Symbol.for("react.memo_cache_sentinel")`) imported by every compiled `@anysphere/ui` component in VS Code/Glass workbenches. |
| [esm-index-production.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/react-runtime/react/esm-index-production.js) | `1,684 B` | Shared React 19 core entry (`out/vs/workbench/react-runtime/react/`), paired with `esm-jsx-runtime-production.js` (`1,168 B`), `react-dom/esm-client-production.js` (`209,994 B`), `react-dom/esm-index-production.js` (`1,027 B`), and `chunk-{22Z4B4NT,HCOYIBKO,IEW52OSV,U2F5OZJK}.js`. |
| [extensionMonitor.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/code/electron-sandbox/extensionMonitor/extensionMonitor.js) | `26,112 B` (`25.5 KiB`) | Secondary Electron sandbox window bootstrap sharing the `@anysphere/ui` importmap. |
| [processExplorer.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/code/electron-sandbox/processExplorer/processExplorer.js) | `26,112 B` (`25.5 KiB`) | Process Explorer Electron sandbox window bootstrap sharing the `@anysphere/ui` importmap. |

### 2.2 Monolithic Workbench Bundles & Internal Byte/Char Offsets (`out/vs/workbench/`)

| Bundle File | Exact Size | Key Internal `@anysphere/ui` Offsets & Subsystems |
| --- | ---: | --- |
| [workbench.glass.main.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js) | `48,737,476 B` (`46.48 MiB`) | • **`4,815,646`:** `window.__anysphereUiTrustedTypesPolicy` (`anysphereUiPolicy`) singleton<br>• **`5,095,085`:** First `@anysphere/ui` React Compiler `react.memo_cache_sentinel` component<br>• **`9,412,740`–`9,760,000`:** `@anysphere/ui` `PromptInput`, TipTap v3 (`@tiptap/core`, `@tiptap/react` `retainEditor` patch at `9,745,344`), `ProseMirrorClipboard` (`9,563,354`), `data-tiptap-style` injector (`9,658,390`)<br>• **`11,512,818`:** Canvas inline pretext measurer (`rich-inline.js` + `prompt-input-pretext.ts`)<br>• **`15,325,320`:** Dynamic import edge to `./workbench.anysphere-ui-automations.js`<br>• **`20,398,175`–`20,937,169`:** `uiPackageCss` (`STYLES_CSS`, `538,947 B` / `6,930` lines — `@layer` order + `.ui-*` StyleX & SCSS rules + `-electron-corner-smoothing: 60%`)<br>• **`20,937,250`–`20,944,280`:** `uiPackageStyles.js` (`#anysphere-ui-styles`, `#anysphere-ui-tokens`, `#cursor-ui-button-focus`, `#cursor-icon-base`, `--cursor-spinner-sync-epoch-ms`, 18-scope TextMate → `--cursor-syntax-*` mapper)<br>• **`20,944,300`–`20,948,150`:** `react-bridge.js` (`BA`, `dK`, `axv` 8-provider stack, per-window shared `createRoot` portal multiplexer) |
| [workbench.glass.main.css](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.css) | `1,290,072 B` (`1.23 MiB`) | Static `<link>` stylesheet for Glass workbench (`@layer reset, anysphere.tokens, ...`, `.prompt-edit-input`, Glass vibrancy washes, `[data-cursor-glass-mode="true"]`). |
| [workbench.desktop.main.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js) | `39,951,704 B` (`38.10 MiB`) | • **`3,239,739`:** `__anysphereUiTrustedTypesPolicy` (`anysphereUiPolicy`)<br>• **`3,515,352`:** First `@anysphere/ui` React Compiler component<br>• **`7,628,526`–`7,880,000`:** `@anysphere/ui` `PromptInput` + ProseMirror + TipTap v3<br>• **`13,994,630`:** Dynamic import edge to `./workbench.anysphere-ui-automations.js`<br>• **`18,848,938`–`19,387,885`:** `uiPackageCss` (`STYLES_CSS`, identical `538,947 B` `@anysphere/ui` stylesheet)<br>• **`19,388,000`–`19,396,500`:** `uiPackageStyles.js` + `react-bridge.js` mounting `@anysphere/ui` islands inside Classic VS Code / SolidJS panels |
| [workbench.desktop.main.css](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.css) | `1,269,972 B` (`1.21 MiB`) | Static `<link>` stylesheet for Classic VS Code workbench. |
| [workbench.anysphere-ui-automations.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.anysphere-ui-automations.js) | `9,098,061 B` (`8.68 MiB`) | Dedicated code-split bundle for `@anysphere/ui/components/Automations/*` (`debugId=0023f4d1-45ae-562d-b419-d0e06103589b`), exporting **`519` named symbols** (components, hooks, state machines, cron/Git/Slack/Linear/PagerDuty/Sentry/Teams/Webhook trigger builders, and Customer Evals). Includes its own `anysphereUiPolicy` (`1,316,595`) and Shiki tokenizer gate (`5,341,215`). |
| [workbench.xai-commerce-prepaid.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.xai-commerce-prepaid.js) | `1,634,799 B` (`1.56 MiB`) | Prepaid billing & top-up UI bundle (`CursorTopUpModal`, `CursorAutoTopUpModal`, `CursorCreditsCard`, `CursorMonthlySpendLimitModal`, `CURSOR_COMMERCE_STYLESHEET`) built against `@anysphere/ui` modal/form primitives. |

### 2.3 Molten Code-Split Assets, Off-Thread UI Workers & Canvas SDK (`molten/dist/`)

Because Molten (`molten/dist/renderer/`) uses Vite/Rolldown ESM code splitting instead of bundling everything into one 48 MB file, individual `@anysphere/ui` primitives and composite components appear as **standalone, directly readable chunk files** under `/Applications/Cursor.app/Contents/Resources/app/molten/dist/`:

| File / Chunk Path on Disk | Exact Size | `@anysphere/ui` Subsystem |
| --- | ---: | --- |
| [index.html](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/index.html) | `1,696 B` | Preloads `cursor-icons-16-QUmxS7q3.woff2` (`font-display: block`), loads `dune-render-trace-hook-265eb7be.js`, `#boot-splash`, and `document-Ce6UhTxu.js`. |
| [boot-BgHb-WMS.css](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/boot-BgHb-WMS.css) | `713,875 B` (`697.1 KiB`) | Extracted static CSS bundle containing **`6,580` `.ui-*` StyleX & SCSS rules**, `@layer` declarations, and `@anysphere/tokens` variables. |
| [startup-shared-Bn9lR3fW.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/startup-shared-Bn9lR3fW.js) | `3,522,560 B` (`3.36 MiB`) | Core shared runtime: React 19 + Compiler runtime, Base UI + Floating UI primitives, `Button`, `Tooltip`, `Menu`, `Popover`, `Dialog`, `Icon` (`cd()` factory + 36 core icons), `anysphereUiPolicy`, and `CodeTokenizerProvider`. |
| [agent-transcript-tool-views-DUf00vz_.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/agent-transcript-tool-views-DUf00vz_.js) | `157,859 B` (`154.2 KiB`) | `packages/ui/src/components/AgentConversation/tool-call-views/*` + `TranscriptCard/*` + `ShellToolCallView` + `EditToolCallView`. |
| [ModelPicker-BBJRXHuu.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/ModelPicker-BBJRXHuu.js) | `104,931 B` (`102.5 KiB`) | `packages/ui/src/components/ModelPicker/*` (`ModelPicker`, `SearchModelPickerMenu`, `CompactModelFlyoutRows`, `ModelParameterControls`). |
| [DefaultDiff-D1wDmuO-.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/DefaultDiff-D1wDmuO-.js) | `89,016 B` (`86.9 KiB`) | `packages/ui/src/primitives/DefaultDiff/*` (`DefaultDiff`, `DiffWrapMeasure`, `useSelectionOverlayDockLayout`), paired with [VirtualizedDiff-BxofLybw.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/VirtualizedDiff-BxofLybw.js) (`7,842 B`) and [DefaultDiff.constants-BoyLLMHx.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/DefaultDiff.constants-BoyLLMHx.js) (`459 B`). |
| [PromptInputEditor-DD-TXE4u.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInputEditor-DD-TXE4u.js) | `80,928 B` (`79.0 KiB`) | `packages/ui/src/components/PromptInput/PromptInputEditor.tsx` + 18 ProseMirror/TipTap extensions (`MentionChipPlugin`, `CommandChipPlugin`, `PromptSelectionOverlay`, etc.). |
| [PromptInput-BIS0mh9k.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInput-BIS0mh9k.js) | `70,265 B` (`68.6 KiB`) | `PromptInput.tsx` shell, toolbar, Dynamic Island controller, image/video grid, dictation; paired with [PromptInputAttachmentRemoveBadge-DGKN7Lmo.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInputAttachmentRemoveBadge-DGKN7Lmo.js) (`10.2 KiB`), [PromptInputSubmitButton-DciYy7J7.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInputSubmitButton-DciYy7J7.js) (`5.4 KiB`), [PromptInputHeaderTray-CuqyEUgo.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInputHeaderTray-CuqyEUgo.js) (`4.3 KiB`), [PromptInputLinkMenus-BKpDBOns.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInputLinkMenus-BKpDBOns.js) (`2.6 KiB`), and [PromptInputContext-C8XKxs3O.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PromptInputContext-C8XKxs3O.js) (`2.0 KiB`). |
| [SearchMenu-2QcEjq-x.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/SearchMenu-2QcEjq-x.js) | `65,242 B` (`63.7 KiB`) | `packages/ui/src/primitives/SearchMenu/*` (`SearchMenu.tsx`, virtualized filterable command/picker menu + submenus + item tooltips). |
| [setup-trays-CfApid_H.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/setup-trays-CfApid_H.js) | `582,656 B` (`569.0 KiB`) | `packages/ui/src/components/Tray/*` (`44` compound `Tray*` step/answer/header/footer/banner modules) + environment setup trays. |
| [Select-DbGtQOKv.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Select-DbGtQOKv.js) | `38,154 B` (`37.3 KiB`) | `packages/ui/src/primitives/Select/*` (`Select`, `SelectStyledButton`). |
| [color-picker-BKYXz_0W.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/color-picker-BKYXz_0W.js) | `36,292 B` (`35.4 KiB`) | `packages/ui/src/primitives/ColorPicker/color-picker.tsx` + [IconColorPicker-CWkNIvMR.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/IconColorPicker-CWkNIvMR.js) (`7,315 B`). |
| [GlassLiquidMetalLogo.liquidMetal-DX1CIRaz.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/GlassLiquidMetalLogo.liquidMetal-DX1CIRaz.js) | `35,224 B` (`34.4 KiB`) | `packages/ui/src/components/GlassLiquidMetalLogo/GlassLiquidMetalLogo.tsx` (WebGL/shader animated metallic Cursor mark). |
| [Combobox-Bimh2qgH.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Combobox-Bimh2qgH.js) | `9,599 B` (`9.4 KiB`) | `packages/ui/src/primitives/Combobox/*`, paired with [ComboboxItemIndicator-DqkmfXsq.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/ComboboxItemIndicator-DqkmfXsq.js) (`30.1 KiB`), [combobox-virtualization-ax6BhO-n.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/combobox-virtualization-ax6BhO-n.js) (`22.6 KiB`), [Combobox.options-BWxbVjSI.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Combobox.options-BWxbVjSI.js) (`4.3 KiB`), and [ComboboxInputGroup-CEoVY_4o.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/ComboboxInputGroup-CEoVY_4o.js) (`1.6 KiB`). |
| [Lightbox-DJYvu5Eh.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Lightbox-DJYvu5Eh.js) | `29,809 B` (`29.1 KiB`) | `packages/ui/src/components/Lightbox/*` (`Lightbox.tsx`, [Lightbox.stage-QY8ONB2m.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Lightbox.stage-QY8ONB2m.js) `23.0 KiB`, zoom/pan/paging). |
| [MermaidCodeBlock-CQAe44g8.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/MermaidCodeBlock-CQAe44g8.js) | `23,674 B` (`23.1 KiB`) | `RichTextEditor/plugins/MermaidPlugin/*`, backed off-thread by [mermaid-renderers.cjs](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/engine/mermaid-renderers.cjs) (`727,101 B`) & [mermaid-worker.cjs](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/engine/mermaid-worker.cjs) (`3,696 B`). |
| [math-rehype-1x4Zhzcz.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/math-rehype-1x4Zhzcz.js) | `270,746 B` (`264.4 KiB`) | KaTeX math rendering for `Markdown` & `MathBlockPlugin`, paired with 19 `KaTeX_*.woff2` fonts in `molten/dist/renderer/assets/` and off-thread [katex.cjs](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/engine/katex.cjs) (`267,043 B`). |
| [SurfaceSidebar-DgTSilGs.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/SurfaceSidebar-DgTSilGs.js) | `18,645 B` (`18.2 KiB`) | `SurfaceSidebar.tsx` + [SidebarGroupLabelRow-BjPQcNNe.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/SidebarGroupLabelRow-BjPQcNNe.js) (`10.8 KiB`). |
| [SubagentTaskCard-hXLXWxAO.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/SubagentTaskCard-hXLXWxAO.js) | `17,829 B` (`17.4 KiB`) | `AgentConversation/SubagentTaskCard.tsx`. |
| [DefaultCode-iMxFIM_A.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/DefaultCode-iMxFIM_A.js) | `16,963 B` (`16.6 KiB`) | `primitives/DefaultCode/*` (`DefaultCode.tsx`, `use-line-window.ts`), backed off-thread by [highlight-worker.cjs](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/engine/highlight-worker.cjs) (`54,150 B`) and [diff-worker.cjs](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/engine/diff-worker.cjs) (`135,574 B`). |
| [alert-dialog-OJt1tCIt.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/alert-dialog-OJt1tCIt.js) | `16,952 B` (`16.6 KiB`) | `primitives/AlertDialog/*` + [alert-dialog-controlled-CjaQNq_g.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/alert-dialog-controlled-CjaQNq_g.js) (`1.3 KiB`). |
| [Tabs-D-F5O--s.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Tabs-D-F5O--s.js) | `16,731 B` (`16.3 KiB`) | `primitives/Tabs/Tabs.tsx`. |
| [NumberField-BOnR-xyj.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/NumberField-BOnR-xyj.js) | `15,822 B` (`15.5 KiB`) | `primitives/NumberField/NumberField.tsx`. |
| [Breadcrumb-BSNAzn_O.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Breadcrumb-BSNAzn_O.js) | `15,081 B` (`14.7 KiB`) | `components/Breadcrumb/*` (`Breadcrumb`, `BreadcrumbHoverCard`). |
| [VoiceWaveform-Ct0236Fg.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/VoiceWaveform-Ct0236Fg.js) | `13,840 B` (`13.5 KiB`) | `primitives/VoiceWaveform/*` + [LiveVoiceWaveform-CQ1db0R7.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/LiveVoiceWaveform-CQ1db0R7.js) (`1.1 KiB`). |
| [Markdown.stylex-CC2H224n.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Markdown.stylex-CC2H224n.js) | `13,398 B` (`13.1 KiB`) | StyleX token definitions for `primitives/Markdown/*` + [MarkdownParagraph-DO_rUSAs.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/MarkdownParagraph-DO_rUSAs.js) (`1.9 KiB`). |
| [EditorSuggest-BzoyBxos.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/EditorSuggest-BzoyBxos.js) | `10,092 B` (`9.9 KiB`) | `primitives/EditorSuggest/EditorSuggest.tsx`. |
| [SegmentedControl-CHpbQ7Km.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/SegmentedControl-CHpbQ7Km.js) | `8,352 B` (`8.2 KiB`) | `primitives/SegmentedControl/*` (`SegmentedControl`, `segmented-control-thumb`). |
| [Fieldset-G1drdPTC.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Fieldset-G1drdPTC.js) | `7,970 B` (`7.8 KiB`) | `primitives/Fieldset/Fieldset.tsx` + `Field.tsx`. |
| [TabEmptyState-BVTinDn5.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/TabEmptyState-BVTinDn5.js) | `6,974 B` (`6.8 KiB`) | `components/TabEmptyState/*` (`5` files). |
| [InlineVideoViewer-Bzhd-iUp.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/InlineVideoViewer-Bzhd-iUp.js) | `6,310 B` (`6.2 KiB`) | `components/FullscreenVideoPlayer/*`. |
| [Item-BKWbfSSq.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Item-BKWbfSSq.js) | `5,269 B` (`5.1 KiB`) | `primitives/Item/Item.tsx` + [ItemIndicator-CS5caN2L.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/ItemIndicator-CS5caN2L.js) (`2.5 KiB`). |
| [MiddleTruncateText-BUx2Ag9b.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/MiddleTruncateText-BUx2Ag9b.js) | `4,871 B` (`4.8 KiB`) | `primitives/MiddleTruncateText/MiddleTruncateText.tsx`. |
| [PaginationFooter-D51CLrRb.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/PaginationFooter-D51CLrRb.js) | `3,666 B` (`3.6 KiB`) | `primitives/PaginationFooter/PaginationFooter.tsx`. |
| [Badge-DQamGKms.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Badge-DQamGKms.js) | `3,117 B` (`3.0 KiB`) | `primitives/Badge/Badge.tsx` + [CountBadge-q-CCaBjG.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/CountBadge-q-CCaBjG.js) (`2.1 KiB`). |
| [Skeleton-C6O_AgCw.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/Skeleton-C6O_AgCw.js) | `2,032 B` (`2.0 KiB`) | `primitives/Skeleton/Skeleton.tsx`. |
| [LinkNavigationContext-CiWwhCh0.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/LinkNavigationContext-CiWwhCh0.js) | `1,245 B` (`1.2 KiB`) | `primitives/LinkNavigationContext.tsx`. |
| [RevealAfterBeat-DdQFwXo9.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/RevealAfterBeat-DdQFwXo9.js) | `895 B` (`0.9 KiB`) | `primitives/RevealAfterBeat/RevealAfterBeat.tsx` (suppresses sub-beat loading flicker). |
| [CSPContext-DlAqiBrE.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/renderer/assets/CSPContext-DlAqiBrE.js) | `660 B` (`0.6 KiB`) | `CSPContext` (`{ nonce: undefined, disableStyleElements: false }`). |
| [ui-primitives.d.ts](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/canvas/sdk/cursor/canvas/ui-primitives.d.ts) | `20,334 B` (`19.9 KiB`) | Full TypeScript `.d.ts` declarations for `cursor/canvas` UI primitives (`Stack`, `Row`, `Grid`, `Card`, `Badge`, `Button`, `Tabs`, `Table`, `Callout`, etc.), paired with [canvas-tokens.d.ts](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/canvas/sdk/cursor/canvas/canvas-tokens.d.ts) (`11,025 B`), [form-primitives.d.ts](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/canvas/sdk/cursor/canvas/form-primitives.d.ts) (`6,664 B`), [diff-view.d.ts](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/canvas/sdk/cursor/canvas/diff-view.d.ts) (`4,155 B`), and [canvas-runtime.esm.js](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/canvas/canvas-runtime.esm.js) (`915,098 B`). |

---

## 3. Package Subpath Export Map (`54` Declared Entrypoints)

In `out/vs/code/electron-sandbox/workbench/workbench.js` (`setupCSSImportMaps`, line 49), Cursor declares the complete import-map surface of `@anysphere/ui`, mapping its `54` subpaths to **three compiled bundle targets** (`ui.js`, `ui-tokens.stylex.js`, and `ui-automations.js`):

### 3.1 Core `@anysphere/ui` Entrypoints (`6` Subpaths)

| Subpath Specifier | Dev Import-Map Target (`out/ui-packages/*`) | Production Bundle Location | Purpose |
| --- | --- | --- | --- |
| `@anysphere/ui` | `../ui-packages/ui.js` | Inlined in `workbench.{glass,desktop}.main.js` & `molten/dist/renderer/assets/*` | Barrel export for all `52` primitives, `PromptInput`, `AgentConversation`, `ModelPicker`, `Tray`, `Sidebar`, `TabSystem`, `TilingSystem`, `RichTextEditor`, hooks, and contexts |
| `@anysphere/ui/stylex/tokens.stylex` | `../ui-packages/ui-tokens.stylex.js` | Compiled into `.ui-*` StyleX rules + `boot-BgHb-WMS.css` | StyleX `defineVars` token references (`--cursor-*` spacing, colors, radii, typography, control heights) |
| `@anysphere/ui/mermaid-renderers` | `../ui-packages/ui.js` | `molten/dist/engine/mermaid-renderers.cjs` + `MermaidCodeBlock-CQAe44g8.js` | Custom SVG/DOM diagram renderers for `RichTextEditor` & `Markdown` Mermaid code fences |
| `@anysphere/ui/icons/cursor-icon-drawings` | `../ui-packages/ui.js` | `startup-shared-Bn9lR3fW.js` + `workbench.*.main.js` | Raw vector path/shape drawings (`16px` and `24px` optical grids) shared with `@anysphere/cursor-icons` |
| `@anysphere/ui/icon-color-picker-catalog` | `../ui-packages/ui.js` | `IconColorPicker-CWkNIvMR.js` | Curated glyph + color-swatch catalog for project, agent, and automation avatars (`IconColorPicker`) |
| `@anysphere/ui/components/Project/migration-bridge` | `../ui-packages/ui.js` | `workbench.{glass,desktop}.main.js` | State/layout migration bridge for `ProjectView` (`KanbanBoard`, `OrchestrationView`, `ContextTab`) |

*(Additionally, `uiPackageCss` in `workbench.glass.main.js` @ `20,398,380` documents a CSS-only package export: **`@anysphere/ui/styles/layer-order.css`**, imported by both `packages/ui/src/styles/globals.scss` and `src/vs/glass/browser/styles/global.css`.)*

### 3.2 Split `@anysphere/ui/components/Automations/*` Entrypoints (`48` Subpaths → `workbench.anysphere-ui-automations.js`)

To keep background-agent workflow builders, cron/webhook/SCM trigger editors, and Customer Evals off the critical startup path of the IDE workbench, all **48** `@anysphere/ui/components/Automations*` subpaths resolve to `../ui-packages/ui-automations.js` in dev and to the lazy `9.10 MB` [workbench.anysphere-ui-automations.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.anysphere-ui-automations.js) chunk (`519` named exports) in production:

1. `@anysphere/ui/components/Automations`
2. `@anysphere/ui/components/Automations/AgentSettingsForm`
3. `@anysphere/ui/components/Automations/AsyncAgentsList`
4. `@anysphere/ui/components/Automations/PlatformTestModalShell`
5. `@anysphere/ui/components/Automations/actions`
6. `@anysphere/ui/components/Automations/components`
7. `@anysphere/ui/components/Automations/components/ChangeOwnerModal`
8. `@anysphere/ui/components/Automations/constants`
9. `@anysphere/ui/components/Automations/hooks`
10. `@anysphere/ui/components/Automations/hooks/useValidateAutomationToolsStateMachine`
11. `@anysphere/ui/components/Automations/platform/capabilities`
12. `@anysphere/ui/components/Automations/run-history`
13. `@anysphere/ui/components/Automations/run-history/cells/RowToolsCell`
14. `@anysphere/ui/components/Automations/run-history/run-history-view-model`
15. `@anysphere/ui/components/Automations/run-history/run-history-view-model-utils`
16. `@anysphere/ui/components/Automations/run-history/utils/run-history-utils`
17. `@anysphere/ui/components/Automations/run-history/utils/summary-stats`
18. `@anysphere/ui/components/Automations/runtime`
19. `@anysphere/ui/components/Automations/runtime/AutomationsRuntime`
20. `@anysphere/ui/components/Automations/templates`
21. `@anysphere/ui/components/Automations/templates/TemplateGallery`
22. `@anysphere/ui/components/Automations/triggers`
23. `@anysphere/ui/components/Automations/triggers/InlineTriggerButton`
24. `@anysphere/ui/components/Automations/types`
25. `@anysphere/ui/components/Automations/unified-agents`
26. `@anysphere/ui/components/Automations/unified-agents/run-history`
27. `@anysphere/ui/components/Automations/utils/automationAppearance`
28. `@anysphere/ui/components/Automations/utils/automationsListScope`
29. `@anysphere/ui/components/Automations/utils/cronScheduleDisplay`
30. `@anysphere/ui/components/Automations/utils/cronUtils`
31. `@anysphere/ui/components/Automations/utils/duplicateWorkflowData`
32. `@anysphere/ui/components/Automations/utils/enableBlockingIssues`
33. `@anysphere/ui/components/Automations/utils/formatters`
34. `@anysphere/ui/components/Automations/utils/getDefaultWorkflowData`
35. `@anysphere/ui/components/Automations/utils/judged-metric-bounds`
36. `@anysphere/ui/components/Automations/utils/managed-agents-onboarding-entry`
37. `@anysphere/ui/components/Automations/utils/mcp-plugin-by-server-name`
38. `@anysphere/ui/components/Automations/utils/mcpPrefill`
39. `@anysphere/ui/components/Automations/utils/no-repo-environment`
40. `@anysphere/ui/components/Automations/utils/origin-branches`
41. `@anysphere/ui/components/Automations/utils/origin-repo`
42. `@anysphere/ui/components/Automations/utils/pendingEnableRequest`
43. `@anysphere/ui/components/Automations/utils/pendingTestRequest`
44. `@anysphere/ui/components/Automations/utils/permissions`
45. `@anysphere/ui/components/Automations/utils/prefill`
46. `@anysphere/ui/components/Automations/utils/processAvailableModels`
47. `@anysphere/ui/components/Automations/utils/repo-compatibility`
48. `@anysphere/ui/components/Automations/utils/repo-url-identity`
49. `@anysphere/ui/components/Automations/utils/slack-channel-name-map`
50. `@anysphere/ui/components/Automations/utils/slack-conversations`
51. `@anysphere/ui/components/Automations/utils/triggerDataUtils`

*(Note: `workbench.js` maps `48` distinct `Automations` keys plus the `6` core `@anysphere/ui*` keys above = **`54` total import-map keys**, or `57` counting sibling `@anysphere/cursor-ui`, `@anysphere/cursor-icons`, and `@anysphere/virtual`.)*

---

## 4. Core Runtime Architecture Inside `@anysphere/ui`

### 4.1 React 19 + AOT React Compiler (`1,528` Compiled Functions)

Every interactive component and custom hook in `packages/ui/src/` is compiled ahead-of-time with the **React 19 Compiler** (`babel-plugin-react-compiler` targeting `react/compiler-runtime`):

- **Memo Cache Allocation (`c(N)`):** Compiled functions call `const $ = c(N)` from `esm-compiler-runtime-production.js`, comparing prop/hook slots against `Symbol.for("react.memo_cache_sentinel")` instead of hand-authoring `React.memo`, `useMemo`, or `useCallback`.
- **Function Digest Tagging (`.d`):** In Molten (`startup-shared-Bn9lR3fW.js`), compiled components stamp a deterministic 32-bit numeric digest onto the function object (for example `CodeTokenizerProvider.d = 467565341`, icon wrapper `o.d = 2070879606`), consumed by `dune-render-trace-hook-265eb7be.js` and `molten/dist/dune-devtools/` to attribute fiber renders without symbol-table bloat.
- **Highest-Complexity Compiled Modules in `@anysphere/ui`:**
  - `primitives/Markdown/Markdown.tsx` — **`25`** compiled functions
  - `primitives/SearchMenu/SearchMenu.tsx` — **`23`** compiled functions
  - `primitives/Dialog/Dialog.tsx` — **`22`** compiled functions
  - `components/Lightbox/Lightbox.stage.tsx` — **`19`** compiled functions (`Lightbox.tsx` adds `15` more = `42` across `Lightbox/*`)
  - `components/SurfaceSidebar/SurfaceSidebar.tsx` — **`18`** compiled functions
  - `components/ModelPicker/components/CompactModelFlyoutRows.tsx` — **`17`** compiled functions
  - `components/Sidebar/Sidebar.tsx` — **`17`** compiled functions
  - `primitives/DefaultDiff/DefaultDiff.tsx` — **`16`** compiled functions
  - `components/AgentConversation/ShellToolCallView.tsx` — **`13`** compiled functions

### 4.2 StyleX (`classPrefix: "ui-"`) + SCSS Cascade Layer Architecture (`uiPackageCss` & `uiPackageStyles.js`)

`@anysphere/ui` combines **Dart Sass semantic rules (`@layer anysphere.scss`)** with **StyleX atomic CSS (`@layer anysphere.stylex`, `classPrefix: "ui-"`)**. Decompiling `uiPackageCss` (`workbench.glass.main.js` @ `20,398,222`) and `uiPackageStyles.js` (`20,937,250`–`20,944,280`) reveals the exact runtime CSS contract:

1. **Single-Source `@layer` Precedence (`@anysphere/ui/styles/layer-order.css`):**
   ```css
   /* Verbatim from workbench.glass.main.js @ 20,398,222 */
   @layer reset, anysphere.tokens, anysphere.scss, anysphere.stylex, glass.scss, glass.stylex, overrides;
   ```
   Because CSS locks a cascade layer's priority at its *first* declaration in document order, both the static `<link>` workbench CSS and `@anysphere/ui`'s runtime-injected `STYLES_CSS` (`538,947` bytes) emit this exact 7-layer header up front so `anysphere.stylex` always beats `anysphere.scss`, and host `glass.stylex` / `overrides` cleanly win over package defaults without `!important`.

2. **Four Idempotent `<style>` Elements Injected by `uiPackageStyles.js` (`uVi()` / `Osi()`):**
   | `<style id="...">` | Generator / Source | Purpose |
   | --- | --- | --- |
   | **`#anysphere-ui-styles`** (`Tgc`) | `STYLES_CSS` (`nxv`, `538,947 B`) | Injects all `@anysphere/ui` `@property --x-*` Houdini custom properties, `@keyframes ui-*`, `.ui-*` SCSS component classes, `6,825` atomic `.ui-<hash>` StyleX classes, and Electron macOS squircle rules (`-electron-corner-smoothing: 60%`). |
   | **`#anysphere-ui-tokens`** (`dFs`) | `@anysphere/tokens` `HSw()` / `Wk1()` | Generates `:root` / theme-scoped `--cursor-*` color, surface, border, spacing, and typography custom properties. |
   | **`#cursor-icon-base`** (`Igc`) | `ixv` (`@layer anysphere.scss`) | Defines `.cursor-icon` (`16px/1 cursor-icons`), `.cursor-icon-modifier-spin`, `.ui-icon[data-size="xs".."2xl"]` (`10px`..`24px`), and `.ui-icon[data-color="primary\|secondary\|tertiary\|quaternary\|cyan\|blue\|red\|green\|yellow\|magenta\|purple\|accent"]`. |
   | **`#cursor-ui-button-focus`** (`Egc`) | Inline `.monaco-workbench` override | Neutralizes VS Code's global `.monaco-workbench *:focus` outline so `[data-ui-focus-ring="self"]:focus-visible` renders `outline: var(--cursor-focus-ring-width) solid var(--cursor-focus-ring-color); outline-offset: var(--ui-focus-ring-offset);` and `.ui-input-group :is(.ui-input-group__input, .ui-input-group__textarea):focus { outline: none; }`. |

3. **Global Spinner Phase Lock (`--cursor-spinner-sync-epoch-ms`):**
   On first mount, `rFC()` stamps `:root` with `--cursor-spinner-sync-epoch-ms: ${Date.now() % 60000}ms`. Every `<Spinner>` (`use-spinner-motion.ts`) and `.cursor-icon-modifier-spin` offsets its animation phase against this shared epoch so multiple concurrent tool-call spinners in an agent transcript rotate in perfect lockstep instead of visually jittering out of phase.

4. **Live VS Code Theme → `--cursor-syntax-*` Bridge (`oFC` / `xgc` @ `20,938,400`):**
   When mounted inside a VS Code workbench, `aFC(themeService)` listens to `themeService.onDidColorThemeChange` and maps the active TextMate `tokenColors` array onto **18 `--cursor-syntax-*` CSS variables** (plus `--cursor-syntax-foreground` and `--cursor-syntax-background`), falling back to `constant` → `editor.foreground` for `parameter` and `punctuation`:
   - `keyword` (`keyword`), `string` (`string`), `string-expression` (`string`), `function` (`entity.name.function`, `support.function`, `variable.function`), `number` (`constant.numeric`), `comment` (`comment`), `constant` (`constant`), `parameter` (`variable.parameter`, `variable`), `punctuation` (`punctuation`, `punctuation.definition`, `meta.brace`), `link` (`markup.underline.link` or `textLink.foreground`), `tag` (`entity.name.tag`), `attribute` (`entity.other.attribute-name`), `property` (`variable.other.property`, `support.variable.property`), `type` (`entity.name.type`, `support.type`), `variable` (`variable.other.readwrite`, `variable`), `class` (`entity.name.class`, `support.class`), `language-variable` (`variable.language`), `constant-variable` (`variable.other.constant`).

### 4.3 CSP Nonces & Trusted Types Hardening (`CSPContext` & `anysphereUiPolicy`)

Because Cursor's Electron windows enforce `require-trusted-types-for 'script'`, `@anysphere/ui` ships dedicated security plumbing:

- **`CSPContext` (`molten/dist/renderer/assets/CSPContext-DlAqiBrE.js`):**
  Provides `{ nonce?: string, disableStyleElements?: boolean }` via React context. Runtime `<style>` injectors (TipTap's `data-tiptap-style` helper `awk`, Motion's `[data-motion-pop-id]` layout-projection injector, and dialog shadow styles) read `CSPContext` to attach `styleEl.setAttribute("nonce", nonce)` or suppress dynamic `<style>` tags when `disableStyleElements: true`.
- **Three Coordinated Trusted Types Policies:**
  1. **`anysphereUiPolicy` (`window.__anysphereUiTrustedTypesPolicy`):** Lazily created singleton (`createPolicy("anysphereUiPolicy", { createHTML: s => s })`) used by `@anysphere/ui`'s internal HTML/SVG/TipTap slice parsers (`E9e` / `zvf`).
  2. **`dompurify#anysphere-ui` (`hcl` `TrustedTypesPolicyProvider`):** Passed down the root `@anysphere/ui` React context tree (`axv`) for sanitized Markdown/HTML blocks (`html-block.cjs` / `Markdown.tsx`).
  3. **`ProseMirrorClipboard`:** Registered inside ProseMirror's `DOMParser` clipboard paste pipeline (`9,563,354` in `glass.js`) so rich-text and multi-chip clipboard slices never throw `TypeError: Failed to set 'innerHTML' on 'Element': This document requires 'TrustedHTML' assignment`.

### 4.4 Multi-Host Mounting & the SolidJS ↔ React 19 Island Bridge (`react-bridge.js`)

Cursor's Classic IDE workbench (`workbench.desktop.main.js`) and legacy workbench views use **SolidJS**, while `@anysphere/ui` and `@anysphere/cursor-ui` are pure **React 19**. Decompiling `react-bridge.js` (`workbench.glass.main.js` @ `20,944,300`–`20,948,150`) shows how Cursor mounts hundreds of `@anysphere/ui` components inside SolidJS views without creating hundreds of isolated React roots:

```ts
// Reconstructed from P2 = L({ "react-bridge.js"() { ... } }) in workbench.glass.main.js @ 20,944,300
const MAX_FLUSH_PASSES = 8; // cxv = 8
let inFlushSync = false;    // hFs

function runFlushSync(fn: () => void) {
  if (inFlushSync) { fn(); return; }
  inFlushSync = true;
  try { ReactDOM.flushSync(fn); } finally { inFlushSync = false; }
}

function drainSharedRoot(controller: SharedRootController) {
  for (let i = 0; i < MAX_FLUSH_PASSES; i++) {
    let didWork = false;
    runFlushSync(() => { didWork = controller.flushPendingUpdates(); });
    if (!didWork) return;
  }
}
```

1. **Per-Window Shared React 19 Root (`lxv` + `pFs: WeakMap<Window, SharedRootController>`):**
   When `BA(ReactComponent, { sharedRoot: true })` mounts inside a SolidJS component (`dK`), `lxv(targetWindow, instantiationService)` creates **one single `ReactDOMClient.createRoot` per `Window`** (supporting auxiliary detached Electron windows!) and renders each SolidJS island into its `display: "contents"` host `<div>` via `ReactDOM.createPortal` (`controller.register(Component, props, hostDiv, portalRoot)`).
2. **Shallow Function-Ignoring Prop Equality (`pFC`) & Batched Signal Sync:**
   A deferred SolidJS `createEffect` (`ei(g0(..., { defer: true }))`) compares incoming `reactProps` using `pFC(next, prev)`, which treats two `function` props at the same key as equal (`typeof next[k] === "function" && typeof prev[k] === "function"`) so inline SolidJS event closures don't trigger redundant React re-renders, then batches updates through the 8-pass `flushSync` convergence loop.
3. **The 8-Layer Root Provider Stack (`axv`):**
   Every bridged `@anysphere/ui` tree is automatically wrapped in:
   - `TrustedTypesPolicyProvider` (`dompurify#anysphere-ui`)
   - `PortalLayeringContext` (`ivt` — coordinates z-index stacking across Base UI `Dialog`, `Popover`, `Menu`, `Tooltip`, and `PreviewCard`)
   - `PortalContext` (`uq` — routes portals into the correct Electron window / `portalRoot`)
   - `WorkbenchServicesContext` (`G6t` — `workspace` & `workspaceCollectionService`)
   - `ToastProvider` & `AlertDialogProvider` (`qUn` / `Puc`)
   - `MonacoCodeTokenizerProvider` (`RLs` — wraps VS Code `ILanguageService` into `@anysphere/ui`'s `CodeTokenizerProvider` so `<CodeBlock>`, `<DefaultCode>`, and `<DefaultDiff>` reuse VS Code's already-loaded TextMate grammars; in dev `workbench.js` also sets `globalThis.__ANYSPHERE_UI_DISABLE_SHIKI_FALLBACK__ = true` to prevent accidental main-thread Shiki WASM initialization)
   - `IconSourceProvider` (`aVi`) + `FileIconVariantContext` (`MJr`, defaulting to `variant: "seti"` in Classic VS Code and `"cursor"` in Glass).

### 4.5 Dual-Grid Icon System (`@anysphere/cursor-icons` + `packages/ui/src/icons/*`)

`@anysphere/ui` uses a two-tier icon architecture:
1. **System UI & File Glyphs (`@anysphere/cursor-icons` + `#cursor-icon-base`):**
   - **Font path:** Preloaded `cursor-icons-16-QUmxS7q3.woff2` (`font-display: block`) rendered via `<i class="cursor-icon ui-icon" data-size="sm|base|lg" data-color="secondary">`.
   - **React SVG factory (`cd(iconId, DisplayName, drawing16, drawing24)` @ `197,239` in `startup-shared-Bn9lR3fW.js`):** Each vector icon carries both a **`16×16` pixel-hinted drawing** and an optional **`24×24` optical drawing**, lazily caching the React `<path>` element arrays (`i ??= sd(u.drawing)` for 16px, `a ??= sd(u.drawing)` for 24px) on first render and automatically toggling `aria-hidden="true"` vs `role="img"` + `<title>` when `title` / `aria-label` is supplied.
2. **30 Multi-Color Brand & Integration SVG Components (`packages/ui/src/icons/*.tsx`):**
   Dedicated React Compiler components for AI model vendors, SCM hosts, observability tools, and chat triggers (`AnthropicLogo`, `AtlassianLogo`, `AzureDevOpsLogo`, `BitbucketLogo`, `CursorLogo`, `DatabricksLogo`, `DatadogLogo`, `DiscordLogo`, `EnterIcon`, `FigmaLogo`, `GitHubLogo`, `GitlabLogo`, `GoogleLogo`, `GraphiteLogo`, `GrokBotLogo`, `LinearLogo`, `MCPLogo`, `MicrosoftTeamsLogo`, `NotionLogo`, `OpenAILogo`, `PagerDutyLogo`, `PluginDefaultIcon`, `SentryLogo`, `SharePointLogo`, `SkillIcon`, `SlackLogo`, `SubagentIcon`, `TailscaleLogo`, `VerifiedIcon`, `XAILogo`).

---

## 5. Architectural Synthesis of `@anysphere/ui` Subsystems

| Category | Dir / Group Count | File Count | Compiled Fns | Notable Design Patterns |
| --- | ---: | ---: | ---: | --- |
| **Primitives (`packages/ui/src/primitives/*`)** | `57` | **`176`** | **`468`** | Built on `@base-ui/react` + `@floating-ui/react-dom` + StyleX. Includes `SearchMenu` (virtualized command menu with submenus & item previews), `DefaultDiff` (virtualized hunk diff with `DiffWrapMeasure` & floating selection action dock), `DefaultCode` (`use-line-window` incremental tokenization), `RichTextEditor` (`17` files: `DataFencePlugin` interactive charts/media/day/rows blocks, `MermaidPlugin`, `MathBlockPlugin`, `CitationLinkPlugin`, `ZoomPanViewport`, `SelectionTooltip`), `Markdown` (`25`-fn AST renderer with inline file pills & paragraph adjacency), `Menu` (`17` files), `Tooltip` (`6` files with delay group & instant dismiss), `RevealAfterBeat`, `NumberRoll` / `TextRoll`, `VoiceWaveform`, and `use-outside-press-window-refocus-guard` (prevents dismissing popovers when Cmd-Tabbing back into an Electron window). |
| **Composite Components (`packages/ui/src/components/*`)** | `34` | **`498`** | **`1,001`** | • **`Automations` (`128` files, `227` fns):** Full async/cloud agent builder, 18 inline trigger configurators (Cron, Git PR/Push/CI/Issue/Label/Review, Slack, Teams, Linear, PagerDuty, Sentry, Webhook), private worker picker, run-history tables, and `CustomerEvals`.<br>• **`AgentConversation` (`115` files, `217` fns):** `TranscriptCard/*` (`15` slot primitives), `transcript/*` (`40` turn/row/group/bubble/approval/MCP/plan/ask-question modules), and `13` specialized `tool-call-views/*` (`ComputerUse`, `PlaywrightResult`, `SemSearch`, `Environment`, `GenerateImage`, `ReadLints`, `WebSearch`, `WebFetch`, `Grep`, `Glob`, `Ls`).<br>• **`Tray` (`44` files, `61` fns):** Compound multi-step interactive drawer above the composer (`TrayChipsAnswer`, `TrayRankAnswer`, `TrayScaleAnswer`, `TrayFileAnswer`, `TraySelectAnswer`, `TrayNumberAnswer`, `TrayTextAnswer`, `TrayHeaderStepper`, `TrayDisplacedLayer`).<br>• **`PromptInput` (`33` files, `54` fns):** Pooled TipTap v3 composer, Dynamic Island mode, `PromptInputTipTapStaticReadOnly` zero-`EditorView` bubble renderer, `@`/`/`/`#`/`+` menus, image annotation & video preview.<br>• **`Project` (`31` files, `55` fns):** Multi-agent workspace with `KanbanBoard`, `OrchestrationView` phase DAG, marquee card selection, and Figma/Notion/Mermaid/Repo context thumbnails.<br>• **`Plugins` (`29` files, `43` fns):** Team marketplace, MCP impact confirm dialogs, capability/source badges, variable forms.<br>• **`ModelPicker` (`18` files, `68` fns):** Searchable model flyout, routed/multi-model count controls (`ModelCountControls`), effort/thinking parameter controls.<br>• **`VoiceCall` (`14` files, `37` fns):** Live duplex voice call tray, clock, controls, and streaming transcript.<br>• **Workspace Chrome:** `TabSystem` (`9` files), `TilingSystem` (`5` files — sash/branch/anchor/drop-overlay split panes), `Sidebar` (`7` files) + `SurfaceSidebar`, `Lightbox` (`7` files), `Charts` (`7` files), `Scm/RepoPicker` (`7` files). |
| **Hooks (`packages/ui/src/hooks/*`)** | `1` | **`20`** | **`21`** | `use-animation-sync-delay`, `use-back-dismiss`, `use-dismiss-on-escape`, `use-instant-disabled-change` (disables CSS transition on `disabled` flip to avoid flash), `use-virtual-anchor-position`, `use-scroll-y-to-x`, `use-live-announcement`, `useCollapsibleOverflow`, `useTrailingCollapsibleOverflow`, `useThrottledValue`. |
| **Brand & UI Icons (`packages/ui/src/icons/*`)** | `1` | **`30`** | **`31`** | `30` compiled SVG brand/glyph components (`AnthropicLogo` .. `XAILogo`). |
| **Tokenizer & Slot Utils (`packages/ui/src/utils/*`)** | `3` | **`5`** | **`7`** | `CodeTokenizerProvider.tsx`, `useShikiHighlighter.ts`, `useShikiLineTokenizer.ts`, `slot-presence.ts`, `useControllableState.ts`. |
| **TOTAL (`@anysphere/ui`)** | — | **`729`** | **`1,528`** | — |

---

## 6. Complete `packages/ui/src/*` Source File Inventory (`729` Files)

Extracted verbatim from [compiler-coverage.json](file:///Applications/Cursor.app/Contents/Resources/app/molten/dist/build-meta/compiler-coverage.json). Each entry lists the exact monorepo path and the number of React 19 Compiler-compiled functions (`[N]`) inside that module.

### 6.1 Design-System Primitives (`packages/ui/src/primitives/*` — `176` Files, `468` Compiled Functions)

- **`(shared primitive utilities)`** (`7` files, `11` compiled fns):
  - `packages/ui/src/primitives/combobox-virtualization.tsx` (`2`)
  - `packages/ui/src/primitives/floating-anchor.ts` (`1`)
  - `packages/ui/src/primitives/floating-scroll-dismiss.ts` (`1`)
  - `packages/ui/src/primitives/LinkNavigationContext.tsx` (`1`)
  - `packages/ui/src/primitives/list-popup-scroll-area.tsx` (`1`)
  - `packages/ui/src/primitives/popup-list-section.tsx` (`2`)
  - `packages/ui/src/primitives/use-outside-press-window-refocus-guard.ts` (`3`)
- **`AlertDialog`** (`3` files, `4` compiled fns):
  - `packages/ui/src/primitives/AlertDialog/alert-dialog-controlled.tsx` (`1`)
  - `packages/ui/src/primitives/AlertDialog/alert-dialog-provider.tsx` (`1`)
  - `packages/ui/src/primitives/AlertDialog/alert-dialog.tsx` (`2`)
- **`Avatar`** (`2` files, `3` compiled fns):
  - `packages/ui/src/primitives/Avatar/avatar-stack.tsx` (`1`)
  - `packages/ui/src/primitives/Avatar/avatar.tsx` (`2`)
- **`Badge`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Badge/Badge.tsx` (`1`)
- **`Banner`** (`2` files, `11` compiled fns):
  - `packages/ui/src/primitives/Banner/Banner.tsx` (`4`)
  - `packages/ui/src/primitives/Banner/BannerLayout.tsx` (`7`)
- **`Button`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Button/Button.tsx` (`1`)
- **`ButtonGroup`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/ButtonGroup/ButtonGroup.tsx` (`1`)
- **`Card`** (`2` files, `4` compiled fns):
  - `packages/ui/src/primitives/Card/card-root.tsx` (`1`)
  - `packages/ui/src/primitives/Card/card.tsx` (`3`)
- **`Checkbox`** (`2` files, `6` compiled fns):
  - `packages/ui/src/primitives/Checkbox/Checkbox.tsx` (`5`)
  - `packages/ui/src/primitives/Checkbox/CheckboxGroup.tsx` (`1`)
- **`CodeBlock`** (`2` files, `3` compiled fns):
  - `packages/ui/src/primitives/CodeBlock/CodeBlock.tsx` (`2`)
  - `packages/ui/src/primitives/CodeBlock/CodeBlockChrome.tsx` (`1`)
- **`Codicon`** (`1` file, `3` compiled fns):
  - `packages/ui/src/primitives/Codicon/codicon.tsx` (`3`)
- **`Collapsible`** (`2` files, `5` compiled fns):
  - `packages/ui/src/primitives/Collapsible/Collapsible.tsx` (`4`)
  - `packages/ui/src/primitives/Collapsible/CollapsibleContent.tsx` (`1`)
- **`ColorPicker`** (`1` file, `3` compiled fns):
  - `packages/ui/src/primitives/ColorPicker/color-picker.tsx` (`3`)
- **`Combobox`** (`2` files, `11` compiled fns):
  - `packages/ui/src/primitives/Combobox/ChipCombobox.tsx` (`7`)
  - `packages/ui/src/primitives/Combobox/ComboboxOptionList.tsx` (`4`)
- **`ConnectorDots`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/ConnectorDots/ConnectorDots.tsx` (`1`)
- **`ContextMenu`** (`1` file, `4` compiled fns):
  - `packages/ui/src/primitives/ContextMenu/context-menu.tsx` (`4`)
- **`CopyableLabel`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/CopyableLabel/CopyableLabel.tsx` (`1`)
- **`CountBadge`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/CountBadge/CountBadge.tsx` (`1`)
- **`DefaultCode`** (`2` files, `3` compiled fns):
  - `packages/ui/src/primitives/DefaultCode/DefaultCode.tsx` (`2`)
  - `packages/ui/src/primitives/DefaultCode/use-line-window.ts` (`1`)
- **`DefaultDiff`** (`8` files, `24` compiled fns):
  - `packages/ui/src/primitives/DefaultDiff/default-diff-presentation.tsx` (`1`)
  - `packages/ui/src/primitives/DefaultDiff/default-diff-unloaded-state.tsx` (`1`)
  - `packages/ui/src/primitives/DefaultDiff/DefaultDiff.tsx` (`16`)
  - `packages/ui/src/primitives/DefaultDiff/DiffWrapMeasure.tsx` (`2`)
  - `packages/ui/src/primitives/DefaultDiff/useDefaultDiffOverlayDock.tsx` (`1`)
  - `packages/ui/src/primitives/DefaultDiff/useSelectionOverlayDockLayout.ts` (`1`)
  - `packages/ui/src/primitives/DefaultDiff/useVirtualizedIntersectionObserver.ts` (`1`)
  - `packages/ui/src/primitives/DefaultDiff/VirtualizedDiff.tsx` (`1`)
- **`Dialog`** (`2` files, `25` compiled fns):
  - `packages/ui/src/primitives/Dialog/Dialog.tsx` (`22`)
  - `packages/ui/src/primitives/Dialog/DialogList.tsx` (`3`)
- **`Divider`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Divider/Divider.tsx` (`1`)
- **`DotGridLoader`** (`2` files, `3` compiled fns):
  - `packages/ui/src/primitives/DotGridLoader/dot-grid-animator.tsx` (`2`)
  - `packages/ui/src/primitives/DotGridLoader/dot-grid-loader.tsx` (`1`)
- **`DragDrop`** (`3` files, `3` compiled fns):
  - `packages/ui/src/primitives/DragDrop/drag-context.tsx` (`1`)
  - `packages/ui/src/primitives/DragDrop/drag-data-transfer-policy.tsx` (`1`)
  - `packages/ui/src/primitives/DragDrop/drag-preview.tsx` (`1`)
- **`EditorSuggest`** (`1` file, `4` compiled fns):
  - `packages/ui/src/primitives/EditorSuggest/EditorSuggest.tsx` (`4`)
- **`EmptyState`** (`1` file, `9` compiled fns):
  - `packages/ui/src/primitives/EmptyState/empty-state.tsx` (`9`)
- **`Field`** (`1` file, `2` compiled fns):
  - `packages/ui/src/primitives/Field/Field.tsx` (`2`)
- **`Fieldset`** (`1` file, `3` compiled fns):
  - `packages/ui/src/primitives/Fieldset/Fieldset.tsx` (`3`)
- **`FileIcon`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/FileIcon/file-icon-variant-context.tsx` (`1`)
  - `packages/ui/src/primitives/FileIcon/path-file-icon.tsx` (`1`)
- **`FileTreeEntryView`** (`3` files, `4` compiled fns):
  - `packages/ui/src/primitives/FileTreeEntryView/file-tree-entry-view.tsx` (`2`)
  - `packages/ui/src/primitives/FileTreeEntryView/file-tree-path-tooltip-layer.tsx` (`1`)
  - `packages/ui/src/primitives/FileTreeEntryView/file-tree-row-dnd.ts` (`1`)
- **`Icon`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/Icon/icon-source-provider.tsx` (`1`)
  - `packages/ui/src/primitives/Icon/icon.tsx` (`1`)
- **`IconButton`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/IconButton/IconButton.tsx` (`1`)
  - `packages/ui/src/primitives/IconButton/IconButtonBadge.tsx` (`1`)
- **`IconTile`** (`1` file, `2` compiled fns):
  - `packages/ui/src/primitives/IconTile/IconTile.tsx` (`2`)
- **`IndicatorDot`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/IndicatorDot/IndicatorDot.tsx` (`1`)
- **`Input`** (`3` files, `8` compiled fns):
  - `packages/ui/src/primitives/Input/Input.tsx` (`1`)
  - `packages/ui/src/primitives/Input/InputChrome.tsx` (`1`)
  - `packages/ui/src/primitives/Input/InputGroup.tsx` (`6`)
- **`Item`** (`1` file, `6` compiled fns):
  - `packages/ui/src/primitives/Item/Item.tsx` (`6`)
- **`Kbd`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Kbd/kbd.tsx` (`1`)
- **`Markdown`** (`6` files, `34` compiled fns):
  - `packages/ui/src/primitives/Markdown/Markdown.tsx` (`25`)
  - `packages/ui/src/primitives/Markdown/MarkdownDefaultsContext.tsx` (`1`)
  - `packages/ui/src/primitives/Markdown/MarkdownFileReference.tsx` (`5`)
  - `packages/ui/src/primitives/Markdown/markdownInlineIcon.tsx` (`1`)
  - `packages/ui/src/primitives/Markdown/MarkdownParagraph.tsx` (`1`)
  - `packages/ui/src/primitives/Markdown/markdownParagraphAdjacency.ts` (`1`)
- **`Menu`** (`17` files, `51` compiled fns):
  - `packages/ui/src/primitives/Menu/menu-action-items.tsx` (`5`)
  - `packages/ui/src/primitives/Menu/menu-content.tsx` (`2`)
  - `packages/ui/src/primitives/Menu/menu-detached-trigger.tsx` (`1`)
  - `packages/ui/src/primitives/Menu/menu-filter.tsx` (`3`)
  - `packages/ui/src/primitives/Menu/menu-grouping.tsx` (`3`)
  - `packages/ui/src/primitives/Menu/menu-input-header.tsx` (`3`)
  - `packages/ui/src/primitives/Menu/menu-item-action.tsx` (`1`)
  - `packages/ui/src/primitives/Menu/menu-item-preview.tsx` (`5`)
  - `packages/ui/src/primitives/Menu/menu-popup.tsx` (`6`)
  - `packages/ui/src/primitives/Menu/menu-radio-items.tsx` (`2`)
  - `packages/ui/src/primitives/Menu/menu-root-context.tsx` (`1`)
  - `packages/ui/src/primitives/Menu/menu-row.tsx` (`3`)
  - `packages/ui/src/primitives/Menu/menu-selection-indicator.tsx` (`1`)
  - `packages/ui/src/primitives/Menu/menu-status.tsx` (`3`)
  - `packages/ui/src/primitives/Menu/menu-submenu.tsx` (`5`)
  - `packages/ui/src/primitives/Menu/menu-toggle-items.tsx` (`4`)
  - `packages/ui/src/primitives/Menu/Menu.tsx` (`3`)
- **`MiddleTruncateText`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/MiddleTruncateText/MiddleTruncateText.tsx` (`1`)
- **`NumberField`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/NumberField/NumberField.tsx` (`1`)
- **`NumberRoll`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/NumberRoll/NumberRoll.tsx` (`1`)
- **`OverflowFade`** (`1` file, `2` compiled fns):
  - `packages/ui/src/primitives/OverflowFade/OverflowFade.tsx` (`2`)
- **`OverlayBadge`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/OverlayBadge/OverlayBadge.tsx` (`1`)
- **`PageHeader`** (`1` file, `2` compiled fns):
  - `packages/ui/src/primitives/PageHeader/page-header.tsx` (`2`)
- **`PaginationFooter`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/PaginationFooter/PaginationFooter.tsx` (`1`)
- **`Palette`** (`2` files, `10` compiled fns):
  - `packages/ui/src/primitives/Palette/Palette.tsx` (`8`)
  - `packages/ui/src/primitives/Palette/PaletteContext.tsx` (`2`)
- **`Pill`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/Pill/Pill.tsx` (`1`)
  - `packages/ui/src/primitives/Pill/PillBadge.tsx` (`1`)
- **`Popover`** (`1` file, `10` compiled fns):
  - `packages/ui/src/primitives/Popover/Popover.tsx` (`10`)
- **`Portal`** (`2` files, `3` compiled fns):
  - `packages/ui/src/primitives/Portal/PortalContext.tsx` (`1`)
  - `packages/ui/src/primitives/Portal/PortalLayeringContext.tsx` (`2`)
- **`Pressable`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Pressable/Pressable.tsx` (`1`)
- **`PreviewCard`** (`2` files, `7` compiled fns):
  - `packages/ui/src/primitives/PreviewCard/PreviewCard.tsx` (`2`)
  - `packages/ui/src/primitives/PreviewCard/PreviewCardLayer.tsx` (`5`)
- **`Progress`** (`3` files, `9` compiled fns):
  - `packages/ui/src/primitives/Progress/Progress.tsx` (`1`)
  - `packages/ui/src/primitives/Progress/ProgressPie.tsx` (`4`)
  - `packages/ui/src/primitives/Progress/ProgressRing.tsx` (`4`)
- **`Radio`** (`1` file, `4` compiled fns):
  - `packages/ui/src/primitives/Radio/RadioGroup.tsx` (`4`)
- **`RevealAfterBeat`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/RevealAfterBeat/RevealAfterBeat.tsx` (`1`)
- **`RichTextEditor`** (`17` files, `28` compiled fns):
  - `packages/ui/src/primitives/RichTextEditor/plugins/CitationLinkPlugin/CitationLink.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/DataFencePlugin/blocks/charts.tsx` (`5`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/DataFencePlugin/blocks/day.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/DataFencePlugin/blocks/media.tsx` (`5`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/DataFencePlugin/blocks/rows.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/DataFencePlugin/blocks/shared.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/DataFencePlugin/DataFenceNode.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/ExpandableNode/ZoomPanViewport.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/MathBlockPlugin.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/MermaidPlugin/MermaidCodeBlock.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/MermaidPlugin/MermaidDiagram.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/MermaidPlugin/MermaidNode.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/plugins/MermaidPlugin/MermaidRendererProvider.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/RichTextEditorContext.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/SelectionTooltip/FormattingLinkEditor.tsx` (`1`)
  - `packages/ui/src/primitives/RichTextEditor/SelectionTooltip/SelectionTooltip.tsx` (`4`)
  - `packages/ui/src/primitives/RichTextEditor/TaskItemNodeView.tsx` (`1`)
- **`ScrollArea`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/ScrollArea/overlay-scrollbar.tsx` (`1`)
  - `packages/ui/src/primitives/ScrollArea/scroll-fade-mask.ts` (`1`)
- **`SearchMenu`** (`8` files, `45` compiled fns):
  - `packages/ui/src/primitives/SearchMenu/search-menu-context.tsx` (`1`)
  - `packages/ui/src/primitives/SearchMenu/search-menu-item-action.tsx` (`2`)
  - `packages/ui/src/primitives/SearchMenu/search-menu-item-tooltip.tsx` (`2`)
  - `packages/ui/src/primitives/SearchMenu/search-menu-items.tsx` (`8`)
  - `packages/ui/src/primitives/SearchMenu/search-menu-menu-submenu.tsx` (`1`)
  - `packages/ui/src/primitives/SearchMenu/search-menu-root.tsx` (`1`)
  - `packages/ui/src/primitives/SearchMenu/search-menu-submenu.tsx` (`7`)
  - `packages/ui/src/primitives/SearchMenu/SearchMenu.tsx` (`23`)
- **`Section`** (`1` file, `2` compiled fns):
  - `packages/ui/src/primitives/Section/section.tsx` (`2`)
- **`SegmentedControl`** (`2` files, `5` compiled fns):
  - `packages/ui/src/primitives/SegmentedControl/segmented-control-thumb.tsx` (`1`)
  - `packages/ui/src/primitives/SegmentedControl/SegmentedControl.tsx` (`4`)
- **`Select`** (`2` files, `7` compiled fns):
  - `packages/ui/src/primitives/Select/Select.tsx` (`6`)
  - `packages/ui/src/primitives/Select/SelectStyledButton.tsx` (`1`)
- **`SelectionActions`** (`1` file, `4` compiled fns):
  - `packages/ui/src/primitives/SelectionActions/SelectionActions.tsx` (`4`)
- **`Seti`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Seti/seti.tsx` (`1`)
- **`Skeleton`** (`1` file, `2` compiled fns):
  - `packages/ui/src/primitives/Skeleton/Skeleton.tsx` (`2`)
- **`Slider`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Slider/Slider.tsx` (`1`)
- **`Spinner`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/Spinner/Spinner.tsx` (`1`)
  - `packages/ui/src/primitives/Spinner/use-spinner-motion.ts` (`1`)
- **`SplitButton`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/SplitButton/SplitButton.tsx` (`1`)
- **`Switch`** (`1` file, `3` compiled fns):
  - `packages/ui/src/primitives/Switch/Switch.tsx` (`3`)
- **`Tabs`** (`1` file, `4` compiled fns):
  - `packages/ui/src/primitives/Tabs/Tabs.tsx` (`4`)
- **`Text`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/Text/Text.tsx` (`1`)
- **`TextEditable`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/TextEditable/TextEditable.tsx` (`1`)
- **`TextRoll`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/TextRoll/TextRoll.tsx` (`1`)
- **`TextShimmer`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/TextShimmer/TextShimmerContent.tsx` (`1`)
- **`Toast`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/Toast/Toast.tsx` (`1`)
  - `packages/ui/src/primitives/Toast/ToastContent.tsx` (`1`)
- **`ToggleIconButton`** (`2` files, `4` compiled fns):
  - `packages/ui/src/primitives/ToggleIconButton/PriorityToggleIconButton.tsx` (`2`)
  - `packages/ui/src/primitives/ToggleIconButton/ToggleIconButton.tsx` (`2`)
- **`Toolbar`** (`1` file, `7` compiled fns):
  - `packages/ui/src/primitives/Toolbar/Toolbar.tsx` (`7`)
- **`Tooltip`** (`6` files, `20` compiled fns):
  - `packages/ui/src/primitives/Tooltip/tooltip-anchor-layer.tsx` (`2`)
  - `packages/ui/src/primitives/Tooltip/tooltip-compound.tsx` (`7`)
  - `packages/ui/src/primitives/Tooltip/tooltip-delay-group.tsx` (`1`)
  - `packages/ui/src/primitives/Tooltip/tooltip-instant-dismiss.tsx` (`1`)
  - `packages/ui/src/primitives/Tooltip/tooltip-layer.tsx` (`7`)
  - `packages/ui/src/primitives/Tooltip/tooltip.tsx` (`2`)
- **`VariantEnforcer`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/VariantEnforcer/variant-enforcer.tsx` (`1`)
- **`VoiceWaveform`** (`2` files, `2` compiled fns):
  - `packages/ui/src/primitives/VoiceWaveform/LiveVoiceWaveform.tsx` (`1`)
  - `packages/ui/src/primitives/VoiceWaveform/VoiceWaveform.tsx` (`1`)
- **`WindowControlGlyph`** (`1` file, `1` compiled fn):
  - `packages/ui/src/primitives/WindowControlGlyph/WindowControlGlyph.tsx` (`1`)

### 6.2 Composite & Agent Components (`packages/ui/src/components/*` — `498` Files, `1001` Compiled Functions)

- **`AgentConversation`** (`115` files, `217` compiled fns):
  - `packages/ui/src/components/AgentConversation/AgentConversationContext.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/AgentConversationMarkdown.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/AgentPreferenceChangeLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/AgentToolCallLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/AgentTranscriptEventLine.tsx` (`5`)
  - `packages/ui/src/components/AgentConversation/AssistantMessage.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/BackgroundNudge.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/EditToolCallView.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/EndOfTurnSummary.tsx` (`3`)
  - `packages/ui/src/components/AgentConversation/host-thought-open.ts` (`1`)
  - `packages/ui/src/components/AgentConversation/ListMcpResourcesToolCallBlock.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/MarkdownPromptButton.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/McpServerIcon.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/McpServerIconChip.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/McpServerIconImage.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/McpServerIconStack.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/McpToolCallCodeSurface.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/McpToolCallDetails.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/McpToolCallIcon.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/PendingFileChangeApprovalLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ReadMcpResourceToolCallLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ResponseComparison.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ResponseComparisonComment.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/ShellToolCallView.tsx` (`13`)
  - `packages/ui/src/components/AgentConversation/SimulatedThinking.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/StepGroupSummaryView.tsx` (`3`)
  - `packages/ui/src/components/AgentConversation/SubagentTaskCard.tsx` (`7`)
  - `packages/ui/src/components/AgentConversation/TaskToolCallView.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/ThinkingLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/ComputerUseToolCallView.tsx` (`6`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/EnvironmentToolCallView.tsx` (`3`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/ErrorToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/GenerateImageToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/GlobToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/GrepToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/HoverRow.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/LsToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/PlaywrightResultView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/ReadLintsToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/ReadTodosToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/SemSearchToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/WebFetchToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/tool-call-views/WebSearchToolCallView.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolApprovalContext.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolApprovalGate.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolApprovalReasonStack.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolCallCard.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolCallDialog.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolCallHoverCard.tsx` (`4`)
  - `packages/ui/src/components/AgentConversation/ToolCallLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/ToolCallRenderer.tsx` (`4`)
  - `packages/ui/src/components/AgentConversation/transcript/activity-muted-scope.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptActionsLayer.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptActivityGroup.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptActivityGroupSummary.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptAgentAvatar.tsx` (`3`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptAskQuestionCard.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptAvatarLane.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptConnectScmCard.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptEnter.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptHumanAttachmentStrip.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptHumanBubble.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptHumanSenderLabel.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptHumanTodoTray.tsx` (`10`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptLabeledDivider.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptMcpAuthCard.tsx` (`3`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptMcpElicitationCard.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptMcpToolCallLine.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptMessageAttribution.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptMessageLine.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptNotification.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptPlacementDecisionCard.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptPlanCard.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptReplyCard.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptRow.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptSentMessageActions.tsx` (`5`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptSubscriptionEvents.tsx` (`4`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptSwitchModeCard.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptTailStatus.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptTaskRow.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptTimeBoundary.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptToolCallView.tsx` (`7`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptToolViews.ts` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptTurnActions.tsx` (`9`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptTypingBubble.tsx` (`3`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptUnreadDivider.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/AgentTranscriptWorkGroup.tsx` (`8`)
  - `packages/ui/src/components/AgentConversation/transcript/ToolPlaceholder.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/turn-feedback-context.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/transcript/TurnFeedbackShareDialog.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/transcript/use-turn-feedback-controller.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardContent.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardFooter.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeader.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderContent.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderDescription.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderExpand.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderIcon.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderLeading.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderTitle.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardHeaderTrailing.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardMedia.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardRoot.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardRow.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardRows.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TranscriptCard/TranscriptCardTimeout.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/TurnActions.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/UiStepGroupedSteps.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/UiStepRenderer.tsx` (`1`)
  - `packages/ui/src/components/AgentConversation/use-await-countdown-now.ts` (`1`)
  - `packages/ui/src/components/AgentConversation/use-disclosure-state.ts` (`1`)
  - `packages/ui/src/components/AgentConversation/use-mcp-server-icon.ts` (`1`)
  - `packages/ui/src/components/AgentConversation/useAllowlistTooltip.ts` (`1`)
  - `packages/ui/src/components/AgentConversation/UserMessageBox.tsx` (`2`)
  - `packages/ui/src/components/AgentConversation/useToolApproval.ts` (`1`)
- **`AgentStatusDot`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/AgentStatusDot/AgentStatusDot.tsx` (`1`)
- **`Automations`** (`128` files, `227` compiled fns):
  - `packages/ui/src/components/Automations/actions/ActionFormRenderer.tsx` (`1`)
  - `packages/ui/src/components/Automations/actions/McpActionForm.tsx` (`1`)
  - `packages/ui/src/components/Automations/actions/McpStatusBadge.tsx` (`1`)
  - `packages/ui/src/components/Automations/actions/MicrosoftTeamsActionForm.tsx` (`1`)
  - `packages/ui/src/components/Automations/actions/PrCommentActionForm.tsx` (`1`)
  - `packages/ui/src/components/Automations/actions/SlackActionForm.tsx` (`1`)
  - `packages/ui/src/components/Automations/AsyncAgentsList.tsx` (`9`)
  - `packages/ui/src/components/Automations/builder/AutomationBuilderForm.tsx` (`3`)
  - `packages/ui/src/components/Automations/builder/useAutomationBuilder.ts` (`1`)
  - `packages/ui/src/components/Automations/components/ActionsSection.tsx` (`3`)
  - `packages/ui/src/components/Automations/components/ActionStatusIcon.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ActionTypeIcon.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationAvatar.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationPromptEditorCard.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationRowActions.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/AutomationRowPrimitives.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationsCompactSearchInput.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationsDisabledBanner.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationsListPageShell.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/AutomationsListSection.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/AutomationsListSummary.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/ChangeOwnerModal.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ConnectIntegrationButton.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/EnvironmentSection.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/FromCursorAgentsCards.tsx` (`7`)
  - `packages/ui/src/components/Automations/components/MakeDeployManagedModal.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ManagedAgentsGetStartedBanner.tsx` (`5`)
  - `packages/ui/src/components/Automations/components/McpServerSubmenu.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/MemoriesSection.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/PrivateWorkerProviderDropdown.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/PrivateWorkerRemoteMachinesMenu.tsx` (`6`)
  - `packages/ui/src/components/Automations/components/PrivateWorkerRepositoriesTooltipContent.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/PrivateWorkerTargetPicker.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ProjectRoutineBadge.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/PromptModelPicker.tsx` (`4`)
  - `packages/ui/src/components/Automations/components/PromptsSection.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/ReadOnlyWorkflowBanner.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/SaveAndDisableModal.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/SaveAndEnableModal.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ScmProviderIcon.tsx` (`2`)
  - `packages/ui/src/components/Automations/components/SectionCaption.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/StatCard.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/StickyToolbar.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/SuggestionIcon.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ToolValidationStatus.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/ToolValidationWarningModal.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/TriggerIcon.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/UnsavedChangesModal.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/WebhookConfigPanel.tsx` (`1`)
  - `packages/ui/src/components/Automations/components/WebhookScopeChangeConfirmModal.tsx` (`2`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalDefinitionForm.tsx` (`3`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalDetailFrame.tsx` (`2`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalDetailShell.tsx` (`1`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalRunHistory.tsx` (`1`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalRunHistoryChart.tsx` (`2`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalsList.tsx` (`4`)
  - `packages/ui/src/components/Automations/CustomerEvals/CustomerEvalsTabbedList.tsx` (`1`)
  - `packages/ui/src/components/Automations/hooks/useAgentFormState.ts` (`1`)
  - `packages/ui/src/components/Automations/hooks/useAutomationPrivateWorker.ts` (`1`)
  - `packages/ui/src/components/Automations/hooks/useLoadEditingAgent.ts` (`1`)
  - `packages/ui/src/components/Automations/hooks/usePrivateWorkerFormState.ts` (`1`)
  - `packages/ui/src/components/Automations/hooks/useValidateAutomationToolsStateMachine.ts` (`1`)
  - `packages/ui/src/components/Automations/platform/useDeleteAutomationConfirmation.tsx` (`1`)
  - `packages/ui/src/components/Automations/PlatformTestModalShell.tsx` (`2`)
  - `packages/ui/src/components/Automations/run-history/AutomationRunSummaryBody.tsx` (`2`)
  - `packages/ui/src/components/Automations/run-history/AutomationRunSummaryDialog.tsx` (`3`)
  - `packages/ui/src/components/Automations/run-history/cells/RowActionsCell.tsx` (`1`)
  - `packages/ui/src/components/Automations/run-history/cells/RowDateCell.tsx` (`1`)
  - `packages/ui/src/components/Automations/run-history/cells/RowDurationCell.tsx` (`2`)
  - `packages/ui/src/components/Automations/run-history/cells/RowModelCell.tsx` (`1`)
  - `packages/ui/src/components/Automations/run-history/cells/RowStatusBadge.tsx` (`1`)
  - `packages/ui/src/components/Automations/run-history/cells/RowToolsCell.tsx` (`3`)
  - `packages/ui/src/components/Automations/run-history/cells/RowTriggerCell.tsx` (`1`)
  - `packages/ui/src/components/Automations/run-history/RunFailureBanner.tsx` (`2`)
  - `packages/ui/src/components/Automations/run-history/RunHistoryTable.tsx` (`5`)
  - `packages/ui/src/components/Automations/run-history/RunsFilterDropdown.tsx` (`4`)
  - `packages/ui/src/components/Automations/run-history/RunSummaryOverview.tsx` (`2`)
  - `packages/ui/src/components/Automations/run-history/RunTriggerActivity.tsx` (`3`)
  - `packages/ui/src/components/Automations/run-history/useRunHistoryColumns.tsx` (`1`)
  - `packages/ui/src/components/Automations/run-history/utils/summary-stats.ts` (`1`)
  - `packages/ui/src/components/Automations/runtime/AutomationsRuntime.tsx` (`3`)
  - `packages/ui/src/components/Automations/runtime/AutomationsRuntimeStub.tsx` (`1`)
  - `packages/ui/src/components/Automations/templates/TemplateCard.tsx` (`3`)
  - `packages/ui/src/components/Automations/templates/TemplateGallery.tsx` (`2`)
  - `packages/ui/src/components/Automations/templates/TemplateGalleryLayout.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/AddTriggerMenu.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/AuthenticatedAuthorFilterRadioGroup.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineAllowlistSelect.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineAuthorSelect.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineCronConfig.tsx` (`5`)
  - `packages/ui/src/components/Automations/triggers/InlineGitCICompletedConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitIssueCommentConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitLabelConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitPrConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitPullRequestReviewCommentConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitPullRequestReviewConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitPushConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitReviewThreadConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineGitWorkflowRunConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineLinearConfig.tsx` (`4`)
  - `packages/ui/src/components/Automations/triggers/InlineMicrosoftTeamsChannelCreatedConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineMicrosoftTeamsConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlinePagerDutyConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineRepoConfig.tsx` (`2`)
  - `packages/ui/src/components/Automations/triggers/InlineSelect.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineSentryConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineSlackChannelCreatedConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineSlackConfig.tsx` (`2`)
  - `packages/ui/src/components/Automations/triggers/InlineSlackReactionAddedConfig.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineTriggerButton.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineTriggerText.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/InlineWebhookConfig.tsx` (`4`)
  - `packages/ui/src/components/Automations/triggers/internal/HotkeyTooltip.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/internal/mobile-dropdown-trigger.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/internal/scm-picker-footer-actions.tsx` (`2`)
  - `packages/ui/src/components/Automations/triggers/internal/use-debounce-value.ts` (`1`)
  - `packages/ui/src/components/Automations/triggers/internal/use-open-change-report.ts` (`1`)
  - `packages/ui/src/components/Automations/triggers/RepositoryBranchesPopup.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/SharedBranchPicker.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/SharedSlackConversationPicker.tsx` (`2`)
  - `packages/ui/src/components/Automations/triggers/SingleTriggerCard.tsx` (`1`)
  - `packages/ui/src/components/Automations/triggers/TriggerRow.tsx` (`3`)
  - `packages/ui/src/components/Automations/unified-agents/ImportFromCodeDialog.tsx` (`4`)
  - `packages/ui/src/components/Automations/unified-agents/LegacyPrivacyModeBanner.tsx` (`1`)
  - `packages/ui/src/components/Automations/unified-agents/RunSparkline.tsx` (`1`)
  - `packages/ui/src/components/Automations/unified-agents/UnifiedAgentsTable.tsx` (`8`)
  - `packages/ui/src/components/Automations/unified-agents/UnifiedAgentsToolbarMenu.tsx` (`3`)
  - `packages/ui/src/components/Automations/unified-agents/UnifiedRowRuns.tsx` (`1`)
- **`Breadcrumb`** (`3` files, `19` compiled fns):
  - `packages/ui/src/components/Breadcrumb/breadcrumb-primitives.tsx` (`7`)
  - `packages/ui/src/components/Breadcrumb/Breadcrumb.tsx` (`1`)
  - `packages/ui/src/components/Breadcrumb/BreadcrumbHoverCard.tsx` (`11`)
- **`CardList`** (`1` file, `9` compiled fns):
  - `packages/ui/src/components/CardList/CardList.tsx` (`9`)
- **`CardSelection`** (`1` file, `4` compiled fns):
  - `packages/ui/src/components/CardSelection/CardSelection.tsx` (`4`)
- **`Charts`** (`7` files, `8` compiled fns):
  - `packages/ui/src/components/Charts/ChartEmpty.tsx` (`1`)
  - `packages/ui/src/components/Charts/ChartText.tsx` (`1`)
  - `packages/ui/src/components/Charts/DistributionChart.tsx` (`1`)
  - `packages/ui/src/components/Charts/FlowChart.tsx` (`1`)
  - `packages/ui/src/components/Charts/svg-chart.ts` (`1`)
  - `packages/ui/src/components/Charts/TimelineChart.tsx` (`2`)
  - `packages/ui/src/components/Charts/TrendChart.tsx` (`1`)
- **`CompactFileTree`** (`1` file, `2` compiled fns):
  - `packages/ui/src/components/CompactFileTree/compact-file-tree.tsx` (`2`)
- **`DiffCard`** (`1` file, `10` compiled fns):
  - `packages/ui/src/components/DiffCard/DiffCard.tsx` (`10`)
- **`FeedbackForm`** (`1` file, `3` compiled fns):
  - `packages/ui/src/components/FeedbackForm/FeedbackForm.tsx` (`3`)
- **`FileHeader`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/FileHeader/FileHeader.tsx` (`1`)
- **`FileTree`** (`3` files, `5` compiled fns):
  - `packages/ui/src/components/FileTree/file-tree.tsx` (`1`)
  - `packages/ui/src/components/FileTree/use-file-tree-drag-and-drop.ts` (`1`)
  - `packages/ui/src/components/FileTree/use-tree-roving-focus.ts` (`3`)
- **`FilterTabBar`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/FilterTabBar/FilterTabBar.tsx` (`1`)
- **`FloatingSearchBar`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/FloatingSearchBar/FloatingSearchBar.tsx` (`1`)
- **`FloatingToolbar`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/FloatingToolbar/FloatingToolbar.tsx` (`1`)
- **`FullscreenVideoPlayer`** (`3` files, `4` compiled fns):
  - `packages/ui/src/components/FullscreenVideoPlayer/FullscreenMediaControls.tsx` (`1`)
  - `packages/ui/src/components/FullscreenVideoPlayer/FullscreenVideoViewer.tsx` (`1`)
  - `packages/ui/src/components/FullscreenVideoPlayer/InlineVideoViewer.tsx` (`2`)
- **`GlassLiquidMetalLogo`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/GlassLiquidMetalLogo/GlassLiquidMetalLogo.tsx` (`1`)
- **`HiddenByFiltersNotice`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/HiddenByFiltersNotice/HiddenByFiltersNotice.tsx` (`1`)
- **`IconColorPicker`** (`4` files, `10` compiled fns):
  - `packages/ui/src/components/IconColorPicker/IconColorPicker.tsx` (`4`)
  - `packages/ui/src/components/IconColorPicker/IconColorPickerGrid.tsx` (`2`)
  - `packages/ui/src/components/IconColorPicker/IconColorPickerIcon.tsx` (`1`)
  - `packages/ui/src/components/IconColorPicker/IconColorPickerPanel.tsx` (`3`)
- **`Kanban`** (`1` file, `4` compiled fns):
  - `packages/ui/src/components/Kanban/Kanban.tsx` (`4`)
- **`Lightbox`** (`7` files, `42` compiled fns):
  - `packages/ui/src/components/Lightbox/Lightbox.frame.ts` (`2`)
  - `packages/ui/src/components/Lightbox/Lightbox.paging.ts` (`1`)
  - `packages/ui/src/components/Lightbox/Lightbox.presence.tsx` (`2`)
  - `packages/ui/src/components/Lightbox/Lightbox.source.tsx` (`2`)
  - `packages/ui/src/components/Lightbox/Lightbox.stage.tsx` (`19`)
  - `packages/ui/src/components/Lightbox/Lightbox.tsx` (`15`)
  - `packages/ui/src/components/Lightbox/LightboxContext.tsx` (`1`)
- **`ListSection`** (`1` file, `2` compiled fns):
  - `packages/ui/src/components/ListSection/ListSection.tsx` (`2`)
- **`ManagePrimitivesViewMenu`** (`1` file, `2` compiled fns):
  - `packages/ui/src/components/ManagePrimitivesViewMenu/ManagePrimitivesViewMenu.tsx` (`2`)
- **`MarkdownPreview`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/MarkdownPreview/MarkdownPreview.tsx` (`1`)
- **`ModelPicker`** (`18` files, `68` compiled fns):
  - `packages/ui/src/components/ModelPicker/components/CompactModelFlyoutRows.tsx` (`17`)
  - `packages/ui/src/components/ModelPicker/components/CompactModelPickerContent.tsx` (`6`)
  - `packages/ui/src/components/ModelPicker/components/CompactRoutedModelFlyout.tsx` (`2`)
  - `packages/ui/src/components/ModelPicker/components/DismissibleBadgeDot.tsx` (`1`)
  - `packages/ui/src/components/ModelPicker/components/model-picker-panel.ts` (`2`)
  - `packages/ui/src/components/ModelPicker/components/ModelCountControls.tsx` (`1`)
  - `packages/ui/src/components/ModelPicker/components/ModelItemRow.tsx` (`2`)
  - `packages/ui/src/components/ModelPicker/components/ModelList.tsx` (`2`)
  - `packages/ui/src/components/ModelPicker/components/ModelListRowLabel.tsx` (`1`)
  - `packages/ui/src/components/ModelPicker/components/ModelParameterControls.tsx` (`6`)
  - `packages/ui/src/components/ModelPicker/components/ModelPickerMarkdown.tsx` (`1`)
  - `packages/ui/src/components/ModelPicker/components/ModelPickerMarkdownNodes.tsx` (`2`)
  - `packages/ui/src/components/ModelPicker/components/ModelPickerTrigger.tsx` (`2`)
  - `packages/ui/src/components/ModelPicker/components/ModelToggles.tsx` (`3`)
  - `packages/ui/src/components/ModelPicker/components/ParameterValueNewStatus.tsx` (`1`)
  - `packages/ui/src/components/ModelPicker/components/SearchModelPickerMenu.tsx` (`11`)
  - `packages/ui/src/components/ModelPicker/components/use-selected-model-parameters-view.ts` (`1`)
  - `packages/ui/src/components/ModelPicker/ModelPicker.tsx` (`7`)
- **`NotificationTray`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/NotificationTray/notification-tray.tsx` (`1`)
- **`PillCopy`** (`2` files, `2` compiled fns):
  - `packages/ui/src/components/PillCopy/PillCopy.tsx` (`1`)
  - `packages/ui/src/components/PillCopy/use-copy-state.ts` (`1`)
- **`Plugins`** (`29` files, `43` compiled fns):
  - `packages/ui/src/components/Plugins/AddPluginBanner.tsx` (`1`)
  - `packages/ui/src/components/Plugins/AddPluginContent.tsx` (`2`)
  - `packages/ui/src/components/Plugins/AddPluginSearch.tsx` (`1`)
  - `packages/ui/src/components/Plugins/AddPluginsToMarketplaceMenu.tsx` (`1`)
  - `packages/ui/src/components/Plugins/AddTeamMarketplaceModal.tsx` (`1`)
  - `packages/ui/src/components/Plugins/DirectoryGroupSelect.tsx` (`1`)
  - `packages/ui/src/components/Plugins/ManageTeamMarketplaceAddPicker.tsx` (`1`)
  - `packages/ui/src/components/Plugins/ManageTeamMarketplaceMcpFormMenu.tsx` (`3`)
  - `packages/ui/src/components/Plugins/ManageTeamMarketplaceModal.tsx` (`2`)
  - `packages/ui/src/components/Plugins/ManageTeamMarketplacePluginList.tsx` (`4`)
  - `packages/ui/src/components/Plugins/MarketplaceAccessSection.tsx` (`2`)
  - `packages/ui/src/components/Plugins/MarketplacePluginRow.tsx` (`1`)
  - `packages/ui/src/components/Plugins/MarketplaceScopeSelect.tsx` (`1`)
  - `packages/ui/src/components/Plugins/McpImpactConfirmDialog.tsx` (`1`)
  - `packages/ui/src/components/Plugins/plugin-logo-loading.tsx` (`1`)
  - `packages/ui/src/components/Plugins/PluginActionConfirmCard.tsx` (`1`)
  - `packages/ui/src/components/Plugins/PluginCapabilityBadges.tsx` (`1`)
  - `packages/ui/src/components/Plugins/PluginCommandSearchMenu.tsx` (`2`)
  - `packages/ui/src/components/Plugins/Plugins.utils.tsx` (`4`)
  - `packages/ui/src/components/Plugins/PluginSection.tsx` (`1`)
  - `packages/ui/src/components/Plugins/PluginSectionHeader.tsx` (`1`)
  - `packages/ui/src/components/Plugins/PluginSourceBadges.tsx` (`1`)
  - `packages/ui/src/components/Plugins/PluginVariablesForm.tsx` (`3`)
  - `packages/ui/src/components/Plugins/useInlineConfigureForm.ts` (`1`)
  - `packages/ui/src/components/Plugins/useInlineMcpConfigForm.ts` (`1`)
  - `packages/ui/src/components/Plugins/useManageTeamMarketplaceCallbacks.ts` (`1`)
  - `packages/ui/src/components/Plugins/useOpenSession.ts` (`1`)
  - `packages/ui/src/components/Plugins/useOriginDistributionControl.ts` (`1`)
  - `packages/ui/src/components/Plugins/useTeamMarketplaceStaging.ts` (`1`)
- **`ProgressCard`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/ProgressCard/ProgressCard.tsx` (`1`)
- **`Project`** (`31` files, `55` compiled fns):
  - `packages/ui/src/components/Project/context/ContextCard.tsx` (`4`)
  - `packages/ui/src/components/Project/context/ContextTab.tsx` (`3`)
  - `packages/ui/src/components/Project/context/ContextViewModeMenu.tsx` (`1`)
  - `packages/ui/src/components/Project/context/FigmaFileThumbnail.tsx` (`4`)
  - `packages/ui/src/components/Project/context/GalleryThumbnail.tsx` (`1`)
  - `packages/ui/src/components/Project/context/MermaidThumbnail.tsx` (`1`)
  - `packages/ui/src/components/Project/context/NotionPageThumbnail.tsx` (`1`)
  - `packages/ui/src/components/Project/context/RepoThumbnail.tsx` (`1`)
  - `packages/ui/src/components/Project/customize/CustomizeAgentRow.tsx` (`1`)
  - `packages/ui/src/components/Project/customize/CustomizeTab.tsx` (`2`)
  - `packages/ui/src/components/Project/customize/CustomizeToolRow.tsx` (`1`)
  - `packages/ui/src/components/Project/orchestration/OrchestrationAgentChecklist.tsx` (`2`)
  - `packages/ui/src/components/Project/orchestration/OrchestrationCard.tsx` (`1`)
  - `packages/ui/src/components/Project/orchestration/OrchestrationPhaseNode.tsx` (`1`)
  - `packages/ui/src/components/Project/orchestration/OrchestrationView.tsx` (`2`)
  - `packages/ui/src/components/Project/ProjectView.tsx` (`3`)
  - `packages/ui/src/components/Project/selection/projectCardSelection.ts` (`1`)
  - `packages/ui/src/components/Project/selection/useProjectCardMarquee.tsx` (`2`)
  - `packages/ui/src/components/Project/shared/ProjectAgentStatusGlyph.tsx` (`1`)
  - `packages/ui/src/components/Project/shared/ProjectBadge.tsx` (`1`)
  - `packages/ui/src/components/Project/shared/ProjectTone.tsx` (`3`)
  - `packages/ui/src/components/Project/shared/ProjectViewModeDropdown.tsx` (`1`)
  - `packages/ui/src/components/Project/tasks/KanbanBoard.tsx` (`1`)
  - `packages/ui/src/components/Project/tasks/KanbanCard.tsx` (`3`)
  - `packages/ui/src/components/Project/tasks/KanbanCardMedia.tsx` (`2`)
  - `packages/ui/src/components/Project/tasks/KanbanColumn.tsx` (`1`)
  - `packages/ui/src/components/Project/tasks/NewTaskSlot.tsx` (`2`)
  - `packages/ui/src/components/Project/tasks/ProjectList.tsx` (`5`)
  - `packages/ui/src/components/Project/tasks/ProjectListItemSurface.tsx` (`1`)
  - `packages/ui/src/components/Project/tasks/ProjectListOverflowToggle.tsx` (`1`)
  - `packages/ui/src/components/Project/tasks/TaskSectionView.tsx` (`1`)
- **`PromptInput`** (`33` files, `54` compiled fns):
  - `packages/ui/src/components/PromptInput/MentionChip.tsx` (`8`)
  - `packages/ui/src/components/PromptInput/MentionChipImageIcon.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/MentionChipTooltip.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/plugins/CommandChipNodeView.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/plugins/CommandChipPlugin.ts` (`1`)
  - `packages/ui/src/components/PromptInput/plugins/MentionChipNodeView.tsx` (`2`)
  - `packages/ui/src/components/PromptInput/plugins/MentionChipPlugin.ts` (`1`)
  - `packages/ui/src/components/PromptInput/PlusMenu/PlusButtonTrigger.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/prompt-input-command-chip-tooltip.tsx` (`2`)
  - `packages/ui/src/components/PromptInput/PromptInput.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputAttachmentRemoveBadge.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputCompactVisible.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputDictation.tsx` (`2`)
  - `packages/ui/src/components/PromptInput/PromptInputEditor.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputEditorFrame.tsx` (`2`)
  - `packages/ui/src/components/PromptInput/PromptInputHeaderTray.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputImageGrid.tsx` (`4`)
  - `packages/ui/src/components/PromptInput/PromptInputLinkMenus.tsx` (`2`)
  - `packages/ui/src/components/PromptInput/PromptInputModelPicker.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputSubmitButton.tsx` (`3`)
  - `packages/ui/src/components/PromptInput/PromptInputTipTapReadOnly.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/PromptInputTipTapStaticReadOnly.tsx` (`3`)
  - `packages/ui/src/components/PromptInput/PromptInputToolbar.tsx` (`3`)
  - `packages/ui/src/components/PromptInput/PromptInputVideoPreview.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/SkillCommandBadge.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/SubmitArrowIcon.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/TrayBrandIcon.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/use-dynamic-island-controller.ts` (`1`)
  - `packages/ui/src/components/PromptInput/use-prompt-input-chip-anchor-nudge.ts` (`1`)
  - `packages/ui/src/components/PromptInput/use-prompt-input-suggestion-dismiss-latch.ts` (`1`)
  - `packages/ui/src/components/PromptInput/use-prompt-input-suggestion-menu-state.ts` (`1`)
  - `packages/ui/src/components/PromptInput/use-prompt-input-suggestion-slots.tsx` (`1`)
  - `packages/ui/src/components/PromptInput/use-prompt-input-tray-controller.ts` (`1`)
- **`ScaledPreview`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/ScaledPreview/ScaledPreview.tsx` (`1`)
- **`Scm`** (`7` files, `8` compiled fns):
  - `packages/ui/src/components/Scm/RepoPicker/core/PickerCheckbox.tsx` (`1`)
  - `packages/ui/src/components/Scm/RepoPicker/core/PickerPopover.tsx` (`1`)
  - `packages/ui/src/components/Scm/RepoPicker/core/TargetPicker.tsx` (`1`)
  - `packages/ui/src/components/Scm/RepoPicker/core/use-picker-analytics.ts` (`1`)
  - `packages/ui/src/components/Scm/RepoPicker/core/use-picker-model.ts` (`1`)
  - `packages/ui/src/components/Scm/RepoPicker/pending-recent-picks.ts` (`1`)
  - `packages/ui/src/components/Scm/RepoPicker/SharedRepositoryPicker.tsx` (`2`)
- **`ScrollingPillRow`** (`1` file, `2` compiled fns):
  - `packages/ui/src/components/ScrollingPillRow/ScrollingPillRow.tsx` (`2`)
- **`Sidebar`** (`7` files, `31` compiled fns):
  - `packages/ui/src/components/Sidebar/AgentStatusIcon.tsx` (`6`)
  - `packages/ui/src/components/Sidebar/Sidebar.tsx` (`17`)
  - `packages/ui/src/components/Sidebar/SidebarCollapseClip.tsx` (`1`)
  - `packages/ui/src/components/Sidebar/SidebarContext.tsx` (`1`)
  - `packages/ui/src/components/Sidebar/SidebarGroupLabelRow.tsx` (`1`)
  - `packages/ui/src/components/Sidebar/SidebarNavigationContext.tsx` (`1`)
  - `packages/ui/src/components/Sidebar/SidebarSection.tsx` (`4`)
- **`SurfaceSidebar`** (`1` file, `18` compiled fns):
  - `packages/ui/src/components/SurfaceSidebar/SurfaceSidebar.tsx` (`18`)
- **`TabEmptyState`** (`5` files, `5` compiled fns):
  - `packages/ui/src/components/TabEmptyState/TabEmptyStateFrame.tsx` (`1`)
  - `packages/ui/src/components/TabEmptyState/TabEmptyStateInline.tsx` (`1`)
  - `packages/ui/src/components/TabEmptyState/TabEmptyStateOverlay.tsx` (`1`)
  - `packages/ui/src/components/TabEmptyState/TabEmptyStateSearch.tsx` (`1`)
  - `packages/ui/src/components/TabEmptyState/TabEmptyStateSections.tsx` (`1`)
- **`TabSystem`** (`9` files, `27` compiled fns):
  - `packages/ui/src/components/TabSystem/tab-content-renderer-context.tsx` (`3`)
  - `packages/ui/src/components/TabSystem/tab-drag-preview.tsx` (`1`)
  - `packages/ui/src/components/TabSystem/tab-system-bar.tsx` (`9`)
  - `packages/ui/src/components/TabSystem/tab-system-content.tsx` (`4`)
  - `packages/ui/src/components/TabSystem/tab-system-empty-state.tsx` (`1`)
  - `packages/ui/src/components/TabSystem/tab-system-stable-tab.tsx` (`1`)
  - `packages/ui/src/components/TabSystem/tab-system-variant-context.tsx` (`1`)
  - `packages/ui/src/components/TabSystem/tab-system.tsx` (`6`)
  - `packages/ui/src/components/TabSystem/use-tab-strip-drop.ts` (`1`)
- **`TilingSystem`** (`5` files, `5` compiled fns):
  - `packages/ui/src/components/TilingSystem/tiling-system-anchor.tsx` (`1`)
  - `packages/ui/src/components/TilingSystem/tiling-system-branch.tsx` (`1`)
  - `packages/ui/src/components/TilingSystem/tiling-system-drop-overlay.tsx` (`1`)
  - `packages/ui/src/components/TilingSystem/tiling-system-sash.tsx` (`1`)
  - `packages/ui/src/components/TilingSystem/tiling-system.tsx` (`1`)
- **`TodoList`** (`1` file, `4` compiled fns):
  - `packages/ui/src/components/TodoList/todo-list.tsx` (`4`)
- **`Tray`** (`44` files, `61` compiled fns):
  - `packages/ui/src/components/Tray/AgentRowContent.tsx` (`1`)
  - `packages/ui/src/components/Tray/Tray.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayAnswer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayBanner.tsx` (`9`)
  - `packages/ui/src/components/Tray/TrayBody.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayChipsAnswer.tsx` (`2`)
  - `packages/ui/src/components/Tray/TrayContent.tsx` (`3`)
  - `packages/ui/src/components/Tray/TrayDescription.tsx` (`2`)
  - `packages/ui/src/components/Tray/TrayDisplacedLayer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayEmpty.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayFileAnswer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayFill.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayFooter.tsx` (`2`)
  - `packages/ui/src/components/Tray/TrayFooterCheckbox.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeader.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderActionButton.tsx` (`2`)
  - `packages/ui/src/components/Tray/TrayHeaderBackButton.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderCloseButton.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderContent.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderDescription.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderExpandButton.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderIcon.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderLeading.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderLink.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderStepper.tsx` (`3`)
  - `packages/ui/src/components/Tray/TrayHeaderTitle.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderTitleAction.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderTitleRow.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayHeaderTrailing.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayIconActionButton.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayMarkdownDefaults.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayMoreRow.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayMotionBoundary.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayNumberAnswer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayOption.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayRankAnswer.tsx` (`2`)
  - `packages/ui/src/components/Tray/TrayRow.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayRowHoverActions.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayRows.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayScaleAnswer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TraySelectAnswer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayStep.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayTextAnswer.tsx` (`1`)
  - `packages/ui/src/components/Tray/TrayTitle.tsx` (`1`)
- **`UpdateLogs`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/UpdateLogs/UpdateLogs.tsx` (`1`)
- **`VoiceCall`** (`14` files, `37` compiled fns):
  - `packages/ui/src/components/VoiceCall/use-voice-start-slot-swap-guard.ts` (`1`)
  - `packages/ui/src/components/VoiceCall/voice-calls-source.ts` (`7`)
  - `packages/ui/src/components/VoiceCall/VoiceCallCard.tsx` (`2`)
  - `packages/ui/src/components/VoiceCall/VoiceCallChip.tsx` (`1`)
  - `packages/ui/src/components/VoiceCall/VoiceCallClock.tsx` (`1`)
  - `packages/ui/src/components/VoiceCall/VoiceCallControls.tsx` (`4`)
  - `packages/ui/src/components/VoiceCall/VoiceCallLine.tsx` (`1`)
  - `packages/ui/src/components/VoiceCall/VoiceCallReturnTray.tsx` (`1`)
  - `packages/ui/src/components/VoiceCall/VoiceCallStateTray.tsx` (`2`)
  - `packages/ui/src/components/VoiceCall/VoiceCallTranscript.tsx` (`6`)
  - `packages/ui/src/components/VoiceCall/VoiceCallTranscriptUnavailable.tsx` (`1`)
  - `packages/ui/src/components/VoiceCall/VoiceCallTranscriptView.tsx` (`4`)
  - `packages/ui/src/components/VoiceCall/VoiceCallTray.tsx` (`3`)
  - `packages/ui/src/components/VoiceCall/VoiceCallTraySettings.tsx` (`3`)
- **`WarningConfirmTray`** (`1` file, `1` compiled fn):
  - `packages/ui/src/components/WarningConfirmTray/WarningConfirmTray.tsx` (`1`)

### 6.3 Shared Hooks (`packages/ui/src/hooks/*` — `20` Files, `21` Compiled Functions)

- `packages/ui/src/hooks/use-animation-frame.ts` (`1`)
- `packages/ui/src/hooks/use-animation-sync-delay.ts` (`1`)
- `packages/ui/src/hooks/use-back-dismiss.tsx` (`2`)
- `packages/ui/src/hooks/use-dismiss-on-escape.ts` (`1`)
- `packages/ui/src/hooks/use-instant-disabled-change.ts` (`1`)
- `packages/ui/src/hooks/use-is-scrollable.ts` (`1`)
- `packages/ui/src/hooks/use-latest-ref.ts` (`1`)
- `packages/ui/src/hooks/use-live-announcement.ts` (`1`)
- `packages/ui/src/hooks/use-node-slot.ts` (`1`)
- `packages/ui/src/hooks/use-scroll-y-to-x.ts` (`1`)
- `packages/ui/src/hooks/use-success-indicator.ts` (`1`)
- `packages/ui/src/hooks/use-timeout.ts` (`1`)
- `packages/ui/src/hooks/use-virtual-anchor-position.ts` (`1`)
- `packages/ui/src/hooks/useCollapsibleOverflow.ts` (`1`)
- `packages/ui/src/hooks/useContentOverflow.ts` (`1`)
- `packages/ui/src/hooks/useCopyToClipboard.ts` (`1`)
- `packages/ui/src/hooks/useElementWidth.ts` (`1`)
- `packages/ui/src/hooks/useOverflowDetection.ts` (`1`)
- `packages/ui/src/hooks/useThrottledValue.ts` (`1`)
- `packages/ui/src/hooks/useTrailingCollapsibleOverflow.ts` (`1`)

### 6.4 Brand & Product SVG Icons (`packages/ui/src/icons/*` — `30` Files, `31` Compiled Functions)

- `packages/ui/src/icons/AnthropicLogo.tsx` (`1`)
- `packages/ui/src/icons/AtlassianLogo.tsx` (`1`)
- `packages/ui/src/icons/AzureDevOpsLogo.tsx` (`1`)
- `packages/ui/src/icons/BitbucketLogo.tsx` (`1`)
- `packages/ui/src/icons/CursorLogo.tsx` (`1`)
- `packages/ui/src/icons/DatabricksLogo.tsx` (`1`)
- `packages/ui/src/icons/DatadogLogo.tsx` (`1`)
- `packages/ui/src/icons/DiscordLogo.tsx` (`1`)
- `packages/ui/src/icons/EnterIcon.tsx` (`1`)
- `packages/ui/src/icons/FigmaLogo.tsx` (`1`)
- `packages/ui/src/icons/GitHubLogo.tsx` (`1`)
- `packages/ui/src/icons/GitlabLogo.tsx` (`1`)
- `packages/ui/src/icons/GoogleLogo.tsx` (`1`)
- `packages/ui/src/icons/GraphiteLogo.tsx` (`1`)
- `packages/ui/src/icons/GrokBotLogo.tsx` (`2`)
- `packages/ui/src/icons/LinearLogo.tsx` (`1`)
- `packages/ui/src/icons/MCPLogo.tsx` (`1`)
- `packages/ui/src/icons/MicrosoftTeamsLogo.tsx` (`1`)
- `packages/ui/src/icons/NotionLogo.tsx` (`1`)
- `packages/ui/src/icons/OpenAILogo.tsx` (`1`)
- `packages/ui/src/icons/PagerDutyLogo.tsx` (`1`)
- `packages/ui/src/icons/PluginDefaultIcon.tsx` (`1`)
- `packages/ui/src/icons/SentryLogo.tsx` (`1`)
- `packages/ui/src/icons/SharePointLogo.tsx` (`1`)
- `packages/ui/src/icons/SkillIcon.tsx` (`1`)
- `packages/ui/src/icons/SlackLogo.tsx` (`1`)
- `packages/ui/src/icons/SubagentIcon.tsx` (`1`)
- `packages/ui/src/icons/TailscaleLogo.tsx` (`1`)
- `packages/ui/src/icons/VerifiedIcon.tsx` (`1`)
- `packages/ui/src/icons/XAILogo.tsx` (`1`)

### 6.5 Code Tokenization & Slot Utilities (`packages/ui/src/utils/*` — `5` Files, `7` Compiled Functions)

- `packages/ui/src/utils/code-tokenizer/CodeTokenizerProvider.tsx` (`2`)
- `packages/ui/src/utils/shiki/useShikiHighlighter.ts` (`1`)
- `packages/ui/src/utils/shiki/useShikiLineTokenizer.ts` (`1`)
- `packages/ui/src/utils/slot-presence.ts` (`2`)
- `packages/ui/src/utils/useControllableState.ts` (`1`)

---

## 7. Named Exports of `workbench.anysphere-ui-automations.js` (`519` Symbols)

Extracted verbatim from the ESM `export { ... }` tail of [workbench.anysphere-ui-automations.js](file:///Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.anysphere-ui-automations.js):

### 7.1 React Components & Providers (`118`)

`ActionFormRenderer`, `ActionStatusIcon`, `ActionsSection`, `AgentSettingsForm`, `AsyncAgentsList`, `AutomationAvatar`, `AutomationPromptEditorCard`, `AutomationRowActions`, `AutomationRunSummaryBody`, `AutomationRunSummaryDialog`, `AutomationSection`, `AutomationsCompactSearchInput`, `AutomationsDisabledBanner`, `AutomationsGatesProvider`, `AutomationsListPageShell`, `AutomationsListSection`, `AutomationsListSectionLink`, `AutomationsListSummary`, `AutomationsListSummaryRetry`, `AutomationsNavProvider`, `AutomationsRuntimeProvider`, `AutomationsRuntimeStub`, `AutomationsToolbarPortalContext`, `ChangeOwnerModal`, `CloudAgentEffortMode`, `ConnectIntegrationButton`, `ConnectIntegrationButtonBase`, `CustomerEvalDefinitionForm`, `CustomerEvalDetailFormStack`, `CustomerEvalDetailFrame`, `CustomerEvalDetailShell`, `CustomerEvalRunHistory`, `CustomerEvalsList`, `CustomerEvalsTabbedList`, `EnvironmentSection`, `InlineAllowlistSelect`, `InlineAuthorSelect`, `InlineCronConfig`, `InlineGitCICompletedConfig`, `InlineGitLabelConfig`, `InlineGitPrConfig`, `InlineGitPullRequestReviewCommentConfig`, `InlineGitPushConfig`, `InlineLinearConfig`, `InlineMicrosoftTeamsChannelCreatedConfig`, `InlineMicrosoftTeamsConfig`, `InlinePagerDutyConfig`, `InlineRepoConfig`, `InlineSelect`, `InlineSentryConfig`, `InlineSlackChannelCreatedConfig`, `InlineSlackConfig`, `InlineSlackReactionAddedConfig`, `InlineTriggerButton`, `InlineTriggerText`, `InlineWebhookConfig`, `LegacyPrivacyModeBanner`, `LinearLogo`, `MakeDeployManagedModal`, `McpActionForm`, `McpServerSubmenu`, `McpStatusBadge`, `MemoriesSection`, `MicrosoftTeamsActionForm`, `MobileDropdownTrigger`, `MultiTriggerForm`, `PagerDutyLogo`, `PlatformTestModalShell`, `PrCommentActionForm`, `PrivateWorkerProviderDropdown`, `PrivateWorkerRepositoriesTooltipContent`, `PrivateWorkerTargetPicker`, `ProjectRoutineBadge`, `PromptTextareaWithMentions`, `PromptsSection`, `ReadOnlyWorkflowBanner`, `RepositoryBranchesPopup`, `ResolvedSlackConversationsProvider`, `RowActionsCell`, `RowDateCell`, `RowDurationCell`, `RowModelCell`, `RowStatusBadge`, `RowToolsCell`, `RowTriggerCell`, `RunFailureBanner`, `RunHistoryTable`, `RunSparkline`, `RunSummaryOverview`, `RunTriggerActivity`, `RunsFilterDropdown`, `ScmPickerFooterActionItem`, `SectionCaption`, `SentryLogo`, `SharedBranchPicker`, `SharedRepositoryPicker`, `SharedSlackConversationPicker`, `SingleTriggerCard`, `SlackActionForm`, `SlackLogo`, `StatCard`, `StickyToolbar`, `SuggestionIcon`, `TemplateCard`, `TemplateGallery`, `TemplateGalleryLayout`, `ToolValidationStatus`, `ToolValidationWarningModal`, `TriggerIcon`, `TriggerRow`, `UnifiedAgentsEmptyState`, `UnifiedAgentsTable`, `UnifiedAgentsToolbarMenu`, `UnifiedRowRuns`, `UnifiedToolGlyph`, `UnsavedChangesModal`, `WebhookConfigPanel`, `WebhookScopeChangeConfirmModal`

### 7.2 React Hooks (`14`)

`useAgentFormState`, `useAutomationPrivateWorker`, `useAutomationsGate`, `useAutomationsGateOrOff`, `useAutomationsNavigate`, `useAutomationsRuntime`, `useDebounceValue`, `useLoadEditingAgent`, `useOptionalAutomationsRuntime`, `usePrivateWorkerFormState`, `useResolvedSlackConversations`, `useRunHistoryColumns`, `useRunSummary`, `useValidateAutomationToolsStateMachine`

### 7.3 Exported Constants & Registries (`65`)

`ACCESS_EDIT`, `ACCESS_PRIVATE`, `ACCESS_VIEW`, `ACTION_REGISTRY`, `AGENT_SERVE_DEPLOYMENT_LIST_CAP`, `APPROVAL_AGENT_MANAGED_TYPE`, `APPROVAL_AGENT_METADATA_MARKER`, `AUTOMATIONS_INLINE_MENU_MIN_WIDTH`, `AUTOMATIONS_LIST_SCOPE_QUERY_PARAM`, `AUTOMATIONS_MENU_SIZE`, `AUTOMATIONS_ROW_ACTIONS_MENU_WIDTH`, `AUTOMATION_APPEARANCE_COLOR_HEX`, `AUTOMATION_RUN_ACTION_STATUS_VM_CASES`, `AUTOMATION_RUN_DISPLAY_STATUS_VM_CASES`, `AUTOMATION_RUN_STATUS_VM_CASES`, `AUTOMATION_RUN_TRIGGER_VM_TYPES`, `AUTOMATION_TOOLTIP_STYLE`, `AUTOMATION_VISIBILITY_SCOPES`, `BUILTIN_ACTION_TYPES`, `CUSTOMER_EVAL_STATIC_METRIC_OPTIONS`, `CUSTOMER_EVAL_STATIC_METRIC_TOOL_CALL_COUNT`, `DAYS_OF_WEEK`, `DEFAULT_AUTOMATIONS_SUGGESTED_TEMPLATE_NAMES`, `DEFAULT_AUTOMATION_ICON`, `DEFAULT_DYNAMIC_POPULAR_TEMPLATE_IDS`, `DEFAULT_ENABLED_ACTION_TYPES`, `DEFAULT_ENVIRONMENT_SELECTION_LABEL`, `DEFAULT_NEW_REPOSITORY_LABEL`, `DEFAULT_UNIFIED_FILTERS`, `DEFAULT_UNIFIED_SORT`, `DEPLOYMENT_SLUG_PATTERN`, `DEPLOYMENT_SLUG_RULE`, `DYNAMIC_POPULAR_TEMPLATE_REPLACEMENT_IDS`, `GITLAB_COM_UUID`, `GIT_PR_EVENT_SUBTYPE_LABELS`, `INITIAL_CUSTOMER_EVAL_DRAFT`, `INITIAL_PRIVATE_WORKER`, `LEGACY_PRIVACY_MODE_DOCS_URL`, `LEGACY_PRIVACY_MODE_ERROR_CODE`, `LINEAR_EVENT_TYPE_LABELS`, `LOADING_SUMMARY`, `MANAGED_AGENTS_ONBOARDING_AGENT_QUERY_PARAM`, `MCP_DISABLED_BY_TEAM_ADMIN_LABEL`, `MULTI_REPO_COMPATIBILITY_MESSAGE`, `NOOP_PRIVATE_WORKER_CALLBACKS`, `ORIGIN_CHECKOUT_DISABLED_ERROR_CODE`, `ORIGIN_REPO_NODE_ID_PREFIX`, `PAGERDUTY_EVENT_TYPE_LABELS`, `RUN_HISTORY_DAYS`, `RUN_SUMMARY_WINDOWS`, `SCM_REPOSITORY_DROPDOWN_MENU_WIDTH_PX`, `SCM_REPOSITORY_DROPDOWN_MULTI_REPO_MENU_WIDTH_PX`, `SCM_TRIGGER_PROVIDER_LABELS`, `SECURITYBOT_METADATA_MARKER`, `SECURITY_AGENT_MANAGED_TYPES`, `SENTRY_EVENT_TYPE_LABELS`, `SWITCH_TO_ME`, `SWITCH_TO_SA`, `TEMPLATE_AVATAR_COLORS`, `TEMPLATE_FALLBACK_ICONS`, `TEMPLATE_GALLERY_FILTERS`, `TEMPLATE_ICON_OVERRIDES`, `UNIFIED_SORT_OPTIONS`, `UNIFIED_STATUS_OPTIONS`, `UNIFIED_TYPE_OPTIONS`

### 7.4 State Builders, Cron/Regex Validators, View-Model & SCM/Slack/MCP Helpers (`322`)

`addGitCICompletedRepo`, `addGitLabelRepo`, `addGitPrOrg`, `addGitPrRepo`, `addSlackChannel`, `applyDefaultAutomationScopeToDraft`, `areAllTriggersFullyConfigured`, `areRepositoriesMultiRepoCompatible`, `automationAppearanceColorIdFromHex`, `automationAppearanceFromWire`, `automationAppearanceToWire`, `automationRunViewModelEquals`, `automationToolsFromActions`, `automationViewToUnifiedRow`, `automationsListScopeForAnalytics`, `automationsListScopeSearchParam`, `automationsListScopeTabs`, `buildAutomationAgentOptionsPayload`, `buildDuplicateWorkflowData`, `buildGithubOrgTargetValue`, `buildIdTemplateGallerySections`, `buildMcpPluginByServerName`, `buildMcpServerLogoResolver`, `buildMultiTriggerWorkflowDraft`, `buildNamedTemplateGallerySections`, `buildOriginOrgTargetValue`, `buildOriginRepoCloneUrl`, `buildOriginRepoNodeId`, `buildOriginRepoPickerRow`, `buildRepoConfigIdentity`, `buildRepositoryUrl`, `buildUnifiedAgentRows`, `buildWorkflowMultiRepoConfig`, `chainFingerprint`, `channelLabel`, `channelToolIcon`, `clampToMultiRepoSelectionLimit`, `clearCachedBranch`, `computeSummaryFromRuns`, `consumePendingEnableRequest`, `consumePendingTestRequest`, `countActiveUnifiedFilters`, `createCronTriggerDraftState`, `createGitCICompletedTriggerDraftState`, `createGitIssueCommentTriggerDraftState`, `createGitLabelTriggerDraftState`, `createGitPrTriggerDraftState`, `createGitPullRequestReviewCommentTriggerDraftState`, `createGitPullRequestReviewTriggerDraftState`, `createGitPushTriggerDraftState`, `createGitReviewThreadTriggerDraftState`, `createGitWorkflowRunTriggerDraftState`, `createLinearTriggerDraftState`, `createMicrosoftTeamsChannelCreatedTriggerDraftState`, `createMicrosoftTeamsTriggerDraftState`, `createPagerDutyTriggerDraftState`, `createSentryTriggerDraftState`, `createSlackChannelCreatedTriggerDraftState`, `createSlackReactionAddedTriggerDraftState`, `createSlackTriggerDraftState`, `createStorageRecentReposAdapter`, `createWebhookTriggerDraftState`, `customerEvalDetailContentStyleForProps`, `customerEvalDetailFormStackStyleForProps`, `dashboardAgentNameColumnFlexWidth`, `dedupeMicrosoftTeams`, `defaultAutomationsListScope`, `defaultBrowserAgentSettingsPlatformCapabilities`, `defaultBrowserAsyncAgentsListPlatformCapabilities`, `deploymentSourceUrl`, `deploymentSparklineLastDayMs`, `deploymentToUnifiedRow`, `deriveAccessLevel`, `deriveDefaultScope`, `derivePrivateWorkerStateFromLabels`, `deriveRecentRunTargets`, `deriveRunAs`, `deriveSlackBotMembershipWarnings`, `derivedAutomationAppearance`, `derivedAutomationColorId`, `derivedDeploymentAppearance`, `describeDeploymentSource`, `describeUtcCronSchedule`, `extractRepoSlug`, `filterMicrosoftTeamsOptions`, `filterRuns`, `filterRunsForVisibleWorkflows`, `filterTemplates`, `findLinkableTextForVm`, `findReusableNoRepoAutomationEnvironment`, `findStoredRepoSelectionValue`, `flatRunHistory`, `formTriggersNeedGithubUserSuggestions`, `formatBotMembershipWarning`, `formatMicrosoftTeamsChannelLabel`, `formatOriginRepoPickerDisplayName`, `formatPrivateTriggerRiskWarning`, `formatPrivateWorkerRepository`, `formatRelativeTime`, `formatRepoDisplayName`, `formatRepoFullName`, `formatRunTimestamp`, `formatSlackConversationFallbackLabel`, `formatSlackConversationLabel`, `formatTimestamp`, `generateCronExpression`, `getActionContextLabelForVm`, `getActionErrorDescriptionForVm`, `getActionTypeLabel`, `getActionUrlForVm`, `getActionsSummaryForVm`, `getAutomationPermissions`, `getAutomationRunRetryStateForVm`, `getAutomationScopeCopy`, `getAutomationScopeGroupLabel`, `getChannelsFromConfig`, `getCompactTriggerDisplayName`, `getCronTriggerData`, `getDefaultWorkflowData`, `getDisplayTriggerType`, `getDynamicPopularTemplateIds`, `getFailureCtaHrefForVm`, `getFromCursorAgentOnboardingPath`, `getGitCICompletedTriggerData`, `getGitLabelTriggerData`, `getGitOrgTargetDisplayName`, `getGitTriggerData`, `getHumanReadableMcpError`, `getLinearTriggerData`, `getLocalTimezoneAbbreviation`, `getManagedAgentsOnboardingAgentPath`, `getManagedAgentsOnboardingEntry`, `getManagedAgentsOnboardingEntryLabel`, `getManagedAgentsOnboardingEntryPath`, `getMicrosoftTeamsOptionLabel`, `getMissingSlackConversationIds`, `getMultiRepoCompatibilityKey`, `getMultiRepoSelectionDisabledReason`, `getMultiRepoSelectionLimitMessage`, `getMultiRepoSelectionLimitReason`, `getPagerDutyTriggerData`, `getPrivateWorkerRepositories`, `getPublicSlackConversationsWithoutBotMembership`, `getRe2RegexValidationError`, `getReposFromConfig`, `getRepositoryProviderKey`, `getRepositoryProviderKeyFromStored`, `getRepositorySelectionKey`, `getRepositorySelectionSummary`, `getRepositoryUrl`, `getResolvedPublicSlackConversation`, `getResolvedPublicSlackConversations`, `getResolvedSlackChannelConversation`, `getResolvedSlackChannelConversations`, `getResolvedSlackConversation`, `getRunActionStatusLabelForVm`, `getRunDisplayStatusForVm`, `getRunFailureDisplayForVm`, `getRunStatusDisplayLabelForVm`, `getRunStatusLabel`, `getRunStatusLabelForVm`, `getRunTriggerTypeLabelForVm`, `getSentryTriggerData`, `getSkipReasonDisplayForVm`, `getSlackChannelCreatedTriggerData`, `getSlackChannelsWithoutBotMembership`, `getSlackConversationIdsFromFormState`, `getSlackReactionAddedTriggerData`, `getSlackRegexValidationError`, `getSlackTriggerData`, `getTemplateColor`, `getTemplateColorIndex`, `getTemplateFallbackIcon`, `getTemplateGalleryCategoryColor`, `getTriggerDescriptionForVm`, `getTriggerDetailTextForVm`, `getTriggerDraftFormStateSource`, `getTriggerLabel`, `getTriggerTypeLabel`, `getTriggerUrlForVm`, `getUnifiedCreatedByOptions`, `getUsedTemplateIdsForCurrentUser`, `getWebhookAuthHeaderPermissions`, `getWorkflowEnvironmentRepoTooltip`, `getWorkflowEnvironmentRepos`, `getWorkflowRepoCountLabel`, `getWorkflowRepositorySelectionValue`, `groupRunsByChain`, `hasAnyTriggerNeedingAuth`, `hasAutomationPrefillSearchParam`, `hasDistinctFilledGlyph`, `highlightMatches`, `importCandidateModel`, `importDeployActionLabel`, `importDeployBody`, `isAtMultiRepoSelectionLimit`, `isAutomationsListScope`, `isCancelledAutomationRunForVm`, `isFailedRunWithoutComposerForVm`, `isGitAddTriggerType`, `isHiddenNoRepoAutomationEnvironment`, `isMcpServerDisabledByTeamAdmin`, `isMcpServerMissing`, `isOriginCloudAgentRepository`, `isOriginRepoNodeId`, `isOriginRepoUrlForVm`, `isOriginRunForVm`, `isProbeableHttpMcpServer`, `isScmTriggerProvider`, `isServiceAccountVisibilityScope`, `isSpecificPeopleGithubAllowlist`, `isSupersededAutomationRunForVm`, `isTeamAutomationScope`, `isTeamAutomationsListScope`, `isTeamScopedRuntime`, `isTemplateGalleryCatalogReady`, `isUnifiedListLoading`, `isUserRunTeamEditableVisibilityScope`, `judgedMetricBoundError`, `liveV1DeploymentForSlug`, `localHourToUtc`, `matchMcpServersByAuthRefs`, `memberProjectOptions`, `mergeRecents`, `mergeSlackConversationsWithAdditionalIds`, `microsoftTeamsChannelKey`, `microsoftTeamsOptionKey`, `microsoftTeamsTeamKey`, `needsSlackConversationsForDuplicateRemap`, `newHourlyCronExpression`, `normalizeAutomationPrefillWorkflowData`, `normalizeCloudAgentEffortMode`, `normalizeMcpUrl`, `normalizeRepoUrlForEnvironmentIdentity`, `normalizeRepoUrlForWeb`, `normalizeSlackConversationIds`, `orderBranchNamesForQuery`, `parseAutomationPrefillFromSearchParams`, `parseAutomationsListScope`, `parseCronForDisplay`, `parseGitOrgTargetValue`, `parseManagedAgentsOnboardingAgentId`, `parseOriginRepoCloneUrl`, `parseScheduleFromCron`, `parseScheduleType`, `persistedWorkflowHasBlockingEnableIssues`, `privateWorkerPickerMachine`, `processAvailableModels`, `recentDismissalStoreIn`, `recentRepoIdentityKey`, `recordStoredRecentRepo`, `removeGitCICompletedRepo`, `removeGitLabelRepo`, `removeGitPrOrg`, `removeGitPrRepo`, `removeSlackChannel`, `reorderWithCachedAndDefault`, `replaceGitPrOrg`, `replacedV1Deployment`, `repoFromWorkflowEnvironmentEntry`, `repoHostOwnerName`, `repoMatchesStored`, `repoOwnerName`, `repoScanTarget`, `repositoryUrlKey`, `resolveAutomationAppearance`, `resolveDefaultBranch`, `resolveMcpServerStatusTarget`, `resolvePinnedBranch`, `resolveSlackConversationLabel`, `resolveTemplateFilledIcon`, `resolveTemplateMcpActionsForPrefill`, `runHistoryFromBuckets`, `runHistoryFromDaily`, `scopeChangeNeedsConfirmation`, `selectOriginBranches`, `setPendingEnableRequest`, `setPendingTestRequest`, `shouldShowClearRepositorySelection`, `shouldShowDefaultEnvironmentMenuSelection`, `shouldWarnForServiceAccountScopePromotion`, `shouldWarnForUserTeamEditableScopeSelection`, `shouldWarnForWebhookScopeChange`, `slackConversationsToNameMap`, `slugsHiddenByFullList`, `sortActionsByTimestampForVm`, `sortUnifiedRows`, `splitRepoOwnerAndName`, `storedRecentsKeys`, `stripBranchRefPrefix`, `summarizeMcpServersAuth`, `toAutomationsModelListOptions`, `toRecentRepoEntry`, `toWorkflowEnvironmentRepoEntry`, `toolIconFromLogoKind`, `triggerTypeFromDraft`, `unifiedDeploymentSummary`, `unifiedRowMatchesFilters`, `updateCronExpression`, `updateGitCICompletedBranch`, `updateGitCICompletedCondition`, `updateGitCICompletedIgnoreBaseFailures`, `updateGitCommentContains`, `updateGitCommentContainsIsRegex`, `updateGitCommenterAllowlist`, `updateGitLabelField`, `updateGitPrTargetMode`, `updateGitPushBranch`, `updateGitPushRepo`, `updateGitUserAllowlist`, `updateLinearProjects`, `updateLinearTeams`, `updateSlackBlockUnauthenticated`, `updateSlackChannelCreatedNameContains`, `updateSlackCompletionCustomEmoji`, `updateSlackCompletionMode`, `updateSlackMessageContains`, `updateSlackMessageContainsIsRegex`, `utcHourToLocal`, `validateCronExpression`, `windowLastDayMs`, `withJudgedMetricBoundInput`

---

## 8. Companion `@anysphere/cursor-ui` Boundary (`229` Files) & Takeaways for OpenAgents

### 8.1 `@anysphere/cursor-ui` (`packages/cursor-ui/src/components/*` — `229` Files, `685` Compiled Functions)

While `@anysphere/ui` owns reusable primitives, transcript building blocks, `PromptInput`, `RichTextEditor`, `ModelPicker`, and `Automations`, Cursor places domain-coupled product pages and SaaS workflows in sibling `@anysphere/cursor-ui`:

| `@anysphere/cursor-ui` Directory | Files | Compiled Fns | Domain Surface |
| --- | ---: | ---: | --- |
| `components/AgentGlyph` | `3` | `3` | Bot marks, agent appearance glyphs, and project work indicators |
| `components/AgentHostRows` | `4` | `12` | Auto-routing, environment status, optimistic planning, and stream-error transcript rows |
| `components/AppPublish` | `16` | `48` | Cloud app preview/publish cards, branch views, access selects, and proposal dialogs |
| `components/AppSecrets` | `8` | `21` | App secret binding cards, scope trays, and request approval views |
| `components/AppsTelemetry` | `2` | `5` | Publish and secrets telemetry hooks |
| `components/ArtifactMedia` | `4` | `6` | Agent artifact file, preview, text-reference, and video cards |
| `components/AutomationOverview` | `1` | `9` | Automation summary header and overview page |
| `components/AutomationsList` | `1` | `2` | Top-level Automations list page wrapper |
| `components/AutomationsUpgrade` | `1` | `2` | Pro/Team upgrade prompt card for cloud automations |
| `components/AutomationsUsageGate` | `1` | `4` | Quota and billing gate for background automations |
| `components/Breadcrumb` | `1` | `2` | Workspace/route breadcrumb wrapper over `@anysphere/ui` Breadcrumb |
| `components/Bugbot` | `42` | `118` | PR review bot onboarding, analytics charts, repo rules, learning dialogs, and kill-switch UI |
| `components/CanvasShare` | `1` | `2` | Share popover for interactive `cursor/canvas` pages |
| `components/CollectPaymentMethod` | `1` | `1` | Stripe payment-method collection dialog |
| `components/ComposerMentionPreview` | `2` | `12` | Hover preview cards for `@file`, `@folder`, `@git`, and `@symbol` mentions |
| `components/ComposerSlashMenu` | `5` | `11` | `/` command & skill autocomplete menu (`ComposerSlashMenuList`, tooltips, footnotes) |
| `components/ContextUsageTray` | `1` | `3` | Token breakdown tray (`300k` / `1M` context bar + 8-category usage tree) |
| `components/CursorProductCard` | `1` | `1` | In-app feature upsell/discovery card |
| `components/Customize` | `20` | `52` | Unified Rules, Skills, Hooks, MCP servers, and Plugins management settings view |
| `components/Debug` | `7` | `27` | Debug-mode agent configuration, repositories, triggers, Slack, and run history |
| `components/DeployedAgentAccess` | `2` | `5` | RBAC principal picker and access controls for cloud-deployed agents |
| `components/DeployedAgentActions` | `5` | `9` | Alias tokens, share dialog, and danger-zone controls for deployed agents |
| `components/DeployedAgentConnectors` | `1` | `7` | Connector bindings (GitHub, Slack, Linear) for deployed agents |
| `components/DeployedAgentFiles` | `1` | `5` | Workspace file browser for cloud-deployed agents |
| `components/DeployedAgentHistory` | `1` | `7` | Execution history timeline for deployed agents |
| `components/DeployedAgentLogs` | `1` | `7` | Live tail & historical container logs for deployed agents |
| `components/DeployedAgentMachine` | `1` | `9` | VM size, CPU/RAM, and container image settings for deployed agents |
| `components/DeployedAgentPlayground` | `1` | `3` | Interactive chat playground against a deployed agent endpoint |
| `components/DeployedAgents` | `2` | `14` | Deployed agent overview and detail page shell |
| `components/DeployedAgentSecrets` | `1` | `4` | Encrypted environment secret bindings for deployed agents |
| `components/DeployedAgentSessions` | `1` | `5` | Session list and inspector for deployed agents |
| `components/DeployedAgentSlack` | `2` | `19` | Slack channel/bot installation dialogs for deployed agents |
| `components/DeployedAgentSummary` | `5` | `9` | Usage sparklines, MCP logo stacks, and summary cards |
| `components/DetailHeader` | `2` | `10` | Shared detail-page header and share menu |
| `components/EnvSetup` | `13` | `24` | Cloud sandbox environment setup script editor, diff review, network policy, and secrets |
| `components/FromCursor` | `2` | `2` | Curated first-party Cursor agent templates page |
| `components/MachinePressure` | `2` | `3` | Host CPU/memory pressure indicator dot and hint tooltip |
| `components/ManagedAgentEditor` | `6` | `21` | Managed team agent editor (MCP servers, run scope, tools, triggers) |
| `components/ManagedAgentSettings` | `4` | `5` | Managed agent toggles, sections, and disable survey |
| `components/ManagedAgentsOnboarding` | `6` | `21` | Multi-step onboarding wizard for team managed agents |
| `components/McpServerConfigForm` | `1` | `3` | Declarative stdio/SSE/HTTP MCP server configuration form |
| `components/McpServerConfigMenu` | `1` | `14` | Contextual status, OAuth, and tool-toggle menu for MCP servers |
| `components/PlanExecutionCard` | `1` | `3` | Interactive Plan step checklist + restore button inside transcripts |
| `components/Plugins` | `6` | `20` | Marketplace grid, installed plugin cards, and plugin configuration dialog |
| `components/PrRateLimitBanner` | `1` | `1` | GitHub/GitLab PR rate-limit warning banner |
| `components/PrRouting` | `2` | `7` | Automated PR routing agent list and recent runs |
| `components/PrRoutingAgentEditor` | `1` | `9` | PR routing rule & agent detail editor |
| `components/PullRequestLink` | `1` | `1` | Status-aware PR link pill content |
| `components/Rollouts` | `11` | `41` | Staged rollout board, issue pages, band panels, and environment views |
| `components/Secrets` | `6` | `13` | Secret creation/editing modals, scope pickers, and masked value fields |
| `components/SecretsTable` | `4` | `6` | Paginated team/user secrets table with copy indicators |
| `components/SecurityAgentDetail` | `2` | `6` | Security agent check definitions and findings detail page |
| `components/SecurityAgents` | `8` | `13` | Continuous security-scanning agents table, stats, and repo enablement dialogs |
| `components/ShareAccess` | `1` | `13` | Conversation/artifact visibility and ACL sharing section |
| `components/SharePopover` | `1` | `4` | Quick link-sharing popover |
| `components/SimulatedAction` | `1` | `1` | Preview/dry-run action row |

### 8.2 Key Architectural Takeaways for OpenAgents (`web/src/ui/` & `effect/ui`)

1. **Strict Two-Layer UI Boundary (`web/src/ui/` vs `web/src/client/`):** Cursor's clean split between `@anysphere/ui` (pure token-styled primitives + prop-driven agent transcript/composer views with zero direct RPC singletons) and `@anysphere/cursor-ui` / `molten-glass` mirrors and validates OpenAgents' `check-ui-only.mjs` boundary (`web/src/ui/` owns all raw DOM controls and design-system primitives; `web/src/client/` composes them with Effect state/commands).
2. **Synchronized Spinner Epoch (`--cursor-spinner-sync-epoch-ms`):** Stamping a single `:root` animation epoch CSS variable so every concurrent spinner in a multi-tool / multi-subagent turn rotates in phase is a zero-JS-tick visual polish win worth adopting in `web/src/styles/components.css`.
3. **Window-Refocus Outside-Press Guard (`use-outside-press-window-refocus-guard.ts`):** Ignoring synthetic outside-pointer/focus dismissals immediately when an Electron window regains OS focus prevents `Cmd+Tab` from accidentally closing open model pickers, `@` menus, or settings popovers.
4. **Host-Injected `CodeTokenizerProvider` + Off-Thread Worker Pool:** Passing tokenization via context (`MonacoCodeTokenizerProvider` in IDE hosts vs `highlight-worker.cjs` / `diff-worker.cjs` / `mermaid-renderers.cjs` in standalone Electron) avoids loading duplicate syntax highlighters on the UI thread.
5. **Explicit `@layer` Order Header Shared Across Static & Runtime Sheets:** Declaring `@layer` order once at the top of every entry stylesheet eliminates build-order specificity bugs without resorting to `!important`.
