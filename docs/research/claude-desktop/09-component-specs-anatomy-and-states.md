# 09 — Component Specifications, DOM Anatomy & State Machines

This document provides implementation-grade component specifications for recreating Claude Desktop cleanly, combining:
1. The **84 official `@ant/cds` components (`[data-cds=...]`) and 22 named sub-part slots (`[data-cds-part=...]`)** extracted from live `/Applications/Claude.app` **`18.19841.1`** (`ion-dist.asar`).
2. Detailed DOM/CSS/state-machine blueprints for the **14 core desktop components**.
3. The exact TypeScript prop interfaces, keyboard shortcuts, and CSS class contracts from **`~/work/opendesktop/apps/desktop/src/`** for side-by-side clean-room reference.

---

## 1. Official `@ant/cds` Component & Slot Catalog (`18.19841.1`)

Extracted directly from `[data-cds=...]` and `[data-cds-part=...]` selectors in `ion-dist.asar`:

| Domain | Official `[data-cds=...]` Components (`84` total) |
| --- | --- |
| **Chat Composer & Input (10)** | `ChatComposer`, `ChatComposerActions`, `ChatComposerChin`, `ChatComposerDock`, `ChatComposerEditor`, `ChatComposerNotices`, `ChatComposerQueuedMessages`, `ChatComposerQuotes`, `ModelSelector`, `ModelSelectorEffort` |
| **Transcript & Messages (12)** | `AssistantMessage`, `UserMessage`, `MessageActions`, `MessageAttachments`, `MessageAttachmentsFile`, `MessageAttachmentsImage`, `MessageAttachmentsQuote`, `MessageAttachmentsVideo`, `Prose`, `Reactions`, `TurnStatus`, `TurnStatusStep` |
| **Agent Interaction & Code Diff (8)** | `AskUserQuestion`, `DiffIndicator`, `FileDiff`, `FileName`, `WorkingMark`, `ShimmerText`, `Pulse`, `Spinner` |
| **Shell, Layout & Panes (9)** | `Page`, `PageHeader`, `Panel`, `Surface`, `ResizeHandle`, `Toolbar`, `Aside`, `Card`, `CardLink` |
| **Controls & Forms (16)** | `Button`, `ButtonGroup`, `SplitDropdownButton`, `SegmentedControl`, `Switch`, `Checkbox`, `TextInput`, `NumberInput`, `Field`, `Form`, `Tabs`, `Accordion`, `AccordionHeader`, `Collapsible`, `LanguagePicker`, `EmojiPicker` |
| **Feedback, Overlays & Annotations (16)** | `Banner`, `Badge`, `Counter`, `Meter`, `Toast`, `CoachMark`, `OverflowTooltip`, `InfoTipText`, `Shortcut`, `SelectionRing`, `SelectionPoints`, `Skeleton`, `SkeletonGroup`, `CommentCard`, `CommentComposer`, `CommentPin` |
| **Media, Data & Brand (13)** | `Avatar`, `Icon`, `ClaudeLogo`, `ProductLogo`, `Spark`, `TextLink`, `PreviewCard`, `Table`, `DataTable`, `ChartContainer`, `CellChartContainer`, `PointChartContainer`, `VideoPlayer` |

**All 22 Official `[data-cds-part=...]` Sub-Part Slots:**
`action`, `band`, `band-description`, `card-trailing`, `comment`, `compact-name`, `composer-card`, `controls`, `dialog-footer`, `draft-stand-in`, `indicator`, `menu-caret`, `option-reason`, `page-header-ground`, `page-title-motion`, `paint`, `resolve`, `scroll-pager-scroller`, `tabs-row`, `tabs-status`, `title-row`, `toolbar-ground`.

---

## 2. Detailed Specs for the 14 Core Desktop Components

### 2.1 Desktop Frame & Collapsible Sidebar
- **Claude Desktop DOM & CSS Contract:**
  - Root: `.dframe-root` (`[data-popout=traffic-lights|title-bar-overlay]`, `[data-view-at-sidebar]`, `:root[data-window-active=false]`)
  - Sidebar container: `.dframe-sidebar` (`container-name: df-sidebar`, `width: 288px` floating card with `inset-inline-start: 8px`, `border-radius: 8px`, `-electron-corner-smoothing: system-ui`; `[data-code-list]` toggles repo-grouped tree spacing via `--df-row-stack-gap: 2px`)
  - Row structure: `[data-row]` (`height: 2rem` desktop / `44px` touch) → `.df-leading-slot` (`28px` box centering `20px` icon) → truncated label (`14px`) → hover-revealed trailing control (`--df-buttons-width`)
  - Collapsed state: transitions to either `64px` icon rail or top-left inline cluster (`top: calc(10px + var(--df-chrome-bar-height))`, `inset-inline-start: calc(var(--df-traffic-light-spacer-start) + 10px)`)
  - Resize handle: `.dframe-resize-handle` (`z-index: 25`, `8px` hit target over `1px` visual hairline, hover reveal delayed `0.1s`)
- **OpenDesktop Clean-Room Reference (`Sidebar.tsx`, `187 LOC`):**
  - Props: `threads`, `activeThreadId`, `projects`, `activeProjectId`, `search`, `onSearchChange`, `onSelectThread`, `onNewThread`, `onTogglePin`, `onDeleteThread`, `onSelectProject`, `onNewProject`, `onOpenMcp`, `onOpenSettings`, `onToggleCollapse`.
  - CSS classes: `.sidebar`, `.sidebar-titlebar` (`padding-left: 80px` for traffic lights), `.sidebar-actions`, `.sidebar-scroll`, `.sidebar-section-label`, `.thread-item`, `.sidebar-footer`.

### 2.2 Titlebar, History Nav & Mode Switcher (`[Chat | Cowork | Code]`)
- **Claude Desktop DOM & CSS Contract:**
  - `.df-titlebar` (`height: 44px`, `.nc-drag` drag strip, `.nc-no-drag` on every control)
  - Mode Switcher: `.df-app-switch` sets `--cds-radius: 999px` around `[data-cds=SegmentedControl]` with `span[role=radio]` items (`width: calc(2.125rem * var(--cds-rem-scale, 1))`, icon `1rem` at `font-weight: 533.3`).
  - Pane top-left clearance formula in primary pane: `margin-left: calc(var(--df-traffic-light-spacer, 74px) + 38px + var(--df-nav-extent, 0px) + 8px)` (automatically mirrors for `:dir(rtl)`).
- **State Machine:** Switching mode reshapes both the sidebar list (Chat: flat recents + catalog nav; Code: repo-grouped trees with unread blue dots + environment selector; Cowork: sandboxed task sessions) and the composer toolbar chips without reloading the window.

### 2.3 Chat Composer & ProseMirror Editor
- **Claude Desktop DOM & CSS Contract:**
  - Wrapper stack: `[data-composer-card-holder]:not([data-voice-call]) { z-index: 1; position: sticky; top: -100000px }` → `[data-cds=ChatComposer]` containing:
    - `[data-cds=ChatComposerNotices]` (rate-limit / sandbox / disclaimer banners)
    - `[data-cds=ChatComposerQueuedMessages]` (queued follow-up turns during streaming)
    - `[data-cds=ChatComposerQuotes]` (inline quoted snippets)
    - `[data-cds-part=composer-card]` (`.rounded-composer`, `border-radius: var(--cds-radius-composer)`, `--shadow-panel`)
      - `[data-cds=ChatComposerEditor]` → `[data-composer-input] .tiptap.ProseMirror` (`white-space: break-spaces`, `:focus { outline: none }`, empty placeholder rendered via `p.is-editor-empty:first-child:before { content: attr(data-placeholder); color: var(--cds-text-muted); }` and hidden purely in CSS via `:has([data-doc-empty=false])`)
      - `[data-cds=ChatComposerActions]` (left `+`, Thinking, Tools; right `ModelSelector`, `ModelSelectorEffort`, Send/Stop button)
    - `[data-cds=ChatComposerChin]` (workspace/repo/branch chips docked under the card)
  - **Approval / Jump-to-Latest CSS Coordination:** When `[data-approval-card-root]`, `[data-ask-user-input-banner]`, or `[data-question-stop]` is open inside `[data-composer-block-stack]` and `[data-dock-outgrows-view]` triggers, `[data-testid=jump-to-latest]:not(:focus)` automatically hides via `:has()` so overlays never collide.
  - *For the complete 71-extension ProseMirror/Tiptap architecture, paste/anti-forgery pipeline, chip schemas, IME fixes, and 81 verbatim CSS rules powering this editor, see [`10-prosemirror-tiptap-composer-deep-dive.md`](10-prosemirror-tiptap-composer-deep-dive.md).*
- **OpenDesktop Clean-Room Reference (`Composer.tsx`, `316 LOC`):**
  - Props: `mode`, `onModeChange`, `models`, `modelId`, `onModelChange`, `thinkingEnabled`, `onThinkingChange`, `style`, `onStyleChange`, `workingDirectory`, `gitStatus`, `onPickDirectory`, `onSend`, `onStop`, `streaming`.
  - Features: `Enter` sends (`Shift+Enter` newline), clipboard image paste + drag-and-drop data-URL preview thumbnails (`.attachment-thumb`), live Git branch + dirty count badge (`.git-badge`), morphing `.send-btn` / `.send-btn.stop`.

### 2.4 User Message Bubble (`[data-cds=UserMessage]`)
- **Claude Desktop CSS & Behavior:**
  ```css
  .cds-root [data-cds=UserMessage],
  .cds-root [data-cds=AssistantMessage][data-variant=bubble] {
    --cds-message-bubble-radius: calc(var(--cds-radius) + calc(.25rem * var(--cds-rem-scale, 1)));
    --cds-message-bubble-pad-x: var(--cds-pad-lg);
    --cds-message-bubble-pad-y: var(--cds-pad-md);
    --cds-message-bubble-measure: 85%;
  }
  /* Code mode enter bounce */
  [data-cds=UserMessage] {
    transform-origin: 100%;
    animation: code-user-bubble-enter var(--cds-dur-slow) var(--cds-ease-overshoot);
  }
  ```
- **Interaction:** Long pasted blocks fold cleanly; hover reveals `Copy` and `Edit` (editing truncates subsequent turns via `client.threads.truncate(threadId, idx)` and re-submits).

### 2.5 Assistant Message Turn (`[data-cds=AssistantMessage]`)
- **Claude Desktop CSS & Fluid Right-Stop Math:**
  ```css
  .cds-root [data-cds=AssistantMessage] {
    --cds-assistant-message-text-inset: 4px;
    /* Dynamically narrows prose line length as container widens beyond 384px, capping at 56px trailing cushion */
    --cds-assistant-message-text-stop: clamp(0px, (100% - 384px) * .175, 56px);
  }
  ```
- Renders `[data-cds=TurnStatus]` / `[data-cds=TurnStatusStep]` above prose, `[data-cds=Prose]` with `.font-claude-response-body`, fenced `.code-block`s, KaTeX math (`direction: ltr; unicode-bidi: isolate`), clickable Artifact preview cards, and trailing `[data-cds=MessageActions]`.

### 2.6 Message Actions Bar (`[data-cds=MessageActions]`)
- **Claude Desktop Asymmetric Hover Reveal State Machine:**
  ```css
  .cds-root [data-reveal][data-cds=MessageActions] {
    --cds-message-actions-opacity: 0;
    opacity: var(--cds-message-actions-opacity);
    scale: var(--cds-message-actions-reveal-scale);
    transform-origin: top;
    transition-property: opacity, scale;
    /* Instant crisp exit (60ms, 0s delay); deliberate 100ms-delayed entrance (120ms, ease-snap) */
    transition-duration: var(--cds-dur-fast);
    transition-delay: 0s;
    transition-timing-function: var(--cds-ease-snap);
  }
  /* Persistent last-turn bar can still hide secondary buttons until hover via [data-cds-reveal-on-hover] */
  .cds-root [data-reveal][data-cds=MessageActions][data-always-visible] { opacity: 1; scale: none; }
  ```
- Buttons: `Copy`, `Retry / Regenerate`, `Edit` (user turn), `Thumbs Up`, `Thumbs Down`, plus subtle metadata (model / tok/s / TTFT in OpenAgents).

### 2.7 Thinking & Tool Disclosures (`[data-cds=TurnStatus]`, `TurnStatusStep`, `WorkingMark`, `ShimmerText`)
- **Claude Desktop Anatomy:**
  - `[data-cds=TurnStatus]` wraps a vertical stack of collapsible `[data-cds=TurnStatusStep]` rows (`[data-open]` toggles expanded state; `[data-cds-row-panel]` aligns via `margin-inline-start: calc(var(--msg-block-inset, .5rem) - var(--msg-text-inset, .5rem))`).
  - Active step shows `[data-cds=WorkingMark]` (`--cds-clay: #d97757`) + `[data-cds=ShimmerText]` animated by `cds-shimmer-text-shine`.
  - Disclosure height animates smoothly via `grid-template-rows: 0fr → 1fr` (`@keyframes cds-grid-rows-in`) and `--cds-disclosure-panel-height` (bound to `--collapsible-panel-height` / `--accordion-panel-height`).
- **OpenDesktop Reference (`ChatView.tsx`):** `.disclosure-card` → `.disclosure-trigger` (`.disclosure-left` chevron + label + duration/status badge) → `.disclosure-body` (thinking text or JSON tool input/output).

### 2.8 Code Fence Block & File Diff Workbench (`.code-block`, `[data-cds=FileDiff]`, `[data-cds=DiffIndicator]`)
- **Claude Desktop Rules:**
  - `.code-block pre` gets `box-shadow: inset 0 0 0 1px var(--cds-edge-group, var(--cds-alpha-5))` and `.code-block__code code { overflow-wrap: anywhere; white-space: pre-wrap !important }`.
  - Syntax tokens arrive asynchronously from `highlightWorkerWithWasm` / `pierreWorkerOniguruma` / `pierreWorkerWithBracketPairs` so streaming 400+ lines never drops a frame.
  - `[data-cds=DiffIndicator]` inherits line-height inside `[data-cds=AssistantMessage]` and binds `--cds-text-git-added` → `--cds-text-success` and `--cds-text-git-removed` → `--cds-text-danger` (disabled under `prefers-contrast: more`).
- **OpenDesktop Reference (`Markdown.tsx` `138 LOC` + `ArtifactPane.tsx` `143 LOC`):** `.code-block` with `.code-block-header` (language + Copy button); `.diff-view` with `.diff-gutter`, `.diff-code`, `.diff-stat-add`, `.diff-stat-del`.

### 2.9 Multi-Pane Tiling & Artifact Split Pane (`.epitaxy-root`, `[data-cds=ResizeHandle]`)
- **Claude Desktop Anatomy:**
  - `.epitaxy-root` → `[data-tiles-viewport]` → `[data-pane-root]` tiles (supports multi-column split panes with `[data-col-last]`, `[data-row="1"]`, `[data-top-left]`, `[data-top-right]`, `[data-pane-strip]`).
  - `[data-cds=ResizeHandle]` participates in interactive focus/cursor management alongside `button`/`[role=tab]`.
  - Right pane hosts `artifactShell.js` (`resources/frame/` + `html_rewriter_bg.wasm`), `file_viewer/`, `mcpAppView.js` (`claude-mcp-app://`), or `Claude iOS Sim.app` (`claude-simulator://`).
- **OpenDesktop Reference (`ArtifactPane.tsx` `143 LOC` + `WorkspacePane.tsx` `95 LOC`):**
  - `ArtifactPaneProps`: `{ artifact: ArtifactBlock; artifacts?: ArtifactBlock[]; onSelectArtifact?: (a) => void; onClose: () => void }` — version dropdown (`v1..vN`), Preview (`iframe`) / Diff / Raw toggle, Copy, Save to Disk (`dialog:save-file`), Close.
  - `WorkspacePaneProps`: `{ cwd: string; onClose: () => void; onOpenFileAsArtifact: (relPath, content) => void }` — breadcrumb directory navigation via `workspace:list-files` / `workspace:read-file`.

### 2.10 Model Selector, Effort Picker & Attachment Tray
- **Claude Desktop Components:** `[data-cds=ModelSelector]` + `[data-cds=ModelSelectorEffort]` inside `ChatComposerActions`; attachments use `[data-cds=MessageAttachments]` with typed cards (`MessageAttachmentsFile`, `MessageAttachmentsImage`, `MessageAttachmentsQuote`, `MessageAttachmentsVideo`) animating in with `cds-chip-in` (`scale(0.8) + blur(2px)`) and out with `cds-attachment-out` (`scale(0.5)`).

### 2.11 Approval Cards & `AskUserQuestion` Dock
- **Claude Desktop Components:** `[data-approval-card-root]` and `[data-cds=AskUserQuestion]` mount inside `[data-composer-block-stack]` directly above the composer so permission decisions (`Deny` / `Allow once` / `Allow session`) stay anchored in the user's focal zone without blocking transcript scroll; high-risk OS execution escalates to isolated `localExecConsent.html` (`1,160 B` preload).

### 2.12 Command Palette (`⌘K`) & Find-in-Page (`⌘F`)
- **Command Palette (`CommandPalette.tsx`, `115 LOC`):**
  - Props: `{ commands: CommandItem[]; threads: ThreadSummary[]; onSelectThread; onClose }`, where `CommandItem = { id, group, label, hint?, action }`.
  - Keyboard state machine: `ArrowDown` / `ArrowUp` move active selection index (wrapping), `Enter` executes selected item, `Escape` closes.
  - Claude Desktop addition to port: **Conversation Outline** filter inside `⌘K` to jump to any user prompt or heading in long threads.
- **Find-in-Page (`FindBar.tsx`, `82 LOC` vs. Claude Desktop `findInPage.js`):**
  - Keyboard state machine: typing invokes `findInPage(query, true, false)`; `Enter` advances forward (`findNext: true`); `Shift+Enter` reverses (`forward: false`); `Escape` calls `stopFindInPage()` and closes.
  - Displays live `activeMatchOrdinal / matches` counter (`.find-count`). In production Electron (`apps/desktop/`), mount as a pre-warmed transparent child `WebContentsView` (`#00000000`) for `<1 ms` toggle.

### 2.13 Integrated Terminal Drawer (`⌘J`)
- **OpenDesktop Reference (`TerminalPane.tsx`, `146 LOC`):**
  - Props: `{ cwd: string; onClose: () => void }`; state stores `TerminalEntry[] = { id, command, stdout, stderr, exitCode, durationMs }[]`.
  - Keyboard state machine: `ArrowUp` / `ArrowDown` cycle command history; quick-action pills for `git status` and `npm test`.
  - **Production upgrade target:** Replace one-shot `workspace:exec` with `ptyHostWorker.js` (`spawn`, `write`, `resize`, `kill`, `ping`, `shutdown`) + xterm/ANSI renderer so interactive TUIs, colors, and `Ctrl+C` work identically to Claude Desktop Code Mode.

### 2.14 Settings Master-Detail & MCP / Project Modals
- **Settings (`SettingsModal.tsx`, `283 LOC` vs. Claude Desktop `T4` 11-page Master-Detail):**
  - OpenDesktop `AppSettings`: `{ transportMode: "mock" | "http"; serverUrl: string; apiToken: string; theme: "light" | "dark" | "system"; fontScale?: "sm" | "md" | "lg"; defaultThinking?: boolean; defaultStyle?: ResponseStyle }` across 4 tabs (`general | sdk | shortcuts | about`).
  - Target upgrade for OpenAgents `web/`: adopt Claude Desktop's `T4` Master-Detail layout (`~220px` left sub-nav with instant **Settings Search** `M10`, visual Light/Dark/System mini-preview tiles `M30`, Usage meters `M29`, and live MCP server status dots `A09`).
- **MCP Modal (`McpModal.tsx`, `197 LOC`) & Project Modal (`ProjectModal.tsx`, `106 LOC`):**
  - `McpModalProps`: `{ servers: McpServer[]; onToggle; onAdd; onRemove; onClose }` — supports `stdio` (`command` + `args`) and `sse` (`url`) definitions with tool lists.
  - `ProjectModalProps`: `{ onCreate: ({ name, description, instructions, color }) => ...; onClose }` — color swatch picker + reusable system instructions.
