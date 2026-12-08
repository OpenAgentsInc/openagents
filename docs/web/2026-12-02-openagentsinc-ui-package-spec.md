# `@openagentsinc/ui` — Unified Design System & Agent UI Package Specification

- **Status:** Implemented in `packages/ui/` (post-#14277 unified root workspace)
- **Date:** 2026-12-02
- **Canonical Package Name:** `@openagentsinc/ui`
- **Repository Path:** `packages/ui/` *(promoted from `web/packages/ui/` during #14277)*
- **License:** Apache-2.0
- **Update 2026-12-07:** The interactive terminal was removed. The `@openagentsinc/ui/terminal` subpath, `TerminalLazy`, `TerminalMount`, `TerminalWorkspace`, the Ghostty WASM runtime and `shared/pty-protocol.ts` no longer exist. The sections below that mention them describe the plan as written on 2026-12-02.
- **Target Hosts:** OpenAgents Web (`web/` SSR + SPA & `OpenAgentsInc/openagents.com`), OpenAgents Electron Desktop (`apps/desktop/` `BareApp` + IDE Workbench), OpenAgents iOS (`apps/ios/` WKWebView `build:mobile`), OpenAgents Android (`apps/android/`), and standalone external `effect/ui` consumers.

---

## 1. Purpose & Motivation

OpenAgents' presentation layer currently spans **`136` files (`47,185` lines)** in `web/src/ui/`, **`19` CSS stylesheets (`19,848` lines)** in `web/src/styles/` + `web/src/*.css`, **`12` pure view components** mixed alongside **`18` stateful query/command containers** in `web/src/client/components/`, and **`4` component showcase pages** in `web/src/client/pages/Ui*.ts`.

While `web/scripts/check-ui-only.mjs` already enforces that `web/src/client/` uses `web/src/ui/` controls and semantic tokens, keeping the UI library as an internal subfolder (`web/src/ui/`) rather than a first-class workspace package (`@openagentsinc/ui`) creates four concrete problems:

1. **Upward Dependency Leakage (`20` upward imports):** Today, `28` files inside `web/src/ui/` reach upward into `../shared/*.ts` (`wire.ts`, `composer.ts`, `workspace.ts`, `pty-protocol.ts`, `i18n.ts`, etc.) and `../../mcp/ext/Apps.ts`, coupling reusable UI components to app-level server/shared modules and preventing standalone typechecking or packaging.
2. **Coarse Barrel Imports vs. Host Bundle Budgets:** `web/src/ui/index.ts` re-exports primitives, heavy workbench panes (`PullRequestReviewPane`, `PreviewPane`, `WorkflowRunsPanel`), and lazy terminal loaders from a single barrel, whereas our three ship targets have strict, distinct bundle invariants:
   - **Mobile (`pnpm --dir web build:mobile` → `apps/ios`):** Must contain **zero `.wasm`** (`ghostty-vt.wasm` is `811.5 KiB` and strictly forbidden by `apps/ios/check.sh`) and **zero ProseMirror bytes**.
   - **Desktop Bare (`apps/desktop/` & `build:bare`):** Single-round-trip initial chunk (`openagents://`), minimal CSS (`bare.css` without public-marketing/countdown rules), optional on-demand IDE/terminal chunks.
   - **Full Web (`build` & `openagents.com`):** Full SSR + hydration, ProseMirror `OAComposer`, Ghostty WebGL/WASM terminal, 3D project graphs, and workbench panes.
3. **Mixed CSS Cascade Layers & Route Stylesheets:** `web/src/styles/` mixes core token/primitive rules with route-specific stylesheets (`home-countdown.css`, `public-projects.css`, `login.css`) and previously mixed `@layer theme` blocks with unlayered `[data-theme="dark"]` selectors, causing subtle specificity collisions across the 8 workspace color themes.
4. **Cross-App & Open-Source Reuse:** Sibling Effect v4 libraries in this repository already live cleanly as standalone workspace packages under `web/packages/*` (`@openagentsinc/effect-acp` in `web/packages/effect-acp` and `@openagentsinc/effect-3d` in `web/packages/effect-3d`). Extracting `@openagentsinc/ui` into `web/packages/ui/` completes that modular architecture across `web/`, `apps/desktop/`, and `OpenAgentsInc/openagents.com` (`vendor/openagents`).

---

## 2. Design Principles (Synthesized Against `@anysphere/ui`)

Comparing Cursor `3.31.15`'s `@anysphere/ui` (`packages/ui/`, `729` files — audited in [12-anysphere-ui-package-audit.md](../research/cursor/12-anysphere-ui-package-audit.md)) with OpenAgents' Effect v4 / `effect/ui` stack establishes what to adopt directly and what to reject:

| Architectural Dimension | Cursor `@anysphere/ui` (`packages/ui`) | OpenAgents `@openagentsinc/ui` (`web/packages/ui`) |
| --- | --- | --- |
| **UI Runtime** | React 19 + AOT React Compiler (`1,528` compiled fns) + SolidJS `react-bridge.js` | **Pure Effect v4 + `effect/ui` (`Html.component`, `Mount`, `Command`, `Subscription`)** — zero React, zero VDOM bridge, native SSR + `TestHost` `HtmlPlay` |
| **Styling Engine** | StyleX (`6,825` atomic `.ui-*` rules) + Dart Sass (`@layer anysphere.*`) | **Semantic CSS Custom Properties + Tailwind v4 + `oa-*` / `data-slot` contracts** under a deterministic 9-layer `@layer oa.*` cascade (zero StyleX build runtime) |
| **Package Boundary** | `@anysphere/ui` (pure primitives + prop-driven agent UI) vs. `@anysphere/cursor-ui` & `molten-glass` (RPC/store views) | **`@openagentsinc/ui` (100% pure prop/event/port-driven UI + view schemas)** vs. **`web/src/client/` (Effect `Query`, `Command`, Confect/Convex, WorkOS, & native bridges)** |
| **Subpath Splitting** | `54` subpath entrypoints (`ui.js`, `ui-tokens.stylex.js`, lazy `9.1 MB` `ui-automations.js`) | **`16` explicit ESM subpath exports** (`primitives`, `ai`, `composer`, `composer/prosemirror`, `workbench`, `terminal`, `desktop-kit`, `tokens`, `icons`, `contracts`, `styles/*.css`) |
| **Rich Composer** | Pooled TipTap v3 + ProseMirror (`~400+ KB` TipTap wrapper) | **`OAComposer` behind `ComposerEditorPort`** (`textarea` adapter by default on Bare/Mobile; direct headless ProseMirror in `@openagentsinc/ui/composer/prosemirror` with zero TipTap) |
| **Syntax & Diff Highlighting** | `CodeTokenizerProvider` context (Monaco `ILanguageService` or Shiki worker) | **`CodeTokenizerPort` Effect `Context.Tag` / prop seam** (lightweight regex/line-window tokenizer by default; optional Web Worker / host grammar adapter) |
| **Motion & Polish** | `--cursor-spinner-sync-epoch-ms` phase lock + `use-outside-press-window-refocus-guard` | **Adopt both natively:** `:root { --oa-spinner-epoch-ms }` phase-locked spinners + Electron/browser window-refocus outside-press guard in `Popover`/`Menu`/`Dialog`/`ModelPicker` |

### Hard Package Invariants for `@openagentsinc/ui`

1. **Zero upward or sibling app imports:** No file under `web/packages/ui/` may import from `web/src/{client,server,acp,mcp,opencode,sandbox,shared}/`, `web/confect/`, `web/convex/`, or `apps/*`.
2. **Zero network, RPC, auth SDK, or persistence singletons:** Components in `@openagentsinc/ui` communicate strictly via typed props (`Schema.Struct`), typed emitted events (`UiSchema.TaggedEnum` / message callbacks), and optional Effect `Context` ports (`ComposerEditorPort`, `CodeTokenizerPort`).
3. **Zero raw HTML form controls outside `@openagentsinc/ui/primitives` & `composer`:** Enforced across `web/src/client/` and `apps/desktop/src/renderer/` by `check:ui`.
4. **Zero `.wasm` outside `@openagentsinc/ui/terminal` and zero ProseMirror outside `@openagentsinc/ui/composer/prosemirror`:** Importing `@openagentsinc/ui`, `@openagentsinc/ui/primitives`, `@openagentsinc/ui/ai`, or `@openagentsinc/ui/composer` (core shell + textarea adapter) never pulls WASM or `prosemirror-*` into Mobile or Bare bundles.
5. **USD credits only & zero third-party branding leaks:** All credit/usage formatting and specimens in `@openagentsinc/ui` display USD only (for example `\$10.00`), enforced by `check:ui` and `check:public-boundary`.

---

## 3. Where `@openagentsinc/ui` Lives: Location Evaluation

We evaluated three candidate repository paths against OpenAgents' build, hook, and licensing invariants:

| Candidate Path | Verdict | Engineering Rationale |
| --- | --- | --- |
| **`web/packages/ui/`** *(Recommended)* | **Selected** | 1. **Workspace alignment:** `web/pnpm-workspace.yaml` already declares `packages: ['packages/*']` and hosts `@openagentsinc/effect-acp` (`web/packages/effect-acp`) and `@openagentsinc/effect-3d` (`web/packages/effect-3d`).<br>2. **Single lockfile & dependency store:** Shares `web/pnpm-lock.yaml` (`effect@4.2.0`, `prosemirror-*`, `@floating-ui/dom`, `@tailwindcss/vite`, `happy-dom`, `@effect/vitest`).<br>3. **Coax/C/Swift isolation (`AGENTS.md` & `contexts.txt`):** Keeps Node/TypeScript strictly inside the `web/` bounded context (`web folders: web/ may load: toolchain` in `contexts.txt`), requiring zero new `tools-check` or `layer-check` exceptions.<br>4. **Desktop & Cloud compatibility:** Already covered by `apps/desktop/electron.vite.config.ts` (`server.fs.allow: [desktopRoot, webRoot]`) and `OpenAgentsInc/openagents.com`'s `vendor/openagents/web` mount. |
| `packages/ui/` *(Repo root)* | Rejected | Introduces a top-level Node/TypeScript workspace at the repository root, violating the post-Nuke rule keeping root Coax/Psionic/iOS builds Node-free, splitting `pnpm-lock.yaml`, and requiring `contexts.txt`, `tools-check`, and `openagents.com` submodule path rewrites. |
| `web/src/ui/` *(Alias only, no package)* | Rejected | Cannot enforce a physical `package.json` dependency boundary (`npm pack`, `tsc -p tsconfig.build.json`), allowing upward `../../shared/*` imports to creep back in. |

```mermaid
flowchart LR
    subgraph Repo["OpenAgentsInc/openagents"]
        subgraph WebWS["web/ (pnpm-workspace.yaml)"]
            UI["web/packages/ui\n(@openagentsinc/ui)"]
            ACP["web/packages/effect-acp\n(@openagentsinc/effect-acp)"]
            E3D["web/packages/effect-3d\n(@openagentsinc/effect-3d)"]
            WEBAPP["web/src/client + server\n(@openagentsinc/web)"]
            WEBAPP --> UI
            WEBAPP --> ACP
            WEBAPP --> E3D
        end

        DESK["apps/desktop/\n(@openagentsinc/desktop Electron)"]
        IOS["apps/ios/\n(Generated/WebUI via build:mobile)"]

        DESK -->|"Vite workspace resolution"| UI
        DESK -->|"BareApp entry"| WEBAPP
        WEBAPP -->|"pnpm build:mobile (0 .wasm)"| IOS
    end

    CLOUD["OpenAgentsInc/openagents.com\n(vendor/openagents/web)"] --> UI
    CLOUD --> WEBAPP
```

---

## 4. Proposed Directory Organization Inside `web/packages/ui/`

```text
web/packages/ui/
├── package.json                       # "@openagentsinc/ui" (Apache-2.0, 16 subpath exports)
├── README.md                          # Usage guide, token reference, host bundle rules
├── LICENSE                            # Apache-2.0
├── tsconfig.json                      # Strict typecheck config (exactOptionalPropertyTypes: true)
├── tsconfig.build.json                # Declaration & ESM emit config -> dist/
├── vite.config.ts                     # Library build + standalone showcase dev server (:4180)
├── vitest.config.ts                   # happy-dom + @effect/vitest TestHost runner
├── index.ts                           # Root entry (re-exports contracts, tokens, icons, primitives, ai)
│
├── src/
│   ├── contracts/                     # Zero-RPC view schemas & pure UI formatters (untangled from web/src/shared)
│   │   ├── index.ts
│   │   ├── types.ts                   # UiSlot, UiChild, UiThemeMode, ResolvedUiTheme, UiColorThemeId
│   │   ├── activity.ts                # ActivityItem, ToolCallEntry, TodoItem, QueuedTurnItem, InferenceStats
│   │   ├── attachments.ts             # ImageAttachment, FileAttachmentRef, ContextChipRecord, MIME constants
│   │   ├── composer.ts                # ComposerDispatchMode, PromptStashEntry, slash/mention item schemas
│   │   ├── diff.ts                    # DiffFileEntry, DiffHunk, DiffReviewCommentChip, parseDelimitedText
│   │   ├── i18n.ts                    # SupportedLocale, UiCopyDictionary port & English defaults
│   │   ├── keybindings.ts             # KeybindingOverrideEntry, chord formatting helpers
│   │   ├── mcp-ui.ts                  # McpAppSandboxSpec, McpElicitationSchema (pure view contracts)
│   │   ├── permissions.ts             # CapabilityGrantPrompt, SecretRequestPrompt, BrowserSignInPrompt, EmailDraftPreview
│   │   ├── preview.ts                 # HtmlRenderArtifactSchema, PreviewViewportSpec
│   │   ├── pty.ts                     # PtyTerminalInfo, PtyStreamEvent, formatTerminalContextChipLabel
│   │   └── workbench.ts               # RightPanelTabId, PullRequestSummaryView, IssueItemView, WorkflowRunView
│   │
│   ├── tokens/                        # Semantic token specs, 8 workspace color themes & theme commands
│   │   ├── index.ts
│   │   ├── color-themes.ts            # UI_COLOR_THEMES (8 themes, default: institute-noir), swatches, window chrome hexes
│   │   ├── theme.ts                   # applyTheme, applyColorTheme, ApplyThemeCommand, ApplyColorThemeCommand
│   │   └── AppearanceThemeSection.ts  # 8-theme live-previewable Appearance picker + specimen
│   │
│   ├── icons/                         # Vector icon registry, file-type glyphs & provider marks
│   │   ├── index.ts
│   │   ├── Icon.ts                    # Core Icon(h, { name, size }) component & IconName union
│   │   ├── file-icons.ts              # Language / filename -> glyph & tint mapping
│   │   └── brand-marks.ts             # Approved BYO provider & SCM SVG marks (GitHub, Google, GitLab, MCP)
│   │
│   ├── dom/                           # Pure DOM / Effect Mount utilities & behavioral guards
│   │   ├── index.ts
│   │   ├── autoResizeTextarea.ts      # AttachAutoResizeTextarea + autosizeValueSignature
│   │   ├── outsidePressGuard.ts       # Window-refocus outside-press suppression for Electron/browser popovers
│   │   ├── scrollFadeMask.ts          # Scrollable overflow edge detection
│   │   ├── spinnerEpoch.ts            # --oa-spinner-epoch-ms phase-locked spinner initializer
│   │   ├── streamingMarkdown.ts       # Incremental block splitter, fence scanner & stream pacing constants
│   │   └── codeTokenizerPort.ts       # CodeTokenizerPort Context.Tag + sync line-window fallback
│   │
│   ├── primitives/                    # 40 foundational design-system controls (only layer using raw h.button/input/etc.)
│   │   ├── index.ts
│   │   ├── Alert.ts
│   │   ├── AlertDialog.ts
│   │   ├── Avatar.ts
│   │   ├── Badge.ts
│   │   ├── Button.ts                  # Button, ButtonLink, CopyButton, IconButton
│   │   ├── Checkbox.ts
│   │   ├── CodeBlock.ts
│   │   ├── Collapsible.ts
│   │   ├── ContextMenu.ts
│   │   ├── DatePicker.ts
│   │   ├── DateRangePicker.ts
│   │   ├── Dialog.ts
│   │   ├── Drawer.ts
│   │   ├── EmptyMessage.ts
│   │   ├── FileDrop.ts
│   │   ├── Image.ts
│   │   ├── Indicator.ts               # LoadingIndicator, StatusDot
│   │   ├── Input.ts
│   │   ├── Kbd.ts
│   │   ├── LibraryFilePicker.ts
│   │   ├── Markdown.ts                # MarkdownView
│   │   ├── Menu.ts
│   │   ├── Popover.ts
│   │   ├── RadioGroup.ts
│   │   ├── RedactedText.ts
│   │   ├── ScrollArea.ts
│   │   ├── SegmentedControl.ts
│   │   ├── Select.ts
│   │   ├── SelectControl.ts
│   │   ├── ShimmerText.ts
│   │   ├── Slider.ts
│   │   ├── Surface.ts                 # Card, Surface
│   │   ├── Switch.ts
│   │   ├── Tabs.ts
│   │   ├── TagInput.ts
│   │   ├── TextLink.ts
│   │   ├── Textarea.ts
│   │   ├── Toast.ts
│   │   ├── Tooltip.ts
│   │   ├── Transition.ts
│   │   └── UndoToast.ts
│   │
│   ├── ai/                            # Agent conversation, transcript, tool-call, approval & picker components
│   │   ├── index.ts
│   │   ├── ActivityGroup.ts
│   │   ├── ApprovalCard.ts            # Promoted from web/src/client/components/ApprovalCard.ts
│   │   ├── AssistantSelectionToolbar.ts
│   │   ├── BrowserSignInCard.ts
│   │   ├── CapabilityAdmissionCard.ts
│   │   ├── ChainOfThought.ts
│   │   ├── Confirmation.ts            # Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions
│   │   ├── ContextChip.ts
│   │   ├── DraftApprovalCard.ts
│   │   ├── ErrorBanner.ts             # Promoted from web/src/client/components/ErrorBanner.ts
│   │   ├── FireLoopNotice.ts
│   │   ├── HtmlRenderFrame.ts
│   │   ├── ImageAttachments.ts
│   │   ├── McpAppFrame.ts
│   │   ├── McpElicitationCard.ts
│   │   ├── Message.ts
│   │   ├── MessageRow.ts              # Pure turn row renderer promoted from web/src/client/components/
│   │   ├── ModelPicker.ts             # Searchable model flyout + favorites/recents helpers
│   │   ├── OfflineOutboxIndicator.ts
│   │   ├── PromptInput.ts             # Lightweight prompt input primitive
│   │   ├── PushHooksApprovalDetails.ts
│   │   ├── QueuedRunsBar.ts
│   │   ├── Reasoning.ts
│   │   ├── SecretRequestCard.ts
│   │   ├── SideChatPane.ts
│   │   ├── Suggestion.ts
│   │   ├── Task.ts
│   │   ├── ThreadActivityAnnouncer.ts
│   │   ├── ThreadDetailsCard.ts
│   │   ├── ThreadFindBar.ts
│   │   ├── TimelineMinimap.ts
│   │   ├── TodosPanel.ts              # Promoted from web/src/client/components/TodosPanel.ts
│   │   ├── Tool.ts
│   │   ├── Trace.ts
│   │   ├── Transcript.ts              # Virtualized followEnd transcript view promoted from client/components/
│   │   ├── UsageStrip.ts              # USD credit & token strip promoted from client/components/
│   │   └── WorkingDirPicker.ts
│   │
│   ├── composer/                      # Rich AI Composer behind ComposerEditorPort
│   │   ├── index.ts                   # Exports OAComposer, ComposerStashMenu, textareaAdapter (0 B ProseMirror!)
│   │   ├── OAComposer.ts
│   │   ├── ComposerStashMenu.ts
│   │   ├── types.ts
│   │   ├── editorPort.ts
│   │   ├── textareaAdapter.ts
│   │   ├── controlsBar.ts
│   │   ├── attachmentsTray.ts
│   │   ├── mentionPopover.ts
│   │   ├── pasteSanitizer.ts
│   │   ├── syntaxTokenizer.ts
│   │   ├── syntaxWorker.ts
│   │   └── prosemirror/               # Isolated "@openagentsinc/ui/composer/prosemirror" subpath
│   │       ├── index.ts
│   │       ├── schema.ts
│   │       ├── editorProps.ts
│   │       ├── mount.ts
│   │       └── plugins/
│   │           ├── chips.ts
│   │           ├── codeAndBash.ts
│   │           ├── dictation.ts
│   │           ├── foundation.ts
│   │           ├── ghostText.ts
│   │           ├── imeAndFocus.ts
│   │           ├── keyboardNav.ts
│   │           ├── pastePipeline.ts
│   │           ├── suggestions.ts
│   │           └── typedEmphasis.ts
│   │
│   ├── workbench/                     # Multi-pane workspace, diffs, Git/PR/Issue/Project views & Desktop Kit
│   │   ├── index.ts
│   │   ├── Sidebar.ts                 # Sidebar primitives (SidebarGroup, SidebarSessionRow, SidebarAccountMenu)
│   │   ├── MruThreadSwitcher.ts       # Promoted from web/src/client/components/
│   │   ├── RightPanelTabs.ts
│   │   ├── DiffView.ts
│   │   ├── FileEditor.ts
│   │   ├── GitActionsBar.ts
│   │   ├── PreviewPane.ts
│   │   ├── KeybindingsEditor.ts
│   │   ├── PullRequestReviewPane.ts
│   │   ├── IssuesInboxPane.ts
│   │   ├── WorkflowRunsPanel.ts
│   │   ├── CoordinatorPlanCard.ts
│   │   ├── EnvironmentsTopologyMap.ts
│   │   ├── ProjectArtifactViewer.ts   # Promoted from web/src/client/components/
│   │   ├── ProjectConnectorsPanel.ts  # Promoted from web/src/client/components/
│   │   ├── ProjectTriageCard.ts       # Promoted from web/src/client/components/
│   │   └── desktop-kit/               # "@openagentsinc/ui/desktop-kit" subpath
│   │       ├── index.ts
│   │       ├── DesktopArtifactPane.ts
│   │       ├── DesktopFrame.ts
│   │       ├── DesktopMcpPanel.ts
│   │       ├── DesktopMessages.ts
│   │       └── DesktopOverlays.ts
│   │
│   ├── terminal/                      # Strictly isolated "@openagentsinc/ui/terminal" subpath (contains .wasm)
│   │   ├── index.ts
│   │   ├── TerminalLazy.ts
│   │   ├── TerminalMount.ts
│   │   ├── TerminalWorkspace.ts
│   │   └── ghostty/
│   │       ├── core.ts
│   │       ├── keyCodes.ts
│   │       ├── links.ts
│   │       ├── renderer.ts
│   │       ├── runtime.ts
│   │       ├── surface.ts
│   │       ├── wasm.d.ts
│   │       └── vendor/
│   │           ├── ghostty-vt.wasm
│   │           ├── ghostty-write-pty.wasm
│   │           ├── ghostty-write-pty.zig
│   │           ├── LICENSE
│   │           └── VERSION
│   │
│   └── styles/                        # Layered CSS design system & per-host entry bundles
│       ├── layers.css                 # Single-source @layer declaration
│       ├── base.css                   # Reset & typography defaults (@layer oa.reset)
│       ├── tokens-primitive.css       # Raw color scales, spacing, radii (@layer oa.tokens)
│       ├── tokens-semantic.css        # Light/dark semantic tokens (@layer oa.tokens)
│       ├── tokens-components.css      # Control-level tokens (@layer oa.tokens)
│       ├── color-themes.css           # 8 workspace color themes + picker specimen (@layer oa.themes)
│       ├── primitives.css             # Button, Input, Select, Dialog, Menu, etc. (@layer oa.primitives)
│       ├── ai.css                     # Bubbles, ActivityGroup, Trace, Tool cards (@layer oa.ai)
│       ├── composer.css               # OAComposer, ProseMirror chips, notches (@layer oa.composer)
│       ├── sidebar.css                # Sidebar & rail chrome (@layer oa.workbench)
│       ├── workbench.css              # IDE dock, splitters, DiffView (@layer oa.workbench)
│       ├── desktop-kit.css            # Desktop frame & overlay chrome (@layer oa.workbench)
│       ├── utilities.css              # Design-system utility helpers (@layer oa.utilities)
│       ├── index.css                  # Full Web + Desktop IDE stylesheet entry
│       ├── bare.css                   # Lean Electron Desktop BareApp stylesheet entry
│       └── mobile.css                 # Lean iOS/Android WKWebView stylesheet entry
│
├── showcase/                          # Interactive component gallery & visual regression harness
│   ├── index.html
│   ├── main.ts
│   ├── UiShowcase.ts                  # Moved from web/src/client/pages/
│   ├── UiComposerPage.ts              # Moved from web/src/client/pages/
│   ├── UiDesktopKitPage.ts            # Moved from web/src/client/pages/
│   └── UiSidebarShowcase.ts           # Moved from web/src/client/pages/
│
└── tests/                             # Package-local unit, HtmlPlay & SSR test suite
    ├── primitives.play.test.ts
    ├── appearance-themes.play.test.ts
    ├── composer.play.test.ts
    └── bundle-boundaries.test.ts      # Asserts 0 .wasm & 0 prosemirror imports in core/mobile subpaths
```

---

## 5. `package.json` & Subpath Export Contract

Modeling `web/packages/ui/package.json` directly on `@openagentsinc/effect-acp` and `@openagentsinc/effect-3d` (using `"development"` export conditions so Vite, `electron-vite`, and Vitest consume `.ts` source directly in-monorepo while `dist/` serves published npm/tarball builds):

```json
{
  "name": "@openagentsinc/ui",
  "version": "0.1.0",
  "license": "Apache-2.0",
  "type": "module",
  "description": "OpenAgents Design System & Agent UI components for Effect v4 (@effect/ui) across Web, Electron Desktop, and Mobile.",
  "homepage": "https://github.com/OpenAgentsInc/openagents/tree/main/web/packages/ui",
  "repository": {
    "type": "git",
    "url": "https://github.com/OpenAgentsInc/openagents.git",
    "directory": "web/packages/ui"
  },
  "sideEffects": [
    "**/*.css"
  ],
  "files": [
    "dist",
    "src/styles",
    "LICENSE",
    "README.md"
  ],
  "exports": {
    ".": {
      "types": "./dist/types/index.d.ts",
      "development": "./index.ts",
      "import": "./dist/index.js"
    },
    "./contracts": {
      "types": "./dist/types/src/contracts/index.d.ts",
      "development": "./src/contracts/index.ts",
      "import": "./dist/contracts.js"
    },
    "./tokens": {
      "types": "./dist/types/src/tokens/index.d.ts",
      "development": "./src/tokens/index.ts",
      "import": "./dist/tokens.js"
    },
    "./icons": {
      "types": "./dist/types/src/icons/index.d.ts",
      "development": "./src/icons/index.ts",
      "import": "./dist/icons.js"
    },
    "./dom": {
      "types": "./dist/types/src/dom/index.d.ts",
      "development": "./src/dom/index.ts",
      "import": "./dist/dom.js"
    },
    "./primitives": {
      "types": "./dist/types/src/primitives/index.d.ts",
      "development": "./src/primitives/index.ts",
      "import": "./dist/primitives.js"
    },
    "./ai": {
      "types": "./dist/types/src/ai/index.d.ts",
      "development": "./src/ai/index.ts",
      "import": "./dist/ai.js"
    },
    "./composer": {
      "types": "./dist/types/src/composer/index.d.ts",
      "development": "./src/composer/index.ts",
      "import": "./dist/composer.js"
    },
    "./composer/prosemirror": {
      "types": "./dist/types/src/composer/prosemirror/index.d.ts",
      "development": "./src/composer/prosemirror/index.ts",
      "import": "./dist/composer-prosemirror.js"
    },
    "./workbench": {
      "types": "./dist/types/src/workbench/index.d.ts",
      "development": "./src/workbench/index.ts",
      "import": "./dist/workbench.js"
    },
    "./desktop-kit": {
      "types": "./dist/types/src/workbench/desktop-kit/index.d.ts",
      "development": "./src/workbench/desktop-kit/index.ts",
      "import": "./dist/desktop-kit.js"
    },
    "./terminal": {
      "types": "./dist/types/src/terminal/index.d.ts",
      "development": "./src/terminal/index.ts",
      "import": "./dist/terminal.js"
    },
    "./showcase": {
      "types": "./dist/types/showcase/main.d.ts",
      "development": "./showcase/main.ts",
      "import": "./dist/showcase.js"
    },
    "./styles/layers.css": "./src/styles/layers.css",
    "./styles/tokens.css": "./src/styles/tokens-semantic.css",
    "./styles/color-themes.css": "./src/styles/color-themes.css",
    "./styles/index.css": "./src/styles/index.css",
    "./styles/bare.css": "./src/styles/bare.css",
    "./styles/mobile.css": "./src/styles/mobile.css",
    "./package.json": "./package.json"
  },
  "peerDependencies": {
    "effect": "^4.2.0"
  },
  "dependencies": {
    "@floating-ui/dom": "^1.8.0",
    "prosemirror-commands": "^1.7.2",
    "prosemirror-dropcursor": "^1.8.4",
    "prosemirror-gapcursor": "^1.4.1",
    "prosemirror-history": "^1.5.2",
    "prosemirror-inputrules": "^1.7.0",
    "prosemirror-keymap": "^1.2.3",
    "prosemirror-model": "^1.25.13",
    "prosemirror-schema-list": "^1.6.1",
    "prosemirror-state": "^1.4.4",
    "prosemirror-view": "^1.44.0"
  },
  "scripts": {
    "check": "tsc --noEmit -p tsconfig.json",
    "build": "vite build --config vite.config.ts && tsc -p tsconfig.build.json",
    "test": "vitest run --config vitest.config.ts",
    "dev": "vite serve showcase --config vite.config.ts --port 4180",
    "pack:check": "pnpm build && npm pack --dry-run"
  }
}
```

### Host Subpath Matrix (Enforced by `bundle-boundaries.test.ts`)

| Host Surface | Allowed JS Subpaths | Allowed CSS Entrypoint | Strictly Excluded |
| --- | --- | --- | --- |
| **iOS / Android (`build:mobile`)** | `contracts`, `tokens`, `icons`, `dom`, `primitives`, `ai`, `composer` *(textarea)* | `@openagentsinc/ui/styles/mobile.css` | `terminal` (**zero `.wasm`**), `composer/prosemirror`, `workbench`, `showcase` |
| **Electron Desktop (`apps/desktop` / `BareApp`)** | `contracts`, `tokens`, `icons`, `dom`, `primitives`, `ai`, `composer`, lazy `workbench` & `terminal` | `@openagentsinc/ui/styles/bare.css` | Public marketing/countdown styles |
| **Web Workspace (`web` & `openagents.com`)** | All subpaths (`composer/prosemirror`, `workbench`, `terminal`, `showcase`) | `@openagentsinc/ui/styles/index.css` | — |

---

## 6. CSS Cascade Layer Contract (`@layer oa.*`)

Inspired directly by `@anysphere/ui/styles/layer-order.css`, `web/packages/ui/src/styles/layers.css` establishes a single-source 9-layer cascade header imported as line 1 of `index.css`, `bare.css`, and `mobile.css`:

```css
/* web/packages/ui/src/styles/layers.css */
@layer oa.reset, oa.tokens, oa.themes, oa.primitives, oa.ai, oa.composer, oa.workbench, oa.utilities, oa.overrides;
```

1. **`oa.reset` (`base.css`, `globals.css`):** Box-sizing, font smoothing, selection tint, `:root { --oa-spinner-epoch-ms }`.
2. **`oa.tokens` (`tokens-primitive.css`, `tokens-semantic.css`, `tokens-components.css`):** Base OKLCH/hex ramps and `:where([data-theme="dark"|"light"])` default semantic variables.
3. **`oa.themes` (`color-themes.css`):** All 8 named workspace color themes (`:root[data-color-theme="institute-noir" | "dark" | "dark-midnight" | "dark-high-contrast" | "dark-colorblind" | "light" | "light-high-contrast" | "light-colorblind"]`, defaulting to `"institute-noir"`). Because `oa.themes` sits above `oa.tokens` and every component rule in `oa.primitives` / `oa.ai` / `oa.workbench` consumes semantic `--color-*` and `--oa-*` variables (never hardcoded `#0a0a0a` `[data-theme="dark"]` overrides), switching or live-previewing any theme updates every surface deterministically without `!important`.
4. **`oa.primitives` (`primitives.css`):** `.oa-btn`, `.oa-input`, `.oa-select`, `.oa-dialog`, `.oa-menu`, `.oa-popover`, `.oa-switch`, `.oa-tabs`, `.oa-badge`, etc.
5. **`oa.ai` (`ai.css`):** Transcript rows, `[data-slot="item"]`, `[data-slot="bubble"]`, `[data-slot="act-row"]`, `[data-slot="terminal-block"]`, `.oa-ai-prose`.
6. **`oa.composer` (`composer.css`):** `OAComposer` shell, `[data-text-notch]`, atomic ProseMirror inline chips, caret popovers, dictation decorations.
7. **`oa.workbench` (`sidebar.css`, `workbench.css`, `desktop-kit.css`):** Service rail, sidebar session rows, IDE splitters, `DiffView` gutters, Desktop Kit chrome.
8. **`oa.utilities` (`utilities.css` + `@import "tailwindcss"`):** Design-system layout & typography utilities.
9. **`oa.overrides` (Host apps only):** Electron native window drag regions (`apps/desktop/src/renderer/electron.css`) and Web route-specific styles (`web/src/styles/home-countdown.css`, `public-projects.css`, `login.css` — which **stay in `web/src/styles/`** because they belong to `openagents.com` routes, not `@openagentsinc/ui`).

---

## 7. Untangling the `20` Upward Dependencies in `web/src/ui/`

Auditing `web/src/ui/` revealed `20` upward module dependencies (`19` into `web/src/shared/*` and `1` into `web/src/mcp/ext/Apps.ts`). To make `@openagentsinc/ui` 100% self-contained without breaking any server, Confect, or client caller, we invert pure UI/view schemas into `@openagentsinc/ui/contracts` and re-export them from `web/src/shared/*`:

| Current Upward Import in `web/src/ui/*` | Consuming UI Files | Resolution in `@openagentsinc/ui` |
| --- | --- | --- |
| `shared/wire.ts` (`ActivityItem`, `ToolCallEntry`, `TodoItem`, `QueuedTurnItem`, `InferenceStats`, `ImageAttachment`, `FileAttachmentRef`, `ContextChipRecord`) | `ActivityGroup`, `Tool`, `ChainOfThought`, `Task`, `QueuedRunsBar`, `Message`, `ImageAttachments`, `ContextChip`, `OAComposer`, `PreviewPane` | Move pure `Schema` structs & attachment sanitizers to `@openagentsinc/ui/contracts` (`activity.ts`, `attachments.ts`); `web/src/shared/wire.ts` re-exports them verbatim. |
| `shared/composer.ts` (`ComposerDispatchMode`, `PromptStashEntry`, `classifyAttachmentFile`, `formatByteSize`, `middleTruncateFileName`, `MAX_CITATION_TEXT_LENGTH`) | `OAComposer`, `composer/*`, `ComposerStashMenu`, `ContextChip`, `AssistantSelectionToolbar` | Move pure composer view types & string helpers to `@openagentsinc/ui/contracts/composer.ts`; `web/src/shared/composer.ts` re-exports them. |
| `shared/workspace.ts` (`DiffFileEntry`, `DiffReviewCommentChip`, `parseDelimitedText`) | `DiffView`, `FileEditor`, `GitActionsBar`, `ContextChip`, `OAComposer` | Move diff/file view types & CSV/TSV delimiter parser to `@openagentsinc/ui/contracts/diff.ts`; re-export in `web/src/shared/workspace.ts`. |
| `shared/pty-protocol.ts` (`PtyTerminalInfo`, `PtyStreamEvent`, `formatTerminalContextChipLabel`) | `TerminalMount`, `TerminalWorkspace`, `OAComposer`, `attachmentsTray` | Move pure PTY view schemas & chip label formatter to `@openagentsinc/ui/contracts/pty.ts`; re-export in `web/src/shared/pty-protocol.ts`. |
| `shared/preview.ts` & `shared/preview-schema.ts` (`HtmlRenderArtifactSchema`, viewport helpers) | `PreviewPane`, `HtmlRenderFrame`, `OAComposer` | Move pure preview schemas to `@openagentsinc/ui/contracts/preview.ts`; re-export in `web/src/shared/preview*.ts`. |
| `shared/i18n.ts` (`SupportedLocale`, `t`) | `SecretRequestCard`, `PushHooksApprovalDetails` | Define lightweight `UiCopyProps` / `SupportedLocale` with English default strings in `@openagentsinc/ui/contracts/i18n.ts`; callers may override `copy` or `locale`. |
| `shared/secrets.ts`, `capability-grants.ts`, `browser-policy*.ts`, `consumer-oauth.ts`, `git-push-hooks.ts`, `hybrid-offload.ts`, `goal-verification.ts` | `SecretRequestCard`, `CapabilityAdmissionCard`, `BrowserSignInCard`, `DraftApprovalCard`, `PushHooksApprovalDetails`, `FireLoopNotice`, `Message` | Extract pure card view-model schemas (`SecretRequestPrompt`, `CapabilityGrantPrompt`, `BrowserSignInPrompt`, `EmailDraftPreview`, `GoalVerificationSummary`) into `@openagentsinc/ui/contracts/permissions.ts`. |
| `shared/keybindings.ts`, `thread-hygiene.ts`, `right-panel.ts`, `briefings.ts` | `KeybindingsEditor`, `UndoToast`, `RightPanelTabs`, `ThreadDetailsCard` | Move UI-facing `KeybindingOverrideEntry`, `ThreadUndoToastState`, and `RightPanelTabId` to `@openagentsinc/ui/contracts/`; re-export in `web/src/shared/*`. |
| `shared/source-control.ts`, `issue-trackers.ts`, `workflows.ts`, `coordinator-planning.ts`, `provider-accounts.ts`, `provider-adapter.ts`, `agent-runtimes.ts`, `web-reader.ts`, `voice.ts`, `project-library-files.ts`, `workspace-flags.ts` | `PullRequestReviewPane`, `IssuesInboxPane`, `WorkflowRunsPanel`, `CoordinatorPlanCard`, `OAComposer`, `LibraryFilePicker` | Replace concrete server/flag imports with explicit component props (`extendedWorkspaceUi?: boolean`) and view-model interfaces in `@openagentsinc/ui/contracts/workbench.ts`. |
| `mcp/ext/Apps.ts` (`McpAppFrame` sandbox CSP/allowlist helpers) | `McpAppFrame.ts` | Move pure iframe `sandbox` / `allow` attribute builder to `@openagentsinc/ui/contracts/mcp-ui.ts`; `web/src/mcp/ext/Apps.ts` imports it from `@openagentsinc/ui/contracts`. |

---

## 8. Complete File Disposition Matrix (`web/src/client/components/` & `pages/`)

### 8.1 `12` Pure Components Promoted from `web/src/client/components/` → `@openagentsinc/ui`

Our static dependency scan verified these `12` components in `web/src/client/components/` have **zero** `queries/`, `commands/`, or `services/` dependencies and belong inside `@openagentsinc/ui`:

| Current Path (`web/src/client/components/`) | Target Path in `web/packages/ui/` | Target Subpath |
| --- | --- | --- |
| `ApprovalCard.ts` (`247L`) | `src/ai/ApprovalCard.ts` | `@openagentsinc/ui/ai` |
| `ErrorBanner.ts` (`130L`) | `src/ai/ErrorBanner.ts` | `@openagentsinc/ui/ai` |
| `MessageRow.ts` (`561L`) | `src/ai/MessageRow.ts` | `@openagentsinc/ui/ai` |
| `TodosPanel.ts` (`25L`) | `src/ai/TodosPanel.ts` | `@openagentsinc/ui/ai` |
| `Transcript.ts` (`265L`) | `src/ai/Transcript.ts` | `@openagentsinc/ui/ai` |
| `UsageStrip.ts` (`208L`) | `src/ai/UsageStrip.ts` | `@openagentsinc/ui/ai` |
| `MruThreadSwitcher.ts` (`183L`) | `src/workbench/MruThreadSwitcher.ts` | `@openagentsinc/ui/workbench` |
| `ProjectArtifactViewer.ts` (`361L`) | `src/workbench/ProjectArtifactViewer.ts` | `@openagentsinc/ui/workbench` |
| `ProjectConnectorsPanel.ts` (`910L`) | `src/workbench/ProjectConnectorsPanel.ts` | `@openagentsinc/ui/workbench` |
| `ProjectTriageCard.ts` (`505L`) | `src/workbench/ProjectTriageCard.ts` | `@openagentsinc/ui/workbench` |
| *(Pure view chrome of)* `DesktopIdeWorkbench.ts` | `src/workbench/IdeDockChrome.ts` *(IPC commands stay in `client/components/DesktopIdeWorkbench.ts`)* | `@openagentsinc/ui/workbench` |
| `UiShowcase.ts`, `UiComposerPage.ts`, `UiDesktopKitPage.ts`, `UiSidebarShowcase.ts` (`pages/`) | `showcase/*.ts` | `@openagentsinc/ui/showcase` |

*(Note: `PublicProjectGraph3d.ts` depends on `@openagentsinc/effect-3d` WebGPU/Canvas and remains in `web/src/client/components/` as a lazy 3D route widget so `@openagentsinc/ui` does not depend on `@openagentsinc/effect-3d`.)*

### 8.2 `18` Stateful Application Containers Remaining in `web/src/client/components/`

Just as Cursor keeps product/RPC orchestration outside `@anysphere/ui`, these `18` Effect `Query` / `Command` / bridge-wired containers stay in `web/src/client/components/` and import all controls from `@openagentsinc/ui`:

- `BareTeamsProjects.ts`, `BriefingsPanel.ts`, `CommandPalette.ts`, `Composer.ts` (session/outbox container wrapping `OAComposer`), `ConnectedAccountsPanel.ts`, `ConnectedBrowserSessionsSection.ts`, `ConnectedConsumerAppsSection.ts`, `ConnectedRuntimesSection.ts`, `DesktopIdeWorkbench.ts` (Electron IPC container), `DiagnosticsSettingsPanel.ts`, `ExternalSessionView.ts`, `InspectorPane.ts`, `NotificationsSettingsPanel.ts`, `ProjectSettingsModal.ts`, `ProjectThreadDetail.ts`, `ProviderCredentialForm.ts`, `ProviderOAuthCallbackForm.ts`, `Sidebar.ts` (workspace query container wrapping `@openagentsinc/ui/workbench` `Sidebar*` primitives), and `SovereignIdentitySection.ts`.

---

## 9. Consumer Integration & Backward Compatibility

1. **`web/package.json` (`@openagentsinc/web`):**
   - Adds `"@openagentsinc/ui": "workspace:*"` to `dependencies`.
   - Updates `"exports": { "./ui": "./packages/ui/index.ts" }` so `OpenAgentsInc/openagents.com` imports of `@openagentsinc/web/ui` continue working with zero breaking changes while migrating to `@openagentsinc/ui/*`.
   - Adds `tsc --noEmit -p packages/ui/tsconfig.json` to `pnpm check` and `pnpm --dir packages/ui test` to `pnpm verify`.
2. **`apps/desktop/` (`@openagentsinc/desktop`):**
   - `apps/desktop/src/renderer/main.ts` and `BareApp.ts` resolve `@openagentsinc/ui` and `@openagentsinc/ui/styles/bare.css` seamlessly through Vite bundler resolution (`preserveSymlinks: false`).
3. **`apps/ios/` (`build:mobile`):**
   - `web/src/styles.mobile-bare.css` becomes a 3-line composition importing `@openagentsinc/ui/styles/mobile.css` + mobile safe-area overrides; `apps/ios/check.sh` continues verifying zero `.wasm` in `Generated/WebUI/`.

---

## 10. Automated Guardrails

1. **`web/scripts/check-ui-only.mjs`:**
   - Update allowed raw-control root from `web/src/ui/` to `web/packages/ui/src/{primitives,tokens,composer,workbench,terminal}/`.
   - Audit **both** `web/src/client/**/*.ts` **and** `apps/desktop/src/renderer/**/*.ts` (plus `web/packages/ui/src/ai/**/*.ts`) against `FORBIDDEN_CONTROLS` (`h.button`, `h.input`, `h.textarea`, `h.select`), `FORBIDDEN_PALETTES`, and `FORBIDDEN_BRANDS`.
2. **`web/scripts/check-architecture.mjs`:**
   - Enforce **zero upward imports** inside `web/packages/ui/**` (forbid any relative path crossing above `web/packages/ui/` or any `@openagentsinc/web` import).
3. **`web/scripts/check-public-boundary.mjs`:**
   - Add `"packages/ui"` (and `"packages/effect-acp"`, `"packages/effect-3d"`) to `PUBLIC_DIRS` so secret/WorkOS/private-URL scans audit every file in `@openagentsinc/ui`.
4. **`web/packages/ui/tests/bundle-boundaries.test.ts`:**
   - Static module-graph test asserting that `@openagentsinc/ui`, `@openagentsinc/ui/primitives`, `@openagentsinc/ui/ai`, and `@openagentsinc/ui/composer` never transitively import `ghostty-vt.wasm` or `prosemirror-*`.

---

## 11. Five-Phase Zero-Breakage Migration Plan

Each phase lands as an atomic, green-`main` commit verified by `pnpm --dir web verify` + `pnpm --dir apps/desktop test` + `coax/web/tool.sh prepush`:

1. **Phase 1 — Scaffold `web/packages/ui` & `@openagentsinc/ui/contracts` + `tokens` + `icons` + `dom`:**
   - Create `web/packages/ui/{package.json,tsconfig.json,tsconfig.build.json,vite.config.ts,vitest.config.ts}`.
   - Extract the `20` pure view-model schemas/helpers into `src/contracts/*` (with re-exports in `web/src/shared/*`), move `Theme.ts`, `Icon.ts`, `autoResizeTextarea.ts`, and `streamingMarkdown.ts`, and wire `"@openagentsinc/ui": "workspace:*"` in `web/package.json`.
2. **Phase 2 — Consolidate Layered Stylesheets (`@openagentsinc/ui/styles/*`):**
   - Introduce `layers.css` (`@layer oa.*`), move the `13` design-system stylesheets from `web/src/styles/` into `web/packages/ui/src/styles/`, create `index.css`, `bare.css`, and `mobile.css`, while keeping route-only `home-countdown.css`, `public-projects.css`, and `login.css` in `web/src/styles/` under `@layer oa.overrides`. Verify pixel & computed-token parity across all 8 color themes with `coax/web/tool.sh shot`.
3. **Phase 3 — Move `40` Design-System Primitives (`@openagentsinc/ui/primitives`):**
   - `git mv` all atomic/compound primitives into `web/packages/ui/src/primitives/`, add `outsidePressGuard.ts` + `--oa-spinner-epoch-ms`, and keep a temporary shim at `web/src/ui/index.ts` re-exporting `@openagentsinc/ui` so client call sites can migrate incrementally.
4. **Phase 4 — Move `ai`, `composer` (+ `composer/prosemirror`), `workbench`, `desktop-kit`, `terminal`, & Promote `12` Pure Client Components:**
   - Move `web/src/ui/ai/*`, `composer/*`, workbench panes, `desktop-kit/*`, and `terminal/*` into their isolated subpaths; promote the `12` pure components (`ApprovalCard`, `ErrorBanner`, `MessageRow`, `Transcript`, `TodosPanel`, `UsageStrip`, `MruThreadSwitcher`, `ProjectArtifactViewer`, `ProjectConnectorsPanel`, `ProjectTriageCard`, etc.) and the `4` `Ui*.ts` showcase pages into `web/packages/ui/`.
5. **Phase 5 — Flip Imports, Remove `web/src/ui/` Shim & Lock Guardrails:**
   - Rewrite `web/src/client/**` and `apps/desktop/**` imports to explicit `@openagentsinc/ui/*` subpaths, delete the `web/src/ui/` compatibility directory, enable the stricter `check:ui` + `check:arch` + `check:public-boundary` + `pack:check` gates in `pnpm --dir web verify`, and verify Web, Electron Desktop, and iOS `build:mobile` end-to-end.

---

## Appendix A — Complete File-by-File Migration Table (`152` Source & CSS Files)

### A.1 Current `web/src/ui/**` Files (`136` Files)

| Current Repository Path | Target Path in `web/packages/ui/` | Owning Subpath |
| --- | --- | --- |
| `web/src/ui/Alert.ts` | `web/packages/ui/src/primitives/Alert.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/AlertDialog.ts` | `web/packages/ui/src/primitives/AlertDialog.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Avatar.ts` | `web/packages/ui/src/primitives/Avatar.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Badge.ts` | `web/packages/ui/src/primitives/Badge.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Button.ts` | `web/packages/ui/src/primitives/Button.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Checkbox.ts` | `web/packages/ui/src/primitives/Checkbox.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/CodeBlock.ts` | `web/packages/ui/src/primitives/CodeBlock.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Collapsible.ts` | `web/packages/ui/src/primitives/Collapsible.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/ContextMenu.ts` | `web/packages/ui/src/primitives/ContextMenu.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/CoordinatorPlanCard.ts` | `web/packages/ui/src/workbench/CoordinatorPlanCard.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/DatePicker.ts` | `web/packages/ui/src/primitives/DatePicker.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/DateRangePicker.ts` | `web/packages/ui/src/primitives/DateRangePicker.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Dialog.ts` | `web/packages/ui/src/primitives/Dialog.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/DiffView.ts` | `web/packages/ui/src/workbench/DiffView.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/Drawer.ts` | `web/packages/ui/src/primitives/Drawer.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/EmptyMessage.ts` | `web/packages/ui/src/primitives/EmptyMessage.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/EnvironmentsTopologyMap.ts` | `web/packages/ui/src/workbench/EnvironmentsTopologyMap.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/FileDrop.ts` | `web/packages/ui/src/primitives/FileDrop.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/FileEditor.ts` | `web/packages/ui/src/workbench/FileEditor.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/GitActionsBar.ts` | `web/packages/ui/src/workbench/GitActionsBar.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/Icon.ts` | `web/packages/ui/src/icons/Icon.ts` | `@openagentsinc/ui/icons` |
| `web/src/ui/Image.ts` | `web/packages/ui/src/primitives/Image.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Indicator.ts` | `web/packages/ui/src/primitives/Indicator.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Input.ts` | `web/packages/ui/src/primitives/Input.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/IssuesInboxPane.ts` | `web/packages/ui/src/workbench/IssuesInboxPane.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/Kbd.ts` | `web/packages/ui/src/primitives/Kbd.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/KeybindingsEditor.ts` | `web/packages/ui/src/workbench/KeybindingsEditor.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/LibraryFilePicker.ts` | `web/packages/ui/src/primitives/LibraryFilePicker.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Markdown.ts` | `web/packages/ui/src/primitives/Markdown.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Menu.ts` | `web/packages/ui/src/primitives/Menu.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/ModelPicker.ts` | `web/packages/ui/src/ai/ModelPicker.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/Popover.ts` | `web/packages/ui/src/primitives/Popover.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/PreviewPane.ts` | `web/packages/ui/src/workbench/PreviewPane.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/PullRequestReviewPane.ts` | `web/packages/ui/src/workbench/PullRequestReviewPane.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/RadioGroup.ts` | `web/packages/ui/src/primitives/RadioGroup.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/RedactedText.ts` | `web/packages/ui/src/primitives/RedactedText.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/RightPanelTabs.ts` | `web/packages/ui/src/workbench/RightPanelTabs.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/ScrollArea.ts` | `web/packages/ui/src/primitives/ScrollArea.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/SegmentedControl.ts` | `web/packages/ui/src/primitives/SegmentedControl.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Select.ts` | `web/packages/ui/src/primitives/Select.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/SelectControl.ts` | `web/packages/ui/src/primitives/SelectControl.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/ShimmerText.ts` | `web/packages/ui/src/primitives/ShimmerText.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Sidebar.ts` | `web/packages/ui/src/workbench/Sidebar.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/Slider.ts` | `web/packages/ui/src/primitives/Slider.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Surface.ts` | `web/packages/ui/src/primitives/Surface.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Switch.ts` | `web/packages/ui/src/primitives/Switch.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Tabs.ts` | `web/packages/ui/src/primitives/Tabs.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/TagInput.ts` | `web/packages/ui/src/primitives/TagInput.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/TerminalLazy.ts` | `web/packages/ui/src/terminal/TerminalLazy.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/TerminalMount.ts` | `web/packages/ui/src/terminal/TerminalMount.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/TerminalWorkspace.ts` | `web/packages/ui/src/terminal/TerminalWorkspace.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/TextLink.ts` | `web/packages/ui/src/primitives/TextLink.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Textarea.ts` | `web/packages/ui/src/primitives/Textarea.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Theme.ts` | `web/packages/ui/src/tokens/{theme,color-themes,AppearanceThemeSection}.ts` | `@openagentsinc/ui/tokens` |
| `web/src/ui/ThreadDetailsCard.ts` | `web/packages/ui/src/ai/ThreadDetailsCard.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/Toast.ts` | `web/packages/ui/src/primitives/Toast.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Tooltip.ts` | `web/packages/ui/src/primitives/Tooltip.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/Transition.ts` | `web/packages/ui/src/primitives/Transition.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/UndoToast.ts` | `web/packages/ui/src/primitives/UndoToast.ts` | `@openagentsinc/ui/primitives` |
| `web/src/ui/WorkflowRunsPanel.ts` | `web/packages/ui/src/workbench/WorkflowRunsPanel.ts` | `@openagentsinc/ui/workbench` |
| `web/src/ui/WorkingDirPicker.ts` | `web/packages/ui/src/ai/WorkingDirPicker.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ActivityGroup.ts` | `web/packages/ui/src/ai/ActivityGroup.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/AssistantSelectionToolbar.ts` | `web/packages/ui/src/ai/AssistantSelectionToolbar.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/BrowserSignInCard.ts` | `web/packages/ui/src/ai/BrowserSignInCard.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/CapabilityAdmissionCard.ts` | `web/packages/ui/src/ai/CapabilityAdmissionCard.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ChainOfThought.ts` | `web/packages/ui/src/ai/ChainOfThought.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ComposerStashMenu.ts` | `web/packages/ui/src/composer/ComposerStashMenu.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/Confirmation.ts` | `web/packages/ui/src/ai/Confirmation.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ContextChip.ts` | `web/packages/ui/src/ai/ContextChip.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/DraftApprovalCard.ts` | `web/packages/ui/src/ai/DraftApprovalCard.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/FireLoopNotice.ts` | `web/packages/ui/src/ai/FireLoopNotice.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/HtmlRenderFrame.ts` | `web/packages/ui/src/ai/HtmlRenderFrame.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ImageAttachments.ts` | `web/packages/ui/src/ai/ImageAttachments.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/McpAppFrame.ts` | `web/packages/ui/src/ai/McpAppFrame.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/McpElicitationCard.ts` | `web/packages/ui/src/ai/McpElicitationCard.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/Message.ts` | `web/packages/ui/src/ai/Message.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/OAComposer.ts` | `web/packages/ui/src/composer/OAComposer.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/OfflineOutboxIndicator.ts` | `web/packages/ui/src/ai/OfflineOutboxIndicator.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/PromptInput.ts` | `web/packages/ui/src/ai/PromptInput.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/PushHooksApprovalDetails.ts` | `web/packages/ui/src/ai/PushHooksApprovalDetails.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/QueuedRunsBar.ts` | `web/packages/ui/src/ai/QueuedRunsBar.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/Reasoning.ts` | `web/packages/ui/src/ai/Reasoning.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/SecretRequestCard.ts` | `web/packages/ui/src/ai/SecretRequestCard.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/SideChatPane.ts` | `web/packages/ui/src/ai/SideChatPane.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/Suggestion.ts` | `web/packages/ui/src/ai/Suggestion.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/Task.ts` | `web/packages/ui/src/ai/Task.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ThreadActivityAnnouncer.ts` | `web/packages/ui/src/ai/ThreadActivityAnnouncer.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/ThreadFindBar.ts` | `web/packages/ui/src/ai/ThreadFindBar.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/TimelineMinimap.ts` | `web/packages/ui/src/ai/TimelineMinimap.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/Tool.ts` | `web/packages/ui/src/ai/Tool.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/Trace.ts` | `web/packages/ui/src/ai/Trace.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/ai/composer/attachmentsTray.ts` | `web/packages/ui/src/composer/attachmentsTray.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/controlsBar.ts` | `web/packages/ui/src/composer/controlsBar.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/editorPort.ts` | `web/packages/ui/src/composer/editorPort.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/mentionPopover.ts` | `web/packages/ui/src/composer/mentionPopover.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/pasteSanitizer.ts` | `web/packages/ui/src/composer/pasteSanitizer.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/prosemirror/editorProps.ts` | `web/packages/ui/src/composer/prosemirror/editorProps.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/mount.ts` | `web/packages/ui/src/composer/prosemirror/mount.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/chips.ts` | `web/packages/ui/src/composer/prosemirror/plugins/chips.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/codeAndBash.ts` | `web/packages/ui/src/composer/prosemirror/plugins/codeAndBash.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/dictation.ts` | `web/packages/ui/src/composer/prosemirror/plugins/dictation.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/foundation.ts` | `web/packages/ui/src/composer/prosemirror/plugins/foundation.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/ghostText.ts` | `web/packages/ui/src/composer/prosemirror/plugins/ghostText.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/imeAndFocus.ts` | `web/packages/ui/src/composer/prosemirror/plugins/imeAndFocus.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/keyboardNav.ts` | `web/packages/ui/src/composer/prosemirror/plugins/keyboardNav.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/pastePipeline.ts` | `web/packages/ui/src/composer/prosemirror/plugins/pastePipeline.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/suggestions.ts` | `web/packages/ui/src/composer/prosemirror/plugins/suggestions.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/plugins/typedEmphasis.ts` | `web/packages/ui/src/composer/prosemirror/plugins/typedEmphasis.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/prosemirror/schema.ts` | `web/packages/ui/src/composer/prosemirror/schema.ts` | `@openagentsinc/ui/composer/prosemirror` |
| `web/src/ui/ai/composer/syntaxTokenizer.ts` | `web/packages/ui/src/composer/syntaxTokenizer.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/syntaxWorker.ts` | `web/packages/ui/src/composer/syntaxWorker.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/textareaAdapter.ts` | `web/packages/ui/src/composer/textareaAdapter.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/composer/types.ts` | `web/packages/ui/src/composer/types.ts` | `@openagentsinc/ui/composer` |
| `web/src/ui/ai/index.ts` | `web/packages/ui/src/ai/index.ts` | `@openagentsinc/ui/ai` |
| `web/src/ui/autoResizeTextarea.ts` | `web/packages/ui/src/dom/autoResizeTextarea.ts` | `@openagentsinc/ui/dom` |
| `web/src/ui/desktop-kit/DesktopArtifactPane.ts` | `web/packages/ui/src/workbench/desktop-kit/DesktopArtifactPane.ts` | `@openagentsinc/ui/desktop-kit` |
| `web/src/ui/desktop-kit/DesktopFrame.ts` | `web/packages/ui/src/workbench/desktop-kit/DesktopFrame.ts` | `@openagentsinc/ui/desktop-kit` |
| `web/src/ui/desktop-kit/DesktopMcpPanel.ts` | `web/packages/ui/src/workbench/desktop-kit/DesktopMcpPanel.ts` | `@openagentsinc/ui/desktop-kit` |
| `web/src/ui/desktop-kit/DesktopMessages.ts` | `web/packages/ui/src/workbench/desktop-kit/DesktopMessages.ts` | `@openagentsinc/ui/desktop-kit` |
| `web/src/ui/desktop-kit/DesktopOverlays.ts` | `web/packages/ui/src/workbench/desktop-kit/DesktopOverlays.ts` | `@openagentsinc/ui/desktop-kit` |
| `web/src/ui/desktop-kit/index.ts` | `web/packages/ui/src/workbench/desktop-kit/index.ts` | `@openagentsinc/ui/desktop-kit` |
| `web/src/ui/index.ts` | `web/packages/ui/index.ts` | `@openagentsinc/ui` |
| `web/src/ui/streamingMarkdown.ts` | `web/packages/ui/src/dom/streamingMarkdown.ts` | `@openagentsinc/ui/dom` |
| `web/src/ui/terminal/ghostty/core.ts` | `web/packages/ui/src/terminal/ghostty/core.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/keyCodes.ts` | `web/packages/ui/src/terminal/ghostty/keyCodes.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/links.ts` | `web/packages/ui/src/terminal/ghostty/links.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/renderer.ts` | `web/packages/ui/src/terminal/ghostty/renderer.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/runtime.ts` | `web/packages/ui/src/terminal/ghostty/runtime.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/surface.ts` | `web/packages/ui/src/terminal/ghostty/surface.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/vendor/LICENSE` | `web/packages/ui/src/terminal/ghostty/vendor/LICENSE` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/vendor/VERSION` | `web/packages/ui/src/terminal/ghostty/vendor/VERSION` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/vendor/ghostty-vt.wasm` | `web/packages/ui/src/terminal/ghostty/vendor/ghostty-vt.wasm` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/vendor/ghostty-write-pty.wasm` | `web/packages/ui/src/terminal/ghostty/vendor/ghostty-write-pty.wasm` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/vendor/ghostty-write-pty.zig` | `web/packages/ui/src/terminal/ghostty/vendor/ghostty-write-pty.zig` | `@openagentsinc/ui/terminal` |
| `web/src/ui/terminal/ghostty/wasm.d.ts` | `web/packages/ui/src/terminal/ghostty/wasm.d.ts` | `@openagentsinc/ui/terminal` |
| `web/src/ui/types.ts` | `web/packages/ui/src/contracts/types.ts` | `@openagentsinc/ui/contracts` |

### A.2 Current `web/src/styles/**` Files (`16` Stylesheets)

| Current Stylesheet Path | Target Location | Cascade Layer |
| --- | --- | --- |
| `web/src/styles/ai-elements.css` | `web/packages/ui/src/styles/ai.css` | `@layer oa.ai` |
| `web/src/styles/base.css` | `web/packages/ui/src/styles/base.css` | `@layer oa.reset` |
| `web/src/styles/color-themes.css` | `web/packages/ui/src/styles/color-themes.css` | `@layer oa.themes` |
| `web/src/styles/components.css` | `web/packages/ui/src/styles/primitives.css` | `@layer oa.primitives` |
| `web/src/styles/desktop-kit.css` | `web/packages/ui/src/styles/desktop-kit.css` | `@layer oa.workbench` |
| `web/src/styles/globals.css` | `web/packages/ui/src/styles/base.css` | `@layer oa.reset` |
| `web/src/styles/home-countdown.css` | `web/src/styles/home-countdown.css (stays in web app)` | `@layer oa.overrides` |
| `web/src/styles/ide-workbench.css` | `web/packages/ui/src/styles/workbench.css` | `@layer oa.workbench` |
| `web/src/styles/login.css` | `web/src/styles/login.css (stays in web app)` | `@layer oa.overrides` |
| `web/src/styles/oa-composer.css` | `web/packages/ui/src/styles/composer.css` | `@layer oa.composer` |
| `web/src/styles/public-projects.css` | `web/src/styles/public-projects.css (stays in web app)` | `@layer oa.overrides` |
| `web/src/styles/sidebar.css` | `web/packages/ui/src/styles/sidebar.css` | `@layer oa.workbench` |
| `web/src/styles/tailwind-utilities.css` | `web/packages/ui/src/styles/utilities.css` | `@layer oa.utilities` |
| `web/src/styles/variables-components.css` | `web/packages/ui/src/styles/tokens-components.css` | `@layer oa.tokens` |
| `web/src/styles/variables-primitive.css` | `web/packages/ui/src/styles/tokens-primitive.css` | `@layer oa.tokens` |
| `web/src/styles/variables-semantic.css` | `web/packages/ui/src/styles/tokens-semantic.css` | `@layer oa.tokens` |
