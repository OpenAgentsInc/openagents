# 08 — Desktop UI Components, State Architecture, Composer, Markdown & Live File Editor

Pine's entire frontend (`desktop/src/`, `204` files) renders identically inside Electron Desktop, the opaque-origin web iframe, and Capacitor iOS/Android. This chapter audits its complete component catalog, zero-copy streaming store, VS Code split-tab dock tree, `Composer.tsx` (contrasted against Cursor's TipTap and Claude Desktop's ProseMirror), hardened Streamdown renderer, and live agent-following CodeMirror 6 editor.

---

## 1. Complete UI Component & Surface Inventory (`desktop/src/`)

### 1.1 All `50` Stock shadcn/Base UI Primitives (`desktop/src/components/ui/`)
Untouched registry components (Base UI + Tailwind v4, zero Radix):
- **Core controls (`15`):** `button`, `button-group`, `checkbox`, `input`, `input-group`, `input-otp`, `kbd`, `label`, `select`, `switch`, `textarea`, `toggle`, `toggle-group`, `field`, `combobox`
- **Layout & containers (`12`):** `card`, `collapsible`, `empty`, `item`, `resizable`, `scroll-area`, `separator`, `sidebar`, `skeleton`, `spinner`, `table`, `tabs`
- **Overlays & menus (`11`):** `alert`, `alert-dialog`, `command`, `context-menu`, `dialog`, `dropdown-menu`, `hover-card`, `popover`, `sheet`, `toast`, `tooltip`
- **Navigation & feedback (`4`):** `avatar`, `badge`, `breadcrumb`, `progress`
- **Chat / AI Elements (`8`):** `attachment`, `bubble`, `code-block`, `marker`, `message`, `message-scroller`, `questionnaire`, `trace`

### 1.2 All `29` Pine Domain Compositions (`desktop/src/components/`)
Only compositions stock primitives cannot express directly (nearly all accept `skeleton?: boolean` and ship colocated `.stories.tsx`):
- **Agent & status (`8`):** `agent-avatar` (custom initials/emoji via `#163`, contrast-computed `onColor`), `agent-facts`, `agent-identity` (color popover + inline rename), `agent-picker`, `bots-icon`, `model-notice`, `pulse` (low-CPU stepped dot), `status-mark`
- **Conversation & composer (`9`):** `activity-row`, `bookmark-list`, `printed`, `question-card` (`ComposerCardSlot` + `HostedCard`), `quote-chip` (`QuoteChip` + `QuoteReply`), `selection-toolbar` (floating text-selection quote/bookmark bar), `sign-in-card`, `sound` (auto-play-once arrival audio), `stash-chip`
- **Navigation, chrome & chrome helpers (`12`):** `field-card`, `file-icon`, `hover-tooltip`, `lens-bar`, `logo`, `page-menu` (fallback right-click menu on Web/Preview), `qr-code` (`uqr` + `jsqr`), `scroll-content`, `side-sheet`, `swirl-marker`, `tab-menu`, `view-menu`

### 1.3 All `28` Top-Level Surfaces (`desktop/src/*.tsx`)
- **Shell & tabs:** `App.tsx` (`1,399` LOC — `GateFrame`, `GateSkeleton`, `Sidebar`, `TitleBar`, split `dock.ts` tab groups, modals), `Palette.tsx` (`cmdk` unified command palette backed by `commands.ts`), `WelcomeLetter.tsx`, `lists.tsx` (`@ui-sdk/react` `Tree` + `Listbox` for keyboard-accessible file trees & sidebar lists).
- **Conversation & composer:** `Conversation.tsx` (`1,564` LOC), `Composer.tsx` (`625` LOC), `markdown.tsx` (`604` LOC), `ApprovalDialog.tsx`, `PickDialog.tsx`, `PublishDialog.tsx`.
- **Workspace side panels:** `CodePanel.tsx` (`795` LOC), `Editor.tsx` (`127` LOC, CodeMirror 6), `Terminal.tsx` (`@xterm/xterm` `6.0.0`), `Browser.tsx`, `Board.tsx`, `AgentView.tsx`, `AgentFiles.tsx`, `HomeFiles.tsx`, `FileActions.tsx`.
- **System tabs & onboarding:** `View.tsx` (`878` LOC — sandboxed Views panel), `Events.tsx`, `Manual.tsx`, `Settings.tsx` (`settings-index.ts`, `settings-parts.tsx`), `BrowserAccess.tsx`, `DevicePairing.tsx`, `Pairing.tsx`, plus `setup/` (`engine.tsx`, `branches.ts`, `subscription.tsx`, `api-key.tsx`, `local.tsx`).

---

## 2. Zero-Copy Streaming Store, Split Dock Tree & Sidebar Lenses

### 2.1 Mutable `Model` + `useSyncExternalStore` (`desktop/src/model.ts`, `4,999` LOC)
Because a fast local model emits `~100` delta events per second, immutable React state arrays would cause constant allocation churn. Pine uses a minimal `12`-line `Model` base class (`model.ts:27-39`):
- Each `Tab` and each conversation `Item` carries a monotonic integer `v` counter mutated in place (`tab.touch()`), subscribed via `useSyncExternalStore(model.subscribe, model.version)`.
- Conversation threads map onto a discriminated union `Item` (`user`, `answer`, `work` containing nested `tool`/`thought`/`words`/`child` `Part`s, `note`, `event`, `model`, `approval`, `questions`, `steps`, `media`, `goal`, `swarm`, `divider`, `entry`), so only the actively-streaming `Item` re-renders per 24 ms SSE batch.

### 2.2 Pure VS Code-Style Split Dock Tree (`desktop/src/dock.ts`, `518` LOC)
Window tab layouts are modeled as a pure, DOM-free binary/n-ary tree (`Node = Group | Split`, capped at `DEPTH = 8`, `WIDE = 16`, `ITEMS = 100`) testable directly under plain Node:
- `prune()` / `tidy()` automatically collapses empty groups, flattens nested same-direction splits, redistributes closed pane shares to adjacent neighbors (matching VS Code), and persists across window restarts via `window-layout.ts`.

### 2.3 Sidebar Lenses & The 15-Rule Gesture Invariant (`desktop/src/lenses.ts`, `desktop/DESIGN.md:173-199`)
Pine organizes multi-agent conversations via switchable sidebar lenses (`agents`, `all`, `automations`) with orthogonal grouping/sorting/filtering—bound to **15 strict cross-lens gesture invariants** (`DESIGN.md:182-198`): clicking a chevron line only folds (never starts), clicking a row opens, `+` always creates a new conversation in that scope (never opens a menu), `⋯` mirrors right-click (nothing is right-click-only), `Cmd`/`Shift` multi-select shares one bulk action bar, drag-and-drop moves conversations into groups/Pinned/other agents (with confirmation), and custom filter/sort states light the menu trigger with one-click `Reset to defaults`.

---

## 3. `Composer.tsx` Deep Dive (Contrasted with Cursor & Claude Desktop)

Whereas Cursor `3.31` migrated from Lexical to **TipTap v3 / ProseMirror** (`18` extensions + `keeper` `EditorView` pooling) and Claude Desktop `18.19841` ships **dual ProseMirror editors (`classic` vs. `marlin`, `71` extensions)**, Pine makes a deliberate, lightweight counter-bet in `desktop/src/Composer.tsx` (`625` LOC):

### Architecture: Plain `<Textarea>` + Base UI `Combobox` + Structured Chip Trays
- **Core input:** Stock `InputGroupTextarea` wrapped in Base UI `Combobox` (`@base-ui/react`), using `e.preventBaseUIHandler()` (`Composer.tsx:69, 255-280`) to cleanly arbitrate between combobox navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`/`Tab`) and composer shortcuts without custom ProseMirror keymap fights.
- **Slash commands (`/`) & File mentions (`@file`):** Triggered live on text before `selectionStart`, firing race-safe `api.find()` queries verified against current caret position (`line 198`) and restoring caret synchronously + on `requestAnimationFrame` (`lines 217-225`) after combobox closure.
- **Draft Stash (`Cmd+Shift+S`, `lines 161-172`):** Instantly stashes the current unfinished prompt into a `StashChip` tray so the owner can fire an urgent quick question and unstash their long draft back with one click.
- **Structured Quote Chips & Inline Quote Replies (`lines 174-184`):** Highlighted text from assistant messages or files attaches as removable `QuoteChip` items with an inline `QuoteReply` sub-textarea (`replyArea`) rather than bloating the main editor with fragile inline ProseMirror nodes.
- **`HostedCard` Secret-Leak Guard (`lines 228-252`):** Cards mounted directly above the composer (agent `question` cards, onboarding setup steps, or API-key prompts) register via `ComposerCardSlot` (`useSyncExternalStore`). Crucially, **`if (above?.secret && value)` clears the composer immediately without saving it to arrow-key history or sending it to the LLM**, flashing *"Paste the key into the card above. Text typed here is not saved."*
- **Local streaming voice dictation (`lines 109-153`):** Appends live `partial`/`done` transcripts after the pre-dictation draft (`typed.current`), never auto-sends (`Enter` commits voice; `Escape` reverts to `typed.current`), and auto-cancels on tab unmount.
- **Attachments (`MAX_FILES = 10`, `MAX_FILE = 20 MiB`):** Deduplicates by `(name, size)`, renders image previews via `URL.createObjectURL`, and routes dropped **folders** via `bridge.pathOf(file)` to open as the conversation's working folder instead of attaching.
- **Steer vs. Queue:** Supports both `whenBusy: "steer"` (injecting into running turn, with `read` receipt indicator when the model consumes it) and `whenBusy: "queue"`.

### Three-Way Composer Architecture Comparison
| Dimension | Pine `v0.74.0` (`Composer.tsx`) | Cursor `3.31` (`PromptInput`) | Claude Desktop `18.19841` (`marlin`/`classic`) |
| --- | --- | --- | --- |
| **Editor Engine** | Plain `<Textarea>` + Base UI `Combobox` (`625` LOC) | TipTap v3 / ProseMirror (`18` extensions + `EditorView` pool) | TipTap v3 / ProseMirror (`71` extensions, `9` patched pkgs) |
| **Rich Inline Mentions / Paste** | Plain `@path` text + external `QuoteChip`/`Attachment`/`StashChip` trays | Atomic `mentionNode`/`commandNode` + UUID guardian + 7-stage anti-forgery paste | 8 atomic inline chip nodes + 12-layer paste sanitizer + `typedEmphasis` |
| **Voice Dictation** | On-device Swift/C#/Whisper streaming appended to `draft` | `voicePending` streaming ProseMirror mark | Native audio/dictation hooks |
| **Secret-Entry Protection** | Built-in `above?.secret` blocker refuses accidental paste into chat | N/A | N/A |
| **Mobile Touch / IME Ergonomics** | Native `<textarea>` (zero WebKit `contenteditable` bugs, `16px` anti-zoom, no auto-focus on `pointer: coarse`) | Complex `Piw` IME/selection resync guards | Custom Chrome/IME workarounds |

---

## 4. Hardened Streaming Markdown (`desktop/src/markdown.tsx`)

Because assistant responses can repeat hostile web pages, Pine wraps `streamdown` (`2.8.1`) + `@streamdown/code` (`shiki` `4.6.0`) with **three mandatory security overrides** verified by regression tests (`desktop/src/markdown.tsx:1-132`):

1. **Strict `CLEAN` `rehype-sanitize` schema (`lines 54-79`):** Strips `<script>`, `<style>`, `<template>`, `<textarea>`, `<select>`, `<iframe>`, `<object>`, `<embed>`, `<svg>`, `<math>`, `<video>`, `<audio>`; strips all `style`/`id`/`class` attributes (keeping **only** `code.className` matching `/^language-./` and `metastring`); restricts `href` to `http`/`https`/`mailto` and `src` to `http`/`https`/`data`; runs custom AST passes `quietFootnotes()` and `taskBoxes()` (`dataTask = "done"|"todo"`) before sanitization.
2. **Safe `Link` & click-to-fetch `Picture`:** Links have no raw navigation `href`—clicking routes through `bridge.open()` (which enforces `http(s)` only), and displays the full destination URL alongside anchor text whenever they differ. External `https://` images are **never auto-fetched** (zero tracking pixels or SSRF); they render as clickable placeholders fetched on demand via the daemon's guarded `/images/fetch`.
3. **Interactive `Run` button on shell fences (`lines 19-22`):** Complete shell code blocks (`SHELLS` in `runnable.ts`, rejecting invisible/control characters that do not display literally!) render a `Run` button beside Copy that types the exact code into `Terminal.tsx` and reports exit status + output back to the agent.

---

## 5. `CodePanel.tsx`, `Editor.tsx` & Live Agent-Following Files (Commit `9cf6422`)

Pine unifies workspace browsing, diff review, file editing, and media preview across **three surfaces** (`CodePanel.tsx` beside a conversation, `HomeFiles.tsx` in the Files tab, and `AgentFiles.tsx` inside Settings):
- **Unified CodeMirror 6 (`Editor.tsx`, `127` LOC):** Supports `10` languages (`ts/tsx/js`, `json`, `md`, `css`, `html/vue/svelte/svg`, `py`, `rs`, `yaml`), search panel, bracket matching, `Mod-s` save, and dynamic `Compartment` read-only toggling—**100% styled by `--code-*` CSS variables** so changing VS Code themes updates editor, markdown blocks, and terminal simultaneously.
- **Sandboxed owner saves (`POST /home/write`, commit `9cf6422`):** Even when the owner edits a file in the Files tab or CodePanel, the daemon writes it via a fixed shell script behind `helperArgv([folder])` (atomic write-beside + rename, resolving symlinks first so a workspace symlink pointing to `.env` can never expose or overwrite a secret!).
- **Live agent-write following:** Open files automatically re-read whenever any agent tool call or task completes (`agent/*/tool`, `agent/*/done`) or when the desktop window regains focus—letting the owner watch an agent edit code in real time.
- **Native media preview (`MediaFile`, `CodePanel.tsx:139-151`):** Renders images, `<video controls>`, and `<audio controls>` streamed securely through `pine-media://` (with range-request seeking on iOS/desktop).
- **Git status coloring (`gitTones()`, `lines 62-77`) & unified `Diff` (`lines 86-101`):** Propagates Git status (`M` warn, `A`/`?` add, `D` del, `R` info) up parent directories in the `@ui-sdk/react` `Tree`, and renders unified diffs using stock `CodeBlockLine` variants.
